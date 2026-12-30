/**
 * 注册表与库目录（**真文件系统**，临时目录）。
 *
 * 这一组测的是「磁盘上真的留下了什么」，不是纯函数的形状：
 *   ① `app.json` 是**原子写**（崩在中间不留半截）；
 *   ② 坏 `app.json` **不许静默丢库**（备份 + 从 `repos/` 重建）；
 *   ③ `library.json` 是身份权威，与目录名/DB meta 不一致时**拒绝打开**（副本判定）；
 *   ④ 非空目录不许被初始化（不往用户的项目目录里撒 `qua.db`）；
 *   ⑤ `user_version` 偏大时拒绝打开，且**不改它的版本号**。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DB_FILE, LIBRARY_KIND, MANIFEST_FILE, META_KEYS, serializeManifest, libraryDirName, libraryId } from '../src/core/identity/library.ts'
import {
  findLibrary,
  findLibraryDirsById,
  hasLibraryManifest,
  libraryDir,
  loadRegistry,
  markOpened,
  removeLibrary,
  saveRegistry,
  upsertLibrary,
  writeFileAtomic,
  type RegistryIo,
} from '../electron/library/registry.ts'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { readContentRows } from '../src/kernel/library/sqlite.ts'

const dirs: string[] = []
function tmpRoot(): RegistryIo {
  const d = mkdtempSync(join(tmpdir(), 'qua-reg-'))
  dirs.push(d)
  return { file: join(d, 'app.json'), reposDir: join(d, 'repos') }
}
process.on('exit', () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

/* ------------------------------------------------------------ ① 原子写 */

test('writeFileAtomic：写完之后目录里只剩目标文件（不留临时文件）', () => {
  const io = tmpRoot()
  writeFileAtomic(io.file, '{"a":1}')
  assert.equal(readFileSync(io.file, 'utf8'), '{"a":1}')
  const left = readdirSync(join(io.file, '..')).filter((n) => n.includes('.tmp-'))
  assert.deepEqual(left, [], `不该留下临时文件：${left.join(',')}`)
})

test('writeFileAtomic：父目录不存在时会建出来（首次启动就是这个形状）', () => {
  const io = tmpRoot()
  assert.equal(existsSync(io.file), false)
  writeFileAtomic(io.file, 'x')
  assert.equal(existsSync(io.file), true)
})

/* ------------------------------------------------------------ ② 坏注册表 */

test('loadRegistry：从没写过 ⇒ 起一份空列表，并**生成 device_id 写回**', () => {
  const io = tmpRoot()
  const loaded = loadRegistry(io)
  assert.deepEqual(loaded.registry.libraries, [])
  assert.ok(loaded.generatedDeviceId, '首次启动必须生成 device_id')
  assert.ok(existsSync(io.file), '生成之后必须写回，否则下次启动又生成一个')
  // 再读一次：不再生成（同一个设备身份）
  const again = loadRegistry(io)
  assert.equal(again.generatedDeviceId, false)
  assert.equal(again.registry.deviceId, loaded.registry.deviceId, 'device_id 必须稳定：变了就是历史断成两条设备线')
})

test('loadRegistry：坏 JSON ⇒ 备份 + 从 repos 重建默认库（**不静默丢库**）', () => {
  const io = tmpRoot()
  const id = libraryId()
  mkdirSync(join(io.reposDir, id), { recursive: true })
  writeFileSync(join(io.reposDir, id, MANIFEST_FILE), serializeManifest(id))
  writeFileSync(io.file, '{ this is not json')

  const loaded = loadRegistry(io)
  assert.ok(loaded.backup, '坏文件必须先备份（用户可能想手修）')
  assert.ok(existsSync(loaded.backup!), `备份文件应当真的在：${loaded.backup}`)
  assert.equal(loaded.recovered, 1, '默认库必须被扫回来')
  assert.deepEqual(loaded.registry.libraries.map((l) => l.id), [id], '扫回来的库要进列表')
})

