import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_MCP_UNAVAILABLE_NOTE,
  agentChatArgs,
  agentConfigId,
  agentLoginArgs,
  CLI_AGENTS,
  detectAgent,
  loginAgent,
  parseCliChatOutput,
  parseOmpDefaultModel,
  parseOmpModelsJson,
  parsePiAuth,
  parsePiModelsOutput,
  parsePiSettings,
  runAgentChat,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
} from '../src/core/ai/agents.ts'
import { createCliStreamDecoder, type AiStreamEvent } from '../src/core/ai/stream.ts'
import { reasoningCapability } from '../src/core/ai/reasoning.ts'
import { assistantModelChoices } from '../src/core/ai/assistant.ts'
import type { AiPrefs } from '../src/core/ai/config.ts'

const SECRET = 'sk-pi-secret-token-999'
const QUA_TOKEN = 'qua-secret-token-777'

interface FakeOptions {
  files?: Record<string, string>
  execs?: Record<string, string | undefined>
  runs?: (file: string, args: readonly string[], opts: AgentRunOptions) => Promise<AgentRunResult> | AgentRunResult
  env?: Record<string, string | undefined>
  home?: string
  writeTempFile?: (content: string, prefix?: string) => string | undefined
  writeWorkFile?: (dir: string, relativePath: string, content: string) => boolean
}

function makeOps(o: FakeOptions = {}) {
  const files = new Map(Object.entries(o.files ?? {}))
  const execs = new Map(Object.entries(o.execs ?? {}))
  const runLog: { file: string; args: readonly string[]; opts: AgentRunOptions }[] = []
  const openLog: { id: string; file: string; args: readonly string[] }[] = []
  const tempLog: { path: string; content: string; prefix?: string; removed: boolean }[] = []
  const workLog: { dir: string; path: string; content: string }[] = []
  const workDirs: { created: string[]; removed: string[] } = { created: [], removed: [] }
  let tempSeq = 0
  let workSeq = 0
  const ops: AgentHostOps = {
    platform: 'linux',
    home: o.home ?? '/home/u',
    env: o.env ?? {},
    join: (...parts: string[]) => parts.join('/'),
    exists: (p) => files.has(p),
    readText: (p) => files.get(p),
    resolveExecutable: (id, command, override) => override ?? execs.get(id) ?? execs.get(command),
    run: async (file, args, opts) => {
      runLog.push({ file, args, opts })
      if (o.runs) return o.runs(file, args, opts)
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'tool 1.2.3\n', stderr: '' }
      return { ok: true, code: 0, stdout: 'ok\n', stderr: '' }
    },
    writeTempFile: (content, prefix) => {
      if (o.writeTempFile) return o.writeTempFile(content, prefix)
      tempSeq += 1
      const ext = prefix === 'qua-pi-mcp' ? 'ts' : prefix === 'qua-claude-mcp' ? 'json' : 'yml'
      const path = `/tmp/${prefix ?? 'qua-dsh-mcp'}-${tempSeq}.${ext}`
      tempLog.push({ path, content, ...(prefix !== undefined ? { prefix } : {}), removed: false })
      return path
    },
    removeTempFile: (path) => {
      const item = tempLog.find((entry) => entry.path === path)
      if (item) item.removed = true
    },
    writeWorkFile: (dir, relativePath, content) => {
      if (o.writeWorkFile) return o.writeWorkFile(dir, relativePath, content)
      workLog.push({ dir, path: relativePath, content })
      return true
    },
    createTempDir: () => {
      workSeq += 1
      const path = `/tmp/qua-agent-work-${workSeq}`
      workDirs.created.push(path)
      return path
    },
    removeTempDir: (path) => {
      workDirs.removed.push(path)
    },
    openTerminal: async (id, file, args) => {
      openLog.push({ id, file, args })
      return { ok: true }
    },
  }
  return { ops, runLog, openLog, tempLog, workLog, workDirs }
}

