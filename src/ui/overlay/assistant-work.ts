import { renderAssistantMarkdown, splitMarkdownStreamBlocks } from '../../core/ai/markdown.ts'
import { t } from '../../core/infra/msg.ts'
import type { AiToolInfo, AiToolStatus } from '../../core/ai/stream.ts'
import { outputSpeedRate, type AiOutputSpeed } from '../../core/ai/output-speed.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import type { AiQuestionCard } from '../../core/ai/question.ts'
import { aiSubagentStatusKey, type AiSubagentInfo } from '../../core/ai/subagents.ts'

export interface AssistantWorkSnapshot {
  text: string
  reasoning: string
  tools: readonly AiToolInfo[]
  /** 提供方原生子代理（与主回答分开展示；只有状态时不伪造正文） */
  subagents?: readonly AiSubagentInfo[]
  active: boolean
  startedAt?: number
  finishedAt?: number
  workMs?: number
  approvalTool?: string | null
  /** 连接中断重试中的真实状态（不是助手内容） */
  notice?: 'reconnecting' | null
  /** 当前运行中的提问卡片（只读快照；交互由 ai-batch 的卡片列表按 id 复用） */
  questionCards?: readonly AiQuestionCard[]
}

export function formatWorkDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return t('ui.ai.work.sec', { s: seconds })
  const minutes = Math.floor(seconds / 60)
  return t('ui.ai.work.minSec', { m: minutes, s: seconds % 60 })
}

/** 输出了多少 tokens/s + 真实统计来源与时间窗口；文本本身写清口径，不靠猜。 */
export function assistantOutputSpeedText(speed: AiOutputSpeed): string {
  return t('ui.ai.speed.summary', {
    rate: outputSpeedRate(speed).toFixed(1),
    tokens: String(speed.outputTokens),
    seconds: (speed.durationMs / 1000).toFixed(2),
    source: speed.source,
  })
}

export function assistantOutputSpeedLabel(speed: AiOutputSpeed): string {
  return t('ui.ai.speed.short', { rate: outputSpeedRate(speed).toFixed(1) })
}

/** 消息底部小字：本地时分；完整本地日期+时间只放悬停说明。 */
export function assistantMessageClock(timestamp: number, lang?: string): string {
  if (!Number.isFinite(timestamp) || timestamp < 0) return ''
  return new Date(timestamp).toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' })
}

