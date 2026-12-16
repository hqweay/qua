/**
 * 日记流的下滚加载：滚到接近底部 ⇒ 追加更早的**存在的**日记天。
 *
 * 窗口按视口高度补，不设固定天数上限；只对**日记流**生效（单日聚焦不加载）。
 * 视图状态（加载到第几屏）不入库；用「已加载的 root id 集合」判断，避免索引漂移。
 */
import { isJournal, journalDate, journalId, type Block, type ShellCol } from '../../core/index.ts'
import { anchorFeedShells } from '../../app/feed-window.ts'
import { rootsForMany } from '../../app/commands/roots.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export interface FeedDeps {
  /** 滚动容器（中央编辑区的空白区）与启动收尾信号，都来自 chrome 分片 */
  blankAreaEl: HTMLElement
  markBooted: () => void
  getMainEd: () => BlockEditor
  activeBlock: () => Block
  /** 当前中心这一屏是不是日记流入口（单日聚焦不是；单根流也算） */
  isFeed: () => boolean
  /**
   * **取更早的一批天**（工作集装载）：跳过已装载的天，按视野还差的高度
   * （`needHeight` px）取到够为止；返回按日期降序的天块（已装进工作集）。
   * 整库模式下它就是从内存日期表现取。
   */
  loadOlder: (
    loaded: ReadonlySet<string>,
    needHeight: number,
  ) => Promise<{ blocks: Block[]; shells: readonly ShellCol[]; visible: readonly Block[] }>
  /** 天 → 可编辑根（pages 分片「装载单位」的物化，那里持有编辑器装配的时序） */
  materialize: (days: Block[]) => void
  /** 追加到屏前的派生栏预热（只等要追加的这一批） */
  warmDerived?: (hosts: readonly Block[]) => Promise<void> | null
  /** 段尾挂载区在追加后的新段上重建（装配层把 renderMounts 接进来） */
  afterAppend?: () => void
}

export interface Feed {
  /**
   * **把视口补满**：反复追加更早的天，直到能滚动或到上限。
   *
   * 为什么要公开它：筛选会把行整个藏掉——筛完只剩今天时 `scrollHeight == clientHeight`，
   * 滚动条消失 ⇒ 下滚加载的触发条件（滚动）永远不成立，更早那些**满足条件的天**
   * 就再也加载不出来。所以「补满视口」不能只做在启动那一拍，筛选条件一变就要再做。
   */
  fill: () => void
}

