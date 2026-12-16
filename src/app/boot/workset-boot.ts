/**
 * **首帧的工作集装载**：`catalog()` ＋ `doc(今日窗口 | active)` → 行缓存 → 唯一一份
 * `BlockStore`。读面只有具名的几条——「启动读了多少」由会话的 `reads` 逐面记账，
 * 没有「整库」一格可读。
 *
 * ## 落点怎么定（与冷启动旧行为同一条规则）
 *
 *   · `activeId` 是**页** ⇒ 装那一页（读回来的子树为空 ＝ 那块不存在/被清 ⇒ 回落今日窗口）；
 *   · `activeId` 是**日记天**（或没有 active）⇒ 装**今日在顶的日记流窗口**
 *     （日期降序、剔未来，按视口高度一天天装到盖住首屏——不再预设固定天数）；
 *   · 「今天存不存在、是不是软删」由 catalog 回答，物化（新建/复活/补首子块）是
 *     装配层的事，这里只装载、不写。
 *
 * ## 祖先链
 *
 * `doc` 的祖先块行并进同一个 `RawLibraryRows` 交给行缓存：嵌套页的面包屑需要
 * 祖先的 `_aliases`，而祖先不是第二条子树（他们的兄弟子树不装）。
 */
import { journalDate, journalFeedEntriesOf, journalId, todayISO, type Block, type FoldState, type ShellCol } from '../../core/index.ts'
import type { LibraryCatalog, LibraryDocRows } from '../../core/storage/library-reads.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import type { Workset } from '../../core/storage/workset.ts'
import { anchorFeedShells, feedEstimateHeightWithShells, feedTargetHeight } from '../feed-window.ts'
import { pendingOf, readFirstWindows, withAncestors } from './doc-windows.ts'

type FeedReadFailure = { status: 'no-library' } | { status: 'error'; error: string }
interface FeedReadOk {
  status: 'ok'
  roots: Block[]
  doc: LibraryDocRows
  pending: { id: string; after: string }[]
}
interface FeedWindowReadOk extends FeedReadOk {
  shells: ShellCol[]
}

export interface WorksetBootDeps {
  client: LibraryClient
  workset: Workset
  /** 启动时手头的视口尺寸（量不到时用默认值；只影响首窗装几天） */
  viewport?: { height: number; width: number }
  folded?: FoldState
  bodyFolded?: FoldState
  today?: string
}

export type WorksetBootResult =
  | {
      status: 'ok'
      catalog: LibraryCatalog
      /** 编辑器要装的根（feed 天按日期降序；页是 active 自己） */
      roots: Block[]
      rootIds: readonly string[]
      /** 日记流里的引用空天段（首窗内，与 roots 按日期交错） */
      shells: readonly ShellCol[]
      mode: 'feed' | 'page'
      /** 「今天」在不在库里、是不是软删（物化判据；写不在这里做） */
      today: { exists: boolean; deleted: boolean }
      /**
       * **首窗之后还没读完的 Doc**（`{ root, 游标 }`）：巨大页启动时先给首屏，
       * 余下的由装配层在首帧后接着装（`finishDocWindows`）。小 Doc 这里是空数组。
       */
      pending: { id: string; after: string }[]
      counts: {
        docReads: number
        docBlocks: number
        docRows: number
        catalogRows: number
        identityRows: number
        loadedBlocks: number
      }
    }
  | { status: 'no-library' }
  | { status: 'error'; error: string }

