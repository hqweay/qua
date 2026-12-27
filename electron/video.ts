/**
 * **网站视频的主进程半边**：锁死播放容器能去哪、能做什么；登录窗；标题与封面。
 *
 * 播放容器用自己的一份会话（`persist:qua-video`）：登录状态只在这里，和应用、和系统浏览器
 * 都不相通，退出登录就是清掉它。
 */
import { BrowserWindow, ipcMain, session, shell, type Session, type WebContents } from 'electron'
import { join } from 'node:path'
import { WIDGET_PARTITION } from '../src/core/widget/widget.ts'
import { isWidgetGuest } from './widget.ts'
import { isVideoPlayerPage, parseVideoLink, videoPageUrl, type VideoSite } from '../src/core/infra/video-link.ts'

const PARTITION = 'persist:qua-video'

const LOGIN: Record<VideoSite, { url: string; cookie: string; domain: string }> = {
  bilibili: { url: 'https://passport.bilibili.com/login', cookie: 'SESSDATA', domain: 'bilibili.com' },
  youtube: {
    url: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
    cookie: 'SAPISID',
    domain: 'youtube.com',
  },
}

let ready: Session | null = null
function videoSession(): Session {
  if (ready !== null) return ready
  const s = session.fromPartition(PARTITION)
  // 报成普通浏览器：应用名不外传，登录页也不会因为认不出而拒绝
  s.setUserAgent(s.getUserAgent().replace(/ (?:Electron|qua|Qua|相)[^ ]*/g, ''))
  s.setPermissionRequestHandler((_c, permission, done) => done(permission === 'fullscreen'))
  s.setPermissionCheckHandler((_c, permission) => permission === 'fullscreen')
  return (ready = s)
}

/** 窗口建好后调一次：不是播放页的容器一律不许挂上来 */
export function guardVideoGuests(host: WebContents): void {
  host.on('will-attach-webview', (e, prefs, params) => {
    // 小工具的容器由 `widget.ts` 自己把关
    if (params.partition === WIDGET_PARTITION) return
    if (params.partition !== PARTITION || !isVideoPlayerPage(params.src ?? '')) {
      e.preventDefault()
      return
    }
    videoSession()
    // 只挂项目自己的滚轮转发预加载（外面的 preload 一律清掉）
    prefs.preload = join(__dirname, 'video-guest-preload.cjs')
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
  })
  host.on('did-attach-webview', (_e, guest) => {
    // 下面会把外链交给系统浏览器：对小工具来说那就是一条往外带数据的路
    if (isWidgetGuest(guest)) return
    const outside = (url: string): void => {
      if (/^https?:/.test(url)) void shell.openExternal(url)
    }
    guest.setWindowOpenHandler(({ url }) => {
      outside(url)
      return { action: 'deny' }
    })
    guest.on('will-redirect', e => {
      if (e.isMainFrame && !isVideoPlayerPage(e.url)) e.preventDefault()
    })
    guest.on('will-navigate', (e, url) => {
      if (isVideoPlayerPage(url)) return
      e.preventDefault()
      outside(url)
    })
  })
}

async function loggedIn(site: VideoSite): Promise<boolean> {
  const { cookie, domain } = LOGIN[site]
  return (await videoSession().cookies.get({ name: cookie, domain })).length > 0
}

/** 开登录窗；登上了就自己关，用户关掉也算结束 */
async function login(site: VideoSite, parent: BrowserWindow | null): Promise<boolean> {
  const s = videoSession()
  const w = new BrowserWindow({
    width: 900,
    height: 680,
    ...(parent ? { parent } : {}),
    autoHideMenuBar: true,
    webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) void w.loadURL(url).catch(() => {})
    return { action: 'deny' }
  })
  const check = (): void => {
    void loggedIn(site).then((ok) => {
      if (ok && !w.isDestroyed()) w.close()
    })
  }
  s.cookies.on('changed', check)
  const closed = new Promise<void>((resolve) => w.once('closed', () => resolve()))
  void w.loadURL(LOGIN[site].url).catch(() => {})
  await closed
  s.cookies.off('changed', check)
  return loggedIn(site)
}

async function logout(site: VideoSite): Promise<void> {
  const s = videoSession()
  for (const c of await s.cookies.get({})) {
    const host = (c.domain ?? '').replace(/^\./, '')
    const mine = site === 'bilibili' ? /bili/.test(host) : /(youtube|google)\./.test(host)
    if (mine) await s.cookies.remove(`https://${host}${c.path ?? '/'}`, c.name).catch(() => {})
  }
}

/** 标题与封面；短链顺便换成真地址。拿不到就如实少给，不挡播放 */
async function info(raw: string): Promise<{ ok: true; url: string; title: string; cover: string } | { ok: false }> {
  const get = (url: string): Promise<Response> => videoSession().fetch(url, { signal: AbortSignal.timeout(10_000) })
  let link = parseVideoLink(raw)
  if (link === null) {
    // 只有 B 站短链会走到这里：跟着跳转走一次
    if (!/^https?:\/\/(b23\.tv|bili2233\.cn)\//i.test(raw)) return { ok: false }
    const r = await get(raw).catch(() => null)
    await r?.body?.cancel()
    link = r === null ? null : parseVideoLink(r.url)
    if (link === null) return { ok: false }
  }
  const url = videoPageUrl(link)
  if (link.site === 'youtube') {
    const cover = `https://i.ytimg.com/vi/${link.id}/hqdefault.jpg`
    const j = (await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`)
      .then((r) => r.json())
      .catch(() => null)) as { title?: unknown } | null
    return { ok: true, url, title: typeof j?.title === 'string' ? j.title : '', cover }
  }
  const query = /^av/i.test(link.id) ? `aid=${link.id.slice(2)}` : `bvid=${link.id}`
  const j = (await get(`https://api.bilibili.com/x/web-interface/view?${query}`)
    .then((r) => r.json())
    .catch(() => null)) as { data?: { title?: unknown; pic?: unknown } } | null
  const pic = typeof j?.data?.pic === 'string' ? j.data.pic.replace(/^http:/, 'https:') : ''
  return { ok: true, url, title: typeof j?.data?.title === 'string' ? j.data.title : '', cover: pic }
}

const isSite = (v: unknown): v is VideoSite => v === 'bilibili' || v === 'youtube'

export function registerVideo(): void {
  ipcMain.handle('qua:video/info', (_e, raw: unknown) => (typeof raw === 'string' ? info(raw) : { ok: false }))
  ipcMain.handle('qua:video/logged-in', (_e, site: unknown) => (isSite(site) ? loggedIn(site) : false))
  ipcMain.handle('qua:video/login', (e, site: unknown) => (isSite(site) ? login(site, BrowserWindow.fromWebContents(e.sender)) : false))
  ipcMain.handle('qua:video/logout', async (_e, site: unknown) => {
    if (isSite(site)) await logout(site)
    return true
  })
}
