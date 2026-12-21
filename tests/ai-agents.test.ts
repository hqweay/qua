import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_MCP_UNAVAILABLE_NOTE,
  agentChatArgs,
  agentConfigId,
  agentLoginArgs,
  agentDetectionUsable,
  detectAgent,
  detectAgents,
  dshMcpPatch,
  loginAgent,
  normalizeCliModel,
  parseClaudeSettings,
  parseClaudeStatus,
  parseCliChatOutput,
  parseCodexAuth,
  parseCodexConfig,
  parseDshCredentials,
  parseDshSettings,
  parseOpenCodeApiModels,
  parseOpenCodeAuth,
  parseOpenCodeConfig,
  reduceAgentAction,
  runAgentChat,
  sanitizeAgentDetection,
  sanitizeAgentDetections,
  sanitizeAgentLoginResult,
  syncAgentConfigs,
  CLI_AGENTS,
  CLI_CHAT_TIMEOUT_MS,
  type AgentDetection,
  type AgentHostOps,
  type AgentRunOptions,
  type AgentRunResult,
  type AgentActionState,
} from '../src/core/ai/agents.ts'
import { isAiConfigId, isCliAgentId, normalizeAiPrefs, type AiPrefs } from '../src/core/ai/config.ts'
import type { AiRunStats } from '../src/core/ai/provider.ts'

type FakeRun = (file: string, args: readonly string[], opts: AgentRunOptions) => Promise<AgentRunResult> | AgentRunResult

interface FakeOptions {
  files?: Record<string, string>
  execs?: Record<string, string | undefined>
  runs?: FakeRun
  opens?: (id: string, file: string, args: readonly string[]) => Promise<{ ok: boolean; reason?: 'open-terminal-failed' }>
  env?: Record<string, string | undefined>
  home?: string
  writeTempFile?: (content: string, prefix?: string) => string
}

const CLAUDE_DISALLOWED = [
  'WebSearch', 'WebFetch', 'Bash', 'PowerShell', 'REPL', 'Read', 'Write', 'Edit', 'MultiEdit',
  'NotebookEdit', 'Glob', 'Grep', 'LS', 'Task', 'TodoWrite', 'AskUserQuestion', 'Skill',
]
const claudeArgs = (...extra: string[]): string[] => [
  '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--tools', '', '--disallowedTools', ...CLAUDE_DISALLOWED, ...extra,
]
const codexWebDisabled = ['-c', 'web_search=disabled']
const opencodeRun = (...extra: string[]): string[] => [
  'run', '--standalone', '--auto', '--format', 'json', '--thinking', ...extra,
]

interface TempLogEntry {
  op: 'write' | 'remove'
  path?: string
  content?: string
  prefix?: string
}

function makeOps(o: FakeOptions = {}) {
  const files = new Map(Object.entries(o.files ?? {}))
  const execs = new Map(Object.entries(o.execs ?? {}))
  const runLog: { file: string; args: readonly string[]; opts: AgentRunOptions }[] = []
  const openLog: { id: string; file: string; args: readonly string[] }[] = []
  const tempLog: TempLogEntry[] = []
  const workLog: { op: 'create' | 'remove'; path: string }[] = []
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
      if (args[0] === 'auth' && args[1] === 'status') {
        return { ok: true, code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' }), stderr: '' }
      }
      if (args[0] === 'models') return { ok: false, code: 1, stdout: '', stderr: '' }
      return { ok: true, code: 0, stdout: 'ok\n', stderr: '' }
    },
    writeTempFile: (content, prefix) => {
      if (o.writeTempFile) return o.writeTempFile(content, prefix)
      tempSeq += 1
      const claude = prefix === 'qua-claude-mcp'
      const path = `/tmp/qua-${claude ? 'claude' : 'dsh'}-mcp-${tempSeq}.${claude ? 'json' : 'yml'}`
      tempLog.push({ op: 'write', path, content, ...(prefix !== undefined ? { prefix } : {}) })
      return path
    },
    removeTempFile: (path) => {
      tempLog.push({ op: 'remove', path })
    },
    createTempDir: () => {
      workSeq += 1
      const path = `/tmp/qua-agent-work-${workSeq}`
      workLog.push({ op: 'create', path })
      return path
    },
    removeTempDir: (path) => {
      workLog.push({ op: 'remove', path })
    },
    openTerminal: async (id, file, args) => {
      openLog.push({ id, file, args })
      if (o.opens) return o.opens(id, file, args)
      return { ok: true }
    },
  }
  return { ops, runLog, openLog, tempLog, workLog, files }
}

const usable = (id: AgentDetection['id'], models: string[] = ['m1']): AgentDetection => ({
  id,
  install: 'ready',
  command: id === 'deepseek-harness' ? 'dsh' : id,
  version: '1.0.0',
  login: 'logged-in',
  models,
  configFound: true,
})

test('解析：Codex/Claude/OpenCode/DSH 只出状态与模型名，不保留密钥原文', () => {
  const SECRET = 'sk-super-secret-token-12345'
  const codexAuth = parseCodexAuth(JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: { access_token: SECRET, id_token: SECRET, refresh_token: SECRET },
  }))
  assert.deepEqual(codexAuth, { loggedIn: true, method: 'chatgpt' })
  assert.equal(JSON.stringify(codexAuth).includes(SECRET), false)
  assert.deepEqual(parseCodexAuth(JSON.stringify({ OPENAI_API_KEY: SECRET })), { loggedIn: true, method: 'api-key' })
  assert.deepEqual(parseCodexAuth(JSON.stringify({ tokens: {} })), { loggedIn: false })
  assert.deepEqual(parseCodexConfig('model = "gpt-6.3-astra"\n[something]\nmodel = "nested"\n'), { model: 'gpt-6.3-astra' })
  assert.deepEqual(parseCodexConfig('model = "bad model"\n'), {})

  const claude = parseClaudeStatus(JSON.stringify({ loggedIn: true, authMethod: 'oauth_token', configDirectory: '/secret/path' }))
  assert.deepEqual(claude, { loggedIn: true, method: 'oauth' })
  assert.deepEqual(parseClaudeStatus('not json'), { loggedIn: false })
  const claudeModels = parseClaudeSettings(JSON.stringify({
    model: 'opus',
    env: { ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-x' },
  }))
  assert.deepEqual(claudeModels.models, ['opus', 'claude-sonnet-x'])
  assert.equal(JSON.stringify(claudeModels).includes(SECRET), false)

  const ocAuth = parseOpenCodeAuth(JSON.stringify({
    openai: { type: 'oauth', access: SECRET, refresh: SECRET },
    deepseek: { type: 'api', key: SECRET },
    empty: {},
  }))
  assert.deepEqual(ocAuth, { loggedIn: true, providerCount: 2 })
  assert.equal(JSON.stringify(ocAuth).includes(SECRET), false)
  assert.deepEqual(parseOpenCodeAuth('{}'), { loggedIn: false, providerCount: 0 })
  const ocCfg = parseOpenCodeConfig(JSON.stringify({
    model: 'deepseek/deepseek-v4',
    provider: { A: { models: { 'gpt-5': {} } } },
    providers: { B: { models: { 'claude-x': {} } } },
  }))
  assert.deepEqual(ocCfg.models, ['deepseek/deepseek-v4', 'gpt-5', 'claude-x'])
  assert.deepEqual(parseOpenCodeConfig('nope'), { models: [] })

  const dsh = parseDshCredentials(`version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${SECRET}\n`)
  assert.deepEqual(dsh, { loggedIn: true })
  assert.equal(JSON.stringify(dsh).includes(SECRET), false)
  assert.deepEqual(parseDshCredentials('version: 1\nrefs: {}\n'), { loggedIn: false })
  assert.deepEqual(parseDshCredentials(`records:\n  - kind: grant\n    secret: ${SECRET}\n`), { loggedIn: true })
  assert.deepEqual(parseDshSettings(`agent-default-model:\n  provider: deepseek-official\n  model: deepseek-v4-flash\n`), { model: 'deepseek-v4-flash' })
  assert.deepEqual(parseDshSettings('nope'), {})
})

test('检测：Codex 读取版本、官方配置与登录态；缺配置/未登录不假可用', async () => {
  const SECRET = 'sk-secret-codex-token'
  const { ops } = makeOps({
    execs: { codex: '/opt/codex.js' },
    files: {
      '/home/u/.codex/auth.json': JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: SECRET } }),
      '/home/u/.codex/config.toml': 'model = "gpt-6.3-astra"\n',
    },
  })
  const det = await detectAgent('codex', undefined, ops)
  assert.equal(det.install, 'ready')
  assert.equal(det.version, 'tool 1.2.3')
  assert.equal(det.login, 'logged-in')
  assert.equal(det.loginMethod, 'chatgpt')
  assert.deepEqual(det.models, ['gpt-6.3-astra'])
  assert.equal(det.configFound, true)
  assert.equal(JSON.stringify(det).includes(SECRET), false)
  assert.equal(agentDetectionUsable(det), true)

  const loggedOut = await detectAgent('codex', undefined, makeOps({ execs: { codex: '/opt/codex.js' }, files: { '/home/u/.codex/auth.json': '{}' } }).ops)
  assert.equal(loggedOut.login, 'logged-out')
  assert.equal(agentDetectionUsable(loggedOut), false)
  const missing = await detectAgent('codex', undefined, makeOps().ops)
  assert.equal(missing.install, 'missing')
  assert.equal(missing.login, 'unknown')
  assert.equal(agentDetectionUsable(missing), false)
})

