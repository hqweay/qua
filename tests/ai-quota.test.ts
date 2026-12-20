import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MSG } from '../src/core/infra/msg.ts'
import { MSG_EN } from '../src/core/infra/msg-en.ts'
import {
  clampQuotaPercent,
  claudeQuotaFromUsage,
  codexAuthAccountHint,
  codexQuotaFromRateLimits,
  codexRoutesSpendNativeQuota,
  filterQuotaWindowsForModel,
  makeUnavailableQuota,
  maskQuotaEmail,
  normalizeQuotaSnapshot,
  openCodeQuotaFromUsage,
  quotaAccountKey,
  quotaAccountsDiffer,
  quotaDurationParts,
  quotaNoticeMsgId,
  quotaPeriodOf,
  quotaResetCountdown,
  quotaShortNotice,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../src/core/ai/quota.ts'

const CHECKED = '2026-12-20T10:00:00.000Z'

test('归一化：坏值丢弃、百分比夹紧、按 kind 排序；unavailable 与 windows 互斥', () => {
  const snap = normalizeQuotaSnapshot({
    checkedAt: CHECKED,
    windows: [
      { id: 'monthly', kind: 'monthly', usedPercent: 140, resetsAt: '2027-01-01T00:00:00+08:00', windowDurationMins: 43200 },
      { id: 'bad-kind', kind: 'yearly', usedPercent: 5 },
      { id: 'no-percent', kind: 'session' },
      { id: 'session', kind: 'session', usedPercent: -3, resetsAt: 'not-a-date', scope: '  Fable  ' },
      { id: 'session', kind: 'weekly', usedPercent: 50 },
      { id: 'weekly', kind: 'weekly', usedPercent: 12.34, windowDurationMins: 10080 },
    ],
    account: { email: ' A@Example.com ', plan: 'Pro', workspaceId: 'ws-1' },
    credentialFingerprint: 'abc123',
  })
  assert.ok(snap)
  assert.deepEqual(snap.windows.map((w) => w.id), ['session', 'weekly', 'monthly'])
  assert.equal(snap.windows[0]!.usedPercent, 0)
  assert.equal(snap.windows[0]!.scope, 'Fable')
  assert.equal('resetsAt' in snap.windows[0]!, false, '坏时间不补造')
  assert.equal(snap.windows[2]!.usedPercent, 100)
  assert.equal(snap.windows[2]!.resetsAt, '2026-12-31T16:00:00.000Z')
  assert.equal(snap.windows[2]!.windowDurationMins, 43200)
  assert.deepEqual(snap.account, { email: 'A@Example.com', plan: 'Pro', workspaceId: 'ws-1' })
  assert.equal(snap.credentialFingerprint, 'abc123')

  const unavailable = normalizeQuotaSnapshot({
    checkedAt: CHECKED,
    windows: [{ id: 'session', kind: 'session', usedPercent: 10 }],
    unavailable: { reason: 'probeFailed', code: 'timeout' },
  })
  assert.deepEqual(unavailable?.windows, [], '失败不携带任何窗口')
  assert.deepEqual(unavailable?.unavailable, { reason: 'probeFailed', code: 'timeout' })
  assert.equal(normalizeQuotaSnapshot({ checkedAt: 'bad', windows: [] }), null)
  assert.equal(normalizeQuotaSnapshot('nope'), null)
})

test('归一化：不认识的 unavailable 原因落到 probeFailed，未知 code 丢弃（不冒充别的失败）', () => {
  const snap = normalizeQuotaSnapshot({
    checkedAt: CHECKED,
    windows: [],
    unavailable: { reason: 'something-new', code: 'invented' },
  })
  assert.deepEqual(snap?.unavailable, { reason: 'probeFailed' })
})

test('账户身份键：邮箱归一、工作区、凭据指纹；切换账户两侧都有身份且不同才算变化', () => {
  const snap = (over: Partial<QuotaSnapshot>): QuotaSnapshot => ({ checkedAt: CHECKED, windows: [], ...over })
  assert.equal(quotaAccountKey(snap({ account: { email: 'A@Example.com' } })), 'email:a@example.com')
  assert.equal(quotaAccountKey(snap({ account: { workspaceId: 'ws-1' } })), 'workspace:ws-1')
  assert.equal(quotaAccountKey(snap({ credentialFingerprint: 'deadbeef' })), 'cred:deadbeef')
  assert.equal(quotaAccountKey(snap({})), null)
  const a = snap({ account: { email: 'a@example.com' } })
  const b = snap({ account: { email: 'b@example.com' } })
  const same = snap({ account: { email: 'A@EXAMPLE.COM' } })
  assert.equal(quotaAccountsDiffer(a, b), true)
  assert.equal(quotaAccountsDiffer(a, same), false)
  assert.equal(quotaAccountsDiffer(a, snap({})), false, '没有身份线索不据此判变化')
})

test('周期/时长/重置倒计时：按真实分钟数推导，缺失时不猜', () => {
  const win = (over: Partial<QuotaWindow>): QuotaWindow => ({
    id: 'w',
    kind: 'session',
    usedPercent: 10,
    ...over,
  })
  assert.deepEqual(quotaPeriodOf(win({ windowDurationMins: 300 })), { unit: 'hours', value: 5 })
  assert.deepEqual(quotaPeriodOf(win({ windowDurationMins: 10080 })), { unit: 'days', value: 7 })
  assert.deepEqual(quotaPeriodOf(win({ windowDurationMins: 43200 })), { unit: 'days', value: 30 })
  assert.deepEqual(quotaPeriodOf(win({ windowDurationMins: 90 })), { unit: 'minutes', value: 90 })
  assert.deepEqual(quotaPeriodOf(win({ kind: 'weekly' })), { kind: 'weekly' })
  assert.equal(clampQuotaPercent(12.34), 12.3)
  assert.deepEqual(quotaDurationParts(2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000 + 30_000), {
    days: 2,
    hours: 3,
    minutes: 4,
  })
  assert.deepEqual(quotaResetCountdown(undefined, 0), null)
  assert.deepEqual(quotaResetCountdown('2026-12-20T10:00:00.000Z', Date.parse(CHECKED)), { kind: 'now' })
  assert.deepEqual(
    quotaResetCountdown('2026-12-20T10:00:30.000Z', Date.parse(CHECKED)),
    { kind: 'soon' },
  )
  assert.deepEqual(quotaResetCountdown('2026-12-20T12:05:00.000Z', Date.parse(CHECKED)), {
    kind: 'in',
    ms: 2 * 3_600_000 + 5 * 60_000,
  })
})

test('提示键：失败/缺失各有一句话，有真实窗口时不报提示', () => {
  assert.equal(
    quotaNoticeMsgId(makeUnavailableQuota(CHECKED, 'unsupported', 'http-provider')),
    'ui.ai.quota.notice.http',
  )
  assert.equal(
    quotaNoticeMsgId(makeUnavailableQuota(CHECKED, 'probeFailed', 'timeout')),
    'ui.ai.quota.notice.timeout',
  )
  assert.equal(
    quotaNoticeMsgId(makeUnavailableQuota(CHECKED, 'account-changed')),
    'ui.ai.quota.notice.accountChanged',
  )
  assert.equal(quotaNoticeMsgId(makeUnavailableQuota(CHECKED, 'unsupported')), 'ui.ai.quota.notice.unsupported')
  assert.equal(
    quotaNoticeMsgId({ checkedAt: CHECKED, windows: [] }),
    'ui.ai.quota.notice.empty',
  )
  const good: QuotaSnapshot = {
    checkedAt: CHECKED,
    windows: [{ id: 'session', kind: 'session', usedPercent: 10 }],
  }
  assert.equal(quotaNoticeMsgId(good), null)
})

test('Codex 额度映射：primary/secondary 按真实窗口长度定周期，带重置时间与账户身份', () => {
  const response = {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1797742406 },
      secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1798329206 },
      planType: 'plus',
      individualLimit: null,
    },
    rateLimitsByLimitId: { codex: null },
    accountId: 'ws-account',
  }
  const snap = codexQuotaFromRateLimits({
    checkedAt: CHECKED,
    response,
    account: { email: 'a@example.com', credentialFingerprint: 'f00d' },
  })
  assert.equal(snap.windows.length, 2)
  assert.deepEqual(snap.windows.map((w) => [w.id, w.kind, w.windowDurationMins, w.usedPercent]), [
    ['primary', 'session', 300, 10],
    ['secondary', 'weekly', 10080, 2],
  ])
  assert.equal(snap.windows[0]!.resetsAt, new Date(1797742406 * 1000).toISOString())
  assert.deepEqual(snap.account, {
    email: 'a@example.com',
    plan: 'Plus',
    workspaceId: 'ws-account',
  })
  assert.equal(snap.credentialFingerprint, 'f00d')
})

