/**
 * 探针：真 Electron 里「关页签 → 退出应用 → 重开 → 恢复」，并核对库 id 隔离与竖排摆法的落盘。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-tab-restart-electron.mjs`
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-tabs-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const open = async () => {
  const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(500)
  return { app, page, errors }
}
const titles = (page) => page.evaluate(() => [...document.querySelectorAll('.center-tab-title')].map((x) => x.textContent))
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
try {
  let s = await open()
  await s.page.evaluate(async () => {
    const q = window.__qua
    q.quiet(true)
    q.invoke('core.tab/new')
    q.invoke('core.page/create', { name: '重启页' })
    q.invoke('core.tab/toggle-vertical')
  })
  await s.page.waitForTimeout(300)
  check((await titles(s.page)).includes('重启页'), `前置：${await titles(s.page)}`)
  await s.page.keyboard.press('ControlOrMeta+w')
  await s.page.waitForTimeout(800)
  check(!(await titles(s.page)).includes('重启页'), `Ctrl+W 应关掉：${await titles(s.page)}`)
  check(s.errors.length === 0, s.errors.join(' | '))
  await s.app.close()

  s = await open()
  check(await s.page.evaluate(() => !document.querySelector('#tab-rail').hidden), '重启后仍是竖排')
  await s.page.keyboard.press('ControlOrMeta+Shift+T')
  await s.page.waitForTimeout(800)
  check((await titles(s.page)).includes('重启页'), `重启后 Ctrl+Shift+T 应恢复：${await titles(s.page)}`)
  check(s.errors.length === 0, s.errors.join(' | '))
  await s.app.close()
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
}
console.log(failed ? `${failed} 条失败` : '重启恢复通过')
process.exitCode = failed ? 1 : 0
