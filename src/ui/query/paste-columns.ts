import { propKindOf, propLabel } from '../../core/props/props.ts'
import { normalizeAlias } from '../../core/identity/address-key.ts'
import type { Block } from '../../core/model/model.ts'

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
