/**
 * 资料库长文原型的装配层：把 core 的块 / 目录树投影成面板要的视图模型，
 * 再把面板的编辑动作落回现有 `Tx`（走 `runTx` → 同一份撤销栈与落盘）。
 *
 * 不新建数据库、不改 schema：笔记本 / 文档都是普通 page 块，目录关系仍是 `_docTree`；
 * 长文排版种类记在子块的开放属性 `lf`；日记引用块只记 `{ref, day, view}`，
 * 文字现查目标块 —— 原日记改了，这里跟着变；不拷贝原文。
 */
import {
  DOC_TREE_BLOCK_ID,
  LF_NOTEBOOK_PROP,
  LF_PROP,
  addDocTreeEntry,
  buildDocTree,
  countLfRefs,
  docTreeEntriesOf,
  hasList,
  isDeleted,
  leafName,
  lfMetaOf,
  lfTextOf,
  libDocTitle,
  mkBlock,
  mkPageBlock,
  moveDocTreeEntry,
  primaryAliasOf,
  projectLfBlocks,
  projectLibraryHome,
  prop,
  removeDocTreeEntry,
  renameAlias,
  tagIdsOf,
  uuidv7Hex,
  writeBlockContent,
  writeRename,
  type Block,
  type DocTree,
  type DocTreeEntry,
  type JournalPickItem,
  type LfDocVM,
  type LfMeta,
  type LfRefView,
  type LibraryProtoDeps,
  type OpenAction,
  type Run,
} from '../../core/index.ts'
import { writeDocTreeInTx } from '../../core/doctree/write.ts'
import { t } from '../../core/infra/msg.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Tx } from '../../core/kb/types.ts'
import { ordBetween } from '../../core/model/order.ts'
import type { BlockStore } from '../../core/model/store.ts'
import { LibraryProtoFace } from '../../ui/library/library-panel.ts'

export interface LibraryProtoWiringDeps {
  kb: MemoryKb
  store: BlockStore
  run: (fn: (tx: Tx) => void) => void
  ensureDoc: (ids: readonly string[], then: () => void) => void
  pin: (id: string) => void
  openBlock: (id: string, place: OpenAction) => void
  undo: () => void
  redo: () => void
  now?: () => number
}

const cleanMeta = (meta: LfMeta): LfMeta => {
  const out: LfMeta = { k: meta.k }
  if (meta.k === 'ref') {
    if (meta.ref) out.ref = meta.ref
    if (meta.day) out.day = meta.day
    out.view = meta.view === 'cite' ? 'cite' : 'embed'
    return out
  }
  if (meta.k === 'task' && meta.checked) out.checked = true
  if (meta.lang) out.lang = meta.lang
  return out
}

const lfBlock = (text: string, meta: LfMeta): Block => mkBlock(text, { props: { [LF_PROP]: cleanMeta(meta) } })

