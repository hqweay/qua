/**
 * 一次性条件形状迁移：旧落盘条件 -> 当前原子形状。
 *
 * 只改形状，不做完整校验（坏条件留给读侧显式降级）；新形状原样返回。
 * `{today}` 收进相对日期值位、`{text:{match}}` 独立成 `{search}`、
 * `ref.path` 独立成 `{related}`；`_type` 的派生身份值回到 `{role}` 轴。
 */
type RawRecord = Record<string, unknown>

function asRecord(v: unknown): RawRecord | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as RawRecord) : null
}

const OP_PRECEDENCE = ['exists', 'empty', 'eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte'] as const

const IDENTITY_ROLE: Record<string, string> = {
  journal: 'journal',
  page: 'page',
  tag: 'tag',
  doc: 'doc',
  query: 'query',
  def: 'schema',
}

function singleKey(n: RawRecord): string | null {
  const keys = Object.keys(n)
  return keys.length === 1 ? keys[0]! : null
}

function migrateProp(prop: RawRecord): unknown {
  const id = prop.id
  if (typeof id !== 'string' || id === '') return { prop }
  const opKey = OP_PRECEDENCE.find((k) => k in prop)
  if (opKey === undefined) return { prop }
  const value = prop[opKey]
  if (id === '_date' && (opKey === 'exists' || opKey === 'empty')) {
    const isJournal = opKey === 'exists' ? value === true : value === false
    return isJournal ? { role: 'journal' } : { not: { role: 'journal' } }
  }
  if (id === '_type') {
    if ((opKey === 'exists' || opKey === 'empty') && typeof value === 'boolean') {
      const always = opKey === 'exists' ? value : !value
      return always ? { all: [] } : { any: [] }
    }
    if ((opKey === 'eq' || opKey === 'neq') && typeof value === 'string') {
      const role = IDENTITY_ROLE[value]
      if (role !== undefined) return opKey === 'eq' ? { role } : { not: { role } }
    }
  }
  if (id === '_kind' && (opKey === 'exists' || opKey === 'empty')) {
    const isSchema = opKey === 'exists' ? value === true : value === false
    return isSchema ? { role: 'schema' } : { not: { role: 'schema' } }
  }
  if (id === '_tags') {
    if ((opKey === 'eq' || opKey === 'neq') && typeof value === 'string' && value !== '') {
      return opKey === 'eq'
        ? { tag: value }
        : { all: [{ prop: { id: '_tags', exists: true } }, { not: { tag: value } }] }
    }
    if (opKey === 'exists' || opKey === 'empty') {
      const hasTags = opKey === 'exists' ? value === true : value === false
      return hasTags ? { prop: { id, exists: true } } : { not: { prop: { id, exists: true } } }
    }
  }
  return { prop: { id, [opKey]: value } }
}

/** 旧条件节点 -> 当前形状；认不出的分支原样返回，由读侧判非法。 */
export function migrateQueryNode(raw: unknown): unknown {
  const rec = asRecord(raw)
  if (!rec) return raw
  const key = singleKey(rec)
  if (key === null) return raw
  if (key === 'all' || key === 'any') {
    const list = rec[key]
    if (!Array.isArray(list)) return raw
    const migrated = list.map(migrateQueryNode)
    if (key === 'all' && migrated.length === 2) {
      const [first, second] = migrated
      const r = asRecord(first)
      const d = asRecord(second)
      const dProp = d ? asRecord(d.prop) : null
      if (r && r.role === 'journal' && dProp && dProp.id === '_date' && 'eq' in dProp && Object.keys(dProp).length === 2) {
        return second
      }
    }
    return { [key]: migrated }
  }
  if (key === 'not' || key === 'up' || key === 'down' || key === 'near') {
    return { [key]: migrateQueryNode(rec[key]) }
  }
  if (key === 'today') {
    const today = asRecord(rec.today)
    if (today && typeof today.offset === 'number' && Number.isFinite(today.offset)) {
      return { prop: { id: '_date', eq: { rel: { days: Math.trunc(today.offset) } } } }
    }
    return raw
  }
  if (key === 'text') {
    const text = asRecord(rec.text)
    if (text && typeof text.match === 'string') {
      return { search: { match: text.match, ...(text.exact === true ? { exact: true } : {}) } }
    }
    return raw
  }
  if (key === 'ref') {
    const ref = asRecord(rec.ref)
    if (!ref) return raw
    if (typeof ref.to === 'string' && typeof ref.path === 'string') {
      return { related: { to: ref.to, path: ref.path } }
    }
    if (typeof ref.to === 'string' && ref.kind === undefined && ref.path === undefined) {
      return { ref: ref.to }
    }
    const { path: _path, ...rest } = ref
    return { ref: rest }
  }
  if (key === 'prop') {
    const prop = asRecord(rec.prop)
    return prop ? migrateProp(prop) : raw
  }
  return raw
}

