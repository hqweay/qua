// Keep the real preload, IPC and renderer. Native windows, shortcuts and provider discovery
// must stay local to the fixture, including the shell's delayed show fallback.
const { app, dialog, globalShortcut, ipcMain } = require('electron')

app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setAsDefaultProtocolClient = () => false
globalShortcut.register = () => false
app.on('browser-window-created', (_event, win) => {
  win.setSkipTaskbar(true)
  win.webContents.setBackgroundThrottling(false)
  for (const name of ['show', 'showInactive', 'focus', 'maximize', 'restore']) win[name] = () => {}
  win.once('show', () => app.exit(2))
})
dialog.showErrorBox = (title, message) => { console.error(title, message) }
dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
delete process.env.KB_DEV_SERVER_URL
process.env.QUA_EPHEMERAL_API = '1'
require('../dist-electron/main.cjs')

ipcMain.removeHandler('qua:ai/agents/detect')
ipcMain.handle('qua:ai/agents/detect', () => [])
ipcMain.removeHandler('qua:ai/skills/scan')
ipcMain.handle('qua:ai/skills/scan', () => ({ skills: [], issues: [] }))
