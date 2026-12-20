import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentHostOps } from '../src/core/ai/agents.ts'
import type { Transport } from '../electron/net/transport.ts'
import { readQuota } from '../electron/ai/quota.ts'

const FAKE_CODEX_SOURCE = String.raw`
import * as readline from 'node:readline'
import * as fs from 'node:fs'
const cfg = JSON.parse(process.env.QUA_FAKE_CODEX_CONFIG ?? '{}')
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n')
if (cfg.exitImmediately) process.exit(1)
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.method === 'initialized') return
  if (m.method === 'initialize') {
    if (cfg.mutateAuthOnInitialize) {
      fs.writeFileSync(cfg.mutateAuthOnInitialize, JSON.stringify({ tokens: { account_id: 'acct-2' } }))
    }
    const spec = cfg.initialize ?? { result: { userAgent: 'fake-codex/1.0.4222' } }
    send({ id: m.id, ...(spec.error ? { error: spec.error } : { result: spec.result }) })
    return
  }
  const spec = cfg[m.method] ?? {}
  send({ id: m.id, ...(spec.error ? { error: spec.error } : { result: spec.result }) })
})
`

const FAKE_CLAUDE_SOURCE = String.raw`
import * as readline from 'node:readline'
import * as fs from 'node:fs'
const cfg = JSON.parse(process.env.QUA_FAKE_CLAUDE_CONFIG ?? '{}')
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n')
if (cfg.exitImmediately) process.exit(1)
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.type !== 'control_request') return
  const subtype = m.request?.subtype
  if (subtype === 'initialize') {
    if (cfg.mutateLocalOnInitialize) {
      fs.writeFileSync(cfg.mutateLocalOnInitialize, JSON.stringify({ oauthAccount: { organizationUuid: 'org-b' } }))
    }
    if (cfg.initError) {
      send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: cfg.initError } })
      return
    }
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: cfg.initResponse ?? {} } })
    return
  }
  if (subtype === 'get_usage') {
    if (cfg.usageError) {
      send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: cfg.usageError } })
      return
    }
    send({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: cfg.usageResponse ?? {} } })
  }
})
`

interface TestOpsOptions {
  home?: string
  env?: Record<string, string | undefined>
  executables?: Record<string, string>
}

function makeOps(o: TestOpsOptions = {}): AgentHostOps {
  const env = o.env ?? {}
  return {
    platform: process.platform,
    home: o.home ?? join(tmpdir(), 'qua-quota-no-home'),
    env,
    join: (...parts: string[]) => join(...parts),
    exists: (path: string) => {
      try {
        return existsSync(path)
      } catch {
        return false
      }
    },
    readText: (path: string) => {
      try {
        return readFileText(path)
      } catch {
        return undefined
      }
    },
    resolveExecutable: (_id, _command, override) => o.executables?.[_id] ?? override,
    run: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
    openTerminal: async () => ({ ok: true }),
  }
}

function readFileText(path: string): string {
  return readFileSync(path, 'utf8')
}

function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'qua-quota-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    })
}

function writeFakeScript(dir: string, name: string, source: string): string {
  const path = join(dir, name)
  writeFileSync(path, source, 'utf8')
  return path
}

const CODEX_ACCOUNT = {
  account: { type: 'chatgpt', email: 'a@example.com', planType: 'plus' },
  requiresOpenaiAuth: true,
  workspaceRouting: { chatgptAccountId: 'ws-route' },
}

const CODEX_RATE_LIMITS = {
  rateLimits: {
    limitId: 'codex',
    primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1797742406 },
    secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1798329206 },
    planType: 'plus',
    individualLimit: null,
  },
  accountId: 'ws-limit',
}

