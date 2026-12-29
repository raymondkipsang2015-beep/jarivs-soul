import { EventEmitter } from 'node:events';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import {
  checkpointStepFinish,
  checkpointStepStart,
  checkpointTaskFinish,
  checkpointTaskStart,
} from './restartRecovery';
import { classifyResponsiveness } from './freezeRecovery';
import {
  classifyTaskComplexity,
  generateUnifiedContent,
  hasAnyAiProviderConfigured,
  safeParseAiJson,
} from '../aiProviderRouter';
import {
  AppControlParams,
  BrowserContextState,
  DesktopApprovalRequest,
  DesktopRuntimeStatus,
  DesktopTaskRecord,
  DesktopTaskStep,
  DesktopTransportCapabilities,
  KeyboardActionParams,
  MouseActionParams,
  PageReadingProgress,
  PerceptionSnapshot,
  ResearchEvidenceEntry,
  ScrollMode,
} from '../../shared/desktopTypes';
import {
  electronBridgeClient,
  getLatestBrowserVisionFrame,
  getRegisteredBridgeMeta,
  isElectronBridgeConnected,
} from './electronBridgeClient';
import {
  desktopEmergencyStop,
  serializedInputQueue,
  validateInputFocus,
  validateWindowFocus,
} from './inputQueue';
import {
  computePageReadingDelta,
  getLatestPerceptionSnapshot,
  imageToVirtualScreenCoords,
  observeDesktop,
  resolveElementClickCenter,
} from './perceptionEngine';
import { detectChromiumExecutable, playwrightDriver } from './playwrightDriver';
import {
  classifyDesktopActionSafety,
  sanitizeTaskTextForPersistence,
} from './safetyGate';
import { classifyDesktopFailure, runUltronRecovery } from './ultronRecovery';
import { appCatalogue } from './appCatalogue';
import { getLatestLaunchTelemetry, getRecentLaunchTelemetry } from './launchMetrics';
import {
  runAiGuiAppLaunch,
  smartLaunchAnyInstalledApp,
  subscribeLaunchTelemetry,
} from './guiToolRegistry';
import { orbStateController } from '../orbStateController';

const MAX_AGENT_STEPS = 40;
const MAX_RECOVERY_ATTEMPTS_PER_STEP = 3;
const MAX_STORED_DESKTOP_TASKS = 40;

export const desktopEvents = new EventEmitter();
const desktopTasksStore = new Map<string, DesktopTaskRecord>();
let activeTaskId: string | null = null;

function pruneDesktopTasksStore() {
  if (desktopTasksStore.size <= MAX_STORED_DESKTOP_TASKS) return;
  const entries = Array.from(desktopTasksStore.values()).sort((a, b) =>
    a.updatedAt.localeCompare(b.updatedAt),
  );
  for (const item of entries) {
    if (desktopTasksStore.size <= MAX_STORED_DESKTOP_TASKS) break;
    if (
      item.id === activeTaskId ||
      item.status === 'running' ||
      item.status === 'awaiting_approval' ||
      item.status === 'paused'
    ) {
      continue;
    }
    desktopTasksStore.delete(item.id);
    autoApprovedTasks.delete(item.id);
  }
}

subscribeLaunchTelemetry(() => {
  emitStatusUpdate(activeTaskId ? desktopTasksStore.get(activeTaskId) || undefined : undefined);
});

// Wire Emergency Stop release hook into Electron bridge if connected
serializedInputQueue.setReleaseHook(async () => {
  if (isElectronBridgeConnected()) {
    await electronBridgeClient.emergencyStop(desktopEmergencyStop.getReason());
  }
});

const approvalWaiters = new Map<
  string,
  {
    resolve: (decision: { approved: boolean; approveAllSafeForTask?: boolean }) => void;
    reject: (err: Error) => void;
  }
>();

const pauseWaiters = new Map<string, () => void>();
const autoApprovedTasks = new Set<string>();

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function getDesktopCapabilities(): DesktopTransportCapabilities {
  const electronConnected = isElectronBridgeConnected();
  const bridgeMeta = getRegisteredBridgeMeta();
  const pwStatus = playwrightDriver.getStatus();
  const browserVisionAvailable = Boolean(getLatestBrowserVisionFrame());
  const isWin = process.platform === 'win32' || bridgeMeta?.platform === 'win32';
  const notes: string[] = [];

  if (electronConnected && isWin) {
    notes.push('Windows Electron Native Bridge connected (Full Win32 mouse/keyboard + Warm UIA + desktopCapturer).');
  } else if (electronConnected) {
    notes.push(`Electron shell connected on ${bridgeMeta?.platform || process.platform}; Win32 native drivers activate on Windows.`);
  } else {
    notes.push('Web Preview Mode: Connect the Electron Windows app on your laptop for native OS mouse/keyboard/UIA control.');
  }

  if (pwStatus.available) {
    notes.push(`Playwright DOM fallback ready (${pwStatus.executablePath}).`);
  } else {
    notes.push('No headless Chromium/Edge binary found on host for Playwright DOM fallback.');
  }

  if (browserVisionAvailable) {
    notes.push('Browser Screen Vision stream active.');
  }

  return {
    platform: bridgeMeta?.platform || process.platform,
    electronConnected,
    windowsNativeAvailable: electronConnected && isWin,
    uiaAvailable: electronConnected && isWin,
    mouseKeyboardAvailable: electronConnected && isWin,
    multiMonitorAvailable: electronConnected,
    playwrightAvailable: pwStatus.available,
    playwrightBrowserPath: pwStatus.executablePath,
    tesseractOcrAvailable: true,
    browserVisionAvailable,
    emergencyStopHotkey: bridgeMeta?.emergencyStopHotkey || 'CommandOrControl+Alt+Backspace',
    notes,
  };
}

export function getDesktopRuntimeStatus(): DesktopRuntimeStatus {
  const activeTask = activeTaskId ? desktopTasksStore.get(activeTaskId) || null : null;
  const recentTasks = Array.from(desktopTasksStore.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12);
  const snap = getLatestPerceptionSnapshot();

  return {
    capabilities: getDesktopCapabilities(),
    emergencyStopped: desktopEmergencyStop.isStopped(),
    emergencyStopReason: desktopEmergencyStop.getReason(),
    inputQueueDepth: serializedInputQueue.getDepth(),
    activeInputAction: serializedInputQueue.getActiveLabel(),
    activeTask,
    recentTasks,
    latestLaunchTelemetry: getLatestLaunchTelemetry(),
    recentLaunchTelemetry: getRecentLaunchTelemetry(12),
    appCatalogueCount: appCatalogue.count(),
    latestSnapshotMeta: snap
      ? {
          id: snap.id,
          capture: snap.capture,
          activeWindow: snap.activeWindow,
          windowsCount: snap.windows.length,
          elementsCount: snap.elements.length,
          elements: snap.elements.slice(0, 40),
          ocrTextSummary: snap.ocrTextSummary,
          imageDataUrl: snap.imageDataUrl,
          transportUsed: snap.transportUsed,
          focusedControl: snap.focusedControl,
          browserContexts: snap.browserContexts,
        }
      : null,
  };
}

function emitStatusUpdate(task?: DesktopTaskRecord, voiceDigest?: string): void {
  desktopEvents.emit('update', {
    status: getDesktopRuntimeStatus(),
    task,
    voiceDigest,
    timestamp: new Date().toISOString(),
  });
}

export function triggerGlobalEmergencyStop(reason = 'Emergency Stop clicked by user'): DesktopRuntimeStatus {
  desktopEmergencyStop.trigger(reason);
  if (activeTaskId) {
    const t = desktopTasksStore.get(activeTaskId);
    if (t && (t.status === 'running' || t.status === 'awaiting_approval' || t.status === 'paused')) {
      t.status = 'aborted';
      t.phase = 'aborted';
      t.error = reason;
      t.updatedAt = new Date().toISOString();
      if (t.pendingApproval) {
        t.pendingApproval.status = 'rejected';
        t.pendingApproval.resolvedAt = t.updatedAt;
      }
      orbStateController.handleEvent({
        type: 'desktop:action-cancelled',
        operationId: t.id,
        reason,
      });
      const waiter = approvalWaiters.get(t.id);
      if (waiter) {
        approvalWaiters.delete(t.id);
        waiter.reject(new Error(reason));
      }
      const pWaiter = pauseWaiters.get(t.id);
      if (pWaiter) {
        pauseWaiters.delete(t.id);
        pWaiter();
      }
    }
  }
  const status = getDesktopRuntimeStatus();
  emitStatusUpdate(status.activeTask || undefined, `Emergency stop activated: ${reason}`);
  return status;
}

export function resetGlobalEmergencyStop(): DesktopRuntimeStatus {
  desktopEmergencyStop.reset();
  const status = getDesktopRuntimeStatus();
  emitStatusUpdate(status.activeTask || undefined);
  return status;
}

async function ensureFreshObservation(
  ai: GoogleGenAI | null,
  objective?: string,
  runVision = true,
  runOcr: boolean = true,
): Promise<PerceptionSnapshot | null> {
  try {
    return await observeDesktop(ai, {
      scope: 'full',
      runOcr,
      runVision: Boolean((ai || hasAnyAiProviderConfigured()) && runVision),
      objective,
    });
  } catch {
    return getLatestPerceptionSnapshot();
  }
}

function resolveScrollDeltas(mode?: ScrollMode, deltaX?: number, deltaY?: number): {
  key?: string;
  deltaX: number;
  deltaY: number;
} {
  if (mode === 'page_down') return { key: 'pagedown', deltaX: 0, deltaY: 0 };
  if (mode === 'page_up') return { key: 'pageup', deltaX: 0, deltaY: 0 };
  if (mode === 'home') return { key: 'home', deltaX: 0, deltaY: 0 };
  if (mode === 'end') return { key: 'end', deltaX: 0, deltaY: 0 };
  if (mode === 'small_down') return { deltaX: 0, deltaY: -3 };
  if (mode === 'small_up') return { deltaX: 0, deltaY: 3 };
  if (mode === 'large_down') return { deltaX: 0, deltaY: -8 };
  if (mode === 'large_up') return { deltaX: 0, deltaY: 8 };
  if (mode === 'horizontal_right') return { deltaX: 5, deltaY: 0 };
  if (mode === 'horizontal_left') return { deltaX: -5, deltaY: 0 };
  return {
    deltaX: deltaX ?? 0,
    deltaY: deltaY ?? -5,
  };
}

