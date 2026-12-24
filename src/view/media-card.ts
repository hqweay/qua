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
  /** 目标封面暂时拿不到地址（库内资产地址异步就绪）：保留旧封面，别当「没有封面」摘掉 */
  coverPending?: boolean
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

interface CoverSlot {
  img: HTMLImageElement
  url: string
}

/** 每个块最后一次成功显示的封面：行重画时移除的是新节点，旧地址/节点仍可复用。 */
const coverSlots = new Map<string, CoverSlot>()
const coverTokens = new Map<string, number>()

function makeCoverImg(model: MediaCardModel): HTMLImageElement {
  const img = document.createElement('img')
  img.className = 'media-card-cover'
  img.alt = ''
  img.draggable = false
  img.decoding = 'async'
  if (model.noReferrer) img.referrerPolicy = 'no-referrer'
  return img
}

function insertCover(frame: HTMLElement, img: HTMLImageElement): void {
  const icon = frame.firstElementChild
  if (icon) icon.insertAdjacentElement('afterend', img)
  else frame.prepend(img)
}

function guardCoverError(img: HTMLImageElement, blockId: string): void {
  img.addEventListener(
    'error',
    () => {
      img.remove()
      const slot = coverSlots.get(blockId)
      if (slot && slot.img === img) coverSlots.delete(blockId)
    },
    { once: true },
  )
}

/**
 * **封面切换不闪**：新图先在游离 `<img>` 里加载，旧封面继续留在卡上；
 * 加载成功才用已经就绪的新节点替换旧节点，失败才退占位。库内 URL 异步就绪时
 * `coverPending` 保留旧封面，不先摘成图标；同一地址的直接重画复用已加载节点。
 */
function mountCover(frame: HTMLElement, model: MediaCardModel): void {
  const id = model.blockId
  const token = (coverTokens.get(id) ?? 0) + 1
  coverTokens.set(id, token)
  const pending = model.coverPending === true
  const desired = pending ? undefined : (model.cover ?? null)
  const slot = coverSlots.get(id)

  if (desired === undefined) {
    if (!slot) return
    const img = slot.img.isConnected ? makeCoverImg(model) : slot.img
    if (img !== slot.img) {
      img.dataset.coverUrl = slot.url
      img.src = slot.url
      guardCoverError(img, id)
    }
    insertCover(frame, img)
    return
  }

  if (desired === null || desired === '') {
    coverSlots.delete(id)
    return
  }

  if (slot && slot.url === desired) {
    const img = slot.img.isConnected ? makeCoverImg(model) : slot.img
    if (img !== slot.img) {
      img.dataset.coverUrl = desired
      img.src = desired
      guardCoverError(img, id)
    }
    insertCover(frame, img)
    return
  }

  let shown: HTMLImageElement | null = null
  if (slot) {
    shown = slot.img.isConnected ? makeCoverImg(model) : slot.img
    if (shown !== slot.img) {
      shown.dataset.coverUrl = slot.url
      shown.src = slot.url
      guardCoverError(shown, id)
    }
    insertCover(frame, shown)
  }

  const loader = makeCoverImg(model)
  loader.dataset.coverUrl = desired
  loader.onload = () => {
    if (coverTokens.get(id) !== token) return
    insertCover(frame, loader)
    shown?.remove()
    coverSlots.set(id, { img: loader, url: desired })
    loader.onload = null
    loader.onerror = null
    guardCoverError(loader, id)
  }
  loader.onerror = () => {
    if (coverTokens.get(id) !== token) return
    coverSlots.delete(id)
    shown?.remove()
    loader.remove()
  }
  loader.src = desired
}

export function createMediaCard(model: MediaCardModel): HTMLElement {
  const card = document.createElement('span')
  card.className = model.activate ? 'media-card media-card-open' : 'media-card'
  card.contentEditable = 'false'

  const frame = document.createElement('span')
  frame.className = 'media-card-frame'
  frame.dataset.mediaSlot = model.blockId
  frame.append(createIcon(model.icon ?? 'film'))
  mountCover(frame, model)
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
