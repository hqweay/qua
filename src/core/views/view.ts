/**
 * **视图配置**：一个**拥有者**「怎么看」（不是它是什么）。
 *
 * 四条判据（与模型层的「数据只回答是什么」同源）：
 *   · **视图不是新实体**：配置住在拥有者的两个系统属性里（`_views`／`_activeView`），
 *     不造视图块、不引入 `_type`。旧库没有这两格 ⇒ 读作「这一种源的默认看法」。
 *   · **源是派生的**：块的源按 `_query` → 引用块指向 → children 依次判（见 `sourceOf`），
 *     不存 `_source`，因为「它是什么」已经由数据回答了。
 *   · **配置入 KB、状态外挂**：列/序/行高是「这个视图是什么」⇒ 进库；
 *     滚动/选中/当前行/**冻结的查询结果**是「我此刻看到哪」⇒ 表面实例状态，这里一概不碰。
 *   · **源 × kind 的兼容只有一张表**（`STORED_KINDS_BY_SOURCE`）。渲染器各判一遍的下场是
 *     「命令能写、读回来被丢掉」，也就是「点了没生效」。
 *
 * ⚠️ 本文件**零 DOM、零写库**：读只吃块与读门面，写由命令层在事务里做。
 * ⚠️ 行／记录层与「怎么画」分开：这里只回答「有哪些记录、按什么序」，
 *    `ui/view-*.ts` 才决定画成表还是卡片。
 */
import { ACTIVE_VIEW_PROP, VIEWS_PROP, isQueryBlock, type Block } from '../model/model.ts'
import { OUTLINE_VIEW, isEmbedBlock, resolveEmbed } from './embed.ts'
import { t } from '../infra/msg.ts'
import { uuidv7Hex } from '../model/ids.ts'
import type { KbClient } from '../kb/types.ts'
import { canonicalNode, isEmptyWhere, isQueryNode, type QueryNode, type QuerySpec, type SortKey } from '../query/query.ts'
import { fieldCoverageOf } from '../query/query-fields.ts'
import { canonicalWidths } from './columns.ts'
import { isSqlQuerySpec, type SqlQuerySpec } from '../query/sql.ts'
import { canonicalChartConfig, type ChartConfig } from '../query/sql-chart.ts'

export type { ChartConfig } from '../query/sql-chart.ts'

/* ------------------------------------------------------------ 类型 */

/**
 * 视图种类。
 *
 * `outline` **不作为视图配置落盘**——它是 children/query 源的默认；
 * `_activeView` 上的 `'outline'` 只是「显式按大纲展示」的指针（见 `outlineChosen`）。
 * 它是**可编辑**的那种看法：一块一行，缩进/折叠/面包屑/块下属性行都在。
 * 没有单独的「列表」看法：同源同记录、只差只读紧凑行，那是同一个东西的第二种答案。
 * `list-table` 是**结构映射表**（表头＝直接子块、一列＝它的孩子），只接 children。
 * `cards` 是**卡片**：同一批记录、同一张卡，容器由分组与方向决定（见 `cardLayoutOf`）。
 * `tabs` 是**页签**：一次只看一个子块，身体渲染那一块的整棵子树（不是卡片——
 * 页签有**激活项**这个自己的状态，是独立的视图种类，不是卡片的一种摆法）。
 * `columns` 是**分栏**：直接子块并排，一块一列，每列是整棵子树的正文。
 */
export type ViewKind = 'outline' | 'table' | 'list-table' | 'cards' | 'calendar' | 'mindmap' | 'tabs' | 'columns' | 'chart'

export type CardLayout = 'grid' | 'columns' | 'rows'
export type CardGroupDirection = 'vertical' | 'horizontal'

/**
 * 卡片的**呈现 preset**：同一批记录、同一张看法，两个卡面。
 *
 * `block`（缺省）＝这一块的行：正文、身体、子树、块下属性行，读编同一份（同一个编辑器落点）。
 * `gallery` ＝扫一眼的卡：封面 ＋ 名字 ＋ 选定属性，纯展示，点卡打开那一块。
 *
 * 为什么不新增 kind：数据/查询/分组/`displayProps` 完全同源，差的只是投影；
 * 新 kind 会把这批接线复制一遍，不增加模型能力。
 */
export type CardsPreset = 'block' | 'gallery'

/** 卡片封面的比例；`native` 取图的像素尺寸 */
export type CoverRatio = '16:9' | '4:3' | '1:1' | 'native'

/** 两种卡面共用封面，只有画廊卡能隐藏标题 */
export interface CardsGalleryConfig {
  /** 缺省 `own`；`none` ＝ 纯文字卡（没有任何封面位） */
  cover?: 'own' | 'none'
  /** 钉一栏（asset 字段）；`''` ＝ 自动取图。空的栏不退回自动 */
  coverProp?: string
  /** 缺省按每张图的实际比例铺满卡宽 */
  coverRatio?: CoverRatio
  /**
   * 标题行：缺省画（有作者字才画字；没字又没有别的脸时才用兜底名）。
   * `false` ＝ 不画标题行——干净画廊，连作者说明一起藏；只认 `false` 落盘。
   */
  title?: boolean
}

/** 卡片视图的配置（**一份**，两副面孔共用：切布局不丢尺寸） */
export interface CardsConfig {
  /** 呈现：块卡（缺省，不落盘）／画廊卡 */
  preset?: CardsPreset
  /** 网格布局的卡宽档位（列布局不看它：列宽由容器定；画廊卡也不读它） */
  size?: 's' | 'm' | 'l'
  /**
   * 网格布局每行固定几张（1–6）；缺省＝自动（按 `size` 的最小宽 auto-fill）。
   * 只在网格成立：分组列布局一行由列数决定，不读它。
   */
  columns?: number
  masonry?: true
  groupDirection?: 'horizontal'
  /** 列布局：把声明过、但这一批里没出现的值也画成空列（「把这个状态的东西挪走」要有落点） */
  showEmpty?: boolean
  /** 封面来源、比例与画廊标题 */
  gallery?: CardsGalleryConfig
}

/** 可落盘的视图种类（`outline` 不在其中） */
export type StoredViewKind = Exclude<ViewKind, 'outline'>

/**
 * **派生栏**（引用／成员／同类／提及）能选的看法。
 *
 * 派生栏没有拥有者：它不拥有条件、也不拥有视图配置，所以这份选择是**设备状态**
 * （存 `Prefs`），不是 `_views`。能开哪些由**记录的形状**回答：派生记录与 query 命中
 * 一样是一组平的行（没有「第 k 个孩子」、没有整棵子树），所以兼容集就是 query 源
 * 那一张表 —— 大纲（默认，可编辑）＋ `table`／`cards`／`calendar`；
 * `list-table`／`mindmap`／`tabs` 要树，派生栏给不了（写了也不会有人消费）。
 */
export type DerivedViewKind = 'outline' | (typeof QUERY_SOURCE_KINDS)[number]

/** 可落盘的视图种类（**唯一一份**）：命令面与读路径都要判「这个 kind 认不认识」。分两处各写一份的后果是「命令能写、读回来被丢掉」，也就是「点了没生效」。 */
const STORED_KINDS: readonly StoredViewKind[] = ['table', 'list-table', 'cards', 'calendar', 'mindmap', 'tabs', 'columns', 'chart']

/** query 源兼容的看法（**字面量元组**：派生栏的类型从它推导，擦成宽联合就拦不住非法 kind 了） */
const QUERY_SOURCE_KINDS = ['table', 'cards', 'calendar'] as const

/**
 * **源 × kind 的兼容表（唯一一份）**。
 *
 * 两条形状上的理由，不是口味：
 *   · query 源的命中是一组平的行，**没有「第 k 个孩子」可对齐** ⇒ 不接 `list-table`；
 *     导图要画一整棵子树，而命中集合不是树 ⇒ 不接 `mindmap`；
 *   · 只有 children 是树，所以只有它两种都接。
 *
 * `canonicalViews` 与 UI 的「能切哪几种」都读这一张表。
 */
