/**
 * **触发表**：一个检索源，三种呈现入口。
 *
 * 形状是一张**数据表**（`ch → 源`），不是三处 `if`：
 *   加第四个触发字符 ＝ 在这里加一行 ＋ 在 `core/trigger.ts` 加它的边界判据。
 *
 * 每个源都是 `source(query) => Row[]`：**同步、只读内存森林**。
 * 判据是「换实现不改调用方」——`@` 今天是 `walkForest` ＋ `plainText` 线性扫，
 * 将来接全文索引时，换的是 `mention-rows.ts` 的 `mentionRows`，浮层与落点一行都不用动。
 *
 * ⚠️ 行上只放「选中了**谁**」（`Row.pick`），不放「选中之后插什么」：
 *    同一条 `#名` 行按 `↵` 与 `⌥↵` 落到不同结果（已有/新建标签行默认块标签，实例与纯页面行保留旧落点），
 *    那是触发字符那一栏的事。
 * ⚠️ `#` 源各行都带按键徽标（`shortcutHint`），只列键不写动作——各行按键含义由装配层 `pickRow` 决定。
 */
import {
  addressesOf,
  blockLabel,
  displayNameOf,
  findInForest,
  hasIdentity,
  hasList,
  iconOf,
  normalizeAlias,
  pureListOf,
  summaryText,
  primaryAliasOf,
  tagIdsOf,
  walkForest,
  type Block,
  type CtxKeys,
} from '../../core/index.ts'
import { resolveBindings } from '../../core/infra/bindings.ts'
import { t } from '../../core/infra/msg.ts'
import type { TriggerChar } from '../../core/infra/trigger.ts'
import { exactNameHit, matchedNameOf } from '../../core/search/match-source.ts'
import { markNameParts } from '../../core/search/query.ts'
import { matchScore } from '../../core/search/pinyin-match.ts'
import { rowsFromBindings, type Row } from '../../ui/overlay/layers.ts'
import { createTagChoice } from './name-choice.ts'
// 第二段（成员搜索）的判据住在 `member-rows.ts`（纯函数，可单测）；这里只取成员上限常量，
// 并把形状转发给装配层（`main.ts` 从这里拿 `memberRows`，与 `createTriggers` 同一个门面）。
import { INSTANCE_CAP } from './member-rows.ts'
// `@` 源的行也住在自己那份（纯判据，可单测——测试环境跑不了浮层那一份 DOM 装配）
import { mentionRows } from './mention-rows.ts'
export { INSTANCE_CAP, memberRows, type MemberTagRef } from './member-rows.ts'

/** 源能问到的东西：整片森林（现取）与浮层要用到的上下文键 */
export interface TriggerDeps {
  /** ⚠️ 现取而不是传值：换库（演示状态）之后这里必须拿到新库 */
  forest: () => readonly Block[]
  ctx: () => CtxKeys
  /** 键位提示（斜杠菜单右侧的徽标；各命令的键位在绑定表里） */
  keyHints: () => Map<string, string>
  /**
   * `#` 行的键位徽标（平台相关）：已有标签/新建标签行 `↵` 块标签 / `⌥↵` 行内标签 / `⇧↵` 成员搜索；
   * 实例行与纯页面行保留旧落点（见 `pickRow`）。
   *
   * ⚠️ 只列键、不写动作：实例行与纯页面行的按键含义和标签行不同，所以各行画同一串键位提示。
   */
  shortcutHint: string
  /** `@` 新建页行的第二落点徽标：`⌥↵` 建普通块（不建页） */
  newPageAltHint: string
  /**
   * 正在打字的那一块（`@` 源用它把自己排除在候选外）。
   *
   * 用户写了一半的正文自己含着 `@查询词` —— 线性扫会把它当成「一块命中查询词的块」，
   * 而点它等于「插一枚指向自己的引用」。这不是可引用的目标。
   */
  selfBlockId: () => string | null
  /**
   * 一块被引用的总次数（反链口径：只数引用边）。块行的出处旁用它当权威信号——
   * 同一段字可能出现在几块里，被引用得多的是「大家都在指的那块」。
   * 提供者是装配层传的（走关系索引查表）；源自己不认得索引长什么样。
   */
  refCount: (blockId: string) => number
  /**
   * `@` 候选的「最近选中」顺序（设备态选择历史，最新在前）。只用于**同档内**优先：
   * 精确地址、页/块分组、名字命中先于正文命中这些档位不因它重排——档位回答
   * 「为什么这一行在这里」，最近使用只回答「同一档里先看谁」。
   */
  recentIds: () => readonly string[]
  /**
   * **显式加入斜杠菜单的手动自动化**（装配层现算）：只有用户在自动化身体上亲手
   * 加入（库态 `slashPins`）的才出现——斜杠没有「未整理列全部」的口径，那是面板的。
   * 查询词已在提供方滤过（按自动化名）；当前块不可运行的行带 hint 并置灰。
   */
  slashAutomations: (query: string) => readonly SlashAutomationEntry[]
}

