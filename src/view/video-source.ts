/**
 * **可播放视频的纯判据**：一块要么是资产里的视频字节，要么是网页视频地址。
 *
 * 两种来源的字节去向不同（资产库/外部引用 vs 站点的播放页），但对播放层来说同一种：
 * 给出当前可取的那个地址与来源种类。不可播（缺字节、缺地址、认不出站点）⇒ `null`。
 */
import { assetViewUsable, isVideoMime } from '../core/infra/assets.ts'
import { parseVideoLink } from '../core/infra/video-link.ts'
import { ASSET_TYPE, isVideoBlock } from '../core/model/types.ts'
import { assetSourceOf, blockTypeOf, isDeleted, videoUrlOf, type Block } from '../core/model/model.ts'
import { sourceViewOf } from './asset-views.ts'

export type VideoSource =
  | { kind: 'online'; url: string }
  | { kind: 'asset'; url: string; mime: string }

export function videoSourceOf(b: Block): VideoSource | null {
  if (isDeleted(b)) return null
  if (isVideoBlock(b)) {
    const url = videoUrlOf(b)
    return parseVideoLink(url) === null ? null : { kind: 'online', url }
  }
  if (blockTypeOf(b) !== ASSET_TYPE) return null
  const source = assetSourceOf(b)
  if (!source) return null
  const view = sourceViewOf(source)
  if (!view || !assetViewUsable(view) || !isVideoMime(view.mime)) return null
  return { kind: 'asset', url: view.url, mime: view.mime }
}

/** 两个来源是不是同一个可播对象：地址/类型变了才需要重挂引擎 */
export function videoSourceKeyOf(source: VideoSource): string {
  return source.kind === 'online' ? `online:${source.url}` : `asset:${source.mime}:${source.url}`
}
