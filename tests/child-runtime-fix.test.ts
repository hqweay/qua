import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ACP_CHILD_UPDATE_METHOD,
  acpChildUpdateEvents,
  acpUpdateEvents,
} from '../src/core/ai/acp.ts'
import { applyAiStreamEvent, createAssistantStreamState, createCliStreamDecoder } from '../src/core/ai/stream.ts'
import { normalizeAiSubagents, type AiSubagentInfo } from '../src/core/ai/subagents.ts'
import { normalizeAssistantSessions, recoverInterruptedAssistantSessions } from '../src/core/ai/assistant-sessions.ts'
import {
  AcpCarryoverRegistry,
  applyLateSubagentReleaseToTurns,
  applyLateSubagentToTurns,
  normalizeAiLateSubagentMessage,
  type AgentCarryoverContext,
} from '../src/core/ai/subagent-carryover.ts'
import { buildSubagentPanelModel, subagentPanelRowFromInfo } from '../src/core/ai/subagent-panel.ts'
import { verifiedChildBindingForOpen } from '../src/core/ai/child-open.ts'
import { createAssistantWorkView, type AssistantWorkSnapshot } from '../src/ui/overlay/assistant-work.ts'

const target = (overrides: Partial<AgentCarryoverContext> = {}): AgentCarryoverContext => ({
  libraryId: 'lib-a',
  conversationId: 'conv-1',
  turnId: 'run-1',
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-a',
  owner: '7',
  ...overrides,
})

const binding = (overrides: Partial<{
  provider: string
  providerInstance: string
  libraryId: string
  cwd: string
  nativeId: string
  updatedAt: number
}> = {}) => ({
  provider: 'opencode-acp',
  providerInstance: 'opencode:cfg-a',
  libraryId: 'lib-a',
  cwd: 'C:/workspace/lib-a',
  nativeId: 'ses_parent',
  updatedAt: 1,
  ...overrides,
})

test('OpenCode child_update status 型可证终态；工具终态不伪造成子代理运行/终态', () => {
  const base = { rootSessionId: 'root-1', childSessionId: 'ses_child_1', title: '调研', type: 'status' }
  assert.deepEqual(acpChildUpdateEvents({ ...base, status: 'created' }), [
    { type: 'subagent', id: 'ses_child_1', name: '调研', status: 'running' },
  ])
  assert.deepEqual(acpChildUpdateEvents({ ...base, status: 'running' }), [
    { type: 'subagent', id: 'ses_child_1', name: '调研', status: 'running' },
  ])
  assert.deepEqual(acpChildUpdateEvents({ ...base, status: 'completed' }), [
    { type: 'subagent', id: 'ses_child_1', name: '调研', status: 'completed' },
  ])
  assert.deepEqual(acpChildUpdateEvents({ ...base, status: 'failed', error: { message: 'boom' } }), [
    { type: 'subagent', id: 'ses_child_1', name: '调研', status: 'failed', error: 'boom' },
  ])
  assert.deepEqual(acpChildUpdateEvents({ ...base, status: 'interrupted' }), [
    { type: 'subagent', id: 'ses_child_1', name: '调研', status: 'cancelled' },
  ])
  // 工具终态（完成/失败）不代表子代理完成/失败，也不重复发 running
  assert.deepEqual(acpChildUpdateEvents({
    ...base,
    type: 'update',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ses_child_1:call-1',
      title: 'read: file.ts',
      status: 'completed',
    },
  }), [])
  assert.deepEqual(acpChildUpdateEvents({
    ...base,
    type: 'update',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ses_child_1:call-1',
      title: 'read: file.ts',
      status: 'in_progress',
    },
  }), [{ type: 'subagent', id: 'ses_child_1', name: '调研', status: 'running' }])
})

