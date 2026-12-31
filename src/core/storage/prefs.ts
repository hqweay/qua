/**
 * 本地偏好：按主语分两类——本机（主题／键位／最近…）与库（布局／视图看法／固定…）。
 * 主子表在 `state-subject.ts`（`STATE_SUBJECT`），这里只负责形状兜底与默认。
 * 与「库里有几块」无关：库字节里不带 `prefs`（`shape.ts` 保证），这里也不碰库形状。
 */

/**
 * 主题三档：**跟随系统 / 亮 / 暗**。
 * 默认 `system`：颜色由 CSS 的 `color-scheme` ＋ `light-dark()` 决定，JS 只记档位、不切类。
 *
 * ⚠️ **不再有 `skin`**（2026-10-20）：甲／乙／丙三套内建皮肤整体删除，
 *    内建只保留一种「中性现代大纲」。观感要调就改 token，不再按皮肤分叉。
 */
import { normalizeSplitLayouts, type SplitNode } from '../views/split-layout.ts'
import { normalizeFontFamily } from '../infra/font-family.ts'
import { normalizeClosedTabs, type ClosedTab } from '../views/closed-tabs.ts'
import { DEFAULT_TAB_BAR, normalizeTabBar, type TabBarPrefs } from '../views/tab-bar.ts'
import { EMPTY_AI_PREFS, normalizeAiPrefs, type AiPrefs } from '../ai/config.ts'
import { normalizeAiRecipes, type AiRecipe } from '../ai/recipe.ts'
import { defaultAssistantSessions, normalizeAssistantSessions, type AssistantSessionsState } from '../ai/assistant-sessions.ts'
import type { SecLayout } from '../query/feed.ts'
import { canonicalNode, isQueryNode } from '../query/query.ts'
import type { DerivedViewKind } from '../views/view.ts'
import { DERIVED_VIEW_KINDS } from '../views/view.ts'
import { canonicalMountEntries, type MountEntry } from '../views/mount.ts'
import type { FoldState, PageMode } from '../model/model.ts'
import type { EnterStyle } from '../model/tree.ts'
import { canFillTab, canonicalDockEntries, DEFAULT_DOCK_TAB_ID, dockKey, isRetiredDocTreeCommand, isRetiredDocTreeEntry, settleFullTabs, uniqueDockTabId, type BarPins, type DockEntry, type DockTab } from '../views/dock.ts'
import type { FoldSnapshot } from '../views/fold-sync.ts'
import type { FilterPreset } from '../views/quick-filter.ts'
import type { PropsLineDensity } from '../props/props.ts'
import { DEFAULT_BOSS_KEY, normalizeBossKey } from '../infra/boss-key.ts'
import { DEFAULT_CALENDAR_DISPLAY, normalizeCalendarDisplay, type CalendarDisplayPrefs } from '../infra/calendar-display.ts'
import {
  legacySlotCards,
  legacySoloOf,
  migrateLegacyPinnedCards,
  migratePrefs,
  migrateSeededDefaultCards,
  migrateTopbar,
} from '../migrations/prefs.ts'
import { DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID } from '../theme/builtin.ts'
import { isThemeId } from '../theme/definition.ts'
import { normalizeCustomThemes, type CustomTheme } from '../theme/custom.ts'
import { PLUGIN_ID_RE } from '../plugin/manifest.ts'
import { emptyRowPrefs, normalizeRowPrefs, type RowPrefs } from '../infra/row-prefs.ts'
import { normalizeFrame, type WindowFrame } from '../infra/window-frame.ts'
import { DEFAULT_CARD_PREFS, normalizeCardPicks, normalizeCardPrefs, type CardPick, type CardPrefs } from '../cards/prefs.ts'
export type { BarPins }


export type ThemeMode = 'system' | 'light' | 'dark'

/**
 * 阅读面的一次位置：第几页 ＋ 页内比例。
 *
 * PDF 的 locator（`_cite`）是**引用**的锚，零维护；这一格是**我自己读到哪**，
 * 只服务「离开再回来」——两者不共用形状，也不互相写入。
 * EPUB 接入时另加 `cfi` 分支（kind 判别），不让两种格式的位置压成半对半错的一格。
 */
export interface ReadingProgress {
  page: number
  /** 页内纵向比例（0..1）；用于比「页」更细腻的续读点 */
  frac: number
  /**
   * 这本书一共几页（读到那一刻的读数）。
   *
   * 进度条要的是百分比，而 `page` 自己算不出百分比。它不从引擎现取：
   * 书卡不许启引擎（那正是卡只画元数据的原因）。没读过 ⇒ 没有这一格 ⇒ 不画进度条，
   * 不假装「0%」（「没读过」与「读到开头」是两件事）。
   */
  pages?: number
}

/**
 * 「读到哪」→ 0..1 的进度（书卡进度条与未来任何阅读进度读数共用这一份）。
 *
 * 没有 `pages` ⇒ `null`：「没读过」不画成 0%。百分比的分母是上一次读到的总页数，
 * 不是此刻问引擎——书卡不许启引擎。
 */
export function readingFractionOf(p: ReadingProgress | undefined): number | null {
  if (!p || !p.pages || p.pages < 1) return null
  return Math.min(1, Math.max(0, (p.page - 1 + p.frac) / p.pages))
}

/**
 * EPUB 的阅读字号档（根字号倍率）。
 *
 * 只做三档、不做滑杆：阅读偏好是「这台机器怎么读」，与主题同一层；三档足够
 * 覆盖小/标准/大，而滑杆会让每一本书都在一个连续值上漂。PDF 不在这一轴——
 * 固定版式的「放大」是整页缩放，不是字号。
 */
export const READER_FONT_SCALES = [0.85, 1, 1.2] as const

/** 缺省 1；坏值/越界值吸附到最近的一档，不把非法值带进引擎。 */
export function normalizeReaderFontScale(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1
  let best: number = 1
  for (const s of READER_FONT_SCALES) {
    if (Math.abs(s - v) < Math.abs(best - v)) best = s
  }
  return best
}

/**
 * 一条**保存的搜索**：用户主动保存的原始查询串。
 *
 * `query` 原样保存（只削外层空白）：未来的作用域语法由搜索服务在运行时解析，
 * 保存层不认识它、也不在保存时把它编译成 AST。这样语法升级不需要迁移旧书签，
 * 一条查询的含义也不会被保存那一刻的解析器冻住。
 *
 * `name` 是可选的显示名；缺省直接用 `query`。
 */
/** 幂等窗口的一条：`key` 含库口径，`fp` 是参数指纹，`reply` 是上次的整份回执。 */
export interface ApiIdempotencyEntry {
  key: string
  fp: string
  reply: unknown
  at: number
}

export interface SavedSearch {
  id: string
  query: string
  name?: string
}

/** 数值偏好归一：坏值回默认，夹到 [min, max] 并吸附到步进 */
function clampStep(raw: unknown, min: number, max: number, step: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  const clamped = Math.min(max, Math.max(min, raw))
  const snapped = Math.round(clamped / step) * step
  return Number(snapped.toFixed(4))
}
export const normalizeUiFontSize = (raw: unknown): UiFontSizePref =>
  raw === 'small' || raw === 'large' ? raw : 'default'
export const normalizeDocFontSize = (raw: unknown): number => clampStep(raw, 12, 20, 0.5, 14.5)
export const normalizeDocLineHeight = (raw: unknown): number => clampStep(raw, 1.4, 2.4, 0.05, 1.85)
export const normalizeDocParaGap = (raw: unknown): number => clampStep(raw, 0, 24, 2, 0)

export interface LibraryDocPrefs {
  /** false ＝ 跟着「文档」那一组走，下面四项不生效 */
  own: boolean
  fontFamily: string
  fontSize: number
  lineHeight: number
  paraGap: number
  /** 下级卡片放在正文下面还是上面 */
  cards: 'below' | 'above'
}

/** 单独设置时的起点：读长文用的，比大纲疏朗一档 */
export const DEFAULT_LIBRARY_DOC: LibraryDocPrefs = { own: false, fontFamily: '', fontSize: 16, lineHeight: 1.8, paraGap: 6, cards: 'below' }

