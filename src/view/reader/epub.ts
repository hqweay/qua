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

import { ProgressReporter } from './progress.ts'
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

interface ReaderColors {
  sel: string
  cite: string
  flash: string
}

/** 从父文档的 token 取**已解析**的颜色：iframe 文档不继承父文档的自定义属性 */
function tokenColor(name: string): string {
  const probe = document.createElement('span')
  probe.style.position = 'fixed'
  probe.style.left = '-9999px'
  probe.style.width = '0'
  probe.style.height = '0'
  probe.style.background = `var(${name})`
  document.body.appendChild(probe)
  const color = getComputedStyle(probe).backgroundColor
  probe.remove()
  return color
}

function readerColors(): ReaderColors {
  return {
    sel: tokenColor('--ui-reader-sel'),
    cite: tokenColor('--ui-anno-bg'),
    flash: tokenColor('--ui-hit-bg'),
  }
}

function readerStyle(c: ReaderColors): string {
  return [
    // 根字号只缩放相对单位：书里用绝对 px 定的字号不会跟着变（流式排版的常见写法是 em）
    `html { font-size: calc(100% * var(--qua-reader-font-scale, 1)); }`,
    `::selection { background: ${c.sel}; color: inherit; }`,
    `::highlight(${CITE_HIGHLIGHT}) { background: ${c.cite}; }`,
    `::highlight(${FLASH_HIGHLIGHT}) { background: ${c.flash}; }`,
  ].join('\n')
}

/** 字号写在文档根的变量上：注入的样式表读它，换字号不必重写整份样式。 */
function applyFontScale(doc: Document, scale: number): void {
  doc.documentElement?.style.setProperty('--qua-reader-font-scale', String(scale))
}

