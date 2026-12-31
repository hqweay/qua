/**
 * 视图命令的 handler：只做参数归一，然后交给 `App` 门面。
 *
 * ⚠️ 不许在这里碰 DOM（`arch-check [18]`）：切视图之后的重装、菜单的弹出都由门面落地。
 * ⚠️ 参数收成**拥有者**（`owner`），不是块 id：视图配置可以住在块上，也可以住在
 *    local tab 上 —— 「住哪」由拥有者回答，handler 不猜。
 */
import type { Handler } from '../../core/infra/ports.ts'
import { canonicalQuerySource } from '../../core/query/query-view.ts'
import { isQueryNode, type QueryNode, type QuerySpec } from '../../core/query/query.ts'
import type { SqlQuerySpec } from '../../core/query/sql.ts'
import type { ChartConfig } from '../../core/views/view.ts'
import { openAskRow } from '../../view/editor/code-projections/ask-row.ts'
import { curBlock, ownerOrCur, S } from './shared.ts'

export const VIEW_CONFIG_HANDLERS: Record<string, Handler> = {
  'core.view/add': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    const preset = a.preset === 'gallery' ? 'gallery' : undefined
    return app.addView(owner, S(a.kind, 'table'), preset) !== ''
  },
  'core.view/set-active': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    return app.setActiveView(owner, S(a.viewId))
  },
  'core.view/remove': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    if (!owner || !viewId) return false
    return app.removeView(owner, viewId)
  },
  'core.view/rename': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    return app.renameActiveView(owner, S(a.name))
  },
  /** 多键（table/cards 的顶层显示序）；结构映射表走列位置例外（`by`＝列序号） */
  'core.view/set-sort': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    if (Array.isArray(a.sort)) return app.viewSetSort(owner, S(a.viewId), a.sort)
    const by = S(a.by)
    if (!by) return false
    return app.viewSetListSort(owner, S(a.viewId), by, S(a.dir))
  },
  'core.view/set-width': (a, app) => {
    const owner = ownerOrCur(a, app)
    const key = S(a.key)
    if (!owner || !key) return false
    const width = a.width === null ? null : typeof a.width === 'number' ? a.width : null
    return app.viewSetWidth(owner, S(a.viewId), key, width)
  },
  /** 显示白名单（显示轴）：形状校验在命令层（`displayPropsOfRaw`）；`null` ＝ 清掉覆写 */
  'core.view/set-display': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    if (!Array.isArray(a.props) && a.props !== null) return false
    return app.viewSetDisplay(owner, S(a.viewId), a.props)
  },

  /** 日历的时间轴：起点必填；终点／时间点列与粒度用 null 清掉，缺参视为拒绝 */
  'core.view/set-calendar': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    const dateBy = S(a.dateBy)
    if (!dateBy) return false
    if (!('endBy' in a) || !('pointBy' in a) || !('mode' in a)) return false
    if (a.endBy !== null && typeof a.endBy !== 'string') return false
    if (a.pointBy !== null && typeof a.pointBy !== 'string') return false
    const mode = a.mode === 'month' || a.mode === 'year' || a.mode === 'week' || a.mode === 'day' ? a.mode : null
    if (a.mode !== null && mode === null) return false
    const endBy = a.endBy === null || a.endBy === '' ? null : (a.endBy as string)
    const pointBy = a.pointBy === null || a.pointBy === '' ? null : (a.pointBy as string)
    return app.viewSetCalendar(owner, S(a.viewId), dateBy, endBy, mode, pointBy)
  },
  /** 图表视图的结构化配置（由命令层校验；坏值拒绝） */
  'core.view/set-chart': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    if (!owner || !viewId) return false
    const chart = a.chart
    if (!chart || typeof chart !== 'object' || Array.isArray(chart)) return false
    return app.viewSetChart(owner, viewId, chart as ChartConfig)
  },
  /** 页签方向：横向／纵向（只认这两档；是不是页签视图由命令层判） */
  'core.view/set-tabs-direction': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const direction = S(a.direction)
    if (!owner || !viewId) return false
    if (direction !== 'horizontal' && direction !== 'vertical') return false
    return app.viewSetTabsDirection(owner, viewId, direction)
  },
  /** 分栏列宽：一份「列首块 id → 份数」，`null` ＝ 等宽；坏值整笔拒绝 */
  'core.view/set-column-widths': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    const raw = a.widths
    if (raw === null) return app.viewSetColumnWidths(owner, S(a.viewId), null)
    if (typeof raw !== 'object' || Array.isArray(raw)) return false
    const widths = raw as Record<string, unknown>
    if (!Object.values(widths).every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0)) return false
    return app.viewSetColumnWidths(owner, S(a.viewId), widths as Record<string, number>)
  },
  /** 导图方向：双侧／单侧右（只认这两档；是不是导图由命令层判） */
  'core.view/set-mindmap-direction': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const direction = S(a.direction)
    if (!owner || !viewId) return false
    if (direction !== 'both' && direction !== 'right') return false
    return app.viewSetMindmapDirection(owner, viewId, direction)
  },
  /** 卡片网格每行固定几张；`columns:null` ＝ 自动 */
  'core.view/set-cards-columns': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    const columns = a.columns === null ? null : typeof a.columns === 'number' ? a.columns : NaN
    if (columns !== null && !(Number.isInteger(columns) && columns >= 1 && columns <= 6)) return false
    return app.viewSetCardsColumns(owner, S(a.viewId), columns)
  },
  'core.view/set-cards-group-direction': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const direction = a.direction
    if (!owner || !viewId || (direction !== 'vertical' && direction !== 'horizontal')) return false
    return app.viewSetCardsGroupDirection(owner, viewId, direction)
  },
  'core.view/set-cards-masonry': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    if (!owner || !viewId || typeof a.enabled !== 'boolean') return false
    return app.viewSetCardsMasonry(owner, viewId, a.enabled)
  },
  /** 卡片的呈现 preset：块卡／画廊卡（不是新 kind；只换卡面） */
  'core.view/set-cards-preset': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const preset = S(a.preset)
    if (!owner || !viewId) return false
    if (preset !== 'block' && preset !== 'gallery') return false
    return app.viewSetCardsPreset(owner, viewId, preset)
  },
  /** 画廊封面来源：`own` 自动取图／`none` 纯文字卡 */
  'core.view/set-cover': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const cover = S(a.cover)
    if (!owner || !viewId) return false
    if (cover !== 'own' && cover !== 'none') return false
    return app.viewSetGalleryCover(owner, viewId, cover)
  },
  /** 画廊封面钉在哪一栏（`''` ＝ 自动取图） */
  'core.view/set-cover-prop': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    if (!owner || !viewId) return false
    return app.viewSetGalleryCoverProp(owner, viewId, S(a.propId))
  },
  'core.view/set-cover-ratio': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const ratio = S(a.ratio)
    if (!owner || !viewId) return false
    if (ratio !== '16:9' && ratio !== '4:3' && ratio !== '1:1' && ratio !== 'native') return false
    return app.viewSetGalleryCoverRatio(owner, viewId, ratio)
  },
  /** 画廊标题行：`show` 显示（缺省）／`hide` 隐藏 */
  'core.view/set-gallery-title': (a, app) => {
    const owner = ownerOrCur(a, app)
    const viewId = S(a.viewId)
    const title = S(a.title)
    if (!owner || !viewId) return false
    if (title !== 'show' && title !== 'hide') return false
    return app.viewSetGalleryTitle(owner, viewId, title === 'show')
  },
  /**
   * 写分组键；`groupBy:''` ＝ 清掉（与 set-sort 的空串清掉同一约定）。
   *
   * `structure:true` ＝ 按一级子块分组（组＝容器的直接子块）；它与按值分组互斥，
   * 命令层只传一个来源，清另一份是 `withGroup`／`withStructureGroup` 的事。
   */
  'core.view/set-group': (a, app) => {
    const owner = ownerOrCur(a, app)
    /**
     * `viewId === ''` 是**默认大纲的分段键**（合法值，与 set-filter 的空串同一约定）；
     * 只有**没传**才拒绝——写必须说清落到哪一层。
     */
    if (!owner || typeof a.viewId !== 'string' || typeof a.groupBy !== 'string') return false
    const viewId = a.viewId
    const groupBy = a.groupBy
    const rawOrder = a.groupOrder
    const groupOrder = Array.isArray(rawOrder) ? rawOrder.map((g) => S(g)).filter((g) => g !== '') : undefined
    return app.viewSetGroup(owner, viewId, groupBy, groupOrder, a.structure === true)
  },
  /** 写一张视图的切片；显式 `null` ＝ 清掉，缺参 ＝ 拒绝（不能把「没传」当成清空） */
  'core.view/set-filter': (a, app) => {
    const owner = ownerOrCur(a, app)
    /**
     * `viewId === ''` 是**默认看法（大纲）的切片**（拥有者的 `_defaultFilter`）——
     * 新建查询块还没有命名视图，这是它唯一能落脚的地方。所以「空串」是合法值，
     * 只有**没传**这一格才拒绝（写必须说清是哪一张视图的镜头）。
     */
    const viewId = a.viewId
    if (!owner || typeof viewId !== 'string') return false
    const raw = a.filter
    if (raw === undefined) return false
    if (raw !== null && !isQueryNode(raw)) return false
    return app.setViewFilter(owner, viewId, raw as QueryNode | null)
  },
  /** 行首路径显隐（默认大纲的那一格）：`false` ＝ 关，`null` ＝ 开回默认；没有视图位（大纲不落盘） */
  'core.view/set-paths': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    if (a.showPaths !== false && a.showPaths !== null) return false
    return app.setViewPaths(owner, a.showPaths)
  },
  'core.view/new-row': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    return app.viewInsertRow(owner, S(a.blockId) || undefined)
  },
  'core.view/new-card': (a, app) => {
    const owner = ownerOrCur(a, app)
    const propId = S(a.propId)
    if (!owner || !propId) return false
    return app.viewNewCard(owner, propId, a.value)
  },
  'core.view/delete-row': (a, app) => {
    const rowId = S(a.rowId)
    if (!rowId) return false
    return app.viewDeleteRow(rowId)
  },
  /** 写条件（构建器／JSON 的落点）；只写条件，结果由各表面自己冻结 */
  'core.query/set-spec': (a, app) => {
    const owner = ownerOrCur(a, app)
    const spec = a.spec as QuerySpec | SqlQuerySpec | undefined
    if (!owner || !spec || typeof spec !== 'object') return false
    return app.setQuerySpec(owner, canonicalQuerySource(spec) ?? spec)
  },
  /** AI 一次写回 SQL 与图表配置：只认 chart 视图，由拥有者一次写入 */
  'core.query/set-spec-chart': (a, app) => {
    const owner = ownerOrCur(a, app)
    const spec = a.spec as QuerySpec | SqlQuerySpec | undefined
    const viewId = S(a.viewId)
    const chart = a.chart
    if (!owner || !spec || typeof spec !== 'object' || viewId === '' || !chart || typeof chart !== 'object' || Array.isArray(chart)) return false
    return app.setQuerySpecChart(owner, canonicalQuerySource(spec) ?? spec, viewId, chart as ChartConfig)
  },
  /** 打开条件构建器（纯 UI 浮层，落在装配层） */
  'core.query/open-builder': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    app.openQueryBuilder(owner)
    return true
  },
  /** 新建查询块（内容对象） */
  'core.query/create': (a, app) => {
    const spec = (a.spec ?? { where: { any: [] } }) as QuerySpec | SqlQuerySpec
    const canonical = canonicalQuerySource(spec)
    if (!canonical) return false
    const name = S(a.name)
    return app.createQuery(name, canonical, S(a.parentId) || undefined) !== ''
  },
  /**
   * 在当前块里建查询块（结构写交给门面）。新块当场出现条件条——
   * 内联体默认收起条件树（不撑爆结果区），点那一条就地在抬头下展开。
   *
   * SQL 源与图表入口也走这一条（`spec` 带 SqlQuerySpec、`view:'chart'` 预配图表视图）；
   * `ask` 是「让 AI 写」的显式意图，落块后直接打开输入行。
   */
  'core.query/insert': (a, app) => {
    const raw = a.spec
    const spec = raw && typeof raw === 'object' ? canonicalQuerySource(raw as QuerySpec | SqlQuerySpec) : null
    if (raw !== undefined && !spec) return false
    const viewKind = a.view === 'chart' ? 'chart' : undefined
    const id = app.insertQueryBlock(S(a.blockId) || undefined, {
      ...(spec ? { spec } : {}),
      ...(viewKind ? { viewKind } : {}),
      ...(a.ask === true ? { ask: true } : {}),
    })
    if (id === '') return false
    if (a.ask === true) openAskRow(id)
    return true
  },
  /**
   * 斜杠「插入看法」，两段式（与 `core.embed/insert` 同款）：
   * 不带 `kind` ⇒ 开看法选择器；带 `kind` ⇒ 建一个预配看法的容器块。
   * 落点与其它插块命令同一条判据（收在编辑器的 `insertViewAfter`）。
   */
  'core.view/insert': (a, app) => {
    const at = S(a.blockId) || curBlock(app)
    if (!at) return false
    const kind = S(a.kind)
    if (!kind) {
      app.showViewPicker(at)
      return true
    }
    return app.insertViewBlock(at, kind) !== ''
  },
  'core.view/options': (a, app) => {
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    app.showViewOptions(owner)
    return true
  },
  'core.view/pick': (_a, app) => app.pickResult(),
  'core.view/menu': (a, app) => {
    /**
     * 块菜单里这一条**不带参数**（绑定表是静态的，而菜单要的是「此刻聚焦的那一块」）。
     * 所以缺省退回光标所在块 —— 与「块菜单本来就是在给那一块做动作」同一条口径。
     */
    const owner = ownerOrCur(a, app)
    if (!owner) return false
    app.openViewMenu(owner)
    return true
  },
}
