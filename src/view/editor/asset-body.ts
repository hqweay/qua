/**
 * **图片块的身体**：把 `_asset` 那个 hash 画成一张图（或它的两种失败态）。
 *
 * 与行内原子共用同一套「此刻长什么样」（`view/asset-views.ts`）：状态由索引与
 * `<img>` 的 error 现算，不落盘；`missing`（库里没有这份字节）与 `unavailable`
 * （资产库本身打不开）分开画 —— 两种失败给用户的动作不同，一个去找文件，一个去修存储。
 *
 * 为什么这里没有编辑器：图片没有可编辑的身体。编辑的是**行**（说明）与它的尺寸/对齐
 * （属性），身体只是一次渲染 —— 与代码块不同，不需要 CM6 岛、不需要回收表。
 *
 * ## 宽度与对齐
 *
 * 宽度是**占文本列的比例**（`_w`，缺键＝铺满），住块上不住资产：同一张图两处露面
 * 可以不同大小（资产的 w/h 说的是字节本身的像素尺寸）。
 * 拖右边缘那颗把手改宽度：拖的过程只改内联样式（不写库、不进撤销栈），
 * 松手才写一次 —— 否则一次拖拽会攒出几十格撤销。
 *
 * ⚠️ 宽高按索引里的像素尺寸先占位（`aspect-ratio` 由 width/height 属性推出）：
 *    字节还没解码时行高不塌，虚拟化的离屏量也量得准。
 */
import { t } from '../../core/infra/msg.ts'
import {
  MIN_ASSET_WIDTH,
  assetAlignOf,
  assetWidthOf,
  plainText,
  assetSourceOf,
  type AssetSource,
  type Block,
} from '../../core/index.ts'
import {
  assetKindOf,
  assetThumbUrl,
  assetViewUsable,
  bookIconName,
  bookKindOf,
  externalThumbUrl,
  isImageMime,
  type AssetView,
  type BookKind,
} from '../../core/infra/assets.ts'
import { formatBytesOf, markSourceMissing, sourceViewOf } from '../asset-views.ts'
import { ensureSourceProbe } from '../source-status.ts'
import { createIcon } from '../icons.ts'

export interface AssetBodyHooks {
  /**
   * 拖拽结束：把新宽度交回装配层写库（比例，`(0,1]`；`1` ＝ 铺满）。
   * 不接 ⇒ 不画把手（静态投影里没有可拖的东西）。
   */
  onResize?: (w: number) => void
  /**
   * 点这张图：交回装配层开 lightbox（与行内原子同一条手势）。
   *
   * 为什么块级也要 lightbox：块可以窄于图（`_w`），窄了之后**图就真的变小了**——
   * 这时候「点开看原图」不是重复，而是把「我看不清」那一格还回来。
   * 不接 ⇒ 点了什么都不做（静态投影没有可放大的面）。
   */
  onOpen?: (anchor: HTMLElement) => void
  /**
   * 点书卡进阅读面。不接 ⇒ 书卡不可点（静态投影没有可换的面）。
   */
  onOpenBook?: (blockId: string) => void
  /** 这本书的阅读进度（0..1）；没有读过／不是书 ⇒ `null`（不画进度条） */
  bookProgress?: (blockId: string) => number | null
  /** 点视频卡进播放面。不接 ⇒ 卡不可点（静态投影没有可换的面）。 */
  onOpenVideo?: (blockId: string) => void
}

