import {
  AppControlParams,
  BrowserContextState,
  DiscoveredInstalledApp,
  DisplayInfo,
  FastLaunchResult,
  FocusedControlInfo,
  InstalledAppInfo,
  KeyboardActionParams,
  MouseActionParams,
  PowerShellExecResult,
  StartSearchState,
  UiElementNode,
  WindowEventWaitResult,
  WindowInfo,
} from '../../shared/desktopTypes';

interface RegisteredElectronBridge {
  bridgeUrl: string;
  token: string;
  platform: string;
  displays: DisplayInfo[];
  emergencyStopHotkey: string;
  registeredAt: string;
}

interface LiveVisionFrameBuffer {
  base64: string;
  mimeType: string;
  width: number;
  height: number;
  scaleFactor: number;
  timestamp: string;
  sourceLabel: string;
}

let registeredBridge: RegisteredElectronBridge | null = null;
let latestBrowserVisionFrame: LiveVisionFrameBuffer | null = null;

export function registerElectronBridge(cfg: {
  bridgeUrl: string;
  token: string;
  platform: string;
  displays?: DisplayInfo[];
  emergencyStopHotkey?: string;
}): void {
  const parsed = new URL(cfg.bridgeUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Electron bridge registration must use HTTP or HTTPS.');
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('Electron bridge registration must target localhost only.');
  }
  registeredBridge = {
    bridgeUrl: cfg.bridgeUrl,
    token: cfg.token,
    platform: cfg.platform,
    displays: cfg.displays || [],
    emergencyStopHotkey: cfg.emergencyStopHotkey || 'CommandOrControl+Alt+Backspace',
    registeredAt: new Date().toISOString(),
  };
}

export function isElectronBridgeConnected(): boolean {
  return Boolean(registeredBridge);
}

export function unregisterElectronBridge(): void {
  registeredBridge = null;
}

export function getRegisteredBridgeMeta(): Omit<RegisteredElectronBridge, 'token'> | null {
  if (!registeredBridge) return null;
  const { token: _t, ...rest } = registeredBridge;
  return rest;
}

export function pushBrowserVisionFrame(frame: {
  base64: string;
  mimeType?: string;
  width?: number;
  height?: number;
  scaleFactor?: number;
  sourceLabel?: string;
}): LiveVisionFrameBuffer {
  latestBrowserVisionFrame = {
    base64: frame.base64,
    mimeType: frame.mimeType || 'image/jpeg',
    width: Math.max(1, Number(frame.width || 960)),
    height: Math.max(1, Number(frame.height || 540)),
    scaleFactor: Math.max(0.5, Number(frame.scaleFactor || 1)),
    timestamp: new Date().toISOString(),
    sourceLabel: frame.sourceLabel || 'Browser Screen Share',
  };
  return latestBrowserVisionFrame;
}

export function getLatestBrowserVisionFrame(): LiveVisionFrameBuffer | null {
  return latestBrowserVisionFrame;
}

