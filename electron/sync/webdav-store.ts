/**
 * **WebDAV 当存储**（坚果云、Nextcloud、群晖这类；`RemoteStore` 的一种实现）。
 *
 * 只用五个方法：`PUT`／`GET`／`DELETE`／`MKCOL`／`PROPFIND`（`Depth: 1`，很多服务不许无限深）。
 * 所有东西放在地址下面的 `Qua/` 里，不和用户的文件混在一起。
 *
 * 和 S3 的差别都收在这里：目录要先建；列目录没有「从某个名字之后开始」；
 * 有的服务按请求数限流，所以并发压得低。
 */
import type { Transport } from '../net/transport.ts'
import { DEFAULT_RETRY, withRetry, type RetryBudget, type RetryClock } from './retry.ts'
import { timeoutFor } from './request-timeout.ts'
import { decodeXmlEntities } from './xml.ts'
import type { SyncTarget } from './target.ts'

export interface WebDavConfig {
  url: string
  username: string
  password: string
}

export class WebDavError extends Error {
  readonly status: number
  constructor(status: number, method: string) {
    super(`webdav ${status} ${method}`)
    this.status = status
  }
}

interface Entry {
  name: string
  dir: boolean
  at: number
}

const ROOT_DIR = 'Qua'
const DELETE_CONCURRENCY = 4
const PROPFIND_BODY = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getlastmodified/></d:prop></d:propfind>'

export class WebDavStore implements SyncTarget {
  private readonly base: string
  private readonly auth: string
  private readonly fetchImpl: Transport
  private readonly retry: RetryBudget
  private readonly clock: RetryClock | undefined
  /** 这次运行里确认存在的目录（少发 `MKCOL`） */
  private readonly dirs = new Set<string>()

  constructor(cfg: WebDavConfig, opts: { fetch?: Transport; retry?: RetryBudget; clock?: RetryClock } = {}) {
    const url = cfg.url.trim().replace(/\/+$/, '')
    this.base = url.endsWith(`/${ROOT_DIR}`) ? url : `${url}/${ROOT_DIR}`
    this.auth = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64')}`
    this.fetchImpl = opts.fetch ?? fetch
    this.retry = opts.retry ?? DEFAULT_RETRY
    this.clock = opts.clock
  }

  private async send(method: string, url: string, init: { body?: Uint8Array | string; headers?: Record<string, string> } = {}): Promise<Response> {
    return withRetry(
      async () => {
        const r = await this.fetchImpl(url, {
          method,
          headers: { Authorization: this.auth, ...init.headers },
          body: init.body as BodyInit | undefined,
          signal: AbortSignal.timeout(timeoutFor(init.body?.length ?? 0)),
        })
        if (r.status === 429 || r.status >= 500) {
          await r.body?.cancel()
          throw new WebDavError(r.status, method)
        }
        return r
      },
      { budget: this.retry, ...(this.clock !== undefined ? { clock: this.clock } : {}) },
    )
  }

  private urlOf(name: string): string {
    return name === '' ? this.base : `${this.base}/${name.split('/').map(encodeURIComponent).join('/')}`
  }

  /** 逐层建目录；已经在 ⇒ 405，也算成 */
  private async ensureDir(dir: string): Promise<void> {
    if (this.dirs.has(dir)) return
    if (dir !== '') await this.ensureDir(dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '')
    const r = await this.send('MKCOL', `${this.urlOf(dir)}/`)
    await r.body?.cancel()
    if (!r.ok && r.status !== 405) throw new WebDavError(r.status, 'MKCOL')
    this.dirs.add(dir)
  }

  async put(name: string, bytes: Uint8Array): Promise<void> {
    const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : ''
    for (let again = false; ; again = true) {
      await this.ensureDir(dir)
      const r = await this.send('PUT', this.urlOf(name), { body: bytes })
      await r.body?.cancel()
      if (r.ok) return
      // 目录被人删过：记住的不作数了，重建一次再试
      if (again || (r.status !== 404 && r.status !== 409)) throw new WebDavError(r.status, 'PUT')
      this.dirs.clear()
    }
  }

  async get(name: string): Promise<Uint8Array | undefined> {
    const r = await this.send('GET', this.urlOf(name))
    if (r.ok) return new Uint8Array(await r.arrayBuffer())
    await r.body?.cancel()
    if (r.status === 404) return undefined
    throw new WebDavError(r.status, 'GET')
  }

