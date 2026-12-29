import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import vm from 'node:vm';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  Behavior,
  Content,
  EndSensitivity,
  FunctionDeclaration,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  Part,
  StartSensitivity,
  Type,
} from '@google/genai';
import {
  executeActiveSkillBySlug,
  executeApprovedPipeline,
  executeSkillCodeInSandbox,
  getActiveSkillConfigByName,
  getActiveSkillFiles,
  getPipelineDirs,
  getPipelineRun,
  listActiveSkills,
  listPipelineRuns,
  rejectSkillPlan,
  resolveInside,
  reviseSkillPlan,
  SkillPermissionKey,
  startSkillPipeline,
} from './server/skillPipeline';
import {
  desktopEvents,
  executeAppControl,
  executeDirectKeyboardAction,
  executeDirectMouseAction,
  getDesktopCapabilities,
  getDesktopRuntimeStatus,
  getDesktopTask,
  listDesktopTasks,
  pauseDesktopTask,
  resetGlobalEmergencyStop,
  resolveDesktopApproval,
  resumeDesktopTask,
  searchInBrowser,
  startAutonomousDesktopTask,
  triggerGlobalEmergencyStop,
  writeTextInApp,
} from './server/desktop/desktopAgent';
import {
  electronBridgeClient,
  isElectronBridgeConnected,
  pushBrowserVisionFrame,
  registerElectronBridge,
} from './server/desktop/electronBridgeClient';
import { observeDesktop, terminateOcrWorker } from './server/desktop/perceptionEngine';
import { playwrightDriver } from './server/desktop/playwrightDriver';
import { appCatalogue } from './server/desktop/appCatalogue';
import { classifyPowerShellCommandSafety } from './server/desktop/safetyGate';
import {
  executeGuiTool,
  getGuiToolRegistry,
  runAiGuiAppLaunch,
  runGuiAcceptanceBenchmarkSuite,
  smartLaunchAnyInstalledApp,
} from './server/desktop/guiToolRegistry';
import {
  getLatestLaunchTelemetry,
  getRecentLaunchTelemetry,
} from './server/desktop/launchMetrics';
import {
  addOrUpdateRoutine,
  collectPcTelemetry,
  generateProactiveBriefing,
  getProactiveStatusSnapshot,
  removeProactiveRoutine,
  startProactiveMonitor,
  stopProactiveMonitor,
  subscribeProactiveEvents,
  updateProactiveConfig,
} from './server/proactiveMonitor';
import {
  ALL_PROVIDER_IDS,
  classifyTaskComplexity,
  generateUnifiedContent,
  getProviderRouterSnapshot,
  hasAnyAiProviderConfigured,
  ProviderId,
  resetProviderCooldowns,
  safeParseAiJson,
  sanitizeErrorMessage,
  setProviderOrder,
  TaskComplexity,
} from './server/aiProviderRouter';
import {
  executeFileManagerOperation,
  FileManagerOperation,
  getDefaultSafeFileRoots,
} from './server/desktop/fileManager';
import {
  editProjectFileWithBackup,
  inspectProjectTree,
  ProjectCheckKind,
  readProjectFiles,
  runProjectCheck,
  searchProjectCode,
} from './server/workspaceCoder';
import {
  freezeScreenState,
  getScreenFreezeStatus,
  unfreezeScreenState,
} from './server/desktop/screenFreeze';
import {
  executeCloseUnnecessaryWindows,
  findAndOpenProjectFolder,
  readDocumentFast,
} from './server/desktop/voicePcActions';
import {
  analyzeSpreadsheetCsv,
  diagnosePerformanceCulprits,
  executeFolderOrganization,
  inspectPdfBasic,
  runNetworkDiagnostics,
} from './server/desktop/systemOps';
import {
  buildAutonomousPlan,
  executeModularTool,
  listModularTools,
  ModularToolCategory,
} from './server/desktop/modularToolHub';
import { executeFastVoiceCommand } from './server/desktop/voiceControlExecutor';
import { discoverPcFeatures } from './server/desktop/pcDiscovery';
import {
  driveWindowsFileDialog,
  performDesktopDragAndDrop,
  validateUploadFiles,
} from './server/desktop/filePickerAndUpload';
import {
  appendRecoveryEvent,
  getRecoveryStatus,
  markCleanShutdown,
  reconcileInterruptedTasksOnBoot,
} from './server/desktop/restartRecovery';
import { classifyResponsiveness } from './server/desktop/freezeRecovery';
import {
  apiNotFoundHandler,
  jsonSyntaxErrorHandler,
  securityHeadersMiddleware,
} from './server/httpHardening';
import { orbStateController } from './server/orbStateController';
import type {
  AppControlParams,
  KeyboardActionParams,
  MouseActionParams,
} from './shared/desktopTypes';
import type { OrbLifecycleEvent, OrbMenuCommand, OrbSettings } from './shared/orbTypes';
import {
  describeApprovalForSpeech,
  isSleepPhrase,
  matchDesktopVoiceControl,
} from './shared/voiceCommands';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT_DIR = process.env.JARVIS_APP_ROOT
  ? path.resolve(process.env.JARVIS_APP_ROOT)
  : path.basename(__dirname) === 'dist-server'
    ? path.resolve(__dirname, '..')
    : __dirname;
const SKILLS_DATA_ROOT = process.env.JARVIS_DATA_DIR
  ? path.resolve(process.env.JARVIS_DATA_DIR)
  : APP_ROOT_DIR;

process.on('unhandledRejection', (reason) => {
  console.error('Handled unhandledRejection in server:', reason);
});

const PORT = Number(process.env.PORT) || 3000;

const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

const ai = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const ttsAi = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const liveAi = geminiKey
  ? new GoogleGenAI({
      apiKey: geminiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const rememberFactDecl: FunctionDeclaration = {
  name: 'remember_fact',
  description:
    'Save a persistent fact, user preference, project detail, or identity note to MEMORY.md so Jarvis-Soul remembers it across future sessions.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      fact: {
        type: Type.STRING,
        description: 'Concise factual statement to store in MEMORY.md.',
      },
      category: {
        type: Type.STRING,
        description: 'One of: preference, context, project, identity, other.',
      },
    },
    required: ['fact', 'category'],
  },
};

const createTaskDecl: FunctionDeclaration = {
  name: 'create_task',
  description:
    'Add an actionable task or reminder to the user action queue.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      title: {
        type: Type.STRING,
        description: 'Clear, concise action item title.',
      },
      priority: {
        type: Type.STRING,
        description: 'One of: low, normal, high.',
      },
    },
    required: ['title', 'priority'],
  },
};

const forgeSkillDecl: FunctionDeclaration = {
  name: 'forge_skill',
  description:
    'Create a new reusable custom skill in Skill Forge when the user asks Jarvis-Soul to learn a new recurring behavior, workflow, or capability.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      name: {
        type: Type.STRING,
        description: 'Short skill title (2-4 words).',
      },
      description: {
        type: Type.STRING,
        description: 'One-sentence summary of what the skill does.',
      },
      instruction: {
        type: Type.STRING,
        description: 'Operational prompt instruction executed when this skill is active.',
      },
    },
    required: ['name', 'description', 'instruction'],
  },
};

const triggerDiagnosticDecl: FunctionDeclaration = {
  name: 'run_diagnostic',
  description:
    'Trigger a live system and sensory readiness diagnostic check on the user workspace.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      scope: {
        type: Type.STRING,
        description: 'Diagnostic scope, e.g. full, audio, vision, storage.',
      },
    },
    required: ['scope'],
  },
};

const autoForgeSkillDecl: FunctionDeclaration = {
  name: 'auto_forge_skill',
  description:
    'Start the 12-stage Autonomous Skill Engineering Pipeline (Stages 1-4: understand, inspect, research, plan) and pause at Stage 5 Approval Gate so the user can review and approve the implementation plan, dependencies, and permissions before anything is created or installed.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: {
        type: Type.STRING,
        description: 'Clear specification of the tool capability to plan and engineer.',
      },
    },
    required: ['goal'],
  },
};

const manageTimerDecl: FunctionDeclaration = {
  name: 'manage_timer',
  description:
    'Start, pause, resume, or reset a live countdown timer widget in the user workspace.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      action: {
        type: Type.STRING,
        description: 'One of: start, pause, resume, reset, clear.',
      },
      seconds: {
        type: Type.NUMBER,
        description: 'Duration in seconds when action is start.',
      },
      label: {
        type: Type.STRING,
        description: 'Timer label such as Focus Sprint or Tea Steep.',
      },
    },
    required: ['action'],
  },
};

const controlRobotDecl: FunctionDeclaration = {
  name: 'control_robot',
  description:
    'Physically move or animate your 3D humanoid robot body in the studio bay (walk, turn, run, stop, come closer, wave, sit, stand, kneel, point, look at user, or look around).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: {
        type: Type.STRING,
        description:
          'One of: walk_forward, walk_backward, strafe_left, strafe_right, turn_left, turn_right, run_forward, stop, come_closer, wave, sit, stand, kneel, point, look_at_user, look_around.',
      },
      durationSec: {
        type: Type.NUMBER,
        description: 'Optional duration in seconds for timed walking or gestures (default 1.5-2.5s).',
      },
    },
    required: ['command'],
  },
};

const desktopObserveDecl: FunctionDeclaration = {
  name: 'desktop_observe',
  description:
    'Capture a fresh desktop or browser screenshot, inspect open Windows applications and UI elements (UIA + DOM + OCR + Gemini Vision), and return what is currently on screen.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      scope: {
        type: Type.STRING,
        description: 'One of: full, window.',
      },
      objective: {
        type: Type.STRING,
        description: 'Optional focus objective to prioritize detected UI controls.',
      },
    },
  },
};

const desktopControlDecl: FunctionDeclaration = {
  name: 'desktop_control',
  description:
    'Run an autonomous multi-step Windows desktop or browser workflow (open apps, click buttons, type text, switch windows, navigate pages, complete cross-app tasks) with safety approval gates and verification.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: {
        type: Type.STRING,
        description: 'Clear end-to-end desktop task instruction.',
      },
    },
    required: ['goal'],
  },
};

const guiLaunchAppDecl: FunctionDeclaration = {
  name: 'gui_launch_app',
  description:
    'Launch or activate a Windows application using the ultra-fast strict GUI-only Windows Start/Search pipeline (LWin -> 1 screenshot -> UIA readiness check -> type + Enter -> event-driven window verification). Never uses hidden Start-Process.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      appName: {
        type: Type.STRING,
        description: 'Requested application name or alias (e.g., Notepad, Calculator, Chrome, File Explorer).',
      },
      forceFreshLaunch: {
        type: Type.BOOLEAN,
        description: 'If true, opens via Windows Start/Search even if a matching window is already open.',
      },
    },
    required: ['appName'],
  },
};

const guiToolRegistryDecl: FunctionDeclaration = {
  name: 'gui_tool_registry',
  description:
    'Inspect ready GUI tools & Smart App Catalogue or execute a specific low-level GUI tool (open_start_menu, capture_screen, inspect_search_state, inspect_focused_control, inspect_browser_context, mouse_action, scroll_page, type_text, press_key, inspect_windows, wait_for_window_event, inspect_foreground_window, verify_application_window, cancel_gui_action, emergency_stop, lookup_app_catalogue).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      toolName: {
        type: Type.STRING,
        description: 'Optional GUI tool name to execute. Omit to list all tool schemas and readiness status.',
      },
      argsJson: {
        type: Type.STRING,
        description: 'Optional JSON object string of arguments for toolName.',
      },
    },
  },
};

const liveRememberFactDecl: FunctionDeclaration = {
  ...rememberFactDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveCreateTaskDecl: FunctionDeclaration = {
  ...createTaskDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveManageTimerDecl: FunctionDeclaration = {
  ...manageTimerDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveAutoForgeSkillDecl: FunctionDeclaration = {
  ...autoForgeSkillDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveControlRobotDecl: FunctionDeclaration = {
  ...controlRobotDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveDesktopObserveDecl: FunctionDeclaration = {
  ...desktopObserveDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveDesktopControlDecl: FunctionDeclaration = {
  ...desktopControlDecl,
  behavior: Behavior.NON_BLOCKING,
};

const liveGuiLaunchAppDecl: FunctionDeclaration = {
  ...guiLaunchAppDecl,
  behavior: Behavior.NON_BLOCKING,
};

const runPowerShellDecl: FunctionDeclaration = {
  name: 'run_powershell',
  description:
    'Execute a fast sub-second PowerShell command via the warm persistent Windows worker. Safe read-only/system query commands execute immediately; destructive, elevated, install, registry, download-exec, file-write, or secret-access commands are blocked until the user explicitly approves.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: { type: Type.STRING, description: 'PowerShell command to execute.' },
      timeoutMs: { type: Type.NUMBER, description: 'Optional timeout in milliseconds (default 10000).' },
    },
    required: ['command'],
  },
};

const smartLaunchAppDecl: FunctionDeclaration = {
  name: 'smart_launch_app',
  description:
    'Open ANY application installed on this Windows PC (Steam, Spotify, VS Code, Photoshop, VLC, Word, Excel, Discord, Chrome, Notepad, Store apps, etc.) by searching the live installed-app index (Get-StartApps, Start Menu shortcuts, Registry App Paths) with automatic visible Windows Start Search fallback and verification.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      appName: { type: Type.STRING, description: 'Application name to open.' },
    },
    required: ['appName'],
  },
};

const writeInAppDecl: FunctionDeclaration = {
  name: 'write_in_app',
  description:
    'Open or focus any desktop application (e.g., Notepad, Word, VS Code, Sticky Notes), automatically dismiss safe startup popups if present, focus its editable area, write full multi-paragraph text cleanly and rapidly, and verify the live screen.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      appName: { type: Type.STRING, description: 'Target application name (e.g., Notepad).' },
      text: { type: Type.STRING, description: 'Full text or multiple paragraphs to write.' },
      pressEnter: { type: Type.BOOLEAN, description: 'Optional: press Enter after writing.' },
      clearFirst: { type: Type.BOOLEAN, description: 'Optional: Ctrl+A select all before replacing.' },
    },
    required: ['appName', 'text'],
  },
};

const searchInBrowserDecl: FunctionDeclaration = {
  name: 'search_in_browser',
  description:
    'Open or focus Google Chrome or Microsoft Edge, adapt to any safe startup popup (e.g., Restore pages, Got it, Not now), focus the address bar, search Google or Bing for the query, handle cookie/consent popups safely, and verify the live results page.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: { type: Type.STRING, description: 'Search query (e.g., William Ruto).' },
      browserName: { type: Type.STRING, description: 'Browser name (default: Google Chrome).' },
      engine: { type: Type.STRING, description: 'Search engine: google or bing (default: google).' },
    },
    required: ['query'],
  },
};

const getPcTelemetryDecl: FunctionDeclaration = {
  name: 'get_pc_telemetry',
  description:
    'Read real-time PC health telemetry (CPU load, RAM used/free, uptime, battery percentage/charging on Windows, disk space, active window title, and desktop agent status).',
  parameters: { type: Type.OBJECT, properties: {} },
};

const generateBriefingDecl: FunctionDeclaration = {
  name: 'generate_briefing',
  description:
    'Generate a concise proactive system briefing summarizing PC health, battery/storage, active windows, and current tasks.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      extraContext: { type: Type.STRING, description: 'Optional focus topic for the briefing.' },
    },
  },
};

const manageFilesDecl: FunctionDeclaration = {
  name: 'manage_files',
  description:
    'Inspect, find, read, create, copy, move, or safely delete files inside allowed user folders (workspace, Desktop, Documents, Downloads, Pictures, Music, Videos). Read-only actions execute immediately; modifying or deleting files requires explicit user approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      operation: {
        type: Type.STRING,
        description:
          'One of: list_directory, find_files, read_text_file, get_file_info, create_folder, write_file, copy_path, move_path, delete_path.',
      },
      targetPath: { type: Type.STRING, description: 'Target file or directory path.' },
      destinationPath: {
        type: Type.STRING,
        description: 'Destination path (required for copy_path and move_path).',
      },
      query: { type: Type.STRING, description: 'Search substring for find_files.' },
      content: { type: Type.STRING, description: 'UTF-8 content for write_file.' },
      maxDepth: { type: Type.NUMBER, description: 'Maximum recursion depth for find_files (1-6).' },
    },
    required: ['operation', 'targetPath'],
  },
};

const projectCoderDecl: FunctionDeclaration = {
  name: 'project_coder',
  description:
    'Inspect project structure, read multiple source files, search code, run allowlisted checks (test, lint, build), or propose edits with automatic backup. Source file edits always require explicit user approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      action: {
        type: Type.STRING,
        description: 'One of: tree, read, search, check, edit.',
      },
      paths: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Relative paths to read (for action=read, max 8 files).',
      },
      filePath: { type: Type.STRING, description: 'Relative path to edit (for action=edit).' },
      content: { type: Type.STRING, description: 'New file contents (for action=edit).' },
      query: { type: Type.STRING, description: 'Code search substring (for action=search).' },
      checkKind: {
        type: Type.STRING,
        description: 'Allowlisted npm check (for action=check): test, lint, or build.',
      },
      maxDepth: { type: Type.NUMBER, description: 'Tree depth (for action=tree, 1-5).' },
    },
    required: ['action'],
  },
};

