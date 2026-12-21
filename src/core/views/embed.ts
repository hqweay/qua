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
 * 「源」＝ 指针指向的那一块；「宿主」＝ 这一次露面的那一块（它有自己的位置）。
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

export function resolveEmbed(
  host: Block,
  find: (id: string) => Block | undefined,
): EmbedResolution {
  const ref = presentationEmbedRef(host)
  if (!ref) return { status: 'broken' }
  if (ref.block === host.id) return { status: 'self' }
  const target = find(ref.block)
  if (!target) return { status: 'dangling' }
  return { status: 'ok', target, view: ref.view }
}

/**
 * **自动镜像**：正文是一枚普通块引用（不是行内标签/实例提及，不带日期，
 * 无其他可见文字/原子、无附文、宿主没有自己的活子块，且宿主不是身份块）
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
  if (!ref) return null
  return { block: ref.to!, view: FOLLOW_VIEW }
}

export function isAutoMirrorBlock(b: Block | undefined): boolean {
  return autoMirrorRef(b) !== null
}

/** 显式指针优先；没有显式指针时由内容派生的自动镜像接上 */
export function presentationEmbedRef(b: Block | undefined): ViewRef | null {
  return readEmbed(b) ?? autoMirrorRef(b)
}
