import crypto from 'node:crypto';
import type { UiElementNode, WindowInfo } from '../../shared/desktopTypes';

export type AppArchetype =
  | 'file_dialog'
  | 'browser'
  | 'editor'
  | 'spreadsheet'
  | 'terminal'
  | 'settings_panel'
  | 'modal_dialog'
  | 'generic_app';

export type UiRegion = 'top_bar' | 'left_nav' | 'main_canvas' | 'right_panel' | 'bottom_bar';

export interface GroundedControl {
  elementId: string;
  label: string;
  type: string;
  source: UiElementNode['source'];
  confidence: number;
  region: UiRegion;
  bounds: UiElementNode['bounds'];
  center: { x: number; y: number };
  focused: boolean;
  enabled: boolean;
}

export interface UiLayoutMap {
  windowTitle: string;
  processName: string;
  archetype: AppArchetype;
  layoutFingerprint: string;
  layoutChanged: boolean;
  controlCount: number;
  sourcesUsed: string[];
  controlsByRegion: Record<UiRegion, GroundedControl[]>;
  detectedMenus: string[];
  suggestedShortcuts: Array<{ action: string; shortcut: string }>;
  groundedControls: GroundedControl[];
  warnings: string[];
}

export interface ControlResolutionResult {
  found: boolean;
  control: GroundedControl | null;
  alternatives: GroundedControl[];
  reason: string;
  suggestedNextAction:
    | 'interact'
    | 'try_shortcut'
    | 'scroll_and_reobserve'
    | 'refresh_ocr'
    | 'ask_user';
}

const COMMON_SHORTCUTS: Record<AppArchetype, Array<{ action: string; shortcut: string }>> = {
  file_dialog: [
    { action: 'Focus address bar', shortcut: 'Alt+D' },
    { action: 'Focus file name box', shortcut: 'Alt+N' },
    { action: 'Confirm selection', shortcut: 'Enter' },
    { action: 'Cancel dialog', shortcut: 'Escape' },
  ],
  browser: [
    { action: 'Focus URL bar', shortcut: 'Ctrl+L' },
    { action: 'New tab', shortcut: 'Ctrl+T' },
    { action: 'Close tab', shortcut: 'Ctrl+W' },
    { action: 'Find on page', shortcut: 'Ctrl+F' },
  ],
  editor: [
    { action: 'Save file', shortcut: 'Ctrl+S' },
    { action: 'Find text', shortcut: 'Ctrl+F' },
    { action: 'Command palette / menu', shortcut: 'Alt' },
    { action: 'Undo', shortcut: 'Ctrl+Z' },
  ],
  spreadsheet: [
    { action: 'Save workbook', shortcut: 'Ctrl+S' },
    { action: 'Find cell', shortcut: 'Ctrl+F' },
    { action: 'Go to cell', shortcut: 'Ctrl+G' },
  ],
  terminal: [
    { action: 'Interrupt running command', shortcut: 'Ctrl+C' },
    { action: 'Clear output', shortcut: 'Ctrl+L' },
  ],
  settings_panel: [
    { action: 'Search settings', shortcut: 'Ctrl+F' },
    { action: 'Next control', shortcut: 'Tab' },
  ],
  modal_dialog: [
    { action: 'Dismiss modal safely', shortcut: 'Escape' },
    { action: 'Cycle buttons', shortcut: 'Tab' },
  ],
  generic_app: [
    { action: 'Open menu bar', shortcut: 'Alt' },
    { action: 'Find', shortcut: 'Ctrl+F' },
    { action: 'Save', shortcut: 'Ctrl+S' },
    { action: 'Navigate controls', shortcut: 'Tab' },
  ],
};

function classifyArchetype(windowInfo?: WindowInfo | null, elements: UiElementNode[] = []): AppArchetype {
  const title = (windowInfo?.title || '').toLowerCase();
  const proc = (windowInfo?.processName || '').toLowerCase();

  if (/\b(open|save as|save file|browse for folder|choose file|select folder)\b/.test(title)) {
    return 'file_dialog';
  }
  if (/(chrome|msedge|edge|firefox|brave|opera|arc)/.test(proc) || /(chrome|edge|firefox)/.test(title)) {
    return 'browser';
  }
  if (/(powershell|cmd\.exe|windowsterminal|wt\.exe|bash|terminal)/.test(proc) || /powershell|terminal|command prompt/.test(title)) {
    return 'terminal';
  }
  if (/(excel|calc|sheets)/.test(proc) || /(excel|spreadsheet|\.csv|\.xlsx)/.test(title)) {
    return 'spreadsheet';
  }
  if (/(code|notepad|word|winword|sublime|rider|pycharm)/.test(proc) || /(notepad|visual studio|word)/.test(title)) {
    return 'editor';
  }
  if (/(settings|control panel|systemsettings)/.test(proc) || /settings|control panel/.test(title)) {
    return 'settings_panel';
  }
  const hasOkCancel =
    elements.some((e) => /^(ok|yes|confirm)$/i.test(e.label.trim())) &&
    elements.some((e) => /^(cancel|no|close)$/i.test(e.label.trim()));
  if (hasOkCancel && elements.length <= 18) return 'modal_dialog';
  return 'generic_app';
}

function classifyRegion(
  bounds: UiElementNode['bounds'],
  viewportW: number,
  viewportH: number,
): UiRegion {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  if (cy < viewportH * 0.14) return 'top_bar';
  if (cy > viewportH * 0.86) return 'bottom_bar';
  if (cx < viewportW * 0.22) return 'left_nav';
  if (cx > viewportW * 0.78) return 'right_panel';
  return 'main_canvas';
}