export function normalizeLibraryDoc(raw: unknown): LibraryDocPrefs {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<LibraryDocPrefs>
  const base = DEFAULT_LIBRARY_DOC
  return {
    own: p.own === true,
    fontFamily: normalizeFontFamily(p.fontFamily),
    fontSize: clampStep(p.fontSize, 12, 20, 0.5, base.fontSize),
    lineHeight: clampStep(p.lineHeight, 1.4, 2.4, 0.05, base.lineHeight),
    paraGap: clampStep(p.paraGap, 0, 24, 2, base.paraGap),
    cards: p.cards === 'above' ? 'above' : 'below',
  }
}

/** 动效档位（设备态）：克制＝切换即时、只有拖拽带动画；丰富＝开合/展开/悬停也带动画 */
export type MotionPref = 'low' | 'high'
/** 界面字号阶梯（设备态，三档；只改界面字号 token，不动文档） */
export type UiFontSizePref = 'small' | 'default' | 'large'

export type TagPin = { recipeId: string } | { automationId: string }

export function tagPinOf(raw: unknown): TagPin | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 1) return null
  if ('recipeId' in raw && typeof raw.recipeId === 'string' && raw.recipeId.trim()) return { recipeId: raw.recipeId }
  if ('automationId' in raw && typeof raw.automationId === 'string' && raw.automationId.trim()) return { automationId: raw.automationId }
  return null
}

function normalizeTagPins(raw: unknown): Record<string, TagPin> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const pins = new Map<string, TagPin>()
  for (const [tagId, value] of Object.entries(raw)) {
    const pin = tagPinOf(value)
    if (tagId.trim() && pin) pins.set(tagId, pin)
  }
  return Object.fromEntries(pins)
}

export const subjectRelationOrderKey = (libraryId: string, id: string, side: 'parents' | 'children') =>
  `${libraryId}:${side}:${id}`

function normalizeSubjectRelationOrders(raw: unknown): Record<string, string[]> {
  const orders: Record<string, string[]> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return orders
  for (const [key, ids] of Object.entries(raw)) {
    if (!/^[^:]*:(parents|children):.+$/.test(key) || !Array.isArray(ids)) continue
    const order = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))]
    if (order.length > 1) orders[key] = order
  }
  return orders
}

export interface Prefs {
  /** 主题三档；设备状态，不入 KB */
  theme: ThemeMode
  /**
   * 亮色时用的主题 id（内置、自己调的或插件带来的）；设备态，不随库走。
   * 缺省＝内置默认亮色（旧设备字节没有这两格时按缺省）。
   */
  lightTheme: string
  /** 暗色槽选中的主题 id；系统模式按 OS 亮暗分别取亮/暗槽 */
  darkTheme: string
  /** 库默认主题（库态）：这个库推荐的亮/暗槽主题 id；本机未显式选择时采用，换机器跟着库走 */
  libraryTheme: Partial<Record<'light' | 'dark', string>>
  /** 本机是否显式选过亮/暗槽主题（设备态）：true ⇒ 本机覆盖优先于库默认 */
  themeCustomized: { light: boolean; dark: boolean }
  /**
   * **本机启用的插件**（设备态）：插件文件夹名 → 启用那一刻整个包的指纹。
   * 指纹对不上 ＝ 文件变过，要重新确认才跑；换设备也要各自确认。
   */
  pluginsEnabled: Record<string, string>
  /** 本机信任的 HTML 块（设备态）：`块 id|来源标识`，最近的在后；换电脑或换来源目标要重新确认 */
  widgetTrust: string[]
  /** 插件设置项的现值（设备态）：插件文件夹名 → 键 → 值；类型与取值范围在读的时候按声明核 */
  pluginSettings: Record<string, Record<string, string | number | boolean>>
  /**
   * 插件行在斜杠/块菜单里的隐藏与顺序（设备态）：插件只装在这台电脑上，
   * 引用插件命令的摆放也不能跟库同步到另一台机器去。
   */
  bindingRowPrefs: RowPrefs
  /**
   * **界面语言**（设备态）：`null` ＝ 跟系统语言（首次启动自动选），`zh`／`en` ＝ 用户显式选过。
   *
   * 为什么设备态而非库状态：它回答「这一台机器用什么语言看」，跟着库走会让同一份内容
   * 在别人的机器上换语言。切换走整页重载（命令表在 import 时就取走了文案）。
   */
  locale: 'zh' | 'en' | null
  /**
   * **日记日期写法**（设备态）：`date-pattern.ts` 的占位符，如 `yyyy年M月d日 EEE`。
   *
   * 空串＝跟随界面语言的长日期（含短周几）。为什么跟语言同层而不是跟库走：它回答
   * 「这一台机器/这个人怎么读日期」，与内容无关；换库不该换写法；换机器（或换语言）
   * 可以。它只影响显示，日期的身份仍是 `_date`。
   */
  journalDateFormat: string
  /**
   * **日历显示偏好**（设备态）：周起始、周数、农历与节日开关。
   * 与 `journalDateFormat` 同一条：回答「这一台机器怎么读日期」，不进库、不参与同步。
   */
  calendar: CalendarDisplayPrefs
  /**
   * 日记流的段排列（设备级视图状态，不进 KB——日记流非块、无 props 可挂，与 dock 开关同位）。
   * 值域首版只认 `column`／`row`（grid 轴已定、入口未做）。
   */
  feedLayout: SecLayout
  /** 日记面板的那几栏（库态：引用这个库的 tab/对象；与设备态的 `feedLayout` 不是同一主语）。 */
  journalMounts: MountEntry[]
  /**
   * 命令面板里**固定（常用）的手动自动化 id**，按固定先后排序。
   *
   * **库态**：它引用的是这个库的 automation id、回答「这个库里哪些动作常用」，
   * 所以住 `LibraryState`（跟库同步），不进设备字节——换一台机器打开同一个库，
   * 固定还在；换一个库才是另一套。
   *
   * 空数组＝没有固定：面板按未整理形态列出全部手动自动化（兼容旧库/新用户）；
   * 一旦有固定，主列表只留固定项，其余进「更多自动化…」，完整列表永远可达。
   */
  palettePins: string[]
  /**
   * **斜杠菜单里显式加入的手动自动化 id**，按加入先后排序（库态，与 `palettePins` 同层）。
   *
   * 与面板固定不同口径：面板空名单＝未整理、列全部；斜杠是打字路径，
   * 空名单就一条不列——显式加入才出现，没加入的手动自动化只在面板／右键菜单里可达。
   */
  slashPins: string[]
  /** 标签旁显式固定的主动作，与分支条件、事件触发各自独立。 */
  tagPins: Record<string, TagPin>
  /**
   * **已保存的筛选预设**（库态）：名字 ＋ 条件树。条件按块 id 引用，跟着库走；
   * 不是块内容、不进撤销栈，也不是「这一台机器」的偏好。
   */
  filterPresets: FilterPreset[]
  /** **自己调的主题**（库态）：跟着库同步，换设备、网页版都能用；用不用、用哪套仍是本机的选择 */
  customThemes: CustomTheme[]
  /**
   * **保存的搜索**（库态）：搜索框里用户主动留下的原始查询串，最近保存的在前。
   *
   * 它是「这个库的常用入口」，换机器还在、换库不串；不是块内容，不进撤销栈。
   * 只存原文，不存结果快照，也不在保存时解析语法。
   */
  savedSearches: SavedSearch[]
  /** 闪卡：每天新卡数、目标记住率、默认顺序与分组 */
  cardPrefs: CardPrefs
  /** 闪卡悬浮窗的位置和大小（设备态）：说的是这块屏幕，换台机器没有意义 */
  cardWindow: WindowFrame
  /** 闪卡「存为常用」的范围 */
  cardPicks: CardPick[]
  /**
   * 派生栏（引用／同类／提及）的看法；键的形状见 `mountViewKey`。
   */
  mountViews: Record<string, DerivedViewKind>
  /**
   * **派生栏（引用／提及）的分组键**（库态，与 `mountViews` 同层同键）：回答「这个库的派生栏
   * 按什么分组」，跟着库走；键见 `mountViewKey`。
   */
  mountGroups: Record<string, string>
  /**
   * 目录卡各面的排序键（**偏好**，跟库走）：键是 `DirectoryFace`，值是 `name`／`time`。
   * `default` 不写盘——「没选过」与「选了先序」不是一回事，与 `mountViews` 的 `outline` 同口径。
   */

