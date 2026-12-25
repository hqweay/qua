/**
 * **复习记录与卡片标记的落盘形状**（住在卡所在的块上，跟块一起同步）。
 *
 * `_reviews` 只增不改：每次评分加一条，撤销就是去掉那一条。两台设备离线各评一次，
 * 同步按元素拆格取并集，谁的都不会丢——存「最新进度」一格的话，后到的会盖掉先到的。
 */
import type { Block } from '../model/model.ts'

export const REVIEWS_PROP = '_reviews'
export const CARD_FLAGS_PROP = '_cards'

/** 0 ＝ 从头学（清空进度但保留历史）；1 忘了 2 吃力 3 记得 4 很熟 */
export type Grade = 0 | 1 | 2 | 3 | 4
export type RecallGrade = Exclude<Grade, 0>

/** 复习之后的记忆状态（下一次排期的输入） */
export interface MemoryState {
  /** 到期时刻（毫秒） */
  due: number
  stability: number
  difficulty: number
  phase: 'learning' | 'review' | 'relearning'
  /** 学习阶段走到第几步 */
  step: number
  /** 这次排了多少天；不足一天为 0 */
  days: number
  reps: number
  /** 学会之后又忘记的次数 */
  lapses: number
}

export interface Review {
  id: string
  /** 哪张卡（见 `cards/card.ts` 的 id 规则） */
  card: string
  at: number
  grade: Grade
  /** 评分时看到的上一条记录；与实际的上一条对不上 ＝ 两台设备同时评过，要按时间重算 */
  prev?: string
  /** `grade: 0` 没有这一格：从头学之后就是一张新卡 */
  after?: MemoryState
}

/** 一张卡上用户手动设的开关；全都没有就不留这一条 */
export interface CardFlags {
  /** 卡 id */
  id: string
  marked?: true
  /** 停用：不再出现在复习里，进度保留 */
  paused?: true
  /** 答案逐条显示 */
  stepped?: true
  /** 待改：复习时发现这张卡有问题，先记着，过完这一轮再改。值是哪里不对，可以是空串 */
  fix?: string
}

/** 只有开和关的那几格 */
export type CardSwitch = Exclude<keyof CardFlags, 'id' | 'fix'>

const isId = (v: unknown): v is string => typeof v === 'string' && v !== ''
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function isMemoryState(v: unknown): v is MemoryState {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    (o.phase === 'learning' || o.phase === 'review' || o.phase === 'relearning') &&
    [o.due, o.stability, o.difficulty, o.step, o.days, o.reps, o.lapses].every(isNum)
  )
}

function isReview(v: unknown): v is Review {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  if (!isId(o.id) || !isId(o.card) || !isNum(o.at) || (o.prev !== undefined && !isId(o.prev))) return false
  if (o.grade === 0) return o.after === undefined
  return (o.grade === 1 || o.grade === 2 || o.grade === 3 || o.grade === 4) && isMemoryState(o.after)
}

function isCardFlags(v: unknown): v is CardFlags {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return isId(o.id) && [o.marked, o.paused, o.stepped].every((x) => x === undefined || x === true) && (o.fix === undefined || typeof o.fix === 'string')
}

const isListOf = (one: (v: unknown) => v is { id: string }) => (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every(one) && new Set(v.map((x) => (x as { id: string }).id)).size === v.length

export const isReviewList = isListOf(isReview)
export const isCardFlagList = isListOf(isCardFlags)

/** 读侧逐条宽容：坏一条只丢一条 */
export function reviewsOf(b: Block): Review[] {
  const raw = b.props?.[REVIEWS_PROP]
  return Array.isArray(raw) ? raw.filter(isReview) : []
}

export function cardFlagsOf(b: Block): CardFlags[] {
  const raw = b.props?.[CARD_FLAGS_PROP]
  return Array.isArray(raw) ? raw.filter(isCardFlags) : []
}

function putList(b: Block, name: string, list: readonly unknown[]): void {
  const props = { ...(b.props ?? {}) }
  if (list.length === 0) delete props[name]
  else props[name] = list
  if (Object.keys(props).length === 0) delete b.props
  else b.props = props
}

/**
 * 写回两格。**刻意不动 `modified`**：复习不是编辑，否则刷一遍卡会把所有笔记顶到
 * 「最近修改」最前面。这也是不走 `tx.setProp` 的原因。
 */
export function putReviews(b: Block, list: readonly Review[]): void {
  putList(b, REVIEWS_PROP, list)
}

export function putCardFlags(b: Block, list: readonly CardFlags[]): void {
  putList(b, CARD_FLAGS_PROP, list)
}
