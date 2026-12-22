/**
 * **检索文档**：一块能被搜到的全部字，按「来源」分行。
 *
 * 这是 FTS 行、扫描降级、命中「经由」共用的**唯一答案**。它不服务 `{text}`：
 * `{text}` 问的是「作者写的文本里有没有这句话」（行 ＋ 代码身体），而检索文档问的是
 * 「这一块整体能不能被搜到」——后者包含别名、所属标签、属性名与可读值、引用目标名、锚文本。
 * 两个问题分开，才不会让一次查询条件的语义随索引来源扩张而漂移。
 *
 * 只收**这一块自己写的字**（`content`／`anchor`／`asset.label`）或**属于目标的现算名**
 * （`alias`／`tag`／`prop` 选项／`refTarget`）。`label` 是引用插入时的快照，不是这一块
 * 敲下的字，因此不进 `anchor` 行；图片的「图片」占位也不进 `asset` 行——占位是呈现层
 * 的兜底文案，不是这一块的内容。
 *
 * 纯函数：`get` 是唯一外部能力（批量索引传一次森林探测表，按 id 查询传读门面）。
 */
import { aliasesOf, authoredTextOf, isDeleted, primaryAliasOf, type Block } from '../model/model.ts'
import { allChoicesOf } from '../props/choices.ts'
import { propKindOf, propLabel } from '../props/props.ts'
import { displayNameOf, displayTextOf } from '../identity/alias.ts'
import { hasRefFlavor, refTakesLinkSearchRow, refTakesTagSearchRow } from '../model/ref-flavor.ts'
import { plainText } from '../model/runs.ts'
import { tagIdsOf } from '../identity/tags.ts'
import { parentIdsOf } from '../relations/hierarchy.ts'
import type { FtsSource } from './sources.ts'

/** 按 id 找块（索引／扫描共用；调用方决定 O(1) 查表还是先收探测集） */
export type FindBlock = (id: string) => Block | undefined

export interface SearchSourceText {
  source: FtsSource
  text: string
}

/**
 * 目标块的**全部名字**（可搜文本）：副别名也是地址，按主名投影会让
 * 「用副别名找带这个标签的块」永远落空——与目录的过滤同一个病。
 * 无地址 ⇒ 退显示文本（日记日期等投影名仍是仅有的名字）。
 */
function allNamesTextOf(b: Block): string {
  const aliases = aliasesOf(b)
  return aliases.length > 0 ? aliases.join(' ') : displayTextOf(b).trim()
}

/**
 * 一块的标签名清单（`_tags` 归属 ＋ 正文 `#名` 提及 ＋ `_belongsTo` 归属父，按出现顺序、去重、现算）。
 * tag 行文本与结果行的 `#标签` 可读片段共用这一份，避免两处各自决定标签读法。
 */
export function tagNamesOf(b: Block, get: FindBlock): string[] {
  const tagNames: string[] = []
  const seenTagNames = new Set<string>()
  const pushTagName = (t: Block | undefined): void => {
    if (!t || isDeleted(t)) return
    const n = allNamesTextOf(t)
    if (n.trim() === '' || seenTagNames.has(n)) return
    seenTagNames.add(n)
    tagNames.push(n)
  }
  for (const tid of new Set(tagIdsOf(b))) pushTagName(get(tid))
  for (const r of b.content) {
    if (r.t === 'ref' && r.to && refTakesTagSearchRow(r)) pushTagName(get(r.to))
  }
  for (const id of parentIdsOf(b)) pushTagName(get(id))
  return tagNames
}

/** 属性定义的可读名（属性名进可搜文本时用；裸定义 id 永不进文本） */
function propNameOf(def: Block | undefined): string {
  if (!def) return ''
  return (primaryAliasOf(def) || displayNameOf(def) || propLabel(def)).trim()
}

/**
 * 一块的检索文档。来源顺序固定（正文在最前，它是默认来路），空来源不产行。
 */
