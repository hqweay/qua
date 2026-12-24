/**
 * **媒体块的装配**：远程媒体插块与站点信息、统一播放层、把总结写回笔记。
 *
 * 本地视频/音频的字节入库与卡片由 `wiring/assets.ts` 管；这里只管远程来源与
 * 所有来源共用的播放层。两者共用 `mediaSourceOf` 与同一个 `MediaStage`。
 */
import {
  blockSourceOf,
  blockTypeOf,
  isDeleted,
  remoteUrlOf,
  writeBlockContent,
  writeBlockSource,
  type Block,
} from '../../core/model/model.ts'
import { ASSET_TYPE } from '../../core/model/types.ts'
import { textRuns } from '../../core/model/runs.ts'
import { remoteMediaOf } from '../../core/infra/remote-media.ts'
import { isShortVideoLink, parseVideoLink, videoPageUrl } from '../../core/infra/video-link.ts'
import { t } from '../../core/infra/msg.ts'
import type { LibraryBridge } from '../../core/storage/ipc-adapter.ts'
import type { TxRun } from '../commands/types.ts'
import { MediaStage } from '../../ui/media/media-stage.ts'
import { mediaSourceOf } from '../../view/media-source.ts'

export interface MediaDeps {
  bridge: Partial<LibraryBridge> | null
  find: (id: string) => Block | undefined
  run: TxRun
  copy: (value: string) => void
  writeImage: (image: Blob) => void
  editDescription: (id: string) => void
  remove: (id: string) => void
  repaint: (id: string) => void
  /** 把当前播放时刻记成媒体块的子块 */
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
  /** 在 afterId 后面新建一个远程媒体块（返回新块 id） */
  insertAfter: (id: string, url: string) => string | null
  /** 把正文里那条链接变成媒体块：整行就它一条 ⇒ 原地变；否则放到下一行 */
  fromLink: (linkId: string, url: string) => string | null
  openExternal: (url: string) => void
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

interface MediaInfo {
  url: string
  title: string
  cover: string
}

export function setupMedia(deps: MediaDeps): {
  insert: (o: { url: string } & ({ blockId: string } | { afterId: string } | { linkId: string })) => boolean
  stage: MediaStage
  coverOf: (blockId: string, url: string) => string
  canPlay: () => boolean
} {
  const { bridge } = deps
  /** 地址 → 标题与封面（问不到也记着，不反复问） */
  const known = new Map<string, MediaInfo | null>()
  const asking = new Map<string, Promise<MediaInfo | null>>()

  const infoOf = (url: string): Promise<MediaInfo | null> => {
    if (known.has(url)) return Promise.resolve(known.get(url) ?? null)
    let p = asking.get(url)
    if (p === undefined) {
      p = Promise.resolve(bridge?.videoInfo?.(url))
        .then((raw) => {
          const r = raw as (Partial<MediaInfo> & { ok?: boolean }) | undefined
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

  const stage = new MediaStage({
    source: id => {
      const block = deps.find(id)
      return block && !isDeleted(block) ? mediaSourceOf(block) : null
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
      if (!b || remoteUrlOf(b) !== url || info === null) return
      if (info.title !== '' && b.content.length === 0) deps.run((tx) => tx.patch(blockId, (x) => writeBlockContent(x, textRuns(info.title))))
      else deps.repaint(blockId)
    })
  }

  const insert: (o: { url: string } & ({ blockId: string } | { afterId: string } | { linkId: string })) => boolean = (o) => {
    const place = (url: string): boolean => {
      let id: string | null = null
      if ('blockId' in o) {
        const b = deps.find(o.blockId)
        if (!b || blockTypeOf(b) !== ASSET_TYPE) return false
        const current = blockSourceOf(b)
        if (current !== null && current.kind !== 'remote') return false
        if (current?.kind === 'remote' && current.url === url) return true
        deps.run((tx) => tx.patch(o.blockId, (x) => writeBlockSource(x, { kind: 'remote', url })))
        id = o.blockId
      } else if ('afterId' in o) id = deps.insertAfter(o.afterId, url)
      else id = deps.fromLink(o.linkId, url)
      if (id === null) return false
      if (remoteMediaOf(url)?.media === 'video') fillTitle(id, url)
      return true
    }
    const link = parseVideoLink(o.url)
    if (link !== null) return place(videoPageUrl(link))
    if (remoteMediaOf(o.url)?.media === 'audio') return place(o.url)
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
    canPlay: () => bridge?.videoInfo !== undefined,
    coverOf: (id, url) => {
      if (!known.has(url)) void infoOf(url).then((info) => (info === null ? undefined : deps.repaint(id)))
      return known.get(url)?.cover ?? ''
    },
  }
}
