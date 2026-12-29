import { GoogleGenAI, Type } from '@google/genai';
import { performance } from 'node:perf_hooks';
import { generateUnifiedContent, hasAnyAiProviderConfigured, safeParseAiJson } from '../aiProviderRouter';
import {
  AppBenchmarkSummary,
  FocusedControlInfo,
  GuiToolDescriptor,
  LaunchTelemetryRecord,
  MouseActionParams,
  ScrollMode,
  StartSearchState,
  VisionLaunchVerification,
  WindowEventWaitResult,
  WindowInfo,
} from '../../shared/desktopTypes';
import { appCatalogue } from './appCatalogue';
import {
  electronBridgeClient,
  getRegisteredBridgeMeta,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import { desktopEmergencyStop, serializedInputQueue } from './inputQueue';
import {
  computeBenchmarkSummary,
  LaunchStageTimer,
  recordLaunchTelemetry,
} from './launchMetrics';
import {
  captureFastStartFrame,
  extractOcrElements,
  verifyAppLaunchWithVision,
} from './perceptionEngine';
import { classifyDesktopActionSafety } from './safetyGate';
import { orbStateController } from '../orbStateController';

const SEARCH_SHELL_PROCESSES = new Set([
  'searchhost',
  'searchapp',
  'startmenuexperiencehost',
  'shellexperiencehost',
  'searchui',
]);

const POPUP_HINT_PATTERNS = [
  /user account control/i,
  /smartscreen/i,
  /do you want to allow/i,
  /open file - security warning/i,
  /how do you want to open/i,
  /app can't run/i,
  /update available/i,
];

type TelemetryObserver = (record: LaunchTelemetryRecord) => void;
const telemetryObservers = new Set<TelemetryObserver>();

export function subscribeLaunchTelemetry(cb: TelemetryObserver): () => void {
  telemetryObservers.add(cb);
  return () => telemetryObservers.delete(cb);
}

function notifyTelemetryObservers(record: LaunchTelemetryRecord): void {
  for (const cb of telemetryObservers) {
    try {
      cb(record);
    } catch {
      // ignore observer errors
    }
  }
}

export function isWindowsNativeReady(): boolean {
  const meta = getRegisteredBridgeMeta();
  const isWin = process.platform === 'win32' || meta?.platform === 'win32';
  return isElectronBridgeConnected() && isWin;
}

export function getGuiToolRegistry(ai?: GoogleGenAI | null): GuiToolDescriptor[] {
  const winReady = isWindowsNativeReady();
  const notStopped = !desktopEmergencyStop.isStopped();
  const hasGemini = Boolean(ai || hasAnyAiProviderConfigured());
  const electronConn = isElectronBridgeConnected();

  const bridgeNote = !notStopped
    ? 'Halted by Emergency Stop'
    : winReady
      ? 'Ready on Windows Electron native bridge'
      : electronConn
        ? `Connected on ${getRegisteredBridgeMeta()?.platform || process.platform}; requires Windows host for Win32/UIA`
        : 'Waiting for Windows Electron desktop shell connection';

  return [
    {
      name: 'open_start_menu',
      description: 'Press the Windows Start key (LWin) via SendInput to open Windows Start/Search visually.',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      name: 'capture_screen',
      description: 'Capture one desktop screenshot frame (fast JPEG by default or full PNG/region).',
      ready: electronConn && notStopped,
      readinessReason: notStopped
        ? electronConn
          ? 'Ready via Electron desktopCapturer'
          : 'Requires connected Electron shell or browser screen share'
        : 'Halted by Emergency Stop',
      parametersSchema: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['full', 'window', 'region'] },
          format: { type: 'string', enum: ['jpeg', 'png'] },
        },
      },
    },
    {
      name: 'inspect_search_state',
      description: 'Inspect Windows Start Menu & Search readiness, focus state, query text, and result items via UIA (optional OCR fallback).',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          ocrFallbackBase64: { type: 'string' },
        },
      },
    },
    {
      name: 'inspect_focused_control',
      description: 'Read the currently focused Windows UI Automation control (controlType, name, processName, hasKeyboardFocus, bounds).',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      name: 'type_text',
      description: 'Type Unicode text into the currently focused control via SerializedInputQueue (optionally pressing Enter immediately in the same atomic input batch).',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          pressEnter: { type: 'boolean' },
          expectedWindowTitle: { type: 'string' },
        },
        required: ['text'],
      },
    },
    {
      name: 'press_key',
      description: 'Press a single keyboard virtual key (e.g., enter, escape, tab) via SerializedInputQueue.',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          key: { type: 'string' },
        },
        required: ['key'],
      },
    },
    {
      name: 'inspect_windows',
      description: 'Enumerate visible top-level Windows desktop windows with handle, title, processName, pid, and responding status.',
      ready: winReady,
      readinessReason: winReady ? 'Ready via Win32 EnumWindows' : bridgeNote,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      name: 'wait_for_window_event',
      description: 'Wait using Win32 SetWinEventHook (foreground change / window creation) until a target window appears or timeout expires.',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          targetTitles: { type: 'array', items: { type: 'string' } },
          excludeHandles: { type: 'array', items: { type: 'string' } },
          timeoutMs: { type: 'number' },
        },
      },
    },
    {
      name: 'inspect_foreground_window',
      description: 'Inspect the current Win32 foreground window immediately.',
      ready: winReady,
      readinessReason: winReady ? 'Ready via Win32 GetForegroundWindow' : bridgeNote,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      name: 'verify_application_window',
      description: 'Verify whether an application window actually opened/activated and is responsive, checking for unexpected dialogs or missing results.',
      ready: winReady,
      readinessReason: winReady ? 'Ready via Win32 + UIA metadata verification' : bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          target: { type: 'string' },
          processHints: { type: 'array', items: { type: 'string' } },
          windowTitleHints: { type: 'array', items: { type: 'string' } },
          excludeHandles: { type: 'array', items: { type: 'string' } },
        },
        required: ['target'],
      },
    },
    {
      name: 'lookup_app_catalogue',
      description: 'Query Smart Application Catalogue for verified Windows Search terms, aliases, process hints, and launch history.',
      ready: true,
      readinessReason: `Ready (${appCatalogue.count()} catalogued entries${hasGemini ? ' · AI planner active' : ''})`,
      parametersSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
      },
    },
    {
      name: 'cancel_gui_action',
      description: 'Clear queued pending GUI input actions safely without terminating the desktop session.',
      ready: true,
      readinessReason: 'Always ready',
      parametersSchema: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
        },
      },
    },
    {
      name: 'inspect_browser_context',
      description: 'Inspect open Microsoft Edge and Google Chrome windows, visible tabs, active tab title, and active address bar URL via UIA.',
      ready: winReady,
      readinessReason: winReady ? 'Ready via Warm Win32/UIA Worker' : bridgeNote,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      name: 'mouse_action',
      description: 'Perform DPI-aware mouse actions (move/hover, click, double_click, right_click, mouse_down, mouse_up, scroll, drag_drop) via SerializedInputQueue.',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['move', 'click', 'double_click', 'right_click', 'mouse_down', 'mouse_up', 'scroll', 'drag_drop'] },
          x: { type: 'number' },
          y: { type: 'number' },
          toX: { type: 'number' },
          toY: { type: 'number' },
          deltaX: { type: 'number' },
          deltaY: { type: 'number' },
          smooth: { type: 'boolean' },
        },
        required: ['action'],
      },
    },
    {
      name: 'scroll_page',
      description: 'Intelligent scrolling (small_down, small_up, large_down, large_up, page_down, page_up, home, end, horizontal_left, horizontal_right) optionally over container coordinates.',
      ready: winReady && notStopped,
      readinessReason: bridgeNote,
      parametersSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['small_down', 'small_up', 'large_down', 'large_up', 'page_down', 'page_up', 'home', 'end', 'horizontal_left', 'horizontal_right'] },
          x: { type: 'number' },
          y: { type: 'number' },
        },
        required: ['mode'],
      },
    },
    {
      name: 'emergency_stop',
      description: 'Immediately halt all GUI input, cancel queued actions, and release all modifier keys and mouse buttons.',
      ready: true,
      readinessReason: 'Always ready',
      parametersSchema: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
        },
      },
    },
  ];
}

