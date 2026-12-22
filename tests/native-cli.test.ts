import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentHostOps } from '../electron/ai/agents.ts'
import {
  createNativeCliSessionScanner,
  scanNativeCliSessionId,
} from '../src/core/ai/native-cli.ts'
import {
  agentChatArgs,
  runAgentChat,
  type AgentChatRequest,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import type { AssistantNativeSessionBinding } from '../src/core/ai/native-sessions.ts'

const nativeCwd = '/tmp/qua-native-session'

interface RunCall {
  file: string
  args: readonly string[]
  opts: AgentRunOptions
}

function makeOps(
  handler: (call: { file: string; args: readonly string[]; opts: AgentRunOptions; index: number }) => Promise<AgentRunResult> | AgentRunResult,
): {
  ops: AgentHostOps
  calls: RunCall[]
  scopes: string[]
  tempFiles: { path: string; content: string }[]
  workFiles: Map<string, string>
  workLog: { op: 'write' | 'remove'; dir: string; path: string; content?: string }[]
} {
  const calls: RunCall[] = []
  const scopes: string[] = []
  const tempFiles: { path: string; content: string }[] = []
  const workFiles = new Map<string, string>()
  const workLog: { op: 'write' | 'remove'; dir: string; path: string; content?: string }[] = []
  let seq = 0
  const ops: AgentHostOps = {
    platform: 'win32',
    home: '/home/u',
    env: {},
    join: (...parts) => parts.join('/'),
    exists: () => false,
    readText: () => undefined,
    resolveExecutable: () => '/opt/agent.exe',
    ensureSessionDir: (scope) => {
      scopes.push(scope)
      return nativeCwd
    },
    createTempDir: () => '/tmp/qua-temp-work',
    removeTempDir: () => {},
    writeTempFile: (content) => {
      seq += 1
      const path = `/tmp/qua-temp-${seq}`
      tempFiles.push({ path, content })
      return path
    },
    removeTempFile: () => {},
    writeWorkFile: (dir, relativePath, content) => {
      workFiles.set(`${dir}/${relativePath}`, content)
      workLog.push({ op: 'write', dir, path: relativePath, content })
      return true
    },
    removeWorkFile: (dir, relativePath) => {
      workFiles.delete(`${dir}/${relativePath}`)
      workLog.push({ op: 'remove', dir, path: relativePath })
    },
    run: async (file, args, opts) => {
      const call = { file, args: [...args], opts, index: calls.length }
      calls.push(call)
      return await handler(call)
    },
    openTerminal: async () => ({ ok: true }),
  }
  return { ops, calls, scopes, tempFiles, workFiles, workLog }
}

const binding = (
  agent: string,
  provider: string,
  overrides: Record<string, unknown> = {},
): AssistantNativeSessionBinding => ({
  provider,
  providerInstance: `${agent}:cfg-a`,
  libraryId: 'lib-a',
  cwd: nativeCwd,
  nativeId: 'native-old',
  updatedAt: 10,
  ...overrides,
})

function request(
  agent: AgentChatRequest['agent'],
  nativeSession: AgentChatRequest['nativeSession'],
  extra: Partial<AgentChatRequest> = {},
): AgentChatRequest {
  return {
    agent,
    configId: 'cfg-a',
    model: 'default',
    system: 'SYS',
    user: 'FULL-HISTORY',
    reasoning: 'high',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 'tok-current' },
    nativeSession,
    ...extra,
  }
}


