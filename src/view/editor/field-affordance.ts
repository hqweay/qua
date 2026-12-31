/**
 * 字段入口的**唯一产地**：块标签 chip 的三角 ＋ 行内实例的字段手柄。
 *
 * 为什么单独成文件：这三种露面（正文行、卡片、表格标签列）原本各画各的——
 * 正文行有三角与手柄，卡片/表格的 chip 是裸的、投影里的实例没有手柄，
 * 于是「同一枚标签在不同面能做的事不一样」。把 DOM 形状与点击判据收在这里，
 * 三个面共用同一份，改一处就不会漏另外两处。
 *
 * 判据（承 `agent-inline-affordance-budget`）：
 *   · chip 是 0-cell 装饰，三角可以常驻；实例是 1-cell 原子，手柄复用已有的图标槽；
 *   · 只有目标**声明了字段**才有 body 可披露，空字段仍算（要去填），没声明不算；
 *   · 入口带自己的 `data-*`，点击分派排在 `data-ref-to` 导航之前——
 *     「就地改字段」和「去目标」是两件事，不能合成一次点击。
 */
import { declaredFieldIds, prop, COLOR_PROP, ICON_PROP, type Block } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { TagAction } from '../../core/automation/tag-actions.ts'
import { createIcon, renderIcon } from '../icons.ts'
import { hasTagPayload, setDragTag } from '../dnd.ts'
import { makeTagChipEl } from './run-dom.ts'
import { isTagFieldsOpen } from './tag-fields-open.ts'

