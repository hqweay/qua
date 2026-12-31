/**
 * **每条状态的唯一归属声明**：主语是库还是本机。
 *
 * 主语回答「这条状态在描述谁」，落点（库 settings / 设备键 / 内存）只是承载方式：
 *   · `library`：这个库的事实（布局、折叠、排序、固定、配方…）——换一台机器打开同一个库还在；
 *     由库面单独承载（`LibraryState` → `settings['view-state']`），不进设备字节。
 *   · `device`：这台机器的事实（主题、语言、键位、阅读位置、信任…）——永不属于库。
 *
 * **同步不是这里的字段**：同步是主语的性质（只有库有跨设备身份），由主语直接推出。
 * 新增 `Prefs` 字段漏写声明 ⇒ `satisfies` 编译失败；分区断言见 `tests/state-subject.test.ts`。
 * 注释只写例外/原因，不复述字段名。
 */
import type { FoldState } from '../model/model.ts'
import { normalizePrefs, type Prefs } from './prefs.ts'
import { normalizeStateConflicts, type StateConflict } from '../sync/state-conflicts.ts'

export type StateSubject = 'library' | 'device'
type PrefKey = keyof Prefs
type StateKey = PrefKey | 'folded' | 'bodyFolded'

export const STATE_SUBJECT = {
  // 库：这个库怎么摆、哪些动作常用、块之外但引用库对象的状态
  dock: 'library',
  folded: 'library',
  bodyFolded: 'library',
  mountViews: 'library',
  mountGroups: 'library',
  directorySorts: 'library',
  docTreeOpen: 'library',
  libraryView: 'library',
  docTreeRecent: 'library',
  pageMode: 'library',
  journalMounts: 'library',
  palettePins: 'library',
  slashPins: 'library',
  tagPins: 'library',
  filterPresets: 'library',
  customThemes: 'library',
  savedSearches: 'library',
  cardPrefs: 'library',
  cardPicks: 'library',
  libraryKeys: 'library',
  aiRecipes: 'library',
  aiMenuRecipes: 'library',
  quickNoteTarget: 'library',
  quickNoteMode: 'library',
  quickNoteRecent: 'library',
  quickNoteLast: 'library',

  // 本机：这台机器怎么看/怎么用/信什么/读到哪
  theme: 'device',
  lightTheme: 'device',
  darkTheme: 'device',
  themeCustomized: 'device',
  libraryTheme: 'library',
  pluginsEnabled: 'device',
  widgetTrust: 'device',
  pluginSettings: 'device',
  bindingRowPrefs: 'device',
  locale: 'device',
  journalDateFormat: 'device',
  calendar: 'device',
  feedLayout: 'device',
  badgeOpen: 'device',
  debugOverlay: 'device',
  updatesAuto: 'device',
  updatesSeenVersion: 'device',
  cardWindow: 'device',
  readingProgress: 'device',
  readerFontScale: 'device',
  apiIdempotency: 'device',
  keys: 'device',
  recentCommands: 'device',
  recentIcons: 'device',
  recentColors: 'device',
  recentMentions: 'device',
  railOpen: 'device',
  propsDensity: 'device',
  propsLineMode: 'device',
  codeNoWrap: 'device',
  enterStyle: 'device',
  uiFontFamily: 'device',
  uiFontSize: 'device',
  docFontFamily: 'device',
  codeFontFamily: 'device',
  docFallbackFont: 'device',
  docFontSize: 'device',
  docLineHeight: 'device',
  docParaGap: 'device',
  docShowInfo: 'device',
  libraryDoc: 'device',
  motion: 'device',
  imageAvif: 'device',
  linkTitleOnPaste: 'device',
  linkFavicons: 'device',
  backgroundResident: 'device',
  ai: 'device',
  assistantSessions: 'device',
  assistantRail: 'device',
  bossKey: 'device',
  quickNoteKey: 'device',
  videoDanmaku: 'device',
  tabBar: 'device',
  dockRail: 'device',
  // 条目指向库里的块，但「这台机器刚关了什么」不该同步给别的设备；跨库由条目自带的库 id 隔开
  closedTabs: 'device',
  splitLayouts: 'device',
  subjectRelationOrders: 'device',
} as const satisfies Record<StateKey, StateSubject>

