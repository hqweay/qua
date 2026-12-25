/**
 * **复习数据的唯一写入口**（`arch-check` 拦别处写 `_reviews`／`_cards`）。
 *
 * 调用方一律用「不进笔记撤销」的事务跑这几个函数：在笔记里按 Ctrl+Z 不该退掉昨晚的复习。
 */
import type { Tx } from '../kb/types.ts'
import type { Block } from '../model/model.ts'
import { uuidv7Hex } from '../model/ids.ts'
import { cardFlagsOf, putCardFlags, putReviews, reviewsOf, type CardFlags, type CardSwitch, type Grade, type Review } from './record.ts'
import { gradeMemory, progressOf } from './schedule.ts'

/** 记一次评分，返回那条记录。`grade: 0` ＝ 从头学 */
export function addReview(tx: Tx, block: Block, card: string, grade: Grade, now: number, retention: number): Review {
  const { last, memory } = progressOf(reviewsOf(block).filter((r) => r.card === card), retention)
  // 另一台设备的钟快一点时，新记录也必须排在旧记录后面
  const at = Math.max(now, (last?.at ?? 0) + 1)
  const review: Review = {
    id: uuidv7Hex(),
    card,
    at,
    grade,
    ...(last ? { prev: last.id } : {}),
    ...(grade === 0 ? {} : { after: gradeMemory(memory, last?.at, grade, at, retention) }),
  }
  tx.patch(block.id, (b) => putReviews(b, [...reviewsOf(b), review]))
  return review
}

/** 撤销一次评分：去掉那一条，进度自然回到上一条 */
export function dropReview(tx: Tx, blockId: string, reviewId: string): void {
  tx.patch(blockId, (b) => putReviews(b, reviewsOf(b).filter((r) => r.id !== reviewId)))
}

export function setCardFlag(tx: Tx, blockId: string, card: string, flag: CardSwitch, on: boolean): void {
  patchFlags(tx, blockId, card, (f) => {
    if (on) f[flag] = true
    else delete f[flag]
  })
}

/** 标成待改（可带一句哪里不对）；`null` ＝ 改好了 */
export function setCardFix(tx: Tx, blockId: string, card: string, why: string | null): void {
  patchFlags(tx, blockId, card, (f) => {
    if (why === null) delete f.fix
    else f.fix = why
  })
}

/** 一格都不剩就整条去掉：没动过的卡不留痕迹 */
function patchFlags(tx: Tx, blockId: string, card: string, change: (f: CardFlags) => void): void {
  tx.patch(blockId, (b) => {
    const list = cardFlagsOf(b)
    const next: CardFlags = { id: card, ...list.find((f) => f.id === card) }
    change(next)
    const rest = list.filter((f) => f.id !== card)
    putCardFlags(b, Object.keys(next).length > 1 ? [...rest, next] : rest)
  })
}
