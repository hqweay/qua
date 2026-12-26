/**
 * **插件市集的纯逻辑**：发布约定、GitHub 响应的归一、版本与权限差、仓库输入解析。
 *
 * 零 I/O：网络在主进程 `electron/market.ts`，安装仍走现有 zip 安装与整包指纹许可。
 * 约定（作者侧只有四件事）：仓库加 topic `qua-plugin`；根目录放 `plugin.json`；
 * Release tag 为 `v<版本>`；Release 挂资产 `plugin.zip`（sha256 取 GitHub 资产 digest）。
 */
import {
  isPluginFile,
  PLUGIN_BYTES_MAX,
  PLUGIN_FILES_MAX,
  type PluginPermission,
  type PluginSource,
} from './manifest.ts'

export const MARKET_TOPIC = 'qua-plugin'
export const MARKET_ASSET_NAME = 'plugin.zip'
/** zip 本身的上限（解压后另有 30 MB 预算）：比解压上限宽 2 MB 给压缩元数据留余量 */
export const MARKET_ZIP_MAX = PLUGIN_BYTES_MAX + 2 * 1024 * 1024
export const MARKET_TTL_SEARCH_MS = 24 * 60 * 60 * 1000
export const MARKET_TTL_DETAIL_MS = 6 * 60 * 60 * 1000

export interface MarketRepo {
  owner: string
  name: string
  /** `owner/repo` */
  fullName: string
  /** GitHub 的数字 id（不是名字）：认「同一仓库」只认它 */
  repoId: number
  description?: string
  stars: number
  pushedAt?: string
  htmlUrl: string
}

export interface MarketAsset {
  id: number
  name: string
  size: number
  /** 64 位小写 hex；GitHub 资产 `digest` 没有或不是 sha256 时没有这一格 */
  sha256?: string
  downloadUrl: string
}

export interface MarketRelease {
  tag: string
  /** tag 去掉开头的 v：`v1.2.0` → `1.2.0` */
  version: string
  notes?: string
  publishedAt?: string
  immutable: boolean
  /** 按约定挑出来的资产；没有合适的 `.zip` 时 null */
  asset: MarketAsset | null
}

export type MarketReleaseIssue = 'no-asset' | 'no-digest' | 'too-large'

export interface PermissionDiff {
  permissionsAdded: PluginPermission[]
  permissionsRemoved: PluginPermission[]
  hostsAdded: string[]
  hostsRemoved: string[]
  changed: boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : undefined)
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const TAG_RE = /^[A-Za-z0-9._+-]{1,60}$/

/**
 * 用户输入的仓库：`owner/repo`、`github:owner/repo`、`github.com/owner/repo` 或完整链接
 * （链接后面带的 `/tree/...`、`?tab=...` 一律忽略）。只认 GitHub，别的宿主不收。
 */
