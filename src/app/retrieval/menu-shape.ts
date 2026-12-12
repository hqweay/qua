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
import { blockTypeOf, canSetBlockStyle, styleOf, type Block } from '../../core/index.ts'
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
    if (style === undefined || row.command !== 'core.block/set-style') return row
    if (args.style === 'h' && headingLevel !== undefined) {
      const level = `H${Math.max(1, headingLevel)}`
      return { ...row, hint: args.style === style ? `✓ ${level}` : level }
    }
    return args.style === style ? { ...row, hint: '✓' } : row
  })
}