test('根会话 task/subagent 工具更新按 metadata.sessionID 关联真实子会话：running 不误判完成，completed 才落终态与结果', () => {
  const running = acpUpdateEvents({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-sub-1',
    title: 'subagent',
    status: 'completed',
    rawInput: { description: '查目录', prompt: '看结构', background: true },
    rawOutput: { metadata: { sessionID: 'ses_child_9', status: 'running' } },
    content: [{ type: 'text', text: 'Working.' }],
  }, () => 'tool-1')
  assert.equal(running[0]?.type, 'tool')
  assert.deepEqual(running[1], {
    type: 'subagent',
    id: 'ses_child_9',
    name: '查目录',
    status: 'running',
    task: JSON.stringify({ description: '查目录', prompt: '看结构', background: true }),
    childSessionId: 'ses_child_9',
    toolId: 'call-sub-1',
  })
  const done = acpUpdateEvents({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-sub-1',
    title: 'subagent',
    status: 'completed',
    rawInput: { description: '查目录', prompt: '看结构' },
    rawOutput: { metadata: { sessionID: 'ses_child_9', status: 'completed' } },
    content: [{ type: 'text', text: '最终结果' }],
  }, () => 'tool-1')
  assert.deepEqual(done[1], {
    type: 'subagent',
    id: 'ses_child_9',
    name: '查目录',
    status: 'completed',
    text: '最终结果',
    task: JSON.stringify({ description: '查目录', prompt: '看结构' }),
    childSessionId: 'ses_child_9',
    toolId: 'call-sub-1',
  })
})

test('父轮后迟到 status 终态可唤醒并回写原轮；释放/断连/重启把仍在运行收为取消或失败，不永久假运行', () => {
  const registry = new AcpCarryoverRegistry()
  const subagents: AiSubagentInfo[] = [{ id: 'ses_child_1', name: '调研', status: 'running', text: '早' }]
  assert.equal(registry.register({
    workerKey: 'worker-1', target: target(), rootSessionId: 'root-1', subagents,
  }), true)
  const msg = registry.handleNotification('worker-1', {
    jsonrpc: '2.0',
    method: ACP_CHILD_UPDATE_METHOD,
    params: {
      rootSessionId: 'root-1', childSessionId: 'ses_child_1', title: '调研',
      type: 'status', status: 'completed',
    },
  })
  assert.equal(msg.length, 1)
  assert.equal(msg[0]!.kind, 'update')
  if (msg[0]!.kind !== 'update') return
  assert.equal(msg[0]!.wake, true)
  const turn = { runId: 'run-1', libraryId: 'lib-a', subagents }
  const applied = applyLateSubagentToTurns([turn], msg[0]!, 5_000)
  assert.ok(applied?.changed)
  assert.equal(applied.item.status, 'completed')
  assert.equal(applied.item.text, '早')
  assert.equal(applied.item.completedAt, 5_000)
  const normalized = normalizeAiLateSubagentMessage({ ...msg[0], owner: '7' })
  assert.equal(normalized?.kind, 'update')

  const releaseStopped = normalizeAiLateSubagentMessage({
    kind: 'released', ...target(), rootSessionId: 'root-1', reason: 'stopped',
  })
  assert.ok(releaseStopped && releaseStopped.kind === 'released')
  const cancelled = applyLateSubagentReleaseToTurns([turn], releaseStopped, 6_000)
  assert.ok(cancelled?.changed)
  assert.equal(cancelled.turns[0]!.subagents?.[0]?.status, 'cancelled')
  assert.equal(cancelled.turns[0]!.subagents?.[0]?.completedAt, 6_000)

  const releaseExited = normalizeAiLateSubagentMessage({
    kind: 'released', ...target(), rootSessionId: 'root-1', reason: 'process-exited',
  })
  assert.ok(releaseExited && releaseExited.kind === 'released')
  const failed = applyLateSubagentReleaseToTurns([turn], releaseExited, 7_000)
  assert.ok(failed?.changed)
  assert.equal(failed.turns[0]!.subagents?.[0]?.status, 'failed')

  const loaded = normalizeAssistantSessions({
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2, draft: '', materials: { kind: 'explicit', scope: [] },
      attachments: [], selectedModel: '', permission: 'read', reasoningTarget: '', reasoningSelected: '',
      messages: [{
        question: '问', text: '主答', answeredAt: 900, libraryId: 'lib-a',
        subagents: [{ id: 'ses_child_1', name: '调研', status: 'running', text: '' }],
      }],
    }],
  })
  const recovered = recoverInterruptedAssistantSessions(loaded)
  const recoveredItem = recovered.state.sessions[0]!.messages[0]!.subagents![0]!
  assert.equal(recoveredItem.status, 'cancelled')
  assert.equal(recoveredItem.completedAt, 900)
})

