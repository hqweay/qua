/**
 * 浮层渲染层 —— **菜单不是手写组件，是绑定表的渲染结果**。
 *
 * 同一个渲染器服务五处：块菜单 / 斜杠菜单 / **划选气泡** / 命令面板 / 引用选择器。
 * 面板（上下文键、绑定表、速查、模型 JSON）与 toast 也在这里，保证三套皮肤下观感一致。
 *
 * ⚠️ 划选气泡（`openSelectionBar`）与菜单**不是同一个东西**：
 *   它锚在选区上方、常驻在选区存在期间（不是按 Esc 才关），且**不能抢焦点**——
 *   一抢焦点原生选区就塌了，加粗就加到了空选区上。
 */
import { keyLabel, type Binding } from '../../core/infra/bindings.ts'
import { COLOR_SLOTS, type ColorAxis, type ColorSlot } from '../../core/model/runs.ts'
import { DECL_BY_NAME, type CommandDecl } from '../../core/commands/index.ts'
// ⚠️ 三个收敛点之三：UI 组件的文案一律走 t
import { t } from '../../core/infra/msg.ts'
import { fieldsTermsMatch } from '../../core/search/pinyin-match.ts'
import { markNameParts } from '../../core/search/query.ts'
import { renderIcon } from '../../view/icons.ts'
import { sectionInfo } from '../../view/info.ts'
import { SelectionBarOwner } from './selection-bar-owner.ts'
import { captureFocus, type FocusReturn } from './focus-return.ts'
import { fixedSpace } from '../../view/fixed-space.ts'
import { placeBeside, placeNear } from '../../view/place.ts'
import { dismissFloating } from './overlay-dismiss.ts'
import { firstEnabledIndex, menuKeyAction, stepEnabledIndex } from './menu-key.ts'
import { scrollHintState } from './menu-scroll.ts'
import { groupTitle } from './group-titles.ts'
import { QueryGate } from './query-gate.ts'
import { anySurfaceOpen } from '../surface/surface.ts'
import { registerOverlayRoot, topOverlayRoot } from '../../view/overlay-roots.ts'

/** 浮层左上角相对锚点左上角的固定偏移（滚动跟随用它，不许重新夹视口） */
interface FollowOffset {
  dx: number
  dy: number
}

/**
 * 锚点退回「逻辑矩形」的底账。
 *
 * 正文虚拟化会把滚出视口的块行从 DOM 摘掉，锚点元素随之 `isConnected=false`。
 * 此时按打开那一刻记下的真实矩形与它所在滚动容器的位置差推算逻辑矩形，
 * 浮层才能裁切出屏、滚回原位复原，而不是被关掉。
 * 不能按「滚动事件逐次累加的增量」算：首次事件到达时滚动已经发生，会漏掉第一段位移，
 * 滚回原位就永久偏一截（实测滚出 2500px 再滚回，菜单停在 -2381px）。
 */
interface AnchorFallback {
  /** 最近一次拿到真实锚点时的视口矩形 */
  rect: DOMRect
  /** 该矩形对应时刻各滚动容器的位置 */
  base: Map<HTMLElement, ScrollPos>
  /** 锚点所在元素（打开时用来认它所在的滚动祖先） */
  scope: Element | null
  /** 自最近一次真实矩形以来，锚点的滚动容器是否滚过（区分「滚出虚拟化」与「目标被删」） */
  scrolled: boolean
}

interface ScrollPos {
  top: number
  left: number
}

/** 元素的所有可滚动祖先（多级嵌套滚动每一层都要记，位移逐层相加） */
function scrollAncestorsOf(el: Element): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let cur = el instanceof HTMLElement ? el : el.parentElement; cur; cur = cur.parentElement) {
    const style = getComputedStyle(cur)
    if (/(auto|scroll)/.test(style.overflowY) || /(auto|scroll)/.test(style.overflowX)) out.push(cur)
  }
  return out
}

export interface Row {
  id: string
  label: string
  /**
   * 带高亮的显示片段（可选）。有它时渲染 `parts`，`label` 只作无障碍/回退文本。
   * 用结构化片段而不是 HTML：正文是用户内容，拼 HTML 就等于把转义责任散给每个调用方。
   */
  parts?: { text: string; mark?: boolean }[]
  hint?: string
  /** 已有检索结果的祖先路径，独立于标题、命中片段和写入值。 */
  sourcePath?: string
  /** 助手斜杠技能行：名称下方的描述（单行省略） */
  description?: string
  /** 助手斜杠技能行：右侧固定的来源标签（如「内置」「Codex」） */
  badge?: string
  /** 助手斜杠技能行：选中后插入的可读命令名（同名跨来源时带 `<source>:` 前缀） */
  slash?: string
  /**
   * 解释型提示：行内只画一枚 ⓘ，全文走 `data-tip`（不占行宽）。
   * 与 `hint` 分工：hint 是短值（当前态/计数/路径），tip 是长解释——
   * 摊成行内第二列会与决定名互抢宽度双双截断，与面板面的 data-tip 形同种信息两种命运。
   */
  tip?: string
  /**
   * 不显示、只参与内置过滤的搜索文本（块的全部别名等）：显示名只是主名，
   * 按副别名找这一行时靠它命中。经 `onQuery` 自定义过滤的菜单不吃这一格。
   */
  search?: string
  icon?: string
  /** 图标描边的 CSS 值（值图标配色）；只染图标，不染标签文字 */
  iconColor?: string
  group?: string
  command?: string
  /** 这一行开下一层菜单（分组前缀）；与 `command` 恰有一个 */
  submenu?: string
  /**
   * **动态子菜单的行**（与 `submenu` 二选一）：行在开菜单时已经算好，渲染层直接级联。
   * 原子菜单这类带 atomId 的行走这一格——它们不是绑定表里的静态前缀。
   */
  children?: Row[]
  args?: unknown
  keyHint?: string
  /** 当前选中的那一行（目录/视图切换）：画持续高亮，不靠 keyHint 文案兼职状态 */
  selected?: boolean
  disabled?: boolean
  /** 危险动作（删除等）：危险色与危险底，与禁用项的灰态区分 */
  danger?: boolean
  /**
   * 这一行自己的动作（动态行用）。给了它，就不走打开菜单时传的根 `onPick`。
   * 例：批量条的「加标签」行在根菜单里打开一个**子菜单**，动作属于这一行，
   * 不属于整张批量菜单。
   */
  onActivate?: (row: Row, mods: PickMods) => void
  /**
   * 选中这一行后**不关整张菜单**（子级菜单/表单的入口用；叶子动作不设）。
   * 与 `MenuOpts.keepOpen` 不同：那个是整张菜单的多选模式。
   */
  keepOpen?: boolean
  /** 这一行会开下一层（子菜单或表单），只为画行尾箭头；动作仍在 `onActivate` */
  opensChild?: boolean
  /**
   * 只画行尾箭头（不参与「会开下一层」的悬停开子面板判据）：
   * 用于「完整菜单」这种在 onActivate 里原地替换行集、而不是开子层的入口。
   */
  chevron?: boolean
  /**
   * 悬停这一行就经 `onActivate` 开下一层（与静态子菜单的悬停同一条路）。
   * 只给「开层本身没有别的副作用」的行：开层前会先弹提示或执行动作的行不设——
   * 悬停掠过就会误触发它们，只能靠点击进。
   */
  hoverOpensChild?: boolean
  /**
   * 同一组内的排序位（只用于命令面板；缺省 100）。固定项排在前面、更多入口压轴，
   * 靠它而不是靠标题字面量——标题会漂，序号不会。
   */
  order?: number
  /**
   * **只在有查询词时出现**（命令面板专用）：未固定的自动化不进空查询的浏览列表，
   * 但用户按名字搜时仍要能搜到——完整索引靠搜索兜底，不靠把每一条都铺在主列表。
   */
  searchOnly?: boolean
  /**
   * 「这一行选中了谁」——**浮层只报对象，不报动作**。
   *
   * 同一条 `#名` 行按 `Enter` 与 `⌥Enter` 通常是两个不同的结果（默认归到本块 / 行内
   * 提及；实例与纯页面行保留旧落点），所以「插什么」必须由**调用方那一栏**决定
   * （触发字符表），不能写进行里：写进行里就成了「同一行有两种按法、还得记住哪行是哪行」。
   */
  pick?: RowPick
  /**
   * **这一行是某个颜色值轴的入口**（只用于划选气泡）。
   * 从绑定表的 `Binding.axis` 透传：渲染层据此画当前值色标，并在被展开时
   * 把该轴的 7 个槽放进二级。色板由此从「渲染层特判」变成表里的一行数据。
   */
  axis?: ColorAxis
}

/**
 * 一行的选中对象。`fresh` 的那两种还没有块 id（要在落点里当场建出来）。
 *
 * `anchor` 只在**别名点名**时带上（页／块／标签同一口径）：行显的是命中的别名，
 * 落点把同一句写进 `RefRun.anchor`（「这一处叫什么」）——用户打的就是这个字，
 * 补全不该把它换成另一个词；主名命中不带——引用继续跟随块名。
 * 身份值落点（归类、属性值、条件值）不消费它：那里的脸是 canonical 主名。
 */
export type RowPick =
  | { kind: 'command'; command: string; args?: unknown }
  /** `promote`：目标此刻只有页脸，在 `#` 域被当类别用——落点须在同笔补 `tag` 面（行上已明示） */
  | { kind: 'tag'; id: string; name: string; anchor?: string; promote?: boolean }
  | { kind: 'newTag'; name: string }
  | { kind: 'newPage'; name: string }
  | { kind: 'instance'; id: string; name: string; tag: string; tagId: string }
  | { kind: 'newObj'; name: string; tagId?: string; tag: string }
  | { kind: 'page'; id: string; name: string; anchor?: string }
  | { kind: 'block'; id: string; name: string; anchor?: string }

/**
 * 选中时按下的修饰键。
 *
 * ⚠️ 只传**判据**，不传 `KeyboardEvent`：浮层不是「谁按了什么」的日志处，
 *    调用方也不需要为了读一个 `altKey` 拿到整个原生事件（与行内原子的点击同理）。
 */
export interface PickMods {
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
}

const NO_MODS: PickMods = { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false }

/**
 * 命令面板的**类别 → 图标**闭集：图标是**类别**的脸，不是逐命令挑——
 * 13 个 category 一张纯数据表（与 group-titles 同格：纯数据、可被测试 import）。
 * 查不到的类别不给图标（渲染层回落成占位），新类别进表才算配齐。
 */
export const CATEGORY_ICONS: Record<string, string> = {
  [t('menu.cat.page')]: 'lucide:file',
  [t('menu.cat.journal')]: 'lucide:calendar',
  [t('menu.cat.editor')]: 'lucide:list',
  [t('menu.cat.inline')]: 'lucide:link',
  [t('menu.cat.format')]: 'lucide:type',
  [t('menu.cat.card')]: 'lucide:square-stack',
  [t('menu.cat.props')]: 'lucide:sliders-horizontal',
  [t('menu.cat.view')]: 'lucide:layout-grid',
  [t('menu.cat.layer')]: 'lucide:panel-top',
  [t('menu.cat.history')]: 'lucide:clock',
  [t('menu.cat.automation')]: 'lucide:zap',
  [t('menu.cat.mount')]: 'lucide:puzzle',
  [t('menu.cat.diag')]: 'lucide:stethoscope',
  [t('menu.cat.dev')]: 'lucide:flask-conical',
  [t('menu.cat.widget')]: 'lucide:square-kanban',
  [t('menu.cat.export')]: 'lucide:download',
  [t('menu.cat.plugin')]: 'lucide:puzzle',
}

/** 绑定 → 行（菜单/斜杠/工具栏/面板都用它；标题来自**命令表**，绑定只负责挂载点） */
export function rowsFromBindings(
  bs: Binding[],
  keyHints: Map<string, string> = new Map(),
  opts: { showKeywords?: boolean; query?: string } = {},
): Row[] {
  return bs.map((b) => {
    const decl = b.command ? DECL_BY_NAME.get(b.command) : undefined
    const label = b.label ?? decl?.title ?? b.command ?? b.submenu ?? ''
    return {
      id: `${b.command ?? b.submenu ?? ''}|${b.group ?? ''}|${JSON.stringify(b.args ?? null)}`,
      label,
      ...(opts.query ? { parts: markNameParts(label, opts.query) } : {}),
      // 关键词只在**斜杠菜单**里露出来（那就是它的搜索别名）；块菜单里只留键位，别吵
      hint: opts.showKeywords ? (b.keywords?.join(' · ') ?? decl?.keywords?.join(' · ')) : undefined,
      icon: b.icon,
      ...(b.iconColor ? { iconColor: b.iconColor } : {}),
      group: b.group,
      command: b.command,
      submenu: b.submenu,
      args: b.args,
      keyHint: b.key ? keyLabel(b.key) : b.command ? keyHints.get(b.command) : undefined,
      ...(b.danger ? { danger: true } : {}),
      ...(b.axis ? { axis: b.axis } : {}),
    }
  })
}

/** 同一张菜单里按页签切换的行集：切页签不换面、不重播入场，搜索词留在原处 */
export interface MenuTab {
  id: string
  label: string
  rows: Row[]
  /** 没有搜索词且这一页没有行时的主文案（缺省沿用菜单的 emptyText） */
  emptyText?: string
  /** 上一格的副句；`''` ＝ 不画（缺省沿用通用搜索提示） */
  emptyHint?: string
}

interface MenuPreview {
  update(row: Row | undefined, visible: boolean): void
  dispose(): void
}

export interface MenuOpts {
  /** 没有 `tabs` 时的行集；给了 `tabs` 即从页签里取 */
  rows?: Row[]
  /**
   * 菜单锚点：`null`＝居中（命令面板这类无锚点面板）；函数＝实时求值（滚动/改窗跟着走）。
   * 矩形快照仍兼容旧调用，但打开时若给了 `trigger`，会按「快照相对触发元素的偏移」
   * 在滚动时实时跟随触发元素；没有触发元素时滚动会收起菜单，不留一份钉在屏幕上的旧菜单。
   */
  anchor: DOMRect | (() => DOMRect | null) | null
  /** 同一张菜单里的互斥页签；搜索框与键盘留在原处，切页签只换当前行集 */
  tabs?: readonly MenuTab[]
  /** 首开的页签 id（缺省第一页；找不到回落第一页） */
  initialTab?: string
  /** 锚定菜单相对触发点的水平对齐；缺省贴左缘 */
  align?: 'left' | 'center' | 'right'
  title?: string
  /**
   * 列表底部的一行提示（键位帮助之类）。不给＝没有这一行。
   *
   * 它只解释「这个面还能怎么按」，不是状态、不可点；放在列表外，避免每行挂同一枚徽标
   * （那会把可选动作读成主操作）。
   */
  footer?: string
  /** 只读的对象元数据；列表外渲染，不参加行选择与键盘导航。 */
  blockStamps?: readonly { field: 'created' | 'modified'; label: string; value: string }[]
  /**
   * 浮层宽度：报**档位**（见 `MENU_WIDTHS`），数字只留给这张面真有特殊几何时。
   * 缺省 wide＝搜索面板口径；纯动作的对象菜单报 compact，宽了是把面板的默认硬套到动作上。
   */
  width?: number | MenuWidthTier
  /** `compact`＝无分组标题的单一紧凑列表（`#`/`##` 检索浮层用；其余菜单不变） */
  layout?: 'compact'
  /** @/# 的随输入变宽、只读双列预览，其他菜单保持固定档位。 */
  retrievalPreview?: (host: HTMLElement) => MenuPreview
  /**
   * 按可用视口定高（块菜单这类「这一对象的全部动作」）：内容装得下就整张展开，
   * 不套 44vh 的短清单口径；只有整屏都装不下才滚动。
   */
  fitViewport?: boolean
  searchable?: boolean
  /** 斜杠菜单要保持编辑器焦点（打字继续过滤）⇒ false */
  focusSearch?: boolean
  placeholder?: string
  emptyText?: string
  /**
   * 预填的查询词，聚焦时**全选**：「用已有文本当搜索起点」的入口（划选关联）要能
   * 一打开就看到默认结果，直接打字就改写它。不给＝空输入框，其余入口不变。
   */
  initialQuery?: string
  /**
   * 这一面是**独立面板**（命令面板）：带微缩进场。锚定菜单（块菜单/斜杠/选择器）不给——
   * 原生菜单的手感是即时出现，「弹得快」本身就是原生感的一半。
   */
  panel?: boolean
  /**
   * 选中一行。`mods` 是**按下时的修饰键**：同一个对象在不同按键下可以落到不同结果
   * （`#名` 标签行按 `Enter` 默认归到本块、按 `⌥Enter` 行内提及；实例/纯页面行保留旧落点），
   * 所以这枚参数必须在选中那一刻取。
   */
  onPick: (row: Row, mods: PickMods) => void
  /**
   * **绑定表子菜单的行来源**：行上写了 `submenu`（前缀）时，开子面板前用这一份解析。
   * 动态子菜单不走它（行上直接给 `children`）——原子菜单的子行带 atomId，不是静态前缀。
   */
  resolveSubmenu?: (row: Row) => Row[]
  /**
   * **选中后不关**（多选取值用）：每点一行还留在原地，由调用方 `setRows` 更新勾选态。
   * 缺省 `false`：菜单是一次性动作面板，选完即关。
   */
  keepOpen?: boolean
  onQuery?: (q: string) => void
  onClose?: () => void
  /**
   * **这次打开的触发元素**（点的那颗按钮／右键的那颗块标）。给了它，
   * 同一颗触发器再触发一次＝**收起**（toggle）——入口按钮就是这张菜单的开关，
   * 「点了没反应」（拆掉重建再滑进来一次）在用户眼里等于坏了。
   * 不给（菜单行二级入口、键盘入口）＝不能 toggle；若是在选中回调里同步开的
   * 下一问，按「换题」处理（不重播入场，见 `pickActive`）。
   */
  trigger?: Element
  /**
   * 触发的稳定身份（与 `trigger` 并存）：正文行会被重渲染换节点，元素身份会断；
   * 同一块/同一枚原子再触发一次按 key 认 toggle，不靠节点还在不在。
   */
  triggerKey?: string
}

