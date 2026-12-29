/**
 * **一轮复习走到哪了**（纯状态机，零 DOM、零写库）。
 *
 * 状态 × 事件：
 *
 * |            | reveal        | step          | grade        | skip     | undo         |
 * |---|---|---|---|---|---|
 * | `question` | → answer      | 忽略          | **忽略**     | → 下一张 | → 上一步     |
 * | `answer`   | 忽略          | 多露一条      | → 下一张     | → 下一张 | → 上一步     |
 * | `done`     | 忽略          | 忽略          | 忽略         | 忽略     | → 上一步     |
 *
 * 「没看答案就评分」不靠界面藏按钮来防，状态里根本没有这条路。
 */
import type { CardMode } from './queue.ts'

export type Face =
  | { t: 'question'; card: string }
  /** `shown`：逐条显示时露出了几条；`null` ＝ 全部露出 */
  | { t: 'answer'; card: string; shown: number | null }
  | { t: 'done' }

/** 撤销要退回的那一次评分；翻到下一张没有写库，就没有这一格 */
export interface GradedStep {
  card: string
  review: string
}

export interface Session {
  mode: CardMode
  queue: readonly string[]
  /** 学习中的卡：过几分钟再出一次 */
  waiting: readonly { card: string; due: number }[]
  face: Face
  /** 已经过掉几张 */
  passed: number
  back?: { session: Session; graded?: GradedStep }
}

function advance(s: Session, now: number): Session {
  const ready = s.waiting.filter((w) => w.due <= now).sort((a, b) => a.due - b.due)[0]
  if (ready) return { ...s, face: { t: 'question', card: ready.card }, waiting: s.waiting.filter((w) => w !== ready) }
  if (s.queue.length > 0) return { ...s, face: { t: 'question', card: s.queue[0]! }, queue: s.queue.slice(1) }
  return { ...s, face: { t: 'done' } }
}

export function startSession(mode: CardMode, cards: readonly string[], now: number): Session {
  return advance({ mode, queue: cards, waiting: [], face: { t: 'done' }, passed: 0 }, now)
}

export function currentCard(s: Session): string | null {
  return s.face.t === 'done' ? null : s.face.card
}

/** 卡消失或暂停不算复习，也不能挤掉上一次评分的撤销。 */
export function reconcileSession(s: Session, available: (id: string) => boolean, now: number): Session {
  const queue = s.queue.filter(available)
  const waiting = s.waiting.filter((w) => available(w.card))
  const next = queue.length === s.queue.length && waiting.length === s.waiting.length ? s : { ...s, queue, waiting }
  const current = currentCard(s)
  return current !== null && !available(current) ? advance(next, now) : next
}

/** 还剩几张（含眼前这张与等着再出的） */
export function remaining(s: Session): number {
  return s.queue.length + s.waiting.length + (s.face.t === 'done' ? 0 : 1)
}

export function reveal(s: Session, stepped: boolean): Session {
  return s.face.t === 'question' ? { ...s, face: { t: 'answer', card: s.face.card, shown: stepped ? 1 : null } } : s
}

/** 逐条显示：再露一条；`total` 条都露完就转成全部露出 */
export function showMore(s: Session, total: number): Session {
  if (s.face.t !== 'answer' || s.face.shown === null) return s
  const shown = s.face.shown + 1
  return { ...s, face: { ...s.face, shown: shown >= total ? null : shown } }
}

/** 评完分走到下一张；`again` ＝ 这张卡过几分钟再出一次的时刻 */
export function graded(s: Session, step: GradedStep, again: number | null, now: number): Session {
  if (s.face.t !== 'answer' || s.face.card !== step.card) return s
  return advance(
    {
      ...s,
      waiting: again === null ? s.waiting : [...s.waiting, { card: step.card, due: again }],
      passed: s.passed + 1,
      back: { session: s, graded: step },
    },
    now,
  )
}

/** 不评分，直接看下一张（顺序复习里没到期的卡、停用、卡片已被删掉） */
export function skip(s: Session, now: number): Session {
  if (s.face.t === 'done') return s
  return advance({ ...s, passed: s.passed + 1, back: { session: s } }, now)
}

/** 退回上一步；要撤掉的那次评分交给调用方去写库 */
export function stepBack(s: Session): { session: Session; graded?: GradedStep } | null {
  return s.back ?? null
}
