/**
 * **Markdown 阅读引擎**：mdast → 只读 DOM，摘录锚在渲染文本偏移上。
 *
 * 为什么不是把 Markdown 拆成块：阅读是书的一部分（与 PDF／EPUB 同一面），正文不进
 * 块森林／FTS／导出；只有摘录落成块。渲染只认 `core/markdown` 这一份解析器，
 * 不另引第二套 Markdown 实现。
 *
 * 定位坐标是**渲染文本的字符偏移**（`{kind:'md', start, end}`）：资产字节内容寻址、
 * 不原地换 hash，同一份渲染器下偏移写一次永久有效。渲染规则若改变（会改变文本长度），
 * 需要按版本迁移——这里的契约是「同一版渲染器下绝不漂」。
 *
 * 文本映射由渲染过程自己记录（`appendText`），选区从 DOM 边界映射回文本偏移；
 * 不是拿 `range.toString()` 猜，也不把 Markdown 源码当阅读文本。
 */
import type { CiteLocator } from '../../core/relations/cite.ts'
import type { ReadingProgress } from '../../core/storage/prefs.ts'
import { decodeMarkdown, type DecodedBlock, type DecodedInline } from '../../core/markdown/decode.ts'
import { splitFrontmatter } from '../../core/markdown/frontmatter.ts'
import { canonicalLang, codeLangLabel, type CodeLang } from '../../core/infra/code-lang.ts'
import { singleLineOf } from '../../core/model/runs.ts'
import { checkExternalUrl } from '../../core/relations/link.ts'
import { t } from '../../core/infra/msg.ts'
import { renderMathInto } from '../math.ts'
import { codeSpans, shouldHighlight, type CodeParser, type CodeSpan } from '../editor/code-highlight.ts'
import { createIcon } from '../icons.ts'
import type { CiteHit, ReaderEngine, ReaderEngineOptions, TocNode } from './engine.ts'
import { CITE_HIGHLIGHT, FLASH_HIGHLIGHT, highlightApi } from './highlight.ts'
import { ProgressReporter } from './progress.ts'

interface TextSpan {
  node: Text
  start: number
  end: number
}

interface CanonicalRange {
  start: number
  end: number
}

interface CodeBlock {
  lang: CodeLang
  text: string
  node: Text
}

