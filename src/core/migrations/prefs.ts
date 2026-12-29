/**
 * 设备偏好的显式一次性迁移：旧落盘形状 → 当前形状。
 *
 * 只改形状，不做校验/兜底（那是 `normalizePrefs` 的事），也不碰库内容。
 * 每条步骤都按「输入旧形状 → 输出当前形状」写成纯函数；旧数据淘汰后，
 * 删掉对应步骤与 `normalizePrefs` 里唯一调用点即可，不留第二套读分支。
 */
import { migrateQueryNode } from './query-conditions.ts'
import {
  canonicalBarEntries,
  canonicalDockEntries,
  dockKey,
  findDock,
  windowPinKey,
  type BarPins,
  type DockEntry,
} from '../views/dock.ts'

/**
 * `calendar.weekNumbers`：旧 boolean → 当前 `'auto' | 'off'`。
 *
 * 旧默认 `false` 且整份设备偏好原样落盘，分不清「没改过」与「显式关闭」；
 * 统一迁到新默认 `'auto'`，以后显式关闭写 `'off'`（可区分）。
 */
function migrateCalendarWeekNumbers(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const prefs = raw as { calendar?: unknown }
  const calendar = prefs.calendar
  if (!calendar || typeof calendar !== 'object' || Array.isArray(calendar)) return raw
  const cal = calendar as Record<string, unknown>
  if (typeof cal.weekNumbers !== 'boolean') return raw
  return { ...prefs, calendar: { ...cal, weekNumbers: 'auto' } }
}

/** 已保存筛选的条件迁移到当前条件形状；坏项留给 `normalizePrefs` 丢弃。 */
function migrateFilterPresetQueries(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const prefs = raw as { filterPresets?: unknown }
  if (!Array.isArray(prefs.filterPresets)) return raw
  let changed = false
  const presets = prefs.filterPresets.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const rec = item as Record<string, unknown>
    if (!('where' in rec)) return item
    const where = migrateQueryNode(rec.where)
    if (where === rec.where) return item
    changed = true
    return { ...rec, where }
  })
  return changed ? { ...prefs, filterPresets: presets } : raw
}

const PREF_MIGRATIONS: ReadonlyArray<(raw: unknown) => unknown> = [migrateCalendarWeekNumbers, migrateFilterPresetQueries]

export function migratePrefs(raw: unknown): unknown {
  let out = raw
  for (const step of PREF_MIGRATIONS) out = step(out)
  return out
}

/** 旧设备状态的钉住清单（只作为 `cards` 缺失时的种子） */
export function legacyPinsOf(slot: { pins?: unknown } | undefined): string[] {
  return Array.isArray(slot?.pins)
    ? slot.pins.filter((id): id is string => typeof id === 'string' && id !== '')
    : []
}

/**
 * 旧设备状态只有 `pins`（旧钉住清单）、没有 `cards`：
 * `cards` 缺席时用默认卡＋pins 铺一份，并把这批 pins 记下来供窗口 pin 迁移；
 * `cards` 一旦存在就只认它（用户删掉的窗口不会被旧 `pins` 复活）。
 */
export function legacySlotCards(
  slot: { cards?: unknown; pins?: unknown } | undefined,
  fallbackCards: readonly DockEntry[],
): { cards: DockEntry[]; legacyPinned: string[] } {
  const hasCards = Array.isArray(slot?.cards)
  const pins = legacyPinsOf(slot)
  return {
    cards: canonicalDockEntries(hasCards ? slot!.cards : [...fallbackCards, ...pins]),
    legacyPinned: hasCards ? [] : pins,
  }
}

/** 旧设备状态顶层 `dock.solo`（无 tab 概念时的一份单选目标）→ 首个默认 tab 的 solo */
export function legacySoloOf(
  dock: { solo?: { left?: unknown; right?: unknown } } | undefined,
  side: 'left' | 'right',
  cards: readonly DockEntry[],
): string | null {
  const legacySolo = dock?.solo?.[side]
  return typeof legacySolo === 'string' && cards.some((e) => dockKey(e) === legacySolo) ? legacySolo : null
}

/**
 * 旧默认顶栏：六颗全在中段左段；只在版本位 < 4 且精确匹配时迁一次
 */
const LEGACY_DEFAULT_TOPBAR_LEFT: readonly DockEntry[] = [
  { kind: 'cmd', command: 'core.history/back' },
  { kind: 'cmd', command: 'core.history/forward' },
  { kind: 'cmd', command: 'core.search/open' },
  { kind: 'cmd', command: 'core.journal/today' },
  { kind: 'cmd', command: 'core.command-palette/show' },
  { kind: 'cmd', command: 'core.settings/open' },
]

const sameBarEntries = (a: readonly DockEntry[], b: readonly DockEntry[]): boolean =>
  a.length === b.length && a.every((e, i) => dockKey(e) === dockKey(b[i]!))

/**
 * 顶栏旧形状 → 三区（?leftTools/middleTools/rightTools）：
 *   · 旧布局没有 topbar 这一格 ⇒ 播种一次默认入口；
 *   · 旧字节里第二行的 `left` / `right` 并进第二行中间命令条；
 *   · `seedVersion < 3` 时桌面助手改住最右常驻轨道，旧助手入口只摘一次；
 *   · `seedVersion < 4` 时旧默认六项迁到新默认三区；
 *   · 三区之间同一条目只留先出现的一区。
 */