export function assistantMessageDateTime(timestamp: number, lang?: string): string {
  if (!Number.isFinite(timestamp) || timestamp < 0) return ''
  return new Date(timestamp).toLocaleString(lang, {
    year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
}

function elapsedMs(snapshot: AssistantWorkSnapshot, now: number): number {
  if (typeof snapshot.workMs === 'number' && Number.isFinite(snapshot.workMs)) return Math.max(0, snapshot.workMs)
  if (snapshot.active && typeof snapshot.startedAt === 'number') return Math.max(0, now - snapshot.startedAt)
  if (typeof snapshot.startedAt === 'number' && typeof snapshot.finishedAt === 'number') {
    return Math.max(0, snapshot.finishedAt - snapshot.startedAt)
  }
  return 0
}

export type AssistantWorkPhase = 'approval' | 'tool' | 'reconnecting' | 'answer' | 'reasoning' | 'thinking'

function subagentsOf(snapshot: AssistantWorkSnapshot): readonly AiSubagentInfo[] {
  return snapshot.subagents ?? []
}

export function assistantWorkPhase(snapshot: AssistantWorkSnapshot): AssistantWorkPhase {
  if (snapshot.approvalTool) return 'approval'
  if (snapshot.tools.some(tool => tool.status === 'running' || tool.status === 'awaiting-approval')) return 'tool'
  if (subagentsOf(snapshot).some(item => item.status === 'running')) return 'tool'
  if (snapshot.notice === 'reconnecting') return 'reconnecting'
  if (snapshot.text.trim() !== '') return 'answer'
  if (snapshot.reasoning.trim() !== '') return 'reasoning'
  return 'thinking'
}

export function assistantWorkSummary(snapshot: AssistantWorkSnapshot, now = Date.now()): string {
  const elapsed = elapsedMs(snapshot, now)
  const time = formatWorkDuration(elapsed)
  const count = snapshot.tools.length + subagentsOf(snapshot).length
  if (snapshot.active && snapshot.notice === 'reconnecting') return t('ui.ai.work.reconnecting')
  if (snapshot.active) {
    if (count > 0) return t('ui.ai.work.activeTools', { time, n: count })
    if (elapsed >= 1000) return t('ui.ai.work.thinkingTime', { time })
    return t('ui.ai.work.thinking')
  }
  if (count > 0) {
    return snapshot.reasoning.trim() !== ''
      ? t('ui.ai.work.thoughtTools', { time, n: count })
      : t('ui.ai.work.workedTools', { time, n: count })
  }
  if (snapshot.reasoning.trim() !== '') return t('ui.ai.work.thought', { time })
  return elapsed > 0 ? t('ui.ai.work.worked', { time }) : ''
}

export function assistantWorkStatusLine(snapshot: AssistantWorkSnapshot, now = Date.now()): string | null {
  if (snapshot.approvalTool) return t('ui.ai.work.waitingApproval', { tool: snapshot.approvalTool })
  if (snapshot.notice === 'reconnecting') return t('ui.ai.work.reconnecting')
  const running = snapshot.tools.find(tool => tool.status === 'running' || tool.status === 'awaiting-approval')
  if (running) return t('ui.ai.work.callingToolName', { name: running.name })
  const runningSubagent = subagentsOf(snapshot).find(item => item.status === 'running')
  if (runningSubagent) {
    return t('ui.ai.work.callingSubagent', { name: runningSubagent.name ?? runningSubagent.id })
  }
  if (snapshot.text.trim() !== '') return t('ui.ai.work.generatingAnswer')
  if (snapshot.reasoning.trim() !== '') return t('ui.ai.work.thinking')
  return snapshot.active && now - (snapshot.startedAt ?? now) > 0 ? t('ui.ai.work.thinking') : null
}

export function toolStatusLabel(status: AiToolStatus): string {
  switch (status) {
    case 'running': return t('ui.ai.work.status.running')
    case 'awaiting-approval': return t('ui.ai.work.status.awaiting')
    case 'success': return t('ui.ai.work.status.success')
    case 'failed': return t('ui.ai.work.status.failed')
    case 'denied': return t('ui.ai.work.status.denied')
  }
}

/** 工具行主图标按工具类别选（状态另由颜色/文字表达），命令行固定 terminal。 */
export function toolIconName(name: string): IconName {
  const key = name.toLowerCase()
  if (/(command|exec|shell|bash|terminal|process|run)/.test(key)) return 'terminal'
  if (/(read|get|view|show|open|list|catalog|schema)/.test(key)) return 'file-text'
  if (/(search|find|grep|query|web_search)/.test(key)) return 'search'
  if (/(web|fetch|http|browse|url)/.test(key)) return 'globe'
  if (/(ask|question|confirm)/.test(key)) return 'message-circle-question'
  if (/(update|edit|write|insert|delete|apply|create|patch|remove|move)/.test(key)) return 'pencil'
  return 'wrench'
}

function workHeaderIcon(snapshot: AssistantWorkSnapshot): IconName {
  if (snapshot.notice === 'reconnecting') return 'wifi-off'
  if (snapshot.tools.length > 0 || subagentsOf(snapshot).length > 0) return 'terminal'
  return 'brain'
}

interface SubagentRow {
  el: HTMLDetailsElement
  summary: HTMLElement
  name: HTMLElement
  status: HTMLElement
  ms: HTMLElement
  preview: HTMLElement
  chev: HTMLElement
  text: HTMLElement
  error: HTMLElement
  item: AiSubagentInfo | null
  nameText: string
  statusKey: string
  msText: string
  textValue: string
  errorText: string
  previewText: string
  openable: boolean
}

function subagentElapsedMs(item: AiSubagentInfo, now: number): number | null {
  if (item.startedAt === undefined) return null
  if (item.completedAt !== undefined && item.completedAt >= item.startedAt) {
    return item.completedAt - item.startedAt
  }
  if (item.status === 'running') return Math.max(0, now - item.startedAt)
  return null
}

function subagentPreviewText(item: AiSubagentInfo): string {
  const error = (item.error ?? '').trim()
  if (error !== '') return error
  const line = item.text.split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > 160 ? `${line.slice(0, 160)}…` : line
}

function createSubagentRow(onOpenSubagent?: (item: AiSubagentInfo) => void): SubagentRow {
  const row = el('details', '', 'batch-subagent')
  const summary = el('summary', '', 'batch-subagent-summary')
  const avatar = el('span', '', 'batch-subagent-avatar')
  renderIcon(avatar, 'lucide:bot', 'bot', 'sm')
  const main = el('span', '', 'batch-subagent-main')
  const head = el('span', '', 'batch-subagent-head')
  const name = el('span', '', 'batch-subagent-name ui-ellipsis')
  const status = el('span', '', 'batch-subagent-status')
  const ms = el('span', '', 'batch-subagent-elapsed')
  ms.hidden = true
  head.append(name, status, ms)
  const preview = el('span', '', 'batch-subagent-preview ui-ellipsis')
  main.append(head, preview)
  const chev = el('span', '', 'batch-subagent-chev')
  renderIcon(chev, 'lucide:chevron-right', 'chevron-right', 'sm')
  summary.append(avatar, main, chev)
  const body = el('div', '', 'batch-subagent-body')
  const text = el('div', '', 'batch-subagent-text')
  const error = el('div', '', 'batch-subagent-error')
  text.hidden = true
  error.hidden = true
  body.append(text, error)
  row.append(summary, body)
  const handle: SubagentRow = {
    el: row, summary, name, status, ms, preview, chev, text, error, item: null,
    nameText: '', statusKey: '', msText: '', textValue: '', errorText: '', previewText: '', openable: false,
  }
  summary.addEventListener('click', event => {
    const target = event.target as Element | null
    if (target && typeof target.closest === 'function' && target.closest('.batch-subagent-chev')) return
    if (handle.openable && handle.item && onOpenSubagent) {
      event.preventDefault()
      event.stopPropagation()
      onOpenSubagent(handle.item)
      return
    }
    if (row.dataset.static === '1') {
      event.preventDefault()
      event.stopPropagation()
    }
  })
  chev.addEventListener('click', event => {
    if (row.dataset.static === '1') return
    event.preventDefault()
    event.stopPropagation()
    row.open = !row.open
  })
  return handle
}

function updateSubagentRow(
  row: SubagentRow,
  item: AiSubagentInfo,
  now: number,
  openable: boolean,
): void {
  row.item = item
  row.openable = openable
  row.el.dataset.subagentId = item.id
  row.el.dataset.status = item.status
  row.el.dataset.openable = openable ? '1' : '0'
  const name = item.name ?? item.id
  if (row.nameText !== name) {
    row.name.textContent = name
    row.name.title = name
    row.name.dataset.tip = name
    row.nameText = name
  }
  const label = t(aiSubagentStatusKey(item.status))
  if (row.statusKey !== item.status) {
    row.status.textContent = label
    row.status.dataset.status = item.status
    row.statusKey = item.status
  }
  const elapsed = subagentElapsedMs(item, now)
  const msText = elapsed !== null ? formatWorkDuration(elapsed) : ''
  if (row.msText !== msText) {
    row.ms.textContent = msText
    row.ms.hidden = msText === ''
    row.msText = msText
  }
  if (row.textValue !== item.text) {
    row.text.textContent = item.text
    row.text.hidden = item.text === ''
    row.textValue = item.text
  }
  const error = item.error ?? ''
  if (row.errorText !== error) {
    row.error.textContent = error
    row.error.hidden = error === ''
    row.errorText = error
  }
  const preview = subagentPreviewText(item)
  if (row.previewText !== preview) {
    row.preview.textContent = preview
    row.preview.hidden = preview === ''
    row.preview.dataset.tone = error !== '' ? 'error' : 'text'
    if (preview !== '') row.preview.dataset.tip = preview
    else delete row.preview.dataset.tip
    row.previewText = preview
  }
  const expandable = item.text !== '' || error !== ''
  row.el.dataset.static = expandable ? '0' : '1'
  row.chev.hidden = !expandable
  if (!expandable && row.el.open) row.el.open = false
}

function subagentsSignatureOf(subagents: readonly AiSubagentInfo[], now: number): string {
  return JSON.stringify(subagents.map(item => [
    item.id, item.name ?? '', item.status, item.text, item.error ?? '',
    item.startedAt ?? null, item.completedAt ?? null, item.toolId ?? '',
    item.status === 'running' ? Math.floor(now / 1000) : 0,
  ]))
}

/** 真实思考文本按空行分段；段内单换行由 CSS pre-wrap 保留，不解析 HTML/Markdown。 */
export function splitReasoningParagraphs(text: string): string[] {
  if (typeof text !== 'string') return []
  const normalized = text.replace(/\r\n?/g, '\n').trim()
  if (normalized === '') return []
  return normalized
    .split(/\n{2,}/)
    .map(block => block.replace(/^\n+|\n+$/g, ''))
    .filter(block => block !== '')
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  return node
}

export function renderAssistantMarkdownElement(text: string, cls = 'batch-answer-text batch-markdown'): HTMLElement {
  const box = el('div', '', cls)
  box.innerHTML = renderAssistantMarkdown(text)
  return box
}

export function renderMarkdownInto(box: HTMLElement, text: string): void {
  const html = renderAssistantMarkdown(text)
  if (box.innerHTML !== html) box.innerHTML = html
}

export interface MarkdownStreamRenderer {
  update(text: string): void
  reset(): void
}

/**
 * T3 式流式 Markdown 容器：已闭合块只追加一次 DOM，未闭合 tail 每次只重渲染自己；
 * 不回写整段 innerHTML，避免每个 token 反复解析已完成段落与重建已完成节点。
 */
export function createMarkdownStreamRenderer(box: HTMLElement): MarkdownStreamRenderer {
  let finished: string[] = []
  let tailNodes: Node[] = []
  let lastTail: string | null = null
  const clearTail = (): void => {
    for (const node of tailNodes) node.parentNode?.removeChild(node)
    tailNodes = []
    lastTail = null
  }
  const reset = (): void => {
    while (box.firstChild) box.removeChild(box.firstChild)
    finished = []
    tailNodes = []
    lastTail = null
  }
  const nodesFor = (text: string): Node[] => {
    const template = document.createElement('template')
    template.innerHTML = renderAssistantMarkdown(text)
    return Array.from(template.content.childNodes)
  }
  return {
    reset,
    update(text: string): void {
      const next = splitMarkdownStreamBlocks(text)
      let continues = next.finished.length >= finished.length
      if (continues) {
        for (let index = 0; index < finished.length; index += 1) {
          if (finished[index] !== next.finished[index]) {
            continues = false
            break
          }
        }
      }
      if (!continues) reset()
      const tailStart = tailNodes[0] ?? null
      for (let index = finished.length; index < next.finished.length; index += 1) {
        for (const node of nodesFor(next.finished[index]!)) box.insertBefore(node, tailStart)
      }
      finished = next.finished
      if (next.tail === lastTail) return
      clearTail()
      if (next.tail !== '') {
        tailNodes = nodesFor(next.tail)
        for (const node of tailNodes) box.append(node)
      }
      lastTail = next.tail
    },
  }
}

export interface AssistantWorkViewOptions {
  now?: number
  open?: boolean
  interactive?: boolean
  onToggle?: (open: boolean) => void
  onOpenSubagent?: (item: AiSubagentInfo) => void
}

export interface AssistantWorkView {
  readonly element: HTMLElement
  update(snapshot: AssistantWorkSnapshot, options?: { now?: number; open?: boolean }): void
  isOpen(): boolean
  setOpen(open: boolean): void
}

interface ToolRow {
  el: HTMLDetailsElement
  ico: HTMLElement
  name: HTMLElement
  status: HTMLElement
  ms: HTMLElement
  fail: HTMLElement
  chev: HTMLElement
  argsRow: HTMLElement
  argsValue: HTMLElement
  outputRow: HTMLElement
  outputValue: HTMLElement
  empty: HTMLElement
  iconName: IconName | ''
  nameText: string
  msText: string
  argsText: string
  outputText: string
}

let workViewSeq = 0

function createToolRow(): ToolRow {
  const details = el('details', '', 'batch-tool')
  details.dataset.toolId = ''
  details.dataset.status = 'running'
  const summary = el('summary', '', 'batch-tool-summary')
  const ico = el('span', '', 'batch-tool-ico')
  const title = el('span', '', 'batch-tool-title')
  const name = el('span', '', 'batch-tool-name ui-ellipsis')
  title.append(name)
  const meta = el('span', '', 'batch-tool-meta')
  const status = el('span', '', 'batch-tool-status')
  const ms = el('span', '', 'batch-tool-ms')
  const fail = el('span', '', 'batch-tool-fail')
  renderIcon(fail, 'lucide:x', 'x', 'sm')
  const chev = el('span', '', 'batch-tool-chev')
  renderIcon(chev, 'lucide:chevron-right', 'chevron-right', 'sm')
  ms.hidden = true
  fail.hidden = true
  meta.append(status, ms, fail, chev)
  summary.append(ico, title, meta)
  const body = el('div', '', 'batch-tool-body')
  const argsRow = el('div', '', 'batch-tool-row batch-tool-row-args')
  const argsValue = el('span', '', 'batch-tool-value')
  argsRow.append(el('span', t('ui.ai.work.args'), 'batch-tool-label'), argsValue)
  const outputRow = el('div', '', 'batch-tool-row batch-tool-row-output')
  const outputValue = el('span', '', 'batch-tool-value')
  outputRow.append(el('span', t('ui.ai.work.output'), 'batch-tool-label'), outputValue)
  const empty = el('div', t('ui.ai.work.noOutput'), 'batch-tool-empty')
  body.append(argsRow, outputRow, empty)
  details.append(summary, body)
  return {
    el: details, ico, name, status, ms, fail, chev, argsRow, argsValue, outputRow, outputValue, empty,
    iconName: '', nameText: '', msText: '', argsText: '', outputText: '',
  }
}

function updateToolRow(row: ToolRow, tool: AiToolInfo): void {
  row.el.dataset.toolId = tool.id
  row.el.dataset.status = tool.status
  const iconName = toolIconName(tool.name)
  if (row.iconName !== iconName) {
    renderIcon(row.ico, `lucide:${iconName}`, iconName, 'md')
    row.iconName = iconName
  }
  if (row.nameText !== tool.name) {
    row.name.textContent = tool.name
    row.name.title = tool.name
    row.name.dataset.tip = tool.name
    row.nameText = tool.name
  }
  const label = toolStatusLabel(tool.status)
  if (row.status.textContent !== label) row.status.textContent = label
  row.status.dataset.status = tool.status
  row.fail.hidden = tool.status !== 'failed' && tool.status !== 'denied'
  const msText = typeof tool.ms === 'number' && tool.ms >= 0 ? formatWorkDuration(tool.ms) : ''
  if (row.msText !== msText) {
    row.ms.textContent = msText
    row.ms.hidden = msText === ''
    row.msText = msText
  }
  const args = tool.args.trim()
  row.argsRow.hidden = args === ''
  if (row.argsText !== tool.args) {
    row.argsValue.textContent = tool.args
    row.argsText = tool.args
  }
  const output = tool.output.trim()
  row.outputRow.hidden = output === ''
  if (row.outputText !== tool.output) {
    row.outputValue.textContent = tool.output
    row.outputText = tool.output
  }
  row.empty.hidden = !(output === '' && tool.status !== 'running' && tool.status !== 'awaiting-approval')
  const tip = output === '' ? tool.name : `${tool.name} · ${t('ui.ai.work.output')}: ${output.slice(0, 120)}`
  if (row.el.title !== tip) row.el.title = tip
}

function toolsSignatureOf(tools: readonly AiToolInfo[]): string {
  return JSON.stringify(tools.map(tool => [
    tool.id, tool.name, tool.args, tool.status, tool.output, typeof tool.ms === 'number' ? tool.ms : null,
  ]))
}

export function createAssistantWorkView(
  snapshot: AssistantWorkSnapshot,
  options: AssistantWorkViewOptions = {},
): AssistantWorkView {
  const interactive = options.interactive !== false
  const root = el('div', '', 'batch-work')
  if (!interactive) root.classList.add('batch-work-static')
  const head = document.createElement(interactive ? 'button' : 'div')
  head.className = interactive ? 'batch-work-head' : 'batch-work-head batch-work-head-static'
  if (interactive && head instanceof HTMLButtonElement) head.type = 'button'
  const ico = el('span', '', 'batch-work-ico')
  const text = el('span', '', 'batch-work-text ui-ellipsis')
  const chev = el('span', '', 'batch-work-chev')
  renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
  head.append(ico, text, ...(interactive ? [chev] : []))
  const panel = el('div', '', 'batch-work-panel')
  panel.id = `batch-work-panel-${++workViewSeq}`
  if (interactive) head.setAttribute('aria-controls', panel.id)
  const body = el('div', '', 'batch-work-body')
  const reasoning = el('div', '', 'batch-work-reasoning')
  const tools = el('div', '', 'batch-work-tools')
  const subagents = el('div', '', 'batch-work-subagents')
  subagents.setAttribute('aria-label', t('ui.ai.work.subagents'))
  reasoning.hidden = true
  tools.hidden = true
  subagents.hidden = true
  body.append(reasoning, tools, subagents)
  panel.append(body)
  root.append(head, panel)

  let openState = options.open ?? false
  let summaryText = assistantWorkSummary(snapshot, options.now ?? Date.now())
  let headerIconName: IconName | '' = ''
  let lastReasoning = ''
  let lastToolsKey = ''
  let lastSubagentsKey = ''
  let hadContent = false
  let hasContentNow = snapshot.reasoning.trim() !== '' || snapshot.tools.length > 0 || subagentsOf(snapshot).length > 0
  const reasoningNodes: HTMLParagraphElement[] = []
  const toolRows = new Map<string, ToolRow>()
  const subagentRows = new Map<string, SubagentRow>()

  text.textContent = summaryText
  root.dataset.active = snapshot.active ? '1' : '0'
  root.dataset.phase = assistantWorkPhase(snapshot)
  root.dataset.empty = hasContentNow ? '0' : '1'

  const syncHeaderIcon = (next: AssistantWorkSnapshot): void => {
    const iconName = workHeaderIcon(next)
    if (headerIconName === iconName) return
    headerIconName = iconName
    renderIcon(ico, `lucide:${iconName}`, iconName, 'md')
  }

  const syncOpen = (): void => {
    root.dataset.empty = hasContentNow ? '0' : '1'
    if (!interactive) {
      panel.hidden = !hasContentNow
      return
    }
    const expanded = hasContentNow && openState
    head.setAttribute('aria-expanded', String(expanded))
    panel.hidden = !expanded
    chev.hidden = !hasContentNow
  }

  const updateReasoning = (value: string): void => {
    const blocks = splitReasoningParagraphs(value)
    for (let index = 0; index < blocks.length; index += 1) {
      let node = reasoningNodes[index]
      if (!node) {
        node = el('p', '', 'batch-work-reasoning-p')
        reasoningNodes.push(node)
        reasoning.append(node)
      }
      if (node.textContent !== blocks[index]) node.textContent = blocks[index]!
    }
    while (reasoningNodes.length > blocks.length) reasoningNodes.pop()!.remove()
  }

  const updateTools = (list: readonly AiToolInfo[]): void => {
    const ordered: AiToolInfo[] = []
    const seen = new Set<string>()
    for (const tool of list) {
      if (seen.has(tool.id)) continue
      seen.add(tool.id)
      ordered.push(tool)
      let row = toolRows.get(tool.id)
      if (!row) {
        row = createToolRow()
        toolRows.set(tool.id, row)
      }
      updateToolRow(row, tool)
    }
    for (const [id, row] of [...toolRows.entries()]) {
      if (seen.has(id)) continue
      row.el.remove()
      toolRows.delete(id)
    }
    for (let index = 0; index < ordered.length; index += 1) {
      const row = toolRows.get(ordered[index]!.id)!
      const current = tools.children[index] ?? null
      if (current !== row.el) tools.insertBefore(row.el, current)
    }
  }

  const updateSubagents = (list: readonly AiSubagentInfo[], now: number): void => {
    const ordered: AiSubagentInfo[] = []
    const seen = new Set<string>()
    for (const item of list) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      ordered.push(item)
      let row = subagentRows.get(item.id)
      if (!row) {
        row = createSubagentRow(interactive ? options.onOpenSubagent : undefined)
        subagentRows.set(item.id, row)
      }
      updateSubagentRow(row, item, now, interactive && typeof options.onOpenSubagent === 'function')
    }
    for (const [id, row] of [...subagentRows.entries()]) {
      if (seen.has(id)) continue
      row.el.remove()
      subagentRows.delete(id)
    }
    for (let index = 0; index < ordered.length; index += 1) {
      const row = subagentRows.get(ordered[index]!.id)!
      const current = subagents.children[index] ?? null
      if (current !== row.el) subagents.insertBefore(row.el, current)
    }
  }

  const update = (next: AssistantWorkSnapshot, opts: { now?: number; open?: boolean } = {}): void => {
    if (opts.open !== undefined) openState = opts.open
    const now = opts.now ?? Date.now()
    const subs = subagentsOf(next)
    const hasContent = next.reasoning.trim() !== '' || next.tools.length > 0 || subs.length > 0
    root.dataset.active = next.active ? '1' : '0'
    root.dataset.phase = assistantWorkPhase(next)
    syncHeaderIcon(next)
    const summary = assistantWorkSummary(next, now)
    if (summary !== summaryText) {
      summaryText = summary
      text.textContent = summary
    }
    const panelEl = panel
    const stick = next.active && hasContent && hadContent
      ? panelEl.scrollHeight - panelEl.scrollTop - panelEl.clientHeight <= 4
      : next.active && hasContent && !hadContent
    let changed = false
    if (next.reasoning !== lastReasoning) {
      updateReasoning(next.reasoning)
      lastReasoning = next.reasoning
      reasoning.hidden = next.reasoning.trim() === ''
      changed = true
    }
    const linkedToolIds = new Set<string>()
    for (const item of subs) {
      if (item.toolId !== undefined && item.toolId !== '') linkedToolIds.add(item.toolId)
    }
    const visibleTools = linkedToolIds.size > 0
      ? next.tools.filter(tool => !linkedToolIds.has(tool.id))
      : next.tools
    const toolsKey = toolsSignatureOf(visibleTools)
    if (toolsKey !== lastToolsKey) {
      updateTools(visibleTools)
      lastToolsKey = toolsKey
      tools.hidden = visibleTools.length === 0
      changed = true
    }
    const subagentsKey = subagentsSignatureOf(subs, now)
    if (subagentsKey !== lastSubagentsKey) {
      updateSubagents(subs, now)
      lastSubagentsKey = subagentsKey
      subagents.hidden = subs.length === 0
      changed = true
    }
    hasContentNow = hasContent
    hadContent = hasContent
    syncOpen()
    if (changed && next.active && hasContent && openState && panelEl.hidden === false) {
      if (stick) panelEl.scrollTop = panelEl.scrollHeight
    }
  }

  if (interactive) {
    head.addEventListener('click', () => {
      if (!hasContentNow) return
      openState = !openState
      syncOpen()
      options.onToggle?.(openState)
    })
  }

  update(snapshot, { now: options.now, open: options.open })

  return {
    element: root,
    update,
    isOpen: () => openState,
    setOpen: (open: boolean) => {
      openState = open
      syncOpen()
    },
  }
}
