export type UiElementSource = 'uia' | 'dom' | 'ocr' | 'vision';

export interface UiBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiElementNode {
  id: string;
  type: string;
  label: string;
  bounds: UiBoundingBox;
  confidence: number;
  source: UiElementSource;
  automationId?: string;
  selector?: string;
  enabled?: boolean;
  focused?: boolean;
  valuePreview?: string;
  isScrollable?: boolean;
}

export type BrowserFamily = 'edge' | 'chrome' | 'firefox' | 'other';

export interface BrowserTabInfo {
  index: number;
  title: string;
  isActive: boolean;
  bounds?: UiBoundingBox;
}

export interface BrowserContextState {
  handle: string;
  browser: BrowserFamily;
  windowTitle: string;
  processName: string;
  activeTabTitle: string;
  activeUrl: string;
  tabs: BrowserTabInfo[];
  lastActiveAt: string;
}

export interface PageReadingProgress {
  key: string;
  browser: string;
  windowHandle: string;
  tabTitle: string;
  url: string;
  scrollSteps: number;
  atTop: boolean;
  atBottom: boolean;
  seenLineHashes: string[];
  unreadLinesBuffer: string[];
  totalUniqueLinesRead: number;
  updatedAt: string;
}

export interface ResearchEvidenceEntry {
  id: string;
  browser: string;
  windowHandle: string;
  windowTitle: string;
  tabTitle: string;
  url: string;
  query?: string;
  excerpt: string;
  keyPoints: string[];
  scrollDepthSteps: number;
  collectedAt: string;
}

export interface VisionLaunchVerification {
  status: 'opened' | 'loading' | 'wrong_app' | 'error_dialog' | 'failed';
  confirmedApp: string;
  reason: string;
  provider?: string;
  checkedAt: string;
}

export interface DisplayInfo {
  id: string;
  label: string;
  bounds: UiBoundingBox;
  workArea: UiBoundingBox;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface WindowInfo {
  handle: string;
  title: string;
  processName: string;
  pid: number;
  bounds: UiBoundingBox;
  isMinimized: boolean;
  isMaximized: boolean;
  isForeground: boolean;
  isResponding: boolean;
  className?: string;
}

export interface InstalledAppInfo {
  name: string;
  command: string;
  source: 'uwp' | 'registry' | 'start_menu' | 'common';
}

export interface ScreenCaptureMeta {
  timestamp: string;
  displayId: string;
  width: number;
  height: number;
  physWidth?: number;
  physHeight?: number;
  displayOriginX?: number;
  displayOriginY?: number;
  scaleFactor: number;
  scope: 'full' | 'window' | 'region';
  region?: UiBoundingBox;
  frameHash: string;
  changedSincePrevious: boolean;
  redacted: boolean;
  redactionReason?: string;
}

export interface PerceptionSnapshot {
  id: string;
  capture: ScreenCaptureMeta;
  activeWindow: WindowInfo | null;
  windows: WindowInfo[];
  displays: DisplayInfo[];
  elements: UiElementNode[];
  ocrTextSummary: string;
  imageDataUrl?: string;
  transportUsed: 'electron_windows' | 'playwright_dom' | 'browser_vision';
  focusedControl?: FocusedControlInfo | null;
  browserContexts?: BrowserContextState[];
}

export type MouseButton = 'left' | 'right' | 'middle';

export type ScrollMode =
  | 'small_down'
  | 'small_up'
  | 'large_down'
  | 'large_up'
  | 'page_down'
  | 'page_up'
  | 'home'
  | 'end'
  | 'horizontal_left'
  | 'horizontal_right'
  | 'to_element';

export interface MouseActionParams {
  action:
    | 'move'
    | 'click'
    | 'double_click'
    | 'right_click'
    | 'mouse_down'
    | 'mouse_up'
    | 'scroll'
    | 'drag_drop';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  targetElementId?: string;
  targetLabel?: string;
  toElementId?: string;
  toElementLabel?: string;
  button?: MouseButton;
  deltaX?: number;
  deltaY?: number;
  scrollMode?: ScrollMode;
  smooth?: boolean;
  durationMs?: number;
  expectedWindowTitle?: string;
}

export interface KeyboardActionParams {
  action: 'type_text' | 'paste_text' | 'press_key' | 'hotkey' | 'open_start_menu' | 'type_and_enter';
  text?: string;
  key?: string;
  keys?: string[];
  expectedWindowTitle?: string;
  requireEditableFocus?: boolean;
  expectedControlType?: string;
  isSensitive?: boolean;
  restoreClipboard?: boolean;
}

export interface PowerShellExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  transport: string;
}