test('检测：Claude/OpenCode/DeepSeek Harness 真实配置解析与自定义路径；错误码封闭', async () => {
  const SECRET = 'sk-secret-other'
  const { ops } = makeOps({
    execs: { claude: '/opt/claude', opencode: '/opt/opencode', 'deepseek-harness': '/opt/dsh' },
    files: {
      '/home/u/.claude/settings.json': JSON.stringify({ model: 'opus', env: { ANTHROPIC_AUTH_TOKEN: SECRET } }),
      '/home/u/.config/opencode/opencode.json': JSON.stringify({ model: 'deepseek/deepseek-v4', provider: { A: { models: { 'gpt-5': {} } } } }),
      '/home/u/.local/share/opencode/auth.json': JSON.stringify({ deepseek: { type: 'api', key: SECRET } }),
      '/home/u/.dsh/.credentials.yaml': `version: 1\nrefs:\n  DEEPSEEK_API_KEY: ${SECRET}\n`,
      '/home/u/.dsh/settings.yaml.imported': 'agent-default-model:\n  model: deepseek-v4-flash\n',
    },
  })
  const [, claude, opencode, dsh] = await detectAgents(undefined, ops)
  assert.equal(claude!.login, 'logged-in')
  assert.equal(claude!.models[0], 'opus')
  assert.ok(claude!.models.includes('claude-opus-4-6'))
  assert.equal(claude!.loginMethod, 'oauth')
  assert.equal(opencode!.login, 'logged-in')
  assert.deepEqual(opencode!.models, ['deepseek/deepseek-v4', 'gpt-5'])
  assert.equal(dsh!.login, 'logged-in')
  assert.equal(dsh!.loginMethod, 'browser')
  assert.deepEqual(dsh!.models, ['deepseek-official/deepseek-v4-flash'])
  const json = JSON.stringify([claude, opencode, dsh])
  assert.equal(json.includes(SECRET), false)
  assert.equal(json.includes('/secret'), false)

  const viaOverride = await detectAgent('opencode', { command: '/custom/opencode' }, makeOps({
    execs: { opencode: '/custom/opencode' },
    files: { '/home/u/.config/opencode/opencode.json': '{"model":"x/y"}' },
  }).ops)
  assert.equal(viaOverride.path, '/custom/opencode')
  assert.equal(viaOverride.command, '/custom/opencode')
  assert.deepEqual(viaOverride.models, ['x/y'])

  const timeout = await detectAgent('codex', undefined, makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }),
  }).ops)
  assert.equal(timeout.install, 'error')
  assert.equal(timeout.error, 'timeout')
  assert.equal(timeout.login, 'unknown')

  const badStatus = await detectAgent('claude', undefined, makeOps({
    execs: { claude: '/opt/claude' },
    runs: (_f, args) => args[0] === '--version'
      ? { ok: true, code: 0, stdout: '1.0.0', stderr: '' }
      : { ok: true, code: 0, stdout: 'oops', stderr: `token ${SECRET}` },
  }).ops)
  assert.equal(badStatus.install, 'ready')
  assert.equal(badStatus.login, 'error')
  assert.equal(badStatus.error, 'bad-output')
  assert.equal(JSON.stringify(badStatus).includes(SECRET), false)
})

test('消毒：渲染层桥返回的未知字段/秘密/非法模型被剔除', () => {
  const raw = {
    ...usable('codex', ['gpt-5', 'bad model', 'also;bad']),
    secret: 'LEAK_ME',
    token: 'LEAK_ME',
    version: 'ok\nLEAK_ME',
    path: '/x\u0000y',
  }
  const cleaned = sanitizeAgentDetection(raw)!
  assert.equal(cleaned.id, 'codex')
  assert.deepEqual(cleaned.models, ['gpt-5'])
  assert.equal(cleaned.version, undefined)
  assert.equal(cleaned.path, undefined)
  assert.equal(JSON.stringify(cleaned).includes('LEAK_ME'), false)
  assert.equal('secret' in cleaned, false)
  assert.equal('token' in cleaned, false)
  assert.equal(sanitizeAgentDetection({ id: 'unknown' }), null)
  assert.deepEqual(sanitizeAgentDetections([cleaned, cleaned, null]), [cleaned])
  assert.deepEqual(sanitizeAgentLoginResult({ ok: true, state: 'waiting' }), { ok: true, state: 'waiting' })
  assert.deepEqual(sanitizeAgentLoginResult({ ok: false, state: 'not-installed', reason: 'not-installed' }), {
    ok: false,
    state: 'not-installed',
    reason: 'not-installed',
  })
  assert.deepEqual(sanitizeAgentLoginResult({ ok: true, state: 'bogus', reason: 'secret' }), {
    ok: false,
    state: 'failed',
  })
  assert.deepEqual(sanitizeAgentLoginResult(null), { ok: false, state: 'failed', reason: 'login-failed' })
})

test('登录：固定 argv 打开官方流程；未安装/打开失败/成功状态封闭可重试', async () => {
  const { ops, openLog } = makeOps({
    execs: {
      codex: '/opt/codex',
      claude: '/opt/claude',
      opencode: '/opt/opencode',
      'deepseek-harness': '/opt/dsh',
      pi: '/opt/pi',
      'oh-my-pi': '/opt/omp',
    },
  })
  for (const def of CLI_AGENTS) {
    const res = await loginAgent(def.id, undefined, ops)
    assert.deepEqual(res, { ok: true, state: 'waiting' })
  }
  assert.deepEqual(openLog.map((l) => l.args), [['login'], ['auth', 'login'], ['auth', 'login'], ['web'], [], ['login']])
  assert.deepEqual(agentLoginArgs('codex'), ['login'])

  const missing = await loginAgent('codex', undefined, makeOps().ops)
  assert.deepEqual(missing, { ok: false, state: 'not-installed', reason: 'not-installed' })

  const failedOpen = await loginAgent('claude', undefined, makeOps({
    execs: { claude: '/opt/claude' },
    opens: async () => ({ ok: false, reason: 'open-terminal-failed' }),
  }).ops)
  assert.deepEqual(failedOpen, { ok: false, state: 'failed', reason: 'open-terminal-failed' })
})

test('状态机：登录中→等待→检测成功/失败，检测重试不伪造成功', () => {
  let s: AgentActionState = { phase: 'idle' }
  s = reduceAgentAction(s, { type: 'login-start' })
  assert.deepEqual(s, { phase: 'starting' })
  s = reduceAgentAction(s, { type: 'login-result', result: { ok: true, state: 'waiting' } })
  assert.deepEqual(s, { phase: 'waiting' })
  // 等待期间自动重检仍未登录：保持等待提示
  s = reduceAgentAction(s, { type: 'detection', detection: { ...usable('codex'), login: 'logged-out' } })
  assert.deepEqual(s, { phase: 'waiting' })
  s = reduceAgentAction(s, { type: 'detection', detection: usable('codex') })
  assert.deepEqual(s, { phase: 'success' })
  // 登出后检测到不可用：回到空闲
  s = reduceAgentAction(s, { type: 'detection', detection: { ...usable('codex'), login: 'logged-out' } })
  assert.deepEqual(s, { phase: 'idle' })

  let fail: AgentActionState = reduceAgentAction({ phase: 'idle' }, { type: 'login-start' })
  fail = reduceAgentAction(fail, { type: 'login-result', result: { ok: false, state: 'failed', reason: 'open-terminal-failed' } })
  assert.deepEqual(fail, { phase: 'failed', reason: 'open-terminal-failed' })
  fail = reduceAgentAction(fail, { type: 'detect-start' })
  assert.deepEqual(fail, { phase: 'checking' })
  fail = reduceAgentAction(fail, {
    type: 'detection',
    detection: { ...usable('codex'), install: 'error', login: 'unknown', error: 'timeout' },
  })
  assert.deepEqual(fail, { phase: 'failed', reason: 'timeout' })
  assert.deepEqual(reduceAgentAction(fail, { type: 'reset' }), { phase: 'idle' })
})

test('同步：只有已安装且已登录的 Agent 才成为可选模型配置；旧落盘 Agent 配置不信任', () => {
  const http = {
    id: '0192a0b1c2d3e4f50617283940a5b6c7',
    name: 'HTTP',
    baseUrl: 'https://api.example.test',
    models: ['m1'],
    defaultModel: 'm1',
  }
  const base: AiPrefs = {
    configs: [http],
    authMode: 'ask',
    defaultModel: { configId: http.id, model: 'm1' },
    recipeModels: { r1: { configId: http.id } },
    cliAgents: { codex: { command: '/custom/codex' } },
  }
  const none = syncAgentConfigs(base, [
    { ...usable('codex'), login: 'logged-out' },
    { ...usable('claude'), install: 'missing', login: 'unknown' },
    { ...usable('opencode'), install: 'error', login: 'error', error: 'timeout' },
  ])
  assert.deepEqual(none.configs, [http], '未登录/未安装不生成可用配置')
  assert.deepEqual(none.cliAgents, { codex: { command: '/custom/codex' } })

  const synced = syncAgentConfigs(base, [
    usable('codex', ['gpt-6.3-astra']),
    { ...usable('claude', []), models: [] },
    usable('opencode', ['deepseek/deepseek-v4']),
  ])
  assert.equal(synced.configs.length, 4)
  const codex = synced.configs.find((c) => c.agent === 'codex')!
  assert.equal(codex.id, agentConfigId('codex'))
  assert.equal(isAiConfigId(codex.id), true)
  assert.equal(codex.name, 'Codex')
  assert.deepEqual(codex.models, ['gpt-6.3-astra'])
  assert.equal(codex.defaultModel, 'gpt-6.3-astra')
  assert.equal(isCliAgentId(codex.agent), true)
  assert.deepEqual(synced.configs.find((c) => c.agent === 'claude')!.models, ['default'])
  assert.deepEqual(synced.defaultModel, base.defaultModel)
  assert.deepEqual(synced.recipeModels, base.recipeModels)
  assert.deepEqual(synced.cliAgents, base.cliAgents)

  // 重检保持用户选的模型，已删除的模型回落到首个
  const withPick = { ...synced, defaultModel: { configId: codex.id, model: 'gpt-6.3-astra' } }
  const kept = syncAgentConfigs(withPick, [usable('codex', ['gpt-6.3-astra', 'other'])])
  assert.equal(kept.configs.find((c) => c.agent === 'codex')!.defaultModel, 'gpt-6.3-astra')
  const dropped = syncAgentConfigs(withPick, [usable('codex', ['other'])])
  assert.equal(dropped.configs.find((c) => c.agent === 'codex')!.defaultModel, 'other')

  // 落盘归一不信任旧 agent 配置（避免未登录也显示假可用），但保留手动命令
  const loaded = normalizeAiPrefs({
    configs: [http, codex],
    authMode: 'ask',
    cliAgents: { codex: { command: '  /custom/codex  ' }, nope: { command: 'x' }, claude: { command: '' } },
  })
  assert.deepEqual(loaded.configs, [http])
  assert.deepEqual(loaded.cliAgents, { codex: { command: '/custom/codex' } })
})