export type LibraryPrefKey = {
  [K in PrefKey]: (typeof STATE_SUBJECT)[K] extends 'library' ? K : never
}[PrefKey]
export type DevicePrefKey = Exclude<PrefKey, LibraryPrefKey>

/** 库态落盘名与 `Prefs` 字段名不同的唯一历史口径（`LibraryState.keys` 已是既有 settings 形状） */
const LIBRARY_WIRE_NAME: Readonly<Partial<Record<LibraryPrefKey, string>>> = { libraryKeys: 'keys' }
type WireKey<K extends LibraryPrefKey> = K extends 'libraryKeys' ? 'keys' : K

const STATE_KEYS = Object.keys(STATE_SUBJECT) as StateKey[]
export const LIBRARY_PREF_KEYS = STATE_KEYS.filter(
  (k): k is LibraryPrefKey => STATE_SUBJECT[k] === 'library' && k !== 'folded' && k !== 'bodyFolded',
)
export const DEVICE_PREF_KEYS = STATE_KEYS.filter((k): k is DevicePrefKey => STATE_SUBJECT[k] === 'device')

/** 库面 `settings['view-state']` 的 JSON 形状：库主语字段 + 两张折叠表 */
export type LibraryState = {
  [K in LibraryPrefKey as WireKey<K>]: Prefs[K]
} & {
  folded: FoldState
  bodyFolded?: FoldState
  /** 本库的库编排格冲突（输家版本）；同步格为 `l:conflicts:<id>` */
  conflicts?: StateConflict[]
}

export interface StateSnapshotShape {
  prefs: Prefs
  folded: FoldState
  bodyFolded: FoldState
  conflicts?: StateConflict[]
}

/** 库侧那份 JSON：从当前状态按主语表挑出来，不再手抄字段清单 */
export function libraryStateOf(state: StateSnapshotShape): LibraryState {
  // 键集由穷尽表 `LIBRARY_PREF_KEYS` 决定；边界只做一次断言，不经过 unknown 双重绕过
  const entries: [string, unknown][] = [
    ['folded', state.folded],
    ['bodyFolded', state.bodyFolded],
    ['conflicts', state.conflicts ?? []],
  ]
  for (const key of LIBRARY_PREF_KEYS) {
    entries.push([LIBRARY_WIRE_NAME[key] ?? key, state.prefs[key]])
  }
  return Object.fromEntries(entries) as LibraryState
}

/** 设备字节只装本机主语字段（库主语字段由库面单独承载，不再双写） */
export function devicePrefsOf(prefs: Prefs): Partial<Prefs> {
  const out: Record<string, unknown> = {}
  for (const key of DEVICE_PREF_KEYS) out[key] = prefs[key]
  return out as Partial<Prefs>
}

/** 折叠表的归一：只留 `true`，坏键逐条丢弃（设备/库状态没有「打不开」分支） */
export function normalizeFoldState(raw: unknown): FoldState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: FoldState = {}
  for (const [id, v] of Object.entries(raw)) {
    if (v === true && id !== '') out[id] = true
  }
  return out
}

/**
 * 有库面时的装载：本机字节只提供本机主语字段；库主语字段只认库侧（缺失回落默认，不捡设备字节里的孤儿）。
 */
export function mergeLibraryState(
  prefsRaw: Partial<Prefs> | undefined,
  lib: Partial<LibraryState> | null,
): StateSnapshotShape {
  const merged: Record<string, unknown> = { ...(prefsRaw ?? {}) }
  const libRaw = (lib ?? {}) as Record<string, unknown>
  for (const key of LIBRARY_PREF_KEYS) {
    merged[key] = libRaw[LIBRARY_WIRE_NAME[key] ?? key]
  }
  return {
    prefs: normalizePrefs(merged as Partial<Prefs>, { desktop: true }),
    folded: normalizeFoldState(lib?.folded),
    bodyFolded: normalizeFoldState(lib?.bodyFolded),
    conflicts: normalizeStateConflicts(lib?.conflicts),
  }
}
