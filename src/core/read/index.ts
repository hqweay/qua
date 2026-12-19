/**
 * **统一读取投影**：按块 id 读一棵树或一组反链，回答「这一块（及其子树）读作什么」。
 *
 * 语义只在这里：一个块读成 `ReadBlockView`，树遍历/预算/完整性由 `readBlockTree` 统一给出，
 * 反链只是用索引选出源块再复用同一份视图。文本、JSON、Markdown 都是它的编码器——
 * 编码器不再自己递归子树，也不再另造一套属性/标签读法。
 *
 * 不变量：
 *   · `view.text` 只装这块自己的正文（`copyTextOf` ＋ 代码/数学身体），标签与属性住在兄弟字段；
 *   · 属性行复用 `fieldsOf` 的 `FieldRow`（带汇总求值器）和 `rowVisibleIn`，不读 raw props；
 *   · 未装载/children 未知是 `incomplete`，预算不够是 `truncated`，两者都不伪装成空；
 *   · 投影只读，不装载、不写库。
 */
import {
  blockTypeOf,
  codeTextOf,
  hasList,
  identityTags,
  isDeleted,
  mathBodyOf,
  type Block,
} from '../model/model.ts'
import { isJournal, journalDate, journalDateLabel } from '../identity/journal.ts'
import { walkForest } from '../model/walk.ts'
import { aliasLeaf, primaryAliasOf } from '../identity/alias.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { copyTextOf, blockLabel, type FindBlock } from '../relations/ref.ts'
import type { BackrefBlock } from '../relations/backrefs.ts'
import { ownFieldIds, type FieldRow } from '../props/props.ts'
import { rowVisibleIn } from '../props/rows.ts'
import { aliasesOf } from '../model/model.ts'
import type { PropKind } from '../props/props.ts'

export type ReadTruncatedReason = 'nodes' | 'children' | 'chars' | 'depth' | 'values' | 'entries'
export type ReadIncompleteReason = 'not-loaded' | 'children-unknown' | 'schema-unknown' | 'refs-unsettled'

export interface ReadTruncated {
  reason: ReadTruncatedReason
  omitted: number
}

export interface ReadIncomplete {
  at: string
  reason: ReadIncompleteReason
}

export interface ReadLimits {
  /** 最多返回多少个节点（含根） */
  maxNodes?: number
  /** 每个节点最多展开多少直接子块 */
  maxChildren?: number
  /** 最大深度：0＝根；负数/缺省按调用方语义（负数表示完全不看 children） */
  maxDepth?: number
  /** 文本总字符预算；超出在节点上显式记 `textOmitted` */
  maxChars?: number
  /** 多值属性最多返回几项；超出记 `omittedValues` */
  maxValues?: number
  /** 反链最多返回多少条来源块 */
  maxEntries?: number
}

export interface ReadResult<T> {
  value: T
  complete: boolean
  truncated?: ReadTruncated
  incomplete?: ReadIncomplete
}

export interface ReadTag {
  id: string
  name: string
}

export interface ReadField {
  propId: string
  label: string
  kind: PropKind
  format?: string
  cardinality: 'one' | 'many'
  /** 有值（复用 FieldRow.filled；派生算不出也 false） */
  filled: boolean
  /** 自然值：只有 filled 时才出场；不是 raw props */
  value?: unknown
  derived?: 'formula' | 'rollup'
  pending?: true
  unit?: string
  omittedValues?: number
}

export interface ReadBlockView {
  id: string
  type: string
  identities: string[]
  /** 身份名：别名叶子 / 日记日期标签；普通块无别名时缺省 */
  name?: string
  /** 本块自己的行文本（含代码/数学身体），不含标签/属性 */
  text: string
  tags: ReadTag[]
  fields: ReadField[]
  /** 解析标签/字段定义时遇到未装载的定义块 */
  incomplete?: ReadIncomplete
  date?: string
}

export interface ReadNode {
  view: ReadBlockView
  children: ReadNode[]
  /** 这一层真的展开看过了（false/缺省＝maxDepth 到的边界，没有读 children） */
  childrenExpanded?: boolean
  /** 预算截断前的活子块数（仅在展开过这一层时出现） */
  childrenCount?: number
  /** 因 maxChildren / maxNodes / depth 省略的子块数 */
  omittedChildren?: number
  /** 因字符预算截掉的正文长度 */
  textOmitted?: number
  incomplete?: ReadIncomplete
}

