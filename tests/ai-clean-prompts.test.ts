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
import { processMcpPayload, type McpDeps } from '../electron/mcp.ts'
import { TURN_CONTEXT_TOOL } from '../src/core/ai/prompt-context.ts'

const MCP = { url: 'http://127.0.0.1:31415/mcp', token: 'tok-run-context' }

function makeHost(opts: {
  env?: Record<string, string | undefined>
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
    env: opts.env ?? {},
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
    writeWorkFile: () => true,
    removeWorkFile: () => {},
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
  runAcpIsolated: (file: string, args: readonly string[], options: AgentRunOptions) => AgentAcpHandle
  requests: Record<string, unknown>[]
  spawns: { file: string; args: readonly string[]; opts: AgentRunOptions }[]
} {
  const requests: Record<string, unknown>[] = []
  const spawns: { file: string; args: readonly string[]; opts: AgentRunOptions }[] = []
  const runAcp = (file: string, args: readonly string[], options: AgentRunOptions): AgentAcpHandle => {
    spawns.push({ file, args, opts: options })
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
        if (settled) return
        try {
          script({ msg, send, finish: resolveResult })
        } catch (error) {
          resolveResult({ ok: false, code: null, stdout: '', stderr: `ACP prompt test script failed: ${String(error)}` })
          throw error
        }
          })
        }
      },
      close: (): void => {
        resolveResult({ ok: true, code: 0, stdout: '', stderr: '' })
      },
      result: finished,
    }
  }
  return { runAcp, runAcpIsolated: runAcp, requests, spawns }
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

test('HTTP 请求体：系统只含受信指令，上下文进入独立低权限 user 消息', () => {
  const body = buildChatBody({
    baseUrl: 'https://api.example.test', model: 'm', system: 'SYS', user: '你好',
    context: '{"history":[{"question":"旧问","text":"旧答"}]}',
  }) as { messages: { role: string; content: string }[] }
  assert.equal(body.messages[0]!.role, 'system')
  assert.equal(body.messages[0]!.content, 'SYS')
  assert.equal(body.messages.some(message => message.role === 'system' && message.content.includes('旧问')), false, '上下文不升为 system')
  assert.equal(body.messages.at(-1)?.role, 'user')
  assert.equal(body.messages.at(-1)?.content, '你好')
  const contextMessage = body.messages.find(message => message.role === 'user' && message.content.includes('旧问'))
  assert.ok(contextMessage, '上下文必须作为独立低权限消息')
  assert.match(contextMessage!.content, /Conversation context/)
  assert.equal(body.messages.filter(message => message.role === 'user').length, 2)
})

