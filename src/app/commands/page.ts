/**
 * 页命令：页是一块，所以「新建 / 打开 / 改名 / 删」全是块的增删改。
 */
import {
  aliasesOf,
  DISPLAY_PROP,
  DOC_MODE_PROP,
  applyStyle,
  displayNameOf,
  flatten,
  hasList,
  hasTag,
  isEmbedBlock,
  isJournal,
  isPropDefBlock,
  isQueryBlock,
  journalDate,
  journalId,
  listsOf,
  mkBlock,
  mkPageBlock,
  plainText,
  primaryAliasOf,
  pureListOf,
  prop,
  storedKindsFor,
  tagIdsOf,
  todayISO,
  untitledAliasOf,
  uuidv7Hex,
  VIEW_KIND_ICON,
  writeRename,
  type Block,
  type ShellCol,
} from '../../core/index.ts'
import { ensureTagInTx } from '../../core/kb/ensure-tag.ts'
import { aliasClaimBlockReason, deferAliasGate, deferUnloadedAlias } from '../../core/kb/alias-gate.ts'
import { AliasClaimError } from '../../core/kb/unsupported.ts'
import { t } from '../../core/infra/msg.ts'
import type { App, RefPickerTarget } from '../../core/infra/ports.ts'
import type { Row } from '../../ui/overlay/layers.ts'
import { rootsFor, rootsForMany, takenWhere } from './roots.ts'
import { whenDocLoaded } from '../doc-load.ts'
import { loadFeedWindow } from '../feed-window.ts'
import type { PageDeps } from './types.ts'

/** 页命令（页名＝块正文，所以「改名」就是改块） */
export function pageCommands(d: PageDeps): Pick<
  App,
  | 'listPages'
  | 'listRefTargets'
  | 'activePageId'
  | 'newPage'
  | 'createTag'
  | 'openPage'
  | 'renamePage'
  | 'focusTitle'
  | 'showRefPicker'
  | 'showDatePicker'
  | 'showEmbedPicker'
  | 'showViewPicker'
  | 'insertTag'
  | 'extractToPage'
