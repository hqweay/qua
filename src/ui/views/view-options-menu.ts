/**
 * **视图选项的二级菜单行**：与 `ViewOptionsPanel` 共用读写口与候选函数，只换呈现。
 *
 * 菜单是「一个决定一行」的压缩形：
 *   · 分组的行＝要配的轴，`hint` 写当前值（短值），长解释退 `tip`（ⓘ）；
 *   · 当前选择走显式子行（打勾），不在一行上盲点轮转；
 *   · 所有写仍走 `viewAxesWriteOf` 的同一条命令面。
 */
import {
  PAGE_COLUMN,
  axesFor,
  cardCoverRatioOf,
  cardLayoutOf,
  chipsOfFilter,
  filterAddAtom,
  filterDropAtom,
  filterNodeActive,
  filterSetMode,
  groupsByStructure,
  isImageAssetRow,
  quickFilterNodeLeafCount,
  sameQuickFilterAtom,
  withCoverage,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../overlay/layers.ts'
import { CALENDAR_MODES } from './calendar-time.ts'
import { STRUCTURE_GROUP, cardGroupDirections, displayCandidatesOf, groupOptionsOf } from './view-axes.ts'
import { viewAxesWriteOf, type ViewOptionsDeps } from './view-options.ts'

export interface ViewOptionsMenuHooks {
  /** 排序/时间/分组里的字段显示名（含系统槽） */
  fieldLabel: (id: string) => string
  /** 「编辑条件…」：打开这一屏的条件树（没有这一面就不给行） */
  editFilter?: () => void
}

/** 菜单分组的 id（标题在 group-titles.ts） */
const G_CONTENT = 'viewopt/content'
const G_CARDS = 'viewopt/cards'
const G_DISPLAY = 'viewopt/display'

export function viewOptionsMenuRows(deps: ViewOptionsDeps, hooks: ViewOptionsMenuHooks): Row[] {
  const read = deps.read()
  const view = read.view
  const source = read.source
  const axes = axesFor(source, view?.kind ?? 'outline')
  const write = viewAxesWriteOf(deps)
  const rows: Row[] = []
  const check = (on: boolean): string => (on ? 'lucide:check' : '')
  const fieldLabel = (id: string): string => {
    const sys: Record<string, string> = {
      created: t('ui.query.sortKey.created'),
      modified: t('ui.query.sortKey.modified'),
      _date: t('ui.query.sortKey.date'),
      refCount: t('ui.query.sortKey.refCount'),
      random: t('ui.query.sortKey.random'),
    }
    return sys[id] ?? hooks.fieldLabel(id)
  }
  const choice = (
    id: string,
    label: string,
    on: boolean,
    run: () => void,
    extra: Partial<Row> = {},
  ): Row => ({
    id,
    label,
    icon: check(on),
    ...(on ? { keyHint: '✓' } : {}),
    ...extra,
    onActivate: run,
  })

  /* ---------------------------------------------------------- 分组 */

  const groupCurrent =
    view === null
      ? read.pathsGrouped === true
        ? PAGE_COLUMN
        : ''
      : groupsByStructure(view)
        ? STRUCTURE_GROUP
        : (view.groupBy ?? '')
  const groupChildren: Row[] = []
  let groupHint = t('ui.query.group.none')
  if (axes.includes('group')) {
    if (view === null) {
      if (source.kind === 'query') {
      const opts = [
        { id: '', label: t('ui.query.group.none') },
        { id: PAGE_COLUMN, label: t('ui.query.group.pageKey') },
      ]
      groupHint = opts.find((o) => o.id === groupCurrent)?.label ?? groupCurrent
      for (const o of opts) {
        groupChildren.push(
          choice(`viewopt/group/${o.id || 'none'}`, o.label, o.id === groupCurrent, () => {
            write.group({ groupBy: o.id })
          }),
        )
      }
      }
    } else {
      const opts = groupOptionsOf(source, view, deps)
      groupHint = opts.find((o) => o.id === groupCurrent)?.label ?? (groupCurrent === '' ? t('ui.query.group.none') : groupCurrent)
      for (const o of opts) {
        groupChildren.push(
          choice(`viewopt/group/${o.id || 'none'}`, o.label, o.id === groupCurrent, () => {
            const structure = o.id === STRUCTURE_GROUP
            write.group({ groupBy: structure ? '' : o.id, ...(structure ? { structure: true as const } : {}) })
          }),
        )
      }
    }
  }

  /* ---------------------------------------------------------- 筛选 */

  const filter = read.filter
  const filterChips = chipsOfFilter(filter)
  const filterOn = filterNodeActive(filter)
  let filterHint = t('ui.view.opt.none')
  if (filterOn) {
    if (filterChips === null) {
      const leaves = quickFilterNodeLeafCount(filter)
      filterHint = leaves === null ? t('ui.filter.complex') : t('ui.filter.conditionCount', { count: leaves })
    } else {
      filterHint = t('ui.filter.conditionCount', { count: filterChips.include.length + filterChips.remove.length })
    }
  }
  const filterChildren: Row[] = []
  const candidates = deps.candidates?.()
  const addRows = (mode: 'include' | 'remove'): Row[] => {
    if (!candidates) return []
    const groups: { ids: [keyof typeof candidates, string, string][] } = {
      ids: [
        ['pages', 'viewopt/filter/pages', t('ui.filter.pages')],
        ['tags', 'viewopt/filter/tags', t('ui.filter.tags')],
        ['inlineTags', 'viewopt/filter/inlineTags', t('ui.mount.kind.tagMention')],
        ['refs', 'viewopt/filter/refs', t('ui.filter.refs')],
        ['fields', 'viewopt/filter/fields', t('ui.filter.fields')],
      ],
    }
    const out: Row[] = []
    for (const [key, group, title] of groups.ids) {
      const list = candidates[key]
      if (list.length === 0) continue
      out.push({
        id: `viewopt/filter/add/${mode}/${key}`,
        label: title,
        icon: key === 'pages' ? 'lucide:file' : key === 'tags' ? 'lucide:tag' : key === 'refs' ? 'lucide:link' : key === 'inlineTags' ? 'lucide:hash' : 'lucide:sliders-horizontal',
        group,
        children: list.map((c, i) => {
          const state = chipsOfFilter(deps.read().filter)
          const col = state === null ? [] : mode === 'include' ? state.include : state.remove
          const on = col.some((a) => sameQuickFilterAtom(a, c.atom))
          return {
            id: `viewopt/filter/add/${mode}/${key}/${i}`,
            label: c.label,
            hint: String(c.count),
            icon: on ? 'lucide:check' : '',
            keepOpen: true,
            onActivate: () => {
              const edit = filterAddAtom(deps.read().filter, c.atom, mode)
              if (edit.changed) write.filter(edit.node)
            },
          }
        }),
      })
    }
    return out
  }
  if (filterChips !== null) {
    for (const col of ['include', 'remove'] as const) {
      filterChips[col].forEach((atom, i) => {
        filterChildren.push({
          id: `viewopt/filter/${col}/${i}`,
          label: deps.atomLabel(atom),
          hint: t(col === 'include' ? 'ui.filter.include' : 'ui.filter.remove'),
          icon: 'lucide:check',
          keepOpen: true,
          onActivate: () => {
            const edit = filterDropAtom(deps.read().filter, atom)
            if (edit.changed) write.filter(edit.node)
          },
        })
      })
    }
    if (filterChips.include.length > 1) {
      filterChildren.push({
        id: 'viewopt/filter/mode',
        label: t('ui.filter.modeLabel'),
        icon: 'lucide:filter',
        hint: filterChips.mode === 'any' ? t('ui.filter.modeOr') : t('ui.filter.modeAnd'),
        children: [
          choice('viewopt/filter/mode/all', t('ui.filter.modeAnd'), filterChips.mode === 'all', () => {
            const edit = filterSetMode(deps.read().filter, 'all')
            if (edit.changed) write.filter(edit.node)
          }, { tip: t('ui.filter.modeAndHint') }),
          choice('viewopt/filter/mode/any', t('ui.filter.modeOr'), filterChips.mode === 'any', () => {
            const edit = filterSetMode(deps.read().filter, 'any')
            if (edit.changed) write.filter(edit.node)
          }, { tip: t('ui.filter.modeOrHint') }),
        ],
      })
    }
    const inc = addRows('include')
    const exc = addRows('remove')
    if (inc.length > 0) {
      filterChildren.push({
        id: 'viewopt/filter/add-include',
        label: t('ui.view.opt.addInclude'),
        icon: 'lucide:plus',
        children: inc,
      })
    }
    if (exc.length > 0) {
      filterChildren.push({
        id: 'viewopt/filter/add-remove',
        label: t('ui.view.opt.addExclude'),
        icon: 'lucide:minus',
        children: exc,
      })
    }
  }
  if (hooks.editFilter) {
    filterChildren.push({
      id: 'viewopt/filter/edit',
      label: t('ui.filter.editCondition'),
      icon: 'lucide:tree-pine',
      onActivate: () => hooks.editFilter?.(),
    })
  }
  if (filterOn) {
    filterChildren.push({
      id: 'viewopt/filter/clear',
      label: t('ui.filter.clear'),
      icon: 'lucide:x',
      onActivate: () => write.filter(null),
    })
  }
  if (axes.includes('filter') && filterChildren.length > 0) {
    rows.push({
      id: 'viewopt/filter',
      label: t('ui.view.opt.filter'),
      icon: 'lucide:filter',
      group: G_CONTENT,
      hint: filterHint,
      tip: `${t('ui.view.opt.filterHint')}${source.kind === 'children' ? ` ${t('ui.view.opt.maskHint')}` : ''}`,
      children: filterChildren,
    })
  }

  /* ---------------------------------------------------------- 排序 */

  const hasMemberSort = view === null && source.kind === 'query'
  const sortKeys = hasMemberSort
    ? source.kind === 'query'
      ? (source.spec.sort ?? [])
      : []
    : view !== null && axes.includes('sort') && view.kind !== 'list-table'
      ? (view.sort ?? [])
      : undefined
  if (sortKeys !== undefined) {
    {
      const writeSort = (next: typeof sortKeys): void => {
        if (view !== null) {
          write.sort(next)
          return
        }
        write.memberSort?.(next)
      }
      const keys = sortKeys
      const summary =
        keys.length === 0
          ? t('ui.view.opt.none')
          : `${fieldLabel(keys[0]!.by)} ${keys[0]!.dir === 'desc' ? '↓' : '↑'}${keys.length > 1 ? ` +${keys.length - 1}` : ''}`
      const fieldOptions: { id: string; label: string; names?: readonly string[] }[] = [
        { id: 'created', label: t('ui.query.sortKey.created') },
        { id: 'modified', label: t('ui.query.sortKey.modified') },
        { id: '_date', label: t('ui.query.sortKey.date') },
        { id: 'refCount', label: t('ui.query.sortKey.refCount') },
        { id: 'random', label: t('ui.query.sortKey.random') },
        ...deps.fields().map((f) => ({
          id: f.id,
          label: withCoverage(f.label, f.count, f.total),
          ...(f.names !== undefined ? { names: f.names } : {}),
        })),
      ]
      const sortChildren: Row[] = [
        {
          id: 'viewopt/sort/add',
          label: t('ui.query.sortAdd'),
          icon: 'lucide:plus',
          children: fieldOptions.map((f) => ({
            id: `viewopt/sort/add/${f.id}`,
            label: f.label,
            ...(f.names !== undefined ? { search: f.names.join(' ') } : {}),
            onActivate: () => writeSort([...keys, { by: f.id, dir: 'asc' }]),
          })),
        },
      ]
      keys.forEach((s, i) => {
        const updateKey = (patch: Partial<typeof s>): void => {
          const next = keys.map((k, idx) => (idx === i ? { ...k, ...patch } : k))
          writeSort(next)
        }
        const move = (to: number): void => {
          if (to < 0 || to >= keys.length) return
          const next = [...keys]
          ;[next[i], next[to]] = [next[to]!, next[i]!]
          writeSort(next)
        }
        sortChildren.push({
          id: `viewopt/sort/key/${s.by}`,
          label: fieldLabel(s.by),
          icon: 'lucide:arrow-up-down',
          hint: s.dir === 'desc' ? t('ui.view.sortDesc') : t('ui.view.sortAsc'),
          children: [
            choice(`viewopt/sort/key/${s.by}/asc`, t('ui.view.sortAsc'), s.dir !== 'desc', () => updateKey({ dir: 'asc' }), { keepOpen: true }),
            choice(`viewopt/sort/key/${s.by}/desc`, t('ui.view.sortDesc'), s.dir === 'desc', () => updateKey({ dir: 'desc' }), { keepOpen: true }),
            {
              id: `viewopt/sort/key/${s.by}/up`,
              label: t('ui.props.choice.moveUp'),
              icon: 'lucide:arrow-up',
              disabled: i === 0,
              keepOpen: true,
              onActivate: () => move(i - 1),
            },
            {
              id: `viewopt/sort/key/${s.by}/down`,
              label: t('ui.props.choice.moveDown'),
              icon: 'lucide:arrow-down',
              disabled: i === keys.length - 1,
              keepOpen: true,
              onActivate: () => move(i + 1),
            },
            {
              id: `viewopt/sort/key/${s.by}/remove`,
              label: t('ui.view.opt.sortRemove'),
              icon: 'lucide:x',
              keepOpen: true,
              onActivate: () => writeSort(keys.filter((_, idx) => idx !== i)),
            },
          ],
        })
      })
      rows.push({
        id: 'viewopt/sort',
        label: view !== null ? t('ui.view.opt.sort') : t('ui.view.opt.memberSort'),
        icon: 'lucide:arrow-up-down',
        group: G_CONTENT,
        hint: summary,
        tip: view !== null ? t('ui.view.opt.sortHint') : t('ui.view.opt.memberSortHint'),
        children: sortChildren,
      })
    }
  }

  /* ---------------------------------------------------------- 分组（行） */

  if (axes.includes('group') && groupChildren.length > 0) {
    rows.push({
      id: 'viewopt/group',
      label: t('ui.view.opt.group'),
      icon: 'lucide:columns-3',
      group: G_CONTENT,
      hint: groupHint,
      children: groupChildren,
    })
  }

  /* ---------------------------------------------------------- 时间（日历） */

  if (axes.includes('time') && view?.kind === 'calendar' && (view.calendar?.dateBy ?? '') !== '') {
    const cfg = view.calendar
    const dateBy = cfg?.dateBy ?? ''
    const mode = cfg?.mode ?? 'month'
    const options = [
      { id: 'created', label: t('ui.query.sortKey.created') },
      { id: 'modified', label: t('ui.query.sortKey.modified') },
      ...deps
        .fields()
        .filter((f) => f.kind === 'date')
        .map((f) => ({ id: f.id, label: f.label, names: f.names })),
    ]
    const labelOf = (id: string): string => options.find((o) => o.id === id)?.label ?? fieldLabel(id)
    const time = (patch: { dateBy?: string; endBy?: string | null; pointBy?: string | null; mode?: typeof mode }): void => {
      const next = {
        dateBy: patch.dateBy ?? dateBy,
        endBy: patch.endBy === undefined ? cfg?.endBy : (patch.endBy ?? undefined),
        pointBy: patch.pointBy === undefined ? cfg?.pointBy : (patch.pointBy ?? undefined),
        mode: patch.mode ?? mode,
      }
      write.time(next)
    }
    const timeRow = (
      id: string,
      label: string,
      hint: string,
      opts: { id: string; label: string }[],
      current: string,
      pick: (id: string) => void,
    ): Row => ({
      id,
      label,
      icon: 'lucide:calendar-clock',
      hint,
      children: opts.map((o) =>
        choice(`viewopt/time/${id}/${o.id || 'none'}`, o.label, o.id === current, () => pick(o.id), { keepOpen: false }),
      ),
    })
    rows.push({
      id: 'viewopt/time',
      label: t('ui.view.opt.time'),
      icon: 'lucide:calendar-clock',
      group: G_DISPLAY,
      hint: t(`ui.calendar.mode.${mode}`),
      children: [
        {
          id: 'viewopt/time/mode',
          label: t('ui.calendar.mode'),
          icon: 'lucide:calendar-clock',
          hint: t(`ui.calendar.mode.${mode}`),
          children: CALENDAR_MODES.map((m) =>
            choice(`viewopt/time/mode/${m}`, t(`ui.calendar.mode.${m}`), m === mode, () => time({ mode: m })),
          ),
        },
        timeRow('start', t('ui.calendar.start'), labelOf(dateBy), options, dateBy, (id) => time({ dateBy: id })),
        timeRow(
          'end',
          t('ui.calendar.end'),
          cfg?.endBy ? labelOf(cfg.endBy) : t('ui.calendar.endNone'),
          [{ id: '', label: t('ui.calendar.endNone') }, ...options],
          cfg?.endBy ?? '',
          (id) => time({ endBy: id === '' ? null : id }),
        ),
        timeRow(
          'point',
          t('ui.calendar.point'),
          cfg?.pointBy ? labelOf(cfg.pointBy) : t('ui.calendar.pointNone'),
          [{ id: '', label: t('ui.calendar.pointNone') }, ...options],
          cfg?.pointBy ?? '',
          (id) => time({ pointBy: id === '' ? null : id }),
        ),
      ],
    })
  }

  /* ---------------------------------------------------------- 路径 */

  if (axes.includes('paths') && view === null && source.kind === 'query' && read.pathsHidden !== undefined) {
    const hidden = read.pathsHidden === true
    rows.push({
      id: 'viewopt/paths',
      label: t('ui.view.opt.paths'),
      icon: 'lucide:eye',
      group: G_DISPLAY,
      hint: hidden ? t('ui.view.opt.pathsHide') : t('ui.view.opt.pathsShow'),
      children: [
        choice('viewopt/paths/show', t('ui.view.opt.pathsShow'), !hidden, () => write.paths(null)),
        choice('viewopt/paths/hide', t('ui.view.opt.pathsHide'), hidden, () => write.paths(false)),
      ],
    })
  }

  /* ---------------------------------------------------------- 卡片 */

  if (axes.includes('display') && view?.kind === 'cards') {
    const preset = view.cards?.preset === 'gallery' ? 'gallery' : 'block'
    const cardRows: Row[] = [
      {
        id: 'viewopt/cards/preset',
        label: t('ui.view.opt.cardsPreset'),
        icon: 'lucide:layout-grid',
        group: G_CARDS,
        hint: preset === 'gallery' ? t('ui.view.opt.cardsGallery') : t('ui.view.opt.cardsBlock'),
        children: [
          choice('viewopt/cards/preset/block', t('ui.view.opt.cardsBlock'), preset === 'block', () =>
            write.cards?.({ preset: 'block' }),
          ),
          choice('viewopt/cards/preset/gallery', t('ui.view.opt.cardsGallery'), preset === 'gallery', () =>
            write.cards?.({ preset: 'gallery' }),
          ),
        ],
      },
    ]
    const layout = cardLayoutOf(view)
    if (layout !== 'grid') {
      const directions = cardGroupDirections(layout)
      const active = directions.find((o) => o.selected)!
      const direction: Row = {
        id: 'viewopt/cards/groupDirection',
        label: t('ui.view.opt.groupDirection'),
        icon: active.icon,
        hint: active.label,
        children: directions.map(({ value, label, selected }) =>
          choice(`viewopt/cards/groupDirection/${value}`, label, selected, () => {
            if (!selected) write.cards?.({ groupDirection: value })
          }),
        ),
      }
      cardRows.push({ ...direction, group: G_CARDS })
      groupChildren.unshift(direction)
    }
    if (layout !== 'columns') {
      const columns = view.cards?.columns
      cardRows.push({
        id: 'viewopt/cards/columns',
        label: t('ui.view.opt.cardsPerRow'),
        icon: 'lucide:columns-3',
        group: G_CARDS,
        hint: columns === undefined ? t('ui.view.opt.cardsAuto') : String(columns),
        children: [
          choice('viewopt/cards/columns/auto', t('ui.view.opt.cardsAuto'), columns === undefined, () =>
            write.cards?.({ columns: null }),
          ),
          ...Array.from({ length: 6 }, (_, i) => choice(`viewopt/cards/columns/${i + 1}`, String(i + 1), columns === i + 1, () =>
            write.cards?.({ columns: i + 1 }),
          )),
        ],
      })
      const masonry = view.cards?.masonry === true
      cardRows.push({
        id: 'viewopt/cards/masonry',
        label: t('ui.view.opt.masonry'),
        icon: 'lucide:layout-dashboard',
        group: G_CARDS,
        hint: masonry ? t('ui.view.opt.masonryOn') : t('ui.view.opt.masonryOff'),
        onActivate: () => write.cards?.({ masonry: !masonry }),
      })
    }
    const gallery = view.cards?.gallery
    const coverOn = gallery?.cover !== 'none'
    cardRows.push({
      id: 'viewopt/cards/cover',
      label: t('ui.view.opt.coverRow'),
      icon: 'lucide:image',
      group: G_CARDS,
      hint: coverOn ? t('ui.view.opt.coverOwn') : t('ui.view.opt.coverNone'),
      children: [
        choice('viewopt/cards/cover/own', t('ui.view.opt.coverOwn'), coverOn, () =>
          write.cards?.({ cover: 'own' }),
        ),
        choice('viewopt/cards/cover/none', t('ui.view.opt.coverNone'), !coverOn, () =>
          write.cards?.({ cover: 'none' }),
        ),
      ],
    })
    if (preset === 'gallery') {
      const titleOn = gallery?.title !== false
      cardRows.push({
        id: 'viewopt/cards/title',
        label: t('ui.view.opt.titleRow'),
        icon: 'lucide:type',
        group: G_CARDS,
        hint: titleOn ? t('ui.view.opt.galleryTitleShow') : t('ui.view.opt.galleryTitleHide'),
        children: [
          choice('viewopt/cards/title/show', t('ui.view.opt.galleryTitleShow'), titleOn, () =>
            write.cards?.({ title: true }),
          ),
          choice('viewopt/cards/title/hide', t('ui.view.opt.galleryTitleHide'), !titleOn, () =>
            write.cards?.({ title: false }),
          ),
        ],
      })
    }
    if (coverOn) {
      const assets = deps.fields().filter((f) => f.kind !== undefined && isImageAssetRow({ kind: f.kind, format: f.format }))
      const coverCurrent = gallery?.coverProp ?? ''
      cardRows.push({
        id: 'viewopt/cards/coverProp',
        label: t('ui.view.opt.coverField'),
        icon: 'lucide:image',
        group: G_CARDS,
        hint: coverCurrent === '' ? t('ui.view.opt.coverAuto') : (assets.find((f) => f.id === coverCurrent)?.label ?? fieldLabel(coverCurrent)),
        children: [
          { id: '', label: t('ui.view.opt.coverAuto') },
          ...assets.map((f) => ({ id: f.id, label: f.label, names: f.names })),
        ].map((o) =>
          choice(`viewopt/cards/coverProp/${o.id || 'auto'}`, o.label, o.id === coverCurrent, () =>
            write.cards?.({ coverProp: o.id }),
          ),
        ),
      })
      const ratio = cardCoverRatioOf(view)
      const ratios = [
        ['native', t('ui.view.opt.ratioNative')],
        ['16:9', t('ui.view.opt.ratioWide')],
        ['4:3', t('ui.view.opt.ratioFourThree')],
        ['1:1', t('ui.view.opt.ratioSquare')],
      ] as const
      cardRows.push({
        id: 'viewopt/cards/ratio',
        label: t('ui.view.opt.coverRatio'),
        icon: 'lucide:ratio',
        group: G_CARDS,
        hint: ratios.find(([id]) => id === ratio)?.[1] ?? ratio,
        children: ratios.map(([id, label]) =>
          choice(`viewopt/cards/ratio/${id}`, label, id === ratio, () => write.cards?.({ coverRatio: id })),
        ),
      })
    }
    rows.push(...cardRows)
  }

  /* ---------------------------------------------------------- 显示哪些内容 */

  const display = read.display
  const custom = display !== undefined
  const baseline = display ?? deps.displayDefaults?.() ?? []
  const candidatesDisplay = displayCandidatesOf(view, deps.fields())
  const onList = (k: string): boolean => candidatesDisplay.some((c) => c.key === k)
  const current = baseline.filter(onList)
  const unused = candidatesDisplay.filter((c) => !current.includes(c.key))
  const displayChildren: Row[] = [
    {
      id: 'viewopt/display/follow',
      label: t('ui.view.opt.followDecl'),
      icon: check(!custom),
      ...(!custom ? { keyHint: '✓' } : {}),
      tip: t('ui.view.opt.followDeclHint'),
      onActivate: () => write.display(null),
    },
    {
      id: 'viewopt/display/custom',
      label: t('ui.view.opt.customView'),
      icon: check(custom),
      ...(custom ? { keyHint: '✓' } : {}),
      tip: t('ui.view.opt.customViewHint'),
      children: [
        ...current.map((key, i) => {
          const c = candidatesDisplay.find((x) => x.key === key)
          const move = (to: number): void => {
            if (to < 0 || to >= current.length) return
            const next = [...current]
            ;[next[i], next[to]] = [next[to]!, next[i]!]
            write.display(next)
          }
          return {
            id: `viewopt/display/field/${key}`,
            label: c?.label ?? fieldLabel(key),
            icon: 'lucide:check',
            keepOpen: true,
            children: [
              {
                id: `viewopt/display/field/${key}/up`,
                label: t('ui.props.choice.moveUp'),
                icon: 'lucide:arrow-up',
                disabled: i === 0,
                keepOpen: true,
                onActivate: () => move(i - 1),
              },
              {
                id: `viewopt/display/field/${key}/down`,
                label: t('ui.props.choice.moveDown'),
                icon: 'lucide:arrow-down',
                disabled: i === current.length - 1,
                keepOpen: true,
                onActivate: () => move(i + 1),
              },
              {
                id: `viewopt/display/field/${key}/remove`,
                label: t('ui.view.opt.displayRemove'),
                icon: 'lucide:x',
                keepOpen: true,
                onActivate: () => write.display(current.filter((k) => k !== key)),
              },
            ],
          } satisfies Row
        }),
        ...unused.map(
          (c): Row => ({
            id: `viewopt/display/field/${c.key}`,
            label: c.label,
            icon: '',
            keepOpen: true,
            onActivate: () => write.display([...current, c.key]),
          }),
        ),
      ],
    },
  ]
  const declarationApplies = source.kind === 'children' && (view === null || view.kind === 'cards')
  if (declarationApplies && deps.openChildProps && deps.owner.kind === 'block') {
    displayChildren.push({
      id: 'viewopt/display/decl',
      label: t('ui.view.opt.editDecl'),
      icon: 'lucide:pencil',
      tip: t('ui.view.opt.editDeclHint'),
      onActivate: () => deps.openChildProps?.(deps.owner.kind === 'block' ? deps.owner.blockId : ''),
    })
  }
  if (axes.includes('display')) {
    rows.push({
      id: 'viewopt/display',
      label: t('ui.view.opt.whatToShow'),
      icon: 'lucide:list-tree',
      group: G_DISPLAY,
      hint: custom
        ? t('ui.view.opt.customCount', { count: String(display.length) })
        : t('ui.view.opt.followDecl'),
      tip: `${t('ui.view.opt.defaultHint')} ${t('ui.view.opt.emptyIsTitle')}`,
      children: displayChildren,
    })
  }

  return rows
}
