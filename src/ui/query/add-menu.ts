/**
 * **「添加条件」菜单的两层模型**（纯数据：不碰 DOM、不开菜单；调用方只拿选项与去向）。
 *
 * 用户来加一条条件时，手里只有三种东西——菜单按它们分档，不按实现来源（值建议／字段定义／
 * 行种类）平铺在同一列：
 *
 *   1. **一个具体的值**（眼前这批结果里现成的标签、属性值、引用、页）——「现成的」一档：
 *      点一下就是一条填好的条件。数量随结果浮动，故**每族最多 `READY_PER_FAMILY` 条**：
 *      够点、又不让值层把问题层挤出第一屏；其余靠搜索（搜索吃全部现成值，不只显示出的几行）。
 *   2. **一个维度**——问题层的一级：内容／标签／属性／关系／时间／身份。每个词都要能接进
 *      同一句「这一块 ___」；六个合起来穷尽所有条件行（`TREE_ROW_KINDS` 的每一格有且只有一家）。
 *   3. **该维度下真正的下一选**——问题层的二级（字段、标签、角色值…）。只在真有下一选时
 *      才开子层；一选即落行的（有外链、有下级、某一天…）直接是叶子。
 *
 * 搜索不走两级：`dir-pick` 在查询词非空时把子项拉平（同 `id` 只留先出现的那条）。
 * 这里只负责为每个叶子登记「选中后落成哪一行」（`actions`）。
 *
 * ⚠️ **重叠问法只留一个家**：`_type`（块类型）从「属性 → 系统」的名单里让路，改住
 *    「身份 → 块类型」；`role` 的八个值住「身份」，`_type` 里与身份重复的选项不再列第二遍。
 *    （行内字段下拉仍列 `_type`——那是改已有行，不是新加条件。）
 */
import { t } from '../../core/infra/msg.ts'
import { normalizeAlias } from '../../core/identity/alias.ts'
import { ASSET_KINDS } from '../../core/infra/assets.ts'
import {
  ENGINE_CREATED,
  IDENTITY_ROLES,
  ROLE_KINDS,
  isQueryableSystemProp,
  todayISO,
  withCoverage,
  type PropKind,
  type TreeDir,
  type TreeRow,
} from '../../core/index.ts'
import type { DirOption } from '../chrome/dir-pick.ts'
import { assetText, roleText } from './query-builder.ts'

/** 字段下拉的一项（与 `core/query/query-fields.ts` 的 `QueryFieldOption` 同形；`kind` 可缺省） */
export interface FieldOption {
  id: string
  label: string
  names?: readonly string[]
  kind?: PropKind
  count?: number
  total?: number
  open?: true
}

/** 全库标签的一条（二级名单与搜索名的同源世界）：`label` 是显示名，`names` 是全部地址 */
export interface TagOption {
  id: string
  label: string
  names?: readonly string[]
}

/** 「添加条件」里现成的一条：挑中就是一条填好的条件 */
export interface TreeSuggestion extends DirOption {
  row: TreeRow
  dir?: TreeDir
  /** 这批记录里命中这条的行数（值层的资格与计数）；缺省＝不是数出来的，不进值层 */
  count?: number
}

/** 选中一个叶子选项后落成的那一行（`dir` 只有现成值的「页」带：在某页之下） */
export interface AddAction {
  row: TreeRow
  dir?: TreeDir
}

export interface AddMenuModel {
  /** 根菜单的选项：值层（叶子）在前，六个一级维度（带 `children` 子层）在后 */
  options: readonly DirOption[]
  /** 叶子 → 落成的行；一级维度（还有下一选）不在这里 */
  actions: ReadonlyMap<string, AddAction>
  /** 即时输入建议：普通文本恒在前，只对精确且唯一的标签名/别名追加快捷项。 */
  compose: (q: string) => readonly DirOption[]
}

