/**
 * 资料库的装配：左栏那棵树、文档里的下级卡片、「我的资料库」那一页，和它们的全部写入。
 *
 * 判据在 `core/library`；大纲那边（页清单、目录、日记）一处都不经过这里。
 */
import type { DocNode } from '../../core/cards/groups.ts'
import {
  LIBRARY_ROOT_ID,
  blockLabel,
  buildLibraryTree,
  canonicalEmbedSourceId,
  docTreePath,
  isDeleted,
  isLibraryDoc,
  libraryBelow,
  libraryEntriesOf,
  libraryExcerpt,
  libraryGoneWith,
  libraryKidsOf,
  libraryRefusal,
  libraryTitleOf,
  mkBlock,
  mkLibraryDoc,
  mkLibraryRoot,
  moveInLibrary,
  placeInLibrary,
  takeFromLibrary,
  uuidv7Hex,
  writeBlockContent,
  type Block,
  type DocTreeEntry,
  type LibraryNode,
  type LibrarySpot,
  type LibraryTree,
  type OpenAction,
} from '../../core/index.ts'
import { DOC_TREE_BLOCK_ID, docTreeEntriesOf, type DocTreeNode } from '../../core/doctree/doc-tree.ts'
import { hasLegacyKind, isLegacyNotebook, legacyKindInto, legacyPageInto, planLegacyHeadings, planLegacyLibrary } from '../../core/migrations/library-notebooks.ts'
import { displayNameOf } from '../../core/index.ts'
import { ordBetween } from '../../core/model/order.ts'
import { walkForest } from '../../core/model/walk.ts'
import { writeDocTreeInTx } from '../../core/doctree/write.ts'
import { iconOf } from '../../core/identity/faces.ts'
import { prop, ICON_PROP } from '../../core/model/model.ts'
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
  /** 写系统剪贴板（目录行复制给外部应用的是文档名纯文本） */
  copyText: (text: string, label?: string) => void
  /** 收掉正看着这几块的页签：删掉的文档不该把人丢到大纲里的某一页 */
  closeTabsOf: (ids: readonly string[]) => void
  undo: () => void
  /** 这一篇连同下级今天该复习几张卡 */
  cardsDue: (id: string) => number
  cardsTotal: (id: string) => number
  openCards: (id: string, how: 'review' | 'order' | 'manage') => void
  ensureDoc: (ids: readonly string[], then: () => void) => void
  /** 隐藏单例不在任何一屏里：钉住，别被工作集预算淘汰 */
  pin: (id: string) => void
  /** 「我的资料库」那一页开着就重画 */
  syncFolder: () => void
  /** 编辑区里每一段的段尾：带下级的文档把卡片放在这里 */
  sections: () => { host: string; slot: HTMLElement }[]
}

/** 一次最多预读这么多篇的正文做摘要；更多的等滚到再说（下一次重画接着读） */
const PRELOAD = 60

/**
 * 目录行的会话剪贴板：只抓剪下的这一处位置记录（粘贴＝移动它，文档本体不动）；
 * 镜像改走菜单「克隆到…」／⌥拖，不再占 ⌘C／⌘V。
 */
type LibraryClip = { ref: string; entry: string }

