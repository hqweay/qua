/**
 * **文件夹与 WebDAV 两种存储**：同一份契约跑两遍，再各自查自己的坑。
 *
 * 契约＝引擎真正依赖的那几条（没有 ≠ 失败、列举有序、`startAfter` 严格大于、删不存在的算成功）。
 * WebDAV 用进程内的假服务器，按 RFC 4918 回状态码。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FolderError, FolderStore, syncFolderIn } from '../electron/sync/folder-store.ts'
import { WebDavStore } from '../electron/sync/webdav-store.ts'
import { targetFailureReason, type SyncTarget } from '../electron/sync/target.ts'
import type { Transport } from '../electron/net/transport.ts'

const dirs: string[] = []
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'qua-store-'))
  dirs.push(d)
  return d
}
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const text = (b: Uint8Array | undefined): string | undefined => (b === undefined ? undefined : new TextDecoder().decode(b))

/** 假 WebDAV：目录和文件各一张表；`page` ＝ 一页最多几条（用 `Link` 翻页） */
function fakeDav(opts: { page?: number } = {}) {
  const files = new Map<string, Uint8Array>()
  const cols = new Set<string>(['/dav'])
  const log: string[] = []
  let fail: number | null = null
  const http: Transport = async (input, init) => {
    const url = new URL(String(input))
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '')
    const method = init?.method ?? 'GET'
    log.push(`${method} ${path}`)
    if (new Headers(init?.headers).get('authorization') !== `Basic ${btoa('me:pw')}`) return new Response(null, { status: 401 })
    if (fail !== null) return new Response(null, { status: fail })
    const parent = path.slice(0, path.lastIndexOf('/'))
    if (method === 'MKCOL') {
      if (cols.has(path)) return new Response(null, { status: 405 })
      if (!cols.has(parent)) return new Response(null, { status: 409 })
      cols.add(path)
      return new Response(null, { status: 201 })
    }
    if (method === 'PUT') {
      if (!cols.has(parent)) return new Response(null, { status: 409 })
      files.set(path, new Uint8Array(init!.body as Uint8Array))
      return new Response(null, { status: 201 })
    }
    if (method === 'GET') return files.has(path) ? new Response(files.get(path)! as BodyInit) : new Response(null, { status: 404 })
    if (method === 'DELETE') return new Response(null, { status: files.delete(path) ? 204 : 404 })
    if (method === 'PROPFIND') {
      if (!cols.has(path)) return new Response(null, { status: 404 })
      const under = (p: string): boolean => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/')
      const kids = [...[...cols].filter(under).map((p) => ({ p, dir: true })), ...[...files.keys()].filter(under).map((p) => ({ p, dir: false }))]
      const from = Number(url.searchParams.get('from') ?? 0)
      const size = opts.page ?? Infinity
      const one = ({ p, dir }: { p: string; dir: boolean }): string =>
        `<D:response><D:href>${encodeURI(p)}${dir ? '/' : ''}</D:href><D:propstat><D:prop><D:resourcetype>${dir ? '<D:collection/>' : ''}</D:resourcetype><D:getlastmodified>Mon, 01 Jan 2024 00:00:00 GMT</D:getlastmodified></D:prop></D:propstat></D:response>`
      const body = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${one({ p: path, dir: true })}${kids.slice(from, from + size).map(one).join('')}</D:multistatus>`
      const more = from + size < kids.length
      return new Response(body, { status: 207, headers: more ? { link: `<${url.pathname}?from=${from + size}>; rel="next"` } : {} })
    }
    return new Response(null, { status: 405 })
  }
  return { http, files, cols, log, failWith: (s: number | null) => (fail = s) }
}

const RETRY = { attempts: 2, baseDelayMs: 0, maxDelayMs: 0, totalMs: 1000 }
const dav = (http: Transport, password = 'pw'): WebDavStore =>
  new WebDavStore({ url: 'https://dav.example.test/dav/', username: 'me', password }, { fetch: http, retry: RETRY })

for (const [name, make] of [
  ['文件夹', (): SyncTarget => new FolderStore(scratch())],
  ['WebDAV', (): SyncTarget => dav(fakeDav().http)],
  ['WebDAV（分页）', (): SyncTarget => dav(fakeDav({ page: 2 }).http)],
] as const) {
  test(`${name}：读写删与列举`, async () => {
    const s = make()
    assert.equal(await s.get('lib/meta'), undefined, '没有 ≠ 失败')
    assert.deepEqual(await s.list('logs/'), [])
    assert.deepEqual(await s.listPrefixes('logs/'), [])
    assert.equal(await s.hasAnyObject(), false)

    for (const n of ['000000000003', '000000000001', '000000000002']) await s.put(`logs/dev-a/${n}`, bytes(n))
    await s.put('logs/dev-b/000000000001', bytes('b'))
    await s.put('snapshots/dev-a/000000000004/manifest', bytes('m'))
    await s.put('logs/dev-a/000000000001', bytes('改过'))

    assert.equal(text(await s.get('logs/dev-a/000000000001')), '改过', '同名覆盖')
    assert.deepEqual(await s.list('logs/dev-a/'), ['1', '2', '3'].map((n) => `logs/dev-a/00000000000${n}`), '按名字排好')
    assert.deepEqual(await s.list('logs/dev-a/', { startAfter: 'logs/dev-a/000000000002' }), ['logs/dev-a/000000000003'])
    assert.deepEqual(await s.listPrefixes('logs/'), ['logs/dev-a/', 'logs/dev-b/'])
    assert.deepEqual(await s.list('snapshots/'), ['snapshots/dev-a/000000000004/manifest'], '嵌套的也列得到')
    assert.ok((await s.listWithTime('logs/dev-b/')).every((e) => Number.isFinite(e.at)))
    assert.equal(await s.hasAnyObject(), true)

    await s.delete('logs/dev-b/000000000001')
    await s.delete('logs/dev-b/000000000001')
    await s.deleteMany(['logs/dev-a/000000000001', 'logs/dev-a/000000000002', 'logs/dev-a/000000000009'])
    assert.deepEqual(await s.list('logs/dev-a/'), ['logs/dev-a/000000000003'])
    await s.probe()
  })
}

test('文件夹：整个不见了要报错，绝不自己新建一个空的', async () => {
  const root = scratch()
  const s = new FolderStore(root)
  await s.put('lib/meta', bytes('x'))
  rmSync(root, { recursive: true })
  for (const act of [() => s.get('lib/meta'), () => s.put('lib/meta', bytes('y')), () => s.list(''), () => s.probe()]) {
    await assert.rejects(act, (e: unknown) => e instanceof FolderError && e.code === 'folder-missing')
  }
  assert.equal(existsSync(root), false)
})

test('文件夹：网盘的冲突副本、占位文件、写了一半的都不算', async () => {
  const root = scratch()
  const s = new FolderStore(root)
  await s.put('logs/dev-a/000000000001', bytes('1'))
  for (const n of ['000000000001 (1)', '000000000002.tmp', '.000000000003.icloud', 'desktop.ini']) {
    writeFileSync(join(root, 'logs', 'dev-a', n), 'x')
  }
  assert.deepEqual(await s.list('logs/dev-a/'), ['logs/dev-a/000000000001'])
  assert.equal(readdirSync(join(root, 'logs', 'dev-a')).some((n) => n.endsWith('.tmp') && n !== '000000000002.tmp'), false, '自己不留残件')
  await assert.rejects(s.get('../外面'))
})

test('选文件夹：空的直接用；有别的东西就用里面的 Qua；两台电脑选同一个得到同一层', () => {
  const empty = scratch()
  assert.equal(syncFolderIn(empty), empty)
  const cloud = scratch()
  writeFileSync(join(cloud, '照片.jpg'), '')
  const own = syncFolderIn(cloud)
  assert.equal(own, join(cloud, 'Qua'))
  assert.equal(syncFolderIn(cloud), own)
  assert.equal(syncFolderIn(own), own)
  const used = scratch()
  mkdirSync(join(used, 'lib'))
  writeFileSync(join(used, 'lib', 'meta'), '')
  assert.equal(syncFolderIn(used), used)
})

test('WebDAV：东西都在 Qua 下面；目录只建一次，被人删了会重建', async () => {
  const f = fakeDav()
  const s = dav(f.http)
  await s.put('logs/a/000000000001', bytes('1'))
  await s.put('logs/a/000000000002', bytes('2'))
  assert.ok([...f.files.keys()].every((p) => p.startsWith('/dav/Qua/')))
  assert.equal(f.log.filter((l) => l.startsWith('MKCOL')).length, 3)
  for (const c of [...f.cols]) if (c !== '/dav') f.cols.delete(c)
  await s.put('logs/a/000000000003', bytes('3'))
  assert.ok(f.files.has('/dav/Qua/logs/a/000000000003'))
})

test('WebDAV：失败说得出是哪一种', async () => {
  const f = fakeDav()
  const reason = async (s: WebDavStore): Promise<string> => s.probe().then(() => 'ok', targetFailureReason)
  assert.equal(await reason(dav(f.http, '错的')), 'auth')
  assert.equal(await reason(new WebDavStore({ url: 'https://dav.example.test/没有', username: 'me', password: 'pw' }, { fetch: f.http, retry: RETRY })), 'not-found')
  f.failWith(503)
  assert.equal(await reason(dav(f.http)), 'throttled')
  f.failWith(507)
  assert.equal(await reason(dav(f.http)), 'full')
  assert.equal(await reason(dav(async () => Promise.reject(new TypeError('fetch failed')))), 'network')
})

test('WebDAV：翻页只跟同一个站点，凭据不外带', async () => {
  const seen: string[] = []
  const s = dav(async (input) => {
    seen.push(new URL(String(input)).host)
    return new Response('<D:multistatus xmlns:D="DAV:"></D:multistatus>', { status: 207, headers: { link: '<https://evil.example/x>; rel="next"' } })
  })
  await s.list('logs/')
  assert.deepEqual(seen, ['dav.example.test'])
})
