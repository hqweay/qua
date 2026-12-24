/**
 * 外观排版的运行时落点：把设备偏好里的界面/文档字体与排版参数写到 body 的 CSS 变量上。
 * 界面字体/字号只改界面 token；文档变量挂在 body 的 `--doc-*-user` 上，由 blocks.css 只读进
 * 文档编辑区（`#editor` / `.dock-window-editor`），UI chrome 不读 `--doc-*`。
 * 资料库的文档另有一组 `--lib-*-user`，盖在 `--doc-*-user` 之上（编辑区带 `data-library` 时才读）。
 */
import type { Prefs } from '../../core/storage/prefs.ts'
import { docCodeFontStackOf, docFontStackOf, uiFontStackOf } from '../../core/infra/font-family.ts'

export type AppearancePrefs = Pick<
  Prefs,
  | 'uiFontFamily'
  | 'uiFontSize'
  | 'docFontFamily'
  | 'codeFontFamily'
  | 'docFallbackFont'
  | 'docFontSize'
  | 'docLineHeight'
  | 'docParaGap'
  | 'docShowInfo'
  | 'libraryDoc'
>

function px(n: number): string {
  return CSS.px(n).toString()
}

export function applyAppearancePrefs(p: AppearancePrefs): void {
  const body = document.body
  if (!body) return
  body.dataset.uiFontsize = p.uiFontSize
  const set = (name: string, value: string): void => {
    if (value === '') body.style.removeProperty(name)
    else body.style.setProperty(name, value)
  }
  set('--ui-font-body', uiFontStackOf(p.uiFontFamily))
  set('--doc-font-user', docFontStackOf(p.docFontFamily, p.docFallbackFont))
  set('--doc-code-font-user', docCodeFontStackOf(p.codeFontFamily, p.docFallbackFont))
  set('--doc-fs-user', p.docFontSize === 14.5 ? '' : px(p.docFontSize))
  set('--doc-lh-user', p.docLineHeight === 1.85 ? '' : String(p.docLineHeight))
  set('--doc-gap-user', p.docParaGap === 0 ? '' : px(p.docParaGap))
  // 资料库没单独设置时一个变量都不写：缺省就是跟着上面几行走
  const lib = p.libraryDoc
  set('--lib-font-user', lib.own ? docFontStackOf(lib.fontFamily, p.docFallbackFont) || 'var(--ui-font-system-stack)' : '')
  set('--lib-fs-user', lib.own ? px(lib.fontSize) : '')
  set('--lib-lh-user', lib.own ? String(lib.lineHeight) : '')
  set('--lib-gap-user', lib.own ? px(lib.paraGap) : '')
  body.dataset.libraryCards = lib.cards
}
