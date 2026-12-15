/**
 * **输入规则**：一行字刚好是一枚 markdown 记号时，它指的是哪一种块。
 *
 * 判据是纯字符串函数、零 DOM、零模型：调用方只问「这一行算不算一枚记号」，
 * 至于「什么时候问」（哪个按键、哪一刻）由编辑层决定。
 *
 * ## 为什么两个记号各有一个**完整性边界**，而不是统一「输入即变」
 *
 * `>` 的语法在**空格落下那一刻**就完整了——`> ` 之后无论写什么都还是这条引述。
 * 而围栏不同：` ``` ` 后面还可以跟语言（` ```js `），空格之后照样能继续补，
 * 只有按 Enter 才宣告「语言记号到此为止」。所以：
 *
 *   · `quoteMarkerOf` 由**空格**边界调用（空格被吃掉，光标进引述首行）；
 *   · `fenceMarkerOf` 由 **Enter** 边界调用（Enter 不再拆块，光标进代码岛）；
 *   · `immediateDividerMarkerOf` 由**逐字输入的第三笔**调用（这一笔被吃掉、
 *     光标落到新留的空块）；`dividerMarkerOf`（≥3）留作 Enter 兜底。
 *
 * 合成一个「敲完记号就变」的函数，会让 ` ``` ` 一敲完就变成代码块——用户再也没机会
 * 写语言。这不是实现细节，是记号本身的语法长度不同。
 *
 * ## 只认「整行」，不认「前缀」
 *
 * 两个判据都要求整行除了记号之外什么都没有。`> 引用一段话` 不是记号（那是**已经**
 * 写好的一条引述正文），` ```js 例子` 也不是围栏（行内代码段与围栏的分界就在占不占满整行）。
 * 放宽成前缀匹配会让散文里的 `>`、反引号把后面几行一起吞掉。
 *
 * ## 三种引述记号是同一个键
 *
 * `>` 是 ASCII；中文标点态下 `shift+.` 出的是 `》`，全角态下是 `＞`。用户不是想写
 * 「中文符号的引述」，是在**打不出 ASCII `>`**。三种收成同一个记号，模型里只有一种形状。
 */
import { fenceOfLine } from './fence.ts'

/** 引述记号：ASCII 半角、书名号、全角大于号 */
const QUOTE_MARKS: ReadonlySet<string> = new Set(['>', '》', '＞'])

/**
 * 这一行是不是**一枚完整的引述记号**（`>`／`》`／`＞`，前后可有空白）。
 *
 * 入参是整行的纯文本投影（`plainText` 的结果），不是光标前的一段。
 * 空白用 `trim` 判：不必区分半角与全角空格——两者落在记号外面都是空白。
 */
export function quoteMarkerOf(text: string): boolean {
  return QUOTE_MARKS.has(text.trim())
}

export interface FenceMarker {
  /** 围栏标记原文（ ` ``` ` 或 `~~~`，长度可变） */
  mark: string
  /** 语言记号原文（未归一；`JS` 与 `javascript` 在这里是两个值，归一在写侧） */
  lang?: string
}

/**
 * 这段子串是不是**一枚标题记号**（`#`～`######`，前后可有空白）。调用方决定传
 * 整行还是光标前子串（空格边界传后者，记号后的原文不在入参里）。
 *
 * 井号数只回答「这是一枚标题记号」以及用户**以为**的级别；真正的级别由位置派生
 * （标题祖先数），两者不一致时只提示、不落盘。
 */
