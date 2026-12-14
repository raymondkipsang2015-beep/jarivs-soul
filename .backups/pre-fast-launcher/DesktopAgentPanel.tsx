import React, { useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  Globe,
  Layers,
  MousePointerClick,
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  DesktopRuntimeStatus,
  PersistedDesktopTask,
  UiElementNode,
  WindowInfo,
} from '../types/jarvis';

interface DesktopAgentPanelProps {
  status: DesktopRuntimeStatus | null;
  persistedTasks: PersistedDesktopTask[];
  onObserve: (options: { scope: 'full' | 'window'; runVision: boolean }) => Promise<void>;
  onStartTask: (goal: string) => Promise<void>;
  onApproveTask: (taskId: string, approved: boolean, approveAllSafeForTask?: boolean) => Promise<void>;
  onPauseTask: (taskId: string) => Promise<void>;
  onResumeTask: (taskId: string) => Promise<void>;
  onEmergencyStop: () => Promise<void>;
  onResetEmergencyStop: () => Promise<void>;
  onDirectAction: (
    kind: 'mouse' | 'keyboard' | 'app',
    payload: Record<string, unknown>,
  ) => Promise<void>;
  onDeletePersistedTask: (taskId: string) => Promise<void>;
  onToggleBrowserScreenShare: () => void;
  browserScreenShareActive: boolean;
}

const SAMPLE_WORKFLOWS = [
  'Open Notepad, draft a crisp project checklist, and verify the window text.',
  'Inspect the open browser page, extract visible headings, and summarize key points.',
  'List visible windows and check whether any dialog needs attention.',
];

