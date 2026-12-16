/**
 * **进度值的只读露面**：条／环／点阵 ＋ `3/8 · 38%`，或一个数。
 *
 * 三个宿主共用（块下行／属性面板／表格格）：同一个值在一处画条、另一处画裸数，
 * 读者会以为它们读的不是同一格。值由 `_rollup` 读时算出、不落盘、也不可手改，
 * 所以这里只画、不给控件。
 *
 * 三种画法是同一份读数的不同编码（格式轴 `progress`／`ring`／`dots`），
 * 分数/百分比/空态/超目标的判断只有一份（`progressViewOf`），画法只管怎么摆。
 * 窄容器降级：分数不缩、条先让宽、百分比最后整段走（全文留在 tip/aria）。
 */
import type { FieldRow } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'

/** 进度画法（number 的格式轴；`plain` 不进这里，它是裸数） */
export type ProgressStyle = 'progress' | 'ring' | 'dots'

/** 这一行用哪种画法：**没有 target 且没有 progress 格式就是裸数**（统一入口，三宿主共用） */
export function progressStyleOf(row: FieldRow): ProgressStyle | undefined {
  if (row.format === 'ring') return 'ring'
  if (row.format === 'dots') return 'dots'
  if (row.format === 'progress' || row.target !== undefined) return 'progress'
  return undefined
}

/** 点阵降级阈值：目标超过这个数就画不下（点太密读不出个数），回退成条 */
export const DOTS_MAX = 20

/**
 * 点阵的纯投影：亮几个、总共几个、要不要降级成条。**纯函数可单测**。
 * 超额（`done > total`）时全亮——条也是画满，两者同一口径。
 */
export function dotsViewOf(view: ProgressView): { on: number; total: number; fallback: boolean } {
  if (view.unavailable || view.total === undefined) return { on: 0, total: 0, fallback: false }
  if (view.total > DOTS_MAX) return { on: 0, total: 0, fallback: true }
  return { on: Math.min(view.done ?? 0, view.total), total: view.total, fallback: false }
}

/**
 * 环的几何（纯投影）：dasharray = 已画弧长 + 剩余弧长。`ratio` 已被 `progressViewOf`
 * 夹到 0..1（超额画满环），空态由调用方画空环。`r` 固定，周长 = 2πr。
 */
export function ringGeometryOf(view: ProgressView, r = 8.5): { dash: string; circumference: number; arc: number } {
  const circumference = 2 * Math.PI * r
  const arc = view.unavailable ? 0 : (view.ratio ?? 0) * circumference
  return { dash: `${arc.toFixed(2)} ${(circumference - arc).toFixed(2)}`, circumference, arc }
}


/**
 * 这一行要不要画成进度（三个宿主共用的薄包装）。真正的判据在 `progressStyleOf`——
 * 进度格式（progress/ring/dots）或配了目标值都算进度；没配目标的统计仍是裸数
 * （避免把「平均 3.2 天」画成 320%）。
 */
export function isProgressRow(row: FieldRow): boolean {
  return progressStyleOf(row) !== undefined
}
/** 可呈现的进度读数（值 ＋ 分数 ＋ 百分比的纯投影） */
export interface ProgressView {
  /** 不可用：空域（总数为 0）或值缺失 ⇒ 呈现「—」 */
  unavailable: boolean
  /** 条的比例（0..1），已有 detail 时算 detail 的，有 target 时算 value/target */
  ratio?: number
  done?: number
  total?: number
  pct?: number
}

/**
 * 值 ＋ 分数/目标 → 进度读数。**纯函数**：文本投影与三个渲染宿主都从这里取同一份判断，
 * 空域「—」不会在某一处变成 0%。
 *
 * `detail`（ratio 的 provenance）优先：分数就是值的构成。
 * 没有 detail 而有 `target`（定义块上的比较基准）时，用 `value/target` 当比值、
 * 分数写 `value/target`——打卡的 `3/8` 走这条。`target` 只在有值时生效：
 * 未填的打卡不该显示 `0/8`，「没打」和「打了 0 次」是同一格的两态读数。
 */
export function progressViewOf(
  value: unknown,
  provenance?: { done: number; total: number },
  target?: number,
): ProgressView {
  if (provenance && provenance.total === 0) return { unavailable: true }
  const num = typeof value === 'number' && Number.isFinite(value) ? value : undefined
  if (num === undefined) return { unavailable: true }
  if (provenance && provenance.total > 0) {
    const ratio = Math.min(1, Math.max(0, provenance.done / provenance.total))
    return { unavailable: false, ratio, done: provenance.done, total: provenance.total, pct: Math.round(ratio * 100) }
  }
  if (target !== undefined && target > 0 && num > 0) {
    const ratio = Math.min(1, num / target)
    return { unavailable: false, ratio, done: num, total: target, pct: Math.round(ratio * 100) }
  }
  const ratio = Math.min(1, Math.max(0, num))
  return { unavailable: false, ratio, pct: Math.round(ratio * 100) }
}


