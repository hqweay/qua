/**
 * 目录表的**事务内**写入口：隐藏单例块按需物化 ＋ 整表替换。
 * 建与写必须同一笔；判存在要含软删（确定性 id 只能有一个身份）——纪律同 `kb/ensure-callout-types.ts`。
 */
import type { Block } from '../model/model.ts'
import type { KbClient, Tx } from '../kb/types.ts'
import { DOC_TREE_BLOCK_ID, DOC_TREE_PROP, docTreeEntriesOf, type DocTreeEntry } from './doc-tree.ts'

type Lookup = Pick<KbClient, 'getIncludingDeleted' | 'roots'>

export function writeDocTreeInTx(kb: Lookup, tx: Tx, mutate: (entries: DocTreeEntry[]) => DocTreeEntry[], host = DOC_TREE_BLOCK_ID): void {
  const block = kb.getIncludingDeleted(host)
  const next = mutate(docTreeEntriesOf(block))
  if (!block) {
    if (next.length === 0) return
    const now = Date.now()
    const made: Block = { id: host, content: [], children: [], created: now, modified: now, props: { [DOC_TREE_PROP]: next } }
    tx.insert(made, null, kb.roots().length)
    return
  }
  if (next.length === 0) tx.clearProp(block.id, DOC_TREE_PROP)
  else tx.setProp(block.id, DOC_TREE_PROP, next)
}
