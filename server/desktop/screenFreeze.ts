import { electronBridgeClient, isElectronBridgeConnected } from './electronBridgeClient';

export type ScreenFreezeMode = 'electron_overlay' | 'state_only_no_electron';

export interface ScreenFreezeEvent {
  type: 'freeze' | 'unfreeze' | 'auto_timeout' | 'emergency_unfreeze';
  reason: string;
  mode: ScreenFreezeMode;
  timestamp: string;
}

export interface ScreenFreezeStatus {
  frozen: boolean;
  mode: ScreenFreezeMode;
  reason: string;
  frozenAt: string | null;
  autoUnfreezeAt: string | null;
  timeoutSec: number;
  unfreezeHotkey: string;
  blocksPhysicalInput: boolean;
  preservesJarvisControlChannel: boolean;
  history: ScreenFreezeEvent[];
}

const DEFAULT_TIMEOUT_SEC = 60;
const MIN_TIMEOUT_SEC = 5;
const MAX_TIMEOUT_SEC = 300;
const MAX_HISTORY = 20;
export const SCREEN_UNFREEZE_HOTKEY = 'CommandOrControl+Alt+Shift+U';

let frozen = false;
let currentReason = '';
let currentMode: ScreenFreezeMode = 'state_only_no_electron';
let frozenAt: string | null = null;
let autoUnfreezeAt: string | null = null;
let currentTimeoutSec = DEFAULT_TIMEOUT_SEC;
let watchdogTimer: NodeJS.Timeout | null = null;
let history: ScreenFreezeEvent[] = [];

function pushHistory(evt: ScreenFreezeEvent): void {
  history = [evt, ...history].slice(0, MAX_HISTORY);
}

function clearWatchdog(): void {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

export function getScreenFreezeStatus(): ScreenFreezeStatus {
  const mode: ScreenFreezeMode = isElectronBridgeConnected()
    ? 'electron_overlay'
    : 'state_only_no_electron';
  return {
    frozen,
    mode: frozen ? currentMode : mode,
    reason: currentReason,
    frozenAt,
    autoUnfreezeAt,
    timeoutSec: currentTimeoutSec,
    unfreezeHotkey: SCREEN_UNFREEZE_HOTKEY,
    blocksPhysicalInput: frozen && currentMode === 'electron_overlay',
    preservesJarvisControlChannel: true,
    history,
  };
}

export async function freezeScreenState(options?: {
  reason?: string;
  timeoutSec?: number;
}): Promise<{ ok: boolean; status: ScreenFreezeStatus; note: string }> {
  const reason = String(options?.reason || 'Voice command: Freeze screen overlay').trim().slice(0, 200);
  const rawTimeout = Number(options?.timeoutSec ?? DEFAULT_TIMEOUT_SEC);
  const timeoutSec = Number.isFinite(rawTimeout)
    ? Math.max(MIN_TIMEOUT_SEC, Math.min(MAX_TIMEOUT_SEC, Math.round(rawTimeout)))
    : DEFAULT_TIMEOUT_SEC;

  clearWatchdog();

  const connected = isElectronBridgeConnected();
  let mode: ScreenFreezeMode = connected ? 'electron_overlay' : 'state_only_no_electron';

  if (connected) {
    try {
      await electronBridgeClient.setScreenFreeze({
        frozen: true,
        reason,
        timeoutSec,
      });
    } catch {
      // Fallback honestly to state-only if the bridge refuses or lacks overlay support
      mode = 'state_only_no_electron';
    }
  }

  const now = Date.now();
  frozen = true;
  currentMode = mode;
  currentReason = reason;
  currentTimeoutSec = timeoutSec;
  frozenAt = new Date(now).toISOString();
  autoUnfreezeAt = new Date(now + timeoutSec * 1000).toISOString();

  pushHistory({
    type: 'freeze',
    reason,
    mode,
    timestamp: frozenAt,
  });

  // Always enforce an automatic watchdog release so the screen can never stay locked indefinitely.
  watchdogTimer = setTimeout(() => {
    void unfreezeScreenState({
      reason: `Automatic safety timeout after ${timeoutSec}s`,
      eventType: 'auto_timeout',
    });
  }, timeoutSec * 1000);
  if (typeof watchdogTimer.unref === 'function') {
    watchdogTimer.unref();
  }

  const note =
    mode === 'electron_overlay'
      ? `Safe Electron freeze overlay activated (auto-unfreezes in ${timeoutSec}s or via ${SCREEN_UNFREEZE_HOTKEY} / "unfreeze screen"). Jarvis control channel stays active.`
      : `Freeze state recorded in server only — no Windows Electron desktop shell is attached in this session, so the physical screen was not blocked.`;

  return { ok: true, status: getScreenFreezeStatus(), note };
}

export async function unfreezeScreenState(options?: {
  reason?: string;
  eventType?: 'unfreeze' | 'auto_timeout' | 'emergency_unfreeze';
}): Promise<{ ok: boolean; status: ScreenFreezeStatus; note: string }> {
  const reason = String(options?.reason || 'Screen unfrozen').trim().slice(0, 200);
  const eventType = options?.eventType || 'unfreeze';
  const wasFrozen = frozen;
  const previousMode = currentMode;

  clearWatchdog();

  if (isElectronBridgeConnected()) {
    try {
      await electronBridgeClient.setScreenFreeze({
        frozen: false,
        reason,
      });
    } catch {
      // Keep releasing server-side state cleanly even if Electron disconnected
    }
  }

  frozen = false;
  currentReason = '';
  frozenAt = null;
  autoUnfreezeAt = null;

  if (wasFrozen || eventType !== 'unfreeze') {
    pushHistory({
      type: eventType,
      reason,
      mode: previousMode,
      timestamp: new Date().toISOString(),
    });
  }

  return {
    ok: true,
    status: getScreenFreezeStatus(),
    note: wasFrozen
      ? `Screen unfrozen (${reason}).`
      : 'Screen was already unfrozen and responsive.',
  };
}

export function resetScreenFreezeForTests(): void {
  clearWatchdog();
  frozen = false;
  currentReason = '';
  currentMode = 'state_only_no_electron';
  frozenAt = null;
  autoUnfreezeAt = null;
  currentTimeoutSec = DEFAULT_TIMEOUT_SEC;
  history = [];
}
