/**
 * **外部来源此刻是什么状态** —— 根（连接）与文件（引用）两层，主进程与渲染层共用一份。
 *
 * 状态是派生值，不落盘：根是否在线由 `stat` 现算，文件是否换版由 size/mtime 与
 * `_ref` 快照比。写进库会在 NAS 掉线时说谎，而说谎的那一格没有任何一层会报错。
 *
 * 为什么状态集合住 core：主进程的探测、渲染层的 `AssetView`、IPC 回信是同一件事的
 * 三个读者。各写一份枚举的典型症状是「主进程说 offline，界面画成 missing」——
 * 两边都看起来正常，只有用户看到的动作（重连还是重新链接）错了。
 */

/** 根（用户授权的挂载点/目录）此刻能不能用。 */
export type RootState = 'online' | 'offline' | 'unreadable'

/** 文件来源此刻的样子。`unknown`/`pending` 只属于渲染层（还没问／问着）。 */
export type SourceState =
  | 'unknown'
  | 'pending'
  | 'ready'
  | 'changed'
  | 'missing'
  | 'offline'
  | 'unreadable'

/** 探测能回答的状态（不会回答 `unknown`/`pending`）。 */
export type ProbedState = Exclude<SourceState, 'unknown' | 'pending'>

export interface SourceProbeResult {
  state: ProbedState
  /** 探测那一刻的实际版本；`changed` 时与快照不同 */
  size?: number
  mtime?: number
  mime?: string
}

export interface ExternalRootInfo {
  id: string
  label: string
  /** 本机绝对路径：只给本机 UI／详情看，不写进库 */
  path: string
  state: RootState
  /** 最近一次看到它在线（内存里的设备事实，重启后从下一次探测重新开始） */
  lastSeen?: number
}

/** `stat` 根失败时的归类：权限问题是「可修」，其余一律当「没连上」。 */
export function rootStateOfError(code: string | undefined): RootState {
  return code === 'EACCES' || code === 'EPERM' ? 'unreadable' : 'offline'
}

/**
 * 文件探测失败时的归类。
 *
 * `EIO` 与权限失败同归 `unreadable`：都是「文件在那里，这一下读不出来」，
 * 给用户的动作是重试，而不是去别处找一份新文件（那是 `missing`）。
 */
export function fileStateOfError(code: string | undefined): 'missing' | 'unreadable' | 'offline' {
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
  if (code === 'EACCES' || code === 'EPERM' || code === 'EIO') return 'unreadable'
  return 'offline'
}

/** 文件在、但版本与引用快照不同 ⇒ `changed`（仍可打开，只是要提示漂移）。 */
export function fileVersionState(
  snapshot: { size: number; mtime: number },
  actual: { size: number; mtime: number },
): 'ready' | 'changed' {
  return snapshot.size === actual.size && snapshot.mtime === actual.mtime ? 'ready' : 'changed'
}

const PROBED_STATES: readonly string[] = ['ready', 'changed', 'missing', 'offline', 'unreadable']
const ROOT_STATES: readonly string[] = ['online', 'offline', 'unreadable']

/** IPC 回信只信形状对的：坏形状当「不知道」，别把一个畸形值当状态画出来。 */
export function isSourceProbeResult(value: unknown): value is SourceProbeResult {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (typeof v.state !== 'string' || !PROBED_STATES.includes(v.state)) return false
  if (v.size !== undefined && (typeof v.size !== 'number' || !Number.isFinite(v.size))) return false
  if (v.mtime !== undefined && (typeof v.mtime !== 'number' || !Number.isFinite(v.mtime))) return false
  if (v.mime !== undefined && typeof v.mime !== 'string') return false
  return true
}

export function isExternalRootInfo(value: unknown): value is ExternalRootInfo {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.label === 'string' &&
    typeof v.path === 'string' &&
    typeof v.state === 'string' &&
    ROOT_STATES.includes(v.state) &&
    (v.lastSeen === undefined || typeof v.lastSeen === 'number')
  )
}