export function setupFeed(deps: FeedDeps): Feed {
  const { blankAreaEl, markBooted, getMainEd, activeBlock, materialize } = deps

  /**
   * 滚到接近底部 ⇒ 追加一批**存在的**更早日记；不造空天，窗口按视野高度算。
   *
   * ⚠️ **组合期不追加**（与 `appendRoots` 的守卫同一条理由）：这里必须在 `materializeEditableRoots`
   *    **之前**返回——那一步会物化根并改模型，而渲染会被 `appendRoots` 推迟，两者就分叉了。
   *    推迟到组合结束：用户下一次滚到底会再触发一次。
   */
  const appendMoreFeed = async (): Promise<boolean> => {
    const mainEd = getMainEd()
    const roots = mainEd.doc.roots
    if (mainEd.probe.isComposing) return false
    // 增量加载只在单列流成立：横排／网格的段数由打开它的入口定死，「往下滚」不是「要更旧的天」
    if (mainEd.layout !== 'column') return false
    if (!deps.isFeed()) return false
    if (roots.length === 0 || !roots.every((r) => isJournal(r))) return false
    if (!isJournal(activeBlock())) return false
    const loaded = new Set([
      ...roots.map((r) => r.id),
      ...mainEd.shellCols.filter((c) => c.kind === 'feed').map((c) => journalId(c.date)),
    ])
    const viewport = blankAreaEl.clientHeight || 720
    const overflowing = blankAreaEl.scrollHeight > blankAreaEl.clientHeight
    /**
     * 已经能滚（视口铺满）⇒ 只要预读半屏，追加在折叠线下不可见；
     * 还短于视口（筛选后剩得很少）⇒ 补到能盖住视口 ＋ 一点富余，避免一段段在眼前冒。
     */
    const needHeight = overflowing
      ? Math.max(200, Math.round(viewport * 0.5))
      : Math.max(200, viewport - blankAreaEl.scrollHeight + Math.round(viewport * 0.15))
    // 更早的天按目录取（全库的日期表），未装载的先装再给——不再扫内存森林
    const more = await deps.loadOlder(loaded, needHeight)
    if (more.blocks.length === 0 && more.shells.length === 0) return false
    const waiting = deps.warmDerived?.(more.visible)
    if (waiting) await waiting
    // 等待期间可能开始组合或换了屏：不要在别的屏上追加这几天
    if (mainEd.probe.isComposing || !deps.isFeed()) return false
    const now = mainEd.doc.roots
    if (now.length === 0 || !now.every((r) => isJournal(r))) return false
    materialize(more.blocks)
    const nextRoots = [...now, ...more.blocks]
    const shellDates = [
      ...mainEd.shellCols.filter((c) => c.kind === 'feed').map((c) => c.date),
      ...more.shells.map((c) => c.date),
    ]
    const nextShells = anchorFeedShells(
      shellDates,
      nextRoots.map((b) => ({ id: b.id, date: journalDate(b) })),
    )
    mainEd.appendRoots(rootsForMany(more.blocks), nextShells)
    deps.afterAppend?.()
    return true
  }

  /**
   * **追加的一把闸**：滚到底与「补满视口」可能同时想追加。
   *
   * 两边各建一个布尔闸不够：它们只在**各自的入口**互斥，两个入口之间仍会并发。
   * 并发后果不是慢，是错：两次 `loadOlder` 拿同一份「已装载」快照，算出同一批天，
   * `appendRoots` 就把同一批天追加两遍（T29 的「不出现重复的天」断言）。
   */
  let appending = false
  const appendOnce = async (): Promise<boolean> => {
    if (appending) return false
    appending = true
    try {
      return await appendMoreFeed()
    } finally {
      appending = false
    }
  }

  /**
   * **还停在底部吗**（离底 120px 内）。
   *
   * 这一个判据同时覆盖两种「要更多」：页面比视口短（没有滚动条时它恒为真）、
   * 页面够长但用户已经滚到底。**不要**换成「页面比视口短」——那样在
   * 「页面很长、用户停在底部、追加的一批又被筛选整批藏掉」时会死：追加不改变
   * 高度，滚动位置也不再变化，没有新的滚动事件可发，用户永远停在底部。
   */
  const atBottom = (): boolean =>
    blankAreaEl.scrollTop + blankAreaEl.clientHeight >= blankAreaEl.scrollHeight - 120

  /**
   * 补满视口的唯一实现（启动那一拍、滚到底、筛选变了都调它）。
   *
   * 三个必须一起处理的点：
   * ① **串行**：上一次还没补完时再来一次只置欠账，不并发追加（两次 `loadOlder`
   *    会算出同一批天数，`appendRoots` 就会把同一批天追加两遍）。
   * ② **补完再判**：`appendRoots` 会重排 DOM，高度要等渲染落地才准；每一轮
   *    循环头重读 `scrollHeight`，量的就是上一轮 `appendRoots` 落地后的高度。
   * ③ **上限与「没有更早的天」都停**：`appendOnce` 背后的 `appendMoreFeed` 会为这两件事返回 false。
   */
  let filling = false
  let refill = false
  const fill = (): void => {
    if (filling) {
      refill = true
      return
    }
    filling = true
    requestAnimationFrame(() => {
      void (async () => {
        try {
          // `i` 只是兜底，真正的停止条件是「不再停在底部」或「没有更早的天 / 到上限」
          for (let i = 0; i < 12; i++) {
            if (!atBottom()) break
            if (!(await appendOnce())) break
          }
        } finally {
          filling = false
          if (refill) {
            refill = false
            fill()
          }
        }
      })()
    })
  }

  blankAreaEl.addEventListener(
    'scroll',
    () => {
      if (atBottom()) fill()
    },
    { passive: true },
  )

  markBooted()

  // 首屏填满：如果 3 天还撑不满视口（短日记），补到能滚为止 —— 否则「下滚加载」没有触发条件。
  // 教训：初始只装 1 条连第一屏都撑不满，用户不会去「加载更多」。
  fill()

  return { fill }
}