const CODE_HIGHLIGHT_FOR: Readonly<Record<string, string>> = {
  'tok-kw': 'md-code-kw',
  'tok-str': 'md-code-str',
  'tok-com': 'md-code-com',
  'tok-num': 'md-code-num',
  'tok-fn': 'md-code-fn',
  'tok-type': 'md-code-type',
}
const CODE_HIGHLIGHT_NAMES = Object.values(CODE_HIGHLIGHT_FOR)
const HTML_COMMENT = /^<!--[\s\S]*-->$/
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i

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
  private spans: TextSpan[] = []
  private spanByNode = new Map<Text, TextSpan>()
  private parts: string[] = []
  private textLen = 0
  private docText = ''
  private toc: TocNode[] = []
  private codeBlocks: CodeBlock[] = []
  private codeHighlightGen = 0
  private codeHighlightRanges = new Map<string, Range[]>()

  private progress: ProgressReporter | null = null
  private readonly progressFns = new Set<(p: ReadingProgress) => void>()
  private readonly selectionFns = new Set<() => void>()
  private readonly citeHoverFns = new Set<(blockId: string | null) => void>()
  private readonly citeActivateFns = new Set<(blockId: string) => void>()
  private citeRanges: { blockId: string; ranges: Range[] }[] = []
  private citeHoverId: string | null = null
  private citeDown: { x: number; y: number; id: string } | null = null
  private citeMoveAt: { x: number; y: number } | null = null
  private citeMoveRaf = 0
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
    const root = decodeMarkdown(splitFrontmatter(source).body)

    const article = document.createElement('article')
    article.className = 'reader-md'
    this.article = article
    this.spans = []
    this.spanByNode.clear()
    this.parts = []
    this.textLen = 0
    this.blockEls = []
    this.toc = []
    this.codeBlocks = []
    this.codeHighlightGen++
    this.clearCodeHighlights()
    article.style.setProperty('--qua-reader-font-scale', String(this.fontScale))
    this.renderBlocks(root.children, article, true)
    this.docText = this.parts.join('')
    host.appendChild(article)

    article.addEventListener('pointermove', this.onCitePointerMove)
    article.addEventListener('pointerdown', this.onCitePointerDown)
    article.addEventListener('pointerup', this.onCitePointerUp)
    article.addEventListener('pointerleave', this.onCitePointerLeave)
    document.addEventListener('selectionchange', this.onDocSelectionChange)
    host.addEventListener('scroll', this.onCiteScroll, { passive: true })

    this.progress = new ProgressReporter({
      host,
      count: () => this.blockEls.length,
      markAt: (i) => this.blockEls[i],
      pages: () => Math.max(1, this.blockEls.length),
      emit: (p) => {
        for (const fn of [...this.progressFns]) fn(p)
      },
    })

    this.refreshCodeHighlights()
    if (this.opts.initial) this.restore(this.opts.initial)
  }

  private renderBlocks(nodes: readonly DecodedBlock[], parent: HTMLElement, top = false): void {
    for (const node of nodes) {
      // HTML 注释不是内容：CommonMark 不显示它，阅读面也不该把它当字面 HTML 画出来
      if (node.type === 'html' && HTML_COMMENT.test(node.value.trim())) continue
      const el = this.renderBlock(node, parent)
      if (top) this.blockEls.push(el)
      this.sep('\n')
    }
  }

  private renderBlock(node: DecodedBlock, parent: HTMLElement): HTMLElement {
    switch (node.type) {
      case 'paragraph': {
        const el = document.createElement('p')
        el.className = 'md-p'
        this.renderInline(node.children as DecodedInline[], el)
        parent.appendChild(el)
        return el
      }
      case 'heading': {
        const el = document.createElement(`h${String(node.depth)}`)
        const start = this.textLen
        this.renderInline(node.children as DecodedInline[], el)
        const end = this.textLen
        const title = singleLineOf(el.textContent ?? '')
        if (title !== '' && end > start) {
          this.toc.push({ title, depth: node.depth, locator: { kind: 'md', start, end } })
        }
        parent.appendChild(el)
        return el
      }
      case 'blockquote': {
        const el = document.createElement('blockquote')
        el.className = 'md-quote'
        this.renderBlocks(node.children as DecodedBlock[], el)
        parent.appendChild(el)
        return el
      }
      case 'list': {
        const el = document.createElement(node.ordered ? 'ol' : 'ul')
        el.className = 'md-list'
        if (node.ordered && typeof node.start === 'number' && node.start !== 1) {
          el.setAttribute('start', String(node.start))
        }
        for (const item of node.children) {
          const li = document.createElement('li')
          const task = this.taskItemOf(item.children as DecodedBlock[])
          if (task) {
            li.className = 'md-task-item'
            const p = document.createElement('p')
            p.className = 'md-p'
            const box = document.createElement('span')
            box.className = 'md-task-box'
            box.dataset.checked = task.checked ? '1' : '0'
            box.setAttribute('aria-hidden', 'true')
            p.appendChild(box)
            this.renderInline(task.inline, p)
            li.appendChild(p)
            this.sep('\n')
            if (task.rest.length > 0) this.renderBlocks(task.rest, li)
          } else {
            this.renderBlocks(item.children as DecodedBlock[], li)
          }
          el.appendChild(li)
        }
        parent.appendChild(el)
        return el
      }
      case 'code': {
        const pre = document.createElement('pre')
        pre.className = 'md-code'
        const rawLang = (node.lang ?? '').trim()
        const lang = canonicalLang(rawLang)
        const label = rawLang === '' ? '' : codeLangLabel(rawLang)
        // 未知语言也把名字贴上（用户看得出写的是什么）；plain 不贴
        if (label !== '' && rawLang.toLowerCase() !== 'plain') pre.dataset.lang = label
        const code = document.createElement('code')
        const textNode = this.appendText(node.value, code)
        if (textNode && lang !== 'plain') this.codeBlocks.push({ lang, text: node.value, node: textNode })
        pre.appendChild(code)
        parent.appendChild(pre)
        return pre
      }
      case 'thematicBreak': {
        const el = document.createElement('hr')
        el.className = 'md-hr'
        parent.appendChild(el)
        return el
      }
      case 'html': {
        const el = document.createElement('pre')
        el.className = 'md-html'
        this.appendText(node.value, el)
        parent.appendChild(el)
        return el
      }
      case 'table': {
        const wrap = document.createElement('div')
        wrap.className = 'md-table-wrap'
        const table = document.createElement('table')
        const rows = node.children
        if (rows.length > 0) {
          const thead = document.createElement('thead')
          const tr = document.createElement('tr')
          for (const cell of rows[0]!.children) {
            const th = document.createElement('th')
            this.renderInline(cell.children as DecodedInline[], th)
            this.sep('\n')
            tr.appendChild(th)
          }
          thead.appendChild(tr)
          table.appendChild(thead)
          if (rows.length > 1) {
            const tbody = document.createElement('tbody')
            for (const row of rows.slice(1)) {
              const tr2 = document.createElement('tr')
              for (const cell of row.children) {
                const td = document.createElement('td')
                this.renderInline(cell.children as DecodedInline[], td)
                this.sep('\n')
                tr2.appendChild(td)
              }
              tbody.appendChild(tr2)
            }
            table.appendChild(tbody)
          }
        }
        wrap.appendChild(table)
        parent.appendChild(wrap)
        return wrap
      }
      case 'mathBlock': {
        const el = document.createElement('div')
        el.className = 'md-math md-math-block'
        renderMathInto(el, node.value, { display: true })
        el.setAttribute('aria-label', node.value)
        parent.appendChild(el)
        return el
      }
    }
  }

  /**
   * GFM 任务项（`- [ ] 做这件事`／`- [x] 做完了`）：只认第一段开头的纯文本记号。
   * 记号不进入渲染文本（换成只读方框），所以摘录到的是「做这件事」，不是 `[ ]`。
   */
  private taskItemOf(
    children: readonly DecodedBlock[],
  ): { checked: boolean; inline: DecodedInline[]; rest: DecodedBlock[] } | null {
    const first = children[0]
    if (!first || first.type !== 'paragraph') return null
    const nodes = first.children as DecodedInline[]
    const firstNode = nodes[0]
    if (!firstNode || firstNode.type !== 'text') return null
    const m = /^\[([ xX])\](?:[ \t]+|$)/.exec(firstNode.value)
    if (!m) return null
    const remaining = firstNode.value.slice(m[0].length)
    const inline: DecodedInline[] = []
    if (remaining !== '') inline.push({ type: 'text', value: remaining })
    inline.push(...nodes.slice(1))
    return { checked: m[1] !== ' ', inline, rest: children.slice(1) }
  }

  private renderInline(nodes: readonly DecodedInline[], parent: HTMLElement): void {
    for (const node of nodes) {
      switch (node.type) {
        case 'text':
          this.appendText(node.value, parent)
          break
        case 'emphasis': {
          const el = document.createElement('em')
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'strong': {
          const el = document.createElement('strong')
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'delete': {
          const el = document.createElement('del')
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'mark': {
          const el = document.createElement('mark')
          el.className = 'md-mark'
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'inlineCode': {
          const el = document.createElement('code')
          el.className = 'md-inline-code'
          this.appendText(node.value, el)
          parent.appendChild(el)
          break
        }
        case 'link': {
          const el = this.linkElement(node.url, node.title ?? undefined)
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'image': {
          parent.appendChild(this.imageElement(node.url, node.alt ?? '', node.title ?? undefined))
          this.sep(' ')
          break
        }
        case 'html': {
          if (HTML_COMMENT.test(node.value.trim())) break
          const el = document.createElement('code')
          el.className = 'md-html-inline'
          this.appendText(node.value, el)
          parent.appendChild(el)
          break
        }
        case 'break': {
          parent.appendChild(document.createElement('br'))
          this.sep('\n')
          break
        }
        case 'math': {
          const el = document.createElement('span')
          el.className = 'md-math md-math-inline'
          renderMathInto(el, node.value, { display: false })
          el.setAttribute('aria-label', node.value)
          parent.appendChild(el)
          this.sep(' ')
          break
        }
      }
    }
  }

  private linkElement(url: string, title?: string): HTMLElement {
    const chk = checkExternalUrl(url)
    if (chk.ok) {
      const a = document.createElement('a')
      a.className = 'md-link'
      a.href = chk.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      if (title !== undefined && title !== '') a.title = title
      return a
    }
    const span = document.createElement('span')
    span.className = 'md-link md-link-inert'
    if (url.trim() !== '') span.title = url
    return span
  }

  private imageElement(url: string, alt: string, title?: string): HTMLElement {
    const clean = url.trim()
    // 内联 base64 图是文档自身的一部分：离线可读、不发请求；只放行栅格图，不接 SVG
    if (DATA_IMAGE.test(clean)) {
      const img = document.createElement('img')
      img.className = 'md-img'
      img.alt = alt.trim()
      img.loading = 'lazy'
      img.draggable = false
      if (title !== undefined && title !== '') img.title = title
      img.src = clean
      img.addEventListener(
        'error',
        () => {
          img.replaceWith(this.imagePlaceholder(url, alt, title))
        },
        { once: true },
      )
      return img
    }
    return this.imagePlaceholder(url, alt, title)
  }

  private imagePlaceholder(url: string, alt: string, title?: string): HTMLElement {
    const el = document.createElement('span')
    el.className = 'md-image'
    el.setAttribute('role', 'img')
    const label = alt.trim()
    if (label !== '') el.setAttribute('aria-label', label)
    if (title !== undefined && title !== '') el.title = title
    else if (url.trim() !== '') el.title = url
    const icon = createIcon('image-off', 'sm')
    icon.setAttribute('aria-hidden', 'true')
    el.appendChild(icon)
    const chk = checkExternalUrl(url)
    if (chk.ok) {
      const note = document.createElement('span')
      note.className = 'md-image-missing'
      note.textContent = label || t('ui.reader.imageMissing')
      el.appendChild(note)
      const a = document.createElement('a')
      a.className = 'md-link md-image-url'
      a.href = chk.url
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = url
      el.appendChild(a)
    } else {
      const note = document.createElement('span')
      note.textContent = `${label !== '' ? `${label} · ` : ''}${t('ui.reader.imageMissing')}`
      el.appendChild(note)
    }
    return el
  }

  private appendText(value: string, parent: Node): Text | null {
    if (value === '') return null
    const node = document.createTextNode(value)
    parent.appendChild(node)
    const start = this.textLen
    this.textLen += value.length
    this.parts.push(value)
    const span: TextSpan = { node, start, end: this.textLen }
    this.spans.push(span)
    this.spanByNode.set(node, span)
    return node
  }

  private sep(value: string): void {
    if (value === '') return
    this.textLen += value.length
    this.parts.push(value)
  }

  private clearCodeHighlights(): void {
    this.codeHighlightRanges.clear()
    const api = highlightApi(window)
    if (!api) return
    for (const name of CODE_HIGHLIGHT_NAMES) api.registry.delete(name)
  }

  /**
   * 代码语法色用同一份 `codeSpans`，但**不改代码的文本节点**：把 token 区间注册成
   * 独立命名的 CSS Highlight（只着 color）。这样选区映射/摘录偏移仍然指着同一颗
   * Text 节点——为着色拆 span 会把它们全部打散，选中代码时偏移就对不上了。
   * 语言 parser 按需加载（写态与读态共用 `loadCodeParser`），到位后补色。
   */
  private refreshCodeHighlights(): void {
    if (this.destroyed) return
    const gen = ++this.codeHighlightGen
    this.clearCodeHighlights()
    if (this.codeBlocks.length === 0 || !highlightApi(window)) return
    const blocks = this.codeBlocks.filter((b) => shouldHighlight(b.text))
    if (blocks.length === 0) return
    void import('../editor/code-island.ts')
      .then(({ loadCodeParser }) => {
        for (const block of blocks) {
          void loadCodeParser(block.lang)
            .then((parser) => {
              if (!parser || this.destroyed || gen !== this.codeHighlightGen) return
              this.applyCodeHighlight(block.node, block.text, parser, gen)
            })
            .catch(() => {})
        }
      })
      .catch(() => {})
  }

  private applyCodeHighlight(node: Text, text: string, parser: CodeParser, gen: number): void {
    const api = highlightApi(window)
    if (!api || gen !== this.codeHighlightGen) return
    let spans: CodeSpan[]
    try {
      spans = codeSpans(text, parser)
    } catch {
      return
    }
    let touched = false
    for (const span of spans) {
      const name = CODE_HIGHLIGHT_FOR[span.cls]
      if (!name || span.to <= span.from || span.from < 0 || span.to > node.length) continue
      let ranges = this.codeHighlightRanges.get(name)
      if (!ranges) {
        ranges = []
        this.codeHighlightRanges.set(name, ranges)
      }
      const range = document.createRange()
      range.setStart(node, span.from)
      range.setEnd(node, span.to)
      ranges.push(range)
      touched = true
    }
    if (!touched) return
    for (const [name, ranges] of this.codeHighlightRanges) {
      api.registry.set(name, new api.ctor(...ranges))
    }
  }

  private pointOffset(node: Node, offset: number): number | null {
    if (node.nodeType !== Node.TEXT_NODE) return null
    const span = this.spanByNode.get(node as Text)
    if (!span) return null
    return span.start + Math.min(span.node.length, Math.max(0, offset))
  }

  private canonicalOfRange(range: Range): CanonicalRange | null {
    let start = this.pointOffset(range.startContainer, range.startOffset)
    let end = this.pointOffset(range.endContainer, range.endOffset)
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

  private resolveLocator(locator: CiteLocator): CanonicalRange | null {
    if (locator.kind !== 'md') return null
    const len = this.docText.length
    if (locator.start < 0 || locator.end > len || locator.end <= locator.start) return null
    if (!Number.isInteger(locator.start) || !Number.isInteger(locator.end)) return null
    return { start: locator.start, end: locator.end }
  }

  private rangesOf(cr: CanonicalRange): Range[] {
    const out: Range[] = []
    for (const span of this.spans) {
      if (span.end <= cr.start) continue
      if (span.start >= cr.end) break
      const a = Math.max(cr.start, span.start) - span.start
      const b = Math.min(cr.end, span.end) - span.start
      if (b <= a) continue
      const r = document.createRange()
      r.setStart(span.node, a)
      r.setEnd(span.node, b)
      out.push(r)
    }
    return out
  }

  selection(): { locator: CiteLocator; text: string; rect: DOMRect } | null {
    const article = this.article
    const sel = window.getSelection()
    if (!article || !sel || sel.rangeCount === 0 || sel.isCollapsed) return null
    const range = sel.getRangeAt(0)
    if (!article.contains(range.commonAncestorContainer)) return null
    const cr = this.canonicalOfRange(range)
    if (!cr) return null
    const text = singleLineOf(this.docText.slice(cr.start, cr.end))
    if (text === '') return null
    const rect = range.getBoundingClientRect()
    return { locator: { kind: 'md', start: cr.start, end: cr.end }, text, rect }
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
    this.citeHoverFns.add(fn)
    return () => this.citeHoverFns.delete(fn)
  }

  onCiteActivate(fn: (blockId: string) => void): () => void {
    this.citeActivateFns.add(fn)
    return () => this.citeActivateFns.delete(fn)
  }

  private setCiteHover(id: string | null): void {
    if (id === this.citeHoverId) return
    this.citeHoverId = id
    for (const fn of [...this.citeHoverFns]) fn(id)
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

  private onCitePointerMove = (e: PointerEvent): void => {
    if (this.destroyed || e.buttons !== 0) {
      this.setCiteHover(null)
      return
    }
    this.citeMoveAt = { x: e.clientX, y: e.clientY }
    if (this.citeMoveRaf !== 0) return
    this.citeMoveRaf = requestAnimationFrame(() => {
      this.citeMoveRaf = 0
      const at = this.citeMoveAt
      this.citeMoveAt = null
      if (at && !this.destroyed) this.setCiteHover(this.citeAt(at.x, at.y))
    })
  }

  private onCitePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.destroyed) return
    const target = e.target
    if (target instanceof Element && target.closest('a')) {
      this.citeDown = null
      return
    }
    this.citeDown = { x: e.clientX, y: e.clientY, id: this.citeAt(e.clientX, e.clientY) ?? '' }
  }

  private onCitePointerUp = (e: PointerEvent): void => {
    const down = this.citeDown
    this.citeDown = null
    if (!down || down.id === '' || e.button !== 0 || this.destroyed) return
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    if (this.citeAt(e.clientX, e.clientY) !== down.id) return
    for (const fn of [...this.citeActivateFns]) fn(down.id)
  }

  private onCitePointerLeave = (): void => {
    this.setCiteHover(null)
  }

  private onCiteScroll = (): void => {
    this.setCiteHover(null)
  }

  paint(cites: readonly CiteHit[]): void {
    if (this.destroyed) return
    this.setCiteHover(null)
    this.citeRanges = []
    const all: Range[] = []
    for (const hit of cites) {
      if (hit.locator.kind !== 'md') continue
      const cr = this.resolveLocator(hit.locator)
      if (!cr) continue
      const ranges = this.rangesOf(cr)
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
    const cr = this.resolveLocator(locator)
    if (!cr) return
    const ranges = this.rangesOf(cr)
    if (ranges.length === 0) return
    this.lastJump = { locator, start: cr.start, end: cr.end }
    this.progress?.suspend()
    const range = ranges[0]!
    const target = range.getClientRects()[0] ?? range.getBoundingClientRect()
    const hr = host.getBoundingClientRect()
    host.scrollTop += target.top - hr.top - host.clientHeight * 0.3
    if (flash) this.flashRanges(ranges)
  }

  positionOf(locator: CiteLocator): ReadingProgress | null {
    if (locator.kind !== 'md' || this.blockEls.length === 0) return null
    const cr = this.lastJump?.locator === locator
      ? { start: this.lastJump.start, end: this.lastJump.end }
      : this.resolveLocator(locator)
    if (!cr) return null
    const ranges = this.rangesOf(cr)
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
    this.setCiteHover(null)
    window.clearTimeout(this.flashTimer)
    this.flashTimer = 0
    if (this.citeMoveRaf !== 0) cancelAnimationFrame(this.citeMoveRaf)
    this.citeMoveRaf = 0
    this.citeMoveAt = null
    this.citeDown = null
    const api = highlightApi(window)
    api?.registry.delete(CITE_HIGHLIGHT)
    api?.registry.delete(FLASH_HIGHLIGHT)
    this.codeHighlightGen++
    this.clearCodeHighlights()
    this.codeBlocks = []
    document.removeEventListener('selectionchange', this.onDocSelectionChange)
    this.host?.removeEventListener('scroll', this.onCiteScroll)
    this.article?.removeEventListener('pointermove', this.onCitePointerMove)
    this.article?.removeEventListener('pointerdown', this.onCitePointerDown)
    this.article?.removeEventListener('pointerup', this.onCitePointerUp)
    this.article?.removeEventListener('pointerleave', this.onCitePointerLeave)
    this.progress?.destroy()
    this.progress = null
    this.article?.remove()
    this.article = null
    this.host = null
    this.blockEls = []
    this.spans = []
    this.spanByNode.clear()
    this.parts = []
    this.docText = ''
    this.toc = []
    this.citeRanges = []
    this.citeHoverId = null
    this.lastJump = null
    this.selectionFns.clear()
    this.citeHoverFns.clear()
    this.citeActivateFns.clear()
    this.progressFns.clear()
  }
}