test('CLI 首轮请求载荷：系统通道只有受信指令，材料经只读 MCP 工具、用户原文纯净', async () => {
  const system = 'QUA_SYSTEM_MARK'
  const context = '{"history":[{"question":"旧问题材料","text":"旧回答"}]}'

  const codex = makeHost()
  await runAgentChat({ agent: 'codex', model: 'default', system, user: '你好', context, mcp: MCP }, codex.ops)
  const codexCall = codex.calls[0]!
  assert.equal(codexCall.opts.input, '你好')
  const devArg = codexCall.args.find(arg => arg.startsWith('developer_instructions='))
  assert.ok(devArg)
  const dev = JSON.parse(devArg!.slice('developer_instructions='.length)) as string
  assert.ok(dev.includes(system) && dev.includes(TURN_CONTEXT_TOOL))
  assert.equal(dev.includes('旧问题材料'), false, '上下文不进入 developer_instructions')
  assert.equal(JSON.stringify(codexCall.args).includes('旧问题材料'), false)

  const claude = makeHost()
  await runAgentChat({ agent: 'claude', model: 'default', system, user: '你好', context, mcp: MCP }, claude.ops)
  const claudeCall = claude.calls[0]!
  assert.equal(claudeCall.opts.input, '你好')
  const claudeFileIdx = claudeCall.args.indexOf('--append-system-prompt-file')
  assert.ok(claudeFileIdx >= 0)
  const claudePrompt = written(claude, claudeCall.args[claudeFileIdx + 1]!)
  assert.ok(claudePrompt.includes(system) && claudePrompt.includes(TURN_CONTEXT_TOOL))
  assert.equal(claudePrompt.includes('旧问题材料'), false, '上下文不进入 append-system-prompt')
  assert.equal(claude.writes.some(entry => entry.content.includes('旧问题材料')), false)

  const opencode = makeHost()
  await runAgentChat({ agent: 'opencode', model: 'default', system, user: '你好', context, mcp: MCP }, opencode.ops)
  const opencodeCall = opencode.calls.at(-1)!
  assert.equal(opencodeCall.args.at(-1), '你好')
  assert.equal(opencodeCall.args.includes('--file'), false, '不得用 --file 把材料拼入用户消息')
  const config = JSON.parse(opencodeCall.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { instructions?: string[] }
  assert.ok(Array.isArray(config.instructions) && config.instructions.length > 0)
  const opencodeSystem = config.instructions!.map(path => written(opencode, path)).join('\n')
  assert.ok(opencodeSystem.includes(system) && opencodeSystem.includes(TURN_CONTEXT_TOOL))
  assert.equal(opencodeSystem.includes('旧问题材料'), false, '上下文不进入 OpenCode instructions')
  assert.equal(opencode.writes.some(entry => entry.content.includes('旧问题材料')), false)
  assert.equal(JSON.stringify(opencodeCall.args).includes('旧问题材料'), false)

  const dsh = makeHost()
  await runAgentChat({ agent: 'deepseek-harness', model: 'default', system, user: '你好', context, mcp: MCP }, dsh.ops)
  const dshCall = dsh.calls[0]!
  assert.equal(dshCall.args.at(-1), '你好')
  const patchIdx = dshCall.args.indexOf('--patch')
  assert.ok(patchIdx >= 0)
  const patch = written(dsh, dshCall.args[patchIdx + 1]!)
  assert.match(patch, /- id: system-prompt/)
  assert.match(patch, /personaSuffix:/)
  assert.ok(patch.includes(system) && patch.includes(TURN_CONTEXT_TOOL))
  assert.equal(patch.includes('旧问题材料'), false, '上下文不进入 personaSuffix')
  assert.equal(dsh.writes.some(entry => entry.content.includes('旧问题材料')), false)

  for (const agent of ['pi', 'oh-my-pi'] as const) {
    const host = makeHost()
    await runAgentChat({ agent, model: 'default', system, user: '你好', context, mcp: MCP }, host.ops)
    const call = host.calls[0]!
    assert.equal(call.opts.input, '你好', `${agent} 用户输入纯净`)
    const flagIdx = call.args.indexOf('--append-system-prompt')
    assert.ok(flagIdx >= 0, `${agent} 系统提示走独立参数`)
    const value = call.args[flagIdx + 1]!
    const content = written(host, value) || value
    assert.ok(content.includes(system) && content.includes(TURN_CONTEXT_TOOL), `${agent} 受信系统指令完整`)
    assert.equal(content.includes('旧问题材料'), false, `${agent} 上下文不进入系统参数`)
    assert.equal(host.writes.some(entry => entry.content.includes('旧问题材料')), false)
  }
})

test('CLI 续聊请求载荷：原生恢复只用增量，受信系统与数据分离、用户原文纯净', async () => {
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
    agent: 'codex', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext, mcp: MCP,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('codex'), resumePrompt },
  }, codex.ops)
  const codexCall = codex.calls[0]!
  assert.equal(codexCall.opts.input, '你好')
  assert.ok(codexCall.args.includes('resume') && codexCall.args.includes('native-1'))
  const codexDevArg = codexCall.args.find(arg => arg.startsWith('developer_instructions='))!
  const codexDev = JSON.parse(codexDevArg.slice('developer_instructions='.length)) as string
  assert.ok(codexDev.includes('QUA_SYSTEM_MARK') && codexDev.includes(TURN_CONTEXT_TOOL))
  assert.doesNotMatch(codexDev, /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
  assert.doesNotMatch(JSON.stringify(codexCall.args), /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)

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
    agent: 'claude', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext, mcp: MCP,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('claude'), resumePrompt },
  }, claude.ops)
  const claudeCall = claude.calls[0]!
  assert.equal(claudeCall.opts.input, '你好')
  assert.ok(claudeCall.args.includes('--resume') && claudeCall.args.includes('native-1'))
  const claudeFileIdx = claudeCall.args.indexOf('--append-system-prompt-file')
  const claudePrompt = written(claude, claudeCall.args[claudeFileIdx + 1]!)
  assert.ok(claudePrompt.includes('QUA_SYSTEM_MARK') && claudePrompt.includes(TURN_CONTEXT_TOOL))
  assert.doesNotMatch(claudePrompt, /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
  assert.equal(claude.writes.some(entry => /DELTA_ONLY_MARK|STALE_FULL_HISTORY/.test(entry.content)), false)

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
    agent: 'opencode', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext, mcp: MCP,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('opencode'), resumePrompt },
  }, opencode.ops)
  const opencodeRun = opencode.calls.find(call => call.args[0] === 'run')!
  assert.equal(opencodeRun.args.at(-1), '你好')
  assert.ok(opencodeRun.args.includes('--session') && opencodeRun.args.includes('native-1'))
  assert.equal(opencodeRun.args.includes('--file'), false)
  const opencodeConfig = JSON.parse(opencodeRun.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { instructions?: string[] }
  const opencodeSystem = opencodeConfig.instructions!.map(path => written(opencode, path)).join('\n')
  assert.ok(opencodeSystem.includes('QUA_SYSTEM_MARK') && opencodeSystem.includes(TURN_CONTEXT_TOOL))
  assert.doesNotMatch(opencodeSystem, /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
  assert.equal(opencode.writes.some(entry => /DELTA_ONLY_MARK|STALE_FULL_HISTORY/.test(entry.content)), false)
  assert.doesNotMatch(JSON.stringify(opencodeRun.args), /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)

  const dsh = makeHost()
  await runAgentChat({
    agent: 'deepseek-harness', configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext, mcp: MCP,
    nativeSession: { libraryId: 'lib-1', previous: previousFor('deepseek-harness'), resumePrompt },
  }, dsh.ops)
  const dshCall = dsh.calls[0]!
  assert.equal(dshCall.args.at(-1), '你好')
  assert.ok(dshCall.args.includes('--session-id') && dshCall.args.includes('native-1'))
  const dshPatchIdx = dshCall.args.indexOf('--patch')
  const dshPatch = written(dsh, dshCall.args[dshPatchIdx + 1]!)
  assert.ok(dshPatch.includes('QUA_SYSTEM_MARK') && dshPatch.includes(TURN_CONTEXT_TOOL))
  assert.doesNotMatch(dshPatch, /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
  assert.equal(dsh.writes.some(entry => /DELTA_ONLY_MARK|STALE_FULL_HISTORY/.test(entry.content)), false)

  for (const agent of ['pi', 'oh-my-pi'] as const) {
    const host = makeHost()
    await runAgentChat({
      agent, configId: 'cfg-1', model: 'default', user: 'STALE_SHOULD_NOT_SEND', context: staleContext, mcp: MCP,
      nativeSession: { libraryId: 'lib-1', previous: previousFor(agent), resumePrompt },
    }, host.ops)
    const call = host.calls[0]!
    assert.equal(call.opts.input, '你好')
    assert.ok(call.args.includes(agent === 'pi' ? '--session' : '--resume') && call.args.includes('native-1'))
    const flagIdx = call.args.indexOf('--append-system-prompt')
    const value = call.args[flagIdx + 1]!
    const content = written(host, value) || value
    assert.ok(content.includes('QUA_SYSTEM_MARK') && content.includes(TURN_CONTEXT_TOOL))
    assert.doesNotMatch(content, /DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
    assert.equal(host.writes.some(entry => /DELTA_ONLY_MARK|STALE_FULL_HISTORY/.test(entry.content)), false)
  }
})

test('CLI 无 MCP 数据通道时显式降级进用户消息，且不把材料升为系统指令', async () => {
  const host = makeHost()
  await runAgentChat({
    agent: 'claude', model: 'default', system: 'QUA_SYSTEM_MARK', user: '你好',
    context: '{"history":[{"question":"降级材料","text":"旧答"}]}',
  }, host.ops)
  const call = host.calls[0]!
  assert.match(call.opts.input ?? '', /^你好\n\nContext delivery degraded:/)
  assert.match(call.opts.input ?? '', /降级材料/)
  const fileIdx = call.args.indexOf('--append-system-prompt-file')
  assert.ok(fileIdx >= 0)
  const prompt = written(host, call.args[fileIdx + 1]!)
  assert.match(prompt, /QUA_SYSTEM_MARK/)
  assert.equal(prompt.includes(TURN_CONTEXT_TOOL), false, '无 MCP 时不声称有上下文工具')
  assert.equal(prompt.includes('降级材料'), false)
})

test('OpenCode ACP 首轮与续聊：系统指令经保留原配置的 instructions 文件，上下文不经 resource/用户消息', async () => {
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
  const host = makeHost({
    env: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ theme: 'dark', instructions: ['existing.md'] }),
    },
    runAcp: acp.runAcp,
  })
  const previous = {
    provider: 'opencode-acp',
    providerInstance: nativeSessionProviderInstance('opencode', 'cfg-1')!,
    libraryId: 'lib-1',
    cwd: '/tmp/stable',
    nativeId: 'ses-1',
    updatedAt: 1,
  }
  const first = await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default', mcp: MCP,
    system: 'QUA_SYSTEM_MARK', context: '{"history":[{"question":"旧问","text":"旧答"}]}', user: '你好',
    nativeSession: { libraryId: 'lib-1' },
  }, host.ops)
  assert.equal(first.ok, true)

  const second = await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default', mcp: MCP,
    system: 'QUA_SYSTEM_MARK', context: '{"history":["STALE_FULL_HISTORY"]}', user: 'STALE_SHOULD_NOT_SEND',
    nativeSession: {
      libraryId: 'lib-1',
      previous,
      resumePrompt: { system: 'QUA_SYSTEM_MARK', user: '继续', context: '{"handoff":"DELTA_ONLY_MARK"}' },
    },
  }, host.ops)
  assert.equal(second.ok, true)

  // 第三轮无材料且换 token：相同受信配置仍复用同一 instructions 文件路径，不触发生成系统更新
  const third = await runAgentChat({
    agent: 'opencode', configId: 'cfg-1', model: 'default',
    mcp: { url: MCP.url, token: 'tok-another-turn' },
    system: 'QUA_SYSTEM_MARK', user: '再来',
    nativeSession: {
      libraryId: 'lib-1',
      previous,
      resumePrompt: { system: 'QUA_SYSTEM_MARK', user: '再来' },
    },
  }, host.ops)
  assert.equal(third.ok, true)

  const configs = acp.spawns.map(spawn => JSON.parse(spawn.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as {
    theme?: string
    instructions?: string[]
  })
  assert.equal(configs.length, 3)
  for (const config of configs) {
    assert.equal(config.theme, 'dark')
    assert.ok(config.instructions?.includes('existing.md'))
    const injected = config.instructions?.filter(path => path !== 'existing.md') ?? []
    assert.equal(injected.length, 1)
    const content = written(host, injected[0]!)
    assert.ok(content.includes('QUA_SYSTEM_MARK') && content.includes(TURN_CONTEXT_TOOL))
    assert.doesNotMatch(content, /旧问|旧答|DELTA_ONLY_MARK|STALE_FULL_HISTORY/)
  }
  const injectedPaths = configs.map(config => config.instructions!.find(path => path !== 'existing.md'))
  assert.equal(injectedPaths[0], injectedPaths[1], '相同受信配置复用稳定文件路径，避免 system-update 重注入')
  assert.equal(injectedPaths[1], injectedPaths[2], '材料有无与 token 轮换不改变受信配置路径')
  assert.equal(configs.some(config => JSON.stringify(config).includes('tok-')), false, 'token 不进入 OpenCode 进程配置')
  const prompts = acp.requests.filter(msg => msg.method === 'session/prompt')
    .map(msg => (msg.params as { prompt: { type: string; text?: string }[] }).prompt)
  assert.deepEqual(prompts, [
    [{ type: 'text', text: '你好' }],
    [{ type: 'text', text: '继续' }],
    [{ type: 'text', text: '再来' }],
  ])
  assert.equal(JSON.stringify(acp.requests).includes('STALE_SHOULD_NOT_SEND'), false)
  assert.equal(JSON.stringify(acp.requests).includes('旧问'), false)
  assert.equal(JSON.stringify(acp.requests).includes('DELTA_ONLY_MARK'), false)
})

