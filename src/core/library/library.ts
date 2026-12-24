/**
 * 资料库：和大纲同一个库、互不混入的一片文档。
 *
 * · 只有一种东西：文档（露面 `doc`，不戴 `page`）⇒ 大纲的页清单、候选与目录看不见它们；
 *   名字就是正文第一行，不进全局地址空间，两边可以重名。能写字，也能往下装别的文档；
 *   「文件夹」只是下面装了东西的文档，不是另一种块。
 * · 目录是一张位置表，与大纲的「目录」同一种记录（`_docTree`：按记录同步、同级序是分数键），
 *   挂在自己的隐藏单例块上。这里的 `parent` 指的是**上级文档**（空串＝第一层），不是上级那一行：
 *   同一篇放在两处，下面的东西两处都在、改一处就是改两处。
 */
import { DOC_TREE_PROP, docTreeEntriesOf, type DocTree, type DocTreeEntry, type DocTreeNode } from '../doctree/doc-tree.ts'
import { derivedId } from '../model/ids.ts'
import { DOC_MODE_PROP, LISTS_PROP, hasList, isDeleted, mkBlock, type Block } from '../model/model.ts'
import { ordBetween } from '../model/order.ts'
import { plainText } from '../model/runs.ts'
import { applyStyle } from '../model/style.ts'
import { walkForest } from '../model/walk.ts'

/** 位置表的宿主，同时是「我的资料库」这一层自己 */
export const LIBRARY_ROOT_ID = derivedId('core', 'library-root')

type Get = (id: string) => Block | undefined

export const isLibraryRoot = (b: Block | undefined): boolean => b?.id === LIBRARY_ROOT_ID
export const isLibraryDoc = (b: Block | undefined): boolean => hasList(b, 'doc')

export const libraryTitleOf = (b: Block | undefined): string => (b ? plainText(b.content).trim() : '')

export function mkLibraryDoc(title: string): Block {
  const first = mkBlock('')
  applyStyle(first, 'p')
  return { ...mkBlock(title), children: [first], props: { [LISTS_PROP]: ['doc'], [DOC_MODE_PROP]: true } }
}

export function mkLibraryRoot(now: number): Block {
  return { id: LIBRARY_ROOT_ID, content: [], children: [], created: now, modified: now, props: { [DOC_TREE_PROP]: [] } }
}

/** `get` 要含软删：位置表的宿主就算进了回收站（另一端的旧版本删的），文档也得找得到 */
export const libraryEntriesOf = (get: Get): DocTreeEntry[] => docTreeEntriesOf(get(LIBRARY_ROOT_ID))

/* ------------------------------------------------------------------ 读：位置表 → 树 */

export interface LibraryNode extends DocTreeNode {
  /** 位置表里的那一条；上级放在两处时，同一条会画成两行（`id` 不同） */
  readonly entry: string
  readonly ord: string
  readonly parent: LibraryNode | null
  readonly kids: LibraryNode[]
}

export interface LibraryTree extends DocTree {
  roots: LibraryNode[]
  byId: { get: (id: string) => LibraryNode | undefined }
  /** 一篇的每一处（最浅的在前）；不在树上 ⇒ undefined */
  byRef: { get: (ref: string) => readonly LibraryNode[] | undefined }
}

/** 一处位置：坏结构已经解开，`parent` 一定活着或是第一层 */
interface Place {
  id: string
  ref: string
  parent: string
  ord: string
}

const byOrd = (a: Place, b: Place): number => (a.ord !== b.ord ? (a.ord < b.ord ? -1 : 1) : a.id < b.id ? -1 : 1)
const minId = <T extends { id: string }>(list: readonly T[]): T | undefined => list.reduce<T | undefined>((m, x) => (!m || x.id < m.id ? x : m), undefined)

function group<T>(list: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const x of list) {
    const at = out.get(key(x))
    if (at) at.push(x)
    else out.set(key(x), [x])
  }
  return out
}

/**
 * 每一篇活着的文档，至少要有一处走得到。两种情形会断：
 *   · 上级没了（删了、另一台设备删了）而它没有别处 ⇒ 提到最近一层活着的上级；
 *   · 两台设备各把一篇拖进另一篇，合起来成了环 ⇒ 环里 id 最小的那一处提到第一层。
 * 只改读法不改记录：上级恢复后各回原位；每台设备算出同一个答案。
 */
