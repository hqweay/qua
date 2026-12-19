/**
 * **设备状态**的落盘：不进 KB、不参与同步。
 *
 * 归属判据一句话：**引用块 id 或指涉某个库布局的状态跟着库走；纯外观与设备能力留设备。**
 *
 *   · **跟库走**（dock 整格、折叠表、露面视图 `mountViews`、目录排序 `directorySorts`、日记栏 `journalMounts`、
 *     面板固定 `palettePins`）：它们的值全是块 id 或「这个库的槽里摆了什么」——留在
 *     设备键上，第二个库一开就会把 A 库的 id 指到 B 库的行上。它们住**库的 `settings`
 *     表**（`LIBRARY_STATE_KEY`，桌面宿主经库面读写；web 宿主是单库演示，没有第二个库，
 *     暂住设备键）。
 *   · **留设备**（主题、虚拟化、badge、段排列等）：这台机器怎么看，与哪个库无关。
 *
 * 设备键里被搬走的字段**不再被读**（读侧只认库侧那份）：不迁移、不清除，自然孤儿化。
 *
 * ⚠️ 与库共用同一个 `StoragePort` 契约（异步、批次、单写者）：
 *    适配器只认字节，不认识「这是库还是偏好」—— 所以这里**不碰 `localStorage`**，
 *    只把 JSON 交给端口（`arch-check [20]` 要求 `localStorage` 只出现在 `local-storage.ts`）。
 */
import type { FoldState } from '../model/model.ts'
import type { Change, CommitBatch, StoragePort } from './port.ts'
import { createSerialQueue } from './queue.ts'
import { normalizePrefs, type Prefs } from './prefs.ts'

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
  setSetting(key: string, value: string): Promise<unknown>
}

/** 库侧设置的端口（`createLibrarySettingsPort` 把宿主回复的形状折成这一份） */
export interface LibrarySettingsPort {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<{ ok: true } | { ok: false; error: unknown }>
}

/** 库侧那份 JSON 的形状：只装「跟库走」的几格 */
export interface LibraryState {
  dock: Prefs['dock']
  folded: FoldState
  /** 只收身体那一层（与 `folded` 并列的第二张表） */
  bodyFolded?: FoldState
  mountViews: Prefs['mountViews']
  /** 目录卡各面的排序键（视图配置，跟库走） */
  directorySorts: Prefs['directorySorts']
  /** 新建页默认模式（库级偏好：写文章的人在这个库第二次起不必重选） */
  pageMode?: Prefs['pageMode']
  journalMounts: Prefs['journalMounts']
  /** 命令面板固定（常用）的手动自动化 id；引用库对象，跟库走 */
  palettePins: Prefs['palettePins']
  /** 斜杠菜单显式加入的手动自动化 id；引用库对象，跟库走 */
  slashPins: Prefs['slashPins']
  /** 已保存筛选预设（条件引用库对象，跟库走） */
  filterPresets: Prefs['filterPresets']
  /** 保存的搜索（搜索词的库级书签，跟库走） */
  savedSearches: Prefs['savedSearches']
  /** 自动化投影的键位覆盖（身份带 automationId，引用库对象，跟库走） */
  keys: Prefs['libraryKeys']
  /** User-editable AI recipes and which of them show in the block menu (library-scoped). */
  aiRecipes: Prefs['aiRecipes']
  aiMenuRecipes: Prefs['aiMenuRecipes']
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
    async set(key, value) {
      try {
        const r = (await src.setSetting(key, value)) as { ok?: unknown; error?: unknown } | null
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

/** 兜底值：每次都给一份新的（`DEFAULT_PREFS` 里的 `dock` 是共享对象，直接返回会被调用方改坏） */
const defaultDevice = (): DeviceState => ({ prefs: normalizePrefs(undefined), folded: {}, bodyFolded: {} })

/**
 * 折叠表的归一：**只留 `true`**，其余一律丢掉。
 *
 * 与**库**的形状校验不同：那边判的是「这份字节还能不能打开」，一个坏键就判整库 corrupt；
 * 而设备状态没有「打不开」这种分支（偏好与折叠态都不该让人打不开 app）。
 * ⇒ 这里逐条丢弃：一个坏键不该连累整张表，缺省就是「全展开」。
 */
function normalizeFoldState(raw: unknown): FoldState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: FoldState = {}
  for (const [id, v] of Object.entries(raw)) {
    // `false` 与「不在表里」是同一件事的两种写法，留着就会出现「表里有它、但它是展开的」第三态
    if (v === true && id !== '') out[id] = true
  }
  return out
}

export function createDeviceStore(port: StoragePort, library?: LibrarySettingsPort): DeviceStore {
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
        const { prefs, folded, bodyFolded } = value as { prefs?: unknown; folded?: unknown; bodyFolded?: unknown }
        const prefsRaw = prefs && typeof prefs === 'object' ? (prefs as Partial<Prefs>) : undefined
        return {
          prefs: normalizePrefs(prefsRaw),
          folded: normalizeFoldState(folded),
          bodyFolded: normalizeFoldState(bodyFolded),
        }
      }
      const lib = parseLib()
      if (r === undefined || r.status !== 'ok' || !('raw' in r)) {
        return mergeLibraryState(defaultDevice().prefs, lib)
      }
      let value: unknown
      try {
        value = JSON.parse(r.raw)
      } catch {
        return mergeLibraryState(defaultDevice().prefs, lib)
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return mergeLibraryState(defaultDevice().prefs, lib)
      }
      const { prefs } = value as { prefs?: unknown }
      // 形状兜底归 `normalizePrefs` / `normalizeFoldState`（缺字段补默认、坏键丢掉）；这里只挡住「整格不是对象」
      const prefsRaw = prefs && typeof prefs === 'object' ? (prefs as Partial<Prefs>) : undefined
      // 有库面 ⇒ 那几格**只认库侧**（缺省为空/默认；设备键里被搬走的字段是孤儿，不捡）
      return mergeLibraryState(prefsRaw, lib)
    },