export async function executeDirectMouseAction(
  ai: GoogleGenAI | null,
  params: MouseActionParams,
  options?: { skipApprovalCheck?: boolean; taskId?: string; stepId?: string },
): Promise<{ ok: boolean; detail: string; beforeHash?: string; afterHash?: string; cursor?: { x: number; y: number } }> {
  const beforeSnap = await ensureFreshObservation(ai, params.targetLabel, false, false);

  const safety = classifyDesktopActionSafety({
    actionType: `mouse_${params.action}`,
    targetLabel: params.targetLabel,
    windowTitle: beforeSnap?.activeWindow?.title,
    processName: beforeSnap?.activeWindow?.processName,
  });

  if (safety.requiresApproval && !options?.skipApprovalCheck) {
    throw new Error(`Approval required (${safety.category}): ${safety.reason}`);
  }

  const directOpId = makeId('dmouse');
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: directOpId,
    label: `Mouse ${params.action}`,
    detail: params.targetLabel || params.expectedWindowTitle,
  });

  try {
    const res = await serializedInputQueue.enqueue(`Mouse ${params.action}`, async () => {
      const focus = validateWindowFocus(params.expectedWindowTitle, beforeSnap?.activeWindow || null);
      if (!focus.ok) {
        throw new Error(focus.reason || 'Window focus verification failed.');
      }

      let x = params.x;
      let y = params.y;
      if ((x === undefined || y === undefined) && (params.targetElementId || params.targetLabel) && beforeSnap) {
        const resolved = resolveElementClickCenter(beforeSnap.elements, {
          elementId: params.targetElementId,
          label: params.targetLabel,
        });
        if (!resolved) {
          throw new Error(
            `Element not found: unable to locate "${params.targetLabel || params.targetElementId}" on screen without guessing coordinates.`,
          );
        }
        x = resolved.x;
        y = resolved.y;
      }

      let toX = params.toX;
      let toY = params.toY;
      if (
        params.action === 'drag_drop' &&
        (toX === undefined || toY === undefined) &&
        (params.toElementId || params.toElementLabel) &&
        beforeSnap
      ) {
        const resolvedDest = resolveElementClickCenter(beforeSnap.elements, {
          elementId: params.toElementId,
          label: params.toElementLabel,
        });
        if (!resolvedDest) {
          throw new Error(
            `Drag destination element not found: unable to locate "${params.toElementLabel || params.toElementId}".`,
          );
        }
        toX = resolvedDest.x;
        toY = resolvedDest.y;
      }

      if (params.action === 'drag_drop' && (x === undefined || y === undefined || toX === undefined || toY === undefined)) {
        throw new Error('Drag and drop requires valid source and destination coordinates or UI elements.');
      }

      if (params.action !== 'scroll' && params.action !== 'mouse_up' && (x === undefined || y === undefined)) {
        throw new Error('Verified target coordinates or a matching visible UI element are required.');
      }

      let cursor: { x: number; y: number } | undefined;

      if (isElectronBridgeConnected()) {
        if (params.action === 'scroll') {
          const scrollSpec = resolveScrollDeltas(params.scrollMode, params.deltaX, params.deltaY);
          const mapped =
            x !== undefined && y !== undefined
              ? imageToVirtualScreenCoords(x, y, beforeSnap?.capture)
              : { x: undefined, y: undefined };
          if (mapped.x !== undefined && mapped.y !== undefined) {
            await electronBridgeClient.mouseAction({ action: 'move', x: mapped.x, y: mapped.y, smooth: false });
          }
          if (scrollSpec.key) {
            await electronBridgeClient.keyboardAction({ action: 'press_key', key: scrollSpec.key });
          } else {
            const resScroll = await electronBridgeClient.mouseAction({
              action: 'scroll',
              x: mapped.x,
              y: mapped.y,
              deltaX: scrollSpec.deltaX,
              deltaY: scrollSpec.deltaY,
            });
            cursor = resScroll.cursor;
          }
        } else {
          const mapped =
            x !== undefined && y !== undefined
              ? imageToVirtualScreenCoords(x, y, beforeSnap?.capture)
              : { x, y };
          const mappedTo =
            toX !== undefined && toY !== undefined
              ? imageToVirtualScreenCoords(toX, toY, beforeSnap?.capture)
              : { x: toX, y: toY };
          const resMouse = await electronBridgeClient.mouseAction({
            ...params,
            x: mapped.x,
            y: mapped.y,
            toX: mappedTo.x,
            toY: mappedTo.y,
          });
          cursor = resMouse.cursor;
        }
      } else if (playwrightDriver.hasActivePage() || detectChromiumExecutable()) {
        if (params.action === 'scroll') {
          const scrollSpec = resolveScrollDeltas(params.scrollMode, params.deltaX, params.deltaY);
          if (scrollSpec.key) {
            await playwrightDriver.pressKey(
              scrollSpec.key === 'pagedown'
                ? 'PageDown'
                : scrollSpec.key === 'pageup'
                  ? 'PageUp'
                  : scrollSpec.key === 'home'
                    ? 'Home'
                    : 'End',
            );
          } else {
            await playwrightDriver.scroll(scrollSpec.deltaX * 40, -scrollSpec.deltaY * 60);
          }
        } else if (x !== undefined && y !== undefined) {
          const clicks = params.action === 'double_click' ? 2 : 1;
          const btn = params.action === 'right_click' ? 'right' : params.button || 'left';
          await playwrightDriver.click(x, y, btn, clicks);
          cursor = { x, y };
        }
      } else {
        throw new Error(
          'No OS or browser input driver connected. Launch JARVIS-SOUL via Electron on Windows to control desktop mouse input.',
        );
      }

      await new Promise((r) => setTimeout(r, 150));
      const afterSnap = await ensureFreshObservation(ai, params.targetLabel, false, false);

      return {
        ok: true,
        detail: `Executed ${params.action}${x !== undefined && y !== undefined ? ` at (${x}, ${y})` : ''}${params.scrollMode ? ` [${params.scrollMode}]` : ''}`,
        beforeHash: beforeSnap?.capture.frameHash,
        afterHash: afterSnap?.capture.frameHash,
        cursor,
      };
    });
    orbStateController.handleEvent({
      type: 'desktop:action-completed',
      operationId: directOpId,
      detail: res.detail,
    });
    return res;
  } catch (err) {
    if (desktopEmergencyStop.isStopped()) {
      orbStateController.handleEvent({
        type: 'desktop:action-cancelled',
        operationId: directOpId,
        reason: desktopEmergencyStop.getReason(),
      });
    } else {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: directOpId,
        error: err instanceof Error ? err.message : String(err),
        emitError: !options?.taskId,
      });
    }
    throw err;
  }
}

export async function executeDirectKeyboardAction(
  ai: GoogleGenAI | null,
  params: KeyboardActionParams,
  options?: { skipApprovalCheck?: boolean; taskId?: string },
): Promise<{ ok: boolean; detail: string; beforeHash?: string; afterHash?: string }> {
  const beforeSnap = await ensureFreshObservation(ai, undefined, false, false);

  const safety = classifyDesktopActionSafety({
    actionType: `keyboard_${params.action}`,
    windowTitle: beforeSnap?.activeWindow?.title,
    processName: beforeSnap?.activeWindow?.processName,
    text: params.text,
    keys: params.keys,
    isSensitive: params.isSensitive,
  });

  if (safety.requiresApproval && !options?.skipApprovalCheck) {
    throw new Error(`Approval required (${safety.category}): ${safety.reason}`);
  }

  const directOpId = makeId('dkb');
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: directOpId,
    label: `Keyboard ${params.action}`,
    detail: params.expectedWindowTitle || beforeSnap?.activeWindow?.title,
  });

  try {
    const res = await serializedInputQueue.enqueue(`Keyboard ${params.action}`, async () => {
      let focusedControl = beforeSnap?.focusedControl || null;
      if (isElectronBridgeConnected() && !focusedControl) {
        focusedControl = await electronBridgeClient.inspectFocusedControl().catch(() => null);
      }

      const focus = validateInputFocus({
        expectedWindowTitle: params.expectedWindowTitle,
        requireEditableFocus: params.requireEditableFocus,
        expectedControlType: params.expectedControlType,
        activeWindow: beforeSnap?.activeWindow || null,
        focusedControl,
      });
      if (!focus.ok) {
        throw new Error(focus.reason || 'Window/control focus verification failed before typing.');
      }

      if (isElectronBridgeConnected()) {
        const shouldFastPaste =
          params.action === 'paste_text' ||
          (params.action === 'type_text' &&
            typeof params.text === 'string' &&
            (params.text.length > 120 || params.text.includes('\n')));
        if (shouldFastPaste && typeof params.text === 'string') {
          await electronBridgeClient.keyboardAction({
            ...params,
            action: 'paste_text',
            restoreClipboard: params.restoreClipboard ?? true,
          });
        } else {
          await electronBridgeClient.keyboardAction(params);
        }
      } else if (playwrightDriver.hasActivePage() || detectChromiumExecutable()) {
        if (params.action === 'type_text' && params.text) {
          await playwrightDriver.typeText(params.text);
        } else if (params.action === 'type_and_enter' && params.text) {
          await playwrightDriver.typeText(params.text);
          await playwrightDriver.pressKey('Enter');
        } else if (params.action === 'press_key' && params.key) {
          await playwrightDriver.pressKey(params.key);
        } else if (params.action === 'hotkey' && params.keys?.length) {
          await playwrightDriver.pressKey(params.keys.join('+'));
        }
      } else {
        throw new Error(
          'No OS or browser keyboard driver connected. Launch JARVIS-SOUL via Electron on Windows to type or send shortcuts.',
        );
      }

      await new Promise((r) => setTimeout(r, 140));
      const afterSnap = await ensureFreshObservation(ai, undefined, false, false);

      return {
        ok: true,
        detail: `Executed keyboard ${params.action}`,
        beforeHash: beforeSnap?.capture.frameHash,
        afterHash: afterSnap?.capture.frameHash,
      };
    });
    orbStateController.handleEvent({
      type: 'desktop:action-completed',
      operationId: directOpId,
      detail: res.detail,
    });
    return res;
  } catch (err) {
    if (desktopEmergencyStop.isStopped()) {
      orbStateController.handleEvent({
        type: 'desktop:action-cancelled',
        operationId: directOpId,
        reason: desktopEmergencyStop.getReason(),
      });
    } else {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: directOpId,
        error: err instanceof Error ? err.message : String(err),
        emitError: !options?.taskId,
      });
    }
    throw err;
  }
}

