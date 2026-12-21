/**
 * 代码高亮的**唯一一份**：编辑器与读态共用同一个 `HighlightStyle`。
 *
 * token → **稳定 class**（`tok-*`）：不引 CM6 自动生成的混淆类——读态画 span 时用的
 * 是同一份表，两边的类名一致，颜色只在 `blocks.css` 写一处（值全走 `--ui-code-*`），
 * 点进编辑不跳色。没有 parser 的语言按纯文本画：那是同一投影的降级，不是第二套机制。
 */
import { HighlightStyle, type Language } from '@codemirror/language'
import { highlightTree, tags } from '@lezer/highlight'

export const codeHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], class: 'tok-kw' },
  { tag: [tags.string, tags.special(tags.string)], class: 'tok-str' },
  // 注释匹配**父 tag**：StreamLanguage 的 token 表把 legacy 的 `comment` 直接映到
  // tags.comment，只列 lineComment 等子 tag 会漏掉所有 legacy 语言的注释（实测踩过）
  { tag: tags.comment, class: 'tok-com' },
  { tag: [tags.number, tags.bool, tags.null], class: 'tok-num' },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName)], class: 'tok-fn' },
  { tag: [tags.typeName, tags.className, tags.namespace], class: 'tok-type' },
])

/** 语法色的 class 清单（blocks.css 的选择器与这份表逐项对应；测试钉两边不漏） */
export const CODE_TOKEN_CLASSES = ['tok-kw', 'tok-str', 'tok-com', 'tok-num', 'tok-fn', 'tok-type'] as const

/**
 * 同步整篇解析的长度上限：编辑器是惰性解析（多大都不卡打开），
 * 读态是一次算完——超长的代码按纯文本画，不为一张色卡把挂载卡住。
 */
export const CODE_HIGHLIGHT_MAX_CHARS = 50_000

export function shouldHighlight(text: string): boolean {
  return text !== '' && text.length <= CODE_HIGHLIGHT_MAX_CHARS
}

/** 读态要的最小 parser 面：`Language.parser`（native 与 StreamLanguage 都在此形上） */
export type CodeParser = Language['parser']

/** 一段语法色区间（`text` 的半开切片），class 来自稳定 `tok-*` 表。 */
export interface CodeSpan {
  from: number
  to: number
  cls: string
}

/**
 * 读态的语法 span 列表（纯函数，painter 与单测共用这一个答案）：
 * 按 `highlightTree` 的文档序给出非重叠的 token 区间与稳定 class。
 */
export function codeSpans(text: string, parser: CodeParser): CodeSpan[] {
  const tree = parser.parse(text)
  const spans: CodeSpan[] = []
  highlightTree(tree, [codeHighlightStyle], (from, to, cls) => spans.push({ from, to, cls }))
  return spans
}

/**
 * 把语法色画进读态容器：token 包 span，缝隙落回文本节点。
 * DOM 建树不用 innerHTML——源代码里的字一个都不该被当成标记解释。
 */
export function paintHighlightedCode(pre: HTMLElement, text: string, parser: CodeParser): void {
  pre.textContent = ''
  let pos = 0
  for (const { from, to, cls } of codeSpans(text, parser)) {
    if (from > pos) pre.appendChild(document.createTextNode(text.slice(pos, from)))
    const span = document.createElement('span')
    span.className = cls
    span.textContent = text.slice(from, to)
    pre.appendChild(span)
    pos = to
  }
  if (pos < text.length) pre.appendChild(document.createTextNode(text.slice(pos)))
}
