/**
 * 资料库目录：**一张入口表**，不是一批块。
 *
 * 树上的一行是「通往某个页面／标签的入口」，不是内容本身：同一页可以有好几个入口，
 * 挪动、移出入口都不碰那一页。入口是记录，挂在固定 id 的隐藏单例块上（`_docTree`），
 * 与引述类型表同一条判据——不写正文、不被提及、不成页 ⇒ 记录而不是块。
 * 于是搜索、反链、页清单、回收站、导出与 AI 读取**天生看不见它**，不用逐处去挡。
 *
 * 同步按记录拆格（`sync/cells.ts`），两台设备各加一行互不覆盖。同级序是记录自己的 `ord`，
 * 不是数组序：靠数组序的话，挪一行会让整张表的格都算改过，另一台同时改的别的行就被盖掉。
 *
 * 自动收录只存一条规则（`tag`），结果每次现算。只有在自动来的那一行下面手建了东西，
 * 那一行才落成记录（`auto`），id 由「上级入口＋目标」派生 ⇒ 两台设备各建一次仍是同一条。
 */
import { derivedId } from '../model/ids.ts'
import { hasList, type Block } from '../model/model.ts'
import { isValidOrd, ordBetween } from '../model/order.ts'
import { tagIdsOf } from '../identity/tags.ts'

export const DOC_TREE_PROP = '_docTree'
export const DOC_TREE_BLOCK_ID = derivedId('core', 'doc-tree')

export interface DocTreeEntry {
  id: string
  /** 指向的页面／标签 */
  ref: string
  /** 上级入口；空串＝第一层（笔记本） */
  parent: string
  /** 同级顺序键（分数索引） */
  ord: string
  /** 自动收录：直接打了这个标签的页面与标签都列在这一行下面 */
  tag?: string
  /** 这一行是自动收录来的，因为下面有手建内容才存了下来 */
  auto?: true
}

const isId = (v: unknown): v is string => typeof v === 'string' && v !== ''

function isEntry(v: unknown): v is DocTreeEntry {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return (
    isId(o.id) &&
    isId(o.ref) &&
    typeof o.parent === 'string' &&
    isValidOrd(o.ord) &&
    (o.tag === undefined || isId(o.tag)) &&
    (o.auto === undefined || o.auto === true)
  )
}

/** 写侧判据：逐条成形、id 唯一 */
export function isDocTreeValue(v: unknown): boolean {
  return Array.isArray(v) && v.every(isEntry) && new Set(v.map((x) => (x as DocTreeEntry).id)).size === v.length
}

/** 读侧逐条宽容：坏一条只丢一条，不连累整棵树 */
export function docTreeEntriesOf(block: Block | undefined): DocTreeEntry[] {
  const raw = block?.props?.[DOC_TREE_PROP]
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.filter((x): x is DocTreeEntry => isEntry(x) && !seen.has(x.id) && Boolean(seen.add(x.id)))
}

/** 树上只列页面与标签：普通块不因打了标签而上树 */
export function isDocTreeTarget(b: Block | undefined): b is Block {
  return b !== undefined && (hasList(b, 'page') || hasList(b, 'tag'))
}

export const autoEntryId = (parent: string, ref: string): string => derivedId('doc-tree', `${parent}/${ref}`)

/**
 * 一行的来历：
 *   manual 手动放的；auto 现在符合标签；
 *   kept 不再符合，但下面有手建内容所以留着；missing 目标已删，同样因为下面有内容才留着。
 */
export type DocTreeOrigin = 'manual' | 'auto' | 'kept' | 'missing'

export interface DocTreeNode {
  id: string
  ref: string
  block: Block | undefined
  parent: DocTreeNode | null
  depth: number
  kids: DocTreeNode[]
  origin: DocTreeOrigin
  /** 还没落成记录：在它下面手建东西之前要先落 */
  virtual: boolean
  rule: { tag: string; gone: boolean; count: number } | null
}

export interface DocTreeEnv {
  /** 活着的块（回收站里的读作 undefined） */
  get: (id: string) => Block | undefined
  /** 全部页面与标签（自动收录的候选） */
  targets: () => readonly Block[]
  /** 哪些块可以是一行；缺省＝页面与标签（资料库用同一套记录，挂的是文档与文件夹） */
  isTarget?: (b: Block | undefined) => boolean
}

export interface DocTree {
  roots: DocTreeNode[]
  byId: ReadonlyMap<string, DocTreeNode>
  /** 一个页面的全部入口，按树上的先后 */
  byRef: ReadonlyMap<string, readonly DocTreeNode[]>
}

/**
 * 记录 → 上级表，并解开坏结构。
 *
 * 两台设备同时把 A 拖进 B、把 B 拖进 A，合并后就是一个环，谁也到不了根。
 * 环里 id 最小的那一条提到第一层：每台设备算出同一个答案，两行都还找得到。
 * 上级已经不在（另一端删了它）⇒ 同样提到第一层，不丢这一端新加的内容。
 */