test('Codex 额度映射：Free/Go 的 primary 缺长度时按月度；individualLimit 换算已用百分比', () => {
  const snap = codexQuotaFromRateLimits({
    checkedAt: CHECKED,
    response: {
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          planType: 'free',
          primary: { usedPercent: 30 },
          secondary: { usedPercent: 5 },
          individualLimit: { remainingPercent: 25, resetsAt: 1797742406 },
        },
      },
      accountId: 'ws-account',
    },
  })
  const primary = snap.windows.find((w) => w.id === 'primary')!
  assert.equal(primary.kind, 'monthly')
  assert.equal(primary.windowDurationMins, 43200)
  assert.equal(primary.resetsAt, undefined, '没给重置时间不造')
  const individual = snap.windows.find((w) => w.id === 'individual')!
  assert.equal(individual.kind, 'monthly')
  assert.equal(individual.usedPercent, 75)
  assert.equal(individual.resetsAt, new Date(1797742406 * 1000).toISOString())
  // 次级窗口仍是周窗口
  assert.equal(snap.windows.find((w) => w.id === 'secondary')!.kind, 'weekly')
})

test('Codex 额度映射：模型专属 limit 不进主额度；坏响应报失败且无窗口', () => {
  const scoped = codexQuotaFromRateLimits({
    checkedAt: CHECKED,
    response: {
      rateLimitsByLimitId: { codex: { limitId: 'codex_other', primary: { usedPercent: 99 } } },
    },
  })
  assert.deepEqual(scoped.windows, [])
  assert.equal(scoped.unavailable, undefined)

  const bad = codexQuotaFromRateLimits({ checkedAt: CHECKED, response: null })
  assert.deepEqual(bad.windows, [])
  assert.deepEqual(bad.unavailable, { reason: 'probeFailed', code: 'bad-response' })
})

