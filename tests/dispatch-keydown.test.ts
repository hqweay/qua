import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installKeydown } from '../src/core/infra/dispatch.ts'
import { setUserKeys } from '../src/core/infra/bindings.ts'

type Surface = 'main' | 'capture' | 'island' | 'input' | 'textarea' | 'other'

function press(surface: Surface, opts: {
  key?: string
  mac?: boolean
  shift?: boolean
  code?: boolean
  layer?: boolean
  handled?: boolean
  consumed?: 'before' | 'target' | 'stop'
} = {}) {
  const capture: ((e: KeyboardEvent) => void)[] = []
  const bubble: typeof capture = []
  const commands: string[] = []
  const field = surface === 'input' || surface === 'textarea'
  const target = {
    isContentEditable: !field && surface !== 'other',
    closest: (selector: string) => field && selector.includes(surface) ? target : null,
  }
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const doc = {
    addEventListener(type: string, fn: (e: KeyboardEvent) => void, early: boolean | AddEventListenerOptions = false) {
      if (type === 'keydown') (early === true || (early && early.capture) ? capture : bubble).push(fn)
    },
  }
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true })
  try {
    installKeydown({
      ctx: () => ({ editorTextFocus: target.isContentEditable, codeEditorFocus: opts.code }),
      isMac: () => !!opts.mac,
      layerOpen: () => !!opts.layer,
      invoke: (name) => { commands.push(name); return opts.handled !== false },
    }, { editorEl: { contains: () => surface === 'main' || surface === 'input' } as unknown as HTMLElement })
    const key = opts.key ?? 'z'
    const event = Object.assign(new Event('keydown', { cancelable: true }), {
      key, ctrlKey: key !== 'Enter' && !opts.mac, metaKey: key !== 'Enter' && !!opts.mac, shiftKey: !!opts.shift,
    }) as KeyboardEvent
    Object.defineProperty(event, 'target', { value: target })
    if (opts.consumed === 'before') event.preventDefault()
    for (const fn of capture) fn(event)
    if (opts.consumed === 'target') event.preventDefault()
    if (opts.consumed !== 'stop') for (const fn of bubble) fn(event)
    return { commands, prevented: event.defaultPrevented }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else Reflect.deleteProperty(globalThis, 'document')
  }
}

const undo = { commands: ['core.history/undo'], prevented: true }
const redo = { commands: ['core.history/redo'], prevented: true }
const native = { commands: [], prevented: false }
const consumed = { commands: [], prevented: true }

test('主窗、快记与独立编辑面按一次撤销或重做只派发一次，命令拒绝也不重试', () => {
  for (const surface of ['main', 'capture', 'island'] as const) {
    for (const mac of [true, false]) {
      assert.deepEqual(press(surface, { mac }), undo, surface)
      assert.deepEqual(press(surface, { mac, shift: true }), redo, surface)
      assert.deepEqual(press(surface, { mac, key: 'y' }), redo, surface)
      assert.deepEqual(press(surface, { mac, handled: false }), { ...undo, prevented: surface === 'main' })
    }
  }
})

test('别名与多行字段保留原生撤销，其他无正文焦点位置与浮层不抢按键', () => {
  for (const surface of ['input', 'textarea', 'other'] as const) {
    assert.deepEqual(press(surface), native)
    assert.deepEqual(press(surface, { shift: true }), native)
  }
  for (const surface of ['main', 'capture'] as const) assert.deepEqual(press(surface, { layer: true }), native)
})

test('已经消费的撤销不再派发，主窗草稿阻止冒泡时仍拦浏览器原生撤销', () => {
  for (const surface of ['main', 'capture'] as const) {
    assert.deepEqual(press(surface, { consumed: 'before' }), consumed)
  }
  assert.deepEqual(press('capture', { consumed: 'target' }), consumed)
  assert.deepEqual(press('main', { consumed: 'stop' }), consumed)
  assert.deepEqual(press('island', { consumed: 'stop' }), native)
})

test('代码岛文字键留在岛内，撤销重做各交给应用一次', () => {
  for (const surface of ['main', 'island'] as const) {
    assert.deepEqual(press(surface, { code: true, key: 'Enter' }), native)
    assert.deepEqual(press(surface, { code: true }), undo)
    assert.deepEqual(press(surface, { code: true, shift: true }), redo)
  }
})

test('改键后主正文仍屏蔽浏览器的结构历史，新键只执行一次', () => {
  setUserKeys({ 'core.history/undo|null': 'mod+u' })
  try {
    assert.deepEqual(press('main'), consumed)
    assert.deepEqual(press('capture'), native)
    assert.deepEqual(press('main', { key: 'u' }), undo)
    assert.deepEqual(press('capture', { key: 'u' }), undo)
  } finally {
    setUserKeys({})
  }
})
