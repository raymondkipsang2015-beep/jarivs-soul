import { app, BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { win32Driver } from './win32Bridge.mjs';
import {
  DEFAULT_ORB_SETTINGS,
  clampOrbPositionToDisplays,
  computeCompactMenuBounds,
  computeOrbWindowSize,
  sanitizeOrbSettings,
} from './orbGeometry.mjs';
import { ensureBackendServerRunning, stopEmbeddedServer } from './serverLauncher.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SERVER_URL = process.env.JARVIS_SERVER_URL || 'http://127.0.0.1:3000';
const BRIDGE_TOKEN = crypto.randomBytes(32).toString('hex');
const EMERGENCY_SHORTCUT = 'CommandOrControl+Alt+Backspace';
const UNFREEZE_SHORTCUT = 'CommandOrControl+Alt+Shift+U';

let mainWindow = null;
let orbWindow = null;
let orbMenuWindow = null;
let freezeOverlayWindows = [];
let freezeState = {
  frozen: false,
  reason: '',
  autoUnfreezeAt: null,
};
let freezeWatchdogTimer = null;
let bridgeServer = null;
let bridgePort = 0;
let embeddedServerChild = null;
let isQuitting = false;
let orbSettings = sanitizeOrbSettings(DEFAULT_ORB_SETTINGS);
let latestOrbState = null;
let orbStreamAbort = null;
let tray = null;
let bridgeHeartbeatTimer = null;
let localSettingsLoaded = false;
let rendererCrashTimestamps = [];

const ORB_MENU_WIDTH = 256;
const ORB_MENU_HEIGHT = 408;
const MAX_BRIDGE_BODY_BYTES = 32 * 1024 * 1024;

// Single-instance lock prevents duplicate background Jarvis processes competing for mic/ports
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}
const SERVER_ORIGIN = (() => {
  try {
    return new URL(SERVER_URL).origin;
  } catch {
    return 'http://127.0.0.1:3000';
  }
})();

function isAllowedAuthPopupUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.origin === SERVER_ORIGIN) return true;
    const h = parsed.hostname.toLowerCase();
    return (
      h === 'accounts.google.com' ||
      h.endsWith('.firebaseapp.com') ||
      h.endsWith('.web.app') ||
      h === 'apis.google.com'
    );
  } catch {
    return false;
  }
}

function attachWindowNavigationGuards(win, { allowAuthPopups = false } = {}) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (allowAuthPopups && isAllowedAuthPopupUrl(url)) {
      return { action: 'allow' };
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') {
        void shell.openExternal(url);
      }
    } catch {
      // ignore invalid URL
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsed = new URL(navigationUrl);
      if (parsed.origin === SERVER_ORIGIN) return;
      if (allowAuthPopups && isAllowedAuthPopupUrl(navigationUrl)) return;
    } catch {
      // fall through to prevent
    }
    event.preventDefault();
  });
}

function getOrbSettingsPath() {
  return path.join(app.getPath('userData'), 'orb-settings.json');
}

function loadLocalOrbSettings() {
  try {
    const filePath = getOrbSettingsPath();
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      orbSettings = sanitizeOrbSettings(parsed, DEFAULT_ORB_SETTINGS);
      localSettingsLoaded = true;
      return orbSettings;
    }
  } catch {
    // Keep sanitized defaults
  }
  orbSettings = sanitizeOrbSettings(DEFAULT_ORB_SETTINGS);
  localSettingsLoaded = false;
  return orbSettings;
}

function saveLocalOrbSettings(nextSettings) {
  try {
    const filePath = getOrbSettingsPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(nextSettings, null, 2), 'utf8');
    localSettingsLoaded = true;
  } catch {
    // Non-fatal in locked down FS
  }
}

