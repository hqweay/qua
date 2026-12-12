/**
 * **块预览的唯一判据**：一个元素是不是「块链接」，只问 `data-ref-to`。
 *
 * 为什么单独一份：块预览的 hover 委托与 tooltip 的 mouseover 让位是同一条判据的
 * 两个读者——各写一遍 `closest('[data-ref-to]')`，迟早有一边漏掉「菜单/浮层里
 * 不弹」那半条，于是出现「菜单里的块链接既没说明也没预览」的死 hover。
 * 收在一处之后，两边的排除面永远一致。
 *
 * 排除面是「做事的面」：菜单 / 信息浮层 / 抽屉 / 确认 / 浮面（自己的预览在内）。
 * 那些面里的块链接点击即可——peek 的层级在它们之下，开了也看不见。
 * ⚠️ 纯 DOM 读取、无 import：tip.ts 与 block-peek.ts 共用这一份。
 */

const EXCLUDED = '.layer, .popover, .drawer, .confirm, .surface'

export interface PeekTarget {
  /** 目标块 id（`data-ref-to` 的值） */
  id: string
  /** 带 `data-ref-to` 的那枚元素（锚点认它，不认 hover 到的子元素） */
  el: HTMLElement
  /** 元素自带的上下文行（如日历项的时间段）；没有就是空串。不读 data-tip */
  context: string
}

/**
 * `el` 或其祖先里最近的块链接（不在排除面内）才算可预览。
 * 同一枚链接内部的子元素穿梭不重排——委托层用返回的 `el` 身份判「同一锚点」。
 */
export function peekTargetOf(el: Element | null | undefined): PeekTarget | null {
  if (!el || typeof el.closest !== 'function') return null
  const hit = el.closest<HTMLElement>('[data-ref-to]')
  if (!hit) return null
  const id = hit.dataset.refTo ?? ''
  if (!id) return null
  if (hit.closest(EXCLUDED)) return null
  return { id, el: hit, context: hit.dataset.peekContext ?? '' }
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
