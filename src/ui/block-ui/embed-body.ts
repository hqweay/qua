/**
 * **露面块的身体**：源块在「这一张看法」下的身体。
 *
 * 判据不在这里 —— 它是 `core/view.ts` 的 `embedBodyOf`（纯函数，纯模型）：
 *   · 源是 children 且这一次没选视图 ⇒ **镜像**：一台可编辑的岛编辑器（那棵子树）；
 *   · 其余（query／items 源，或选了一张视图）⇒ **投影**：一台 `ViewHost`，
 *     与正文行内体、段尾宿主、侧槽窗口**同一台渲染器**。
 *
 * 为什么身体必须是一个**编辑岛**：同一个块可能在同一屏出现两次（源在正文原位、
 * 这里又露面一次）。岛根把焦点与重排切成两个世界——外层编辑器不抢里层光标，
 * 里层打字也不触发外层重排（见 `ui/editable-block.ts` 与 `view/editor.ts` 的 `blockEl`）。
 *
 * ## 一条判据：看法住在**源块**上，露面只存一次选择
 *
 * `_embed = { block, view }`：`view` 是 `''`（跟随源块的默认看法）／`'outline'`（强制大纲）／
 * 源块 `_views` 里一张命名视图的 id。**露面块自己没有 `_views`。**
 *
 * 曾经露面块自己带一份配置，于是同一批块在正文、面板、中心各露一次 ⇒ 三份各自演化的
 * 列与排序。要共享就都指向源块；要「这一次特别一点」就在源块上建一张命名视图并指向它 ——
 * 两种需求都有出口，且只存在一份配置。
 *
 * ## 为什么这里**不该**有自己的渲染器表
 *
 * 曾经这里按「镜像／大纲表格／其它 ⇒ 还没有渲染器」分三路。三路里没有一格是「源是查询」：
 * 查询的命中不是 children，于是查询块的露面要么画出一行空壳、要么说「还没有渲染器」——
 * 而渲染器明明有。判据一旦落在这层，加一种源或一种 kind 就要在两处各改一次。
 *
 * 深度 1 由构造固定：镜像里那台编辑器带 `embedBodies: false`，投影那台 `ViewHost`
 * 的内层编辑器不带 `viewBody` —— 里面的露面/查询块只画占位，不递归。
 */
