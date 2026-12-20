/**
 * **A row's text-flow contract**（`.blk` 的直接子节点里，哪一格是可编辑正文、哪一格是标签槽）。
 *
 * `.blk` 的正文行有两件东西要同处一个 inline flow：可编辑的 `.tx` 与不可编辑的 `.blk-tags`。
 * 两者都收进 `.blk-flow`（单行文本流容器）：标签因此跟在文本末尾、随换行流动，同时插入点
 * 物理上停在 `.tx` 边界，进不了标签也站不到标签后面。`.tx` 自身仍是唯一可编辑正文槽。
 *
 * 这一格的位置只在这里认一次：其余模块按语义问「这一行的正文槽 / 标签槽在哪」，
 * 不在各自的选择器里抄路径；改行形（换容器名、加一种行）只动这一份。
 */
export const ROW_FLOW_CLASS = 'blk-flow'

/** 行内文本流容器（`.blk` 的直接子节点） */
export function rowFlowEl(row: ParentNode | null | undefined): HTMLElement | null {
  return row?.querySelector<HTMLElement>(`:scope > .${ROW_FLOW_CLASS}`) ?? null
}

/** 这一行的可编辑正文槽（在 `.blk-flow` 里；不在嵌套身体里） */
export function rowTxEl(row: ParentNode | null | undefined): HTMLElement | null {
  return row?.querySelector<HTMLElement>(`:scope > .${ROW_FLOW_CLASS} > .tx`) ?? null
}

/** `.tx` 此刻真的看得见（自身与其行内流都不被隐藏；镜像/只读/收起态不能接光标） */
export function txShown(tx: HTMLElement | null): boolean {
  if (!tx || tx.closest('[data-readonly]')) return false
  if (getComputedStyle(tx).display === 'none') return false
  const flow = tx.closest<HTMLElement>(`.${ROW_FLOW_CLASS}`)
  return !flow || getComputedStyle(flow).display !== 'none'
}

/**
 * 这一行的标签槽：
 *   · 普通行 / 代码块等：`.blk-flow > .blk-tags`（文本末尾）；
 *   · 单主体屏根行：`.blk-alias > .blk-tags`（标题行里）；
 *   · 露面的异常行 / 引述抬头 / 分割线：`.blk > .blk-tags`（没有正文流可跟的行级退路）。
 */
export function rowTagsEl(row: ParentNode | null | undefined): HTMLElement | null {
  if (!row) return null
  return (
    row.querySelector<HTMLElement>(`:scope > .${ROW_FLOW_CLASS} > .blk-tags`) ??
    row.querySelector<HTMLElement>(':scope > .blk-tags') ??
    row.querySelector<HTMLElement>(':scope > .blk-alias > .blk-tags')
  )
}
