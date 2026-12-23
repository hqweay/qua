/**
 * **`core.api/propose-run` 的真实 HTTP 往返**：createApiServer（port 0）→ apiDispatcher
 * （白名单／幂等／prepare）→ 真 Registry ＋ handler → 提案 inbox → 确认执行。
 * 不走 Electron 窗口，但传输层之外都是真实现；Electron 版仅把 forward 接到同一 dispatcher。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { App } from '../src/core/infra/ports.ts'
import type { ApiIdempotencyEntry } from '../src/core/storage/prefs.ts'
import { mkBlock, mkPropDef, prop, type AutomationDef } from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { Registry } from '../src/core/commands/registry.ts'
import { DECL_BY_NAME } from '../src/core/commands/decls.ts'
import { createApiDispatcher, type ApiReply } from '../src/app/api-dispatch.ts'
import { API_HANDLERS } from '../src/app/handlers/api.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import { apiCommands } from '../src/app/commands/api.ts'
import { createRunProposalInbox, type RunProposalReview } from '../src/app/run-proposals.ts'
import { createApiServer } from '../electron/api-server.ts'

function setup() {
  const mark = mkPropDef('标记', 'text')
  const a = mkBlock('A')
  const b = mkBlock('B')
  const rule = mkBlock('整理规则', {
    props: {
      _automation: {
        enabled: true,
        triggers: ['manual'],
        branches: [
          { when: { is: a.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: mark.id, value: 'A' } }] },
          { when: { is: b.id }, steps: [{ cmd: 'core.props/set-value', args: { propId: mark.id, value: 'B' } }] },
        ],
      } satisfies AutomationDef,
    },
  })
  const kb = new MemoryKb(new BlockStore([mark, rule, a, b]))
  const reviews: RunProposalReview[] = []
  const toasts: { text: string; kind?: string }[] = []
  let txCalls = 0
  const automation = automationCommands({
    kb,
    tx: (fn) => {
      txCalls++
      return kb.tx(fn)
    },
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text, kind) => void toasts.push({ text, kind }),
    proposeAiRecipe: () => {},
  })
  const inbox = createRunProposalInbox({
    kb,
    today: () => '2026-12-18',
    present: (review) => void reviews.push(review),
    execute: (proposal) => automation.confirmRunProposal(proposal),
  })
  const api = apiCommands({
    kb,
    run: (fn) => {
      const r = kb.tx(fn, { origin: 'machine' })
      return { ops: r.ops, result: r.result }
    },
    proposeRun: inbox.propose,
  })
  // 只暴露本条命令实际触达的门面面（Registry 回执记账会写 ed.probe）；via='api' 不碰编辑器主体
  const appLike = {
    apiProposeRun: api.apiProposeRun,
    toast: () => {},
    ed: { probe: { compositionSeq: [], lastCommand: null } },
  } as unknown as App
  const registry = new Registry(appLike, API_HANDLERS, [DECL_BY_NAME.get('core.api/propose-run')!])
  let idem: ApiIdempotencyEntry[] = []
  const prepared: string[] = []
  const dispatch = createApiDispatcher({
    invoke: (name, args, via) => registry.invoke(name, args, via),
    libraryId: () => 'lib-http',
    idempotency: () => idem,
    saveIdempotency: (entries) => void (idem = entries),
    prepare: async (refs) => {
      prepared.push(...refs.ids)
    },
  })
  return { kb, mark, a, b, rule, reviews, toasts, inbox, prepared, txCalls: () => txCalls, dispatch }
}

async function withApi<T>(
  dispatch: (env: unknown) => Promise<ApiReply>,
  fn: (base: string, auth: string) => Promise<T>,
): Promise<T> {
  const server = createApiServer({
    machine: {
      resolve: () => ({ ok: true, library: { id: 'lib-http', dir: '/tmp/lib-http' } }),
      invoke: async (_library, env) => dispatch(env),
    },
    token: () => 'tok-http',
  })
  const port = await server.listen(0)
  try {
    return await fn(`http://127.0.0.1:${port}/v1/invoke`, 'Bearer tok-http')
  } finally {
    await server.close()
  }
}

interface ProposeHttpReply {
  ok: boolean
  result?: { runId: string; targetIds: string[]; stepCount: number }
  error?: { code: string }
}

async function invokeHttp(base: string, auth: string, body: unknown) {
  const res = await fetch(base, {
    method: 'POST',
    headers: { authorization: auth, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as ProposeHttpReply }
}

test('HTTP propose-run → dispatcher/prepare → 确认框 → 确认执行；幂等重放不建第二条', async () => {
  const { kb, mark, a, b, rule, reviews, inbox, prepared, txCalls, dispatch } = setup()
  await withApi(dispatch, async (base, auth) => {
    const env = {
      command: 'core.api/propose-run',
      args: { automationId: rule.id, targetIds: [b.id, a.id, b.id] },
      clientId: 'probe-client',
      idempotencyKey: 'proposal-1',
    }
    const first = await invokeHttp(base, auth, env)
    assert.equal(first.status, 200)
    assert.equal(first.body.ok, true)
    const firstResult = first.body.result
    assert.ok(firstResult)
    assert.deepEqual(firstResult.targetIds, [b.id, a.id])
    assert.equal(firstResult.stepCount, 2)
    assert.equal(reviews.length, 1)
    assert.equal(inbox.pendingIds().length, 1)
    assert.ok(prepared.includes(rule.id) && prepared.includes(a.id) && prepared.includes(b.id), 'prepare 收集规则与目标 id')
    assert.equal(prop(kb.get(a.id)!, mark.id), undefined, 'HTTP 提案零写入')

    const replay = await invokeHttp(base, auth, env)
    assert.equal(replay.status, 200)
    assert.ok(replay.body.result)
    assert.equal(replay.body.result.runId, firstResult.runId)
    assert.equal(reviews.length, 1, '幂等重放不弹第二次审阅')
    assert.equal(inbox.pendingIds().length, 1)

    reviews[0]!.confirm()
    assert.equal(prop(kb.get(a.id)!, mark.id), 'A')
    assert.equal(prop(kb.get(b.id)!, mark.id), 'B')
    assert.equal(txCalls(), 1)
    assert.deepEqual(inbox.pendingIds(), [])
  })
})

test('HTTP 拒绝：未知规则 404 / noTarget 409 / bad-args 400，均零写入零审阅', async () => {
  const { kb, mark, a, rule, reviews, inbox, dispatch } = setup()
  await withApi(dispatch, async (base, auth) => {
    const gone = await invokeHttp(base, auth, {
      command: 'core.api/propose-run',
      args: { automationId: 'missing', targetIds: [a.id] },
    })
    assert.equal(gone.status, 404)
    assert.equal(gone.body.error?.code, 'unknown-automation')

    const empty = await invokeHttp(base, auth, {
      command: 'core.api/propose-run',
      args: { automationId: rule.id, targetIds: [] },
    })
    assert.equal(empty.status, 409)
    assert.equal(empty.body.error?.code, 'noTarget')

    const bad = await invokeHttp(base, auth, {
      command: 'core.api/propose-run',
      args: { automationId: rule.id, targetIds: [''] },
    })
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error?.code, 'bad-args')

    assert.equal(reviews.length, 0)
    assert.deepEqual(inbox.pendingIds(), [])
    assert.equal(prop(kb.get(a.id)!, mark.id), undefined)
  })
})
