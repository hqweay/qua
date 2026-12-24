/**
 * **视频卡**：本地视频资产与在线视频共用的一张封面卡。
 *
 * 来源只改徽标与元信息（站点名/文件大小/资产状态）；点击后的播放层统一在
 * `ui/video/video-stage.ts`，按卡框架上的 `data-video-slot` 贴上去原地播放。
 */
import { createIcon } from './icons.ts'

export interface VideoCardModel {
  blockId: string
  cover?: string | null
  /** 封面来自外站图床（B 站）时禁 referrer */
  noReferrer?: boolean
  badge: string
  detail?: string
  /** 资产来源/状态徽标（外部、缺失、离线等）；由调用方按自己的数据造 */
  badges?: readonly HTMLElement[]
  /** 帧上显示播放图标（能播/能去浏览器打开） */
  play?: boolean
  action?: string
  label?: string
  title?: string
  /** 有 ⇒ 整卡可点、可键盘激活；不接就是只读状态卡 */
  activate?: () => void
}

export function createVideoCard(model: VideoCardModel): HTMLElement {
  const card = document.createElement('span')
  card.className = model.activate ? 'video-card video-card-open' : 'video-card'
  card.contentEditable = 'false'

  const frame = document.createElement('span')
  frame.className = 'video-card-frame'
  frame.dataset.videoSlot = model.blockId
  frame.append(createIcon('film'))
  if (model.cover) {
    const img = document.createElement('img')
    img.className = 'video-card-cover'
    img.alt = ''
    img.draggable = false
    img.loading = 'lazy'
    if (model.noReferrer) img.referrerPolicy = 'no-referrer'
    img.src = model.cover
    img.addEventListener('error', () => img.remove(), { once: true })
    frame.append(img)
  }
  if (model.play) {
    const play = document.createElement('span')
    play.className = 'video-card-play'
    play.append(createIcon('play'))
    frame.append(play)
  }

  const head = document.createElement('span')
  head.className = 'video-card-head'
  const badge = document.createElement('span')
  badge.className = 'video-card-badge'
  badge.textContent = model.badge
  head.append(badge)
  if (model.detail) {
    const detail = document.createElement('span')
    detail.className = 'video-card-detail ui-ellipsis ui-ellipsis-grow'
    detail.textContent = model.detail
    head.append(detail)
  }
  for (const extra of model.badges ?? []) head.append(extra)
  if (model.action) {
    const act = document.createElement('span')
    act.className = 'video-card-act'
    act.setAttribute('aria-hidden', 'true')
    act.textContent = model.action
    head.append(act)
  }
  card.append(frame, head)

  const activate = model.activate
  if (activate) {
    const label = model.label ?? model.action ?? model.badge
    card.setAttribute('role', 'button')
    card.tabIndex = 0
    card.title = model.title ?? label
    card.setAttribute('aria-label', label)
    card.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      activate()
    })
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      activate()
    })
  }
  return card
}
