/**
 * 拖行时的**一整屏**：正文的行与它里面每一处镜像的行，按画面次序排成同一列。
 *
 * 镜像的身体是另一台编辑器，可用户看到的是连着的一列。让位、找缝、定层级都按这一列算，
 * 只在最后一步问「这条缝归哪台编辑器写」；按编辑器各算各的，一跨过镜像的边就对不上。
 */
import type { BlockEditor } from './editor.ts'

/** 结构写在哪台编辑器的哪一块上 */
export interface StageSpot {
  ed: BlockEditor
  id: string
}

export interface StageRow extends StageSpot {
  /** 画面上的层级（镜像里的行加上宿主行那几层） */
  depth: number
  /** 可见次序；镜像里的行是小数，夹在宿主行与下一行之间：镜像挂上、摘下都不影响别的行 */
  pos: number
  /** 这台编辑器的第 0 层画在第几层 */
  base: number
  /** 住在镜像里：装它的宿主行 */
  host: string | null
  /** 它的前后归谁：镜像的首行就是宿主行，前后是宿主的兄弟位，里面才是源块的 */
  beside: StageSpot
}

/** 容器 → 编辑器：从宿主行的 DOM 找到里面那台 */
const editors = new WeakMap<Element, BlockEditor>()

export function registerStageEditor(ed: BlockEditor): void {
  editors.set(ed.container, ed)
}

/** 这台编辑器画在谁的那一屏里：镜像归宿主，其余自成一屏 */
export function stageOf(ed: BlockEditor): BlockEditor {
  let at = ed
  while (at.mirrorBody && at.embedOwner && at.embedHostId && at.embedOwner.rowPosition(at.embedHostId) !== undefined) at = at.embedOwner
  return at
}

/** 挂着的镜像：宿主行 id → 里面那台编辑器 */
export function mirrorsIn(stage: BlockEditor): Map<string, BlockEditor> {
  const out = new Map<string, BlockEditor>()
  for (const el of stage.container.querySelectorAll('.embed-mirror')) {
    const ed = editors.get(el)
    if (ed && ed.embedOwner === stage && ed.embedHostId && ed.rows().length > 0) out.set(ed.embedHostId, ed)
  }
  return out
}

/** 镜像的首行就是宿主行：抓它、放在它前后，说的都是宿主 */
export function besideOf(ed: BlockEditor, id: string): StageSpot {
  const owner = ed.embedOwner
  return ed.mirrorBody && owner && ed.embedHostId && ed.doc.roots[0]?.id === id ? { ed: owner, id: ed.embedHostId } : { ed, id }
}

export function stageRows(stage: BlockEditor, mirrors: ReadonlyMap<string, BlockEditor> = mirrorsIn(stage)): StageRow[] {
  const out: StageRow[] = []
  stage.rows().forEach((r, i) => {
    const id = r.block.id
    const inner = mirrors.get(id)
    if (!inner) {
      out.push({ ed: stage, id, depth: r.depth, pos: i, base: 0, host: null, beside: { ed: stage, id } })
      return
    }
    const rows = inner.rows()
    rows.forEach((m, k) => {
      const own = m.block.id
      out.push({ ed: inner, id: own, depth: r.depth + m.depth, pos: i + (0.8 * k) / rows.length, base: r.depth, host: id, beside: besideOf(inner, own) })
    })
  })
  return out
}

/**
 * 第 `k` 行的前面／后面，换成不靠被拖的块自己来说。
 *
 * 同一块在镜像、窗口与原处各画一份：缝挨着它的另一份时，「放到自己前面」会被当成环拒掉，
 * 其实说的是它旁边那一行。旁边没有同层的行了，就是父块里的唯一一格。
 */
export function spotBeside(rows: readonly StageRow[], k: number, zone: 'before' | 'after', dragged: ReadonlySet<string>): StageSpot & { zone: 'before' | 'after' | 'inside' } {
  const row = rows[k]!
  if (!dragged.has(row.beside.id)) return { ...row.beside, zone }
  for (let i = k + 1; i < rows.length && rows[i]!.depth >= row.depth; i++) {
    const r = rows[i]!
    if (r.depth === row.depth && !dragged.has(r.beside.id)) return { ...r.beside, zone: 'before' }
  }
  for (let i = k - 1; i >= 0; i--) {
    const r = rows[i]!
    if (r.depth < row.depth) return { ed: r.ed, id: r.id, zone: 'inside' }
    if (r.depth === row.depth && !dragged.has(r.beside.id)) return { ...r.beside, zone: 'after' }
  }
  return { ...row.beside, zone }
}
