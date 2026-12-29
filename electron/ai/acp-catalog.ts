import type { AcpCatalogEntry, AcpCatalogResult } from '../../src/core/ai/acp-catalog.ts'
import type { Transport } from '../net/transport.ts'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'
const MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 2048
const REQUEST_TIMEOUT_MS = 8_000
const VERSION = /^\d+\.\d+\.\d+(?:-preview\.\d+)?$/
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CONTROL = /[\u0000-\u001f\u007f]/
const SAFE_ARG = /^[^\u0000-\u001f\u007f]{1,256}$/

type JsonObject = Record<string, unknown>

function objectOf(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const result = value.trim()
  return result.length > 0 && result.length <= max && !CONTROL.test(result) ? result : undefined
}

function platformTarget(): string | undefined {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : undefined
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : undefined
  if (!os || !arch) return undefined
  const musl = os === 'linux' && !objectOf(objectOf(process.report.getReport())?.header)?.glibcVersionRuntime
  return `${os}-${arch}${musl ? '-musl' : ''}`
}

function safeArgs(value: unknown): string[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 32) return undefined
  const args: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !SAFE_ARG.test(item) || item.trim() !== item) return undefined
    args.push(item)
  }
  return args
}

function localBinaryName(raw: unknown): string | undefined {
  const command = text(raw, 256)
  if (!command) return undefined
  const name = command.split(/[\\/]/).at(-1)
  return name && name !== '.' && name !== '..' && /^[A-Za-z0-9_.+-]+$/.test(name) ? name : undefined
}

function packageName(raw: unknown, kind: 'npx' | 'uvx'): string | undefined {
  const value = text(raw, 256)
  if (!value) return undefined
  if (kind === 'npx') {
    const match = /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(?:@\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?)?$/i.exec(value)
    if (!match) return undefined
    return value
  }
  return /^(?:[A-Za-z0-9][A-Za-z0-9._-]*)(?:==\d+\.\d+\.\d+(?:[A-Za-z0-9.+-]*)?)?$/.test(value) ? value : undefined
}

function sourceOf(raw: JsonObject, packageSpec: string): string {
  const repository = objectOf(raw.repository)
  const url = typeof raw.repository === 'string' ? raw.repository : repository?.url
  return typeof url === 'string' && /^https:\/\//i.test(url) && !CONTROL.test(url) && url.length <= 512
    ? url
    : packageSpec
}

function parseAgent(value: unknown, target: string): AcpCatalogEntry | undefined {
  const raw = objectOf(value)
  if (!raw) return undefined
  const id = text(raw.id, 80)
  const name = text(raw.name, 120)
  const version = text(raw.version, 64)
  const license = text(raw.license, 128)
  const distribution = objectOf(raw.distribution)
  if (!id || !ID.test(id) || !name || !version || !VERSION.test(version) || !license || !distribution) return undefined

  const binary = objectOf(distribution.binary)?.[target]
  if (binary !== undefined) {
    const spec = objectOf(binary)
    const command = localBinaryName(spec?.cmd)
    const args = safeArgs(spec?.args)
    if (!spec || !command || !args) return undefined
    return { id, name, version, source: sourceOf(raw, command), license, command, args, kind: 'binary' }
  }

  for (const kind of ['npx', 'uvx'] as const) {
    const spec = objectOf(distribution[kind])
    if (!spec) continue
    const packageSpec = packageName(spec.package, kind)
    const extraArgs = safeArgs(spec.args)
    if (!packageSpec || !extraArgs) return undefined
    if (kind === 'npx') {
      const hasPin = /@\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(packageSpec)
      if (hasPin && !packageSpec.endsWith(`@${version}`)) return undefined
      const resolved = hasPin ? packageSpec : `${packageSpec}@${version}`
      return { id, name, version, source: sourceOf(raw, resolved), license, command: 'npx', args: ['--offline', resolved, ...extraArgs], kind }
    }
    const hasPin = /==\d+\.\d+\.\d+(?:[A-Za-z0-9.+-]*)?$/.test(packageSpec)
    if (hasPin && packageSpec !== `${packageSpec.replace(/==.*$/, '')}==${version}`) return undefined
    const basePackage = packageSpec.replace(/==\d+\.\d+\.\d+(?:[A-Za-z0-9.+-]*)?$/, '')
    const pinned = `${basePackage}==${version}`
    return { id, name, version, source: sourceOf(raw, pinned), license, command: 'uvx', args: ['--offline', pinned, ...extraArgs], kind }
  }
  return undefined
}

async function readBounded(response: Response): Promise<string | undefined> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BYTES) return undefined
  if (!response.body) return undefined
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_BYTES) {
        await reader.cancel()
        return undefined
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const joined = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(joined)
  } catch {
    return undefined
  }
}

export async function loadAcpCatalog(http: Transport): Promise<AcpCatalogResult> {
  const target = platformTarget()
  if (!target) return { ok: false, reason: 'unsupported' }
  let response: Response
  try {
    response = await http(REGISTRY_URL, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    })
  } catch {
    return { ok: false, reason: 'network' }
  }
  if (!response.ok || response.redirected || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    return { ok: false, reason: 'bad-response' }
  }
  let body: string | undefined
  try {
    body = await readBounded(response)
  } catch {
    return { ok: false, reason: 'network' }
  }
  if (!body) return { ok: false, reason: 'bad-response' }
  let root: JsonObject | undefined
  try {
    root = objectOf(JSON.parse(body))
  } catch {
    return { ok: false, reason: 'bad-response' }
  }
  if (!root || root.version !== '1.0.0' || !Array.isArray(root.agents) || root.agents.length > MAX_ENTRIES) {
    return { ok: false, reason: 'bad-response' }
  }
  const entries: AcpCatalogEntry[] = []
  const seen = new Set<string>()
  for (const raw of root.agents) {
    const entry = parseAgent(raw, target)
    if (!entry) continue
    if (!seen.has(entry.id)) {
      seen.add(entry.id)
      entries.push(entry)
    }
  }
  return entries.length > 0 ? { ok: true, entries } : { ok: false, reason: 'unsupported' }
}
