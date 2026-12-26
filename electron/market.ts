/**
 * **插件市集的桌面网络层**：GitHub topic 搜索、Release 详情、资产下载与校验、缓存。
 *
 * 渲染层 CSP 连不到外网（`connect-src` 只有 self／本地），所以三个动作都住主进程，
 * 走与更新检查同一条 `http.net` 缝（trace／夹具自动覆盖）。
 * 入参只收 `owner/repo` 或用户手输的仓库串：地址一律由这里按发布约定拼出并过白名单，
 * **不是通用下载器**。下载的字节必须与 Release 资产 digest（sha256）一致才交回渲染层。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isMarketRepo, isSafeTag, MARKET_TTL_DETAIL_MS, MARKET_TTL_SEARCH_MS, MARKET_TOPIC, MARKET_ZIP_MAX, marketKey, parseRelease, parseRepo, parseRepoInput, parseRepoSearch, sourceOf, type MarketAsset, type MarketRelease, type MarketRepo } from '../src/core/plugin/market.ts'
import type { PluginSource } from '../src/core/plugin/manifest.ts'

const API = 'https://api.github.com'
const API_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 120_000
const JSON_MAX = 4 * 1024 * 1024
const MANIFEST_MAX = 64 * 1024
const MAX_HOPS = 6
/** 只跟 GitHub 自己的主机：API、网页（Release 下载）、raw、以及资产落盘的 CDN */
const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])

export type MarketNet = (url: string, init?: RequestInit) => Promise<Response>

export type MarketNetErr = 'rate-limited' | 'network' | 'http'

export type MarketFailure = { ok: false; reason: MarketNetErr | 'bad-repo' | 'no-repo' | 'no-release' | 'no-asset' | 'no-digest' | 'too-large' | 'digest-mismatch'; retryAt?: number }

export type MarketSearchReply = { ok: true; repos: MarketRepo[]; fetchedAt: number; stale?: boolean } | MarketFailure
export type MarketDetailReply = { ok: true; repo: MarketRepo; release: MarketRelease | null; manifestText?: string; stale?: boolean } | MarketFailure
export type MarketDownloadReply = { ok: true; source: PluginSource; bytes: Uint8Array } | MarketFailure

