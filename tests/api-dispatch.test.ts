/**
 * 渲染层 dispatcher：白名单两道、幂等同指纹重放/异指纹冲突、失败不存、按库隔离，
 * 以及 prepare 收集（别名/日期/ref id 在进事务前装好）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { journalId } from '../src/core/index.ts'
import { collectApiPrepare, createApiDispatcher, type ApiDispatcherDeps } from '../src/app/api-dispatch.ts'
import type { ApiIdempotencyEntry } from '../src/core/storage/prefs.ts'
import type { CommandDecl } from '../src/core/infra/ports.ts'

const decl = (name: string, http: boolean): CommandDecl => ({
  name,
  title: name,
  capability: 'write',
  undoable: false,
  version: '1.0',
  category: 'x',
  ...(http ? { expose: { http: { description: 'd' } } } : {}),
})

function setup() {
  const calls: { name: string; args: Record<string, unknown>; via: string }[] = []
  let store: ApiIdempotencyEntry[] = []
  let library = 'lib-a'
  let failNext = false
  const deps: ApiDispatcherDeps = {
    invoke: (name, args, via) => {
      calls.push({ name, args, via })
      if (failNext) {
        failNext = false
        return { ok: false, handled: false, error: 'boom' }
      }
      return { ok: true, handled: true, result: { ok: true, rootIds: ['r1'] } }
    },
    decl: (name) =>
      name === 'core.api/insert-markdown' ? decl(name, true) : name === 'core.api/find-blocks' ? decl(name, false) : decl(name, false),
    libraryId: () => library,
    idempotency: () => store,
    saveIdempotency: (e) => void (store = e),
  }
  return {
    dispatch: createApiDispatcher(deps),
    calls,
    setLibrary: (v: string) => void (library = v),
    failNext: () => void (failNext = true),
    entries: () => store,
  }
}

test('白名单：非 api 命令与无 expose.http 的 api 命令都拒', async () => {
  const { dispatch, calls } = setup()
  const a = await dispatch({ command: 'core.editor/paste-markdown', args: {} })
  assert.equal(a.ok, false)
  if (!a.ok) assert.equal(a.error.code, 'forbidden')
  const b = await dispatch({ command: 'core.api/find-blocks', args: {} })
  assert.equal(b.ok, false)
  if (!b.ok) assert.equal(b.error.code, 'forbidden')
  assert.equal(calls.length, 0, '拒的命令不进 invoke')
})

test('信封与回执：坏信封拒；handler 回执剥 ok 进 result', async () => {
  const { dispatch, calls } = setup()
  assert.equal((await dispatch({})).ok, false)
  assert.equal((await dispatch({ command: 'core.api/insert-markdown', args: 'x' })).ok, false)
  const r = await dispatch({ command: 'core.api/insert-markdown', args: { markdown: 'x' } })
  assert.deepEqual(r, { ok: true, result: { rootIds: ['r1'] } })
  assert.equal(calls[0]!.via, 'api:http')
})

test('幂等：同键同指纹重放不重跑；异指纹冲突；换库不串；失败不存', async () => {
  const { dispatch, calls, setLibrary, failNext, entries } = setup()
  const env = { command: 'core.api/insert-markdown', args: { markdown: 'x' }, clientId: 'plug', idempotencyKey: 'k1' }
  const first = await dispatch(env)
  const second = await dispatch(env)
  assert.deepEqual(second, first)
  assert.equal(calls.length, 1, '重放没有再调 invoke')
  assert.equal(entries().length, 1)

  const conflict = await dispatch({ ...env, args: { markdown: 'different' } })
  assert.equal(conflict.ok, false)
  if (!conflict.ok) assert.equal(conflict.error.code, 'idempotency_conflict')
  assert.equal(calls.length, 1)

  setLibrary('lib-b')
  const otherLib = await dispatch(env)
  assert.equal(otherLib.ok, true)
  assert.equal(calls.length, 2, '换库同键照常执行（键里带库口径）')

  setLibrary('lib-a')
  failNext()
  const env2 = { ...env, idempotencyKey: 'k2' }
  const failed = await dispatch(env2)
  assert.equal(failed.ok, false)
  const retried = await dispatch(env2)
  assert.equal(retried.ok, true, '失败没存 ⇒ 重试真的重跑')
  assert.equal(calls.length, 4)
})

test('prepare 收集：别名、日期块 id、props 里的 ref id 与 parent/block id', () => {
  const { names, ids } = collectApiPrepare({
    parent: { date: '2026-12-09' },
    tags: ['剪藏', { id: 'tag-x' }],
    props: { 关联: { alias: '某页' }, 来源: 'https://a.b' },
    block: { id: 'block-1' },
    ownerTag: { id: 'tag-owner' },
  })
  assert.deepEqual(names.sort(), ['剪藏', '某页'])
  assert.ok(ids.includes(journalId('2026-12-09')))
  assert.ok(ids.includes('block-1'))
  assert.ok(ids.includes('tag-owner'), 'ownerTag 的 id 也要在进事务前装好')
  assert.ok(ids.includes('tag-x'), 'tags 里的 {id} 也要在进事务前装好')

  const bare = collectApiPrepare({ ownerTag: '读书' })
  assert.deepEqual(bare.names, ['读书'], 'ownerTag 裸字符串按名字核定')

  const aliases = collectApiPrepare({ block: { id: 'b1' }, aliases: ['新页名', '别名'], name: '新建页' })
  assert.deepEqual(aliases.names.sort(), ['别名', '新建页', '新页名'], 'aliases/name 也要提前核定归属')
})

test('prepare 收集：顶层 date、blocks[].id、tags[].id、property 与普通正文隔离', () => {
  const journal = collectApiPrepare({ date: '2026-12-18' })
  assert.deepEqual(journal, { names: [], ids: [journalId('2026-12-18')] }, 'ensure-journal 的顶层 date 也要预载日记块')

  const refs = collectApiPrepare({
    blocks: [{ id: 'b1' }, { alias: '收件箱' }, { date: '2026-12-10' }],
    tags: [{ id: 'tag-x' }, { name: '剪藏' }, '读书'],
    property: 'def-status',
    parent: { date: '2026-12-11' },
    block: { alias: '目标页' },
  })
  assert.deepEqual(refs.names.sort(), ['剪藏', '收件箱', '目标页', '读书'].sort())
  for (const id of ['b1', 'tag-x', 'def-status', journalId('2026-12-10'), journalId('2026-12-11')]) {
    assert.ok(refs.ids.includes(id), id)
  }

  const prose = collectApiPrepare({
    markdown: '正文里提到 id block-x 与 2026-12-09',
    text: 'block-y 2026-12-08',
    label: '标签',
    kind: 'select',
    action: 'ensure_tag',
  })
  assert.deepEqual(prose, { names: [], ids: [] }, '正文/标签等普通字符串不得误当 ref 预载')
})
