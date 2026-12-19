/**
 * 槽的渲染：**每个槽的内容是一列卡片**。
 *
 * 这一层只做「把一组卡片放进槽里」和「卡片自己的 chrome」，
 * **不认识页面、不认识命令、不认识状态**——那些由调用方（装配层）准备好再传进来。
 *
 * 三条纪律：
 *   1. **槽内只许纵向**。这里不提供任何横向排列的入口。
 *   2. **卡片外壳只有一个产地**：窗口、派生卡共用同一套头／收起／单卡／拖拽。
 *      否则「所有卡片都支持 X」一定会漏掉某一张（真踩过：窗口卡手写的头没有折叠按钮）。
 *   3. **三个状态分开表达**：
 *      · `hidden`        ＝ 这张卡没有内容（可用性，归卡片内容的主人）；
 *      · `data-collapsed`＝ 用户把这张卡收起了（只隐藏 body，不销毁编辑器）；
 *      · `stack[data-solo]` ＋ `card[data-solo-card]` ＝ 只看这一张。
 *      不要用同一个 `hidden` 表达两件事——那会让「没有主体」和「收起了」变成同一个值。
 */

import { t } from '../../core/infra/msg.ts'
import { renderChromeIcon, renderIcon, type ChromeIconRef } from '../../view/icons.ts'
import { cardNote } from '../chrome/card-parts.ts'
import { syncChildren } from '../../view/reconcile.ts'

/** 一块卡：标题条 + 内容；`hidden` 只表示「没有内容」，不表示「用户收起了」 */
export interface DockCard {
  /** 稳定 key（`dockKey`）：块 id／派生卡 id／`cmd:<命令>`——身份，不是种类 */
  id: string
  /** 块卡标题；空串 ＝ 不画标题文字（仍保留头，因为动作住在这里） */
  title: string
  /**
   * 关闭入口：**每一张卡都有**（窗口／组件／派生）——关掉只是从 `cards` 里摘掉这一次露面，
   * 回程是槽头的「添加组件」。
   */
  close?: { title?: string; onClick: () => void }
  /**
   * 卡头**没有**「本卡专属动作」这个通道。
   *
   * 卡头是**跨卡扫视**的一块区域：多一颗按钮，那一列的图标就会错开，而用户扫的是一列卡，
   * 不是一张卡。所以作用于**内容**的动作（回到本月、清空回收站…）长在 body 里、
   * 贴着它作用的那件东西；卡头只留「这张卡」的控件（收起／单卡／常驻／关闭），每张卡同构。
   */
  body: HTMLElement
  /** 是否可拖（缺省 true） */
  draggable?: boolean
  /** 没有内容：保留位置但隐藏 */
  hidden?: boolean
  /** 给一颗「常驻」开关（重启保留 vs 重启即清）；只有窗口卡给——家具没有这件事 */
  pinnable?: boolean
  /**
   * 卡头标题旁的**计数**（如收纳盘里的「n 张小卡」）。
   *
   * 为什么是一个槽而不是拼进标题：标题是主人写的字，计数是壳的扫视信息——
   * 收纳盘合上也要能看出里面装了几张，这一位跟收起状态无关。
   */
  count?: string
  /**
   * 静置时卡头**闭嘴**：只留把手标（grip），标题随 hover 进场。
   *
   * 静置文字的唯一职责是说出**正文看不出的上下文**（窗口卡的块路径、盘的小卡数）——
   * 正文自己已经报过名字的卡（日历／归属树／反链／回收站／检视／搜索）不该再报一遍：
   * 那会让卡顶叠出两套对齐语法的「头」，名字读作漂浮的碎字（「日历」压在月份导航上）。
   * 没有字的把手条由 grip 站出来——它就是这条带的职能本身。
   */
  quietHead?: boolean
}

export interface DockCardAction {
  /** 图标名（`lucide:<name>`）；与图标槽同一套解析 */
  label: string
  title?: string
  onClick: () => void
}

/**
 * 小卡：一个 44px 的动作格。
 *
 * 它**不是卡片**：没有卡头、没有折叠/单卡。把它硬塞进卡壳，会长出
 * 「没有折叠按钮的卡」那种半成品；44px 也放不下卡头。
 * 宿主只画这个格子，动作归调用方（通常是一条命令）。
 */