function placesOf(entries: readonly DocTreeEntry[], get: Get): Map<string, Place[]> {
  const alive = new Set(entries.filter((e) => isLibraryDoc(get(e.ref))).map((e) => e.ref))
  const records = group(entries, (e) => e.ref)
  const liveAbove = (start: string): string => {
    let at = start
    for (const seen = new Set<string>(); at !== '' && !alive.has(at); ) {
      if (seen.has(at)) return ''
      seen.add(at)
      at = minId(records.get(at) ?? [])?.parent ?? ''
    }
    return at
  }
  const places: Place[] = []
  for (const ref of alive) {
    const all = records.get(ref)!
    const sound = all.filter((e) => e.parent === '' || alive.has(e.parent))
    const kept = sound.length > 0 ? sound : [{ ...minId(all)!, parent: liveAbove(minId(all)!.parent) }]
    // 两台设备各放了一次同一处：画成一行
    for (const same of group(kept, (e) => e.parent).values()) {
      const e = [...same].sort(byOrd)[0]!
      places.push({ id: e.id, ref, parent: e.parent, ord: e.ord })
    }
  }

  const under = group(places, (p) => p.parent)
  const mine = group(places, (p) => p.ref)
  const reached = new Set<string>()
  const reach = (from: string): void => {
    for (const queue = [from]; queue.length > 0; ) for (const p of under.get(queue.pop()!) ?? []) if (!reached.has(p.ref)) queue.push((reached.add(p.ref), p.ref))
  }
  reach('')
  while (reached.size < mine.size) {
    let at = minId(places.filter((p) => !reached.has(p.ref)))!
    const trail: Place[] = []
    while (!trail.includes(at)) {
      trail.push(at)
      at = minId(mine.get(at.parent)!)!
    }
    const lifted = minId(trail.slice(trail.indexOf(at)))!
    under.set('', [...(under.get('') ?? []), { ...lifted, parent: '' }])
    under.set(lifted.parent, under.get(lifted.parent)!.filter((p) => p !== lifted))
    reached.add(lifted.ref)
    reach(lifted.ref)
  }
  for (const list of under.values()) list.sort(byOrd)
  return under
}

/** 下级按需展开：几篇互相交错地放在一起时，全展开的行数会成倍地涨 */
export function buildLibraryTree(entries: readonly DocTreeEntry[], get: Get): LibraryTree {
  const under = placesOf(entries, get)
  const kidsOf = (ref: string, owner: LibraryNode | null): LibraryNode[] => {
    const above = new Set<string>()
    for (let n = owner; n; n = n.parent) above.add(n.ref)
    return (under.get(ref) ?? []).filter((p) => !above.has(p.ref)).map((p) => nodeOf(p, owner))
  }
  const nodeOf = (p: Place, owner: LibraryNode | null): LibraryNode => {
    let kids: LibraryNode[] | null = null
    const node: LibraryNode = {
      id: owner ? `${owner.id}/${p.id}` : p.id,
      entry: p.id,
      ord: p.ord,
      ref: p.ref,
      block: get(p.ref),
      parent: owner,
      depth: owner ? owner.depth + 1 : 0,
      get kids() {
        return (kids ??= kidsOf(p.ref, node))
      },
      origin: 'manual',
      virtual: false,
      rule: null,
    }
    return node
  }
  const roots = kidsOf('', null)
  const byRef = new Map<string, LibraryNode[]>()
  let level = roots
  while (level.length > 0) {
    const next: LibraryNode[] = []
    for (const n of level) {
      const seen = byRef.get(n.ref)
      if (seen) seen.push(n)
      else {
        byRef.set(n.ref, [n])
        next.push(...n.kids)
      }
    }
    level = next
  }
  return {
    roots,
    byId: {
      get: (id) => {
        const [first, ...rest] = id.split('/')
        let n = roots.find((x) => x.entry === first)
        for (const step of rest) n = n?.kids.find((x) => x.entry === step)
        return n
      },
    },
    byRef,
  }
}

/** 一篇下面直接放着什么；`LIBRARY_ROOT_ID` ＝ 第一层；不在树上 ⇒ null */
export function libraryKidsOf(tree: LibraryTree, id: string): readonly LibraryNode[] | null {
  return id === LIBRARY_ROOT_ID ? tree.roots : (tree.byRef.get(id)?.[0]?.kids ?? null)
}