export function drawAssetBody(b: Block, into: HTMLElement, hooks: AssetBodyHooks = {}): void {
  into.textContent = ''
  const w = assetWidthOf(b)
  into.style.setProperty('--asset-w', String(w))
  const source = assetSourceOf(b)
  if (!source) {
    into.appendChild(placeholder('image-off', t('ui.asset.blockNoHash')))
    return
  }
  const view = sourceViewOf(source)
  /**
   * 画**哪种卡**看来源声明（外部引用总带着 `_ref.mime`），画**哪一态**看
   * 设备探测结果。先问状态再选卡，会让离线/在途的外部文件退化成一行文字占位，
   * 版式在「重连」那一刻跳一下。
   */
  ensureSourceProbe(source)
  const mime = source.kind === 'external' ? source.ref.mime : view.mime
  const kind = assetKindOf(mime)
  /**
   * **书卡**：书是字节，不是字——身体只画格式徽章与进度，点它才进阅读面。
   * 卡本身不启引擎（封面要渲首页／解压 manifest，那是阅读面的事）。
   */
  if (kind === 'book') {
    const bookKind = bookKindOf(mime)
    if (bookKind !== null) {
      into.appendChild(bookCard(b, bookKind, view, source, hooks))
      return
    }
  }
  if (kind === 'video') {
    into.appendChild(videoCard(b, view, source, hooks))
    return
  }
  if (!assetViewUsable(view) || !isImageMime(view.mime)) {
    /**
     * 非图片（pdf／zip…）在这一格没有打开通道，不假装能开：画一枚带 mime 的占位。
     * 真要看它，走行内原子那一条（lightbox／详情）或未来的文件块。
     */
    into.appendChild(
      isImageMime(mime)
        ? imageStatePlaceholder(stateIconOf(view.state), stateTextOf(view))
        : placeholder(stateIconOf(view.state), stateTextOf(view)),
    )
    return
  }
  const fig = document.createElement('span')
  fig.className = 'asset-figure'
  fig.dataset.assetAlign = assetAlignOf(b)
  /**
   * 上界＝**这张图的像素宽**：默认铺满列宽，但不把小图拉大（放大 64px 图标只会更模糊）。
   * 拖窄时按比例缩（`--asset-w` 在宿主上，figure 用百分比读它）。
   */
  if (view.w !== undefined) fig.style.maxWidth = `${view.w}px`
  const img = document.createElement('img')
  img.className = 'asset-block-img'
  img.src = view.url
  // 说明当 alt；作者没写说明时给一句通用描述（文件名不再是正文，也不再冒充作者的话）
  img.alt = plainText(b.content).trim() || t('ui.props.assetAlt')
  /**
   * ⚠️ 不能拖：块级的拖拽归 `.blk` 的把手，让浏览器拖这张图会拖出一个没有 `_asset`
   *    的裸 `<img>`（与行内原子同一条教训）。
   */
  img.draggable = false
  if (view.w !== undefined && view.h !== undefined) {
    img.width = view.w
    img.height = view.h
  }
  /**
   * 字节到底在不在由浏览器回答（索引里有这一行，不代表文件还在）。
   * 上锁之后 `onAssetsChange` 会重画引用了这个 hash 的行 —— 这里**不自己重画**，
   * 否则同一次失败会被画两遍。
   */
  img.addEventListener('error', () => markSourceMissing(source), { once: true })
  fig.appendChild(img)
  if (source.kind === 'external') fig.appendChild(externalBadge())
  if (view.state === 'changed') fig.appendChild(stateBadge(t('ui.asset.stateChanged'), 'changed'))
  if (hooks.onOpen) {
    fig.classList.add('asset-figure-open')
    fig.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      hooks.onOpen!(fig)
    })
  }
  if (hooks.onResize) {
    // 拖不过这张图自己的像素宽：再宽也只是把一个分数写进库，屏幕上什么都不变
    const cap = view.w !== undefined ? view.w : Infinity
    fig.appendChild(resizeGrip(into, w, cap, hooks.onResize))
  }
  into.appendChild(fig)
}

/**
 * 右边缘那颗拖拽把手。
 *
 * 为什么指针事件挂在把手上、移动监听到 `window`：拖出图外还要继续跟手，
 * 只挂在把手上会因为指针离开而断。`pointercancel` 与 `pointerup` 同一收口
 * （拖到窗口外松手不该留下一个只改了样式的半成品）。
 */