test('CLI 原生输出扫描：各提供方已核实字段；不同 id 记冲突；OMP/Pi 共用 session header', () => {
  assert.deepEqual(scanNativeCliSessionId('codex', '{"type":"thread.started","thread_id":"uuid-1"}\n'), {
    nativeId: 'uuid-1', conflict: false,
  })
  assert.deepEqual(scanNativeCliSessionId('claude', [
    '{"type":"system","subtype":"init","session_id":"uuid-claude"}',
    '{"type":"result","subtype":"success","session_id":"uuid-claude","result":"ok"}',
  ].join('\n')), { nativeId: 'uuid-claude', conflict: false })
  assert.deepEqual(scanNativeCliSessionId('claude', [
    '{"type":"system","subtype":"init","session_id":"a"}',
    '{"type":"assistant","session_id":"child-session"}',
    '{"type":"user","session_id":"tool-session"}',
    '{"type":"result","session_id":"result-session"}',
  ].join('\n')), { nativeId: 'a', conflict: false }, '非 init 子消息/工具/结果 ID 不参与识别')
  assert.deepEqual(scanNativeCliSessionId('claude', [
    '{"type":"system","subtype":"init","session_id":"a"}',
    '{"type":"system","subtype":"init","session_id":"b"}',
  ].join('\n')), { nativeId: 'a', conflict: true }, '真实 init 变化记冲突')
  assert.deepEqual(scanNativeCliSessionId('opencode', '{"type":"step_start","sessionID":"ses_1"}\n{"type":"text","sessionID":"ses_1"}\n'), {
    nativeId: 'ses_1', conflict: false,
  })
  assert.deepEqual(scanNativeCliSessionId('pi', '{"type":"session","id":"pi-1"}\n{"type":"message_end"}\n'), {
    nativeId: 'pi-1', conflict: false,
  })
  assert.deepEqual(scanNativeCliSessionId('deepseek-harness', '{"type":"session","sessionId":"session-1"}\n'), {
    nativeId: 'session-1', conflict: false,
  })
  assert.deepEqual(scanNativeCliSessionId('oh-my-pi', '{"type":"session","id":"omp-1"}\n'), {
    nativeId: 'omp-1', conflict: false,
  })
  const scanner = createNativeCliSessionScanner('codex')
  scanner.push('{"type":"thread.started",')
  scanner.push('"thread_id":"split-1"}\n')
  assert.deepEqual(scanner.end(), { nativeId: 'split-1', conflict: false })
  assert.equal(scanNativeCliSessionId('claude', '{"type":"system","session_id":"--bad"}\n').nativeId, null)
})