async function syncOrbSettingsToServer(settingsToPush) {
  try {
    await fetch(`${SERVER_URL}/api/orb/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsToPush),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Backend may still be booting
  }
}

function broadcastToRendererWindows(channel, payload) {
  for (const win of [mainWindow, orbWindow, orbMenuWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function getDisplaysList() {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().map((d, idx) => ({
    id: String(d.id),
    label: d.label || `Display ${idx + 1}`,
    bounds: d.bounds,
    workArea: d.workArea,
    scaleFactor: d.scaleFactor || 1,
    isPrimary: d.id === primary.id,
  }));
}

function applyOrbWindowGeometry() {
  if (!orbWindow || orbWindow.isDestroyed()) return;
  const winSize = computeOrbWindowSize(orbSettings.sizePx);
  const currentBounds = orbWindow.getBounds();
  const targetPos = clampOrbPositionToDisplays(
    orbSettings.position ?? { x: currentBounds.x, y: currentBounds.y },
    getDisplaysList(),
    winSize,
  );

  orbWindow.setResizable(true);
  orbWindow.setBounds({
    x: targetPos.x,
    y: targetPos.y,
    width: winSize,
    height: winSize,
  });
  orbWindow.setResizable(false);

  if (orbSettings.alwaysOnTop) {
    orbWindow.setAlwaysOnTop(true, 'screen-saver');
  } else {
    orbWindow.setAlwaysOnTop(false);
  }
  orbWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  if (orbSettings.enabled) {
    if (!orbWindow.isVisible()) {
      orbWindow.showInactive();
    }
  } else if (orbWindow.isVisible()) {
    orbWindow.hide();
    closeOrbMenuWindow();
  }
}

function applyOrbSettingsUpdate(patch, { pushToServer = true } = {}) {
  const next = sanitizeOrbSettings(patch, orbSettings);
  const changed = JSON.stringify(next) !== JSON.stringify(orbSettings);
  orbSettings = next;
  if (changed) {
    saveLocalOrbSettings(orbSettings);
  }
  if (!orbWindow || orbWindow.isDestroyed()) {
    if (orbSettings.enabled) createOrbWindow();
  } else {
    applyOrbWindowGeometry();
  }
  broadcastToRendererWindows('jarvis:orb-settings', orbSettings);
  updateTrayMenu();
  if (pushToServer && changed) {
    void syncOrbSettingsToServer(orbSettings);
  }
  return orbSettings;
}

function focusMainWindowForCommand(command) {
  if (command !== 'open-chat' && command !== 'view-task' && command !== 'open-settings') {
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  // Ensure main window never obscures the always-on-top floating orb
  if (orbWindow && !orbWindow.isDestroyed() && orbSettings.enabled && orbSettings.alwaysOnTop) {
    orbWindow.setAlwaysOnTop(true, 'screen-saver');
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createOrbTrayIcon() {
  const size = 24;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      const px = rowStart + 1 + x * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      if (d <= 4.2) {
        // Luminous white-blue core
        r = 186; g = 230; b = 253; a = 255;
      } else if (d <= 7.8) {
        // Electric blue inner sphere
        r = 37; g = 99; b = 235; a = 255;
      } else if (d <= 10.6) {
        // Futuristic crimson-red outer energy ring
        r = 239; g = 68; b = 68; a = 245;
      } else if (d <= 11.4) {
        r = 248; g = 113; b = 113; a = 110;
      }
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}

function dispatchTrayCommand(command) {
  if (command === 'quit-assistant') {
    isQuitting = true;
    app.quit();
    return;
  }
  if (command === 'toggle-orb') {
    applyOrbSettingsUpdate({ enabled: !orbSettings.enabled }, { pushToServer: true });
    updateTrayMenu();
    return;
  }
  focusMainWindowForCommand(command);
  mainWindow?.webContents.send('jarvis:orb-command', { command, payload: {} });
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Jarvis-Soul Always-Awake', enabled: false },
    { type: 'separator' },
    { label: 'Open Jarvis-Soul', click: () => dispatchTrayCommand('open-chat') },
    { label: 'Activate / Stop Voice', click: () => dispatchTrayCommand('activate-voice') },
    { label: 'Toggle Hands-Free Wake ("Hey Jarvis")', click: () => dispatchTrayCommand('toggle-hands-free') },
    { label: 'Toggle Camera Vision', click: () => dispatchTrayCommand('toggle-camera') },
    {
      label: orbSettings.enabled ? 'Hide Floating Orb' : 'Show Floating Orb',
      click: () => dispatchTrayCommand('toggle-orb'),
    },
    { type: 'separator' },
    {
      label: 'Emergency Stop',
      click: () => {
        void handleBridgeAction('emergencyStop', { reason: 'System tray emergency stop' });
        void fetch(`${SERVER_URL}/api/desktop/emergency-stop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(4000),
          body: JSON.stringify({ reason: 'System tray emergency stop' }),
        }).catch(() => undefined);
      },
    },
    { type: 'separator' },
    { label: 'Quit Jarvis-Soul', click: () => dispatchTrayCommand('quit-assistant') },
  ]);
  tray.setContextMenu(menu);
}

function createSystemTray() {
  if (tray && !tray.isDestroyed()) return tray;
  try {
    tray = new Tray(createOrbTrayIcon());
    tray.setToolTip('Jarvis-Soul — Always-Awake Assistant');
    tray.on('click', () => dispatchTrayCommand('open-chat'));
    updateTrayMenu();
  } catch {
    // Non-fatal in headless Linux environments without a system tray daemon
    tray = null;
  }
  return tray;
}