export interface AddMenuInput {
  ready: readonly TreeSuggestion[]
  fields: readonly FieldOption[]
  /** 全库标签（库序）：标签维度的完整二级名单；缺省只用现成的标签 */
  allTags?: readonly TagOption[]
  /** `select` 的选项（`_type` 的块类型值域由它来） */
  choices: (propId: string) => readonly { id: string; label: string }[]
}

/** 值层每族最多显示几条（族＝标签／属性值／引用／页；族序与旧菜单一致） */
export const READY_PER_FAMILY = 2

/** 菜单分组 id（`ui/overlay/group-titles.ts` 有对应标题，别把 id 直接露给用户） */
export const ADD_GROUP = {
  ready: 'dir/0-ready',
  axes: 'dir/0-axes',
  content: 'axis/content',
  tag: 'axis/tag',
  relation: 'axis/relation',
  time: 'axis/time',
  identity: 'axis/identity',
  blockType: 'dir/0-type',
  assetType: 'dir/0-asset',
} as const

/**
 * 值层的四个族：判据是**落成哪一行**（行种类），不是旧建议的分组 id。
 * 每族先取前 `READY_PER_FAMILY` 条带计数的；族内保持建议自己的序（标签／引用／页按条数，
 * 属性值按选项自己的序）。计数缺省或为 0 的不进值层（空结果没有「现成的」）。
 */
const READY_FAMILIES: readonly ((s: TreeSuggestion) => boolean)[] = [
  (s) => s.row.kind === 'tag',
  (s) => s.row.kind === 'prop',
  (s) => s.row.kind === 'ref',
  (s) => s.row.kind === 'is',
]

function pickReady(ready: readonly TreeSuggestion[]): TreeSuggestion[] {
  const out: TreeSuggestion[] = []
  for (const ofFamily of READY_FAMILIES) {
    let n = 0
    for (const s of ready) {
      if (n >= READY_PER_FAMILY) break
      if ((s.count ?? 0) > 0 && ofFamily(s)) {
        out.push(s)
        n += 1
      }
    }
  }
  return out
}

/** 「N 条」尾注：没有计数（或 0 条）就不写——不摆一个不携带信息的 0 */
function countHint(count: number | undefined): { hint?: string } {
  return count !== undefined && count > 0 ? { hint: t('ui.query.count', { count }) } : {}
}

