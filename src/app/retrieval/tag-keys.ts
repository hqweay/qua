/**
 * `#` 候选行的按键分派（纯判据，可单测）。
 *
 * 把「选中的行 × 按下的修饰键 → 落到哪个动作」从装配层的 `pickRow` 里抽出来：
 * 这组判断是用户默认手势的唯一定义，必须在单测里能逐条钉住，而不是只靠浏览器冒烟。
 *
 * 判据（`#` 普通模式）：
 *   · 已有标签 / 纯页面 / 实例行：`↵` 默认归类（把选中对象作为块标签赋给当前块），
 *     `⌥↵` 行内标签，`⇧↵` 成员搜索（新建标签行 `⇧↵` 建同名实例）；
 *   · 归类与行内标签都带目标 id：已有页面/实例由落点按原 id 补 `tag` 露面，
 *     不按显示名重解析、不新建第二个同名块、也不把实例的父标签当成目标；
 *   · `##` 仅实例模式与成员搜索第二段：选中实例仍只插入引用（`ref`），绝不晋升为标签；
 *   · 新建标签行：`↵` 归类，`⌥↵` 行内标签，`⇧↵` 建同名实例。
 */
import type { PickMods, RowPick } from '../../ui/overlay/layers.ts'

export interface HashTagKeyMode {
  /** `##` 仅实例检索：选中实例仍引用原记录，不晋升 */
  instanceOnly?: boolean
  /** 成员搜索第二段：选中已有成员仍引用原记录，不晋升 */
  member?: boolean
}

export type HashTagKeyAction =
  | { kind: 'newTag'; name: string; action: 'inline' | 'assign' | 'instance' }
  | { kind: 'member'; tagId: string; name: string }
  | { kind: 'assign'; id: string; name: string }
  | {
      kind: 'ref'
      to: string
      label: string
      flavor: '#'
      anchor?: string
      /** 目标此刻缺 `tag` 露面（纯页面/实例）：落点按 id 同笔补上，不按名重解析 */
      promote?: boolean
    }

export function hashTagKeyAction(
  pick: RowPick,
  mods: PickMods,
  mode: HashTagKeyMode = {},
): HashTagKeyAction | null {
  if (pick.kind === 'newTag') {
    const action = mods.shiftKey ? 'instance' : mods.altKey ? 'inline' : 'assign'
    return { kind: 'newTag', name: pick.name, action }
  }
  if (pick.kind === 'tag') {
    if (mods.shiftKey) return { kind: 'member', tagId: pick.id, name: pick.name }
    if (mods.altKey) {
      return {
        kind: 'ref',
        to: pick.id,
        label: pick.name,
        flavor: '#',
        ...(pick.anchor ? { anchor: pick.anchor } : {}),
        ...(pick.promote ? { promote: true } : {}),
      }
    }
    return { kind: 'assign', id: pick.id, name: pick.name }
  }
  if (pick.kind === 'instance') {
    if (mods.shiftKey) return { kind: 'member', tagId: pick.tagId, name: pick.tag }
    if (mode.instanceOnly || mode.member) {
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: '#' }
    }
    if (mods.altKey) {
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: '#', promote: true }
    }
    return { kind: 'assign', id: pick.id, name: pick.name }
  }
  return null
}
