import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_NATIVE_BINDINGS_MAX,
  canWriteNativeOutcome,
  findNativeSessionBinding,
  findNativeSessionOwner,
  nativeSessionProviderInstance,
  nativeSessionSupport,
  nativeSessionWorkspaceScope,
  normalizeAgentNativeSessionOutcome,
  normalizeAgentNativeSessionRequest,
  normalizeNativeSessionBindings,
  upsertNativeSessionBinding,
} from '../src/core/ai/native-sessions.ts'
import { normalizeAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import { createDeviceStore, createLocalStorageAdapter, DEFAULT_PREFS, DEVICE_KEY, normalizePrefs, type Prefs } from '../src/core/infra/workspace.ts'
import { installMemoryLocalStorage, peekMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

installMemoryLocalStorage()

const binding = (overrides: Record<string, unknown> = {}) => ({
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-a',
  libraryId: 'lib-a',
  cwd: '/tmp/qua-native-session',
  nativeId: 'native-1',
  updatedAt: 10,
  ...overrides,
})

test('native binding 清洗：只留合法隔离字段，坏路径/控制字符/凭据字段不落盘', () => {
  assert.deepEqual(normalizeNativeSessionBindings([
    binding(),
    binding({ nativeId: 'native-2', updatedAt: 20 }),
    binding({ provider: 'opencode-acp', libraryId: 'lib-b', cwd: '/tmp/other' }),
    binding({ cwd: 'relative/path' }),
    binding({ nativeId: 'bad\nid' }),
    { ...binding({ nativeId: 'native-3' }), token: 'secret', env: { QUA_API_TOKEN: 'secret' }, prompt: 'history' },
    null,
    'bad',
  ]), [
    binding({ nativeId: 'native-2', updatedAt: 20 }),
    binding({ libraryId: 'lib-b', cwd: '/tmp/other' }),
  ])
  assert.equal(JSON.stringify(normalizeNativeSessionBindings([
    { ...binding({ nativeId: 'native-x' }), token: 'secret' },
  ])).includes('secret'), false)
})

test('native binding 按 provider 实例+库+工作目录隔离查找与更新', () => {
  const list = normalizeNativeSessionBindings([
    binding(),
    binding({ providerInstance: 'opencode:cfg-b' }),
    binding({ libraryId: 'lib-b' }),
    binding({ cwd: '/tmp/other' }),
  ])
  assert.equal(findNativeSessionBinding(list, {
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
    cwd: '/tmp/qua-native-session',
  })?.nativeId, 'native-1')
  assert.equal(findNativeSessionBinding(list, {
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-b',
  })?.libraryId, 'lib-b')
  assert.equal(findNativeSessionBinding(list, {
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-c',
  }), null)
  assert.equal(findNativeSessionBinding(list, {
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
    cwd: '/tmp/other',
  })?.cwd, '/tmp/other')

  const updated = upsertNativeSessionBinding(list, binding({ nativeId: 'native-new', updatedAt: 99 }))
  assert.equal(updated.length, list.length, '同 scope 覆盖而非新增')
  assert.equal(updated[0]!.nativeId, 'native-new')
  assert.equal(updated.filter(item => item.cwd === '/tmp/qua-native-session' && item.libraryId === 'lib-a' && item.providerInstance === 'opencode:cfg-a').length, 1)

  const many = Array.from({ length: ASSISTANT_NATIVE_BINDINGS_MAX + 4 }, (_, index) =>
    binding({ libraryId: `lib-${index}`, updatedAt: index }))
  const capped = normalizeNativeSessionBindings(many)
  assert.equal(capped.length, ASSISTANT_NATIVE_BINDINGS_MAX)
  assert.equal(capped[0]!.updatedAt, ASSISTANT_NATIVE_BINDINGS_MAX + 3)
})

test('native session 记录随设备会话归一往返，凭据与坏绑定丢弃', () => {
  const normalized = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      id: 's1',
      createdAt: 1,
      updatedAt: 2,
      draft: '',
      materials: { kind: 'explicit', scope: [] },
      nativeSessions: [
        { ...binding(), token: 'secret-token' },
        binding({ cwd: 'relative' }),
        binding({ nativeId: 'native-b', cwd: '/tmp/b', updatedAt: 20 }),
      ],
    }],
  })
  const record = normalized.sessions[0]!
  assert.deepEqual(record.nativeSessions, [
    binding({ nativeId: 'native-b', cwd: '/tmp/b', updatedAt: 20 }),
    binding(),
  ])
  assert.equal(JSON.stringify(record).includes('secret-token'), false)
  assert.equal('nativeSessions' in normalizeAssistantSessions({
    sessions: [{ id: 'plain', createdAt: 1, updatedAt: 1, materials: { kind: 'explicit', scope: [] } }],
  }).sessions[0]!, false, '旧会话无 nativeSessions 不补字段')
})

