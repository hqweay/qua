/**
 * 代码片段设置面板的能力契约（纯类型，零实现、零 DOM）。
 * `app/wiring/snippets.ts` 实现它，`ui/settings/snippets-panel.ts` 只消费它。
 */
import type { Snippet, SnippetIssue, SnippetType, SnippetTypeEnabled } from './snippet.ts'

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
}

export type SnippetMutationOutcome =
  | { ok: true; snippet: Snippet }
  | { ok: false; issues: SnippetIssue[] }

export interface SnippetImportOutcome {
  ok: boolean
  added?: number
  updated?: number
  issues?: SnippetIssue[]
}

export interface SnippetApi {
  snapshot(): SnippetSnapshot
  create(input: { name?: string; type: SnippetType; content?: string; enabled?: boolean }): SnippetMutationOutcome
  update(id: string, patch: { name?: string; content?: string; enabled?: boolean }): SnippetMutationOutcome
  duplicate(id: string): SnippetMutationOutcome
  remove(id: string): boolean
  setEnabled(id: string, enabled: boolean): boolean
  setTypeEnabled(type: SnippetType, enabled: boolean): boolean
  setJsTrust(id: string, trusted: boolean): boolean
  /** 导入 JSON 包：merge（同 id 覆盖）或 append（重生成冲突 id） */
  importBundle(text: string, mode?: 'merge' | 'append'): SnippetImportOutcome
  exportBundle(): string
  /** 编辑器实时预览 CSS（null 清除） */
  previewCss(css: string | null): void
  subscribe(cb: () => void): () => void
}