export function matchWindowAgainstHints(
  win: WindowInfo | null | undefined,
  hints: { target: string; processHints?: string[]; windowTitleHints?: string[] },
): boolean {
  if (!win) return false;
  const proc = (win.processName || '').toLowerCase();
  const title = (win.title || '').toLowerCase();
  if (SEARCH_SHELL_PROCESSES.has(proc)) return false;

  const needles = new Set<string>([
    hints.target.trim().toLowerCase(),
    ...(hints.processHints || []).map((s) => s.trim().toLowerCase()),
    ...(hints.windowTitleHints || []).map((s) => s.trim().toLowerCase()),
  ]);

  for (const n of needles) {
    if (!n || n.length < 2) continue;
    if (proc.includes(n) || title.includes(n)) return true;
  }
  return false;
}

export function detectUnexpectedPopupWindow(
  win: WindowInfo | null | undefined,
  hints: { target: string; processHints?: string[]; windowTitleHints?: string[] },
): string | null {
  if (!win) return null;
  if (matchWindowAgainstHints(win, hints)) return null;
  const combined = `${win.title} ${win.processName}`;
  for (const pat of POPUP_HINT_PATTERNS) {
    if (pat.test(combined)) {
      return `Unexpected system/modal popup intercepted focus: "${win.title}" (${win.processName}).`;
    }
  }
  return null;
}

export async function inspectSearchStateWithOcrFallback(
  ocrFallbackBase64?: string,
): Promise<{ state: StartSearchState; ocrRan: boolean; ocrDurationMs: number }> {
  let state = await electronBridgeClient.inspectSearchState();
  let ocrRan = false;
  let ocrDurationMs = 0;

  if (state && state.startVisible && state.searchReady) {
    return { state, ocrRan, ocrDurationMs };
  }

  if (ocrFallbackBase64) {
    const t0 = performance.now();
    try {
      const ocr = await extractOcrElements(ocrFallbackBase64, 3500);
      ocrRan = true;
      ocrDurationMs = Math.round(performance.now() - t0);
      const lower = (ocr.text || '').toLowerCase();
      const searchHint =
        lower.includes('type here to search') ||
        lower.includes('search for apps') ||
        lower.includes('all apps') ||
        lower.includes('pinned');
      const noResults =
        lower.includes('no results found') || lower.includes("couldn't find");

      if (!state) {
        state = {
          startVisible: searchHint,
          searchReady: searchHint,
          focusedInSearch: searchHint,
          results: [],
          noResultsDetected: noResults,
          detectionSource: searchHint ? 'ocr' : 'none',
          durationMs: ocrDurationMs,
        };
      } else if (!state.startVisible && searchHint) {
        state = {
          ...state,
          startVisible: true,
          searchReady: true,
          noResultsDetected: state.noResultsDetected || noResults,
          detectionSource: 'ocr',
          durationMs: state.durationMs + ocrDurationMs,
        };
      }
    } catch {
      ocrDurationMs = Math.round(performance.now() - t0);
    }
  }

  return {
    state: state || {
      startVisible: false,
      searchReady: false,
      focusedInSearch: false,
      results: [],
      noResultsDetected: false,
      detectionSource: 'none',
      durationMs: ocrDurationMs,
    },
    ocrRan,
    ocrDurationMs,
  };
}

