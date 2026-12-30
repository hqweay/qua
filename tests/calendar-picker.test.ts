import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarNavPicker, datePicker } from '../src/ui/overlay/date-picker.ts'

test('年月格点击回传四位年份，零年和低年份的有效格子不会被出口拒绝', (t) => {
  const created: EventTarget[] = []
  const create = () => {
    const el = Object.assign(new EventTarget(), {
      dataset: {}, classList: { add: () => undefined },
      append: () => undefined, appendChild: () => undefined, replaceChildren: () => undefined,
      setAttribute: () => undefined, querySelectorAll: () => [],
    })
    created.push(el)
    return el
  }
  function stub(name: string, value: unknown) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  stub('document', { createElement: create, createElementNS: create })
  stub('requestAnimationFrame', () => 0)
  for (const year of ['0000', '0099', '0999', '2026']) {
    for (const scale of ['month', 'year'] as const) {
      created.length = 0
      const picked: string[] = []
      datePicker({ initial: `${year}-01-01`, scale, onPick: (date) => picked.push(date) })
      for (const el of created) {
        if ((el as HTMLElement).dataset.date) el.dispatchEvent(new Event('click'))
      }
      const expected = scale === 'month'
        ? Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`)
        : Array.from({ length: 10 }, (_, i) => `${year.slice(0, 3)}${i}-01-01`)
      assert.deepEqual(picked, expected)
    }
  }

  created.length = 0
  const picked: string[] = []
  const picker = calendarNavPicker({ selected: '0000-01-31', kind: 'month', onPick: (day) => picked.push(day) })
  const arrows = created.filter((el) => (el as HTMLElement).className === 'dock-btn cal-nav')
  for (const arrow of arrows) {
    created.length = 0
    arrow.dispatchEvent(new Event('click'))
    const february = created.find((el) => (el as HTMLElement).dataset.date?.endsWith('-02-01'))
    assert.ok(february)
    february.dispatchEvent(new Event('click'))
  }
  assert.deepEqual(picked, ['0000-02-29', '0001-02-28'])
  picker.dispose()
})
