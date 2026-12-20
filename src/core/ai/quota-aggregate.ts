/**
 * **全部已配置提供商的额度汇总与读取调度**（纯逻辑；弹窗、单测共用）。
 *
 * 分组与去重：
 *   · 只有「已确认账户」（有真实窗口且带邮箱/工作区/凭据指纹身份）才按 `providerKey + 账户身份` 合并；
 *   · 同一确认账户的相同窗口（kind/id/scope/时长）去重并保留最新读取值；
 *   · 加载中、失败、无身份的结果不参与合并，避免跨号混合；
 *   · 当前选中模型所在配置的组排最前，其余按配置原顺序稳定排列。
 *
 * 读取队列限制并发、按配置去重（loading/queued 不重发），过期响应按请求令牌丢弃。
 */
import {
  makeUnavailableQuota,
  normalizeQuotaSnapshot,
  quotaAccountKey,
  sortQuotaWindows,
  type QuotaSnapshot,
  type QuotaWindow,
} from './quota.ts'

export interface QuotaProviderTarget {
  configId: string
  providerName: string
  /** 同服务商稳定标识（CLI Agent id / HTTP 规范化根地址）；不同 providerKey 不合并 */
  providerKey: string
  disabled?: boolean
}

export type QuotaLoadPhase = 'idle' | 'loading' | 'done'

export interface QuotaLoadEntry {
  phase: QuotaLoadPhase
  snapshot?: QuotaSnapshot
}

export interface QuotaAggregateEntry {
  target: QuotaProviderTarget
  phase: QuotaLoadPhase
  snapshot?: QuotaSnapshot
}

export interface QuotaAggregateGroup {
  key: string
  providerName: string
  providerKey: string
  configIds: readonly string[]
  current: boolean
  disabled: boolean
  phase: QuotaLoadPhase
  snapshot?: QuotaSnapshot
  windows: readonly QuotaWindow[]
  members: readonly QuotaAggregateEntry[]
}

function confirmedAccountGroupKey(providerKey: string, snapshot: QuotaSnapshot | undefined): string | null {
  if (!snapshot || snapshot.unavailable || snapshot.windows.length === 0) return null
  const identity = quotaAccountKey(snapshot)
  return identity === null ? null : `${providerKey}\u0000${identity}`
}

function mergedWindowKey(window: QuotaWindow): string {
  return `${window.kind}\u0000${window.id}\u0000${window.scope ?? ''}\u0000${window.windowDurationMins ?? ''}`
}

function mergeGroupWindows(snapshots: readonly QuotaSnapshot[]): QuotaWindow[] {
  const chosen = new Map<string, { window: QuotaWindow; at: number }>()
  for (const snapshot of snapshots) {
    const parsed = Date.parse(snapshot.checkedAt)
    const at = Number.isFinite(parsed) ? parsed : 0
    for (const window of snapshot.windows) {
      const key = mergedWindowKey(window)
      const existing = chosen.get(key)
      if (!existing || at > existing.at) chosen.set(key, { window, at })
    }
  }
  return sortQuotaWindows([...chosen.values()].map((item) => item.window))
}

interface DraftGroup {
  key: string
  firstIndex: number
  providerName: string
  providerKey: string
  configIds: string[]
  current: boolean
  disabled: boolean
  members: QuotaAggregateEntry[]
  doneSnapshots: QuotaSnapshot[]
}