test('Codex 原生配额路由：只对 ChatGPT 登录且走官方 OpenAI 端点时读', () => {
  const chatgpt = { account: { type: 'chatgpt', email: 'a@example.com', planType: 'pro' }, requiresOpenaiAuth: true }
  const cases: readonly [string, unknown, unknown, boolean][] = [
    ['default route', chatgpt, {}, true],
    ['openai base url', chatgpt, { openai_base_url: 'https://chatgpt.com/x' }, true],
    ['proxy url', chatgpt, { openai_base_url: 'https://proxy.example.com' }, false],
    [
      'custom provider',
      chatgpt,
      { model_provider: 'hub', model_providers: { hub: { base_url: 'https://hub.example.com/v1' } } },
      false,
    ],
    ['unknown provider id', chatgpt, { model_provider: 'missing' }, false],
    ['unreadable config', chatgpt, null, false],
    ['login not required', { ...chatgpt, requiresOpenaiAuth: false }, {}, false],
    ['api key', { account: { type: 'apiKey' }, requiresOpenaiAuth: true }, {}, false],
  ]
  for (const [name, account, config, expected] of cases) {
    assert.equal(codexRoutesSpendNativeQuota(account, config), expected, name)
  }
})

test('Claude 额度映射：5h/周/模型作用域/额外额度；没订阅就明说不支持', () => {
  const usage = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 12.5, resets_at: '2026-12-20T15:00:00.000Z' },
      seven_day: { utilization: 40, resets_at: null },
      model_scoped: [{ display_name: 'Fable', utilization: 80, resets_at: '2026-12-25T00:00:00+00:00' }],
      extra_usage: { is_enabled: true, used_credits: 30, monthly_limit: 120 },
    },
  }
  const snap = claudeQuotaFromUsage({
    checkedAt: CHECKED,
    usage,
    account: { email: 'a@example.com', subscriptionType: 'pro' },
    credentialFingerprint: 'claude-fp',
  })
  assert.equal(snap.windows.length, 4)
  assert.deepEqual(
    snap.windows.map((w) => [w.id, w.kind, w.usedPercent]),
    [
      ['five_hour', 'session', 12.5],
      ['seven_day', 'weekly', 40],
      ['seven_day_fable', 'weekly', 80],
      ['monthly_spend', 'monthly', 25],
    ],
  )
  assert.equal(snap.windows[0]!.windowDurationMins, 300)
  assert.equal(snap.windows[0]!.resetsAt, '2026-12-20T15:00:00.000Z')
  assert.equal(snap.windows[1]!.resetsAt, undefined)
  assert.equal(snap.windows[2]!.scope, 'Fable')
  assert.deepEqual(snap.account, { email: 'a@example.com', plan: 'Pro' })
  assert.equal(snap.credentialFingerprint, 'claude-fp')

  const noSub = claudeQuotaFromUsage({
    checkedAt: CHECKED,
    usage: { rate_limits_available: false, rate_limits: null },
    account: { tokenSource: 'ANTHROPIC_AUTH_TOKEN' },
  })
  assert.deepEqual(noSub.windows, [])
  assert.deepEqual(noSub.unavailable, { reason: 'unsupported', code: 'claude-no-subscription' })

  const malformed = claudeQuotaFromUsage({
    checkedAt: CHECKED,
    usage: { rate_limits_available: true, rate_limits: null },
  })
  assert.deepEqual(malformed.unavailable, { reason: 'probeFailed', code: 'bad-response' })

  const empty = claudeQuotaFromUsage({
    checkedAt: CHECKED,
    usage: { rate_limits_available: true, rate_limits: {} },
  })
  assert.deepEqual(empty.windows, [])
  assert.equal(empty.unavailable, undefined, '成功但没窗口 ≠ 编造一个 0%')
})

