// 发布插件的纯函数：不碰 DOM、不联网、不读 qua。面板与测试共用同一份规则。

export const PUBLISHED_TAG = '已发布'
export const PROP_GITHUB_URL = 'github_url'
export const PROP_BLOG_URL = 'blog_url'
export const PROP_PUBLISH_DATE = 'publish_date'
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

export function localDateTimeOf(ms = Date.now()) {
  const d = new Date(ms)
  return `${localDateOf(ms)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function dateKeyOf(value) {
  const s = typeof value === 'string' ? value.trim() : ''
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}

export function yamlQuote(text) {
  const escaped = String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
  return `"${escaped}"`
}

export function frontmatterOf({ title, date, updated, tags }) {
  const list = (Array.isArray(tags) ? tags : [])
    .map((t) => String(t).trim())
    .filter((t) => t !== '')
    .map(yamlQuote)
  return [
    '---',
    `title: ${yamlQuote(title)}`,
    `date: ${date}`,
    `updated: ${updated}`,
    `tags: [${list.join(', ')}]`,
    '---',
  ].join('\n')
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

export function postUrlOf(base, slug) {
  const b = String(base ?? '').replace(/\/+$/g, '')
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

export function pickDate({ remoteDate, publishDate, today }) {
  for (const v of [remoteDate, publishDate, today]) {
    const key = dateKeyOf(v)
    if (key !== '') return key
  }
  return ''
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