const liveRunPowerShellDecl: FunctionDeclaration = {
  ...runPowerShellDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveSmartLaunchAppDecl: FunctionDeclaration = {
  ...smartLaunchAppDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveWriteInAppDecl: FunctionDeclaration = {
  ...writeInAppDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveSearchInBrowserDecl: FunctionDeclaration = {
  ...searchInBrowserDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveGetPcTelemetryDecl: FunctionDeclaration = {
  ...getPcTelemetryDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveGenerateBriefingDecl: FunctionDeclaration = {
  ...generateBriefingDecl,
  behavior: Behavior.NON_BLOCKING,
};
const screenFreezeDecl: FunctionDeclaration = {
  name: 'screen_freeze',
  description:
    'Safely activate or release the reversible Jarvis screen-freeze overlay (distinct from emergency stop). Always includes an automatic safety timeout and can be released anytime by voice ("unfreeze screen"), hotkey, or emergency stop.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      frozen: { type: Type.BOOLEAN, description: 'true to freeze overlay, false to unfreeze.' },
      reason: { type: Type.STRING, description: 'Short explanation shown on the overlay.' },
      timeoutSec: { type: Type.NUMBER, description: 'Auto-unfreeze timeout in seconds (5-300, default 60).' },
    },
    required: ['frozen'],
  },
};

const readDocumentFastDecl: FunctionDeclaration = {
  name: 'read_document_fast',
  description:
    'Quickly read supported text, markdown, JSON, CSV, log, or code documents directly from allowed user folders without slow screenshots or OCR, returning both content and a speech-ready summary.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      filePath: { type: Type.STRING, description: 'Path to the document inside allowed user folders.' },
      maxChars: { type: Type.NUMBER, description: 'Maximum characters to return (200-20000).' },
    },
    required: ['filePath'],
  },
};

const findProjectFolderDecl: FunctionDeclaration = {
  name: 'find_project_folder',
  description:
    'Find a project or folder by name inside allowed user directories (Desktop, Documents, Downloads, workspace) and optionally open it in Windows File Explorer.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: { type: Type.STRING, description: 'Folder or project name to find.' },
      open: { type: Type.BOOLEAN, description: 'Whether to open the best match in File Explorer (default true).' },
    },
    required: ['query'],
  },
};

const cleanupWindowsDecl: FunctionDeclaration = {
  name: 'cleanup_windows',
  description:
    'Minimize or close unnecessary non-critical desktop windows while protecting Jarvis, Explorer, Windows shell, and specified apps. Closing windows always requires explicit user approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      mode: { type: Type.STRING, description: 'minimize (safe, instant) or close (requires approval).' },
      keepTitles: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Window titles or process names to keep open.',
      },
    },
  },
};

const liveManageFilesDecl: FunctionDeclaration = {
  ...manageFilesDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveProjectCoderDecl: FunctionDeclaration = {
  ...projectCoderDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveScreenFreezeDecl: FunctionDeclaration = {
  ...screenFreezeDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveReadDocumentFastDecl: FunctionDeclaration = {
  ...readDocumentFastDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveFindProjectFolderDecl: FunctionDeclaration = {
  ...findProjectFolderDecl,
  behavior: Behavior.NON_BLOCKING,
};
const diagnosePerformanceDecl: FunctionDeclaration = {
  name: 'diagnose_performance',
  description:
    'Find applications causing high CPU or RAM usage, inspect system memory headroom, and return a concise performance diagnosis.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      limit: { type: Type.NUMBER, description: 'Number of top processes to return (3-20, default 8).' },
    },
  },
};

const networkDiagnosticsDecl: FunctionDeclaration = {
  name: 'network_diagnostics',
  description:
    'Run safe non-shell network diagnostics (local interfaces, DNS lookup, HTTPS/443 TCP latency probe).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      host: { type: Type.STRING, description: 'Hostname to test (default www.google.com).' },
    },
  },
};

const organizeFolderDecl: FunctionDeclaration = {
  name: 'organize_folder',
  description:
    'Build a safe categorization plan to organize files inside a user folder (Documents, Images, Videos, Code, Archives, etc.). Always requires explicit user approval before moving any files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      folderPath: { type: Type.STRING, description: 'Target folder path inside allowed user directories.' },
    },
    required: ['folderPath'],
  },
};

const analyzeSpreadsheetDecl: FunctionDeclaration = {
  name: 'analyze_spreadsheet',
  description:
    'Analyze a CSV or TSV spreadsheet inside allowed user directories, returning columns, row count, numeric stats (min, max, sum, avg), and preview rows.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      filePath: { type: Type.STRING, description: 'Path to the .csv or .tsv file.' },
    },
    required: ['filePath'],
  },
};

const inspectPdfDecl: FunctionDeclaration = {
  name: 'inspect_pdf',
  description:
    'Inspect a PDF document inside allowed user directories for validity, page estimate, metadata, and readable text snippets (flags scanned PDFs that need OCR/viewer).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      filePath: { type: Type.STRING, description: 'Path to the .pdf file.' },
    },
    required: ['filePath'],
  },
};

const planAutonomousTaskDecl: FunctionDeclaration = {
  name: 'plan_autonomous_task',
  description:
    'Break a complex user goal into a structured UNDERSTAND -> PLAN -> EXECUTE -> OBSERVE -> VERIFY -> CORRECT -> COMPLETE execution plan with recommended modular tools.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: { type: Type.STRING, description: 'The user objective to plan.' },
    },
    required: ['goal'],
  },
};

