/**
 * 需同意档的整轮提案：写工具在草稿分叉上执行，结束时审阅、一次应用、一次撤销。
 *
 * `ProposalChangeRow` 只描述审阅面要显示的一行；应用与冲突判据住在装配层的
 * `ProposalBook`（`app/proposal.ts`），UI 与核心类型不碰写语义。
 */
export type ProposalChangeKind = 'create' | 'update' | 'delete' | 'move'

export interface ProposalChangeRow {
  id: string
  kind: ProposalChangeKind
  /** 块显示名（别名／正文首行／id 兜底） */
  label: string
  beforeText: string
  afterText: string
  /** 变更的属性／标签／别名等显示名 */
  fields: string[]
  /** 仅 move：来源／去向父块名（顶层为本地化文本） */
  moveFrom?: string
  moveTo?: string
}

export interface ProposalReview {
  runId: string
  rows: ProposalChangeRow[]
  count: number
}

/** 应用本轮提案的结果（装配层实现，助手面板消费）。 */
export type ProposalApplyResult =
  | { status: 'applied'; count: number; ids: string[]; undo: () => Promise<boolean> }
  | { status: 'conflict'; ids: string[] }
  | { status: 'failed' }

/** 助手面板与提案簿之间的窄口（main 注入）。 */
export interface ProposalBookApi {
  begin: (runId: string) => void
  seal: (runId: string) => ProposalReview | null
  discard: (runId: string) => void
  apply: (runId: string) => Promise<ProposalApplyResult>
}
