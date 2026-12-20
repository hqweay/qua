/**
 * **「识别文字」只读面板**：图片块菜单唯一的 OCR 露面（v1 不加常驻状态）。
 *
 * 三条口径：
 *   1. 文本**可选中复制**（用户要的是「把图里的字拿出来」这个动作的最近一步）；
 *   2. `Esc` / 点遮罩关（与所有浮层同一套退出键）；点面板本身不关；
 *   3. 未算／失败时由调用方决定先算再开：面板只呈现结果，不自己触发计算
 *      （计算归 `app/ocr` 的调度器，「重新识别」由调用方给回调）。
 */
import { t } from '../../core/infra/msg.ts'
import { notifyOverlayRootsChanged, registerOverlayRoot } from '../../view/overlay-roots.ts'
import { dismissFloating } from './overlay-dismiss.ts'

export interface OcrPanelOptions {
  /** 文件名快照（缺失时它就是唯一能认出这张图的东西） */
  label: string
  /** 已算出的文本；`''` ＝ 算过、没有字 */
  text: string
  /** 这份文本属于哪份资产（页内查找据此把它当作可见展开面） */
  hash?: string
  /** 手动重识别（`forceOcr`）：面板关掉、调用方重算后重新打开 */
  onRetry: () => void
  /** 参与统一 Esc 分层（Layers.captureEscape）；未提供时退回自己的 document 监听 */
  registerEscape?: (close: () => void) => () => void
}

let current: HTMLElement | null = null
let releaseEscape: (() => void) | null = null

function closePanel(): void {
  if (!current) return
  const el = current
  current = null
  releaseEscape?.()
  releaseEscape = null
  dismissFloating(el)
  notifyOverlayRootsChanged()
}

export function openOcrPanel(o: OcrPanelOptions): void {
  closePanel()

  const overlay = document.createElement('div')
  overlay.className = 'ocr-panel'
  overlay.tabIndex = -1
  if (o.hash !== undefined && o.hash !== '') overlay.dataset.ocrHash = o.hash

  const card = document.createElement('div')
  card.className = 'ocr-panel-card'

  const head = document.createElement('div')
  head.className = 'ocr-panel-head'
  const title = document.createElement('span')
  title.className = 'ocr-panel-title'
  title.textContent = t('ui.ocr.panelTitle')
  const label = document.createElement('span')
  label.className = 'ocr-panel-label ui-ellipsis'
  label.textContent = o.label
  head.append(title, label)

  const body = document.createElement('div')
  body.className = 'ocr-panel-text'
  body.tabIndex = 0
  if (o.text.trim() === '') {
    body.classList.add('is-empty')
    body.textContent = t('ui.ocr.panelEmpty')
  } else {
    body.textContent = o.text
  }

  const foot = document.createElement('div')
  foot.className = 'ocr-panel-foot'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'ocr-panel-retry'
  retry.textContent = t('ui.ocr.retry')
  retry.addEventListener('click', (e) => {
    e.stopPropagation()
    closePanel()
    o.onRetry()
  })
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'ocr-panel-close'
  close.textContent = t('ui.ocr.close')
  close.addEventListener('click', (e) => {
    e.stopPropagation()
    closePanel()
  })
  foot.append(retry, close)

  card.append(head, body, foot)
  overlay.appendChild(card)

  // 点遮罩关；点卡片不关（那是用户正在读的东西）
  overlay.addEventListener('click', () => closePanel())
  card.addEventListener('click', (e) => e.stopPropagation())
  if (o.registerEscape) {
    releaseEscape = o.registerEscape(closePanel)
  } else {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      closePanel()
    }
    document.addEventListener('keydown', onKey, true)
    releaseEscape = () => document.removeEventListener('keydown', onKey, true)
  }

  document.body.appendChild(overlay)
  registerOverlayRoot(overlay)
  current = overlay
  overlay.focus()
}

/** 有没有开着一个 OCR 面板（探针／换页统一收） */
export function ocrPanelOpen(): boolean {
  return current !== null
}

export function closeOcrPanel(): void {
  closePanel()
}
