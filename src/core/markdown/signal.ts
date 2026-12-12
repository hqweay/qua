/**
 * **纯文本是不是一篇 Markdown 文档**：只回答路由问题（默认粘贴走结构化还是字面），
 * 不决定长成什么形状——成形永远归 `parseMarkdown` 一份，这里判错只会走错既有分支。
 *
 * ## 判据是文档级冗余归纳，不是行级猜测
 *
 * 单行 `- x` 可能是列表也可能是减号，单个 `#` 可能是标题也可能是注释；
 * 但同一语法被多行反复演示时，文档自己证明了它用的语法。准入因此只认
 * 「信号族计数」：围栏成对、标题／引文／列表成串、缩进成树（见下表），
 * 任一成立即判文档；弱信号（单个标题行、只有标题与段落的散文）留在字面，
 * 那种形状的显式档（粘贴 Markdown 命令）仍然管用。
 *
 * ## 代码行形是显式否决信号，不是调参
 *
 * Python 的 `#` 注释、shell 脚本、diff 都有与 Markdown 撞形的行首记号；
 * 区分不在记号本身，在记号之外的行：代码行带运算符或以关键字打头，
 * 文档行是短语。缩进成树只数「短语行」——代码行（运算符／关键字打头）
 * 不进这个计数，于是 Python 的块缩进不会被读成大纲。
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

/** 一行像不像代码（只喂缩进短语行的否决，不评价段落行——段落里出现括号、等号是常事） */
function looksLikeCode(line: string): boolean {
  const t = line.trim()
  if (CODE_OPS.test(t)) return true
  if (/[:{;]$/.test(t)) return true
  const first = t.split(/\s+/)[0]?.toLowerCase()
  return first !== undefined && CODE_FIRST_WORDS.has(first)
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
  listLevels: Set<number>
  indentedPhrases: number
  indentedLevels: Set<number>
  /** 围栏之外的非空行（行内判据在同一批行上数，不回头扫围栏内容） */
  outsideLines: string[]
}

/** 整段扫一遍：围栏内部的行不计信号（围栏里的 `#` 是代码内容不是标题）。 */
function scanSignalLines(text: string): SignalScan {
  const scan: SignalScan = {
    fencePair: false,
    headings: 0,
    quotes: 0,
    lists: 0,
    listLevels: new Set(),
    indentedPhrases: 0,
    indentedLevels: new Set(),
    outsideLines: [],
  }
  let open: Parameters<typeof fenceClosesLine>[1] | null = null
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
      scan.listLevels.add(indentLevelOf(line))
      continue
    }
    const level = indentLevelOf(line)
    if (level >= 1 && line.trim().length >= 2 && !looksLikeCode(line)) {
      scan.indentedPhrases++
      scan.indentedLevels.add(level)
    }
  }
  return scan
}

/**
 * 纯文本是否构成一篇 Markdown 文档（默认粘贴走结构化导入的路由判据）。
 *
 * 围栏成对本身即成立。其余准入（任一成立）：信号族 ≥2 且信号行 ≥3；列表行 ≥3；
 * 引文行 ≥3；缩进短语行 ≥3 且层级 ≥2（纯缩进大纲，无标记时它自己成树）。
 */
export function markdownDocumentSignal(text: string): boolean {
  if (!text.trim()) return false
  const scan = scanSignalLines(text)
  if (scan.fencePair) return true
  const families = [scan.headings > 0, scan.quotes > 0, scan.lists > 0, scan.indentedPhrases > 0].filter(Boolean).length
  const signalLines = scan.headings + scan.quotes + scan.lists + scan.indentedPhrases
  if (families >= 2 && signalLines >= 3) return true
  if (scan.lists >= 3) return true
  if (scan.quotes >= 3) return true
  if (scan.indentedPhrases >= 3 && scan.indentedLevels.size >= 2) return true
  return false
}

/**
 * 行内记号的强信号：成对的强记号（`**…**`、`~~…~~`、行内代码、Markdown 链接、
 * `*…*`、`_…_`）在粘贴时刻与块信号同理——整段在场、一步可逆。
 * 单 `*` 的乘法（`3 * 4`，记号后跟空白）与蛇形命名（`a_b_c`，下划线贴着词）不成对，
 * 由记号两侧的空白／词界判据出局。全行都是代码行形时否决：那段文本作为代码被复制，
 * 里面的反引号与星号是代码字符不是排版记号。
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

/** 纯文本里是否存在行内 Markdown 记号的强信号（块判据不成立时的下一格路由）。 */
export function markdownInlineSignal(text: string): boolean {
  if (!text.trim()) return false
  const { outsideLines } = scanSignalLines(text)
  if (outsideLines.length === 0) return false
  if (outsideLines.every((l) => looksLikeCode(l))) return false
  const body = outsideLines.join('\n')
  return INLINE_STRONG.some((re) => re.test(body))
}
