/** 每段已测卡共用一行，未测的整行继续由网格占位，拖动滚动条跳过的卡也不必提前排版。 */
export function packCards<T extends { height: number }>(
  cards: readonly T[],
  columns: number,
  gap: number,
  place: (card: T, column: number, top: number, row: number) => void,
): void {
  const next = Array.from({ length: columns }, () => 0)
  let row = 1
  for (let first = 0; first < cards.length; first += columns) {
    const end = Math.min(first + columns, cards.length)
    let ready = true
    for (let i = first; i < end; i++) if (!cards[i].height) ready = false
    if (!ready) {
      if (next[0]) row++
      next.fill(0)
      for (let i = first; i < end; i++) place(cards[i], 0, 0, 0)
      row++
      continue
    }
    for (let i = first; i < end; i++) {
      let col = 0
      for (let j = 1; j < columns; j++) if (next[j] < next[col]) col = j
      place(cards[i], col + 1, next[col], row)
      next[col] += cards[i].height + gap
    }
  }
}

interface Tile {
  el: HTMLElement
  height: number
  row: number
  column: number
  top: number
}

const placement = ['gridArea', 'inlineSize', 'insetInlineStart', 'marginBlockStart'] as const

function clear(tile: Tile): void {
  if (!tile.row) return
  for (const key of placement) tile.el.style[key] = ''
  tile.row = tile.column = 0
  tile.top = -1
}

export function mountCardMasonry(root: HTMLElement): () => void {
  const tiles = new WeakMap<Element, Tile>()
  const order: Tile[] = []
  let frame = 0
  let width = 0
  let track = ''
  root.dataset.masonry = '1'

  function layout(): void {
    frame = 0
    if (!root.isConnected || !width || !order.length) return
    // 列数取 CSS 已算出的轨道，固定列和 auto-fill 共用同一份最小宽判据。
    const style = getComputedStyle(root)
    const columns = style.gridTemplateColumns.split(' ').length
    const gap = style.columnGap
    const step = `(100% + ${gap}) / ${columns}`
    // 只用首批真尺寸估一次屏外高度，跳到底部时不让长属性卡把滚动条再撑出几屏。
    if (!root.style.getPropertyValue('--vcards-estimate')) {
      const sample = order.filter((tile) => tile.height)
      const total = sample.reduce((sum, tile) => sum + tile.height, 0)
      if (sample.length) root.style.setProperty('--vcards-estimate', CSS.px(total / sample.length).toString())
    }
    packCards(order, columns, parseFloat(style.rowGap), (tile, column, top, row) => {
      if (!row) return clear(tile)
      const s = tile.el.style
      if (tile.row !== row) {
        s.gridArea = `${row} / 1 / auto / -1`
        tile.row = row
      }
      // 跨整行均分余数，避免不同轨道相差 1/64px 导致换列后改高、再次换列。
      if (tile.column !== column || track !== step) {
        s.inlineSize = `calc(${step} - ${gap})`
        s.insetInlineStart = `calc(${step} * ${column - 1})`
        tile.column = column
      }
      if (tile.top !== top) {
        s.marginBlockStart = CSS.px(top).toString()
        tile.top = top
      }
    })
    track = step
  }

  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(layout)
  }

  // 卡片决定容器高度，观察回调里只收尺寸，位置统一在下一帧写回。
  const sizes = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const box = entry.borderBoxSize[0]
      if (entry.target === root) {
        if (box.inlineSize === width) continue
        width = box.inlineSize
      } else {
        const tile = tiles.get(entry.target)
        if (!tile) continue
        // content-visibility:auto 隐去的是子树，卡壳本身始终可见。
        const child = tile.el.firstElementChild
        if (tile.height || !child || child.checkVisibility({ contentVisibilityAuto: true })) {
          tile.height = box.blockSize
        }
      }
      schedule()
    }
  })

  function collect(): void {
    for (const { el } of order) {
      if (el.parentElement === root) continue
      sizes.unobserve(el)
      tiles.delete(el)
    }
    let index = 0
    let added = false
    for (const el of root.children) {
      if (!(el instanceof HTMLElement && el.classList.contains('vcard'))) continue
      let tile = tiles.get(el)
      if (!tile) {
        // 同一位置的同一块换壳时先接住原坐标，否则首次测量前会在普通网格尾部闪一帧。
        const old = order[index]
        if (old?.row && !old.el.parentElement && el.dataset.blockId && el.dataset.blockId === old.el.dataset.blockId) {
          for (const key of placement) el.style[key] = old.el.style[key]
          tile = { ...old, el }
        } else {
          tile = { el, height: 0, row: 0, column: 0, top: -1 }
        }
        tiles.set(el, tile)
        sizes.observe(el, { box: 'border-box' })
        added = true
      }
      order[index++] = tile
    }
    order.length = index
    if (!added) schedule()
    else if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }

  // 离屏卡可能沿用上次排版的真实高度，重新露面时尺寸不变，ResizeObserver 不会再报。
  function reveal(event: Event): void {
    const el = event.target
    if (!(el instanceof HTMLElement) || tiles.get(el)?.height !== 0 || (event as ContentVisibilityAutoStateChangeEvent).skipped) return
    sizes.unobserve(el)
    sizes.observe(el, { box: 'border-box' })
  }
  root.addEventListener('contentvisibilityautostatechange', reveal, { capture: true })
  const members = new MutationObserver(collect)
  members.observe(root, { childList: true })
  sizes.observe(root, { box: 'border-box' })
  collect()
  return () => {
    sizes.disconnect()
    root.removeEventListener('contentvisibilityautostatechange', reveal, { capture: true })
    members.disconnect()
    cancelAnimationFrame(frame)
    delete root.dataset.masonry
    root.style.removeProperty('--vcards-estimate')
    order.forEach(clear)
  }
}
