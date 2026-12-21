import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantChatInput } from '../src/core/ai/assistant.ts'
import { withAssistantContext } from '../src/core/ai/assistant-handoff.ts'
import { buildChatBody } from '../src/core/ai/provider.ts'
import {
  runAcpAgentChat,
  runAgentChat,
  type AgentAcpHandle,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import { nativeSessionProviderInstance } from '../src/core/ai/native-sessions.ts'
import type { AcpRegistryInstance } from '../src/core/ai/acp-registry.ts'

function makeHost(opts: {
  runs?: (file: string, args: readonly string[], options: AgentRunOptions) => AgentRunResult
  runAcp?: (file: string, args: readonly string[], options: AgentRunOptions) => AgentAcpHandle
  runAcpIsolated?: (file: string, args: readonly string[], options: AgentRunOptions) => AgentAcpHandle
} = {}) {
  const temps = new Map<string, string>()
  const writes: { path: string; content: string }[] = []
  const calls: { file: string; args: readonly string[]; opts: AgentRunOptions }[] = []
  let seq = 0
  const ops: AgentHostOps = {
    platform: 'linux',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: (id) => `/opt/${id === 'deepseek-harness' ? 'dsh' : id}`,
    resolveAcpExecutable: (command) => `/opt/${command}`,
    run: async (file, args, options) => {
      calls.push({ file, args, opts: options })
      if (opts.runs) return opts.runs(file, args, options)
      return { ok: true, code: 0, stdout: 'ok\n', stderr: '' }
    },
    ...(opts.runAcp ? { runAcp: opts.runAcp } : {}),
    ...(opts.runAcpIsolated ? { runAcpIsolated: opts.runAcpIsolated } : {}),
    writeTempFile: (content, prefix) => {
      seq += 1
      const path = `/tmp/${prefix ?? 'qua-temp'}-${seq}.txt`
      temps.set(path, content)
      writes.push({ path, content })
      return path
    },
    removeTempFile: (path) => {
      temps.delete(path)
    },
    createTempDir: () => {
      seq += 1
      return `/tmp/work-${seq}`
    },
    removeTempDir: () => {},
    ensureSessionDir: () => '/tmp/stable',
    openTerminal: async () => ({ ok: true }),
  }
  return { ops, calls, temps, writes }
}

function written(host: { writes: { path: string; content: string }[] }, path: string): string {
  return host.writes.find(entry => entry.path === path)?.content ?? ''
}

function acpScript(script: (ctx: {
  msg: Record<string, unknown>
  send: (msg: unknown) => void
  finish: (result: AgentRunResult) => void
}) => void): {
  runAcp: (file: string, args: readonly string[], options: AgentRunOptions) => AgentAcpHandle
  requests: Record<string, unknown>[]
} {
  const requests: Record<string, unknown>[] = []
  const runAcp = (_file: string, _args: readonly string[], options: AgentRunOptions): AgentAcpHandle => {
    let resolveResult!: (result: AgentRunResult) => void
    let settled = false
    const finished = new Promise<AgentRunResult>((resolve) => {
      resolveResult = (result) => {
        if (settled) return
        settled = true
        resolve(result)
      }
    })
    const send = (msg: unknown): void => {
      options.onStdout?.(JSON.stringify(msg) + '\n')
    }
    return {
      write: (text: string): void => {
        for (const line of text.split('\n')) {
          if (line.trim() === '') continue
          const msg = JSON.parse(line) as Record<string, unknown>
          requests.push(msg)
          queueMicrotask(() => {
            if (!settled) script({ msg, send, finish: resolveResult })
          })
        }
      },
      close: (): void => {
        resolveResult({ ok: true, code: 0, stdout: '', stderr: '' })
      },
      result: finished,
    }
  }
  return { runAcp, requests }
}

test('纯净首条与续聊上下文分离：用户原文不进上下文、交接不拼进用户消息', () => {
  const first = assistantChatInput('你好')
  assert.equal(first.prompt.user, '你好')
  assert.equal(first.prompt.context, undefined)

  const follow = assistantChatInput('继续', [{ question: '你好', text: '你好！' }])
  assert.equal(follow.prompt.user, '继续')
  const context = JSON.parse(follow.prompt.context ?? '{}') as { history: { question: string; text: string }[] }
  assert.deepEqual(context.history, [{ question: '你好', text: '你好！' }])
  assert.equal(follow.prompt.user.includes('你好！'), false)

  const handed = withAssistantContext({ system: 'SYS', user: '继续' }, 'Context handoff (delta): 旧轮次')
  assert.equal(handed.user, '继续')
  assert.match(handed.context ?? '', /Context handoff/)
})

test('HTTP 请求体：用户消息只含原文，上下文单独进入 system 消息', () => {
  const body = buildChatBody({
    baseUrl: 'https://api.example.test', model: 'm', system: 'SYS', user: '你好',
    context: '{"history":[{"question":"旧问","text":"旧答"}]}',
  }) as { messages: { role: string; content: string }[] }
  assert.equal(body.messages.at(-1)?.role, 'user')
  assert.equal(body.messages.at(-1)?.content, '你好')
  const contextMessage = body.messages.find(message => message.role === 'system' && message.content.includes('旧问'))
  assert.ok(contextMessage, '上下文必须独立于用户消息')
  assert.match(contextMessage!.content, /Conversation context/)
  assert.equal(body.messages.at(-1)!.content.includes('旧问'), false)
})

test('CLI 首轮请求载荷：各提供方用户原文纯净，系统/上下文走各自独立通道', async () => {
  const system = 'QUA_SYSTEM_MARK'
  const context = '{"history":[{"question":"旧问题标记","text":"旧回答"}]}'

  const codex = makeHost()
  await runAgentChat({ agent: 'codex', model: 'default', system, user: '你好', context }, codex.ops)
  const codexCall = codex.calls[0]!
  assert.equal(codexCall.opts.input, '你好')
  const devArg = codexCall.args.find(arg => arg.startsWith('developer_instructions='))
  assert.ok(devArg)
  const dev = JSON.parse(devArg!.slice('developer_instructions='.length)) as string
  assert.ok(dev.includes(system) && dev.includes('Conversation context') && dev.includes('旧问题标记'))
  assert.equal(codexCall.opts.input.includes('旧问题标记'), false)

  const claude = makeHost()
  await runAgentChat({ agent: 'claude', model: 'default', system, user: '你好', context }, claude.ops)
  const claudeCall = claude.calls[0]!
  assert.equal(claudeCall.opts.input, '你好')
  const claudeFileIdx = claudeCall.args.indexOf('--append-system-prompt-file')
  assert.ok(claudeFileIdx >= 0)
  const claudePrompt = written(claude, claudeCall.args[claudeFileIdx + 1]!)
  assert.ok(claudePrompt.includes(system) && claudePrompt.includes('旧问题标记'))

  const opencode = makeHost()
  await runAgentChat({ agent: 'opencode', model: 'default', system, user: '你好', context }, opencode.ops)
  const opencodeCall = opencode.calls.at(-1)!
  assert.equal(opencodeCall.args.at(-1), '你好')
  const config = JSON.parse(opencodeCall.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { instructions?: string[] }
  assert.ok(Array.isArray(config.instructions) && config.instructions.length > 0)
  const systemFile = config.instructions!.map(path => written(opencode, path)).join('\n')
  assert.ok(systemFile.includes(system))
  const fileFlagIdx = opencodeCall.args.indexOf('--file')
  assert.ok(fileFlagIdx >= 0)
  const contextFile = written(opencode, opencodeCall.args[fileFlagIdx + 1]!)
  assert.ok(contextFile.includes('Conversation context') && contextFile.includes('旧问题标记'))
  assert.equal(opencodeCall.args.join('\n').includes('旧问题标记'), false)

  const dsh = makeHost()
  await runAgentChat({ agent: 'deepseek-harness', model: 'default', system, user: '你好', context }, dsh.ops)
  const dshCall = dsh.calls[0]!
  assert.equal(dshCall.args.at(-1), '你好')
  const patchIdx = dshCall.args.indexOf('--patch')
  assert.ok(patchIdx >= 0)
  const patch = written(dsh, dshCall.args[patchIdx + 1]!)
  assert.match(patch, /- id: system-prompt/)
  assert.match(patch, /personaSuffix:/)
  assert.ok(patch.includes(system) && patch.includes('旧问题标记'))
  assert.equal(dshCall.args.at(-1)?.includes('旧问题标记'), false)

  for (const agent of ['pi', 'oh-my-pi'] as const) {
    const host = makeHost()
    await runAgentChat({ agent, model: 'default', system, user: '你好', context }, host.ops)
    const call = host.calls[0]!
    assert.equal(call.opts.input, '你好', `${agent} 用户输入纯净`)
    const flagIdx = call.args.indexOf('--append-system-prompt')
    assert.ok(flagIdx >= 0, `${agent} 系统提示走独立参数`)
    const value = call.args[flagIdx + 1]!
    const content = written(host, value) || value
    assert.ok(content.includes(system) && content.includes('旧问题标记'), `${agent} 系统/上下文不丢`)
  }
})

test('CLI 续聊请求载荷：原生恢复只用增量，历史不重复、用户原文纯净', async () => {
  const previousFor = (agent: 'codex' | 'claude' | 'opencode' | 'deepseek-harness' | 'pi' | 'oh-my-pi') => {
    const provider = agent === 'opencode' ? 'opencode-cli'
      : agent === 'deepseek-harness' ? 'deepseek-harness-cli'
        : agent === 'oh-my-pi' ? 'oh-my-pi-cli'
          : `${agent}-cli`
    const providerInstance = nativeSessionProviderInstance(agent, 'cfg-1')!
    return { provider, providerInstance, libraryId: 'lib-1', cwd: '/tmp/stable', nativeId: 'native-1', updatedAt: 1 }
  }
  const resumePrompt = { system: 'QUA_SYSTEM_MARK', user: '你好', context: '{"handoff":"DELTA_ONLY_MARK"}' }
  const staleContext = '{"history":["STALE_FULL_HISTORY"]}'

  const codex = makeHost({
    runs: (_f, args) => args.includes('resume')
      ? {
          ok: true, code: 0, stderr: '',
          stdout: [
            JSON.stringify({ type: 'thread.started', thread_id: 'native-1' }),
            JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
          ].join('\n'),
        }
      : { ok: true, code: 0, stdout: 'ok\n', stderr: '' },
  })
  await runAgentChat({
    agent: 'codex', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('codex'), resumePrompt },
  }, codex.ops)
  const codexCall = codex.calls[0]!
  assert.equal(codexCall.opts.input, '你好')
  assert.ok(codexCall.args.includes('resume') && codexCall.args.includes('native-1'))
  const codexDevArg = codexCall.args.find(arg => arg.startsWith('developer_instructions='))!
  const codexDev = JSON.parse(codexDevArg.slice('developer_instructions='.length)) as string
  assert.match(codexDev, /DELTA_ONLY_MARK/)
  assert.doesNotMatch(codexDev, /STALE_FULL_HISTORY/)

  const claude = makeHost({
    runs: () => ({
      ok: true, code: 0, stderr: '',
      stdout: [
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'native-1' }),
        JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' }),
      ].join('\n'),
    }),
  })
  await runAgentChat({
    agent: 'claude', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('claude'), resumePrompt },
  }, claude.ops)
  const claudeCall = claude.calls[0]!
  assert.equal(claudeCall.opts.input, '你好')
  assert.ok(claudeCall.args.includes('--resume') && claudeCall.args.includes('native-1'))
  const claudeFileIdx = claudeCall.args.indexOf('--append-system-prompt-file')
  const claudePrompt = written(claude, claudeCall.args[claudeFileIdx + 1]!)
  assert.match(claudePrompt, /DELTA_ONLY_MARK/)
  assert.doesNotMatch(claudePrompt, /STALE_FULL_HISTORY/)

  const opencode = makeHost({
    runs: (_f, args) => {
      if (args[0] === 'api') {
        return {
          ok: true, code: 0, stderr: '',
          stdout: JSON.stringify({
            id: 'native-1',
            location: { directory: '/tmp/stable' },
            permissions: [{ action: '*', resource: '*', effect: 'deny' }],
          }),
        }
      }
      return {
        ok: true, code: 0, stderr: '',
        stdout: JSON.stringify({ sessionID: 'native-1', type: 'text', text: 'ok' }) + '\n',
      }
    },
  })
  await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('opencode'), resumePrompt },
  }, opencode.ops)
  const opencodeRun = opencode.calls.find(call => call.args[0] === 'run')!
  assert.equal(opencodeRun.args.at(-1), '你好')
  assert.ok(opencodeRun.args.includes('--session') && opencodeRun.args.includes('native-1'))
  const opencodeConfig = JSON.parse(opencodeRun.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { instructions?: string[] }
  const opencodeSystem = opencodeConfig.instructions!.map(path => written(opencode, path)).join('\n')
  assert.match(opencodeSystem, /QUA_SYSTEM_MARK/)
  assert.doesNotMatch(opencodeSystem, /STALE_FULL_HISTORY/)
  const opencodeFileFlag = opencodeRun.args.indexOf('--file')
  const opencodeContextFile = written(opencode, opencodeRun.args[opencodeFileFlag + 1]!)
  assert.match(opencodeContextFile, /DELTA_ONLY_MARK/)
  assert.doesNotMatch(opencodeContextFile, /STALE_FULL_HISTORY/)

  const dsh = makeHost()
  await runAgentChat({
    agent: 'deepseek-harness', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('deepseek-harness'), resumePrompt },
  }, dsh.ops)
  const dshCall = dsh.calls[0]!
  assert.equal(dshCall.args.at(-1), '你好')
  assert.ok(dshCall.args.includes('--session-id') && dshCall.args.includes('native-1'))
  const dshPatchIdx = dshCall.args.indexOf('--patch')
  const dshPatch = written(dsh, dshCall.args[dshPatchIdx + 1]!)
  assert.match(dshPatch, /DELTA_ONLY_MARK/)
  assert.doesNotMatch(dshPatch, /STALE_FULL_HISTORY/)

  for (const agent of ['pi', 'oh-my-pi'] as const) {
    const host = makeHost()
    await runAgentChat({
      agent, configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext,
      nativeSession: { libraryId: 'lib-1', previous: previousFor(agent), resumePrompt },
    }, host.ops)
    const call = host.calls[0]!
    assert.equal(call.opts.input, '你好')
    assert.ok(call.args.includes(agent === 'pi' ? '--session' : '--resume') && call.args.includes('native-1'))
    const flagIdx = call.args.indexOf('--append-system-prompt')
    const value = call.args[flagIdx + 1]!
    const content = written(host, value) || value
    assert.match(content, /DELTA_ONLY_MARK/)
    assert.doesNotMatch(content, /STALE_FULL_HISTORY/)
  }
})

