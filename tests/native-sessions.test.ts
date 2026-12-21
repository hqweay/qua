import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_NATIVE_BINDINGS_MAX,
  applyNativeSessionOutcome,
  canWriteNativeOutcome,
  findNativeSessionBinding,
  findNativeSessionOwner,
  nativeResumeOwnership,
  nativeSessionOwnership,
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

test('原生线程归属唯一：重复绑定按歧义阻断，不按变化的 updatedAt 转交旧绑定', () => {
  const sessions = [
    { id: 's1', updatedAt: 10, nativeSessions: [binding({ nativeId: 'native-1' })] },
    { id: 's2', updatedAt: 20, nativeSessions: [binding({ nativeId: 'native-1', libraryId: 'lib-b', cwd: '/tmp/b' })] },
    { id: 's3', updatedAt: 30, nativeSessions: [binding({ nativeId: 'native-1', providerInstance: 'opencode:cfg-b' })] },
    { id: 's4', updatedAt: 40, nativeSessions: [binding({ nativeId: 'native-2' })] },
  ]
  assert.deepEqual(nativeSessionOwnership(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), { kind: 'ambiguous', sessionIds: ['s1', 's2'] }, '同线程命中多个对话即歧义，不按 updatedAt 选赢家')
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), null, '歧义时没有唯一拥有者')
  // updatedAt 反转也不会把旧绑定判给另一对话
  const reordered = sessions.map(item => item.id === 's1' ? { ...item, updatedAt: 999 } : item)
  assert.deepEqual(nativeSessionOwnership(reordered, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), { kind: 'ambiguous', sessionIds: ['s1', 's2'] })
  assert.deepEqual(nativeSessionOwnership(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-2',
  }), { kind: 'unique', sessionId: 's4' })
  assert.equal(findNativeSessionOwner(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-2',
  }), 's4')
  assert.deepEqual(nativeSessionOwnership(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-b', nativeId: 'native-1',
  }), { kind: 'unique', sessionId: 's3' })
  assert.deepEqual(nativeSessionOwnership(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-c', nativeId: 'native-1',
  }), { kind: 'none' })
  assert.deepEqual(nativeSessionOwnership(sessions, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'missing',
  }), { kind: 'none' })
  assert.deepEqual(nativeSessionOwnership(undefined, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), { kind: 'none' })
  // resume 发出前的归属判定：唯一属于自己才可续接；他对话/歧义都禁止
  assert.equal(nativeResumeOwnership(sessions, {
    selfSessionId: 's1', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), 'ambiguous')
  assert.equal(nativeResumeOwnership([{ id: 's1', updatedAt: 1, nativeSessions: [binding({ nativeId: 'native-1' })] }], {
    selfSessionId: 's1', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), 'own')
  assert.equal(nativeResumeOwnership([{ id: 's2', updatedAt: 1, nativeSessions: [binding({ nativeId: 'native-1' })] }], {
    selfSessionId: 's1', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), 'conflict')
  assert.equal(nativeResumeOwnership([], {
    selfSessionId: 's1', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', nativeId: 'native-1',
  }), 'none')
})

test('异步完成归属守卫：原对话/实例/轮次或拥有者变了就不结算', () => {
  const guard = {
    sessionId: 's1', runId: 'run-1', provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a', targetKey: '["cfg-a","http://x","m"]',
  }
  const state = {
    sessionExists: true, closed: false, currentRunId: 'run-1',
    currentTargetKey: '["cfg-a","http://x","m"]', currentProvider: 'opencode-acp',
    currentProviderInstance: 'opencode:cfg-a', ownerSessionIds: ['s1'],
  }
  assert.equal(canWriteNativeOutcome(guard, state), true)
  assert.equal(canWriteNativeOutcome(guard, { ...state, ownerSessionIds: [] }), true)
  assert.equal(canWriteNativeOutcome(guard, { ...state, ownerSessionIds: ['s2'] }), false, '原线程被另一对话占用不写回')
  assert.equal(canWriteNativeOutcome(guard, { ...state, ownerSessionIds: ['s1', 's2'] }), false, '历史重复绑定歧义不写回')
  assert.equal(canWriteNativeOutcome(guard, { ...state, sessionExists: false }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, closed: true }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentRunId: 'run-2' }), false, '旧轮次不结算新轮次')
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentTargetKey: '["cfg-b","http://x","m"]' }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentProvider: 'codex-cli' }), false)
  assert.equal(canWriteNativeOutcome(guard, { ...state, currentProviderInstance: 'opencode:cfg-b' }), false)
  assert.equal(canWriteNativeOutcome({ ...guard, runId: '' }, state), false, '缺轮次身份不写回')
})