test('native 续接请求/结果形状校验：scope 不匹配/缺字段拒绝', () => {
  assert.equal(nativeSessionProviderInstance('opencode', 'cfg-a'), 'opencode:cfg-a')
  assert.equal(nativeSessionProviderInstance('opencode', 'bad key'), null)
  assert.equal(nativeSessionWorkspaceScope({
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
  }), 'opencode-acp\nopencode:cfg-a\nlib-a')
  assert.equal(nativeSessionWorkspaceScope({
    provider: 'opencode-acp',
    providerInstance: 'bad key',
    libraryId: 'lib-a',
  }), null)

  const request = normalizeAgentNativeSessionRequest({
    libraryId: 'lib-a',
    previous: { ...binding(), token: 'secret' },
    resumePrompt: { system: 'SYS', user: 'INCREMENT' },
    extra: 'drop',
  })
  assert.deepEqual(request, {
    libraryId: 'lib-a',
    previous: binding(),
    resumePrompt: { system: 'SYS', user: 'INCREMENT' },
  })
  assert.equal('token' in (request?.previous ?? {}), false)
  assert.equal(normalizeAgentNativeSessionRequest({ libraryId: 'lib a' }), null)
  assert.equal(normalizeAgentNativeSessionRequest({ libraryId: 'lib-a', previous: binding({ cwd: 'relative' }) }), null)
  assert.equal(normalizeAgentNativeSessionRequest({ libraryId: 'lib-a', resumePrompt: { user: 1 } }), null)

  assert.deepEqual(normalizeAgentNativeSessionOutcome({
    status: 'resumed',
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
    nativeId: 'native-1',
    cwd: '/tmp/qua-native-session',
    secret: 'drop',
  }), {
    status: 'resumed',
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
    nativeId: 'native-1',
    cwd: '/tmp/qua-native-session',
  })
  assert.equal(normalizeAgentNativeSessionOutcome({
    status: 'created',
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
  }), null, 'created/resumed 必须带 nativeId+cwd')
  assert.equal(normalizeAgentNativeSessionOutcome({
    status: 'resume-failed',
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a',
    detail: 'resume load failed!',
  }), null, 'detail 只收封闭安全码')
})

test('provider 能力表：全部内置 CLI 原生会话均可用，OMP 由官方仓库证据确认', () => {
  assert.deepEqual(nativeSessionSupport('opencode', true), {
    provider: 'opencode-acp',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('opencode', false), {
    provider: 'opencode-cli',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('codex', false), {
    provider: 'codex-cli',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('claude', false), {
    provider: 'claude-cli',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('pi', false), {
    provider: 'pi-cli',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('deepseek-harness', false), {
    provider: 'deepseek-harness-cli',
    supportsNew: true,
    supportsResume: true,
  })
  assert.deepEqual(nativeSessionSupport('oh-my-pi', true), {
    provider: 'oh-my-pi-cli',
    supportsNew: true,
    supportsResume: true,
  })
})

test('设备偏好规范化保留会话 native 绑定字段且不把凭据写进偏好', async () => {
  resetMemoryLocalStorage()
  const key = `${DEVICE_KEY}-native-sessions-test`
  const store = createDeviceStore(createLocalStorageAdapter(key))
  const prefs = normalizePrefs({
    assistantSessions: {
      activeId: 's1',
      sessions: [{ id: 's1', createdAt: 1, updatedAt: 2, materials: { kind: 'explicit', scope: [] }, nativeSessions: [binding()] }],
    },
  })
  const saved = await store.save({
    prefs: { ...DEFAULT_PREFS, assistantSessions: prefs.assistantSessions } as Prefs,
    folded: {},
    bodyFolded: {},
  })
  assert.equal(saved.ok, true)
  const raw = peekMemoryLocalStorage(key) ?? ''
  assert.equal(raw.includes('secret'), false)
  const loaded = await store.load()
  assert.deepEqual(loaded.prefs.assistantSessions.sessions[0]?.nativeSessions, [binding()])
})

test('原生线程归属唯一：findNativeSessionOwner 按 provider+实例+nativeId 跨对话只认最新拥有者', () => {
  const sessions = [
    { id: 's1', updatedAt: 10, nativeSessions: [binding({ nativeId: 'native-1' })] },
    { id: 's2', updatedAt: 20, nativeSessions: [binding({ nativeId: 'native-1', libraryId: 'lib-b', cwd: '/tmp/b' })] },
    { id: 's3', updatedAt: 30, nativeSessions: [binding({ nativeId: 'native-1', providerInstance: 'opencode:cfg-b' })] },
    { id: 's4', updatedAt: 40, nativeSessions: [binding({ nativeId: 'native-2' })] },
  ]
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), 's2', '同线程命中多个对话时取会话 updatedAt 最新（不按库/cwd 放宽）')
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-2',
  }), 's4')
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-b', nativeId: 'native-1',
  }), 's3')
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-c', nativeId: 'native-1',
  }), null)
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'missing',
  }), null)
  assert.equal(findNativeSessionOwner(undefined, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), null)
})

test('异步完成归属守卫：原对话/实例/轮次或拥有者变了就不结算', () => {
  const guard = {
    sessionId: 's1', runId: 'run-1', provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a', targetKey: '["cfg-a","http://x","m"]',
  }
  const state = {
    sessionExists: true, closed: false, currentRunId: 'run-1',
    currentTargetKey: '["cfg-a","http://x","m"]', currentProvider: 'opencode-acp',
    currentProviderInstance: 'opencode:cfg-a', ownerSessionId: 's1',
  }
  assert.equal(canWriteNativeOutcome(guard, state), true)
  assert.equal(canWriteNativeOutcome(guard, { ...state, ownerSessionId: null }), true)
  assert.equal(canWriteNativeOutcome(guard, { ...state, ownerSessionId: 's2' }), false, '原线程被另一对话占用不写回')
  assert.equal(canWriteNativeOutcome(guard, { ...state, sessionExists: false }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, closed: true }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentRunId: 'run-2' }), false, '旧轮次不结算新轮次')
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentTargetKey: '["cfg-b","http://x","m"]' }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentProvider: 'codex-cli' }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentProviderInstance: 'opencode:cfg-b' }), false)
  assert.equal(canWriteNativeOutcome({ ...guard, runId: '' }, state), false, '缺轮次身份不写回')
})
