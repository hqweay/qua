/**
 * 助手居中总览弹窗内的 Token 用量面板（对照 T3 Code UsagePage 核心交互）。
 *
 * 严格遵循语义不变量：
 * - 缓存与推理是包含项，不重复累加；
 * - 未提供字段显示 `—` / `未提供`，绝不伪造 `0` 或估算费用；
 * - `context`（上下文窗口占用）单独展示，绝不累加进总量；
 * - 明确区分「仅主会话」与「含子任务（已含子用量）」。
 */
import {
  aggregateTokenUsage,
  computeDetailTotal,
  formatReportedUsd,
  formatTokenCount,
  formatTokenExact,
  splitOutputUsage,
  type TokenUsageProvider,
  type TokenUsageRecord,
  type TokenUsageSummaryTotals,
} from '../../core/ai/token-usage.ts'
import { t } from '../../core/infra/msg.ts'

export interface AssistantUsagePanelDeps {
  libraryId: () => string
  sessionId: () => string | null
  listUsage: (libraryId: string) => Promise<readonly TokenUsageRecord[]>
  clearUsage?: (libraryId: string) => Promise<unknown>
}

type UsageViewMode = 'session' | 'time' | 'model'
type UsageWindow = 7 | 30 | 0

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = cls
  if (text !== '') node.textContent = text
  return node
}

function ratioPct(part: number, whole: number): string {
  if (!(whole > 0) || !(part > 0)) return '0%'
  return `${Math.min(100, (part / whole) * 100).toFixed(2)}%`
}

function formatTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString().slice(5, 16).replace('T', ' ')
  }
}

export class AssistantUsagePanel {
  readonly element: HTMLDivElement
  private readonly deps: AssistantUsagePanelDeps
  private records: TokenUsageRecord[] = []
  private loading = false
  private failed = false
  private loaded = false
  private loadSeq = 0
  private view: UsageViewMode = 'session'
  private windowDays: UsageWindow = 7
  private providerFilter: TokenUsageProvider | null = null
  private includeChildren = true

  constructor(deps: AssistantUsagePanelDeps) {
    this.deps = deps
    this.element = el('div', 'ai-usage-panel')
    this.element.dataset.aiUsagePanel = ''
  }

  ensureLoaded(): void {
    if (!this.loaded && !this.loading) void this.refresh()
    else this.paint()
  }

