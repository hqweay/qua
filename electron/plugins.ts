/**
 * **插件的桌面宿主**：`<数据根>/plugins/<id>/` 的文件、每个插件一份的数据、面板页面、代发网络请求。
 *
 * 主进程不跑插件代码，也不决定「该不该允许」；只有两件事在这里守：
 *   · 路径出不了插件自己的文件夹；
 *   · 网络请求只能去它 `plugin.json` 里写明的网址（按磁盘上那份判，不信调用方报的）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, watch } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, sep } from 'node:path'
import { isPluginFile, isPluginSource, parsePluginManifest, PLUGIN_BYTES_MAX, PLUGIN_DEV_MARK, PLUGIN_FILES_MAX, PLUGIN_ID_RE, PLUGIN_SOURCE_FILE, type PluginRawEntry } from '../src/core/plugin/manifest.ts'
import { PANEL_BRIDGE_SOURCE, PANEL_CSP, PLUGIN_BRIDGE_PATH, withPanelBridge } from '../src/core/plugin/panel.ts'

const DATA_MAX = 8 * 1024 * 1024
const REPLY_MAX = 8 * 1024 * 1024
const FETCH_MS = 30_000
const DEV_MARK = PLUGIN_DEV_MARK

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
}

export interface PluginFile {
  path: string
  data: Uint8Array
}
type Done = { ok: true } | { ok: false; reason: string }
export interface PluginFetchReply {
  ok: boolean
  status: number
  headers: Record<string, string>
  text: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const isKey = (v: unknown): v is string => typeof v === 'string' && PLUGIN_ID_RE.test(v)

export function createPluginStore(root: string, netFetch: (url: string, init: RequestInit) => Promise<Response>) {
  const dir = join(root, 'plugins')
  const dataDir = join(root, 'plugin-data')

  const walk = async (base: string): Promise<string[]> => {
    const out: string[] = []
    const step = async (at: string): Promise<void> => {
      for (const e of await readdir(at, { withFileTypes: true })) {
        // 源码仓库直接放进来也能用：跳过依赖与版本库目录
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        const p = join(at, e.name)
        if (e.isDirectory()) await step(p)
        else if (e.isFile()) out.push(relative(base, p).split(sep).join('/'))
        if (out.length > PLUGIN_FILES_MAX) throw new Error('too many files')
      }
    }
    await step(base)
    return out.sort()
  }

  const read = async (key: string): Promise<PluginRawEntry> => {
    const base = join(dir, key)
    try {
      const hash = createHash('sha256')
      let total = 0
      const text = new Map<string, string>()
      const files = await walk(base)
      for (const f of files) {
        const p = join(base, f)
        total += (await stat(p)).size
        if (total > PLUGIN_BYTES_MAX) throw new Error('too large')
        const bytes = await readFile(p)
        hash.update(`${f}\0${bytes.length}\0`).update(bytes)
        if (f === 'plugin.json' || f === 'index.js' || f.endsWith('.css')) text.set(f, bytes.toString('utf8'))
      }
      const manifestText = text.get('plugin.json')
      const jsText = text.get('index.js')
      const m = parsePluginManifest(manifestText)
      const css = m.ok ? Object.fromEntries(m.manifest.themes.map((x) => [x.file, text.get(x.file) ?? ''])) : {}
      // 出处是点文件：不算指纹、不经面板协议提供，只在升级时认来源
      let source: PluginRawEntry['source']
      try {
        const rawSource: unknown = JSON.parse(await readFile(join(base, PLUGIN_SOURCE_FILE), 'utf8'))
        if (isPluginSource(rawSource)) source = rawSource
      } catch {
        // 没有出处或损坏：按本地安装对待
      }
      return {
        key,
        digest: hash.digest('hex'),
        css,
        files,
        ...(existsSync(join(base, DEV_MARK)) ? { dev: true } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(manifestText !== undefined ? { manifestText } : {}),
        ...(jsText !== undefined ? { jsText } : {}),
      }
    } catch (e) {
      return { key, digest: '', readError: e instanceof Error ? e.message : 'io' }
    }
  }

  /** 每个库各存一份：插件常把块 id 记在里面，几个库共用一份就会串 */
  const dataFile = (key: string, library: string): string => join(dataDir, library, `${key}.json`)
  const readData = async (key: string, library: string): Promise<Record<string, unknown>> => {
    try {
      const v: unknown = JSON.parse(await readFile(dataFile(key, library), 'utf8'))
      return isRecord(v) ? v : {}
    } catch {
      return {}
    }
  }
  /** 同一个插件的写排队：读-改-写不能交错，否则后写的盖掉先写的 */
  const chains = new Map<string, Promise<unknown>>()
  const serial = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const next = (chains.get(key) ?? Promise.resolve()).then(fn, fn)
    chains.set(key, next.catch(() => {}))
    return next
  }

  /**
   * 旧版的主题各有一套自己的文件夹（`themes/<id>/`：`manifest.json` ＋ `theme.css`）。
   * 转成主题插件，id 不变，用户选着的那套照旧生效；原文件夹改名留着，不删。
   */
  const adoptOldThemes = async (): Promise<void> => {
    const from = join(root, 'themes')
    if (!existsSync(from)) return
    for (const e of await readdir(from, { withFileTypes: true })) {
      if (!e.isDirectory() || !isKey(e.name) || existsSync(join(dir, e.name))) continue
      try {
        const old: unknown = JSON.parse((await readFile(join(from, e.name, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, ''))
        if (!isRecord(old) || !isKey(old.id) || typeof old.name !== 'string') continue
        const keep = Object.fromEntries(['version', 'description', 'author'].flatMap((k) => (typeof old[k] === 'string' && old[k] !== '' ? [[k, old[k]]] : [])))
        const manifest = { api: 1, id: old.id, name: old.name, version: '1.0.0', ...keep, icon: 'lucide:palette', themes: [{ id: old.id, name: old.name, variant: old.variant, file: 'theme.css' }] }
        const to = join(dir, old.id)
        await mkdir(to, { recursive: true })
        await cp(join(from, e.name, 'theme.css'), join(to, 'theme.css'))
        await writeFile(join(to, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
      } catch {
        // 这一套读不出来就跳过：原文件还在改了名的旧文件夹里
      }
    }
    await rename(from, join(root, 'themes-old')).catch(() => {})
  }

  return {
    dir,

    async list(): Promise<PluginRawEntry[]> {
      await mkdir(dir, { recursive: true })
      await adoptOldThemes().catch(() => {})
      const names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && isKey(e.name)).map((e) => e.name)
      return Promise.all(names.map(read))
    },

    /** 插件文件夹里有动静（合并成一次）；返回停止 */
    onChange(cb: () => void): () => void {
      let timer: NodeJS.Timeout | undefined
      try {
        mkdirSync(dir, { recursive: true })
        const w = watch(dir, { recursive: true }, () => {
          clearTimeout(timer)
          timer = setTimeout(cb, 250)
        })
        w.on('error', () => {})
        return () => {
          clearTimeout(timer)
          w.close()
        }
      } catch {
        return () => {}
      }
    },

    /** `dev`：应用里新建的，做个记号；`source`：从市集装的（校验后写成点文件 `.source.json`） */
    async install(files: unknown, replace: unknown, dev: unknown = false, source?: unknown): Promise<Done & { id?: string }> {
      if (!Array.isArray(files) || files.length === 0 || files.length > PLUGIN_FILES_MAX) return { ok: false, reason: 'files' }
      const list: PluginFile[] = []
      let total = 0
      for (const f of files as unknown[]) {
        if (!isRecord(f) || !isPluginFile(f.path) || !(f.data instanceof Uint8Array)) return { ok: false, reason: 'files' }
        total += f.data.byteLength
        list.push({ path: f.path, data: f.data })
      }
      if (total > PLUGIN_BYTES_MAX) return { ok: false, reason: 'too-large' }
      const json = list.find((f) => f.path === 'plugin.json')
      const m = parsePluginManifest(json ? Buffer.from(json.data).toString('utf8') : undefined)
      if (!m.ok) return { ok: false, reason: m.issues[0] ?? 'manifest-json' }
      const id = m.manifest.id
      const target = join(dir, id)
      if (existsSync(target) && replace !== true) return { ok: false, reason: 'exists' }
      const temp = join(dir, `.new-${id}-${randomBytes(4).toString('hex')}`)
      const old = `${temp}-old`
      try {
        for (const f of list) {
          const p = join(temp, f.path)
          await mkdir(dirname(p), { recursive: true })
          await writeFile(p, f.data)
        }
        if (dev === true) await writeFile(join(temp, DEV_MARK), '')
        if (isPluginSource(source)) await writeFile(join(temp, PLUGIN_SOURCE_FILE), `${JSON.stringify(source)}\n`, 'utf8')
        if (existsSync(target)) await rename(target, old)
        try {
          await rename(temp, target)
        } catch (e) {
          if (existsSync(old)) await rename(old, target)
          throw e
        }
        await rm(old, { recursive: true, force: true }).catch(() => {})
        return { ok: true, id }
      } catch {
        await rm(temp, { recursive: true, force: true }).catch(() => {})
        return { ok: false, reason: 'io' }
      }
    },

    async remove(key: unknown): Promise<Done> {
      if (!isKey(key)) return { ok: false, reason: 'key' }
      try {
        await rm(join(dir, key), { recursive: true, force: true })
        await serial(key, async () => {
          const libraries = await readdir(dataDir).catch(() => [])
          await Promise.all(libraries.map((x) => rm(dataFile(key, x), { force: true })))
        })
        return { ok: true }
      } catch {
        return { ok: false, reason: 'io' }
      }
    },

    async dataGet(library: string, key: unknown): Promise<Record<string, unknown>> {
      return isKey(key) ? serial(key, () => readData(key, library)) : {}
    },

    async dataSet(library: string, key: unknown, name: unknown, value: unknown): Promise<Done> {
      if (!isKey(key) || typeof name !== 'string' || name === '') return { ok: false, reason: 'key' }
      return serial(key, async () => {
        const all = await readData(key, library)
        if (value === undefined) delete all[name]
        else all[name] = value
        const text = JSON.stringify(all)
        if (text.length > DATA_MAX) return { ok: false, reason: 'too-large' }
        const file = dataFile(key, library)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, text, 'utf8')
        await rename(`${file}.tmp`, file)
        return { ok: true }
      })
    },

    /** 面板页面与它的静态文件 */
    async serve(url: URL): Promise<Response> {
      const key = url.hostname
      const path = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      const headers = { 'content-security-policy': PANEL_CSP, 'cache-control': 'no-store', 'access-control-allow-origin': '*' }
      if (path === PLUGIN_BRIDGE_PATH) return new Response(PANEL_BRIDGE_SOURCE, { headers: { ...headers, 'content-type': TYPES['.js']! } })
      if (!isKey(key) || !isPluginFile(path)) return new Response(null, { status: 404 })
      try {
        const p = join(dir, key, path)
        if (!(await stat(p)).isFile()) return new Response(null, { status: 404 })
        const type = TYPES[extname(p).toLowerCase()] ?? 'application/octet-stream'
        const bytes = await readFile(p)
        const body = type.startsWith('text/html') ? withPanelBridge(bytes.toString('utf8')) : new Uint8Array(bytes)
        return new Response(body, { headers: { ...headers, 'content-type': type } })
      } catch {
        return new Response(null, { status: 404 })
      }
    },

    async fetch(key: unknown, url: unknown, init: unknown): Promise<PluginFetchReply | { error: string }> {
      if (!isKey(key) || typeof url !== 'string') return { error: 'bad request' }
      const m = parsePluginManifest(await readFile(join(dir, key, 'plugin.json'), 'utf8').catch(() => undefined))
      const hosts = m.ok && m.manifest.permissions.includes('network') ? m.manifest.hosts : []
      const o = isRecord(init) ? init : {}
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(isRecord(o.headers) ? o.headers : {})) if (typeof v === 'string') headers[k] = v
      const signal = AbortSignal.timeout(FETCH_MS)
      let at = url
      let method = typeof o.method === 'string' ? o.method.toUpperCase() : 'GET'
      let body = typeof o.body === 'string' ? o.body : undefined
      try {
        // 跳转自己跟：每一跳都要在声明的网址里，否则一次跳转就绕过了名单
        for (let hop = 0; hop < 6; hop++) {
          const u = new URL(at)
          if (!hosts.includes(u.origin)) return { error: `not allowed: ${u.origin}` }
          const r = await netFetch(u.href, { method, headers, ...(body !== undefined ? { body } : {}), redirect: 'manual', credentials: 'omit', signal })
          const next = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null
          if (next !== null) {
            at = new URL(next, u).href
            if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === 'POST')) {
              method = 'GET'
              body = undefined
            }
            continue
          }
          const bytes = await r.arrayBuffer()
          if (bytes.byteLength > REPLY_MAX) return { error: 'reply too large' }
          return { ok: r.ok, status: r.status, headers: Object.fromEntries(r.headers), text: new TextDecoder().decode(bytes) }
        }
        return { error: 'too many redirects' }
      } catch (e) {
        return { error: e instanceof Error ? e.message : 'network' }
      }
    },
  }
}
