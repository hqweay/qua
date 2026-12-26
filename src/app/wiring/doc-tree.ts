/**
 * 资料库目录的装配：一棵现算的树、几张目录面、正文下方的子页卡片，和它们的全部写入。
 *
 * 判据在 `core/doctree`；这里只负责三件它不知道的事：
 *   · 什么时候要重算（入口表、页面与标签变了才算；普通块打字一次都不算）；
 *   · 建页要先核定名字、跨页写入要先把那一页装齐；
 *   · 说人话、给撤销。
 */
import {
  ASSET_TYPE,
  DOC_TREE_BLOCK_ID,
  addDocTreeEntry,
  buildDocTree,
  canonicalEmbedSourceId,
  blockLabel,
  docTreeEntriesOf,
  docTreePath,
  docTreeRefusal,
  referenceTargetId,
  isBlankPlaceholder,
  isDocTreeTarget,
  isJournal,
  mkBlock,
  mkPageBlock,
  moveDocTreeEntry,
  pinDocTreeEntry,
  primaryAliasOf,
  removeDocTreeEntry,
  setDocTreeRule,
  tagIdsOf,
  uuidv7Hex,
  walkForest,
  writeBlockSource,
  type Block,
  type DocTree,
  type DocTreeEntry,
  type DocTreeNode,
  type DocTreeSpot,
  type OpenAction,
} from '../../core/index.ts'
import { parseWebFetchUrl, type WebFetchOutcome } from '../../core/ai/web.ts'
import { docTreeZip } from '../../core/doctree/export.ts'
import type { AssetMeta, AssetView } from '../../core/infra/assets.ts'
import { writeDocTreeInTx } from '../../core/doctree/write.ts'
import { faceOfByFind } from '../../core/identity/faces.ts'
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { t } from '../../core/infra/msg.ts'
import type { Prefs } from '../../core/infra/workspace.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Tx } from '../../core/kb/types.ts'
import type { BlockStore } from '../../core/model/store.ts'
import { ChildCards, type PreviewLine } from '../../ui/doctree/child-cards.ts'
import { DocTreeFace, type DropPlace, type DropSource } from '../../ui/doctree/doc-tree-face.ts'
import { renderRulePanel } from '../../ui/doctree/rule-panel.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import type { TxRun } from '../commands/types.ts'

export interface DocTreeDeps {
  loadPages: (ids: readonly string[]) => Promise<Block[]>
  logicalLibraryId: () => Promise<string | undefined>
  assetView: (hash: string) => AssetView
  putFile: (file: File) => Promise<AssetMeta | null>
  archiveLink?: (url: string) => Promise<WebFetchOutcome>
  kb: MemoryKb
  store: BlockStore
  run: TxRun
  layers: () => Layers
  prefs: () => Prefs
  scheduleDeviceSave: () => void
  activeId: () => string
  openBlock: (id: string, place: OpenAction) => void
  renamePage: (id: string, name: string) => void
  deletePage: (id: string) => void
  undo: () => void
  ensureDoc: (ids: readonly string[], then: () => void) => void
  /** 打开（或亮出）目录面板 */
  showPanel: () => void
  /** 目录空态次入口：去今日日记流（由装配层注入） */
  goJournal?: () => void
  /** 已经摆出来的目录面重画 */
  syncFaces: () => void
  /** 正文各段末尾的挂载位（宿主块 id → 槽） */
  sections: () => { host: string; slot: HTMLElement }[]
  /** 首建的入口表不在启动的常驻集合里：补钉住，别被预算淘汰 */
  pin: (id: string) => void
  /** 直接打了这个标签的块（全库）；网页版没有库端读口 ⇒ `null` */
  taggedIds: (tagId: string) => Promise<readonly string[]> | null
}

/** 卡片里最多念几行正文 */
const PREVIEW_LINES = 7
/** 记几个最近收录过的位置 */
const RECENT = 5

