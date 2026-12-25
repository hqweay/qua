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
  posterOf,
  isPosterValue,
  remoteUrlOf,
  type AssetSource,
  type Block,
} from '../../core/index.ts'
import { remoteMediaOf, type RemoteMediaInfo } from '../../core/infra/remote-media.ts'
import { masksOf } from '../../core/cards/masks.ts'
import { classifyMediaInput } from '../../core/infra/media-input.ts'
import {
  assetKindOf,
  assetThumbUrl,
  assetViewUsable,
  bookIconName,
  extOf,
  externalThumbUrl,
  isImageMime,
  readerKindOf,
  shortAssetHash,
  type AssetView,
  type BookKind,
} from '../../core/infra/assets.ts'
import { assetRefView, formatBytesOf, markSourceMissing, sourceViewOf } from '../asset-views.ts'
import { ensureSourceProbe, sourceProbeAvailable } from '../source-status.ts'
import { createIcon } from '../icons.ts'
import { maskEl } from '../mask-layer.ts'
import { createMediaCard } from '../media-card.ts'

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
  /** 点媒体卡进原地播放层（本地视频/音频与远程视频同一条）。不接 ⇒ 卡不可点。 */
  onOpenMedia?: (blockId: string) => void
  /** 当前机器能不能内联播媒体（web 无壳时远程视频退化为浏览器打开） */
  canPlayMedia?: () => boolean
  /** 远程媒体的封面（按地址查，未问到 ⇒ 空串）；问到后由装配层重画这一行 */
  remoteCover?: (blockId: string, url: string) => string
  /** 远程媒体在不能内联播时用浏览器打开 */
  onOpenExternal?: (url: string) => void
  /** 媒体卡右上角的封面入口（打开来源浮层：上传/链接/粘贴） */
  onSetCover?: (blockId: string, trigger: HTMLElement) => void
  /** 无来源草稿块的原地输入：提交、粘贴文件、选文件 */
  onMediaInput?: (blockId: string, value: string) => void
  onMediaInputFiles?: (blockId: string, files: readonly File[]) => void
  onMediaPickFile?: (blockId: string, mode: 'owned' | 'external') => void
  /** 离线/无权限：显式再探一次（用户的「连接/重试」动作）。 */
  onRetry?: (blockId: string) => void
  /** 缺失：选一个本机文件，把这一块的 `_ref` 换过去（一笔撤销）。 */
  onRelink?: (blockId: string) => void
  /** 缺失/换机：选一份本机文件直接流式拷进库并换来源（owned；一笔撤销）。 */
  onReimport?: (blockId: string) => void
  /** 离线：这个根换了挂载点 ⇒ 重新定位根（所有相对引用一起恢复）。 */
  onRelocateRoot?: (blockId: string) => void
  /** external→owned：流式复制进库并换来源（一笔撤销）；web 无此能力时点击给明确文案 */
  onCopyIntoLibrary?: (blockId: string) => void
  /** owned→external：拷到用户选的位置并改引用（一笔撤销） */
  onReferenceLocally?: (blockId: string) => void
  /** 系统默认应用打开这份字节（路径解析归壳） */
  onOpenFile?: (blockId: string) => void
  /** 导出副本到用户选的位置（带原名） */
  onExportFile?: (blockId: string) => void
}

/** 同一个版本的封面只预热一次：每次重画都发请求会把缓存变成噪声。 */
const warmedCovers = new Set<string>()
/** 预热中的 `<img>` 要有人持有：游离节点被回收时请求会被取消。 */
const warming = new Set<HTMLImageElement>()

