/**
 * **EPUB 适配器**：foliate 只做解析与 CFI，排版交给同源 iframe。
 *
 * 三条纪律各自有理由，写在这里——都只为了把 CFI 与字节生命周期钉住：
 *   ① 书文档写进 `about:blank`＋`sandbox="allow-same-origin"`（无 scripts），
 *      CSP meta 插 `<head>` 首位，**只改 src/href 属性**——增删节点会让 CFI 移位；
 *   ② 资源自己按 `img[src]`／`link[href]` 等改成 blob URL，HTML 留在内存里，
 *      不用 foliate 的 `section.load()`（那要父 CSP 再放行 `connect-src blob:`）；
 *   ③ 选区在 iframe 里：`selectionchange`／键盘／矩形都要按帧取，父窗那条选区是空的。
 *
 * 解压走原生 `DecompressionStream('deflate-raw')`＋ZIP 中央目录；不引第二个 zip 库。
 */
import { EPUB } from 'foliate-js/epub.js'
import * as CFI from 'foliate-js/epubcfi.js'
import type { CiteLocator } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import type { CiteHit, ReaderEngine, ReaderEngineOptions, TocNode } from './engine.ts'

/** zip 中央目录里的一条；`data` 是原始字节的视图，解压按需做（大书不一次摊开） */
export interface ZipEntry {
  method: number
  size: number
  data: Uint8Array
}

const EPUB_CSP =
  "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob:"
const CITE_HIGHLIGHT = 'qua-reader-cite'
const FLASH_HIGHLIGHT = 'qua-reader-flash'

const MIME: Readonly<Record<string, string>> = {
  xhtml: 'application/xhtml+xml',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  ncx: 'application/x-dtbncx+xml',
  css: 'text/css',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  otf: 'font/otf',
  ttf: 'font/ttf',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

function mimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  return MIME[ext] ?? 'application/octet-stream'
}

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}

function u32(b: Uint8Array, o: number): number {
  return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0)
}

/**
 * 读 ZIP 中央目录：EOCD 在尾部，条目里的 local header 给出数据起点。
 * 大小取中央目录那份（local header 在 data descriptor 情形下可能是 0）。
 */
export function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const decoder = new TextDecoder()
  const floor = Math.max(0, bytes.length - 65557)
  let eocd = -1
  for (let i = bytes.length - 22; i >= floor; i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('EPUB is not a ZIP archive')

  const count = u16(bytes, eocd + 10)
  let off = u32(bytes, eocd + 16)
  const out = new Map<string, ZipEntry>()
  for (let i = 0; i < count; i++) {
    if (u32(bytes, off) !== 0x02014b50) throw new Error('bad ZIP central directory')
    const method = u16(bytes, off + 10)
    const packed = u32(bytes, off + 20)
    const size = u32(bytes, off + 24)
    const nameLen = u16(bytes, off + 28)
    const extraLen = u16(bytes, off + 30)
    const commentLen = u16(bytes, off + 32)
    const local = u32(bytes, off + 42)
    const name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen))
    if (u32(bytes, local) !== 0x04034b50) throw new Error('bad ZIP local header')
    const localName = u16(bytes, local + 26)
    const localExtra = u16(bytes, local + 28)
    const start = local + 30 + localName + localExtra
    out.set(name, { method, size, data: bytes.subarray(start, start + packed) })
    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

