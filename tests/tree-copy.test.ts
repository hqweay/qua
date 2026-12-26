/**
 * **复制子树：哪些格随副本走、哪些不走**（`core/tree.ts` 的 `contentProps`）。
 *
 * 判据一句话：**复制的是内容，不是身份**。
 *
 * | 格 | 走吗 | 为什么 |
 * |---|---|---|
 * | `_mounts` | **走**（local 深拷） | 它是「这块配了哪几栏」，属于内容 |
 * | 正文里的引用 run 与 `_look` | **走**（内容/位置选择原样） | 副本仍是一次「指向那一块」的露面 |
 * | `_query` | **不走** | 它是身份（「这是一个查询」），两个同源查询块会互相打架 |
 * | `_views`／`_activeView` | **查询块不走**／普通块走 | 没有源的视图配置没有意义 |
 *
 * 走错的后果都不报错：多带一格＝副本变成一个「看起来像、但不是」的东西；
 * 少带一格＝副本丢了用户配好的东西。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTIVE_VIEW_PROP,
  LOOK_PROP,
  MOUNTS_PROP,
  VIEWS_PROP,
  cloneSubtree,
  type Block,
  type MountEntry,
} from '../src/core/index.ts'
import { plainText, textRuns } from '../src/core/model/runs.ts'

const mk = (id: string, text: string, props?: Record<string, unknown>): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...(props ? { props } : {}),
})

const copyOf = (b: Block): Block => cloneSubtree(b).block

test('`_mounts` 随块走：local 的 spec 深拷（改副本不动原件）；linked 栏已退场', () => {
  const spec = { where: { text: '待办' } }
  const entries: MountEntry[] = [
    { id: 't-1', kind: 'local', label: '我的', spec, views: [] },
    // 旧形状：读路径丢掉它，不把指针带进副本
    { id: 't-2', kind: 'linked', block: 'q-1', view: 'v-1' } as unknown as MountEntry,
  ]
  const host = mk('h', '宿主', { [MOUNTS_PROP]: entries })
  const copy = copyOf(host)
  const got = copy.props?.[MOUNTS_PROP] as MountEntry[]
  assert.equal(got.length, 1, '只有 local 栏跟着走')
  const local = got[0] as Extract<MountEntry, { kind: 'local' }>
  assert.deepEqual(local.spec, spec, '内容一样')
  assert.notEqual(local.spec, spec, '但是两份：改副本的条件不该动到原件')
  assert.equal(local.id, 't-1', 'id 是「这一栏」的身份，复制内容不换它')
})

test('引用 run 与 `_look` 原样保留（副本仍是一次「指向那一块」的露面）', () => {
  const block = mk('e', '', { [LOOK_PROP]: 'v-1' })
  block.content = [{ id: 'r1', t: 'ref', to: 'a' }]
  const copy = copyOf(block)
  assert.equal(copy.content.length, 1)
  assert.equal(copy.content[0]?.t, 'ref')
  if (copy.content[0]?.t === 'ref') assert.equal(copy.content[0].to, 'a')
  assert.equal(copy.props?.[LOOK_PROP], 'v-1')
})

test('`_query` 不走（身份不可复制：两个同源查询块会互相打架）', () => {
  const q = mk('q', '本页的待办', { _query: { where: { text: '待办' } } })
  const copy = copyOf(q)
  assert.equal(copy.props?._query, undefined)
  assert.equal(plainText(copy.content), '本页的待办', '正文（名字）照抄')
})

test('视图配置：查询块副本**一起剥**（没有源的视图没有意义）；普通块副本**留着**', () => {
  const q = mk('q', '查询', {
    _query: { where: { text: '待办' } },
    [VIEWS_PROP]: [{ id: 'v-1', kind: 'table' }],
    [ACTIVE_VIEW_PROP]: 'v-1',
  })
  const qCopy = copyOf(q)
  assert.equal(qCopy.props?.[VIEWS_PROP], undefined)
  assert.equal(qCopy.props?.[ACTIVE_VIEW_PROP], undefined)

  const plain = mk('p', '容器', {
    [VIEWS_PROP]: [{ id: 'v-1', kind: 'table' }],
    [ACTIVE_VIEW_PROP]: 'v-1',
  })
  const pCopy = copyOf(plain)
  assert.equal((pCopy.props?.[VIEWS_PROP] as unknown[] | undefined)?.length, 1, '普通块的子块跟着复制 ⇒ 视图仍然成立')
  assert.equal(pCopy.props?.[ACTIVE_VIEW_PROP], 'v-1')
})

test('副本不留空属性袋：一格都没剩 ⇒ `props` 直接没有', () => {
  // 只有 `_date`（身份）：剥掉之后什么都不剩
  const day = mk('j', '', { _date: '2026-10-26' })
  assert.equal(copyOf(day).props, undefined)
})
