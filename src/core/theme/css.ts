/**
 * 用户主题 CSS 的**静态校验**（纯函数，零 DOM）。
 *
 * 浏览器注入层还会用 `textContent` 写 `<style>`（不经 HTML 解析），这里是第一道闸：
 *   · 拒绝 `</style`（哪怕 DOM 写入安全，导出/分享的文本也不该带标签闭合序列）；
 *   · 拒绝 `@import`、外部 `url(...)`（只允许 `data:`），主题不联网；
 *   · 拒绝老式可执行 CSS（`expression(`／`behavior:`／`-moz-binding`／`javascript:`）；
 *   · 粗略检查花括号配平，给编辑器一个能就地显示的语法提示。
 *
 * 这只是「拒绝明确危险/明显坏掉的形状」，不是完整 CSS 解析器；浏览器仍会忽略坏声明。
 */
import type { ThemeIssue } from './issues.ts'

export const THEME_CSS_MAX = 200_000

/**
 * CSS 字符串/注释之外出现反斜杠转义：能拼出 `\75rl(...)` 这类转义后的 `url()` 或
 * `@\69mport` 绕过字面扫描。主题不需要标识符转义；字符串里的 `\2713` 等内容转义允许。
 */
function hasBareBackslash(src: string): boolean {
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]!
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) return false
      i = end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      while (i < n) {
        if (src[i] === '\\') {
          i += 2
          continue
        }
        if (src[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '\\') return true
    i++
  }
  return false
}

/** 剥掉 CSS 字符串字面量后再看引号外的结构 —— 返回 `{ ok, reason }`；只用于括号配平与引号闭合 */
function checkCssStructure(src: string): boolean {
  let i = 0
  const n = src.length
  let depth = 0
  while (i < n) {
    const ch = src[i]!
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) return false
      i = end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let closed = false
      while (i < n) {
        const c = src[i]!
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === quote) {
          closed = true
          i++
          break
        }
        if (c === '\n' || c === '\r') return false
        i++
      }
      if (!closed) return false
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth < 0) return false
    }
    i++
  }
  return depth === 0
}

/** 用户 CSS 的全部校验问题（空数组 ＝ 可以保存/注入） */
export function themeCssIssues(css: string): ThemeIssue[] {
  const issues: ThemeIssue[] = []
  if (css.length > THEME_CSS_MAX) {
    issues.push({ code: 'css-too-long', detail: String(css.length) })
  }
  if (css.includes('\u0000')) issues.push({ code: 'css-nul' })
  const lower = css.toLowerCase()
  if (lower.includes('</style')) issues.push({ code: 'css-style-close' })
  if (/@import\b/i.test(css)) issues.push({ code: 'css-at-import' })
  if (/\bexpression\s*\(/i.test(css)) issues.push({ code: 'css-expression' })
  if (/\bbehavior\s*:/i.test(css) || /-moz-binding\s*:/i.test(css)) issues.push({ code: 'css-behavior' })
  if (/javascript\s*:/i.test(css)) issues.push({ code: 'css-script-url' })
  let externalUrl = false
  for (const m of css.matchAll(/url\s*\(\s*(['"]?)([^'")]*)/gi)) {
    const value = (m[2] ?? '').trim().toLowerCase()
    if (!value.startsWith('data:')) {
      externalUrl = true
      break
    }
  }
  if (externalUrl) issues.push({ code: 'css-external-url' })
  if (hasBareBackslash(css)) issues.push({ code: 'css-escape' })
  if (!checkCssStructure(css)) issues.push({ code: 'css-unbalanced' })
  return issues
}

/**
 * 主题 CSS 里**拖慢整个软件的写法**（实测 44 行正文、桌面版）：
 *   · `var-animation`：`@keyframes` 里改 `--ui-*`。变量向下继承，每一帧都让整页重算样式，
 *     主线程占满、打字慢四倍、滚动帧数掉到三分之一 ⇒ 加载时直接摘掉（`tameThemeCss`）；
 *   · `endless-animation`：不停播的动画，静置也占一成多；
 *   · `blur`：毛玻璃／模糊，每次重画的代价翻倍。
 * 后两种不改写，只如实告诉用户。
 */
export type ThemeCssCost = 'var-animation' | 'endless-animation' | 'blur'

/** 从 `{` 起找到配对的 `}`（跳过注释与字符串）；不配平返回串尾 */
function blockEnd(src: string, open: number): number {
  let depth = 0
  let i = open
  while (i < src.length) {
    const ch = src[i]!
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) return src.length
      i = end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      i++
      while (i < src.length && src[i] !== ch) i += src[i] === '\\' ? 2 : 1
    } else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) return i + 1
    i++
  }
  return src.length
}

const KEYFRAMES_RE = /@(?:-webkit-)?keyframes\b[^{]*\{/gi
const VAR_DECL_RE = /(?<=[{;\s])--[\w-]+\s*:[^;}]*;?/g

/** 摘掉动画里对自定义变量的改写，其余原样；没有这种写法时返回同一个串 */
export function tameThemeCss(css: string): string {
  let out = ''
  let at = 0
  for (const m of css.matchAll(KEYFRAMES_RE)) {
    if (m.index < at) continue
    const open = m.index + m[0].length - 1
    const end = blockEnd(css, open)
    out += css.slice(at, open) + css.slice(open, end).replace(VAR_DECL_RE, '')
    at = end
  }
  return at === 0 ? css : out + css.slice(at)
}

export function themeCssCosts(css: string): ThemeCssCost[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: ThemeCssCost[] = []
  if (tameThemeCss(src) !== src) out.push('var-animation')
  if (/\banimation(?:-iteration-count)?\s*:[^;}]*\binfinite\b/i.test(src)) out.push('endless-animation')
  if (/\b(?:backdrop-)?filter\s*:[^;}]*\bblur\s*\(/i.test(src)) out.push('blur')
  return out
}

export const THEME_TOKEN_VALUE_MAX = 240

/** 要写进行内样式的一个变量值：不允许能闭合声明块/样式标签的字符，也不允许外链资源 */
export function themeTokenValueOk(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > THEME_TOKEN_VALUE_MAX) return false
  if (/[;{}<>\u0000\r\n]/.test(value)) return false
  if (/<\/style/i.test(value)) return false
  if (/\burl\s*\(/i.test(value) || /@import\b/i.test(value)) return false
  if (/\bexpression\s*\(/i.test(value) || /javascript\s*:/i.test(value)) return false
  return true
}
