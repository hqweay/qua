/**
 * **模板体是一次 Markdown 落盘**：渲染后的文本按与粘贴同一台编译器建树，再按模板自己的
 * 落点判据落到光标处。
 *
 * 为什么是 Markdown 而不是自造方言：全产品对「一段文字 → 块」只允许有一个答案——
 * 粘贴与机器接口都走 `parseMarkdown`＋`blocksOfParsed`，模板复用同一份，代码块、引文、
 * 分隔线、表格、行内格式与 `((引用))` 因此自动跟上；模板不再拥有第二门语法。
 * 复用的是**解析与建树**，不是粘贴的**路由**：粘贴要猜「这段像不像 Markdown」，
 * 模板的意图是明确的（这就是模板）；模板留白也不是 Markdown 的空行（规范里会被吃掉），
 * 而是作者期记号 `{{cursor}}`。
 *
 * 落点三判据（一个纯函数，将来任何「插一个模板」的入口都走它）：
 *   · 光标行是空占位 ⇒ **接管**这一行（与粘贴同一份判据与 props 归并）；
 *   · 光标行是段根（页／天） ⇒ 整片落成它的**首个子块**（段根没有兄弟位）；
 *   · 否则 ⇒ 首块**并入**光标行（行内插入的锚点：`{{now}}` 仍补进这一句），其余插到后面；
 *     首块带身体（代码／数学／引文／表格）时无法并入 ⇒ 整片插到光标行之后。
 *
 * 并入时只搬行样式（`_style`/`_start`）；身体类 props 不搬——那是「接管」的活，
 * 往一个数学块的标题里并入文字不该顺手删掉公式。
 */
import { parseMarkdown } from '../markdown/parse.ts'
import { blocksOfParsed, takeoverProps, type ParsedBuildDeps } from '../markdown/build.ts'
import { blockTypeOf, hasIdentity, startOf, writeBlockContent, type Block, type BlockStyle } from '../model/model.ts'
import { plainLen, plainText, spliceRuns, type Run } from '../model/runs.ts'
import { applyStyle } from '../model/style.ts'
import { hasBody, isBlankPlaceholder } from '../model/tree.ts'
import { setBlockType, typeDeclOf } from '../model/types.ts'
import { walkForest } from '../model/walk.ts'

/** `{{cursor}}` 在渲染后文本里的占位串：一次性 uuid，不会撞用户内容 */
export type CursorMarker = string

export interface TemplateBody {
  roots: Block[]
  /** `{{cursor}}` 的落点（块已在内容里抹掉记号）；没有记号 ⇒ 末块末尾 */
  cursor: { blockId: string; offset: number } | null
}

export interface TemplateBodyOpts {
  /** 这一屏是文档呈现 ⇒ 段落落 `p`；大纲 ⇒ 段落落缺省块（与粘贴同一条 `paragraphStyle`） */
  document?: boolean
  /** 引用记号 `((id))` 的解析口；缺省时引用保留字面 */
  deps: ParsedBuildDeps
  /** 给了就在建树后把记号抹掉并回报落点 */
  cursorMarker?: CursorMarker
}

/**
 * 解析模板体：`parseMarkdown` → `blocksOfParsed`（与粘贴、机器接口同一台编译器）。
 * 纯函数：同样的文本＋同样的时钟得到同一片森林（id 每次新生成）。
 */
export function buildTemplateBody(markdown: string, nowMs: number, opts: TemplateBodyOpts): TemplateBody {
  const parsed = parseMarkdown(markdown)
  const roots = blocksOfParsed(parsed.blocks, opts.deps, {
    paragraphStyle: opts.document === true ? 'preserve' : 'outline',
  })
  stampCreated(roots, nowMs)
  const cursor = opts.cursorMarker ? extractCursor(roots, opts.cursorMarker) : null
  return { roots, cursor }
}

/** 一次运行里所有新块共享同一个出生时刻（与步骤里的 `{ref:'now'}` 定格同一纪律） */
function stampCreated(roots: readonly Block[], nowMs: number): void {
  walkForest(
    roots,
    (b) => {
      b.created = nowMs
      b.modified = nowMs
    },
    { includeDeleted: true },
  )
}

/**
 * 找 `{{cursor}}` 并把它（以及紧邻的一个空格）从正文里抹掉。
 * 只认正文槽：落在代码身体（围栏里）的记号不参与——那不是可打字的位置。
 */
