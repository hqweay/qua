/** 代码片段校验错误码 → 用户文案（统一出口；CSS/JS 码复用主题安全校验的文案） */
import { t, type MsgId } from './msg.ts'
import { themeIssueText } from './theme.ts'
import type { SnippetIssue, SnippetIssueCode } from '../snippets/snippet.ts'
import type { ThemeIssue } from '../theme/issues.ts'

const SNIPPET_ISSUE_MSG: Partial<Record<SnippetIssueCode, MsgId>> = {
  'snippet-type': 'ui.snippets.issue.type',
  'snippet-id': 'ui.snippets.issue.id',
  'snippet-name': 'ui.snippets.issue.name',
  'snippet-name-too-long': 'ui.snippets.issue.nameTooLong',
  'snippet-content': 'ui.snippets.issue.content',
  'snippet-enabled': 'ui.snippets.issue.enabled',
  'snippet-duplicate': 'ui.snippets.issue.duplicate',
  'snippet-count': 'ui.snippets.issue.count',
  'bundle-parse': 'ui.snippets.issue.bundleParse',
  'bundle-kind': 'ui.snippets.issue.bundleKind',
  'bundle-schema': 'ui.snippets.issue.bundleSchema',
  'bundle-snippets': 'ui.snippets.issue.bundleSnippets',
  'gist-id': 'ui.snippets.issue.gistId',
  'gist-parse': 'ui.snippets.issue.gistParse',
  'gist-files': 'ui.snippets.issue.gistFiles',
  'gist-too-large': 'ui.snippets.issue.gistTooLarge',
  'gist-empty': 'ui.snippets.issue.gistEmpty',
  'zip-parse': 'ui.snippets.issue.zipParse',
  'zip-path': 'ui.snippets.issue.zipPath',
  'zip-size': 'ui.snippets.issue.zipSize',
  'zip-no-json': 'ui.snippets.issue.zipNoJson',
}

export function snippetIssueText(issue: SnippetIssue): string {
  const key = SNIPPET_ISSUE_MSG[issue.code]
  if (key) return t(key)
  return themeIssueText(issue as ThemeIssue)
}