/** 只加一条 head 里的 style：body 结构不变，CFI 仍指向同一段字 */
function injectReaderStyle(doc: Document, colors: ReaderColors): void {
  if (!doc.head) return
  const style = doc.createElementNS(XHTML_NS, 'style')
  style.setAttribute('data-qua-reader-style', '1')
  style.textContent = readerStyle(colors)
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

/** CSS Custom Highlight 属于 Range 所在的文档：EPUB 必须问 iframe 的 window 要 */
function highlightApi(win: Window): HighlightApi | null {
  const host = win as unknown as { CSS?: { highlights?: HighlightApi['registry'] }; Highlight?: HighlightApi['ctor'] }
  return host.CSS?.highlights && host.Highlight
    ? { registry: host.CSS.highlights, ctor: host.Highlight }
    : null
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
  /** 每节一个占位槽；只有视口附近的槽才装 iframe，高度按实测缓存，卸载后不塌 */
  private slots: HTMLDivElement[] = []
  private frames: (HTMLIFrameElement | null)[] = []
  private heights: number[] = []
  private mounting = new Set<number>()
  private sectionObs: IntersectionObserver | null = null
  private entries: Map<string, ZipEntry> | null = null
  private cites: readonly CiteHit[] = []
  private book: FoliateBook | null = null
  private blobs = new Set<string>()
  private selectionFns = new Set<() => void>()
  private citeHoverFns = new Set<(blockId: string | null) => void>()
  private citeActivateFns = new Set<(blockId: string) => void>()
  /** 节 idx → 本节的高亮 Range（命中反查用；paint 时按节重建） */
  private citeHitRanges = new Map<number, { blockId: string; range: Range }[]>()
  private citeHoverId: string | null = null
  /** 当前悬停命中的节：iframe 内指针形归引擎自己写（父窗 CSS 进不去） */
  private citeHoverFrame: number | null = null
  private citeDown: { index: number; x: number; y: number; id: string | null } | null = null
  private citeMoveRaf = 0
  private citeMoveAt: { index: number; x: number; y: number } | null = null
  private progressFns = new Set<(p: ReadingProgress) => void>()
  private resizeObs: ResizeObserver | null = null
  private destroyed = false
  private progress: ProgressReporter | null = null
  private flashTimer = 0
  private pageCount = 0
  private themeObs: MutationObserver | null = null
  private colors: ReaderColors = { sel: '', cite: '', flash: '' }
  private highlightWindows = new Set<Window>()
  /** 根字号倍率；只影响相对单位（书内绝对 px 不跟随） */
  private fontScale = 1

  constructor(opts: ReaderEngineOptions) {
    this.url = opts.url
    this.initial = opts.initial
    const scale = opts.fontScale
    this.fontScale = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
  }

  get pages(): number {
    return this.pageCount
  }

  async mount(host: HTMLElement): Promise<void> {
    this.host = host
    host.addEventListener('scroll', this.onCiteScroll, { passive: true })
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
    this.colors = readerColors()

    const container = document.createElement('div')
    container.className = 'reader-epub'
    host.appendChild(container)
    this.container = container
    this.entries = entries
    for (let i = 0; i < book.sections.length; i++) {
      const slot = document.createElement('div')
      slot.className = 'reader-epub-slot'
      slot.dataset.section = String(i)
      // 占位高度由 CSS 的 --slot-h 默认值给，TS 只写数值，避开组件里的长度字面量
      container.appendChild(slot)
      this.slots.push(slot)
      this.frames.push(null)
      this.heights.push(240)
    }
    this.sectionObs = new IntersectionObserver(
      (changes) => {
        for (const e of changes) {
          const i = Number((e.target as HTMLElement).dataset.section)
          if (!Number.isInteger(i) || i < 0) continue
          if (e.isIntersecting) void this.mountSection(i)
          else this.unmountSection(i)
        }
      },
      { root: host, rootMargin: '100% 0%' },
    )
    for (const slot of this.slots) this.sectionObs.observe(slot)
    this.themeObs = new MutationObserver(() => this.refreshReaderStyle())
    this.themeObs.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] })
    this.resizeObs = new ResizeObserver(this.refitAll)
    this.resizeObs.observe(container)
    window.addEventListener('resize', this.refitAll)
    this.progress = new ProgressReporter({
      host,
      count: () => this.slots.length,
      markAt: (i) => this.slots[i],
      pages: () => this.pageCount,
      emit: (p) => { for (const fn of this.progressFns) fn(p) },
    })
    await this.mountSection(0)
    if (this.destroyed) return
    if (this.initial) this.restore(this.initial)
  }

  private refreshReaderStyle(): void {
    this.colors = readerColors()
    for (let i = 0; i < this.frames.length; i++) {
      const style = this.frames[i]?.contentDocument?.head?.querySelector('style[data-qua-reader-style="1"]')
      if (style) style.textContent = readerStyle(this.colors)
    }
  }

  /**
   * 改根字号并就地重排。
   *
   * 不重挂 section：重挂会丢选区、丢滚动锚，还会多攒一批 blob URL。已挂的 frame
   * 改根变量后实测高度；未挂的节拿比例估算，等滚到再校正——不为了字号把所有
   * 章节强制挂一遍（那是打开一本 1000 节的书最贵的一步）。
   */
  setFontScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) return
    if (Math.abs(scale - this.fontScale) < 1e-6) return
    const prev = this.fontScale
    this.fontScale = scale
    const ratio = scale / prev
    const host = this.host
    const before = host?.scrollTop ?? 0
    for (let i = 0; i < this.heights.length; i++) {
      this.heights[i] = Math.max(120, this.heights[i] * ratio)
      this.slots[i]?.style.setProperty('--slot-h', String(this.heights[i]))
    }
    for (let i = 0; i < this.frames.length; i++) {
      const frame = this.frames[i]
      if (!frame) continue
      const doc = frame.contentDocument
      if (doc) applyFontScale(doc, scale)
      this.fitFrame(i)
    }
    if (host) {
      // 程序化改布局不是「用户滚到这里」：安静期内恢复位置，不写进度
      this.progress?.suspend()
      host.scrollTop = before * ratio
    }
  }

  private async mountSection(index: number): Promise<void> {
    if (this.frames[index] || this.mounting.has(index) || this.destroyed) return
    const section = this.book?.sections[index]
    const entries = this.entries
    const slot = this.slots[index]
    if (!section || !entries || !slot) return
    this.mounting.add(index)
    try {
      const doc = await section.createDocument()
      rewriteResources(doc, section.id, entries, this.blobs)
      injectCsp(doc)
      injectReaderStyle(doc, this.colors)
      applyFontScale(doc, this.fontScale)
      const html = new XMLSerializer().serializeToString(doc)

      const frame = document.createElement('iframe')
      frame.className = 'reader-epub-frame'
      frame.setAttribute('sandbox', 'allow-same-origin')
      frame.setAttribute('scrolling', 'no')
      frame.title = `EPUB ${index + 1}`
      slot.replaceChildren(frame)
      const idoc = frame.contentDocument
      if (!idoc) throw new Error('EPUB iframe document unavailable')
      idoc.open()
      idoc.write(html)
      idoc.close()
      idoc.addEventListener('selectionchange', this.onFrameSelectionChange)
      idoc.addEventListener('keydown', this.forwardKey)
      idoc.addEventListener('pointermove', this.onFrameCiteMove)
      idoc.addEventListener('pointerdown', this.onFrameCiteDown)
      idoc.addEventListener('pointerup', this.onFrameCiteUp)
      idoc.addEventListener('pointerleave', this.onFrameCiteLeave)
      this.frames[index] = frame
      for (let i = 0; i < 100 && !idoc.body; i++) {
        // tsconfig 的 lib 停在 ES2022；withResolvers 还进不来，这里用等价的 rAF 闸门
        await new Promise<void>((done) => requestAnimationFrame(() => done()))
      }
      if (this.destroyed) return
      this.fitFrame(index)
      frame.addEventListener('load', () => this.fitFrame(index))
      this.applyCitesTo(index)
    } finally {
      this.mounting.delete(index)
    }
  }

  private unmountSection(index: number): void {
    const frame = this.frames[index]
    if (!frame) return
    const sel = frame.contentWindow?.getSelection()
    if (sel && !sel.isCollapsed) return // 划选中的节不能被收走
    frame.contentDocument?.removeEventListener('selectionchange', this.onFrameSelectionChange)
    frame.contentDocument?.removeEventListener('keydown', this.forwardKey)
    frame.contentDocument?.removeEventListener('pointermove', this.onFrameCiteMove)
    frame.contentDocument?.removeEventListener('pointerdown', this.onFrameCiteDown)
    frame.contentDocument?.removeEventListener('pointerup', this.onFrameCiteUp)
    frame.contentDocument?.removeEventListener('pointerleave', this.onFrameCiteLeave)
    this.citeHitRanges.delete(index)
    if (this.citeHoverFrame === index) this.setCiteHover(null)
    frame.remove()
    this.frames[index] = null
    if (this.heights[index] > 0) this.slots[index].style.setProperty('--slot-h', String(this.heights[index]))
  }

  private fitFrame(index: number): void {
    const frame = this.frames[index]
    const slot = this.slots[index]
    if (!frame || !slot) return
    const doc = frame.contentDocument
    if (!doc) return
    const height = Math.max(120, doc.documentElement.scrollHeight || doc.body?.scrollHeight || 0)
    this.heights[index] = height
    slot.style.setProperty('--slot-h', String(height))
  }

  private refitAll = (): void => {
    for (let i = 0; i < this.frames.length; i++) if (this.frames[i]) this.fitFrame(i)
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
    const index = Math.max(0, Math.min(this.slots.length - 1, progress.page - 1))
    if (!host || !this.slots[index]) return
    void this.mountSection(index).then(() => {
      if (this.destroyed) return
      this.progress?.suspend()
      const hr = host.getBoundingClientRect()
      const sr = this.slots[index].getBoundingClientRect()
      host.scrollTop += sr.top - hr.top + clamp01(progress.frac) * sr.height
    })
  }

  goTo(locator: CiteLocator, flash = false): void {
    if (locator.kind !== 'epub') return
    const resolved = this.book?.resolveCFI(locator.cfi)
    const host = this.host
    const index = resolved && resolved.index >= 0 ? resolved.index : -1
    if (!host || !resolved || index < 0 || !this.slots[index]) return
    void this.mountSection(index).then(() => {
      if (this.destroyed) return
      this.progress?.suspend()
      const hr = host.getBoundingClientRect()
      const sr = this.slots[index].getBoundingClientRect()
      let y = sr.top - hr.top
      const idoc = this.frames[index]?.contentDocument
      if (idoc) {
        try {
          const rect = resolved.anchor(idoc).getBoundingClientRect()
          if (rect.height > 0) y += rect.top
        } catch {
          // 锚失效就落到节首，不装作定位成功
        }
      }
      host.scrollTop += y - host.clientHeight * 0.3
      if (flash) this.flashOn(index, locator.cfi)
    })
  }

  /**
   * 纯读数：CFI 落在第几节。节内没有可靠比例（CFI 锚点的像素位置要等这一节挂上
   * 才有），所以 `frac` 给 0——标签至少落在正确的节，不假装知道节内多深。
   */
  positionOf(locator: CiteLocator): ReadingProgress | null {
    if (locator.kind !== 'epub') return null
    const resolved = this.book?.resolveCFI(locator.cfi)
    if (!resolved || resolved.index < 0) return null
    return { page: resolved.index + 1, frac: 0, pages: this.pageCount }
  }

  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null {
    for (const [index, frame] of this.frames.entries()) {
      if (!frame) continue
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
    for (const frame of this.frames) frame?.contentWindow?.getSelection()?.removeAllRanges()
  }

  onCiteHover(fn: (blockId: string | null) => void): () => void {
    this.citeHoverFns.add(fn)
    return () => this.citeHoverFns.delete(fn)
  }

  onCiteActivate(fn: (blockId: string) => void): () => void {
    this.citeActivateFns.add(fn)
    return () => this.citeActivateFns.delete(fn)
  }

  /**
   * 指针形归引擎：高亮是 iframe 里的 CSS Highlight，父窗 CSS 改不了那一帧的光标，
   * 所以命中哪一节就给哪一节的根元素写内联 cursor；离开恢复空（回落到章节样式）。
   */
  private setCiteHover(id: string | null, frameIndex?: number): void {
    const nextFrame = id === null ? null : (frameIndex ?? this.citeHoverFrame)
    const changed = this.citeHoverId !== id || this.citeHoverFrame !== nextFrame
    if (this.citeHoverFrame !== null && this.citeHoverFrame !== nextFrame) {
      this.setFrameCursor(this.citeHoverFrame, '')
    }
    if (nextFrame !== null && (changed || id !== null)) this.setFrameCursor(nextFrame, id === null ? '' : 'pointer')
    if (!changed && id === this.citeHoverId) return
    this.citeHoverId = id
    this.citeHoverFrame = nextFrame
    for (const fn of [...this.citeHoverFns]) fn(id)
  }

  private setFrameCursor(index: number, cursor: string): void {
    const el = this.frames[index]?.contentDocument?.documentElement
    if (el) el.style.cursor = cursor
  }

  private frameIndexOf(e: PointerEvent): number {
    const doc = e.currentTarget as Document | null
    return this.frames.findIndex((f) => f?.contentDocument === doc)
  }

  /**
   * 点命中的摘录：`caretRangeFromPoint` 给该点文本位置，逐条高亮 Range 作包含判定；
   * 重叠取文本最短者（最内层）。与 PDF 同一条判据，只是几何换成 Range。
   */
  private citeAt(index: number, x: number, y: number): string | null {
    if (this.destroyed || index < 0) return null
    const doc = this.frames[index]?.contentDocument
    const list = this.citeHitRanges.get(index)
    if (!doc || !list?.length || typeof doc.caretRangeFromPoint !== 'function') return null
    const caret = doc.caretRangeFromPoint(x, y)
    if (!caret) return null
    let best: string | null = null
    let bestLen = Infinity
    for (const { blockId, range } of list) {
      if (range.compareBoundaryPoints(Range.START_TO_START, caret) > 0) continue
      if (range.compareBoundaryPoints(Range.END_TO_END, caret) < 0) continue
      const len = range.toString().length
      if (len < bestLen) {
        bestLen = len
        best = blockId
      }
    }
    return best
  }

  private onFrameCiteMove = (e: PointerEvent): void => {
    if (e.buttons !== 0) {
      this.setCiteHover(null)
      return
    }
    const index = this.frameIndexOf(e)
    if (index < 0) return
    this.citeMoveAt = { index, x: e.clientX, y: e.clientY }
    if (this.citeMoveRaf !== 0) return
    this.citeMoveRaf = requestAnimationFrame(() => {
      this.citeMoveRaf = 0
      const at = this.citeMoveAt
      this.citeMoveAt = null
      if (at && !this.destroyed) this.setCiteHover(this.citeAt(at.index, at.x, at.y), at.index)
    })
  }

  private onFrameCiteDown = (e: PointerEvent): void => {
    if (e.button !== 0) return
    const index = this.frameIndexOf(e)
    if (index < 0) return
    this.citeDown = { index, x: e.clientX, y: e.clientY, id: this.citeAt(index, e.clientX, e.clientY) }
  }

  private onFrameCiteUp = (e: PointerEvent): void => {
    const down = this.citeDown
    this.citeDown = null
    if (!down?.id || e.button !== 0 || this.destroyed) return
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
    const sel = this.frames[down.index]?.contentWindow?.getSelection()
    if (sel && !sel.isCollapsed) return
    if (this.citeAt(down.index, e.clientX, e.clientY) !== down.id) return
    for (const fn of [...this.citeActivateFns]) fn(down.id)
  }

  private onFrameCiteLeave = (): void => {
    this.setCiteHover(null)
  }

  /** 父窗滚动即失效：节在指针下移位，旧命中已不指它下面那条（与 PDF 同一条） */
  private onCiteScroll = (): void => {
    this.setCiteHover(null)
  }

  paint(cites: readonly CiteHit[]): void {
    this.setCiteHover(null)
    this.cites = cites
    this.clearHighlights()
    for (let i = 0; i < this.frames.length; i++) if (this.frames[i]) this.applyCitesTo(i)
  }

  /** 一节挂上来的那一刻补画它的摘录；未挂载的节不该因为重画而被强制挂上 */
  private applyCitesTo(index: number): void {
    const frame = this.frames[index]
    const win = frame?.contentWindow
    const idoc = frame?.contentDocument
    const api = win ? highlightApi(win) : null
    if (!win || !idoc || !api) return
    api.registry.delete(CITE_HIGHLIGHT)
    const ranges: Range[] = []
    const hitRanges: { blockId: string; range: Range }[] = []
    for (const hit of this.cites) {
      if (hit.locator.kind !== 'epub') continue
      const resolved = this.book?.resolveCFI(hit.locator.cfi)
      if (!resolved || resolved.index !== index) continue
      try {
        const range = resolved.anchor(idoc)
        ranges.push(range)
        hitRanges.push({ blockId: hit.blockId, range })
      } catch {
        // 锚失效不伪造位置
      }
    }
    if (hitRanges.length > 0) this.citeHitRanges.set(index, hitRanges)
    else this.citeHitRanges.delete(index)
    if (ranges.length > 0) {
      api.registry.set(CITE_HIGHLIGHT, new api.ctor(...ranges))
      this.highlightWindows.add(win)
    }
  }

  private flashOn(index: number, cfi: string): void {
    const frame = this.frames[index]
    const win = frame?.contentWindow
    const idoc = frame?.contentDocument
    const api = win ? highlightApi(win) : null
    const resolved = this.book?.resolveCFI(cfi)
    if (!win || !idoc || !api || !resolved) return
    try {
      api.registry.set(FLASH_HIGHLIGHT, new api.ctor(resolved.anchor(idoc)))
    } catch {
      return
    }
    this.highlightWindows.add(win)
    window.clearTimeout(this.flashTimer)
    this.flashTimer = window.setTimeout(() => {
      highlightApi(win)?.registry.delete(FLASH_HIGHLIGHT)
    }, 1400)
  }

  private clearHighlights(): void {
    for (const win of this.highlightWindows) {
      const api = highlightApi(win)
      api?.registry.delete(CITE_HIGHLIGHT)
      api?.registry.delete(FLASH_HIGHLIGHT)
    }
    this.highlightWindows.clear()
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
          const index = hit && hit.index >= 0 ? hit.index : -1
          const cfi = index >= 0 ? (book.sections[index]?.cfi ?? '') : ''
          out.push({
            title,
            depth,
            ...(cfi !== '' ? { locator: { kind: 'epub', cfi } as CiteLocator, page: index + 1 } : {}),
          })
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

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.sectionObs?.disconnect()
    this.sectionObs = null
    this.resizeObs?.disconnect()
    this.resizeObs = null
    this.themeObs?.disconnect()
    this.themeObs = null
    window.removeEventListener('resize', this.refitAll)
    this.progress?.destroy()
    this.progress = null
    window.clearTimeout(this.flashTimer)
    this.clearHighlights()
    for (let i = 0; i < this.frames.length; i++) {
      const frame = this.frames[i]
      if (!frame) continue
      frame.contentDocument?.removeEventListener('selectionchange', this.onFrameSelectionChange)
      frame.contentDocument?.removeEventListener('keydown', this.forwardKey)
      frame.contentDocument?.removeEventListener('pointermove', this.onFrameCiteMove)
      frame.contentDocument?.removeEventListener('pointerdown', this.onFrameCiteDown)
      frame.contentDocument?.removeEventListener('pointerup', this.onFrameCiteUp)
      frame.contentDocument?.removeEventListener('pointerleave', this.onFrameCiteLeave)
      frame.remove()
      this.frames[i] = null
    }
    this.frames = []
    this.slots = []
    this.heights = []
    this.host?.removeEventListener('scroll', this.onCiteScroll)
    this.citeHitRanges.clear()
    this.citeHoverFns.clear()
    this.citeActivateFns.clear()
    this.citeHoverId = null
    this.citeHoverFrame = null
    this.citeDown = null
    this.citeMoveAt = null
    if (this.citeMoveRaf !== 0) cancelAnimationFrame(this.citeMoveRaf)
    this.citeMoveRaf = 0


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