function parentsOf(entries: readonly DocTreeEntry[]): Map<string, string> {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const parent = new Map(entries.map((e) => [e.id, byId.has(e.parent) ? e.parent : '']))
  const settled = new Set<string>()
  for (const e of entries) {
    const trail: string[] = []
    let at = e.id
    while (at !== '' && !settled.has(at) && !trail.includes(at)) {
      trail.push(at)
      at = parent.get(at) ?? ''
    }
    if (at !== '' && !settled.has(at)) parent.set(trail.slice(trail.indexOf(at)).sort()[0]!, '')
    for (const id of trail) settled.add(id)
  }
  return parent
}

const byOrd = (a: DocTreeEntry, b: DocTreeEntry): number =>
  a.ord !== b.ord ? (a.ord < b.ord ? -1 : 1) : a.id < b.id ? -1 : 1

export function buildDocTree(entries: readonly DocTreeEntry[], env: DocTreeEnv): DocTree {
  const isTarget = env.isTarget ?? isDocTreeTarget
  const parent = parentsOf(entries)
  const under = new Map<string, DocTreeEntry[]>()
  for (const e of entries) {
    const key = parent.get(e.id) ?? ''
    const list = under.get(key)
    if (list) list.push(e)
    else under.set(key, [e])
  }
  for (const list of under.values()) list.sort(byOrd)
  const members = new Map<string, Block[]>()
  if (entries.some((e) => e.tag !== undefined)) {
    for (const b of env.targets()) {
      for (const tag of tagIdsOf(b)) {
        const list = members.get(tag)
        if (list) list.push(b)
        else members.set(tag, [b])
      }
    }
  }

  const byId = new Map<string, DocTreeNode>()
  const byRef = new Map<string, DocTreeNode[]>()

  /** `ids`：同一层里同一个目标的几条记录（两台设备各放了一次）合成一行，下级接在一起 */
  const childrenOf = (ids: readonly string[], owner: DocTreeNode | null, above: ReadonlySet<string>, rule: string | undefined): DocTreeNode[] => {
    const hits = rule === undefined ? [] : (members.get(rule) ?? [])
    const matched = new Set(hits.map((b) => b.id))
    const groups = new Map<string, DocTreeEntry[]>()
    for (const e of ids.flatMap((id) => under.get(id) ?? [])) {
      const g = groups.get(e.ref)
      if (g) g.push(e)
      else groups.set(e.ref, [e])
    }
    const out: DocTreeNode[] = []
    const make = (group: readonly DocTreeEntry[], ref: string, virtualId: string | null): void => {
      const block = env.get(ref)
      const live = isTarget(block)
      const manual = group.some((e) => e.auto !== true)
      const tag = group.find((e) => e.tag !== undefined)?.tag
      const node: DocTreeNode = {
        id: virtualId ?? group[0]!.id,
        ref,
        block: live ? block : undefined,
        parent: owner,
        depth: owner ? owner.depth + 1 : 0,
        kids: [],
        origin: !live ? 'missing' : manual ? 'manual' : matched.has(ref) ? 'auto' : 'kept',
        virtual: virtualId !== null,
        rule: tag === undefined ? null : { tag, gone: !isTarget(env.get(tag)), count: 0 },
      }
      const own = group.map((e) => e.id)
      node.kids = childrenOf(own.length > 0 ? own : [node.id], node, new Set([...above, ref]), node.rule?.gone === false ? tag : undefined)
      if (node.rule) node.rule.count = node.kids.filter((k) => matchesRule(k, tag!)).length
      // 不再符合标签／目标已删的那一行，只为下面的手建内容（或它自己的规则）留着
      if ((node.origin === 'kept' || node.origin === 'missing') && node.kids.length === 0 && node.rule === null) return
      out.push(node)
      for (const id of own.length > 0 ? own : [node.id]) byId.set(id, node)
      const list = byRef.get(ref)
      if (list) list.push(node)
      else byRef.set(ref, [node])
    }
    for (const [ref, group] of groups) make(group, ref, null)
    // 祖先链上已经有的不再展开一次，否则「自己收录自己」会一直往下长
    for (const b of hits) if (!groups.has(b.id) && !above.has(b.id)) make([], b.id, autoEntryId(ids[0] ?? '', b.id))
    return out
  }
  const roots = childrenOf([''], null, new Set(), undefined)
  // 子树先于自己登记进 byRef，这里按树上的先后重排一次
  const order = new Map<string, number>()
  walkDocTree(roots, (n) => void order.set(n.id, order.size))
  for (const list of byRef.values()) list.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
  return { roots, byId, byRef }
}

const matchesRule = (n: DocTreeNode, tag: string): boolean => n.block !== undefined && tagIdsOf(n.block).includes(tag)

/** 先序走一遍；回调返回 `false` ＝ 不进它的下级 */
export function walkDocTree(nodes: readonly DocTreeNode[], visit: (n: DocTreeNode) => boolean | void): void {
  for (const n of nodes) if (visit(n) !== false) walkDocTree(n.kids, visit)
}

/** 从第一层到上级（不含自己） */
export function docTreePath(node: DocTreeNode): DocTreeNode[] {
  const out: DocTreeNode[] = []
  for (let p = node.parent; p; p = p.parent) out.unshift(p)
  return out
}

