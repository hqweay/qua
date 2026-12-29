import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentDetectionStore, unknownDetection } from '../src/ui/settings/agent-detection.ts'
import { CLI_AGENTS, type AgentDetection } from '../src/core/ai/agents.ts'
import type { AiPrefs } from '../src/core/ai/config.ts'

function detection(id: AgentDetection['id'], patch: Partial<AgentDetection> = {}): AgentDetection {
  return {
    id,
    install: 'ready',
    command: id,
    login: 'logged-in',
    models: ['m1'],
    configFound: true,
    ...patch,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function makeDeps(initial: AiPrefs, detections: AgentDetection[] | (() => AgentDetection[]), options: { supported?: boolean; callLog?: { count: number; force: boolean[] } } = {}) {
  let ai = initial
  const log = options.callLog ?? { count: 0, force: [] }
  return {
    ai: () => ai,
    saveAi: (next: AiPrefs) => {
      ai = next
    },
    agentsSupported: () => options.supported !== false,
    detectAgents: async (_overrides?: unknown, opts?: { force?: boolean }) => {
      log.count += 1
      if (opts?.force === true) log.force.push(true)
      return typeof detections === 'function' ? detections() : detections
    },
  }
}

test('内置 Agent 探测状态：一次在途检测供多个视图共享，显式刷新才强制重检', async () => {
  const log = { count: 0, force: [] as boolean[] }
  const deps = makeDeps({ configs: [], authMode: 'ask' }, [detection('codex')], { callLog: log })
  const store = new AgentDetectionStore(deps)
  assert.equal(store.isLoaded(), false)
  await Promise.all([store.ensure(), store.ensure()])
  assert.equal(store.isLoaded(), true)
  assert.equal(log.count, 1)
  assert.deepEqual(log.force, [])
  assert.equal(store.detection('codex').install, 'ready')
  assert.equal(store.detection('claude').install, 'missing')
  await store.ensure()
  assert.equal(log.count, 1)

  await store.refresh('explicit', true)
  assert.equal(log.count, 2)
  assert.deepEqual(log.force, [true])
  store.dispose()
})

test('CLI 覆盖命令在探测途中改变时，旧检测结果不落状态且只用新命令强制补检', async () => {
  const first = deferred<AgentDetection[]>()
  const second = deferred<AgentDetection[]>()
  let ai: AiPrefs = { configs: [], authMode: 'ask', cliAgents: { codex: { command: 'codex-old' } } }
  const commands: string[] = []
  const saved: AiPrefs[] = []
  const store = new AgentDetectionStore({
    ai: () => ai,
    saveAi: (next) => { ai = next; saved.push(next) },
    agentsSupported: () => true,
    detectAgents: async (overrides) => {
      const command = overrides?.codex ?? 'codex'
      commands.push(command)
      if (commands.length === 1) return first.promise
      return second.promise
    },
  })

  const notifications: string[] = []
  store.subscribe(kind => notifications.push(kind))
  const initial = store.ensure()
  assert.deepEqual(commands, ['codex-old'])
  ai = { ...ai, cliAgents: { codex: { command: 'codex-new' } } }
  const forced = store.refresh('silent', true)
  first.resolve([detection('codex', { command: 'codex-old' })])
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(store.detection('codex').install, 'missing')
  assert.deepEqual(saved, [], 'the old command result must not sync an agent config')
  assert.deepEqual(commands, ['codex-old', 'codex-new'])
  second.resolve([detection('codex', { command: 'codex-new' })])
  await Promise.all([initial, forced])

  assert.deepEqual(commands, ['codex-old', 'codex-new'])
  assert.deepEqual(notifications, ['silent'], '保存命令后的静默重检不能重置正在编辑的表单')
  assert.equal(store.detection('codex').command, 'codex-new')
  assert.deepEqual(saved.at(-1)?.configs.map((config) => config.baseUrl), ['Codex CLI'])
  store.dispose()
})

test('在途静默检测中的多个强制刷新合并为一次重检', async () => {
  const first = deferred<AgentDetection[]>()
  const second = deferred<AgentDetection[]>()
  let calls = 0
  const deps = makeDeps({ configs: [], authMode: 'ask' }, () => [], { callLog: { count: 0, force: [] } })
  deps.detectAgents = async () => {
    calls += 1
    return calls === 1 ? first.promise : second.promise
  }
  const store = new AgentDetectionStore(deps)
  const initial = store.ensure()
  const notifications: string[] = []
  store.subscribe(kind => notifications.push(kind))
  const refreshes = [store.refresh('explicit', true), store.refresh('explicit', true), store.refresh('silent', true)]
  assert.equal(calls, 1)
  first.resolve([detection('codex')])
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.deepEqual(notifications, [], '已要求重新检测时不展示旧结果')
  second.resolve([detection('claude')])
  await Promise.all([initial, ...refreshes])
  assert.deepEqual(notifications, ['explicit'], '合并后仍应保留手动检测请求')
  assert.equal(calls, 2)
  assert.equal(store.detection('claude').install, 'ready')
  store.dispose()
})

test('内置 Agent 探测状态：只把可用检测同步为配置，重复结果不重复列实例，失败退回不可用', async () => {
  const ai: AiPrefs = { configs: [], authMode: 'ask', cliAgents: { codex: { command: '/custom/codex' } } }
  const deps = makeDeps(ai, [
    detection('codex', { version: '1.2.3' }),
    detection('codex', { version: '9.9.9' }),
    detection('claude', { login: 'logged-out', models: [] }),
    detection('opencode', { install: 'error', login: 'unknown', error: 'timeout', models: [] }),
  ])
  const store = new AgentDetectionStore(deps)
  await store.refresh('silent')
  assert.equal(store.detectionsOf().length, CLI_AGENTS.length)
  assert.equal(store.detectionsOf().filter((d) => d.id === 'codex').length, 1)
  assert.equal(store.detection('codex').version, '1.2.3')
  assert.deepEqual(deps.ai().configs.map((c) => c.agent), ['codex'])
  assert.deepEqual(deps.ai().cliAgents, { codex: { command: '/custom/codex' } })

  const failing = makeDeps(ai, () => {
    throw new Error('spawn failed')
  })
  const failStore = new AgentDetectionStore(failing)
  await failStore.refresh('silent')
  assert.equal(failStore.detection('codex').install, 'error')
  assert.equal(failStore.detection('codex').error, 'spawn-failed')
  assert.deepEqual(failing.ai().configs, [])
  store.dispose()
  failStore.dispose()
})

test('内置 Agent 探测状态：宿主不支持时不拉起检测且清掉旧派生配置', async () => {
  const log = { count: 0, force: [] as boolean[] }
  const ai: AiPrefs = {
    configs: [{
      id: '0192a0b1c2d3e4f50617283940a5b6c7',
      name: 'Codex',
      baseUrl: 'Codex CLI',
      models: ['gpt-5'],
      defaultModel: 'gpt-5',
      agent: 'codex',
    }],
    authMode: 'ask',
  }
  const deps = makeDeps(ai, [detection('codex')], { supported: false, callLog: log })
  const store = new AgentDetectionStore(deps)
  await store.ensure()
  assert.equal(store.isLoaded(), true)
  assert.equal(log.count, 0)
  assert.deepEqual(deps.ai().configs, [])
  assert.equal(unknownDetection('claude').install, 'missing')
  store.dispose()
})
