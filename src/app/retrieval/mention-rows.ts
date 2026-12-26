/**
 * **`@` 源的行**：最匹配（精确地址）＋ 页 ＋ 标签 ＋ 块 ＋ 新建页。
 *
 * 为什么单独一份：第一段的触发表（`triggers.ts`）要装配斜杠命令的浮层行，
 * 而这一份是**纯判据**——只读森林、只产出行数据。分开才能被单测直接钉住
 * （测试环境跑不了浮层那一份 DOM 装配）。与 `member-rows.ts` 同一个分工。
 *
 * 三档确定性：查询词恰好是一个地址 ⇒ 最匹配（置顶）；**名字**里有它 ⇒ 页，
 * 或带地址的普通块（块组内排在正文命中之前）；**正文**里有它 ⇒ 块。
 * 「有没有名字」看的是**地址**（`_aliases`），不是页露面——页只是块的一种渲染。
 *
 * **词法只有一份**：按空白切词、全部成立（AND），名字走 `matchedNameOf`、
 * 块走检索文档判据（每词在任一来源字面或发音成立），与全局搜索同一个意思。
 * 行里的 `parts` 标出每个字面命中——候选行必须自证为什么命中，否则用户得打开每一行去确认。
 *
 * ⚠️ 线性扫：接口保持 `query => Row[]`，接全文索引时换这一个函数，浮层与落点都不动。
 * ⚠️ 标签进自己的组、不进「块」组：它的正文就是名字，按描述引用会读错对象。
 *    日记仍排除——它的身份是日期不是名字，没有可点的名。
 */
import {
  addressesOf,
  blockLabel,
  displayNameOf,
  findByAlias,
  findInForest,
  hasList,
  isAddressable,
  isJournal,
  summaryText,
  searchRefSummary,
  searchPathLabel,
  walkForest,
  type Block,
} from '../../core/index.ts'
import { isLibraryDoc, isLibraryRoot, libraryTitleOf } from '../../core/library/library.ts'
import { t } from '../../core/infra/msg.ts'
import { TRIGGER_QUERY_MAX } from '../../core/infra/trigger.ts'
import { identityFacetOf, type IdentityFacet } from '../../core/search/identity-name.ts'
import { highlightSnippet, markNameParts } from '../../core/search/query.ts'
import { blockTermsMatch, exactNameHit, matchedNameOf, type MatchedName } from '../../core/search/match-source.ts'
import { matchScore } from '../../core/search/pinyin-match.ts'
import type { Row } from '../../ui/overlay/layers.ts'

/** 每组最多列这么多：`@` 空查询就是「全部」，没有上限的话浮层永远滚不到底 */
const MENTION_CAP = 20

/** 这一份判据能问到的东西（`TriggerDeps` 的子集，测试可以只实现它） */
export interface MentionDeps {
  forest: () => readonly Block[]
  /** 正在打字的这一块：它的正文里还留着 `@查询词`，引用自己没有意义 */
  selfBlockId: () => string | null
  /** 一块被引用的总次数（块行出处旁的消歧信号：同一段字可能出现在几块） */
  refCount: (blockId: string) => number
  /** 新建页行的第二落点徽标（`⌥↵` 建普通块） */
  newPageAltHint: string
  /** `@` 里最近选中过的 id（设备态选择历史，最新在前）；缺省＝没有历史 */
  recentIds?: () => readonly string[]
}

/** 候选行指向的块 id（只认会落到块上的那几种 pick；命令行没有 id） */
function idOfPick(row: Row): string {
  const pick = row.pick
  if (!pick) return ''
  return pick.kind === 'page' || pick.kind === 'block' || pick.kind === 'tag' ? pick.id : ''
}

/**
 * **`@` 的目标身份**：一个块在这里算什么——页、标签、块，还是根本不是目标。
 *
 * 露面是**集合**（`_lists`）且**可兼位**：`hasList(b, 'tag')` 只回答「戴没戴标签这格露面」，
 * 不是「是不是标签」。兼位时页先行（它在 `@` 里按页提及，与既有口径一致），
 * 纯标签有自己的组——查找池不按 facet 分家，`@` 只决定排名与引用风味。
 *
 * 这一份是目标资格的唯一判据：精确置顶、正文收集、最近补行三处共用，
 * 不各写一遍排除条件（第一版三处里两处写成了 `hasList('tag')`）。
 */