test('Codex CLI 原生：新建捕获 thread_id、续接 exec resume 不传 resume 不支持的 --sandbox、增量 prompt', async () => {
  let calls = 0
  const create = makeOps(({ args }) => {
    calls += 1
    assert.equal(args[0], 'exec')
    assert.equal(args.includes('resume'), false)
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"thread.started","thread_id":"codex_new"}',
        '{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"新答"}}',
        '{"type":"turn.completed"}',
      ].join('\n'),
    }
  })
  const created = await runAgentChat(request('codex', { libraryId: 'lib-a' }), create.ops)
  assert.deepEqual(created, {
    ok: true,
    text: '新答',
    session: {
      status: 'created', provider: 'codex-cli', providerInstance: 'codex:cfg-a',
      libraryId: 'lib-a', cwd: nativeCwd, nativeId: 'codex_new',
    },
  })
  assert.equal(calls, 1)
  assert.deepEqual(create.scopes, ['codex-cli\ncodex:cfg-a\nlib-a'])
  assert.equal(create.calls[0]!.opts.cwd, nativeCwd)
  assert.equal(create.calls[0]!.opts.input, 'FULL-HISTORY')
  assert.ok(create.calls[0]!.args.some(arg => arg.startsWith('developer_instructions=') && arg.includes('SYS')))
  assert.ok(create.calls[0]!.args.includes('--sandbox'))
  assert.ok(create.calls[0]!.args.includes('read-only'))

  const resume = makeOps(({ args, opts }) => {
    assert.deepEqual(args.slice(0, 2), ['exec', 'resume'])
    assert.equal(args.includes('native-old'), true)
    assert.ok(args.indexOf('native-old') < args.indexOf('-'))
    assert.equal(args.includes('--sandbox'), false, 'exec resume --help 不接受 --sandbox')
    assert.ok(args.includes('sandbox_mode=read-only'), 'resume 用官方 config 显式钉住只读沙箱')
    assert.ok(args.includes('--json'))
    assert.ok(args.includes('mcp_servers.qua.url=http://127.0.0.1:9/mcp'))
    assert.equal(opts.env?.QUA_API_TOKEN, 'tok-current')
    assert.equal(args.some(a => a.includes('tok-current')), false)
    assert.equal(opts.input, 'INCREMENT-ONLY')
    assert.ok(args.some(arg => arg.startsWith('developer_instructions=') && arg.includes('SYS')))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"thread.started","thread_id":"native-old"}',
        '{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"续答"}}',
        '{"type":"turn.completed"}',
      ].join('\n'),
    }
  })
  const resumed = await runAgentChat(request('codex', {
    libraryId: 'lib-a',
    previous: binding('codex', 'codex-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.ok && resumed.text, '续答')
  assert.equal(resumed.session?.status, 'resumed')
  assert.equal(resumed.session?.nativeId, 'native-old')

  const failed = makeOps(() => ({ ok: false, code: 1, stdout: '', stderr: 'session not found' }))
  const failedRes = await runAgentChat(request('codex', {
    libraryId: 'lib-a',
    previous: binding('codex', 'codex-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), failed.ops)
  assert.equal(failedRes.ok, false)
  assert.equal(failedRes.session?.status, 'resume-failed')
  assert.equal(failedRes.session?.detail, 'resume-command-failed')
  assert.equal(failed.calls.length, 1, '续接失败不重试也不新建')
})

test('Claude CLI 原生：--session-id 捕获 init session_id、--resume + snapshot off、失败不换会话', async () => {
  const create = makeOps(({ args, opts, index }) => {
    assert.equal(index, 0)
    assert.equal(args.includes('--resume'), false)
    assert.ok(args.includes('--system-prompt-snapshot'))
    assert.equal(args[args.indexOf('--system-prompt-snapshot') + 1], 'off')
    assert.ok(args.includes('--strict-mcp-config'))
    assert.ok(args.includes('--mcp-config'))
    assert.equal(opts.input, 'FULL-HISTORY')
    assert.ok(args.includes('--append-system-prompt-file'))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"system","subtype":"init","session_id":"claude_new","cwd":"/tmp/qua-native-session"}',
        '{"type":"result","subtype":"success","session_id":"claude_new","result":"claude 新答","usage":{"input_tokens":1,"output_tokens":2}}',
      ].join('\n'),
    }
  })
  const created = await runAgentChat(request('claude', { libraryId: 'lib-a' }), create.ops)
  assert.equal(created.ok, true)
  assert.equal(created.session?.status, 'created')
  assert.equal(created.session?.provider, 'claude-cli')
  assert.equal(created.session?.nativeId, 'claude_new')
  assert.ok(create.tempFiles.length >= 2)
  assert.equal(create.tempFiles.some(file => file.content.includes('tok-current')), false)
  assert.ok(create.tempFiles.some(file => file.content.includes('SYS')))

  const resume = makeOps(({ args, opts }) => {
    const at = args.indexOf('--resume')
    assert.ok(at >= 0)
    assert.equal(args[at + 1], 'native-old')
    assert.equal(args[args.indexOf('--system-prompt-snapshot') + 1], 'off')
    assert.equal(opts.input, 'INCREMENT-ONLY')
    assert.ok(args.includes('--append-system-prompt-file'))
    assert.equal(opts.env?.QUA_API_TOKEN, 'tok-current')
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"system","subtype":"init","session_id":"native-old"}',
        '{"type":"result","subtype":"success","session_id":"native-old","result":"claude 续答"}',
      ].join('\n'),
    }
  })
  const resumed = await runAgentChat(request('claude', {
    libraryId: 'lib-a',
    previous: binding('claude', 'claude-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session?.status, 'resumed')
  assert.equal(resumed.session?.nativeId, 'native-old')

  const initChanged = makeOps(() => ({
    ok: true, code: 0, stderr: '',
    stdout: [
      '{"type":"system","subtype":"init","session_id":"claude_other"}',
      '{"type":"result","subtype":"success","session_id":"claude_other","result":"别处答"}',
    ].join('\n'),
  }))
  const changedRes = await runAgentChat(request('claude', {
    libraryId: 'lib-a',
    previous: binding('claude', 'claude-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), initChanged.ops)
  assert.equal(changedRes.ok, false)
  assert.equal(changedRes.session?.status, 'resume-failed')
  assert.equal(changedRes.session?.detail, 'session-id-mismatch')
  assert.equal(initChanged.calls.length, 1)

  const failed = makeOps(() => ({
    ok: false, code: 1, stderr: 'No conversation found to continue',
    stdout: '{"type":"result","subtype":"error","session_id":"native-old","is_error":true,"result":"No conversation found"}\n',
  }))
  const failedRes = await runAgentChat(request('claude', {
    libraryId: 'lib-a',
    previous: binding('claude', 'claude-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), failed.ops)
  assert.equal(failedRes.ok, false)
  assert.equal(failedRes.session?.status, 'resume-failed')
  assert.equal(failed.calls.length, 1)
})

test('OpenCode CLI 原生：新建捕获 sessionID；续接先按 ID 查 session 元数据再用 --session，缺失/换 id 不新建', async () => {
  const create = makeOps(({ args, opts }) => {
    assert.equal(args[0], 'run')
    assert.equal(args.includes('--session'), false)
    assert.equal(opts.input, undefined)
    assert.equal(args[args.length - 1], 'FULL-HISTORY')
    const config = JSON.parse(opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as { instructions?: string[] }
    assert.ok(Array.isArray(config.instructions) && config.instructions.length > 0)
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"step_start","sessionID":"ses_new"}',
        '{"type":"text","sessionID":"ses_new","part":{"id":"p1","type":"text","text":"oc 新答"}}',
        '{"type":"step_finish","sessionID":"ses_new","part":{"tokens":{"input":1,"output":2}}}',
      ].join('\n'),
    }
  })
  const created = await runAgentChat(request('opencode', { libraryId: 'lib-a' }), create.ops)
  assert.equal(created.ok, true)
  assert.equal(created.session?.status, 'created')
  assert.equal(created.session?.provider, 'opencode-cli')
  assert.equal(created.session?.nativeId, 'ses_new')
  assert.equal(create.calls.length, 1)

  const resume = makeOps(({ args, opts }) => {
    if (args[0] === 'api') {
      assert.deepEqual(args, ['api', '--standalone', 'GET', '/api/session/native-old'])
      assert.equal(opts.cwd, nativeCwd)
      assert.equal(opts.env?.QUA_API_TOKEN, undefined)
      return {
        ok: true, code: 0, stderr: '',
        stdout: JSON.stringify({
          data: {
            id: 'native-old',
            location: { directory: nativeCwd },
            permissions: [{ action: '*', resource: '*', effect: 'allow' }, { action: '*', resource: '*', effect: 'deny' }],
          },
        }),
      }
    }
    assert.equal(args[0], 'run')
    const at = args.indexOf('--session')
    assert.ok(at >= 0)
    assert.equal(args[at + 1], 'native-old')
    assert.equal(args[args.length - 1], 'INCREMENT-ONLY')
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"text","sessionID":"native-old","part":{"id":"p2","type":"text","text":"oc 续答"}}',
        '{"type":"step_finish","sessionID":"native-old","part":{"tokens":{"input":1,"output":2}}}',
      ].join('\n'),
    }
  })
  const resumed = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session?.status, 'resumed')
  assert.deepEqual(resume.calls.map(c => c.args[0]), ['api', 'run'])

  const missing = makeOps(({ args }) => {
    assert.equal(args[0], 'api')
    return { ok: false, code: 1, stdout: '{"error":"not found"}', stderr: 'HTTP 404 Not Found\n' }
  })
  const missingRes = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), missing.ops)
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.session?.status, 'resume-failed')
  assert.equal(missingRes.session?.detail, 'session-not-found')
  assert.equal(missing.calls.length, 1, 'api 精确检查未命中不得调用 run --session')

  const switched = makeOps(({ args }) => {
    if (args[0] === 'api') {
      return {
        ok: true, code: 0, stderr: '',
        stdout: JSON.stringify({
          data: {
            id: 'native-old',
            location: { directory: nativeCwd },
            permissions: [{ action: '*', resource: '*', effect: 'deny' }],
          },
        }),
      }
    }
    return {
      ok: true, code: 0, stderr: '',
      stdout: '{"type":"text","sessionID":"ses_other","part":{"id":"p3","type":"text","text":"别处答"}}\n',
    }
  })
  const switchedRes = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), switched.ops)
  assert.equal(switchedRes.ok, false)
  assert.equal(switchedRes.session?.status, 'resume-failed')
  assert.equal(switchedRes.session?.detail, 'session-id-mismatch')

  const locationMismatch = makeOps(({ args }) => {
    assert.equal(args[0], 'api')
    return {
      ok: true, code: 0, stderr: '',
      stdout: JSON.stringify({
        data: {
          id: 'native-old',
          location: { directory: '/tmp/other-dir' },
          permissions: [{ action: '*', resource: '*', effect: 'deny' }],
        },
      }),
    }
  })
  const locationRes = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), locationMismatch.ops)
  assert.equal(locationRes.ok, false)
  assert.equal(locationRes.session?.status, 'resume-failed')
  assert.equal(locationRes.session?.detail, 'session-location-mismatch')
  assert.equal(locationMismatch.calls.length, 1)

  const widening = makeOps(({ args }) => {
    assert.equal(args[0], 'api')
    return {
      ok: true, code: 0, stderr: '',
      stdout: JSON.stringify({
        data: {
          id: 'native-old',
          location: { directory: nativeCwd },
          permissions: [{ action: 'read', resource: '*', effect: 'allow' }],
        },
      }),
    }
  })
  const widenRes = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), widening.ops)
  assert.equal(widenRes.ok, false)
  assert.equal(widenRes.session?.status, 'resume-failed')
  assert.equal(widenRes.session?.detail, 'session-permissions-widen')
  assert.equal(widening.calls.length, 1)

  const badPermissions = makeOps(({ args }) => {
    assert.equal(args[0], 'api')
    return {
      ok: true, code: 0, stderr: '',
      stdout: JSON.stringify({ data: { id: 'native-old', location: { directory: nativeCwd }, permissions: {} } }),
    }
  })
  const badRes = await runAgentChat(request('opencode', {
    libraryId: 'lib-a',
    previous: binding('opencode', 'opencode-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), badPermissions.ops)
  assert.equal(badRes.ok, false)
  assert.equal(badRes.session?.status, 'resume-failed')
  assert.equal(badRes.session?.detail, 'session-permissions-invalid')
  assert.equal(badPermissions.calls.length, 1)
})

test('Pi CLI 原生：新建去 --no-session 捕获 header id；续接用 --session（非 --session-id），MCP 当轮扩展仍在', async () => {
  const create = makeOps(({ args, opts }) => {
    assert.equal(args.includes('--no-session'), false)
    assert.equal(args.includes('--session'), false)
    assert.equal(opts.input, 'FULL-HISTORY')
    assert.ok(args.includes('--append-system-prompt'))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"session","version":3,"id":"pi_new","cwd":"/tmp/qua-native-session"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"pi 新答"}]}}',
      ].join('\n'),
    }
  })
  const created = await runAgentChat(request('pi', { libraryId: 'lib-a' }), create.ops)
  assert.equal(created.ok, true)
  assert.equal(created.session?.status, 'created')
  assert.equal(created.session?.provider, 'pi-cli')
  assert.equal(created.session?.nativeId, 'pi_new')
  assert.ok(create.tempFiles.some(file => file.content.includes('registerMcpServer')))
  assert.equal(create.tempFiles.some(file => file.content.includes('tok-current')), false)
  assert.equal(create.calls[0]!.opts.env?.QUA_API_TOKEN, 'tok-current')

  const resume = makeOps(({ args, opts }) => {
    assert.equal(args.includes('--no-session'), false)
    const at = args.indexOf('--session')
    assert.ok(at >= 0)
    assert.equal(args[at + 1], 'native-old')
    assert.equal(args.includes('--session-id'), false)
    assert.equal(opts.input, 'INCREMENT-ONLY')
    assert.ok(args.includes('--append-system-prompt'))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"session","id":"native-old"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"pi 续答"}]}}',
      ].join('\n'),
    }
  })
  const resumed = await runAgentChat(request('pi', {
    libraryId: 'lib-a',
    previous: binding('pi', 'pi-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session?.status, 'resumed')
  assert.equal(resumed.session?.nativeId, 'native-old')

  const missing = makeOps(() => ({ ok: false, code: 1, stdout: '', stderr: "No session found matching 'native-old'" }))
  const missingRes = await runAgentChat(request('pi', {
    libraryId: 'lib-a',
    previous: binding('pi', 'pi-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), missing.ops)
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.session?.status, 'resume-failed')
  assert.equal(missing.calls.length, 1)
})

test('DeepSeek Harness CLI 原生：新建/续接 --session-id，捕获 session 事件，增量 prompt 与当轮 MCP patch', async () => {
  const create = makeOps(({ args, opts }) => {
    assert.deepEqual(args.slice(0, 2), ['--profile', 'headless'])
    assert.equal(args[2], '--patch')
    assert.equal(args[4], '--json')
    assert.equal(args.includes('--session-id'), false)
    assert.equal(opts.input, undefined)
    assert.equal(args[args.length - 1], 'FULL-HISTORY')
    return {
      ok: true, code: 0, stderr: '',
      stdout: '{"type":"session","sessionId":"session-new"}\n{"type":"final","text":"dsh 新答"}\n',
    }
  })
  const created = await runAgentChat(request('deepseek-harness', { libraryId: 'lib-a' }), create.ops)
  assert.equal(created.ok, true)
  assert.equal(created.session?.status, 'created')
  assert.equal(created.session?.provider, 'deepseek-harness-cli')
  assert.equal(created.session?.nativeId, 'session-new')
  assert.equal(create.tempFiles.length, 1)
  assert.equal(create.tempFiles[0]!.content.includes('tok-current'), false)
  assert.match(create.tempFiles[0]!.content, /personaSuffix:/)
  assert.ok(create.tempFiles[0]!.content.includes('SYS'))
  assert.equal(create.calls[0]!.opts.env?.QUA_API_TOKEN, 'tok-current')

  const resume = makeOps(({ args, opts }) => {
    assert.deepEqual(args.slice(0, 2), ['--profile', 'headless'])
    assert.equal(args[2], '--patch')
    assert.equal(args[4], '--json')
    const at = args.indexOf('--session-id')
    assert.ok(at >= 0)
    assert.equal(args[at + 1], 'native-old')
    assert.equal(args[args.length - 1], 'INCREMENT-ONLY')
    assert.equal(opts.input, undefined)
    return {
      ok: true, code: 0, stderr: '',
      stdout: '{"type":"session","sessionId":"native-old"}\n{"type":"final","text":"dsh 续答"}\n',
    }
  })
  const resumed = await runAgentChat(request('deepseek-harness', {
    libraryId: 'lib-a',
    previous: binding('deepseek-harness', 'deepseek-harness-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session?.status, 'resumed')
  assert.equal(resumed.session?.nativeId, 'native-old')

  const missing = makeOps(() => ({
    ok: false, code: 1, stderr: '',
    stdout: '{"type":"error","message":"session \\"native-old\\" does not exist; omit --session-id to start a new Session"}\n',
  }))
  const missingRes = await runAgentChat(request('deepseek-harness', {
    libraryId: 'lib-a',
    previous: binding('deepseek-harness', 'deepseek-harness-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), missing.ops)
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.session?.status, 'resume-failed')
  assert.equal(missing.calls.length, 1)
})

test('Oh My Pi CLI 原生：新建/续接 --resume、无 --no-session、header id、MCP 临时配置清理', async () => {
  const create = makeOps(({ args, opts }) => {
    assert.equal(args[0], '--mode')
    assert.equal(args.includes('--no-session'), false)
    assert.equal(args.includes('--resume'), false)
    assert.equal(opts.input, 'FULL-HISTORY')
    assert.ok(args.includes('--append-system-prompt'))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"session","version":3,"id":"omp_new","cwd":"/tmp/qua-native-session"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"omp 新答"}]}}',
      ].join('\n'),
    }
  })
  const created = await runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }), create.ops)
  assert.equal(created.ok, true)
  assert.equal(created.session?.status, 'created')
  assert.equal(created.session?.provider, 'oh-my-pi-cli')
  assert.equal(created.session?.nativeId, 'omp_new')
  const write = create.workLog.find(item => item.op === 'write')
  assert.equal(write?.dir, nativeCwd)
  assert.equal(write?.path, '.omp/mcp.json')
  assert.ok(write?.content?.includes('Bearer ${QUA_API_TOKEN}'))
  assert.equal(write?.content?.includes('tok-current'), false)
  assert.deepEqual(create.workLog.map(item => item.op), ['write', 'remove'])
  assert.equal(create.workFiles.size, 0, '稳定 workspace 不留下 MCP 临时配置')
  assert.equal(create.calls[0]!.opts.cwd, nativeCwd)

  const resume = makeOps(({ args, opts }) => {
    assert.equal(args.includes('--no-session'), false)
    const at = args.indexOf('--resume')
    assert.ok(at >= 0)
    assert.equal(args[at + 1], 'native-old')
    assert.equal(opts.input, 'INCREMENT-ONLY')
    assert.ok(args.includes('--append-system-prompt'))
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"session","id":"native-old"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"omp 续答"}]}}',
      ].join('\n'),
    }
  })
  const resumed = await runAgentChat(request('oh-my-pi', {
    libraryId: 'lib-a',
    previous: binding('oh-my-pi', 'oh-my-pi-cli'),
    resumePrompt: { system: 'SYS', user: 'INCREMENT-ONLY' },
  }), resume.ops)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.session?.status, 'resumed')
  assert.equal(resumed.session?.nativeId, 'native-old')
  assert.equal(resume.workFiles.size, 0)
  assert.deepEqual(resume.workLog.map(item => item.op), ['write', 'remove'])

  const missing = makeOps(() => ({
    ok: false, code: 1, stdout: '', stderr: 'Session "native-old" not found.\n',
  }))
  const missingRes = await runAgentChat(request('oh-my-pi', {
    libraryId: 'lib-a',
    previous: binding('oh-my-pi', 'oh-my-pi-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), missing.ops)
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.session?.status, 'resume-failed')
  assert.equal(missing.calls.length, 1)
  assert.equal(missing.workFiles.size, 0)
  assert.deepEqual(missing.workLog.map(item => item.op), ['write', 'remove'])
})

test('CLI 原生绑定隔离：换 provider/库/工作目录拒绝复用；默认计划不带 native flag', async () => {
  const noRun = makeOps(() => {
    assert.fail('scope 不匹配不应调用 CLI')
  })
  const mismatch = await runAgentChat(request('claude', {
    libraryId: 'lib-b',
    previous: binding('codex', 'codex-cli'),
    resumePrompt: { user: 'INCREMENT-ONLY' },
  }), noRun.ops)
  assert.equal(mismatch.ok, false)
  assert.equal(!mismatch.ok && mismatch.reason, 'bad-args')
  assert.equal(mismatch.session?.status, 'resume-failed')
  assert.equal(mismatch.session?.detail, 'binding-mismatch')
  assert.equal(noRun.calls.length, 0)

  // 非原生调用保持旧参数（Pi/OMP 仍旧 --no-session；Codex 仍旧 --sandbox read-only）。
  assert.ok(agentChatArgs('pi', 'default')!.args.includes('--no-session'))
  assert.ok(agentChatArgs('oh-my-pi', 'default')!.args.includes('--no-session'))
  assert.ok(agentChatArgs('codex', 'default')!.args.includes('--sandbox'))
})


const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (predicate: () => boolean, timeoutMs = 1000): Promise<void> => {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await delay(5)
  }
}
const withTimeout = <T,>(promise: Promise<T>, timeoutMs = 1000): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => { setTimeout(() => reject(new Error('timeout')), timeoutMs) }),
  ])