/** 块标签 chip 的字段三角：0-cell、常驻、内部独立命中区 */
export function makeTagFieldsCaret(hostId: string, tagId: string, label: string): HTMLElement {
  const caret = document.createElement('span')
  caret.className = 'tag-chip-caret'
  caret.contentEditable = 'false'
  caret.draggable = false
  caret.dataset.tagFieldsFor = hostId
  caret.dataset.tagFieldsTag = tagId
  caret.dataset.tip = t('ui.chip.fieldsTitle', { label })
  // 卡片开着时宿主行可能刚被重画（写值就会）；三角是重建的，开合朝向按渲染输入补回来
  if (isTagFieldsOpen(hostId, tagId)) caret.setAttribute('aria-expanded', 'true')
  renderIcon(caret, 'lucide:chevron-right', 'chevron-right', 'sm')
  // 按下不挪光标、不起拖；click 冒到容器走 tagFields 分支（chip 本体仍走导航）
  caret.addEventListener('mousedown', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  caret.addEventListener('dragstart', (e) => e.preventDefault())
  return caret
}

/**
 * 一枚块标签 chip 该不该带三角：目标标签声明了字段才有 body 可披露。
 * 三个面（正文行 / 卡片 / 表格）共吃这一条，别各自判。
 */
export function tagHasFields(tag: Block): boolean {
  return declaredFieldIds(tag).length > 0
}

/** chip 上色也收在这里：三个面同一条口径（配了色染，没配维持 accent） */
export function tagChipColor(tag: Block): string | undefined {
  return prop<string>(tag, COLOR_PROP)
}

/** chip 自定义图标：只取显式 `_icon`（不回落默认 hash，避免块标签 chip 带默认 `#`） */
export function tagChipIcon(tag: Block): string | undefined {
  const icon = prop<string>(tag, ICON_PROP)?.trim()
  return icon ? icon : undefined
}

/**
 * 三个面共用的**一枚标签 chip**：（有字段时）展开三角 →（有显式图标时）自定义图标 → 名称。
 *
 * 为什么连 chip 本身也收进来：正文行 / 卡片 / 表格此前各调一次 `makeTagChipEl`，
 * 只有正文行记得加三角 ⇒ 同一枚标签在卡片里就少了入口。现在它们只调这一个函数，
 * 三槽顺序与存在性不再由调用方各自记住。
 */
export function makeTaggedChip(hostId: string, tag: Block, name: string): HTMLElement {
  const chip = makeTagChipEl(tag.id, name, tagChipColor(tag), tagChipIcon(tag))
  if (tagHasFields(tag)) chip.prepend(makeTagFieldsCaret(hostId, tag.id, name))
  return chip
}

export interface TagActionControls {
  forBlock(block: Block): readonly TagAction[]
  run(hostId: string, action: TagAction): void
  menu?(hostId: string, tagId: string, el: HTMLElement, rect: DOMRect): void
}

/** 按钮与 chip 平级。嵌入 chip 会把按键、拖拽和右键交给标签导航。 */
export function withTagActions(block: Block, chips: HTMLElement[], controls?: TagActionControls): HTMLElement[] {
  if (!controls || !chips.length) return chips
  const actions = controls.forBlock(block)
  if (!actions.length) return chips
  const nodes: HTMLElement[] = []
  for (const chip of chips) {
    nodes.push(chip)
    const action = actions.find((item) => item.tagId === chip.dataset.tagId)
    if (!action) continue
    const tag = chip.querySelector('.tag-chip-label')?.textContent ?? ''
    const tip = t('ui.chip.runTagAction', { tag, action: action.title })
    const prev = chip.nextElementSibling
    if (
      prev instanceof HTMLButtonElement &&
      prev.dataset.tagAction === action.tagId &&
      prev.dataset.recipeId === action.recipeId &&
      prev.dataset.automationId === action.automationId &&
      prev.dataset.tip === tip
    ) {
      nodes.push(prev)
      continue
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'tag-action'
    button.dataset.tagAction = action.tagId
    button.dataset.recipeId = action.recipeId
    if (action.automationId) button.dataset.automationId = action.automationId
    button.dataset.tip = tip
    button.setAttribute('aria-label', tip)
    const label = document.createElement('span')
    label.className = 'ui-ellipsis'
    label.textContent = action.title
    button.append(createIcon('sparkles', 'sm'), label)
    button.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    button.addEventListener('click', (e) => {
      e.stopPropagation()
      controls.run(block.id, action)
    })
    nodes.push(button)
  }
  return nodes
}

/**
 * 让一枚块标签 chip 成为**拖源**：载荷只有标签身份，宿主块 id 留在悬停记忆里
 * （同宿主重排与跨块挂标签靠它分派）。起拖期间的压暗靠 `data-dragging` 成对维护。
 *
 * 需要重排回位这类额外行为的调用方在自己的 dragstart/dragend 上接，不另写一份载荷。
 */
export function wireTagChipDrag(chip: HTMLElement, hostId: string, tagId: string, label: string): void {
  chip.draggable = true
  chip.addEventListener('dragstart', (e) => {
    chip.dataset.dragging = '1'
    setDragTag(e.dataTransfer, tagId, hostId, label)
  })
  chip.addEventListener('dragend', () => {
    delete chip.dataset.dragging
  })
}

/**
 * 同宿主标签重排：起拖记位、悬停按中点预览、落下按 DOM 序交回调，取消按起拖位还原。
 *
 * 顺序是数据（块标借形/借色取第一个），不是装饰。`wireTagChipDrag` 仍负责拖源载荷；
 * 只有同宿主 ≥2 枚且给了回调时才接这里的重排落点。
 *
 * @returns 给每枚 chip 接上 dragstart/dragend/dragover 的函数
 */
export function wireTagReorderSlot(opts: {
  host: HTMLElement
  chipSelector: string
  /** 按 DOM 序读这一槽的标签 id；读不全（集合不一致）⇒ null，整笔拒绝 */
  orderOf: () => string[] | null
  onReorder: (order: string[]) => void
  accepts?: (dt: DataTransfer | null) => boolean
}): (chip: HTMLElement) => void {
  const { host, chipSelector, accepts = hasTagPayload } = opts
  const draggingOf = (): HTMLElement | null => host.querySelector<HTMLElement>(`${chipSelector}[data-dragging]`)
  const actionOf = (chip: HTMLElement) => chip.nextElementSibling?.matches('[data-tag-action]') ? chip.nextElementSibling : null
  const afterChip = (chip: HTMLElement) => (actionOf(chip) ?? chip).nextSibling
  const moveBefore = (chip: HTMLElement, before: Node | null): void => {
    if (chip === before || chip.parentNode !== host || (before && before.parentNode !== host)) return
    const action = actionOf(chip)
    host.insertBefore(chip, before)
    if (action) host.insertBefore(action, before)
  }
  // 预览挪的是被拖节点本身；取消（Esc／落到外面）没有重画来收口 ⇒ dragend 时按起拖位还原
  let homeChip: HTMLElement | null = null
  let homeNext: Node | null = null
  let landed = false

  host.addEventListener('dragover', (e) => {
    e.preventDefault()
    // 拖的是本槽的 chip 才由重排接管；外来的标签拖过本槽时放行给容器落点（跨块挂标签）
    if (draggingOf()) e.stopPropagation()
  })
  host.addEventListener('drop', (e) => {
    if (!accepts(e.dataTransfer)) return
    // 不是本槽在拖（外来标签落到本槽上）⇒ 不接、不拦，冒泡给容器落点挂标签
    if (!draggingOf()) return
    e.preventDefault()
    e.stopPropagation()
    landed = true
    const order = opts.orderOf()
    if (order !== null) opts.onReorder(order)
  })

  return (chip) => {
    chip.addEventListener('dragstart', () => {
      homeChip = chip
      homeNext = afterChip(chip)
      landed = false
    })
    chip.addEventListener('dragend', () => {
      if (!landed && homeChip === chip) moveBefore(chip, homeNext)
      if (homeChip === chip) homeChip = null
    })
    chip.addEventListener('dragover', (e) => {
      if (!accepts(e.dataTransfer)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      const dragging = draggingOf()
      if (!dragging) return
      // 同宿主重排在进行 ⇒ 内层接管这段悬停：不往上冒给容器级跨块落点
      //（冒上去 accept 按 dropZone 改写后的行判，指针在行下区时会把子块当落点）
      e.stopPropagation()
      if (dragging === chip) return
      const mid = chip.getBoundingClientRect().left + chip.offsetWidth / 2
      moveBefore(dragging, e.clientX < mid ? chip : afterChip(chip))
    })
  }
}

/** 字段入口命中后交给谁；三个面装配时各自注入同一组回调 */
export interface FieldAffordanceHandlers {
  onRefFields?: (runId: string, el: HTMLElement) => void
  onTagFields?: (hostId: string, tagId: string, el: HTMLElement) => void
}

/**
 * 从点击路径里找字段入口，**排在 `data-ref-to` 导航之前**。
 *
 * 入参可以是 `composedPath()`（重渲染把目标摘掉后仍拿得到原路径），也可以是一个
 * `target`（卡片/表格那一层没有事件对象，只有委托给你的 target）——两种都接住。
 * 命中返回 true，调用方 `preventDefault` 并结束这一轮，不再走导航。
 */
export function routeFieldAffordance(
  from: EventTarget | readonly EventTarget[],
  handlers: FieldAffordanceHandlers,
): boolean {
  const path: readonly EventTarget[] = Array.isArray(from)
    ? from
    : (() => {
        const out: EventTarget[] = []
        for (let n: Node | null = from as Node; n; n = n.parentNode) out.push(n)
        return out
      })()
  const el = (n: EventTarget): n is HTMLElement => n instanceof HTMLElement
  // 手柄在实例原子内部，三角在 chip 内部：两者都是「独立命中区」，先认它们再认本体导航
  const handle = path.find((n) => el(n) && n.dataset.refFields !== undefined)
  if (handle && el(handle) && handle.dataset.refFields) {
    handlers.onRefFields?.(handle.dataset.refFields, handle)
    return true
  }
  const caret = path.find((n) => el(n) && n.dataset.tagFieldsFor !== undefined)
  if (caret && el(caret) && caret.dataset.tagFieldsFor && caret.dataset.tagFieldsTag) {
    handlers.onTagFields?.(caret.dataset.tagFieldsFor, caret.dataset.tagFieldsTag, caret)
    return true
  }
  return false
}