/**
 * 从当前菜单的一行打开**子层**（不换根）。
 *
 * 与 `openMenu` 的区别是父层留在 `levels` 里：宽面并排可见，窄面退成栈；
 * Esc/返回只退这一层，一级菜单不被销毁。批量条的标签/属性选择器走这一条。
 */
export interface ChildMenuOpts {
  rows: Row[]
  title?: string
  width?: number
  searchable?: boolean
  placeholder?: string
  emptyText?: string
  /** 子层自己的选中动作；省略＝根菜单的 `onPick` */
  onPick?: (row: Row, mods: PickMods) => void
  /** 子层自己的查询过滤（异步候选/新建行）；省略＝本地过滤 */
  onQuery?: (q: string) => void
  /** 子层选中后不关整张菜单（还要接下一问时用） */
  keepOpen?: boolean
}

/** 表单子层的收口能力：关这一层 / 关整张菜单 */
export interface ChildFormApi {
  close: () => void
  closeAll: () => void
}

export interface ChildFormOpts {
  title?: string
  width?: number
  render: (host: HTMLElement, api: ChildFormApi) => void
}

/**
 * **菜单栈的一层**（root 或级联子面板）。
 *
 * 为什么是栈而不是「单面板替换」：级联要保留父级上下文，Esc 能退一层；同一套栈在
 * 窄窗/触屏上**换一种呈现**（只显示最上面一层）就是原来的下钻，不需要第二套状态机。
 * 每层自带 rows/active/输入框/搜索闸门——子面板的搜索不应该改父面板的候选。
 */
interface MenuLevel {
  el: HTMLElement
  /** 行列表的滚动视口外壳：箭头与渐隐挂在它身上，只随列表区出现 */
  wrapEl: HTMLElement | null
  preview?: MenuPreview
  listEl: HTMLElement
  inputEl: HTMLInputElement | null
  rows: Row[]
  /** 未过滤的全部行（过滤必须从这里取，否则第二次搜索会搜「上一次的结果」） */
  allRows: Row[]
  active: number
  /** 当前高亮是不是指针停出来的：指针离开行时要把高亮全部收掉（键盘选中的保留） */
  pointerActive: boolean
  gate: QueryGate
  tabs: readonly MenuTab[] | null
  tabId: string | null
  tabsEl: HTMLElement | null
  child: MenuLevel | null
  parent: { level: MenuLevel; row: Row; rowEl: HTMLElement } | null
  /** 这一层的过滤：root 用调用方给的外部过滤；子面板为 `null` ⇒ 本地过滤 */
  onQuery: ((q: string) => void) | null
  /** 这一层自己的选中动作；缺省回落到根菜单的 `onPick` */
  onPick: ((row: Row, mods: PickMods) => void) | null
  /** 这一层选中后不关整张菜单（属性选择器等要接下一问的子层） */
  keepOpen: boolean
  /** 这一层是表单（无行）；按键交给表单自己，仅 Esc 退层 */
  form: boolean
  emptyText: string
  searchable: boolean
  width: number
  /** 紧凑单列表：不画分组标题，行内只留名称优先的单行排布 */
  compact: boolean
  /** 面板抬头（子面板＝父行标签）；行分组标题与它重复时只画一次 */
  title?: string
  headEl?: HTMLElement
  footEl?: HTMLElement
}

/** 子菜单行数超过它才给搜索框（几十行的语言单子靠滚动找名字太慢） */
const SUBMENU_SEARCH_MIN = 12
/** 悬停开子菜单的意图延迟 */
const HOVER_OPEN_MS = 120
/** 离开父行/子面板到收起之间的宽限（给斜向移动留时间） */
const HOVER_CLOSE_MS = 220
/** 级联最多叠几层（超过就走下钻呈现，避免横向铺满） */
const CASCADE_MAX_LEVELS = 4
/** 子面板的宽度：比 root 窄一档，让两张面板在常见窗口里并排得下 */
const SUBMENU_WIDTH = 360

/**
 * **菜单宽度的三档**（收成一张表，调用点只报档名）。
 *
 * 判据是「里面最长那一行是什么形状」，不是「这张面属于哪类组件」：
 * - `compact`（260）＝纯动作行（图标＋短动词＋可选键位）：对象菜单（页签/原子/卡头）
 * - `standard`（320）＝行带提示或长标签（语言名 15 字 ≈195px ＋图标与键位列，320 已含余量）
 * - `wide`（430）＝搜索面板（长标题与描述）；缺省仍是它，未声明的面不静默变窄
 *
 * 430 漏到一列短动作上会被读成「菜单坏了」——目录卡、页签菜单都踩过这一条。
 * 特殊几何（如贴按钮下拉 260/280 的既有声明）继续用数字，不必为了进表而进表。
 */
export const MENU_WIDTHS = { compact: 260, standard: 320, wide: 430 } as const
export type MenuWidthTier = keyof typeof MENU_WIDTHS
/** 块菜单与多选菜单共用的宽度（standard 档的旧名，保留给既有调用点） */
export const BLOCK_MENU_WIDTH = MENU_WIDTHS.standard

function resolveMenuWidth(w: number | MenuWidthTier | undefined): number {
  return typeof w === 'string' ? MENU_WIDTHS[w] : (w ?? MENU_WIDTHS.wide)
}

/** 一次打开型事件的分派身份：种类＋该事件的时间戳（同一事件内各 handler 的 `timeStamp` 相同） */
type OpenDispatch = { kind: 'pointerdown' | 'click' | 'contextmenu'; stamp: number }

/** 划选气泡的一次请求；手势期间暂存最新一份，松手后一次落位 */
interface SelectionBarOpts {
  rows: Row[]
  anchor: DOMRect | (() => DOMRect | null)
  activeMarks: Set<string>
  /** 当前展开的值轴（null ＝ 只画主条）；状态由装配层持有，气泡只负责画 */
  expandedAxis: ColorAxis | null
  /** 最近自定义色（设备态，与块脸/图标选择器同一份账本）：展开轴里的快捷段 */
  recentColors?: readonly string[]
  onPick: (row: Row) => void
}

export class Layers {
  /** 菜单栈：root 在 0，级联子面板依次追加；下钻呈现时祖先面板只是 hidden */
  private levels: MenuLevel[] = []
  private opts: MenuOpts | null = null
  private menuOverHost = false
  private hoverOpenTimer: ReturnType<typeof setTimeout> | null = null
  private hoverCloseTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * 开面板后的短暂悬停冷静期：面板可能正好出现在指针底下。
   * 冷静期**推迟**悬停意图，不丢弃它——被丢掉的那一次不会再有第二次 mouseenter 来重试。
   */
  private hoverSuppressedUntil = 0
  /** 刚收起子面板的那一行：只有它可能「面板在指针底下重新出现」，别的行照常开 */
  private hoverSuppressedRow: { id: string; until: number } | null = null
  private drawerEl: HTMLElement | null = null
  private toastEl: HTMLElement | null = null
  private popEl: HTMLElement | null = null
  /**
   * 信息浮层的锚点**取值函数**（不是矩形快照）。
   *
   * 见 `openPopover` 的说明：快照记不住自己指向谁，窗口一变／正文一滚它就失效。
   */
  private popAnchor: (() => DOMRect | null) | null = null
  /** 浮层内容尺寸监听：长高后重落位（见 openPopover） */
  private popResize: ResizeObserver | null = null
  /** 用户已亲手把浮层拖离锚点：跟随停摆，位置归用户，直到它自己关掉 */
  private popDetached = false
  /**
   * 这一层从锚点的哪一侧开。缺省 `below`（信息浮层的老形状）；
   * 窄容器（右槽）用 `left`——面板往主内容一侧开，不盖住被调的那一列。
   */
  private popPlacement: 'below' | 'left' | 'right' | 'over' = 'below'
  /** 菜单打开之前焦点在哪（关闭时归还；见 `ui/focus-return.ts`） */
  private menuFocus: FocusReturn | null = null
  /** 信息浮层打开之前焦点在哪（同上） */
  private popFocus: FocusReturn | null = null
  /**
   * 这个浮层是**宿主面**：从它里面开出的菜单住在它上面，开菜单不拆它。
   *
   * 判据是「这一层是不是一块常驻的工作面」——搜索浮层里住着一台真编辑器，右键块、
   * `#` 补全这些菜单是**在它内部做事**，不是换一个议题。按「瞬时面互斥」把它们一起
   * 拆掉，用户右键一下，整面结果与右边正在编辑的那一块就一起没了。
   * 普通信息浮层（视图选项、原子详情）仍按互斥处理：从它们里开菜单是换面。
   */
  private popHostsMenus = false
  /** 浮层水平对齐（默认贴锚点左缘；贴视口右侧的查找条用右缘） */
  private popAlign: 'left' | 'center' | 'right' = 'left'
  /** 非模态浮层：焦点回到页面时不拦页面按键（查找条与正文可以同时用） */
  private popPassThrough = false
  /**
   * 持续工作层（页内查找条）：与瞬时 popEl 分开持有自己的生命周期。
   * 瞬时层（菜单、抽屉等）开在上方但不拆它；关闭瞬时层时只关自己。
   */
  private toolEl: HTMLElement | null = null
  private toolAnchor: (() => DOMRect | null) | null = null
  private toolClose: (() => void) | null = null
  private toolResize: ResizeObserver | null = null
  private toolFocus: FocusReturn | null = null
  private toolFocusTarget: (() => HTMLElement | null) | null = null
  private toolPlacement: 'below' | 'left' | 'right' | 'over' = 'below'
  private toolAlign: 'left' | 'center' | 'right' = 'left'
  /**
   * 信息浮层关闭前的回调（宿主拆自己的人）。
   * 为什么挂在 Layers 而不是让调用方自己监听：浮层的关闭有一条又一条出口
   * （Esc／点外部／被另一个浮层顶掉／锚点消失），漏掉任何一条，宿主就漏拆。
   */
  private popClose: (() => void) | null = null
  /** 菜单/浮层的触发元素（`MenuOpts.trigger` 的去处；关闭时清掉） */
  private menuTrigger: Element | null = null
  /** 菜单的实时锚点求解（显式函数，或由触发元素＋快照偏移合成）；无则静态锚点 */
  private menuAnchorFn: (() => DOMRect | null) | null = null
  /** 菜单本次是否带锚点（非居中面板）：静态锚点滚轮时收起，避免钉在屏幕上 */
  private menuAnchored = false
  /** 打开那一帧浮层相对锚点的偏移：滚动时保持它，出屏由视口裁切、滚回自动复原 */
  private menuFollow: FollowOffset | null = null
  private subFollow = new WeakMap<HTMLElement, { anchor: Element; dx: number; dy: number }>()
  private popFollow: FollowOffset | null = null
  private toolFollow: FollowOffset | null = null
  private menuFallback: AnchorFallback | null = null
  private popFallback: AnchorFallback | null = null
  private toolFallback: AnchorFallback | null = null
  /** 触发的稳定 key（`MenuOpts.triggerKey` 的去处；正文行重渲染换节点时 toggle 靠它认） */
  private menuTriggerKey: string | null = null
  /**
   * 当前正在分派的打开型事件（document 捕获置位、同事件冒泡尾清除）与这张菜单打开时
   * 所在的那一次事件。判据只认「同一次事件」：按下里同步开的菜单不会被同一次按下的
   * 外点关闭自关，而隔了一次事件的点击就是新意图（触发元素在栈外，照常关）。
   */
  private dispatchKind: OpenDispatch | null = null
  private menuOpenedDuring: OpenDispatch | null = null
  /**
   * 本手势因栈外按下刚关掉这张菜单时留的令牌（触发元素＋key）：同一手势随后的
   * click/contextmenu 再拿同一触发调 `openMenu` 就是 toggle 关，吞掉重开；
   * 下一次按下在捕获阶段作废。它让「栈外必关」与「按钮再点＝关」同时成立，
   * 不需要给触发元素留终身豁免（那会让左键点回右键过的同一段文字永远不关）。
   */
  private closedByPointer: { el: Element | null; key: string | null } | null = null
  private popTriggerEl: HTMLElement | null = null
  private popTriggerKey: string | undefined = undefined
  /** 抽屉打开之前焦点在哪（同上） */
  private drawerFocus: FocusReturn | null = null
  /**
   * 抽屉关闭前的回调（宿主拆自己的人，与信息浮层的 `popClose` 同一条理由）。
   * 抽屉的出口有好几条（✕／Esc／点外／钉住的块被删），宿主靠轮询 store 变更清状态，
   * 漏掉的那条就留一份指着已摘 DOM 的状态；改由这里在关闭那一刻统一通知。
   */
  private drawerCloseCb: (() => void) | null = null
  /** 这一张抽屉是从**宿主面**里开出来的（压着宿主；Esc 先收它，见构造器里的 Esc 分层） */
  private drawerOverHost = false
  /** 确认框（背板 ＋ 盒子）；打开之前的焦点同上 */
  private confirmEl: HTMLElement | null = null
  private confirmFocus: FocusReturn | null = null
  private confirmCancel: (() => void) | null = null
  /** 临时模态（图内文字面板等）：参与统一 Esc 分层，不自建 document/window 监听 */
  private escTraps: Array<() => void> = []
  /** 划选气泡（顶部工具栏作废后的落点，2026-10-19）*/
  private selEl: HTMLElement | null = null
  private unbindSelectionBar?: () => void
  /** 这一条气泡归哪个面（编辑器／阅读面）；关闭只关自己那条 */
  private readonly selOwner = new SelectionBarOwner()
  /** 正在划选（指针按下 / 选择键按住）：只暂存请求，松开才落位 */
  private selPointerDown = false
  private selKeyGesture = false
  private selPending: { owner: string; opts: SelectionBarOpts } | null = null
  /**
   * 一次「选中行 → 同步开下一问」的窗口（见 `pickActive`）。
   * 窗口里开的菜单是下钻，不重播入场动画。
   */
  private picking = false
  /**
   * **菜单打开的代次**（只增）。异步把行算回来的调用方（候选要从库里读）在开菜单时
   * 记下它，回来时发现代次变了（用户换了面／又开了一张）就不该往别人的菜单里塞行。
   * 判据只有一处递增点：每次 `openMenu` 与 `closeMenu` 都算新的一代会话。
   */
  private menuGeneration = 0
  open = false

  // 不用参数属性（`constructor(private isMac)`）：node --test 的 strip-only 模式不认，
  // 这条 import 链现在被 node 测试引用（command-surface 的图标闭集断言）；同款先例见 `when.ts`。
  private isMac: () => boolean

