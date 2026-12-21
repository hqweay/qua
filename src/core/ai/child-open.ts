/**
 * 打开子对话前核验原生续接绑定（纯逻辑、零 IO）。
 *
 * 原生续接只接受同时满足这些条件的候选：真实子会话 id（绝不是父原生 id 或工具调用 id）、
 * 与当前路由一致的 provider/实例、同一库、与同作用域父绑定一致的稳定 cwd、以及已证实的
 * 续接能力。任一条件不满足就返回 null，由调用方降级为带原任务/结果的本地继续。
 */
import {
  findNativeSessionBinding,
  isSafeNativeSessionId,
  nativeSessionOwnership,
  normalizeNativeSessionBinding,
  normalizeNativeSessionBindings,
  type AssistantNativeSessionBinding,
} from './native-sessions.ts'

export interface ChildOpenNativeRoute {
  provider: string
  providerInstance: string
  /** 自定义 ACP 的续接能力只能在主进程探测；派生候选（无已存绑定）不能自行声称可续接 */
  customAcp: boolean
}

export interface ChildOpenRowInput {
  id: string
  source: string
  childSessionId?: string
  provider?: string
  providerInstance?: string
  nativeSession?: AssistantNativeSessionBinding
}

export interface ChildOpenBindingInput {
  libraryId: string
  parentRecord: {
    id: string
    nativeSessions?: readonly AssistantNativeSessionBinding[]
  }
  sessions: readonly {
    id: string
    nativeSessions?: readonly AssistantNativeSessionBinding[]
  }[]
  row: ChildOpenRowInput
  native: ChildOpenNativeRoute | null
  excludeSessionId?: string
  now?: number
}

export function verifiedChildBindingForOpen(input: ChildOpenBindingInput): AssistantNativeSessionBinding | null {
  const libraryId = input.libraryId.trim()
  const native = input.native
  if (libraryId === '' || !native) return null
  if (input.row.id.trim() === '') return null
  const parentBindings = normalizeNativeSessionBindings(input.parentRecord.nativeSessions)
  let candidate: AssistantNativeSessionBinding | null = null
  let fromStoredBinding = false
  if (input.row.nativeSession !== undefined) {
    candidate = normalizeNativeSessionBinding(input.row.nativeSession)
    if (!candidate) return null
    fromStoredBinding = true
  } else {
    if (native.customAcp) return null
    const childSessionId = input.row.childSessionId
    if (!childSessionId || !isSafeNativeSessionId(childSessionId)) return null
    // 工具侧 id 不是原生子会话 id；只有明确真实子会话字段才可派生绑定。
    if (input.row.source === 'tool' && childSessionId === input.row.id) return null
    if (!input.row.provider || !input.row.providerInstance) return null
    if (input.row.provider !== native.provider || input.row.providerInstance !== native.providerInstance) return null
    const trusted = findNativeSessionBinding(parentBindings, {
      provider: input.row.provider,
      providerInstance: input.row.providerInstance,
      libraryId,
    })
    if (!trusted) return null
    candidate = normalizeNativeSessionBinding({
      provider: input.row.provider,
      providerInstance: input.row.providerInstance,
      libraryId,
      cwd: trusted.cwd,
      nativeId: childSessionId,
      updatedAt: input.now ?? Date.now(),
    })
    if (!candidate) return null
  }
  if (candidate.libraryId !== libraryId) return null
  if (candidate.provider !== native.provider || candidate.providerInstance !== native.providerInstance) return null
  const parentBinding = findNativeSessionBinding(parentBindings, {
    provider: candidate.provider,
    providerInstance: candidate.providerInstance,
    libraryId,
  })
  if (parentBinding && parentBinding.cwd !== candidate.cwd) return null
  if (!fromStoredBinding && (!parentBinding || parentBinding.cwd !== candidate.cwd)) return null
  // 绝不复用父对话已有的原生 ID；子会话必须有自己的真实子 ID。
  if (parentBindings.some(binding => binding.nativeId === candidate!.nativeId)) return null
  const others = input.excludeSessionId
    ? input.sessions.filter(session => session.id !== input.excludeSessionId)
    : input.sessions
  const ownership = nativeSessionOwnership(others, {
    provider: candidate.provider,
    providerInstance: candidate.providerInstance,
    nativeId: candidate.nativeId,
  })
  return ownership.kind === 'none' ? { ...candidate } : null
}
