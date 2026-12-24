/**
 * **媒体源与能力**：本地资产字节（库内/外部文件）与远程媒体页统一成一个判别联合。
 *
 * 存储/身份仍按「字节 vs 引用」分家：本地来源来自资产库/外部引用（同步、GC、恢复归资产层），
 * 远程来源只是网页地址（不进资产索引、不随库同步）。卡片、块标、播放层、入口只读这里
 * 给出的来源与能力，不再按块类型分叉。
 */
import { assetViewUsable, mediaKindOfMime, type MediaKind } from '../core/infra/assets.ts'
import { remoteMediaOf } from '../core/infra/remote-media.ts'
import type { VideoLink, VideoSite } from '../core/infra/video-link.ts'
import { blockSourceOf, blockTypeOf, isDeleted, type AssetRef, type Block } from '../core/model/model.ts'
import { ASSET_TYPE } from '../core/model/types.ts'
import { sourceViewOf } from './asset-views.ts'

export type MediaEngineKind = 'html-video' | 'html-audio' | 'webview'

export interface MediaCapabilities {
  engine: MediaEngineKind
  /** 有画面（封面/视频帧）；音频没有画面位 */
  visual: boolean
  /** 站点能力：登录、弹幕、字幕、AI 总结 */
  site: boolean
  /** 当前时刻可记成子块（`_cite.locator.video{at}` + 右槽笔记） */
  timeNote: boolean
}

export type MediaSource =
  | { kind: 'owned'; url: string; mime: string; media: MediaKind; hash: string }
  | { kind: 'external'; url: string; mime: string; media: MediaKind; ref: AssetRef }
  | { kind: 'remote'; url: string; media: 'video'; site: VideoSite; link: VideoLink }
  | { kind: 'remote'; url: string; media: 'audio' }

export function mediaSourceOf(b: Block): MediaSource | null {
  if (isDeleted(b) || blockTypeOf(b) !== ASSET_TYPE) return null
  const source = blockSourceOf(b)
  if (!source) return null
  if (source.kind === 'remote') {
    const info = remoteMediaOf(source.url)
    if (info === null) return null
    return info.media === 'video'
      ? { kind: 'remote', url: source.url, media: 'video', site: info.site, link: info.link }
      : { kind: 'remote', url: source.url, media: 'audio' }
  }
  const view = sourceViewOf(source)
  if (!view) return null
  if (!assetViewUsable(view)) return null
  const mime = view.mime
  if (mime === undefined) return null
  const media = mediaKindOfMime(mime)
  if (media === null) return null
  if (source.kind === 'owned') {
    return { kind: 'owned', url: view.url, mime, media, hash: source.hash }
  }
  return { kind: 'external', url: view.url, mime, media, ref: source.ref }
}

/** 同一个来源的重挂键：路径、种类或版本变了才重挂引擎 */
export function mediaSourceKeyOf(source: MediaSource): string {
  return `${source.kind}:${source.media}:${source.url}`
}

/** 能力从来源种类/媒体种类派生：播放层与卡片只读这一份，不认块类型 */
export function mediaCapabilitiesOf(source: MediaSource): MediaCapabilities {
  if (source.kind === 'remote') {
    return source.media === 'video'
      ? { engine: 'webview', visual: true, site: true, timeNote: false }
      : { engine: 'html-audio', visual: false, site: false, timeNote: false }
  }
  if (source.media === 'audio') return { engine: 'html-audio', visual: false, site: false, timeNote: false }
  return { engine: 'html-video', visual: true, site: false, timeNote: true }
}
