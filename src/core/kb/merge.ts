import { writeBlockContent } from '../model/model.ts'
import type { MergePlan } from '../model/tree.ts'
import type { Tx } from './types.ts'

export function applyMergePlanInTx(tx: Tx, plan: MergePlan): void {
  tx.patch(plan.kept, (b) => {
    writeBlockContent(b, plan.content)
    b.annos = plan.annos.length ? plan.annos : undefined
  })
  plan.children.forEach((kid, n) => tx.move(kid, plan.kept, plan.kidsAt + n))
  tx.patch(plan.removed, (b) => {
    writeBlockContent(b, [])
    b.annos = undefined
  })
  tx.remove(plan.removed)
}
