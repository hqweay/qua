/**
 * `#` 候选行的按键分派（纯判据，可单测）。
 *
 * 把「选中的行 × 按下的修饰键 → 落到哪个动作」从装配层的 `pickRow` 里抽出来：
 * 这组判断是用户默认手势的唯一定义，必须在单测里能逐条钉住，而不是只靠浏览器冒烟。
 *
 * 判据：
 *   · 已有标签行（非纯页面）：`↵` 默认归类（写宿主 `_tags`），`⌥↵` 行内标签，`⇧↵` 成员搜索；
 *   · 新建标签行：`↵` 归类，`⌥↵` 行内标签，`⇧↵` 建同名实例；
 *   · 实例行：`↵` 引用那条记录，`⌥↵` 归类，`⇧↵` 成员搜索（不随标签行默认键切换）；
 *   · 纯页面行（`promote`）：`↵` 行内并同笔晋升，`⌥↵` 归类，`⇧↵` 成员搜索（保持旧语义）。
 */
import type { PickMods, RowPick } from '../../ui/overlay/layers.ts'

export type HashTagKeyAction =
  | { kind: 'newTag'; name: string; action: 'inline' | 'assign' | 'instance' }
  | { kind: 'member'; tagId: string; name: string }
  | { kind: 'assign'; name: string }
  | {
      kind: 'ref'
      to: string
      label: string
      flavor: '#'
      anchor?: string
      promoteTag?: string
    }

export function hashTagKeyAction(pick: RowPick, mods: PickMods): HashTagKeyAction | null {
  if (pick.kind === 'newTag') {
    const action = mods.shiftKey ? 'instance' : mods.altKey ? 'inline' : 'assign'
    return { kind: 'newTag', name: pick.name, action }
  }
  if (pick.kind === 'tag') {
    if (mods.shiftKey) return { kind: 'member', tagId: pick.id, name: pick.name }
    if (pick.promote) {
      if (mods.altKey) return { kind: 'assign', name: pick.name }
      return {
        kind: 'ref',
        to: pick.id,
        label: pick.name,
        flavor: '#',
        ...(pick.anchor ? { anchor: pick.anchor } : {}),
        promoteTag: pick.name,
      }
    }
    if (mods.altKey) {
      return {
        kind: 'ref',
        to: pick.id,
        label: pick.name,
        flavor: '#',
        ...(pick.anchor ? { anchor: pick.anchor } : {}),
      }
    }
    return { kind: 'assign', name: pick.name }
  }
  if (pick.kind === 'instance') {
    if (mods.shiftKey) return { kind: 'member', tagId: pick.tagId, name: pick.tag }
    if (mods.altKey) return { kind: 'assign', name: pick.tag }
    return { kind: 'ref', to: pick.id, label: pick.name, flavor: '#' }
  }
  return null
}
