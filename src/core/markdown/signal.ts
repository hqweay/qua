/**
 * **纯文本是不是一篇 Markdown 文档**：只回答路由问题（默认粘贴走结构化还是字面），
 * 不决定长成什么形状——成形永远归 `parseMarkdown` 一份，这里判错只会走错既有分支。
 *
 * ## 判据是文档级占比，不是行级存在性
 *
 * 按真实语料量过：单行 `- x`、单个 `#`、JSDoc 的星号行、缩进的代码行在代码载荷里
 * 到处都是——「出现 ≥3 行信号」在 30 行的代码窗口上误报四分之三。能把文档与代码
 * 分开的不是记号出没，是整篇的行形构成：文档以散文行（句子、短语）为主体、信号行
 * 占可观比例；代码以带运算符／关键字打头的行为主体。所以准入看占比三元组
 * （信号行比 ≥15%、散文行比 ≥70%、代码行比 ≤40%），围栏成对是唯一单独成立的信号
 * （代码载荷里整行围栏不成对）。弱信号（单个标题行、只有标题与段落的散文）留字面，
 * 显式命令（粘贴 Markdown）仍然管用。
 *
 * ## 代码行形是文档级否决信号
 *
 * 代码行带运算符、关键字打头或 `//`／`/*` 注释起头；块注释内部行整段按代码计
 * （JSDoc 的星号续行不许冒充列表进信号行）。缩进成树只数「短语行」——代码行不进
 * 这个计数，Python 的块缩进不会被读成大纲。
 *
 * ## 已知误判类
 *
 * 内容本身在讲 Markdown 的文本（教程、语法笔记）会被判为文档并结构化。
 * 这是唯一不可消灭的一类：它的字面形态靠「以纯文本粘贴」命令逃生，
 * 不靠把谓词硬化到误伤真文档。
 */
import { fenceClosesLine, fenceOfLine } from './fence.ts'

/** 标题行：CommonMark 的 ATX 行首（至多三空格缩进，井号后必须有空白——`#tag` 不是标题） */
const HEADING_LINE = /^ {0,3}#{1,6}\s+\S/
/** 引文行：行首 `>`（其后可有可无空白） */
const QUOTE_LINE = /^ {0,3}>\s*\S/
/** 列表行：捕获行首缩进算层级；标记本身与 CommonMark 一致（`-` 后无空白不算，diff 的删除行由此出局） */
const LIST_LINE = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+\S/

/** 代码运算符：出现即按代码行看待（只用于缩进短语行分类，不评价普通段落行） */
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

/**
 * 一行像不像代码：运算符、行尾块标点、关键字打头，或 `//`／`/*` 注释起头。
 * 三处共用同一份：文档级代码占比、缩进短语行的排除、行内渲染的逐行门（导出）。
 */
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
  /** 围栏之外的非空行总数（块注释行计入，只是不进信号／散文／行内三路） */
  totalLines: number
  /** 代码行计数（与信号分类独立数：同一行可以既是散文行又是标题行） */
  codeLines: number
  proseLines: number
  /** 围栏之外、非块注释的非空行（行内判据在这一批行上逐行数） */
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
 * 纯文本是否构成一篇 Markdown 文档（默认粘贴走结构化导入的路由判据）。
 *
 * 围栏成对本身即成立（代码载荷里整行围栏不成对）。其余看占比三元组：
 * 信号行（标题／引文／列表／缩进短语）≥3 行且占非空行 ≥15%、散文行 ≥70%、
 * 代码行 ≤40%。存在性计数在真实代码语料上误报过四分之三（见文件头注）——
 * 文档的签名是「以散文为主体、由记号组织」，不是「出现过记号」。
 */
export function markdownDocumentSignal(text: string): boolean {
  if (!text.trim()) return false
  const scan = scanSignalLines(text)
  if (scan.fencePair) return true
  const n = scan.totalLines
  if (n < 3) return false
  const signalLines = scan.headings + scan.quotes + scan.lists + scan.indentedPhrases
  return (
    signalLines >= 3 &&
    signalLines / n >= 0.15 &&
    scan.proseLines / n >= 0.7 &&
    scan.codeLines / n <= 0.4
  )
}

/**
 * 行内记号的强信号：成对的强记号（`**…**`、`~~…~~`、行内代码、Markdown 链接、
 * `*…*`、`_…_`）在粘贴时刻与块信号同理——整段在场、一步可逆。
 * 单 `*` 的乘法（`3 * 4`，记号后跟空白）与蛇形命名（`a_b_c`，下划线贴着词）不成对，
 * 由记号两侧的空白／词界判据出局。记号必须落在非代码行上：代码行里的反引号与星号
 * 是代码字符不是排版记号（块注释行整行按代码看待）。
 */
/**
 * 内容不含定界符本身（`[^*]`／`[^~]`／`[^_]`）：每次尝试的扫描被界定在相邻定界符之间，
 * 全程线性。早先的惰性跨行式（内容任意）在「星号成串又无有效闭合」的载荷上是二次的
 * （每处 `**` 起点扫到行尾——实测 80KB 病理输入 888ms），粘贴路径上是事故级延迟。
 */
const INLINE_STRONG: readonly RegExp[] = [
  /\*\*[^*\s](?:[^*]*[^*\s])?\*\*/,
  /~~[^~\s](?:[^~]*[^~\s])?~~/,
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
  return outsideLines.some((l) => !looksLikeCode(l) && INLINE_STRONG.some((re) => re.test(l)))
}
