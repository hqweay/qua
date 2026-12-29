import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ACP_CHILD_UPDATE_METHOD,
  acpChildUpdateEvents,
  acpUpdateEvents,
  releaseAcpToolLinks,
} from '../src/core/ai/acp.ts'
import {
  applyAiStreamEvent,
  createAssistantStreamState,
  createCliStreamDecoder,
  parseAiStreamEnvelope,
  sanitizeAiStreamEventForIpc,
} from '../src/core/ai/stream.ts'
import { applyAiSubagentEvent, normalizeAiSubagents, type AiSubagentInfo } from '../src/core/ai/subagents.ts'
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
  assert.equal(applied.item.provider, 'opencode-acp', '迟到事件缺提供方时从可信 target 补齐')
  assert.equal(applied.item.providerInstance, 'opencode:cfg-a')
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
  assert.equal(recoveredItem.status, 'unreported', 'restart cannot claim a still-running child was cancelled')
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

test('原生子任务从关联工具提取指令正文，保留子会话、提供方、独立起止时间和工具结果', () => {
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
  assert.equal(row.task, '查资料', '带回草稿的是原始指令，不包含工具参数和描述')
  assert.equal(row.name, '调研')
  assert.equal(row.toolId, 'call-1')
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

test('工作记录先按所属轮次打开详情，明确选择继续对话后才进入隔离的子会话', () => {
  const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const ui = read('src/ui/overlay/ai-batch.ts')
  const work = read('src/ui/overlay/assistant-work.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  for (const owner of ['snapshot', 'turn', 'steer']) {
    assert.ok(ui.includes('this.workAgentActions(' + owner + '.runId)'), '活动入口必须传递对应轮次 ' + owner)
  }
  const actions = ui.slice(ui.indexOf('private workAgentActions('), ui.indexOf('private refreshSubagentPanel('))
  assert.match(actions, /onOpenSubagent:[\s\S]*?setSubagentPanelOpen\(true\)[\s\S]*?openAgent\(item\.id, runId, item\.childSessionId\)/)
  assert.doesNotMatch(actions, /openChildThread/, '检查工作记录不应跳离父会话')
  assert.match(ui, /onOpenChat: row => \{[\s\S]*?openChildThread\(row\)/, '仅详情中的显式导航进入子会话')
  assert.match(work, /if \(handle\.openable && handle\.item && onOpenSubagent\)[\s\S]*?onOpenSubagent\(handle\.item\)/, '工作记录行点击回调子代理')
  assert.match(wiring, /if \(activeId !== null && activeChildThreadOf\(activeId\)\) \{[\s\S]*?t\('ui\.ai\.childThread\.noNested'\)/, '子对话内禁止嵌套打开')
  assert.match(wiring, /const permissionCap:[\s\S]*?const proposalCap[\s\S]*?permissionCap,[\s\S]*?proposalCap,/, '打开子对话保留原任务权限上限/提案标志')
  assert.equal(normalizeAiSubagents([{ id: 'x', status: 'running', text: '' }]).length, 1)
})

test('IPC 脱敏透传 subagent 身份/关联：id=call-1 与真实子 ID 不同仍可去重与续接，不放宽绑定校验', () => {
  const secret = 'mcp-secret-token'
  const redact = (text: string): string => text.split(secret).join('***')
  const event: AiStreamEvent = {
    type: 'subagent',
    id: 'call-1',
    name: `调研 ${secret}`,
    status: 'completed',
    text: `结果 ${secret}`,
    task: `任务 ${secret}`,
    childSessionId: 'ses_child_9',
    toolId: 'call-1',
    provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
  }
  const safe = sanitizeAiStreamEventForIpc(event, redact)
  assert.equal(safe.type, 'subagent')
  if (safe.type !== 'subagent') return
  assert.equal(safe.id, 'call-1')
  assert.equal(safe.name, '调研 ***')
  assert.equal(safe.text, '结果 ***')
  assert.equal(safe.task, '任务 ***')
  assert.equal(safe.childSessionId, 'ses_child_9')
  assert.equal(safe.toolId, 'call-1')
  assert.equal(safe.provider, 'opencode-acp')
  assert.equal(safe.providerInstance, 'opencode:cfg-a')

  const payload = structuredClone({ runId: 'run-ipc', event: safe })
  const parsed = parseAiStreamEnvelope(payload)
  assert.ok(parsed)
  let state = applyAiStreamEvent(createAssistantStreamState(), parsed.event)
  state = applyAiStreamEvent(state, { type: 'subagent', id: 'call-1', status: 'completed', text: '最终' })
  assert.equal(state.subagents.length, 1, '同子任务后续更新按 id 去重')
  const item = state.subagents[0]!
  assert.equal(item.id, 'call-1')
  assert.equal(item.childSessionId, 'ses_child_9')
  assert.equal(item.toolId, 'call-1')
  assert.equal(item.provider, 'opencode-acp')
  assert.equal(item.providerInstance, 'opencode:cfg-a')

  const panel = buildSubagentPanelModel({
    libraryId: 'lib-a',
    now: 10_000,
    turns: [],
    live: {
      model: 'm',
      subagents: state.subagents,
      tools: [{ id: 'call-1', name: 'subagent', args: '{}', status: 'success', output: '工具结果' }],
    },
  })
  assert.equal(panel.rows.length, 1, '关联工具行按 toolId 去重')
  const row = panel.rows[0]!
  assert.equal(row.key, 'native:call-1')
  assert.equal(row.toolId, 'call-1')
  assert.equal(row.childSessionId, 'ses_child_9')
  assert.equal(row.provider, 'opencode-acp')
  assert.equal(row.providerInstance, 'opencode:cfg-a')

  const parentBinding = {
    provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', libraryId: 'lib-a',
    cwd: 'C:/workspace/lib-a', nativeId: 'ses_parent', updatedAt: 1,
  }
  const bindingInput = {
    libraryId: 'lib-a',
    parentRecord: { id: 'sess-parent', nativeSessions: [parentBinding] },
    sessions: [{ id: 'sess-parent', nativeSessions: [parentBinding] }],
    native: { provider: 'opencode-acp', providerInstance: 'opencode:cfg-a', customAcp: false },
    now: 10,
  }
  const wiring = readFileSync(new URL('../src/app/wiring/ai-batch.ts', import.meta.url), 'utf8')
  assert.match(wiring, /const provider = item\.provider \?\? nativeRoute\?\.provider/, '实时事件缺提供方时从当前可信路由补齐')
  assert.match(wiring, /const providerInstance = item\.providerInstance \?\? nativeRoute\?\.providerInstance/, '实时事件缺实例时从当前可信路由补齐且不覆盖已有值')
  assert.match(wiring, /stampSubagentEvent\(prevSubagents, next\.subagents, event, now, owner\.nativeRoute\)/, '实时流统一经 stampSubagentEvent 补齐')
  const verified = verifiedChildBindingForOpen({ ...bindingInput, row })
  assert.equal(verified?.nativeId, 'ses_child_9', '绑定真实子会话 ID 而非工具调用 ID call-1')
  assert.notEqual(verified?.nativeId, row.id)
  assert.equal(verifiedChildBindingForOpen({ ...bindingInput, row: { ...row, childSessionId: undefined } }), null, '缺真实子会话 ID 时不得硬绑')
  assert.equal(verifiedChildBindingForOpen({ ...bindingInput, row: { ...row, source: 'tool', childSessionId: 'call-1' } }), null, '工具 ID 不可冒充原生子 ID')
})

test('ACP 根 task 工具按会话+toolCallId 记住身份与子会话关联：无名更新映射、后台 running/迟到终态、终态与释放回收、不串会话', () => {
  const acpNext = (): string => 'generated-tool'
  const sessionA = 'root-link-A'
  const sessionB = 'root-link-B'
  assert.deepEqual(acpUpdateEvents({
    sessionUpdate: 'tool_call', toolCallId: 'call-x', title: 'task',
    rawInput: { description: '查目录', prompt: '看结构' },
  }, acpNext, sessionA), [{
    type: 'tool', id: 'call-x', name: 'task',
    args: '{"description":"查目录","prompt":"看结构"}',
  }])

  const otherSession = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-x', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_other', status: 'completed' } },
  }, acpNext, sessionB)
  assert.equal(otherSession.length, 1)
  assert.equal(otherSession[0]!.type, 'tool', '同 toolCallId 他会话不串映射')

  const running = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-x', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_child_x', status: 'running' } },
  }, acpNext, sessionA)
  assert.deepEqual(running[1], {
    type: 'subagent', id: 'ses_child_x', name: '查目录', status: 'running',
    task: '{"description":"查目录","prompt":"看结构"}',
    childSessionId: 'ses_child_x', toolId: 'call-x',
  }, '后包无名仅 metadata.sessionID/status 仍映射；后台 running 不误判完成')

  const done = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-x', status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: '最终结果' } }],
    rawOutput: { metadata: { sessionID: 'ses_child_x', status: 'completed' } },
  }, acpNext, sessionA)
  assert.deepEqual(done[1], {
    type: 'subagent', id: 'ses_child_x', name: '查目录', status: 'completed', text: '最终结果',
    task: '{"description":"查目录","prompt":"看结构"}',
    childSessionId: 'ses_child_x', toolId: 'call-x',
  })

  const afterTerminal = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-x', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_child_x', status: 'completed' } },
  }, acpNext, sessionA)
  assert.equal(afterTerminal.length, 1)
  assert.equal(afterTerminal[0]!.type, 'tool', '终态后映射及时回收')

  acpUpdateEvents({ sessionUpdate: 'tool_call', toolCallId: 'call-f', title: 'subagent' }, acpNext, sessionA)
  const failed = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-f', status: 'failed',
    rawOutput: { metadata: { sessionID: 'ses_child_f', status: 'failed', error: 'boom' } },
  }, acpNext, sessionA)
  assert.deepEqual(failed[1], {
    type: 'subagent', id: 'ses_child_f', status: 'failed', error: 'boom',
    childSessionId: 'ses_child_f', toolId: 'call-f',
  })

  acpUpdateEvents({ sessionUpdate: 'tool_call', toolCallId: 'call-r', title: 'task' }, acpNext, sessionA)
  releaseAcpToolLinks(sessionA)
  const released = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-r', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_child_r', status: 'completed' } },
  }, acpNext, sessionA)
  assert.equal(released.length, 1, '显式释放后不再映射')

  const shared = 'root-link-carry'
  acpUpdateEvents({
    sessionUpdate: 'tool_call', toolCallId: 'call-c', title: 'task',
    rawInput: { description: '迟到' },
  }, acpNext, shared)
  const liveEvents = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-c', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_child_c', status: 'running' } },
  }, acpNext, shared)
  const liveSubagent = liveEvents.find(event => event.type === 'subagent')
  assert.ok(liveSubagent)
  const subagents = applyAiSubagentEvent([], liveSubagent)
  const registry = new AcpCarryoverRegistry()
  assert.equal(registry.register({
    workerKey: 'w-link',
    target: target({ conversationId: 'conv-link', libraryId: 'lib-link' }),
    rootSessionId: shared,
    subagents,
  }), true)
  const late = registry.handleNotification('w-link', {
    jsonrpc: '2.0', method: 'session/update',
    params: {
      sessionId: shared,
      update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'call-c', status: 'completed',
        rawOutput: { metadata: { sessionID: 'ses_child_c', status: 'completed' } },
      },
    },
  })
  assert.equal(late.length, 1, '父轮结束后 carryover 共用同一映射')
  const message = late[0]!
  assert.equal(message.kind, 'update')
  if (message.kind !== 'update') return
  assert.equal(message.childId, 'ses_child_c')
  assert.equal(message.wake, true)
  assert.equal(message.event.id, 'ses_child_c')
  assert.equal(message.event.status, 'completed')
  assert.equal(message.event.name, '迟到')
  assert.equal(message.event.childSessionId, 'ses_child_c')
  assert.equal(message.event.toolId, 'call-c')

  const afterCarry = acpUpdateEvents({
    sessionUpdate: 'tool_call_update', toolCallId: 'call-c', status: 'completed',
    rawOutput: { metadata: { sessionID: 'ses_child_c', status: 'completed' } },
  }, acpNext, shared)
  assert.equal(afterCarry.length, 1, 'carryover 终态回收映射')
  releaseAcpToolLinks()
})