test('OpenCode CLI task/subagent 工具映射为子代理事件：保留原任务、真实子ID、终态与结果', () => {
  const decoder = createCliStreamDecoder('opencode')
  const events = [
    ...decoder.push(`${JSON.stringify({
      type: 'tool_use',
      part: {
        id: 'call-1', tool: 'task',
        state: { status: 'in_progress', input: { description: '查目录', prompt: '看结构' } },
      },
    })}\n`),
    ...decoder.push(`${JSON.stringify({
      type: 'tool_use',
      part: {
        id: 'call-1', tool: 'task',
        state: {
          status: 'completed',
          input: { description: '查目录', prompt: '看结构' },
          output: 'task_id: ses_child_9\n<task_result>\n完成结论\n</task_result>',
        },
      },
    })}\n`),
  ]
  events.push(...decoder.end())
  const state = events.reduce(applyAiStreamEvent, createAssistantStreamState())
  assert.equal(state.subagents.length, 1)
  const child = state.subagents[0]!
  assert.equal(child.id, 'call-1')
  assert.equal(child.name, '查目录')
  assert.equal(child.status, 'completed')
  assert.equal(child.text, '完成结论')
  assert.equal(child.childSessionId, 'ses_child_9')
  assert.equal(child.toolId, 'call-1')
  assert.match(child.task ?? '', /查目录/)
})

test('面板 nativeRow 补齐 childSessionId/provider/task，用独立起止时间并关联工具结果；工作记录点击可打开继续', () => {
  const panel = buildSubagentPanelModel({
    libraryId: 'lib-a',
    now: 10_000,
    turns: [{
      libraryId: 'lib-a', askedAt: 1_000, answeredAt: 9_000, model: 'opencode/m',
      subagents: [{
        id: 'ses_child_1', name: '调研', status: 'completed', text: '',
        provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
        startedAt: 3_000, completedAt: 5_500, toolId: 'call-1',
      }],
      tools: [{
        id: 'call-1', name: 'subagent',
        args: '{"description":"调研","prompt":"查资料"}',
        status: 'success', output: '工具侧结果', ms: 8_000,
      }],
    }],
  })
  assert.equal(panel.rows.length, 1)
  const row = panel.rows[0]!
  assert.equal(row.source, 'native')
  assert.equal(row.childSessionId, 'ses_child_1')
  assert.equal(row.provider, 'opencode-acp')
  assert.equal(row.providerInstance, 'opencode:cfg-a')
  assert.equal(row.task, '{"description":"调研","prompt":"查资料"}')
  assert.equal(row.result, '工具侧结果')
  assert.equal(row.startedAt, 3_000)
  assert.equal(row.completedAt, 5_500)
  assert.equal(row.durationMs, 2_500)
  assert.equal(panel.rows.some(item => item.id === 'call-1'), false)

  const fallback = subagentPanelRowFromInfo({
    id: 'ses_child_1', name: '调研', status: 'completed', text: '结果',
    childSessionId: 'ses_child_1', provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    startedAt: 100, completedAt: 600,
  })
  assert.equal(fallback.childSessionId, 'ses_child_1')
  assert.equal(fallback.provider, 'opencode-acp')
  assert.equal(fallback.durationMs, 500)
})

