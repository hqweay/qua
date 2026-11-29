/**
 * **中心槽的「这一屏」筛选**（顶栏那颗漏斗）：把快速筛选套到**当前打开的大纲**上。
 *
 * 它与查询块／派生栏的 chips 是**同一份判定、同一个面板**，只有三处不同：
 *   · **状态住会话内存**（按「当前对象」一格）——它是「我此刻在看什么」，不是内容，
 *     换页就换一格；不落盘、不入库、不进撤销栈（与派生栏 v1 同一条口径）。
 *   · **判定喂给编辑器的行遍历**（`BlockEditor.setRowFilter`），不是记录列表：
 *     大纲的行是嵌套的，所以「排除」**连同子树**去掉（被排除的块带着它的内容一起消失），
 *     「包含」命中的块留下、它的祖先链留作上下文（`filterVisibleRows`）。
 *   · **编辑中不筛**：主编辑区拿着焦点时先按全集画（刚建出来的块不能被自己的镜头藏掉），
 *     焦点离开后镜头才落回来（重画由编辑器在焦点变化后补）。
 *
 * 为什么按「当前对象」分格而不是全局一格：漏斗是**每一屏**一份；
 * 在中心槽里「一屏」就是当前对象。给全局一格会让「从页 A 筛完切到页 B」时
 * 页 B 莫名其妙也只剩几行，而用户从没在 B 上按过那颗按钮。
 */