test('loadRegistry：坏注册表按出生目录找回同名库，所有避碰后缀和真实路径重启后仍可用', () => {
  const io = tmpRoot()
  const entries = [6, 8, 12, 16, 32].map((len, i) => {
    const id = String(i).padEnd(32, 'a')
    const path = join(io.reposDir, libraryDirName('读 书-记录', id, len))
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, MANIFEST_FILE), serializeManifest(id))
    return { id, name: '读-书-记录', path }
  })
  writeFileSync(io.file, '{bad')
  const loaded = loadRegistry(io)
  assert.equal(loaded.recovered, entries.length)
  const again = loadRegistry(io)
  for (const entry of entries) {
    const found = findLibrary(again.registry, entry.id)
    assert.deepEqual(found, entry)
    assert.equal(libraryDir(io, found), entry.path)
  }
})

test('loadRegistry：坏注册表不替同 id 副本挑目录，不接管任意改名、错误尾缀或坏清单', () => {
  const io = tmpRoot()
  const put = (name: string, raw: string) => {
    const path = join(io.reposDir, name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, MANIFEST_FILE), raw)
  }
  const dup = libraryId()
  for (const name of ['甲', '乙', '丙']) put(libraryDirName(name, dup), serializeManifest(dup))
  const copied = libraryId()
  put(copied, serializeManifest(copied))
  put('手工副本', serializeManifest(copied))
  put('任意改名', serializeManifest(libraryId()))
  put('错配-ffffff', serializeManifest('0'.repeat(32)))
  const id = libraryId()
  put(libraryDirName('非标准', id, 7), serializeManifest(id))
  put(libraryDirName('坏清单', libraryId()), '{')
  writeFileSync(io.file, '{bad')
  assert.deepEqual(loadRegistry(io).registry.libraries, [])
})

test('loadRegistry：坏注册表不沿目录联接登记外部库', () => {
  const io = tmpRoot()
  const outside = join(io.reposDir, '..', 'outside')
  mkdirSync(outside)
  mkdirSync(io.reposDir)
  const id = libraryId()
  const manifest = join(outside, MANIFEST_FILE)
  writeFileSync(manifest, serializeManifest(id))
  symlinkSync(outside, join(io.reposDir, id), 'junction')
  writeFileSync(io.file, '{bad')
  assert.equal(loadRegistry(io).recovered, 0)
})

test('loadRegistry：坏注册表不沿清单软链接登记外部库', (t) => {
  const io = tmpRoot()
  const id = libraryId()
  const manifest = join(io.reposDir, '..', MANIFEST_FILE)
  writeFileSync(manifest, serializeManifest(id))
  const link = join(io.reposDir, libraryDirName('链接', id))
  mkdirSync(link, { recursive: true })
  try {
    symlinkSync(manifest, join(link, MANIFEST_FILE))
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    t.skip('当前 Windows 不允许创建文件软链接')
    return
  }
  writeFileSync(io.file, '{bad')
  assert.equal(loadRegistry(io).recovered, 0)
})

test('loadRegistry：坏 JSON 且 repos 是空 ⇒ 空列表（不是崩）', () => {
  const io = tmpRoot()
  writeFileSync(io.file, 'nope')
  const loaded = loadRegistry(io)
  assert.deepEqual(loaded.registry.libraries, [])
  assert.equal(loaded.recovered, 0)
})

test('loadRegistry：条目坏了被摘掉，但 dropped 如实报（不静默）', () => {
  const io = tmpRoot()
  const good = libraryId()
  writeFileSync(
    io.file,
    JSON.stringify({
      version: 1,
      deviceId: 'a'.repeat(32),
      libraries: [{ id: good, name: 'A' }, { id: 'bad-id', name: 'B' }],
    }),
  )
  const loaded = loadRegistry(io)
  assert.equal(loaded.dropped, 1, '摘掉几条必须报出来')
  assert.deepEqual(loaded.registry.libraries.map((l) => l.id), [good])
})

/* ------------------------------------------------------------ 纯内存的增删 */

