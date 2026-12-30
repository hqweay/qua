/**
 * 日记命令：翻日与「回今日」。
 */
import { insertJournalDay, isJournal, isJournalDate, JOURNAL_REVIEW_DEFAULT_DAYS, journalDate, journalId, shiftISO, todayISO, type Block, type OpenAction, type SecLayout, type ShellCol } from '../../core/index.ts'
import type { App } from '../../core/infra/ports.ts'
import { anchorFeedShells, feedVisibleBlocks, loadFeedWindow } from '../feed-window.ts'
import { rootsFor, rootsForMany } from './roots.ts'
import type { PageDeps } from './types.ts'

/**
 * 日记（日记流）。
 *
 * 两种形态，共用「先按落点决定要不要物化，再打开」：
 *   · **日记流**（`journalToday` 不带日期／冷启动／「回到今日」快捷）：
 *     `date` 在顶，更早的天按存在/被引用空天段降序往下（成员口径见 `journalFeedEntries`）；
 *   · **单日**（`journalShift`／`journalToday` 指定日期／聚焦这一块）：只装那一天。
 *
 * · **幂等**：id 由 `(本地日)` 确定性派生（`journalId`）⇒ 「一天一个」是结构保证，
 *   不靠扫描去重；并发/多设备打开同一天会拿到同一个 id。
 * · **只读**：日期只进 `_date`，不进 `text`；这里没有任何写 `_date` 的分支。
 * · **不引入焦点栈**：翻日/回流只是把中心槽的「当前对象」换一块或换一串（同口径）。
 */
