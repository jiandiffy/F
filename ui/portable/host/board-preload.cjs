/** Adapt Excalidraw's existing WebKit bridge without granting workspace APIs. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('webkit', { messageHandlers: { fwb: {
  postMessage(message) { ipcRenderer.send('board-message', message); },
} } });
