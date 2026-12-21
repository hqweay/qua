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
