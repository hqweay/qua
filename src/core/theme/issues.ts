/** 主题不合格的原因（稳定错误码；文案在 `infra/theme.ts`） */
export type ThemeIssueCode =
  | 'id'
  | 'name'
  | 'css-too-long'
  | 'css-nul'
  | 'css-style-close'
  | 'css-at-import'
  | 'css-external-url'
  | 'css-expression'
  | 'css-behavior'
  | 'css-script-url'
  | 'css-escape'
  | 'css-unbalanced'
  | 'file'
  | 'file-no-theme'
  | 'too-many'

export interface ThemeIssue {
  code: ThemeIssueCode
  /** 附加事实（超长的实际长度、非法片段）；不直接展示给用户 */
  detail?: string
}
