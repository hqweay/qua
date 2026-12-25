/**
 * **画遮挡**：在图上拖一个框，就多一张卡。
 *
 * 改动先留在手上，关掉时一次交出去：画十个框是一步撤销，不是十步。
 */
import { MIN_MASK, maskFrom, moveMask, sizeMask, type Mask, type QuizRest } from '../../core/cards/masks.ts'
import { t } from '../../core/infra/msg.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { maskEl, placeMask } from '../../view/mask-layer.ts'
import { registerOverlayRoot } from '../../view/overlay-roots.ts'
import { captureFocus } from '../overlay/focus-return.ts'
import { dismissFloating } from '../overlay/overlay-dismiss.ts'

export interface MaskEditorOptions {
  url: string
  label: string
  masks: readonly Mask[]
  rest: QuizRest
  /** 关掉时交一次；没动过就不叫 */
  onDone: (masks: Mask[], rest: QuizRest) => void
  captureEscape: (close: () => void) => () => void
}

type Drag =
  | { t: 'new'; x: number; y: number; el: HTMLElement; box: Omit<Mask, 'id'> | null }
  | { t: 'move' | 'size'; x: number; y: number; el: HTMLElement; from: Mask; now: Mask }

let closeCurrent: (() => void) | null = null

export function openMaskEditor(o: MaskEditorOptions): void {
  closeCurrent?.()
  let masks: readonly Mask[] = o.masks
  let rest = o.rest
  let picked: string | null = null
  let drag: Drag | null = null
  const past: (readonly Mask[])[] = []

  const div = (cls: string): HTMLElement => {
    const el = document.createElement('div')
    el.className = cls
    return el
  }
  const veil = div('lightbox mask-editor')
  veil.tabIndex = -1
  veil.setAttribute('role', 'dialog')
  veil.setAttribute('aria-modal', 'true')
  veil.setAttribute('aria-label', t('ui.mask.title'))
  const stage = div('lightbox-stage')
  const pic = div('mask-pic')
  const img = document.createElement('img')
  img.src = o.url
  img.alt = o.label
  img.draggable = false
  const layer = div('mask-layer')
  pic.append(img, layer)
  stage.append(pic)
  const caption = div('lightbox-caption')
  caption.setAttribute('role', 'status')
  const bar = div('lightbox-toolbar')
  bar.setAttribute('role', 'toolbar')
  const button = (label: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'lightbox-btn lightbox-btn-text'
    b.textContent = label
    b.addEventListener('click', () => {
      run()
      if (closeCurrent === close) veil.focus({ preventScroll: true })
    })
    return b
  }
  const setRest = (v: QuizRest): void => {
    rest = v
    draw()
  }
  const hideBtn = button(t('ui.mask.hide'), () => setRest('hide'))
  const showBtn = button(t('ui.mask.show'), () => setRest('show'))
  const delBtn = button(t('ui.mask.delete'), () => remove())
  const undoBtn = button(t('ui.card.undo'), () => undo())
  const doneBtn = button(t('ui.mask.done'), () => close())
  doneBtn.classList.add('mask-done')
  const sep = (): HTMLElement => {
    const s = document.createElement('span')
    s.className = 'lightbox-sep'
    return s
  }
  bar.append(hideBtn, showBtn, sep(), delBtn, undoBtn, sep(), doneBtn)
  veil.append(stage, caption, bar)

  const change = (next: readonly Mask[]): void => {
    past.push(masks)
    masks = next
    draw()
  }
  const remove = (): void => {
    if (picked === null) return
    const id = picked
    picked = null
    change(masks.filter((m) => m.id !== id))
  }
  const undo = (): void => {
    const last = past.pop()
    if (!last) return
    masks = last
    if (!masks.some((m) => m.id === picked)) picked = null
    draw()
  }

  const draw = (): void => {
    layer.replaceChildren(
      ...masks.map((m, i) => {
        const el = maskEl(m, 'mask-edit', String(i + 1))
        el.dataset.mask = m.id
        if (m.id === picked) el.dataset.picked = '1'
        const grip = document.createElement('span')
        grip.className = 'mask-grip'
        el.append(grip)
        return el
      }),
    )
    caption.textContent = masks.length === 0 ? t('ui.mask.empty') : t(masks.length > 1 ? (rest === 'hide' ? 'ui.mask.countHide' : 'ui.mask.countShow') : 'ui.mask.count', { n: masks.length })
    hideBtn.setAttribute('aria-pressed', String(rest === 'hide'))
    showBtn.setAttribute('aria-pressed', String(rest === 'show'))
    delBtn.disabled = picked === null
    undoBtn.disabled = past.length === 0
  }

  const at = (e: PointerEvent): { x: number; y: number } => {
    const r = pic.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  pic.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return
    e.preventDefault()
    veil.focus({ preventScroll: true })
    pic.setPointerCapture(e.pointerId)
    const p = at(e)
    const hit = (e.target as HTMLElement).closest<HTMLElement>('.mask-edit')
    const from = masks.find((m) => m.id === hit?.dataset.mask)
    if (hit && from) {
      drag = { t: (e.target as HTMLElement).closest('.mask-grip') ? 'size' : 'move', ...p, el: hit, from, now: from }
      return
    }
    const el = maskEl({ x: p.x, y: p.y, w: 0, h: 0 }, 'mask-edit')
    layer.append(el)
    drag = { t: 'new', ...p, el, box: null }
  })
  pic.addEventListener('pointermove', (e) => {
    if (!drag) return
    const p = at(e)
    if (drag.t === 'new') {
      drag.box = maskFrom(drag.x, drag.y, p.x, p.y)
      if (drag.box) placeMask(drag.el, drag.box)
      return
    }
    drag.now = (drag.t === 'move' ? moveMask : sizeMask)(drag.from, p.x - drag.x, p.y - drag.y)
    placeMask(drag.el, drag.now)
  })
  const drop = (keep: boolean): void => {
    const d = drag
    drag = null
    if (!d) return
    if (d.t === 'new') {
      picked = keep && d.box ? uuidv7Hex() : null
      if (picked !== null && d.box) change([...masks, { id: picked, ...d.box }])
      else draw()
      return
    }
    picked = d.from.id
    const moved = Math.abs(d.now.x - d.from.x) + Math.abs(d.now.y - d.from.y) + Math.abs(d.now.w - d.from.w) + Math.abs(d.now.h - d.from.h)
    // 手抖一两个像素不算改动，免得点一下就多一步撤销
    if (keep && moved > MIN_MASK / 4) change(masks.map((m) => (m.id === d.from.id ? d.now : m)))
    else draw()
  }
  pic.addEventListener('pointerup', () => drop(true))
  pic.addEventListener('pointercancel', () => drop(false))

  veil.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'z') undo()
    else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) remove()
    else return
    e.preventDefault()
    e.stopPropagation()
  })
  veil.addEventListener('click', (e) => {
    if (e.target === veil || e.target === stage) close()
  })

  const back = captureFocus()
  const offEsc = o.captureEscape(() => close())
  const close = (): void => {
    if (closeCurrent !== close) return
    closeCurrent = null
    offEsc()
    back.restore(veil)
    dismissFloating(veil)
    if (masks !== o.masks || rest !== o.rest) o.onDone([...masks], rest)
  }
  closeCurrent = close
  document.body.append(veil)
  registerOverlayRoot(veil)
  draw()
  veil.focus({ preventScroll: true })
}
