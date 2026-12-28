/**
 * **拖拽的一条缝**：拖源只报「我是谁」，落点只答「拖到我这里是什么意思」。
 *
 * 为什么要有这个文件：原先拖拽有两处各写一遍，而**通信方式还不一样** ——
 * 正文的落点读组件私有状态（`editor.dragId`），侧槽的落点读 `dataTransfer`。
 * 于是「从侧槽／面板拖一个块到正文」是**空操作**（`dragId` 是 null），不报错、也不提示。
 *
 * 三条硬约束（每一条都对应一个实际会犯的错）：
 *   1. **载荷必须能独立成立**。不能是「我认得刚才那次拖拽」——那是内部状态，跨组件就断。
 *      块载荷里只有块 id（`BLOCK_MIME`）；卡片载荷里只有卡片实例 id（`CARD_MIME`）。
 *      `text/plain` 也留一份，仅为拖到外部应用时有可读内容。
 *   2. **悬停期读不到载荷**。HTML5 在 `dragover`／`dragenter` 期间 `getData()` 一律返回空串
 *      （保护模式，只能看 `types`）⇒ 模块必须自己记住「现在拖的是谁」，否则悬停给不出提示。
 *      这份记忆是**所有落点共用的那一份**（同一时刻只可能有一次拖拽），不是某个组件的私产。
 *   3. **含义由落点注入**。模块不认识归属边、不认识命令、不认识树 —— 它只知道
 *      「X 落到了落点 Y」。加第四种落点不用改本文件。
 *
 * 放 `view/` 的理由：碰 DOM ⇒ 不是 `core`；要被 `ui/` 用（侧槽），而 `ui → view` 是允许方向。
 */
import { fixedSpace } from './fixed-space.ts'
import { placeNear } from './place.ts'
import { t } from '../core/infra/msg.ts'
import { cloneFoldSnapshot, type FoldSnapshot } from '../core/views/fold-sync.ts'

/** 块载荷的 MIME：只有它能被当成「拖的是一个块」 */
export const BLOCK_MIME = 'application/x-qua-block'

/** 目录行拖进正文时的引用载荷：值是文档块 id（树内重排仍用行 id，见 ENTRY_MIME） */
export const DOC_REF_MIME = 'application/x-qua-doc-ref'

/**
 * 回收站已删块载荷的 MIME：与普通块分开。
 *
 * 已删块在可见索引里读不到；借普通块 MIME 会让归属树等只验形状的普通落点接住它，
 * 这里只给正文落点认领（恢复并移动），普通块落点保持原先的行为。
 */
export const TRASH_MIME = 'application/x-qua-trash-block'

/** 侧槽卡片载荷的 MIME：只有它能被当成「拖的是一张卡」（移动窗口/排序） */
export const CARD_MIME = 'application/x-qua-dock-card'

/** 侧槽页签标签载荷的 MIME：拖拽排序（同一侧栏内重排，必要时跨左右栏移动） */
export const DOCK_TAB_MIME = 'application/x-qua-dock-tab'

/** 顶栏入口载荷的 MIME：只承载入口条内重排／移入分组，不进槽的卡片命名空间 */
export const PIN_MIME = 'application/x-qua-pin'

/** 挂载区 tab 载荷的 MIME：只有它能被当成「拖的是一栏查询」（排序） */
export const TAB_MIME = 'application/x-qua-mount-tab'

/** 标签载荷的 MIME：一枚块标签胶囊，拖到别的块＝挂上去（同宿主＝重排，由那个落点自己接） */
export const TAG_MIME = 'application/x-qua-tag'

/** 拖到**外部应用**时的可读内容（不是给别人当块用的） */
const TEXT_MIME = 'text/plain'

/** 块 id 的形状（32 位十六进制）。只验形状，不查库 —— 「在不在库里」是落点的事 */
const ID_SHAPE = /^[0-9a-f]{32}$/

export function isBlockId(v: unknown): v is string {
  return typeof v === 'string' && ID_SHAPE.test(v)
}

