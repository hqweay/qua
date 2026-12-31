/**
 * **属性值里的资产露面**（`asset` kind 的读侧）。
 *
 * 正文里的图片走 `AssetRun` ＋ `view/editor/block-dom.ts`；属性值是另一种形状：
 * 一个字符串（内态 hash ／ 外态 http(s) 链接），或一串这样的字符串（多值）。
 * 两处要的是同一件事——「能不能拿到一个地址，拿不到就给一句实话」——
 * 所以这里只做投影，不碰库、不写值、不自建对象 URL（地址一律由 `assetRefView` 给）。
 *
 * ⚠️ **外链腐烂与内态 missing 是同一种显示态**：`<img>` 的 error 在现场现算，
 *    不落盘、不改值。值仍是那个地址，等它回来了自然又是真图。
 * ⚠️ **单值与多值同一条读法**（`assetRefsOf`）：值控件和块下投影都不许用
 *    `String(value)`——数组会被压成 `a,b`，下一次写入就把多值抹成单值。
 */
import { assetRefKindOf, isImageAssetRow, type FieldRow } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { assetViewUsable, isImageMime, type AssetView } from '../../core/infra/assets.ts'
import { assetClickActionOf, assetMetaOf, assetRefView, formatBytesOf, markAssetMissing, type AssetClickAction } from '../../view/asset-views.ts'
import { openImageLightbox } from '../overlay/lightbox.ts'
import { renderIcon } from '../../view/icons.ts'

/** 三种尺寸：块下属性行贴着文字走（不改行高），面板给可缩略图，卡片属性行给紧凑小图 */
export type AssetThumbSize = 'line' | 'panel' | 'card'

type AssetFailedState = Exclude<AssetView['state'], 'ready' | 'changed'>

function failedChipText(state: AssetFailedState): string {
  return state === 'pending' || state === 'unknown'
    ? t('ui.props.assetPending')
    : state === 'missing'
      ? t('ui.props.assetMissing')
      : state === 'offline'
        ? t('ui.asset.stateOffline')
        : state === 'unreadable'
          ? t('ui.asset.stateUnreadable')
          : t('ui.props.assetUnavailable')
}

function failedChip(state: AssetFailedState): HTMLElement {
  const chip = document.createElement('span')
  chip.className = `prop-asset-chip prop-asset-chip--${state}`
  const icon = document.createElement('span')
  icon.className = 'prop-asset-chip-ico'
  renderIcon(icon, undefined, state === 'pending' || state === 'unknown' ? 'clock' : 'image-off', 'sm')
  const text = document.createElement('span')
  text.className = 'prop-asset-chip-text'
  text.textContent = failedChipText(state)
  chip.append(icon, text)
  return chip
}

/** 类型的人话标签：`image/png` → PNG。是数据不是文案，不占翻译表。 */
function mimeLabelOf(mime: string): string {
  return (mime.split('/')[1] ?? '').toUpperCase()
}

/**
 * 块下属性行的资产缩略图**看得见的字**：就位图片不占字；文件 chip 给类型；失败态给状态。
 * 与 `makeAssetThumb` 同一分支，查找模型与 DOM 才对得上。
 */
export function assetThumbTextOf(ref: string): string {
  const view = assetRefView(ref)
  if (assetViewUsable(view)) {
    if (assetRefKindOf(ref) === 'internal' && view.mime !== undefined && !isImageMime(view.mime)) {
      return mimeLabelOf(view.mime)
    }
    return ''
  }
  return failedChipText(view.state === 'ready' || view.state === 'changed' ? 'missing' : view.state)
}

/**
 * **文件 chip**：内态但索引说不是图片（pdf／音视频…）。画 `<img>` 只会 error，
 * 然后「图片不可用」——字节明明在库里，这句就是谎话。
 */
function fileChip(mime: string): HTMLElement {
  const chip = document.createElement('span')
  chip.className = 'prop-asset-chip prop-asset-chip--file'
  const icon = document.createElement('span')
  icon.className = 'prop-asset-chip-ico'
  renderIcon(icon, undefined, 'file-text', 'sm')
  const text = document.createElement('span')
  text.className = 'prop-asset-chip-text'
  text.textContent = mimeLabelOf(mime)
  chip.append(icon, text)
  return chip
}

/**
 * **一格里那份资产的人话摘要**：地址是身份，不是给人读的名字。
 *
 * 内态从索引现算「类型 · 尺寸 · 字节」，外态只说「哪个站点的哪条路径」；
 * 缺失与不可用分开说（前者等同步／找回，后者修存储）。完整 hash／URL
 * 留在地址编辑框里——默认视图不把主键当成值。
 */
