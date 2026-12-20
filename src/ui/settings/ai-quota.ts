/**
 * **设置 · AI · 额度**：按当前模型配置逐条读取并展示实际额度。
 *
 * 只画读回来的事实：有窗口就画周期、已用/剩余百分比与重置时间；不支持、失败、
 * 账户在读取期间变化都只显示一句说明，不补 0% 或猜测的重置时间。
 * 每次刷新先落回「读取中」，旧账户的窗口不会在切换账户时残留。
 */
import { agentDefinition } from '../../core/ai/agents.ts'
import { isAiConfigEnabled, type AiConfig, type AiPrefs } from '../../core/ai/config.ts'
import {
  quotaDurationParts,
  quotaNoticeMsgId,
  quotaPeriodOf,
  quotaResetCountdown,
  type QuotaPeriod,
  type QuotaSnapshot,
  type QuotaWindow,
  type QuotaWindowKind,
} from '../../core/ai/quota.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { configTitle } from './ai-providers.ts'

export interface AiQuotaDeps {
  ai: () => AiPrefs
  readQuota?: (cfg: AiConfig) => Promise<QuotaSnapshot>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

interface QuotaCardRefs {
  cfgId: string
  targetKey: string
  card: HTMLElement
  subtitle: HTMLElement
  refreshBtn: HTMLButtonElement
  body: HTMLElement
  meta: HTMLElement
}

interface QuotaCardState {
  phase: 'loading' | 'done'
  targetKey: string
  snapshot?: QuotaSnapshot
}

function unavailableSnapshot(): QuotaSnapshot {
  return {
    checkedAt: new Date().toISOString(),
    windows: [],
    unavailable: { reason: 'unsupported', code: 'no-bridge' },
  }
}

const PERIOD_KEYS: Record<QuotaPeriod['unit'], 'ui.ai.quota.period.minutes' | 'ui.ai.quota.period.hours' | 'ui.ai.quota.period.days'> = {
  minutes: 'ui.ai.quota.period.minutes',
  hours: 'ui.ai.quota.period.hours',
  days: 'ui.ai.quota.period.days',
}

const KIND_KEYS: Record<QuotaWindowKind, 'ui.ai.quota.kind.session' | 'ui.ai.quota.kind.weekly' | 'ui.ai.quota.kind.monthly' | 'ui.ai.quota.kind.other'> = {
  session: 'ui.ai.quota.kind.session',
  weekly: 'ui.ai.quota.kind.weekly',
  monthly: 'ui.ai.quota.kind.monthly',
  other: 'ui.ai.quota.kind.other',
}

function formatPercent(value: number): string {
  const clamped = Math.max(0, Math.min(100, value))
  const rounded = Math.round(clamped * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function formatLocalTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString()
}

function formatDurationMs(ms: number): string {
  const parts = quotaDurationParts(ms)
  if (parts.days > 0) {
    return t('ui.ai.quota.dur.daysHours', {
      days: String(parts.days),
      hours: String(parts.hours),
    })
  }
  if (parts.hours > 0) {
    return t('ui.ai.quota.dur.hoursMinutes', {
      hours: String(parts.hours),
      minutes: String(parts.minutes),
    })
  }
  return t('ui.ai.quota.dur.minutes', { minutes: String(Math.max(1, parts.minutes)) })
}

function windowLabel(window: QuotaWindow): string {
  const period = quotaPeriodOf(window)
  const base =
    'unit' in period
      ? t(PERIOD_KEYS[period.unit], { n: String(period.value) })
      : t(KIND_KEYS[period.kind])
  return window.scope ? `${window.scope} · ${base}` : base
}

function resetText(window: QuotaWindow, nowMs: number): string {
  if (!window.resetsAt) return ''
  const local = formatLocalTime(window.resetsAt)
  if (local === '') return ''
  const countdown = quotaResetCountdown(window.resetsAt, nowMs)
  if (!countdown) return t('ui.ai.quota.resetAt', { time: local })
  if (countdown.kind === 'now') {
    return `${t('ui.ai.quota.resetAt', { time: local })} · ${t('ui.ai.quota.resetNow')}`
  }
  if (countdown.kind === 'soon') {
    return `${t('ui.ai.quota.resetAt', { time: local })} · ${t('ui.ai.quota.resetSoon')}`
  }
  return t('ui.ai.quota.resetAtIn', { time: local, duration: formatDurationMs(countdown.ms) })
}

export class AiQuotaView {
  private readonly deps: AiQuotaDeps
  private host: HTMLElement | null = null
  private headStatus: HTMLElement | null = null
  private readonly cards = new Map<string, QuotaCardRefs>()
  private readonly states = new Map<string, QuotaCardState>()
  private readonly requestSeq = new Map<string, number>()
  private generation = 0
  private disposed = false

  constructor(deps: AiQuotaDeps) {
    this.deps = deps
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.generation += 1
    const gen = this.generation
    this.cards.clear()
    this.states.clear()
    this.build()
    if (this.configs().length > 0) void this.refreshAll(gen)
  }

  dispose(): void {
    this.disposed = true
    this.generation += 1
    this.host = null
    this.headStatus = null
    this.cards.clear()
    this.states.clear()
  }

  private configs(): readonly AiConfig[] {
    return this.deps.ai().configs
  }

  private targetKeyOf(cfg: AiConfig): string {
    const command = cfg.agent ? (this.deps.ai().cliAgents?.[cfg.agent]?.command?.trim() ?? '') : ''
    return `${cfg.id}\0${cfg.agent ?? 'http'}\0${cfg.agent ? command : cfg.baseUrl}`
  }

  private setHeadStatus(text: string | null): void {
    const el = this.headStatus
    if (!el) return
    if (text === null || text === '') {
      el.hidden = true
      el.textContent = ''
      return
    }
    el.hidden = false
    el.textContent = text
  }

  private build(): void {
    const host = this.host
    if (!host) return
    const wrap = document.createElement('div')
    wrap.className = 'ai-quota'
    wrap.dataset.aiQuota = ''

    const head = document.createElement('div')
    head.className = 'ai-quota-head'
    const intro = document.createElement('div')
    intro.className = 'ai-quota-intro'
    const title = document.createElement('h3')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.quota.title')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.quota.hint')
    intro.append(title, hint)

    const refreshAll = document.createElement('button')
    refreshAll.type = 'button'
    refreshAll.className = 'ui-btn ai-quota-refresh'
    refreshAll.dataset.aiQuotaRefreshAll = ''
    const refreshIcon = document.createElement('span')
    refreshIcon.className = 'ai-quota-btn-icon'
    renderIcon(refreshIcon, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refreshAll.append(refreshIcon, document.createTextNode(t('ui.ai.quota.refreshAll')))
    refreshAll.addEventListener('click', () => {
      void this.refreshAll(this.generation)
    })
    head.append(intro, refreshAll)

    const headStatus = document.createElement('p')
    headStatus.className = 'settings-hint ai-quota-head-status'
    headStatus.dataset.aiQuotaStatus = ''
    headStatus.setAttribute('role', 'status')
    headStatus.setAttribute('aria-live', 'polite')
    headStatus.hidden = true
    this.headStatus = headStatus

    const list = document.createElement('div')
    list.className = 'ai-quota-list'
    list.dataset.aiQuotaList = ''

    const configs = this.configs()
    if (configs.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint ai-quota-empty'
      empty.textContent = t('ui.ai.quota.empty')
      wrap.append(head, headStatus, empty)
      host.replaceChildren(wrap)
      return
    }
    for (const cfg of configs) list.append(this.buildCard(cfg))
    wrap.append(head, headStatus, list)
    host.replaceChildren(wrap)
    for (const cfg of configs) {
      const refs = this.cards.get(cfg.id)
      if (refs) this.paintCard(refs, cfg)
    }
  }

  private buildCard(cfg: AiConfig): HTMLElement {
    const card = document.createElement('article')
    card.className = 'ai-quota-card'
    card.dataset.aiQuotaCard = cfg.id

    const cardHead = document.createElement('div')
    cardHead.className = 'ai-quota-card-head'
    const info = document.createElement('div')
    info.className = 'ai-quota-card-info'
    const nameRow = document.createElement('div')
    nameRow.className = 'ai-quota-name-row'
    const name = document.createElement('h4')
    name.className = 'ai-quota-name'
    name.textContent = configTitle(cfg)
    const badge = document.createElement('span')
    badge.className = 'ai-quota-badge'
    badge.textContent = cfg.agent ? agentDefinition(cfg.agent).name : t('ui.ai.tab.providers')
    nameRow.append(name, badge)
    if (!isAiConfigEnabled(cfg)) {
      const disabled = document.createElement('span')
      disabled.className = 'ai-quota-badge ai-quota-badge--muted'
      disabled.textContent = t('ui.ai.providerDisabled')
      nameRow.append(disabled)
    }
    const subtitle = document.createElement('p')
    subtitle.className = 'settings-hint ai-quota-subtitle'
    subtitle.textContent = cfg.agent ? agentDefinition(cfg.agent).command : cfg.baseUrl
    info.append(nameRow, subtitle)

    const refreshBtn = document.createElement('button')
    refreshBtn.type = 'button'
    refreshBtn.className = 'ui-btn ai-quota-card-refresh'
    refreshBtn.dataset.aiQuotaRefresh = cfg.id
    refreshBtn.setAttribute('aria-label', t('ui.ai.quota.refreshAria', { name: configTitle(cfg) }))
    const btnIcon = document.createElement('span')
    btnIcon.className = 'ai-quota-btn-icon'
    renderIcon(btnIcon, 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refreshBtn.append(btnIcon, document.createTextNode(t('ui.ai.quota.refresh')))
    refreshBtn.addEventListener('click', () => {
      const current = this.configs().find((c) => c.id === cfg.id)
      if (!current) return
      void this.loadConfig(current, this.generation)
    })
    cardHead.append(info, refreshBtn)

    const body = document.createElement('div')
    body.className = 'ai-quota-body'
    body.dataset.aiQuotaBody = cfg.id
    const meta = document.createElement('p')
    meta.className = 'settings-hint ai-quota-meta'
    meta.dataset.aiQuotaMeta = cfg.id
    meta.hidden = true

    card.append(cardHead, body, meta)
    const refs: QuotaCardRefs = {
      cfgId: cfg.id,
      targetKey: this.targetKeyOf(cfg),
      card,
      subtitle,
      refreshBtn,
      body,
      meta,
    }
    this.cards.set(cfg.id, refs)
    return card
  }

  private async refreshAll(gen: number): Promise<void> {
    if (this.disposed) return
    const configs = this.configs()
    if (configs.length === 0) return
    this.setHeadStatus(null)
    await Promise.all(configs.map((cfg) => this.loadConfig(cfg, gen)))
  }

  private async loadConfig(cfg: AiConfig, gen: number): Promise<void> {
    if (this.disposed || gen !== this.generation) return
    const refs = this.cards.get(cfg.id)
    if (!refs) return
    const targetKey = this.targetKeyOf(cfg)
    refs.targetKey = targetKey
    const seq = (this.requestSeq.get(cfg.id) ?? 0) + 1
    this.requestSeq.set(cfg.id, seq)
    this.states.set(cfg.id, { phase: 'loading', targetKey })
    this.paintCard(refs, cfg)
    const read = this.deps.readQuota
    let snapshot: QuotaSnapshot
    try {
      snapshot = read ? await read(cfg) : unavailableSnapshot()
    } catch {
      snapshot = {
        checkedAt: new Date().toISOString(),
        windows: [],
        unavailable: { reason: 'probeFailed', code: 'unexpected' },
      }
    }
    if (this.disposed || gen !== this.generation) return
    if (this.requestSeq.get(cfg.id) !== seq) return
    const current = this.configs().find((c) => c.id === cfg.id)
    if (!current || this.targetKeyOf(current) !== targetKey) return
    this.states.set(cfg.id, { phase: 'done', targetKey, snapshot })
    const currentRefs = this.cards.get(cfg.id)
    if (currentRefs && currentRefs.targetKey === targetKey) this.paintCard(currentRefs, current)
  }

  private paintCard(refs: QuotaCardRefs, cfg: AiConfig): void {
    const targetKey = this.targetKeyOf(cfg)
    refs.subtitle.textContent = cfg.agent ? agentDefinition(cfg.agent).command : cfg.baseUrl
    const state = this.states.get(cfg.id)
    const active = state && state.targetKey === targetKey ? state : null
    refs.body.replaceChildren()
    refs.meta.replaceChildren()
    refs.meta.hidden = true
    if (!active) {
      refs.refreshBtn.disabled = false
      delete refs.refreshBtn.dataset.busy
      return
    }
    if (active.phase === 'loading') {
      refs.refreshBtn.disabled = true
      refs.refreshBtn.dataset.busy = '1'
      const loading = document.createElement('p')
      loading.className = 'settings-hint ai-quota-state'
      loading.dataset.aiQuotaState = 'loading'
      loading.textContent = t('ui.ai.quota.loading')
      refs.body.append(loading)
      return
    }
    refs.refreshBtn.disabled = false
    delete refs.refreshBtn.dataset.busy
    const snapshot = active.snapshot
    if (!snapshot) return

    const accountLine = this.accountLine(snapshot)
    if (accountLine) refs.body.append(accountLine)

    const notice = quotaNoticeMsgId(snapshot)
    if (notice !== null) {
      const note = document.createElement('p')
      note.className = 'settings-hint ai-quota-state'
      note.dataset.aiQuotaState = 'unavailable'
      note.textContent = t(notice)
      refs.body.append(note)
    } else {
      const windows = document.createElement('div')
      windows.className = 'ai-quota-windows'
      const now = Date.now()
      for (const window of snapshot.windows) windows.append(this.windowRow(window, now))
      refs.body.append(windows)
    }

    const checkedAt = formatLocalTime(snapshot.checkedAt)
    if (checkedAt !== '') {
      refs.meta.hidden = false
      refs.meta.textContent = t('ui.ai.quota.checkedAt', { time: checkedAt })
    }
  }

  private accountLine(snapshot: QuotaSnapshot): HTMLElement | null {
    const account = snapshot.account
    if (!account) return null
    const parts: string[] = []
    const primary = account.label ?? account.email
    if (primary) parts.push(primary)
    else if (account.workspaceId) {
      parts.push(t('ui.ai.quota.workspace', { id: account.workspaceId.slice(0, 8) }))
    }
    if (account.plan) parts.push(account.plan)
    if (parts.length === 0) return null
    const line = document.createElement('p')
    line.className = 'ai-quota-account'
    line.dataset.aiQuotaAccount = ''
    line.textContent = parts.join(' · ')
    return line
  }

  private windowRow(window: QuotaWindow, nowMs: number): HTMLElement {
    const row = document.createElement('div')
    row.className = 'ai-quota-window'
    row.dataset.aiQuotaWindow = window.id
    const label = windowLabel(window)
    const used = formatPercent(window.usedPercent)
    const remaining = formatPercent(100 - window.usedPercent)
    const percentageText = t('ui.ai.quota.usedRemaining', { used, remaining })

    const head = document.createElement('div')
    head.className = 'ai-quota-window-head'
    const labelEl = document.createElement('span')
    labelEl.className = 'ai-quota-window-label'
    labelEl.textContent = label
    const pctEl = document.createElement('span')
    pctEl.className = 'ai-quota-window-pct'
    pctEl.textContent = percentageText
    head.append(labelEl, pctEl)

    const bar = document.createElement('div')
    bar.className = 'ai-quota-bar'
    bar.setAttribute('role', 'progressbar')
    bar.setAttribute('aria-valuemin', '0')
    bar.setAttribute('aria-valuemax', '100')
    bar.setAttribute('aria-valuenow', used)
    bar.setAttribute('aria-label', `${label} · ${percentageText}`)
    const fill = document.createElement('span')
    fill.className = 'ai-quota-fill'
    fill.style.width = `${Math.max(0, Math.min(100, window.usedPercent))}%`
    bar.append(fill)

    row.append(head, bar)
    const reset = resetText(window, nowMs)
    if (reset !== '') {
      const resetEl = document.createElement('span')
      resetEl.className = 'ai-quota-reset'
      resetEl.textContent = reset
      row.append(resetEl)
    }
    return row
  }
}