export function parseRepoInput(raw: string): { owner: string; repo: string } | null {
  if (typeof raw !== 'string') return null
  let s = raw.trim()
  if (s === '' || s.length > 400) return null
  if (/^github:/i.test(s)) s = s.slice('github:'.length).trim()
  else s = s.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
  s = s.split(/[?#]/)[0] ?? ''
  const parts = s.split('/').filter((x) => x !== '')
  if (parts.length < 2) return null
  const owner = parts[0] ?? ''
  let repo = parts[1] ?? ''
  if (/\.git$/i.test(repo)) repo = repo.slice(0, -4)
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null
  return { owner, repo }
}

export const marketKey = (owner: string, repo: string): string => `${owner.toLowerCase()}/${repo.toLowerCase()}`

/** 同一个仓库的展示用链接（不跟随用户给的链接，自己拼） */
export const repoUrl = (fullName: string): string => `https://github.com/${fullName}`

function repoOf(v: unknown): MarketRepo | null {
  if (!isRecord(v)) return null
  const id = v.id
  const fullName = typeof v.full_name === 'string' ? v.full_name : ''
  const at = fullName.indexOf('/')
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0 || at <= 0) return null
  const owner = fullName.slice(0, at)
  const name = fullName.slice(at + 1)
  if (!OWNER_RE.test(owner) || !REPO_RE.test(name) || name === '.' || name === '..') return null
  const htmlUrl = typeof v.html_url === 'string' && v.html_url !== '' ? v.html_url : repoUrl(fullName)
  const stars = typeof v.stargazers_count === 'number' && Number.isFinite(v.stargazers_count) && v.stargazers_count > 0 ? Math.floor(v.stargazers_count) : 0
  return {
    owner,
    name,
    fullName: `${owner}/${name}`,
    repoId: id,
    ...(str(v.description, 300) !== undefined ? { description: str(v.description, 300) } : {}),
    stars,
    ...(str(v.pushed_at, 40) !== undefined ? { pushedAt: str(v.pushed_at, 40) } : {}),
    htmlUrl,
  }
}

/** 搜索响应：去掉归档与 fork——市集只列还在维护、自己发布的自有仓库 */
export function parseRepoSearch(raw: unknown): MarketRepo[] {
  const items = isRecord(raw) && Array.isArray(raw.items) ? (raw.items as unknown[]) : []
  const out: MarketRepo[] = []
  const seen = new Set<number>()
  for (const item of items) {
    if (isRecord(item) && (item.archived === true || item.fork === true)) continue
    const repo = repoOf(item)
    if (!repo || seen.has(repo.repoId)) continue
    seen.add(repo.repoId)
    out.push(repo)
  }
  return out
}

/** 单个仓库响应（手动输入 `owner/repo` 时取元信息） */
export const parseRepo = (raw: unknown): MarketRepo | null => (isRecord(raw) && raw.archived !== true && raw.fork !== true ? repoOf(raw) : null)

const digestOf = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const m = /^sha256:([0-9a-f]{64})$/i.exec(v.trim())
  return m ? m[1]!.toLowerCase() : undefined
}

/**
 * 从资产里挑插件包：先认约定名 `plugin.zip`；没有约定名时，只有**唯一**一个 `.zip` 才认
 * （多个 zip 不猜——挑错资产比报错更难查）。
 */
export function pickReleaseAsset(assets: readonly MarketAsset[]): MarketAsset | null {
  const zips = assets.filter((a) => a.name.toLowerCase().endsWith('.zip'))
  const named = zips.find((a) => a.name.toLowerCase() === MARKET_ASSET_NAME)
  if (named) return named
  return zips.length === 1 ? zips[0]! : null
}

/** `releases/latest` 的响应；draft／prerelease／缺 tag 一律当没有 */
export function parseRelease(raw: unknown): MarketRelease | null {
  if (!isRecord(raw) || raw.draft === true || raw.prerelease === true) return null
  const tag = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : ''
  if (tag === '' || tag.length > 100) return null
  const assets: MarketAsset[] = []
  for (const a of Array.isArray(raw.assets) ? (raw.assets as unknown[]) : []) {
    if (!isRecord(a)) continue
    const id = a.id
    const name = typeof a.name === 'string' ? a.name : ''
    const downloadUrl = typeof a.browser_download_url === 'string' ? a.browser_download_url : ''
    if (typeof id !== 'number' || !Number.isInteger(id) || name === '' || downloadUrl === '') continue
    const size = typeof a.size === 'number' && Number.isFinite(a.size) && a.size >= 0 ? Math.floor(a.size) : 0
    const sha256 = digestOf(a.digest)
    assets.push({ id, name, size, downloadUrl, ...(sha256 !== undefined ? { sha256 } : {}) })
  }
  const notes = typeof raw.body === 'string' && raw.body.trim() !== '' ? raw.body.trim().slice(0, 4000) : undefined
  return {
    tag,
    version: versionOfTag(tag),
    ...(notes !== undefined ? { notes } : {}),
    ...(str(raw.published_at, 40) !== undefined ? { publishedAt: str(raw.published_at, 40) } : {}),
    immutable: raw.immutable === true,
    asset: pickReleaseAsset(assets),
  }
}

export function releaseIssue(release: MarketRelease): MarketReleaseIssue | null {
  if (!release.asset) return 'no-asset'
  if (!release.asset.sha256) return 'no-digest'
  if (release.asset.size > MARKET_ZIP_MAX) return 'too-large'
  return null
}

/** tag 的第 3 步：能放进 raw 地址的才当作可用 tag */
export const isSafeTag = (tag: string): boolean => TAG_RE.test(tag)

export function versionOfTag(tag: string): string {
  return /^[vV]\d/.test(tag) ? tag.slice(1) : tag
}

