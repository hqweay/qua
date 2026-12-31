/**
 * 浮层家族：**行内原子的详情浮层与右键菜单、露面点击的唯一口径**。
 *
 * 此前散在装配入口中段，与面板依赖互相咬合；收进这里后咬合成显式 deps 清单。
 * 装配层传进来的都是活引用（活动编辑器、库、registry 一律现取，不传值），
 * `objFieldDeps` 尤其特殊：它晚于 `setupPanels` 才赋值（值写记录块要等
 * `pickRef` 就位），所以收的是 getter 不是值。
 */
import {
  canRewriteContent,
  cleanableValues,
  findInForest,
  mathBodyOf,
  isMathBlock,
  fieldRows,
  hasTag,
  hasRefFlavor,
  openActionOf,
  blockLabel,
  refRunKind,
  trashOf,
  REF_MARKER,
  liveChildren,
  locate,
  hasDescendant,
  type Block,
  type CtxKeys,
  type OpenAction,
  type ClickMods,
} from '../../core/index.ts'
import { remoteMediaOf } from '../../core/infra/remote-media.ts'
import { resolveRef } from '../../core/relations/ref.ts'
import { tagActionChoices } from '../../core/automation/tag-actions.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { Prefs } from '../../core/storage/prefs.ts'
import { isShortVideoLink } from '../../core/infra/video-link.ts'
import { t } from '../../core/infra/msg.ts'
import type { Workspace } from '../../core/infra/workspace.ts'
import { assetClickActionOf } from '../../view/asset-views.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { AtomMenuHit, RefClickHit, RefClickMods } from '../../view/editor/editor-events.ts'
import { clearOpenTagFields, setOpenTagFields } from '../../view/editor/tag-fields-open.ts'
import type { RunWithId } from '../../core/model/runs.ts'
import { openImageLightbox, type LightboxOptions } from '../../ui/overlay/lightbox.ts'
import {
  openDrawerFor as panelDrawer,
  showAtomPopover as panelPopover,
  removeInlineTagLabel,
  showTagFieldsPopover as panelTagFields,
  renderMathForm,
  type ObjFieldDeps,
  type PanelDeps,
} from '../../ui/overlay/panels.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'
import type { MenuRequest, PanelKind } from '../../core/infra/ports.ts'
import type { Registry } from '../../core/commands/index.ts'

export interface AtomPopoverDeps {
  kb: MemoryKb
  prefs: () => Prefs
  /* —— panelDeps 的形状（唯一把 ws/ed/registry 交给 UI 组件的地方）—— */
  uiCtx: () => CtxKeys
  isMac: () => boolean
  shortId: (id: string) => string
  getRegistry: () => Registry
  getActiveBlock: () => Block
  getMainEd: () => BlockEditor
  getWs: () => Workspace
  /** 打开一块的唯一路由（中心 zoom／右槽／新 tab）——只在 `App.openBlock` 一份 */
  openBlockRoute: (id: string, place?: OpenAction) => void
  /** 打开某一天的日记（日期引用在目标尚未物化时走这里） */
  openJournalRoute: (date: string, place?: OpenAction) => void
  /** 备注浮窗（`App.openNotePopover`）：右键标记的「打开备注」走它 */
  openNotePopover: (sig: { blockId: string; annoId: string; noteId?: string }) => void
  layers: Layers

