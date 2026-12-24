/**
 * 资料库的装配：左栏那棵树、编辑区的文件夹页，和它们的全部写入。
 *
 * 判据在 `core/library`；大纲那边（页清单、目录、日记）一处都不经过这里。
 */
import {
  LIBRARY_ROOT_ID,
  addDocTreeEntry,
  buildLibraryTree,
  docTreePath,
  docTreeRefusal,
  isDeleted,
  isLibraryFolder,
  isLibraryItem,
  libraryEntriesOf,
  libraryExcerpt,
  libraryKidsOf,
  librarySubtreeRefs,
  libraryTitleOf,
  mkBlock,
  mkLibraryDoc,
  mkLibraryFolder,
  mkLibraryRoot,
  moveDocTreeEntry,
  uuidv7Hex,
  writeBlockContent,
  type Block,
  type DocTree,
  type DocTreeEntry,
  type DocTreeNode,
  type DocTreeSpot,
  type OpenAction,
} from '../../core/index.ts'
import { DOC_TREE_BLOCK_ID, docTreeEntriesOf } from '../../core/doctree/doc-tree.ts'
import { hasLegacyKind, isLegacyNotebook, legacyKindInto, legacyPageInto, planLegacyHeadings, planLegacyLibrary } from '../../core/migrations/library-notebooks.ts'
import { displayNameOf } from '../../core/index.ts'
import { walkForest } from '../../core/model/walk.ts'
import { writeDocTreeInTx } from '../../core/doctree/write.ts'
import { faceOfByFind } from '../../core/identity/faces.ts'
import { t } from '../../core/infra/msg.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Tx } from '../../core/kb/types.ts'
import type { BlockStore } from '../../core/model/store.ts'
import type { DockCard } from '../../ui/dock/dock.ts'
import { DocTreeFace, type DocTreeSkin, type DropPlace, type DropSource } from '../../ui/doctree/doc-tree-face.ts'
import { FolderFace } from '../../ui/library/folder-face.ts'
import type { LibraryFolderVM, LibraryItemVM, LibraryPaperVM } from '../../ui/library/types.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import type { TxRun } from '../commands/types.ts'

export interface LibraryWiringDeps {
  kb: MemoryKb
  store: BlockStore
  run: TxRun
  /** 不进撤销栈的写：只用来补出「我的资料库」这一层自己 */
  runQuiet: TxRun
  layers: () => Layers
  prefs: () => Prefs
  scheduleDeviceSave: () => void
  activeId: () => string
  openBlock: (id: string, place: OpenAction) => void
  /** 收掉正看着这几块的页签：删掉的文档不该把人丢到大纲里的某一页 */
  closeTabsOf: (ids: readonly string[]) => void
  undo: () => void
  ensureDoc: (ids: readonly string[], then: () => void) => void
  /** 隐藏单例不在任何一屏里：钉住，别被工作集预算淘汰 */
  pin: (id: string) => void
  /** 正在看的文件夹页重画 */
  syncFolder: () => void
}

/** 一次最多预读这么多篇的正文做摘要；更多的等滚到再说（下一次重画接着读） */
const PRELOAD = 60