export async function executeGuiTool(
  ai: GoogleGenAI | null,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  if (toolName === 'lookup_app_catalogue') {
    const query = typeof args.query === 'string' ? args.query : '';
    return query ? appCatalogue.lookup(query) : { entries: appCatalogue.list() };
  }

  if (toolName === 'cancel_gui_action') {
    const reason = typeof args.reason === 'string' && args.reason.trim()
      ? args.reason.trim()
      : 'Cancelled pending GUI input action';
    serializedInputQueue.clearPending(reason);
    return { ok: true, cleared: true, reason };
  }

  if (toolName === 'emergency_stop') {
    const reason = typeof args.reason === 'string' && args.reason.trim()
      ? args.reason.trim()
      : 'Emergency Stop invoked from GUI tool registry';
    desktopEmergencyStop.trigger(reason);
    if (isElectronBridgeConnected()) {
      await electronBridgeClient.emergencyStop(reason).catch(() => undefined);
    }
    return { ok: true, emergencyStopped: true, reason };
  }

  if (desktopEmergencyStop.isStopped()) {
    const reason = desktopEmergencyStop.getReason();
    throw new Error(
      reason
        ? `Emergency Stop is latched: ${reason}`
        : 'Emergency Stop is latched. Reset before executing GUI tools.',
    );
  }

  if (!isWindowsNativeReady() && toolName !== 'capture_screen') {
    throw new Error(
      `GUI tool "${toolName}" requires a connected Windows Electron desktop shell.`,
    );
  }

  const guiToolOpId = `guitool_${toolName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const isMutatingGuiTool =
    toolName === 'open_start_menu' ||
    toolName === 'type_text' ||
    toolName === 'press_key';

  if (isMutatingGuiTool) {
    orbStateController.handleEvent({
      type: 'desktop:action-started',
      operationId: guiToolOpId,
      label: `GUI ${toolName.replace(/_/g, ' ')}`,
    });
  }

  try {
    let toolResult: unknown;
    switch (toolName) {
      case 'open_start_menu':
        toolResult = await serializedInputQueue.enqueue('GUI open_start_menu', () =>
          electronBridgeClient.keyboardAction({ action: 'open_start_menu' }),
        );
        break;

      case 'capture_screen':
        toolResult = await captureFastStartFrame({
          scope: args.scope === 'window' || args.scope === 'region' ? args.scope : 'full',
          format: args.format === 'png' ? 'png' : 'jpeg',
        });
        break;

      case 'inspect_search_state':
        toolResult = await inspectSearchStateWithOcrFallback(
          typeof args.ocrFallbackBase64 === 'string' ? args.ocrFallbackBase64 : undefined,
        );
        break;

      case 'inspect_focused_control':
        toolResult = await electronBridgeClient.inspectFocusedControl();
        break;

      case 'type_text': {
        const text = String(args.text || '');
        if (!text) throw new Error('type_text requires non-empty text.');
        const safety = classifyDesktopActionSafety({
          actionType: 'keyboard_type_text',
          text,
          windowTitle: typeof args.expectedWindowTitle === 'string' ? args.expectedWindowTitle : undefined,
        });
        if (safety.requiresApproval) {
          throw new Error(`Approval required (${safety.category}): ${safety.reason}`);
        }
        const action = args.pressEnter ? 'type_and_enter' : 'type_text';
        toolResult = await serializedInputQueue.enqueue(`GUI ${action}`, () =>
          electronBridgeClient.keyboardAction({ action, text }),
        );
        break;
      }

      case 'press_key': {
        const key = String(args.key || 'enter').trim();
        toolResult = await serializedInputQueue.enqueue(`GUI press_key ${key}`, () =>
          electronBridgeClient.keyboardAction({ action: 'press_key', key }),
        );
        break;
      }

      case 'inspect_windows':
        toolResult = await electronBridgeClient.listWindows();
        break;

      case 'wait_for_window_event':
        toolResult = await electronBridgeClient.waitForWindowEvent({
          target: typeof args.target === 'string' ? args.target : undefined,
          targetTitles: Array.isArray(args.targetTitles)
            ? args.targetTitles.map(String)
            : undefined,
          excludeHandles: Array.isArray(args.excludeHandles)
            ? args.excludeHandles.map(String)
            : undefined,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : 1500,
        });
        break;

      case 'inspect_foreground_window':
        toolResult = await electronBridgeClient.inspectForegroundWindow();
        break;

      case 'verify_application_window': {
        const target = String(args.target || '').trim();
        if (!target) throw new Error('verify_application_window requires target.');
        const processHints = Array.isArray(args.processHints) ? args.processHints.map(String) : [];
        const windowTitleHints = Array.isArray(args.windowTitleHints)
          ? args.windowTitleHints.map(String)
          : [];
        const excludeSet = new Set<string>(
          Array.isArray(args.excludeHandles) ? args.excludeHandles.map(String) : [],
        );
        const [fg, all] = await Promise.all([
          electronBridgeClient.inspectForegroundWindow(),
          electronBridgeClient.listWindows(),
        ]);
        const hints = { target, processHints, windowTitleHints };
        const fgMatch = matchWindowAgainstHints(fg, hints) ? fg : null;
        const newMatch = all.find(
          (w) => !excludeSet.has(w.handle) && matchWindowAgainstHints(w, hints),
        );
        const anyMatch = all.find((w) => matchWindowAgainstHints(w, hints));
        const matched = fgMatch || newMatch || anyMatch || null;
        const popupWarning = detectUnexpectedPopupWindow(fg, hints);
        toolResult = {
          verified: Boolean(matched && matched.isResponding !== false),
          matchedWindow: matched,
          foregroundWindow: fg,
          popupWarning,
        };
        break;
      }

      case 'inspect_browser_context':
        toolResult = await electronBridgeClient.inspectBrowserContext();
        break;

      case 'mouse_action': {
        const action = String(args.action || 'click') as MouseActionParams['action'];
        const safety = classifyDesktopActionSafety({
          actionType: `mouse_${action}`,
          targetLabel: typeof args.targetLabel === 'string' ? args.targetLabel : undefined,
          windowTitle: typeof args.expectedWindowTitle === 'string' ? args.expectedWindowTitle : undefined,
        });
        if (safety.requiresApproval) {
          throw new Error(`Approval required (${safety.category}): ${safety.reason}`);
        }
        toolResult = await serializedInputQueue.enqueue(`GUI mouse_${action}`, () =>
          electronBridgeClient.mouseAction({
            action,
            x: typeof args.x === 'number' ? args.x : undefined,
            y: typeof args.y === 'number' ? args.y : undefined,
            toX: typeof args.toX === 'number' ? args.toX : undefined,
            toY: typeof args.toY === 'number' ? args.toY : undefined,
            deltaX: typeof args.deltaX === 'number' ? args.deltaX : undefined,
            deltaY: typeof args.deltaY === 'number' ? args.deltaY : undefined,
            smooth: typeof args.smooth === 'boolean' ? args.smooth : undefined,
          }),
        );
        break;
      }

      case 'scroll_page': {
        const mode = String(args.mode || 'large_down') as ScrollMode;
        const x = typeof args.x === 'number' ? args.x : undefined;
        const y = typeof args.y === 'number' ? args.y : undefined;
        if (mode === 'page_down' || mode === 'page_up' || mode === 'home' || mode === 'end') {
          const keyMap: Record<string, string> = {
            page_down: 'pagedown',
            page_up: 'pageup',
            home: 'home',
            end: 'end',
          };
          toolResult = await serializedInputQueue.enqueue(`GUI scroll ${mode}`, () =>
            electronBridgeClient.keyboardAction({ action: 'press_key', key: keyMap[mode] }),
          );
        } else {
          const deltaY =
            mode === 'small_down' ? -3 : mode === 'small_up' ? 3 : mode === 'large_down' ? -8 : mode === 'large_up' ? 8 : 0;
          const deltaX = mode === 'horizontal_right' ? 5 : mode === 'horizontal_left' ? -5 : 0;
          toolResult = await serializedInputQueue.enqueue(`GUI scroll ${mode}`, () =>
            electronBridgeClient.mouseAction({ action: 'scroll', x, y, deltaX, deltaY }),
          );
        }
        break;
      }

      default:
        throw new Error(`Unknown GUI tool "${toolName}". Check /api/desktop/tools for schemas.`);
    }

    if (isMutatingGuiTool) {
      orbStateController.handleEvent({
        type: 'desktop:action-completed',
        operationId: guiToolOpId,
      });
    }
    return toolResult;
  } catch (err) {
    if (isMutatingGuiTool) {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: guiToolOpId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  }
}

interface AiLaunchDecision {
  strategy: 'launch_via_windows_search' | 'activate_existing' | 'clarify_ambiguous' | 'abort_uninstalled';
  searchTerm: string;
  processHints: string[];
  windowTitleHints: string[];
  selectedTools: string[];
  reasoning: string;
  aiPlanningCalls: number;
}

async function planLaunchWithAi(
  ai: GoogleGenAI | null,
  requestedApp: string,
  openWindows: WindowInfo[],
  options: { forceFreshLaunch?: boolean; skipAiPlanner?: boolean },
): Promise<AiLaunchDecision> {
  const lookup = appCatalogue.lookup(requestedApp);
  const catalogueEntry = lookup.exactMatch;
  const searchTerm = lookup.resolvedSearchTerm || requestedApp.trim();
  const processHints = catalogueEntry?.processHints || [searchTerm.toLowerCase()];
  const windowTitleHints = catalogueEntry?.windowTitleHints || [searchTerm.toLowerCase()];

  if (lookup.ambiguous && lookup.candidates.length > 1) {
    return {
      strategy: 'clarify_ambiguous',
      searchTerm,
      processHints,
      windowTitleHints,
      selectedTools: ['lookup_app_catalogue'],
      reasoning: `Ambiguous app request "${requestedApp}" matched multiple catalogued entries: ${lookup.candidates.map((c) => c.displayName).join(', ')}`,
      aiPlanningCalls: 0,
    };
  }

  const existingWin = !options.forceFreshLaunch
    ? openWindows.find((w) =>
        matchWindowAgainstHints(w, { target: searchTerm, processHints, windowTitleHints }),
      )
    : undefined;

  const defaultSelectedTools = [
    'open_start_menu',
    'capture_screen',
    'inspect_search_state',
    'type_text',
    'press_key',
    'wait_for_window_event',
    'verify_application_window',
  ];

  if ((!ai && !hasAnyAiProviderConfigured()) || options.skipAiPlanner) {
    if (existingWin) {
      return {
        strategy: 'activate_existing',
        searchTerm,
        processHints,
        windowTitleHints,
        selectedTools: ['inspect_windows', 'verify_application_window'],
        reasoning: `Matched existing open window "${existingWin.title}" (${existingWin.processName}).`,
        aiPlanningCalls: 0,
      };
    }
    return {
      strategy: 'launch_via_windows_search',
      searchTerm,
      processHints,
      windowTitleHints,
      selectedTools: defaultSelectedTools,
      reasoning: 'Selected standard Windows Start/Search GUI sequence from live tool registry.',
      aiPlanningCalls: 0,
    };
  }

  const toolsSummary = getGuiToolRegistry(ai)
    .filter((t) => t.ready)
    .map((t) => `${t.name}: ${t.description}`)
    .join('\n');

  const openWinSummary = openWindows
    .slice(0, 12)
    .map((w) => `"${w.title}" (${w.processName})`)
    .join(', ') || 'None';

  const schema = {
    type: Type.OBJECT,
    properties: {
      strategy: {
        type: Type.STRING,
        enum: [
          'launch_via_windows_search',
          'activate_existing',
          'clarify_ambiguous',
          'abort_uninstalled',
        ],
      },
      searchTerm: { type: Type.STRING },
      selectedTools: { type: Type.ARRAY, items: { type: Type.STRING } },
      reasoning: { type: Type.STRING },
    },
    required: ['strategy', 'searchTerm', 'selectedTools', 'reasoning'],
  };

  const prompt = [
    'You are the JARVIS-SOUL Windows GUI Launch Planner.',
    `User requested app: "${requestedApp}"`,
    catalogueEntry
      ? `Smart Catalogue match: displayName="${catalogueEntry.displayName}", verifiedSearchName="${catalogueEntry.searchName}", installed=${String(catalogueEntry.installed)}, processHints=[${catalogueEntry.processHints.join(', ')}]`
      : `Smart Catalogue: no exact match; raw term "${searchTerm}"`,
    `Force fresh Start Search launch: ${Boolean(options.forceFreshLaunch)}`,
    `Open desktop windows: ${openWinSummary}`,
    `Available ready GUI tools:\n${toolsSummary}`,
    'Rules:',
    '- Normal launches MUST use visible Windows Start Search tools (never Start-Process or hidden exec).',
    '- If an existing matching window is open and forceFreshLaunch is false, choose "activate_existing".',
    '- Otherwise choose "launch_via_windows_search" and list the ordered GUI tools from the ready tools.',
  ].join('\n');

  try {
    const response = await generateUnifiedContent(ai, {
      model: 'gemini-3.1-flash-lite',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
      timeoutMs: 12000,
    });
    const parsed = safeParseAiJson<Partial<AiLaunchDecision>>(response.text, {});
    const strategy =
      parsed.strategy === 'activate_existing' && existingWin && !options.forceFreshLaunch
        ? 'activate_existing'
        : parsed.strategy === 'clarify_ambiguous'
          ? 'clarify_ambiguous'
          : 'launch_via_windows_search';
    return {
      strategy,
      searchTerm: (parsed.searchTerm || searchTerm).trim(),
      processHints,
      windowTitleHints,
      selectedTools:
        Array.isArray(parsed.selectedTools) && parsed.selectedTools.length > 0
          ? parsed.selectedTools
          : defaultSelectedTools,
      reasoning: parsed.reasoning || 'AI selected GUI Windows Search launch sequence.',
      aiPlanningCalls: 1,
    };
  } catch {
    // fallback below
  }

  return {
    strategy: existingWin ? 'activate_existing' : 'launch_via_windows_search',
    searchTerm,
    processHints,
    windowTitleHints,
    selectedTools: defaultSelectedTools,
    reasoning: 'Fallback to deterministic GUI Windows Search plan after AI planner timeout.',
    aiPlanningCalls: 1,
  };
}

export async function runAiGuiAppLaunch(
  ai: GoogleGenAI | null,
  requestedApp: string,
  options: {
    forceFreshLaunch?: boolean;
    skipAiPlanner?: boolean;
    verifyWithVision?: boolean;
    startupTimeoutMs?: number;
  } = {},
): Promise<LaunchTelemetryRecord> {
  const timer = new LaunchStageTimer();
  const lookup = appCatalogue.lookup(requestedApp);
  const catalogueId = lookup.exactMatch?.id;
  const recoveryNotes: string[] = [];

  let screenshotCount = 0;
  let ocrCallCount = 0;
  let visionCallCount = 0;
  let aiPlanningCallCount = 0;
  let usedWindowsSearch = false;
  let resolvedSearchTerm = lookup.resolvedSearchTerm || requestedApp.trim();
  let visionVerification: VisionLaunchVerification | null = null;
  const shouldVerifyWithVision =
    options.verifyWithVision !== undefined
      ? options.verifyWithVision
      : Boolean(!options.skipAiPlanner && (ai || hasAnyAiProviderConfigured()));

  const launchOpId = `launch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: launchOpId,
    label: `Launching ${requestedApp || 'Application'}`,
    detail: 'Selecting visible Windows GUI tools',
  });

  const finishAndPublish = (
    partial: Omit<
      LaunchTelemetryRecord,
      | 'id'
      | 'requestedApp'
      | 'resolvedSearchTerm'
      | 'appCatalogueId'
      | 'screenshotCount'
      | 'ocrCallCount'
      | 'visionCallCount'
      | 'aiPlanningCallCount'
      | 'usedWindowsSearch'
      | 'timings'
      | 'timestamp'
    >,
  ): LaunchTelemetryRecord => {
    const timings = timer.finish();
    const record: LaunchTelemetryRecord = {
      id: launchOpId,
      requestedApp,
      resolvedSearchTerm,
      appCatalogueId: catalogueId,
      screenshotCount,
      ocrCallCount,
      visionCallCount,
      aiPlanningCallCount,
      usedWindowsSearch,
      timings,
      visionVerification,
      recoveryNotes: recoveryNotes.length > 0 ? recoveryNotes : undefined,
      timestamp: new Date().toISOString(),
      ...partial,
    };
    if (record.status === 'succeeded' || record.status === 'focused_existing') {
      orbStateController.handleEvent({
        type: 'desktop:action-completed',
        operationId: launchOpId,
        detail: record.evidence,
      });
    } else if (record.status === 'aborted') {
      orbStateController.handleEvent({
        type: 'desktop:action-cancelled',
        operationId: launchOpId,
        reason: record.error || record.evidence,
      });
    } else {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: launchOpId,
        error: record.error || record.evidence || `Failed to launch ${requestedApp}`,
      });
    }
    recordLaunchTelemetry(record);
    notifyTelemetryObservers(record);
    return record;
  };

  if (!requestedApp || !requestedApp.trim()) {
    return finishAndPublish({
      status: 'failed',
      matchedWindow: null,
      evidence: 'No application name was provided.',
      error: 'Application name is required.',
    });
  }

  if (desktopEmergencyStop.isStopped()) {
    return finishAndPublish({
      status: 'aborted',
      matchedWindow: null,
      evidence: 'Aborted before launch because Emergency Stop is active.',
      error: desktopEmergencyStop.getReason() || 'Emergency Stop is latched.',
    });
  }

  // Tool selection & open window check
  let openWindows: WindowInfo[] = [];
  await timer.measure('toolSelectionMs', async () => {
    getGuiToolRegistry(ai);
    if (isWindowsNativeReady()) {
      openWindows = await electronBridgeClient.listWindows().catch(() => []);
    }
  });

  const decision = await timer.measure('aiDecisionMs', () =>
    planLaunchWithAi(ai, requestedApp, openWindows, {
      forceFreshLaunch: options.forceFreshLaunch,
      skipAiPlanner: options.skipAiPlanner,
    }),
  );
  aiPlanningCallCount = decision.aiPlanningCalls;
  resolvedSearchTerm = decision.searchTerm;

  if (decision.strategy === 'clarify_ambiguous') {
    const names = lookup.candidates.map((c) => c.displayName).join(', ');
    appCatalogue.recordLaunchOutcome({
      requestedApp,
      resolvedSearchTerm,
      catalogueId,
      succeeded: false,
      observedResult: `Ambiguous request matched: ${names}`,
    });
    return finishAndPublish({
      status: 'failed',
      matchedWindow: null,
      evidence: decision.reasoning,
      error: `Ambiguous application "${requestedApp}". Clarify between: ${names}.`,
    });
  }

  if (!isWindowsNativeReady()) {
    const errMsg = isElectronBridgeConnected()
      ? `Electron shell is connected on ${getRegisteredBridgeMeta()?.platform || process.platform}, not Windows. Visible Windows Start/Search GUI launching requires a Windows host.`
      : 'Windows Electron desktop shell is not connected. Launch JARVIS-SOUL via Electron on Windows (`npm run electron`) to perform real GUI Start/Search launching. Hidden background launching is strictly disabled.';
    return finishAndPublish({
      status: 'failed',
      matchedWindow: null,
      evidence: 'Strict GUI-only enforcement: refused hidden fallback when Windows UI bridge is offline.',
      error: errMsg,
    });
  }

  // Activate already-open window when appropriate
  if (decision.strategy === 'activate_existing' && !options.forceFreshLaunch) {
    const existingWin = openWindows.find((w) =>
      matchWindowAgainstHints(w, {
        target: resolvedSearchTerm,
        processHints: decision.processHints,
        windowTitleHints: decision.windowTitleHints,
      }),
    );
    if (existingWin) {
      let focusedWin: WindowInfo | null = null;
      await timer.measure('windowVerificationMs', async () => {
        await serializedInputQueue.enqueue(`Focus existing ${existingWin.title}`, () =>
          electronBridgeClient.appControl({
            action: 'focus_window',
            handle: existingWin.handle,
            target: existingWin.title,
          }),
        );
        await new Promise((r) => setTimeout(r, 60));
        focusedWin = await electronBridgeClient.inspectForegroundWindow();
      });
      const verified =
        focusedWin &&
        matchWindowAgainstHints(focusedWin, {
          target: resolvedSearchTerm,
          processHints: decision.processHints,
          windowTitleHints: decision.windowTitleHints,
        });
      const targetWin = verified ? focusedWin! : existingWin;
      appCatalogue.recordLaunchOutcome({
        requestedApp,
        resolvedSearchTerm,
        catalogueId,
        succeeded: true,
        durationMs: timer.finish().totalLaunchMs,
        observedResult: `Focused already-open window "${targetWin.title}"`,
        installed: true,
        matchedProcessName: targetWin.processName,
        matchedTitle: targetWin.title,
      });
      return finishAndPublish({
        status: 'focused_existing',
        matchedWindow: {
          title: targetWin.title,
          processName: targetWin.processName,
          pid: targetWin.pid,
          handle: targetWin.handle,
        },
        evidence: `Activated existing open window "${targetWin.title}" (${targetWin.processName}, PID ${targetWin.pid}).`,
      });
    }
  }

  // 1. Open Windows Start / Search using LWin keyboard action
  const excludeHandles = openWindows.map((w) => w.handle);
  usedWindowsSearch = true;
  orbStateController.handleEvent({
    type: 'desktop:action-progress',
    operationId: launchOpId,
    label: `Opening ${resolvedSearchTerm}`,
    detail: 'Opening Windows Start / Search',
  });

  await timer.measure('startOpenMs', async () => {
    await serializedInputQueue.enqueue('GUI open_start_menu (LWin)', () =>
      electronBridgeClient.keyboardAction({ action: 'open_start_menu' }),
    );
    // Minimal settling delay for Start Menu surface creation (no mouse movement)
    await new Promise((r) => setTimeout(r, 95));
  });

  // 2. Capture ONE initial screenshot right after opening Start
  let initialFrameBase64 = '';
  await timer.measure('screenshotCaptureMs', async () => {
    const cap = await captureFastStartFrame({ scope: 'full', format: 'jpeg' });
    screenshotCount += 1;
    initialFrameBase64 = cap.base64;
  });

  // 3. Confirm Start is open & Search is ready via UIA first (OCR only as fallback; 0 Vision calls)
  let searchState: StartSearchState = {
    startVisible: false,
    searchReady: false,
    focusedInSearch: false,
    results: [],
    noResultsDetected: false,
    detectionSource: 'none',
    durationMs: 0,
  };

  await timer.measure('searchReadinessMs', async () => {
    // Poll quickly via UIA up to ~320ms before committing to OCR fallback
    for (let i = 0; i < 4; i++) {
      const st = await electronBridgeClient.inspectSearchState();
      if (st && st.startVisible && st.searchReady) {
        searchState = st;
        break;
      }
      if (st) searchState = st;
      await new Promise((r) => setTimeout(r, 70));
    }

    if (!searchState.startVisible || !searchState.searchReady) {
      // Recovery attempt 1: if Start wasn't visible yet, re-press LWin once; if Start was visible without edit focus, click Search edit box
      if (!searchState.startVisible) {
        const ocrRes = await inspectSearchStateWithOcrFallback(initialFrameBase64);
        if (ocrRes.ocrRan) {
          ocrCallCount += 1;
          timer.addStageMs('ocrMs', ocrRes.ocrDurationMs);
        }
        searchState = ocrRes.state;
      }

      if (!searchState.startVisible) {
        recoveryNotes.push('Start Menu not visible after first LWin; retried LWin once.');
        await serializedInputQueue.enqueue('GUI retry open_start_menu', () =>
          electronBridgeClient.keyboardAction({ action: 'open_start_menu' }),
        );
        await new Promise((r) => setTimeout(r, 150));
        const retried = await electronBridgeClient.inspectSearchState();
        if (retried) searchState = retried;
      }

      if (searchState.startVisible && !searchState.focusedInSearch && searchState.searchInputBounds) {
        const focused: FocusedControlInfo | null = await electronBridgeClient
          .inspectFocusedControl()
          .catch(() => null);
        recoveryNotes.push(
          `Search open but focus was on "${focused?.controlType || 'unknown'}"; clicked Search input box.`,
        );
        const cx = Math.round(searchState.searchInputBounds.x + searchState.searchInputBounds.width / 2);
        const cy = Math.round(searchState.searchInputBounds.y + searchState.searchInputBounds.height / 2);
        await serializedInputQueue.enqueue('GUI focus search input', () =>
          electronBridgeClient.mouseAction({ action: 'click', x: cx, y: cy }),
        );
        await new Promise((r) => setTimeout(r, 60));
        const afterClick = await electronBridgeClient.inspectSearchState();
        if (afterClick) searchState = afterClick;
      }
    }
  });

  if (!searchState.startVisible || !searchState.searchReady) {
    // Cleanly close Start if partially open and fail honestly — NO hidden fallback!
    await serializedInputQueue
      .enqueue('GUI close failed Start', () =>
        electronBridgeClient.keyboardAction({ action: 'press_key', key: 'escape' }),
      )
      .catch(() => undefined);

    const errMsg = !searchState.startVisible
      ? 'Start Menu did not open or could not be confirmed visible on screen.'
      : 'Start Menu opened, but Windows Search input could not acquire keyboard focus.';
    appCatalogue.recordLaunchOutcome({
      requestedApp,
      resolvedSearchTerm,
      catalogueId,
      succeeded: false,
      observedResult: errMsg,
    });
    return finishAndPublish({
      status: 'failed',
      matchedWindow: null,
      evidence: `Search readiness check failed (source=${searchState.detectionSource}, startVisible=${searchState.startVisible}, searchReady=${searchState.searchReady}).`,
      error: errMsg,
    });
  }

  // 4. Search confirmed ready -> coordinated type_text + Enter in single atomic SendInput (0 screenshots between typing & Enter!)
  orbStateController.handleEvent({
    type: 'desktop:action-progress',
    operationId: launchOpId,
    label: `Launching ${resolvedSearchTerm}`,
    detail: `Typing "${resolvedSearchTerm}" + Enter in Windows Search`,
  });
  await timer.measure('keyboardExecutionMs', async () => {
    await serializedInputQueue.enqueue(`GUI Search type_and_enter "${resolvedSearchTerm}"`, () =>
      electronBridgeClient.keyboardAction({
        action: 'type_and_enter',
        text: resolvedSearchTerm,
      }),
    );
  });

  // 5. Event-driven window verification via SetWinEventHook + Win32/UIA metadata
  orbStateController.handleEvent({
    type: 'desktop:action-progress',
    operationId: launchOpId,
    detail: `Verifying "${resolvedSearchTerm}" window`,
  });
  const timeoutMs = Math.max(600, Math.min(8000, options.startupTimeoutMs ?? 1700));
  const waitResult: WindowEventWaitResult | null = await timer.measure('appStartupMs', () =>
    electronBridgeClient.waitForWindowEvent({
      target: resolvedSearchTerm,
      targetTitles: [...decision.processHints, ...decision.windowTitleHints],
      excludeHandles,
      timeoutMs,
    }),
  );

  let verifiedResult: {
    verified: boolean;
    matchedWindow: WindowInfo | null;
    foregroundWindow: WindowInfo | null;
    popupWarning: string | null;
  } = {
    verified: false,
    matchedWindow: null,
    foregroundWindow: null,
    popupWarning: null,
  };

  await timer.measure('windowVerificationMs', async () => {
    const targetHints = {
      target: resolvedSearchTerm,
      processHints: decision.processHints,
      windowTitleHints: decision.windowTitleHints,
    };
    const all = await electronBridgeClient.listWindows().catch(() => []);
    const fg = await electronBridgeClient.inspectForegroundWindow().catch(() => null);
    const matched =
      (waitResult?.matched && waitResult.window ? waitResult.window : null) ||
      (matchWindowAgainstHints(fg, targetHints) ? fg : null) ||
      all.find((w) => !excludeHandles.includes(w.handle) && matchWindowAgainstHints(w, targetHints)) ||
      null;
    const popupWarning = detectUnexpectedPopupWindow(fg, targetHints);
    verifiedResult = {
      verified: Boolean(matched && matched.isResponding !== false),
      matchedWindow: matched,
      foregroundWindow: fg,
      popupWarning,
    };
  });

  if (verifiedResult.verified && verifiedResult.matchedWindow) {
    const win = verifiedResult.matchedWindow;

    if (shouldVerifyWithVision) {
      orbStateController.handleEvent({
        type: 'desktop:action-progress',
        operationId: launchOpId,
        detail: `Capturing post-launch verification screenshot for ${win.title}`,
      });
      visionVerification = await timer.measure('visionVerificationMs', async () => {
        const postCap = await captureFastStartFrame({ scope: 'full', format: 'jpeg' });
        screenshotCount += 1;
        let vis = await verifyAppLaunchWithVision(ai, {
          imageBase64: postCap.base64,
          mimeType: postCap.mimeType,
          requestedApp,
          resolvedSearchTerm,
          windowTitle: win.title,
          processName: win.processName,
        });
        visionCallCount += 1;
        if (vis.status === 'loading') {
          recoveryNotes.push(`Initial Vision screenshot showed ${resolvedSearchTerm} still loading; re-checked after 650ms.`);
          await new Promise((r) => setTimeout(r, 650));
          const retryCap = await captureFastStartFrame({ scope: 'full', format: 'jpeg' });
          screenshotCount += 1;
          vis = await verifyAppLaunchWithVision(ai, {
            imageBase64: retryCap.base64,
            mimeType: retryCap.mimeType,
            requestedApp,
            resolvedSearchTerm,
            windowTitle: win.title,
            processName: win.processName,
          });
          visionCallCount += 1;
        }
        return vis;
      });
    }

    if (
      visionVerification &&
      (visionVerification.status === 'wrong_app' ||
        visionVerification.status === 'error_dialog' ||
        visionVerification.status === 'failed')
    ) {
      appCatalogue.recordLaunchOutcome({
        requestedApp,
        resolvedSearchTerm,
        catalogueId,
        succeeded: false,
        observedResult: `Post-launch Vision rejected window (${visionVerification.status}): ${visionVerification.reason}`,
      });
      return finishAndPublish({
        status: 'failed',
        matchedWindow: {
          title: win.title,
          processName: win.processName,
          pid: win.pid,
          handle: win.handle,
        },
        evidence: `OS saw "${win.title}" (${win.processName}), but AI Vision reported ${visionVerification.status}: ${visionVerification.reason}`,
        error: visionVerification.reason,
      });
    }

    const totalMs = timer.finish().totalLaunchMs;
    const visionNote = visionVerification
      ? ` Vision confirmed: ${visionVerification.status} ("${visionVerification.reason}").`
      : '';
    appCatalogue.recordLaunchOutcome({
      requestedApp,
      resolvedSearchTerm,
      catalogueId,
      succeeded: true,
      durationMs: totalMs,
      observedResult: `Verified "${win.title}" (${win.processName}) via ${waitResult?.eventType || 'uia_window_check'}${visionNote}`,
      installed: true,
      matchedProcessName: win.processName,
      matchedTitle: win.title,
    });
    return finishAndPublish({
      status: 'succeeded',
      matchedWindow: {
        title: win.title,
        processName: win.processName,
        pid: win.pid,
        handle: win.handle,
      },
      evidence: `Opened Start (${searchState.detectionSource}), typed "${resolvedSearchTerm}" + Enter with 0 intermediate screenshots, verified "${win.title}" (${win.processName}, PID ${win.pid}).${visionNote}`,
    });
  }

  // Launch did not verify cleanly -> diagnose honestly (screenshot only when uncertain)
  let failureReason = verifiedResult.popupWarning || waitResult?.reason || 'Target window did not appear.';
  let installedHint: boolean | undefined;

  try {
    const postSearch = await electronBridgeClient.inspectSearchState();
    if (postSearch?.startVisible) {
      if (postSearch.noResultsDetected) {
        installedHint = false;
        failureReason = `Application "${requestedApp}" was not found in Windows Search ("No results found").`;
      } else if (postSearch.results.length > 1) {
        const names = postSearch.results.slice(0, 4).map((r) => r.name).join(', ');
        failureReason = `Search results remained open or ambiguous (${names}) without launching a verified window.`;
      }
      // Capture 1 diagnostic screenshot only on failure/uncertainty
      await timer.measure('screenshotCaptureMs', async () => {
        const diag = await captureFastStartFrame({ scope: 'full', format: 'jpeg' });
        screenshotCount += 1;
        const ocrDiag = await extractOcrElements(diag.base64, 3000).catch(() => null);
        if (ocrDiag) {
          ocrCallCount += 1;
          if (/no results found|couldn't find/i.test(ocrDiag.text)) {
            installedHint = false;
            failureReason = `Application "${requestedApp}" returned no results in Windows Search.`;
          }
        }
      });
      await serializedInputQueue
        .enqueue('GUI close Search after failure', () =>
          electronBridgeClient.keyboardAction({ action: 'press_key', key: 'escape' }),
        )
        .catch(() => undefined);
    }
  } catch {
    // Keep existing diagnostic reason
  }

  appCatalogue.recordLaunchOutcome({
    requestedApp,
    resolvedSearchTerm,
    catalogueId,
    succeeded: false,
    installed: installedHint,
    observedResult: failureReason,
  });

  return finishAndPublish({
    status: 'failed',
    matchedWindow: null,
    evidence: `Windows Search attempted for "${resolvedSearchTerm}"; foreground=${verifiedResult.foregroundWindow?.title || 'None'}.`,
    error: failureReason,
  });
}

