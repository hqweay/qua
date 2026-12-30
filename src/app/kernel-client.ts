/**
 * 渲染层的库宿主客户端：一条 `MessagePort` 到主进程 bridge，再由它连本库宿主 socket。
 *
 * 面不再有本地存储适配器与库写队列；读写都走这里：
 *   · 读面：`call(method, ...args)` 复用旧的回复形状（`LibraryClient` 不改）；
 *   · 写面：`tx(ops, meta)` 发事务意图，宿主是唯一权威/落盘者；
 *   · 撤销：`undo` / `redo` 由宿主账本执行，返回应投影到面侧的 op；
 *   · 订阅：宿主在提交成功后推 `change` / `invalidate` 事件。
 */
import type { Op, TxOrigin } from '../core/kb/types.ts'
import type {
  KernelEvent,
  KernelReply,
  KernelRequest,
  KernelTxResult,
  KernelUndoResult,
} from '../core/kernel/protocol.ts'
import type { LibraryBridge } from '../core/storage/ipc-adapter.ts'
import type { Workspace } from '../core/storage/shape.ts'

export interface KernelLinkLike {
  post(message: unknown): void
  onMessage(cb: (data: unknown) => void): void
  close(): void
}

export type KernelEventHandler = (event: KernelEvent) => void

export interface KernelClient {
  readonly link: KernelLinkLike
  request(message: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
  call(method: string, ...args: unknown[]): Promise<unknown>
  callLong(method: string, args: readonly unknown[], timeoutMs: number): Promise<unknown>
  /**
   * 整份替换与整库备份单独成方法：`call` 的参数没有类型，曾经多包一层数组，宿主回
   * 「参数不对」，「加入已有库／清空／重置」在桌面版一直失败而没有任何编译错误。
   */
  replaceWorkspace(ws: Workspace): Promise<{ status?: unknown; error?: unknown } | null>
  backupLibrary(label: string): Promise<{ status?: unknown; path?: unknown; error?: unknown } | null>
  tx(ops: readonly Op[], meta?: {
    origin?: TxOrigin
    replay?: 'sync'
    undo?: unknown
    purged?: readonly string[]
    replace?: boolean
    snapshotRoots?: readonly string[]
    snapshotAll?: boolean
    ocr?: readonly { hash: string; text: string; rev: number }[]
  }): Promise<KernelTxResult>
  undo(sel?: unknown): Promise<KernelUndoResult>
  redo(sel?: unknown): Promise<KernelUndoResult>
  /** `standalone: false` ＝ 连续编辑的一拍，交给宿主的合并窗口；缺省独占一步 */
  actionFinish(action: string, kind?: string, at?: number, standalone?: boolean): Promise<void>
  actionAbort(action: string): Promise<void>
  deviceRecord(token: string): Promise<void>
  invoke(command: string, args?: Record<string, unknown>, opts?: {
    via?: string
    origin?: TxOrigin
    action?: string
    undo?: 'entry' | 'action' | 'none'
  }): Promise<unknown>
  flush(): Promise<void>
  onEvent(cb: KernelEventHandler): () => void
  bridge: Partial<LibraryBridge> & {
    tx(ops: readonly Op[], meta?: unknown): Promise<KernelTxResult>
    onKernelEvent(cb: KernelEventHandler): () => void
  }
}

function errorShape(message: string): Record<string, unknown> {
  return { status: 'error', ok: false, error: message }
}

export function createKernelClient(link: KernelLinkLike): KernelClient {
  let seq = 0
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (reason: unknown) => void; timer: ReturnType<typeof setTimeout> }
  >()
  const listeners = new Set<KernelEventHandler>()

  link.onMessage((raw) => {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as KernelReply | KernelEvent
    if (msg.type === 'reply') {
      const hit = pending.get(msg.id)
      if (!hit) return
      pending.delete(msg.id)
      clearTimeout(hit.timer)
      if (msg.ok) hit.resolve(msg.result ?? null)
      else hit.reject(Object.assign(new Error(`${msg.error.code}: ${msg.error.message}`), { code: msg.error.code }))
      return
    }
    if (msg.type === 'event') {
      for (const cb of listeners) cb(msg)
    }
  })

  const nextId = (): string => `r${++seq}`

