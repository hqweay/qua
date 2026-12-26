// 发布插件的纯函数：不碰 DOM、不联网、不读 qua。面板与测试共用同一份规则。

export const PUBLISHED_TAG = '已发布'
export const PROP_GITHUB_URL = 'github_url'
export const PROP_BLOG_URL = 'blog_url'
export const PROP_PUBLISH_DATE = 'publish_date'
export const DEFAULT_SLUG_PATTERN = '{title}-{rand5}'
export const DEFAULT_PERMALINK_PATTERN = '/{slug}/'
const ASSET_URL_RE = /qua-asset:\/\/([0-9a-f]{64})/g

export function hasCjk(text) {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(text ?? ''))
}

export function firstLine(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  for (const line of lines) {
    const t = line.trim()
    if (t !== '') return t
  }
  return ''
}

/** 标题：页面用主名；普通块用正文首行 */
export function titleOfBlock(block) {
  const alias = typeof block?.alias === 'string' ? block.alias.trim() : ''
  if (alias !== '') return alias
  return firstLine(block?.text ?? '')
}

export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '')
}

export function tagsOfBlock(block) {
  const tags = Array.isArray(block?.tags) ? block.tags : []
  return tags.filter((t) => typeof t === 'string' && t.trim() !== '' && t.trim() !== PUBLISHED_TAG).map((t) => t.trim())
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function localDateOf(ms = Date.now()) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** `publish_date` 属性的形状（Qua datetime 属性只到分钟）：`YYYY-MM-DDTHH:mm` */
export function localDateTimeOf(ms = Date.now()) {
  const d = new Date(ms)
  return `${localDateOf(ms)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** frontmatter 的时间形状：`YYYY-MM-DD HH:mm:ss`（本地时区，无 T） */
export function localTimestampOf(ms = Date.now()) {
  const d = new Date(ms)
  return `${localDateOf(ms)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** 把任意常见时间串归一成 `YYYY-MM-DD HH:mm:ss`；只有日期时补零点 */
export function normalizeTimestamp(value) {
  const s = typeof value === 'string' ? value.trim() : ''
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s)
  if (!m) return ''
  return `${m[1]} ${m[2] ?? '00'}:${m[3] ?? '00'}:${m[4] ?? '00'}`
}

export function pickTimestamp({ remoteDate, publishDate, now }) {
  for (const v of [remoteDate, publishDate, now]) {
    const t = normalizeTimestamp(typeof v === 'string' ? v : '')
    if (t !== '') return t
  }
  return localTimestampOf()
}

/** 一小串随机数字（模板 `{rand5}` 用）；默认 8 位，按位数截取 */
export function randomDigits(length = 8) {
  const n = Math.max(1, Math.min(32, Math.trunc(length)))
  let out = ''
  const c = globalThis.crypto
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint8Array(n)
    c.getRandomValues(buf)
    for (let i = 0; i < n; i++) out += String(buf[i] % 10)
    return out
  }
  while (out.length < n) out += String(Math.floor(Math.random() * 10))
  return out
}

/**
 * 从模板生成 slug（文章身份）。可用占位符：`{title}`（标题 slug）、`{rand5}` `{randN}`。
 * 明确要求 `{title}` 但标题 slug 为空时返回空串——翻译失败/空标题不能被随机数兜成有效 slug。
 */
export function slugOf(pattern, { title, random }) {
  const raw = String(pattern ?? '').trim() || DEFAULT_SLUG_PATTERN
  const base = slugify(title)
  if (raw.includes('{title}') && base === '') return ''
  const digits = String(random ?? '')
  const out = raw.replace(/\{([a-z]+\d*|\d+)\}/g, (whole, key) => {
    const k = String(key)
    if (k === 'title') return base
    const rand = /^rand(\d*)$/.exec(k)
    if (rand) {
      const want = rand[1] === '' ? 5 : Math.max(1, Math.min(32, Number(rand[1])))
      return digits.padEnd(want, '0').slice(0, want)
    }
    return whole
  })
  return out.replace(/[^a-z0-9-]+/gi, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
}

/**
 * 从模板生成 permalink 路径；**只做 slug 的路径排版**。
 * 可用占位符：`{slug}` `{date}` `{year}` `{month}` `{day}`。
 */
export function permalinkOf(pattern, { slug, date }) {
  const raw = String(pattern ?? '').trim()
  if (raw === '') return ''
  const slugText = String(slug ?? '').trim()
  if (raw.includes('{slug}') && slugText === '') return ''
  const dateText = normalizeTimestamp(date)
  const dm = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateText)
  const vars = {
    slug: slugText,
    date: dm ? `${dm[1]}-${dm[2]}-${dm[3]}` : '',
    year: dm?.[1] ?? '',
    month: dm?.[2] ?? '',
    day: dm?.[3] ?? '',
  }
  const out = raw.replace(/\{(slug|date|year|month|day)\}/g, (whole, key) => vars[key] ?? whole)
  const path = out.trim()
  if (path === '') return ''
  return path.startsWith('/') ? path.replace(/\/{2,}/g, '/') : `/${path.replace(/\/{2,}/g, '/')}`
}

export function yamlQuote(text) {
  const escaped = String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
  return `"${escaped}"`
}

/** 普通文本能裸写就裸写（与参考 header 一致）；可能被 YAML 误读的才加引号 */
export function yamlScalar(text) {
  const s = String(text ?? '')
  if (s === '') return '""'
  if (/[\r\n\t]/.test(s)) return yamlQuote(s)
  if (/^(?:true|false|null|~)$/i.test(s)) return yamlQuote(s)
  if (/^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(s)) return yamlQuote(s)
  if (/:\s|\s#|\s$|[\\"]/.test(s)) return yamlQuote(s)
  return s
}

export function frontmatterOf({ permalink, title, date, updated, comments, toc, tags }) {
  const list = (Array.isArray(tags) ? tags : [])
    .map((t) => String(t).trim())
    .filter((t) => t !== '')
    .map(yamlQuote)
  const lines = ['---']
  if (typeof permalink === 'string' && permalink.trim() !== '') lines.push(`permalink: ${yamlScalar(permalink.trim())}`)
  lines.push(`title: ${yamlScalar(title)}`)
  lines.push(`date: ${yamlQuote(date)}`)
  lines.push(`updated: ${yamlQuote(updated)}`)
  if (comments !== undefined) lines.push(`comments: ${comments ? 'true' : 'false'}`)
  if (toc !== undefined) lines.push(`toc: ${toc ? 'true' : 'false'}`)
  if (list.length > 0) lines.push(`tags: [${list.join(', ')}]`)
  lines.push('---')
  return lines.join('\n')
}

export function composePost(frontmatter, body) {
  const text = String(body ?? '').replace(/^\n+/, '').trimEnd()
  return text === '' ? `${frontmatter}\n` : `${frontmatter}\n\n${text}\n`
}

function parseYamlScalar(raw) {
  const s = String(raw ?? '').trim()
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'")
  return s
}

/** 只读我们写下的那几行 frontmatter；不认识的部分忽略（不在这里实现完整 YAML） */
export function parseFrontmatter(text) {
  const raw = String(text ?? '')
  if (!raw.startsWith('---')) return null
  const end = raw.indexOf('\n---', 3)
  if (end < 0) return null
  const body = raw.slice(3, end)
  const out = {}
  for (const line of body.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    const key = m[1]
    if (key === 'title' || key === 'date' || key === 'updated') out[key] = parseYamlScalar(m[2])
  }
  return out
}

export function parseGithubBlobUrl(url) {
  const clean = String(url ?? '').split(/[?#]/)[0]
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/.exec(clean)
  if (!m) return null
  const decode = (s) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }
  const path = m[4].split('/').map(decode).join('/')
  return { owner: decode(m[1]), repo: decode(m[2]), branch: m[3].split('/').map(decode).join('/'), path }
}

const encodePath = (path) => String(path).split('/').filter((s) => s !== '').map(encodeURIComponent).join('/')

export function blobUrlOf(target) {
  return `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/blob/${target.branch.split('/').map(encodeURIComponent).join('/')}/${encodePath(target.path)}`
}

const trimSlashes = (s) => String(s ?? '').replace(/^\/+|\/+$/g, '')

export function joinPath(dir, name) {
  const d = trimSlashes(dir)
  return d === '' ? name : `${d}/${name}`
}

export function postPathOf(dir, slug) {
  return joinPath(dir, `${slug}.md`)
}

export function postDirOf(path) {
  const clean = String(path ?? '')
  const at = clean.lastIndexOf('/')
  return at < 0 ? '' : clean.slice(0, at)
}

export function slugFromPath(path) {
  const clean = String(path ?? '')
  const base = clean.slice(clean.lastIndexOf('/') + 1)
  return base.endsWith('.md') ? base.slice(0, -3) : base
}

export function postUrlOf(base, slug, permalink) {
  const b = String(base ?? '').replace(/\/+$/g, '')
  const p = typeof permalink === 'string' && permalink.trim() !== '' ? permalink.trim() : ''
  if (p !== '') {
    const path = p.startsWith('/') ? p : `/${p}`
    if (/^https?:\/\//i.test(b)) {
      try {
        return new URL(path, `${b}/`).toString()
      } catch {
        // 坏 base：按字符串拼
      }
    }
    return `${b}${path}`
  }
  return b === '' ? '' : `${b}/${slug}`
}

export function assetFileName(hash, ext) {
  return `${hash}.${String(ext ?? '').replace(/^\./, '') || 'bin'}`
}

export function assetUrlOf(base, filename) {
  const b = String(base ?? '').replace(/\/+$/g, '')
  return b === '' ? '' : `${b}/${filename}`
}

/** 把 Markdown 中的 qua-asset://<hash> 换成上传后的地址；没映射到的 hash 收进 missing */
export function replaceAssets(markdown, urls) {
  const missing = []
  const text = String(markdown ?? '').replace(ASSET_URL_RE, (whole, hash) => {
    const found = urls && Object.prototype.hasOwnProperty.call(urls, hash) ? urls[hash] : ''
    if (typeof found === 'string' && found !== '') return found
    if (!missing.includes(hash)) missing.push(hash)
    return whole
  })
  return { markdown: text, missing }
}

export function stripUpdated(text) {
  return String(text ?? '').replace(/^updated:.*(?:\r?\n)?/m, '')
}

export function isNoop(remoteText, nextText) {
  return stripUpdated(remoteText).trim() === stripUpdated(nextText).trim()
}

export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000) {
    const end = Math.min(i + 0x4000, bytes.length)
    let chunk = ''
    for (let j = i; j < end; j++) chunk += String.fromCharCode(bytes[j])
    binary += chunk
  }
  return btoa(binary)
}

export function base64ToUtf8(text) {
  const binary = atob(String(text ?? '').replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}
