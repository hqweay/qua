import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSubagentPanelModel,
  isSubagentToolRecord,
} from '../src/core/ai/subagent-panel.ts'
import type { DelegatedTaskStatusView } from '../src/core/ai/delegation.ts'

function delegated(partial: Partial<DelegatedTaskStatusView> & { taskId: string }): DelegatedTaskStatusView {
  return {
    taskId: partial.taskId,
    childSessionId: `child-${partial.taskId}`,
    title: '',
    status: 'running',
    workState: 'working',
    summary: null,
    error: null,
    createdAt: 0,
    startedAt: null,
    completedAt: null,
    hasPendingChildRuns: false,
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut: false,
    ...partial,
  }
}

test('合并当前会话：委派任务 + 原生子代理 + OpenCode subagent 工具成功记录，跨库轮次不参与', () => {
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 20_000,
    delegatedTasks: [
      delegated({
        taskId: 'dt-run', title: '后台整理', status: 'running', model: 'gpt-x',
        startedAt: 7_000, createdAt: 7_000, task: '把目录整理好',
      }),
      delegated({
        taskId: 'dt-fail', title: '会失败', status: 'failed', error: 'boom',
        startedAt: 2_000, completedAt: 4_000, createdAt: 2_000,
      }),
    ],
    turns: [
      {
        libraryId: 'lib-A', askedAt: 1_000, answeredAt: 5_000, model: 'deepseek-v4.1-flash',
        subagents: [{ id: 'child-1', name: '调研', status: 'completed', text: '最终结论' }],
        tools: [
          { id: 'delegate-1', name: 'delegate_task', args: '{}', status: 'success', output: 'taskId dt-run' },
          { id: 'status-1', name: 'task_status', args: '{}', status: 'success', output: 'ok' },
        ],
      },
      {
        libraryId: 'lib-A', askedAt: 6_000, answeredAt: 9_000, model: 'opencode/m',
        tools: [{
          id: 'oc-tool-1', name: 'subagent',
          args: JSON.stringify({ description: '检查目录结构', model: 'opencode/m' }),
          status: 'success', output: '完成并提交', ms: 2_500,
        }],
      },
      {
        libraryId: 'lib-B', askedAt: 10_000, answeredAt: 12_000, model: 'other',
        subagents: [{ id: 'child-other', name: '别的库', status: 'completed', text: '不该出现' }],
      },
    ],
  })

  assert.deepEqual(model.rows.map(row => row.key).sort(), [
    'delegated:dt-fail', 'delegated:dt-run', 'native:child-1', 'tool:oc-tool-1',
  ])
  assert.equal(model.rows.some(row => row.id === 'child-other'), false, '异库轮次不得串入')
  assert.equal(model.rows.some(row => row.source === 'tool' && row.id === 'delegate-1'), false)
  assert.equal(model.rows.some(row => row.source === 'tool' && row.id === 'status-1'), false)
  assert.deepEqual(model.counts, { total: 4, running: 1, completed: 2, failed: 1, cancelled: 0 })

  const running = model.rows.find(row => row.key === 'delegated:dt-run')!
  assert.equal(running.canStop, true)
  assert.equal(running.taskId, 'dt-run')
  assert.equal(running.model, 'gpt-x')
  assert.equal(running.task, '把目录整理好')
  assert.equal(running.startedAt, 7_000)
  assert.equal(running.completedAt, undefined)

  const failed = model.rows.find(row => row.key === 'delegated:dt-fail')!
  assert.equal(failed.canStop, false)
  assert.equal(failed.error, 'boom')
  assert.equal(failed.startedAt, 2_000)
  assert.equal(failed.completedAt, 4_000)

  const native = model.rows.find(row => row.key === 'native:child-1')!
  assert.equal(native.source, 'native')
  assert.equal(native.name, '调研')
  assert.equal(native.model, 'deepseek-v4.1-flash')
  assert.equal(native.result, '最终结论')
  assert.equal(native.startedAt, 1_000)
  assert.equal(native.completedAt, 5_000)
  assert.equal(native.canStop, false)

  const tool = model.rows.find(row => row.key === 'tool:oc-tool-1')!
  assert.equal(tool.source, 'tool')
  assert.equal(tool.name, '检查目录结构')
  assert.equal(tool.status, 'completed')
  assert.equal(tool.model, 'opencode/m')
  assert.equal(tool.result, '完成并提交')
  assert.equal(tool.durationMs, 2_500)
  assert.equal(tool.startedAt, 6_000)
  assert.equal(tool.completedAt, 9_000)
  assert.equal(tool.canStop, false)
  assert.match(tool.task, /检查目录结构/)
})