test('ACP systemPrompt 能力：系统指令只进生命周期字段，无 MCP 时上下文显式降级、绝不进系统字段', async () => {
  const baseScript = ({ msg, send }: {
    msg: Record<string, unknown>
    send: (msg: unknown) => void
    finish: (result: AgentRunResult) => void
  }) => {
    const id = msg.id
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: { protocolVersion: 1, agentCapabilities: {
          sessionCapabilities: { systemPrompt: {} },
          mcpCapabilities: { http: true },
        } },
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
  }
  const instance: AcpRegistryInstance = {
    id: 'acp-sys', name: 'SystemCap', command: '/opt/sys-agent', args: ['acp'], enabled: true,
  }
  const withMcp = acpScript(baseScript)
  const hostA = makeHost({ runAcpIsolated: withMcp.runAcpIsolated })
  const result = await runAcpAgentChat({
    instance,
    model: 'default',
    system: 'QUA_SYSTEM_MARK',
    context: '{"history":[{"question":"旧问","text":"旧答"}]}',
    user: '你好',
    mcp: MCP,
  }, hostA.ops)
  assert.equal(result.ok, true)
  const newA = withMcp.requests.find(msg => msg.method === 'session/new')!
  const paramsA = newA.params as { systemPrompt?: { mode: string; content: { type: string; text: string }[] } }
  assert.equal(paramsA.systemPrompt?.mode, 'append')
  const systemA = paramsA.systemPrompt?.content.map(block => block.text).join('\n') ?? ''
  assert.ok(systemA.includes('QUA_SYSTEM_MARK') && systemA.includes(TURN_CONTEXT_TOOL))
  assert.equal(systemA.includes('旧问'), false, '上下文不进入系统字段')
  const promptA = withMcp.requests.find(msg => msg.method === 'session/prompt')!
  assert.deepEqual((promptA.params as { prompt: unknown }).prompt, [{ type: 'text', text: '你好' }])

  const noMcp = acpScript(baseScript)
  const hostB = makeHost({ runAcpIsolated: noMcp.runAcpIsolated })
  const degraded = await runAcpAgentChat({
    instance,
    model: 'default',
    system: 'QUA_SYSTEM_MARK',
    context: '{"history":[{"question":"降级材料","text":"旧答"}]}',
    user: '你好',
  }, hostB.ops)
  assert.equal(degraded.ok, true)
  const newB = noMcp.requests.find(msg => msg.method === 'session/new')!
  const paramsB = newB.params as { systemPrompt?: { content: { text: string }[] } }
  const systemB = paramsB.systemPrompt?.content.map(block => block.text).join('\n') ?? ''
  assert.ok(systemB.includes('QUA_SYSTEM_MARK'))
  assert.equal(systemB.includes('降级材料'), false)
  assert.equal(systemB.includes(TURN_CONTEXT_TOOL), false)
  const promptB = noMcp.requests.find(msg => msg.method === 'session/prompt')!
  const textB = (promptB.params as { prompt: { text: string }[] }).prompt[0]!.text
  assert.match(textB, /^你好\n\nContext delivery degraded:/)
  assert.match(textB, /降级材料/)
})