  /** 列一层目录；目录不在 ⇒ 空 */
  private async entries(dir: string): Promise<Entry[]> {
    const out = new Map<string, Entry>()
    const self = pathOf(this.urlOf(dir), this.base)
    let url: string | null = `${this.urlOf(dir)}/`
    while (url !== null) {
      const r = await this.send('PROPFIND', url, {
        body: PROPFIND_BODY,
        headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      })
      if (r.status === 404) {
        await r.body?.cancel()
        return []
      }
      if (r.status !== 207 && !r.ok) {
        await r.body?.cancel()
        throw new WebDavError(r.status, 'PROPFIND')
      }
      for (const block of (await r.text()).matchAll(/<(?:[\w-]+:)?response[\s>]([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)) {
        const body = block[1]!
        const href = /<(?:[\w-]+:)?href[^>]*>([^<]*)</i.exec(body)
        if (!href) continue
        const path = pathOf(decodeXmlEntities(href[1]!.trim()), this.base)
        if (path === null || path === self) continue
        const name = path.slice(path.lastIndexOf('/') + 1)
        const when = /<(?:[\w-]+:)?getlastmodified[^>]*>([^<]*)</i.exec(body)
        out.set(name, {
          name,
          dir: /<(?:[\w-]+:)?collection[\s/>]/i.test(body),
          at: when ? Date.parse(when[1]!) : Number.NaN,
        })
      }
      url = nextPage(r.headers.get('link'), url)
    }
    return [...out.values()]
  }

  private async walk(prefix: string): Promise<{ name: string; at: number }[]> {
    const out: { name: string; at: number }[] = []
    const visit = async (dir: string): Promise<void> => {
      for (const e of await this.entries(dir)) {
        const name = dir === '' ? e.name : `${dir}/${e.name}`
        if (e.dir) await visit(name)
        else if (name.startsWith(prefix)) out.push({ name, at: e.at })
      }
    }
    await visit(prefix.slice(0, Math.max(0, prefix.lastIndexOf('/'))))
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  async list(prefix: string, opts: { startAfter?: string } = {}): Promise<string[]> {
    const names = (await this.walk(prefix)).map((e) => e.name)
    const after = opts.startAfter
    return after === undefined ? names : names.filter((n) => n > after)
  }

  async listWithTime(prefix: string): Promise<{ name: string; at: number }[]> {
    return this.walk(prefix)
  }

  async listPrefixes(prefix: string): Promise<string[]> {
    const dirs = (await this.entries(prefix.replace(/\/$/, ''))).filter((e) => e.dir)
    return dirs.map((e) => `${prefix}${e.name}/`).sort()
  }

  async delete(name: string): Promise<void> {
    const r = await this.send('DELETE', this.urlOf(name))
    await r.body?.cancel()
    if (!r.ok && r.status !== 404) throw new WebDavError(r.status, 'DELETE')
  }

  async deleteMany(names: readonly string[]): Promise<void> {
    const queue = [...names]
    await Promise.all(
      Array.from({ length: DELETE_CONCURRENCY }, async () => {
        for (let name = queue.shift(); name !== undefined; name = queue.shift()) await this.delete(name)
      }),
    )
  }

  /** 建目录这一步就把地址、账号、写权限都验了 */
  async probe(): Promise<void> {
    this.dirs.clear()
    await this.ensureDir('')
  }

  async hasAnyObject(): Promise<boolean> {
    return (await this.entries('')).length > 0
  }
}

/** `href` 可能是完整地址也可能只有路径；统一成解码后的路径，去掉尾斜杠 */
function pathOf(href: string, base: string): string | null {
  try {
    return decodeURIComponent(new URL(href, base).pathname).replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** 目录太大时有的服务分页（`Link: <…>; rel="next"`）；只跟同一个站点的，凭据不外带 */
function nextPage(link: string | null, from: string): string | null {
  const m = link === null ? null : /<([^>]+)>\s*;[^,]*rel="?next"?/i.exec(link)
  if (m === null) return null
  const next = new URL(m[1]!, from)
  return next.origin === new URL(from).origin && next.href !== from ? next.href : null
}
