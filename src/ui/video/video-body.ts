/**
 * **视频块在行里的样子**：没地址 ⇒ 一格输入框；有地址 ⇒ 封面，点一下就地播放。
 * 播放器本身不在这里，见 `video-stage.ts`。
 */
import { t } from '../../core/infra/msg.ts'
import { videoUrlOf, type Block } from '../../core/model/model.ts'
import { parseVideoLink } from '../../core/infra/video-link.ts'
import { createIcon } from '../../view/icons.ts'

export interface VideoBodyDeps {
  /** 这台机器能不能就地播（网页版没有播放容器 ⇒ 点了去浏览器） */
  canPlay: boolean
  play: (blockId: string, url: string) => void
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
  const slot = document.createElement('button')
  slot.type = 'button'
  slot.className = 'video-slot'
  slot.dataset.videoSlot = b.id
  slot.setAttribute('aria-label', t(deps.canPlay ? 'ui.video.play' : 'ui.video.openExternal'))
  const cover = deps.coverOf(b.id, url)
  if (cover !== '') {
    const img = document.createElement('img')
    img.className = 'video-slot-cover'
    img.alt = ''
    img.draggable = false
    // B 站的图床会拒绝带来源的请求
    img.referrerPolicy = 'no-referrer'
    img.src = cover
    img.addEventListener('error', () => img.remove(), { once: true })
    slot.append(img)
  }
  const play = document.createElement('span')
  play.className = 'video-slot-play'
  play.append(createIcon('play'))
  const site = document.createElement('span')
  site.className = 'video-slot-site'
  site.textContent = t(link.site === 'bilibili' ? 'ui.video.bilibili' : 'ui.video.youtube')
  slot.append(play, site)
  slot.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (deps.canPlay) deps.play(b.id, url)
    else deps.openExternal(url)
  })
  into.replaceChildren(slot)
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