test('对话后端：固定参数、模型 token 白名单、提示不拼 shell、错误分类不泄原文', async () => {
  assert.equal(normalizeCliModel('default'), 'default')
  assert.equal(normalizeCliModel('gpt-6.3-astra'), 'gpt-6.3-astra')
  assert.equal(normalizeCliModel('deepseek/deepseek-v4#fast'), 'deepseek/deepseek-v4#fast')
  assert.equal(normalizeCliModel('-bad'), null)
  assert.equal(normalizeCliModel('x; rm -rf /'), null)
  assert.equal(normalizeCliModel('a\nb'), null)

  const codex = agentChatArgs('codex', 'gpt-6.3-astra')
  assert.ok(codex && codex.promptViaStdin)
  assert.deepEqual(codex!.args, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', ...codexWebDisabled, '--model', 'gpt-6.3-astra', '-'])
  assert.deepEqual(agentChatArgs('claude', 'default')!.args, claudeArgs('--strict-mcp-config'))
  assert.equal(agentChatArgs('opencode', 'default')!.promptViaStdin, false)
  assert.equal(agentChatArgs('codex', 'bad model'), null)
  assert.deepEqual(agentChatArgs('deepseek-harness', 'default')!.args, ['--profile', 'headless', '--json'])

  const SECRET = 'sk-never-echo-this'
  let seen: { file: string; args: readonly string[]; opts: AgentRunOptions } | null = null
  let nextResult: AgentRunResult = { ok: true, code: 0, stdout: '  answer  \n', stderr: '' }
  const { ops } = makeOps({
    execs: { codex: '/opt/codex', claude: '/opt/claude', opencode: '/opt/opencode', 'deepseek-harness': '/opt/dsh' },
    runs: (file, args, opts) => {
      seen = { file, args, opts }
      return nextResult
    },
  })
  const ok = await runAgentChat({ agent: 'codex', model: 'gpt-5', system: 'SYS', user: 'USER' }, ops)
  assert.deepEqual(ok, { ok: true, text: 'answer' })
  assert.ok(seen && seen.file === '/opt/codex' && seen.opts.input === 'USER', 'Codex 用户输入只含原文')
  assert.ok(seen!.args.join('\n').includes('developer_instructions='), 'Codex 系统提示走 developer_instructions')
  assert.ok(seen!.args.some(arg => arg.includes('SYS')))
  assert.equal(seen!.opts.timeoutMs, CLI_CHAT_TIMEOUT_MS)
  assert.ok(CLI_CHAT_TIMEOUT_MS > 180_000, 'CLI 对话不再受旧 180 秒总时限截断')

  const opencode = await runAgentChat({ agent: 'opencode', model: 'default', user: 'hello' }, ops)
  assert.deepEqual(opencode, { ok: true, text: 'answer' })
  assert.equal(seen!.args.includes('hello'), true)
  assert.equal(seen!.opts.input, undefined)

  const badModel = await runAgentChat({ agent: 'codex', model: 'x;bad', user: 'hi' }, ops)
  assert.deepEqual(badModel, { ok: false, reason: 'bad-args' })

  nextResult = { ok: false, code: 1, stdout: '', stderr: `401 ${SECRET}` }
  const authFail = await runAgentChat({ agent: 'claude', model: 'opus', user: 'hi' }, ops)
  assert.deepEqual(authFail, { ok: false, reason: 'auth' })
  assert.equal(JSON.stringify(authFail).includes(SECRET), false)

  nextResult = { ok: false, code: 2, stdout: '', stderr: 'unknown model foo' }
  assert.deepEqual(await runAgentChat({ agent: 'claude', model: 'opus', user: 'hi' }, ops), { ok: false, reason: 'bad-model' })

  nextResult = { ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }
  assert.deepEqual(await runAgentChat({ agent: 'claude', model: 'opus', user: 'hi' }, ops), { ok: false, reason: 'timeout' })

  nextResult = { ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }
  assert.deepEqual(await runAgentChat({ agent: 'claude', model: 'opus', user: 'hi' }, ops), { ok: false, reason: 'no-config' })

  nextResult = { ok: true, code: 0, stdout: '   ', stderr: '' }
  assert.deepEqual(await runAgentChat({ agent: 'deepseek-harness', model: 'default', user: 'hi' }, ops), { ok: false, reason: 'bad-response' })

  const missing = await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, makeOps().ops)
  assert.deepEqual(missing, { ok: false, reason: 'no-config' })

  const controller = new AbortController()
  controller.abort()
  const aborted = await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi', signal: controller.signal }, ops)
  assert.deepEqual(aborted, { ok: false, reason: 'cancelled' })
})

test('CLI 失败分类：参数/配置/工具输出里的 timeout 不误判为聊天超时，瞬时连接错误优先', async () => {
  const run = async (agent: 'codex' | 'claude' | 'opencode' | 'deepseek-harness', result: AgentRunResult) => {
    const { ops } = makeOps({
      execs: { codex: '/opt/codex', claude: '/opt/claude', opencode: '/opt/opencode', 'deepseek-harness': '/opt/dsh' },
      runs: () => result,
    })
    return await runAgentChat({ agent, model: 'gpt-5', user: 'hi' }, ops)
  }
  assert.deepEqual(await run('claude', { ok: false, code: 1, stdout: '', stderr: 'warning MCP timeout=180; unknown option --xyz' }), {
    ok: false, reason: 'bad-args',
  })
  assert.deepEqual(await run('claude', { ok: false, code: 1, stdout: '', stderr: 'warning MCP timeout=180' }), {
    ok: false, reason: 'bad-response',
  })
  assert.deepEqual(await run('claude', { ok: false, code: 1, stdout: '', stderr: 'invalid option: --timeout-ms' }), {
    ok: false, reason: 'bad-args',
  })
  assert.deepEqual(await run('deepseek-harness', {
    ok: true, code: 0, stdout: JSON.stringify({ type: 'tool_result', output: 'invoke-timeout' }) + '\n', stderr: '',
  }), { ok: false, reason: 'bad-response' })
  assert.deepEqual(await run('opencode', {
    ok: true, code: 0, stdout: JSON.stringify({ type: 'retry', message: 'timeout' }) + '\n', stderr: '',
  }), { ok: false, reason: 'bad-response' })
  assert.deepEqual(await run('codex', {
    ok: false, code: 1,
    stdout: JSON.stringify({ type: 'turn.failed', error: { message: 'unknown option: --foo' } }) + '\n',
    stderr: 'timed out',
  }), { ok: false, reason: 'bad-args' })
  assert.deepEqual(await run('codex', { ok: false, code: 1, stdout: '', stderr: 'stream disconnected: read timeout' }), {
    ok: false, reason: 'connection-interrupted',
  })
  assert.deepEqual(await run('codex', { ok: false, code: 1, stdout: '', stderr: 'operation timed out' }), {
    ok: false, reason: 'timeout',
  })
})

test('CLI 回复解析：Codex JSONL、Claude JSON 包装、DSH NDJSON、ANSI 清理与纯文本回退', async () => {
  assert.equal(parseCliChatOutput('codex', [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"first"}}',
    '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"final codex"}}',
    '{"type":"turn.completed"}',
  ].join('\n')), 'final codex')
  assert.equal(parseCliChatOutput('codex', '\u001b[32mplain codex\u001b[0m\n'), 'plain codex')
  assert.equal(parseCliChatOutput('claude', JSON.stringify({ type: 'result', subtype: 'success', result: 'claude wrapped' })), 'claude wrapped')
  assert.equal(parseCliChatOutput('claude', '\u001b[1mclaude plain\u001b[0m\n'), 'claude plain')
  assert.equal(parseCliChatOutput('claude', '{"answer":"not a wrapper"}'), '{"answer":"not a wrapper"}')
  assert.equal(parseCliChatOutput('deepseek-harness', [
    '{"type":"session","sessionId":"s1"}',
    '{"type":"final","text":"dsh final"}',
  ].join('\n')), 'dsh final')
  assert.equal(parseCliChatOutput('deepseek-harness', '\u001b[36mdsh plain\u001b[0m\n'), 'dsh plain')
  assert.equal(parseCliChatOutput('opencode', '\u001b[2mopencode plain\u001b[0m\n'), 'opencode plain')

  const toolEvents = [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"item.completed","item":{"id":"m1","type":"mcp_tool_call","server":"qua","tool":"qua_update","result":{"content":[{"type":"text","text":"{\\"ok\\":true,\\"secret\\":\\"TOOL_ONLY\\"}"}]}}}',
    '{"type":"turn.completed"}',
  ].join('\n')
  assert.equal(parseCliChatOutput('codex', toolEvents), '', '只有工具事件时不能把工具 JSON 当回答')
  assert.equal(parseCliChatOutput('codex', [
    toolEvents,
    '{"type":"item.completed","item":{"id":"a1","type":"agent_message","text":"改好了"}}',
  ].join('\n')), '改好了')
  assert.equal(parseCliChatOutput('deepseek-harness', '{"type":"tool_result","output":"TOOL_ONLY"}\n'), '')
  assert.equal(parseCliChatOutput('claude', JSON.stringify({ type: 'tool_result', content: 'TOOL_ONLY' })), '')
  const toolOnly = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: true, code: 0, stdout: toolEvents + '\n', stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, toolOnly.ops), {
    ok: false, reason: 'bad-response',
  })

  const { ops } = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: true, code: 0, stdout: '{"type":"item.completed","item":{"type":"agent_message","text":"wrapped answer"}}\n', stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, ops), { ok: true, text: 'wrapped answer' })

  const failures = makeOps({
    execs: { codex: '/opt/codex', 'deepseek-harness': '/opt/dsh' },
    runs: () => ({ ok: false, code: 1, stdout: '', stderr: 'dsh: MISSING_CREDENTIAL: no API key for provider' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'deepseek-harness', model: 'default', user: 'hi' }, failures.ops), {
    ok: false, reason: 'auth',
  })
})

