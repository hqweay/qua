/**
 * 全库卡片清单的宿主侧：面只装了一部分块，「今天该复习几张」只有宿主答得出来。
 *
 * 每次提交后面都会来问一次，多数时候什么都没变 ⇒ 按版本号缓存，内容相同就只回一个记号。
 */
import type { CardRow } from '../../core/cards/rows.ts'
import { cardRowsOf } from '../../core/cards/rows.ts'
import { uuidv7Hex } from '../../core/model/ids.ts'
import { blockLabel } from '../../core/relations/ref.ts'
import type { HostModel } from '../model.ts'

export type CardsReply = { status: 'ok'; tag: string; rows?: CardRow[] }

export function createCardsReader(model: () => HostModel): (retention: number, known: string | null) => CardsReply {
  let at: { rev: number; retention: number } | null = null
  let rows: CardRow[] = []
  let json = ''
  let tag = ''
  return (retention, known) => {
    const m = model()
    if (at?.rev !== m.rev || at.retention !== retention) {
      const find = (id: string) => m.kb.get(id)
      rows = cardRowsOf(m.store.blocks, retention, find, (b) => blockLabel(b, find))
      at = { rev: m.rev, retention }
      const next = JSON.stringify(rows)
      if (next !== json || tag === '') {
        json = next
        tag = uuidv7Hex()
      }
    }
    return known === tag ? { status: 'ok', tag } : { status: 'ok', tag, rows }
  }
}