function mentionTargetOf(b: Block): 'page' | 'tag' | 'block' | null {
  const facet = identityFacetOf(b)
  if (facet === 'page') return 'page'
  if (isJournal(b) || isLibraryRoot(b)) return null
  if (facet === 'tag') return 'tag'
  return 'block'
}

/** 一行候选连同它在这一档里的相关性分数（档位仍由分组决定，分数只排档内） */
interface ScoredRow {
  row: Row
  score: number
}

/**
 * **档内排序：相关性分在前，最近选中其次，文档序兜底**。
 *
 * 只动**同一档内部**的顺序：精确地址、页/块分组、名字命中先于正文命中这些档位
 * 回答的是「为什么这一行在这里」；档内先看匹配质量（字面整词 > 拼音全称 > 子序），
 * 同分时最近用过的先出，没记过的保持文档序（稳定排序）。
 */
function ranked(entries: ScoredRow[], recent: readonly string[]): Row[] {
  if (entries.length < 2) return entries.map((e) => e.row)
  const rank = new Map(recent.map((id, i) => [id, i]))
  return entries
    .map((e, i) => ({ e, i, r: rank.get(idOfPick(e.row)) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => b.e.score - a.e.score || a.r - b.r || a.i - b.i)
    .map((x) => x.e.row)
}

/** 行上用一段正文当名字：截短，别把一行撑成一段 */
function snippet(text: string): string {
  const s = text.trim().replace(/\s+/g, ' ')
  return s.length > 60 ? `${s.slice(0, 60)}…` : s
}

/** 块行的出处：来源根名 ＋ 被引次数（0 次不占位）——同一段字可能出现在几处，用户要能分清 */
function blockHint(b: Block, root: Block | undefined, deps: MentionDeps): string {
  const top = root ?? b
  const rootName = isLibraryDoc(top)
    ? [t('ui.lib.searchTag'), top.id === b.id ? '' : libraryTitleOf(top)].filter(Boolean).join(' › ')
    : top.id !== b.id && hasList(top, 'page')
      ? displayNameOf(top)
      : ''
  const refs = deps.refCount(b.id)
  return refs > 0 ? [rootName, t('ui.retrieval.refCount', { n: refs })].filter(Boolean).join(' · ') : rootName
}

/**
 * 精确命中的那一行：行显**用户点名的那个名字**。
 *
 * 名字的读法只有一份——与页行共用 `matchedNameOf`（主名优先 / 别名显别名 /
 * 路径取叶子）。别名命中时插入写 `anchor` 覆盖层，落点与页行同一口径。
 */
function exactRowOf(b: Block, raw: string, deps: MentionDeps): Row {
  const named = matchedNameOf(b, raw)
  const find = (id: string) => findInForest(deps.forest(), id)
  const name = named?.text ?? blockLabel(b, find)
  const displayName = named?.text ?? searchPathLabel(b, find)
  const facet = identityFacetOf(b)
  const isPage = facet === 'page'
  const isPureTag = facet === 'tag'
  const both = isPage && hasList(b, 'tag')
  return {
    id: `retrieval/exact/${b.id}`,
    label: isPureTag ? `#${name}` : name,
    parts: markNameParts(isPureTag ? `#${displayName}` : displayName, raw),
    // 与划选转引用的「最匹配」同一句：这是同一个状态，不该有两种说法；兼位顺带说清两面
    hint: both ? `${t('ui.selRef.exactHint')} · ${t('ui.retrieval.bothFacets')}` : t('ui.selRef.exactHint'),
    icon: isPage ? 'lucide:file' : isPureTag ? 'lucide:hash' : 'lucide:list-tree',
    group: 'retrieval/1-exact',
    pick: {
      kind: isPage ? 'page' : isPureTag ? 'tag' : 'block',
      id: b.id,
      name,
      // 别名点名 ⇒ 这一处就读点名的字（页与块同一口径）；主名不带，继续跟随改名
      ...(named && !named.isPrimary ? { anchor: named.text } : {}),
    },
  }
}

/**
 * **身份行**：`@` 的页组/标签组与页候选共用的唯一构造（facet 是参数，不是两份函数）。
 *
 * 行显**命中的名字**：主名命中仍是主名（`blockLabel` 兜底防形状坏——身份块恒有地址）；
 * 别名命中显别名——用户是用这个名字把它找出来的。别名点名时 `pick.anchor` 带上同一句
 * （`@` 落进正文的引用就用它当显示字）；主名命中不带，引用继续跟随改名。
 * 标签行只多 `#` 前缀自证身份（pick 报 `tag`、组归标签）——落点仍是普通引用，
 * 引用标签这个对象，不把它当类别写进正文。兼位的页行如实说两面。
 */
function identityRowOf(
  b: Block,
  raw: string,
  named: MatchedName,
  forest: readonly Block[],
  facet: 'page' | 'tag',
): Row {
  const name = named.isPrimary ? blockLabel(b, (id) => findInForest(forest, id)) : named.text
  const pathHint = addressesOf(b).find((a) => a.includes('/')) ?? ''
  const isTag = facet === 'tag'
  return {
    id: `retrieval/${facet}/${b.id}`,
    label: isTag ? `#${name}` : name,
    // 名字是短文本：不截窗，所有查询词都标出来（与块行的片段高亮同一份判据）；`#` 不参与匹配
    parts: isTag ? [{ text: '#' }, ...markNameParts(name, raw)] : markNameParts(name, raw),
    hint: isTag
      ? pathHint
      : [hasList(b, 'tag') ? t('ui.retrieval.bothFacets') : '', pathHint].filter(Boolean).join(' · '),
    icon: isTag ? 'lucide:hash' : 'lucide:file',
    group: isTag ? 'retrieval/2-tag' : 'retrieval/1-page',
    pick: { kind: facet, id: b.id, name, ...(named.isPrimary ? {} : { anchor: named.text }) },
  }
}

/**
 * **正文/属性等非名字来源命中的页/标签行**：仍按身份归组、按页/标签落点，
 * 行显命中的描述片段（自证为什么命中），hint 报身份名（片段里没有名字）。
 */
function identityBodyRowOf(
  b: Block,
  raw: string,
  shownText: string,
  forest: readonly Block[],
  facet: IdentityFacet,
): Row {
  const isTag = facet === 'tag'
  const name = blockLabel(b, (id) => findInForest(forest, id))
  const both = hasList(b, 'page') && hasList(b, 'tag')
  return {
    id: `retrieval/${facet}/${b.id}`,
    label: snippet(shownText),
    parts: highlightSnippet(searchRefSummary(b.content, (id) => findInForest(forest, id)), raw, 72),
    hint: [isTag ? `#${name}` : name, both ? t('ui.retrieval.bothFacets') : ''].filter(Boolean).join(' · '),
    icon: isTag ? 'lucide:hash' : 'lucide:file',
    group: isTag ? 'retrieval/2-tag' : 'retrieval/1-page',
    pick: { kind: facet, id: b.id, name },
  }
}

/**
 * **「新建页面」行**（`@` 与页候选共用的构造）。
 *
 * 判据用**地址**而不是「这一屏有没有行」：正文命中了几行，不代表用户想点名的那个名字
 * 已经存在；`Foo` 对 `Foobar` 只是正文包含，不能拦住建 `Foo` 这个页。
 * 同名**页**已经存在 ⇒ 不产这一行（那一行就是已有页本身）；同名落在别的形态上
 * （普通块 / 标签）⇒ 这一行改说「会复用」，落点仍是同一个「找到或创建」。
 *
 * `altHint` 只给有第二落点的面（`@` 的 `⌥↵` 建普通块）；没有插入点的地方没有第二落点。
 */
function newPageRowOf(raw: string, forest: readonly Block[], altHint?: string): Row | null {
  if (raw === '') return null
  if (findByAlias(forest, raw, (b) => hasList(b, 'page'))) return null
  /* 拼音全称已是某页的名字（`rb` = 日本的完整首字母）⇒ 输入指的是已有页，不给「新建页面」行 */
  let pinyinExact = false
  walkForest(forest, (b) => {
    if (!pinyinExact && hasList(b, 'page') && exactNameHit(b, raw)) pinyinExact = true
  })
  if (pinyinExact) return null
  const existing = findByAlias(forest, raw)
  return {
    id: `retrieval/newPage/${raw}`,
    label: t('ui.retrieval.newPage', { name: raw }),
    hint: existing ? t('ui.retrieval.newPageReuseHint') : t('ui.retrieval.newPageHint'),
    icon: 'lucide:plus',
    group: 'retrieval/3-new',
    ...(altHint === undefined ? {} : { keyHint: altHint }),
    pick: { kind: 'newPage', name: raw },
  }
}

/**
 * **页候选**（`core.page/new` 打开的那一张面）：输入即找页、`↵` 去那儿；没有同名页时
 * 多一行「新建页面」。
 *
 * 与 `@` 的页组共用同一份行构造与同一份判据（`matchedNameOf`），差别只有两条：
 * ① 空查询列**最近改过的页**（这里要「一跳就走」；`@` 的空查询不承担这个职能）；
 * ② 没有插入点，所以不产块行、也不画 `⌥↵` 徽标。
 *
 * 排序：**精确地址第一**（点名的对象比「名字里含这几个字」强），其余按 `modified` 新在前。
 * 「新建页面」行排第一——按下这个键的默认意图是建；它只在没有同名页时出现，
 * 所以「同名页已经在场」时第一条就是那一页，不会指错。
 */
export interface PagePickerDeps {
  forest: () => readonly Block[]
}

export function pagePickerRows(query: string, deps: PagePickerDeps): Row[] {
  const raw = query.trim().slice(0, TRIGGER_QUERY_MAX)
  const forest = deps.forest()
  const exactId = raw === '' ? undefined : findByAlias(forest, raw, (b) => hasList(b, 'page'))?.id
  const hits: { row: Row; rank: number; modified: number }[] = []
  walkForest(forest, (b) => {
    if (!hasList(b, 'page')) return
    // 空查询＝全部页（没有命中可标，也就不做名字匹配）；非空按名字命中收窄
    const named: MatchedName | null =
      raw === '' ? { text: displayNameOf(b), isPrimary: true } : matchedNameOf(b, raw)
    if (!named) return
    hits.push({ row: identityRowOf(b, raw, named, forest, 'page'), rank: b.id === exactId ? 0 : 1, modified: b.modified })
  })
  hits.sort((a, b) => a.rank - b.rank || b.modified - a.modified)
  const rows = hits.slice(0, MENTION_CAP).map((h) => h.row)
  const newRow = newPageRowOf(raw, forest)
  return newRow ? [newRow, ...rows] : rows
}

export function mentionRows(query: string, deps: MentionDeps): Row[] {
  const raw = query.trim().slice(0, TRIGGER_QUERY_MAX)
  const forest = deps.forest()
  /** 块文档判定要按 id 现算名（标签/属性投影）：先收一张查找表，避免逐块扫森林 */
  const byId = new Map<string, Block>()
  walkForest(forest, (b) => {
    byId.set(b.id, b)
  })
  const pages: ScoredRow[] = []
  const tags: ScoredRow[] = []
  const namedBlocks: ScoredRow[] = []
  const textBlocks: ScoredRow[] = []
  const selfId = deps.selfBlockId()
  /**
   * **最近选中过的 id 不受上限挤掉**：上限是「候选面别滚不到底」，不是「先到先得」。
   *
   * 空查询尤其需要这条：没有查询词，「最近选中」是唯一能替用户收窄的信号；
   * 先按文档序收满 20 条再排序，会让最近用过的块永远进不来（实测第 21 块之后全不可见）。
   */
  const recent = deps.recentIds?.() ?? []
  /**
   * 收集时**最近用过的块不受上限约束**：它们排在文档序很后面时也得先进来，
   * 排序后再按显示上限收。放宽的是**收集**，不是**显示**（显示仍是 20 行）。
   */
  const recentSet = new Set(recent)
  const room = (n: number, id: string): boolean => n < MENTION_CAP || recentSet.has(id)
  /**
   * **精确地址置顶**：查询词逐字等于某个地址 ⇒ 这个对象是这次输入最强的信号，
   * 比「名字 / 正文包含这几个字」强。与划选转引用的候选同一判据（那边叫「最匹配」）。
   *
   * 只取 `@` 本来会列的目标（`mentionTargetOf` 一份判据，含纯标签）。回收站里的块由
   * `walkForest` 的默认口径跳过（删块连同整棵子树），这里不必另判。
   * 正在打字的自己排除的理由与下面那条相同。
   */
  const exact =
    raw === ''
      ? undefined
      : findByAlias(forest, raw, (b) => b.id !== selfId && mentionTargetOf(b) !== null)
  const exactRows: Row[] = exact ? [exactRowOf(exact, raw, deps)] : []
  walkForest(forest, (b, ctx) => {
    // 正在打字的这一块不进候选：它的正文里还留着 `@查询词`，而且「引用自己」没有意义
    if (b.id === selfId) return
    // 已经置顶 ⇒ 不再出现在页 / 块组里（同一个目标只给一行）
    if (b.id === exact?.id) return
    const target = mentionTargetOf(b)
    // 日记没有可点的名；兼位的页+标签仍按页走
    if (target === null) return
    /**
     * **空查询里最近选中的页/标签由下面的身份行补**（读名字）。
     * 不走正文路径，同一个目标才不会既是一条描述摘要、又是一条页行——
     * 用户刚在 `@` 里点过它，默认列表要读得到他认得的那个名字。
     * 纯标签空查询不倒全量：没有查询词时标签只从最近补行进来，与页组同一纪律。
     */
    if (raw === '' && target === 'tag') return
    if (raw === '' && target === 'page' && recentSet.has(b.id)) return
    const named = target === 'page' ? matchedNameOf(b, raw) : null
    if (named) {
      if (room(pages.length, b.id))
        pages.push({ row: identityRowOf(b, raw, named, forest, 'page'), score: matchScore(named.text, raw) ?? 0 })
      return
    }
    if (target === 'tag') {
      const tagNamed = matchedNameOf(b, raw)
      if (tagNamed) {
        if (room(tags.length, b.id))
          tags.push({ row: identityRowOf(b, raw, tagNamed, forest, 'tag'), score: matchScore(tagNamed.text, raw) ?? 0 })
        return
      }
      // 名字没命中时落回正文路径：描述/属性命中也仍按标签身份归组
    }
    if (raw !== '' && (target === 'page' || target === 'tag')) {
      const shownText = summaryText(b.content, (id) => byId.get(id))
      if (shownText.trim() === '' || !blockTermsMatch(b, (id) => byId.get(id), raw)) return
      const bucket = target === 'page' ? pages : tags
      if (!room(bucket.length, b.id)) return
      bucket.push({ row: identityBodyRowOf(b, raw, shownText, forest, target), score: 0 })
      return
    }
    /**
     * **名字命中**：地址（`_aliases`）是**任何块**的属性，不是页专属。带地址的普通块
     * 按名字命中时，行显那个名字、落在块组——它比「正文碰巧含这几个字」精确，所以
     * 排在正文命中之前，不能在同组上限里被正文行挤掉。
     */
    if (isAddressable(b)) {
      const hit = matchedNameOf(b, raw)
      if (hit) {
        if (room(namedBlocks.length, b.id)) {
          namedBlocks.push({
            row: {
              id: `retrieval/block/${b.id}`,
              label: hit.text,
              parts: markNameParts(hit.text, raw),
              hint: blockHint(b, ctx.path[0], deps),
              icon: 'lucide:list-tree',
              group: 'retrieval/2-block',
              // 副别名点名 ⇒ anchor 跟随点名的字；主名命中不带，引用继续跟随块名
              pick: { kind: 'block', id: b.id, name: hit.text, ...(hit.isPrimary ? {} : { anchor: hit.text }) },
            },
            score: matchScore(hit.text, raw) ?? 0,
          })
        }
        return
      }
    }
    // 纯行内元素块（正文为空、只有引用/链接）的可读文本在呈现摘要里，不在 plainText 里——
    // 空判定以摘要为准，否则这类块永远进不了候选；摘要同时就是行显示，算一次复用。
    const shownText = summaryText(b.content, (id) => byId.get(id))
    if (shownText.trim() === '') return
    // 多词是 AND（与全局搜索/扫描同一份语义）：每词在块文档的任一来源里字面或发音成立
    // （如名字命中 `zc` ＋ 属性命中 `rb`），空格不再被当成字面字符。
    if (!blockTermsMatch(b, (id) => byId.get(id), raw)) return
    if (!room(textBlocks.length, b.id)) return
    const display = searchRefSummary(b.content, (id) => byId.get(id))
    textBlocks.push({
      row: {
        id: `retrieval/block/${b.id}`,
        label: snippet(shownText),
      // 片段以**首个命中**为中心开窗并标出全部词——行必须自证为什么命中：
      // 只截正文头 N 字时，命中靠后的行看起来根本不含查询词。空查询没有命中可标，
      // 保留头部摘要（`label` 兜底），不必为一屏「全部」多算一份高亮。
      ...(raw !== '' ? { parts: highlightSnippet(display, raw, 72) } : display === shownText ? {} : { parts: [{ text: snippet(display) }] }),
        hint: blockHint(b, ctx.path[0], deps),
        icon: 'lucide:list-tree',
        group: 'retrieval/2-block',
        pick: { kind: 'block', id: b.id, name: snippet(shownText) },
      },
      // 正文组不打分（档位即排名）：分数只在名字档内排，0 让它保持文档序/最近序
      score: 0,
    })
  })
  /**
   * **无同名页 ⇒ 建页**（`⇧↵`／`⌥↵` 的两种落点由按键区分，行只报「建这个页」）。
   *
   * `@` 的第一落点是「插一枚指向它/新建它的引用」，所以这里画 `⌥↵` 的第二种建法；
   * 没有插入点的面（页候选）传 `altHint` 为空，那一格不画。
   */
  const newRow = newPageRowOf(raw, forest, deps.newPageAltHint)
  const newRows: Row[] = newRow ? [newRow] : []
  /**
   * **空查询时，最近用过的目标一定有一行**：它们可能压根进不了上面那几条道——
   * 空描述页（`text.trim() === ''` 直接跳过）、刚建好还没写字的块。
   * 空查询没有查询词，「最近引用过」是唯一能替用户收窄的理由。
   *
   * ⚠️ **只在空查询时补**：有查询词时「是否命中」才是入场券，拿最近使用把不命中的块
   *    塞进来，等于让一个与这次输入无关的块冒充搜索结果。
   */
  if (raw === '') {
    const landed = new Set<string>(
      [...pages, ...tags, ...namedBlocks, ...textBlocks].map((e) => idOfPick(e.row)),
    )
    for (const id of recent) {
      if (landed.has(id) || id === selfId) continue
      const b = findInForest(forest, id)
      if (!b) continue
      // 与正文收集同一份目标资格：日记没有身份行，兼位的页+标签按页走，纯标签有自己的行
      const target = mentionTargetOf(b)
      if (target === null) continue
      const isPage = target === 'page'
      const isTag = target === 'tag'
      const name = isPage || isTag ? displayNameOf(b) : blockLabel(b, (x) => findInForest(forest, x))
      if (name.trim() === '') continue
      landed.add(id)
      if (isPage || isTag) {
        // 身份行与有查询词时同一构造（合成主名命中）：最近补行不另写一份行形状
        const row = identityRowOf(b, '', { text: name, isPrimary: true }, forest, isPage ? 'page' : 'tag')
        ;(isPage ? pages : tags).push({ row, score: 0 })
      } else {
        namedBlocks.push({
          row: {
            id: `retrieval/block/${b.id}`,
            label: name,
            parts: [{ text: searchPathLabel(b, (x) => findInForest(forest, x)) }],
            hint: blockHint(b, undefined, deps),
            icon: 'lucide:list-tree',
            group: 'retrieval/2-block',
            pick: { kind: 'block', id: b.id, name },
          },
          score: 0,
        })
      }
    }
  }
  /**
   * **同档内先打分、再看最近选中的**：页组、标签组、名字命中、正文命中**各自**稳定重排，档位边界不动
   * （精确行仍第一、页标签依次在块前、名字命中仍先于正文命中、新建行仍最后），
   * 然后才按显示上限收——顺序反过来的话，最近用过的块会被文档序前 20 名挤掉。
   *
   * ⚠️ 名字命中与正文命中必须**分开**重排：合并后再重排，一个最近的正文命中会跳到
   *    名字命中之上，那正是「档位回答为什么这一行在这里」被最近使用盖掉。
   */
  return [
    ...exactRows,
    ...ranked(pages, recent).slice(0, MENTION_CAP),
    ...ranked(tags, recent).slice(0, MENTION_CAP),
    ...[...ranked(namedBlocks, recent), ...ranked(textBlocks, recent)].slice(0, MENTION_CAP),
    ...newRows,
  ]
}