    async save(state: DeviceState): Promise<DeviceSaveResult> {
      const run = async (): Promise<DeviceSaveResult> => {
      const batch: CommitBatch = {
        // 设备偏好不是库内容：没有 op，如实报空（适配器只看 payload）
        ops: [],
        changes: NO_KB_CHANGE,
        payload: JSON.stringify({ prefs: state.prefs, folded: state.folded, bodyFolded: state.bodyFolded } satisfies DeviceState),
        savedAt: Date.now(),
      }
      const r = await port.commit(batch)
      if (library) {
        // 跟库走的几格写库侧：这份 JSON 是库 settings 的第一个消费者
        const libState: LibraryState = {
          dock: state.prefs.dock,
          folded: state.folded,
          bodyFolded: state.bodyFolded,
          mountViews: state.prefs.mountViews,
          directorySorts: state.prefs.directorySorts,
          pageMode: state.prefs.pageMode,
          journalMounts: state.prefs.journalMounts,
          palettePins: state.prefs.palettePins,
          slashPins: state.prefs.slashPins,
          filterPresets: state.prefs.filterPresets,
          savedSearches: state.prefs.savedSearches,
          keys: state.prefs.libraryKeys,
          aiRecipes: state.prefs.aiRecipes,
          aiMenuRecipes: state.prefs.aiMenuRecipes,
        }
        const lr = await library.set(LIBRARY_STATE_KEY, JSON.stringify(libState))
        if (!lr.ok) return { ok: false, error: lr.error }
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error }
      }
      return queue.run(run)
    },

    settle: async () => {
      await queue.settle()
      await port.settle()
    },
  }
}

/**
 * 有库面时的装载：那几格（dock／折叠／露面视图／日记栏／面板固定）**只**从库侧那份
 * JSON 来，缺省为空/默认（不捡设备键里的孤儿——那是别的库留下的，捡了就是把 A 库的 id
 * 指到 B 库）。设备格（主题等）照旧从设备字节来；形状兜底仍归
 * `normalizePrefs`／`normalizeFoldState`。
 */
function mergeLibraryState(prefsRaw: Partial<Prefs> | undefined, lib: Partial<LibraryState> | null): DeviceState {
  return {
    prefs: normalizePrefs({
      ...(prefsRaw ?? {}),
      dock: lib?.dock as Prefs['dock'] | undefined,
      mountViews: lib?.mountViews as Prefs['mountViews'] | undefined,
      directorySorts: lib?.directorySorts as Prefs['directorySorts'] | undefined,
      pageMode: lib?.pageMode as Prefs['pageMode'] | undefined,
      journalMounts: lib?.journalMounts as Prefs['journalMounts'] | undefined,
      palettePins: lib?.palettePins as Prefs['palettePins'] | undefined,
      slashPins: lib?.slashPins as Prefs['slashPins'] | undefined,
      filterPresets: lib?.filterPresets as Prefs['filterPresets'] | undefined,
      savedSearches: lib?.savedSearches as Prefs['savedSearches'] | undefined,
      libraryKeys: lib?.keys as Prefs['libraryKeys'] | undefined,
      aiRecipes: lib?.aiRecipes as Prefs['aiRecipes'] | undefined,
      aiMenuRecipes: lib?.aiMenuRecipes as Prefs['aiMenuRecipes'] | undefined,
    }, { desktop: true }),
    folded: normalizeFoldState(lib?.folded),
    bodyFolded: normalizeFoldState(lib?.bodyFolded),
  }
}
