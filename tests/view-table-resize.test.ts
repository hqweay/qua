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

test('resize handles only its pointer and settles once on matching up or cancel', () => {
  const target = new PointerTarget()
  let moves = 0
  let commits = 0
  let cancels = 0
  const stop = trackPointerResize(target as unknown as Window, 7, () => moves++, () => commits++, () => cancels++)
  target.fire('pointermove', 9, 5)
  target.fire('pointerup', 9, 6)
  target.fire('pointercancel', 9, 7)
  assert.equal(moves, 0)
  assert.equal(commits, 0)
  assert.equal(cancels, 0)
  target.fire('pointermove', 7, 8)
  target.fire('pointercancel', 7, 9)
  target.fire('pointermove', 7, 10)
  target.fire('pointerup', 7, 11)
  assert.equal(moves, 1)
  assert.equal(commits, 0)
  assert.equal(cancels, 1)

  trackPointerResize(target as unknown as Window, 12, () => moves++, () => commits++, () => cancels++)
  target.fire('pointermove', 12, 13)
  target.fire('pointerup', 12, 14)
  target.fire('pointermove', 12, 15)
  assert.equal(moves, 2)
  assert.equal(commits, 1)
  stop()
})

test('PDF mount checks disposal after fileSize before creating worker', () => {
  const source = readFileSync(new URL('../src/view/reader/pdf.ts', import.meta.url), 'utf8')
  assert.match(source, /const total = await this\.fileSize\(\)\s*if \(this\.destroyed\) return\s*const params/)
})

test('table disposal cancels resize and pointercancel restores preview width', () => {
  const source = readFileSync(new URL('../src/ui/views/view-table.ts', import.meta.url), 'utf8')
  const gesture = readFileSync(new URL('../src/ui/views/pointer-resize.ts', import.meta.url), 'utf8')
  const dispose = source.match(/dispose\(\): void \{([\s\S]*?)\n  \}/)?.[1] ?? ''
  const resize = source.match(/private resizeHandle\([\s\S]*?\n  \}/)?.[0] ?? ''
  assert.match(dispose, /this\.cancelResize\?\.\(\)/)
  assert.match(resize, /trackPointerResize\(window, e\.pointerId/)
  assert.match(resize, /col\.width = startW[\s\S]*?this\.applyShape\(\)/)
  assert.match(gesture, /event\.pointerId !== pointerId/)
  assert.match(gesture, /addEventListener\('pointercancel'/)
})
