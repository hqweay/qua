import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import {
  createDelegatedTask,
  normalizeDelegatedTaskTarget,
  type DelegatedTaskRecord,
  type DelegatedTaskTarget,
} from '../src/core/ai/delegation.ts'
import {
  runAgentChat,
  type AgentAcpHandle,
  type AgentHostOps,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'
import { createDelegationService, type DelegationService } from '../electron/ai/delegation.ts'
import { runDelegatedChildTask } from '../electron/ai/delegation-child.ts'
import { createApiServer, type ApiServer } from '../electron/api-server.ts'

const TARGET = {
  configId: 'cfg-open',
  baseUrl: 'OpenCode CLI',
  model: 'opencode/free-model',
  agent: 'opencode',
  scope: 'write' as const,
  proposal: false,
}
const OWNER = { sessionId: 'sess-parent', libraryId: 'lib-1', senderId: 11, runId: 'run-parent' }

function taskWith(target: DelegatedTaskTarget): DelegatedTaskRecord {
  return createDelegatedTask(
    { task: '算一下1+1等于几', title: '1+1' },
    { ...OWNER, target },
    'dt-1',
    100,
  )
}

test('关闭笔记工具的 ACP 助手接收委派时不会取得子任务访问凭证', async () => {
  const target = { ...TARGET, agent: undefined, acpInstanceId: 'acp-1' }
  const result = await runDelegatedChildTask({
    apiPort: 31415,
    mintChildToken: () => assert.fail('disabled tools must not grant access'),
    resolveAcpInstance: id => ({ id, name: 'Text only', command: 'test-acp', args: [], enabled: true, tools: 'none' }),
    runAcpAgentChat: async req => {
      assert.equal(req.mcp, undefined)
      return { ok: true, text: '2' }
    },
    runAgentChat: async () => assert.fail('unexpected builtin'),
    budgetKeyFor: () => undefined,
    createOps: () => ({}) as AgentHostOps,
  }, taskWith(target), { signal: new AbortController().signal, target })
  assert.deepEqual(result, { ok: true, text: '2' })
})

test('委派子请求：OpenCode 无流订阅仍走 ACP，传递模型/模式/子 token，缺路由不回落 HTTP', async () => {
  const mig = { apiPort: 31415, minted: [] as string[], released: [] as string[] }

  // 无路由（损坏/旧目标）直接坏参数，不把 CLI 伪 baseUrl 当 HTTP 端点发请求
  let httpCalls = 0
  const invalid = await runDelegatedChildTask({
    apiPort: mig.apiPort,
    mintChildToken: () => { throw new Error('should not mint') },
    resolveAcpInstance: () => null,
    runAcpAgentChat: async () => { throw new Error('should not acp') },
    runAgentChat: async () => { throw new Error('should not agent') },
    budgetKeyFor: () => undefined,
    createOps: () => { throw new Error('should not ops') },
  }, taskWith({ ...TARGET, agent: undefined }), { signal: new AbortController().signal, target: { ...TARGET, agent: undefined } })
  assert.deepEqual(invalid, { ok: false, reason: 'bad-args' })
  assert.equal(httpCalls, 0)

  // 通用 ACP：mode/model/reasoning 原样传入
  const acpReqs: unknown[] = []
  const acpTarget = normalizeDelegatedTaskTarget({
    ...TARGET,
    agent: undefined,
    acpInstanceId: 'acp-1',
    mode: 'plan',
    reasoning: 'high',
  })
  assert.ok(acpTarget)
  const instance = { id: 'acp-1', name: 'ACP 1', command: '/opt/acp', args: ['acp'], enabled: true }
  const acpResult = await runDelegatedChildTask({
    apiPort: mig.apiPort,
    mintChildToken: () => 'child-token',
    releaseChildToken: (token) => { mig.released.push(token) },
    resolveAcpInstance: (id) => id === 'acp-1' ? instance : null,
    runAcpAgentChat: async (req) => {
      acpReqs.push(req)
      return { ok: true, text: '2' }
    },
    runAgentChat: async () => { throw new Error('should not builtin') },
    budgetKeyFor: () => undefined,
    createOps: () => ({}) as AgentHostOps,
  }, taskWith(acpTarget), { signal: new AbortController().signal, target: acpTarget })
  assert.deepEqual(acpResult, { ok: true, text: '2' })
  assert.equal(mig.released.includes('child-token'), true)
  const acpReq = acpReqs[0] as {
    mode?: string; model?: string; reasoning?: string; system?: string; user?: string;
    mcp?: { url: string; token: string }; budgetKey?: string
  }
  assert.equal(acpReq.mode, 'plan')
  assert.equal(acpReq.model, 'opencode/free-model')
  assert.equal(acpReq.reasoning, 'high')
  assert.equal(acpReq.mcp?.url, 'http://127.0.0.1:31415/mcp?library=lib-1')
  assert.equal(acpReq.mcp?.token, 'child-token')
  assert.match(acpReq.system ?? '', /delegated sub-agent/)
  assert.equal(acpReq.user, '算一下1+1等于几')

  // 内置 OpenCode：即使无 onEvent 也走 ACP（不走 CLI），模型与子 token 都进会话请求
  let cliCalls = 0
  const spawned: { method: string; params: Record<string, unknown> }[] = []
  const ops: AgentHostOps = {
    platform: 'win32',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => 'C:/bin/opencode.exe',
    run: async () => {
      cliCalls += 1
      return { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }
    },
    createTempDir: () => '/tmp/child-work',
    removeTempDir: () => {},
    runAcp: (_file, args, options): AgentAcpHandle => {
      assert.deepEqual(args, ['acp'])
      let resolveResult!: (result: AgentRunResult) => void
      let settled = false
      const result = new Promise<AgentRunResult>((resolve) => {
        resolveResult = (value) => {
          if (settled) return
          settled = true
          resolve(value)
        }
      })
      const send = (obj: unknown): void => { options.onStdout?.(JSON.stringify(obj) + '\n') }
      return {
        write(text: string): void {
          for (const line of text.split('\n')) {
            if (line.trim() === '') continue
            const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
            if (typeof msg.method === 'string') spawned.push({ method: msg.method, params: msg.params ?? {} })
            const id = msg.id
            queueMicrotask(() => {
              if (msg.method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
              else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id, result: { sessionId: 'ses-child', configOptions: [] } })
              else if (msg.method === 'session/set_config_option') send({ jsonrpc: '2.0', id, result: { configOptions: [] } })
              else if (msg.method === 'session/prompt') {
                send({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: { sessionId: 'ses-child', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '2' } } },
                })
                send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
              }
            })
          }
        },
        close(): void {
          resolveResult({ ok: true, code: 0, stdout: '', stderr: '' })
        },
        result,
      }
    },
  }
  const builtin = await runDelegatedChildTask({
    apiPort: mig.apiPort,
    mintChildToken: () => 'child-token-2',
    releaseChildToken: (token) => { mig.released.push(token) },
    resolveAcpInstance: () => null,
    runAcpAgentChat: async () => { throw new Error('builtin should not call generic ACP') },
    runAgentChat,
    budgetKeyFor: () => undefined,
    createOps: () => ops,
  }, taskWith(TARGET), { signal: new AbortController().signal, target: TARGET })
  assert.deepEqual(builtin, { ok: true, text: '2' })
  assert.equal(cliCalls, 0, '内置 OpenCode 子请求走 ACP，不走旧 CLI')
  const methods = spawned.map(item => item.method)
  assert.equal(methods.includes('session/new'), true)
  assert.equal(methods.includes('session/prompt'), true)
  const modelSet = spawned.find(item => item.method === 'session/set_config_option')
  assert.deepEqual(modelSet?.params, { sessionId: 'ses-child', configId: 'model', value: 'opencode/free-model' })
  const newParams = spawned.find(item => item.method === 'session/new')?.params as { mcpServers?: unknown }
  assert.deepEqual(newParams.mcpServers, [{
    name: 'qua',
    type: 'http',
    url: 'http://127.0.0.1:31415/mcp?library=lib-1',
    headers: [{ name: 'Authorization', value: 'Bearer child-token-2' }],
  }])
})