function extractCursor(roots: readonly Block[], marker: CursorMarker): TemplateBody['cursor'] {
  let cursor: TemplateBody['cursor'] = null
  walkForest(roots, (b) => {
    // 身体槽（代码／公式）里的记号不参与定位，但也不能漏进产物：直接抹掉。
    for (const slot of ['_code', '_math'] as const) {
      const body = b.props?.[slot]
      if (typeof body === 'string' && body.includes(marker)) {
        b.props = { ...(b.props ?? {}), [slot]: body.split(marker).join('') }
      }
    }
    const found = stripMarker(b.content, marker)
    if (found.at === null) return
    // 刚造出来、还没进树的块（同剪贴板粘贴末尾块那一处）：没有 anno 可映射，
    // 走同一入口只为把「内容写入」收在一处。
    writeBlockContent(b, found.content)
    if (cursor === null) cursor = { blockId: b.id, offset: found.at }
  })
  return cursor
}

/** 抹掉块里的全部记号；回报**第一个**记号被移除处（光标应当停在这里） */
function stripMarker(content: readonly Run[], marker: CursorMarker): { content: Run[]; at: number | null } {
  let next = content as readonly Run[]
  let text = plainText(next)
  let first: number | null = null
  for (;;) {
    const hit = text.indexOf(marker)
    if (hit < 0) break
    // 记号两侧若各有一个空格，去掉记号后只留一个（`- {{cursor}} 整理` → `整理`）
    let from = hit
    let to = hit + marker.length
    if (text[to] === ' ' && (from === 0 || text[from - 1] === ' ')) to += 1
    else if (from > 0 && text[from - 1] === ' ') from -= 1
    next = spliceRuns(next, from, to, '')
    if (first === null) first = from
    text = plainText(next)
  }
  return { content: next as Run[], at: first }
}
/* ------------------------------------------------------------ 落点 */

export type TemplatePlanKind = 'takeover' | 'child' | 'merge' | 'after'

/** 落入哪一支：只回答形态，不动树 */
export function templatePlanOf(target: Block, atRoot: boolean, roots: readonly Block[]): TemplatePlanKind {
  const holdsChildren = typeDeclOf(target).children !== 'none'
  // 身份容器（页／天）连「空描述」也不接管：它们的正文是描述/投影，模板要落到它们名下。
  if (atRoot && hasIdentity(target)) return holdsChildren ? 'child' : 'after'
  if (isBlankPlaceholder(target)) return 'takeover'
  const first = roots[0]
  const inline = first !== undefined && roots.length === 1 && inlineMergeable(first)
  if (atRoot) {
    // 内容根（focus/zoom 的普通块）上，单块模板＝行内插入，仍并入这一行；
    // 骨架/带身体的整片落成首个子块（段根没有兄弟位）。
    if (inline) return 'merge'
    if (holdsChildren) return 'child'
  }
  return first && inlineMergeable(first) ? 'merge' : 'after'
}

/**
 * 能「并入光标行」的首块：正文可写、无身体、无子块、不是空的。
 * 空块不能并入——`{{cursor}}` 单独一行是「在这里留一个空块」，不是「清空这一行」。
 */
export function inlineMergeable(b: Block): boolean {
  return !hasBody(b) && b.children.length === 0 && plainText(b.content).trim() !== ''
}

/* ------------------------------------------------------------ 落笔 */

/** 落笔只需要事务的五件事——runner 的 `Tx` 与编辑器的 `write(tx => …)` 是同一接口 */
export interface TemplateTxHost {
  get(id: string): Block | undefined
  roots(): readonly Block[]
  pathOf(id: string): readonly Block[]
  patch(id: string, fn: (b: Block) => void): void
  insert(block: Block, parentId: string | null, index: number): void
}

export interface CaretSpot {
  blockId: string
  from: number
  to: number
}

interface TemplateSite {
  parentId: string | null
  index: number
}

export interface TemplateWriteResult {
  /** 串联位置：始终留在目标块（后续步骤还能 patch 它） */
  caret: CaretSpot
  /** 用户最终落点：`{{cursor}}`／末块末尾——可能是本笔新块 */
  landing: CaretSpot
}

/** 某块此刻的落点；本笔新块不在索引里，所以落点只从 `body.cursor` 与返回值里取 */
function siteOf(host: TemplateTxHost, blockId: string): TemplateSite {
  const path = host.pathOf(blockId)
  const parent = path.length >= 2 ? path[path.length - 2]! : null
  const siblings = parent ? parent.children : host.roots()
  const at = siblings.findIndex((b) => b.id === blockId)
  return { parentId: parent?.id ?? null, index: at < 0 ? 0 : at }
}

