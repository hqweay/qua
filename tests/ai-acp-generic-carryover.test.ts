import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAcpAgentChat, type AgentHostOps } from '../src/core/ai/agents.ts'
import type { AcpRegistryInstance } from '../src/core/ai/acp-registry.ts'
import type { AiStreamEvent } from '../src/core/ai/stream.ts'
import type { AgentCarryoverContext, AiLateSubagentMessage } from '../src/core/ai/subagent-carryover.ts'
import {
  createAgentHostOps, disposeOpenCodeAcpPool, onAcpLateSubagent, releaseAcpCarryovers, syncAcpRegistry,
} from '../electron/ai/agents.ts'

const FAKE_ACP = String.raw`
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
let label = 'A'
let pidFile = ''
let mode = 'normal'
for (const arg of args) {
  if (arg.startsWith('--label=')) label = arg.slice(8)
  else if (arg.startsWith('--pid-file=')) pidFile = arg.slice(11)
  else if (arg.startsWith('--mode=')) mode = arg.slice(7)
}
if (pidFile !== '') writeFileSync(pidFile, String(process.pid))
let buffer = ''
let promptCount = 0
let root = ''
let sessionSeq = 0
let taskChild = ''
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const other = () => (label === 'A' ? 'B' : 'A')
const childId = () => 'child-' + label + '-1'
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const nl = buffer.indexOf('\n')
    if (nl < 0) break
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (line === '') continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    const id = msg.id
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } })
      continue
    }
    if (msg.method === 'session/new') {
      sessionSeq += 1
      root = 'root-' + label + '-' + sessionSeq
      send({ jsonrpc: '2.0', id, result: { sessionId: root, configOptions: [] } })
      continue
    }
    if (msg.method === 'session/resume' || msg.method === 'session/load') {
      const p = msg.params && typeof msg.params.sessionId === 'string' ? msg.params.sessionId : root
      root = p
      send({ jsonrpc: '2.0', id, result: { sessionId: root } })
      continue
    }
    if (msg.method === 'session/set_config_option') {
      send({ jsonrpc: '2.0', id, result: { configOptions: [] } })
      continue
    }
    if (msg.method === 'session/prompt') {
      promptCount += 1
      if (promptCount === 1 && mode === 'task') {
        taskChild = 'task-child-' + label
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: root, update: { sessionUpdate: 'tool_call', toolCallId: 'task-call-1', title: 'task', rawInput: { description: '后台调研-' + label } } } })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: root, update: { sessionUpdate: 'tool_call_update', toolCallId: 'task-call-1', status: 'completed', rawOutput: { metadata: { sessionID: taskChild, status: 'running' } } } } })
      }
      if (promptCount === 1 && mode !== 'plain' && mode !== 'task') {
        const child = childId()
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: root, update: { sessionUpdate: 'subagent_update', sessionId: child, title: 'sub-' + label, state: { state: 'running' } } } })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: child, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'early-' + label } } } })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-' + other() + '-1', update: { sessionUpdate: 'subagent_update', sessionId: 'child-' + other() + '-1', state: { state: 'running' } } } })
      }
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: root, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer-' + label + '-' + promptCount } } } })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
      if (promptCount === 1 && mode === 'task') {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: root, update: { sessionUpdate: 'tool_call_update', toolCallId: 'task-call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'late-task-' + label } }], rawOutput: { metadata: { sessionID: taskChild, status: 'completed' } } } } })
        }, 100)
      } else if (promptCount === 1 && mode === 'normal') {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'root-' + other() + '-1', update: { sessionUpdate: 'subagent_update', sessionId: 'child-' + other() + '-1', state: { state: 'idle', stopReason: 'end_turn' }, text: 'spoof-late' } } })
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: childId(), update: { sessionUpdate: 'state_update', state: { state: 'idle', stopReason: 'end_turn' }, text: 'late-' + label } } })
        }, 100)
      } else if (promptCount === 1 && mode === 'exit') {
        setTimeout(() => process.exit(0), 80)
      } else if (promptCount === 1 && mode === 'hold') {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: childId(), update: { sessionUpdate: 'state_update', state: { state: 'idle', stopReason: 'end_turn' }, text: 'late-' + label } } })
        }, 300)
      }
    }
  }
})
`

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await sleep(10)
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function readPid(path: string): number {
  assert.equal(existsSync(path), true, `pid file missing: ${path}`)
  const pid = Number(readFileSync(path, 'utf8').trim())
  assert.equal(Number.isSafeInteger(pid) && pid > 0, true)
  return pid
}

