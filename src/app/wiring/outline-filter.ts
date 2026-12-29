/**
 * **中心槽的「这一屏」筛选**（顶栏那颗漏斗）：把快速筛选套到**当前打开的大纲**上。
 * 面板是锚定弹层（`Layers`），不占正文几何；按钮常驻，有筛选时染 accent＋小点。
 *
 * 它与查询块／派生栏的 chips 是**同一份判定、同一个面板**，只有三处不同：
 *   · **状态是一棵条件树**（按「当前对象」一格）——它是「我此刻在看什么」，不是内容，
 *     换页就换一格；不落盘、不入库、不进撤销栈（与派生栏 v1 同一条口径）。
 *     chips 只是这棵树可投影时的紧凑画法；投影不出时摘要 ＋「编辑条件」，全集仍是条件树。
 *   · **判定喂给编辑器的行遍历**（`BlockEditor.setRowFilter`），不是记录列表：
 *     大纲的行是嵌套的，所以「排除」**连同子树**去掉（被排除的块带着它的内容一起消失），
 *     「包含」命中的块留下、它的祖先链留作上下文（`filterVisibleRows`）。
 *   · **编辑现场不被自己的镜头藏掉**：聚焦时只把光标链与当前编辑会话动过的块
 *     当命中（`pinned`），不是整页展开；失焦后临时豁免全部收回，镜头落回全部条件。
 *
 * 为什么按「当前对象」分格而不是全局一格：漏斗是**每一屏**一份；
 * 在中心槽里「一屏」就是当前对象。给全局一格会让「从页 A 筛完切到页 B」时
 * 页 B 莫名其妙也只剩几行，而用户从没在 B 上按过那颗按钮。
 */
