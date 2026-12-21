/**
 * **日记流装载窗口**：按视口高度装天，不按固定天数。
 *
 * 为什么：日记流闪的原是「先画 3 天再在视口里把更早的天一批批补出来」；
 * 用固定 N 天（曾经是 30）挡住它，代价与内容量无关——一天很重时白读、很轻时又不够。
 * 这里只回答一件事：**当前视口还差多少高度**，就再装下一天，直到盖住视口并留一点预读。
 *
 * 判据：
 *   · 窗口宽度 `viewport` 量的是滚动容器当前尺寸；量不到给一个安全的默认值；
 *   · 高度估算是「行 × 行高尚可」的**近似**（与虚拟化同一套 `visibleRowHeight` ＋ 折行估算），
 *     只用来决定多装一天还是停——高出一点由首屏之后的 `fill()` 兜底，低出一点只是多装一天；
 *   · 已装的天按日期降序给出；「铺满首屏」的那几段单独交出（派生栏预热只等它们）。
 */
import {
  isJournal,
  journalDate,
  journalId,
  mkJournalBlock,
  plainText,
  visibleRows,
  type Block,
  type Doc,
  type FoldState,
  type JournalFeedEntry,
  type ShellCol,
} from '../core/index.ts'
import { visibleRowHeight } from '../view/editor/block-dom.ts'

export interface FeedGeometry {
  /** 滚动容器可见高度（px） */
  height: number
  /** 滚动容器宽度（px，折行估算用） */
  width: number
  folded?: FoldState
  bodyFolded?: FoldState
}

export interface FeedWindowSource {
  /**
   * 日记流成员目录（升序日期）：写过的天 ∪ 被引用但还没物化的天。
   * `pending` 的条目只画空天段、不装块；一个来源回答全部成员，调用方不再自己并两份名单。
   */
  entries: () => readonly JournalFeedEntry[]
  /** 装一批天（子树＋祖先链），装完回调；整库模式同步回调 */
  load: (ids: readonly string[], then: () => void) => void
  get: (id: string) => Block | undefined
  geometry: () => FeedGeometry
}

export interface FeedWindowResult {
  /** 装好的天（日期降序） */
  blocks: Block[]
  /** 其中落在首屏视口内的那几段（预热派生栏只等它们；含空天段的只读宿主） */
  visible: Block[]
  /** 引用日期落进本窗口的空天段（与真实天按日期交错，`beforeRootId` 指向后一天） */
  shells: ShellCol[]
}

const DEFAULT_HEIGHT = 720
const DEFAULT_WIDTH = 720
const SECTION_GAP = 40
const ROOT_TITLE_GAP = 16
const WRAP_LINE_H = 24
/** 空天段（只读日期头 ＋ 落笔位）的估算高度；只参与窗口裁剪，不影响真实几何 */
const SHELL_SECTION_HEIGHT = 96

/** 目录 → 窗口候选：先剔未来，再按日期降序；`limit` 截最近 N 条（复盘固定天数用）。 */
export function feedEntriesOf(
  entries: readonly JournalFeedEntry[],
  anchor: string,
  limit?: number,
): JournalFeedEntry[] {
  const sorted = entries.filter((e) => e.date <= anchor).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  return limit === undefined ? sorted : sorted.slice(0, Math.max(0, limit))
}

/**
 * 空天段按日期插进真实根之间：`beforeRootId` 指向它后面第一个更早的真实根；
 * 没有更早的根就挂 `null`（追加到末尾）。日期与根都按降序给/归位。
 */
export function anchorFeedShells(
  shellDates: readonly string[],
  roots: readonly { id: string; date: string }[],
): ShellCol[] {
  const sortedShellDates = [...new Set(shellDates)].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
  const sortedRoots = [...roots].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  return sortedShellDates.map((date) => ({
    kind: 'feed',
    date,
    beforeRootId: sortedRoots.find((r) => r.date < date)?.id ?? null,
  }))
}

/**
 * 同步版本的窗口选择（整库启动 / 测试）：按候选目录装到盖住视口，
 * 交回真实天与按位置锚好的空天段。异步装载器与它共用同一套候选排序和高度估算。
 */
export function pickFeedEntriesWindow(
  entries: readonly JournalFeedEntry[],
  anchor: string,
  geom: FeedGeometry,
  getBlock: (id: string) => Block | undefined,
): { blocks: Block[]; shells: ShellCol[] } {
  const blocks: Block[] = []
  const shellDates: string[] = []
  const target = feedTargetHeight(geom.height)
  for (const entry of feedEntriesOf(entries, anchor)) {
    if (entry.pending) {
      shellDates.push(entry.date)
    } else {
      const b = getBlock(journalId(entry.date))
      if (b && isJournal(b)) blocks.push(b)
    }
    if (
      blocks.length + shellDates.length > 0 &&
      feedEstimateHeightWithShells(blocks, shellDates.length, geom) >= target
    ) {
      break
    }
  }
  return {
    blocks,
    shells: anchorFeedShells(
      shellDates,
      blocks.map((b) => ({ id: b.id, date: journalDate(b) })),
    ),
  }
}