  /** 资料库目录里动过手的展开／收起（缺省：第一层展开、往下收起） */
  docTreeOpen: Record<string, boolean>
  /** 资料库文件夹页怎么摆 */
  libraryView: 'card' | 'list'
  /** 最近收录过的几页（「收录到…」排在最前） */
  docTreeRecent: string[]
  directorySorts: Partial<Record<'page' | 'tag' | 'schema' | 'automation', 'name' | 'time'>>
  /**
   * **新建页的默认模式**（库态）：大纲／文档。首次＝大纲；用户上次选的记在这里，
   * 下次打开「新建页」时先给这一个。它只影响新建，不改变已有块。
   */
  pageMode: PageMode
  /** 三槽的开关与宽度；入口条已作废 */
  dock: DockPrefs
  /** 角标默认展开？ */
  badgeOpen: boolean
  /**
   * **调试浮窗**（设备态，默认关）：右下角的调试入口与状态诊断角标是否显示。
   * 只在设置里显式开启后出现；关闭时不显示也不刷新诊断面。属于这台机器的诊断器，
   * 不进库、不参与同步。
   */
  debugOverlay: boolean
  /**
   * 运行期间自动检查更新（设备态：这一台机器怎么用）。
   * 开＝主进程定时检查＋打开关于页时检查；关＝只有手动检查。
   */
  updatesAuto: boolean
  /**
   * 已经看过的更新版本（设备态）：顶栏红点只提示**没看过**的版本；
   * 打开关于页或点击红点后清到当前 `next`。它不是内容，不进库、不参与同步。
   */
  updatesSeenVersion: string
  /**
   * **阅读进度**（设备态）：书块 id → 读到哪。
   *
   * 为什么跟设备不跟库：「此刻在哪」不该跨设备——换台机器从头开始，
   * 但换一个库不该带着另一本书的位置。键是块 id，所以库没了这一格自然不再命中。
   * 只在用户自己滚动时更新；程序化 `goTo`（回跳查摘录）不写，否则「查一下」会冲掉读到一半的位置。
   */
  readingProgress: Record<string, ReadingProgress>
  /**
   * **阅读字号倍率**（设备态）：EPUB 的根字号缩放，三档（`READER_FONT_SCALES`）。
   *
   * 与阅读进度同一条：这是「这台机器怎么读」，不是书的属性；不进库、不参与同步。
   * PDF 不读这一格（固定版式只有整页缩放）。
   */
  readerFontScale: number
  /**
   * **机器接口幂等窗口**（设备态）：外部带幂等键的调用回执存最近一百条。
   *
   * 键的形状由 dispatcher 定（库口径在键里 ⇒ 换库不串）；只存成功回执——失败不存，
   * 否则一次暂时失败会被重放成永久失败。形状归 `normalizePrefs`（坏条目丢掉）。
   */
  apiIdempotency: ApiIdempotencyEntry[]
  /**
   * 用户覆盖的键位（设备态：键位回答「这一台机器怎么用」，不进库、不参与同步）。
   *
   * 键＝绑定身份（命令＋参数），值＝新键位；`null` ＝ 摘掉这条键位。
   * 生效在**读绑定表的时候**（`core/infra/bindings.ts`），这里只存用户写下的那份。
   */
  keys: Record<string, string | null>
  /**
   * 自动化投影的键位覆盖（**库态**）：绑定身份的 args 里带 `automationId`（库对象），
   * 换一台机器打开同一个库还认、换库不带过来。与 `keys`（静态命令）身份不重叠。
   * 由 `LibraryState.keys` 挑走，不进设备字节。
   */
  libraryKeys: Record<string, string | null>
  /**
   * 命令面板「最近执行」的名单（设备态：这一台机器上跑过什么，不进库、不参与同步）。
   * 只记**从面板成功执行**的命令名，最新在前、去重封顶；形状归 `normalizePrefs`。
   */
  recentCommands: string[]
  /**
   * 图标选择器「最近使用」的名单（设备态：这一台机器上用过什么，不进库）。
   * 只记选过的图标值，最新在前、去重封顶；收藏卡从块退到设备状态的同一判据。
   */
  recentIcons: string[]
  /**
   * 最近的自定义色（hex；设备态同上）——色行上的「最近自定义」快捷点。
   * 内置板 key 不进来（板本身常驻）；跨设备的「我的色板」要色值进 KB，另行立项。
   */
  recentColors: string[]
  /**
   * `@` 候选中「最近选中」的名单（设备态：这一台机器上通过 `@` 引用过谁，不进库）。
   * 只记**在 `@` 里选中插入**过的页/块 id，最新在前、去重封顶；候选据此在同档内优先。
   * 与 `recentCommands`／`recentIcons` 同一形状：这是选择历史，不是「最近修改」。
   */
  recentMentions: string[]
  /** @deprecated 2026-10-19 起的旧形状；只用于读迁移，写一律写 `dock` */
  railOpen?: boolean
  /**
   * **块下属性区的默认密度**（设备态）：`summary` ＝ 一行摘要（`+N` 收起来），
   * `list` ＝ 一栏一行全显。
   *
   * 它是**默认值**，不是「所有块一刀切」：任何块都可以在 `propsLineMode` 里
   * 显式覆盖成另一档（双向 —— 摘要的块可以展开，清单的块也可以收起）。
   *
   * 为什么是设备态而不是内容的属性：它回答的是「**我**读得多密」——同一份内容在
   * 大屏与小屏、扫视与细读时答案不同，属于人和这一台机器；进库就会跟着库走到
   * 另一台机器（还会多一份能分叉的配置）。判据：**密度不是「这条属性是什么」**，
   * 所以它不在定义块上（定义块管 kind／format／基数）。
   */
  propsDensity: PropsLineDensity
  /**
   * **单块的显式覆盖**（设备态，与块的 `folded` 同一族：按块 id 记、不写库、不进撤销）。
   *
   * 三种状态用「键在不在」表达：
   *   · 没有这一格 ⇒ 跟随 `propsDensity`（默认档）；
   *   · `'list'` ⇒ 这一块读全（无论默认档是什么）；
   *   · `'summary'` ⇒ 这一块收成一行（**默认档是 list 时也收得回去**）。
   *
   * ⚠️ 必须是双向的：只有「展开」没有「收起」时，把默认档切到 `list` 就等于
   *    所有块被永久锁死在全显——那不是「默认值」，是「一刀切」。
   * ⚠️ 改默认档**不清**这张表：表里每一条都是用户对**某一块的显式决定**，
   *    默认值不该替用户撤销它（与「换主题不清块折叠」同一条纪律）。
   */
  propsLineMode: Record<string, PropsLineDensity>
  /**
   * **不折行的代码块**（设备态，与块的 `folded` 同一族：按块 id 记、只记偏离默认的那一档）。
   *
   * 缺省折行：代码身体的读态投影一直是 `pre-wrap`（同一个盒子里的字本来就按宽度读），
   * 写态跟上它，同一块读写两面才不是两个答案。少数「布局本身有意义」的代码
   * （宽表、对齐画）折行会把列拆散 ⇒ 这一块显式换成横向滚动。
   *
   * 为什么是设备态而不是块上的属性：它回答「**我**怎么读这一段」，随屏幕宽度与人变
   * （与 `propsDensity` 同一条判据）；写进块里会跟着库同步到另一台机器，
   * 而那块代码的内容没有因此改变。
   */
  codeNoWrap: Record<string, true>
  /**
   * **Enter 拆块风格**（设备态，默认 `roam`）：
   *   · `roam`：段中拆时左半进上方新块，原块保留 id、右半、子树；值属性随前半走；
   *   · `logseq`：原块保留左半、id、属性与子树，只有右半富文本进新块（展开有子块⇒首子，否则下一同级）。
   * 这是「这台机器上我怎么敲 Enter」的输入习惯，不写进库、不进同步。
   */
  enterStyle: EnterStyle
  /**
   * **导入静态图片时压成 AVIF**（设备态）：默认关。
   *
   * 开启后，新导入的静态 PNG / JPEG / WebP 会先在有损压缩下转成 AVIF（原图不保留、
   * 内容地址按最终字节重算）；转换失败、没有严格更小或动画图仍存原图。
   * 这是这一台机器的导入处理策略，不进库；已经同步出去的最终字节不变，
   * 既有图片也不回溯转换。
   */
  imageAvif: boolean
  /**
   * **粘贴链接时自动获取网页标题**（设备态）：默认关。
   *
   * 只对剪贴板本身就是一枚链接（整段 URL 或浏览器复制的链接）生效；开关打开后
   * 桌面版粘贴完成会在后台取网页 `<title>` 并替换链接显示文字，过程和结果都有提示。
   * 正文里的 URL 不触发取标题；这是本机行为偏好，不进库、不参与同步。
   */
  linkTitleOnPaste: boolean
  /**
   * **链接前显示站点图标**（设备态）：默认关。
   *
   * 桌面版开启后，外链前异步显示站点 favicon（主进程抓取转 data URL），
   * 成功图标有界缓存、失败/离线显示地球兜底并在下次联网或再次看到时重试；
   * 只影响显示，不写库、不参与同步。
   */
  linkFavicons: boolean
  /**
   * **后台常驻**（设备态）：默认关、不随系统自启。
   *
   * 桌面版显式开启且主进程托盘创建成功后，关闭最后一个窗口改为隐藏到系统托盘驻留，
   * 托盘点击恢复、菜单显示/完全退出；托盘不可用时不隐藏（关窗照常退出）。
   * 这是这台机器的窗口行为偏好，不进库、不参与同步。
   */
  backgroundResident: boolean
  /**
   * **模型配置**（设备态：这一台机器用谁的额度、哪个模型）。
   *
   * 配置里有凭据的影子——钥匙本身住系统钥匙串（按配置 id），不在这份 JSON 里。
   * 库会同步、会整体导出，凭据跟着库走就等于跟着每台设备走；所以这一格
   * 与它的场景映射都留在本机。判据的反面同样成立：**库态的值不许按 id 引用它**
   * （换机器那条引用就悬空，而悬空引用还躺在会同步的库内容里）。
   */
  ai: AiPrefs
  /**
   * **助手多会话**（设备态）：这台机器上的本地工作会话列表、当前活跃会话与各会话
   * 的稳定输入状态（消息、材料、附件、草稿、模型/权限/思考选择）。只存 `configId:model`
   * 的选择值，凭据仍只按 configId 住系统钥匙串，不在这份 JSON 里；不进库、不参与同步。
   */
  assistantSessions: AssistantSessionsState
  /** 助手宽页签左侧的会话栏是否常驻（设备态） */
  assistantRail: boolean
  /**
   * User-editable AI recipes (library state): prompt templates, selected context
   * and budget. Built-ins stay in code and are merged for display only.
   */
  aiRecipes: AiRecipe[]
  /** 右键菜单里展示哪些 AI 配方（库态；缺省＝两条内置） */
  aiMenuRecipes?: string[]
  /**
   * **老板键**（设备态）：在应用外也可触发，按一次隐藏全部可见窗口，再按一次恢复并聚焦。
   * 存 canonical 键形（`mod+alt+b`），主进程经 IPC 换成 Electron 加速键再注册；
   * 是这台机器的系统快捷键，不进库、不参与同步。
   */
  bossKey: string
  /** 便签小窗的全局呼出键（设备态，与老板键同一套键形与校验）；空串＝不用。系统级快捷键会占掉别的软件的键，所以默认不占 */
  quickNoteKey: string
  /** 快捷录入落点（库态）：`journal` 或目标块 id */
  quickNoteTarget: string
  /** 快捷录入打开方式（库态）：`new` 每次新建一块／`append` 在上一次内容上补充 */
  quickNoteMode: 'new' | 'append'
  /** 最近用过的目标块（库态，最多 6 个） */
  quickNoteRecent: string[]
  /** 每个目标上一次写入的块 id（库态，按目标键；有界） */
  quickNoteLast: Record<string, string>
  /** 看 B 站视频时显示弹幕（设备态） */
  videoDanmaku: boolean
  /** 页签条的摆法：顶部横排／左侧竖排（设备态） */
  tabBar: TabBarPrefs
  /** 动效档位（设备态，默认克制）；系统「减少动态效果」开启时由装配层强制按 low 呈现 */
  motion: MotionPref
  /** 界面字体（设备态）：空串＝跟随系统栈；只作用界面 chrome，不碰文档 */
  uiFontFamily: string
  /** 界面字号（设备态）：小/标准/大，只改 --ui-fs-* 阶梯 */
  uiFontSize: UiFontSizePref
  /** 文档字体（设备态）：空串＝跟随界面字体；只作用文档编辑区 */
  docFontFamily: string
  /** 代码字体（设备态）：空串＝默认等宽栈 */
  codeFontFamily: string
  /** 第二字体（设备态）：文档/代码缺字时的中文回退；空串＝系统回退 */
  docFallbackFont: string
  /** 正文字号（设备态，px，12–20，默认 14.5） */
  docFontSize: number
  /** 行高（设备态，1.4–2.4，默认 1.85） */
  docLineHeight: number
  /** 段间距（设备态，px，0–24，默认 0） */
  docParaGap: number
  /** 文档信息（设备态，默认关）：文档模式根标题下显示创建与最近修改时间 */
  docShowInfo: boolean
  /** 资料库的文档：排版与下级卡片的位置（设备态） */
  libraryDoc: LibraryDocPrefs
  /** 侧槽窄条（设备态）：`auto` ＝有整面页签时才出现，没用过的人看到的界面不变 */
  dockRail: DockRailMode
  /** 最近关闭的页签（设备态，按关闭时间倒序） */
  closedTabs: ClosedTab[]
  splitLayouts: Record<string, SplitNode>
  /** 本机按库、方向和标题块分别排显示顺序，不改决定命名父的 _belongsTo。 */
  subjectRelationOrders: Record<string, string[]>
}

