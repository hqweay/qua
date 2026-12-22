/**
 * **Markdown 阅读引擎**：取字节、解析带源文位置的 mdast、挂 DOM、管选区与出处。
 *
 * 定位 coord 是**源文偏移**（UTF-8 解码后的字符偏移，半开区间，含 frontmatter）：
 * 资产字节内容寻址，源偏移写一次永久有效；渲染规则升级不会让摘录漂到别的字上。
 * DOM 与源文之间由 `markdown-dom.ts` 记录的分段映射换算；渲染文本偏移仍保留一份，
 * 只服务摘录时取用户选中的可见文字（不是 Markdown 源码）。
 *
 * 渲染特例拆在 `markdown-dom.ts`（树 → DOM）、`markdown-specials.ts`（链接/图片/任务框）、
 * `markdown-code.ts`（语言徽章与懒加载语法色）；这里只管生命周期、事件、进度与出处高亮。
 */
import type { CiteLocator } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'
import { decodeMarkdownWithSource } from '../../core/markdown/decode.ts'
import { splitFrontmatter } from '../../core/markdown/frontmatter.ts'
import {
  renderedRangeForSource,
  sourceBoundsOfSegments,
  sourceEndAt,
  sourceStartAt,
} from '../../core/markdown/source-map.ts'
import { singleLineOf } from '../../core/model/runs.ts'
import { CiteSignals, createCitePointer } from './cite-pointer.ts'
import type { CiteHit, ReaderEngine, ReaderEngineOptions, TocNode } from './engine.ts'
import { CITE_HIGHLIGHT, FLASH_HIGHLIGHT, highlightApi } from './highlight.ts'
import { ProgressReporter } from './progress.ts'
import { renderMarkdownDom, type MarkdownTextSpan } from './markdown-dom.ts'
import { createMarkdownCodeHighlighter, type MarkdownCodeHighlighter } from './markdown-code.ts'

interface SourceRange {
  start: number
  end: number
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

export function createMarkdownEngine(opts: ReaderEngineOptions): ReaderEngine {
  return new MarkdownReader(opts)
}

class MarkdownReader implements ReaderEngine {
  private readonly opts: ReaderEngineOptions
  private fontScale: number

  private host: HTMLElement | null = null
  private article: HTMLElement | null = null
  private blockEls: HTMLElement[] = []
  private spans: MarkdownTextSpan[] = []
  private spanByNode = new Map<Text, MarkdownTextSpan>()
  private docText = ''
  private sourceLength = 0
  private toc: TocNode[] = []
  private highlighter: MarkdownCodeHighlighter | null = null

  private progress: ProgressReporter | null = null
  private readonly progressFns = new Set<(p: ReadingProgress) => void>()
  private readonly selectionFns = new Set<() => void>()
  private readonly citeSignals = new CiteSignals()
  private citeRanges: { blockId: string; ranges: Range[] }[] = []
  private readonly citePointer = createCitePointer({
    live: () => !this.destroyed,
    citeAt: (x, y) => this.citeAt(x, y),
    hover: (id) => this.citeSignals.hover(id),
    activate: (id) => this.citeSignals.activate(id),
    skipDown: (e) => e.target instanceof Element && e.target.closest('a') !== null,
  })
  private flashTimer = 0
  private lastJump: { locator: CiteLocator; start: number; end: number } | null = null
  private destroyed = false

  constructor(opts: ReaderEngineOptions) {
    this.opts = opts
    this.fontScale = opts.fontScale ?? 1
  }

  get pages(): number {
    return this.blockEls.length
  }

  async mount(host: HTMLElement): Promise<void> {
    this.host = host
    const res = await fetch(this.opts.url)
    if (!res.ok) throw new Error(`markdown fetch failed: ${String(res.status)}`)
    const buffer = await res.arrayBuffer()
    if (this.destroyed) return
    const source = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    const frontmatter = splitFrontmatter(source)
    const decoded = decodeMarkdownWithSource(frontmatter.body)
    const dom = renderMarkdownDom(decoded, frontmatter.bodyOffset)
    this.article = dom.article
    this.blockEls = dom.blockEls
    this.spans = dom.spans
    this.spanByNode = dom.spanByNode
    this.docText = dom.docText
    this.toc = dom.toc
    this.sourceLength = source.length
    dom.article.style.setProperty('--qua-reader-font-scale', String(this.fontScale))
    host.appendChild(dom.article)

    dom.article.addEventListener('pointermove', this.citePointer.move)
    dom.article.addEventListener('pointerdown', this.citePointer.down)
    dom.article.addEventListener('pointerup', this.citePointer.up)
    dom.article.addEventListener('pointerleave', this.citePointer.leave)
    document.addEventListener('selectionchange', this.onDocSelectionChange)
    host.addEventListener('scroll', this.citePointer.scroll, { passive: true })

    this.progress = new ProgressReporter({
      host,
      count: () => this.blockEls.length,
      markAt: (i) => this.blockEls[i],
      pages: () => Math.max(1, this.blockEls.length),
      emit: (p) => {
        for (const fn of [...this.progressFns]) fn(p)
      },
    })

    this.highlighter = createMarkdownCodeHighlighter()
    this.highlighter.paint(dom.codeBlocks)
    if (this.opts.initial) this.restore(this.opts.initial)
  }

