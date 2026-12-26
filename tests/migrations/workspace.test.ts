import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createLocalStorageAdapter,
  createWorkspaceStore,
  parseWorkspace,
  WORKSPACE_VERSION,
} from '../../src/core/infra/workspace.ts'
import { mergeLegacyRefFlavor } from '../../src/core/migrations/ref-flavor-legacy.ts'
import { installMemoryLocalStorage, resetMemoryLocalStorage } from '../storage/test-local-storage.ts'

const KEY = 'qua-test-migrations'
installMemoryLocalStorage()

const blk = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'b1',
  content: [{ t: 'text', v: 'x' }],
  children: [],
  created: 1,
  modified: 1,
  ...patch,
})

const valid = (patch: Record<string, unknown> = {}): string =>
  JSON.stringify({
    version: WORKSPACE_VERSION,
    blocks: [blk()],
    activeId: 'b1',
    savedAt: 0,
    ...patch,
  })

test('parseWorkspace: 旧版本 ⇒ expired（显式作废分支；仅支持 v55–v57 合并迁移）', () => {
  assert.deepEqual(parseWorkspace(valid({ version: 54 })), {
    status: 'expired',
    version: 54,
  })
})

test('parseWorkspace: v64 旧显式露面 ⇒ 引用块（正文 ref ＋ `_look`，旧指针与视图配置摘掉）', () => {
  const raw = valid({
    version: 64,
    blocks: [
      blk({
        id: 'e1',
        content: [],
        props: {
          _type: 'core/view-embed',
          _embed: { block: 'a1', view: 'v-1' },
          _views: [{ id: 'v-1', kind: 'list-table' }],
          _activeView: 'v-1',
        },
      }),
      blk({ id: 'a1', content: [{ t: 'text', v: '源' }] }),
    ],
  })
  const r = parseWorkspace(raw)
  assert.equal(r.status, 'ok')
  if (r.status !== 'ok') return
  const e = r.ws.blocks.find((b) => b.id === 'e1')!
  assert.equal(e.content.length, 1)
  assert.equal(e.content[0]?.t, 'ref')
  if (e.content[0]?.t === 'ref') assert.equal(e.content[0].to, 'a1')
  assert.equal(e.props?._look, 'v-1')
  assert.equal(e.props?._embed, undefined)
  assert.equal(e.props?._type, undefined)
  assert.equal(e.props?._views, undefined)
  assert.equal(e.props?._activeView, undefined)
})

test('parseWorkspace: v55–v57 → 当前：历史 # 按目标身份显式合并（tag/obj），其它风味不动', () => {
  const oldContent = [
    { id: 'r1', t: 'ref', to: 't1', flavor: '#' },
    { id: 'r2', t: 'ref', to: 'rec1', flavor: '#' },
    { id: 'r3', t: 'ref', to: 'p1', flavor: '#' },
    { id: 'r4', t: 'ref', to: 'gone', flavor: '#' },
    { id: 'r5', t: 'ref', to: 't1', flavor: 'tag' },
  ]
  const targetTag = blk({ id: 't1', props: { _aliases: ['标签'], _lists: ['tag'] } })
  const targetInst = blk({ id: 'rec1', props: { _aliases: ['记录'], _tags: ['t1'] } })
  const targetPage = blk({ id: 'p1', props: { _aliases: ['页'], _lists: ['page'] } })
  for (const version of [55, 56, 57]) {
    const raw = valid({
      version,
      blocks: [blk({ content: oldContent }), targetTag, targetInst, targetPage],
    })
    const r = parseWorkspace(raw)
    assert.equal(r.status, 'ok')
    if (r.status !== 'ok') continue
    assert.equal(r.ws.version, WORKSPACE_VERSION)
    assert.deepEqual(
      r.ws.blocks[0]?.content.map((r) => (r.t === 'ref' ? r.flavor : null)),
      ['tag', 'obj', 'tag', 'tag', 'tag'],
      '历史 # 合并：标签类/普通/悬空 → tag，实例 → obj',
    )
  }
})

test('mergeLegacyRefFlavor：直接调用同一规则（只改 #，其它 run 原样）', () => {
  const content = [
    { id: 'r1', t: 'ref', to: 'tag', flavor: '#' },
    { id: 'r2', t: 'ref', to: 'rec', flavor: '#' },
    { id: 'r3', t: 'ref', to: 'rec', flavor: 'obj' },
    { t: 'text', v: 'x' },
  ]
  const out = mergeLegacyRefFlavor(content, (id) => (id === 'tag' ? 'tag' : id === 'rec' ? 'obj' : undefined))
  assert.deepEqual(
    (out as { id?: string; flavor?: string }[]).map((r) => [r.id ?? null, r.flavor ?? null]),
    [
      ['r1', 'tag'],
      ['r2', 'obj'],
      ['r3', 'obj'],
      [null, null],
    ],
  )
  const unchanged = [{ id: 'r', t: 'ref', to: 'x', flavor: 'tag' }]
  assert.equal(mergeLegacyRefFlavor(unchanged, () => 'tag'), unchanged, '没有 # 时原样返回同一份')
})

test('load: v55–v57 旧库迁移到当前版本（历史 # 显式合并为 tag/obj）', async () => {
  for (const version of [55, 56, 57]) {
    resetMemoryLocalStorage()
    const old = {
      version,
      blocks: [
        {
          id: 'b1',
          content: [
            { t: 'text', v: '旧提及 ' },
            { id: 'r1', t: 'ref', to: 'b2', flavor: '#' },
          ],
          children: [],
          created: 1,
          modified: 1,
        },
      ],
      activeId: 'b1',
      savedAt: 0,
    }
    globalThis.localStorage.setItem(KEY, JSON.stringify({ backend: 'local-storage', envelope: 1, data: old }))
    const store = createWorkspaceStore(createLocalStorageAdapter(KEY))
    const loaded = await store.load()
    assert.equal(loaded.status, 'ok')
    if (loaded.status !== 'ok') continue
    assert.equal(loaded.ws.version, WORKSPACE_VERSION)
    assert.deepEqual(
      loaded.ws.blocks[0]?.content.filter((r) => r.t === 'ref').map((r) => r.flavor),
      ['tag'],
      '目标不在库内（悬空）⇒ 历史 # 合并成 tag',
    )
  }
})