function resizeGrip(
  host: HTMLElement,
  startW: number,
  naturalW: number,
  onResize: (w: number) => void,
): HTMLElement {
  const grip = document.createElement('span')
  grip.className = 'asset-resize'
  grip.dataset.assetResize = ''
  grip.contentEditable = 'false'
  grip.dataset.tip = t('ui.asset.resizeHint')
  grip.setAttribute('aria-label', t('ui.asset.resizeHint'))

  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    /**
     * 文本列宽＝**宿主**的宽（宿主恒为整列；图的宽是列宽 × `--asset-w`）。
     * 上界＝图的像素宽 ÷ 列宽：拖到自然尺寸为止，再拖也不写一个看不见的分数。
     */
    const col = host.getBoundingClientRect().width
    if (col <= 0) return
    const maxW = Math.min(1, naturalW / col)
    const startX = e.clientX
    let next = startW
    const move = (ev: PointerEvent): void => {
      next = Math.min(maxW, Math.max(MIN_ASSET_WIDTH, startW + (ev.clientX - startX) / col))
      host.style.setProperty('--asset-w', String(next))
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      // 回到「库里那个值」：比例没变时不留一个只改了样式的偏差
      if (Math.abs(next - startW) < 0.005) host.style.setProperty('--asset-w', String(startW))
      else onResize(next)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  })
  /** 双击把手＝铺满（拖到最宽也行，但不用对准） */
  grip.addEventListener('dblclick', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (Math.abs(startW - 1) > 0.005) onResize(1)
  })
  // 把手是 chrome：按下不该把光标送进正文，也不该起拖块
  grip.addEventListener('pointerup', (e) => e.stopPropagation())
  grip.addEventListener('click', (e) => e.stopPropagation())
  return grip
}

/**
 * **书卡**：封面 ＋ 格式徽章 ＋ 字节量 ＋ 进度条。书名不画。
 *
 * 书名已经是这一行的正文（正文＝这一行说的话），再画一遍就是同一句话两个位置。
 * 封面是**设备缓存里的视觉索引**（`qua-thumb`），不是第二份内容：取不到就退回
 * 格式图标，卡本身不启阅读引擎。
 */
