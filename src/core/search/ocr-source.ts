/**
 * **组合投影 `ocr`**：一块的可搜图内文字 = 它引用的每份资产的文本。
 *
 * 为什么是「组合」而不是块投影：`searchSourcesOf` 只读块与森林（`document.ts` 头注释的墙），
 * 不读资产库——资产是宿主依赖，core 的块投影不该知道它。于是 OCR 文本由调用方注入：
 * 索引侧从资产行批读，命中解释侧从同一份预取读。**两边给的是同一份函数**，
 * 所以「索引里怎么拼」与「命中时说什么」不会分叉。
 *
 * 三路引用与同步侧的资产收集（`assetRefsOfForest`）同形——漏一路的表现是
 * 「这张图换机器后显示缺失」，是同一种病：
 *   · 图片块身体 `props._asset`；
 *   · 正文里的行内 `asset` run；
 *   · `asset` 类属性的值（单值与多值同一条读法，按定义块的 kind 分派）。
 *
 * 判定「这份 ref 是不是库内资产」用 `assetRefKindOf`：外链不需要字节，也没有文本。
 */
import { ASSET_PROP, type Block } from '../model/model.ts'
import { assetRefKindOf, assetRefsOf, propKindOf } from '../props/props.ts'

/** 按 id 找块（属性名是定义块 id；与 `document.ts` 的投影同一个参数） */
export type FindBlockById = (id: string) => Block | undefined

/**
 * 这一块引用的**库内**资产 hash（去重、稳定序：身体槽 → 行内 → 属性）。
 *
 * `find` 省略时只收前两路（静态投影面没有定义表时的诚实降级，与
 * `assetRefsOfForest` 同一取舍）。
 */
export function assetHashesOf(b: Block, find?: FindBlockById): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (ref: unknown): void => {
    if (typeof ref !== 'string' || ref === '') return
    if (assetRefKindOf(ref) !== 'internal') return
    if (seen.has(ref)) return
    seen.add(ref)
    out.push(ref)
  }
  add(b.props?.[ASSET_PROP])
  for (const r of b.content) if (r.t === 'asset') add(r.asset)
  if (!find) return out
  for (const [name, value] of Object.entries(b.props ?? {})) {
    if (name.startsWith('_')) continue
    const def = find(name)
    if (!def || propKindOf(def) !== 'asset') continue
    for (const ref of assetRefsOf(value)) add(ref)
  }
  return out
}

/**
 * 一块的图内文字行（`\n` 连接它引用的每份资产的文本）；`null` ＝ 没有可搜的文字。
 *
 * 空文本（空白图）不产行：它算过（done），但没有任何字可搜。
 */
export function ocrSourceTextOf(
  b: Block,
  ocrTextOf: (hash: string) => string | undefined,
  find?: FindBlockById,
): string | null {
  const texts: string[] = []
  for (const hash of assetHashesOf(b, find)) {
    const text = ocrTextOf(hash)
    if (typeof text === 'string' && text.trim() !== '') texts.push(text)
  }
  return texts.length > 0 ? texts.join('\n') : null
}

/** 一批块引用到的全部 hash（索引批次预取文本用） */
export function assetHashesOfBlocks(
  ids: Iterable<string>,
  get: FindBlockById,
): string[] {
  const out = new Set<string>()
  for (const id of ids) {
    const b = get(id)
    if (!b) continue
    for (const hash of assetHashesOf(b, get)) out.add(hash)
  }
  return [...out]
}
