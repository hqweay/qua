/** 代码片段共享 UI 状态：小浮窗、高级管理器共用同一分类/搜索词，避免两份状态。 */
import type { SnippetType } from '../../core/snippets/snippet.ts'

export interface SnippetsUiState {
  activeType: SnippetType
  query: string
  searchOpen: boolean
}

export function createSnippetsUiState(): SnippetsUiState {
  return { activeType: 'css', query: '', searchOpen: false }
}
