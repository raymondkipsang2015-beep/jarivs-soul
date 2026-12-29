import path from 'node:path';
import { isElectronBridgeConnected } from './electronBridgeClient';
import { executeFileManagerOperation, FileManagerOperation } from './fileManager';
import { freezeScreenState, getScreenFreezeStatus, unfreezeScreenState } from './screenFreeze';
import {
  analyzeSpreadsheetCsv,
  diagnosePerformanceCulprits,
  executeFolderOrganization,
  inspectPdfBasic,
  runNetworkDiagnostics,
} from './systemOps';
import {
  executeCloseUnnecessaryWindows,
  findAndOpenProjectFolder,
  readDocumentFast,
} from './voicePcActions';
import {
  editProjectFileWithBackup,
  inspectProjectTree,
  ProjectCheckKind,
  readProjectFiles,
  runProjectCheck,
  searchProjectCode,
} from '../workspaceCoder';
import { discoverPcFeatures } from './pcDiscovery';
import {
  driveWindowsFileDialog,
  performDesktopDragAndDrop,
  validateUploadFiles,
} from './filePickerAndUpload';
import { getRecoveryStatus } from './restartRecovery';
import { analyzeUnfamiliarUi, resolveGroundedControl } from './unfamiliarUiAnalyzer';
import { classifyResponsiveness } from './freezeRecovery';
import { playwrightDriver } from './playwrightDriver';
import { electronBridgeClient } from './electronBridgeClient';
import type { UiElementNode, WindowInfo } from '../../shared/desktopTypes';

export type ModularToolCategory =
  | 'desktop'
  | 'files'
  | 'documents'
  | 'coding'
  | 'system'
  | 'network'
  | 'safety'
  | 'browser';

export interface ModularToolSpec {
  id: string;
  category: ModularToolCategory;
  description: string;
  riskLevel: 'safe' | 'requires_approval';
  requiresWindowsElectron: boolean;
  availableNow: boolean;
}

export interface AutonomousPlanStep {
  phase: 'UNDERSTAND' | 'PLAN' | 'EXECUTE' | 'OBSERVE' | 'VERIFY' | 'CORRECT' | 'COMPLETE';
  action: string;
  toolId?: string;
  requiresApproval?: boolean;
}