test('Codex 读取：走 app-server 协议，返回真实窗口、周期、重置时间与账户', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-codex.mjs', FAKE_CODEX_SOURCE)
    const codexHome = join(dir, '.codex')
    mkdirSync(codexHome, { recursive: true })
    const authPath = join(codexHome, 'auth.json')
    writeFileSync(authPath, JSON.stringify({ tokens: { account_id: 'acct-1' } }), 'utf8')
    const ops = makeOps({
      home: dir,
      env: {
        CODEX_HOME: codexHome,
        QUA_FAKE_CODEX_CONFIG: JSON.stringify({
          initialize: { result: { userAgent: 'fake-codex/1.0.4222' } },
          'account/read': { result: CODEX_ACCOUNT },
          'config/read': { result: { config: { model_provider: null } } },
          'account/rateLimits/read': { result: CODEX_RATE_LIMITS },
        }),
      },
      executables: { codex: script },
    })
    const snapshot = await readQuota(
      { ops, now: () => Date.parse('2026-12-20T10:00:00.000Z') },
      { configId: 'codex', agent: 'codex' },
    )
    assert.equal(snapshot.checkedAt, '2026-12-20T10:00:00.000Z')
    assert.equal(snapshot.unavailable, undefined)
    assert.deepEqual(snapshot.windows.map((w) => [w.id, w.kind, w.windowDurationMins, w.usedPercent]), [
      ['primary', 'session', 300, 10],
      ['secondary', 'weekly', 10080, 2],
    ])
    assert.equal(snapshot.windows[0]!.resetsAt, new Date(1797742406 * 1000).toISOString())
    assert.equal(snapshot.account?.email, 'a@example.com')
    assert.equal(snapshot.account?.plan, 'Plus')
    assert.deepEqual(snapshot.windows.every((w) => typeof w.resetsAt === 'string'), true)
  }))

test('Codex 防串号：读取期间 auth.json 换成另一个账户 ⇒ 丢弃结果，不返回窗口', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-codex.mjs', FAKE_CODEX_SOURCE)
    const codexHome = join(dir, '.codex')
    mkdirSync(codexHome, { recursive: true })
    const authPath = join(codexHome, 'auth.json')
    writeFileSync(authPath, JSON.stringify({ tokens: { account_id: 'acct-1' } }), 'utf8')
    const ops = makeOps({
      home: dir,
      env: {
        CODEX_HOME: codexHome,
        QUA_FAKE_CODEX_CONFIG: JSON.stringify({
          mutateAuthOnInitialize: authPath,
          'account/read': { result: CODEX_ACCOUNT },
          'config/read': { result: { config: {} } },
          'account/rateLimits/read': { result: CODEX_RATE_LIMITS },
        }),
      },
      executables: { codex: script },
    })
    const snapshot = await readQuota({ ops }, { configId: 'codex', agent: 'codex' })
    assert.deepEqual(snapshot.windows, [])
    assert.deepEqual(snapshot.unavailable, { reason: 'account-changed' })
  }))

test('Codex 缺失不造数：API key / 自定义端点 / 未登录 / 进程退出都不给窗口', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-codex.mjs', FAKE_CODEX_SOURCE)
    const codexHome = join(dir, '.codex')
    mkdirSync(codexHome, { recursive: true })
    const run = async (cfg: Record<string, unknown>, _account = CODEX_ACCOUNT) => {
      const ops = makeOps({
        home: dir,
        env: { CODEX_HOME: codexHome, QUA_FAKE_CODEX_CONFIG: JSON.stringify(cfg) },
        executables: { codex: script },
      })
      return readQuota({ ops }, { configId: 'codex', agent: 'codex' })
    }
    const apiKey = await run(
      {
        'account/read': { result: { account: { type: 'apiKey' }, requiresOpenaiAuth: true } },
        'config/read': { result: { config: {} } },
      },
      CODEX_ACCOUNT,
    )
    assert.deepEqual(apiKey.windows, [])
    assert.deepEqual(apiKey.unavailable, { reason: 'unsupported', code: 'codex-api-key' })

    const custom = await run({
      'account/read': { result: CODEX_ACCOUNT },
      'config/read': {
        result: {
          config: { model_provider: 'hub', model_providers: { hub: { base_url: 'https://hub.example.com/v1' } } },
        },
      },
    })
    assert.deepEqual(custom.windows, [])
    assert.deepEqual(custom.unavailable, { reason: 'unsupported', code: 'codex-custom-route' })

    const signedOut = await run({
      'account/read': { result: { account: null, requiresOpenaiAuth: true } },
    })
    assert.deepEqual(signedOut.windows, [])
    assert.deepEqual(signedOut.unavailable, { reason: 'not-logged-in', code: 'no-credentials' })

    const crashed = await run({ exitImmediately: true })
    assert.deepEqual(crashed.windows, [])
    assert.equal(crashed.unavailable?.reason, 'probeFailed')
    assert.equal(crashed.unavailable?.code, 'process-exited')

    const configError = await run({
      'account/read': { result: CODEX_ACCOUNT },
      'config/read': { error: { code: -1, message: 'no config' } },
    })
    assert.deepEqual(configError.windows, [])
    assert.deepEqual(configError.unavailable, { reason: 'probeFailed', code: 'config-request' })
  }))