test('Agent 元数据：Pi 与 Oh My Pi 追加在末尾，命令/登录参数/配置 id 独立', () => {
  assert.deepEqual(CLI_AGENTS.slice(4).map((d) => [d.id, d.name, d.command]), [
    ['pi', 'Pi', 'pi'],
    ['oh-my-pi', 'Oh My Pi', 'omp'],
  ])
  assert.deepEqual(agentLoginArgs('pi'), [])
  assert.deepEqual(agentLoginArgs('oh-my-pi'), ['login'])
  assert.equal(CLI_AGENTS.find((d) => d.id === 'pi')!.loginTerminal, true)
  assert.equal(CLI_AGENTS.find((d) => d.id === 'oh-my-pi')!.loginTerminal, true)
  assert.equal(CLI_AGENTS.find((d) => d.id === 'codex')!.loginTerminal, false)
  assert.equal(agentConfigId('codex'), 'a9e10000000000000000000000000001')
  assert.notEqual(agentConfigId('pi'), agentConfigId('oh-my-pi'))
})

test('Pi/Oh My Pi 解析：登录态、默认模型与模型清单只出安全字段', () => {
  assert.deepEqual(parsePiAuth(JSON.stringify({
    deepseek: { type: 'api_key', key: SECRET },
    opencode: { type: 'oauth', access: SECRET, refresh: SECRET },
  })), { loggedIn: true, method: 'oauth' })
  assert.deepEqual(parsePiAuth(JSON.stringify({ deepseek: { type: 'api_key', key: SECRET } })), { loggedIn: true, method: 'api-key' })
  assert.deepEqual(parsePiAuth('{}'), { loggedIn: false })
  assert.deepEqual(parsePiAuth(`{"x":{"key":"${SECRET}"}}`), { loggedIn: true, method: 'api-key' })
  assert.equal(JSON.stringify(parsePiAuth(`{"x":{"key":"${SECRET}"}}`)).includes(SECRET), false)

  assert.deepEqual(parsePiSettings(JSON.stringify({
    defaultProvider: 'magpie',
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
  })), { defaultModel: 'magpie/opencode-go/deepseek-v4.1-flash' })
  assert.deepEqual(parsePiSettings(JSON.stringify({ defaultModel: 'bad model' })), {})

  const table = [
    '\u001b[32mprovider     model                                               context  max-out  thinking  images\u001b[0m',
    'magpie       opencode-go/deepseek-v4.1-flash                       1M       384K     yes       yes   ',
    'deepseek     deepseek-flash                                      1M       384K     yes       yes   ',
    'magpie       opencode-go/deepseek-v4.1-flash                       1M       384K     yes       yes   ',
    'Warning: model with spaces should be ignored',
    'bad provider row',
  ].join('\n')
  assert.deepEqual(parsePiModelsOutput(table), [
    'magpie/opencode-go/deepseek-v4.1-flash',
    'deepseek/deepseek-flash',
  ])
  assert.deepEqual(parsePiModelsOutput('Warning: No models available.\nSee: /tmp/docs/providers.md\n'), [])

  const ompJson = JSON.stringify({
    models: [
      { provider: 'magpie', id: 'opencode-go/deepseek-v4.1-flash', selector: 'magpie/opencode-go/deepseek-v4.1-flash', kind: 'chat' },
      { provider: 'local', id: 'qwen3', kind: 'chat' },
      { provider: 'x', id: 'embed', selector: 'x/embed', kind: 'embedding' },
      { provider: 'bad', id: 'bad model' },
    ],
  })
  assert.deepEqual(parseOmpModelsJson(ompJson), [
    'magpie/opencode-go/deepseek-v4.1-flash',
    'local/qwen3',
  ])
  assert.deepEqual(parseOmpModelsJson('not json'), [])
  assert.deepEqual(parseOmpModelsJson(JSON.stringify({ models: [] })), [])

  assert.equal(parseOmpDefaultModel('modelRoles: {default: magpie/opencode-go/deepseek-v4.1-flash}\n'), 'magpie/opencode-go/deepseek-v4.1-flash')
  assert.equal(parseOmpDefaultModel('modelRoles:\n  default: "magpie/auto/deepseek-v4.1-flash"\n  smol: x/y\n'), 'magpie/auto/deepseek-v4.1-flash')
  assert.equal(parseOmpDefaultModel('modelRoles:\n  smol: x/y\n'), undefined)
  assert.equal(parseOmpDefaultModel('modelRoles: {default: bad model}\n'), undefined)
})

