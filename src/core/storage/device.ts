/**
 * **状态的落盘**：按 `state-subject.ts` 的主语表分成两份——库主语走库的 `settings`
 *（`LIBRARY_STATE_KEY`，桌面宿主经库面读写），本机主语留设备键。
 * 同一份表也决定 `LibraryState` 的形状与装载合并；这里只负责字节读写，不再手抄字段清单。
 *
 * web 宿主是单库演示、没有库面端口 ⇒ 两类状态暂住设备键（落点回落，主语不变）。
 * 设备键里历史上留着的库主语字段**不再被读**（读侧只认库侧那份）：自然孤儿化。
 *
 * ⚠️ 与库共用同一个 `StoragePort` 契约（异步、批次、单写者）：
 *    适配器只认字节，不认识「这是库还是偏好」—— 所以这里**不碰 `localStorage`**，
 *    只把 JSON 交给端口（`arch-check [20]` 要求 `localStorage` 只出现在 `local-storage.ts`）。
 */
import type { FoldState } from '../model/model.ts'
import type { Change, StoragePort } from './port.ts'
import { sameValue } from '../infra/same-value.ts'
import { createSerialQueue } from './queue.ts'
import { normalizePrefs, type Prefs } from './prefs.ts'
import {
  DEVICE_PREF_KEYS,
  devicePrefsOf,
  libraryStateOf,
  mergeLibraryState,
  normalizeFoldState,
  type LibraryState,
} from './state-subject.ts'
import { normalizeStateConflicts, type StateConflict } from '../sync/state-conflicts.ts'
import { changedLibraryStateCells } from '../sync/state-cells.ts'

export type { LibraryState } from './state-subject.ts'

/**
 * 设备状态的落盘键。
 *
 * 与 `STORAGE_KEY` 一样是**固定值**：原型期不做旧数据迁移，换键＝用户的主题/槽宽/卡片清单静默消失。
 * 它和库分开，是为了「一份坏了不连累另一份」：库作废重 seed 时偏好还在。
 */
export const DEVICE_KEY = 'qua.device'

/**
 * 库的 `settings` 表里，**跟库走的那份视图状态**的键（一份 JSON）。
 *
 * 与 `DEVICE_KEY` 一样是固定值：原型期不做旧数据迁移，换键＝库布局静默消失。
 */
export const LIBRARY_STATE_KEY = 'view-state'

/** 库侧设置的最小面（桌面宿主 preload 暴露的 `qua.getSetting`／`setSetting`；web 宿主没有） */
export interface LibrarySettingsSource {
  getSetting(key: string): Promise<unknown>
  setSetting(key: string, value: string, changes?: string): Promise<unknown>
}

/** 库侧设置的端口（`createLibrarySettingsPort` 把宿主回复的形状折成这一份） */
export interface LibrarySettingsPort {
  get(key: string): Promise<string | null>
  set(key: string, value: string, changes?: string): Promise<{ ok: true } | { ok: false; error: unknown }>
}

/**
 * 把宿主的库面（回复形状是宿主定的）折成端口。
 * 回复不是预期形状 ⇒ 当作「没有这份设置」，不是错误——状态不是内容，没有「打不开」分支。
 */
export function createLibrarySettingsPort(src: LibrarySettingsSource): LibrarySettingsPort {
  return {
    async get(key) {
      try {
        const r = (await src.getSetting(key)) as { status?: unknown; value?: unknown } | null
        return r && typeof r === 'object' && r.status === 'ok' && typeof r.value === 'string' ? r.value : null
      } catch {
        return null
      }
    },
    async set(key, value, changes) {
      try {
        const r = (await src.setSetting(key, value, changes)) as { ok?: unknown; error?: unknown } | null
        return r && typeof r === 'object' && r.ok === true ? { ok: true } : { ok: false, error: r?.error ?? r }
      } catch (e) {
        return { ok: false, error: e }
      }
    },
  }
}