/** 此刻正在拖的那个块/那张卡（`dragover` 期间唯一可得的来源） */
let draggingBlock: string | null = null
/** 资料库目录行拖出的文档引用（只在资料库注入） */
let draggingDocRef: string | null = null
/** 这次块拖拽的整组（多选时为选区最上层根；单选时缺省 `[draggingBlock]`） */
let draggingBlockIds: readonly string[] = []
/** 这次块拖拽的源编辑器生效折叠快照（含根/隐藏后代/身体表）；无实际编辑器的来源为 null */
let draggingBlockFolds: FoldSnapshot | null = null
/** 此刻从回收站拖出的已删块（与普通块拖拽分开，悬停期同样只能读记忆） */
let draggingTrashBlock: string | null = null
let draggingCard: string | null = null
let draggingPin: string | null = null
let draggingTab: string | null = null
let draggingTag: string | null = null
/** 这枚标签来自哪一块：同宿主落点交给重排，跨宿主落点才挂上去 */
let draggingTagHost: string | null = null
/**
 * 这一次块拖拽**此刻**是不是引用式（悬停时按着 ⌥）。
 *
 * 为什么住在这里、而不是 `DataTransfer` 里：载荷必须能独立成立（只有块 id），
 * 语义属于**这一次拖拽**，不是块的身份。也不放落点私有状态里 —— 悬停反馈（hint／
 * 光标）与落手必须读同一份值，而它们是同一个落点上的两段代码。
 *
 * ⚠️ **值在每次 `dragover` 刷新，落手读最后一次刷新的那一份**：
 *    · 拖拽期间**键盘事件不派发**（实测：起拖后按 ⌥，`keydown`／`keyup` 一个都不来），
 *      所以只有 `dragover` 的 `altKey` 能反映用户此刻的手；起拖时锁死会让「拖到一半
 *      再按 ⌥」永远不生效 —— 而这是最常见的手势；
 *    · 但落手必须与**最后一次悬停提示**同源：提示说「移到」时松手不能插引用。
 *      ⇒ 不是「每次都读 drop 自己的 altKey」，而是「悬停时刷新、落手读这一份」。
 */
let draggingAsRef = false

/**
 * 拖源：只报「我是谁」。
 *
 * `asRef` 是初值（`dragstart` 的 `clickModsOf(e).altKey`，修饰键唯一取法）：
 * 它在第一次 `dragover` 之前就可能要用（提示的第一帧）；之后每次悬停都会刷新。
 */
export function setDragBlock(dt: DataTransfer | null, id: string, asRef = false): void {
  draggingBlock = id
  draggingBlockIds = [id]
  draggingBlockFolds = null
  draggingAsRef = asRef
  if (!dt) return
  dt.setData(BLOCK_MIME, id)
  // 只有拿到块 id 时才写 text/plain：拖一段普通文字进来不该被当成块
  dt.setData(TEXT_MIME, id)
  // 同一个块可以移（正文）、可以建关系（面板）、可以钉住（侧槽）⇒ 三种都允许
  dt.effectAllowed = 'all'
}

/** 目录行的引用载荷：与 ENTRY_MIME（行 id）分开；正文只认这个文档块 id */
export function setDragDocRef(dt: DataTransfer | null, id: string): void {
  draggingDocRef = id
  if (!dt) return
  dt.setData(DOC_REF_MIME, id)
}

/**
 * 拖源补上「这一次拖的整组」：多选 / 跨块文字选区的整组语义住在编辑器 `Drag.begin`，
 * 载荷里仍只有单个块 id（跨组件独立成立），整组只住悬停记忆供落点（如助手材料）读取。
 * 只在一次块拖拽已由 `setDragBlock` 开始后生效；空组/脏 id 过滤后为空则回落 `[draggingBlock]`。
 */
/** 拖源是实际编辑器时，起拖那一刻记下它的生效折叠快照；落点据此种子新摆放 */
export function setDragBlockFolds(snapshot: FoldSnapshot | null): void {
  draggingBlockFolds = snapshot ? cloneFoldSnapshot(snapshot) : null
}

