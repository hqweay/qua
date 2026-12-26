/** 插件市集：GitHub 响应归一、发布约定、zip 预算与解包、主进程网络层（假 net）、出处落盘。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkZipBudget,
  diffPermissions,
  MARKET_ZIP_MAX,
  parseRelease,
  parseRepoInput,
  parseRepoSearch,
  pickReleaseAsset,
  releaseIssue,
  versionNewer,
  versionOfTag,
} from '../src/core/plugin/market.ts'
import { checkPluginFiles, readPluginZip } from '../src/core/plugin/zip-package.ts'
import { isPluginSource, PLUGIN_SOURCE_FILE, type PluginSource } from '../src/core/plugin/manifest.ts'
import { zipOf } from '../src/core/infra/zip.ts'
import { createPluginMarket } from '../electron/market.ts'
import { createPluginStore } from '../electron/plugins.ts'

const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')
const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const manifest = (over: Record<string, unknown> = {}): string => JSON.stringify({ api: 1, id: 'demo', name: '示例', version: '1.0.0', ...over })

test('手输仓库：owner/repo、github:、链接都认；别家宿主与坏形状不认', () => {
  assert.deepEqual(parseRepoInput('hqweay/qua-word-count'), { owner: 'hqweay', repo: 'qua-word-count' })
  assert.deepEqual(parseRepoInput('  github:Owner/Repo.js  '), { owner: 'Owner', repo: 'Repo.js' })
  assert.deepEqual(parseRepoInput('https://github.com/o/r'), { owner: 'o', repo: 'r' })
  assert.deepEqual(parseRepoInput('https://www.github.com/o/r/tree/main?tab=readme#top'), { owner: 'o', repo: 'r' })
  assert.deepEqual(parseRepoInput('github.com/o/r.git'), { owner: 'o', repo: 'r' })
  assert.deepEqual(parseRepoInput('github:o/r'), { owner: 'o', repo: 'r' })
  for (const bad of ['', '   ', 'foo', 'o/', '/r', 'o/..', 'o/.', 'https://gitlab.com/o/r', 'a_b/c', 'o/r x']) {
    assert.equal(parseRepoInput(bad), null, bad)
  }
})

test('版本：数字段按数字比，正式版压过预发布；tag 的 v 前缀可省', () => {
  assert.equal(versionOfTag('v1.2.0'), '1.2.0')
  assert.equal(versionOfTag('1.2.0'), '1.2.0')
  assert.ok(versionNewer('1.10.0', '1.9.0'))
  assert.ok(versionNewer('v2.0.0', '1.9.9'))
  assert.ok(versionNewer('1.0.0', '1.0.0-beta.2'))
  assert.ok(!versionNewer('1.0.0-beta.1', '1.0.0'))
  assert.ok(versionNewer('1.0.0-beta.2', '1.0.0-beta.1'))
  assert.ok(!versionNewer('1.0.0', '1.0.0'))
  assert.ok(!versionNewer('1.0.0', '1.0.1'))
  assert.ok(versionNewer('b', 'a'), '非数字版本退化为字符串次序')
})

test('搜索：过滤归档与 fork，按仓库 id 去重；单个仓库同样过滤', () => {
  const item = (id: number, full: string, extra: Record<string, unknown> = {}) => ({
    id,
    full_name: full,
    stargazers_count: 12,
    description: 'demo',
    pushed_at: '2026-12-20T00:00:00Z',
    html_url: `https://github.com/${full}`,
    ...extra,
  })
  const repos = parseRepoSearch({
    items: [
      item(1, 'a/one'),
      item(1, 'a/one-copy'),
      item(2, 'b/archived', { archived: true }),
      item(3, 'c/fork', { fork: true }),
      item(4, 'd/two', { description: null }),
      { id: 5, full_name: 'bad' },
    ],
  })
  assert.deepEqual(repos.map((r) => [r.repoId, r.fullName, r.owner, r.name]), [[1, 'a/one', 'a', 'one'], [4, 'd/two', 'd', 'two']])
  assert.equal(repos[1]!.description, undefined)
  assert.equal(repos[0]!.htmlUrl, 'https://github.com/a/one')
})

test('Release：挑 plugin.zip；没有约定名时只认唯一 zip；digest 取 sha256；草稿/预览不认', () => {
  const asset = (name: string, extra: Record<string, unknown> = {}) => ({ id: 1, name, size: 100, browser_download_url: `https://github.com/a/b/releases/download/v1.0.0/${name}`, ...extra })
  const d1 = 'sha256:' + 'a'.repeat(64)
  const raw = (assets: unknown[], extra: Record<string, unknown> = {}) => ({ tag_name: 'v1.2.3', body: '  notes  ', published_at: '2026-12-20T00:00:00Z', immutable: true, assets, ...extra })
  const r = parseRelease(raw([asset('SHA256SUMS.txt'), asset('plugin.zip', { digest: d1.toUpperCase() })]))
  assert.ok(r)
  assert.equal(r.tag, 'v1.2.3')
  assert.equal(r.version, '1.2.3')
  assert.equal(r.asset?.name, 'plugin.zip')
  assert.equal(r.asset?.sha256, 'a'.repeat(64))
  assert.equal(r.notes, 'notes')
  assert.equal(r.immutable, true)

  const sole = parseRelease(raw([asset('other.zip'), asset('notes.txt')]))
  assert.equal(sole?.asset?.name, 'other.zip')
  assert.equal(sole?.asset?.sha256, undefined)
  assert.deepEqual(releaseIssue(sole!), 'no-digest')
  assert.equal(parseRelease(raw([asset('a.zip'), asset('b.zip')]))?.asset, null, '多个 zip 不猜')
  assert.deepEqual(releaseIssue(parseRelease(raw([asset('notes.txt')]))!), 'no-asset')
  assert.equal(releaseIssue(parseRelease(raw([asset('plugin.zip', { digest: d1, size: MARKET_ZIP_MAX + 1 })]))!), 'too-large')
  assert.equal(parseRelease(raw([asset('plugin.zip')], { draft: true })), null)
  assert.equal(parseRelease(raw([asset('plugin.zip')], { prerelease: true })), null)
  assert.equal(parseRelease({ assets: [] }), null)
  assert.equal(parseRelease({ tag_name: 'v1', assets: [{ id: 1, name: 'plugin.zip', browser_download_url: 'https://github.com/x', digest: 'md5:abc' }] })?.asset?.sha256, undefined)
  assert.equal(pickReleaseAsset([]), null)
})

test('权限差：新增/收回的权限与联网名单逐项列出', () => {
  const d = diffPermissions(
    { permissions: ['read', 'network'], hosts: ['https://a.com'] },
    { permissions: ['read', 'write'], hosts: ['https://b.com'] },
  )
  assert.deepEqual(d, { permissionsAdded: ['write'], permissionsRemoved: ['network'], hostsAdded: ['https://b.com'], hostsRemoved: ['https://a.com'], changed: true })
  assert.equal(diffPermissions({ permissions: ['read'], hosts: [] }, { permissions: ['read'], hosts: [] }).changed, false)
})

test('zip 预算：压缩字节、条目数、文件名、声明的解压总和都拦', () => {
  assert.deepEqual(checkZipBudget(1024, [{ path: 'plugin.json', size: 50 }, { path: 'dir/', size: 0 }]), { ok: true })
  assert.deepEqual(checkZipBudget(MARKET_ZIP_MAX + 1, []), { ok: false, reason: 'too-large' })
  assert.deepEqual(checkZipBudget(0, []), { ok: false, reason: 'too-large' })
  assert.deepEqual(checkZipBudget(1024, [{ path: '../evil.js', size: 1 }]), { ok: false, reason: 'file-name' })
  assert.deepEqual(checkZipBudget(1024, [{ path: 'a', size: 31 * 1024 * 1024 }, { path: 'b', size: 1024 * 1024 }]), { ok: false, reason: 'too-large' })
  assert.deepEqual(checkZipBudget(1024, Array.from({ length: 401 }, (_, i) => ({ path: `f${i}.js`, size: 1 }))), { ok: false, reason: 'files' })
})

test('zip 安装：根目录归一、整包校验、声明大小不符拒收', async () => {
  const good = zipOf([
    { path: 'demo/plugin.json', data: enc(manifest()) },
    { path: 'demo/index.js', data: enc('qua.command({ id: "x", title: "x", run() {} })') },
    { path: 'README.md', data: enc('outside') },
  ])
  const r = await readPluginZip(good)
  assert.ok(r.ok, JSON.stringify(r))
  assert.equal(r.manifest.id, 'demo')
  assert.deepEqual(r.files.map((f) => f.path).sort(), ['index.js', 'plugin.json'])

  const noManifest = zipOf([{ path: 'index.js', data: enc('') }])
  assert.deepEqual(await readPluginZip(noManifest), { ok: false, reason: 'manifest-missing' })

  const badJs = zipOf([{ path: 'plugin.json', data: enc(manifest()) }, { path: 'index.js', data: enc('import x from "y"') }])
  assert.deepEqual(await readPluginZip(badJs), { ok: false, reason: 'js-import' })

  const traversal = zipOf([{ path: 'demo/plugin.json', data: enc(manifest()) }, { path: '../evil.js', data: enc('1') }])
  assert.deepEqual(await readPluginZip(traversal), { ok: false, reason: 'file-name' })

  assert.deepEqual(await readPluginZip(new Uint8Array()), { ok: false, reason: 'zip' })
  assert.deepEqual(await readPluginZip(enc('not a zip')), { ok: false, reason: 'zip' })
  assert.deepEqual(checkPluginFiles([{ path: 'plugin.json', data: enc(manifest()) }]).ok, false, '缺 index.js 不收')
})

/** 手搓一个单条目 zip：声明解压大小可以和实际不符（测炸弹/坏包面） */
function craftZip(name: string, content: Uint8Array, declared: number): Uint8Array {
  const nameBuf = Buffer.from(name)
  const comp = deflateRawSync(Buffer.from(content))
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0x0800, 6)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(comp.length, 18)
  local.writeUInt32LE(declared, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0x0800, 8)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(comp.length, 20)
  central.writeUInt32LE(declared, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length + nameBuf.length, 12)
  eocd.writeUInt32LE(local.length + nameBuf.length + comp.length, 16)
  return new Uint8Array(Buffer.concat([local, nameBuf, comp, central, nameBuf, eocd]))
}