/** 设备状态：这台设备怎么显示（偏好 ＋ 折叠态）。 */
export interface DeviceState {
  prefs: Prefs
  /** 折叠态（块 id → 收起）。只记收起的，见 `FoldState` */
  folded: FoldState
  /**
   * **只收身体**（块 id → 收起）：与 `folded` 分开的第二层。
   *
   * 有身体的块（代码／查询）下面有两层东西，一颗位表达不了两个事实。
   * 与 `folded` 同一条口径：设备态、按块 id、不进库内容。
   */
  bodyFolded: FoldState
  /** 库编排格的冲突（输家版本）；随库面持久化、随库同步 */
  conflicts?: StateConflict[]
}

export type DeviceSaveResult = { ok: true } | { ok: false; error: unknown }

export interface DeviceStore {
  readonly kind: string
  /**
   * 读设备状态。**永远成功**：读不到／认不出／字节坏了都回落默认值
   * （偏好与折叠态都不是内容，没有「只读保护」的必要，也不该因为一格坏了就打不开 app）。
   */
  load: () => Promise<DeviceState>
  save: (state: DeviceState) => Promise<DeviceSaveResult>
  /** 等已在途的提交落盘（页面隐藏 / 关页前） */
  settle: () => Promise<void>
}

/**
 * `Change[]` 描述的是**库里的对象**（块／区间）。设备状态不在库里，
 * 所以这批改动诚实地报「库没有变化」——适配器本来也只看 `payload`。
 */
const NO_KB_CHANGE: Change[] = []

function readDevicePrefs(raw: string): Partial<Prefs> | undefined {
  try {
    const prefs: unknown = JSON.parse(raw)?.prefs
    return prefs && typeof prefs === 'object' ? prefs as Partial<Prefs> : undefined
  } catch {
    return undefined
  }
}

/** 兜底值：每次都给一份新的（`DEFAULT_PREFS` 里的 `dock` 是共享对象，直接返回会被调用方改坏） */
const defaultDevice = (): DeviceState => ({ prefs: normalizePrefs(undefined), folded: {}, bodyFolded: {}, conflicts: [] })