/* ------------------------------------------------------------ 改动（纯函数：旧表 → 新表） */

export type DocTreeSpot = { parent: string; near?: { id: string; place: 'before' | 'after' } }

/** 沿上级把还没落成记录的自动行落下来（只可能是连着的一段：自动行没有自己的规则，最多一层） */
function settle(entries: readonly DocTreeEntry[], node: DocTreeNode | undefined): DocTreeEntry[] {
  if (!node?.virtual) return [...entries]
  const parent = node.parent?.id ?? ''
  return [...entries, { id: node.id, ref: node.ref, parent, ord: ordAt(entries, parent), auto: true }]
}

/** 落点的顺序键：夹在两侧同级之间；没给或给的是还没落成记录的自动行 ⇒ 末尾 */
function ordAt(entries: readonly DocTreeEntry[], parent: string, near?: DocTreeSpot['near']): string {
  const sibs = entries.filter((e) => e.parent === parent).sort(byOrd)
  const at = near ? sibs.findIndex((e) => e.id === near.id) : -1
  if (at < 0) return ordBetween(sibs.at(-1)?.ord ?? null, null)
  const i = near!.place === 'before' ? at : at + 1
  const lo = sibs[i - 1]?.ord ?? null
  // 两台设备可能在同一处各插一行、键撞在一起：往后找第一个真的更大的当上界
  const hi = sibs.slice(i).find((e) => lo === null || e.ord > lo)?.ord ?? null
  return ordBetween(lo, hi)
}

/** 这个目标能不能放到这里；`duplicate` 带上已有的那一行，界面直接带用户过去 */
export type DocTreeRefusal = { reason: 'cycle' } | { reason: 'duplicate'; at: string }

export function docTreeRefusal(tree: DocTree, ref: string, parent: string, moving?: string): DocTreeRefusal | null {
  const owner = parent === '' ? null : tree.byId.get(parent)
  for (let n = owner ?? null; n; n = n.parent) if (n.ref === ref || n.id === moving) return { reason: 'cycle' }
  const dup = (owner ? owner.kids : tree.roots).find((k) => k.ref === ref && k.id !== moving && !(k.origin === 'auto' && (k.virtual || moving === undefined)))
  return dup ? { reason: 'duplicate', at: dup.id } : null
}

export function addDocTreeEntry(entries: readonly DocTreeEntry[], tree: DocTree, entry: { id: string; ref: string }, spot: DocTreeSpot): DocTreeEntry[] {
  const base = settle(entries, tree.byId.get(spot.parent))
  // 自动来的那一行被用户亲手放了一次：同一条记录转成手动，下面的内容不动
  const same = base.find((e) => e.parent === spot.parent && e.ref === entry.ref && e.auto)
  if (same) return base.map((e) => (e === same ? pinned(e) : e))
  return [...base, { id: entry.id, ref: entry.ref, parent: spot.parent, ord: ordAt(base, spot.parent, spot.near) }]
}

const pinned = (e: DocTreeEntry): DocTreeEntry => {
  const { auto: _auto, ...rest } = e
  return rest
}

/** 挪一行（连同下级）；挪过的就是手动放的 */
export function moveDocTreeEntry(entries: readonly DocTreeEntry[], tree: DocTree, id: string, spot: DocTreeSpot): DocTreeEntry[] {
  const moving = entries.find((e) => e.id === id)
  if (!moving) return [...entries]
  const base = settle(entries, tree.byId.get(spot.parent))
  const ord = ordAt(base.filter((e) => e.id !== id), spot.parent, spot.near)
  // 位置不动、只换自己这一条：同步与撤销都只看见它变了
  return base.map((e) => (e.id === id ? { ...pinned(e), parent: spot.parent, ord } : e))
}

/** 移出一行：连同它下面的入口；页面本身一个字节不动 */
export function removeDocTreeEntry(entries: readonly DocTreeEntry[], id: string): DocTreeEntry[] {
  const self = entries.find((e) => e.id === id)
  // 同一层重复放过的几条在树上是一行，要走一起走
  const gone = new Set(entries.filter((e) => e.id === id || (self && e.parent === self.parent && e.ref === self.ref)).map((e) => e.id))
  for (let grew = true; grew; ) {
    grew = false
    for (const e of entries) if (!gone.has(e.id) && gone.has(e.parent)) grew = Boolean(gone.add(e.id))
  }
  return entries.filter((e) => !gone.has(e.id))
}

/** 设／停自动收录（`tag` 空串＝停用）；停用后自动来的行自己退场，手建的留着 */
export function setDocTreeRule(entries: readonly DocTreeEntry[], tree: DocTree, id: string, tag: string): DocTreeEntry[] {
  return settle(entries, tree.byId.get(id)).map((e) => {
    if (e.id !== id) return e
    const { tag: _tag, ...rest } = e
    return tag === '' ? rest : { ...rest, tag }
  })
}

/** 「收录失效」的那一行改成手动放的 */
export function pinDocTreeEntry(entries: readonly DocTreeEntry[], id: string): DocTreeEntry[] {
  return entries.map((e) => (e.id === id ? pinned(e) : e))
}