async function captureDesktopFrame(options = {}) {
  const displays = getDisplaysList();
  const targetDisplay =
    displays.find((d) => d.id === String(options.displayId || '')) ||
    displays.find((d) => d.isPrimary) ||
    displays[0];

  const physWidth = Math.max(640, Math.round(targetDisplay.bounds.width * targetDisplay.scaleFactor));
  const physHeight = Math.max(480, Math.round(targetDisplay.bounds.height * targetDisplay.scaleFactor));
  const captureWidth = Math.min(3840, physWidth);
  const captureHeight = Math.min(2160, physHeight);

  const scope = options.scope === 'window' ? 'window' : options.scope === 'region' ? 'region' : 'full';
  const types = scope === 'window' ? ['window', 'screen'] : ['screen'];

  const sources = await desktopCapturer.getSources({
    types,
    thumbnailSize: { width: captureWidth, height: captureHeight },
    fetchWindowIcons: false,
  });

  let chosen = sources[0];
  if (scope === 'full' || scope === 'region') {
    chosen =
      sources.find((s) => String(s.display_id) === targetDisplay.id) ||
      sources[0];
  } else if (scope === 'window' && options.windowTitle) {
    const needle = String(options.windowTitle).toLowerCase();
    chosen = sources.find((s) => s.name.toLowerCase().includes(needle)) || sources[0];
  }

  if (!chosen) {
    throw new Error('No screen capture source returned by Electron desktopCapturer.');
  }

  let img = chosen.thumbnail;
  if (scope === 'region' && options.region) {
    const r = options.region;
    const size = img.getSize();
    const rx = Math.max(0, Math.min(size.width - 2, Math.round(r.x)));
    const ry = Math.max(0, Math.min(size.height - 2, Math.round(r.y)));
    const rw = Math.max(2, Math.min(size.width - rx, Math.round(r.width)));
    const rh = Math.max(2, Math.min(size.height - ry, Math.round(r.height)));
    img = img.crop({ x: rx, y: ry, width: rw, height: rh });
  }

  const size = img.getSize();
  const useJpeg = options.format === 'jpeg';
  const encodedBuffer = useJpeg ? img.toJPEG(80) : img.toPNG();
  const mimeType = useJpeg ? 'image/jpeg' : 'image/png';
  const b64 = encodedBuffer.toString('base64');
  const dataUrl = `data:${mimeType};base64,${b64}`;

  return {
    timestamp: new Date().toISOString(),
    displayId: targetDisplay.id,
    width: size.width,
    height: size.height,
    physWidth,
    physHeight,
    displayOriginX: Math.round(targetDisplay.bounds.x * targetDisplay.scaleFactor),
    displayOriginY: Math.round(targetDisplay.bounds.y * targetDisplay.scaleFactor),
    scaleFactor: targetDisplay.scaleFactor,
    scope,
    region: options.region,
    dataUrl,
    base64: b64,
    mimeType,
    displays,
  };
}

async function handleBridgeAction(method, payload = {}) {
  switch (method) {
    case 'capabilities':
      return {
        platform: process.platform,
        electronConnected: true,
        windowsNativeAvailable: win32Driver.isWindowsHost(),
        uiaAvailable: win32Driver.isWindowsHost(),
        mouseKeyboardAvailable: win32Driver.isWindowsHost(),
        multiMonitorAvailable: true,
        displays: getDisplaysList(),
        emergencyStopHotkey: EMERGENCY_SHORTCUT,
      };
    case 'getDisplays':
      return getDisplaysList();
    case 'captureScreen':
      return captureDesktopFrame(payload);
    case 'listWindows':
      return win32Driver.isWindowsHost() ? win32Driver.listWindows() : [];
    case 'inspectForegroundWindow':
      return win32Driver.isWindowsHost() ? win32Driver.inspectForegroundWindow() : null;
    case 'inspectFocusedControl':
      return win32Driver.isWindowsHost() ? win32Driver.inspectFocusedControl() : null;
    case 'inspectSearchState':
      return win32Driver.isWindowsHost() ? win32Driver.inspectSearchState() : null;
    case 'inspectBrowserContext':
      return win32Driver.isWindowsHost() ? win32Driver.inspectBrowserContext() : [];
    case 'waitForWindowEvent':
      return win32Driver.isWindowsHost() ? win32Driver.waitForWindowEvent(payload) : null;
    case 'listApps':
      return win32Driver.isWindowsHost()
        ? win32Driver.appControl({ action: 'list_apps' })
        : [];
    case 'discoverInstalledApps':
      return win32Driver.isWindowsHost() ? win32Driver.discoverInstalledApps() : [];
    case 'fastLaunchInstalledApp':
      if (!win32Driver.isWindowsHost()) {
        throw new Error('Installed app fast launcher requires Windows.');
      }
      return win32Driver.fastLaunchInstalledApp(payload.appName, payload.timeoutMs);
    case 'runPowerShell':
      if (!win32Driver.isWindowsHost()) {
        throw new Error('Fast PowerShell runner requires Windows.');
      }
      return win32Driver.runPowerShell(payload.command, payload.timeoutMs);
    case 'getSystemStats':
      return win32Driver.isWindowsHost() ? win32Driver.getSystemStats() : null;
    case 'queryUia':
      return win32Driver.isWindowsHost()
        ? win32Driver.queryUiaElements(payload.maxElements || 75)
        : [];
    case 'driveNativeFileDialog':
      return win32Driver.isWindowsHost()
        ? win32Driver.driveNativeFileDialog(payload)
        : { ok: false, method: 'non_windows', error: 'Native #32770 file dialog UIA requires Windows.' };
    case 'mouseAction':
      return win32Driver.mouseAction(payload);
    case 'keyboardAction':
      return win32Driver.keyboardAction(payload);
    case 'appControl':
      return win32Driver.appControl(payload);
    case 'readClipboard':
      return { text: clipboard.readText() };
    case 'writeClipboard':
      clipboard.writeText(String(payload.text || ''));
      return { ok: true };
    case 'setScreenFreeze':
      return setScreenFreezeOverlay(payload);
    case 'getScreenFreezeStatus':
      return { ...freezeState };
    case 'emergencyStop':
      // Emergency stop always releases any active screen freeze overlay so the user is never locked out.
      clearScreenFreezeOverlay('Emergency stop triggered');
      if (win32Driver.isWindowsHost()) {
        await win32Driver.releaseInputs().catch(() => undefined);
      }
      mainWindow?.webContents.send('jarvis:emergency-stop-triggered', {
        reason: payload.reason || 'Electron emergency stop activated',
        timestamp: new Date().toISOString(),
      });
      return { ok: true };
    default:
      throw new Error(`Unknown Electron bridge method: ${method}`);
  }
}