export async function executeAppControl(
  params: AppControlParams,
  options?: { skipApprovalCheck?: boolean; ai?: GoogleGenAI | null },
): Promise<unknown> {
  const safety = classifyDesktopActionSafety({
    actionType: `app_${params.action}`,
    command: params.target,
    url: params.action === 'open_url' ? params.target : undefined,
  });

  if (safety.requiresApproval && !options?.skipApprovalCheck) {
    throw new Error(`Approval required (${safety.category}): ${safety.reason}`);
  }

  if (params.action === 'launch_app') {
    if (!params.target || !params.target.trim()) {
      throw new Error('launch_app requires a target application name.');
    }
    const telemetry = await runAiGuiAppLaunch(options?.ai || null, params.target.trim());
    if (telemetry.status === 'failed' || telemetry.status === 'aborted') {
      throw new Error(telemetry.error || telemetry.evidence || `GUI launch failed for ${params.target}`);
    }
    return telemetry;
  }

  if (isElectronBridgeConnected()) {
    if (params.action === 'list_apps') {
      const apps = await electronBridgeClient.listApps();
      appCatalogue.syncInstalledHints(apps);
      return apps;
    }
    if (params.action === 'list_windows') return electronBridgeClient.listWindows();

    const appOpId = makeId('dapp');
    orbStateController.handleEvent({
      type: 'desktop:action-started',
      operationId: appOpId,
      label: `Window ${params.action.replace(/_/g, ' ')}`,
      detail: params.target || params.handle,
    });
    try {
      const out = await serializedInputQueue.enqueue(`App ${params.action} ${params.target || ''}`, () =>
        electronBridgeClient.appControl(params),
      );
      orbStateController.handleEvent({
        type: 'desktop:action-completed',
        operationId: appOpId,
      });
      return out;
    } catch (err) {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: appOpId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  if (params.action === 'open_url' && params.target && detectChromiumExecutable()) {
    const urlOpId = makeId('durl');
    orbStateController.handleEvent({
      type: 'desktop:action-started',
      operationId: urlOpId,
      label: 'Opening URL',
      detail: params.target,
    });
    try {
      const out = await serializedInputQueue.enqueue(`Playwright open URL ${params.target}`, () =>
        playwrightDriver.openUrl(params.target!),
      );
      orbStateController.handleEvent({ type: 'desktop:action-completed', operationId: urlOpId });
      return out;
    } catch (err) {
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: urlOpId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  if (params.action === 'list_windows') {
    const snap = getLatestPerceptionSnapshot();
    return snap?.windows || [];
  }

  if (params.action === 'list_apps') {
    return [];
  }

  throw new Error(
    `Cannot execute "${params.action}" in web preview without Windows Electron shell or local Chromium.`,
  );
}

function inferBrowserContextsFromSnapshot(snapshot: PerceptionSnapshot | null): BrowserContextState[] {
  if (!snapshot) return [];
  if (snapshot.browserContexts && snapshot.browserContexts.length > 0) {
    return snapshot.browserContexts;
  }
  const nowIso = new Date().toISOString();
  const out: BrowserContextState[] = [];
  for (const w of snapshot.windows) {
    const p = (w.processName || '').toLowerCase();
    const browser = p.includes('edge') || p === 'msedge'
      ? 'edge'
      : p === 'chrome'
        ? 'chrome'
        : p === 'firefox'
          ? 'firefox'
          : null;
    if (!browser) continue;
    out.push({
      handle: w.handle,
      browser,
      windowTitle: w.title,
      processName: w.processName,
      activeTabTitle: w.title,
      activeUrl: '',
      tabs: [],
      lastActiveAt: nowIso,
    });
  }
  return out;
}

function updateTaskReadingProgress(
  task: DesktopTaskRecord,
  snapshot: PerceptionSnapshot | null,
  incrementScroll = false,
  atTop?: boolean,
  atBottom?: boolean,
): string[] {
  if (!snapshot) return [];
  const contexts = inferBrowserContextsFromSnapshot(snapshot);
  task.browserContexts = contexts;

  const activeWin = snapshot.activeWindow;
  if (!activeWin) return [];

  const matchedCtx = contexts.find((c) => c.handle === activeWin.handle) || contexts[0];
  const browser = matchedCtx?.browser || activeWin.processName || 'desktop';
  const tabTitle = matchedCtx?.activeTabTitle || activeWin.title;
  const url = matchedCtx?.activeUrl || '';
  const key = `${activeWin.handle}::${url || tabTitle}`;

  const existingList = task.readingProgress || [];
  const prev = existingList.find((p) => p.key === key);
  const { progress, newlyUncoveredLines } = computePageReadingDelta(
    prev,
    {
      browser,
      windowHandle: activeWin.handle,
      tabTitle,
      url,
      incrementScroll,
      atTop,
      atBottom,
    },
    snapshot.ocrTextSummary || '',
  );

  const nextList = existingList.filter((p) => p.key !== key);
  nextList.unshift(progress);
  task.readingProgress = nextList.slice(0, 12);
  return newlyUncoveredLines;
}

async function focusSpecificBrowserWindow(
  targetBrowser: string | undefined,
  snapshot: PerceptionSnapshot | null,
): Promise<BrowserContextState | null> {
  const contexts = inferBrowserContextsFromSnapshot(snapshot);
  if (contexts.length === 0) return null;
  const want = (targetBrowser || '').trim().toLowerCase();
  const matched =
    (want
      ? contexts.find(
          (c) =>
            c.browser.toLowerCase().includes(want) ||
            c.windowTitle.toLowerCase().includes(want) ||
            c.processName.toLowerCase().includes(want),
        )
      : undefined) ||
    contexts.find((c) => c.handle === snapshot?.activeWindow?.handle) ||
    contexts[0];

  if (matched) {
    await executeAppControl(
      { action: 'focus_window', handle: matched.handle, target: matched.windowTitle },
      { skipApprovalCheck: true },
    );
    await new Promise((r) => setTimeout(r, 90));
  }
  return matched || null;
}

async function navigateBrowserAddressBarGui(
  ai: GoogleGenAI | null,
  url: string,
  targetBrowser: string | undefined,
  snapshot: PerceptionSnapshot | null,
): Promise<string> {
  const parsed = new URL(url.startsWith('http://') || url.startsWith('https://') ? url : `https://${url}`);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted.');
  }

  if (!isElectronBridgeConnected()) {
    if (detectChromiumExecutable()) {
      const res = await playwrightDriver.openUrl(parsed.toString());
      return `Navigated headless browser to ${res.url} (${res.title})`;
    }
    throw new Error('No browser automation bridge connected.');
  }

  const browserCtx = await focusSpecificBrowserWindow(targetBrowser, snapshot);
  if (!browserCtx) {
    throw new Error(
      targetBrowser
        ? `Target browser "${targetBrowser}" is not open. Launch "${targetBrowser}" via Windows Start Menu first.`
        : 'No open browser window detected. Launch Microsoft Edge or Google Chrome via Start Menu first.',
    );
  }

  await serializedInputQueue.enqueue(`Browser Ctrl+L address bar (${browserCtx.browser})`, () =>
    electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'l'] }),
  );
  await new Promise((r) => setTimeout(r, 90));

  await serializedInputQueue.enqueue(`Browser navigate ${parsed.toString()}`, () =>
    electronBridgeClient.keyboardAction({ action: 'type_and_enter', text: parsed.toString() }),
  );
  await new Promise((r) => setTimeout(r, 950));
  return `Navigated ${browserCtx.browser} ("${browserCtx.windowTitle}") visibly via Ctrl+L to ${parsed.toString()}`;
}

export type PlannedActionType =
  | 'observe'
  | 'launch_app'
  | 'focus_window'
  | 'open_url'
  | 'browser_navigate'
  | 'browser_search_bing'
  | 'browser_new_tab'
  | 'browser_switch_tab'
  | 'browser_close_tab'
  | 'browser_open_link_new_tab'
  | 'mouse_hover'
  | 'mouse_click'
  | 'mouse_double_click'
  | 'mouse_right_click'
  | 'mouse_down'
  | 'mouse_up'
  | 'mouse_drag_drop'
  | 'mouse_scroll'
  | 'scroll_page'
  | 'type_text'
  | 'press_key'
  | 'hotkey'
  | 'record_research_note'
  | 'read_clipboard'
  | 'write_clipboard'
  | 'wait'
  | 'complete';

interface PlannedNextAction {
  done: boolean;
  summary: string;
  stepTitle: string;
  actionType: PlannedActionType;
  targetAppOrUrl?: string;
  targetBrowser?: string;
  targetTabTitle?: string;
  tabIndex?: number;
  expectedWindowTitle?: string;
  requireEditableFocus?: boolean;
  elementId?: string;
  elementLabel?: string;
  toElementId?: string;
  toElementLabel?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  text?: string;
  key?: string;
  keys?: string[];
  deltaX?: number;
  deltaY?: number;
  scrollMode?: ScrollMode;
  researchKeyPoints?: string[];
  researchExcerpt?: string;
  isSensitive?: boolean;
}

