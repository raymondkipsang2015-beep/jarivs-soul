import fs from 'node:fs';
import path from 'node:path';
import type { WindowInfo } from '../../shared/desktopTypes';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { getDefaultSafeFileRoots, resolveSafeUserPath } from './fileManager';

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.tsv',
  '.log',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.ps1',
  '.sh',
  '.css',
  '.sql',
  '.ini',
  '.cfg',
]);

const PROTECTED_PROCESS_PATTERNS = [
  /^jarvis/i,
  /^electron$/i,
  /^explorer$/i,
  /^dwm$/i,
  /^taskmgr$/i,
  /^shellexperiencehost$/i,
  /^startmenuexperiencehost$/i,
  /^searchhost$/i,
  /^searchapp$/i,
  /^textinputhost$/i,
  /^systemsettings$/i,
  /^applicationframehost$/i,
  /^csrss$/i,
  /^winlogon$/i,
];

const PROTECTED_TITLE_PATTERNS = [
  /jarvis-soul/i,
  /program manager/i,
  /task switching/i,
  /windows security/i,
];

export function readDocumentFast(
  filePath: string,
  options?: { maxChars?: number; allowedRoots?: string[] },
): {
  ok: boolean;
  path?: string;
  extension?: string;
  sizeBytes?: number;
  wordCount?: number;
  truncated?: boolean;
  content?: string;
  speechSummary?: string;
  durationMs: number;
  error?: string;
} {
  const t0 = Date.now();
  const roots = options?.allowedRoots || getDefaultSafeFileRoots();
  const check = resolveSafeUserPath(filePath, roots);
  if (!check.ok) {
    return { ok: false, durationMs: Date.now() - t0, error: check.error };
  }

  try {
    const st = fs.statSync(check.resolved);
    if (st.isDirectory()) {
      return { ok: false, durationMs: Date.now() - t0, error: 'Target path is a directory, not a document.' };
    }
    if (st.size > 2 * 1024 * 1024) {
      return { ok: false, durationMs: Date.now() - t0, error: 'Document exceeds the 2 MB fast-read limit.' };
    }

    const ext = path.extname(check.resolved).toLowerCase();
    if (ext && !SUPPORTED_TEXT_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        extension: ext,
        durationMs: Date.now() - t0,
        error: `Fast direct reading supports text/code/markdown/CSV/JSON files (${ext} requires opening the app or OCR).`,
      };
    }

    const raw = fs.readFileSync(check.resolved, 'utf8');
    const maxChars = Math.max(200, Math.min(20000, Number(options?.maxChars ?? 6000)));
    const truncated = raw.length > maxChars;
    const content = truncated ? raw.slice(0, maxChars) : raw;
    const words = raw.trim() ? raw.trim().split(/\s+/).length : 0;
    const speechSummary = content.replace(/\s+/g, ' ').trim().slice(0, 1200);

    return {
      ok: true,
      path: check.resolved,
      extension: ext || '.txt',
      sizeBytes: st.size,
      wordCount: words,
      truncated,
      content,
      speechSummary,
      durationMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      ok: false,
      durationMs: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function findAndOpenProjectFolder(
  query: string,
  options?: { open?: boolean; maxDepth?: number; allowedRoots?: string[] },
): Promise<{
  ok: boolean;
  query: string;
  matches: Array<{ name: string; path: string; score: number }>;
  selectedPath: string | null;
  opened: boolean;
  note: string;
  error?: string;
}> {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    return {
      ok: false,
      query: '',
      matches: [],
      selectedPath: null,
      opened: false,
      note: 'A project or folder name is required.',
      error: 'query is required.',
    };
  }

  const roots = options?.allowedRoots || getDefaultSafeFileRoots();
  const maxDepth = Math.max(1, Math.min(4, Number(options?.maxDepth ?? 3)));
  const skip = new Set(['node_modules', '.git', 'dist', 'dist-server', '.backups', '.jarvis-trash']);
  const tokens = q.split(/\s+/).filter(Boolean);
  const matches: Array<{ name: string; path: string; score: number }> = [];
  const seen = new Set<string>();

  const scoreName = (name: string): number => {
    const low = name.toLowerCase();
    if (low === q) return 100;
    if (low.startsWith(q)) return 80;
    if (low.includes(q)) return 65;
    let tokenHits = 0;
    for (const tok of tokens) {
      if (low.includes(tok)) tokenHits += 1;
    }
    return tokenHits > 0 ? Math.round((tokenHits / tokens.length) * 50) : 0;
  };

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || matches.length >= 40) return;
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (!ent.isDirectory() || skip.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (seen.has(full)) continue;
      const sc = scoreName(ent.name);
      if (sc > 0) {
        seen.add(full);
        matches.push({ name: ent.name, path: full, score: sc });
      }
      walk(full, depth + 1);
    }
  };

  for (const root of roots) {
    if (fs.existsSync(root)) {
      const baseScore = scoreName(path.basename(root));
      if (baseScore > 0 && !seen.has(root)) {
        seen.add(root);
        matches.push({ name: path.basename(root), path: root, score: baseScore });
      }
      walk(root, 1);
    }
  }

  matches.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  const top = matches.slice(0, 10);
  const selected = top[0]?.path || null;

  if (!selected) {
    return {
      ok: true,
      query: q,
      matches: [],
      selectedPath: null,
      opened: false,
      note: `No folder matching "${query}" was found in allowed user directories.`,
    };
  }

  const shouldOpen = options?.open !== false;
  if (shouldOpen && isElectronBridgeConnected()) {
    try {
      await electronBridgeClient.appControl({
        action: 'launch_app',
        target: selected,
      });
      return {
        ok: true,
        query: q,
        matches: top,
        selectedPath: selected,
        opened: true,
        note: `Found and opened "${selected}" in File Explorer.`,
      };
    } catch (err) {
      return {
        ok: false,
        query: q,
        matches: top,
        selectedPath: selected,
        opened: false,
        note: `Found "${selected}" but could not open File Explorer.`,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: true,
    query: q,
    matches: top,
    selectedPath: selected,
    opened: false,
    note: shouldOpen
      ? `Found "${selected}". Connect the Windows Electron shell to open it automatically in File Explorer.`
      : `Found "${selected}".`,
  };
}

export function planCloseUnnecessaryWindows(
  windows: WindowInfo[],
  options?: { keepTitles?: string[] },
): {
  keep: WindowInfo[];
  candidates: WindowInfo[];
} {
  const keepNeedles = (options?.keepTitles || [])
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);

  const keep: WindowInfo[] = [];
  const candidates: WindowInfo[] = [];

  for (const w of windows) {
    const title = String(w.title || '').trim();
    const proc = String(w.processName || '').trim();
    const lowTitle = title.toLowerCase();

    if (!title) {
      keep.push(w);
      continue;
    }

    const isProtectedProc = PROTECTED_PROCESS_PATTERNS.some((re) => re.test(proc));
    const isProtectedTitle = PROTECTED_TITLE_PATTERNS.some((re) => re.test(title));
    const matchesKeep = keepNeedles.some((needle) => lowTitle.includes(needle) || proc.toLowerCase().includes(needle));

    if (isProtectedProc || isProtectedTitle || matchesKeep) {
      keep.push(w);
    } else {
      candidates.push(w);
    }
  }

  return { keep, candidates };
}

