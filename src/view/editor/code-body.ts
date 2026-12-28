/**
 * 代码身体的**统一壳**：读态投影默认、写态 CM6 按需、失焦即卸。
 *
 * 一条规则管所有代码块：挂载一律读态（空身体也读，占位就是「点击编辑」）；
 * 单击读态（未拖选、不落在链接上）才进写态；失焦／Esc 卸 CM6 回读态。
 * **插入命令**是唯一例外：它带着显式的「要写」意图——`requestCodeEdit` 把这个
 * 意图交给随后挂载的那份壳，落块即进写态并聚焦。编辑态是瞬态 UI，不落库：
 * 重开一律读态，「重开零 CM6」因此没有例外。
 *
 * 壳的 root 是**持久元素**：行身体缓存搬家时整棵挪走的是它，投影与 CM6 岛
 * 都画在它里面。新增一种可渲染的身体＝新增一个投影（`CodeProjection`），
 * 不改壳、不加身体种类、不改数据形状——投影按语言挑（纯判据，单测钉住）。
 *
 * 同一时刻最多一台 CM6：进写态前先退掉当前活动的那份（模块级注册表）；
 * 焦点是唯一裁决。失焦的卸载**延迟一拍**再执行：岛内 ⌘↵ 这类「命令引发的
 * 焦点丢失」会在同一拍里把焦点还回来，不能当成「用户去别处了」。
 */
import { canonicalLang, CODE_TEXT_PROP, HTML_HEIGHT_PROP, HTML_SOURCE_PROP, LANG_PROP, prop, type Block, type BlockStore } from '../../core/index.ts'
import { codeFaceOf, type CodeFace } from '../../core/infra/code-lang.ts'
import { htmlSourceOf, type HtmlSource } from '../../core/widget/widget.ts'
import { mountCodeIsland, type CodeIslandHandle } from './code-island.ts'
import { mountCodeTextProjection, type CodeProjection } from './code-projections/code-text.ts'
import { mountMermaidProjection } from './code-projections/mermaid.ts'
import { mountWidgetProjection, type WidgetPort } from './code-projections/widget.ts'
import type { BlockEditor } from './editor.ts'

/** 单击进写态的位移阈值：位移到不了这里的是拖选，读态的原生划选照常工作 */
export const CLICK_EDIT_MAX_DRAG = 4

/** 点击判据（纯函数）：位移小于阈值才算「点了一下」，否则是拖选 */
export function isClickEditGesture(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < CLICK_EDIT_MAX_DRAG
}

/** 链接优先（纯判据）：落点在链接上时，点击归链接，不进写态 */
export function isLinkTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('a[data-href], a[href]') !== null
}

/**
 * 进写态的**焦点落点规则**（纯判据）：点击映射给点位就用点位；图标／键盘／图表
 * 点不出点位，用**上次位置**；从没编辑过，从开头开始。一条链管所有进门方式，
 * Mermaid 不用特判——它的点击天然产不出点位，自然落到兜底两档。
 */
export function resolveEditOffset(mapped: number | undefined, last: number | undefined): number {
  return mapped ?? last ?? 0
}

/** 浏览器「这个屏幕坐标落在哪个字前」的两种形状：新 API 的 caretPosition 与旧的 caretRange */
export type DomCaret = { node: Node; offset: number }

export function domCaretAt(x: number, y: number): DomCaret | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node | null; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y)
    return p && p.offsetNode ? { node: p.offsetNode, offset: p.offset } : null
  }
  const r = doc.caretRangeFromPoint?.(x, y)
  return r ? { node: r.startContainer, offset: r.startOffset } : null
}

/**
 * 点击位置 → 读态文本里的**源码偏移**：屏幕坐标交给浏览器找落点，再用一个 Range
 * 数出「从投影开头到落点」的文本长度——读态画的字与源是同一份，长度就是偏移。
 * 点在 padding／行尾空白时落点是元素节点带「第几个孩子」，Range 同样答得对；
 * 找不到落点（坐标在投影外）返回 undefined，交给落点规则兜底。
 */
export function readCaretOffsetAt(el: HTMLElement | null, x: number, y: number): number | undefined {
  if (!el || !el.isConnected) return undefined
  const at = domCaretAt(x, y)
  if (!at || !el.contains(at.node)) return undefined
  const r = document.createRange()
  r.setStart(el, 0)
  try {
    r.setEnd(at.node, at.offset)
  } catch {
    return undefined
  }
  return r.toString().length
}

