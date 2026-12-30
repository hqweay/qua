/**
 * 侧槽里的一张卡——**存的意图**（`DockEntry`），不是画出来的元素
 * （那个是 `ui/dock.ts` 的 `DockCardEntry`：id ＋ 元素 ＋ 尺寸）。
 *
 * 四种来源语义不同：块露面（窗口卡／组件卡）、指向一个块的快捷小卡、宿主现算的派生卡、一条命令的小卡。
 *
 * ## 为什么不是 `string[]`
 *
 * 早先三者混在一个字符串列表里，靠**字符串形状**分辨（`cmd:` 前缀／32 位 hex／其余）。
 * 这有两个不会报错的后果：
 *   1. **形状判错 ⇒ 静默不画**。块 id 一旦不合 hex（生成端写坏、或将来换 id 方案），
 *      整张窗口卡直接消失，不抛、不提示；
 *   2. **加第四种来源没有提醒**。三个 `if` 各写一遍，漏掉一处只是那一种卡不出现。
 *
 * ⇒ 改成显式联合：写入口按 `kind` 构造，读出口按 `kind` 分派。加一种来源＝编译期全红。
 *
 * ## 落盘的是联合，DOM／状态键仍是扁平 key
 *
 * `data-card-id`、`collapsedCards`、`solo`、拖拽载荷都用 `dockKey()`：
 * 那是「这张卡此刻的身份」，换一串会让用户已折叠／已单卡的卡静默复位，也会改掉拖拽契约。
 *
 * ⚠️ key 只用来**认身份**，不再用来**认种类**。它的唯一性来自各自的身份契约
 *    （块 id 恒为 32 位 hex、派生卡 id 是闭集、命令带 `cmd:` 前缀），不是靠形状猜测。
 */

import type { MsgId } from '../infra/msg.ts'
import { isUtilityFaceId, UTILITY_FACES, type UtilityFaceId } from './utility-face.ts'

/** 命令小卡的 key 前缀；只有「扁平 key」这一层用它，`DockEntry` 自己不存前缀 */
export const DOCK_CMD_PREFIX = 'cmd:'

/**
 * 快捷小卡的 key 前缀。
 *
 * 一个块可以同时有一张窗口卡和一颗快捷卡：两者是 `cards` 里**两条独立条目**，
 * 所以身份必须不同。窗口卡的 key 保持块 id 不变（老设备状态里的 pinned／
 * collapsed／solo 都按它存，换串会让那些状态静默失效），只有快捷卡带前缀。
 */
export const DOCK_SHORTCUT_PREFIX = 'shortcut:'

/**
 * 收纳盘的 key 前缀。
 *
 * 盘是小卡的容器（`tray:<id>`），它自己站一个位置、有自己的卡头——
 * 收起表／单卡表／拖拽载荷都按这个 key 存。`id` 是设备状态里的稳定身份：
 * 改名、换槽、收起都不换 key（key 只认身份，不认种类）。
 */
export const DOCK_TRAY_PREFIX = 'tray:'

/**
 * 一个块窗口进槽的**动作**。
 *
 * pin 的缺省跟着动作走，不跟着槽走：**拖进来（钉）＝常驻，打开来看（Shift+点／命令）＝重启即清**。
 * 为什么不在读取路径上按槽推缺省：那会让每次重画都要查一遍槽规则；
 * 在写入口（两个动作）各写一次初值，读路径只看卡上自己的 pin 位，零分支。
 * 左槽只有拖入一个入口 ⇒ 「左槽窗口默认常驻」是这条规则的推论，不是另一条规则。
 */
export type WindowEntryAction = 'drop' | 'view'

export function pinDefaultFor(action: WindowEntryAction): boolean {
  return action === 'drop'
}

/**
 * 重启清理：**非 pin 的块窗口卡不留到下一次启动**（窗口是「打开来看」的临时上下文，
 * 重启还全在，攒几轮就是一列没人看的旧窗口）；pin 了的是用户明说要留的，保留。
 *
 * 派生卡、快捷小卡、命令小卡、工具面卡是**槽的家具**——布局的一部分，
 * 不属于「打开的东西」，一律不受影响。快捷卡也是家具：它是用户明说要留的入口，
 * 若跟着窗口一起被清掉，第二天起来「常去的块」就不见了。
 *
 * @param keyOf 块窗口的 pin 键；同一块可同时在多侧/多页签，由调用方给 `windowPinKey`
 *   按摆放追查（缺省 `dockKey` 只够单摆放的纯函数测试）。
 */
export function pruneEphemeralWindows(
  cards: readonly DockEntry[],
  pinned: Readonly<Record<string, true>>,
  keyOf: (entry: DockEntry) => string = dockKey,
): DockEntry[] {
  return cards.filter((e) => {
    if (e.kind !== 'block') return true
    return pinned[keyOf(e)] === true
  })
}