export interface DockTile {
  /** 稳定 key（`dockKey`）：`cmd:<命令名>` ／ `shortcut:<块 id>` */
  id: string
  title: string
  /** 图标名（`lucide:<name>`）；未知名字由 renderIcon 降级成占位 */
  icon: string
  /**
   * 图标下面那一行短标签（一两个字）。
   *
   * 图标只表达「这一格指向什么」（命令＝自己的图标，快捷＝目标块的脸，
   * 无脸的块退回统一的箭头），同类的几格靠这行字彼此区分；
   * 全名仍在 `title` 的悬停提示里。**系统命令卡不给**：图标就是它的身份，
   * 加字会让一排工具按钮读成内容卡；文字只在 hover 的提示里出现。
   */
  glyph?: string
  /**
   * 这一格指向的东西已经不可用（插件卸载／快捷卡的目标块被删）：置灰、保留位置。
   * 只管外观：置灰的格子仍可以响应点击（悬空的快捷卡要说清「为什么打不开」），
   * 真正「点了不会做事」由 `disabled` 单独说。
   */
  missing?: boolean
  /**
   * 「点了不会做事」——只影响无障碍语义和外壳的点击放行。
   *
   * 与 `missing` 分开：快捷卡的目标块被删了也置灰，但点它要**说一句为什么**
   * （不是禁用），所以那颗格子 `missing: true` 而不 `disabled`。
   */
  disabled?: boolean
  /** 移出入口；小卡只有这一个 chrome 动作 */
  close?: { title?: string; onClick: () => void }
  /** 点击带着原始事件出去：修饰键的落点语义（Shift＝右槽、⌘＝tab）由装配层判 */
  onClick: (e: MouseEvent) => void
  /** 右键：这张小卡自己的动作（改目标、在侧槽展开…）；菜单由装配层画 */
  onMenu?: (anchor: DOMRect, trigger?: HTMLElement) => void
  onDragStart?: (e: DragEvent) => void
}

/**
 * 小卡那行短标签的取值（中文两字／拉丁词首字母）。
 *
 * 为什么要按文字系统分：中文两个字就是一个词（「功能看板」⇒「功能」），
 * 英文直接切两字只剩「Fe」——看起来像被截断的 bug，而不是一个缩写。
 * 全名仍在 `title` 的悬停提示里，短标签只负责在一排小卡里可区分。
 */
export function tileGlyph(label: string): string {
  const text = label.trim()
  if (text === '') return ''
  const chars = [...text]
  if (chars.some((c) => /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(c))) return chars.slice(0, 2).join('')
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    return words
      .map((w) => [...w][0] ?? '')
      .join('')
      .slice(0, 2)
      .toUpperCase()
  }
  return (chars[0] ?? '').toUpperCase()
}

/**
 * 一张小卡**当前的**文案与回调。
 *
 * 与卡壳的 `cardStates` 同一条理由：小卡按 key 复用（见 `syncDockTile`），回调会被下一帧
 * 换掉（换目标、命令被裁掉、槽里位置变了），而监听器只绑一次 ⇒ 不能在闭包里捕获它。
 */
const tileStates = new WeakMap<HTMLElement, DockTile>()

/** 小卡的唯一产地：44px 格 + 主按钮 + hover 出现的移除入口 */
export function buildDockTile(tile: DockTile): HTMLElement {
  const el = document.createElement('div')
  el.className = 'dock-tile'
  el.dataset.cardId = tile.id
  el.draggable = true
  el.addEventListener('dragstart', (e) => {
    // 移除按钮不是拖源：从它起拖会把「点 ×」变成一次拖拽
    if ((e.target as HTMLElement).closest('.dock-tile-x')) {
      e.preventDefault()
      return
    }
    tileStates.get(el)?.onDragStart?.(e)
  })

  const main = document.createElement('button')
  main.type = 'button'
  main.className = 'dock-tile-main'
  main.addEventListener('click', (e) => {
    e.stopPropagation()
    // 置灰不等于禁用：只有 `disabled` 的格子才由外壳吞掉点击，
    // 其余一律交给小卡自己（悬空的快捷卡要借这次点击说清「为什么打不开」）。
    const cur = tileStates.get(el)
    if (!cur || cur.disabled) return
    cur.onClick(e)
  })
  el.appendChild(main)
  // 右键监听常驻：哪一次重画后这一格有没有菜单，由“当前那一份”说话。
  // 按「建时有没有 onMenu」决定要不要绑，会在复用之后变成无菜单或双菜单
  el.addEventListener('contextmenu', (e) => {
    const cur = tileStates.get(el)
    if (!cur?.onMenu) return
    e.preventDefault()
    cur.onMenu(el.getBoundingClientRect(), el)
  })

  paintTile(el, tile)
  return el
}