/** 这一篇下面（不含自己）一共有哪些文档，各算一次 */
export function libraryBelow(tree: LibraryTree, id: string): Set<string> {
  const out = new Set<string>()
  for (const queue = [id]; queue.length > 0; ) for (const n of libraryKidsOf(tree, queue.pop()!) ?? []) if (!out.has(n.ref)) queue.push((out.add(n.ref), n.ref))
  return out
}

/** 删掉这几篇，谁跟着一起走：每一处上级都要没了的才走，别处还放着的留下 */
export function libraryGoneWith(tree: LibraryTree, ids: readonly string[]): string[] {
  const gone = new Set(ids)
  const below = new Set(ids.flatMap((id) => [...libraryBelow(tree, id)]))
  for (let grew = true; grew; ) {
    grew = false
    for (const ref of below) {
      if (!gone.has(ref) && tree.byRef.get(ref)?.every((n) => n.parent && gone.has(n.parent.ref))) grew = Boolean(gone.add(ref))
    }
  }
  return [...gone]
}

/* ------------------------------------------------------------------ 写（纯函数：旧表 → 新表） */

/** `parent` ＝ 上级文档（空串＝第一层）；`near` 是同一层里的邻居，不给就放末尾 */
export type LibrarySpot = { parent: string; near?: { entry: string; place: 'before' | 'after' } }

/** 能不能放到这里：不能进自己里面，同一处不放两次 */
export function libraryRefusal(tree: LibraryTree, ref: string, parent: string, moving?: string): 'cycle' | 'duplicate' | null {
  if (parent === ref || (parent !== '' && libraryBelow(tree, ref).has(parent))) return 'cycle'
  return (libraryKidsOf(tree, parent || LIBRARY_ROOT_ID) ?? []).some((n) => n.ref === ref && n.entry !== moving) ? 'duplicate' : null
}

function ordAt(tree: LibraryTree, spot: LibrarySpot, moving?: string): string {
  const sibs = (libraryKidsOf(tree, spot.parent || LIBRARY_ROOT_ID) ?? []).filter((n) => n.entry !== moving)
  const at = spot.near ? sibs.findIndex((n) => n.entry === spot.near!.entry) : -1
  if (at < 0) return ordBetween(sibs.at(-1)?.ord ?? null, null)
  const i = spot.near!.place === 'before' ? at : at + 1
  const lo = sibs[i - 1]?.ord ?? null
  // 两台设备可能在同一处各插一行、键撞在一起：往后找第一个真的更大的当上界
  const hi = sibs.slice(i).find((n) => lo === null || n.ord > lo)?.ord ?? null
  return ordBetween(lo, hi)
}

/** 放一处：新建的第一处，或已有那一篇的又一处（克隆） */
export function placeInLibrary(entries: readonly DocTreeEntry[], tree: LibraryTree, made: { id: string; ref: string }, spot: LibrarySpot): DocTreeEntry[] {
  return [...entries, { ...made, parent: spot.parent, ord: ordAt(tree, spot) }]
}

/** 只挪这一处，别处不动 */
export function moveInLibrary(entries: readonly DocTreeEntry[], tree: LibraryTree, entry: string, spot: LibrarySpot): DocTreeEntry[] {
  const ord = ordAt(tree, spot, entry)
  return entries.map((e) => (e.id === entry ? { ...e, parent: spot.parent, ord } : e))
}

/** 撤掉这一处；同一处重复放过的几条一起走 */
export function takeFromLibrary(entries: readonly DocTreeEntry[], entry: string): DocTreeEntry[] {
  const self = entries.find((e) => e.id === entry)
  return self ? entries.filter((e) => e.parent !== self.parent || e.ref !== self.ref) : [...entries]
}

/** 卡片上的摘要：正文头几段有字的，压成几行 */
export function libraryExcerpt(doc: Block, max = 160): string {
  const parts: string[] = []
  let len = 0
  walkForest(doc.children, (b) => {
    if (len >= max || isDeleted(b)) return false
    const text = plainText(b.content).replace(/\s+/g, ' ').trim()
    if (text !== '') {
      parts.push(text)
      len += text.length
    }
  })
  return parts.join('\n').slice(0, max)
}
