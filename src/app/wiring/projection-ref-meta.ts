/**
 * 投影用的**行内元信息**：目标有没有字段、代表字段此刻的图标。
 *
 * 与编辑器 `render-ops.ts` 的 `refMetaOf` 同一份判据、同一条失效轴（写一次作废、下次现建）。
 * 差别只是它住在装配层：投影入口 `main.ts` 的 `project` 是卡片／表格／列表／导图共用的那一处，
 * 在这里补上 refMeta，投影里的实例才长得与正文行一样（有字段手柄、闲置槽显代表值），
 * 而不是「点进编辑才有、读的时候没有」。
 */
import {
  fieldTableOf,
  hasAnyFieldOf,
  representativeIconOf,
  rowDeriveOf,
  type BlockStore,
  type FieldTable,
  type RefView,
  type RowDerive,
} from '../../core/index.ts'

export function createProjectionRefMeta(store: BlockStore): (id: string) => Pick<RefView, 'fields' | 'repIcon'> | undefined {
  let table: FieldTable | null = null
  let derive: RowDerive | null = null
  store.subscribe(() => {
    table = null
    derive = null
  })
  const find = (id: string) => store.find(id)
  return (id) => {
    const target = find(id)
    if (!target) return undefined
    table ??= fieldTableOf(store.blocks)
    derive ??= rowDeriveOf(store.blocks)
    const fields = hasAnyFieldOf(target, find)
    return { fields, repIcon: representativeIconOf(target, store.blocks, derive) }
  }
}
