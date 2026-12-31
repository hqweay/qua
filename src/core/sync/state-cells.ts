/**
 * **库编排事实的格**：`LibraryState` 与同步格之间的编码／投影（纯函数，零 I/O）。
 *
 * 主语是库 ⇒ 跟库同步。粒度按格判据（两台设备能不能各自都对）：
 *   · 单值（dock／pageMode）→ 一格 LWW：`l:<field>`
 *   · 按块/条目独立的映射、集合、列表 → 元素格：`l:<field>:<elem>`
 *     （每台设备各折一个块、各加一条固定、各存一条筛选，都保留）
 *
 * 字段表 `STATE_FIELD_KIND` 对 `LibraryState` 穷尽：新增库态字段漏分类编译失败。
 */
import { applyElemEntries, reconcileOrds, type CellVersion, type ElemEntry, type ElemValue } from './cells.ts'
import { ordsBetween } from '../model/order.ts'
import { sameValue } from '../infra/same-value.ts'
import type { LibraryState } from '../storage/state-subject.ts'

export type StateFieldKind = 'scalar' | 'set' | 'string-list' | 'records' | 'map'

export const STATE_FIELD_KIND = {
  dock: 'scalar',
  pageMode: 'scalar',
  libraryView: 'scalar',
  folded: 'set',
  bodyFolded: 'set',
  mountViews: 'map',
  mountGroups: 'map',
  directorySorts: 'map',
  docTreeOpen: 'map',
  docTreeRecent: 'string-list',
  keys: 'map',
  palettePins: 'string-list',
  slashPins: 'string-list',
  tagPins: 'map',
  aiMenuRecipes: 'string-list',
  journalMounts: 'records',
  filterPresets: 'records',
  customThemes: 'records',
  savedSearches: 'records',
  cardPrefs: 'map',
  cardPicks: 'records',
  aiRecipes: 'records',
  conflicts: 'records',
  libraryTheme: 'map',
  quickNoteTarget: 'scalar',
  quickNoteMode: 'scalar',
  quickNoteRecent: 'string-list',
  quickNoteLast: 'map',
} as const satisfies Record<keyof LibraryState, StateFieldKind>

export type StateField = keyof LibraryState

/** 还没有值的一格库编排格（快照冷启动的确定性兜底：比本地默认格的 ANCIENT 新，且跨快照稳定） */
export const STATE_SNAPSHOT_FALLBACK_VERSION: CellVersion = {
  hlc: { wall: 1, counter: 0, dev: '' },
  seq: 0,
}

/** 快照里库编排分片的伪 root id（块 id 是 32 位 hex，不会撞） */
export const STATE_SNAPSHOT_ROOT = '~state'

export function isStateCellKey(key: string): boolean {
  return key.startsWith('l:')
}

export function isStateElementKey(key: string): boolean {
  if (!key.startsWith('l:')) return false
  return key.indexOf(':', 2) >= 0
}

export function parseStateCellKey(key: string): { field: StateField; elem?: string } | null {
  if (!key.startsWith('l:')) return null
  const rest = key.slice(2)
  const colon = rest.indexOf(':')
  const field = colon < 0 ? rest : rest.slice(0, colon)
  if (!(field in STATE_FIELD_KIND)) return null
  const kind = STATE_FIELD_KIND[field as StateField]
  if (colon < 0) return kind === 'scalar' ? { field: field as StateField } : null
  if (kind === 'scalar') return null
  return { field: field as StateField, elem: decodeURIComponent(rest.slice(colon + 1)) }
}

export interface StateCell {
  key: string
  value: unknown
  /** 仅重排现存项目；基线之后已被别窗删除的项目不得复活。 */
  existingOnly?: boolean
}

const elemKey = (field: StateField, elem: string): string => `l:${field}:${encodeURIComponent(elem)}`

const recordId = (item: unknown): string => {
  if (item !== null && typeof item === 'object' && 'id' in item) {
    const id = item.id
    if (typeof id === 'string' && id !== '') return id
  }
  return JSON.stringify(item) ?? String(item)
}

const elemValue = (ord: string, item?: unknown): ElemValue =>
  item === undefined ? { present: true, ord } : { present: true, ord, item }

function elementList(value: unknown, kind: StateFieldKind): { id: string; item?: unknown }[] {
  if (kind === 'set') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
    const rec = value as Record<string, unknown>
    return Object.keys(rec)
      .filter((id) => id !== '' && rec[id] === true)
      .sort()
      .map((id) => ({ id }))
  }
  if (kind === 'string-list') {
    return Array.isArray(value)
      ? [...new Set(value.filter((x): x is string => typeof x === 'string' && x !== ''))].map((id) => ({ id }))
      : []
  }
  if (kind === 'records') {
    const seen = new Set<string>()
    const out: { id: string; item: unknown }[] = []
    for (const item of Array.isArray(value) ? value : []) {
      const id = recordId(item)
      if (id === '' || seen.has(id)) continue
      seen.add(id)
      out.push({ id, item })
    }
    return out
  }
  if (kind === 'map') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
    const rec = value as Record<string, unknown>
    return Object.entries(rec)
      .filter(([id, v]) => id !== '' && v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, item]) => ({ id, item }))
  }
  return []
}