/** 实体卡（派生卡／工具面卡）实例隔离用的分隔符：实例 key 稳定且可读，旧条目不写它 */
export const DOCK_INSTANCE_SEP = '@'

/**
 * 宿主现算的派生卡（闭集；画廊、渲染、旧字节解析共用这一份）。
 */
export type DerivedCardId = 'belongs' | 'trash' | 'calendar' | 'library' | 'longlib'

/**
 * `utility` ＝ **工具面住进槽**（如搜索卡）。身份就是工具面目录里的那一个 id：
 * 同一张面在中心 tab 与槽里是同一个东西的两种挂载，不是两个概念。
 * 与派生卡分开的理由同目录的分法：工具面没有拥有者、没有条件，目录各自闭集。
 *
 * 派生卡／工具面卡可带 `instance`：同一面可添加多个实例（左右槽、同 tab 都能并存），
 * 每个实例的状态、视图与 DOM 独立。缺省＝旧落盘条目，沿用原扁平 key（不迁移）。
 */
export type DockEntry =
  | { kind: 'block'; block: string }
  /** 指向一个块的快捷小卡：与窗口卡是两条独立露面，能同时存在 */
  | { kind: 'shortcut'; block: string }
  | { kind: 'derived'; card: DerivedCardId; instance?: string }
  /**
   * 一条命令的小卡／顶栏按钮。带参数的是「可完整绑定的调用」：自动化按
   * `automationId`、AI 配方按 `recipeId` —— 固定的是这次调用，不是裸命令名。
   */
  | { kind: 'cmd'; command: string; args?: Record<string, unknown> }
  | { kind: 'utility'; face: UtilityFaceId; instance?: string }
  /** 插件的面板；插件停用或卸载后这一格留着，画成一句说明 */
  | { kind: 'plugin'; plugin: string; panel: string }
  /**
   * 收纳盘：只收叶子小卡（cmd／shortcut）的一张卡——卡头是把手，body 是小卡排。
   *
   * 「只许叶子」类型表达不了，判据落在两头：
   *   · **写入口**只放 cmd／shortcut 进 `cards`；
   *   · **读入口**（`canonicalDockEntries`）读到嵌套盘就摊平、读到窗口类就上提——
   *     只降级，不丢用户的卡。深度恒为 1，`cards` 的类型仍是 `DockEntry[]`，纵深靠判据守。
   */
  | { kind: 'tray'; id: string; title?: string; icon?: string; cards: DockEntry[] }

/** 收纳盘只收叶子：这两种种类的条目才能进盘（写入口与读入口共用这一份判据） */
export function isLeafEntry(entry: DockEntry): boolean {
  return entry.kind === 'cmd' || entry.kind === 'shortcut'
}

/** 顶栏入口条收的种类：叶子（cmd／shortcut）与组（tray）；窗口类与派生卡不住顶栏 */
export function isBarEntry(entry: DockEntry): boolean {
  return isLeafEntry(entry) || entry.kind === 'tray'
}

/** 一张卡的扁平身份（DOM 属性／收起表／单卡表／拖拽载荷共用）；派生/工具实例带实例后缀 */
export function dockKey(entry: DockEntry): string {
  switch (entry.kind) {
    case 'block':
      return entry.block
    case 'shortcut':
      return `${DOCK_SHORTCUT_PREFIX}${entry.block}`
    case 'derived':
      return entry.instance ? `${entry.card}${DOCK_INSTANCE_SEP}${entry.instance}` : entry.card
    case 'cmd':
      return `${DOCK_CMD_PREFIX}${entry.command}${cmdArgsKey(entry.args)}`
    case 'utility':
      return `utility:${entry.face}${entry.instance ? `${DOCK_INSTANCE_SEP}${entry.instance}` : ''}`
    case 'plugin':
      return `plugin:${entry.plugin}/${entry.panel}`
    case 'tray':
      return `${DOCK_TRAY_PREFIX}${entry.id}`
  }
}

/** 一个侧槽 tab ＝ 一份卡片摆放；它是视图状态，不是块模型里的实体 */
export interface DockTab {
  id: string
  /** 用户改过的名字；空串＝界面上显示默认名 */
  title: string
  /** 用户显式配置的页签图标；缺省/空串＝按页签内容派生 */
  icon?: string
  cards: DockEntry[]
  /** 这一叠里「只看这一张」的扁平 key */
  solo: string | null
  /**
   * **整面页签**：这一页只放一样东西，占满整个高度、没有卡片外框。
   * 不变量：`full` ⇒ `cards` 恰好一张大卡（`settleFullTabs` 守）；往这一侧加卡一律另找普通页签。
   */
  full?: true
}

/** 给单个槽分配空闲页签 ID；不同槽可以各自保有同名 ID。 */
export function uniqueDockTabId(id: string, used: ReadonlySet<string>): string {
  if (!used.has(id)) return id
  let suffix = 2
  while (used.has(`${id}-${suffix}`)) suffix++
  return `${id}-${suffix}`
}

