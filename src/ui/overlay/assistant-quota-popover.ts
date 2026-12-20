/**
 * **助手输入区的额度弹窗**：锚定在工具栏仪表盘按钮旁，按当前会话/配置/模型读一份额度。
 *
 * 与设置页额度共用 `readQuota` 主进程读取、归一与 `quota-display` 展示口径：
 *   · 首次打开才读取；同上下文关闭再开复用上次结果，刷新按钮重新读；
 *   · 切换会话/配置/模型即清掉旧快照（在途结果按序号丢弃），不让上一账户/模型留屏；
 *   · 邮箱默认遮蔽，点击显隐；悬停/聚焦窗口行显示精确重置日期时间与已用百分比；
 *   · 打开时每 30s 只改倒计时文本，不重建 DOM、不抢焦点；
 *   · 点击外部或 Esc 关闭，Esc/点击触发钮回焦；窄视口由锚定几何夹在边内。
 */
import {
  filterQuotaWindowsForModel,
  maskQuotaEmail,
  normalizeQuotaSnapshot,
  quotaShortNotice,
  type QuotaSnapshot,
  type QuotaUnavailableCode,
  type QuotaUnavailableReason,
  type QuotaWindow,
} from '../../core/ai/quota.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import {
  createQuotaProgressBar,
  quotaWindowCompactResetText,
  quotaWindowPeriodLabel,
  quotaWindowRemainingText,
  quotaWindowTooltipText,
} from '../quota-display.ts'
import { resolveAssistantPickerPosition } from './assistant-model-picker.ts'

export interface AssistantQuotaContext {
  /** 会话 + 配置实例 + 模型 的稳定上下文键 */
  key: string
  configId: string
  model: string
  providerName: string
  modelName: string
  read?: () => Promise<QuotaSnapshot>
}