function startLocalHttpBridge() {
  return new Promise((resolve) => {
    bridgeServer = http.createServer(async (req, res) => {
      if (req.socket.remoteAddress !== '127.0.0.1' && req.socket.remoteAddress !== '::1' && req.socket.remoteAddress !== '::ffff:127.0.0.1') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Localhost only' }));
        return;
      }
      if (req.headers['x-jarvis-bridge-token'] !== BRIDGE_TOKEN) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized bridge request' }));
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      const chunks = [];
      let totalBytes = 0;
      let abortedTooLarge = false;
      req.on('error', () => {
        if (!res.writableEnded) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Bridge request stream error' }));
        }
      });
      req.on('data', (c) => {
        if (abortedTooLarge) return;
        totalBytes += c.length;
        if (totalBytes > MAX_BRIDGE_BODY_BYTES) {
          abortedTooLarge = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Bridge payload exceeds 32 MB limit' }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', async () => {
        if (abortedTooLarge || res.writableEnded) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const result = await handleBridgeAction(body.method, body.payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
      });
    });

    bridgeServer.on('error', (err) => {
      console.error('Electron HTTP bridge error:', err);
    });

    bridgeServer.listen(0, '127.0.0.1', () => {
      const addr = bridgeServer.address();
      bridgePort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(bridgePort);
    });
  });
}

async function registerBackendBridge() {
  if (!bridgePort) return false;
  try {
    const res = await fetch(`${SERVER_URL}/api/desktop/electron/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(6000),
      body: JSON.stringify({
        bridgeUrl: `http://127.0.0.1:${bridgePort}`,
        token: BRIDGE_TOKEN,
        platform: process.platform,
        displays: getDisplaysList(),
        emergencyStopHotkey: EMERGENCY_SHORTCUT,
      }),
    });
    if (res.ok && localSettingsLoaded) {
      await syncOrbSettingsToServer(orbSettings);
    }
    return res.ok;
  } catch {
    // Backend may still be starting or restarting; heartbeat retries automatically
    return false;
  }
}

function startBridgeHeartbeat() {
  if (bridgeHeartbeatTimer) clearInterval(bridgeHeartbeatTimer);
  void registerBackendBridge();
  bridgeHeartbeatTimer = setInterval(() => {
    if (isQuitting) return;
    void registerBackendBridge();
  }, 15000);
  bridgeHeartbeatTimer.unref?.();
}

