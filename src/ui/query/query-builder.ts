/**
 * **条件的人话投影**（抬头 chip、收起态摘要、窄窗里的条件列表共用）。
 *
 * 单一来源是**条件树模型**（`core/query-tree.ts`）：方向、「非」、组、某一天都由它拆，
 * 这里只把一行说成人话。
 *
 * 为什么不另写一份平铺投影：曾经有过一份（一层 `all`／`any` ＋ 叶子行），
 * 它表达不了方向、`ref`／`is`／`role`／某一天 —— 这些形状的 chip 一律退化成
 * 「复合条件」。而两份投影的判据迟早分叉：同一个查询在条件树里读得懂、收起后读不懂。
 *
 * ⚠️ 这里零 DOM：`queryChips` 返回字符串，画不画、怎么排是调用方的事。
 * ⚠️ 括号与「非」的位置不是装饰：`{not:{up:{all:[A,B]}}}` ＝「没有这样的祖先（A 且 B）」，
 *    所以「非」在最外、方向次之、组在内 —— 与条件的拼装顺序同构。
 */
import {
  MARK_KINDS,
  SELF,
  systemQueryFieldLabel,
  treeOfSpec,
  type Marks,
  type PropKind,
  type QuerySpec,
  type RoleKind,
  type TreeRow,
  type TreeNode,
  propValueText,
} from '../../core/index.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import type { AssetKind } from '../../core/infra/assets.ts'
import type { DraftOp } from '../../core/query/query-draft.ts'
import { relationLabel, tagPathSummary } from './relation-menu.ts'

/**
 * **身份值的人话**（`ROLE_KINDS` 的封闭值域）：条件树的身份行与 chip 共用这一份。
 *
 * 身份值用名词直出（「日记」），不垫系动词——「是」是给模型看的区分，
 * 人话里「日记」已经是完整的一句。
 */
const ROLE_TEXT: Record<RoleKind, MsgId> = {
  journal: 'ui.query.role.journal',
  page: 'ui.query.role.page',
  tag: 'ui.query.role.tag',
  doc: 'ui.query.role.doc',
  note: 'ui.query.role.note',
  schema: 'ui.query.role.schema',
  query: 'ui.query.role.query',
  automation: 'ui.query.role.automation',
}

export function roleText(role: RoleKind): string {
  return t(ROLE_TEXT[role])
}

/**
 * **资产身体能力的人话**：条件行的值下拉与 chip 共用这一份。
 * 值域封闭（`ASSET_KINDS`）；加一种身体只加一格文案。
 */
const ASSET_TEXT: Record<AssetKind, MsgId> = {
  image: 'ui.query.asset.image',
  book: 'ui.query.asset.book',
  video: 'ui.query.asset.video',
  audio: 'ui.query.asset.audio',
}

export function assetText(kind: AssetKind): string {
  return t(ASSET_TEXT[kind])
}

export const OP_TEXT: Record<DraftOp, MsgId> = {
  eq: 'ui.query.op.eq',
  neq: 'ui.query.op.neq',
  contains: 'ui.query.op.contains',
  gt: 'ui.query.op.gt',
  gte: 'ui.query.op.gte',
  lt: 'ui.query.op.lt',
  lte: 'ui.query.op.lte',
  exists: 'ui.query.op.exists',
  empty: 'ui.query.op.empty',
}

const DIR_TEXT: Record<'up' | 'down' | 'near', MsgId> = {
  up: 'ui.query.dir.up',
  down: 'ui.query.dir.down',
  near: 'ui.query.dir.near',
}

/** 「这一块」行挂了方向时的合并读法：值位直接嵌进介词短语（「在 项目页 之下」） */
const DIR_CHIP: Record<'up' | 'down' | 'near', MsgId> = {
  up: 'ui.query.chip.up',
  down: 'ui.query.chip.down',
  near: 'ui.query.chip.near',
}