async function callElectronBridge<T>(method: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (!registeredBridge) {
    throw new Error('Electron desktop shell is not connected to this session.');
  }
  const res = await fetch(registeredBridge.bridgeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-jarvis-bridge-token': registeredBridge.token,
    },
    body: JSON.stringify({ method, payload }),
  });
  const data = (await res.json()) as { ok?: boolean; result?: T; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Electron bridge call failed (${method}).`);
  }
  return data.result as T;
}

export const electronBridgeClient = {
  isConnected: isElectronBridgeConnected,
  async captureScreen(options?: {
    scope?: 'full' | 'window' | 'region';
    displayId?: string;
    windowTitle?: string;
    region?: { x: number; y: number; width: number; height: number };
    format?: 'png' | 'jpeg';
  }): Promise<{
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
    dataUrl: string;
    base64: string;
    mimeType: string;
    displays: DisplayInfo[];
  }> {
    return callElectronBridge('captureScreen', options || {});
  },
  async getDisplays(): Promise<DisplayInfo[]> {
    return callElectronBridge('getDisplays');
  },
  async listWindows(): Promise<WindowInfo[]> {
    return callElectronBridge('listWindows');
  },
  async inspectForegroundWindow(): Promise<WindowInfo | null> {
    return callElectronBridge('inspectForegroundWindow');
  },
  async inspectFocusedControl(): Promise<FocusedControlInfo | null> {
    return callElectronBridge('inspectFocusedControl');
  },
  async inspectSearchState(): Promise<StartSearchState | null> {
    return callElectronBridge('inspectSearchState');
  },
  async inspectBrowserContext(): Promise<BrowserContextState[]> {
    return callElectronBridge('inspectBrowserContext');
  },
  async waitForWindowEvent(params: {
    target?: string;
    targetTitles?: string[];
    excludeHandles?: string[];
    timeoutMs?: number;
  }): Promise<WindowEventWaitResult | null> {
    return callElectronBridge('waitForWindowEvent', params || {});
  },
  async listApps(): Promise<InstalledAppInfo[]> {
    return callElectronBridge('listApps');
  },
  async discoverInstalledApps(): Promise<DiscoveredInstalledApp[]> {
    return callElectronBridge('discoverInstalledApps');
  },
  async fastLaunchInstalledApp(appName: string, timeoutMs = 2200): Promise<FastLaunchResult> {
    return callElectronBridge('fastLaunchInstalledApp', { appName, timeoutMs });
  },
  async runPowerShell(command: string, timeoutMs = 10000): Promise<PowerShellExecResult> {
    return callElectronBridge('runPowerShell', { command, timeoutMs });
  },
  async getSystemStats(): Promise<{
    batteryPercent?: number | null;
    batteryCharging?: boolean | null;
    diskFreeGb?: number | null;
    diskTotalGb?: number | null;
    diskUsedPct?: number | null;
  } | null> {
    return callElectronBridge('getSystemStats');
  },
  async queryUiaElements(maxElements = 75): Promise<UiElementNode[]> {
    return callElectronBridge('queryUia', { maxElements });
  },
  async driveNativeFileDialog(params: {
    selectedValue: string;
    confirm?: boolean;
  }): Promise<{
    ok: boolean;
    method: string;
    className?: string;
    valueSet?: boolean;
    invoked?: boolean;
    error?: string;
  }> {
    return callElectronBridge('driveNativeFileDialog', { ...params });
  },
  async mouseAction(params: MouseActionParams): Promise<{ ok: boolean; cursor?: { x: number; y: number } }> {
    return callElectronBridge('mouseAction', { ...params });
  },
  async keyboardAction(params: KeyboardActionParams): Promise<{ ok: boolean }> {
    return callElectronBridge('keyboardAction', { ...params });
  },
  async appControl(params: AppControlParams): Promise<Record<string, unknown>> {
    return callElectronBridge('appControl', { ...params });
  },
  async readClipboard(): Promise<{ text: string }> {
    return callElectronBridge('readClipboard');
  },
  async writeClipboard(text: string): Promise<{ ok: boolean }> {
    return callElectronBridge('writeClipboard', { text });
  },
  async setScreenFreeze(params: {
    frozen: boolean;
    reason?: string;
    timeoutSec?: number;
  }): Promise<{ ok: boolean; frozen: boolean; autoUnfreezeAt: string | null }> {
    return callElectronBridge('setScreenFreeze', { ...params });
  },
  async getScreenFreezeStatus(): Promise<{
    frozen: boolean;
    reason: string;
    autoUnfreezeAt: string | null;
  }> {
    return callElectronBridge('getScreenFreezeStatus', {});
  },
  async emergencyStop(reason?: string): Promise<{ ok: boolean }> {
    return callElectronBridge('emergencyStop', { reason });
  },
};
