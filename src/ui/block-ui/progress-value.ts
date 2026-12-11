/**
 * **汇总值的只读露面**：进度条 ＋ `2/8 · 25%`，或一个数。
 *
 * 三个宿主共用（块下行／属性面板／表格格）：同一个值在一处画条、另一处画裸数，
 * 读者会以为它们读的不是同一格。汇总值由 `_rollup` 读时算出、不落盘、也不可手改，
 * 所以这里只画、不给控件。
 *
 * 窄容器降级：`2/8` 是**不可省的那一格**（`flex:none`），百分比是可回收的
 * （截断后全文在 `data-tip`／`aria-label` 里）——宽度不够时先让百分比让位，
 * 既不压碎分数，也不留半截数字。
 */
import type { FieldRow } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'


/**
 * 这一行要不要画成进度。**一处判据，三个宿主共用**（文本投影／面板格／块下行）：
 * 进度格式（比率来源或手填 0..1）画进度；另外**配了目标值**也画——目标值就是满格线，
 * 它自身即「这栏按进度读」的声明，不必再绕 `_format` 一道。
 * 统计来源写 `_format: undefined`（避免把「平均 3.2 天」画成 320%），
 * 但配了目标后要画 `3/8`，这条判据正是为它开的口。
 */
export function isProgressRow(row: FieldRow): boolean {
  return row.format === 'progress' || row.target !== undefined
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


/** 读数的文本形态（一处定义；卡片／日历等纯文本面从它取） */
export function progressTextOf(p: ProgressView): string {
  if (p.unavailable) return '—'
  if (p.done !== undefined && p.total !== undefined) return `${p.done}/${p.total} · ${p.pct}%`
  return `${p.pct}%`
}

/**
 * 汇总值的只读元素：进度格式画条 ＋ 分数，数字统计画数。
 *
 * 属性面板与表格格直接吃它；块下行包一层自己的值容器再吃它——三处的画法只有这一份。
 */
export function renderComputedValue(row: FieldRow): HTMLElement {
  if (isProgressRow(row)) return renderProgressValue(row)
  const box = document.createElement('span')
  box.className = 'prop-computed'
  if (row.pending) {
    box.classList.add('prop-pending')
    box.setAttribute('aria-busy', 'true')
  }
  box.dataset.tip = t('ui.props.rollup.hint')
  box.setAttribute('aria-label', t('ui.props.rollup.hint'))
  box.textContent = typeof row.value === 'number' && Number.isFinite(row.value) ? String(row.value) : '—'
  return box
}

/**
 * 进度值（条 ＋ 分数／百分比）。
 *
 * 不可用（空域／待定）也画空轨＋「—」：条的槽位是进度字段的形状，数值到达时只填格、
 * 不凭空多出一截条（块下行里那一截就是前后字段的跳动）。「—」说明不可用，空轨只是槽位。
 * 待定与空域同形，靠 `prop-pending` 的呼吸提示区分（装载中 vs 已经没有）。
 */
export function renderProgressValue(row: FieldRow): HTMLElement {
  const view = progressViewOf(row.value, row.detail, row.target)
  const text = progressTextOf(view)
  const box = document.createElement('span')
  box.className = 'prop-progress'
  box.dataset.tip = text
  box.setAttribute('aria-label', text)
  if (view.unavailable) {
    box.classList.add('prop-progress-empty')
    if (row.pending) {
      box.classList.add('prop-pending')
      box.setAttribute('aria-busy', 'true')
    }
    const bar = document.createElement('span')
    bar.className = 'prop-progress-bar'
    bar.setAttribute('aria-hidden', 'true')
    const fill = document.createElement('span')
    fill.className = 'prop-progress-fill'
    fill.style.width = '0%'
    bar.appendChild(fill)
    box.appendChild(bar)
    const frac = document.createElement('span')
    frac.className = 'prop-progress-frac'
    frac.textContent = text
    box.appendChild(frac)
    return box
  }
  const bar = document.createElement('span')
  bar.className = 'prop-progress-bar'
  bar.setAttribute('aria-hidden', 'true')
  const fill = document.createElement('span')
  fill.className = 'prop-progress-fill'
  fill.style.width = `${view.pct ?? 0}%`
  bar.appendChild(fill)
  box.appendChild(bar)
  if (view.done !== undefined && view.total !== undefined) {
    const frac = document.createElement('span')
    frac.className = 'prop-progress-frac'
    frac.textContent = `${view.done}/${view.total}`
    box.appendChild(frac)
  }
  const pct = document.createElement('span')
  pct.className = 'prop-progress-pct'
  // 百分比自带分隔符：它整段被收走时不会留下一个孤零零的「·」
  pct.textContent = view.done !== undefined ? ` · ${view.pct}%` : `${view.pct}%`
  box.appendChild(pct)
  return box
}