export async function loadWorksetBoot(deps: WorksetBootDeps): Promise<WorksetBootResult> {
  const c = await deps.client.catalog()
  if (c.status !== 'ok') {
    return c.status === 'no-library' ? { status: 'no-library' } : { status: 'error', error: `catalog: ${describe(c)}` }
  }
  const catalog = c.value
  const today = deps.today ?? todayISO()
  const todayId = journalId(today)
  const todayJournal = catalog.journals.find((j) => j.id === todayId)
  /**
   * 日记流候选：同一份 `journalFeedEntriesOf` 口径（写过的天 ∪ 被引用但还没块的天），
   * 剔掉未来天（未来的引用日期不得落进今天的流）；软删天不进流。
   * 窗口宽度由视口高度决定（见 `loadFeedDays`），这里不截固定天数。
   */
  const feedCandidates = journalFeedEntriesOf(catalog.journals, catalog.dateRefs ?? [])
    .filter((e) => e.date <= today)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  const geom = {
    height: deps.viewport?.height ?? 0,
    width: deps.viewport?.width ?? 0,
    folded: deps.folded,
    bodyFolded: deps.bodyFolded,
  }

  const activeId = catalog.meta.activeId
  const activeIsJournal = catalog.journals.some((j) => j.id === activeId)
  /** 页落点先按 active 装；装完没有可见根（那块不在了/被软删）⇒ 回落今日窗口 */
  let listRootIds: readonly string[] = activeId !== '' && !activeIsJournal ? [activeId] : []
  let mode: 'feed' | 'page' = activeId !== '' && !activeIsJournal ? 'page' : 'feed'
  let docReads = 0

  /**
   * 装一次 doc；失败按分型返回，不把失败当「空 Doc」。
   *
   * **先走窗口读**（与导航同一个装载器）：首窗落地即可渲染，余下的游标交回装配层，
   * 首帧后再续装——active 恰好是一篇巨大页时启动不再停一秒。小 Doc（一窗读完）
   * 与整棵读逐字相同；窗口读不可用／没有派生路径 ⇒ 整批退回 `doc`。
   */
  const loadOnce = async (ids: readonly string[]): Promise<FeedReadOk | FeedReadFailure> => {
    const windows = await readFirstWindows(deps.client, ids)
    if (windows) {
      docReads += ids.length
      const roots: Block[] = []
      const merged: LibraryDocRows = {
        rows: { blocks: [], props: [], aliases: [], lists: [], meta: {} },
        ancestors: [],
        rootIds: [...ids],
      }
      for (const w of windows) {
        roots.push(...deps.workset.loadDoc(withAncestors(w), w.rootIds))
        // 一窗到底 ⇒ 这棵子树的 children 在身上；还有下一窗 ⇒ 形状不全，先标未知，
        // 由装配层的 `finishDocWindows` 读到最后一窗后转成已知
        // 根自己也算「这一窗读过的块」：窗口可能只装根（叶子/空窗），漏了它会让 needsDoc 恒真
        if (w.next === null) deps.workset.markChildrenKnown([...w.rootIds, ...rowsIds(w.rows)])
        else deps.workset.markChildrenUnknown(w.rootIds)
        merged.rows.blocks.push(...w.rows.blocks)
        merged.rows.props.push(...w.rows.props)
        merged.rows.aliases.push(...w.rows.aliases)
        merged.rows.lists.push(...w.rows.lists)
        merged.ancestors.push(...w.ancestors)
      }
      return { status: 'ok', roots, doc: merged, pending: pendingOf(windows) }
    }
    const r = await deps.client.doc([...ids])
    docReads++
    if (r.status !== 'ok') {
      return r.status === 'no-library' ? { status: 'no-library' } : { status: 'error', error: `doc: ${describe(r)}` }
    }
    deps.workset.markChildrenKnown([...r.value.rootIds, ...rowsIds(r.value.rows)])
    return {
      status: 'ok',
      roots: deps.workset.loadDoc(withAncestors(r.value), r.value.rootIds),
      doc: r.value,
      pending: [],
    }
  }

  const mergeDocs = (a: LibraryDocRows, b: LibraryDocRows): LibraryDocRows => ({
    rows: {
      blocks: [...a.rows.blocks, ...b.rows.blocks],
      props: [...a.rows.props, ...b.rows.props],
      aliases: [...a.rows.aliases, ...b.rows.aliases],
      lists: [...a.rows.lists, ...b.rows.lists],
      meta: a.rows.meta,
    },
    ancestors: [...a.ancestors, ...b.ancestors],
    rootIds: [...a.rootIds, ...b.rootIds],
  })
  const emptyDoc = (): LibraryDocRows => ({
    rows: { blocks: [], props: [], aliases: [], lists: [], meta: {} },
    ancestors: [],
    rootIds: [],
  })

  /** 一天天装，直到估算高度盖住视口（一天很重时只装一天） */
  const loadFeedDays = async (): Promise<FeedWindowReadOk | FeedReadFailure> => {
    const roots: Block[] = []
    const pending: { id: string; after: string }[] = []
    const shellDates: string[] = []
    let doc = emptyDoc()
    const target = feedTargetHeight(geom.height)
    for (const entry of feedCandidates) {
      if (entry.pending) {
        shellDates.push(entry.date)
      } else {
        const part = await loadOnce([journalId(entry.date)])
        if (part.status !== 'ok') return part
        roots.push(...part.roots)
        pending.push(...part.pending)
        doc = mergeDocs(doc, part.doc)
      }
      if (feedEstimateHeightWithShells(roots, shellDates.length, geom) >= target) break
    }
    const shells = anchorFeedShells(
      shellDates,
      roots.map((b) => ({ id: b.id, date: journalDate(b) })),
    )
    return { status: 'ok', roots, doc, pending, shells }
  }

  let first: FeedReadOk | FeedReadFailure
  let feedShells: ShellCol[] = []
  if (mode === 'page') {
    first = await loadOnce(listRootIds)
  } else {
    const feed = await loadFeedDays()
    if (feed.status === 'ok') feedShells = feed.shells
    first = feed
  }
  if (first.status !== 'ok') return first
  // 全局身份块（页/标签/定义/自动化/回收站根）：catalog 的块对象面——
  // kb.pages()/tags()/propDefs()/automations()/trash() 这些同步全局读靠它在工作集模式下保持正确
  const idn = await deps.client.identity()
  if (idn.status !== 'ok') {
    return idn.status === 'no-library' ? { status: 'no-library' } : { status: 'error', error: `identity: ${describe(idn)}` }
  }
  // 全局身份块都是顶层（身份不占位置）⇒ 祖先链天然完整，可参与派生行计算
  deps.workset.loadBlocks(idn.value, true)
  /**
   * 身份读只给块自己的行 ⇒ 这些块的 children 还没读（打开它们时按这一格补子树）。
   * 但**当前对象也可能是一页**（active 是页时 `loadOnce` 已把它的子树读全了）——
   * 那一批不能再涂回「未知」，否则每次启动第一次打开当前页都要白补读一次。
   */
  const docLoaded = first.pending.length === 0 ? new Set(rowsIds(first.doc.rows)) : new Set<string>()
  deps.workset.markChildrenUnknown(rowsIds(idn.value).filter((id) => !docLoaded.has(id)))

  let doc = first.doc
  let roots = first.roots
  let pending = first.pending
  if (mode === 'page' && roots.length === 0) {
    const fallback = await loadFeedDays()
    if (fallback.status !== 'ok') return fallback
    doc = fallback.doc
    roots = fallback.roots
    pending = fallback.pending
    feedShells = fallback.shells
    listRootIds = fallback.doc.rootIds
    mode = 'feed'
  }

  return {
    status: 'ok',
    catalog,
    roots,
    rootIds: doc.rootIds,
    shells: mode === 'feed' ? feedShells : [],
    mode,
    today: { exists: todayJournal !== undefined, deleted: todayJournal?.deleted != null },
    pending,
    counts: {
      docReads,
      // 首窗装进来的块数（巨大页的余下部分在 `pending` 里，首帧后才装）
      docBlocks: doc.rows.blocks.length,
      docRows: doc.rows.blocks.length + doc.rows.props.length + doc.rows.aliases.length + doc.rows.lists.length,
      catalogRows:
        catalog.journals.length +
        catalog.tags.length +
        catalog.propDefs.length +
        catalog.trash.length,
      identityRows:
        idn.value.blocks.length + idn.value.props.length + idn.value.aliases.length + idn.value.lists.length,
      loadedBlocks: deps.workset.size,
    },
  }
}

/** 一批装载行里的块 id（标记「children 已读全」的单位） */
function rowsIds(rows: { blocks: readonly Record<string, unknown>[] }): string[] {
  const out: string[] = []
  for (const r of rows.blocks) if (typeof r.id === 'string') out.push(r.id)
  return out
}

function describe(r: { status: string; error?: string }): string {
  return r.status === 'error' ? String(r.error ?? 'unknown') : r.status
}