export interface ConditionTextDeps {
  /**
   * 属性定义（id → 显示名）；不在表里的 id 再问系统槽名字。
   * `kind` 要跟着带：值位是不是块 id 由它判（`ref` 的值要翻名字，见 `propText`）。
   */
  fields: readonly { id: string; label: string; kind?: PropKind }[]
  /** `select` 的值是选项块 id，要换成选项名 */
  choices?: (propId: string) => readonly { id: string; label: string }[]
  /** 引用／这一块 `/` 某一块的目标 id → 名字 */
  refLabel?: (targetId: string) => string
  /** 标签块 id → 显示名（'' ＝ 解析不到；缺省按 id 原样显示） */
  tagLabel?: (tagId: string) => string
}

/**
 * chip 的一段：普通文字，或一枚**标签 token**（值指向标签块时）。
 *
 * 标签段与正文行内标签同一画法（`#名` token＋身份色），故投影不只给字符串：
 * 纯文本面（自动化条件行）读拼接后的字，抬头 chip 面画 token 段。两份读法
 * 同源于 `rowSegs`，不会出现「编辑器里认得出、收起后认不出」的第二份答案。
 */
export type ChipSeg = { text: string } | { tag: { id: string; name: string } }

/** 一组段拼回纯文字列（`queryChips` 与各文本面的唯一拼法） */
export function chipSegText(segs: readonly ChipSeg[]): string {
  return segs.map((s) => ('text' in s ? s.text : `#${s.tag.name}`)).join('')
}

/**
 * 一份条件 → 若干条 chip（段）。
 *
 * 分组：根组**没有修饰**时每个子项一条（与「且／或 列表」的读法一致）；
 * 根组自己挂着「非」或方向时整棵树一条（那两格管的是整组，拆开就会把
 * 「非（A 且 B）」说成两条「非 A」「非 B」——语义变了）。
 *
 * 拆不动（方向里套方向、`{up:{not:…}}`、带 kind 的 `ref`…）⇒ 一条「复合条件」。
 */
export function queryChipSegments(
  spec: QuerySpec,
  fields: readonly { id: string; label: string; kind?: PropKind }[],
  choices?: (propId: string) => readonly { id: string; label: string }[],
  refLabel?: (id: string) => string,
  tagLabel?: (id: string) => string,
): ChipSeg[][] {
  const draft = treeOfSpec(spec)
  if (!draft) return [[{ text: t('ui.query.builder.complex') }]]
  const deps: ConditionTextDeps = {
    fields,
    ...(choices ? { choices } : {}),
    ...(refLabel ? { refLabel } : {}),
    ...(tagLabel ? { tagLabel } : {}),
  }
  const root = draft.root
  if (root.dir !== undefined || root.not) return [sentenceSegs(root, deps, true)]
  return root.items.map((item) => sentenceSegs(item, deps, true))
}

/** `queryChipSegments` 的纯文本投影（自动化条件行等只读面） */
export function queryChips(
  spec: QuerySpec,
  fields: readonly { id: string; label: string; kind?: PropKind }[],
  choices?: (propId: string) => readonly { id: string; label: string }[],
  refLabel?: (id: string) => string,
  tagLabel?: (id: string) => string,
): string[] {
  return queryChipSegments(spec, fields, choices, refLabel, tagLabel).map(chipSegText)
}

