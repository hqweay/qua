import { normalizeAcpInstance } from './acp-registry.ts'

export type AcpLaunchJsonResult =
  | { ok: true; name: string; command: string; args: string[] }
  | { ok: false; reason: 'invalid' | 'sensitive' | 'multiple' }
type FailureReason = Extract<AcpLaunchJsonResult, { ok: false }>['reason']

const MAX_INPUT = 32 * 1024
const SENSITIVE_FIELD = /(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|authorization|credential)/i
const SENSITIVE_ARG = /(?:^|\s|[?&])(?:--?)?(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|authorization|password|secret)(?:=|:|\s|$)|\bbearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@/i
const ALLOWED = new Set(['command', 'args', 'name', 'type', 'env'])

type JsonObject = Record<string, unknown>

function objectOf(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function hasSensitiveField(value: JsonObject): boolean {
  return Object.keys(value).some((key) => SENSITIVE_FIELD.test(key))
}

function fail(reason: FailureReason): AcpLaunchJsonResult {
  return { ok: false, reason }
}

export function parseAcpLaunchJson(text: string): AcpLaunchJsonResult {
  if (typeof text !== 'string' || text.length > MAX_INPUT || new TextEncoder().encode(text).byteLength > MAX_INPUT) return fail('invalid')

  let root: JsonObject | undefined
  try {
    root = objectOf(JSON.parse(text))
  } catch {
    return fail('invalid')
  }
  if (!root) return fail('invalid')

  let config = root
  let wrappedName: string | undefined
  if (Object.hasOwn(root, 'agent_servers')) {
    if (Object.keys(root).length !== 1) return fail(hasSensitiveField(root) ? 'sensitive' : 'invalid')
    const servers = objectOf(root.agent_servers)
    if (!servers) return fail('invalid')
    const names = Object.keys(servers)
    if (names.length > 1) return fail('multiple')
    if (names.length !== 1) return fail('invalid')
    wrappedName = names[0]
    config = objectOf(servers[wrappedName!]) ?? {}
    if (Object.keys(config).length === 0) return fail('invalid')
  }

  if (hasSensitiveField(config)) return fail('sensitive')
  if (Object.keys(config).some((key) => !ALLOWED.has(key))) return fail('invalid')
  if (Object.hasOwn(config, 'type') && config.type !== 'custom') return fail('invalid')
  if (Object.hasOwn(config, 'env')) {
    const env = objectOf(config.env)
    if (!env) return fail('invalid')
    if (Object.keys(env).length > 0) return fail('sensitive')
  }

  const { command, args } = config
  if (typeof command !== 'string' || /[\\/]$/.test(command)) return fail('invalid')
  const name = Object.hasOwn(config, 'name') ? config.name : wrappedName ?? command.split(/[\\/]/).at(-1)
  const normalized = normalizeAcpInstance({ id: 'launch-import', name, command, args })
  if (!normalized || normalized.command !== command || normalized.name !== name) return fail('invalid')
  if ([command, ...normalized.args].some(value => SENSITIVE_ARG.test(value))) return fail('sensitive')
  return { ok: true, name: normalized.name, command, args: normalized.args }
}