  const request = (message: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> => {
    const id = typeof message.id === 'string' ? message.id : nextId()
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('timeout: kernel did not reply'))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try {
        link.post({ ...message, id } as KernelRequest)
      } catch (e) {
        clearTimeout(timer)
        pending.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  const call = async (method: string, ...args: unknown[]): Promise<unknown> => {
    try {
      return await request({ op: 'call', method, args })
    } catch (e) {
      return errorShape(e instanceof Error ? e.message : String(e))
    }
  }
  const callLong = async (method: string, args: readonly unknown[], timeoutMs: number): Promise<unknown> => {
    try {
      return await request({ op: 'call', method, args: [...args] }, timeoutMs)
    } catch (e) {
      return errorShape(e instanceof Error ? e.message : String(e))
    }
  }

  // 面加入本库订阅：失败不阻塞启动（下一次请求仍会带准确错误）
  void request({ op: 'subscribe' }).catch(() => undefined)

  const client: KernelClient = {
    link,
    request,
    call,
    callLong,
    replaceWorkspace: (ws) => callLong('replaceWorkspace', [ws], 60_000) as ReturnType<KernelClient['replaceWorkspace']>,
    backupLibrary: (label) => callLong('backupLibrary', [label], 60_000) as ReturnType<KernelClient['backupLibrary']>,
    tx: (ops, meta = {}) =>
      request({ op: 'tx', ops, meta }, 30_000) as Promise<KernelTxResult>,
    undo: (sel) => request({ op: 'undo', ...(sel !== undefined ? { sel } : {}) }, 30_000) as Promise<KernelUndoResult>,
    redo: (sel) => request({ op: 'redo', ...(sel !== undefined ? { sel } : {}) }, 30_000) as Promise<KernelUndoResult>,
    actionFinish: async (action, kind, at, standalone) => {
      await request({
        op: 'undo/action-finish',
        action,
        ...(kind ? { kind } : {}),
        ...(at !== undefined ? { at } : {}),
        ...(standalone !== undefined ? { standalone } : {}),
      })
    },
    actionAbort: async (action) => {
      await request({ op: 'undo/action-abort', action })
    },
    deviceRecord: async (token) => {
      await request({ op: 'undo/device-record', token })
    },
    invoke: (command, args = {}, opts = {}) =>
      request({
        op: 'invoke',
        command,
        args,
        ...(opts.via ? { via: opts.via } : {}),
        ...(opts.origin ? { origin: opts.origin } : {}),
        ...(opts.action ? { action: opts.action } : {}),
        ...(opts.undo ? { undo: opts.undo } : {}),
      }, 30_000),
    flush: async () => {
      await request({ op: 'flush' })
    },
    onEvent: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    bridge: {} as KernelClient['bridge'],
  }

  const b = client.bridge as Record<string, unknown>
  const setCall = (name: string, method: string, mapArgs?: (...args: never[]) => unknown[]): void => {
    b[name] = (...args: unknown[]) => call(method, ...(mapArgs ? mapArgs(...(args as never[])) : args))
  }
  setCall('libraryInfo', 'libraryInfo')
  setCall('libraryLogicalId', 'libraryLogicalId')
  setCall('doc', 'doc')
  setCall('docWindow', 'docWindow')
  setCall('blocks', 'blocks')
  setCall('syncBlocks', 'syncBlocks')
  setCall('syncOrder', 'syncOrder')
  setCall('syncRoots', 'syncRoots')
  setCall('candidates', 'candidates')
  setCall('query', 'query')
  setCall('tree', 'tree')
  b.queryPage = (spec: unknown, ctx: unknown, after: unknown, limit: unknown) =>
    call('queryPage', spec, ctx, after, limit)
  setCall('catalog', 'catalog')
  setCall('aliasTargets', 'aliasTargets')
  setCall('identity', 'identity')
  setCall('ftsMap', 'ftsMap')
  setCall('dependents', 'dependents')
  setCall('mentions', 'mentions')
  setCall('roots', 'roots')
  setCall('relations', 'relations')
  setCall('indexRows', 'indexRows')
  setCall('indexFollowing', 'indexFollowing')
  setCall('indexChildren', 'indexChildren')
  setCall('indexRankTaken', 'indexRankTaken')
  setCall('search', 'search')
  setCall('getSetting', 'settings/get')
  setCall('setSetting', 'settings/set')
  setCall('backupLibrary', 'backupLibrary')
  setCall('assetIndex', 'assetIndex')
  setCall('assetRead', 'assetRead')
  setCall('assetPutByHash', 'assetPutByHash')
  setCall('assetPut', 'assetPut')
  setCall('assetPutPath', 'assetPutPath')
  setCall('assetDelete', 'assetDelete')
  setCall('assetOcrGap', 'assetOcrGap')
  setCall('assetOcrState', 'assetOcrState')
  setCall('assetOcrTexts', 'assetOcrTexts')
  setCall('assetRefBlocks', 'assetRefBlocks')
  b.tx = client.tx
  b.onKernelEvent = client.onEvent

  return client
}
