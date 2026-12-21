import {
  makeUnavailableQuota,
  maskQuotaEmail,
  quotaShortNotice,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../core/ai/quota.ts'
import {
  aggregateQuotaGroups,
  QuotaLoadQueue,
  type QuotaAggregateGroup,
  type QuotaProviderTarget,
} from '../../core/ai/quota-aggregate.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import {
  createQuotaProgressBar,
  quotaWindowCompactResetText,
  quotaWindowPeriodBaseLabel,
  quotaWindowRemainingText,
  quotaWindowTooltipText,
} from '../quota-display.ts'
import { isCliAgentId } from '../../core/ai/agent-defs.ts'
import { renderAgentMark } from '../agent-icons.ts'
import { AssistantUsagePanel, type AssistantUsagePanelDeps } from './assistant-usage-panel.ts'

export interface AssistantQuotaPopoverDeps {
  trigger: () => HTMLElement
  /** 全部已配置提供商目标（稳定配置顺序） */
  targets: () => readonly QuotaProviderTarget[]
  /** 当前会话选中的模型所属配置（用于当前组优先；不做过滤） */
  currentConfigId: () => string | null
  /** 复用设置页主进程读取；缺省返回 undefined 视为不支持 */
  readQuota: (configId: string) => Promise<QuotaSnapshot> | undefined
  /** 可选 Token 用量统计面板依赖；传入后顶栏出现「额度 / Token 用量」切换 */
  usage?: AssistantUsagePanelDeps
  onClose?: (returnFocus: boolean) => void
}

interface CountdownRow {
  window: QuotaWindow
  row: HTMLElement
  resetEl: HTMLElement
  label: string
  remainingText: string
}

const COUNTDOWN_TICK_MS = 30_000
const MAX_CONCURRENT_QUOTA_READS = 3
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}

export class AssistantQuotaPopover {
  readonly element: HTMLDivElement
  private readonly deps: AssistantQuotaPopoverDeps
  private readonly refreshBtn: HTMLButtonElement
  private readonly body: HTMLDivElement
  private readonly usagePanel: AssistantUsagePanel | null
  private readonly tabButtons: Partial<Record<'quota' | 'usage', HTMLButtonElement>> = {}
  private activeTab: 'quota' | 'usage' = 'quota'
  private readonly queue: QuotaLoadQueue
  private readonly onRefreshClick: () => void

  private openState = false
  private disposed = false
  private targets: QuotaProviderTarget[] = []
  private sourceKey = ''
  private timer: number | null = null
  private readonly revealed = new Set<string>()
  private emailButtons = new Map<string, HTMLButtonElement>()
  private countdownRows: CountdownRow[] = []