interface Harness {
  dir: string
  script: string
  ops: AgentHostOps
  instances: Record<'a' | 'b', AcpRegistryInstance>
  pidFiles: Record<'a' | 'b', string>
  late: AiLateSubagentMessage[]
  off: () => void
  cleanup: () => Promise<void>
}

function makeHarness(modeA: string, modeB: string): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'qua-acp-carry-'))
  const script = join(dir, 'fake-acp.mjs')
  writeFileSync(script, FAKE_ACP, 'utf8')
  const pidFiles = { a: join(dir, 'pid-a.txt'), b: join(dir, 'pid-b.txt') }
  const instances: Record<'a' | 'b', AcpRegistryInstance> = {
    a: {
      id: 'acp-a', name: 'Fake A', command: script,
      args: ['--label=A', `--pid-file=${pidFiles.a}`, `--mode=${modeA}`], enabled: true,
    },
    b: {
      id: 'acp-b', name: 'Fake B', command: script,
      args: ['--label=B', `--pid-file=${pidFiles.b}`, `--mode=${modeB}`], enabled: true,
    },
  }
  const ops = createAgentHostOps({ sessionRoot: join(dir, 'workspaces') })
  const late: AiLateSubagentMessage[] = []
  const off = onAcpLateSubagent((message) => { late.push(message) })
  return {
    dir, script, ops, instances, pidFiles, late, off,
    cleanup: async () => {
      off()
      syncAcpRegistry([])
      disposeOpenCodeAcpPool()
      await sleep(80)
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

function carryover(instanceId: 'acp-a' | 'acp-b', suffix: string): AgentCarryoverContext {
  return {
    libraryId: `lib-${suffix}`,
    conversationId: `conv-${suffix}`,
    turnId: `run-${suffix}`,
    provider: 'acp',
    providerInstance: `acp:${instanceId}`,
    owner: '7',
  }
}

test('自定义 ACP 两假实例：父轮结束后迟到子代理跨轮回传，按实例/会话隔离，终态后释放进程', async () => {
  const h = makeHarness('normal', 'normal')
  try {
    syncAcpRegistry([h.instances.a, h.instances.b])
    const eventsA: AiStreamEvent[] = []
    const eventsB: AiStreamEvent[] = []
    const [ra1, rb1] = await Promise.all([
      runAcpAgentChat({
        instance: h.instances.a, model: 'default', user: 'go A',
        carryover: carryover('acp-a', 'a'),
        nativeSession: { libraryId: 'lib-a' },
        onEvent: event => { if (event.type === 'subagent') eventsA.push(event) },
      }, h.ops),
      runAcpAgentChat({
        instance: h.instances.b, model: 'default', user: 'go B',
        carryover: carryover('acp-b', 'b'),
        nativeSession: { libraryId: 'lib-b' },
        onEvent: event => { if (event.type === 'subagent') eventsB.push(event) },
      }, h.ops),
    ])
    assert.equal(ra1.ok && ra1.text, 'answer-A-1')
    assert.equal(rb1.ok && rb1.text, 'answer-B-1')
    assert.equal(eventsA.some(event => event.type === 'subagent' && event.id === 'child-A-1'), true)
    assert.equal(eventsA.some(event => event.type === 'subagent' && event.id === 'child-A-1' && event.delta === 'early-A'), true)
    assert.equal(eventsB.some(event => event.type === 'subagent' && event.id === 'child-B-1'), true)
    assert.equal(eventsB.some(event => event.type === 'subagent' && event.id === 'child-B-1' && event.delta === 'early-B'), true)

    // 同一实例同连接跨轮：第二轮新建根会话，不应吞掉第一轮仍运行的子代理迟到事件
    const [ra2, rb2] = await Promise.all([
      runAcpAgentChat({
        instance: h.instances.a, model: 'default', user: 'again A',
        carryover: { ...carryover('acp-a', 'a'), turnId: 'run-a-2' },
        nativeSession: { libraryId: 'lib-a' },
      }, h.ops),
      runAcpAgentChat({
        instance: h.instances.b, model: 'default', user: 'again B',
        carryover: { ...carryover('acp-b', 'b'), turnId: 'run-b-2' },
        nativeSession: { libraryId: 'lib-b' },
      }, h.ops),
    ])
    assert.equal(ra2.ok && ra2.text, 'answer-A-2')
    assert.equal(rb2.ok && rb2.text, 'answer-B-2')

    await waitFor(() => h.late.length >= 2)
    await sleep(160)
    assert.equal(h.late.length, 2)
    const updates = h.late.filter((message): message is Extract<AiLateSubagentMessage, { kind: 'update' }> =>
      message.kind === 'update')
    assert.equal(updates.length, 2)
    const a = updates.find(message => message.providerInstance === 'acp:acp-a')
    const b = updates.find(message => message.providerInstance === 'acp:acp-b')
    assert.ok(a)
    assert.ok(b)
    assert.equal(a.libraryId, 'lib-a')
    assert.equal(a.conversationId, 'conv-a')
    assert.equal(a.turnId, 'run-a')
    assert.equal(a.childId, 'child-A-1')
    assert.equal(a.wake, true)
    assert.deepEqual(a.event, { type: 'subagent', id: 'child-A-1', name: 'sub-A', status: 'completed', text: 'late-A' })
    assert.equal(b.libraryId, 'lib-b')
    assert.equal(b.conversationId, 'conv-b')
    assert.equal(b.turnId, 'run-b')
    assert.equal(b.childId, 'child-B-1')
    assert.equal(b.wake, true)
    assert.deepEqual(b.event, { type: 'subagent', id: 'child-B-1', name: 'sub-B', status: 'completed', text: 'late-B' })

    const pidA = readPid(h.pidFiles.a)
    const pidB = readPid(h.pidFiles.b)
    await waitFor(() => !isAlive(pidA) && !isAlive(pidB))
  } finally {
    await h.cleanup()
  }
})

test('自定义 ACP task 工具：首包只有名、后包无名 metadata 关联 running；父轮后无标题迟到 completed 共用映射并回收', async () => {
  const h = makeHarness('task', 'task')
  try {
    syncAcpRegistry([h.instances.a])
    const events: AiStreamEvent[] = []
    const res = await runAcpAgentChat({
      instance: h.instances.a, model: 'default', user: '跑后台任务',
      carryover: carryover('acp-a', 'a'),
      nativeSession: { libraryId: 'lib-a' },
      onEvent: event => events.push(event),
    }, h.ops)
    assert.equal(res.ok && res.text, 'answer-A-1')
    const live = events.filter((event): event is Extract<AiStreamEvent, { type: 'subagent' }> => event.type === 'subagent')
    const running = live.find(event => event.id === 'task-child-A' && event.status === 'running')
    assert.ok(running, '无标题的 tool_call_update 仍映射为子代理 running')
    assert.equal(running.name, '后台调研-A')
    assert.equal(running.task, '{"description":"后台调研-A"}')
    assert.equal(running.childSessionId, 'task-child-A')
    assert.equal(running.toolId, 'task-call-1')

    await waitFor(() => h.late.length >= 1)
    await sleep(80)
    assert.equal(h.late.length, 1)
    const message = h.late[0]!
    assert.equal(message.kind, 'update')
    if (message.kind !== 'update') return
    assert.equal(message.childId, 'task-child-A')
    assert.equal(message.turnId, 'run-a')
    assert.equal(message.wake, true)
    assert.equal(message.event.id, 'task-child-A')
    assert.equal(message.event.status, 'completed')
    assert.equal(message.event.text, 'late-task-A')
    assert.equal(message.event.name, '后台调研-A')
    assert.equal(message.event.childSessionId, 'task-child-A')
    assert.equal(message.event.toolId, 'task-call-1')
    assert.equal(message.event.task, '{"description":"后台调研-A"}')
    const pid = readPid(h.pidFiles.a)
    await waitFor(() => !isAlive(pid))
  } finally {
    await h.cleanup()
  }
})

test('自定义 ACP：没有已知未完成子代理的轮次及时释放进程', async () => {
  const h = makeHarness('plain', 'plain')
  try {
    const res = await runAcpAgentChat({
      instance: h.instances.a, model: 'default', user: 'plain',
      carryover: carryover('acp-a', 'a'),
      nativeSession: { libraryId: 'lib-a' },
    }, h.ops)
    assert.equal(res.ok && res.text, 'answer-A-1')
    const pid = readPid(h.pidFiles.a)
    await waitFor(() => !isAlive(pid))
    assert.equal(h.late.length, 0)
  } finally {
    await h.cleanup()
  }
})

test('自定义 ACP：取消/停止与实例禁用、配置变更都只释放连接并回收进程', async () => {
  for (const variant of ['cancel', 'disable', 'config'] as const) {
    const h = makeHarness('hold', 'hold')
    try {
      syncAcpRegistry([h.instances.a, h.instances.b])
      const res = await runAcpAgentChat({
        instance: h.instances.a, model: 'default', user: 'hold',
        carryover: carryover('acp-a', 'a'),
        nativeSession: { libraryId: 'lib-a' },
      }, h.ops)
      assert.equal(res.ok && res.text, 'answer-A-1')
      const pid = readPid(h.pidFiles.a)
      if (variant === 'cancel') {
        releaseAcpCarryovers({ conversationId: 'conv-a', providerInstance: 'acp:acp-a' }, 'cancelled')
      } else if (variant === 'disable') {
        syncAcpRegistry([{ ...h.instances.a, enabled: false }, h.instances.b])
      } else {
        syncAcpRegistry([{ ...h.instances.a, args: [...h.instances.a.args, '--changed'] }, h.instances.b])
      }
      assert.equal(h.late.length, 1)
      const released = h.late[0]!
      assert.equal(released.kind, 'released')
      if (released.kind === 'released') {
        assert.equal(released.reason, variant === 'cancel' ? 'cancelled' : 'released')
        assert.equal('event' in released, false)
        assert.equal('wake' in released, false)
      }
      await waitFor(() => !isAlive(pid))
      await sleep(380)
      assert.equal(h.late.length, 1)
    } finally {
      await h.cleanup()
    }
  }
})

test('自定义 ACP：进程退出只释放订阅并标记 process-exited，不伪造完成/wake', async () => {
  const h = makeHarness('exit', 'exit')
  try {
    syncAcpRegistry([h.instances.b, h.instances.a])
    const res = await runAcpAgentChat({
      instance: h.instances.a, model: 'default', user: 'exit',
      carryover: carryover('acp-a', 'a'),
      nativeSession: { libraryId: 'lib-a' },
    }, h.ops)
    assert.equal(res.ok && res.text, 'answer-A-1')
    const pid = readPid(h.pidFiles.a)
    await waitFor(() => h.late.length >= 1)
    await sleep(120)
    assert.equal(h.late.length, 1)
    const message = h.late[0]!
    assert.equal(message.kind, 'released')
    if (message.kind === 'released') {
      assert.equal(message.reason, 'process-exited')
      assert.equal('event' in message, false)
      assert.equal('wake' in message, false)
    }
    await waitFor(() => !isAlive(pid))
  } finally {
    await h.cleanup()
  }
})