/** 这一次拖拽的源编辑器折叠快照（拷贝）；没有实际编辑器或不是这次拖的块 ⇒ null */
export function currentDraggedBlockFolds(id: string): FoldSnapshot | null {
  if (draggingBlock === null || draggingBlockFolds === null || !draggingBlockIds.includes(id)) return null
  return cloneFoldSnapshot(draggingBlockFolds)
}

export function setDragBlockGroup(ids: readonly string[]): void {
  if (draggingBlock === null) return
  const unique: string[] = []
  for (const id of ids) {
    if (isBlockId(id) && !unique.includes(id)) unique.push(id)
  }
  draggingBlockIds = unique.length > 0 ? unique : [draggingBlock]
}

/** 回收站拖源：载荷只有已删块 id，与普通块分开（`TRASH_MIME`） */
export function setDragTrashBlock(dt: DataTransfer | null, id: string): void {
  draggingTrashBlock = id
  draggingAsRef = false
  if (!dt) return
  dt.setData(TRASH_MIME, id)
  dt.setData(TEXT_MIME, id)
  dt.effectAllowed = 'move'
}

/**
 * 悬停期刷新「这一次悬停的意图」（由落点每次 `dragover` 调一次）。
 *
 * 只在**落点自己接受**这次悬停时调用：⌥ 的引用语义只属于正文行间三区，
 * 别的落点（侧槽／归属树／看板）不读它，也不该改它。
 */
export function noteDragRef(asRef: boolean): void {
  draggingAsRef = asRef
}

/** 这一次块拖拽此刻是不是引用式（悬停时刷新；提示、光标与落手读同一份） */
export function isRefDrag(): boolean {
  return draggingBlock !== null && draggingAsRef
}

/** 卡片拖源：移动窗口/排序。载荷只有卡片实例 id，与块载荷分开 */
export function setDragCard(dt: DataTransfer | null, id: string): void {
  draggingCard = id
  syncTopbarDropRegion()
  if (!dt) return
  dt.setData(CARD_MIME, id)
  dt.setData(TEXT_MIME, id)
  dt.effectAllowed = 'move'
}

export function setDragPin(dt: DataTransfer | null, id: string): void {
  draggingPin = id
  syncTopbarDropRegion()
  if (!dt) return
  dt.setData(PIN_MIME, id)
  dt.setData(TEXT_MIME, id)
  dt.effectAllowed = 'move'
}

/**
 * 顶栏入口条平时继承 #topbar 的拖窗区；卡片/入口真在拖时临时切 no-drag，
 * 让 Electron 把整条入口条（含空白带与按钮间隙）的指针事件交给落点。
 * 状态由 draggingCard/draggingPin 派生，清拖拽时同步撤回，不留永久失效区。
 */
function syncTopbarDropRegion(): void {
  if (typeof document === 'undefined' || !document.body) return
  if (draggingCard !== null || draggingPin !== null) document.body.dataset.topbarDropActive = '1'
  else delete document.body.dataset.topbarDropActive
}

/** 挂载区 tab 拖源：载荷只有 tab 的稳定 id（数组位只表示顺序，id 才是身份） */
export function setDragTab(dt: DataTransfer | null, id: string): void {
  draggingTab = id
  if (!dt) return
  dt.setData(TAB_MIME, id)
  dt.setData(TEXT_MIME, id)
  dt.effectAllowed = 'move'
}

/**
 * 标签拖源：载荷只有标签块 id，宿主 id 只住在悬停记忆里（不是载荷的一部分）。
 * `text/plain` 写可读的标签名——拖到外部应用时它只是一段文字，不是协议串。
 */
export function setDragTag(dt: DataTransfer | null, tagId: string, hostId: string, label: string): void {
  draggingTag = tagId
  draggingTagHost = hostId
  if (!dt) return
  dt.setData(TAG_MIME, tagId)
  dt.setData(TEXT_MIME, label)
  // 一次拖拽两种落点：同宿主重排是 move、拖到别的块是 copy——
  // effectAllowed 只写 copy 时，浏览器会在同宿主 dragover 设 dropEffect='move' 那一刻
  // 撤销整次拖拽（没有 drop 事件、只有 dragend），重排永远写不进模型。
  dt.effectAllowed = 'copyMove'
}

