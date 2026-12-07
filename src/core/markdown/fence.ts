/**
 * **围栏行**的判据：只回答「这一整行是不是一段围栏的开头／结尾」，不解析内容。
 *
 * 为什么单独成文件：粘贴解析与输入规则（打 ` ```js ` 按回车变身）必须认同一份形状。
 * 各写一份正则的话，一处的语言字符集迟早和另一处不同，于是同一个 ` ```c# `
 * 粘贴能进、打字不进（或反过来）。
 *
 * 字符集 `[\w+#.-]` 不是随手写的：`c++`、`c#`、`objective-c`、`asp.net` 这类语言名
 * 里真有这些字符。收紧一档就会把用户的 ` ```c# ` 变成「带垃圾的普通行」。
 */

/** 围栏行：可选缩进 ＋ 三个以上同类标记 ＋ 可选语言 ＋ 行尾空白 */
const FENCE_LINE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/

export interface FenceLine {
  /** 开围栏那一串标记（` ``` ` 或 `~~~`，长度可变） */
  mark: string
  /** 闭围栏至少要几个字符（与开围栏等长是 CommonMark 的下限，取等长最宽松） */
  min: number
  /** 语言记号原文（未归一：`JS` 与 `javascript` 在这里是两个值，归一在写侧） */
  lang?: string
}

/**
 * 这一整行是不是围栏开头。
 *
 * ⚠️ **只认整行**：` ` ```js 例子` ` 这种「围栏后面还跟着字」不是围栏——行内代码段
 * 与围栏的区别就在于占不占满整行。放宽成前缀匹配会让一段正文里的反引号被当成围栏
 * 的开头，把后面几行一起吞进去。
 */
export function fenceOfLine(line: string): FenceLine | null {
  const m = FENCE_LINE.exec(line)
  if (!m) return null
  const mark = m[1]!
  return {
    mark,
    min: mark.length,
    ...(m[2] ? { lang: m[2] } : {}),
  }
}

/** 闭围栏的判据：同一种标记、不短于开围栏、行内没有别的东西 */
export function fenceClosesLine(line: string, open: Pick<FenceLine, 'mark' | 'min'>): boolean {
  const ch = open.mark[0]!
  if (ch !== '`' && ch !== '~') return false
  return new RegExp(`^\\s*${ch === '`' ? '`' : '~'}{${open.min},}\\s*$`).test(line)
}