async function planNextDesktopStep(
  ai: GoogleGenAI | null,
  task: DesktopTaskRecord,
  snapshot: PerceptionSnapshot | null,
  antiSpinNotice?: string,
): Promise<PlannedNextAction> {
  const caps = getDesktopCapabilities();
  const schema = {
    type: Type.OBJECT,
    properties: {
      done: { type: Type.BOOLEAN },
      summary: { type: Type.STRING },
      stepTitle: { type: Type.STRING },
      actionType: {
        type: Type.STRING,
        enum: [
          'observe',
          'launch_app',
          'focus_window',
          'open_url',
          'browser_navigate',
          'browser_search_bing',
          'browser_new_tab',
          'browser_switch_tab',
          'browser_close_tab',
          'browser_open_link_new_tab',
          'mouse_hover',
          'mouse_click',
          'mouse_double_click',
          'mouse_right_click',
          'mouse_down',
          'mouse_up',
          'mouse_drag_drop',
          'mouse_scroll',
          'scroll_page',
          'type_text',
          'press_key',
          'hotkey',
          'record_research_note',
          'read_clipboard',
          'write_clipboard',
          'wait',
          'complete',
        ],
      },
      targetAppOrUrl: { type: Type.STRING },
      targetBrowser: { type: Type.STRING },
      targetTabTitle: { type: Type.STRING },
      tabIndex: { type: Type.NUMBER },
      expectedWindowTitle: { type: Type.STRING },
      requireEditableFocus: { type: Type.BOOLEAN },
      elementId: { type: Type.STRING },
      elementLabel: { type: Type.STRING },
      toElementId: { type: Type.STRING },
      toElementLabel: { type: Type.STRING },
      x: { type: Type.NUMBER },
      y: { type: Type.NUMBER },
      toX: { type: Type.NUMBER },
      toY: { type: Type.NUMBER },
      text: { type: Type.STRING },
      key: { type: Type.STRING },
      keys: { type: Type.ARRAY, items: { type: Type.STRING } },
      deltaX: { type: Type.NUMBER },
      deltaY: { type: Type.NUMBER },
      scrollMode: {
        type: Type.STRING,
        enum: [
          'small_down',
          'small_up',
          'large_down',
          'large_up',
          'page_down',
          'page_up',
          'home',
          'end',
          'horizontal_left',
          'horizontal_right',
          'to_element',
        ],
      },
      researchKeyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
      researchExcerpt: { type: Type.STRING },
      isSensitive: { type: Type.BOOLEAN },
    },
    required: ['done', 'summary', 'stepTitle', 'actionType'],
  };

  const completedHistory = task.steps
    .slice(-14)
    .map(
      (s) =>
        `${s.index}. [${s.status}] ${s.title}${s.verificationSummary ? ` -> ${s.verificationSummary}` : ''}${s.error ? ` (Error: ${s.error})` : ''}`,
    )
    .join('\n') || 'None yet.';

  const elementList = snapshot?.elements
    ?.slice(0, 50)
    .map(
      (e) =>
        `${e.id} [${e.source}/${e.type}${e.focused ? '/FOCUSED' : ''}${e.isScrollable ? '/SCROLLABLE' : ''}] "${e.label}" @ (${e.bounds.x},${e.bounds.y},${e.bounds.width}x${e.bounds.height}) conf=${e.confidence.toFixed(2)}`,
    )
    .join('\n') || 'No UI elements extracted yet.';

  const windowList = snapshot?.windows
    ?.slice(0, 15)
    .map((w) => `${w.isForeground ? '* ' : ''}"${w.title}" (${w.processName})`)
    .join('\n') || 'None detected.';

  const browserContextSummary = (task.browserContexts || snapshot?.browserContexts || [])
    .map((b) => {
      const tabStr = b.tabs.length > 0
        ? b.tabs.map((t) => `${t.index}:[${t.isActive ? '*' : ''}${t.title}]`).join(', ')
        : 'tab titles via window';
      return `- ${b.browser.toUpperCase()} handle=${b.handle} url="${b.activeUrl || 'unknown'}" activeTab="${b.activeTabTitle}" tabs=[${tabStr}]`;
    })
    .join('\n') || 'No open Edge/Chrome browser windows.';

  const activeReading = task.readingProgress?.[0];
  const readingSummary = activeReading
    ? `Active page reading progress: ${activeReading.browser} "${activeReading.tabTitle}" (${activeReading.url || 'no-url'}) · scrollSteps=${activeReading.scrollSteps} · uniqueLinesRead=${activeReading.totalUniqueLinesRead}\nNEWLY UNCOVERED LINES ON SCREEN:\n${activeReading.unreadLinesBuffer.slice(0, 18).join('\n') || '(No new lines since last frame — scroll down to read further or switch tabs.)'}`
    : 'No page reading state recorded yet.';

  const researchSummary = (task.researchEvidence || []).length > 0
    ? (task.researchEvidence || [])
        .map(
          (r, i) =>
            `${i + 1}. [${r.browser.toUpperCase()} · ${r.tabTitle} · ${r.url}] points=${r.keyPoints.join('; ')}`,
        )
        .join('\n')
    : 'No research notes saved yet.';

  const focusedCtrl = snapshot?.focusedControl
    ? `FOCUSED CONTROL: type="${snapshot.focusedControl.controlType}" name="${snapshot.focusedControl.name}" hasKeyboardFocus=${snapshot.focusedControl.hasKeyboardFocus} enabled=${snapshot.focusedControl.isEnabled} process="${snapshot.focusedControl.processName}"`
    : 'FOCUSED CONTROL: Unknown';

  const blockingDialog = detectBlockingDialog(snapshot);
  const blockerSummary = blockingDialog
    ? `BLOCKING DIALOG/POPUP DETECTED (${blockingDialog.kind}, autoDismissSafe=${blockingDialog.autoDismissSafe}): ${blockingDialog.reason}\nSafe buttons available: ${
        blockingDialog.safeButtons.map((b) => `"${b.label}" @ (${b.x},${b.y})`).join(', ') || 'None'
      }`
    : '';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (snapshot?.imageDataUrl && snapshot.imageDataUrl.includes(',')) {
    const [hdr, b64] = snapshot.imageDataUrl.split(',');
    const mime = hdr.match(/data:([^;]+);/)?.[1] || 'image/png';
    parts.push({ inlineData: { mimeType: mime, data: b64 } });
  }

  parts.push({
    text: [
      'You are JARVIS-SOUL Desktop Computer-Use Agent (AI Brain + Computer Hands + Computer Eyes) operating in an autonomous OBSERVE -> UNDERSTAND -> PLAN -> ACT -> VERIFY loop.',
      `GOAL: ${task.goal}`,
      `RUNTIME CAPABILITIES: electronConnected=${caps.electronConnected}, windowsNative=${caps.windowsNativeAvailable}, playwrightAvailable=${caps.playwrightAvailable}, browserVision=${caps.browserVisionAvailable}`,
      `ACTIVE WINDOW: ${snapshot?.activeWindow ? `"${snapshot.activeWindow.title}" (${snapshot.activeWindow.processName})` : 'None'}`,
      focusedCtrl,
      blockerSummary,
      `VISIBLE WINDOWS:\n${windowList}`,
      `OPEN BROWSERS & TABS:\n${browserContextSummary}`,
      readingSummary,
      `RESEARCH EVIDENCE LEDGER:\n${researchSummary}`,
      `RECENT STEPS (${task.steps.length}/${MAX_AGENT_STEPS}):\n${completedHistory}`,
      `EXTRACTED UI ELEMENTS:\n${elementList}`,
      snapshot?.ocrTextSummary ? `OCR SCREEN TEXT:\n${snapshot.ocrTextSummary.slice(0, 2200)}` : '',
      antiSpinNotice ? `WARNING: ${antiSpinNotice}` : '',
      '',
      'CRITICAL RULES:',
      '- Operate strictly via visible Windows GUI. For launching apps, ALWAYS use `launch_app` (Windows Start Search GUI + Vision verification).',
      '- Browser separation: Microsoft Edge ("Microsoft Edge") and Google Chrome ("Google Chrome") are browsers; Bing (https://www.bing.com) is a SEARCH WEBSITE, NEVER an application to launch from Start Menu.',
      '- When navigating inside Edge or Chrome, use `browser_navigate` (with `targetBrowser`: "edge" or "chrome") or `browser_search_bing` rather than OS-level shortcuts. Use `browser_new_tab`, `browser_open_link_new_tab`, `browser_switch_tab`, `browser_close_tab` for tabs.',
      '- Before `type_text`, verify an editable input/document is focused (`requireEditableFocus: true`) OR click the target text box first.',
      '- For reading long pages, use `scroll_page` (e.g., `large_down` or `page_down`), inspect `NEWLY UNCOVERED LINES ON SCREEN`, and save source-tagged facts with `record_research_note` before switching tabs/browsers.',
      '- Prefer `elementId` or exact `elementLabel` from EXTRACTED UI ELEMENTS when clicking, hovering (`mouse_hover`), opening links in new tabs, or dragging (`mouse_drag_drop`). Never fabricate facts.',
      '- When the full goal is completed and verified across all requested apps/sources, set `done=true`, `actionType="complete"`, and provide a thorough, honest comparison/summary citing sources from RESEARCH EVIDENCE LEDGER.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  const response = await generateUnifiedContent(ai, {
    model: 'gemini-4-hydrogen',
    taskComplexity: classifyTaskComplexity(task.goal),
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
  });
  const parsed = safeParseAiJson<Partial<PlannedNextAction>>(response.text, {});
  return {
    done: Boolean(parsed.done),
    stepTitle: typeof parsed.stepTitle === 'string' && parsed.stepTitle.trim() ? parsed.stepTitle : (parsed.actionType || 'observe'),
    actionType: parsed.actionType || 'observe',
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    elementId: parsed.elementId,
    elementLabel: parsed.elementLabel,
    toElementId: parsed.toElementId,
    toElementLabel: parsed.toElementLabel,
    x: parsed.x,
    y: parsed.y,
    toX: parsed.toX,
    toY: parsed.toY,
    deltaX: parsed.deltaX,
    deltaY: parsed.deltaY,
    scrollMode: parsed.scrollMode,
    text: parsed.text,
    key: parsed.key,
    keys: parsed.keys,
    targetAppOrUrl: parsed.targetAppOrUrl,
    targetBrowser: parsed.targetBrowser,
    targetTabTitle: parsed.targetTabTitle,
    tabIndex: parsed.tabIndex,
    researchExcerpt: parsed.researchExcerpt,
    researchKeyPoints: parsed.researchKeyPoints,
    expectedWindowTitle: parsed.expectedWindowTitle,
    requireEditableFocus: parsed.requireEditableFocus,
    isSensitive: parsed.isSensitive,
  };
}

async function waitForApprovalOrAbort(
  task: DesktopTaskRecord,
  approval: DesktopApprovalRequest,
): Promise<{ approved: boolean; approveAllSafeForTask?: boolean }> {
  task.status = 'awaiting_approval';
  task.phase = 'await_approval';
  task.pendingApproval = approval;
  task.updatedAt = new Date().toISOString();
  emitStatusUpdate(task, `Waiting for permission: ${approval.summary}`);

  return new Promise((resolve, reject) => {
    approvalWaiters.set(task.id, { resolve, reject });
  });
}

export function resolveDesktopApproval(
  taskId: string,
  decision: { approved: boolean; approveAllSafeForTask?: boolean },
): DesktopTaskRecord {
  const task = desktopTasksStore.get(taskId);
  if (!task) throw new Error('Desktop task not found.');
  if (task.pendingApproval) {
    task.pendingApproval.status = decision.approved ? 'approved' : 'rejected';
    task.pendingApproval.resolvedAt = new Date().toISOString();
  }
  if (decision.approved && decision.approveAllSafeForTask) {
    autoApprovedTasks.add(taskId);
  }
  const waiter = approvalWaiters.get(taskId);
  if (waiter) {
    approvalWaiters.delete(taskId);
    waiter.resolve(decision);
  }
  task.updatedAt = new Date().toISOString();
  emitStatusUpdate(task);
  return task;
}

export function pauseDesktopTask(taskId: string): DesktopTaskRecord {
  const task = desktopTasksStore.get(taskId);
  if (!task) throw new Error('Desktop task not found.');
  if (task.status === 'running') {
    task.status = 'paused';
    task.phase = 'paused';
    task.updatedAt = new Date().toISOString();
    emitStatusUpdate(task, `Paused desktop task: ${task.goal}`);
  }
  return task;
}

export function resumeDesktopTask(taskId: string): DesktopTaskRecord {
  const task = desktopTasksStore.get(taskId);
  if (!task) throw new Error('Desktop task not found.');
  if (task.status === 'paused') {
    task.status = 'running';
    task.phase = 'observe';
    task.updatedAt = new Date().toISOString();
    const pWaiter = pauseWaiters.get(taskId);
    if (pWaiter) {
      pauseWaiters.delete(taskId);
      pWaiter();
    }
    emitStatusUpdate(task, `Resumed desktop task: ${task.goal}`);
  }
  return task;
}

async function waitWhilePaused(task: DesktopTaskRecord): Promise<void> {
  while (task.status === 'paused') {
    if (desktopEmergencyStop.isStopped()) {
      throw new Error(desktopEmergencyStop.getReason() || 'Emergency Stop triggered');
    }
    await new Promise<void>((resolve) => {
      pauseWaiters.set(task.id, resolve);
    });
  }
}

export function startAutonomousDesktopTask(
  ai: GoogleGenAI | null,
  goal: string,
  options?: { preSeededSteps?: DesktopTaskStep[] },
): DesktopTaskRecord {
  if (desktopEmergencyStop.isStopped()) {
    throw new Error('Emergency Stop is latched. Reset Emergency Stop before starting a desktop task.');
  }
  if (activeTaskId) {
    const curr = desktopTasksStore.get(activeTaskId);
    if (curr && (curr.status === 'running' || curr.status === 'awaiting_approval' || curr.status === 'paused')) {
      throw new Error(`A desktop task is already active ("${curr.goal}"). Pause or stop it first.`);
    }
  }

  const now = new Date().toISOString();
  const task: DesktopTaskRecord = {
    id: makeId('dtask'),
    goal: sanitizeTaskTextForPersistence(goal),
    status: 'running',
    phase: 'observe',
    steps: options?.preSeededSteps || [],
    pendingApproval: null,
    recoveryLog: [],
    browserContexts: [],
    readingProgress: [],
    researchEvidence: [],
    createdAt: now,
    updatedAt: now,
  };

  desktopTasksStore.set(task.id, task);
  pruneDesktopTasksStore();
  activeTaskId = task.id;
  checkpointTaskStart(
    process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
    { taskId: task.id, goal: task.goal },
  );
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: task.id,
    label: task.goal,
    detail: 'Observing desktop state',
  });
  emitStatusUpdate(task, `Starting desktop task: ${task.goal}`);

  void runAgentLoop(ai, task).catch((err) => {
    const stopped = desktopEmergencyStop.isStopped();
    task.status = stopped ? 'aborted' : 'failed';
    task.phase = stopped ? 'aborted' : 'failed';
    task.error = err instanceof Error ? err.message : String(err);
    task.updatedAt = new Date().toISOString();
    checkpointTaskFinish(
      process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
      task.id,
      stopped ? 'paused' : 'failed',
    );
    orbStateController.handleEvent(
      stopped
        ? { type: 'desktop:action-cancelled', operationId: task.id, reason: task.error }
        : { type: 'desktop:action-failed', operationId: task.id, error: task.error },
    );
    emitStatusUpdate(task, `Desktop task halted: ${task.error}`);
  });

  return task;
}