test('原生续接前核验真实子ID+实例+库+cwd+能力，绝不复用父ID；其余降级本地', () => {
  const parent = { id: 'parent', nativeSessions: [binding()] }
  const native = { provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', customAcp: false }
  const base = {
    libraryId: 'lib-a',
    parentRecord: parent,
    sessions: [parent],
    native,
    now: 10,
  }
  const derived = verifiedChildBindingForOpen({
    ...base,
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  })
  assert.deepEqual(derived, {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    libraryId: 'lib-a', cwd: 'C:/workspace/lib-a', nativeId: 'ses_child_1', updatedAt: 10,
  })
  // 父原生 ID 绝不复用
  assert.equal(verifiedChildBindingForOpen({
    ...base,
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_parent',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }), null)
  // 实例/库/cwd/能力任一不匹配都拒绝
  assert.equal(verifiedChildBindingForOpen({
    ...base,
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:other',
    },
  }), null)
  assert.equal(verifiedChildBindingForOpen({
    ...base, libraryId: 'lib-b',
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }), null)
  assert.equal(verifiedChildBindingForOpen({
    ...base,
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
      nativeSession: binding({ nativeId: 'ses_child_1', cwd: 'C:/workspace/other' }),
    },
  }), null)
  assert.equal(verifiedChildBindingForOpen({
    ...base, native: null,
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }), null)
  // 自定义 ACP 派生候选不能自行声称可续接；带主进程已验证绑定才可
  assert.equal(verifiedChildBindingForOpen({
    ...base,
    native: { provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', customAcp: true },
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }), null)
  const stored = verifiedChildBindingForOpen({
    ...base,
    native: { provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', customAcp: true },
    row: {
      id: 'ses_child_1', source: 'delegated', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
      nativeSession: binding({ nativeId: 'ses_child_1' }),
    },
  })
  assert.equal(stored?.nativeId, 'ses_child_1')
  // 其他对话占用同一原生 ID 冲突拒绝；排除当前子对话后可升级
  const sibling = { id: 'sibling', nativeSessions: [binding({ nativeId: 'ses_child_1' })] }
  assert.equal(verifiedChildBindingForOpen({
    ...base, sessions: [parent, sibling],
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }), null)
  assert.ok(verifiedChildBindingForOpen({
    ...base, sessions: [parent, sibling], excludeSessionId: 'sibling',
    row: {
      id: 'ses_child_1', source: 'native', childSessionId: 'ses_child_1',
      provider: 'opencode-acp', providerInstance: 'opencode:cfg-a',
    },
  }))
})

test('工作记录真实点击：子代理行显示独立耗时并回调打开子对话，关联工具行去重', () => {
  type Listener = (event: Record<string, unknown>) => void
  class FakeElement {
    tagName: string
    children: FakeElement[] = []
    parentNode: FakeElement | null = null
    dataset: Record<string, string> = {}
    style: Record<string, string> = {}
    attributes: Record<string, string> = {}
    listeners: Record<string, Listener[]> = {}
    textContent = ''
    innerHTML = ''
    className = ''
    id = ''
    title = ''
    type = ''
    hidden = false
    open = false
    scrollHeight = 0
    scrollTop = 0
    clientHeight = 0
    readonly classList = {
      add: (...names: string[]) => {
        const current = new Set(this.className.split(/\s+/).filter(Boolean))
        for (const name of names) current.add(name)
        this.className = [...current].join(' ')
      },
      contains: (name: string) => this.className.split(/\s+/).includes(name),
    }
    constructor(tag: string) { this.tagName = tag.toUpperCase() }
    append(...nodes: (FakeElement | string)[]): void {
      for (const node of nodes) {
        if (typeof node === 'string') this.textContent += node
        else this.appendChild(node)
      }
    }
    appendChild(node: FakeElement): FakeElement {
      node.parentNode = this
      this.children.push(node)
      return node
    }
    insertBefore(node: FakeElement, ref: FakeElement | null): FakeElement {
      node.parentNode = this
      const index = ref ? this.children.indexOf(ref) : -1
      if (index < 0) this.children.push(node)
      else this.children.splice(index, 0, node)
      return node
    }
    remove(): void {
      if (this.parentNode) {
        const index = this.parentNode.children.indexOf(this)
        if (index >= 0) this.parentNode.children.splice(index, 1)
      }
    }
    removeChild(node: FakeElement): void {
      const index = this.children.indexOf(node)
      if (index >= 0) this.children.splice(index, 1)
      node.parentNode = null
    }
    replaceChildren(...nodes: FakeElement[]): void {
      for (const child of this.children) child.parentNode = null
      this.children = []
      for (const node of nodes) this.appendChild(node)
    }
    setAttribute(name: string, value: string): void { this.attributes[name] = value }
    addEventListener(type: string, listener: Listener): void {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener]
    }
    closest(selector: string): FakeElement | null {
      const cls = selector.startsWith('.') ? selector.slice(1) : ''
      if (cls !== '' && this.className.split(/\s+/).includes(cls)) return this
      let parent = this.parentNode
      while (parent) {
        if (cls !== '' && parent.className.split(/\s+/).includes(cls)) return parent
        parent = parent.parentNode
      }
      return null
    }
    dispatch(type: string): Record<string, unknown> {
      const event: Record<string, unknown> = {
        type,
        target: this,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { event.defaultPrevented = true },
        stopPropagation() { event.propagationStopped = true },
      }
      for (const listener of this.listeners[type] ?? []) listener(event)
      return event
    }
  }
  const previousDocument = (globalThis as { document?: unknown }).document
  const previousButton = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement
  try {
    ;(globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    }
    ;(globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeElement

    const opened: AiSubagentInfo[] = []
    const snapshot: AssistantWorkSnapshot = {
      text: '', reasoning: '', active: false, open: true,
      tools: [{
        id: 'call-1', name: 'subagent', args: '{}', status: 'success', output: '工具结果', ms: 9_000,
      }],
      subagents: [{
        id: 'ses_child_1', name: '调研', status: 'completed', text: '最终结论',
        startedAt: 1_000, completedAt: 126_000, toolId: 'call-1',
      }],
    }
    const view = createAssistantWorkView(snapshot, {
      open: true,
      now: 130_000,
      onOpenSubagent: item => opened.push(item),
    })
    const walk = (node: FakeElement): FakeElement[] => [node, ...node.children.flatMap(walk)]
    const nodes = walk(view.element as unknown as FakeElement)
    const summary = nodes.find(node => node.className.includes('batch-subagent-summary'))
    const elapsed = nodes.find(node => node.className.includes('batch-subagent-elapsed'))
    assert.ok(summary)
    assert.ok(elapsed)
    assert.equal(elapsed.hidden, false)
    assert.equal(elapsed.textContent, '2 分 5 秒')
    assert.equal(nodes.some(node => node.className.includes('batch-tool-summary')), false, '关联工具行去重')

    const click = summary.dispatch('click')
    assert.equal(click.defaultPrevented, true)
    assert.equal(opened.length, 1)
    assert.equal(opened[0]!.id, 'ses_child_1')
    assert.equal(opened[0]!.toolId, 'call-1')
  } finally {
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = previousDocument
    if (previousButton === undefined) delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement
    else (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = previousButton
  }
})

test('工作记录点击接线：UI 回调接到 openChildThread，父子隔离且保留权限上限', () => {
  const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const work = read('src/ui/overlay/assistant-work.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  assert.match(ui, /onOpenSubagent: item => this\.openSubagentWorkItem\(item\)/, '流式/历史工作块都接回调')
  assert.match(ui, /private openSubagentWorkItem\(item: AiSubagentInfo\)[\s\S]*?this\.controls\.openChildThread\(row\)/, '点击后走真实子对话打开路径')
  assert.match(work, /if \(handle\.openable && handle\.item && onOpenSubagent\)[\s\S]*?onOpenSubagent\(handle\.item\)/, '工作记录行点击回调子代理')
  assert.match(wiring, /if \(activeId !== null && activeChildThreadOf\(activeId\)\) \{[\s\S]*?t\('ui\.ai\.childThread\.noNested'\)/, '子对话内禁止嵌套打开')
  assert.match(wiring, /const permissionCap:[\s\S]*?const proposalCap[\s\S]*?permissionCap,[\s\S]*?proposalCap,/, '打开子对话保留原任务权限上限/提案标志')
  assert.equal(normalizeAiSubagents([{ id: 'x', status: 'running', text: '' }]).length, 1)
})
