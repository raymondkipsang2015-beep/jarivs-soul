import { EventEmitter } from 'node:events';
import { GoogleGenAI, Type } from '@google/genai';
import { generateUnifiedContent, hasAnyAiProviderConfigured } from '../aiProviderRouter';
import {
  AppControlParams,
  DesktopApprovalRequest,
  DesktopRuntimeStatus,
  DesktopTaskRecord,
  DesktopTaskStep,
  DesktopTransportCapabilities,
  KeyboardActionParams,
  MouseActionParams,
  PerceptionSnapshot,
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
  validateWindowFocus,
} from './inputQueue';
import {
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
import { runAiGuiAppLaunch, subscribeLaunchTelemetry } from './guiToolRegistry';
import { orbStateController } from '../orbStateController';

const MAX_AGENT_STEPS = 14;
const MAX_RECOVERY_ATTEMPTS_PER_STEP = 3;

export const desktopEvents = new EventEmitter();
const desktopTasksStore = new Map<string, DesktopTaskRecord>();
let activeTaskId: string | null = null;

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
    notes.push('Windows Electron Native Bridge connected (Full Win32 mouse/keyboard + UIA + desktopCapturer).');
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
): Promise<PerceptionSnapshot | null> {
  try {
    return await observeDesktop(ai, {
      scope: 'full',
      runOcr: true,
      runVision: Boolean((ai || hasAnyAiProviderConfigured()) && runVision),
      objective,
    });
  } catch {
    return getLatestPerceptionSnapshot();
  }
}