  async refresh(): Promise<void> {
    const seq = ++this.loadSeq
    const lib = this.deps.libraryId().trim()
    this.loading = true
    this.failed = false
    this.paint()
    if (lib === '') {
      this.records = []
      this.loading = false
      this.loaded = true
      this.paint()
      return
    }
    try {
      const next = await this.deps.listUsage(lib)
      if (seq !== this.loadSeq) return
      this.records = [...next]
      this.loaded = true
    } catch {
      if (seq !== this.loadSeq) return
      this.failed = true
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false
        this.paint()
      }
    }
  }

  private paint(): void {
    this.element.replaceChildren()
    if (this.loading && !this.loaded) {
      this.element.append(el('p', 'ai-usage-empty', t('ui.ai.assistant.usage.loading')))
      return
    }
    if (this.failed) {
      this.element.append(el('p', 'ai-usage-empty', t('ui.ai.assistant.usage.error')))
      return
    }
    const lib = this.deps.libraryId().trim()
    const agg = aggregateTokenUsage(this.records, {
      libraryId: lib,
      sessionId: this.deps.sessionId(),
      windowDays: this.windowDays > 0 ? this.windowDays : null,
      providerFilter: this.providerFilter,
    })

    // 工具栏：视图切换 + 时间窗 + 来源筛选 + 清空
    const toolbar = el('div', 'ai-usage-toolbar')
    const viewSeg = el('div', 'ai-usage-seg')
    for (const [mode, labelId] of [
      ['session', 'ui.ai.assistant.usage.view.session'],
      ['time', 'ui.ai.assistant.usage.view.time'],
      ['model', 'ui.ai.assistant.usage.view.model'],
    ] as const) {
      const btn = el('button', 'ai-usage-seg-btn', t(labelId))
      btn.type = 'button'
      btn.dataset.usageView = mode
      btn.setAttribute('aria-pressed', String(this.view === mode))
      btn.addEventListener('click', () => {
        this.view = mode
        this.paint()
      })
      viewSeg.append(btn)
    }
    toolbar.append(viewSeg)

    if (this.view !== 'session') {
      const winSeg = el('div', 'ai-usage-seg')
      for (const [days, labelId] of [
        [7, 'ui.ai.assistant.usage.window.7d'],
        [30, 'ui.ai.assistant.usage.window.30d'],
        [0, 'ui.ai.assistant.usage.window.all'],
      ] as const) {
        const btn = el('button', 'ai-usage-seg-btn', t(labelId))
        btn.type = 'button'
        btn.dataset.usageWindow = String(days)
        btn.setAttribute('aria-pressed', String(this.windowDays === days))
        btn.addEventListener('click', () => {
          this.windowDays = days
          this.paint()
        })
        winSeg.append(btn)
      }
      toolbar.append(winSeg)
    } else {
      const scopeSeg = el('div', 'ai-usage-seg')
      for (const [combined, labelId] of [
        [false, 'ui.ai.assistant.usage.scope.self'],
        [true, 'ui.ai.assistant.usage.scope.combined'],
      ] as const) {
        const btn = el('button', 'ai-usage-seg-btn', t(labelId))
        btn.type = 'button'
        btn.dataset.usageScope = combined ? 'combined' : 'self'
        btn.setAttribute('aria-pressed', String(this.includeChildren === combined))
        btn.addEventListener('click', () => {
          this.includeChildren = combined
          this.paint()
        })
        scopeSeg.append(btn)
      }
      toolbar.append(scopeSeg)
    }

    const filters = el('div', 'ai-usage-filters')
    if (agg.availableProviders.length > 1) {
      const allBtn = el('button', 'ai-usage-chip', t('ui.ai.assistant.usage.provider.all'))
      allBtn.type = 'button'
      allBtn.setAttribute('aria-pressed', String(this.providerFilter === null))
      allBtn.addEventListener('click', () => {
        this.providerFilter = null
        this.paint()
      })
      filters.append(allBtn)
      for (const provider of agg.availableProviders) {
        const chip = el('button', 'ai-usage-chip', provider)
        chip.type = 'button'
        chip.dataset.usageProvider = provider
        chip.setAttribute('aria-pressed', String(this.providerFilter === provider))
        chip.addEventListener('click', () => {
          this.providerFilter = this.providerFilter === provider ? null : provider
          this.paint()
        })
        filters.append(chip)
      }
    }
    if (this.deps.clearUsage && this.records.length > 0 && lib !== '') {
      const clearBtn = el('button', 'ai-usage-clear', t('ui.ai.assistant.usage.clear'))
      clearBtn.type = 'button'
      clearBtn.dataset.tip = t('ui.ai.assistant.usage.clearConfirm')
      clearBtn.addEventListener('click', () => {
        void Promise.resolve(this.deps.clearUsage?.(lib)).then(() => this.refresh())
      })
      filters.append(clearBtn)
    }
    if (filters.childElementCount > 0) toolbar.append(filters)
    this.element.append(toolbar)

    const activeTotals = this.view === 'session'
      ? (this.includeChildren ? agg.session.combined : agg.session.self)
      : agg.overall
    const activeContext = this.view === 'session' ? agg.session.latestContext : agg.latestContext

    // KPI 卡片行
    this.element.append(this.buildKpis(activeTotals, activeContext))

    // 状态与无双算说明
    const note = el('p', 'ai-usage-note')
    if (activeTotals.includesChildren) {
      const childBadge = el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.includesChildren'))
      childBadge.dataset.tone = 'accent'
      childBadge.dataset.usageIncludesChildren = '1'
      note.append(childBadge)
    }
    if (activeTotals.childRuns > 0 && activeTotals.includesChildren) {
      note.append(el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.childRuns', { count: activeTotals.childRuns })))
    }
    if (activeTotals.partialRuns > 0) {
      const partialBadge = el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.partialRuns', { count: activeTotals.partialRuns }))
      partialBadge.dataset.tone = 'warn'
      note.append(partialBadge)
    }
    if (activeTotals.unavailableRuns > 0) {
      const unavailBadge = el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.unavailableRuns', { count: activeTotals.unavailableRuns }))
      unavailBadge.dataset.tone = 'warn'
      note.append(unavailBadge)
    }
    note.append(el('span', '', t('ui.ai.assistant.usage.noDoubleCount')))
    this.element.append(note)

    // 分项比例条（T3 ShareBar）
    const shareBar = this.buildShareBar(activeTotals)
    if (shareBar) this.element.append(shareBar)

    if (this.view === 'session') {
      this.element.append(this.buildSessionView(agg.session.records, agg.session.sessionId))
    } else if (this.view === 'time') {
      this.element.append(this.buildTimeView(agg.byDay))
    } else {
      this.element.append(this.buildModelView(agg.byModel))
    }
  }

  private buildKpis(
    totals: TokenUsageSummaryTotals,
    context: { used: number; size?: number } | null,
  ): HTMLElement {
    const grid = el('div', 'ai-usage-kpis')
    const addKpi = (
      label: string,
      value: string,
      sub: string,
      tip: string,
      kind = '',
    ): void => {
      const card = el('div', 'ai-usage-kpi')
      if (kind !== '') card.dataset.kind = kind
      if (tip !== '') card.dataset.tip = tip
      card.append(
        el('span', 'ai-usage-kpi-label ui-ellipsis', label),
        el('span', 'ai-usage-kpi-value', value),
        el('span', 'ai-usage-kpi-sub', sub),
      )
      grid.append(card)
    }

    const totalRuns = totals.completeRuns + totals.partialRuns + totals.unavailableRuns
    addKpi(
      totals.includesChildren
        ? `${t('ui.ai.assistant.usage.total')} · ${t('ui.ai.assistant.usage.includesChildren')}`
        : t('ui.ai.assistant.usage.total'),
      totals.totalTokens !== undefined ? formatTokenCount(totals.totalTokens) : t('ui.ai.assistant.usage.notProvided'),
      t('ui.ai.assistant.usage.runs', { count: totalRuns }),
      totals.totalTokens !== undefined ? formatTokenExact(totals.totalTokens) : '',
      'total',
    )
    addKpi(
      t('ui.ai.assistant.usage.uncachedInput'),
      formatTokenCount(totals.uncachedInputTokens),
      totals.uncachedInputTokens === undefined ? t('ui.ai.assistant.usage.notProvided') : `${t('ui.ai.assistant.usage.input')} ${formatTokenCount(totals.inputTokens)}`,
      formatTokenExact(totals.uncachedInputTokens),
    )
    addKpi(
      t('ui.ai.assistant.usage.cacheRead'),
      formatTokenCount(totals.cachedInputTokens),
      totals.cachedInputTokens === undefined
        ? t('ui.ai.assistant.usage.notProvided')
        : totals.inputTokens && totals.inputTokens > 0
          ? `${t('ui.ai.assistant.usage.cacheHit')} ${Math.round((totals.cachedInputTokens / totals.inputTokens) * 100)}%`
          : '',
      formatTokenExact(totals.cachedInputTokens),
    )
    addKpi(
      t('ui.ai.assistant.usage.cacheWrite'),
      formatTokenCount(totals.cacheCreationTokens),
      totals.cacheCreationTokens === undefined ? t('ui.ai.assistant.usage.notProvided') : '',
      formatTokenExact(totals.cacheCreationTokens),
    )
    addKpi(
      t('ui.ai.assistant.usage.output'),
      formatTokenCount(totals.outputTokens),
      totals.reasoningTokens !== undefined
        ? `${t('ui.ai.assistant.usage.reasoning')} ${formatTokenCount(totals.reasoningTokens)}`
        : totals.outputTokens === undefined ? t('ui.ai.assistant.usage.notProvided') : '',
      formatTokenExact(totals.outputTokens),
    )
    addKpi(
      t('ui.ai.assistant.usage.context'),
      context ? (context.size ? `${formatTokenCount(context.used)} / ${formatTokenCount(context.size)}` : formatTokenCount(context.used)) : t('ui.ai.assistant.usage.notProvided'),
      t('ui.ai.assistant.usage.contextHint'),
      context ? `${formatTokenExact(context.used)}${context.size ? ` / ${formatTokenExact(context.size)}` : ''}` : '',
      'context',
    )
    if (totals.reportedCostUsd !== undefined) {
      addKpi(
        t('ui.ai.assistant.usage.reportedCost'),
        formatReportedUsd(totals.reportedCostUsd),
        t('ui.ai.assistant.usage.noCost'),
        '',
        'cost',
      )
    }
    return grid
  }

  private buildShareBar(totals: TokenUsageSummaryTotals): HTMLElement | null {
    const { reasoning, otherOutput } = splitOutputUsage({
      outputTokens: totals.outputTokens,
      reasoningTokens: totals.reasoningTokens,
    })
    const segments: { key: string; label: string; value: number }[] = [
      { key: 'input', label: t('ui.ai.assistant.usage.uncachedInput'), value: totals.uncachedInputTokens ?? 0 },
      { key: 'cacheRead', label: t('ui.ai.assistant.usage.cacheRead'), value: totals.cachedInputTokens ?? 0 },
      { key: 'cacheWrite', label: t('ui.ai.assistant.usage.cacheWrite'), value: totals.cacheCreationTokens ?? 0 },
      { key: 'reasoning', label: t('ui.ai.assistant.usage.reasoning'), value: reasoning ?? 0 },
      { key: 'otherOutput', label: t('ui.ai.assistant.usage.otherOutput'), value: otherOutput ?? 0 },
    ]
    const sum = segments.reduce((acc, s) => acc + s.value, 0)
    if (!(sum > 0)) return null
    const wrap = el('div', 'ai-usage-share')
    const bar = el('div', 'ai-usage-share-bar')
    const legend = el('div', 'ai-usage-share-legend')
    for (const seg of segments) {
      if (seg.value <= 0) continue
      const piece = el('div', 'ai-usage-share-seg')
      piece.dataset.seg = seg.key
      piece.style.width = ratioPct(seg.value, sum)
      piece.dataset.tip = `${seg.label}: ${formatTokenExact(seg.value)}`
      bar.append(piece)

      const item = el('span', 'ai-usage-legend-item')
      const swatch = el('span', 'ai-usage-swatch')
      swatch.dataset.seg = seg.key
      item.append(swatch, el('span', '', `${seg.label} ${formatTokenCount(seg.value)}`))
      legend.append(item)
    }
    wrap.append(bar, legend)
    return wrap
  }

  private buildSessionView(records: readonly TokenUsageRecord[], sessionId: string | null): HTMLElement {
    const visible = this.includeChildren
      ? records
      : records.filter(r => r.origin !== 'delegated' && (r.sessionId === sessionId || r.parentSessionId !== sessionId))
    if (visible.length === 0) {
      return el('p', 'ai-usage-empty', t('ui.ai.assistant.usage.emptySession'))
    }
    const list = el('div', 'ai-usage-turns')
    for (const rec of visible) {
      const row = el('div', 'ai-usage-turn')
      row.dataset.usageRole = rec.origin
      row.dataset.usageSemantics = rec.semantics
      row.dataset.usageStatus = rec.status
      row.dataset.tip = `${rec.runId} · ${rec.source}`

      const meta = el('div', 'ai-usage-turn-meta')
      meta.append(
        el('span', 'ai-usage-model-name ui-ellipsis', rec.model ?? rec.provider),
        el('span', 'ai-usage-model-sub', `${rec.provider} · ${formatTime(rec.timestampMs)}`),
      )
      const badges = el('div', 'ai-usage-turn-badges')
      const roleLabel = rec.origin === 'delegated'
        ? t('ui.ai.assistant.usage.role.delegated')
        : rec.origin === 'continuation'
          ? t('ui.ai.assistant.usage.role.continuation')
          : t('ui.ai.assistant.usage.role.main')
      const semLabel = rec.semantics === 'snapshot'
        ? t('ui.ai.assistant.usage.semantics.snapshot')
        : rec.semantics === 'context'
          ? t('ui.ai.assistant.usage.semantics.context')
          : t('ui.ai.assistant.usage.semantics.turn')
      const roleBadge = el('span', 'ai-usage-badge', roleLabel)
      if (rec.origin === 'delegated') roleBadge.dataset.tone = 'accent'
      badges.append(roleBadge, el('span', 'ai-usage-badge', semLabel))
      if (rec.status === 'partial') {
        const b = el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.partial'))
        b.dataset.tone = 'warn'
        badges.append(b)
      } else if (rec.status === 'unavailable') {
        const b = el('span', 'ai-usage-badge', t('ui.ai.assistant.usage.notProvided'))
        b.dataset.tone = 'warn'
        badges.append(b)
      }

      const detail = el('span', 'ai-usage-turn-detail')
      if (rec.semantics === 'context' && rec.context) {
        detail.textContent = rec.context.size
          ? `${formatTokenCount(rec.context.used)} / ${formatTokenCount(rec.context.size)}`
          : formatTokenCount(rec.context.used)
      } else if (rec.status === 'unavailable') {
        detail.textContent = t('ui.ai.assistant.usage.notProvided')
      } else {
        const parts: string[] = []
        if (rec.tokens.uncachedInputTokens !== undefined) parts.push(`${t('ui.ai.assistant.usage.input')} ${formatTokenCount(rec.tokens.uncachedInputTokens)}`)
        if (rec.tokens.cachedInputTokens !== undefined) parts.push(`${t('ui.ai.assistant.usage.cacheRead')} ${formatTokenCount(rec.tokens.cachedInputTokens)}`)
        if (rec.tokens.outputTokens !== undefined) parts.push(`${t('ui.ai.assistant.usage.output')} ${formatTokenCount(rec.tokens.outputTokens)}`)
        if (rec.tokens.reasoningTokens !== undefined) parts.push(`${t('ui.ai.assistant.usage.reasoning')} ${formatTokenCount(rec.tokens.reasoningTokens)}`)
        detail.textContent = parts.join(' · ')
      }

      const totalVal = rec.semantics === 'context'
        ? t('ui.ai.assistant.usage.semantics.context')
        : formatTokenCount(computeDetailTotal(rec.tokens))
      const totalEl = el('span', 'ai-usage-turn-total', totalVal)
      row.append(meta, badges, detail, totalEl)
      list.append(row)
    }
    return list
  }

  private buildTimeView(days: ReturnType<typeof aggregateTokenUsage>['byDay']): HTMLElement {
    if (days.length === 0) {
      return el('p', 'ai-usage-empty', t('ui.ai.assistant.usage.empty'))
    }
    const maxVal = Math.max(1, ...days.map(d => d.totalTokens ?? 0))
    const list = el('div', 'ai-usage-bars')
    for (const day of days) {
      const row = el('div', 'ai-usage-day-row')
      row.dataset.usageDay = day.day
      const track = el('div', 'ai-usage-day-track')
      const { reasoning, otherOutput } = splitOutputUsage({
        outputTokens: day.outputTokens,
        reasoningTokens: day.reasoningTokens,
      })
      for (const [key, val] of [
        ['input', day.uncachedInputTokens ?? 0],
        ['cacheRead', day.cachedInputTokens ?? 0],
        ['cacheWrite', day.cacheCreationTokens ?? 0],
        ['reasoning', reasoning ?? 0],
        ['otherOutput', otherOutput ?? 0],
      ] as const) {
        if (val <= 0) continue
        const seg = el('div', 'ai-usage-share-seg')
        seg.dataset.seg = key
        seg.style.width = ratioPct(val, maxVal)
        track.append(seg)
      }
      const valText = day.totalTokens !== undefined ? formatTokenCount(day.totalTokens) : t('ui.ai.assistant.usage.notProvided')
      row.dataset.tip = `${day.day} · ${t('ui.ai.assistant.usage.runs', { count: day.runs })}${day.unavailableRuns > 0 ? ` · ${t('ui.ai.assistant.usage.unavailableRuns', { count: day.unavailableRuns })}` : ''}`
      row.append(
        el('span', '', day.day),
        track,
        el('span', 'ai-usage-day-val', valText),
      )
      list.append(row)
    }
    return list
  }

  private buildModelView(models: ReturnType<typeof aggregateTokenUsage>['byModel']): HTMLElement {
    if (models.length === 0) {
      return el('p', 'ai-usage-empty', t('ui.ai.assistant.usage.empty'))
    }
    const table = el('div', 'ai-usage-table')
    const head = el('div', 'ai-usage-table-head')
    head.append(
      el('span', '', t('ui.ai.assistant.usage.col.model')),
      el('span', 'ai-usage-num', t('ui.ai.assistant.usage.col.runs')),
      el('span', 'ai-usage-num', t('ui.ai.assistant.usage.col.input')),
      el('span', 'ai-usage-num', t('ui.ai.assistant.usage.col.cache')),
      el('span', 'ai-usage-num', t('ui.ai.assistant.usage.col.output')),
      el('span', 'ai-usage-num', t('ui.ai.assistant.usage.col.total')),
    )
    table.append(head)
    for (const m of models) {
      const row = el('div', 'ai-usage-table-row')
      row.dataset.usageModel = m.model
      const modelCell = el('div', 'ai-usage-model-cell')
      modelCell.append(
        el('span', 'ai-usage-model-name ui-ellipsis', m.model),
        el('span', 'ai-usage-model-sub', [
          m.provider,
          m.tokenShare !== null ? `${t('ui.ai.assistant.usage.share')} ${Math.round(m.tokenShare * 100)}%` : '',
          m.cacheHitRate !== null ? `${t('ui.ai.assistant.usage.cacheHit')} ${Math.round(m.cacheHitRate * 100)}%` : '',
        ].filter(Boolean).join(' · ')),
      )
      row.append(
        modelCell,
        el('span', 'ai-usage-num', String(m.runs)),
        el('span', 'ai-usage-num', formatTokenCount(m.totals.uncachedInputTokens)),
        el('span', 'ai-usage-num', `${formatTokenCount(m.totals.cachedInputTokens)} / ${formatTokenCount(m.totals.cacheCreationTokens)}`),
        el('span', 'ai-usage-num', `${formatTokenCount(m.totals.outputTokens)} / ${formatTokenCount(m.totals.reasoningTokens)}`),
        el('span', 'ai-usage-num', m.totals.totalTokens !== undefined ? formatTokenCount(m.totals.totalTokens) : t('ui.ai.assistant.usage.notProvided')),
      )
      table.append(row)
    }
    return table
  }
}