export const STORED_KINDS_BY_SOURCE: Record<Source['kind'], readonly StoredViewKind[]> = {
  query: QUERY_SOURCE_KINDS,
  sql: ['table', 'chart'],
  children: ['table', 'list-table', 'cards', 'calendar', 'mindmap', 'tabs', 'columns'],
}

export type CalendarMode = 'month' | 'year' | 'week' | 'day'

/** 四个共用轴：一个看法支持哪些位，由这一份矩阵回答 */
export type ViewAxis = 'filter' | 'sort' | 'group' | 'display' | 'paths' | 'time'

/**
 * **轴 × 看法矩阵（唯一一份）**：哪种看法支持哪个位。
 *
 * `canonicalViews`（丢死配置）、命令层（拒绝不支持的写）、UI（显示哪几个 section）都读它——
 * 各判一遍的下场是「写进去了、却永远不生效」。空格是**语义决定**的（大纲的序是内容，
 * 筛选是遮罩），不是没做完；以后填格是加渲染器，不是加字段。
 *
 * 两个有理由的例外不进这份矩阵的键空间：
 *   · `listTable.sort` 的键是**列位置**（第 k 列），与顶层 `sort`（属性键）刻意分开；
 *   · `groupByStructure` 是 group 位的第二个来源（`withGroup`／`withStructureGroup` 互斥），
 *     只接 children 源的卡片。
 */
const AXES_BY_KIND: Record<Source['kind'], Record<ViewKind, readonly ViewAxis[]>> = {
  query: {
    // 默认看法（大纲）：filter 走 `_defaultFilter`、display 走 `_defaultDisplayProps`；sort/group 不做。
    // paths 只在这里有面：命中行的行首面包屑（children 大纲的行住在真树上，位置由缩进表达）。
    // group 也只在这里有面：分段大纲（所在页），键走 `_defaultGroup`——大纲不落盘，没有视图位
    outline: ['filter', 'paths', 'group', 'display'],
    table: ['filter', 'sort', 'group', 'display'],
    'list-table': [],
    cards: ['filter', 'sort', 'group', 'display'],
    calendar: ['filter', 'display', 'time'],
    mindmap: [],
    tabs: [],
    columns: [],
    chart: [],
  },
  sql: {
    outline: [],
    table: [],
    'list-table': [],
    cards: [],
    calendar: [],
    mindmap: [],
    tabs: [],
    columns: [],
    chart: [],
  },
  children: {
    outline: ['display'],
    table: ['filter', 'sort', 'group', 'display'],
    'list-table': ['sort'],
    cards: ['filter', 'sort', 'group', 'display'],
    calendar: ['filter', 'display', 'time'],
    mindmap: [],
    tabs: ['filter'],
    columns: [],
    chart: [],
  },
}

/** 这一种源 × 看法支持的轴（`''`／默认看法用 `'outline'` 查；唯一读口） */
export function axesFor(source: Source, kind: ViewKind): readonly ViewAxis[] {
  return AXES_BY_KIND[source.kind]?.[kind] ?? []
}

/**
 * **这张看法有没有可配的轴**（导图／页签／查询的平表是空表）。
 *
 * 空 ⇒ 「视图选项」入口不出现：点开只会是一张空面板，比不给入口更像坏了。
 * 入口的可用性与面板的画法同读这一份表，不另写一张「哪些看法能配」的清单。
 */
export function hasViewOptions(source: Source, kind: ViewKind): boolean {
  return axesFor(source, kind).length > 0
}

/** 派生栏允许的看法（**唯一一份**：prefs 归一与 UI 的切换器都读它；跟 query 源那张表走） */
export const DERIVED_VIEW_KINDS: readonly DerivedViewKind[] = ['outline', ...QUERY_SOURCE_KINDS]

/**
 * 看法在菜单／选择器里的图标（lucide 名）。与 kind 表同住一份：
 * 视图菜单、斜杠选择器各画一遍就会漂移（同一个看法两个图形）。
 */
export const VIEW_KIND_ICON: Record<StoredViewKind, string> = {
  table: 'lucide:table',
  'list-table': 'lucide:table-properties',
  cards: 'lucide:layout-grid',
  calendar: 'lucide:calendar-days',
  mindmap: 'lucide:git-fork',
  tabs: 'lucide:panel-top',
  columns: 'lucide:columns-2',
  chart: 'lucide:chart-column',
}

/** 这一份源能落盘的视图种类 */
export function storedKindsFor(source: Source): readonly StoredViewKind[] {
  return STORED_KINDS_BY_SOURCE[source.kind] ?? []
}

/**
 * 这一份源在**没有激活视图**时的默认看法。
 */
export function defaultKindFor(source: Source): ViewKind {
  return source.kind === 'sql' ? 'table' : 'outline'
}

/** 取消分组时记住方向，但不让它改变无分组网格。 */
export function cardLayoutOf(v: ViewConfig | null | undefined): CardLayout {
  const grouped = groupsByStructure(v) || (typeof v?.groupBy === 'string' && v.groupBy !== '')
  if (!grouped) return 'grid'
  return v?.cards?.groupDirection === 'horizontal' ? 'rows' : 'columns'
}

export function cardCoverRatioOf(view: ViewConfig | null): CoverRatio {
  return view?.cards?.gallery?.coverRatio ?? 'native'
}

/**
 * 这一张视图是不是**按一级子块分组**（**唯一判据**）。
 *
 * 与 `groupBy` 并列而不是嵌进去：两者是两种分组来源（结构／值），
 * 组的身份与拖卡写动作都不同。读这一条的地方：布局派生、渲染分支、分组下拉回显。
 */
export function groupsByStructure(v: ViewConfig | null | undefined): boolean {
  return v?.groupByStructure === true
}

/**
 * 排序键：**与查询的 `SortKey` 是同一个形状**（`by` ＋ `dir`），直接复用那一个。
 *
 * 为什么不另立一个：两者回答的是同一件事（「按哪一列的什么方向排」），
 * 而两份同形的类型会让「表格排序」与「查询排序」看起来需要各自的转换代码。
 * `by` 的取值与显示键同一套：属性定义 id 或保留键。
 */
export type { SortKey } from '../query/query.ts'

export type RowHeight = 'compact' | 'cozy' | 'comfortable'

/**
 * 表格的**布局元数据**。列的**清单**住在顶层 `displayProps`（显示轴）；这里只留
 * 「这张表自己长什么样」：行高与列宽。列宽含标题列（键 `'title'`）——
 * 宽度是「怎么摆」不是「显示什么」，跟清单分开两个位。
 */
export interface TableConfig {
  rowHeight?: RowHeight
  /** 列宽（px，含标题列）；缺省按列的种类给（`defaultWidthOf`） */
  widths?: Record<string, number>
}

/**
 * 结构映射表的排序：**按第 k 列**（不是按属性列）。
 *
 * `col` 是列的位置（`0` ＝ 第一列＝表头的第一个直接子块），与平表的 `SortKey.by`
 * （属性定义 id 或保留键）刻意分开：那边排序的对象是**列定义**，这边是**位置**，
 * 树一变位置的含义就变 —— 合成同一个键会让「这一列是什么意思」有两个答案。
 */
export interface ListSort {
  col: number
  dir: 'asc' | 'desc'
}

/**
 * 一个命名视图（`_views[]` 里的一项）。
 *
 * 只保留**这个 kind 自己的**子配置：table 视图不带着 cards 配置走（两份配置迟早分叉）。
 *
 * ⚠️ `listTable` 是结构映射表（表头＝直接子块），它与「列表」没有关系——
 *    那个看法已经退场（同源同记录、只读，是大纲的劣化版）。
 */