/* ---- 「要写」意图（插入命令 → 随后挂载的那份壳） ---- */

let pendingEditId: string | null = null

/** 插入命令的落块意图：随后挂载的那份壳据此直接进写态并聚焦（挂载即读态的唯一例外） */
export function requestCodeEdit(blockId: string): void {
  pendingEditId = blockId
}

/**
 * **「这个代码块现在要写」的唯一入口**：壳已挂着 ⇒ 就地进写态；还没挂（虚拟化挡在
 * 屏外、或行刚重排完还没挂）⇒ 把意图留给随后的挂载。
 *
 * 为什么必须收成一个函数：两件事的**顺序有对错**。先 `requestCodeEdit` 再
 * `enterCodeBody`，若壳已挂、就地进成功，那一格 `pendingEditId` 就没人消费，
 * 会一直挂着，等这一行下次因滚动重新挂载时莫名进写态（「滚回来发现光标在代码里」）。
 * 判据是「就地能进就别留意图」，留意图**只在**就地进不去时——这一句只能写一次。
 */
export function openCodeEdit(blockId: string, ed: BlockEditor): void {
  if (!enterCodeBody(blockId, ed)) requestCodeEdit(blockId)
}

function takePendingEdit(blockId: string): boolean {
  if (pendingEditId !== blockId) return false
  pendingEditId = null
  return true
}

/**
 * 键盘导航进身体：这一行的 ↓ 从标题边缘进来，要落到**写态**（读态不是落光标的地方，
 * 键盘不能「读」——导航进身体就是要编辑）。表面要认对：同一块可能同时在正文与
 * 镜像里各有一份壳，进的是发键这台编辑器自己的那一份。
 */
export function enterCodeBody(blockId: string, ed: BlockEditor): boolean {
  if (ed.readOnly) return false
  for (const body of liveBodies) {
    if (body.blockId !== blockId) continue
    if (!body.belongsTo(ed)) continue
    body.enterEdit(true)
    return true
  }
  return false
}

/* ---- 活动写态注册表：全应用同一时刻最多一台 CM6 ---- */

let activeBody: CodeBodyHandle | null = null

/** 正挂着的那几份壳（按块 id 找实例）：键盘导航进身体要用它 */
const liveBodies = new Set<CodeBodyHandle>()

/**
 * **所有活着的壳**（含只读面）。与 `liveBodies` 分开：那一张只收接写态手势的壳。
 *
 * 折行是读者偏好：改一次要就地重读屏幕上的每一份壳（正文、卡片、镜像各一份），
 * 而不是等下一次行重画——否则同一块在两处会有两个答案。
 */
const allBodies = new Set<CodeBodyHandle>()

/** 偏好改了：让这一块（不给 id ＝ 全部）的壳按此刻的判据就地重读，不重画行、不重建岛 */
export function refreshCodeBodies(blockId?: string): void {
  for (const body of allBodies) if (blockId === undefined || body.blockId === blockId) body.refresh()
}

export interface CodeBodyOptions {
  /**
   * **写态协调者**（interactive 时必填）：CM6 岛的写事务与模型光标都走它。
   * 只读壳（`interactive:false`）没有编辑器可协调，给 `store` 取块即可。
   */
  getEd?: () => BlockEditor
  /** 只读壳的取块门面（无编辑器的表面——卡片读态——给这个） */
  store?: BlockStore
  /**
   * **这只壳接不接写态手势**（缺省＝接）。
   *
   * 静态面（卡片读态）的壳是**纯读**：点击归所在行（进那台的子树岛），壳自己
   * 不进写态——写态必须经一台编辑器（`ed.write`＋撤销条目），读态面上没有。
   * 不接 ⇒ 不注册手势监听、不进「活动写态」注册表（键盘导航不会进一只死壳）。
   */
  interactive?: boolean
  blockId: string
  into: HTMLElement
  /** 空选区 ⌘C／⌘X／⌘⇧C：块级剪贴板语义，写态岛内转发 */
  onCopyBlock?: () => void
  onCutBlock?: () => void
  onCopyBlockText?: () => void
  onContextMenu?: (anchor: DOMRect) => void
  onToggleTask?: () => void
  onExit?: (dir: -1 | 1) => boolean
  /** 图表里的内部链接（值是名字不是地址）：按名字找目标、打开目标，由装配层接 */
  onInternalLink?: (name: string) => void
  /** 图表里的外部链接：交给系统浏览器（与正文外链同一扇门） */
  onExternalLink?: (url: string) => void
  /** HTML 块怎么隔离、怎么授权；不给 ⇒ 只说明不能运行 */
  widget?: WidgetPort
  /** HTML 块的 iframe 报来新高度：让所在行重测（虚拟化占位要跟上） */
  onResize?: () => void
  /** 读/写切换的那一刻（高度实测作废走这里；壳不认识高度缓存） */
  onModeChange?: (editing: boolean) => void
  /**
   * **这一块此刻折不折行**（缺省折行）。
   *
   * 给的是 **getter 而不是值**：偏好改了，壳由 `refreshCodeBodies` 就地重读一次，
   * 不重画行、不重建岛（重建会踢掉正在输入的光标）。读态投影与写态岛吃这同一份答案。
   */
  wrap?: () => boolean
}

