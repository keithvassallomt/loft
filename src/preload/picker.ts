import { contextBridge, ipcRenderer } from 'electron';
import type { PickerState } from '../shared/pickerTypes';

contextBridge.exposeInMainWorld('loftPicker', {
  onState: (cb: (state: PickerState) => void) =>
    ipcRenderer.on('picker:state', (_e, state: PickerState) => cb(state)),
  share: (id: string, sound: boolean) => ipcRenderer.send('picker:share', id, sound),
  cancel: () => ipcRenderer.send('picker:cancel'),
});