export async function entryBytes(entry: ZipEntry | undefined): Promise<Uint8Array> {
  if (!entry) throw new Error('missing EPUB resource')
  if (entry.method === 0) return entry.data
  if (entry.method !== 8) throw new Error(`unsupported ZIP method ${entry.method}`)
  const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** 只动属性，不动节点：CFI 的路径靠 DOM 结构，head 里插 meta 才算安全 */
function injectCsp(doc: Document): void {
  if (!doc.head) return
  const meta = doc.createElementNS('http://www.w3.org/1999/xhtml', 'meta')
  meta.setAttribute('http-equiv', 'Content-Security-Policy')
  meta.setAttribute('content', EPUB_CSP)
  doc.head.insertBefore(meta, doc.head.firstChild)
}

const XHTML_NS = 'http://www.w3.org/1999/xhtml'

/** 从父文档的 token 取**已解析**的颜色：iframe 文档不继承父文档的自定义属性 */
function selectionColor(): string {
  const probe = document.createElement('span')
  probe.style.position = 'fixed'
  probe.style.left = '-9999px'
  probe.style.width = '0'
  probe.style.height = '0'
  probe.style.background = 'var(--ui-reader-sel)'
  document.body.appendChild(probe)
  const color = getComputedStyle(probe).backgroundColor
  probe.remove()
  return color
}

function selectionRule(color: string): string {
  return `::selection { background: ${color}; color: inherit; }`
}

/** 只加一条 head 里的 style：body 结构不变，CFI 仍指向同一段字 */
function injectSelectionStyle(doc: Document, color: string): void {
  if (!doc.head || color === '') return
  const style = doc.createElementNS(XHTML_NS, 'style')
  style.setAttribute('data-qua-selection', '1')
  style.textContent = selectionRule(color)
  doc.head.appendChild(style)
}

function rewriteResources(
  doc: Document,
  sectionId: string,
  entries: Map<string, ZipEntry>,
  urls: Set<string>,
): void {
  const base = new URL(sectionId, 'https://epub.invalid/')
  const blobFor = (href: string | null): string => {
    if (!href) return href ?? ''
    const path = decodeURIComponent(new URL(href, base).pathname.replace(/^\//, ''))
    const entry = entries.get(path)
    if (!entry) return href
    const url = createBlobUrl(new Blob([entry.data], { type: mimeOf(path) }))
    urls.add(url)
    return url
  }
  for (const el of doc.querySelectorAll('img[src]')) el.setAttribute('src', blobFor(el.getAttribute('src')))
  for (const el of doc.querySelectorAll('link[rel="stylesheet"][href]')) {
    el.setAttribute('href', blobFor(el.getAttribute('href')))
  }
  for (const el of doc.querySelectorAll('object[data]')) el.setAttribute('data', blobFor(el.getAttribute('data')))
  for (const el of doc.querySelectorAll('video[poster]')) el.setAttribute('poster', blobFor(el.getAttribute('poster')))
}

interface HighlightApi {
  registry: { set(name: string, value: object): void; delete(name: string): void }
  ctor: new (...ranges: Range[]) => object
}

/** CSS Custom Highlight 在 Electron 里有，web 降级成「没有高亮」但不影响读与摘录 */
function highlightApi(): HighlightApi | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightApi['registry'] } }).CSS
  const ctor = (globalThis as { Highlight?: HighlightApi['ctor'] }).Highlight
  return css?.highlights && ctor ? { registry: css.highlights, ctor } : null
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

type FoliateBook = InstanceType<typeof EPUB>

export function createEpubEngine(opts: ReaderEngineOptions): ReaderEngine {
  return new EpubReader(opts)
}

class EpubReader implements ReaderEngine {
  private readonly url: string
  private readonly initial: ReadingProgress | undefined
  private host: HTMLElement | null = null
  private container: HTMLDivElement | null = null
  private frames: HTMLIFrameElement[] = []
  private book: FoliateBook | null = null
  private blobs = new Set<string>()
  private selectionFns = new Set<() => void>()
  private progressFns = new Set<(p: ReadingProgress) => void>()
  private resizeObs: ResizeObserver | null = null
  private destroyed = false
  private suspended = 0
  private suspendTimer = 0
  private scrollRaf = 0
  private flashTimer = 0
  private pageCount = 0
  private themeObs: MutationObserver | null = null
  private selColor = ''

  constructor(opts: ReaderEngineOptions) {
    this.url = opts.url
    this.initial = opts.initial
  }

  get pages(): number {
    return this.pageCount
  }

