/**
 * **助手输入区「全部额度」弹窗**：锚定在附件按钮旁的仪表盘按钮旁。
 *
 * 一点显示全部已配置提供商/账号，不按当前会话/模型过滤：
 *   · 汇总逻辑在 `core/ai/quota-aggregate.ts`：当前选中模型所在配置的组最前，其余按配置顺序稳定；
 *     同 provider + 同已确认账户才合并，相同窗口去重取最新读取，不跨账户混合；
 *   · 每组独立加载/失败/空态短提示；首开读取全部（并发上限 + 在途去重），刷新重读；
 *   · 组标题显示提供商/套餐/当前标记/停用标记；账号邮箱默认遮蔽，点击显隐；
 *   · 每个窗口直接列出周期（含模型作用域）＋剩余百分比＋剩余进度条＋重置倒计时，
 *     悬停/聚焦显示精确重置日期时间与已用百分比；
 *   · 打开期间每 30s 只更新倒计时文本；窄屏锚定避边，限高后仅内容区滚动；
 *   · 点击外部或 Esc 关闭，Esc/触发钮回焦。
 */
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
import { resolveAssistantPickerPosition } from './assistant-model-picker.ts'

export interface AssistantQuotaPopoverDeps {
  trigger: () => HTMLElement
  /** 全部已配置提供商目标（稳定配置顺序） */
  targets: () => readonly QuotaProviderTarget[]
  /** 当前会话选中的模型所属配置（用于当前组优先；不做过滤） */
  currentConfigId: () => string | null
  /** 复用设置页主进程读取；缺省返回 undefined 视为不支持 */
  readQuota: (configId: string) => Promise<QuotaSnapshot> | undefined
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
const POPOVER_MAX_WIDTH = 380
const POPOVER_MAX_HEIGHT = 480
const POPOVER_GAP = 8
const POPOVER_MARGIN = 8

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
  private readonly onViewportChange = (): void => {
    if (this.openState) this.position()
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
    this.refreshBtn = el('button', 'ai-quota-pop-refresh')
    this.refreshBtn.type = 'button'
    this.refreshBtn.setAttribute('aria-label', t('ui.ai.assistant.quota.refresh'))
    this.refreshBtn.dataset.tip = t('ui.ai.assistant.quota.refresh')
    renderIcon(this.refreshBtn, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    this.onRefreshClick = () => this.refreshAll()
    this.refreshBtn.addEventListener('click', this.onRefreshClick)
    head.append(titleEl, this.refreshBtn)

    this.body = el('div', 'ai-quota-pop-body')
    this.element.append(head, this.body)

    this.queue = new QuotaLoadQueue({
      limit: MAX_CONCURRENT_QUOTA_READS,
      load: (configId) => {
        const pending = this.deps.readQuota(configId)
        return pending ?? makeUnavailableQuota(new Date().toISOString(), 'unsupported', 'no-bridge')
      },
      onChange: () => {
        if (this.disposed || !this.openState) return
        this.paint()
        this.position()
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
    this.position()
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
    this.position()
    this.element.focus({ preventScroll: true })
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
    this.position()
  }

  position(): void {
    if (!this.openState || this.disposed) return
    const trigger = this.deps.trigger()
    if (!trigger.isConnected) return
    const rect = trigger.getBoundingClientRect()
    const options = {
      maxWidth: POPOVER_MAX_WIDTH,
      maxHeight: POPOVER_MAX_HEIGHT,
      prefer: 'above' as const,
      align: 'start' as const,
      gap: POPOVER_GAP,
      margin: POPOVER_MARGIN,
    }
    const base = resolveAssistantPickerPosition({
      trigger: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      options,
    })
    this.element.style.width = CSS.px(base.width).toString()
    this.element.style.maxHeight = CSS.px(base.maxHeight).toString()
    const height = Math.max(0, Math.min(this.element.offsetHeight, base.maxHeight))
    const placed = resolveAssistantPickerPosition({
      trigger: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      contentHeight: height,
      options,
    })
    this.element.style.left = CSS.px(placed.left).toString()
    this.element.style.top = CSS.px(placed.top).toString()
    this.element.dataset.placement = placed.placement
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
    window.addEventListener('resize', this.onViewportChange)
  }

  private removeListeners(): void {
    document.removeEventListener('pointerdown', this.onDocPointerDown, true)
    document.removeEventListener('mousedown', this.onDocPointerDown, true)
    document.removeEventListener('keydown', this.onDocKeyDown, true)
    document.removeEventListener('focusin', this.onDocFocusIn, true)
    window.removeEventListener('resize', this.onViewportChange)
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
        this.position()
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
