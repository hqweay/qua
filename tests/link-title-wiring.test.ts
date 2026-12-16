/**
 * 显式「获取标题」的装配流程：目标捕获 → 异步结果回来仍对着同一枚未改动的链接 → 走 set-link。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLinkTitleFetcher, type LinkTitleDeps } from '../src/app/wiring/link-title.ts'
import { MSG, t } from '../src/core/infra/msg.ts'
import type { LinkRun, RunWithId } from '../src/core/model/runs.ts'

type Hit = { run: RunWithId }

function setup(overrides: Partial<LinkTitleDeps> = {}) {
  const runs = new Map<string, Hit>()
  const link = (id: string, url: string, v = url): LinkRun => ({ id, t: 'link', url, v })
  const toasts: { text: string; kind?: string }[] = []
  const writes: { runId: string; url: string; text: string }[] = []
  let writeOk = true
  const fetchCalls: string[] = []
  let resolveFetch: (v: unknown) => void = () => {}
  const deps: LinkTitleDeps = {
    findRun: (id) => runs.get(id) ?? null,
    setLinkTitle: (runId, url, text) => {
      writes.push({ runId, url, text })
      if (!writeOk) return false
      const hit = runs.get(runId)
      if (hit && hit.run.t === 'link') hit.run = { ...hit.run, url, v: text }
      return true
    },
    fetchTitle: (url) => {
      fetchCalls.push(url)
      const deferred = Promise.withResolvers<unknown>()
      resolveFetch = deferred.resolve
      return deferred.promise
    },
    toast: (text, kind) => toasts.push(kind ? { text, kind } : { text }),
    ...overrides,
  }
  const flow = createLinkTitleFetcher(deps)
  return {
    runs,
    link,
    toasts,
    writes,
    fetchCalls,
    flow,
    resolve: (v: unknown) => resolveFetch(v),
    setWriteOk: (ok: boolean) => {
      writeOk = ok
    },
  }
}

const settle = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

test('成功：宿主返回标题 → 走 setLinkTitle 写回 → Done；进行中有单独提示', async () => {
  const s = setup()
  s.runs.set('r1', { run: s.link('r1', 'https://example.com/a', 'https://example.com/a') })
  assert.equal(s.flow('r1'), true)
  assert.equal(s.fetchCalls.length, 1)
  assert.equal(s.fetchCalls[0], 'https://example.com/a')
  assert.ok(s.toasts.some((x) => x.text === t('ui.link.fetchingTitle')))
  s.resolve({ ok: true, title: '  Example   Domain  ' })
  await settle()
  assert.equal(s.writes.length, 1)
  assert.deepEqual(s.writes[0], {
    runId: 'r1',
    url: 'https://example.com/a',
    text: 'Example Domain',
  })
  assert.ok(s.toasts.some((x) => x.text === t('ui.link.fetchTitleDone') && x.kind === 'ok'))
})

test('返回失败 reason：映射到各自文案、不写模型', async () => {
  const cases: [string, string][] = [
    ['blocked', 'ui.link.fetchTitleBlocked'],
    ['redirect', 'ui.link.fetchTitleRedirect'],
    ['timeout', 'ui.link.fetchTitleTimeout'],
    ['network', 'ui.link.fetchTitleNetwork'],
    ['http', 'ui.link.fetchTitleHttp'],
    ['content', 'ui.link.fetchTitleNotHtml'],
    ['too-large', 'ui.link.fetchTitleTooLarge'],
    ['no-title', 'ui.link.fetchTitleNoTitle'],
  ]
  for (const [reason, key] of cases) {
    const s = setup()
    s.runs.set('r1', { run: s.link('r1', 'https://example.com/a') })
    s.flow('r1')
    s.resolve({ ok: false, reason })
    await settle()
    assert.equal(s.writes.length, 0, `${reason} 不该写`)
    assert.ok(
      s.toasts.some((x) => x.text === (MSG[key as keyof typeof MSG] as string) && x.kind === 'warn'),
      `${reason} 应提示 ${key}：${JSON.stringify(s.toasts)}`,
    )
  }
})

test('畸形返回 / fetch 抛错 / 写入被拒：不伪造成功', async () => {
  const bad = setup()
  bad.runs.set('r1', { run: bad.link('r1', 'https://example.com/a') })
  bad.flow('r1')
  bad.resolve({ ok: true, title: 42 })
  await settle()
  assert.equal(bad.writes.length, 0)
  assert.ok(bad.toasts.some((x) => x.text === t('ui.link.fetchTitleFailed')))

  const badReason = setup()
  badReason.runs.set('r1', { run: badReason.link('r1', 'https://example.com/a') })
  badReason.flow('r1')
  badReason.resolve({ ok: false, reason: 'toString' })
  await settle()
  assert.equal(badReason.writes.length, 0)
  assert.ok(badReason.toasts.some((x) => x.text === t('ui.link.fetchTitleFailed')))
  assert.ok(!badReason.toasts.some((x) => /function|native code/.test(x.text)))

  const thrown = setup({ fetchTitle: () => Promise.reject(new Error('boom')) })
  thrown.runs.set('r1', { run: thrown.link('r1', 'https://example.com/a') })
  thrown.flow('r1')
  await settle()
  assert.equal(thrown.writes.length, 0)
  assert.ok(thrown.toasts.some((x) => x.text === t('ui.link.fetchTitleFailed')))

  const refused = setup()
  refused.runs.set('r1', { run: refused.link('r1', 'https://example.com/a') })
  refused.setWriteOk(false)
  refused.flow('r1')
  refused.resolve({ ok: true, title: 'New' })
  await settle()
  assert.equal(refused.writes.length, 1)
  assert.ok(refused.toasts.some((x) => x.text === t('ui.link.fetchTitleFailed') && x.kind === 'warn'))
  assert.ok(!refused.toasts.some((x) => x.text === t('ui.link.fetchTitleDone')))
})

test('异步期间目标变了/没了：不覆盖用户的新内容，给对应提示', async () => {
  const changed = setup()
  changed.runs.set('r1', { run: changed.link('r1', 'https://example.com/a', 'old') })
  changed.flow('r1')
  // 用户删掉重插同一枚？至少显示文字被改了
  const hit = changed.runs.get('r1')!
  hit.run = { ...hit.run, v: 'user edited' } as LinkRun
  changed.resolve({ ok: true, title: 'Fetched' })
  await settle()
  assert.equal(changed.writes.length, 0)
  assert.ok(changed.toasts.some((x) => x.text === t('ui.link.fetchTitleChanged') && x.kind === 'warn'))

  const urlChanged = setup()
  urlChanged.runs.set('r1', { run: urlChanged.link('r1', 'https://example.com/a', 'old') })
  urlChanged.flow('r1')
  const hit2 = urlChanged.runs.get('r1')!
  hit2.run = { ...hit2.run, url: 'https://example.com/b' } as LinkRun
  urlChanged.resolve({ ok: true, title: 'Fetched' })
  await settle()
  assert.equal(urlChanged.writes.length, 0)
  assert.ok(urlChanged.toasts.some((x) => x.text === t('ui.link.fetchTitleChanged')))

  const gone = setup()
  gone.runs.set('r1', { run: gone.link('r1', 'https://example.com/a') })
  gone.flow('r1')
  gone.runs.delete('r1')
  gone.resolve({ ok: true, title: 'Fetched' })
  await settle()
  assert.equal(gone.writes.length, 0)
  assert.ok(gone.toasts.some((x) => x.text === t('ui.link.fetchTitleGone') && x.kind === 'warn'))
})

test('同标题不写；无宿主能力 / 非链目标 / 非法地址都在入口直接拒绝', async () => {
  const same = setup()
  same.runs.set('r1', { run: same.link('r1', 'https://example.com/a', 'Same') })
  same.flow('r1')
  same.resolve({ ok: true, title: 'Same' })
  await settle()
  assert.equal(same.writes.length, 0)
  assert.ok(same.toasts.some((x) => x.text === t('ui.link.fetchTitleSame')))

  const noHost = setup({ fetchTitle: undefined })
  noHost.runs.set('r1', { run: noHost.link('r1', 'https://example.com/a') })
  assert.equal(noHost.flow('r1'), false)
  assert.ok(noHost.toasts.some((x) => x.text === t('ui.link.fetchTitleUnsupported') && x.kind === 'warn'))
  assert.equal(noHost.fetchCalls.length, 0)

  const missing = setup()
  assert.equal(missing.flow('r1'), false)
  assert.ok(missing.toasts.some((x) => x.text === t('ui.link.fetchTitleGone')))

  const badUrl = setup()
  badUrl.runs.set('r1', { run: badUrl.link('r1', 'javascript:alert(1)') })
  assert.equal(badUrl.flow('r1'), false)
  assert.equal(badUrl.fetchCalls.length, 0)
  assert.ok(badUrl.toasts.some((x) => x.text.length > 0))
})

test('同一枚链接并发点两次只发一次请求（在途去重）', async () => {
  const s = setup()
  s.runs.set('r1', { run: s.link('r1', 'https://example.com/a') })
  assert.equal(s.flow('r1'), true)
  assert.equal(s.flow('r1'), true)
  assert.equal(s.fetchCalls.length, 1)
  s.resolve({ ok: true, title: 'Once' })
  await settle()
  assert.equal(s.writes.length, 1)
  // 完成之后可以再次获取（不是永久锁）
  s.flow('r1')
  assert.equal(s.fetchCalls.length, 2)
})
