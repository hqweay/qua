/**
 * **「选一个名字」**：候选判据 ＋ 一次打开只建一遍的目录 ＋ 浮层打开。
 *
 * 这个模块只回答两件事：**列出哪些候选**、**用户选了谁**。它不写库 ——
 * 「插进正文」「归到本块」「新建标签」都是调用方的落点，各自走自己的命令。
 *
 * 候选来源按 `kind` 一份路由：标签（只列标签块）、页、页＋标签、引用（全森林文档序）。
 * 四个来源共用同一套**名字匹配**（任一地址或显示名包含查询词）、同一套
 * **主地址排序**（`ref` 除外——引用选择器保持文档序，翻页找块的手感不换）、
 * 同一套隐藏／优先／子树收窄；差别只在枚举范围与行的投影（图标、前缀、分组）。
 *
 * 为什么要一个目录（`NameChoice`）而不是一个 `rows(query)` 纯函数：
 * 候选表与边图邻接表都在一次打开里**不变**（浮层是模态的，选中即关闭），
 * 而旧写法把 `buildAdjacency` 放在逐行的 `.map` 里，每行重建一次全库邻接表。
 * 目录把这两张表的建成点收成「打开这一刻」，失效点也就是关闭／重开 ——
 * 不是超时，也不是某个布尔标志。
 *
 * ⚠️ 浮层输入框里的组合期守卫住在 `ui/overlay/layers.ts`（所有菜单共用）：
 * 这个模块只负责「给一份当前查询词的行」，不碰 DOM、不碰按键。
 * ⚠️ 没有防抖：过滤是纯内存的，即时比延迟正确。
 */
