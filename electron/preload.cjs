const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarvisDesktop', {
  isElectron: true,
  platform: process.platform,
  getCapabilities: () => ipcRenderer.invoke('jarvis:capabilities'),
  captureScreen: (options) => ipcRenderer.invoke('jarvis:capture-screen', options || {}),
  getDisplays: () => ipcRenderer.invoke('jarvis:get-displays'),
  listWindows: () => ipcRenderer.invoke('jarvis:list-windows'),
  inspectForegroundWindow: () => ipcRenderer.invoke('jarvis:inspect-foreground-window'),
  inspectFocusedControl: () => ipcRenderer.invoke('jarvis:inspect-focused-control'),
  inspectSearchState: () => ipcRenderer.invoke('jarvis:inspect-search-state'),
  inspectBrowserContext: () => ipcRenderer.invoke('jarvis:inspect-browser-context'),
  waitForWindowEvent: (options) => ipcRenderer.invoke('jarvis:wait-for-window-event', options || {}),
  listInstalledApps: () => ipcRenderer.invoke('jarvis:list-apps'),
  queryUiaElements: (options) => ipcRenderer.invoke('jarvis:query-uia', options || {}),
  driveNativeFileDialog: (params) => ipcRenderer.invoke('jarvis:drive-native-file-dialog', params || {}),
  mouseAction: (params) => ipcRenderer.invoke('jarvis:mouse-action', params),
  keyboardAction: (params) => ipcRenderer.invoke('jarvis:keyboard-action', params),
  appControl: (params) => ipcRenderer.invoke('jarvis:app-control', params),
  readClipboard: () => ipcRenderer.invoke('jarvis:read-clipboard'),
  writeClipboard: (text) => ipcRenderer.invoke('jarvis:write-clipboard', text),
  getSystemStats: () => ipcRenderer.invoke('jarvis:get-system-stats'),
  getStartupSetting: () => ipcRenderer.invoke('jarvis:get-startup-setting'),
  setStartupSetting: (enabled) => ipcRenderer.invoke('jarvis:set-startup-setting', Boolean(enabled)),
  setScreenFreeze: (params) => ipcRenderer.invoke('jarvis:set-screen-freeze', params || {}),
  getScreenFreezeStatus: () => ipcRenderer.invoke('jarvis:get-screen-freeze-status'),
  onScreenFreeze: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:screen-freeze', handler);
    return () => ipcRenderer.removeListener('jarvis:screen-freeze', handler);
  },
  triggerEmergencyStop: (reason) => ipcRenderer.invoke('jarvis:emergency-stop', reason),
  onEmergencyStop: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:emergency-stop-triggered', handler);
    return () => ipcRenderer.removeListener('jarvis:emergency-stop-triggered', handler);
  },
});

contextBridge.exposeInMainWorld('jarvisOrb', {
  isElectron: true,
  getStateAndSettings: () => ipcRenderer.invoke('jarvis:orb-get-snapshot'),
  updateSettings: (patch) => ipcRenderer.invoke('jarvis:orb-update-settings', patch || {}),
  resetPosition: () => ipcRenderer.invoke('jarvis:orb-reset-position'),
  moveBy: (dx, dy) => ipcRenderer.invoke('jarvis:orb-move-by', { dx, dy }),
  endDrag: () => ipcRenderer.invoke('jarvis:orb-drag-end'),
  openMenu: () => ipcRenderer.invoke('jarvis:orb-open-menu'),
  closeMenu: () => ipcRenderer.invoke('jarvis:orb-close-menu'),
  setIgnoreMouseEvents: (ignore) => ipcRenderer.invoke('jarvis:orb-set-ignore-mouse', Boolean(ignore)),
  sendCommand: (command, payload) => ipcRenderer.invoke('jarvis:orb-command', { command, payload }),
  ackError: (errorId) => ipcRenderer.invoke('jarvis:orb-ack-error', errorId),
  onState: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:orb-state', handler);
    return () => ipcRenderer.removeListener('jarvis:orb-state', handler);
  },
  onSettings: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:orb-settings', handler);
    return () => ipcRenderer.removeListener('jarvis:orb-settings', handler);
  },
  onCommand: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:orb-command', handler);
    return () => ipcRenderer.removeListener('jarvis:orb-command', handler);
  },
});