/** 搬页签收起状态；旧键仍被其他页签使用时保留它。 */
export function moveDockTabCollapsedState(
  collapsedCards: Record<string, true>,
  fromTabId: string,
  toTabId: string,
  movedEntries: readonly DockEntry[],
  remainingTabs: readonly DockTab[],
): void {
  if (fromTabId === toTabId) return
  const moves = movedEntries
    .map((entry) => ({ from: cardStateKey(fromTabId, entry), to: cardStateKey(toTabId, entry) }))
    .filter((move) => move.from !== move.to)
  for (const move of moves) {
    if (collapsedCards[move.from]) collapsedCards[move.to] = true
    else delete collapsedCards[move.to]
  }
  const nextKeys = new Set(moves.map((move) => move.to))
  const liveKeys = new Set(remainingTabs.flatMap((tab) => tab.cards.map((entry) => cardStateKey(tab.id, entry))))
  for (const from of new Set(moves.map((move) => move.from))) {
    if (!nextKeys.has(from) && !liveKeys.has(from)) delete collapsedCards[from]
  }
}

/** 旧落盘（没有 tabs 那一层）折出来的那一张；保留扁平收起键的形状 */
export const DEFAULT_DOCK_TAB_ID = 'home'

/** 能占满一整面的：大卡都行；小卡与收纳盘是一排格子，撑满没有意义 */
export function canFillTab(entry: DockEntry): boolean {
  return !isLeafEntry(entry) && entry.kind !== 'tray'
}

/** 系统面条目：占满整个槽（页签条让位），但不进页签条、不占页签顺序（如助手） */
export function isSurfaceEntry(entry: DockEntry | undefined): boolean {
  return entry?.kind === 'utility' && UTILITY_FACES.some((d) => d.id === entry.face && d.surface === true)
}

/** 守住整面页签的不变量：里面空了就撤掉这一页（最后一页退回普通页签），多了也退回普通 */
export function settleFullTabs(slot: { tabs: DockTab[]; activeTab: string }): void {
  for (const tab of [...slot.tabs]) {
    if (!tab.full || (tab.cards.length === 1 && canFillTab(tab.cards[0]!))) continue
    const at = slot.tabs.indexOf(tab)
    if (tab.cards.length > 0 || slot.tabs.length === 1) {
      delete tab.full
      continue
    }
    slot.tabs.splice(at, 1)
    if (slot.activeTab === tab.id) slot.activeTab = slot.tabs[Math.min(at, slot.tabs.length - 1)]!.id
  }
}

/** 当前 tab：id 找不到时回第一张（归一保证至少有一张） */
export function activeDockTab(slot: { tabs: DockTab[]; activeTab: string }): DockTab {
  return slot.tabs.find((t) => t.id === slot.activeTab) ?? slot.tabs[0]!
}

/**
 * 工具卡的收起态键：默认 tab 沿用扁平 key，旧落盘（无实例 id）的派生/工具卡在其它 tab
 * 按 tab 分开；带实例 id 的卡与块/小卡同口径，状态跟着唯一实例 key 走。
 */
export function cardStateKey(tabId: string, entry: DockEntry): string {
  const key = dockKey(entry)
  if (tabId === DEFAULT_DOCK_TAB_ID) return key
  if ((entry.kind === 'derived' || entry.kind === 'utility') && entry.instance === undefined) return `${tabId}:${key}`
  return key
}

/** 卡片摆放的实例键：同一个块可以在同侧两个 tab 各摆一份，拖拽落点要分得清 */
export function cardInstanceId(side: 'left' | 'right', tabId: string, key: string): string {
  return `${side}:${tabId}:${key}`
}

/**
 * 窗口卡「常驻」（pin）位的落盘键：块窗口按摆放实例（侧别+页签+块）存，
 * 同一块在左右槽/同侧不同页签各有自己的 pin；跨槽/跨页签搬家时由写入口迁移。
 * 非块条目（无 pin 开关的家具）沿用扁平 key，不造新形状。
 */
export function windowPinKey(side: 'left' | 'right', tabId: string, entry: DockEntry): string {
  return entry.kind === 'block' ? cardInstanceId(side, tabId, dockKey(entry)) : dockKey(entry)
}

/** 拖拽载荷的反解：形状不对就不猜 */
export function parseCardInstanceId(raw: string): { side: 'left' | 'right'; tabId: string; key: string } | null {
  const parts = raw.split(':')
  if (parts.length < 3) return null
  const [side, ...rest] = parts
  if (side !== 'left' && side !== 'right') return null
  const tabId = rest.shift()
  const key = rest.join(':')
  return tabId && key ? { side, tabId, key } : null
}