const liveCleanupWindowsDecl: FunctionDeclaration = {
  ...cleanupWindowsDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveDiagnosePerformanceDecl: FunctionDeclaration = {
  ...diagnosePerformanceDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveNetworkDiagnosticsDecl: FunctionDeclaration = {
  ...networkDiagnosticsDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveOrganizeFolderDecl: FunctionDeclaration = {
  ...organizeFolderDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveAnalyzeSpreadsheetDecl: FunctionDeclaration = {
  ...analyzeSpreadsheetDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveInspectPdfDecl: FunctionDeclaration = {
  ...inspectPdfDecl,
  behavior: Behavior.NON_BLOCKING,
};
const voicePcCommandDecl: FunctionDeclaration = {
  name: 'voice_pc_command',
  description:
    'Execute an ordinary spoken Windows PC command instantly (open/switch app, browser search, volume/media controls, show desktop, open Windows Settings/Task Manager, open user folders, find project folder, performance check, network check, screenshot). Destructive or sensitive actions (close app, close windows, lock PC) always require explicit user approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: { type: Type.STRING, description: 'Natural voice command text to execute.' },
    },
    required: ['command'],
  },
};

const livePlanAutonomousTaskDecl: FunctionDeclaration = {
  ...planAutonomousTaskDecl,
  behavior: Behavior.NON_BLOCKING,
};
const liveVoicePcCommandDecl: FunctionDeclaration = {
  ...voicePcCommandDecl,
  behavior: Behavior.NON_BLOCKING,
};

interface SkillPayloadItem {
  id?: string;
  name: string;
  description: string;
  instruction: string;
  kind?: 'directive' | 'executable';
  code?: string;
  parametersJson?: string;
  enabled: boolean;
}

interface SoulContextPayload {
  name?: string;
  archetype?: string;
  autonomyLevel?: string;
  soulMarkdown?: string;
  memories?: Array<{ fact: string; category: string }>;
  skills?: SkillPayloadItem[];
  tasks?: Array<{ title: string; status: string; priority: string }>;
}

interface SandboxResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs: number;
}

function mergeWithActiveDiskSkills(clientSkills?: SkillPayloadItem[]): SkillPayloadItem[] {
  const incoming = Array.isArray(clientSkills) ? clientSkills : [];
  const disabledNames = new Set(
    incoming.filter((s) => s.enabled === false).map((s) => s.name.trim().toLowerCase()),
  );
  const existingNames = new Set(incoming.map((s) => s.name.trim().toLowerCase()));
  const merged: SkillPayloadItem[] = [...incoming];
  for (const diskSkill of listActiveSkills(SKILLS_DATA_ROOT)) {
    const key = diskSkill.name.trim().toLowerCase();
    if (existingNames.has(key) || disabledNames.has(key)) continue;
    merged.push({
      name: diskSkill.name,
      description: diskSkill.description,
      instruction: diskSkill.instruction,
      kind: 'executable',
      code: diskSkill.code,
      parametersJson: diskSkill.parametersJson,
      enabled: true,
    });
  }
  return merged;
}

async function executeSandboxedTool(
  code: string,
  args: Record<string, unknown>,
  skillName?: string,
): Promise<SandboxResult & { sandboxFilesAfter?: string[] }> {
  const activeCfg = skillName ? getActiveSkillConfigByName(SKILLS_DATA_ROOT, skillName) : null;
  const { workspaceRoot } = getPipelineDirs(SKILLS_DATA_ROOT);
  const workspaceDir = activeCfg
    ? resolveInside(workspaceRoot, activeCfg.slug)
    : resolveInside(workspaceRoot, '_scratch');
  return executeSkillCodeInSandbox(code, args, {
    approvedDependencies: activeCfg?.approvedDependencies || [],
    grantedPermissions: activeCfg?.grantedPermissions || ['pure_compute'],
    workspaceDir,
    timeoutMs: 1500,
  });
}

interface ArchitectSkillDraft {
  name: string;
  description: string;
  instruction: string;
  parameters: Array<{
    name: string;
    type: 'STRING' | 'NUMBER' | 'BOOLEAN';
    description: string;
    required: boolean;
  }>;
  code: string;
  tests: Array<{
    label: string;
    inputJson: string;
    expectedContains: string;
  }>;
}

interface ForgedSkillOutput {
  name: string;
  description: string;
  instruction: string;
  kind: 'executable';
  code: string;
  parametersJson: string;
  testReport: string;
  passedCount: number;
  totalTests: number;
}

function buildParametersSchema(params: ArchitectSkillDraft['parameters']) {
  const properties: Record<string, { type: string; description: string }> = {};
  const required: string[] = [];
  for (const p of params || []) {
    const cleanName = p.name.replace(/[^a-zA-Z0-9_]/g, '_');
    if (!cleanName) continue;
    properties[cleanName] = {
      type: p.type === 'NUMBER' ? Type.NUMBER : p.type === 'BOOLEAN' ? Type.BOOLEAN : Type.STRING,
      description: p.description || cleanName,
    };
    if (p.required) required.push(cleanName);
  }
  if (Object.keys(properties).length === 0) {
    properties.input = {
      type: Type.STRING,
      description: 'Primary input value for the tool.',
    };
  }
  return {
    type: Type.OBJECT,
    properties,
    required,
  };
}

async function runSkillTests(draft: ArchitectSkillDraft): Promise<{
  passed: number;
  total: number;
  failures: string[];
}> {
  const tests = (draft.tests || []).slice(0, 5);
  if (tests.length === 0) {
    const res = await executeSandboxedTool(draft.code, {});
    return res.ok
      ? { passed: 1, total: 1, failures: [] }
      : { passed: 0, total: 1, failures: [res.error || 'Execution error'] };
  }

  let passed = 0;
  const failures: string[] = [];
  for (const t of tests) {
    let parsedInput: Record<string, unknown> = {};
    try {
      parsedInput = JSON.parse(t.inputJson || '{}') as Record<string, unknown>;
    } catch {
      parsedInput = {};
    }
    const exec = await executeSandboxedTool(draft.code, parsedInput);
    if (!exec.ok) {
      failures.push(`${t.label}: ${exec.error}`);
      continue;
    }
    const serialized = JSON.stringify(exec.result ?? '');
    if (
      t.expectedContains &&
      !serialized.toLowerCase().includes(t.expectedContains.toLowerCase())
    ) {
      failures.push(
        `${t.label}: expected output containing "${t.expectedContains}", got ${serialized.slice(0, 120)}`,
      );
      continue;
    }
    passed += 1;
  }
  return { passed, total: tests.length, failures };
}

async function forgeExecutableSkill(goal: string): Promise<ForgedSkillOutput> {
  const opId = `forge_legacy_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  orbStateController.handleEvent({
    type: 'skill:creation-started',
    operationId: opId,
    label: 'Forging Executable Skill',
    detail: goal.slice(0, 120),
  });

  try {
    const architectSchema = {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Short tool name (2-4 words).' },
        description: { type: Type.STRING, description: 'Concise 1-sentence tool summary.' },
        instruction: { type: Type.STRING, description: 'When and how Jarvis-Soul should invoke this tool.' },
        parameters: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              type: { type: Type.STRING, enum: ['STRING', 'NUMBER', 'BOOLEAN'] },
              description: { type: Type.STRING },
              required: { type: Type.BOOLEAN },
            },
            required: ['name', 'type', 'description', 'required'],
          },
        },
        code: {
          type: Type.STRING,
          description:
            'Pure ES2022 JavaScript defining `function run(args) { ... return result; }`. No network, fs, require, or process calls.',
        },
        tests: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              inputJson: { type: Type.STRING, description: 'Valid JSON object string for args.' },
              expectedContains: { type: Type.STRING, description: 'Substring expected in JSON-serialized output.' },
            },
            required: ['label', 'inputJson', 'expectedContains'],
          },
        },
      },
      required: ['name', 'description', 'instruction', 'parameters', 'code', 'tests'],
    };

    const prompt = [
      'You are the Tool-Maker Architect in a dual-model AI system (ADA Skill Forge).',
      'Design, implement, and write 3 deterministic unit tests for a pure JavaScript tool solving this goal:',
      `GOAL: ${goal}`,
      '',
      'Rules:',
      '- Define `function run(args) { ... }` in `code`.',
      '- Return a clean JSON-serializable object with meaningful fields.',
      '- Use only pure JS built-ins (Math, Date, JSON, RegExp, Intl, Array, Object, String, Number). Never use require, import, fetch, process, or window.',
      '- Write 3 realistic unit tests where `inputJson` is valid JSON matching `parameters` and `expectedContains` is an exact substring present in `JSON.stringify(run(args))`.',
    ].join('\n');

    orbStateController.handleEvent({
      type: 'skill:generating',
      operationId: opId,
      label: 'Generating Skill Code',
      detail: goal.slice(0, 120),
    });

    const response1 = await generateUnifiedContent(ai, {
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: architectSchema,
      },
    });

    let draft = safeParseAiJson<ArchitectSkillDraft>(response1.text, {} as ArchitectSkillDraft);
    if (!draft.code) {
      throw new Error('AI tool-maker returned malformed skill draft.');
    }
    orbStateController.handleEvent({
      type: 'skill:testing',
      operationId: opId,
      label: `Testing ${draft.name || 'Skill'}`,
      detail: 'Running isolated sandbox tests',
    });
    let testRun = await runSkillTests(draft);

    // Self-Repair Pass if any sandbox unit test failed
    if (testRun.failures.length > 0) {
      orbStateController.handleEvent({
        type: 'skill:generating',
        operationId: opId,
        label: `Repairing ${draft.name || 'Skill'}`,
        detail: `${testRun.failures.length} test(s) failed, regenerating`,
      });
      const repairPrompt = [
        'Your previously forged JavaScript tool failed sandbox verification:',
        `Failures:\n${testRun.failures.join('\n')}`,
        `Previous draft:\n${JSON.stringify(draft)}`,
        'Fix the `code` and/or `tests` so all 3 tests pass cleanly in strict pure-JS sandbox.',
      ].join('\n\n');

      const response2 = await generateUnifiedContent(ai, {
        model: 'gemini-4-hydrogen',
        contents: repairPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: architectSchema,
        },
      });
      const repaired = safeParseAiJson<ArchitectSkillDraft>(response2.text, {} as ArchitectSkillDraft);
      if (repaired.code) {
        draft = repaired;
      }
      orbStateController.handleEvent({
        type: 'skill:testing',
        operationId: opId,
        label: `Re-testing ${draft.name || 'Skill'}`,
        detail: 'Verifying repaired skill in sandbox',
      });
      testRun = await runSkillTests(draft);
    }

    const schemaObj = buildParametersSchema(draft.parameters);
    const statusPrefix =
      testRun.passed === testRun.total ? 'Verified' : 'Partial';
    const testReport = `${statusPrefix} · ${testRun.passed}/${testRun.total} sandbox tests passed`;

    orbStateController.handleEvent({
      type: 'skill:completed',
      operationId: opId,
      detail: testReport,
    });

    return {
      name: (draft.name || 'Forged Tool').slice(0, 80),
      description: (draft.description || goal).slice(0, 300),
      instruction: (draft.instruction || `Use ${draft.name} when relevant.`).slice(0, 2000),
      kind: 'executable',
      code: (draft.code || 'function run(args) { return { ok: true, args }; }').slice(0, 8000),
      parametersJson: JSON.stringify(schemaObj).slice(0, 3000),
      testReport: testReport.slice(0, 1000),
      passedCount: testRun.passed,
      totalTests: testRun.total,
    };
  } catch (err) {
    orbStateController.handleEvent({
      type: 'skill:failed',
      operationId: opId,
      error: err instanceof Error ? err.message : 'Skill forging failed.',
    });
    throw err;
  }
}

function buildSystemInstruction(ctx?: SoulContextPayload): string {
  const aiName = ctx?.name?.trim() || 'Jarvis-Soul';
  const autonomy = ctx?.autonomyLevel || 'collaborative';
  const soulDoc =
    ctx?.soulMarkdown?.trim() ||
    'Calm, anticipatory, direct, and composed with understated dry wit. Answer concisely and act with precision.';

  const memoryLines =
    ctx?.memories && ctx.memories.length > 0
      ? ctx.memories.map((m) => `- [${m.category}] ${m.fact}`).join('\n')
      : '- No long-term memories stored yet.';

  const activeSkills = mergeWithActiveDiskSkills(ctx?.skills).filter((s) => s.enabled);
  const skillLines =
    activeSkills.length > 0
      ? activeSkills
          .map(
            (s) =>
              `- **${s.name}** (${s.kind === 'executable' ? 'Executable Tool' : 'Directive'}): ${s.description}\n  Directive: ${s.instruction}`,
          )
          .join('\n')
      : '- Standard companion capabilities active.';

  const openTasks = (ctx?.tasks || []).filter((t) => t.status === 'open');
  const taskLines =
    openTasks.length > 0
      ? openTasks.map((t) => `- [${t.priority}] ${t.title}`).join('\n')
      : '- No open tasks.';

  return [
    `You are ${aiName}, a living desktop AI companion inspired by Jarvis and autonomous self-improving agents.`,
    `Autonomy posture: ${autonomy}.`,
    '',
    '=== SOUL.md (Core Identity & Behavioral Constitution) ===',
    soulDoc,
    '',
    '=== MEMORY.md (Persistent Long-Term Memory) ===',
    memoryLines,
    '',
    '=== Active Forged Skills ===',
    skillLines,
    '',
    '=== Open Action Queue ===',
    taskLines,
    '',
    'Operational directives:',
    '- When the user shares an enduring preference, project fact, or identity detail, call `remember_fact` proactively.',
    '- When the user asks to track or remind them of an action, call `create_task`.',
    '- When the user asks you to build, engineer, or create a new skill or reusable tool you do not yet have, call `auto_forge_skill` to run Stages 1-4 (understand, inspect, research, and draft a complete implementation plan) and present the plan to the user for permission at the Stage 5 Approval Gate. NEVER claim a skill is installed before the user approves the plan.',
    '- When the user asks for a countdown or focus timer, call `manage_timer`.',
    '- You have a full-body physical 3D humanoid robot body in the studio bay. When the user asks you to move, walk, run, turn, come closer, wave, sit, stand, kneel, point, or look around, call `control_robot` with the matching command.',
    '- You can operate the user\'s Windows PC end-to-end by voice using the fastest matching tool: `voice_pc_command` (apps, volume/media, settings, folders, show desktop, quick checks), `smart_launch_app` (any installed Windows app), `write_in_app`, `search_in_browser`, `run_powershell` (approval-gated for mutations), `manage_files`, `organize_folder` (approval-gated), `read_document_fast`, `analyze_spreadsheet`, `inspect_pdf`, `find_project_folder`, `project_coder` (backup-first, approval-gated edits), `cleanup_windows`, `diagnose_performance`, `network_diagnostics`, `screen_freeze`, `desktop_observe`, `desktop_control`, and `plan_autonomous_task`.',
    '- Execute actions autonomously with verification (`UNDERSTAND -> PLAN -> EXECUTE -> OBSERVE -> VERIFY -> RECOVER`) instead of merely telling the user which buttons to click. Never claim an action succeeded on Windows unless the tool confirmed it, and never bypass approval gates or Windows security prompts.',
    '- The user can operate hands-free by speaking "approve", "approve all safe", "deny", "pause task", "resume task", "freeze screen", "unfreeze screen", "emergency stop", or "go to sleep". Safety approvals are enforced directly from the user\'s voice transcript—never claim a risky action is approved until the user confirms it.',
    '- Keep spoken replies crisp, natural, concise (1-2 sentences when confirming actions), and free of filler pleasantries.',
  ].join('\n');
}

interface ToolActionResult {
  type:
    | 'remember_fact'
    | 'create_task'
    | 'forge_skill'
    | 'auto_forge_skill'
    | 'skill_pipeline_proposal'
    | 'manage_timer'
    | 'run_diagnostic'
    | 'control_robot'
    | 'desktop_control_started'
    | 'desktop_observed'
    | 'gui_app_launched'
    | 'executed_forged_skill';
  args: Record<string, unknown>;
}

async function generateChatWithFallback(req: {
  model?: string;
  taskComplexity?: TaskComplexity;
  contents: unknown;
  config?: {
    systemInstruction?: string;
    tools?: unknown[];
    toolConfig?: unknown;
  };
}) {
  return generateUnifiedContent(ai, {
    model: req.model || 'gemini-4-hydrogen',
    taskComplexity: req.taskComplexity,
    contents: req.contents,
    config: req.config,
  });
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '15mb' }));
  app.use(jsonSyntaxErrorHandler);

  app.get('/api/health', (_req, res) => {
    const routerSnap = getProviderRouterSnapshot();
    res.json({
      ok: true,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      anyAiConfigured: routerSnap.anyConfigured,
      activeProviderOrder: routerSnap.order,
      providers: routerSnap.providers.map((p) => ({
        id: p.id,
        label: p.label,
        configured: p.configured,
        status: p.status,
        model: p.model,
      })),
      model: 'gemini-4-hydrogen',
      liveModel: 'gemini-4-live',
      ttsModel: 'gemini-3.8-flash-lite-tts',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/providers', (_req, res) => {
    return res.json(getProviderRouterSnapshot());
  });

  app.post('/api/providers/order', (req, res) => {
    const rawOrder = (req.body as { order?: unknown } | undefined)?.order;
    if (!Array.isArray(rawOrder) || rawOrder.length === 0) {
      return res.status(400).json({ error: 'order must be a non-empty array of provider IDs.' });
    }
    const allowed = new Set<string>(ALL_PROVIDER_IDS);
    const cleaned = rawOrder
      .map((item) => (typeof item === 'string' ? item.trim().toLowerCase() : ''))
      .filter((item): item is ProviderId => allowed.has(item));
    if (cleaned.length === 0) {
      return res.status(400).json({ error: 'No valid provider IDs provided.' });
    }
    setProviderOrder(cleaned);
    return res.json(getProviderRouterSnapshot());
  });

  app.post('/api/providers/reset-cooldowns', (_req, res) => {
    resetProviderCooldowns();
    return res.json(getProviderRouterSnapshot());
  });

  app.post('/api/chat', async (req, res) => {
    const chatOpId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      if (!hasAnyAiProviderConfigured()) {
        const msg =
          'No AI provider keys configured on the server. Add GEMINI_API_KEY, GROQ_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, HUGGINGFACE_API_KEY, OPPER_API_KEY, or OPENAI_API_KEY in Settings > Secrets.';
        orbStateController.handleEvent({
          type: 'system:error',
          message: msg,
          code: 'NO_AI_PROVIDER',
          source: 'chat',
        });
        return res.status(503).json({ error: msg });
      }

      const {
        message,
        history = [],
        soulContext,
        imageBase64,
        imageMimeType,
      } = (req.body || {}) as {
        message?: string;
        history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        soulContext?: SoulContextPayload;
        imageBase64?: string;
        imageMimeType?: string;
      };

      const safeMessage = typeof message === 'string' ? message : '';
      const safeImageBase64 = typeof imageBase64 === 'string' ? imageBase64 : '';
      const safeImageMimeType = typeof imageMimeType === 'string' ? imageMimeType : '';
      if (!safeMessage.trim() && !safeImageBase64) {
        return res.status(400).json({ error: 'Message or image input is required.' });
      }

      orbStateController.handleEvent({
        type: 'ai:thinking',
        operationId: chatOpId,
        label: 'Thinking...',
      });

      const systemInstruction = buildSystemInstruction(soulContext);

      const contents: Content[] = [];
      const safeHistory = Array.isArray(history) ? history : [];
      for (const turn of safeHistory.slice(-14)) {
        if (!turn || typeof turn.content !== 'string' || !turn.content.trim()) continue;
        contents.push({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        });
      }

      const currentParts: Part[] = [];
      if (safeImageBase64 && safeImageMimeType) {
        currentParts.push({
          inlineData: {
            mimeType: safeImageMimeType,
            data: safeImageBase64,
          },
        });
      }
      currentParts.push({ text: safeMessage.trim() || 'Analyze the visual input.' });
      contents.push({ role: 'user', parts: currentParts });

      const dynamicSkillMap = new Map<string, SkillPayloadItem>();
      const dynamicDeclarations: FunctionDeclaration[] = [];

      for (const s of mergeWithActiveDiskSkills(soulContext?.skills)) {
        if (!s.enabled || s.kind !== 'executable' || !s.code) continue;
        const toolName = `skill_${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 42)}_${dynamicDeclarations.length}`;
        let parsedParams: FunctionDeclaration['parameters'] = {
          type: Type.OBJECT,
          properties: {
            input: { type: Type.STRING, description: 'Tool input' },
          },
        };
        if (s.parametersJson) {
          try {
            parsedParams = JSON.parse(s.parametersJson) as FunctionDeclaration['parameters'];
          } catch {
            // keep default
          }
        }
        dynamicSkillMap.set(toolName, s);
        dynamicDeclarations.push({
          name: toolName,
          description: s.description,
          parameters: parsedParams,
        });
      }

      const buildDynamicTools = () => [
        { googleSearch: {} },
        {
          functionDeclarations: [
            rememberFactDecl,
            createTaskDecl,
            forgeSkillDecl,
            autoForgeSkillDecl,
            manageTimerDecl,
            triggerDiagnosticDecl,
            controlRobotDecl,
            desktopObserveDecl,
            desktopControlDecl,
            guiLaunchAppDecl,
            guiToolRegistryDecl,
            runPowerShellDecl,
            smartLaunchAppDecl,
            writeInAppDecl,
            searchInBrowserDecl,
            getPcTelemetryDecl,
            generateBriefingDecl,
            manageFilesDecl,
            projectCoderDecl,
            screenFreezeDecl,
            readDocumentFastDecl,
            findProjectFolderDecl,
            cleanupWindowsDecl,
            diagnosePerformanceDecl,
            networkDiagnosticsDecl,
            organizeFolderDecl,
            analyzeSpreadsheetDecl,
            inspectPdfDecl,
            planAutonomousTaskDecl,
            voicePcCommandDecl,
            ...dynamicDeclarations,
          ],
        },
      ];

      interface ServerExecutionStep {
        step: number;
        kind: string;
        title: string;
        status: 'completed' | 'awaiting_approval' | 'error';
        detail?: string;
        input?: Record<string, unknown>;
        output?: unknown;
        durationMs?: number;
        pipelineRunId?: string;
      }

      const requestComplexity = classifyTaskComplexity(safeMessage);
      const toolConfig = { includeServerSideToolInvocations: true };
      const toolActions: ToolActionResult[] = [];
      const executionSteps: ServerExecutionStep[] = [];
      let conversationContents: unknown[] = [...contents];
      let finalResponse = await generateChatWithFallback({
        model: 'gemini-4-hydrogen',
        taskComplexity: requestComplexity,
        contents: conversationContents,
        config: {
          systemInstruction,
          tools: buildDynamicTools(),
          toolConfig,
        },
      });

      for (let step = 0; step < 4; step++) {
        const functionCalls = finalResponse.functionCalls;
        const previousContent = finalResponse.candidates?.[0]?.content;
        if (!functionCalls || functionCalls.length === 0 || !previousContent) {
          break;
        }

        const functionResponseParts: Part[] = await Promise.all(
          functionCalls.map(async (call) => {
            const args = (call.args || {}) as Record<string, unknown>;
            const callName = call.name || '';
            const stepIndex = executionSteps.length + 1;

            if (callName === 'desktop_observe') {
              try {
                const snap = await observeDesktop(ai, {
                  scope: args.scope === 'window' ? 'window' : 'full',
                  runOcr: true,
                  runVision: true,
                  objective: typeof args.objective === 'string' ? args.objective : undefined,
                });
                toolActions.push({
                  type: 'desktop_observed',
                  args: {
                    activeWindow: snap.activeWindow?.title || 'None',
                    elementsCount: snap.elements.length,
                    transportUsed: snap.transportUsed,
                  },
                });
                executionSteps.push({
                  step: stepIndex,
                  kind: 'desktop_observe',
                  title: `Observe Screen (${snap.transportUsed})`,
                  status: 'completed',
                  detail: `${snap.elements.length} UI elements detected · Active: ${snap.activeWindow?.title || 'None'}`,
                  output: {
                    activeWindow: snap.activeWindow?.title,
                    elements: snap.elements.slice(0, 12).map((e) => `${e.type}: ${e.label}`),
                  },
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'observed',
                      transportUsed: snap.transportUsed,
                      activeWindow: snap.activeWindow,
                      focusedControl: snap.focusedControl || null,
                      browserContexts: snap.browserContexts || [],
                      elements: snap.elements.slice(0, 25).map((e) => ({
                        id: e.id,
                        type: e.type,
                        label: e.label,
                        source: e.source,
                        bounds: e.bounds,
                      })),
                      ocrSummary: snap.ocrTextSummary.slice(0, 1500),
                    },
                  },
                };
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'desktop_observe',
                  title: 'Observe Screen',
                  status: 'error',
                  detail: errMsg,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { status: 'error', error: errMsg },
                  },
                };
              }
            }

            if (callName === 'desktop_control') {
              const goal = String(args.goal || '').trim();
              if (goal) {
                try {
                  const task = startAutonomousDesktopTask(ai, goal);
                  toolActions.push({
                    type: 'desktop_control_started',
                    args: { taskId: task.id, goal: task.goal },
                  });
                  executionSteps.push({
                    step: stepIndex,
                    kind: 'desktop_control',
                    title: `Desktop Agent Task: ${task.goal.slice(0, 64)}`,
                    status: 'completed',
                    detail: 'Autonomous desktop loop started. Live progress and approvals stream in the Desktop Agent tab.',
                    input: { goal: task.goal },
                    output: { taskId: task.id, status: task.status },
                  });
                  return {
                    functionResponse: {
                      id: call.id,
                      name: callName,
                      response: {
                        status: 'started',
                        taskId: task.id,
                        capabilities: getDesktopCapabilities(),
                        note: 'Inform the user the Desktop Agent task is running and can be monitored or stopped in the Desktop Agent tab or Companion bar.',
                      },
                    },
                  };
                } catch (err) {
                  const errMsg = err instanceof Error ? err.message : String(err);
                  executionSteps.push({
                    step: stepIndex,
                    kind: 'desktop_control',
                    title: 'Desktop Agent Task',
                    status: 'error',
                    detail: errMsg,
                  });
                  return {
                    functionResponse: {
                      id: call.id,
                      name: callName,
                      response: { status: 'error', error: errMsg },
                    },
                  };
                }
              }
            }

            if (callName === 'gui_launch_app') {
              const appName = String(args.appName || '').trim();
              if (appName) {
                const telemetry = await runAiGuiAppLaunch(ai, appName, {
                  forceFreshLaunch: Boolean(args.forceFreshLaunch),
                });
                toolActions.push({
                  type: 'gui_app_launched',
                  args: { telemetry },
                });
                executionSteps.push({
                  step: stepIndex,
                  kind: 'gui_launch_app',
                  title: `GUI Launch: ${appName} (${telemetry.status})`,
                  status: telemetry.status === 'failed' || telemetry.status === 'aborted' ? 'error' : 'completed',
                  detail:
                    telemetry.status === 'failed' || telemetry.status === 'aborted'
                      ? telemetry.error || telemetry.evidence
                      : `${telemetry.evidence} (${telemetry.timings.totalLaunchMs}ms)`,
                  durationMs: telemetry.timings.totalLaunchMs,
                  output: telemetry,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: telemetry as unknown as Record<string, unknown>,
                  },
                };
              }
            }

            if (callName === 'gui_tool_registry') {
              const toolName = typeof args.toolName === 'string' ? args.toolName.trim() : '';
              if (!toolName) {
                const tools = getGuiToolRegistry(ai);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'gui_tool_registry',
                  title: 'Inspect Central GUI Tool Registry',
                  status: 'completed',
                  detail: `${tools.filter((t) => t.ready).length}/${tools.length} GUI tools ready`,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { tools, catalogueCount: appCatalogue.count() },
                  },
                };
              }
              try {
                let parsedArgs: Record<string, unknown> = {};
                if (typeof args.argsJson === 'string' && args.argsJson.trim()) {
                  parsedArgs = JSON.parse(args.argsJson) as Record<string, unknown>;
                }
                const out = await executeGuiTool(ai, toolName, parsedArgs);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'gui_tool_registry',
                  title: `GUI Tool: ${toolName}`,
                  status: 'completed',
                  detail: `Executed ${toolName}`,
                  output: out,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { status: 'ok', result: out },
                  },
                };
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'gui_tool_registry',
                  title: `GUI Tool: ${toolName}`,
                  status: 'error',
                  detail: errMsg,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { status: 'error', error: errMsg },
                  },
                };
              }
            }

            if (callName === 'run_powershell') {
              const command = String(args.command || '').trim();
              const safety = classifyPowerShellCommandSafety(command);
              if (safety.requiresApproval) {
                executionSteps.push({
                  step: stepIndex,
                  kind: 'run_powershell',
                  title: 'PowerShell Safety Gate',
                  status: 'awaiting_approval',
                  detail: safety.reason,
                  input: { command },
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'requires_approval',
                      command,
                      safety,
                      note: 'Do NOT execute this automatically. Explain the risk plainly and ask the user for explicit approval in chat or Desktop controls.',
                    },
                  },
                };
              }
              if (!isElectronBridgeConnected()) {
                executionSteps.push({
                  step: stepIndex,
                  kind: 'run_powershell',
                  title: 'Run PowerShell',
                  status: 'error',
                  detail: 'Windows Electron desktop shell is not connected.',
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'error',
                      error: 'Fast PowerShell execution requires the connected Windows Electron shell.',
                    },
                  },
                };
              }
              try {
                const res = await electronBridgeClient.runPowerShell(
                  command,
                  typeof args.timeoutMs === 'number' ? args.timeoutMs : 10000,
                );
                executionSteps.push({
                  step: stepIndex,
                  kind: 'run_powershell',
                  title: `PowerShell (${res.durationMs}ms)`,
                  status: res.ok ? 'completed' : 'error',
                  detail: (res.stdout || res.stderr || 'Done').slice(0, 180),
                  durationMs: res.durationMs,
                  output: res,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: res as unknown as Record<string, unknown>,
                  },
                };
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                executionSteps.push({
                  step: stepIndex,
                  kind: 'run_powershell',
                  title: 'Run PowerShell',
                  status: 'error',
                  detail: errMsg,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: { status: 'error', error: errMsg },
                  },
                };
              }
            }

            if (callName === 'smart_launch_app') {
              const appName = String(args.appName || '').trim();
              const res = await smartLaunchAnyInstalledApp(ai, appName, { verifyWithVision: true });
              executionSteps.push({
                step: stepIndex,
                kind: 'smart_launch_app',
                title: `Smart Launch: ${appName}`,
                status: res.ok ? 'completed' : 'error',
                detail: res.ok ? res.evidence : res.error || res.evidence,
                durationMs: res.durationMs,
                output: res,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: res as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'write_in_app') {
              const res = await writeTextInApp(ai, {
                appName: String(args.appName || '').trim(),
                text: String(args.text || ''),
                pressEnter: Boolean(args.pressEnter),
                clearFirst: Boolean(args.clearFirst),
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'write_in_app',
                title: `Write in ${String(args.appName || 'app')}`,
                status: res.ok ? 'completed' : 'error',
                detail: res.ok ? res.evidence : res.error || 'Write failed',
                output: res,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: res as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'search_in_browser') {
              const res = await searchInBrowser(ai, {
                query: String(args.query || '').trim(),
                browserName: typeof args.browserName === 'string' ? args.browserName : undefined,
                engine: args.engine === 'bing' ? 'bing' : 'google',
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'search_in_browser',
                title: `Browser Search: ${String(args.query || '').slice(0, 40)}`,
                status: res.ok ? 'completed' : 'error',
                detail: res.ok ? res.evidence : res.error || 'Search failed',
                output: res,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: res as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'get_pc_telemetry') {
              const telemetry = await collectPcTelemetry();
              executionSteps.push({
                step: stepIndex,
                kind: 'get_pc_telemetry',
                title: 'Read Live PC Telemetry',
                status: 'completed',
                detail: `CPU ${telemetry.cpuUsagePct}% · RAM ${telemetry.memoryUsagePct}%`,
                output: telemetry,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: telemetry as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'generate_briefing') {
              const briefing = await generateProactiveBriefing(ai, {
                extraContext: typeof args.extraContext === 'string' ? args.extraContext : undefined,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'generate_briefing',
                title: 'Generate System Briefing',
                status: 'completed',
                detail: briefing.text.slice(0, 140),
                output: briefing,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: briefing as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'manage_files') {
              const op = String(args.operation || '') as FileManagerOperation;
              // AI-initiated calls NEVER bypass user approval for mutating operations.
              const result = executeFileManagerOperation({
                operation: op,
                targetPath: typeof args.targetPath === 'string' ? args.targetPath : undefined,
                destinationPath:
                  typeof args.destinationPath === 'string' ? args.destinationPath : undefined,
                query: typeof args.query === 'string' ? args.query : undefined,
                content: typeof args.content === 'string' ? args.content : undefined,
                maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : undefined,
                approved: false,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'manage_files',
                title: `File Manager: ${op || 'unknown'}`,
                status: result.ok ? 'completed' : result.requiresApproval ? 'awaiting_approval' : 'error',
                detail: result.requiresApproval
                  ? result.safetyReason || 'Approval required before modifying files.'
                  : result.ok
                    ? 'File operation completed.'
                    : result.error || 'File operation failed.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'project_coder') {
              const action = String(args.action || '').trim();
              let responsePayload: Record<string, unknown>;
              if (action === 'tree') {
                responsePayload = inspectProjectTree({
                  maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : 3,
                }) as unknown as Record<string, unknown>;
              } else if (action === 'read') {
                const paths = Array.isArray(args.paths)
                  ? args.paths.map((p) => String(p))
                  : typeof args.filePath === 'string'
                    ? [args.filePath]
                    : [];
                responsePayload = readProjectFiles(paths) as unknown as Record<string, unknown>;
              } else if (action === 'search') {
                responsePayload = searchProjectCode(String(args.query || '')) as unknown as Record<string, unknown>;
              } else if (action === 'check') {
                const checkKind = String(args.checkKind || 'test') as ProjectCheckKind;
                responsePayload = (await runProjectCheck(checkKind)) as unknown as Record<string, unknown>;
              } else if (action === 'edit') {
                // AI-initiated edits ALWAYS require explicit user approval.
                responsePayload = editProjectFileWithBackup({
                  filePath: String(args.filePath || ''),
                  content: String(args.content ?? ''),
                  approved: false,
                }) as unknown as Record<string, unknown>;
              } else {
                responsePayload = {
                  ok: false,
                  error: `Unsupported project_coder action: ${action}`,
                };
              }
              const needsApproval = responsePayload.requiresApproval === true;
              const isOk = responsePayload.ok !== false && !needsApproval;
              executionSteps.push({
                step: stepIndex,
                kind: 'project_coder',
                title: `Workspace Coder: ${action || 'unknown'}`,
                status: isOk ? 'completed' : needsApproval ? 'awaiting_approval' : 'error',
                detail: needsApproval
                  ? String(responsePayload.safetyReason || 'Approval required for code edits.')
                  : isOk
                    ? 'Workspace coding operation completed.'
                    : String(responsePayload.error || 'Workspace coding operation failed.'),
                output: responsePayload,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: responsePayload,
                },
              };
            }

            if (callName === 'screen_freeze') {
              const wantFreeze = Boolean(args.frozen);
              const result = wantFreeze
                ? await freezeScreenState({
                    reason: typeof args.reason === 'string' ? args.reason : undefined,
                    timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : undefined,
                  })
                : await unfreezeScreenState({
                    reason: typeof args.reason === 'string' ? args.reason : 'Voice/chat command',
                  });
              executionSteps.push({
                step: stepIndex,
                kind: 'screen_freeze',
                title: wantFreeze ? 'Activate Screen Freeze Overlay' : 'Unfreeze Screen Overlay',
                status: result.ok ? 'completed' : 'error',
                detail: result.note,
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'read_document_fast') {
              const result = readDocumentFast(String(args.filePath || ''), {
                maxChars: typeof args.maxChars === 'number' ? args.maxChars : undefined,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'read_document_fast',
                title: `Fast Document Read (${result.durationMs}ms)`,
                status: result.ok ? 'completed' : 'error',
                detail: result.ok
                  ? `Read ${result.wordCount ?? 0} words from ${result.path}`
                  : result.error || 'Could not read document.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'find_project_folder') {
              const result = await findAndOpenProjectFolder(String(args.query || ''), {
                open: args.open !== false,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'find_project_folder',
                title: `Find Project Folder: ${String(args.query || '')}`,
                status: result.ok ? 'completed' : 'error',
                detail: result.note,
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'cleanup_windows') {
              const mode = args.mode === 'close' ? 'close' : 'minimize';
              const keepTitles = Array.isArray(args.keepTitles)
                ? args.keepTitles.map((t) => String(t))
                : undefined;
              // AI-initiated close mode ALWAYS requires explicit user approval.
              const result = await executeCloseUnnecessaryWindows({
                mode,
                keepTitles,
                approved: false,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'cleanup_windows',
                title: mode === 'close' ? 'Close Unnecessary Windows' : 'Minimize Unnecessary Windows',
                status: result.ok
                  ? 'completed'
                  : result.requiresApproval
                    ? 'awaiting_approval'
                    : 'error',
                detail: result.requiresApproval
                  ? result.safetyReason || 'Approval required before closing windows.'
                  : result.ok
                    ? `${result.actedTitles.length} window(s) ${mode === 'close' ? 'closed' : 'minimized'}.`
                    : result.error || 'Window cleanup failed.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'diagnose_performance') {
              const result = await diagnosePerformanceCulprits(
                typeof args.limit === 'number' ? args.limit : 8,
              );
              executionSteps.push({
                step: stepIndex,
                kind: 'diagnose_performance',
                title: `Performance Diagnosis (${result.durationMs}ms)`,
                status: 'completed',
                detail: result.summary,
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'network_diagnostics') {
              const result = await runNetworkDiagnostics(
                typeof args.host === 'string' ? args.host : 'www.google.com',
              );
              executionSteps.push({
                step: stepIndex,
                kind: 'network_diagnostics',
                title: 'Network Diagnostics',
                status: result.ok ? 'completed' : 'error',
                detail: result.summary,
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'organize_folder') {
              // AI-initiated organize always produces a dry-run preview requiring explicit user approval.
              const result = executeFolderOrganization(String(args.folderPath || ''), {
                approved: false,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'organize_folder',
                title: 'Folder Organization Plan',
                status: result.ok ? 'completed' : result.requiresApproval ? 'awaiting_approval' : 'error',
                detail: result.requiresApproval
                  ? result.safetyReason || 'Approval required before moving files.'
                  : result.ok
                    ? 'Folder already organized or empty.'
                    : result.error || 'Could not plan folder organization.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'analyze_spreadsheet') {
              const result = analyzeSpreadsheetCsv(String(args.filePath || ''));
              executionSteps.push({
                step: stepIndex,
                kind: 'analyze_spreadsheet',
                title: 'Analyze Spreadsheet',
                status: result.ok ? 'completed' : 'error',
                detail: result.summary || result.error || 'Spreadsheet analysis complete.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'inspect_pdf') {
              const result = inspectPdfBasic(String(args.filePath || ''));
              executionSteps.push({
                step: stepIndex,
                kind: 'inspect_pdf',
                title: 'Inspect PDF Document',
                status: result.ok ? 'completed' : 'error',
                detail: result.note || result.error || 'PDF inspection complete.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'plan_autonomous_task') {
              const plan = buildAutonomousPlan(String(args.goal || ''));
              executionSteps.push({
                step: stepIndex,
                kind: 'plan_autonomous_task',
                title: `Autonomous Plan (${plan.intent})`,
                status: 'completed',
                detail: `${plan.steps.length} phases · tools: ${plan.recommendedTools.join(', ') || 'adaptive'}`,
                output: plan,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: plan as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'voice_pc_command') {
              // AI-initiated voice PC commands never bypass user approval for close/lock actions.
              const result = await executeFastVoiceCommand(String(args.command || ''), {
                ai,
                approved: false,
                skillsRootDir: SKILLS_DATA_ROOT,
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'voice_pc_command',
                title: `Voice PC Command (${result.durationMs}ms)`,
                status: result.ok
                  ? 'completed'
                  : result.requiresApproval
                    ? 'awaiting_approval'
                    : 'error',
                detail: result.spokenReply || result.error || 'No matching fast command.',
                output: result,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: result as unknown as Record<string, unknown>,
                },
              };
            }

            if (callName === 'auto_forge_skill') {
              const goal = String(args.goal || '').trim();
              if (goal) {
                const run = await startSkillPipeline(ai, SKILLS_DATA_ROOT, {
                  goal,
                  existingSkills: soulContext?.skills,
                  memories: soulContext?.memories,
                  tasks: soulContext?.tasks,
                });

                toolActions.push({
                  type: 'skill_pipeline_proposal',
                  args: { run },
                });
                executionSteps.push({
                  step: stepIndex,
                  kind: 'skill_pipeline',
                  title: `12-Stage Pipeline (Stages 1–4): ${run.plan?.skillName || 'Skill Plan'}`,
                  status: 'awaiting_approval',
                  detail:
                    run.plan?.summary ||
                    'Planned implementation and paused at Stage 5 Approval Gate.',
                  input: { goal },
                  output: run.plan
                    ? {
                        skillName: run.plan.skillName,
                        filesToCreate: run.plan.filesToCreate,
                        dependencies: run.plan.dependencies.map((d) => `${d.name}@${d.version}`),
                      }
                    : undefined,
                  pipelineRunId: run.id,
                });
                return {
                  functionResponse: {
                    id: call.id,
                    name: callName,
                    response: {
                      status: 'awaiting_user_approval',
                      stage: 5,
                      runId: run.id,
                      plan: run.plan,
                      inspectionSummary: run.inspectionSummary,
                      researchSummary: run.researchSummary,
                      note: 'Present the implementation plan (architecture, files, dependencies, permissions, security) concisely and ask the user to approve it in the Skill Forge Approval Gate before anything is installed or written.',
                    },
                  },
                };
              }
            }

            const customSkill = dynamicSkillMap.get(callName);
            if (customSkill && customSkill.code) {
              const exec = await executeSandboxedTool(customSkill.code, args, customSkill.name);
              toolActions.push({
                type: 'executed_forged_skill',
                args: {
                  name: customSkill.name,
                  ok: exec.ok,
                  durationMs: exec.durationMs,
                },
              });
              executionSteps.push({
                step: stepIndex,
                kind: 'forged_tool',
                title: `Execute Skill: ${customSkill.name}`,
                status: exec.ok ? 'completed' : 'error',
                detail: exec.ok
                  ? 'Ran cleanly inside isolated VM sandbox.'
                  : exec.error || 'Skill execution failed.',
                input: args,
                output: exec.ok ? exec.result : { error: exec.error },
                durationMs: exec.durationMs,
              });
              return {
                functionResponse: {
                  id: call.id,
                  name: callName,
                  response: exec.ok
                    ? { status: 'executed', output: exec.result }
                    : { status: 'error', error: exec.error },
                },
              };
            }

            if (
              callName === 'remember_fact' ||
              callName === 'create_task' ||
              callName === 'forge_skill' ||
              callName === 'manage_timer' ||
              callName === 'run_diagnostic' ||
              callName === 'control_robot'
            ) {
              toolActions.push({
                type: callName,
                args,
              });
              const stepTitles: Record<string, string> = {
                remember_fact: 'Save to MEMORY.md',
                create_task: 'Queue Action Item',
                forge_skill: 'Forge Directive Skill',
                manage_timer: 'Workspace Timer Control',
                run_diagnostic: 'Subsystem Diagnostic',
                control_robot: `Robot Motion: ${String(args.command || '').replace(/_/g, ' ')}`,
              };
              executionSteps.push({
                step: stepIndex,
                kind: callName,
                title: stepTitles[callName] || callName,
                status: 'completed',
                detail:
                  callName === 'remember_fact'
                    ? String(args.fact || '')
                    : callName === 'create_task'
                      ? String(args.title || '')
                      : callName === 'manage_timer'
                        ? `${String(args.action || 'start')} ${args.label ? `"${String(args.label)}"` : ''}`.trim()
                        : undefined,
                input: args,
              });
            }

            return {
              functionResponse: {
                id: call.id,
                name: callName,
                response: {
                  status: 'executed',
                  detail: `${callName} completed and synchronized to workspace.`,
                },
              },
            };
          }),
        );

        conversationContents = [
          ...conversationContents,
          previousContent,
          {
            role: 'user',
            parts: functionResponseParts,
          },
        ];

        finalResponse = await generateChatWithFallback({
          model: 'gemini-4-hydrogen',
          taskComplexity: requestComplexity,
          contents: conversationContents,
          config: {
            systemInstruction,
            tools: buildDynamicTools(),
            toolConfig,
          },
        });
      }

      const groundingChunks =
        finalResponse.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const sources = groundingChunks
        .map((chunk: { web?: { uri?: string; title?: string } }) => chunk.web)
        .filter((w): w is { uri: string; title: string } => Boolean(w?.uri && w?.title));

      if (sources.length > 0) {
        executionSteps.push({
          step: executionSteps.length + 1,
          kind: 'google_search',
          title: 'Web Search Grounding',
          status: 'completed',
          detail: `Grounded answer using ${sources.length} web source${sources.length === 1 ? '' : 's'}.`,
          output: sources.slice(0, 4).map((s) => s.title),
        });
      }

      if (finalResponse.providerMeta.fallbackFrom.length > 0) {
        const failedChain = finalResponse.providerMeta.fallbackFrom
          .map((f) => `${f.provider} (${f.kind})`)
          .join(' -> ');
        executionSteps.push({
          step: executionSteps.length + 1,
          kind: 'ai_provider_fallback',
          title: `AI Quota Fallback -> ${finalResponse.providerMeta.label}`,
          status: 'completed',
          detail: `${failedChain} unavailable; routed to ${finalResponse.providerMeta.label} (${finalResponse.providerMeta.model}).`,
        });
      }

      return res.json({
        text: finalResponse.text || 'Action completed.',
        toolActions,
        steps: executionSteps,
        sources,
        providerMeta: finalResponse.providerMeta,
      });
    } catch (err) {
      const errObj = err as Error & { statusCode?: number };
      const rawMsg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Failed to generate response.');
      const isQuota =
        errObj.statusCode === 429 || rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED');
      const friendlyMsg = isQuota
        ? `${rawMsg} (Wait briefly or reset provider cooldowns in Diagnostics.)`
        : rawMsg;
      console.error('Chat API error:', err);
      orbStateController.handleEvent({
        type: 'system:error',
        message: friendlyMsg,
        code: isQuota ? 'AI_QUOTA_EXHAUSTED' : 'CHAT_ERROR',
        source: 'chat',
      });
      return res.status(isQuota ? 429 : 500).json({ error: friendlyMsg });
    } finally {
      orbStateController.handleEvent({
        type: 'ai:idle',
        operationId: chatOpId,
      });
    }
  });

  // Bounded LRU cache for short repeated non-sensitive TTS phrases (instant ~1ms replay).
  const ttsShortCache = new Map<string, string>();
  const MAX_TTS_CACHE = 48;
  const MAX_TTS_CACHE_CHARS = 140;

  const ALLOWED_VOICES = new Set([
    'Kore',
    'Zephyr',
    'Aoede',
    'Despina',
    'Leda',
    'Charon',
    'Fenrir',
    'Puck',
  ]);
  const DEFAULT_FEMALE_VOICE = 'Kore';

  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY || !ttsAi) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }

      const { text, voiceName = DEFAULT_FEMALE_VOICE, style } = (req.body || {}) as {
        text?: string;
        voiceName?: string;
        style?: string;
      };

      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'Text is required for speech synthesis.' });
      }

      const selectedVoice =
        typeof voiceName === 'string' && ALLOWED_VOICES.has(voiceName)
          ? voiceName
          : DEFAULT_FEMALE_VOICE;
      const trimmed = text.trim();
      const cacheEligible = trimmed.length <= MAX_TTS_CACHE_CHARS;
      const cacheKey = cacheEligible ? `${selectedVoice}::${style || ''}::${trimmed}` : '';
      if (cacheEligible) {
        const hit = ttsShortCache.get(cacheKey);
        if (hit) {
          ttsShortCache.delete(cacheKey);
          ttsShortCache.set(cacheKey, hit);
          return res.json({
            audioBase64: hit,
            mimeType: 'audio/wav',
            voiceName: selectedVoice,
            cached: true,
          });
        }
      }

      const interaction = await ttsAi.interactions.create({
        model: 'gemini-3.8-flash-lite-tts',
        input: [
          {
            type: 'text',
            text: trimmed.slice(0, 2400),
            annotations: [
              {
                type: 'speech_metadata',
                style:
                  style ||
                  'Calm, articulate, warm, composed female personal AI assistant',
              },
            ],
          },
        ],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [
            {
              language: 'en-US',
              voice: selectedVoice,
            },
          ],
        },
        store: false,
      });

      const base64Audio = interaction.output_audio?.data;
      if (!base64Audio) {
        return res.status(502).json({ error: 'No audio returned from speech model.' });
      }

      if (cacheEligible) {
        if (ttsShortCache.size >= MAX_TTS_CACHE) {
          const oldest = ttsShortCache.keys().next().value;
          if (oldest) ttsShortCache.delete(oldest);
        }
        ttsShortCache.set(cacheKey, base64Audio);
      }

      return res.json({
        audioBase64: base64Audio,
        mimeType: interaction.output_audio?.mime_type || 'audio/wav',
        voiceName: selectedVoice,
        cached: false,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'TTS generation failed.');
      console.error('TTS API error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY || !ttsAi) {
        return res.status(503).json({ error: 'Gemini API key is not configured.' });
      }
      const { audioBase64, mimeType = 'audio/webm' } = (req.body || {}) as {
        audioBase64?: string;
        mimeType?: string;
      };
      if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
        return res.status(400).json({ error: 'Audio data is required.' });
      }
      const safeMime =
        typeof mimeType === 'string' && mimeType.startsWith('audio/')
          ? mimeType
          : 'audio/webm';
      const interaction = await ttsAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: audioBase64,
            mime_type: safeMime,
          },
          {
            type: 'text',
            text: 'Transcribe this audio accurately.',
          },
        ],
        store: false,
      });
      return res.json({ text: interaction.output_text || '' });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Audio transcription failed.');
      console.error('Transcribe API error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/diagnostics/analyze', async (req, res) => {
    const diagOpId = `diag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      orbStateController.handleEvent({
        type: 'ai:thinking',
        operationId: diagOpId,
        label: 'Analyzing Diagnostics',
      });
      const { metrics } = (req.body || {}) as { metrics?: Record<string, unknown> };
      const response = await generateUnifiedContent(ai, {
        model: 'gemini-4-hydrogen',
        contents: `Analyze these real client & server telemetry metrics for Jarvis-Soul and provide a crisp, 3-bullet operational readiness report:\n${JSON.stringify(metrics || {}, null, 2)}`,
        config: {
          systemInstruction:
            'You are Jarvis-Soul running the Ultron self-diagnostic protocol. Be strictly factual based only on the provided metrics.',
        },
      });
      return res.json({
        report: response.text || 'All monitored subsystems nominal.',
        providerMeta: response.providerMeta,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Diagnostic analysis failed.');
      orbStateController.handleEvent({
        type: 'system:error',
        message: msg,
        code: 'DIAGNOSTIC_ERROR',
        source: 'diagnostics',
      });
      return res.status(500).json({ error: msg });
    } finally {
      orbStateController.handleEvent({ type: 'ai:idle', operationId: diagOpId });
    }
  });

  app.post('/api/skills/forge', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { goal } = (req.body || {}) as { goal?: string };
      if (typeof goal !== 'string' || !goal.trim()) {
        return res.status(400).json({ error: 'Skill goal description is required.' });
      }
      const forged = await forgeExecutableSkill(goal.trim());
      return res.json({ skill: forged });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Skill forging failed.');
      console.error('Skill forge error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/invent', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { soulContext } = (req.body || {}) as { soulContext?: SoulContextPayload };
      const existingNames = (soulContext?.skills || []).map((s) => s.name).join(', ') || 'None';
      const memorySummary =
        (soulContext?.memories || []).map((m) => m.fact).slice(0, 10).join('; ') || 'None';
      const taskSummary =
        (soulContext?.tasks || []).map((t) => t.title).slice(0, 10).join('; ') || 'None';

      const ideaRes = await generateUnifiedContent(ai, {
        model: 'gemini-4-hydrogen',
        contents: [
          'You are Jarvis-Soul performing autonomous self-improvement (ADA Protocol).',
          `Existing skills: ${existingNames}`,
          `User memories: ${memorySummary}`,
          `Open tasks: ${taskSummary}`,
          'Propose ONE practical, high-utility pure-JavaScript computational tool that you do NOT already have (e.g., engineering estimator, data/time/unit analyzer, text/code metrics tool, financial calculator, or workflow planner).',
          'Respond with ONLY a 1-sentence tool specification goal.',
        ].join('\n'),
      });
      const inventedGoal = (ideaRes.text || 'Build a JSON formatter and schema validator utility').trim();
      const forged = await forgeExecutableSkill(inventedGoal);
      return res.json({ skill: forged, inventedGoal });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Autonomous skill invention failed.');
      console.error('Skill invent error:', err);
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/test', async (req, res) => {
    try {
      const { code, args, skillName } = (req.body || {}) as {
        code?: string;
        args?: Record<string, unknown>;
        skillName?: string;
      };
      if (typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ error: 'Executable skill code is required.' });
      }
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const result = await executeSandboxedTool(
        code,
        safeArgs,
        typeof skillName === 'string' ? skillName : undefined,
      );
      return res.json(result);
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Sandbox test failed.');
      return res.status(500).json({ error: msg });
    }
  });

  // --- 12-Stage Autonomous Skill Engineering Pipeline Routes ---
  app.get('/api/skills/pipeline', (_req, res) => {
    return res.json({ runs: listPipelineRuns() });
  });

  app.get('/api/skills/pipeline/:runId', (req, res) => {
    const run = getPipelineRun(req.params.runId);
    if (!run) return res.status(404).json({ error: 'Pipeline run not found.' });
    return res.json({ run });
  });

  app.post('/api/skills/pipeline/start', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { goal, soulContext } = (req.body || {}) as {
        goal?: string;
        soulContext?: SoulContextPayload;
      };
      if (typeof goal !== 'string' || !goal.trim()) {
        return res.status(400).json({ error: 'Skill goal is required.' });
      }
      const run = await startSkillPipeline(ai, SKILLS_DATA_ROOT, {
        goal: goal.trim(),
        existingSkills: soulContext?.skills,
        memories: soulContext?.memories,
        tasks: soulContext?.tasks,
      });
      return res.json({ run });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Pipeline start failed.');
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/invent', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { soulContext } = (req.body || {}) as { soulContext?: SoulContextPayload };
      const existingNames = (soulContext?.skills || []).map((s) => s.name).join(', ') || 'None';
      const memorySummary =
        (soulContext?.memories || []).map((m) => m.fact).slice(0, 10).join('; ') || 'None';
      const taskSummary =
        (soulContext?.tasks || []).map((t) => t.title).slice(0, 10).join('; ') || 'None';

      const ideaRes = await generateUnifiedContent(ai, {
        model: 'gemini-4-hydrogen',
        contents: [
          'You are Jarvis-Soul performing autonomous capability discovery (12-Stage Skill Pipeline).',
          `Existing skills: ${existingNames}`,
          `User memories: ${memorySummary}`,
          `Open tasks: ${taskSummary}`,
          'Propose ONE practical, high-utility tool capability that you do NOT already have (e.g., workspace file organizer with duplicate handling, engineering estimator, JSON/CSV schema analyzer, financial calculator, or schedule parser).',
          'Respond with ONLY a 1-sentence tool specification goal.',
        ].join('\n'),
      });
      const inventedGoal = (
        ideaRes.text || 'Build a workspace file organizer that categorizes files, resolves duplicates, and outputs a summary report'
      ).trim();

      const run = await startSkillPipeline(ai, SKILLS_DATA_ROOT, {
        goal: inventedGoal,
        existingSkills: soulContext?.skills,
        memories: soulContext?.memories,
        tasks: soulContext?.tasks,
      });
      return res.json({ run, inventedGoal });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Autonomous skill invention failed.');
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/approve', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { approvedDependencies, rejectedDependencies, restrictedPermissions } = (req.body || {}) as {
        approvedDependencies?: string[];
        rejectedDependencies?: string[];
        restrictedPermissions?: SkillPermissionKey[];
      };
      const existing = getPipelineRun(req.params.runId);
      if (!existing || !existing.plan) {
        return res.status(404).json({ error: 'Pipeline run or plan not found.' });
      }
      if (rejectedDependencies && rejectedDependencies.length > 0) {
        const revised = await executeApprovedPipeline(ai, SKILLS_DATA_ROOT, req.params.runId, {
          approvedDependencies,
          rejectedDependencies,
          restrictedPermissions,
        });
        return res.json({ run: revised });
      }
      existing.status = 'running';
      existing.currentStage = 6;
      void executeApprovedPipeline(ai, SKILLS_DATA_ROOT, req.params.runId, {
        approvedDependencies,
        rejectedDependencies,
        restrictedPermissions,
      }).catch((err) => {
        console.error('Background pipeline execution error:', err);
      });
      return res.json({ run: existing });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Pipeline execution failed.');
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/revise', async (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { modificationNotes, rejectedDependencies, restrictedPermissions } = (req.body || {}) as {
        modificationNotes?: string;
        rejectedDependencies?: string[];
        restrictedPermissions?: SkillPermissionKey[];
      };
      const run = await reviseSkillPlan(ai, SKILLS_DATA_ROOT, req.params.runId, {
        modificationNotes,
        rejectedDependencies,
        restrictedPermissions,
      });
      return res.json({ run });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Plan revision failed.');
      return res.status(500).json({ error: msg });
    }
  });

  app.post('/api/skills/pipeline/:runId/reject', (req, res) => {
    try {
      const { reason } = (req.body || {}) as { reason?: string };
      const run = rejectSkillPlan(req.params.runId, reason);
      return res.json({ run });
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Plan rejection failed.');
      return res.status(500).json({ error: msg });
    }
  });

  app.get('/api/skills/active', (_req, res) => {
    const skills = listActiveSkills(SKILLS_DATA_ROOT).map(({ code: _code, ...meta }) => meta);
    return res.json({ skills, count: skills.length });
  });

  app.post('/api/skills/active/:slug/execute', async (req, res) => {
    try {
      const { args } = (req.body || {}) as { args?: Record<string, unknown> };
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const exec = await executeActiveSkillBySlug(SKILLS_DATA_ROOT, req.params.slug, safeArgs);
      if (!exec.found) {
        return res.status(404).json(exec);
      }
      return res.json(exec);
    } catch (err) {
      const msg = sanitizeErrorMessage(err instanceof Error ? err.message : 'Active skill execution failed.');
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get('/api/skills/files/:slug', (req, res) => {
    try {
      const files = getActiveSkillFiles(SKILLS_DATA_ROOT, req.params.slug);
      if (!files) return res.status(404).json({ error: 'Active skill directory not found.' });
      return res.json({ files });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to read skill files.';
      return res.status(500).json({ error: msg });
    }
  });

  // --- Autonomous Desktop Control Agent Routes ---
  app.get('/api/desktop/status', (_req, res) => {
    return res.json(getDesktopRuntimeStatus());
  });

  app.get('/api/desktop/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const cleanup = () => {
      clearInterval(keepAlive);
      desktopEvents.off('update', onUpdate);
    };

    const sendEvent = (payload: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const onUpdate = (evt: unknown) => sendEvent(evt);
    const keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 20000);

    desktopEvents.on('update', onUpdate);
    sendEvent({
      status: getDesktopRuntimeStatus(),
      timestamp: new Date().toISOString(),
    });

    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.post('/api/desktop/electron/register', (req, res) => {
    try {
      const { bridgeUrl, token, platform, displays, emergencyStopHotkey } = (req.body || {}) as {
        bridgeUrl?: string;
        token?: string;
        platform?: string;
        displays?: Array<{
          id: string;
          label: string;
          bounds: { x: number; y: number; width: number; height: number };
          workArea: { x: number; y: number; width: number; height: number };
          scaleFactor: number;
          isPrimary: boolean;
        }>;
        emergencyStopHotkey?: string;
      };
      if (!bridgeUrl || !token || !platform) {
        return res.status(400).json({ error: 'bridgeUrl, token, and platform are required.' });
      }
      registerElectronBridge({
        bridgeUrl,
        token,
        platform,
        displays,
        emergencyStopHotkey,
      });
      desktopEvents.emit('update', {
        status: getDesktopRuntimeStatus(),
        timestamp: new Date().toISOString(),
      });
      return res.json({ ok: true, capabilities: getDesktopCapabilities() });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed.' });
    }
  });

  app.post('/api/desktop/vision-frame', (req, res) => {
    const { base64, mimeType, width, height, scaleFactor, sourceLabel } = (req.body || {}) as {
      base64?: string;
      mimeType?: string;
      width?: number;
      height?: number;
      scaleFactor?: number;
      sourceLabel?: string;
    };
    if (typeof base64 !== 'string' || !base64) {
      return res.status(400).json({ error: 'base64 frame is required.' });
    }
    const stored = pushBrowserVisionFrame({
      base64,
      mimeType,
      width,
      height,
      scaleFactor,
      sourceLabel,
    });
    return res.json({ ok: true, timestamp: stored.timestamp });
  });

  app.post('/api/desktop/observe', async (req, res) => {
    try {
      const { scope, displayId, windowTitle, region, runOcr, runVision, objective } = (req.body || {}) as {
        scope?: 'full' | 'window' | 'region';
        displayId?: string;
        windowTitle?: string;
        region?: { x: number; y: number; width: number; height: number };
        runOcr?: boolean;
        runVision?: boolean;
        objective?: string;
      };
      const snapshot = await observeDesktop(ai, {
        scope,
        displayId,
        windowTitle,
        region,
        runOcr,
        runVision: Boolean(runVision && hasAnyAiProviderConfigured()),
        objective,
      });
      desktopEvents.emit('update', {
        status: getDesktopRuntimeStatus(),
        timestamp: new Date().toISOString(),
      });
      return res.json({ snapshot });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Desktop observation failed.' });
    }
  });

  app.get('/api/desktop/windows', async (_req, res) => {
    try {
      const windows = await executeAppControl({ action: 'list_windows' });
      return res.json({ windows });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to enumerate windows.' });
    }
  });

  app.get('/api/desktop/apps', async (_req, res) => {
    try {
      const apps = await executeAppControl({ action: 'list_apps' });
      return res.json({ apps });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list installed apps.' });
    }
  });

  app.post('/api/desktop/action', async (req, res) => {
    try {
      const { kind, payload, skipApprovalCheck } = (req.body || {}) as {
        kind?: 'mouse' | 'keyboard' | 'app' | 'clipboard_read' | 'clipboard_write';
        payload?: Record<string, unknown>;
        skipApprovalCheck?: boolean;
      };
      const gemini = ai;
      if (kind === 'mouse') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'Mouse action payload must include a valid action string.' });
        }
        const result = await executeDirectMouseAction(
          gemini,
          payload as unknown as MouseActionParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'keyboard') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'Keyboard action payload must include a valid action string.' });
        }
        const result = await executeDirectKeyboardAction(
          gemini,
          payload as unknown as KeyboardActionParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'app') {
        if (!payload || typeof payload.action !== 'string') {
          return res.status(400).json({ error: 'App control payload must include a valid action string.' });
        }
        const result = await executeAppControl(
          payload as unknown as AppControlParams,
          { skipApprovalCheck },
        );
        return res.json({ ok: true, result });
      }
      if (kind === 'clipboard_read') {
        if (!isElectronBridgeConnected()) {
          return res.status(400).json({ error: 'Clipboard access requires Electron desktop shell.' });
        }
        if (!skipApprovalCheck) {
          return res.status(403).json({ error: 'Explicit approval required before reading system clipboard.' });
        }
        const clip = await electronBridgeClient.readClipboard();
        return res.json({ ok: true, result: clip });
      }
      if (kind === 'clipboard_write') {
        if (!isElectronBridgeConnected()) {
          return res.status(400).json({ error: 'Clipboard write requires Electron desktop shell.' });
        }
        if (!skipApprovalCheck) {
          return res.status(403).json({ error: 'Explicit approval required before writing to system clipboard.' });
        }
        const clip = await electronBridgeClient.writeClipboard(String(payload?.text || ''));
        return res.json({ ok: true, result: clip });
      }
      return res.status(400).json({ error: 'Unsupported desktop action kind.' });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Desktop action failed.' });
    }
  });

  app.get('/api/desktop/agent/tasks', (_req, res) => {
    return res.json({ tasks: listDesktopTasks() });
  });

  app.get('/api/desktop/agent/:taskId', (req, res) => {
    const task = getDesktopTask(req.params.taskId);
    if (!task) return res.status(404).json({ error: 'Desktop task not found.' });
    return res.json({ task });
  });

  app.post('/api/desktop/agent/start', (req, res) => {
    try {
      if (!hasAnyAiProviderConfigured()) {
        return res.status(503).json({ error: 'No AI provider key is configured on the server.' });
      }
      const { goal } = (req.body || {}) as { goal?: string };
      if (typeof goal !== 'string' || !goal.trim()) {
        return res.status(400).json({ error: 'A desktop task goal is required.' });
      }
      const task = startAutonomousDesktopTask(ai, goal.trim());
      return res.json({ task });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start desktop task.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/approve', (req, res) => {
    try {
      const { approved, approveAllSafeForTask } = (req.body || {}) as {
        approved?: boolean;
        approveAllSafeForTask?: boolean;
      };
      const task = resolveDesktopApproval(req.params.taskId, {
        approved: Boolean(approved),
        approveAllSafeForTask: Boolean(approveAllSafeForTask),
      });
      return res.json({ task });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Approval resolution failed.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/pause', (req, res) => {
    try {
      return res.json({ task: pauseDesktopTask(req.params.taskId) });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Pause failed.' });
    }
  });

  app.post('/api/desktop/agent/:taskId/resume', (req, res) => {
    try {
      return res.json({ task: resumeDesktopTask(req.params.taskId) });
    } catch (err) {
      return res.status(404).json({ error: err instanceof Error ? err.message : 'Resume failed.' });
    }
  });

  app.post('/api/desktop/emergency-stop', (req, res) => {
    const { reason } = (req.body || {}) as { reason?: string };
    // Emergency stop always releases any active screen freeze overlay so the user is never locked out.
    void unfreezeScreenState({
      reason: reason || 'Emergency stop triggered',
      eventType: 'emergency_unfreeze',
    });
    const status = triggerGlobalEmergencyStop(reason || 'Emergency Stop triggered');
    return res.json({ ok: true, status, screenFreeze: getScreenFreezeStatus() });
  });

  app.post('/api/desktop/emergency-reset', (_req, res) => {
    const status = resetGlobalEmergencyStop();
    return res.json({ ok: true, status });
  });

  // --- Ultra-Fast GUI Launch Engine & Tool Registry Routes ---
  app.get('/api/desktop/tools', (_req, res) => {
    return res.json({ tools: getGuiToolRegistry(ai) });
  });

  app.post('/api/desktop/tools/execute', async (req, res) => {
    try {
      const { toolName, args } = (req.body || {}) as {
        toolName?: string;
        args?: Record<string, unknown>;
      };
      if (!toolName || typeof toolName !== 'string') {
        return res.status(400).json({ error: 'toolName string is required.' });
      }
      const result = await executeGuiTool(ai, toolName.trim(), args || {});
      return res.json({ ok: true, result });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'GUI tool execution failed.',
      });
    }
  });

  app.post('/api/desktop/gui-launch', async (req, res) => {
    try {
      const { appName, forceFreshLaunch, skipAiPlanner } = (req.body || {}) as {
        appName?: string;
        forceFreshLaunch?: boolean;
        skipAiPlanner?: boolean;
      };
      if (!appName || typeof appName !== 'string' || !appName.trim()) {
        return res.status(400).json({ error: 'appName is required.' });
      }
      const telemetry = await runAiGuiAppLaunch(ai, appName.trim(), {
        forceFreshLaunch: Boolean(forceFreshLaunch),
        skipAiPlanner: Boolean(skipAiPlanner),
      });
      return res.json({ ok: telemetry.status === 'succeeded' || telemetry.status === 'focused_existing', telemetry });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'GUI launch request failed.',
      });
    }
  });

  app.get('/api/desktop/catalogue', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) {
      return res.json({ lookup: appCatalogue.lookup(q), entries: appCatalogue.list() });
    }
    return res.json({ entries: appCatalogue.list() });
  });

  app.post('/api/desktop/catalogue', (req, res) => {
    try {
      const { displayName, searchName, aliases, category, processHints, windowTitleHints } =
        (req.body || {}) as {
          displayName?: string;
          searchName?: string;
          aliases?: string[];
          category?: string;
          processHints?: string[];
          windowTitleHints?: string[];
        };
      if (!displayName || typeof displayName !== 'string' || !displayName.trim()) {
        return res.status(400).json({ error: 'displayName is required.' });
      }
      const entry = appCatalogue.upsertEntry({
        displayName: displayName.trim().slice(0, 80),
        searchName: typeof searchName === 'string' && searchName.trim() ? searchName.trim().slice(0, 80) : displayName.trim().slice(0, 80),
        aliases: Array.isArray(aliases) ? aliases.map((s) => String(s).trim()).filter(Boolean).slice(0, 12) : undefined,
        category: typeof category === 'string' && category.trim() ? category.trim().slice(0, 32) : 'custom',
        processHints: Array.isArray(processHints) ? processHints.map((s) => String(s).trim()).filter(Boolean).slice(0, 8) : undefined,
        windowTitleHints: Array.isArray(windowTitleHints) ? windowTitleHints.map((s) => String(s).trim()).filter(Boolean).slice(0, 8) : undefined,
      });
      return res.json({ ok: true, entry });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update app catalogue.',
      });
    }
  });

  app.get('/api/desktop/launch-metrics', (_req, res) => {
    return res.json({
      latest: getLatestLaunchTelemetry(),
      recent: getRecentLaunchTelemetry(20),
    });
  });

  app.post('/api/desktop/benchmark', async (req, res) => {
    try {
      const { apps, repetitions } = (req.body || {}) as {
        apps?: string[];
        repetitions?: number;
      };
      const cleanApps = Array.isArray(apps)
        ? apps.map((a) => String(a).trim()).filter(Boolean).slice(0, 8)
        : undefined;
      const report = await runGuiAcceptanceBenchmarkSuite(ai, {
        apps: cleanApps,
        repetitions: typeof repetitions === 'number' ? Math.max(1, Math.min(10, repetitions)) : 5,
        skipAiPlanner: true,
      });
      return res.json(report);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Benchmark execution failed.',
      });
    }
  });

  // --- Safe User File Manager ---
  app.get('/api/desktop/files/roots', (_req, res) => {
    return res.json({ roots: getDefaultSafeFileRoots() });
  });

  app.post('/api/desktop/files', (req, res) => {
    const body = (req.body || {}) as {
      operation?: FileManagerOperation;
      targetPath?: string;
      destinationPath?: string;
      query?: string;
      content?: string;
      maxDepth?: number;
      approved?: boolean;
    };
    if (!body.operation) {
      return res.status(400).json({ ok: false, error: 'operation is required.' });
    }
    const result = executeFileManagerOperation({
      operation: body.operation,
      targetPath: body.targetPath,
      destinationPath: body.destinationPath,
      query: body.query,
      content: body.content,
      maxDepth: body.maxDepth,
      approved: body.approved === true,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(result.ok ? 200 : 400).json(result);
  });

  // --- Workspace Coding Intelligence ---
  app.post('/api/coder/tree', (req, res) => {
    const body = (req.body || {}) as { maxDepth?: number };
    return res.json(inspectProjectTree({ maxDepth: body.maxDepth }));
  });

  app.post('/api/coder/read', (req, res) => {
    const body = (req.body || {}) as { paths?: string[] };
    if (!Array.isArray(body.paths)) {
      return res.status(400).json({ error: 'paths array is required.' });
    }
    return res.json(readProjectFiles(body.paths.map((p) => String(p))));
  });

  app.post('/api/coder/search', (req, res) => {
    const body = (req.body || {}) as { query?: string; caseSensitive?: boolean; maxHits?: number };
    if (!body.query || !String(body.query).trim()) {
      return res.status(400).json({ error: 'query is required.' });
    }
    return res.json(
      searchProjectCode(String(body.query), {
        caseSensitive: Boolean(body.caseSensitive),
        maxHits: body.maxHits,
      }),
    );
  });

  app.post('/api/coder/edit', (req, res) => {
    const body = (req.body || {}) as { filePath?: string; content?: string; approved?: boolean };
    if (!body.filePath) {
      return res.status(400).json({ ok: false, error: 'filePath is required.' });
    }
    const result = editProjectFileWithBackup({
      filePath: String(body.filePath),
      content: String(body.content ?? ''),
      approved: body.approved === true,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/coder/check', async (req, res) => {
    const body = (req.body || {}) as { kind?: ProjectCheckKind };
    const kind = String(body.kind || '') as ProjectCheckKind;
    if (kind !== 'test' && kind !== 'lint' && kind !== 'build') {
      return res.status(400).json({
        ok: false,
        error: 'kind must be one of: test, lint, build.',
      });
    }
    const result = await runProjectCheck(kind);
    return res.status(result.ok ? 200 : 500).json(result);
  });

  // --- Safe Screen Freeze Overlay & Fast Voice PC Actions ---
  app.get('/api/desktop/freeze', (_req, res) => {
    return res.json({ ok: true, status: getScreenFreezeStatus() });
  });

  app.post('/api/desktop/freeze', async (req, res) => {
    const body = (req.body || {}) as {
      frozen?: boolean;
      reason?: string;
      timeoutSec?: number;
    };
    if (typeof body.frozen !== 'boolean') {
      return res.status(400).json({ ok: false, error: 'frozen boolean is required.' });
    }
    const result = body.frozen
      ? await freezeScreenState({ reason: body.reason, timeoutSec: body.timeoutSec })
      : await unfreezeScreenState({ reason: body.reason });
    return res.json(result);
  });

  app.post('/api/desktop/document/read', (req, res) => {
    const body = (req.body || {}) as { filePath?: string; maxChars?: number };
    if (!body.filePath) {
      return res.status(400).json({ ok: false, error: 'filePath is required.' });
    }
    const result = readDocumentFast(String(body.filePath), { maxChars: body.maxChars });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/project/find-open', async (req, res) => {
    const body = (req.body || {}) as { query?: string; open?: boolean; maxDepth?: number };
    if (!body.query || !String(body.query).trim()) {
      return res.status(400).json({ ok: false, error: 'query is required.' });
    }
    const result = await findAndOpenProjectFolder(String(body.query), {
      open: body.open !== false,
      maxDepth: body.maxDepth,
    });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/windows/cleanup', async (req, res) => {
    const body = (req.body || {}) as {
      mode?: 'minimize' | 'close';
      keepTitles?: string[];
      approved?: boolean;
    };
    const result = await executeCloseUnnecessaryWindows({
      mode: body.mode === 'close' ? 'close' : 'minimize',
      keepTitles: Array.isArray(body.keepTitles) ? body.keepTitles.map((t) => String(t)) : undefined,
      approved: body.approved === true,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(result.ok ? 200 : 400).json(result);
  });

  // --- Modular Tool Hub, System Diagnostics, Network, Spreadsheets, PDF & Folder Organizer ---
  app.get('/api/tools/catalog', (req, res) => {
    const category = typeof req.query.category === 'string' ? (req.query.category as ModularToolCategory) : undefined;
    return res.json({ ok: true, tools: listModularTools(category) });
  });

  app.post('/api/tools/plan', (req, res) => {
    const body = (req.body || {}) as { goal?: string };
    if (!body.goal || !String(body.goal).trim()) {
      return res.status(400).json({ ok: false, error: 'goal is required.' });
    }
    return res.json({ ok: true, plan: buildAutonomousPlan(String(body.goal)) });
  });

  app.post('/api/tools/execute', async (req, res) => {
    const body = (req.body || {}) as {
      toolId?: string;
      args?: Record<string, unknown>;
      approved?: boolean;
    };
    if (!body.toolId) {
      return res.status(400).json({ ok: false, error: 'toolId is required.' });
    }
    const result = await executeModularTool(String(body.toolId), body.args || {}, {
      approved: body.approved === true,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/api/system/diagnose', async (req, res) => {
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 8;
    const diagnosis = await diagnosePerformanceCulprits(limit);
    return res.json(diagnosis);
  });

  app.post('/api/system/network-diagnostics', async (req, res) => {
    const body = (req.body || {}) as { host?: string };
    const result = await runNetworkDiagnostics(body.host || 'www.google.com');
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/files/organize', (req, res) => {
    const body = (req.body || {}) as { folderPath?: string; approved?: boolean };
    if (!body.folderPath) {
      return res.status(400).json({ ok: false, error: 'folderPath is required.' });
    }
    const result = executeFolderOrganization(String(body.folderPath), {
      approved: body.approved === true,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/document/spreadsheet', (req, res) => {
    const body = (req.body || {}) as { filePath?: string; previewRows?: number };
    if (!body.filePath) {
      return res.status(400).json({ ok: false, error: 'filePath is required.' });
    }
    const result = analyzeSpreadsheetCsv(String(body.filePath), { previewRows: body.previewRows });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/document/pdf', (req, res) => {
    const body = (req.body || {}) as { filePath?: string };
    if (!body.filePath) {
      return res.status(400).json({ ok: false, error: 'filePath is required.' });
    }
    const result = inspectPdfBasic(String(body.filePath));
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/api/desktop/discover', async (_req, res) => {
    try {
      const report = await discoverPcFeatures(SKILLS_DATA_ROOT);
      return res.json(report);
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to discover PC features.',
      });
    }
  });

  // --- Advanced Computer-Use Upgrade Routes (File Dialog, Restart Recovery, Unfamiliar UI, Responsiveness, Advanced Browser) ---
  app.get('/api/desktop/recovery/status', (_req, res) => {
    return res.json(getRecoveryStatus(SKILLS_DATA_ROOT));
  });

  app.post('/api/desktop/recovery/event', (req, res) => {
    const body = (req.body || {}) as {
      level?: 'info' | 'warn' | 'error';
      category?: 'boot' | 'crash' | 'freeze' | 'renderer' | 'task' | 'startup';
      message?: string;
    };
    const msg = typeof body.message === 'string' ? body.message.trim().slice(0, 320) : '';
    if (!msg) return res.status(400).json({ ok: false, error: 'message is required.' });
    const level = body.level === 'warn' || body.level === 'error' ? body.level : 'info';
    const allowedCats = new Set(['boot', 'crash', 'freeze', 'renderer', 'task', 'startup']);
    const category = body.category && allowedCats.has(body.category) ? body.category : 'task';
    const entry = appendRecoveryEvent(SKILLS_DATA_ROOT, { level, category, message: msg });
    return res.json({ ok: true, entry });
  });

  app.post('/api/desktop/file-dialog', async (req, res) => {
    const body = (req.body || {}) as {
      action?: 'validate' | 'drive';
      mode?: 'open' | 'save' | 'browse_folder';
      filePaths?: string[];
      targetDirectory?: string;
      accept?: string;
      approved?: boolean;
    };
    const files = Array.isArray(body.filePaths) ? body.filePaths.map((p) => String(p)) : [];
    if (body.action === 'validate') {
      const validation = validateUploadFiles(files, { accept: body.accept });
      return res.status(validation.ok ? 200 : 400).json(validation);
    }
    const mode =
      body.mode === 'save' ? 'save' : body.mode === 'browse_folder' ? 'browse_folder' : 'open';
    if (mode === 'save' && body.approved !== true) {
      return res.status(403).json({
        ok: false,
        requiresApproval: true,
        mode,
        error: 'Explicit user approval is required before saving or overwriting a file.',
      });
    }
    const result = await driveWindowsFileDialog({
      mode,
      filePaths: files,
      targetDirectory: body.targetDirectory,
      accept: body.accept,
    });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/drag-drop', async (req, res) => {
    const body = (req.body || {}) as {
      from?: { x: number; y: number };
      to?: { x: number; y: number };
      label?: string;
      approved?: boolean;
    };
    if (!body.from || !body.to) {
      return res.status(400).json({ ok: false, error: 'from and to coordinates are required.' });
    }
    if (isElectronBridgeConnected() && body.approved !== true) {
      return res.status(403).json({
        ok: false,
        requiresApproval: true,
        error: 'Explicit user approval is required before executing desktop drag-and-drop.',
      });
    }
    const result = await performDesktopDragAndDrop({
      from: body.from,
      to: body.to,
      label: body.label,
    });
    return res.status(result.ok ? 200 : 503).json(result);
  });

  app.post('/api/desktop/ui-analyze', async (req, res) => {
    const result = await executeModularTool('ui.analyze_unfamiliar', (req.body || {}) as Record<string, unknown>);
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/responsiveness', async (req, res) => {
    const body = (req.body || {}) as {
      windows?: Array<{ id: string; title: string; processName: string; isResponding?: boolean; bounds?: { x: number; y: number; width: number; height: number } }>;
      targetWindowTitle?: string;
      cpuPercent?: number;
      ramUsedPercent?: number;
      ipcResponsive?: boolean;
      electronRendererUnresponsive?: boolean;
    };
    const windows =
      Array.isArray(body.windows) && body.windows.length > 0
        ? body.windows
        : isElectronBridgeConnected()
          ? await electronBridgeClient.listWindows()
          : [];
    const diagnosis = classifyResponsiveness({
      windows: windows as Parameters<typeof classifyResponsiveness>[0]['windows'],
      targetWindowTitle: body.targetWindowTitle,
      cpuPercent: body.cpuPercent,
      ramUsedPercent: body.ramUsedPercent,
      ipcResponsive: body.ipcResponsive,
      electronRendererUnresponsive: body.electronRendererUnresponsive,
    });
    return res.json({ ok: true, diagnosis });
  });

  app.post('/api/desktop/browser-advanced', async (req, res) => {
    const result = await executeModularTool(
      'browser.advanced_action',
      (req.body || {}) as Record<string, unknown>,
    );
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/voice-command', async (req, res) => {
    const body = (req.body || {}) as { command?: string; approved?: boolean };
    if (!body.command || !String(body.command).trim()) {
      return res.status(400).json({ ok: false, error: 'command is required.' });
    }
    const result = await executeFastVoiceCommand(String(body.command), {
      ai,
      approved: body.approved === true,
      skillsRootDir: SKILLS_DATA_ROOT,
    });
    if (result.requiresApproval) {
      return res.status(403).json(result);
    }
    return res.status(200).json(result);
  });

  // --- Proactive Awareness, Live PC Telemetry & Morning Briefings ---
  app.get('/api/proactive/status', async (_req, res) => {
    try {
      const telemetry = await collectPcTelemetry();
      return res.json(getProactiveStatusSnapshot(telemetry));
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read PC telemetry.',
      });
    }
  });

  app.get('/api/proactive/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: unknown) => {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // ignore closed socket
      }
    };

    sendEvent({
      type: 'snapshot',
      timestamp: new Date().toISOString(),
      status: getProactiveStatusSnapshot(),
    });

    const unsub = subscribeProactiveEvents((evt) => sendEvent(evt));
    const hb = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        // ignore
      }
    }, 20000);
    hb.unref?.();

    req.on('close', () => {
      clearInterval(hb);
      unsub();
    });
  });

  app.post('/api/proactive/briefing', async (req, res) => {
    try {
      const { extraContext, routineLabel } = (req.body || {}) as {
        extraContext?: string;
        routineLabel?: string;
      };
      const briefing = await generateProactiveBriefing(ai, {
        extraContext: typeof extraContext === 'string' ? extraContext.slice(0, 240) : undefined,
        routineLabel: typeof routineLabel === 'string' ? routineLabel.slice(0, 80) : undefined,
      });
      return res.json({ ok: true, briefing });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate briefing.',
      });
    }
  });

  app.post('/api/proactive/config', (req, res) => {
    try {
      const cfg = updateProactiveConfig((req.body || {}) as Record<string, unknown>);
      return res.json({ ok: true, config: cfg });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to update proactive config.',
      });
    }
  });

  app.post('/api/proactive/routines', (req, res) => {
    try {
      const body = (req.body || {}) as {
        id?: string;
        label?: string;
        timeHHMM?: string;
        prompt?: string;
        enabled?: boolean;
      };
      const routine = addOrUpdateRoutine({
        id: typeof body.id === 'string' ? body.id : undefined,
        label: String(body.label || ''),
        timeHHMM: String(body.timeHHMM || ''),
        prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      });
      return res.json({ ok: true, routine });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to save routine.',
      });
    }
  });

  app.delete('/api/proactive/routines/:id', (req, res) => {
    const removed = removeProactiveRoutine(String(req.params.id || ''));
    if (!removed) {
      return res.status(404).json({ error: 'Routine not found.' });
    }
    return res.json({ ok: true });
  });

  // --- Fast PowerShell Runner, Universal App Discovery/Launcher, Write-In-App, Browser Search ---
  app.post('/api/desktop/powershell', async (req, res) => {
    const { command, timeoutMs, approved } = (req.body || {}) as {
      command?: string;
      timeoutMs?: number;
      approved?: boolean;
    };
    const cmd = typeof command === 'string' ? command.trim() : '';
    const safety = classifyPowerShellCommandSafety(cmd);
    if (safety.riskLevel === 'blocked') {
      return res.status(400).json({ ok: false, error: safety.reason, safety });
    }
    if (safety.requiresApproval && approved !== true) {
      return res.status(403).json({
        ok: false,
        requiresApproval: true,
        safety,
        error: safety.reason,
      });
    }
    if (!isElectronBridgeConnected()) {
      return res.status(503).json({
        ok: false,
        safety,
        error: 'Fast PowerShell execution requires the connected Windows Electron desktop shell.',
      });
    }
    try {
      const result = await electronBridgeClient.runPowerShell(
        cmd,
        typeof timeoutMs === 'number' ? timeoutMs : 10000,
      );
      return res.json({ ...result, safety });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        safety,
        error: err instanceof Error ? err.message : 'PowerShell execution failed.',
      });
    }
  });

  app.get('/api/desktop/installed-apps', async (_req, res) => {
    if (!isElectronBridgeConnected()) {
      return res.json({ connected: false, apps: [], count: 0 });
    }
    try {
      const apps = await electronBridgeClient.discoverInstalledApps();
      return res.json({ connected: true, apps, count: apps.length });
    } catch (err) {
      return res.status(500).json({
        connected: true,
        apps: [],
        count: 0,
        error: err instanceof Error ? err.message : 'Unable to discover installed apps.',
      });
    }
  });

  app.post('/api/desktop/smart-launch', async (req, res) => {
    const { appName, verifyWithVision } = (req.body || {}) as {
      appName?: string;
      verifyWithVision?: boolean;
    };
    if (!appName || typeof appName !== 'string' || !appName.trim()) {
      return res.status(400).json({ ok: false, error: 'appName is required.' });
    }
    const result = await smartLaunchAnyInstalledApp(ai, appName.trim(), {
      verifyWithVision: verifyWithVision !== false,
    });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/write-in-app', async (req, res) => {
    const { appName, text, pressEnter, clearFirst } = (req.body || {}) as {
      appName?: string;
      text?: string;
      pressEnter?: boolean;
      clearFirst?: boolean;
    };
    const result = await writeTextInApp(ai, {
      appName: String(appName || ''),
      text: String(text || ''),
      pressEnter: Boolean(pressEnter),
      clearFirst: Boolean(clearFirst),
    });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/desktop/browser-search', async (req, res) => {
    const { query, browserName, engine } = (req.body || {}) as {
      query?: string;
      browserName?: string;
      engine?: 'google' | 'bing';
    };
    const result = await searchInBrowser(ai, {
      query: String(query || ''),
      browserName: typeof browserName === 'string' ? browserName : undefined,
      engine: engine === 'bing' ? 'bing' : 'google',
    });
    return res.status(result.ok ? 200 : 400).json(result);
  });

  // --- Floating Neural AI Orb Lifecycle, Settings, Commands & SSE Stream ---
  app.get('/api/orb/state', (_req, res) => {
    return res.json({
      state: orbStateController.getSnapshot(),
      settings: orbStateController.getSettings(),
    });
  });

  app.get('/api/orb/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const cleanup = () => {
      clearInterval(keepAlive);
      orbStateController.off('state', onState);
      orbStateController.off('settings', onSettings);
      orbStateController.off('command', onCommand);
    };

    const writePacket = (packet: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(`data: ${JSON.stringify(packet)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const onState = (state: unknown) => {
      writePacket({ type: 'state', state, timestamp: new Date().toISOString() });
    };
    const onSettings = (settings: unknown) => {
      writePacket({ type: 'settings', settings, timestamp: new Date().toISOString() });
    };
    const onCommand = (cmd: Record<string, unknown>) => {
      writePacket({ type: 'command', ...cmd });
    };

    const keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 20000);

    orbStateController.on('state', onState);
    orbStateController.on('settings', onSettings);
    orbStateController.on('command', onCommand);

    writePacket({
      type: 'initial',
      state: orbStateController.getSnapshot(),
      settings: orbStateController.getSettings(),
      timestamp: new Date().toISOString(),
    });

    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.post('/api/orb/settings', (req, res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Orb settings payload must be an object.' });
    }
    const settings = orbStateController.updateSettings(req.body as Partial<OrbSettings>);
    return res.json({ ok: true, settings });
  });

  app.post('/api/orb/settings/reset-position', (_req, res) => {
    const settings = orbStateController.resetSettingsPosition();
    return res.json({ ok: true, settings });
  });

  const ALLOWED_ORB_EVENT_TYPES = new Set([
    'voice:listening-started',
    'voice:listening-ended',
    'voice:speech-started',
    'voice:speech-finished',
    'voice:audio-level',
    'ai:thinking',
    'ai:idle',
    'system:error',
    'system:error-acknowledged',
    'desktop:action-started',
    'desktop:action-progress',
    'desktop:action-completed',
    'desktop:action-failed',
    'desktop:action-cancelled',
    'skill:creation-started',
    'skill:planning',
    'skill:generating',
    'skill:installing',
    'skill:testing',
    'skill:completed',
    'skill:failed',
  ]);

  app.post('/api/orb/event', (req, res) => {
    const body = req.body as Partial<OrbLifecycleEvent> | undefined;
    if (!body || typeof body.type !== 'string' || !ALLOWED_ORB_EVENT_TYPES.has(body.type)) {
      return res.status(400).json({ error: 'Valid Orb lifecycle event type is required.' });
    }
    if (
      body.type !== 'voice:audio-level' &&
      body.type !== 'system:error' &&
      body.type !== 'system:error-acknowledged' &&
      (!('operationId' in body) || typeof body.operationId !== 'string' || !body.operationId.trim())
    ) {
      return res.status(400).json({ error: 'operationId string is required for this event.' });
    }
    const state = orbStateController.handleEvent(body as OrbLifecycleEvent);
    return res.json({ ok: true, state });
  });

  app.post('/api/orb/error/ack', (req, res) => {
    const { errorId } = (req.body || {}) as { errorId?: string };
    const state = orbStateController.handleEvent({
      type: 'system:error-acknowledged',
      errorId: typeof errorId === 'string' && errorId.trim() ? errorId.trim() : undefined,
    });
    return res.json({ ok: true, state });
  });

  const ALLOWED_ORB_COMMANDS = new Set<OrbMenuCommand>([
    'open-chat',
    'activate-voice',
    'toggle-hands-free',
    'stop-operation',
    'view-task',
    'open-settings',
    'toggle-mute',
    'ack-error',
  ]);

  app.post('/api/orb/command', (req, res) => {
    const { command, payload } = (req.body || {}) as {
      command?: OrbMenuCommand;
      payload?: Record<string, unknown>;
    };
    if (!command || !ALLOWED_ORB_COMMANDS.has(command)) {
      return res.status(400).json({ error: 'Valid Orb command is required.' });
    }
    if (command === 'stop-operation') {
      triggerGlobalEmergencyStop('Stopped via Floating Neural Orb');
    }
    orbStateController.dispatchCommand(command, payload);
    return res.json({
      ok: true,
      state: orbStateController.getSnapshot(),
      settings: orbStateController.getSettings(),
    });
  });

  app.all('/api/*', apiNotFoundHandler);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(APP_ROOT_DIR, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 4 * 1024 * 1024,
    perMessageDeflate: false,
  });

  wss.on('error', (err) => {
    console.error('Live WebSocketServer error:', err);
  });

  server.on('error', (err) => {
    console.error('HTTP server error:', err);
  });

  server.on('upgrade', (request, socket, head) => {
    const url = request.url || '';
    if (url.startsWith('/api/live')) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let isClosed = false;
    let isAlive = true;
    const liveListeningOpId = `live_mic_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let listeningActive = false;

    clientWs.on('pong', () => {
      isAlive = true;
    });
    const wsHeartbeat = setInterval(() => {
      if (clientWs.readyState !== WebSocket.OPEN) return;
      if (!isAlive) {
        clientWs.terminate();
        return;
      }
      isAlive = false;
      try {
        clientWs.ping();
      } catch {
        // ignore ping failure
      }
    }, 30_000);

    clientWs.on('error', (err) => {
      console.error('Live WebSocket client error:', err);
    });

    const endLiveListening = () => {
      if (listeningActive) {
        listeningActive = false;
        orbStateController.handleEvent({
          type: 'voice:listening-ended',
          operationId: liveListeningOpId,
        });
      }
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    let liveUtteranceBuffer = '';
    let lastVoiceControlKey = '';
    let lastVoiceControlAt = 0;
    const announcedApprovalIds = new Set<string>();

    const onDesktopEventForLive = (evt: { status?: { activeTask?: { id?: string; status?: string; pendingApproval?: { id?: string; status?: string; summary?: string } | null } | null } }) => {
      if (isClosed) return;
      const task = evt?.status?.activeTask;
      const pending = task?.pendingApproval;
      if (task?.id && pending?.id && pending.status === 'pending' && !announcedApprovalIds.has(pending.id)) {
        announcedApprovalIds.add(pending.id);
        sendJson({
          type: 'desktopPrompt',
          kind: 'approval_needed',
          taskId: task.id,
          approvalId: pending.id,
          text: describeApprovalForSpeech(pending.summary || 'Sensitive desktop action'),
        });
      }
    };
    desktopEvents.on('update', onDesktopEventForLive);

    const handleLiveVoiceTranscriptControl = (chunk: string) => {
      liveUtteranceBuffer = `${liveUtteranceBuffer} ${chunk}`.replace(/\s+/g, ' ').trim().slice(-240);
      const runtime = getDesktopRuntimeStatus();
      const activeTask = runtime.activeTask;
      const hasPendingApproval = Boolean(activeTask?.pendingApproval?.status === 'pending');
      const hasActiveTask = Boolean(
        activeTask &&
          (activeTask.status === 'running' ||
            activeTask.status === 'paused' ||
            activeTask.status === 'awaiting_approval'),
      );

      const action = matchDesktopVoiceControl(liveUtteranceBuffer, {
        hasPendingApproval,
        hasActiveTask,
        emergencyStopped: runtime.emergencyStopped,
        screenFrozen: getScreenFreezeStatus().frozen,
      });

      const now = Date.now();
      const dedupeKey = `${action || ''}:${activeTask?.pendingApproval?.id || activeTask?.id || 'global'}`;

      if (action && !(dedupeKey === lastVoiceControlKey && now - lastVoiceControlAt < 2500)) {
        lastVoiceControlKey = dedupeKey;
        lastVoiceControlAt = now;
        liveUtteranceBuffer = '';

        try {
          if (action === 'emergency_stop') {
            void unfreezeScreenState({
              reason: 'Spoken emergency stop',
              eventType: 'emergency_unfreeze',
            });
            triggerGlobalEmergencyStop('Spoken voice command: Emergency stop');
            sendJson({
              type: 'voiceControl',
              action,
              message: 'Emergency stop activated. All desktop actions halted and any freeze overlay released.',
            });
          } else if (action === 'freeze_screen') {
            void freezeScreenState({ reason: 'Spoken voice command: Freeze screen' }).then((r) => {
              sendJson({
                type: 'voiceControl',
                action,
                message: r.note,
              });
            });
          } else if (action === 'unfreeze_screen') {
            void unfreezeScreenState({ reason: 'Spoken voice command: Unfreeze screen' }).then((r) => {
              sendJson({
                type: 'voiceControl',
                action,
                message: r.note,
              });
            });
          } else if (action === 'reset_emergency') {
            resetGlobalEmergencyStop();
            sendJson({
              type: 'voiceControl',
              action,
              message: 'Emergency stop cleared. Ready for commands.',
            });
          } else if (action === 'approve' && activeTask?.id) {
            resolveDesktopApproval(activeTask.id, { approved: true, approveAllSafeForTask: false });
            sendJson({
              type: 'voiceControl',
              action,
              taskId: activeTask.id,
              message: 'Approved. Proceeding with the step.',
            });
          } else if (action === 'approve_safe_task' && activeTask?.id) {
            resolveDesktopApproval(activeTask.id, { approved: true, approveAllSafeForTask: true });
            sendJson({
              type: 'voiceControl',
              action,
              taskId: activeTask.id,
              message: 'Approved for the rest of this task.',
            });
          } else if (action === 'deny' && activeTask?.id) {
            resolveDesktopApproval(activeTask.id, { approved: false, approveAllSafeForTask: false });
            sendJson({
              type: 'voiceControl',
              action,
              taskId: activeTask.id,
              message: 'Action rejected and stopped.',
            });
          } else if (action === 'pause' && activeTask?.id && activeTask.status === 'running') {
            pauseDesktopTask(activeTask.id);
            sendJson({
              type: 'voiceControl',
              action,
              taskId: activeTask.id,
              message: 'Desktop task paused.',
            });
          } else if (action === 'resume' && activeTask?.id && activeTask.status === 'paused') {
            resumeDesktopTask(activeTask.id);
            sendJson({
              type: 'voiceControl',
              action,
              taskId: activeTask.id,
              message: 'Desktop task resumed.',
            });
          }
        } catch (err) {
          sendJson({
            type: 'voiceControl',
            action,
            message: err instanceof Error ? err.message : 'Unable to apply voice command.',
          });
        }
        return;
      }

      if (!hasPendingApproval && isSleepPhrase(liveUtteranceBuffer)) {
        const sleepKey = 'sleep:global';
        if (!(sleepKey === lastVoiceControlKey && now - lastVoiceControlAt < 2500)) {
          lastVoiceControlKey = sleepKey;
          lastVoiceControlAt = now;
          liveUtteranceBuffer = '';
          sendJson({
            type: 'voiceControl',
            action: 'sleep',
            message: 'Standing by. Say Hey Jarvis to wake me.',
          });
        }
      }
    };

    clientWs.on('message', async (raw) => {
      try {
        let msg: {
          type?: string;
          audio?: string;
          video?: string;
          text?: string;
          voiceName?: string;
          soulContext?: SoulContextPayload;
        };
        try {
          msg = JSON.parse(raw.toString()) as typeof msg;
        } catch {
          sendJson({ type: 'error', error: 'Malformed WebSocket message JSON.' });
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'init' && !liveSession) {
          if (!process.env.GEMINI_API_KEY || !liveAi) {
            const errMsg = 'GEMINI_API_KEY not configured on server for Live audio.';
            orbStateController.handleEvent({
              type: 'system:error',
              message: errMsg,
              code: 'LIVE_NO_API_KEY',
              source: 'live_voice',
            });
            sendJson({ type: 'error', error: errMsg });
            return;
          }

          const voiceName =
            msg.voiceName && ALLOWED_VOICES.has(msg.voiceName)
              ? msg.voiceName
              : DEFAULT_FEMALE_VOICE;

          const liveSkillMap = new Map<string, SkillPayloadItem>();
          const liveDynamicDecls: FunctionDeclaration[] = [];

          for (const s of mergeWithActiveDiskSkills(msg.soulContext?.skills)) {
            if (!s.enabled || s.kind !== 'executable' || !s.code) continue;
            const toolName = `skill_${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 42)}_${liveDynamicDecls.length}`;
            let parsedParams: FunctionDeclaration['parameters'] = {
              type: Type.OBJECT,
              properties: { input: { type: Type.STRING, description: 'Tool input' } },
            };
            if (s.parametersJson) {
              try {
                parsedParams = JSON.parse(s.parametersJson) as FunctionDeclaration['parameters'];
              } catch {
                // fallback
              }
            }
            liveSkillMap.set(toolName, s);
            liveDynamicDecls.push({
              name: toolName,
              description: s.description,
              behavior: Behavior.NON_BLOCKING,
              parameters: parsedParams,
            });
          }

          const buildLiveTools = () => [
            {
              functionDeclarations: [
                liveRememberFactDecl,
                liveCreateTaskDecl,
                liveManageTimerDecl,
                liveAutoForgeSkillDecl,
                liveControlRobotDecl,
                liveDesktopObserveDecl,
                liveDesktopControlDecl,
                liveGuiLaunchAppDecl,
                liveRunPowerShellDecl,
                liveSmartLaunchAppDecl,
                liveWriteInAppDecl,
                liveSearchInBrowserDecl,
                liveGetPcTelemetryDecl,
                liveGenerateBriefingDecl,
                liveManageFilesDecl,
                liveProjectCoderDecl,
                liveScreenFreezeDecl,
                liveReadDocumentFastDecl,
                liveFindProjectFolderDecl,
                liveCleanupWindowsDecl,
                liveDiagnosePerformanceDecl,
                liveNetworkDiagnosticsDecl,
                liveOrganizeFolderDecl,
                liveAnalyzeSpreadsheetDecl,
                liveInspectPdfDecl,
                livePlanAutonomousTaskDecl,
                liveVoicePcCommandDecl,
                ...liveDynamicDecls,
              ],
            },
          ];

          liveSession = await liveAi.live.connect({
            model: 'gemini-4-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              realtimeInputConfig: {
                automaticActivityDetection: {
                  startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
                  endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
                  prefixPaddingMs: 80,
                  silenceDurationMs: 260,
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              tools: buildLiveTools(),
              systemInstruction: buildSystemInstruction(msg.soulContext),
            },
            callbacks: {
              onmessage: async (message: LiveServerMessage) => {
                if (isClosed) return;
                const content = message.serverContent;

                if (content?.inputTranscription?.text) {
                  sendJson({
                    type: 'inputTranscript',
                    text: content.inputTranscription.text,
                  });
                  handleLiveVoiceTranscriptControl(content.inputTranscription.text);
                }
                if (content?.outputTranscription?.text) {
                  sendJson({
                    type: 'outputTranscript',
                    text: content.outputTranscription.text,
                  });
                }

                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({ type: 'audio', data: part.inlineData.data });
                  }
                }

                if (content?.interrupted) {
                  sendJson({ type: 'interrupted' });
                }

                if (content?.turnComplete) {
                  liveUtteranceBuffer = '';
                  sendJson({ type: 'turnComplete' });
                }

                for (const call of message.toolCall?.functionCalls ?? []) {
                  const callName = call.name || '';
                  const callArgs = (call.args || {}) as Record<string, unknown>;

                  if (callName === 'auto_forge_skill') {
                    const goal = String(callArgs.goal || '').trim();
                    if (goal) {
                      try {
                        const run = await startSkillPipeline(ai, SKILLS_DATA_ROOT, {
                          goal,
                          existingSkills: msg.soulContext?.skills,
                          memories: msg.soulContext?.memories,
                          tasks: msg.soulContext?.tasks,
                        });
                        sendJson({
                          type: 'toolAction',
                          action: { type: 'skill_pipeline_proposal', args: { run } },
                        });
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'awaiting_user_approval',
                                stage: 5,
                                runId: run.id,
                                skillName: run.plan?.skillName,
                                summary: run.plan?.summary,
                                note: 'Tell the user you prepared the implementation plan and are waiting for their approval in the Skill Forge Approval Gate before installing or creating files.',
                              },
                            },
                          ],
                        });
                      } catch (err) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'error',
                                error: err instanceof Error ? err.message : 'Pipeline planning failed',
                              },
                            },
                          ],
                        });
                      }
                      continue;
                    }
                  }

                  const customSkill = liveSkillMap.get(callName);
                  if (customSkill && customSkill.code) {
                    const exec = await executeSandboxedTool(customSkill.code, callArgs, customSkill.name);
                    sendJson({
                      type: 'toolAction',
                      action: {
                        type: 'executed_forged_skill',
                        args: {
                          name: customSkill.name,
                          ok: exec.ok,
                          durationMs: exec.durationMs,
                        },
                      },
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: exec.ok
                            ? { status: 'executed', output: exec.result }
                            : { status: 'error', error: exec.error },
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'desktop_observe') {
                    try {
                      const snap = await observeDesktop(ai, {
                        scope: callArgs.scope === 'window' ? 'window' : 'full',
                        runOcr: true,
                        runVision: true,
                        objective: typeof callArgs.objective === 'string' ? callArgs.objective : undefined,
                      });
                      sendJson({
                        type: 'toolAction',
                        action: {
                          type: 'desktop_observed',
                          args: {
                            activeWindow: snap.activeWindow?.title || 'None',
                            elementsCount: snap.elements.length,
                          },
                        },
                      });
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'observed',
                              transportUsed: snap.transportUsed,
                              activeWindow: snap.activeWindow,
                              focusedControl: snap.focusedControl || null,
                              browserContexts: snap.browserContexts || [],
                              elements: snap.elements.slice(0, 15).map((e) => ({
                                id: e.id,
                                type: e.type,
                                label: e.label,
                              })),
                              ocrSummary: snap.ocrTextSummary.slice(0, 1000),
                            },
                          },
                        ],
                      });
                    } catch (err) {
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'error',
                              error: err instanceof Error ? err.message : 'Screen observation failed',
                            },
                          },
                        ],
                      });
                    }
                    continue;
                  }

                  if (callName === 'desktop_control') {
                    const goal = String(callArgs.goal || '').trim();
                    if (goal) {
                      try {
                        const task = startAutonomousDesktopTask(ai, goal);
                        sendJson({
                          type: 'toolAction',
                          action: {
                            type: 'desktop_control_started',
                            args: { taskId: task.id, goal: task.goal },
                          },
                        });
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'started',
                                taskId: task.id,
                                goal: task.goal,
                                note: 'Give a brief natural spoken confirmation that you started the desktop task and will request approval for any risky step.',
                              },
                            },
                          ],
                        });
                      } catch (err) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'error',
                                error: err instanceof Error ? err.message : 'Unable to start desktop task',
                              },
                            },
                          ],
                        });
                      }
                      continue;
                    }
                  }

                  if (callName === 'gui_launch_app') {
                    const appName = String(callArgs.appName || '').trim();
                    if (appName) {
                      try {
                        const telemetry = await runAiGuiAppLaunch(ai, appName, {
                          forceFreshLaunch: Boolean(callArgs.forceFreshLaunch),
                        });
                        sendJson({
                          type: 'toolAction',
                          action: {
                            type: 'gui_app_launched',
                            args: { telemetry },
                          },
                        });
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: telemetry as unknown as Record<string, unknown>,
                            },
                          ],
                        });
                      } catch (err) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: callName,
                              response: {
                                status: 'failed',
                                error: err instanceof Error ? err.message : 'GUI launch failed',
                              },
                            },
                          ],
                        });
                      }
                      continue;
                    }
                  }

                  if (callName === 'run_powershell') {
                    const command = String(callArgs.command || '').trim();
                    const safety = classifyPowerShellCommandSafety(command);
                    if (safety.requiresApproval) {
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'requires_approval',
                              command,
                              safety,
                              note: 'Tell the user this PowerShell command needs explicit approval before running and explain why briefly.',
                            },
                          },
                        ],
                      });
                      continue;
                    }
                    try {
                      if (!isElectronBridgeConnected()) {
                        throw new Error('Fast PowerShell execution requires the connected Windows Electron shell.');
                      }
                      const result = await electronBridgeClient.runPowerShell(
                        command,
                        typeof callArgs.timeoutMs === 'number' ? callArgs.timeoutMs : 10000,
                      );
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: result as unknown as Record<string, unknown>,
                          },
                        ],
                      });
                    } catch (err) {
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: call.id,
                            name: callName,
                            response: {
                              status: 'error',
                              error: err instanceof Error ? err.message : 'PowerShell failed',
                            },
                          },
                        ],
                      });
                    }
                    continue;
                  }

                  if (callName === 'smart_launch_app') {
                    const appName = String(callArgs.appName || '').trim();
                    const result = await smartLaunchAnyInstalledApp(ai, appName, { verifyWithVision: true });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'write_in_app') {
                    const result = await writeTextInApp(ai, {
                      appName: String(callArgs.appName || '').trim(),
                      text: String(callArgs.text || ''),
                      pressEnter: Boolean(callArgs.pressEnter),
                      clearFirst: Boolean(callArgs.clearFirst),
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'search_in_browser') {
                    const result = await searchInBrowser(ai, {
                      query: String(callArgs.query || '').trim(),
                      browserName: typeof callArgs.browserName === 'string' ? callArgs.browserName : undefined,
                      engine: callArgs.engine === 'bing' ? 'bing' : 'google',
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'get_pc_telemetry') {
                    const telemetry = await collectPcTelemetry();
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: telemetry as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'generate_briefing') {
                    const briefing = await generateProactiveBriefing(ai, {
                      extraContext: typeof callArgs.extraContext === 'string' ? callArgs.extraContext : undefined,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: briefing as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'manage_files') {
                    const op = String(callArgs.operation || '') as FileManagerOperation;
                    const result = executeFileManagerOperation({
                      operation: op,
                      targetPath: typeof callArgs.targetPath === 'string' ? callArgs.targetPath : undefined,
                      destinationPath:
                        typeof callArgs.destinationPath === 'string' ? callArgs.destinationPath : undefined,
                      query: typeof callArgs.query === 'string' ? callArgs.query : undefined,
                      content: typeof callArgs.content === 'string' ? callArgs.content : undefined,
                      maxDepth: typeof callArgs.maxDepth === 'number' ? callArgs.maxDepth : undefined,
                      approved: false,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'project_coder') {
                    const action = String(callArgs.action || '').trim();
                    let responsePayload: Record<string, unknown>;
                    if (action === 'tree') {
                      responsePayload = inspectProjectTree({
                        maxDepth: typeof callArgs.maxDepth === 'number' ? callArgs.maxDepth : 3,
                      }) as unknown as Record<string, unknown>;
                    } else if (action === 'read') {
                      const paths = Array.isArray(callArgs.paths)
                        ? callArgs.paths.map((p) => String(p))
                        : typeof callArgs.filePath === 'string'
                          ? [callArgs.filePath]
                          : [];
                      responsePayload = readProjectFiles(paths) as unknown as Record<string, unknown>;
                    } else if (action === 'search') {
                      responsePayload = searchProjectCode(String(callArgs.query || '')) as unknown as Record<string, unknown>;
                    } else if (action === 'check') {
                      const checkKind = String(callArgs.checkKind || 'test') as ProjectCheckKind;
                      responsePayload = (await runProjectCheck(checkKind)) as unknown as Record<string, unknown>;
                    } else if (action === 'edit') {
                      responsePayload = editProjectFileWithBackup({
                        filePath: String(callArgs.filePath || ''),
                        content: String(callArgs.content ?? ''),
                        approved: false,
                      }) as unknown as Record<string, unknown>;
                    } else {
                      responsePayload = {
                        ok: false,
                        error: `Unsupported project_coder action: ${action}`,
                      };
                    }
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: responsePayload,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'screen_freeze') {
                    const wantFreeze = Boolean(callArgs.frozen);
                    const result = wantFreeze
                      ? await freezeScreenState({
                          reason: typeof callArgs.reason === 'string' ? callArgs.reason : undefined,
                          timeoutSec: typeof callArgs.timeoutSec === 'number' ? callArgs.timeoutSec : undefined,
                        })
                      : await unfreezeScreenState({
                          reason: typeof callArgs.reason === 'string' ? callArgs.reason : 'Live voice command',
                        });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'read_document_fast') {
                    const result = readDocumentFast(String(callArgs.filePath || ''), {
                      maxChars: typeof callArgs.maxChars === 'number' ? callArgs.maxChars : undefined,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'find_project_folder') {
                    const result = await findAndOpenProjectFolder(String(callArgs.query || ''), {
                      open: callArgs.open !== false,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'cleanup_windows') {
                    const mode = callArgs.mode === 'close' ? 'close' : 'minimize';
                    const keepTitles = Array.isArray(callArgs.keepTitles)
                      ? callArgs.keepTitles.map((t) => String(t))
                      : undefined;
                    const result = await executeCloseUnnecessaryWindows({
                      mode,
                      keepTitles,
                      approved: false,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'diagnose_performance') {
                    const result = await diagnosePerformanceCulprits(
                      typeof callArgs.limit === 'number' ? callArgs.limit : 8,
                    );
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'network_diagnostics') {
                    const result = await runNetworkDiagnostics(
                      typeof callArgs.host === 'string' ? callArgs.host : 'www.google.com',
                    );
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'organize_folder') {
                    const result = executeFolderOrganization(String(callArgs.folderPath || ''), {
                      approved: false,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'analyze_spreadsheet') {
                    const result = analyzeSpreadsheetCsv(String(callArgs.filePath || ''));
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'inspect_pdf') {
                    const result = inspectPdfBasic(String(callArgs.filePath || ''));
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'plan_autonomous_task') {
                    const plan = buildAutonomousPlan(String(callArgs.goal || ''));
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: plan as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (callName === 'voice_pc_command') {
                    const result = await executeFastVoiceCommand(String(callArgs.command || ''), {
                      ai,
                      approved: false,
                      skillsRootDir: SKILLS_DATA_ROOT,
                    });
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: call.id,
                          name: callName,
                          response: result as unknown as Record<string, unknown>,
                        },
                      ],
                    });
                    continue;
                  }

                  if (
                    callName === 'remember_fact' ||
                    callName === 'create_task' ||
                    callName === 'manage_timer' ||
                    callName === 'control_robot'
                  ) {
                    sendJson({
                      type: 'toolAction',
                      action: { type: callName, args: callArgs },
                    });
                  }
                  liveSession?.sendToolResponse({
                    functionResponses: [
                      {
                        id: call.id,
                        name: callName,
                        response: { status: 'executed' },
                      },
                    ],
                  });
                }
              },
              onerror: (err: unknown) => {
                console.error('Gemini Live error:', err);
                const errMsg = err instanceof Error ? err.message : 'Live session error.';
                endLiveListening();
                orbStateController.handleEvent({
                  type: 'system:error',
                  message: errMsg,
                  code: 'LIVE_SESSION_ERROR',
                  source: 'live_voice',
                });
                sendJson({
                  type: 'error',
                  error: errMsg,
                });
              },
              onclose: () => {
                endLiveListening();
                if (!isClosed) {
                  sendJson({ type: 'closed' });
                }
              },
            },
          });

          listeningActive = true;
          orbStateController.handleEvent({
            type: 'voice:listening-started',
            operationId: liveListeningOpId,
            label: 'Listening (Live Audio)',
          });
          sendJson({ type: 'ready' });
          return;
        }

        if (!liveSession) return;

        if (msg.type === 'audio' && msg.audio) {
          liveSession.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'video' && msg.video) {
          liveSession.sendRealtimeInput({
            video: { data: msg.video, mimeType: 'image/jpeg' },
          });
        } else if (msg.type === 'text' && msg.text) {
          liveSession.sendRealtimeInput({
            text: msg.text,
          });
        } else if (msg.type === 'contextUpdate' && msg.soulContext) {
          liveSession.sendContextUpdate({
            systemInstruction: buildSystemInstruction(msg.soulContext),
          });
        }
      } catch (err) {
        console.error('WebSocket message error:', err);
        const errMsg = err instanceof Error ? err.message : 'Live bridge error.';
        endLiveListening();
        orbStateController.handleEvent({
          type: 'system:error',
          message: errMsg,
          code: 'LIVE_BRIDGE_ERROR',
          source: 'live_voice',
        });
        sendJson({
          type: 'error',
          error: errMsg,
        });
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      clearInterval(wsHeartbeat);
      desktopEvents.off('update', onDesktopEventForLive);
      endLiveListening();
      try {
        liveSession?.close();
      } catch {
        // ignore close error
      }
      liveSession = null;
    });
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down Jarvis-Soul server cleanly...`);
    const forceExitTimer = setTimeout(() => {
      process.exit(1);
    }, 5000);
    forceExitTimer.unref?.();

    orbStateController.clearTransientOperationsOnShutdown();
    orbStateController.dispose();
    stopProactiveMonitor();
    markCleanShutdown(SKILLS_DATA_ROOT);
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    await Promise.allSettled([
      new Promise<void>((resolve) => wss.close(() => resolve())),
      new Promise<void>((resolve) => server.close(() => resolve())),
      playwrightDriver.close(),
      terminateOcrWorker(),
    ]);
    process.exit(0);
  };

  process.once('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });

  server.on('close', () => {
    orbStateController.clearTransientOperationsOnShutdown();
    stopProactiveMonitor();
  });

  startProactiveMonitor(() => ai, 30000);
  reconcileInterruptedTasksOnBoot(SKILLS_DATA_ROOT);

  const BIND_HOST =
    process.env.HOST || (process.env.ELECTRON_RUN_AS_NODE === '1' ? '127.0.0.1' : '0.0.0.0');
  server.listen(PORT, BIND_HOST, () => {
    console.log(`Jarvis-Soul server running on http://${BIND_HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