test('Claude 读取：control_request initialize/get_usage；返回真实窗口且不泄露凭据原文', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-claude.mjs', FAKE_CLAUDE_SOURCE)
    const configDir = join(dir, '.claude')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'secret-token-value' } }),
      'utf8',
    )
    const ops = makeOps({
      home: dir,
      env: {
        QUA_FAKE_CLAUDE_CONFIG: JSON.stringify({
          initResponse: { account: { email: 'a@example.com', subscriptionType: 'pro', tokenSource: 'oauth' } },
          usageResponse: {
            subscription_type: 'pro',
            rate_limits_available: true,
            rate_limits: {
              five_hour: { utilization: 12, resets_at: '2026-12-20T15:00:00.000Z' },
              seven_day: { utilization: 40, resets_at: null },
            },
          },
        }),
      },
      executables: { claude: script },
    })
    const snapshot = await readQuota({ ops }, { configId: 'claude', agent: 'claude' })
    assert.equal(snapshot.unavailable, undefined)
    assert.deepEqual(snapshot.windows.map((w) => [w.id, w.kind, w.usedPercent]), [
      ['five_hour', 'session', 12],
      ['seven_day', 'weekly', 40],
    ])
    assert.deepEqual(snapshot.account, { email: 'a@example.com', plan: 'Pro' })
    assert.ok(snapshot.credentialFingerprint && snapshot.credentialFingerprint.length >= 32)
    assert.equal(JSON.stringify(snapshot).includes('secret-token-value'), false)
  }))

test('Claude 缺失不造数：无订阅额度 / 控制错误 / 读取期间切换账户', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-claude.mjs', FAKE_CLAUDE_SOURCE)
    const configDir = join(dir, '.claude')
    mkdirSync(configDir, { recursive: true })
    const run = async (cfg: Record<string, unknown>) => {
      const ops = makeOps({
        home: dir,
        env: { QUA_FAKE_CLAUDE_CONFIG: JSON.stringify(cfg) },
        executables: { claude: script },
      })
      return readQuota({ ops }, { configId: 'claude', agent: 'claude' })
    }
    const noSub = await run({
      initResponse: { account: { tokenSource: 'ANTHROPIC_AUTH_TOKEN' } },
      usageResponse: { rate_limits_available: false, rate_limits: null },
    })
    assert.deepEqual(noSub.windows, [])
    assert.deepEqual(noSub.unavailable, { reason: 'unsupported', code: 'claude-no-subscription' })

    const signIn = await run({ initError: 'Please sign in first' })
    assert.deepEqual(signIn.windows, [])
    assert.deepEqual(signIn.unavailable, { reason: 'probeFailed', code: 'auth' })

    const usageError = await run({
      initResponse: { account: { email: 'a@example.com' } },
      usageError: 'timed out reading usage',
    })
    assert.deepEqual(usageError.windows, [])
    assert.deepEqual(usageError.unavailable, { reason: 'probeFailed', code: 'timeout' })

    const crashed = await run({ exitImmediately: true })
    assert.deepEqual(crashed.windows, [])
    assert.equal(crashed.unavailable?.reason, 'probeFailed')
  }))