/**
 * 就地同步一张已存在的小卡：只改会变的那几位（标题／图标／短标签／置灰／禁用／移出入口），
 * **不重建节点**。建与同步共用的就是这一份。
 *
 * 为什么不能重建：`button` 的悬停底色与文字色走全局 transition（`shell.css` 一处声明），
 * 新节点的悬停色要从「无底色」淡入一次——按下小卡那一下就会看到那一格闪一下
 * （实测：先 `rgb(20,22,26,.05)` 底色 → 重建后白色 → 三百毫秒淡回去，两轮）。
 */
export function syncDockTile(el: HTMLElement, tile: DockTile): void {
  paintTile(el, tile)
}

/** 把这张小卡画成当前这一份：**只写真的变了的那几位**，免得把进行中的悬停过渡打断 */
function paintTile(el: HTMLElement, tile: DockTile): void {
  tileStates.set(el, tile)
  el.dataset.cardId = tile.id
  if (tile.missing) el.dataset.missing = '1'
  else delete el.dataset.missing

  const main = el.querySelector<HTMLButtonElement>(':scope > .dock-tile-main')
  if (main) {
    // 图标与短标签是同一格里的两半（图标由 renderIcon 画、短标签是追加的子节点），
    // 只在两者之一真的变了时一起重画——顺手避开 renderIcon 的 `replaceChildren` 把短标签抹掉
    const icon = tile.missing ? 'lucide:circle-help' : tile.icon
    const glyph = tile.missing ? '' : (tile.glyph ?? '')
    if (main.dataset.icon !== icon || (main.dataset.glyph ?? '') !== glyph) {
      renderIcon(main, icon, 'square', 'md')
      for (const old of Array.from(main.querySelectorAll(':scope > .dock-tile-glyph'))) old.remove()
      if (glyph !== '') {
        main.dataset.glyph = glyph
        const span = document.createElement('span')
        // 省略行为用原语，不在这里再抄一份几何声明
        span.className = 'dock-tile-glyph ui-ellipsis'
        span.textContent = glyph
        main.appendChild(span)
      } else delete main.dataset.glyph
    }
    if (main.dataset.tip !== tile.title) main.dataset.tip = tile.title
    main.setAttribute('aria-label', tile.title)
    if (tile.disabled) main.setAttribute('aria-disabled', 'true')
    else main.removeAttribute('aria-disabled')
  }

  if (tile.close) {
    let x = el.querySelector<HTMLButtonElement>(':scope > .dock-tile-x')
    if (!x) {
      x = document.createElement('button')
      x.type = 'button'
      x.className = 'dock-tile-x'
      renderIcon(x, 'lucide:x', 'x', 'sm')
      x.addEventListener('click', (e) => {
        e.stopPropagation()
        tileStates.get(el)?.close?.onClick()
      })
      el.appendChild(x)
    }
    const tip = tile.close.title ?? ''
    if (x.dataset.tip !== tip) x.dataset.tip = tip
    if (tip !== '') x.setAttribute('aria-label', tip)
    else x.removeAttribute('aria-label')
  } else el.querySelector(':scope > .dock-tile-x')?.remove()
}

export interface DockCardState {
  /** 用户把这张卡收起了 */
  collapsed: boolean
  /** 这张卡就是当前单卡目标 */
  solo: boolean
  /** 这张卡常驻（重启保留）；只有窗口卡有这一位 */
  pinned?: boolean
  onToggleCollapse: () => void
  onToggleSolo: () => void
  /** 缺省（不可 pin 的卡）没有回调，按钮也不会画出来 */
  onTogglePin?: () => void
  /** 右键卡头：卡片菜单（折叠／只看／关闭其他…）。锚给菜单定位用 */
  onHeadMenu?: (anchor: DOMRect, trigger?: HTMLElement) => void
  onDragStart?: (e: DragEvent) => void
}

export interface DockSlotEls {
  root: HTMLElement
  head: HTMLElement
  titleEl: HTMLElement
  stack: HTMLElement
  /** 槽顶的 tab 条：每个 tab 是一叠卡片，切 tab 换的是下面的 stack */
  tabsEl: HTMLElement