export interface ReadBacklinkEntry {
  view: ReadBlockView
  rootId: string
  path: { id: string; name: string }[]
  count: number
}

export interface ReadBacklinksValue {
  targetId: string
  total: number
  entries: ReadBacklinkEntry[]
}

export interface ReadEnv {
  get(id: string): Block | undefined
  parentOf?(id: string): Block | undefined
  pathOf?(id: string): readonly Block[]
  childrenKnown?(id: string): boolean
  isLoaded?(id: string): boolean
  partial?: boolean
  fieldsOf?(id: string): readonly FieldRow[]
  backrefBlocksOf?(id: string): readonly BackrefBlock[]
  refsSettled?(id: string): boolean
  /** 行内引用解析用；缺省用 get */
  find?: FindBlock
}

export interface ReadViewOptions {
  maxValues?: number
}

function findOf(env: ReadEnv): FindBlock {
  return env.find ?? ((id) => env.get(id))
}

function naturalValueOf(row: FieldRow, env: ReadEnv): unknown {
  const one = (v: unknown): unknown => {
    if (row.kind === 'select' && typeof v === 'string') {
      if (row.currentChoiceIds && row.currentChoiceLabels) {
        const at = row.currentChoiceIds.indexOf(v)
        if (at >= 0 && row.currentChoiceLabels[at] !== undefined) return row.currentChoiceLabels[at]
      }
      return row.currentChoiceLabel ?? v
    }
    if (row.kind === 'ref' && typeof v === 'string') {
      const target = env.get(v)
      return { id: v, alias: target ? (aliasesOf(target)[0] ?? null) : null }
    }
    return v
  }
  return Array.isArray(row.value) ? row.value.map(one) : one(row.value)
}

function valueListOfRow(row: FieldRow, env: ReadEnv, maxValues?: number): { value?: unknown; omittedValues?: number } {
  if (!row.filled) return {}
  const base = naturalValueOf(row, env)
  if (!Array.isArray(base) || maxValues === undefined || base.length <= maxValues) return { value: base }
  const keep = Math.max(0, Math.floor(maxValues))
  return { value: base.slice(0, keep), omittedValues: base.length - keep }
}

/**
 * 单块规范读视图。属性和标签只通过这一处读，所有消费面共用。
 * 行来自 `env.fieldsOf`（它带汇总求值器）；父块 `_childProps` 注入的行不属于这块自身，过滤掉。
 */
export function readBlockView(env: ReadEnv, block: Block, opts: ReadViewOptions = {}): ReadBlockView {
  const tags: ReadTag[] = []
  const seenTags = new Set<string>()
  let incomplete: ReadIncomplete | undefined
  for (const tagId of tagIdsOf(block)) {
    if (seenTags.has(tagId)) continue
    seenTags.add(tagId)
    const tag = env.get(tagId)
    if (!tag || isDeleted(tag) || !hasList(tag, 'tag')) {
      if (!tag && (env.partial === true || env.isLoaded?.(tagId) === false)) {
        incomplete ??= { at: block.id, reason: 'schema-unknown' }
      }
      continue
    }
    tags.push({ id: tag.id, name: aliasLeaf(primaryAliasOf(tag)) || blockLabel(tag, findOf(env)) || tag.id })
  }

  const own = new Set(ownFieldIds(block))
  const rows = env.fieldsOf?.(block.id) ?? []
  const fields: ReadField[] = []
  const seenFields = new Set<string>()
  for (const row of rows) {
    if (seenFields.has(row.propId)) continue
    if (row.sources.length === 0 && !own.has(row.propId)) continue
    if (!rowVisibleIn(block, row)) continue
    seenFields.add(row.propId)
    const { value, omittedValues } = valueListOfRow(row, env, opts.maxValues)
    fields.push({
      propId: row.propId,
      label: row.label || row.propId,
      kind: row.kind,
      ...(row.format !== undefined ? { format: row.format } : {}),
      cardinality: row.cardinality,
      filled: row.filled,
      ...(row.filled && !row.pending && value !== undefined ? { value } : {}),
      ...(row.pending === true ? { pending: true as const } : {}),
      ...(row.rollup === true ? { derived: 'rollup' as const } : {}),
      ...(row.formula === true ? { derived: 'formula' as const } : {}),
      ...(row.unit !== undefined ? { unit: row.unit } : {}),
      ...(omittedValues !== undefined ? { omittedValues } : {}),
    })
  }

  const text = [copyTextOf(block.content, findOf(env)), codeTextOf(block), mathBodyOf(block)]
    .filter((x) => x !== '')
    .join('\n')
  const name = isJournal(block)
    ? journalDateLabel(journalDate(block))
    : aliasLeaf(primaryAliasOf(block)) || undefined
  const date = isJournal(block) ? journalDate(block) : undefined
  return {
    id: block.id,
    type: blockTypeOf(block),
    identities: identityTags(block),
    ...(name !== undefined && name !== '' ? { name } : {}),
    text,
    tags,
    fields,
    ...(incomplete ? { incomplete } : {}),
    ...(date !== undefined && date !== '' ? { date } : {}),
  }
}

