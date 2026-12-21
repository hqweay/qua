/**
 * **ParsedBlock → Block 森林**：markdown 解析结果的唯一构造者（模型层）。
 *
 * 粘贴（`view/editor/clipboard-ops`）与机器接口插入共用这一份——「解析出的树长成
 * 什么块」只有一份答案，两处各拼一遍迟早会在引文／围栏／引用记号上分叉。
 * 落点与撤销语义仍归调用方：这里只产出还没进树的块森林（引文行已是首个子块）。
 *
 * 引用目标的解析经注入的 `find`：找不到（或已删）⇒ `((id))` 原样留作文字，
 * 与粘贴的既有降级同形；`annoQuote` 给了才带锚文本（粘贴路径从索引现取）。
 */
import { blockLabel, refTokensIn } from '../relations/ref.ts'
import { externalUrlSpans } from '../relations/link.ts'
import { ASSET_TYPE, CODE_TYPE, DIVIDER_TYPE, MATH_TYPE, QUOTE_TYPE, setBlockType } from '../model/types.ts'
import { normalizeStoredLang } from '../infra/code-lang.ts'
import { mathRunOf, normalizeRuns, textRuns, type Marks, type Run } from '../model/runs.ts'
import {
  ACTIVE_VIEW_PROP,
  CODE_TEXT_PROP,
  MATH_TEXT_PROP,
  DEFAULT_BLOCK_TYPE,
  LANG_PROP,
  START_PROP,
  STYLE_PROP,
  VIEWS_PROP,
  isDeleted,
  mkBlock,
  writeAssetSource,
  type Block,
} from '../model/model.ts'
import { mkViewId } from '../views/view.ts'
import { uuidv7Hex } from '../model/ids.ts'
import { OWN_PROPS_PROP, TODO_CHECK_PROP_ID, setChecklistState } from '../props/props.ts'
import type { ParsedBlock, ParsedInline } from './parse.ts'

export interface ParsedBuildDeps {
  /** 按 id 找块（引用记号解析；找不到⇒原样留文字） */
  find: (id: string) => Block | undefined
  /** 目标是区间锚点时的引文（锚文本）；无此需求的调用方不给 */
  annoQuote?: (id: string) => string | undefined
}

/** 一枚外链 run 的形状（与编辑器插入外链同一份：空文本显示地址本身） */
function linkRunOf(url: string, text?: string, marks?: Marks, title?: string): Run {
  const t = (text ?? '').trim()
  return {
    id: uuidv7Hex(),
    t: 'link',
    v: t === '' ? url : t,
    url,
    ...(title ? { title } : {}),
    ...(marks ? { marks } : {}),
  }
}

/** 句中 URL → link run；边界与协议白名单只有 `externalUrlSpans` 一份判据。 */
function runsWithUrls(text: string, marks: Marks | undefined): Run[] {
  const spans = externalUrlSpans(text)
  if (spans.length === 0) return textRuns(text, marks)
  const out: Run[] = []
  let at = 0
  for (const span of spans) {
    if (span.start > at) out.push(...textRuns(text.slice(at, span.start), marks))
    out.push(linkRunOf(span.url, span.text))
    at = span.end
  }
  if (at < text.length) out.push(...textRuns(text.slice(at), marks))
  return out
}

/** 正文里的 `((id))` 记号解析成引用 run；URL 扫描交给 `runsWithUrls`，不在同一处重写判据。 */
function runsWithRefs(text: string, marks: Marks | undefined, deps: ParsedBuildDeps): Run[] {
  const tokens = refTokensIn(text)
  if (tokens.length === 0) return runsWithUrls(text, marks)
  const out: Run[] = []
  let at = 0
  for (const t of tokens) {
    if (t.start > at) out.push(...runsWithUrls(text.slice(at, t.start), marks))
    const target = deps.find(t.id)
    if (!target || isDeleted(target)) {
      out.push(...textRuns(text.slice(t.start, t.end), marks))
    } else {
      // to 指向 anno ⇒ 这一处显示成引文片段，而不是宿主块的名字
      const quote = deps.annoQuote?.(t.id)
      out.push({
        id: uuidv7Hex(),
        t: 'ref',
        to: t.id,
        label: blockLabel(target, deps.find),
        ...(quote ? { anchor: quote } : {}),
      })
    }
    at = t.end
  }
  if (at < text.length) out.push(...runsWithUrls(text.slice(at), marks))
  return out
}