import {
  addressesOf,
  allTags,
  buildAdjacency,
  descendantIds,
  blockLabel,
  displayNameOf,
  findByAlias,
  flatten,
  hasList,
  iconOf,
  normalizeAlias,
  parentsOf,
  primaryAliasOf,
  type Adjacency,
  type Block,
  type ForestWalker,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { markNameParts } from '../../core/search/query.ts'
import { fullNamePinyinEquals, matchScore } from '../../core/search/pinyin-match.ts'
import { matchedNameOf, type MatchedName } from '../../core/search/match-source.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'

/** 行的显示名：呈现摘要 ＋ 唯一兜底（标签/页恒有地址；防形状坏时不露裸 id） */
const rowName = (b: Block): string => blockLabel(b)

/** 候选来源：标签／页／页＋标签／引用（全森林） */
export type NameChoiceKind = 'tag' | 'page' | 'pageOrTag' | 'ref'

export interface NameChoiceOpts {
  /** 候选从哪儿来（默认 `tag`：全部标签） */
  kind?: NameChoiceKind
  /** 限定子树：只列这个根的下级（含根自己；按 `_belongsTo` 边） */
  rootId?: string
  /** 已选（单选场景就是「当前这个」）：不再出现在候选里 */
  selectedIds?: readonly string[]
  /** 排除项与 `selectedIds` 合并：不列出 */
  excludeIds?: readonly string[]
  /**
   * **候选白名单**：只列这些 id 的行（`ref` 的候选域从这儿进来）。
   *
   * `undefined` ＝ 不限制；**空集合 ＝ 真的没有候选**——两种答案分开表达，
   * 合成一个「有没有约束」的布尔再用真值判断，就会在「约束存在但一个成员都没有」时
   * 悄悄退回全部候选（那时用户看到的是「限制没生效」，比空清单更难查）。
   */
  onlyIds?: ReadonlySet<string>
  /**
   * `onlyIds` 的**软**档：白名单只收窄**空查询**的列表（＝默认范围），
   * 一旦输入查询词，域外的候选也列出来，域内的命中排在前面。
   *
   * 判据是「域只是方便筛的默认值，不是语义限制」：块引用就是这样——域外的块
   * 照样可以被引用，只是默认不摆在眼前。反过来，条件树的标签值是**硬**白名单
   * （只能在这些里选），所以那一档不传它。
   */
  onlyIdsSoft?: boolean
  /** 已用候选优先：这些 id 排在最前（其余保持既定顺序） */
  priorityIds?: readonly string[]
  /** 当前值的那一行标「当前」徽标（值选择器接住「现在选的是谁」） */
  currentId?: string
  /**
   * 是否给「新建」行：`tag` 源默认给（`false` 关掉）；`pageOrTag` 源只有显式传
   * `true` 才给（归属入口）——其余来源仍是「选已有」，不顺手改默认形状。
   */
  allowCreate?: boolean
  /** 新建行排在最前（默认 true，与插入标签的浮层一致） */
  createFirst?: boolean
  /** 行 id 前缀（默认：tag 源 `tagpick`、ref 源 `ref`、其余 `namepick`） */
  idPrefix?: string
  /** 标签行／新建行的分组（tag 源默认 `tagpick/1`、`tagpick/0`；页/标签身份组固定复用 `pick/1`、`pick/2`） */
  tagGroup?: string
  createGroup?: string
  /** 行尾按键徽标（`#` 浮层用） */
  keyHint?: string
  /** 成员计数（调用方给按 id 取数的函数 ⇒ 组件不为此扫库；只有 tag 源用） */
  memberCount?: (tagId: string) => number
  /** 新建行的文案／提示／图标／行 id（缺省是「插入标签」浮层那一套） */
  createLabel?: (name: string, page: Block | undefined) => string
  createHint?: (page: Block | undefined) => string
  createIcon?: string
  createId?: (name: string) => string
}

/** 主地址比较：`A/B` 与 `C/B` 的叶子相同，按叶子排会让两行看起来没有稳定顺序 */
const byPrimaryAddress = (a: Block, b: Block): number =>
  (addressesOf(a)[0] ?? displayNameOf(a).trim()).localeCompare(addressesOf(b)[0] ?? displayNameOf(b).trim())

/**
 * **候选枚举的一条路由**：枚举范围与既定顺序都在这里定，过滤／投影不在此。
 *
 * `ref` 刻意**不排序**：引用选择器保持文档序（深度优先），翻页找块的手感不换。
 */
function candidates(forest: readonly Block[], kind: NameChoiceKind): Block[] {
  const docOrder = flatten({ roots: [...forest] })
  switch (kind) {
    case 'tag':
      return allTags(forest).slice().sort(byPrimaryAddress)
    case 'page':
      return docOrder.filter((b) => hasList(b, 'page')).sort(byPrimaryAddress)
    case 'pageOrTag':
      return docOrder.filter((b) => hasList(b, 'page') || hasList(b, 'tag')).sort(byPrimaryAddress)
    case 'ref':
      return docOrder
  }
}

/** 查询词命中：任一地址或显示名命中（多词按同一名字里全含，与 `@` 页行共用一份判据） */
function matches(b: Block, want: string): boolean {
  return want === '' || matchedNameOf(b, want) !== null
}

/** 这个输入词对应的同名页（新建行会说明「复用它」；身份块的查找口径只有这一份） */
function pageForName(forest: readonly Block[], name: string): Block | undefined {
  if (name.trim() === '') return undefined
  return findByAlias(forest, name.trim(), (b) => hasList(b, 'page') && !hasList(b, 'tag'))
}

/**
 * 一个**打开期间**的候选会话。
 *
 * `rows(query)` 只做过滤／排序／投影：候选表与邻接表在构造时就建好了。
 * 库真在打开期间变了（理论上不发生）⇒ 关掉重开就是新的会话，即失效点。
 */
export interface NameChoice {
  /** 候选全集（已按来源的既定顺序排好） */
  readonly blocks: readonly Block[]
  readonly adj: Adjacency
  rows(query: string): Row[]
  /** 行 id（去掉前缀）→ 候选块（调用方要拿 id 时不必再扫一遍全库） */
  byId(id: string): Block | undefined
}

export function createNameChoice(
  forest: readonly Block[],
  opts: NameChoiceOpts = {},
  walk?: ForestWalker,
): NameChoice {
  const kind = opts.kind ?? 'tag'
  const blocks = candidates(forest, kind)
  const adj = buildAdjacency(forest, walk)
  const byId = new Map(blocks.map((b) => [b.id, b]))
  const hidden = new Set<string>([...(opts.selectedIds ?? []), ...(opts.excludeIds ?? [])])
  const only = opts.onlyIds ?? null
  const subtree = opts.rootId !== undefined ? descendantIds(opts.rootId, adj) : null
  const priority = new Set(opts.priorityIds ?? [])
  const idPrefix = opts.idPrefix ?? (kind === 'tag' ? 'tagpick' : kind === 'ref' ? 'ref' : 'namepick')
  const tagGroup = opts.tagGroup ?? 'tagpick/1'
  const createGroup = opts.createGroup ?? 'tagpick/0'

  // 已用优先：这些 id 按调用方给的顺序先出，其余保持既定顺序（`sort` 是稳定的）
  const ordered = (): Block[] => {
    const prefs = (opts.priorityIds ?? []).flatMap((id) => {
      const b = byId.get(id)
      return b ? [b] : []
    })
    return [...prefs, ...blocks.filter((b) => !priority.has(b.id))]
  }

  const parentHint = (b: Block): string => {
    const parents = parentsOf(b, adj)
    return parents.length > 0
      ? t('ui.tagPicker.hierarchy', { parents: parents.map((p) => `#${rowName(p)}`).join('、') })
      : ''
  }

  const countHint = (b: Block): string => {
    const count = opts.memberCount?.(b.id) ?? 0
    return count > 0 ? t('ui.tagPicker.members', { count }) : ''
  }

  /**
   * 行上的**来源**：这次点名的是别名时，主名仍要可见——它回答「这个别名指向谁」，
   * 也是 `⌥↵` 归类后 chip 会显示的那个名字。主名命中不写（没有信息增量）。
   */
  const aliasHint = (b: Block, hit: MatchedName | null): string =>
    hit !== null && !hit.isPrimary
      ? t('ui.nameChoice.aliasOf', { alias: hit.text, name: primaryAliasOf(b) || displayNameOf(b).trim() })
      : ''

  /** 当前值行的徽标：值选择器里「现在选的是谁」比通用键位徽标优先 */
  const keyHintOf = (b: Block): string | undefined =>
    opts.currentId !== undefined && b.id === opts.currentId ? t('ui.props.refCurrent') : opts.keyHint

  /**
   * 行投影：身份源（tag/page/pageOrTag）按身份画（标签带 `#`、页是文件），引用源按「是页还是块」画。
   * 页/标签身份组复用 `pick/1`／`pick/2`（分组标题表里已有）；引用组沿用块选择器的两组。
   *
   * 图标统一走 `iconOf`（指位链）：标签显式配了图标，改一处全库的候选行都跟随；
   * 普通块＝空白但占位（`''`）——页/块的区分由有图标/无图标继续承载。
   */
  const rowFor = (b: Block, query: string): Row => {
    const icon = iconOf(b) ?? ''
    const name = rowName(b)
    /**
     * 行显**命中的那个名字**，落点仍报 canonical 主名——展示与载荷分家。
     *
     * 过滤早已走全部地址（`matches`），但这里若一直画主名，副别名命中时行上看不到
     * 查询词、也没有高亮，读者只会以为「没搜到 / 搜错了」。别名命中⇒行显别名
     * （与 `@` 页行的 `pageRowOf` 同一口径）；主名/正文命中⇒照旧画 canonical。
     * `pick.name` 不跟展示走：归类与加标签按名重解析时用主名最稳，改名继续跟随。
     */
    const hit = query.trim() === '' ? null : matchedNameOf(b, query)
    const shown = hit !== null && !hit.isPrimary ? hit.text : name
    /** 命中标在名字上（`#` 是标签行的前缀，不参与匹配、也不标） */
    const marked = markNameParts(shown, query)
    const withHash = [{ text: '#' }, ...marked]
    if (kind === 'tag') {
      return {
        id: `${idPrefix}/${b.id}`,
        label: `#${shown}`,
        parts: withHash,
        hint: [aliasHint(b, hit), parentHint(b), countHint(b)].filter((s) => s !== '').join(' · '),
        icon,
        group: tagGroup,
        keyHint: keyHintOf(b),
        pick: {
          kind: 'tag',
          id: b.id,
          name: primaryAliasOf(b) || displayNameOf(b).trim(),
          // 副别名点名 ⇒ 正文引用这一处读点名的字；归类落点不消费（脸仍是主名）
          ...(hit !== null && !hit.isPrimary ? { anchor: hit.text } : {}),
        },
      }
    }
    if (kind === 'ref') {
      const isPage = hasList(b, 'page')
      return {
        id: `${idPrefix}/${b.id}`,
        label: shown,
        parts: marked,
        hint: [aliasHint(b, hit), isPage ? t('ui.props.refIsPage') : t('ui.props.refIsBlock')].filter((s) => s !== '').join(' · '),
        icon,
        group: isPage ? 'ref/1-page' : 'ref/2-block',
        keyHint: keyHintOf(b),
        pick: { kind: 'block', id: b.id, name, ...(hit !== null && !hit.isPrimary ? { anchor: hit.text } : {}) },
      }
    }
    const isTag = hasList(b, 'tag')
    return {
      id: `${idPrefix}/${b.id}`,
      label: isTag ? `#${shown}` : shown,
      parts: isTag ? withHash : marked,
      hint: [aliasHint(b, hit), parentHint(b)].filter((s) => s !== '').join(' · '),
      icon,
      group: isTag ? 'pick/2' : 'pick/1',
      keyHint: keyHintOf(b),
      pick: {
        kind: 'block',
        id: b.id,
        name: displayNameOf(b).trim(),
        ...(hit !== null && !hit.isPrimary ? { anchor: hit.text } : {}),
      },
    }
  }

  const rows = (query: string): Row[] => {
    const want = normalizeAlias(query)
    const soft = opts.onlyIdsSoft === true && want !== ''
    const scoped = ordered()
      .filter((b) => hidden.size === 0 || !hidden.has(b.id))
      // 硬白名单：域外一律不列。软白名单：只在**没输入查询词**时收窄 —— 默认范围
      .filter((b) => only === null || only.has(b.id) || soft)
    /** 软域的域内命中排前面：用户先看到「他配的那一片」，再看到全库的其它命中 */
    const white = only
    if (soft && white !== null) {
      const inDomain = (b: Block): number => (white.has(b.id) ? 0 : 1)
      scoped.sort((a, b) => inDomain(a) - inDomain(b))
    }
    const matched = scoped
      .filter((b) => subtree === null || subtree.has(b.id))
      .filter((b) => matches(b, want))
    /**
     * **逐字命中的地址置顶**：用户打出一个完整名字时，它就是这次最强的信号；
     * 不能因为另一块的主名里恰好包含同一串、又刚好排在前面而被压下去。
     * 只在有查询词时重排；空查询与 `ref` 的文档序原样保留。
     */
    const exactHits = new Set(want === '' ? [] : matched.filter((b) => addressesOf(b).includes(want)))
    /**
     * 其余命中按相关性打分排（字面整词 > 字面子串 > 拼音全称 > 拼音窗 > 子序）；
     * 平局保持既定顺序（地址序/文档序）。`ref` 源刻意不排：引用选择器的文档序手感不换。
     */
    const rest = matched.filter((b) => !exactHits.has(b))
    const scored =
      want !== '' && kind !== 'ref'
        ? rest
            .map((b) => ({ b, s: matchScore(matchedNameOf(b, want)?.text ?? '', want) ?? 0 }))
            .sort((x, y) => y.s - x.s)
            .map((x) => x.b)
        : rest
    const hits = [...matched.filter((b) => exactHits.has(b)), ...scored].map((b) => rowFor(b, query))

    // 「新建」行：tag 源默认有；pageOrTag 源由调用方显式开（归属入口按名新建）。
    // 其余来源仍是选已有，不该顺手造身份。
    const trimmed = query.trim()
    /* 字面 exact 或拼音全称 exact（`rb` = 日本完整首字母）都算「点了名」⇒ 不给新建行：
       用户打的正是已有名字的完整读音，Enter 应选已有，不是新建一个空名 */
    const exact =
      want !== '' &&
      blocks.some(
        (b) =>
          addressesOf(b).includes(want) ||
          fullNamePinyinEquals(primaryAliasOf(b) || displayNameOf(b), query),
      )
    const page = pageForName(forest, trimmed)
    const canCreate =
      kind === 'tag' ? opts.allowCreate !== false : kind === 'pageOrTag' && opts.allowCreate === true
    const create: Row[] =
      !canCreate || trimmed === '' || exact
        ? []
        : [
            {
              id: opts.createId ? opts.createId(trimmed) : `${idPrefix}/new`,
              label: opts.createLabel
                ? opts.createLabel(trimmed, page)
                : kind === 'pageOrTag'
                  ? t('ui.belongs.create', { name: trimmed })
                  : page
                    ? t('ui.tagPicker.reusePage', { name: trimmed })
                    : t('ui.tagPicker.create', { name: trimmed }),
              hint: opts.createHint
                ? opts.createHint(page)
                : page && kind === 'tag'
                  ? t('ui.tagPicker.reuseHint')
                  : '',
              icon: opts.createIcon ?? (kind === 'pageOrTag' ? 'lucide:file' : 'lucide:hash'),
              group: createGroup,
              keyHint: opts.keyHint,
              pick: { kind: 'newTag', name: trimmed },
            },
          ]

    return opts.createFirst === false ? [...hits, ...create] : [...create, ...hits]
  }

  return { blocks, adj, rows, byId: (id) => byId.get(id) }
}

/**
 * 选中结果：身份源给 id＋名字；引用源给块 id；新建（tag 源、显式开新建的 pageOrTag 源）给名字（与同名页的 id，便于调用方复用）
 */
export type NameChoicePick =
  | { kind: 'tag'; id: string; name: string }
  | { kind: 'block'; id: string; name: string }
  | { kind: 'create'; name: string; pageId?: string }

/** tag 源的选中结果：已有标签给 id＋地址；新建给名字（与同名页的 id，便于调用方复用） */
export type TagChoicePick =
  | { kind: 'tag'; id: string; name: string }
  | { kind: 'create'; name: string; pageId?: string }

export interface OpenNameChoiceOpts extends NameChoiceOpts {
  layers: Layers
  forest: readonly Block[]
  anchor: DOMRect | null
  title: string
  emptyText: string
  onPick: (pick: NameChoicePick) => void
  /** 入口按钮：给了它，同一颗按钮再点一次就是收起（与其它值选择器同一条手势） */
  trigger?: HTMLElement
  /**
   * 从**当前菜单的选中行**开子菜单（父层不关）；批量条的标签选择器用。
   * 非批量入口（属性行、触发补全）照旧开根菜单。
   */
  asChild?: boolean
}

/**
 * 打开「选一个名字」浮层。
 *
 * 目录在**打开这一刻**建一次，输入只做本地过滤；选中后关浮层，下一次打开才重建。
 */
export function openNameChoice(o: OpenNameChoiceOpts): void {
  const choice = createNameChoice(o.forest, o)
  const pick = (row: Row): void => {
    const p = row.pick
    if (p?.kind === 'tag') {
      o.onPick({ kind: 'tag', id: p.id, name: p.name })
      return
    }
    if (p?.kind === 'block') {
      o.onPick({ kind: 'block', id: p.id, name: p.name })
      return
    }
    if (p?.kind === 'newTag') {
      const page = pageForName(o.forest, p.name)
      o.onPick(page ? { kind: 'create', name: p.name, pageId: page.id } : { kind: 'create', name: p.name })
    }
  }
  if (o.asChild) {
    o.layers.openChildMenu({
      rows: choice.rows(''),
      title: o.title,
      searchable: true,
      emptyText: o.emptyText,
      onQuery: (q) => o.layers.setChildRows(choice.rows(q), q),
      onPick: (row) => pick(row),
    })
    return
  }
  o.layers.openMenu({
    rows: choice.rows(''),
    anchor: o.anchor,
    ...(o.trigger ? { trigger: o.trigger } : {}),
    title: o.title,
    searchable: true,
    focusSearch: true,
    emptyText: o.emptyText,
    width: MENU_WIDTHS.standard,
    onQuery: (q) => o.layers.setRows(choice.rows(q)),
    onPick: (row) => pick(row),
  })
}

// ---------------------------------------------------------------------------
// tag 源的薄壳：三个既有入口（条件树、插入标签、`#` 补全）的签名不变
// ---------------------------------------------------------------------------

/** tag 源的候选会话：`blocks` 就是标签表（按主地址排序） */
export interface TagChoice extends NameChoice {
  pageFor(query: string): Block | undefined
  tagById(id: string): Block | undefined
}

export function createTagChoice(
  forest: readonly Block[],
  opts: NameChoiceOpts = {},
  walk?: ForestWalker,
): TagChoice {
  const choice = createNameChoice(forest, { ...opts, kind: 'tag' }, walk)
  return {
    ...choice,
    pageFor: (query) => pageForName(forest, query),
    tagById: choice.byId,
  }
}

export interface OpenTagChoiceOpts extends Omit<OpenNameChoiceOpts, 'onPick'> {
  onPick: (pick: TagChoicePick) => void
}

/** tag 源的浮层：`kind` 固定，且 tag 源的行只会产出 `tag`／`create` 两种选中 */
export function openTagChoice(o: OpenTagChoiceOpts): void {
  openNameChoice({
    ...o,
    kind: 'tag',
    onPick: (pick) => {
      if (pick.kind === 'tag' || pick.kind === 'create') o.onPick(pick)
    },
  })
}
