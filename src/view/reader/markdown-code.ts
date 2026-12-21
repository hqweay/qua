/**
 * Markdown 阅读面的代码块：**语言徽章判据 ＋ CSS Custom Highlight 着色**。
 *
 * 阅读器只负责收集代码块（Text 节点 ＋ 纯文本），语言识别/是否高亮/颜色
 * 全在这一处；着色用 `CSS.highlights`，不改代码文本节点，选区与摘录的源文
 * 映射仍指同一颗 Text。解析器按需加载（与写态共用 `loadCodeParser`）。
 */
import { canonicalLang, codeLangLabel, type CodeLang } from '../../core/infra/code-lang.ts'
import {
  CODE_TOKEN_CLASSES,
  codeSpans,
  shouldHighlight,
  type CodeParser,
  type CodeSpan,
} from '../editor/code-highlight.ts'
import { highlightApi } from './highlight.ts'

export interface MarkdownCodeMeta {
  lang: CodeLang
  /** 徽章文字；未写语言为空串 */
  label: string
  /** 是否画语言徽章（`plain` 不画） */
  showBadge: boolean
  /** 是否值得尝试语法高亮（未知语言归 plain；见 codeLangLabel 的「原文显示」） */
  highlight: boolean
}

export function markdownCodeMeta(rawLang: string): MarkdownCodeMeta {
  const raw = rawLang.trim()
  const lang = canonicalLang(raw)
  const label = raw === '' ? '' : codeLangLabel(raw)
  return {
    lang,
    label,
    showBadge: label !== '' && raw.toLowerCase() !== 'plain',
    highlight: lang !== 'plain',
  }
}

export interface MarkdownCodeBlock {
  lang: CodeLang
  text: string
  node: Text
}

const CODE_HIGHLIGHT_PREFIX = 'md-code-'
const CODE_TOKEN_NAME_SET: ReadonlySet<string> = new Set<string>(CODE_TOKEN_CLASSES)
/** 语法类名清单只在 editor/code-highlight.ts 有一份；这里只投影成 CSS highlight 名。 */
function highlightNameOf(cls: string): string | null {
  if (!CODE_TOKEN_NAME_SET.has(cls)) return null
  return `${CODE_HIGHLIGHT_PREFIX}${cls.slice('tok-'.length)}`
}
const CODE_HIGHLIGHT_NAMES = CODE_TOKEN_CLASSES.map((cls) => `${CODE_HIGHLIGHT_PREFIX}${cls.slice('tok-'.length)}`)

export interface MarkdownCodeHighlighter {
  paint(blocks: readonly MarkdownCodeBlock[]): void
  destroy(): void
}

export function createMarkdownCodeHighlighter(): MarkdownCodeHighlighter {
  const ranges = new Map<string, Range[]>()
  let generation = 0
  let destroyed = false

  const clear = (): void => {
    ranges.clear()
    const api = highlightApi(window)
    if (!api) return
    for (const name of CODE_HIGHLIGHT_NAMES) api.registry.delete(name)
  }

  const apply = (block: MarkdownCodeBlock, parser: CodeParser, gen: number): void => {
    const api = highlightApi(window)
    if (!api || destroyed || gen !== generation) return
    let spans: CodeSpan[]
    try {
      spans = codeSpans(block.text, parser)
    } catch {
      return
    }
    let touched = false
    for (const span of spans) {
      const name = highlightNameOf(span.cls)
      if (!name || span.to <= span.from || span.from < 0 || span.to > block.node.length) continue
      let list = ranges.get(name)
      if (!list) {
        list = []
        ranges.set(name, list)
      }
      const range = document.createRange()
      range.setStart(block.node, span.from)
      range.setEnd(block.node, span.to)
      list.push(range)
      touched = true
    }
    if (!touched) return
    for (const [name, list] of ranges) api.registry.set(name, new api.ctor(...list))
  }

  return {
    paint(blocks) {
      if (destroyed) return
      const gen = ++generation
      clear()
      if (blocks.length === 0 || !highlightApi(window)) return
      const eligible = blocks.filter((block) => shouldHighlight(block.text))
      if (eligible.length === 0) return
      void import('../editor/code-island.ts')
        .then(({ loadCodeParser }) => {
          if (destroyed || gen !== generation) return
          for (const block of eligible) {
            void loadCodeParser(block.lang)
              .then((parser) => {
                if (!parser) return
                apply(block, parser, gen)
              })
              .catch(() => {})
          }
        })
        .catch(() => {})
    },
    destroy() {
      destroyed = true
      generation++
      clear()
    },
  }
}
