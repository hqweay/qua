/**
 * **视频块在行里的样子**：没地址 ⇒ 一格输入框；有地址 ⇒ 封面，点一下就地播放。
 * 播放器本身不在这里，见 `media-stage.ts`。
 */
import { t } from '../../core/infra/msg.ts'
import { videoUrlOf, type Block } from '../../core/model/model.ts'
import { parseVideoLink } from '../../core/infra/video-link.ts'
import { createMediaCard } from '../../view/media-card.ts'

export interface VideoBodyDeps {
  /** 这台机器能不能就地播（网页版没有播放容器 ⇒ 点了去浏览器） */
  canPlay: boolean
  play: (blockId: string) => void
  openExternal: (url: string) => void
  setUrl: (blockId: string, url: string) => void
  /** 封面地址；还没问到 ⇒ 空串，问到了会重画这一行 */
  coverOf: (blockId: string, url: string) => string
}

export function drawVideoBody(b: Block, into: HTMLElement, deps: VideoBodyDeps): void {
  const url = videoUrlOf(b)
  const link = parseVideoLink(url)
  if (link === null) {
    into.replaceChildren(urlInput(b.id, url, deps))
    return
  }
  const action = t(deps.canPlay ? 'ui.video.play' : 'ui.video.openExternal')
  into.replaceChildren(
    createMediaCard({
      blockId: b.id,
      cover: deps.coverOf(b.id, url) || null,
      noReferrer: true,
      badge: t(link.site === 'bilibili' ? 'ui.video.bilibili' : 'ui.video.youtube'),
      play: true,
      action,
      label: action,
      activate: () => {
        if (deps.canPlay) deps.play(b.id)
        else deps.openExternal(url)
      },
    }),
  )
}

function urlInput(blockId: string, url: string, deps: VideoBodyDeps): HTMLElement {
  const input = document.createElement('input')
  input.className = 'ui-field video-url'
  input.type = 'url'
  input.spellcheck = false
  input.value = url
  input.placeholder = t('ui.video.urlPlaceholder')
  input.dataset.videoUrl = blockId
  const commit = (): void => {
    const next = input.value.trim()
    if (next !== '' && next !== url) deps.setUrl(blockId, next)
  }
  // 行里的快捷键（退格删块、回车新行）不该管这个输入框
  input.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Enter') {
      e.preventDefault()
      commit()
    }
  })
  input.addEventListener('paste', () => setTimeout(commit))
  input.addEventListener('blur', commit)
  return input
}