export interface ViewConfig {
  id: string
  name?: string
  kind: StoredViewKind
  /**
   * **这一张视图自己的切片**：一份条件，与源的**基础条件** AND 叠加。
   *
   * 「基础条件 ∩ 切片」是**叠加**不是替换：基础条件仍只有一份（住在源的 `_query`），
   * 切片只回答「在这一张视图里再排除谁」。没有它 ⇒ 结果与只有基础条件时逐字相同。
   *
   * ⚠️ 只对 **query 源**有意义（`children`／`items` 没有可叠加的条件）；
   *    `canonicalViews` 会按源把别处的这一格丢掉，免得「写进去了、却永远不生效」。
   */
  filter?: QueryNode
  /**
   * **分组键**（记录视图共用）：卡片按方向排列，表格按组分节。
   * 一个组、多种呈现，键不随视图种类各存一份。键＝列键（属性定义块 id 或保留键；
   * `_tags` ＝ 按标签归属分堆）。分组按**当前值**实时导出，不是成员集合的第二份答案。
   */
  groupBy?: string
  /** 组的呈现顺序（存**原始值**：select 是选项块 id、`_tags` 是标签块 id）。缺省＝声明序 ＋ 第一次出现，「未设置」恒最后。 */
  groupOrder?: string[]
  /**
   * **结构分组**：组＝这个块的**直接子块**，记录＝那个子块的直接子块
   * （一级成组、二级成记录）。
   *
   * 与 `groupBy` 是**两种分组来源**，语义不同、互斥：
   *   · `groupBy` 的组按**值**实时导出，组没有身份（拖卡＝写那格的值）；
   *   · 这里的组是一个**真实块**（可改名、可增删，拖卡＝换父）。
   * 所以它不是一个保留键——那会让「这一组是什么」有两个答案。
   *
   * 只有 `children` 源的 `cards` 认它；其余组合由 `canonicalViews` 丢掉
   * （写进去也只会是死配置）。
   */
  groupByStructure?: true
  /**
   * **显示排序**（视图层全局轴）：多键，**数组序即优先级**；只排当前这批成员的显示序，
   * 不重查、不改 children 顺序（`QuerySpec.sort` 是成员顺序——「取哪些」，两件事）。
   * 哪些 kind 认它由 `AXES_BY_KIND` 回答，`canonicalViews` 会把不认的丢掉。
   */
  sort?: SortKey[]
  /**
   * **显示轴（视图层全局）**：每条记录露出哪些属性键。
   * **在场＝白名单覆写**（空数组＝只标题）；**缺省＝该看法的默认**
   * （rich 看法＝自己的属性 ∪ `_childProps` 声明链；表格＝计算列；日历＝只标题）。
   * 键＝属性定义块 id 或保留键；**标题列恒在第一位且不进这里**——它是行身份，不是一条可选属性。
   */
  displayProps?: string[]
  table?: TableConfig
  /** 结构映射表：**只有排序**，没有列（列＝一个直接子块，不是配置） */
  listTable?: { sort?: ListSort }
  /** 卡片（看板／画廊是它的两副面孔，不是两个 kind） */
  cards?: CardsConfig
  /** 页签（一次只看一个子块；激活项是视图实例状态，不进这里） */
  tabs?: TabsConfig
  columns?: ColumnsConfig
  calendar?: { dateBy: string; endBy?: string; pointBy?: string; mode?: CalendarMode; showUndated?: boolean }
  mindmap?: { direction?: 'both' | 'right' }
  /** 图表视图：选项住这里（不在查询源/SQL 文本里）；缺省自动推导 */
  chart?: ChartConfig
}

/** 一个拥有者的视图集：命名视图 ＋ 默认激活的那个（缺省＝ `defaultKindFor`） */
export interface ViewSet {
  views: ViewConfig[]
  activeView?: string
}

/** 从一个 `ViewSet` 里读出命名视图与激活的那一张（激活项解析不到 ⇒ `null` ＝ 默认看法） */
export function readViewSet(set: ViewSet): { views: ViewConfig[]; active: ViewConfig | null } {
  const id = set.activeView
  if (typeof id !== 'string' || id === '') return { views: set.views, active: null }
  return { views: set.views, active: set.views.find((v) => v.id === id) ?? null }
}

/** 在一个视图集里按 id 找那张视图（`''`／`'outline'` 都不是落盘视图 ⇒ `null`） */
export function resolveView(set: ViewSet, viewId: string): ViewConfig | null {
  if (viewId === '' || viewId === 'outline') return null
  return set.views.find((v) => v.id === viewId) ?? null
}

/** 视图 id：块 id 之外的**局部**标识（只在这个拥有者的 `_views` 里有意义） */
export function mkViewId(): string {
  // 16 位＝时间前缀 ＋ 序号：同一毫秒里建两张视图不能撞 id（撞了会「切视图没生效」）
  return `v-${uuidv7Hex().slice(0, 16)}`
}

/* ------------------------------------------------------------ 保留列键 */

export const TITLE_COLUMN = 'title' as const
export const TAGS_COLUMN = 'tags' as const
export const CHILDREN_COLUMN = 'children' as const
export const CREATED_COLUMN = 'created' as const
export const MODIFIED_COLUMN = 'modified' as const
/**
 * **路径列**：这一条记录在树里的位置（祖先的显示名拼接）。
 *
 * 为什么是保留键而不是属性：位置不是数据，是「这条记录在哪」的投影。
 * 同一批命中出现在面板里时，没有它读者分不清两条同名记录各属于哪一页。
 */
export const PATH_COLUMN = 'path' as const
/**
 * **所在页列**：这一条记录住在哪一页（派生，见 `nearestPageInChain`）。
 *
 * 为什么是保留键而不是属性：页归属是**位置的推论**，不是块上的数据——
 * 写进属性就等于承认「挪了位置值还在原地」。值是页块 id，段头按 `ref` 一族解析。
 */
export const PAGE_COLUMN = 'hostPage' as const
/**
 * 派生列：值来自**这一次表面的数据**（引用次数／命中词／共同标签），不进 `props`、不落盘。
 *
 * 为什么允许 `ViewRecord` 带一个派生袋而不是把这些做成属性：一个块被引用几次
 * 是关系的事实，不是它自己的数据；写进属性就等于承认「复制一份会过期」。
 */
export const REF_COUNT_COLUMN = 'refCount' as const
export const REL_KINDS_COLUMN = 'relKinds' as const
export const VIA_COLUMN = 'via' as const
export const MATCHED_COLUMN = 'matched' as const
export const SHARED_TAGS_COLUMN = 'sharedTags' as const

/*
 * 保留列键＝上面这五个常量（其余列键一律是属性定义块 id）。
 * 刻意**不**提供「是不是保留键」的判定函数：列头文案与排序都按名字分派，
 * 多一个布尔函数就多一条要跟着同步的清单。
 */

/**
 * 这一列在**表头**上能不能点（可操作层，不是可排层）。
 *
 * `created`／`modified` 没有表头可点：它们只出现在显示列里，表头排序是逐列手势。
 * 排序本身**不靠它过滤**——面板写进来的保留键必须排得动（`sortRecords` 照键生效）；
 * 把它当渲染层的过滤器会让「创建时间排序」静默失效。
 */
export function isSortableColumn(key: string): boolean {
  return key !== CREATED_COLUMN && key !== MODIFIED_COLUMN
}

/* ------------------------------------------------------------ 读 */

const ROW_HEIGHTS: readonly RowHeight[] = ['compact', 'cozy', 'comfortable']

