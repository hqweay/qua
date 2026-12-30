import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { trackPointerResize } from '../src/ui/views/pointer-resize.ts'

class PointerTarget extends EventTarget {
  fire(type: string, pointerId: number, clientX = 0): void {
    const event = Object.assign(new Event(type), { pointerId, clientX })
    this.dispatchEvent(event)
  }
}

test('resize ignores other pointers and commits only a changed final width', () => {
  const target = new PointerTarget()
  const previews: number[] = []
  const finishes: Array<number | null> = []
  trackPointerResize(target as unknown as Window, 7, 100, 120, (width) => previews.push(width), (width) => finishes.push(width))
  target.fire('pointermove', 9, 140)
  target.fire('pointerup', 9, 140)
  target.fire('pointercancel', 9, 140)
  assert.deepEqual(previews, [])
  assert.deepEqual(finishes, [])
  target.fire('pointermove', 7, 140)
  target.fire('pointerup', 7, 140)
  target.fire('pointermove', 7, 150)
  assert.deepEqual(previews, [160])
  assert.deepEqual(finishes, [160])
})

test('resize click or return-to-origin does not commit; cancel restores preview', () => {
  const target = new PointerTarget()
  const previews: number[] = []
  const finishes: Array<number | null> = []
  trackPointerResize(target as unknown as Window, 1, 50, 120, (width) => previews.push(width), (width) => finishes.push(width))
  target.fire('pointerup', 1, 50)
  assert.deepEqual(previews, [])
  assert.deepEqual(finishes, [null], 'a no-move click must not write a width')

  trackPointerResize(target as unknown as Window, 2, 50, 120, (width) => previews.push(width), (width) => finishes.push(width))
  target.fire('pointermove', 2, 70)
  target.fire('pointerup', 2, 50)
  assert.deepEqual(previews, [140, 120], 'returning to the initial width restores the preview')
  assert.deepEqual(finishes, [null, null], 'net-zero movement must not create a write')

  trackPointerResize(target as unknown as Window, 3, 50, 120, (width) => previews.push(width), (width) => finishes.push(width))
  target.fire('pointermove', 3, 80)
  target.fire('pointercancel', 3, 80)
  assert.deepEqual(previews, [140, 120, 150, 120], 'cancel restores the starting width')
  assert.deepEqual(finishes, [null, null, null], 'cancel must not commit')
})

test('table disposal cancels resize and concurrent pointerdown is ignored', () => {
  const source = readFileSync(new URL('../src/ui/views/view-table.ts', import.meta.url), 'utf8')
  const dispose = source.match(/dispose\(\): void \{([\s\S]*?)\n  \}/)?.[1] ?? ''
  const resize = source.match(/private resizeHandle\([\s\S]*?\n  \}/)?.[0] ?? ''
  assert.match(dispose, /this\.cancelResize\?\.\(\)/)
  assert.match(resize, /if \(this\.cancelResize\) return/)
  assert.match(resize, /trackPointerResize\(window, e\.pointerId/)
  assert.match(resize, /if \(width !== null\) this\.deps\.setWidth/)
})

test('PDF mount checks disposal after fileSize before creating worker', () => {
  const source = readFileSync(new URL('../src/view/reader/pdf.ts', import.meta.url), 'utf8')
  assert.match(source, /const total = await this\.fileSize\(\)\s*if \(this\.destroyed\) return\s*const params/)
})