export function addMenuModel(o: AddMenuInput): AddMenuModel {
  const actions = new Map<string, AddAction>()
  /** 叶子选项：登记去向并返回选项本身（一级维度不走这里——它没有直接去向） */
  const leaf = (id: string, label: string, row: TreeRow, extra: Partial<DirOption> = {}): DirOption => {
    actions.set(id, { row })
    return { id, label, ...extra }
  }

  /* ---------------------------------------------------------- 值层（现成的） */

  const readyOptions: DirOption[] = pickReady(o.ready).map((s) => {
    actions.set(s.id, s.dir === undefined ? { row: s.row } : { row: s.row, dir: s.dir })
    return {
      id: s.id,
      label: s.label,
      group: ADD_GROUP.ready,
      ...(s.icon !== undefined ? { icon: s.icon } : {}),
      ...(s.names !== undefined ? { names: s.names } : {}),
      ...(s.hint !== undefined ? { hint: s.hint } : {}),
    }
  })

  /* ---------------------------------------------------------- 维度：内容 */

  const contentChildren: DirOption[] = [
    leaf('axis:content:text', t('ui.query.add.content.text'), { kind: 'text', value: '', how: 'smart' }, { group: ADD_GROUP.content }),
    leaf('axis:content:mark', t('ui.query.add.content.mark'), { kind: 'mark', value: {} }, { group: ADD_GROUP.content }),
    leaf('axis:content:link', t('ui.query.add.content.link'), { kind: 'link', url: '' }, { group: ADD_GROUP.content }),
  ]

  /* ---------------------------------------------------------- 维度：标签 */

  /** 标签的条数（现成建议里有计数的那些；全库其余标签没有计数就不标） */
  const tagCounts = new Map<string, number>()
  for (const s of o.ready) {
    if (s.row.kind === 'tag' && s.row.value !== '' && s.count !== undefined) tagCounts.set(s.row.value, s.count)
  }
  const tagChildren: DirOption[] = []
  const seenTags = new Set<string>()
  const tagsByName = new Map<string, TagOption | null>()
  const registerName = (name: string, tag: TagOption): void => {
    const key = normalizeAlias(name)
    if (key === '') return
    if (!tagsByName.has(key)) tagsByName.set(key, tag)
    else if (tagsByName.get(key)?.id !== tag.id) tagsByName.set(key, null)
  }
  /** 二级标签行的 id 与现成值的标签 id 同形（`dir/0-tags:<id>`）：搜索把两级拉平时按 id 去重，只留一条 */
  const pushTag = (tag: TagOption): void => {
    if (tag.id === '') return
    registerName(tag.label, tag)
    for (const name of tag.names ?? []) registerName(name, tag)
    if (seenTags.has(tag.id)) return
    seenTags.add(tag.id)
    const id = `dir/0-tags:${tag.id}`
    actions.set(id, { row: { kind: 'tag', value: tag.id } })
    tagChildren.push({
      id,
      label: tag.label,
      icon: 'lucide:hash',
      group: ADD_GROUP.tag,
      ...(tag.names !== undefined ? { names: tag.names } : {}),
      ...countHint(tagCounts.get(tag.id)),
    })
  }
  // 这批结果里有的标签排前（建议自己的序＝条数降序），其余按库序
  for (const s of o.ready) {
    if (s.row.kind === 'tag' && s.row.value !== '') {
      pushTag({ id: s.row.value, label: s.label, ...(s.names !== undefined ? { names: s.names } : {}) })
    }
  }
  for (const tag of o.allTags ?? []) pushTag(tag)
  // 「任意标签」压轴：点它就是「有标签」这条完整条件（值位空＝存在量化）
  tagChildren.push(leaf('axis:tag:any', t('ui.query.add.tagAny'), { kind: 'tag', value: '' }, { group: ADD_GROUP.tag }))

  /* ---------------------------------------------------------- 维度：属性 */

  const propChildren: DirOption[] = []
  for (const f of o.fields) {
    // 块类型改住「身份 → 块类型」：同一个问题不在两处列（行内字段下拉不受影响）
    if (f.id === '_type') continue
    const id = `axis:prop:${f.id}`
    actions.set(id, { row: { kind: 'prop', field: f.id, op: 'eq', value: '' } })
    propChildren.push({
      id,
      label: withCoverage(f.label, f.count, f.total),
      group: isQueryableSystemProp(f.id) ? 'dir/2-system' : 'dir/1-props',
      ...(f.names !== undefined ? { names: f.names } : {}),
    })
  }

  /* ---------------------------------------------------------- 维度：关系 */

  const relationChildren: DirOption[] = [
    leaf('axis:relation:ref', t('ui.query.add.relation.ref'), { kind: 'ref', target: '' }, { group: ADD_GROUP.relation }),
    leaf('axis:relation:children', t('ui.query.add.relation.children'), { kind: 'children' }, { group: ADD_GROUP.relation }),
    leaf('axis:relation:is', t('ui.query.add.relation.is'), { kind: 'is', target: '' }, { group: ADD_GROUP.relation }),
  ]

  /* ---------------------------------------------------------- 维度：时间 */

  const timeChildren: DirOption[] = [
    leaf('axis:time:day', t('ui.query.kind.day'), { kind: 'day', date: '', rel: 0 }, { group: ADD_GROUP.time }),
    leaf(
      'axis:time:stamp',
      t('ui.query.kind.stamp'),
      { kind: 'stamp', field: ENGINE_CREATED, op: 'on', date: todayISO() },
      { group: ADD_GROUP.time },
    ),
  ]

  /* ---------------------------------------------------------- 维度：身份 */

  const identityChildren: DirOption[] = []
  for (const role of ROLE_KINDS) {
    const id = `axis:identity:role:${role}`
    actions.set(id, { row: { kind: 'role', role } })
    identityChildren.push({ id, label: roleText(role), group: ADD_GROUP.identity })
  }
  // 块类型的值域与「块类型」系统字段同源（`choices('_type')`＝身份角色＋类型声明）；
  // 身份角色那半已由上面问过，这里只留形状（正文块／分割线／露面／引文／代码块／图片／书／公式）
  const identityRoles = new Set<string>(IDENTITY_ROLES)
  for (const choice of o.choices('_type')) {
    if (identityRoles.has(choice.id)) continue
    const id = `axis:identity:type:${choice.id}`
    actions.set(id, { row: { kind: 'prop', field: '_type', op: 'eq', value: choice.id } })
    identityChildren.push({ id, label: choice.label, group: ADD_GROUP.blockType })
  }
  for (const kind of ASSET_KINDS) {
    const id = `axis:identity:asset:${kind}`
    actions.set(id, { row: { kind: 'asset', value: kind } })
    identityChildren.push({ id, label: assetText(kind), group: ADD_GROUP.assetType })
  }

  /* ---------------------------------------------------------- 一级：六个维度 */

  const axes: DirOption[] = [
    {
      id: 'axis:content',
      label: t('ui.query.axis.content'),
      hint: t('ui.query.axis.contentHint'),
      icon: 'lucide:type',
      group: ADD_GROUP.axes,
      children: contentChildren,
    },
    {
      id: 'axis:tag',
      label: t('ui.query.axis.tag'),
      hint: t('ui.query.axis.tagHint'),
      icon: 'lucide:hash',
      group: ADD_GROUP.axes,
      children: tagChildren,
    },
    {
      id: 'axis:prop',
      label: t('ui.query.axis.prop'),
      hint: t('ui.query.axis.propHint'),
      icon: 'lucide:sliders-horizontal',
      group: ADD_GROUP.axes,
      children: propChildren,
    },
    {
      id: 'axis:relation',
      label: t('ui.query.axis.relation'),
      hint: t('ui.query.axis.relationHint'),
      icon: 'lucide:corner-up-right',
      group: ADD_GROUP.axes,
      children: relationChildren,
    },
    {
      id: 'axis:time',
      label: t('ui.query.axis.time'),
      hint: t('ui.query.axis.timeHint'),
      icon: 'lucide:calendar',
      group: ADD_GROUP.axes,
      children: timeChildren,
    },
    {
      id: 'axis:identity',
      label: t('ui.query.axis.identity'),
      hint: t('ui.query.axis.identityHint'),
      icon: 'lucide:badge',
      group: ADD_GROUP.axes,
      children: identityChildren,
    },
  ]

  // 没有下一选的维度不占一级一行（空壳行点开是空菜单）；实际库里有系统槽兜底，属性不会空
  const options = [...readyOptions, ...axes.filter((a) => (a.children?.length ?? 0) > 0)]
  const compose = (q: string): readonly DirOption[] => {
    const text: DirOption = { id: 'text', label: t('ui.query.tree.addText', { q }), icon: 'lucide:type' }
    const wanted = normalizeAlias(q)
    if (wanted === '') return [text]
    const tag = tagsByName.has(wanted)
      ? tagsByName.get(wanted)
      : wanted.startsWith('#') ? tagsByName.get(wanted.slice(1)) : undefined
    if (!tag) return [text]
    const id = `notes:${tag.id}`
    actions.set(id, { row: { kind: 'ref', target: tag.id, path: 'pageDescendants' } })
    return [text, { id, label: t('ui.query.path.quickNotes', { tag: tag.label }), icon: 'lucide:list-tree' }]
  }
  return { options, actions, compose }
}
