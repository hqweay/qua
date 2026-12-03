/**
 * **连接器的判据**：一份配置多处勾选、凭据不出本机、自动绑定的边界。
 *
 * 这一组是纯函数测试。最要紧的一条是「凭据不进导出」——
 * 它不是靠「记得别导出」，而是靠**导出路径拿不到它**（`exportable` 的入参类型里没有 secrets）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_CONNECTORS,
  KIND_DECLS,
  addConnector,
  autoBind,
  canChangeKind,
  declOf,
  exportable,
  flatValues,
  isHttpUrl,
  newConnectorId,
  removeConnector,
  resolveConnector,
  splitByDecl,
  updateConnector,
  validateConnector,
  type ConnectorState,
} from '../src/core/connectors/connectors.ts'

/**
 * 造一条填好的 S3 连接器。
 *
 * ⚠️ 返回 `{ state, secrets }`：密钥**不在** `state` 里（它住主进程钥匙串），
 * 所以测试要显式接住那一半——这正是「凭据不在渲染层」在测试上的样子。
 */
function s3(state: ConnectorState, name: string, id?: string): { state: ConnectorState; secrets: Record<string, string> } {
  const withOne = addConnector(state, { kind: 's3', name, id })
  const rec = withOne.records[withOne.records.length - 1]!
  return updateConnector(
    withOne,
    rec.id,
    {
      endpoint: 'https://s3.example.test',
      region: 'us-east-1',
      bucket: 'b',
      prefix: 'qua',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
      forcePathStyle: 'true',
    },
    name,
  )
}

/** 只要 state 的简写（多数测试不关心那一半密钥） */
function s3s(state: ConnectorState, name: string, id?: string): ConnectorState {
  return s3(state, name, id).state
}

test('同一种 kind 可以有多个实例（引用必须按 id）', () => {
  let s = s3s(EMPTY_CONNECTORS, '个人桶', 'c1')
  s = s3s(s, '工作桶', 'c2')
  assert.equal(s.records.length, 2)
  assert.deepEqual(s.records.map((r) => r.id), ['c1', 'c2'])
  assert.deepEqual(s.records.map((r) => r.name), ['个人桶', '工作桶'])
})