export function journalCommands(
  d: PageDeps,
): Pick<App, 'journalToday' | 'journalShift' | 'journalReview' | 'journalShellWrite' | 'openJournal'> & {
  /** 命令层的幂等物化入口（单测钉顶层 ord 不撞车；不经 App 门面暴露） */
  ensureJournal: (date: string) => string | null
} {
  /**
   * 幂等物化：库里没有这一天的**活块**才创建（一点 op）。
   *
   * ⚠️ 删掉的同一天会以软删块留在原位，而 id 由日期确定性派生 ⇒ 再打开必须
   *    **复活那一块**。新建会得到两个同 id 的块，之后所有按 id 的读都只看得到先序第一个。
   */
  const ensure = (date: string): string | null => {
    if (!isJournalDate(date)) return null
    const id = journalId(date)
    if (d.kb.get(id)) return id
    /**
     * **「库里有没有这一天」由 catalog/索引回答，不由「装载了没有」回答**：
     * 存在（哪怕软删、哪怕未装载）就绝不新建——新建会得到同 id 的第二块。
     * 未装载的块由打开路由先装载；软删且已装载 ⇒ 复活原块。
     */
    const rec = d.kb.journalRecord(date)
    if (rec) {
      if (rec.deleted && d.kb.isLoaded(rec.id)) d.run((tx) => tx.restore(rec.id))
      return rec.id
    }
    if (d.kb.trash().some((b) => b.id === id)) {
      d.run((tx) => tx.restore(id))
      return id
    }
    /**
     * 落点由 `insertJournalDay` 一处决定：追加到顶层末尾，避免库里的 ord 链
     * 与内存序分叉后让新的一天反复拿到同一个顶层段。
     */
    d.run((tx) => insertJournalDay(tx, d.kb.roots(), date))
    return id
  }

  /**
   * **装载再打开**：目标天未装载 ⇒ 先装（子树＋祖先链）再继续；
   * catalog 说这一天不存在 ⇒ 物化（同步）再继续。软删的天装载后复活。
   */
  const ensureLoaded = (date: string, then: (id: string) => void): void => {
    if (!isJournalDate(date)) return
    const id = journalId(date)
    if (d.kb.get(id)) {
      const rec = d.kb.journalRecord(date)
      if (rec?.deleted) d.run((tx) => tx.restore(rec.id))
      then(id)
      return
    }
    if (d.kb.journalRecord(date) === undefined) {
      const ensured = ensure(date)
      if (ensured) then(ensured)
      return
    }
    d.loadDocThen([id], () => {
      const rec = d.kb.journalRecord(date)
      if (rec?.deleted) d.run((tx) => tx.restore(rec.id))
      then(id)
    })
  }

  /**
   * 最近一次复盘的参数：空天格子里落笔要**按同一参数重开**（格子变成真实段、其余格子原样）。
   * 视图状态、不入库——重开一次就重建，存进库反而是「导航进复盘」的第二份答案。
   */
  let lastReview: { days: number } | null = null

  /**
   * 打开**单日**：只装这一天自己（不是日记流）。
   *
   * ⚠️ 与「回到今日」快捷不同：快捷是**流**，聚焦/翻日是**这一天**。
   *    两者都落在同一个 journal id 上，但装的根数量不同 —— 形态由调用方决定。
   */
  const openBlock = (id: string): void => {
    d.flush()
    const b = d.kb.get(id)
    d.warmThen(b ? rootsFor(b) : [], () => {
      const cur = d.kb.get(id)
      /**
       * ⚠️ 「哪一天是当前对象」由**日期**决定，不由装载顺序决定：
       *    日期块自己的 `id` 就是它的身份，`setActiveId` 必须拿它的 id
       *    （按「流的第一段」去设在库里留着更早的未打开天时会把人送到那一天）。
       * ⚠️ 空天补首子块是**装载边界**的事（经事务进库），打开这里只选择、不写库。
       */
      if (!d.setActiveId(id, { feed: false, restore: 'saved', focusRestore: true, fallbackCaret: true })) return
      d.loadPage(cur ? rootsFor(cur) : [])
      d.refreshList()
      d.refreshTitle()
      d.saveNow()
      // ⚠️ 与 `openPage` 的差异：那里不落光标（用户是从左槽点进来的，焦点归点击），
      //    这里**要落光标**——用户刚按了「翻日／回今日」，落点就该是正文首块。
      d.focusFirstBlock()
    })
  }

  /** 没写过/在回收站的天：只装一个空天壳（纯视图，不写库）；点壳才物化或恢复 */
  const openShellDay = (date: string, kind: 'day' | 'trash'): void => {
    const id = journalId(date)
    d.flush()
    if (!d.setActiveId(id, { feed: false, restore: 'none', focusRestore: false, fallbackCaret: false })) return
    d.loadPage([], [{ kind, date, beforeRootId: null }])
    d.refreshList()
    d.refreshTitle()
    d.saveNow()
  }

  /** 已有真实天/块：按落点分流（与旧 openJournal 的后半段同一条路） */
  const openReal = (id: string, place: OpenAction): void => {
    if (place === 'inspect') d.openPropertiesDrawer(id)
    else if (place === 'dock') d.openInDock(id)
    else if (place === 'tab' || place === 'tabWide') d.openInNewTab(id)
    else openBlock(id)
  }

  /**
   * 打开某一天（中心默认只读）：不存在 ⇒ 空天壳；在回收站 ⇒ 回收站壳；
   * 已存在但未装载 ⇒ 先装载。非中心落点要的是「打开对象」，仍走幂等物化/恢复。
   */
  const openDay = (date: string, place: OpenAction = 'center'): void => {
    if (!isJournalDate(date)) return
    const id = journalId(date)
    const loaded = d.kb.get(id)
    if (loaded) {
      openReal(id, place)
      return
    }
    const rec = d.kb.journalRecord(date)
    if (rec === undefined) {
      if (place === 'center') {
        openShellDay(date, 'day')
        return
      }
      ensureLoaded(date, () => openReal(id, place))
      return
    }
    if (rec.deleted !== null) {
      if (place === 'center') {
        openShellDay(date, 'trash')
        return
      }
      ensureLoaded(date, () => openReal(rec.id, place))
      return
    }
    d.loadDocThen([rec.id], () => {
      if (d.kb.get(rec.id)) openReal(rec.id, place)
      else if (place === 'center') openShellDay(date, rec.deleted !== null ? 'trash' : 'day')
    })
  }

  /**
   * 打开**日记流**（复盘＝同一条装载路径带参）：`date` 在顶、更早的「存在的天」往下。
   *
   * ⚠️ 「哪些天」由一份 QuerySpec 字面量回答（role 成员条件＋`_date` 降序），
   *    经索引路径求值（`kb.query`）——与查询块共用同一份评估，这里没有第二条来源语言；
   *    「不展示未来 ＋ 取几段」是装载窗口的事（`feedWindow`），与冷启动纯路径同一处判据。
   * ⚠️ 每个加载的天都要能直接打字：日期行只读 ⇒ 空天的首子块由装载边界补（经事务进库）。
   * ⚠️ `days`／`layout` 省略＝普通日记流（设备偏好的排列）；带参＝复盘（首版横排）。
   */
  const commitFeed = (
    anchorId: string,
    anchorDate: string,
    anchor: Block | undefined,
    dayBlocks: Block[],
    visibleBlocks: readonly Block[],
    opts?: { days?: number; layout?: SecLayout; focusDate?: string; shells?: readonly ShellCol[] },
  ): void => {
    const days = opts?.days
    // 先等首屏要露面的派生栏装齐再画：折叠摘要晚一拍长出来会把下面几天推开。
    d.warmThen(visibleBlocks, () => {
      const navigated = d.setActiveId(anchorId, {
        feed: true,
        // 普通「回今日/前一天」是返回（用最后位置）；复盘带参＝一次新的视图（从顶部）
        restore: opts ? 'none' : 'saved',
        focusRestore: true,
        fallbackCaret: true,
      })
      // 普通流已在别页签开着 ⇒ 只切过去；复盘（带 days）是明确的窗口/布局请求，
      // 即使落在既有日记流页签上也要继续装这一份复盘视图。
      if (!navigated && opts?.days === undefined) return
      // 复盘：窗口里没写过的天渲染空壳格子；普通流：引用日期落进来的引用空天段
      const shells = days !== undefined ? reviewShells(anchorDate, days, dayBlocks) : (opts?.shells ?? [])
      d.loadPage(anchor ? rootsForMany(dayBlocks) : [], shells)
      d.applyLayout(opts?.layout ?? d.feedLayoutPref())
      d.refreshList()
      d.refreshTitle()
      d.saveNow()
      if (opts?.focusDate) d.focusDay(opts.focusDate)
      else d.focusFirstBlock()
    })
  }

  const openFeed = (date: string, opts?: { days?: number; layout?: SecLayout; focusDate?: string }): void => {
    d.flush()
    ensureLoaded(date, (anchorId) => {
      const anchor = d.kb.get(anchorId)
      const currentRootIds = d.rootIds()
      const alreadyInFeed = d.isFeedView()
      const finish = (dayBlocks: Block[], visible: readonly Block[], shells: readonly ShellCol[] = []): void => {
        /**
         * 复盘的窗口是「今天往回 N 天」：比窗口更早的存在天不该混进格子（spec 没有
         * 日期范围原子——那是后置项；这里先由装载路径收窄，代价登记在案）。
         */
        let shown = dayBlocks
        if (opts?.days !== undefined) {
          const oldest = shiftISO(date, -(opts.days - 1))
          shown = dayBlocks.filter((b) => journalDate(b) >= oldest)
        }
        commitFeed(anchorId, date, anchor, shown, opts?.days !== undefined ? shown : visible, {
          ...opts,
          ...(opts?.days === undefined ? { shells } : {}),
        })
      }
      /**
       * 已经在流里就沿用当前窗口（别把滚出来的更早天缩回去）；从别的屏第一次进日记流
       * 和复盘一样按视口装：只装到盖住首屏，不预设固定天数。
       */
      if (opts?.days === undefined && alreadyInFeed) {
        const current = currentRootIds
          .map((id) => d.kb.get(id))
          .filter((b): b is Block => b !== undefined && isJournal(b))
        const currentShells = d.shellCols().filter((c): c is Extract<ShellCol, { kind: 'feed' }> => c.kind === 'feed')
        finish(current, feedVisibleBlocks(current, d.feedGeometry()), currentShells)
        return
      }
      loadFeedWindow(
        {
          entries: () => d.kb.journalFeedEntries(),
          load: (ids, then) => d.loadDocThen(ids, then),
          get: (id) => d.kb.get(id),
          geometry: d.feedGeometry,
        },
        opts?.days !== undefined ? { anchor: date, days: opts.days } : { anchor: date },
        (r) => finish(r.blocks, r.visible, r.shells),
      )
    })
  }

  /**
   * 复盘的空天格子：从最旧往今天走，「比它更早的第一个存在天」就是它该插在其前的列；
   * 全都更晚（窗口尾部缺天）⇒ `beforeRootId: null`（追加在最后）。
   */
  const reviewShells = (anchor: string, days: number, dayBlocks: readonly Block[]): ShellCol[] => {
    if (days <= 1) return []
    const shells: ShellCol[] = []
    const byDate = new Map(dayBlocks.map((b) => [journalDate(b), b.id]))
    let below: string | null = null
    for (let i = days - 1; i >= 0; i--) {
      const dt = shiftISO(anchor, -i)
      const existing = byDate.get(dt)
      if (existing) {
        below = existing
        continue
      }
      shells.unshift({ kind: 'review', date: dt, beforeRootId: below })
    }
    return shells
  }

  return {
    ensureJournal: ensure,
    journalToday: (date) => {
      const ok = typeof date === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)
      // 带 `date` ＝显式物化并只打开那一天（写路径语义）；不带＝今天在顶的日记流
      if (ok) ensureLoaded(date as string, (id) => openBlock(id))
      else openFeed(todayISO())
    },
    journalShift: (days) => {
      // 从「当前对象」的日期出发（空天壳也算这一天）；当前不是 journal 就从今天出发
      const from = d.activeJournalDate() || todayISO()
      // 单日模式：翻到相邻的一天（流里的「翻一天」是另一种动作）；没写过只显示空天壳
      openDay(shiftISO(from, days), 'center')
    },
    /**
     * 打开某一天：中心默认**只读预览**（不存在/在回收站都只装空天壳，不写库）；
     * 落点改到右槽/新 tab/属性面板时是显式打开对象，仍按幂等物化/恢复走。
     */
    openJournal: (date, place = 'center') => {
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return
      openDay(date, place)
    },
    /** 复盘＝带参的日记流：同 spec 换 `days`，首版横排（三天／周各成一屏） */
    journalReview: (days) => {
      const n = Number.isFinite(days) && days >= 1 ? Math.floor(days) : JOURNAL_REVIEW_DEFAULT_DAYS
      lastReview = { days: n }
      openFeed(todayISO(), { days: n, layout: 'row' })
    },
    /**
     * 在空天格子里落笔（唯一会物化/恢复的入口）：
     *   · review —— 物化那一天 → 按同一参数重开 → 光标进首个子块；
     *   · day/trash —— 物化或恢复这一天 → 打开单日 → 光标进首个子块。
     */
    journalShellWrite: (date, kind = 'review') => {
      if (kind === 'review') {
        ensureLoaded(date, () => {
          openFeed(todayISO(), { days: lastReview?.days ?? JOURNAL_REVIEW_DEFAULT_DAYS, layout: 'row', focusDate: date })
        })
        return
      }
      if (kind === 'feed') {
        ensureLoaded(date, () => {
          const id = journalId(date)
          const made = d.kb.get(id)
          if (!made) return
          const current = d
            .rootIds()
            .map((x) => d.kb.get(x))
            .filter((b): b is Block => b !== undefined && isJournal(b) && b.id !== id)
          const nextRoots = [...current, made].sort((a, b) => (journalDate(a) < journalDate(b) ? 1 : journalDate(a) > journalDate(b) ? -1 : 0))
          const keptShells = d
            .shellCols()
            .filter((c): c is Extract<ShellCol, { kind: 'feed' }> => c.kind === 'feed' && c.date !== date)
            .map((c) => c.date)
          const nextShells = anchorFeedShells(
            keptShells,
            nextRoots.map((b) => ({ id: b.id, date: journalDate(b) })),
          )
          d.loadPage(rootsForMany(nextRoots), nextShells)
          d.focusDay(date)
          d.refreshList()
          d.refreshTitle()
          d.saveNow()
        })
        return
      }
      ensureLoaded(date, () => {
        const id = journalId(date)
        if (d.kb.get(id)) openBlock(id)
      })
    },
  }
}