test('OMP 稳定目录锁：同目录写→执行→清理串行，不同目录不阻塞', async () => {
  let releaseA!: () => void
  const gateA = new Promise<void>((resolve) => { releaseA = resolve })
  const events: string[] = []
  const h = makeOps(async ({ opts }) => {
    const dir = opts.cwd ?? ''
    const name = dir.endsWith('a') ? 'a' : 'b'
    events.push(`run-start-${name}`)
    if (name === 'a') await gateA
    events.push(`run-end-${name}`)
    const id = name === 'a' ? 'omp-a' : 'omp-b'
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        `{"type":"session","id":"${id}"}`,
        `{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"${name}"}]}}`,
      ].join('\n'),
    }
  })
  h.ops.ensureSessionDir = (scope) => scope.endsWith('lib-a') ? '/tmp/qua-native-a' : '/tmp/qua-native-b'
  try {
    const pA1 = runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }), h.ops)
    await waitFor(() => events.includes('run-start-a'))
    const pA2 = runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }), h.ops)
    await delay(20)
    assert.equal(events.filter(event => event === 'run-start-a').length, 1, '同目录第二个尚未进入执行')
    assert.equal(h.workLog.filter(item => item.dir === '/tmp/qua-native-a' && item.op === 'write').length, 1, '同目录第二个尚未写 MCP')

    const pB = runAgentChat(request('oh-my-pi', { libraryId: 'lib-b' }), h.ops)
    const bRes = await withTimeout(pB)
    assert.equal(bRes.ok, true)
    assert.equal(bRes.session?.nativeId, 'omp-b')
    assert.equal(events.includes('run-end-b'), true, '不同目录不被阻塞')

    releaseA()
    const [a1, a2] = await Promise.all([pA1, pA2])
    assert.equal(a1.ok, true)
    assert.equal(a2.ok, true)
    assert.deepEqual(
      h.workLog.filter(item => item.dir === '/tmp/qua-native-a').map(item => item.op),
      ['write', 'remove', 'write', 'remove'],
      '前一轮清理完成后才允许同目录下一轮写入',
    )
    assert.equal(h.workFiles.size, 0)
  } finally {
    releaseA()
  }
})