export async function runGuiAcceptanceBenchmarkSuite(
  ai: GoogleGenAI | null,
  options: {
    apps?: string[];
    repetitions?: number;
    skipAiPlanner?: boolean;
  } = {},
): Promise<{
  windowsBridgeConnected: boolean;
  honestNote: string;
  summaries: AppBenchmarkSummary[];
  ranAt: string;
}> {
  const apps = options.apps && options.apps.length > 0
    ? options.apps
    : ['Notepad', 'Calculator', 'File Explorer', 'Google Chrome', 'Settings'];
  const repetitions = Math.max(1, Math.min(10, Number(options.repetitions || 5)));

  if (!isWindowsNativeReady()) {
    const emptySummaries: AppBenchmarkSummary[] = apps.map((appName) => {
      const lookup = appCatalogue.lookup(appName);
      return computeBenchmarkSummary(appName, lookup.resolvedSearchTerm || appName, []);
    });
    return {
      windowsBridgeConnected: false,
      honestNote:
        'Live Windows GUI benchmarks require the Windows Electron desktop shell (`npm run electron`). Zero simulated or fake timings were recorded.',
      summaries: emptySummaries,
      ranAt: new Date().toISOString(),
    };
  }

  const summaries: AppBenchmarkSummary[] = [];
  for (const appName of apps) {
    const runs: LaunchTelemetryRecord[] = [];
    const lookup = appCatalogue.lookup(appName);
    const searchTerm = lookup.resolvedSearchTerm || appName;

    for (let i = 0; i < repetitions; i++) {
      if (desktopEmergencyStop.isStopped()) break;
      const rec = await runAiGuiAppLaunch(ai, appName, {
        forceFreshLaunch: true,
        skipAiPlanner: options.skipAiPlanner ?? true,
        verifyWithVision: false,
        startupTimeoutMs: 2200,
      });
      runs.push(rec);
      // Close newly opened test window between iterations cleanly if launched
      if (rec.status === 'succeeded' && rec.matchedWindow?.handle) {
        await electronBridgeClient
          .appControl({ action: 'close_window', handle: rec.matchedWindow.handle })
          .catch(() => undefined);
        await new Promise((r) => setTimeout(r, 140));
      }
    }

    summaries.push(computeBenchmarkSummary(appName, searchTerm, runs));
  }

  return {
    windowsBridgeConnected: true,
    honestNote: `Completed ${repetitions}-run GUI Windows Search benchmark across ${summaries.length} applications.`,
    summaries,
    ranAt: new Date().toISOString(),
  };
}

