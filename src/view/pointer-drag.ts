/**
 * 用指针扮演拖拽：起拖后由页面自己派 dragenter／dragover／drop／dragend，落点一行不用改。
 *
 * 系统拖拽期间光标归系统管（箭头＋小方块），也读不到键盘；要「抓着一行走」的手感只能自己来。
 * 只接编辑器的抓手与目录行；文件、页签、图片仍走系统拖拽（要能拖出窗口）。
 */
import { raiseShield } from './drag-shield.ts'

const SOURCES = '.marker.handle[data-drag-for], .doctree-row[data-entry]'
/** 离滚动区边缘多近开始自动滚、每帧最多滚多少（px） */
const EDGE = 48
const EDGE_STEP = 14

type Point = Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>

let running = false
/** 正在拖时由它先收键：常驻监听，才排得到全局键位派发前面 */
let onKey: ((e: KeyboardEvent) => void) | null = null

export function installPointerDrag(): void {
  for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, (e) => onKey?.(e), true)
  window.addEventListener(
    'dragstart',
    (e) => {
      // 页面自己派的（含测试里合成的）不再接一次
      if (!e.isTrusted || running || !(e.target instanceof Element)) return
      const source = e.target.closest<HTMLElement>(SOURCES)
      if (!source) return
      e.preventDefault()
      e.stopPropagation()
      // 等这一次系统起拖彻底收场再派自己的：同一拍里嵌套派发，别的监听会把两次认成一次
      window.setTimeout(() => run(source, e), 0)
    },
    true,
  )
}

function run(source: HTMLElement, start: DragEvent): void {
  running = true
  const data = new DataTransfer()
  // 自己造的 DataTransfer 不认 dropEffect 的写入（恒为 none），而落点靠它说「收不收、是不是留一份」
  Object.defineProperty(data, 'dropEffect', { value: 'none', writable: true })
  Object.defineProperty(data, 'effectAllowed', { value: 'all', writable: true })
  const shield = raiseShield('grabbing')
  let at: Point = start
  let over: Element | null = null
  let accepted = false
  let raf = 0

  const fire = (el: Element, type: string, related: Element | null = null): DragEvent => {
    const { clientX, clientY, altKey, shiftKey, ctrlKey, metaKey } = at
    const e = new DragEvent(type, {
      bubbles: true, cancelable: type !== 'dragleave' && type !== 'dragend', composed: true,
      dataTransfer: data, relatedTarget: related, clientX, clientY, altKey, shiftKey, ctrlKey, metaKey, buttons: 1,
    })
    el.dispatchEvent(e)
    return e
  }
  const hover = (): void => {
    // 内嵌网页会吃掉指针，落点按装它的那一格算
    const next = document.elementsFromPoint(at.clientX, at.clientY).find((el) => el !== shield && !el.matches('iframe, webview')) ?? null
    if (next !== over) {
      const prev = over
      over = next
      if (next) fire(next, 'dragenter', prev)
      if (prev) fire(prev.isConnected ? prev : document.body, 'dragleave', next)
    }
    if (!next) {
      accepted = false
      return
    }
    // 与系统拖拽一致：落点不表态就按「移动」算，要拒绝的自己写 none
    data.dropEffect = 'move'
    accepted = fire(next, 'dragover').defaultPrevented && (data.dropEffect as string) !== 'none'
    shield.dataset.cursor = accepted && (data.dropEffect as string) === 'copy' ? 'copy' : 'grabbing'
  }
  /** 系统拖拽自带的贴边滚动，这里补上；滚过之后指针底下换了行，要重新判一次 */
  const edge = (): void => {
    // 停着不动时底下也可能换了内容（文件夹自己展开）：系统拖拽会一直派 dragover，这里按需补
    if (over && !over.isConnected) hover()
    const box = over && scrollerOf(over)
    if (box) {
      const r = box.getBoundingClientRect()
      const up = r.top + EDGE - at.clientY
      const down = at.clientY - (r.bottom - EDGE)
      const by = up > 0 ? -Math.min(up, EDGE) : down > 0 ? Math.min(down, EDGE) : 0
      const was = box.scrollTop
      if (by !== 0) box.scrollTop += (by / EDGE) * EDGE_STEP
      if (box.scrollTop !== was) hover()
    }
    raf = requestAnimationFrame(edge)
  }
  const end = (drop: boolean): void => {
    cancelAnimationFrame(raf)
    if (drop) hover()
    off.abort()
    if (over) fire(over.isConnected ? over : document.body, drop && accepted ? 'drop' : 'dragleave')
    // 拖着滚远后起拖的那一行可能已经被虚拟化摘掉：收场必须有人收得到
    fire(source.isConnected ? source : document.body, 'dragend')
    shield.remove()
    onKey = null
    running = false
  }

  const off = new AbortController()
  const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void): void =>
    window.addEventListener(type, fn, { capture: true, signal: off.signal })
  const swallow = (e: Event): void => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  on('pointermove', (e) => {
    if (e.buttons === 0) return end(false)
    e.stopImmediatePropagation()
    at = e
    hover()
  })
  // 拖动中其余部件不该把这些移动当成悬停或划选
  for (const type of ['mousemove', 'mouseover', 'pointerover'] as const) on(type, swallow)
  on('pointerup', (e) => {
    at = e
    dropClick()
    end(true)
  })
  on('pointercancel', () => end(false))
  on('blur', () => end(false))
  /** 松手会在起点与终点的共同祖先上补一次 click，系统拖拽没有这一下 */
  const dropClick = (): void => {
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
  }
  const keys = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      swallow(e)
      window.addEventListener('pointerup', dropClick, { capture: true, once: true })
      return end(false)
    }
    // 拖到一半按下／松开 ⌥：不用再动鼠标就看得到落点变成引用
    if (e.key === 'Alt') {
      swallow(e)
      at = { clientX: at.clientX, clientY: at.clientY, altKey: e.type === 'keydown', shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }
      hover()
    }
  }
  onKey = keys

  on('selectstart', swallow)
  if (fire(source, 'dragstart').defaultPrevented) return end(false)
  raf = requestAnimationFrame(edge)
}

function scrollerOf(el: Element): HTMLElement | null {
  for (let p: Element | null = el; p; p = p.parentElement) {
    if (p instanceof HTMLElement && p.scrollHeight > p.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
  }
  return null
}
