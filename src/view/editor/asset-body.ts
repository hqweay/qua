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
 * ⚠️ 宽高按索引里的像素尺寸先占位（`aspect-ratio` 由 width/height 属性推出）：
 *    字节还没解码时行高不塌，虚拟化的离屏量也量得准。
 */
import { t } from '../../core/infra/msg.ts'
import { assetOf, plainText, type Block } from '../../core/index.ts'
import { assetViewOf, markAssetMissing } from '../asset-views.ts'
import { createIcon } from '../icons.ts'

export function drawAssetBody(b: Block, into: HTMLElement): void {
  into.textContent = ''
  const hash = assetOf(b)
  if (hash === '') {
    into.appendChild(placeholder('image-off', t('ui.asset.blockNoHash')))
    return
  }
  const view = assetViewOf(hash)
  if (view.state !== 'ready' || !view.url || !(view.mime ?? '').startsWith('image/')) {
    /**
     * 非图片（pdf／zip…）在这一格没有打开通道，不假装能开：画一枚带 mime 的占位。
     * 真要看它，走行内原子那一条（lightbox／详情）或未来的文件块。
     */
    const text =
      view.state === 'missing'
        ? t('ui.asset.blockMissing')
        : view.state === 'unavailable'
          ? t('ui.asset.blockUnavailable')
          : (view.mime ?? '')
    into.appendChild(placeholder(view.state === 'ready' ? 'file' : 'image-off', text))
    return
  }
  const img = document.createElement('img')
  img.className = 'asset-block-img'
  img.src = view.url
  // 说明当 alt：图裂开／读屏时还能知道这是哪一张
  img.alt = plainText(b.content)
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
   * 上锁之后 `onAssetChange` 会重画引用了这个 hash 的行 —— 这里**不自己重画**，
   * 否则同一次失败会被画两遍。
   */
  img.addEventListener('error', () => markAssetMissing(hash), { once: true })
  into.appendChild(img)
}

function placeholder(icon: 'image-off' | 'file', text: string): HTMLElement {
  const box = document.createElement('span')
  box.className = 'asset-block-placeholder'
  box.contentEditable = 'false'
  box.appendChild(createIcon(icon, 'sm'))
  const label = document.createElement('span')
  label.textContent = text
  box.appendChild(label)
  return box
}
