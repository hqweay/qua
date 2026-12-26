/**
 * **露面**：一个块在另一个位置再出现一次（镜像），以及它带的那条看法。
 *
 * 指针只有一份：块正文里的那枚普通块引用。一个块的内容恰是一枚普通块引用
 * （且没有自己的身份、子树、其它源声明）时，它是一个**引用块**——块级露面。
 * 不在属性里再存一份目标指针，否则「这块指向谁」会有两份答案。
 *
 * ## 看法是位置上的一个选择
 *
 * 引用块的 `_look` 是 `'outline'`（强制大纲）或源块 `_views` 里一张命名视图的 id；
 * 缺席＝跟随源块的默认看法。源块拥有「可以怎么看」，位置只拥有「这一次选哪看」。
 *
 * ## 语言
 *
 * **embed / 露面**＝块级嵌入：正文恰是一枚普通块引用的块把目标块按某种看法显示。
 * 它不是持久化指针（目标在正文里），也不是行内引用原子。
 * 「源」＝ 沿引用块链追到的最终非引用块；「宿主」＝ 这一次露面的那一块。
 */
import {
  DEFAULT_BLOCK_TYPE,
  LOOK_PROP,
  blockTypeOf,
  hasIdentity,
  hasLiveChildren,
  isAutomationBlock,
  isQueryBlock,
  type Block,
} from '../model/model.ts'
import { ordinaryBlockRef } from '../relations/transparent-ref.ts'
import { canWriteText } from '../model/types.ts'

/** 一次露面的指针（派生，不落盘）：目标块 + 这一次的看法选择 */
export interface ViewRef {
  block: string
  view: string
}

/** 「跟随源块的默认看法」（刻意不落盘：缺席就是跟随） */
export const FOLLOW_VIEW = ''
/** 「强制大纲」（不是一张视图，是这次露面的一个选择） */
export const OUTLINE_VIEW = 'outline'

/**
 * 位置上的一格看法选择：非空字符串（`'outline'` 或源上的视图 id）。
 * 跟随源＝没有这一格；把空串写进来会让「没有选择」出现两种写法。
 */