test('检测：Pi 读取官方配置与 --list-models；Oh My Pi 读取 config.yml 与 models --json', async () => {
  const pi = makeOps({
    execs: { pi: '/opt/pi' },
    files: {
      '/home/u/.pi/agent/auth.json': JSON.stringify({ deepseek: { type: 'api_key', key: SECRET } }),
      '/home/u/.pi/agent/settings.json': JSON.stringify({ defaultProvider: 'magpie', defaultModel: 'opencode-go/deepseek-v4.1-flash' }),
    },
    runs: (_f, args) => {
      if (args[0] === '--version') return { ok: true, code: 0, stdout: '1.6.0\n', stderr: '' }
      if (args[0] === '--list-models') {
        return {
          ok: true,
          code: 0,
          stdout: [
            'provider     model                                               context  max-out  thinking  images',
            'deepseek     deepseek-flash                                      1M       384K     yes       yes',
            'magpie       opencode-go/deepseek-v4.1-flash                       1M       384K     yes       yes',
          ].join('\n'),
          stderr: '',
        }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  const detPi = await detectAgent('pi', undefined, pi.ops)
  assert.equal(detPi.install, 'ready')
  assert.equal(detPi.version, '1.6.0')
  assert.equal(detPi.command, 'pi')
  assert.equal(detPi.login, 'logged-in')
  assert.equal(detPi.loginMethod, 'api-key')
  assert.equal(detPi.configDir, '/home/u/.pi/agent')
  assert.equal(detPi.configFound, true)
  assert.deepEqual(detPi.models, [
    'magpie/opencode-go/deepseek-v4.1-flash',
    'deepseek/deepseek-flash',
  ])
  assert.equal(detPi.defaultModel, 'magpie/opencode-go/deepseek-v4.1-flash')
  assert.equal(JSON.stringify(detPi).includes(SECRET), false)
  assert.ok(pi.runLog.some((entry) => entry.args[0] === '--list-models'))

  const piLoggedOut = await detectAgent('pi', undefined, makeOps({
    execs: { pi: '/opt/pi' },
    files: { '/home/u/.pi/agent/auth.json': '{}' },
    runs: (_f, args) => args[0] === '--version'
      ? { ok: true, code: 0, stdout: '1.6.0\n', stderr: '' }
      : { ok: true, code: 0, stdout: 'Warning: No models available.\n', stderr: '' },
  }).ops)
  assert.equal(piLoggedOut.login, 'logged-out')
  assert.deepEqual(piLoggedOut.models, [])
  assert.equal(piLoggedOut.configFound, true)

  const omp = makeOps({
    execs: { 'oh-my-pi': '/opt/omp' },
    files: {
      '/home/u/.omp/agent/config.yml': 'modelRoles: {default: magpie/opencode-go/deepseek-v4.1-flash}\n',
    },
    runs: (_f, args) => {
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'omp/19.8.4\n', stderr: '' }
      if (args[0] === 'models' && args[1] === '--json') {
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify({
            models: [
              { provider: 'magpie', id: 'opencode-go/deepseek-v4.1-flash', selector: 'magpie/opencode-go/deepseek-v4.1-flash', kind: 'chat' },
              { provider: 'local', id: 'qwen3', kind: 'chat' },
            ],
          }),
          stderr: '',
        }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  const detOmp = await detectAgent('oh-my-pi', undefined, omp.ops)
  assert.equal(detOmp.install, 'ready')
  assert.equal(detOmp.version, 'omp/19.8.4')
  assert.equal(detOmp.command, 'omp')
  assert.equal(detOmp.login, 'logged-in')
  assert.equal(detOmp.configDir, '/home/u/.omp/agent')
  assert.equal(detOmp.configFound, true)
  assert.deepEqual(detOmp.models, ['magpie/opencode-go/deepseek-v4.1-flash', 'local/qwen3'])
  assert.equal(detOmp.defaultModel, 'magpie/opencode-go/deepseek-v4.1-flash')
  assert.ok(omp.runLog.some((entry) => entry.args[0] === 'models' && entry.args[1] === '--json'))

  const ompLoggedOut = await detectAgent('oh-my-pi', undefined, makeOps({
    execs: { 'oh-my-pi': '/opt/omp' },
    runs: (_f, args) => {
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'omp/19.8.4\n', stderr: '' }
      if (args[0] === 'models') return { ok: true, code: 0, stdout: JSON.stringify({ models: [] }), stderr: '' }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  }).ops)
  assert.equal(ompLoggedOut.login, 'logged-out')
  assert.deepEqual(ompLoggedOut.models, [])

  const timeout = await detectAgent('pi', undefined, makeOps({
    execs: { pi: '/opt/pi' },
    runs: (_f, args) => args[0] === '--version'
      ? { ok: true, code: 0, stdout: '1.6.0\n', stderr: '' }
      : { ok: false, code: null, stdout: '', stderr: '', error: 'timeout' },
  }).ops)
  assert.equal(timeout.login, 'error')
  assert.equal(timeout.error, 'timeout')

  const login = makeOps({ execs: { pi: '/opt/pi', 'oh-my-pi': '/opt/omp' } })
  assert.deepEqual(await loginAgent('pi', undefined, login.ops), { ok: true, state: 'waiting' })
  assert.deepEqual(await loginAgent('oh-my-pi', undefined, login.ops), { ok: true, state: 'waiting' })
  assert.deepEqual(login.openLog.map((entry) => [entry.id, entry.args]), [['pi', []], ['oh-my-pi', ['login']]])
})

test('Pi 调用计划：JSON 流、禁用内置工具/扩展、模型与思考档、临时 MCP 扩展不含 token', () => {
  const base = agentChatArgs('pi', 'default')!
  assert.deepEqual(base.args, [
    '--mode', 'json',
    '--no-session',
    '--no-extensions',
    '--no-builtin-tools',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
  ])
  assert.equal(base.promptViaStdin, true)
  assert.equal(base.env, undefined)
  assert.equal(base.mcpExtension, undefined)

  const selected = agentChatArgs('pi', 'magpie/opencode-go/deepseek-v4.1-flash', { reasoning: 'high' })!
  assert.deepEqual(selected.args.slice(-4), ['--model', 'magpie/opencode-go/deepseek-v4.1-flash', '--thinking', 'high'])
  const invalidReasoning = agentChatArgs('pi', 'default', { reasoning: 'ultra' })!
  assert.equal(invalidReasoning.args.includes('--thinking'), false)
  assert.equal(agentChatArgs('pi', 'bad model'), null)

  const plan = agentChatArgs('pi', 'default', {
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
    externalMcp: [{
      name: 'Docs Server',
      transport: 'http',
      url: 'https://docs.example.test/mcp',
      headers: [{ name: 'X-Api-Key', value: 'header-secret' }],
      token: 'ext-secret',
    }],
  })!
  assert.equal(plan.args.some((arg) => arg.includes(QUA_TOKEN) || arg.includes('ext-secret') || arg.includes('header-secret')), false)
  assert.equal(plan.mcpExtension?.prefix, 'qua-pi-mcp')
  assert.equal(plan.mcpExtension?.content.includes(QUA_TOKEN), false)
  assert.equal(plan.mcpExtension?.content.includes('registerMcpServer'), true)
  assert.equal(plan.mcpExtension?.content.includes('tool_call'), true)
  const servers = JSON.parse(plan.env!.QUA_MCP_SERVERS!) as {
    name: string
    url: string
    bearerEnv?: string
    headers?: Record<string, string>
  }[]
  assert.deepEqual(servers.map((server) => server.name), ['qua', 'ext_docs_server'])
  assert.deepEqual(servers[0], { name: 'qua', url: 'http://127.0.0.1:31415/mcp', bearerEnv: 'QUA_API_TOKEN' })
  assert.equal(servers[1]!.url, 'https://docs.example.test/mcp')
  assert.equal(servers[1]!.bearerEnv, 'QUA_EXT_MCP_0_TOKEN')
  assert.deepEqual(servers[1]!.headers, { 'X-Api-Key': 'QUA_EXT_MCP_0_HDR_0' })
  assert.deepEqual(plan.env?.QUA_API_TOKEN, QUA_TOKEN)
  assert.deepEqual(plan.env?.QUA_EXT_MCP_0_TOKEN, 'ext-secret')
  assert.deepEqual(plan.env?.QUA_EXT_MCP_0_HDR_0, 'header-secret')
  assert.equal(JSON.stringify(plan.args).includes('QUA_API_TOKEN'), false)

  const bad = agentChatArgs('pi', 'default', { mcp: { url: 'javascript:alert(1)', token: QUA_TOKEN } })!
  assert.equal(bad.mcpExtension, undefined)
  assert.equal(bad.env, undefined)
})

test('Oh My Pi 调用计划：JSON 流、禁用内置工具/扩展、模型与思考档、项目级临时 mcp.json 只含 env 引用', () => {
  const base = agentChatArgs('oh-my-pi', 'default')!
  assert.deepEqual(base.args, [
    '--mode', 'json',
    '--print',
    '--no-session',
    '--no-extensions',
    '--no-skills',
    '--no-rules',
    '--no-context-files',
    '--no-lsp',
    '--no-judge',
    '--no-spotlight',
    '--no-title',
    '--tools=',
  ])
  assert.equal(base.promptViaStdin, true)
  assert.deepEqual(base.env, { PI_AUTO_QA: '0' })
  assert.equal(base.workFiles, undefined)

  const selected = agentChatArgs('oh-my-pi', 'magpie/opencode-go/deepseek-v4.1-flash', { reasoning: 'max' })!
  assert.deepEqual(selected.args.slice(-4), ['--model', 'magpie/opencode-go/deepseek-v4.1-flash', '--thinking', 'max'])
  assert.equal(agentChatArgs('oh-my-pi', 'default', { reasoning: 'ultra' })!.args.includes('--thinking'), false)
  assert.equal(agentChatArgs('oh-my-pi', 'bad model'), null)

  const plan = agentChatArgs('oh-my-pi', 'default', {
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
    externalMcp: [
      {
        name: 'Docs Server',
        transport: 'http',
        url: 'https://docs.example.test/mcp',
        headers: [{ name: 'X-Api-Key', value: 'header-secret' }],
        token: 'ext-secret',
      },
      {
        name: 'Legacy SSE',
        transport: 'sse',
        url: 'https://sse.example.test/events',
      },
    ],
  })!
  assert.ok(plan.args.includes('--only-mcp=qua,ext_docs_server,ext_legacy_sse'))
  assert.equal(plan.args.some((arg) => arg.includes(QUA_TOKEN) || arg.includes('ext-secret') || arg.includes('header-secret')), false)
  assert.equal(plan.workFiles?.length, 1)
  assert.equal(plan.workFiles?.[0]!.path, '.omp/mcp.json')
  const content = plan.workFiles?.[0]!.content ?? ''
  assert.equal(content.includes(QUA_TOKEN), false)
  assert.equal(content.includes('ext-secret'), false)
  assert.equal(content.includes('header-secret'), false)
  const parsed = JSON.parse(content) as { mcpServers: Record<string, { type: string; url: string; headers?: Record<string, string> }> }
  assert.deepEqual(parsed.mcpServers.qua, {
    type: 'http',
    url: 'http://127.0.0.1:31415/mcp',
    headers: { Authorization: 'Bearer ${QUA_API_TOKEN}' },
  })
  assert.deepEqual(parsed.mcpServers.ext_docs_server, {
    type: 'http',
    url: 'https://docs.example.test/mcp',
    headers: { 'X-Api-Key': '${QUA_EXT_MCP_0_HDR_0}', Authorization: 'Bearer ${QUA_EXT_MCP_0_TOKEN}' },
  })
  assert.deepEqual(parsed.mcpServers.ext_legacy_sse, {
    type: 'sse',
    url: 'https://sse.example.test/events',
  })
  assert.equal(plan.workFiles?.[0]!.content.includes('${QUA_API_TOKEN}'), true)
  assert.deepEqual(plan.env?.QUA_API_TOKEN, QUA_TOKEN)
  assert.deepEqual(plan.env?.QUA_EXT_MCP_0_TOKEN, 'ext-secret')
  assert.deepEqual(plan.env?.QUA_EXT_MCP_0_HDR_0, 'header-secret')

  const bad = agentChatArgs('oh-my-pi', 'default', { mcp: { url: 'javascript:alert(1)', token: QUA_TOKEN } })!
  assert.equal(bad.workFiles, undefined)
  assert.deepEqual(bad.env, { PI_AUTO_QA: '0' })
  assert.equal(bad.args.some((arg) => arg.startsWith('--only-mcp')), false)
})

test('runAgentChat：Pi 临时扩展与 OMP 工作目录 MCP 配置写入、token 只进 env、结束清理', async () => {
  const piOutput = [
    JSON.stringify({ type: 'session', version: 3, id: 's1' }),
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '想' } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '答' } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '案' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '答案' }], stopReason: 'stop' } }),
    JSON.stringify({ type: 'agent_settled', aborted: false }),
  ].join('\n')
  const ompOutput = [
    JSON.stringify({ type: 'session', version: 3, id: 's2' }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'OMP' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'OMP' }], stopReason: 'stop' } }),
    JSON.stringify({ type: 'agent_end', messages: [], isTerminal: true }),
  ].join('\n')
  const seen: { args: readonly string[]; opts: AgentRunOptions }[] = []
  const pi = makeOps({
    execs: { pi: '/opt/pi' },
    runs: (_f, args, opts) => {
      seen.push({ args, opts })
      return { ok: true, code: 0, stdout: piOutput, stderr: '' }
    },
  })
  const resPi = await runAgentChat({
    agent: 'pi',
    model: 'magpie/opencode-go/deepseek-v4.1-flash',
    user: 'hi',
    reasoning: 'high',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
  }, pi.ops)
  assert.deepEqual(resPi, { ok: true, text: '答案' })
  const piCall = seen[0]!
  assert.equal(piCall.opts.input, 'hi')
  assert.equal(piCall.opts.env?.QUA_API_TOKEN, QUA_TOKEN)
  assert.ok(piCall.opts.env?.QUA_MCP_SERVERS?.includes('"name":"qua"'))
  assert.equal(piCall.args.some((arg) => arg.includes(QUA_TOKEN)), false)
  const piExtIdx = piCall.args.indexOf('-e')
  assert.ok(piExtIdx >= 0)
  assert.deepEqual(piCall.args.slice(piExtIdx, piExtIdx + 4), ['-e', 'builtin:mcp', '-e', '/tmp/qua-pi-mcp-1.ts'])
  assert.equal(piCall.args.includes('--thinking'), true)
  assert.equal(pi.tempLog.length, 2)
  assert.ok(pi.tempLog.every(entry => entry.removed))
  const piExtension = pi.tempLog.find(entry => entry.content.includes('registerMcpServer'))
  assert.ok(piExtension)
  assert.equal(pi.tempLog.some(entry => entry.content.includes(QUA_TOKEN)), false)

  const omp = makeOps({
    execs: { 'oh-my-pi': '/opt/omp' },
    runs: (_f, args, opts) => {
      seen.push({ args, opts })
      return { ok: true, code: 0, stdout: ompOutput, stderr: '' }
    },
  })
  const resOmp = await runAgentChat({
    agent: 'oh-my-pi',
    model: 'magpie/opencode-go/deepseek-v4.1-flash',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
  }, omp.ops)
  assert.deepEqual(resOmp, { ok: true, text: 'OMP' })
  const ompCall = seen[1]!
  assert.equal(ompCall.opts.input, 'hi')
  assert.equal(ompCall.opts.cwd, '/tmp/qua-agent-work-1')
  assert.equal(ompCall.opts.env?.QUA_API_TOKEN, QUA_TOKEN)
  assert.equal(ompCall.opts.env?.PI_AUTO_QA, '0')
  assert.ok(ompCall.args.includes('--only-mcp=qua'))
  assert.equal(ompCall.args.some((arg) => arg.includes(QUA_TOKEN)), false)
  assert.equal(omp.workLog.length, 1)
  assert.deepEqual({ dir: omp.workLog[0]!.dir, path: omp.workLog[0]!.path }, {
    dir: '/tmp/qua-agent-work-1',
    path: '.omp/mcp.json',
  })
  assert.equal(omp.workLog[0]!.content.includes(QUA_TOKEN), false)
  assert.equal(omp.workLog[0]!.content.includes('Bearer ${QUA_API_TOKEN}'), true)
  assert.deepEqual(omp.workDirs, { created: ['/tmp/qua-agent-work-1'], removed: ['/tmp/qua-agent-work-1'] })

  // 临时扩展写失败：不加载 builtin:mcp、不传 token env，仍执行本次对话
  const failedTemp = makeOps({
    execs: { pi: '/opt/pi' },
    writeTempFile: () => undefined,
    runs: () => ({ ok: true, code: 0, stdout: piOutput, stderr: '' }),
  })
  const degradedPi = await runAgentChat({
    agent: 'pi',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
  }, failedTemp.ops)
  assert.deepEqual(degradedPi, { ok: true, text: '答案' })
  const failedPiCall = failedTemp.runLog[0]!
  assert.equal(failedPiCall.args.includes('builtin:mcp'), false)
  assert.equal(failedPiCall.args.includes('-e'), false)
  assert.equal(failedPiCall.opts.env, undefined)
  assert.equal(failedPiCall.opts.input, 'hi')
  const piSystemIdx = failedPiCall.args.indexOf('--append-system-prompt')
  assert.ok(piSystemIdx >= 0)
  assert.equal(failedPiCall.args[piSystemIdx + 1], AGENT_MCP_UNAVAILABLE_NOTE)
  assert.equal(failedPiCall.args.join(' ').includes(QUA_TOKEN), false, '降级提示不含 token')

  // 工作目录 MCP 文件写失败：不传 token env；--only-mcp 仍过滤掉用户其他服务器
  const failedWork = makeOps({
    execs: { 'oh-my-pi': '/opt/omp' },
    writeWorkFile: () => false,
    runs: () => ({ ok: true, code: 0, stdout: ompOutput, stderr: '' }),
  })
  const degradedOmp = await runAgentChat({
    agent: 'oh-my-pi',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: QUA_TOKEN },
  }, failedWork.ops)
  assert.deepEqual(degradedOmp, { ok: true, text: 'OMP' })
  assert.deepEqual(failedWork.runLog[0]!.opts.env, { PI_AUTO_QA: '0' })
  assert.ok(failedWork.runLog[0]!.args.includes('--only-mcp=qua'))
  assert.equal(failedWork.runLog[0]!.opts.input, 'hi')
  const ompSystemIdx = failedWork.runLog[0]!.args.indexOf('--append-system-prompt')
  assert.ok(ompSystemIdx >= 0)
  const ompSystemValue = failedWork.runLog[0]!.args[ompSystemIdx + 1] ?? ''
  assert.equal(ompSystemValue, failedWork.tempLog.at(-1)!.path, '系统提示走临时文件参数')
  assert.ok(failedWork.tempLog.at(-1)!.content.includes(AGENT_MCP_UNAVAILABLE_NOTE))
  assert.equal(failedWork.runLog[0]!.args.join(' ').includes(QUA_TOKEN), false, '降级提示不含 token')
})