/** 收掉这次的拖拽（`dragend`／`drop` 之后必须调，否则悬停期会读到脏值） */
export function clearDragBlock(): void {
  draggingBlock = null
  draggingBlockIds = []
  draggingBlockFolds = null
  draggingAsRef = false
  hideHint()
}

export function clearDragDocRef(): void {
  draggingDocRef = null
  hideHint()
}

export function clearDragTrashBlock(): void {
  draggingTrashBlock = null
  hideHint()
}

export function clearDragCard(): void {
  draggingCard = null
  syncTopbarDropRegion()
  hideHint()
}

export function clearDragPin(): void {
  draggingPin = null
  syncTopbarDropRegion()
  hideHint()
}

export function clearDragTab(): void {
  draggingTab = null
  hideHint()
}

export function clearDragTag(): void {
  draggingTag = null
  draggingTagHost = null
  hideHint()
}

/** 全局拖拽结束：三种载荷一起清（`dragend` 可能落在任何地方，甚至不来） */
export function clearDrag(): void {
  draggingBlock = null
  draggingBlockIds = []
  draggingBlockFolds = null
  draggingDocRef = null
  draggingTrashBlock = null
  draggingCard = null
  draggingPin = null
  draggingTab = null
  draggingTag = null
  draggingTagHost = null
  draggingAsRef = false
  rejectDrop = null
  syncTopbarDropRegion()
  hideHint()
}

export function currentDraggedId(): string | null {
  return draggingBlock
}

export function currentDraggedDocRefId(): string | null {
  return draggingDocRef
}

/** 此刻从回收站拖出的已删块 id（没有就是 null） */
export function currentDraggedTrashBlockId(): string | null {
  return draggingTrashBlock
}

/** 这一次块拖拽的整组 id（未在拖块时为空；单块为 `[id]`，多选为选区最上层根） */
export function currentDraggedBlockIds(): readonly string[] {
  return draggingBlock === null ? [] : draggingBlockIds
}

export function currentDraggedCardId(): string | null {
  return draggingCard
}

export function currentDraggedPinId(): string | null {
  return draggingPin
}

export function currentDraggedTabId(): string | null {
  return draggingTab
}

export function currentDraggedTagId(): string | null {
  return draggingTag
}

/** 悬停记忆：这枚标签来自哪一块（同宿主交给重排落点，跨宿主才挂） */
export function draggedTagHostId(): string | null {
  return draggingTagHost
}

/** 载荷里是不是块（只按 MIME 判，不看内容） */
export function hasBlockPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(BLOCK_MIME) ?? false
}

/** 载荷里是不是目录行的文档引用（只按 MIME 判，不看内容） */
export function hasDocRefPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(DOC_REF_MIME) ?? false
}

/** 载荷里是不是回收站已删块（只按 MIME 判，不看内容） */
export function hasTrashPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(TRASH_MIME) ?? false
}

/** 载荷里是不是卡片（只按 MIME 判，不看内容） */
export function hasCardPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(CARD_MIME) ?? false
}

export function hasDockTabPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(DOCK_TAB_MIME) ?? false
}

export function hasPinPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(PIN_MIME) ?? false
}

/** 载荷里是不是挂载区 tab（只按 MIME 判，不看内容） */
export function hasTabPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(TAB_MIME) ?? false
}

export function hasTagPayload(dt: DataTransfer | null): boolean {
  return dt?.types?.includes(TAG_MIME) ?? false
}

/** 内部载荷总判据：任一自家 MIME 在场（悬停期读 `types` 即可） */
export function hasInternalPayload(dt: DataTransfer | null): boolean {
  return hasBlockPayload(dt) || hasDocRefPayload(dt) || hasTrashPayload(dt) || hasCardPayload(dt) || hasPinPayload(dt) || hasTabPayload(dt) || hasTagPayload(dt) || hasDockTabPayload(dt)
}