import {
  displayNameOf,
  embedBodyOf,
  hasLiveChildren,
  inheritedMirrorFolded,
  isAutoMirrorBlock,
  isAutoMirrorAliasRoot,
  isDeleted,
  isFolded,
  mirrorSubtreeIds,
  plainLen,
  traceEmbed,
  type Block,
  type BlockStore,
  type FoldState,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { BlockEditor, MirrorFocus, Run } from '../../view/editor/editor.ts'
import { EDIT_ISLAND_ATTR, fillBlockText, makeBlockEl } from '../../view/editor/block-dom.ts'
import { offsetAtPoint } from '../../view/editor/hit-paint.ts'
import { EditableBlock } from './editable-block.ts'
import { mountMirrorHugRing, type MirrorHugRingHandle } from './mirror-hug-ring.ts'
import { mountMirrorHead } from './mirror-head.ts'
import { mountMirrorTail } from './mirror-tail.ts'
import { mountMirrorTitle } from './mirror-title.ts'

/** 宿主身体容器 → 进入尾格句柄（不往 DOM 挂私属性，保持 view ← ui 分层） */
const mirrorTailFocusers = new WeakMap<HTMLElement, () => void>()
/** 宿主身体容器 → 进入首格句柄（与尾格对称） */
const mirrorHeadFocusers = new WeakMap<HTMLElement, () => void>()
/** 宿主身体容器 → 进入源块真实编辑器的句柄（普通块镜像 Enter/点击走这里） */
const mirrorSourceFocusers = new WeakMap<HTMLElement, () => boolean>()
/** 宿主身体容器 → 折/展当前镜像岛内的源根（外层镜像框选态折叠快捷键） */
const mirrorFoldTogglers = new WeakMap<HTMLElement, () => boolean>()

/** 缓存根（`.blk-embed-holder`）跨行重画搬家，外壳 `.blk-embed-body` 每次重建 ⇒ 焦点表按缓存根记 */
function mirrorHolderIn(hostEl: HTMLElement | null): HTMLElement | null {
  return (
    hostEl?.querySelector<HTMLElement>(
      ':scope > .blk-embed-body[data-embed-body="mirror"] > .blk-embed-holder',
    ) ?? null
  )
}

/** 按原光标横坐标落到某块首/末可见行的偏移（跨编辑岛出入时保持与普通块一致的水平位置） */
function offsetAtRowEdge(ed: BlockEditor, id: string, edge: 'first' | 'last', x: number | undefined): number | null {
  if (x === undefined || !Number.isFinite(x)) return null
  const tx = ed.txEl(id)
  if (!tx) return null
  const range = document.createRange()
  range.selectNodeContents(tx)
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
  const lineRect =
    rects.length > 0
      ? edge === 'first'
        ? rects.reduce((a, b) => (b.top < a.top ? b : a))
        : rects.reduce((a, b) => (b.bottom > a.bottom ? b : a))
      : (() => {
          const r = tx.getBoundingClientRect()
          return r.width > 0 || r.height > 0 ? r : null
        })()
  if (!lineRect) return null
  const y = (lineRect.top + lineRect.bottom) / 2
  const cx = Math.min(Math.max(x, lineRect.left), Math.max(lineRect.left + 1, lineRect.right))
  return offsetAtPoint(tx, cx, y)
}

export function hasMirrorTailIn(hostEl: HTMLElement | null): boolean {
  const holder = mirrorHolderIn(hostEl)
  return Boolean(holder && mirrorTailFocusers.has(holder))
}

export function focusMirrorTailIn(hostEl: HTMLElement | null): boolean {
  const holder = mirrorHolderIn(hostEl)
  const focus = holder ? mirrorTailFocusers.get(holder) : undefined
  if (!focus) return false
  focus()
  return true
}

export function focusMirrorHeadIn(hostEl: HTMLElement | null): boolean {
  const holder = mirrorHolderIn(hostEl)
  const focus = holder ? mirrorHeadFocusers.get(holder) : undefined
  if (!focus) return false
  focus()
  return true
}

export function focusMirrorSourceIn(hostEl: HTMLElement | null): boolean {
  const holder = mirrorHolderIn(hostEl)
  const focus = holder ? mirrorSourceFocusers.get(holder) : undefined
  if (!focus) return false
  return focus()
}

export function toggleMirrorFoldIn(hostEl: HTMLElement | null): boolean {
  const holder = mirrorHolderIn(hostEl)
  const toggle = holder ? mirrorFoldTogglers.get(holder) : undefined
  if (!toggle) return false
  return toggle()
}

export interface EmbedBodyDeps {
  store: BlockStore
  /** 命令层的事务入口（撤销条目与重画归装配层；source/capture 必须原样透传，岛内动作才可撤销） */
  run: Run
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  onFocus: (ed: BlockEditor) => void
  onChange: (kind: string) => void
  /** 外层（宿主行所在）编辑器当前的折叠表：镜像首次装载继承源折叠态含子项用 */
  sourceFoldedOf?: () => FoldState
  /** 镜像自己的折叠态（按宿主块 id 存储，不写源块） */
  mirrorFolds?: {
    save: (hostId: string, folded: FoldState) => void
  }
  /** 镜像开头输入其他正文：给宿主内容前置文本（退回普通引用）；返回是否成功 */
  prependMirrorHead?: (hostId: string, text: string) => boolean
  /** 镜像末尾输入其他正文：给宿主内容追加文本（退回普通引用）；返回是否成功 */
  appendMirrorTail?: (hostId: string, text: string) => boolean
  /** 自动镜像尾格按 Enter：在宿主建第一个空子块、落光标、退回普通引用 */
  enterMirrorHostChild?: (hostId: string) => boolean
  /** 宿主行所在的外层编辑器（可选；自动镜像首格导航与选中态归它） */
  getEditor?: () => BlockEditor | null
  /** 覆盖层（菜单/抽屉等）打开时按键归覆盖层，与 dispatch 的 layerOpen 同口径 */
  keysBlocked?: () => boolean
  /** 自动镜像别名根行原位改名：安全写源主别名叶子（保留层级、唯一性校验、撤销） */
  renameMirrorTarget?: (hostId: string, targetId: string, nextLeaf: string) => boolean
  /** 镜像标题/尾部触发选择：与正文共用 `#`/`##` 触发、查询、键盘与取消；`restore` 关菜单后归还输入面 */
  openMirrorTrigger?: (req: {
    hostId: string
    targetId: string
    ch: '#'
    anchor: DOMRect
    query: string
    instanceOnly: boolean
    surface: 'tail' | 'title'
    restore: () => void
  }) => void
  closeMirrorTrigger?: () => void
  /** 点入镜像尾部/空白时先关掉开着的一次性菜单（岛内 mousedown 在捕获层被截，不能等 document 冒泡关） */
  dismissMenus?: () => void
  /**
   * 画**投影**：由装配层给一台 `ViewHost`（`surface: 'embed'`，绑定点是这一次露面）。
   * 这一层不认识视图配置，也不该认识 —— 认识一次就会长出第二份判据。
   *
   * `titleInto` 是**名字那一行**的落点（这一层造的，见 `mountEmbedBody`）：
   * 投影跟正文里的查询块同一形状 —— 块标＋名字占一行，结果面板折在下一行。
   * 名字由 `ViewHost` 自己画（它就是那一块正文，改它＝改源块）。
   */
  mountView: (host: Block, target: Block, into: HTMLElement, titleInto: HTMLElement) => () => void
  /** 重画某一**行**：判据翻转（镜像 ⇄ 投影）时用 */
  repaint: (blockId: string) => void
  /** 命令面（只说「移除这次露面」） */
  invoke: (name: string, args: Record<string, unknown>, via?: string) => void
}

/**
 * 给一个露面块装身体。返回卸载函数——**换 DOM 之前必须调用**（里层是另一台编辑器／
 * 一张订阅 store 的视图；不卸载就会每次重排留一份订阅）。
 */
export function mountEmbedBody(host: Block, into: HTMLElement, deps: EmbedBodyDeps): () => void {
  const find = (id: string): Block | undefined => deps.store.find(id)
  const tr = traceEmbed(host, find)
  if (tr.status !== 'ok' || !tr.target) {
    into.dataset.embedState = tr.status
    into.appendChild(noteEl(tr.status === 'ok' ? 'broken' : tr.status))
    into.appendChild(removeBtn(host.id, deps))
    return () => {}
  }
  const target = tr.target
  if (isDeleted(target)) {
    into.dataset.embedState = 'deleted'
    const note = document.createElement('div')
    note.className = 'embed-note'
    note.textContent = t('ui.embed.deleted')
    into.append(note, removeBtn(host.id, deps))
    return () => {}
  }

  const kind = embedBodyOf(host, find)
  const body =
    kind === 'view' ? mountProjection(host, target, into, deps) : mountMirror(host, target, into, deps)

  /**
   * **判据会翻**：`_embed.view === ''` 是「跟随源」，源自己换到某张视图之后，
   * 这一处的身体要从树变成视图（源撤掉激活视图则反过来）。
   *
   * 指针自己的变化不需要这里管：写 `_embed` 会按块重画这一行。
   * 但**源的变化不会重画露面那一行** —— 于是「跟随源」这句承诺只在重开之后才成立。
   * 链上的每一格都要看：镜像的镜像哪一环改了指向或看法，这一面都得跟着重挂。
   */
  const watched = new Set([host.id, ...tr.chain])
  const off = deps.store.subscribe((_source, ids) => {
    if (ids && ids.length > 0 && !ids.some((id) => watched.has(id))) return
    const now = deps.store.find(host.id)
    if (!now) return
    const trNow = traceEmbed(now, find)
    if (
      trNow.status !== 'ok' ||
      !trNow.target ||
      trNow.target.id !== target.id ||
      isDeleted(trNow.target) ||
      trNow.view !== tr.view ||
      embedBodyOf(now, find) !== kind
    ) {
      deps.repaint(host.id)
    }
  })
  return () => {
    off()
    body()
  }
}

function noteEl(status: 'self' | 'dangling' | 'broken'): HTMLElement {
  const el = document.createElement('div')
  el.className = 'embed-note'
  el.textContent =
    status === 'self' ? t('ui.embed.self') : status === 'dangling' ? t('ui.embed.dangling') : t('ui.embed.broken')
  return el
}

function removeBtn(hostId: string, deps: EmbedBodyDeps): HTMLElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'embed-remove ui-btn'
  btn.textContent = t('ui.embed.remove')
  btn.dataset.tip = t('ui.embed.removeHint')
  btn.addEventListener('click', () => {
    deps.invoke('core.embed/remove', { blockId: hostId }, 'embed')
  })
  return btn
}

