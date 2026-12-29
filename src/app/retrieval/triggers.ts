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
 *    同一条 `#名` 行按 `↵` 与 `⌥↵` 落到不同结果（`#` 默认块标签、`##` 默认插实例胶囊，两者 `⌥↵` 显式行内标签），
 *    那是触发字符那一栏的事。
 * ⚠️ `#` 源各行都带按键徽标（`shortcutHint`），只列键不写动作——各行按键含义由装配层 `pickRow` 决定。
 */
import {
  addressesOf,
  aliasesOf,
  blockLabel,
  blockSummary,
  displayNameOf,
  hasList,
  iconOf,
  normalizeAlias,
  parentsOf,
  pureListOf,
  primaryAliasOf,
  walkForest,
  type Adjacency,
  type Block,
  type CtxKeys,
} from '../../core/index.ts'
import { descendantTagIds } from '../../core/identity/tag-tree.ts'
import { resolveBindings } from '../../core/infra/bindings.ts'
import { t } from '../../core/infra/msg.ts'
import type { TriggerChar } from '../../core/infra/trigger.ts'
import { exactNameHit } from '../../core/search/match-source.ts'
import { markNameParts } from '../../core/search/query.ts'
import { rowsFromBindings, type Row } from '../../ui/overlay/layers.ts'
import { createTagChoice } from './name-choice.ts'
// 第二段（成员搜索）的判据住在 `member-rows.ts`（纯函数，可单测）；这里只取成员上限常量，
// 并把形状转发给装配层（`main.ts` 从这里拿 `memberRows`，与 `createTriggers` 同一个门面）。
import { INSTANCE_CAP, type HashRowResult } from './member-rows.ts'
import {
  HASH_GROUP_CAP,
  bestBlockNameMatch,
  blockFieldsMatch,
  compareCoreRank,
  compareHashRanks,
  dedupeByNorm,
  isInstanceMemberCandidate,
  membershipTagIdsOf,
  recentRankMap,
  type HashMatchRank,
  type HashSortKey,
} from './hash-ranking.ts'
// `@` 源的行也住在自己那份（纯判据，可单测——测试环境跑不了浮层那一份 DOM 装配）
import { mentionRows } from './mention-rows.ts'
export { INSTANCE_CAP, memberResultOf, memberRows, type HashRowResult, type MemberTagRef } from './member-rows.ts'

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
  /**
   * 斜杠首屏「完整菜单（旧版，命令全保留）」入口：把当前浮层原地切到全量旧列表。
   * 未注入（测试夹具）时该入口仍显示，只是点击不做任何事。
   */
  slashFull?: () => void
  /** 「待办」行的键位徽标（默认库的切换待办自动化绑在 mod+enter） */
  todoKeyHint?: string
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
  /** 这次要列哪些行（随输入重建）；`full`＝斜杠菜单的「完整菜单（旧版）」全量口径 */
  source: (query: string, opts?: { full?: boolean }) => Row[]
  /** 带总量信息与成员模式（`##`）的查询 */
  result?: (query: string, opts?: { instanceOnly?: boolean; complete?: boolean }) => HashRowResult
}

/* ------------------------------------------------------------ 斜杠（命令源）*/

/**
 * 斜杠候选 ＝ 静态绑定行 ＋ 显式加入的手动自动化行（尾部一组）。
 *
 * 自动化行与绑定行同一条 pick 路：先抹 `/查询词`，再以 `slash` 上下文 invoke
 * `core.automation/run`——目标解析（当前块／块选区）与光标快照都在命令 handler 里，
 * 源不预先算目标（算了也是第二份答案）。加入名单与可运行性由装配层提供方现算。
 */
/**
 * 斜杠菜单 **常用六项**（设计稿 03）：首屏只摆短名单，名字干净、键帽右对齐；
 * 组名走「常用 / 结构」。其余命令不消失：继续打字按全量过滤，或点底部「完整菜单（旧版）」。
 * 每项用旧绑定行的真实 command/args 找回，不另写一份命令——旧菜单永远是全量那一份。
 */