test('模型发现：Codex 缓存/命令、Claude 版本目录、OpenCode 全量命令、DSH 安装目录目录项', async () => {
  const codexCache = JSON.stringify({
    fetched_at: '2026-12-18T04:27:26.318871Z',
    models: [
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', priority: 1 },
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 2 },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 3 },
    ],
  })
  const codex = await detectAgent('codex', undefined, makeOps({
    execs: { codex: '/opt/codex' },
    files: {
      '/home/u/.codex/auth.json': JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 't' } }),
      '/home/u/.codex/config.toml': 'model = "gpt-6.2-sol"\n',
      '/home/u/.codex/models_cache.json': codexCache,
    },
  }).ops)
  assert.deepEqual(codex.models, ['gpt-6.2-sol', 'gpt-6.3-astra'], '配置里的默认模型优先，缓存列出完整可用目录')
  assert.equal(codex.defaultModel, 'gpt-6.2-sol')

  const codexRunLog: string[][] = []
  const codexFallback = await detectAgent('codex', undefined, makeOps({
    execs: { codex: '/opt/codex' },
    files: {
      '/home/u/.codex/auth.json': JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 't' } }),
      '/home/u/.codex/config.toml': 'model = "gpt-6.3-astra"\n',
    },
    runs: (_f, args) => {
      codexRunLog.push([...args])
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'codex-cli 0.178.0', stderr: '' }
      if (args[0] === 'debug' && args[1] === 'models') {
        return { ok: true, code: 0, stdout: JSON.stringify({ models: [
          { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
          { slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', visibility: 'list' },
        ] }), stderr: '' }
      }
      return { ok: true, code: 0, stdout: 'ok', stderr: '' }
    },
  }).ops)
  assert.ok(codexRunLog.some((args) => args[0] === 'debug' && args[1] === 'models'), '无缓存时用官方只读模型命令回退')
  assert.deepEqual(codexFallback.models, ['gpt-6.3-astra', 'gpt-6.1-terra'])

  const claude = await detectAgent('claude', undefined, makeOps({
    execs: { claude: '/opt/claude' },
    files: {
      '/home/u/.claude/settings.json': JSON.stringify({
        model: 'opus',
        env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'aws-quick/smart[1m]', ANTHROPIC_AUTH_TOKEN: 'secret' },
      }),
    },
    runs: (_f, args) => {
      if (args[0] === '--version') return { ok: true, code: 0, stdout: '2.1.278 (Claude Code)', stderr: '' }
      if (args[0] === 'auth' && args[1] === 'status') {
        return { ok: true, code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' }), stderr: '' }
      }
      return { ok: true, code: 0, stdout: 'ok', stderr: '' }
    },
  }).ops)
  assert.ok(claude.models.includes('opus'))
  assert.ok(claude.models.includes('aws-quick/smart[1m]'))
  assert.ok(claude.models.includes('claude-opus-4-6'))
  assert.ok(claude.models.includes('claude-sonnet-4-6'))
  assert.equal(claude.models.includes('claude-opus-5-5'), false, '比已安装版本新的目录项不冒充可用')
  assert.equal(claude.defaultModel, 'opus')
  assert.equal(JSON.stringify(claude).includes('secret'), false)

  const manyModels = Array.from({ length: 120 }, (_, i) => `prov${i % 7}/model-${i}`)
  const opencode = await detectAgent('opencode', undefined, makeOps({
    execs: { opencode: '/opt/opencode' },
    files: {
      '/home/u/.config/opencode/opencode.json': JSON.stringify({ model: 'prov3/model-3' }),
      '/home/u/.local/share/opencode/auth.json': JSON.stringify({ deepseek: { type: 'api', key: 'secret' } }),
    },
    runs: (_f, args) => {
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'opencode v2.6.3', stderr: '' }
      if (args[0] === 'models') return { ok: true, code: 0, stdout: manyModels.join('\n') + '\n', stderr: '' }
      return { ok: true, code: 0, stdout: 'ok', stderr: '' }
    },
  }).ops)
  assert.equal(opencode.models.length, 120, '不截断在旧的 64 个上限')
  assert.equal(opencode.models[0], 'prov3/model-3')
  assert.equal(opencode.defaultModel, 'prov3/model-3')
  assert.equal(new Set(opencode.models).size, opencode.models.length)

  const opencodeFallback = await detectAgent('opencode', undefined, makeOps({
    execs: { opencode: '/opt/opencode' },
    files: {
      '/home/u/.config/opencode/opencode.json': JSON.stringify({ model: 'deepseek/deepseek-v4', provider: { A: { models: { 'gpt-5': {} } } } }),
      '/home/u/.local/share/opencode/auth.json': JSON.stringify({ deepseek: { type: 'api', key: 'k' } }),
    },
    runs: (_f, args) => args[0] === 'models'
      ? { ok: false, code: 1, stdout: '', stderr: 'failed' }
      : { ok: true, code: 0, stdout: 'opencode v2.6.3', stderr: '' },
  }).ops)
  assert.deepEqual(opencodeFallback.models, ['deepseek/deepseek-v4', 'gpt-5'], '模型命令失败时退回官方配置里的模型')

  const dshRoot = '/home/u/npm/node_modules/@deepseek-ai/dsh'
  const dsh = await detectAgent('deepseek-harness', undefined, makeOps({
    execs: { 'deepseek-harness': `${dshRoot}/lib/bin.js` },
    files: {
      '/home/u/.dsh/.credentials.yaml': 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: secret\n',
      '/home/u/.dsh/settings.yaml.imported': 'agent-default-model:\n  provider: deepseek-official\n  model: deepseek-flash\n',
      '/home/u/.dsh/profiles/headless/cordis.patch.yml': [
        '- id: llm-pi-ai',
        '  config:',
        '    providers:',
        '      opencode-go:',
        '        apiKeyEnv: OPENCODE_GO_API_KEY',
        '- id: agent-default-model',
        '  config:',
        '    provider: opencode-go',
        '    model: deepseek-v4.1-flash',
      ].join('\n') + '\n',
      [`${dshRoot}/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js`]:
        'const DEFAULT_MODELS = [{ id: "deepseek-flash", name: "Flash" }, { id: "deepseek-v4-pro", name: "Pro" }];\n',
      [`${dshRoot}/node_modules/@earendil-works/pi-ai/dist/providers/data/opencode-go.json`]:
        JSON.stringify({ 'openai-completions': { 'chat:deepseek-v4.1-flash': { id: 'deepseek-v4.1-flash', type: 'chat' } } }),
    },
  }).ops)
  assert.ok(dsh.models.includes('deepseek-official/deepseek-flash'))
  assert.ok(dsh.models.includes('deepseek-official/deepseek-v4-pro'))
  assert.ok(dsh.models.includes('opencode-go/deepseek-v4.1-flash'))
  assert.equal(dsh.defaultModel, 'opencode-go/deepseek-v4.1-flash')
  assert.equal(JSON.stringify(dsh).includes('secret'), false)

  const sanitized = sanitizeAgentDetection({
    ...usable('opencode'),
    models: Array.from({ length: 80 }, (_, i) => `p/m${i}`),
    defaultModel: 'p/m1',
  })!
  assert.equal(sanitized.models.length, 80)
  assert.equal(sanitized.defaultModel, 'p/m1')
  assert.equal(normalizeCliModel('aws-quick/smart[1m]'), 'aws-quick/smart[1m]')
})

