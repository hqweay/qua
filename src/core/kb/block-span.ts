import { writeBlockContent } from '../model/model.ts'
import type { BlockSpanPlan } from '../model/tree.ts'
import { canWriteText } from '../model/types.ts'
import type { Tx } from './types.ts'

export function applyBlockSpanPlan(tx: Tx, plan: BlockSpanPlan): void {
  tx.patch(plan.headId, (block) => {
    writeBlockContent(block, plan.content)
    block.annos = [...(block.annos ?? []), ...plan.tailAnnos]
  })
  const tailId = plan.removeIds.at(-1)
  const movedAnnoIds = new Set(plan.tailAnnos.map((anno) => anno.id))
  for (const id of plan.removeIds) {
    tx.patch(id, (block) => {
      if (canWriteText(block)) writeBlockContent(block, [])
      // Suffix annos now belong to the head; unrelated anchors keep their soft-delete semantics.
      if (id === tailId && movedAnnoIds.size > 0) {
        block.annos = (block.annos ?? []).filter((anno) => !movedAnnoIds.has(anno.id))
      }
    })
    tx.remove(id)
  }
}