/**
 * 「按 key 找条目」的**唯一一份**。
 *
 * 槽里是一条有序列表，盘是这条列表里的一种条目——所以顶层找不到时下探一层
 * （盘的深度恒为 1，不递归）。返回**装着它的那份列表 ＋ 下标**：调用方直接在
 * `list` 上 splice，不用再关心条目住顶层还是住盘里。
 *
 * 之前每个动作（找槽、关卡、移动、加小卡）各写一遍 `findIndex(dockKey === key)`，
 * 盘一进来就要么漏掉盘内的条目、要么每处再抄一遍下探——收成一份，漏一处编译期就看得见。
 */
export function findDock(cards: DockEntry[], key: string): { list: DockEntry[]; index: number } | null {
  for (let i = 0; i < cards.length; i++) {
    const entry = cards[i]!
    if (dockKey(entry) === key) return { list: cards, index: i }
    if (entry.kind === 'tray') {
      const inner = entry.cards
      for (let j = 0; j < inner.length; j++) {
        if (dockKey(inner[j]!) === key) return { list: inner, index: j }
      }
    }
  }
  return null
}

/** 入口条单项的视觉左右对齐（单段根统一按左排） */
export type BarAlign = 'left' | 'right'

/**
 * 顶栏入口有三处可放区：窗口带左侧工具区（leftTools）、第二行编辑器抬头的中间命令条
 * （middleTools，单段有序列表，不再区分左右段）与窗口带右侧入口区（rightTools）。
 * 右侧系统控件区不是入口条，不在这三区里。
 */
export type BarZone = 'leftTools' | 'middleTools' | 'rightTools'

const BAR_ZONES: readonly BarZone[] = ['leftTools', 'middleTools', 'rightTools']

/** 顶栏入口条的三区列表（prefs.dock.topbar 的读写形状；旧字节缺一区时视为空区） */
export interface BarEntryLists {
  leftTools?: DockEntry[]
  middleTools?: DockEntry[]
  rightTools?: DockEntry[]
}

/** 落盘形状始终带齐三区 */
export interface BarPins extends BarEntryLists {
  leftTools: DockEntry[]
  middleTools: DockEntry[]
  rightTools: DockEntry[]
}

function barZoneList(bar: BarEntryLists, zone: BarZone): DockEntry[] | undefined {
  return bar[zone]
}

export interface BarEntryLocation {
  list: DockEntry[]
  index: number
  tray: Extract<DockEntry, { kind: 'tray' }> | null
  align: BarZone
}

/** 在入口条里按 key 定位条目（顶层或组内一层）；定位与摘除共用这一份下探 */
export function locateBarEntry(bar: BarEntryLists, id: string): BarEntryLocation | null {
  for (const align of BAR_ZONES) {
    const list = barZoneList(bar, align)
    if (!list) continue
    for (let i = 0; i < list.length; i++) {
      const e = list[i]!
      if (dockKey(e) === id) return { list, index: i, tray: null, align }
      if (e.kind === 'tray') {
        const j = e.cards.findIndex((c) => dockKey(c) === id)
        if (j >= 0) return { list: e.cards, index: j, tray: e, align }
      }
    }
  }
  return null
}

/** 从入口条摘一枚条目（顶层或组内）；组空了连组一起摘 */
export function takeBarEntryFromBar(bar: BarEntryLists, id: string): DockEntry | null {
  const loc = locateBarEntry(bar, id)
  if (!loc) return null
  const [entry] = loc.list.splice(loc.index, 1)
  if (loc.tray && loc.tray.cards.length === 0) {
    const outer = barZoneList(bar, loc.align)
    const at = outer?.indexOf(loc.tray) ?? -1
    if (at >= 0) outer!.splice(at, 1)
  }
  return entry ?? null
}

/** 顶栏入口拖进槽的合法口径：在条上且是叶子（组本身不是叶子） */
export function isMovableBarLeaf(bar: BarEntryLists, id: string): boolean {
  const loc = locateBarEntry(bar, id)
  return loc !== null && isLeafEntry(loc.list[loc.index]!)
}

export type BarDropSpot =
  | { kind: 'order'; align: BarZone; targetId: string | null; place: 'before' | 'after' }
  | { kind: 'into'; trayId: string }

export function barTrayOfId(bar: BarEntryLists, id: string): Extract<DockEntry, { kind: 'tray' }> | null {
  for (const zone of BAR_ZONES) {
    const list = barZoneList(bar, zone)
    if (!list) continue
    for (const e of list) if (e.kind === 'tray' && dockKey(e) === id) return e
  }
  return null
}

