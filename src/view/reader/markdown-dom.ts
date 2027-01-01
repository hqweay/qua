/**
 * **Markdown 阅读 DOM 渲染器**：mdast → 只读 DOM，同时记录两套映射：
 * · 渲染文本偏移（选区文字切片用）；
 * · 源文分段映射（locator 锚在源文上，`source-map.ts` 负责换算）。
 *
 * 只做逐节点渲染；引擎事件、摘录高亮、进度和代码高亮各自在模块里，不再把
 * 特例继续堆进 ReaderEngine。
 */
import type { DecodedBlock, DecodedInline, DecodedSource } from '../../core/markdown/decode.ts'
import {
  shiftSegments,
  sliceSegments,
  sourceBoundsOfSegments,
  type SourceSegment,
} from '../../core/markdown/source-map.ts'
import { taskMarkerOf } from '../../core/markdown/task-marker.ts'
import type { CiteLocator } from '../../core/relations/cite.ts'
import { singleLineOf } from '../../core/model/runs.ts'
import { renderMathInto } from '../math.ts'
import type { TocNode } from './engine.ts'
import { markdownCodeMeta, type MarkdownCodeBlock } from './markdown-code.ts'
import { HTML_COMMENT, renderImage, renderLink, renderTaskBox } from './markdown-specials.ts'

export interface MarkdownTextSpan {
  node: Text
  /** 在渲染 docText 里的偏移 */
  start: number
  end: number
  /** 相对该 Text 节点的 渲染 → 源文 分段映射（已是全源文坐标） */
  segments: readonly SourceSegment[]
}

export interface MarkdownDom {
  article: HTMLElement
  blockEls: HTMLElement[]
  spans: MarkdownTextSpan[]
  spanByNode: Map<Text, MarkdownTextSpan>
  docText: string
  toc: TocNode[]
  codeBlocks: MarkdownCodeBlock[]
}

export function renderMarkdownDom(decoded: DecodedSource, baseOffset: number): MarkdownDom {
  return new MarkdownDomBuilder(decoded, baseOffset).build()
}

class MarkdownDomBuilder {
  private readonly decoded: DecodedSource
  private readonly baseOffset: number
  private readonly blockEls: HTMLElement[] = []
  private readonly spans: MarkdownTextSpan[] = []
  private readonly spanByNode = new Map<Text, MarkdownTextSpan>()
  private readonly parts: string[] = []
  private textLen = 0
  private readonly toc: TocNode[] = []
  private readonly codeBlocks: MarkdownCodeBlock[] = []

  constructor(decoded: DecodedSource, baseOffset: number) {
    this.decoded = decoded
    this.baseOffset = baseOffset
  }

  build(): MarkdownDom {
    const article = document.createElement('article')
    article.className = 'reader-md'
    this.renderBlocks(this.decoded.root.children, article, true)
    return {
      article,
      blockEls: this.blockEls,
      spans: this.spans,
      spanByNode: this.spanByNode,
      docText: this.parts.join(''),
      toc: this.toc,
      codeBlocks: this.codeBlocks,
    }
  }

  private segmentsOf(node: object): readonly SourceSegment[] | undefined {
    const segments = this.decoded.sourceOf(node)
    if (!segments) return undefined
    return this.baseOffset === 0 ? segments : shiftSegments(segments, this.baseOffset)
  }

  private renderBlocks(nodes: readonly DecodedBlock[], parent: HTMLElement, top = false): void {
    for (const node of nodes) {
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
        const spanFrom = this.spans.length
        this.renderInline(node.children as DecodedInline[], el)
        const title = singleLineOf(el.textContent ?? '')
        const locator = title === '' ? null : this.locatorOf(el, spanFrom)
        if (title !== '' && locator) this.toc.push({ title, depth: node.depth, locator })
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
          const task = typeof item.checked === 'boolean' ? taskItemOf(item.children as DecodedBlock[]) : null
          if (task) {
            li.className = 'md-task-item'
            const p = document.createElement('p')
            p.className = 'md-p'
            p.appendChild(renderTaskBox(task.checked))
            this.renderInline(task.nodes, p, task.skip)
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
        const meta = markdownCodeMeta(node.lang ?? '')
        if (meta.showBadge) pre.dataset.lang = meta.label
        const code = document.createElement('code')
        const textNode = this.appendText(node.value, code, this.segmentsOf(node))
        if (textNode && meta.highlight) {
          this.codeBlocks.push({ lang: meta.lang, text: node.value, node: textNode })
        }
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
        this.appendText(node.value, el, this.segmentsOf(node))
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

  private locatorOf(el: HTMLElement, fromSpan: number): CiteLocator | null {
    let start = Infinity
    let end = -1
    for (let i = fromSpan; i < this.spans.length; i++) {
      const span = this.spans[i]!
      if (!el.contains(span.node)) continue
      const bounds = sourceBoundsOfSegments(span.segments)
      if (!bounds) continue
      if (bounds.start < start) start = bounds.start
      if (bounds.end > end) end = bounds.end
    }
    if (end < 0 || start === Infinity || end <= start) return null
    return { kind: 'md', start, end }
  }

  private renderInline(nodes: readonly DecodedInline[], parent: HTMLElement, skipFirst = 0): void {
    let skip = skipFirst
    for (const node of nodes) {
      switch (node.type) {
        case 'text': {
          let value = node.value
          let segments = this.segmentsOf(node)
          if (skip > 0) {
            const cut = Math.min(skip, value.length)
            if (segments) segments = sliceSegments(segments, cut, value.length)
            value = value.slice(cut)
            skip -= cut
          }
          this.appendText(value, parent, segments)
          break
        }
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
          this.appendText(node.value, el, this.segmentsOf(node))
          parent.appendChild(el)
          break
        }
        case 'link': {
          const el = renderLink(node.url, node.title ?? undefined)
          this.renderInline(node.children as DecodedInline[], el)
          parent.appendChild(el)
          break
        }
        case 'image': {
          parent.appendChild(renderImage(node.url, node.alt ?? '', node.title ?? undefined))
          this.sep(' ')
          break
        }
        case 'html': {
          if (HTML_COMMENT.test(node.value.trim())) break
          const el = document.createElement('code')
          el.className = 'md-html-inline'
          this.appendText(node.value, el, this.segmentsOf(node))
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

  private appendText(value: string, parent: Node, segments?: readonly SourceSegment[]): Text | null {
    if (value === '') return null
    const node = document.createTextNode(value)
    parent.appendChild(node)
    const start = this.textLen
    this.textLen += value.length
    this.parts.push(value)
    const span: MarkdownTextSpan = {
      node,
      start,
      end: this.textLen,
      segments: segments ?? [],
    }
    this.spans.push(span)
    this.spanByNode.set(node, span)
    return node
  }

  private sep(value: string): void {
    if (value === '') return
    this.textLen += value.length
    this.parts.push(value)
  }
}

interface TaskItem {
  checked: boolean
  skip: number
  nodes: DecodedInline[]
  rest: DecodedBlock[]
}

function taskItemOf(children: readonly DecodedBlock[]): TaskItem | null {
  const first = children[0]
  if (!first || first.type !== 'paragraph') return null
  const nodes = first.children as DecodedInline[]
  const head = nodes[0]
  if (!head || head.type !== 'text') return null
  const marker = taskMarkerOf(head.value)
  if (!marker) return null
  return { checked: marker.checked, skip: marker.length, nodes, rest: children.slice(1) }
}

