/**
 * SQL 查询块的真机走查：插入 → 出表 → 改笔记自动跟上 → 点一行打开 → 报错与超时。
 *
 * 单测管「查得对、绕不过」，这里管接线：执行进程真的起得来、死循环掐得掉而窗口不卡、
 * 掐掉之后还能接着查。先 `build:test` 与 `build:electron`，再
 * `node checks/probe-sql-electron.mjs`；给 `QUA_SHOT=目录` 会顺手存两张图。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-sql-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let failed = 0
const check = (name, ok, got) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(got)}`}`)
}

const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`], env })
try {
  const page = await app.firstWindow()
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const face = () =>
    page.evaluate(() => {
      const el = document.querySelector('#editor .blk-sql-read')
      return el && {
        state: el.dataset.state,
        note: el.querySelector('.blk-sql-note')?.textContent,
        head: [...el.querySelectorAll('th')].map((x) => x.textContent),
        rows: [...el.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.textContent)),
        h: Math.round(el.getBoundingClientRect().height),
      }
    })
  const until = async (pred, ms = 8000) => {
    const end = Date.now() + ms
    let last
    do {
      last = await face()
      if (last && pred(last)) return [true, last]
      await page.waitForTimeout(80)
    } while (Date.now() < end)
    return [false, last]
  }
  const shot = async (name) => {
    if (process.env.QUA_SHOT) await page.screenshot({ path: join(process.env.QUA_SHOT, `${name}.png`) })
  }
  /** 改源码走真实的写态：点「编辑代码」、全选、打字、Esc */
  const write = async (sql) => {
    await page.locator('#editor .blk-sql-act').last().click()
    await page.locator('#editor .blk-code-edit .cm-content').waitFor()
    await page.keyboard.press('Control+A')
    await page.keyboard.insertText(sql)
    await page.keyboard.press('Escape')
  }

  await invoke('core.page/create', { name: 'SQL 走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('苹果一号')
  await page.keyboard.press('Enter')
  await page.keyboard.type('苹果二号')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sql')
  await page.waitForTimeout(400)
  await shot('sql-slash')
  await page.keyboard.press('Enter')
  const inserted = await page.locator('#editor .blk-code-edit .cm-content').waitFor({ timeout: 5000 }).then(() => true, () => false)
  check('斜杠插入，直接进写态', inserted)
  await page.keyboard.press('Escape')
  let [ok, got] = await until((f) => f.state === 'ok' && f.rows.length > 0)
  check('模板不改就出表，id 列不画出来', ok && got.head.join() === 'name,modified', got)

  await write("SELECT id, text AS 名称 FROM blocks WHERE text LIKE '苹果%' ORDER BY text")
  ;[ok, got] = await until((f) => f.rows.length === 2)
  check('改完源码出新结果', ok && got.note === '共 2 条', got)

  await page.locator('#editor .blk-flow', { hasText: '苹果二号' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('苹果三号')
  ;[ok, got] = await until((f) => f.rows.length === 3)
  check('改笔记后结果自己跟上（含刚打的字）', ok, got)
  await shot('sql-result')

  const before = await page.evaluate(() => document.querySelectorAll('#editor .blk-code-edit').length)
  await page.locator('#editor .blk-sql-note').click()
  await page.waitForTimeout(200)
  check('点结果区不会误进源码', before === 0 && (await page.locator('#editor .blk-code-edit').count()) === 0)

  await write('SELECT titel FROM blocks')
  ;[ok, got] = await until((f) => f.state === 'error')
  check('写错列名说人话', ok && got.note === '没有「titel」这一列', got)
  await write('SELECT * FROM Block')
  ;[ok, got] = await until((f) => /只能读取/.test(f.note))
  check('读底表被拒', ok, got)

  await page.evaluate(() => {
    window.__gap = 0
    let last = performance.now()
    window.__beat = setInterval(() => {
      const now = performance.now()
      window.__gap = Math.max(window.__gap, now - last)
      last = now
    }, 20)
  })
  await write('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c')
  ;[ok, got] = await until((f) => /已停止/.test(f.note), 9000)
  const gap = await page.evaluate(() => (clearInterval(window.__beat), Math.round(window.__gap)))
  check(`死循环被掐掉，窗口没冻住（最长 ${gap}ms）`, ok && gap < 500, { got, gap })

  await page.locator('#editor .blk-flow', { hasText: '苹果三号' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('改')
  await page.waitForTimeout(900)
  const wait = await page.evaluate(async () => {
    const at = performance.now()
    await window.qua.sql('SELECT 1', null, '2026-12-25')
    return Math.round(performance.now() - at)
  })
  check(`超时的查询不会每改一次笔记就重跑（别的查询只等 ${wait}ms）`, wait < 1500, wait)

  await write("SELECT id, text AS 名称 FROM blocks WHERE text = '苹果一号'")
  ;[ok, got] = await until((f) => f.rows.length === 1)
  check('掐掉之后还能接着查', ok, got)
  await page.locator('#editor .blk-sql-body tbody tr').first().click()
  await page.waitForTimeout(600)
  const opened = await page.evaluate(() => document.querySelector('#editor')?.textContent.includes('苹果二号'))
  check('点一行打开那一块（离开了原来的整页）', opened === false, opened)
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
