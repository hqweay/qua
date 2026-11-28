/**
 * **卡片的脸**：这一块拿哪一张图当封面。
 *
 * 一块有四个投影：行（`content`）、身体槽（`_asset`）、属性值、子块。画廊卡的脸取
 * **离块最近的那一枚图**：
 *   · 块本身就是一张图（图片块）⇒ 身体槽；那一行是说明，不是脸；
 *   · 说明行里贴了图 ⇒ 行内第一枚；
 *   · 钉了一栏 ⇒ 只认那一栏（多值取第一枚，内态与外链都算）。
 *
 * ⚠️ **子块里的图不在这里找**：工作集模式下子级可能还没装载（启动只装活动页／今日窗口，
 *    查询候选行的 children 也标未知），扫它就是同一张卡「这次有封面、下次没有」——
 *    比没有封面更坏。要页卡自动出图，得先给「视图声明要子级」一条装载维度。
 * ⚠️ 钉的栏空了 ⇒ **没有封面**，不退回自动：退回等于谎称脸来自那一栏。
 */
import type { Block } from '../model/model.ts'
import { assetOf } from '../model/model.ts'
import { assetRefsOf } from '../props/props.ts'

export function coverAssetOf(block: Block, pin?: string): string {
  if (pin !== undefined && pin !== '') return assetRefsOf(block.props?.[pin])[0] ?? ''
  const body = assetOf(block)
  if (body !== '') return body
  for (const run of block.content) if (run.t === 'asset') return run.asset
  return ''
}
