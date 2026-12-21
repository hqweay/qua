/**
 * Markdown 阅读面的**叶子特例**：链接、图片、任务框。与树遍历分开，
 * 再加新节点时先问它是不是叶子形状，不要继续堆进渲染器主类。
 */
import { t } from '../../core/infra/msg.ts'
import { checkExternalUrl } from '../../core/relations/link.ts'
import { createIcon } from '../icons.ts'

export const HTML_COMMENT = /^<!--[\s\S]*-->$/
export const DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i

export function renderLink(url: string, title?: string): HTMLElement {
  const chk = checkExternalUrl(url)
  if (chk.ok) {
    const a = document.createElement('a')
    a.className = 'md-link'
    a.href = chk.url
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    if (title !== undefined && title !== '') a.title = title
    return a
  }
  const span = document.createElement('span')
  span.className = 'md-link md-link-inert'
  if (url.trim() !== '') span.title = url
  return span
}

export function renderTaskBox(checked: boolean): HTMLElement {
  const box = document.createElement('span')
  box.className = 'md-task-box'
  box.dataset.checked = checked ? '1' : '0'
  box.setAttribute('aria-hidden', 'true')
  return box
}

export function renderImage(url: string, alt: string, title?: string): HTMLElement {
  const clean = url.trim()
  // 内联 base64 图是文档自身的一部分：离线可读、不发请求；只放行栅格图，不接 SVG
  if (DATA_IMAGE.test(clean)) {
    const img = document.createElement('img')
    img.className = 'md-img'
    img.alt = alt.trim()
    img.loading = 'lazy'
    img.draggable = false
    if (title !== undefined && title !== '') img.title = title
    img.src = clean
    img.addEventListener(
      'error',
      () => {
        img.replaceWith(imagePlaceholder(url, alt, title))
      },
      { once: true },
    )
    return img
  }
  return imagePlaceholder(url, alt, title)
}

function imagePlaceholder(url: string, alt: string, title?: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'md-image'
  el.setAttribute('role', 'img')
  const label = alt.trim()
  if (label !== '') el.setAttribute('aria-label', label)
  if (title !== undefined && title !== '') el.title = title
  else if (url.trim() !== '') el.title = url
  const icon = createIcon('image-off', 'sm')
  icon.setAttribute('aria-hidden', 'true')
  el.appendChild(icon)
  const chk = checkExternalUrl(url)
  if (chk.ok) {
    const note = document.createElement('span')
    note.className = 'md-image-missing'
    note.textContent = label || t('ui.reader.imageMissing')
    el.appendChild(note)
    const a = document.createElement('a')
    a.className = 'md-link md-image-url'
    a.href = chk.url
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.textContent = url
    el.appendChild(a)
  } else {
    const note = document.createElement('span')
    note.textContent = `${label !== '' ? `${label} · ` : ''}${t('ui.reader.imageMissing')}`
    el.appendChild(note)
  }
  return el
}
