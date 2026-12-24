/**
 * 站点播放页的预加载：只把滚轮增量转发给宿主窗口。
 *
 * `<webview>` 里的滚轮事件不会冒泡到宿主页面；鼠标停在视频上滚动时，若这里不接住，
 * 滚轮只在站点页面自己滚动，笔记页不动。只发增量，不碰站点数据或登录态。
 */
import { ipcRenderer } from 'electron'

window.addEventListener(
  'wheel',
  (event) => {
    if (event.ctrlKey) return
    event.preventDefault()
    const pageHeight = window.innerHeight
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1
    let dx = event.deltaX * scale
    let dy = event.deltaY * scale
    if (event.shiftKey && dx === 0) {
      dx = dy
      dy = 0
    }
    ipcRenderer.sendToHost('video-wheel', { dx, dy })
  },
  { capture: true, passive: false },
)