/**
 * 松手期：从载荷里读块 id。
 *
 * 形状不对（外部拖来的文字、别的应用的自定义类型）一律 `null` ——
 * 不在这里「猜一个」，也不用 `kb.get` 事后兜底：不是块就不是块。
 */
export function draggedBlockId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(BLOCK_MIME) ?? ''
  return isBlockId(raw) ? raw : null
}

export function draggedDocRefId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(DOC_REF_MIME) ?? ''
  return isBlockId(raw) ? raw : null
}

/** 松手期：从载荷里读回收站已删块 id（形状不对一律 null） */
export function draggedTrashBlockId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(TRASH_MIME) ?? ''
  return isBlockId(raw) ? raw : null
}

/** 松手期：从载荷里读卡片 id（卡片 id 是块 id 或派生卡名，只验非空） */
export function draggedCardId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(CARD_MIME) ?? ''
  return raw === '' ? null : raw
}

/** 松手期：从载荷里读挂载区 tab 的 id（只验非空） */
export function draggedPinId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(PIN_MIME) ?? ''
  return raw === '' ? null : raw
}

export function draggedTabId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(TAB_MIME) ?? ''
  return raw === '' ? null : raw
}

export function draggedTagId(dt: DataTransfer | null): string | null {
  const raw = dt?.getData(TAG_MIME) ?? ''
  return isBlockId(raw) ? raw : null
}

/* ------------------------------------------------------------ 悬停提示 */

/**
 * 悬停期的那一句话。
 *
 * 为什么由模块自己画：含义既然按落点变，就必须在**松手前**说出来；每个落点各画一份
 * 会漂移（有的写了、有的忘了）。模块只负责把落点给的那句话贴在指针旁，不知道它的意思。
 */
let hintEl: HTMLElement | null = null
/** 拒绝目标上松手：`dropEffect='none'` 不派 `drop`，出口留到 `dragend` 兑现一次 */
let rejectDrop: (() => void) | null = null

function showHint(text: string, e: DragEvent): void {
  if (text === '') {
    hideHint()
    return
  }
  if (!hintEl) {
    hintEl = document.createElement('div')
    hintEl.className = 'dnd-hint ui-ellipsis'
    hintEl.setAttribute('role', 'presentation')
    document.body.appendChild(hintEl)
  }
  if (hintEl.textContent !== text) hintEl.textContent = text
  const { scale, vw, vh } = fixedSpace(hintEl)
  const x = e.clientX / scale + 12
  const y = e.clientY / scale
  const at = placeNear({
    boxW: hintEl.offsetWidth,
    boxH: hintEl.offsetHeight,
    vw,
    vh,
    anchor: { left: x, right: x, top: y, bottom: y },
    side: 'below',
    align: 'left',
    gap: 12,
    pad: 8,
  })
  hintEl.style.left = CSS.px(at.left).toString()
  hintEl.style.top = CSS.px(at.top).toString()
}

function hideHint(): void {
  if (!hintEl) return
  hintEl.remove()
  hintEl = null
}

/* ------------------------------------------------------------ 落点 */

/** 拖拽光标（`dropEffect`）：搬走／建关系／开窗钉住 */
export type DropEffect = 'move' | 'link' | 'copy'