test('Claude 额度映射：货币/刻度不一致的 spend 百分比不算，退回 extra_usage', () => {
  const snap = claudeQuotaFromUsage({
    checkedAt: CHECKED,
    usage: {
      rate_limits_available: true,
      rate_limits: {
        spend: {
          enabled: true,
          used: { amount_minor: 100, currency: 'USD', exponent: 2 },
          limit: { amount_minor: 1000, currency: 'EUR', exponent: 2 },
        },
        extra_usage: { is_enabled: true, used_credits: 5, monthly_limit: 20 },
      },
    },
  })
  assert.equal(snap.windows.find((w) => w.id === 'monthly_spend')!.usedPercent, 25)
})

test('OpenCode Go 额度映射：rolling/weekly/monthly + 凭据指纹；坏响应不造窗口', () => {
  const snap = openCodeQuotaFromUsage({
    checkedAt: CHECKED,
    body: {
      usage: {
        rolling: { percent: 15, resetsAt: '2026-12-20T15:00:00Z' },
        weekly: { percent: 4, resetsAt: '2026-12-27T00:00:00Z' },
        monthly: { percent: 1, resetsAt: '2027-01-01T00:00:00Z' },
      },
    },
    credentialFingerprint: 'fp-opencode',
  })
  assert.deepEqual(snap.windows.map((w) => [w.id, w.kind, w.usedPercent, w.windowDurationMins]), [
    ['go_rolling', 'session', 15, 300],
    ['go_weekly', 'weekly', 4, 10080],
    ['go_monthly', 'monthly', 1, undefined],
  ])
  assert.equal(snap.credentialFingerprint, 'fp-opencode')
  assert.equal(snap.windows[0]!.resetsAt, '2026-12-20T15:00:00.000Z')

  const partial = openCodeQuotaFromUsage({ checkedAt: CHECKED, body: { usage: { rolling: { percent: 50 } } } })
  assert.deepEqual(partial.windows.map((w) => [w.id, w.usedPercent]), [['go_rolling', 50]])

  const bad = openCodeQuotaFromUsage({ checkedAt: CHECKED, body: { usage: { rolling: { percent: 'x' } } } })
  assert.deepEqual(bad.windows, [])
  assert.deepEqual(bad.unavailable, { reason: 'probeFailed', code: 'bad-response' })
})