test('OpenCode：API 逐模型变体发现只留安全字段、检测/同步透传，CLI 用 --model#variant 真正传入', async () => {
  const apiPayload = JSON.stringify({
    location: { directory: '/home/u' },
    data: [
      {
        id: 'deepseek-v4.1-flash',
        modelID: 'deepseek-v4.1-flash',
        providerID: 'opencode-go',
        name: 'DeepSeek V4.1 Flash',
        settings: { apiKey: 'SHOULD_NOT_LEAK', baseURL: 'https://x.test' },
        headers: { Authorization: 'Bearer SHOULD_NOT_LEAK' },
        variants: [
          { id: 'none', settings: { reasoningEffort: 'none' } },
          { id: 'low' },
          { id: 'high' },
          { id: 'max' },
        ],
      },
      {
        id: 'custom-model',
        providerID: '9Router',
        variants: { thinking: { disabled: false }, instant: {}, disabledOne: { disabled: true } },
      },
      { id: 'plain-model', providerID: 'opencode', variants: [] },
      { id: '~google/gemini-neon-latest', providerID: 'openrouter', variants: [{ id: 'low' }] },
      { id: 'bad name', providerID: '9Router', variants: [{ id: 'high' }] },
    ],
  })
  const parsed = parseOpenCodeApiModels(`\u001b[32m${apiPayload}\u001b[0m`)
  assert.deepEqual(parsed.models, [
    'opencode-go/deepseek-v4.1-flash',
    '9Router/custom-model',
    'opencode/plain-model',
    'openrouter/~google/gemini-neon-latest',
  ])
  assert.deepEqual(parsed.modelVariants['openrouter/~google/gemini-neon-latest'], ['low'])
  assert.deepEqual(parsed.modelVariants['opencode-go/deepseek-v4.1-flash'], ['none', 'low', 'high', 'max'])
  assert.deepEqual(parsed.modelVariants['9Router/custom-model'], ['thinking', 'instant'])
  assert.deepEqual(parsed.modelVariants['opencode/plain-model'], [], '空 variants 要保留为不支持')
  assert.equal(JSON.stringify(parsed).includes('SHOULD_NOT_LEAK'), false)
  assert.deepEqual(parseOpenCodeApiModels('not json'), { models: [], modelVariants: {} })
  assert.deepEqual(parseOpenCodeApiModels(''), { models: [], modelVariants: {} })

  const apiCalls: string[][] = []
  const detected = await detectAgent('opencode', undefined, makeOps({
    execs: { opencode: '/opt/opencode' },
    files: {
      '/home/u/.local/share/opencode/auth.json': JSON.stringify({ opencode: { type: 'api', key: 'secret' } }),
    },
    runs: (_f, args) => {
      apiCalls.push([...args])
      if (args[0] === '--version') return { ok: true, code: 0, stdout: 'opencode v2.6.3', stderr: '' }
      if (args[0] === 'api' && args[1] === 'GET' && args[2] === '/api/model') {
        return { ok: true, code: 0, stdout: apiPayload, stderr: '' }
      }
      if (args[0] === 'models') return { ok: true, code: 0, stdout: 'fallback/model\n', stderr: '' }
      return { ok: true, code: 0, stdout: 'ok', stderr: '' }
    },
  }).ops)
  assert.ok(apiCalls.some((args) => args[0] === 'api' && args[1] === 'GET' && args[2] === '/api/model'))
  assert.equal(apiCalls.some((args) => args[0] === 'models'), false, 'API 模型列表成功时不再重复调 models')
  assert.deepEqual(detected.models, [
    'opencode-go/deepseek-v4.1-flash',
    '9Router/custom-model',
    'opencode/plain-model',
    'openrouter/~google/gemini-neon-latest',
  ])
  assert.deepEqual(detected.modelVariants?.['opencode-go/deepseek-v4.1-flash'], ['none', 'low', 'high', 'max'])
  assert.deepEqual(detected.modelVariants?.['opencode/plain-model'], [])
  assert.equal(JSON.stringify(detected).includes('SHOULD_NOT_LEAK'), false)

  const sanitized = sanitizeAgentDetection({
    ...detected,
    modelVariants: {
      ...detected.modelVariants,
      'ghost/model': ['high'],
      'opencode/plain-model': ['high', 'bad name', 'high', 'bad#x'],
    },
  })!
  assert.deepEqual(sanitized.modelVariants?.['opencode-go/deepseek-v4.1-flash'], ['none', 'low', 'high', 'max'])
  assert.deepEqual(sanitized.modelVariants?.['opencode/plain-model'], ['high'])
  assert.equal('ghost/model' in (sanitized.modelVariants ?? {}), false)

  const synced = syncAgentConfigs(
    { configs: [], authMode: 'ask' },
    [{ ...detected, login: 'logged-in' },],
  )
  const opencodeCfg = synced.configs.find((c) => c.agent === 'opencode')!
  assert.deepEqual(opencodeCfg.modelVariants?.['opencode-go/deepseek-v4.1-flash'], ['none', 'low', 'high', 'max'])
  assert.deepEqual(opencodeCfg.modelVariants?.['opencode/plain-model'], [])
  assert.equal(opencodeCfg.agent, 'opencode')

  const withReasoning = agentChatArgs('opencode', 'opencode-go/deepseek-v4.1-flash', { reasoning: 'high' })!
  assert.deepEqual(withReasoning.args, opencodeRun('--model', 'opencode-go/deepseek-v4.1-flash#high'))
  assert.ok(withReasoning.env?.OPENCODE_CONFIG_CONTENT.includes('"webfetch":"deny"'))
  assert.deepEqual(agentChatArgs('opencode', 'opencode-go/deepseek-v4.1-flash', { reasoning: 'off' })!.args, opencodeRun(
    '--model', 'opencode-go/deepseek-v4.1-flash#none',
  ))
  assert.deepEqual(agentChatArgs('opencode', '9Router/custom-model', { reasoning: 'variant:thinking' })!.args, opencodeRun(
    '--model', '9Router/custom-model#thinking',
  ))
  assert.deepEqual(agentChatArgs('opencode', 'opencode-go/deepseek-v4.1-flash', { reasoning: 'ultra' })!.args, opencodeRun(
    '--model', 'opencode-go/deepseek-v4.1-flash',
  ), '非法档位不附加 #variant')
  assert.deepEqual(agentChatArgs('opencode', 'default', { reasoning: 'high' })!.args, opencodeRun(), '默认模型无具体 provider/model 时不拼 #variant')

  const withMcp = agentChatArgs('opencode', 'opencode-go/deepseek-v4.1-flash', {
    reasoning: 'max',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'tok' },
  })!
  assert.deepEqual(withMcp.args, opencodeRun('--model', 'opencode-go/deepseek-v4.1-flash#max'))
  assert.ok(withMcp.env?.OPENCODE_CONFIG_CONTENT.includes('"qua"'))
  assert.ok(withMcp.env?.OPENCODE_CONFIG_CONTENT.includes('"websearch":"deny"'))
  assert.equal(withMcp.args.some((a) => a.includes('tok')), false)

  // 配置里的 variants 在 API 不可用时仍是可读来源
  const cfgParsed = parseOpenCodeConfig(JSON.stringify({
    provider: { ModelScope: { models: { 'moonshotai/Kimi-K2.5': { variants: { thinking: {}, instant: {} } } } } },
  }))
  assert.deepEqual(cfgParsed.modelVariants, { 'ModelScope/moonshotai/Kimi-K2.5': ['thinking', 'instant'] })
})

test('DSH 模型与思考映射：通过 --patch 写入 provider/model/reasoningEffort，与 MCP 补丁合并', () => {
  const dsh = agentChatArgs('deepseek-harness', 'opencode-go/deepseek-v4.1-flash', {
    reasoning: 'high',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'tok' },
  })!
  assert.deepEqual(dsh.args, ['--profile', 'headless', '--json'])
  assert.ok(dsh.mcpPatch)
  assert.match(dsh.mcpPatch!, /id: agent-default-model/)
  assert.match(dsh.mcpPatch!, /provider: "opencode-go"/)
  assert.match(dsh.mcpPatch!, /model: "deepseek-v4\.1-flash"/)
  assert.match(dsh.mcpPatch!, /reasoningEffort: high/)
  assert.match(dsh.mcpPatch!, /id: qua-mcp/)
  assert.match(dsh.mcpPatch!, /- id: tool-web\n  disabled: true/)
  assert.match(dsh.mcpPatch!, /- id: tool-bash\n  disabled: true/)
  assert.match(dsh.mcpPatch!, /- id: tool-fs\n  disabled: true/)
  assert.equal(dsh.mcpPatch!.includes('tok'), false)
  assert.deepEqual(agentChatArgs('deepseek-harness', 'opencode-go/deepseek-v4.1-flash')!.args, ['--profile', 'headless', '--json'])
  assert.ok(agentChatArgs('deepseek-harness', 'opencode-go/deepseek-v4.1-flash')!.mcpPatch?.includes('id: agent-default-model'))
  assert.equal(agentChatArgs('deepseek-harness', 'default')!.mcpPatch?.includes('id: credentials'), true)
  assert.match(agentChatArgs('deepseek-harness', 'default')!.mcpPatch ?? '', /disabled: false/)
  assert.ok(agentChatArgs('deepseek-harness', 'opencode-go/deepseek-v4.1-flash')!.mcpPatch?.includes('id: agent-default-model'))
  assert.equal(agentChatArgs('deepseek-harness', 'bad model'), null)
})

test('非登录路径不调用 openTerminal；只有显式登录才打开终端（含超时/失败/取消）', async () => {
  const { ops, openLog } = makeOps({ execs: { codex: '/opt/codex' } })
  await detectAgents(undefined, ops)
  await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, ops)
  const timedOut = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }),
  })
  await detectAgents(undefined, timedOut.ops)
  const aborted = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'aborted' }),
  })
  await detectAgents(undefined, aborted.ops)
  const failing = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'spawn' }),
  })
  await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, failing.ops)
  assert.deepEqual(openLog, [], '检测、失败/超时/取消与普通对话都不得触发终端')
  assert.deepEqual(timedOut.openLog, [])
  assert.deepEqual(aborted.openLog, [])
  assert.deepEqual(failing.openLog, [])
  await loginAgent('codex', undefined, ops)
  assert.equal(openLog.length, 1)
})