/**
 * 这一块代码折不折行：只记「不折的」，缺省折行。
 *
 * 读写两面（读态投影的 `data-wrap`、写态岛的 `lineWrapping`）**共用这一份判据**——
 * 各算一遍的典型症状是「点进编辑就变横滚」。
 */
export function codeWrapsOf(prefs: Pick<Prefs, 'codeNoWrap'>, blockId: string): boolean {
  return prefs.codeNoWrap[blockId] !== true
}

export type DockRailMode = 'auto' | 'on' | 'off'

export function dockRailShown(prefs: Pick<Prefs, 'dockRail' | 'dock'>): boolean {
  if (prefs.dockRail !== 'auto') return prefs.dockRail === 'on'
  return [prefs.dock.left, prefs.dock.right].some((slot) => slot.tabs.some((tab) => tab.full === true))
}

/** 单个槽的本地状态：宽度/开关归物理槽，卡片按 tab 分成几份 */
export interface DockSlotPrefs {
  open: boolean
  /** 用户拖过的宽度；`null` ＝ 没拖过，用 token 里的默认值 */
  width: number | null
  /**
   * 这一槽的几份卡片摆放。**tab 是一叠卡，不是第二台编辑器**：切 tab 换的是这一叠。
   * 每张 tab 有自己的卡片顺序与「只看这一张」；tab 本身是视图状态，不进 KB。
   */
  tabs: DockTab[]
  /** 当前 tab 的稳定 id（找不到时读第一张） */
  activeTab: string
  /**
   * 运行时系统面（如助手）：占满整个槽（页签条让位），底态 tabs 摆放原样保留。
   * 不落盘（重开默认收起），序列化仍只写 open/width/tabs/activeTab。
   */
  surface?: DockEntry
}