test('成功回复的原生元数据结算：缺失保留成功不写绑定，完整结果按归属写入，非法仍拒绝', () => {
  const guard = {
    sessionId: 's1', runId: 'run-1', provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a', targetKey: '["cfg-a","http://x","m"]',
  }
  const state = {
    sessionExists: true, closed: false, currentRunId: 'run-1',
    currentTargetKey: '["cfg-a","http://x","m"]', currentProvider: 'opencode-acp',
    currentProviderInstance: 'opencode:cfg-a', ownerSessionIds: ['s1'],
  }
  const common = {
    guard, state,
    expected: { provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a' },
    previous: null,
    deliveredItemIds: ['u:1:h', 'a:1:h'],
    updatedAt: 50,
  }

  // 旧主进程没有返回 session 字段：保留正文成功，不伪造绑定、不推进交付水位
  assert.deepEqual(applyNativeSessionOutcome({ ...common, raw: undefined }), { kind: 'missing' })
  assert.equal('binding' in applyNativeSessionOutcome({ ...common, raw: undefined }), false)

  // 新主进程首轮 created：按当前活动轮次结算并写绑定，交付水位含本轮键
  const created = applyNativeSessionOutcome({
    ...common,
    raw: {
      status: 'created', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
      libraryId: 'lib-a', nativeId: 'ses_new', cwd: '/tmp/qua-native-session',
    },
  })
  assert.deepEqual(created, {
    kind: 'accepted',
    binding: {
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a',
      cwd: '/tmp/qua-native-session', nativeId: 'ses_new', updatedAt: 50,
      deliveredItemIds: ['u:1:h', 'a:1:h'],
    },
  })

  // 新主进程续接 resumed：必须同 nativeId，并合并旧水位/新水位/迟到子代理键
  const previous = {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a',
    cwd: '/tmp/qua-native-session', nativeId: 'ses_new', updatedAt: 40,
    deliveredItemIds: ['u:0:old', 'a:0:old'],
  }
  const resumed = applyNativeSessionOutcome({
    ...common,
    previous,
    deliveredItemIds: ['u:1:h', 'a:1:h'],
    injectedSubagentKeys: ['sub:1'],
    raw: {
      status: 'resumed', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
      libraryId: 'lib-a', nativeId: 'ses_new', cwd: '/tmp/qua-native-session',
    },
  })
  assert.equal(resumed.kind, 'accepted')
  assert.deepEqual(resumed.kind === 'accepted' ? resumed.binding?.deliveredItemIds : null, [
    'u:0:old', 'a:0:old', 'u:1:h', 'a:1:h', 'sub:1',
  ])

  // 首轮 unsupported 允许成功但不写绑定；已有绑定后 unsupported 拒绝
  assert.deepEqual(applyNativeSessionOutcome({
    ...common,
    raw: { status: 'unsupported', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a' },
  }), { kind: 'accepted', binding: null })
  assert.deepEqual(applyNativeSessionOutcome({
    ...common,
    previous,
    raw: { status: 'unsupported', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a' },
  }), { kind: 'rejected' })

  // 归属冲突/轮次已清空/非 created 首轮/非 resumed 旧绑定/坏元数据都不得放宽
  const valid = {
    status: 'created', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a', nativeId: 'ses_new', cwd: '/tmp/qua-native-session',
  }
  for (const input of [
    { ...common, raw: valid, state: { ...state, ownerSessionIds: ['s1', 's2'] } },
    { ...common, raw: valid, state: { ...state, ownerSessionIds: ['s2'] } },
    { ...common, raw: valid, state: { ...state, currentRunId: null } },
    { ...common, raw: valid, state: { ...state, currentProviderInstance: 'opencode:cfg-b' } },
    { ...common, raw: valid, state: { ...state, closed: true } },
    { ...common, previous, raw: valid },
    { ...common, raw: { ...valid, status: 'resumed' } },
    { ...common, previous, raw: { ...valid, status: 'resumed', nativeId: 'ses_other' } },
    { ...common, raw: { ...valid, status: 'resume-failed', detail: 'resume-load-failed' } },
    { ...common, raw: { ...valid, providerInstance: 'opencode:cfg-b' } },
    { ...common, raw: { ...valid, libraryId: 'lib-b' } },
    { ...common, raw: null },
  ]) {
    assert.deepEqual(applyNativeSessionOutcome(input), { kind: 'rejected' })
  }
})