function sentenceSegs(node: TreeNode, deps: ConditionTextDeps, topLevel: boolean): ChipSeg[] {
  if (node.kind === 'leaf') {
    let segs = rowSegs(node.row, deps)
    if (node.dir && node.row.kind === 'is') {
      // 「这一块」行：介词短语直接吃掉值位（「在 项目页 之下」），不再「短语 · 行」两截
      segs = [{ text: t(DIR_CHIP[node.dir], { target: targetText(node.row.target, deps) }) }]
    } else if (node.dir) {
      segs = [{ text: `${t(DIR_TEXT[node.dir])} · ` }, ...segs]
    }
    if (node.not) segs = [{ text: t('ui.query.chipNot', { text: '' }) }, ...segs]
    return segs
  }
  const join = t(node.mode === 'any' ? 'ui.query.group.or' : 'ui.query.group.and')
  const segs: ChipSeg[] = []
  node.items.forEach((child, i) => {
    if (i > 0) segs.push({ text: ` ${join} ` })
    segs.push(...sentenceSegs(child, deps, false))
  })
  /**
   * 括号只在**会读错**时出现：组里多条且它不是这一条 chip 的最外层。
   * 挂修饰的组即使在最外层也要括起来——「在…之下 ·（A 且 B）」会被读成两条并列。
   */
  if (node.items.length > 1 && (!topLevel || node.dir !== undefined || node.not)) {
    segs.unshift({ text: '（' })
    segs.push({ text: '）' })
  }
  if (node.dir) segs.unshift({ text: `${t(DIR_TEXT[node.dir])} · ` })
  if (node.not) segs.unshift({ text: t('ui.query.chipNot', { text: '' }) })
  return segs
}

function rowSegs(row: TreeRow, deps: ConditionTextDeps): ChipSeg[] {
  switch (row.kind) {
    case 'tag': {
      if (row.value === SELF) return [{ text: t('ui.query.selfTag') }]
      // 值位空＝**有任意标签**（`_tags exists` 的措辞），一条完整条件，不是没填完
      if (row.value === '') return [{ text: t('ui.query.chip.tagAny') }]
      // 条件按**标签块 id**存：显示名现解析；解析不到说「已删除」，不把 id 摆给用户
      const name = deps.tagLabel?.(row.value) ?? row.value
      if (name === '') return [{ text: t('ui.query.tagGone') }]
      // resolved 标签值是一枚 token 段（`#名`），画法与正文行内标签同一份；
      // 「含子标签」必须读得出来：不加这句，两枚 chip 同形不同义——后缀从
      // 同一条文案剥：`#{name}` 之后的部分（`（含子标签）`）仍是普通文字段。
      const segs: ChipSeg[] = [{ tag: { id: row.value, name } }]
      if (row.desc === true) {
        const full = t('ui.query.chip.tagDesc', { name })
        const prefix = `#${name}`
        segs.push({ text: full.startsWith(prefix) ? full.slice(prefix.length) : full })
      }
      return segs
    }
    case 'text':
      // 值位空＝「有正文」，与 ref/link 行同一条「空值＝存在量化」
      if (row.value === '') return [{ text: t('ui.query.chip.textNonempty') }]
      return [{ text: row.value === SELF ? t('ui.query.selfText') : t('ui.query.label.text', { text: row.value }) }]
    case 'children':
      return [{ text: t('ui.query.chip.children') }]
    case 'ref': {
      if (row.paths) return [{ text: `${targetText(row.target, deps)} · ${tagPathSummary(row.paths)}` }]
      if (row.path) return [{ text: `${targetText(row.target, deps)} · ${relationLabel(row.path)}` }]
      // 不限目标是一条完整条件（「有引用」），不是没填完
      const suffix = row.kinds ? `（${row.kinds.map(relationLabel).join('／')}）` : ''
      if (row.target === '') return [{ text: `${t('ui.query.chip.refAny')}${suffix}` }]
      return [{ text: `${t('ui.query.prefix.ref')} ${targetText(row.target, deps)}${suffix}` }]
    }
    case 'is':
      return [{ text: `${t('ui.query.prefix.is')} ${targetText(row.target, deps)}` }]
    case 'role':
      // 身份用名词直出（「日记」「备注」）；文案表在上方，与值下拉同源
      return [{ text: roleText(row.role) }]
    case 'asset':
      // 「资产类型 · 书」：单说「书」会与同名标签混读
      return [{ text: t('ui.query.chip.asset', { kind: assetText(row.value) }) }]
    case 'mark':
      return [{ text: t('ui.query.chip.mark', { marks: markPhrase(row.value) }) }]
    case 'link':
      return [{ text: row.url.trim() === '' ? t('ui.query.chip.link') : t('ui.query.chip.linkUrl', { url: row.url.trim() }) }]
    case 'day':
      return [{ text: dayText(row) }]
    case 'stamp':
      if (row.op === 'recent') {
        return [{
          text: t('ui.query.label.stampRecent', {
            field: t(row.field === 'core/modified' ? 'ui.query.stamp.modified' : 'ui.query.stamp.created'),
            days: String(row.days ?? 0),
          }),
        }]
      }
      return [{
        text: t('ui.query.label.stamp', {
          field: t(row.field === 'core/modified' ? 'ui.query.stamp.modified' : 'ui.query.stamp.created'),
          op: t(
            row.op === 'on' ? 'ui.query.stamp.on' : row.op === 'after' ? 'ui.query.stamp.after' : 'ui.query.stamp.before',
          ),
          date: row.date,
        }),
      }]
    case 'prop':
      return [{ text: propText(row, deps) }]
  }
}

