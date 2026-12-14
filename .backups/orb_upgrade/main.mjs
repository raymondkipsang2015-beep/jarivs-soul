import { app, BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, screen } from 'electron';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { win32Driver } from './win32Bridge.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SERVER_URL = process.env.JARVIS_SERVER_URL || 'http://127.0.0.1:3000';
const BRIDGE_TOKEN = crypto.randomBytes(32).toString('hex');
const EMERGENCY_SHORTCUT = 'CommandOrControl+Alt+Backspace';

let mainWindow = null;
let bridgeServer = null;
let bridgePort = 0;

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
    case 'waitForWindowEvent':
      return win32Driver.isWindowsHost() ? win32Driver.waitForWindowEvent(payload) : null;
    case 'listApps':
      return win32Driver.isWindowsHost()
        ? win32Driver.appControl({ action: 'list_apps' })
        : [];
    case 'queryUia':
      return win32Driver.isWindowsHost()
        ? win32Driver.queryUiaElements(payload.maxElements || 75)
        : [];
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
    case 'emergencyStop':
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
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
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

    bridgeServer.listen(0, '127.0.0.1', () => {
      const addr = bridgeServer.address();
      bridgePort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(bridgePort);
    });
  });
}

async function registerBackendBridge() {
  try {
    await fetch(`${SERVER_URL}/api/desktop/electron/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bridgeUrl: `http://127.0.0.1:${bridgePort}`,
        token: BRIDGE_TOKEN,
        platform: process.platform,
        displays: getDisplaysList(),
        emergencyStopHotkey: EMERGENCY_SHORTCUT,
      }),
    });
  } catch {
    // Backend may still be starting; Renderer also passes actions cleanly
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
    },
  });

  let loadRetries = 0;
  mainWindow.loadURL(SERVER_URL);
  mainWindow.webContents.on('did-fail-load', () => {
    if (loadRetries < 3) {
      loadRetries += 1;
      setTimeout(() => {
        mainWindow?.loadURL(SERVER_URL).catch(() => undefined);
      }, 1200);
    }
  });
  mainWindow.webContents.on('did-finish-load', () => {
    void registerBackendBridge();
  });
}

function registerIpcHandlers() {
  ipcMain.handle('jarvis:capabilities', () => handleBridgeAction('capabilities'));
  ipcMain.handle('jarvis:get-displays', () => handleBridgeAction('getDisplays'));
  ipcMain.handle('jarvis:capture-screen', (_e, opts) => handleBridgeAction('captureScreen', opts));
  ipcMain.handle('jarvis:list-windows', () => handleBridgeAction('listWindows'));
  ipcMain.handle('jarvis:inspect-foreground-window', () => handleBridgeAction('inspectForegroundWindow'));
  ipcMain.handle('jarvis:inspect-focused-control', () => handleBridgeAction('inspectFocusedControl'));
  ipcMain.handle('jarvis:inspect-search-state', () => handleBridgeAction('inspectSearchState'));
  ipcMain.handle('jarvis:wait-for-window-event', (_e, opts) => handleBridgeAction('waitForWindowEvent', opts));
  ipcMain.handle('jarvis:list-apps', () => handleBridgeAction('listApps'));
  ipcMain.handle('jarvis:query-uia', (_e, opts) => handleBridgeAction('queryUia', opts));
  ipcMain.handle('jarvis:mouse-action', (_e, params) => handleBridgeAction('mouseAction', params));
  ipcMain.handle('jarvis:keyboard-action', (_e, params) => handleBridgeAction('keyboardAction', params));
  ipcMain.handle('jarvis:app-control', (_e, params) => handleBridgeAction('appControl', params));
  ipcMain.handle('jarvis:read-clipboard', () => handleBridgeAction('readClipboard'));
  ipcMain.handle('jarvis:write-clipboard', (_e, text) => handleBridgeAction('writeClipboard', { text }));
  ipcMain.handle('jarvis:emergency-stop', (_e, reason) => handleBridgeAction('emergencyStop', { reason }));
}

app.whenReady().then(async () => {
  if (win32Driver.isWindowsHost()) {
    void win32Driver.warmUp().catch(() => undefined);
  }
  await startLocalHttpBridge();
  registerIpcHandlers();
  createWindow();

  globalShortcut.register(EMERGENCY_SHORTCUT, async () => {
    await handleBridgeAction('emergencyStop', {
      reason: `Global hotkey ${EMERGENCY_SHORTCUT} pressed`,
    });
    try {
      await fetch(`${SERVER_URL}/api/desktop/emergency-stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: `Global Windows hotkey ${EMERGENCY_SHORTCUT}` }),
      });
    } catch {
      // Ignore if backend unavailable
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  win32Driver.disposeWorker();
  bridgeServer?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