/** 把条目插进入口条；调用方先做重/叶子校验，这里只认落点（缺省落到第二行中间命令条末尾） */
export function insertBarEntry(bar: BarEntryLists, entry: DockEntry, spot?: BarDropSpot | null): boolean {
  if (spot?.kind === 'into') {
    const tray = barTrayOfId(bar, spot.trayId)
    if (!tray || !isLeafEntry(entry)) return false
    tray.cards.push(entry)
    return true
  }
  const align: BarZone = spot?.kind === 'order' ? spot.align : 'middleTools'
  let list = barZoneList(bar, align)
  if (!list) {
    if (align === 'leftTools' && bar.leftTools === undefined) {
      bar.leftTools = []
      list = bar.leftTools
    } else if (align === 'rightTools' && bar.rightTools === undefined) {
      bar.rightTools = []
      list = bar.rightTools
    } else {
      return false
    }
  }
  let index = list.length
  if (spot?.kind === 'order' && spot.targetId !== null) {
    const ti = list.findIndex((e) => dockKey(e) === spot.targetId)
    if (ti >= 0) index = spot.place === 'before' ? ti : ti + 1
  }
  list.splice(index, 0, entry)
  return true
}

/**
 * 顶栏入口迁移/排序的原子动作：先验落点，再摘出并插入。失败时输入零改动
 * （不丢项、不重复）；顶部左 / 第二行中间 / 顶部右三区之间、区内、进出组都走这一条。
 */
export function moveBarEntryInBar(bar: BarEntryLists, id: string, spot: BarDropSpot): boolean {
  const src = locateBarEntry(bar, id)
  if (!src) return false
  const entry = src.list[src.index]!
  if (spot.kind === 'into') {
    if (src.tray && dockKey(src.tray) === spot.trayId) return false
    if (!isLeafEntry(entry)) return false
    const target = barTrayOfId(bar, spot.trayId)
    if (!target || target.cards.some((c) => dockKey(c) === id)) return false
    takeBarEntryFromBar(bar, id)
    target.cards.push(entry)
    return true
  }
  if (spot.targetId === id) return false
  if (!barZoneList(bar, spot.align)) return false
  if (spot.targetId !== null) {
    const target = locateBarEntry(bar, spot.targetId)
    if (!target || target.align !== spot.align || target.tray) return false
  }
  takeBarEntryFromBar(bar, id)
  return insertBarEntry(bar, entry, spot)
}

export type CardToBarPlan =
  | { kind: 'invalid' }
  | { kind: 'missing' }
  | { kind: 'not-leaf'; entry: DockEntry }
  | { kind: 'duplicate'; entry: DockEntry; key: string }
  | {
      kind: 'move'
      entry: DockEntry
      key: string
      tab: DockTab
      found: { list: DockEntry[]; index: number }
      spot: BarDropSpot | null
    }

/** 槽卡片（card 载荷）→ 顶栏入口条的计划：只读输入；重名留在槽里（装配层给提示） */
export function planCardToBar(
  bar: BarEntryLists,
  tabs: { left: readonly DockTab[]; right: readonly DockTab[] },
  payload: string,
  spot: BarDropSpot | null = null,
): CardToBarPlan {
  const src = parseCardInstanceId(payload)
  if (!src) return { kind: 'invalid' }
  const tab = (src.side === 'left' ? tabs.left : tabs.right).find((t) => t.id === src.tabId)
  if (!tab) return { kind: 'missing' }
  const found = findDock(tab.cards, src.key)
  if (!found) return { kind: 'missing' }
  const entry = found.list[found.index]!
  if (!isBarEntry(entry)) return { kind: 'not-leaf', entry }
  const key = dockKey(entry)
  if (locateBarEntry(bar, key)) return { kind: 'duplicate', entry, key }
  // 组可以整条住进顶栏，但不能塞进另一个组（盘的深度恒为 1）
  if (spot?.kind === 'into') {
    if (entry.kind === 'tray' || !barTrayOfId(bar, spot.trayId)) return { kind: 'missing' }
  }
  return { kind: 'move', entry, key, tab, found, spot }
}

export interface PinSlotAt {
  targetId: string | null
  place: 'before' | 'after' | 'end'
}

/**
 * 入口插进槽当前 tab 的落点下标。
 * 指定了顶层卡就落在它前/后；没指定或目标不在了就沿用菜单「移到槽」的口径：
 * 最后一张顶层小卡（cmd／shortcut）之后。
 */
export function pinSlotInsertIndex(cards: readonly DockEntry[], at: PinSlotAt | null): number {
  if (at?.targetId) {
    const i = cards.findIndex((e) => dockKey(e) === at.targetId)
    if (i >= 0) return at.place === 'before' ? i : i + 1
  }
  let lastLeaf = -1
  for (let i = 0; i < cards.length; i++) if (isLeafEntry(cards[i]!)) lastLeaf = i
  return lastLeaf + 1
}

export type PinToSlotPlan =
  | { kind: 'missing' }
  | { kind: 'not-leaf'; entry: DockEntry }
  | { kind: 'duplicate'; entry: DockEntry }
  | { kind: 'move'; entry: DockEntry; index: number; location: BarEntryLocation }