export interface DropTargetOpts {
  /**
   * 载荷种类：`block`（缺省）＝块 id；`card`＝侧槽卡片实例 id；
   * `tab`＝挂载区那一栏的稳定 id。三种载荷分开判 MIME。
   */
  kind?: 'block' | 'docRef' | 'trash' | 'card' | 'pin' | 'tab' | 'tag'
  /**
   * 这一刻拖到这儿代表谁（`null` ＝ 不指向具体块）。
   *
   * ⚠️ 是**函数而不是值**：同一个容器里的落点常常随指针动（正文三区、列表行）。
   *    静态落点写 `() => id` 就行。
   */
  targetId: (e: DragEvent) => string | null
  /** 接不接受（缺省全接）。拒绝时**不** `preventDefault` ⇒ 浏览器不把它当落点，也就不会亮 */
  accept?: (draggedId: string, e: DragEvent) => boolean
  /** **落点自己说会变成什么**——悬停时就要能读出来（必填） */
  hint: (draggedId: string, e: DragEvent) => string
  /**
   * 悬停期的**第一件事**（在接受之后、算光标与提示之前），每次 `dragover` 一次。
   *
   * 为什么需要：有些含义来自「用户此刻手上的修饰键」，而**拖拽期间键盘事件不派发**，
   * 只有拖事件带 `altKey`。落点借这一格把「这一帧的意图」记下来，让随后的
   * `effect`／`hint` 与最终 `drop` 读**同一份**——否则会出现「提示说移走、松手插了引用」。
   */
  onHover?: (draggedId: string, e: DragEvent) => void
  /**
   * 三种含义各用各的光标（`dropEffect`）。
   *
   * 也可以给函数：同一个落点在**同一次拖拽里**可能换含义（正文三区按 ⌥ 在
   * 「移走」与「建关系」之间切），而悬停期只能读这一处。
   */
  effect?: DropEffect | ((draggedId: string, e: DragEvent) => DropEffect)
  /** 被 `accept` 拒绝时说的话；缺省静默。拒绝不 `preventDefault` ⇒ `dropEffect='none'` */
  rejectHint?: (draggedId: string, e: DragEvent) => string
  /** 拒绝目标松手时的出口（`dropEffect='none'` 不派 `drop`；通常是一句 toast） */
  onRejectDrop?: (draggedId: string) => void
  /** 松手：含义由落点注入（通常是一次 `registry.invoke`） */
  onDrop: (draggedId: string, targetId: string | null, e: DragEvent) => void
  /** 高亮用的 dataset 键（缺省 `drop`；给了 `mark`/`unmark` 就不写） */
  attr?: string
  /** 自己画高亮（正文三区那种要分 before/after/inside 的）。给了就不用 `attr` */
  mark?: (draggedId: string, e: DragEvent) => void
  /** 收掉高亮（与 `mark` 配对） */
  unmark?: () => void
}

/**
 * 绑一个落点；返回解绑函数。
 *
 * 「拒绝」由落点声明：不能拖进自己的子树是**树**的规则（正文落点），
 * 成环是**边图**的规则（由命令层拒绝）。两套规则各归各的图，模块不掺和。
 */