test('Claude 防串号：读取期间本地 oauthAccount 换组织 ⇒ 丢弃结果，不返回窗口', () =>
  withTempDir(async (dir) => {
    const script = writeFakeScript(dir, 'fake-claude.mjs', FAKE_CLAUDE_SOURCE)
    const configDir = join(dir, '.claude')
    mkdirSync(configDir, { recursive: true })
    const accountPath = join(dir, '.claude.json')
    writeFileSync(accountPath, JSON.stringify({ oauthAccount: { organizationUuid: 'org-a' } }), 'utf8')
    const ops = makeOps({
      home: dir,
      env: {
        QUA_FAKE_CLAUDE_CONFIG: JSON.stringify({
          mutateLocalOnInitialize: accountPath,
          initResponse: { account: { email: 'a@example.com', subscriptionType: 'pro' } },
          usageResponse: {
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 10, resets_at: null } },
          },
        }),
      },
      executables: { claude: script },
    })
    const snapshot = await readQuota({ ops }, { configId: 'claude', agent: 'claude' })
    assert.deepEqual(snapshot.windows, [])
    assert.deepEqual(snapshot.unavailable, { reason: 'account-changed' })
  }))

interface HttpCall {
  url: string
  authorization: string | null
}

function fakeHttp(handler: (call: HttpCall) => Response | Promise<Response>): { http: Transport; calls: HttpCall[] } {
  const calls: HttpCall[] = []
  const http: Transport = async (input, init) => {
    const headers = new Headers(init?.headers)
    const call = { url: String(input), authorization: headers.get('Authorization') }
    calls.push(call)
    return await handler(call)
  }
  return { http, calls }
}

