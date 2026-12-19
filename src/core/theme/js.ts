/**
 * 用户主题 JS 的**静态校验**（纯函数，零 DOM）。
 *
 * 沙箱把用户脚本放进一个带影子参数的函数里运行；因此有两件事必须在宿主先检查：
 *   1. **括号配平**：脚本必须自己是完整的语句序列。若它带一个多余的 `}`，解析器会
 *      提前结束我们的包装函数、让剩下的代码落进外层作用域 —— 影子参数就失效了。
 *      这里用一个小词法扫描器（字符串/注释/模板/正则）确认括号不会逃出函数体。
 *   2. **禁止 `import` 关键字**：主题只提供 postMessage 受控 API，不提供动态模块装载
 *      （动态 import 会绕开词法影子、在模块作用域里接触全局对象）。
 *
 * 真正的权限边界是浏览器沙箱 Worker ＋ 无 `unsafe-eval` 的 CSP；这里挡的是语法级逃逸
 * 与明显不需要的能力，错误码由 UI 就地翻译。
 */
import type { ThemeIssue } from './issues.ts'

export const THEME_JS_MAX = 100_000

type Prev = 'start' | 'op' | 'value' | 'keyword' | 'dot'

/**
 * 这些关键字之后出现 `/` 才**肯定**是正则字面量（而不是除号）。
 * `of`／`await` 是上下文标识符（可作为普通标识符后接除号），不能放进来：
 * 扫描器宁可把 `/` 当除号（最多误判合法正则导致拒绝），也不能反方向把真代码的 `}` 当正则吞掉。
 */
const REGEX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'delete',
  'void',
  'typeof',
  'new',
  'in',
  'instanceof',
  'yield',
  'else',
  'do',
])

const LITERAL_KEYWORDS = new Set(['true', 'false', 'null', 'this', 'super'])

const isIdentStart = (ch: string): boolean => /[A-Za-z_$\u0080-\uFFFF]/.test(ch)
const isIdentPart = (ch: string): boolean => /[A-Za-z0-9_$\u0080-\uFFFF]/.test(ch)

export interface JsScanResult {
  balanced: boolean
  hasImport: boolean
}

/** 词法级扫描：只回答「括号是否自包含」与「有没有 import 关键字」 */
export function scanJsSource(source: string): JsScanResult {
  let i = 0
  const n = source.length
  let prev: Prev = 'start'
  let hasImport = false
  /** 期望的闭合符：`)` `]` `}`，模板表达式用 `tpl}` 区分 */
  const stack: string[] = []

  const fail = (): JsScanResult => ({ balanced: false, hasImport })

  /** 扫模板文本（`i` 在反引号后或 `}` 后）：`closed` ＝ 遇到后引号，`expr` ＝ 进入 `${}` */
  const scanTemplate = (): 'closed' | 'expr' | 'error' => {
    while (i < n) {
      const ch = source[i]!
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '`') {
        i++
        return 'closed'
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2
        stack.push('tpl}')
        prev = 'op'
        return 'expr'
      }
      i++
    }
    return 'error'
  }

  /** 扫正则字面量（`i` 在开头的 `/` 上）：失败返回 false */
  const scanRegex = (): boolean => {
    i++
    let inClass = false
    while (i < n) {
      const ch = source[i]!
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '\n' || ch === '\r') return false
      if (ch === '[') inClass = true
      else if (ch === ']') inClass = false
      else if (ch === '/' && !inClass) {
        i++
        while (i < n && /[a-z]/i.test(source[i]!)) i++
        return true
      }
      i++
    }
    return false
  }

  while (i < n) {
    const ch = source[i]!
    // 空白
    if (/\s/.test(ch)) {
      i++
      continue
    }
    // 行注释
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2)
      i = end < 0 ? n : end + 1
      continue
    }
    // 块注释
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end < 0) return fail()
      i = end + 2
      continue
    }
    // 字符串
    if (ch === '"' || ch === "'") {
      const quote = ch
      i++
      let closed = false
      while (i < n) {
        const c = source[i]!
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === quote) {
          closed = true
          i++
          break
        }
        if (c === '\n' || c === '\r') return fail()
        i++
      }
      if (!closed) return fail()
      prev = 'value'
      continue
    }
    // 模板字面量
    if (ch === '`') {
      i++
      const r = scanTemplate()
      if (r === 'error') return fail()
      if (r === 'closed') prev = 'value'
      // `${` 进入代码模式，栈里已有 `tpl}`，prev 由 scanTemplate 置为 op
      continue
    }
    // 正则 or 除号
    if (ch === '/') {
      const regexAllowed = prev === 'start' || prev === 'op' || prev === 'keyword'
      if (regexAllowed) {
        if (!scanRegex()) return fail()
        prev = 'value'
      } else {
        i++
        prev = 'op'
      }
      continue
    }
    // 标识符 / 关键字
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < n && isIdentPart(source[j]!)) j++
      const word = source.slice(i, j)
      i = j
      if (word === 'import' && prev !== 'dot') hasImport = true
      // `.return` 之类的属性名只是标识符，不享有关键字的后缀正则上下文
      if (prev === 'dot' || LITERAL_KEYWORDS.has(word)) prev = 'value'
      else if (REGEX_KEYWORDS.has(word)) prev = 'keyword'
      else prev = 'value'
      continue
    }
    // 数字
    if (/[0-9]/.test(ch)) {
      let j = i + 1
      while (j < n && /[0-9a-fA-FxXoObBn._]/.test(source[j]!)) j++
      i = j
      prev = 'value'
      continue
    }
    // 括号
    if (ch === '(') {
      stack.push(')')
      i++
      prev = 'op'
      continue
    }
    if (ch === '[') {
      stack.push(']')
      i++
      prev = 'op'
      continue
    }
    if (ch === '{') {
      stack.push('}')
      i++
      prev = 'op'
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const top = stack.pop()
      if (top === undefined) return fail()
      if (ch === '}') {
        if (top === 'tpl}') {
          i++
          const r = scanTemplate()
          if (r === 'error') return fail()
          if (r === 'closed') prev = 'value'
          continue
        }
        if (top !== '}') return fail()
      } else if (top !== ch) {
        return fail()
      }
      i++
      prev = 'value'
      continue
    }
    // 其余标点/运算符。`++`/`--` 之后 `/` 按解析器是除号（后缀自增），不能误判成正则。
    if (ch === '.') {
      prev = 'dot'
      i++
    } else if ((ch === '+' || ch === '-') && source[i + 1] === ch) {
      prev = 'value'
      i += 2
    } else {
      prev = 'op'
      i++
    }
  }
  return { balanced: stack.length === 0, hasImport }
}

/** 用户 JS 的校验问题（空数组 ＝ 可以保存/运行） */
export function themeJsIssues(js: string): ThemeIssue[] {
  const issues: ThemeIssue[] = []
  if (js.length > THEME_JS_MAX) issues.push({ code: 'js-too-long', detail: String(js.length) })
  if (js.includes('\u0000')) issues.push({ code: 'js-nul' })
  const scan = scanJsSource(js)
  if (!scan.balanced) issues.push({ code: 'js-unbalanced' })
  if (scan.hasImport) issues.push({ code: 'js-import' })
  return issues
}