const TOOL_SPECS: Array<Omit<ModularToolSpec, 'availableNow'>> = [
  {
    id: 'system.diagnose_performance',
    category: 'system',
    description: 'Identify RAM/CPU pressure and top resource-consuming processes.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'system.discover_pc_features',
    category: 'system',
    description: 'Discover hardware, storage, network, dev tools, active Skill Forge skills, and Windows devices/apps.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'network.diagnostics',
    category: 'network',
    description: 'Inspect network interfaces, DNS resolution, and HTTPS/443 TCP latency.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'files.manage',
    category: 'files',
    description: 'List, find, read, create, copy, move, or trash files inside safe user directories.',
    riskLevel: 'requires_approval',
    requiresWindowsElectron: false,
  },
  {
    id: 'files.organize_folder',
    category: 'files',
    description: 'Categorize and organize a folder (dry-run preview; moves require approval + manifest).',
    riskLevel: 'requires_approval',
    requiresWindowsElectron: false,
  },
  {
    id: 'files.find_project_folder',
    category: 'files',
    description: 'Find a project folder by name and open it in Windows File Explorer.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'documents.read_fast',
    category: 'documents',
    description: 'Read text, markdown, JSON, log, or code files directly with speech-ready summary.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'documents.analyze_spreadsheet',
    category: 'documents',
    description: 'Parse CSV/TSV spreadsheets and compute numeric stats (min, max, sum, avg).',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'documents.inspect_pdf',
    category: 'documents',
    description: 'Validate PDF header, page estimate, metadata, and readable text snippets.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'coding.tree',
    category: 'coding',
    description: 'Inspect the project directory structure safely (skips secrets and node_modules).',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'coding.read_files',
    category: 'coding',
    description: 'Read up to 8 workspace source files within budget.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'coding.search',
    category: 'coding',
    description: 'Search workspace source code for symbols, errors, or strings.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'coding.check',
    category: 'coding',
    description: 'Run allowlisted npm scripts (test, lint, build).',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'coding.edit_with_backup',
    category: 'coding',
    description: 'Edit a project file with automatic backup under .backups/coder/ (approval required).',
    riskLevel: 'requires_approval',
    requiresWindowsElectron: false,
  },
  {
    id: 'desktop.cleanup_windows',
    category: 'desktop',
    description: 'Minimize or close unnecessary non-critical windows while protecting system/Jarvis windows.',
    riskLevel: 'requires_approval',
    requiresWindowsElectron: true,
  },
  {
    id: 'safety.screen_freeze',
    category: 'safety',
    description: 'Activate or release the reversible Electron screen-freeze overlay with safety timeout.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'files.dialog_and_upload',
    category: 'files',
    description: 'Validate multi-file uploads, drive Windows Open/Save/Browse dialogs, or run desktop drag-and-drop.',
    riskLevel: 'requires_approval',
    requiresWindowsElectron: false,
  },
  {
    id: 'system.recovery_status',
    category: 'system',
    description: 'Inspect restart-recovery journal, interrupted tasks, uncertain steps, and health events.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'ui.analyze_unfamiliar',
    category: 'desktop',
    description: 'Analyze unfamiliar application UIs via UIA/DOM/OCR with layout fingerprinting and grounded control lookup.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'system.diagnose_responsiveness',
    category: 'system',
    description: 'Classify frozen app, overloaded host, unresponsive Electron renderer, or system-wide freeze safely.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
  {
    id: 'browser.advanced_action',
    category: 'browser',
    description: 'Operate hover menus, nested frames, multi-file uploads, auth detection, popups, lazy scroll, and verified downloads.',
    riskLevel: 'safe',
    requiresWindowsElectron: false,
  },
];

export function listModularTools(category?: ModularToolCategory): ModularToolSpec[] {
  const electronReady = isElectronBridgeConnected();
  return TOOL_SPECS.filter((t) => !category || t.category === category).map((t) => ({
    ...t,
    availableNow: !t.requiresWindowsElectron || electronReady,
  }));
}

export async function executeModularTool(
  toolId: string,
  args: Record<string, unknown> = {},
  options?: { approved?: boolean },
): Promise<{
  ok: boolean;
  toolId: string;
  durationMs: number;
  requiresApproval?: boolean;
  data?: unknown;
  error?: string;
}> {
  const t0 = Date.now();
  const approved = options?.approved === true;

  switch (toolId) {
    case 'system.diagnose_performance': {
      const data = await diagnosePerformanceCulprits(
        typeof args.limit === 'number' ? args.limit : 8,
      );
      return { ok: data.ok, toolId, durationMs: Date.now() - t0, data };
    }
    case 'system.discover_pc_features': {
      const rootDir = typeof args.skillsRootDir === 'string' ? args.skillsRootDir : process.cwd();
      const data = await discoverPcFeatures(rootDir);
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'network.diagnostics': {
      const data = await runNetworkDiagnostics(
        typeof args.host === 'string' ? args.host : 'www.google.com',
      );
      return { ok: data.ok, toolId, durationMs: Date.now() - t0, data, error: data.error };
    }
    case 'files.manage': {
      const res = executeFileManagerOperation({
        operation: String(args.operation || '') as FileManagerOperation,
        targetPath: typeof args.targetPath === 'string' ? args.targetPath : undefined,
        destinationPath: typeof args.destinationPath === 'string' ? args.destinationPath : undefined,
        query: typeof args.query === 'string' ? args.query : undefined,
        content: typeof args.content === 'string' ? args.content : undefined,
        maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : undefined,
        approved,
      });
      return {
        ok: res.ok,
        toolId,
        durationMs: Date.now() - t0,
        requiresApproval: res.requiresApproval,
        data: res,
        error: res.error || res.safetyReason,
      };
    }
    case 'files.organize_folder': {
      const res = executeFolderOrganization(String(args.folderPath || ''), { approved });
      return {
        ok: res.ok,
        toolId,
        durationMs: Date.now() - t0,
        requiresApproval: res.requiresApproval,
        data: res,
        error: res.error || res.safetyReason,
      };
    }
    case 'files.find_project_folder': {
      const res = await findAndOpenProjectFolder(String(args.query || ''), {
        open: args.open !== false,
      });
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'documents.read_fast': {
      const res = readDocumentFast(String(args.filePath || ''), {
        maxChars: typeof args.maxChars === 'number' ? args.maxChars : undefined,
      });
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'documents.analyze_spreadsheet': {
      const res = analyzeSpreadsheetCsv(String(args.filePath || ''));
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'documents.inspect_pdf': {
      const res = inspectPdfBasic(String(args.filePath || ''));
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'coding.tree': {
      const data = inspectProjectTree({
        maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : 3,
      });
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'coding.read_files': {
      const paths = Array.isArray(args.paths) ? args.paths.map((p) => String(p)) : [];
      const data = readProjectFiles(paths);
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'coding.search': {
      const data = searchProjectCode(String(args.query || ''));
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'coding.check': {
      const res = await runProjectCheck(String(args.kind || 'test') as ProjectCheckKind);
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'coding.edit_with_backup': {
      const res = editProjectFileWithBackup({
        filePath: String(args.filePath || ''),
        content: String(args.content ?? ''),
        approved,
      });
      return {
        ok: res.ok,
        toolId,
        durationMs: Date.now() - t0,
        requiresApproval: res.requiresApproval,
        data: res,
        error: res.error || res.safetyReason,
      };
    }
    case 'desktop.cleanup_windows': {
      const mode = args.mode === 'close' ? 'close' : 'minimize';
      const res = await executeCloseUnnecessaryWindows({
        mode,
        keepTitles: Array.isArray(args.keepTitles) ? args.keepTitles.map((t) => String(t)) : undefined,
        approved,
      });
      return {
        ok: res.ok,
        toolId,
        durationMs: Date.now() - t0,
        requiresApproval: res.requiresApproval,
        data: res,
        error: res.error || res.safetyReason,
      };
    }
    case 'safety.screen_freeze': {
      if (args.frozen === undefined) {
        return { ok: true, toolId, durationMs: Date.now() - t0, data: getScreenFreezeStatus() };
      }
      const res = args.frozen
        ? await freezeScreenState({
            reason: typeof args.reason === 'string' ? args.reason : undefined,
            timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : undefined,
          })
        : await unfreezeScreenState({
            reason: typeof args.reason === 'string' ? args.reason : undefined,
          });
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res };
    }
    case 'files.dialog_and_upload': {
      const action = String(args.action || (args.mode ? 'drive' : 'validate'));
      if (action === 'validate') {
        const files = Array.isArray(args.filePaths) ? args.filePaths.map((f) => String(f)) : [];
        const data = validateUploadFiles(files, {
          accept: typeof args.accept === 'string' ? args.accept : undefined,
        });
        return { ok: data.ok, toolId, durationMs: Date.now() - t0, data, error: data.rejected[0]?.reason };
      }
      if (action === 'drag_drop') {
        if (!approved) {
          return {
            ok: false,
            toolId,
            durationMs: Date.now() - t0,
            requiresApproval: true,
            error: 'Approval required before executing desktop drag-and-drop.',
          };
        }
        const from = args.from as { x: number; y: number } | undefined;
        const to = args.to as { x: number; y: number } | undefined;
        if (!from || !to) {
          return { ok: false, toolId, durationMs: Date.now() - t0, error: 'from and to coordinates are required.' };
        }
        const res = await performDesktopDragAndDrop({ from, to });
        return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
      }
      const mode =
        args.mode === 'save' ? 'save' : args.mode === 'browse_folder' ? 'browse_folder' : 'open';
      if (mode === 'save' && !approved) {
        return {
          ok: false,
          toolId,
          durationMs: Date.now() - t0,
          requiresApproval: true,
          error: 'Approval required before saving/overwriting a file via Save dialog.',
        };
      }
      const files = Array.isArray(args.filePaths) ? args.filePaths.map((f) => String(f)) : [];
      const res = await driveWindowsFileDialog({
        mode,
        filePaths: files,
        targetDirectory: typeof args.targetDirectory === 'string' ? args.targetDirectory : undefined,
        accept: typeof args.accept === 'string' ? args.accept : undefined,
      });
      return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
    }
    case 'system.recovery_status': {
      const defaultDataDir = process.env.JARVIS_DATA_DIR
        ? path.resolve(process.env.JARVIS_DATA_DIR)
        : process.cwd();
      const dataDir = typeof args.dataDir === 'string' ? args.dataDir : defaultDataDir;
      const data = getRecoveryStatus(dataDir);
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'ui.analyze_unfamiliar': {
      let windowInfo = (args.windowInfo as WindowInfo | undefined) || null;
      let elements = Array.isArray(args.elements) ? (args.elements as UiElementNode[]) : [];
      if (elements.length === 0 && isElectronBridgeConnected()) {
        windowInfo = windowInfo || (await electronBridgeClient.inspectForegroundWindow());
        elements = await electronBridgeClient.queryUiaElements(80);
      }
      const layout = analyzeUnfamiliarUi({
        windowInfo,
        elements,
        viewportWidth: typeof args.viewportWidth === 'number' ? args.viewportWidth : undefined,
        viewportHeight: typeof args.viewportHeight === 'number' ? args.viewportHeight : undefined,
        previousFingerprint:
          typeof args.previousFingerprint === 'string' ? args.previousFingerprint : undefined,
      });
      const resolution =
        typeof args.targetQuery === 'string'
          ? resolveGroundedControl(layout, args.targetQuery)
          : undefined;
      return { ok: true, toolId, durationMs: Date.now() - t0, data: { layout, resolution } };
    }
    case 'system.diagnose_responsiveness': {
      let windows = Array.isArray(args.windows) ? (args.windows as WindowInfo[]) : [];
      if (windows.length === 0 && isElectronBridgeConnected()) {
        windows = await electronBridgeClient.listWindows();
      }
      const data = classifyResponsiveness({
        windows,
        targetWindowTitle:
          typeof args.targetWindowTitle === 'string' ? args.targetWindowTitle : undefined,
        cpuPercent: typeof args.cpuPercent === 'number' ? args.cpuPercent : undefined,
        ramUsedPercent: typeof args.ramUsedPercent === 'number' ? args.ramUsedPercent : undefined,
        ipcResponsive: typeof args.ipcResponsive === 'boolean' ? args.ipcResponsive : true,
        electronRendererUnresponsive: args.electronRendererUnresponsive === true,
      });
      return { ok: true, toolId, durationMs: Date.now() - t0, data };
    }
    case 'browser.advanced_action': {
      const action = String(args.action || 'status');
      try {
        switch (action) {
          case 'status':
            return { ok: true, toolId, durationMs: Date.now() - t0, data: playwrightDriver.getStatus() };
          case 'frames':
            return { ok: true, toolId, durationMs: Date.now() - t0, data: await playwrightDriver.inspectFrames() };
          case 'click_in_frame':
            return {
              ok: true,
              toolId,
              durationMs: Date.now() - t0,
              data: await playwrightDriver.clickInFrame(String(args.frameMatch || ''), String(args.target || '')),
            };
          case 'hover_select':
            return {
              ok: true,
              toolId,
              durationMs: Date.now() - t0,
              data: await playwrightDriver.hoverAndSelectMenu(
                String(args.hoverSelector || ''),
                String(args.target || ''),
                {
                  frameMatch: typeof args.frameMatch === 'string' ? args.frameMatch : undefined,
                },
              ),
            };
          case 'upload': {
            const files = Array.isArray(args.filePaths) ? args.filePaths.map((f) => String(f)) : [];
            const data = await playwrightDriver.uploadFiles(String(args.selector || 'input[type="file"]'), files, {
              expectedSuccessText: typeof args.expectedSuccessText === 'string' ? args.expectedSuccessText : undefined,
              frameMatch: typeof args.frameMatch === 'string' ? args.frameMatch : undefined,
              timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
            });
            return { ok: data.ok, toolId, durationMs: Date.now() - t0, data, error: data.error };
          }
          case 'upload_progress':
            return { ok: true, toolId, durationMs: Date.now() - t0, data: await playwrightDriver.inspectUploadProgress() };
          case 'detect_auth':
            return { ok: true, toolId, durationMs: Date.now() - t0, data: await playwrightDriver.detectAuthOrPermissionPrompt() };
          case 'scroll_lazy':
            return {
              ok: true,
              toolId,
              durationMs: Date.now() - t0,
              data: await playwrightDriver.scrollLazyLoad(
                typeof args.maxSteps === 'number' ? args.maxSteps : 4,
              ),
            };
          case 'tabs':
            return { ok: true, toolId, durationMs: Date.now() - t0, data: await playwrightDriver.listTabs() };
          case 'switch_tab':
            return {
              ok: true,
              toolId,
              durationMs: Date.now() - t0,
              data: await playwrightDriver.switchTab(Number(args.index || 0)),
            };
          case 'drag_drop':
            return {
              ok: true,
              toolId,
              durationMs: Date.now() - t0,
              data: await playwrightDriver.dragAndDrop(String(args.sourceSelector || ''), String(args.targetSelector || '')),
            };
          case 'download': {
            const res = await playwrightDriver.downloadWithVerification(
              String(args.triggerSelector || ''),
              String(args.targetDir || process.cwd()),
            );
            return { ok: res.ok, toolId, durationMs: Date.now() - t0, data: res, error: res.error };
          }
          default:
            return { ok: false, toolId, durationMs: Date.now() - t0, error: `Unknown browser action: ${action}` };
        }
      } catch (err) {
        return {
          ok: false,
          toolId,
          durationMs: Date.now() - t0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    default:
      return {
        ok: false,
        toolId,
        durationMs: Date.now() - t0,
        error: `Unknown modular tool: ${toolId}`,
      };
  }
}

export function buildAutonomousPlan(goal: string): {
  goal: string;
  intent: string;
  steps: AutonomousPlanStep[];
  recommendedTools: string[];
} {
  const g = String(goal || '').trim();
  const low = g.toLowerCase();
  const steps: AutonomousPlanStep[] = [
    { phase: 'UNDERSTAND', action: `Parse objective and safety constraints for: "${g.slice(0, 120)}"` },
  ];
  const recommendedTools: string[] = [];
  let intent = 'general_task';

  if (/\b(organize|clean up|sort)\b.*\b(downloads|desktop|documents|folder)\b/.test(low)) {
    intent = 'organize_folder';
    recommendedTools.push('files.organize_folder');
    steps.push(
      { phase: 'PLAN', action: 'Build dry-run categorization plan skipping secrets and existing folders.', toolId: 'files.organize_folder' },
      { phase: 'EXECUTE', action: 'Request user approval and move files with rollback manifest.', toolId: 'files.organize_folder', requiresApproval: true },
      { phase: 'OBSERVE', action: 'Confirm moved counts and manifest file creation.' },
      { phase: 'VERIFY', action: 'Report organized categories honestly.' },
    );
  } else if (/\b(discover|installed apps|webcam|microphone|bluetooth|hardware|battery|devices|what can you access)\b/.test(low)) {
    intent = 'pc_discovery';
    recommendedTools.push('system.discover_pc_features');
    steps.push(
      { phase: 'PLAN', action: 'Inspect host OS, CPU/RAM, storage, network, dev tools, active skills, and Windows PnP devices.' },
      { phase: 'EXECUTE', action: 'Run PC capability discovery.', toolId: 'system.discover_pc_features' },
      { phase: 'VERIFY', action: 'Report discovered capabilities and honestly note any platform limits.' },
    );
  } else if (/\b(performance|slow|lag|cpu|ram|memory|culprit|heating|fan)\b/.test(low)) {
    intent = 'performance_diagnosis';
    recommendedTools.push('system.diagnose_performance');
    steps.push(
      { phase: 'PLAN', action: 'Sample OS memory, CPU load, and top processes.' },
      { phase: 'EXECUTE', action: 'Run performance culprit diagnostic.', toolId: 'system.diagnose_performance' },
      { phase: 'VERIFY', action: 'Highlight top resource consumers and offer safe window cleanup if needed.' },
    );
  } else if (/\b(network|internet|wifi|dns|offline|ping|latency|connection)\b/.test(low)) {
    intent = 'network_diagnostics';
    recommendedTools.push('network.diagnostics');
    steps.push(
      { phase: 'PLAN', action: 'Inspect network interfaces, DNS lookup, and TCP/443 reachability.' },
      { phase: 'EXECUTE', action: 'Run non-shell network diagnostics.', toolId: 'network.diagnostics' },
      { phase: 'VERIFY', action: 'Report connectivity status and measured latency.' },
    );
  } else if (/\b(project|codebase|error|bug|fix|test|lint|build|vs ?code)\b/.test(low)) {
    intent = 'software_engineering';
    recommendedTools.push('coding.tree', 'coding.search', 'coding.read_files', 'coding.edit_with_backup', 'coding.check');
    steps.push(
      { phase: 'PLAN', action: 'Map project tree and search for relevant modules/errors.', toolId: 'coding.tree' },
      { phase: 'EXECUTE', action: 'Read target source files and diagnose root cause.', toolId: 'coding.read_files' },
      { phase: 'CORRECT', action: 'Propose minimal backup-protected edit (approval required).', toolId: 'coding.edit_with_backup', requiresApproval: true },
      { phase: 'VERIFY', action: 'Run allowlisted test/lint/build check and confirm zero regressions.', toolId: 'coding.check' },
    );
  } else if (/\b(upload|file picker|save dialog|open dialog|browse folder|drag and drop|drag-and-drop|attach file)\b/.test(low)) {
    intent = 'file_picker_upload';
    recommendedTools.push('files.dialog_and_upload', 'browser.advanced_action');
    steps.push(
      { phase: 'PLAN', action: 'Validate target files (type, size, secret-file block) and detect active dialog or browser file input.', toolId: 'files.dialog_and_upload' },
      { phase: 'EXECUTE', action: 'Select/upload file(s) via native UIA dialog or browser automation.', toolId: 'files.dialog_and_upload', requiresApproval: true },
      { phase: 'OBSERVE', action: 'Inspect upload progress, error banners, or dialog closure.' },
      { phase: 'VERIFY', action: 'Verify saved file on disk or upload confirmation text in DOM.', toolId: 'browser.advanced_action' },
    );
  } else if (/\b(restart|reboot|crash recovery|interrupted task|recovery status|startup with windows)\b/.test(low)) {
    intent = 'restart_recovery';
    recommendedTools.push('system.recovery_status');
    steps.push(
      { phase: 'PLAN', action: 'Read atomic recovery journal and reconcile interrupted or uncertain steps.' },
      { phase: 'EXECUTE', action: 'Query recovery journal status without repeating completed steps.', toolId: 'system.recovery_status' },
      { phase: 'VERIFY', action: 'Report interrupted tasks needing review and safe resume eligibility.' },
    );
  } else if (/\b(frozen|not responding|unresponsive|hung|stuck app|stalled)\b/.test(low)) {
    intent = 'freeze_recovery';
    recommendedTools.push('system.diagnose_responsiveness');
    steps.push(
      { phase: 'PLAN', action: 'Classify frozen app, overloaded host, unresponsive renderer, or system-wide freeze.' },
      { phase: 'EXECUTE', action: 'Diagnose responsiveness while checking unsaved-work risk and protected processes.', toolId: 'system.diagnose_responsiveness' },
      { phase: 'VERIFY', action: 'Apply safe recovery (wait/Escape/backoff) and require approval before terminating any process.' },
    );
  } else if (/\b(unfamiliar|new app|unknown interface|inspect ui|analyze ui|layout)\b/.test(low)) {
    intent = 'unfamiliar_ui';
    recommendedTools.push('ui.analyze_unfamiliar');
    steps.push(
      { phase: 'PLAN', action: 'Capture grounded UIA/DOM/OCR controls and classify window archetype and regions.' },
      { phase: 'EXECUTE', action: 'Build grounded layout map and detect layout fingerprint changes.', toolId: 'ui.analyze_unfamiliar' },
      { phase: 'VERIFY', action: 'Resolve target control strictly from observed elements without guessing coordinates.' },
    );
  } else if (/\b(iframe|nested frame|hover menu|dropdown|popup|lazy load|download|captcha|2fa)\b/.test(low)) {
    intent = 'advanced_browser';
    recommendedTools.push('browser.advanced_action');
    steps.push(
      { phase: 'PLAN', action: 'Check auth/CAPTCHA prompts, frames, tabs, and dynamic controls before acting.' },
      { phase: 'EXECUTE', action: 'Perform hover/frame/scroll/popup/download action safely.', toolId: 'browser.advanced_action' },
      { phase: 'VERIFY', action: 'Verify DOM state or downloaded file integrity on disk.' },
    );
  } else if (/\b(spreadsheet|csv|tsv|excel|table|columns)\b/.test(low)) {
    intent = 'spreadsheet_analysis';
    recommendedTools.push('documents.analyze_spreadsheet');
    steps.push(
      { phase: 'PLAN', action: 'Locate spreadsheet within allowed user folders.' },
      { phase: 'EXECUTE', action: 'Analyze columns, row count, and numeric summary statistics.', toolId: 'documents.analyze_spreadsheet' },
      { phase: 'VERIFY', action: 'Deliver concise spoken and written summary.' },
    );
  } else if (/\b(pdf|document|report|summarize|read)\b/.test(low)) {
    intent = 'document_reading';
    recommendedTools.push('documents.read_fast', 'documents.inspect_pdf');
    steps.push(
      { phase: 'PLAN', action: 'Select fast direct reader for text/PDF files before resorting to OCR.' },
      { phase: 'EXECUTE', action: 'Extract text and speech-ready summary.', toolId: 'documents.read_fast' },
      { phase: 'VERIFY', action: 'Summarize key points and disclose if OCR/viewer is needed for scans.' },
    );
  } else if (/\b(research|search|chrome|browser|report)\b/.test(low)) {
    intent = 'browser_research';
    recommendedTools.push('files.manage', 'browser.advanced_action');
    steps.push(
      { phase: 'PLAN', action: 'Open browser search, collect verifiable sources, and synthesize findings.' },
      { phase: 'EXECUTE', action: 'Perform search and draft structured report.', toolId: 'browser.advanced_action' },
      { phase: 'OBSERVE', action: 'Verify browser page content and saved report path.' },
      { phase: 'VERIFY', action: 'Confirm report saved cleanly (with approval if writing to disk).', toolId: 'files.manage', requiresApproval: true },
    );
  } else {
    steps.push(
      { phase: 'PLAN', action: 'Select appropriate modular desktop, file, browser, or AI tool.' },
      { phase: 'EXECUTE', action: 'Execute step safely through the unified tool hub or desktop agent.' },
      { phase: 'OBSERVE', action: 'Capture real output or fresh UIA/OCR/Vision observation.' },
      { phase: 'VERIFY', action: 'Verify outcome and recover cleanly on transient failures.' },
    );
  }

  steps.push({ phase: 'COMPLETE', action: 'Report verified results and any pending approvals honestly.' });
  return { goal: g, intent, steps, recommendedTools };
}

export interface RecoveryAttemptResult<T = unknown> {
  ok: boolean;
  usedMethod: string;
  attempts: Array<{ method: string; ok: boolean; error?: string; durationMs: number }>;
  result?: T;
  phases: Array<'UNDERSTAND' | 'PLAN' | 'EXECUTE' | 'OBSERVE' | 'DETECT FAILURE' | 'RECOVER' | 'VERIFY' | 'REPORT'>;
}

/**
 * Unified autonomous recovery runner: tries ordered strategies without repeating
 * a failing method blindly.
 */
export async function executeWithAutonomousRecovery<T>(
  strategies: Array<{
    name: string;
    run: () => Promise<{ ok: boolean; result?: T; error?: string }>;
  }>,
  verify?: (result: T | undefined) => boolean | Promise<boolean>,
): Promise<RecoveryAttemptResult<T>> {
  const attempts: RecoveryAttemptResult<T>['attempts'] = [];
  const phases: RecoveryAttemptResult<T>['phases'] = ['UNDERSTAND', 'PLAN'];

  for (let i = 0; i < strategies.length; i++) {
    const strat = strategies[i];
    const t0 = Date.now();
    phases.push('EXECUTE', 'OBSERVE');
    try {
      const outcome = await strat.run();
      if (outcome.ok) {
        const verified = verify ? await verify(outcome.result) : true;
        if (verified) {
          phases.push('VERIFY', 'REPORT');
          attempts.push({ method: strat.name, ok: true, durationMs: Date.now() - t0 });
          return { ok: true, usedMethod: strat.name, attempts, result: outcome.result, phases };
        }
        attempts.push({
          method: strat.name,
          ok: false,
          error: 'Post-action verification did not confirm success.',
          durationMs: Date.now() - t0,
        });
      } else {
        attempts.push({
          method: strat.name,
          ok: false,
          error: outcome.error || 'Strategy returned failure.',
          durationMs: Date.now() - t0,
        });
      }
    } catch (err) {
      attempts.push({
        method: strat.name,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - t0,
      });
    }
    if (i < strategies.length - 1) {
      phases.push('DETECT FAILURE', 'RECOVER');
    }
  }

  phases.push('DETECT FAILURE', 'REPORT');
  return { ok: false, usedMethod: '', attempts, phases };
}
