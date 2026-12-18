/**
 * **渲染层机器接口 dispatcher**：信封校验 → 白名单 → 幂等查存 → `Registry.invoke(via='api:http')`。
 *
 * 幂等归执行层（不是命令层）：同 `(库, clientId, key)` 同指纹重放上次回执、不重跑；
 * 同键异指纹回 `idempotency_conflict`。只存成功回执——失败不存，否则一次暂时失败
 * 会被重放成永久失败。窗口落设备偏好（`Prefs.apiIdempotency`，有界一百条）。
 *
 * 白名单两道：命名空间 `core.api/*` ＋ 声明带 `expose.http`——主进程那一半只认
 * 命名空间，这里再核声明，两处都过才放行（少任何一道都可能是第二入口）。
 */
import { journalId } from '../core/index.ts'
import type { InvokeResult } from '../core/commands/registry.ts'
import type { CommandDecl } from '../core/infra/ports.ts'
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

export interface ApiDispatcherDeps {
  invoke: (name: string, args: Record<string, unknown>, via: string) => InvokeResult
  decl: (name: string) => CommandDecl | undefined
  /** 当前库口径（幂等键的命名空间；权威在宿主，手里这份可能是缓存值） */
  libraryId: () => string
  idempotency: () => readonly ApiIdempotencyEntry[]
  saveIdempotency: (entries: ApiIdempotencyEntry[]) => void
  /** 进 invoke 前的装载（别名核定＋块装载；宿主注入，失败即整单失败） */
  prepare?: (args: Record<string, unknown>) => Promise<void>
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
 * 从参数里收集「进事务前要装好」的东西：别名（要核定归属）、日记日期（块 id 直算）、
 * ref 值位与 parent 的块 id（要装进工作集）。多收无害（核定已知的名字是 no-op），
 * 少收就是事务里见到 `unchecked`/未装载而整单失败。
 */
export function collectApiPrepare(args: Record<string, unknown>): { names: string[]; ids: string[] } {
  const names: string[] = []
  const ids: string[] = []
  const walk = (v: unknown, inProps: boolean): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, inProps)
      return
    }
    if (!isRecord(v)) return
    if (typeof v.alias === 'string' && v.alias !== '') names.push(v.alias)
    if (typeof v.name === 'string' && v.name !== '') names.push(v.name)
    if (typeof v.date === 'string' && IS_DATE.test(v.date)) ids.push(journalId(v.date))
    if (inProps && typeof v.id === 'string' && v.id !== '') ids.push(v.id)
    for (const [k, val] of Object.entries(v)) {
      // 裸字符串只有 `tags` 位读作名字（NameRef 简写）——那一格没有第二种读法
      if (k === 'tags' && Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && item !== '') names.push(item)
          else walk(item, inProps)
        }
        continue
      }
      walk(val, inProps || k === 'props')
    }
  }
  walk(args, false)
  if (typeof args.ownerTag === 'string' && args.ownerTag !== '') names.push(args.ownerTag)
  if (isRecord(args.ownerTag) && typeof args.ownerTag.id === 'string' && args.ownerTag.id !== '') ids.push(args.ownerTag.id)
  if (isRecord(args.parent) && typeof args.parent.id === 'string' && args.parent.id !== '') ids.push(args.parent.id)
  if (isRecord(args.block) && typeof args.block.id === 'string' && args.block.id !== '') ids.push(args.block.id)
  if (typeof args.automationId === 'string' && args.automationId !== '') ids.push(args.automationId)
  if (Array.isArray(args.targetIds)) {
    for (const id of args.targetIds) if (typeof id === 'string' && id !== '') ids.push(id)
  }
  return { names: [...new Set(names)], ids: [...new Set(ids)] }
}

export function createApiDispatcher(deps: ApiDispatcherDeps) {
  return async (env: unknown): Promise<ApiReply> => {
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

    const decl = deps.decl(command)
    if (!command.startsWith('core.api/') || !decl?.expose?.http) {
      return fail('forbidden', `command not exposed over http: ${command}`)
    }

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
        await deps.prepare(args)
      } catch (e) {
        return fail('prepare-failed', e instanceof Error ? e.message : String(e))
      }
    }

    const r = deps.invoke(command, args, 'api:http')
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
