/**
 * 探针（真 Electron、临时目录）：上一版的资料库（v32：文件夹是另一种块，位置表指上级那一行）
 * 打开后自动升级——名字、层级、内容都在，原来的文件夹能写字；镜像一处，关掉重开还在。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-library-upgrade-electron.mjs`（SHOT=<png> 存图）
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { LIBRARY_ROOT_ID } from '../src/core/library/library.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-lib-up-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (actual, expected, msg) => {
  const ok = actual === expected
  if (!ok) failed++
  console.log(ok ? `PASS ${msg}` : `FAIL ${msg}：${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`)
}
const launch = async () => {
  const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(700)
  return { app, page }
}
const openLibrary = async (page) => {
  if ((await page.locator('.doctree[data-skin="longlib"]').count()) === 0) {
    await page.locator('#dock-left .dock-tab-add').click()
    await page.locator('.layer-item[data-id="longlib"]').click()
  }
  await page.locator('.doctree[data-skin="longlib"]').waitFor()
  await page.waitForTimeout(500)
}
const row = (page, name, i = 0) => page.locator('.doctree[data-skin="longlib"] .doctree-row[data-entry]', { has: page.locator('.doctree-name', { hasText: new RegExp(`^${name}$`) }) }).nth(i)
const outline = (page) => page.locator('.doctree[data-skin="longlib"] .doctree-row[data-entry]').evaluateAll((l) => l.map((e) => [new DOMMatrix(getComputedStyle(e).transform).m42, '-'.repeat(+e.getAttribute('aria-level') - 1) + e.querySelector('.doctree-name').textContent]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join())
const expand = async (page, name) => {
  await row(page, name).hover()
  if ((await row(page, name).getAttribute('aria-expanded')) === 'false') await row(page, name).locator('[data-act="twist"]').click()
  await page.waitForTimeout(400)
}
const body = (page) => page.locator('#editor').textContent()

let run = await launch()
await run.app.close()
const file = join(dir, readdirSync(dir, { recursive: true }).find((f) => /(^|[\\/])qua\.db$/.test(f)))
{
  const db = new DatabaseSync(file)
  const now = Date.now()
  const block = (id, text, parent, ord) => db.prepare('insert or replace into Block (id, content, parent, ord, created, modified) values (?, ?, ?, ?, ?, ?)').run(id, JSON.stringify(text ? [{ t: 'text', v: text }] : []), parent, ord, now, now)
  const prop = (id, name, value, pos = 0, multi = 0) => db.prepare('insert or replace into BlockProperty (block, name, pos, multi, value) values (?, ?, ?, ?, ?)').run(id, name, pos, multi, JSON.stringify(value))
  const list = (id, v) => db.prepare('insert or replace into BlockList (block, list) values (?, ?)').run(id, v)
  const [reading, work, city, para] = ['1', '2', '3', '4'].map((x) => x.repeat(12) + '7' + x.repeat(19))
  block(LIBRARY_ROOT_ID, '', null, 'zx')
  block(reading, '读书笔记', null, 'zy'); list(reading, 'folder')
  block(work, '工作', null, 'zz'); list(work, 'folder')
  block(city, '看不见的城市', null, 'zzV'); list(city, 'doc'); prop(city, '_docMode', true)
  block(para, '马可波罗讲述一座座城市。', city, 'a0'); prop(para, '_style', 'p')
  ;[{ id: 'e1', ref: reading, parent: '', ord: 'a0' }, { id: 'e2', ref: work, parent: '', ord: 'a1' }, { id: 'e3', ref: city, parent: 'e1', ord: 'a0' }].forEach((e, i) => prop(LIBRARY_ROOT_ID, '_docTree', e, i, 1))
  db.exec('pragma user_version = 32')
  db.close()
}

run = await launch()
try {
  let { page } = run
  await openLibrary(page)
  await expand(page, '读书笔记')
  check(await outline(page), '读书笔记,-看不见的城市,工作', '旧文件夹与层级都在')
  await row(page, '读书笔记').click()
  await page.waitForTimeout(700)
  check((await body(page)).includes('看不见的城市'), true, '原来的文件夹打开后看得到子文档卡片')
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').first().click()
  await page.keyboard.type('今年想读完的', { delay: 30 })
  await row(page, '看不见的城市').click({ button: 'right' })
  await page.locator('.layer-item[data-id="mirror"]').click()
  await page.waitForTimeout(300)
  await page.keyboard.type('工作', { delay: 30 })
  await page.waitForTimeout(300)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(600)
  await expand(page, '工作')
  check(await outline(page), '读书笔记,-看不见的城市,工作,-看不见的城市', '镜像到另一处')
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.waitForTimeout(1200)
  await run.app.close()

  run = await launch()
  page = run.page
  await openLibrary(page)
  await expand(page, '读书笔记')
  await expand(page, '工作')
  check(await outline(page), '读书笔记,-看不见的城市,工作,-看不见的城市', '重开后两处都在')
  await row(page, '读书笔记').click()
  await page.waitForTimeout(700)
  check((await body(page)).includes('今年想读完的'), true, '写在原来文件夹里的字还在')
  await row(page, '看不见的城市', 1).click()
  await page.waitForTimeout(700)
  check((await body(page)).includes('马可波罗'), true, '从镜像的那一处打开，是同一篇正文')
  const db = new DatabaseSync(file, { readOnly: true })
  check(db.prepare("select count(*) as n from BlockList where list = 'folder'").get().n, 0, '库里不再有文件夹这种块')
  db.close()
  check(readdirSync(dir, { recursive: true }).some((f) => /v32|migrat|backup/i.test(f)), true, '升级前存了快照')
} catch (e) {
  failed++
  console.error(`FAIL ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n')}`)
} finally {
  await run.app.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