test('Codex auth.json 账户提示只取不透明 id，不透出 token 原文', () => {
  const hint = codexAuthAccountHint(
    JSON.stringify({
      tokens: { account_id: 'acct-1', access_token: 'secret-access', refresh_token: 'secret-refresh' },
    }),
  )
  assert.equal(hint, 'acct-1')
  assert.equal(hint?.includes('secret'), false)
  assert.equal(codexAuthAccountHint('not json'), null)
  assert.equal(codexAuthAccountHint(undefined), null)
})

test('按当前模型过滤额度窗口：模型作用域窗口只给命中的模型，普通窗口始终保留', () => {
  const snapshot: QuotaSnapshot = {
    checkedAt: CHECKED,
    windows: [
      { id: 'five_hour', kind: 'session', usedPercent: 10 },
      { id: 'seven_day', kind: 'weekly', usedPercent: 20 },
      { id: 'seven_day_fable', kind: 'weekly', scope: 'Fable', usedPercent: 30 },
    ],
  }
  assert.deepEqual(
    filterQuotaWindowsForModel(snapshot, 'claude-fable-5-1').windows.map((w) => w.id),
    ['five_hour', 'seven_day', 'seven_day_fable'],
  )
  assert.deepEqual(
    filterQuotaWindowsForModel(snapshot, 'claude-sonnet-4-6').windows.map((w) => w.id),
    ['five_hour', 'seven_day'],
  )
  assert.deepEqual(
    filterQuotaWindowsForModel(snapshot, null).windows.map((w) => w.id),
    ['five_hour', 'seven_day'],
  )
  const plain: QuotaSnapshot = {
    checkedAt: CHECKED,
    windows: [{ id: 'primary', kind: 'session', usedPercent: 10 }],
  }
  assert.equal(filterQuotaWindowsForModel(plain, 'gpt-x'), plain, '无作用域窗口时不重建')
})

test('邮箱默认遮蔽：确定性替换字母且保留 @ . - _ 结构，与原文不同', () => {
  const email = 'alice.smith+tag@example-domain.co'
  const masked = maskQuotaEmail(email)
  assert.equal(masked.length, email.length)
  assert.equal(masked === email, false)
  assert.equal(masked.includes('alice'), false)
  for (let i = 0; i < email.length; i += 1) {
    if ('@.-_'.includes(email[i]!)) assert.equal(masked[i], email[i])
  }
  assert.equal(maskQuotaEmail(email), masked, '同一输入稳定遮蔽')
  assert.equal(maskQuotaEmail(''), '')
})

test('助手额度短提示：加载外的无订阅/不支持/错误分别映射，有窗口不提示', () => {
  const of = (snapshot: QuotaSnapshot) => quotaShortNotice(snapshot)
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'unsupported', 'claude-no-subscription')), {
    state: 'no-subscription',
    msgId: 'ui.ai.assistant.quota.noSubscription',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'unsupported', 'opencode-no-go')), {
    state: 'no-subscription',
    msgId: 'ui.ai.assistant.quota.noSubscription',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'unsupported', 'http-provider')), {
    state: 'unsupported',
    msgId: 'ui.ai.assistant.quota.unsupported',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'unsupported', 'agent-unsupported')), {
    state: 'unsupported',
    msgId: 'ui.ai.assistant.quota.unsupported',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'probeFailed', 'timeout')), {
    state: 'error',
    msgId: 'ui.ai.assistant.quota.error',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'not-logged-in', 'no-credentials')), {
    state: 'not-logged-in',
    msgId: 'ui.ai.assistant.quota.notLoggedIn',
  })
  assert.deepEqual(of(makeUnavailableQuota(CHECKED, 'account-changed')), {
    state: 'account-changed',
    msgId: 'ui.ai.assistant.quota.accountChanged',
  })
  assert.deepEqual(of({ checkedAt: CHECKED, windows: [] }), {
    state: 'empty',
    msgId: 'ui.ai.assistant.quota.empty',
  })
  assert.equal(of({ checkedAt: CHECKED, windows: [{ id: 'w', kind: 'session', usedPercent: 1 }] }), null)
})