/** 旧 `QuerySpec` 值（`_query` 属性）-> 当前形状；`where` 缺失/坏形状原样交回。 */
export function migrateQuerySpecValue(raw: unknown): unknown {
  const rec = asRecord(raw)
  if (!rec || !('where' in rec)) return raw
  const where = migrateQueryNode(rec.where)
  return where === rec.where ? raw : { ...rec, where }
}

function migrateRollupPart(raw: unknown): unknown {
  const rec = asRecord(raw)
  if (!rec || !('where' in rec)) return raw
  const where = migrateQueryNode(rec.where)
  return where === rec.where ? raw : { ...rec, where }
}

function migrateRollup(raw: unknown): unknown {
  const rec = asRecord(raw)
  const measure = rec ? asRecord(rec.measure) : null
  if (!rec || !measure) return raw
  const nextMeasure =
    measure.kind === 'ratio'
      ? {
          ...measure,
          numerator: migrateRollupPart(measure.numerator),
          denominator: migrateRollupPart(measure.denominator),
        }
      : migrateRollupPart(measure)
  return nextMeasure === measure ? raw : { ...rec, measure: nextMeasure }
}

function migrateAutomation(raw: unknown): unknown {
  const rec = asRecord(raw)
  if (!rec) return raw
  const triggers = Array.isArray(rec.triggers)
    ? rec.triggers.map((t) => {
        const tr = asRecord(t)
        if (!tr || !('query' in tr)) return t
        const query = migrateQueryNode(tr.query)
        return query === tr.query ? t : { ...tr, query }
      })
    : rec.triggers
  const branches = Array.isArray(rec.branches)
    ? rec.branches.map((b) => {
        const br = asRecord(b)
        if (!br || !('when' in br)) return b
        const when = migrateQueryNode(br.when)
        return when === br.when ? b : { ...br, when }
      })
    : rec.branches
  return triggers === rec.triggers && branches === rec.branches ? raw : { ...rec, triggers, branches }
}

/** 块属性里的条件形状一起迁（`_query`／`_views[].filter`／`_defaultFilter`／`_rollup`／`_automation`）。 */
export function migrateQueryProps(raw: unknown): unknown {
  const initial = asRecord(raw)
  if (!initial) return raw
  let out = initial
  const patch = (key: string, value: unknown): void => {
    if (value !== out[key]) out = { ...out, [key]: value }
  }
  if ('_query' in out) patch('_query', migrateQuerySpecValue(out._query))
  if ('_defaultFilter' in out) patch('_defaultFilter', migrateQueryNode(out._defaultFilter))
  if ('_rollup' in out) patch('_rollup', migrateRollup(out._rollup))
  if ('_automation' in out) patch('_automation', migrateAutomation(out._automation))
  const viewsEntry = Object.entries(out).find(([key]) => key === '_views')
  const rawViews = viewsEntry?.[1]
  if (Array.isArray(rawViews)) {
    const views = rawViews.map((v) => {
      const view = asRecord(v)
      if (!view || !('filter' in view)) return v
      const filter = migrateQueryNode(view.filter)
      return filter === view.filter ? v : { ...view, filter }
    })
    patch('_views', views)
  }
  return out === initial ? raw : out
}