test('MCP 注入：Codex/Claude/OpenCode/DSH 每次调用带配置与 token env，token 不进 argv；坏参数不崩溃', () => {
  const url = 'http://127.0.0.1:31415/mcp'
  const token = 'qua-token-secret-123'
  const mcp = { url, token }

  const codex = agentChatArgs('codex', 'gpt-6.3-astra', { mcp })!
  assert.deepEqual(codex.args, [
    'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json',
    ...codexWebDisabled,
    '-c', `mcp_servers.qua.url=${url}`,
    '-c', 'mcp_servers.qua.bearer_token_env_var=QUA_API_TOKEN',
    '-c', 'mcp_servers.qua.tool_timeout_sec=900',
    '--model', 'gpt-6.3-astra', '-',
  ])
  assert.deepEqual(codex.env, { QUA_API_TOKEN: token })
  assert.equal(codex.args.some((a) => a.includes(token)), false)

  const claude = agentChatArgs('claude', 'default', { mcp })!
  assert.deepEqual(claude.args, claudeArgs('--strict-mcp-config', '--allowedTools', 'mcp__qua__*'))
  assert.equal(claude.args.includes('--mcp-config'), false)
  assert.equal(claude.mcpConfig?.prefix, 'qua-claude-mcp')
  const claudeCfg = JSON.parse(claude.mcpConfig?.content ?? '{}') as {
    mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>
  }
  assert.deepEqual(claudeCfg, {
    mcpServers: {
      qua: { type: 'http', url, headers: { Authorization: 'Bearer ${QUA_API_TOKEN}' } },
    },
  })
  assert.equal((claude.mcpConfig?.content ?? '').includes(token), false)
  assert.deepEqual(claude.env, { QUA_API_TOKEN: token })
  assert.equal(claude.args.some((a) => a.includes(token)), false)

  const opencode = agentChatArgs('opencode', 'default', { mcp })!
  assert.deepEqual(opencode.args, opencodeRun())
  assert.equal(opencode.promptViaStdin, false)
  assert.equal(opencode.env?.QUA_API_TOKEN, token)
  const opencodeCfg = JSON.parse(opencode.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as {
    mcp?: unknown
    permission?: Record<string, unknown>
  }
  assert.deepEqual(opencodeCfg.mcp, {
    servers: {
      qua: {
        type: 'remote',
        url,
        headers: { Authorization: 'Bearer {env:QUA_API_TOKEN}' },
        oauth: false,
        disabled: false,
        codemode: false,
      },
    },
  })
  assert.equal(opencodeCfg.permission?.webfetch, 'deny')
  assert.equal(opencodeCfg.permission?.websearch, 'deny')
  assert.equal(opencodeCfg.permission?.shell, 'deny')
  assert.equal(opencodeCfg.permission?.read, 'deny')
  assert.equal(opencodeCfg.permission?.edit, 'deny')
  assert.equal(opencodeCfg.permission?.glob, 'deny')
  assert.equal(opencodeCfg.permission?.grep, 'deny')
  assert.equal((opencode.env?.OPENCODE_CONFIG_CONTENT ?? '').includes(token), false)

  type ParsedOpenCode = {
    theme?: string
    mcp?: { enabled?: boolean; servers?: Record<string, unknown> }
    permission?: Record<string, unknown>
  }
  const existingOpenCode = {
    theme: 'dark',
    permission: { shell: 'allow', read: 'ask' },
    mcp: {
      enabled: false,
      servers: {
        other: { type: 'local', command: ['tool'] },
        qua: { type: 'local', command: ['stale'] },
      },
    },
  }
  const mergedOpenCode = agentChatArgs('opencode', 'default', {
    mcp,
    baseEnv: { OPENCODE_CONFIG_CONTENT: JSON.stringify(existingOpenCode) },
  })!
  const merged = JSON.parse(mergedOpenCode.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as ParsedOpenCode
  assert.equal(merged.theme, 'dark')
  assert.equal(merged.mcp?.enabled, false)
  assert.deepEqual(merged.mcp?.servers?.other, { type: 'local', command: ['tool'] })
  assert.deepEqual(merged.mcp?.servers?.qua, {
    type: 'remote',
    url,
    headers: { Authorization: 'Bearer {env:QUA_API_TOKEN}' },
    oauth: false,
    disabled: false,
    codemode: false,
  })
  assert.equal(merged.permission?.shell, 'deny', '显式 deny 覆盖宿主已有权限')
  assert.equal(merged.permission?.read, 'deny')
  assert.equal(merged.permission?.webfetch, 'deny')
  assert.equal(merged.permission?.websearch, 'deny')
  assert.equal((mergedOpenCode.env?.OPENCODE_CONFIG_CONTENT ?? '').includes(token), false)
  for (const badExisting of ['not json', '[]', '"text"', 'null']) {
    const fallback = agentChatArgs('opencode', 'default', {
      mcp,
      baseEnv: { OPENCODE_CONFIG_CONTENT: badExisting },
    })!
    const parsed = JSON.parse(fallback.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as ParsedOpenCode
    assert.deepEqual(parsed.mcp, {
      servers: {
        qua: {
          type: 'remote',
          url,
          headers: { Authorization: 'Bearer {env:QUA_API_TOKEN}' },
          oauth: false,
          disabled: false,
          codemode: false,
        },
      },
    })
    assert.equal(parsed.permission?.webfetch, 'deny')
    assert.equal(parsed.permission?.shell, 'deny')
  }

  const dsh = agentChatArgs('deepseek-harness', 'default', { mcp })!
  assert.deepEqual(dsh.args, ['--profile', 'headless', '--json'])
  assert.deepEqual(dsh.env, { QUA_API_TOKEN: token })
  assert.ok(dsh.mcpPatch)
  assert.equal(dsh.mcpPatch!.includes(token), false)
  assert.equal(dsh.mcpPatch!.includes(url), true)
  assert.equal(dsh.mcpPatch!.includes("'@deepseek-ai/dsh-mcp-client'"), true)
  assert.equal(dsh.mcpPatch!.includes("Authorization: !!js '`Bearer ${process.env.QUA_API_TOKEN}`'"), true)
  assert.equal(dsh.mcpPatch!.includes('serverName: qua'), true)
  assert.equal(dsh.mcpPatch!.includes('transport: streamable-http'), true)
  assert.equal(dsh.args.some((a) => a.includes(token)), false)
  assert.equal(dshMcpPatch(undefined), null)
  assert.equal(dshMcpPatch({ url: 'javascript:alert(1)', token }), null)
  assert.equal(dshMcpPatch({ url, token: 'bad\ntoken' }), null)

  for (const bad of [
    { url: 'javascript:alert(1)', token },
    { url, token: 'bad\ntoken' },
    { url: 'http://a b/mcp', token: '' },
    { url: 'http://127.0.0.1:31415/"x', token },
  ]) {
    const codexBad = agentChatArgs('codex', 'default', { mcp: bad })!
    assert.deepEqual(codexBad.args, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', ...codexWebDisabled, '-'])
    assert.equal(codexBad.env, undefined)
    assert.deepEqual(agentChatArgs('claude', 'default', { mcp: bad })!.args, claudeArgs('--strict-mcp-config'))
    assert.deepEqual(agentChatArgs('opencode', 'default', { mcp: bad })!.args, opencodeRun())
    const dshBad = agentChatArgs('deepseek-harness', 'default', { mcp: bad })!
    assert.deepEqual(dshBad.args, ['--profile', 'headless', '--json'])
    assert.equal(dshBad.env, undefined)
    assert.equal(dshBad.mcpPatch?.includes('qua-mcp'), false)
    assert.equal(dshBad.mcpPatch?.includes('id: credentials'), true)
  }
})

test('CLI 思考档：能力白名单映射到 Codex -c 与 Claude --effort，未知/不支持档不发送', () => {
  const codex = agentChatArgs('codex', 'default', { reasoning: 'high' })!
  assert.deepEqual(codex.args, [
    'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json',
    ...codexWebDisabled,
    '-c', 'model_reasoning_effort=high', '-',
  ])
  assert.equal(codex.env, undefined)
  assert.ok(agentChatArgs('codex', 'default', { reasoning: 'max' })!.args.includes('model_reasoning_effort=max'))
  assert.deepEqual(agentChatArgs('codex', 'default', { reasoning: 'off' })!.args, agentChatArgs('codex', 'default')!.args)
  assert.deepEqual(agentChatArgs('codex', 'default', { reasoning: 'ultra' })!.args, agentChatArgs('codex', 'default')!.args)

  const claude = agentChatArgs('claude', 'default', { reasoning: 'medium' })!
  assert.deepEqual(claude.args, claudeArgs('--effort', 'medium', '--strict-mcp-config'))
  assert.deepEqual(agentChatArgs('claude', 'default', { reasoning: 'max' })!.args, claudeArgs('--effort', 'max', '--strict-mcp-config'))
  assert.deepEqual(agentChatArgs('claude', 'default', { reasoning: 'off' })!.args, claudeArgs('--strict-mcp-config'))

  assert.deepEqual(agentChatArgs('opencode', 'default', { reasoning: 'high' })!.args, opencodeRun())
  assert.deepEqual(agentChatArgs('deepseek-harness', 'default', { reasoning: 'high' })!.args, ['--profile', 'headless', '--json'])

  const both = agentChatArgs('codex', 'default', {
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 't' },
    reasoning: 'low',
  })!
  assert.deepEqual(both.args.slice(5), [
    ...codexWebDisabled,
    '-c', 'mcp_servers.qua.url=http://127.0.0.1:31415/mcp',
    '-c', 'mcp_servers.qua.bearer_token_env_var=QUA_API_TOKEN',
    '-c', 'mcp_servers.qua.tool_timeout_sec=900',
    '-c', 'model_reasoning_effort=low', '-',
  ])
})

test('runAgentChat：把 MCP token env 与思考档传给宿主 ops.run，token 不进 argv', async () => {
  const seen: { args: readonly string[]; opts: AgentRunOptions }[] = []
  const { ops, tempLog } = makeOps({
    execs: { claude: '/opt/claude', opencode: '/opt/opencode', 'deepseek-harness': '/opt/dsh' },
    runs: (_f, args, opts) => {
      seen.push({ args, opts })
      return { ok: true, code: 0, stdout: 'ok\n', stderr: '' }
    },
  })
  const res = await runAgentChat({
    agent: 'claude',
    model: 'default',
    user: 'hi',
    reasoning: 'high',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, ops)
  assert.deepEqual(res, { ok: true, text: 'ok' })
  assert.deepEqual(seen[0]!.opts.env, { QUA_API_TOKEN: 'secret-tok' })
  assert.ok(seen[0]!.args.includes('--effort'))
  const claudeCfgIdx = seen[0]!.args.indexOf('--mcp-config')
  assert.ok(claudeCfgIdx >= 0)
  const claudeCfgPath = seen[0]!.args[claudeCfgIdx + 1]!
  assert.match(claudeCfgPath, /^\/tmp\/qua-claude-mcp-\d+\.json$/)
  const allowedIdx = seen[0]!.args.indexOf('--allowedTools')
  assert.ok(allowedIdx >= 0)
  assert.equal(seen[0]!.args[allowedIdx + 1], 'mcp__qua__*')
  assert.equal(seen[0]!.args[claudeCfgIdx + 1]!.includes('{'), false)
  assert.equal(seen[0]!.args.some((a) => a.includes('secret-tok')), false)
  assert.equal(seen[0]!.opts.input, 'hi')

  await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, ops)
  assert.equal(seen[1]!.opts.env?.QUA_API_TOKEN, 'secret-tok')
  assert.ok(seen[1]!.opts.env?.OPENCODE_CONFIG_CONTENT.includes('"qua"'))
  assert.ok(seen[1]!.args.includes('--standalone'))
  assert.ok(seen[1]!.args.includes('--auto'))

  const dsh = await runAgentChat({
    agent: 'deepseek-harness',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, ops)
  assert.deepEqual(dsh, { ok: true, text: 'ok' })
  const dshCall = seen[2]!
  const dshPatchIdx = dshCall.args.indexOf('--patch')
  assert.ok(dshPatchIdx >= 0)
  const dshPatchPath = dshCall.args[dshPatchIdx + 1]!
  assert.match(dshPatchPath, /^\/tmp\/qua-dsh-mcp-\d+\.yml$/)
  assert.deepEqual(dshCall.args, ['--profile', 'headless', '--patch', dshPatchPath, '--json', 'hi'])
  assert.deepEqual(dshCall.opts.env, { QUA_API_TOKEN: 'secret-tok' })
  assert.equal(dshCall.args.some((a) => a.includes('secret-tok')), false)
  assert.ok(tempLog.some(e => e.op === 'write' && e.path === claudeCfgPath))
  assert.ok(tempLog.some(e => e.op === 'remove' && e.path === claudeCfgPath))
  assert.ok(tempLog.some(e => e.op === 'write' && e.path === dshPatchPath))
  assert.ok(tempLog.some(e => e.op === 'remove' && e.path === dshPatchPath))
  const transientWrites = tempLog.filter(e => e.op === 'write' && e.prefix !== 'qua-opencode-system')
  assert.equal(transientWrites.every(w => tempLog.some(r => r.op === 'remove' && r.path === w.path)), true)
  const claudeWrite = tempLog.find(e => e.op === 'write' && e.prefix === 'qua-claude-mcp')!
  assert.equal(claudeWrite.prefix, 'qua-claude-mcp')
  assert.equal((claudeWrite.content ?? '').includes('secret-tok'), false)
  const savedClaudeCfg = JSON.parse(claudeWrite.content ?? '{}') as {
    mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>
  }
  assert.deepEqual(savedClaudeCfg, {
    mcpServers: {
      qua: {
        type: 'http',
        url: 'http://127.0.0.1:31415/mcp',
        headers: { Authorization: 'Bearer ${QUA_API_TOKEN}' },
      },
    },
  })
  const patchContent = tempLog.find((e) => e.op === 'write' && e.prefix === 'qua-dsh-mcp')!.content ?? ''
  assert.equal(patchContent.includes('secret-tok'), false)
  assert.equal(patchContent.includes('@deepseek-ai/dsh-mcp-client'), true)
  assert.equal(patchContent.includes('http://127.0.0.1:31415/mcp'), true)

  // OpenCode 合并宿主已有 env：保留其他字段与 MCP servers
  type ParsedOpenCode = { theme?: string; mcp?: { servers?: Record<string, unknown> } }
  const mergeEnv = makeOps({
    execs: { opencode: '/opt/opencode' },
    env: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        theme: 'dark',
        mcp: { servers: { other: { type: 'local', command: ['tool'] } } },
      }),
    },
    runs: () => ({ ok: true, code: 0, stdout: 'ok\n', stderr: '' }),
  })
  await runAgentChat({
    agent: 'opencode',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, mergeEnv.ops)
  const mergedRun = JSON.parse(mergeEnv.runLog[0]!.opts.env?.OPENCODE_CONFIG_CONTENT ?? '{}') as ParsedOpenCode
  assert.equal(mergedRun.theme, 'dark')
  assert.deepEqual(mergedRun.mcp?.servers?.other, { type: 'local', command: ['tool'] })
  assert.deepEqual(mergedRun.mcp?.servers?.qua, {
    type: 'remote',
    url: 'http://127.0.0.1:31415/mcp',
    headers: { Authorization: 'Bearer {env:QUA_API_TOKEN}' },
    oauth: false,
    disabled: false,
    codemode: false,
  })
  assert.equal((mergeEnv.runLog[0]!.opts.env?.OPENCODE_CONFIG_CONTENT ?? '').includes('secret-tok'), false)

  // 临时文件写入失败：降级为不带 MCP，不把 token env 交给子进程
  const degrade = makeOps({
    execs: { 'deepseek-harness': '/opt/dsh' },
    writeTempFile: () => {
      throw new Error('disk full')
    },
    runs: () => ({ ok: true, code: 0, stdout: 'answer\n', stderr: '' }),
  })
  const degraded = await runAgentChat({
    agent: 'deepseek-harness',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, degrade.ops)
  assert.deepEqual(degraded, { ok: true, text: 'answer' })
  assert.deepEqual(degrade.runLog[0]!.args, ['--profile', 'headless', '--json', `${AGENT_MCP_UNAVAILABLE_NOTE}\n\nUser message:\nhi`])
  assert.equal(degrade.runLog[0]!.args.join(' ').includes('secret-tok'), false, '降级提示不含 token')
  assert.equal(degrade.runLog[0]!.opts.env, undefined)
  assert.deepEqual(degrade.tempLog, [])

  const degradeClaude = makeOps({
    execs: { claude: '/opt/claude' },
    writeTempFile: () => {
      throw new Error('disk full')
    },
    runs: () => ({ ok: true, code: 0, stdout: 'answer\n', stderr: '' }),
  })
  const degradedClaude = await runAgentChat({
    agent: 'claude',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, degradeClaude.ops)
  assert.deepEqual(degradedClaude, { ok: true, text: 'answer' })
  assert.deepEqual(degradeClaude.runLog[0]!.args, claudeArgs('--strict-mcp-config', '--append-system-prompt', AGENT_MCP_UNAVAILABLE_NOTE))
  assert.equal(degradeClaude.runLog[0]!.opts.env, undefined)
  assert.equal(degradeClaude.runLog[0]!.opts.input, 'hi')
  assert.equal(degradeClaude.runLog[0]!.args.join(' ').includes('secret-tok'), false, '降级提示不含 token')
  assert.deepEqual(degradeClaude.tempLog, [])

  // ops 未提供临时文件 helper：同样降级不阻断聊天
  const noHelperBase = makeOps({
    execs: { claude: '/opt/claude' },
    runs: () => ({ ok: true, code: 0, stdout: 'answer\n', stderr: '' }),
  })
  const noTempOps: AgentHostOps = { ...noHelperBase.ops }
  delete noTempOps.writeTempFile
  delete noTempOps.removeTempFile
  const noHelper = await runAgentChat({
    agent: 'claude',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, noTempOps)
  assert.deepEqual(noHelper, { ok: true, text: 'answer' })
  assert.deepEqual(noHelperBase.runLog[0]!.args, claudeArgs('--strict-mcp-config', '--append-system-prompt', AGENT_MCP_UNAVAILABLE_NOTE))
  assert.equal(noHelperBase.runLog[0]!.opts.env, undefined)

  // 子进程失败/超时也要清理临时文件
  const failing = makeOps({
    execs: { 'deepseek-harness': '/opt/dsh', claude: '/opt/claude' },
    runs: () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }),
  })
  const failed = await runAgentChat({
    agent: 'deepseek-harness',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, failing.ops)
  assert.deepEqual(failed, { ok: false, reason: 'bad-response' })
  const failedClaude = await runAgentChat({
    agent: 'claude',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, failing.ops)
  assert.deepEqual(failedClaude, { ok: false, reason: 'bad-response' })
  assert.ok(failing.tempLog.filter(e => e.op === 'write').length >= 2)
  assert.equal(failing.tempLog.filter(e => e.op === 'write').every(w => failing.tempLog.some(r => r.op === 'remove' && r.path === w.path)), true)

  const timeoutClaude = makeOps({
    execs: { claude: '/opt/claude' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'claude',
    model: 'default',
    user: 'hi',
    mcp: { url: 'http://127.0.0.1:31415/mcp', token: 'secret-tok' },
  }, timeoutClaude.ops), { ok: false, reason: 'timeout' })
  assert.ok(timeoutClaude.tempLog.filter(e => e.op === 'write').length >= 1)
  assert.equal(timeoutClaude.tempLog.filter(e => e.op === 'write').every(w => timeoutClaude.tempLog.some(r => r.op === 'remove' && r.path === w.path)), true)
})

test('runAgentChat：CLI 在空临时工作目录运行并在成功/失败后清理，未提供宿主目录助手时不传 cwd', async () => {
  const { ops, runLog, workLog } = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: true, code: 0, stdout: 'ok\n', stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, ops), { ok: true, text: 'ok' })
  assert.equal(runLog[0]!.opts.cwd, '/tmp/qua-agent-work-1')
  assert.deepEqual(workLog, [
    { op: 'create', path: '/tmp/qua-agent-work-1' },
    { op: 'remove', path: '/tmp/qua-agent-work-1' },
  ])
  const failing = makeOps({
    execs: { claude: '/opt/claude' },
    runs: () => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'claude', model: 'default', user: 'hi' }, failing.ops), {
    ok: false, reason: 'bad-response',
  })
  assert.equal(failing.runLog[0]!.opts.cwd, '/tmp/qua-agent-work-1')
  assert.deepEqual(failing.workLog.map((e) => e.op), ['create', 'remove'])

  const noDirBase = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: true, code: 0, stdout: 'ok\n', stderr: '' }),
  })
  const noDir: AgentHostOps = { ...noDirBase.ops }
  delete noDir.createTempDir
  delete noDir.removeTempDir
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, noDir), { ok: true, text: 'ok' })
  assert.equal(noDirBase.runLog[0]!.opts.cwd, undefined)
})