test('文案：额度页与所有失败提示中英文齐全（不留半截字典）', () => {
  const ids = new Set<string>([
    'ui.ai.tab.quota',
    'ui.ai.quota.title',
    'ui.ai.quota.hint',
    'ui.ai.quota.refresh',
    'ui.ai.quota.refreshAll',
    'ui.ai.quota.loading',
    'ui.ai.quota.checkedAt',
    'ui.ai.quota.usedRemaining',
    'ui.ai.quota.resetAt',
    'ui.ai.quota.resetAtIn',
    'ui.ai.quota.resetNow',
    'ui.ai.quota.resetSoon',
    'ui.ai.quota.period.minutes',
    'ui.ai.quota.period.hours',
    'ui.ai.quota.period.days',
    'ui.ai.quota.kind.session',
    'ui.ai.quota.kind.weekly',
    'ui.ai.quota.kind.monthly',
    'ui.ai.quota.kind.other',
    'ui.ai.quota.dur.daysHours',
    'ui.ai.quota.dur.hoursMinutes',
    'ui.ai.quota.dur.minutes',
    'ui.ai.quota.workspace',
    'ui.ai.quota.empty',
    'ui.ai.quota.notice.empty',
    'ui.ai.assistant.quota',
    'ui.ai.assistant.quota.open',
    'ui.ai.assistant.quota.refresh',
    'ui.ai.assistant.quota.loading',
    'ui.ai.assistant.quota.noSubscription',
    'ui.ai.assistant.quota.unsupported',
    'ui.ai.assistant.quota.error',
    'ui.ai.assistant.quota.notLoggedIn',
    'ui.ai.assistant.quota.accountChanged',
    'ui.ai.assistant.quota.empty',
    'ui.ai.assistant.quota.remaining',
    'ui.ai.assistant.quota.resetsIn',
    'ui.ai.assistant.quota.resetsNow',
    'ui.ai.assistant.quota.resetsSoon',
    'ui.ai.assistant.quota.dur.daysHours',
    'ui.ai.assistant.quota.dur.hoursMinutes',
    'ui.ai.assistant.quota.dur.minutes',
    'ui.ai.assistant.quota.tooltip',
    'ui.ai.assistant.quota.tooltipNoReset',
    'ui.ai.assistant.quota.revealEmail',
    'ui.ai.assistant.quota.hideEmail',
    'ui.ai.assistant.quota.emailAria',
    'ui.ai.assistant.quota.noProviders',
    'ui.ai.assistant.quota.current',
  ])
  const reasons = ['unsupported', 'probeFailed', 'not-logged-in', 'account-changed'] as const
  const codes = [
    'http-provider',
    'agent-unsupported',
    'no-bridge',
    'not-installed',
    'timeout',
    'network',
    'auth',
    'codex-api-key',
    'codex-custom-route',
    'claude-no-subscription',
    'opencode-no-go',
    'no-credentials',
  ] as const
  for (const reason of reasons) {
    const id = quotaNoticeMsgId(makeUnavailableQuota(CHECKED, reason))
    assert.ok(id)
    ids.add(id)
  }
  for (const code of codes) {
    const reason = code === 'no-credentials' ? 'not-logged-in' : code === 'codex-api-key' || code === 'codex-custom-route' || code === 'claude-no-subscription' || code === 'opencode-no-go' || code === 'http-provider' || code === 'agent-unsupported' || code === 'no-bridge' ? 'unsupported' : 'probeFailed'
    const id = quotaNoticeMsgId(makeUnavailableQuota(CHECKED, reason, code))
    assert.ok(id)
    ids.add(id)
  }
  for (const id of ids) {
    assert.ok(id in MSG, `中文缺 ${id}`)
    assert.ok(id in MSG_EN, `英文缺 ${id}`)
  }
})
