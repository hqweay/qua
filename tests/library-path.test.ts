/**
 * 库目录名与路径容量（纯函数层）。
 *
 * 契约三条，测试名就是那三条：
 *   ① 目录名 = 出生时的人话名 slug + id 尾缀：可读、唯一、字节有上限（改名不改目录是登记的代价）；
 *   ② 路径容量只有一份判据，按最深资产后缀量，平台单位分开算（Windows 码元 / 其余字节）；
 *   ③ 最深后缀的长度上限钉住 `extOf` 的投影：新增更长后缀必须先改这里，不许静默吃掉余量。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSET_EXT_MAX_LEN,
  LIBRARY_DIR_SLUG_MAX_BYTES,
  LIBRARY_PATH_SUFFIX_LEN,
  PATH_WRAP_MARGIN,
  assessLibraryPath,
  libraryDirName,
  libraryEntriesOf,
} from '../src/core/identity/library.ts'
import { extOf } from '../src/core/infra/assets.ts'

const ID = '01a2515e4c70700198e0240bc739f10f'
const ID2 = '01a2515e4c70700198e0240bc739f10e'

/* ------------------------------------------------------------ ① 目录名 */

test('libraryDirName：人话名原样可读，尾缀取 id 后 6 位', () => {
  assert.equal(libraryDirName('我的账本', ID), '我的账本-39f10f')
  assert.equal(libraryDirName('  Trip Notes  ', ID), 'Trip-Notes-39f10f')
})

test('libraryDirName：路径分隔符与非法字符折成连字符，首尾点/线摘掉', () => {
  assert.equal(libraryDirName('a/b\\c:d*e?f"g<h>i|j', ID), 'a-b-c-d-e-f-g-h-i-j-39f10f')
  assert.equal(libraryDirName('...账本...', ID), '账本-39f10f')
})

test('libraryDirName：清洗后为空回退 library，不产出空目录名', () => {
  assert.equal(libraryDirName('   ', ID), 'library-39f10f')
  assert.equal(libraryDirName('///', ID), 'library-39f10f')
  assert.equal(libraryDirName('..', ID), 'library-39f10f')
})

test('libraryDirName：slug 按字节截断且不切断多字节字符', () => {
  const name = libraryDirName('库'.repeat(30), ID)
  const slug = name.slice(0, name.length - '-39f10f'.length)
  assert.ok(Buffer.byteLength(slug, 'utf8') <= LIBRARY_DIR_SLUG_MAX_BYTES, `slug 超字节上限：${slug}`)
  assert.ok(!slug.endsWith('-'), '截断不留尾连字符')
  const emoji = libraryDirName('📚'.repeat(10), ID)
  const emojiSlug = emoji.slice(0, emoji.length - '-39f10f'.length)
  assert.ok(Buffer.byteLength(emojiSlug, 'utf8') <= LIBRARY_DIR_SLUG_MAX_BYTES, `emoji slug 超字节上限：${emojiSlug}`)
})

test('libraryDirName：同名不同 id 后缀不同；加长后缀档可延长区分段', () => {
  assert.notEqual(libraryDirName('账本', ID), libraryDirName('账本', ID2))
  assert.equal(libraryDirName('账本', ID, 12), `账本-${ID.slice(-12)}`)
})

/* ------------------------------------------------------------ ② 路径容量三区 */

test('assessLibraryPath：后缀长度由常量拼出（assets 目录 + 2 位桶 + 64 位 hash + 最长后缀）', () => {
  assert.equal(LIBRARY_PATH_SUFFIX_LEN, 1 + 'assets'.length + 1 + 2 + 1 + 64 + 1 + ASSET_EXT_MAX_LEN)
})

test('assessLibraryPath：同一上限下三区按余量分界（ok / tight / too-deep）', () => {
  const limit = 260
  const dirForUsed = (used: number) => 'x'.repeat(used - LIBRARY_PATH_SUFFIX_LEN)
  const ok = assessLibraryPath(dirForUsed(limit - PATH_WRAP_MARGIN), 'win32')
  assert.equal(ok.zone, 'ok', '余量恰等于包装余量仍是 ok')
  const tight = assessLibraryPath(dirForUsed(limit - PATH_WRAP_MARGIN + 1), 'win32')
  assert.equal(tight.zone, 'tight', '余量小于包装余量进 tight')
  const edge = assessLibraryPath(dirForUsed(limit), 'win32')
  assert.equal(edge.zone, 'tight', '恰好装下（余量 0）是 tight 不是拒收')
  const deep = assessLibraryPath(dirForUsed(limit + 1), 'win32')
  assert.equal(deep.zone, 'too-deep', '超上限 1 即 too-deep')
})

test('assessLibraryPath：尾部斜杠不重复计长', () => {
  const plain = assessLibraryPath('/Users/a/Documents/Qua/repos/x', 'win32')
  const slashed = assessLibraryPath('/Users/a/Documents/Qua/repos/x///', 'win32')
  assert.equal(slashed.used, plain.used)
})

test('assessLibraryPath：Windows 按码元、其余平台按字节（同一中文路径量出两个数）', () => {
  const dir = '库'.repeat(400) // 400 码元 / 1200 字节
  const win = assessLibraryPath(dir, 'win32', 1024)
  const mac = assessLibraryPath(dir, 'darwin', 1024)
  assert.equal(win.used, 400 + LIBRARY_PATH_SUFFIX_LEN)
  assert.equal(mac.used, 1200 + LIBRARY_PATH_SUFFIX_LEN)
  assert.equal(win.zone, 'ok')
  assert.equal(mac.zone, 'too-deep')
})

test('assessLibraryPath：默认上限按平台（win 260 / mac 1024 / 其余 4096）', () => {
  assert.equal(assessLibraryPath('/tmp/x', 'win32').limit, 260)
  assert.equal(assessLibraryPath('/tmp/x', 'darwin').limit, 1024)
  assert.equal(assessLibraryPath('/tmp/x', 'linux').limit, 4096)
})

/* ------------------------------------------------------------ ③ 后缀漂移与回复解析 */

test('extOf 的全部后缀都不超过路径容量假设的最长后缀', () => {
  const mimes = [
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
    'application/pdf', 'application/epub+zip', 'video/mp4', 'video/webm',
    'video/quicktime', 'application/octet-stream',
  ]
  for (const m of mimes) {
    assert.ok(extOf(m).length <= ASSET_EXT_MAX_LEN, `${m} 的后缀 ${extOf(m)} 超过 ${ASSET_EXT_MAX_LEN}`)
  }
})

test('libraryEntriesOf：只收 tight/too-deep 两档，ok 与坏值当缺席', () => {
  const id = '0'.repeat(32)
  const out = libraryEntriesOf({
    status: 'ok',
    libraries: [
      { id, name: '深', pathZone: 'too-deep' },
      { id: '1'.repeat(32), name: '正常', pathZone: 'ok' },
      { id: '2'.repeat(32), name: '坏值', pathZone: 'bogus' },
    ],
  })
  assert.equal(out[0]?.pathZone, 'too-deep')
  assert.equal(out[1]?.pathZone, undefined)
  assert.equal(out[2]?.pathZone, undefined)
})