export function bindDropTarget(el: HTMLElement, o: DropTargetOpts): () => void {
  const attr = o.attr ?? 'drop'
  const kind = o.kind ?? 'block'
  /** 三种载荷各自的四件：悬停期读谁、怎么判载荷、松手期怎么读、事后怎么清（一张表，不写三元链） */
  const KINDS = {
    block: { now: currentDraggedId, has: hasBlockPayload, read: draggedBlockId, clear: clearDragBlock },
    docRef: { now: currentDraggedDocRefId, has: hasDocRefPayload, read: draggedDocRefId, clear: clearDragDocRef },
    trash: { now: currentDraggedTrashBlockId, has: hasTrashPayload, read: draggedTrashBlockId, clear: clearDragTrashBlock },
    card: { now: currentDraggedCardId, has: hasCardPayload, read: draggedCardId, clear: clearDragCard },
    pin: { now: currentDraggedPinId, has: hasPinPayload, read: draggedPinId, clear: clearDragPin },
    tab: { now: currentDraggedTabId, has: hasTabPayload, read: draggedTabId, clear: clearDragTab },
    tag: { now: currentDraggedTagId, has: hasTagPayload, read: draggedTagId, clear: clearDragTag },
  } as const
  const { now: draggedNow, has: hasPayload, read: readId, clear } = KINDS[kind]
  const mark = (id: string, e: DragEvent): void => {
    if (o.mark) o.mark(id, e)
    else el.dataset[attr] = '1'
  }
  const unmark = (): void => {
    if (o.unmark) o.unmark()
    else delete el.dataset[attr]
    hideHint()
  }

  const dragover = (e: DragEvent): void => {
    const id = draggedNow()
    /**
     * 悬停期只能看 `types`（保护模式读不到内容）⇒ 这里只能判「有没有对应载荷」。
     * 内容形状的校验必须留到 `drop`：`dragover` 里 `getData` 一律空串，
     * 想靠它提前验形状是不可能的（真试过）。
     */
    if (!id || !hasPayload(e.dataTransfer)) return
    if (o.accept && !o.accept(id, e)) {
      // 拒绝的不只是这一格：上一个被接受的悬停可能还亮着提示与高亮，
      // 不收掉的话，指针停在拒绝格上时屏幕还许着前一格的愿
      unmark()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
      const reason = o.rejectHint?.(id, e) ?? ''
      if (reason !== '') showHint(reason, e)
      const onReject = o.onRejectDrop
      rejectDrop = onReject ? () => onReject(id) : null
      return
    }
    rejectDrop = null
    // **最内层的落点赢**：一行落在槽里时，别让整槽的落点也把提示/高亮抢过去
    e.stopPropagation()
    e.preventDefault()
    o.onHover?.(id, e)
    const effect = typeof o.effect === 'function' ? o.effect(id, e) : (o.effect ?? 'move')
    if (e.dataTransfer) e.dataTransfer.dropEffect = effect
    mark(id, e)
    showHint(o.hint(id, e), e)
  }

  const dragleave = (e: DragEvent): void => {
    // 移到自己的子元素上不算离开
    const next = e.relatedTarget as Node | null
    if (next && el.contains(next)) return
    unmark()
    // 松手时浏览器也会派一次 relatedTarget=null 的 dragleave；那不是「离开落点」
    if (next) rejectDrop = null
  }

  const drop = (e: DragEvent): void => {
    /**
     * 载荷在 drop 期才可读，而且**只认载荷**：形状不对就当没这回事。
     * 不拿 `currentDraggedId()` 兜底 —— 那会让「拖一段普通文字进正文」借上一次的记忆
     * 把刚才那块搬走（这是最容易漏的一条：悬停期读不到载荷，兜底看起来像是在帮忙）。
     */
    const id = readId(e.dataTransfer)
    unmark()
    rejectDrop = null
    if (!id) return
    if (o.accept && !o.accept(id, e)) return
    e.stopPropagation()
    e.preventDefault()
    o.onDrop(id, o.targetId(e), e)
    clear()
  }

  const dragend = (): void => unmark()

  el.addEventListener('dragover', dragover)
  el.addEventListener('dragleave', dragleave)
  el.addEventListener('drop', drop)
  el.addEventListener('dragend', dragend)
  return () => {
    el.removeEventListener('dragover', dragover)
    el.removeEventListener('dragleave', dragleave)
    el.removeEventListener('drop', drop)
    el.removeEventListener('dragend', dragend)
    unmark()
  }
}

/**
 * 全局兜底：拖出窗口后松手，`dragend` 可能落在别处（甚至不来）。
 * 不清理的话，下一次悬停会读到上一次的块 id —— 那正是「拖了个不存在的块」。
 */
if (typeof document !== 'undefined') {
  document.addEventListener('dragend', () => {
    const rejected = rejectDrop
    rejectDrop = null
    rejected?.()
    clearDrag()
  })
  // 外部应用拖进来的东西松手后也会冒泡到这里：顺手把提示收掉
  document.addEventListener('drop', () => hideHint(), true)
  // 拖出窗口后焦点先走：别让 no-drag 状态留在入口条上（正常拖完 dragend 也会清）
  if (typeof window !== 'undefined') window.addEventListener('blur', () => clearDrag())
}

/** 拖拽时的目标区域判定：竖直三分（上 1/4 before、下 1/4 after、中间 inside） */
export function dropZone(el: { getBoundingClientRect(): { top: number; bottom: number; height: number } }, y: number): 'before' | 'after' | 'inside' {
  const r = el.getBoundingClientRect()
  const q = r.height / 4
  if (y < r.top + q) return 'before'
  if (y > r.bottom - q) return 'after'
  return 'inside'
}