function isStr(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

/**
 * `_views` 的**形状**判据（落盘校验与读路径共用一份）。
 *
 * 只判「它是不是一份视图列表」：逐项内容由 `canonicalViews` 逐条重建。
 * 两个消费者要的粒度不同 —— 落盘侧问「这坨字节能不能读」，读侧问「这一项还能不能用」。
 */
export function isViewsValue(v: unknown): boolean {
  if (!Array.isArray(v)) return false
  return v.every((x) => !!x && typeof x === 'object' && !Array.isArray(x))
}

/** `_activeView` 的形状：非空字符串（能不能解析到视图由读路径判） */
export function isActiveViewValue(v: unknown): boolean {
  return typeof v === 'string'
}

function sortOf(raw: unknown): SortKey | null {
  if (!raw || typeof raw !== 'object') return null
  const k = raw as Partial<SortKey>
  if (!isStr(k.by)) return null
  const out: SortKey = { by: k.by, dir: k.dir === 'desc' ? 'desc' : 'asc' }
  // 种子只有 `by:'random'` 用；形状校验只认有限数（坏值丢掉，别让整条排序作废）
  if (typeof k.seed === 'number' && Number.isFinite(k.seed)) out.seed = k.seed
  return out
}

/**
 * 一份原始显示键清单 ⇒ 可落盘的白名单（命令面 `core.view/set-display` 与读路径共用同一份）。
 *
 * **标题列不在候选里**（它是行身份，白名单管的是「标题之外还露什么」）；
 * 其余按传入序去重。**空数组是合法值**（＝只标题），调用方要自己挡「非数组」——
 * 坏输入给空清单会静默把显示清空，那是写侧的 bug 不是这里的宽容。
 */
export function displayPropsOfRaw(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : []
  const out: string[] = []
  for (const k of list) {
    if (isStr(k) && k !== TITLE_COLUMN && !out.includes(k)) out.push(k)
  }
  return out
}

/** 一份原始排序键清单 ⇒ 可落盘的多键（数组序即优先级；坏项丢掉，空数组＝不排序） */
export function sortKeysOfRaw(raw: unknown): SortKey[] {
  return (Array.isArray(raw) ? raw : []).map(sortOf).filter((s): s is SortKey => s !== null)
}

function tableOf(raw: unknown): TableConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Partial<TableConfig>
  const out: TableConfig = {}
  if (t.rowHeight && ROW_HEIGHTS.includes(t.rowHeight)) out.rowHeight = t.rowHeight
  if (t.widths && typeof t.widths === 'object' && !Array.isArray(t.widths)) {
    const widths: Record<string, number> = {}
    for (const [k, v] of Object.entries(t.widths as Record<string, unknown>)) {
      // 宽度夹到 min/max：坏值不该让整列消失，也不该让表宽成几千像素
      if (isStr(k) && typeof v === 'number' && Number.isFinite(v)) widths[k] = Math.max(60, Math.min(480, Math.round(v)))
    }
    if (Object.keys(widths).length > 0) out.widths = widths
  }
  return out
}

/** 结构映射表的排序配置：只认「第几格 ＋ 方向」，别的键一律丢掉 */
function listSortOf(raw: unknown): ListSort | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const s = raw as Partial<ListSort>
  if (!Number.isInteger(s.col) || (s.col as number) < 0) return undefined
  return { col: s.col as number, dir: s.dir === 'desc' ? 'desc' : 'asc' }
}

export function cardLayoutConfigOf(c: CardsConfig): CardsConfig {
  const out: CardsConfig = {}
  if (c.groupDirection === 'horizontal') out.groupDirection = 'horizontal'
  const columns = c.columns
  if (typeof columns === 'number' && Number.isInteger(columns) && columns >= 1 && columns <= 6) {
    out.columns = columns
  }
  if (c.masonry === true) out.masonry = true
  if (c.size === 's' || c.size === 'm' || c.size === 'l') out.size = c.size
  if (c.showEmpty === true) out.showEmpty = true
  return out
}

/**
 * 卡片配置的**形状**（两边共用一份：写进去的必须能原样读回来）。
 *
 * 呈现 preset（缺省 `block` 不落盘）、分组方向、网格列数和瀑布流、`size`／`showEmpty`（块卡用）、
 * `gallery`（画廊卡的脸：来源／钉栏／比例，缺省值不落盘）。
 *
 * 旧库里的 `cover`／`coverProp`／`coverRatio`／`title`（卡片没画身体时的补偿）
 * 留在这一层是**不认识的键**：直接丢掉，不迁移、不留死配置。
 */
function cardsOf(raw: unknown): CardsConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const c = raw as Partial<CardsConfig>
  const out = cardLayoutConfigOf(c)
  if (c.preset === 'gallery') out.preset = 'gallery'
  const gallery = galleryOf(c.gallery)
  if (gallery) out.gallery = gallery
  return Object.keys(out).length > 0 ? out : undefined
}

function galleryOf(raw: unknown): CardsGalleryConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const g = raw as Partial<CardsGalleryConfig>
  const out: CardsGalleryConfig = {}
  if (g.cover === 'none') out.cover = 'none'
  if (typeof g.coverProp === 'string' && g.coverProp !== '') out.coverProp = g.coverProp
  if (g.coverRatio === '16:9' || g.coverRatio === '4:3' || g.coverRatio === '1:1' || g.coverRatio === 'native') out.coverRatio = g.coverRatio
  if (g.title === false) out.title = false
  return Object.keys(out).length > 0 ? out : undefined
}

/** 页签视图的配置（只有方向一个位；横排是缺省，不存它） */
export type TabsDirection = 'horizontal' | 'vertical'
/** 导图铺开方向：双侧 / 单侧向右。`both` 是缺省，不写进配置 */
export type MindmapDirection = 'both' | 'right'

export interface TabsConfig {
  /** 切换条方向。缺省＝横向（横排是页签的默认形状，不写「默认」这个词进盘） */
  direction?: TabsDirection
}

/** 分栏视图的配置：每列占几份，键是那一列第一块的 id；没记的算 1 份 */
export interface ColumnsConfig {
  widths?: Record<string, number>
}

/** 只认两个方向；横排不存（缺省与显式默认只有一种写法） */
function tabsOf(raw: unknown): TabsConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const c = raw as Partial<TabsConfig>
  const out: TabsConfig = {}
  if (c.direction === 'vertical') out.direction = 'vertical'
  return out
}

/**
 * 逐项重建视图列表（与 `canonicalSpec` 同一条纪律）。
 *
 * 判据与后果：
 *   · `kind` 不在枚举里／`id` 重复（后者丢弃）／形状不对 ⇒ **丢掉该项**，不抛；
 *   · **源不兼容的 kind 直接丢**（表只有 `STORED_KINDS_BY_SOURCE` 一张）；
 *   · 只保留 `kind` 对应的那份子配置。
 *
 * 为什么不抛：JSON／旧库里的一个错键不该让**整个块打不开** ——
 * 用户看到的是「没有结果」，而真相是「这封信没人读得懂」。丢掉那一项、回默认看法、
 * 由调用方提示一句，比让一块内容消失好。
 */