function liveChildrenOf(block: Block): Block[] {
  return block.children.filter((c) => !isDeleted(c))
}

function addTruncation(state: { truncated?: ReadTruncated }, reason: ReadTruncatedReason, omitted: number): void {
  if (omitted <= 0) return
  if (!state.truncated) state.truncated = { reason, omitted }
  else state.truncated.omitted += omitted
}

function readNode(
  env: ReadEnv,
  block: Block,
  depth: number,
  limits: ReadLimits,
  state: { nodes: number; chars: number; truncated?: ReadTruncated; incomplete?: ReadIncomplete },
): ReadNode {
  state.nodes += 1
  const view = readBlockView(env, block, limits.maxValues !== undefined ? { maxValues: limits.maxValues } : {})
  if (view.incomplete && !state.incomplete) state.incomplete = view.incomplete
  let textOmitted: number | undefined
  if (limits.maxChars !== undefined) {
    const remaining = Math.max(0, limits.maxChars - state.chars)
    if (view.text.length > remaining) {
      textOmitted = view.text.length - remaining
      view.text = view.text.slice(0, remaining)
      addTruncation(state, 'chars', textOmitted)
    }
    state.chars += view.text.length
  }
  const node: ReadNode = { view, children: [] }
  if (view.incomplete) node.incomplete = view.incomplete
  if (textOmitted !== undefined) node.textOmitted = textOmitted

  const inspectChildren = limits.maxDepth === undefined ? true : limits.maxDepth >= 0 && depth < limits.maxDepth
  if (!inspectChildren) {
    // maxDepth 0（或不展开）是调用方的选择：不看子块也不报截断；正深度到边界时显式报省略。
    if (limits.maxDepth !== undefined && limits.maxDepth > 0) {
      const live = liveChildrenOf(block)
      if (live.length > 0) {
        node.childrenCount = live.length
        node.omittedChildren = live.length
        addTruncation(state, 'depth', live.length)
      }
    }
    return node
  }
  node.childrenExpanded = true
  const live = liveChildrenOf(block)
  const childrenKnown = env.childrenKnown ? env.childrenKnown(block.id) : true
  if (!childrenKnown) {
    const inc: ReadIncomplete = { at: block.id, reason: 'children-unknown' }
    node.incomplete ??= inc
    state.incomplete ??= inc
    node.childrenCount = live.length
  }
  if (!childrenKnown && live.length === 0) return node
  let take = live
  if (limits.maxChildren !== undefined && live.length > limits.maxChildren) {
    take = live.slice(0, Math.max(0, Math.floor(limits.maxChildren)))
  }
  let omitted = live.length - take.length
  let omittedByNodes = 0
  let inspected = 0
  for (const child of take) {
    if (limits.maxNodes !== undefined && state.nodes >= limits.maxNodes) {
      omittedByNodes = take.length - inspected
      omitted += omittedByNodes
      break
    }
    inspected += 1
    node.children.push(readNode(env, child, depth + 1, limits, state))
  }
  if (omitted > 0) {
    node.childrenCount = live.length
    node.omittedChildren = omitted
    if (omittedByNodes > 0) addTruncation(state, 'nodes', omittedByNodes)
    if (omitted > omittedByNodes) addTruncation(state, 'children', omitted - omittedByNodes)
  } else if (childrenKnown) {
    node.childrenCount = live.length
  }
  return node
}

/**
 * 按块 id 读一棵树。
 * **不装载**：未装载/children 未知写进 `incomplete`，不会把空 children 当叶子。
 */