/** 窗口估算：真实天的高度 ＋ 空天段高度与段间距（只回答「装够视口没有」）。 */
export function feedEstimateHeightWithShells(
  blocks: readonly Block[],
  shellCount: number,
  geom: FeedGeometry,
): number {
  if (blocks.length === 0 && shellCount === 0) return 0
  const base = blocks.length > 0 ? feedEstimateHeight(blocks, geom) : 0
  const sections = blocks.length + shellCount
  const extraGaps = Math.max(0, sections - 1) * SECTION_GAP - Math.max(0, blocks.length - 1) * SECTION_GAP
  return base + shellCount * SHELL_SECTION_HEIGHT + extraGaps
}

/** 首屏要盖住的高度：视口 ＋ 一段预读，避免装载完成边沿上刚好差一行 */
export function feedTargetHeight(height: number): number {
  const h = height > 0 ? height : DEFAULT_HEIGHT
  return h + Math.max(160, Math.round(h * 0.15))
}

/** 视口下方常驻的预读高度（屏数）：不足这一屏就开始取更早的天，而不是等用户滚到底 */
const FEED_LOOKAHEAD_SCREENS = 1

/**
 * **下滚预读的缺口**：视口底到文档底还差多少像素才够一屏缓冲。
 *
 * 为什么量缓冲而不是等「滚到底」：加载是异步的，等看到底再开始已经晚了一整段；
 * 只要视口下方还有一屏已装内容，用户滚到那里之前新的一批就已经接上。
 * 页比视口短时 `ahead` 为负，缺口自动包含「先把视口铺满」那一段。
 *
 * 返回 0 ＝ 缓冲已够；返回值＝这次该向库要的估算高度。
 */
export function feedAheadGap(scroll: { viewport: number; scrollTop: number; scrollHeight: number }): number {
  const viewport = scroll.viewport > 0 ? scroll.viewport : DEFAULT_HEIGHT
  const target = Math.max(200, Math.round(viewport * FEED_LOOKAHEAD_SCREENS))
  const ahead = scroll.scrollHeight - (scroll.scrollTop + viewport)
  return Math.max(0, target - ahead)
}

function textWidthOf(text: string): number {
  let px = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    px += code >= 0x2e80 ? 15 : ch === '\t' ? 30 : 8
  }
  return px
}

function wrapExtra(block: Block, width: number): number {
  const text = plainText(block.content)
  if (text === '') return 0
  const lines = Math.max(1, Math.ceil(textWidthOf(text) / Math.max(120, width)))
  return (lines - 1) * WRAP_LINE_H
}

/** 每个根（天）按当前折叠态估出来的高度；不含段间距 */
function rootHeights(blocks: readonly Block[], geom: FeedGeometry): number[] {
  const width = geom.width > 0 ? geom.width : DEFAULT_WIDTH
  const doc: Doc = { roots: [...blocks], folded: geom.folded, bodyFolded: geom.bodyFolded }
  const out = new Array<number>(blocks.length).fill(0)
  let idx = -1
  for (const r of visibleRows(doc)) {
    if (r.depth === 0) idx++
    if (r.hidden || idx < 0 || idx >= out.length) continue
    const avail = Math.max(160, width - 64 - r.depth * 24)
    out[idx] += visibleRowHeight(r.block) + wrapExtra(r.block, avail)
  }
  for (let i = 0; i < out.length; i++) if (out[i]! > 0) out[i]! += ROOT_TITLE_GAP
  return out
}

/** 这一批天（按日期降序）在当前视口里估出来的总高 */
export function feedEstimateHeight(blocks: readonly Block[], geom: FeedGeometry): number {
  if (blocks.length === 0) return 0
  const hs = rootHeights(blocks, geom)
  let total = 0
  for (const h of hs) total += h
  total += Math.max(0, blocks.length - 1) * SECTION_GAP
  return total
}

/** 其中落在首屏视口里的根（按高度估算；至少包含第一段） */
export function feedVisibleBlocks(blocks: readonly Block[], geom: FeedGeometry): Block[] {
  if (blocks.length <= 1) return blocks.slice()
  const height = geom.height > 0 ? geom.height : DEFAULT_HEIGHT
  const hs = rootHeights(blocks, geom)
  let top = 0
  let n = 0
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) top += SECTION_GAP
    if (top >= height) break
    n++
    top += hs[i]!
  }
  return blocks.slice(0, Math.max(1, n))
}

/**
 * 从已排好序（日期降序）的候选天里挑出盖住视口的窗口。
 * 同步路径（整库／演示换库）用它；异步装载与它共用同一份估算。
 */
export function pickFeedWindow(days: readonly Block[], geom: FeedGeometry): FeedWindowResult {
  const target = feedTargetHeight(geom.height)
  const blocks: Block[] = []
  for (const day of days) {
    blocks.push(day)
    if (feedEstimateHeight(blocks, geom) >= target) break
  }
  return { blocks, visible: feedVisibleBlocks(blocks, geom), shells: [] }
}

