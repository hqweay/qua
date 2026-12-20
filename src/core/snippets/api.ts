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
}

export type SnippetMutationOutcome =
  | { ok: true; snippet: Snippet }
  | { ok: false; issues: SnippetIssue[] }

export type SnippetImportOutcome = {
  ok: boolean
  added?: number
  updated?: number
  issues?: SnippetIssue[]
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
  /** 导入 JSON 包：merge（同 id 覆盖）或 append（重生成冲突 id） */
  importBundle(text: string, mode?: 'merge' | 'append'): SnippetImportOutcome
  exportBundle(): string
  /** 编辑器实时预览 CSS（null 清除） */
  previewCss(css: string | null): void
  subscribe(cb: () => void): () => void
}
