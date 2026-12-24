/**
 * **视频块的装配**：放块、问标题与封面、接播放层、把总结写回笔记。
 */
import { VIDEO_PROP, isDeleted, videoUrlOf, type Block } from '../../core/model/model.ts'
import { isVideoBlock } from '../../core/model/types.ts'
import { writeBlockContent } from '../../core/model/model.ts'
import { textRuns } from '../../core/model/runs.ts'
import { isShortVideoLink, parseVideoLink, videoPageUrl } from '../../core/infra/video-link.ts'
import { t } from '../../core/infra/msg.ts'
import type { App } from '../../core/infra/ports.ts'
import type { LibraryBridge } from '../../core/storage/ipc-adapter.ts'
import type { TxRun } from '../commands/types.ts'
import { drawVideoBody } from '../../ui/video/video-body.ts'
import { VideoStage } from '../../ui/video/video-stage.ts'
import { videoSourceOf } from '../../view/video-source.ts'

export interface VideoDeps {
  bridge: Partial<LibraryBridge> | null
  find: (id: string) => Block | undefined
  run: TxRun
  copy: (value: string) => void
  writeImage: (image: Blob) => void
  editDescription: (id: string) => void
  remove: (id: string) => void
  repaint: (id: string) => void
  /** 把当前播放时刻记成视频块的子块 */
  captureNote: (blockId: string, at: number) => void
  /** 在右槽打开这一块的笔记列 */
  openInDock: (blockId: string) => void
  danmaku: () => boolean
  setDanmaku: (on: boolean) => void
  canSummarize: () => boolean
  /** 问一次模型；失败抛出一句能给人看的话 */
  ask: (system: string, user: string) => Promise<string>
  /** 在这一块下面接一段 Markdown（一次撤销） */
  append: (parentId: string, markdown: string) => boolean
  insertAfter: (id: string, url: string) => string | null
  /** 把正文里那条链接变成视频块：整行就它一条 ⇒ 原地变；否则放到下一行 */
  fromLink: (linkId: string, url: string) => string | null
  openExternal: (url: string) => void
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

interface VideoInfo {
  url: string
  title: string
  cover: string
}

export function setupVideo(deps: VideoDeps): {
  draw: (b: Block, into: HTMLElement) => void
  insert: App['insertVideo']
  stage: VideoStage
} {
  const { bridge } = deps
  /** 地址 → 标题与封面（问不到也记着，不反复问） */
  const known = new Map<string, VideoInfo | null>()
  const asking = new Map<string, Promise<VideoInfo | null>>()

  const infoOf = (url: string): Promise<VideoInfo | null> => {
    if (known.has(url)) return Promise.resolve(known.get(url) ?? null)
    let p = asking.get(url)
    if (p === undefined) {
      p = Promise.resolve(bridge?.videoInfo?.(url))
        .then((raw) => {
          const r = raw as (Partial<VideoInfo> & { ok?: boolean }) | undefined
          return r?.ok === true && typeof r.url === 'string' ? { url: r.url, title: r.title ?? '', cover: r.cover ?? '' } : null
        })
        .catch(() => null)
        .then((info) => {
          known.set(url, info)
          asking.delete(url)
          return info
        })
      asking.set(url, p)
    }
    return p
  }

  const stage = new VideoStage({
    source: id => {
      const block = deps.find(id)
      return block && !isDeleted(block) ? videoSourceOf(block) : null
    },
    copy: deps.copy,
    writeImage: deps.writeImage,
    editDescription: deps.editDescription,
    remove: deps.remove,
    setUrl: (blockId, url) => void insert({ blockId, url }),
    failed: () => deps.toast(t('ui.video.unavailable'), 'warn'),
    danmaku: deps.danmaku,
    setDanmaku: deps.setDanmaku,
    login: async (site) => (await bridge?.videoLogin?.(site)) === true,
    logout: async (site) => bridge?.videoLogout?.(site),
    loggedIn: async (site) => (await bridge?.videoLoggedIn?.(site)) === true,
    canSummarize: deps.canSummarize,
    summarize: async (blockId, transcript) => {
      try {
        const text = await deps.ask(t('ui.video.summaryPrompt'), transcript)
        // 等模型的这段时间块可能被删了
        if (!deps.find(blockId)) return
        const body = text.trim().split('\n').map((l) => `  ${l}`).join('\n')
        deps.append(blockId, `- ${t('ui.video.summaryTitle')}\n${body}`)
      } catch (err) {
        deps.toast(t('ui.video.summaryFailed', { reason: err instanceof Error ? err.message : String(err) }), 'warn')
      }
    },
    openExternal: deps.openExternal,
    captureNote: deps.captureNote,
    openInDock: deps.openInDock,
  })

  /** 放好之后补标题；用户已经写了就不动 */
  const fillTitle = (blockId: string, url: string): void => {
    void infoOf(url).then((info) => {
      const b = deps.find(blockId)
      if (!b || videoUrlOf(b) !== url || info === null) return
      if (info.title !== '' && b.content.length === 0) deps.run((tx) => tx.patch(blockId, (x) => writeBlockContent(x, textRuns(info.title))))
      else deps.repaint(blockId)
    })
  }

  const insert: App['insertVideo'] = (o) => {
    const place = (url: string): boolean => {
      let id: string | null = null
      if ('blockId' in o) {
        const b = deps.find(o.blockId)
        if (!b || !isVideoBlock(b)) return false
        if (videoUrlOf(b) === url) return true
        deps.run((tx) => tx.patch(o.blockId, (x) => {
          x.props = { ...(x.props ?? {}), [VIDEO_PROP]: url }
        }))
        id = o.blockId
      } else if ('afterId' in o) id = deps.insertAfter(o.afterId, url)
      else id = deps.fromLink(o.linkId, url)
      if (id === null) return false
      fillTitle(id, url)
      return true
    }
    const link = parseVideoLink(o.url)
    if (link !== null) return place(videoPageUrl(link))
    if (!isShortVideoLink(o.url) || !bridge?.videoInfo) {
      deps.toast(t('ui.video.badUrl'), 'warn')
      return true
    }
    void infoOf(o.url).then((info) => {
      if (info === null || !place(info.url)) deps.toast(t('ui.video.badUrl'), 'warn')
    })
    return true
  }

  return {
    stage,
    insert,
    draw: (b, into) =>
      drawVideoBody(b, into, {
        canPlay: bridge?.videoInfo !== undefined,
        play: (id) => void stage.open(id),
        openExternal: deps.openExternal,
        setUrl: (blockId, url) => void insert({ blockId, url }),
        coverOf: (id, url) => {
          if (!known.has(url)) void infoOf(url).then((info) => (info === null ? undefined : deps.repaint(id)))
          return known.get(url)?.cover ?? ''
        },
      }),
  }
}