/**
 * **投影**：与正文里那个查询块**同一形状** —— 名字占一行（块标旁），结果面板折在下一行。
 *
 * 为什么不把名字留在面板里（`ViewHost` 自己的抬头）：那是面板的 chrome，长得像
 * 「一张表的标题」，而这一行本来就是一个**查询块**。同一个块在正文里长什么样、
 * 在这里就长什么样 —— 只换身份标记（空心块标），不换形状。
 *
 * 两格的分工是**折叠**的边界：`title-row` 永远在（折起来也看得见），`panel` 是
 * 「下一层」，折的就是它（`data-folded` 只藏不卸，ViewHost 的冻结与滚动还在）。
 */
function mountProjection(host: Block, target: Block, into: HTMLElement, deps: EmbedBodyDeps): () => void {
  const titleRow = document.createElement('div')
  titleRow.className = 'embed-title-row'
  titleRow.contentEditable = 'false'
  const panel = document.createElement('div')
  panel.className = 'embed-panel'
  panel.contentEditable = 'false'
  panel.setAttribute(EDIT_ISLAND_ATTR, '1')
  into.append(titleRow, panel)
  return deps.mountView(host, target, panel, titleRow)
}

/**
 * 镜像：收起/叶子自动镜像先渲染极轻量单行投影（零内层 BlockEditor、零 MutationObserver、
 * 零 mirror-head/tail 假格、零 document 全局指针监听）；一旦进入编辑/展开/焦点恢复/Shift+Enter，
 * 立即同步无缝升级为完整 EditableBlock 编辑岛。
 */
function mountMirror(host: Block, target: Block, into: HTMLElement, deps: EmbedBodyDeps): () => void {
  const auto = isAutoMirrorBlock(host)
  const initialFolded = inheritedMirrorFolded(deps.sourceFoldedOf?.(), host.id, mirrorSubtreeIds(target), target.id)
  const startLazy = auto && (!hasLiveChildren(target) || Boolean(initialFolded[target.id]))
  if (!startLazy) return mountMirrorFull(host, target, into, deps)
  return mountMirrorLazy(host, target, into, deps)
}

/**
 * 轻量投影态：直接复用唯一渲染器 `makeBlockEl` + `fillBlockText` 画 `.blk[data-depth="0"]`，
 * 确保链接、引用、标签、格式、图标、折叠三角、待办框、页根行标题与完整编辑岛像素级一致；
 * 但不创建内层 EditableBlock / BlockEditor / MutationObserver / mirror-head/tail 假格。
 * 任何需要编辑/展开/点击交互件/首尾格/Shift+Enter 的入口都经 `promote()` 幂等升级为完整编辑岛。
 */