test('upsertLibrary / removeLibrary / markOpened：同 id 只留一条；移除不删目录', () => {
  const io = tmpRoot()
  const a = libraryId()
  const b = libraryId()
  let reg = loadRegistry(io).registry
  reg = upsertLibrary(reg, { id: a, name: 'A' })
  reg = upsertLibrary(reg, { id: a, name: 'A 改名' })
  reg = upsertLibrary(reg, { id: b, name: 'B' })
  assert.equal(reg.libraries.length, 2, '同一个 id 不能有两条')
  assert.equal(findLibrary(reg, a)!.name, 'A 改名')

  reg = markOpened(reg, b, 42)
  assert.equal(reg.lastOpenedId, b)
  assert.equal(findLibrary(reg, b)!.lastOpenedAt, 42)

  reg = removeLibrary(reg, b)
  assert.equal(reg.lastOpenedId, undefined, '移除最后打开的那个，lastOpenedId 必须一起清')
  assert.equal(reg.libraries.length, 1)
})

test('libraryDir：无 path 的老条目派生 repos/<id>，外部库用自己的 path', () => {
  const io = tmpRoot()
  const id = libraryId()
  assert.equal(libraryDir(io, { id, name: 'A' }), join(io.reposDir, id))
  assert.equal(libraryDir(io, { id, name: 'A', path: '/tmp/elsewhere' }), '/tmp/elsewhere')
})

test('findLibraryDirsById：外部路径丢了，能在 repos 下按 manifest id 找回改名副本', () => {
  const io = tmpRoot()
  const id = libraryId()
  const renamed = join(io.reposDir, '我的库')
  mkdirSync(renamed, { recursive: true })
  writeFileSync(join(renamed, MANIFEST_FILE), serializeManifest(id))

  assert.equal(hasLibraryManifest(renamed), true)
  assert.equal(hasLibraryManifest(join(io.reposDir, id)), false, '缺失/空目录不算有库')
  assert.deepEqual(findLibraryDirsById(io, id), [renamed], '按 manifest id 找回，不靠目录名')
})

test('findLibraryDirsById：多份同 id 副本全部报出，调用方不能替用户挑', () => {
  const io = tmpRoot()
  const id = libraryId()
  for (const name of ['副本一', '副本二']) {
    const dir = join(io.reposDir, name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, MANIFEST_FILE), serializeManifest(id))
  }
  assert.equal(findLibraryDirsById(io, id).length, 2)
})

/* ------------------------------------------------------------ ③ 库目录与身份 */

test('openSession：空目录 + expectId ⇒ 初始化（manifest / db / assets / backups 四样齐）', () => {
  const io = tmpRoot()
  const id = libraryId()
  const dir = join(io.reposDir, id)
  const r = openSession(dir, { expectId: id })
  assert.equal(r.status, 'ok', `应当初始化成功，实际 ${JSON.stringify(r)}`)
  const s = r.status === 'ok' ? r.session : null
  assert.ok(s)
  assert.equal(s!.id, id)
  for (const name of [MANIFEST_FILE, DB_FILE, 'assets', 'backups']) {
    assert.ok(existsSync(join(dir, name)), `库目录里必须有 ${name}`)
  }
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8'))
  assert.equal(manifest.kind, LIBRARY_KIND)
  assert.equal(manifest.id, id, '**目录名 == id** 是路径契约')
  s!.close()
})

test('openSession：非空目录 + 没有 manifest ⇒ 拒绝（不往里撒 qua.db）', () => {
  const io = tmpRoot()
  const dir = join(io.reposDir, 'some-project')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.ts'), 'export {}')
  const r = openSession(dir, { expectId: libraryId() })
  assert.equal(r.status, 'failed')
  if (r.status !== 'failed') return
  assert.equal(r.failure.reason, 'not-a-library')
  assert.equal(existsSync(join(dir, DB_FILE)), false, '**绝不能**往别人的目录里撒 qua.db')
})

test('openSession：manifest 的 id 与注册表说的不一致 ⇒ identity-conflict（副本判定）', () => {
  const io = tmpRoot()
  const real = libraryId()
  const other = libraryId()
  const dir = join(io.reposDir, real)
  const opened = openSession(dir, { expectId: real })
  assert.equal(opened.status, 'ok')
  opened.session.close()

  const r = openSession(dir, { expectId: other })
  assert.equal(r.status, 'failed')
  if (r.status !== 'failed') return
  assert.equal(r.failure.reason, 'identity-conflict')
})

