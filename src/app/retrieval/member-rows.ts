/**
 * **`#` 第二段（成员搜索）的行**：某个标签的成员（按**成员文本**过滤）＋ 一行「新建实例」。
 *
 * 为什么单独一份：第一段（`triggers.ts` 的 `tagRows`）的候选构建要引用浮层的行装配
 * （斜杠命令的绑定渲染），而这一份是**纯判据**——只读森林、只产出行数据。
 * 分开才能被单测直接钉住（测试环境跑不了浮层那一份 DOM 装配）。
 *
 * 与第一段的两个分工差异：
 *   · 第一段的查询词匹配**标签名**，成员是「命中标签的全部成员」——成员自己的文本不参与；
 *     第二段反过来：标签已定，查询词匹配**成员文本**（呈现摘要投影：行内元素的文本按读者
 *     读法计入，纯引用/纯链接的成员也有文本）。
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
  prop,
  tagIdsOf,
  walkForest,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { exactNameHit, matchedNameOf } from '../../core/search/match-source.ts'
import { fullNamePinyinEquals, fuzzyNameTermsMatch } from '../../core/search/pinyin-match.ts'
import { markNameParts } from '../../core/search/query.ts'
import type { Block } from '../../core/index.ts'
import type { Row } from '../../ui/overlay/layers.ts'

/** 实例／成员一栏的上限：不设的话浮层永远滚不到底（与第一段同一个数） */
export const INSTANCE_CAP = 20

/** 第二段锚定的标签：已有标签带 id；名字留作标题与兜底（标签在落点那一笔才建时还没有 id） */
export interface MemberTagRef {
  tagId?: string
  name: string
}

export function memberRows(tag: MemberTagRef, query: string, deps: MemberDeps): Row[] {
  const rows: Row[] = []
  const raw = query.trim()
  const want = raw.toLowerCase()
  const selfId = deps.selfBlockId()
  const exactExists = { hit: false }
  if (tag.tagId) {
    const hits: { row: Row; modified: number }[] = []
    /** 呈现摘要要按 id 现算名（引用目标名）：先收一张查找表，摘要解析 O(1) 查表 */
    const byId = new Map<string, Block>()
    walkForest(deps.forest(), (b) => {
      byId.set(b.id, b)
    })
    const find = (id: string) => byId.get(id)
    // 成员集合取 core 一份（`membersOf`：自已 ∪ 下级标签的成员，前提是锚点带 `tag` 面）。
    // 直连一支补锚点尚无 `tag` 面时（纯页面）已指向它的标签边——晋升前成员栏看不见它们，
    // 第二段先能选、选后落点事务补上面，口径在落点处合一。
    const memberIds = membersOf(tag.tagId!, deps.forest())
    walkForest(deps.forest(), (b) => {
      if (b.id === selfId) return
      const tagged = memberIds.has(b.id) || tagIdsOf(b).includes(tag.tagId!)
      const belongs = prop<string[]>(b, BELONGS_TO_PROP)?.includes(tag.tagId!) ?? false
      if (!tagged && !belongs) return
      const name = blockSummary(b, find).trim()
      if (name === '') return
      // 身份块（页／标签…）的名字住在地址里：按地址全集匹配，副别名也要搜得到
      const named = aliasesOf(b).length > 0 ? matchedNameOf(b, raw) : null
      if (raw !== '' && named === null && !fuzzyNameTermsMatch(name, want)) return
      if (
        name.toLowerCase() === want ||
        fullNamePinyinEquals(name, query) ||
        (aliasesOf(b).length > 0 && exactNameHit(b, raw))
      ) {
        exactExists.hit = true
      }
      // 点名的别名要露出来自证（显示主名、搜索命中副别名时不能装作是主名命中的）
      const label = named && !named.isPrimary ? named.text : blockLabel(b, find)
      const aliasHint = named && !named.isPrimary
        ? t('ui.nameChoice.aliasOf', { alias: named.text, name: blockLabel(b, find) })
        : ''
      hits.push({
        modified: b.modified,
        row: {
          id: `retrieval/obj/${b.id}`,
          label: `#${label}`,
          ...(raw !== '' ? { parts: [{ text: '#' }, ...markNameParts(label, query)] } : {}),
          hint: [aliasHint, `#${tag.name}`].filter(Boolean).join(' · '),
          // 实例是普通块：空白但占位（iconOf 给显式图标让路——实例配了脸就跟着走）
          icon: iconOf(b) ?? '',
          group: 'retrieval/1-instance',
          pick: { kind: 'instance', id: b.id, name: label, tag: tag.name, tagId: tag.tagId! },
        },
      })
    })
    rows.push(...hits.sort((a, b) => b.modified - a.modified).slice(0, INSTANCE_CAP).map((h) => h.row))
  }
  const trimmed = query.trim()
  if (trimmed !== '' && !exactExists.hit) {
    rows.push({
      id: `retrieval/newObj/${trimmed}`,
      label: t('ui.retrieval.newInstance', { name: trimmed }),
      hint: t('ui.retrieval.newInstanceHint', { tag: tag.name }),
      icon: 'lucide:plus',
      group: 'retrieval/3-new',
      pick: { kind: 'newObj', name: trimmed, tagId: tag.tagId, tag: tag.name },
    })
  }
  return rows
}

/** 成员搜索问得到的东西：整片森林（现取）与「正在打字的这一块」（排除自我引用） */
export interface MemberDeps {
  forest: () => readonly Block[]
  selfBlockId: () => string | null
}
