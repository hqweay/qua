/**
 * **「关联到…」的候选行源**（划选气泡的逃逸口）。
 *
 * 与 `@` 源同形（`query => Row[]`），但意图不同：`@` 是「打着字顺手补一个名字」，
 * 这里是「已经选好一段字，要给它挑一个去处」。所以排序按**意图概率**：
 *   精确同名地址（默认项）→ 名字含该词的页/标签 → 正文含该词的块 → 新建。
 *
 * 行的 `parts` 吃结构化片段：块行走 `highlightSnippet`（以命中为中心开窗），
 * 名字行走 `markNameParts`（短文本不截窗）——浮层的 `<mark>` 渲染就是为这个形状准备的，
 * 不需要在第二处再拼一遍高亮。
 *
 * ⚠️ 只回答「列出哪些候选」，**不写库**：选中之后走 `core.editor/selection-to-ref`，
 *    建目标与替换正文在那一笔事务里。查询过程中零副作用（撤销栈里不该有搜索步）。
 *
 * ⚠️ 与 `@` 源一样是整片森林线性扫（临时实现）：目录在**一次打开**里建一遍，
 *    接索引时换掉这一处即可，接口与两个调用点都不变。
 */
import {
  blockLabel,
  displayNameOf,
  flatten,
  iconOf,
  isAddressable,
  summaryText,
  type Block,
} from '../../core/index.ts'
import { isLibraryDoc, isLibraryFolder } from '../../core/library/library.ts'
import { t } from '../../core/infra/msg.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { identityFacetOf } from '../../core/search/identity-name.ts'
import { highlightSnippet, markNameParts } from '../../core/search/query.ts'
import { blockTermsMatch, exactNameHit, matchedNameOf } from '../../core/search/match-source.ts'
import type { Row } from '../../ui/overlay/layers.ts'

/** 一组最多列这么多：划选的是一两个词，正文命中可能成百上千 */
const CAP = 10

function snippet(text: string): string {
  const s = text.trim().replace(/\s+/g, ' ')
  return s.length > 60 ? `${s.slice(0, 60)}…` : s
}

export interface SelectionRefRowsDeps {
  kb: KbClient
  /** 正在划选的宿主块：不进候选（引用自己没有意义） */
  selfId: string
}

