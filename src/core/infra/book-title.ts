/**
 * **书的显示名**：插入时把“书名”写进块的行，而不是让书卡再长一个标题。
 *
 * 判据分两段，先真后兜底：
 *   ① EPUB 的 OPF `dc:title`（书自己说的名字）；
 *   ② 文件名去扩展名（人可读的兜底，不把机器名留在正文里）。
 *
 * PDF 的元数据没有一条可靠又便宜的轻量读取路径（Info 字典常被压进对象流），
 * 所以 PDF 走 ②；不要为了一个标题把 pdf.js 在插入路径上加载一遍。
 *
 * 这里只读字节，不碰块、不碰存储；失败一律返回空串，由调用方回落文件名。
 * 上限只保护“别为一本书把 200MB 读进内存”：超限就不猜，走文件名。
 */
import { bookKindOf } from './assets.ts'
import { entryBytes, zipEntries } from './zip.ts'

/** 元数据提取的读取上限：EPUB 通常远小于此；超限就直接用文件名。 */
const MAX_TITLE_SCAN_BYTES = 64 * 1024 * 1024
const MAX_TITLE_CHARS = 200

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** XML 文本 → 纯文本：去标签、解实体（OPF 的标题偶尔带 `<span>` 或数字实体）。 */
function xmlText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body: string) => {
      if (body[0] === '#') {
        const hex = body[1]?.toLowerCase() === 'x'
        const n = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
      }
      return XML_ENTITIES[body.toLowerCase()] ?? m
    })
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS)
}

/**
 * **文件名 → 书名**：去掉书格式扩展名，下划线当空格，其余保持作者原来的字符。
 *
 * 不按“像不像机器名”过滤：书的名字先有总比没有好，用户可以改；
 * 图片那边才需要“文件名不是说明”的判据。
 */
export function titleFromFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').trim()
  const stem = base.replace(/\.(?:pdf|epub|md|markdown)$/i, '')
  return cleanTitle(stem.replace(/_+/g, ' '))
}

const MD_FENCE = /^ {0,3}(`{3,}|~{3,})/
const MD_H1 = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/
const MD_FRONTMATTER_TITLE = /^title\s*:\s*(.*)$/i

function unquote(v: string): string {
  const s = v.trim()
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1).trim()
  }
  return s
}

function plainHeading(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\\([\\`*{}[\]()#+\-.!_>])/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim()
}

/**
 * 从 Markdown 正文取显示名：frontmatter `title:` → 首个 ATX H1 → 空串。
 *
 * 跳过围栏里的井号（代码里的 `#` 不是标题）；单文件资产没有 OPF 那种元数据，
 * 这两处是作者能写下的唯一标题位，其余交文件名兜底。
 */
export function markdownTitleFromText(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let start = 0
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]?.trim() === '---' || lines[i]?.trim() === '...') {
        for (let j = 1; j < i; j++) {
          const m = MD_FRONTMATTER_TITLE.exec(lines[j] ?? '')
          const value = m ? cleanTitle(unquote(m[1] ?? '')) : ''
          if (value !== '') return value
        }
        start = i + 1
        break
      }
    }
  }
  let fence: { ch: string; len: number } | null = null
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const f = MD_FENCE.exec(line)
    if (f) {
      const mark = f[1] ?? ''
      if (!fence) fence = { ch: mark[0] ?? '`', len: mark.length }
      else if (mark[0] === fence.ch && mark.length >= fence.len && line.trim() === mark) fence = null
      continue
    }
    if (fence) continue
    const h = MD_H1.exec(line)
    if (h) {
      const title = cleanTitle(plainHeading(h[1] ?? ''))
      if (title !== '') return title
    }
  }
  return ''
}

export function markdownTitleFromBytes(bytes: Uint8Array): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return markdownTitleFromText(text)
  } catch {
    return ''
  }
}

/**
 * **从 EPUB 字节里读 `dc:title`**（容器 → OPF → 标题）。
 *
 * 只解压两个小条目；ZIP 读取与解压住在 `core/infra/zip.ts`，不拉阅读引擎。
 * 任何一步失败都返回空串：插入时标题是增强，不是阻塞条件。
 */
export async function epubTitleFromBytes(bytes: Uint8Array): Promise<string> {
  try {
    const entries = zipEntries(bytes)
    const container = await entryBytes(entries.get('META-INF/container.xml'))
    const containerText = new TextDecoder().decode(container)
    const opfPath = /full-path\s*=\s*"([^"]+)"/i.exec(containerText)?.[1]
    if (!opfPath) return ''
    const opfEntry = entries.get(opfPath) ?? entries.get(decodeURIComponent(opfPath))
    if (!opfEntry) return ''
    const opf = new TextDecoder().decode(await entryBytes(opfEntry))
    const titles = [...opf.matchAll(/<dc:title\b([^>]*)>([\s\S]*?)<\/dc:title>/gi)]
    const main = titles.find((m) => /title-type\s*=\s*"main"/i.test(m[1] ?? ''))
    const raw = (main ?? titles[0])?.[2] ?? ''
    return cleanTitle(xmlText(raw))
  } catch {
    return ''
  }
}

/**
 * **从一份书字节取书名**：EPUB 读 OPF，PDF 交给文件名兜底（返回空串）。
 *
 * 调用方负责在空串时用 `titleFromFileName(file.name)`。
 */
export async function bookTitleOfBlob(blob: Blob, mime: string): Promise<string> {
  const kind = bookKindOf(mime)
  if (kind !== 'epub' && kind !== 'markdown') return ''
  if (blob.size > MAX_TITLE_SCAN_BYTES) return ''
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return kind === 'markdown' ? markdownTitleFromBytes(bytes) : await epubTitleFromBytes(bytes)
  } catch {
    return ''
  }
}