export interface CodeBodyHandle {
  readonly blockId: string
  /** 壳的持久 root（行身体缓存搬家挪的是它） */
  readonly root: HTMLElement
  isEditing(): boolean
  /** 这份壳是不是属于这台编辑器（同一块可能在镜像里另有一份） */
  belongsTo(ed: BlockEditor): boolean
  enterEdit(focus?: boolean): void
  exitEdit(refocusRead?: boolean): void
  /** 行身体缓存的搬家钩子：搬完按此刻的模型重画读态（写态由岛自己跟模型） */
  refresh(): void
  dispose(): void
}

export function mountCodeBody(opts: CodeBodyOptions): CodeBodyHandle {
  const { blockId, into } = opts
  let disposed = false
  let editing = false
  let proj: CodeProjection | null = null
  let island: CodeIslandHandle | null = null
  let exitTimer: number | null = null
  /** 拖选判据的起点（mousedown 记下，mouseup 算位移） */
  let downAt: { x: number; y: number } | null = null
  /** 上次写态的主光标位置（瞬态，不落库）：图标／键盘／图表点击的落点兜底 */
  let lastOffset: number | undefined
  /** 现挂的投影是不是文本：点击映射只对它有意义（SVG 里没有可数的字） */
  let projIsText = false
  /** 折行判据的唯一入口：读态投影与写态岛都问它（偏好变了由 `refreshCodeBodies` 重读） */
  const wraps = () => opts.wrap?.() ?? true

  const block = (): Block | undefined => (opts.store ?? opts.getEd!().store).find(blockId)
  /** 只读壳没有编辑器可协调：订阅与取块走 store 门面，写态入口显式不存在 */
  const readOnly = opts.interactive === false

  /** 壳的持久 root：行身体缓存搬家挪的是它，投影与岛都住在里面 */
  const root = document.createElement('div')
  root.className = 'blk-code-body'

  /** HTML 块读态里写块属性的唯一出口：一次一步撤销（源码／来源／高度共用） */
  const patchWidgetProps = (mutate: (props: Record<string, unknown>) => void): void => {
    const ed = opts.getEd?.()
    if (!ed) return
    // 先把正在编辑的那一行结清：等它失焦再补记修改时间，会多出一步看不见的撤销
    ed.commitLeavingLine()
    ed.beginUndoEntry()
    const ok = ed.write((tx) => {
      tx.patch(blockId, (b) => {
        const props = { ...(b.props ?? {}) }
        mutate(props)
        if (Object.keys(props).length === 0) delete b.props
        else b.props = props
        b.modified = Date.now()
      })
      return true
    })
    if (ok) ed.finishUndoEntry('other', Date.now())
    else ed.abortUndoEntry()
  }

  /** HTML 块读态里 AI 写回源码的出口 */
  const saveCode = (code: string): void => {
    patchWidgetProps((props) => {
      props[CODE_TEXT_PROP] = code
    })
  }

  /** HTML 块切来源（代码／文件／网址）：null＝回到代码 */
  const saveSource = (source: HtmlSource | null): void => {
    patchWidgetProps((props) => {
      if (source === null) delete props[HTML_SOURCE_PROP]
      else props[HTML_SOURCE_PROP] = source
    })
  }

  /** HTML 块固定高度（null＝恢复自动） */
  const saveHeight = (height: number | null): void => {
    patchWidgetProps((props) => {
      if (height === null) delete props[HTML_HEIGHT_PROP]
      else props[HTML_HEIGHT_PROP] = height
    })
  }

  const mountRead = () => {
    proj?.dispose()
    proj = null
    const b = block()
    if (!b) return
    const lang = canonicalLang(prop<string>(b, LANG_PROP))
    root.dataset.codeLang = lang
    const face = codeFaceOf(lang)
    projIsText = face === 'text'
    const mount: Record<CodeFace, () => CodeProjection> = {
      text: () => mountCodeTextProjection(b, wraps),
      mermaid: () => mountMermaidProjection(b, { onInternalLink: opts.onInternalLink, onExternalLink: opts.onExternalLink }),
      widget: () => mountWidgetProjection(b, {
        port: opts.widget,
        ...(readOnly ? {} : { onEdit: () => enterEdit(true), onSave: saveCode, onSetSource: saveSource, onSetHeight: saveHeight }),
        ...(opts.onResize ? { onResize: opts.onResize } : {}),
      }),
    }
    proj = mount[face]()
    root.appendChild(proj.el)
  }

  /* ---- 读态手势：单击进写态；拖选是划选；链接归链接 ---- */

  const onReadMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return
    downAt = { x: e.clientX, y: e.clientY }
  }
   const onReadMouseUp = (e: MouseEvent) => {
     if (!downAt || e.button !== 0) return
     const dx = e.clientX - downAt.x
     const dy = e.clientY - downAt.y
     downAt = null
     if (!isClickEditGesture(dx, dy)) return // 拖选：划选照常，不进写态
     if (isLinkTarget(e.target)) return // 链接优先
     if (proj?.ownsClicks?.()) return
     if (opts.getEd?.()?.readOnly) return
    // 点哪落哪：只有文本投影有「可数的字」可映射；图表/映射失败走落点规则的兜底
    const mapped = projIsText ? readCaretOffsetAt(proj?.el ?? null, e.clientX, e.clientY) : undefined
    enterEdit(true, mapped)
  }

  /* ---- 写态监听：Esc 回读态；失焦延迟一拍卸 CM6 ---- */

  /**
   * 读态是 tab 一站（投影自己 `tabIndex=0`）：键盘用户 Tab 到这里，Enter 就该
   * 进写态——读态不是落光标的地方，键盘不能「读」。capture 收下并拦住，别让
   * 外层编辑器把它当标题行的结构键（拆块／换行）做掉。
   */
  const onReadKey = (e: KeyboardEvent) => {
    if (editing || disposed) return
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    // 焦点在投影里的按钮或行上：↵ 归它们；停在投影本身才是「要改源码」
    if (proj?.ownsClicks?.() && e.target !== proj.el) return
    e.preventDefault()
    e.stopPropagation()
    enterEdit(true)
  }

  const onIslandKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || disposed) return
    e.stopPropagation()
    exitEdit(true)
  }
  const onIslandFocusOut = () => {
    if (exitTimer !== null) return
    // 延迟一拍：命令引发的焦点丢失（⌘↵ 的重画、行搬家）会在同一拍把焦点还回来
    exitTimer = window.setTimeout(() => {
      exitTimer = null
      if (disposed || !editing) return
      const active = document.activeElement
      const scope = island?.root ?? into
      if (active instanceof Node && scope.contains(active)) return
      exitEdit()
    }, 0)
  }

  const focusIsland = () => {
    // 挂载发生在行 DOM 组装期：此刻可能还不在文档里，焦点落空等于「点了没反应」；
    // 等进了文档再给（几帧内还没进就放弃——那一次挂载多半已被下一轮重画换掉）
    let tries = 0
    const tryFocus = () => {
      if (disposed || !editing) return
      if (island?.root.isConnected) {
        island.focus()
        return
      }
      if (tries++ > 10) return
      requestAnimationFrame(tryFocus)
    }
    if (island?.root.isConnected) island.focus()
    else requestAnimationFrame(tryFocus)
  }

  const enterEdit = (focus = true, initialOffset?: number) => {
    if (disposed || readOnly || !opts.getEd) return
    {
      const b0 = block()
      if (b0 && codeFaceOf(canonicalLang(prop<string>(b0, LANG_PROP))) === 'widget' && htmlSourceOf(b0).kind !== 'code') return
    }
    if (editing) {
      // 失焦卸载延迟一拍裁决：窗口里来了「回写态」的意图 ⇒ 取消卸载、焦点跟上。
      // 焦点是唯一裁决，**最后的意图算数**——不然「点标题再按 ↓」会在卸载定时器
      // 与导航之间输掉（实测：写态里点标题、立刻 ↓，岛被定时器拆掉，↓ 落空）。
      if (exitTimer === null) return
      clearTimeout(exitTimer)
      exitTimer = null
      if (focus) focusIsland()
      return
    }
    if (activeBody && activeBody !== handle) activeBody.exitEdit()
    activeBody = handle
    editing = true
    proj?.dispose()
    proj = null
    island = mountCodeIsland({
      getEd: opts.getEd,
      blockId,
      into: root,
      onCopyBlock: opts.onCopyBlock,
      onCutBlock: opts.onCutBlock,
      onCopyBlockText: opts.onCopyBlockText,
      onContextMenu: opts.onContextMenu,
      onToggleTask: opts.onToggleTask,
      onExit: opts.onExit,
      initialOffset: resolveEditOffset(initialOffset, lastOffset),
      wrap: wraps(),
    })
    island.root.addEventListener('keydown', onIslandKey, true)
    island.root.addEventListener('focusout', onIslandFocusOut)
    if (focus) focusIsland()
    opts.onModeChange?.(true)
  }

  const exitEdit = (refocusRead = false) => {
    if (!editing || disposed) return
    editing = false
    if (exitTimer !== null) {
      clearTimeout(exitTimer)
      exitTimer = null
    }
    if (activeBody === handle) activeBody = null
    if (island) {
      // 卸之前记下主光标：下次「图标／键盘／图表」进门落这里，不从头再来
      lastOffset = island.caretOffset()
      island.root.removeEventListener('keydown', onIslandKey, true)
      island.root.removeEventListener('focusout', onIslandFocusOut)
      island.dispose()
      island = null
    }
    mountRead()
    opts.onModeChange?.(false)
    if (refocusRead) proj?.el.focus()
  }

  /* ---- 模型跟随：读态由壳重画；写态由岛自己回灌（它有自己的订阅） ---- */

  const unsubscribe = (opts.store ?? opts.getEd!().store).subscribe((_source, ids) => {
    if (disposed || editing) return
    if (ids && !ids.includes(blockId)) return
    const b = block()
    if (!b) return
    // 语言变了要**换投影**（文本 ⇄ 图表），不只是重画：按 root 上的语言认
    if (!proj || root.dataset.codeLang !== canonicalLang(prop<string>(b, LANG_PROP))) {
      mountRead()
      return
    }
    proj.update(b)
  })

  into.appendChild(root)
  mountRead()

  // 只读壳不接手势：点击穿透到所在行（进那台的子树岛），写态入口不存在
  if (!readOnly) {
    root.addEventListener('mousedown', onReadMouseDown)
    root.addEventListener('mouseup', onReadMouseUp)
    root.addEventListener('keydown', onReadKey, true)
  }

  const handle: CodeBodyHandle = {
    blockId,
    root,
    isEditing: () => editing,
    belongsTo: (ed) => !readOnly && opts.getEd?.() === ed,
    enterEdit,
    exitEdit,
    refresh() {
      if (disposed) return
      // 写态：岛在原地换扩展位（不重建 ⇒ 光标与撤销栈都在）；读态：投影重画一次
      // 就会按同一个 getter 写上 `data-wrap`。
      if (editing) {
        island?.setWrap(wraps())
        return
      }
      const b = block()
      if (b) proj?.update(b)
    },
    dispose() {
      if (disposed) return
      disposed = true
      liveBodies.delete(handle)
      allBodies.delete(handle)
      exitEdit()
      unsubscribe()
      root.removeEventListener('mousedown', onReadMouseDown)
      root.removeEventListener('mouseup', onReadMouseUp)
      root.removeEventListener('keydown', onReadKey, true)
      proj?.dispose()
      proj = null
      root.remove()
    },
  }

  // 只读壳不进「活动写态」注册表：键盘导航不能进一只永远进不了写态的壳
  if (!readOnly) liveBodies.add(handle)
  // 但折行这类读者偏好对只读面同样成立：每一份壳都要能被就地重读
  allBodies.add(handle)

  // 插入命令的「要写」意图：挂载即进写态并聚焦（挂载一律读态的唯一例外）
  if (!readOnly && takePendingEdit(blockId)) enterEdit(true)

  return handle
}
