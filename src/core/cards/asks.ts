/**
 * **换个问法**：同一块笔记再出一道题，答案就是这一块。
 *
 * 题记在材料自己身上，不另建一块：笔记搬走、删掉、恢复、同步，题都跟着，
 * 不会剩下一道找不到答案的题。
 */
import { uuidv7Hex } from '../model/ids.ts'
import type { Block } from '../model/model.ts'

export const ASKS_PROP = '_asks'

export interface Ask {
  /** 就是卡 id */
  id: string
  q: string
}

function isAsk(v: unknown): v is Ask {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.id === 'string' && o.id !== '' && typeof o.q === 'string' && o.q.trim() !== ''
}

export function isAskList(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0 && v.every(isAsk) && new Set(v.map((a: Ask) => a.id)).size === v.length
}

export function asksOf(b: Block): Ask[] {
  const raw = b.props?.[ASKS_PROP]
  return Array.isArray(raw) ? raw.filter(isAsk) : []
}

/** 副本是另一份材料：题跟着抄一份，进度从零起 */
export function cloneAsks(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map((a) => (isAsk(a) ? { ...a, id: uuidv7Hex() } : a)) : raw
}

/** 写下／改一道题；改成空的就是不要了 */
export function putAsk(list: readonly Ask[], id: string | null, q: string): Ask[] {
  const text = q.replace(/\s+/g, ' ').trim()
  if (id === null) return text === '' ? [...list] : [...list, { id: uuidv7Hex(), q: text }]
  return text === '' ? list.filter((a) => a.id !== id) : list.map((a) => (a.id === id ? { ...a, q: text } : a))
}