/**
 * **模板落笔的唯一实现**（runner 与编辑器命令共用）。
 *
 * 三件事同笔完成：改目标行（并入／接管）、把余下块按落点插进树、算出最终光标。
 * 首块的孩子跟着父走；余下顶层块按「段根成首子块、其余成下一兄弟」落。
 *
 * `opts.plan` 是**步骤**需要的那一格：`insert-template` 的合同是「插到目标之下」，
 * 不随目标是不是空行/段根改判（那套判据只服务「光标处插入」）。
 */
export function writeTemplateInsert(
  host: TemplateTxHost,
  targetId: string,
  from: number,
  to: number,
  body: TemplateBody,
  nowMs: number,
  opts: { plan?: TemplatePlanKind } = {},
): TemplateWriteResult {
  const { roots, cursor } = body
  const first = roots[0]
  const target = host.get(targetId)
  if (!first || !target) throw new Error('template insert: missing first block or target')
  const current = siteOf(host, targetId)
  const kind = opts.plan ?? templatePlanOf(target, current.parentId === null, roots)
  const firstKids = first.children

  // 余块落点：段根成首子块；接管且目标在段根 ⇒ 留在名下（首块孩子之后）；其余下一兄弟位
  const tail: TemplateSite =
    kind === 'child'
      ? { parentId: targetId, index: 0 }
      : kind === 'takeover' && current.parentId === null
        ? { parentId: targetId, index: firstKids.length }
        : { parentId: current.parentId, index: current.index + 1 }

  let mergedFrom = 0
  if (kind === 'takeover') {
    host.patch(targetId, (b) => {
      setBlockType(b, blockTypeOf(first))
      writeBlockContent(b, first.content)
      const props = takeoverProps(b, first)
      if (props) b.props = props
      else delete b.props
      b.modified = nowMs
    })
  } else if (kind === 'merge') {
    const merged = spliceRuns(target.content, from, to, first.content)
    const style = first.props?._style as BlockStyle | undefined
    host.patch(targetId, (b) => {
      writeBlockContent(b, merged)
      // 只搬**显式**行样式：Markdown 段落在大纲里没有 `_style`（ul 是缺省），
      // 那是「没表态」而不是「要求改成 ul」——并入一段文字不该把标题降成列表。
      if (style !== undefined) applyStyle(b, style, startOf(first))
      b.modified = nowMs
    })
    mergedFrom = from
  }

  if (kind === 'takeover' || kind === 'merge') {
    firstKids.forEach((child, i) => host.insert(child, targetId, i))
  }
  const rest = kind === 'after' || kind === 'child' ? roots : roots.slice(1)
  const base = kind === 'child' ? 0 : tail.index
  rest.forEach((root, k) => host.insert(root, tail.parentId, base + k))

  const afterText = (kind === 'merge' ? mergedFrom : 0) + plainLen(first.content)
  const caret: CaretSpot =
    kind === 'takeover'
      ? { blockId: targetId, from: plainLen(first.content), to: plainLen(first.content) }
      : kind === 'merge'
        ? { blockId: targetId, from: afterText, to: afterText }
        : { blockId: targetId, from: plainLen(target.content), to: plainLen(target.content) }

  const last = lastNode(roots)
  const landing: CaretSpot = cursor
    ? landingOf(cursor.blockId, cursor.offset, kind, first.id, targetId, mergedFrom)
    : last
      ? landingOf(last.blockId, last.offset, kind, first.id, targetId, mergedFrom)
      : caret
  return { caret, landing }
}

/**
 * 落点换算：落在首块（并被并进/接管目标行）⇒ 换到目标行上的对应位置。
 * `{{cursor}}` 与「末块末尾」共用这一份——否则没有光标记号时会把光标留在一个
 * 还没进树的模板块 id 上（`placeCaret` 落空）。
 */
function landingOf(
  blockId: string,
  offset: number,
  kind: TemplatePlanKind,
  firstId: string,
  targetId: string,
  mergedFrom: number,
): CaretSpot {
  if (blockId !== firstId) return { blockId, from: offset, to: offset }
  if (kind === 'merge') return { blockId: targetId, from: mergedFrom + offset, to: mergedFrom + offset }
  if (kind === 'takeover') return { blockId: targetId, from: offset, to: offset }
  return { blockId, from: offset, to: offset }
}

/** 森林最后一块（按先序最后访问的那个）与它正文末尾 */
function lastNode(roots: readonly Block[]): { blockId: string; offset: number } | null {
  let last: { blockId: string; offset: number } | null = null
  walkForest(
    roots,
    (b) => {
      last = { blockId: b.id, offset: plainLen(b.content) }
    },
    { includeDeleted: true },
  )
  return last
}