export function canonicalViews(raw: unknown, source: Source): ViewConfig[] {
  if (!Array.isArray(raw)) return []
  const allowed = storedKindsFor(source)
  const seen = new Set<string>()
  const out: ViewConfig[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const v = item as Partial<ViewConfig>
    if (!isStr(v.id) || seen.has(v.id)) continue
    const kind = v.kind
    if (typeof kind !== 'string' || !STORED_KINDS.includes(kind as StoredViewKind)) continue
    if (!allowed.includes(kind as StoredViewKind)) continue
    const view: ViewConfig = { id: v.id, kind: kind as StoredViewKind }
    if (isStr(v.name)) view.name = v.name
    // **轴按矩阵收**：不认这一轴的看法，写进来的那一格直接丢（否则「写进去了、却永远不生效」）。
    // filter 在 query 源是切片、在 children 记录视图是显示掩码——两种语义共用一份 QueryNode。
    const axes = axesFor(source, kind as StoredViewKind)
    if (axes.includes('filter') && isQueryNode(v.filter)) view.filter = canonicalNode(v.filter)
    // 顶层 sort 只给平表与卡片（结构映射表的排序是列位置，走 `listTable.sort` 那条例外）
    if ((kind === 'table' || kind === 'cards') && axes.includes('sort')) {
      const sort = Array.isArray(v.sort) ? v.sort.map(sortOf).filter((s): s is SortKey => s !== null) : []
      if (sort.length > 0) view.sort = sort
    }
    // 显示白名单：**空数组是合法值**（＝只标题），只有「根本不是数组」才丢
    if (axes.includes('display') && Array.isArray(v.displayProps)) {
      view.displayProps = displayPropsOfRaw(v.displayProps)
    }
    /**
     * **结构分组只接 children 源的卡片**：组＝直接子块、记录＝它的孩子。
     * 别的组合写进来也丢掉——读路径没有第二个消费者，留着就是死配置。
     */
    const structure = source.kind === 'children' && kind === 'cards' && v.groupByStructure === true
    if (structure) view.groupByStructure = true
    // 分组键是记录视图共用的顶层位；不认 group 轴的看法（页签／日历／映射表）**不再留着**
    // ——留着就是「切过去时上一份视图的残留」，而没人能说清它该不该生效
    // ⚠️ 结构分组与按值分组**互斥**：组顺序＝children 顺序，没有第二份 groupOrder。
    if (axes.includes('group') && !structure) {
      if (isStr(v.groupBy)) view.groupBy = v.groupBy
      if (Array.isArray(v.groupOrder)) {
        const order = v.groupOrder.filter(isStr)
        if (order.length > 0) view.groupOrder = order
      }
    }
    // **只留这个 kind 自己的那份**：别的 kind 的配置跟着一个不存在的 kind 走，
    // 切过去时是「上一份视图的残留」，而没人能说清它该不该生效
    if (kind === 'table') {
      const table = tableOf(v.table)
      if (table) view.table = table
    } else if (kind === 'list-table') {
      const sort = listSortOf(v.listTable?.sort)
      if (sort) view.listTable = { sort }
    } else if (kind === 'cards') {
      const cards = cardsOf(v.cards)
      if (cards) view.cards = cards
    } else if (kind === 'tabs') {
      const tabs = tabsOf(v.tabs)
      if (tabs) view.tabs = tabs
    } else if (kind === 'columns') {
      const widths = canonicalWidths(v.columns?.widths)
      if (widths) view.columns = { widths }
    } else if (kind === 'calendar') {
      const c = v.calendar
      if (!c || typeof c !== 'object' || !isStr(c.dateBy)) continue
      const mode = c.mode === 'year' || c.mode === 'week' || c.mode === 'day' || c.mode === 'month' ? c.mode : undefined
      view.calendar = {
        dateBy: c.dateBy,
        ...(isStr(c.endBy) && c.endBy !== '' ? { endBy: c.endBy } : {}),
        ...(isStr(c.pointBy) && c.pointBy !== '' ? { pointBy: c.pointBy } : {}),
        ...(mode ? { mode } : {}),
        ...(c.showUndated === true ? { showUndated: true } : {}),
      }
    } else if (kind === 'chart') {
      const chart = canonicalChartConfig(v.chart)
      if (chart && Object.keys(chart).length > 0) view.chart = chart
    } else {
      const m = v.mindmap
      view.mindmap = { direction: m?.direction === 'right' ? 'right' : 'both' }
    }
    seen.add(view.id)
    out.push(view)
  }
  return out
}

/** 这一块的视图列表（已逐项校验；坏项已丢） */
export function readViews(b: Block | undefined): ViewConfig[] {
  if (!b) return []
  return canonicalViews(b.props?.[VIEWS_PROP], sourceOf(b))
}

/**
 * 激活的视图。
 *
 * `null` ＝ 这一份源的默认看法（`defaultKindFor` 恒为**大纲**）——
 * 不猜、不回退到第一项：配置坏了就退回最原始的那一种看法，而不是把用户塞进另一张视图。
 */
export function activeView(b: Block | undefined): ViewConfig | null {
  if (!b) return null
  const id = b.props?.[ACTIVE_VIEW_PROP]
  if (typeof id !== 'string' || id === '') return null
  return readViews(b).find((v) => v.id === id) ?? null
}

/**
 * 这一块**显式选择了「按大纲展示」**（`_activeView === 'outline'`）。
 *
 * 与「没有 `_activeView`」分开：默认是跟随上下文（大纲面本来就画大纲）；
 * 在导图这种默认要把子块摊成节点的上下文里，它让该节点**改画成树**（自己＋子树的行）。
 * `activeView` 仍返回 `null`：它不是一张存储视图、不建视图宿主。
 */
export function outlineChosen(b: Block | undefined): boolean {
  return b?.props?.[ACTIVE_VIEW_PROP] === OUTLINE_VIEW
}

/**
 * 当前视图的**用户选择**（当前态判定的唯一读口）：
 *   · `''` ＝ 没有激活视图（默认／跟随）；
 *   · `'outline'` ＝ 显式按大纲展示（导图节点成树）；
 *   · 其它 ＝ 解析到的命名视图 id（失效指针按默认）。
 *
 * 与 `activeView`／`readViewSet().active` 分开：它们回答「有没有一张落地视图要渲染」，
 * 两者都只能是 `null`／大纲；而菜单与视图页还要把「默认」和「显式大纲」分成两个可选当前态。
 */
export function viewChoiceOf(set: ViewSet | null | undefined): string {
  if (!set) return ''
  if (set.activeView === OUTLINE_VIEW) return OUTLINE_VIEW
  return readViewSet(set).active?.id ?? ''
}

/** 激活视图的 id（没有 = 空串；命令面用它做参数与判等） */
export function activeViewId(b: Block | undefined): string {
  return activeView(b)?.id ?? ''
}

/** `_views` 存在但一项都读不出来 ⇒ 配置坏了（调用方据此提示「视图配置无法读取」） */
export function viewsBroken(b: Block | undefined): boolean {
  if (!b) return false
  const raw = b.props?.[VIEWS_PROP]
  if (raw === undefined) return false
  return !Array.isArray(raw) || canonicalViews(raw, sourceOf(b)).length === 0
}

/**
 * 这一块**是不是「一个视图的宿主」**：查询块，或激活了某个非默认视图的块。
 *
 * 装配层用它决定「这一段的段尾要不要建视图宿主」——写成一处，
 * 免得「查询块」「普通块带视图」各自在装配层里判一遍（早晚分叉）。
 */
export function isViewRoot(b: Block | undefined): boolean {
  if (!b) return false
  /**
   * **引用块自己不拥有配置**：看法选择只是位置上的一个选择，定义住在源块上。
   * 所以它不算视图宿主 —— 把它算进来，装配层就会给一次露面建一台「读不到配置」的视图宿主。
   */
  if (isEmbedBlock(b)) return false
  return isQueryBlock(b) || activeView(b) !== null
}

/**
 * 这一块的身体是不是**它自己的结果视图**（贴在这一行下面，而不是等「打开」）。
 *
 * 判据只有一条：源是 query。查询的命中**不是 children**，所以就地画结果
 * 不会出现「同一批块画两遍」；children 源的激活视图走
 * `hasChildrenViewBody`（身体替换子块行，与页签同一条形状）。
 *
 * ⚠️ 它只回答「有没有身体」。**位置**由渲染层决定（`view/block-dom.ts` 的
 *    `rowHasInlineViewBody`：有身体就画在自己行下，段根同此——聚焦后身体
 *    仍贴着自己那一行）。两边分开，是因为「这一块有没有结果视图」与
 *    「这一屏怎么摆」是两个问题。
 */
export function hasQueryBody(b: Block | undefined): boolean {
  return isQueryBlock(b)
}