export async function executeDirectMouseAction(
  ai: GoogleGenAI | null,
  params: MouseActionParams,
  options?: { skipApprovalCheck?: boolean; taskId?: string; stepId?: string },
): Promise<{ ok: boolean; detail: string; beforeHash?: string; afterHash?: string; cursor?: { x: number; y: number } }> {
  const beforeSnap = await ensureFreshObservation(ai, params.targetLabel, false);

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

      if (params.action !== 'scroll' && params.action !== 'mouse_up' && (x === undefined || y === undefined)) {
        throw new Error('Verified target coordinates or a matching visible UI element are required.');
      }

      let cursor: { x: number; y: number } | undefined;

      if (isElectronBridgeConnected()) {
        const mapped =
          x !== undefined && y !== undefined
            ? imageToVirtualScreenCoords(x, y, beforeSnap?.capture)
            : { x, y };
        const mappedTo =
          params.toX !== undefined && params.toY !== undefined
            ? imageToVirtualScreenCoords(params.toX, params.toY, beforeSnap?.capture)
            : { x: params.toX, y: params.toY };
        const res = await electronBridgeClient.mouseAction({
          ...params,
          x: mapped.x,
          y: mapped.y,
          toX: mappedTo.x,
          toY: mappedTo.y,
        });
        cursor = res.cursor;
      } else if (playwrightDriver.hasActivePage() || detectChromiumExecutable()) {
        if (params.action === 'scroll') {
          await playwrightDriver.scroll(params.deltaX || 0, params.deltaY || 320);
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

      await new Promise((r) => setTimeout(r, 180));
      const afterSnap = await ensureFreshObservation(ai, params.targetLabel, false);

      return {
        ok: true,
        detail: `Executed ${params.action}${x !== undefined && y !== undefined ? ` at (${x}, ${y})` : ''}`,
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
  const beforeSnap = await ensureFreshObservation(ai, undefined, false);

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
      const focus = validateWindowFocus(params.expectedWindowTitle, beforeSnap?.activeWindow || null);
      if (!focus.ok) {
        throw new Error(focus.reason || 'Window focus verification failed before typing.');
      }

      if (isElectronBridgeConnected()) {
        await electronBridgeClient.keyboardAction(params);
      } else if (playwrightDriver.hasActivePage() || detectChromiumExecutable()) {
        if (params.action === 'type_text' && params.text) {
          await playwrightDriver.typeText(params.text);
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

      await new Promise((r) => setTimeout(r, 160));
      const afterSnap = await ensureFreshObservation(ai, undefined, false);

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

interface PlannedNextAction {
  done: boolean;
  summary: string;
  stepTitle: string;
  actionType:
    | 'observe'
    | 'launch_app'
    | 'focus_window'
    | 'open_url'
    | 'mouse_click'
    | 'mouse_double_click'
    | 'mouse_right_click'
    | 'mouse_scroll'
    | 'type_text'
    | 'press_key'
    | 'hotkey'
    | 'read_clipboard'
    | 'write_clipboard'
    | 'wait'
    | 'complete';
  targetAppOrUrl?: string;
  expectedWindowTitle?: string;
  elementId?: string;
  elementLabel?: string;
  text?: string;
  key?: string;
  keys?: string[];
  deltaY?: number;
  isSensitive?: boolean;
}

async function planNextDesktopStep(
  ai: GoogleGenAI | null,
  task: DesktopTaskRecord,
  snapshot: PerceptionSnapshot | null,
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
          'mouse_click',
          'mouse_double_click',
          'mouse_right_click',
          'mouse_scroll',
          'type_text',
          'press_key',
          'hotkey',
          'read_clipboard',
          'write_clipboard',
          'wait',
          'complete',
        ],
      },
      targetAppOrUrl: { type: Type.STRING },
      expectedWindowTitle: { type: Type.STRING },
      elementId: { type: Type.STRING },
      elementLabel: { type: Type.STRING },
      text: { type: Type.STRING },
      key: { type: Type.STRING },
      keys: { type: Type.ARRAY, items: { type: Type.STRING } },
      deltaY: { type: Type.NUMBER },
      isSensitive: { type: Type.BOOLEAN },
    },
    required: ['done', 'summary', 'stepTitle', 'actionType'],
  };

  const completedHistory = task.steps
    .map((s) => `${s.index}. [${s.status}] ${s.title}${s.verificationSummary ? ` -> ${s.verificationSummary}` : ''}${s.error ? ` (Error: ${s.error})` : ''}`)
    .join('\n') || 'None yet.';

  const elementList = snapshot?.elements
    ?.slice(0, 45)
    .map(
      (e) =>
        `${e.id} [${e.source}/${e.type}] "${e.label}" @ (${e.bounds.x},${e.bounds.y},${e.bounds.width}x${e.bounds.height}) conf=${e.confidence.toFixed(2)}`,
    )
    .join('\n') || 'No UI elements extracted yet.';

  const windowList = snapshot?.windows
    ?.slice(0, 15)
    .map((w) => `${w.isForeground ? '* ' : ''}"${w.title}" (${w.processName})`)
    .join('\n') || 'None detected.';

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (snapshot?.imageDataUrl && snapshot.imageDataUrl.includes(',')) {
    const [hdr, b64] = snapshot.imageDataUrl.split(',');
    const mime = hdr.match(/data:([^;]+);/)?.[1] || 'image/png';
    parts.push({ inlineData: { mimeType: mime, data: b64 } });
  }

  parts.push({
    text: [
      'You are JARVIS-SOUL Desktop Control Agent operating in a strict OBSERVE -> UNDERSTAND -> PLAN -> ACT -> VERIFY loop.',
      `GOAL: ${task.goal}`,
      `RUNTIME CAPABILITIES: electronConnected=${caps.electronConnected}, windowsNative=${caps.windowsNativeAvailable}, playwrightAvailable=${caps.playwrightAvailable}, browserVision=${caps.browserVisionAvailable}`,
      `ACTIVE WINDOW: ${snapshot?.activeWindow ? `"${snapshot.activeWindow.title}" (${snapshot.activeWindow.processName})` : 'None'}`,
      `VISIBLE WINDOWS:\n${windowList}`,
      `COMPLETED/PREVIOUS STEPS:\n${completedHistory}`,
      `EXTRACTED UI ELEMENTS:\n${elementList}`,
      snapshot?.ocrTextSummary ? `OCR SCREEN TEXT:\n${snapshot.ocrTextSummary.slice(0, 2200)}` : '',
      '',
      'Rules:',
      '- Choose the NEXT single verifiable action toward the goal.',
      '- Prefer elementId / exact elementLabel from EXTRACTED UI ELEMENTS when clicking; NEVER invent coordinates.',
      '- If typing text into an app, set expectedWindowTitle so focus guard verifies the right window is active.',
      '- If the goal is already visibly completed and verified, set done=true and actionType="complete".',
      '- If runtime lacks a required OS or browser driver to proceed safely, stop with done=true and explain clearly in summary (NEVER claim fake completion).',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });

  const response = await generateUnifiedContent(ai, {
    model: 'gemini-4-hydrogen',
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: schema,
    },
  });
  return JSON.parse((response.text || '{}').trim()) as PlannedNextAction;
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
    createdAt: now,
    updatedAt: now,
  };

  desktopTasksStore.set(task.id, task);
  activeTaskId = task.id;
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
    orbStateController.handleEvent(
      stopped
        ? { type: 'desktop:action-cancelled', operationId: task.id, reason: task.error }
        : { type: 'desktop:action-failed', operationId: task.id, error: task.error },
    );
    emitStatusUpdate(task, `Desktop task halted: ${task.error}`);
  });

  return task;
}