export function readBlockTree(
  env: ReadEnv,
  roots: readonly string[] | readonly Block[],
  limits: ReadLimits = {},
): ReadResult<ReadNode[]> {
  const state: { nodes: number; chars: number; truncated?: ReadTruncated; incomplete?: ReadIncomplete } = {
    nodes: 0,
    chars: 0,
  }
  const out: ReadNode[] = []
  const ids: string[] = []
  for (const root of roots) {
    if (typeof root === 'string') ids.push(root)
    else if (!isDeleted(root)) {
      if (limits.maxNodes !== undefined && state.nodes >= limits.maxNodes) {
        addTruncation(state, 'nodes', 1)
        continue
      }
      out.push(readNode(env, root, 0, limits, state))
    }
  }
  for (const id of ids) {
    if (limits.maxNodes !== undefined && state.nodes >= limits.maxNodes) {
      addTruncation(state, 'nodes', 1)
      break
    }
    const block = env.get(id)
    if (!block || isDeleted(block)) {
      if (!state.incomplete) state.incomplete = { at: id, reason: 'not-loaded' }
      continue
    }
    out.push(readNode(env, block, 0, limits, state))
  }
  const truncated = state.truncated
  const incomplete = state.incomplete
  return {
    value: out,
    complete: truncated === undefined && incomplete === undefined,
    ...(truncated ? { truncated } : {}),
    ...(incomplete ? { incomplete } : {}),
  }
}

function namesOfPath(env: ReadEnv, blockId: string): { id: string; name: string }[] {
  const find = findOf(env)
  let chain: readonly Block[] = []
  if (env.pathOf) chain = env.pathOf(blockId)
  else {
    const acc: Block[] = []
    let cur = env.get(blockId)
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      acc.push(cur)
      cur = env.parentOf?.(cur.id)
    }
    chain = acc.reverse()
  }
  return chain.map((b) => ({ id: b.id, name: blockLabel(b, find) || b.id }))
}

/**
 * 反链读取：用既有 `backrefBlocksOf`/索引结果选出源块，再复用 `readBlockView`。
 * 不扫全库、不重建索引；未 settle 的引用索引明确报 `incomplete`。
 */
export function readBlockBacklinks(
  env: ReadEnv,
  targetId: string,
  limits: ReadLimits = {},
): ReadResult<ReadBacklinksValue | null> {
  const empty: ReadBacklinksValue = { targetId, total: 0, entries: [] }
  const target = env.get(targetId)
  if (!target || isDeleted(target)) {
    const inc: ReadIncomplete = { at: targetId, reason: 'not-loaded' }
    return { value: target ? empty : empty, complete: false, incomplete: inc }
  }
  const state: { nodes: number; chars: number; truncated?: ReadTruncated; incomplete?: ReadIncomplete } = { nodes: 0, chars: 0 }
  if (env.refsSettled && !env.refsSettled(targetId)) {
    state.incomplete = { at: targetId, reason: 'refs-unsettled' }
  }
  const all = env.backrefBlocksOf?.(targetId) ?? []
  const maxEntries = limits.maxEntries ?? limits.maxNodes
  const take = maxEntries !== undefined ? all.slice(0, Math.max(0, Math.floor(maxEntries))) : all
  if (take.length < all.length) addTruncation(state, 'entries', all.length - take.length)
  const entries: ReadBacklinkEntry[] = []
  for (const entry of take) {
    const source = env.get(entry.blockId)
    if (!source || isDeleted(source)) {
      if (!state.incomplete) state.incomplete = { at: entry.blockId, reason: 'not-loaded' }
      continue
    }
    const view = readBlockView(env, source, limits.maxValues !== undefined ? { maxValues: limits.maxValues } : {})
    if (view.incomplete && !state.incomplete) state.incomplete = view.incomplete
    entries.push({
      view,
      rootId: entry.rootId,
      path: namesOfPath(env, entry.blockId),
      count: entry.count,
    })
  }
  const value: ReadBacklinksValue = { targetId, total: all.length, entries }
  return {
    value,
    complete: state.truncated === undefined && state.incomplete === undefined,
    ...(state.truncated ? { truncated: state.truncated } : {}),
    ...(state.incomplete ? { incomplete: state.incomplete } : {}),
  }
}

function formatReadValue(v: unknown): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (v === null || v === undefined) return ''
  return JSON.stringify(v)
}

export interface RenderReadTextOptions {
  /** 是否把标签/属性编成独立元数据行（不混进正文 text） */
  meta?: boolean
  /** 是否给每块加 `- ` 大纲前缀；false 时只按深度缩进，叶块文本与原文逐字一致 */
  bullets?: boolean
}