export interface SmartLaunchResult {
  ok: boolean;
  appName: string;
  method: 'installed_app_index' | 'windows_search_gui' | 'focused_existing' | 'unavailable';
  matchedAppName?: string;
  windowTitle?: string;
  processName?: string;
  handle?: string;
  durationMs: number;
  evidence: string;
  error?: string;
  visionVerification?: VisionLaunchVerification | null;
}

export function matchInstalledAppFuzzy<T extends { name: string }>(
  apps: T[],
  query: string,
): { app: T; score: number } | null {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !Array.isArray(apps) || apps.length === 0) return null;

  let best: T | null = null;
  let bestScore = 0;

  for (const app of apps) {
    const name = String(app.name || '').trim().toLowerCase();
    if (!name) continue;
    let score = 0;
    if (name === q) {
      score = 100;
    } else if (name.startsWith(q)) {
      score = 85;
    } else if (name.includes(q)) {
      score = 70;
    } else if (q.includes(name) && name.length >= 4) {
      score = 55;
    } else {
      const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
      if (tokens.length > 0) {
        const hits = tokens.filter((t) => name.includes(t)).length;
        if (hits === tokens.length) {
          score = 62;
        } else if (hits > 0) {
          score = Math.round(45 * (hits / tokens.length));
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = app;
    }
  }

  return best && bestScore >= 40 ? { app: best, score: bestScore } : null;
}

export async function smartLaunchAnyInstalledApp(
  ai: GoogleGenAI | null,
  appName: string,
  options?: { verifyWithVision?: boolean; startupTimeoutMs?: number },
): Promise<SmartLaunchResult> {
  const t0 = performance.now();
  const cleanName = String(appName || '').trim();
  if (!cleanName) {
    return {
      ok: false,
      appName: '',
      method: 'unavailable',
      durationMs: 0,
      evidence: 'No application name provided.',
      error: 'appName is required.',
    };
  }

  if (desktopEmergencyStop.isStopped()) {
    return {
      ok: false,
      appName: cleanName,
      method: 'unavailable',
      durationMs: 0,
      evidence: 'Blocked by Emergency Stop.',
      error: desktopEmergencyStop.getReason() || 'Emergency Stop is latched.',
    };
  }

  if (!isWindowsNativeReady()) {
    return {
      ok: false,
      appName: cleanName,
      method: 'unavailable',
      durationMs: Math.round(performance.now() - t0),
      evidence: 'Windows Electron bridge is not connected.',
      error: 'Universal installed app launching requires the JARVIS-SOUL Windows Electron desktop shell.',
    };
  }

  const lookup = appCatalogue.lookup(cleanName);
  const resolvedName = lookup.resolvedSearchTerm || cleanName;
  const hints = {
    target: resolvedName,
    processHints: lookup.exactMatch?.processHints || [resolvedName.toLowerCase()],
    windowTitleHints: lookup.exactMatch?.windowTitleHints || [resolvedName.toLowerCase()],
  };

  // 1. Check if already open and focus cleanly
  const openWindows = await electronBridgeClient.listWindows().catch(() => []);
  const existing = openWindows.find((w) => matchWindowAgainstHints(w, hints));
  if (existing) {
    await serializedInputQueue.enqueue(`Focus existing ${existing.title}`, () =>
      electronBridgeClient.appControl({
        action: 'focus_window',
        handle: existing.handle,
        target: existing.title,
      }),
    );
    await new Promise((r) => setTimeout(r, 90));
    return {
      ok: true,
      appName: cleanName,
      method: 'focused_existing',
      matchedAppName: existing.title,
      windowTitle: existing.title,
      processName: existing.processName,
      handle: existing.handle,
      durationMs: Math.round(performance.now() - t0),
      evidence: `Focused already-open window "${existing.title}" (${existing.processName}).`,
    };
  }

  // 2. Fast universal installed-app index launch (Get-StartApps + Start Menu .lnk + Registry App Paths)
  try {
    const fast = await electronBridgeClient.fastLaunchInstalledApp(
      resolvedName,
      options?.startupTimeoutMs ?? 2500,
    );
    if (fast.launched) {
      const win = fast.window || fast.foregroundWindow || null;
      let visionVerification: VisionLaunchVerification | null = null;
      if (options?.verifyWithVision && (ai || hasAnyAiProviderConfigured()) && win) {
        try {
          const cap = await captureFastStartFrame({ scope: 'full', format: 'jpeg' });
          visionVerification = await verifyAppLaunchWithVision(ai, {
            imageBase64: cap.base64,
            mimeType: cap.mimeType,
            requestedApp: cleanName,
            resolvedSearchTerm: resolvedName,
            windowTitle: win.title,
            processName: win.processName,
          });
        } catch {
          visionVerification = null;
        }
      }
      if (fast.windowMatched && win) {
        return {
          ok: true,
          appName: cleanName,
          method: 'installed_app_index',
          matchedAppName: fast.matchedApp?.name || win.title,
          windowTitle: win.title,
          processName: win.processName,
          handle: win.handle,
          durationMs: Math.round(performance.now() - t0),
          evidence: `Launched "${fast.matchedApp?.name || cleanName}" directly from installed app index (${fast.matchedApp?.source || 'windows'}) in ${fast.durationMs}ms.`,
          visionVerification,
        };
      }
    }
  } catch {
    // Fall through cleanly to visible Windows Start Search GUI fallback
  }

  // 3. Visible Windows Start Search GUI fallback (works for aliases and Store apps)
  const guiRes = await runAiGuiAppLaunch(ai, cleanName, {
    skipAiPlanner: true,
    verifyWithVision: options?.verifyWithVision ?? true,
    startupTimeoutMs: options?.startupTimeoutMs ?? 2500,
  });

  if (guiRes.status === 'succeeded' || guiRes.status === 'focused_existing') {
    return {
      ok: true,
      appName: cleanName,
      method: 'windows_search_gui',
      matchedAppName: guiRes.matchedWindow?.title || cleanName,
      windowTitle: guiRes.matchedWindow?.title,
      processName: guiRes.matchedWindow?.processName,
      handle: guiRes.matchedWindow?.handle,
      durationMs: Math.round(performance.now() - t0),
      evidence: guiRes.evidence,
      visionVerification: guiRes.visionVerification,
    };
  }

  return {
    ok: false,
    appName: cleanName,
    method: 'windows_search_gui',
    durationMs: Math.round(performance.now() - t0),
    evidence: guiRes.evidence,
    error: guiRes.error || `Could not locate or open "${cleanName}" on this PC.`,
    visionVerification: guiRes.visionVerification,
  };
}