export function migrateTopbar(
  raw: unknown,
  opts: { seedVersion: number; desktop: boolean; defaultTopbar: BarPins },
): BarPins {
  const read = (v: unknown): DockEntry[] => canonicalBarEntries(v)
  const rawObj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { leftTools?: unknown; middleTools?: unknown; rightTools?: unknown; left?: unknown; right?: unknown })
      : null
  let leftTools: DockEntry[] = []
  let middleTools: DockEntry[] = []
  let rightTools: DockEntry[] = []
  let legacyLeft: DockEntry[] = []
  let legacyRight: DockEntry[] = []
  if (Array.isArray(raw)) {
    legacyLeft = read(raw)
  } else if (rawObj) {
    leftTools = read(rawObj.leftTools)
    middleTools = read(rawObj.middleTools)
    rightTools = read(rawObj.rightTools)
    legacyLeft = read(rawObj.left)
    legacyRight = read(rawObj.right)
  } else {
    leftTools = read(opts.defaultTopbar.leftTools)
    middleTools = read(opts.defaultTopbar.middleTools)
    rightTools = read(opts.defaultTopbar.rightTools)
  }
  const seedVersion = opts.seedVersion
  if (opts.desktop && seedVersion < 3) {
    const stripAssistant = (entries: DockEntry[]): DockEntry[] => {
      let changed = false
      const out: DockEntry[] = []
      for (const entry of entries) {
        if (entry.kind === 'cmd' && entry.command === 'core.ai/batch') {
          changed = true
          continue
        }
        if (entry.kind === 'tray') {
          const cards = stripAssistant(entry.cards)
          if (cards.length === 0) {
            changed = true
            continue
          }
          if (cards !== entry.cards) {
            changed = true
            out.push({ ...entry, cards })
            continue
          }
        }
        out.push(entry)
      }
      return changed ? out : entries
    }
    leftTools = stripAssistant(leftTools)
    middleTools = stripAssistant(middleTools)
    rightTools = stripAssistant(rightTools)
    legacyLeft = stripAssistant(legacyLeft)
    legacyRight = stripAssistant(legacyRight)
  }
  if (
    seedVersion < 4 &&
    raw !== undefined &&
    !(rawObj && rawObj.leftTools !== undefined) &&
    sameBarEntries(leftTools, []) &&
    sameBarEntries(legacyLeft, LEGACY_DEFAULT_TOPBAR_LEFT) &&
    sameBarEntries(legacyRight, [])
  ) {
    leftTools = read(opts.defaultTopbar.leftTools)
    middleTools = read(opts.defaultTopbar.middleTools)
    rightTools = read(opts.defaultTopbar.rightTools)
    legacyLeft = []
    legacyRight = []
  }
  middleTools = [...middleTools, ...legacyLeft, ...legacyRight]
  const seen = new Set<string>()
  const keep = (entries: DockEntry[]): DockEntry[] => {
    const out: DockEntry[] = []
    for (const e of entries) {
      if (seen.has(dockKey(e))) continue
      if (e.kind !== 'tray') {
        out.push(e)
        continue
      }
      const cards = e.cards.filter((m) => !seen.has(dockKey(m)))
      if (cards.length === 0) continue
      out.push(cards.length === e.cards.length ? e : { ...e, cards })
    }
    return out
  }
  const remember = (entries: DockEntry[]): void => {
    for (const e of entries) {
      seen.add(dockKey(e))
      if (e.kind === 'tray') for (const m of e.cards) seen.add(dockKey(m))
    }
  }
  leftTools = keep(leftTools)
  remember(leftTools)
  middleTools = keep(middleTools)
  remember(middleTools)
  rightTools = keep(rightTools)
  remember(rightTools)
  return { leftTools, middleTools, rightTools }
}

/** 旧布局补一次新默认卡（库卡）：只在 `seededDefaults < 1` 时 */
export function migrateSeededDefaultCards(
  left: { tabs: readonly { cards: DockEntry[] }[] },
  seedVersion: number,
): void {
  if (seedVersion >= 1) return
  const tab = left.tabs[0]
  if (!tab) return
  const has = (key: string): boolean => left.tabs.some((t) => findDock(t.cards, key) !== null)
  if (!has(dockKey({ kind: 'derived', card: 'library' }))) {
    const at = tab.cards.findIndex((e) => e.kind === 'derived')
    tab.cards.splice(at === -1 ? tab.cards.length : at, 0, { kind: 'derived', card: 'library' })
  }
}

interface LegacyPinnedSlot {
  readonly tabs: readonly { readonly id: string; readonly cards: DockEntry[] }[]
  readonly legacyPinned?: readonly string[]
}

/**
 * 旧扁平 pin 键 / 旧 `pins` 清单 → 窗口摆放键：
 * 同一块在左右的每一份摆放都继承；旧 `pins` 清单只认它落在的那一侧。
 */
export function migrateLegacyPinnedCards(
  pinnedCards: Record<string, true>,
  left: LegacyPinnedSlot,
  right: LegacyPinnedSlot,
): void {
  const legacyPinKeys = new Set<string>()
  for (const [side, slot] of [['left', left], ['right', right]] as const) {
    for (const tab of slot.tabs) {
      for (const e of tab.cards) {
        if (e.kind !== 'block') continue
        const flat = dockKey(e)
        if (pinnedCards[flat] !== true) continue
        pinnedCards[windowPinKey(side, tab.id, e)] = true
        legacyPinKeys.add(flat)
      }
    }
    const legacy = slot.legacyPinned ?? []
    if (legacy.length > 0) {
      const wanted = new Set(legacy)
      for (const tab of slot.tabs) {
        for (const e of tab.cards) {
          if (wanted.has(dockKey(e))) pinnedCards[windowPinKey(side, tab.id, e)] = true
        }
      }
    }
  }
  for (const k of legacyPinKeys) delete pinnedCards[k]
}