export function drawAssetBody(b: Block, into: HTMLElement, hooks: AssetBodyHooks = {}): void {
  into.textContent = ''
  const remote = remoteUrlOf(b)
  if (remote !== '') {
    const info = remoteMediaOf(remote)
    into.appendChild(info === null ? placeholder('file', t('ui.video.badUrl')) : remoteMediaCard(b, remote, info, hooks))
    return
  }
  const source = assetSourceOf(b)
  if (!source) {
    into.appendChild(mediaInput(b, hooks))
    return
  }
  const w = assetWidthOf(b)
  into.style.setProperty('--asset-w', String(w))
  const view = sourceViewOf(source)
  /**
   * 画**哪种卡**看来源声明（外部引用总带着 `_ref.mime`），画**哪一态**看
   * 设备探测结果。先问状态再选卡，会让离线/在途的外部文件退化成一行文字占位，
   * 版式在「重连」那一刻跳一下。
   */
  ensureSourceProbe(source)
  const externalOnly = source.kind === 'external' && !sourceProbeAvailable()
  const mime = source.kind === 'external' ? source.ref.mime : view.mime
  const kind = assetKindOf(mime)
  /**
   * **书卡**：书是字节，不是字——身体只画格式徽章与进度，点它才进阅读面。
   * 卡本身不启引擎（封面要渲首页／解压 manifest，那是阅读面的事）。
   */
  if (kind === 'book') {
    const bookKind = readerKindOf(source, mime)
    if (bookKind !== null) {
      into.appendChild(bookCard(b, bookKind, view, source, hooks, externalOnly))
      return
    }
  }
  if (kind === 'video' || kind === 'audio') {
    into.appendChild(localMediaCard(b, view, source, hooks, externalOnly, kind))
    return
  }
  if (!assetViewUsable(view) || !isImageMime(view.mime)) {
    /**
     * 非图片（pdf／zip…）在这一格没有打开通道，不假装能开：画一枚带 mime 的占位。
     * 真要看它，走行内原子那一条（lightbox／详情）或未来的文件块。
     */
    const image = isImageMime(mime)
    if (externalOnly) {
      const text = t('ui.asset.externalDesktopOnly')
      if (image) {
        into.appendChild(imageStatePlaceholder('file', text, null, source))
      } else {
        const body = document.createElement('span')
        body.className = 'asset-state-body'
        body.append(externalBadge(), placeholder('file', text))
        into.appendChild(body)
      }
      return
    }
    const stale =
      image &&
      source.kind === 'external' &&
      (view.state === 'offline' || view.state === 'unreadable') &&
      view.size !== undefined &&
      view.mtime !== undefined
    if (stale) {
      into.appendChild(staleImageFace(b, source, view, hooks))
      return
    }
    const actions = recoveryActions(b, source, view, hooks)
    if (image) {
      into.appendChild(imageStatePlaceholder(stateIconOf(view.state), stateTextOf(view), actions, source))
    } else if (assetViewUsable(view)) {
      // 认不出的任意文件：不是占位，是能打开/导出/互转的正经卡（名字/大小/类型三件）
      into.appendChild(fileCard(b, view, source, hooks, mime))
    } else {
      const chip = placeholder(stateIconOf(view.state), stateTextOf(view))
      if (source.kind !== 'external' && !actions) {
        into.appendChild(chip)
      } else {
        const body = document.createElement('span')
        body.className = 'asset-state-body'
        if (source.kind === 'external') body.append(externalBadge())
        body.append(chip)
        if (actions) body.append(actions)
        into.appendChild(body)
      }
    }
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
  masksOf(b).forEach((m, i) => fig.appendChild(maskEl(m, 'mask-mark', String(i + 1))))
  const badges = figureBadges(source, view)
  if (badges) fig.appendChild(badges)
  /**
   * 在线时顺手把这一版的封面放进设备缓存：离线那一刻，这张图还能有一张脸。
   * 只预热一次（同一版本），不在每次重画时重复发请求。
   */
  if (source.kind === 'external' && view.size !== undefined && view.mtime !== undefined) {
    const key = `${source.ref.root}\0${source.ref.path}\0${view.size}-${view.mtime}`
    if (!warmedCovers.has(key)) {
      warmedCovers.add(key)
      const warm = document.createElement('img')
      const done = (): void => {
        warming.delete(warm)
      }
      warm.addEventListener('load', done, { once: true })
      warm.addEventListener('error', done, { once: true })
      warming.add(warm)
      warm.src = externalThumbUrl(source.ref, { size: view.size, mtime: view.mtime })
    }
  }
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
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
      // 回到「库里那个值」：比例没变时不留一个只改了样式的偏差
      if (Math.abs(next - startW) < 0.005) host.style.setProperty('--asset-w', String(startW))
      else onResize(next)
    }
    window.addEventListener('pointermove', move)
    // 收口走**捕获**：松手点常落在把手自己身上（图边跟着光标走），而把手的
    // pointerup 会 stopPropagation 防容器收尾——冒泡收口会被它挡住、拖拽停不下来。
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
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
/**
 * **任意文件卡**（kind=null 且字节可用）：认不出的类型不降级成一行占位——
 * 名字（块的行，或路径尾名）、类型与大小、打开/导出、来源互转，四件都在这一格。
 * 动作按钮只在装配层接了对应钩子时出现（web 无壳能力时只剩名字与元信息，不画死按钮）。
 */
function fileCard(
  block: Block,
  view: AssetView,
  source: AssetSource,
  hooks: AssetBodyHooks,
  mime: string | undefined,
): HTMLElement {
  const card = document.createElement('span')
  card.className = 'asset-file'
  card.contentEditable = 'false'

  const head = document.createElement('span')
  head.className = 'asset-file-head'
  head.appendChild(createIcon('file', 'sm'))
  const name = document.createElement('span')
  name.className = 'asset-file-name ui-ellipsis ui-ellipsis-grow'
  name.textContent =
    plainText(block.content).trim() ||
    (source.kind === 'external'
      ? (source.ref.path.split('/').pop() ?? mime ?? 'file')
      : `${extOf(mime ?? '').toUpperCase()} · ${shortAssetHash(source.hash)}`)
  head.appendChild(name)
  const meta = document.createElement('span')
  meta.className = 'asset-file-meta'
  meta.textContent = [
    extOf(mime ?? '').toUpperCase(),
    view.size !== undefined ? formatBytesOf(view.size) : '',
  ]
    .filter((x) => x !== '')
    .join(' · ')
  head.appendChild(meta)
  if (source.kind === 'external') head.appendChild(externalBadge())
  const state = stateBadgeOf(view)
  if (state) head.appendChild(state)
  card.appendChild(head)

  const actions: HTMLElement[] = []
  if (hooks.onOpenFile) actions.push(actionButton(t('ui.asset.openFile'), true, () => hooks.onOpenFile!(block.id)))
  if (hooks.onExportFile) actions.push(actionButton(t('ui.asset.exportFile'), false, () => hooks.onExportFile!(block.id)))
  if (source.kind === 'owned' && hooks.onReferenceLocally) {
    actions.push(actionButton(t('ui.asset.referenceLocally'), false, () => hooks.onReferenceLocally!(block.id)))
  }
  const recover = recoveryActions(block, source, view, hooks)
  if (recover) actions.push(recover)
  if (actions.length > 0) {
    const row = document.createElement('span')
    row.className = 'asset-recover'
    row.append(...actions)
    card.appendChild(row)
  }
  return card
}

function bookCard(
  block: Block,
  kind: BookKind,
  view: AssetView,
  source: AssetSource,
  hooks: AssetBodyHooks,
  externalOnly = false,
): HTMLElement {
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
  // Markdown 没有封面缓存；直接走格式图标，别去问壳要一张不存在的封面
  const coverSrc = kind === 'markdown' ? null : coverSrcOf(source, view, externalOnly)
  if (coverSrc !== null) {
    coverImg.src = coverSrc
    coverImg.addEventListener('error', () => coverImg.remove(), { once: true })
  }
  cover.append(createIcon(bookIconName(kind)), coverImg)

  const main = document.createElement('span')
  main.className = 'asset-book-main'
  const head = document.createElement('span')
  head.className = 'asset-book-head'
  head.appendChild(createIcon(bookIconName(kind), 'sm'))
  const badge = document.createElement('span')
  badge.className = 'asset-book-badge'
  badge.textContent = kind === 'pdf' ? 'PDF' : kind === 'epub' ? 'EPUB' : 'MD'
  head.appendChild(badge)
  if (view.size !== undefined) {
    const size = document.createElement('span')
    size.className = 'asset-book-size ui-ellipsis ui-ellipsis-grow'
    size.textContent = formatBytesOf(view.size)
    head.appendChild(size)
  }
  if (source.kind === 'external') head.appendChild(externalBadge())
  if (externalOnly) head.appendChild(stateBadge(t('ui.asset.stateDesktopOnly'), 'desktop'))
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

  const recover = recoveryActions(block, source, view, hooks)
  if (recover) main.appendChild(recover)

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

function setCoverProps(block: Block, hooks: AssetBodyHooks): { onSetCover?: (trigger: HTMLElement) => void } {
  return hooks.onSetCover ? { onSetCover: (trigger) => hooks.onSetCover!(block.id, trigger) } : {}
}

/**
 * **本地媒体卡**（视频/音频）：点开后的播放器统一在固定层，行里不内联 `<video>`/`<audio>`。
 */
function localMediaCard(
  block: Block,
  view: AssetView,
  source: AssetSource,
  hooks: AssetBodyHooks,
  externalOnly: boolean,
  media: 'video' | 'audio',
): HTMLElement {
  const usable = assetViewUsable(view)
  const badges: HTMLElement[] = []
  if (source.kind === 'external') badges.push(externalBadge())
  if (externalOnly) badges.push(stateBadge(t('ui.asset.stateDesktopOnly'), 'desktop'))
  const state = stateBadgeOf(view)
  if (state) badges.push(state)
  const fileName = source.kind === 'external' ? (source.ref.path.split('/').pop() ?? '') : ''
  const actionText = t(media === 'audio' ? 'ui.asset.audioOpen' : 'ui.asset.videoOpen')
  const label = fileName ? `${actionText} · ${fileName}` : actionText
  const poster = posterCoverOf(block)
  const card = createMediaCard({
    blockId: block.id,
    cover: poster.present ? poster.url : coverSrcOf(source, view, externalOnly),
    ...(poster.pending ? { coverPending: true } : {}),
    icon: media === 'audio' ? 'audio-lines' : 'film',
    badge: media === 'audio' ? 'AUDIO' : 'VIDEO',
    detail: view.size !== undefined ? formatBytesOf(view.size) : undefined,
    badges,
    play: usable,
    action: usable ? actionText : undefined,
    label,
    ...(usable && hooks.onOpenMedia ? { activate: () => hooks.onOpenMedia!(block.id) } : {}),
    ...setCoverProps(block, hooks),
  })
  const recover = recoveryActions(block, source, view, hooks)
  if (recover) card.append(recover)
  return card
}

/** **无来源媒体草稿的原地输入**：粘贴自动识别 URL/本地路径，Enter 提交，选文件走同一块。 */
function mediaInput(block: Block, hooks: AssetBodyHooks): HTMLElement {
  const form = document.createElement('form')
  form.className = 'media-input'
  form.dataset.mediaInputForm = block.id
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'ui-field media-input-field'
  input.dataset.mediaInput = block.id
  input.placeholder = t('ui.media.inputPlaceholder')
  input.spellcheck = false
  input.autocomplete = 'off'
  const error = document.createElement('div')
  error.className = 'media-input-error'
  error.hidden = true
  const showError = (msg: string | null): void => {
    error.hidden = msg === null
    error.textContent = msg ?? ''
    if (msg === null) input.removeAttribute('aria-invalid')
    else input.setAttribute('aria-invalid', 'true')
  }
  const submit = (): void => {
    const raw = input.value.trim()
    if (raw === '') return
    const parsed = classifyMediaInput(raw)
    if (parsed.kind === 'remote' || parsed.kind === 'local') {
      showError(null)
      hooks.onMediaInput?.(block.id, raw)
      return
    }
    showError(parsed.kind === 'unsupported-url' ? t('ui.video.badUrl') : t('ui.media.inputBad'))
  }
  const pick = (mode: 'owned' | 'external', icon: 'folder-open' | 'link-2', tipKey: 'ui.media.pickFileTip' | 'ui.media.pickReferenceTip'): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'media-input-btn'
    b.dataset.mediaInputPick = mode
    b.dataset.tip = t(tipKey)
    b.setAttribute('aria-label', t(tipKey))
    b.append(createIcon(icon, 'sm'))
    b.addEventListener('click', () => hooks.onMediaPickFile?.(block.id, mode))
    return b
  }
  form.append(input, pick('owned', 'folder-open', 'ui.media.pickFileTip'), pick('external', 'link-2', 'ui.media.pickReferenceTip'), error)
  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  form.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    form.dataset.drop = '1'
  })
  form.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer !== null) e.dataTransfer.dropEffect = 'copy'
    form.dataset.drop = '1'
  })
  form.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return
    if (e.relatedTarget instanceof Node && form.contains(e.relatedTarget)) return
    delete form.dataset.drop
  })
  form.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    delete form.dataset.drop
    const files = [...(e.dataTransfer?.files ?? [])]
    if (files.length === 0) return
    showError(null)
    hooks.onMediaInputFiles?.(block.id, files)
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    submit()
  })
  input.addEventListener('input', () => {
    if (!error.hidden) showError(null)
  })
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length > 0) {
      e.preventDefault()
      showError(null)
      hooks.onMediaInputFiles?.(block.id, files)
      return
    }
    const text = e.clipboardData?.getData('text/plain')?.trim() ?? ''
    if (text === '') return
    e.preventDefault()
    input.value = text
    const parsed = classifyMediaInput(text)
    if (parsed.kind === 'remote' || parsed.kind === 'local') {
      showError(null)
      hooks.onMediaInput?.(block.id, text)
    } else {
      showError(parsed.kind === 'unsupported-url' ? t('ui.video.badUrl') : t('ui.media.inputBad'))
    }
  })
  input.addEventListener('blur', () => {
    if (!form.isConnected || input.value.trim() === '') return
    const parsed = classifyMediaInput(input.value)
    if (parsed.kind === 'remote' || parsed.kind === 'local') submit()
  })
  form.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      input.value = ''
      showError(null)
      input.blur()
    }
  })
  return form
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * 媒体块的手动封面状态：`present` 表示设了合法引用（失败也由它占位，不再回落到解析封面）；
 * `pending` 表示库内地址还没就绪——卡片保留旧封面，别先摘成占位图标。
 */