test('openSession：manifest 与目录名不一致 ⇒ identity-conflict（改名过的副本）', () => {
  const io = tmpRoot()
  const real = libraryId()
  const dir = join(io.reposDir, real)
  const opened = openSession(dir, { expectId: real })
  assert.equal(opened.status, 'ok')
  opened.session.close()
  // 目录被改成另一个「看起来像 id」的名字
  const renamed = join(io.reposDir, libraryId())
  renameSync(dir, renamed)
  const r = openSession(renamed)
  assert.equal(r.status, 'failed')
  if (r.status !== 'failed') return
  assert.equal(r.failure.reason, 'identity-conflict')
})

test('openSession：内容往返（写进去的行读回来一模一样）', () => {
  const io = tmpRoot()
  const id = libraryId()
  const dir = join(io.reposDir, id)
  const r = openSession(dir, { expectId: id })
  assert.equal(r.status, 'ok')
  const s = r.status === 'ok' ? r.session : null
  assert.equal(readContentRows(s!.db).blocks.length, 0, '新建的库**没有内容**：seed 是调用方的事')

  /**
   * 一条最小的行写入：一个块 ＋ 库级两格。
   * ⚠️ 这里**不经过编码层**（`core/storage/db-rows.ts`）——测的是「主进程存得下、读得回」，
   *    编码的正确性由 `tests/storage/db-rows.test.ts` 用真模型往返钉住。
   */
  const writes = [
    {
      table: 'Block' as const,
      op: 'upsert' as const,
      key: { id: 'b1' },
      values: { content: '[]', created: 1, modified: 2, parent: null, ord: null },
    },
    { table: 'meta' as const, op: 'upsert' as const, key: { key: META_KEYS.activeId }, values: { value: 'b1' } },
    { table: 'meta' as const, op: 'upsert' as const, key: { key: META_KEYS.savedAt }, values: { value: '7' } },
  ]
  saveContent(s!, writes, { replace: true })
  const back = readContentRows(s!.db)
  assert.deepEqual(back.blocks.map((b) => b.id), ['b1'], '写进去之后必须读得出来')
  assert.equal(back.meta[META_KEYS.activeId], 'b1')
  assert.equal(back.meta[META_KEYS.savedAt], '7')
  s!.close()

  // 重开：内容还在（这是当前完成判据里最小的那一格）
  const again = openSession(dir, { expectId: id })
  assert.equal(again.status, 'ok')
  const s2 = again.status === 'ok' ? again.session : null
  assert.deepEqual(readContentRows(s2!.db).blocks.map((b) => b.id), ['b1'])
  s2!.close()
})

/* ------------------------------------------------------------ ⑤ 版本偏大 */

test('openSession：user_version 偏大 ⇒ too-new，且**不改**它的版本号', () => {
  const io = tmpRoot()
  const id = libraryId()
  const dir = join(io.reposDir, id)
  const opened = openSession(dir, { expectId: id })
  assert.equal(opened.status, 'ok')
  opened.session.close()

  // 冒充「更新版写过这个库」
  const db = new DatabaseSync(join(dir, DB_FILE))
  db.exec('pragma user_version = 99')
  db.close()

  const r = openSession(dir, { expectId: id })
  assert.equal(r.status, 'failed')
  if (r.status !== 'failed') return
  assert.equal(r.failure.reason, 'too-new')
  assert.equal(r.failure.reason === 'too-new' ? r.failure.version : -1, 99)

  const check = new DatabaseSync(join(dir, DB_FILE))
  const v = (check.prepare('pragma user_version').all()[0] as { user_version: number }).user_version
  check.close()
  assert.equal(v, 99, '拒绝打开不许顺手把版本号改回来')
})

/* ------------------------------------------------------------ 附带：注册表写盘往返 */

test('saveRegistry：往返之后库列表与 device_id 都不变', () => {
  const io = tmpRoot()
  const reg = loadRegistry(io).registry
  const id = libraryId()
  const next = upsertLibrary(reg, { id, name: '新库' })
  saveRegistry(io, next)
  const back = loadRegistry(io).registry
  assert.deepEqual(back.libraries, next.libraries)
  assert.equal(back.deviceId, next.deviceId)
})
