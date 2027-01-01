import assert from 'node:assert/strict'
import { test } from 'node:test'
import { layoutOf, pane, setRatio, splitPane } from '../src/core/views/split-layout.ts'
import { resizeSplit } from '../src/ui/chrome/split-resize.ts'

const pair = splitPane(pane('main'), 'main', 'right', 'B')!
const frames = new Map<number, FrameRequestCallback>()
const events = new EventTarget()
let seq = 0
Object.assign(globalThis, {
  window: events,
  requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++seq, fn); return seq },
  cancelAnimationFrame: (id: number) => frames.delete(id),
})

function flush(): void {
  assert.equal(frames.size, 1)
  const [id, fn] = frames.entries().next().value!
  frames.delete(id)
  fn(0)
}

function drag(root = pair, path = '', hidden = new Set<string>()) {
  const captures = new Set<number>()
  const handle = Object.assign(new EventTarget(), {
    dataset: {} as DOMStringMap,
    setPointerCapture: (id: number) => captures.add(id),
    hasPointerCapture: (id: number) => captures.has(id),
    releasePointerCapture: (id: number) => captures.delete(id),
  })
  const stage = { getBoundingClientRect: () => ({ left: 120, top: 70, width: 1000, height: 500 }) } as HTMLElement
  const previews: ReturnType<typeof layoutOf>[] = []
  const commits: number[] = []
  let cancel: (() => void) | undefined
  handle.addEventListener('pointerdown', e => {
    cancel = resizeSplit(e as PointerEvent, stage, root, hidden, path, layout => previews.push(layout), ratio => {
      if (ratio !== null) commits.push(ratio)
    })
  })
  const send = (type: string, dx = 0, dy = 0, pointerId = 1) => handle.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { pointerId, clientX: 624 + dx, clientY: 318 + dy }),
  )
  send('pointerdown')
  return { send, previews, commits, cancel: () => cancel!(), handle, captures }
}

test('抓住热区边缘不跳，每帧仅预览最后一次移动，松手以终点提交一次', () => {
  const d = drag()
  for (let i = 1; i <= 100; i++) d.send('pointermove', i)
  flush()
  assert.equal(d.previews.length, 1)
  assert.equal(d.previews[0]!.panes[0]!.w, 0.6)
  assert.deepEqual(d.commits, [])
  d.send('pointermove', 150)
  d.send('pointerup', 200, 0, 2)
  assert.equal(d.captures.size, 1)
  d.send('pointerup', 240)
  d.send('lostpointercapture')
  assert.deepEqual(d.commits, [0.74])
  assert.equal(frames.size, 0)
  assert.equal(d.captures.size, 0)
  assert.equal(d.handle.dataset.active, undefined)
})

test('未移动、轻微抖动、拖回原处和已达边界时不提交', () => {
  for (const [root, moved, up] of [[pair, 0, 0], [pair, 2, 1], [pair, 50, 0], [setRatio(pair, '', 1), 40, 50]] as const) {
    const d = drag(root)
    d.send('pointermove', moved)
    if (frames.size) flush()
    d.send('pointerup', up)
    assert.deepEqual(d.commits, [])
    if (d.previews.length) assert.deepEqual(d.previews.at(-1), layoutOf(root))
  }
})

test('取消会恢复原比例，停止待画帧并释放指针，下次拖动仍可提交', () => {
  for (const reason of ['pointercancel', 'lostpointercapture', 'Escape', 'blur', 'replace']) {
    const d = drag()
    d.send('pointermove', 120)
    flush()
    d.send('pointermove', 150)
    if (reason === 'replace') d.cancel()
    else if (reason === 'Escape') events.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
    else if (reason === 'blur') events.dispatchEvent(new Event('blur'))
    else d.send(reason)
    d.send('pointerup', 160)
    assert.deepEqual(d.commits, [], reason)
    assert.deepEqual(d.previews.at(-1), layoutOf(pair), reason)
    assert.equal(frames.size, 0)
    assert.equal(d.captures.size, 0)
    assert.equal(d.handle.dataset.active, undefined)
    d.send('pointerdown')
    d.send('pointerup', 50)
    assert.deepEqual(d.commits, [0.55])
  }
})

test('主屏隐藏后混排仍按原分隔条的跨度换算，横向只看 X，纵向只看 Y', () => {
  const root = splitPane(splitPane(pair, 'B', 'right', 'D')!, 'B', 'bottom', 'C')!
  const hidden = new Set(['main'])
  for (const cut of layoutOf(root, hidden).dividers) {
    const d = drag(root, cut.path, hidden)
    d.send('pointermove', 100, -70)
    flush()
    d.send('pointerup', 100, -70)
    assert.equal(d.commits.length, 1)
    const final = layoutOf(setRatio(root, cut.path, d.commits[0]!), hidden)
    assert.deepEqual(d.previews[0], final)
    const moved = final.dividers.find(x => x.path === cut.path)!
    const delta = cut.dir === 'row' ? (moved.x - cut.x) * 1000 : (moved.y - cut.y) * 500
    assert.ok(Math.abs(delta - (cut.dir === 'row' ? 100 : -70)) < 1e-8)
  }
})