function bookCard(block: Block, kind: BookKind, view: AssetView, source: AssetSource, hooks: AssetBodyHooks): HTMLElement {
  const card = document.createElement('span')
  card.className = 'asset-book'
  card.dataset.bookKind = kind
  card.dataset.assetAlign = assetAlignOf(block)
  card.contentEditable = 'false'

  const cover = document.createElement('span')
  cover.className = 'asset-book-cover'
  const coverImg = document.createElement('img')
  coverImg.className = 'asset-cover-img'
  coverImg.alt = ''
  coverImg.draggable = false
  coverImg.loading = 'lazy'
  coverImg.src = source.kind === 'owned' ? assetThumbUrl(source.hash) : externalThumbUrl(source.ref)
  coverImg.addEventListener('error', () => coverImg.remove(), { once: true })
  cover.append(createIcon(bookIconName(kind)), coverImg)

  const main = document.createElement('span')
  main.className = 'asset-book-main'
  const head = document.createElement('span')
  head.className = 'asset-book-head'
  head.appendChild(createIcon(bookIconName(kind), 'sm'))
  const badge = document.createElement('span')
  badge.className = 'asset-book-badge'
  badge.textContent = kind === 'pdf' ? 'PDF' : 'EPUB'
  head.appendChild(badge)
  if (view.size !== undefined) {
    const size = document.createElement('span')
    size.className = 'asset-book-size ui-ellipsis ui-ellipsis-grow'
    size.textContent = formatBytesOf(view.size)
    head.appendChild(size)
  }
  if (source.kind === 'external') head.appendChild(externalBadge())
  const state = stateBadgeOf(view)
  if (state) head.appendChild(state)

  /**
   * **整卡是唯一点击目标**：pill 只是它的视觉动作提示（读屏与键盘都落在卡上），
   * 不是第二个按钮。pdf/epub 共用这一条入口——格式差异只在引擎里。
   * 状态不可用（离线/缺失/无权限）时卡不可点：给一句话，不打开一张空面。
   */
  const openable = hooks.onOpenBook !== undefined && assetViewUsable(view)
  if (openable) {
    const pill = document.createElement('span')
    pill.className = 'asset-book-act'
    pill.setAttribute('aria-hidden', 'true')
    pill.textContent = t('ui.asset.bookRead')
    head.appendChild(pill)
  }
  main.appendChild(head)
  card.append(cover, main)

  /**
   * 进度行**只在这本书读过时存在**：没读过不画 0%（「没读过」与「读到开头」是两件事）。
   * 分母来自上一次读到的总页数，与书卡之外的任何读数共用 `readingFractionOf`。
   */
  const pct = hooks.bookProgress?.(block.id) ?? null
  if (pct !== null) {
    const meter = document.createElement('span')
    meter.className = 'asset-book-meter'
    const bar = document.createElement('span')
    bar.className = 'asset-book-progress'
    bar.setAttribute('role', 'progressbar')
    bar.setAttribute('aria-valuemin', '0')
    bar.setAttribute('aria-valuemax', '100')
    bar.setAttribute('aria-valuenow', String(Math.round(pct * 100)))
    const fill = document.createElement('span')
    fill.className = 'asset-book-progress-fill'
    fill.style.width = `${Math.round(Math.min(1, Math.max(0, pct)) * 100)}%`
    bar.appendChild(fill)
    const read = document.createElement('span')
    read.className = 'asset-book-read'
    read.textContent = `${Math.round(pct * 100)}%`
    meter.append(bar, read)
    main.appendChild(meter)
  }

  if (openable) {
    card.classList.add('asset-book-open')
    card.setAttribute('role', 'button')
    card.tabIndex = 0
    card.title = t('ui.asset.bookOpen')
    card.setAttribute('aria-label', t('ui.asset.bookOpen'))
    card.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      hooks.onOpenBook!(block.id)
    })
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      hooks.onOpenBook!(block.id)
    })
  }
  return card
}

/**
 * **视频卡**：封面 ＋ 播放键。不内联 `<video>`——播放器住稳定的「面」里，
 * 行只做索引；否则长文档虚拟化/重画会把播放实例一起换掉。
 */
function videoCard(block: Block, view: AssetView, source: AssetSource, hooks: AssetBodyHooks): HTMLElement {
  const card = document.createElement('span')
  card.className = 'asset-video'
  card.dataset.assetAlign = assetAlignOf(block)
  card.contentEditable = 'false'

  const frame = document.createElement('span')
  frame.className = 'asset-video-frame'
  frame.appendChild(createIcon('film'))
  const coverImg = document.createElement('img')
  coverImg.className = 'asset-cover-img'
  coverImg.alt = ''
  coverImg.draggable = false
  coverImg.loading = 'lazy'
  coverImg.src = source.kind === 'owned' ? assetThumbUrl(source.hash) : externalThumbUrl(source.ref)
  coverImg.addEventListener('error', () => coverImg.remove(), { once: true })
  frame.appendChild(coverImg)
  const play = document.createElement('span')
  play.className = 'asset-video-play'
  play.appendChild(createIcon('play', 'sm'))
  const usable = assetViewUsable(view)
  if (usable) frame.appendChild(play)

  const head = document.createElement('span')
  head.className = 'asset-video-head'
  const badge = document.createElement('span')
  badge.className = 'asset-book-badge'
  badge.textContent = 'VIDEO'
  head.appendChild(badge)
  if (view.size !== undefined) {
    const size = document.createElement('span')
    size.className = 'asset-book-size ui-ellipsis ui-ellipsis-grow'
    size.textContent = formatBytesOf(view.size)
    head.appendChild(size)
  }
  if (source.kind === 'external') head.appendChild(externalBadge())
  const state = stateBadgeOf(view)
  if (state) head.appendChild(state)
  const act = document.createElement('span')
  act.className = 'asset-book-act'
  act.setAttribute('aria-hidden', 'true')
  act.textContent = t('ui.asset.videoOpen')
  head.appendChild(act)

  card.append(frame, head)
  if (hooks.onOpenVideo && usable) {
    const open = (): void => hooks.onOpenVideo!(block.id)
    card.classList.add('asset-video-open')
    card.setAttribute('role', 'button')
    card.tabIndex = 0
    const fileName = source.kind === 'external' ? (source.ref.path.split('/').pop() ?? '') : ''
    const label = fileName ? `${t('ui.asset.videoOpen')} · ${fileName}` : t('ui.asset.videoOpen')
    card.title = label
    card.setAttribute('aria-label', label)
    card.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      open()
    })
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      open()
    })
  }
  return card
}