/** 日记流窗口选项：`through` 让历史回放把窗口装到旧视口锚点所在的那一天。 */
export interface FeedWindowOptions {
  /** 窗口顶部的基准日（通常是今天） */
  anchor: string
  /** 固定窗口天数（复盘）；省略＝按视口高度装 */
  days?: number
  /** 跳过已装的天（下滚追加用） */
  skip?: ReadonlySet<string>
  /** 这次至少要新装出的估算高度 */
  minHeight?: number
  /**
   * 至少装到这一天（含）：历史回放回到滚动过的日记流时，视口锚可能在首屏窗口之外。
   * 到达这一天后仍按视口高度补足更早的段，避免锚点下面没有内容、滚动位置被夹到底。
   */
  through?: string
}

/**
 * **装一屏日记流**：从返回的第 1 天开始，一天一天装，直到估算高度盖住视口 ＋ 预读。
 * （下滚追加按 `minHeight` 给的高度算。）
 *
 * `days` 给定时（复盘 N 天）是固定窗口，直接按日期降序装前 N 天；否则按视口。
 * `skip` 给定时跳过已装的天（下滚追加用），`minHeight` 是这次至少要新装出的估算高度。
 * `through` 给定时（历史回放恢复旧视口），装到该日之后再按视口高度补足其下的段。
 */
export function loadFeedWindow(
  src: FeedWindowSource,
  opts: FeedWindowOptions,
  done: (r: FeedWindowResult) => void,
): void {
  let candidates = feedEntriesOf(src.entries(), opts.anchor).filter((e) => !opts.skip?.has(journalId(e.date)))
  if (opts.days === undefined) {
    if (!opts.skip?.has(journalId(opts.anchor)) && !candidates.some((e) => e.date === opts.anchor)) {
      candidates.unshift({ date: opts.anchor, pending: false })
    }
  }
  if (candidates.length === 0) {
    done({ blocks: [], visible: [], shells: [] })
    return
  }
  const finishOf = (blocks: Block[], selected: readonly JournalFeedEntry[]): void => {
    const geom = src.geometry()
    const shells = anchorFeedShells(
      selected.filter((e) => e.pending).map((e) => e.date),
      blocks.map((b) => ({ id: b.id, date: journalDate(b) })),
    )
    const visible = [...feedVisibleBlocks(blocks, geom), ...shells.map((c) => mkJournalBlock(c.date))]
    done({ blocks, visible, shells })
  }
  if (opts.days !== undefined) {
    const chosen = candidates.slice(0, Math.max(0, opts.days))
    if (chosen.length === 0) {
      done({ blocks: [], visible: [], shells: [] })
      return
    }
    const ids = chosen.filter((e) => !e.pending).map((e) => journalId(e.date))
    if (ids.length === 0) {
      finishOf([], chosen)
      return
    }
    src.load(ids, () => {
      const idset = new Set(ids)
      const blocks = chosen
        .filter((e) => !e.pending && idset.has(journalId(e.date)))
        .map((e) => src.get(journalId(e.date)))
        .filter((b): b is Block => b !== undefined && isJournal(b))
      finishOf(blocks, chosen)
    })
    return
  }
  const blocks: Block[] = []
  const selected: JournalFeedEntry[] = []
  const through = opts.through ?? ''
  let reachedThrough = through === ''
  const suffixBlocks: Block[] = []
  let suffixShells = 0
  let i = 0
  const step = (): void => {
    if (i >= candidates.length) {
      finishOf(blocks, selected)
      return
    }
    const entry = candidates[i++]!
    if (!reachedThrough && entry.date <= through) reachedThrough = true
    const afterOne = (): void => {
      const shellCount = selected.filter((e) => e.pending).length
      const geom = src.geometry()
      const target = opts.minHeight ?? feedTargetHeight(geom.height)
      const enoughTotal =
        blocks.length + shellCount > 0 && feedEstimateHeightWithShells(blocks, shellCount, geom) >= target
      // 历史回放：到达锚点日以后，它下面还得够铺一屏；否则把锚点对到顶会被滚到底夹住。
      const enoughSuffix =
        through === '' ||
        (reachedThrough && feedEstimateHeightWithShells(suffixBlocks, suffixShells, geom) >= target)
      const enough = enoughTotal && enoughSuffix
      if (!enough && i < candidates.length) step()
      else finishOf(blocks, selected)
    }
    if (entry.pending) {
      selected.push(entry)
      if (reachedThrough) suffixShells++
      afterOne()
      return
    }
    const id = journalId(entry.date)
    src.load([id], () => {
      const b = src.get(id)
      if (b && isJournal(b) && !blocks.some((x) => x.id === id)) {
        blocks.push(b)
        selected.push(entry)
        if (reachedThrough) suffixBlocks.push(b)
      }
      afterOne()
    })
  }
  step()
}
