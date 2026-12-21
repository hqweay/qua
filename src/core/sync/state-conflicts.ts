/**
 * **库编排格的冲突记录**：同一条库编排格在两台设备各写一版时，输家不能静默丢。
 *
 * 与块冲突同一条口径（`conflicts.ts`）：一条冲突一个稳定 id（`conflictTag`），
 * 随 `LibraryState.conflicts` 的同步格走到所有设备；用户可以在设置里「保留当前」或「采用另一版」。
 * 冲突记录本身也是普通库编排格（`l:conflicts:<id>`），所以解决（删记录）与新建都随同步收敛。
 */
import { conflictTag } from './conflicts.ts'
import { applyStateCells } from './state-cells.ts'
import type { CellValue, Hlc } from './cells.ts'
import type { LibraryState } from '../storage/state-subject.ts'

export interface StateConflictCarrier {
  dev: string
  seq: number
}

export interface StateConflict {
  /** 稳定标识：由 cellKey ＋ 输家 carrier 决定（两台设备各自算出同一条） */
  id: string
  /** 哪一格库编排（`l:...`） */
  cellKey: string
  /** 输家那一份的值 */
  value: unknown
  hlc: Hlc
  carrier: StateConflictCarrier
}

export function stateConflictOf(cellKey: string, loser: CellValue): StateConflict {
  const carrier = { dev: loser.v.hlc.dev, seq: loser.v.seq }
  return {
    id: conflictTag({ cellKey, carrier }),
    cellKey,
    value: loser.value,
    hlc: { ...loser.v.hlc },
    carrier,
  }
}

/** 坏项逐条丢弃、按 id 归并（确定性顺序），不因一条坏记录炸整份状态 */
export function normalizeStateConflicts(raw: unknown): StateConflict[] {
  if (!Array.isArray(raw)) return []
  const byId = new Map<string, StateConflict>()
  for (const item of raw) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    if (!('id' in item) || !('cellKey' in item) || !('value' in item) || !('hlc' in item) || !('carrier' in item)) continue
    const { id, cellKey, value, hlc, carrier } = item
    if (typeof id !== 'string' || id === '' || typeof cellKey !== 'string' || !cellKey.startsWith('l:')) continue
    if (hlc === null || typeof hlc !== 'object' || Array.isArray(hlc)) continue
    if (!('wall' in hlc) || !('counter' in hlc) || !('dev' in hlc)) continue
    if (typeof hlc.wall !== 'number' || typeof hlc.counter !== 'number' || typeof hlc.dev !== 'string') continue
    if (carrier === null || typeof carrier !== 'object' || Array.isArray(carrier)) continue
    if (!('dev' in carrier) || !('seq' in carrier)) continue
    if (typeof carrier.dev !== 'string' || typeof carrier.seq !== 'number') continue
    byId.set(id, {
      id,
      cellKey,
      value,
      hlc: { wall: hlc.wall, counter: hlc.counter, dev: hlc.dev },
      carrier: { dev: carrier.dev, seq: carrier.seq },
    })
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function mergeStateConflicts(
  base: readonly StateConflict[] | undefined,
  incoming: readonly StateConflict[],
): StateConflict[] {
  return normalizeStateConflicts([...(base ?? []), ...incoming])
}

/** 保留当前版本 = 删掉这条冲突记录 */
export function keepStateConflict(state: LibraryState, id: string): LibraryState {
  return { ...state, conflicts: (state.conflicts ?? []).filter((c) => c.id !== id) }
}

/** 采用另一版 = 把输家值按普通库编排格写回并删掉冲突记录（下一次 push 会带新版本胜过旧值） */
export function takeStateConflict(state: LibraryState, id: string): LibraryState {
  const entry = (state.conflicts ?? []).find((c) => c.id === id)
  if (entry === undefined) return state
  const applied = applyStateCells(state, [
    { key: entry.cellKey, value: entry.value, v: { hlc: entry.hlc, seq: entry.carrier.seq } },
  ])
  return { ...applied, conflicts: (state.conflicts ?? []).filter((c) => c.id !== id) }
}
