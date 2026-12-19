/**
 * 主题插件校验/安装的问题码（英文、可机检；用户文案在 msg 字典里按 `ui.theme.issue.*` 取）。
 *
 * 纯数据：这里只回答「哪里不合格」，不决定界面怎么说。
 */
export type ThemeIssueCode =
  | 'not-object'
  | 'schema'
  | 'id'
  | 'id-reserved'
  | 'plugin-duplicate'
  | 'name'
  | 'name-too-long'
  | 'variant'
  | 'version'
  | 'description'
  | 'description-too-long'
  | 'author'
  | 'author-too-long'
  | 'css-not-string'
  | 'js-not-string'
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
  | 'js-too-long'
  | 'js-nul'
  | 'js-unbalanced'
  | 'js-import'
  | 'manifest-missing'
  | 'manifest-json'
  | 'manifest-too-large'
  | 'plugin-read'
  | 'plugin-parse'
  | 'bundle-kind'
  | 'bundle-schema'
  | 'plugin-install-failed'
  | 'plugin-remove-failed'
  | 'not-found'

export interface ThemeIssue {
  code: ThemeIssueCode
  /** 附加事实（比如超长的实际长度、出问题的非法片段、宿主错误码）；不直接展示给用户 */
  detail?: string
}