/**
 * children 源的激活视图：**身体替换子块行**，与页签同一条形状。
 *
 * 曾经只有页签（容器型）就地画、记录型「打开才渲染」——分界是「同一批子块
 * 画两遍」＋「大纲里还要直接编辑子块结构」。前者随子块行让位消失（与页签
 * 同一条机制），后者由看法切换承担（身体的 chrome 就有看法切换器，切回大纲
 * 即见子块行）。原地也能渲染成卡片、思维导图等——插入一个看法，
 * 退出聚焦后它不该无声。
 */
export function hasChildrenViewBody(b: Block | undefined): boolean {
  return !isQueryBlock(b) && activeView(b) !== null
}

/* ------------------------------------------------------------ 源 */

/**
 * 行／节点的来源（**派生不落盘**）。
 *
 * 「取直接子块还是整棵子树」由 kind 决定（表格看直接子块、导图看整棵子树），不是源的一部分：
 * 同一个 children 源，表格看直接子块、导图看整棵子树。
 */
export type Source =
  | { kind: 'query'; spec: QuerySpec }
  | { kind: 'sql'; spec: SqlQuerySpec }
  | { kind: 'children'; blockId: string }

/**
 * **块的源优先级（唯一一份）**：
 *
 * 1. `_query` 存在 ⇒ **query**（查询块）；
 * 2. 是引用块（正文只有一枚普通块引用）⇒ **沿引用块链追到的第一个非引用块的源**
 *    （链断/成环/自指 ⇒ children 空容器，由渲染层说一句实话）；
 * 3. 否则 ⇒ **children**（直接子块）。
 *
 * ⚠️ 露面链的解析只有 `resolveEmbed` 那一份；这里不另判一层「深度 1」。
 *    身体里不再展开第二层露面是**渲染层**的构造截断（`embedBodies: false`），不是源解析的截断。
 */
export function sourceOf(b: Block, find?: (id: string) => Block | undefined): Source {
  if (isQueryBlock(b)) {
    const raw = b.props?._query
    if (isSqlQuerySpec(raw)) return { kind: 'sql', spec: raw }
    return { kind: 'query', spec: (raw ?? { where: { any: [] } }) as QuerySpec }
  }
  if (find) {
    const res = resolveEmbed(b, find)
    if (res.status === 'ok') return sourceOf(res.target, find)
  }
  // 露面块自己没有 `_views`（看法住在源块上），所以这一支只在「这次露面指向谁」
  // 这件事上被用到；解析不到目标 ⇒ 一片空 children（由渲染层给一句实话）。
  return { kind: 'children', blockId: b.id }
}

/**
 * 一次露面的身体该由**谁**来画：树（镜像）还是视图（投影）。
 *
 * 判据只有一条，且是从 `sourceOf` 推出来的：**身体就是源在「这一张看法」下的身体**。
 *   · 源是 children 且这一次没选视图（源自己也没激活视图）⇒ 身体就是那棵子树
 *     ⇒ **镜像**（一台可编辑的岛编辑器）；
 *   · 其余（query 源，或选了一张视图）⇒ 身体是一张结果视图
 *     ⇒ **投影**（`ViewHost`，与正文行内体/段尾/侧窗同一台渲染器）。
 *
 * ⚠️ 曾经这里有**第二套渲染器表**（镜像／大纲表格／「还没有渲染器」）：查询源的露面
 *    两条路都画不出结果（结果不是 children）。凡是「同一件事的第二份实现」，早晚会
 *    在某一种源上漏掉一格，而漏掉不报错。
 * ⚠️ 这是**纯判据**：渲染层按它选画法，`visibleRowHeight` 按它算占位，两边共用一个答案。
 */
export type EmbedBodyKind = 'mirror' | 'view'

export function embedBodyOf(host: Block, find: (id: string) => Block | undefined): EmbedBodyKind {
  const res = resolveEmbed(host, find)
  // 指针坏了／链断/成环：身体是一句实话（不是视图），按一行算
  if (res.status !== 'ok') return 'mirror'
  const src = sourceOf(res.target, find)
  // 强制大纲：children 源就是那棵树；query 源没有树可摊，走视图的大纲分支
  if (res.view === OUTLINE_VIEW) return src.kind === 'children' ? 'mirror' : 'view'
  // 指着一张命名视图 ⇒ 一定是视图
  if (res.view !== '') return 'view'
  // 跟随源：源自己激活了视图 ⇒ 视图；否则看源的种类
  return src.kind === 'children' && activeView(res.target) === null ? 'mirror' : 'view'
}

/**
 * 记录投影族（记录／结构列／分组／行序）住 `./records.ts`；
 * 本文件从那里再导出，**对外的符号名不变**（`core/index.ts` 只转一手）。
 */
export {
  childrenRecords,
  defaultDisplayPropsFor,
  defaultWidthOf,
  displayRowPropId,
  displayRowPropIds,
  fieldTextOf,
  pathTextOf,
  resolveRows,
  sortRecords,
  sortValueOf,
  structuralColumnsOf,
  structureGroupsOf,
} from './records.ts'
export type { StructureColumn, StructureGroup, ViewRecord } from './records.ts'
import type { ViewRecord } from './records.ts'

/* ------------------------------------------------------------ 写（纯函数，命令层在事务里调） */

function cloneView(v: ViewConfig): ViewConfig {
  const out: ViewConfig = { ...v }
  // 切片是嵌套结构：浅拷贝会让两处配置共享同一棵条件树（改一处静默影响另一处）
  if (v.filter) out.filter = canonicalNode(v.filter)
  if (v.sort) out.sort = v.sort.map((s) => ({ ...s }))
  if (v.displayProps) out.displayProps = [...v.displayProps]
  if (v.table) {
    const table: TableConfig = { ...v.table }
    if (v.table.widths) table.widths = { ...v.table.widths }
    out.table = table
  }
  if (v.listTable) out.listTable = v.listTable.sort ? { sort: { ...v.listTable.sort } } : {}
  if (v.cards) {
    out.cards = { ...v.cards }
    if (v.cards.gallery) out.cards.gallery = { ...v.cards.gallery }
  }
  if (v.calendar) out.calendar = { ...v.calendar }
  if (v.columns) out.columns = v.columns.widths ? { widths: { ...v.columns.widths } } : {}
  return out
}

/** 往列表里加一个视图（**幂等**：同一个 id 已在就替换） */
export function upsertView(views: readonly ViewConfig[], next: ViewConfig): ViewConfig[] {
  const out = views.map(cloneView)
  const at = out.findIndex((v) => v.id === next.id)
  if (at >= 0) out[at] = cloneView(next)
  else out.push(cloneView(next))
  return out
}

/** 删一个视图：只动配置，一个字节记录都不碰（不变量 1） */
export function removeView(views: readonly ViewConfig[], id: string): ViewConfig[] {
  return views.filter((v) => v.id !== id).map(cloneView)
}

/** 给视图改名（空名 ＝ 清掉名字，回到「按 kind 的默认名」） */
export function renameView(views: readonly ViewConfig[], id: string, name: string): ViewConfig[] {
  return views.map((v) => {
    const next = cloneView(v)
    if (next.id !== id) return next
    if (name.trim() === '') delete next.name
    else next.name = name.trim()
    return next
  })
}

/** 写**显示排序**（顶层轴；`undefined`／空数组 ＝ 不排序，删掉那一格而不是留个空数组） */
export function withSort(view: ViewConfig, sort: readonly SortKey[] | undefined): ViewConfig {
  const next = cloneView(view)
  if (!sort || sort.length === 0) delete next.sort
  else next.sort = sort.map((s) => ({ ...s }))
  return next
}

/**
 * 写**显示白名单**（`null`／`undefined` ＝ 清掉，回到该看法的缺省）。
 *
 * ⚠️ **空数组是合法值**（＝只标题），与「清掉」是两种状态：
 * 覆写与跟随必须只有一种写法，而「只想看标题」是覆写的空档不是跟随。
 */
