/**
 * 菜单行合并：**绑定表给的组序不许被后追加的行打乱**。
 *
 * extraRows 是装配层在绑定表之后补的几行（露面行、归属边）。旧实现遇到绑定表里
 * 还没有的组就整行 append，结果「这一次露面」组落在 AI/选区之后、删除组也压到最底：
 * 同一份菜单的分组顺序取决于有没有动态行，而不是命令自己的组号。
 *
 * 纯函数（只读行数据），测试直接钉「新组插在正确的组序位置」「同组接在同组末尾」。
 */
import type { Row } from '../../ui/overlay/layers.ts'

export function mergeMenuRows(base: readonly Row[], extra: readonly Row[]): Row[] {
  const rows = [...base]
  for (const r of extra) {
    if (!r.group) {
      rows.push(r)
      continue
    }
    let sameAt = -1
    let insertAt = -1
    for (let i = 0; i < rows.length; i++) {
      const g = rows[i]!.group
      if (g === r.group) sameAt = i
      else if (g !== undefined && sameAt === -1 && insertAt === -1 && g > r.group) insertAt = i
    }
    if (sameAt >= 0) rows.splice(sameAt + 1, 0, r)
    else rows.splice(insertAt >= 0 ? insertAt : rows.length, 0, r)
  }
  return rows
}