  private renderedPoint(node: Node, offset: number): number | null {
    if (node.nodeType !== Node.TEXT_NODE) return null
    const span = this.spanByNode.get(node as Text)
    if (!span) return null
    return span.start + Math.min(span.node.length, Math.max(0, offset))
  }

  private renderedRangeOf(range: Range): SourceRange | null {
    let start = this.renderedPoint(range.startContainer, range.startOffset)
    let end = this.renderedPoint(range.endContainer, range.endOffset)
    if (start === null) {
      for (const span of this.spans) {
        if (range.intersectsNode(span.node)) {
          start = span.start
          break
        }
      }
    }
    if (end === null) {
      for (let i = this.spans.length - 1; i >= 0; i--) {
        const span = this.spans[i]!
        if (range.intersectsNode(span.node)) {
          end = span.end
          break
        }
      }
    }
    if (start === null || end === null || end <= start) return null
    return { start, end }
  }

  private sourcePoint(node: Node, offset: number, edge: 'start' | 'end'): number | null {
    if (node.nodeType !== Node.TEXT_NODE) return null
    const span = this.spanByNode.get(node as Text)
    if (!span || span.segments.length === 0) return null
    return edge === 'start'
      ? sourceStartAt(span.segments, offset, span.node.length)
      : sourceEndAt(span.segments, offset, span.node.length)
  }

  private sourceRangeOf(range: Range): SourceRange | null {
    let start = this.sourcePoint(range.startContainer, range.startOffset, 'start')
    let end = this.sourcePoint(range.endContainer, range.endOffset, 'end')
    if (start === null) {
      for (const span of this.spans) {
        if (!range.intersectsNode(span.node)) continue
        const bounds = sourceBoundsOfSegments(span.segments)
        if (bounds) {
          start = bounds.start
          break
        }
      }
    }
    if (end === null) {
      for (let i = this.spans.length - 1; i >= 0; i--) {
        const span = this.spans[i]!
        if (!range.intersectsNode(span.node)) continue
        const bounds = sourceBoundsOfSegments(span.segments)
        if (bounds) {
          end = bounds.end
          break
        }
      }
    }
    if (start === null || end === null || end <= start) return null
    return { start, end }
  }

  private resolveLocator(locator: CiteLocator): SourceRange | null {
    if (locator.kind !== 'md') return null
    if (!Number.isInteger(locator.start) || !Number.isInteger(locator.end)) return null
    if (locator.start < 0 || locator.end > this.sourceLength || locator.end <= locator.start) return null
    return { start: locator.start, end: locator.end }
  }

  private rangesOf(cr: SourceRange): Range[] {
    const out: Range[] = []
    for (const span of this.spans) {
      if (span.segments.length === 0) continue
      const rendered = renderedRangeForSource(span.segments, span.node.length, cr.start, cr.end)
      if (!rendered) continue
      const range = document.createRange()
      range.setStart(span.node, rendered.start)
      range.setEnd(span.node, rendered.end)
      out.push(range)
    }
    return out
  }

  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null {
    const article = this.article
    const sel = window.getSelection()
    if (!article || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!article.contains(range.commonAncestorContainer)) return null
    const rendered = this.renderedRangeOf(range)
    const source = this.sourceRangeOf(range)
    if (!rendered || !source) return null
    const text = singleLineOf(this.docText.slice(rendered.start, rendered.end))
    if (text === '') return null
    const rect = range.getBoundingClientRect()
    return { locator: { kind: 'md', start: source.start, end: source.end }, text, rect }
  }

  onSelection(fn: () => void): () => void {
    this.selectionFns.add(fn)
    return () => this.selectionFns.delete(fn)
  }

  private onDocSelectionChange = (): void => {
    for (const fn of [...this.selectionFns]) fn()
  }

  clearSelection(): void {
    window.getSelection()?.removeAllRanges()
  }

  onCiteHover(fn: (blockId: string | null) => void): () => void {
    return this.citeSignals.onHover(fn)
  }

  onCiteActivate(fn: (blockId: string) => void): () => void {
    return this.citeSignals.onActivate(fn)
  }

  private citeAt(x: number, y: number): string | null {
    if (this.citeRanges.length === 0 || typeof document.caretRangeFromPoint !== 'function') return null
    const caret = document.caretRangeFromPoint(x, y)
    if (!caret) return null
    let best: string | null = null
    let bestLen = Infinity
    for (const entry of this.citeRanges) {
      for (const range of entry.ranges) {
        if (range.compareBoundaryPoints(Range.START_TO_START, caret) > 0) continue
        if (range.compareBoundaryPoints(Range.END_TO_END, caret) < 0) continue
        const len = range.toString().length
        if (len < bestLen) {
          bestLen = len
          best = entry.blockId
        }
      }
    }
    return best
  }

