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

export type ModularToolCategory =
  | 'desktop'
  | 'files'
  | 'documents'
  | 'coding'
  | 'system'
  | 'network'
  | 'safety';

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
    recommendedTools.push('files.manage');
    steps.push(
      { phase: 'PLAN', action: 'Open browser search, collect verifiable sources, and synthesize findings.' },
      { phase: 'EXECUTE', action: 'Perform search and draft structured report.' },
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
