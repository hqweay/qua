/**
 * `{asset}` 谓词：**图 / 书是同一块形状的两种身体能力**，不是两个类型。
 *
 * 钉三件事：
 *   ① 判定只认「`core/asset` 且 `_asset` 非空」＋注入的 mime 能力（`_asset` 写歪的普通块不算身体）；
 *   ② 没注入读面 ⇒ 不命中（不把「字节还没到」说成「不是书」）；
 *   ③ 条件树往返与 chip 人话不丢这一行（拆不动就退回 JSON 也算丢）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSET_TYPE,
  BlockStore,
  canonicalSpec,
  isQueryNode,
  mkBlock,
  runQuery,
  specOfTree,
  treeOfSpec,
  type Block,
  type QuerySpec,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { queryChips } from '../src/ui/query/query-builder.ts'

const asset = (id: string, hash: string): Block => ({
  ...mkBlock(id, { props: { _type: ASSET_TYPE, _asset: hash } }),
  id,
})

const book = asset('book', 'h-book')
const image = asset('image', 'h-image')
const unknown = asset('unknown', 'h-unknown')
/** 外部来源的能力来自 `_ref.mime`，不需要资产索引也能判定 */
const externalVideo: Block = {
  ...mkBlock('external-video', {
    props: {
      _type: ASSET_TYPE,
      _ref: { root: 'abcd1234', path: 'lecture.mp4', mime: 'video/mp4', size: 12, mtime: 1 },
    },
  }),
  id: 'external-video',
}
/** `_asset` 落在普通块上不是身体：渲染与查询共用同一条判据 */
const stray: Block = { ...mkBlock('stray', { props: { _asset: 'h-book' } }), id: 'stray' }
const blocks = [book, image, unknown, stray, externalVideo]

const lookup = (hash: string): 'image' | 'book' | 'video' | null =>
  hash === 'h-book' ? 'book' : hash === 'h-image' ? 'image' : null

const ids = (where: QuerySpec['where'], withLookup: boolean): string[] =>
  runQuery({ where }, { blocks, ...(withLookup ? { assetKindOf: lookup } : {}) }).map((h) => h.blockId)

test('{asset:book} 只命中与资产索引一致的那几块', () => {
  assert.deepEqual(ids({ asset: 'book' }, true), ['book'])
  assert.deepEqual(ids({ asset: 'image' }, true), ['image'])
  // 未知 mime ⇒ 谁都不命中；_asset 写歪的普通块不是身体
  assert.deepEqual(ids({ asset: 'book' }, true).includes('stray'), false)
  assert.deepEqual(ids({ asset: 'book' }, true).includes('unknown'), false)
  // 外部来源不需要索引：mime 随引用快照走；没有索引读面也照样命中
  assert.deepEqual(ids({ asset: 'video' }, true), ['external-video'])
  assert.deepEqual(ids({ asset: 'video' }, false), ['external-video'])
})

test('否定与组合：不是书 ≠ 不是资产', () => {
  const notBook = ids({ not: { asset: 'book' } }, true)
  assert.ok(notBook.includes('image'))
  assert.ok(!notBook.includes('book'))
  // 两问两答：有身体 且 是书 = 书；单问「有身体」= 三个资产块
  assert.deepEqual(ids({ all: [{ prop: { id: '_type', eq: ASSET_TYPE } }, { asset: 'book' }] }, true), ['book'])
  assert.deepEqual(ids({ prop: { id: '_type', eq: ASSET_TYPE } }, true).sort(), ['book', 'external-video', 'image', 'unknown'])
})

test('远程来源同样按媒体能力命中：视频与直接音频分开', () => {
  const remoteVideo: Block = {
    ...mkBlock('视频', {
      props: { _type: ASSET_TYPE, _remote: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    }),
    id: 'remote-video',
  }
  const remoteAudio: Block = {
    ...mkBlock('播客', {
      props: { _type: ASSET_TYPE, _remote: 'https://cdn.example.com/podcast.mp3' },
    }),
    id: 'remote-audio',
  }
  const rows = [remoteVideo, remoteAudio]
  assert.deepEqual(runQuery({ where: { asset: 'video' } }, { blocks: rows }).map((h) => h.blockId), ['remote-video'])
  assert.deepEqual(runQuery({ where: { asset: 'audio' } }, { blocks: rows }).map((h) => h.blockId), ['remote-audio'])
})

test('没有资产索引读面 ⇒ 不命中（不知道 ≠ 不是）', () => {
  assert.deepEqual(ids({ asset: 'book' }, false), [])
})

test('索引路径与纯森林路径同一份判定（MemoryKb 注入读面）', () => {
  const kb = new MemoryKb(new BlockStore(blocks))
  assert.deepEqual(kb.query({ where: { asset: 'book' } }), [])
  kb.setAssetKindOf(lookup)
  assert.deepEqual(
    kb.query({ where: { asset: 'book' } }).map((h) => h.blockId),
    ['book'],
  )
  assert.equal(kb.matchesSpec({ where: { asset: 'book' } }, book), true)
  assert.equal(kb.matchesSpec({ where: { asset: 'book' } }, image), false)
})

test('读入验形：未知能力值拒形（写歪不许通过）', () => {
  assert.equal(isQueryNode({ asset: 'book' }), true)
  assert.equal(isQueryNode({ asset: 'image' }), true)
  assert.equal(isQueryNode({ asset: 'pdf' }), false)
  assert.equal(isQueryNode({ asset: '' }), false)
})

test('条件树往返与 chip：这一行读得懂、拼得回', () => {
  const spec: QuerySpec = { where: { not: { asset: 'book' } } }
  const draft = treeOfSpec(spec)
  assert.ok(draft, 'asset 行必须能拆回条件树（拆不动＝只读 JSON）')
  assert.equal(JSON.stringify(specOfTree(draft)), JSON.stringify(canonicalSpec(spec)))
  const chips = queryChips({ where: { asset: 'book' } }, [])
  assert.equal(chips.length, 1)
  assert.match(chips[0] ?? '', /资产类型/)
  assert.match(chips[0] ?? '', /书/)
})