test('同来源同 id 去重：后出现的记录覆盖；有独立原生子代理时不再用工具记录重复造行', () => {
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 10_000,
    turns: [
      {
        libraryId: 'lib-A', askedAt: 1_000, model: 'm',
        subagents: [{ id: 'child-1', name: '旧标题', status: 'running', text: '' }],
        tools: [{ id: 'tool-same', name: 'subagent', args: '{}', status: 'success', output: '重复来源' }],
      },
      {
        libraryId: 'lib-A', askedAt: 2_000, answeredAt: 4_000, model: 'm',
        subagents: [{ id: 'child-1', name: '新标题', status: 'failed', text: '', error: '炸了' }],
        // 该轮有独立子代理事件：subagent 工具成功记录不重复成行
        tools: [{ id: 'tool-second', name: 'subagent', args: '{"description":"重复"}', status: 'success', output: '重复' }],
      },
      {
        // 旧会话无 libraryId：仍保留历史恢复能力
        askedAt: 500, model: 'm',
        tools: [{ id: 'tool-1', name: 'task', args: '{"description":"走子代理任务"}', status: 'success', output: '旧结果' }],
      },
    ],
  })
  const natives = model.rows.filter(row => row.source === 'native')
  assert.equal(natives.length, 1)
  assert.equal(natives[0]!.key, 'native:child-1')
  assert.equal(natives[0]!.name, '新标题')
  assert.equal(natives[0]!.status, 'failed')
  assert.equal(natives[0]!.error, '炸了')
  assert.equal(model.rows.some(row => row.id === 'tool-same'), false)
  assert.equal(model.rows.some(row => row.id === 'tool-second'), false)
  // `task` 工具只有参数明确提到 subagent 才当子代理工具
  assert.equal(model.rows.some(row => row.id === 'tool-1'), false)
  assert.equal(isSubagentToolRecord('task', '{"description":"走子代理任务"}'), false)
  assert.equal(isSubagentToolRecord('task', '{"subagent_type":"general"}'), true)
  assert.equal(isSubagentToolRecord('subagent', '{}'), true)
  assert.equal(isSubagentToolRecord('delegate_task', '{}'), false)
})

test('实时快照合并：运行中的原生子代理/工具行出现并可随后覆盖同 key 的终态；计数含取消/中断', () => {
  const live = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 3_000,
    turns: [],
    live: {
      startedAt: 1_000,
      model: 'live-model',
      subagents: [
        { id: 'live-child', name: '在线调研', status: 'running', text: '流式中' },
        { id: 'live-bad', name: '在线失败', status: 'failed', text: '', error: '网络断' },
      ],
    },
  })
  assert.equal(live.counts.running, 1)
  assert.equal(live.counts.failed, 1)
  const child = live.rows.find(row => row.key === 'native:live-child')!
  assert.equal(child.status, 'running')
  assert.equal(child.model, 'live-model')
  assert.equal(child.startedAt, 1_000)
  assert.equal(child.completedAt, undefined)
  assert.equal(child.result, '流式中')

  const toolLive = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 3_000,
    turns: [],
    live: {
      startedAt: 2_000,
      model: 'm',
      tools: [{ id: 't1', name: 'subagent', args: '{"description":"实时工具"}', status: 'running', output: '进行中' }],
    },
  })
  assert.equal(toolLive.rows[0]!.status, 'running')
  assert.equal(toolLive.rows[0]!.name, '实时工具')

  const final = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 5_000,
    turns: [{
      libraryId: 'lib-A', askedAt: 2_000, answeredAt: 5_000, model: 'm',
      tools: [{ id: 't1', name: 'subagent', args: '{"description":"实时工具"}', status: 'success', output: '最终结果', ms: 2_800 }],
    }],
    delegatedTasks: [
      delegated({ taskId: 'c1', status: 'cancelled', startedAt: 1_000, completedAt: 2_000 }),
      delegated({ taskId: 'i1', title: '中断', status: 'interrupted', error: 'interrupted', startedAt: 1_000, completedAt: 2_000 }),
    ],
  })
  assert.equal(final.rows.find(row => row.key === 'tool:t1')!.status, 'completed')
  assert.equal(final.rows.find(row => row.key === 'tool:t1')!.result, '最终结果')
  assert.deepEqual(final.counts, { total: 3, running: 0, completed: 1, failed: 1, cancelled: 1 })
})