  constructor(isMac: () => boolean) {
    this.isMac = isMac
    this.bindSelectionGesture()
    /**
     * 打开型事件的分派身份：捕获先置位（目标 handler 里调 `openMenu` 时能认出是哪一次
     * 事件开的），同事件的 document 冒泡尾清除（清除监听注册在下方关闭 handler 之后，
     * 保证它跑在关闭判据之后）。按下同时作废上一手势的 toggle 令牌。
     */
    document.addEventListener('mousedown', (e) => {
      this.dispatchKind = { kind: 'pointerdown', stamp: e.timeStamp }
      this.closedByPointer = null
    }, true)
    document.addEventListener('click', (e) => {
      this.dispatchKind = { kind: 'click', stamp: e.timeStamp }
    }, true)
    document.addEventListener('contextmenu', (e) => {
      this.dispatchKind = { kind: 'contextmenu', stamp: e.timeStamp }
    }, true)
    document.addEventListener(
      'keydown',
      (e) => {
        if (!this.open) return
        const ke = e as KeyboardEvent
        /**
         * 表单层里输入框的按键归表单：只让 Esc 退层；否则 ↵/方向键会被菜单
         * 当成选行吞掉，输入框永远提交不了。判据是「落点在表单层内」，
         * 不是「焦点在不在某个 input」——表单里还有 select/button。
         */
        const top = this.topLevel()
        if (top?.form && ke.key !== 'Escape' && ke.target instanceof Node && top.el.contains(ke.target)) return
        const action = menuKeyAction(ke)
        // 组合期一律不接（`↵` 是在确认候选，不是在选行）；认不出的键交给别人
        if (action === 'ignore') return
        if (action === 'pass') {
          /**
           * **数字快捷**（选择器类菜单的一等公民）：行上明示了数字 `keyHint` 且本层不可搜索
           * 时，数字键直接选中那一行。不可搜索是硬条件——可搜索菜单里数字是过滤词，
           * 在那儿抢数字等于吞输入。没有行明示数字 ⇒ 照常放行（键归编辑器）。
           */
          if (
            top !== null &&
            !top.searchable &&
            !ke.isComposing &&
            !ke.metaKey &&
            !ke.ctrlKey &&
            !ke.altKey &&
            /^[1-9]$/.test(ke.key)
          ) {
            const idx = top.rows.findIndex((r) => !r.disabled && r.keyHint === ke.key)
            if (idx >= 0) {
              ke.preventDefault()
              ke.stopPropagation()
              top.active = idx
              this.pickActive({ altKey: false, metaKey: false, ctrlKey: false, shiftKey: false })
            }
          }
          return
        }
        ke.preventDefault()
        ke.stopPropagation()
        if (action === 'pick') {
          // 修饰键必须传出去：同一个对象按 ⌘/⌥ 是不同的落点（⌘Enter 已归「切换待办」，
          // 所以浮层这里不替它编语义，只如实上报按了什么）
          this.pickActive({ altKey: ke.altKey, metaKey: ke.metaKey, ctrlKey: ke.ctrlKey, shiftKey: ke.shiftKey })
          return
        }
        if (action === 'close') {
          // 级联里 Esc 退一层：子面板在就回父层，已在 root 才整关
          this.closeTop()
          return
        }
        this.move(action === 'up' || action === 'tab-prev' ? -1 : 1)
      },
      true,
    )
    document.addEventListener('mousedown', (e) => {
      if (!this.open) return
      const t = e.target as Node
      // 级联的每一层都是「里面」：点在任一子面板上不关
      if (this.levels.some((l) => l.el.contains(t))) return
      /**
       * 按住**宿主面**里的别处（另一个结果行、预览的空白）＝换一件事 ⇒ 菜单该收起。
       * 宿主面不随菜单一起拆（见 `openMenu`），所以它此刻还在文档里 —— 不能因为
       * 「在浮层里」就放过，否则菜单会一直挂着，用户点下一处时还挡着。
       * 普通信息浮层维持老口径（它们通常就是菜单的触发处，点回去不关）。
       */
      if (this.popEl?.contains(t) && !this.popHostsMenus) return
      /**
       * **点任何栈外都关**（含正文块行与触发元素）：菜单是一次性动作面板，判据只有
       * 「落点在不在栈里」一格，触发元素几何上就在栈外——给它终身豁免等于在正文上挖
       * 一块关不掉的死区（左键点回右键过的同一段文字不关；放过 `.blk` 时整屏正文都如此，
       * 只能靠 Esc）。合法的时序例外只有两笔：①这张菜单是被**这一次**按下开的
       * （同一次事件不自开自关，判据是事件时间戳而不是墙钟）；②关它时留一枚令牌，
       * 同一手势随后的 click/contextmenu 再拿同一触发调 openMenu 就是 toggle 关，
       * 由 openMenu 吞掉（按钮再点关、同块再右键关都走这一笔，不靠豁免保命）。
       */
      if (this.menuOpenedDuring?.kind === 'pointerdown' && this.menuOpenedDuring.stamp === e.timeStamp) return
      const token = { el: this.menuTrigger, key: this.menuTriggerKey }
      this.closeMenu()
      if (token.el || token.key) this.closedByPointer = token
    })
    // 分派身份的冒泡尾清除（必须注册在关闭 handler 之后：同事件的关闭判据先读，读完再清）
    document.addEventListener('mousedown', () => { this.dispatchKind = null })
    document.addEventListener('click', () => { this.dispatchKind = null })
    document.addEventListener('contextmenu', () => { this.dispatchKind = null })
    /**
     * 气泡/抽屉的 `Esc`：它们里面是表单，按键不归键位表（`layerOpen` 已把它们算作覆盖层），
     * 所以关闭动作只能由覆盖层自己接。菜单的 `Esc` 仍走上面那段。
     *
     * 捕获里**只先放行可编辑控件**（草稿归控件，见 `onCommitKeys.canCancel`）：控件没接的 Esc
     * 由下面的冒泡兜底收层。否则关层时的焦点归还会把输入 blur-commit 写进库（Esc 变成保存）。
     */
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return
        /**
         * **分层**：菜单在最上面，`Esc` 先归它（上面的菜单分支已经 `preventDefault`）。
         * `stopPropagation()` 挡不住**同一个 document 上的后一个监听器**，所以这里要显式
         * 认「这一发 Esc 已经被菜单吃掉」——否则一次 Esc 会把菜单和底下的浮层一起关掉。
         */
        if (e.defaultPrevented) return
        const editableLayer =
          this.confirmEl || this.escTraps.length > 0
            ? null
            : this.drawerEl && this.drawerOverHost
              ? this.drawerEl
              : this.popEl ?? this.drawerEl ?? this.toolEl
        if (
          editableLayer !== null &&
          e.target instanceof HTMLElement &&
          editableLayer.contains(e.target) &&
          (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target.isContentEditable)
        ) {
          return
        }
        if (!this.closeTopEscLayer()) return
        e.preventDefault()
        e.stopPropagation()
      },
      true,
    )
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (!this.closeTopEscLayer()) return
      e.preventDefault()
    })
  }

  /** 收最上面那一层；没有可收的返回 false */
  private closeTopEscLayer(): boolean {
    if (topOverlayRoot()?.classList.contains('surface')) return false
    if (this.confirmEl) {
      this.closeConfirm()
      return true
    }
    const trap = this.escTraps[this.escTraps.length - 1]
    if (trap) {
      trap()
      return true
    }
    /**
     * **宿主面上的抽屉压着宿主**：这时视觉上最上面的是抽屉（Esc 先收它）；
     * 普通抽屉在下、浮层在上（抽屉开在浮层之前的常态），照旧先收浮层 ——
     * 判据是**视觉层级**，不是打开的先后。
     */
    if (this.drawerEl && this.drawerOverHost) {
      this.closeDrawer()
      return true
    }
    if (this.popEl) {
      this.closePopover()
      return true
    }
    if (this.drawerEl) {
      this.closeDrawer()
      return true
    }
    if (this.toolEl) {
      this.closeToolPopover()
      return true
    }
    return false
  }

  /**
   * 让独立模态参与统一的 `Esc` 分层：后注册者在最上面；返回解除函数。
   * 只在 Layers 的捕获监听里派发，调用方不要再自挂 document/window 键盘监听。
   */
  captureEscape(close: () => void): () => void {
    this.escTraps.push(close)
    let released = false
    return () => {
      if (released) return
      released = true
      const i = this.escTraps.lastIndexOf(close)
      if (i >= 0) this.escTraps.splice(i, 1)
    }
  }

  /* ------------------------------------------------------------ 菜单 */

  openMenu(o: MenuOpts): void {
    /**
     * **同一触发再触发一次＝收起**（toggle）。判据收在这里而不是散在各入口：
     * 入口只报「我是谁」，开还是收是浮层自己的状态。认元素（按钮）或稳定 key
     * （正文行会被重渲染换节点，只认元素会断成「关了又开」）任一命中。
     */
    const sameTrigger =
      (o.trigger !== undefined && this.menuTrigger === o.trigger) ||
      (o.triggerKey !== undefined && this.menuTriggerKey === o.triggerKey)
    if (this.open && sameTrigger) {
      this.closeMenu()
      return
    }
    /**
     * 本手势刚因栈外按下关过同一触发（令牌在关闭 handler 留下）：这次再调进来
     * （按钮的 click／同块的 contextmenu）就是 toggle 关，直接吞掉重开——
     * 否则「外点必关」会把按钮的再点一次读成「关了又开」，看起来像点了没反应。
     * 不命中即作废照常开新面（外点关掉的与这次打开的 trigger 不是同一个）。
     */
    if (this.closedByPointer) {
      const token = this.closedByPointer
      this.closedByPointer = null
      if (
        (o.trigger !== undefined && token.el === o.trigger) ||
        (o.triggerKey !== undefined && token.key === o.triggerKey)
      ) {
        return
      }
    }
    this.closeMenu(false)
    this.menuGeneration++
    /**
     * **宿主面上的菜单**：浮层声明了 `hostsMenus`（搜索面这种常驻工作面）⇒ 菜单是
     * 在它内部做事，宿主留着，菜单住到它上面（`.layer-over-host` 抬高一层）。
     * 不这么分的后果是「右键一下，整面结果先没了」——那时菜单虽然开出来，命令的落点
     * 也已经随宿主一起拆掉，改的是别的一块（或什么都没改）。
     *
     * 抽屉同理：属性抽屉里点一个选项值，取值菜单是**在这一格里选值**，抽屉必须留着
     * （关掉抽屉＝关掉那个值的上下文）。抽屉的 z-index 比菜单高，所以菜单还要
     * 抬到 `over-host` 那一层，否则菜单开在抽屉底下——看起来像「点了没反应」。
     *
     * 其余情况维持**瞬时面互斥**：菜单与信息浮层同屏只留最后打开的那一个。
     * 两层各有各的 z（浮层 70 > 菜单 60），同时开着时新打开的那一层反而被旧的盖住：
     * 「编辑默认」从视图选项浮层里开子块属性选择器，结果选择器在浮层 **下面**，
     * 看起来灰着、按了也没反应。替换而不是叠放，理由与「菜单是一次性动作面板」同一条：
     * 用户点第二下是要换面，不是要在旧面上再叠一张。
     */
    const overPopover = this.popEl !== null && this.popHostsMenus
    const overDrawer = this.drawerEl !== null
    const hostFace = overPopover || overDrawer
    if (!hostFace) this.closePopover()
    /**
     * 浮面（hover 预览）的层级在普通菜单之上；浮面活着时再开的菜单要反过来盖住它；
     * 持续工作层（查找条）也在菜单之下，菜单要开在它上面。
     * 所以按「宿主面」抬到 `--ui-z-over-host`。普通信息浮层仍按瞬时面互斥先关掉。
     */
    const overHost = hostFace || this.toolEl !== null || anySurfaceOpen()
    /** 下钻（见 `pickActive`）：这次开的是同一张面换题，不重播入场 */
    const replacing = this.picking
    this.menuTrigger = o.trigger ?? null
    this.menuTriggerKey = o.triggerKey ?? null
    this.menuOpenedDuring = this.dispatchKind ? { ...this.dispatchKind } : null
    /**
     * **焦点归还**：菜单会抢焦点（搜索框要能打字），关掉之后必须还回去。
     * 不还的后果见 `ui/focus-return.ts`：关掉后打字一个字符都进不去，且不报错。
     */
    this.menuFocus = captureFocus()
    this.opts = o
    this.menuOverHost = overHost
    // 新面板可能正好出现在指针底下：给悬停一个短暂的冷静期（点击/Enter 不受限）
    this.hoverSuppressedUntil = Date.now() + 150
    this.hoverSuppressedRow = null
    const width = resolveMenuWidth(o.width)
    const tabs = o.tabs && o.tabs.length > 0 ? o.tabs : null
    const tabId = tabs ? (tabs.find((t) => t.id === o.initialTab)?.id ?? tabs[0]!.id) : null
    const rows = tabs ? tabs.find((t) => t.id === tabId)!.rows : (o.rows ?? [])
    const root = this.makeLevel({
      rows,
      tabs,
      tabId,
      title: o.title,
      searchable: o.searchable !== false,
      onQuery: o.onQuery ?? null,
      emptyText: o.emptyText ?? t('ui.search.empty'),
      width,
      parent: null,
      overHost,
      sub: false,
      footer: o.footer,
      blockStamps: o.blockStamps,
      compact: o.layout === 'compact',
      retrievalPreview: o.retrievalPreview,
      fitViewport: o.fitViewport === true,
      initialQuery: o.initialQuery,
      animate: !replacing,
      placeholder: o.placeholder,
      panel: o.panel === true,
    })
    this.levels = [root]
    this.open = true
    // drag 区在事件层吞掉 mousedown：菜单开着时让出顶栏，点它才能走到栈外关闭判据
    document.body.dataset.menuOpen = '1'
    const rawAnchor = o.anchor
    const triggered = o.trigger && o.trigger.isConnected ? o.trigger : null
    const triggerRect = triggered ? triggered.getBoundingClientRect() : null
    const snapshot = rawAnchor !== null && typeof rawAnchor !== 'function' ? rawAnchor : null
    let anchorFn: (() => DOMRect | null) | null = null
    if (typeof rawAnchor === 'function') anchorFn = rawAnchor
    else if (snapshot !== null && triggered && triggerRect) {
      anchorFn = () => {
        if (!triggered.isConnected) return null
        const r = triggered.getBoundingClientRect()
        return new DOMRect(
          r.left + (snapshot.left - triggerRect.left),
          r.top + (snapshot.top - triggerRect.top),
          snapshot.width,
          snapshot.height,
        )
      }
    }
    this.menuAnchored = rawAnchor !== null
    this.menuAnchorFn = anchorFn
    const menuAnchor = typeof rawAnchor === 'function' ? rawAnchor() : rawAnchor
    if (this.menuAnchored && !menuAnchor) {
      this.closeMenu(false)
      return
    }
    this.place(root.el, menuAnchor)
    this.menuFollow = this.offsetOf(root.el, menuAnchor)
    this.menuFallback = this.beginAnchorFallback(menuAnchor, triggered)
    window.addEventListener('scroll', this.onMenuScroll, true)
    window.addEventListener('resize', this.onMenuScroll)
    if (root.searchable && o.focusSearch !== false && root.inputEl) {
      const input = root.inputEl
      requestAnimationFrame(() => {
        input.focus()
        if (o.initialQuery) input.select()
      })
    }
  }

  /**
   * 当前菜单的代次（异步算行的调用方据此判断「我回来时还是不是那张菜单」）。
   * 取一次、回来再比一次；不相等就什么都不做。
   */
  generation(): number {
    return this.menuGeneration
  }

  /**
   * 斜杠菜单：编辑器里继续打字 ⇒ 只更新行，不重建、不抢焦点。
   * `resetActive`：整批换成另一张清单（如切到「完整菜单（旧版）」）时回到第一项，
   * 不沿用上一张清单的高亮下标。
   */
  setRows(rows: Row[], query?: string, resetActive = false): void {
    const root = this.levels[0]
    if (!this.open || !root) return
    root.allRows = rows
    root.rows = rows
    const at = resetActive ? 0 : Math.min(root.active, Math.max(0, rows.length - 1))
    root.active = rows[at] && !rows[at]!.disabled ? at : firstEnabledIndex(rows)
    root.pointerActive = false
    if (query !== undefined && root.inputEl) root.inputEl.value = query
    this.renderRows(root)
  }

  /**
   * 异步回填行：按 `Row.id` 锤住当前高亮项（键盘/悬停选中的那一行），
   * 新页行插到前面或重排也不换选中对象；旧行不在了才退回既有下标规则。
   */
  setRowsPreservingActive(rows: Row[], query?: string): void {
    const root = this.levels[0]
    if (!this.open || !root) return
    const activeId = root.rows[root.active]?.id
    const kept = activeId === undefined ? -1 : rows.findIndex((r) => r.id === activeId)
    root.allRows = rows
    root.rows = rows
    const at = kept >= 0 ? kept : Math.min(root.active, Math.max(0, rows.length - 1))
    root.active = rows[at] && !rows[at]!.disabled ? at : firstEnabledIndex(rows)
    root.pointerActive = false
    if (query !== undefined && root.inputEl) root.inputEl.value = query
    this.renderRows(root)
  }

  /** 换空态文案（搜索框用：没输入时说「输入关键词」，输入了没命中才说「没有匹配项」）。
   * 只改文案、不重排已有行；列表为空时立刻重画一次。
   */
  setEmptyText(text: string): void {
    const root = this.levels[0]
    if (!root) return
    root.emptyText = text
    if (root.rows.length === 0) this.renderRows(root)
  }

  /** 动态更新根菜单抬头（如 `#` 与 `##` 模式切换） */
  setTitle(title: string | undefined): void {
    const root = this.levels[0]
    if (!this.open || !root) return
    root.title = title
    if (!title) {
      root.headEl?.remove()
      root.headEl = undefined
      this.syncScrollHints(root)
      return
    }
    if (!root.headEl) {
      const head = document.createElement('div')
      head.className = 'layer-head'
      root.el.prepend(head)
      root.headEl = head
    }
    root.headEl.textContent = title
    this.syncScrollHints(root)
  }

  /** 动态更新根菜单页脚（如截断总量提示；传 `undefined` 收起） */
  setFooter(text: string | undefined): void {
    const root = this.levels[0]
    if (!this.open || !root) return
    if (!text) {
      root.footEl?.remove()
      root.footEl = undefined
      this.syncScrollHints(root)
      return
    }
    if (!root.footEl) {
      const foot = document.createElement('div')
      foot.className = root.el.classList.contains('layer-compact') ? 'layer-foot ui-ellipsis' : 'layer-foot'
      root.el.appendChild(foot)
      root.footEl = foot
    }
    root.footEl.textContent = text
    this.syncScrollHints(root)
  }

  /**
   * 建一层菜单面板（root 或级联子面板）：每层自带行、输入框与搜索闸门。
   *
   * 子面板没有 footer、没有外部过滤；搜索按行数自己决定（几十行的语言单子靠滚动找
   * 名字太慢，短子菜单也不平白多一个输入框）。
   */
  private makeLevel(o: {
    rows: Row[]
    tabs?: readonly MenuTab[] | null
    tabId?: string | null
    title?: string
    searchable: boolean
    onQuery: ((q: string) => void) | null
    /** 这一层自己的选中动作；缺省回落到根菜单的 onPick */
    onPick?: ((row: Row, mods: PickMods) => void) | null
    keepOpen?: boolean
    /** 表单层：无行，body 自己画；按键交给表单（仅 Esc 退层） */
    form?: boolean
    body?: (host: HTMLElement, api: ChildFormApi) => void
    emptyText: string
    width: number
    parent: MenuLevel['parent']
    overHost: boolean
    sub: boolean
    footer?: string
    blockStamps?: MenuOpts['blockStamps']
    compact?: boolean
    retrievalPreview?: MenuOpts['retrievalPreview']
    fitViewport?: boolean
    initialQuery?: string
    animate?: boolean
    placeholder?: string
    /** 独立面板（命令面板）：带微缩进场，与锚定菜单的「即时出现」分家（见 CSS `.layer-panel`） */
    panel?: boolean
  }): MenuLevel {
    /**
     * 浮面可能在菜单打开之后才起来（普通菜单 60 → 浮面 61）：后续子层打开时把整栈抬到
     * 宿主档，后开的层才盖得住浮面；同一张菜单里所有层一起抬，不出现父层被盖、子层浮在上面。
     */
    if (o.sub) this.promoteMenuOverSurface()
    const box = document.createElement('div')
    box.className = o.sub ? 'layer layer-sub' : 'layer'
    if (o.panel) box.classList.add('layer-panel')
    if (o.form) box.classList.add('layer-form')
    if (o.compact) box.classList.add('layer-compact')
    if (o.retrievalPreview) box.classList.add('layer-retrieval')
    if (o.fitViewport) box.classList.add('layer-fit')
    if (o.overHost || this.menuOverHost) box.classList.add('layer-over-host')
    if (o.tabs && o.tabs.length > 0) box.classList.add('layer-tabbed')
    box.setAttribute('role', 'dialog')
    box.style.width = CSS.px(o.width).toString()
    let headEl: HTMLElement | undefined
    if (o.title) {
      headEl = document.createElement('div')
      headEl.className = 'layer-head'
      headEl.textContent = o.title
      box.appendChild(headEl)
    }
    let input: HTMLInputElement | null = null
    if (o.searchable && !o.form) {
      input = document.createElement('input')
      input.className = 'layer-input'
      input.placeholder = o.placeholder ?? t('ui.search.placeholder')
      input.spellcheck = false
      if (o.initialQuery !== undefined) input.value = o.initialQuery
      box.appendChild(input)
    }
    let tabsEl: HTMLElement | null = null
    if (o.tabs && o.tabs.length > 0) {
      tabsEl = document.createElement('div')
      tabsEl.className = 'layer-tabs'
      tabsEl.setAttribute('role', 'tablist')
      for (const tab of o.tabs) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'layer-tab'
        btn.dataset.tabId = tab.id
        btn.setAttribute('role', 'tab')
        btn.textContent = tab.label
        tabsEl.appendChild(btn)
      }
      box.appendChild(tabsEl)
    }
    const list = document.createElement('div')
    list.className = o.form ? 'layer-form-body' : 'layer-list'
    if (!o.form) list.setAttribute('role', 'listbox')
    // 没搜索框的子面板要能把键盘焦点收进来（防止打字漏回编辑器）
    list.tabIndex = -1
    let wrapEl: HTMLElement | null = null
    let retrievalBody: HTMLElement | null = null
    if (o.form) {
      box.appendChild(list)
    } else {
      wrapEl = document.createElement('div')
      wrapEl.className = 'layer-list-wrap'
      wrapEl.appendChild(list)
      if (o.retrievalPreview) {
        retrievalBody = document.createElement('div')
        retrievalBody.className = 'layer-retrieval-body'
        retrievalBody.appendChild(wrapEl)
        box.appendChild(retrievalBody)
      } else box.appendChild(wrapEl)
    }
    let footEl: HTMLElement | undefined
    if (o.footer) {
      footEl = document.createElement('div')
      footEl.className = o.compact ? 'layer-foot ui-ellipsis' : 'layer-foot'
      footEl.textContent = o.footer
      box.appendChild(footEl)
    }
    if (o.blockStamps?.length) {
      const stamps = document.createElement('div')
      stamps.className = 'layer-block-stamps'
      for (const row of o.blockStamps) {
        const line = document.createElement('div')
        line.className = 'layer-block-stamp'
        line.dataset.blockStamp = row.field
        const label = document.createElement('span')
        label.textContent = row.label
        const value = document.createElement('span')
        value.className = 'layer-block-stamp-value'
        value.textContent = row.value
        line.append(label, value)
        stamps.appendChild(line)
      }
      box.appendChild(stamps)
    }
    const level: MenuLevel = {
      el: box,
      wrapEl,
      listEl: list,
      inputEl: input,
      rows: o.rows,
      allRows: o.rows,
      active: firstEnabledIndex(o.rows),
      pointerActive: false,
      gate: new QueryGate(),
      tabs: o.tabs && o.tabs.length > 0 ? o.tabs : null,
      tabId: o.tabId ?? (o.tabs?.[0]?.id ?? null),
      tabsEl,
      child: null,
      parent: o.parent,
      onQuery: o.onQuery,
      onPick: o.onPick ?? null,
      keepOpen: o.keepOpen === true,
      form: o.form === true,
      emptyText: o.emptyText,
      searchable: o.searchable,
      width: o.width,
      compact: o.compact === true,
      ...(o.title !== undefined ? { title: o.title } : {}),
      ...(headEl ? { headEl } : {}),
      ...(footEl ? { footEl } : {}),
    }
    if (tabsEl && level.tabs) {
      this.syncTabs(level)
      for (const btn of tabsEl.querySelectorAll<HTMLElement>('.layer-tab')) {
        const id = btn.dataset.tabId ?? ''
        btn.addEventListener('click', () => this.switchTab(level, id))
        btn.addEventListener('keydown', (e) => {
          if (!level.tabs || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
          e.preventDefault()
          e.stopPropagation()
          const i = level.tabs.findIndex((t) => t.id === level.tabId)
          const next = level.tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + level.tabs.length) % level.tabs.length]!
          this.switchTab(level, next.id)
          tabsEl.querySelector<HTMLElement>(`.layer-tab[data-tab-id="${CSS.escape(next.id)}"]`)?.focus()
        })
      }
    }
    if (input) {
      const el = input
      // 组合期的输入法中间态不重建候选；组合结束只发一次（与随后的同值 input 合并）
      el.addEventListener('compositionstart', () => level.gate.compositionStart())
      el.addEventListener('compositionend', () => {
        if (level.gate.compositionEnd(el.value)) this.applyQuery(level, el.value)
      })
      el.addEventListener('input', () => {
        if (level.gate.input(el.value)) this.applyQuery(level, el.value)
      })
      el.addEventListener('keydown', (e) => e.stopPropagation())
    }
    /**
     * 悬停收起只认「离开这一层」：指针从父层移进子层时父层会先 leave，子层的 enter
     * 立刻把宽限撤掉（斜向移动的滑轨不需要安全三角那么重）。
     */
    box.addEventListener('mouseenter', () => this.clearHoverTimers())
    box.addEventListener('mouseleave', () => this.onPanelLeave(level))
    if (wrapEl) list.addEventListener('scroll', () => this.syncScrollHints(level), { passive: true })
    if (o.animate === false) box.style.animation = 'none'
    document.body.appendChild(box)
    registerOverlayRoot(box)
    if (retrievalBody && o.retrievalPreview) level.preview = o.retrievalPreview(retrievalBody)
    if (level.form) {
      const parent = level.parent?.level ?? null
      const api: ChildFormApi = {
        close: () => {
          if (!parent) return
          this.closeChild(parent)
          this.focusLevel(parent)
        },
        closeAll: () => this.closeMenu(),
      }
      o.body?.(list, api)
    } else {
      this.renderRows(level)
    }
    return level
  }

  /** 浮面活着而菜单还在普通档时，把整张菜单栈抬到宿主档（幂等） */
  private promoteMenuOverSurface(): void {
    if (this.menuOverHost || !anySurfaceOpen()) return
    this.menuOverHost = true
    for (const l of this.levels) l.el.classList.add('layer-over-host')
  }

  /** 这一行会不会开下一层（绑定前缀、动态 children，或 onActivate 声明的子层入口） */
  private hasChildren(row: Row): boolean {
    return (row.children?.length ?? 0) > 0 || row.submenu !== undefined || row.opensChild === true
  }

  private childrenOf(row: Row): Row[] {
    if (row.children !== undefined) return row.children
    if (!row.submenu) return []
    return this.opts?.resolveSubmenu?.(row) ?? []
  }

  private applyQuery(level: MenuLevel, q: string): void {
    if (level.onQuery) {
      level.onQuery(q)
      return
    }
    level.rows = this.filteredRows(level, q)
    level.active = firstEnabledIndex(level.rows)
    level.pointerActive = false
    this.renderRows(level)
  }

  private filteredRows(level: MenuLevel, q: string): Row[] {
    const s = q.trim().toLowerCase()
    // 词法与全站候选面同一份（多词 AND，每词在任一字段里字面或发音成立）：整串子串会让
    // 「项目 计」在任何内置过滤菜单上假零结果；`search` 是不显示的搜索名（别名）。
    return s === ''
      ? level.allRows
      : level.allRows.filter((r) => fieldsTermsMatch([r.label, r.hint ?? '', r.command ?? '', r.search ?? ''], q))
  }

  /** 切同一张菜单里的页签：换行集但不换面，搜索词照旧过滤新行集 */
  private switchTab(level: MenuLevel, id: string): void {
    if (!level.tabs || level.tabId === id) return
    const tab = level.tabs.find((t) => t.id === id)
    if (!tab) return
    level.tabId = id
    level.allRows = tab.rows
    level.rows = this.filteredRows(level, level.inputEl?.value ?? '')
    level.active = firstEnabledIndex(level.rows)
    level.pointerActive = false
    this.syncTabs(level)
    this.renderRows(level)
  }

  private syncTabs(level: MenuLevel): void {
    if (!level.tabsEl) return
    for (const btn of level.tabsEl.querySelectorAll<HTMLElement>('.layer-tab')) {
      const on = btn.dataset.tabId === level.tabId
      if (on) btn.dataset.active = '1'
      else delete btn.dataset.active
      btn.setAttribute('aria-selected', on ? 'true' : 'false')
      btn.tabIndex = on ? 0 : -1
    }
  }

  private renderRows(level: MenuLevel): void {
    level.listEl.textContent = ''
    if (level.rows.length === 0) {
      const d = document.createElement('div')
      d.className = 'layer-empty'
      const tab = level.tabs?.find((t) => t.id === level.tabId)
      const query = level.inputEl?.value.trim() ?? ''
      const titleText = query === '' && tab?.emptyText !== undefined ? tab.emptyText : level.emptyText
      const hintText = query === '' && tab?.emptyHint !== undefined ? tab.emptyHint : t('ui.empty.tryAnother')
      const title = document.createElement('span')
      title.className = 'layer-empty-title'
      title.textContent = titleText
      d.append(title)
      if (hintText !== '') {
        const hint = document.createElement('span')
        hint.className = 'layer-empty-hint'
        hint.textContent = hintText
        d.append(hint)
      }
      level.listEl.appendChild(d)
      this.layoutRetrieval(level)
      return
    }
    let lastGroup = ''
    // 子面板的抬头已经是这一组的名字（`title: row.label`）：第一组再画一遍就是同一句话两次。
    // 多组子菜单仍保留分隔（图片尺寸／对齐这类），只吞掉与抬头重复的那一次。
    let firstGroupSeen = false
    // 「打开」组里第一行就叫「打开」：标题没说新东西，整张菜单改画分隔线（字留给读屏）
    level.listEl.toggleAttribute('data-ruled', level.rows.some((r) => r.label === groupTitle(r.group)))
    level.rows.forEach((r, i) => {
      if (!level.compact) {
        const g = groupTitle(r.group)
        if (g && g !== lastGroup) {
          lastGroup = g
          const repeatOfTitle = !firstGroupSeen && level.title !== undefined && g === level.title
          firstGroupSeen = true
          if (!repeatOfTitle) {
            const h = document.createElement('div')
            h.className = 'layer-group'
            h.textContent = g
            level.listEl.appendChild(h)
          }
        }
      }
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'layer-item'
      item.dataset.index = String(i)
      item.dataset.id = r.id
      if (i === level.active) item.dataset.active = '1'
      if (r.selected) {
        item.dataset.selected = '1'
        item.setAttribute('aria-current', 'true')
      }
      if (r.disabled) item.disabled = true
      if (r.danger) item.dataset.danger = '1'
      const ico = document.createElement('span')
      ico.className = 'layer-ico'
      // 三档：有图标 → 画；**空串 → 空白但占位**（候选行的普通块——页/块的区分
      // 由有图标/无图标承载，塞个图形就把区分抹了）；缺省 → `·` 占位（命令行，
      // 不硬塞一个图标免得每行都长一样）
      if (r.icon) {
        renderIcon(ico, r.icon, 'circle-help')
        if (r.iconColor) ico.style.setProperty('--value-c', r.iconColor)
      } else if (r.icon !== undefined) { /* 空白但占位 */ }
      else ico.textContent = '·'
      const label = document.createElement('span')
      // 有 tip 时标签不占满剩余宽：ⓘ 贴在决定名后；占满会把它顶到状态列旁
      label.className = r.tip ? 'layer-label ui-ellipsis' : 'layer-label ui-ellipsis ui-ellipsis-grow'
      if (r.parts && r.parts.length > 0) {
        for (const p of r.parts) {
          if (p.mark === true) {
            const mark = document.createElement('mark')
            mark.textContent = p.text
            label.appendChild(mark)
          } else {
            label.appendChild(document.createTextNode(p.text))
          }
        }
      } else {
        label.textContent = r.label
      }
      const hint = document.createElement('span')
      hint.className = 'layer-hint ui-ellipsis'
      // 右列不放命令名：机器名是给搜索召回的（title+name+keywords 进过滤），不是给眼睛的。
      // 「没有 hint」就留空——回落成 `r.command` 会让整列挂同一串 `core.*`（上一轮否掉的噪声）。
      hint.textContent = r.hint ?? ''
      if (r.sourcePath) {
        const body = document.createElement('span')
        body.className = 'layer-result-body'
        const path = document.createElement('span')
        path.className = 'layer-source-path ui-ellipsis'
        path.textContent = r.sourcePath
        path.title = r.sourcePath
        body.append(path, label)
        item.append(ico, body)
        item.dataset.sourcePath = '1'
      } else {
        item.append(ico, label)
      }
      if (r.tip) item.append(sectionInfo(r.tip))
      item.append(hint)
      if (r.keyHint) {
        const key = document.createElement('span')
        key.className = 'layer-key'
        key.textContent = r.keyHint
        item.appendChild(key)
      }
      if (this.hasChildren(r) || r.chevron === true) {
        // 会开下一层：行尾一枚箭头（别让用户点了才发现还有一层）
        if (this.hasChildren(r)) {
          item.setAttribute('aria-haspopup', 'menu')
          item.setAttribute('aria-expanded', 'false')
        }
        const chev = document.createElement('span')
        chev.className = 'layer-chev'
        chev.textContent = '›'
        chev.setAttribute('aria-hidden', 'true')
        item.appendChild(chev)
      }
      item.addEventListener('mouseenter', () => {
        if (r.disabled) return
        this.clearHoverTimers()
        level.active = i
        level.pointerActive = true
        this.renderActive(level)
        this.onRowEnter(level, r, item)
      })
      item.addEventListener('mouseleave', () => this.onRowLeave(level, r))
      item.addEventListener('mousedown', (e) => {
        if (r.disabled) return
        e.preventDefault()
        e.stopPropagation()
        this.closeDeeper(level)
        level.active = i
        level.pointerActive = false
        this.renderActive(level)
        this.pickActive({ altKey: e.altKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey })
      })
      level.listEl.appendChild(item)
    })
    this.layoutRetrieval(level)
    this.scrollActiveIntoView(level)
    this.syncScrollHints(level)
  }

  /** 只量一次列表固有宽度；换词才重算。预览宽度不参与左列 500px 上限。 */
  private layoutRetrieval(level: MenuLevel, anchor?: DOMRect | null): void {
    if (!level.preview || !level.wrapEl) return
    const box = level.el
    const { vw } = fixedSpace(box)
    const available = Math.max(1, vw - 18)
    const showPreview = available >= 580
    box.toggleAttribute('data-measuring', true)
    const natural = level.listEl.offsetWidth + 4
    box.removeAttribute('data-measuring')
    const listWidth = Math.min(500, showPreview ? available - 240 : available, Math.max(180, natural))
    const previewWidth = showPreview ? Math.min(520, available - listWidth, Math.max(240, Math.round(vw * 0.30))) : 0
    box.style.width = CSS.px(listWidth + previewWidth + 2).toString()
    box.style.setProperty('--retrieval-list-width', CSS.px(listWidth).toString())
    box.toggleAttribute('data-preview-hidden', !showPreview)
    if (this.levels[0] === level) {
      const rect = anchor === undefined ? this.menuAnchorFn?.() ?? this.menuFallback?.rect ?? null : anchor
      box.style.maxHeight = ''
      this.place(box, rect)
      this.menuFollow = this.offsetOf(box, rect)
    }
    level.preview.update(level.rows[level.active], showPreview)
  }

  private syncScrollHints(level: MenuLevel): void {
    const wrap = level.wrapEl
    if (!wrap) return
    const { above, below } = scrollHintState(level.listEl.scrollTop, level.listEl.clientHeight, level.listEl.scrollHeight)
    wrap.toggleAttribute('data-more-above', above)
    wrap.toggleAttribute('data-more-below', below)
  }

  private renderActive(level: MenuLevel): void {
    for (const el of Array.from(level.listEl.querySelectorAll<HTMLElement>('.layer-item'))) {
      if (Number(el.dataset.index) === level.active) el.dataset.active = '1'
      else delete el.dataset.active
    }
    level.preview?.update(level.rows[level.active], !level.el.hasAttribute('data-preview-hidden'))
  }

  private scrollActiveIntoView(level: MenuLevel): void {
    if (level.active < 0) return
    const el = level.listEl.querySelector<HTMLElement>(`.layer-item[data-index="${level.active}"]`)
    el?.scrollIntoView({ block: 'nearest' })
    this.syncScrollHints(level)
  }

  private move(delta: number): void {
    const level = this.topLevel()
    if (!level || level.rows.length === 0) return
    // 指针刚离开、整列没有高亮时：↑ 从最后一项开始、↓ 从第一项开始，不让 ↑ 落到倒数第二项
    const from = level.active < 0 ? (delta > 0 ? -1 : 0) : level.active
    const next = stepEnabledIndex(level.rows, from, delta)
    if (next < 0) return
    level.active = next
    level.pointerActive = false
    this.renderActive(level)
    this.scrollActiveIntoView(level)
  }

  private topLevel(): MenuLevel | null {
    return this.levels[this.levels.length - 1] ?? null
  }

  private pickActive(mods: PickMods = NO_MODS): void {
    const level = this.topLevel()
    if (!level) return
    // 指针离开后高亮全无时按 ↵：视为从第一项开始选，而不是没反应
    if (level.active < 0 && level.rows.length > 0) level.active = firstEnabledIndex(level.rows)
    const row = level.rows[level.active]
    if (!row || row.disabled) return
    const children = this.childrenOf(row)
    if (children.length > 0) {
      const rowEl = level.listEl.querySelector<HTMLElement>(`.layer-item[data-index="${level.active}"]`)
      if (rowEl) this.openChild(level, row, rowEl)
      return
    }
    const onPick = row.onActivate ?? level.onPick ?? this.opts?.onPick
    const keep = this.opts?.keepOpen === true || level.keepOpen || row.keepOpen === true
    if (!keep) this.closeMenu()
    /**
     * **下钻＝同一张面换题，不是新面出生。**
     *
     * 选中回调常常立刻问下一问（选字段→选值、选触发器→选父块→问引用），
     * 那次 `openMenu` 与这里在同一条同步调用栈上。旧面是在这之前瞬间摘掉的
     * （菜单不退场），若新面再跑一遍 `overlay-in`，视觉就是「消失 → 从空白淡回来」，
     * 读作闪烁。窗口只覆盖这一条调用栈：异步才开的下一面照常入场。
     */
    this.picking = true
    try {
      onPick?.(row, mods)
    } finally {
      this.picking = false
    }
  }

  /** 在 `parent` 那一行的右侧开一层子面板：子菜单是父行的延续，不是替换 */
  private openChild(parent: MenuLevel, row: Row, rowEl: HTMLElement): void {
    if (this.levels.length >= CASCADE_MAX_LEVELS) return
    if (parent.child?.parent?.row.id === row.id) return
    const rows = this.childrenOf(row)
    if (rows.length === 0) {
      /**
       * 没有静态子行的行（视图选项这类表单子层）：悬停开层只能走行自己的 `onActivate`。
       * 先把这一层摆正——它的实现（`openChildForm`／`openChildMenu`）读的是「顶层面板的
       * 选中行」，而意图定时器到点时选中行可能已被键盘挪走、别行子面板也可能还开着：
       * 按行元素下标把 active 拨回这一行，收掉已开的子层，再让它开层（内部的 closeChild 幂等）。
       */
      if (!row.hoverOpensChild || !row.onActivate) return
      const idx = Number(rowEl.dataset.index)
      if (Number.isInteger(idx) && parent.rows[idx] === row) {
        parent.active = idx
        this.renderActive(parent)
      }
      this.clearHoverTimers()
      this.closeChild(parent)
      if (this.topLevel() !== parent) return
      row.onActivate(row, NO_MODS)
      return
    }
    this.clearHoverTimers()
    this.closeChild(parent)
    parent.el.style.display = ''
    const width = Math.min(parent.width, SUBMENU_WIDTH)
    const level = this.makeLevel({
      rows,
      title: row.label,
      searchable: rows.length > SUBMENU_SEARCH_MIN,
      onQuery: null,
      emptyText: t('ui.search.empty'),
      width,
      parent: { level: parent, row, rowEl },
      overHost: this.menuOverHost,
      sub: true,
      animate: false,
    })
    parent.child = level
    this.levels.push(level)
    rowEl.setAttribute('aria-expanded', 'true')
    // 子面板永远贴父行落位（placeBeside 自己翻边＋夹视口）：父子空间相邻，
    // 用户始终看得见「我是从哪一行展开的」。旧的下钻呈现藏祖先＋落到鼠标锚点，
    // 既丢了上下文又跳到了不相干的位置——那不是"放不下"该付的代价。
    this.placeSub(level.el, rowEl)
    this.focusLevel(level)
  }

  /** 收掉这一层下面所有子面板（指针离开/换父行/点父层时） */
  private closeChild(level: MenuLevel): void {
    const child = level.child
    if (!child) return
    const rowId = child.parent?.row.id
    if (rowId) this.hoverSuppressedRow = { id: rowId, until: Date.now() + 350 }
    level.child = null
    child.parent?.rowEl.setAttribute('aria-expanded', 'false')
    const idx = this.levels.indexOf(child)
    if (idx >= 0) for (const l of this.levels.splice(idx)) l.el.remove()
    // 下钻呈现里子面板是唯一可见的一层：收掉它要把父层亮回来
    level.el.style.display = ''
  }

  /**
   * 从**当前顶层菜单的选中行**打开子菜单，父层留在栈里。
   *
   * 与 `openMenu` 的差别是生命周期：这里不 `closeMenu`，Esc 只退这一层；
   * 批量条的标签/属性选择器用它，用户始终看得见一级菜单从哪一行长出来的。
   */
  openChildMenu(o: ChildMenuOpts): void {
    const parent = this.topLevel()
    if (!parent || this.levels.length >= CASCADE_MAX_LEVELS) return
    /**
     * **表单层上面也能开一层菜单**（表单里的目录选择：排序键／分组键／封面列）。
     *
     * 表单层没有「选中的那一行」，锚点就是表单自己：子菜单贴着它旁边开、Esc 退回来。
     * 不能走 `openMenu`：那会 `closeMenu()` 把整个栈（含表单）拆掉——**每挑一个值
     * 就得重开一次视图选项**。子菜单只是表单的一种取值控件，归属这一层。
     */
    if (parent.form) {
      this.clearHoverTimers()
      this.closeChild(parent)
      const width = Math.min(parent.width, o.width ?? SUBMENU_WIDTH)
      const level = this.makeLevel({
        rows: o.rows,
        title: o.title,
        searchable: o.searchable ?? o.rows.length > SUBMENU_SEARCH_MIN,
        onQuery: o.onQuery ?? null,
        onPick: o.onPick ?? null,
        keepOpen: o.keepOpen === true,
        emptyText: o.emptyText ?? t('ui.search.empty'),
        width,
        // 表单本身不是一行；`row.id` 只用来让 closeChild 判「还是不是同一个子层」
        parent: { level: parent, row: { id: 'form', label: '' }, rowEl: parent.el },
        overHost: this.menuOverHost,
        sub: true,
        animate: false,
        ...(o.placeholder !== undefined ? { placeholder: o.placeholder } : {}),
      })
      parent.child = level
      this.levels.push(level)
      this.placeSub(level.el, parent.el)
      this.focusLevel(level)
      return
    }
    const row = parent.rows[parent.active]
    const rowEl = row ? parent.listEl.querySelector<HTMLElement>(`.layer-item[data-index="${parent.active}"]`) : null
    if (!row || !rowEl) return
    this.clearHoverTimers()
    this.closeChild(parent)
    parent.el.style.display = ''
    const width = Math.min(parent.width, o.width ?? SUBMENU_WIDTH)
    const level = this.makeLevel({
      rows: o.rows,
      title: o.title,
      searchable: o.searchable ?? o.rows.length > SUBMENU_SEARCH_MIN,
      onQuery: o.onQuery ?? null,
      onPick: o.onPick ?? null,
      keepOpen: o.keepOpen === true,
      emptyText: o.emptyText ?? t('ui.search.empty'),
      width,
      parent: { level: parent, row, rowEl },
      overHost: this.menuOverHost,
      sub: true,
      animate: false,
      ...(o.placeholder !== undefined ? { placeholder: o.placeholder } : {}),
    })
    parent.child = level
    this.levels.push(level)
    rowEl.setAttribute('aria-expanded', 'true')
    this.placeSub(level.el, rowEl)
    this.focusLevel(level)
  }

  /**
   * 从当前顶层菜单的选中行打开**表单子层**（无行，render 自己画）。
   * 父层（以及再上一级）仍在栈里；Esc/取消退这一层，父层不消失。
   */
  openChildForm(o: ChildFormOpts): void {
    const parent = this.topLevel()
    if (!parent || parent.form || this.levels.length >= CASCADE_MAX_LEVELS) return
    const row = parent.rows[parent.active]
    const rowEl = row ? parent.listEl.querySelector<HTMLElement>(`.layer-item[data-index="${parent.active}"]`) : null
    if (!row || !rowEl) return
    this.clearHoverTimers()
    this.closeChild(parent)
    parent.el.style.display = ''
    // 表单子层与菜单子层同一条宽规：不超过父层（上限 SUBMENU_WIDTH），否则同级二级面一宽一窄；
    // 需要窄宿主自适应的面板自己把 min-width 收进 100%。视口夹取与根菜单同一条（place 只夹坐标不夹宽）
    const width = Math.min(parent.width, o.width ?? SUBMENU_WIDTH)
    const level = this.makeLevel({
      rows: [],
      title: o.title,
      searchable: false,
      onQuery: null,
      onPick: null,
      form: true,
      body: (host, api) => o.render(host, api),
      emptyText: t('ui.search.empty'),
      width,
      parent: { level: parent, row, rowEl },
      overHost: this.menuOverHost,
      sub: true,
      animate: false,
    })
    parent.child = level
    this.levels.push(level)
    rowEl.setAttribute('aria-expanded', 'true')
    this.placeSub(level.el, rowEl)
    this.focusLevel(level)
  }

  /** 子菜单的异步/动态行：更新顶层子菜单（不重建父层） */
  setChildRows(rows: Row[], query?: string): void {
    const level = this.topLevel()
    if (!this.open || !level || level.form) return
    level.allRows = rows
    level.rows = rows
    const at = Math.min(level.active, Math.max(0, rows.length - 1))
    level.active = rows[at] && !rows[at]!.disabled ? at : firstEnabledIndex(rows)
    if (query !== undefined && level.inputEl) level.inputEl.value = query
    this.renderRows(level)
  }

  /**
   * **收掉最上面那一层子菜单**（选完一个值回父层；已在 root 时什么都不做）。
   * 目录选择作为表单的取值控件时用它：关掉子菜单，表单留着。
   */
  closeTopChild(): void {
    if (this.levels.length <= 1) return
    this.closeTop()
  }

  /** Esc 退一层：子面板在就收子面板并回到父层；已在 root ⇒ 整关 */
  private closeTop(): void {
    if (this.levels.length <= 1) {
      this.closeMenu()
      return
    }
    const top = this.topLevel()
    const parent = top?.parent?.level
    if (parent) {
      this.closeChild(parent)
      this.focusLevel(parent)
    }
  }

  /** 点了某一层的行：把它下面的子面板先收掉（点击的落点是这一层） */
  private closeDeeper(level: MenuLevel): void {
    this.closeChild(level)
  }

  private focusLevel(level: MenuLevel): void {
    if (level.inputEl) {
      level.inputEl.focus()
      return
    }
    if (level.form) {
      const first = level.el.querySelector<HTMLElement>('input, textarea, select, button')
      if (first) first.focus({ preventScroll: true })
      else level.listEl.focus({ preventScroll: true })
      return
    }
    const row = level.listEl.querySelector<HTMLElement>(`.layer-item[data-index="${level.active}"]`)
    if (row) row.focus({ preventScroll: true })
    else level.listEl.focus({ preventScroll: true })
  }


  private onRowEnter(level: MenuLevel, row: Row, item: HTMLElement): void {
    if (this.hasChildren(row)) {
      if (level.child?.parent?.row.id === row.id) return
      const now = Date.now()
      const globalWait = Math.max(0, this.hoverSuppressedUntil - now)
      const rowWait = this.hoverSuppressedRow?.id === row.id ? Math.max(0, this.hoverSuppressedRow.until - now) : 0
      this.hoverOpenTimer = setTimeout(() => this.openChild(level, row, item), Math.max(globalWait, rowWait) + HOVER_OPEN_MS)
      return
    }
    // 悬停到叶子：给子面板一个宽限再收（斜向移进子面板时由 panel enter 撤掉）
    if (level.child) this.hoverCloseTimer = setTimeout(() => this.closeChild(level), HOVER_CLOSE_MS)
  }

  private onRowLeave(level: MenuLevel, row: Row): void {
    this.clearHoverTimers()
    // 指针离开：这一行的高亮收掉；整列没有一格亮着（键盘选中的高亮不受影响）
    // 检索预览离开候选行仍显示当前项，普通菜单保持原来离开即清高亮的行为。
    if (level.preview) level.pointerActive = false
    if (level.pointerActive) {
      level.pointerActive = false
      level.active = -1
      this.renderActive(level)
    }
    if (level.child?.parent?.row.id === row.id) {
      this.hoverCloseTimer = setTimeout(() => this.closeChild(level), HOVER_CLOSE_MS)
    }
  }

  private onPanelLeave(level: MenuLevel): void {
    if (!level.child) return
    this.clearHoverTimers()
    this.hoverCloseTimer = setTimeout(() => this.closeChild(level), HOVER_CLOSE_MS)
  }

  private clearHoverTimers(): void {
    if (this.hoverOpenTimer) {
      clearTimeout(this.hoverOpenTimer)
      this.hoverOpenTimer = null
    }
    if (this.hoverCloseTimer) {
      clearTimeout(this.hoverCloseTimer)
      this.hoverCloseTimer = null
    }
  }

  closeMenu(notify = true): void {
    if (!this.open) return
    window.removeEventListener('scroll', this.onMenuScroll, true)
    window.removeEventListener('resize', this.onMenuScroll)
    this.menuAnchorFn = null
    this.menuAnchored = false
    this.menuFollow = null
    this.menuFallback = null
    this.clearHoverTimers()
    this.hoverSuppressedRow = null
    const focusLevel = this.levels.find((l) => l.el.contains(document.activeElement))
    const overlay = focusLevel?.el ?? this.levels[0]?.el ?? null
    for (const l of this.levels) {
      l.preview?.dispose()
      l.el.remove()
    }
    this.levels = []
    this.open = false
    delete document.body.dataset.menuOpen
    this.menuGeneration++
    this.menuTrigger = null
    this.menuTriggerKey = null
    this.menuOpenedDuring = null
    this.menuOverHost = false
    const cb = this.opts?.onClose
    this.opts = null
    // 先归还焦点再回调：回调里可能立刻打开另一个覆盖层（那会重新记一次焦点）
    const fr = this.menuFocus
    this.menuFocus = null
    fr?.restore(overlay)
    this.focusToolTargetIfTop()
    if (notify) cb?.()
  }

  /** 菜单滚动重定位：保持打开那一刻相对锚点的偏移；出屏由视口裁切，滚回自动复原 */
  private onMenuScroll = (e: Event): void => {
    if (!this.open) return
    const target = e.target
    if (target instanceof Node && this.levels.some((l) => l.el.contains(target))) return
    const root = this.levels[0]
    if (!root) return
    if (e.type === 'resize' && root.preview) {
      this.layoutRetrieval(root, this.menuAnchorFn?.() ?? this.menuFallback?.rect ?? null)
      this.scrollActiveIntoView(root)
      return
    }
    const resize = e.type === 'resize'
    if (!this.menuAnchorFn && !this.menuAnchored && !resize) return
    const anchor = this.menuAnchorFn && this.liveAnchor(this.menuFallback, this.menuAnchorFn(), e)
    if (this.menuAnchored && !anchor) {
      this.closeMenu()
      return
    }
    if (!resize && anchor && this.menuFollow) this.followBox(root.el, anchor, this.menuFollow)
    else {
      root.el.style.maxHeight = ''
      this.place(root.el, anchor)
      this.menuFollow = this.offsetOf(root.el, anchor)
    }
    for (const level of [...this.levels.slice(1)]) {
      const parent = level.parent
      if (!parent) continue
      if (!parent.rowEl.isConnected) {
        this.closeChild(parent.level)
        continue
      }
      if (resize) {
        level.el.style.maxHeight = ''
        this.placeSub(level.el, parent.rowEl)
      } else this.followSub(level.el)
    }
  }

  /**
   * 瞬时层关闭后，如果下面还开着持续工作层（查找条），把焦点交回它的输入面。
   * 只在没有更高层残留时执行；动作回调若要聚焦新目标，会在其后覆盖这里。
   */
  private focusToolTargetIfTop(): void {
    if (!this.toolEl || this.popEl || this.open || this.drawerEl || this.confirmEl) return
    const target = this.toolFocusTarget?.()
    if (target?.isConnected && document.activeElement !== target) target.focus({ preventScroll: true })
  }

  /** 子面板落位：贴着父行右侧；放不下就翻左（`placeBeside` 同一份判据） */
  private placeSub(box: HTMLElement, rowEl: HTMLElement): void {
    const { vw, vh, rect } = fixedSpace(box)
    const pad = 8
    const viewportCap = Math.max(0, vh - pad * 2)
    if (box.offsetHeight > viewportCap && viewportCap > 0) box.style.maxHeight = CSS.px(viewportCap).toString()
    const rowRect = rect(rowEl.getBoundingClientRect())
    const at = placeBeside({
      boxW: box.offsetWidth,
      boxH: box.offsetHeight,
      vw,
      vh,
      anchor: rowRect,
      side: 'right',
      align: 'start',
      gap: 6,
      pad,
    })
    box.style.left = CSS.px(at.left).toString()
    box.style.top = CSS.px(at.top).toString()
    this.subFollow.set(box, { anchor: rowEl, dx: at.left - rowRect.left, dy: at.top - rowRect.top })
    for (const l of this.levels) if (l.el === box) this.syncScrollHints(l)
    /**
     * **安全楔**：去子菜单的斜线会切过父面板的下一行，那一行会抢走 hover、开错子菜单。
     * 楔子挂在**子菜单自己**身上（属于它的命中区），CSS 削成「父行中线 → 子菜单边缘」的
     * 三角形：指针经过它时仍算在子菜单里，父行的收起宽限被撤掉；下一行也摸不到指针。
     *
     * apex 按**实际落位**算（子菜单可能被视口夹住，不能写死 18px）。
     */
    box.dataset.subSide = at.flipped ? 'left' : 'right'
    const mid = (rowRect.top + rowRect.bottom) / 2
    const apex = Math.max(10, Math.min(box.offsetHeight - 10, mid - at.top))
    box.style.setProperty('--layer-sub-apex', CSS.px(apex).toString())
  }

  /** 子面板随父行滚动：沿用打开那一刻的偏移，出屏由视口裁切而非夹回边缘 */
  private followSub(box: HTMLElement): void {
    const f = this.subFollow.get(box)
    if (!f || !f.anchor.isConnected) return
    this.followBox(box, f.anchor.getBoundingClientRect(), f)
  }

  /** 浮层自己的面（菜单/信息浮层/工具层/划选条）内的滚动不移动锚点 */
  private isOwnSurfaceNode(node: Node): boolean {
    if (this.popEl?.contains(node) || this.toolEl?.contains(node) || this.selEl?.contains(node)) return true
    return this.levels.some((l) => l.el.contains(node))
  }

  /** 锚点所在元素：优先用显式触发元素，没有就在锚点处取最上层的真实内容元素 */
  private anchorScopeAt(rect: DOMRect, el?: Element | null): Element | null {
    if (el?.isConnected) return el
    const x = Math.min(Math.max(rect.left + rect.width / 2, 1), window.innerWidth - 2)
    const y = Math.min(Math.max(rect.top + rect.height / 2, 1), window.innerHeight - 2)
    for (const hit of document.elementsFromPoint(x, y)) {
      if (!this.isOwnSurfaceNode(hit)) return hit
    }
    return null
  }

  /** 记下打开那一刻的锚点矩形与它所在滚动容器的基线 */
  private beginAnchorFallback(rect: DOMRect | null, scopeEl?: Element | null): AnchorFallback | null {
    if (!rect) return null
    const scope = this.anchorScopeAt(rect, scopeEl)
    const base = new Map<HTMLElement, ScrollPos>()
    if (scope) {
      for (const scroller of scrollAncestorsOf(scope)) {
        base.set(scroller, { top: scroller.scrollTop, left: scroller.scrollLeft })
      }
    }
    return { rect, base, scope, scrolled: false }
  }

  /**
   * 求当前锚点：真实矩形优先，并把它当作新的底账基线；
   * 锚点取不到时，只有它的滚动容器确实滚过才按基线与当前位置差推算逻辑矩形，
   * 从没滚过说明目标真被删了 ⇒ 返回 null 由调用方关闭。
   */
  private liveAnchor(fallback: AnchorFallback | null, rect: DOMRect | null, e?: Event): DOMRect | null {
    if (!fallback) return rect
    const target = e?.target instanceof HTMLElement ? e.target : null
    const onTrackedScroll = target !== null && fallback.base.has(target)
    if (rect) {
      fallback.rect = rect
      fallback.scrolled = false
      for (const [scroller, base] of fallback.base) {
        if (!scroller.isConnected) continue
        base.top = scroller.scrollTop
        base.left = scroller.scrollLeft
      }
      // 打开时漏认的滚动祖先：锚点还可见时按包含关系补进底账
      if (target && !fallback.base.has(target) && fallback.scope?.isConnected && target.contains(fallback.scope)) {
        fallback.base.set(target, { top: target.scrollTop, left: target.scrollLeft })
      }
      return rect
    }
    if (onTrackedScroll) fallback.scrolled = true
    if (!fallback.scrolled) return null
    let dx = 0
    let dy = 0
    for (const [scroller, base] of fallback.base) {
      if (!scroller.isConnected) continue
      dx += base.left - scroller.scrollLeft
      dy += base.top - scroller.scrollTop
    }
    return new DOMRect(fallback.rect.left + dx, fallback.rect.top + dy, fallback.rect.width, fallback.rect.height)
  }

  /** 量出浮层相对锚点的固定偏移（打开那一帧记一次，之后滚动只平移不重新落位） */
  private offsetOf(box: HTMLElement, anchor: DOMRect | null): FollowOffset | null {
    if (!anchor) return null
    const { left, top } = fixedSpace(box).rect(anchor)
    return {
      dx: Number.parseFloat(box.style.left) - left,
      dy: Number.parseFloat(box.style.top) - top,
    }
  }

  /** 按固定偏移跟随锚点：坐标允许为负或超出视口，由视口裁切，滚回自动复原 */
  private followBox(box: HTMLElement, anchor: DOMRect, f: FollowOffset): void {
    const { left, top } = fixedSpace(box).rect(anchor)
    box.style.left = CSS.px(left + f.dx).toString()
    box.style.top = CSS.px(top + f.dy).toString()
  }

  /**
   * 菜单落位：宽度先按档位定（且不许超出视口），再按锚点算坐标。
   *
   * ⚠️ 坐标算在 `ui/place.ts` 的 `placeNear` 里——**三处浮层共用那一份**。
   *    这里只负责「量 box 尺寸」和「写回坐标」，那两件事都要求 box 已经进文档。
   */
  private place(box: HTMLElement, target: DOMRect | null): void {
    const { vw, vh, rect } = fixedSpace(box)
    const anchor = target && rect(target)
    const pad = 8
    const w = box.offsetWidth
    let boxH = box.offsetHeight
    // 菜单的高度边界是**视口**，不是某个比例：整屏装得下就全展开，装不下才滚。
    // fitViewport 的动作菜单按这个口径；紧凑菜单保持旧口径（尽量不盖住触发钮，
    // 两侧都放不下时夹到较大的一侧，内部滚动）。
    const gap = 6
    const viewportCap = Math.max(0, vh - pad * 2)
    let cap = viewportCap
    if (anchor && this.opts?.fitViewport !== true) {
      const sideCap = Math.max(vh - anchor.bottom - gap - pad, anchor.top - gap - pad)
      cap = Math.min(viewportCap, sideCap > 0 ? sideCap : viewportCap)
    }
    if (boxH > cap && cap > 0) {
      box.style.maxHeight = CSS.px(cap).toString()
      boxH = box.offsetHeight
    }
    const at = placeNear({
      boxW: w,
      boxH,
      vw,
      vh,
      anchor,
      side: 'below',
      align: this.opts?.align ?? 'left',
      gap: 6,
      pad,
    })
    box.style.left = CSS.px(at.left).toString()
    box.style.top = CSS.px(at.top).toString()
    // 夹高之后才量得出真正的溢出方向：刚 append 时还没受 maxHeight 约束
    for (const l of this.levels) this.syncScrollHints(l)
  }

  /* -------------------------------------------------------- 划选气泡 */

  /**
   * 划选气泡的**出手时机**：选区还在变动时不画，指针抬起 / 选择键抬起才画。
   *
   * `selectionchange` 在拖动中每帧都发，照单落位会让气泡跟着手指跑、反复重建。
   * 这里只挡「画」：请求仍逐帧覆盖成最新一份，松手后一次落位到最终选区。
   */
  private bindSelectionGesture(): void {
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return
        const t = e.target
        // 点气泡自己（改格式／展开色轴）不是新的一次划选
        if (t instanceof Node && this.selEl?.contains(t)) return
        this.selPointerDown = true
      },
      true,
    )
    const releasePointer = (): void => {
      if (!this.selPointerDown) return
      this.selPointerDown = false
      this.scheduleSelectionBarFlush()
    }
    // 原生拖拽会收走指针：pointerup 不来，pointercancel / dragend 兜底
    window.addEventListener('pointerup', releasePointer, true)
    window.addEventListener('pointercancel', releasePointer, true)
    window.addEventListener('dragend', releasePointer, true)
    document.addEventListener(
      'keydown',
      (e) => {
        const k = e.key
        if (
          k === 'Shift' ||
          k.startsWith('Arrow') ||
          k === 'Home' ||
          k === 'End' ||
          k === 'PageUp' ||
          k === 'PageDown' ||
          ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'a')
        ) {
          this.selKeyGesture = true
        }
      },
      true,
    )
    document.addEventListener(
      'keyup',
      (e) => {
        // Shift 还按着 = 键盘选区还在继续，等它抬起才收口
        if (!this.selKeyGesture || e.shiftKey) return
        this.selKeyGesture = false
        this.scheduleSelectionBarFlush()
      },
      true,
    )
    window.addEventListener('blur', () => {
      this.selPointerDown = false
      this.selKeyGesture = false
      this.scheduleSelectionBarFlush()
    })
  }

  private selectionGestureActive(): boolean {
    return this.selPointerDown || this.selKeyGesture
  }

  /** 松手后再画：推到下一拍，让同一手势里的 mouseup / click 先走完 */
  private scheduleSelectionBarFlush(): void {
    if (this.selectionGestureActive()) return
    window.setTimeout(() => {
      if (this.selectionGestureActive()) return
      const pending = this.selPending
      if (!pending) return
      this.selPending = null
      this.paintSelectionBar(pending.owner, pending.opts)
    }, 0)
  }

  /**
   * 划选气泡：**选中一段文本时浮出，选区塌了就自己消失**（替代顶部工具栏）。
   *
   * 三条与菜单不同的纪律（都来自"选区很脆"这件事）：
   *   1. **不抢焦点**：`mousedown` 一律 `preventDefault`，焦点留在编辑器 ⇒ 原生选区不塌；
   *   2. **不进 `this.open`**：菜单的 Esc／方向键／点击外部关闭逻辑会跟它打架，
   *      且「气泡开着」不是一个"模态"状态（用户还能继续打字）；
   *   3. **锚在选区上方**（不是下方——下方会盖住刚选中的那行）。
   *
   * `owner` ＝ 这条气泡归哪个面（`'editor'`／`'reader'`）。开新的一条会顶掉旧的
   * （仍是同一时刻一条），但关闭只关自己那条 —— 两个面各自的 selectionchange
   * 不会互相拆台。
   */
  openSelectionBar(owner: 'editor', o: SelectionBarOpts & { anchor: () => DOMRect | null }): void
  openSelectionBar(owner: 'reader' | 'cloze', o: SelectionBarOpts): void
  openSelectionBar(owner: string, o: SelectionBarOpts): void {
    if (this.selectionGestureActive()) {
      this.selPending = { owner, opts: o }
      // 旧气泡指向上一次的选区；手势期间先撤掉，别让它悬在半空
      this.removeSelectionBar()
      return
    }
    this.selPending = null
    this.paintSelectionBar(owner, o)
  }

  /** 真正落位：`openSelectionBar` 与手势结束后取出的暂存请求共用这一条 */
  private paintSelectionBar(owner: string, o: SelectionBarOpts): void {
    this.selOwner.claim(owner)
    const box = document.createElement('div')
    box.className = 'selbar'
    box.dataset.owner = owner
    box.setAttribute('role', 'toolbar')
    const stack = document.createElement('div')
    stack.className = 'selbar-stack'
    box.appendChild(stack)

    const SWATCH_LABEL: Record<ColorSlot, string> = {
      red: t('ui.color.red'),
      orange: t('ui.color.orange'),
      yellow: t('ui.color.yellow'),
      green: t('ui.color.green'),
      blue: t('ui.color.blue'),
      violet: t('ui.color.violet'),
      gray: t('ui.color.gray'),
    }
    const axisTitle = (axis: ColorAxis): string => (axis === 'ink' ? t('menu.label.ink') : t('menu.label.bg'))

    /** 当前值：`activeMarks` 里的 `轴:槽` 描述符（一个轴最多一个槽） */
    const currentOf = (axis: ColorAxis): ColorSlot | undefined =>
      COLOR_SLOTS.find((slot) => o.activeMarks.has(`${axis}:${slot}`))

    /**
     * 二级值域：**只画被展开的那一轴**，且仍走 `onPick` ⇒ 与格式按钮同一条命令路径
     * （撤销、重画、按压态刷新都免费）。点当前槽即取消（`toggleMark` 的既有语义），
     * 所以不另列一颗「无」。二级在 `.selbar-stack` 里排在主条之前 ⇒ 视觉上向上长。
     */
    const addExtra = (axis: ColorAxis): void => {
      const extra = document.createElement('div')
      extra.className = 'selbar-extra'
      extra.dataset.axis = axis
      const lead = document.createElement('span')
      lead.className = 'selbar-extra-lead'
      lead.textContent = axisTitle(axis)
      extra.appendChild(lead)
      const current = currentOf(axis)
      for (const slot of COLOR_SLOTS) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'sel-swatch'
        b.dataset.slot = slot
        const on = slot === current
        if (on) b.dataset.on = '1'
        b.dataset.tip = on ? t('ui.selbar.colorCurrent') : `${axisTitle(axis)}·${SWATCH_LABEL[slot]}`
        // ⚠️ mousedown 而不是 click：click 之前浏览器会先清掉选区（同格式按钮的踩坑）
        b.addEventListener('mousedown', (e) => {
          e.preventDefault()
          e.stopPropagation()
          o.onPick({
            id: `swatch-${axis}-${slot}`,
            label: `${axisTitle(axis)}·${SWATCH_LABEL[slot]}`,
            command: `core.anno/set-${axis}`,
            args: { slot },
          })
        })
        extra.appendChild(b)
      }
      // 自由色是显式动作——板常驻，hex 跟着原生色盘走（自建 HSV 面板不做）。
      // 最近自定义色是快捷段：点一颗直接上色（与七槽同一条 onPick），不用再开色盘。
      const hexCurrent = [...o.activeMarks].find((d) => d.startsWith(`${axis}:#`))?.slice(axis.length + 1)
      const recent = o.recentColors ?? []
      if (recent.length > 0) {
        const sep = document.createElement('span')
        sep.className = 'selbar-color-sep'
        extra.appendChild(sep)
        for (const hex of recent) {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'sel-swatch sel-swatch-recent'
          b.style.background = hex
          b.dataset.tip = hex
          if (hex === hexCurrent) b.dataset.on = '1'
          b.addEventListener('mousedown', (e) => {
            e.preventDefault()
            e.stopPropagation()
            o.onPick({
              id: `swatch-${axis}-${hex}`,
              label: `${axisTitle(axis)}·${hex}`,
              command: `core.anno/set-${axis}`,
              args: { slot: hex },
            })
          })
          extra.appendChild(b)
        }
      }
      const custom = document.createElement('button')
      custom.type = 'button'
      custom.className = 'sel-swatch sel-swatch-custom'
      if (hexCurrent) {
        custom.style.background = hexCurrent
        custom.dataset.on = '1'
        custom.dataset.tip = hexCurrent
      } else {
        custom.dataset.tip = t('ui.selbar.customColor')
      }
      const eye = document.createElement('input')
      eye.type = 'color'
      // 几何铺满虚线圈接真点击：1px 隐藏 + 程序 click 在 Windows 上不弹色盘，
      // 反而在点击瞬间发 input 把默认色当确认值
      eye.className = 'selbar-eye'
      eye.tabIndex = -1
      if (hexCurrent) eye.value = hexCurrent
      // 拖动实时上色（所见即所拖）：走 `-live` id —— 装配层对它只发命令，不收轴不重建气泡
      // （气泡一重建这枚 input 就没了，色盘后面的 input/change 全部落空）。撤销由 mark
      // 合并窗口收成一步。防误撤比对**最近一次真正落笔的值**（不是打开时的初值）：
      // 值没变的 tick 不发命令，否则「选区已覆盖此色」会被 toggle 语义撤掉。
      let applied = hexCurrent
      eye.addEventListener('input', () => {
        const hex = eye.value.toLowerCase()
        if (hex === applied) return
        applied = hex
        custom.style.background = hex
        o.onPick({
          id: `swatch-${axis}-live`,
          label: `${axisTitle(axis)}·${hex}`,
          command: `core.anno/set-${axis}`,
          args: { slot: hex },
        })
      })
      // 确认（面板关掉）那一刻记进最近色：一次确认一笔，拖动的中间色不进账本。
      // command 留空 ⇒ 装配层只做记账与按压态重画，不重复发格式命令（input 已经实时上过）
      eye.addEventListener('change', () => {
        o.onPick({
          id: `swatch-${axis}-custom`,
          label: `${axisTitle(axis)}·${eye.value.toLowerCase()}`,
          command: '',
          args: { slot: eye.value.toLowerCase() },
        })
      })
      // ⚠️ mousedown preventDefault：别让打开色盘这一下把正文选区清了（同色点的踩坑）
      custom.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
      })
      // 指针点击落在铺满入口的 input 上；只有键盘触发的 click 才转给原生控件
      custom.addEventListener('click', (e) => {
        if (e.target === custom && e.detail === 0) eye.click()
      })
      custom.append(eye)
      extra.appendChild(custom)
      stack.appendChild(extra)
    }

    if (o.expandedAxis) addExtra(o.expandedAxis)

    const row = document.createElement('div')
    row.className = 'selbar-row'
    stack.appendChild(row)

    let lastGroup = ''
    o.rows.forEach((r) => {
      const g = groupTitle(r.group)
      /**
       * 组与组之间**不画竖线**，改成在第一颗上留一道额外左边距（`.sel-btn[data-group-start]`）。
       * 线是「切开」，而这两组是同级动作（「这段变什么样」与「这一段去哪里」），
       * 它们之间该是呼吸，不是隔断。分组标题仍要算——菜单那边照旧用线。
       */
      let groupStart = false
      if (g && g !== lastGroup) {
        lastGroup = g
        groupStart = true
      }
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sel-btn'
      if (groupStart) b.dataset.groupStart = '1'
      b.dataset.command = r.command ?? ''
      if (r.axis) b.dataset.axis = r.axis
      if (r.icon) renderIcon(b, r.icon, 'circle-help', owner === 'editor' ? 'sm' : 'md')
      else b.textContent = r.label
      b.setAttribute('aria-label', r.label)
      b.dataset.tip = `${r.label}${r.keyHint ? `（${r.keyHint}）` : ''}`
      if (r.axis) {
        // 值轴入口：当前值只占图标下缘一条 2px 色标，值域进二级（状态与选项分开）
        const current = currentOf(r.axis)
        if (current) {
          const chip = document.createElement('span')
          chip.className = 'sel-axis-value'
          chip.dataset.slot = current
          b.appendChild(chip)
        }
        if (o.expandedAxis === r.axis) b.dataset.on = '1'
      } else {
        // 按压态：选区里已经有这种格式 ⇒ 这一颗亮着
        const suffix = (r.command ?? '').startsWith('core.anno/toggle-') ? (r.command ?? '').slice('core.anno/toggle-'.length) : ''
        // 高亮是 bg 轴的 yellow 槽，直接读真描述符，不再靠装配层临时映射出 `highlight`
        const on = suffix === 'highlight' ? o.activeMarks.has('bg:yellow') : suffix !== '' && o.activeMarks.has(suffix)
        if (on) b.dataset.on = '1'
      }
      // ⚠️ mousedown 而不是 click：click 之前浏览器会先清掉选区（同 gutter 的踩坑）
      b.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        o.onPick(r)
      })
      // 原生按钮的 Enter/Space 触发无指针 click，不重复执行 mousedown 的动作。
      b.addEventListener('click', (e) => { if (e.detail === 0) o.onPick(r) })
      row.appendChild(b)
    })
    document.body.appendChild(box)
    registerOverlayRoot(box)
    /**
     * **只有「从无到有」才走入场上浮**。
     *
     * 气泡每次刷新（点色轴、改格式、按压态变化）都是**整颗重建**：先 append 新的、
     * 再摘旧的。若入场动画挂在 `.selbar` 上，每次重建都会重放一遍淡入——
     * 用户看到的就是「点一下色板，气泡闪一下」。动画的语义是「这个浮层出现了」，
     * 而这条路径里它只是换了同一颗气泡的内容。
     */
    if (this.selEl === null) box.classList.add('selbar-enter')
    this.removeSelectionBar()
    this.selEl = box
    const { anchor } = o
    if (typeof anchor !== 'function') {
      this.placeSelectionBar(box, stack, anchor)
      return
    }
    const place = (): void => this.placeSelectionBar(box, stack, anchor())
    // 拖动跨行选区时工具栏会挡住上方落点。等编辑器处理完起止事件再量锚点。
    const events = ['scroll', 'resize', 'dragstart', 'dragend'] as const
    for (const type of events) window.addEventListener(type, place, type === 'scroll')
    this.unbindSelectionBar = () => {
      for (const type of events) window.removeEventListener(type, place, type === 'scroll')
    }
    place()
  }

  private removeSelectionBar(): void {
    this.unbindSelectionBar?.()
    this.unbindSelectionBar = undefined
    this.selEl?.remove()
    this.selEl = null
  }

  private placeSelectionBar(box: HTMLElement, stack: HTMLElement, a: DOMRect | null): void {
    box.hidden = !a || a.bottom <= 0 || a.top >= window.innerHeight || a.right <= 0 || a.left >= window.innerWidth
    if (box.hidden) return
    /**
     * 划选气泡：**锚在选区上方**（下方会盖住刚选中的那行）。
     *
     * 落位仍走同一份 `placeNear` —— 与菜单的差别只是偏好方向（`side: 'above'`）
     * 与水平居中。此前这里另写了一遍钳位，于是「加一种对齐」只能加到一处。
     * 二级展开时 `boxH` 变大，`above` 会把**整体**往上推：这是二级必须画在
     * 主条上方（而不是像虎鲸那样向下弹）的原因，选区始终不被盖住。
     */
    const { vw, vh, rect } = fixedSpace(box)
    const at = placeNear({
      boxW: box.offsetWidth,
      boxH: box.offsetHeight,
      vw,
      vh,
      anchor: a && rect(a),
      side: 'above',
      align: 'center',
      gap: 10,
      pad: 8,
    })
    box.style.left = CSS.px(at.left).toString()
    box.style.top = CSS.px(at.top).toString()
    /**
     * **翻到下方时，二级改画在主条下面**（`column-reverse`）。
     *
     * 默认顺序把二级排在主条之前 ⇒ 盒子变高时「向上长」，主条原地不动——这只在
     * 气泡位于选区**上方**时成立（`placeNear` 固定底边）。翻到下方时它固定的是**顶边**，
     * 同一个顺序会让主条被向下顶 27px：用户刚点中的那颗按钮从手指底下跑掉，
     * 再点一次收起又跳回来。改反向排布后，两种情况都是「主条贴着选区，二级往远处长」。
     */
    stack.style.flexDirection = at.flipped ? 'column-reverse' : ''
  }

  /**
   * 只关 `owner` 自己那条。**参数必填**：少传一个 owner 就变成「关掉别人的」，
   * 而那正是所有权要禁掉的事——让类型检查先拦下来。
   */
  closeSelectionBar(owner: string): void {
    if (this.selPending?.owner === owner) this.selPending = null
    if (this.selOwner.release(owner)) this.removeSelectionBar()
  }

  selectionBarOpen(): boolean {
    return this.selEl !== null
  }

  /* ---------------------------------------------------------- 信息气泡 */

  /**
   * 打开信息浮层。
   *
   * `anchor` 只收**取矩形的函数**（或 `null`＝不锚定某元素）。
   *
   * 为什么不再收矩形快照：快照记不住自己指向谁。窗口一被拖动、正文一被滚动，
   * 那个矩形就变成「曾经指向某处」——浮层留在原地、锚点早已跑开（实测滚动 300px 后
   * 两者相距 308px），而且**不报错**。传函数则每次重算都对着当前那处。
   *
   * ⚠️ 快照与实时函数的差别是**只在桌面端才显形**的：Web 上很少拖窗口边、也很少在浮层开着
   *    时滚动整页；桌面应用这两件事都是日常动作。
   *
   * `opts.hostsMenus` ＝ 这一层是**宿主面**（住着真编辑器的工作面，如搜索浮层）：
   * 从它里面开出的菜单住在它上面，开菜单不拆它。普通信息浮层不要传。
   */
  openPopover(
    render: (host: HTMLElement) => void,
    anchor: (() => DOMRect | null) | null,
    onClose?: () => void,
    trigger?: { el?: HTMLElement; key?: string },
    placement: 'below' | 'left' | 'right' | 'over' = 'below',
    opts?: {
      hostsMenus?: boolean
      width?: number | MenuWidthTier
      align?: 'left' | 'center' | 'right'
      passThrough?: boolean
    },
  ): void {
    /**
     * **同一颗触发器再点一次＝收起**（toggle）：入口按钮就是这层浮层的开关，
     * 先拆再建等于每次点都让它重滑进来一次（与 `openMenu` 同一条判据、同一处收口）。
     *
     * 身份优先按 `key`（正文里的原子随重渲染整颗换新节点，节点靠不住；run id 才稳），
     * 没有 key 的（chrome 里的按钮）按元素本身。两边都不给＝老行为：先关再开。
     */
    const same =
      trigger &&
      ((trigger.key !== undefined && this.popTriggerKey === trigger.key) ||
        (trigger.key === undefined && trigger.el !== undefined && this.popTriggerEl === trigger.el))
    if (this.popEl && same) {
      this.closePopover()
      return
    }
    /**
     * 新浮层的锚点常常住在**正要被拆掉的旧面里**（中心筛选里的「编辑条件…」开条件树）：
     * 先量一次新锚点、并记下旧面的实时锚点，再拆旧面。拆完若新锚点已不在树上，
     * 就继承旧面的实时锚点——否则 placePopover 会因锚点消失当场把新面关掉，
     * 表现为「点编辑条件没反应」，而滚动时旧面原本指向的那处仍是正确参照。
     */
    const beforeAnchor = anchor?.() ?? null
    const inheritedAnchor = beforeAnchor !== null ? (this.popAnchor ?? this.menuAnchorFn) : null
    this.closePopover()
    // 同屏只留最后打开的那一个瞬时面（与 `openMenu` 收在同一处，理由见那里）：
    // 菜单里点「视图选项…」等入口时，旧菜单不能留在浮层背后继续接 Esc／点外关闭。
    this.closeMenu()
    this.popTriggerEl = trigger?.el ?? null
    this.popTriggerKey = trigger?.key
    const box = document.createElement('div')
    box.className = 'popover'
    // 浮层是对话框：它里面有可编辑的字段，读屏与键盘导航都该知道「这是一层」
    box.setAttribute('role', 'dialog')
    if (opts?.width !== undefined) box.style.width = CSS.px(resolveMenuWidth(opts.width)).toString()
    render(box)
    document.body.appendChild(box)
    registerOverlayRoot(box)
    this.popEl = box
    this.popDetached = false
    this.popHostsMenus = opts?.hostsMenus === true
    this.popAlign = opts?.align ?? 'left'
    this.popPassThrough = opts?.passThrough === true
    this.popClose = onClose ?? null
    this.popAnchor = anchor?.() !== null ? anchor : (inheritedAnchor ?? anchor)
    this.popPlacement = placement
    /**
     * 焦点归还：浮层本身**不抢**焦点（只有里面的输入框在 autofocus 时才会拿走），
     * 但用户一旦点进去，关掉之后就没人负责把焦点还回来。见 `ui/focus-return.ts`。
     */
    this.popFocus = captureFocus()
    this.placePopover()
    this.popFallback = this.beginAnchorFallback(this.popAnchor?.() ?? null, trigger?.el ?? null)
    // 窗口尺寸变了要重算（拖窗口边是桌面端常态）；正文滚动同理
    window.addEventListener('resize', this.reflow)
    window.addEventListener('scroll', this.reflow, true)
    // 量可变内容区的自然高度，夹短外壳不应再次触发自己的尺寸观察。
    const content = box.querySelector(':scope > [data-popover-content]')
    this.popResize = new ResizeObserver(() => {
      if (this.popFollow && (!content || this.popFallback?.scrolled)) this.followPopover()
      else this.placePopover()
    })
    this.popResize.observe(content ?? box)
  }

  /**
   * 按当前锚点重算浮层位置。
   *
   * ⚠️ **锚点元素没了就关掉浮层**（而不是留着它悬空）：目标那一块被删掉、
   *    或承载它的 DOM 离树时，一个「指向不存在的东西」的浮层比没有浮层更糟。
   *    滚动出视口不算消失：跟随路径用 `followPopover` 保持固定偏移，由视口裁切，
   *    滚回来自动复原。
   */
  private placePopover(): void {
    const box = this.popEl
    if (!box || this.popDetached) return
    const anchor = this.popAnchor?.() ?? null
    if (this.popAnchor && !anchor) {
      this.closePopover()
      return
    }
    this.placeBox(box, anchor, this.popPlacement, this.popAlign)
    this.popFollow = this.offsetOf(box, anchor)
  }

  /** 浮层随锚点滚动：保持打开那一刻的相对偏移，出屏裁切、滚回复原 */
  private followPopover(e?: Event): void {
    const box = this.popEl
    if (!box || this.popDetached || !this.popFollow) return
    const anchor = this.liveAnchor(this.popFallback, this.popAnchor?.() ?? null, e)
    if (!anchor) {
      this.closePopover()
      return
    }
    this.followBox(box, anchor, this.popFollow)
  }

  private followToolPopover(e?: Event): void {
    if (!this.toolEl || !this.toolFollow) return
    const anchor = this.liveAnchor(this.toolFallback, this.toolAnchor?.() ?? null, e)
    if (!anchor) {
      this.closeToolPopover()
      return
    }
    this.followBox(this.toolEl, anchor, this.toolFollow)
  }

  private placeToolPopover(): void {
    const box = this.toolEl
    if (!box) return
    const anchor = this.toolAnchor?.() ?? null
    if (!anchor) {
      this.closeToolPopover()
      return
    }
    this.placeBox(box, anchor, this.toolPlacement, this.toolAlign)
    this.toolFollow = this.offsetOf(box, anchor)
  }

  private placeBox(
    box: HTMLElement,
    target: DOMRect | null,
    placement: 'below' | 'left' | 'right' | 'over',
    align: 'left' | 'center' | 'right',
  ): void {
    const { vw, vh, rect } = fixedSpace(box)
    const anchor = target && rect(target)
    // 两侧都放不下就把浮层夹短到较大的一侧（内部滚动）：宁可短一点，也不要盖住
    // 触发它的那颗按钮（盖住 = 点它收不回，只剩 Esc；place() 那条菜单路同理）
    let boxH = box.offsetHeight
    if (anchor && placement !== 'over') {
      const gapP = 8
      const cap = Math.max(vh - anchor.bottom - gapP - 8, anchor.top - gapP - 8)
      /**
       * 量全高用 `scrollHeight`（被夹高时它仍报内容全高），不再先清 `maxHeight` 再量：
       * 清空那一瞬若读 `offsetHeight` 强制中间布局，滚动溢出消失 → `scrollTop` 被夹回 0
       * 且设回夹高也不恢复——弹层里往下滚就回弹（实测程序化滚到底 200ms 内回 0）。
       * 值没变就不写样式：滚动事件每次都会走到这里，不写就不会动布局。
       */
      const contentH = Math.max(boxH, box.scrollHeight)
      // ~2px 容差：盒高取整与 maxHeight 小数来回差 1px 时，不夹/夹住两态会每帧互换
      // （ResizeObserver 再触发 placePopover ⇒ 无限振荡；弹出面板永远「不稳定」）。
      const clampSlack = 2
      if (contentH > cap + clampSlack && cap > 120) {
        const v = CSS.px(cap).toString()
        if (box.style.maxHeight !== v) {
          box.style.maxHeight = v
          /**
           * **夹短就必须滚，否则内容画到卡片外面**：`max-height` 只压盒子，
           * 内容照旧溢出（`.popover` 没有 overflow）。视口越矮夹得越狠，越界越多
           * （桌面端小窗口 ＝ 一整行图标漏在卡片下方）。x 轴压住：两个轴里只要
           * 一个不是 `visible`，另一个的 `visible` 会算成 `auto`——真滚动条吃掉宽度时
           * 固定面宽的子树会横溢，宁可裁掉那一截也不要横滚。
           */
          box.style.overflowY = 'auto'
          box.style.overflowX = 'hidden'
          box.style.overscrollBehavior = 'contain'
        }
        boxH = cap
      } else if (box.style.maxHeight && (cap <= 120 || contentH < cap - clampSlack)) {
        box.style.maxHeight = ''
        box.style.overflowY = ''
        box.style.overflowX = ''
        box.style.overscrollBehavior = ''
        boxH = box.offsetHeight
      }
    }
    const at =
      placement === 'over' || placement === 'below'
        ? placeNear({
            boxW: box.offsetWidth,
            boxH,
            vw,
            vh,
            anchor,
            side: placement,
            align,
            gap: 8,
            pad: 8,
          })
        : placeBeside({
            boxW: box.offsetWidth,
            boxH,
            vw,
            vh,
            anchor,
            side: placement,
            align: 'start',
            gap: 8,
            pad: 8,
          })
    box.style.left = CSS.px(at.left).toString()
    box.style.top = CSS.px(at.top).toString()
  }

  /** 重算落位（`resize`／`scroll` 的监听体；箭头函数保证 `this` 与解绑是同一个引用） */
  private reflow = (e?: Event): void => {
    if (e?.type === 'resize') return this.reflowPopover()
    if (this.popFollow) this.followPopover(e)
    else this.placePopover()
    if (this.toolFollow) this.followToolPopover(e)
    else this.placeToolPopover()
  }

  /**
   * 用户把浮层拖离锚点后调用：从此不再跟随（滚动/窗口尺寸/内容长高都不重算落位），
   * 位置归用户、开着直到它自己关掉。手势本身归拖拽发起方，这里只收跟随三件套，
   * 漏一件都会出现「拖一下又被弹回锚点」。
   */
  detachPopover(): void {
    if (!this.popEl || this.popDetached) return
    this.popDetached = true
    this.popAnchor = null
    this.popFollow = null
    this.popFallback = null
    window.removeEventListener('resize', this.reflow)
    window.removeEventListener('scroll', this.reflow, true)
    this.popResize?.disconnect()
    this.popResize = null
  }

  closePopover(): void {
    window.removeEventListener('resize', this.reflow)
    window.removeEventListener('scroll', this.reflow, true)
    this.popResize?.disconnect()
    this.popResize = null
    const box = this.popEl
    const close = this.popClose
    this.popClose = null
    this.popDetached = false
    this.popAnchor = null
    this.popFollow = null
    this.popFallback = null
    this.popPlacement = 'below'
    this.popEl = null
    this.popHostsMenus = false
    this.popAlign = 'left'
    this.popPassThrough = false
    this.popTriggerEl = null
    this.popTriggerKey = undefined
    // 先回调、后摘 DOM：宿主在这时面对的还是仍在文档里的编辑器（收尾不靠游离节点）
    close?.()
    box?.remove()
    const fr = this.popFocus
    this.popFocus = null
    fr?.restore(box)
    this.focusToolTargetIfTop()
  }

  /**
   * 打开**持续工作层**（页内查找条）。与瞬时 `openPopover` 分开持有：
   * 不拆任何已有层，也不被任何瞬时层的打开/关闭拆掉。
   */
  openToolPopover(
    render: (host: HTMLElement) => void,
    anchor: () => DOMRect | null,
    onClose?: () => void,
    opts?: {
      placement?: 'below' | 'left' | 'right' | 'over'
      align?: 'left' | 'center' | 'right'
      /** 关闭上方瞬时层后把焦点交回这里（查找条的输入框） */
      focusTarget?: () => HTMLElement | null
    },
  ): void {
    if (this.toolEl) this.closeToolPopover()
    const box = document.createElement('div')
    box.className = 'popover'
    box.setAttribute('role', 'dialog')
    render(box)
    document.body.appendChild(box)
    registerOverlayRoot(box)
    this.toolEl = box
    this.toolAnchor = anchor
    this.toolClose = onClose ?? null
    this.toolPlacement = opts?.placement ?? 'below'
    this.toolAlign = opts?.align ?? 'left'
    this.toolFocusTarget = opts?.focusTarget ?? null
    this.toolFocus = captureFocus()
    this.placeToolPopover()
    this.toolFallback = this.beginAnchorFallback(this.toolAnchor?.() ?? null, null)
    window.addEventListener('resize', this.reflow)
    window.addEventListener('scroll', this.reflow, true)
    this.toolResize = new ResizeObserver(() => (this.toolFollow ? this.followToolPopover() : this.placeToolPopover()))
    this.toolResize.observe(box)
  }

  closeToolPopover(): void {
    if (!this.toolEl) return
    if (this.toolEl) {
      window.removeEventListener('resize', this.reflow)
      window.removeEventListener('scroll', this.reflow, true)
      this.toolResize?.disconnect()
      this.toolResize = null
    }
    const box = this.toolEl
    const close = this.toolClose
    this.toolEl = null
    this.toolAnchor = null
    this.toolFollow = null
    this.toolFallback = null
    this.toolClose = null
    this.toolFocusTarget = null
    this.toolPlacement = 'below'
    this.toolAlign = 'left'
    close?.()
    box?.remove()
    const fr = this.toolFocus
    this.toolFocus = null
    fr?.restore(box)
  }

  toolPopoverOpen(): boolean {
    return this.toolEl !== null
  }

  popoverOpen(): boolean {
    return this.popEl !== null
  }

  /** 当前信息浮层是不是非模态的（点外不关，焦点回页面照常收键） */
  popoverPassThrough(): boolean {
    return this.popEl !== null && this.popPassThrough
  }

  /** 视图几何变了（槽开合、窗口缩放）而浮层锚点是实时取值时，让调用方重算一次落位 */
  reflowPopover(): void {
    this.placePopover()
    this.placeToolPopover()
  }

  /**
   * 当前信息浮层是不是**宿主面**（住着真编辑器的工作面，如搜索浮层）。
   *
   * 判据与 `openMenu`／`openDrawer` 的 `overHost` 同一条：宿主面里开出的面住它上面，
   * 不能把宿主拆掉。打开稳定管理面（属性抽屉）时据此让出宿主，只撤瞬态浮层。
   */
  popoverHostsMenus(): boolean {
    return this.popEl !== null && this.popHostsMenus
  }

  /**
   * 这个节点是不是在当前信息气泡里（点气泡内的按钮不该被「点外面关闭」吞掉）
   */
  popoverContains(node: Node | null): boolean {
    return node !== null && (this.popEl?.contains(node) ?? false)
  }

  /**
   * 这个节点是不是当前气泡的**触发元素**。外点关闭的豁免判据：
   * 按下触发器不算「点到外面」，关与开都归触发器自己的 handler（同 `openMenu` 的 toggle）。
   */
  popoverTriggerContains(node: Node | null): boolean {
    return node !== null && (this.popTriggerEl?.contains(node) ?? false)
  }

  /* ------------------------------------------------------------ 抽屉面板 */

  openDrawer(
    title: string,
    render: (host: HTMLElement) => void,
    opts?: { headAction?: HTMLElement; onClose?: () => void },
  ): void {
    // 替换不是关闭：上一张抽屉的 onClose 不触发（新抽屉的状态调用方已经写好了，
    // 触发它等于把刚写好的状态当场清掉）
    this.drawerCloseCb = null
    this.closeDrawer(false)
    /**
     * **宿主面上的抽屉**：搜索面里点一行属性会开属性抽屉——它是在这一面里做事，
     * 不能压到宿主底下去（搜索浮层的 z 比抽屉高，整块抽屉会被盖住＝点了没反应）。
     * 与菜单同一条判据（见 `openMenu`），只是派生面换成了抽屉。
     */
    const overHost = (this.popEl !== null && this.popHostsMenus) || this.toolEl !== null
    const box = document.createElement('div')
    box.className = 'drawer'
    if (overHost) box.classList.add('drawer-over-host')
    box.setAttribute('role', 'dialog')
    const head = document.createElement('div')
    head.className = 'drawer-head'
    const t = document.createElement('span')
    t.className = 'ui-ellipsis ui-ellipsis-grow'
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'ghost'
    close.textContent = '✕'
    close.addEventListener('click', () => this.closeDrawer())
    head.append(t)
    if (opts?.headAction) head.append(opts.headAction)
    head.append(close)
    const body = document.createElement('div')
    body.className = 'drawer-body'
    render(body)
    box.append(head, body)
    document.body.appendChild(box)
    registerOverlayRoot(box)
    this.drawerEl = box
    this.setDrawerTitle(title)
    this.drawerOverHost = overHost
    this.drawerCloseCb = opts?.onClose ?? null
    this.drawerFocus = captureFocus()
  }

  setDrawerTitle(title: string): void {
    const box = this.drawerEl
    if (!box || box.getAttribute('aria-label') === title) return
    const label = box.querySelector<HTMLElement>(':scope > .drawer-head > span')
    if (!label) return
    box.setAttribute('aria-label', title)
    label.textContent = title
    label.title = title
  }

  closeDrawer(animate = true): void {
    const box = this.drawerEl
    this.drawerEl = null
    this.drawerOverHost = false
    const close = this.drawerCloseCb
    this.drawerCloseCb = null
    // 先回调、后摘 DOM：宿主在此刻面对的还是仍在文档里的那张抽屉（与 popover 同一条）
    close?.()
    // 状态立即归零（drawerOpen/Esc 判据不再看它）；DOM 走完退场动画再摘。
    // 紧接着要开下一张（openDrawer 先关再开）时不动画：两张同屏交叉滑没有意义。
    if (box) {
      if (animate) dismissFloating(box)
      else box.remove()
    }
    const fr = this.drawerFocus
    this.drawerFocus = null
    fr?.restore(box)
    this.focusToolTargetIfTop()
  }

  drawerOpen(): boolean {
    return this.drawerEl !== null
  }

  /** 菜单开着吗（外点分发判「最上面一层是谁」用，与 drawerOpen 同形） */
  menuOpen(): boolean {
    return this.open
  }

  /**
   * 抽屉是不是压着它下面的宿主面（搜索浮层）：这时它在浮层之上，外点先收它；
   * 普通抽屉（浮层在它之上）则先收浮层。判据与 Esc 的分层同一条（见构造器）。
   */
  isDrawerOverHost(): boolean {
    return this.drawerEl !== null && this.drawerOverHost
  }

  /* ------------------------------------------------------------ 确认框 */

  /**
   * **后果性操作的确认框**：一句后果 ＋ 两颗按钮。破坏性动作的最后一道闸——
   * 它只负责「让用户在知道后果的前提下再说一次要」，不做任何选择（选择是菜单的事）。
   *
   * 三条交互纪律（与菜单/抽屉同源）：
   *   · `Esc` ＝ 取消（构造器的 Esc 分支里它排在抽屉前面：它在最上层）；
   *   · 点背板 ＝ 取消——确认框是问句，不是陷阱，「反悔」必须有一条不用瞄准的出路；
   *   · 焦点落在确认钮上：键盘流 Enter 直接确认；关掉后焦点归还原处。
   */
  confirm(o: {
    title: string
    /** 后果文案：写清会发生什么、能不能反悔（后果性操作的确认文案不可减） */
    body?: string
    confirmLabel: string
    cancelLabel?: string
    /** 危险动作：确认钮用警示色（删除类） */
    danger?: boolean
    onConfirm: () => void
    /** 取消／Esc／点背板关闭时回调（确认钮关闭不触发） */
    onCancel?: () => void
  }): void {
    this.closeConfirm()
    const backdrop = document.createElement('div')
    backdrop.className = 'confirm-backdrop'
    // 只有**按在背板本身**才算「点到外面」：盒子里的按钮冒泡上来时不能抢先关框
    //（关在 click 之前，那颗按钮就永远等不到自己的 click——实测踩过）。
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) this.closeConfirm()
    })

    const box = document.createElement('div')
    box.className = 'confirm'
    box.setAttribute('role', 'alertdialog')
    if (o.danger) box.dataset.danger = '1'

    const head = document.createElement('div')
    head.className = 'confirm-head'
    const icon = document.createElement('span')
    icon.className = 'confirm-icon'
    icon.setAttribute('aria-hidden', 'true')
    const iconName = o.danger ? 'trash-2' : 'info'
    renderIcon(icon, `lucide:${iconName}`, iconName, 'md')
    const title = document.createElement('div')
    title.className = 'confirm-title'
    title.textContent = o.title
    head.append(icon, title)
    box.appendChild(head)
    if (o.body) {
      const body = document.createElement('div')
      body.className = 'confirm-body'
      body.textContent = o.body
      box.appendChild(body)
    }

    const row = document.createElement('div')
    row.className = 'confirm-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'confirm-cancel'
    cancel.textContent = o.cancelLabel ?? t('ui.confirm.cancel')
    cancel.addEventListener('click', () => this.closeConfirm())
    const ok = document.createElement('button')
    ok.type = 'button'
    ok.className = 'confirm-ok'
    ok.textContent = o.confirmLabel
    ok.addEventListener('click', () => {
      const onConfirm = o.onConfirm
      this.closeConfirm(false)
      onConfirm()
    })
    row.append(cancel, ok)
    box.appendChild(row)

    // Enter ＝ 确认（焦点在确认钮上时浏览器本来就会做；这里把整框变成键盘可完成的）
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      e.preventDefault()
      ok.click()
    })

    backdrop.appendChild(box)
    document.body.appendChild(backdrop)
    registerOverlayRoot(backdrop)
    this.confirmEl = backdrop
    this.confirmFocus = captureFocus()
    this.confirmCancel = o.onCancel ?? null
    requestAnimationFrame(() => ok.focus())
  }

  closeConfirm(cancel = true): void {
    const backdrop = this.confirmEl
    const onCancel = this.confirmCancel
    this.confirmEl = null
    this.confirmCancel = null
    if (backdrop) backdrop.remove()
    const fr = this.confirmFocus
    this.confirmFocus = null
    fr?.restore(backdrop)
    this.focusToolTargetIfTop()
    if (cancel) onCancel?.()
  }

  confirmOpen(): boolean {
    return this.confirmEl !== null
  }

  /* ------------------------------------------------------------ toast */

  /**
   * 一条提示。给了 `action`（一个或几个）就是**可执行提示条**：不急着消失（8s），
   * 点按钮先跑动作再收起——「说一句」与「给一个出口」是同一条链路。
   */
  toast(
    text: string,
    kind: 'ok' | 'warn' | 'info' = 'info',
    action?: { label: string; run: () => void } | readonly { label: string; run: () => void }[],
  ): void {
    const actions = action === undefined ? [] : Array.isArray(action) ? (action as readonly { label: string; run: () => void }[]) : [action as { label: string; run: () => void }]
    if (!this.toastEl) {
      const c = document.createElement('div')
      c.className = 'toasts'
      document.body.appendChild(c)
      this.toastEl = c
    }
    const t = document.createElement('div')
    t.className = `toast toast-${kind}`
    // 带色点的胶囊反馈：结果类型由点色说明（成功绿 / 提醒橙 / 说明灰），文字仍是主角
    const dot = document.createElement('span')
    dot.className = 'toast-dot'
    dot.setAttribute('aria-hidden', 'true')
    const dotIcon = kind === 'ok' ? 'check' : 'info'
    renderIcon(dot, `lucide:${dotIcon}`, dotIcon, 'sm')
    const msg = document.createElement('span')
    msg.className = 'toast-msg'
    msg.textContent = text
    t.append(dot, msg)
    for (const act of actions) {
      t.dataset.action = '1'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'toast-action'
      button.textContent = act.label
      button.setAttribute('aria-description', text)
      button.addEventListener('click', () => {
        act.run()
        t.classList.add('out')
        setTimeout(() => t.remove(), 300)
      })
      t.appendChild(button)
    }
    this.toastEl.appendChild(t)
    const life = actions.length > 0 ? 8000 : 4000
    setTimeout(() => t.classList.add('out'), life)
    setTimeout(() => t.remove(), life + 600)
  }

  closeAll(): void {
    this.closeMenu()
    this.closePopover()
    this.closeDrawer()
    this.closeToolPopover()
    this.selPending = null
    // 「关掉所有浮层」不是某个面在说话：强制释放这条唯一的所有权
    if (this.selOwner.release()) this.removeSelectionBar()
  }

  anyOpen(): boolean {
    return this.open || this.popoverOpen() || this.drawerOpen() || this.toolPopoverOpen()
  }

  /**
   * **命令键要不要放行给覆盖层里的编辑器**。
   *
   * 覆盖层默认接管按键（菜单有 ↑↓/↵、抽屉与信息浮层里的输入框要打字）。但信息浮层
   * 里可以放一台**真编辑器**（搜索面的右列预览）：焦点在它的可编辑宿主里时，
   * `↵`／`Tab`／`⌘Z` 必须归编辑器，否则「能进不能出」。
   *
   * 三条边界：菜单／抽屉开着时一律不放行（它们自己有按键语义）；焦点在浮层的
   * `<input>` 上时不放行（那是搜索框/表单）；普通浮层焦点离开时也不放行。
   * 例外是非模态浮层（`passThrough`）：焦点回到正文后页面按键照常走键位表。
   */
  allowsEditorKeys(): boolean {
    if (this.open || this.drawerEl) return false
    const active = document.activeElement
    const inBox = (box: HTMLElement) => active instanceof Node && box.contains(active)
    if (this.popEl) {
      // 非模态瞬时浮层：焦点不在它里面（可在持续查找条里）时放行
      if (this.popPassThrough && !inBox(this.popEl)) return true
      return active instanceof HTMLElement && inBox(this.popEl) && active.isContentEditable
    }
    if (this.toolEl) {
      // 持续工作层（查找条）：只在输入面拿焦点时收键；焦点在正文时照常走键位表
      if (!inBox(this.toolEl)) return true
      return active instanceof HTMLElement && active.isContentEditable
    }
    return false
  }

  macLabel(key: string): string {
    return keyLabel(key, this.isMac())
  }
}