import {
  canonicalNode,
  chipsOfFilter,
  displayTextOf,
  EMPTY_QUICK_FILTER,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  filterSetMode,
  hasChildrenViewBody,
  aliasesOf,
  hasQueryBody,
  isQueryBlock,
  COLOR_PROP,
  passThroughRefTarget,
  prop,
  quickFilterAtomId,
  quickFilterAtomText,
  quickFilterAtomIsUnder,
  queryFieldsOf,
  viewQuickFilterCandidates,
  quickFilterNodeLeafCount,
  quickFilterParts,
  quickFilterRemoveNode,
  tagIdsOf,
  todayISO,
  type Block,
  type FieldTable,
  type FilterPreset,
  type QueryNode,
  type QuickFilterAtom,
  type QuickFilterCandidates,
  type QuickFilterRow,
  type RowVerdict,
  type VisibleRow,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { RowFilter } from '../../view/editor/row-projection.ts'
import type { Chrome } from '../../ui/chrome/chrome.ts'
import { renderQuickFilter } from '../../ui/chrome/quick-filter.ts'
import { renderNamePrompt } from '../../ui/overlay/panels.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'

export interface OutlineFilterDeps {
  chrome: () => Chrome
  kb: MemoryKb
  /** 二级动作菜单（已选 chip 的「移到另一列／移除」）；中心筛选是就地面板，可安全叠菜单 */
  layers: Layers
  /** 漏斗此刻管的对象：聚焦那一屏打开的块 */
  activeId: () => string
  /** 聚焦那一屏的编辑器 */
  editor: () => BlockEditor
  /** 主屏的编辑器与它打开的对象：行筛选接缝按屏各装一份，不跟聚焦走 */
  main: { editor: () => BlockEditor; activeId: () => string }
  /** 把露着这个对象的每一屏重画一遍 */
  repaint: (key: string) => void
  /** 中心此刻在放一张面（搜索／设置／派生面）？那几张面不归这个漏斗 */
  nonEditorShown: () => boolean
  /** 库的内容修订号：筛选判定走查询引擎，结果要跟着内容变 */
  revision: () => number
  /**
   * **工作集装载了多少块**（整库模式恒为全书块数）。
   *
   * 为什么筛选缓存要盯它：查询只看得见**已装载**的块。日记流往下滚会把更早的天装进来，
   * 那一步**不推 `revision`**（装载不是内容编辑）——只用 revision 当键，`include`
   * 集就会停在装载前那一刻：更早的天里明明满足条件的行，会被判成「不命中」而藏掉。
   */
  loadEpoch: () => number
  /**
   * 打开完整条件树（任意嵌套／算子／属性）。中心页筛选与查询块共用同一台编辑器，
   * 这里只给「挂在哪、改哪份条件、应用时交回什么」。
   */
  openConditionEditor: (
    anchor: HTMLElement,
    current: QueryNode | null,
    apply: (next: QueryNode | null) => void,
    onClose: () => void,
  ) => void
  /** 已保存筛选预设（库态） */
  savedFilters: () => readonly FilterPreset[]
  /** 保存当前条件；名字由调用方弹层收，落盘由装配层做 */
  saveFilter: (name: string, where: QueryNode) => void
  /** 删除一颗预设 */
  deleteFilter: (id: string) => void
  /**
   * **筛选条件变了之后**（应用/清除/换页）。
   *
   * 为什么筛选要有这个回调：筛完可能只剩几行，内容比视口还短 ⇒ 滚动条消失
   * ⇒ 日记流的下滚加载再也触发不了，更早那些**满足条件的天**永远加载不出来。
   * 这里只报「变了」，补什么由装配层决定（与「补满视口」的实现解耦）。
   */
  filterChanged?: () => void
}

export interface OutlineFilter {
  /** 某个对象的行筛选（分屏副面板给自己的编辑器装） */
  rowFilterOf: (key: string) => RowFilter | null
  /** 装好接缝（只做一次）：行筛选的 provider ＋ 按钮点击 */
  install: () => void
  /** 重画按钮与面板（导航之后、库变化之后） */
  render: () => void
  /** 当前这一屏的条件树（诊断与断言用） */
  state: () => QueryNode | null
  /** 落一份新条件树；`undefined` ＝ 没变化，`null` ＝ 清空 */
  set: (next: QueryNode | null | undefined) => void
  /** 清掉这一屏的筛选 */
  clear: () => void
}

export function setupOutlineFilter(deps: OutlineFilterDeps): OutlineFilter {
  const filters = new Map<string, QueryNode>()
  let open = false
  let panelHost: HTMLElement | null = null
  let reopenFilter = false
  let installed = false

  const stateOf = (key: string): QueryNode | null => filters.get(key) ?? null
  const activeNode = (): QueryNode | null => stateOf(deps.activeId())

  /**
   * 字段表走读门面的缓存表（含汇总求值器）：裸 `fieldTableOf` 没有求值器，
   * 汇总字段在候选里会恒读成不可用、静默消失。门面按派生印章缓存，逐行问也只付印章比较。
   */
  const fieldTableNow = (): FieldTable => deps.kb.fieldTableOf()

  /** 一行的判定事实：页＝祖先链、标签＝自己的归属边、引用/属性读行块自己 */
  const rowOf = (block: Block, path: readonly Block[]): QuickFilterRow => ({
    block,
    path,
    tags: tagsOf(deps.kb, block),
  })

  /**
   * **判定走既有查询引擎**（`kb.query`），不在这里复写一遍条件语义。
   *
   * 任意条件树先拆成两份：根层其余条件（包含/收窄）＋ 根层「非原子」chip（排除）。
   * 排除仍按块级大纲的语义「自己或任一祖先命中 ⇒ 连子树藏掉」；嵌套在组里的 `not`
   * 留在条件里，只按求值器命中，不升级成子树排除。
   */
  const predCache = new Map<string, {
    node: QueryNode
    rev: number
    loaded: number
    spec: RowFilter
  }>()
  const rowFilterOf = (key: string): RowFilter | null => {
    const node = stateOf(key)
    if (!filterNodeActive(node)) return null
    const rev = deps.revision()
    const loaded = deps.loadEpoch()
    const had = predCache.get(key)
    if (had && had.node === node && had.rev === rev && had.loaded === loaded) return had.spec
    const opts = { selfId: key, today: todayISO() }
    const parts = quickFilterParts(node)
    const include = parts.include
      ? new Set(deps.kb.query({ where: parts.include }, opts).map((h) => h.blockId))
      : null
    const removeNode = quickFilterRemoveNode({ remove: parts.remove })
    const remove = new Set(removeNode ? deps.kb.query({ where: removeNode }, opts).map((h) => h.blockId) : [])
    const verdict = (block: Block, path: readonly Block[]): RowVerdict => {
      if (remove.has(block.id) || path.some((p) => remove.has(p.id))) return 'drop'
      if (!include) return 'keep'
      return include.has(block.id) ? 'keep' : 'neutral'
    }
    /**
     * 命中的**传递型引用**是上下文根：它的子树随它一起可见（和 References 栏/查询结果
     * 的展示规则同源，判据复用 `passThroughRefTarget`）。关联型引用不展开。
     */
    const expandRoots = include
      ? (block: Block): boolean => include.has(block.id) && passThroughRefTarget(block) !== null
      : undefined
    const spec: RowFilter = { verdict, ...(expandRoots ? { expandRoots } : {}) }
    predCache.set(key, { node, rev, loaded, spec })
    return spec
  }

  /**
   * 这一屏能不能筛。
   *
   * 它不是「编辑器看得见」的同义词：**查询块／视图容器的身体自己有漏斗**
   * （那一张视图的切片才是它的镜头），中心这里再给一颗只会筛掉那一行本身。
   */
  const canFilter = (): boolean => {
    if (deps.nonEditorShown()) return false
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
    viewQuickFilterCandidates(candidateRows(), {
      table: fieldTableNow(),
      fields: queryFieldsOf(deps.kb.roots()),
      labelOfId,
      namesOfId: (id) => {
        const b = deps.kb.get(id)
        return b ? aliasesOf(b) : []
      },
    })

  const labelOf = (atom: QuickFilterAtom): string => {
    const typed = quickFilterAtomText(atom)
    if (typed !== null) return t('ui.filter.textWord', { q: typed })
    if ('role' in atom) return t('ui.query.role.journal')
    const id = quickFilterAtomId(atom)
    const b = deps.kb.get(id)
    const label = b ? displayTextOf(b) || id.slice(-4) : id.slice(-4)
    return quickFilterAtomIsUnder(atom) ? `${label} ${t('ui.filter.underSuffix')}` : label
  }

  /** 当前条件与哪一颗预设逐字节相同（canonical 后比；只是显示态，不落盘） */
  const activePresetId = (): string | null => {
    const node = activeNode()
    if (!filterNodeActive(node)) return null
    const key = JSON.stringify(canonicalNode(node))
    for (const preset of deps.savedFilters()) {
      if (JSON.stringify(canonicalNode(preset.where)) === key) return preset.id
    }
    return null
  }

  /**
   * 「保存当前筛选…」：名字由既有名字浮层收，保存后回到筛选弹层。
   * 名称/删除都是库设置（不进撤销栈）；保存的是条件树本身。
   */
  function promptSaveFilter(): void {
    const node = activeNode()
    if (!filterNodeActive(node)) return
    deps.layers.openPopover(
      (box) =>
        renderNamePrompt(box, {
          title: t('ui.filter.saveTitle'),
          value: '',
          placeholder: t('ui.filter.savePlaceholder'),
          submitText: t('ui.filter.saveSubmit'),
          cancelText: t('ui.confirm.cancel'),
          onSubmit: (name) => {
            deps.saveFilter(name, node)
            deps.layers.closePopover()
          },
          onCancel: () => deps.layers.closePopover(),
        }),
      () => deps.chrome().centerFilterEl.getBoundingClientRect(),
      () => {
        // 名字浮层关掉后回到筛选弹层；放一拍避开 Layers 的焦点归还
        window.setTimeout(() => {
          if (panelHost === null && canFilter()) openPanel(true)
        }, 0)
      },
    )
  }

  /** 条件条数：能拆成 chips 就数 chips，拆不动就数条件树的叶子 */
  const filterCount = (node: QueryNode): number => {
    const chips = chipsOfFilter(node)
    if (chips) return chips.include.length + chips.remove.length
    return quickFilterNodeLeafCount(node) ?? 1
  }

  const paintButton = (): void => {
    const btn = deps.chrome().centerFilterEl
    renderIcon(btn, 'lucide:filter', 'filter')
    const node = activeNode()
    const active = filterNodeActive(node)
    if (active) btn.dataset.active = '1'
    else delete btn.dataset.active
    btn.setAttribute('aria-pressed', active ? 'true' : 'false')
    btn.setAttribute('aria-expanded', open ? 'true' : 'false')
    const count = active ? filterCount(node!) : 0
    btn.dataset.tip = active ? t('ui.filter.buttonActive', { count }) : t('ui.filter.buttonHint')
    btn.setAttribute('aria-label', t('ui.filter.button'))
  }

  const paintPanel = (): void => {
    const host = panelHost
    if (!host) return
    const node = activeNode()
    const chips = chipsOfFilter(node)
    const complex = node !== null && chips === null
    const leaves = complex ? quickFilterNodeLeafCount(node) : null
    renderQuickFilter(host, {
      records: candidateRows,
      candidates,
      state: () => chips ?? EMPTY_QUICK_FILTER,
      active: filterNodeActive(node),
      resultCount: () => ({
        shown: deps.editor().rows().length,
        total: deps.editor().filterBaselineCount(),
      }),
      saved: deps.savedFilters(),
      activePresetId: activePresetId(),
      ...(filterNodeActive(node) ? { onSavePreset: promptSaveFilter } : {}),
      onApplyPreset: (preset) => api.set(preset.where),
      onDeletePreset: (preset) => {
        deps.deleteFilter(preset.id)
        paintPanel()
      },
      ...(complex
        ? {
            complexSummary:
              leaves === null ? t('ui.filter.complex') : t('ui.filter.conditionCount', { count: leaves }),
          }
        : {}),
      labelOf,
      colorOf: (atom) => {
        const b = deps.kb.get(quickFilterAtomId(atom))
        return b ? prop<string>(b, COLOR_PROP) : undefined
      },
      onAdd: (atom, to) => {
        const edit = filterAddAtom(activeNode(), atom, to)
        if (edit.changed) api.set(edit.node)
      },
      onDrop: (atom) => {
        const edit = filterDropAtom(activeNode(), atom)
        if (edit.changed) api.set(edit.node)
      },
      onModeChange: (mode) => {
        const edit = filterSetMode(activeNode(), mode)
        if (edit.changed) api.set(edit.node)
      },
      onClear: () => api.clear(),
      onEdit: (anchor) => {
        reopenFilter = false
        deps.openConditionEditor(
          anchor,
          activeNode(),
          (next) => {
            reopenFilter = true
            api.set(next)
          },
          () => {
            const reopen = reopenFilter
            reopenFilter = false
            if (!reopen) return
            // 条件树应用后回到筛选弹层；放一拍，避开 Layers 的焦点归还
            window.setTimeout(() => {
              if (panelHost === null && canFilter()) openPanel(true)
            }, 0)
          },
        )
      },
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
          anchor: () => (anchor.isConnected ? anchor.getBoundingClientRect() : null),
          trigger: anchor,
          title: t('ui.filter.chipMenu'),
          width: 'compact',
          searchable: false,
          onPick: (row) => {
            if (row.id === 'move') {
              const edit = filterAddAtom(activeNode(), atom, other)
              if (edit.changed) api.set(edit.node)
            } else if (row.id === 'remove') {
              const edit = filterDropAtom(activeNode(), atom)
              if (edit.changed) api.set(edit.node)
            }
          },
        })
      },
      search: true,
      emptyText: 'ui.filter.emptyCenter',
    })
  }

  function openPanel(focusSearch = false): void {
    if (!canFilter()) return
    deps.layers.openPopover(
      (host) => {
        panelHost = host
        host.classList.add('lenspop', 'filterpop')
        paintPanel()
      },
      // 实时锚点：窗口拖动/滚动之后弹层仍贴着漏斗
      () => deps.chrome().centerFilterEl.getBoundingClientRect(),
      () => {
        open = false
        panelHost = null
        paintButton()
      },
      { el: deps.chrome().centerFilterEl },
      'below',
      // chip 的 `⋯` 菜单住在弹层上；普通浮层会被菜单一开就拆掉
      { hostsMenus: true },
    )
    open = true
    paintButton()
    if (focusSearch) {
      // 放一拍：`Layers` 在 render 之后才 captureFocus，抢在它之前聚焦会把焦点归还目标记错
      window.setTimeout(() => {
        panelHost?.querySelector<HTMLInputElement>('.quick-filter-search')?.focus()
      }, 0)
    }
  }

  function closePanel(): void {
    if (!open) return
    deps.layers.closePopover()
  }

  const api: OutlineFilter = {
    rowFilterOf,
    install: () => {
      if (installed) return
      installed = true
      // 接缝只装一次：provider 现读「当前对象」那一格，换页自动换（不需要重装）
      deps.main.editor().setRowFilter(() => rowFilterOf(deps.main.activeId()), false)
      deps.chrome().centerFilterEl.addEventListener('click', () => {
        if (!canFilter()) return
        if (open) closePanel()
        else openPanel(true)
      })
      // 首屏装载可能早于本节装配（编辑器还没造好）⇒ 装完自己补画一次
      api.render()
    },

    render: () => {
      const chrome = deps.chrome()
      const ok = canFilter()
      chrome.centerFilterEl.hidden = !ok
      if (!ok) closePanel()
      paintButton()
      if (ok && open) paintPanel()
    },

    state: activeNode,

    set: (next) => {
      if (next === undefined) return
      const key = deps.activeId()
      if (filterNodeActive(next)) filters.set(key, next)
      else filters.delete(key)
      deps.repaint(key)
      paintButton()
      if (open) paintPanel()
      deps.filterChanged?.()
    },

    clear: () => {
      const key = deps.activeId()
      if (!filters.delete(key)) return
      deps.repaint(key)
      paintButton()
      if (open) paintPanel()
      deps.filterChanged?.()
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
