/**
 * 助手消息的 Markdown 上屏：安全 HTML（`core/ai/markdown.ts`）→ DOM → 三处装点。
 *
 * 渲染器只产出最朴素的标签；代码块的语言条与复制、宽表格的横向滚动、待办的勾选框
 * 都在这里加，所以历史消息、流式回答与用户气泡走的是同一套外观。
 * 装点只搬动/包裹节点，不再拼 HTML——源码里的字一个都不会被当成标记解释。
 */
import {
  markdownStreamTableChange,
  markdownStreamHasBlankSeparator,
  markdownStreamTableOf,
  renderAssistantMarkdown,
  splitMarkdownStreamBlocks,
} from '../../core/ai/markdown.ts'
import { canonicalLang, codeLangLabel } from '../../core/infra/code-lang.ts'
import { t } from '../../core/infra/msg.ts'
import { paintHighlightedCode, shouldHighlight } from '../../view/editor/code-highlight.ts'
import { loadCodeParser } from '../../view/editor/code-island.ts'
import { renderIcon } from '../../view/icons.ts'

const TASK_MARK = /^([\u2610\u2611])\s?/
const COPIED_MS = 1200

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

/** 复制并让按钮自己报结果：勾一下，过一会儿变回来。消息操作条与代码块共用。 */
export function copyWithFeedback(btn: HTMLButtonElement, text: string): void {
  const writing = navigator.clipboard?.writeText(text)
  if (!writing) return
  const paint = (copied: boolean): void => {
    const name = copied ? 'check' : 'copy'
    const label = t(copied ? 'ui.ai.assistant.copied' : 'ui.ai.assistant.copy')
    if (copied) btn.dataset.copied = '1'
    else delete btn.dataset.copied
    renderIcon(btn, `lucide:${name}`, name, 'sm')
    btn.setAttribute('aria-label', label)
    btn.dataset.tip = label
  }
  void writing.then(() => {
    paint(true)
    window.setTimeout(() => {
      if (btn.isConnected) paint(false)
    }, COPIED_MS)
  }).catch(() => {})
}

function decorateCode(pre: HTMLElement, live: boolean): void {
  const code = pre.querySelector('code') ?? pre
  const text = (code.textContent ?? '').replace(/\n$/, '')
  const raw = /language-(\S+)/.exec(code.className)?.[1] ?? ''
  const box = el('div', '', 'md-code')
  const bar = el('div', '', 'md-code-bar')
  const copy = el('button', '', 'batch-icon-btn md-code-copy')
  copy.type = 'button'
  copy.setAttribute('aria-label', t('ui.ai.assistant.copy'))
  copy.dataset.tip = t('ui.ai.assistant.copy')
  renderIcon(copy, 'lucide:copy', 'copy', 'sm')
  copy.addEventListener('click', () => copyWithFeedback(copy, text))
  bar.append(el('span', raw === '' ? '' : codeLangLabel(raw), 'md-code-lang'), copy)
  pre.replaceWith(box)
  box.append(bar, pre)
  // 还在长的那一块每个增量都会重建：等它闭合再上色，否则颜色一直在闪
  if (live || !shouldHighlight(text)) return
  const lang = canonicalLang(raw)
  if (lang === 'plain') return
  void loadCodeParser(lang).then(parser => {
    if (parser) paintHighlightedCode(code as HTMLElement, text, parser)
  }).catch(() => {})
}

function decorateTable(table: HTMLElement): void {
  const box = el('div', '', 'md-table')
  table.replaceWith(box)
  box.append(table)
}

function decorateTask(item: HTMLElement): void {
  const holder = item.firstElementChild?.tagName === 'P' ? item.firstElementChild : item
  const first = holder.firstChild
  if (!first || first.nodeType !== Node.TEXT_NODE) return
  const match = TASK_MARK.exec(first.nodeValue ?? '')
  if (!match) return
  const done = match[1] === '\u2611'
  first.nodeValue = (first.nodeValue ?? '').slice(match[0].length)
  const box = el('span', '', 'md-task-box')
  box.setAttribute('role', 'img')
  box.setAttribute('aria-label', t(done ? 'ui.ai.md.taskDone' : 'ui.ai.md.taskOpen'))
  if (done) renderIcon(box, 'lucide:check', 'check', 'sm')
  item.classList.add('md-task')
  item.dataset.done = done ? '1' : '0'
  holder.insertBefore(box, first)
}

function decorate(root: ParentNode, live: boolean): void {
  for (const pre of Array.from(root.querySelectorAll<HTMLElement>('pre'))) decorateCode(pre, live)
  for (const table of Array.from(root.querySelectorAll<HTMLElement>('table'))) decorateTable(table)
  for (const item of Array.from(root.querySelectorAll<HTMLElement>('li'))) decorateTask(item)
}

