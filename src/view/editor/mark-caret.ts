/**
 * **格式段边界上的「打字侧」**：同一个格式键把光标在格式段里侧／外侧之间切换。
 *
 * 这是「粗体末尾接着敲的字仍是粗体」的**显式出口**，不是默认行为的改动——格式粘性
 * 仍是浏览器原生语义（marks 是 run 的属性，打字继承邻位那一格）。本文件只回答两件事：
 *
 *   1. **读数**：光标此刻在格式里还是外（`caretInMark`）；
 *   2. **落点**：同一模型偏移的「外侧」与「内侧」各是哪个 DOM 位置
 *      （`outsidePosOf`／`insidePosOf`）。
 *
 * 为什么要把光标真的移出去，而不是记一个「下一笔不带格式」的标志：输入法组合、
 * 粘贴、撤销合并都走原生 DOM 写入；能在**原生打字路径**上成立的只有「插入点本身
 * 在包装之外」。行缘零宽锚（`makeCaretAnchor`）已经是既有站位件，读路径三处
 * （`nodeLen`／`offsetIn`／`readRuns`）都认它——复用它，不发明第二个不可见节点。
 *
 * 判据只认**格式段的边界**：两侧同态（段中间）不猜。外侧落点优先用真实的相邻文本
 * 节点（打字走原生、IME 安全）；没有可站文本时才插一枚锚。
 */
import type { ColorMarkValue, MarkKind, Marks } from '../../core/model/runs.ts'
import { makeCaretAnchor, wrapMarks } from './block-dom.ts'
import { isTagChip, markOfEl, nodeLen } from './dom-text.ts'

export interface DomPos {
  node: Node
  off: number
}

/** 格式段在哪一端：`left` ＝ 光标在段首之前，`right` ＝ 光标在段尾之后。 */
export type MarkEdge = 'left' | 'right'

/**
 * 光标此刻是不是落在这一格格式的**里侧**。
 *
 * `null` ＝ 判不出来（选区锚在元素边界上，不是文本节点）：调用方按「里侧」处理，
 * 即「同一个格式键先把用户送出去」——那是这个手势唯一有意义的默认方向。
 */
export function caretInMark(tx: HTMLElement, key: MarkKind, v: true | ColorMarkValue): boolean | null {
  const n = caretText(tx)
  return n ? marksAround(n, tx)[key] === v : null
}

/** 光标此刻是不是落在**任意**一格格式里（`⌘⇧M` 清格式的读数）。 */
export function caretInAnyMark(tx: HTMLElement): boolean | null {
  const n = caretText(tx)
  return n ? Object.keys(marksAround(n, tx)).length > 0 : null
}

/** 光标所在的可写文本节点；没有（选区在元素边界／不在本块）⇒ `null`（未知）。 */
function caretText(tx: HTMLElement): Text | null {
  const s = document.getSelection()
  if (!s || s.rangeCount === 0 || !s.isCollapsed) return null
  const n = s.anchorNode
  if (!n || !tx.contains(n) || n.nodeType !== Node.TEXT_NODE) return null
  return n as Text
}

/**
 * `.tx` 的直接子节点里，第 `cell` 格（plain 偏移）落在哪一个 run 盒上。
 *
 * 一个 run 在 `.tx` 里是**一个直接子节点**（`fillBlockText` 逐 run 包装），所以
 * 「第几格 → 哪个盒」一次浅扫就够，不必按标记类名反找。零长的站位件与标签 chip
 * 都不占格（与 `nodeLen` 同一口径）。
 */
export function runBoxAtCell(tx: HTMLElement, cell: number): ChildNode | null {
  let acc = 0
  for (const n of Array.from(tx.childNodes)) {
    if (isTagChip(n)) continue
    const len = nodeLen(n)
    if (len === 0) continue
    if (cell < acc + len) return n
    acc += len
  }
  return null
}

/** 格式段里侧的 DOM 落点：段首＝盒内第一个文本位，段尾＝盒内最后一个文本位。 */
export function insidePosOf(box: Node, edge: MarkEdge): DomPos | null {
  const text = textIn(box, edge === 'right' ? 'last' : 'first')
  if (!text) return null
  return { node: text, off: edge === 'right' ? (text.textContent ?? '').length : 0 }
}