function runsOf(inline: readonly ParsedInline[], deps: ParsedBuildDeps): Run[] {
  const out: Run[] = []
  for (const it of inline) {
    if (it.t === 'text') out.push(...(it.marks?.code ? textRuns(it.v, it.marks) : runsWithRefs(it.v, it.marks, deps)))
    else if (it.t === 'link') out.push(linkRunOf(it.url, it.v, it.marks, it.title))
    else if (it.t === 'math') out.push(mathRunOf(it.tex, false))
    else if (it.t === 'asset') {
      out.push({ id: uuidv7Hex(), t: 'asset', asset: it.asset, ...(it.label ? { label: it.label } : {}) })
    } else {
      const found = deps.find(it.id)
      if (found && !isDeleted(found)) {
        out.push({ id: uuidv7Hex(), t: 'ref', to: it.id, label: blockLabel(found, deps.find) })
      } else {
        out.push(...textRuns(`((${it.id}))`))
      }
    }
  }
  return normalizeRuns(out)
}

/**
 * 一行（一段段落）的行内结果 → runs：粘贴的逐行行内升级与整段解析共用这一份转换，
 * 不许在编辑层再拼第二份 inline→runs（引用记号与句中 URL 的判据只有这一份）。
 */
export function inlineRunsOf(inline: readonly ParsedInline[], deps: ParsedBuildDeps): Run[] {
  return runsOf(inline, deps)
}

/**
 * 解析结果是普通描述树：逐节点一块，引文是例外——它落成**行容器**（抬头只带类型，
 * 引文正文是首个子块，每行一块可单独引用），其余子块从第 1 位接起；围栏的正文住
 * `_code` 身体槽、行 `content` 留空（标题语义归编辑面，不在这里再造一份）。
 */
/** 段落样式档：`preserve` 写 `p`（忠实源码）；`outline` 段落落缺省块（可嵌套）。目的地呈现决定，见 pasteParsed。 */
export interface ParsedBuildOpts {
  paragraphStyle?: 'preserve' | 'outline'
}

function blockOf(node: ParsedBlock, deps: ParsedBuildDeps, opts?: ParsedBuildOpts): Block {
  if (node.kind === 'quote') {
    const b = mkBlock('')
    setBlockType(b, QUOTE_TYPE)
    // 引文的「抬头」可有可无：读到的是段落就落成首个子块，读到的是一列块就整列挂上
    b.children = [
      ...(node.inline.length > 0 ? [mkBlock(runsOf(node.inline, deps))] : []),
      ...node.children.map((c) => blockOf(c, deps, opts)),
    ]
    return b
  }
  if (node.kind === 'fence') {
    const b = mkBlock('')
    setBlockType(b, CODE_TYPE)
    const lang = normalizeStoredLang(node.lang)
    b.props = { ...(b.props ?? {}), [CODE_TEXT_PROP]: node.code ?? '' }
    if (lang) b.props[LANG_PROP] = lang
    b.children = node.children.map((c) => blockOf(c, deps, opts))
    return b
  }
  if (node.kind === 'math') {
    // 行＝标题（空），身体＝`_math`：与代码/图片同一条 body 形状。
    const b = mkBlock([])
    setBlockType(b, MATH_TYPE)
    const source = (node.math ?? '').trim()
    if (source !== '') b.props = { ...(b.props ?? {}), [MATH_TEXT_PROP]: source }
    b.children = node.children.map((c) => blockOf(c, deps, opts))
    return b
  }
  // 独占一段的 `![caption](qua-asset://hash)` 回读成资产块（写方向 ASSET_TYPE 分支把资产块
  // 写成「单项列表 + 图片段」以携带子块，故列表项里独占的同一形状也归资产块）；
  // 图文混排的图片留作行内资产 run，清单项保留清单态不转。
  const assetBlockStyle = node.style === undefined || node.style === 'p' || node.style === 'ul'
  if (node.kind === undefined && node.checklist === undefined && assetBlockStyle && node.inline.length === 1) {
    const only = node.inline[0]!
    if (only.t === 'asset') {
      const b = mkBlock(textRuns(only.label ?? ''))
      setBlockType(b, ASSET_TYPE)
      writeAssetSource(b, { kind: 'owned', hash: only.asset })
      b.children = node.children.map((c) => blockOf(c, deps, opts))
      return b
    }
  }
  const b = mkBlock(runsOf(node.inline, deps))
  if (node.kind === 'divider') setBlockType(b, DIVIDER_TYPE)
  else setBlockType(b, DEFAULT_BLOCK_TYPE)
  if (node.checklist !== undefined) setChecklistState(b, node.checklist)
  // 行样式只在正文块上有意义：ul 是缺省（不落键），p／ol／h 显式写（段落档 outline 时 p 不落）；
  // 有序列表的起始数只写在第一项（一组一个起始数）。
  if (node.style !== undefined && node.style !== 'ul' && !(opts?.paragraphStyle === 'outline' && node.style === 'p')) {
    b.props = { ...(b.props ?? {}), [STYLE_PROP]: node.style }
    if (node.style === 'ol' && node.start !== undefined && node.start !== 1) {
      b.props[START_PROP] = node.start
    }
  }
  // 表格容器的看法随块一起建成：写进 props 而不是贴完再发命令，
  // 两者同在调用方的同一笔 write 里 ⇒ 一步撤销全回（空块接管时 takeoverProps 归并）。
  if (node.view === 'list-table') {
    const viewId = mkViewId()
    b.props = {
      ...(b.props ?? {}),
      [VIEWS_PROP]: [{ id: viewId, kind: 'list-table' }],
      [ACTIVE_VIEW_PROP]: viewId,
    }
  }
  b.children = node.children.map((c) => blockOf(c, deps, opts))
  return b
}

