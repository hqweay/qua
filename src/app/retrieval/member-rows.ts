/**
 * **`#` 第二段（成员搜索）的行**：某个标签的成员（按**成员文本**过滤）＋ 一行「新建实例」。
 *
 * 为什么单独一份：第一段（`triggers.ts` 的 `tagRows`）的候选构建要引用浮层的行装配
 * （斜杠命令的绑定渲染），而这一份是**纯判据**——只读森林、只产出行数据。
 * 分开才能被单测直接钉住（测试环境跑不了浮层那一份 DOM 装配）。
 *
 * 与第一段的分工差异：
 *   · 第一段（`#`）查标签与页面；第二段是 `⇧↵` 进某个标签的成员搜索：标签已定，查询词匹配**成员文本**
 *     （呈现摘要投影：行内元素的文本按读者读法计入，纯引用/纯链接的成员也有文本）。
 *   · 「新建」行的目标也不同：第一段建**标签**，第二段建**实例**（名字＝输入文本）。
 *
 * 「成员」的定义与挂载区成员栏同一份（消费时一元）：打了这个标签（含下级标签，
 * core 的 `membersOf` 一份展开）∪ 声明了「属于这一块」的块。锚点不必此刻有 `tag` 面——
 * 纯页面当类别用时按 id 读得到的正是这一份，晋升留给落点那一笔。
 *
 * ⚠️ 线性扫与 `@` 源同款：接口保持 `query => Row[]`，接全文索引时换这一个函数。
 * ⚠️ 空查询不列「新建实例」行：名字是空的记录没有可读的正文，那一行只会引出怪结果。
 */