function coreOf(v: string): number[] | null {
  const core = v.split(/[-+]/, 1)[0] ?? ''
  if (core === '') return null
  const parts = core.split('.')
  if (!parts.every((x) => /^\d+$/.test(x))) return null
  return parts.map(Number)
}

const compareParts = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/**
 * `next` 是否比 `cur` 新。数字段按数字比（1.10 > 1.9）；核心相同则带后缀的预发布版比正式版旧；
 * 都不是数字版本时只能看字符串次序，相等不算新。
 */
export function versionNewer(next: string, cur: string): boolean {
  const a = versionOfTag(next.trim()).replace(/^[vV]/, '')
  const b = versionOfTag(cur.trim()).replace(/^[vV]/, '')
  if (a === b) return false
  const ac = coreOf(a)
  const bc = coreOf(b)
  if (ac && bc) {
    const core = compareParts(ac, bc)
    if (core !== 0) return core > 0
    const as = a.split(/[-+]/, 2)[1] ?? ''
    const bs = b.split(/[-+]/, 2)[1] ?? ''
    if (as === bs) return false
    if (as === '') return true
    if (bs === '') return false
    return as > bs
  }
  return a > b
}

/** 权限与联网名单的差：升级确认里先说清新多要了什么 */
export function diffPermissions(
  from: { permissions: readonly PluginPermission[]; hosts: readonly string[] },
  to: { permissions: readonly PluginPermission[]; hosts: readonly string[] },
): PermissionDiff {
  const permissionsAdded = to.permissions.filter((x) => !from.permissions.includes(x))
  const permissionsRemoved = from.permissions.filter((x) => !to.permissions.includes(x))
  const hostsAdded = to.hosts.filter((x) => !from.hosts.includes(x))
  const hostsRemoved = from.hosts.filter((x) => !to.hosts.includes(x))
  return {
    permissionsAdded,
    permissionsRemoved,
    hostsAdded,
    hostsRemoved,
    changed: permissionsAdded.length + permissionsRemoved.length + hostsAdded.length + hostsRemoved.length > 0,
  }
}

export type ZipBudgetReason = 'too-large' | 'files' | 'file-name' | 'zip'

/** 解压前的预算：压缩字节、条目数、文件名与声明的解压总和都在这里一次判掉（防 zip 炸弹） */
export function checkZipBudget(
  zipBytes: number,
  entries: readonly { path: string; size: number }[],
): { ok: true } | { ok: false; reason: ZipBudgetReason } {
  if (!Number.isFinite(zipBytes) || zipBytes <= 0 || zipBytes > MARKET_ZIP_MAX) return { ok: false, reason: 'too-large' }
  const files = entries.filter((e) => !e.path.endsWith('/'))
  if (files.length > PLUGIN_FILES_MAX) return { ok: false, reason: 'files' }
  let total = 0
  for (const f of files) {
    if (!isPluginFile(f.path)) return { ok: false, reason: 'file-name' }
    if (!Number.isFinite(f.size) || f.size < 0) return { ok: false, reason: 'zip' }
    total += f.size
    if (total > PLUGIN_BYTES_MAX) return { ok: false, reason: 'too-large' }
  }
  return { ok: true }
}

/** 下载并校验完之后记下的出处 */
export function sourceOf(repo: MarketRepo, release: MarketRelease, asset: MarketAsset): PluginSource {
  if (!asset.sha256) throw new Error('market: asset has no sha256')
  return { kind: 'github', repo: repo.fullName, repoId: repo.repoId, tag: release.tag, asset: asset.name, sha256: asset.sha256 }
}

/** 市集清单项（缓存与 IPC 共用的小校验；手写或损坏的缓存不应让页面崩） */
export function isMarketRepo(v: unknown): v is MarketRepo {
  return (
    isRecord(v) &&
    typeof v.owner === 'string' &&
    OWNER_RE.test(v.owner) &&
    typeof v.name === 'string' &&
    REPO_RE.test(v.name) &&
    v.fullName === `${v.owner}/${v.name}` &&
    typeof v.repoId === 'number' &&
    Number.isInteger(v.repoId) &&
    v.repoId > 0 &&
    typeof v.stars === 'number' &&
    typeof v.htmlUrl === 'string'
  )
}