export function setupLibraryProto(d: LibraryProtoWiringDeps) {
  const { kb } = d
  const listeners = new Set<() => void>()
  let suppress = 0
  let journalLoading = false
  const emit = (): void => {
    for (const l of [...listeners]) l()
  }
  d.store.subscribe(() => {
    if (suppress === 0) emit()
  })
  const write = (fn: (tx: Tx) => void): void => {
    suppress++
    try {
      d.run(fn)
    } finally {
      suppress--
    }
  }

  const tree = (): DocTree => {
    const entries = docTreeEntriesOf(kb.get(DOC_TREE_BLOCK_ID))
    return buildDocTree(entries, { get: (id) => kb.get(id), targets: () => [...new Set([...kb.pages(), ...kb.tags()])] })
  }

  /* ---------------------------------------------------------- 加载（部分装载时补子树） */

  const asked = new Set<string>()
  const ensureSoon = (ids: readonly string[]): void => {
    const need = ids.filter((id) => id !== '' && !asked.has(id) && kb.needsDoc(id))
    if (need.length === 0) return
    for (const id of need) {
      asked.add(id)
      d.pin(id)
    }
    d.ensureDoc(need, () => {
      for (const id of need) asked.delete(id)
      emit()
    })
  }

  const loadIds = (ids: readonly string[]): Promise<void> =>
    new Promise((resolve) => {
      const need = ids.filter((id) => id !== '' && kb.needsDoc(id))
      if (need.length === 0) {
        resolve()
        return
      }
      for (const id of need) d.pin(id)
      d.ensureDoc(need, () => resolve())
    })

  /* ---------------------------------------------------------- 新建 / 命名 */

  const uniqueAlias = async (leaf: string, prefix: string): Promise<{ alias: string; leaf: string } | null> => {
    const full = prefix === '' ? leaf : `${prefix}/${leaf}`
    const names = [full, ...Array.from({ length: 20 }, (_, i) => `${full} ${i + 2}`)]
    try {
      await kb.prepareAlias(names)
    } catch {
      return null
    }
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!
      if (kb.aliasState(name).kind === 'absent') {
        return { alias: name, leaf: i === 0 ? leaf : `${leaf} ${i + 1}` }
      }
    }
    return null
  }

  const makePage = (alias: string, leaf: string, children: Block[], extraProps: Record<string, unknown> = {}): Block => {
    const page = mkPageBlock(alias)
    writeBlockContent(page, mkBlock(leaf).content)
    page.children = children
    page.props = { ...(page.props ?? {}), ...extraProps }
    return page
  }

  const appendEntry = (entries: readonly DocTreeEntry[], ref: string, parent: string): DocTreeEntry[] => {
    const sibs = entries.filter((e) => e.parent === parent).map((e) => e.ord).sort()
    const ord = ordBetween(sibs.at(-1) ?? null, null)
    return [...entries, { id: uuidv7Hex(), ref, parent, ord }]
  }

  const notebookNodeOf = (t0: DocTree, notebookId: string): { nodeId: string; name: string } | null => {
    const blockId = notebookId.startsWith('nb:') ? notebookId.slice(3) : ''
    if (blockId === '') return null
    const nbBlock = kb.get(blockId)
    if (!nbBlock) return null
    const node = t0.roots.find((r) => r.ref === blockId) ?? t0.byRef.get(blockId)?.[0] ?? null
    if (!node) return null
    return { nodeId: node.id, name: libDocTitle(nbBlock) }
  }

  /* ---------------------------------------------------------- 读 */

  const journalOf = (id: string): { id: string; date: string } | null => {
    const path = kb.pathOf(id)
    for (let i = path.length - 1; i >= 0; i--) {
      const b = path[i]!
      const raw = prop(b, '_date')
      if (typeof raw === 'string') return { id: b.id, date: raw }
    }
    return null
  }

  const readDoc = (docId: string): LfDocVM | null => {
    const page = kb.get(docId)
    if (!page || !hasList(page, 'page')) return null
    if (kb.needsDoc(docId)) {
      ensureSoon([docId])
      return null
    }
    const kids = kb.children(docId)
    const load: string[] = []
    for (const k of kids) {
      const m = lfMetaOf(k)
      if (m.k !== 'ref') continue
      if (m.ref && !kb.get(m.ref)) load.push(m.ref)
      if (m.day && !kb.get(m.day)) load.push(m.day)
    }
    if (load.length > 0) ensureSoon(load)
    const blocks = projectLfBlocks(kids, { get: (id) => kb.get(id), journalOf })
    return { id: page.id, title: libDocTitle(page), blocks, refCount: countLfRefs(blocks) }
  }

  /* ---------------------------------------------------------- 写 */

  const insertAt = (docId: string, afterId: string | null): number => {
    const kids = kb.children(docId)
    if (!afterId) return kids.length
    const at = kids.findIndex((k) => k.id === afterId)
    return at < 0 ? kids.length : at + 1
  }

  const pagesOf = (): readonly Block[] => kb.pages()

  const deps: LibraryProtoDeps = {
    home: () =>
      projectLibraryHome(tree(), pagesOf(), (id) => kb.get(id), t('ui.longlib.unsorted'), {
        childrenOf: (id) => kb.children(id),
      }),
    tags: () => {
      // 侧栏「标签」计数：按库里已装载的块归属（页面 + 正文块）；标签本身不计
      const counts = new Map<string, number>()
      for (const b of d.store.blocks) {
        if (isDeleted(b)) continue
        for (const id of tagIdsOf(b)) counts.set(id, (counts.get(id) ?? 0) + 1)
      }
      return kb
        .tags()
        .map((tag) => ({ id: tag.id, name: primaryAliasOf(tag), count: counts.get(tag.id) ?? 0 }))
        .filter((x) => x.name !== '')
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    readDoc,

    createNotebook: async (name) => {
      const title = name.trim()
      if (title === '') return null
      const unique = await uniqueAlias(title, '')
      if (!unique) return null
      const page = makePage(unique.alias, unique.leaf, [mkBlock('')], { [LF_NOTEBOOK_PROP]: true, _icon: 'lucide:notebook' })
      write((tx) => {
        tx.insert(page, null, kb.roots().length)
        writeDocTreeInTx(kb, tx, (e) => appendEntry(e, page.id, ''))
      })
      d.pin(DOC_TREE_BLOCK_ID)
      return page.id
    },

    createDoc: async (notebookId, title, parentDocId) => {
      const name = title.trim()
      if (name === '') return null
      const t0 = tree()
      let parentNodeId = ''
      let prefix = ''
      if (parentDocId) {
        const parentNode = t0.byRef.get(parentDocId)?.[0] ?? null
        const parentBlock = kb.get(parentDocId)
        if (parentNode && parentBlock) {
          parentNodeId = parentNode.id
          const nb = notebookId ? notebookNodeOf(t0, notebookId) : null
          const parentLeaf = libDocTitle(parentBlock)
          prefix = nb ? `${nb.name}/${parentLeaf}` : parentLeaf
        }
      } else if (notebookId) {
        const nb = notebookNodeOf(t0, notebookId)
        if (nb) {
          parentNodeId = nb.nodeId
          prefix = nb.name
        }
      }
      const unique = await uniqueAlias(name, prefix)
      if (!unique) return null
      const page = makePage(unique.alias, unique.leaf, [mkBlock('')])
      const t1 = tree()
      write((tx) => {
        tx.insert(page, null, kb.roots().length)
        writeDocTreeInTx(kb, tx, (e) => addDocTreeEntry(e, t1, { id: uuidv7Hex(), ref: page.id }, { parent: parentNodeId }))
      })
      d.pin(DOC_TREE_BLOCK_ID)
      return page.id
    },

    renamePage: (blockId, title) => {
      const b = kb.get(blockId)
      if (!b) return false
      const want = title.trim()
      if (want === '') return false
      const oldAlias = primaryAliasOf(b)
      if (leafName(oldAlias) === want) return true
      const cut = oldAlias.lastIndexOf('/')
      const newAlias = cut >= 0 ? `${oldAlias.slice(0, cut)}/${want}` : want
      const trial = renameAlias(kb.roots(), b, oldAlias, newAlias)
      if (!trial.ok) return false
      write((tx) => {
        tx.patch(blockId, (blk) => writeRename(blk, oldAlias, newAlias))
      })
      return true
    },

    deletePage: (blockId) => {
      write((tx) => tx.remove(blockId))
    },

    moveDoc: (docId, notebookId) => {
      const t0 = tree()
      const entries = docTreeEntriesOf(kb.get(DOC_TREE_BLOCK_ID))
      const docNode = t0.byRef.get(docId)?.[0] ?? null
      let next: DocTreeEntry[]
      if (notebookId === 'unsorted') {
        if (docNode && docNode.parent) next = removeDocTreeEntry(entries, docNode.id)
        else return
      } else {
        const nb = notebookNodeOf(t0, notebookId)
        if (!nb) return
        if (docNode) next = moveDocTreeEntry(entries, t0, docNode.id, { parent: nb.nodeId })
        else next = addDocTreeEntry(entries, t0, { id: uuidv7Hex(), ref: docId }, { parent: nb.nodeId })
      }
      write((tx) => writeDocTreeInTx(kb, tx, () => next))
      d.pin(DOC_TREE_BLOCK_ID)
    },

    seedExample: async () => {
      const dates = [...kb.journalDates()].sort().reverse()
      const dayIds = dates.map((date) => kb.journalDay(date)?.id ?? '').filter((id) => id !== '')
      await loadIds(dayIds)
      const targets: { blockId: string; dayId: string }[] = []
      for (const date of dates) {
        const day = kb.journalDay(date)
        if (!day || kb.needsDoc(day.id)) continue
        let found: string | null = null
        for (const kid of kb.children(day.id)) {
          if (lfTextOf(kid).trim() !== '') {
            found = kid.id
            break
          }
          for (const sub of kb.children(kid.id)) {
            if (lfTextOf(sub).trim() !== '') {
              found = sub.id
              break
            }
          }
          if (found) break
        }
        if (found) targets.push({ blockId: found, dayId: day.id })
        if (targets.length >= 2) break
      }
      if (targets.length === 0) return null

      const nbName = t('ui.longlib.seed.notebook')
      const uniqueNb = await uniqueAlias(nbName, '')
      if (!uniqueNb) return null
      const docName = t('ui.longlib.seed.doc')
      const range = Array.from({ length: 20 }, (_, i) => (i === 0 ? docName : `${docName} ${i + 1}`))
      try {
        await kb.prepareAlias(range)
      } catch {
        return null
      }
      const docAlias = range.find((x) => kb.aliasState(x).kind === 'absent')
      if (!docAlias) return null
      const subPrefix = `${uniqueNb.leaf}/${docName}`
      const subNames = (leaf: string): Promise<{ alias: string; leaf: string } | null> => uniqueAlias(leaf, subPrefix)
      const sub1 = await subNames(t('ui.longlib.seed.sub1'))
      const sub2 = await subNames(t('ui.longlib.seed.sub2'))
      if (!sub1 || !sub2) return null

      const refBlock = (target: { blockId: string; dayId: string }): Block =>
        mkBlock('', { props: { [LF_PROP]: { k: 'ref', ref: target.blockId, day: target.dayId, view: 'embed' } } })
      const body: Block[] = [
        lfBlock(t('ui.longlib.seed.intro'), { k: 'p' }),
        lfBlock(t('ui.longlib.seed.h2Pyro'), { k: 'h2' }),
        lfBlock(t('ui.longlib.seed.pPyro'), { k: 'p' }),
        refBlock(targets[0]!),
        lfBlock(t('ui.longlib.seed.h2Vellum'), { k: 'h2' }),
        lfBlock(t('ui.longlib.seed.pVellum'), { k: 'p' }),
        ...(targets[1] ? [refBlock(targets[1])] : []),
        lfBlock(t('ui.longlib.seed.h2Params'), { k: 'h2' }),
        lfBlock(t('ui.longlib.seed.code'), { k: 'code', lang: 'vex' }),
        lfBlock(t('ui.longlib.seed.h2Next'), { k: 'h2' }),
        lfBlock(t('ui.longlib.seed.t1'), { k: 'task' }),
        lfBlock(t('ui.longlib.seed.t2'), { k: 'task' }),
      ]
      const nbPage = makePage(uniqueNb.alias, uniqueNb.leaf, [], { [LF_NOTEBOOK_PROP]: true, _icon: 'lucide:notebook' })
      const mainPage = makePage(docAlias, leafName(docAlias), body)
      const sub1Page = makePage(sub1.alias, sub1.leaf, [lfBlock(t('ui.longlib.seed.body1'), { k: 'p' })])
      const sub2Page = makePage(sub2.alias, sub2.leaf, [lfBlock(t('ui.longlib.seed.body2'), { k: 'p' })])
      const old = docTreeEntriesOf(kb.get(DOC_TREE_BLOCK_ID))
      const nbNode = uuidv7Hex()
      const mainNode = uuidv7Hex()
      const rootOrd = ordBetween(old.filter((e) => e.parent === '').map((e) => e.ord).sort().at(-1) ?? null, null)
      const childOrd = ordBetween(null, null)
      const entries: DocTreeEntry[] = [
        ...old,
        { id: nbNode, ref: nbPage.id, parent: '', ord: rootOrd },
        { id: mainNode, ref: mainPage.id, parent: nbNode, ord: childOrd },
        { id: uuidv7Hex(), ref: sub1Page.id, parent: mainNode, ord: childOrd },
        { id: uuidv7Hex(), ref: sub2Page.id, parent: mainNode, ord: ordBetween(childOrd, null) },
      ]
      const base = kb.roots().length
      write((tx) => {
        tx.insert(nbPage, null, base)
        tx.insert(mainPage, null, base + 1)
        tx.insert(sub1Page, null, base + 2)
        tx.insert(sub2Page, null, base + 3)
        writeDocTreeInTx(kb, tx, () => entries)
      })
      d.pin(DOC_TREE_BLOCK_ID)
      return mainPage.id
    },

    setBlockRuns: (blockId, runs: Run[]) => {
      write((tx) => {
        tx.patch(blockId, (b) => writeBlockContent(b, runs))
      })
    },

    setBlockMeta: (blockId, meta) => {
      write((tx) => {
        tx.patch(blockId, (b) => {
          b.props = { ...(b.props ?? {}), [LF_PROP]: cleanMeta(meta) }
        })
      })
    },

    insertBlock: (docId, afterId, init) => {
      const block = mkBlock(init.runs, { props: { [LF_PROP]: cleanMeta(init.meta) } })
      const index = insertAt(docId, afterId)
      write((tx) => tx.insert(block, docId, index))
      return block.id
    },

    removeBlock: (blockId) => {
      write((tx) => tx.remove(blockId))
    },

    insertRef: (docId, afterId, target, day, view: LfRefView) => {
      const block = mkBlock('', { props: { [LF_PROP]: { k: 'ref', ref: target, day, view } } })
      const index = insertAt(docId, afterId)
      write((tx) => tx.insert(block, docId, index))
      return block.id
    },

    undo: () => d.undo(),
    redo: () => d.redo(),

    journalItems: (query) => {
      const q = query.trim().toLowerCase()
      const out: JournalPickItem[] = []
      let loading = false
      const dates = [...kb.journalDates()].sort().reverse().slice(0, 16)
      for (const date of dates) {
        const day = kb.journalDay(date)
        if (!day) continue
        if (kb.needsDoc(day.id)) {
          loading = true
          ensureSoon([day.id])
          continue
        }
        const add = (blockId: string, raw: string): void => {
          const text = raw.trim()
          if (text === '') return
          if (q !== '' && !text.toLowerCase().includes(q) && !date.includes(q)) return
          if (out.length < 48) out.push({ blockId, journalId: day.id, date, text })
        }
        for (const kid of kb.children(day.id)) {
          add(kid.id, lfTextOf(kid))
          for (const sub of kb.children(kid.id)) add(sub.id, lfTextOf(sub))
        }
      }
      journalLoading = loading
      return out
    },
    journalsLoading: () => journalLoading,
    openJournal: (journalId, blockId) => {
      d.pin(journalId)
      if (blockId !== '') d.pin(blockId)
      d.openBlock(journalId, 'center')
    },

    closePanel: () => {},
    now: () => d.now?.() ?? Date.now(),
  }

  return {
    createFace: (close: () => void): { sync: () => ReturnType<LibraryProtoFace['sync']>; dispose: () => void } => {
      const face = new LibraryProtoFace({ ...deps, closePanel: close })
      return { sync: () => face.sync(), dispose: () => face.dispose() }
    },
  }
}
