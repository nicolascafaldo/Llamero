const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('llamadDesktop', {
  isDesktop: true,
  platform: process.platform,
  pickDirectory: (defaultPath) => ipcRenderer.invoke('llamad:pick-directory', defaultPath),
  openPath: (targetPath) => ipcRenderer.invoke('llamad:open-path', targetPath),
  openExternal: (url) => ipcRenderer.invoke('llamad:open-external', url),
  relaunchApp: () => ipcRenderer.invoke('llamad:relaunch'),
});
