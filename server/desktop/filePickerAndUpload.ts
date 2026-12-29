import fs from 'node:fs';
import path from 'node:path';
import type { UiElementNode, WindowInfo } from '../../shared/desktopTypes';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { serializedInputQueue } from './inputQueue';

export type WindowsFileDialogKind = 'open' | 'save' | 'browse_folder' | 'none';

export interface DetectedFileDialog {
  isDialog: boolean;
  kind: WindowsFileDialogKind;
  windowTitle: string;
  fileNameInput: UiElementNode | null;
  addressBar: UiElementNode | null;
  confirmButton: UiElementNode | null;
  cancelButton: UiElementNode | null;
  fileTypeFilter: string | null;
  allowsMultiple: boolean;
  errorBannerText: string | null;
}

export interface FileValidationResult {
  ok: boolean;
  validPaths: string[];
  rejected: Array<{ filePath: string; reason: string }>;
  totalBytes: number;
}

const FORBIDDEN_SECRET_PATTERNS = [
  /^\.env(\..+)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
  /credentials\.json$/i,
  /secrets?\.json$/i,
];

function isSensitiveFile(filePath: string): boolean {
  const base = path.basename(filePath);
  return FORBIDDEN_SECRET_PATTERNS.some((pat) => pat.test(base));
}

export function matchesAcceptFilter(filePath: string, acceptFilter?: string): boolean {
  if (!acceptFilter || !acceptFilter.trim()) return true;
  const ext = path.extname(filePath).toLowerCase();
  const tokens = acceptFilter
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0 || tokens.includes('*') || tokens.includes('*/*') || tokens.includes('*.*')) {
    return true;
  }

  const mimeByExt: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.json': 'application/json',
    '.md': 'text/markdown',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.zip': 'application/zip',
    '.mp4': 'video/mp4',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
  };
  const fileMime = mimeByExt[ext] || 'application/octet-stream';

  return tokens.some((tok) => {
    if (tok.startsWith('.')) return ext === tok;
    if (tok.endsWith('/*')) {
      const prefix = tok.slice(0, -1);
      return fileMime.startsWith(prefix);
    }
    return fileMime === tok;
  });
}

export function validateUploadFiles(
  filePaths: string[],
  options?: { accept?: string; maxBytes?: number; maxFiles?: number },
): FileValidationResult {
  const maxBytes = options?.maxBytes ?? 100 * 1024 * 1024;
  const maxFiles = options?.maxFiles ?? 25;
  const validPaths: string[] = [];
  const rejected: Array<{ filePath: string; reason: string }> = [];
  let totalBytes = 0;

  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    return {
      ok: false,
      validPaths: [],
      rejected: [{ filePath: '', reason: 'No file paths provided.' }],
      totalBytes: 0,
    };
  }

  for (const rawPath of filePaths.slice(0, maxFiles)) {
    const resolved = path.resolve(String(rawPath || '').trim());
    if (!rawPath || !rawPath.trim()) {
      rejected.push({ filePath: String(rawPath), reason: 'Empty file path.' });
      continue;
    }
    if (isSensitiveFile(resolved)) {
      rejected.push({
        filePath: resolved,
        reason: 'Sensitive credential/secret files cannot be uploaded automatically.',
      });
      continue;
    }
    try {
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) {
        rejected.push({ filePath: resolved, reason: 'Path is not a regular file.' });
        continue;
      }
      if (stat.size > maxBytes) {
        rejected.push({
          filePath: resolved,
          reason: `File exceeds size limit (${Math.round(stat.size / 1024 / 1024)} MB).`,
        });
        continue;
      }
      if (!matchesAcceptFilter(resolved, options?.accept)) {
        rejected.push({
          filePath: resolved,
          reason: `File extension "${path.extname(resolved) || '(none)'}" is not accepted by filter "${options?.accept}".`,
        });
        continue;
      }
      totalBytes += stat.size;
      validPaths.push(resolved);
    } catch {
      rejected.push({ filePath: resolved, reason: 'File does not exist or is not readable.' });
    }
  }

  if (filePaths.length > maxFiles) {
    rejected.push({
      filePath: '(excess)',
      reason: `Exceeded maximum batch upload count (${maxFiles}).`,
    });
  }

  return {
    ok: validPaths.length > 0 && rejected.length === 0,
    validPaths,
    rejected,
    totalBytes,
  };
}