test('CLI 自动重连：首次响应中/半截后 WebSocket 瞬断 → 全新进程重试成功，只保留完整回答与真实状态', async () => {
  const transient = JSON.stringify({
    type: 'error',
    message: 'websocket_connection_limit_reached: No response.create frame arrived in time. Reconnect and send a full request.',
  })
  const partial = JSON.stringify({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '半截' } })
  const final = JSON.stringify({ type: 'item.completed', item: { id: 'a2', type: 'agent_message', text: '重连后的完整回答' } })
  const attempts = [
    { ok: false, code: 1, stdout: `${partial}\n${transient}\n`, stderr: '' },
    { ok: true, code: 0, stdout: `${final}\n`, stderr: '' },
  ]
  let seq = 0
  const events: { type: string; [key: string]: unknown }[] = []
  const stats: AiRunStats[] = []
  const { ops, runLog, openLog } = makeOps({
    execs: { codex: '/opt/codex' },
    runs: (_f, _args, opts) => {
      const res = attempts[seq++]!
      opts.onStdout?.(res.stdout)
      return res
    },
  })
  const result = await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    budgetKey: '1/retry',
    onStats: event => stats.push(event),
    onEvent: event => events.push(event as { type: string; [key: string]: unknown }),
  }, ops)
  assert.deepEqual(result, { ok: true, text: '重连后的完整回答' })
  assert.equal(runLog.length, 2, '首次失败后只重试一次，且第二次调用新进程')
  assert.deepEqual(runLog[1]!.args, runLog[0]!.args)
  assert.notEqual(runLog[1]!.opts, runLog[0]!.opts, '每次尝试是独立的进程运行参数/新回调')
  assert.equal(runLog[0]!.opts.budgetKey, '1/retry')
  assert.equal(runLog[1]!.opts.budgetKey, '1/retry')
  assert.deepEqual(stats, [{ attempts: 2 }])
  assert.deepEqual(openLog, [], '重试不走登录终端')
  assert.deepEqual(events, [
    { type: 'text', delta: '半截' },
    { type: 'reset' },
    { type: 'status', state: 'reconnecting' },
    { type: 'text', delta: '重连后的完整回答' },
  ])
  assert.equal(JSON.stringify(result).includes('websocket_connection_limit_reached'), false)
})