/** 顶栏入口 → 槽当前 tab 的移动计划：只读输入，摘条与插入由装配层照计划落地 */
export function planPinToSlot(
  bar: BarEntryLists,
  cards: DockEntry[],
  id: string,
  at: PinSlotAt | null = null,
): PinToSlotPlan {
  const loc = locateBarEntry(bar, id)
  if (!loc) return { kind: 'missing' }
  const entry = loc.list[loc.index]!
  if (!isBarEntry(entry)) return { kind: 'not-leaf', entry }
  if (findDock(cards, dockKey(entry))) return { kind: 'duplicate', entry }
  return { kind: 'move', entry, index: pinSlotInsertIndex(cards, at), location: loc }
}

/**
 * 写出侧的空盘解散：**0 件就没有容器**（容器是内容的推论）。
 *
 * 只在**写路径**上跑（每次写入后调一次）——读路径（归一）不动空盘，
 * 读时悄悄删等于替用户做了一次没说出口的写。返回被解散盘的 key，
 * 调用方顺手清收起／单卡表里指向它们的键。
 */
export function dissolveEmptyTrays(cards: DockEntry[]): string[] {
  const removed: string[] = []
  for (let i = cards.length - 1; i >= 0; i--) {
    const entry = cards[i]!
    if (entry.kind === 'tray' && entry.cards.length === 0) {
      cards.splice(i, 1)
      removed.push(dockKey(entry))
    }
  }
  return removed
}

/**
 * 一张卡**此刻收着吗** —— 收起状态的**唯一**判据（渲染、槽头按钮、卡片菜单都问它）。
 *
 * 只有一条差于落盘的 `collapsedCards`：**单卡目标那一张此刻展开**。
 * 理由与中心「聚焦即展开」同一条 —— 整槽只剩它一张时，收起它等于把「看」收成一颗头。
 * 用户真要在单卡期间收起它 ⇒ `toggleCollapse` 退出单卡并写下这次收起
 * （于是这里回到「收着」），以他这次为准。
 *
 * ⚠️ 不要再在各处直接读 `collapsedCards[key]`：那会让这条规则在渲染、槽头图标、
 *    卡片菜单里各答一遍，漏一处就是「图标说收起、卡是展开的」。
 */
export function isCardCollapsed(
  dock: { collapsedCards: Record<string, true> },
  tab: DockTab,
  entry: DockEntry,
): boolean {
  if (tab.full || dock.collapsedCards[cardStateKey(tab.id, entry)] !== true) return false
  return tab.solo !== dockKey(entry)
}

export interface DerivedCardDecl {
  id: DerivedCardId
  /** 画廊里的图标（`lucide:<name>`，与命令声明的 `tile.icon` 同一套解析） */
  icon: string
  /** 画廊里的标题（字典 id；UI 调 `t()` 取字） */
  label: MsgId
}

/**
 * 派生卡目录：**画廊列什么、`addDerived` 收什么、渲染分支穷举什么**都从这一份来。
 *
 * 早先画廊自己列一张表、渲染器自己写一串 `id === '…' ? …`，两边各答一遍「有哪些派生卡」；
 * 加一张卡时漏掉一边的表现是「画廊里有、点了没反应」。
 */
export const DERIVED_CARDS: readonly DerivedCardDecl[] = [
  { id: 'longlib', icon: 'lucide:library', label: 'ui.lib.title' },
  { id: 'library', icon: 'lucide:library', label: 'ui.library.title' },
  { id: 'calendar', icon: 'lucide:calendar-days', label: 'ui.cal.title' },
  { id: 'belongs', icon: 'lucide:list-tree', label: 'ui.belongs.treeTitle' },
  { id: 'trash', icon: 'lucide:trash-2', label: 'ui.dock.trash' },
]

export function isDerivedCardId(v: unknown): v is DerivedCardId {
  return typeof v === 'string' && DERIVED_CARDS.some((d) => d.id === v)
}

/** 单卡的图标解析器：块/命令/快捷卡的身份图标由装配层按当前库与命令表现算 */
export type DockTabIconResolver = (entry: DockEntry) => string | undefined

/**
 * 页签前置图标：**从页签内容派生**，不落盘、不改旧 tab 结构。
 * 空页签给添加入口图标，多卡给分层图标；单卡用该卡自己的图标（派生/工具面查目录，
 * 块/命令/快捷卡交给解析器按身份与入口图标现算）。
 */
export function dockTabIcon(cards: readonly DockEntry[], resolveIcon?: DockTabIconResolver): string {
  const live = cards.filter((e) =>
    e.kind === 'tray'
      ? e.cards.length > 0
      : e.kind === 'utility'
        ? UTILITY_FACES.some((d) => d.id === e.face && d.slot === true)
        : true,
  )
  if (live.length === 0) return 'lucide:square-plus'
  if (live.length > 1) return 'lucide:layers'
  const only = live[0]!
  switch (only.kind) {
    case 'derived':
      return DERIVED_CARDS.find((d) => d.id === only.card)?.icon ?? 'lucide:layout-grid'
    case 'utility':
      return UTILITY_FACES.find((d) => d.id === only.face)?.icon ?? 'lucide:layout-grid'
    case 'plugin':
      return resolveIcon?.(only)?.trim() || 'lucide:puzzle'
    case 'tray':
      return 'lucide:layers'
    case 'shortcut':
      return resolveIcon?.(only)?.trim() || 'lucide:pin'
    case 'cmd':
      return resolveIcon?.(only)?.trim() || 'lucide:command'
    case 'block':
      return resolveIcon?.(only)?.trim() || 'lucide:file-text'
  }
}

