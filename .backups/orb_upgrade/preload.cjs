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
  waitForWindowEvent: (options) => ipcRenderer.invoke('jarvis:wait-for-window-event', options || {}),
  listInstalledApps: () => ipcRenderer.invoke('jarvis:list-apps'),
  queryUiaElements: (options) => ipcRenderer.invoke('jarvis:query-uia', options || {}),
  mouseAction: (params) => ipcRenderer.invoke('jarvis:mouse-action', params),
  keyboardAction: (params) => ipcRenderer.invoke('jarvis:keyboard-action', params),
  appControl: (params) => ipcRenderer.invoke('jarvis:app-control', params),
  readClipboard: () => ipcRenderer.invoke('jarvis:read-clipboard'),
  writeClipboard: (text) => ipcRenderer.invoke('jarvis:write-clipboard', text),
  triggerEmergencyStop: (reason) => ipcRenderer.invoke('jarvis:emergency-stop', reason),
  onEmergencyStop: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('jarvis:emergency-stop-triggered', handler);
    return () => ipcRenderer.removeListener('jarvis:emergency-stop-triggered', handler);
  },
});
