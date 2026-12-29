/**
 * 自定义 ACP 实例的最小路由与原生续接身份（纯函数，零 IO）。
 *
 * 路由只按实例 id 精确命中：缺失/禁用/形状坏一律返回原因，不退回 OpenCode 或别的实例。
 * 身份字段与 native-sessions 的 provider / providerInstance 对齐，供续接分支直接复用。
 */
import {
  acpInstanceFingerprint,
  isAcpInstanceId,
  normalizeAcpInstance,
  type AcpCapabilities,
  type AcpRegistryInstance,
} from './acp-registry.ts'

/** native-sessions 里的提供方标识；实例维度由 providerInstance 区分 */
export const ACP_NATIVE_PROVIDER = 'acp'
export const ACP_CONFIG_MODEL = 'default'

function fnv1a(text: string, seed: number): number {
  let hash = seed >>> 0
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function instanceDigest(text: string): string {
  return [0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35]
    .map((seed) => fnv1a(text, seed).toString(16).padStart(8, '0'))
    .join('')
}

/** 生成的模型配置 id 必须满足现有 32-hex 配置形状；同实例 id 稳定、不同 id 区分 */
export function acpConfigId(instanceId: string): string {
  return instanceDigest(instanceId)
}

export interface AcpRouteIdentity {
  provider: typeof ACP_NATIVE_PROVIDER
  providerInstance: string
  instanceId: string
}

export function acpNativeProviderInstance(instance: AcpRegistryInstance): string | null {
  if (!isAcpInstanceId(instance.id)) return null
  const value = `${ACP_NATIVE_PROVIDER}:${instance.id}:${instanceDigest(acpInstanceFingerprint(instance))}`
  return value.length <= 200 ? value : null
}

export function acpRouteIdentity(instance: AcpRegistryInstance): AcpRouteIdentity | null {
  const providerInstance = acpNativeProviderInstance(instance)
  if (providerInstance === null) return null
  return { provider: ACP_NATIVE_PROVIDER, providerInstance, instanceId: instance.id }
}

export interface AcpResolvedRoute extends AcpRouteIdentity {
  name: string
  command: string
  args: readonly string[]
  configId: string
}

export type AcpRouteResolution =
  | { ok: true; route: AcpResolvedRoute }
  | { ok: false; reason: 'invalid' | 'missing' | 'disabled' }

/** 精确按 id 解析已启用实例；任何失败都显式返回，不找「下一可用」 */
export function resolveAcpRoute(
  instances: readonly AcpRegistryInstance[] | undefined,
  instanceId: unknown,
): AcpRouteResolution {
  if (!isAcpInstanceId(instanceId)) return { ok: false, reason: 'invalid' }
  const list = Array.isArray(instances) ? instances : []
  let found: AcpRegistryInstance | undefined
  for (const raw of list) {
    const instance = normalizeAcpInstance(raw)
    if (instance?.id === instanceId) {
      found = instance
      break
    }
  }
  if (!found) return { ok: false, reason: 'missing' }
  if (!found.enabled) return { ok: false, reason: 'disabled' }
  const identity = acpRouteIdentity(found)
  if (identity === null) return { ok: false, reason: 'invalid' }
  return {
    ok: true,
    route: {
      ...identity,
      name: found.name,
      command: found.command,
      args: [...found.args],
      configId: acpConfigId(found.id),
    },
  }
}

/** 续接策略只认真实探测到的候选能力；未声明 resume/load 就不声称可续接 */
export interface AcpNativeContinuation {
  canResume: boolean
  canLoad: boolean
  supported: boolean
}

export function acpNativeContinuation(capabilities: Pick<AcpCapabilities, 'sessions'>): AcpNativeContinuation {
  const canResume = capabilities.sessions.resume === true
  const canLoad = capabilities.sessions.load === true
  return { canResume, canLoad, supported: canResume || canLoad }
}

export interface AcpNativeSessionSupport extends AcpRouteIdentity {
  supportsNew: true
  supportsResume: boolean
  canResume: boolean
  canLoad: boolean
}

/** 对齐 NativeSessionSupport（provider / supportsNew / supportsResume）并保留分项策略 */
export function acpNativeSessionSupport(
  identity: AcpRouteIdentity,
  capabilities: Pick<AcpCapabilities, 'sessions'>,
): AcpNativeSessionSupport {
  const continuation = acpNativeContinuation(capabilities)
  return {
    provider: identity.provider,
    providerInstance: identity.providerInstance,
    instanceId: identity.instanceId,
    supportsNew: true,
    supportsResume: continuation.supported,
    canResume: continuation.canResume,
    canLoad: continuation.canLoad,
  }
}