export async function executeCloseUnnecessaryWindows(options?: {
  mode?: 'minimize' | 'close';
  keepTitles?: string[];
  approved?: boolean;
}): Promise<{
  ok: boolean;
  mode: 'minimize' | 'close';
  requiresApproval?: boolean;
  safetyReason?: string;
  keptCount: number;
  candidateTitles: string[];
  actedTitles: string[];
  error?: string;
}> {
  const mode = options?.mode === 'close' ? 'close' : 'minimize';

  if (!isElectronBridgeConnected()) {
    return {
      ok: false,
      mode,
      keptCount: 0,
      candidateTitles: [],
      actedTitles: [],
      error: 'Windows Electron desktop shell is not connected — cannot inspect or manage open windows.',
    };
  }

  const windows = await electronBridgeClient.listWindows();
  const plan = planCloseUnnecessaryWindows(windows, { keepTitles: options?.keepTitles });
  const candidateTitles = plan.candidates.map((w) => w.title);

  if (mode === 'close' && options?.approved !== true && plan.candidates.length > 0) {
    return {
      ok: false,
      mode,
      requiresApproval: true,
      safetyReason: `Closing ${plan.candidates.length} window(s) (${candidateTitles.slice(0, 4).join(', ')}) requires explicit approval so unsaved work is protected.`,
      keptCount: plan.keep.length,
      candidateTitles,
      actedTitles: [],
    };
  }

  const actedTitles: string[] = [];
  for (const w of plan.candidates) {
    try {
      await electronBridgeClient.appControl({
        action: mode === 'close' ? 'close_window' : 'minimize_window',
        target: w.title,
      });
      actedTitles.push(w.title);
    } catch {
      // Skip window that already closed or resisted WM_CLOSE
    }
  }

  return {
    ok: true,
    mode,
    keptCount: plan.keep.length,
    candidateTitles,
    actedTitles,
  };
}