test('zip 炸弹/坏包：解压后实际长度与声明不符就拒收；声明：总和超限在解压前就拒', async () => {
  const mismatch = craftZip('plugin.json', enc(manifest()), 5)
  assert.deepEqual(await readPluginZip(mismatch), { ok: false, reason: 'zip' })

  // 声明 31 MB：预算先拒，不会真的去解压
  const hugeDeclared = craftZip('plugin.json', enc(manifest()), 31 * 1024 * 1024)
  assert.deepEqual(await readPluginZip(hugeDeclared), { ok: false, reason: 'too-large' })
})

interface Fixture {
  calls: string[]
  net: (url: string, init?: RequestInit) => Promise<Response>
}

function fixture(routes: (url: string) => Response | Promise<Response> | undefined): Fixture {
  const calls: string[] = []
  return {
    calls,
    net: async (url) => {
      calls.push(url)
      const r = await routes(url)
      if (r) return r
      return new Response('not found', { status: 404 })
    },
  }
}

const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } })

function sampleRepo(id = 42, full = 'acme/word-count') {
  return {
    id,
    full_name: full,
    name: full.split('/')[1],
    description: 'counts words',
    stargazers_count: 7,
    pushed_at: '2026-12-20T00:00:00Z',
    html_url: `https://github.com/${full}`,
  }
}

