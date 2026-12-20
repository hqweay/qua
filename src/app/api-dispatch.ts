/**
 * **渲染层机器网关**：信封校验 → 契约白名单 → 结构校验（schema 单一源）→ 幂等查存
 * → 按 schema 收集 prepare 引用 → `Registry.invoke(via='api:http')`。
 *
 * 幂等归执行层（不是命令层）：同 `(库, clientId, key)` 同指纹重放上次回执、不重跑；
 * 同键异指纹回 `idempotency_conflict`。只存成功回执——失败不存，否则一次暂时失败
 * 会被重放成永久失败。窗口落设备偏好（`Prefs.apiIdempotency`，有界一百条）。
 */
import { journalId } from '../core/index.ts'
import { apiCommandOp, type ApiCommandOp } from '../core/api/contract.ts'
import { collectApiRefs, validateApiArgs } from '../core/api/schema.ts'
import type { InvokeResult } from '../core/commands/registry.ts'
import type { ApiIdempotencyEntry } from '../core/storage/prefs.ts'

export interface ApiEnvelope {
  command: string
  args?: Record<string, unknown>
  clientId?: string
  idempotencyKey?: string
}

export type ApiReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

export interface ApiPrepareRefs {
  names: string[]
  ids: string[]
  /** `includeBacklinks` 的目标（id 或可解析别名），装配层据此补装引用索引 */
  backlinkTargets?: string[]
}

export interface ApiDispatcherDeps {
  /** `action`：应用内调用（CLI Agent 某轮）的撤销动作 id；外部调用缺省 */
  invoke: (name: string, args: Record<string, unknown>, via: string, action?: string) => InvokeResult
  /** 当前库口径（幂等键的命名空间；权威在宿主，手里这份可能是缓存值） */
  libraryId: () => string
  idempotency: () => readonly ApiIdempotencyEntry[]
  saveIdempotency: (entries: ApiIdempotencyEntry[]) => void
  /** 进 invoke 前的装载（别名核定＋块装载；引用由契约 schema 推出） */
  prepare?: (refs: ApiPrepareRefs, action?: string) => Promise<void> | void
}

const fail = (code: string, message: string): ApiReply => ({ ok: false, error: { code, message } })

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** 稳定序列化（键序无关）后做双种 FNV-1a 指纹：只判等，不需要密码学强度。 */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const keys = Object.keys(v).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(',')}}`
}

function fingerprint(command: string, args: Record<string, unknown>): string {
  const s = stableStringify({ command, args })
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ 0x5bd1e995
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16)}-${h2.toString(16)}-${s.length}`
}

const IS_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * 从参数里按契约 schema 收集「进事务前要装好」的引用：别名、块 id 与日记日期块 id。
 * 多收无害（核定已知的名字是 no-op），少收就是事务里见到 `unchecked`/未装载而整单失败。
 */
export function collectApiPrepare(command: string, args: Record<string, unknown>): ApiPrepareRefs {
  const op = apiCommandOp(command)
  return op ? prepareRefsFor(op, args) : { names: [], ids: [] }
}

function prepareRefsFor(op: ApiCommandOp, args: Record<string, unknown>): ApiPrepareRefs {
  const refs = collectApiRefs(op.input, args)
  const ids = [...new Set([
    ...refs.ids,
    ...refs.dates.filter((d) => IS_DATE.test(d)).map((d) => journalId(d)),
  ])]
  const wantsBacklinks = op.command === 'core.api/get-block' && args.includeBacklinks === true
  const backlinkTargets = wantsBacklinks ? [...new Set([...ids, ...refs.names])] : []
  return {
    names: refs.names,
    ids,
    ...(backlinkTargets.length > 0 ? { backlinkTargets } : {}),
  }
}

export function createApiDispatcher(deps: ApiDispatcherDeps) {
  /** 第二参 `action` 是该请求所属的应用内撤销动作（per-run token 的 runId）；外部调用无 */
  return async (env: unknown, action?: string): Promise<ApiReply> => {
    if (!isRecord(env)) return fail('bad-envelope', 'envelope must be an object')
    const command = env.command
    if (typeof command !== 'string' || command === '') return fail('bad-envelope', 'command is required')
    const args = env.args === undefined ? {} : env.args
    if (!isRecord(args)) return fail('bad-envelope', 'args must be an object')
    const clientId = typeof env.clientId === 'string' && env.clientId !== '' ? env.clientId : undefined
    const idempotencyKey =
      typeof env.idempotencyKey === 'string' && env.idempotencyKey !== '' ? env.idempotencyKey : undefined
    if (env.clientId !== undefined && clientId === undefined) return fail('bad-envelope', 'clientId must be a string')
    if (env.idempotencyKey !== undefined && idempotencyKey === undefined) {
      return fail('bad-envelope', 'idempotencyKey must be a string')
    }

    const op = apiCommandOp(command)
    if (!op || !op.expose.http) return fail('forbidden', `command not exposed over http: ${command}`)

    const issue = validateApiArgs(op.input, args)
    if (issue) return fail('bad-args', issue)

    const idemKey = clientId && idempotencyKey ? `${deps.libraryId()}\n${clientId}\n${idempotencyKey}` : undefined
    const fp = idemKey ? fingerprint(command, args) : undefined
    if (idemKey && fp) {
      const hit = deps.idempotency().find((e) => e.key === idemKey)
      if (hit) {
        if (hit.fp !== fp) return fail('idempotency_conflict', 'idempotency key reused with different arguments')
        return structuredClone(hit.reply) as ApiReply
      }
    }

    if (deps.prepare) {
      try {
        await deps.prepare(prepareRefsFor(op, args), action)
      } catch (e) {
        return fail('prepare-failed', e instanceof Error ? e.message : String(e))
      }
    }

    const r = deps.invoke(command, args, 'api:http', action)
    let reply: ApiReply
    if (!r.ok) {
      reply = fail('invoke-failed', r.error ?? 'invoke failed')
    } else if (isRecord(r.result) && typeof r.result.ok === 'boolean') {
      // 处理器回执形（`ApiCommandReply`）：成功剥 `ok` 进 result，失败原样透传错误码
      reply = r.result.ok
        ? { ok: true, result: (() => { const { ok: _ok, ...rest } = r.result as Record<string, unknown>; return rest })() }
        : (r.result as ApiReply)
    } else {
      reply = { ok: true, result: r.result ?? null }
    }

    if (idemKey && fp && reply.ok) {
      deps.saveIdempotency([
        ...deps.idempotency().filter((e) => e.key !== idemKey),
        { key: idemKey, fp, reply: structuredClone(reply), at: Date.now() },
      ].slice(-100))
    }
    return reply
  }
}