const SLASH_COMMON: readonly { group: string; hint?: string; match: (r: Row) => boolean }[] = [
  { group: 'slash/0-common', match: (r) => r.command === 'core.editor/insert-page-ref' },
  {
    group: 'slash/0-common',
    match: (r) => r.command === 'core.editor/insert-block' && (r.args as { type?: string } | undefined)?.type === 'todo',
  },
  {
    group: 'slash/0-common',
    match: (r) => r.command === 'core.editor/insert-block' && (r.args as { type?: string } | undefined)?.type === 'quote',
  },
  {
    group: 'slash/1-structure',
    hint: 'code',
    match: (r) =>
      r.command === 'core.editor/insert-block' &&
      (r.args as { type?: string; lang?: string } | undefined)?.type === 'code' &&
      (r.args as { lang?: string } | undefined)?.lang === undefined,
  },
  {
    group: 'slash/1-structure',
    hint: 'hr',
    match: (r) => r.command === 'core.editor/insert-block' && (r.args as { type?: string } | undefined)?.type === 'divider',
  },
  { group: 'slash/1-structure', hint: 'query', match: (r) => r.command === 'core.query/insert' && r.args === undefined },
]

function slashCommonRows(all: readonly Row[], deps: TriggerDeps): Row[] {
  const out: Row[] = []
  for (const spec of SLASH_COMMON) {
    const found = all.find(spec.match)
    if (!found) continue
    const isTodo =
      found.command === 'core.editor/insert-block' && (found.args as { type?: string } | undefined)?.type === 'todo'
    out.push({
      ...found,
      group: spec.group,
      hint: spec.hint,
      // 「待办」的 ⌘⏎ 来自默认库的切换待办自动化键位；其它行沿用绑定表 keyHints 现算的键帽
      ...(isTodo && deps.todoKeyHint ? { keyHint: deps.todoKeyHint } : {}),
    })
  }
  out.push({
    id: 'slash/full-menu',
    label: t('ui.slash.fullMenu'),
    group: 'slash/4-full',
    icon: 'lucide:ellipsis',
    chevron: true,
    keepOpen: true,
    onActivate: () => deps.slashFull?.(),
  })
  return out
}

function slashRows(query: string, deps: TriggerDeps, full = false): Row[] {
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
  const all = [...bound, ...autos]
  // 首屏（空查询且未切完整菜单）＝常用短名单；继续打字照旧搜全量，兼容旧的一键入命令习惯
  if (!full && query.trim() === '') return slashCommonRows(all, deps)
  return all
}

/* ------------------------------------------------------------ 标签（`#` / `##` 源）*/

const EMPTY_RANK: HashMatchRank = {
  tier: 0,
  sub: 0,
  sourceRank: 0,
  pos: 0,
  score: 0,
  isPrimary: 0,
  text: '',
  isPrimaryName: true,
}

/** 一次遍历收齐整片已装载森林的 `byId` 表，避免循环内 `findInForest` 退化成 O(N²) */
function collectForestIndex(forest: readonly Block[]): {
  byId: Map<string, Block>
  all: Block[]
} {
  const byId = new Map<string, Block>()
  const all: Block[] = []
  walkForest(forest, (b) => {
    byId.set(b.id, b)
    all.push(b)
  })
  return { byId, all }
}

/**
 * `##` 成员候选：所有打了块标签的成员（普通块、页面、标签都入选），
 * 按所属标签名/别名、属性名值、正文与引用显示名全字段 AND 检索。
 */