test('应用内委派端到端：真实 MCP 调 delegate_task，子 OpenCode ACP 返回结果，父轮唤醒 task_status 消费', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-delegation-open-'))
  const storePath = join(dir, 'delegated-tasks.json')
  const tokens = new Map<string, {
    scope: 'read' | 'write'
    senderId: number
    runId: string
    libraryId: string
    sessionId: string
    proposal?: boolean
    delegation?: { target: DelegatedTaskTarget }
  }>()
  tokens.set('parent-token', {
    scope: 'write',
    senderId: 11,
    runId: 'run-parent',
    libraryId: 'lib-1',
    sessionId: 'sess-parent',
    delegation: { target: TARGET },
  })
  const wakes: unknown[] = []
  const requests: { spawn: number; method: string; params: Record<string, unknown> }[] = []
  const errors: unknown[] = []
  let cliCalls = 0
  let spawn = 0
  let service: DelegationService
  let port = 0
  const postMcp = (token: string, name: string, args: Record<string, unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const body = JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
      })
      const req = request({
        host: '127.0.0.1', port, method: 'POST', path: '/mcp',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
          catch (error) { reject(error) }
        })
      })
      req.on('error', reject)
      req.end(body)
    })
  const toolResult = (raw: unknown): { ok?: boolean; taskId?: string; summary?: string; error?: { code?: string } } => {
    const envelope = raw as { result?: { content?: { text?: string }[] } }
    const text = envelope.result?.content?.[0]?.text
    assert.ok(typeof text === 'string', 'MCP 工具必须返回文本 JSON')
    return JSON.parse(text) as { ok?: boolean; taskId?: string; summary?: string }
  }

  // 用真实 runAgentChat 的 ACP 路径模拟 OpenCode：父轮委派/唤醒消费，子轮独立会话作答
  const makeOps = (): AgentHostOps => {
    const mySpawn = spawn++
    return {
      platform: 'win32',
      home: '/home/u',
      env: {},
      join: (...parts) => parts.join('/'),
      exists: () => false,
      readText: () => undefined,
      resolveExecutable: () => 'C:/bin/opencode.exe',
      run: async () => {
        cliCalls += 1
        return { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }
      },
      createTempDir: () => '/tmp/child-work',
      removeTempDir: () => {},
      ensureSessionDir: () => '/tmp/stable-parent',
      runAcp: (_file, args, options): AgentAcpHandle => {
        assert.deepEqual(args, ['acp'])
        let resolveResult!: (result: AgentRunResult) => void
        let settled = false
        const result = new Promise<AgentRunResult>((resolve) => {
          resolveResult = (value) => {
            if (settled) return
            settled = true
            resolve(value)
          }
        })
        const send = (obj: unknown): void => { options.onStdout?.(JSON.stringify(obj) + '\n') }
        const script = async (msg: { id?: number; method?: string; params?: Record<string, unknown> }): Promise<void> => {
          const id = msg.id
          const params = msg.params ?? {}
          if (msg.method === 'initialize') {
            send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } })
            return
          }
          if (msg.method === 'session/new') {
            const auth = String((params.mcpServers as { headers?: { value?: string }[] }[])?.[0]?.headers?.[0]?.value ?? '')
            const isChild = auth !== 'Bearer parent-token'
            const sessionId = isChild ? 'ses_child' : 'ses_parent'
            assert.equal(options.cwd, '/tmp/stable-parent')
            if (!isChild) {
              assert.equal(auth, 'Bearer parent-token')
            } else {
              assert.match(auth, /^Bearer /)
            }
            send({ jsonrpc: '2.0', id, result: { sessionId, configOptions: [] } })
            return
          }
          if (msg.method === 'session/resume') {
            assert.equal(params.sessionId, 'ses_parent')
            send({ jsonrpc: '2.0', id, result: { sessionId: 'ses_parent', configOptions: [] } })
            return
          }
          if (msg.method === 'session/set_config_option') {
            send({ jsonrpc: '2.0', id, result: { configOptions: [] } })
            return
          }
          if (msg.method === 'session/prompt') {
            const prompt = String((params.prompt as { text?: string }[] | undefined)?.[0]?.text ?? '')
            if (prompt.includes('Act as the delegated sub-agent')) {
              send({
                jsonrpc: '2.0', method: 'session/update',
                params: { sessionId: 'ses_child', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '2' } } },
              })
              send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
              return
            }
            if (prompt.includes('PARENT-ASK')) {
              send({
                jsonrpc: '2.0', method: 'session/update',
                params: { sessionId: 'ses_parent', update: { sessionUpdate: 'tool_call', toolCallId: 'call-delegate', title: 'delegate_task', status: 'completed' } },
              })
              const reply = await postMcp('parent-token', 'delegate_task', { task: '算一下1+1等于几', title: '1+1' })
              const parsed = toolResult(reply)
              assert.equal(parsed.ok, true)
              assert.equal(typeof parsed.taskId, 'string')
              send({
                jsonrpc: '2.0', method: 'session/update',
                params: { sessionId: 'ses_parent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已委派子智能体。' } } },
              })
              send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
              return
            }
            if (prompt.includes('Delegated task')) {
              const wake = wakes[0] as { taskIds: string[]; text: string }
              const reply = await postMcp('parent-token', 'task_status', { taskId: wake.taskIds[0] })
              const parsed = toolResult(reply)
              assert.equal(parsed.ok, true)
              assert.equal(parsed.summary, '2')
              send({
                jsonrpc: '2.0', method: 'session/update',
                params: { sessionId: 'ses_parent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `1+1=${parsed.summary}` } } },
              })
              send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
              return
            }
            throw new Error(`unexpected parent prompt: ${prompt.slice(0, 80)}`)
          }
        }
        return {
          write(text: string): void {
            for (const line of text.split('\n')) {
              if (line.trim() === '') continue
              const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
              if (typeof msg.method === 'string') requests.push({ spawn: mySpawn, method: msg.method, params: msg.params ?? {} })
              queueMicrotask(() => {
                void script(msg).catch((error) => { errors.push(error) })
              })
            }
          },
          close(): void {
            resolveResult({ ok: true, code: 0, stdout: '', stderr: '' })
          },
          result,
        }
      },
    }
  }

  const server: ApiServer = createApiServer({
    machine: {
      resolve: () => ({ ok: true, library: { id: OWNER.libraryId, dir: '/tmp/lib-1' } }),
      invoke: async () => ({ ok: true, result: {} }),
    },
    token: () => 'global-token',
    mcpToken: (token) => {
      const hit = tokens.get(token)
      if (!hit) return null
      return {
        scope: hit.scope,
        ...(hit.runId !== '' ? { action: hit.runId } : {}),
        ...(hit.proposal === true ? { proposal: true } : {}),
        ...(hit.libraryId !== undefined ? { libraryId: hit.libraryId } : {}),
      }
    },
    mcpDelegation: (token) => {
      const hit = tokens.get(token)
      if (!hit?.delegation || !hit.sessionId || !hit.libraryId) return null
      const caller = {
        sessionId: hit.sessionId,
        libraryId: hit.libraryId,
        senderId: hit.senderId,
        runId: hit.runId,
        delegation: true,
        target: hit.delegation.target,
      }
      return {
        delegateTask: args => service.delegateTask(caller, args),
        taskStatus: args => service.taskStatus(caller, args),
        taskCancel: args => service.taskCancel(caller, args),
      }
    },
    audit: () => {},
  })
  service = createDelegationService({
    storePath,
    now: () => 1000,
    newId: () => 'dt-e2e',
    sendNotification: (_senderId, payload) => {
      wakes.push(payload)
      return true
    },
    runTask: (task, context) => runDelegatedChildTask({
      apiPort: port,
      mintChildToken: (input) => {
        const token = `child-${input.runId}`
        tokens.set(token, {
          scope: input.scope,
          senderId: input.senderId,
          runId: input.runId,
          libraryId: input.libraryId,
          sessionId: input.sessionId,
        })
        return token
      },
      releaseChildToken: (token) => { tokens.delete(token) },
      resolveAcpInstance: () => null,
      runAcpAgentChat: async () => ({ ok: false, reason: 'no-config' }),
      runAgentChat,
      budgetKeyFor: () => undefined,
      createOps: makeOps,
    }, task, context),
  })
  try {
    port = await server.listen(0)
    const events: AiStreamEvent[] = []
    const first = await runAgentChat({
      agent: 'opencode',
      configId: TARGET.configId,
      model: TARGET.model,
      system: 'PARENT-SYS',
      user: 'PARENT-ASK',
      mcp: { url: `http://127.0.0.1:${port}/mcp`, token: 'parent-token' },
      nativeSession: { libraryId: 'lib-1', resumePrompt: { system: 'PARENT-SYS', user: 'PARENT-ASK' } },
      onEvent: event => events.push(event),
    }, makeOps())
    assert.equal(first.ok, true)
    if (!first.ok) return
    assert.equal(first.text, '已委派子智能体。')
    assert.equal(first.session?.status, 'created')
    assert.equal(first.session?.nativeId, 'ses_parent')

    // 子任务真实经 MCP 创建并完成；结果只在任务记录里，父会话尚未跑到第二轮
    for (let i = 0; i < 200 && wakes.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(wakes.length, 1, '子任务完成后必须发出父会话唤醒')
    const wake = wakes[0] as { deliveryId: string; taskIds: string[]; text: string; libraryId: string; parentSessionId: string }
    assert.equal(wake.taskIds[0], 'dt-e2e')
    assert.equal(wake.parentSessionId, 'sess-parent')
    assert.match(wake.text, /Delegated task dt-e2e reached a terminal state/)
    assert.equal(service.tasks()[0]?.status, 'completed')
    assert.equal(service.tasks()[0]?.result, '2')
    assert.equal(service.tasks()[0]?.nativeSession?.nativeId, 'ses_child', '委派子任务必须保留独立原生子会话 ID')
    assert.equal(errors.length, 0, JSON.stringify(errors))

    // 父轮接收唤醒（accept），以原生 resume 跑第二轮并通过收窄后的 parent token 调 task_status
    const accepted = await service.acceptDelivery(
      { sessionId: 'sess-parent', libraryId: 'lib-1', senderId: 11 },
      { deliveryId: wake.deliveryId, taskIds: wake.taskIds },
    )
    assert.equal(accepted.ok, true)
    const second = await runAgentChat({
      agent: 'opencode',
      configId: TARGET.configId,
      model: TARGET.model,
      system: 'PARENT-SYS',
      user: wake.text,
      mcp: { url: `http://127.0.0.1:${port}/mcp`, token: 'parent-token' },
      nativeSession: {
        libraryId: 'lib-1',
        previous: first.session,
        resumePrompt: { system: 'PARENT-SYS', user: wake.text },
      },
      onEvent: () => {},
    }, makeOps())
    assert.equal(second.ok, true)
    if (!second.ok) return
    assert.equal(second.text, '1+1=2')
    assert.equal(second.session?.status, 'resumed')
    assert.equal(second.session?.nativeId, 'ses_parent')
    assert.equal(service.tasks()[0]?.completionDelivery.state, 'acknowledged')
    assert.equal(cliCalls, 0, '父子 OpenCode 都走 ACP，不落 CLI 兼容路')
    assert.equal(requests.some(item => item.method === 'session/resume'), true)
    assert.equal(requests.some(item => item.method === 'session/prompt' && String((item.params.prompt as { text?: string }[])[0]?.text ?? '').includes('Delegated task')), true)
  } finally {
    service?.shutdown()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