  paint(cites: readonly CiteHit[]): void {
    if (this.destroyed) return
    this.citeSignals.hover(null)
    this.citeRanges = []
    const all: Range[] = []
    for (const hit of cites) {
      if (hit.locator.kind !== 'md') continue
      const src = this.resolveLocator(hit.locator)
      if (!src) continue
      const ranges = this.rangesOf(src)
      if (ranges.length === 0) continue
      this.citeRanges.push({ blockId: hit.blockId, ranges })
      all.push(...ranges)
    }
    const api = highlightApi(window)
    if (!api) return
    api.registry.delete(CITE_HIGHLIGHT)
    if (all.length > 0) api.registry.set(CITE_HIGHLIGHT, new api.ctor(...all))
  }

  private flashRanges(ranges: readonly Range[]): void {
    window.clearTimeout(this.flashTimer)
    const api = highlightApi(window)
    if (!api) return
    api.registry.delete(FLASH_HIGHLIGHT)
    if (ranges.length > 0) api.registry.set(FLASH_HIGHLIGHT, new api.ctor(...ranges))
    this.flashTimer = window.setTimeout(() => {
      highlightApi(window)?.registry.delete(FLASH_HIGHLIGHT)
    }, 1400)
  }

  goTo(locator: CiteLocator, flash = false): void {
    const host = this.host
    if (!host || this.destroyed) return
    const src = this.resolveLocator(locator)
    if (!src) return
    const ranges = this.rangesOf(src)
    if (ranges.length === 0) return
    this.lastJump = { locator, start: src.start, end: src.end }
    this.progress?.suspend()
    const range = ranges[0]!
    const target = range.getClientRects()[0] ?? range.getBoundingClientRect()
    const hr = host.getBoundingClientRect()
    host.scrollTop += target.top - hr.top - host.clientHeight * 0.3
    if (flash) this.flashRanges(ranges)
  }

  positionOf(locator: CiteLocator): ReadingProgress | null {
    if (locator.kind !== 'md' || this.blockEls.length === 0) return null
    const src = this.lastJump?.locator === locator
      ? { start: this.lastJump.start, end: this.lastJump.end }
      : this.resolveLocator(locator)
    if (!src) return null
    const ranges = this.rangesOf(src)
    const first = ranges[0]
    if (!first) return null
    const rect = first.getBoundingClientRect()
    let idx = this.blockEls.findIndex((el) => el.contains(first.startContainer))
    if (idx < 0) {
      idx = this.blockEls.findIndex((el) => {
        const r = el.getBoundingClientRect()
        return rect.top >= r.top - 1 && rect.top < r.bottom + 1
      })
    }
    if (idx < 0) idx = 0
    const block = this.blockEls[idx]!
    const br = block.getBoundingClientRect()
    const frac = br.height > 0 ? clamp01((rect.top - br.top) / br.height) : 0
    return { page: idx + 1, frac, pages: this.blockEls.length }
  }

  restore(progress: ReadingProgress): void {
    const host = this.host
    if (!host || this.blockEls.length === 0) return
    const idx = Math.max(0, Math.min(this.blockEls.length - 1, Math.floor(progress.page) - 1))
    const block = this.blockEls[idx]!
    this.progress?.suspend()
    const hr = host.getBoundingClientRect()
    const br = block.getBoundingClientRect()
    const offset = br.top - hr.top + host.scrollTop
    host.scrollTop = Math.max(0, offset + clamp01(progress.frac) * br.height - 4)
  }

  setFontScale(scale: number): void {
    if (!Number.isFinite(scale) || scale <= 0) return
    this.fontScale = scale
    this.article?.style.setProperty('--qua-reader-font-scale', String(scale))
  }

  outline(): Promise<TocNode[]> {
    return Promise.resolve([...this.toc])
  }

  onProgress(fn: (p: ReadingProgress) => void): () => void {
    this.progressFns.add(fn)
    return () => this.progressFns.delete(fn)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.citeSignals.hover(null)
    window.clearTimeout(this.flashTimer)
    this.flashTimer = 0
    this.citePointer.reset()
    const api = highlightApi(window)
    api?.registry.delete(CITE_HIGHLIGHT)
    api?.registry.delete(FLASH_HIGHLIGHT)
    this.highlighter?.destroy()
    this.highlighter = null
    document.removeEventListener('selectionchange', this.onDocSelectionChange)
    this.host?.removeEventListener('scroll', this.citePointer.scroll)
    this.article?.removeEventListener('pointermove', this.citePointer.move)
    this.article?.removeEventListener('pointerdown', this.citePointer.down)
    this.article?.removeEventListener('pointerup', this.citePointer.up)
    this.article?.removeEventListener('pointerleave', this.citePointer.leave)
    this.progress?.destroy()
    this.progress = null
    this.article?.remove()
    this.article = null
    this.host = null
    this.blockEls = []
    this.spans = []
    this.spanByNode.clear()
    this.docText = ''
    this.sourceLength = 0
    this.toc = []
    this.citeRanges = []
    this.lastJump = null
    this.selectionFns.clear()
    this.citeSignals.reset()
    this.progressFns.clear()
  }
}