import {
  displayTextOf,
  fieldTableOf,
  hasChildrenViewBody,
  hasList,
  hasQueryBody,
  isQueryBlock,
  quickFilterActive,
  quickFilterAdd,
  quickFilterAtomId,
  quickFilterCandidates,
  quickFilterDrop,
  quickFilterIncludeNode,
  quickFilterRemoveNode,
  tagIdsOf,
  todayISO,
  type Block,
  type FieldTable,
  type QuickFilterAtom,
  type QuickFilterCandidates,
  type QuickFilterRow,
  type QuickFilterState,
  type RowVerdict,
  type VisibleRow,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import { renderQuickFilter } from '../../ui/chrome/quick-filter.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'

export interface OutlineFilterDeps {
  chrome: () => Chrome
  kb: MemoryKb
  /** 二级动作菜单（已选 chip 的「移到另一列／移除」）；中心筛选是就地面板，可安全叠菜单 */
  layers: Layers
  /** 当前打开的对象（中心槽的 `activeId`） */
  activeId: () => string
  /** 主编辑器（大纲）——只有它有行筛选接缝 */
  editor: () => BlockEditor
  /** 中心此刻在放一张面（搜索／设置／派生面）？那几张面不归这个漏斗 */
  surfaceShown: () => boolean
  /** 库的内容修订号：筛选判定走查询引擎，结果要跟着内容变 */
  revision: () => number
}

export interface OutlineFilter {
  /** 装好接缝（只做一次）：行筛选的 provider ＋ 按钮点击 */
  install: () => void
  /** 重画按钮与面板（导航之后、库变化之后） */
  render: () => void
  /** 当前这一屏的 chips（诊断与断言用） */
  state: () => QuickFilterState
  /** 把这一屏的 chips 落下来（`null` ＝ 没变化）；改了才重画编辑器 */
  set: (next: QuickFilterState | null) => void
  /** 清掉这一屏的筛选 */
  clear: () => void
}

const EMPTY: QuickFilterState = { include: [], remove: [] }

export function setupOutlineFilter(deps: OutlineFilterDeps): OutlineFilter {
  const filters = new Map<string, QuickFilterState>()
  let open = false
  let installed = false

  const stateOf = (key: string): QuickFilterState => filters.get(key) ?? EMPTY
  const activeState = (): QuickFilterState => stateOf(deps.activeId())

  /**
   * 字段表按修订号缓存：判属性 chip 与收属性候选都要它，而 `fieldTableOf` 要扫两趟森林。
   * 同一批重画里逐行现建会把面板退化成 O(行 × 库)。
   */
  let fieldCache: { rev: number; table: FieldTable } | null = null
  const fieldTableNow = (): FieldTable => {
    const rev = deps.revision()
    if (!fieldCache || fieldCache.rev !== rev) fieldCache = { rev, table: fieldTableOf(deps.kb.roots()) }
    return fieldCache.table
  }

  /** 一行的判定事实：页＝祖先链、标签＝自己的归属边、引用/属性读行块自己 */
  const rowOf = (block: Block, path: readonly Block[]): QuickFilterRow => ({
    block,
    path,
    tags: tagsOf(deps.kb, block),
    fields: fieldTableNow(),
  })

  /**
   * **判定走既有查询引擎**（`kb.query`），不在这里复写一遍条件语义。
   *
   * 包含列＝一份 `where`（`all`）；排除列＝另一份 `any`（命中即去掉，连子树）。
   * 两份都按修订号缓存：`rows()` 每帧都会问一次，重算一次全库查询是浪费。
   */
  type FilterMatch = { include: ReadonlySet<string> | null; remove: ReadonlySet<string> }
  let matchCache: { state: QuickFilterState; rev: number; match: FilterMatch } | null = null
  const matchOf = (state: QuickFilterState): FilterMatch => {
    const rev = deps.revision()
    if (matchCache && matchCache.state === state && matchCache.rev === rev) return matchCache.match
    const opts = { selfId: deps.activeId(), today: todayISO() }
    const includeNode = quickFilterIncludeNode(state)
    const removeNode = quickFilterRemoveNode(state)
    const include = includeNode
      ? new Set(deps.kb.query({ where: includeNode }, opts).map((h) => h.blockId))
      : null
    const remove = new Set(
      removeNode ? deps.kb.query({ where: removeNode }, opts).map((h) => h.blockId) : [],
    )
    const match = { include, remove }
    matchCache = { state, rev, match }
    return match
  }

  /**
   * 编辑器来问「此刻有没有筛选」——没有就返回 null（行集原样，不是「筛了一遍恰好全过」）。
   *
   * 返回的闭包按（状态，修订号）复用：行投影按函数同一性判缓存，每次新建闭包会让
   * 整条筛选缓存永远命不中。
   */
  let predCache: {
    state: QuickFilterState
    rev: number
    fn: (block: Block, path: readonly Block[]) => RowVerdict
  } | null = null
  const predicate = (): ((block: Block, path: readonly Block[]) => RowVerdict) | null => {
    const state = activeState()
    if (!quickFilterActive(state)) return null
    const rev = deps.revision()
    if (predCache && predCache.state === state && predCache.rev === rev) return predCache.fn
    const match = matchOf(state)
    const fn = (block: Block, path: readonly Block[]): RowVerdict => {
      if (match.remove.has(block.id) || path.some((p) => match.remove.has(p.id))) return 'drop'
      if (!match.include) return 'keep'
      return match.include.has(block.id) ? 'keep' : 'neutral'
    }
    predCache = { state, rev, fn }
    return fn
  }

  /**
   * 这一屏能不能筛。
   *
   * 它不是「编辑器看得见」的同义词：**查询块／视图容器的身体自己有漏斗**
   * （那一张视图的切片才是它的镜头），中心这里再给一颗只会筛掉那一行本身。
   */
  const canFilter = (): boolean => {
    if (deps.surfaceShown()) return false
    const b = deps.kb.get(deps.activeId())
    if (!b) return false
    return !isQueryBlock(b) && !hasQueryBody(b) && !hasChildrenViewBody(b)
  }

  /** 候选：这一屏**未筛**的行（`rowsAll`），路径按 depth 现拼 */
  const candidateRows = (): QuickFilterRow[] => {
    const rows: VisibleRow[] = deps.editor().rowsAll()
    const out: QuickFilterRow[] = []
    const stack: Block[] = []
    for (const r of rows) {
      stack.length = r.depth
      out.push(rowOf(r.block, [...stack]))
      stack[r.depth] = r.block
    }
    return out
  }

  /** id → 显示名：页/标签/引用目标/属性定义同一条读法；解析不到返回空串（不出候选） */
  const labelOfId = (id: string): string => {
    const b = deps.kb.get(id)
    return b ? displayTextOf(b) || b.id.slice(-4) : ''
  }

  const candidates = (): QuickFilterCandidates =>
    quickFilterCandidates(candidateRows(), {
      labelOfId,
      isTagTarget: (id) => {
        const b = deps.kb.get(id)
        return b !== undefined && hasList(b, 'tag')
      },
      fields: { table: fieldTableNow(), labelOf: labelOfId },
    })

  const labelOf = (atom: QuickFilterAtom): string => {
    const id = quickFilterAtomId(atom)
    const b = deps.kb.get(id)
    return b ? displayTextOf(b) || id.slice(-4) : id.slice(-4)
  }

  const paintButton = (): void => {
    const btn = deps.chrome().centerFilterEl
    renderIcon(btn, 'lucide:filter', 'filter')
    const state = activeState()
    const active = quickFilterActive(state)
    if (active) btn.dataset.active = '1'
    else delete btn.dataset.active
    const count = state.include.length + state.remove.length
    btn.dataset.tip = active ? t('ui.filter.buttonActive', { count }) : t('ui.filter.buttonHint')
    btn.setAttribute('aria-label', t('ui.filter.button'))
  }

  const paintPanel = (): void => {
    renderQuickFilter(deps.chrome().centerFilterPanelEl, {
      records: candidateRows,
      candidates,
      state: activeState,
      labelOf,
      onAdd: (atom, to) => api.set(quickFilterAdd(activeState(), atom, to)),
      onDrop: (atom) => api.set(quickFilterDrop(activeState(), atom)),
      onClear: () => api.clear(),
      /**
       * 已选 chip 的 `⋯`：只收「这一颗」从属的两条动作。主手势（点 chip 摘除）
       * 仍留在 chip 上；候选列表仍是常驻的——连续点候选是这面板的主用法，
       * 不能为了收进菜单把「连点几颗」变成每颗都要重开一次菜单。
       */
      onChipMenu: (atom, side, anchor) => {
        const other: 'include' | 'remove' = side === 'include' ? 'remove' : 'include'
        deps.layers.openMenu({
          rows: [
            {
              id: 'move',
              label: t(side === 'include' ? 'ui.filter.moveToRemove' : 'ui.filter.moveToInclude'),
              icon: side === 'include' ? 'lucide:minus' : 'lucide:plus',
            },
            { id: 'remove', label: t('ui.filter.removeChip'), icon: 'lucide:x' },
          ],
          anchor: anchor.getBoundingClientRect(),
          title: t('ui.filter.chipMenu'),
          searchable: false,
          onPick: (row) => {
            if (row.id === 'move') api.set(quickFilterAdd(activeState(), atom, other))
            else if (row.id === 'remove') api.set(quickFilterDrop(activeState(), atom))
          },
        })
      },
      search: true,
      emptyText: 'ui.filter.emptyCenter',
    })
  }

  const api: OutlineFilter = {
    install: () => {
      if (installed) return
      installed = true
      // 接缝只装一次：provider 现读「当前对象」那一格，换页自动换（不需要重装）
      deps.editor().setRowFilter(predicate, false)
      deps.chrome().centerFilterEl.addEventListener('click', () => {
        if (!canFilter()) return
        open = !open
        if (open) paintPanel()
        deps.chrome().centerFilterPanelEl.hidden = !open
        paintButton()
      })
      // 首屏装载可能早于本节装配（编辑器还没造好）⇒ 装完自己补画一次
      api.render()
    },

    render: () => {
      const chrome = deps.chrome()
      const ok = canFilter()
      chrome.centerFilterEl.hidden = !ok
      if (!ok) open = false
      chrome.centerFilterPanelEl.hidden = !ok || !open
      if (ok) {
        paintButton()
        if (open) paintPanel()
      }
    },

    state: activeState,

    set: (next) => {
      if (!next) return
      const key = deps.activeId()
      if (quickFilterActive(next)) filters.set(key, next)
      else filters.delete(key)
      deps.editor().renderAll()
      paintButton()
      if (open) paintPanel()
    },

    clear: () => {
      const key = deps.activeId()
      if (!filters.delete(key)) return
      deps.editor().renderAll()
      paintButton()
      if (open) paintPanel()
    },
  }
  return api
}

/**
 * 一行的标签（归属边）。
 *
 * 走 `_tags` 里的 id 现读块，**不用 `kb.tagsOf`**：后者每次调用扫一遍标签表
 * （实测 2.5ms/次），而这里每次重画要对整屏每行问一次。
 */
function tagsOf(kb: MemoryKb, block: Block): Block[] {
  const out: Block[] = []
  for (const id of tagIdsOf(block)) {
    const t = kb.get(id)
    if (t) out.push(t)
  }
  return out
}