function buildMemberGroup(
  all: readonly Block[],
  find: (id: string) => Block | undefined,
  forest: readonly Block[],
  adj: Adjacency,
  tags: readonly Block[],
  raw: string,
  deps: TriggerDeps,
  recent: ReadonlyMap<string, number>,
): { hits: { row: Row; sort: HashSortKey }[]; total: number } {
  const want = normalizeAlias(raw)

  const tagById = new Map(tags.map((tag) => [tag.id, tag]))
  const matchedTagRanks = new Map<string, HashMatchRank>()
  const matchedTagOwner = new Map<string, string>()
  const exactTagIds = new Set<string>()
  if (want !== '') {
    for (const tag of tags) {
      const rank = bestBlockNameMatch(tag, raw)
      if (!rank) continue
      matchedTagRanks.set(tag.id, rank)
      matchedTagOwner.set(tag.id, tag.id)
      if (exactNameHit(tag, raw)) exactTagIds.add(tag.id)
    }
    // 沿标签层级（`_belongsTo`）展开命中：下级标签的成员也归入上级标签检索，但直接命中优先
    for (const tag of tags) {
      const parentRank = matchedTagRanks.get(tag.id)
      if (!parentRank || matchedTagOwner.get(tag.id) !== tag.id) continue
      for (const kidId of descendantTagIds(tag.id, forest, adj)) {
        if (kidId === tag.id || matchedTagRanks.has(kidId)) continue
        matchedTagRanks.set(kidId, { ...parentRank, sub: parentRank.sub + 1 })
        matchedTagOwner.set(kidId, tag.id)
      }
    }
  }

  const selfId = deps.selfBlockId()
  const hits: { row: Row; sort: HashSortKey }[] = []
  let index = 0
  for (const b of all) {
    if (b.id === selfId || !isInstanceMemberCandidate(b)) continue
    const validTagIds = membershipTagIdsOf(b, tagById)
    if (validTagIds.length === 0) continue

    const readable = blockSummary(b, find).trim()
    if (readable === '') continue
    const fieldMatch =
      want === '' ? null : blockFieldsMatch(b, raw, find, readable === '' ? undefined : readable)
    const matchingTagIds =
      want === '' ? [] : validTagIds.filter((id) => matchedTagRanks.has(id))

    if (want !== '' && !fieldMatch && matchingTagIds.length === 0) continue

    // 选择用于排序、hint 与 `pick.tagId` 的最优所属标签：逐字点名优先，其次最优匹配等级，再原序
    const sortedTagIds =
      matchingTagIds.length > 0
        ? matchingTagIds.slice().sort((a, c) => {
            const ea = Number(exactTagIds.has(c)) - Number(exactTagIds.has(a))
            if (ea !== 0) return ea
            const ra = matchedTagRanks.get(a)!
            const rc = matchedTagRanks.get(c)!
            return ra.tier - rc.tier || ra.sub - rc.sub || ra.pos - rc.pos || rc.score - ra.score
          })
        : []
    const matchedDirectOrAnc = sortedTagIds[0]
    const bestTagId =
      matchedDirectOrAnc !== undefined
        ? (matchedTagOwner.get(matchedDirectOrAnc) ?? matchedDirectOrAnc)
        : validTagIds[0]!
    const bestTagRank: HashMatchRank | null =
      matchedDirectOrAnc !== undefined ? { ...matchedTagRanks.get(matchedDirectOrAnc)!, sourceRank: 1 } : null

    const ownRank = fieldMatch?.nameRank ?? null
    const effectiveRank: HashMatchRank = fieldMatch?.rank ?? bestTagRank ?? EMPTY_RANK
    const owner = tagById.get(bestTagId)!
    const tagName = primaryAliasOf(owner) || displayNameOf(owner)
    const aliases = aliasesOf(b)
    const label =
      ownRank && !ownRank.isPrimaryName && aliases.length > 0
        ? ownRank.text
        : blockLabel(b, find)
    const stableKey = primaryAliasOf(b) || label

    const ownAliasHint =
      ownRank && !ownRank.isPrimaryName && aliases.length > 0
        ? t('ui.nameChoice.aliasOf', { alias: ownRank.text, name: primaryAliasOf(b) || displayNameOf(b).trim() })
        : ''
    const tagHintNames =
      sortedTagIds.length > 0
        ? dedupeByNorm(
            sortedTagIds.map((id) => matchedTagRanks.get(id)?.text ?? displayNameOf(tagById.get(id)!)),
          )
        : [tagName]
    const hint = [ownAliasHint, tagHintNames.map((n) => `#${n}`).join('、')].filter(Boolean).join(' · ')
    hits.push({
      sort: {
        rank: effectiveRank,
        recentRank: recent.get(b.id) ?? Number.MAX_SAFE_INTEGER,
        modified: b.modified,
        stableKey,
        index: index++,
      },
      row: {
        id: `retrieval/obj/${b.id}`,
        label: `#${label}`,
        ...(ownRank ? { parts: [{ text: '#' }, ...markNameParts(label, raw)] } : {}),
        hint,
        icon: iconOf(b) ?? 'lucide:square-dashed',
        group: 'retrieval/1-instance',
        keyHint: deps.shortcutHint,
        pick: { kind: 'instance', id: b.id, name: label, tag: tagName, tagId: bestTagId },
      },
    })
  }

  hits.sort((a, b) => compareHashRanks(a.sort, b.sort))
  return {
    hits,
    total: hits.length,
  }
}