/** 斜杠里一条显式加入的手动自动化（提供方已滤过加入名单与查询词，源只管挂 pick） */
export interface SlashAutomationEntry {
  automationId: string
  label: string
  icon: string
  /** 不可运行的原因（灰态说明；可运行 ⇒ 缺省，与面板/右键菜单同一组文案 id） */
  hint?: string
  disabled?: boolean
}

export interface Trigger {
  ch: TriggerChar
  /** 浮层抬头 */
  title: string
  /** 一行都没有时的说法（**不是**「没有匹配项」那类通用话） */
  emptyText: string
  /** 这次要列哪些行（随输入重建）*/
  source: (query: string) => Row[]
}

/* ------------------------------------------------------------ 斜杠（命令源）*/

/**
 * 斜杠候选 ＝ 静态绑定行 ＋ 显式加入的手动自动化行（尾部一组）。
 *
 * 自动化行与绑定行同一条 pick 路：先抹 `/查询词`，再以 `slash` 上下文 invoke
 * `core.automation/run`——目标解析（当前块／块选区）与光标快照都在命令 handler 里，
 * 源不预先算目标（算了也是第二份答案）。加入名单与可运行性由装配层提供方现算。
 */
function slashRows(query: string, deps: TriggerDeps): Row[] {
  const bound = rowsFromBindings(resolveBindings('slash', deps.ctx(), { query }), deps.keyHints(), {
    showKeywords: true,
    query,
  }).map((row) => ({
    ...row,
    pick: { kind: 'command' as const, command: row.command ?? '', args: row.args },
  }))
  const autos = deps.slashAutomations(query).map(
    (e): Row => ({
      id: `slash/automation/${e.automationId}`,
      label: e.label,
      ...(query ? { parts: markNameParts(e.label, query) } : {}),
      hint: e.hint ?? '',
      icon: e.icon,
      group: 'slash/3-automation',
      command: 'core.automation/run',
      disabled: e.disabled === true,
      pick: { kind: 'command', command: 'core.automation/run', args: { automationId: e.automationId } },
    }),
  )
  return [...bound, ...autos]
}

/* ------------------------------------------------------------ 标签（`#` 源）*/

/**
 * `#` 源：**已有实例** ＋ **标签类** ＋ 一行「新建实例」。
 *
 * 三条候选只是**目标**；落点由行与按键共同决定：
 *   · 已有标签/新建标签行：`↵` 块标签（写宿主 `_tags`） / `⌥↵` 行内标签（`ref` 露面） / `⇧↵` 成员搜索
 *     （新建标签行的 `⇧↵` 仍就地建标签＋同名实例）；
 *   · 实例行：`↵` 引用那条记录（`ref` ＋ `flavor:'#'`） / `⌥↵` 归类 / `⇧↵` 成员搜索；
 *   · 纯页面行：`↵` 行内并同笔晋升 / `⌥↵` 归类 / `⇧↵` 成员搜索。
 *
 * ⚠️ 实例行与纯页面行保持既有语义，不随标签行默认键切换。
 * ⚠️ 空查询不列实例：`#` 刚敲下时先给「有哪些标签」，实例靠继续打字收窄；
 *    否则一屏就是全库带标签的块，滚滚不到底。
 * ⚠️ 实例行**排除身份块与空正文块**：
 *    · 身份块（页／标签／日记／定义／查询）的正文是名字或投影，不是「一次出现」的描述；
 *    · 空正文的成员多半是「刚被 chip 归类、还没写字」的宿主块 —— 引用它会显示「无标题」，
 *      这不是用户想提及的对象。正在打字的这一块也排除（引用自己没有意义）。
 */