export function selectionRefRows(deps: SelectionRefRowsDeps): (query: string) => Row[] {
  const { kb, selfId } = deps
  const find = (id: string) => kb.get(id)
  const all = flatten({ roots: [...kb.roots()] }).filter((b) => b.id !== selfId && !isLibraryFolder(b))
  const nameOf = (b: Block): string => displayNameOf(b).trim() || blockLabel(b, find) || snippet(summaryText(b.content, find))
  const trailOf = (b: Block): string => {
    const path = kb.pathOf(b.id)
    const trail = path
      .slice(0, -1)
      .map((x) => blockLabel(x, find))
      .filter((x) => x !== '')
    if (isLibraryDoc(path[0])) trail.unshift(t('ui.lib.searchTag'))
    return trail.length > 0 ? trail.join(' › ') : nameOf(b)
  }

  return (query: string): Row[] => {
    const raw = query.trim()
    const rows: Row[] = []

    /** ① 精确同名地址：老的一键行为在这里成为**默认项**（打开即选中，↵ 即完成） */
    const exact = raw === '' ? undefined : kb.resolveAlias(raw)
    if (exact && exact.id !== selfId) {
      const name = matchedNameOf(exact, raw)?.text ?? nameOf(exact)
      rows.push({
        id: `selref/exact/${exact.id}`,
        label: name,
        parts: markNameParts(name, raw),
        hint: t('ui.selRef.exactHint'),
        icon: iconOf(exact) ?? '',
        group: 'selref/1-exact',
        pick: { kind: 'block', id: exact.id, name },
      })
    }

    /** ② 页／标签身份：名字命中按名字行；名字没命中但正文/属性等命中仍收进同一组并按身份画 */
    let identityCount = 0
    const identityBodies: Row[] = []
    for (const b of all) {
      if (b.id === exact?.id || identityFacetOf(b) === null) continue
      if (identityCount >= CAP) break
      const hit = raw === '' ? null : matchedNameOf(b, raw)
      if (raw !== '' && !hit) {
        const shown = summaryText(b.content, find)
        if (shown.trim() === '' || !blockTermsMatch(b, find, raw)) continue
        identityCount++
        identityBodies.push({
          id: `selref/page/${b.id}`,
          label: snippet(shown),
          parts: highlightSnippet(shown, raw, 72),
          hint: trailOf(b),
          icon: iconOf(b) ?? '',
          group: 'retrieval/1-page',
          pick: { kind: 'block', id: b.id, name: nameOf(b) },
        })
        continue
      }
      identityCount++
      const name = hit?.text ?? nameOf(b)
      rows.push({
        id: `selref/page/${b.id}`,
        label: name,
        parts: markNameParts(name, raw),
        hint: trailOf(b),
        icon: iconOf(b) ?? '',
        group: 'retrieval/1-page',
        pick: { kind: 'block', id: b.id, name },
      })
    }
    rows.push(...identityBodies)

    /**
     * ③ 块：**名字命中**（带地址的普通块）与**正文命中**都收在块组；
     *    名字命中在前——它比「正文碰巧含这几个字」精确，不能被同组上限挤掉。
     *    正文行：片段高亮 ＋ 住哪（祖先链），同一段字出现几处也分得清。
     */
    const namedBlocks: Row[] = []
    const textBlocks: Row[] = []
    for (const b of all) {
      if (b.id === exact?.id || identityFacetOf(b) !== null) continue
      if (isAddressable(b)) {
        const hit = raw === '' ? null : matchedNameOf(b, raw)
        if (hit) {
          if (namedBlocks.length < CAP) {
            namedBlocks.push({
              id: `selref/block/${b.id}`,
              label: hit.text,
              parts: markNameParts(hit.text, raw),
              hint: trailOf(b),
              icon: iconOf(b) ?? '',
              group: 'retrieval/2-block',
              pick: { kind: 'block', id: b.id, name: hit.text },
            })
          }
          continue
        }
      }
      // 纯行内元素块以呈现摘要为准（plainText 为空不代表块没有可读文本）
      const shown = summaryText(b.content, find)
      if (shown.trim() === '') continue
      // 块文档判据（每词任一来源字面/发音）；行显示走呈现投影，引用锚文本才不会丢。
      if (!blockTermsMatch(b, find, raw)) continue
      if (textBlocks.length >= CAP) continue
      const parts = raw === '' ? [{ text: snippet(shown) }] : highlightSnippet(shown, raw, 72)
      textBlocks.push({
        id: `selref/block/${b.id}`,
        label: snippet(shown),
        parts,
        hint: trailOf(b),
        // 普通块＝空白但占位：页/块的区分由有图标/无图标承载
        icon: iconOf(b) ?? '',
        group: 'retrieval/2-block',
        pick: { kind: 'block', id: b.id, name: snippet(shown) },
      })
    }
    rows.push(...[...namedBlocks, ...textBlocks].slice(0, CAP))

    /**
     * ④ 新建：↵ 与一键默认同义（没有同名地址时就是建页），⌥↵ 强制建普通块。
     *    两种「新建」在这个模型里是同一个形状参数（打不打 `page` 露面），
     *    所以是一行 ＋ 修饰键，不是两行。
     *
     * **没有精确同名时排最前**：浮层首项预选，↵ 就严格等价于气泡那颗一键按钮
     * （有同名＝复用、没同名＝建页）。逃逸口因此不额外收一次决策的税。
     */
    if (raw !== '') {
      const fresh: Row = {
        id: 'selref/new',
        label: t('ui.selRef.new', { name: raw }),
        hint: t('ui.selRef.newHint'),
        icon: 'lucide:plus',
        group: 'retrieval/3-new',
        keyHint: t('ui.selRef.newKey'),
        pick: { kind: 'newPage', name: raw },
      }
      /* 拼音全称已是某页/标签的名字 ⇒ 输入指的是已有对象，新建行退到末尾（与精确同名同一待遇） */
      const pinyinExact = all.some(
        (b) => identityFacetOf(b) !== null && exactNameHit(b, raw),
      )
      if ((exact && exact.id !== selfId) || pinyinExact) rows.push(fresh)
      else rows.unshift(fresh)
    }
    return rows
  }
}