/** 编辑器三区的提示文案（落点自己要说的那句话，集中在这里免得三种写法） */
export function zoneHint(zone: 'before' | 'after' | 'inside'): string {
  if (zone === 'before') return t('ui.dnd.moveBefore')
  if (zone === 'after') return t('ui.dnd.moveAfter')
  return t('ui.dnd.moveInto')
}

/** 回收站已删块拖进正文的提示：悬停就说清是「恢复并移动」，不是普通搬家 */
export function trashDropHint(place: DropPlace): string {
  if (place === 'between') return t('ui.dnd.restoreHere')
  if (place === 'levelUp') return t('ui.dnd.restoreLevelUp')
  if (place === 'levelDown') return t('ui.dnd.restoreLevelDown')
  if (place === 'end') return t('ui.dnd.restoreEnd')
  return t('ui.dnd.restoreInto')
}

/** 落点在用户语言里是哪一种（提示文案按它分派，不再只说「前/后」） */
export type DropPlace = 'between' | 'levelUp' | 'levelDown' | 'inside' | 'end'

/**
 * **把「行的上/下四分之一」翻译成真正的落点语义**。
 *
 * 视觉缝隙不等于一个落点：
 *   · 同层兄弟之间、父→首子之间：缝隙只有一个位置 ⇒ `between`（「移到此处」）；
 *     「上一行后面」与「下一行前面」在这里是同一格，前者在父行上还会落到整棵子树之后（假线）。
 *   · 上一行比下一行深（降层）：缝隙里有两个位置（留在深层 / 升到浅层）⇒ 两条提示按层说，
 *     不能合并——它们不是重复。
 *   · 行中间：`inside`（作为子块）。
 *   · 没有下一行：`end`（末尾）。
 *
 * 纯函数：只回答「落在哪一层 / 要不要把 targetId 换成下一行」，不碰 DOM、不查 id。
 */
export function resolveDropPlace(o: {
  zone: 'before' | 'after' | 'inside'
  depth: number
  prev: { depth: number } | null
  next: { depth: number } | null
  acceptsChildren: boolean
}): { zone: 'before' | 'after' | 'inside'; place: DropPlace; useNext: boolean } {
  const zone = o.zone === 'inside' && !o.acceptsChildren ? 'after' : o.zone
  if (zone === 'inside') return { zone, place: 'inside', useNext: false }
  if (zone === 'before') {
    // 上一行更深 ⇒ 这是降层的浅侧（「和下一行同层」）；否则缝隙只有一个位置
    return { zone, place: o.prev && o.prev.depth > o.depth ? 'levelDown' : 'between', useNext: false }
  }
  // after：同层或子行 ⇒ 缝隙就是「下一行前面」；更深（降层）才保留深层这一侧
  if (o.next && o.next.depth >= o.depth) return { zone: 'before', place: 'between', useNext: true }
  if (o.next) return { zone: 'after', place: 'levelUp', useNext: false }
  return { zone: 'after', place: 'end', useNext: false }
}

/** 落点提示（移动 / ⌥ 引用两种动作各一套，按 `DropPlace` 分派）。 */
export function dropHint(place: DropPlace, asRef = false): string {
  if (asRef) {
    if (place === 'between') return t('ui.dnd.refHere')
    if (place === 'levelUp') return t('ui.dnd.refLevelUp')
    if (place === 'levelDown') return t('ui.dnd.refLevelDown')
    if (place === 'end') return t('ui.dnd.refEnd')
    return t('ui.dnd.refInto')
  }
  if (place === 'between') return t('ui.dnd.moveHere')
  if (place === 'levelUp') return t('ui.dnd.levelUp')
  if (place === 'levelDown') return t('ui.dnd.levelDown')
  if (place === 'end') return t('ui.dnd.moveEnd')
  return t('ui.dnd.moveInto')
}