function instanceRows(tags: readonly Block[], want: string, deps: TriggerDeps): Row[] {
  if (want === '') return []
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  /**
   * 命中的标签 id → **点名的那个名字**。hint 用这个名字，而不是主名：
   * 用户是用别名把这一行找出来的，行必须自证它为什么在这儿；身份仍是同一个标签。
   */
  const matched = new Map<string, string>()
  const exact = new Set<string>()
  for (const tag of tags) {
    const named = matchedNameOf(tag, want)
    if (!named) continue
    matched.set(tag.id, named.text)
    if (addressesOf(tag).includes(want)) exact.add(tag.id)
  }
  if (matched.size === 0) return []
  const selfId = deps.selfBlockId()
  const hits: { row: Row; modified: number }[] = []
  walkForest(deps.forest(), (b) => {
    if (b.id === selfId || hasIdentity(b)) return
    // 纯行内元素块（只有引用/链接）以呈现摘要为准——plainText 为空不代表块没有可读文本
    const name = summaryText(b.content, (id) => findInForest(deps.forest(), id)).trim()
    if (name === '') return
    const ids = tagIdsOf(b).filter((id) => matched.has(id))
    if (ids.length === 0) return
    // 一条记录可以带多个标签：用户逐字点名的那一个排在前面，⌥↵/⇧↵ 才落到他指的那一栏
    ids.sort((a, b) => Number(exact.has(b)) - Number(exact.has(a)))
    // 呈现摘要 ＋ 唯一兜底（与上面空判定同一份摘要文本）
    const label = blockLabel(b, (id) => findInForest(deps.forest(), id))
    // 实例行也带着「它属于哪个标签」：⌥↵ 归类、⇧↵ 进成员搜索都要用到这个名字
    const owner = byId.get(ids[0]!)
    const tagName = owner ? primaryAliasOf(owner) || displayNameOf(owner) : ''
    hits.push({
      modified: b.modified,
      row: {
        id: `retrieval/obj/${b.id}`,
        label: `#${label}`,
        hint: ids.map((id) => `#${matched.get(id) ?? displayNameOf(byId.get(id)!)}`).join('、'),
        icon: 'lucide:square-dashed',
        group: 'retrieval/1-instance',
        keyHint: deps.shortcutHint,
        pick: { kind: 'instance', id: b.id, name: label, tag: tagName, tagId: ids[0]! },
      },
    })
  })
  // 最近的在前：同一段文字可能有很多次出现，用户更可能想引用刚记下的那一条
  return hits.sort((a, b) => b.modified - a.modified).slice(0, INSTANCE_CAP).map((h) => h.row)
}

/* -------------------------------------------------- 成员搜索（`#` 的第二段）*/

// 判据住在 `member-rows.ts`（纯函数，可单测）；这里只转发装配层要用的形状。
// （import／export 都在文件头，`tagRows` 不经过它——成员搜索由装配层直接问 member-rows。）

/**
 * `#` 域的纯页面行：名字命中时才提前（空查询不倒页面——那不是类别清单，是对象清单）。
 * 行按身份画（页面图标），hint 明说「选中将成为标签」：在本域里用它即声明类别身份，
 * 晋升在落点同一笔事务里完成（`pick.promote`）；纯页面行保持既有映射
 * （`↵` 行内并晋升 / `⌥↵` 按名归类 / `⇧↵` 成员搜索），不随标签行默认键切换。
 * 返回的 `exact` 表示查询词逐字/拼音全称就是这张页的名字——此时不再给「新建标签」行
 * （那是同一目标的第二张脸，留着只会让人对着「新建」犹豫）。
 */