export interface AssistantQuotaPopoverDeps {
  trigger: () => HTMLElement
  context: () => AssistantQuotaContext | null
  /** 关闭时通知宿主同步触发钮 aria-expanded；returnFocus 只在键盘关闭时要求回焦 */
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
const POPOVER_MAX_WIDTH = 360
const POPOVER_MAX_HEIGHT = 460
const POPOVER_GAP = 8
const POPOVER_MARGIN = 8

function fallbackSnapshot(reason: QuotaUnavailableReason, code: QuotaUnavailableCode): QuotaSnapshot {
  return {
    checkedAt: new Date().toISOString(),
    windows: [],
    unavailable: { reason, code },
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}

export class AssistantQuotaPopover {
  readonly element: HTMLDivElement
  private readonly deps: AssistantQuotaPopoverDeps
  private readonly nameEl: HTMLSpanElement
  private readonly planEl: HTMLSpanElement
  private readonly modelEl: HTMLSpanElement
  private readonly emailBtn: HTMLButtonElement
  private readonly accountLabel: HTMLSpanElement
  private readonly refreshBtn: HTMLButtonElement
  private readonly body: HTMLDivElement
  private readonly onRefreshClick: () => void
  private readonly onEmailClick: () => void

  private openState = false
  private disposed = false
  private contextKey = ''
  private renderingContext: AssistantQuotaContext | null = null
  private phase: 'idle' | 'loading' | 'done' = 'idle'
  private snapshot: QuotaSnapshot | null = null
  private seq = 0
  private timer: number | null = null
  private emailRevealed = false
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
    this.element.dataset.aiQuotaPopover = ''

    const head = el('div', 'ai-quota-pop-head')
    const idBox = el('div', 'ai-quota-pop-id')
    this.nameEl = el('span', 'ai-quota-pop-name')
    this.planEl = el('span', 'ai-quota-pop-plan')
    this.planEl.hidden = true
    idBox.append(this.nameEl, this.planEl)
    this.refreshBtn = el('button', 'ai-quota-pop-refresh')
    this.refreshBtn.type = 'button'
    this.refreshBtn.setAttribute('aria-label', t('ui.ai.assistant.quota.refresh'))
    this.refreshBtn.dataset.tip = t('ui.ai.assistant.quota.refresh')
    renderIcon(this.refreshBtn, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    this.onRefreshClick = () => this.refresh()
    this.refreshBtn.addEventListener('click', this.onRefreshClick)
    head.append(idBox, this.refreshBtn)

    const sub = el('div', 'ai-quota-pop-sub')
    this.modelEl = el('span', 'ai-quota-pop-model ui-ellipsis')
    this.emailBtn = el('button', 'ai-quota-pop-email ui-ellipsis')
    this.emailBtn.type = 'button'
    this.emailBtn.hidden = true
    this.onEmailClick = () => {
      this.emailRevealed = !this.emailRevealed
      this.paintAccount(this.snapshot)
    }
    this.emailBtn.addEventListener('click', this.onEmailClick)
    this.accountLabel = el('span', 'ai-quota-pop-account ui-ellipsis')
    this.accountLabel.hidden = true
    sub.append(this.modelEl, this.emailBtn, this.accountLabel)

    this.body = el('div', 'ai-quota-pop-body')
    this.element.append(head, sub, this.body)
  }

  isOpen(): boolean {
    return this.openState
  }

  /** 宿主刷新模型/会话时调用：上下文变了就丢弃旧快照；打开中则立刻按新上下文重读。 */
  syncContext(): void {
    if (this.disposed) return
    const ctx = this.deps.context()
    const key = ctx?.key ?? ''
    if (key === this.contextKey) {
      if (this.openState && ctx) this.renderingContext = ctx
      return
    }
    this.contextKey = key
    this.renderingContext = ctx
    this.seq += 1
    this.phase = 'idle'
    this.snapshot = null
    this.emailRevealed = false
    this.countdownRows = []
    if (!this.openState) return
    if (!ctx) {
      this.close(false)
      return
    }
    void this.load(ctx)
  }

  open(): void {
    if (this.disposed || this.openState) return
    const ctx = this.deps.context()
    if (!ctx) return
    const changed = ctx.key !== this.contextKey
    if (changed) {
      this.contextKey = ctx.key
      this.seq += 1
      this.phase = 'idle'
      this.snapshot = null
      this.emailRevealed = false
    }
    this.renderingContext = ctx
    this.openState = true
    this.element.hidden = false
    this.addListeners()
    this.startTimer()
    if (changed || this.phase === 'idle') {
      void this.load(ctx)
    } else {
      this.paint()
      this.position()
    }
    this.element.focus({ preventScroll: true })
  }

  close(returnFocus = false): void {
    if (!this.openState) {
      this.deps.onClose?.(returnFocus)
      return
    }
    this.openState = false
    this.seq += 1
    if (this.phase === 'loading') {
      this.phase = 'idle'
      this.snapshot = null
    }
    this.emailRevealed = false
    this.stopTimer()
    this.removeListeners()
    this.element.hidden = true
    this.element.removeAttribute('aria-busy')
    this.deps.onClose?.(returnFocus)
  }

  refresh(): void {
    if (!this.openState) return
    const ctx = this.deps.context()
    if (!ctx) {
      this.close(false)
      return
    }
    if (ctx.key !== this.contextKey) {
      this.contextKey = ctx.key
      this.emailRevealed = false
    }
    this.renderingContext = ctx
    void this.load(ctx)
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
      align: 'end' as const,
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
    this.removeListeners()
    this.stopTimer()
    this.refreshBtn.removeEventListener('click', this.onRefreshClick)
    this.emailBtn.removeEventListener('click', this.onEmailClick)
    this.element.remove()
  }

  private async load(ctx: AssistantQuotaContext): Promise<void> {
    const seq = ++this.seq
    this.renderingContext = ctx
    this.phase = 'loading'
    this.snapshot = null
    this.emailRevealed = false
    this.paint()
    this.position()
    let raw: unknown
    try {
      const pending = ctx.read?.()
      raw = pending ? await pending : null
    } catch {
      raw = null
    }
    if (this.disposed || !this.openState || seq !== this.seq) return
    const current = this.deps.context()
    if (!current || current.key !== this.contextKey) {
      this.syncContext()
      return
    }
    this.renderingContext = current
    const clean = normalizeQuotaSnapshot(raw)
    this.snapshot =
      clean ??
      (raw === null && !ctx.read
        ? fallbackSnapshot('unsupported', 'no-bridge')
        : fallbackSnapshot('probeFailed', 'unexpected'))
    this.phase = 'done'
    this.paint()
    this.position()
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
    if (!this.openState || this.phase !== 'done') return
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

  private paintHeader(ctx: AssistantQuotaContext): void {
    const provider = ctx.providerName.trim() || t('ui.ai.assistant.model')
    this.nameEl.textContent = provider
    this.modelEl.textContent = ctx.modelName
    this.element.setAttribute('aria-label', `${t('ui.ai.assistant.quota')} · ${provider}`)
    this.planEl.hidden = true
    this.planEl.textContent = ''
    this.paintAccount(this.snapshot)
  }

  private paintAccount(snapshot: QuotaSnapshot | null): void {
    const account = snapshot?.account
    if (!account) {
      this.emailBtn.hidden = true
      this.accountLabel.hidden = true
      this.accountLabel.textContent = ''
      return
    }
    if (account.plan) {
      this.planEl.hidden = false
      this.planEl.textContent = account.plan
    } else {
      this.planEl.hidden = true
      this.planEl.textContent = ''
    }
    if (account.email) {
      this.emailBtn.hidden = false
      this.accountLabel.hidden = true
      this.emailBtn.textContent = this.emailRevealed
        ? account.email
        : maskQuotaEmail(account.email)
      const tip = t(this.emailRevealed
        ? 'ui.ai.assistant.quota.hideEmail'
        : 'ui.ai.assistant.quota.revealEmail')
      this.emailBtn.dataset.tip = tip
      this.emailBtn.setAttribute('aria-label', `${t('ui.ai.assistant.quota.emailAria')} · ${tip}`)
      this.emailBtn.setAttribute('aria-pressed', String(this.emailRevealed))
      this.emailBtn.dataset.revealed = this.emailRevealed ? '1' : '0'
      return
    }
    this.emailBtn.hidden = true
    const provider = this.nameEl.textContent ?? ''
    if (account.label && account.label !== provider) {
      this.accountLabel.hidden = false
      this.accountLabel.textContent = account.label
    } else {
      this.accountLabel.hidden = true
      this.accountLabel.textContent = ''
    }
  }

  private paint(): void {
    const ctx = this.renderingContext
    if (ctx) this.paintHeader(ctx)
    this.body.replaceChildren()
    this.countdownRows = []
    this.element.setAttribute('aria-busy', this.phase === 'loading' ? 'true' : 'false')
    if (this.phase === 'loading') {
      const loading = el('p', 'ai-quota-pop-notice', t('ui.ai.assistant.quota.loading'))
      loading.dataset.aiQuotaPopState = 'loading'
      this.body.append(loading)
      return
    }
    if (this.phase !== 'done' || !this.snapshot) return
    const filtered = filterQuotaWindowsForModel(this.snapshot, ctx?.model)
    const notice = quotaShortNotice(filtered)
    if (notice) {
      const note = el('p', 'ai-quota-pop-notice', t(notice.msgId))
      note.dataset.aiQuotaPopState = notice.state
      this.body.append(note)
      return
    }
    const list = el('div', 'ai-quota-pop-list')
    const now = Date.now()
    for (const window of filtered.windows) list.append(this.windowRow(window, now))
    this.body.append(list)
  }

  private windowRow(window: QuotaWindow, nowMs: number): HTMLElement {
    const label = quotaWindowPeriodLabel(window)
    const remainingText = quotaWindowRemainingText(window)
    const remainingPercent = 100 - window.usedPercent
    const resetText = quotaWindowCompactResetText(window, nowMs)
    const row = el('div', 'ai-quota-pop-row')
    row.dataset.aiQuotaPopRow = window.id
    row.tabIndex = 0
    row.dataset.tip = quotaWindowTooltipText(window)
    row.setAttribute(
      'aria-label',
      [label, remainingText, resetText].filter((part) => part !== '').join(' · '),
    )

    const labelBox = el('span', 'ai-quota-pop-label')
    const periodEl = el('span', 'ai-quota-pop-period ui-ellipsis', label)
    const pctEl = el('span', 'ai-quota-pop-pct', remainingText)
    labelBox.append(periodEl, pctEl)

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
