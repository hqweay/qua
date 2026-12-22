import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createDelegatedTask,
  delegatedTaskStatusView,
  finalizeDelegatedTask,
  normalizeDelegatedTasksSnapshot,
  serializeDelegatedTasksSnapshot,
  type DelegatedTaskTarget,
} from '../src/core/ai/delegation.ts'
import {
  childThreadSessionId,
  createAssistantSessionRecord,
  isChildThreadSession,
  normalizeAssistantChildThread,
  normalizeAssistantSessions,
} from '../src/core/ai/assistant-sessions.ts'
import { buildSubagentPanelModel } from '../src/core/ai/subagent-panel.ts'
import { nativeResumeOwnership, nativeSessionOwnership } from '../src/core/ai/native-sessions.ts'
import { createDelegationService } from '../electron/ai/delegation.ts'
import { runDelegatedChildTask } from '../electron/ai/delegation-child.ts'
import type { AgentHostOps } from '../src/core/ai/agents.ts'

const TARGET: DelegatedTaskTarget = {
  configId: 'cfg-open',
  baseUrl: 'OpenCode CLI',
  model: 'opencode/m1',
  agent: 'opencode',
  scope: 'write',
  proposal: false,
}

const READ_TARGET: DelegatedTaskTarget = {
  ...TARGET,
  scope: 'read',
  proposal: true,
}

const OWNER = { sessionId: 'sess-parent', libraryId: 'lib-1', senderId: 7, runId: 'run-p1' }

const CHILD_NATIVE = {
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-open',
  libraryId: 'lib-1',
  cwd: '/tmp/qua-lib-1',
  nativeId: 'ses_child_001',
  updatedAt: 500,
}

