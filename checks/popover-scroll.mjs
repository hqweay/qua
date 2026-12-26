/**
 * `pnpm check:popover-scroll` —— 真 Electron 回测：弹窗/菜单滚动时跟锚点走，不钉在屏幕上。
 *
 * 回归对象：查询块/底部查询的选项弹窗、中心筛选与条件树、条件树里的「添加条件」菜单、
 * 块标右键菜单（触发元素是行内 SVG，不是 HTMLElement）、顶栏入口。
 *
 * 前提：先 `pnpm build:test`（`window.__qua` 测试面在 dist 里）；`check:electron` 已串上本脚本。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-popover-scroll-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (cond, msg) => {
  if (cond) console.log(`  PASS ${msg}`)
  else { failed++; console.error(`  FAIL ${msg}`) }
}
const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(1000)

  const closeAll = async () => {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(80)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(80)
  }
  const scrollBy = (d) => page.evaluate((n) => {
    const s = document.querySelector('#scroll')
    if (!s) throw new Error('#scroll missing')
    s.scrollTop += n
  }, d)
  const tops = (sel) => page.evaluate((s) => {
    const e = document.querySelector(s)
    return e ? { top: e.getBoundingClientRect().top, alive: true } : { top: null, alive: false }
  }, sel)

  /** 打开一层后滚正文：浮层必须跟触发元素同移（相对位移差 <14px），或自己收起，绝不原地钉住 */
  const follow = async (label, open, triggerSel, overlaySel, delta) => {
    await closeAll()
    await open()
    await page.waitForTimeout(250)
    const t0 = await tops(triggerSel)
    const o0 = await tops(overlaySel)
    if (!t0.alive || !o0.alive) {
      check(false, `${label}：没打开（trigger=${t0.alive} overlay=${o0.alive}）`)
      return
    }
    await scrollBy(delta)
    await page.waitForTimeout(220)
    const t1 = await tops(triggerSel)
    const o1 = await tops(overlaySel)
    const dt = t1.top - t0.top
    if (!o1.alive) {
      check(true, `${label}：滚动后收起，未钉在屏幕上（dt=${dt.toFixed(1)}）`)
    } else {
      const dm = o1.top - o0.top
      check(Math.abs(dt - dm) < 14, `${label}：跟随滚动 dt=${dt.toFixed(1)} dm=${dm.toFixed(1)}`)
    }
  }

  console.log('popover-scroll 回测：')
  await follow('块标右键菜单（SVG 触发）',
    () => page.locator('#editor .blk .marker').first().click({ button: 'right' }),
    '#editor .blk .marker', '.layer:not(.layer-sub)', 100)

  await follow('中心筛选面板',
    () => page.locator('.center-filter').click(),
    '.center-filter', '.popover.quick-filter', 100)

  // 从旧浮层内部打开新浮层：旧面一拆，新锚点元素会离树，必须继承旧面锚点才开得出来
  await closeAll()
  await page.locator('.center-filter').click()
  await page.waitForTimeout(250)
  await page.locator('[data-filter-edit]').click()
  await page.waitForTimeout(250)
  check(await page.locator('.popover.qt').count() > 0, '中心筛选 → 编辑条件… 打开条件树（锚点继承）')
  const add = page.locator('[data-qt="add"]').first()
  if (await add.count()) {
    await add.click()
    await page.waitForTimeout(200)
    const before = await tops('[data-qt="add"]')
    await scrollBy(60)
    await page.waitForTimeout(220)
    const after = await tops('[data-qt="add"]')
    const menu = await tops('.layer:not(.layer-sub)')
    check(!menu.alive || Math.abs((menu.top - before.top) - (after.top - before.top)) < 14,
      `条件树「添加条件」菜单随触发按钮移动（dt=${(after.top - before.top).toFixed(1)} dm=${menu.alive ? (menu.top - before.top).toFixed(1) : 'closed'}）`)
  } else {
    check(false, '条件树里找不到 [data-qt="add"]')
  }
  await closeAll()

  // 底部派生查询（随正文滚动）：滚到日记底部让挂载区出现，激活「今天的待办」页签
  await page.evaluate(() => { const s = document.querySelector('#scroll'); s.scrollTop = s.scrollHeight })
  await page.waitForTimeout(600)
  const todoTab = page.locator('.mount-tab', { hasText: '今天的待办' }).first()
  if (await todoTab.count()) { await todoTab.click(); await page.waitForTimeout(400) }
  await follow('底部查询-分组排序弹窗',
    () => page.locator('.queryview-arrange').first().click(),
    '.queryview-arrange', '.popover', -80)

  await follow('顶栏搜索面板（固定锚点）',
    () => page.locator('[data-tip="搜索"]').first().click(),
    '[data-tip="搜索"]', '.popover', 100)

  // 锚点滚出视口 ⇒ 收起，不能被 placeNear 夹在屏幕顶边「一直停留在上面」
  await closeAll()
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(300)
  await page.locator('#editor .blk .marker').first().click({ button: 'right' })
  await page.waitForTimeout(250)
  const offDelta = await page.evaluate(() => {
    const r = document.querySelector('#editor .blk .marker').getBoundingClientRect()
    return Math.ceil(r.bottom + 60)
  })
  await scrollBy(offDelta)
  await page.waitForTimeout(250)
  check(await page.locator('.layer:not(.layer-sub)').count() === 0,
    `块标右键菜单：锚点向上滚出视口后收起（滚 ${offDelta}px），未钉在屏幕顶边`)

  await closeAll()
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1200 })
  await page.waitForTimeout(300)
  const mk = await page.evaluate(() => {
    const el = [...document.querySelectorAll('#editor .blk .marker')].find((e) => { const r = e.getBoundingClientRect(); return r.top > 100 && r.bottom < window.innerHeight - 100 })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  if (mk) await page.mouse.click(mk.x, mk.y, { button: 'right' })
  await page.waitForTimeout(250)
  check(await page.locator('.layer:not(.layer-sub)').count() > 0, '锚点向下出屏场景：菜单已打开')
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(250)
  check(await page.locator('.layer:not(.layer-sub)').count() === 0,
    '块标右键菜单：锚点向下滚出视口后收起（往上滚回顶），未钉在屏幕底边')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
if (failed) {
  console.error(`popover-scroll 回测失败（${failed} 处）`)
  process.exitCode = 1
} else {
  console.log('popover-scroll 回测通过')
}