  /**
   * 内侧边缘的宽度手柄（左槽在右缘、右槽在左缘）。
   *
   * 它是槽的**骨架**的一部分：由 `mountDockSlot` 与抬头/堆叠一起建，
   * 于是左右两槽的 DOM 形状天然对称（布局断言按直接子元素比对）。
   * 拖动行为由 `ui/dock-resize` 接线，槽在这里只负责「有这个节点」。
   */
  resizeEl: HTMLElement
  /**
   * 槽的开合开关：左槽固定住顶栏左区 `#dock-left-head`（不参与入口条排序，槽收起仍可达）；
   * 右槽住顶栏右端固定工具组 `#topbar-right-tools`（助手入口之后、系统安全区之前）。
   * 它仍归槽组件持有（图标/标签/点击都从这里绑），不是装配层直接找 DOM 的按钮。
   */
  toggleEl: HTMLButtonElement
}

export function dockSlotEls(root: HTMLElement): DockSlotEls {
  /*
   * 槽的抬头与开关都在顶栏/中心栏的贯通抬头里，按「槽 id + 后缀」取；
   * tab 条由这里建、组件自己收：装配层只把当前 tab 列表交给它画。
   */
  const head = document.getElementById(`${root.id}-head`) as HTMLElement | null
  const titleEl = head?.querySelector<HTMLElement>('.dock-title')
  const stack = root.querySelector<HTMLElement>(':scope > .dock-stack')
  const resizeEl = root.querySelector<HTMLElement>(':scope > .dock-resize')
  const toggleEl = document.getElementById(`${root.id}-collapse`) as HTMLButtonElement | null
  const tabsEl = root.querySelector<HTMLElement>(':scope > .dock-tabs') ?? document.createElement('div')
  if (!tabsEl.parentElement) {
    tabsEl.className = 'dock-tabs'
    root.insertBefore(tabsEl, stack)
  }

  if (!head || !titleEl || !stack || !resizeEl || !toggleEl)
    throw new Error('dock: incomplete slot skeleton (need topbar head / .dock-title / .dock-stack / .dock-resize / #dock-*-collapse)')
  return { root, head, titleEl, stack, tabsEl, resizeEl, toggleEl }
}

const ACTION_ATTR = 'data-dock-action'

/**
 * 卡片 DOM → 当前状态。按钮在创建时只绑一次，所以不能把回调捕获在闭包里
 * （下一帧状态就换了）；点击时按卡片的当前状态派发。
 */
const cardStates = new WeakMap<HTMLElement, DockCardState>()

/** 卡片外壳的唯一产地：窗口、派生卡都从这里建 */
export function buildDockCard(card: DockCard, state: DockCardState): HTMLElement {
  const el = document.createElement('div')
  el.className = 'dock-card'
  el.dataset.cardId = card.id
  el.hidden = card.hidden === true
  if (card.quietHead) el.dataset.quietHead = '1'

  const head = document.createElement('div')
  head.className = 'dock-card-head'
  head.draggable = card.draggable !== false
  head.addEventListener('dragstart', (e) => {
    // 头上的按钮各有各的动作；从按钮上起拖不算「拖这张卡」
    if ((e.target as HTMLElement).closest('button')) {
      e.preventDefault()
      return
    }
    cardStates.get(el)?.onDragStart?.(e)
  })

  // 把手标常驻：静置时它就是这条带的职能本身（可拖、可动手），没有字也不空
  head.appendChild(gripMark())
  // 常驻放在**左侧**（紧挨收起）：solo／关闭的 x 是跨卡对齐的（A24 的列不变量），
  // pin 插在右侧会把家具卡的这两颗推去别的列；插在左边，错位只发生在「卡状态」簇内。
  head.appendChild(collapseButton())
  if (card.pinnable) head.appendChild(pinButton())
  const title = document.createElement('span')
  title.className = 'dock-card-title ui-ellipsis ui-ellipsis-grow'
  title.textContent = card.title
  head.appendChild(title)
  if (card.count !== undefined) {
    const count = document.createElement('span')
    count.className = 'dock-card-count'
    count.textContent = card.count
    head.appendChild(count)
  }
  head.appendChild(soloButton())
  if (card.close) head.appendChild(actionButton({ label: 'lucide:x', ...card.close }))
  bindHeadToggle(head)

  const body = document.createElement('div')
  body.className = 'dock-card-body'
  body.appendChild(card.body)

  el.append(head, body)
  applyDockCardState(el, state)
  return el
}

