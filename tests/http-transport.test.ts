/**
 * 主进程出站 HTTP 的传输缝：trace 只记形状、夹具按 `METHOD host+path` 命中。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHttpTransports, type Transport } from '../electron/net/transport.ts'

function recorder(): { out: string[]; sink: (line: string) => void } {
  const out: string[] = []
  return { out, sink: (line) => out.push(line) }
}

function fixtureFile(table: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'qua-http-'))
  const file = join(dir, 'fixtures.json')
  writeFileSync(file, JSON.stringify(table))
  return file
}

test('trace meta：只记 method/host+path/status，query 与 headers 不进', async () => {
  const { out, sink } = recorder()
  const base: Transport = async () => new Response('{}', { status: 200, headers: { 'content-length': '2' } })
  const http = createHttpTransports({ fetch: base, net: base, trace: 'meta', sink, fixtures: '' })
  await http.fetch('https://api.example.test/v1/chat/completions?X-Amz-Signature=SECRET', {
    method: 'POST',
    headers: { Authorization: 'Bearer SECRET' },
    body: '{"x":1}',
  })
  assert.equal(out.length, 1)
  const line = out[0]!
  assert.match(line, /\[http:fetch\] POST api\.example\.test\/v1\/chat\/completions 200 /)
  assert.match(line, /req=7B res=2B/)
  assert.ok(!line.includes('SECRET'), 'query 与鉴权头不能进 trace')
  assert.ok(!line.includes('Authorization'))
  assert.ok(!line.includes('X-Amz'))
  assert.ok(!line.includes('?'), 'query 整段不进 target')
})

test('trace full：带截断的请求/响应 body', async () => {
  const { out, sink } = recorder()
  const long = 'x'.repeat(3000)
  const base: Transport = async () =>
    new Response(JSON.stringify({ body: long }), { status: 200, headers: { 'content-type': 'application/json' } })
  const http = createHttpTransports({ fetch: base, net: base, trace: 'full', sink, fixtures: '' })
  await http.fetch('https://api.example.test/v1/x', { method: 'POST', body: 'short' })
  const line = out[0]!
  assert.match(line, /req short/)
  assert.ok(line.includes('…'), '超长响应要截断')
  assert.ok(line.length < 5000)
})

test('trace 错误：只记错误类，不记 message（可能带凭据）', async () => {
  const { out, sink } = recorder()
  const base: Transport = async () => {
    throw new TypeError('fetch failed https://x.test/?secret=SECRET')
  }
  const http = createHttpTransports({ fetch: base, net: base, trace: 'meta', sink, fixtures: '' })
  await assert.rejects(http.fetch('https://x.test/a?secret=SECRET'))
  const line = out[0]!
  assert.match(line, /\[http:fetch\] GET x\.test\/a ERR /)
  assert.match(line, /!network/)
  assert.ok(!line.includes('SECRET'))
})

test('夹具：按 METHOD host+path 命中，query 忽略；未命中回落真传输', async () => {
  const file = fixtureFile({
    'POST api.example.test/v1/chat/completions': { status: 200, body: { choices: [] } },
  })
  const base: Transport = async () => new Response('real', { status: 200 })
  const { out, sink } = recorder()
  const http = createHttpTransports({ fetch: base, net: base, trace: 'meta', sink, fixtures: file })
  const hit = await http.fetch('https://api.example.test/v1/chat/completions?signature=SECRET', { method: 'POST' })
  assert.equal(hit.status, 200)
  assert.deepEqual(await hit.json(), { choices: [] })
  assert.match(hit.headers.get('content-type') ?? '', /application\/json/)
  assert.match(out[0]!, /\[http:fetch:fixture\]/, '夹具回复要标出来，别当成真端点')
  const miss = await http.fetch('https://other.test/x')
  assert.equal(await miss.text(), 'real')
  assert.match(out[1]!, /\[http:fetch\] GET other\.test\/x/, '未命中的请求走真传输')
})

test('夹具数组：按次消费，末项重复（重试/分页不必写无限条）', async () => {
  const file = fixtureFile({
    'GET api.example.test/r': [
      { status: 500, raw: 'one' },
      { status: 200, raw: 'two' },
    ],
  })
  const http = createHttpTransports({ fetch: async () => new Response(''), net: async () => new Response(''), trace: 'off', fixtures: file })
  const first = await http.fetch('https://api.example.test/r')
  const second = await http.fetch('https://api.example.test/r')
  const third = await http.fetch('https://api.example.test/r')
  assert.equal(first.status, 500)
  assert.equal(await first.text(), 'one')
  assert.equal(second.status, 200)
  assert.equal(await second.text(), 'two')
  assert.equal(third.status, 200, '末项重复')
  assert.equal(await third.text(), 'two')
})

test('trace 默认关：不产生输出', async () => {
  const { out, sink } = recorder()
  const base: Transport = async () => new Response('ok')
  const http = createHttpTransports({ fetch: base, net: base, trace: 'off', sink, fixtures: '' })
  await http.fetch('https://x.test/')
  assert.deepEqual(out, [])
})