/** 接管落点的 props 归并：行样式与首块一致（有则写、无则删），代码槽只抄给了才写，其余目标 props 保留。 */
export function takeoverProps(target: Block, first: Block): Record<string, unknown> | undefined {
  const props: Record<string, unknown> = { ...(target.props ?? {}) }
  for (const k of [STYLE_PROP, START_PROP] as const) {
    if (first.props?.[k] !== undefined) props[k] = first.props[k]
    else delete props[k]
  }
  for (const k of [CODE_TEXT_PROP, LANG_PROP] as const) {
    if (first.props?.[k] !== undefined) props[k] = first.props[k]
  }
  // 数学块的身体也随首块接管：漏了它，粘到空行的 `$$…$$` 会变成空数学块。
  if (first.props?.[MATH_TEXT_PROP] !== undefined) props[MATH_TEXT_PROP] = first.props[MATH_TEXT_PROP]
  else delete props[MATH_TEXT_PROP]
  // 表格容器的看法同理：漏了它，粘到空行的表会散成大纲列树。
  for (const k of [VIEWS_PROP, ACTIVE_VIEW_PROP] as const) {
    if (first.props?.[k] !== undefined) props[k] = first.props[k]
    else delete props[k]
  }
  // 清单项的内置勾选槽与值随首块接管；普通块接管时一并摘掉目标旧槽，避免留下方框。
  const own = Array.isArray(props[OWN_PROPS_PROP]) ? [...(props[OWN_PROPS_PROP] as string[])] : []
  const nextOwn = own.filter((id) => id !== TODO_CHECK_PROP_ID)
  if (isChecklistOwn(first.props)) {
    nextOwn.push(TODO_CHECK_PROP_ID)
    if (first.props?.[TODO_CHECK_PROP_ID] === true) props[TODO_CHECK_PROP_ID] = true
    else delete props[TODO_CHECK_PROP_ID]
  } else {
    delete props[TODO_CHECK_PROP_ID]
  }
  if (nextOwn.length > 0) props[OWN_PROPS_PROP] = nextOwn
  else delete props[OWN_PROPS_PROP]
  return Object.keys(props).length > 0 ? props : undefined
}

function isChecklistOwn(props: Readonly<Record<string, unknown>> | undefined): boolean {
  const own = props?.[OWN_PROPS_PROP]
  return (Array.isArray(own) && own.includes(TODO_CHECK_PROP_ID)) || props?.[TODO_CHECK_PROP_ID] !== undefined
}

/** 整段解析结果 → 森林（根序即解析序；子的插入与落点归调用方的一笔事务） */
export function blocksOfParsed(parsed: readonly ParsedBlock[], deps: ParsedBuildDeps, opts?: ParsedBuildOpts): Block[] {
  return parsed.map((n) => blockOf(n, deps, opts))
}