const ACTIONS_NEEDING_VISION = new Set<string>([
  'launch_app',
  'focus_window',
  'browser_navigate',
  'browser_search_bing',
  'browser_switch_tab',
  'browser_open_link_new_tab',
  'mouse_click',
  'type_text',
  'hotkey',
  'scroll_page',
  'mouse_scroll',
  'observe',
]);

async function runAgentLoop(ai: GoogleGenAI | null, task: DesktopTaskRecord): Promise<void> {
  const recentActionSignatures: string[] = [];
  let lastActionType = 'observe';

  for (let iter = 0; iter < MAX_AGENT_STEPS; iter++) {
    await waitWhilePaused(task);
    if (desktopEmergencyStop.isStopped()) {
      task.status = 'aborted';
      task.phase = 'aborted';
      task.error = desktopEmergencyStop.getReason() || 'Emergency stop triggered';
      task.updatedAt = new Date().toISOString();
      orbStateController.handleEvent({
        type: 'desktop:action-cancelled',
        operationId: task.id,
        reason: task.error,
      });
      emitStatusUpdate(task);
      return;
    }

    task.phase = 'observe';
    task.updatedAt = new Date().toISOString();
    orbStateController.handleEvent({
      type: 'desktop:action-progress',
      operationId: task.id,
      detail: `Step ${iter + 1}: Observing screen`,
    });
    emitStatusUpdate(task);

    const shouldRunVision = iter === 0 || iter % 3 === 0 || ACTIONS_NEEDING_VISION.has(lastActionType);
    let snapshot = await ensureFreshObservation(ai, task.goal, shouldRunVision, true);
    if (snapshot?.activeWindow) {
      task.activeApp = snapshot.activeWindow.processName;
      task.activeWindowTitle = snapshot.activeWindow.title;
    }
    const isScrollStep = lastActionType === 'scroll_page' || lastActionType === 'mouse_scroll';
    updateTaskReadingProgress(task, snapshot, isScrollStep);

    let antiSpinNotice: string | undefined;
    if (recentActionSignatures.length >= 3) {
      const [a, b, c] = recentActionSignatures.slice(-3);
      if (a === b && b === c) {
        antiSpinNotice =
          'Your last 3 identical actions produced the same state. Choose a DIFFERENT control, scroll further, focus another window, or record/complete what you have.';
      }
    }

    task.phase = 'understand';
    task.updatedAt = new Date().toISOString();
    emitStatusUpdate(task);

    task.phase = 'plan';
    const next = await planNextDesktopStep(ai, task, snapshot, antiSpinNotice);
    lastActionType = next.actionType;
    recentActionSignatures.push(
      `${next.actionType}:${next.elementId || next.elementLabel || next.targetAppOrUrl || next.text || ''}:${snapshot?.capture.frameHash || ''}`,
    );

    if (next.done || next.actionType === 'complete') {
      const caps = getDesktopCapabilities();
      const canAct = caps.windowsNativeAvailable || caps.playwrightAvailable;
      const summaryText = next.summary || 'Desktop task finished.';
      const summaryLower = summaryText.toLowerCase();
      const lacksDriverNotice =
        summaryLower.includes('electron') ||
        summaryLower.includes('playwright') ||
        summaryLower.includes('not connected') ||
        summaryLower.includes('unable to execute') ||
        summaryLower.includes('cannot execute');
      if (!canAct && task.steps.length === 0 && (lacksDriverNotice || !snapshot)) {
        task.status = 'failed';
        task.phase = 'failed';
        task.error =
          next.summary ||
          'No native Windows Electron shell or local Chromium driver connected to execute OS actions in this web preview.';
        orbStateController.handleEvent({
          type: 'desktop:action-failed',
          operationId: task.id,
          error: task.error,
        });
      } else {
        task.status = 'completed';
        task.phase = 'completed';
        task.outcomeSummary = next.summary;
        orbStateController.handleEvent({
          type: 'desktop:action-completed',
          operationId: task.id,
          detail: next.summary,
        });
      }
      task.updatedAt = new Date().toISOString();
      checkpointTaskFinish(
        process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
        task.id,
        task.status === 'completed' ? 'completed' : 'failed',
      );
      emitStatusUpdate(task, next.summary);
      return;
    }

    const step: DesktopTaskStep = {
      id: makeId('dstep'),
      index: task.steps.length + 1,
      title: sanitizeTaskTextForPersistence(next.stepTitle || next.actionType),
      actionType: next.actionType,
      status: 'running',
      targetApp: next.targetBrowser || next.expectedWindowTitle || next.targetAppOrUrl || task.activeApp,
      targetElementLabel: next.elementLabel,
      startedAt: new Date().toISOString(),
    };
    task.steps.push(step);
    orbStateController.handleEvent({
      type: 'desktop:action-progress',
      operationId: task.id,
      detail: step.title,
    });
    emitStatusUpdate(task);

    const safety = classifyDesktopActionSafety({
      actionType: next.actionType,
      targetLabel: next.elementLabel || next.stepTitle,
      windowTitle: snapshot?.activeWindow?.title || next.expectedWindowTitle,
      processName: snapshot?.activeWindow?.processName,
      text: next.text,
      command: next.targetAppOrUrl,
      url:
        next.actionType === 'open_url' || next.actionType === 'browser_navigate'
          ? next.targetAppOrUrl
          : undefined,
      keys: next.keys,
      isSensitive: next.isSensitive,
    });

    if (safety.requiresApproval && !autoApprovedTasks.has(task.id)) {
      step.status = 'awaiting_approval';
      orbStateController.handleEvent({
        type: 'desktop:action-progress',
        operationId: task.id,
        detail: `Awaiting safety approval: ${next.stepTitle}`,
      });
      const approval: DesktopApprovalRequest = {
        id: makeId('appr'),
        taskId: task.id,
        stepId: step.id,
        actionType: next.actionType,
        summary: `${next.stepTitle}: ${safety.reason}`,
        targetWindow: snapshot?.activeWindow?.title || next.expectedWindowTitle,
        parameters: {
          targetAppOrUrl: next.targetAppOrUrl,
          targetBrowser: next.targetBrowser,
          elementLabel: next.elementLabel,
          keys: next.keys,
        },
        safety,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      const decision = await waitForApprovalOrAbort(task, approval);
      task.pendingApproval = null;
      if (!decision.approved) {
        step.status = 'skipped';
        step.error = 'Rejected by user at Safety Approval Gate.';
        task.status = 'aborted';
        task.phase = 'aborted';
        task.error = step.error;
        task.updatedAt = new Date().toISOString();
        orbStateController.handleEvent({
          type: 'desktop:action-cancelled',
          operationId: task.id,
          reason: step.error,
        });
        emitStatusUpdate(task, 'Action rejected by user; task stopped safely.');
        return;
      }
      task.status = 'running';
      step.status = 'running';
    }

    let stepSucceeded = false;
    let lastError = '';

    for (let attempt = 1; attempt <= MAX_RECOVERY_ATTEMPTS_PER_STEP; attempt++) {
      try {
        await waitWhilePaused(task);
        task.phase = 'act';
        task.updatedAt = new Date().toISOString();
        checkpointStepStart(
          process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
          task.id,
          {
            stepId: step.id,
            idempotencyKey: `${next.actionType}:${next.elementId || next.targetAppOrUrl || step.index}`,
            description: step.title,
          },
        );
        orbStateController.handleEvent({
          type: 'desktop:action-progress',
          operationId: task.id,
          detail: step.title,
        });
        emitStatusUpdate(task);

        let verifyMsg = 'Verified action completed.';
        const beforeHash = snapshot?.capture.frameHash;

        if (next.actionType === 'observe') {
          snapshot = await ensureFreshObservation(ai, task.goal, true, true);
          verifyMsg = `Observed ${snapshot?.elements.length || 0} UI elements.`;
        } else if (next.actionType === 'wait') {
          await new Promise((r) => setTimeout(r, 1100));
          verifyMsg = 'Waited 1.1s for UI stabilization.';
        } else if (next.actionType === 'launch_app' && next.targetAppOrUrl) {
          const telemetry = (await executeAppControl(
            { action: 'launch_app', target: next.targetAppOrUrl },
            { skipApprovalCheck: true, ai },
          )) as {
            matchedWindow?: { title?: string };
            timings?: { totalLaunchMs?: number };
            visionVerification?: { status?: string; reason?: string } | null;
          };
          const visNote = telemetry?.visionVerification
            ? ` · Vision=${telemetry.visionVerification.status}`
            : '';
          verifyMsg = `GUI launched "${next.targetAppOrUrl}" (${telemetry?.matchedWindow?.title || 'verified'}) in ${telemetry?.timings?.totalLaunchMs ?? '?'}ms${visNote}`;
        } else if (next.actionType === 'focus_window' && next.targetAppOrUrl) {
          await executeAppControl(
            { action: 'focus_window', target: next.targetAppOrUrl },
            { skipApprovalCheck: true },
          );
          verifyMsg = `Focused window matching "${next.targetAppOrUrl}"`;
        } else if (
          (next.actionType === 'browser_navigate' || next.actionType === 'open_url') &&
          next.targetAppOrUrl
        ) {
          verifyMsg = await navigateBrowserAddressBarGui(
            ai,
            next.targetAppOrUrl,
            next.targetBrowser,
            snapshot,
          );
        } else if (next.actionType === 'browser_search_bing') {
          const query = (next.text || next.targetAppOrUrl || '').trim();
          if (!query) throw new Error('browser_search_bing requires search query text.');
          const navMsg = await navigateBrowserAddressBarGui(
            ai,
            `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
            next.targetBrowser,
            snapshot,
          );
          verifyMsg = `Searched Bing visibly (${navMsg})`;
        } else if (next.actionType === 'browser_new_tab') {
          if (!isElectronBridgeConnected()) {
            throw new Error('Opening new browser tabs via Ctrl+T requires the connected Windows Electron shell.');
          }
          await focusSpecificBrowserWindow(next.targetBrowser, snapshot);
          await serializedInputQueue.enqueue('Browser new tab (Ctrl+T)', () =>
            electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 't'] }),
          );
          verifyMsg = `Opened new tab in ${next.targetBrowser || task.activeApp || 'browser'}`;
        } else if (next.actionType === 'browser_close_tab') {
          if (!isElectronBridgeConnected()) {
            throw new Error('Closing browser tabs via Ctrl+W requires the connected Windows Electron shell.');
          }
          await focusSpecificBrowserWindow(next.targetBrowser, snapshot);
          await serializedInputQueue.enqueue('Browser close tab (Ctrl+W)', () =>
            electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'w'] }),
          );
          verifyMsg = `Closed active tab in ${next.targetBrowser || task.activeApp || 'browser'}`;
        } else if (next.actionType === 'browser_switch_tab') {
          if (!isElectronBridgeConnected()) {
            throw new Error('Switching browser tabs requires the connected Windows Electron shell.');
          }
          const browserCtx = await focusSpecificBrowserWindow(next.targetBrowser, snapshot);
          let switched = false;
          if (browserCtx && next.targetTabTitle) {
            const needle = next.targetTabTitle.toLowerCase();
            const matchedTab = browserCtx.tabs.find((t) => t.title.toLowerCase().includes(needle));
            if (matchedTab?.bounds) {
              const cx = Math.round(matchedTab.bounds.x + matchedTab.bounds.width / 2);
              const cy = Math.round(matchedTab.bounds.y + matchedTab.bounds.height / 2);
              await executeDirectMouseAction(
                ai,
                { action: 'click', x: cx, y: cy, targetLabel: matchedTab.title },
                { skipApprovalCheck: true, taskId: task.id, stepId: step.id },
              );
              switched = true;
              verifyMsg = `Clicked tab "${matchedTab.title}" in ${browserCtx.browser}`;
            }
          }
          if (!switched && typeof next.tabIndex === 'number' && next.tabIndex >= 1 && next.tabIndex <= 8) {
            await serializedInputQueue.enqueue(`Browser switch tab Ctrl+${next.tabIndex}`, () =>
              electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', String(next.tabIndex)] }),
            );
            verifyMsg = `Switched to tab #${next.tabIndex} via Ctrl+${next.tabIndex}`;
          } else if (!switched) {
            await serializedInputQueue.enqueue('Browser next tab (Ctrl+Tab)', () =>
              electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'tab'] }),
            );
            verifyMsg = 'Switched to next browser tab via Ctrl+Tab';
          }
        } else if (next.actionType === 'browser_open_link_new_tab') {
          if (!snapshot) throw new Error('No screen snapshot to resolve link coordinates.');
          const resolved = resolveElementClickCenter(snapshot.elements, {
            elementId: next.elementId,
            label: next.elementLabel,
          });
          const tx = resolved?.x ?? next.x;
          const ty = resolved?.y ?? next.y;
          if (tx === undefined || ty === undefined) {
            throw new Error(`Link element not found: "${next.elementLabel || next.elementId || 'link'}"`);
          }
          const mRes = await executeDirectMouseAction(
            ai,
            {
              action: 'click',
              button: 'middle',
              x: tx,
              y: ty,
              targetLabel: next.elementLabel || resolved?.element.label,
              expectedWindowTitle: next.expectedWindowTitle,
            },
            { skipApprovalCheck: true, taskId: task.id, stepId: step.id },
          );
          verifyMsg = `Opened link in new tab (middle-click): ${mRes.detail}`;
        } else if (
          next.actionType === 'mouse_hover' ||
          next.actionType === 'mouse_click' ||
          next.actionType === 'mouse_double_click' ||
          next.actionType === 'mouse_right_click' ||
          next.actionType === 'mouse_down' ||
          next.actionType === 'mouse_up' ||
          next.actionType === 'mouse_drag_drop' ||
          next.actionType === 'mouse_scroll' ||
          next.actionType === 'scroll_page'
        ) {
          const actionMap: Record<string, MouseActionParams['action']> = {
            mouse_hover: 'move',
            mouse_click: 'click',
            mouse_double_click: 'double_click',
            mouse_right_click: 'right_click',
            mouse_down: 'mouse_down',
            mouse_up: 'mouse_up',
            mouse_drag_drop: 'drag_drop',
            mouse_scroll: 'scroll',
            scroll_page: 'scroll',
          };
          const mRes = await executeDirectMouseAction(
            ai,
            {
              action: actionMap[next.actionType],
              targetElementId: next.elementId,
              targetLabel: next.elementLabel,
              toElementId: next.toElementId,
              toElementLabel: next.toElementLabel,
              x: next.x,
              y: next.y,
              toX: next.toX,
              toY: next.toY,
              deltaX: next.deltaX,
              deltaY: next.deltaY,
              scrollMode: next.scrollMode,
              smooth: next.actionType === 'mouse_hover' ? true : undefined,
              expectedWindowTitle: next.expectedWindowTitle,
            },
            { skipApprovalCheck: true, taskId: task.id, stepId: step.id },
          );
          verifyMsg = `${mRes.detail}${mRes.beforeHash !== mRes.afterHash ? ' (screen updated)' : ''}`;
        } else if (next.actionType === 'type_text') {
          const kRes = await executeDirectKeyboardAction(
            ai,
            {
              action: 'type_text',
              text: next.text || '',
              expectedWindowTitle: next.expectedWindowTitle,
              requireEditableFocus: next.requireEditableFocus ?? true,
              isSensitive: next.isSensitive,
            },
            { skipApprovalCheck: true, taskId: task.id },
          );
          verifyMsg = kRes.detail;
        } else if (next.actionType === 'press_key') {
          const kRes = await executeDirectKeyboardAction(
            ai,
            {
              action: 'press_key',
              key: next.key || 'enter',
              expectedWindowTitle: next.expectedWindowTitle,
            },
            { skipApprovalCheck: true, taskId: task.id },
          );
          verifyMsg = kRes.detail;
        } else if (next.actionType === 'hotkey') {
          const kRes = await executeDirectKeyboardAction(
            ai,
            {
              action: 'hotkey',
              keys: next.keys || [],
              expectedWindowTitle: next.expectedWindowTitle,
            },
            { skipApprovalCheck: true, taskId: task.id },
          );
          verifyMsg = kRes.detail;
        } else if (next.actionType === 'record_research_note') {
          const contexts = inferBrowserContextsFromSnapshot(snapshot);
          const activeWin = snapshot?.activeWindow;
          const bCtx = contexts.find((c) => c.handle === activeWin?.handle) || contexts[0];
          const progress = task.readingProgress?.[0];
          const entry: ResearchEvidenceEntry = {
            id: makeId('note'),
            browser: next.targetBrowser || bCtx?.browser || activeWin?.processName || 'browser',
            windowHandle: bCtx?.handle || activeWin?.handle || 'unknown',
            windowTitle: bCtx?.windowTitle || activeWin?.title || 'Unknown Window',
            tabTitle: next.targetTabTitle || bCtx?.activeTabTitle || activeWin?.title || 'Active Tab',
            url: bCtx?.activeUrl || next.targetAppOrUrl || 'visible-tab',
            query: task.goal.slice(0, 120),
            excerpt: (next.researchExcerpt || next.summary || '').slice(0, 600),
            keyPoints: (next.researchKeyPoints || [next.summary]).slice(0, 8),
            scrollDepthSteps: progress?.scrollSteps || 0,
            collectedAt: new Date().toISOString(),
          };
          task.researchEvidence = [...(task.researchEvidence || []), entry];
          verifyMsg = `Recorded source-tagged note [${entry.browser.toUpperCase()} · ${entry.tabTitle}]: ${entry.keyPoints.slice(0, 2).join('; ')}`;
        } else if (next.actionType === 'read_clipboard') {
          if (!isElectronBridgeConnected()) {
            throw new Error('Clipboard access requires Electron Windows bridge.');
          }
          await electronBridgeClient.readClipboard();
          verifyMsg = 'Read clipboard content safely.';
        } else if (next.actionType === 'write_clipboard') {
          if (!isElectronBridgeConnected()) {
            throw new Error('Clipboard write requires Electron Windows bridge.');
          }
          await electronBridgeClient.writeClipboard(next.text || '');
          verifyMsg = 'Copied text to clipboard.';
        }

        task.phase = 'verify';
        const runVerifyOcr = next.actionType === 'scroll_page' || next.actionType === 'mouse_scroll' || next.actionType === 'browser_navigate' || next.actionType === 'browser_search_bing' || next.actionType === 'browser_switch_tab';
        const verifySnap = await ensureFreshObservation(ai, task.goal, false, runVerifyOcr);
        if (verifySnap?.activeWindow) {
          task.activeApp = verifySnap.activeWindow.processName;
          task.activeWindowTitle = verifySnap.activeWindow.title;
        }
        if (verifySnap) {
          updateTaskReadingProgress(
            task,
            verifySnap,
            next.actionType === 'scroll_page' || next.actionType === 'mouse_scroll',
            next.scrollMode === 'home' ? true : undefined,
            next.scrollMode === 'end' ? true : undefined,
          );
        }
        if (beforeHash && verifySnap && beforeHash === verifySnap.capture.frameHash && next.actionType.startsWith('mouse_')) {
          verifyMsg += ' · Visual hash unchanged';
        }

        step.status = 'completed';
        step.verificationSummary = verifyMsg;
        step.completedAt = new Date().toISOString();
        checkpointStepFinish(
          process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
          task.id,
          step.id,
          'completed',
          verifyMsg,
        );
        stepSucceeded = true;
        emitStatusUpdate(task);
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (desktopEmergencyStop.isStopped()) {
          throw err;
        }

        task.phase = 'recover';
        const failureKind = classifyDesktopFailure(lastError, {
          activeWindow: snapshot?.activeWindow,
          expectedWindowTitle: next.expectedWindowTitle,
        });
        if (failureKind === 'application_not_responding') {
          const respDiag = classifyResponsiveness({
            windows: snapshot?.windows || [],
            targetWindowTitle: next.expectedWindowTitle || snapshot?.activeWindow?.title,
          });
          lastError = `${lastError} [${respDiag.kind}: ${respDiag.recommendedStrategy}${respDiag.hasUnsavedWorkRisk ? ', unsaved work risk' : ''}]`;
        }
        const activeBlocker = detectBlockingDialog(snapshot);
        const recovery = await runUltronRecovery({
          stepId: step.id,
          attempt,
          maxAttempts: MAX_RECOVERY_ATTEMPTS_PER_STEP,
          failureKind,
          errorMessage: lastError,
          expectedWindowTitle: next.expectedWindowTitle,
          beforeSnapshot: snapshot,
          safeDialogButtons: activeBlocker?.autoDismissSafe ? activeBlocker.safeButtons : [],
          isSecurityDialog: activeBlocker?.kind === 'uac_or_security',
          reObserve: async () => {
            snapshot = await ensureFreshObservation(ai, task.goal, true, true);
            return snapshot;
          },
        });
        task.recoveryLog.push(recovery);
        emitStatusUpdate(task, `Ultron recovery (${failureKind}): ${recovery.strategyApplied}`);

        if (!recovery.recovered) {
          break;
        }
      }
    }

    if (!stepSucceeded) {
      step.status = 'failed';
      step.error = lastError;
      step.completedAt = new Date().toISOString();
      checkpointStepFinish(
        process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
        task.id,
        step.id,
        'failed',
        lastError,
      );
      task.status = 'failed';
      task.phase = 'failed';
      task.error = `Step "${step.title}" failed after recovery check: ${lastError}`;
      task.updatedAt = new Date().toISOString();
      checkpointTaskFinish(
        process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
        task.id,
        'failed',
      );
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: task.id,
        error: task.error,
      });
      emitStatusUpdate(task, task.error);
      return;
    }
  }

  task.status = 'failed';
  task.phase = 'failed';
  task.error = `Reached maximum autonomous step horizon (${MAX_AGENT_STEPS} steps) without verified completion.`;
  task.updatedAt = new Date().toISOString();
  checkpointTaskFinish(
    process.env.JARVIS_DATA_DIR ? path.resolve(process.env.JARVIS_DATA_DIR) : process.cwd(),
    task.id,
    'failed',
  );
  orbStateController.handleEvent({
    type: 'desktop:action-failed',
    operationId: task.id,
    error: task.error,
  });
  emitStatusUpdate(task, task.error);
}