function posterCoverOf(block: Block): { present: boolean; pending: boolean; url: string | null } {
  const ref = posterOf(block)
  if (ref === '' || !isPosterValue(ref)) return { present: false, pending: false, url: null }
  const view = assetRefView(ref)
  if (assetViewUsable(view)) {
    if (view.mime !== undefined && !isImageMime(view.mime)) return { present: true, pending: false, url: null }
    return { present: true, pending: false, url: view.url }
  }
  if (view.state === 'ready' || view.state === 'changed') return { present: true, pending: true, url: null }
  return { present: true, pending: false, url: null }
}

/** **远程媒体卡**：站点视频用 webview，直接音频与本地音频共用 HTML audio 引擎。 */
function remoteMediaCard(
  block: Block,
  url: string,
  info: RemoteMediaInfo,
  hooks: AssetBodyHooks,
): HTMLElement {
  const poster = posterCoverOf(block)
  if (info.media === 'audio') {
    const activate = hooks.onOpenMedia ? () => hooks.onOpenMedia!(block.id) : undefined
    return createMediaCard({
      blockId: block.id,
      cover: poster.present ? poster.url : null,
      ...(poster.pending ? { coverPending: true } : {}),
      icon: 'audio-lines',
      badge: 'AUDIO',
      detail: hostOf(url) || undefined,
      play: true,
      action: t('ui.asset.audioOpen'),
      label: t('ui.asset.audioOpen'),
      ...(activate ? { activate } : {}),
      ...setCoverProps(block, hooks),
    })
  }
  const canPlay = hooks.canPlayMedia?.() ?? false
  const action = t(canPlay ? 'ui.video.play' : 'ui.video.openExternal')
  const activate = canPlay
    ? hooks.onOpenMedia
      ? () => hooks.onOpenMedia!(block.id)
      : undefined
    : hooks.onOpenExternal
      ? () => hooks.onOpenExternal!(url)
      : undefined
  return createMediaCard({
    blockId: block.id,
    cover: poster.present ? poster.url : hooks.remoteCover?.(block.id, url) || null,
    ...(poster.pending ? { coverPending: true } : {}),
    noReferrer: true,
    badge: t(info.site === 'bilibili' ? 'ui.video.bilibili' : 'ui.video.youtube'),
    play: true,
    action,
    label: action,
    ...(activate ? { activate } : {}),
    ...setCoverProps(block, hooks),
  })
}