/** 反序压栈的迭代遍历：读树本身已由 readBlockTree 从块树派生，渲染/查文本不再自写递归 */
export function walkReadNodes(nodes: readonly ReadNode[], visit: (node: ReadNode, depth: number) => void): void {
  const stack: { node: ReadNode; depth: number }[] = []
  for (let i = nodes.length - 1; i >= 0; i -= 1) stack.push({ node: nodes[i]!, depth: 0 })
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!
    visit(node, depth)
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push({ node: node.children[i]!, depth: depth + 1 })
  }
}

/**
 * 文本编码器：结构化节点 → 缩进大纲。只做排版，不再读库。
 * 省略/未完整必须显式写出，不静默截断。
 */
export function renderReadText(nodes: readonly ReadNode[], opts: RenderReadTextOptions = {}): string {
  const meta = opts.meta === true
  const bullets = opts.bullets !== false
  const lines: string[] = []
  walkReadNodes(nodes, (node, depth) => {
    const pad = '  '.repeat(depth)
    const text = node.view.text
    if (bullets) {
      if (text === '') lines.push(pad + '-')
      else {
        const parts = text.split('\n')
        lines.push(pad + '- ' + parts[0]!)
        for (const line of parts.slice(1)) lines.push(pad + '  ' + line)
      }
    } else if (text !== '') {
      const parts = text.split('\n')
      lines.push(pad + parts[0]!)
      for (const line of parts.slice(1)) lines.push(pad + '  ' + line)
    }
    if (meta) {
      const bits: string[] = []
      if (node.view.tags.length > 0) bits.push('tags: ' + node.view.tags.map((t) => t.name).join(', '))
      const filled = node.view.fields.filter((f) => f.filled)
      if (filled.length > 0) {
        bits.push('props: ' + filled.map((f) => `${f.label}=${formatReadValue(f.value)}`).join('; '))
      }
      if (bits.length > 0) lines.push(pad + '  [' + bits.join(' | ') + ']')
    }
    if (node.textOmitted !== undefined) lines.push(pad + '  …(+' + node.textOmitted + ' chars)')
    if (node.incomplete) lines.push(pad + `  [incomplete: ${node.incomplete.reason} at ${node.incomplete.at}]`)
    if (node.omittedChildren !== undefined) lines.push(pad + '  …(+' + node.omittedChildren + ')')
  })
  return lines.join('\n')
}

/** 便捷：反链结果编码成文本（每条：来源路径 ＋ 块正文 ＋ 次数） */
export function renderReadBacklinksText(result: ReadResult<ReadBacklinksValue | null>, opts: RenderReadTextOptions = {}): string {
  if (!result.value || result.value.entries.length === 0) {
    return result.incomplete ? `[incomplete: ${result.incomplete.reason} at ${result.incomplete.at}]` : ''
  }
  const lines: string[] = []
  for (const entry of result.value.entries) {
    const path = entry.path.map((p) => p.name).join(' / ')
    lines.push(`- ${path || entry.rootId}${entry.count > 1 ? ` ×${entry.count}` : ''}`)
    lines.push(...renderReadText([{ view: entry.view, children: [] }], opts).split('\n').map((l) => '  ' + l))
  }
  if (result.truncated) lines.push(`…(+${result.truncated.omitted})`)
  if (result.incomplete) lines.push(`[incomplete: ${result.incomplete.reason} at ${result.incomplete.at}]`)
  return lines.join('\n')
}

/**
 * 用一组已在内存里的块造一个只读环境（纯文本/导出等不持有 KbClient 的调用用）。
 * 这里的块已完整，`childrenKnown` 恒真；字段读面为空（文本编码器不渲染元数据）。
 */
export function blockReadEnv(blocks: readonly Block[], opts: { find?: FindBlock } = {}): ReadEnv {
  const byId = new Map<string, Block>()
  const parent = new Map<string, Block | null>()
  walkForest(blocks, (b, ctx) => {
    byId.set(b.id, b)
    parent.set(b.id, ctx.parent)
  })
  const find: FindBlock = opts.find ?? ((id) => byId.get(id))
  return {
    get: (id) => byId.get(id),
    parentOf: (id) => {
      const p = parent.get(id) ?? null
      return p ?? undefined
    },
    pathOf: (id) => {
      const path: Block[] = []
      let cur = byId.get(id)
      const seen = new Set<string>()
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id)
        path.push(cur)
        cur = parent.get(cur.id) ?? undefined
      }
      return path.reverse()
    },
    childrenKnown: () => true,
    isLoaded: () => true,
    partial: false,
    fieldsOf: () => [],
    find,
  }
}