export interface DiscoveredInstalledApp extends InstalledAppInfo {
  appId?: string | null;
}

export interface FastLaunchResult {
  launched: boolean;
  matchedApp?: DiscoveredInstalledApp;
  matchScore?: number;
  launchTarget?: string;
  windowMatched?: boolean;
  window?: WindowInfo | null;
  foregroundWindow?: WindowInfo | null;
  reason?: string;
  durationMs: number;
}

export interface AppControlParams {
  action:
    | 'list_apps'
    | 'list_windows'
    | 'launch_app'
    | 'focus_window'
    | 'minimize_window'
    | 'maximize_window'
    | 'restore_window'
    | 'close_window'
    | 'open_url';
  target?: string;
  args?: string[];
  handle?: string;
}

export type ActionRiskLevel = 'safe' | 'requires_approval' | 'blocked';

export interface SafetyEvaluation {
  riskLevel: ActionRiskLevel;
  category:
    | 'read_only'
    | 'safe_navigation'
    | 'delete_files'
    | 'install_software'
    | 'system_command'
    | 'security_settings'
    | 'send_communication'
    | 'publish_content'
    | 'financial_purchase'
    | 'submit_form'
    | 'private_data'
    | 'sensitive_window';
  reason: string;
  requiresApproval: boolean;
}

export interface DesktopApprovalRequest {
  id: string;
  taskId: string;
  stepId: string;
  actionType: string;
  summary: string;
  targetWindow?: string;
  parameters: Record<string, unknown>;
  safety: SafetyEvaluation;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  resolvedAt?: string;
}

export type DesktopLoopPhase =
  | 'idle'
  | 'observe'
  | 'understand'
  | 'plan'
  | 'await_approval'
  | 'act'
  | 'verify'
  | 'recover'
  | 'completed'
  | 'paused'
  | 'aborted'
  | 'failed';

export type DesktopTaskStatus =
  | 'running'
  | 'awaiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'aborted';

export type DesktopFailureKind =
  | 'application_not_responding'
  | 'unexpected_popup_dialog'
  | 'element_not_found'
  | 'wrong_window_focus'
  | 'failed_click_or_type'
  | 'navigation_error'
  | 'unexpected_screen_change'
  | 'process_crash'
  | 'permission_denied'
  | 'network_or_timeout';

export interface DesktopRecoveryEvent {
  id: string;
  stepId: string;
  failureKind: DesktopFailureKind;
  attempt: number;
  maxAttempts: number;
  diagnosis: string;
  strategyApplied: string;
  recovered: boolean;
  timestamp: string;
}