test('kind 声明是唯一事实源（UI 与校验都从它派生）', () => {
  const decl = declOf('s3')
  assert.ok(decl)
  const keys = decl!.fields.map((f) => f.key)
  assert.deepEqual(keys, ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey', 'forcePathStyle'])
  assert.equal(declOf('nope'), null, '未知 kind ⇒ null（读路径降级，不抛）')
})

/* ------------------------------------------------------------ 凭据分离（最要紧） */

test('splitByDecl：密钥进 secrets，其余进 config（键不重叠）', () => {
  const { config, secretFields, secrets } = splitByDecl('s3', {
    endpoint: 'https://x.test',
    bucket: 'b',
    secretAccessKey: 'SK',
  })
  assert.equal(config.secretAccessKey, undefined, '密钥绝不能留在 config 里')
  assert.equal(secrets.secretAccessKey, 'SK')
  assert.equal(config.endpoint, 'https://x.test')
  assert.deepEqual(secretFields, ['secretAccessKey'], '记录里只留「哪些槽有值」')
  // 键不重叠：config 里没有一个键同时出现在 secrets 里
  for (const k of Object.keys(config)) assert.equal(secrets[k], undefined)
})

test('exportable：导出里没有任何密钥值', () => {
  const s = s3s(EMPTY_CONNECTORS, '桶', 'c1')
  const out = exportable(s)
  const text = JSON.stringify(out)
  assert.equal(text.includes('"SK"'), false, '导出必须不含密钥值')
  /**
   * 字段**名**（`secretFields`）可以出现：它是元信息（「这一格有值」），不是凭据。
   * 而且它有用——新机器据此知道「要填哪些」。
   * 判据是「导出里有没有值」，不是「有没有字面量」。
   */
  assert.equal(out.records[0]!.config.secretAccessKey, undefined, 'config 里没有密钥位')
  assert.deepEqual(out.records[0]!.secretFields, ['secretAccessKey'], '只有元信息')
  // 但非密钥字段要在（导出是为了重建连接器，不是重建凭据）
  assert.equal(out.records[0]!.config.bucket, 'b')
})

test('exportable：入参类型里根本没有 secrets（结构上拿不到）', () => {
  // 这条是「判据」而不是「行为」：`exportable` 只接 `ConnectorState` 并只读 records。
  // 传一份只有 records 的对象也能跑 —— 证明它不依赖 secrets。
  const out = exportable({ records: [{ id: 'c1', kind: 's3', name: 'x', config: { bucket: 'b' } }], secrets: {} })
  assert.equal(out.records.length, 1)
  assert.deepEqual(Object.keys(out.records[0]!), ['id', 'kind', 'name', 'config'])
})

/* ------------------------------------------------------------ 新增 */

test('新增连接器：可预设非密钥值（新前缀默认库 id），但预设不了密钥', () => {
  const prefix = 'a'.repeat(32)
  const s = addConnector(EMPTY_CONNECTORS, {
    kind: 's3',
    name: 'x',
    id: 'c1',
    config: { prefix, secretAccessKey: 'leak' },
  })
  const rec = s.records[0]!
  assert.equal(rec.config.prefix, prefix, '调用方预设的非密钥值生效')
  assert.equal(rec.config.region, 'us-east-1', '没预设的仍取声明缺省')
  assert.equal('secretAccessKey' in rec.config, false, '密钥没有进 config 的路（调用方传了也不收）')
  assert.equal(rec.secretFields, undefined, '预设不制造「密钥槽有值」的假象')
})

/* ------------------------------------------------------------ 校验 */

test('校验：必填缺失逐项报出（含密钥）', () => {
  const s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: '空的', id: 'c1' })
  const issues = validateConnector(s.records[0]!)
  const fields = issues.map((i) => i.field)
  assert.ok(fields.includes('endpoint'))
  assert.ok(fields.includes('bucket'))
  assert.ok(fields.includes('secretAccessKey'), '密钥缺失也必须报 —— 否则「保存成功但连不上」')
})

test('校验：名字为空要报', () => {
  const s = s3s(EMPTY_CONNECTORS, '  ', 'c1')
  assert.ok(validateConnector(s.records[0]!).some((i) => i.field === 'name'))
})

test('校验：URL 形状（挡住 new URL 的宽容解析）', () => {
  assert.equal(isHttpUrl('https://s3.example.test'), true)
  assert.equal(isHttpUrl('http://127.0.0.1:9000'), true)
  assert.equal(isHttpUrl('https://a b.test'), false, '含空白 ⇒ 不合法（new URL 会把空格编码后说合法）')
  assert.equal(isHttpUrl('ftp://x.test'), false, '只认 http(s)')
  assert.equal(isHttpUrl('s3.example.test'), false, '缺协议 ⇒ 不合法')
})

test('校验：select 的值域', () => {
  let s = s3s(EMPTY_CONNECTORS, 'x', 'c1')
  s = updateConnector(s, 'c1', { ...flatValues(s, 'c1'), forcePathStyle: 'maybe' }, 'x').state
  assert.ok(validateConnector(s.records[0]!).some((i) => i.field === 'forcePathStyle'))
})

/* ------------------------------------------------------------ 解析引用 */

test('解析：成功时只给记录（密钥不在这层）', () => {
  const s = s3s(EMPTY_CONNECTORS, '桶', 'c1')
  const r = resolveConnector(s, { connectorId: 'c1' })
  assert.equal(r.ok, true)
  const value = (r as { value: { record: Record<string, unknown> } }).value
  assert.deepEqual(Object.keys(value), ['record'], '解析结果里没有密钥位 —— 结构性拿不到')
})