function pageTagRows(query: string, deps: TriggerDeps): { rows: Row[]; exact: boolean } {
  const want = normalizeAlias(query)
  if (want === '') return { rows: [], exact: false }
  const raw = query.trim()
  const hits: { row: Row; exactAddr: boolean; score: number; i: number }[] = []
  let exact = false
  let i = 0
  walkForest(deps.forest(), (b) => {
    if (pureListOf(b) !== 'page') return
    const named = matchedNameOf(b, raw)
    if (!named) return
    const canonical = primaryAliasOf(b) || displayNameOf(b).trim()
    const shown = named.isPrimary ? canonical : named.text
    const exactAddr = exactNameHit(b, raw)
    if (exactAddr) exact = true
    const pathHint = addressesOf(b).find((a) => a.includes('/')) ?? ''
    hits.push({
      exactAddr,
      score: matchScore(named.text, raw) ?? 0,
      i: i++,
      row: {
        id: `retrieval/pageTag/${b.id}`,
        label: `#${shown}`,
        parts: [{ text: '#' }, ...markNameParts(shown, raw)],
        hint: [t('ui.retrieval.pageAsTagHint'), pathHint].filter(Boolean).join(' · '),
        icon: iconOf(b) ?? 'lucide:file',
        group: 'retrieval/2-page',
        keyHint: deps.shortcutHint,
        pick: {
          kind: 'tag',
          id: b.id,
          name: canonical,
          promote: true,
          ...(named.isPrimary ? {} : { anchor: named.text }),
        },
      },
    })
  })
  hits.sort((a, b) => Number(b.exactAddr) - Number(a.exactAddr) || b.score - a.score || a.i - b.i)
  return { rows: hits.slice(0, INSTANCE_CAP).map((h) => h.row), exact }
}

function tagRows(query: string, deps: TriggerDeps): Row[] {
  const forest = deps.forest()
  // 候选、排序、新建行的口径和「插入标签」浮层只有一份（行形状仍由各自决定）
  const choice = createTagChoice(forest, {
    idPrefix: 'retrieval/tag',
    tagGroup: 'retrieval/2-tag',
    createGroup: 'retrieval/3-new',
    createFirst: false,
    keyHint: deps.shortcutHint,
    createIcon: 'lucide:plus',
    createId: (name) => `retrieval/newTag/${name}`,
    createLabel: (name) => t('ui.retrieval.newTag', { name }),
    createHint: (page) => (page ? t('ui.tagPicker.reuseHint') : t('ui.retrieval.newTagHint')),
  })
  const { rows: pageRows, exact: pageExact } = pageTagRows(query, deps)
  // 兼位的标签行在组标题下也会被读成纯标签——hint 补一句两面（只补信息增量，主名命中本就不写）
  const choiceRows = choice.rows(query).map((row) => {
    const pick = row.pick
    if (pick?.kind !== 'tag') return row
    const b = choice.byId(pick.id)
    if (!b || !hasList(b, 'page')) return row
    return { ...row, hint: [row.hint, t('ui.retrieval.bothFacets')].filter(Boolean).join(' · ') }
  })
  const hits = choiceRows.filter((r) => r.pick?.kind !== 'newTag')
  const create = pageExact ? [] : choiceRows.filter((r) => r.pick?.kind === 'newTag')
  return [...instanceRows(choice.blocks, normalizeAlias(query), deps), ...hits, ...pageRows, ...create]
}

/* ------------------------------------------------------------ 触发表 */

/**
 * 三行数据。`ch` 的**边界判据**在 `core/trigger.ts`（纯函数、被单测逐条钉）；
 * 这里只管「判定成立之后列什么」。
 */
export function createTriggers(deps: TriggerDeps): ReadonlyMap<TriggerChar, Trigger> {
  const table: Trigger[] = [
    {
      ch: '/',
      title: t('menu.title.slashFilter'),
      emptyText: t('ui.slash.empty'),
      source: (query) => slashRows(query, deps),
    },
    {
      ch: '#',
      title: t('ui.retrieval.tagTitle'),
      emptyText: t('ui.retrieval.tagEmpty'),
      source: (query) => tagRows(query, deps),
    },
    {
      ch: '@',
      title: t('ui.retrieval.mentionTitle'),
      emptyText: t('ui.retrieval.mentionEmpty'),
      source: (query) => mentionRows(query, deps),
    },
  ]
  return new Map(table.map((x) => [x.ch, x]))
}

export type { TriggerChar }
