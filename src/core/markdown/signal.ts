/**
 * 默认粘贴的块信号。仅靠缩进的提纲不能交给 Markdown，段落软换行会吞掉行界。
 * 判据看整篇占比（信号行 ≥15%、散文行 ≥70%、代码行 ≤40%），不看记号出现过没有——
 * 存在性计数在代码语料上误报四分之三；围栏成对单独成立。
 * 已知误判类：讲 Markdown 的文本，靠「以纯文本粘贴」逃生。
 */
import { fenceClosesLine, fenceOfLine } from './fence.ts'

/** 标题行：CommonMark 的 ATX 行首（至多三空格缩进，井号后必须有空白——`#tag` 不是标题） */
const HEADING_LINE = /^ {0,3}#{1,6}\s+\S/
/** 引文行：行首 `>`（其后可有可无空白） */
const QUOTE_LINE = /^ {0,3}>\s*\S/
/** 列表行：捕获行首缩进算层级；标记本身与 CommonMark 一致（`-` 后无空白不算，diff 的删除行由此出局） */
const LIST_LINE = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\S/

/** 代码运算符：出现即按代码行看待（代码占比与缩进短语排除共用） */
const CODE_OPS = /[=;{}<>|\\]|=>|->|::|\w+\(/
/** 代码／命令关键字打头：缩进行以这些词打头是代码块或命令块，不是大纲短语 */
const CODE_FIRST_WORDS: ReadonlySet<string> = new Set([
  // 语言关键字
  'return', 'import', 'from', 'def', 'class', 'if', 'else', 'elif', 'for', 'while',
  'with', 'pass', 'raise', 'yield', 'await', 'async', 'const', 'let', 'var', 'function',
  // shell 命令
  'sudo', 'apt', 'apt-get', 'brew', 'npm', 'pnpm', 'yarn', 'cd', 'mkdir', 'cp', 'mv', 'rm',
  'git', 'docker', 'kubectl', 'curl', 'wget', 'export', 'chmod', 'ssh', 'scp', 'tar', 'ln',
  'touch', 'cat', 'ls', 'grep', 'echo',
])

/** 代码行形：运算符、行尾块标点、关键字打头，或 `//`／`/*` 起头。三处共用这一份。 */
export function looksLikeCode(line: string): boolean {
  const t = line.trim()
  if (t.startsWith('//') || t.startsWith('/*')) return true
  if (CODE_OPS.test(t)) return true
  if (/[:{;]$/.test(t)) return true
  const first = t.split(/\s+/)[0]?.toLowerCase()
  return first !== undefined && CODE_FIRST_WORDS.has(first)
}

const CJK = /[㐀-鿿豈-﫿぀-ヿ]/u

/** 一行像不像散文：含 CJK 字符，或 ≥4 个英文单词且无运算符字符（代码行少有自然句） */
function looksProse(line: string): boolean {
  const t = line.trim()
  if (CJK.test(t)) return true
  const words = t.split(/\s+/).filter((w) => /[A-Za-z]{2,}/.test(w))
  return words.length >= 4 && !/[=;{}<>|\\]/.test(t)
}

/** 行首空白折算成层级：制表符按 4 格，2 格算一级（大纲的常见步长），不足一级是段首空格不算缩进 */
function indentLevelOf(line: string): number {
  const m = /^\s+/.exec(line)
  if (!m) return 0
  const width = [...m[0]].reduce((n, ch) => n + (ch === '\t' ? 4 : 1), 0)
  return Math.floor(width / 2)
}

interface SignalScan {
  fencePair: boolean
  headings: number
  quotes: number
  lists: number
  indentedPhrases: number
  /** 围栏之外的非空行总数（块注释行计入总数，只是不进信号／散文／行内三路） */
  totalLines: number
  codeLines: number
  proseLines: number
  /** 围栏之外、非块注释的非空行 */
  outsideLines: string[]
}

/**
 * 整段扫一遍：围栏内部的行不计信号（围栏里的 `#` 是代码内容不是标题）；
 * 块注释内部行整段按代码计（JSDoc 星号续行不冒充列表）。
 */
function scanSignalLines(text: string): SignalScan {
  const scan: SignalScan = {
    fencePair: false,
    headings: 0,
    quotes: 0,
    lists: 0,
    indentedPhrases: 0,
    totalLines: 0,
    codeLines: 0,
    proseLines: 0,
    outsideLines: [],
  }
  let open: Parameters<typeof fenceClosesLine>[1] | null = null
  let inBlockComment = false
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (open) {
      if (fenceClosesLine(raw, open)) {
        scan.fencePair = true
        open = null
      }
      continue
    }
    const fence = fenceOfLine(raw)
    if (fence) {
      open = fence
      continue
    }
    const line = raw.trimEnd()
    if (!line.trim()) continue
    const trimmed = line.trim()
    if (inBlockComment) {
      scan.totalLines++
      scan.codeLines++
      if (trimmed.includes('*/')) inBlockComment = false
      continue
    }
    if (trimmed.startsWith('/*')) {
      scan.totalLines++
      scan.codeLines++
      if (!trimmed.slice(2).includes('*/')) inBlockComment = true
      continue
    }
    scan.totalLines++
    if (looksProse(line)) scan.proseLines++
    // 已分类成信号行（标题／引文／列表）的行不再计代码行：引文行的 `>` 是记号不是运算符
    const isSignalLine = HEADING_LINE.test(line) || QUOTE_LINE.test(line) || LIST_LINE.test(line)
    if (!isSignalLine && looksLikeCode(line)) scan.codeLines++
    scan.outsideLines.push(line)
    if (HEADING_LINE.test(line)) {
      scan.headings++
      continue
    }
    if (QUOTE_LINE.test(line)) {
      scan.quotes++
      continue
    }
    if (LIST_LINE.test(line)) {
      scan.lists++
      continue
    }
    const level = indentLevelOf(line)
    if (level >= 1 && line.trim().length >= 2 && !looksLikeCode(line)) {
      scan.indentedPhrases++
    }
  }
  return scan
}

/**
 * 数学：`$…$` 是行内原子，`$$…$$` 独占一行是数学块。
 *
 * 先于代码行判据：`$E=mc^2$` 含 `=`，`looksLikeCode` 会把它当代码；
 * 但美元对是用户显式写下的数学边界，不能被「行里出现运算符」否掉。
 */
const MATH_INLINE = /(?<![\\$])\$(?!\$)[^$\n]+(?<!\\)\$(?!\$)/

/** 这一行是否含 `$…$` 行内公式（代码行判据的数学例外，导出给粘贴行内解析共用）。 */
export function hasMathInline(text: string): boolean {
  return MATH_INLINE.test(text)
}
const MATH_BLOCK = /^\s*\$\$[\s\S]*?\$\$\s*$/

/** Markdown 看语法与散文占比。纯缩进只交出候选，层级能否还原由大纲粘贴判定。 */
export function pasteDocumentSignal(text: string): 'markdown' | 'indent' | null {
  if (!text.trim()) return null
  // 一整段就是一块 `$$…$$`：这是块级公式，不是普通散文；交给 parseMarkdown 落数学块。
  if (MATH_BLOCK.test(text)) return 'markdown'
  const scan = scanSignalLines(text)
  if (scan.fencePair) return 'markdown'
  const n = scan.totalLines
  // 首行标题例外：标题位在全文开头是文档的声明（单行整段即标题位），代码载荷靠代码占比挡住。
  const first = scan.outsideLines[0]
  if (first && HEADING_LINE.test(first) && scan.codeLines / n <= 0.4 && (n === 1 || scan.proseLines >= 1)) return 'markdown'
  const marked = scan.headings + scan.quotes + scan.lists
  if (!marked) return scan.indentedPhrases >= 2 && !scan.codeLines ? 'indent' : null
  const signalLines = marked + scan.indentedPhrases
  if (signalLines < 3 || signalLines / n < 0.15 || scan.proseLines / n < 0.7 || scan.codeLines / n > 0.4) return null
  return 'markdown'
}

/**
 * 行内强记号：成对的加粗／删除线／行内代码／链接／斜体。内容不含定界符本身，
 * 扫描被界定在相邻定界符之间（惰性跨模式在星号成串载荷上是二次的）。
 * 单星乘法与蛇形命名由两侧空白／词界出局。
 */
const INLINE_STRONG: readonly RegExp[] = [
  /\*\*[^*\s](?:[^*]*[^*\s])?\*\*/,
  /~~[^~\s](?:[^~]*[^~\s])?~~/,
  // `==高亮==`：与块内解析同一条扩展记号（行内升档要认它，否则单行粘贴会被当字面）
  /==[^=\s](?:[^=]*[^=\s])?==/,
  /`[^`\n]+`/,
  /\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/,
  /\*[^*\s](?:[^*]*[^*\s])?\*/,
  /(?<![A-Za-z0-9_])_[^_\s](?:[^_]*[^_\s])?_(?![A-Za-z0-9_])/,
]

/**
 * 纯文本里是否存在行内 Markdown 记号的强信号（块判据不成立时的下一格路由）：
 * 逐行测——记号必须落在非代码行上，代码行里的反引号与星号是代码字符。
 * 逐行而不整段测还有一层：跨行内容不许把 JSDoc 这类相邻行拼成假记号对。
 */
export function markdownInlineSignal(text: string): boolean {
  if (!text.trim()) return false
  const { outsideLines } = scanSignalLines(text)
  return outsideLines.some(
    (l) =>
      // 数学式优先于代码行判据：`$E=mc^2$` 的 `=` 是公式的一部分，不是代码信号。
      MATH_INLINE.test(l) ||
      (!looksLikeCode(l) && INLINE_STRONG.some((re) => re.test(l))),
  )
}
