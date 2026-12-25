/**
 * **右上角那一张菜单里「怎么看」的几行**：反链面板与查询块共用。
 *
 * 只收一下就能定的事（排序、分组、路径、折叠、批量选择），点了当场生效；
 * 多键排序、显示哪些属性、封面这些要细调的，留给「更多设置…」那台轴面板。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import type { SortKey } from '../../core/index.ts'
import type { Row } from '../overlay/layers.ts'

export interface ViewQuickRows {
  /** `natural`＝没写排序时这一栏本来的顺序（反链按创建时间倒序；查询是文档序） */
  sort?: { keys: readonly SortKey[]; natural?: SortKey; write: (next: SortKey[]) => void }
  /** 大纲按所在页分段 */
  group?: { on: boolean; write: (on: boolean) => void }
  paths?: { shown: boolean; write: (shown: boolean) => void }
  fold?: { folded: boolean; run: () => void }
  pick?: () => void
  retarget?: { scoped: boolean; run: () => void }
  editCondition?: () => void
  more?: () => void
}

const SORTS: readonly { label: MsgId; by: string; dir: 'asc' | 'desc' }[] = [
  { label: 'ui.view.sort.newest', by: 'created', dir: 'desc' },
  { label: 'ui.view.sort.oldest', by: 'created', dir: 'asc' },
  { label: 'ui.view.sort.modified', by: 'modified', dir: 'desc' },
  { label: 'ui.view.sort.refs', by: 'refCount', dir: 'desc' },
  { label: 'ui.view.sort.random', by: 'random', dir: 'asc' },
]

const same = (a: { by: string; dir: string } | undefined, b: { by: string; dir: string }): boolean =>
  a !== undefined && a.by === b.by && a.dir === b.dir

/** 当前排序的人话；多键或按属性排的说不成一个词，给「自定义」 */
export function sortWord(keys: readonly SortKey[], natural?: SortKey): string {
  if (keys.length > 1) return t('ui.view.sort.custom')
  const now = keys[0] ?? natural
  if (now === undefined) return t('ui.view.sort.none')
  const hit = SORTS.find((s) => same(now, s) || (s.by === 'random' && now.by === 'random'))
  return hit ? t(hit.label) : t('ui.view.sort.custom')
}

export function viewQuickRows(o: ViewQuickRows): Row[] {
  const rows: Row[] = []
  const show = 'view/3-show'
  const act = 'view/4-act'
  if (o.sort) {
    const { keys, natural, write } = o.sort
    const word = sortWord(keys, natural)
    rows.push({
      id: 'view/sort-by',
      label: t('ui.query.sort'),
      icon: 'lucide:arrow-up-down',
      group: show,
      keyHint: word,
      children: [
        ...(natural === undefined
          ? [{ id: 'sort/none', label: t('ui.view.sort.none'), ...(keys.length === 0 ? { selected: true } : {}), onActivate: () => write([]) }]
          : []),
        ...SORTS.map((s) => ({
          id: `sort/${s.by}-${s.dir}`,
          label: t(s.label),
          ...(word === t(s.label) ? { selected: true } : {}),
          // 选回本来的顺序＝不写排序，别留一份与默认相同的配置
          onActivate: () => write(natural !== undefined && same(natural, s) ? [] : [{ by: s.by, dir: s.dir }]),
        })),
      ],
    })
  }
  if (o.group) {
    const { on, write } = o.group
    rows.push({
      id: 'view/group-page',
      label: t('ui.view.groupByPage'),
      icon: 'lucide:rows-3',
      group: show,
      ...(on ? { selected: true } : {}),
      onActivate: () => write(!on),
    })
  }
  if (o.paths) {
    const { shown, write } = o.paths
    rows.push({
      id: 'view/paths',
      label: t('ui.view.opt.paths'),
      icon: 'lucide:eye',
      group: show,
      ...(shown ? { selected: true } : {}),
      onActivate: () => write(!shown),
    })
  }
  if (o.fold) {
    rows.push({
      id: 'view/fold-all',
      label: t(o.fold.folded ? 'ui.refs.expandAll' : 'ui.refs.foldAll'),
      icon: o.fold.folded ? 'lucide:chevrons-down' : 'lucide:chevrons-up',
      group: act,
      onActivate: o.fold.run,
    })
  }
  if (o.pick) rows.push({ id: 'view/pick', label: t('ui.view.pickMany'), icon: 'lucide:mouse-pointer-click', group: act, onActivate: o.pick })
  if (o.retarget) {
    rows.push({
      id: 'view/retarget',
      label: t(o.retarget.scoped ? 'ui.mount.retargetScoped' : 'ui.mount.retarget'),
      icon: 'lucide:replace',
      group: act,
      onActivate: o.retarget.run,
    })
  }
  if (o.editCondition) rows.push({ id: 'view/condition', label: t('ui.query.edit'), icon: 'lucide:sliders-horizontal', group: act, onActivate: o.editCondition })
  if (o.more) rows.push({ id: 'view/more', label: t('ui.view.more'), icon: 'lucide:settings-2', group: act, onActivate: o.more })
  return rows
}