test('MCP 当轮只读上下文工具：仅带上下文的 per-run token 暴露并可读，全局/无上下文不暴露', async () => {
  const baseDeps: McpDeps = { forward: async () => ({ ok: true, result: {} }), scope: 'read', allowWeb: false }
  const rpc = (id: number, method: string, params?: unknown) => ({
    jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}),
  })
  const listWith = await processMcpPayload(rpc(1, 'tools/list'), { ...baseDeps, turnContext: '{"history":["材料"]}' })
  const toolsWith = (listWith.body as { result: { tools: { name: string }[] } }).result.tools
  assert.ok(toolsWith.some(tool => tool.name === TURN_CONTEXT_TOOL))
  const call = await processMcpPayload(
    rpc(2, 'tools/call', { name: TURN_CONTEXT_TOOL, arguments: {} }),
    { ...baseDeps, turnContext: '{"history":["材料"]}' },
  )
  const body = call.body as { result: { content: { text: string }[]; structuredContent: Record<string, unknown>; isError: boolean } }
  assert.equal(body.result.isError, false)
  assert.deepEqual(body.result.structuredContent, { ok: true, context: '{"history":["材料"]}', untrusted: true })

  const listWithout = await processMcpPayload(rpc(3, 'tools/list'), baseDeps)
  const toolsWithout = (listWithout.body as { result: { tools: { name: string }[] } }).result.tools
  assert.equal(toolsWithout.some(tool => tool.name === TURN_CONTEXT_TOOL), false)
  const missing = await processMcpPayload(rpc(4, 'tools/call', { name: TURN_CONTEXT_TOOL, arguments: {} }), baseDeps)
  const missingBody = missing.body as { result: { isError: boolean } }
  assert.equal(missingBody.result.isError, true)
})