function targetText(target: string, deps: ConditionTextDeps): string {
  if (target === SELF) return t('ui.query.rootBlock')
  return deps.refLabel?.(target) ?? target
}

/** 一组 marks 的人话短语（布尔轴用按钮同款词，值轴是「红字」「红底」式槽名短语） */
const BOOL_LABEL: Record<'bold' | 'italic' | 'underline' | 'strike' | 'code', MsgId> = {
  bold: 'menu.label.bold',
  italic: 'menu.label.italic',
  underline: 'menu.label.underline',
  strike: 'menu.label.strike',
  code: 'menu.label.code',
}

function markPhrase(m: Marks): string {
  const parts: string[] = []
  for (const k of MARK_KINDS) {
    const v = m[k]
    if (v === undefined) continue
    if (v === true) parts.push(t(BOOL_LABEL[k as keyof typeof BOOL_LABEL]))
    else if (k === 'ink') parts.push(t('ui.query.mark.inkSlot', { slot: t(`ui.color.${v}` as MsgId) }))
    else parts.push(t('ui.query.mark.bgSlot', { slot: t(`ui.color.${v}` as MsgId) }))
  }
  return parts.join('·')
}

function dayText(row: Extract<TreeRow, { kind: 'day' }>): string {
  if (row.date === SELF) return t('ui.query.selfDate')
  if (row.rel !== undefined) {
    if (row.rel === 0) return t('ui.query.row.today')
    return t('ui.query.row.todayOffset', { delta: `${row.rel > 0 ? '+' : ''}${row.rel}` })
  }
  return t('ui.query.row.day', { date: row.date })
}

function propText(row: Extract<TreeRow, { kind: 'prop' }>, deps: ConditionTextDeps): string {
  const field = deps.fields.find((f) => f.id === row.field)
  const name = field?.label ?? systemQueryFieldLabel(row.field) ?? t('ui.query.fieldMissing')
  if (row.op === 'exists') return t(row.value === 'false' ? 'ui.query.label.notExists' : 'ui.query.label.exists', { name })
  if (row.op === 'empty') return t(row.value === 'false' ? 'ui.query.label.notEmpty' : 'ui.query.label.empty', { name })
  /**
   * 值位的人话问**唯一判据**（core `propValueText`）：`select` 查选项表、`ref` 走
   * `refLabel`（目标没了兜「已删除」）、翻不动原样。`_type` 是系统槽，值域是封闭
   * 注册表，由本面的 `typeValueLabel` 先答。
   */
  const shown =
    row.value === SELF
      ? t('ui.query.selfProp')
      : row.value === ''
        ? t('ui.query.builder.noValue')
        : (propValueText(field ?? { id: row.field }, row.value, deps) ?? row.value)
  return t('ui.query.label.cmp', { name, op: t(OP_TEXT[row.op]), value: shown })
}