/* -------------------------------------------------- 成员搜索（`#` 的第二段）*/

// 判据住在 `member-rows.ts`（纯函数，可单测）；这里只转发装配层要用的形状。
// （import／export 都在文件头，`tagRows` 不经过它——成员搜索由装配层直接问 member-rows。）

/**
 * `#` / `##` 检索的统一入口（纯读已装载内存森林，零 I/O、零 DB 扫描）。
 *
 *   · `#`（普通模式）：**只检索标签与页面**，混排去重、相关度优先、同等相关度标签先于页面；
 *     页面匹配名/别名/属性/正文；仅因成员身份入选的普通块不入列，兼成员的页面/标签仍按自身身份可搜；
 *     无精确同名时末尾带「新建标签」行；
 *   · `##`（`instanceOnly: true`）：独立检索全部打了块标签的成员（普通块、页面、标签都入选），
 *     支持按所属标签名、属性名值、正文与引用显示名全字段 AND 检索；不列标签/页面/新建行，
 *     空查询列全部成员，无匹配不新建不降级 `#`。
 */
export function hashResultOf(
  query: string,
  deps: TriggerDeps,
  opts: { instanceOnly?: boolean; complete?: boolean } = {},
): HashRowResult {
  const forest = deps.forest()
  const raw = query.trim()
  const want = normalizeAlias(raw)
  const instanceOnly = opts.instanceOnly === true
  const complete = opts.complete !== false
  const recent = recentRankMap(deps.recentIds())
  const { byId, all } = collectForestIndex(forest)
  const find = (id: string) => byId.get(id)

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

  if (instanceOnly) {
    const memberGroup = buildMemberGroup(all, find, forest, choice.adj, choice.blocks, raw, deps, recent)
    const rows = memberGroup.hits.slice(0, INSTANCE_CAP).map((h) => h.row)
    return {
      rows,
      shown: rows.length,
      total: memberGroup.total,
      complete,
    }
  }

  // ① 标签组（含 `page+tag` 兼位：最高组优先，认领 id 防后续重复）
  const claimedIds = new Set<string>()
  const tagHits: { row: Row; sort: HashSortKey }[] = []
  let tagExact = false
  let tagIndex = 0
  for (const b of choice.blocks) {
    const match = want === '' ? null : blockFieldsMatch(b, raw, find, undefined)
    if (want !== '' && !match) continue
    const rank = match?.rank ?? EMPTY_RANK
    const nameRank = match?.nameRank ?? null
    claimedIds.add(b.id)
    if (want !== '' && exactNameHit(b, raw)) tagExact = true
    const canonical = primaryAliasOf(b) || displayNameOf(b).trim()
    const shown = nameRank && !nameRank.isPrimaryName ? nameRank.text : blockLabel(b, find)
    const aliasHint =
      nameRank && !nameRank.isPrimaryName
        ? t('ui.nameChoice.aliasOf', { alias: nameRank.text, name: canonical })
        : ''
    const parents = parentsOf(b, choice.adj)
    const parentHint =
      parents.length > 0
        ? t('ui.tagPicker.hierarchy', { parents: parents.map((p) => `#${blockLabel(p, find)}`).join('、') })
        : ''
    const bothHint = hasList(b, 'page') ? t('ui.retrieval.bothFacets') : ''
    tagHits.push({
      sort: {
        rank,
        recentRank: recent.get(b.id) ?? Number.MAX_SAFE_INTEGER,
        modified: 0,
        stableKey: addressesOf(b)[0] ?? canonical,
        index: tagIndex++,
      },
      row: {
        id: `retrieval/tag/${b.id}`,
        label: `#${shown}`,
        ...(want !== '' ? { parts: [{ text: '#' }, ...markNameParts(shown, raw)] } : {}),
        hint: [aliasHint, parentHint, bothHint].filter(Boolean).join(' · '),
        icon: iconOf(b) ?? '',
        group: 'retrieval/2-tag',
        keyHint: deps.shortcutHint,
        pick: {
          kind: 'tag',
          id: b.id,
          name: canonical,
          ...(nameRank && !nameRank.isPrimaryName ? { anchor: nameRank.text } : {}),
        },
      },
    })
  }
  tagHits.sort((a, b) => compareHashRanks(a.sort, b.sort))

  // ② 页面组（空查询不倒页面；非空时认领命中页 id，避免与同块双身份重复）
  const pageHits: { row: Row; sort: HashSortKey }[] = []
  let pageExact = false
  let pageIndex = 0
  if (want !== '') {
    for (const b of all) {
      if (claimedIds.has(b.id) || pureListOf(b) !== 'page') continue
      const match = blockFieldsMatch(b, raw, find, undefined)
      if (!match) continue
      const rank = match.rank
      const nameRank = match.nameRank
      claimedIds.add(b.id)
      if (exactNameHit(b, raw)) pageExact = true
      const canonical = primaryAliasOf(b) || displayNameOf(b).trim()
      const shown = nameRank && !nameRank.isPrimaryName ? nameRank.text : canonical
      const aliasHint =
        nameRank && !nameRank.isPrimaryName
          ? t('ui.nameChoice.aliasOf', { alias: nameRank.text, name: canonical })
          : ''
      const pathHint = addressesOf(b).find((a) => a.includes('/')) ?? ''
      pageHits.push({
        sort: {
          rank,
          recentRank: recent.get(b.id) ?? Number.MAX_SAFE_INTEGER,
          modified: 0,
          stableKey: addressesOf(b)[0] ?? canonical,
          index: pageIndex++,
        },
        row: {
          id: `retrieval/pageTag/${b.id}`,
          label: `#${shown}`,
          parts: [{ text: '#' }, ...markNameParts(shown, raw)],
          hint: [aliasHint, t('ui.retrieval.pageAsTagHint'), pathHint].filter(Boolean).join(' · '),
          icon: iconOf(b) ?? 'lucide:file',
          group: 'retrieval/2-page',
          keyHint: deps.shortcutHint,
          pick: {
            kind: 'tag',
            id: b.id,
            name: canonical,
            promote: true,
            ...(nameRank && !nameRank.isPrimaryName ? { anchor: nameRank.text } : {}),
          },
        },
      })
    }
    pageHits.sort((a, b) => compareHashRanks(a.sort, b.sort))
  }

  // ③ 新建标签行（精确命中已有标签或纯页面时隐藏，避免同一目标两张脸）
  const create: Row[] =
    raw === '' || tagExact || pageExact
      ? []
      : [
          {
            id: `retrieval/newTag/${raw}`,
            label: t('ui.retrieval.newTag', { name: raw }),
            hint: choice.pageFor(raw) ? t('ui.tagPicker.reuseHint') : t('ui.retrieval.newTagHint'),
            icon: 'lucide:plus',
            group: 'retrieval/3-new',
            keyHint: deps.shortcutHint,
            pick: { kind: 'newTag', name: raw },
          },
        ]

  const allGrouped: { row: Row; sort: HashSortKey; groupRank: number }[] = [
    ...tagHits.map((hit) => ({ ...hit, groupRank: 0 })),
    ...pageHits.map((hit) => ({ ...hit, groupRank: 1 })),
  ]
  allGrouped.sort(
    (a, b) =>
      compareCoreRank(a.sort.rank, b.sort.rank) ||
      a.groupRank - b.groupRank ||
      compareHashRanks(a.sort, b.sort),
  )
  const groupCounts = [0, 0]
  const grouped: { row: Row; sort: HashSortKey; groupRank: number }[] = []
  for (const hit of allGrouped) {
    if (groupCounts[hit.groupRank]! >= HASH_GROUP_CAP) continue
    groupCounts[hit.groupRank]! += 1
    grouped.push(hit)
  }
  const rows = [...grouped.map((h) => h.row), ...create]
  const shown = grouped.length
  const total = tagHits.length + pageHits.length
  return { rows, shown, total, complete }
}

function tagRows(query: string, deps: TriggerDeps): Row[] {
  return hashResultOf(query, deps).rows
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
      source: (query, opts) => slashRows(query, deps, opts?.full === true),
    },
    {
      ch: '#',
      title: t('ui.retrieval.tagTitle'),
      emptyText: t('ui.retrieval.tagEmpty'),
      source: (query) => tagRows(query, deps),
      result: (query, opts) => hashResultOf(query, deps, opts),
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