async function startOrbSseSubscription() {
  while (!isQuitting) {
    orbStreamAbort = new AbortController();
    try {
      const res = await fetch(`${SERVER_URL}/api/orb/stream`, {
        signal: orbStreamAbort.signal,
        headers: { Accept: 'text/event-stream' },
      });
      if (!res.ok || !res.body) {
        throw new Error(`Orb SSE HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!isQuitting) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');

          for (const line of rawEvent.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try {
              const packet = JSON.parse(line.slice(6));
              if (packet.type === 'initial') {
                if (packet.state) {
                  latestOrbState = packet.state;
                  broadcastToRendererWindows('jarvis:orb-state', packet.state);
                }
                if (packet.settings) {
                  if (localSettingsLoaded) {
                    void syncOrbSettingsToServer(orbSettings);
                  } else {
                    applyOrbSettingsUpdate(packet.settings, { pushToServer: false });
                  }
                }
              } else if (packet.type === 'state' && packet.state) {
                latestOrbState = packet.state;
                broadcastToRendererWindows('jarvis:orb-state', packet.state);
              } else if (packet.type === 'settings' && packet.settings) {
                applyOrbSettingsUpdate(packet.settings, { pushToServer: false });
              } else if (packet.type === 'command' && packet.command) {
                focusMainWindowForCommand(packet.command);
                mainWindow?.webContents.send('jarvis:orb-command', packet);
              }
            } catch {
              // Ignore malformed SSE packet
            }
          }
        }
      }
    } catch {
      if (isQuitting) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#090C12',
    title: 'Jarvis-Soul Desktop Agent',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep wake-word monitoring and voice recovery unthrottled when hidden to system tray
      backgroundThrottling: false,
    },
  });

  let loadRetries = 0;
  attachWindowNavigationGuards(mainWindow, { allowAuthPopups: true });
  mainWindow.loadURL(SERVER_URL);
  mainWindow.webContents.on('did-fail-load', () => {
    if (loadRetries < 4) {
      loadRetries += 1;
      setTimeout(() => {
        mainWindow?.loadURL(SERVER_URL).catch(() => undefined);
      }, 1200);
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    const now = Date.now();
    rendererCrashTimestamps = rendererCrashTimestamps.filter((t) => now - t < 60_000);
    rendererCrashTimestamps.push(now);
    const shouldReload = !isQuitting && details.reason !== 'clean-exit' && rendererCrashTimestamps.length <= 3;
    void fetch(`${SERVER_URL}/api/desktop/recovery/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(3000),
      body: JSON.stringify({
        level: 'error',
        category: 'renderer',
        message: shouldReload
          ? `Electron renderer process exited (${details.reason}). Reload attempt ${rendererCrashTimestamps.length}/3.`
          : `Electron renderer process exited repeatedly (${details.reason}, ${rendererCrashTimestamps.length}x in 60s). Auto-reload halted to prevent crash loop.`,
      }),
    }).catch(() => undefined);
    if (shouldReload) {
      mainWindow?.reload();
    }
  });
  mainWindow.on('unresponsive', () => {
    void fetch(`${SERVER_URL}/api/desktop/recovery/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(3000),
      body: JSON.stringify({
        level: 'warn',
        category: 'renderer',
        message: 'Main Electron window became unresponsive.',
      }),
    }).catch(() => undefined);
  });
  mainWindow.on('responsive', () => {
    void fetch(`${SERVER_URL}/api/desktop/recovery/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(3000),
      body: JSON.stringify({
        level: 'info',
        category: 'renderer',
        message: 'Main Electron window recovered responsiveness.',
      }),
    }).catch(() => undefined);
  });
  mainWindow.webContents.on('did-finish-load', () => {
    void registerBackendBridge();
  });
  mainWindow.on('close', (event) => {
    // Hide to system tray so wake-word listening, background server, and floating orb remain alive
    if (!isQuitting && tray && !tray.isDestroyed()) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (!isQuitting && (!tray || tray.isDestroyed())) {
      isQuitting = true;
      orbStreamAbort?.abort();
      if (orbMenuWindow && !orbMenuWindow.isDestroyed()) orbMenuWindow.destroy();
      if (orbWindow && !orbWindow.isDestroyed()) orbWindow.destroy();
      app.quit();
    }
  });
}

