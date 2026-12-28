import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('loft', {
  zoomIn: () => ipcRenderer.send('titlebar:zoom-in'),
  zoomOut: () => ipcRenderer.send('titlebar:zoom-out'),
  close: () => ipcRenderer.send('titlebar:close'),
  minimize: () => ipcRenderer.send('titlebar:minimize'),
  toggleMaximize: () => ipcRenderer.send('titlebar:toggle-maximize'),
  /** Main sends this only on systems whose title bars have the two buttons. */
  onSetWindowButtons: (cb: (state: { maximized: boolean }) => void) =>
    ipcRenderer.on('titlebar:set-window-buttons', (_e, state: { maximized: boolean }) => cb(state)),
  reload: () => ipcRenderer.send('titlebar:reload'),
  onSetService: (cb: (name: string) => void) =>
    ipcRenderer.on('titlebar:set-service', (_e, name: string) => cb(name)),
  attach: () => ipcRenderer.send('titlebar:attach'),
  /** ＋ while the grid is selected: main pops the native "add to grid" menu. */
  addToGrid: () => ipcRenderer.send('titlebar:addToGrid'),
  /** Pin the conversation this titlebar's service currently has open. */
  pin: () => ipcRenderer.send('titlebar:pin'),
  onSetCanPin: (cb: (canPin: boolean) => void) =>
    ipcRenderer.on('titlebar:set-can-pin', (_e, canPin: boolean) => cb(canPin)),
  onSetAttachable: (cb: (id: string | null) => void) =>
    ipcRenderer.on('titlebar:set-attachable', (_e, id: string | null) => cb(id)),
  onSetContext: (cb: (id: string | null, iconEpoch: number) => void) =>
    ipcRenderer.on('titlebar:set-context', (_e, id: string | null, iconEpoch = 0) => cb(id, iconEpoch)),
});