export function assetRefSummary(ref: string): string {
  if (ref === '') return ''
  if (assetRefKindOf(ref) === 'external') {
    try {
      const u = new URL(ref)
      return `${u.host}${u.pathname === '/' ? '' : u.pathname}`
    } catch {
      // 写路径已经挡过坏 URL；这里只兜底一个不会抛的投影
      return ref
    }
  }
  const view = assetRefView(ref)
  if (view.state === 'unavailable') return t('ui.props.assetUnavailable')
  if (view.state === 'pending') return t('ui.props.assetPending')
  if (view.state === 'missing') return `${t('ui.props.assetMissing')} · ${ref.slice(0, 8)}…`
  const parts: string[] = []
  if (view.mime !== undefined) parts.push(mimeLabelOf(view.mime))
  if (view.w !== undefined && view.h !== undefined) parts.push(`${view.w}×${view.h}`)
  const meta = assetMetaOf(ref)
  if (meta) parts.push(formatBytesOf(meta.size))
  return parts.length > 0 ? parts.join(' · ') : `${ref.slice(0, 8)}…`
}

function removeButton(onRemove: () => void): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'prop-asset-remove'
  btn.dataset.tip = t('ui.props.assetRemove')
  btn.textContent = '×'
  btn.addEventListener('click', (e) => {
    // 这枚缩略图可能落在块下属性行的按钮里：不抢「点整对开面板」那一下
    e.stopPropagation()
    onRemove()
  })
  return btn
}

export interface AssetThumbOptions {
  size?: AssetThumbSize
  /** 给了就画一枚摘除键；值怎么改由调用方决定（单值清空／多值去掉这一项） */
  onRemove?: () => void
  /** 第一张图是封面：带一枚角标（封面分支读的也是首张引用） */
  primary?: boolean
}

/**
 * 一枚资产露面：真图 `<img>`，或缺失／不可用的文字 chip。
 *
 * `dataset.assetRef` 留着原值：hover 能看到是哪一个 hash／链接，冒烟也据此认这一枚。
 */
export function makeAssetThumb(ref: string, opts: AssetThumbOptions = {}): HTMLElement {
  const size = opts.size ?? 'panel'
  const wrap = document.createElement('span')
  wrap.className = `prop-asset-thumb prop-asset-thumb--${size}`
  wrap.dataset.assetRef = ref
  // tooltip 也说话人话：原值留在 `data-asset-ref`（诊断与冒烟认这一格）
  wrap.dataset.tip = assetRefSummary(ref)
  const view = assetRefView(ref)
  if (assetViewUsable(view)) {
    // 内态非图（文件）画不出图：给文件 chip，不画一个注定 error 的假 <img>
    const internal = assetRefKindOf(ref) === 'internal'
    if (internal && view.mime !== undefined && !isImageMime(view.mime)) {
      wrap.appendChild(fileChip(view.mime))
      if (opts.onRemove) wrap.appendChild(removeButton(opts.onRemove))
      return wrap
    }
    const img = document.createElement('img')
    img.className = 'prop-asset-img'
    // 已知尺寸先占位（宽高属性给浏览器比例）：字节到达前盒子就是最终形状，不跳
    const meta = assetMetaOf(ref)
    if (meta?.w !== undefined && meta?.h !== undefined) {
      img.width = meta.w
      img.height = meta.h
    }
    img.src = view.url
    img.alt = t('ui.props.assetAlt')
    img.draggable = false
    img.addEventListener(
      'error',
      () => {
        // 内态才记「这份字节不在库里」；外态只是这一刻取不到，别把链接记成库里的缺失
        if (assetRefKindOf(ref) === 'internal') markAssetMissing(ref)
        wrap.replaceChildren(failedChip('missing'))
        if (opts.onRemove) wrap.appendChild(removeButton(opts.onRemove))
      },
      { once: true },
    )
    wrap.appendChild(img)
  } else {
    // `ready` 但没有地址（web 的 Blob URL 还没就绪）与「取不到」是同一种显示态
    wrap.appendChild(failedChip(view.state === 'ready' || view.state === 'changed' ? 'missing' : view.state))
  }
  if (opts.primary) {
    wrap.dataset.primary = '1'
    const badge = document.createElement('span')
    badge.className = 'prop-asset-primary'
    badge.dataset.assetPrimary = '1'
    badge.textContent = t('ui.props.assetPrimary')
    wrap.appendChild(badge)
  }
  if (opts.onRemove) wrap.appendChild(removeButton(opts.onRemove))
  return wrap
}

export interface AssetActivateDeps {
  openUrl: (url: string) => void
  onDetails: () => void
}

function showImage(action: AssetClickAction, label: string): boolean {
  if (action.t !== 'lightbox') return false
  openImageLightbox({ url: action.url, label, subtitle: action.subtitle })
  return true
}

export function previewAssetImage(ref: string, label: string): boolean {
  return showImage(assetClickActionOf(ref, 'image'), label)
}

export function activateAssetRef(ref: string, row: FieldRow, thumb: HTMLElement, deps: AssetActivateDeps): void {
  if (isImageAssetRow(row)) {
    // 加载失败后缩略图已退为状态提示，不能打开空白查看器或跳到浏览器。
    if (!thumb.querySelector('img') || !previewAssetImage(ref, row.label)) deps.onDetails()
    return
  }
  const action = assetClickActionOf(ref)
  if (action.t === 'external') deps.openUrl(action.url)
  else if (!showImage(action, row.label)) deps.onDetails()
}
