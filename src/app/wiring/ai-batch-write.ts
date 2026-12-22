import { batchPlan, batchSnapshot, changedInputs, type BatchReview } from '../../core/ai/batch.ts'
import { runStepsInTx, stepContextOf } from '../../core/automation/run.ts'
import { applyOps } from '../../core/kb/diff.ts'
import type { Op } from '../../core/kb/types.ts'
import { scopedOps } from '../../core/kb/scoped.ts'
import { TAGS_PROP, tagIdsOf } from '../../core/identity/tags.ts'
import { MemoryKb } from '../../core/kb/memory.ts'
import { sameValue } from '../../core/infra/same-value.ts'
import { BlockStore } from '../../core/model/store.ts'
import type { Sel } from '../../core/model/selection.ts'
import type { Workspace, WorkspaceStore } from '../../core/infra/workspace.ts'
import { ftsWantedIds } from '../../core/search/rows.ts'
import { snapshotRootsOfOps } from '../../core/sync/snapshot-roots.ts'
import { sendReviewed, type LibraryBridge } from '../../core/storage/ipc-adapter.ts'
import type { ReviewedResult, ReviewedWrite } from '../../core/storage/library-reads.ts'
import { propValueIssue } from '../commands/props.ts'
import type { KernelClient } from '../kernel-client.ts'

export interface BatchWriter {
  blocks: BlockStore
  kb: MemoryKb
  store: WorkspaceStore
  workspace: () => Workspace
  flush: () => Promise<boolean>
  send?: NonNullable<LibraryBridge['saveReviewed']>
  selection: () => Sel | null
  undo: () => void
  repaint: (ids: string[]) => void
  /** 内核模式：审阅应用整批交给库宿主执行（宿主是唯一写者与撤销账本持有者） */
  kernel?: KernelClient
  /** 内核模式：动作边界收口发给宿主账本（缺省落本地 store 的撤销栈） */
  finishAction?: (action: string) => void
}

export type ApplyResult = Exclude<ReviewedResult, { status: 'committed' }> | {
  status: 'applied'
  ids: string[]
  undo: () => Promise<boolean>
  ops?: readonly Op[]
}

function collectRows(rows: ReturnType<typeof batchSnapshot>[]): ReviewedWrite['before'] {
  return {
    blocks: rows.map(row => row.block),
    props: rows.flatMap(row => row.props),
    aliases: rows.flatMap(row => row.aliases),
    lists: rows.flatMap(row => row.lists),
  }
}