function mountMirrorLazy(host: Block, target: Block, into: HTMLElement, deps: EmbedBodyDeps): () => void {
  const hostEditor = (): BlockEditor | null => deps.getEditor?.() ?? null
  const autoPage = isAutoMirrorAliasRoot(target)
  const findBlock = (id: string): Block | undefined => deps.store.find(id)

  const buildLazyRow = (live: Block): HTMLElement => {
    const hasKids = hasLiveChildren(live)
    const row = makeBlockEl(
      { block: live, depth: 0, hidden: false, hasChildren: hasKids },
      (tx) => fillBlockText(tx, live, findBlock),
      {
        find: findBlock,
        folded: hasKids ? { [live.id]: true } : undefined,
        autoMirror: false,
        autoMirrorAliasRoot: autoPage,
        editable: false,
      },
    )
    row.dataset.blockId = live.id
    row.dataset.hasChildren = hasKids ? '1' : '0'
    if (hasKids) row.dataset.collapsed = '1'
    if (autoPage) {
      const flow = row.querySelector<HTMLElement>(':scope > .blk-flow')
      if (flow) {
        const titleSlot = document.createElement('span')
        titleSlot.className = 'mirror-title-slot'
        const title = document.createElement('span')
        title.className = 'mirror-title'
        title.textContent = displayNameOf(live)
        titleSlot.appendChild(title)
        flow.insertBefore(titleSlot, flow.firstChild)
      }
    }
    const ring = document.createElement('span')
    ring.className = 'mirror-hug-ring'
    ring.setAttribute('aria-hidden', 'true')
    row.appendChild(ring)
    return row
  }

  let row = buildLazyRow(target)
  const hostEl = document.createElement('div')
  hostEl.className = 'embed-mirror'
  hostEl.dataset.mirrorLazy = '1'
  hostEl.appendChild(row)
  into.appendChild(hostEl)

  let disposed = false
  let fullDispose: (() => void) | null = null
  const LAZY_INTERACTIVE_SELECTOR =
    'a[href], button, input, select, textarea, .marker, .fold, [data-fold-for], [data-fold-line-for], [data-check-for], [data-prop-for], [data-ref-to], [data-tag-id], [data-atom-id], .atom, .tag-chip, .mirror-title'

  const syncLazyRow = (): void => {
    const live = deps.store.find(target.id)
    if (!live || isDeleted(live)) return
    const next = buildLazyRow(live)
    next.dataset.mirrorState = row.dataset.mirrorState ?? ''
    row.replaceWith(next)
    row = next
  }
  const offStore = deps.store.subscribe((_source, ids, structural, relations) => {
    if (fullDispose || disposed) return
    const labelTargets = relations?.labelTargets
    if (
      structural ||
      !ids ||
      ids.includes(target.id) ||
      Boolean(labelTargets && labelTargets.includes(target.id))
    ) {
      syncLazyRow()
    }
  })
  const promote = (): boolean => {
    if (fullDispose) return true
    if (disposed) return false
    offStore()
    hostEl.removeEventListener('mousedown', onDown)
    hostEl.removeEventListener('click', onClick)
    hostEl.removeEventListener('dblclick', onDblClick)
    unregisterPlacement?.()
    hostEl.remove()
    const liveTarget = deps.store.find(target.id) ?? target
    fullDispose = mountMirrorFull(host, liveTarget, into, deps)
    return true
  }
  const blankEdgeAt = (e: MouseEvent): 'head' | 'tail' | null => {
    const contentEl =
      row.querySelector<HTMLElement>('.mirror-title') ??
      row.querySelector<HTMLElement>(':scope > .blk-flow > .tx')
    const rect = contentEl?.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return null
    if (e.clientX < rect.left) return 'head'
    const tagsEl = row.querySelector<HTMLElement>(':scope > .blk-flow > .blk-tags')
    const rightEdge = tagsEl ? Math.max(rect.right, tagsEl.getBoundingClientRect().right) : rect.right
    if (e.clientX > rightEdge) return 'tail'
    return null
  }
  const onDown = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    const el = e.target instanceof Element ? e.target : null
    // 折叠三角：立即升级为完整岛并展开；其它交互件（块标/链接/引用/标签/待办框/标题）不在 mousedown
    // 拆除 DOM，避免紧随的原生 click 打在游离节点上失效（点一次块标不跳、点链接打不开）。
    if (el?.closest(LAZY_INTERACTIVE_SELECTOR)) {
      if (el.closest('.fold, [data-fold-for], [data-fold-line-for]')) {
        e.preventDefault()
        e.stopPropagation()
        if (promote()) mirrorFoldTogglers.get(into)?.()
      }
      return
    }
    // 左侧/右侧空白留白：留给 onClick 直接升级并落行首/行末光标
    if (!e.shiftKey && blankEdgeAt(e) !== null) return
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    const outer = hostEditor()
    if (!outer) return
    if (e.shiftKey && outer.bsel.hasBlockSelection()) {
      outer.bsel.beginMouseSelect(host.id, e.clientX, e.clientY, true, true)
      return
    }
    outer.focusSelf({ preventScroll: true })
    outer.bsel.beginMouseSelect(host.id, e.clientX, e.clientY, e.shiftKey, true)
    outer.selectMirrorElement(host.id)
  }
  const onClick = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    const el = e.target instanceof Element ? e.target : null
    if (el?.closest(LAZY_INTERACTIVE_SELECTOR)) {
      // 点块标：升级成完整岛后立刻重放一次 click 到新块标上，确保点一次就跳转
      if (el.closest('.marker, [data-focus-for]')) {
        e.preventDefault()
        e.stopPropagation()
        if (promote()) {
          into.querySelector<HTMLElement>('.blk[data-depth="0"] .marker, .blk[data-depth="0"] [data-focus-for]')?.click()
        }
        return
      }
      // 链接/引用/标签/待办框等：等当前 click 完整冒泡后，下一拍再升级编辑岛
      const interactive = el.closest('a[href], [data-ref-to], .tag-chip, [data-tag-id], [data-check-for], [data-prop-for]')
      if (interactive) {
        window.setTimeout(() => {
          if (!disposed && !fullDispose) promote()
        }, 0)
        return
      }
      if (!fullDispose) promote()
      return
    }
    const edge = blankEdgeAt(e)
    if (edge === 'head') {
      e.preventDefault()
      e.stopPropagation()
      if (promote()) mirrorHeadFocusers.get(into)?.()
      return
    }
    if (edge === 'tail') {
      e.preventDefault()
      e.stopPropagation()
      if (promote()) mirrorTailFocusers.get(into)?.()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const outer = hostEditor()
    if (!outer || outer.bsel.hasBlockSelection()) return
    outer.focusSelf({ preventScroll: true })
    outer.selectMirrorElement(host.id)
  }
  const onDblClick = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    const el = e.target instanceof Element ? e.target : null
    if (el?.closest(LAZY_INTERACTIVE_SELECTOR)) return
    e.preventDefault()
    e.stopPropagation()
    if (promote()) mirrorSourceFocusers.get(into)?.()
  }
  hostEl.addEventListener('mousedown', onDown)
  hostEl.addEventListener('click', onClick)
  hostEl.addEventListener('dblclick', onDblClick)

  const syncRingRect = (): void => {
    const outer = hostEditor()
    const selected = Boolean(outer?.mirrorHostSelected(host.id))
    row.dataset.mirrorState = selected ? 'selected' : ''
  }

  const focusTail = (): void => {
    if (!promote()) return
    mirrorTailFocusers.get(into)?.()
  }
  const focusHead = (): void => {
    if (!promote()) return
    mirrorHeadFocusers.get(into)?.()
  }
  const focusSource = (): boolean => {
    if (!promote()) return false
    return mirrorSourceFocusers.get(into)?.() ?? false
  }
  const toggleFold = (): boolean => {
    if (!promote()) return false
    return mirrorFoldTogglers.get(into)?.() ?? false
  }

  const unregisterPlacement = hostEditor()?.registerMirrorPlacement(host.id, {
    isCollapsed: () => true,
    enterFrom: (dir, x) => {
      if (!promote()) return false
      return hostEditor()?.mirrorPlacementOf(host.id)?.enterFrom(dir, x) ?? false
    },
    captureFocus: () => {
      syncRingRect()
      return hostEditor()?.mirrorHostSelected(host.id) ? { kind: 'element', targetId: target.id } : null
    },
    restoreFocus: (focus, opts) => {
      if (focus.kind === 'element') {
        const outer = hostEditor()
        if (!outer || !outer.container.isConnected || !outer.blockEl(host.id)) return false
        if (opts.focus) outer.focusSelf({ preventScroll: true })
        const ok = outer.selectMirrorElement(host.id)
        syncRingRect()
        return ok
      }
      if (!promote()) return false
      return hostEditor()?.mirrorPlacementOf(host.id)?.restoreFocus?.(focus, opts) ?? false
    },
    forgetFocus: () => {
      syncRingRect()
    },
    suspendVisual: () => {
      row.dataset.mirrorState = ''
      const outer = hostEditor()
      if (outer?.mirrorSel === host.id) outer.clearMirrorSelection()
    },
    insertChildInSource: () => {
      if (!promote()) return false
      return hostEditor()?.mirrorPlacementOf(host.id)?.insertChildInSource?.() ?? false
    },
  })
  mirrorTailFocusers.set(into, focusTail)
  mirrorHeadFocusers.set(into, focusHead)
  mirrorSourceFocusers.set(into, focusSource)
  mirrorFoldTogglers.set(into, toggleFold)

  return () => {
    disposed = true
    if (fullDispose) {
      fullDispose()
      return
    }
    offStore()
    unregisterPlacement?.()
    hostEl.removeEventListener('mousedown', onDown)
    hostEl.removeEventListener('click', onClick)
    hostEl.removeEventListener('dblclick', onDblClick)
    if (mirrorTailFocusers.get(into) === focusTail) mirrorTailFocusers.delete(into)
    if (mirrorHeadFocusers.get(into) === focusHead) mirrorHeadFocusers.delete(into)
    if (mirrorSourceFocusers.get(into) === focusSource) mirrorSourceFocusers.delete(into)
    if (mirrorFoldTogglers.get(into) === toggleFold) mirrorFoldTogglers.delete(into)
    hostEl.remove()
  }
}