function fragmentOf(text: string, live: boolean): DocumentFragment {
  const template = document.createElement('template')
  template.innerHTML = renderAssistantMarkdown(text)
  decorate(template.content, live)
  return template.content
}

const renderedSource = new WeakMap<HTMLElement, string>()

export function renderMarkdownInto(box: HTMLElement, text: string): void {
  if (renderedSource.get(box) === text) return
  renderedSource.set(box, text)
  box.replaceChildren(fragmentOf(text, false))
}

export function renderAssistantMarkdownElement(text: string, cls = 'batch-answer-text batch-markdown'): HTMLElement {
  const box = el('div', '', cls)
  renderMarkdownInto(box, text)
  return box
}

export interface MarkdownStreamRenderer {
  update(text: string): void
  finish(text: string): void
  reset(): void
}

// markdown-it 在相邻标签之间也会输出换行；逐行追加后只比较表格的实际行。
function sameTableRows(live: HTMLTableElement, expected: HTMLTableElement): boolean {
  const rows = Array.from(expected.rows)
  return live.rows.length === rows.length && Array.from(live.rows).every((row, i) => row.isEqualNode(rows[i]!))
}

interface OpenBlock {
  source: string
  nodes: Node[]
  table?: { head: string; element: HTMLTableElement }
}

function extendTable(open: OpenBlock, source: string, live: boolean): boolean {
  if (!open.table) return false
  const { head, element } = open.table
  const change = markdownStreamTableChange(open.source, source, head)
  if (change.kind === 'reset') return false
  const fragment = fragmentOf(change.markdown, live)
  const wrapper = fragment.firstElementChild
  const patch = wrapper?.querySelector<HTMLTableElement>(':scope > table')
  if (!patch || !wrapper) return false
  const body = element.tBodies[0]
  if (change.kind === 'replace-tail') body?.lastElementChild?.remove()
  const rows = patch.tBodies[0]
  if (rows) {
    if (!body) element.append(rows)
    else for (const row of Array.from(rows.rows)) body.append(row)
  }
  wrapper.remove()
  open.source = source
  if (fragment.childElementCount) {
    open.nodes.push(...Array.from(fragment.childNodes))
    element.parentElement!.after(fragment)
    delete open.table
  }
  return true
}

/** 只有开放块会继续变化。已提交内容由原文偏移界定；更换快照时回到权威文本。 */
export function createMarkdownStreamRenderer(box: HTMLElement): MarkdownStreamRenderer {
  let previous = ''
  let offset = 0
  let open: OpenBlock | undefined

  const reset = (): void => {
    box.replaceChildren()
    renderedSource.delete(box)
    previous = ''
    offset = 0
    open = undefined
  }
  const paint = (source: string, live: boolean): void => {
    if (open?.source === source && (live || open.table)) return
    if (open && extendTable(open, source, live)) return
    for (const node of open?.nodes ?? []) node.parentNode?.removeChild(node)
    open = undefined
    if (!source) return
    const fragment = fragmentOf(source, live)
    if (live) {
      open = { source, nodes: Array.from(fragment.childNodes) }
      const element = fragment.lastElementChild?.querySelector<HTMLTableElement>(':scope > table')
      if (element) {
        const block = markdownStreamTableOf(source)
        if (block) open.table = { head: block.header + '\n' + block.divider, element }
      }
    }
    box.append(fragment)
  }
  return {
    reset,
    update(text) {
      const source = text.replace(/\r\n?/g, '\n')
      if (source === previous) return
      const previousText = previous
      const appended = source.startsWith(previous)
      const addition = appended ? source.slice(previous.length) : ''
      if (!appended) reset()
      previous = source
      const pending = source.slice(offset)
      if (appended && open?.table && !markdownStreamHasBlankSeparator(previousText, addition)) {
        paint(pending.endsWith('\n') ? pending.slice(0, -1) : pending, true)
        return
      }
      const { finished, tail } = splitMarkdownStreamBlocks(pending)
      for (const block of finished) {
        paint(block, false)
        open = undefined
      }
      if (finished.length) offset = tail ? source.lastIndexOf(tail) : source.length
      paint(tail, true)
    },
    finish(text) {
      const final = fragmentOf(text, false)
      const tables = Array.from(box.querySelectorAll<HTMLTableElement>('.md-table > table'))
      const expected = Array.from(final.querySelectorAll<HTMLTableElement>('.md-table > table'))
      if (tables.length === expected.length) {
        expected.forEach((table, i) => {
          const current = tables[i]!
          if (sameTableRows(current, table)) table.parentElement!.replaceWith(current.parentElement!)
        })
      }
      reset()
      box.append(final)
      renderedSource.set(box, text)
    },
  }
}
