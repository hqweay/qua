/**
 * 库宿主端口协议（主窗 / 机器接口 / 未来面共用）。
 *
 * 纯类型与常量，零 DOM、零 Node、零运行期依赖：渲染层、主进程与内核进程
 * 都只从这一份认识消息形状。宿主是每库唯一写者；面不再持有库的写路径。
 */
import type { Change, Op, TxOrigin } from '../kb/types.ts'
import type { UndoKind } from '../model/undo.ts'
import type { KernelShape } from './shape-stamp.ts'

export const KERNEL_PROTOCOL_VERSION = 1

export type KernelErrorCode =
  | 'bad-args'
  | 'bad-request'
  | 'unknown-method'
  | 'no-library'
  | 'host-unavailable'
  | 'apply-failed'
  | 'conflict'
  | 'shutdown'
  | 'timeout'
  | 'internal'

export interface KernelError {
  code: KernelErrorCode | string
  message: string
  retryable?: boolean
}

/** 一笔事务在宿主侧的撤销归属。面只声明意图，条目由宿主的账本记。 */
export type KernelUndo =
  | { mode: 'entry'; kind?: UndoKind; standalone?: boolean; sel?: unknown }
  | { mode: 'action'; action: string; sel?: unknown }
  | { mode: 'finish-edit'; action: string; block: string }
  | { mode: 'none' }

export interface KernelTxMeta {
  origin?: TxOrigin
  /** 只用于远端历史数据重放；不允许运行自动化或记录本地撤销。 */
  replay?: 'sync'
  undo?: KernelUndo
  /** 这只是这个动作的第一步/后续（仅诊断/审计）；分组由 undo.mode 决定 */
  action?: string
  purged?: readonly string[]
  replace?: boolean
  snapshotRoots?: readonly string[]
  snapshotAll?: boolean
  derived?: boolean
  ocr?: readonly { hash: string; text: string; rev: number }[]
  /** 面的乐观并发令牌（可选）：一次动作的标记，仅诊断 */
  intent?: string
}

export type KernelRequest =
  | { id: string; op: 'hello'; clientKind?: 'window' | 'api' | 'worker' }
  | { id: string; op: 'ping'; payload?: unknown }
  | { id: string; op: 'call'; method: string; args?: unknown[] }
  | { id: string; op: 'tx'; ops: readonly Op[]; meta?: KernelTxMeta }
  | { id: string; op: 'undo'; sel?: unknown }
  | { id: string; op: 'redo'; sel?: unknown }
  | { id: string; op: 'undo/action-finish'; action: string; kind?: UndoKind; at?: number; standalone?: boolean }
  | { id: string; op: 'undo/action-abort'; action: string }
  | { id: string; op: 'undo/device-record'; token: string; at?: number }
  | {
      id: string
      op: 'invoke'
      command: string
      args?: Record<string, unknown>
      via?: string
      origin?: TxOrigin
      action?: string
      undo?: 'entry' | 'action' | 'none'
    }
  | { id: string; op: 'api/invoke'; envelope: unknown; action?: string }
  | { id: string; op: 'api/asset-put'; bytes: ArrayBuffer; mime: string; name?: string }
  | { id: string; op: 'subscribe' }
  | { id: string; op: 'unsubscribe' }
  | { id: string; op: 'flush' }
  | { id: string; op: 'shutdown' }

export type KernelReply =
  | { type: 'reply'; id: string; ok: true; result?: unknown }
  | { type: 'reply'; id: string; ok: false; error: KernelError }

export type KernelEventName =
  | 'change'
  | 'invalidate'
  | 'automation-ai-hit'
  | 'proposal-request'
  | 'host-unavailable'

export interface KernelEventBody {
  'change': {
    rev: number
    ops: readonly Op[]
    changes: readonly Change[]
    origin?: TxOrigin
    action?: string
  }
  'invalidate': { topics: readonly string[] }
  'automation-ai-hit': { ruleId: string; recipeId: string; targetIds: readonly string[] }
  'proposal-request': { runId: string; automationId: string; targetIds: readonly string[] }
  'host-unavailable': { reason: string }
}

export type KernelEvent = {
  [K in KernelEventName]: {
    type: 'event'
    event: K
    clientId: string
    body: KernelEventBody[K]
  }
}[KernelEventName]

/** 宿主对一次事务请求的回执：rev 递增；extraOps 是宿主规则写出的、面还没见过的那部分。 */
export interface KernelTxResult {
  rev: number
  extraOps: readonly Op[]
  changes: readonly Change[]
  /** 宿主撤销是否收了条目（trail=none 或缺省不进撤销时为 false） */
  recorded: boolean
}

export interface KernelUndoResult {
  /** 宿主应用后的 op（面也要把它投影到自己的视口缓存） */
  ops: readonly Op[]
  /** 撤销条目的种类（用于面侧重画策略） */
  kind?: UndoKind
  /** 面先前随条目存下的选区（宿主不解释，只原样归还） */
  sel?: unknown
  /** 设备步的令牌（面侧按它执行本地闭包；库条目没有这一格） */
  deviceToken?: string
  rev: number
}

/** `hello` 成功后的库身份摘要 */
export interface KernelHelloResult {
  protocol: number
  libraryId: string
  dir: string
  name: string
  /** 这个内核认得哪些数据：必填，漏报会被界面当成旧内核（见 `shape-stamp.ts`） */
  shape: KernelShape
  restoreErrors?: string[]
}

export const KERNEL_BAD_REQUEST: KernelError = { code: 'bad-request', message: 'malformed kernel request' }