export function setupDocTree(d: DocTreeDeps) {
  const { kb } = d
  const find = (id: string): Block | undefined => kb.get(id)
  const label = (b: Block | undefined): string => (b ? blockLabel(b, find) : t('ui.doctree.missingName'))
  const nameOf = (n: DocTreeNode): string => label(n.block)
  const pathOf = (n: DocTreeNode): string => docTreePath(n).map(nameOf).join(' / ')
  const iconOf = (n: DocTreeNode): string =>
    (n.block && faceOfByFind(n.block, find)) || (n.depth === 0 ? 'lucide:notebook' : 'lucide:file-text')

  /* ------------------------------------------------------------ 树的缓存 */

  let cached: DocTree | null = null
  let timer = 0
  const entries = (): DocTreeEntry[] => docTreeEntriesOf(kb.get(DOC_TREE_BLOCK_ID))
  const tree = (): DocTree => {
    cached ??= buildDocTree(entries(), { get: find, targets: () => [...new Set([...kb.pages(), ...kb.tags()])] })
    return cached
  }
  const repaint = (): void => {
    window.clearTimeout(timer)
    timer = 0
    d.syncFaces()
    syncSections()
  }
  const invalidate = (): void => {
    cached = null
    if (timer === 0) timer = window.setTimeout(repaint, 60)
  }
  /** 每次写入递增：提示条上的「撤销」只在这之后没有别的改动时才直接撤 */
  let writes = 0
  d.store.subscribe((_source, ids) => {
    writes++
    if (!ids) return invalidate()
    for (const id of ids) {
      const b = kb.getIncludingDeleted(id)
      // 曾经在树里、现在失去 page/tag 露面 ⇒ 旧树还留着那一行，也得作废
      const wasTarget = cached?.byRef.get(id) !== undefined
      // 认不出来的（刚删、刚清除）按可能相关算；普通块打字到这里就结束
      if (id === DOC_TREE_BLOCK_ID || !b || wasTarget || isDocTreeTarget(b)) return invalidate()
      if (previewed.has(id)) return invalidate()
    }
  })
  d.store.subscribeLoaded(() => {
    cached = null
  })

  /* ------------------------------------------------------------ 正在看哪一行 */

  /** 同一页有几个入口：记住是从哪一个点进来的 */
  let lastOpened = ''
  const current = (): DocTreeNode | null => {
    const active = d.activeId()
    const via = tree().byId.get(lastOpened)
    return via?.ref === active ? via : (tree().byRef.get(active)?.[0] ?? null)
  }

  const isOpen = (n: DocTreeNode): boolean => d.prefs().docTreeOpen[n.id] ?? n.depth === 0
  const setOpen = (n: DocTreeNode, open: boolean): void => {
    const map = d.prefs().docTreeOpen
    if (open === (n.depth === 0)) delete map[n.id]
    else map[n.id] = open
    d.scheduleDeviceSave()
  }

  const open = (n: DocTreeNode, place: OpenAction): void => {
    if (!n.block) return
    lastOpened = n.id
    d.openBlock(n.ref, place)
    repaint()
  }

  /* ------------------------------------------------------------ 写入 */

  const say = (text: string, see?: () => void): void => {
    const at = writes
    d.layers().toast(text, 'ok', [
      ...(see ? [{ label: t('ui.doctree.see'), run: see }] : []),
      {
        label: t('cmd.history.undo'),
        run: () => (writes === at ? d.undo() : d.layers().toast(t('ui.doctree.undoLater'), 'info')),
      },
    ])
  }

  const write = (mutate: (e: DocTreeEntry[]) => DocTreeEntry[], also?: (tx: Tx) => void): void => {
    d.run((tx) => {
      also?.(tx)
      writeDocTreeInTx(kb, tx, mutate)
    })
    d.pin(DOC_TREE_BLOCK_ID)
    cached = null
    repaint()
  }

  /** 进不去就说为什么；已经在那儿了就直接带过去 */
  const refused = (ref: string, spot: DocTreeSpot, moving?: string): boolean => {
    const no = docTreeRefusal(tree(), ref, spot.parent, moving)
    if (!no) return false
    if (no.reason === 'cycle') d.layers().toast(t('ui.doctree.cycle'), 'warn')
    else {
      d.layers().toast(t('ui.doctree.already'), 'info')
      reveal(no.at)
    }
    return true
  }

  const place = (ref: string, spot: DocTreeSpot): void => {
    if (refused(ref, spot)) return
    const into = tree().byId.get(spot.parent)
    write((e) => addDocTreeEntry(e, tree(), { id: uuidv7Hex(), ref }, spot))
    if (into) setOpen(into, true)
    say(t('ui.doctree.placed', { name: label(kb.get(ref)), into: into ? nameOf(into) : t('ui.doctree.title') }))
  }

  const move = (n: DocTreeNode, spot: DocTreeSpot): void => {
    if (refused(n.ref, spot, n.id)) return
    const same = (n.parent?.id ?? '') === spot.parent
    const into = tree().byId.get(spot.parent)
    write((e) => moveDocTreeEntry(e, tree(), n.id, spot))
    if (into) setOpen(into, true)
    say(same ? t('ui.doctree.reordered') : t('ui.doctree.moved', { name: nameOf(n), into: into ? nameOf(into) : t('ui.doctree.title') }))
  }

  /**
   * 新建一页并放进来。页名全库唯一，而目录里「复盘」「参考资料」这种名字必然重复：
   * 被占了就把上级名放在前面当全名（`山坡草地/复盘`），显示仍是最后一段。
   */
  const create = async (parent: DocTreeNode | null, name: string, body: Block[] = []): Promise<void> => {
    const under = `${parent ? nameOf(parent) : t('ui.doctree.title')}/${name}`
    const names = [name, under, ...Array.from({ length: 20 }, (_, i) => `${under} ${i + 2}`)]
    await kb.prepareAlias(names)
    const alias = names.find((x) => kb.aliasState(x).kind === 'absent')
    if (alias === undefined) return d.layers().toast(t('ui.doctree.nameTaken', { name }), 'warn')
    const page: Block = { ...mkPageBlock(alias), content: mkBlock(name).content }
    page.children.unshift(...body)
    // 等名字核定的那一下里树可能变过：按现在的样子再取一次上级
    const at = parent ? tree().byId.get(parent.id) : undefined
    if (parent && !at) return
    const id = uuidv7Hex()
    write(
      (e) => addDocTreeEntry(e, tree(), { id, ref: page.id }, { parent: at?.id ?? '' }),
      (tx) => tx.insert(page, null, kb.roots().length),
    )
    if (at) setOpen(at, true)
    const n = tree().byId.get(id)
    if (n) open(n, 'center')
  }

  const remove = (n: DocTreeNode): void => {
    write((e) => removeDocTreeEntry(e, n.id))
    say(t('ui.doctree.removed', { name: nameOf(n) }))
  }

  /* ------------------------------------------------------------ 挑一个位置 */

  const targetRows = (ok: (n: DocTreeNode) => boolean, recent: readonly string[]): Row[] => {
    const rows: Row[] = []
    const visit = (nodes: readonly DocTreeNode[]): void => {
      for (const n of nodes) {
        if (n.block && ok(n)) {
          const first = recent.includes(n.ref)
          rows.push({
            id: n.id,
            label: nameOf(n),
            hint: pathOf(n),
            search: pathOf(n),
            icon: iconOf(n),
            group: first ? 'doctree/1-recent' : 'doctree/2-all',
          })
        }
        visit(n.kids)
      }
    }
    visit(tree().roots)
    const rank = (r: Row): number => (r.group === 'doctree/1-recent' ? recent.indexOf(tree().byId.get(r.id)!.ref) : RECENT)
    return rows.sort((a, b) => rank(a) - rank(b))
  }

  const pickPlace = (o: { title: string; ok: (n: DocTreeNode) => boolean; anchor?: DOMRect | null; recent?: boolean; onPick: (n: DocTreeNode) => void }): void => {
    d.layers().openMenu({
      rows: targetRows(o.ok, o.recent ? d.prefs().docTreeRecent : []),
      anchor: o.anchor ?? null,
      title: o.title,
      width: MENU_WIDTHS.standard,
      searchable: true,
      focusSearch: true,
      placeholder: t('ui.doctree.pickPlaceholder'),
      emptyText: t('ui.doctree.pickEmpty'),
      onPick: (row) => {
        const n = tree().byId.get(row.id)
        if (n) o.onPick(n)
      },
    })
  }

  /* ------------------------------------------------------------ 收录：把块镜像进一页 */

  /** 收进一页＝在那一页末尾各放一枚镜像：两边是同一份内容，日记原样不动 */
  const collectInto = (ids: readonly string[], ref: string): void => {
    if (kb.needsDoc(ref)) {
      d.ensureDoc([ref], () => {
        if (!kb.needsDoc(ref)) collectInto(ids, ref)
      })
      return
    }
    const page = kb.get(ref)
    if (!page) return
    const have = new Set<string>()
    walkForest([page], (b) => {
      have.add(b.id)
      const to = referenceTargetId(b)
      if (to) have.add(to)
    })
    const above = new Set(kb.pathOf(ref).map((b) => b.id))
    const sources = [...new Set(ids.map((id) => canonicalEmbedSourceId(id, find)))].filter(
      (id) => kb.get(id) !== undefined && !have.has(id) && !above.has(id),
    )
    if (sources.length === 0) return d.layers().toast(t('ui.doctree.collectedAlready', { name: label(page) }), 'info')
    // 末尾那个等着落笔的空行留在最后
    const last = page.children.at(-1)
    const at = last && isBlankPlaceholder(last) ? page.children.length - 1 : page.children.length
    d.run((tx) => {
      sources.forEach((block, i) => {
        const source = find(block)
        const mirror = mkBlock([
          { id: uuidv7Hex(), t: 'ref', to: block, label: source ? blockLabel(source, find) : '' },
        ])
        tx.insert(mirror, ref, at + i)
      })
    })
    const prefs = d.prefs()
    prefs.docTreeRecent = [ref, ...prefs.docTreeRecent.filter((x) => x !== ref)].slice(0, RECENT)
    d.scheduleDeviceSave()
    say(t('ui.doctree.collected', { n: sources.length, name: label(page) }), () => {
      const n = tree().byRef.get(ref)?.[0]
      if (n) open(n, 'center')
      else d.openBlock(ref, 'center')
    })
  }

  /** 页面和标签上树，别的收进那一页里 */
  const splitIds = (ids: readonly string[]): { pages: string[]; blocks: string[] } => {
    const pages = ids.filter((id) => isDocTreeTarget(kb.get(id)))
    return { pages, blocks: ids.filter((id) => !pages.includes(id) && kb.get(id) !== undefined && !isJournal(kb.get(id)!)) }
  }

  const collect = (ids: readonly string[], anchor?: DOMRect | null): boolean => {
    const { pages, blocks } = splitIds(ids)
    if (pages.length + blocks.length === 0) return false
    if (tree().roots.length === 0) {
      d.layers().toast(t('ui.doctree.collectNoTree'), 'info')
      d.showPanel()
      return true
    }
    pickPlace({
      title: t(blocks.length > 0 ? 'ui.doctree.collectTitle' : 'ui.doctree.placeTitle'),
      ok: (n) => !ids.includes(n.ref),
      anchor,
      recent: true,
      onPick: (n) => {
        if (blocks.length > 0) collectInto(blocks, n.ref)
        for (const ref of pages) place(ref, { parent: n.id })
      },
    })
    return true
  }

  /* ------------------------------------------------------------ 自动收录 */

  const plainCounts = new Map<string, number>()
  const editRule = (n: DocTreeNode, anchor: DOMRect, trigger?: HTMLElement): void => {
    const layers = d.layers()
    const taggedOf = (tag: string): Block[] => [...new Set([...kb.pages(), ...kb.tags()])].filter((b) => tagIdsOf(b).includes(tag))
    plainCounts.clear()
    layers.openPopover(
      (host) =>
        renderRulePanel(host, {
          where: [...docTreePath(n), n].map(nameOf).join(' / '),
          tags: kb.tags().map((b) => ({ id: b.id, name: label(b) })),
          current: n.rule && !n.rule.gone ? n.rule.tag : null,
          preview: (tag) => ({ names: taggedOf(tag).filter((b) => b.id !== n.ref).map(label), plain: plainCounts.get(tag) ?? null }),
          countPlain: (tag, done) => {
            const asked = d.taggedIds(tag)
            const count = (ids: readonly string[]): number =>
              ids.filter((id) => {
                const b = kb.getIncludingDeleted(id)
                return b === undefined || (kb.get(id) !== undefined && !isDocTreeTarget(b))
              }).length
            if (!asked) {
              const ids: string[] = []
              walkForest(kb.roots(), (b) => void (tagIdsOf(b).includes(tag) && ids.push(b.id)))
              plainCounts.set(tag, count(ids))
              window.setTimeout(done, 0)
              return
            }
            void asked.then((ids) => {
              plainCounts.set(tag, count(ids))
              done()
            }, () => {})
          },
          apply: (tag) => {
            layers.closePopover()
            write((e) => setDocTreeRule(e, tree(), n.id, tag))
            const now = tree().byId.get(n.id)
            if (now) setOpen(now, true)
            repaint()
            say(t('ui.doctree.ruleOn', { n: now?.rule?.count ?? 0 }))
          },
          stop: () => {
            layers.closePopover()
            write((e) => setDocTreeRule(e, tree(), n.id, ''))
            say(t('ui.doctree.ruleOff'))
          },
          close: () => layers.closePopover(),
        }),
      () => (trigger?.isConnected ? trigger.getBoundingClientRect() : anchor),
      undefined,
      trigger ? { el: trigger } : undefined,
      'below',
      { width: 380 },
    )
  }

  const retag = (n: DocTreeNode): void => {
    const tag = n.parent?.rule?.tag
    const b = kb.get(n.ref)
    if (!tag || !b) return
    d.run((tx) => tx.setTags(b.id, [...tagIdsOf(b), tag]))
    say(t('ui.doctree.retagged', { name: nameOf(n) }))
  }

  /* ------------------------------------------------------------ 菜单 */

  let face: DocTreeFace | null = null
  const showMenu = (from: DocTreeFace, n: DocTreeNode, anchor: DOMRect, trigger: HTMLElement): void => {
    const auto = n.origin === 'auto'
    const live = n.block !== undefined
    const rows: Row[] = [
      ...(live ? [
        { id: 'open', label: t('ui.doctree.open'), icon: 'lucide:corner-down-right' },
        { id: 'side', label: t('ui.doctree.openSide'), icon: 'lucide:panel-right-open' },
      ] : []),
      { id: 'add', label: t('ui.doctree.newChild'), icon: 'lucide:plus' },
      { id: 'existing', label: t('ui.doctree.addExisting'), icon: 'lucide:file-plus' },
      ...(live ? [
        { id: 'rule', label: t(n.rule ? 'ui.doctree.ruleEditMenu' : 'ui.doctree.ruleMenu'), icon: 'lucide:zap' },
        ...(n.depth > 0 ? [{ id: 'also', label: t('ui.doctree.also'), icon: 'lucide:copy-plus' }] : []),
        ...(n.depth > 0 && !auto ? [{ id: 'move', label: t('ui.doctree.move'), icon: 'lucide:folder-input' }] : []),
        { id: 'rename', label: t('ui.doctree.rename'), icon: 'lucide:pencil', keyHint: 'F2' },
      ] : []),
      ...(n.origin === 'kept' ? [{ id: 'pin', label: t('ui.doctree.pin'), icon: 'lucide:pin' }] : []),
      auto
        ? { id: 'why', label: t('ui.doctree.autoWhy', { tag: label(kb.get(n.parent?.rule?.tag ?? '')) }), icon: 'lucide:info', disabled: true }
        : { id: 'remove', label: t('ui.doctree.remove'), icon: 'lucide:log-out' },
      ...(live ? [{ id: 'delete', label: t('ui.doctree.delete'), icon: 'lucide:trash-2', danger: true }] : []),
    ]
    d.layers().openMenu({
      rows,
      anchor,
      trigger,
      triggerKey: `doctree:${n.id}`,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        const now = tree().byId.get(n.id)
        if (!now) return
        switch (row.id) {
          case 'open':
            return open(now, 'center')
          case 'side':
            return open(now, 'dock')
          case 'add':
            return from.startDraft(now)
          case 'existing':
            return pickExisting(now)
          case 'rule':
            return editRule(now, anchor)
          case 'also':
            return pickPlace({ title: t('ui.doctree.alsoTitle'), ok: (x) => docTreeRefusal(tree(), now.ref, x.id) === null, onPick: (x) => place(now.ref, { parent: x.id }) })
          case 'move':
            return pickPlace({ title: t('ui.doctree.moveTitle'), ok: (x) => docTreeRefusal(tree(), now.ref, x.id, now.id) === null, onPick: (x) => move(now, { parent: x.id }) })
          case 'rename':
            return from.startRename(now)
          case 'pin':
            write((e) => pinDocTreeEntry(e, now.id))
            return say(t('ui.doctree.pinned'))
          case 'remove':
            return remove(now)
          case 'delete':
            return d.deletePage(now.ref)
        }
      },
    })
  }

  /** 把已有的页面或标签放到这一行下面 */
  const pickExisting = (n: DocTreeNode): void => {
    const rows: Row[] = [...new Set([...kb.pages(), ...kb.tags()])]
      .filter((b) => docTreeRefusal(tree(), b.id, n.id) === null)
      .map((b) => ({ id: b.id, label: label(b), search: primaryAliasOf(b) ?? '', icon: faceOfByFind(b, find) ?? 'lucide:file-text' }))
    d.layers().openMenu({
      rows,
      anchor: null,
      title: t('ui.doctree.existingTitle', { name: nameOf(n) }),
      width: MENU_WIDTHS.standard,
      searchable: true,
      focusSearch: true,
      emptyText: t('ui.doctree.noMatch'),
      onPick: (row) => place(row.id, { parent: n.id }),
    })
  }

  const exportAll = async (): Promise<void> => {
    try {
      const bytes = await docTreeZip(tree().roots, nameOf, {
        find, loadPages: d.loadPages, assetView: d.assetView,
        logicalLibraryId: await d.logicalLibraryId(),
        readAsset: async (url) => {
          const response = await fetch(url)
          if (!response.ok) throw new Error('asset read failed')
          return new Uint8Array(await response.arrayBuffer())
        },
      })
      const link = document.createElement('a')
      link.download = `${t('ui.doctree.title')}.zip`
      link.href = createBlobUrl(new Blob([bytes], { type: 'application/zip' }))
      try {
        link.click()
      } finally {
        revokeBlobUrl(link.href)
      }
    } catch (error) {
      console.warn('[doctree] export failed', error)
      d.layers().toast(t('err.exportFailed'), 'warn')
    }
  }

  const moreMenu = (from: DocTreeFace, anchor: DOMRect, trigger: HTMLElement): void => {
    const kept: DocTreeNode[] = []
    const walk = (nodes: readonly DocTreeNode[]): void => nodes.forEach((n) => (n.origin === 'kept' && kept.push(n), walk(n.kids)))
    walk(tree().roots)
    d.layers().openMenu({
      rows: [
        { id: 'new', label: t('ui.doctree.newNotebook'), icon: 'lucide:book-plus' },
        { id: 'export', label: t('ui.doctree.export'), icon: 'lucide:download', disabled: tree().roots.length === 0 },
        { id: 'fold', label: t('ui.doctree.foldAll'), icon: 'lucide:chevrons-down-up' },
        ...(kept.length > 0 ? [{ id: 'kept', label: t('ui.doctree.keptList', { n: kept.length }), icon: 'lucide:triangle-alert' }] : []),
      ],
      anchor,
      trigger,
      width: MENU_WIDTHS.compact,
      searchable: false,
      onPick: (row) => {
        if (row.id === 'new') from.startDraft(null)
        else if (row.id === 'export') void exportAll()
        else if (row.id === 'fold') {
          d.prefs().docTreeOpen = Object.fromEntries(tree().roots.map((n) => [n.id, false]))
          d.scheduleDeviceSave()
          repaint()
        } else if (row.id === 'kept') pickPlace({ title: t('ui.doctree.keptList', { n: kept.length }), ok: (n) => n.origin === 'kept', onPick: (n) => (open(n, 'center'), reveal(n.id)) })
      },
    })
  }

  /* ------------------------------------------------------------ 拖放 */

  const spotOf = (to: DocTreeNode, at: DropPlace): DocTreeSpot =>
    at === 'into' ? { parent: to.id } : { parent: to.parent?.id ?? '', near: { id: to.id, place: at } }

  const importFiles = async (parent: DocTreeNode, files: readonly File[]): Promise<void> => {
    for (const file of files) {
      if (tree().byId.get(parent.id) === undefined) return
      const meta = await d.putFile(file)
      if (!meta) continue
      const body = mkBlock(file.name, { props: { _type: ASSET_TYPE } })
      writeBlockSource(body, { kind: 'owned', hash: meta.hash })
      await create(parent, meta.title || file.name, [body])
    }
  }

  const archive = (parent: DocTreeNode, raw: string): void => {
    const parsed = parseWebFetchUrl(raw)
    const read = d.archiveLink
    if (!read || !parsed.ok) return d.layers().toast(t('ui.doctree.invalidLink'), 'warn')
    const url = parsed.url.href
    d.layers().confirm({
      title: t('ui.doctree.archive'),
      body: t('ui.doctree.archiveHint', { url }),
      confirmLabel: t('ui.doctree.archive'),
      onConfirm: () => {
        void read(url).then(async (result) => {
          if (!result.ok || result.truncated || !result.text.trim()) throw new Error('incomplete web archive')
          const source = mkBlock([{ id: uuidv7Hex(), t: 'link', v: url, url }])
          const body = result.text.split(/\r?\n/).filter((s) => s.trim()).map((line) => mkBlock(line))
          const name = result.title?.replace(/[\s/]+/g, ' ').trim() || parsed.url.hostname
          await create(parent, name, [source, ...body])
        }).catch(() => d.layers().toast(t('ui.doctree.archiveFailed'), 'warn'))
      },
    })
  }

  const canDrop = (from: DropSource, to: DocTreeNode, at: DropPlace): boolean => {
    if (from.kind === 'files' || from.kind === 'link') return at === 'into' && !!to.block
    const spot = spotOf(to, at)
    if (from.kind === 'blocks') {
      const { pages, blocks } = splitIds(from.ids)
      if (!to.block) return false
      // 普通块不能成为树上的一行，只能收进某一页里；第一层只有笔记本
      if (blocks.length > 0) return at === 'into'
      return pages.length > 0 && spot.parent !== ''
    }
    const n = tree().byId.get(from.id)
    if (!n || n === to) return false
    // 笔记本只在第一层换先后；别的行进不了第一层
    if ((n.depth === 0) !== (spot.parent === '')) return false
    const no = docTreeRefusal(tree(), n.ref, spot.parent, n.id)
    return no === null || (n.origin === 'auto' && no.reason === 'duplicate')
  }

  const drop = (from: DropSource, to: DocTreeNode, at: DropPlace): void => {
    if (from.kind === 'link') return archive(to, from.url)
    if (from.kind === 'files') {
      void importFiles(to, from.files).catch(() => d.layers().toast(t('ui.asset.putFailed'), 'warn'))
      return
    }
    const spot = spotOf(to, at)
    if (from.kind === 'blocks') {
      const { pages, blocks } = splitIds(from.ids)
      if (blocks.length > 0) collectInto(blocks, to.ref)
      for (const ref of pages) place(ref, spot)
      return
    }
    const n = tree().byId.get(from.id)
    if (!n) return
    // 自动来的那一行由标签决定去留：拖到别处＝也放到那里，原处不动
    if (n.origin === 'auto') place(n.ref, spot)
    else move(n, spot)
  }

  /* ------------------------------------------------------------ 定位 */

  const reveal = (id: string): void => {
    const n = tree().byId.get(id)
    if (!n) return
    for (const p of docTreePath(n)) setOpen(p, true)
    d.showPanel()
    d.syncFaces()
    face?.reveal(n.id)
  }

  const locate = (): boolean => {
    const n = current()
    if (n) reveal(n.id)
    else d.layers().toast(t('ui.doctree.notHere'), 'info')
    return true
  }

  /* ------------------------------------------------------------ 正文下方的子页卡片 */

  const cards = new Map<string, ChildCards>()
  /** 正在被卡片念着的那几页下面的块：它们改了要跟着重画 */
  const previewed = new Set<string>()
  const asked = new Set<string>()
  let wanted: string[] = []

  const preview = (n: DocTreeNode): readonly PreviewLine[] | null => {
    if (!n.block) return []
    if (kb.needsDoc(n.ref)) {
      if (!asked.has(n.ref)) wanted.push(n.ref)
      return null
    }
    const lines: PreviewLine[] = []
    walkForest(kb.get(n.ref)?.children ?? [], (b, ctx) => {
      if (lines.length >= PREVIEW_LINES) return false
      previewed.add(b.id)
      const source = referenceTargetId(b)
      const shown = source ? kb.get(source) : b
      if (shown && !isBlankPlaceholder(shown)) lines.push({ text: blockLabel(shown, find), depth: Math.min(ctx.path.length - 1, 3) })
    })
    return lines
  }

  const cardsFor = (host: string): ChildCards => {
    let inst = cards.get(host)
    if (!inst) {
      inst = new ChildCards({
        label: nameOf,
        icon: iconOf,
        preview,
        open,
        add: (n) => {
          for (const p of [...docTreePath(n), n]) setOpen(p, true)
          d.showPanel()
          d.syncFaces()
          face?.startDraft(n)
        },
        editRule: (n, trigger) => editRule(n, trigger.getBoundingClientRect(), trigger),
        tagName: (id) => label(kb.get(id)),
        retag,
        pin: (n) => {
          write((e) => pinDocTreeEntry(e, n.id))
          say(t('ui.doctree.pinned'))
        },
      })
      cards.set(host, inst)
    }
    return inst
  }

  function syncSections(): void {
    const seen = new Set<string>()
    previewed.clear()
    wanted = []
    const at = current()
    for (const { host, slot } of d.sections()) {
      const n = at?.ref === host ? at : (tree().byRef.get(host)?.[0] ?? null)
      if (!n) {
        slot.querySelector(':scope > .doctree-children')?.remove()
        continue
      }
      seen.add(host)
      const inst = cardsFor(host)
      inst.sync(n)
      // 紧接正文、在引用面板之上：先看下面有什么，再看谁提到了这里
      const panel = slot.querySelector(':scope > .mount')
      if (inst.root.parentElement !== slot) slot.insertBefore(inst.root, panel)
    }
    for (const host of [...cards.keys()]) if (!seen.has(host)) cards.delete(host)
    if (wanted.length === 0) return
    const ids = wanted
    for (const id of ids) asked.add(id)
    d.ensureDoc(ids, () => {
      for (const id of ids) asked.delete(id)
      // 读不到的不再问：一直问会变成每次重画都去读一次库
      for (const id of ids) if (kb.needsDoc(id)) asked.add(id)
      syncSections()
    })
  }

  return {
    createFace: (): DocTreeFace => {
      const made: DocTreeFace = new DocTreeFace({
        tree,
        currentId: () => current()?.id ?? null,
        label,
        icon: iconOf,
        isOpen,
        setOpen,
        open,
        create: (parent, name) => void create(parent, name),
        rename: (n, name) => d.renamePage(n.ref, name),
        menu: (n, anchor, trigger) => showMenu(made, n, anchor, trigger),
        moreMenu: (anchor, trigger) => moreMenu(made, anchor, trigger),
        locate: () => void locate(),
        ...(d.goJournal ? { goJournal: d.goJournal } : {}),
        canDrop,
        drop,
      })
      face = made
      return made
    },
    syncSections,
    collect,
    locate,
    tree,
  }
}
