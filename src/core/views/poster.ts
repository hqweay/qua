/**
 * **媒体块的手动封面**（`_poster`）：一条图片引用（库内 hash 或外链图片）。
 *
 * 与根行横幅 `_cover` 分开：那条回答「横幅取哪格属性、多高、看哪段」；
 * 这条只回答「这张媒体卡的脸是哪张图」。未设置时卡片回落到解析/站点封面或图标。
 */
import { assetRefKindOf } from '../props/props.ts'
import { POSTER_PROP, posterOf, type Block } from '../model/model.ts'

export { POSTER_PROP, posterOf }

/** 写侧/落盘与读侧共用的形状判据：合法 asset 引用（库内 hash 或 http(s) 外链）。 */
export function isPosterValue(v: unknown): v is string {
  return typeof v === 'string' && assetRefKindOf(v) !== null
}

/** 写/清一张手动封面；返回是否真的变了（幂等：同值不产事务）。 */
export function applyPosterPatch(b: Block, ref: string | null): boolean {
  const next = ref === null ? '' : ref.trim()
  if (next !== '' && !isPosterValue(next)) return false
  if (next === posterOf(b)) return false
  const props = { ...(b.props ?? {}) }
  if (next === '') delete props[POSTER_PROP]
  else props[POSTER_PROP] = next
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
  return true
}