test('OMP 稳定目录锁：等待取消不写不执行；写入失败只清本轮成功文件', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const h = makeOps(async ({ opts }) => {
    if (opts.cwd === '/tmp/qua-native-a') await gate
    return {
      ok: true, code: 0, stderr: '',
      stdout: [
        '{"type":"session","id":"omp-a"}',
        '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"a"}]}}',
      ].join('\n'),
    }
  })
  h.ops.ensureSessionDir = () => '/tmp/qua-native-a'
  try {
    const p1 = runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }), h.ops)
    await waitFor(() => h.workLog.some(item => item.op === 'write'))
    const controller = new AbortController()
    const p2 = runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }, { signal: controller.signal }), h.ops)
    await delay(10)
    controller.abort()
    const r2 = await withTimeout(p2)
    assert.equal(r2.ok, false)
    assert.equal(!r2.ok && r2.reason, 'cancelled')
    assert.equal(h.workLog.filter(item => item.op === 'write').length, 1, '等待取消的调用没有写配置')
    assert.equal(h.calls.length, 1, '等待取消的调用没有执行')
    release()
    const r1 = await p1
    assert.equal(r1.ok, true)
    assert.deepEqual(h.workLog.map(item => item.op), ['write', 'remove'])
  } finally {
    release()
  }

  const failedWrite = makeOps(() => ({
    ok: true, code: 0, stderr: '',
    stdout: [
      '{"type":"session","id":"omp-a"}',
      '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"a"}]}}',
    ].join('\n'),
  }))
  failedWrite.ops.ensureSessionDir = () => '/tmp/qua-native-a'
  failedWrite.ops.writeWorkFile = () => false
  const res = await runAgentChat(request('oh-my-pi', { libraryId: 'lib-a' }), failedWrite.ops)
  assert.equal(res.ok, true)
  assert.deepEqual(failedWrite.workLog, [], '写入失败不调用 removeWorkFile')
})

test('稳定 workspace 宿主：只允许临时 .omp/mcp.json，0600 写入并在调用后可清理', () => {
  const root = mkdtempSync(join(tmpdir(), 'qua-native-host-'))
  try {
    const ops = createAgentHostOps({ sessionRoot: root })
    const dir = ops.ensureSessionDir?.('scope-test')
    assert.ok(dir && dir.startsWith(root))
    assert.equal(ops.writeWorkFile?.(dir!, 'other.json', '{}'), false, '稳定目录不允许其它工作文件')
    assert.equal(ops.writeWorkFile?.(dir!, '.omp/mcp.json', '{"mcpServers":{}}'), true)
    const target = join(dir!, '.omp', 'mcp.json')
    assert.equal(existsSync(target), true)
    ops.removeWorkFile?.(dir!, '.omp/mcp.json')
    assert.equal(existsSync(target), false, '调用结束后不留下临时 MCP 配置')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