/**
 * 就地同步已存在的卡壳：只换身体与可变字段，**不重建 header**。
 *
 * header 只依赖卡的身份与状态；身体里的视图状态（面、日期）变化不该让它闪一下。
 */
export function syncDockCard(el: HTMLElement, card: DockCard, state: DockCardState): void {
  el.dataset.cardId = card.id
  el.hidden = card.hidden === true
  if (card.quietHead) el.dataset.quietHead = '1'
  else delete el.dataset.quietHead
  const head = el.querySelector<HTMLElement>(':scope > .dock-card-head')
  if (head) head.draggable = card.draggable !== false
  const title = el.querySelector<HTMLElement>(':scope > .dock-card-head .dock-card-title')
  if (title && title.textContent !== card.title) title.textContent = card.title
  const oldCount = el.querySelector<HTMLElement>(':scope > .dock-card-head .dock-card-count')
  if (card.count !== undefined) {
    const count = oldCount ?? document.createElement('span')
    if (!oldCount) {
      count.className = 'dock-card-count'
      title?.insertAdjacentElement('afterend', count)
    }
    if (count.textContent !== card.count) count.textContent = card.count
  } else oldCount?.remove()
  const body = el.querySelector<HTMLElement>(':scope > .dock-card-body')
  // 已经是这一份就不动：把已挂着的节点先摘再挂，会丢掉 `:hover` 与进行中的过渡
  if (body) syncChildren(body, [card.body])
  applyDockCardState(el, state)
}

/**
 * 卡头的**点**与**右键**：左键头部空白（标题）＝折叠/展开，右键＝卡片菜单。
 *
 * 头上的按钮各有各的动作，点它们不算「点头」；拖动是 dragstart，与 click 互斥
 * （拖过的松手不触发 click）。两张来路不同的卡（build／decorate）共用这一份绑定。
 */
function bindHeadToggle(head: HTMLElement): void {
  if (head.dataset.headBound === '1') return
  head.dataset.headBound = '1'
  head.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return
    const card = head.closest<HTMLElement>('.dock-card')
    if (card) cardStates.get(card)?.onToggleCollapse()
  })
  head.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    const card = head.closest<HTMLElement>('.dock-card')
    if (card) cardStates.get(card)?.onHeadMenu?.(head.getBoundingClientRect(), head)
  })
}

/**
 * 给一张**已在文档里的**卡补 chrome（窗口卡由管理器自己建）。
 *
 * 幂等：重复调用不会加第二颗按钮；标题由它的主人写，这里不碰。
 */
export function decorateDockCard(el: HTMLElement, card: DockCard, state: DockCardState): void {
  el.dataset.cardId = card.id
  if (card.quietHead) el.dataset.quietHead = '1'
  let head = el.querySelector<HTMLElement>(':scope > .dock-card-head')
  if (!head) {
    head = document.createElement('div')
    head.className = 'dock-card-head'
    el.prepend(head)
  }
  // 顺序必须与 buildDockCard 同形（把手 → 折叠 → …）：卡头是跨卡对齐的家具，
  // 同一张卡从两条路径建出来却长两种样子，扫视时读作两张不同的卡
  if (!head.querySelector(':scope > .dock-card-grip')) head.prepend(gripMark())
  if (!head.querySelector(`[${ACTION_ATTR}="collapse"]`))
    head.querySelector(':scope > .dock-card-grip')!.after(collapseButton())
  if (!head.querySelector(`[${ACTION_ATTR}="solo"]`)) head.appendChild(soloButton())
  if (!head.querySelector(`[${ACTION_ATTR}="close"]`) && card.close) head.appendChild(actionButton({ label: 'lucide:x', ...card.close }))
  head.draggable = card.draggable !== false
  if (head.dataset.dragBound !== '1') {
    head.dataset.dragBound = '1'
    head.addEventListener('dragstart', (e) => {
      if ((e.target as HTMLElement).closest('button')) {
        e.preventDefault()
        return
      }
      cardStates.get(el)?.onDragStart?.(e)
    })
  }
  bindHeadToggle(head)
  applyDockCardState(el, state)
}

/* ------------------------------------------------------------ 卡片内部 */