/** 「外部」徽标：外部文件不随库备份/同步，必须在卡上说出来。 */
function externalBadge(): HTMLElement {
  const badge = document.createElement('span')
  badge.className = 'asset-source-badge'
  badge.textContent = t('ui.asset.external')
  badge.title = t('ui.asset.externalTip')
  return badge
}

/**
 * 图片右下角的徽标组：外部身份 + 当前状态。**必须包一层**——两枚绝对定位的徽标
 * 各自贴同一个角会叠在一起；成组之后它们排成一行。
 */
function figureBadges(source: AssetSource, view: AssetView): HTMLElement | null {
  const row = document.createElement('span')
  row.className = 'asset-badges'
  if (source.kind === 'external') row.appendChild(externalBadge())
  const state = stateBadgeOf(view)
  if (state) row.appendChild(state)
  return row.childElementCount > 0 ? row : null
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

/** 卡面取哪一张封面：库内按 hash；外部按**已知版本**（离线时就是最后已知的那一版）。 */
/**
 * `qua-thumb://` 是**桌面壳注册的自定义协议**；浏览器里没有它，直接写进 `<img src>`
 * 会报 `ERR_UNKNOWN_URL_SCHEME`。web 的降级是退回格式图标——封面本就只是视觉索引。
 * 判据与库桥同一条：preload 暴露的 `window.qua` 在不在。
 */
function thumbSchemeAvailable(): boolean {
  if (typeof window !== 'object' || !('qua' in window)) return false
  return typeof window.qua === 'object'
}

function coverSrcOf(source: AssetSource, view: AssetView, externalOnly = false): string | null {
  if (!thumbSchemeAvailable()) return null
  if (source.kind === 'owned') return assetThumbUrl(source.hash)
  if (externalOnly) return null
  if (view.state === 'missing') return null
  const version =
    view.size !== undefined && view.mtime !== undefined
      ? { size: view.size, mtime: view.mtime }
      : undefined
  return externalThumbUrl(source.ref, version)
}

/**
 * 离线/无权限的图片：画**最后一次已知版本的缓存封面**，叠上状态徽标。
 *
 * 缓存没有（从未在线看过）或取不到 ⇒ 退回类型占位；不把一张空图当内容。
 * 动作行留在图下面：图是「你上次看到的样子」，动作是「现在怎么把它找回来」。
 */
function staleImageFace(
  block: Block,
  source: AssetSource,
  view: AssetView,
  hooks: AssetBodyHooks,
): HTMLElement {
  const wrap = document.createElement('span')
  wrap.className = 'asset-stale'
  if (source.kind !== 'external' || view.size === undefined || view.mtime === undefined) {
    wrap.appendChild(imageStatePlaceholder(stateIconOf(view.state), stateTextOf(view), recoveryActions(block, source, view, hooks)))
    return wrap
  }
  const fig = document.createElement('span')
  fig.className = 'asset-figure'
  fig.dataset.assetAlign = assetAlignOf(block)
  fig.dataset.assetStale = '1'
  const img = document.createElement('img')
  img.className = 'asset-block-img'
  // 同 bookCard：自定义协议只在桌面壳里存在；web 不写一个必失败的地址
  if (!thumbSchemeAvailable()) {
    wrap.appendChild(imageStatePlaceholder(stateIconOf(view.state), stateTextOf(view), recoveryActions(block, source, view, hooks)))
    return wrap
  }
  img.src = externalThumbUrl(source.ref, { size: view.size, mtime: view.mtime })
  img.alt = plainText(block.content).trim() || t('ui.props.assetAlt')
  img.draggable = false
  img.title = t('ui.asset.staleCoverTip')
  img.addEventListener(
    'error',
    () => {
      fig.replaceWith(
        imageStatePlaceholder(stateIconOf(view.state), stateTextOf(view), recoveryActions(block, source, view, hooks), source),
      )
    },
    { once: true },
  )
  fig.append(img)
  const badges = figureBadges(source, view)
  if (badges) fig.appendChild(badges)
  wrap.appendChild(fig)
  const actions = recoveryActions(block, source, view, hooks)
  if (actions) wrap.appendChild(actions)
  return wrap
}

/**
 * 状态 → 动作。**每一条非正常状态最多给两个动作，且第一个是用户此刻最想做的**：
 * 离线先重试（盘可能刚连回来），再给「重新定位」；无权限只重试；缺失去重新链接。
 * 不可恢复的状态（库内 hash 缺失）不在这里造动作。
 */
function recoveryActions(
  block: Block,
  source: AssetSource,
  view: AssetView,
  hooks: AssetBodyHooks,
): HTMLElement | null {
  if (source.kind !== 'external') return null
  const actions: HTMLElement[] = []
  const checking = view.checking === true
  const retryLabel = checking ? t('ui.asset.checking') : t('ui.asset.retry')
  if (view.state === 'offline') {
    if (hooks.onRetry) actions.push(actionButton(retryLabel, true, () => hooks.onRetry!(block.id), checking))
    if (hooks.onRelocateRoot) {
      actions.push(actionButton(t('ui.asset.relocateRootShort'), false, () => hooks.onRelocateRoot!(block.id)))
    }
  } else if (view.state === 'unreadable') {
    if (hooks.onRetry) actions.push(actionButton(retryLabel, true, () => hooks.onRetry!(block.id), checking))
  } else if (view.state === 'missing') {
    // 换电脑后最常见：外部链接本机没有原文件。先给「找回并并入资产库」，一步变成随库走的 owned。
    if (hooks.onReimport) {
      actions.push(actionButton(t('ui.asset.reimportIntoLibrary'), true, () => hooks.onReimport!(block.id)))
    }
    if (hooks.onRelink) {
      actions.push(actionButton(t('ui.asset.relinkFile'), actions.length === 0, () => hooks.onRelink!(block.id)))
    }
    // 文件可能只是被外部改回来又被我们上锁过：给一次重试，不用再挑一遍文件
    if (!hooks.onReimport && hooks.onRetry) {
      actions.push(actionButton(retryLabel, actions.length === 0, () => hooks.onRetry!(block.id), checking))
    }
  }
  // 可用态的外部引用多一个出口：并入资产库（跟库走、可同步）；坏状态不给复制半份字节的机会
  if (assetViewUsable(view) && hooks.onCopyIntoLibrary) {
    actions.push(actionButton(t('ui.asset.copyIntoLibrary'), actions.length === 0, () => hooks.onCopyIntoLibrary!(block.id)))
  }
  if (actions.length === 0) return null
  const row = document.createElement('span')
  row.className = 'asset-recover'
  row.contentEditable = 'false'
  row.append(...actions)
  return row
}

function actionButton(text: string, primary: boolean, run: () => void, disabled = false): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'asset-recover-act'
  btn.contentEditable = 'false'
  btn.disabled = disabled
  if (disabled) btn.setAttribute('aria-busy', 'true')
  if (primary) btn.dataset.primary = '1'
  btn.textContent = text
  // 身体在编辑器的行里：按下去不该把光标送进正文，也不该起拖块
  btn.addEventListener('pointerdown', (e) => e.stopPropagation())
  btn.addEventListener('mousedown', (e) => e.stopPropagation())
  // Tab/Enter/Space 归按钮自己：别让编辑器的缩进/换行/块选区分支先吃掉
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') e.stopPropagation()
  })
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    run()
  })
  return btn
}

/**
 * 图片在「还不知道/取不到」时的占位：**按类型给固定几何**（16:9），不让这一行
 * 先缩成一句话、探测回来再撑成一张图。尺寸只是版式，不冒充图片真实比例。
 */
function imageStatePlaceholder(
  icon: 'image-off' | 'file' | 'clock',
  text: string,
  actions?: HTMLElement | null,
  source?: AssetSource,
): HTMLElement {
  const box = document.createElement('span')
  box.className = 'asset-figure'
  box.style.aspectRatio = '16 / 9'
  box.style.display = 'grid'
  box.style.placeItems = 'center'
  const body = document.createElement('span')
  body.className = 'asset-state-body'
  if (source?.kind === 'external') body.appendChild(externalBadge())
  body.appendChild(placeholder(icon, text))
  if (actions) body.appendChild(actions)
  box.appendChild(body)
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
