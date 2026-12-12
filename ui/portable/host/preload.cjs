/** Only named operations cross from the sandboxed workspace into the host. */
const { contextBridge, ipcRenderer } = require('electron');

function invoke(method) {
  return async (...args) => {
    const reply = await ipcRenderer.invoke('workspace', method, ...args);
    if (reply.error) throw Error(reply.error);
    return reply.result;
  };
}
contextBridge.exposeInMainWorld('f', {
  state: invoke('state'), login: invoke('login'), ask: invoke('ask'), cancel: invoke('cancel'),
  newChat: invoke('newChat'), selectChat: invoke('selectChat'), chooseProject: invoke('chooseProject'),
  terminal: invoke('terminal'), board: invoke('board'), lan: invoke('lan'),
  onDelta(callback) {
    const listener = (_event, text) => callback(text);
    ipcRenderer.on('delta', listener);
    return () => ipcRenderer.off('delta', listener);
  },
});