/** 把手标：静息隐藏的拖拽提示（不是按钮——它没有自己的动作，整条头都是把手） */
function gripMark(): HTMLElement {
  const grip = document.createElement('span')
  grip.className = 'dock-card-grip'
  grip.setAttribute('aria-hidden', 'true')
  renderIcon(grip, 'lucide:grip-vertical', 'grip-vertical')
  return grip
}

/**
 * grip 的 1.2x 感应区（纯显示触发）：指针落在任一张卡 grip 周围 10% 内时给卡挂
 * `data-grip-near`，离开即摘。只切属性、不造命中节点——真实点击/拖动热区仍是卡头原尺寸，
 * 邻近空白右键继续由槽接收（伪元素扩感应区会改命中树并吞事件）。
 */
function bindGripSense(root: HTMLElement): void {
  let near: HTMLElement | null = null
  const clear = (): void => {
    if (!near) return
    delete near.dataset.gripNear
    near = null
  }
  root.addEventListener('pointermove', (e) => {
    let next: HTMLElement | null = null
    for (const card of root.querySelectorAll<HTMLElement>('.dock-card')) {
      if (card.hidden) continue
      const grip = card.querySelector<HTMLElement>(':scope > .dock-card-head > .dock-card-grip')
      if (!grip) continue
      const r = grip.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      const padX = r.width * 0.1
      const padY = r.height * 0.1
      if (e.clientX < r.left - padX || e.clientX > r.right + padX) continue
      if (e.clientY < r.top - padY || e.clientY > r.bottom + padY) continue
      next = card
      break
    }
    if (next === near) return
    clear()
    if (next) {
      next.dataset.gripNear = '1'
      near = next
    }
  })
  root.addEventListener('pointerleave', clear)
  root.addEventListener('scroll', clear, true)
}

function collapseButton(): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-btn dock-card-btn'
  btn.dataset.dockAction = 'collapse'
  btn.setAttribute('aria-expanded', 'true')
  btn.dataset.tip = t('ui.dock.collapseCard')
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    const card = btn.closest<HTMLElement>('.dock-card')
    if (card) cardStates.get(card)?.onToggleCollapse()
  })
  return btn
}

function soloButton(): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-btn dock-card-btn'
  btn.dataset.dockAction = 'solo'
  btn.setAttribute('aria-pressed', 'false')
  btn.dataset.tip = t('ui.dock.soloCard')
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    const card = btn.closest<HTMLElement>('.dock-card')
    if (card) cardStates.get(card)?.onToggleSolo()
  })
  return btn
}

/** 常驻开关：pin 了重启保留，没 pin 重启即清。视觉口径与关闭键一致（未 pin 低对比） */
function pinButton(): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-btn dock-card-btn'
  btn.dataset.dockAction = 'pin'
  btn.setAttribute('aria-pressed', 'false')
  renderIcon(btn, 'lucide:pin-off', 'pin')
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    const card = btn.closest<HTMLElement>('.dock-card')
    if (card) cardStates.get(card)?.onTogglePin?.()
  })
  return btn
}

function actionButton(a: DockCardAction): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'dock-btn dock-card-btn'
  if (a.label === 'lucide:x') btn.dataset.dockAction = 'close'
  renderIcon(btn, a.label, 'square')
  if (a.title) {
    btn.dataset.tip = a.title
    btn.setAttribute('aria-label', a.title)
  }
  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    a.onClick()
  })
  return btn
}

/**
 * 把状态画到卡上。**只改属性，不搬 DOM**（搬 contenteditable 会丢光标）。
 *
 * 收起与单卡是两件事：收起隐藏 body，单卡由槽层用 `data-solo` 过滤其它卡。
 */