/**
 * 命令面板的行：**全部命令**（含没有任何键位的），键位只作为提示。
 *
 * 空查询时把「最近执行」的名单置顶（同样只列未隐藏的命令；顺序＝名单顺序）——
 * 面板是搜索工具不是浏览页，全量平铺没人看，顶部那段才是「再来一次」的入口。
 * 有查询词时收起最近段：搜索结果里同一命令出现两次只会互相稀释。
 * 过滤在这里做（调用方经 `onQuery` 回填），空间与浮层自带的过滤同款：标题＋命令名。
 */
export function paletteRows(
  decls: CommandDecl[],
  keyHints: Map<string, string>,
  opts: { recents?: string[]; query?: string; extra?: Row[] } = {},
): Row[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  const row = (d: CommandDecl, id: string): Row => ({
    id,
    label: d.title,
    ...(q !== '' ? { parts: markNameParts(d.title, q) } : {}),
    // 右列只放**键位**：命令名 hint 每行挂一串 `core.*` 是噪声，搜得到靠召回（title+name+keywords
    // 都进过滤），不靠每行展示机器名。键位是这行「还有更快的路」的信号，才值得占右列。
    icon: CATEGORY_ICONS[d.category],
    group: `palette/${d.category}`,
    command: d.name,
    keyHint: keyHints.get(d.name),
  })
  const visibleDecls = decls.filter((d) => !d.hidden)
  const byName = new Map(visibleDecls.map((d) => [d.name, d]))
  const recent =
    q === ''
      ? (opts.recents ?? [])
          .map((n) => byName.get(n))
          .filter((d): d is CommandDecl => d !== undefined)
          .map((d) => row(d, `recent//${d.name}`))
      : []
  // 投影行（如自动化）与静态声明同一张列表、同一个过滤与排序——投影不是第二张命令表。
  // `searchOnly` 行只在有查询词时出现：未固定的动作不铺在浏览列表里，但按名字仍搜得到。
  const extra = (opts.extra ?? [])
    .filter((r) => (q === '' ? !r.searchOnly : fieldsTermsMatch([r.label, r.hint ?? '', r.search ?? ''], q)))
    .map((r) => (q !== '' && !r.parts ? { ...r, parts: markNameParts(r.label, q) } : r))
  const rest = [...visibleDecls
    // 召回面：标题＋命令名＋搜索别名（keywords 一直在册却只在斜杠菜单里用——
    // 「加粗/bold」搜不到是同一条召回的两个面，这里收掉这个不对称）；多词 AND 且每词可发音
    .filter((d) => q === '' || fieldsTermsMatch([d.title, d.name, ...(d.keywords ?? [])], q))
    .map((d) => row(d, d.name)), ...extra]
    .sort(
      (a, b) =>
        (a.group ?? '').localeCompare(b.group ?? '') ||
        (a.order ?? 100) - (b.order ?? 100) ||
        a.label.localeCompare(b.label),
    )
  return [...recent, ...rest]
}