interface SearchCache {
  at: number
  etag?: string
  repos: MarketRepo[]
}
interface DetailCache {
  at: number
  repo: MarketRepo
  release: MarketRelease | null
  manifestText?: string
}
interface MarketCache {
  search?: SearchCache
  repos?: Record<string, DetailCache>
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

function sanitizeCache(raw: unknown): MarketCache {
  if (!isRecord(raw)) return {}
  const out: MarketCache = {}
  if (isRecord(raw.search) && typeof raw.search.at === 'number' && Number.isFinite(raw.search.at) && Array.isArray(raw.search.repos)) {
    out.search = {
      at: raw.search.at,
      repos: (raw.search.repos as unknown[]).filter(isMarketRepo).slice(0, 100),
      ...(typeof raw.search.etag === 'string' ? { etag: raw.search.etag } : {}),
    }
  }
  if (isRecord(raw.repos)) {
    const repos: Record<string, DetailCache> = {}
    for (const [key, v] of Object.entries(raw.repos).slice(0, 200)) {
      if (!isRecord(v) || typeof v.at !== 'number' || !Number.isFinite(v.at) || !isMarketRepo(v.repo)) continue
      if (v.release !== null && !isRecord(v.release)) continue
      repos[key] = {
        at: v.at,
        repo: v.repo,
        release: (v.release as MarketRelease | null) ?? null,
        ...(typeof v.manifestText === 'string' ? { manifestText: v.manifestText } : {}),
      }
    }
    out.repos = repos
  }
  return out
}

/** 读响应体，超出上限立刻停（`content-length` 先判，再按流累计） */
async function readLimited(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > max) return null
  const body = res.body
  if (!body) {
    const all = new Uint8Array(await res.arrayBuffer())
    return all.byteLength > max ? null : all
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > max) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

const decoder = new TextDecoder()

function retryAtOf(res: Response, now: number): number | undefined {
  const reset = Number(res.headers.get('x-ratelimit-reset') ?? '')
  if (Number.isFinite(reset) && reset > 0) return reset * 1000
  const after = Number(res.headers.get('retry-after') ?? '')
  if (Number.isFinite(after) && after > 0) return now + after * 1000
  return undefined
}

/**
 * Electron 的 `net.fetch` 在 `redirect: 'manual'` 下一遇到跳转就抛 `Redirect was cancelled`，
 * 既没有 Response 也没有 Location（实测 Electron 37）；此时只能退回让运行时自己跟。
 */
function isRedirectCancelled(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return /redirect.{0,20}cancel/i.test(msg)
}

function isRateLimited(res: Response): boolean {
  if (res.status === 429) return true
  return res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0'
}

export interface PluginMarketOptions {
  /** 数据根：缓存放 `<root>/cache/market.json` */
  root: string
  net: MarketNet
  /** User-Agent 尾注（例 `qua/0.1.0-beta.40`） */
  userAgent?: string
  now?: () => number
}

export interface PluginMarket {
  search(force?: boolean): Promise<MarketSearchReply>
  /** 用户手输的仓库串（`owner/repo`、`github:owner/repo`、GitHub 链接） */
  detail(input: string, force?: boolean): Promise<MarketDetailReply>
  /** 按约定取 `plugin.zip`：手动跟跳并逐跳验主机，字节与 publish 时记录的 sha256 一致才回 */
  download(input: string): Promise<MarketDownloadReply>
}

export function createPluginMarket(opts: PluginMarketOptions): PluginMarket {
  const cacheFile = join(opts.root, 'cache', 'market.json')
  const now = opts.now ?? (() => Date.now())
  const ua = opts.userAgent ?? 'qua'

  let cache: MarketCache | null = null
  let writeChain: Promise<void> = Promise.resolve()

  const load = async (): Promise<MarketCache> => {
    if (cache) return cache
    try {
      const raw: unknown = JSON.parse(await readFile(cacheFile, 'utf8'))
      cache = sanitizeCache(raw)
    } catch {
      cache = {}
    }
    return cache
  }

  const persist = (): Promise<void> => {
    const snap = JSON.stringify(cache ?? {})
    writeChain = writeChain
      .then(async () => {
        await mkdir(dirname(cacheFile), { recursive: true })
        const tmp = `${cacheFile}.tmp-${process.pid}-${now()}`
        await writeFile(tmp, snap, 'utf8')
        await rename(tmp, cacheFile)
      })
      .catch(() => {})
    return writeChain
  }

  /**
   * 发一个 GET，优先自己逐跳跟：
   * - 3xx 带 Location：下一跳必须仍是白名单里的 https 主机；
   * - 运行时不交回 manual 的跳转（Electron：直接抛 `Redirect was cancelled`；另一些实现：
   *   `opaqueredirect`／status 0）：退回让运行时自己跟同一起点，再按最终 `res.url` 复验白名单。
   *   起始 URL 到这里之前已经过白名单（API／raw 的固定主机，或 `github.com` 上的下载地址）。
   */
  async function get(url: string, init: { headers?: Record<string, string>; timeoutMs: number }, allow: (u: URL) => boolean): Promise<{ ok: true; res: Response } | { ok: false; reason: MarketNetErr }> {
    const signal = AbortSignal.timeout(init.timeoutMs)
    const headers = { 'user-agent': ua, ...(init.headers ?? {}) }
    const followFrom = async (u: URL): Promise<{ ok: true; res: Response } | { ok: false; reason: MarketNetErr }> => {
      let followed: Response
      try {
        followed = await opts.net(u.href, { method: 'GET', headers, redirect: 'follow', signal })
      } catch {
        return { ok: false, reason: 'network' }
      }
      // Node／undici 会给出最终 url：再验一次；Electron 的 Response.url 恒为空串，跳转无法逐跳观察，
      // 只能依赖起点已校验（见函数注释）。
      if (followed.url !== '') {
        let end: URL
        try {
          end = new URL(followed.url)
        } catch {
          return { ok: false, reason: 'http' }
        }
        if (end.protocol !== 'https:' || !ALLOWED_HOSTS.has(end.hostname) || !allow(end)) return { ok: false, reason: 'http' }
      }
      return { ok: true, res: followed }
    }
    let at = url
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      let u: URL
      try {
        u = new URL(at)
      } catch {
        return { ok: false, reason: 'http' }
      }
      if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || !ALLOWED_HOSTS.has(u.hostname) || !allow(u)) {
        return { ok: false, reason: 'http' }
      }
      let res: Response
      try {
        res = await opts.net(u.href, { method: 'GET', headers, redirect: 'manual', signal })
      } catch (e) {
        if (!isRedirectCancelled(e)) return { ok: false, reason: 'network' }
        return followFrom(u)
      }
      if (res.type === 'opaqueredirect' || res.status === 0) return followFrom(u)
      // 304 Not Modified 不是跳转：原样交给调用方按 ETag 缓存处理
      if (res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308) {
        const location = res.headers.get('location')
        if (!location) return { ok: false, reason: 'http' }
        try {
          at = new URL(location, u).href
        } catch {
          return { ok: false, reason: 'http' }
        }
        continue
      }
      return { ok: true, res }
    }
    return { ok: false, reason: 'http' }
  }

  type GhJson = { ok: true; notModified: boolean; text?: string; etag?: string } | { ok: false; reason: MarketNetErr | 'not-found'; retryAt?: number }

  async function getJson(url: string, etag?: string): Promise<GhJson> {
    const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
    if (etag) headers['if-none-match'] = etag
    const r = await get(url, { headers, timeoutMs: API_TIMEOUT_MS }, (u) => u.hostname === 'api.github.com')
    if (!r.ok) return r
    const res = r.res
    if (res.status === 304) return { ok: true, notModified: true }
    if (res.status === 404) return { ok: false, reason: 'not-found' }
    if (isRateLimited(res)) {
      const retryAt = retryAtOf(res, now())
      return { ok: false, reason: 'rate-limited', ...(retryAt !== undefined ? { retryAt } : {}) }
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: 'http' }
    let bytes: Uint8Array | null
    try {
      bytes = await readLimited(res, JSON_MAX)
    } catch {
      return { ok: false, reason: 'network' }
    }
    if (bytes === null) return { ok: false, reason: 'http' }
    const et = res.headers.get('etag')
    return { ok: true, notModified: false, text: decoder.decode(bytes), ...(et ? { etag: et } : {}) }
  }

  async function search(force = false): Promise<MarketSearchReply> {
    const c = await load()
    const hit = c.search
    if (hit && !force && now() - hit.at < MARKET_TTL_SEARCH_MS) return { ok: true, repos: hit.repos, fetchedAt: hit.at }
    const url = `${API}/search/repositories?q=${encodeURIComponent(`topic:${MARKET_TOPIC}`)}&per_page=50&sort=updated&order=desc`
    const r = await getJson(url, hit?.etag)
    if (r.ok) {
      if (r.notModified) {
        if (!hit) return { ok: false, reason: 'http' }
        c.search = { ...hit, at: now() }
        await persist()
        return { ok: true, repos: c.search.repos, fetchedAt: c.search.at }
      }
      let raw: unknown = null
      try {
        raw = JSON.parse(r.text ?? '')
      } catch {
        raw = null
      }
      if (raw !== null) {
        const repos = parseRepoSearch(raw)
        c.search = { at: now(), repos, ...(r.etag !== undefined ? { etag: r.etag } : {}) }
        await persist()
        return { ok: true, repos, fetchedAt: c.search.at }
      }
      if (hit) return { ok: true, repos: hit.repos, fetchedAt: hit.at, stale: true }
      return { ok: false, reason: 'http' }
    }
    if (hit) return { ok: true, repos: hit.repos, fetchedAt: hit.at, stale: true }
    if (r.reason === 'not-found') return { ok: false, reason: 'http' }
    return { ok: false, reason: r.reason, ...(r.retryAt !== undefined ? { retryAt: r.retryAt } : {}) }
  }

  async function fetchManifest(repo: MarketRepo, release: MarketRelease): Promise<string | undefined> {
    if (!release.asset || !isSafeTag(release.tag)) return undefined
    const url = `https://raw.githubusercontent.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/${encodeURIComponent(release.tag)}/plugin.json`
    const r = await get(url, { headers: { accept: 'application/json' }, timeoutMs: API_TIMEOUT_MS }, (u) => u.hostname === 'raw.githubusercontent.com')
    if (!r.ok || r.res.status !== 200) return undefined
    try {
      const bytes = await readLimited(r.res, MANIFEST_MAX)
      return bytes === null ? undefined : decoder.decode(bytes)
    } catch {
      return undefined
    }
  }

  async function detail(input: string, force = false): Promise<MarketDetailReply> {
    const parsed = parseRepoInput(input)
    if (!parsed) return { ok: false, reason: 'bad-repo' }
    const c = await load()
    const key = marketKey(parsed.owner, parsed.repo)
    const hit = c.repos?.[key]
    const reply = (e: DetailCache, stale = false): MarketDetailReply => ({
      ok: true,
      repo: e.repo,
      release: e.release,
      ...(e.manifestText !== undefined ? { manifestText: e.manifestText } : {}),
      ...(stale ? { stale: true } : {}),
    })

    if (hit && !force && now() - hit.at < MARKET_TTL_DETAIL_MS) {
      // 权限预览缺失时补取一次 raw（不占 API 限流；raw 404 就认没有）
      if (hit.release?.asset && hit.manifestText === undefined) {
        const text = await fetchManifest(hit.repo, hit.release)
        if (text !== undefined) {
          hit.manifestText = text
          await persist()
        }
      }
      return reply(hit)
    }

    /* 仓库元信息：先查缓存（详情的 / 搜索的），没有才打 /repos */
    let repo: MarketRepo | null = hit?.repo ?? null
    if (!repo) {
      repo = c.search?.repos.find((x) => marketKey(x.owner, x.name) === key) ?? null
    }
    if (!repo) {
      const r = await getJson(`${API}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`)
      if (r.ok && !r.notModified) {
        let raw: unknown = null
        try {
          raw = JSON.parse(r.text ?? '')
        } catch {
          raw = null
        }
        repo = parseRepo(raw)
        if (!repo) return { ok: false, reason: 'no-repo' }
      } else if (!r.ok && r.reason === 'not-found') {
        return { ok: false, reason: 'no-repo' }
      } else if (hit) {
        return reply(hit, true)
      } else if (r.ok) {
        return { ok: false, reason: 'http' }
      } else {
        const reason = r.reason === 'not-found' ? 'http' : r.reason
        return { ok: false, reason, ...(r.retryAt !== undefined ? { retryAt: r.retryAt } : {}) }
      }
    }

    const rele = await getJson(`${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/releases/latest`)
    let release: MarketRelease | null
    if (rele.ok && !rele.notModified) {
      let raw: unknown = null
      try {
        raw = JSON.parse(rele.text ?? '')
      } catch {
        raw = null
      }
      if (raw === null) return { ok: false, reason: 'http' }
      release = parseRelease(raw)
    } else if (rele.ok) {
      return { ok: false, reason: 'http' }
    } else if (rele.reason === 'not-found') {
      release = null
    } else if (hit) {
      return reply(hit, true)
    } else {
      return { ok: false, reason: rele.reason, ...(rele.retryAt !== undefined ? { retryAt: rele.retryAt } : {}) }
    }

    const manifestText = release ? await fetchManifest(repo, release) : undefined
    const entry: DetailCache = { at: now(), repo, release, ...(manifestText !== undefined ? { manifestText } : {}) }
    c.repos = { ...(c.repos ?? {}), [key]: entry }
    await persist()
    return reply(entry)
  }

  async function download(input: string): Promise<MarketDownloadReply> {
    const d = await detail(input)
    if (!d.ok) return d
    if (!d.release) return { ok: false, reason: 'no-release' }
    const release = d.release
    const asset = release.asset
    if (!asset) return { ok: false, reason: 'no-asset' }
    if (!asset.sha256) return { ok: false, reason: 'no-digest' }
    let assetUrl: URL
    try {
      assetUrl = new URL(asset.downloadUrl)
    } catch {
      return { ok: false, reason: 'http' }
    }
    // 初始地址必须是 github.com 的 Release 下载；之后每一跳仍受 ALLOWED_HOSTS 约束
    if (assetUrl.protocol !== 'https:' || assetUrl.hostname !== 'github.com' || assetUrl.username !== '' || assetUrl.password !== '') {
      return { ok: false, reason: 'http' }
    }
    const r = await get(assetUrl.href, { headers: { accept: 'application/octet-stream' }, timeoutMs: DOWNLOAD_TIMEOUT_MS }, () => true)
    if (!r.ok) return r
    const res = r.res
    if (isRateLimited(res)) {
      const retryAt = retryAtOf(res, now())
      return { ok: false, reason: 'rate-limited', ...(retryAt !== undefined ? { retryAt } : {}) }
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, reason: 'http' }
    const declared = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > MARKET_ZIP_MAX) return { ok: false, reason: 'too-large' }
    let bytes: Uint8Array | null
    try {
      bytes = await readLimited(res, MARKET_ZIP_MAX)
    } catch {
      return { ok: false, reason: 'network' }
    }
    if (bytes === null) return { ok: false, reason: 'too-large' }
    if (bytes.byteLength === 0) return { ok: false, reason: 'http' }
    if (sha256Hex(bytes) !== asset.sha256) return { ok: false, reason: 'digest-mismatch' }
    return { ok: true, source: sourceOf(d.repo, release, asset), bytes }
  }

  return { search, detail, download }
}

/** 磁盘上的官方插件市集没有额外的索引文件：发现靠 GitHub topic；该类型便于主进程类型收窄 */
export type { MarketAsset, MarketRepo, MarketRelease }