test('runAgentChat 安全统计：等待时长聚合、超时阶段与早退尝试次数只经 onStats 回调返回', async () => {
  const stats: AiRunStats[] = []
  const waitOps = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: true, code: 0, stdout: 'answer\n', stderr: '', waited: true, waitedMs: 123 }),
  })
  const result = await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    budgetKey: '1/wait',
    onStats: event => stats.push(event),
  }, waitOps.ops)
  assert.deepEqual(result, { ok: true, text: 'answer' })
  assert.equal(waitOps.runLog[0]!.opts.budgetKey, '1/wait')
  assert.deepEqual(stats, [{ attempts: 1, waited: true, waitedMs: 123 }])

  const timeoutStats: AiRunStats[] = []
  const timeoutOps = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    onStats: event => timeoutStats.push(event),
  }, timeoutOps.ops), { ok: false, reason: 'timeout' })
  assert.deepEqual(timeoutStats, [{ attempts: 1, timeoutPhase: 'cli' }])

  const badStats: AiRunStats[] = []
  assert.deepEqual(await runAgentChat({
    agent: 'codex', model: 'bad model', user: 'hi',
    onStats: event => badStats.push(event),
  }, waitOps.ops), { ok: false, reason: 'bad-args' })
  assert.deepEqual(badStats, [{ attempts: 0 }])
})

test('CLI 自动重连：两次都失败返回稳定失败码，原始英文不进入结果；超时/鉴权不重试', async () => {
  const transient = JSON.stringify({
    type: 'turn.failed',
    error: { message: 'websocket_connection_limit_reached: No response.create frame arrived in time. Reconnect and send a full request.' },
  })
  let attempts = 0
  const events: string[] = []
  const { ops, runLog } = makeOps({
    execs: { codex: '/opt/codex' },
    runs: (_f, _args, opts) => {
      attempts += 1
      const res = { ok: false, code: 1, stdout: `${transient}\n`, stderr: '' }
      opts.onStdout?.(res.stdout)
      return res
    },
  })
  const result = await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    onEvent: event => events.push(event.type),
  }, ops)
  assert.deepEqual(result, { ok: false, reason: 'connection-interrupted' })
  assert.equal(attempts, 2)
  assert.equal(runLog.length, 2)
  assert.deepEqual(events, ['reset', 'status', 'reset', 'status'].slice(0, 2), '两次尝试之间只通知一次重连')
  assert.equal(JSON.stringify(result).includes('websocket_connection_limit_reached'), false)

  const auth = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: 1, stdout: '', stderr: '401 unauthorized' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, auth.ops), {
    ok: false, reason: 'auth',
  })
  assert.equal(auth.runLog.length, 1, '鉴权失败不自动重试')

  const timeout = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: null, stdout: '', stderr: '', error: 'timeout' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, timeout.ops), {
    ok: false, reason: 'timeout',
  })
  assert.equal(timeout.runLog.length, 1, '超时不自动重试')
})

test('CLI 自动重连：已出现工具事件（含无流订阅）不重试；退避中取消立即停止', async () => {
  const transient = JSON.stringify({
    type: 'error',
    message: 'websocket_connection_limit_reached: No response.create frame arrived in time. Reconnect and send a full request.',
  })
  const tool = JSON.stringify({
    type: 'item.completed',
    item: {
      id: 't1', type: 'mcp_tool_call', server: 'qua', tool: 'qua_update', status: 'completed',
      result: { content: [{ type: 'text', text: 'written' }] },
    },
  })
  const failedOut = `${tool}\n${transient}\n`
  const events: string[] = []
  const withEvents = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: 1, stdout: failedOut, stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi',
    onEvent: event => events.push(event.type),
  }, withEvents.ops), { ok: false, reason: 'connection-interrupted' })
  assert.equal(withEvents.runLog.length, 1, '有工具调用的尝试不得自动重放')
  assert.ok(events.includes('tool'))
  assert.equal(events.includes('reset') || events.includes('status'), false)

  const noEvents = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: 1, stdout: failedOut, stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({ agent: 'codex', model: 'gpt-5', user: 'hi' }, noEvents.ops), {
    ok: false, reason: 'connection-interrupted',
  })
  assert.equal(noEvents.runLog.length, 1, '非流式无 onEvent 也要识别工具副作用并禁止重试')

  const controller = new AbortController()
  const aborted = makeOps({
    execs: { codex: '/opt/codex' },
    runs: () => ({ ok: false, code: 1, stdout: `${transient}\n`, stderr: '' }),
  })
  const result = await runAgentChat({
    agent: 'codex', model: 'gpt-5', user: 'hi', signal: controller.signal,
    onEvent: event => {
      if (event.type === 'status') controller.abort()
    },
  }, aborted.ops)
  assert.deepEqual(result, { ok: false, reason: 'cancelled' })
  assert.equal(aborted.runLog.length, 1, '取消后不再发起第二次尝试')
})

test('OpenCode CLI 兼容路径：仅结构化工具事件 + 正常退出成功空正文；stderr/stdout 错误与无事件空输出仍失败', async () => {
  const toolLine = JSON.stringify({
    type: 'tool_use',
    part: { id: 'p1', tool: 'delegate_task', state: { status: 'completed' } },
  }) + '\n'
  const toolOnly = makeOps({
    execs: { opencode: '/opt/opencode' },
    runs: () => ({ ok: true, code: 0, stderr: '', stdout: toolLine }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode', model: 'default', user: 'hi',
  }, toolOnly.ops), { ok: true, text: '' })

  for (const [stderr, reason] of [
    ['401 Unauthorized: invalid api key', 'auth'],
    ['429 too many requests', 'rate-limited'],
    ['insufficient quota', 'quota'],
  ] as const) {
    const failed = makeOps({
      execs: { opencode: '/opt/opencode' },
      runs: () => ({ ok: true, code: 0, stderr, stdout: toolLine }),
    })
    assert.deepEqual(await runAgentChat({
      agent: 'opencode', model: 'default', user: 'hi',
    }, failed.ops), { ok: false, reason }, `工具事件后 stderr 错误保留 ${reason}`)
  }

  const strayError = makeOps({
    execs: { opencode: '/opt/opencode' },
    runs: () => ({ ok: true, code: 0, stderr: '', stdout: `${toolLine}Error: 429 too many requests\n` }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode', model: 'default', user: 'hi',
  }, strayError.ops), { ok: false, reason: 'rate-limited' }, '工具事件后 stdout 纯文本错误不得当空正文成功')

  const empty = makeOps({
    execs: { opencode: '/opt/opencode' },
    runs: () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
  })
  assert.deepEqual(await runAgentChat({
    agent: 'opencode', model: 'default', user: 'hi',
  }, empty.ops), { ok: false, reason: 'bad-response' })
})