test('委派任务持久化并透传真实原生绑定、usage 与权限上限；跨库绑定被丢弃', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qua-child-thread-'))
  try {
    const storePath = join(dir, 'delegated-tasks.json')
    const base = createDelegatedTask(
      { task: '总结文档要点', title: '文档总结' },
      { ...OWNER, target: READ_TARGET },
      'dt-abc',
      100,
    )
    const settled = finalizeDelegatedTask(
      [base],
      'dt-abc',
      { status: 'completed', result: '共三条要点' },
      200,
      {
        nativeSession: CHILD_NATIVE,
        usage: { input: 120, output: 45 },
      },
    )
    assert.equal(settled.changed, true)
    assert.deepEqual(settled.task?.nativeSession, CHILD_NATIVE)
    assert.deepEqual(settled.task?.usage, { input: 120, output: 45 })

    const restored = normalizeDelegatedTasksSnapshot(serializeDelegatedTasksSnapshot(settled.tasks))
    assert.equal(restored.length, 1)
    assert.deepEqual(restored[0]?.nativeSession, CHILD_NATIVE)
    assert.deepEqual(restored[0]?.usage, { input: 120, output: 45 })

    const view = delegatedTaskStatusView(restored[0]!)
    assert.equal(view.childSessionId, 'child-dt-abc')
    assert.equal(view.scope, 'read')
    assert.equal(view.proposal, true)
    assert.deepEqual(view.nativeSession, CHILD_NATIVE)
    assert.deepEqual(view.usage, { input: 120, output: 45 })
    assert.equal(view.parentRunId, 'run-p1')
    assert.equal(view.provider, 'opencode')

    // 跨库 nativeSession 必须被归一丢弃，绝不跨库复用
    const crossLib = normalizeDelegatedTasksSnapshot([{
      ...restored[0]!,
      nativeSession: { ...CHILD_NATIVE, libraryId: 'lib-other' },
    }])
    assert.equal(crossLib[0]?.nativeSession, undefined)
    assert.ok(storePath.endsWith('delegated-tasks.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runDelegatedChildTask：宿主支持 ensureSessionDir 时请求并回传原生会话与真实 usage', async () => {
  const task = createDelegatedTask(
    { task: '核查引用', title: '核查引用' },
    { ...OWNER, target: TARGET },
    'dt-native-1',
    100,
  )
  let capturedNative: unknown = null
  const result = await runDelegatedChildTask({
    apiPort: 31415,
    resolveAcpInstance: () => null,
    runAcpAgentChat: async () => { throw new Error('unused') },
    runAgentChat: async (req) => {
      capturedNative = req.nativeSession
      return {
        ok: true,
        text: '核查完成',
        usage: { input: 88, output: 32 },
        session: {
          status: 'created',
          provider: 'opencode-acp',
          providerInstance: 'opencode:cfg-open',
          libraryId: 'lib-1',
          cwd: '/tmp/qua-lib-1',
          nativeId: 'ses_child_real',
        },
      }
    },
    budgetKeyFor: () => undefined,
    createOps: () => ({
      ensureSessionDir: () => '/tmp/qua-lib-1',
    }) as unknown as AgentHostOps,
  }, task, { signal: new AbortController().signal, target: TARGET })

  assert.deepEqual(capturedNative, { libraryId: 'lib-1' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.usage, { input: 88, output: 32 })
  assert.equal(result.nativeSession?.nativeId, 'ses_child_real')
  assert.equal(result.nativeSession?.libraryId, 'lib-1')

  // 服务落盘并对外 listTasks 保留 nativeSession 与 usage
  const dir = mkdtempSync(join(tmpdir(), 'qua-child-svc-'))
  try {
    const svc = createDelegationService({
      storePath: join(dir, 'delegated-tasks.json'),
      newId: () => 'dt-svc-1',
      now: () => 1000,
      runTask: async () => result,
    })
    const created = await svc.delegateTask({ ...OWNER, delegation: true, target: TARGET }, { task: '核查引用', title: '核查引用' })
    assert.equal(created.ok, true)
    await new Promise(r => setTimeout(r, 25))
    const listed = await svc.listTasks(OWNER)
    assert.equal(listed.ok, true)
    const tasks = (listed.result as { tasks: ReturnType<typeof delegatedTaskStatusView>[] }).tasks
    assert.equal(tasks[0]?.status, 'completed')
    assert.equal(tasks[0]?.nativeSession?.nativeId, 'ses_child_real')
    assert.deepEqual(tasks[0]?.usage, { input: 88, output: 32 })
    svc.shutdown()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('子对话确定性 ID、模式判定与重启恢复：旧任务/工具记录明确为 local，有原生绑定才是 native', () => {
  const idA = childThreadSessionId({
    libraryId: 'lib-1',
    parentSessionId: 'sess-parent',
    source: 'delegated',
    sourceId: 'dt-1',
    childSessionId: 'child-dt-1',
  })
  const idB = childThreadSessionId({
    libraryId: 'lib-1',
    parentSessionId: 'sess-parent',
    source: 'delegated',
    sourceId: 'dt-1',
    childSessionId: 'child-dt-1',
  })
  assert.equal(idA, 'child-dt-1')
  assert.equal(idA, idB)

  const toolIdA = childThreadSessionId({ libraryId: 'lib-1', parentSessionId: 'sess-parent', source: 'tool', sourceId: 'call-9' })
  const toolIdB = childThreadSessionId({ libraryId: 'lib-1', parentSessionId: 'sess-parent', source: 'tool', sourceId: 'call-9' })
  const toolIdOtherLib = childThreadSessionId({ libraryId: 'lib-2', parentSessionId: 'sess-parent', source: 'tool', sourceId: 'call-9' })
  assert.equal(toolIdA, toolIdB)
  assert.notEqual(toolIdA, toolIdOtherLib)

  const panel = buildSubagentPanelModel({
    libraryId: 'lib-1',
    now: 1000,
    delegatedTasks: [
      {
        taskId: 'dt-native',
        childSessionId: 'child-dt-native',
        title: '原生子任务',
        task: '原任务',
        status: 'completed',
        workState: 'result_available',
        summary: '结果',
        error: null,
        createdAt: 100,
        startedAt: 100,
        completedAt: 200,
        hasPendingChildRuns: false,
        hasPendingQuestion: false,
        pendingApproval: null,
        waitTimedOut: false,
        nativeSession: CHILD_NATIVE,
        usage: { input: 10, output: 5 },
      },
      {
        taskId: 'dt-legacy',
        childSessionId: 'child-dt-legacy',
        title: '旧任务',
        task: '旧原任务',
        status: 'failed',
        workState: 'result_available',
        summary: null,
        error: 'timeout',
        createdAt: 90,
        startedAt: 90,
        completedAt: 150,
        hasPendingChildRuns: false,
        hasPendingQuestion: false,
        pendingApproval: null,
        waitTimedOut: false,
      },
    ],
    turns: [{
      libraryId: 'lib-1',
      askedAt: 50,
      answeredAt: 80,
      tools: [{ id: 'tool-1', name: 'subagent', args: '{"task":"查资料"}', status: 'success', output: '查到了' }],
    }],
  })
  const byKey = new Map(panel.rows.map(row => [row.key, row]))
  assert.equal(byKey.get('delegated:dt-native')?.continuationMode, 'native')
  assert.equal(byKey.get('delegated:dt-native')?.nativeSession?.nativeId, 'ses_child_001')
  assert.deepEqual(byKey.get('delegated:dt-native')?.usage, { input: 10, output: 5 })
  assert.equal(byKey.get('delegated:dt-legacy')?.continuationMode, 'local')
  assert.equal(byKey.get('tool:tool-1')?.continuationMode, 'local')

  // 无 nativeId 即使强写 mode='native' 也必须退回 'local'
  assert.equal(normalizeAssistantChildThread({
    parentSessionId: 'sess-parent',
    libraryId: 'lib-1',
    source: 'delegated',
    sourceId: 'dt-legacy',
    mode: 'native',
  })?.mode, 'local')

  // 重启恢复：子对话与其父会话均保留，isChildThreadSession 正确区分
  const parent = createAssistantSessionRecord({ id: 'sess-parent', materials: { kind: 'explicit', scope: [] }, now: 100 })
  parent.nativeSessions = [{ ...CHILD_NATIVE, nativeId: 'ses_parent_only' }]
  const child = createAssistantSessionRecord({ id: 'child-dt-native', materials: { kind: 'explicit', scope: [] }, now: 200 })
  child.nativeSessions = [CHILD_NATIVE]
  child.childThread = {
    parentSessionId: 'sess-parent',
    libraryId: 'lib-1',
    source: 'delegated',
    sourceKey: 'delegated:dt-native',
    sourceId: 'dt-native',
    taskId: 'dt-native',
    childSessionId: 'child-dt-native',
    nativeId: CHILD_NATIVE.nativeId,
    mode: 'native',
    permissionCap: 'read',
    proposalCap: true,
  }
  const normalized = normalizeAssistantSessions({ activeId: child.id, sessions: [parent, child] })
  assert.equal(normalized.activeId, 'child-dt-native')
  assert.equal(normalized.sessions.filter(isChildThreadSession).length, 1)
  assert.equal(normalized.sessions.filter(s => !isChildThreadSession(s)).length, 1)

  // 父会话原生 ID 与子会话原生 ID 严格隔离
  assert.equal(nativeSessionOwnership(normalized.sessions, {
    provider: CHILD_NATIVE.provider,
    providerInstance: CHILD_NATIVE.providerInstance,
    nativeId: CHILD_NATIVE.nativeId,
  }).kind, 'unique')
  assert.equal(nativeResumeOwnership(normalized.sessions, {
    selfSessionId: 'sess-parent',
    provider: CHILD_NATIVE.provider,
    providerInstance: CHILD_NATIVE.providerInstance,
    nativeId: CHILD_NATIVE.nativeId,
  }), 'conflict')
})