export function applyDockCardState(el: HTMLElement, state: DockCardState): void {
  cardStates.set(el, state)
  if (state.collapsed) el.dataset.collapsed = '1'
  else delete el.dataset.collapsed

  const collapse = el.querySelector<HTMLButtonElement>(`:scope > .dock-card-head [${ACTION_ATTR}="collapse"]`)
  if (collapse) {
    collapse.setAttribute('aria-expanded', state.collapsed ? 'false' : 'true')
    collapse.dataset.tip = state.collapsed ? t('ui.dock.expandCard') : t('ui.dock.collapseCard')
    const icon = state.collapsed ? 'lucide:chevron-right' : 'lucide:chevron-down'
    if (collapse.dataset.icon !== icon) renderIcon(collapse, icon, 'chevron-down')
  }
  const solo = el.querySelector<HTMLButtonElement>(`:scope > .dock-card-head [${ACTION_ATTR}="solo"]`)
  if (solo) {
    solo.setAttribute('aria-pressed', state.solo ? 'true' : 'false')
    solo.dataset.tip = state.solo ? t('ui.dock.unsoloCard') : t('ui.dock.soloCard')
    const icon = state.solo ? 'lucide:minimize-2' : 'lucide:maximize-2'
    if (solo.dataset.icon !== icon) renderIcon(solo, icon, 'maximize-2')
  }
  const pin = el.querySelector<HTMLButtonElement>(`:scope > .dock-card-head [${ACTION_ATTR}="pin"]`)
  if (pin) {
    pin.setAttribute('aria-pressed', state.pinned ? 'true' : 'false')
    pin.dataset.tip = state.pinned ? t('ui.dock.unpinCard') : t('ui.dock.pinCard')
    const icon = state.pinned ? 'lucide:pin' : 'lucide:pin-off'
    if (pin.dataset.icon !== icon) renderIcon(pin, icon, 'pin')
  }
}

/* ------------------------------------------------------------ 槽的排布 */

export interface DockCardEntry {
  id: string
  el: HTMLElement
  /** 小卡不参与折叠/单卡；缺省按大卡处理 */
  size?: 'small' | 'large'
}

/**
 * 按 entries 的顺序排一个槽。
 *
 * ⚠️ **只移动顺序真的变了的节点**：`appendChild` 对已在文档里的节点是移动，
 *    移动一个正在编辑的 contenteditable 会丢焦点与光标（每敲一个字跳一次）。
 *    这里按位置逐个比对，原位不动。
 * ⚠️ **隐藏的卡仍是 entry**：位置是布局，可用性是内容。从 DOM 里摘掉它，
 *    后面所有卡都会往上跳；导航时「日历」一会出现一会消失，卡就会闪。
 */
export function renderDockStack(
  stack: HTMLElement,
  entries: DockCardEntry[],
  empty: string | HTMLElement,
  soloId: string | null,
): void {
  // 「卡片为空」＝没有任何可见卡（0 张或全部 hidden）：唯一判据，槽内空态/启动器同用这一份
  const isEmpty = entries.every((e) => e.el.hidden)
  let emptyEl: HTMLElement | null = null
  if (isEmpty) {
    if (typeof empty === 'string') {
      emptyEl = stack.querySelector<HTMLElement>(':scope > .dock-empty') ?? cardNote(empty)
      emptyEl.textContent = empty
    } else emptyEl = empty
  }
  // 空态节点也进同一次对账：原位不动，launcher 持有焦点/悬停时重画不会摘挂丢焦点
  const desired = entries.map((e) => e.el)
  if (emptyEl) desired.push(emptyEl)
  // 原位不动、变序才搬、场外退场——对账原语的本职（见 `chrome/reconcile.ts`）；
  // 搬正在编辑的 contenteditable 会丢焦点，逐位比对保证没变的卡一个都不摘
  syncChildren(stack, desired)
  if (isEmpty) stack.dataset.empty = '1'
  else delete stack.dataset.empty

  // 单卡：目标必须**可见的大卡**才生效；小卡没有单卡，目标不可见时照常显示其它卡（不留空槽）
  const target = soloId
    ? entries.find((e) => e.id === soloId && !e.el.hidden && (e.size ?? 'large') === 'large')
    : undefined
  if (target) stack.dataset.solo = '1'
  else delete stack.dataset.solo
  for (const e of entries) {
    if (target && e === target) e.el.dataset.soloCard = '1'
    else delete e.el.dataset.soloCard
  }
}

/**
 * 装一个槽：取它的 DOM、写名字、绑按钮。
 *
 * **组件自持 DOM**：按钮组虽已上收到贯通顶栏，仍只有这里知道它的标题与收起按钮，
 * 装配层不再 `getElementById`。槽节点自己只留内容与宽度手柄。
 */