export function isLookValue(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

/** 这一次露面的看法选择；缺席＝跟随源默认 */
export function lookOf(b: Block | undefined): string {
  const v = b?.props?.[LOOK_PROP]
  return typeof v === 'string' ? v : FOLLOW_VIEW
}

/**
 * **引用块**：正文恰有一枚普通块引用（空白不算字），且没有自己的身份／子树／
 * 其它源声明、正文可写。判据从内容现算，只有一份真相。
 *
 * 宿主自有子块时判据不成立：镜像身体要画目标的子树，不能把宿主自己的子树
 * 顶掉或藏起来（保护宿主原内容和子树）。
 */
export function embedRefOf(b: Block | undefined): ViewRef | null {
  if (!b) return null
  if (!Array.isArray(b.content)) return null
  if (blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) return null
  if (isQueryBlock(b) || isAutomationBlock(b)) return null
  if (hasIdentity(b) || !canWriteText(b)) return null
  if (b.props && ('_query' in b.props || '_views' in b.props || '_activeView' in b.props)) return null
  if (Array.isArray(b.children) && hasLiveChildren(b)) return null
  const ref = ordinaryBlockRef(b)
  // 显式锚文本属于这一处用户选择的显示文字，不能被源块标题替换。
  if (!ref || (typeof ref.anchor === 'string' && ref.anchor.trim() !== '')) return null
  return { block: ref.to!, view: lookOf(b) }
}

export function isEmbedBlock(b: Block | undefined): boolean {
  return embedRefOf(b) !== null
}

/** 引用块的直接目标 id（未沿链收拢） */
export function embedTargetId(b: Block | undefined): string | null {
  return embedRefOf(b)?.block ?? null
}

/**
 * **`_look` 只属于引用块**：写出口调用它——块离开引用块形状就摘掉这一格，
 * 不让陈旧的看法选择跟着普通块存活、日后变回引用块时复活。
 * `before` 是本次写入前的块：非引用块上遗留的旧 `_look` 在变回引用块时也按陈旧值清掉；
 * 同一次写入显式改过值（或新建块）则保留。
 */
export function settleEmbedLook(b: Block, before?: Block | null): boolean {
  const props = b.props
  if (!props || !(LOOK_PROP in props)) return false
  // 坏值留给值闸报错（不许在这里静默吞掉非法写入）；这里只清「合法的陈旧选择」。
  if (!isLookValue(props[LOOK_PROP])) return false
  const current = embedRefOf(b)
  if (current !== null) {
    if (!before) return false
    const wasRef = embedRefOf(before) !== null
    const changed = before.props?.[LOOK_PROP] !== props[LOOK_PROP]
    if (wasRef || changed) return false
  }
  const next = { ...props }
  delete next[LOOK_PROP]
  if (Object.keys(next).length === 0) delete b.props
  else b.props = next
  return true
}

/**
 * 这次露面指向谁、以及它现在是什么状态。
 *
 * `self` 与 `dangling` 必须与 `ok` 分开：前者是「指向自己」，后者是「源被删了」。
 * 两种都要画一句实话，而不是退化成空块——空块看起来像「这里本来就空」。
 */
export type EmbedResolution =
  | { status: 'ok'; target: Block; view: string }
  | { status: 'self' }
  | { status: 'dangling' }
  | { status: 'broken' }

/**
 * 一次露面沿引用块链追到底的完整结果。
 *
 * 露面的源不是「直接指向的那一块」，而是**沿引用块链追到的第一个非引用块**：
 * 镜像的镜像指向最原始的源，不是第二个实体。看法沿链继承——外层自己选了就用
 * 外层的，否则跟下一环的选择（一路跟到源默认）。环（自指/互指）与断链不造新状态：
 * 前者复用 `self`／`broken`，后者复用 `dangling`。
 */
export interface EmbedTrace {
  status: EmbedResolution['status']
  /** 链的终点：`ok` 是最终源；`dangling` 是缺的那一格；环停在出错的那一格 */
  targetId: string
  target: Block | null
  /** 沿链继承后的看法选择（`''`／`'outline'`／源上的视图 id） */
  view: string
  /** 沿链走过的块 id（不含宿主自己） */
  chain: readonly string[]
}

/**
 * 沿一条引用块链追到第一个非引用块（纯函数，唯一一份）。
 *
 * 链上的每一块都只是指针，不构成新的源；走到一个没有露面身份的块才停。
 * 环：回到宿主 ⇒ `self`；在链中间打转（不含宿主）⇒ `broken`。
 */
export function traceEmbedRef(
  ref: ViewRef,
  find: (id: string) => Block | undefined,
  selfId = '',
): EmbedTrace {
  const chain: string[] = []
  const seen = new Set<string>()
  let blockId = ref.block
  let view = ref.view
  for (;;) {
    if (selfId !== '' && blockId === selfId) {
      return { status: 'self', targetId: blockId, target: null, view, chain }
    }
    if (seen.has(blockId)) {
      return { status: 'broken', targetId: blockId, target: null, view, chain }
    }
    seen.add(blockId)
    chain.push(blockId)
    const target = find(blockId)
    if (!target) return { status: 'dangling', targetId: blockId, target: null, view, chain }
    const next = embedRefOf(target)
    if (!next) return { status: 'ok', targetId: target.id, target, view, chain }
    if (view === FOLLOW_VIEW) view = next.view
    blockId = next.block
  }
}

export function traceEmbed(
  host: Block,
  find: (id: string) => Block | undefined,
): EmbedTrace {
  const ref = embedRefOf(host)
  if (!ref) return { status: 'broken', targetId: host.id, target: null, view: FOLLOW_VIEW, chain: [] }
  return traceEmbedRef(ref, find, host.id)
}

export function resolveEmbed(
  host: Block,
  find: (id: string) => Block | undefined,
): EmbedResolution {
  const tr = traceEmbed(host, find)
  if (tr.status === 'ok' && tr.target) return { status: 'ok', target: tr.target, view: tr.view }
  return { status: tr.status === 'ok' ? 'broken' : tr.status }
}

/**
 * **写入口的规整**：把「指向谁 ＋ 选哪张」沿引用块链收成最终源上的那一根指针。
 *
 * `view` 为 `''`（跟随）时继承链上第一个显式选择；外层自己选了就保留自己的。
 * 链断（缺块）仍落到缺的那一格——那正是它的最终源；环则原样返回，交给渲染态说实话。
 */
export function canonicalEmbedRef(
  ref: ViewRef,
  find: (id: string) => Block | undefined,
): ViewRef {
  const tr = traceEmbedRef(ref, find)
  if (tr.status === 'ok' || tr.status === 'dangling') return { block: tr.targetId, view: tr.view }
  return ref
}

/** 只规整目标（保留这一次露面的看法选择不变） */
export function canonicalEmbedSourceId(
  blockId: string,
  find: (id: string) => Block | undefined,
): string {
  const tr = traceEmbedRef({ block: blockId, view: FOLLOW_VIEW }, find)
  return tr.status === 'ok' || tr.status === 'dangling' ? tr.targetId : blockId
}
