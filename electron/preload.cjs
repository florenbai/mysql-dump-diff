const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dumpdiff', {
  listConnections: () => ipcRenderer.invoke('connections:list'),
  saveConnection: (input) => ipcRenderer.invoke('connections:save', input),
  deleteConnection: (id) => ipcRenderer.invoke('connections:delete', id),
  testConnection: (input) => ipcRenderer.invoke('connections:test', input),
  listDatabases: (input) => ipcRenderer.invoke('databases:list', input),
  compareSchema: (input) => ipcRenderer.invoke('schema:compare', input),
  planSchema: (input) => ipcRenderer.invoke('schema:plan', input),
  executeSchema: (input) => ipcRenderer.invoke('schema:execute', input),
  onCreateSource: (callback) => ipcRenderer.on('sources:create', () => callback()),
});