/**
 * 命令参数的稳定键：同一组参数（键序无关）永远同一串，不同参数不会撞同一个 key。
 * 无参数返回空串 ⇒ 老形状 `cmd:<command>` 一个字节不变。
 */
function cmdArgsKey(args: Record<string, unknown> | undefined): string {
  if (!args) return ''
  const clean = normalizeCmdArgs(args)
  return clean === null ? '' : `#${encodeURIComponent(stableJson(clean))}`
}

function normalizeCmdArgs(args: Record<string, unknown>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  let n = 0
  for (const key of Object.keys(args).sort()) {
    if (key === '') continue
    const v = args[key]
    if (v === undefined) continue
    out[key] = v
    n++
  }
  return n === 0 ? null : out
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/**
 * 把落盘的 `cards` 归一成一串 `DockEntry`（逐项丢弃坏项，不连累整槽）。
 *
 * 同时认两种字节：
 *   · 新形状：`{kind, …}` 对象；
 *   · 旧形状：扁平字符串（老设备状态里存的就是它）。
 *
 * 盘的读路径**只降级，不丢用户的卡**：
 *   · 盘里读到**嵌套盘** ⇒ 成员摊平到原位（递归，深度归一为 1）；
 *   · 盘里读到**窗口类条目**（block／derived／utility——它们自己就有容器语义，
 *     收进盘等于第二个槽）⇒ 上提到盘后一位，相遇顺序不变；
 *   · **id 立不住的盘**（缺 id／撞了已有盘的 id）⇒ 原地摊平成普通条目。
 * 同一个 key 只留第一份（口径是「这份露面」，不管它住顶层还是住盘里）。
 * 空盘**不在读路径解散**：那是写出时的规则（`dissolveEmptyTrays`）——
 * 读时悄悄删等于替用户做了一次没说出口的写。
 */
export function canonicalDockEntries(raw: unknown): DockEntry[] {
  if (!Array.isArray(raw)) return []
  const out: DockEntry[] = []
  const seen = new Set<string>()
  const emit = (entry: DockEntry): void => {
    const key = dockKey(entry)
    if (seen.has(key)) return
    seen.add(key)
    out.push(entry)
  }
  for (const item of raw) emitTopLevel(item, seen, out, emit)
  return out
}

function rawObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

/** 一个顶层位：非盘条目原样；盘归一后先放盘、再放它上提的窗口类；立不住的盘原地摊平 */
function emitTopLevel(
  item: unknown,
  seen: Set<string>,
  out: DockEntry[],
  emit: (entry: DockEntry) => void,
): void {
  const o = rawObject(item)
  if (!o || o.kind !== 'tray') {
    const entry = dockEntryOf(item)
    if (entry) emit(entry)
    return
  }
  const lifted: DockEntry[] = []
  const leaves = collectTrayLeaves(o.cards, seen, lifted)
  const id = typeof o.id === 'string' ? o.id : ''
  const key = id === '' ? null : `${DOCK_TRAY_PREFIX}${id}`
  if (key === null || seen.has(key)) {
    // id 缺了 key 就立不住；撞 id 是形状错。两种都降级成「没有这只盘」：
    // 成员按顶层条目放（叶在前、窗口类随后，原地展开顺序感不变），一张不丢。
    // 叶子与窗口类在上面已经去过重，这里直接放行。
    for (const leaf of leaves) out.push(leaf)
    for (const up of lifted) out.push(up)
    return
  }
  const title = typeof o.title === 'string' && o.title !== '' ? o.title : undefined
  const icon = typeof o.icon === 'string' && o.icon !== '' ? o.icon : undefined
  emit({ kind: 'tray', id, ...(title ? { title } : {}), ...(icon ? { icon } : {}), cards: leaves })
  for (const up of lifted) out.push(up)
}

/**
 * 顶栏入口条只接受 cmd／shortcut／tray（组只含叶子）。
 * 其余种类在槽里合法，在顶栏没有渲染器——读到就丢掉，不把坏项带进界面。
 */
export function canonicalBarEntries(raw: unknown): DockEntry[] {
  const out: DockEntry[] = []
  for (const entry of canonicalDockEntries(raw)) {
    if (entry.kind === 'cmd' || entry.kind === 'shortcut') out.push(entry)
    else if (entry.kind === 'tray' && entry.cards.length > 0) out.push(entry)
  }
  return out
}

/** 盘内容 → 去重后的叶子 ＋ 要上提的窗口类；嵌套盘递归摊平到原位（一张不丢） */
function collectTrayLeaves(rawCards: unknown, seen: Set<string>, lifted: DockEntry[]): DockEntry[] {
  const leaves: DockEntry[] = []
  if (!Array.isArray(rawCards)) return leaves
  for (const item of rawCards) {
    const o = rawObject(item)
    if (o && o.kind === 'tray') {
      // 嵌套盘的叶子摊平到**原位**；它的窗口类并入本层的上提名单（最终排外层盘后）
      const nestedLifted: DockEntry[] = []
      for (const leaf of collectTrayLeaves(o.cards, seen, nestedLifted)) leaves.push(leaf)
      for (const up of nestedLifted) lifted.push(up)
      continue
    }
    const entry = dockEntryOf(item)
    if (!entry) continue
    pushUnique(isLeafEntry(entry) ? leaves : lifted, seen, entry)
  }
  return leaves
}

function pushUnique(list: DockEntry[], seen: Set<string>, entry: DockEntry): void {
  const key = dockKey(entry)
  if (seen.has(key)) return
  seen.add(key)
  list.push(entry)
}

/** Retired Collections commands must not survive as clickable pins or key overrides. */
export function isRetiredDocTreeCommand(id: string): boolean {
  const command = id.split('|', 1)[0]
  return command === 'core.doctree/show' || command === 'core.doctree/collect' || command === 'core.doctree/add-page' || command === 'core.doctree/locate'
}

/** Retired panel in old persisted layouts; never reinterpret its flat id as a note block. */
export function isRetiredDocTreeEntry(raw: unknown): boolean {
  return raw === 'doctree' || (raw !== null && typeof raw === 'object' &&
    'kind' in raw && raw.kind === 'derived' && 'card' in raw && raw.card === 'doctree')
}

function dockEntryOf(raw: unknown): DockEntry | null {
  if (isRetiredDocTreeEntry(raw)) return null
  if (typeof raw === 'string') return legacyEntry(raw)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.kind === 'block') {
    return typeof o.block === 'string' && o.block !== '' ? { kind: 'block', block: o.block } : null
  }
  if (o.kind === 'shortcut') {
    // 目标块删了也要留住这一格（渲染层会把它画成「已删除」），所以这里只验形状
    return typeof o.block === 'string' && o.block !== '' ? { kind: 'shortcut', block: o.block } : null
  }
  if (o.kind === 'derived') {
    // 未知派生卡 id ⇒ 丢掉：它没有渲染器，留着只会是一张看不见、也关不掉的卡
    if (!isDerivedCardId(o.card)) return null
    const instance = instanceOf(o.instance)
    return instance === undefined ? { kind: 'derived', card: o.card } : { kind: 'derived', card: o.card, instance }
  }
  if (o.kind === 'cmd') {
    if (typeof o.command !== 'string' || o.command === '' || isRetiredDocTreeCommand(o.command)) return null
    if (o.args === undefined) return { kind: 'cmd', command: o.command }
    const args = rawObject(o.args)
    if (!args) return null
    const clean = normalizeCmdArgs(args)
    return clean === null ? { kind: 'cmd', command: o.command } : { kind: 'cmd', command: o.command, args: clean }
  }
  // 插件此刻在不在都留着：装回来就能接着用
  if (o.kind === 'plugin') {
    return typeof o.plugin === 'string' && o.plugin !== '' && typeof o.panel === 'string' && o.panel !== ''
      ? { kind: 'plugin', plugin: o.plugin, panel: o.panel }
      : null
  }
  // 未知工具面 id ⇒ 丢掉（与派生卡同一条理由：没有渲染器，留着就是一张看不见也关不掉的卡）
  if (o.kind === 'utility') {
    if (!isUtilityFaceId(o.face)) return null
    const instance = instanceOf(o.instance)
    return instance === undefined ? { kind: 'utility', face: o.face } : { kind: 'utility', face: o.face, instance }
  }
  return null
}

/** 旧落盘没有实例字段；空串/坏形状按缺省处理（同一条条目仍用原扁平 key 稳定读取） */
function instanceOf(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * 旧设备状态里的扁平 id。
 *
 * 只对**旧字节**做这一层判断：`cmd:` 与派生卡 id 都是**名字**（前缀／闭集），
 * 其余一律当块——**不验 hex 形状**。畸形 id 也要留住：它可能只是生成端写坏，
 * 而按形状丢掉的后果是用户的一张窗口卡静默消失（这正是旧实现踩过的坑）。
 */
function legacyEntry(id: string): DockEntry | null {
  if (id === '') return null
  if (id.startsWith(DOCK_CMD_PREFIX)) {
    const command = id.slice(DOCK_CMD_PREFIX.length)
    return command === '' || isRetiredDocTreeCommand(command) ? null : { kind: 'cmd', command }
  }
  if (isDerivedCardId(id)) return { kind: 'derived', card: id }
  return { kind: 'block', block: id }
}
