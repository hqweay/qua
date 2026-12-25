/**
 * **把「内容含…」命中的字标出来**：正文、标签、属性里都标，用浏览器的高亮层，不动 DOM。
 *
 * 只标眼前画着的这些；行随滚动换进来时由观察器补，合并到下一帧。
 */
import { contentMatchRanges, type ContentMatch, type QueryNode } from '../../core/index.ts'
import { clearHits, setHighlight } from '../../view/editor/hit-paint.ts'
import { claimHighlightKey, releaseHighlightKey } from '../search/highlight-key.ts'

/** 结果里会出现命中字的地方 */
const TEXT_SPOTS = '.tx, .tag-chip-label, .blk-props-line, .tv-cell, .vcard-title'

/** 条件里正着问的「内容含…」；`非` 里的不标——命中它的恰好是被排掉的 */
export function contentMatchesIn(...nodes: readonly (QueryNode | null | undefined)[]): ContentMatch[] {
  const out: ContentMatch[] = []
  const visit = (n: QueryNode): void => {
    if ('all' in n) n.all.forEach(visit)
    else if ('any' in n) n.any.forEach(visit)
    else if ('text' in n && typeof n.text === 'object' && 'match' in n.text) out.push(n.text)
  }
  for (const n of nodes) if (n) visit(n)
  return out
}

export class ContentHits {
  private readonly root: HTMLElement
  private readonly key = claimHighlightKey('content-match')
  private readonly observer: MutationObserver
  private matches: readonly ContentMatch[] = []
  private sig = ''
  private frame = 0
  /** 每一格的命中位置：打字只改一格，别的格不必重算（转拼音不便宜） */
  private found = new WeakMap<HTMLElement, { text: string; at: [number, number][] }>()

  constructor(root: HTMLElement) {
    this.root = root
    this.observer = new MutationObserver(() => this.schedule())
  }

  set(matches: readonly ContentMatch[]): void {
    const sig = JSON.stringify(matches)
    if (sig === this.sig) return
    this.sig = sig
    this.matches = matches
    this.found = new WeakMap()
    this.observer.disconnect()
    if (matches.length === 0) {
      cancelAnimationFrame(this.frame)
      this.frame = 0
      clearHits(this.key)
      return
    }
    this.observer.observe(this.root, { childList: true, subtree: true, characterData: true })
    this.schedule()
  }

  dispose(): void {
    this.set([])
    releaseHighlightKey(this.key)
  }

  private schedule(): void {
    if (this.frame !== 0) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.paint()
    })
  }

  private paint(): void {
    const ranges: Range[] = []
    for (const spot of this.root.querySelectorAll<HTMLElement>(TEXT_SPOTS)) {
      const text = spot.textContent ?? ''
      if (text === '') continue
      let hit = this.found.get(spot)
      if (hit?.text !== text) {
        hit = { text, at: this.matches.flatMap((m) => contentMatchRanges(text, m)) }
        this.found.set(spot, hit)
      }
      for (const [from, to] of hit.at) {
        const r = rangeIn(spot, from, to)
        if (r) ranges.push(r)
      }
    }
    setHighlight(this.key, ranges)
  }
}

/** `textContent` 里的一段 → DOM 区间 */
function rangeIn(host: HTMLElement, from: number, to: number): Range | null {
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  const r = document.createRange()
  let at = 0
  let open = false
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.nodeValue?.length ?? 0
    if (!open && from < at + len) {
      r.setStart(n, from - at)
      open = true
    }
    if (open && to <= at + len) {
      r.setEnd(n, to - at)
      return r
    }
    at += len
  }
  return null
}
