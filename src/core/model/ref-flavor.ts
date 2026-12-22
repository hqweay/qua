/**
 * 引用风味（`RefRun.flavor`）的唯一判据面。
 *
 * 同一个指针，三种露面意图：普通引用（缺省）、显式行内标签（`tag`）、显式实例胶囊（`obj`）；
 * 呈现、关系边、检索归行都是意图的投影，不在各消费面另拼 `flavor === ...`。
 * 历史 `#` 不是当前形状的一部分：它只存在于 `migrations/` 的一次性合并里。
 */
export type RefFlavor = 'tag' | 'obj'

/** 目标身份 / 这一枚露面的种类 */
export type RefTargetKind = 'tag' | 'obj' | 'page'

export function isRefFlavor(v: unknown): v is RefFlavor {
  return v === 'tag' || v === 'obj'
}

/** 这一枚 run 带不带风味（任意一种特殊露面） */
export function hasRefFlavor(run: { flavor?: RefFlavor }): boolean {
  return run.flavor !== undefined
}

/** 一枚引用 run 屏幕上呈现成哪一种：`obj` ⇒ 实例胶囊；`tag` ⇒ 行内标签；缺省 ⇒ 普通页/块引用 */
export function refRunKind(run: { flavor?: RefFlavor }): RefTargetKind {
  if (run.flavor === 'tag') return 'tag'
  if (run.flavor === 'obj') return 'obj'
  return 'page'
}

/** 这一枚引用在关系边里算不算标签提及（`tagMention`），否则是 `inline` 引用 */
export function refEdgeIsTagMention(run: { flavor?: RefFlavor }): boolean {
  return run.flavor === 'tag'
}

/** 检索归行：按标签名进行（而不是 link 行） */
export function refTakesTagSearchRow(run: { flavor?: RefFlavor }): boolean {
  return run.flavor === 'tag'
}

/** 检索归行：按引用名进行（普通引用与显式胶囊） */
export function refTakesLinkSearchRow(run: { flavor?: RefFlavor }): boolean {
  return !refTakesTagSearchRow(run)
}