export interface DesktopTaskStep {
  id: string;
  index: number;
  title: string;
  actionType: string;
  status: 'pending' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'skipped';
  targetApp?: string;
  targetElementLabel?: string;
  verificationSummary?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface DesktopTaskRecord {
  id: string;
  goal: string;
  status: DesktopTaskStatus;
  phase: DesktopLoopPhase;
  activeApp?: string;
  activeWindowTitle?: string;
  steps: DesktopTaskStep[];
  pendingApproval?: DesktopApprovalRequest | null;
  recoveryLog: DesktopRecoveryEvent[];
  browserContexts?: BrowserContextState[];
  readingProgress?: PageReadingProgress[];
  researchEvidence?: ResearchEvidenceEntry[];
  outcomeSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DesktopTransportCapabilities {
  platform: string;
  electronConnected: boolean;
  windowsNativeAvailable: boolean;
  uiaAvailable: boolean;
  mouseKeyboardAvailable: boolean;
  multiMonitorAvailable: boolean;
  playwrightAvailable: boolean;
  playwrightBrowserPath?: string | null;
  tesseractOcrAvailable: boolean;
  browserVisionAvailable: boolean;
  emergencyStopHotkey: string;
  notes: string[];
}

export interface DesktopRuntimeStatus {
  capabilities: DesktopTransportCapabilities;
  emergencyStopped: boolean;
  emergencyStopReason?: string;
  inputQueueDepth: number;
  activeInputAction?: string | null;
  activeTask: DesktopTaskRecord | null;
  recentTasks: DesktopTaskRecord[];
  latestLaunchTelemetry?: LaunchTelemetryRecord | null;
  recentLaunchTelemetry?: LaunchTelemetryRecord[];
  appCatalogueCount?: number;
  latestSnapshotMeta?: {
    id: string;
    capture: ScreenCaptureMeta;
    activeWindow: WindowInfo | null;
    windowsCount: number;
    elementsCount: number;
    elements: UiElementNode[];
    ocrTextSummary: string;
    imageDataUrl?: string;
    transportUsed: string;
    focusedControl?: FocusedControlInfo | null;
    browserContexts?: BrowserContextState[];
  } | null;
}

export interface PersistedDesktopTask {
  id: string;
  goal: string;
  status: DesktopTaskStatus;
  phase: string;
  activeApp?: string;
  activeWindowTitle?: string;
  stepsSummary?: string;
  recoverySummary?: string;
  outcomeSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FocusedControlInfo {
  name: string;
  automationId: string;
  controlType: string;
  className: string;
  processName: string;
  windowTitle: string;
  hasKeyboardFocus: boolean;
  isEnabled: boolean;
  isPassword: boolean;
  valuePreview?: string;
  bounds?: UiBoundingBox;
}

export interface StartSearchState {
  startVisible: boolean;
  searchReady: boolean;
  focusedInSearch: boolean;
  searchInputName?: string;
  searchQueryText?: string;
  searchInputBounds?: UiBoundingBox;
  results: Array<{ name: string; type: string; bounds?: UiBoundingBox }>;
  noResultsDetected: boolean;
  searchWindowTitle?: string;
  detectionSource: 'uia' | 'ocr' | 'none';
  durationMs: number;
}

export interface WindowEventWaitResult {
  matched: boolean;
  timedOut: boolean;
  reason: string;
  window: WindowInfo | null;
  foregroundWindow: WindowInfo | null;
  eventType: 'foreground_change' | 'window_created' | 'existing_match' | 'popup_detected' | 'timeout';
  elapsedMs: number;
}

export interface AppCatalogueEntry {
  id: string;
  displayName: string;
  searchName: string;
  aliases: string[];
  category: string;
  processHints: string[];
  windowTitleHints: string[];
  installed?: boolean;
  lastSuccessAt?: string;
  lastLaunchDurationMs?: number;
  lastObservedResult?: string;
  launchCount: number;
}

export interface LaunchStageTimings {
  requestReceivedAt: string;
  aiDecisionMs: number;
  toolSelectionMs: number;
  startOpenMs: number;
  screenshotCaptureMs: number;
  ocrMs: number;
  searchReadinessMs: number;
  keyboardExecutionMs: number;
  appStartupMs: number;
  windowVerificationMs: number;
  visionVerificationMs?: number;
  totalLaunchMs: number;
}

export interface LaunchTelemetryRecord {
  id: string;
  requestedApp: string;
  resolvedSearchTerm: string;
  appCatalogueId?: string;
  status: 'succeeded' | 'focused_existing' | 'failed' | 'aborted';
  usedWindowsSearch: boolean;
  screenshotCount: number;
  ocrCallCount: number;
  visionCallCount: number;
  aiPlanningCallCount: number;
  timings: LaunchStageTimings;
  matchedWindow?: {
    title: string;
    processName: string;
    pid: number;
    handle: string;
  } | null;
  visionVerification?: VisionLaunchVerification | null;
  evidence: string;
  error?: string;
  recoveryNotes?: string[];
  timestamp: string;
}

export interface AppBenchmarkSummary {
  appName: string;
  searchTerm: string;
  runs: LaunchTelemetryRecord[];
  medianMs: number;
  slowestMs: number;
  fastestMs: number;
  successCount: number;
  totalRuns: number;
}

export interface GuiToolDescriptor {
  name: string;
  description: string;
  ready: boolean;
  readinessReason: string;
  parametersSchema: Record<string, unknown>;
}


