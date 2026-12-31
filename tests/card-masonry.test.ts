import { getEventListeners } from 'node:events'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mountCardMasonry, packCards } from '../src/ui/views/card-masonry.ts'

function positions(heights: number[], columns: number, gap = 10): number[][] {
  const slots: number[][] = []
  const cards = heights.map((height, index) => ({ height, index }))
  packCards(cards, columns, gap, (card, col, top) => slots.push([card.index, col, top]))
  return slots
}

test('瀑布流按记录序接最短列，同高优先左列，长图不占相邻列下一张的位置', () => {
  assert.deepEqual(positions([300, 100, 100, 60, 40, 50], 3), [
    [0, 1, 0], [1, 2, 0], [2, 3, 0], [3, 2, 110], [4, 3, 110], [5, 3, 160],
  ])
})

test('瀑布流保留分数高度和间距，空集、单列和未铺满首行不造空格', () => {
  assert.deepEqual(positions([], 3), [])
  assert.deepEqual(positions([101.25, 90.5], 6), [[0, 1, 0], [1, 2, 0]])
  assert.deepEqual(positions([101.25, 90.5, 80], 1, 7.5), [[0, 1, 0], [1, 1, 108.75], [2, 1, 206.75]])
})

test('瀑布流追加不挪旧卡，异步封面变高后按新尺寸填空', () => {
  const heights = [70, 240, 85, 90]
  const initial = positions(heights, 2)
  assert.deepEqual(positions([...heights, 80], 2).slice(0, heights.length), initial)
  assert.deepEqual(initial.slice(2), [[2, 1, 80], [3, 1, 175]])
  assert.deepEqual(positions([340, ...heights.slice(1)], 2).slice(2), [[2, 2, 250], [3, 2, 345]])
})

test('跳过未排版的屏外卡片时保留整行占位，前后两段分别续最短列，测完重新连排', () => {
  const heights = [60, 120, 0, 70, 0, 0, 150, 90, 80]
  const slots: number[][] = []
  packCards(heights.map((height) => ({ height })), 2, 10, (_, col, top, row) => slots.push([row, col, top]))
  assert.deepEqual(slots, [
    [1, 1, 0], [1, 2, 0],
    [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0],
    [4, 1, 0], [4, 2, 0], [4, 2, 100],
  ])
  const filled = positions(heights.map((h) => h || 100), 2)
  assert.ok(filled.slice(2).every(([, col, top]) => col > 0 && top > 0))
})

function stubFor(t: TestContext) {
  return (name: string, value: unknown): void => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
}

test('离屏卡重新露面时仍高 419.0625px，须补测一次，已排卡和卸载后都不再订阅', (t) => {
  const stub = stubFor(t)
  let visible = false
  class Card {
    classList = { contains: (name: string) => name === 'vcard' }
    firstElementChild = { checkVisibility: () => visible }
  }
  const card = new Card()
  const root = Object.assign(new EventTarget(), { children: [card], dataset: {}, style: { removeProperty() {} } })
  const observed = new Set<unknown>()
  let reports = 0
  stub('HTMLElement', Card)
  stub('MutationObserver', class { observe() {} disconnect() {} })
  stub('ResizeObserver', class {
    notify: (entries: unknown[]) => void
    constructor(notify: (entries: unknown[]) => void) { this.notify = notify }
    observe(target: unknown) {
      if (observed.has(target)) return
      observed.add(target)
      if (target === card) {
        reports++
        this.notify([{ target, borderBoxSize: [{ blockSize: 419.0625 }] }])
      }
    }
    unobserve(target: unknown) { observed.delete(target) }
    disconnect() { observed.clear() }
  })
  stub('requestAnimationFrame', () => 1)
  stub('cancelAnimationFrame', () => undefined)
  const reveal = () => {
    const event = new Event('contentvisibilityautostatechange')
    Object.defineProperties(event, { target: { value: card }, skipped: { value: !visible } })
    root.dispatchEvent(event)
  }
  const off = mountCardMasonry(root as unknown as HTMLElement)
  reveal()
  assert.equal(reports, 1)
  visible = true
  reveal()
  assert.equal(reports, 2)
  reveal()
  assert.equal(reports, 2)
  off()
  assert.equal(getEventListeners(root, 'contentvisibilityautostatechange').length, 0)
  reveal()
  assert.equal(observed.size, 0)
})

test('四列图注编辑收尾换卡时首帧仍在第 4 列，随后按实高续排；换块或换位置不能借坐标', (t) => {
  const stub = stubFor(t)
  class Card {
    classList = { contains: (name: string) => name === 'vcard' }
    parentElement: object | null = null
    style: Record<string, string> = {}
    dataset: { blockId: string }
    constructor(id: string) { this.dataset = { blockId: id } }
  }
  const children = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => new Card(id))
  const root = Object.assign(new EventTarget(), {
    children, dataset: {}, isConnected: true,
    style: { getPropertyValue: () => '300px', removeProperty() {} },
  })
  for (const el of children) el.parentElement = root
  let collect: () => void
  let frame: () => void
  let resize: (entries: unknown[]) => void
  stub('HTMLElement', Card)
  stub('MutationObserver', class {
    constructor(fn: () => void) { collect = fn }
    observe() {} disconnect() {}
  })
  stub('ResizeObserver', class {
    constructor(fn: typeof resize) { resize = fn }
    observe() {} unobserve() {} disconnect() {}
  })
  stub('requestAnimationFrame', (fn: () => void) => { frame = fn; return 1 })
  stub('cancelAnimationFrame', () => undefined)
  stub('getComputedStyle', () => ({ gridTemplateColumns: '600px 600px 600px 600px', rowGap: '10px', columnGap: '10px' }))
  stub('CSS', { px: (n: number) => n })
  const off = mountCardMasonry(root as unknown as HTMLElement)
  const entry = (target: object, blockSize: number) => ({ target, borderBoxSize: [{ blockSize, inlineSize: 2430 }] })
  const replace = (i: number, id: string) => {
    children[i].parentElement = null
    children[i] = Object.assign(new Card(id), { parentElement: root })
  }
  resize!([entry(root, 900), ...[260, 348, 847, 350, 500, 354].map((h, i) => entry(children[i], h))])
  frame!()
  const before = { ...children[3].style }
  assert.match(before.insetInlineStart, /\* 3\)/)
  children[3].style.color = 'red'
  replace(3, 'd')
  collect!()
  assert.deepEqual(children[3].style, before)
  resize!([entry(children[3], 100)])
  frame!()
  assert.equal(children[4].style.marginBlockStart, '110')
  replace(2, 'd')
  replace(3, 'other')
  collect!()
  assert.deepEqual(children[2].style, {})
  assert.deepEqual(children[3].style, {})
  off()
  assert.equal(children[4].style.gridArea, '')
})
