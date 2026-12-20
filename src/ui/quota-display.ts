/**
 * **额度展示的共享格式化与进度条**：设置页额度卡片与助手额度弹窗共用。
 *
 * 纯文本部分按 i18n；进度条只接收百分比并夹在 0..100。弹窗的紧凑倒计时与
 * 悬停精确时间也在这里，避免两处各算一遍时长/重置文案。
 */
import { quotaDurationParts, quotaPeriodOf, quotaResetCountdown, type QuotaWindow } from '../core/ai/quota.ts'
import { t } from '../core/infra/msg.ts'

const PERIOD_KEYS = {
  minutes: 'ui.ai.quota.period.minutes',
  hours: 'ui.ai.quota.period.hours',
  days: 'ui.ai.quota.period.days',
} as const

const KIND_KEYS = {
  session: 'ui.ai.quota.kind.session',
  weekly: 'ui.ai.quota.kind.weekly',
  monthly: 'ui.ai.quota.kind.monthly',
  other: 'ui.ai.quota.kind.other',
} as const

export function formatQuotaPercent(value: number): string {
  const clamped = Math.max(0, Math.min(100, value))
  const rounded = Math.round(clamped * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

export function formatQuotaLocalTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString()
}

export function formatQuotaExactTime(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function formatQuotaDurationMs(ms: number): string {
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

export function formatQuotaCompactDurationMs(ms: number): string {
  const parts = quotaDurationParts(ms)
  if (parts.days > 0) {
    return t('ui.ai.assistant.quota.dur.daysHours', {
      days: String(parts.days),
      hours: String(parts.hours),
    })
  }
  if (parts.hours > 0) {
    return t('ui.ai.assistant.quota.dur.hoursMinutes', {
      hours: String(parts.hours),
      minutes: String(parts.minutes),
    })
  }
  return t('ui.ai.assistant.quota.dur.minutes', { minutes: String(Math.max(1, parts.minutes)) })
}

export function quotaWindowPeriodBaseLabel(window: QuotaWindow): string {
  const period = quotaPeriodOf(window)
  return 'unit' in period
    ? t(PERIOD_KEYS[period.unit], { n: String(period.value) })
    : t(KIND_KEYS[period.kind])
}

export function quotaWindowPeriodLabel(window: QuotaWindow): string {
  const base = quotaWindowPeriodBaseLabel(window)
  return window.scope ? `${window.scope} · ${base}` : base
}

export function quotaWindowUsedRemainingText(window: QuotaWindow): string {
  return t('ui.ai.quota.usedRemaining', {
    used: formatQuotaPercent(window.usedPercent),
    remaining: formatQuotaPercent(100 - window.usedPercent),
  })
}

export function quotaWindowRemainingText(window: QuotaWindow): string {
  return t('ui.ai.assistant.quota.remaining', { pct: formatQuotaPercent(100 - window.usedPercent) })
}

export function quotaWindowResetText(window: QuotaWindow, nowMs: number): string {
  if (!window.resetsAt) return ''
  const local = formatQuotaLocalTime(window.resetsAt)
  if (local === '') return ''
  const countdown = quotaResetCountdown(window.resetsAt, nowMs)
  if (!countdown) return t('ui.ai.quota.resetAt', { time: local })
  if (countdown.kind === 'now') {
    return `${t('ui.ai.quota.resetAt', { time: local })} · ${t('ui.ai.quota.resetNow')}`
  }
  if (countdown.kind === 'soon') {
    return `${t('ui.ai.quota.resetAt', { time: local })} · ${t('ui.ai.quota.resetSoon')}`
  }
  return t('ui.ai.quota.resetAtIn', {
    time: local,
    duration: formatQuotaDurationMs(countdown.ms),
  })
}

export function quotaWindowCompactResetText(window: QuotaWindow, nowMs: number): string {
  if (!window.resetsAt) return ''
  const countdown = quotaResetCountdown(window.resetsAt, nowMs)
  if (!countdown) return ''
  if (countdown.kind === 'now') return t('ui.ai.assistant.quota.resetsNow')
  if (countdown.kind === 'soon') return t('ui.ai.assistant.quota.resetsSoon')
  return t('ui.ai.assistant.quota.resetsIn', { duration: formatQuotaCompactDurationMs(countdown.ms) })
}

/** 悬停提示：精确日期时间（含秒）与已用百分比；没有真实重置时间时只给已用。 */
export function quotaWindowTooltipText(window: QuotaWindow): string {
  const used = formatQuotaPercent(window.usedPercent)
  if (window.resetsAt) {
    const exact = formatQuotaExactTime(window.resetsAt)
    if (exact !== '') return t('ui.ai.assistant.quota.tooltip', { used, time: exact })
  }
  return t('ui.ai.assistant.quota.tooltipNoReset', { used })
}

export function createQuotaProgressBar(opts: {
  barClass: string
  fillClass: string
  fillPercent: number
  ariaLabel: string
  progressRole?: boolean
}): HTMLElement {
  const percent = Math.max(0, Math.min(100, opts.fillPercent))
  const bar = document.createElement('div')
  bar.className = opts.barClass
  if (opts.progressRole !== false) {
    bar.setAttribute('role', 'progressbar')
    bar.setAttribute('aria-valuemin', '0')
    bar.setAttribute('aria-valuemax', '100')
    bar.setAttribute('aria-valuenow', formatQuotaPercent(percent))
    bar.setAttribute('aria-label', opts.ariaLabel)
  } else {
    bar.setAttribute('aria-hidden', 'true')
  }
  const fill = document.createElement('span')
  fill.className = opts.fillClass
  fill.style.width = `${percent}%`
  bar.append(fill)
  return bar
}