  private readonly onDocPointerDown = (e: Event): void => {
    if (!this.openState) return
    const target = e.target
    if (target instanceof Node && (this.element.contains(target) || this.deps.trigger().contains(target))) {
      return
    }
    this.close(false)
  }
  private readonly onDocKeyDown = (e: KeyboardEvent): void => {
    if (!this.openState || e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
    e.preventDefault()
    e.stopPropagation()
    this.close(true)
  }
  private readonly onDocFocusIn = (e: FocusEvent): void => {
    if (!this.openState) return
    const target = e.target
    if (!(target instanceof Node)) return
    if (this.element.contains(target) || this.deps.trigger().contains(target)) return
    if (target === document.body || target === document.documentElement) return
    this.close(false)
  }
  constructor(deps: AssistantQuotaPopoverDeps) {
    this.deps = deps
    this.element = el('div', 'ai-quota-popover')
    this.element.hidden = true
    this.element.tabIndex = -1
    this.element.setAttribute('role', 'dialog')
    this.element.setAttribute('aria-modal', 'false')
    this.element.setAttribute('aria-label', t('ui.ai.assistant.quota'))
    this.element.dataset.aiQuotaPopover = ''

    const head = el('div', 'ai-quota-pop-head')
    const titleEl = el('span', 'ai-quota-pop-title', t('ui.ai.assistant.quota'))
    if (deps.usage) {
      const tabs = el('div', 'ai-quota-pop-tabs')
      tabs.setAttribute('role', 'tablist')
      tabs.setAttribute('aria-label', t('ui.ai.assistant.usage.tabsLabel'))
      for (const [key, labelId] of [
        ['quota', 'ui.ai.assistant.quota'],
        ['usage', 'ui.ai.assistant.usage.tab'],
      ] as const) {
        const btn = el('button', 'ai-quota-pop-tab', t(labelId))
        btn.type = 'button'
        btn.setAttribute('role', 'tab')
        btn.dataset.popTab = key
        btn.setAttribute('aria-selected', String(this.activeTab === key))
        btn.addEventListener('click', () => this.switchTab(key))
        this.tabButtons[key] = btn
        tabs.append(btn)
      }
      head.append(tabs)
    } else {
      head.append(titleEl)
    }
    this.refreshBtn = el('button', 'ai-quota-pop-refresh')
    this.refreshBtn.type = 'button'
    this.refreshBtn.setAttribute('aria-label', t('ui.ai.assistant.quota.refresh'))
    this.refreshBtn.dataset.tip = t('ui.ai.assistant.quota.refresh')
    renderIcon(this.refreshBtn, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    this.onRefreshClick = () => {
      if (this.activeTab === 'usage') void this.usagePanel?.refresh()
      else this.refreshAll()
    }
    this.refreshBtn.addEventListener('click', this.onRefreshClick)
    const closeBtn = el('button', 'ai-quota-pop-refresh ai-quota-pop-close')
    closeBtn.type = 'button'
    closeBtn.setAttribute('aria-label', t('ui.ai.assistant.quota.close'))
    renderIcon(closeBtn, 'lucide:x', 'x', 'sm')
    closeBtn.addEventListener('click', () => this.close(true))
    head.append(this.refreshBtn, closeBtn)

    this.body = el('div', 'ai-quota-pop-body')
    this.usagePanel = deps.usage ? new AssistantUsagePanel(deps.usage) : null
    if (this.usagePanel) {
      this.usagePanel.element.hidden = true
      this.element.append(head, this.body, this.usagePanel.element)
    } else {
      this.element.append(head, this.body)
    }

    this.queue = new QuotaLoadQueue({
      limit: MAX_CONCURRENT_QUOTA_READS,
      load: (configId) => {
        const pending = this.deps.readQuota(configId)
        return pending ?? makeUnavailableQuota(new Date().toISOString(), 'unsupported', 'no-bridge')
      },
      onChange: () => {
        if (this.disposed || !this.openState) return
        this.paint()
      },
    })
  }

  isOpen(): boolean {
    return this.openState
  }

  /** 宿主配置或当前模型变化时调用：同步目标清单/当前组，不重复请求已完成项。 */
  syncSources(): void {
    if (this.disposed) return
    if (!this.applySources()) return
    if (!this.openState) return
    this.queue.ensureLoaded()
    this.paint()
  }

  open(): void {
    if (this.disposed || this.openState) return
    this.applySources()
    this.openState = true
    this.element.hidden = false
    this.revealed.clear()
    this.addListeners()
    this.startTimer()
    this.queue.ensureLoaded()
    this.paint()
    if (this.activeTab === 'usage') void this.usagePanel?.refresh()
    this.element.focus({ preventScroll: true })
  }

  private switchTab(tab: 'quota' | 'usage'): void {
    if (this.activeTab === tab || !this.usagePanel) return
    this.activeTab = tab
    for (const key of ['quota', 'usage'] as const) {
      this.tabButtons[key]?.setAttribute('aria-selected', String(key === tab))
    }
    this.body.hidden = tab !== 'quota'
    this.usagePanel.element.hidden = tab !== 'usage'
    if (tab === 'usage') {
      this.refreshBtn.disabled = false
      void this.usagePanel.refresh()
    } else {
      this.paint()
    }
  }

  close(returnFocus = false): void {
    if (!this.openState) {
      this.deps.onClose?.(returnFocus)
      return
    }
    this.openState = false
    this.stopTimer()
    this.removeListeners()
    this.element.hidden = true
    this.element.removeAttribute('aria-busy')
    this.revealed.clear()
    this.emailButtons.clear()
    this.countdownRows = []
    this.deps.onClose?.(returnFocus)
  }

  /** 刷新全部：跳过正在读取/已排队项（避免重复请求）；其余清旧快照重读。 */
  refreshAll(): void {
    if (this.disposed || !this.openState) return
    this.revealed.clear()
    this.emailButtons.clear()
    this.queue.refreshAll()
    this.paint()
  }

  dispose(): void {
    if (this.disposed) return
    this.close(false)
    this.disposed = true
    this.queue.dispose()
    this.removeListeners()
    this.stopTimer()
    this.refreshBtn.removeEventListener('click', this.onRefreshClick)
    this.element.remove()
  }

  private applySources(): boolean {
    const nextTargets = [...this.deps.targets()]
    const current = this.deps.currentConfigId() ?? ''
    const signature =
      `${current}\u0000` +
      nextTargets
        .map((target) =>
          `${target.configId}\u0000${target.providerName}\u0000${target.providerKey}\u0000${target.disabled === true ? '1' : '0'}`,
        )
        .join('\u0001')
    if (signature === this.sourceKey) return false
    this.sourceKey = signature
    this.targets = nextTargets
    this.queue.setTargets(nextTargets.map((target) => target.configId))
    return true
  }

  private addListeners(): void {
    document.addEventListener('pointerdown', this.onDocPointerDown, true)
    document.addEventListener('mousedown', this.onDocPointerDown, true)
    document.addEventListener('keydown', this.onDocKeyDown, true)
    document.addEventListener('focusin', this.onDocFocusIn, true)
  }

  private removeListeners(): void {
    document.removeEventListener('pointerdown', this.onDocPointerDown, true)
    document.removeEventListener('mousedown', this.onDocPointerDown, true)
    document.removeEventListener('keydown', this.onDocKeyDown, true)
    document.removeEventListener('focusin', this.onDocFocusIn, true)
  }

  private startTimer(): void {
    if (this.timer !== null) return
    this.timer = window.setInterval(() => this.tick(), COUNTDOWN_TICK_MS)
  }

  private stopTimer(): void {
    if (this.timer === null) return
    window.clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    if (!this.openState) return
    const now = Date.now()
    for (const item of this.countdownRows) {
      const text = quotaWindowCompactResetText(item.window, now)
      if (item.resetEl.textContent !== text) {
        item.resetEl.textContent = text
        item.resetEl.hidden = text === ''
      }
      const aria = [item.label, item.remainingText, text].filter((part) => part !== '').join(' · ')
      item.row.setAttribute('aria-label', aria)
    }
  }

  private paint(): void {
    if (this.disposed) return
    this.emailButtons.clear()
    this.countdownRows = []
    this.element.setAttribute('aria-busy', this.queue.isLoading() ? 'true' : 'false')
    this.refreshBtn.disabled = this.targets.length === 0
    this.body.replaceChildren()
    if (this.targets.length === 0) {
      const empty = el('p', 'ai-quota-pop-notice', t('ui.ai.assistant.quota.noProviders'))
      empty.dataset.aiQuotaPopState = 'empty'
      this.body.append(empty)
      return
    }
    const groups = aggregateQuotaGroups(
      this.queue.entriesFor(this.targets),
      this.deps.currentConfigId(),
    )
    const list = el('div', 'ai-quota-pop-groups')
    for (const group of groups) list.append(this.groupSection(group))
    this.body.append(list)
  }

  private groupSection(group: QuotaAggregateGroup): HTMLElement {
    const section = el('section', 'ai-quota-pop-group')
    section.dataset.aiQuotaGroup = group.key
    if (group.current) section.dataset.current = '1'
    if (group.disabled) section.dataset.disabled = '1'

    const head = el('header', 'ai-quota-pop-group-head')
    const idRow = el('div', 'ai-quota-pop-group-id')
    if (isCliAgentId(group.providerKey)) {
      const icon = el('span', 'ai-quota-pop-brand')
      renderAgentMark(icon, group.providerKey)
      idRow.append(icon)
    }
    idRow.append(el('span', 'ai-quota-pop-name', group.providerName || t('ui.ai.assistant.model')))
    if (group.current) {
      idRow.append(el('span', 'ai-quota-pop-current', t('ui.ai.assistant.quota.current')))
    }
    if (group.disabled) {
      idRow.append(el('span', 'ai-quota-pop-disabled', t('ui.ai.providerDisabled')))
    }
    const plan = group.snapshot?.account?.plan
    if (plan) idRow.append(el('span', 'ai-quota-pop-plan', plan))
    head.append(idRow)

    const sub = el('div', 'ai-quota-pop-sub')
    const account = group.snapshot?.account
    if (account?.email) {
      const btn = el('button', 'ai-quota-pop-email ui-ellipsis')
      btn.type = 'button'
      const revealed = this.revealed.has(group.key)
      btn.textContent = revealed ? account.email : maskQuotaEmail(account.email)
      const tip = t(revealed
        ? 'ui.ai.assistant.quota.hideEmail'
        : 'ui.ai.assistant.quota.revealEmail')
      btn.dataset.tip = tip
      btn.setAttribute('aria-label', `${t('ui.ai.assistant.quota.emailAria')} · ${tip}`)
      btn.setAttribute('aria-pressed', String(revealed))
      btn.dataset.revealed = revealed ? '1' : '0'
      btn.addEventListener('click', () => {
        if (this.revealed.has(group.key)) this.revealed.delete(group.key)
        else this.revealed.add(group.key)
        this.paint()
        this.emailButtons.get(group.key)?.focus({ preventScroll: true })
      })
      this.emailButtons.set(group.key, btn)
      sub.append(btn)
    } else if (account?.label && account.label !== group.providerName) {
      sub.append(el('span', 'ai-quota-pop-account ui-ellipsis', account.label))
    } else if (account?.workspaceId) {
      sub.append(el(
        'span',
        'ai-quota-pop-account ui-ellipsis',
        t('ui.ai.quota.workspace', { id: account.workspaceId.slice(0, 8) }),
      ))
    }
    if (sub.childElementCount > 0) head.append(sub)
    section.append(head)

    const body = el('div', 'ai-quota-pop-group-body')
    this.paintGroupBody(body, group)
    section.append(body)
    return section
  }

  private paintGroupBody(body: HTMLElement, group: QuotaAggregateGroup): void {
    if (group.phase !== 'done') {
      const loading = el('p', 'ai-quota-pop-notice', t('ui.ai.assistant.quota.loading'))
      loading.dataset.aiQuotaPopState = group.phase === 'idle' ? 'idle' : 'loading'
      body.append(loading)
      return
    }
    if (group.windows.length > 0) {
      const list = el('div', 'ai-quota-pop-list')
      const now = Date.now()
      for (const window of group.windows) list.append(this.windowRow(window, now))
      body.append(list)
      return
    }
    const snapshot = group.snapshot
    const notice = snapshot
      ? quotaShortNotice(snapshot)
      : { state: 'empty' as const, msgId: 'ui.ai.assistant.quota.empty' as const }
    const note = el(
      'p',
      'ai-quota-pop-notice',
      t((notice ?? { state: 'empty', msgId: 'ui.ai.assistant.quota.empty' }).msgId),
    )
    note.dataset.aiQuotaPopState = (notice ?? { state: 'empty' }).state
    body.append(note)
  }

  private windowRow(window: QuotaWindow, nowMs: number): HTMLElement {
    const period = quotaWindowPeriodBaseLabel(window)
    const scope = window.scope
    const label = scope ? `${scope} · ${period}` : period
    const remainingText = quotaWindowRemainingText(window)
    const remainingPercent = 100 - window.usedPercent
    const resetText = quotaWindowCompactResetText(window, nowMs)
    const row = el('div', 'ai-quota-pop-row')
    row.dataset.aiQuotaPopRow = window.id
    if (scope) row.dataset.aiQuotaScope = scope
    row.tabIndex = 0
    row.dataset.tip = quotaWindowTooltipText(window)
    row.setAttribute(
      'aria-label',
      [label, remainingText, resetText].filter((part) => part !== '').join(' · '),
    )

    const labelBox = el('span', 'ai-quota-pop-label')
    if (scope) labelBox.append(el('span', 'ai-quota-pop-scope ui-ellipsis', scope))
    labelBox.append(
      el('span', 'ai-quota-pop-period ui-ellipsis', period),
      el('span', 'ai-quota-pop-pct', remainingText),
    )

    const bar = createQuotaProgressBar({
      barClass: 'ai-quota-pop-bar',
      fillClass: 'ai-quota-pop-fill',
      fillPercent: remainingPercent,
      ariaLabel: `${label} · ${remainingText}`,
    })
    const resetEl = el('span', 'ai-quota-pop-reset', resetText)
    resetEl.hidden = resetText === ''
    row.append(labelBox, bar, resetEl)
    this.countdownRows.push({ window, row, resetEl, label, remainingText })
    return row
  }
}