export function setupLibrary(d: LibraryWiringDeps) {
  const { kb } = d
  const find = (id: string): Block | undefined => kb.get(id)
  const faces = new Set<DocTreeFace>()
  let clip: LibraryClip | null = null

  const label = (b: Block | undefined): string => {
    if (!b) return t('ui.lib.missing')
    if (b.id === LIBRARY_ROOT_ID) return t('ui.lib.root')
    return libraryTitleOf(b) || t('ui.lib.untitledDoc')
  }
  /** 自己挑过的图标优先；没挑过的，下面装了东西就画成文件夹 */
  const iconFor = (b: Block | undefined, holds: boolean, open = false): string =>
    b && prop<string>(b, ICON_PROP) ? (iconOf(b) ?? 'lucide:file-text') : holds ? (open ? 'lucide:folder-open' : 'lucide:folder') : 'lucide:file-text'

  /* ------------------------------------------------------------ 树 */

  let cached: LibraryTree | null = null
  let timer = 0
  let writes = 0
  /** 卡片上念过正文的那几篇：里面改了字，摘要要跟着变 */
  const read = new Set<string>()
  const tree = (): LibraryTree => (cached ??= buildLibraryTree(libraryEntriesOf((id) => kb.getIncludingDeleted(id)), find))
  const repaint = (): void => {
    window.clearTimeout(timer)
    timer = 0
    for (const f of faces) f.sync()
    d.syncFolder()
    syncSections()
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
      const wasItem = cached?.byRef.get(id) !== undefined
      if (id === LIBRARY_ROOT_ID || !b || wasItem || isLibraryDoc(b)) {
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

  /** 从哪一处点开的：同一篇放在几处时，高亮与面包屑认这一处 */
  let opened = ''
  const nodeOf = (id: string): LibraryNode | undefined => {
    const from = tree().byId.get(opened)
    return from?.ref === id ? from : tree().byRef.get(id)?.[0]
  }

  /** 正在看的那一篇（聚焦到文中某一块时仍算在这一篇里） */
  const currentId = (): string | null => {
    const active = d.activeId()
    for (const id of [active, ...kb.pathOf(active).map((b) => b.id)]) {
      const n = nodeOf(id)
      if (n) return n.id
    }
    return null
  }

  /**
   * 普通点击＝在当前页签里导航过去（和打开一页／点链接同一条时间线：⌘[ 退回刚才看的，
   * 看日记时点开文档也能一步回来）；⌘+点 / 右键「在新标签页打开」另开一张 tab 并行看。
   */
  const open = (id: string, place: OpenAction = 'center', from?: LibraryNode): void => {
    if (from) opened = from.id
    d.openBlock(id, place)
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

  const say = (text: string, see?: () => void): void => {
    const at = writes
    d.layers().toast(text, 'ok', [
      ...(see ? [{ label: t('ui.doctree.see'), run: see }] : []),
      { label: t('cmd.history.undo'), run: () => (writes === at ? d.undo() : d.layers().toast(t('ui.doctree.undoLater'), 'info')) },
    ])
  }

  /** 把块拖进资料库目录：在目标下面生一篇文档，正文放一枚源块的镜像；源块留在原处 */
  const collectInto = (ids: readonly string[], into: LibraryNode): void => {
    const sources = [...new Set(ids.map((id) => canonicalEmbedSourceId(id, find)))].filter((id) => {
      const b = find(id)
      return b !== undefined && !isDeleted(b)
    })
    if (sources.length === 0) return
    const docs = sources.map((id) => {
      const source = find(id)!
      const doc = mkLibraryDoc(blockLabel(source, find))
      const mirror = mkBlock([
        { id: uuidv7Hex(), t: 'ref', to: id, label: blockLabel(source, find) },
      ])
      doc.children = [mirror, ...doc.children]
      return doc
    })
    let ord = (libraryKidsOf(tree(), into.ref) ?? []).at(-1)?.ord ?? null
    const added: DocTreeEntry[] = docs.map((doc) => {
      ord = ordBetween(ord, null)
      return { id: uuidv7Hex(), ref: doc.id, parent: into.ref, ord }
    })
    const at = kb.roots().length
    setOpen(into, true)
    write(
      (entries) => [...entries, ...added],
      (tx) => {
        docs.forEach((doc, i) => tx.insert(doc, null, at + i))
      },
    )
    say(t('ui.doctree.collected', { n: sources.length, name: label(find(into.ref)) }), () => open(into.ref, 'center', into))
  }

  /** 第一层在位置表里是空串 */
  const parentKey = (id: string): string => (id === LIBRARY_ROOT_ID ? '' : id)
  const nameOf = (parent: string): string => (parent === '' ? t('ui.lib.root') : label(find(parent)))

  /** `under` ＝ 从哪一行里建的：建完把那一行展开 */
  const create = (parent: string, name: string, under?: DocTreeNode | null): string => {
    const item = mkLibraryDoc(name)
    write(
      (e) => placeInLibrary(e, tree(), { id: uuidv7Hex(), ref: item.id }, { parent }),
      (tx) => tx.insert(item, null, kb.roots().length),
    )
    const into = under ?? (parent === '' ? undefined : nodeOf(parent))
    if (into) {
      setOpen(into, true)
      repaint()
    }
    return item.id
  }

  const refused = (ref: string, parent: string, moving?: string): boolean => {
    const why = libraryRefusal(tree(), ref, parent, moving)
    if (why) d.layers().toast(t(why === 'duplicate' ? 'ui.lib.duplicate' : 'ui.lib.cycle'), 'warn')
    return why !== null
  }

  /** 同一篇再放一处（镜像）：菜单／⌥拖／⌘V 共用；内容与下面的东西都是同一份 */
  const mirrorInto = (ref: string, spot: LibrarySpot, target?: LibraryNode): void => {
    const doc = find(ref)
    if (!doc || refused(ref, spot.parent)) return
    const into = target ?? (spot.parent === '' ? undefined : nodeOf(spot.parent))
    if (into) setOpen(into, true)
    const at = tree()
    write((e) => placeInLibrary(e, at, { id: uuidv7Hex(), ref }, spot))
    say(t('ui.lib.mirrored', { name: label(doc), into: nameOf(spot.parent) }))
  }

  /** 移动写入本体；准入由调用方先验（拖拽/菜单与剪切粘贴共用这一笔） */
  const applyMove = (n: LibraryNode, spot: LibrarySpot): void => {
    const same = (n.parent?.ref ?? '') === spot.parent
    const at = tree()
    write((e) => moveInLibrary(e, at, n.entry, spot))
    if (!same) say(t('ui.lib.moved', { name: label(n.block), into: nameOf(spot.parent) }))
  }

  const move = (n: LibraryNode, spot: LibrarySpot): void => {
    if (refused(n.ref, spot.parent, n.entry)) return
    applyMove(n, spot)
  }

  const copyRow = (n: DocTreeNode): void => {
    const at = tree().byId.get(n.id)
    if (!at?.block) return
    if (clip) {
      clip = null
      repaint()
    }
    const name = label(at.block)
    d.copyText(name, t('ui.lib.copied', { name }))
  }

  const cutRow = (n: DocTreeNode): void => {
    const at = tree().byId.get(n.id)
    if (!at?.block) return
    clip = { ref: at.ref, entry: at.entry }
    repaint()
    d.layers().toast(t('ui.lib.cutOne', { name: label(at.block) }), 'info')
  }

  const clipGone = (): void => {
    clip = null
    repaint()
    d.layers().toast(t('ui.lib.clipGone'), 'warn')
  }

  /** ⌘V：把剪下的这一处移到聚焦文档下；没有聚焦行 ⇒ 第一层末尾 */
  const pasteRow = (target: DocTreeNode | null): void => {
    const current = clip
    if (!current) return
    const doc = find(current.ref)
    if (!doc || !isLibraryDoc(doc) || isDeleted(doc)) return clipGone()
    const into = target ? tree().byId.get(target.id) : undefined
    const spot: LibrarySpot = { parent: into ? into.ref : '' }
    const from = tree().byRef.get(current.ref)?.find((n) => n.entry === current.entry)
    if (!from) return clipGone()
    if (refused(current.ref, spot.parent, current.entry)) return
    if (into) setOpen(into, true)
    clip = null
    applyMove(from, spot)
  }

  const cancelCut = (): boolean => {
    if (!clip) return false
    clip = null
    repaint()
    d.layers().toast(t('ui.lib.cutCancelled'), 'info')
    return true
  }

  const rename = (id: string, name: string): void => {
    d.run((tx) => tx.patch(id, (b) => writeBlockContent(b, mkBlock(name).content)))
  }

  /** 只从这一处拿走；别处还放着，文档一个字节不动 */
  const takeOut = (n: LibraryNode): void => {
    write((e) => takeFromLibrary(e, n.entry))
    say(t('ui.lib.takenOut', { name: label(n.block), from: nameOf(n.parent?.ref ?? '') }))
  }

  /** 删掉这几篇：下面只放在这里的一起进回收站；位置留着，撤销或恢复时原位回来 */
  const remove = (picked: readonly string[]): void => {
    const ids = libraryGoneWith(tree(), picked)
    const name = picked.map((id) => label(find(id))).join(', ')
    d.closeTabsOf(ids)
    d.run((tx) => {
      for (const id of ids) tx.remove(id)
    })
    cached = null
    repaint()
    const more = ids.length - picked.length
    say(more > 0 ? t('ui.lib.deletedMany', { name, n: more }) : t('ui.lib.deleted', { name }))
  }

  /* ------------------------------------------------------------ 旧资料库 */

  const legacyNotebooks = (): Block[] => kb.pages().filter(isLegacyNotebook)

  const adoptLegacy = (): void => {
    const plan = planLegacyLibrary({
      notebooks: legacyNotebooks(),
      outline: docTreeEntriesOf(kb.getIncludingDeleted(DOC_TREE_BLOCK_ID)),
      library: libraryEntriesOf((id) => kb.getIncludingDeleted(id)),
      get: find,
    })
    const pages = plan.docs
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
    d.closeTabsOf(pages)
    write(
      () => plan.library,
      (tx) => {
        for (const id of pages) {
          const title = displayNameOf(find(id)!)
          tx.patch(id, (b) => legacyPageInto(b, title))
        }
        for (const id of kinds) {
          let inner: Block | null = null
          tx.patch(id, (b) => void (inner = legacyKindInto(b, (x) => find(x) !== undefined)))
          if (inner) tx.insert(inner, id, 0)
        }
        for (const m of headingMoves) tx.move(m.id, m.parent, m.index)
        writeDocTreeInTx(kb, tx, () => plan.outline)
      },
    )
    say(t('ui.lib.legacyDone', { n: plan.docs.length }))
  }

  /* ------------------------------------------------------------ 菜单 */

  /** 挑一个上级：每一篇都能当上级，放不进去的不列 */
  const pickParent = (n: LibraryNode, title: string, moving: string | undefined, onPick: (parent: string) => void): void => {
    const fits = (parent: string): boolean => libraryRefusal(tree(), n.ref, parent, moving) === null && !(moving && parent === (n.parent?.ref ?? ''))
    const rows: Row[] = fits('') ? [{ id: LIBRARY_ROOT_ID, label: t('ui.lib.root'), icon: 'lucide:library' }] : []
    const seen = new Set<string>([n.ref])
    const visit = (nodes: readonly LibraryNode[]): void => {
      for (const x of nodes) {
        if (seen.has(x.ref)) continue
        seen.add(x.ref)
        if (fits(x.ref)) {
          const path = [t('ui.lib.root'), ...docTreePath(x).map((p) => label(p.block))].join(' / ')
          rows.push({ id: x.ref, label: label(x.block), sourcePath: path, search: path, icon: iconFor(x.block, x.kids.length > 0) })
        }
        visit(x.kids)
      }
    }
    visit(tree().roots)
    d.layers().openMenu({
      rows,
      anchor: null,
      title,
      width: MENU_WIDTHS.standard,
      searchable: true,
      focusSearch: true,
      emptyText: t('ui.doctree.pickEmpty'),
      onPick: (row) => onPick(parentKey(row.id)),
    })
  }

  const showMenu = (n: LibraryNode, anchor: DOMRect, trigger: HTMLElement, face: DocTreeFace | null): void => {
    const places = tree().byRef.get(n.ref)?.length ?? 1
    d.layers().openMenu({
      rows: [
        { id: 'open', label: t('ui.lib.open'), icon: iconFor(n.block, n.kids.length > 0, true) },
        { id: 'openTab', label: t('ui.lib.openTab'), icon: 'lucide:square-plus' },
        { id: 'dock', label: t('ui.lib.openDock'), icon: 'lucide:panel-right' },
        { id: 'doc', label: t('ui.lib.newDocIn'), icon: 'lucide:file-plus' },
        { id: 'rename', label: t('ui.lib.rename'), icon: 'lucide:pencil', ...(face ? { keyHint: 'F2' } : {}) },
        { id: 'mirror', label: t('ui.lib.mirrorTo'), icon: 'lucide:copy-plus', tip: t('ui.lib.sharedTip') },
        { id: 'move', label: t('ui.lib.moveTo'), icon: 'lucide:folder-input' },
        ...(places > 1 ? [{ id: 'takeOut', label: t('ui.lib.takeOut'), icon: 'lucide:unlink' }] : []),
        { id: 'cards-review', label: t('menu.label.reviewThis'), icon: 'lucide:square-stack', ...(d.cardsDue(n.ref) > 0 ? { hint: String(d.cardsDue(n.ref)) } : {}) },
        { id: 'cards-order', label: t('ui.card.menuOrder'), icon: 'lucide:list-ordered' },
        { id: 'cards-manage', label: t('ui.card.menuManage'), icon: 'lucide:list-checks' },
        { id: 'delete', label: places > 1 ? t('ui.lib.deleteAll', { n: places }) : t('ui.lib.delete'), icon: 'lucide:trash-2', danger: true },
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
            return open(now.ref, 'center', now)
          case 'openTab':
            return open(now.ref, 'tab', now)
          case 'dock':
            return open(now.ref, 'dock')
          case 'doc':
            return open(create(now.ref, '', now))
          case 'rename':
            return renameWith(now, face)
          case 'mirror':
            return pickParent(now, t('ui.lib.mirrorTo'), undefined, (parent) => mirrorInto(now.ref, { parent }))
          case 'move':
            return pickParent(now, t('ui.lib.moveTo'), now.entry, (parent) => move(now, { parent }))
          case 'takeOut':
            return takeOut(now)
          case 'cards-review':
            return d.openCards(now.ref, 'review')
          case 'cards-order':
            return d.openCards(now.ref, 'order')
          case 'cards-manage':
            return d.openCards(now.ref, 'manage')
          case 'delete':
            return remove([now.ref])
        }
      },
    })
  }

  /** 改名只有一处编辑框：左栏那一行；左栏没开着时文档名直接在文档标题里改 */
  const renameWith = (n: LibraryNode, face: DocTreeFace | null): void => {
    const at = face ?? [...faces].find((f) => f.root.isConnected) ?? null
    if (!at) return open(n.ref)
    for (const p of docTreePath(n)) setOpen(p, true)
    at.sync()
    at.reveal(n.id)
    at.startRename(n)
  }

  /* ------------------------------------------------------------ 左栏 */

  const spotOf = (to: LibraryNode, at: DropPlace): LibrarySpot =>
    at === 'into' ? { parent: to.ref } : { parent: to.parent?.ref ?? '', near: { entry: to.entry, place: at } }

  const canDrop = (from: DropSource, target: DocTreeNode, at: DropPlace): boolean => {
    const to = tree().byId.get(target.id)
    if (!to) return false
    if (from.kind === 'blocks') {
      const block = to.block
      return at === 'into' && block !== undefined && !isDeleted(block) && isLibraryDoc(block)
    }
    if (from.kind !== 'entry') return false
    const n = tree().byId.get(from.id)
    if (!n || (n === to && !from.copy)) return false
    return libraryRefusal(tree(), n.ref, spotOf(to, at).parent, from.copy ? undefined : n.entry) === null
  }

  const skin = (): DocTreeSkin => ({
    id: 'longlib',
    cardTitle: t('ui.lib.title'),
    title: t('ui.lib.root'),
    onTitle: () => openRoot(),
    titleIcon: 'lucide:library',
    head: [{ icon: 'lucide:plus', fallback: 'plus', label: t('ui.lib.newDoc'), run: () => open(create('', '')) }],
    searchable: false,
    notice: () => {
      const n = legacyNotebooks().length
      return n === 0 ? null : { text: t('ui.lib.legacyText', { n }), label: t('ui.lib.legacyRun'), run: adoptLegacy }
    },
    rowActs: () => ['add', 'menu'],
    childKind: 'doc',
    addLabel: t('ui.lib.newDocIn'),
    draftIcon: () => 'lucide:file-text',
    empty: () => ({
      title: t('ui.lib.sideEmptyTitle'),
      hint: t('ui.lib.sideEmptyHint'),
      icon: 'lucide:library',
      primary: { label: t('ui.lib.newDoc'), onClick: () => open(create('', '')) },
    }),
  })

  const createFace = (): { sync: () => DockCard; dispose: () => void } => {
    const made: DocTreeFace = new DocTreeFace(
      {
        tree,
        currentId,
        label,
        icon: (n) => iconFor(n.block, n.kids.length > 0),
        isOpen,
        setOpen,
        open: (n, place) => {
          if (n.kids.length > 0) setOpen(n, true)
          open(n.ref, place, tree().byId.get(n.id))
        },
        create: (parent, name) => open(create(parent?.ref ?? '', name, parent)),
        rename: (n, name) => rename(n.ref, name),
        menu: (n, anchor, trigger) => {
          const at = tree().byId.get(n.id)
          if (at) showMenu(at, anchor, trigger, made)
        },
        canDrop,
        drop: (from, target, at) => {
          const to = tree().byId.get(target.id)
          if (!to) return
          if (from.kind === 'blocks') {
            if (at === 'into') collectInto(from.ids, to)
            return
          }
          if (from.kind !== 'entry') return
          const n = tree().byId.get(from.id)
          if (!n) return
          if (at === 'into') setOpen(to, true)
          if (from.copy) mirrorInto(n.ref, spotOf(to, at), to)
          else move(n, spotOf(to, at))
        },
        docRefOf: (n) => n.ref,
        placesTip: (n) =>
          (tree().byRef.get(n.ref) ?? []).map((x) => [t('ui.lib.root'), ...docTreePath(x).map((p) => label(p.block))].join(' / ')).join('\n'),
        clip: {
          copy: copyRow,
          cut: cutRow,
          paste: pasteRow,
          cancelCut,
          isCut: (n) => {
            const c = clip
            return c !== null && tree().byId.get(n.id)?.entry === c.entry
          },
        },
      },
      skin(),
    )
    faces.add(made)
    return { sync: () => made.sync(), dispose: () => void faces.delete(made) }
  }

  /* ------------------------------------------------------------ 卡片：第一层那一页，与每篇下面 */

  let wanted: string[] = []
  const asked = new Set<string>()
  /** 刚拖进去的那一篇叠在最上面：纸滑到玻璃后面，露出来的就得是它 */
  const front = new Map<string, string>()

  const paper = (n: LibraryNode, max?: number): LibraryPaperVM => {
    const b = n.block!
    if (kb.needsDoc(b.id)) {
      if (!asked.has(b.id)) wanted.push(b.id)
      return { title: label(b), excerpt: '' }
    }
    read.add(b.id)
    return { title: label(b), excerpt: libraryExcerpt(b, max) }
  }

  const readFolder = (folderId: string): LibraryFolderVM | null => {
    const kids = libraryKidsOf(tree(), folderId)
    if (!kids || (folderId !== LIBRARY_ROOT_ID && !find(folderId))) return null
    const items = kids.map((n): LibraryItemVM => {
      const first = front.get(n.ref)
      const papers = [...n.kids.filter((k) => k.ref === first), ...n.kids.filter((k) => k.ref !== first)]
      return {
        id: n.ref,
        kind: n.kids.length > 0 ? 'folder' : 'doc',
        ...paper(n, 420),
        updatedAt: n.block?.modified ?? n.block?.created ?? 0,
        papers: papers.slice(0, 3).map((k) => paper(k)),
        count: n.kids.length > 0 ? libraryBelow(tree(), n.ref).size : 0,
        due: d.cardsDue(n.ref),
        cards: d.cardsTotal(n.ref),
      }
    })
    preload()
    return { id: folderId, title: label(find(folderId) ?? kb.getIncludingDeleted(folderId)), items }
  }

  const preload = (): void => {
    const ids = [...new Set(wanted)].slice(0, PRELOAD)
    wanted = []
    if (ids.length === 0) return
    // 每篇只问一次：读不到的（刚被删）不会让每次重画都去读一遍库
    for (const id of ids) asked.add(id)
    d.ensureDoc(ids, soon)
  }

  const mountFolder = (folderId: string, embedded = false): FolderFace => {
    const kid = (id: string): LibraryNode | undefined =>
      (folderId === LIBRARY_ROOT_ID ? tree().roots : (nodeOf(folderId)?.kids ?? [])).find((n) => n.ref === id)
    return new FolderFace(
      {
        read: readFolder,
        open: (id, place) => open(id, place, kid(id)),
        review: (id) => d.openCards(id, 'review'),
        newDoc: (into) => open(create(parentKey(into), '')),
        menu: (id, anchor, trigger) => {
          const n = kid(id)
          if (n) showMenu(n, anchor, trigger, null)
        },
        moveInto: (id, into, copy) => {
          const n = kid(id)
          if (!n || refused(n.ref, into, copy ? undefined : n.entry)) return false
          front.set(into, id)
          if (copy) mirrorInto(n.ref, { parent: into })
          else applyMove(n, { parent: into })
          return true
        },
        reorder: (id, nearId, place) => {
          const n = kid(id)
          const near = kid(nearId)
          if (n && near) move(n, { parent: parentKey(folderId), near: { entry: near.entry, place } })
        },
        viewMode: () => d.prefs().libraryView,
        setViewMode: (mode) => {
          d.prefs().libraryView = mode
          d.scheduleDeviceSave()
          repaint()
        },
      },
      folderId,
      embedded,
    )
  }

  /** 带下级的文档：正文照写，下面的东西是一格格卡片 */
  const sections = new Map<string, FolderFace>()
  const room = new ResizeObserver((seen) => {
    for (const e of seen) {
      const h = e.borderBoxSize[0]?.blockSize ?? 0
      if (h > 0) e.target.closest<HTMLElement>('#editor')?.style.setProperty('--lib-cards-h', CSS.px(Math.ceil(h)).toString())
    }
  })
  const syncSections = (): void => {
    const live = new Set<string>()
    for (const { host, slot } of d.sections()) {
      if (!(libraryKidsOf(tree(), host) ?? []).length || host === LIBRARY_ROOT_ID) continue
      live.add(host)
      const face = sections.get(host) ?? mountFolder(host, true)
      sections.set(host, face)
      if (face.root.parentElement === slot) face.sync()
      else face.mount(slot, slot.querySelector(':scope > .mount'))
      const sec = slot.closest<HTMLElement>('.sec')
      if (sec) sec.dataset.libCards = '1'
    }
    for (const [host, face] of sections) {
      if (live.has(host)) continue
      room.unobserve(face.root)
      delete face.root.closest<HTMLElement>('.sec')?.dataset.libCards
      face.dispose()
      sections.delete(host)
    }
    // 卡片放在正文上面时，标题行按它的高腾出地方；多一格少一格都在这里跟上
    for (const face of sections.values()) room.observe(face.root)
  }

  const openRoot = (): void => {
    ensureRoot()
    open(LIBRARY_ROOT_ID)
  }

  return {
    createFace,
    mountFolder,
    openRoot,
    repaint,
    syncSections,
    label,
    /** 整棵目录的名字与下级（闪卡按文件夹分组用） */
    outline: (): DocNode[] => {
      const node = (n: LibraryNode): DocNode => ({ id: n.ref, title: label(n.block), kids: n.kids.map(node) })
      return tree().roots.map(node)
    },
    /** 页签上的图标与左栏同一句判据；不是资料库的文档 ⇒ undefined */
    tabIcon: (id: string): string | undefined => {
      const n = nodeOf(id)
      return n && iconFor(n.block, n.kids.length > 0)
    },
    /**
     * 通用的「删除这块」删到资料库的东西时走这里：下面的要跟着走，而那层关系只在位置表里。
     * 返回剩下的、不归资料库管的。
     */
    removeOwned: (ids: readonly string[]): string[] => {
      if (ids.includes(LIBRARY_ROOT_ID)) d.layers().toast(t('ui.lib.rootUndeletable'), 'warn')
      const mine = ids.filter((id) => tree().byRef.get(id) !== undefined)
      if (mine.length > 0) remove(mine)
      return ids.filter((id) => id !== LIBRARY_ROOT_ID && !mine.includes(id))
    },
    /** 这一篇的上级（外 → 内）；不是资料库的文档 ⇒ 空 */
    foldersAbove: (id: string): Block[] => {
      const n = nodeOf(id)
      return n ? docTreePath(n).flatMap((p) => (p.block ? [p.block] : [])) : []
    },
  }
}
