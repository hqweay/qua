/**
 * 代码片段设置面板的能力契约（纯类型，零实现、零 DOM）。
 * `app/wiring/snippets.ts` 实现它，`ui/settings/snippets-panel.ts` 只消费它。
 */
import type { Snippet, SnippetGroup, SnippetIssue, SnippetSortMode, SnippetType, SnippetTypeEnabled } from './snippet.ts'

export interface SnippetRuntimeError {
  code: string
  detail?: string
}

export interface SnippetView extends Snippet {
  /** 当前内容的安全校验问题（合法为空数组） */
  issues: SnippetIssue[]
  /** JS 片段是否在本机被信任（按 id + 内容指纹） */
  jsTrusted: boolean
  jsStatus: 'off' | 'untrusted' | 'starting' | 'ready' | 'error'
  jsError?: SnippetRuntimeError
}

export interface SnippetSnapshot {
  snippets: SnippetView[]
  typeEnabled: SnippetTypeEnabled
  groups: SnippetGroup[]
  sort: SnippetSortMode
  collapsed: Record<string, true>
  backupCount: number
}

export type SnippetMutationOutcome =
  | { ok: true; snippet: Snippet }
  | { ok: false; issues: SnippetIssue[] }

export type SnippetImportMode = 'merge' | 'append' | 'overwrite'

export interface SnippetImportOptions {
  /** 导入的片段默认不信任其 JS：清掉这些 id 已有的本机信任记录 */
  revokeTrust?: boolean
}

export type SnippetImportOutcome = {
  ok: boolean
  added?: number
  updated?: number
  issues?: SnippetIssue[]
  /** 覆盖模式成功时新增的备份份数/是否有备份 */
  backup?: boolean
}

export type SnippetGroupOutcome =
  | { ok: true; group: SnippetGroup }
  | { ok: false; issues: SnippetIssue[] }

export interface SnippetApi {
  snapshot(): SnippetSnapshot
  create(input: { name?: string; type: SnippetType; content?: string; enabled?: boolean }): SnippetMutationOutcome
  update(id: string, patch: { name?: string; content?: string; enabled?: boolean }): SnippetMutationOutcome
  duplicate(id: string): SnippetMutationOutcome
  remove(id: string): boolean
  setEnabled(id: string, enabled: boolean): boolean
  setTypeEnabled(type: SnippetType, enabled: boolean): boolean
  setJsTrust(id: string, trusted: boolean): boolean
  createGroup(type: SnippetType, name?: string): SnippetGroupOutcome
  renameGroup(id: string, name: string): SnippetGroupOutcome
  removeGroup(id: string): boolean
  setGroupCollapsed(type: SnippetType, groupId: string | null, collapsed: boolean): boolean
  /** 移动片段到指定分组（null＝未分组）的指定下标；组内/跨组/未分组顺序均写回权威顺序 */
  moveSnippet(id: string, groupId: string | null, index: number): boolean
  /** 调整真实分组的先后顺序；index 为插入到当前数组的最终下标 */
  moveGroup(id: string, index: number): boolean
  setSort(mode: SnippetSortMode): boolean
  /** 导入 JSON 包：merge（同 id 覆盖）/ append（重生成冲突 id）/ overwrite（整表替换，先备份） */
  importBundle(text: string, mode?: SnippetImportMode, opts?: SnippetImportOptions): SnippetImportOutcome
  exportBundle(): string
  /** 覆盖前备份数量与时间（index 0 为最近一份） */
  listBackups(): { at: number; count: number }[]
  /** 恢复第 index 份备份（恢复后不保留 JS 信任） */
  restoreBackup(index: number): boolean
  /** 编辑器实时预览 CSS（null 清除） */
  previewCss(css: string | null): void
  /** 重新应用当前启用片段并刷新快照（浮窗刷新按钮） */
  refresh(): void
  subscribe(cb: () => void): () => void
}
