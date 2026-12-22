/**
 * `#` / `##` 候选行的按键分派（纯判据，可单测）。
 *
 * 把「选中的行 × 按下的修饰键 → 落到哪个动作」从装配层的 `pickRow` 里抽出来：
 * 这组判断是用户默认手势的唯一定义，必须在单测里能逐条钉住，而不是只靠浏览器冒烟。
 *
 * 判据：
 *   · `#` 只列标签与页面；`##` 独立列全部打了块标签的成员（普通块/页面/标签均入选）；
 *   · `#` 的 `↵`／默认点击把选中的**原 blockId** 写成当前块的块标签（`assign`），保留原 ID/页面/归属；
 *   · `##` 的 `↵`／默认点击插入**显式实例胶囊引用**（`ref` + `flavor:'obj'`，不看目标身份、
 *     不给宿主加块标签、不提升/改名/写目标身份、不建页）；
 *   · 两者 `⌥↵` 都是显式行内标签（`ref` + `flavor:'tag'`），不提升/不改目标露面；
 *   · `⇧↵` 保留显式成员搜索/新建实例操作；第二段成员选择中已有成员按 `flavor:'obj'` 引用语义；
 *   · 新建标签行：`↵` 归类，`⌥↵` 建标签并插显式行内标签，`⇧↵` 建同名实例。
 */
import type { PickMods, RowPick } from '../../ui/overlay/layers.ts'
import type { RefFlavor } from '../../core/model/ref-flavor.ts'

export interface HashTagKeyMode {
  /** `##` 成员检索：`↵` 插入显式实例胶囊引用（`flavor:'obj'`） */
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
      flavor: RefFlavor
      anchor?: string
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
        flavor: 'tag',
        ...(pick.anchor ? { anchor: pick.anchor } : {}),
      }
    }
    return { kind: 'assign', id: pick.id, name: pick.name }
  }
  if (pick.kind === 'instance') {
    if (mods.shiftKey) return { kind: 'member', tagId: pick.tagId, name: pick.tag }
    if (mods.altKey) {
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: 'tag' }
    }
    if (mode.member) {
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: 'obj' }
    }
    if (mode.instanceOnly) {
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: 'obj' }
    }
    return { kind: 'assign', id: pick.id, name: pick.name }
  }
  return null
}