export function headingMarkerOf(text: string): { hashes: number } | null {
  const t = text.trim()
  if (!/^#{1,6}$/.test(t)) return null
  return { hashes: t.length }
}

/**
 * **有序标记的字符归一**：全角数字、`.`／`)` 的全角形、句号 `。` 与顿号 → 半角。
 *
 * 与引述记号的三形合一同一条理：全角形不是用户想要的一种新语法，是中文输入法／
 * 全角态下打不出半角的同一记号。打字判据与粘贴解析共用这一份归一——同一件事
 * 在两条路径上必须认成同一件事（见 `decode.ts` 的行首归一）。
 */
const OL_CHAR_MAP: Readonly<Record<string, string>> = (() => {
  const m: Record<string, string> = { '．': '.', '。': '.', '）': ')', '、': '.' }
  for (let i = 0; i < 10; i++) m[String.fromCodePoint(0xff10 + i)] = String(i)
  return m
})()

export function normalizeOrderedMarkerChars(s: string): string {
  let out = ''
  for (const ch of s) out += OL_CHAR_MAP[ch] ?? ch
  return out
}

/**
 * 这段子串是不是**一枚列表记号**：数字（≤9 位，与 CommonMark 的上限同一条）＋ `.`／`)`
 * 是编号（半角/全角混写都认，先归一再判），`-`／`*`／`+` 是项目符号。入参同上，
 * 可为光标前子串。
 *
 * 起始数照写、不只认 `1`：粘贴路径从列表首项取起始数，打字认同一件事；
 * `_start` 只被段首项读，写在中间项上也被派生忽略，所以「任意数字」没有副作用。
 */
export function listMarkerOf(text: string): { style: 'ol'; start: number } | { style: 'ul' } | null {
  const t = normalizeOrderedMarkerChars(text.trim())
  if (t === '-' || t === '*' || t === '+') return { style: 'ul' }
  const m = /^(\d{1,9})[.)]$/.exec(t)
  return m ? { style: 'ol', start: Number(m[1]) } : null
}

/**
 * 这一行是不是**一段围栏的开头**（整行只有围栏 ＋ 可选语言）。
 *
 * 判据与粘贴解析共用 `fenceOfLine`：同一个 ` ```c# ` 在两条路径上必须认成同一件事，
 * 否则会出现「贴进来是代码块、打出来是普通行」。
 */
export function fenceMarkerOf(text: string): FenceMarker | null {
  const fence = fenceOfLine(text)
  if (!fence) return null
  return { mark: fence.mark, ...(fence.lang ? { lang: fence.lang } : {}) }
}

/**
 * 这一行是不是**一枚分割线记号**：整行只有三个及以上同一种 `-`／`*`／`_`。
 *
 * 这是 **Enter 兜底**的判据（≥3）：逐字打的路径上第三笔已被
 * `immediateDividerMarkerOf` 吃掉；整串一次到达的行（一次插入多字符、
 * 或更长的连写已在行里）靠这条在 Enter 时收口。
 *
 * 只认**整行**：`--- 一句话` 是散文里的连字符，不是分割线。带空格的 `- - -` 收不到——
 * 第一笔空格会被列表记号（`- `）先吃掉，那条规则在前，这里不另立一套。
 *
 * 三种字符与粘贴解析（markdown-it 的 `hr`）同一组：`---`／`***`／`___` 整行贴进来
 * 都落 `core/divider`，打出来也必须落同一个形状。
 */
export function dividerMarkerOf(text: string): boolean {
  return dividerRunLength(text) >= 3
}

/** 一段同种分割线字符连写的长度（trim 后不是连写 ⇒ 0）。两个边界共用这一份测量：
 *  Enter 兜底看 ≥3，逐字第三笔看恰好 3——字符集只在 DIVIDER_RUN 一处。 */
const DIVIDER_RUN = /^([-*_])\1*$/
function dividerRunLength(text: string): number {
  const t = text.trim()
  return DIVIDER_RUN.test(t) ? t.length : 0
}

/**
 * **逐字输入**时，敲完这一笔之后整行是不是恰好三枚同种分割线字符。
 *
 * 入参是「现有正文 + 这一笔」组成的**预期文本**（这一笔还没落进模型时
 * 就要判，所以不能拿模型里现成的 `--` 问）。恰好三笔：逐字打 `----`
 * 时第三笔已经转成分割线，第四笔落进新空块的行首——不再判它。
 */
export function immediateDividerMarkerOf(text: string): boolean {
  return dividerRunLength(text) === 3
}