/** 「外部」徽标：外部文件不随库备份/同步，必须在卡上说出来。 */
function externalBadge(): HTMLElement {
  const badge = document.createElement('span')
  badge.className = 'asset-source-badge'
  badge.textContent = t('ui.asset.external')
  badge.title = t('ui.asset.externalTip')
  return badge
}

/** 状态徽标（与「外部」徽标同一形状；换形会让状态在卡上跳一档）。 */
function stateBadge(text: string, state: string): HTMLElement {
  const badge = document.createElement('span')
  badge.className = 'asset-source-badge'
  badge.dataset.assetState = state
  badge.textContent = text
  return badge
}

/** 卡上的状态徽标：只有需要说的话才画（`ready` 不挂徽标）。 */
function stateBadgeOf(view: AssetView): HTMLElement | null {
  switch (view.state) {
    case 'changed':
      return stateBadge(t('ui.asset.stateChanged'), 'changed')
    case 'offline':
      return stateBadge(t('ui.asset.stateOffline'), 'offline')
    case 'unreadable':
      return stateBadge(t('ui.asset.stateUnreadable'), 'unreadable')
    case 'missing':
      return stateBadge(t('ui.asset.stateMissing'), 'missing')
    default:
      return null
  }
}

/** 占位一句话：每种状态给的动作不同（重连 / 重新链接 / 重试 / 修存储）。 */
function stateTextOf(view: AssetView): string {
  switch (view.state) {
    case 'unknown':
      return t('ui.asset.blockChecking')
    case 'pending':
      return view.source === 'external' ? t('ui.asset.blockChecking') : t('ui.asset.blockPending')
    case 'missing':
      return view.source === 'external' ? t('ui.asset.blockExternalMissing') : t('ui.asset.blockMissing')
    case 'offline':
      return t('ui.asset.blockOffline')
    case 'unreadable':
      return t('ui.asset.blockUnreadable')
    case 'unavailable':
      return t('ui.asset.blockUnavailable')
    default:
      return view.mime ?? ''
  }
}

function stateIconOf(state: AssetView['state']): 'image-off' | 'file' | 'clock' {
  if (state === 'unknown' || state === 'pending') return 'clock'
  if (state === 'ready' || state === 'changed') return 'file'
  return 'image-off'
}

/**
 * 图片在「还不知道/取不到」时的占位：**按类型给固定几何**（16:9），不让这一行
 * 先缩成一句话、探测回来再撑成一张图。尺寸只是版式，不冒充图片真实比例。
 */
function imageStatePlaceholder(icon: 'image-off' | 'file' | 'clock', text: string): HTMLElement {
  const box = document.createElement('span')
  box.className = 'asset-figure'
  box.style.aspectRatio = '16 / 9'
  box.style.display = 'grid'
  box.style.placeItems = 'center'
  box.appendChild(placeholder(icon, text))
  return box
}

function placeholder(icon: 'image-off' | 'file' | 'clock', text: string): HTMLElement {
  const box = document.createElement('span')
  box.className = 'asset-block-placeholder'
  box.contentEditable = 'false'
  box.appendChild(createIcon(icon, 'sm'))
  const label = document.createElement('span')
  label.textContent = text
  box.appendChild(label)
  return box
}