export function listDesktopTasks(): DesktopTaskRecord[] {
  return Array.from(desktopTasksStore.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function getDesktopTask(taskId: string): DesktopTaskRecord | null {
  return desktopTasksStore.get(taskId) || null;
}

export interface SafeDialogButton {
  elementId: string;
  label: string;
  x: number;
  y: number;
}

export interface BlockingDialogDetection {
  kind: 'uac_or_security' | 'browser_popup' | 'modal_dialog';
  reason: string;
  autoDismissSafe: boolean;
  safeButtons: SafeDialogButton[];
}

const UAC_OR_SECURITY_TITLE_RE =
  /user account control|smartscreen|windows security|security warning|do you want to allow|run as administrator/i;

const POPUP_CONTEXT_RE =
  /restore pages|didn't shut down correctly|sign in to sync|make .* default|notifications|cookies|accept all|welcome|what's new|update available|try again|dialog|prompt|confirm|continue|notice|reminder/i;

const SAFE_BUTTON_LABEL_RE =
  /^(ok|okay|got it|continue|skip|not now|no thanks|dismiss|close|later|maybe later|cancel|try again|restore|accept|i understand|done)$/i;

const DANGEROUS_BUTTON_LABEL_RE =
  /delete|remove|uninstall|erase|format|reset|wipe|destroy|buy|pay|checkout|purchase|order|send|post|publish|allow|yes,?\s*allow|grant|authorize|submit/i;

export function detectBlockingDialog(
  snapshot: PerceptionSnapshot | null | undefined,
): BlockingDialogDetection | null {
  if (!snapshot) return null;

  const title = snapshot.activeWindow?.title || '';
  const ocr = snapshot.ocrTextSummary || '';
  const combined = `${title}\n${ocr}`;

  const isSecurity = UAC_OR_SECURITY_TITLE_RE.test(combined);
  const safeButtons: SafeDialogButton[] = [];

  for (const el of snapshot.elements || []) {
    const t = (el.type || '').toLowerCase();
    if (t !== 'button' && t !== 'menuitem' && t !== 'link' && t !== 'text') continue;
    const label = (el.label || '').trim();
    if (!label || label.length > 32) continue;
    if (DANGEROUS_BUTTON_LABEL_RE.test(label)) continue;
    if (SAFE_BUTTON_LABEL_RE.test(label)) {
      safeButtons.push({
        elementId: el.id,
        label,
        x: Math.round(el.bounds.x + el.bounds.width / 2),
        y: Math.round(el.bounds.y + el.bounds.height / 2),
      });
    }
  }

  if (isSecurity) {
    return {
      kind: 'uac_or_security',
      reason: `Security/UAC dialog detected ("${title || 'Windows Security'}"). Never auto-approve elevated prompts.`,
      autoDismissSafe: false,
      safeButtons: [],
    };
  }

  const proc = (snapshot.activeWindow?.processName || '').toLowerCase();
  const isBrowser = /chrome|msedge|edge|firefox|brave|opera/.test(proc);
  const hasPopupHint = POPUP_CONTEXT_RE.test(combined);
  const hasOkButton = safeButtons.some((b) => /^(ok|okay|got it|not now|no thanks|dismiss|skip|continue|close|restore)$/i.test(b.label));

  if (isBrowser && hasPopupHint && safeButtons.length > 0) {
    return {
      kind: 'browser_popup',
      reason: `Detected browser popup/prompt ("${title || 'Dialog'}") with safe button "${safeButtons[0].label}".`,
      autoDismissSafe: true,
      safeButtons: safeButtons.slice(0, 5),
    };
  }

  if (hasOkButton && (hasPopupHint || (snapshot.elements?.length || 0) <= 24)) {
    return {
      kind: 'modal_dialog',
      reason: `Detected modal dialog ("${title || 'Prompt'}") with safe button "${safeButtons[0].label}".`,
      autoDismissSafe: true,
      safeButtons: safeButtons.slice(0, 5),
    };
  }

  return null;
}

async function tryAutoDismissSafeDialog(
  ai: GoogleGenAI | null,
  goal: string,
  opId: string,
): Promise<string | null> {
  if (!isElectronBridgeConnected()) return null;
  const snap = await ensureFreshObservation(ai, goal, true, true).catch(() => null);
  const blocker = detectBlockingDialog(snap);
  if (!blocker || !blocker.autoDismissSafe || blocker.safeButtons.length === 0) {
    return null;
  }
  const btn = blocker.safeButtons[0];
  orbStateController.handleEvent({
    type: 'desktop:action-progress',
    operationId: opId,
    detail: `Adapting to popup: clicking "${btn.label}"`,
  });
  await serializedInputQueue.enqueue(`Dismiss safe dialog "${btn.label}"`, () =>
    electronBridgeClient.mouseAction({ action: 'click', x: btn.x, y: btn.y }),
  );
  await new Promise((r) => setTimeout(r, 250));
  return `Dismissed safe popup by clicking "${btn.label}" (${blocker.kind}).`;
}

export async function writeTextInApp(
  ai: GoogleGenAI | null,
  input: { appName: string; text: string; pressEnter?: boolean; clearFirst?: boolean },
): Promise<{
  ok: boolean;
  appName: string;
  windowTitle?: string;
  charsWritten: number;
  dialogRecovery?: string | null;
  activeWindow?: string;
  verificationScreenshotAvailable: boolean;
  evidence: string;
  error?: string;
}> {
  const appName = String(input.appName || '').trim();
  const text = String(input.text || '');
  if (!appName) return { ok: false, appName: '', charsWritten: 0, verificationScreenshotAvailable: false, evidence: '', error: 'appName is required.' };
  if (!text) return { ok: false, appName, charsWritten: 0, verificationScreenshotAvailable: false, evidence: '', error: 'text is required.' };

  if (desktopEmergencyStop.isStopped()) {
    return { ok: false, appName, charsWritten: 0, verificationScreenshotAvailable: false, evidence: '', error: desktopEmergencyStop.getReason() || 'Emergency Stop is latched.' };
  }

  const safety = classifyDesktopActionSafety({ actionType: 'keyboard_type_text', text, windowTitle: appName });
  if (safety.requiresApproval) {
    return { ok: false, appName, charsWritten: 0, verificationScreenshotAvailable: false, evidence: '', error: `Approval required (${safety.category}): ${safety.reason}` };
  }

  const opId = makeId('write');
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: opId,
    label: `Writing in ${appName}`,
    detail: `Opening or focusing ${appName}`,
  });

  try {
    const launch = await smartLaunchAnyInstalledApp(ai, appName, { verifyWithVision: false, startupTimeoutMs: 3000 });
    if (!launch.ok) {
      throw new Error(launch.error || `Failed to open "${appName}".`);
    }

    await new Promise((r) => setTimeout(r, 380));
    const dialogRecovery = await tryAutoDismissSafeDialog(ai, `Write text inside ${appName}`, opId);

    // Ensure focus is inside editable area (if Notepad/Word/editor opens without focus, click center of window)
    if (isElectronBridgeConnected()) {
      const fg = await electronBridgeClient.inspectForegroundWindow().catch(() => null);
      const fc = await electronBridgeClient.inspectFocusedControl().catch(() => null);
      const ct = (fc?.controlType || '').toLowerCase();
      const editable = ct.includes('edit') || ct.includes('document') || ct.includes('text') || ct.includes('richtext');
      if (!editable && fg && fg.bounds.width > 120 && fg.bounds.height > 120) {
        const cx = Math.round(fg.bounds.x + fg.bounds.width * 0.5);
        const cy = Math.round(fg.bounds.y + fg.bounds.height * 0.52);
        await serializedInputQueue.enqueue(`Focus editable area in ${appName}`, () =>
          electronBridgeClient.mouseAction({ action: 'click', x: cx, y: cy }),
        );
        await new Promise((r) => setTimeout(r, 120));
      }
      if (input.clearFirst) {
        await serializedInputQueue.enqueue(`Select all in ${appName}`, () =>
          electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'a'] }),
        );
        await new Promise((r) => setTimeout(r, 60));
      }
      orbStateController.handleEvent({
        type: 'desktop:action-progress',
        operationId: opId,
        detail: `Writing ${text.length} characters into ${launch.windowTitle || appName}`,
      });
      await serializedInputQueue.enqueue(`Write text in ${appName}`, () =>
        electronBridgeClient.keyboardAction({
          action: text.length > 60 || text.includes('\n') ? 'paste_text' : 'type_text',
          text,
          restoreClipboard: true,
        }),
      );
      if (input.pressEnter) {
        await serializedInputQueue.enqueue(`Press Enter in ${appName}`, () =>
          electronBridgeClient.keyboardAction({ action: 'press_key', key: 'enter' }),
        );
      }
    } else {
      throw new Error('Writing into desktop applications requires the connected Windows Electron shell.');
    }

    await new Promise((r) => setTimeout(r, 250));
    const verifySnap = await ensureFreshObservation(ai, `Verify text written in ${appName}`, true, true).catch(() => null);
    const activeWin = verifySnap?.activeWindow?.title || launch.windowTitle || appName;
    const evidence = `Opened "${launch.matchedAppName || appName}" (${launch.method}), wrote ${text.length} chars${dialogRecovery ? ` · ${dialogRecovery}` : ''}. Live view active on "${activeWin}".`;

    orbStateController.handleEvent({ type: 'desktop:action-completed', operationId: opId, detail: evidence });
    return {
      ok: true,
      appName,
      windowTitle: launch.windowTitle,
      charsWritten: text.length,
      dialogRecovery,
      activeWindow: activeWin,
      verificationScreenshotAvailable: Boolean(verifySnap?.imageDataUrl),
      evidence,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    orbStateController.handleEvent({ type: 'desktop:action-failed', operationId: opId, error: msg });
    return { ok: false, appName, charsWritten: 0, verificationScreenshotAvailable: false, evidence: '', error: msg };
  }
}

