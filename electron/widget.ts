/**
 * **HTML 小工具的主进程半边**：给它一个断了网的会话，锁死它能去哪、能做什么。
 *
 * 断网不靠页面里的规则：`srcdoc` 套一层就有一套新的 WebRTC，CSP 管不着它。这里让整个会话的
 * 代理指向一个打不通的地址，再只许走代理，任何一种连接都出不去。DNS 预解析不归会话管，
 * 由 `main.ts` 的启动开关关掉（名字本身就能带出数据）。
 */
import { ipcMain, session, type Session, type WebContents } from 'electron'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { WIDGET_CSP, WIDGET_MAX_SOURCE, WIDGET_PARTITION, WIDGET_SCHEME } from '../src/core/widget/widget.ts'

const DEAD = '127.0.0.1:9'
/** 页面留在内存里，容器搬家重载时还取得到；够一屏用就行 */
const KEEP = 64
const pages = new Map<string, string>()

let ready: Promise<Session> | null = null
function widgetSession(): Promise<Session> {
  return (ready ??= (async () => {
    const s = session.fromPartition(WIDGET_PARTITION)
    await s.setProxy({ proxyRules: `http=${DEAD};https=${DEAD};socks=${DEAD}`, proxyBypassRules: '<-loopback>' })
    s.setPermissionRequestHandler((_c, _p, done) => done(false))
    s.setPermissionCheckHandler(() => false)
    s.on('will-download', (e) => e.preventDefault())
    s.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(?:qua-widget|data|blob):/.test(d.url) }))
    s.protocol.handle(WIDGET_SCHEME, (request) => {
      const html = pages.get(new URL(request.url).hostname)
      if (html === undefined) return new Response(null, { status: 404 })
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': WIDGET_CSP, 'cache-control': 'no-store' } })
    })
    return s
  })())
}

export const isWidgetGuest = (guest: WebContents): boolean => guest.session === session.fromPartition(WIDGET_PARTITION)

/** 窗口建好后调一次：只许装 `put` 发出去的那几页，装上之后哪也不许去 */
export function guardWidgetGuests(host: WebContents): void {
  host.on('will-attach-webview', (e, prefs, params) => {
    if (params.partition !== WIDGET_PARTITION) return
    const src = /^qua-widget:\/\/([0-9a-f]{32})\/$/.exec(params.src ?? '')
    if (!src || !pages.has(src[1]!) || ready === null) {
      e.preventDefault()
      return
    }
    prefs.preload = join(__dirname, 'widget-guest-preload.cjs')
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.nodeIntegrationInWorker = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
    prefs.webviewTag = false
    // `alert` 会弹系统对话框，循环着弹就关不掉
    prefs.disableDialogs = true
  })
  host.on('did-attach-webview', (_e, guest) => {
    if (!isWidgetGuest(guest)) return
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    guest.setWindowOpenHandler(() => ({ action: 'deny' }))
    guest.on('will-frame-navigate', (e) => e.preventDefault())
    guest.on('will-redirect', (e) => e.preventDefault())
  })
}

export function registerWidget(): void {
  ipcMain.handle('qua:widget/put', async (_e, html: unknown) => {
    if (typeof html !== 'string' || html.length > WIDGET_MAX_SOURCE * 2) return null
    await widgetSession()
    const id = randomBytes(16).toString('hex')
    pages.set(id, html)
    for (const old of pages.keys()) {
      if (pages.size <= KEEP) break
      pages.delete(old)
    }
    return `${WIDGET_SCHEME}://${id}/`
  })
}