async function runAgentLoop(ai: GoogleGenAI | null, task: DesktopTaskRecord): Promise<void> {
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

    let snapshot = await ensureFreshObservation(ai, task.goal, true);
    if (snapshot?.activeWindow) {
      task.activeApp = snapshot.activeWindow.processName;
      task.activeWindowTitle = snapshot.activeWindow.title;
    }

    task.phase = 'understand';
    task.updatedAt = new Date().toISOString();
    emitStatusUpdate(task);

    task.phase = 'plan';
    const next = await planNextDesktopStep(ai, task, snapshot);

    if (next.done || next.actionType === 'complete') {
      const caps = getDesktopCapabilities();
      const canAct = caps.windowsNativeAvailable || caps.playwrightAvailable;
      const summaryLower = next.summary.toLowerCase();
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
      emitStatusUpdate(task, next.summary);
      return;
    }

    const step: DesktopTaskStep = {
      id: makeId('dstep'),
      index: task.steps.length + 1,
      title: sanitizeTaskTextForPersistence(next.stepTitle || next.actionType),
      actionType: next.actionType,
      status: 'running',
      targetApp: next.expectedWindowTitle || next.targetAppOrUrl || task.activeApp,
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
      url: next.actionType === 'open_url' ? next.targetAppOrUrl : undefined,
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
        orbStateController.handleEvent({
          type: 'desktop:action-progress',
          operationId: task.id,
          detail: step.title,
        });
        emitStatusUpdate(task);

        let verifyMsg = 'Verified action completed.';
        const beforeHash = snapshot?.capture.frameHash;

        if (next.actionType === 'observe') {
          snapshot = await ensureFreshObservation(ai, task.goal, true);
          verifyMsg = `Observed ${snapshot?.elements.length || 0} UI elements.`;
        } else if (next.actionType === 'wait') {
          await new Promise((r) => setTimeout(r, 1200));
          verifyMsg = 'Waited 1.2s for UI stabilization.';
        } else if (next.actionType === 'launch_app' && next.targetAppOrUrl) {
          const telemetry = (await executeAppControl(
            { action: 'launch_app', target: next.targetAppOrUrl },
            { skipApprovalCheck: true, ai },
          )) as { matchedWindow?: { title?: string }; timings?: { totalLaunchMs?: number } };
          verifyMsg = `GUI launched "${next.targetAppOrUrl}" (${telemetry?.matchedWindow?.title || 'verified'}) in ${telemetry?.timings?.totalLaunchMs ?? '?'}ms`;
        } else if (next.actionType === 'focus_window' && next.targetAppOrUrl) {
          await executeAppControl(
            { action: 'focus_window', target: next.targetAppOrUrl },
            { skipApprovalCheck: true },
          );
          verifyMsg = `Focused window matching "${next.targetAppOrUrl}"`;
        } else if (next.actionType === 'open_url' && next.targetAppOrUrl) {
          await executeAppControl(
            { action: 'open_url', target: next.targetAppOrUrl },
            { skipApprovalCheck: true },
          );
          verifyMsg = `Navigated to ${next.targetAppOrUrl}`;
        } else if (
          next.actionType === 'mouse_click' ||
          next.actionType === 'mouse_double_click' ||
          next.actionType === 'mouse_right_click' ||
          next.actionType === 'mouse_scroll'
        ) {
          const actionMap: Record<string, MouseActionParams['action']> = {
            mouse_click: 'click',
            mouse_double_click: 'double_click',
            mouse_right_click: 'right_click',
            mouse_scroll: 'scroll',
          };
          const mRes = await executeDirectMouseAction(
            ai,
            {
              action: actionMap[next.actionType],
              targetElementId: next.elementId,
              targetLabel: next.elementLabel,
              deltaY: next.deltaY,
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
        const verifySnap = await ensureFreshObservation(ai, task.goal, false);
        if (verifySnap?.activeWindow) {
          task.activeApp = verifySnap.activeWindow.processName;
          task.activeWindowTitle = verifySnap.activeWindow.title;
        }
        if (beforeHash && verifySnap && beforeHash === verifySnap.capture.frameHash && next.actionType.startsWith('mouse_')) {
          verifyMsg += ' · Visual hash unchanged';
        }

        step.status = 'completed';
        step.verificationSummary = verifyMsg;
        step.completedAt = new Date().toISOString();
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
        const recovery = await runUltronRecovery({
          stepId: step.id,
          attempt,
          maxAttempts: MAX_RECOVERY_ATTEMPTS_PER_STEP,
          failureKind,
          errorMessage: lastError,
          expectedWindowTitle: next.expectedWindowTitle,
          beforeSnapshot: snapshot,
          reObserve: async () => {
            snapshot = await ensureFreshObservation(ai, task.goal, true);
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
      task.status = 'failed';
      task.phase = 'failed';
      task.error = `Step "${step.title}" failed after recovery check: ${lastError}`;
      task.updatedAt = new Date().toISOString();
      orbStateController.handleEvent({
        type: 'desktop:action-failed',
        operationId: task.id,
        error: task.error,
      });
      emitStatusUpdate(task, task.error);
      return;
    }
  }

  task.status = 'completed';
  task.phase = 'completed';
  task.outcomeSummary = `Reached maximum autonomous step horizon (${MAX_AGENT_STEPS} steps).`;
  task.updatedAt = new Date().toISOString();
  orbStateController.handleEvent({
    type: 'desktop:action-completed',
    operationId: task.id,
    detail: task.outcomeSummary,
  });
  emitStatusUpdate(task, task.outcomeSummary);
}

export function listDesktopTasks(): DesktopTaskRecord[] {
  return Array.from(desktopTasksStore.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function getDesktopTask(taskId: string): DesktopTaskRecord | null {
  return desktopTasksStore.get(taskId) || null;
}