/**
 * 时长的文本形态（**纯投影**，`duration` 格式专用）：规范值是分钟数，显示按量级选单位——
 * 不足一小时按分钟、不足一天按小时、其余按天（数保留至多一位小数，整数不带尾零）。
 * 值层永远是分钟一份，显示选档不回写：排序／查询比较的数不随「画成天」变样。
 */
export function durationTextOf(minutes: number): string {
  if (!Number.isFinite(minutes)) return '—'
  const sign = minutes < 0 ? '-' : ''
  const abs = Math.abs(minutes)
  const trim = (n: number): string => {
    const r = Math.round(n * 10) / 10
    return Number.isInteger(r) ? String(r) : r.toFixed(1)
  }
  if (abs < 60) return `${sign}${trim(abs)} ${t('ui.props.duration.minute')}`
  if (abs < 1440) return `${sign}${trim(abs / 60)} ${t('ui.props.duration.hour')}`
  return `${sign}${trim(abs / 1440)} ${t('ui.props.duration.day')}`
}

/** 分数段的文本形态（有 done/total 才存在；点时阵只展示这一段） */
function progressFractionText(p: ProgressView, duration = false, unit?: string): string | undefined {
  if (p.done === undefined || p.total === undefined) return undefined
  if (duration) return `${durationTextOf(p.done)}/${durationTextOf(p.total)}`
  return `${p.done}/${p.total}${unit ? ` ${unit}` : ''}`
}

/** 读数的文本形态（一处定义；卡片／日历等纯文本面从它取）；`duration` 时分子分母按自动单位格式化 */
export function progressTextOf(p: ProgressView, duration = false, unit?: string): string {
  if (p.unavailable) return '—'
  const frac = progressFractionText(p, duration, unit)
  if (frac !== undefined) return `${frac} · ${p.pct}%`
  return `${p.pct}%`
}

/**
 * 块下属性行**真正画出来的字**（查找的文本投影用）：
 * 条／环带百分比，点阵只带分数；空态是「—」。与三支 DOM 绘制共用同一份读数。
 */
export function progressVisibleTextOf(row: FieldRow): string {
  const view = progressViewOf(row.value, row.detail, row.target)
  const style = progressStyleOf(row)
  if (style === 'dots') {
    const dots = dotsViewOf(view)
    if (!dots.fallback) {
      if (view.unavailable) return '—'
      return progressFractionText(view, row.duration === true, row.unit) ?? ''
    }
  }
  return progressTextOf(view, row.duration === true, row.unit)
}

/** 只读露面元素：按格式路由到条／环／点阵，非进度走裸数（时长格式走自动单位） */
export function renderComputedValue(row: FieldRow): HTMLElement {
  const style = progressStyleOf(row)
  if (style === 'ring') return renderRingValue(row)
  if (style === 'dots') return renderDotsValue(row)
  if (style === 'progress') return renderProgressValue(row)
  const box = document.createElement('span')
  box.className = 'prop-computed'
  if (row.pending) {
    box.classList.add('prop-pending')
    box.setAttribute('aria-busy', 'true')
  }
  // 出处说明按来源轴分：公式是「同块其他属性算出」，汇总（与无标记的旧行）沿用汇总说明
  const hint = row.formula ? t('ui.props.formula.hint') : t('ui.props.rollup.hint')
  box.dataset.tip = hint
  box.setAttribute('aria-label', hint)
  box.textContent =
    typeof row.value === 'number' && Number.isFinite(row.value)
      ? row.duration
        ? durationTextOf(row.value)
        : row.unit
          ? `${row.value} ${row.unit}`
          : String(row.value)
      : '—'
  return box
}

/** 三种画法共用的壳：tip/aria 恒等于文本，空态与待定的语义从 view+row 带出 */
function progressBox(view: ProgressView, text: string, pending: boolean | undefined): HTMLElement {
  const box = document.createElement('span')
  box.className = 'prop-progress'
  box.dataset.tip = text
  box.setAttribute('aria-label', text)
  if (view.unavailable) {
    box.classList.add('prop-progress-empty')
    if (pending) {
      box.classList.add('prop-pending')
      box.setAttribute('aria-busy', 'true')
    }
  }
  return box
}

/**
 * 分数＋百分比（条与环共用；点阵用分数即可，点本身已表达占比）。
 * 分数部分与 tip（`progressBox` 的 text）必须同一份格式化：此前这里自己用裸数拼
 * `done/total`、无视传入的 text —— 时长格式化只改了 tip、可见分数还是裸分钟数。
 */