export function computeLayoutFingerprint(elements: UiElementNode[]): string {
  const signature = elements
    .slice(0, 60)
    .map((e) => `${e.type}:${e.label.trim().toLowerCase().slice(0, 30)}`)
    .sort()
    .join('|');
  return crypto.createHash('sha1').update(signature).digest('hex').slice(0, 12);
}

export function analyzeUnfamiliarUi(params: {
  windowInfo?: WindowInfo | null;
  elements: UiElementNode[];
  viewportWidth?: number;
  viewportHeight?: number;
  previousFingerprint?: string;
}): UiLayoutMap {
  const vw = Math.max(320, params.viewportWidth || params.windowInfo?.bounds?.width || 1280);
  const vh = Math.max(240, params.viewportHeight || params.windowInfo?.bounds?.height || 720);
  const archetype = classifyArchetype(params.windowInfo, params.elements);
  const sourcesSet = new Set<string>();
  const controlsByRegion: Record<UiRegion, GroundedControl[]> = {
    top_bar: [],
    left_nav: [],
    main_canvas: [],
    right_panel: [],
    bottom_bar: [],
  };
  const groundedControls: GroundedControl[] = [];
  const detectedMenus: string[] = [];
  const warnings: string[] = [];

  for (const el of params.elements) {
    if (!el || !el.label || !el.bounds || el.bounds.width <= 0 || el.bounds.height <= 0) {
      continue;
    }
    sourcesSet.add(el.source);
    const region = classifyRegion(el.bounds, vw, vh);
    const ctrl: GroundedControl = {
      elementId: el.id,
      label: el.label.trim().slice(0, 100),
      type: el.type,
      source: el.source,
      confidence: el.confidence,
      region,
      bounds: el.bounds,
      center: {
        x: Math.round(el.bounds.x + el.bounds.width / 2),
        y: Math.round(el.bounds.y + el.bounds.height / 2),
      },
      focused: Boolean(el.focused),
      enabled: el.enabled !== false,
    };
    groundedControls.push(ctrl);
    controlsByRegion[region].push(ctrl);

    if (
      /menu|tab/i.test(el.type) ||
      (region === 'top_bar' &&
        /^(file|edit|view|insert|format|tools|window|help|settings|history|bookmarks)$/i.test(
          ctrl.label,
        ))
    ) {
      detectedMenus.push(ctrl.label);
    }
  }

  const layoutFingerprint = computeLayoutFingerprint(params.elements);
  const layoutChanged = Boolean(
    params.previousFingerprint && params.previousFingerprint !== layoutFingerprint,
  );
  if (layoutChanged) {
    warnings.push(
      'Interface layout changed since the previous observation — stale coordinates invalidated.',
    );
  }
  if (groundedControls.length === 0) {
    warnings.push(
      'No grounded controls detected from UIA/DOM/OCR. Do not guess clicks — run OCR/Vision refresh or use keyboard navigation.',
    );
  }

  return {
    windowTitle: params.windowInfo?.title || 'Unknown Window',
    processName: params.windowInfo?.processName || 'unknown',
    archetype,
    layoutFingerprint,
    layoutChanged,
    controlCount: groundedControls.length,
    sourcesUsed: Array.from(sourcesSet),
    controlsByRegion,
    detectedMenus: Array.from(new Set(detectedMenus)).slice(0, 20),
    suggestedShortcuts: COMMON_SHORTCUTS[archetype],
    groundedControls,
    warnings,
  };
}

export function resolveGroundedControl(
  layoutMap: UiLayoutMap,
  query: string,
  options?: { preferredTypes?: string[]; requireEnabled?: boolean },
): ControlResolutionResult {
  const q = String(query || '').trim().toLowerCase();
  if (!q) {
    return {
      found: false,
      control: null,
      alternatives: [],
      reason: 'Empty control query.',
      suggestedNextAction: 'ask_user',
    };
  }

  const pool = layoutMap.groundedControls.filter(
    (c) => options?.requireEnabled === false || c.enabled,
  );
  const scored: Array<{ ctrl: GroundedControl; score: number }> = [];
  const tokens = q.split(/\s+/).filter(Boolean);

  for (const ctrl of pool) {
    const label = ctrl.label.toLowerCase();
    let score = 0;
    if (label === q) score += 100;
    else if (label.includes(q)) score += 65;
    else {
      const hits = tokens.filter((t) => label.includes(t)).length;
      if (hits === 0) continue;
      score += Math.round((hits / tokens.length) * 50);
    }

    if (
      options?.preferredTypes &&
      options.preferredTypes.some((t) => ctrl.type.toLowerCase().includes(t.toLowerCase()))
    ) {
      score += 18;
    }
    if (ctrl.source === 'uia' || ctrl.source === 'dom') score += 10;
    score += Math.round(ctrl.confidence * 10);
    scored.push({ ctrl, score });
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) {
    const shortcutHit = layoutMap.suggestedShortcuts.find((s) =>
      s.action.toLowerCase().includes(q),
    );
    return {
      found: false,
      control: null,
      alternatives: layoutMap.groundedControls.slice(0, 5),
      reason: `No grounded control matched "${query}" in ${layoutMap.windowTitle}. Refusing to invent a control or guess coordinates.`,
      suggestedNextAction: shortcutHit
        ? 'try_shortcut'
        : layoutMap.controlCount === 0
          ? 'refresh_ocr'
          : 'scroll_and_reobserve',
    };
  }

  return {
    found: true,
    control: scored[0].ctrl,
    alternatives: scored.slice(1, 4).map((s) => s.ctrl),
    reason: `Matched grounded ${scored[0].ctrl.source} control "${scored[0].ctrl.label}" (${scored[0].ctrl.type}).`,
    suggestedNextAction: 'interact',
  };
}
