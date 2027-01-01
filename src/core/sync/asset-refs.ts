/**
 * **一片森林引用到的资产 hash**（纯函数，零 I/O）。
 *
 * 同步下载要它：新设备只需要拉到「这里真的用到」的字节，而不是桶里全部资产。
 *
 * ## 三个来源，一个都不能少
 *
 * | 来源 | 形状 | 漏了的后果 |
 * |---|---|---|
 * | 图片块的身体 | `props._asset` 是 hash | 图片块换机器后显示缺失 |
 * | 正文里的行内原子 | run 上带 `asset` 字段 | 行内图缺失 |
 * | **asset 类属性的值** | `props[propId]` 是 hash（或数组） | 该属性引用的文件从没上传过 |
 *
 * 第三条是 2026-12-03 补的：`asset` 是注册的属性类型（`props.ts` 的 kind 表），
 * 它的值就是资产引用；而收集器只认前两条 ⇒ 只被这种属性引用的文件永远不上传，
 * 新设备拉到的是「资产缺失」，字节其实从没离开过原机器（实测：一个块只带
 * `someAssetField: <hash>` 时收集结果是空数组）。
 *
 * ## 为什么 `isAssetProp` 是注入的
 *
 * 「哪个属性名是 asset 类」要读属性定义（定义块上的 `_kind`），而那是森林里的另一批块。
 * 在本函数里扫定义＝为一次收集多走一遍全库；调用方（装配层）手里已经有定义表，
 * 给一个判据就行。**不传 ⇒ 只收前两个来源**（静态投影面没有定义表时的诚实降级）。
 *
 * ## 只收库内 hash，不收外链
 *
 * `asset` 的值可以是 `http(s)://…`（外态链接）。那不需要同步字节——远端也没有。
 * 判据用 `assetRefKindOf`，与显示面同一条：内链才是「要搬的字节」。
 */
import { ASSET_PROP, POSTER_PROP, type Block } from '../model/model.ts'
import { assetRefKindOf, assetRefsOf } from '../props/props.ts'
import { walkForest } from '../model/walk.ts'

export interface AssetRefOptions {
  /** 省略字段判据时只收身体、封面和正文原子。 */
  isAssetProp?: (name: string) => boolean
}

function addInternal(out: Set<string>, ref: unknown): void {
  if (typeof ref === 'string' && assetRefKindOf(ref) === 'internal') out.add(ref.toLowerCase())
}

function collectRuns(out: Set<string>, value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRuns(out, item)
  } else if (value !== null && typeof value === 'object') {
    if ('asset' in value) addInternal(out, value.asset)
    for (const item of Object.values(value)) collectRuns(out, item)
  }
}

function collectAssetRefs(b: Block, opts: AssetRefOptions, out: Set<string>): void {
  addInternal(out, b.props?.[ASSET_PROP])
  addInternal(out, b.props?.[POSTER_PROP])
  collectRuns(out, b.content)
  if (!opts.isAssetProp || !b.props) return
  for (const [name, value] of Object.entries(b.props)) {
    if (name === ASSET_PROP || !opts.isAssetProp(name)) continue
    for (const ref of assetRefsOf(value)) addInternal(out, ref)
  }
}

/** 只看本块，子块的附件不能让父块也成为引用者。 */
export function assetRefsOfBlock(block: Block, opts: AssetRefOptions = {}): string[] {
  const out = new Set<string>()
  collectAssetRefs(block, opts, out)
  return [...out]
}

/** 一片森林引用到的**库内**资产 hash（去重、稳定序） */
export function assetRefsOfForest(forest: readonly Block[], opts: AssetRefOptions = {}): string[] {
  const out = new Set<string>()
  // 软删的块也会被恢复，它的资产不该在新设备上缺失。
  walkForest(forest, b => collectAssetRefs(b, opts, out), { includeDeleted: true })
  return [...out]
}
