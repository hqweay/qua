/**
 * 探针（真 Electron、临时目录）：界面与内核各自打包。
 *   一致：媒体块里粘贴 B 站链接 ⇒ 不报错，关掉重开还在；
 *   内核是旧版（不认识 `_remote`）⇒ 开机就说版本不同；粘贴被拒收时说一声，能关掉，再被拒收还会再说。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-kernel-skew-electron.mjs`（SHOT=<png> 存图）
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const URL_ = 'https://www.bilibili.com/video/BV1GJ411x7h7'
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (ok, msg, got = '') => {
  if (!ok) failed++
  console.log(ok ? `PASS ${msg}` : `FAIL ${msg}：${JSON.stringify(got)}`)
}
const launch = async (root, dir) => {
  const app = await _electron.launch({ args: [root, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(1200)
  return { app, page }
}
const notice = (page) => page.evaluate(() => { const e = document.getElementById('boot-notice'); return e.hidden ? null : e.textContent })
const paste = async ({ app, page }) => {
  await page.locator('#editor .blk:not([data-depth="0"]) .tx[contenteditable], #editor .blk .tx').last().click()
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media'))
  const input = page.locator('.media-input input, form input[placeholder]').last()
  await input.waitFor()
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), URL_)
  await input.focus()
  await page.keyboard.press('Control+V')
  await page.waitForTimeout(1500)
}
const saved = (dir) => {
  const file = join(dir, readdirSync(dir, { recursive: true }).find((f) => /(^|[\\/])qua\.db$/.test(f)))
  const db = new DatabaseSync(file, { readOnly: true })
  const n = db.prepare("select count(*) n from BlockProperty where name = '_remote' and value like '%BV1GJ411x7h7%'").get().n
  db.close()
  return n
}

{
  const dir = mkdtempSync(join(tmpdir(), 'qua-skew-a-'))
  const run = await launch(ROOT, dir)
  check((await notice(run.page)) === null, '版本一致：开机没有提示', await notice(run.page))
  await paste(run)
  check((await notice(run.page)) === null, '粘贴 B 站链接不报错', await notice(run.page))
  await run.app.close()
  check(saved(dir) === 1, '链接写进了库', saved(dir))
  rmSync(dir, { recursive: true, force: true })
}
{
  const dir = mkdtempSync(join(tmpdir(), 'qua-skew-b-'))
  const root = mkdtempSync(join(tmpdir(), 'qua-skew-app-'))
  for (const d of ['dist', 'node_modules', 'build', 'public']) symlinkSync(join(ROOT, d), join(root, d), 'junction')
  cpSync(join(ROOT, 'package.json'), join(root, 'package.json'))
  cpSync(join(ROOT, 'dist-electron'), join(root, 'dist-electron'), { recursive: true })
  const kernel = join(root, 'dist-electron', 'kernel.cjs')
  writeFileSync(kernel, readFileSync(kernel, 'utf8').replaceAll('"_remote"', '"_remote_old"'))
  const run = await launch(root, dir)
  const { page } = run
  check(/不是同一个版本/.test((await notice(page)) ?? ''), '内核是旧版：开机就说版本不同', await notice(page))
  await page.locator('.boot-notice-close').click()
  check((await notice(page)) === null, '提示能关掉', await notice(page))
  await paste(run)
  check(/保存失败/.test((await notice(page)) ?? ''), '粘贴被拒收时说一声', await notice(page))
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  await page.locator('.boot-notice-close').click()
  check((await notice(page)) === null, '保存失败的提示也能关掉', await notice(page))
  await paste(run)
  check(/保存失败/.test((await notice(page)) ?? ''), '再被拒收还会再说', await notice(page))
  await run.app.close()
  for (const d of ['dist', 'node_modules', 'build', 'public']) rmSync(join(root, d), { force: true })
  rmSync(root, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed ? `${failed} 项失败` : '全部通过')
process.exit(failed ? 1 : 0)
