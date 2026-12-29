import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSubagentPanelModel,
  isSubagentToolRecord,
  subagentElapsedMs,
  type SubagentPanelRow,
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
      {
        libraryId: 'lib-A', askedAt: 13_000, answeredAt: 14_000, model: 'm',
        subagents: [{ id: 'child-no-report', name: '未回报', status: 'unreported', text: '' }],
      },
    ],
  })

  assert.deepEqual(model.rows.map(row => row.key).sort(), [
    'delegated:dt-fail', 'delegated:dt-run', 'native:child-1', 'native:child-no-report', 'tool:oc-tool-1',
  ])
  assert.equal(model.rows.some(row => row.id === 'child-other'), false, '异库轮次不得串入')
  assert.equal(model.rows.find(row => row.id === 'child-no-report')?.status, 'unreported')
  assert.equal(model.rows.some(row => row.source === 'tool' && row.id === 'delegate-1'), false)
  assert.equal(model.rows.some(row => row.source === 'tool' && row.id === 'status-1'), false)
  assert.deepEqual(model.counts, { total: 5, running: 1, completed: 2, failed: 1, cancelled: 0 },
    'unreported is included in total without being miscounted as completed, failed, or cancelled')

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
  assert.equal(native.startedAt, undefined)
  assert.equal(native.completedAt, undefined)
  assert.equal(native.canStop, false)

  const tool = model.rows.find(row => row.key === 'tool:oc-tool-1')!
  assert.equal(tool.source, 'tool')
  assert.equal(tool.name, '检查目录结构')
  assert.equal(tool.status, 'completed')
  assert.equal(tool.model, 'opencode/m')
  assert.equal(tool.result, '完成并提交')
  assert.equal(tool.durationMs, 2_500)
  assert.equal(tool.startedAt, undefined)
  assert.equal(tool.completedAt, undefined)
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
        { id: 'live-child', name: '在线调研', status: 'running', text: '流式中', startedAt: 1_200 },
        { id: 'live-bad', name: '在线失败', status: 'failed', text: '', error: '网络断' },
      ],
    },
  })
  assert.equal(live.counts.running, 1)
  assert.equal(live.counts.failed, 1)
  const child = live.rows.find(row => row.key === 'native:live-child')!
  assert.equal(child.status, 'running')
  assert.equal(child.model, 'live-model')
  assert.equal(child.startedAt, 1_200)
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

test('长任务和结果明确标注省略量，截断不拆开代理对', () => {
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 1000, turns: [],
    delegatedTasks: [delegated({
      taskId: 'long', status: 'completed',
      task: 'a'.repeat(19_999) + '📝', summary: 'b'.repeat(50_005),
    })],
  })
  assert.equal(model.rows[0]!.task, 'a'.repeat(19_999) + '… (+2)')
  assert.equal(model.rows[0]!.result, 'b'.repeat(50_000) + '… (+5)')
  const history = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 1000,
    turns: [
      {
        libraryId: 'lib-A', askedAt: 10, answeredAt: 90, model: 'm',
        subagents: [{ id: 'native', status: 'completed', text: 'c'.repeat(50_005) }],
      },
      {
        libraryId: 'lib-A', askedAt: 100, answeredAt: 200, model: 'm',
        tools: [{ id: 'tool', name: 'subagent', args: 'd'.repeat(20_012), status: 'success', output: 'e'.repeat(50_023) }],
      },
    ],
  })
  assert.ok(history.rows.find(row => row.id === 'native')!.result.endsWith('… (≥50001)'))
  const tool = history.rows.find(row => row.id === 'tool')!
  assert.ok(tool.task.endsWith('… (+12)'))
  assert.ok(tool.result.endsWith('… (+23)'))
})

