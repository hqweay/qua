/**
 * tooltip 退出：指针快速划过目标后离开窗口／失焦，说明层不能在 400ms 后补浮出来，
 * 也不能在已显示后一直留着——排队中的目标与已显示的目标都必须算「有主」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installTooltips } from '../src/ui/overlay/tip.ts'

class FakeNode {
  parent: FakeNode | null = null
  contains(n: unknown): boolean {
    let cur: FakeNode | null = n instanceof FakeNode ? n : null
    while (cur) {
      if (cur === this) return true
      cur = cur.parent
    }
    return false
  }
}

type Listener = (e: object) => void

class FakeElement extends FakeNode {
  attrs = new Map<string, string>()
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  className = ''
  textContent = ''
  offsetWidth = 40
  offsetHeight = 20
  isConnected = false
  hovered = false
  children: FakeElement[] = []
  private listeners = new Map<string, Set<Listener>>()

  tag: string

  constructor(tag: string) {
    super()
    this.tag = tag
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
  }
  addEventListener(type: string, fn: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>()
    set.add(fn)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn)
  }
  emit(type: string, e: object): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e)
  }
  appendChild(child: FakeElement): FakeElement {
    child.parent = this
    child.isConnected = true
    this.children.push(child)
    return child
  }
  getBoundingClientRect(): object {
    return { left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 }
  }
  closest(sel: string): FakeElement | null {
    if (sel !== '[data-tip]') return null
    if (this.attrs.has('data-tip')) return this
    return this.parent instanceof FakeElement ? this.parent.closest(sel) : null
  }
  matches(sel: string): boolean {
    if (sel === ':hover') return this.hovered
    return false
  }
}

const root = new FakeElement('html')
const body = new FakeElement('body')
root.appendChild(body)

const docListeners = new Map<string, Set<Listener>>()
const doc = {
  documentElement: root,
  body,
  createElement: (tag: string) => new FakeElement(tag),
  addEventListener: (type: string, fn: Listener) => {
    const set = docListeners.get(type) ?? new Set<Listener>()
    set.add(fn)
    docListeners.set(type, set)
  },
  removeEventListener: (type: string, fn: Listener) => docListeners.get(type)?.delete(fn),
  emit: (type: string, e: object) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(e)
  },
}

const winListeners = new Map<string, Set<Listener>>()
const win = {
  innerWidth: 1200,
  innerHeight: 800,
  setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  addEventListener: (type: string, fn: Listener) => {
    const set = winListeners.get(type) ?? new Set<Listener>()
    set.add(fn)
    winListeners.set(type, set)
  },
  removeEventListener: (type: string, fn: Listener) => winListeners.get(type)?.delete(fn),
  emit: (type: string, e: object) => {
    for (const fn of [...(winListeners.get(type) ?? [])]) fn(e)
  },
}

Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true })
Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true })
Object.defineProperty(globalThis, 'document', { value: doc, configurable: true })
Object.defineProperty(globalThis, 'window', { value: win, configurable: true })
Object.defineProperty(globalThis, 'CSS', {
  value: { px: (n: number) => ({ toString: () => `${n}px` }) },
  configurable: true,
})

function tipTarget(tip: string): FakeElement {
  const el = new FakeElement('button')
  el.isConnected = true
  el.hovered = true
  el.setAttribute('data-tip', tip)
  return el
}

function layer(): FakeElement | undefined {
  return body.children.find((c) => c.className === 'ui-tip')
}

function visible(): boolean {
  return layer()?.style.opacity === '1'
}

function hover(target: FakeElement): void {
  doc.emit('mouseover', { target, buttons: 0, metaKey: false, ctrlKey: false })
}

function leave(target: FakeElement, to: FakeElement | null = null): void {
  target.hovered = false
  doc.emit('mouseout', { target, relatedTarget: to })
}

test('排队期间指针移出目标：定时器到点不再补浮出来', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    leave(target)
    t.mock.timers.tick(400)
    assert.equal(visible(), false, '指针已离开，排队的说明必须随定时器一起收掉')
  } finally {
    dispose()
  }
})

test('同目标内重复 mouseover 不重排延迟', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    t.mock.timers.tick(200)
    hover(target)
    t.mock.timers.tick(200)
    assert.equal(visible(), true, '同目标重复进入不能把 400ms 重新计时')
  } finally {
    dispose()
  }
})

test('定时器到点时目标已不在 hover：不浮出', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    target.hovered = false
    t.mock.timers.tick(400)
    assert.equal(visible(), false, '漏了 mouseout 时由 hover 判据兜底')
  } finally {
    dispose()
  }
})

test('已显示后指针离开目标：立即收起', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    t.mock.timers.tick(400)
    assert.equal(visible(), true)
    leave(target)
    assert.equal(visible(), false)
  } finally {
    dispose()
  }
})

test('指针划出文档根：排队与已显示都收掉', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    root.emit('mouseleave', {})
    t.mock.timers.tick(400)
    assert.equal(visible(), false, '未收到 mouseout 时由根 mouseleave 兜底')

    hover(target)
    t.mock.timers.tick(400)
    assert.equal(visible(), true)
    root.emit('mouseleave', {})
    assert.equal(visible(), false, '已显示的说明随离开窗口收起')
  } finally {
    dispose()
  }
})

test('窗口失焦：说明收起', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const dispose = installTooltips()
  try {
    const target = tipTarget('设置')
    hover(target)
    t.mock.timers.tick(400)
    assert.equal(visible(), true)
    win.emit('blur', { target: win })
    assert.equal(visible(), false)
  } finally {
    dispose()
  }
})