export function withDisplay(view: ViewConfig, props: readonly string[] | null | undefined): ViewConfig {
  const next = cloneView(view)
  if (props === null || props === undefined) {
    delete next.displayProps
    return next
  }
  next.displayProps = [...props]
  return next
}

/**
 * 写日历的时间轴：起点必有，终点／时间点列与粒度用 `null` 清掉回缺省。
 * 配置位只有一份，视图菜单与命令层都经这里，免得两处对「空值」写法不一致。
 */
export function withCalendar(
  view: ViewConfig,
  cfg: { dateBy: string; endBy: string | null; pointBy: string | null; mode: CalendarMode | null },
): ViewConfig {
  const next = cloneView(view)
  const calendar: NonNullable<ViewConfig['calendar']> = { dateBy: cfg.dateBy }
  if (cfg.endBy) calendar.endBy = cfg.endBy
  if (cfg.pointBy) calendar.pointBy = cfg.pointBy
  if (cfg.mode) calendar.mode = cfg.mode
  if (view.calendar?.showUndated) calendar.showUndated = true
  next.calendar = calendar
  return next
}

/** 写**列宽**（含标题列，键 `'title'`；宽度夹档。`null` ＝ 回到缺省宽度，删键） */
export function withWidth(view: ViewConfig, key: string, width: number | null): ViewConfig {
  const next = cloneView(view)
  if (!next.table) next.table = {}
  if (width === null) {
    delete next.table.widths?.[key]
    if (next.table.widths && Object.keys(next.table.widths).length === 0) delete next.table.widths
    return next
  }
  const widths: Record<string, number> = { ...(next.table.widths ?? {}) }
  widths[key] = Math.max(60, Math.min(480, Math.round(width)))
  next.table.widths = widths
  return next
}

/**
 * 写**卡片的呈现 preset**（`block` ＝ 回到缺省，删键）。
 *
 * 只动 `cards.preset`：分组键、尺寸、画廊的脸都不搬——切卡面不换这一批记录。
 * `gallery` 子配置在切回块卡时**保留**（那是这一张视图的脸，不是块卡的配置；
 * 留着才能来回切），但块卡渲染器不读它。
 */
export function withCardsPreset(view: ViewConfig, preset: CardsPreset): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  if (preset === 'gallery') cards.preset = 'gallery'
  else delete cards.preset
  setCardsOf(next, cards)
  return next
}

/** 写**网格每行固定几张**（`null`／缺省 ＝ 自动，删键）；只对 cards 视图有意义 */
export function withCardsColumns(view: ViewConfig, columns: number | null): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  if (columns === null) delete cards.columns
  else if (Number.isInteger(columns) && columns >= 1 && columns <= 6) cards.columns = columns
  else return next
  setCardsOf(next, cards)
  return next
}

export function withCardsGroupDirection(view: ViewConfig, direction: CardGroupDirection): ViewConfig {
  const next = cloneView(view)
  const cards = next.cards ?? {}
  if (direction === 'horizontal') cards.groupDirection = direction
  else delete cards.groupDirection
  setCardsOf(next, cards)
  return next
}

export function withCardsMasonry(view: ViewConfig, enabled: boolean): ViewConfig {
  const next = cloneView(view)
  const cards = next.cards ?? {}
  if (enabled) cards.masonry = true
  else delete cards.masonry
  setCardsOf(next, cards)
  return next
}

/** 写**画廊封面来源**（`own` ＝ 回到缺省，删键） */
export function withGalleryCover(view: ViewConfig, cover: 'own' | 'none'): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  const gallery: CardsGalleryConfig = { ...(cards.gallery ?? {}) }
  if (cover === 'none') gallery.cover = 'none'
  else delete gallery.cover
  cards.gallery = gallery
  setCardsOf(next, cards)
  return next
}

/** 写**画廊封面钉在哪一栏**（`''` ＝ 自动取图，删键） */
export function withGalleryCoverProp(view: ViewConfig, propId: string): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  const gallery: CardsGalleryConfig = { ...(cards.gallery ?? {}) }
  if (propId !== '') gallery.coverProp = propId
  else delete gallery.coverProp
  cards.gallery = gallery
  setCardsOf(next, cards)
  return next
}

/** 写两种卡面共用的封面比例 */
export function withGalleryCoverRatio(view: ViewConfig, ratio: CoverRatio): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  const gallery: CardsGalleryConfig = { ...(cards.gallery ?? {}) }
  gallery.coverRatio = ratio
  cards.gallery = gallery
  setCardsOf(next, cards)
  return next
}

/** 写**画廊标题行**（显示＝缺省，删键；隐藏只落 `false`） */
export function withGalleryTitle(view: ViewConfig, show: boolean): ViewConfig {
  const next = cloneView(view)
  const cards: CardsConfig = { ...(next.cards ?? {}) }
  const gallery: CardsGalleryConfig = { ...(cards.gallery ?? {}) }
  if (show) delete gallery.title
  else gallery.title = false
  cards.gallery = gallery
  setCardsOf(next, cards)
  return next
}

/** 空配置不留痕迹：没有可留的键就把 `cards` 整份删掉（与 `canonicalViews` 同一条） */
function setCardsOf(view: ViewConfig, cards: CardsConfig): void {
  if (cards.gallery && Object.keys(cards.gallery).length === 0) delete cards.gallery
  if (Object.keys(cards).length > 0) view.cards = cards
  else delete view.cards
}

/**
 * 写**页签的切换条方向**（`'horizontal'` ＝ 回到缺省，删键）。
 *
 * 只动 `tabs.direction`，其他配置不搬。
 * 方向是纯渲染差异 ⇒ 配置位；页签本身是独立 kind（激活项是它自己的状态）。
 */
export function withTabsDirection(view: ViewConfig, direction: TabsDirection): ViewConfig {
  const next = cloneView(view)
  const tabs: TabsConfig = { ...(next.tabs ?? {}) }
  if (direction === 'horizontal') delete tabs.direction
  else tabs.direction = direction
  next.tabs = tabs
  return next
}

/** 写**各列的份数**（`null` ＝ 等宽，删键）：整份替换，已经不在的列随之清掉 */
export function withColumnWidths(view: ViewConfig, widths: Record<string, number> | null): ViewConfig {
  const next = cloneView(view)
  const kept = canonicalWidths(widths)
  if (kept) next.columns = { widths: kept }
  else delete next.columns
  return next
}

/**
 * 写**导图铺开方向**（`'both'` ＝ 回到缺省，删键）。
 * 与页签方向同一条纪律：纯渲染差异是配置位，只动 `mindmap.direction`。
 */
export function withMindmapDirection(view: ViewConfig, direction: MindmapDirection): ViewConfig {
  const next = cloneView(view)
  const mindmap: NonNullable<ViewConfig['mindmap']> = { ...(next.mindmap ?? {}) }
  if (direction === 'both') delete mindmap.direction
  else mindmap.direction = direction
  next.mindmap = mindmap
  return next
}

/**
 * 写**分组键**（`''` ＝ 清掉，删键而不是留空串）。
 *
 * 分组是记录视图共用的配置位：换视图种类键跟着走（一个组、多种呈现）。
 * `groupOrder` 只在给了分组时才有意义，清分组时一并删——空配置不留下「曾经分过」的痕迹。
 */
export function withGroup(view: ViewConfig, groupBy: string, groupOrder?: readonly string[]): ViewConfig {
  const next = cloneView(view)
  // 按值分组接管：结构分组退场（两种来源互斥；`''` 把它们一起清掉）
  delete next.groupByStructure
  if (groupBy === '') {
    delete next.groupBy
    delete next.groupOrder
    return next
  }
  next.groupBy = groupBy
  const order = (groupOrder ?? []).filter((g) => typeof g === 'string' && g !== '')
  if (order.length > 0) next.groupOrder = order
  else delete next.groupOrder
  return next
}

