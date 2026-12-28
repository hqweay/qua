/**
 * **图上的遮挡，和「考其中一处时另外几处怎么办」**（落盘形状与读法）。
 *
 * 一个框就是一张卡，框的 id 就是卡 id；位置按图的宽高取比例，图缩放、换尺寸都不用改。
 * 原图一个字节不动。
 */
import { uuidv7Hex } from '../model/ids.ts'
import type { Block } from '../model/model.ts'

export const MASKS_PROP = '_masks'
export const QUIZ_PROP = '_quiz'

/** 左上角与宽高都是占整张图的比例（0..1） */
export interface Mask {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/** 另外几处：一起盖住，还是露出来 */
export type QuizRest = 'hide' | 'show'
export interface Quiz {
  rest?: QuizRest
  /** 答案是一串分点时，一条算一张卡 */
  each?: true
}

/** 再小就点不中、也看不出盖住了什么 */
export const MIN_MASK = 0.012

const unit = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1

function isMask(v: unknown): v is Mask {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.id === 'string' && o.id !== '' && unit(o.x) && unit(o.y) && unit(o.w) && unit(o.h) && o.x < 1 && o.y < 1 && o.w > 0 && o.h > 0 && o.x + o.w <= 1 && o.y + o.h <= 1
}

export function isMaskList(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0 && v.every(isMask) && new Set(v.map((m: Mask) => m.id)).size === v.length
}

export function isQuiz(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const { rest, each } = v as Record<string, unknown>
  if (rest === undefined && each === undefined) return false
  return (rest === undefined || rest === 'hide' || rest === 'show') && (each === undefined || each === true)
}

export function masksOf(b: Block): Mask[] {
  const raw = b.props?.[MASKS_PROP]
  return Array.isArray(raw) ? raw.filter(isMask) : []
}

/** 这一块自己定的；没定过就是 `undefined`，跟着设置走 */
export function quizRestOf(b: Block): QuizRest | undefined {
  return quizOf(b).rest
}

export function quizOf(b: Block): Quiz {
  const raw = b.props?.[QUIZ_PROP]
  return isQuiz(raw) ? (raw as Quiz) : {}
}

/** 改其中一格（`undefined` ＝ 去掉）；一格不剩返回 `null`，整条属性不留 */
export function patchQuiz(b: Block, change: { rest?: QuizRest | undefined; each?: true | undefined }): Quiz | null {
  const next: Quiz = {}
  const { rest, each } = { ...quizOf(b), ...change }
  if (rest !== undefined) next.rest = rest
  if (each !== undefined) next.each = each
  return Object.keys(next).length > 0 ? next : null
}

/** 复制出来的图是另一张图：框换新 id，进度从零起，不和原图那几张卡混在一起 */
export function cloneMasks(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map((m) => (isMask(m) ? { ...m, id: uuidv7Hex() } : m)) : raw
}

/** 两个角 → 一个框；拖太小 ⇒ `null`（那是点了一下，不是画框） */
export function maskFrom(x0: number, y0: number, x1: number, y1: number): Omit<Mask, 'id'> | null {
  const c = (v: number): number => Math.max(0, Math.min(1, v))
  const [l, r] = [c(Math.min(x0, x1)), c(Math.max(x0, x1))]
  const [t, b] = [c(Math.min(y0, y1)), c(Math.max(y0, y1))]
  return r - l < MIN_MASK || b - t < MIN_MASK ? null : { x: l, y: t, w: r - l, h: b - t }
}

/** 拖动：整个框留在图里 */
export function moveMask(m: Mask, dx: number, dy: number): Mask {
  // 极小尺寸下 `1 - size` 会舍入到 1，正宽高不能以 1 为起点。
  const maxX = Math.min(1 - m.w, 1 - Number.EPSILON / 2)
  const maxY = Math.min(1 - m.h, 1 - Number.EPSILON / 2)
  return { ...m, x: Math.max(0, Math.min(maxX, m.x + dx)), y: Math.max(0, Math.min(maxY, m.y + dy)) }
}

/** 拖右下角 */
export function sizeMask(m: Mask, dx: number, dy: number): Mask {
  const size = (origin: number, current: number, delta: number): number =>
    delta === 0 ? current : Math.min(1 - origin, Math.max(MIN_MASK, current + delta))
  return { ...m, w: size(m.x, m.w, dx), h: size(m.y, m.h, dy) }
}