export async function searchInBrowser(
  ai: GoogleGenAI | null,
  input: { query: string; browserName?: string; engine?: 'google' | 'bing' },
): Promise<{
  ok: boolean;
  browser: string;
  query: string;
  url: string;
  dialogRecovery?: string | null;
  activeWindow?: string;
  verificationScreenshotAvailable: boolean;
  evidence: string;
  error?: string;
}> {
  const query = String(input.query || '').trim();
  const browserName = String(input.browserName || 'Google Chrome').trim();
  const engine = input.engine === 'bing' ? 'bing' : 'google';
  const url =
    engine === 'bing'
      ? `https://www.bing.com/search?q=${encodeURIComponent(query)}`
      : `https://www.google.com/search?q=${encodeURIComponent(query)}`;

  if (!query) {
    return { ok: false, browser: browserName, query: '', url, verificationScreenshotAvailable: false, evidence: '', error: 'Search query is required.' };
  }
  if (desktopEmergencyStop.isStopped()) {
    return { ok: false, browser: browserName, query, url, verificationScreenshotAvailable: false, evidence: '', error: desktopEmergencyStop.getReason() || 'Emergency Stop is latched.' };
  }

  const opId = makeId('bsearch');
  orbStateController.handleEvent({
    type: 'desktop:action-started',
    operationId: opId,
    label: `Searching ${engine} in ${browserName}`,
    detail: `Opening ${browserName}`,
  });

  try {
    if (!isElectronBridgeConnected()) {
      throw new Error('Controlling Chrome/Edge visually requires the connected Windows Electron shell.');
    }

    const launch = await smartLaunchAnyInstalledApp(ai, browserName, { verifyWithVision: false, startupTimeoutMs: 3500 });
    if (!launch.ok) {
      throw new Error(launch.error || `Failed to open browser "${browserName}".`);
    }

    await new Promise((r) => setTimeout(r, 450));
    const dialogRecovery = await tryAutoDismissSafeDialog(ai, `Handle startup popup in ${browserName}`, opId);

    orbStateController.handleEvent({
      type: 'desktop:action-progress',
      operationId: opId,
      detail: `Focusing address bar and searching "${query}"`,
    });
    await serializedInputQueue.enqueue('Focus browser address bar (Ctrl+L)', () =>
      electronBridgeClient.keyboardAction({ action: 'hotkey', keys: ['ctrl', 'l'] }),
    );
    await new Promise((r) => setTimeout(r, 110));
    await serializedInputQueue.enqueue(`Navigate to search "${query}"`, () =>
      electronBridgeClient.keyboardAction({ action: 'type_and_enter', text: url }),
    );
    await new Promise((r) => setTimeout(r, 1100));

    // Check once more for cookie/consent/popup banner and adapt safely
    const postPopup = await tryAutoDismissSafeDialog(ai, `Check page popups after searching "${query}"`, opId);
    const verifySnap = await ensureFreshObservation(ai, `Verify search results for "${query}"`, true, true).catch(() => null);
    const activeWin = verifySnap?.activeWindow?.title || launch.windowTitle || browserName;
    const recoveryNote = [dialogRecovery, postPopup].filter(Boolean).join(' · ') || null;
    const evidence = `Opened "${launch.matchedAppName || browserName}" (${launch.method}), searched "${query}" on ${engine}${recoveryNote ? ` · ${recoveryNote}` : ''}. Live screen now on "${activeWin}".`;

    orbStateController.handleEvent({ type: 'desktop:action-completed', operationId: opId, detail: evidence });
    return {
      ok: true,
      browser: launch.matchedAppName || browserName,
      query,
      url,
      dialogRecovery: recoveryNote,
      activeWindow: activeWin,
      verificationScreenshotAvailable: Boolean(verifySnap?.imageDataUrl),
      evidence,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    orbStateController.handleEvent({ type: 'desktop:action-failed', operationId: opId, error: msg });
    return { ok: false, browser: browserName, query, url, verificationScreenshotAvailable: false, evidence: '', error: msg };
  }
}