test('解析：引用被删 ⇒ missing（悬空是确定行为，不是崩溃）', () => {
  const s = s3s(EMPTY_CONNECTORS, '桶', 'c1')
  const gone = removeConnector(s, 'c1')
  const r = resolveConnector(gone, { connectorId: 'c1' })
  assert.equal(r.ok, false)
  assert.equal((r as { reason: string }).reason, 'missing')
})

test('解析：没填全 ⇒ incomplete（换机器后密钥不在，正是这一档）', () => {
  const s = s3s(EMPTY_CONNECTORS, '桶', 'c1')
  // 模拟「配置跟过来了、密钥没跟过来」：元信息说没填过密钥
  const moved: ConnectorState = {
    records: s.records.map((r) => ({ ...r, secretFields: [] })),
  }
  const r = resolveConnector(moved, { connectorId: 'c1' })
  assert.equal(r.ok, false)
  assert.equal((r as { reason: string }).reason, 'incomplete')
})

test('解析：未知 kind ⇒ unknown-kind（更新版写的，这台认不出）', () => {
  const s: ConnectorState = { records: [{ id: 'x', kind: 'future-thing', name: 'f', config: {} }], secrets: {} }
  const r = resolveConnector(s, { connectorId: 'x' })
  assert.equal(r.ok, false)
  assert.equal((r as { reason: string }).reason, 'unknown-kind')
})

test('解析：undefined 引用 ⇒ missing（未选择与找不到是同一档）', () => {
  const r = resolveConnector(EMPTY_CONNECTORS, undefined)
  assert.equal((r as { reason: string }).reason, 'missing')
})

/* ------------------------------------------------------------ 自动绑定 */

test('自动绑定：同类恰好一个 ⇒ 绑上', () => {
  const s = s3s(EMPTY_CONNECTORS, '桶', 'c1')
  const bound = autoBind(s, [{ slot: 'sync', kind: 's3' }], {})
  assert.deepEqual(bound, { sync: { connectorId: 'c1' } })
})

test('自动绑定：同类多个 ⇒ 不绑（选择是用户的决定）', () => {
  let s = s3s(EMPTY_CONNECTORS, 'A', 'c1')
  s = s3s(s, 'B', 'c2')
  assert.deepEqual(autoBind(s, [{ slot: 'sync', kind: 's3' }], {}), {}, '多个时替他挑第一个是错的')
})

test('自动绑定：同类零个 ⇒ 不绑', () => {
  assert.deepEqual(autoBind(EMPTY_CONNECTORS, [{ slot: 'sync', kind: 's3' }], {}), {})
})

test('自动绑定：已有选择永不被覆盖', () => {
  let s = s3s(EMPTY_CONNECTORS, 'A', 'c1')
  s = s3s(s, 'B', 'c2')
  const bound = autoBind(s, [{ slot: 'sync', kind: 's3' }], { sync: { connectorId: 'c1' } })
  assert.deepEqual(bound, {}, '已经选过了就不动 —— 否则加第二个桶会悄悄换掉现有同步')
})

test('自动绑定：kind 不符的不算候选', () => {
  const s: ConnectorState = {
    records: [{ id: 'x', kind: 'other', name: 'o', config: {} }],
    secrets: {},
  }
  assert.deepEqual(autoBind(s, [{ slot: 'sync', kind: 's3' }], {}), {})
})

/* ------------------------------------------------------------ 增删改 */

test('增：按声明填缺省值（密钥不预填）', () => {
  const s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: '新', id: 'c1' })
  const rec = s.records[0]!
  assert.equal(rec.config.region, 'us-east-1', '缺省值来自声明')
  assert.equal(rec.config.forcePathStyle, 'true')
  assert.equal(rec.secretFields, undefined, '密钥不预填 —— 元信息里也没有')
})