/**
 * 写**结构分组**（`false` ＝ 清掉）。
 *
 * 与 `withGroup` 对称：两种分组来源互斥，切换时把另一边清掉——
 * 留着一份不生效的 `groupBy` 就是「两个答案」，而用户看不到哪个在起作用。
 * 组顺序＝`children` 顺序，所以这里没有 `groupOrder` 可写。
 */
export function withStructureGroup(view: ViewConfig, on: boolean): ViewConfig {
  const next = cloneView(view)
  delete next.groupBy
  delete next.groupOrder
  if (on) next.groupByStructure = true
  else delete next.groupByStructure
  return next
}

/**
 * 这个分组键是不是**多值**（一块可以有多个值 ⇒ 记录进每个所属组、禁拖）。
 */
export function isMultiValueKey(
  key: string,
  cardinalityOf?: (propId: string) => 'one' | 'many',
): boolean {
  // 标签归属永远是列表；字段声明多值（`_cardinality: 'many'`）走同一个判据。
  // 调用方给不出解析器时只认 `_tags`（旧调用点不会因此把单值字段当多值）。
  return key === '_tags' || cardinalityOf?.(key) === 'many'
}

/**
 * 这个分组键是不是**派生**（位置的推论，值不可写）。
 *
 * 看板的拖卡＝「写那格的值」、列尾新建＝「带着值出生」——派生键两样都不成立
 * 挪块属于结构动作，不能靠写属性完成。
 */
export function isDerivedGroupKey(key: string): boolean {
  return key === PAGE_COLUMN
}

/** 分组下拉的一个候选（key ＋ 显示名 ＋ 覆盖率 ＋ 是否多值） */
export interface GroupChoice {
  key: string
  label: string
  /** 定义块的全部地址（搜索名）：目录里按副别名也要能找到这一栏 */
  names?: readonly string[]
  /** 这批结果里有多少块带着这一栏 */
  count: number
  /** 这批结果一共多少块（覆盖率分母） */
  total: number
  /** 多值键：能分组但（看板）拖拽禁用，选项上带尾注 */
  multi: boolean
}

/**
 * **分组下拉的候选**（唯一实现）：候选＝这批结果里**真正出现过的栏**，按覆盖率排序，
 * 覆盖率直接标在选项上——只对这批结果有意义的栏才值得出现在前面。
 * 候选范围 v1 ＝ 属性定义 ＋ `_tags`（按标签归属分堆）。
 *
 * 查询视图的抬头与挂载区派生栏的抬头各画一个下拉，**必须**吃同一份候选——
 * 两处各算一遍，就会出现「同一个栏在两个落点里排位不同」。
 */
export function groupChoicesOf(
  records: readonly ViewRecord[],
  opts: {
    /** 属性定义（id → 显示名）；候选只认这里出现过的 id ＋ `_tags` */
    fields: readonly { id: string; label: string; names?: readonly string[] }[]
    /** 多值解析（缺省只认 `_tags`） */
    cardinalityOf?: (propId: string) => 'one' | 'many'
  },
): GroupChoice[] {
  // 覆盖率只有一份判据（「出现过」＝ 有非空值，派生值经记录读面补数）：与条件树字段下拉同一份（query-fields）
  const coverage = fieldCoverageOf(records, opts.fields.map((f) => f.id))
  const total = coverage?.total ?? 0
  const counts = coverage?.counts ?? new Map<string, number>()
  return [...counts.entries()]
    .filter(([k, n]) => n > 0 && (k === '_tags' || opts.fields.some((f) => f.id === k)))
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => {
      const field = opts.fields.find((f) => f.id === key)
      const label = key === '_tags' ? t('ui.query.group.tagsKey') : (field?.label ?? key.slice(-6))
      return {
        key,
        label,
        ...(field?.names !== undefined ? { names: field.names } : {}),
        count,
        total,
        multi: isMultiValueKey(key, opts.cardinalityOf),
      }
    })
    // 「所在页」是结构常量，不依赖这批结果声明过什么 ⇒ 只要有结果就候选
    // （每行都有住处，覆盖率恒满）。排位跟覆盖率一起走：满覆盖与最高栏并列时排其后。
    .concat(total > 0 ? [{ key: PAGE_COLUMN, label: t('ui.query.group.pageKey'), count: total, total, multi: false }] : [])
    .sort((a, b) => b.count - a.count)
}

/**
 * 写这一张视图的**切片**（`undefined` ／ `null` ＝ 清掉，回到「只有基础条件」）。
 *
 * 与 `withSort` 同一族：纯函数、整组替换一格，命令层一次 `owners.write` 落盘。
 * 清掉时**删键**而不是留 `undefined`：空 filter 与没有 filter 必须只有一种写法。
 */
export function withFilter(view: ViewConfig, filter: QueryNode | null | undefined): ViewConfig {
  const next = cloneView(view)
  if (!filter) {
    delete next.filter
    return next
  }
  next.filter = canonicalNode(filter)
  return next
}

/**
 * children 记录视图的**显示掩码**（`filter` 轴在 children 源的语义）。
 *
 * filter 在这里**不是切片**：记录成员由 children 顺序决定，掩码只回答「这一行要不要画」——
 * 不匹配的记录连同它在屏幕上的那一行消失，`children` 顺序一个字节不动。**筛掉 ≠ 删除**：
 * 调用方要给隐藏计数与清除入口，否则「行怎么少了」没有线索。
 *
 * 筛选可能依赖其他块（如父块条件），局部更新也要重判本视图的候选，不能只判被改的块。
 * 返回**匹配的 id 集合**——记录、结构分组的组内记录、页签三处共用一次求值；
 * `null` ＝ 没有掩码（filter 缺失或空条件树）。
 */
export function maskIdsOf(
  filter: QueryNode | null | undefined,
  kb: Pick<KbClient, 'matchIds'>,
  ids: readonly string[],
): Set<string> | null {
  if (!filter || isEmptyWhere(filter)) return null
  return new Set(kb.matchIds({ where: filter }, ids).map((h) => h.blockId))
}

/** 把一份条件与切片叠成**生效条件**：基础 ∩ 切片（AND，不替换；无切片 = 原样） */
export function slicedSpec(spec: QuerySpec, filter: QueryNode | null | undefined): QuerySpec {
  if (!filter) return spec
  return { ...spec, where: { all: [spec.where, filter] } }
}

/**
 * 把构建器返回的整份 spec 收成**切片**：只取 `where`。
 *
 * 空条件树（`{any: []}`／`{all: []}`）读作「没有切片」——它是模型语义，不是编辑器细节：
 * 空的且／或组在「有没有条件」这个问题上都是没有，与没有切片必须落到同一个形状，
 * 否则「加一片空条件」会多出一条看起来生效、其实什么都不筛的配置。
 */
export function filterOfSpec(spec: QuerySpec): QueryNode | null {
  const where = spec.where
  if ('any' in where && where.any.length === 0) return null
  if ('all' in where && where.all.length === 0) return null
  return where
}

/** 深拷一组视图（缓存与活值之间不许共享嵌套配置） */
export function cloneViews(views: readonly ViewConfig[]): ViewConfig[] {
  return views.map(cloneView)
}

/**
 * 写结构映射表的排序（`undefined`／空 ⇒ 删掉那一格，回到 children 顺序）。
 *
 * 与 `withSort` 分开：那边的键是列定义，这边的键是**位置**（第几列）。
 */
export function withListSort(view: ViewConfig, sort: ListSort | undefined): ViewConfig {
  const next = cloneView(view)
  if (!sort) {
    delete next.listTable
    return next
  }
  next.listTable = { sort: { col: sort.col, dir: sort.dir } }
  return next
}

/** 默认名字（切换器上的文案；用户改过名就用他自己的） */
export function viewNameOf(v: ViewConfig, label: (kind: StoredViewKind) => string): string {
  const name = v.name?.trim()
  return name && name !== '' ? name : label(v.kind)
}

export { ACTIVE_VIEW_PROP, VIEWS_PROP }