/**
 * 格式段外侧的 DOM 落点（同一模型偏移的另一侧）。
 *
 * ⚠️ **必须自己插一枚零宽锚，而且光标要落在锚里那个零宽空格之后**。两个都踩过：
 *   · 把光标放到相邻文本节点的**起点**（`(text, 0)`）看着像「段外」，但 Chrome 在
 *     内联元素与文本的边界上会把插入归到**前一个内联元素**里——下一笔又进了格式段
 *     （实测：`<strong>欢迎Z</strong>|使用相` 打 X 得到 `欢迎ZX`）；
 *   · 落在锚的起点（`(zwsp, 0)`)同样会被归到前面那段包装里。
 * 零宽锚自身是一个**独立文本节点**，光标站在它里面（空格之后）时，插入只能落在它
 * 自己身上——这正是「格式之外」在原生 DOM 里唯一稳定的写法。锚的读路径三处都把
 * 那个零宽空格扣掉，模型里不会多出一个字符。
 */
export function outsidePosOf(tx: HTMLElement, box: ChildNode, edge: MarkEdge): DomPos {
  if (edge === 'right') {
    const next = box.nextSibling
    if (next) return anchorBetween(tx, next)
    const anchor = makeCaretAnchor()
    tx.appendChild(anchor)
    return anchorPos(anchor)
  }
  // 段首外侧：插在盒前（有前邻就是「前邻与盒之间」），同样站进锚里
  const anchor = makeCaretAnchor()
  tx.insertBefore(anchor, box)
  return anchorPos(anchor)
}

/**
 * **带上「接下来这一笔该带哪些格式」的落地站位**（打字属性）。
 *
 * 退出某一轴时，下一笔要保留这段的**其余**格式（粗体＋高亮上退出高亮 ⇒ 仍粗）。
 * 嵌套包装表达不了任意子集（退外层轴时内层包装随之一起结束），所以这里不复用原
 * 包装，而是按**目标 marks** 现造一份零宽站位：`wrapMarks` 是渲染 run 用的同一支
 * 包装器（同一套嵌套序与值轴样式），打字进去的 run 读回来就带着这份格式。
 * 目标 marks 为空 ⇒ 退到整盒外侧（与 `outsidePosOf` 同义）。
 *
 * 站位件挂在 `.tx` 层、贴在被退的 run 盒前/后：它不继承盒子自己的任何格式，
 * 只带显式给出的那一份；这就是「同一偏移站在另一侧」的完整状态。
 */
export function axisSlotPos(tx: HTMLElement, box: ChildNode, marks: Marks, edge: MarkEdge): DomPos {
  if (Object.keys(marks).length === 0) return outsidePosOf(tx, box, edge)
  const node = wrapMarks(makeCaretAnchor(), marks)
  tx.insertBefore(node, edge === 'right' ? box.nextSibling : box)
  return anchorPos(node)
}

/** 节点及其祖先上累积的格式（到 `.tx` 为止）。 */
function marksAround(node: Node, tx: HTMLElement): Marks {
  let out: Marks = {}
  for (let el = node.parentElement; el && el !== tx; el = el.parentElement) {
    out = { ...markOfEl(el), ...out }
  }
  return out
}

/**
 * 盒子里**可落光标的**文本节点：原子（`data-atom-id`）里的显示名与标签 chip 不是正文，
 * 落进去就等于落在不可编辑子树上（打字会被 Chrome 静默丢掉）。
 */
function textIn(n: Node, edge: 'first' | 'last'): Text | null {
  if (n.nodeType === Node.TEXT_NODE) return n as Text
  if (n.nodeType !== Node.ELEMENT_NODE) return null
  const el = n as HTMLElement
  if (el.dataset.atomId || isTagChip(el)) return null
  const kids = Array.from(el.childNodes)
  if (edge === 'first') {
    for (const c of kids) {
      const t = textIn(c, edge)
      if (t) return t
    }
    return null
  }
  for (let i = kids.length - 1; i >= 0; i--) {
    const t = textIn(kids[i]!, edge)
    if (t) return t
  }
  return null
}

/** 在 `before` 之前插一枚零宽锚并返回它。 */
function anchorBetween(tx: HTMLElement, before: Node): DomPos {
  const anchor = makeCaretAnchor()
  tx.insertBefore(anchor, before)
  return anchorPos(anchor)
}

/** 光标站进锚里、且在零宽空格**之后**（见 `outsidePosOf` 的实测）。 */
function anchorPos(anchor: Node): DomPos {
  const text = textIn(anchor, 'first')
  return text ? { node: text, off: 1 } : { node: anchor, off: 0 }
}