test('取回原生子任务优先采用明确的工具 ID，只带任务正文，同名或不完整的工具参数不能顶替原任务', () => {
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 1000,
    turns: [{
      libraryId: 'lib-A', askedAt: 10, answeredAt: 90, model: 'm',
      subagents: [
        { id: 'matched', name: '整理', status: 'failed', text: '', toolId: 'second' },
        { id: 'ambiguous', name: '整理', status: 'failed', text: '' },
        { id: 'no-body', status: 'failed', text: '', toolId: 'metadata' },
        { id: 'same-a', name: '提炼', status: 'completed', text: '' },
        { id: 'same-b', name: '提炼', status: 'completed', text: '' },
        { id: 'only', name: '唯一任务', status: 'failed', text: '' },
        { id: 'original', status: 'cancelled', text: '', task: '原来的要求', toolId: 'second' },
      ],
      tools: [
        { id: 'first', name: 'subagent', args: '{"description":"整理","prompt":"另一项"}', status: 'failed', output: '甲' },
        { id: 'second', name: 'subagent', args: '{"description":"整理","prompt":"提取本周待办","model":"m"}', status: 'failed', output: '乙' },
        { id: 'metadata', name: 'subagent', args: '{"model":"m","sessionID":"other"}', status: 'failed', output: '丙' },
        { id: 'alone', name: 'subagent', args: '{"description":"提炼","task":"仅一条回执"}', status: 'success', output: '不确定的结果' },
        { id: 'single', name: 'subagent', args: '{"description":"唯一任务","task":"可以匹配"}', status: 'failed', output: '丁' },
      ],
    }],
  })
  const child = (id: string) => model.rows.find(row => row.id === id)!
  assert.equal(child('matched').task, '提取本周待办')
  assert.equal(child('matched').error, '乙')
  assert.equal(child('ambiguous').task, '')
  assert.equal(child('ambiguous').error, '')
  assert.equal(child('no-body').task, '')
  assert.equal(child('original').task, '原来的要求')
  assert.equal(child('same-a').result, '')
  assert.equal(child('same-b').result, '')
  assert.equal(child('only').task, '可以匹配')
})

test('运行中耗时按子任务自己的 startedAt 实时计算，不被 linked.ms 冻结；历史缺时间不冒用父轮', () => {
  const history = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 20_000,
    turns: [{
      libraryId: 'lib-A', askedAt: 1_000, answeredAt: 9_000, model: 'm',
      subagents: [
        { id: 'old-child', name: '旧任务', status: 'completed', text: '好', toolId: 'tool-old' },
        { id: 'old-run', name: '旧运行', status: 'running', text: '等', toolId: 'tool-run' },
      ],
      tools: [
        { id: 'tool-old', name: 'subagent', args: '{"description":"旧"}', status: 'success', output: '好', ms: 2_500 },
        { id: 'tool-run', name: 'subagent', args: '{"description":"跑"}', status: 'running', output: '', ms: 5_000 },
      ],
    }],
  })
  const oldChild = history.rows.find(row => row.key === 'native:old-child')!
  assert.equal(oldChild.startedAt, undefined, '历史缺时间不得冒用父轮 askedAt')
  assert.equal(oldChild.completedAt, undefined, '历史缺完成时间不得冒用父轮 answeredAt')
  assert.equal(oldChild.durationMs, 2_500, '终态可用关联工具自己的真实耗时')
  const oldRun = history.rows.find(row => row.key === 'native:old-run')!
  assert.equal(oldRun.startedAt, undefined)
  assert.equal(oldRun.durationMs, undefined, '运行中不得被 linked.ms 冻结')

  const live = buildSubagentPanelModel({
    libraryId: 'lib-A',
    now: 20_000,
    turns: [],
    live: {
      startedAt: 1_000,
      model: 'm',
      subagents: [{ id: 'live-run', status: 'running', text: '', startedAt: 3_000, toolId: 't-run' }],
      tools: [{ id: 't-run', name: 'subagent', args: '{"description":"跑"}', status: 'running', output: '', ms: 8_000 }],
    },
  })
  const run = live.rows.find(row => row.key === 'native:live-run')!
  assert.equal(run.startedAt, 3_000)
  assert.equal(run.completedAt, undefined)
  assert.equal(run.durationMs, undefined)
  const now = 10_000
  assert.equal(subagentElapsedMs({ ...run, durationMs: 999 }, now), 7_000, '运行中按 now - startedAt 实时计算')
  assert.equal(subagentElapsedMs({ ...run, startedAt: undefined, durationMs: 999 }, now), null, '运行中缺 startedAt 不冒用固定耗时')
  const done: SubagentPanelRow = { ...run, status: 'completed', startedAt: 3_000, completedAt: 8_000 }
  assert.equal(subagentElapsedMs(done, now), 5_000)
  assert.equal(subagentElapsedMs({ ...done, startedAt: undefined, completedAt: undefined, durationMs: 2_500 }, now), 2_500)
})