test('改：整份扁平表单写回，密钥被拆到返回值那一半', () => {
  let s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: 'x', id: 'c1' })
  const r = updateConnector(s, 'c1', { endpoint: 'https://y.test', secretAccessKey: 'NEW' }, '新名字')
  assert.equal(r.state.records[0]!.name, '新名字')
  assert.equal(r.state.records[0]!.config.endpoint, 'https://y.test')
  assert.equal(r.state.records[0]!.config.secretAccessKey, undefined, '密钥绝不进 config')
  assert.deepEqual(r.secrets, { secretAccessKey: 'NEW' }, '密钥在另一半（交给钥匙串）')
  assert.deepEqual(r.state.records[0]!.secretFields, ['secretAccessKey'], '记录里只有「填过没有」')
})

test('改：不带密钥值的写回不抹掉「密钥填过没有」的元信息', () => {
  let s = addConnector(EMPTY_CONNECTORS, { kind: 's3', name: 'x', id: 'c1' })
  // 第一次：填入密钥（值交给钥匙串）
  const first = updateConnector(s, 'c1', { ...flatValues(s, 'c1'), secretAccessKey: 'SK' }, 'x')
  s = first.state
  // 第二次：只改普通字段——值里没有密钥，不能被当成「清掉」
  const second = updateConnector(s, 'c1', { ...flatValues(s, 'c1'), endpoint: 'https://new.test' }, 'x')
  assert.deepEqual(second.state.records[0]!.secretFields, ['secretAccessKey'], '元信息要留着')
  assert.deepEqual(second.secrets, {}, '没有新密钥，就不要再往钥匙串写一次')
  // 改名同理
  const renamed = updateConnector(second.state, 'c1', flatValues(second.state, 'c1'), '新名字')
  assert.deepEqual(renamed.state.records[0]!.secretFields, ['secretAccessKey'])
})

test('改：不存在的 id ⇒ 原样返回（不抛）', () => {
  const s = s3s(EMPTY_CONNECTORS, 'x', 'c1')
  const r = updateConnector(s, 'nope', {}, 'y')
  assert.equal(r.state, s)
  assert.deepEqual(r.secrets, {})
})

test('删：记录走掉（凭据由装配层按集合差吊销）', () => {
  const s = s3s(EMPTY_CONNECTORS, 'x', 'c1')
  const gone = removeConnector(s, 'c1')
  assert.equal(gone.records.length, 0)
  // 凭据不在这层，所以「一起删」是装配层算集合差的事 —— 这里只钉记录
})

test('kind 不可改：只接受同 kind', () => {
  assert.equal(canChangeKind('s3', 's3'), true)
  assert.equal(canChangeKind('s3', 'other'), false)
})

test('id 生成：32 位 hex，且不重复', () => {
  const a = newConnectorId()
  const b = newConnectorId()
  assert.match(a, /^[0-9a-f]{32}$/)
  assert.notEqual(a, b)
})

test('flatValues：只给非密钥值（密钥不给值，用户重填时覆盖）', () => {
  const s = s3s(EMPTY_CONNECTORS, 'x', 'c1')
  const flat = flatValues(s, 'c1')
  assert.equal(flat.bucket, 'b')
  assert.equal(flat.secretAccessKey, undefined, '渲染层拿不到密钥值 —— 它本来就不在这层')
})

/* ------------------------------------------------------------ 声明表本身 */

test('声明表：kind 唯一，且每个 kind 至少有一个密钥字段（当前只有 s3）', () => {
  const kinds = KIND_DECLS.map((d) => d.kind)
  assert.equal(new Set(kinds).size, kinds.length, 'kind 必须唯一')
  for (const d of KIND_DECLS) {
    assert.ok(d.fields.length > 0, `${d.kind} 必须有字段`)
    assert.ok(d.fields.some((f) => f.secret), `${d.kind} 应当有密钥字段（凭据不出本机的前提）`)
  }
})