test('OpenCode ACP 首轮与续聊：用户文本块只有原文，系统/上下文走 embeddedContext 资源块', async () => {
  let sessionPromptIndex = 0
  const acp = acpScript(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            sessionCapabilities: { resume: {}, load: true },
            promptCapabilities: { embeddedContext: true },
          },
        },
      })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'ses-new', configOptions: [] } })
      return
    }
    if (msg.method === 'session/resume' || msg.method === 'session/load') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'ses-1', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      sessionPromptIndex += 1
      const sid = sessionPromptIndex === 1 ? 'ses-new' : 'ses-1'
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const host = makeHost({ runAcp: acp.runAcp })
  const previous = {
    provider: 'opencode-acp',
    providerInstance: nativeSessionProviderInstance('opencode', 'cfg-1')!,
    libraryId: 'lib-1',
    cwd: '/tmp/stable',
    nativeId: 'ses-1',
    updatedAt: 1,
  }
  const first = await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default',
    system: 'QUA_SYSTEM_MARK', context: '{"history":[{"question":"旧问","text":"旧答"}]}', user: '你好',
  }, host.ops)
  assert.equal(first.ok, true)

  const second = await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default',
    system: 'QUA_SYSTEM_MARK', context: '{"history":["STALE_FULL_HISTORY"]}', user: 'STALE_SHOULD_NOT_SEND',
    nativeSession: {
      libraryId: 'lib-1',
      previous,
      resumePrompt: { system: 'QUA_SYSTEM_MARK', user: '继续', context: '{"handoff":"DELTA_ONLY_MARK"}' },
    },
  }, host.ops)
  assert.equal(second.ok, true)

  const prompts = acp.requests.filter(msg => msg.method === 'session/prompt')
    .map(msg => (msg.params as { prompt: { type: string; text?: string; resource?: { text?: string } }[] }).prompt)
  assert.equal(prompts.length, 2)
  for (const blocks of prompts) {
    assert.equal(blocks[0]!.type, 'text')
    assert.ok(blocks[0]!.text === '你好' || blocks[0]!.text === '继续')
  }
  assert.equal(prompts[0]![0]!.text, '你好')
  assert.equal(prompts[1]![0]!.text, '继续')
  const firstResources = prompts[0]!.filter(block => block.type === 'resource').map(block => block.resource?.text ?? '').join('\n')
  assert.match(firstResources, /QUA_SYSTEM_MARK/)
  assert.match(firstResources, /旧问/)
  const secondResources = prompts[1]!.filter(block => block.type === 'resource').map(block => block.resource?.text ?? '').join('\n')
  assert.match(secondResources, /QUA_SYSTEM_MARK/)
  assert.match(secondResources, /DELTA_ONLY_MARK/)
  assert.doesNotMatch(secondResources, /STALE_FULL_HISTORY/)
  assert.equal(JSON.stringify(prompts).includes('STALE_SHOULD_NOT_SEND'), false)
})

