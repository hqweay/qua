/**
 * 分栏的真机走查：插入 → 两列各写各的 → 拖宽 → 撤销 → 加列 → 变窄上下排 → 重开还在。
 *
 * 单测管「列宽怎么算」，这里管接线：打字时光标不丢、拖一次只算一步撤销、写进去的真落了盘。
 * 先 `build:test` 与 `build:electron`，再 `node checks/probe-columns-electron.mjs`；
 * 给 `QUA_SHOT=目录` 会顺手存图。窗口默认不露面，想看着它跑就给 `QUA_SHOW=1`。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-cols-'))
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
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const shot = async (name) => {
    if (process.env.QUA_SHOT) await page.screenshot({ path: join(process.env.QUA_SHOT, `${name}.png`) })
  }
  const cols = () =>
    page.evaluate(() => {
      const root = document.querySelector('#editor .vcols-view')
      return root && {
        stacked: root.hasAttribute('data-stacked'),
        cols: [...root.querySelectorAll(':scope > .vcols-col')].map((c) => {
          const r = c.getBoundingClientRect()
          return { id: c.dataset.column, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), text: [...c.querySelectorAll('.tx')].map((x) => x.textContent) }
        }),
      }
    })
  const until = async (pred, ms = 5000) => {
    const end = Date.now() + ms
    let last
    do {
      last = await cols()
      if (last && pred(last)) return [true, last]
      await page.waitForTimeout(60)
    } while (Date.now() < end)
    return [false, last]
  }
  const col = (n) => page.locator('#editor .vcols-col').nth(n)
  const widths = (s) => s.cols.map((c) => c.w)

  await invoke('core.page/create', { name: '分栏走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('/columns')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  let [ok, got] = await until((s) => s.cols.length === 2)
  check('斜杠插入就是并排的两列，一样宽', ok && !got.stacked && got.cols[0].y === got.cols[1].y && Math.abs(got.cols[0].w - got.cols[1].w) <= 1, got)

  await col(0).locator('.blk-flow').first().click()
  await page.evaluate(() => { window.__first = document.querySelector('#editor .vcols-col .tx') })
  await page.keyboard.type('左边这一列慢慢打字', { delay: 90 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('第二行', { delay: 90 })
  ;[ok, got] = await until((s) => s.cols[0].text.join('|') === '左边这一列慢慢打字|第二行')
  check('慢慢打字、回车换行，光标一直在这一列', ok, got)
  await col(1).locator('.blk-flow').first().click()
  await page.keyboard.type('右边')
  await page.keyboard.press('Enter')
  await page.keyboard.type('也有内容')
  ;[ok, got] = await until((s) => s.cols[1].text.join('|') === '右边|也有内容')
  check('第二列照常编辑，第一列没被动过', ok && got.cols[0].text[1] === '第二行', got)
  await shot('columns')

  const even = widths(await cols())
  const bar = await page.locator('#editor .vcols-divider').first().boundingBox()
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(bar.x + bar.width / 2 - i * 5, bar.y + bar.height / 2)
  await page.mouse.up()
  ;[ok, got] = await until((s) => Math.abs(s.cols[0].w - (even[0] - 40)) <= 2)
  check('往左拖 40px，左列就窄 40px，右列补上', ok && Math.abs(got.cols[1].w - (even[1] + 40)) <= 2, { even, now: widths(got) })
  await page.waitForTimeout(300)
  await shot('columns-dragged')

  await col(0).locator('.blk-flow').first().click()
  await page.keyboard.press('Control+z')
  ;[ok, got] = await until((s) => Math.abs(s.cols[0].w - even[0]) <= 1)
  check('撤销一次就回到拖之前，文字还在', ok && got.cols[1].text.join('|') === '右边|也有内容', got)
  await page.keyboard.press('Control+Shift+z')
  ;[ok, got] = await until((s) => Math.abs(s.cols[0].w - (even[0] - 40)) <= 2)
  check('重做回到拖过的宽度', ok, widths(got))

  const row = col(0).locator('.blk').nth(1)
  await row.hover()
  const from = await row.locator(':scope > .left .marker').boundingBox()
  const to = await col(1).locator('.blk').nth(1).boundingBox()
  const [fx, fy, tx, ty] = [from.x + from.width / 2, from.y + from.height / 2, to.x + 60, to.y + to.height - 3]
  await page.mouse.move(fx, fy)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(fx + ((tx - fx) * i) / 12, fy + ((ty - fy) * i) / 12)
    await page.waitForTimeout(25)
  }
  await page.mouse.up()
  ;[ok, got] = await until((s) => s.cols[1].text.includes('第二行') && s.cols[0].text.length === 1)
  check('一行能从左列拖到右列', ok, got)
  await page.waitForTimeout(500)
  await page.keyboard.press('Control+z')
  ;[ok, got] = await until((s) => s.cols[0].text[1] === '第二行')
  check('拖错了撤销一次就回来', ok, got)

  const node = await page.evaluateHandle(() => document.querySelector('#editor .vcols-col'))
  await page.locator('#editor .blk-view-body .queryview-newrow').click()
  ;[ok, got] = await until((s) => s.cols.length === 3)
  check('「新建一列」加在最右边，原来那列没有重建', ok && (await page.evaluate((n) => n.isConnected, node)), got)

  await page.locator('#editor .blk-view-body .queryview-newrow').click()
  await until((s) => s.cols.length === 4)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 820))
  ;[ok, got] = await until((s) => s.stacked)
  check('窗口变窄放不下：改成上下排', ok && got.cols[1].y > got.cols[0].y && got.cols[0].x === got.cols[1].x, got)
  await shot('columns-stacked')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 820))
  ;[ok, got] = await until((s) => !s.stacked)
  check('变宽又并排', ok, got)
  await shot('columns-four')

  const saved = got
  await page.waitForTimeout(900)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua))
  ;[ok, got] = await until((s) => s.cols.length === 4)
  if (!ok) {
    const id = await page.evaluate(() => window.__qua.pages().find((p) => p.title === '分栏走查')?.id)
    await invoke('core.page/open', { pageId: id })
    ;[ok, got] = await until((s) => s.cols.length === 4)
  }
  const ratio = (s) => s.cols[0].w / s.cols[1].w
  check('重开还在：内容与列宽都落了盘', ok && Math.abs(ratio(got) - ratio(saved)) < 0.03 && got.cols[0].text[1] === '第二行', { saved, got })

  await page.locator('#editor .vcols-divider').first().dblclick()
  ;[ok, got] = await until((s) => Math.max(...widths(s)) - Math.min(...widths(s)) <= 1)
  check('双击分隔线恢复等宽', ok, widths(got))
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