function appendReading(box: HTMLElement, view: ProgressView, text: string, withPct = true, duration = false, unit?: string): void {
  if (view.unavailable) {
    const frac = document.createElement('span')
    frac.className = 'prop-progress-frac'
    frac.textContent = text
    box.appendChild(frac)
    return
  }
  const fraction = progressFractionText(view, duration, unit)
  if (fraction !== undefined) {
    const frac = document.createElement('span')
    frac.className = 'prop-progress-frac'
    frac.textContent = fraction
    box.appendChild(frac)
  }
  if (withPct) {
    const pct = document.createElement('span')
    pct.className = 'prop-progress-pct'
    // 百分比自带分隔符：它整段被收走时不会留下一个孤零零的「·」
    pct.textContent = view.done !== undefined ? ` · ${view.pct}%` : `${view.pct}%`
    box.appendChild(pct)
  }
}

/**
 * 条（默认画法）。不可用也画空轨＋「—」：空轨是槽位形状，数值到达时只填格、
 * 不凭空多出一截条（块下行里那一截就是前后字段的跳动）。
 */
export function renderProgressValue(row: FieldRow): HTMLElement {
  const view = progressViewOf(row.value, row.detail, row.target)
  const box = progressBox(view, progressTextOf(view, row.duration === true, row.unit), row.pending)
  const bar = document.createElement('span')
  bar.className = 'prop-progress-bar'
  bar.setAttribute('aria-hidden', 'true')
  const fill = document.createElement('span')
  fill.className = 'prop-progress-fill'
  fill.style.width = `${view.unavailable ? 0 : (view.pct ?? 0)}%`
  bar.appendChild(fill)
  box.appendChild(bar)
  appendReading(box, view, progressTextOf(view, row.duration === true, row.unit), true, row.duration === true, row.unit)
  return box
}

/**
 * 环：占比一眼可见。几何走纯投影 `ringGeometryOf`（超额画满环、空态画空环），
 * 与条共用同一份 view/读数——同一格不会在两种画法下给出不同数。
 */
export function renderRingValue(row: FieldRow): HTMLElement {
  const view = progressViewOf(row.value, row.detail, row.target)
  const box = progressBox(view, progressTextOf(view, row.duration === true, row.unit), row.pending)
  box.classList.add('prop-progress-ring')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'prop-ring')
  svg.setAttribute('viewBox', '0 0 22 22')
  svg.setAttribute('aria-hidden', 'true')
  const r = 8.5
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  bg.setAttribute('class', 'prop-ring-bg')
  bg.setAttribute('cx', '11'); bg.setAttribute('cy', '11'); bg.setAttribute('r', String(r))
  svg.appendChild(bg)
  const fg = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  fg.setAttribute('class', 'prop-ring-fg')
  fg.setAttribute('cx', '11'); fg.setAttribute('cy', '11'); fg.setAttribute('r', String(r))
  const geo = ringGeometryOf(view, r)
  fg.setAttribute('stroke-dasharray', geo.dash)
  // 弧长为零时前景弧整个藏掉：零长 dasharray 在 round 线帽下仍画出一个点，
  // 空环会读成「有一点进度」——空态只该剩底圈（面板里 unavailable 的环同理）
  if (geo.arc === 0) fg.style.display = 'none'
  svg.appendChild(fg)
  box.appendChild(svg)
  appendReading(box, view, progressTextOf(view, row.duration === true, row.unit), true, row.duration === true, row.unit)
  return box
}

/**
 * 点阵：8 个点就是 8 天，亮几个数几个。大目标（>DOTS_MAX）降级成条——
 * 判据在纯投影 `dotsViewOf`，渲染这里只读结果，口味可单测。
 */
export function renderDotsValue(row: FieldRow): HTMLElement {
  const view = progressViewOf(row.value, row.detail, row.target)
  const dots = dotsViewOf(view)
  if (dots.fallback) return renderProgressValue(row)
  const box = progressBox(view, progressTextOf(view, row.duration === true, row.unit), row.pending)
  box.classList.add('prop-progress-dots')
  const track = document.createElement('span')
  track.className = 'prop-dots'
  track.setAttribute('aria-hidden', 'true')
  for (let i = 0; i < dots.total; i++) {
    const dot = document.createElement('span')
    dot.className = i < dots.on ? 'prop-dot prop-dot-on' : 'prop-dot'
    track.appendChild(dot)
  }
  box.appendChild(track)
  appendReading(box, view, progressTextOf(view, row.duration === true, row.unit), false, row.duration === true, row.unit)
  return box
}