export function setupLibrary(d: LibraryWiringDeps) {
  const { kb } = d
  const find = (id: string): Block | undefined => kb.get(id)
  const faces = new Set<DocTreeFace>()

  const label = (b: Block | undefined): string => {
    if (!b) return t('ui.lib.missing')
    if (b.id === LIBRARY_ROOT_ID) return t('ui.lib.root')
    return libraryTitleOf(b) || t(isLibraryFolder(b) ? 'ui.lib.untitledFolder' : 'ui.lib.untitledDoc')
  }
  const isFolder = (n: DocTreeNode): boolean => !n.block || isLibraryFolder(n.block)
  const icon = (n: DocTreeNode): string =>
    (n.block && faceOfByFind(n.block, find)) || (isFolder(n) ? (isOpen(n) && n.kids.length > 0 ? 'lucide:folder-open' : 'lucide:folder') : 'lucide:file-text')

  /* ------------------------------------------------------------ 树 */

  let cached: DocTree | null = null
  let timer = 0
  let writes = 0
  /** 卡片上念过正文的那几篇：里面改了字，摘要要跟着变 */
  const read = new Set<string>()
  const tree = (): DocTree => (cached ??= buildLibraryTree(libraryEntriesOf((id) => kb.getIncludingDeleted(id)), find))
  const repaint = (): void => {
    window.clearTimeout(timer)
    timer = 0
    for (const f of faces) f.sync()
    d.syncFolder()
  }
  const soon = (): void => {
    if (timer === 0) timer = window.setTimeout(repaint, 60)
  }
  d.store.subscribe((_source, ids) => {
    writes++
    if (!ids) {
      cached = null
      return soon()
    }
    for (const id of ids) {
      const b = kb.getIncludingDeleted(id)
      const wasItem = cached?.byRef.has(id) === true
      if (id === LIBRARY_ROOT_ID || !b || wasItem || isLibraryItem(b)) {
        cached = null
        return soon()
      }
      if (read.size > 0 && kb.pathOf(id).some((x) => read.has(x.id))) return soon()
    }
  })
  d.store.subscribeLoaded(() => {
    cached = null
  })

  const isOpen = (n: DocTreeNode): boolean => d.prefs().docTreeOpen[n.id] === true
  const setOpen = (n: DocTreeNode, open: boolean): void => {
    const map = d.prefs().docTreeOpen
    if (open) map[n.id] = true
    else delete map[n.id]
    d.scheduleDeviceSave()
  }

  /** 正在看的那一篇（聚焦到文中某一块时仍算在这一篇里） */
  const currentId = (): string | null => {
    const active = d.activeId()
    const own = tree().byRef.get(active)?.[0]
    if (own) return own.id
    for (const b of kb.pathOf(active)) {
      const n = tree().byRef.get(b.id)?.[0]
      if (n) return n.id
    }
    return null
  }

  /** 资料库里的东西各开各的页签，不顶掉正在看的日记 */
  const open = (id: string, place: OpenAction = 'tab'): void => {
    d.openBlock(id, place === 'center' ? 'tab' : place)
    repaint()
  }

  /* ------------------------------------------------------------ 写入 */

  /** 「我的资料库」这一层必须活着；不进撤销栈，免得撤销把它又删掉 */
  const ensureRoot = (): void => {
    const root = kb.getIncludingDeleted(LIBRARY_ROOT_ID)
    if (root && !isDeleted(root)) return
    d.runQuiet((tx) => (root ? tx.restore(LIBRARY_ROOT_ID) : tx.insert(mkLibraryRoot(Date.now()), null, kb.roots().length)))
    d.pin(LIBRARY_ROOT_ID)
    cached = null
  }

  const write = (mutate: (e: DocTreeEntry[]) => DocTreeEntry[], also?: (tx: Tx) => void): void => {
    ensureRoot()
    d.run((tx) => {
      also?.(tx)
      writeDocTreeInTx(kb, tx, mutate, LIBRARY_ROOT_ID)
    })
    d.pin(LIBRARY_ROOT_ID)
    cached = null
    repaint()
  }

  const say = (text: string): void => {
    const at = writes
    d.layers().toast(text, 'ok', [
      { label: t('cmd.history.undo'), run: () => (writes === at ? d.undo() : d.layers().toast(t('ui.doctree.undoLater'), 'info')) },
    ])
  }

  /** 文件夹块 id → 树上的入口；第一层是空串，已经不在 ⇒ null */
  const entryOf = (folderId: string): string | null =>
    folderId === LIBRARY_ROOT_ID ? '' : (tree().byRef.get(folderId)?.[0]?.id ?? null)

  const create = (parent: string, name: string, kind: string): string => {
    const item = kind === 'folder' ? mkLibraryFolder(name) : mkLibraryDoc(name)
    write(
      (e) => addDocTreeEntry(e, tree(), { id: uuidv7Hex(), ref: item.id }, { parent }),
      (tx) => tx.insert(item, null, kb.roots().length),
    )
    const into = tree().byId.get(parent)
    if (into) setOpen(into, true)
    return item.id
  }

  const move = (n: DocTreeNode, spot: DocTreeSpot): void => {
    const refusal = docTreeRefusal(tree(), n.ref, spot.parent, n.id)
    if (refusal) return d.layers().toast(t(refusal.reason === 'duplicate' ? 'ui.lib.duplicate' : 'ui.lib.cycle'), 'warn')
    const same = (n.parent?.id ?? '') === spot.parent
    // 邻居可能是从已删文件夹里提上来的：先认它现在这一层，否则夹不到它旁边
    const beside = (e: DocTreeEntry): DocTreeEntry => (e.id === spot.near?.id ? { ...e, parent: spot.parent } : e)
    write((e) => moveDocTreeEntry(e.map(beside), tree(), n.id, spot))
    if (same) return
    const into = tree().byId.get(spot.parent)
    if (into) setOpen(into, true)
    say(t('ui.lib.moved', { name: label(n.block), into: into ? label(into.block) : t('ui.lib.root') }))
  }

  const rename = (id: string, name: string): void => {
    d.run((tx) => tx.patch(id, (b) => writeBlockContent(b, mkBlock(name).content)))
  }

  /** 删文件夹＝里面的一起进回收站；入口留着，撤销或恢复时原位回来 */
  const remove = (nodes: readonly DocTreeNode[]): void => {
    const picked = new Set(nodes.map((n) => n.ref))
    const ids = librarySubtreeRefs(nodes)
    if (ids.length === 0) return
    const docs = ids.filter((id) => !picked.has(id) && !isLibraryFolder(find(id))).length
    const name = nodes.map((n) => label(n.block)).join(', ')
    d.closeTabsOf(ids)
    d.run((tx) => {
      for (const id of ids) tx.remove(id)
    })
    cached = null
    repaint()
    say(docs > 0 ? t('ui.lib.deletedMany', { name, n: docs }) : t('ui.lib.deleted', { name }))
  }

  /* ------------------------------------------------------------ 旧资料库 */

  const legacyNotebooks = (): Block[] => kb.pages().filter(isLegacyNotebook)

  const adoptLegacy = (): void => {
    const plan = planLegacyLibrary({
      notebooks: legacyNotebooks(),
      outline: docTreeEntriesOf(kb.getIncludingDeleted(DOC_TREE_BLOCK_ID)),
      library: libraryEntriesOf((id) => kb.getIncludingDeleted(id)),
      get: find,
      titleOf: displayNameOf,
    })
    const pages = [...plan.folders, ...plan.docs]
    // 正文没装载时子块是空的：先读全，否则旧排版转不过来
    const unread = pages.filter((id) => kb.needsDoc(id))
    if (unread.length > 0) {
      return d.ensureDoc(unread, () => {
        if (unread.some((id) => kb.needsDoc(id))) d.layers().toast(t('ui.toast.openIncomplete'), 'warn')
        else adoptLegacy()
      })
    }
    const kinds: string[] = []
    walkForest(pages.flatMap((id) => find(id) ?? []), (b) => void (hasLegacyKind(b) && kinds.push(b.id)))
    const headingMoves = plan.docs.flatMap((id) => planLegacyHeadings(id, find(id)?.children ?? []))
    const folders = new Set(plan.folders)
    d.closeTabsOf(pages)
    write(
      () => plan.library,
      (tx) => {
        for (const id of pages) {
          const title = displayNameOf(find(id)!)
          tx.patch(id, (b) => legacyPageInto(b, folders.has(id) ? 'folder' : 'doc', title))
        }
        for (const id of kinds) {
          let inner: Block | null = null
          tx.patch(id, (b) => void (inner = legacyKindInto(b, (x) => find(x) !== undefined)))
          if (inner) tx.insert(inner, id, 0)
        }
        for (const m of headingMoves) tx.move(m.id, m.parent, m.index)
        for (const f of plan.extraFolders) tx.insert(f, null, kb.roots().length)
        writeDocTreeInTx(kb, tx, () => plan.outline)
      },
    )
    say(t('ui.lib.legacyDone', { folders: plan.folders.length + plan.extraFolders.length, docs: plan.docs.length }))
  }

  /* ------------------------------------------------------------ 菜单 */

  const pickFolder = (n: DocTreeNode): void => {
    const rows: Row[] = []
    if (n.parent) rows.push({ id: '', label: t('ui.lib.root'), icon: 'lucide:library' })
    const visit = (nodes: readonly DocTreeNode[]): void => {
      for (const x of nodes) {
        if (x.block && isFolder(x) && x.id !== n.parent?.id && docTreeRefusal(tree(), n.ref, x.id, n.id) === null) {
          rows.push({ id: x.id, label: label(x.block), hint: docTreePath(x).map((p) => label(p.block)).join(' / '), icon: 'lucide:folder' })
        }
        if (x !== n) visit(x.kids)
      }
    }
    visit(tree().roots)
    d.layers().openMenu({
      rows,
      anchor: null,
      title: t('ui.lib.moveTo'),
      width: MENU_WIDTHS.standard,
      searchable: true,
      focusSearch: true,
      emptyText: t('ui.doctree.pickEmpty'),
      onPick: (row) => {
        const now = tree().byId.get(n.id)
        if (now) move(now, { parent: row.id })
      },
    })
  }

  const showMenu = (n: DocTreeNode, anchor: DOMRect, trigger: HTMLElement, face: DocTreeFace | null): void => {
    const folder = isFolder(n)
    d.layers().openMenu({
      rows: [
        { id: 'open', label: t('ui.lib.open'), icon: folder ? 'lucide:folder-open' : 'lucide:file-text' },
        ...(folder
          ? [
              { id: 'doc', label: t('ui.lib.newDocIn'), icon: 'lucide:file-plus' },
              { id: 'folder', label: t('ui.lib.newFolder'), icon: 'lucide:folder-plus' },
            ]
          : [{ id: 'dock', label: t('ui.lib.openDock'), icon: 'lucide:panel-right' }]),
        { id: 'rename', label: t('ui.lib.rename'), icon: 'lucide:pencil', ...(face ? { keyHint: 'F2' } : {}) },
        { id: 'move', label: t('ui.lib.moveTo'), icon: 'lucide:folder-input' },
        { id: 'delete', label: t('ui.lib.delete'), icon: 'lucide:trash-2', danger: true },
      ],
      anchor,
      trigger,
      triggerKey: `library:${n.id}`,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        const now = tree().byId.get(n.id)
        if (!now) return
        switch (row.id) {
          case 'open':
            return open(now.ref)
          case 'dock':
            return open(now.ref, 'dock')
          case 'doc':
            return open(create(now.id, '', 'doc'))
          case 'folder':
            return void create(now.id, t('ui.lib.newFolder'), 'folder')
          case 'rename':
            return renameWith(now, face)
          case 'move':
            return pickFolder(now)
          case 'delete':
            return remove([now])
        }
      },
    })
  }

  /** 改名只有一处编辑框：左栏那一行；左栏没开着时文档名直接在文档标题里改 */
  const renameWith = (n: DocTreeNode, face: DocTreeFace | null): void => {
    const at = face ?? [...faces].find((f) => f.root.isConnected) ?? null
    if (!at) return open(n.ref)
    for (const p of docTreePath(n)) setOpen(p, true)
    at.sync()
    at.reveal(n.id)
    at.startRename(n)
  }

  /* ------------------------------------------------------------ 左栏 */

  const spotOf = (to: DocTreeNode, at: DropPlace): DocTreeSpot =>
    at === 'into' ? { parent: to.id } : { parent: to.parent?.id ?? '', near: { id: to.id, place: at } }

  const canDrop = (from: DropSource, to: DocTreeNode, at: DropPlace): boolean => {
    if (from.kind !== 'entry') return false
    const n = tree().byId.get(from.id)
    if (!n || n === to || (at === 'into' && !isFolder(to))) return false
    return docTreeRefusal(tree(), n.ref, spotOf(to, at).parent, n.id) === null
  }

  const skin = (): DocTreeSkin => ({
    id: 'longlib',
    cardTitle: t('ui.lib.title'),
    title: t('ui.lib.root'),
    onTitle: () => openRoot(),
    head: [
      { icon: 'lucide:folder-plus', fallback: 'plus', label: t('ui.lib.newFolder'), run: (face) => face.startDraft(null, 'folder') },
      { icon: 'lucide:file-plus', fallback: 'plus', label: t('ui.lib.newDoc'), run: () => open(create('', '', 'doc')) },
    ],
    searchable: false,
    notice: () => {
      const n = legacyNotebooks().length
      return n === 0 ? null : { text: t('ui.lib.legacyText', { n }), label: t('ui.lib.legacyRun'), run: adoptLegacy }
    },
    rowActs: (n) => (isFolder(n) ? ['add', 'menu'] : ['menu']),
    childKind: 'doc',
    addLabel: t('ui.lib.newDocIn'),
    draftIcon: (kind) => (kind === 'folder' ? 'lucide:folder' : 'lucide:file-text'),
    empty: (face) => ({
      title: t('ui.lib.sideEmptyTitle'),
      hint: t('ui.lib.sideEmptyHint'),
      icon: 'lucide:library',
      primary: { label: t('ui.lib.newDoc'), onClick: () => open(create('', '', 'doc')) },
      secondary: { label: t('ui.lib.newFolder'), onClick: () => face.startDraft(null, 'folder') },
    }),
  })

  const createFace = (): { sync: () => DockCard; dispose: () => void } => {
    const made: DocTreeFace = new DocTreeFace(
      {
        tree,
        currentId,
        label,
        icon,
        isOpen,
        setOpen,
        open: (n, place) => {
          if (isFolder(n) && n.kids.length > 0) setOpen(n, true)
          open(n.ref, place)
        },
        create: (parent, name, kind) => {
          const id = create(parent?.id ?? '', name, kind)
          if (kind !== 'folder') open(id)
        },
        rename: (n, name) => rename(n.ref, name),
        menu: (n, anchor, trigger) => showMenu(n, anchor, trigger, made),
        moreMenu: () => {},
        locate: () => {},
        canDrop,
        drop: (from, to, at) => {
          const n = from.kind === 'entry' ? tree().byId.get(from.id) : undefined
          if (n) move(n, spotOf(to, at))
        },
      },
      skin(),
    )
    faces.add(made)
    return { sync: () => made.sync(), dispose: () => void faces.delete(made) }
  }

  /* ------------------------------------------------------------ 编辑区的文件夹页 */

  let wanted: string[] = []
  const asked = new Set<string>()

  const paper = (n: DocTreeNode): LibraryPaperVM => {
    const b = n.block!
    if (isLibraryFolder(b)) return { title: label(b), excerpt: '' }
    if (kb.needsDoc(b.id)) {
      if (!asked.has(b.id)) wanted.push(b.id)
      return { title: label(b), excerpt: '' }
    }
    read.add(b.id)
    return { title: label(b), excerpt: libraryExcerpt(b) }
  }

  const readFolder = (folderId: string): LibraryFolderVM | null => {
    const kids = libraryKidsOf(tree(), folderId)
    if (!kids || (folderId !== LIBRARY_ROOT_ID && !find(folderId))) return null
    read.clear()
    wanted = []
    const node = tree().byRef.get(folderId)?.[0]
    const items = kids.flatMap((n): LibraryItemVM[] => {
      if (!n.block) return []
      const docs = isFolder(n) ? n.kids.filter((k) => k.block) : []
      return [
        {
          id: n.ref,
          kind: isFolder(n) ? 'folder' : 'doc',
          ...paper(n),
          updatedAt: n.block.modified ?? n.block.created ?? 0,
          papers: docs.slice(0, 3).map(paper),
          count: librarySubtreeRefs(docs).filter((id) => !isLibraryFolder(find(id))).length,
        },
      ]
    })
    preload()
    return {
      id: folderId,
      title: folderId === LIBRARY_ROOT_ID ? t('ui.lib.root') : label(find(folderId)),
      crumbs: folderId === LIBRARY_ROOT_ID ? [] : crumbsOf(node),
      items,
    }
  }

  const crumbsOf = (n: DocTreeNode | undefined): { id: string; title: string }[] =>
    n ? [{ id: LIBRARY_ROOT_ID, title: t('ui.lib.root') }, ...docTreePath(n).map((p) => ({ id: p.ref, title: label(p.block) }))] : []

  const preload = (): void => {
    const ids = [...new Set(wanted)].slice(0, PRELOAD)
    if (ids.length === 0) return
    // 每篇只问一次：读不到的（刚被删）不会让每次重画都去读一遍库
    for (const id of ids) asked.add(id)
    d.ensureDoc(ids, soon)
  }

  const nodeOfRef = (id: string): DocTreeNode | undefined => tree().byRef.get(id)?.[0]

  const mountFolder = (folderId: string): FolderFace =>
    new FolderFace(
      {
        read: readFolder,
        open,
        newDoc: (into) => {
          const at = entryOf(into)
          if (at !== null) open(create(at, '', 'doc'))
        },
        newFolder: (into) => {
          const at = entryOf(into)
          if (at !== null) create(at, t('ui.lib.newFolder'), 'folder')
        },
        menu: (id, anchor, trigger) => {
          const n = nodeOfRef(id)
          if (n) showMenu(n, anchor, trigger, null)
        },
        moveInto: (id, into) => {
          const n = nodeOfRef(id)
          const at = entryOf(into)
          if (n && at !== null) move(n, { parent: at })
        },
        reorder: (id, nearId, place) => {
          const n = nodeOfRef(id)
          const near = nodeOfRef(nearId)
          if (n && near) move(n, { parent: near.parent?.id ?? '', near: { id: near.id, place } })
        },
        viewMode: () => d.prefs().libraryView,
        setViewMode: (mode) => {
          d.prefs().libraryView = mode
          d.scheduleDeviceSave()
        },
      },
      folderId,
    )

  const openRoot = (): void => {
    ensureRoot()
    open(LIBRARY_ROOT_ID)
  }

  return {
    createFace,
    mountFolder,
    openRoot,
    repaint,
    label,
    /**
     * 通用的「删除这块」删到资料库的东西时走这里：删文件夹要带走里面的，而那层关系只在入口表里。
     * 返回剩下的、不归资料库管的。
     */
    removeOwned: (ids: readonly string[]): string[] => {
      if (ids.includes(LIBRARY_ROOT_ID)) d.layers().toast(t('ui.lib.rootUndeletable'), 'warn')
      const nodes = ids.flatMap((id) => nodeOfRef(id) ?? [])
      if (nodes.length > 0) remove(nodes)
      return ids.filter((id) => id !== LIBRARY_ROOT_ID && !nodes.some((n) => n.ref === id))
    },
    /** 这一篇放在哪几层文件夹里（外 → 内）；不是资料库的文档 ⇒ 空 */
    foldersAbove: (id: string): Block[] => {
      const n = nodeOfRef(id)
      return n ? docTreePath(n).flatMap((p) => (p.block ? [p.block] : [])) : []
    },
  }
}
