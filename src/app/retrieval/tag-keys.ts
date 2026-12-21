/**
 * `#` / `##` 候选行的按键分派（纯判据，可单测）。
 *
 * 把「选中的行 × 按下的修饰键 → 落到哪个动作」从装配层的 `pickRow` 里抽出来：
 * 这组判断是用户默认手势的唯一定义，必须在单测里能逐条钉住，而不是只靠浏览器冒烟。
 *
 * 判据：
 *   · `#` 显示标签、页面、实例；`##` 只过滤实例；
 *   · 两者 `↵`／默认点击一律把选中的**原 blockId** 写成当前块的块标签（`assign`）；
 *     `⌥↵` 行内标签（`ref`），`⇧↵` 走实例选择/创建（第二段成员搜索；新建标签行 `⇧↵` 建同名实例）；
 *   · 第二段成员搜索里选中已有实例保持引用语义（`ref` + 历史 `flavor:'#'`），绝不晋升为块标签；
 *   · 已有目标（标签／页面／实例）的归类只带原 id，落点按 id 补必要的 `tag` 露面，不改别名、
 *     `_display`、原归属或 `page`，不新建第二块、也不按名字重解析；
 *   · `⌥↵` 插入**显式行内标签**（`flavor:'tag'`）：引用级语义，不看目标身份、不晋升/不改目标露面；
 *   · 新建标签行：`↵` 归类，`⌥↵` 建标签并插显式行内标签，`⇧↵` 建同名实例。
 */
import type { PickMods, RowPick } from '../../ui/overlay/layers.ts'
import type { RefFlavor } from '../../core/model/runs.ts'

export interface HashTagKeyMode {
  /** `##` 仅实例检索：仍然 `↵` 归类选中实例（原 blockId） */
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
      return { kind: 'ref', to: pick.id, label: pick.name, flavor: '#' }
    }
    return { kind: 'assign', id: pick.id, name: pick.name }
  }
  return null
}
