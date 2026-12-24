/** 便签小窗的通道面：只有收发这一张便签的几个动作，碰不到库与应用窗口的任何能力。 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('quaNote', {
  init: (): Promise<unknown> => ipcRenderer.invoke('qua:quick-note/init'),
  onTheme: (cb: (theme: unknown) => void): void => void ipcRenderer.on('qua:quick-note/theme', (_e, theme: unknown) => cb(theme)),
  draft: (value: unknown): void => ipcRenderer.send('qua:quick-note/draft', value),
  save: (): Promise<unknown> => ipcRenderer.invoke('qua:quick-note/save'),
  close: (): void => ipcRenderer.send('qua:quick-note/close'),
})
