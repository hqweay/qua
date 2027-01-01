/**
 * **mdast → Markdown 文本**：书写器只做这一件事。
 *
 * 用 `mdast-util-to-markdown` 而不是手拼字符串：转义、围栏长度、列表缩进、
 * 标记碰撞这些「看起来简单」的规则，手写版本一定会漏（现状就会把普通散文
 * 里的 `snake_case` 写成斜体）。规范书写器负责文法；映射表负责形状。
 *
 * 一个自定义 handler：**外链一律写成 `[文本](<地址>)`**（与旧出口逐字一致）。
 * 默认 handler 会把「文本＝地址」的链接写成自动链接 `<地址>`，改变复制出去的形状。
 */
import { defaultHandlers, toMarkdown, type Handlers, type Info, type Options, type State } from 'mdast-util-to-markdown'
import { gfmToMarkdown } from 'mdast-util-gfm'
import type { Code, Link, ListItem, Paragraph, Parents, Root } from 'mdast'
import type { MdRoot } from './decode.ts'
import type { MarkdownTextMode } from './map.ts'

function linkHandler(node: Link, _parent: Parents | undefined, state: State, info: Info): string {
  const exit = state.enter('link')
  // 外部链接沿用旧出口的 `<地址>` 形状；块内深链（qua://）旧出口本来就是裸地址
  const open = /^qua:\/\//.test(node.url) ? '' : '<'
  const close = open === '<' ? '>' : ''
  const subexit = state.enter('label')
  const label = state.containerPhrasing(node, { ...info, before: '[', after: `](${open}` })
  subexit()
  exit()
  let title = ''
  if (node.title) {
    const subexit = state.enter('titleQuote')
    title = ` "${state.safe(node.title, { ...info, before: ' ', after: '"' })}"`
    subexit()
  }
  return `[${label}](${open}${node.url}${close}${title})`
}

/**
 * 代码围栏的 info string（语言提示）在模型里是一整格 `_lang`，可能带空格、反斜杠、
 * 实体（`ruby startline=3`、`foo\+bar`）。规范书写器把空格编码成 `&#x20;`，第二遍
 * 读回来的语言就变了；这里原样写回，只负责挑一个不与内容冲突的围栏标记。
 */
function codeHandler(node: Code, _parent: Parents | undefined, state: State, info: Info): string {
  const raw = node.value || ''
  // info 是一整行：模型里可能存进换行（外部写入），围栏里只许单行
  const lang = (node.lang || '').replace(/[\r\n]+/g, ' ').trim()
  const marker = lang.includes('`') ? '~' : '`'
  const streak = Math.max(0, ...(raw.match(marker === '`' ? /`+/g : /~+/g) ?? []).map((run) => run.length))
  const sequence = marker.repeat(Math.max(3, streak + 1))
  const tracker = state.createTracker(info)
  const exit = state.enter('codeFenced')
  let value = tracker.move(sequence)
  if (lang !== '') value += tracker.move(lang)
  value += tracker.move('\n')
  if (raw !== '') value += tracker.move(raw + '\n')
  value += tracker.move(sequence)
  exit()
  return value
}

/** GFM 扩展认定的“待办项首段”：列表项里第一个非定义子节点是段落。 */
function firstParagraphOf(item: ListItem): Paragraph | undefined {
  for (const child of item.children) {
    if (child.type === 'paragraph') return child
    if (child.type !== 'definition') return undefined
  }
  return undefined
}

/**
 * GFM 的待办项段落把空内容补成 `' '` 再交给书写器，于是空待办成了 `- [ ] &#x20;`。
 * 复选框的 `[ ] ` 前缀由这里自己写：有内容照常写 `[x] ` + 段落，没内容只写记号。
 */
function paragraphHandler(node: Paragraph, parent: Parents | undefined, state: State, info: Info): string {
  const item = parent?.type === 'listItem' && typeof (parent as ListItem).checked === 'boolean' ? (parent as ListItem) : null
  if (!item || firstParagraphOf(item) !== node) return defaultHandlers.paragraph(node, parent, state, info)
  const box = item.checked ? '[x]' : '[ ]'
  if (node.children.length === 0) return box
  const tracker = state.createTracker(info)
  const open = box + ' '
  tracker.move(open)
  return open + defaultHandlers.paragraph(node, parent, state, { ...info, ...tracker.current() })
}

const HANDLERS: Partial<Handlers> = { link: linkHandler, code: codeHandler, paragraph: paragraphHandler }

/** raw 模式：文本 run 原样写回（`## 标题` 不再变成 `\\## 标题`） */
const RAW_HANDLERS: Partial<Handlers> = {
  ...HANDLERS,
  text: (node) => node.value,
}

const optionsFor = (tight: boolean, textMode: MarkdownTextMode = 'literal'): Options => ({
  bullet: '-',
  bulletOrdered: '.',
  emphasis: '*',
  strong: '*',
  fence: '`',
  fences: true,
  listItemIndent: 'one',
  rule: '-',
  ruleRepetition: 3,
  setext: false,
  handlers: textMode === 'raw' ? RAW_HANDLERS : HANDLERS,
  // 黄底的 == 由 html 节点写出，正文末尾的单个等号也可能与它拼成新记号。
  unsafe: [
    { character: '=', before: '=', inConstruct: 'phrasing' },
    { character: '=', after: '$', afterNode: 'html', inConstruct: 'phrasing' },
  ],
  extensions: [gfmToMarkdown()],
  // 紧凑档沿用旧出口的两处间距：分割线后不空行；页标题与描述相邻（`# 页\n描述`）
  join: tight
    ? [
        (left, right, parent) => {
          if (left.type === 'thematicBreak') return 0
          if (left.type === 'heading' && right.type === 'paragraph') return 0
          // 非 1 起的有序列表和空首项不能打断段落，单独的短横线还会把前段变成 Setext 标题。
          if (parent.type === 'blockquote' && left.type === 'paragraph' && right.type === 'list' && (right.start ?? 1) === 1) {
            const first = right.children[0]
            if (first && (typeof first.checked === 'boolean' || firstParagraphOf(first)?.children.length)) return 0
          }
          return undefined
        },
      ]
    : null,
})

/**
 * @param tight 紧凑排版（大纲）：分割线后不空行。松排版（文档）保留空行。
 */
export function encodeMdast(
  root: MdRoot,
  tight: boolean,
  opts?: { textMode?: MarkdownTextMode },
): string {
  // 封闭子集在结构上是 mdast 的 RootContent；一次边界断言，不散到每个节点
  const tree = root as unknown as Root
  return toMarkdown(tree, optionsFor(tight, opts?.textMode))
}