export function createDeviceStore(port: StoragePort, library?: LibrarySettingsPort): DeviceStore {
  let libraryBaseline: LibraryState | undefined
  let deviceBaseline: Partial<Prefs> | undefined
  const loaded = (state: DeviceState): DeviceState => {
    if (library) {
      libraryBaseline = JSON.parse(JSON.stringify(libraryStateOf(state))) as LibraryState
      deviceBaseline = structuredClone(devicePrefsOf(state.prefs))
    }
    return state
  }

  const commit = (value: DeviceState | { prefs: Partial<Prefs> }) => port.commit({
    ops: [], changes: NO_KB_CHANGE, payload: JSON.stringify(value), savedAt: Date.now(),
  })

  async function saveBytes(state: DeviceState): Promise<DeviceSaveResult> {
    if (!library) {
      return commit({ prefs: state.prefs, folded: state.folded, bodyFolded: state.bodyFolded, conflicts: state.conflicts ?? [] })
    }
    const base = deviceBaseline
    const next = structuredClone(devicePrefsOf(state.prefs))
    const changed = base && new Set(DEVICE_PREF_KEYS.filter(key => !sameValue(base[key], next[key])))
    const write = async (): Promise<DeviceSaveResult> => {
      if (!changed) return commit({ prefs: next })
      const current = await port.load?.()
      if (current?.status === 'storage-error') return { ok: false, error: current.error }
      if (!current) return commit({ prefs: next })
      if (!changed.size && current.status === 'ok') return { ok: true }
      const latest = current.status === 'ok' ? readDevicePrefs(current.raw) : defaultDevice().prefs
      const prefs = Object.fromEntries(DEVICE_PREF_KEYS.map(key => [
        key, changed.has(key) ? next[key] : latest?.[key],
      ]))
      // 不同库、不同标题的窗口共用设备键，只覆盖这一窗真正排过的方向。
      if (changed.has('subjectRelationOrders')) {
        const before = base?.subjectRelationOrders ?? {}
        const after = next.subjectRelationOrders ?? {}
        const orders = { ...latest?.subjectRelationOrders }
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (sameValue(before[key], after[key])) continue
          if (after[key]) orders[key] = after[key]
          else delete orders[key]
        }
        prefs.subjectRelationOrders = orders
      }
      return commit({ prefs })
    }
    try {
      const result = await (port.withWriteLock ? port.withWriteLock(write) : write())
      // 另一窗的值并未进入本窗内存；把合并结果当本窗基线会让下次保存反向覆盖它。
      if (result.ok) deviceBaseline = next
      return result
    } catch (error) {
      return { ok: false, error }
    }
  }

  /**
   * 串行队列：一次 save = 设备字节 + 库侧 settings 两段，第二段是 IPC。
   * `settle()` 必须等到整段（两段都过桥）才算数——只等 port 的队列会在
   * 第二段还没出门时就报「已落完」，关窗/刷新握手据此放行就会丢跟库走的几格
   * （折叠表、dock 布局……）。与库那条队列同一条口径（`createWorkspaceStore`）。
   */
  const queue = createSerialQueue()
  return {
    kind: port.kind,

    async load(): Promise<DeviceState> {
      const [r, libRaw] = await Promise.all([
        port.load?.(),
        library ? library.get(LIBRARY_STATE_KEY) : Promise.resolve(null),
      ])
      const parseLib = (): Partial<LibraryState> | null => {
        if (!libRaw) return null
        try {
          const parsed: unknown = JSON.parse(libRaw)
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Partial<LibraryState> : null
        } catch {
          return null
        }
      }
      // 设备状态只走 bytes 端口（localStorage）⇒ 只认 `raw`。
      // 空 / 别的后端留下 / 存储不可用：设备格回默认；有库面时库侧那几格照旧从库侧来。
      if (!library) {
        if (r === undefined || r.status !== 'ok' || !('raw' in r)) return defaultDevice()
        let value: unknown
        try {
          value = JSON.parse(r.raw)
        } catch {
          return defaultDevice()
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultDevice()
        // 形状兜底归 `normalizePrefs` / `normalizeFoldState`（缺字段补默认、坏键丢掉）；这里只挡住「整格不是对象」
        const { prefs, folded, bodyFolded, conflicts } = value as {
          prefs?: unknown
          folded?: unknown
          bodyFolded?: unknown
          conflicts?: unknown
        }
        const prefsRaw = prefs && typeof prefs === 'object' ? (prefs as Partial<Prefs>) : undefined
        return {
          prefs: normalizePrefs(prefsRaw),
          folded: normalizeFoldState(folded),
          bodyFolded: normalizeFoldState(bodyFolded),
          conflicts: normalizeStateConflicts(conflicts),
        }
      }
      const lib = parseLib()
      const prefsRaw = r?.status === 'ok' ? readDevicePrefs(r.raw) : defaultDevice().prefs
      // 有库面 ⇒ 那几格**只认库侧**（缺省为空/默认；设备键里被搬走的字段是孤儿，不捡）
      return loaded(mergeLibraryState(prefsRaw, lib))
    },

    async save(state: DeviceState): Promise<DeviceSaveResult> {
      const run = async (): Promise<DeviceSaveResult> => {
      const localLibrary = library ? libraryStateOf(state) : undefined
      const libraryRaw = localLibrary === undefined ? undefined : JSON.stringify(localLibrary)
      const libraryChanges =
        localLibrary === undefined || libraryBaseline === undefined
          ? undefined
          : JSON.stringify(changedLibraryStateCells(libraryBaseline, localLibrary))
      const r = await saveBytes(state)
      if (library) {
        // 库主语字段走库面；同一份主语表也保证设备字节里不再双写它们
        const lr = await library.set(LIBRARY_STATE_KEY, libraryRaw!, libraryChanges)
        if (!lr.ok) return { ok: false, error: lr.error }
        if (localLibrary !== undefined && libraryRaw !== undefined) {
          libraryBaseline = JSON.parse(libraryRaw) as LibraryState
        }
      }
      if (!r.ok) return { ok: false, error: r.error }
      return { ok: true }
      }
      return queue.run(run)
    },

    settle: async () => {
      await queue.settle()
      await port.settle()
    },
  }
}