  async mount(host: HTMLElement): Promise<void> {
    this.host = host
    const res = await fetch(this.url)
    if (!res.ok) throw new Error(`EPUB fetch status ${res.status}`)
    const entries = zipEntries(new Uint8Array(await res.arrayBuffer()))
    const decoder = new TextDecoder()
    const book = await new EPUB({
      loadText: async (uri) => {
        const entry = entries.get(uri)
        // foliate 用空串表示「可选文件不在」；抛错会让整本书打不开
        if (!entry) return ''
        return decoder.decode(await entryBytes(entry))
      },
      loadBlob: async (uri) => new Blob([await entryBytes(entries.get(uri))], { type: mimeOf(uri) }),
      getSize: (uri) => entries.get(uri)?.size ?? 0,
      sha1: async (uri) => new Uint8Array(await crypto.subtle.digest('SHA-1', await entryBytes(entries.get(uri)))),
    }).init()
    if (this.destroyed) return
    this.book = book
    this.pageCount = book.sections.length
    this.selColor = selectionColor()

    const container = document.createElement('div')
    container.className = 'reader-epub'
    host.appendChild(container)
    this.container = container
    for (const [i, section] of book.sections.entries()) {
      await this.renderSection(section, i, container, entries)
      if (this.destroyed) return
    }

    this.themeObs = new MutationObserver(() => this.refreshSelectionStyle())
    this.themeObs.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] })
    this.resizeObs = new ResizeObserver(this.refitAll)
    this.resizeObs.observe(container)
    window.addEventListener('resize', this.refitAll)
    host.addEventListener('scroll', this.onScroll, { passive: true })
    if (this.initial) this.restore(this.initial)
  }

  private refreshSelectionStyle(): void {
    this.selColor = selectionColor()
    for (const frame of this.frames) {
      const style = frame.contentDocument?.head?.querySelector('style[data-qua-selection="1"]')
      if (style) style.textContent = selectionRule(this.selColor)
    }
  }

  private async renderSection(
    section: FoliateBook['sections'][number],
    index: number,
    container: HTMLDivElement,
    entries: Map<string, ZipEntry>,
  ): Promise<void> {
    const doc = await section.createDocument()
    rewriteResources(doc, section.id, entries, this.blobs)
    injectCsp(doc)
    injectSelectionStyle(doc, this.selColor)
    const html = new XMLSerializer().serializeToString(doc)

    const frame = document.createElement('iframe')
    frame.className = 'reader-epub-frame'
    frame.setAttribute('sandbox', 'allow-same-origin')
    frame.setAttribute('scrolling', 'no')
    frame.title = `EPUB ${index + 1}`
    container.appendChild(frame)
    const idoc = frame.contentDocument
    if (!idoc) throw new Error('EPUB iframe document unavailable')
    idoc.open()
    idoc.write(html)
    idoc.close()
    idoc.addEventListener('selectionchange', this.onFrameSelectionChange)
    idoc.addEventListener('keydown', this.forwardKey)
    this.frames.push(frame)
    for (let i = 0; i < 100 && !idoc.body; i++) {
      // tsconfig 的 lib 停在 ES2022；withResolvers 还进不来，这里用等价的 rAF 闸门
      await new Promise<void>((done) => requestAnimationFrame(() => done()))
    }
    this.fitFrame(frame)
    frame.addEventListener('load', () => this.fitFrame(frame))
  }

  private fitFrame(frame: HTMLIFrameElement): void {
    const doc = frame.contentDocument
    if (!doc) return
    const height = Math.max(120, doc.documentElement.scrollHeight || doc.body?.scrollHeight || 0)
    frame.style.height = `${height}px`
  }

  private refitAll = (): void => {
    for (const frame of this.frames) this.fitFrame(frame)
  }

  /** iframe 里的真按键不冒泡到父窗：重发一份给应用键位表（Esc／⌘Z 都走那条） */
  private forwardKey = (e: KeyboardEvent): void => {
    document.dispatchEvent(
      new KeyboardEvent(e.type, {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        repeat: e.repeat,
        isComposing: e.isComposing,
        bubbles: true,
      }),
    )
  }

  private onFrameSelectionChange = (): void => {
    for (const fn of this.selectionFns) fn()
  }

  restore(progress: ReadingProgress): void {
    const host = this.host
    const frame = this.frames[Math.max(0, Math.min(this.frames.length - 1, progress.page - 1))]
    if (!host || !frame) return
    this.suspendScroll(320)
    const hr = host.getBoundingClientRect()
    const fr = frame.getBoundingClientRect()
    host.scrollTop += fr.top - hr.top + clamp01(progress.frac) * fr.height
  }

  goTo(locator: CiteLocator, flash = false): void {
    if (locator.kind !== 'epub') return
    const resolved = this.book?.resolveCFI(locator.cfi)
    const host = this.host
    const frame = resolved && resolved.index >= 0 ? this.frames[resolved.index] : undefined
    if (!host || !frame || !resolved) return
    this.suspendScroll(320)
    const hr = host.getBoundingClientRect()
    const fr = frame.getBoundingClientRect()
    let y = fr.top - hr.top
    const idoc = frame.contentDocument
    if (idoc) {
      try {
        const rect = resolved.anchor(idoc).getBoundingClientRect()
        if (rect.height > 0) y += rect.top
      } catch {
        // 锚失效就落到节首，不装作定位成功
      }
    }
    host.scrollTop += y - host.clientHeight * 0.3
    if (flash) this.flash(locator.cfi)
  }

  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null {
    for (const [index, frame] of this.frames.entries()) {
      const win = frame.contentWindow
      const idoc = frame.contentDocument
      const sel = win?.getSelection()
      if (!win || !idoc || !sel || sel.rangeCount === 0 || sel.isCollapsed) continue
      const range = sel.getRangeAt(0)
      if (!idoc.contains(range.commonAncestorContainer)) continue
      const text = range.toString().replace(/\s+/g, ' ').trim()
      if (text === '') continue
      const base = this.book?.sections[index]?.cfi
      const cfi = base ? CFI.joinIndir(base, CFI.fromRange(range)) : CFI.fromRange(range)
      const r = range.getBoundingClientRect()
      const fr = frame.getBoundingClientRect()
      return {
        locator: { kind: 'epub', cfi },
        text,
        rect: new DOMRect(fr.left + r.left, fr.top + r.top, r.width, r.height),
      }
    }
    return null
  }

  onSelection(fn: () => void): () => void {
    this.selectionFns.add(fn)
    return () => this.selectionFns.delete(fn)
  }

  clearSelection(): void {
    for (const frame of this.frames) frame.contentWindow?.getSelection()?.removeAllRanges()
  }

  paint(cites: readonly CiteHit[]): void {
    const api = highlightApi()
    if (!api) return
    api.registry.delete(CITE_HIGHLIGHT)
    const ranges: Range[] = []
    for (const hit of cites) {
      if (hit.locator.kind === 'epub') ranges.push(...this.rangesFor(hit.locator.cfi))
    }
    if (ranges.length > 0) api.registry.set(CITE_HIGHLIGHT, new api.ctor(...ranges))
  }

  private rangesFor(cfi: string): Range[] {
    const resolved = this.book?.resolveCFI(cfi)
    const idoc = resolved && resolved.index >= 0 ? this.frames[resolved.index]?.contentDocument : undefined
    if (!resolved || !idoc) return []
    try {
      return [resolved.anchor(idoc)]
    } catch {
      return []
    }
  }

  private flash(cfi: string): void {
    const api = highlightApi()
    if (!api) return
    const ranges = this.rangesFor(cfi)
    if (ranges.length === 0) return
    api.registry.set(FLASH_HIGHLIGHT, new api.ctor(...ranges))
    window.clearTimeout(this.flashTimer)
    this.flashTimer = window.setTimeout(() => api.registry.delete(FLASH_HIGHLIGHT), 1400)
  }

  async outline(): Promise<TocNode[]> {
    const book = this.book
    if (!book?.toc) return []
    const out: TocNode[] = []
    const walk = (items: NonNullable<FoliateBook['toc']>, depth: number): void => {
      for (const item of items) {
        const title = item.label ?? ''
        if (title !== '') {
          const hit = item.href ? book.resolveHref(item.href) : null
          const cfi = hit && hit.index >= 0 ? (book.sections[hit.index]?.cfi ?? '') : ''
          out.push({ title, depth, ...(cfi !== '' ? { locator: { kind: 'epub', cfi } as CiteLocator } : {}) })
        }
        if (item.subitems && item.subitems.length > 0) walk(item.subitems, depth + 1)
      }
    }
    walk(book.toc, 0)
    return out
  }

  onProgress(fn: (p: ReadingProgress) => void): () => void {
    this.progressFns.add(fn)
    return () => this.progressFns.delete(fn)
  }

  private onScroll = (): void => {
    if (this.suspended > 0 || this.scrollRaf !== 0) return
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0
      this.emitProgress()
    })
  }

  private emitProgress(): void {
    const host = this.host
    if (!host || this.frames.length === 0) return
    const top = host.getBoundingClientRect().top + 4
    let idx = this.frames.length - 1
    for (let i = 0; i < this.frames.length; i++) {
      if (this.frames[i].getBoundingClientRect().bottom > top) {
        idx = i
        break
      }
    }
    const r = this.frames[idx].getBoundingClientRect()
    const frac = r.height > 0 ? clamp01((top - r.top) / r.height) : 0
    for (const fn of this.progressFns) fn({ page: idx + 1, frac, pages: this.pageCount })
  }

  private suspendScroll(ms: number): void {
    this.suspended++
    window.clearTimeout(this.suspendTimer)
    this.suspendTimer = window.setTimeout(() => {
      this.suspended = 0
    }, ms)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.resizeObs?.disconnect()
    this.resizeObs = null
    this.themeObs?.disconnect()
    this.themeObs = null
    window.removeEventListener('resize', this.refitAll)
    if (this.scrollRaf !== 0) cancelAnimationFrame(this.scrollRaf)
    window.clearTimeout(this.suspendTimer)
    window.clearTimeout(this.flashTimer)
    const api = highlightApi()
    api?.registry.delete(CITE_HIGHLIGHT)
    api?.registry.delete(FLASH_HIGHLIGHT)
    for (const frame of this.frames) {
      frame.contentDocument?.removeEventListener('selectionchange', this.onFrameSelectionChange)
      frame.contentDocument?.removeEventListener('keydown', this.forwardKey)
      frame.remove()
    }
    this.frames = []
    if (this.host) this.host.removeEventListener('scroll', this.onScroll)
    this.container?.remove()
    this.container = null
    this.host = null
    for (const url of this.blobs) revokeBlobUrl(url)
    this.blobs.clear()
    this.selectionFns.clear()
    this.progressFns.clear()
    this.book = null
  }
}
