/**
 * 页内查找的临时揭示浮注：**不回流**地展示被摘要档／多值截断收起的当前命中。
 *
 * 原有的可见项（摘要属性行、多值 chip / 缩略图的可见窗口）一个都不动；
 * 这层由 `position: fixed` 挂在 badge 旁，不参与任何 flex/行高/换行计算。
 * 只画当前命中，其余隐藏命中由 `data-find-hit` 在计数徽章上预告。
 */
export interface FindRevealSpec {
  text: string
  label?: string
  matchStart: number
  matchEnd: number
  kind: 'prop' | 'ocr'
}

export interface FindRevealOverlay {
  show(
    spec: FindRevealSpec,
    anchor: HTMLElement,
    viewport: HTMLElement,
    avoid?: HTMLElement | null,
  ): Range | null
  hide(): void
  destroy(): void
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

const overlaps = (a: Box, b: DOMRect, pad: number): boolean =>
  a.left < b.right + pad && a.left + a.width > b.left - pad && a.top < b.bottom + pad && a.top + a.height > b.top - pad

export function createFindRevealOverlay(): FindRevealOverlay {
  let el: HTMLElement | null = null

  const ensure = (): HTMLElement => {
    if (el) return el
    el = document.createElement('div')
    el.className = 'find-reveal'
    el.setAttribute('aria-hidden', 'true')
    el.hidden = true
    return el
  }

  const hide = (): void => {
    if (!el) return
    el.hidden = true
  }

  const destroy = (): void => {
    el?.remove()
    el = null
  }

  const show = (
    spec: FindRevealSpec,
    anchor: HTMLElement,
    viewport: HTMLElement,
    avoid?: HTMLElement | null,
  ): Range | null => {
    if (!anchor.isConnected || spec.text === '') {
      hide()
      return null
    }
    const a = anchor.getBoundingClientRect()
    if (a.width <= 0 && a.height <= 0) {
      hide()
      return null
    }
    const v = viewport.getBoundingClientRect()
    if (a.bottom < v.top || a.top > v.bottom || a.right < v.left || a.left > v.right) {
      hide()
      return null
    }

    const box = ensure()
    if (!box.isConnected) document.body.appendChild(box)
    box.hidden = false
    box.dataset.kind = spec.kind
    box.replaceChildren()
    if (spec.label !== undefined && spec.label !== '') {
      const label = document.createElement('span')
      label.className = 'find-reveal-label ui-ellipsis'
      label.textContent = spec.label
      box.appendChild(label)
    }
    const value = document.createElement('span')
    value.className = 'find-reveal-text'
    const textNode = document.createTextNode(spec.text)
    value.appendChild(textNode)
    box.appendChild(value)

    const leftBound = Math.max(0, v.left) + 4
    const topBound = Math.max(0, v.top) + 4
    const rightBound = Math.min(window.innerWidth, v.right) - 4
    const bottomBound = Math.min(window.innerHeight, v.bottom) - 4
    if (rightBound <= leftBound || bottomBound <= topBound) {
      hide()
      return null
    }

    const scale = box.currentCSSZoom || 1
    box.style.maxWidth = CSS.px(Math.max(120, Math.min(520, (rightBound - leftBound) / scale))).toString()
    box.style.left = '0'
    box.style.top = '0'
    box.style.visibility = 'hidden'
    const o = box.getBoundingClientRect()
    const gap = 6

    let left = a.right - o.width
    let top = a.top - o.height - gap
    if (top < topBound) top = a.bottom + gap
    if (top + o.height > bottomBound) top = Math.max(topBound, bottomBound - o.height)
    left = Math.max(leftBound, Math.min(rightBound - o.width, left))

    const avoidRect = avoid?.isConnected ? avoid.getBoundingClientRect() : null
    if (avoidRect && avoidRect.width > 0 && avoidRect.height > 0 && overlaps({ left, top, width: o.width, height: o.height }, avoidRect, 4)) {
      const candidates: Array<{ left: number; top: number }> = [
        { left, top: avoidRect.bottom + gap },
        { left: avoidRect.left - o.width - gap, top },
        { left, top: avoidRect.top - o.height - gap },
        { left: avoidRect.right + gap, top },
      ]
      for (const candidate of candidates) {
        const c = {
          left: Math.max(leftBound, Math.min(rightBound - o.width, candidate.left)),
          top: Math.max(topBound, Math.min(bottomBound - o.height, candidate.top)),
          width: o.width,
          height: o.height,
        }
        if (!overlaps(c, avoidRect, 4)) {
          left = c.left
          top = c.top
          break
        }
      }
    }

    box.style.left = CSS.px(Math.round(left / scale)).toString()
    box.style.top = CSS.px(Math.round(top / scale)).toString()
    box.style.visibility = 'visible'

    const range = document.createRange()
    const start = Math.max(0, Math.min(spec.text.length, spec.matchStart))
    const end = Math.max(start, Math.min(spec.text.length, spec.matchEnd))
    range.setStart(textNode, start)
    range.setEnd(textNode, end)
    return range
  }

  return { show, hide, destroy }
}