test('ACP 声明 sessionCapabilities.systemPrompt 时，系统指令走生命周期字段且用户文本保持纯净', async () => {
  const acp = acpScript(({ msg, send }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
        },
      })
      return
    }
    if (msg.method === 'session/new') {
      send({ jsonrpc: '2.0', id, result: { sessionId: 'sess-sys', configOptions: [] } })
      return
    }
    if (msg.method === 'session/prompt') {
      send({
        jsonrpc: '2.0', method: 'session/update',
        params: { sessionId: 'sess-sys', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好' } } },
      })
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    }
  })
  const instance: AcpRegistryInstance = {
    id: 'acp-sys', name: 'SystemCap', command: '/opt/sys-agent', args: ['acp'], enabled: true,
  }
  const host = makeHost({ runAcpIsolated: acp.runAcp })
  const result = await runAcpAgentChat({
    instance,
    model: 'default',
    system: 'QUA_SYSTEM_MARK',
    context: '{"history":[{"question":"旧问","text":"旧答"}]}',
    user: '你好',
  }, host.ops)
  assert.equal(result.ok, true)
  const newRequest = acp.requests.find(msg => msg.method === 'session/new')!
  const newParams = newRequest.params as {
    systemPrompt?: { mode: string; content: { type: string; text: string }[] }
  }
  assert.equal(newParams.systemPrompt?.mode, 'append')
  const systemText = newParams.systemPrompt?.content.map(block => block.text).join('\n') ?? ''
  assert.match(systemText, /QUA_SYSTEM_MARK/)
  assert.match(systemText, /旧问/)
  const promptRequest = acp.requests.find(msg => msg.method === 'session/prompt')!
  const prompt = (promptRequest.params as { prompt: { type: string; text?: string }[] }).prompt
  assert.deepEqual(prompt, [{ type: 'text', text: '你好' }])
})
