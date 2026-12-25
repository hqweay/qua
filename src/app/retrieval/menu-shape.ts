/**
 * **「这一块是什么 / 这一行怎么读」的当前态**：给「转为…」子菜单的两组行各打一个勾。
 *
 * 为什么要两枚勾同时出现：块类型与行样式是两条**独立**的轴（正文块 ＋ 项目符号可以同时
 * 成立）。只给一条勾，用户会把它读成一组互斥选项——这正是「点了『大纲』没反应」的来源。
 *
 * 标题行额外报**会落到的 Hn**（现在就是标题则 `✓ Hn`）：级别由位置派生，
 * 用户在转换前就能看到结果，不必先造出来再猜。
 *
 * 纯函数（只读块与行），开菜单时现算；绑定表仍是静态的，勾不由绑定声明。
 */
import {
  activeView,
  blockTypeOf,
  canSetBlockStyle,
  docModeAvailability,
  docModeOf,
  fillOf,
  styleOf,
  type Block,
  type DocModeUnavailableReason,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../../ui/overlay/layers.ts'

export function markCurrentShapeRows(
  rows: readonly Row[],
  block: Block | undefined,
  headingLevel?: number,
): Row[] {
  if (!block) return [...rows]
  const type = blockTypeOf(block)
  const style = canSetBlockStyle(block) ? styleOf(block) : undefined
  return rows.map((row) => {
    if (!row.args || typeof row.args !== 'object' || Array.isArray(row.args)) return row
    const args = row.args as Record<string, unknown>
    if (row.command === 'core.block/set-type' && args.type === type) return { ...row, hint: '✓' }
    if (row.command === 'core.block/set-fill') return args.color === fillOf(block) ? { ...row, hint: '✓' } : row
    if (style === undefined || row.command !== 'core.block/set-style') return row
    if (args.style === 'h' && headingLevel !== undefined) {
      const level = `H${Math.max(1, headingLevel)}`
      return { ...row, hint: args.style === style ? `✓ ${level}` : level }
    }
    return args.style === style ? { ...row, hint: '✓' } : row
  })
}

/** 「不能开文档」的同一句文案：菜单的禁用原因与命令的 toast 共用一个映射。 */
export type DocModeActionReason = DocModeUnavailableReason | 'view' | 'unavailable'

export function docModeUnavailableText(reason: DocModeActionReason | undefined): string {
  switch (reason) {
    case 'paragraph':
      return t('ui.doc.reasonParagraph')
    case 'identity':
      return t('ui.doc.reasonIdentity')
    case 'body':
      return t('ui.doc.reasonBody')
    case 'deleted':
      return t('ui.doc.reasonGone')
    case 'view':
      return t('ui.doc.reasonView')
    default:
      return t('ui.doc.reasonUnavailable')
  }
}

/**
 * **动作可用性 = 块形状 ＋ 这一屏的视图**。
 *
 * 形状判据住 core（`docModeAvailability`）；「表格/卡片激活时文档模式休眠」是表面状态，
 * 只在这里合一次。菜单的禁用与命令的拒绝都读这一份——不再出现「行可点、点下去无事」。
 */
export function docModeActionAvailability(
  block: Block | undefined,
): { available: true } | { available: false; reason: DocModeActionReason } {
  const shape = docModeAvailability(block)
  if (!shape.available) return { available: false, reason: shape.reason ?? 'unavailable' }
  if (block && activeView(block) !== null) return { available: false, reason: 'view' }
  return { available: true }
}

/**
 * **文档模式那一行按当前块的状态写**：关＝「以文档模式打开」，开＝「回到大纲」。
 *
 * 它不是一枚勾：勾会把「大纲」读成一个对等选项，而大纲是默认、文档是显式角色。
 * 不能开的块给 `disabled` + 原因，而不是让它可点、点下去再 toast——那样
 * 「控件在场」与「动作可用」就是两份判据。
 */
export function markDocModeRows(rows: readonly Row[], block: Block | undefined): Row[] {
  if (!block) return [...rows]
  if (!rows.some((row) => row.command === 'core.block/toggle-doc-mode')) return [...rows]
  const isDoc = docModeOf(block)
  const availability = docModeActionAvailability(block)
  return rows.map((row) => {
    if (row.command !== 'core.block/toggle-doc-mode') return row
    if (!isDoc && !availability.available) {
      return {
        ...row,
        label: t('ui.doc.menuOpen'),
        hint: docModeUnavailableText(availability.reason),
        disabled: true,
      }
    }
    return { ...row, label: t(isDoc ? 'ui.doc.menuClose' : 'ui.doc.menuOpen'), hint: '' }
  })
}