export interface DockPrefs {
  left: DockSlotPrefs
  right: DockSlotPrefs
  /**
   * 顶栏入口条三区：左侧工具区（红区）与中段左/右两段（绿区）。
   * 用户排过序的叶子入口（cmd／shortcut／tray），设备布局的一部分；
   * 与槽里的小卡共用同一份条目模型；条上没有 tab，也没有窗口卡／派生卡。
   */
  topbar: BarPins
  /**
   * 收起的卡（**只记收起的**，与块的 `folded` 同一口径）。
   *
   * 按卡片实例 id（`cardStateKey`：派生/工具卡含实例后缀）存——跨槽移动后状态跟着卡走；
   * 不按 `(side,id)`。收起只隐藏 body，不销毁编辑器（窗口里可能有正在输入的表单/正文）。
   */
  collapsedCards: Record<string, true>
  /**
   * 常驻的窗口卡（**只记 pin 了**的）。pin 的卡重启保留；没 pin 的块窗口卡重启即清
   * （`pruneEphemeralWindows`）。
   *
   * 块窗口按**摆放实例**存（`windowPinKey` = `side:tabId:blockId`）：同一块左右槽／
   * 同侧不同页签各自独立、互不牵连；跨槽/跨页签搬家时迁移该摆放的键。
   * 只作用于**窗口卡**：派生卡／命令小卡／组件卡是槽的家具，永远保留，
   * 所以没有 pin 位（它们的入口也不会写这张表，UI 不给它们 pin 开关）。
   */
  pinnedCards: Record<string, true>
  /**
   * 只看主要数据的窗口卡，按**摆放实例**（`side:tabId:blockId`）存。
   * 同一块在左右槽/不同页签各自独立；缺省＝完整显示。
   */
  focusCards?: Record<string, true>
  /**
   * 块窗口卡里块树/身体的折叠表，按**摆放实例**（`side:tabId:blockId`，见 `cardInstanceId`）存。
   *
   * 同一块在左/右槽、同侧不同页签各是一份摆放：各自独立、互不广播，也不读/写正文的
   * `folded`；只记收起的 id（缺省＝全展开）。跟库走（住 `LibraryState.dock`），重启保留。
   * 只在窗口卡内存在；这张卡/页签退场时对应键一起清理。
   */
  windowFolds: Record<string, FoldSnapshot>
  /**
   * 已经播种过的默认家具卡版本。缺字段＝旧布局，装载时补一次新默认卡并记版本；
   * 有字段就不再补——用户后来主动移出的卡不许被下一次启动悄悄加回来。
   */
  seededDefaults?: number
}

/**
 * 默认家具卡的播种版本：改动 `DEFAULT_DOCK` 的新卡时加一，老库才会补。
 * 只用于「补一次」，不参与布局判断。
 * v3：桌面助手改住最右常驻轨道，旧版顶栏里的助手入口一次性摘除。
 * v4：旧默认顶栏六项拆成 左工具区（前进后退）/中段（搜索、今天、面板）/右端（设置）。
 */
export const DOCK_SEED_VERSION = 5

/**
 * 默认槽状态：**左右都开**。
 *
 * 判据（「不加空侧栏」的准确读法）：反对的是**空侧栏**，不是侧栏本身。
 * 左槽默认「五个快捷在上、库／日历／归属树在下」；右槽默认只有**回收站**——
 * 反链与成员是页底／块窗口底部的挂载栏（跟着内容走），不是一张常驻卡；
 * 块属性也不在槽里：它们贴在块上（主体行下管理档／抽屉），不再有旁槽镜像。
 * 宽度 `null` ⇒ 用 token 的默认值（`--ui-dock-w-left`／`--ui-dock-w-right`）。
 */
export const DEFAULT_DOCK: DockPrefs = {
  left: {
    open: true,
    width: null,
    tabs: [{
      id: DEFAULT_DOCK_TAB_ID,
      title: '',
      solo: null,
      cards: [
        { kind: 'cmd', command: 'core.page/new' },
        { kind: 'cmd', command: 'core.journal/prev' },
        { kind: 'derived', card: 'library' },
        { kind: 'derived', card: 'calendar' },
        { kind: 'derived', card: 'belongs' },
      ],
    }],
    activeTab: DEFAULT_DOCK_TAB_ID,
  },
  right: {
    open: true,
    width: null,
    tabs: [{ id: DEFAULT_DOCK_TAB_ID, title: '', solo: null, cards: [{ kind: 'derived', card: 'trash' }] }],
    activeTab: DEFAULT_DOCK_TAB_ID,
  },
  // 窗口级常驻命令住三处入口空间：顶部左侧工具区 / 第二行中间命令条 / 顶部右侧入口区（… 添加入口不占默认项）
  topbar: {
    leftTools: [
      { kind: 'cmd', command: 'core.history/back' },
      { kind: 'cmd', command: 'core.history/forward' },
    ],
    middleTools: [
      { kind: 'cmd', command: 'core.search/open' },
      { kind: 'cmd', command: 'core.journal/today' },
      { kind: 'cmd', command: 'core.card/open' },
      { kind: 'cmd', command: 'core.command-palette/show' },
      { kind: 'cmd', command: 'core.settings/open' },
    ],
    rightTools: [],
  },
  collapsedCards: {},
  pinnedCards: {},
  windowFolds: {},
  seededDefaults: DOCK_SEED_VERSION,
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'system',
  lightTheme: DEFAULT_LIGHT_THEME_ID,
  darkTheme: DEFAULT_DARK_THEME_ID,
  libraryTheme: {},
  themeCustomized: { light: false, dark: false },
  pluginsEnabled: {},
  widgetTrust: [],
  pluginSettings: {},
  bindingRowPrefs: emptyRowPrefs(),
  locale: null,
  journalDateFormat: '',
  calendar: { ...DEFAULT_CALENDAR_DISPLAY },
  feedLayout: 'column',
  journalMounts: [],
  palettePins: [],
  slashPins: [],
  tagPins: {},
  filterPresets: [],
  customThemes: [],
  savedSearches: [],
  cardPrefs: { ...DEFAULT_CARD_PREFS },
  cardPicks: [],
  cardWindow: {},
  mountViews: {},
  directorySorts: {},
  docTreeOpen: {},
  libraryView: 'card',
  docTreeRecent: [],
  mountGroups: {},
  pageMode: 'outline',
  dock: DEFAULT_DOCK,
  badgeOpen: false,
  debugOverlay: false,
  updatesAuto: true,
  updatesSeenVersion: '',
  readingProgress: {},
  readerFontScale: 1,
  apiIdempotency: [],
  keys: {},
  libraryKeys: {},
  recentCommands: [],
  recentIcons: [],
  recentColors: [],
  recentMentions: [],
  // 块下属性默认**一行摘要**：正文是主角，属性是注记；长页里一栏一行会把长度翻倍
  propsDensity: 'summary',
  propsLineMode: {},
  codeNoWrap: {},
  enterStyle: 'roam',
  imageAvif: false,
  linkTitleOnPaste: false,
  linkFavicons: false,
  backgroundResident: false,
  ai: EMPTY_AI_PREFS,
  assistantSessions: defaultAssistantSessions(),
  assistantRail: true,
  aiRecipes: [],
  bossKey: DEFAULT_BOSS_KEY,
  quickNoteKey: '',
  quickNoteTarget: 'journal',
  quickNoteMode: 'new',
  quickNoteRecent: [],
  quickNoteLast: {},
  videoDanmaku: true,
  tabBar: { ...DEFAULT_TAB_BAR },
  motion: 'low',
  uiFontFamily: '',
  uiFontSize: 'default',
  docFontFamily: '',
  codeFontFamily: '',
  docFallbackFont: '',
  docFontSize: 14.5,
  docLineHeight: 1.85,
  docParaGap: 0,
  docShowInfo: false,
  libraryDoc: { ...DEFAULT_LIBRARY_DOC },
  dockRail: 'auto',
  closedTabs: [],
  splitLayouts: {},
  subjectRelationOrders: {},
}

/**
 * 偏好归一：先过 `migrations/prefs.ts` 的显式旧形状迁移（一次性步骤，旧数据淘汰后整目录删掉），
 * 再只做**形状兜底**（缺字段补默认），**不做旧库迁移**（原型不需要兼容）。
 */

