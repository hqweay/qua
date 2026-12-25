/**
 * **在编辑器里写卡**：记号换箭头、划选挖空、点箭头换方向。
 *
 * 判据全在 `core/cards`；这里只管时机、撤销分组和光标。
 */
import { canWriteText, isLabelLine, locate, styleOf, type Block } from '../../core/index.ts'
import { cardArrowOf, cardSidesOf } from '../../core/cards/card.ts'
import { cardMarkerAt, cardMarkerOnEnter, clozeIdsOf, mergeClozes, toggleCloze, withArrow } from '../../core/cards/marker.ts'
import { clozeOf, isBlankContent, nextCardDir, plainLen, removeRunById, runAtCell, sliceRuns, spliceRuns } from '../../core/model/runs.ts'
import type { BlockEditor } from './editor.ts'
import { outsidePosOf, runBoxAtCell } from './mark-caret.ts'

/** 这一行能不能当题目：正文可写，且不是分割线这类标签行 */
export function canBeCard(b: Block): boolean {
  return canWriteText(b) && !isLabelLine(b)
}

function hostOf(ed: BlockEditor, id: string): Block | null {
  const b = ed.store.find(id) ?? locate(ed.doc, id)?.block
  return b && canBeCard(b) ? b : null
}

/** 光标刚好停在一处挖空的右边 ⇒ 挪到包装外面，接下来写的字不进答案 */
function leaveCloze(ed: BlockEditor, id: string, off: number): void {
  const b = ed.store.find(id)
  const tx = ed.txEl(id)
  const left = b ? runAtCell(b.content, off - 1) : null
  if (!tx || !left || clozeOf(left) === undefined) return
  const box = runBoxAtCell(tx, off - 1)
  if (box) ed.placeCaretDom(outsidePosOf(tx, box, 'right'))
}

/**
 * 光标前收成记号就换掉。
 *
 * 分两笔撤销：先照原样把字写下，再换成箭头。按一次 Ctrl+Z 看到的是自己打的 `>>`，
 * 真想写这两个字的人不会被卡住。
 *
 * @param typed 还没进正文的那一笔；输入法已经把字写进去了就给空串
 */
export function tryCardMarker(ed: BlockEditor, typed: string): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff !== s.hOff) return false
  const b = hostOf(ed, s.aBlock)
  if (!b) return false
  const off = s.aOff + typed.length
  const raw = typed === '' ? b.content : spliceRuns(b.content, s.aOff, s.aOff, typed)
  const hit = cardMarkerAt(raw, off)
  if (!hit) return false
  if (typed !== '') {
    ed.beginUndoEntry()
    ed.commitContent(b.id, raw, 'insert', off)
  }
  ed.beginUndoEntry()
  ed.commitContent(b.id, hit.content, 'other', hit.caret)
  leaveCloze(ed, b.id, hit.caret)
  ed.triggers.emitTrigger(b.id)
  return true
}

/**
 * 在箭头后面按回车：答案还没写，这一下就是「答案写在下面」，直接开一个下级。
 *
 * 标题除外——它的答案是后面的平级行，照常往下拆就对。
 */
export function cardEnter(ed: BlockEditor, id: string, offset: number): boolean {
  const b = hostOf(ed, id)
  if (!b || offset !== plainLen(b.content)) return false
  const hit = cardMarkerOnEnter(b.content)
  if (hit) {
    ed.beginUndoEntry()
    ed.commitContent(id, hit.content, 'other', hit.caret)
  }
  const sides = cardSidesOf(hit?.content ?? b.content)
  if (!sides || !isBlankContent(sides.right) || styleOf(b) === 'h') return false
  return ed.insert.insertChild(id) !== null
}

/** 选中一段字再按 `{`：把它挖空，不是替换掉。代码里的花括号就是花括号 */
export function braceCloze(ed: BlockEditor): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff === s.hOff) return false
  const b = hostOf(ed, s.aBlock)
  if (!b) return false
  const picked = sliceRuns(b.content, Math.min(s.aOff, s.hOff), Math.max(s.aOff, s.hOff))
  return picked.every((r) => r.t !== 'text' || r.marks?.code !== true) && clozeSelection(ed)
}

/** 菜单与斜杠的「做成闪卡」：行尾补一枚箭头，光标停在它后面等着写答案 */
export function makeCard(ed: BlockEditor, id: string): boolean {
  const b = hostOf(ed, id)
  if (!b) return false
  const end = plainLen(b.content)
  const next = withArrow(b.content, end, end)
  if (!next) return false
  ed.beginUndoEntry()
  ed.commitContent(id, next.content, 'other', next.caret)
  return true
}

export function unmakeCard(ed: BlockEditor, id: string): boolean {
  const b = hostOf(ed, id)
  const arrow = b ? cardArrowOf(b.content) : undefined
  if (!b || !arrow) return false
  ed.beginUndoEntry()
  ed.commitContent(id, removeRunById(b.content, arrow.id), 'other')
  return true
}

/** 划选挖空；选中的已经是答案就取消 */
export function clozeSelection(ed: BlockEditor): boolean {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff === s.hOff) return false
  const b = hostOf(ed, s.aBlock)
  const next = b ? toggleCloze(b.content, Math.min(s.aOff, s.hOff), Math.max(s.aOff, s.hOff)) : null
  if (!b || !next) return false
  const end = Math.max(s.aOff, s.hOff)
  ed.beginUndoEntry()
  ed.commitContent(b.id, next, 'mark', end)
  leaveCloze(ed, b.id, end)
  return true
}

/** 选中的这一段碰到了哪几处挖空 */
export function selectedClozes(ed: BlockEditor): string[] {
  const s = ed.sel
  if (!s || s.aBlock !== s.hBlock || s.aOff === s.hOff) return []
  const b = ed.store.find(s.aBlock)
  return b ? clozeIdsOf(sliceRuns(b.content, Math.min(s.aOff, s.hOff), Math.max(s.aOff, s.hOff))) : []
}

export function mergeSelected(ed: BlockEditor): boolean {
  const id = ed.sel?.aBlock
  const b = id === undefined ? null : hostOf(ed, id)
  const next = b ? mergeClozes(b.content, selectedClozes(ed)) : null
  if (!b || !next) return false
  ed.beginUndoEntry()
  ed.commitContent(b.id, next, 'mark')
  return true
}

/** 挖空的编号：一行里不止一处、或几处合成一张时才标，同号就是同一张卡 */
export function numberClozes(tx: HTMLElement): void {
  const all = [...tx.querySelectorAll<HTMLElement>('.cloze')]
  const ids = [...new Set(all.map((c) => c.dataset.cloze))]
  all.forEach((c, i) => {
    // 同一处里格式不同会分成几段，只在最后一段后面标
    const last = all[i + 1]?.dataset.cloze !== c.dataset.cloze || c.nextSibling !== all[i + 1]
    const n = all.length > 1 && last && (ids.length > 1 || all.length > 1) ? String(ids.indexOf(c.dataset.cloze) + 1) : undefined
    if (n === undefined) delete c.dataset.n
    else c.dataset.n = n
  })
}

/** 点一下箭头：→ ← ↔ 轮着换 */
export function cycleArrow(ed: BlockEditor, runId: string): boolean {
  const hit = ed.findRun(runId)
  if (!hit || hit.run.t !== 'card') return false
  const dir = nextCardDir(hit.run.dir)
  ed.beginUndoEntry()
  ed.commitContent(hit.block.id, hit.block.content.map((r) => (r.t === 'card' && r.id === runId ? { ...r, dir } : r)), 'other')
  return true
}
