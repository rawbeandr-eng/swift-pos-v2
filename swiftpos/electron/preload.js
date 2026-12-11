const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  printSilent: opts => ipcRenderer.invoke('print-silent', opts),
  listPrinters: () => ipcRenderer.invoke('list-printers'),
});
