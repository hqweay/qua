/**
 * 机器网关寻址验收：`?library=`/`--library` 的库选择只在网关解析一次；
 * 缺省只认注册表 lastOpenedId（不读壳态 active）；绑定库的 per-run token 不跨库；
 * 未知/非法库明确 no-library、宿主不可达 host-unavailable。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MachineGateway, type MachineGatewayDeps, type MachineReply } from '../electron/machine-gateway.ts'
import { isMachineMcpUrl, machineMcpUrl, parseMachineLibraryQuery } from '../src/core/api/addressing.ts'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const MISSING = 'f'.repeat(32)

function fixture(overrides: Partial<MachineGatewayDeps> = {}) {
  const calls: { kind: 'invoke' | 'asset'; libraryId: string; envelope?: unknown; action?: string; bytes?: Uint8Array; mime?: string; name?: string }[] = []
  let forwardApiReply: unknown = { ok: true, result: { seen: true } }
  let forwardAssetReply: unknown = { ok: true, result: { hash: 'h1' } }
  const deps: MachineGatewayDeps = {
    registry: () => ({
      libraries: [
        { id: A, dir: `/libs/${A}`, name: 'A' },
        { id: B, dir: `/libs/${B}`, name: 'B' },
      ],
      lastOpenedId: A,
    }),
    hosts: {
      forwardApi: async (libraryId, envelope, action) => {
        calls.push({ kind: 'invoke', libraryId, envelope, ...(action !== undefined ? { action } : {}) })
        return forwardApiReply
      },
      forwardAssetPut: async (libraryId, bytes, mime, name) => {
        calls.push({ kind: 'asset', libraryId, bytes, mime, ...(name !== undefined ? { name } : {}) })
        return forwardAssetReply
      },
    },
    ...overrides,
  }
  const gateway = new MachineGateway(deps)
  return {
    gateway,
    calls,
    setApiReply(reply: unknown) { forwardApiReply = reply },
    setAssetReply(reply: unknown) { forwardAssetReply = reply },
  }
}

test('显式库优先于 lastOpenedId；省略库才回退 lastOpenedId', async () => {
  const { gateway, calls } = fixture()
  const explicit = gateway.resolve({ library: B })
  assert.equal(explicit.ok, true)
  if (!explicit.ok) return
  assert.equal(explicit.library.id, B)
  assert.equal(explicit.library.dir, `/libs/${B}`)

  const dflt = gateway.resolve({})
  assert.equal(dflt.ok, true)
  if (dflt.ok) assert.equal(dflt.library.id, A)

  const reply = await gateway.invoke(explicit.library, { command: 'core.api/find-blocks', args: {} })
  assert.equal(reply.ok, true)
  assert.deepEqual(calls[0], {
    kind: 'invoke',
    libraryId: B,
    envelope: { command: 'core.api/find-blocks', args: {} },
  })
})

test('只有单库也不猜：lastOpenedId 缺席/失效时返回 no-library', () => {
  const one = fixture({
    registry: () => ({ libraries: [{ id: A, dir: `/libs/${A}` }], lastOpenedId: null }),
  })
  const noDefault = one.gateway.resolve({})
  assert.equal(noDefault.ok, false)
  if (!noDefault.ok) {
    assert.equal(noDefault.reply.ok, false)
    if (!noDefault.reply.ok) assert.equal(noDefault.reply.error.code, 'no-library')
  }
  assert.equal(one.gateway.resolve({ library: A }).ok, true)

  const stale = fixture({
    registry: () => ({ libraries: [{ id: A, dir: `/libs/${A}` }], lastOpenedId: B }),
  })
  const staleResult = stale.gateway.resolve({})
  assert.equal(staleResult.ok, false)
  if (!staleResult.ok && !staleResult.reply.ok) assert.equal(staleResult.reply.error.code, 'no-library')
})

test('未知/非法/空库 id 返回 no-library 且不触达宿主', async () => {
  const { gateway, calls } = fixture()
  for (const library of [MISSING, 'not-a-library-id', '', 'A'.repeat(32)]) {
    const r = gateway.resolve({ library })
    assert.equal(r.ok, false, JSON.stringify(library))
    if (!r.ok) {
      assert.equal(r.reply.ok, false)
      if (!r.reply.ok) assert.equal(r.reply.error.code, 'no-library', JSON.stringify(library))
    }
  }
  assert.equal(calls.length, 0)
})

test('per-run 绑定库：省略请求用绑定库（不落 lastOpenedId）；显式给别的库 forbidden', async () => {
  const { gateway, calls } = fixture()
  const bound = gateway.resolve({ boundLibraryId: B })
  assert.equal(bound.ok, true)
  if (bound.ok) assert.equal(bound.library.id, B)

  const matching = gateway.resolve({ library: B, boundLibraryId: B })
  assert.equal(matching.ok, true)

  const mismatched = gateway.resolve({ library: A, boundLibraryId: B })
  assert.equal(mismatched.ok, false)
  if (!mismatched.ok && !mismatched.reply.ok) assert.equal(mismatched.reply.error.code, 'forbidden')

  const invalid = gateway.resolve({ library: 'garbage', boundLibraryId: B })
  assert.equal(invalid.ok, false)
  if (!invalid.ok && !invalid.reply.ok) assert.equal(invalid.reply.error.code, 'no-library')

  if (bound.ok) await gateway.invoke(bound.library, { command: 'core.api/find-blocks', args: {} })
  assert.equal(calls[0]?.libraryId, B)
})

test('宿主不可达统一为 host-unavailable；宿主业务错误原样回传；资产也按目标库转发', async () => {
  const { gateway, calls, setApiReply, setAssetReply } = fixture()
  const target = gateway.resolve({ library: B })
  assert.equal(target.ok, true)
  if (!target.ok) return

  setApiReply(null)
  let reply: MachineReply = await gateway.invoke(target.library, { command: 'core.api/find-blocks', args: {} })
  assert.equal(reply.ok, false)
  if (!reply.ok) assert.equal(reply.error.code, 'host-unavailable')

  setApiReply({ ok: false, error: { code: 'not-found', message: 'missing' } })
  reply = await gateway.invoke(target.library, { command: 'core.api/get-block', args: {} })
  assert.equal(reply.ok, false)
  if (!reply.ok) assert.deepEqual(reply.error, { code: 'not-found', message: 'missing' })

  setAssetReply(null)
  let asset: MachineReply = await gateway.putAsset(target.library, new Uint8Array([1, 2]), 'image/png', 'a.png')
  assert.equal(asset.ok, false)
  if (!asset.ok) assert.equal(asset.error.code, 'host-unavailable')

  setAssetReply({ ok: true, result: { hash: 'h1' } })
  asset = await gateway.putAsset(target.library, new Uint8Array([1, 2]), 'image/png', 'a.png')
  assert.equal(asset.ok, true)
  assert.equal(calls[0]?.libraryId, B)
  assert.equal(calls.at(-1)?.kind, 'asset')
  assert.equal(calls.at(-1)?.libraryId, B)
})

test('地址参数只有一份：无 query 或单 library；重复/未知参数拒绝；URL 生成带编码库 id', () => {
  assert.deepEqual(parseMachineLibraryQuery(new URLSearchParams('')), { ok: true })
  assert.deepEqual(parseMachineLibraryQuery(new URLSearchParams('library=a')), { ok: true, library: 'a' })
  assert.deepEqual(parseMachineLibraryQuery(new URLSearchParams('library=')), { ok: true, library: '' })
  for (const q of ['foo=1', 'library=a&library=b', 'library=a&foo=1']) {
    const r = parseMachineLibraryQuery(new URLSearchParams(q))
    assert.equal(r.ok, false, q)
    if (!r.ok) assert.equal(r.code, 'bad-args')
  }
  assert.equal(machineMcpUrl(31415), 'http://127.0.0.1:31415/mcp')
  assert.equal(machineMcpUrl(31415, A), `http://127.0.0.1:31415/mcp?library=${A}`)
  assert.equal(machineMcpUrl(31415, ''), 'http://127.0.0.1:31415/mcp')
  assert.equal(isMachineMcpUrl(machineMcpUrl(31415, A)), true)
  assert.equal(isMachineMcpUrl('http://127.0.0.1:31415/mcp'), true)
  assert.equal(isMachineMcpUrl('https://127.0.0.1:31415/mcp?library=a'), true)
  for (const bad of [
    'http://127.0.0.1:31415/mcp?foo=1',
    'http://127.0.0.1:31415/mcp?library=a&library=b',
    'http://127.0.0.1:31415/mcp#x',
    'http://u:p@127.0.0.1:31415/mcp',
    'ftp://127.0.0.1:31415/mcp',
  ]) {
    assert.equal(isMachineMcpUrl(bad), false, bad)
  }
})