export function detectWindowsFileDialog(
  windowInfo: WindowInfo | null | undefined,
  elements: UiElementNode[] = [],
): DetectedFileDialog {
  const title = (windowInfo?.title || '').trim();
  const lowTitle = title.toLowerCase();

  let kind: WindowsFileDialogKind = 'none';
  if (/\b(save as|save file|save document|export as)\b/.test(lowTitle)) {
    kind = 'save';
  } else if (/\b(browse for folder|select folder|choose folder)\b/.test(lowTitle)) {
    kind = 'browse_folder';
  } else if (/\b(open|choose file|select file|attach file|upload|insert file)\b/.test(lowTitle)) {
    kind = 'open';
  }

  const fileNameInput =
    elements.find(
      (e) =>
        /edit|textbox|combobox/i.test(e.type) &&
        /\b(file name|filename|folder)\b/i.test(e.label),
    ) || null;

  const addressBar =
    elements.find(
      (e) =>
        /edit|toolbar|breadcrumb|combobox/i.test(e.type) &&
        /\b(address|location|path)\b/i.test(e.label),
    ) || null;

  const confirmButton =
    elements.find(
      (e) =>
        /button/i.test(e.type) &&
        /^(open|save|select folder|ok|choose|upload)$/i.test(e.label.trim()),
    ) || null;

  const cancelButton =
    elements.find(
      (e) => /button/i.test(e.type) && /^cancel$/i.test(e.label.trim()),
    ) || null;

  const filterEl =
    elements.find((e) => /\(\*\.[a-z0-9.;|*\s]+\)/i.test(e.label)) || null;

  const errorBanner =
    elements.find((e) =>
      /\b(invalid file|not supported|file not found|cannot open|too large|access denied|wrong file type)\b/i.test(
        e.label,
      ),
    ) || null;

  // Infer dialog from controls if title was generic
  if (kind === 'none' && fileNameInput && confirmButton) {
    const btnLow = confirmButton.label.toLowerCase();
    kind = btnLow.includes('save')
      ? 'save'
      : btnLow.includes('folder')
        ? 'browse_folder'
        : 'open';
  }

  const isNativeClass32770 = windowInfo?.className === '#32770';
  const isDialog =
    isNativeClass32770 ||
    kind !== 'none' ||
    Boolean(fileNameInput && confirmButton && cancelButton);
  const allowsMultiple =
    kind === 'open' && !/\bsingle\b/i.test(lowTitle);

  return {
    isDialog,
    kind,
    windowTitle: title,
    fileNameInput,
    addressBar,
    confirmButton,
    cancelButton,
    fileTypeFilter: filterEl?.label || null,
    allowsMultiple,
    errorBannerText: errorBanner?.label || null,
  };
}

export function formatWindowsMultiFileSelection(filePaths: string[]): string {
  const clean = filePaths.map((p) => path.resolve(p));
  if (clean.length === 1) {
    return `"${clean[0]}"`;
  }
  const dir = path.dirname(clean[0]);
  const allSameDir = clean.every((p) => path.dirname(p) === dir);
  if (allSameDir) {
    return clean.map((p) => `"${path.basename(p)}"`).join(' ');
  }
  return clean.map((p) => `"${p}"`).join(' ');
}

export function verifySavedFileOnDisk(
  filePath: string,
  options?: { minBytes?: number; expectedSubstring?: string },
): { ok: boolean; exists: boolean; sizeBytes: number; mtimeIso: string | null; reason?: string } {
  const resolved = path.resolve(filePath);
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      return {
        ok: false,
        exists: false,
        sizeBytes: 0,
        mtimeIso: null,
        reason: 'Target path exists but is not a file.',
      };
    }
    const minBytes = options?.minBytes ?? 0;
    if (stat.size < minBytes) {
      return {
        ok: false,
        exists: true,
        sizeBytes: stat.size,
        mtimeIso: stat.mtime.toISOString(),
        reason: `File size (${stat.size} B) is smaller than expected (${minBytes} B).`,
      };
    }
    if (options?.expectedSubstring && stat.size <= 2 * 1024 * 1024) {
      const content = fs.readFileSync(resolved, 'utf8');
      if (!content.includes(options.expectedSubstring)) {
        return {
          ok: false,
          exists: true,
          sizeBytes: stat.size,
          mtimeIso: stat.mtime.toISOString(),
          reason: 'Saved file content did not contain the expected verification marker.',
        };
      }
    }
    return {
      ok: true,
      exists: true,
      sizeBytes: stat.size,
      mtimeIso: stat.mtime.toISOString(),
    };
  } catch {
    return {
      ok: false,
      exists: false,
      sizeBytes: 0,
      mtimeIso: null,
      reason: 'File was not found on disk.',
    };
  }
}