test('OpenCode 读取：auth.json 的 Go key 读真实用量接口，按窗口展示并带凭据指纹', () =>
  withTempDir(async (dir) => {
    const dataHome = join(dir, 'xdg')
    const opencodeDir = join(dataHome, 'opencode')
    mkdirSync(opencodeDir, { recursive: true })
    writeFileSync(
      join(opencodeDir, 'auth.json'),
      JSON.stringify({ 'opencode-go': { type: 'api', key: 'oc_sk_test_key' } }),
      'utf8',
    )
    const { http, calls } = fakeHttp(
      () =>
        new Response(
          JSON.stringify({
            usage: {
              rolling: { percent: 15, resetsAt: '2026-12-20T15:00:00Z' },
              weekly: { percent: 4, resetsAt: '2026-12-27T00:00:00Z' },
              monthly: { percent: 1, resetsAt: '2027-01-01T00:00:00Z' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    const ops = makeOps({ home: join(dir, 'home'), env: { XDG_DATA_HOME: dataHome } })
    const snapshot = await readQuota(
      { ops, http, now: () => Date.parse('2026-12-20T10:00:00.000Z') },
      { configId: 'opencode', agent: 'opencode' },
    )
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.url, 'https://opencode.ai/zen/go/v1/usage')
    assert.equal(calls[0]!.authorization, 'Bearer oc_sk_test_key')
    assert.deepEqual(
      snapshot.windows.map((w) => [w.id, w.kind, w.usedPercent, w.windowDurationMins]),
      [
        ['go_rolling', 'session', 15, 300],
        ['go_weekly', 'weekly', 4, 10080],
        ['go_monthly', 'monthly', 1, undefined],
      ],
    )
    assert.ok(snapshot.credentialFingerprint && snapshot.credentialFingerprint.length >= 32)
    assert.equal(JSON.stringify(snapshot).includes('oc_sk_test_key'), false)
    assert.equal(snapshot.account?.label, 'OpenCode Go')
  }))

test('OpenCode 防串号/兜底：首个 key 401 试下一个；403 报没 Go 订阅；无 key 报不支持', () =>
  withTempDir(async (dir) => {
    const dataHome = join(dir, 'xdg')
    const opencodeDir = join(dataHome, 'opencode')
    mkdirSync(opencodeDir, { recursive: true })
    writeFileSync(
      join(opencodeDir, 'auth.json'),
      JSON.stringify({
        'opencode-go': { type: 'api', key: 'bad_go_key' },
        opencode: { type: 'api', key: 'good_zen_key' },
      }),
      'utf8',
    )
    const { http, calls } = fakeHttp((call) => {
      if (call.authorization === 'Bearer bad_go_key') return new Response('no', { status: 401 })
      return new Response(
        JSON.stringify({ usage: { rolling: { percent: 42, resetsAt: '2026-12-20T15:00:00Z' } } }),
        { status: 200 },
      )
    })
    const ops = makeOps({ home: join(dir, 'home'), env: { XDG_DATA_HOME: dataHome } })
    const snapshot = await readQuota({ ops, http }, { configId: 'opencode', agent: 'opencode' })
    assert.deepEqual(calls.map((c) => c.authorization), ['Bearer bad_go_key', 'Bearer good_zen_key'])
    assert.deepEqual(snapshot.windows.map((w) => [w.id, w.usedPercent]), [['go_rolling', 42]])
    assert.ok(snapshot.credentialFingerprint)

    const forbidden = fakeHttp(() => new Response('no', { status: 403 }))
    const noGo = await readQuota({ ops, http: forbidden.http }, { configId: 'opencode', agent: 'opencode' })
    assert.deepEqual(noGo.windows, [])
    assert.deepEqual(noGo.unavailable, { reason: 'unsupported', code: 'opencode-no-go' })

    const emptyDir = join(dir, 'empty')
    mkdirSync(emptyDir, { recursive: true })
    const noKeysOps = makeOps({ home: join(dir, 'empty-home'), env: { XDG_DATA_HOME: emptyDir } })
    const noKeys = await readQuota({ ops: noKeysOps, http }, { configId: 'opencode', agent: 'opencode' })
    assert.deepEqual(noKeys.windows, [])
    assert.deepEqual(noKeys.unavailable, { reason: 'unsupported', code: 'opencode-no-go' })
  }))

test('OpenCode 缺失不造数：401 / 网络错误 / 超时 / 坏响应都只报失败', () =>
  withTempDir(async (dir) => {
    const ops = makeOps({
      home: join(dir, 'home'),
      env: { XDG_DATA_HOME: join(dir, 'empty'), OPENCODE_API_KEY: 'env_key' },
    })
    const withHttp = (http: Transport) =>
      readQuota({ ops, http }, { configId: 'opencode', agent: 'opencode' })
    const unauthorized = await withHttp(fakeHttp(() => new Response('no', { status: 401 })).http)
    assert.deepEqual(unauthorized.windows, [])
    assert.deepEqual(unauthorized.unavailable, { reason: 'probeFailed', code: 'auth' })

    const network = await withHttp(async () => {
      throw new TypeError('fetch failed')
    })
    assert.deepEqual(network.windows, [])
    assert.deepEqual(network.unavailable, { reason: 'probeFailed', code: 'network' })

    const timeout = await withHttp(async () => {
      const err = new Error('timed out')
      err.name = 'TimeoutError'
      throw err
    })
    assert.deepEqual(timeout.windows, [])
    assert.deepEqual(timeout.unavailable, { reason: 'probeFailed', code: 'timeout' })

    const badBody = await withHttp(fakeHttp(() => new Response('{not json', { status: 200 })).http)
    assert.deepEqual(badBody.windows, [])
    assert.deepEqual(badBody.unavailable, { reason: 'probeFailed', code: 'bad-response' })

    const serverError = await withHttp(fakeHttp(() => new Response('oops', { status: 500 })).http)
    assert.deepEqual(serverError.windows, [])
    assert.deepEqual(serverError.unavailable, { reason: 'probeFailed', code: 'bad-response' })
  }))

test('路由：HTTP 提供商与未知 Agent 都不进入读取，直接说明不支持', async () => {
  const ops = makeOps()
  const httpProvider = await readQuota({ ops }, { configId: 'http-1' })
  assert.deepEqual(httpProvider.windows, [])
  assert.deepEqual(httpProvider.unavailable, { reason: 'unsupported', code: 'http-provider' })
  const unsupportedAgent = await readQuota({ ops }, { configId: 'dsh', agent: 'deepseek-harness' })
  assert.deepEqual(unsupportedAgent.windows, [])
  assert.deepEqual(unsupportedAgent.unavailable, { reason: 'unsupported', code: 'agent-unsupported' })
})