/** 把一份 `LibraryState` 展开成「键＋值」（不带版本；发送时由引擎盖版本并做哈希差集） */
export function cellsOfLibraryState(state: LibraryState): StateCell[] {
  const out: StateCell[] = []
  for (const field of Object.keys(STATE_FIELD_KIND).sort() as StateField[]) {
    const kind = STATE_FIELD_KIND[field]
    if (kind === 'scalar') {
      if (state[field] !== undefined) out.push({ key: `l:${field}`, value: state[field] })
      continue
    }
    const items = elementList(state[field], kind)
    const ords = ordsBetween(null, null, items.length)
    for (let i = 0; i < items.length; i++) {
      const { id, item } = items[i]!
      out.push({ key: elemKey(field, id), value: elemValue(ords[i]!, item) })
    }
  }
  return out
}

/** 只产出本窗基线以来变化的格；map/set 不把合成顺序键当成用户改动。 */
export function changedLibraryStateCells(base: LibraryState, next: LibraryState): StateCell[] {
  const changes: StateCell[] = []
  for (const field of Object.keys(STATE_FIELD_KIND).sort() as StateField[]) {
    const kind = STATE_FIELD_KIND[field]
    if (sameValue(base[field], next[field])) continue
    if (kind === 'scalar') {
      changes.push({ key: `l:${field}`, value: next[field] })
      continue
    }
    const beforeItems = elementList(base[field], kind)
    const afterItems = elementList(next[field], kind)
    const ordered = kind === 'string-list' || kind === 'records'
    const beforeOrds = ordered ? ordsBetween(null, null, beforeItems.length) : []
    const before = new Map(beforeItems.map(({ id, item }, i) => [id, { item, ord: beforeOrds[i] ?? '' }] as const))
    const afterIds = afterItems.map(({ id }) => id)
    const ords = ordered
      ? reconcileOrds(beforeItems.map(({ id }) => id), afterIds, new Map([...before].map(([id, entry]) => [id, entry.ord])))
      : new Map(afterIds.map((id) => [id, ''] as const))
    for (const { id, item } of afterItems) {
      const old = before.get(id)
      const ord = ords.get(id)!
      before.delete(id)
      const itemChanged = old !== undefined && !sameValue(old.item, item)
      const orderChanged = ordered && old !== undefined && old.ord !== ord
      if (old && !itemChanged && !orderChanged) continue
      changes.push({
        key: elemKey(field, id),
        value: orderChanged && !itemChanged ? { present: true, ord } : elemValue(ord, item),
        ...(orderChanged && !itemChanged ? { existingOnly: true } : {}),
      })
    }
    for (const id of before.keys()) changes.push({ key: elemKey(field, id), value: undefined })
  }
  return changes
}

/**
 * **把合并后的胜者格投影回 `LibraryState`**（本地当前状态为底，增量应用）。
 *
 * 与块的 `cellsToOps` 同一条边界：元素格只在合并定胜负后折回；没被这批格碰到的
 * 条目必须留着（另一台只改了一条固定，不该清掉你本地的其它固定）。
 */
export function applyStateCells<C extends StateCell>(base: LibraryState, cells: readonly C[]): LibraryState {
  const next: LibraryState = { ...base }
  const groups = new Map<StateField, ElemEntry[]>()
  const existingByField = new Map<StateField, Set<string>>()
  for (const c of cells) {
    const parsed = parseStateCellKey(c.key)
    if (!parsed) continue
    if (parsed.elem !== undefined && c.existingOnly) {
      let ids = existingByField.get(parsed.field)
      if (!ids) {
        ids = new Set(elementList(base[parsed.field], STATE_FIELD_KIND[parsed.field]).map(({ id }) => id))
        existingByField.set(parsed.field, ids)
      }
      if (!ids.has(parsed.elem)) continue
    }
    if (parsed.elem === undefined) {
      if (c.value === undefined) Reflect.deleteProperty(next, parsed.field)
      else Object.assign(next, { [parsed.field]: c.value })
      continue
    }
    const list = groups.get(parsed.field)
    if (list) list.push({ elem: parsed.elem, value: c.value })
    else groups.set(parsed.field, [{ elem: parsed.elem, value: c.value }])
  }
  for (const [field, entries] of groups) {
    const kind = STATE_FIELD_KIND[field]
    const cur = base[field]
    if (kind === 'set') {
      const baseIds = cur !== null && typeof cur === 'object' && !Array.isArray(cur)
        ? Object.entries(cur).filter(([, v]) => v === true).map(([id]) => id)
        : []
      const ids = applyElemEntries<string>(baseIds, entries, (s) => s, (_ev, elem) => elem)
      Object.assign(next, { [field]: Object.fromEntries(ids.map((id) => [id, true])) })
    } else if (kind === 'string-list') {
      const list = Array.isArray(cur) ? cur.filter((x): x is string => typeof x === 'string') : []
      Object.assign(next, {
        [field]: applyElemEntries<string>(list, entries, (s) => s, (_ev, elem) => elem),
      })
    } else if (kind === 'records') {
      const current = Array.isArray(cur) ? cur : []
      const byId = new Map(current.map((item) => [recordId(item), item]))
      Object.assign(next, {
        [field]: applyElemEntries<unknown>(
          current,
          entries,
          recordId,
          (ev, elem) => ('item' in ev ? ev.item : byId.get(elem)),
        ),
      })
    } else if (kind === 'map') {
      const baseEntries = cur !== null && typeof cur === 'object' && !Array.isArray(cur)
        ? Object.entries(cur).map(([id, value]) => ({ id, value }))
        : []
      const items = applyElemEntries<{ id: string; value: unknown }>(
        baseEntries,
        entries,
        (x) => x.id,
        (ev, elem) => ('item' in ev ? { id: elem, value: ev.item } : undefined),
      )
      Object.assign(next, { [field]: Object.fromEntries(items.map((x) => [x.id, x.value])) })
    }
  }
  return next
}