export function searchSourcesOf(b: Block, get: FindBlock): SearchSourceText[] {
  if (isDeleted(b)) return []
  const out: SearchSourceText[] = []

  // 行文本（标题/描述）与作者写的身体文本（代码文档）都是「这一块可搜的字」：
  // 代码块按标题或代码都能搜到。顺序＝行在前——结果行先读到的应该是标题。
  const content = authoredTextOf(b)
  if (content.trim() !== '') out.push({ source: 'content', text: content })

  const aliases = aliasesOf(b)
  if (aliases.length > 0) out.push({ source: 'alias', text: aliases.join(' ') })

  // 标签名：现算（解析不到的悬空 id 不产文本）。两个来源并成一行：
  // `_tags` 的归属 ＋ 正文里 `#名` 的提及（后者不写 `_tags`）。
  const tagNames = tagNamesOf(b, get)
  if (tagNames.length > 0) out.push({ source: 'tag', text: tagNames.join(' ') })

  // 属性名与属性值：值按定义块的 kind 投影（文本／日期原样、数字转串、选项／引用取现算名、
  // checkbox 不产文本）；属性名随有可读值的属性一起进同一来源。裸 id 永远不进索引。
  const propTexts: string[] = []
  const props = b.props ?? {}
  for (const name of Object.keys(props)) {
    if (name.startsWith('_')) continue
    const def = get(name)
    const text = propertySearchTextOf(def, props[name], get)
    if (text === null || text.trim() === '') continue
    const label = propNameOf(def)
    if (label !== '') propTexts.push(label)
    propTexts.push(text)
  }
  if (propTexts.length > 0) out.push({ source: 'prop', text: propTexts.join(' ') })

  // 链接与引用：外链取显示文本＋地址；引用取目标现算名。
  // 行内 `#名` 已经从 tag 行进来，这里跳过，避免同一个标签两种来路。
  const linkTexts: string[] = []
  for (const r of b.content) {
    if (r.t === 'link') {
      const s = `${r.v} ${r.url}`.trim()
      if (s !== '') linkTexts.push(s)
    } else if (r.t === 'ref' && r.to && refTakesLinkSearchRow(r)) {
      const t = get(r.to)
      if (!t || isDeleted(t)) continue
      const n = allNamesTextOf(t)
      if (n !== '') linkTexts.push(n)
    }
  }
  if (linkTexts.length > 0) out.push({ source: 'link', text: linkTexts.join(' ') })

  // 锚文本：用户在这一行敲下的显示名，所以它属于这一块、可搜。
  // `label` 是插入时刻的目标名快照，不是用户写的字，因此不并进来。
  const anchors: string[] = []
  const seenAnchors = new Set<string>()
  for (const r of b.content) {
    if (r.t !== 'ref' || hasRefFlavor(r) || typeof r.anchor !== 'string') continue
    const s = r.anchor.trim()
    if (s === '' || seenAnchors.has(s)) continue
    seenAnchors.add(s)
    anchors.push(s)
  }
  if (anchors.length > 0) out.push({ source: 'anchor', text: anchors.join(' ') })

  // 资产名：只收 run 上的文件名快照。没有快照就沉默——不索引「图片」占位
  // （那是呈现层的 i18n），也不去资产库现算文件名（那是宿主依赖，core 不该有）。
  const assetNames: string[] = []
  const seenAssets = new Set<string>()
  for (const r of b.content) {
    if (r.t !== 'asset') continue
    const s = (r.label ?? '').trim()
    if (s === '' || seenAssets.has(s)) continue
    seenAssets.add(s)
    assetNames.push(s)
  }
  if (assetNames.length > 0) out.push({ source: 'asset', text: assetNames.join(' ') })

  return out
}

/** 一格属性值里可能是块 id 的串（普通文本值也原样返回——认不认由投影函数按 kind 决定） */
export function idCandidatesOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
}

/**
 * 一个属性值的**可搜文本**（唯一投影：FTS 行与扫描降级都调这里）。
 *
 * 按定义块的 `_kind` 分派 —— **不按「值长得像 id」猜**：同一个字符串在不同 kind 下
 * 是选项 id、引用目标 id，或普通文本；猜错就会把裸 id 变成可搜词。
 *
 * 返回 `null` ＝ 这个值不产文本：
 *   · `checkbox` —— 布尔值不是词；索引 `false` 会让「没做」变成可搜命中；
 *   · 解析不到的目标／选项 —— 悬空 id 不是名字（索引 id 会让任意查询误命中）；
 *   · 非字符串的文本值 —— 形状不认识，不猜。
 *
 * 数组值逐项投影后拼接：多值属性不能只取第一项（否则第二项永远搜不到）。
 */
export function propertySearchTextOf(
  def: Block | undefined,
  value: unknown,
  find: FindBlock,
): string | null {
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const v of value) {
      const s = propertySearchTextOf(def, v, find)
      if (s !== null && s.trim() !== '') parts.push(s)
    }
    return parts.length === 0 ? null : parts.join(' ')
  }
  switch (def ? propKindOf(def) : 'text') {
    case 'checkbox':
      return null
    case 'number':
      return value === null || value === undefined ? null : String(value)
    case 'date':
      return typeof value === 'string' && value.trim() !== '' ? value : null
    case 'select': {
      if (typeof value !== 'string' || value === '') return null
      /**
       * 选项的现名住在**定义块的 `_choices`** 里（选项是记录，不是块）——
       * 值侧存的是记录 id，按块去找永远找不到。墓碑也要读得出名字：
       * 值指着已删选项的块仍然显示旧名，索引同理。
       */
      const record = def ? allChoicesOf(def).find((c) => c.id === value) : undefined
      if (record) {
        const name = record.label.trim()
        return name === '' ? null : name
      }
      // 遗留形状：选项曾是定义块的子块（值指向那个块的 id），老库里仍有这种块
      const choice = find(value)
      if (!choice || isDeleted(choice)) return null
      const name = plainText(choice.content).trim()
      return name === '' ? null : name
    }
    case 'ref': {
      if (typeof value !== 'string' || value === '') return null
      const target = find(value)
      if (!target || isDeleted(target)) return null
      const name = allNamesTextOf(target)
      return name === '' ? null : name
    }
    default:
      return typeof value === 'string' && value.trim() !== '' ? value : null
  }
}