/** 镜像完整编辑岛：源自己那一行 ＋ 它的子树，装进一台岛编辑器（能就地改） */
function mountMirrorFull(host: Block, target: Block, into: HTMLElement, deps: EmbedBodyDeps): () => void {
  const hostEl = document.createElement('div')
  hostEl.className = 'embed-mirror'
  const hostEditor = (): BlockEditor | null => deps.getEditor?.() ?? null
  /** 宿主行操作一律落回外层那台编辑器；先把活动编辑器切过去 */
  const withHostEditor = (fn: (ed: BlockEditor) => boolean): boolean => {
    const outer = hostEditor()
    if (!outer) return false
    deps.onFocus(outer)
    return fn(outer)
  }
  let rootFolded = false
  let titleHandle: ReturnType<typeof mountMirrorTitle> | null = null
  /** 首次没有该宿主的镜像折叠记录 ⇒ 源根默认收起、源内部子项折叠照旧继承；有则用上次独立结果 */
  const inheritedFolded = (): FoldState =>
    inheritedMirrorFolded(deps.sourceFoldedOf?.(), host.id, mirrorSubtreeIds(target), target.id)
  const bodyEl = into.closest<HTMLElement>('.blk-embed-body')
  const mountHostEditor = hostEditor()
  const collapseRoot = bodyEl?.dataset.folded === '1' && hasLiveChildren(target)
  let island: EditableBlock | null = null
  const load = (ed: BlockEditor | null): void => {
    if (!ed) return
    const folded: FoldState = collapseRoot
      ? { ...(ed.doc.folded ?? {}), [target.id]: true }
      : (ed.doc.folded ?? {})
    ed.loadPage({ roots: [target], folded })
    rootFolded = isFolded(ed.doc, target.id)
  }
  const auto = isAutoMirrorBlock(host)
  const autoPage = auto && isAutoMirrorAliasRoot(target)
  const mirrorCollapsed = (): boolean => {
    const ed = island?.ed
    return ed ? isFolded(ed.doc, target.id) : true
  }
  function focusSourceEditor(edge: 'start' | 'end', x?: number): boolean {
    const ed = island?.ed
    if (!ed) return false
    hostEditor()?.clearMirrorSelection()
    if (titleHandle) {
      const focused = edge === 'start' ? titleHandle.focusStart(false) : titleHandle.focusEnd(false)
      if (focused) return true
    }
    const b = deps.store.find(target.id)
    const fallback = edge === 'start' ? 0 : b ? plainLen(b.content) : 0
    const off = offsetAtRowEdge(ed, target.id, edge === 'start' ? 'first' : 'last', x) ?? fallback
    ed.focusSelf({ preventScroll: true })
    ed.focusAt(target.id, off)
    return true
  }
  function restoreMirrorSelection(): void {
    const outer = hostEditor()
    if (!outer || !outer.container.isConnected || !outer.blockEl(host.id)) return
    outer.focusSelf({ preventScroll: true })
    outer.selectMirrorElement(host.id)
  }
  function enterMirrorFrom(dir: -1 | 1, x?: number): boolean {
    const ed = island?.ed
    if (!ed) return false
    const colX = x ?? hostEditor()?.caretRect()?.left
    hostEditor()?.clearMirrorSelection()
    if (dir > 0) return focusSourceEditor('start', colX)
    const rows = ed.rows()
    const last = rows[rows.length - 1]?.block
    if (!last) return false
    if (last.id === target.id && titleHandle?.focusEnd(false)) return true
    const b = ed.store.find(last.id) ?? last
    const fallback = plainLen(b.content)
    const off = offsetAtRowEdge(ed, last.id, 'last', colX) ?? fallback
    ed.focusSelf({ preventScroll: true })
    ed.focusAt(last.id, off)
    return true
  }
  function leaveMirrorIsland(dir: -1 | 1): boolean {
    const outer = hostEditor()
    const ed = island?.ed
    if (!outer || !ed || mirrorCollapsed()) return false
    if (!outer.container.isConnected) return true
    const rows = outer.rows()
    const at = outer.rowPosition(host.id)
    if (at === undefined) return false
    const next = rows[at + dir]?.block
    if (!next) return true
    const colX = ed.caretRect()?.left
    const placement = outer.mirrorPlacementOf(next.id)
    if (placement && !placement.isCollapsed()) {
      placement.enterFrom(dir, colX)
      return true
    }
    if (outer.isLiveAutoMirrorRow(next.id)) {
      outer.focusSelf({ preventScroll: true })
      outer.selectMirrorElement(next.id)
      return true
    }
    outer.focusSelf({ preventScroll: true })
    const nb = outer.store.find(next.id) ?? next
    const fallback = dir > 0 ? 0 : plainLen(nb.content)
    const off = offsetAtRowEdge(outer, next.id, dir > 0 ? 'first' : 'last', colX) ?? fallback
    outer.placeCaret(next.id, off)
    return true
  }
  island = new EditableBlock({
    host: hostEl,
    store: deps.store,
    write: deps.run,
    initialRoots: [target],
    initialFolded: inheritedFolded(),
    // 键位路径没有菜单的 appearanceHost：编辑器自带宿主身份，宿主操作判据认它
    embedHostId: host.id,
    ...(mountHostEditor ? { embedOwner: mountHostEditor } : {}),
    // 深度 1：这一份装载里不再展开露面块（构造性截断）
    embedBodies: false,
    liveMirror: true,
    ...(autoPage ? { autoMirrorAliasRoot: true } : {}),
    ...(auto ? { mirrorIsland: true } : {}),
    mirrorBody: true,
    ...(auto ? { returnEmbedMirror: () => returnToHostMirror() } : {}),
    leaveEmbedEdge: leaveMirrorIsland,
    // 镜像的根是源块：根不能搬/并出这棵子树（外层兄弟不在这一屏里）
    structuralScope: 'roots',
    load,
    wire: deps.wire,
    onChange: (kind) => {
      if (kind === 'view' && island?.ed) deps.mirrorFolds?.save(host.id, island.ed.doc.folded ?? {})
      deps.onChange(kind)
      if (kind === 'view' && island?.ed) {
        const next = isFolded(island.ed.doc, target.id)
        if (next !== rootFolded) {
          rootFolded = next
          if (next) restoreMirrorSelection()
          else focusSourceEditor('end')
        }
      }
    },
    onFocus: deps.onFocus,
    area: into,
  })
  into.appendChild(island.root)
  load(island.ensureEditor())
  /** 自动镜像此刻是否是宿主中的单个元素（收起或无子块）；显式露面没有元素框选态 */
  const mirrorAtomic = (): boolean => {
    if (!auto) return false
    const ed = island?.ed
    const b = deps.store.find(target.id)
    if (!ed || !b) return false
    return !hasLiveChildren(b) || isFolded(ed.doc, target.id)
  }
  const selectHostMirror = (): boolean => {
    const outer = hostEditor()
    if (!outer) return false
    outer.focusSelf({ preventScroll: true })
    return outer.selectMirrorElement(host.id)
  }
  /** 折叠态 Esc 才交回同一宿主蓝框；展开态保持普通编辑退出，不误选 */
  const returnToHostMirror = (): boolean => (auto && mirrorAtomic() ? selectHostMirror() : false)
  /** 已经按 Enter/展开进入下一层编辑时，内层编辑面接管点击 */
  const editingInner = (): boolean => {
    const active = document.activeElement as HTMLElement | null
    if (!active || !island) return false
    if (active === island.ed?.container) return true
    const title = island.root.querySelector<HTMLElement>('.mirror-title')
    return Boolean(title && (active === title || title.contains(active)))
  }
  const MIRROR_INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    '.mirror-head',
    '.mirror-head-slot',
    '.mirror-title',
    '.mirror-title-slot',
    '.mirror-tail',
    '.mirror-tail-slot',
    '.marker',
    '.fold',
    '.rail',
    '.rail-self',
    '[data-focus-for]',
    '[data-fold-for]',
    '[data-fold-line-for]',
    '[data-drag-for]',
    '[data-check-for]',
    '[data-prop-for]',
    '[data-ref-to]',
    '[data-ref-count-for]',
    '[data-tag-id]',
    '[data-atom-id]',
    '.atom',
    '.tag-chip',
    '.prop-mark',
    '.check-box',
    '[draggable="true"]',
  ].join(', ')
  const atomicTarget = (e: Event): HTMLElement | null => {
    const el = e.target instanceof Element ? e.target : null
    if (el?.closest(MIRROR_INTERACTIVE_SELECTOR)) return null
    return el instanceof HTMLElement ? el : null
  }
  const onAtomicPointer = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    if (!mirrorAtomic() || editingInner()) return
    const target = e.target instanceof Element ? e.target : null
    if (target?.closest(MIRROR_INTERACTIVE_SELECTOR)) {
      hostEditor()?.clearMirrorSelection()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    deps.dismissMenus?.()
    const outer = hostEditor()
    if (!outer) return
    if (e.shiftKey && outer.bsel.hasBlockSelection()) {
      outer.bsel.beginMouseSelect(host.id, e.clientX, e.clientY, true, true)
      return
    }
    outer.focusSelf({ preventScroll: true })
    outer.bsel.beginMouseSelect(host.id, e.clientX, e.clientY, e.shiftKey, true)
    outer.selectMirrorElement(host.id)
  }
  const onClickAtomic = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    if (!mirrorAtomic() || editingInner()) return
    if (atomicTarget(e) === null) return
    e.preventDefault()
    e.stopPropagation()
    if (hostEditor()?.bsel.hasBlockSelection()) return
    selectHostMirror()
  }
  const onAtomicClickGuard = (e: MouseEvent): void => {
    if (e.button !== 0 || e.altKey || e.defaultPrevented) return
    if (!mirrorAtomic() || editingInner()) return
    if (atomicTarget(e) === null) return
    if (!hostEditor()?.bsel.hasBlockSelection()) return
    e.preventDefault()
    e.stopPropagation()
  }
  const onDragAtomic = (e: DragEvent): void => {
    if (e.altKey || e.defaultPrevented) return
    if (!mirrorAtomic() || editingInner()) return
    if (!atomicTarget(e)) return
    e.preventDefault()
    e.stopPropagation()
  }
  // 先于首尾格挂监听：原子态按住空白也走跨块拖选；单笔单击仍由后挂的首尾 click 落首／尾格
  island.root.addEventListener('mousedown', onAtomicPointer, true)
  island.root.addEventListener('click', onAtomicClickGuard, true)
  island.root.addEventListener('dragstart', onDragAtomic, true)
  const toggleFold = (): boolean => {
    const ed = island?.ed
    if (!ed) return false
    ed.toggleCollapse(target.id)
    return true
  }
  const moveMirrorBoundary = (dir: -1 | 1): void => {
    remembered = null
    const ed = hostEditor()
    if (!ed) return
    const before = document.activeElement
    if (ed.bsel.moveFromMirrorBoundary(host.id, dir) !== 'moved') return
    if (document.activeElement === before) ed.focusSelf({ preventScroll: true })
  }
  let hugHandle: MirrorHugRingHandle | null = null
  const tailHandle =
    auto && deps.appendMirrorTail && deps.openMirrorTrigger
      ? mountMirrorTail({
          hostId: host.id,
          targetId: target.id,
          islandRoot: island.root,
          getEditor: () => island?.ed ?? null,
          getTarget: () => deps.store.find(target.id),
          appendTail: deps.appendMirrorTail,
          onRemoveReference: () => withHostEditor((ed) => ed.removeMirrorReference(host.id)),
          onEnterAfter: () => withHostEditor((ed) => ed.insert.insertBlockAfter(host.id, '', { reuseBlank: false }) !== null),
          enterHostChild: deps.enterMirrorHostChild ? () => deps.enterMirrorHostChild!(host.id) : undefined,
          openHash: (req) =>
            deps.openMirrorTrigger!({
              ...req,
              hostId: host.id,
              targetId: target.id,
              ch: '#',
              surface: 'tail',
            }),
          closeHash: deps.closeMirrorTrigger ?? (() => {}),
          dismissMenus: deps.dismissMenus,
          focusTitleEnd: () => {
            if (!titleHandle?.hasTitle()) return false
            const ed = island?.ed ?? null
            if (ed && ed.tagNav.enterEdge(target.id, 'last')) {
              return titleHandle.focusEnd(true)
            }
            return titleHandle.focusEnd(false)
          },
          onExitLeft: () => (mirrorAtomic() ? selectHostMirror() : false),
          onTailFocusChange: (focused) => {
            titleHandle?.setTailFocused(focused)
            hugHandle?.setTailFocused(focused)
            if (focused) hostEditor()?.clearMirrorSelection()
          },
          onMoveVertical: moveMirrorBoundary,
          onToggleCollapse: toggleFold,
          ...(deps.keysBlocked ? { keysBlocked: deps.keysBlocked } : {}),
          isActive: () => mirrorAtomic(),
        })
      : null
  const headHandle =
    auto && deps.prependMirrorHead
      ? mountMirrorHead({
          hostId: host.id,
          targetId: target.id,
          islandRoot: island.root,
          prependHead: deps.prependMirrorHead,
          onSelectHost: () => {
            const ed = hostEditor()
            if (!ed) return
            ed.focusSelf({ preventScroll: true })
            ed.selectMirrorElement(host.id)
          },
          onMoveVertical: moveMirrorBoundary,
          onToggleCollapse: toggleFold,
          ...(deps.keysBlocked ? { keysBlocked: deps.keysBlocked } : {}),
          onEnterBefore: () => withHostEditor((ed) => ed.insert.insertBlockBefore(host.id) !== null),
          onBackspaceStart: () => withHostEditor((ed) => ed.struct.backspaceBlockStart(host.id)),
          getEditor: () => island?.ed ?? null,
          onHeadFocusChange: (focused) => {
            if (focused) hostEditor()?.clearMirrorSelection()
          },
          dismissMenus: deps.dismissMenus,
          isActive: () => mirrorAtomic(),
        })
      : null
  if (autoPage && deps.renameMirrorTarget) {
    titleHandle = mountMirrorTitle({
      hostId: host.id,
      targetId: target.id,
      islandRoot: island.root,
      getEditor: () => island?.ed ?? null,
      getTarget: () => deps.store.find(target.id),
      renameTarget: deps.renameMirrorTarget,
      openTrigger: deps.openMirrorTrigger
        ? (req) =>
            deps.openMirrorTrigger!({
              ...req,
              hostId: host.id,
              targetId: target.id,
              surface: 'title',
            })
        : undefined,
      closeTrigger: deps.closeMirrorTrigger,
      onEnterTail: () => {
        tailHandle?.focus()
      },
      onExitToHost: returnToHostMirror,
      onActivateEditor: () => {
        if (island?.ed) deps.onFocus(island.ed)
      },
      dismissMenus: deps.dismissMenus,
    })
  } else if (auto) {
    hugHandle = mountMirrorHugRing({
      targetId: target.id,
      islandRoot: island.root,
    })
  }
  // 内容单击仍框选宿主镜像；空白单击先让首／尾格 capture 处理（保留宿主两端落点）
  island.root.addEventListener('click', onClickAtomic, true)
  const focusTail = (): void => {
    tailHandle?.focus()
  }
  const focusHead = (): void => {
    headHandle?.focus()
  }
  const focusSource = (): boolean => {
    const ed = island?.ed
    if (!ed) return false
    const targetBlock = deps.store.find(target.id)
    if (!targetBlock) return false
    ed.focusSelf({ preventScroll: true })
    ed.focusAt(target.id, plainLen(targetBlock.content))
    return true
  }
  /** 刚失焦时暂存的焦点快照：点页签/表面会先 blur 再 click，靠它带过那一下 */
  let remembered: MirrorFocus | null = null
  const sourceFocusOf = (ed: BlockEditor): MirrorFocus | null => {
    if (!ed.sel) return null
    const state = ed.captureViewState()
    if (!state.sel) return null
    return {
      kind: 'source',
      targetId: target.id,
      sel: { ...state.sel },
      ...(state.selBackward ? { selBackward: true } : {}),
      ...(state.tagNav ? { tagNav: state.tagNav } : {}),
    }
  }
  const liveMirrorFocus = (): MirrorFocus | null => {
    const active = document.activeElement as HTMLElement | null
    const targetId = target.id
    const headEl = island?.root.querySelector<HTMLElement>('.mirror-head')
    if (active && headEl && (active === headEl || headEl.contains(active))) return { kind: 'head', targetId }
    const tailEl = island?.root.querySelector<HTMLElement>('.mirror-tail')
    if (active && tailEl && (active === tailEl || tailEl.contains(active))) return { kind: 'tail', targetId }
    if (titleHandle?.isEditing()) {
      const offset = titleHandle.captureOffset()
      if (offset !== null) {
        const tn = island?.ed?.tagNav.current()
        return { kind: 'title', targetId, offset, ...(tn && tn.blockId === targetId ? { tagNav: tn } : {}) }
      }
    }
    const ed = island?.ed
    if (ed && ed.ownsCaretSurface()) {
      const source = sourceFocusOf(ed)
      if (source) return source
    }
    if (hostEditor()?.mirrorHostSelected(host.id)) return { kind: 'element', targetId }
    return null
  }
  const snapshotFromFocusOut = (evTarget: EventTarget | null): MirrorFocus | null => {
    const targetEl = evTarget instanceof Element ? evTarget : null
    if (!targetEl) return null
    const targetId = target.id
    const headEl = island?.root.querySelector<HTMLElement>('.mirror-head')
    // blur 事件的 targetEl 本身就是刚离开的 head/tail 元素：head/tail 自己的 blur 监听可能先清空了 wanted 标志，
    // 因此直接按事件源元素判定，避免切标签页时丢掉光标快照。
    if (headEl && (targetEl === headEl || headEl.contains(targetEl))) {
      return { kind: 'head', targetId }
    }
    const tailEl = island?.root.querySelector<HTMLElement>('.mirror-tail')
    if (tailEl && (targetEl === tailEl || tailEl.contains(targetEl))) {
      return { kind: 'tail', targetId }
    }
    const titleEl = island?.root.querySelector<HTMLElement>('.mirror-title')
    if (titleEl && (targetEl === titleEl || titleEl.contains(targetEl)) && titleHandle?.isEditing()) {
      const offset = titleHandle.captureOffset()
      if (offset !== null) {
        const tn = island?.ed?.tagNav.captureSnapshot()
        return { kind: 'title', targetId, offset, ...(tn && tn.blockId === targetId ? { tagNav: tn } : {}) }
      }
    }
    const ed = island?.ed
    if (ed && (targetEl === ed.container || ed.container.contains(targetEl))) {
      const source = sourceFocusOf(ed)
      if (source) return source
    }
    return null
  }
  const captureMirrorFocus = (): MirrorFocus | null => liveMirrorFocus() ?? remembered
  const onIslandBlur = (e: FocusEvent): void => {
    remembered = snapshotFromFocusOut(e.target)
  }
  const forgetRemembered = (): void => {
    remembered = null
  }
  island.root.addEventListener('blur', onIslandBlur, true)
  document.addEventListener('pointerdown', forgetRemembered, true)
  document.addEventListener('keydown', forgetRemembered, true)
  const targetStillValid = (focus: MirrorFocus): boolean => {
    if (focus.targetId && focus.targetId !== target.id) return false
    const live = deps.store.find(target.id)
    return Boolean(live && !isDeleted(live))
  }
  const restoreMirrorFocus = (focus: MirrorFocus, opts: { focus: boolean }): boolean => {
    if (!targetStillValid(focus)) return false
    if (focus.kind === 'element') {
      const outer = hostEditor()
      if (!outer || !outer.container.isConnected || !outer.blockEl(host.id)) return false
      if (!outer.isMirrorAtomicRow(host.id)) return false
      if (opts.focus) outer.focusSelf({ preventScroll: true })
      return outer.selectMirrorElement(host.id)
    }
    if (focus.kind === 'head') {
      if (!opts.focus || !headHandle) return false
      return headHandle.focus()
    }
    if (focus.kind === 'tail') {
      if (!opts.focus || !tailHandle) return false
      return tailHandle.focus()
    }
    if (focus.kind === 'title') {
      if (!opts.focus || !titleHandle?.hasTitle()) return false
      if (!Number.isFinite(focus.offset)) return false
      const ed = island?.ed
      const restoredTagNav = Boolean(ed && focus.tagNav && ed.tagNav.restore(focus.tagNav))
      const ok = titleHandle.restoreFocus(focus.offset, { keepTagNav: restoredTagNav })
      if (!ok) ed?.tagNav.clear()
      return ok
    }
    const ed = island?.ed
    if (!ed) return false
    const sel = { ...focus.sel }
    if (!ed.selectionRestorable(sel)) return false
    ed.restoreViewState(
      {
        scroll: null,
        sel,
        ...(focus.selBackward ? { selBackward: true } : {}),
        ...(focus.tagNav ? { tagNav: focus.tagNav } : {}),
      },
      { focus: opts.focus, fallbackCaret: false },
    )
    if (opts.focus) {
      if (!ed.ownsCaretSurface() || (!ed.caretInWritableTx() && !ed.tagNav.active)) {
        ed.exitMirrorEditing()
        return false
      }
      deps.onFocus(ed)
    }
    return true
  }
  const unregisterPlacement = hostEditor()?.registerMirrorPlacement(host.id, {
    isCollapsed: mirrorCollapsed,
    enterFrom: enterMirrorFrom,
    captureFocus: captureMirrorFocus,
    restoreFocus: restoreMirrorFocus,
    forgetFocus: forgetRemembered,
    suspendVisual: () => {
      remembered = null
      island?.ed?.tagNav.clear()
      const outer = hostEditor()
      if (outer?.mirrorSel === host.id) outer.clearMirrorSelection()
      titleHandle?.refreshVisual()
      hugHandle?.refreshVisual()
    },
    insertChildInSource: () => {
      const ed = island?.ed
      if (!ed) return false
      return ed.insert.insertChild(target.id) !== null
    },
  })
  if (tailHandle) mirrorTailFocusers.set(into, focusTail)
  if (headHandle) mirrorHeadFocusers.set(into, focusHead)
  mirrorSourceFocusers.set(into, focusSource)
  mirrorFoldTogglers.set(into, toggleFold)
  return () => {
    unregisterPlacement?.()
    if (mirrorTailFocusers.get(into) === focusTail) mirrorTailFocusers.delete(into)
    if (mirrorHeadFocusers.get(into) === focusHead) mirrorHeadFocusers.delete(into)
    if (mirrorSourceFocusers.get(into) === focusSource) mirrorSourceFocusers.delete(into)
    if (mirrorFoldTogglers.get(into) === toggleFold) mirrorFoldTogglers.delete(into)
    titleHandle?.dispose()
    hugHandle?.dispose()
    headHandle?.dispose()
    tailHandle?.dispose()
    island?.root.removeEventListener('mousedown', onAtomicPointer, true)
    island?.root.removeEventListener('click', onAtomicClickGuard, true)
    island?.root.removeEventListener('click', onClickAtomic, true)
    island?.root.removeEventListener('dragstart', onDragAtomic, true)
    island?.root.removeEventListener('blur', onIslandBlur, true)
    document.removeEventListener('pointerdown', forgetRemembered, true)
    document.removeEventListener('keydown', forgetRemembered, true)
    island?.dispose()
    island?.root.remove()
  }
}
