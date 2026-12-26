/**
 * 真机走查时窗口不露面：`electron -r checks/quiet-window.cjs …`。
 *
 * 只拦「显示」与「抢焦点」，页面照常加载、绘制、收键鼠事件，所以走查照样是真的。
 */
const { app, BrowserWindow } = require('electron')

// 窗口没显示就被判成「被挡住」的话，页面会停止绘制，等可见才跑的查询也就永远不跑
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

for (const name of ['show', 'showInactive', 'focus', 'maximize', 'restore', 'moveTop', 'flashFrame']) {
  BrowserWindow.prototype[name] = () => {}
}