import {
  BELONGS_TO_PROP,
  aliasesOf,
  blockLabel,
  blockSummary,
  iconOf,
  membersOf,
  normalizeAlias,
  primaryAliasOf,
  prop,
  tagIdsOf,
  walkForest,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { fullNamePinyinEquals } from '../../core/search/pinyin-match.ts'
import { markNameParts } from '../../core/search/query.ts'
import type { Block } from '../../core/index.ts'
import type { Row } from '../../ui/overlay/layers.ts'
import {
  HASH_GROUP_CAP,
  blockFieldsMatch,
  compareHashRanks,
  isInstanceMemberCandidate,
  recentRankMap,
  type HashSortKey,
} from './hash-ranking.ts'

/** 实例／成员一栏的上限：不设的话浮层永远滚不到底（与第一段同一个数） */
export const INSTANCE_CAP = HASH_GROUP_CAP

/** 第二段锚定的标签：已有标签带 id；名字留作标题与兜底（标签在落点那一笔才建时还没有 id） */
export interface MemberTagRef {
  tagId?: string
  name: string
}

export interface HashRowResult {
  rows: Row[]
  shown: number
  total: number
  /** `true` = 结果集合已穷尽，总量与判重可信；`false` = 部分装载未扫描全部 */
  complete?: boolean
}

export function memberResultOf(
  tag: MemberTagRef,
  query: string,
  deps: MemberDeps,
  opts: { complete?: boolean } = {},
): HashRowResult {
  const complete = opts.complete !== false
  const rows: Row[] = []
  const raw = query.trim()
  const want = normalizeAlias(raw)
  const selfId = deps.selfBlockId()
  const recent = recentRankMap(deps.recentIds?.() ?? [])
  const exactExists = { hit: false }
  let total = 0
  if (tag.tagId) {
    const forest = deps.forest()
    const hits: { row: Row; sort: HashSortKey }[] = []
    /** 呈现摘要要按 id 现算名（引用目标名）：先收一张查找表，摘要解析 O(1) 查表 */
    const byId = new Map<string, Block>()
    walkForest(forest, (b) => {
      byId.set(b.id, b)
    })
    const find = (id: string) => byId.get(id)
    // 成员集合取 core 一份（`membersOf`：自已 ∪ 下级标签的成员，前提是锚点带 `tag` 面）。
    // 直连一支补锚点尚无 `tag` 面时（纯页面）已指向它的标签边——晋升前成员栏看不见它们，
    // 第二段先能选、选后落点事务补上面，口径在落点处合一。
    const memberIds = membersOf(tag.tagId!, forest)
    let index = 0
    walkForest(forest, (b) => {
      // 与标签成员栏对齐：只排除非记录身份（标签/日记/字段定义/查询/自动化），
      // 允许带 `page` 露面或别名的数据库成员入选。
      if (b.id === selfId || !isInstanceMemberCandidate(b)) return
      const tagged = memberIds.has(b.id) || tagIdsOf(b).includes(tag.tagId!)
      const belongs = prop<string[]>(b, BELONGS_TO_PROP)?.includes(tag.tagId!) ?? false
      if (!tagged && !belongs) return
      const readable = blockSummary(b, find).trim()
      if (readable === '') return
      const aliases = aliasesOf(b)
      if (
        want !== '' &&
        (normalizeAlias(readable) === want ||
          aliases.some((a) => normalizeAlias(a) === want) ||
          fullNamePinyinEquals(readable, raw))
      ) {
        exactExists.hit = true
      }
      const match =
        raw === '' ? null : blockFieldsMatch(b, raw, find, readable === '' ? undefined : readable)
      if (raw !== '' && !match) return
      const rank = match?.rank ?? null
      const nameRank = match?.nameRank ?? null
      const label = nameRank && !nameRank.isPrimaryName && aliases.length > 0 ? nameRank.text : blockLabel(b, find)
      const aliasHint =
        nameRank && !nameRank.isPrimaryName && aliases.length > 0
          ? t('ui.nameChoice.aliasOf', { alias: nameRank.text, name: blockLabel(b, find) })
          : ''
      const stableKey = primaryAliasOf(b) || label
      hits.push({
        sort: {
          rank: rank ?? {
            tier: 0,
            sub: 0,
            sourceRank: 0,
            pos: 0,
            score: 0,
            isPrimary: 0,
            text: label,
            isPrimaryName: true,
          },
          recentRank: recent.get(b.id) ?? Number.MAX_SAFE_INTEGER,
          modified: b.modified,
          stableKey,
          index: index++,
        },
        row: {
          id: `retrieval/obj/${b.id}`,
          label: `#${label}`,
          ...(raw !== '' ? { parts: [{ text: '#' }, ...markNameParts(label, raw)] } : {}),
          hint: [aliasHint, `#${tag.name}`].filter(Boolean).join(' · '),
          // 实例是普通块：空白但占位（iconOf 给显式图标让路——实例配了脸就跟着走）
          icon: iconOf(b) ?? '',
          group: 'retrieval/1-instance',
          pick: { kind: 'instance', id: b.id, name: label, tag: tag.name, tagId: tag.tagId! },
        },
      })
    })
    total = hits.length
    hits.sort((a, b) => compareHashRanks(a.sort, b.sort))
    rows.push(...hits.slice(0, INSTANCE_CAP).map((h) => h.row))
  }
  const shown = rows.length
  // 未穷尽时不提供「新建实例」，避免库里尚有未装载的同名成员却被误建第二条
  if (complete && raw !== '' && !exactExists.hit) {
    rows.push({
      id: `retrieval/newObj/${raw}`,
      label: t('ui.retrieval.newInstance', { name: raw }),
      hint: t('ui.retrieval.newInstanceHint', { tag: tag.name }),
      icon: 'lucide:plus',
      group: 'retrieval/3-new',
      pick: { kind: 'newObj', name: raw, tagId: tag.tagId, tag: tag.name },
    })
  }
  return { rows, shown, total, complete }
}

export function memberRows(tag: MemberTagRef, query: string, deps: MemberDeps): Row[] {
  return memberResultOf(tag, query, deps).rows
}

/** 成员搜索问得到的东西：整片森林（现取）与「正在打字的这一块」（排除自我引用） */
export interface MemberDeps {
  forest: () => readonly Block[]
  selfBlockId: () => string | null
  recentIds?: () => readonly string[]
}