export function mountDockSlot(
  root: HTMLElement,
  opts: {
    side: 'left' | 'right'
    title: string
    resizeLabel: string
    onCollapse: () => void
  },
): DockSlotEls {
  const els = dockSlotEls(root)
  bindGripSense(root)
  els.titleEl.textContent = opts.title
  els.toggleEl.dataset.side = opts.side
  els.toggleEl.setAttribute('aria-controls', root.id)
  els.toggleEl.addEventListener('click', opts.onCollapse)
  paintSlotToggle(opts.side, slotOpen(opts.side))
  // 手柄的**位置**（哪条边）由 side 决定，不在装配层写内联样式
  els.resizeEl.dataset.resizeSide = opts.side
  els.resizeEl.setAttribute('role', 'separator')
  els.resizeEl.setAttribute('aria-orientation', 'vertical')
  els.resizeEl.dataset.tip = opts.resizeLabel
  return els
}

/**
 * 槽开关用应用自绘的圆角窗框字形（与顶栏 Lucide 图标同一网格/线宽/尺寸）：
 * 开着＝槽侧一根较粗的圆头实心竖条（面板在场），收着＝同外框、同位置一根细竖线
 * （槽收起仍留侧栏暗示，不留空框）；左右镜像竖条位置，不画箭头。
 * 位置由按钮所在区与 aria-label 说明。
 */
function slotToggleIcon(side: 'left' | 'right', open: boolean): ChromeIconRef {
  if (side === 'left') return open ? 'qua:dock-left-open' : 'qua:dock-left-closed'
  return open ? 'qua:dock-right-open' : 'qua:dock-right-closed'
}

/** 槽此刻开还是收：读 `body[data-dock-*]`（`applyDockVisibility` 是唯一写点） */
function slotOpen(side: 'left' | 'right'): boolean {
  const v = side === 'left' ? document.body.dataset.dockLeft : document.body.dataset.dockRight
  return v !== 'closed'
}

function slotToggleLabel(side: 'left' | 'right', open: boolean): string {
  if (side === 'left') return t(open ? 'ui.dock.hideLeft' : 'ui.dock.showLeft')
  return t(open ? 'ui.dock.hideRight' : 'ui.dock.showRight')
}

/** 按钮的四格状态一笔写齐：图标、aria-expanded/data-state、tooltip 与 aria-label 同源 */
function paintSlotToggle(side: 'left' | 'right', open: boolean): void {
  const btn = document.getElementById(`${side === 'left' ? 'dock-left' : 'dock-right'}-collapse`) as HTMLButtonElement | null
  if (!btn) return
  btn.dataset.state = open ? 'open' : 'closed'
  btn.setAttribute('aria-expanded', open ? 'true' : 'false')
  const label = slotToggleLabel(side, open)
  btn.dataset.tip = label
  btn.setAttribute('aria-label', label)
  const icon = slotToggleIcon(side, open)
  if (btn.dataset.icon !== icon) renderChromeIcon(btn, icon)
}

/**
 * 槽的开关：把状态写到 `body[data-dock-*]`（样式按它取值，JS 不碰宽度数值），
 * 并让左右槽的开关图标与标签跟着翻面（左槽在顶栏左区，右槽在第一行顶栏右端）。
 */
export function applyDockVisibility(open: { left: boolean; right: boolean }): void {
  document.body.dataset.dockLeft = open.left ? 'open' : 'closed'
  document.body.dataset.dockRight = open.right ? 'open' : 'closed'
  paintSlotToggle('left', open.left)
  paintSlotToggle('right', open.right)
}

/** 压缩区间起点：CSS 的 `@media (max-width: 839px)` 必须与它一致 */
export const DOCK_COMPACT_WIDTH = 840

/**
 * 把用户拖过的宽度写进 `#app` 的 inline 变量。
 *
 * 为什么不是无条件写：CSS 里槽宽已经有三个来源（token 默认 / 关闭归零 / 压缩区间锁下限）。
 * inline 变量的优先级高于全部三条，一旦常驻就会让「关槽不塌列」和「窄窗压缩」失效。
 * ⇒ 只在**开着且不在压缩区间**时写，其余情况 `removeProperty` 把决定权交回 CSS。
 *
 * ⚠️ 宽度数值走 `CSS.px()` 转字符串：TS 里直接拼 `'px'` 字面量会被门禁拦下。
 */
export function applyDockWidth(
  root: HTMLElement,
  side: 'left' | 'right',
  width: number | null,
  open: boolean,
): void {
  const prop = `--dock-${side}-w`
  if (!open || width === null || window.innerWidth < DOCK_COMPACT_WIDTH) {
    root.style.removeProperty(prop)
    return
  }
  root.style.setProperty(prop, CSS.px(width).toString())
}
