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

/** JS/主题沙箱里允许写的 token：只允许语义层 `--ui-*`（基础色 `--c-*` 是私有的） */
export const THEME_TOKEN_RE = /^--ui-[a-z0-9][a-z0-9-]*$/
export const THEME_TOKEN_VALUE_MAX = 240

/** token 值的一格校验：不允许能闭合声明块/样式标签的字符，也不允许外链资源 */
export function themeTokenValueOk(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > THEME_TOKEN_VALUE_MAX) return false
  if (/[;{}<>\u0000\r\n]/.test(value)) return false
  if (/<\/style/i.test(value)) return false
  if (/\burl\s*\(/i.test(value) || /@import\b/i.test(value)) return false
  if (/\bexpression\s*\(/i.test(value) || /javascript\s*:/i.test(value)) return false
  return true
}

/** 一组 token 覆盖的校验：返回第一条不合格（给协议层报错）或 `null` */
export function invalidThemeTokens(tokens: unknown): string | null {
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return 'tokens shape'
  const entries = Object.entries(tokens as Record<string, unknown>)
  if (entries.length > 128) return 'too many tokens'
  for (const [name, value] of entries) {
    if (!THEME_TOKEN_RE.test(name)) return `token name ${name}`
    if (!themeTokenValueOk(value)) return `token value ${name}`
  }
  return null
}
