/**
 * **执行一条用户 SQL**：只读打开、只露六张表、限内存限条数。
 *
 * ## 为什么用户读不到底表
 *
 * 授权回调的最后一个参数是「正在展开哪张视图」，但同名 CTE 也会报成那个名字
 * （`with blocks as (select * from Block) …`），所以不能按公开名放行。做法是两层：
 * 真正碰底表的是一层**随机名**视图，公开名只是它的转发；底表只认随机名，而用户猜不到。
 *
 * ## 时限不在这里
 *
 * `node:sqlite` 是同步的，一条死循环会占住整个线程，自己掐不断自己 ⇒ 本函数只许在
 * 可以被整个杀掉的进程里跑（`electron/sql-runner.ts`），不进写库的宿主，也不进主进程。
 */
import { randomBytes } from 'node:crypto'
import { DatabaseSync, constants as C } from 'node:sqlite'
import { SQL_PARAM_NAMES } from '../../core/fixtures/sql-params.ts'
import { DB_TABLES, META_KEYS } from '../../core/identity/library.ts'
import { sqlParams, type SqlCell, type SqlErrorCode, type SqlReply, type SqlRequest } from '../../core/query/sql.ts'
import { PUBLIC_VIEWS } from './public-views.ts'

export const MAX_ROWS = 500
const MAX_BYTES = 2_000_000
/** 画不下之后只数不留，数到这里为止 */
const MAX_COUNT = 100_000
const MAX_CELL = 2_000
/** 单个值与整条查询各一道上限：前者拦「造一个巨大的字符串」，后者拦「攒很多中间结果」 */
const MAX_VALUE = 8_000_000
const HEAP_LIMIT = 128 * 1024 * 1024

/** 只会造大块数据或泄露构建信息的函数 */
const DENIED_FUNCTIONS = new Set([
  'randomblob', 'zeroblob', 'load_extension', 'sqlite_offset', 'sqlite_source_id',
  'sqlite_compileoption_get', 'sqlite_compileoption_used',
])

function installViews(db: DatabaseSync): string {
  const secret = `v${randomBytes(12).toString('hex')}_`
  for (const [name, body] of Object.entries(PUBLIC_VIEWS)) {
    db.exec(`create temp view ${secret}${name} as ${body}`)
    db.exec(`create temp view ${name} as select * from temp.${secret}${name}`)
  }
  return secret
}

function authorize(db: DatabaseSync, secret: string): void {
  const real = new Set(
    (db.prepare("select lower(name) as n from main.sqlite_master where type in ('table', 'view')").all() as { n: string }[]).map((r) => r.n),
  )
  const isPublic = (v: string | null): boolean => v !== null && Object.hasOwn(PUBLIC_VIEWS, v)
  const isInner = (v: string | null): boolean => v !== null && v.startsWith(secret)
  db.setAuthorizer((op, a1, a2, schema, via) => {
    if (op === C.SQLITE_SELECT || op === C.SQLITE_RECURSIVE) return C.SQLITE_OK
    if (op === C.SQLITE_FUNCTION) return DENIED_FUNCTIONS.has(String(a2).toLowerCase()) ? C.SQLITE_DENY : C.SQLITE_OK
    if (op !== C.SQLITE_READ) return C.SQLITE_DENY
    if (isInner(via)) return C.SQLITE_OK
    if (schema === 'temp') return isPublic(a1) || (isInner(a1) && isPublic(via)) ? C.SQLITE_OK : C.SQLITE_DENY
    const table = String(a1).toLowerCase()
    // `count(*)` 这类不点名列的读取不带库名：是真表就拒绝，否则是用户自己的 CTE
    if (schema === null) return /^(sqlite|pragma)_/.test(table) || real.has(table) ? C.SQLITE_DENY : C.SQLITE_OK
    return table === 'json_each' || table === 'json_tree' ? C.SQLITE_OK : C.SQLITE_DENY
  })
}

function cellOf(v: unknown): SqlCell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return v
  if (typeof v === 'bigint') return String(v)
  if (typeof v === 'string') return v.length > MAX_CELL ? `${v.slice(0, MAX_CELL)}…` : v
  return '…'
}

function codeOf(message: string): SqlErrorCode {
  if (/not authorized|is prohibited|readonly database/.test(message)) return 'forbidden'
  if (/out of memory|string or blob too big/.test(message)) return 'too-big'
  return 'sql'
}

export function runUserSql(file: string, req: SqlRequest): SqlReply {
  const builtin: readonly string[] = Object.values(SQL_PARAM_NAMES).flat()
  const unknown = sqlParams(req.sql).find((p) => !builtin.includes(p) && !Object.hasOwn(req.values, p))
  if (unknown !== undefined) return { status: 'error', code: 'unknown-param', detail: unknown }

  let db: DatabaseSync
  try {
    // 写库的宿主在另一个进程：撞上它收尾那一瞬要等一等，不报「数据库被锁」
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000, limits: { length: MAX_VALUE } })
  } catch (e) {
    return { status: 'error', code: 'unavailable', detail: e instanceof Error ? e.message : String(e) }
  }
  let secret = ''
  try {
    db.exec(`pragma hard_heap_limit = ${HEAP_LIMIT}`)
    const state = db.prepare(`select value from main.${DB_TABLES.meta} where key = ?`).get(META_KEYS.derivedState) as { value?: unknown } | undefined
    // 上下级与删除状态都住派生表：没建好就查，会得到一张看着正常的空表
    if (state?.value !== 'ready') return { status: 'indexing' }
    const page = req.self === null
      ? undefined
      : (db.prepare(`select root from main.${DB_TABLES.blockIndex} where block = ?`).get(req.self) as { root?: string } | undefined)
    secret = installViews(db)
    authorize(db, secret)

    const st = db.prepare(req.sql)
    st.setReturnArrays(true)
    st.setAllowUnknownNamedParameters(true)
    const columns = st.columns().map((c) => c.name)
    const rows: SqlCell[][] = []
    let bytes = 0
    let total = 0
    let full = false
    const known = { today: req.today, self: req.self, page: page?.root ?? null }
    const values: Record<string, SqlCell> = { ...req.values }
    Object.assign(values, Object.fromEntries(
      Object.entries(SQL_PARAM_NAMES).flatMap(([k, names]) => names.map((n) => [n, known[k as keyof typeof known]])),
    ))
    for (const raw of st.iterate(values) as Iterable<unknown>) {
      total++
      if (!full) {
        const row = (raw as unknown[]).map(cellOf)
        bytes += row.reduce<number>((n, c) => n + (typeof c === 'string' ? c.length : 8), 0)
        full = rows.length >= MAX_ROWS || bytes > MAX_BYTES
        if (!full) rows.push(row)
      }
      if (total >= MAX_COUNT) return { status: 'ok', columns, rows, total, exact: false }
    }
    return { status: 'ok', columns, rows, total, exact: true }
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).replaceAll(secret === '' ? '\u0000' : secret, '')
    return { status: 'error', code: codeOf(message), detail: message }
  } finally {
    db.close()
  }
}