export function normalizePrefs(raw: Partial<Prefs> | undefined, options: { desktop?: boolean } = {}): Prefs {
  const p = (migratePrefs(raw) ?? {}) as Partial<Prefs>
  const dock = p.dock as
    | (Partial<DockPrefs> & {
        left?: Partial<DockSlotPrefs> & { pins?: unknown; cards?: unknown }
        right?: Partial<DockSlotPrefs> & { pins?: unknown; cards?: unknown }
        solo?: { left?: string; right?: string }
      })
    | undefined
  const pick = (
    side: 'left' | 'right',
    slot: (Partial<DockSlotPrefs> & { pins?: unknown; cards?: unknown }) | undefined,
    fallback: DockSlotPrefs,
  ): DockSlotPrefs & { legacyPinned: string[] } => {
    const rawTabs = Array.isArray(slot?.tabs) ? slot.tabs : null
    const legacy = legacySlotCards(slot, fallback.tabs[0]!.cards)
    const cards = legacy.cards
    const tabOf = (raw: unknown, index: number): DockTab => {
      const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
      const tabCards = canonicalDockEntries(o.cards)
      const rawSolo = o.solo
      const icon = typeof o.icon === 'string' ? o.icon.trim() : ''
      return {
        id: typeof o.id === 'string' && o.id !== '' ? o.id : `tab-${index + 1}`,
        title: typeof o.title === 'string' ? o.title : '',
        ...(icon !== '' ? { icon } : {}),
        cards: tabCards,
        solo: typeof rawSolo === 'string' && tabCards.some((e) => dockKey(e) === rawSolo) ? rawSolo : null,
        ...(o.full === true && ((tabCards.length === 1 && canFillTab(tabCards[0]!)) ||
          (tabCards.length === 0 && Array.isArray(o.cards) && o.cards.some(isRetiredDocTreeEntry))) ? { full: true as const } : {}),
      }
    }
    const tabs: DockTab[] = rawTabs && rawTabs.length > 0
      ? rawTabs.map(tabOf)
      : [{
          id: DEFAULT_DOCK_TAB_ID,
          title: '',
          cards,
          solo: legacySoloOf(dock, side, cards),
    }]
    // tab id 是落盘身份：撞了就地加后缀，不能让两张 tab 共用一份状态
    const used = new Set<string>()
    for (const tab of tabs) {
      tab.id = uniqueDockTabId(tab.id, used)
      used.add(tab.id)
    }
    const activeRaw = slot?.activeTab
    const state = { tabs, activeTab: typeof activeRaw === 'string' && used.has(activeRaw) ? activeRaw : tabs[0]!.id }
    settleFullTabs(state)
    return {
      open: typeof slot?.open === 'boolean' ? slot.open : fallback.open,
      width: typeof slot?.width === 'number' && Number.isFinite(slot.width) ? slot.width : null,
      ...state,
      legacyPinned: legacy.legacyPinned,
    }
  }

  const left = pick('left', dock?.left, DEFAULT_DOCK.left)
  const right = pick('right', dock?.right, DEFAULT_DOCK.right)
  const topbar: BarPins = migrateTopbar(dock?.topbar, {
    seedVersion: dock?.seededDefaults ?? 0,
    desktop: options.desktop === true,
    defaultTopbar: DEFAULT_DOCK.topbar,
  })
  migrateSeededDefaultCards(left, dock?.seededDefaults ?? 0)
  // 块窗口是每份摆放各自一条：左右槽、同侧不同页签都可并存（同页签内由 `canonicalDockEntries` 去重）。
  // 剩余共享种类保持旧口径：旧落盘没有实例 id 的派生卡／旧工具面／快捷跨侧去重；
  // 带 instance 的派生卡／工具面按唯一实例 key 区分。`cmd` 两侧都可以有。盘摊平一层参与去重。
  const shared = (e: DockEntry): boolean => e.kind !== 'cmd' && e.kind !== 'block'
  const leftKeys = new Set<string>()
  for (const tab of left.tabs) {
    for (const e of tab.cards) {
      if (shared(e)) leftKeys.add(dockKey(e))
      if (e.kind === 'tray') for (const m of e.cards) if (shared(m)) leftKeys.add(dockKey(m))
    }
  }
  const dropShared = (cards: DockEntry[]): DockEntry[] => {
    const out: DockEntry[] = []
    for (const e of cards) {
      if (e.kind !== 'tray') {
        if (!shared(e) || !leftKeys.has(dockKey(e))) out.push(e)
        continue
      }
      const members = e.cards.filter((m) => !shared(m) || !leftKeys.has(dockKey(m)))
      if (members.length === e.cards.length) out.push(e)
      else if (members.length > 0) out.push({ ...e, cards: members })
    }
    return out
  }
  for (const tab of right.tabs) tab.cards = dropShared(tab.cards)
  // 去重后某些 tab 的单卡目标可能已经不在这一叠里（旧 solo 指向被跨侧摘走的卡）
  for (const slot of [left, right]) for (const t of slot.tabs) {
    if (t.solo !== null && !t.cards.some((e) => dockKey(e) === t.solo)) t.solo = null
  }

  const collapsedCards: Record<string, true> = {}
  if (dock?.collapsedCards && typeof dock.collapsedCards === 'object' && !Array.isArray(dock.collapsedCards)) {
    for (const [k, v] of Object.entries(dock.collapsedCards)) if (v === true && k !== '') collapsedCards[k] = true
  }
  const pinnedCards: Record<string, true> = {}
  if (dock?.pinnedCards && typeof dock.pinnedCards === 'object' && !Array.isArray(dock.pinnedCards)) {
    for (const [k, v] of Object.entries(dock.pinnedCards)) if (v === true && k !== '') pinnedCards[k] = true
  }
  const focusCards: Record<string, true> = {}
  if (dock?.focusCards && typeof dock.focusCards === 'object' && !Array.isArray(dock.focusCards)) {
    for (const [k, v] of Object.entries(dock.focusCards)) if (v === true && k !== '') focusCards[k] = true
  }
  const windowFolds: Record<string, FoldSnapshot> = {}
  if (dock?.windowFolds && typeof dock.windowFolds === 'object' && !Array.isArray(dock.windowFolds)) {
    const readFold = (raw: unknown): FoldState => {
      const out: FoldState = {}
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [id, v] of Object.entries(raw)) if (v === true && id !== '') out[id] = true
      }
      return out
    }
    for (const [k, raw] of Object.entries(dock.windowFolds)) {
      if (k === '' || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const o = raw as { folded?: unknown; bodyFolded?: unknown }
      const folded = readFold(o.folded)
      const bodyFolded = readFold(o.bodyFolded)
      if (Object.keys(folded).length === 0 && Object.keys(bodyFolded).length === 0) continue
      windowFolds[k] = { folded, bodyFolded }
    }
  }
  migrateLegacyPinnedCards(pinnedCards, left, right)

  /**
   * 派生栏的看法：逐格验形，**未知值丢掉**（不是回退成某个值）。
   *
   * 丢掉 = 那一格没有配置 ⇒ 大纲。写成 `'outline'` 会把「用户选过大纲」与
   * 「没有过选择」混成同一件事，而后者将来改默认值时该跟着变。
   */
  const mountViews: Record<string, DerivedViewKind> = {}
  if (p.mountViews && typeof p.mountViews === 'object' && !Array.isArray(p.mountViews)) {
    for (const [k, v] of Object.entries(p.mountViews)) {
      if (typeof k !== 'string' || k === '') continue
      if (typeof v === 'string' && (DERIVED_VIEW_KINDS as readonly string[]).includes(v)) {
        mountViews[k] = v as DerivedViewKind
      }
    }
  }
  // 派生栏的分组键：同 mountViews 的逐格验形（非空串才收，'' ＝ 没分组，不必记）
  const mountGroups: Record<string, string> = {}
  if (p.mountGroups && typeof p.mountGroups === 'object' && !Array.isArray(p.mountGroups)) {
    for (const [k, v] of Object.entries(p.mountGroups)) {
      if (typeof k === 'string' && k !== '' && typeof v === 'string' && v !== '') mountGroups[k] = v
    }
  }
  // 目录卡排序偏好：面是闭集、值只有 name/time（default 不落盘）；坏项丢掉 ⇒ 那一面回先序
  const directorySorts: NonNullable<Prefs['directorySorts']> = {}
  const DIRECTORY_FACES = ['page', 'tag', 'schema', 'automation'] as const
  if (p.directorySorts && typeof p.directorySorts === 'object' && !Array.isArray(p.directorySorts)) {
    for (const face of DIRECTORY_FACES) {
      const v = (p.directorySorts as Record<string, unknown>)[face]
      if (v === 'name' || v === 'time') directorySorts[face] = v
    }
  }

  // 用户键位覆盖：身份非空、值是键位串或「摘掉」（null）。别的形状丢掉，不猜
  const keyShape = (p: unknown): Record<string, string | null> => {
    const out: Record<string, string | null> = {}
    const src = p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {}
    for (const [id, key] of Object.entries(src)) {
      if (typeof id !== 'string' || id === '' || isRetiredDocTreeCommand(id)) continue
      if (key === null || (typeof key === 'string' && key !== '')) out[id] = key
    }
    return out
  }
  const keys = keyShape(p.keys)
  const libraryKeys = keyShape(p.libraryKeys)

  // 最近执行的命令名：非空串才收，去重、封顶——它只是面板顶部的「再来一次」名单
  const recentCommands = Array.isArray(p.recentCommands)
    ? [...new Set(p.recentCommands.filter((n): n is string => typeof n === 'string' && n !== '' && !isRetiredDocTreeCommand(n)))].slice(0, 12)
    : []

  // `@` 的最近选中名单：同上（选择历史，不是「最近修改」）
  const recentMentions = Array.isArray(p.recentMentions)
    ? [...new Set(p.recentMentions.filter((n): n is string => typeof n === 'string' && n !== ''))].slice(0, 50)
    : []

  // 面板固定：库态 id 列表，非空串才收、去重、保序（顺序就是用户固定的先后）
  const palettePins = Array.isArray(p.palettePins)
    ? [...new Set(p.palettePins.filter((id): id is string => typeof id === 'string' && id !== '' && !isRetiredDocTreeCommand(id)))]
    : []

  // 斜杠显式加入：与面板固定同一套收法（库态 id 列表、去重保序）
  const slashPins = Array.isArray(p.slashPins)
    ? [...new Set(p.slashPins.filter((id): id is string => typeof id === 'string' && id !== '' && !isRetiredDocTreeCommand(id)))]
    : []

  // 已保存筛选：名字/条件都要完整；条件过 `isQueryNode` 后 canonical 化，坏项整条丢掉
  const filterPresets: FilterPreset[] = []
  if (Array.isArray(p.filterPresets)) {
    const seen = new Set<string>()
    for (const raw of p.filterPresets) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as { id?: unknown; name?: unknown; where?: unknown }
      if (typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue
      if (typeof item.name !== 'string' || item.name.trim() === '') continue
      if (!isQueryNode(item.where)) continue
      seen.add(item.id)
      filterPresets.push({ id: item.id, name: item.name.trim(), where: canonicalNode(item.where) })
      if (filterPresets.length >= 100) break
    }
  }

  // **保存的搜索**：库态书签。query 原样（只削外层空白）；id/query 缺一不可，
  // 同一查询只留第一条。名字可选，空名不落键。保存层不解析未来语法。
  const savedSearches: SavedSearch[] = []
  if (Array.isArray(p.savedSearches)) {
    const ids = new Set<string>()
    const queries = new Set<string>()
    for (const raw of p.savedSearches) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as { id?: unknown; query?: unknown; name?: unknown }
      if (typeof item.id !== 'string' || item.id === '' || ids.has(item.id)) continue
      if (typeof item.query !== 'string') continue
      const query = item.query.trim()
      if (query === '' || queries.has(query)) continue
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      ids.add(item.id)
      queries.add(query)
      savedSearches.push({ id: item.id, query, ...(name === '' ? {} : { name }) })
      if (savedSearches.length >= 100) break
    }
  }

  // 最近使用的图标值：非空串才收，去重、封顶（24 ≈ 两屏网格的一行量）——它是选择器的快捷行
  const recentIcons = Array.isArray(p.recentIcons)
    ? [...new Set(p.recentIcons.filter((n): n is string => typeof n === 'string' && n !== ''))].slice(0, 24)
    : []

  // 最近的自定义色：只收 hex 形状（`#rrggbb`）且统一小写，去重、封顶 6——色行一行的量
  const recentColors = Array.isArray(p.recentColors)
    ? [
        ...new Set(
          p.recentColors
            .filter((n): n is string => typeof n === 'string' && /^#[0-9a-fA-F]{6}$/.test(n))
            .map((n) => n.toLowerCase()),
        ),
      ].slice(0, 6)
    : []

  const lightTheme = isThemeId(p.lightTheme) ? p.lightTheme : DEFAULT_LIGHT_THEME_ID
  const darkTheme = isThemeId(p.darkTheme) ? p.darkTheme : DEFAULT_DARK_THEME_ID
  const libraryTheme: Partial<Record<'light' | 'dark', string>> = (() => {
    const out: Partial<Record<'light' | 'dark', string>> = {}
    const raw = p.libraryTheme
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (isThemeId(raw.light)) out.light = raw.light
      if (isThemeId(raw.dark)) out.dark = raw.dark
    }
    return out
  })()
  const rawCustomized = p.themeCustomized
  const themeCustomized = rawCustomized && typeof rawCustomized === 'object'
    ? {
        light: typeof rawCustomized.light === 'boolean' ? rawCustomized.light : lightTheme !== DEFAULT_LIGHT_THEME_ID,
        dark: typeof rawCustomized.dark === 'boolean' ? rawCustomized.dark : darkTheme !== DEFAULT_DARK_THEME_ID,
      }
    : { light: lightTheme !== DEFAULT_LIGHT_THEME_ID, dark: darkTheme !== DEFAULT_DARK_THEME_ID }

  return {
    ...DEFAULT_PREFS,
    ...p,
    // 段排列只认两档（grid 轴未开）：别的值一律回单列，不让坏形状进偏好
    // 语言只认两档＋null（跟系统）；坏值回 null，不让非法档位进字典
    locale: p.locale === 'zh' || p.locale === 'en' ? p.locale : null,
    // 主题槽：缺省/坏值回该变体内置默认；选中的插件缺失/停用时由主题装配层回退并提示
    lightTheme,
    darkTheme,
    libraryTheme,
    themeCustomized,
    widgetTrust: Array.isArray(p.widgetTrust) ? p.widgetTrust.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 2048).slice(-300) : [],
    pluginsEnabled: (() => {
      const out: Record<string, string> = {}
      const raw = p.pluginsEnabled
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [key, digest] of Object.entries(raw)) {
          if (PLUGIN_ID_RE.test(key) && typeof digest === 'string' && digest !== '') out[key] = digest
        }
      }
      return out
    })(),
    pluginSettings: (() => {
      const out: Record<string, Record<string, string | number | boolean>> = {}
      const raw = p.pluginSettings
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [key, values] of Object.entries(raw)) {
          if (!PLUGIN_ID_RE.test(key) || !values || typeof values !== 'object' || Array.isArray(values)) continue
          const ok = Object.entries(values).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
          if (ok.length > 0) out[key] = Object.fromEntries(ok) as Record<string, string | number | boolean>
        }
      }
      return out
    })(),
    bindingRowPrefs: normalizeRowPrefs(p.bindingRowPrefs),
    // 写法是纯文本：只削外层空白。语法不合法在这里不判死——回显要保留用户那一串，
    // 渲染侧回落到默认写法（设置面据此把错误指出来），而不是悄悄吞掉他敲的东西
    journalDateFormat: typeof p.journalDateFormat === 'string' ? p.journalDateFormat.trim() : '',
    calendar: normalizeCalendarDisplay(p.calendar),
    // 段排列只认两档（grid 轴未开）：别的值一律回单列，不让坏形状进偏好
    feedLayout: p.feedLayout === 'row' ? 'row' : 'column',
    // 新建页默认模式：只认两档；坏值回大纲，不让非法档位进偏好
    pageMode: p.pageMode === 'document' ? 'document' : 'outline',
    // 布尔偏好只认 true/false：坏值回默认（运行期自动检查）
    updatesAuto: typeof p.updatesAuto === 'boolean' ? p.updatesAuto : true,
    updatesSeenVersion: typeof p.updatesSeenVersion === 'string' ? p.updatesSeenVersion : '',
    // Enter 拆块风格只认两档；缺省/坏值回默认档（当前既有行为）
    enterStyle: p.enterStyle === 'logseq' ? 'logseq' : 'roam',
    // 布尔偏好只认 true/false：坏值回默认（图片 AVIF 默认关，避免静默做有损改写）
    imageAvif: typeof p.imageAvif === 'boolean' ? p.imageAvif : false,
    // 布尔偏好只认 true/false：坏值回默认（粘贴链接自动取标题默认关，避免默认联网）
    linkTitleOnPaste: typeof p.linkTitleOnPaste === 'boolean' ? p.linkTitleOnPaste : false,
    // 链接站点图标默认关：开启后才联网取图标（失败有地球兜底，缓存只在设备侧）
    linkFavicons: typeof p.linkFavicons === 'boolean' ? p.linkFavicons : false,
    // 后台常驻默认关：必须用户显式开启且托盘可用才隐藏最后窗口
    backgroundResident: typeof p.backgroundResident === 'boolean' ? p.backgroundResident : false,
    // 调试浮窗默认关：只在设置里显式打开；坏值回默认，不把诊断面暴露给普通启动
    debugOverlay: typeof p.debugOverlay === 'boolean' ? p.debugOverlay : false,
    // 块下属性密度只认两档；坏值回默认（「没选过」与「选了摘要」在这里同义：默认就是摘要）
    propsDensity: p.propsDensity === 'list' ? 'list' : 'summary',
    // 单块覆盖：只收两档之一（坏值丢掉 ⇒ 那一块退回跟随默认，不猜）
    propsLineMode: (() => {
      const out: Record<string, PropsLineDensity> = {}
      const raw = p.propsLineMode
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) {
          if (k !== '' && (v === 'summary' || v === 'list')) out[k] = v
        }
      }
      return out
    })(),
    // 不折行的代码块：只收 `true`（坏值丢掉 ⇒ 那一块回到折行，不猜）
    codeNoWrap: (() => {
      const out: Record<string, true> = {}
      const raw = p.codeNoWrap
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) if (k !== '' && v === true) out[k] = true
      }
      return out
    })(),
    // 日记面板的栏：逐项重建（坏项丢掉），与 `_mounts` 共用同一份判据
    journalMounts: canonicalMountEntries(p.journalMounts),
    mountViews,
    directorySorts,
    libraryView: p.libraryView === 'list' ? 'list' : 'card',
    docTreeOpen: (() => {
      const raw = p.docTreeOpen
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      return Object.fromEntries(Object.entries(raw).filter(([k, v]) => k !== '' && typeof v === 'boolean'))
    })(),
    docTreeRecent: Array.isArray(p.docTreeRecent)
      ? [...new Set(p.docTreeRecent.filter((x): x is string => typeof x === 'string' && x !== ''))].slice(0, 5)
      : [],
    mountGroups,
    keys,
    libraryKeys,
    recentCommands,
    tabBar: normalizeTabBar(p.tabBar),
    // 动效只认两档；坏值回默认克制（不猜用户想要更多动画）
    motion: p.motion === 'high' ? 'high' : 'low',
    // 界面/文档外观：字体名归一（非法字符丢弃）、字号/行高/段距夹在合法区间
    uiFontFamily: normalizeFontFamily(p.uiFontFamily),
    uiFontSize: normalizeUiFontSize(p.uiFontSize),
    docFontFamily: normalizeFontFamily(p.docFontFamily),
    codeFontFamily: normalizeFontFamily(p.codeFontFamily),
    docFallbackFont: normalizeFontFamily(p.docFallbackFont),
    docFontSize: normalizeDocFontSize(p.docFontSize),
    docLineHeight: normalizeDocLineHeight(p.docLineHeight),
    docParaGap: normalizeDocParaGap(p.docParaGap),
    docShowInfo: typeof p.docShowInfo === 'boolean' ? p.docShowInfo : false,
    libraryDoc: normalizeLibraryDoc(p.libraryDoc),
    dockRail: p.dockRail === 'on' || p.dockRail === 'off' ? p.dockRail : 'auto',
    closedTabs: normalizeClosedTabs(p.closedTabs),
    splitLayouts: normalizeSplitLayouts(p.splitLayouts),
    subjectRelationOrders: normalizeSubjectRelationOrders(p.subjectRelationOrders),
    recentIcons,
    recentColors,
    recentMentions,
    palettePins,
    slashPins,
    tagPins: normalizeTagPins(p.tagPins),
    filterPresets,
    customThemes: normalizeCustomThemes(p.customThemes),
    savedSearches,
    cardPrefs: normalizeCardPrefs(p.cardPrefs),
    cardPicks: normalizeCardPicks(p.cardPicks),
    cardWindow: normalizeFrame(p.cardWindow),
    // 阅读进度：键是块 id，值是「第几页＋页内比例」；坏格丢掉（那一本回到第一页，不猜位置）
    readingProgress: (() => {
      const out: Record<string, ReadingProgress> = {}
      const raw = p.readingProgress
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) {
          if (k === '' || !v || typeof v !== 'object') continue
          const o = v as { page?: unknown; frac?: unknown; pages?: unknown }
          if (typeof o.page !== 'number' || !Number.isInteger(o.page) || o.page < 1) continue
          if (typeof o.frac !== 'number' || !Number.isFinite(o.frac)) continue
          const pages =
            typeof o.pages === 'number' && Number.isInteger(o.pages) && o.pages >= o.page ? o.pages : undefined
          out[k] = { page: o.page, frac: Math.min(1, Math.max(0, o.frac)), ...(pages !== undefined ? { pages } : {}) }
        }
      }
      return out
    })(),
    // 阅读字号：三档之外的值吸附到最近一档，缺省 1；坏值不带进引擎
    readerFontScale: normalizeReaderFontScale(p.readerFontScale),
    // 幂等窗口：逐条重建（坏条目丢掉），只留最近一百条（有界窗口的一半就是「有界」）
    apiIdempotency: (() => {
      const raw = p.apiIdempotency
      if (!Array.isArray(raw)) return []
      const out: ApiIdempotencyEntry[] = []
      for (const e of raw) {
        if (!e || typeof e !== 'object') continue
        const o = e as { key?: unknown; fp?: unknown; reply?: unknown; at?: unknown }
        if (typeof o.key !== 'string' || o.key === '' || typeof o.fp !== 'string') continue
        if (o.reply === undefined) continue
        out.push({ key: o.key, fp: o.fp, reply: o.reply, ...(typeof o.at === 'number' && Number.isFinite(o.at) ? { at: o.at } : { at: 0 }) })
      }
      return out.slice(-100)
    })(),
    // 模型配置：整格重建（坏项丢掉），密钥不在这一格里
    ai: normalizeAiPrefs(p.ai),
    assistantSessions: normalizeAssistantSessions(p.assistantSessions),
    assistantRail: p.assistantRail !== false,
    aiRecipes: normalizeAiRecipes(p.aiRecipes),
    // 老板键：缺字段/坏键回默认，不让非法加速键进偏好
    bossKey: normalizeBossKey(p.bossKey),
    quickNoteKey: normalizeBossKey(p.quickNoteKey, ''),
    quickNoteTarget: (() => {
      const raw = p.quickNoteTarget
      return typeof raw === 'string' && raw !== '' && raw.length <= 128 && !/\s/.test(raw) ? raw : 'journal'
    })(),
    quickNoteMode: p.quickNoteMode === 'append' ? 'append' : 'new',
    quickNoteRecent: (() => {
      if (!Array.isArray(p.quickNoteRecent)) return []
      const out: string[] = []
      for (const raw of p.quickNoteRecent) {
        if (typeof raw !== 'string' || raw === '' || raw === 'journal' || raw.length > 128 || /\s/.test(raw)) continue
        if (out.includes(raw)) continue
        out.push(raw)
        if (out.length >= 6) break
      }
      return out
    })(),
    quickNoteLast: (() => {
      const raw = p.quickNoteLast
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const out: Record<string, string> = {}
      let n = 0
      for (const [key, value] of Object.entries(raw)) {
        if (key === '' || key.length > 128 || /\s/.test(key)) continue
        if (typeof value !== 'string' || value === '' || value.length > 128 || /\s/.test(value)) continue
        out[key] = value
        if (++n >= 64) break
      }
      return out
    })(),
    videoDanmaku: p.videoDanmaku !== false,
    aiMenuRecipes: (() => {
      const raw = p.aiMenuRecipes
      if (!Array.isArray(raw)) return undefined
      const ids = raw.filter((x): x is string => typeof x === 'string' && x !== '')
      return [...new Set(ids)].slice(0, 32)
    })(),
    dock: {
      // `legacyPinned` 只在归一内部用，不进落盘形状
      left: { open: left.open, width: left.width, tabs: left.tabs, activeTab: left.activeTab },
      right: {
        open: right.open,
        width: right.width,
        tabs: right.tabs,
        activeTab: right.activeTab,
      },
      topbar,
      collapsedCards,
      pinnedCards,
      ...(Object.keys(focusCards).length > 0 ? { focusCards } : {}),
      windowFolds,
      seededDefaults: DOCK_SEED_VERSION,
    },
    railOpen: undefined,
  }
}
