/**
 * 本机 HTTP 基座的传输层验收：Host 白名单、Bearer、命名空间白名单、状态映射、
 * 体积上限、库寻址参数与宿主不可达 503。业务正确性在 dispatcher/api-commands 的单测里，这里只钉传输。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { createApiServer } from '../electron/api-server.ts'
import { MachineGateway } from '../electron/machine-gateway.ts'

const LIB = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

interface Resp {
  status: number
  body: { ok?: boolean; error?: { code?: string } }
  headers: Record<string, string | string[] | undefined>
}

function call(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer },
): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'POST',
        path: opts.path ?? '/v1/invoke',
        headers: opts.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          try {
            resolve({
              status: res.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Resp['body'],
              headers: res.headers,
            })
          } catch {
            resolve({ status: res.statusCode ?? 0, body: {}, headers: res.headers })
          }
        })
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

const AUTH = { authorization: 'Bearer test-token' }
const env = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ command: 'core.api/insert-markdown', args: { markdown: 'x' }, ...extra })

interface AuditEntry {
  at: number
  clientId: string | null
  libraryId: string | null
  command: string | null
  ok: boolean
  error: string | null
  fp: string | null
  args?: string
}

async function withServer(
  fn: (port: number, calls: unknown[], audits: AuditEntry[], targets: string[]) => Promise<void>,
  opts?: {
    logArgs?: boolean
    lastOpenedId?: string | null
    putAsset?: (bytes: Uint8Array, mime: string, name?: string) => Promise<{ ok: true; result: unknown } | { ok: false; error: { code: string; message: string } } | null>
    mcpToken?: (token: string) => { scope: 'read' | 'write'; action?: string; proposal?: boolean; libraryId?: string } | null
  },
): Promise<void> {
  const calls: unknown[] = []
  const audits: AuditEntry[] = []
  const targets: string[] = []
  const machine = new MachineGateway({
    registry: () => ({
      libraries: [
        { id: LIB, dir: `/libs/${LIB}`, name: 'A' },
        { id: OTHER, dir: `/libs/${OTHER}`, name: 'B' },
      ],
      lastOpenedId: opts?.lastOpenedId === undefined ? LIB : opts.lastOpenedId,
    }),
    hosts: {
      forwardApi: async (libraryId, envelope) => {
        targets.push(libraryId)
        calls.push(envelope)
        const e = envelope as { args?: { __null?: boolean; __err?: string } }
        if (e.args?.__null) return null
        if (e.args?.__err) return { ok: false, error: { code: e.args.__err, message: 'm' } }
        return { ok: true, result: { rootIds: ['r1'] } }
      },
      forwardAssetPut: async (libraryId, bytes, mime, name) => {
        targets.push(libraryId)
        if (!opts?.putAsset) return null
        return opts.putAsset(bytes, mime, name)
      },
    },
  })
  const server = createApiServer({
    machine,
    token: () => 'test-token',
    audit: (e) => void audits.push(e),
    ...(opts?.logArgs ? { logArgs: () => true } : {}),
    ...(opts?.mcpToken ? { mcpToken: opts.mcpToken } : {}),
  })
  const port = await server.listen(0)
  try {
    await fn(port, calls, audits, targets)
  } finally {
    await server.close()
  }
}

test('鉴权与 Host：无 token 与错 token 401、外来 Host 403（都先进不了转发）', async () => {
  await withServer(async (port, calls) => {
    assert.equal((await call(port, { body: env() })).status, 401)
    assert.equal((await call(port, { headers: { authorization: 'Bearer wrong' }, body: env() })).status, 401)
    const evil = await call(port, { headers: { ...AUTH, host: 'evil.example' }, body: env() })
    assert.equal(evil.status, 403)
    assert.equal(evil.body.error?.code, 'forbidden-host')
    assert.equal(calls.length, 0)
  })
})

test('路径与方法：非 /v1/invoke 404、非 POST 405', async () => {
  await withServer(async (port) => {
    assert.equal((await call(port, { headers: AUTH, path: '/v1/other', body: env() })).status, 404)
    assert.equal((await call(port, { headers: AUTH, method: 'GET' })).status, 405)
  })
})

test('命名空间：非 core.api 命令 403 且不转发', async () => {
  await withServer(async (port, calls) => {
    const r = await call(port, {
      headers: AUTH,
      body: JSON.stringify({ command: 'core.editor/paste-markdown', args: {} }),
    })
    assert.equal(r.status, 403)
    assert.equal(r.body.error?.code, 'forbidden')
    assert.equal(calls.length, 0)
  })
})

test('正常往返 200；宿主不可达 503；错误码映射 not-found 404 / 冲突 409', async () => {
  await withServer(async (port) => {
    const ok = await call(port, { headers: AUTH, body: env() })
    assert.equal(ok.status, 200)
    assert.equal(ok.body.ok, true)

    const none = await call(port, {
      headers: AUTH,
      body: JSON.stringify({ command: 'core.api/insert-markdown', args: { __null: true } }),
    })
    assert.equal(none.status, 503)
    assert.equal(none.body.error?.code, 'host-unavailable')

    const nf = await call(port, {
      headers: AUTH,
      body: JSON.stringify({ command: 'core.api/insert-markdown', args: { __err: 'not-found' } }),
    })
    assert.equal(nf.status, 404)

    const conflict = await call(port, {
      headers: AUTH,
      body: JSON.stringify({ command: 'core.api/insert-markdown', args: { __err: 'idempotency_conflict' } }),
    })
    assert.equal(conflict.status, 409)

    const kindConflict = await call(port, {
      headers: AUTH,
      body: JSON.stringify({ command: 'core.api/ensure-property', args: { __err: 'kind-conflict' } }),
    })
    assert.equal(kindConflict.status, 409)
  })
})

test('CORS：OPTIONS 预检 204 且带放行头，正式响应也带 ACAO（扩展页面代码要能读回执）', async () => {
  await withServer(async (port) => {
    const pre = await call(port, { method: 'OPTIONS', headers: { origin: 'chrome-extension://abc', 'access-control-request-headers': 'authorization' } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers['access-control-allow-origin'], '*')
    const ok = await call(port, { headers: AUTH, body: env() })
    assert.equal(ok.headers['access-control-allow-origin'], '*')
  })
})

test('dev 入参日志：开关开时审计行带 args 预览，关时只有指纹', async () => {
  await withServer(
    async (port, _calls, audits) => {
      await call(port, { headers: AUTH, body: env() })
      assert.equal(audits.length, 1)
      assert.match(audits[0]!.args ?? '', /core\.api\/insert-markdown|markdown/)
      assert.match(audits[0]!.args ?? '', /"markdown":"x"/)
    },
    { logArgs: true },
  )
  await withServer(async (port, _calls, audits) => {
    await call(port, { headers: AUTH, body: env() })
    assert.equal(audits.length, 1)
    assert.equal('args' in audits[0]!, false, '缺省不带入参（审计不记内容）')
    assert.ok(audits[0]!.fp, '指纹照常记')
  })
})

test('体积与坏 JSON：超限 413、解析失败 400', async () => {
  await withServer(async (port) => {
    const big = JSON.stringify({ command: 'core.api/insert-markdown', args: { markdown: 'x'.repeat(2 * 1024 * 1024 + 16) } })
    const tooLarge = await call(port, { headers: AUTH, body: big })
    assert.equal(tooLarge.status, 413)
    assert.equal(tooLarge.body.error?.code, 'payload-too-large')

    const bad = await call(port, { headers: AUTH, body: '{not json' })
    assert.equal(bad.status, 400)
    assert.equal(bad.body.error?.code, 'bad-json')
  })
})

test('GET /v1/commands：需全局 token、返回 http 暴露契约（输入 schema 同源）；非 GET 405', async () => {
  await withServer(async (port) => {
    const noAuth = await call(port, { method: 'GET', path: '/v1/commands' })
    assert.equal(noAuth.status, 401)
    const post = await call(port, { method: 'POST', path: '/v1/commands', headers: AUTH, body: '{}' })
    assert.equal(post.status, 405)
    assert.match(String(post.headers.allow ?? ''), /GET/)
    const list = await call(port, { method: 'GET', path: '/v1/commands', headers: AUTH })
    assert.equal(list.status, 200)
    const body = list.body as unknown as { ok: boolean; result: { apiVersion: string; commands: { name: string; capability: string; version: string; description: string; inputSchema: { type: string; properties: Record<string, unknown> } }[] } }
    assert.equal(body.ok, true)
    assert.equal(body.result.apiVersion, '1')
    const names = body.result.commands.map((c) => c.name)
    assert.equal(names.length, 14)
    assert.ok(names.includes('core.api/find-blocks'))
    assert.ok(names.includes('core.api/propose-run'))
    assert.ok(names.includes('core.api/ensure-tag'))
    assert.equal(names.includes('core.api/schema'), false, '动作袋已拆平')
    for (const c of body.result.commands) {
      assert.ok(['read', 'write'].includes(c.capability), c.name)
      assert.equal(typeof c.version, 'string')
      assert.ok(c.description.length > 10, c.name)
      assert.equal(c.inputSchema.type, 'object', c.name)
      assert.equal(typeof c.inputSchema.properties, 'object', c.name)
    }
    const pre = await call(port, { method: 'OPTIONS', headers: { origin: 'chrome-extension://abc' } })
    assert.match(String(pre.headers['access-control-allow-methods'] ?? ''), /GET/)
  })
})

test('POST /v1/assets：二进制入库（字节/MIME 提示/文件名解码）并回执；审计记 assets/put 与内容指纹', async () => {
  const seen: Array<{ bytes: number[]; mime: string; name?: string }> = []
  await withServer(
    async (port, calls, audits) => {
      const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
      const r = await call(port, {
        path: '/v1/assets',
        headers: { ...AUTH, 'content-type': 'image/png', 'x-qua-filename': encodeURIComponent('封面.png') },
        body: payload,
      })
      assert.equal(r.status, 200)
      const body = r.body as unknown as { ok: boolean; result: { hash: string; url: string } }
      assert.equal(body.ok, true)
      assert.equal(body.result.hash, 'h1')
      assert.equal(body.result.url, 'qua-asset://h1')
      assert.equal(calls.length, 0, '资产上传不走 /v1/invoke 转发')
      assert.equal(seen.length, 1)
      assert.deepEqual(seen[0]!.bytes, [...payload])
      assert.equal(seen[0]!.mime, 'image/png')
      assert.equal(seen[0]!.name, '封面.png')
      assert.equal(audits.length, 1)
      assert.equal(audits[0]!.command, 'assets/put')
      assert.equal(audits[0]!.ok, true)
      assert.ok(audits[0]!.fp)
      const pre = await call(port, { method: 'OPTIONS', path: '/v1/assets', headers: { origin: 'chrome-extension://abc' } })
      assert.equal(pre.status, 204)
      assert.match(String(pre.headers['access-control-allow-headers'] ?? ''), /X-Qua-Filename/)
    },
    {
      putAsset: async (bytes, mime, name) => {
        seen.push({ bytes: [...bytes], mime, ...(name !== undefined ? { name } : {}) })
        return { ok: true, result: { hash: 'h1', url: 'qua-asset://h1' } }
      },
    },
  )
})

test('POST /v1/assets：无 token / 临时 MCP token 401、空 body 400、超限 413、宿主不可达 503、非 POST 405', async () => {
  let called = 0
  await withServer(
    async (port) => {
      const noAuth = await call(port, { path: '/v1/assets', headers: { 'content-type': 'image/png' }, body: 'x' })
      assert.equal(noAuth.status, 401)
      const perRun = await call(port, { path: '/v1/assets', headers: { authorization: 'Bearer run-token' }, body: 'x' })
      assert.equal(perRun.status, 401, 'per-run MCP token 只对 /mcp 有效')
      const empty = await call(port, { path: '/v1/assets', headers: AUTH, body: Buffer.alloc(0) })
      assert.equal(empty.status, 400)
      assert.equal(empty.body.error?.code, 'bad-args')
      const get = await call(port, { method: 'GET', path: '/v1/assets', headers: AUTH })
      assert.equal(get.status, 405)
      assert.match(String(get.headers.allow ?? ''), /POST/)
      const big = await call(port, { path: '/v1/assets', headers: { ...AUTH, 'content-type': 'image/png' }, body: Buffer.alloc(25 * 1024 * 1024 + 1) })
      assert.equal(big.status, 413)
      assert.equal(big.body.error?.code, 'payload-too-large')
    },
    {
      mcpToken: (token) => (token === 'run-token' ? { scope: 'write' } : null),
      putAsset: async () => {
        called += 1
        return null
      },
    },
  )
  assert.equal(called, 0, '鉴权/校验失败的请求不触达渲染层')

  let attempt = 0
  await withServer(
    async (port) => {
      const none = await call(port, { path: '/v1/assets', headers: AUTH, body: 'x' })
      assert.equal(none.status, 503)
      assert.equal(none.body.error?.code, 'host-unavailable')
      const bad = await call(port, { path: '/v1/assets', headers: AUTH, body: 'x' })
      assert.equal(bad.status, 400)
      assert.equal(bad.body.error?.code, 'invalid-value')
    },
    {
      putAsset: async () => {
        attempt += 1
        return attempt === 1 ? null : { ok: false, error: { code: 'invalid-value', message: 'bad image' } }
      },
    },
  )
})

test('库寻址：?library= 选择目标库；缺省只用 lastOpenedId；非法/未知库 404 no-library', async () => {
  await withServer(async (port, calls, audits, targets) => {
    const dflt = await call(port, { headers: AUTH, body: env() })
    assert.equal(dflt.status, 200)
    assert.deepEqual(targets, [LIB])
    assert.equal(audits[0]!.libraryId, LIB)

    const other = await call(port, { path: `/v1/invoke?library=${OTHER}`, headers: AUTH, body: env() })
    assert.equal(other.status, 200)
    assert.deepEqual(targets, [LIB, OTHER])
    assert.equal(audits[1]!.libraryId, OTHER)
    const forwarded = calls[1] as { args?: Record<string, unknown> }
    assert.deepEqual(forwarded.args, { markdown: 'x' }, '库 id 只在网关寻址，不进 args')

    const badShape = await call(port, { path: '/v1/invoke?library=not-a-library', headers: AUTH, body: env() })
    assert.equal(badShape.status, 404)
    assert.equal(badShape.body.error?.code, 'no-library')
    assert.equal(audits[2]!.libraryId, null)
    assert.equal(audits[2]!.error, 'no-library')

    const missing = await call(port, { path: `/v1/invoke?library=${'f'.repeat(32)}`, headers: AUTH, body: env() })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error?.code, 'no-library')

    const empty = await call(port, { path: '/v1/invoke?library=', headers: AUTH, body: env() })
    assert.equal(empty.status, 404)
    assert.equal(empty.body.error?.code, 'no-library')

    const unknownQuery = await call(port, { path: '/v1/invoke?libary=x', headers: AUTH, body: env() })
    assert.equal(unknownQuery.status, 400)
    assert.equal(unknownQuery.body.error?.code, 'bad-args')

    const dup = await call(port, { path: `/v1/invoke?library=${LIB}&library=${OTHER}`, headers: AUTH, body: env() })
    assert.equal(dup.status, 400)
    assert.equal(dup.body.error?.code, 'bad-args')
    assert.equal(calls.length, 2, '解析失败不转发')
  })

  await withServer(
    async (port, _calls, _audits, targets) => {
      const none = await call(port, { headers: AUTH, body: env() })
      assert.equal(none.status, 404)
      assert.equal(none.body.error?.code, 'no-library')
      assert.equal(targets.length, 0)
      const explicit = await call(port, { path: `/v1/invoke?library=${OTHER}`, headers: AUTH, body: env() })
      assert.equal(explicit.status, 200)
      assert.deepEqual(targets, [OTHER])
    },
    { lastOpenedId: null },
  )
})

test('资产上传按同一 ?library= 路由；缺省库不可用则 404 no-library', async () => {
  await withServer(
    async (port, _calls, audits, targets) => {
      const ok = await call(port, {
        path: `/v1/assets?library=${OTHER}`,
        headers: { ...AUTH, 'content-type': 'image/png' },
        body: Buffer.from([1, 2, 3]),
      })
      assert.equal(ok.status, 200)
      assert.deepEqual(targets, [OTHER])
      assert.equal(audits[0]!.libraryId, OTHER)

      const bad = await call(port, {
        path: '/v1/assets?library=bad',
        headers: { ...AUTH, 'content-type': 'image/png' },
        body: Buffer.from([1, 2, 3]),
      })
      assert.equal(bad.status, 404)
      assert.equal(bad.body.error?.code, 'no-library')
    },
    {
      putAsset: async () => ({ ok: true, result: { hash: 'h1', url: 'qua-asset://h1' } }),
    },
  )
})
