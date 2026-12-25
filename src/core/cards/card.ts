/**
 * **一行里有哪些卡、每张卡的题目和答案是什么**（纯函数，全仓唯一判据）。
 *
 * 卡不是实体：箭头 run 与挖空 id 就是卡，这里只负责把它们读出来。写卡、复习、管理、
 * 角标都问这一份，「编辑器里看着是卡、复习里却没有」就写不出来。
 */
import { isDeleted, liveChildren, styleOf, type Block } from '../model/model.ts'
import { clozeOf, isBlankContent, type CardRun, type Content, type Run } from '../model/runs.ts'
import { refRunKind } from '../model/ref-flavor.ts'
import { asksOf } from './asks.ts'
import { masksOf, quizOf } from './masks.ts'

export type CardKind = 'forward' | 'back' | 'cloze' | 'mask' | 'item' | 'ask'

/** 答案：同一行的字（可空）＋ 下面的整块。至少有一样，否则不成卡 */
export interface CardAnswer {
  inline: Run[]
  blocks: Block[]
}

export interface Card {
  /** 复习记录的钥匙；同一枚箭头的反向卡另带后缀，两张各记各的 */
  id: string
  kind: CardKind
  block: Block
  answer: CardAnswer
  /** `ask`：换的那个问法 */
  ask?: string
  /** `item`：同一串里的全部分点（含自己） */
  items?: readonly Block[]
}

const BACK_SUFFIX = ':b'
/** 分点卡的 id ＝ 箭头 id ＋ 分点那一块的 id */
const ITEM_MARK = '/'

/** 卡 id → 正文里那枚箭头／挖空的 id（跟着字走的那一半） */
export function cardKeyOf(cardId: string): string {
  const at = cardId.indexOf(ITEM_MARK)
  if (at >= 0) return cardId.slice(0, at)
  return cardId.endsWith(BACK_SUFFIX) ? cardId.slice(0, -BACK_SUFFIX.length) : cardId
}

/** 答案是几条分点时的那几条；写在同一行、或只有一条 ⇒ 空 */
export function listItemsOf(block: Block, siblings: readonly Block[]): Block[] {
  if (!answersBelow(block)) return []
  const items = answerBlocksOf(block, siblings).filter((b) => !isBlankContent(b.content) || liveChildren(b).length > 0)
  return items.length > 1 ? items : []
}

export function cardArrowOf(content: Content): CardRun | undefined {
  for (const r of content) if (r.t === 'card') return r
  return undefined
}

/** 这一行里所有的卡钥匙（箭头 id ＋ 挖空 id） */
export function cardKeysOf(content: Content): string[] {
  const out = new Set<string>()
  for (const r of content) {
    const key = r.t === 'card' ? r.id : clozeOf(r)
    if (key !== undefined) out.add(key)
  }
  return [...out]
}

/** 箭头两侧的字 */
export function cardSidesOf(content: Content): { left: Run[]; right: Run[] } | null {
  const at = content.findIndex((r) => r.t === 'card')
  return at < 0 ? null : { left: content.slice(0, at), right: content.slice(at + 1) }
}

/** 只有空白或行内标签：标签是给卡片分类的，不是答案 */
function isBare(runs: readonly Run[]): boolean {
  return isBlankContent(runs.filter((r) => !(r.t === 'ref' && refRunKind(r) === 'tag')))
}

/**
 * 答案里的整块：普通行取下级；标题再加上它后面的同级行，直到下一个标题。
 *
 * 文档模式里标题下的正文与标题是**平级**的，只认下级会得到一张空白答案的卡。
 */
export function answerBlocksOf(block: Block, siblings: readonly Block[]): Block[] {
  const out = liveChildren(block)
  if (styleOf(block) !== 'h') return out
  const at = siblings.findIndex((b) => b.id === block.id)
  if (at < 0) return out
  const after: Block[] = []
  for (const b of siblings.slice(at + 1)) {
    if (isDeleted(b)) continue
    if (styleOf(b) === 'h') break
    after.push(b)
  }
  return [...out, ...after]
}

/** 答案整个写在这一行下面：同一行的箭头要朝下指 */
export function answersBelow(block: Block): boolean {
  if (cardArrowOf(block.content)?.dir !== 'forward') return false
  const sides = cardSidesOf(block.content)
  return sides !== null && isBare(sides.right) && (styleOf(block) === 'h' || liveChildren(block).length > 0)
}

/**
 * 写卡时顺手加哪个标签：双向卡一种，挂在双向卡下面的单向卡一种，其余不加。
 *
 * 只看箭头方向和它挂在谁下面，不给卡片另立一个「类型」：标签是用户自己的分类。
 */
export function autoTagOf(block: Block, parent: Block | null, names: { both: string; under: string }): string {
  const dir = cardArrowOf(block.content)?.dir
  if (dir === undefined) return ''
  if (dir === 'both') return names.both
  return parent && cardArrowOf(parent.content)?.dir === 'both' ? names.under : ''
}

/** 这一行给别的卡当上下文时露出的字：它自己也是卡的话，只露题目，不替它报答案 */
export function contextRunsOf(block: Block): Content {
  const sides = cardSidesOf(block.content)
  return sides && !isBare(sides.left) ? sides.left : block.content
}

/** 这一行的卡（按出现次序）。`siblings` 是它那一层的全部兄弟（含自己） */
export function cardsOf(block: Block, siblings: readonly Block[]): Card[] {
  const out: Card[] = []
  const arrow = cardArrowOf(block.content)
  const sides = arrow ? cardSidesOf(block.content) : null
  if (arrow && sides && !isBare(sides.left)) {
    const inline = isBare(sides.right) ? [] : sides.right
    const answer = { inline, blocks: answerBlocksOf(block, siblings) }
    if (inline.length > 0 || answer.blocks.some((b) => !isBlankContent(b.content) || liveChildren(b).length > 0)) {
      const items = quizOf(block).each ? listItemsOf(block, siblings) : []
      for (const b of items) out.push({ id: arrow.id + ITEM_MARK + b.id, kind: 'item', block, answer: { inline: [], blocks: [b] }, items })
      if (arrow.dir !== 'back' && items.length === 0) out.push({ id: arrow.id, kind: 'forward', block, answer })
      if (arrow.dir !== 'forward') out.push({ id: arrow.id + BACK_SUFFIX, kind: 'back', block, answer })
    }
  }
  const seen = new Set<string>()
  for (const r of block.content) {
    const id = clozeOf(r)
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    out.push({ id, kind: 'cloze', block, answer: { inline: block.content.filter((x) => clozeOf(x) === id), blocks: [] } })
  }
  for (const a of asksOf(block)) out.push({ id: a.id, kind: 'ask', block, answer: { inline: [...block.content], blocks: [] }, ask: a.q })
  for (const m of masksOf(block)) out.push({ id: m.id, kind: 'mask', block, answer: { inline: [], blocks: [] } })
  return out
}