test('Pi/OMP 流解码：text/thinking 增量、最终答案、工具事件、错误与重试恢复、纯文本回退', () => {
  const lines = [
    JSON.stringify({ type: 'session', version: 3, id: 's1' }),
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '先想' } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '你好' } }),
    JSON.stringify({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'mcp__qua__qua_read', args: { id: 'b1' } }),
    JSON.stringify({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'mcp__qua__qua_read', result: { content: [{ type: 'text', text: '块内容' }] }, isError: false }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '你好' }], stopReason: 'stop' } }),
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '最终' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '最终' }], stopReason: 'stop' } }),
    JSON.stringify({ type: 'agent_end', messages: [], isTerminal: true }),
  ].join('\n')
  const events: AiStreamEvent[] = []
  const decoder = createCliStreamDecoder('pi')
  for (const chunk of lines.match(/.{1,17}/gs) ?? []) events.push(...decoder.push(chunk))
  events.push(...decoder.end())
  assert.deepEqual(events.filter((e) => e.type === 'text'), [
    { type: 'text', delta: '你好' },
    { type: 'text', delta: '最终' },
  ])
  assert.deepEqual(events.filter((e) => e.type === 'reasoning'), [{ type: 'reasoning', delta: '先想' }])
  const tools = events.filter((e) => e.type === 'tool')
  assert.equal(tools[0]!.name, 'mcp__qua__qua_read')
  assert.equal(tools[1]!.status, 'success')
  assert.equal(tools[1]!.output, '块内容')
  assert.equal(decoder.text(), '最终', '多轮工具调用只保留最后一条 assistant 文本')
  assert.equal(parseCliChatOutput('oh-my-pi', 'plain omp output\n'), 'plain omp output')

  const retryLines = [
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '半截' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '半截' }], stopReason: 'error', errorMessage: 'provider failed' } }),
    JSON.stringify({ type: 'auto_retry_start', attempt: 1, delayMs: 10 }),
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '恢复' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '恢复' }], stopReason: 'stop' } }),
    JSON.stringify({ type: 'auto_retry_end', success: true }),
    JSON.stringify({ type: 'message_end', message: { role: 'user', content: 'x' } }),
  ].join('\n')
  const recovered = createCliStreamDecoder('oh-my-pi')
  recovered.push(retryLines)
  recovered.end()
  assert.equal(recovered.text(), '恢复')
  assert.equal(recovered.errorText(), '')

  const failed = createCliStreamDecoder('pi')
  failed.push([
    JSON.stringify({ type: 'message_start', message: { role: 'assistant', content: [] } }),
    JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '半截' } }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '半截' }], stopReason: 'error', errorMessage: 'boom' } }),
  ].join('\n'))
  failed.end()
  assert.equal(failed.text(), '')
  assert.equal(failed.errorText(), 'boom')
})

test('Pi/OMP 思考档与模型显示：--thinking 七档；provider/model 拆出子来源', () => {
  for (const agent of ['pi', 'oh-my-pi'] as const) {
    const cap = reasoningCapability('CLI', 'default', agent)
    assert.equal(cap.status, 'supported')
    assert.equal(cap.provider, agent)
    assert.deepEqual(cap.params, ['--thinking'])
    assert.deepEqual(cap.options.map((o) => o.id), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    assert.deepEqual(cap.options.find((o) => o.id === 'high')!.fields, { '--thinking': 'high' })
  }
  const config = {
    id: '0192a0b1c2d3e4f50617283940a5b6c7',
    name: 'Pi CLI',
    baseUrl: 'Pi CLI',
    models: ['magpie/opencode-go/deepseek-v4.1-flash'],
    defaultModel: 'magpie/opencode-go/deepseek-v4.1-flash',
    agent: 'pi' as const,
  }
  const ai: AiPrefs = { configs: [config], authMode: 'ask' }
  const [choice] = assistantModelChoices(ai)
  assert.equal(choice!.providerName, 'Pi CLI')
  assert.equal(choice!.subProvider, 'magpie')
  assert.equal(choice!.modelName, 'opencode-go/deepseek-v4.1-flash')
})
