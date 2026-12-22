/**
 * 助手权限三档：只看笔记 / 需同意（默认）/ 自动档 + 单调修订号。
 *
 * 写只有两档：需同意（写工具先产出本轮提案，结束时人工审阅、一次应用）、自动档（直接写）。
 * 只看笔记是不写开关：所有写类能力（批改提案、写工具）都拒。
 *
 * 写授权不是布尔开关——`grant` 在可写模式签发并绑定签发时的修订号。
 * 任何模式切换都会推进修订号，旧提案、晚到响应和旧授权因此永久失效，
 * 应用层生成前与真正提交回调都用同一份判断，不能靠提示词或隐藏按钮代替。
 * 非 `read`/`full` 的旧权限值或未知值读入归一为需同意。
 */
export type AssistantPermissionMode = 'read' | 'approval' | 'full'
export type AssistantPromptKind = 'qa' | 'batch'
/** 可写模式下签发时的修订号；只读模式不签发（null）。 */
export type AssistantWriteGrant = number

export interface AssistantPermissionState {
  readonly mode: AssistantPermissionMode
  readonly revision: number
}

export const ASSISTANT_PERMISSION_MODES: readonly AssistantPermissionMode[] = ['read', 'approval', 'full']
export const DEFAULT_ASSISTANT_PERMISSION_MODE: AssistantPermissionMode = 'approval'

/** 非 `read`/`full` 的旧值或未知值统一回落到默认需同意。 */
export function normalizeAssistantPermissionMode(value: unknown): AssistantPermissionMode {
  if (value === 'read') return 'read'
  if (value === 'full') return 'full'
  return DEFAULT_ASSISTANT_PERMISSION_MODE
}

export function defaultAssistantPermission(): AssistantPermissionState {
  return { mode: DEFAULT_ASSISTANT_PERMISSION_MODE, revision: 0 }
}

/** 子对话可继承的权限上限：缺省 cap 按只读保守封顶，绝不升权。 */
export function childPermissionLimit(
  child: { permissionCap?: 'read' | 'write'; proposalCap?: boolean } | undefined,
): AssistantPermissionMode {
  if (!child) return 'full'
  if (child.permissionCap === 'write') return child.proposalCap === true ? 'approval' : 'full'
  return 'read'
}

export function clampChildPermission(
  mode: AssistantPermissionMode,
  child: { permissionCap?: 'read' | 'write'; proposalCap?: boolean } | undefined,
): AssistantPermissionMode {
  const cap = childPermissionLimit(child)
  if (cap === 'read') return 'read'
  if (cap === 'approval' && mode === 'full') return 'approval'
  return mode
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

/** 只读问答所有模式都允许；批改提案生成前在只读模式就要被拒。 */
export function assistantPermissionAllows(state: AssistantPermissionState, kind: AssistantPromptKind): boolean {
  return kind === 'qa' || state.mode !== 'read'
}

/** 可写模式（需同意／自动档）可签发写授权，并绑定当前修订号；只读模式不签发。 */
export function assistantPermissionGrant(state: AssistantPermissionState): AssistantWriteGrant | null {
  return state.mode === 'read' ? null : state.revision
}

/** 切到只读或修订号变化后，旧 grant 永久失效。 */
export function assistantPermissionGrantValid(
  state: AssistantPermissionState,
  grant: AssistantWriteGrant | null,
): boolean {
  return grant !== null && state.mode !== 'read' && state.revision === grant
}

/** 自由聊天/CLI 的 MCP 临时 token 作用域：只读 / 可写（需同意档的暂存由渲染层按 run 分派）。 */
export function assistantPermissionMcpScope(mode: AssistantPermissionMode): 'read' | 'write' {
  return mode === 'read' ? 'read' : 'write'
}

/** 写工具是否先产出本轮提案（需同意）：只有需同意档走暂存＋审阅，自动档直写。 */
export function assistantPermissionProposesWrites(mode: AssistantPermissionMode): boolean {
  return mode === 'approval'
}