test('runId 隔离重复 provider child id，并将同一父轮的原生结果/计划并入委派行', () => {
  const plan = { steps: [{ step: '核对来源', status: 'completed' as const }] }
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 9_000,
    delegatedTasks: [delegated({
      taskId: 'delegate-1', parentRunId: 'run-A', childSessionId: 'child-same',
      title: '后台校对', model: 'delegate-model', status: 'running',
    })],
    turns: [
      { libraryId: 'lib-A', runId: 'run-A', askedAt: 1_000, model: 'parent-model', subagents: [
        { id: 'thread-1', childSessionId: 'child-same', status: 'completed', text: '校对完成', model: 'child-model', plan },
      ] },
      { libraryId: 'lib-A', runId: 'run-B', askedAt: 2_000, model: 'parent-model', subagents: [
        { id: 'thread-1', status: 'running', text: '' },
      ] },
    ],
  })
  assert.equal(model.rows.length, 2, '跨父轮复用的 provider id 不覆盖另一条记录')
  const delegatedRow = model.rows.find(row => row.source === 'delegated')!
  assert.equal(delegatedRow.status, 'completed')
  assert.equal(delegatedRow.model, 'delegate-model', '已确认的具体任务模型优先于父模型')
  assert.equal(delegatedRow.result, '校对完成')
  assert.deepEqual(delegatedRow.plan, plan)
  assert.equal(delegatedRow.canStop, false)
  assert.equal(model.rows.some(row => row.key === 'native:run-B:thread-1'), true)
})

test('只在库校验后展开 steer 快照；历史与实时旧运行保留原 run/model 并去重', () => {
  const plan = { steps: [{ step: '收集证据', status: 'completed' as const }] }
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 10_000,
    turns: [
      {
        libraryId: 'lib-A', runId: 'current-run', model: 'new-model',
        steers: [{ runId: 'old-run', askedAt: 5_000, plan, subagents: [
          { id: 'same-child', status: 'cancelled', text: '', plan },
        ] }],
      },
      {
        libraryId: 'lib-B', runId: 'foreign-run', model: 'foreign-model',
        steers: [{ runId: 'foreign-old', subagents: [
          { id: 'must-not-leak', status: 'completed', text: 'x' },
        ] }],
      },
    ],
    live: {
      runId: 'current-run', model: 'new-model',
      steers: [{ runId: 'old-run', askedAt: 5_000, plan, subagents: [
        { id: 'same-child', status: 'cancelled', text: '', plan },
      ] }],
    },
  })
  assert.equal(model.rows.length, 1, 'live and history snapshots for the same run/child map to one row')
  assert.equal(model.rows[0]!.key, 'native:old-run:same-child')
  assert.equal(model.rows[0]!.parentRunId, 'old-run')
  assert.equal(model.rows[0]!.model, 'new-model')
  assert.deepEqual(model.rows[0]!.plan, plan)
  assert.equal(model.rows.some(row => row.id === 'must-not-leak'), false)
  assert.deepEqual(model.counts, { total: 1, running: 0, completed: 0, failed: 0, cancelled: 1 })
})

test('interrupted steer tool fallback uses its actual run id and stays separate from the resumed run', () => {
  const model = buildSubagentPanelModel({
    libraryId: 'lib-A', now: 8_000,
    turns: [{
      libraryId: 'lib-A', runId: 'resumed-run', model: 'resumed-model',
      steers: [{ runId: 'interrupted-run', tools: [{
        id: 'tool-1', name: 'subagent', args: '{"description":"旧尝试"}', status: 'success', output: '旧结果',
      }] }],
      subagents: [{ id: 'same-id', status: 'running', text: '' }],
    }],
  })
  assert.deepEqual(model.rows.map(row => row.key).sort(), ['native:resumed-run:same-id', 'tool:interrupted-run:tool-1'])
  const interrupted = model.rows.find(row => row.parentRunId === 'interrupted-run')!
  assert.equal(interrupted.model, 'resumed-model')
  assert.equal(interrupted.result, '旧结果')
})
