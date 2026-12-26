/**
 * 预览与 tooltip 共用唯一目标判据。正常引用沿用导航契约 ref-to；面包屑沿用 crumb-for；
 * 只有不应改变点击语义的静态标签、筛选值等使用 peek-to。既有编辑器原子长度与导航不变。
 * 排除操作菜单/确认、字段手柄与预览自己的内容（但关联反链的 ref-peek 是可读的源面）。
 */
const TARGETS = '[data-ref-to], [data-crumb-for], [data-peek-to]'
const CONTROLS = '[data-ref-fields], [data-tag-fields-for]'
const READ_HOST = '.mount, .blk, .props-tag, .prop-source-tag, .prop-value, .quick-filter, .belongs-row'

export interface PeekTarget {
  id: string
  /** 真实锚点：穿过内部图标/文字不重排计时 */
  el: HTMLElement
  context: string
  /** 有明确上下文或标签身份时，即使指向当前中心页，也确实需要查看内容 */
  allowActive: boolean
  pendingDate?: string
}

export interface PeekTargetOptions {
  /** 从控件内部找回原锚点仅用于离开判定，打开时控件永远赢 */
  allowControl?: boolean
}

export function peekTargetOf(el: Element | null | undefined, opts: PeekTargetOptions = {}): PeekTarget | null {
  if (!el || typeof el.closest !== 'function') return null
  const hit = el.closest<HTMLElement>(TARGETS)
  if (!hit) return null
  const id = hit.dataset.refTo ?? hit.dataset.crumbFor ?? hit.dataset.peekTo ?? ''
  if (!id) return null
  const pending = hit.dataset.refPending === '1'
  const pendingDate = pending ? (hit.dataset.refDate ?? '') : ''
  if (pending && !/^\d{4}-\d{2}-\d{2}$/.test(pendingDate)) return null
  if (hit.closest('.layer, .confirm, .block-peek')) return null
  const surface = hit.closest('.surface')
  if (surface && !surface.matches('.ref-peek')) return null
  if (hit.closest('.popover, .drawer') && !hit.closest(READ_HOST)) return null
  if (opts.allowControl !== true) {
    const control = el.closest(CONTROLS)
    if (control && hit.contains(control)) return null
  }
  return {
    id,
    el: hit,
    context: hit.dataset.peekContext ?? '',
    allowActive: hit.dataset.crumbFor !== undefined || hit.dataset.peekTo !== undefined || hit.dataset.tagId !== undefined ||
      hit.closest('.atom-tag, .atom-obj, .mount, .props-tag, .prop-source-tag, .prop-value') !== null,
    ...(pending ? { pendingDate } : {}),
  }
}

/**
 * 路径行的纯函数：祖先标签（根 → 父亲，已去掉目标自己）进、显示文本与全路径出。
 *
 * 显示最近两个祖先（离目标最近的血缘），更远的收成 `…` 前缀；`title` 给全路径
 * （截断不丢信息，hover 读得到）。没有祖先（顶层块）⇒ 两边都空，路径行不画。
 */
export function peekPathText(ancestorLabels: readonly string[]): { text: string; title: string } {
  const labels = ancestorLabels.filter((s) => s !== '')
  if (labels.length === 0) return { text: '', title: '' }
  const title = labels.join(' / ')
  const near = labels.slice(-2)
  return { text: labels.length > near.length ? `… / ${near.join(' / ')}` : title, title }
}