function createOrbWindow() {
  if (orbWindow && !orbWindow.isDestroyed()) return orbWindow;
  const winSize = computeOrbWindowSize(orbSettings.sizePx);
  const pos = clampOrbPositionToDisplays(orbSettings.position, getDisplaysList(), winSize);

  orbWindow = new BrowserWindow({
    width: winSize,
    height: winSize,
    x: pos.x,
    y: pos.y,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    backgroundColor: '#00000000',
    show: Boolean(orbSettings.enabled),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (orbSettings.alwaysOnTop) {
    orbWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  orbWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // Keep transparent surrounding overlay click-through; orb canvas toggles capture on hover
  orbWindow.setIgnoreMouseEvents(true, { forward: true });

  let orbRetries = 0;
  const orbUrl = `${SERVER_URL}/?view=orb`;
  attachWindowNavigationGuards(orbWindow, { allowAuthPopups: false });
  orbWindow.loadURL(orbUrl);
  orbWindow.webContents.on('did-fail-load', () => {
    if (orbRetries < 5) {
      orbRetries += 1;
      setTimeout(() => {
        if (orbWindow && !orbWindow.isDestroyed()) {
          orbWindow.loadURL(orbUrl).catch(() => undefined);
        }
      }, 1200);
    }
  });
  orbWindow.webContents.on('render-process-gone', (_e, details) => {
    if (!isQuitting && details.reason !== 'clean-exit' && orbWindow && !orbWindow.isDestroyed()) {
      orbWindow.loadURL(orbUrl).catch(() => undefined);
    }
  });
  orbWindow.webContents.on('did-finish-load', () => {
    if (latestOrbState) {
      orbWindow?.webContents.send('jarvis:orb-state', latestOrbState);
    }
    orbWindow?.webContents.send('jarvis:orb-settings', orbSettings);
  });
  orbWindow.on('closed', () => {
    orbWindow = null;
  });

  return orbWindow;
}

function closeOrbMenuWindow() {
  if (orbMenuWindow && !orbMenuWindow.isDestroyed()) {
    orbMenuWindow.hide();
  }
}

function openOrbMenuWindow() {
  if (!orbWindow || orbWindow.isDestroyed()) return;
  const orbBounds = orbWindow.getBounds();
  const menuBounds = computeCompactMenuBounds(
    orbBounds,
    ORB_MENU_WIDTH,
    ORB_MENU_HEIGHT,
    getDisplaysList(),
  );

  if (orbMenuWindow && !orbMenuWindow.isDestroyed()) {
    orbMenuWindow.setBounds(menuBounds);
    if (latestOrbState) {
      orbMenuWindow.webContents.send('jarvis:orb-state', latestOrbState);
    }
    orbMenuWindow.webContents.send('jarvis:orb-settings', orbSettings);
    orbMenuWindow.show();
    orbMenuWindow.focus();
    return;
  }

  orbMenuWindow = new BrowserWindow({
    width: menuBounds.width,
    height: menuBounds.height,
    x: menuBounds.x,
    y: menuBounds.y,
    transparent: true,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  orbMenuWindow.setAlwaysOnTop(true, 'screen-saver');
  orbMenuWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const menuUrl = `${SERVER_URL}/?view=orb-menu`;
  attachWindowNavigationGuards(orbMenuWindow, { allowAuthPopups: false });
  orbMenuWindow.loadURL(menuUrl);
  orbMenuWindow.webContents.on('did-finish-load', () => {
    if (latestOrbState) {
      orbMenuWindow?.webContents.send('jarvis:orb-state', latestOrbState);
    }
    orbMenuWindow?.webContents.send('jarvis:orb-settings', orbSettings);
  });
  orbMenuWindow.on('blur', () => {
    closeOrbMenuWindow();
  });
  orbMenuWindow.on('closed', () => {
    orbMenuWindow = null;
  });
}

function escapeFreezeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clearScreenFreezeOverlay(reason = 'Unfrozen') {
  if (freezeWatchdogTimer) {
    clearTimeout(freezeWatchdogTimer);
    freezeWatchdogTimer = null;
  }
  for (const win of freezeOverlayWindows) {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
  }
  freezeOverlayWindows = [];
  freezeState = {
    frozen: false,
    reason,
    autoUnfreezeAt: null,
  };
  broadcastToRendererWindows('jarvis:screen-freeze', { ...freezeState });
  return { ok: true, ...freezeState };
}

function setScreenFreezeOverlay(payload = {}) {
  const wantFreeze = Boolean(payload.frozen);
  if (!wantFreeze) {
    return clearScreenFreezeOverlay(String(payload.reason || 'Screen unfrozen'));
  }

  clearScreenFreezeOverlay('Replacing active overlay');
  const reason = String(payload.reason || 'Screen frozen by Jarvis').slice(0, 180);
  const rawSec = Number(payload.timeoutSec ?? 60);
  const timeoutSec = Number.isFinite(rawSec) ? Math.max(5, Math.min(300, Math.round(rawSec))) : 60;
  const autoUnfreezeAt = new Date(Date.now() + timeoutSec * 1000).toISOString();

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;overflow:hidden;background:rgba(9,12,18,0.88);
      color:#f1f5f9;font-family:system-ui,-apple-system,Segoe UI,sans-serif;display:flex;
      align-items:center;justify-content:center;user-select:none;cursor:not-allowed;}
    .card{max-width:460px;padding:28px 34px;border:1px solid rgba(56,189,248,0.35);
      border-radius:16px;background:rgba(15,23,42,0.92);text-align:center;box-shadow:0 24px 64px rgba(0,0,0,0.6);}
    h1{margin:0 0 10px;font-size:20px;letter-spacing:0.04em;color:#38bdf8;}
    p{margin:6px 0;font-size:13px;line-height:1.5;color:#cbd5e1;}
    .hint{margin-top:14px;font-size:12px;color:#94a3b8;}
    kbd{padding:2px 6px;border-radius:5px;border:1px solid #475569;background:#1e293b;color:#f8fafc;}
  </style></head><body><div class="card">
    <h1>Screen Freeze Active</h1>
    <p>${escapeFreezeHtml(reason)}</p>
    <p>Mouse and keyboard input to underlying windows is paused by Jarvis overlay.</p>
    <p class="hint">Say <b>"Unfreeze screen"</b>, press <kbd>Ctrl+Alt+Shift+U</kbd>, or press emergency stop <kbd>Ctrl+Alt+Backspace</kbd>.<br/>Auto-releases in <span id="t">${timeoutSec}</span>s.</p>
  </div><script>
    let left=${timeoutSec};const el=document.getElementById('t');
    setInterval(()=>{left=Math.max(0,left-1);if(el)el.textContent=String(left);},1000);
  </script></body></html>`;

  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  for (const d of screen.getAllDisplays()) {
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      hasShadow: false,
      backgroundColor: '#CC090C12',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    attachWindowNavigationGuards(win, { allowAuthPopups: false });
    win.on('closed', () => {
      freezeOverlayWindows = freezeOverlayWindows.filter((w) => w !== win);
    });
    win.loadURL(dataUrl).catch(() => undefined);
    freezeOverlayWindows.push(win);
  }

  freezeState = {
    frozen: true,
    reason,
    autoUnfreezeAt,
  };
  broadcastToRendererWindows('jarvis:screen-freeze', { ...freezeState });

  freezeWatchdogTimer = setTimeout(() => {
    clearScreenFreezeOverlay(`Auto-released after ${timeoutSec}s safety timeout`);
    void fetch(`${SERVER_URL}/api/desktop/freeze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ frozen: false, reason: 'Electron watchdog auto-timeout' }),
    }).catch(() => undefined);
  }, timeoutSec * 1000);

  return { ok: true, ...freezeState };
}

function registerIpcHandlers() {
  ipcMain.handle('jarvis:capabilities', () => handleBridgeAction('capabilities'));
  ipcMain.handle('jarvis:get-displays', () => handleBridgeAction('getDisplays'));
  ipcMain.handle('jarvis:capture-screen', (_e, opts) => handleBridgeAction('captureScreen', opts));
  ipcMain.handle('jarvis:list-windows', () => handleBridgeAction('listWindows'));
  ipcMain.handle('jarvis:inspect-foreground-window', () => handleBridgeAction('inspectForegroundWindow'));
  ipcMain.handle('jarvis:inspect-focused-control', () => handleBridgeAction('inspectFocusedControl'));
  ipcMain.handle('jarvis:inspect-search-state', () => handleBridgeAction('inspectSearchState'));
  ipcMain.handle('jarvis:inspect-browser-context', () => handleBridgeAction('inspectBrowserContext'));
  ipcMain.handle('jarvis:wait-for-window-event', (_e, opts) => handleBridgeAction('waitForWindowEvent', opts));
  ipcMain.handle('jarvis:list-apps', () => handleBridgeAction('listApps'));
  ipcMain.handle('jarvis:query-uia', (_e, opts) => handleBridgeAction('queryUia', opts));
  ipcMain.handle('jarvis:drive-native-file-dialog', (_e, opts) =>
    handleBridgeAction('driveNativeFileDialog', opts),
  );
  ipcMain.handle('jarvis:mouse-action', (_e, params) => handleBridgeAction('mouseAction', params));
  ipcMain.handle('jarvis:keyboard-action', (_e, params) => handleBridgeAction('keyboardAction', params));
  ipcMain.handle('jarvis:app-control', (_e, params) => handleBridgeAction('appControl', params));
  ipcMain.handle('jarvis:read-clipboard', () => handleBridgeAction('readClipboard'));
  ipcMain.handle('jarvis:write-clipboard', (_e, text) => handleBridgeAction('writeClipboard', { text }));
  ipcMain.handle('jarvis:set-screen-freeze', (_e, params) => handleBridgeAction('setScreenFreeze', params));
  ipcMain.handle('jarvis:get-screen-freeze-status', () => handleBridgeAction('getScreenFreezeStatus'));
  ipcMain.handle('jarvis:get-system-stats', () => handleBridgeAction('getSystemStats'));
  ipcMain.handle('jarvis:get-startup-setting', () => {
    try {
      const info = app.getLoginItemSettings();
      return { ok: true, openAtLogin: Boolean(info.openAtLogin) };
    } catch (err) {
      return { ok: false, openAtLogin: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle('jarvis:set-startup-setting', (_e, enabled) => {
    const openAtLogin = Boolean(enabled);
    try {
      app.setLoginItemSettings({ openAtLogin, path: process.execPath });
      void fetch(`${SERVER_URL}/api/desktop/recovery/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify({
          level: 'info',
          category: 'startup',
          message: openAtLogin ? 'Enabled launch at Windows startup.' : 'Disabled launch at Windows startup.',
        }),
      }).catch(() => undefined);
      return { ok: true, openAtLogin };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void fetch(`${SERVER_URL}/api/desktop/recovery/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(3000),
        body: JSON.stringify({
          level: 'error',
          category: 'startup',
          message: `Failed to update startup setting: ${msg}`,
        }),
      }).catch(() => undefined);
      return { ok: false, openAtLogin: false, error: msg };
    }
  });
  ipcMain.handle('jarvis:emergency-stop', (_e, reason) => handleBridgeAction('emergencyStop', { reason }));

  // --- Floating Neural AI Orb IPC Channels ---
  ipcMain.handle('jarvis:orb-get-snapshot', async () => {
    if (!latestOrbState) {
      try {
        const res = await fetch(`${SERVER_URL}/api/orb/state`, {
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.state) latestOrbState = data.state;
        }
      } catch {
        // Ignore if server booting
      }
    }
    return {
      state: latestOrbState,
      settings: orbSettings,
    };
  });

  ipcMain.handle('jarvis:orb-update-settings', (_e, patch) => {
    const cleanPatch = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    return applyOrbSettingsUpdate(cleanPatch, { pushToServer: true });
  });

  ipcMain.handle('jarvis:orb-reset-position', () => {
    return applyOrbSettingsUpdate({ position: null }, { pushToServer: true });
  });

  ipcMain.handle('jarvis:orb-move-by', (_e, delta) => {
    if (!orbWindow || orbWindow.isDestroyed()) return null;
    const dx = Number(delta?.dx);
    const dy = Number(delta?.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;

    const bounds = orbWindow.getBounds();
    const clamped = clampOrbPositionToDisplays(
      { x: bounds.x + dx, y: bounds.y + dy },
      getDisplaysList(),
      bounds.width,
    );
    orbWindow.setPosition(clamped.x, clamped.y);
    return clamped;
  });

  ipcMain.handle('jarvis:orb-drag-end', () => {
    if (!orbWindow || orbWindow.isDestroyed()) return orbSettings;
    const bounds = orbWindow.getBounds();
    const clamped = clampOrbPositionToDisplays(
      { x: bounds.x, y: bounds.y },
      getDisplaysList(),
      bounds.width,
    );
    orbWindow.setPosition(clamped.x, clamped.y);
    return applyOrbSettingsUpdate({ position: clamped }, { pushToServer: true });
  });

  ipcMain.handle('jarvis:orb-open-menu', () => {
    openOrbMenuWindow();
    return { ok: true };
  });

  ipcMain.handle('jarvis:orb-close-menu', () => {
    closeOrbMenuWindow();
    return { ok: true };
  });

  ipcMain.handle('jarvis:orb-set-ignore-mouse', (_e, ignore) => {
    if (orbWindow && !orbWindow.isDestroyed()) {
      orbWindow.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
    }
    return { ok: true };
  });

  ipcMain.handle('jarvis:orb-command', async (_e, args) => {
    const command = typeof args?.command === 'string' ? args.command : '';
    const payload = args?.payload && typeof args.payload === 'object' ? args.payload : {};
    if (!command) return { ok: false };
    closeOrbMenuWindow();
    if (command === 'quit-assistant') {
      isQuitting = true;
      app.quit();
      return { ok: true };
    }
    focusMainWindowForCommand(command);
    try {
      const res = await fetch(`${SERVER_URL}/api/orb/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ command, payload }),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Fallback to direct dispatch to mainWindow if backend temporarily unavailable
    }
    mainWindow?.webContents.send('jarvis:orb-command', { command, payload });
    return { ok: true };
  });

  ipcMain.handle('jarvis:orb-ack-error', async (_e, errorId) => {
    try {
      const res = await fetch(`${SERVER_URL}/api/orb/error/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ errorId: typeof errorId === 'string' ? errorId : undefined }),
      });
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // Ignore if backend unreachable
    }
    return { ok: false };
  });
}

if (gotSingleInstanceLock) {
app.whenReady().then(async () => {
  loadLocalOrbSettings();

  const appRootDir = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
  const dataDir = app.isPackaged ? app.getPath('userData') : appRootDir;
  try {
    const launched = await ensureBackendServerRunning({
      serverUrl: SERVER_URL,
      appRootDir,
      dataDir,
    });
    embeddedServerChild = launched.child;
  } catch (err) {
    console.error('Failed to launch embedded Jarvis-Soul backend:', err);
  }

  if (win32Driver.isWindowsHost()) {
    void win32Driver.warmUp().catch(() => undefined);
  }
  const allowedPermissions = new Set(['media', 'audioCapture', 'mediaKeySystem', 'display-capture']);
  const isTrustedOrigin = (rawUrl) => {
    try {
      return new URL(rawUrl).origin === SERVER_ORIGIN;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (!allowedPermissions.has(permission)) return false;
    const candidate = requestingOrigin || webContents?.getURL() || '';
    return isTrustedOrigin(candidate);
  });
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!allowedPermissions.has(permission)) {
      callback(false);
      return;
    }
    const candidate = details?.requestingUrl || webContents?.getURL() || '';
    callback(isTrustedOrigin(candidate));
  });

  await startLocalHttpBridge();
  registerIpcHandlers();
  startBridgeHeartbeat();
  createWindow();
  createOrbWindow();
  createSystemTray();
  void startOrbSseSubscription();

  const handleDisplayGeometryChange = () => {
    closeOrbMenuWindow();
    applyOrbWindowGeometry();
  };
  screen.on('display-added', handleDisplayGeometryChange);
  screen.on('display-removed', handleDisplayGeometryChange);
  screen.on('display-metrics-changed', handleDisplayGeometryChange);

  globalShortcut.register(EMERGENCY_SHORTCUT, async () => {
    await handleBridgeAction('emergencyStop', {
      reason: `Global hotkey ${EMERGENCY_SHORTCUT} pressed`,
    });
    try {
      await fetch(`${SERVER_URL}/api/desktop/emergency-stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ reason: `Global Windows hotkey ${EMERGENCY_SHORTCUT}` }),
      });
    } catch {
      // Ignore if backend unavailable
    }
  });

  globalShortcut.register(UNFREEZE_SHORTCUT, async () => {
    clearScreenFreezeOverlay(`Global unfreeze hotkey ${UNFREEZE_SHORTCUT} pressed`);
    try {
      await fetch(`${SERVER_URL}/api/desktop/freeze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ frozen: false, reason: `Global hotkey ${UNFREEZE_SHORTCUT}` }),
      });
    } catch {
      // Ignore if backend unavailable
    }
  });

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    if ((!orbWindow || orbWindow.isDestroyed()) && orbSettings.enabled) createOrbWindow();
  });
});
}

app.on('will-quit', () => {
  isQuitting = true;
  if (bridgeHeartbeatTimer) {
    clearInterval(bridgeHeartbeatTimer);
    bridgeHeartbeatTimer = null;
  }
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  clearScreenFreezeOverlay('App quitting');
  orbStreamAbort?.abort();
  globalShortcut.unregisterAll();
  win32Driver.disposeWorker();
  bridgeServer?.close();
  stopEmbeddedServer(embeddedServerChild);
  embeddedServerChild = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (isQuitting || !tray || tray.isDestroyed())) {
    app.quit();
  }
});
