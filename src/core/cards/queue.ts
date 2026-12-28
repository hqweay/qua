/**
 * **这次复习哪些卡、按什么顺序**（纯函数）。
 *
 * 范围可以叠加：文件夹、标签、几天日记勾在一起，同一张卡只出现一次。
 */
import { dateOfMs, dayStartMs, shiftISO } from '../identity/journal.ts'
import type { DocNode } from './groups.ts'
import type { CardRow } from './rows.ts'
import { dueFrom } from './schedule.ts'

export type CardScope =
  | { k: 'all' }
  /** 一篇文档，含它下级的文档 */
  | { k: 'doc'; id: string }
  | { k: 'tag'; id: string }
  /** 写在这几天日记里的卡（含两端） */
  | { k: 'days'; from: string; to: string }
  | { k: 'cards'; ids: string[] }

/** `due`：到期先来，再补新卡；`order`：不管到没到期，从头看到尾 */
export type CardMode = 'due' | 'order'

export interface ScopeEnv {
  /** 这篇文档与它的全部下级文档，按目录里的先后 */
  docsUnder: (id: string) => readonly string[]
}

export function rowsIn(rows: readonly CardRow[], scopes: readonly CardScope[], env: ScopeEnv): CardRow[] {
  const tests = scopes.map((s): ((r: CardRow) => boolean) => {
    if (s.k === 'all') return () => true
    if (s.k === 'tag') return (r) => r.tags.includes(s.id) || r.inlineTags.includes(s.id)
    if (s.k === 'days') return (r) => r.day !== undefined && r.day >= s.from && r.day <= s.to
    const ids = new Set(s.k === 'doc' ? env.docsUnder(s.id) : s.ids)
    return s.k === 'doc' ? (r) => ids.has(r.home) || ids.has(r.block) : (r) => ids.has(r.id)
  })
  return rows.filter((r) => tests.some((hit) => hit(r)))
}

/** 今天还能学几张新卡（跨范围共用一个额度） */
export function newLeft(rows: readonly CardRow[], perDay: number, now: number): number {
  const today = dayStartMs(dateOfMs(now))
  const tomorrow = dayStartMs(shiftISO(dateOfMs(now), 1))
  return Math.max(0, perDay - rows.filter((r) => r.first !== undefined && r.first >= today && r.first < tomorrow).length)
}

export interface CardCounts {
  due: number
  fresh: number
}

/** 角标的数字：`fresh` 已经按今天剩余的新卡额度截过 */
export function countsOf(rows: readonly CardRow[], left: number, now: number): CardCounts {
  let due = 0
  let fresh = 0
  for (const r of rows) {
    if (r.paused) continue
    if (!r.memory) fresh++
    else if (dueFrom(r.memory) <= now) due++
  }
  return { due, fresh: Math.min(fresh, left) }
}

/**
 * 每一处（页面、文档连同下级、某一天）各该复习几张：清单只走一遍。
 *
 * 逐处去筛全部卡片的话，几百篇文档 × 上万张卡，评一次分就要卡一下。
 */
export function dueByHome(rows: readonly CardRow[], docs: readonly DocNode[], left: number, now: number): Map<string, number> {
  const own = new Map<string, { due: number; fresh: number }>()
  for (const r of rows) {
    if (r.paused || (r.memory && dueFrom(r.memory) > now)) continue
    let c = own.get(r.home)
    if (!c) own.set(r.home, (c = { due: 0, fresh: 0 }))
    if (r.memory) c.due++
    else c.fresh++
  }
  const out = new Map<string, number>()
  const total = (c: { due: number; fresh: number }): number => c.due + Math.min(c.fresh, left)
  for (const [id, c] of own) out.set(id, total(c))
  const under = (n: DocNode): Set<string> => {
    const ids = new Set([n.id])
    for (const k of n.kids) for (const id of under(k)) ids.add(id)
    const sum = { due: 0, fresh: 0 }
    for (const id of ids) {
      const c = own.get(id)
      if (c) {
        sum.due += c.due
        sum.fresh += c.fresh
      }
    }
    if (total(sum) > 0) out.set(n.id, total(sum))
    return ids
  }
  for (const n of docs) under(n)
  return out
}

/** 实际卡数（含暂停、未来到期），镜像文档在同一祖先内只算一次。 */
export function totalByHome(rows: readonly CardRow[], docs: readonly DocNode[]): Map<string, number> {
  const own = new Map<string, number>()
  for (const r of rows) own.set(r.home, (own.get(r.home) ?? 0) + 1)
  const out = new Map(own)
  const under = (n: DocNode): Set<string> => {
    const ids = new Set([n.id])
    for (const k of n.kids) for (const id of under(k)) ids.add(id)
    let total = 0
    for (const id of ids) total += own.get(id) ?? 0
    if (total > 0) out.set(n.id, total)
    return ids
  }
  for (const n of docs) under(n)
  return out
}

/**
 * 同一行的几张卡不挨着出，免得上一张刚露了下一张的答案。
 *
 * 只错开位置，不推迟到第二天：推迟会让「今天该复习的」悄悄少几张。
 */
function spread(rows: readonly CardRow[]): CardRow[] {
  const out: CardRow[] = []
  let held: CardRow[] = []
  for (const r of rows) {
    if (out[out.length - 1]?.block === r.block) {
      held.push(r)
      continue
    }
    out.push(r)
    // 隔开一张之后，欠着的那张马上补上
    if (held.length > 0 && held[0]!.block !== r.block) out.push(held.shift()!)
  }
  return [...out, ...held]
}

export interface QueueOpts {
  mode: CardMode
  now: number
  /** 今天剩余的新卡额度 */
  left: number
  env: ScopeEnv
  scopes: readonly CardScope[]
}

export function queueOf(all: readonly CardRow[], o: QueueOpts): CardRow[] {
  const rows = rowsIn(all, o.scopes, o.env).filter((r) => !r.paused)
  if (o.mode === 'order') {
    const place = new Map<string, number>()
    for (const s of o.scopes) {
      if (s.k === 'doc') for (const id of o.env.docsUnder(s.id)) if (!place.has(id)) place.set(id, place.size)
    }
    // 目录里的文档按目录顺序；日记不在目录里，按日期从早到晚
    const rank = (r: CardRow): number => (r.day !== undefined ? Infinity : (place.get(r.home) ?? place.size))
    return rows.sort((a, b) => {
      const ra = rank(a)
      const rb = rank(b)
      return ra !== rb ? ra - rb : (a.day ?? '') < (b.day ?? '') ? -1 : (a.day ?? '') > (b.day ?? '') ? 1 : a.seq - b.seq
    })
  }
  const due = rows.filter((r) => r.memory && dueFrom(r.memory) <= o.now).sort((a, b) => dueFrom(a.memory!) - dueFrom(b.memory!) || a.seq - b.seq)
  const fresh = rows.filter((r) => !r.memory).sort((a, b) => a.seq - b.seq)
  return [...spread(due), ...spread(fresh).slice(0, o.left)]
}
