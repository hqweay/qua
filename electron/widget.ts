/**
 * **HTML 块的主进程半边**：给一块 HTML 一个稳定地址（`qua-widget://<块 id>/`），
 * 给文件来源一个目录根，以及桥里的网络/剪贴板/选文件。
 *
 * 不再用 `<webview>`：HTML 块就是渲染层文档里的一个 `<iframe>`，页面由这里经自定义
 * 协议提供，主题与运行时代码由渲染层生成后注入。网址来源直接 `src=远程地址`，不经过这里。
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, resolve, sep } from 'node:path'
import { WIDGET_MAX_SOURCE, WIDGET_SCHEME, injectWidgetHead } from '../src/core/widget/widget.ts'
import { isHttpUrlAddress } from '../src/core/infra/url.ts'
import { t } from '../src/core/infra/msg.ts'

type WidgetEntry =
  | { kind: 'page'; html: string }
  | { kind: 'file'; root: string; entry: string; head: string }

const entries = new Map<string, WidgetEntry>()

const BLOCK_ID = /^[0-9a-f]{8,64}$/i

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

const mimeOf = (path: string): string => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'

let registered = false
let protocolReady: Promise<void> | null = null

function ensureProtocol(): Promise<void> {
  if (protocolReady) return protocolReady
  protocolReady = (async () => {
    await app.whenReady()
    await protocol.handle(WIDGET_SCHEME, async (request) => {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response(null, { status: 400 })
    }
    const entry = entries.get(url.hostname)
    if (!entry) return new Response(null, { status: 404 })
    const rel = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    if (entry.kind === 'page') {
      if (rel !== '') return new Response(null, { status: 404 })
      return new Response(entry.html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    if (rel === '') {
      try {
        const html = await readFile(resolve(entry.root, entry.entry), 'utf8')
        return new Response(injectWidgetHead(html, entry.head), {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        })
      } catch {
        return new Response(null, { status: 404 })
      }
    }
    const abs = resolve(entry.root, rel)
    if (abs !== entry.root && !abs.startsWith(entry.root + sep)) return new Response(null, { status: 403 })
    try {
      const st = await stat(abs)
      const target = st.isDirectory() ? resolve(abs, 'index.html') : abs
      const bytes = await readFile(target)
      return new Response(bytes, {
        headers: { 'content-type': mimeOf(target), 'cache-control': 'no-store' },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
  })()
  return protocolReady
}

function writeEntry(blockId: string, entry: WidgetEntry): string {
  const key = blockId.toLowerCase()
  entries.set(key, entry)
  // 不无限留旧块；块删了以后偶尔回来时重新请求一次即可
  if (entries.size > 256) {
    const first = entries.keys().next().value
    if (first !== undefined && first !== key) entries.delete(first)
  }
  return `${WIDGET_SCHEME}://${key}/`
}

export function registerWidget(): void {
  if (registered) return
  registered = true

  ipcMain.handle('qua:widget/put', async (_e, blockId: unknown, html: unknown) => {
    if (typeof blockId !== 'string' || !BLOCK_ID.test(blockId)) return null
    if (typeof html !== 'string' || html.length > WIDGET_MAX_SOURCE * 4) return null
    await ensureProtocol()
    return writeEntry(blockId, { kind: 'page', html })
  })

  ipcMain.handle('qua:widget/file', async (_e, blockId: unknown, rawPath: unknown, head: unknown) => {
    if (typeof blockId !== 'string' || !BLOCK_ID.test(blockId)) return { error: 'bad-block-id' }
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return { error: 'bad-path' }
    const abs = resolve(rawPath)
    try {
      const st = await stat(abs)
      if (!st.isFile()) return { error: 'not-file' }
      // 入口文件必须读得出来；读不出直接报错，别给一个以后才 404 的地址
      await readFile(abs, 'utf8')
      await ensureProtocol()
      const url = writeEntry(blockId, {
        kind: 'file',
        root: dirname(abs),
        entry: basename(abs),
        head: typeof head === 'string' ? head : '',
      })
      return { url }
    } catch {
      return { error: 'missing' }
    }
  })

  ipcMain.handle('qua:widget/pick', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const options = {
      properties: ['openFile' as const],
      filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
    }
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return r.canceled ? '' : r.filePaths[0] ?? ''
  })

  ipcMain.handle('qua:widget/fetch', async (_e, rawUrl: unknown, rawInit: unknown) => {
    const url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
    // 不让异常越过 IPC：Electron 会把 throw 包成「Error invoking remote method」，页面只该拿到应用错误。
    if (!isHttpUrlAddress(url)) return { error: t('ui.widget.errFetchUrl') }
    const init = rawInit !== null && typeof rawInit === 'object' && !Array.isArray(rawInit) ? (rawInit as Record<string, unknown>) : {}
    const method = typeof init.method === 'string' && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(init.method) ? init.method.toUpperCase() : 'GET'
    const headers: Record<string, string> = {}
    if (init.headers !== null && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers as Record<string, unknown>)) if (typeof v === 'string') headers[k] = v
    }
    const body = typeof init.body === 'string' ? init.body : undefined
    try {
      const res = await net.fetch(url, {
        method,
        headers,
        ...(body !== undefined && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      })
      const text = await res.text()
      const limit = 2_000_000
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        headers: Object.fromEntries(res.headers.entries()),
        text: text.length > limit ? text.slice(0, limit) : text,
        truncated: text.length > limit,
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('qua:widget/clipboard-read', () => clipboard.readText())
  ipcMain.handle('qua:widget/clipboard-write', (_e, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text)
    return null
  })
}
