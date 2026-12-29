/**
 * 渲染层机器网关验收：契约白名单、schema 结构校验（同一份契约推出的）、幂等
 * 重放/冲突、失败不存、按库隔离，以及 schema 驱动的 prepare 引用收集。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { journalId } from '../src/core/index.ts'
import { createApiDispatcher, collectApiPrepare, type ApiDispatcherDeps, type ApiPrepareRefs } from '../src/app/api-dispatch.ts'
import type { ApiIdempotencyEntry } from '../src/core/storage/prefs.ts'

function setup(prepare?: (refs: ApiPrepareRefs) => Promise<void> | void) {
  const calls: { name: string; args: Record<string, unknown>; via: string; action?: string }[] = []
  let store: ApiIdempotencyEntry[] = []
  let library = 'lib-a'
  let failNext = false
  const deps: ApiDispatcherDeps = {
    invoke: (name, args, via, action) => {
      calls.push({ name, args, via, ...(action !== undefined ? { action } : {}) })
      if (failNext) {
        failNext = false
        return { ok: false, handled: false, error: 'boom' }
      }
      return { ok: true, handled: true, result: { ok: true, rootIds: ['r1'] } }
    },
    libraryId: () => library,
    idempotency: () => store,
    saveIdempotency: (e) => void (store = e),
    ...(prepare ? { prepare: async (refs) => void (await prepare(refs)) } : {}),
  }
  return {
    dispatch: createApiDispatcher(deps),
    calls,
    setLibrary: (v: string) => void (library = v),
    failNext: () => void (failNext = true),
    entries: () => store,
  }
}

const validArgs = { markdown: 'x', parent: { alias: '收件箱' } }

test('动作 id：应用内 run 的 action 随请求透传给 invoke；外部调用缺省', async () => {
  const { dispatch, calls } = setup()
  assert.equal((await dispatch({ command: 'core.api/insert-markdown', args: validArgs }, 'run-1')).ok, true)
  assert.equal((await dispatch({ command: 'core.api/insert-markdown', args: validArgs })).ok, true)
  assert.deepEqual(calls.map((c) => c.action), ['run-1', undefined])
})

test('白名单：非 api 命令、未知 api 命令与宿主工具名都拒，不进 invoke', async () => {
  const { dispatch, calls } = setup()
  for (const command of ['core.editor/paste-markdown', 'core.api/no-such-command', 'qua_ask_user']) {
    const a = await dispatch({ command, args: {} })
    assert.equal(a.ok, false)
    if (!a.ok) assert.equal(a.error.code, 'forbidden', command)
  }
  assert.equal(calls.length, 0, '拒的命令不进 invoke')
})

test('信封与回执：坏信封拒；schema 校验缺必需参数/多传未知参数/类型不对都是 bad-args 且零调用', async () => {
  const { dispatch, calls } = setup()
  assert.equal((await dispatch({})).ok, false)
  assert.equal((await dispatch({ command: 'core.api/insert-markdown', args: 'x' })).ok, false)
  const bad = [
    { command: 'core.api/insert-markdown', args: { markdown: 'x' } },
    { command: 'core.api/insert-markdown', args: { markdown: 'x', parent: { alias: 'p' }, extra: 1 } },
    { command: 'core.api/insert-markdown', args: { markdown: 'x', parent: { id: 'a', alias: 'b' } } },
    { command: 'core.api/find-blocks', args: { kind: 'bogus' } },
  ]
  for (const env of bad) {
    const r = await dispatch(env)
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.error.code, 'bad-args', JSON.stringify(env))
  }
  assert.equal(calls.length, 0, '校验失败不调 invoke')
  const r = await dispatch({ command: 'core.api/insert-markdown', args: validArgs })
  assert.deepEqual(r, { ok: true, result: { rootIds: ['r1'] } })
  assert.equal(calls[0]!.via, 'api:http')
})

test('幂等：同键同指纹重放不重跑；异指纹冲突；换库不串；失败不存', async () => {
  const { dispatch, calls, setLibrary, failNext, entries } = setup()
  const env = { command: 'core.api/insert-markdown', args: validArgs, clientId: 'plug', idempotencyKey: 'k1' }
  const first = await dispatch(env)
  const second = await dispatch(env)
  assert.deepEqual(second, first)
  assert.equal(calls.length, 1, '重放没有再调 invoke')
  assert.equal(entries().length, 1)

  const conflict = await dispatch({ ...env, args: { markdown: 'different', parent: { alias: '收件箱' } } })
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

test('prepare 由契约 schema 推出：每条命令只收自己声明的 ref 语义位', async () => {
  const seen: ApiPrepareRefs[] = []
  const { dispatch } = setup((refs) => void seen.push(refs))
  await dispatch({
    command: 'core.api/insert-markdown',
    args: {
      markdown: 'x',
      parent: { date: '2026-12-09' },
      tags: ['剪藏', { id: 'tag-x' }],
      props: { 关联: { alias: '某页' }, 来源: 'https://a.b' },
    },
  })
  assert.deepEqual(seen[0]!.names.sort(), ['剪藏', '某页'])
  assert.ok(seen[0]!.ids.includes(journalId('2026-12-09')))
  assert.ok(seen[0]!.ids.includes('tag-x'))

  const parent = collectApiPrepare('core.api/insert-markdown', {
    markdown: 'x',
    parent: { date: '2026-12-09' },
    tags: ['剪藏', { id: 'tag-x' }],
    props: { 关联: { alias: '某页' }, 来源: 'https://a.b' },
  })
  assert.deepEqual(parent.names.sort(), ['剪藏', '某页'])
  assert.ok(parent.ids.includes(journalId('2026-12-09')))
  assert.ok(parent.ids.includes('tag-x'))

  const owner = collectApiPrepare('core.api/ensure-property', { label: '来源', kind: 'text', ownerTag: '读书' })
  assert.deepEqual(owner.names, ['读书'], 'ownerTag 裸字符串按名字核定')
  assert.ok(collectApiPrepare('core.api/ensure-property', { label: '来源', kind: 'text', ownerTag: { id: 'tag-owner' } }).ids.includes('tag-owner'))

  const aliases = collectApiPrepare('core.api/update-block', {
    block: { id: 'b1' },
    aliases: ['新页名', '别名'],
    props: { 关联: { id: 'b2' } },
  })
  assert.deepEqual(aliases.names.sort(), ['别名', '新页名'], 'aliases 也要提前核定归属')
  assert.ok(aliases.ids.includes('b1'))
  assert.ok(aliases.ids.includes('b2'))

  const journal = collectApiPrepare('core.api/ensure-journal', { date: '2026-12-18' })
  assert.deepEqual(journal, { names: [], ids: [journalId('2026-12-18')] })
  assert.deepEqual(collectApiPrepare('core.api/ensure-journal', { date: '2026-02-31' }), { names: [], ids: [] })
  assert.deepEqual(collectApiPrepare('core.api/ensure-journal', { date: '2024-02-29' }), {
    names: [],
    ids: [journalId('2024-02-29')],
  })

  const page = collectApiPrepare('core.api/create-page', { name: '新建页' })
  assert.deepEqual(page, { names: ['新建页'], ids: [] })

  const blocks = collectApiPrepare('core.api/get-block', { blocks: [{ id: 'b1' }, { alias: '某页' }], tags: ['读书'] })
  assert.deepEqual(blocks.names.sort(), ['某页', '读书'])
  assert.deepEqual(blocks.ids, ['b1'])

  const run = collectApiPrepare('core.api/propose-run', { automationId: 'rule-1', targetIds: ['a', 'b'] })
  assert.deepEqual(run, { names: [], ids: ['rule-1', 'a', 'b'] })
})
