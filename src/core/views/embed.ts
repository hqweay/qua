/**
 * **露面**：一个块在另一个位置再出现一次（镜像），以及它带的那条看法。
 *
 * 为什么不是复制、也不是新实体：用户要的是「同一批块，在别处再看一次」。
 * 复制子树之后源一改就说谎；造一个「镜像实体」则多出一种身份。所以这里只有**指针**：
 * 块上一个系统属性，指向被露面的那一块；数据永远读活的。
 *
 * ## 一条判据：看法住在**源块**上，露面只存一个选择
 *
 * `_embed = { block, view }`：`view` 是 `''`（跟随源块的默认看法）／`'outline'`（强制大纲）／
 * 源块 `_views` 里的一张命名视图的 id。**露面块自己没有 `_views`／`_activeView`**。
 *
 * 为什么改了（曾经露面块自己存一份配置）：同一批块在正文、面板、中心各露一次，
 * 就得到三份各自演化的列与排序——「这里改了列宽，那里没跟着变」既不是共享也不是独立，
 * 只是三份互相看不见的副本。要共享就都指向源块；要独立就在源块上**建一张命名视图**，
 * 让这一次露面指向它。两种需求都有出口，且都只有一份配置。
 *
 * ## 语言
 *
 * 「源」＝ 沿露面指针追到的最终源块（镜像的镜像是源的镜像）；「宿主」＝ 这一次露面的那一块（它有自己的位置）。
 */
import {
  DEFAULT_BLOCK_TYPE,
  blockTypeOf,
  hasIdentity,
  hasLiveChildren,
  isAutomationBlock,
  isQueryBlock,
  type Block,
} from '../model/model.ts'
import { ordinaryBlockRef } from '../relations/transparent-ref.ts'
import { canWriteText } from '../model/types.ts'

/** 指针所在的系统属性：`{ block: <源块 id>, view: <'' | 'outline' | 视图 id> }` */
export const EMBED_PROP = '_embed'

/**
 * 一次露面的指针。
 *
 * `view` 的三个取值各有各的意思，不能合并：
 *   · `''` —— 跟随源块自己的默认看法（源块换默认，这里跟着换）；
 *   · `'outline'` —— 强制大纲（**不落盘在源块上**：它是这次露面的选择）；
 *   · 其它 —— 源块 `_views` 里那张命名视图的 id。
 */
export interface ViewRef {
  block: string
  view: string
}

/** 「跟随源块的默认看法」 */
export const FOLLOW_VIEW = ''
/** 「强制大纲」（不是一张视图，是这次露面的一个选择） */
export const OUTLINE_VIEW = 'outline'

/**
 * 读出指针；形状不对 ⇒ `null`（**不猜、不修**：坏形状交给渲染层说「这次露面坏了」，
 * 而不是静默变成一块普通空块——那会让用户以为数据还在，只是没显示）。
 */
export function readEmbed(b: Block | undefined): ViewRef | null {
  return canonicalViewRef(b?.props?.[EMBED_PROP])
}

/**
 * 逐字段重建指针（与 `canonicalSpec`／`canonicalViews` 同一条纪律）。
 *
 * `view` 缺席按 `''`（跟随）：它是「没选」而不是「坏了」——
 * 老老实实退回最原始的那一种看法，而不是把用户塞进某一张视图。
 */
export function canonicalViewRef(raw: unknown): ViewRef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const x = raw as Partial<ViewRef>
  if (typeof x.block !== 'string' || x.block.trim() === '') return null
  return { block: x.block, view: typeof x.view === 'string' ? x.view : FOLLOW_VIEW }
}

export function isEmbedBlock(b: Block | undefined): boolean {
  return readEmbed(b) !== null
}

export function embedTargetId(b: Block | undefined): string | null {
  return readEmbed(b)?.block ?? null
}

/**
 * 这次露面指向谁、以及它现在是什么状态。
 *
 * `self` 与 `dangling` 必须与 `ok` 分开：前者是「指向自己」（写入口发的是新块 id，
 * 正常路径造不出来 ⇒ 只可能是坏数据），后者是「源被删了」。两种都要画一句实话，
 * 而不是退化成空块——空块看起来像「这里本来就空」。
 */
export type EmbedResolution =
  | { status: 'ok'; target: Block; view: string }
  | { status: 'self' }
  | { status: 'dangling' }
  | { status: 'broken' }

/**
 * 一次露面沿指针链追到底的完整结果。
 *
 * 露面的源不是「直接指向的那一块」，而是**沿露面指针追到的第一个非露面块**：
 * 镜像只是同一块在别处再出现一次，所以镜像的镜像指向最原始的源，不是第二个实体。
 * 看法沿链继承——外层自己选了就用外层的，否则跟下一环的选择（一路跟到源默认）。
 * 环（自指/互指）与断链不造新状态：前者复用 `self`／`broken`，后者复用 `dangling`。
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
 * 沿一条露面的指针链追到第一个非露面块（纯函数，唯一一份）。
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
    const next = presentationEmbedRef(target)
    if (!next) return { status: 'ok', targetId: target.id, target, view, chain }
    if (view === FOLLOW_VIEW) view = next.view
    blockId = next.block
  }
}

export function traceEmbed(
  host: Block,
  find: (id: string) => Block | undefined,
): EmbedTrace {
  const ref = presentationEmbedRef(host)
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
 * **写入口的规整**：把「指向谁 ＋ 选哪张」沿露面链收成最终源上的那一根指针。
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

/**
 * **自动镜像**：正文是一枚普通块引用（不是行内标签/实例提及，不带日期，
 * 不带显式非空锚文本、无其他可见文字/原子、无附文、宿主没有自己的活子块，且宿主不是身份块）
 * ⇒ 这一块自动以目标为镜像呈现。
 *
 * 为什么不在块上落一个 `_mirror` 指针：那会让「这块指向谁」出现两份答案
 * （内容里那枚引用 ＋ 指针），内容一改就可能不一致；判据从内容现算只有一份真相。
 * 宿主自有子块时判据不成立：镜像身体要画目标的子树，不能把宿主自己的子树
 * 顶掉或藏起来（保护宿主原内容和子树）。
 */
export function autoMirrorRef(b: Block | undefined): ViewRef | null {
  if (!b) return null
  // 显式露面块/坏 `_embed` 由原路径管，不叠第二套派生
  if (b.props && EMBED_PROP in b.props) return null
  if (b.props && ('_query' in b.props || '_views' in b.props || '_activeView' in b.props)) return null
  if (!Array.isArray(b.content)) return null
  if (blockTypeOf(b) !== DEFAULT_BLOCK_TYPE) return null
  if (isQueryBlock(b) || isAutomationBlock(b)) return null
  if (hasIdentity(b) || !canWriteText(b)) return null
  if (Array.isArray(b.children) && hasLiveChildren(b)) return null
  const ref = ordinaryBlockRef(b)
  // 显式锚文本是用户这一处选定的显示文字，不能被镜像源标题替换。
  if (!ref || (typeof ref.anchor === 'string' && ref.anchor.trim() !== '')) return null
  return { block: ref.to!, view: FOLLOW_VIEW }
}

export function isAutoMirrorBlock(b: Block | undefined): boolean {
  return autoMirrorRef(b) !== null
}

/** 显式指针优先；没有显式指针时由内容派生的自动镜像接上 */
export function presentationEmbedRef(b: Block | undefined): ViewRef | null {
  return readEmbed(b) ?? autoMirrorRef(b)
}