export async function driveWindowsFileDialog(params: {
  mode: 'open' | 'save' | 'browse_folder';
  filePaths: string[];
  targetDirectory?: string;
  accept?: string;
}): Promise<{
  ok: boolean;
  mode: 'open' | 'save' | 'browse_folder';
  strategy: string;
  selectedValue?: string;
  dialogDetected?: DetectedFileDialog;
  verified?: boolean;
  error?: string;
}> {
  if (params.mode === 'browse_folder') {
    const dirTarget = (params.targetDirectory || params.filePaths[0] || '').trim();
    if (!dirTarget) {
      return {
        ok: false,
        mode: params.mode,
        strategy: 'validation',
        error: 'A target directory path is required for browse_folder mode.',
      };
    }
    if (isSensitiveFile(dirTarget)) {
      return {
        ok: false,
        mode: params.mode,
        strategy: 'validation',
        error: 'Sensitive credential/secret paths cannot be selected automatically.',
      };
    }
  } else {
    let validation: FileValidationResult;
    if (params.mode === 'open') {
      validation = validateUploadFiles(params.filePaths, { accept: params.accept });
    } else {
      const rejected: Array<{ filePath: string; reason: string }> = [];
      if (params.filePaths.length !== 1) {
        rejected.push({
          filePath: params.filePaths[0] || '',
          reason: 'Save dialog requires exactly one destination file path.',
        });
      } else if (!params.filePaths[0] || !params.filePaths[0].trim()) {
        rejected.push({ filePath: '', reason: 'Save destination file path is empty.' });
      } else if (isSensitiveFile(params.filePaths[0])) {
        rejected.push({
          filePath: path.resolve(params.filePaths[0]),
          reason: 'Sensitive credential/secret files cannot be overwritten automatically.',
        });
      }
      validation = {
        ok: rejected.length === 0,
        validPaths: rejected.length === 0 ? params.filePaths.map((p) => path.resolve(p)) : [],
        rejected,
        totalBytes: 0,
      };
    }
    if (!validation.ok) {
      return {
        ok: false,
        mode: params.mode,
        strategy: 'validation',
        error:
          validation.rejected[0]?.reason ||
          'One or more target files failed safety or file-type validation.',
      };
    }
  }

  if (!isElectronBridgeConnected()) {
    return {
      ok: false,
      mode: params.mode,
      strategy: 'no_electron',
      error:
        'Connect the Windows Electron desktop app to operate native Open/Save/Browse file dialogs.',
    };
  }

  const fg = await electronBridgeClient.inspectForegroundWindow();
  const uia = await electronBridgeClient.queryUiaElements(80);
  const dialog = detectWindowsFileDialog(fg, uia);

  if (!dialog.isDialog) {
    return {
      ok: false,
      mode: params.mode,
      strategy: 'uia_inspect',
      dialogDetected: dialog,
      error: `No active Windows ${params.mode} dialog detected (foreground: "${fg?.title || 'unknown'}").`,
    };
  }

  if (dialog.errorBannerText) {
    return {
      ok: false,
      mode: params.mode,
      strategy: 'uia_inspect',
      dialogDetected: dialog,
      error: `File dialog reported an error: ${dialog.errorBannerText}`,
    };
  }

  const targetDir =
    params.targetDirectory ||
    (params.filePaths[0] ? path.dirname(path.resolve(params.filePaths[0])) : undefined);

  if (targetDir && (params.targetDirectory || params.filePaths.length > 1 || params.mode === 'browse_folder')) {
    // Navigate folder first using Alt+D so explicit folders and multi-file selection work reliably
    await serializedInputQueue.enqueue('Navigate file dialog address bar', async () => {
      await electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['alt', 'd'] });
      await new Promise((r) => setTimeout(r, 120));
      await electronBridgeClient.keyboardAction({ action: 'type_text', text: targetDir });
      await electronBridgeClient.keyboardAction({ action: 'press_key', key: 'enter' });
    });
    await new Promise((r) => setTimeout(r, 300));
  }

  const selectedValue =
    params.mode === 'browse_folder'
      ? path.resolve(params.targetDirectory || params.filePaths[0] || '')
      : formatWindowsMultiFileSelection(params.filePaths);

  let usedStrategy = 'uia_plus_keyboard';
  let uiaDirectOk = false;
  try {
    const uiaDirect = await electronBridgeClient.driveNativeFileDialog({
      selectedValue,
      confirm: true,
    });
    if (uiaDirect?.ok) {
      uiaDirectOk = true;
      usedStrategy = uiaDirect.method || 'uia_value_and_invoke';
    }
  } catch {
    // Fall through to keyboard + click fallback for custom non-UIA dialogs
  }

  if (!uiaDirectOk) {
    await serializedInputQueue.enqueue(`Select file(s) in ${params.mode} dialog`, async () => {
      if (dialog.fileNameInput) {
        const cx = Math.round(dialog.fileNameInput.bounds.x + dialog.fileNameInput.bounds.width / 2);
        const cy = Math.round(dialog.fileNameInput.bounds.y + dialog.fileNameInput.bounds.height / 2);
        await electronBridgeClient.mouseAction({ action: 'click', x: cx, y: cy });
        await electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'a'] });
      } else {
        await electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['alt', 'n'] });
        await electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'a'] });
      }
      await electronBridgeClient.keyboardAction({ action: 'type_text', text: selectedValue });
      await new Promise((r) => setTimeout(r, 120));
      if (dialog.confirmButton) {
        const bx = Math.round(dialog.confirmButton.bounds.x + dialog.confirmButton.bounds.width / 2);
        const by = Math.round(dialog.confirmButton.bounds.y + dialog.confirmButton.bounds.height / 2);
        await electronBridgeClient.mouseAction({ action: 'click', x: bx, y: by });
      } else {
        await electronBridgeClient.keyboardAction({ action: 'press_key', key: 'enter' });
      }
    });
  }

  await new Promise((r) => setTimeout(r, 450));
  const afterFg = await electronBridgeClient.inspectForegroundWindow();
  const afterUia = await electronBridgeClient.queryUiaElements(40);
  const afterDialog = detectWindowsFileDialog(afterFg, afterUia);

  if (afterDialog.errorBannerText) {
    return {
      ok: false,
      mode: params.mode,
      strategy: usedStrategy,
      selectedValue,
      dialogDetected: afterDialog,
      verified: false,
      error: `Dialog error after selection: ${afterDialog.errorBannerText}`,
    };
  }

  let verified = !afterDialog.isDialog;
  if (params.mode === 'save' && params.filePaths[0]) {
    const diskCheck = verifySavedFileOnDisk(params.filePaths[0], { minBytes: 1 });
    verified = diskCheck.ok;
  }

  return {
    ok: verified,
    mode: params.mode,
    strategy: usedStrategy,
    selectedValue,
    dialogDetected: afterDialog,
    verified,
    error: verified ? undefined : 'Dialog stayed open or target saved file was not verified.',
  };
}

export async function performDesktopDragAndDrop(params: {
  from: { x: number; y: number };
  to: { x: number; y: number };
  label?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isElectronBridgeConnected()) {
    return {
      ok: false,
      error: 'Connect the Windows Electron desktop app for native desktop drag-and-drop.',
    };
  }
  await serializedInputQueue.enqueue(
    params.label || 'Desktop drag and drop',
    () =>
      electronBridgeClient.mouseAction({
        action: 'drag_drop',
        x: Math.round(params.from.x),
        y: Math.round(params.from.y),
        toX: Math.round(params.to.x),
        toY: Math.round(params.to.y),
      }),
  );
  return { ok: true };
}