  /* —— 其余函数需要的活引用 —— */
  getEd: () => BlockEditor
  /** 宿主是否支持取网页标题（桌面壳出站 HTTP）：false ⇒ 浮层不画那个按钮 */
  canFetchLinkTitle: boolean
  toast: (msg: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 触发段（仍在装配入口）的菜单入口：右键菜单经它上屏 */
  showMenu: (req: MenuRequest) => void
  /** 实例字段卡读写能力，晚于 setupPanels 才有 ⇒ getter */
  objFieldDeps: () => ObjFieldDeps | undefined
}

export function setupAtomPopovers(deps: AtomPopoverDeps) {
  /**
   * 面板依赖：这里是**唯一**把 `ws`/`ed`/`registry` 交给 UI 组件的地方。
   * ⚠️ 这样 UI 组件不需要认识这些具体对象，装配层也不必知道面板里画什么。
   */
  const panelDeps: PanelDeps = {
    ctx: () => deps.uiCtx(),
    isMac: deps.isMac,
    shortId: deps.shortId,
    decl: (name) => deps.getRegistry().decl(name),
    page: () => deps.getActiveBlock(),
    roots: () => deps.getMainEd().doc.roots,
    // ⚠️ 必须查**整片森林**：引用的目标可能是嵌套块，只查顶层会让「打开目标」凭空消失
    // ⚠️ 森林里查不到时再走 store：引用可以指向「一段文字」（anno——`((id))` 记号
    //    贴出的引用 `to` 是 annoId），anno → 宿主块的换算只有索引那一份，不另写
    findBlock: (id) => findInForest(deps.getWs().blocks, id) ?? deps.getMainEd().store.find(id),
    // 引用目标可以是任意深度的块 ⇒ 落点交给唯一路由（中心 zoom／右槽／新 tab）
    openBlock: (id, place) => deps.openBlockRoute(id, place),
    /**
     * **锚文本**：写进这一枚 run（一条事务 ⇒ 一次撤销）。
     * 走命令而不是直接调编辑器，是为了让 HTTP／CLI 面也能改它，且撤销与落盘照旧。
     */
    setAnchor: (runId, text) => void deps.getRegistry().invoke('core.editor/set-anchor', { atomId: runId, text }, 'popover'),
    /** 外链的显示文字与地址一起写（一条命令、一条事务、一次撤销） */
    setLink: (runId, text, url) => void deps.getRegistry().invoke('core.editor/set-link', { atomId: runId, text, url }, 'popover'),
    /** 数学式的 TeX 源（同一份写入纪律：命令、事务、撤销） */
    setMath: (runId, tex) => void deps.getRegistry().invoke('core.editor/set-math', { atomId: runId, tex }, 'popover'),
    /**
     * **打开外链**：与点正文里那一枚走**同一条命令**（`core.link/open`）。
     * 两处入口不会分叉成「一个能开、一个不能开」。
     */
    openLink: (id) => void deps.getRegistry().invoke('core.link/open', { atomId: id }, 'popover'),
    removeAtom: (id) => void deps.getRegistry().invoke('core.editor/remove-atom', { atomId: id }, 'popover'),
    // 把这一枚引用摊开成块：与「粘贴为镜像／表格」同一条命令（看法写在露面块自己身上）
    embedAtom: (atomId, view) => void deps.getRegistry().invoke('core.embed/from-atom', { atomId, view }, 'popover'),
    closePopover: () => deps.layers.closePopover(),
    openPopover: (render, anchor, trigger, onClose, opts) =>
      deps.layers.openPopover(render, anchor, onClose, trigger, 'below', opts),
    openDrawer: (title, render) => deps.layers.openDrawer(title, render),
  }

  /**
   * 浮层的锚点：**取矩形的函数**，不是快照。
   *
   * 为什么：浮层要跟着锚点走。桌面端拖窗口边、滚动正文都是日常动作，而一个矩形快照
   * 记不住自己指向谁 —— 滚动 300px 之后锚点早已跑开、浮层留在原地（实测相距 308px），
   * 且不报错。传函数则每次重算都对着当前那处。
   *
   * `el.isConnected === false` ⇒ 返回 `null`，浮层自己会关掉（指向不存在的东西比没有更糟）。
   */
  const anchorOf = (el: HTMLElement) => () => {
    /**
     * 锚点元素可能已经被**重画**摘掉（改锚文本／改链接都会 `renderBlock`，原子是重建的）。
     * 此时按 atom id 找**当前那一枚**：同一个浮层还在改，不该因为一次写回就自己关掉。
     * 找不到才返回 `null`（目标真的没了 —— 那时关掉浮层是对的）。
     *
     * 标签字段卡的锚点是 chip 上的字段三角，它**没有** atom id，但带着宿主＋标签两格
     * （`data-tag-fields-for`／`-tag`）——写值会重画宿主行、三角是新的节点，按这两格
     * 找回同一枚，与「按 atom id 找回」同一条判据。
     */
    const live =
      el.isConnected || !el.dataset.atomId
        ? el
        : document.querySelector<HTMLElement>(`[data-atom-id="${el.dataset.atomId}"]`)
    const found =
      live?.isConnected === true
        ? live
        : el.dataset.tagFieldsFor && el.dataset.tagFieldsTag
          ? document.querySelector<HTMLElement>(
              `[data-tag-fields-for="${el.dataset.tagFieldsFor}"][data-tag-fields-tag="${el.dataset.tagFieldsTag}"]`,
            )
          : null
    return found?.isConnected ? found.getBoundingClientRect() : null
  }

  const showAtomPopover = (
    a: RunWithId,
    anchor: (() => DOMRect | null) | null,
    opts?: { focus?: 'anchor' | 'link' | 'math'; trigger?: { el?: HTMLElement; key?: string } },
  ): void => panelPopover(panelDeps, a, anchor, deps.objFieldDeps(), opts)

  /**
   * 一枚 run 的**当前模型对象**（点击时 DOM 上只有 id，载荷要现查）。
   *
   * 为什么不从 DOM 反推：DOM 上只有显示用的快照（hash、label），
   * 而「删这一枚」需要 run id 与它所在块的模型对象；查不到就说明它已经被删了。
   */
  const findRunOrNull = (runId: string): RunWithId | null => deps.getEd().findRun(runId)?.run ?? null

  /**
   * **打开数学式源编辑器**：命令面（插入后立即写源）与原子点击共用。
   *
   * `id` 两种主语：行内数学式的 **run id**，或数学块的 **block id**（块的行只有一枚
   * 数学 run；它是那一行唯一的内容）。找不到就返回 false，不弹空浮层。
   */
  const openMathEditor = (id: string): boolean => {
    const block = findInForest(deps.getWs().blocks, id) ?? deps.getEd().store.find(id)
    if (block && isMathBlock(block)) return openMathBodyEditor(block)
    const hit = deps.getEd().findRun(id)
    if (hit?.run.t === 'math' && isMathBlock(hit.block) && hit.run.display === true) {
      return openMathBodyEditor(hit.block)
    }
    if (!hit || hit.run.t !== 'math') return false
    const el = document.querySelector<HTMLElement>(`[data-atom-id="${hit.run.id}"]`)
    showAtomPopover(hit.run, el ? anchorOf(el) : null, {
      focus: 'math',
      ...(el ? { trigger: { el, key: hit.run.id } } : { trigger: { key: hit.run.id } }),
    })
    return true
  }

  /**
   * **数学块的身体源**（`_math`）：行是标题，公式身体是另一格。
   *
   * 与行内 `showAtomPopover` 的 math 分支同一张表单，差别只在落点：
   * 这里写 `_math`（`core.block/set-math-body`），不写 content 里的 run。
   */
  const openMathBodyEditor = (block: Block): boolean => {
    const body = document.querySelector<HTMLElement>(`[data-math-body-for="${block.id}"]`)
    panelDeps.openPopover(
      (host) =>
        renderMathForm(host, {
          title: t('ui.math.editTitle'),
          tex: mathBodyOf(block),
          display: true,
          sourceKey: block.id,
          submitText: t('ui.math.apply'),
          note: t('ui.math.note'),
          allowEmpty: true,
          autoFocus: true,
          onSubmit: (tex) => {
            deps.layers.closePopover()
            void deps.getRegistry().invoke('core.block/set-math-body', { blockId: block.id, tex }, 'popover', deps.uiCtx())
          },
          onCancel: () => deps.layers.closePopover(),
        }),
      body ? anchorOf(body) : null,
    )
    return true
  }

  /**
   * **资产详情浮层**（`⌥` 点击 / 缺失与不可用时的默认动作）。
   *
   * 与图片 lightbox 分开：lightbox 只回答「这张图长什么样」，
   * 这里回答「这份字节是什么、在不在、能不能删掉这一枚」。
   * 两者都会出现在同一枚原子上，但**不该合成一个**：缺失的图没有大图可看。
   */
  const showAssetDetails = (runId: string, _hash: string, el: HTMLElement): void => {
    const run = findRunOrNull(runId)
    if (run?.t === 'asset') {
      showAtomPopover(run, anchorOf(el), { trigger: { el, key: run.id } })
      return
    }
    // 模型里已经没有了（刚被删）：不弹一个操作不了的空浮层
    deps.toast(t('ui.asset.runGone'), 'warn')
  }

  /**
   * 打开 lightbox。副标题由判据给（尺寸 · 字节 · hash 短码，三样都能帮人确认
   * 「这是我以为的那张图」）；标题用 run 上的文件名快照。
   */
  const openLightbox = (action: { url: string; subtitle: string; next?: LightboxOptions['next'] }, el: HTMLElement): void => {
    const run = findRunOrNull(el.dataset.atomId ?? '')
    const label = (run?.t === 'asset' ? run.label : undefined) ?? t('ui.asset.unnamed')
    openImageLightbox({ url: action.url, label, subtitle: action.subtitle, ...(action.next ? { next: action.next } : {}) })
  }

  /**
   * **点一枚非引用的行内原子**（图片 / 外链）：默认动作 or `⌥` 详情。
   *
   * 正文、挂载区、查询结果、表格标题格**共用这一份**：分开写就会出现
   * 「正文里点图能开、表里点图没反应」这种只在某处复现的差别。
   * 判据是 `assetClickActionOf`（与块下属性行同一份）；行内外态链接的默认动作
   * 仍是看详情——这一枚是谁、怎么删，浮层里都有，打开归浮层里的按钮。
   */
  const handleAtomClick = (
    atom: { runId: string; kind: string; hash?: string },
    el: HTMLElement,
    mods: ClickMods,
    via: string,
  ): void => {
    if (atom.kind === 'link') {
      // 外链：**左键＝打开**，⌥ ＝ 看详情（与图片同款分工：默认动作 / 详情）
      if (!mods.altKey) {
        void deps.getRegistry().invoke('core.link/open', { atomId: atom.runId }, via)
        return
      }
      showAtomPopover(findRunOrNull(atom.runId) ?? ({ id: atom.runId, t: 'ref' } as RunWithId), anchorOf(el), {
        trigger: { el, key: atom.runId },
      })
      return
    }
    if (atom.kind === 'math') {
      /**
       * 数学式没有「目标」：左键就是**编辑这一枚源**（与图片的左键看大图同一条
       * 「默认动作」分工）。⌥ 仍走详情——浮层里的诊断/删除入口在那边。
       */
      const run = findRunOrNull(atom.runId)
      if (run?.t === 'math') {
        showAtomPopover(run, anchorOf(el), {
          ...(mods.altKey ? {} : { focus: 'math' as const }),
          trigger: { el, key: run.id },
        })
      } else {
        deps.toast(t('ui.math.runGone'), 'warn')
      }
      return
    }
    if (atom.kind === 'card') {
      void deps.getRegistry().invoke('core.card/cycle', { atomId: atom.runId }, via)
      return
    }
    if (atom.kind !== 'asset' || !atom.hash) {
      // 将来别的行内原子：先给详情（它们的「打开」还没做，别假装做了）
      if (atom.runId)
        showAtomPopover(findRunOrNull(atom.runId) ?? ({ id: atom.runId, t: 'ref' } as RunWithId), anchorOf(el), {
          trigger: { el, key: atom.runId },
        })
      return
    }
    const action = assetClickActionOf(atom.hash)
    if (!mods.altKey && action.t === 'lightbox') {
      openLightbox(action, el)
      return
    }
    showAssetDetails(atom.runId, atom.hash, el)
  }

  /**
   * **「指向某块的露面」被点**的唯一口径（正文 / 反链 footer / 查询结果 / 标签成员 /
   * 侧槽窗口 / 属性区，全部共用）。
   *
   * · 左键 ⇒ 打开目标块（`focus-block`，嵌套块也能进）；
   * · **Shift+左键** ⇒ 同一个「打开」，换到右槽（一张窗口）；中心不换、历史不记；
   * · **⌘/Ctrl+⌥+左键** ⇒ 在父块中打开并定位（换一层看，不是又一个落点）；
   * · `⌥` 点击 ⇒ 目标块的属性抽屉（与块标／chip 同一口径）；
   * · 目标不在了（dangling）⇒ 退回详情浮层（诊断、锚文本、删这一枚都还在那里），**不静默失败**。
   *
   * ⚠️ 修饰键只认**被指的块**，不认载体形状：chip 没有 run、引用原子有 run，
   *    但用户点的是同一种「指向 X 的露面」——⌥ 在两者上必须同答（属性抽屉）。
   *    详情浮层的主语是「这一次露面」，入口在右键菜单的「查看详情」
   *    （`handleAtomMenu`），不占修饰键：修饰键这一轴只回答被指块去哪／看哪一层。
   * ⚠️ 解析状态是快照，目标可能已删掉。点击时重查块索引。
   * ⚠️ `el` 只是浮层的**锚点**，可省：没有 run 的露面（chip／属性区）永远不弹浮层。
   */
  const handleRefClick = (ref: RefClickHit, mods: RefClickMods, el?: HTMLElement): void => {
    const target = ref.to && deps.getMainEd().store.index.blocks.has(ref.to) ? ref.to : undefined
    const action = openActionOf(mods)
    if (target) {
      deps.openBlockRoute(target, action)
      return
    }
    const date = ref.date ?? (ref.run?.t === 'ref' ? ref.run.date : undefined)
    if (date) {
      deps.openJournalRoute(date, action)
      return
    }
    if (ref.run && el) showAtomPopover(ref.run, anchorOf(el), { trigger: { el, key: ref.run.id } })
    /**
     * 剩下的两种情形都不做事，且都不假装成功：
     *   · 没有 run（chip／属性区）且目标不在了 ⇒ 没有可弹的内容；
     *   · 有 run 但没给锚点 ⇒ 调用方明确表示不弹浮层。
     */
  }
  const openDrawerFor = (kind: PanelKind): void => panelDrawer(panelDeps, kind)

  /**
   * **实例的字段手柄**：与 `⌥` 点实例开的是**同一张字段卡**，只是不带修饰键。
   * 未找到 run（刚被删/重画）⇒ 什么都不做，不假装成功。
   */
  const handleRefFields = (runId: string, el: HTMLElement): void => {
    const run = findRunOrNull(runId)
    if (!run || run.t !== 'ref') return
    showAtomPopover(run, anchorOf(el), { trigger: { el, key: run.id } })
  }

  /**
   * **块标签 chip 的三角**：开宿主块在这枚标签下的字段卡。
   *
   * 与实例卡共用 `showTagFieldsPopover` 的同一份行渲染；`hostId` 是值的家，
   * `tagId` 只决定列哪几行。字段能力未接 ⇒ 什么都不做（缺入口要看得见地缺）。
   */
  const handleTagFields = (hostId: string, tagId: string, el: HTMLElement): void => {
    const fields = deps.objFieldDeps()
    if (!fields) return
    // 卡片只画得出「宿主 × 标签」都还在的那一对；目标已经没了就别把三角翻起来
    if (!panelDeps.findBlock(hostId) || !panelDeps.findBlock(tagId)) return
    /**
     * 三角的开合状态：打开即 `aria-expanded=true`（CSS 把 `›` 转到 `⌄`），
     * 关闭回调里复位。状态按宿主+标签记一份（`tag-fields-open`）：卡片写值会重画
     * 宿主行，三角是重建的 —— 只写在元素上会丢；重建时按这份渲染输入补回朝向。
     * 关闭时还要复位**所有仍在 DOM 里的同款三角**（镜像/嵌入会各有一枚）。
     */
    el.setAttribute('aria-expanded', 'true')
    setOpenTagFields(hostId, tagId)
    panelTagFields(
      panelDeps,
      hostId,
      tagId,
      anchorOf(el),
      fields,
      { el, key: `tag-fields:${hostId}:${tagId}` },
      () => {
        clearOpenTagFields(hostId, tagId)
        // 同款三角可能随重画/镜像/嵌入出现多枚：一起复位
        el.setAttribute('aria-expanded', 'false')
        document
          .querySelectorAll<HTMLElement>(`[data-tag-fields-for="${hostId}"][data-tag-fields-tag="${tagId}"]`)
          .forEach((caret) => caret.setAttribute('aria-expanded', 'false'))
      },
    )
  }

  /**
   * 行内原子右键菜单里那两条**不是命令**的行。
   *
   * 判据：它们打开的是 UI 面（锚文本浮层、资产详情），不写模型 ⇒ 不发明一条
   * 「命令里弹浮层」的命令（命令层不该知道浮层长什么样，`arch [18]` 只管 DOM，
   * 但「命令只回答模型动作」这条是同一件事的边界）。写动作仍然全部走命令。
   */
  const ATOM_ROW_EDIT_ANCHOR = 'atom/edit-anchor'
  const ATOM_ROW_MENTION_TO_REF = 'atom/mention-to-ref'
  const ATOM_ROW_EDIT_LINK = 'atom/edit-link'
  const ATOM_ROW_FIELDS = 'atom/fields'
  const ATOM_ROW_REMOVE_TAG_FIELDS = 'atom/remove-tag-fields'
  const ATOM_ROW_DETAILS = 'atom/details'
  const ATOM_ROW_REF_DETAILS = 'atom/ref-details'
  const ANNO_ROW_OPEN = 'anno/open'
  const ANNO_ROW_SIDEBAR = 'anno/sidebar'
  const ANNO_ROW_TAB = 'anno/tab'
  const ANNO_ROW_DELETE = 'anno/delete'

  /**
   * **右键一枚行内原子**：按它的身份现算一组动作。
   *
   * 三类身份各有一条不许合并的差别（见 `AtomMenuHit`）：
   *   · `tagId`＝块级标签 chip，它是**归属**（`props._tags`）⇒ 摘掉的是归属；
   *   · 带风味的 ref（`tag`/`obj`）＝正文里的提及/胶囊 ⇒ 删掉的只是这一枚，归属不动；
   *   · 普通 ref／link／asset＝行内原子本身 ⇒ 删的是这一枚。
   * 这三件事在界面上必须是**三个不同的词**；用一个「移除标签」同时兜住，
   * 用户会以为删字摘了标签（模型里没有），或者摘了归属却发现正文里还留着。
   */
  const handleAtomMenu = (hit: AtomMenuHit, el: HTMLElement, rect: DOMRect): void => {
    const byId = deps.getMainEd().store.index.blocks
    const host = byId.get(hit.blockId)
    const writable = host !== undefined && canRewriteContent(host)
    // 摘归属只写 props（`_tags`），与正文可写是两件事：判据跟 handler 同源
    // （块在场且真挂着这条）。借 `writable` 会把日志块（正文是日期投影、恒只读）
    // 的两条摘除行整段藏掉——归属可摘，正文不可写，两条轴不合成一条门禁。
    const canRemoveTag = (tagId: string | undefined): boolean =>
      host !== undefined && tagId !== undefined && hasTag(host, tagId)
    const find = (id: string) => byId.get(id)
    const removeTagLabel = (id: string): string => {
      const tag = find(id)
      return tag ? t('ui.atomMenu.removeTag', { name: blockLabel(tag, find) }) : t('ui.atomMenu.removeMissingTag')
    }
    const run = hit.runId ? findRunOrNull(hit.runId) : null
    const target = hit.to && byId.has(hit.to) ? hit.to : undefined
    const rows: Row[] = []
    const add = (id: string, label: string, command: string, args: Record<string, unknown>, icon: string): void => {
      rows.push({ id, label, command, args, icon })
    }

    if (hit.tagId) {
      /**
       * chip ＝ 归属。打开/复制（含带值）看 `target` 在场，
       * 摘归属两档看 `canRemoveTag`（与 handler 同源的 `hasTag`）。值况（有没有可带/
       * 可清的值）只在命令执行时现算，建行不预检——预检就是第二份
       * 实现，两份还会漂移（日志块那次两行整段消失即此）。
       */
      const tagId = hit.tagId
      if (target) {
        add('atom/open-tag', t('ui.atomMenu.openTag'), 'core.block/focus-block', { blockId: target }, 'lucide:arrow-up-right')
        add('atom/copy-tag', t('ui.atomMenu.copyTag'), 'core.tags/copy', { blockId: hit.blockId, tagId }, 'lucide:copy')
        add('atom/copy-tag-values', t('ui.atomMenu.copyTagWithValues'), 'core.tags/copy-with-values', { blockId: hit.blockId, tagId }, 'lucide:clipboard-copy')
        const prefs = deps.prefs()
        const pin = prefs.tagPins[tagId]
        const choices = tagActionChoices(deps.kb, prefs, tagId).map(({ title, automationId, recipeId, disabled }): Row => ({
          id: `atom/bind-tag/${automationId ?? recipeId}`,
          label: title,
          icon: automationId ? 'lucide:zap' : 'lucide:sparkles',
          ...(disabled ? { hint: t('ui.atomMenu.disabledTagAction') } : {}),
          command: 'core.automation/tag-pin',
          args: automationId ? { tagId, automationId } : { tagId, recipeId },
          selected: !!pin && ('automationId' in pin ? pin.automationId === automationId : !automationId && pin.recipeId === recipeId),
        }))
        if (choices.length > 0) {
          const current = choices.find((row) => row.selected)
          rows.push({
            id: 'atom/bind-tag',
            label: t('ui.atomMenu.bindTag'),
            icon: 'lucide:zap',
            hint: current?.hint ?? current?.label,
            tip: t('ui.atomMenu.bindTagHint'),
            children: choices,
          })
          const create = pin ? t('cmd.automation.create') : t('ui.atomMenu.createTagAction')
          add('atom/create-tag-action', create, 'core.automation/create', { tagId }, 'lucide:plus')
        }
        if (pin) rows.push({
          id: 'atom/unbind-tag',
          label: t('ui.atomMenu.unbindTag'),
          tip: t('ui.atomMenu.unbindTagHint'),
          icon: 'lucide:unlink',
          command: 'core.automation/tag-pin',
          args: { tagId, on: false },
        })
      }
      if (canRemoveTag(tagId)) {
        add('atom/remove-tag', removeTagLabel(tagId), 'core.tags/remove', { blockId: hit.blockId, tagId }, 'lucide:x')
        rows.push({ id: ATOM_ROW_REMOVE_TAG_FIELDS, label: t('ui.atomMenu.removeTagFields'), icon: 'lucide:eraser' })
      }
    } else if (run?.t === 'ref') {
      const isMention = hasRefFlavor(run)
      const targetBlock = target ? byId.get(target) : undefined
      const date = run.date
      /** 这一枚引用屏幕上的种类：普通引用 / 行内标签 / 行内实例（带标签目标的普通引用仍是 page） */
      const refKind = refRunKind(run)
      const isObj = refKind === 'obj'
      const isPageRef = refKind === 'page'
      /**
       * 改名是「这一枚显示成什么」，不是形态变换 ⇒ 提到第一层，与外链的「编辑链接…」同档。
       * 实例的第二层是字段卡、提及的名字只读，都不在这一行。
       */
      if (isPageRef && writable) {
        rows.push({ id: ATOM_ROW_EDIT_ANCHOR, label: t('ui.atomMenu.editAnchor'), icon: 'lucide:pencil' })
      }
      if (target) {
        add('atom/open', t('ui.popover.openPage'), 'core.block/focus-block', { blockId: target }, 'lucide:arrow-up-right')
        add('atom/open-parent', t('ui.atomMenu.openInParent'), 'core.block/open-parent', { blockId: target }, 'lucide:corner-up-left')
        add('atom/open-dock', t('cmd.dock.open-block'), 'core.dock/open-block', { blockId: target, side: 'right' }, 'lucide:panel-right')
      } else if (date) {
        add('atom/open', t('ui.popover.openPage'), 'core.journal/open', { date }, 'lucide:arrow-up-right')
      }
      /**
       * **dangling ⇒ 一句话修好**（引用按 id 指人，所以先恢复、后重建）：
       *  · 目标在回收站 ⇒ 恢复同一块：所有指向它的引用一起复原，内容也回来；
       *  · 真没了 ⇒ 按可见名建一块，并把**这一枚**的 `to` 指过去。
       * 两条的判据都在 `BlockEditor.repairRef`，这里只决定显示哪一句文案。
       */
      if (!target && !date && writable) {
        const tomb = run.to !== undefined && run.to !== '' ? trashOf(deps.getWs().blocks).find((b) => b.id === run.to) : undefined
        const label = (run.anchor ?? run.label ?? '').trim() || (tomb ? blockLabel(tomb) : '')
        if (label !== '') {
          if (tomb) add('atom/repair', t('ui.atomMenu.restoreTarget', { name: label }), 'core.editor/repair-ref', { atomId: run.id }, 'lucide:rotate-ccw')
          else add('atom/repair', t('ui.atomMenu.rebuildTarget', { name: label }), 'core.editor/repair-ref', { atomId: run.id }, 'lucide:plus')
        }
      }
      /**
       * **第二层浮层按口味分行**：实例记着字段 ⇒ 「配置属性…」开字段卡；
       * 其余引用 ⇒ 「查看详情」开详情浮层。与浮层内部的同一份分派同源
       * （`showAtomPopover` 里 obj 走字段卡、其余走详情）——菜单不另发明第二种问法。
       * 详情回答「这一处引用是什么」（锚文本／状态／删这一枚），不占 ⌥：
       * ⌥ 只回答被指块（见 `handleRefClick`）。
       */
      if (isObj) rows.push({ id: ATOM_ROW_FIELDS, label: t('ui.atomMenu.fields'), icon: 'lucide:list' })
      else rows.push({ id: ATOM_ROW_REF_DETAILS, label: t('ui.atomMenu.details'), icon: 'lucide:info' })
      // 行内 # 是**提及**：只有当这块本来就有这份归属时，才多给一条「摘归属」
      // （同上：摘的是 props 归属，不借正文可写门禁）
      if (isMention && target && canRemoveTag(target)) {
        add('atom/remove-tag-inline', removeTagLabel(target), 'core.tags/remove', { blockId: hit.blockId, tagId: target }, 'lucide:tag')
      }
      /**
       * 行内标签的锚文本只可能来自「插入时点名的别名」——它属于这一处散文。
       * 给一个**回到主名**的出口，但不给「修改显示名」：任意字会变成
       * 「写着 `#自定义` 却真指 `#咖啡`」。清空后显示与数据面重新对齐。
       */
      if (isMention && writable && targetBlock && (run.anchor ?? '').trim() !== '') {
        add(
          'atom/restore-tag-name',
          t('ui.atomMenu.restoreTagName', { name: blockLabel(targetBlock, (id) => findInForest(deps.getWs().blocks, id)) }),
          'core.editor/set-anchor',
          { atomId: run.id, text: '' },
          'lucide:rotate-ccw',
        )
      }
      /** `#` 不开放自定义锚文本；想换个说法先诚实转成普通引用，再进同一个改面。 */
      if (isMention && writable && target) {
        rows.push({ id: ATOM_ROW_MENTION_TO_REF, label: t('ui.atomMenu.mentionToRef'), icon: 'lucide:link' })
      }
      if (isPageRef && writable) {
        /**
         * **替换为…**：改的是**这一处**的形态（文本／显示名／文本+标记／恢复），
         * 所以收进一张子菜单，顶层只留动作入口。一次只问一个问题。
         */
        const replaceRows: Row[] = []
        replaceRows.push({ id: 'atom/to-text', label: t('ui.atomMenu.asText'), command: 'core.editor/atom-to-text', args: { atomId: run.id }, icon: 'lucide:type' })
        // 一键标记：显示名直接落 *（不必再进选择器按一次回车）；已经是 * 就不再列一条空操作
        if (run.anchor !== REF_MARKER) {
          replaceRows.push({
            id: 'atom/to-marker',
            label: t('ui.atomMenu.asMarker', { marker: REF_MARKER }),
            command: 'core.editor/set-anchor',
            args: { atomId: run.id, text: REF_MARKER },
            icon: 'lucide:asterisk',
          })
        }
        if (target) {
          replaceRows.push({
            id: 'atom/to-text-alias',
            label: t('ui.atomMenu.toTextAlias'),
            command: 'core.editor/atom-to-text-alias',
            args: { atomId: run.id },
            icon: 'lucide:asterisk',
          })
        }
        if (run.anchor !== undefined) {
          replaceRows.push({
            id: 'atom/clear-anchor',
            label: t('ui.atomMenu.clearAnchor'),
            command: 'core.editor/set-anchor',
            args: { atomId: run.id, text: '' },
            icon: 'lucide:rotate-ccw',
          })
        }
        rows.push({ id: 'atom/replace', label: t('ui.atomMenu.replaceWith'), icon: 'lucide:arrow-left-right', children: replaceRows })
      }
      if (!isMention && writable && target && targetBlock) {
        /**
         * **与原块交换…**：主语是块结构（换位置），不是这一处的显示，
         * 所以不按「目标是不是实例记录」分边——带归属的记录目标照样能换。
         * 守卫：双方都在本文档、都有父（不换段根）、都是可写内容块、互不为祖先。
         * 任一不成立就不列这一行——不给一个点了才报错的入口。
         */
        const doc = deps.getMainEd().doc
        const hLoc = locate(doc, hit.blockId)
        const sLoc = locate(doc, target)
        if (
          hLoc?.parent &&
          sLoc?.parent &&
          canRewriteContent(targetBlock) &&
          hit.blockId !== target &&
          !hasDescendant(doc, hit.blockId, target) &&
          !hasDescendant(doc, target, hit.blockId)
        ) {
          rows.push({
            id: 'atom/swap',
            label: t('ui.atomMenu.swapWithTarget'),
            icon: 'lucide:shuffle',
            children: [
              {
                id: 'atom/swap-row',
                label: t('ui.atomMenu.swapRow'),
                hint: t('ui.atomMenu.swapRowHint'),
                command: 'core.editor/swap-ref-host',
                args: { atomId: run.id, mode: 'row' },
                icon: 'lucide:rows-2',
              },
              {
                id: 'atom/swap-subtree',
                label: t('ui.atomMenu.swapSubtree'),
                hint: t('ui.atomMenu.swapSubtreeHint'),
                command: 'core.editor/swap-ref-host',
                args: { atomId: run.id, mode: 'subtree' },
                icon: 'lucide:list-tree',
              },
            ],
          })
        }
      }
      if (isPageRef && writable && targetBlock) {
        /**
         * **应用子块…**：把目标的子块复制到宿主下。源没有子块 ⇒ **禁用**（不是隐藏）：
         * 灰着的一行解释了「这里为什么点不动」——菜单形状不随源块有无子块跳动。
         */
        const kidCount = liveChildren(targetBlock).length
        rows.push({
          id: 'atom/apply',
          label: t('ui.atomMenu.applyChildren'),
          icon: 'lucide:list-plus',
          disabled: kidCount === 0,
          ...(kidCount === 0 ? { hint: t('ui.atomMenu.applyChildrenEmpty') } : {}),
          children: [
            {
              id: 'atom/apply-text',
              label: t('ui.atomMenu.applyAsText'),
              hint: t('ui.atomMenu.applyAsTextHint'),
              command: 'core.editor/apply-ref-children',
              args: { atomId: run.id, mode: 'text' },
              icon: 'lucide:type',
            },
            {
              id: 'atom/apply-ref',
              label: t('ui.atomMenu.applyAsRefs'),
              hint: t('ui.atomMenu.applyAsRefsHint'),
              command: 'core.editor/apply-ref-children',
              args: { atomId: run.id, mode: 'ref' },
              icon: 'lucide:link',
            },
          ],
        })
      }
      // 复制引用：保留**这一处**（目标＋显示名）；`#` 提及的 flavor 载荷表达不了，暂不给
      if (isPageRef && target) {
        add('atom/copy-ref', t('ui.atomMenu.copyRef'), 'core.editor/copy-atom-ref', { atomId: run.id }, 'lucide:copy')
      }
      if (writable) {
        // 行内标签/实例没有「替换为…」：文本转换留在顶层；页引用已收进子菜单
        if (!isPageRef) add('atom/to-text', t('ui.atomMenu.toText'), 'core.editor/atom-to-text', { atomId: run.id }, 'lucide:type')
        const label = isPageRef ? t('ui.atom.removeRef') : isObj ? t('ui.atom.removeInlineInstance')
          : removeInlineTagLabel(resolveRef(find, run).label)
        add('atom/remove', label, 'core.editor/remove-atom', { atomId: run.id }, 'lucide:trash-2')
      }
    } else if (run?.t === 'link') {
      add('atom/open-link', t('ui.atomMenu.openLink'), 'core.link/open', { atomId: run.id }, 'lucide:external-link')
      if (writable) {
        // 链接就是链接；只有可识别的媒体地址才多给这一条，由用户决定
        if (remoteMediaOf(run.url) !== null || isShortVideoLink(run.url)) {
          add('atom/to-media', t('cmd.link.to-media'), 'core.link/to-media', { atomId: run.id }, 'lucide:film')
        }
        rows.push({ id: ATOM_ROW_EDIT_LINK, label: t('ui.atomMenu.editLink'), icon: 'lucide:pencil' })
        if (deps.canFetchLinkTitle) {
          add('atom/fetch-title', t('ui.atomMenu.fetchLinkTitle'), 'core.link/fetch-title', { atomId: run.id }, 'lucide:file-text')
        }
        add('atom/to-text', t('ui.atomMenu.toText'), 'core.editor/atom-to-text', { atomId: run.id }, 'lucide:type')
        add('atom/remove', t('ui.atom.removeLink'), 'core.editor/remove-atom', { atomId: run.id }, 'lucide:trash-2')
      }
    } else if (run?.t === 'card') {
      add('atom/card-panel', t('cmd.card.panel'), 'core.card/panel', { blockId: hit.blockId }, 'lucide:layers')
      if (writable) {
        add('atom/card-direction', t('cmd.card.cycle'), 'core.card/cycle', { atomId: run.id }, 'lucide:arrow-left-right')
        add('atom/card-remove', t('cmd.card.unmake'), 'core.card/unmake', { blockId: hit.blockId }, 'lucide:x')
      }
    } else if (run?.t === 'asset') {
      rows.push({ id: ATOM_ROW_DETAILS, label: t('ui.atomMenu.details'), icon: 'lucide:info' })
      if (writable) add('atom/remove', t('ui.atom.removeImage'), 'core.editor/remove-atom', { atomId: run.id }, 'lucide:trash-2')
    }

    if (rows.length === 0) return
    deps.showMenu({
      kind: 'menu',
      prefix: 'atom/',
      anchor: rect,
      // 行内原子菜单与改名面同一档：standard 原语，不散落像素数
      width: MENU_WIDTHS.standard,
      // 同一枚原子再右键一次＝收起（toggle）：元素会随行重渲染换掉，判据用 run key
      trigger: el,
      ...(run?.id ? { triggerKey: `atom:${run.id}` } : {}),
      title: t('menu.title.atom'),
      extraRows: rows,
      onPick: (row) => {
        if (row.id === ATOM_ROW_EDIT_ANCHOR) {
          if (run?.t !== 'ref') return
          // 同一个详情浮层的锚文本行，但焦点直接落进去并全选：用户是来改名字的
          showAtomPopover(run, anchorOf(el), { focus: 'anchor', trigger: { el, key: run.id } })
          return
        }
        if (row.id === ATOM_ROW_MENTION_TO_REF) {
          if (run?.t !== 'ref') return
          const id = run.id
          void Promise.resolve(deps.getRegistry().invoke('core.editor/mention-to-ref', { atomId: id }, 'menu')).then(() => {
            requestAnimationFrame(() => {
              const live = document.querySelector<HTMLElement>(`[data-atom-id="${id}"]`) ?? el
              const fresh = findRunOrNull(id)
              if (fresh) showAtomPopover(fresh, anchorOf(live), { focus: 'anchor', trigger: { el: live, key: id } })
            })
          })
          return
        }
        if (row.id === ATOM_ROW_EDIT_LINK) {
          if (run?.t !== 'link') return
          // 同一个详情浮层（编辑行就在里面）；焦点落在显示文字那一格
          showAtomPopover(run, anchorOf(el), { focus: 'link' })
          return
        }
        if (row.id === ATOM_ROW_FIELDS) {
          if (run?.t !== 'ref') return
          // 记录字段卡：与实例字段手柄是同一个浮层；值仍写记录块，不写宿主/run
          showAtomPopover(run, anchorOf(el))
          return
        }
        if (row.id === ATOM_ROW_DETAILS) {
          if (run?.t !== 'asset') return
          showAssetDetails(run.id, run.asset, el)
          return
        }
        if (row.id === ATOM_ROW_REF_DETAILS) {
          if (run?.t !== 'ref') return
          showAtomPopover(run, anchorOf(el), { trigger: { el, key: run.id } })
          return
        }
        if (row.id === ATOM_ROW_REMOVE_TAG_FIELDS) {
          if (!host) return
          const tagBlock = target ? byId.get(target) : undefined
          const fields = tagBlock ? cleanableValues(host, tagBlock, deps.getWs().blocks) : []
          if (!tagBlock || fields.length === 0) {
            // 无可清（含标签块已不在）：与「摘除标签」同结果，直接摘、不弹空确认——
            // 行恒在就不能点了没反应。
            void deps.getRegistry().invoke('core.tags/remove-with-fields', { blockId: hit.blockId, tagId: hit.tagId }, 'menu')
            return
          }
          const labels = fieldRows(host, deps.getWs().blocks)
            .filter((r) => fields.includes(r.propId))
            .map((r) => r.label)
          deps.layers.confirm({
            title: t('ui.tagCleanup.title', { tag: blockLabel(tagBlock) }),
            body: `${t('ui.tagCleanup.fields', { fields: labels.join('、') })} ${t('ui.tagCleanup.body')}`,
            confirmLabel: t('ui.tagCleanup.clean'),
            onConfirm: () => void deps.getRegistry().invoke('core.tags/remove-with-fields', { blockId: hit.blockId, tagId: hit.tagId }, 'menu'),
          })
          return
        }
        if (row.command) void deps.getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu')
      },
    })
  }

  /**
   * **右键落在被备注的文本上**：「对这一处做什么」的三行——打开（浮窗）／侧栏／删除。
   * 删除走命令（软删可撤销，无确认——与块删除同口径）；打开/侧栏是浮层动作不走命令。
   */
  function handleAnnoMenu(hit: { blockId: string; annoId: string }, rect: DOMRect): void {
    // 边由 annoId 反查备注块（主编辑器的 store 即共享索引）；边没了（备注已删）⇒ 不出菜单
    const noteId = deps
      .getMainEd()
      .store.index.relations.get(hit.blockId)
      ?.find((e) => e.kind === 'annotates' && e.propId === hit.annoId)?.from
    if (!noteId) return
    const rows: Row[] = [
      { id: ANNO_ROW_OPEN, label: t('menu.label.openNote'), icon: 'lucide:message-circle' },
      { id: ANNO_ROW_SIDEBAR, label: t('menu.label.openNoteInSidebar') },
      { id: ANNO_ROW_TAB, label: t('menu.label.openNoteInTab') },
      {
        id: ANNO_ROW_DELETE,
        label: t('menu.label.deleteNote'),
        command: 'core.notes/delete',
        args: { noteId },
      },
    ]
    const rowRect = deps.getEd().blockEl(hit.blockId)?.getBoundingClientRect() ?? null
    deps.showMenu({
      kind: 'menu',
      prefix: 'anno/',
      anchor: () => {
        const now = deps.getEd().blockEl(hit.blockId)?.getBoundingClientRect()
        if (!now || !rowRect) return null
        return new DOMRect(now.left + (rect.left - rowRect.left), now.top + (rect.top - rowRect.top), 0, 0)
      },
      width: MENU_WIDTHS.compact,
      title: t('menu.title.anno'),
      extraRows: rows,
      onPick: (row) => {
        if (row.id === ANNO_ROW_OPEN) deps.openNotePopover({ blockId: hit.blockId, annoId: hit.annoId, noteId })
        if (row.id === ANNO_ROW_SIDEBAR) deps.openBlockRoute(noteId, 'dock')
        if (row.id === ANNO_ROW_TAB) deps.openBlockRoute(noteId, 'tab')
        if (row.command) void deps.getRegistry().invoke(row.command, (row.args as Record<string, unknown>) ?? {}, 'menu')
      },
    })
  }

  return {
    showAtomPopover,
    findRunOrNull,
    openMathEditor,
    showAssetDetails,
    openLightbox,
    handleAtomClick,
    handleRefClick,
    handleRefFields,
    handleTagFields,
    openDrawerFor,
    handleAtomMenu,
    handleAnnoMenu,
    anchorOf,
  }
}