export function aggregateQuotaGroups(
  entries: readonly QuotaAggregateEntry[],
  currentConfigId: string | null,
): QuotaAggregateGroup[] {
  const groups = new Map<string, DraftGroup>()
  entries.forEach((entry, index) => {
    const accountKey =
      entry.phase === 'done' ? confirmedAccountGroupKey(entry.target.providerKey, entry.snapshot) : null
    const key = accountKey === null ? `target:${entry.target.configId}` : `account:${accountKey}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        firstIndex: index,
        providerName: entry.target.providerName,
        providerKey: entry.target.providerKey,
        configIds: [],
        current: false,
        disabled: entry.target.disabled === true,
        members: [],
        doneSnapshots: [],
      }
      groups.set(key, group)
    } else if (entry.target.disabled !== true) {
      group.disabled = false
    }
    group.members.push(entry)
    group.configIds.push(entry.target.configId)
    if (currentConfigId !== null && entry.target.configId === currentConfigId) group.current = true
    if (entry.phase === 'done' && entry.snapshot) group.doneSnapshots.push(entry.snapshot)
  })

  const ordered = [...groups.values()].sort(
    (left, right) =>
      Number(right.current) - Number(left.current) ||
      left.firstIndex - right.firstIndex ||
      left.key.localeCompare(right.key),
  )

  return ordered.map((group): QuotaAggregateGroup => {
    const primary =
      group.doneSnapshots.find((snapshot) => !snapshot.unavailable && snapshot.windows.length > 0) ??
      group.doneSnapshots[0]
    const phase: QuotaLoadPhase = group.doneSnapshots.length > 0
      ? 'done'
      : group.members.some((member) => member.phase === 'loading')
        ? 'loading'
        : 'idle'
    return {
      key: group.key,
      providerName: group.providerName,
      providerKey: group.providerKey,
      configIds: group.configIds,
      current: group.current,
      disabled: group.disabled,
      phase,
      ...(primary ? { snapshot: primary } : {}),
      windows: mergeGroupWindows(group.doneSnapshots),
      members: group.members,
    }
  })
}

interface InternalEntry {
  phase: QuotaLoadPhase
  snapshot?: QuotaSnapshot
  token: number
}

export interface QuotaLoadQueueOptions {
  limit?: number
  load: (configId: string) => Promise<QuotaSnapshot> | QuotaSnapshot
  onChange?: (configId: string) => void
  now?: () => number
}

export class QuotaLoadQueue {
  private readonly limit: number
  private readonly load: QuotaLoadQueueOptions['load']
  private readonly onChange: ((configId: string) => void) | undefined
  private readonly now: () => number
  private order: string[] = []
  private readonly entries = new Map<string, InternalEntry>()
  private queue: string[] = []
  private readonly queued = new Set<string>()
  private active = 0
  private serial = 0
  private disposed = false

  constructor(options: QuotaLoadQueueOptions) {
    this.limit = Math.max(1, Math.floor(options.limit ?? 3))
    this.load = options.load
    this.onChange = options.onChange
    this.now = options.now ?? Date.now
  }

  targetIds(): readonly string[] {
    return this.order
  }

  setTargets(ids: readonly string[]): void {
    const next: string[] = []
    const seen = new Set<string>()
    for (const id of ids) {
      if (typeof id !== 'string' || id === '' || seen.has(id)) continue
      seen.add(id)
      next.push(id)
    }
    this.order = next
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) this.entries.delete(id)
    }
    this.queue = this.queue.filter((id) => seen.has(id))
    this.queued.clear()
    for (const id of this.queue) this.queued.add(id)
    for (const id of next) {
      if (!this.entries.has(id)) this.entries.set(id, { phase: 'idle', token: 0 })
    }
  }

  entry(configId: string): QuotaLoadEntry | undefined {
    const entry = this.entries.get(configId)
    if (!entry) return undefined
    return {
      phase: entry.phase,
      ...(entry.snapshot ? { snapshot: entry.snapshot } : {}),
    }
  }

  entriesFor(targets: readonly QuotaProviderTarget[]): QuotaAggregateEntry[] {
    return targets.flatMap((target) => {
      const entry = this.entries.get(target.configId)
      return entry
        ? [{
            target,
            phase: entry.phase,
            ...(entry.snapshot ? { snapshot: entry.snapshot } : {}),
          }]
        : []
    })
  }

  ensureLoaded(): void {
    if (this.disposed) return
    for (const id of this.order) {
      const entry = this.entries.get(id)
      if (entry?.phase === 'idle') this.enqueue(id)
    }
  }

  refreshAll(): void {
    if (this.disposed) return
    for (const id of this.order) {
      const entry = this.entries.get(id)
      if (!entry || entry.phase === 'loading' || this.queued.has(id)) continue
      this.enqueue(id)
    }
  }

  isLoading(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.phase === 'loading') return true
    }
    return false
  }

  dispose(): void {
    this.disposed = true
    this.queue = []
    this.queued.clear()
  }

  private enqueue(configId: string): void {
    const entry = this.entries.get(configId)
    if (!entry || entry.phase === 'loading' || this.queued.has(configId)) return
    entry.phase = 'loading'
    entry.snapshot = undefined
    entry.token = ++this.serial
    this.queue.push(configId)
    this.queued.add(configId)
    this.onChange?.(configId)
    this.pump()
  }

  private pump(): void {
    if (this.disposed) return
    while (this.active < this.limit && this.queue.length > 0) {
      const configId = this.queue.shift()!
      this.queued.delete(configId)
      const entry = this.entries.get(configId)
      if (!entry || entry.phase !== 'loading') continue
      const token = entry.token
      this.active += 1
      let pending: Promise<QuotaSnapshot>
      try {
        pending = Promise.resolve(this.load(configId))
      } catch {
        pending = Promise.reject(new Error('quota-load-failed'))
      }
      pending.then(
        (raw) => this.finish(configId, token, raw, false),
        () => this.finish(configId, token, null, true),
      )
    }
  }

  private finish(
    configId: string,
    token: number,
    raw: QuotaSnapshot | null,
    failed: boolean,
  ): void {
    this.active = Math.max(0, this.active - 1)
    if (this.disposed) return
    const entry = this.entries.get(configId)
    if (entry && entry.token === token && entry.phase === 'loading') {
      const checkedAt = new Date(this.now()).toISOString()
      const clean = failed ? null : normalizeQuotaSnapshot(raw)
      entry.snapshot =
        clean ?? makeUnavailableQuota(checkedAt, 'probeFailed', failed ? 'unexpected' : 'bad-response')
      entry.phase = 'done'
      this.onChange?.(configId)
    }
    this.pump()
  }
}
