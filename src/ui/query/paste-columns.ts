import { declareOwnProp, mkPropDef, propKindOf, propLabel, setValue } from '../../core/props/props.ts'
import { normalizeAlias } from '../../core/identity/address-key.ts'
import { mkBlock, writeBlockContent, type Block } from '../../core/model/model.ts'
import { textRuns } from '../../core/model/runs.ts'
import { canWriteText } from '../../core/model/types.ts'
import type { Tx } from '../../core/kb/types.ts'
import { TITLE_COLUMN } from '../../core/views/view.ts'
import type { TablePasteRequest, ViewTableDeps } from '../views/view-table.ts'

export interface PasteColumnPlan {
  props: string[]
  create: { index: number; label: string }[]
}

export function pasteColumnPlan(
  header: readonly string[],
  startCol: number,
  cols: readonly string[],
  defs: readonly Block[],
  titleColumn: string,
): PasteColumnPlan {
  const props = [...cols.slice(1)]
  const create: PasteColumnPlan['create'] = []
  const mapped = new Set(props.filter(Boolean))
  for (let j = 0; j < header.length; j++) {
    const target = startCol + j
    if (cols[target] === titleColumn) continue
    while (props.length < target - 1) props.push('')
    const existing = props[target - 1]
    if (existing) {
      mapped.add(existing)
      continue
    }
    const label = header[j]!.trim()
    if (label === '') continue
    const reusable = defs.find(
      (def) =>
        !mapped.has(def.id) &&
        normalizeAlias(propLabel(def)) === normalizeAlias(label) &&
        propKindOf(def) === 'text',
    )
    if (reusable) {
      props[target - 1] = reusable.id
      mapped.add(reusable.id)
    } else {
      create.push({ index: target - 1, label })
    }
  }
  return { props, create }
}

export function pasteTableCells(
  tx: Tx,
  req: TablePasteRequest,
  store: Pick<ViewTableDeps['store'], 'find' | 'parentIdInTree' | 'blocks'>,
  defs: readonly Block[],
  container: Block | undefined,
): string[] {
  const { rowIds, matrix, cols, col } = req
  if (!rowIds.length || matrix.length < 2) return []
  if (rowIds.some((id) => !store.find(id) || (container && store.parentIdInTree(id) !== container.id))) return []

  // 查询和派生表只能改已有行列，没有可追加的容器。
  const { props, create } = container
    ? pasteColumnPlan(matrix[0]!, col, cols, defs, TITLE_COLUMN)
    : { props: cols.slice(1), create: [] }
  const defIds = new Set(defs.map((d) => d.id))
  const made: string[] = []
  for (const column of create) {
    const def = mkPropDef(column.label)
    tx.insert(def, null, store.blocks.length)
    props[column.index] = def.id
    defIds.add(def.id)
    made.push(def.id)
  }

  for (let i = 0; i < matrix.length - 1; i++) {
    const values = matrix[i + 1]!
    const apply = (b: Block): void => {
      if (i === 0) for (const id of made) declareOwnProp(b, id)
      for (let j = 0; j < values.length; j++) {
        const target = col + j
        const value = values[j]!
        if (cols[target] === TITLE_COLUMN) {
          if (value !== '' && canWriteText(b)) writeBlockContent(b, textRuns(value))
        } else {
          const propId = props[target - 1]
          if (propId && defIds.has(propId)) setValue(b, propId, value)
        }
      }
    }
    const id = rowIds[i]
    if (id !== undefined) tx.patch(id, apply)
    else if (container) {
      const row = mkBlock('')
      apply(row)
      tx.insert(row, container.id, container.children.length)
    } else break
  }
  return made
}
