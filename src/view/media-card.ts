/**
 * **媒体卡**：本地媒体资产与远程媒体的同一张卡。
 *
 * 来源只改徽标与元信息（站点名/文件大小/资产状态）；点击后的播放层统一在
 * `ui/media/media-stage.ts`，按卡框架上的 `data-media-slot` 贴上去原地播放。
 */
import { t } from '../core/infra/msg.ts'
import { createIcon } from './icons.ts'

export interface MediaCardModel {
  blockId: string
  cover?: string | null
  /** 无封面时占位图标（默认 film；音频用 audio-lines） */
  icon?: string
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
  /** 卡片右上角的封面入口：传入触发按钮作浮层锚点 */
  onSetCover?: (trigger: HTMLElement) => void
}

export function createMediaCard(model: MediaCardModel): HTMLElement {
  const card = document.createElement('span')
  card.className = model.activate ? 'media-card media-card-open' : 'media-card'
  card.contentEditable = 'false'

  const frame = document.createElement('span')
  frame.className = 'media-card-frame'
  frame.dataset.mediaSlot = model.blockId
  frame.append(createIcon(model.icon ?? 'film'))
  if (model.cover) {
    const img = document.createElement('img')
    img.className = 'media-card-cover'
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
    play.className = 'media-card-play'
    play.append(createIcon('play'))
    frame.append(play)
  }
  if (model.onSetCover) {
    const setCover = document.createElement('button')
    setCover.type = 'button'
    setCover.className = 'media-card-cover-btn'
    setCover.dataset.tip = t('ui.cover.configure')
    setCover.setAttribute('aria-label', t('ui.cover.configure'))
    setCover.append(createIcon('image-plus', 'sm'))
    setCover.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      model.onSetCover!(setCover)
    })
    setCover.addEventListener('keydown', (e) => {
      e.stopPropagation()
    })
    frame.append(setCover)
  }

  const head = document.createElement('span')
  head.className = 'media-card-head'
  const badge = document.createElement('span')
  badge.className = 'media-card-badge'
  badge.textContent = model.badge
  head.append(badge)
  if (model.detail) {
    const detail = document.createElement('span')
    detail.className = 'media-card-detail ui-ellipsis ui-ellipsis-grow'
    detail.textContent = model.detail
    head.append(detail)
  }
  for (const extra of model.badges ?? []) head.append(extra)
  if (model.action) {
    const act = document.createElement('span')
    act.className = 'media-card-act'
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
