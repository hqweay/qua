/**
 * **块预览的唯一判据**：一个元素是不是「可预览的引用」，只问 `data-ref-to`。
 *
 * 为什么单独一份：块预览的 hover 委托与 tooltip 的 mouseover 让位是同一条判据的
 * 两个读者——各写一遍 `closest('[data-ref-to]')`，迟早有一边漏掉「菜单/浮层里
 * 不弹」那半条，于是出现「菜单里的块链接既没说明也没预览」的死 hover。
 * 收在一处之后，两边的排除面永远一致。
 *
 * 排除面分三层：
 *   · **做事的面**：菜单 / 信息浮层 / 抽屉 / 确认 / 浮面（自己的预览在内）。
 *     那些面里的块链接点击即可，不再套一层悬停预览（动作面上的原子直接操作）。
 *   · **控件**：字段手柄 / 标签字段三角的命中区归控件（点击开字段卡）。
 *     指针压上去时预览不许抢，否则既挡住手柄、又吃掉手柄自己的说明。
 *   · **归属 chip**（`data-tag-id` 的行尾标签）：0-cell 的归属标记不拥有隐式预览——
 *     标签每行都可能有，弹的是整台编辑器。显式修饰键仍可预览（`allowOwnership`）。
 *
 * ⚠️ 纯 DOM 读取、无 import：tip.ts 与 block-peek.ts 共用这一份。
 */

const EXCLUDED = '.layer, .popover, .drawer, .confirm, .surface'
const CONTROLS = '[data-ref-fields], [data-tag-fields-for]'

export interface PeekTarget {
  /** 目标块 id（`data-ref-to` 的值） */
  id: string
  /** 带 `data-ref-to` 的那枚元素（锚点认它，不认 hover 到的子元素） */
  el: HTMLElement
  /** 元素自带的上下文行（如日历项的时间段）；没有就是空串。不读 data-tip */
  context: string
  /** 0-cell 归属 chip（行尾标签槽）：隐式不弹，显式可预览 */
  ownership: boolean
  /**
   * 未创建日期的 `YYYY-MM-DD`：引用指向一个还没有块的 journal 天。
   * 预览据此走虚拟日期分支；目标是否真的未创建由 BlockPeek 再向目录确认
   * （工作集里「未装载」不等于「未创建」）。
   */
  pendingDate?: string
}

export interface PeekTargetOptions {
  /** 允许归属 chip（显式通道）；默认只认正文引用 */
  allowOwnership?: boolean
  /** 允许从控件内部找回它所在的引用（只有「离开」判定需要；打开时控件永远赢） */
  allowControl?: boolean
}

/**
 * `el` 或其祖先里最近的块链接（不在排除面内）才算可预览。
 * 同一枚链接内部的子元素穿梭不重排——委托层用返回的 `el` 身份判「同一锚点」。
 */
export function peekTargetOf(el: Element | null | undefined, opts: PeekTargetOptions = {}): PeekTarget | null {
  if (!el || typeof el.closest !== 'function') return null
  const hit = el.closest<HTMLElement>('[data-ref-to]')
  if (!hit) return null
  const id = hit.dataset.refTo ?? ''
  if (!id) return null
  const pending = hit.dataset.refPending === '1'
  const pendingDate = pending ? (hit.dataset.refDate ?? '') : ''
  if (pending && !/^\d{4}-\d{2}-\d{2}$/.test(pendingDate)) return null
  if (hit.closest(EXCLUDED)) return null
  // 控件 > 预览：手柄/三角的命中区归控件，指针压上去不要抢成整块预览
  if (opts.allowControl !== true) {
    const control = el.closest(CONTROLS)
    if (control && hit.contains(control)) return null
  }
  const ownership = hit.dataset.tagId !== undefined
  if (ownership && opts.allowOwnership !== true) return null
  return {
    id,
    el: hit,
    context: hit.dataset.peekContext ?? '',
    ownership,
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