export async function applyBatch(
  d: BatchWriter, review: BatchReview, excluded: ReadonlySet<string>, libraryId: string,
  key: string, authorized: () => boolean,
): Promise<ApplyResult> {
  const { input } = review
  const plan = batchPlan(review, excluded)
  const ids = [...plan.ids]
  const locks = new Set([input.tag.id, ...input.defs.map(d => d.id)])
  for (const { id, via } of input.scope) {
    if (!excluded.has(id)) {
      locks.add(id)
      for (const host of via) locks.add(host)
    }
  }
  const verify = () => authorized() ? changedInputs(d.kb, input, locks) : ids
  if (!ids.length || !authorized() || !(await d.flush())) return { status: 'failed' }
  const changed = verify()
  if (changed.length) return { status: 'conflict', ids: changed }

  if (d.kernel) {
    const reply = (await d.kernel.call('aiBatchApply', review, [...excluded], libraryId, key)) as
      | { status: 'applied'; ids: string[]; ops?: Op[] }
      | { status: 'conflict'; ids: string[] }
      | { status: 'failed' | 'unknown' }
      | null
    if (!reply || reply.status !== 'applied') return (reply ?? { status: 'failed' }) as ApplyResult
    const ops = reply.ops ?? []
    return {
      status: 'applied',
      ids: reply.ids,
      ops,
      async undo() {
        const r = await d.kernel!.undo(d.selection())
        if (!r || r.ops.length === 0) return false
        applyOps(d.blocks.blocks, r.ops, d.blocks.undoLookup())
        d.blocks.apply(r.ops)
        d.repaint([...new Set(r.ops.map(op => op.e === 'block' ? op.id : op.block))])
        return true
      },
    }
  }

  const send = d.send
  if (!send) return { status: 'failed' }
  // 只在选中块的副本上跑原子步骤。正式库的反应规则不能扩展已经批准的写集。
  const members = input.targets.filter(b => plan.ids.has(b.id))
  const draft = new MemoryKb(new BlockStore(structuredClone([...members, input.tag, ...input.defs])))
  const expected = new Map<string, unknown>()
  for (const step of plan.steps) {
    const id = String(step.args.blockId)
    const member = draft.get(id)
    if (!member || !plan.ids.has(id)) return { status: 'failed' }
    if (step.cmd === 'core.props/set-value') {
      const def = draft.get(String(step.args.propId))
      if (!def || propValueIssue(def, step.args.value)) return { status: 'failed' }
      expected.set(id + '/' + def.id, step.args.value)
    } else if (step.cmd === 'core.tags/add') {
      expected.set(id + '/' + TAGS_PROP, [...tagIdsOf(member), input.tag.id])
    } else return { status: 'failed' }
  }
  const tx = draft.tx(handle => runStepsInTx(draft, handle, '', plan.steps, stepContextOf(draft, '', Date.now())))
  // 普通自动化可解释模板，批准过的候选值只能原样写入。
  for (const op of tx.ops) {
    if (op.e === 'block' && plan.ids.has(op.id) && op.op === 'upsert'
      && Object.keys(op.value).every(k => k === 'modified')) continue
    if (op.e !== 'prop' || op.op !== 'set') return { status: 'failed' }
    const key = op.block + '/' + op.name
    if (!sameValue(expected.get(key), op.value) || !expected.delete(key)) return { status: 'failed' }
  }
  if (expected.size) return { status: 'failed' }
  const staged = new Map(ids.map(id => [id, draft.get(id)!]))
  const ws = { ...d.workspace(), blocks: [...staged.values()], savedAt: Date.now() }
  for (const id of ftsWantedIds(ws, plan.ids)) {
    const helper = d.blocks.find(id)
    if (helper && !staged.has(id)) ws.blocks.push({ ...helper, children: [] })
  }
  const before = collectRows([...locks].map(id => input.before.get(id)!))
  const after = collectRows([...staged.values()].map(block => batchSnapshot(d.kb, block)))
  const roots = snapshotRootsOfOps(tx.ops, d.blocks.undoLookup())
  if (roots.all) return { status: 'failed' }
  let result: ApplyResult = { status: 'failed' }
  await d.store.commit(ws, tx.ops, {
    snapshotRoots: roots.roots,
    review: {
      staged,
      commit(batch) {
        const changed = verify()
        if (changed.length) return result = { status: 'conflict', ids: changed }
        const receipt = sendReviewed(send, {
          key, libraryId, before, after, writes: batch.writes ?? [],
          snapshotRoots: [...roots.roots],
        })
        if (receipt.status !== 'committed') return result = receipt
        result = { status: 'unknown' }
        const current = d.workspace()
        current.savedAt = Math.max(current.savedAt, ws.savedAt)
        // 从已落盘的同一批 op 发布，不再排进有自动重试的普通保存队列。
        applyOps(d.blocks.blocks, tx.ops, d.blocks.undoLookup())
        d.blocks.apply(tx.ops)
        d.blocks.record(tx.undo, d.selection(), 'other', Date.now(), { standalone: true })
        d.repaint(ids)
        result = {
          status: 'applied', ids, ops: tx.ops,
          async undo() {
            if (!authorized() || !d.blocks.undoStack.isLatest(tx.undo)) return false
            if (scopedOps(d.blocks.undoLookup(), tx.undo.after).length) return false
            d.undo()
            return !d.blocks.undoStack.isLatest(tx.undo) && d.flush()
          },
        }
        return receipt
      },
    },
  })
  return result
}