function sampleRelease(zipSha: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: 'v1.2.0',
    body: 'faster',
    published_at: '2026-12-20T00:00:00Z',
    immutable: true,
    assets: [
      { id: 9, name: 'plugin.zip', size: 200, digest: `sha256:${zipSha}`, browser_download_url: 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip' },
    ],
    ...extra,
  }
}

test('市集：搜索缓存命中不重发；304 复用旧结果；被限流时回退到旧结果', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-market-'))
  try {
    let mode: 'ok' | '304' | 'rate' = 'ok'
    let clock = 1_000_000
    const fx = fixture((url) => {
      if (url.startsWith('https://api.github.com/search/repositories?')) {
        if (mode === '304') return new Response(null, { status: 304 })
        if (mode === 'rate') return json({ message: 'rate limited' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1234567' })
        return json({ items: [sampleRepo()] }, 200, { etag: '"e1"' })
      }
      return undefined
    })
    const market = createPluginMarket({ root, net: fx.net, userAgent: 'qua-test', now: () => clock })
    const a = await market.search()
    assert.equal(a.ok, true)
    assert.equal(a.ok && a.repos.length, 1)
    assert.equal(fx.calls.length, 1)
    assert.match(fx.calls[0]!, /topic%3Aqua-plugin/)
    assert.match(fx.calls[0]!, /sort=updated/)

    await market.search()
    assert.equal(fx.calls.length, 1, 'TTL 内不再请求')

    clock += 25 * 60 * 60 * 1000
    mode = '304'
    const b = await market.search(true)
    assert.equal(b.ok, true)
    assert.equal(b.ok && b.repos[0]!.fullName, 'acme/word-count')
    assert.equal(fx.calls.length, 2, '过期刷新会用 ETag 再问一次')
    assert.match(fx.calls[1]!, /search/)
    const freshAt = clock

    clock += 25 * 60 * 60 * 1000
    mode = 'rate'
    const c = await market.search(true)
    assert.equal(c.ok, true)
    assert.equal(c.ok && c.stale === true, true, '限流时回退旧结果并标 stale')
    assert.equal(c.ok && c.repos.length, 1)

    // 落盘：新实例不走网也读得到
    const fx2 = fixture(() => undefined)
    const market2 = createPluginMarket({ root, net: fx2.net, now: () => freshAt + 1000 })
    const d = await market2.search()
    assert.equal(d.ok && d.repos.length, 1)
    assert.equal(fx2.calls.length, 0)
    assert.ok(JSON.parse(await readFile(join(root, 'cache', 'market.json'), 'utf8')).search.repos.length === 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('市集：详情拿 Release 与发布版 plugin.json；下载逐跳验主机并核对 sha256', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-market-'))
  try {
    const zipBytes = zipOf([
      { path: 'plugin.json', data: enc(manifest()) },
      { path: 'index.js', data: enc('qua.toast("hi")') },
    ])
    const zipSha = sha(zipBytes)
    const assetsHost = 'https://release-assets.githubusercontent.com/github-production-release-asset/1?token=x'
    const fx = fixture((url) => {
      if (url === 'https://api.github.com/search/repositories?q=topic%3Aqua-plugin&per_page=50&sort=updated&order=desc') return json({ items: [sampleRepo()] })
      if (url === 'https://api.github.com/repos/acme/word-count/releases/latest') return json(sampleRelease(zipSha))
      if (url === 'https://raw.githubusercontent.com/acme/word-count/v1.2.0/plugin.json') return new Response(manifest(), { status: 200 })
      if (url === 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip') return new Response(null, { status: 302, headers: { location: assetsHost } })
      if (url === assetsHost) return new Response(zipBytes, { status: 200, headers: { 'content-length': String(zipBytes.byteLength) } })
      return undefined
    })
    const market = createPluginMarket({ root, net: fx.net, userAgent: 'qua-test', now: () => 5000 })
    const s = await market.search()
    assert.ok(s.ok)
    const before = fx.calls.length
    const d = await market.detail('acme/word-count')
    assert.ok(d.ok)
    assert.equal(d.release?.version, '1.2.0')
    assert.match(d.manifestText ?? '', /"id":"demo"/)
    assert.ok(!fx.calls.includes('https://api.github.com/repos/acme/word-count'), '搜索缓存里有仓库元信息时不再打 /repos，省限流')
    assert.ok(fx.calls.slice(before).includes('https://raw.githubusercontent.com/acme/word-count/v1.2.0/plugin.json'))

    const dl = await market.download('acme/word-count')
    assert.ok(dl.ok, JSON.stringify(dl))
    assert.equal(dl.source.repo, 'acme/word-count')
    assert.equal(dl.source.repoId, 42)
    assert.equal(dl.source.tag, 'v1.2.0')
    assert.equal(dl.source.asset, 'plugin.zip')
    assert.equal(dl.source.sha256, zipSha)
    assert.equal(sha(dl.bytes), zipSha)
    assert.ok(isPluginSource(dl.source))

    // 第二次 download 走缓存，不再打 API / raw
    const after = fx.calls.length
    const dl2 = await market.download('github:acme/word-count')
    assert.ok(dl2.ok)
    assert.equal(fx.calls.slice(after).filter((u) => u.includes('api.github.com') || u.includes('raw.githubusercontent.com')).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('市集：手动输入仓库（无搜索缓存）会查 /repos；没有 Release 报 no-release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-market-'))
  try {
    const fx = fixture((url) => {
      if (url === 'https://api.github.com/repos/new/thing') return json(sampleRepo(77, 'new/thing'))
      if (url === 'https://api.github.com/repos/new/thing/releases/latest') return json(sampleRelease('0'.repeat(64), { assets: [] }))
      if (url === 'https://api.github.com/repos/none/none') return new Response(null, { status: 404 })
      return undefined
    })
    const market = createPluginMarket({ root, net: fx.net, now: () => 1 })
    assert.deepEqual(await market.detail('not a repo'), { ok: false, reason: 'bad-repo' })
    assert.deepEqual(await market.detail('none/none'), { ok: false, reason: 'no-repo' })
    const d = await market.detail('https://github.com/new/thing')
    assert.ok(d.ok)
    assert.equal(d.repo.repoId, 77)
    assert.equal(d.release?.asset, null)
    assert.deepEqual(await market.download('new/thing'), { ok: false, reason: 'no-asset' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('市集下载：字节被换（sha 不符）拒收；资产无 digest 拒收；跳去别家主机拒收且不发请求', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-market-'))
  try {
    const good = zipOf([{ path: 'plugin.json', data: enc(manifest()) }])
    const goodSha = sha(good)
    let tamper = false
    let assetHasDigest = true
    let redirectTo = 'https://release-assets.githubusercontent.com/ok'
    let releaseHasAsset = true
    const fx = fixture((url) => {
      if (url === 'https://api.github.com/repos/acme/word-count') return json(sampleRepo())
      if (url === 'https://api.github.com/repos/acme/word-count/releases/latest') {
        const rel = sampleRelease(goodSha, {
          assets: releaseHasAsset
            ? [
                {
                  id: 9,
                  name: 'plugin.zip',
                  size: good.byteLength,
                  ...(assetHasDigest ? { digest: `sha256:${goodSha}` } : {}),
                  browser_download_url: 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip',
                },
              ]
            : [],
        })
        return json(rel)
      }
      if (url === 'https://raw.githubusercontent.com/acme/word-count/v1.2.0/plugin.json') return new Response(manifest())
      if (url === 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip') return new Response(null, { status: 302, headers: { location: redirectTo } })
      if (url === 'https://release-assets.githubusercontent.com/ok') return new Response(tamper ? enc('evil bytes') : good, { status: 200 })
      if (url === 'https://evil.example/x') return new Response('should not be called', { status: 200 })
      return undefined
    })
    const market = createPluginMarket({ root, net: fx.net, now: () => 1 })
    assert.ok(await market.download('acme/word-count'))

    tamper = true
    assert.deepEqual(await market.download('acme/word-count'), { ok: false, reason: 'digest-mismatch' })
    tamper = false

    redirectTo = 'https://evil.example/x'
    assert.deepEqual(await market.download('acme/word-count'), { ok: false, reason: 'http' }, '跳到不在白名单的主机')
    assert.ok(!fx.calls.some((u) => u.startsWith('https://evil.example/')), '被拦的跳转一次也不发')

    redirectTo = 'https://release-assets.githubusercontent.com/ok'
    releaseHasAsset = false
    const root2 = await mkdtemp(join(tmpdir(), 'qua-market-'))
    try {
      const market2 = createPluginMarket({ root: root2, net: fx.net, now: () => 1 })
      assert.deepEqual(await market2.download('acme/word-count'), { ok: false, reason: 'no-asset' })
    } finally {
      await rm(root2, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('出处：`.source.json` 落盘、不进指纹、不经面板协议提供；换回手工包即清掉', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-plugin-'))
  try {
    const store = createPluginStore(root, async () => new Response(''))
    const files = [
      { path: 'plugin.json', data: enc(manifest()) },
      { path: 'index.js', data: enc('1') },
    ]
    const source: PluginSource = { kind: 'github', repo: 'acme/demo', repoId: 42, tag: 'v1.0.0', asset: 'plugin.zip', sha256: 'a'.repeat(64) }
    assert.ok((await store.install(files, false)).ok)
    const plain = (await store.list())[0]!
    assert.equal(plain.source, undefined)
    assert.ok((await store.install(files, true, false, source)).ok)
    const withSource = (await store.list())[0]!
    assert.deepEqual(withSource.source, source)
    assert.equal(withSource.digest, plain.digest, '点文件不改变整包指纹（启用许可不受影响）')
    assert.equal(await readFile(join(root, 'plugins/demo', PLUGIN_SOURCE_FILE), 'utf8'), `${JSON.stringify(source)}\n`)

    assert.equal((await store.serve(new URL(`qua-plugin://demo/${PLUGIN_SOURCE_FILE}`))).status, 404)
    assert.equal((await store.serve(new URL('qua-plugin://demo/%2esource.json'))).status, 404)

    assert.ok((await store.install(files, true, false, { kind: 'github' })).ok)
    assert.equal((await store.list())[0]!.source, undefined, '坏出处当没有，不写')

    for (const bad of [null, 1, { ...source, repo: 'a/../b' }, { ...source, repoId: 0 }, { ...source, sha256: 'xyz' }, { ...source, kind: 'gitlab' }]) {
      assert.equal(isPluginSource(bad), false, JSON.stringify(bad))
    }
    assert.equal(isPluginSource(source), true)
    // 手写 `.source.json` 坏 JSON 也不影响读插件
    assert.ok((await store.install(files, true, false, source)).ok)
    await writeFile(join(root, 'plugins/demo', PLUGIN_SOURCE_FILE), '{bad', 'utf8')
    assert.equal((await store.list())[0]!.source, undefined, '坏 JSON 当没有出处')
    assert.equal((await store.list())[0]!.key, 'demo')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('市集下载（Electron 形态）：manual 遇跳转抛 Redirect was cancelled，退回 follow；最终 url 出白名单仍拒收', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-market-'))
  try {
    const good = zipOf([
      { path: 'plugin.json', data: enc(manifest()) },
      { path: 'index.js', data: enc('1') },
    ])
    const goodSha = sha(good)
    let evil = false
    const calls: { url: string; redirect: string }[] = []
    const net = async (url: string, init?: RequestInit): Promise<Response> => {
      const redirect = String(init?.redirect ?? '')
      calls.push({ url, redirect })
      if (url === 'https://api.github.com/repos/acme/word-count') return json(sampleRepo())
      if (url === 'https://api.github.com/repos/acme/word-count/releases/latest') {
        return json(
          sampleRelease(goodSha, {
            assets: [
              {
                id: 9,
                name: 'plugin.zip',
                size: good.byteLength,
                digest: `sha256:${goodSha}`,
                browser_download_url: 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip',
              },
            ],
          }),
        )
      }
      if (url === 'https://raw.githubusercontent.com/acme/word-count/v1.2.0/plugin.json') return new Response(manifest())
      if (url === 'https://github.com/acme/word-count/releases/download/v1.2.0/plugin.zip') {
        // Electron 37 的 net.fetch + redirect:'manual' 真实行为：一遇跳转就抛这个错，没有 Response 与 Location
        if (redirect === 'manual') throw new Error('Redirect was cancelled')
        const res = new Response(good, { status: 200 })
        if (evil) Object.defineProperty(res, 'url', { value: 'https://evil.example/plugin.zip' })
        return res
      }
      return new Response('not found', { status: 404 })
    }
    const market = createPluginMarket({ root, net, now: () => 1 })
    const dl = await market.download('acme/word-count')
    assert.ok(dl.ok, JSON.stringify(dl))
    assert.equal(dl.source.sha256, goodSha)
    assert.equal(sha(dl.bytes), goodSha)
    assert.ok(calls.some((c) => c.url.startsWith('https://github.com/') && c.redirect === 'follow'), 'manual 被取消后改走 follow')

    // Node／undici 形态：follow 之后若运行时给出了最终地址且不在白名单，仍拒收
    evil = true
    const root2 = await mkdtemp(join(tmpdir(), 'qua-market-'))
    try {
      const market2 = createPluginMarket({ root: root2, net, now: () => 1 })
      assert.deepEqual(await market2.download('acme/word-count'), { ok: false, reason: 'http' })
    } finally {
      await rm(root2, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
