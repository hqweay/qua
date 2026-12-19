/**
 * 助手权限：本次助手会话只读/协作两态 + 单调修订号。
 *
 * 写授权不是布尔开关——`grant` 只在协作模式签发并绑定签发时的修订号。
 * 任何模式切换（含切回协作）都会推进修订号，旧提案、晚到响应和旧批准因此永久失效，
 * 应用层生成前与真正提交回调都用同一份判断，不能靠提示词或隐藏按钮代替。
 */
export type AssistantPermissionMode = 'read' | 'collab'
export type AssistantPromptKind = 'qa' | 'batch'
/** 协作模式下签发时的修订号；读模式不签发（null）。 */
export type AssistantWriteGrant = number

export interface AssistantPermissionState {
  readonly mode: AssistantPermissionMode
  readonly revision: number
}

export function defaultAssistantPermission(): AssistantPermissionState {
  return { mode: 'collab', revision: 0 }
}

/** 同模式重复选择不推进修订号；切换模式必推进。 */
export function assistantPermissionSwitch(
  state: AssistantPermissionState,
  mode: AssistantPermissionMode,
): AssistantPermissionState {
  return state.mode === mode ? state : { mode, revision: state.revision + 1 }
}

export function assistantPermissionRevision(state: AssistantPermissionState): number {
  return state.revision
}

/** 晚到响应拿请求开始时的修订号核对；期间任何模式切换都会让它过期。 */
export function assistantPermissionRevisionCurrent(state: AssistantPermissionState, revision: number): boolean {
  return state.revision === revision
}

/** 只读问答两模式都允许；批改提案生成前就要受模式限制。 */
export function assistantPermissionAllows(state: AssistantPermissionState, kind: AssistantPromptKind): boolean {
  return kind === 'qa' || state.mode === 'collab'
}

/** 仅协作模式签发写授权，并绑定当前修订号。 */
export function assistantPermissionGrant(state: AssistantPermissionState): AssistantWriteGrant | null {
  return state.mode === 'collab' ? state.revision : null
}

/** 撤回后即使切回协作，旧 grant 也因修订号不同而永久失效。 */
export function assistantPermissionGrantValid(
  state: AssistantPermissionState,
  grant: AssistantWriteGrant | null,
): boolean {
  return grant !== null && state.mode === 'collab' && state.revision === grant
}
