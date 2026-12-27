/**
 * SQL 查询块的真机走查：插入 → 出表 → 改笔记自动跟上 → 点一行打开 → 报错与超时。
 *
 * 单测管「查得对、绕不过」，这里管接线：执行进程真的起得来、死循环掐得掉而窗口不卡、
 * 掐掉之后还能接着查。先 `build:test` 与 `build:electron`，再
 * `node checks/probe-sql-electron.mjs`；给 `QUA_SHOT=目录` 会顺手存图。
 * 窗口默认不露面，想看着它跑就给 `QUA_SHOW=1`。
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

const quiet = process.env.QUA_SHOW ? [] : ['-r', join(ROOT, 'checks/quiet-window.cjs')]
const app = await _electron.launch({ args: [...quiet, ROOT, `--user-data-dir=${dir}`], env, timeout: 30_000 })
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
        face: el.dataset.face,
        cards: [...el.querySelectorAll('.blk-sql-card')].map((c) => [...c.children].map((x) => x.textContent)),
        fills: [...el.querySelectorAll('.blk-sql-fill')].map((x) => {
          const track = x.parentElement.getBoundingClientRect().width
          return Math.round((x.getBoundingClientRect().width / track) * 100)
        }),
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
  /** 改查询源：点「编辑查询」、填弹层里的 SQL、保存 */
  const write = async (sql) => {
    await page.locator('#editor .blk-sql-act[aria-label="编辑查询"]').last().click()
    const editor = page.locator('.sql-source-code .cm-content').last()
    await editor.waitFor()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText(sql)
    await page.locator('.sql-source-save').last().click()
    await page.waitForTimeout(180)
  }

  await invoke('core.page/create', { name: 'SQL 走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('苹果一号')
  await page.keyboard.press('Enter')
  await page.keyboard.type('苹果二号')
  await page.keyboard.press('Enter')
  await page.keyboard.type('无关笔记')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sql')
  await page.waitForTimeout(400)
  await shot('sql-slash')
  await page.keyboard.press('Enter')
  const inserted = await page.locator('#editor .blk-sql-read').waitFor({ timeout: 5000 }).then(() => true, () => false)
  check('斜杠插入的是 SQL 查询块', inserted)
  let [ok, got] = await until((f) => f.state === 'ok' && f.rows.length > 0)
  check('模板不改就出表，id 列不画出来', ok && got.head.join() === 'name,modified', got)

  await write("SELECT id, text AS 名称 FROM blocks WHERE text LIKE '苹果%' ORDER BY text")
  ;[ok, got] = await until((f) => f.rows.length === 2)
  check('改完源码出新结果', ok, got)

  await page.locator('#editor .blk-flow', { hasText: '苹果二号' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('苹果三号')
  ;[ok, got] = await until((f) => f.rows.length === 3)
  check('改笔记后结果自己跟上（含刚打的字）', ok, got)
  await shot('sql-result')

  const qid = await page.evaluate(() => {
    const row = document.querySelector('#editor .blk-sql-read')?.closest('.blk[data-block-id]')
    return row?.getAttribute('data-block-id') ?? ''
  })
  // 先离开刚改过的笔记行（失焦会提交 modified），等这一轮跟进查询落定，再单独观察改标题
  await page.evaluate((id) => window.__qua.focusBlock(id, 0), qid)
  await page.waitForTimeout(900)
  await page.evaluate(() => {
    const body = document.querySelector('#editor .blk-sql-body')
    window.__sqlBodyMutations = 0
    window.__sqlObserver = new MutationObserver(() => window.__sqlBodyMutations++)
    if (body) window.__sqlObserver.observe(body, { subtree: true, childList: true, characterData: true })
  })
  await page.keyboard.press('End')
  await page.keyboard.insertText('汇总')
  await page.waitForTimeout(900)
  const titleEdit = await page.evaluate(() => {
    window.__sqlObserver?.disconnect()
    const count = document.querySelector('#editor .blk-sql-read')?.closest('.queryview')?.querySelector('.queryview-count')?.textContent ?? ''
    return { mutations: window.__sqlBodyMutations, count }
  })
  check('改查询块标题不触发重查/重绘结果区', titleEdit.mutations === 0 && titleEdit.count.includes('3'), titleEdit)

  // 改不在结果里的笔记：仍会静默查一次，但结果相同不重铺、条数与笔记不闪成「正在查询／—」
  await page.locator('#editor .blk-flow', { hasText: '无关笔记' }).first().click()
  await page.keyboard.press('End')
  await page.waitForTimeout(900)
  await page.evaluate(() => {
    window.__sqlQuietMutations = 0
    window.__sqlQuietObserver = new MutationObserver(() => window.__sqlQuietMutations++)
    const targets = [
      document.querySelector('#editor .blk-sql-body'),
      document.querySelector('#editor .blk-sql-note'),
      document.querySelector('#editor .blk-sql-read')?.closest('.queryview')?.querySelector('.queryview-count'),
    ]
    for (const t of targets) if (t) window.__sqlQuietObserver.observe(t, { subtree: true, childList: true, characterData: true })
  })
  await page.keyboard.insertText('改')
  await page.waitForTimeout(900)
  const quietEdit = await page.evaluate(() => {
    window.__sqlQuietObserver?.disconnect()
    const count = document.querySelector('#editor .blk-sql-read')?.closest('.queryview')?.querySelector('.queryview-count')?.textContent ?? ''
    return { mutations: window.__sqlQuietMutations, count }
  })
  check('改结果外的文本：结果相同不重绘、不闪加载态', quietEdit.mutations === 0 && quietEdit.count.includes('3'), quietEdit)

  const refreshState = await page.evaluate(async () => {
    const panel = document.querySelector('#editor .blk-sql-read')?.closest('.queryview')
    const body = document.querySelector('#editor .blk-sql-body')
    let bodyMut = 0
    const ob = new MutationObserver(() => bodyMut++)
    if (body) ob.observe(body, { subtree: true, childList: true, characterData: true })
    panel?.querySelector('.queryview-refresh')?.click()
    await new Promise((r) => setTimeout(r, 500))
    ob.disconnect()
    const countEl = panel?.querySelector('.queryview-count')
    return {
      bodyMut,
      count: countEl?.textContent ?? '',
      busy: countEl?.hasAttribute('aria-busy') ?? false,
      note: document.querySelector('#editor .blk-sql-note')?.textContent ?? '',
    }
  })
  check('显式刷新相同结果：不重铺、待定态与 note 收干净', refreshState.bodyMut === 0 && refreshState.count.includes('3') && !refreshState.busy && refreshState.note === '', refreshState)

  await page.locator('#editor .blk-sql-body').click({ position: { x: 5, y: 5 } })
  await page.waitForTimeout(200)
  check('点结果区不会误开编辑弹层', (await page.locator('.sql-source-editor').count()) === 0)

  await page.locator('#editor .blk-sql-act[aria-label="编辑查询"]').last().click()
  await page.locator('.sql-source-code .cm-content').last().waitFor()
  const codeUi = await page.evaluate(() => ({
    editors: document.querySelectorAll('.sql-source-editor .sql-source-code .cm-editor').length,
    gutters: document.querySelectorAll('.sql-source-editor .sql-source-code .cm-gutters').length,
    textarea: document.querySelectorAll('.sql-source-editor textarea').length,
  }))
  check('编辑查询复用 CM6 代码编辑器（行号 + 语法高亮宿主）', codeUi.editors === 1 && codeUi.gutters === 1 && codeUi.textarea === 0, codeUi)
  await page.locator('.sql-source-code .cm-content').last().click()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(160)
  check('Esc 关闭查询源编辑且不写回', (await page.locator('.sql-source-editor').count()) === 0 && (await face()).state === 'ok')

  await write(`SELECT count(*) AS "笔记总数(条)", 250 AS "任务总数(个)", 78 AS "完成率(%)",
    17 AS "项目总数(个)", 6 AS "项目完成率(%)" FROM blocks WHERE text LIKE '苹果%'`)
  ;[ok, got] = await until((f) => f.face === 'cards')
  check(
    '一行全是数：画成卡片，百分比并进左边那张',
    ok && JSON.stringify(got.cards) === JSON.stringify([['笔记总数', '3条'], ['任务总数', '250个', '完成率 78%', ''], ['项目总数', '17个', '项目完成率 6%', '']]),
    got,
  )
  check('刻度长短跟着数走', ok && Math.abs(got.fills[0] - 78) <= 3 && Math.abs(got.fills[1] - 6) <= 3, got?.fills)
  await shot('sql-cards')
  await page.emulateMedia({ colorScheme: 'dark' })
  await shot('sql-cards-dark')
  await page.emulateMedia({ colorScheme: null })
  await write("SELECT '知识管理' AS 领域, 42 AS 条数 UNION ALL SELECT '内容创作', 21 UNION ALL SELECT '<b>身心健康</b>', 7 ORDER BY 2 DESC")
  ;[ok, got] = await until((f) => f.rows.length === 3 && f.fills.length === 3)
  check('名称＋数量：按最大值画占比条', ok && got.fills.join() === '100,50,17', got)
  check('结果里的标签只是字', ok && got.rows[2][0] === '<b>身心健康</b>', got?.rows)
  await shot('sql-bars')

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
