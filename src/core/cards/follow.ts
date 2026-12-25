/**
 * **复习记录跟着卡走**：事务出口的一条规则，不是某个命令的收尾。
 *
 * 拆行、并行、跨块删除都会把一枚箭头或挖空搬到另一块；记录还留在原来那块上的话，
 * 原块一清空，这张卡的进度就没了，而且不报错。挂在出口上，将来新增的搬运方式
 * 不用记得处理它。
 */
import { isDeleted, type Block } from '../model/model.ts'
import { cardKeyOf, cardKeysOf } from './card.ts'
import { cardFlagsOf, putCardFlags, putReviews, reviewsOf } from './record.ts'

export function followCards(touched: readonly { block: Block }[]): void {
  const holders = touched.map((t) => t.block).filter((b) => reviewsOf(b).length > 0 || cardFlagsOf(b).length > 0)
  if (holders.length === 0) return
  const homes = new Map<string, Block>()
  for (const { block } of touched) {
    if (!isDeleted(block)) for (const key of cardKeysOf(block.content)) homes.set(key, block)
  }
  for (const from of holders) {
    const own = new Set(isDeleted(from) ? [] : cardKeysOf(from.content))
    const homeOf = (cardId: string): Block | undefined => {
      const key = cardKeyOf(cardId)
      return own.has(key) ? undefined : homes.get(key)
    }
    const reviews = reviewsOf(from)
    const flags = cardFlagsOf(from)
    const moving = new Set<Block>()
    for (const r of reviews) moving.add(homeOf(r.card)!)
    for (const f of flags) moving.add(homeOf(f.id)!)
    for (const to of moving) {
      if (!to) continue
      const goneReviews = reviews.filter((r) => homeOf(r.card) === to)
      const goneFlags = flags.filter((f) => homeOf(f.id) === to)
      if (goneReviews.length > 0) putReviews(to, [...reviewsOf(to), ...goneReviews])
      if (goneFlags.length > 0) putCardFlags(to, [...cardFlagsOf(to), ...goneFlags])
    }
    putReviews(from, reviews.filter((r) => !homeOf(r.card)))
    putCardFlags(from, flags.filter((f) => !homeOf(f.id)))
  }
}