> {
  // 子块数：只数 p 的后代（不含 p 自己），与「页里有多少行」的口径一致
  const count = (p: Block): number => {
    let n = 0
    const walk = (b: Block): void => {
      n++
      b.children.forEach(walk)
    }
    p.children.forEach(walk)
    return n
  }
  /**
   * 「页」＝任何带 `page` 露面的块（**不要求顶层**）：露面位是机制位，不是容器位置。
   * journal 也是一块，但它不是页（「一天一个」）⇒ 混进来会让页数/上一页下一页说不清。
   * 清单是**命名的库读**（`kb.pages`），调用方不扫森林。
   */
  const pages = (): readonly Block[] => d.kb.pages()

  /**
   * 打开一页（左槽页清单／命令面共用）。工作集装载下目标可能未装载 ⇒
   * 先装再打开——把未加载当不存在丢掉这次导航，比打开失败更糟。
   * 「今天」是入口不是普通块：从左槽点它 ＝ 回今日日记流（今日在顶、更早的天往下）。
   */
  const openPageNow = (id: string, done?: (committed: boolean) => void): void => {
    /**
     * **「没装」和「只装了裸块」都要先补子树**：身份块（页/标签）在启动时按 id
     * 预取进来，`children` 还空着；直接 `rootsFor` 得到的就是只有根行的一屏。
     */
    if (d.kb.needsDoc(id)) {
      d.loadDocThen([id], whenDocLoaded(d.kb, id, () => {
        openPageNow(id, done)
      }))
      return
    }
    const p = d.kb.get(id)
    if (!p) {
      done?.(false)
      return
    }
    d.flush()
    const isTodayEntry = isJournal(p) && journalDate(p) === todayISO()
    const loadAndShow = (blocks: readonly Block[], visible?: readonly Block[], shells: readonly ShellCol[] = []): void => {
      const roots = isTodayEntry ? rootsForMany(blocks) : rootsFor(p)
      d.warmThen(
        isTodayEntry && visible ? visible : roots,
        () => {
          if (!d.kb.get(id)) return
          if (
            !d.setActiveId(isTodayEntry ? journalId(todayISO()) : id, {
              feed: isTodayEntry,
              restore: 'saved',
              // 左槽打开页：恢复位置，但焦点留在左槽（用户是点导航来的）
              focusRestore: false,
            })
          ) {
            return
          }
          d.loadPage(roots, shells)
          d.refreshList()
          d.refreshTitle()
          d.saveNow()
        },
        done,
      )
    }
    if (isTodayEntry) {
      loadFeedWindow(
        {
          entries: () => d.kb.journalFeedEntries(),
          load: (ids, then) => d.loadDocThen(ids, then),
          get: (bid) => d.kb.get(bid),
          geometry: d.feedGeometry,
        },
        { anchor: todayISO() },
        (r) => loadAndShow(r.blocks.length > 0 ? r.blocks : [p], r.blocks.length > 0 ? r.visible : [p], r.shells),
      )
    } else loadAndShow([])
  }

  /** 打标签的实现（命令面那一份；公开形状与判据见下面 `insertTag` 的文档） */
  const insertTagIn = (tag: string, presetHostIds?: readonly string[]): void => {
    // 宿主在入口取一次：两道异步闸回来时光标可能已挪走，重放必须仍打在原来那些块上
    const hostIds = [...new Set(presetHostIds ?? (d.caretBlockId() ? [d.caretBlockId()!] : []))]
    const hosts = hostIds.map((id) => d.kb.get(id)).filter((b): b is Block => b !== undefined)
    if (hosts.length === 0) return
    // 归属还没问过库 ⇒ 问一次再重放（闸的语义见 `core/kb/alias-gate.ts`）
    if (deferAliasGate(d.kb, tag, () => insertTagIn(tag, hostIds))) return
    // 名字归一个未装载的块 ⇒ 先装它再重放（补标签露面要见着那块本身；只装块一行）
    if (deferUnloadedAlias(d.kb, tag, () => insertTagIn(tag, hostIds), { light: true })) return
    const blocked = aliasClaimBlockReason(d.kb, tag)
    if (blocked) {
      d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
      return
    }
    // 这名字此刻有没有主：决定 toast 是「新建」还是「复用」（判据与 ensureTag 同一份）
    const wasTag = d.kb.findTag(tag) !== undefined
    const wasAddress = wasTag || d.kb.aliasState(tag).kind === 'owned'
    // 找到或创建 ＋ 写归属，**同一笔事务**（与编辑器打行内标签同形）：
    // 拆开就会留下「只有标签、没有归属」或「归属指向不存在 id」的半批
    let r: { block: Block; tagged: number } | null
    try {
      r = d.run((tx) => {
        const block = ensureTagInTx(d.kb, tag, tx)
        if (!block) return null
        let tagged = 0
        for (const host of hosts) {
          if (hasTag(host, block.id)) continue
          tx.setTags(host.id, [...tagIdsOf(host), block.id])
          tagged++
        }
        return { block, tagged }
      }).result
    } catch (e) {
      // 名字被一个未装载的块占着 ⇒ 不新建；说一句实话，归属一个字节不动
      if (e instanceof AliasClaimError) {
        d.toast(t('ui.toast.aliasUnloaded'), 'warn')
        return
      }
      throw e
    }
    if (!r) {
      d.toast(t('ui.toast.tagEmpty'), 'warn')
      return
    }
    if (r.tagged === 0) {
      d.toast(t('ui.toast.tagAlready', { tag: displayNameOf(r.block) }), 'info')
      return
    }
    if (!wasAddress) {
      d.refreshList()
      d.toast(t('ui.toast.tagCreated', { tag: displayNameOf(r.block) }))
    } else if (!wasTag) {
      // 同名块已存在 ⇒ 复用它并加 tag 露面。**必须让用户看见**，否则这是一次静默的模型改动
      d.refreshList()
      d.toast(t('ui.toast.tagReused', { tag: displayNameOf(r.block) }), 'info')
    } else if (r.tagged > 1) {
      d.toast(t('ui.toast.tagAddedMany', { n: r.tagged, tag: displayNameOf(r.block) }))
    } else {
      d.toast(t('ui.toast.tagAdded', { tag: displayNameOf(r.block) }))
    }
  }

  /**
   * 引用目标的唯一清单：页与标签都是可引用的身份块，选择器与 handler 读同一份。
   * `listPages` 仍只数页——「页数」不因标签兼位而变。
   */
  const refTargets = (): RefPickerTarget[] => [
    ...pages().map((p) => ({
      id: p.id,
      title: d.pageTitle(p),
      names: aliasesOf(p),
      icon: d.pageIcon(p),
      blocks: count(p),
      kind: 'page' as const,
    })),
    ...d.kb.tags().map((tag) => ({
      id: tag.id,
      title: d.pageTitle(tag),
      names: aliasesOf(tag),
      icon: d.pageIcon(tag),
      blocks: count(tag),
      kind: 'tag' as const,
    })),
  ]

  /** 命令面对象：闸的重放要按名字重入同一个入口 */
  const cmds: Pick<
    App,
    | 'listPages'
    | 'listRefTargets'
    | 'activePageId'
    | 'newPage'
    | 'createTag'
    | 'openPage'
    | 'renamePage'
    | 'focusTitle'
    | 'showRefPicker'
    | 'showDatePicker'
    | 'showEmbedPicker'
    | 'showViewPicker'
    | 'insertTag'
    | 'extractToPage'
  > = {
    // ⚠️ **只列 `page` 露面**：journal 也是一块，但它不是「页」的不变量是「一天一个」），
    //    混进来会让「页数」「下一页」这类语义变成说不清的数。
    listPages: () => pages().map((p) => ({ id: p.id, title: d.pageTitle(p), icon: d.pageIcon(p), blocks: count(p) })),
    listRefTargets: refTargets,
    activePageId: () => d.activeId(),

    newPage: (mode) => {
      /**
       * 页块**自带空首子块**（`mkPageBlock`），整棵子树同一笔插进库：
       * 「新建页」是一次结构写，必须产 op——直接 `blocks().push` 的页换库后没有行可落，
       * 重开就丢了；拆成「先建页、打开再补子块」则会存在只有页没处写字的半截状态。
       *
       * **这里是「未命名页」那一条**（没有名字可给的调用方）；用户面按名字落页走
       * `openOrCreatePage`，名字与页同一笔、同名地址复用（地址全局唯一）。
       *
       * **落点是森林顶层**：页是长寿命对象，不是「某天发生的一件事」——它的诞生时刻
       * 已经由 `created` 记着，不需要再挂到那一天下面。记录也住顶层（`core/obj.ts`）。
       *
       * `mode=document` ⇒ 页写 `_docMode`，首个空子块是 `p`；一条事务，切模式不重写 `_style`。
       */
      const p = mkPageBlock()
      if (mode === 'document') {
        p.props = { ...(p.props ?? {}), [DOC_MODE_PROP]: true }
        const first = p.children[0]
        if (first) applyStyle(first, 'p')
      }
      d.insertBlock(p, null, d.kb.roots().length)
      if (!d.setActiveId(p.id, { restore: 'none' })) return
      d.loadPage(rootsFor(p))
      d.refreshList()
      d.refreshTitle()
      d.saveNow()
      d.focusFirstBlock()
    },
    /**
     * 只建标签块：目录卡按名字新建走这里。与 `insertTag` 同一份 `ensureTagInTx`
     * （同名地址复用、alias gate），但不写任何块的归属、也不留行内出现。
     */
    createTag: (name) => {
      const trimmed = name.trim()
      if (trimmed === '') return
      if (deferAliasGate(d.kb, trimmed, () => cmds.createTag(trimmed))) return
      // 名字归一个未装载的块 ⇒ 先装它再重放（给它补标签露面要见着那块本身；只装块一行）
      if (deferUnloadedAlias(d.kb, trimmed, () => cmds.createTag(trimmed), { light: true })) return
      const blocked = aliasClaimBlockReason(d.kb, trimmed)
      if (blocked) {
        d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
        return
      }
      const wasTag = d.kb.findTag(trimmed) !== undefined
      const wasAddress = wasTag || d.kb.aliasState(trimmed).kind === 'owned'
      try {
        const id = d.run((tx) => ensureTagInTx(d.kb, trimmed, tx)?.id ?? '').result
        if (id === '') {
          d.toast(t('ui.toast.tagEmpty'), 'warn')
          return
        }
        if (!wasAddress) d.toast(t('ui.toast.tagCreated', { tag: trimmed }))
        else if (!wasTag) d.toast(t('ui.toast.tagReused', { tag: trimmed }), 'info')
      } catch (e) {
        if (e instanceof AliasClaimError) {
          d.toast(t('ui.toast.aliasUnloaded'), 'warn')
          return
        }
        throw e
      }
      d.refreshList()
      d.saveNow()
    },

    openPage: (id, done) => openPageNow(id, done),

    renamePage: (id, title) => {
      const p = d.kb.get(id)
      if (!p) return
      // ：journal 的「标题」是日期的只读投影（来自 `_date`），改不了
      if (isJournal(p)) {
        d.toast(t('ui.toast.journalReadonly'), 'warn')
        return
      }
      // 撞名就**停在原地**：地址是引用能落到哪儿的唯一依据，两个块同地址等于
      // 其中一个从此引用不到。判据是**三态归属**（不是「已装载的名字表」）：
      // 名字可能属于一个还没装载的块，把「未加载」当「没有」就是把它抢走。
      // 归属还没核定 ⇒ 先问一次库再重放这次改名。
      if (deferAliasGate(d.kb, title, () => cmds.renamePage(id, title))) return
      const blocked = aliasClaimBlockReason(d.kb, title)
      if (blocked) {
        d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
        if (p.id === d.activeId()) d.refreshTitle()
        return
      }
      const state = d.kb.aliasState(title)
      if (state.kind === 'owned' && state.id !== p.id) {
        const holder = state.loaded ? d.kb.get(state.id) : undefined
        if (holder) d.nameTaken(p.id, title, holder)
        else d.toast(t('ui.toast.aliasUnloaded'), 'warn')
        if (p.id === d.activeId()) d.refreshTitle()
        d.refreshList()
        return
      }
      d.write(id, () => writeRename(p, primaryAliasOf(p), title))
      if (p.id === d.activeId()) d.refreshTitle()
      d.refreshList()
      d.scheduleSave()
    },

    /** ：没有页标题输入框 ⇒ 焦点交给页块正文的首块 */
    focusTitle: () => d.focusFirstBlock(),

    /**
     * **打标签＝给这一块加一格分类**（`props._tags`）。
     *
     * 两步一次做完（「找到或创建标签块」＋「写进块的归属」），中间不留半截状态：
     * 只建块没写归属 ⇒ 库里多一个没人用的标签；只写归属没建块 ⇒ 归属指向不存在的 id。
     * 建标签块与写归属**同一笔事务**（与编辑器打行内标签同形）：名字解析走读门面
     * （`ensureTagInTx` 的窄口），创建经 `tx.insert` —— 产 op，换库不丢。
     *
     * ⚠️ 标签标的是**整个块**，不是光标处那一格 —— 所以落点是「当前块」，
     *    与光标在块内的哪个位置无关。要在句子里指某个东西，用引用（`[[ ]]`）。
     * ⚠️ 空名字直接拒绝（不建无名标签）：没有名字的标签没有身份，建了就是孤儿。
     * ⚠️ 建了新标签要 `refreshList`：森林变了，左槽的标签清单要跟着更新。
     */
    insertTag: insertTagIn,

    /**
     * **提取为页**：把一块（连子树）搬到森林顶层，补 `page` 露面，并在原位置留一枚引用。
     *
     * 与 `标记为页` 的区别在**位置**：那条只动露面、原地不动；这条是显式点名
     * 「把它提成独立页」，所以连带搬家。原块 id 不变 ⇒ 所有引用不受影响；
     * 原位置留一枚 ref run（不是名字文本），改名后能跟着变。
     *
     * 三个前提在**命令层先判**，避免「移了半步才发现不行」：
     *   · 森林顶层不再提取（没有可移动的落点；标记为页就够）；
     *   · journal / tag / schema / query 不提取（它们是身份块，不是内容）；
     *   · 名字撞了就停：地址空间全局唯一，先移后标会留下「根上、没身份」的块。
     */
    extractToPage: (id) => {
      const b = d.kb.get(id)
      if (!b) return false
      const parent = d.kb.parentOf(id)
      if (!parent) {
        d.toast(t('ui.toast.extractRoot'), 'info')
        return false
      }
      // 纯标签是分类，不是内容；兼位成页的块仍可提取（它就是页）
      if (isJournal(b) || pureListOf(b) === 'tag' || isPropDefBlock(b) || isQueryBlock(b)) {
        d.toast(t('ui.toast.extractNotAllowed'), 'warn')
        return false
      }
      const current = primaryAliasOf(b).trim()
      const text = plainText(b.content).trim()
      const name = current || text || untitledAliasOf(b)
      // 提取会**认领这个名字**（写进 `_aliases`）⇒ 判据是三态归属，不是「已装载的名字表」
      if (deferAliasGate(d.kb, name, () => cmds.extractToPage(id))) return false
      const blocked = aliasClaimBlockReason(d.kb, name)
      if (blocked) {
        d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
        return false
      }
      const state = d.kb.aliasState(name)
      if (state.kind === 'owned' && state.id !== b.id) {
        const holder = state.loaded ? d.kb.get(state.id) : undefined
        if (holder) d.toast(t('ui.toast.nameTaken', { name, where: takenWhere(holder) }), 'warn')
        else d.toast(t('ui.toast.aliasUnloaded'), 'warn')
        return false
      }
      const at = parent.children.findIndex((x) => x.id === b.id)
      if (at < 0) return false
      const run = { id: uuidv7Hex(), t: 'ref' as const, to: b.id, label: name }
      const ref = mkBlock([run])
      d.run((tx) => {
        if (current === '') tx.setAliases(id, [...aliasesOf(b), name])
        if (!hasList(b, 'page')) tx.setLists(id, [...listsOf(b), 'page'])
        if (prop(b, DISPLAY_PROP) === undefined) tx.setProp(id, DISPLAY_PROP, 'alias')
        tx.move(id, null, d.kb.roots().length)
        tx.insert(ref, parent.id, at)
      })
      const roots = d.rootIds().map((rid) => d.kb.get(rid)).filter((x): x is Block => x !== undefined)
      d.loadPage(roots)
      d.refreshList()
      d.refreshTitle()
      d.saveNow()
      // 引用块在原 parent 里时，光标落到它后面；提取的是当前页自己时它不在视图里，只 toast
      if (d.rootIds().some((rid) => d.kb.pathOf(ref.id).some((p) => p.id === rid))) d.focusBlock(ref.id, 1)
      d.toast(t('ui.toast.extractedToPage', { name }), 'ok')
      return true
    },

    /**
     * **嵌入哪一块？**：候选是整片森林里的内容块（露面块自己也可以被再露面，但不含 `at` 自己）。
     *
     * 为什么不复用页/标签那份候选：那一份的判据是「有身份」（可被引用），
     * 而露面的源可以是**任意内容块**（一棵大纲树的根通常没有地址）。两份候选的判据不同，
     * 但**选择器本身**仍复用同一个（`openRefPicker`）——分叉的只有候选集合。
     */
    showEmbedPicker: (at) => {
      const rows: Row[] = flatten({ roots: [...d.kb.roots()] })
        .filter((b) => b.id !== at)
        .map((b) => ({
          id: `embed/${b.id}`,
          label: d.pageTitle(b).trim() === '' ? t('ui.embed.untitled') : d.pageTitle(b),
          ...(aliasesOf(b).length > 0 ? { search: aliasesOf(b).join(' ') } : {}),
          icon: d.pageIcon(b),
          group: isEmbedBlock(b) ? 'embed/2' : 'embed/1',
          command: 'core.embed/insert',
          args: { blockId: at, targetId: b.id, view: 'mirror' },
        }))
      // 选中后由选择器的默认分发把 `core.embed/insert` 跑完。不许在这里手写插入：
      // 那是同一次插入的第二份实现，而且它不重排 —— 露面行要等下一次全量重画才出现，
      // 看起来就是「点了嵌入没反应」。
      d.openRefPicker(rows, undefined, t('ui.embed.pick'))
    },

    /**
     * **插哪种看法？**（斜杠「插入看法」的两段式第一段）
     *
     * 候选只列 **children 源兼容的非缺省看法**（表只有 `STORED_KINDS_BY_SOURCE` 一张）：
     * 新容器块的源必然是 children；大纲不列——选大纲＝普通块，↵ 已经做了。
     * 每行带 `command`＋`args`，选中后由选择器的默认分发把 `core.view/insert` 跑完
     * （与露面选择器同一条纪律：不许在这里手写插入）。
     */
    showViewPicker: (at) => {
      const rows: Row[] = storedKindsFor({ kind: 'children', blockId: at }).map((kind) => ({
        id: `viewpick/${kind}`,
        label: t(`ui.view.kind.${kind}`),
        icon: VIEW_KIND_ICON[kind],
        command: 'core.view/insert',
        args: { blockId: at, kind },
      }))
      d.openRefPicker(rows, undefined, t('ui.view.pick'))
    },

    showRefPicker: () => {
      /**
       * 候选来源是**身份**，不是位置。
       *
       * ⚠️ 早先列的是 `kb.roots()`（森林顶层）——那等于用「住在哪」当「可不可引用」的判据。
       *    它曾经看起来没问题，只因为当时所有页都恰好住在顶层；内容改成落进当天之后，
       *    **每一个新建的页都不在顶层** ⇒ 那个选择器会静默少掉它们（不报错，只是「找不到」）。
       * ⚠️ 正确的判据是「有地址、可被引用」：页与标签都是（`page`／`tag` 露面）。
       *    两者都扫**整片森林**（`kb.pages`／`kb.tags`），所以嵌在任何位置的目标都在候选里。
       * ⚠️ journal 天不进候选：它的「名字」是日期、且天数无界，混进通用候选只会把
       *    列表撑爆。引用日期有**专用入口**——斜杠菜单「日期」（日历选择），
       *    那一条负责把「哪天」问清楚。
       */
      const rows: Row[] = refTargets().map((target) => {
        const label =
          target.kind === 'tag'
            ? `#${target.title}`
            : target.title.trim() === ''
              ? t('ui.page.untitled')
              : target.title
        return {
          id: `pick/${target.id}`,
          label,
          ...(target.names !== undefined && target.names.length > 0 ? { search: target.names.join(' ') } : {}),
          hint: target.kind === 'page' ? t('ui.refPicker.blocks', { count: target.blocks }) : '',
          icon: target.icon,
          group: target.kind === 'page' ? 'pick/1' : 'pick/2',
          command: 'core.editor/insert-page-ref',
          args: { pageId: target.id },
          // `⇧↵` 的「插入并命名」只对页开放：标签是提及，显示名不能自定义
          ...(target.kind === 'page' ? { pick: { kind: 'page' as const, id: target.id, name: label } } : {}),
        }
      })
      d.openRefPicker(rows)
    },

    /** 日期选择器只回答「哪一天」；物化那天 ＋ 插引用由命令带参那一支做 */
    showDatePicker: () => {
      d.openDatePicker()
    },
  }
  return cmds
}