export const DesktopAgentPanel: React.FC<DesktopAgentPanelProps> = ({
  status,
  persistedTasks,
  onObserve,
  onStartTask,
  onApproveTask,
  onPauseTask,
  onResumeTask,
  onEmergencyStop,
  onResetEmergencyStop,
  onDirectAction,
  onDeletePersistedTask,
  onToggleBrowserScreenShare,
  browserScreenShareActive,
}) => {
  const [goalInput, setGoalInput] = useState('');
  const [urlInput, setUrlInput] = useState('https://example.com');
  const [appCommand, setAppCommand] = useState('notepad.exe');
  const [typeInput, setTypeInput] = useState('');
  const [showOverlay, setShowOverlay] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [selectedElement, setSelectedElement] = useState<UiElementNode | null>(null);
  const [windowsList, setWindowsList] = useState<WindowInfo[]>([]);

  const caps = status?.capabilities;
  const activeTask = status?.activeTask;
  const snapshot = status?.latestSnapshotMeta;
  const stopped = Boolean(status?.emergencyStopped);

  const runWrapped = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    setActionFeedback(null);
    try {
      await fn();
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshWindows = () =>
    runWrapped('windows', async () => {
      const res = await fetch('/api/desktop/windows');
      const data = (await res.json()) as { windows?: WindowInfo[]; error?: string };
      if (!res.ok) throw new Error(data.error || 'Failed to inspect windows.');
      setWindowsList(data.windows || []);
    });

  const handleClickElement = (el: UiElementNode) => {
    setSelectedElement(el);
    const cx = Math.round(el.bounds.x + el.bounds.width / 2);
    const cy = Math.round(el.bounds.y + el.bounds.height / 2);
    void runWrapped('click_el', () =>
      onDirectAction('mouse', {
        action: 'click',
        x: cx,
        y: cy,
        targetElementId: el.id,
        targetLabel: el.label,
      }),
    );
  };

  const imgWidth = snapshot?.capture.width || 1280;
  const imgHeight = snapshot?.capture.height || 720;

  return (
    <div className="space-y-6">
      {/* Top Control & Capabilities Header */}
      <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-xl font-bold text-white tracking-tight">
            Autonomous Desktop Control
          </h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            <span>
              Runtime:{' '}
              <strong className="text-slate-200 font-medium">
                {caps?.windowsNativeAvailable
                  ? 'Windows Electron Native'
                  : caps?.electronConnected
                    ? `Electron (${caps.platform})`
                    : 'Web Fallback'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>UIA: {caps?.uiaAvailable ? 'Ready' : 'Electron Windows only'}</span>
            <span aria-hidden="true">·</span>
            <span>Playwright DOM: {caps?.playwrightAvailable ? 'Ready' : 'No local binary'}</span>
            <span aria-hidden="true">·</span>
            <span>Tesseract OCR: {caps?.tesseractOcrAvailable ? 'Ready' : 'Unavailable'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-300">
              Queue: {status?.inputQueueDepth ?? 0}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            onClick={onToggleBrowserScreenShare}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              browserScreenShareActive
                ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                : 'bg-[#141B28] hover:bg-[#1C2638] border-white/12 text-slate-200'
            }`}
          >
            {browserScreenShareActive ? 'Stop Browser Share' : 'Share Screen (Web)'}
          </button>

          <button
            onClick={() => void runWrapped('observe', () => onObserve({ scope: 'full', runVision: true }))}
            disabled={busyAction === 'observe'}
            className="px-3.5 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-100 border border-white/12 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Camera className="w-3.5 h-3.5 text-cyan-400" />
            {busyAction === 'observe' ? 'Capturing...' : 'Capture & Inspect'}
          </button>

          {stopped ? (
            <button
              onClick={() => void runWrapped('reset', onResetEmergencyStop)}
              className="px-4 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Emergency Stop
            </button>
          ) : (
            <button
              onClick={() => void runWrapped('estop', onEmergencyStop)}
              className="px-4 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 text-white rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <OctagonAlert className="w-3.5 h-3.5" />
              Emergency Stop
            </button>
          )}
        </div>
      </div>

      {actionFeedback && (
        <div className="px-4 py-3 bg-rose-500/12 border border-rose-500/35 rounded-xl flex items-center justify-between gap-4 text-xs text-rose-200">
          <span>{actionFeedback}</span>
          <button
            onClick={() => setActionFeedback(null)}
            className="text-rose-300 hover:text-white font-medium whitespace-nowrap cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {stopped && (
        <div className="px-4 py-3 bg-rose-500/15 border border-rose-500/40 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200">
          <span>
            <strong className="text-white">Emergency Stop Latched:</strong>{' '}
            {status?.emergencyStopReason || 'All desktop input and automation queues halted.'}
            {' · '}Global shortcut: <span className="font-mono">{caps?.emergencyStopHotkey}</span>
          </span>
          <button
            onClick={() => void runWrapped('reset', onResetEmergencyStop)}
            className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold rounded-lg whitespace-nowrap cursor-pointer"
          >
            Clear Halt & Resume Ready
          </button>
        </div>
      )}

      {/* Main 2-Column Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Visual Screen & Element Inspector + Direct Input Tools */}
        <div className="lg:col-span-7 space-y-6">
          <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Screen Perception & UI Targets
                </h2>
                <p className="text-xs text-slate-400">
                  {snapshot
                    ? `${snapshot.transportUsed} · ${snapshot.capture.width}x${snapshot.capture.height} @ ${snapshot.capture.scaleFactor}x DPI · ${snapshot.elementsCount} elements · Hash ${snapshot.capture.frameHash}`
                    : 'No frame captured yet. Connect Electron on Windows, share your screen, or open a URL in Playwright.'}
                </p>
              </div>
              <button
                onClick={() => setShowOverlay((v) => !v)}
                className="px-3 py-1.5 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-cyan-400" />
                {showOverlay ? 'Hide Boxes' : 'Show Boxes'}
              </button>
            </div>

            {/* Frame Viewport */}
            <div className="relative w-full aspect-video bg-[#090C12] border border-white/10 rounded-lg overflow-hidden flex items-center justify-center">
              {snapshot?.capture.redacted ? (
                <div className="p-6 text-center space-y-2 max-w-md">
                  <ShieldAlert className="w-8 h-8 text-amber-400 mx-auto" />
                  <p className="text-sm font-medium text-white">
                    Screenshot Masked for Privacy
                  </p>
                  <p className="text-xs text-slate-400">
                    {snapshot.capture.redactionReason || 'Sensitive application window detected.'}
                  </p>
                </div>
              ) : snapshot?.imageDataUrl ? (
                <div
                  className="relative max-w-full max-h-full"
                  style={{ aspectRatio: `${imgWidth} / ${imgHeight}` }}
                >
                  <img
                    src={snapshot.imageDataUrl}
                    alt="Desktop perception capture"
                    className="w-full h-full block"
                  />
                  {showOverlay && (
                    <div className="absolute inset-0 pointer-events-none">
                      {snapshot.elements.slice(0, 35).map((el) => {
                        const leftPct = (el.bounds.x / imgWidth) * 100;
                        const topPct = (el.bounds.y / imgHeight) * 100;
                        const widthPct = (el.bounds.width / imgWidth) * 100;
                        const heightPct = (el.bounds.height / imgHeight) * 100;
                        const colorCls =
                          el.source === 'uia'
                            ? 'border-cyan-400/80 bg-cyan-400/10'
                            : el.source === 'dom'
                              ? 'border-emerald-400/80 bg-emerald-400/10'
                              : el.source === 'ocr'
                                ? 'border-amber-400/70 bg-amber-400/5'
                                : 'border-violet-400/80 bg-violet-400/10';
                        return (
                          <button
                            key={el.id}
                            type="button"
                            onClick={() => handleClickElement(el)}
                            title={`${el.source.toUpperCase()} · ${el.type}: ${el.label}`}
                            style={{
                              left: `${Math.max(0, Math.min(99, leftPct))}%`,
                              top: `${Math.max(0, Math.min(99, topPct))}%`,
                              width: `${Math.max(0.5, Math.min(100 - leftPct, widthPct))}%`,
                              height: `${Math.max(0.5, Math.min(100 - topPct, heightPct))}%`,
                            }}
                            className={`absolute border pointer-events-auto hover:border-white transition-colors cursor-pointer ${colorCls}`}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-6 text-center space-y-3 max-w-md">
                  <Layers className="w-8 h-8 text-slate-500 mx-auto" />
                  <p className="text-sm text-slate-300">
                    Capture a live frame from Electron Windows or Browser Screen Share to map interactive controls.
                  </p>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      onClick={onToggleBrowserScreenShare}
                      className="px-3.5 py-2 text-xs font-medium bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg cursor-pointer"
                    >
                      Share Screen Now
                    </button>
                    <button
                      onClick={() => void runWrapped('observe', () => onObserve({ scope: 'full', runVision: false }))}
                      className="px-3.5 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg cursor-pointer"
                    >
                      Retry Observe
                    </button>
                  </div>
                </div>
              )}
            </div>

            {selectedElement && (
              <div className="px-3.5 py-2.5 bg-[#090C12] border border-white/10 rounded-lg text-xs flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate-200">
                  Selected: <strong>{selectedElement.label}</strong> ({selectedElement.type} ·{' '}
                  {selectedElement.source.toUpperCase()})
                </span>
                <span className="font-mono tabular-nums text-slate-400">
                  x={selectedElement.bounds.x} y={selectedElement.bounds.y} {selectedElement.bounds.width}x
                  {selectedElement.bounds.height} · conf {(selectedElement.confidence * 100).toFixed(0)}%
                </span>
              </div>
            )}

            {/* Direct App / Browser / Keyboard Workbench */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-white/8">
              <div className="flex items-center gap-2">
                <input
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://example.com"
                  className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#090C12] border border-white/12 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  onClick={() =>
                    void runWrapped('open_url', () =>
                      onDirectAction('app', { action: 'open_url', target: urlInput.trim() }),
                    )
                  }
                  disabled={busyAction === 'open_url' || !urlInput.trim()}
                  className="px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-100 border border-white/12 rounded-lg flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Globe className="w-3.5 h-3.5 text-cyan-400" />
                  Open URL
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={appCommand}
                  onChange={(e) => setAppCommand(e.target.value)}
                  placeholder="notepad.exe"
                  className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#090C12] border border-white/12 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  onClick={() =>
                    void runWrapped('launch_app', () =>
                      onDirectAction('app', { action: 'launch_app', target: appCommand.trim() }),
                    )
                  }
                  disabled={busyAction === 'launch_app' || !appCommand.trim()}
                  className="px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-100 border border-white/12 rounded-lg whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  Launch App
                </button>
              </div>

              <div className="md:col-span-2 flex items-center gap-2">
                <input
                  value={typeInput}
                  onChange={(e) => setTypeInput(e.target.value)}
                  placeholder="Type text into currently focused safe window..."
                  className="flex-1 min-w-0 px-3 py-2 text-xs bg-[#090C12] border border-white/12 rounded-lg text-slate-100 focus:outline-none focus:border-cyan-500"
                />
                <button
                  onClick={() =>
                    void runWrapped('type_text', () =>
                      onDirectAction('keyboard', { action: 'type_text', text: typeInput }),
                    )
                  }
                  disabled={busyAction === 'type_text' || !typeInput}
                  className="px-3.5 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-100 border border-white/12 rounded-lg whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  Send Keystrokes
                </button>
              </div>
            </div>
          </div>

          {/* Detected Elements & Window List */}
          <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-sm font-semibold text-white">
                Detected UI Elements & Active Windows
              </h3>
              <button
                onClick={handleRefreshWindows}
                className="px-3 py-1.5 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                List Windows
              </button>
            </div>

            {windowsList.length > 0 && (
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {windowsList.map((w) => (
                  <div
                    key={w.handle}
                    className="px-3 py-2 bg-[#090C12] border border-white/8 rounded-lg flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 truncate">
                      <span className="text-white font-medium">{w.title}</span>
                      <span className="text-slate-500 ml-2">({w.processName})</span>
                      {!w.isResponding && (
                        <span className="text-rose-400 ml-2">Not Responding</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() =>
                          void runWrapped('focus', () =>
                            onDirectAction('app', { action: 'focus_window', handle: w.handle, target: w.title }),
                          )
                        }
                        className="px-2 py-1 bg-[#141B28] hover:bg-[#1C2638] text-slate-200 rounded border border-white/10 cursor-pointer"
                      >
                        Focus
                      </button>
                      <button
                        onClick={() =>
                          void runWrapped('min', () =>
                            onDirectAction('app', { action: 'minimize_window', handle: w.handle }),
                          )
                        }
                        className="px-2 py-1 bg-[#141B28] hover:bg-[#1C2638] text-slate-300 rounded border border-white/10 cursor-pointer"
                      >
                        Min
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {snapshot?.elements && snapshot.elements.length > 0 ? (
              <div className="max-h-56 overflow-y-auto divide-y divide-white/8 border border-white/8 rounded-lg bg-[#090C12]">
                {snapshot.elements.slice(0, 30).map((el) => (
                  <div
                    key={el.id}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs hover:bg-white/4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-slate-100 font-medium truncate">{el.label}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {el.source.toUpperCase()} · {el.type} · ({el.bounds.x},{el.bounds.y}) ·{' '}
                        {(el.confidence * 100).toFixed(0)}%
                      </div>
                    </div>
                    <button
                      onClick={() => handleClickElement(el)}
                      className="px-2.5 py-1 bg-[#141B28] hover:bg-[#1C2638] text-cyan-300 border border-white/10 rounded flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <MousePointerClick className="w-3 h-3" />
                      Click
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Capture a desktop or browser frame above to inspect clickable UIA, DOM, OCR, and Vision targets.
              </p>
            )}
          </div>
        </div>

        {/* Right 5 Cols: Task Orchestrator, Safety Gate, Steps, Recovery & History */}
        <div className="lg:col-span-5 space-y-6">
          <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-4">
            <h2 className="font-display text-base font-semibold text-white">
              Autonomous Computer-Use Agent
            </h2>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!goalInput.trim()) return;
                const g = goalInput.trim();
                setGoalInput('');
                void runWrapped('start_task', () => onStartTask(g));
              }}
              className="space-y-3"
            >
              <textarea
                rows={3}
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                placeholder="Describe a desktop or multi-app workflow (e.g., Open Notepad, write release notes, and verify saved file)..."
                className="w-full px-3.5 py-2.5 text-sm bg-[#090C12] border border-white/12 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="submit"
                  disabled={!goalInput.trim() || busyAction === 'start_task' || stopped}
                  className="px-4 py-2 text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 rounded-lg whitespace-nowrap cursor-pointer disabled:opacity-45"
                >
                  {busyAction === 'start_task' ? 'Starting...' : 'Run Autonomous Task'}
                </button>
                {activeTask?.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => void runWrapped('pause', () => onPauseTask(activeTask.id))}
                    className="px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-slate-200 border border-white/12 rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </button>
                )}
                {activeTask?.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => void runWrapped('resume', () => onResumeTask(activeTask.id))}
                    className="px-3 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Resume
                  </button>
                )}
              </div>
            </form>

            <div className="space-y-1.5 pt-2 border-t border-white/8">
              <div className="text-[11px] font-medium text-slate-400">Example workflows</div>
              {SAMPLE_WORKFLOWS.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setGoalInput(sample)}
                  className="w-full text-left px-2.5 py-1.5 text-xs text-slate-300 hover:text-white bg-[#090C12] hover:bg-[#141B28] border border-white/8 rounded-lg truncate cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>

          {/* Pending Safety Approval Gate */}
          {activeTask?.pendingApproval && activeTask.pendingApproval.status === 'pending' && (
            <div className="p-5 bg-[#15130E] border border-amber-500/45 rounded-xl space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="font-display text-sm font-semibold text-white">
                    Safety Approval Required
                  </h3>
                  <p className="text-xs text-amber-200">
                    {activeTask.pendingApproval.summary}
                  </p>
                  <div className="text-[11px] text-slate-400 space-y-0.5 pt-1">
                    <div>Category: {activeTask.pendingApproval.safety.category.replace(/_/g, ' ')}</div>
                    {activeTask.pendingApproval.targetWindow && (
                      <div>Target Window: {activeTask.pendingApproval.targetWindow}</div>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  onClick={() =>
                    void runWrapped('approve', () =>
                      onApproveTask(activeTask.id, true, false),
                    )
                  }
                  className="px-3.5 py-2 text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg cursor-pointer"
                >
                  Approve Step
                </button>
                <button
                  onClick={() =>
                    void runWrapped('approve_all', () =>
                      onApproveTask(activeTask.id, true, true),
                    )
                  }
                  className="px-3 py-2 text-xs font-medium bg-[#141B28] hover:bg-[#1C2638] text-amber-200 border border-amber-500/35 rounded-lg cursor-pointer"
                >
                  Approve for This Task
                </button>
                <button
                  onClick={() =>
                    void runWrapped('reject', () =>
                      onApproveTask(activeTask.id, false, false),
                    )
                  }
                  className="px-3 py-2 text-xs font-medium bg-rose-600/20 hover:bg-rose-600/35 text-rose-200 border border-rose-500/35 rounded-lg cursor-pointer"
                >
                  Reject & Stop
                </button>
              </div>
            </div>
          )}

          {/* Active Task Steps & Ultron Recovery Log */}
          {activeTask && (
            <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-white">
                  Current Execution Trace
                </h3>
                <span className="text-xs font-mono text-cyan-300">
                  {activeTask.status.toUpperCase()} · {activeTask.phase}
                </span>
              </div>

              <div className="text-xs text-slate-300">
                {activeTask.goal}
              </div>

              {activeTask.steps.length > 0 ? (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {activeTask.steps.map((s) => (
                    <div
                      key={s.id}
                      className="px-3 py-2 bg-[#090C12] border border-white/8 rounded-lg space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-100">
                          {s.index}. {s.title}
                        </span>
                        <span
                          className={`font-mono text-[11px] ${
                            s.status === 'completed'
                              ? 'text-emerald-400'
                              : s.status === 'failed'
                                ? 'text-rose-400'
                                : s.status === 'awaiting_approval'
                                  ? 'text-amber-400'
                                  : 'text-cyan-400'
                          }`}
                        >
                          {s.status}
                        </span>
                      </div>
                      {s.verificationSummary && (
                        <div className="text-[11px] text-slate-400">{s.verificationSummary}</div>
                      )}
                      {s.error && (
                        <div className="text-[11px] text-rose-300">{s.error}</div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">Observing workspace and planning first step...</p>
              )}

              {activeTask.outcomeSummary && (
                <div className="px-3 py-2 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-xs text-emerald-200 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                  <span>{activeTask.outcomeSummary}</span>
                </div>
              )}

              {activeTask.error && (
                <div className="px-3 py-2 bg-rose-500/10 border border-rose-500/30 rounded-lg text-xs text-rose-200">
                  {activeTask.error}
                </div>
              )}

              {activeTask.recoveryLog.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-white/8">
                  <div className="text-xs font-medium text-amber-300 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5" />
                    Ultron Recovery Events ({activeTask.recoveryLog.length})
                  </div>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {activeTask.recoveryLog.map((rec) => (
                      <div
                        key={rec.id}
                        className="px-3 py-2 bg-[#090C12] border border-white/8 rounded-lg text-[11px] space-y-0.5"
                      >
                        <div className="text-slate-200 font-medium">
                          {rec.failureKind} · Attempt {rec.attempt}/{rec.maxAttempts} ·{' '}
                          {rec.recovered ? 'Recovered' : 'Halted'}
                        </div>
                        <div className="text-slate-400">{rec.strategyApplied}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Task Memory & History */}
          <div className="p-5 bg-[#0E131D] border border-white/10 rounded-xl space-y-3">
            <h3 className="font-display text-sm font-semibold text-white">
              Desktop Task History
            </h3>
            {persistedTasks.length === 0 ? (
              <p className="text-xs text-slate-500">
                Completed and interrupted desktop tasks will appear here for audit and resumption.
              </p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {persistedTasks.map((t) => (
                  <div
                    key={t.id}
                    className="px-3 py-2.5 bg-[#090C12] border border-white/8 rounded-lg flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-slate-100 font-medium truncate">{t.goal}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {t.status} · {t.activeWindowTitle || t.activeApp || 'Workspace'} ·{' '}
                        {new Date(t.updatedAt).toLocaleTimeString()}
                      </div>
                      {t.outcomeSummary && (
                        <div className="text-[11px] text-emerald-300/90 line-clamp-2">
                          {t.outcomeSummary}
                        </div>
                      )}
                      {t.error && (
                        <div className="text-[11px] text-rose-300/90 line-clamp-2">{t.error}</div>
                      )}
                    </div>
                    <button
                      onClick={() => void onDeletePersistedTask(t.id)}
                      title="Delete task record"
                      className="text-slate-500 hover:text-rose-400 p-1 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
