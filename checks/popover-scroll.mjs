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
import { requireElectronDesktop } from './electron-desktop.mjs'

requireElectronDesktop()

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
  // 查询栏和足够触发虚拟化的长日记只在示例库中，个人库只有今天的空行。
  const personal = await app.firstWindow()
  await personal.waitForFunction(() => Boolean(window.__qua))
  const [page] = await Promise.all([
    app.waitForEvent('window', { timeout: 10000 }),
    personal.evaluate(() => window.qua.openExampleLibrary()),
  ])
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
  // 锚点滚出视口：菜单不关、也不夹在屏幕边缘，而是按固定偏移随锚点出屏被裁切，滚回自动复原
  await closeAll()
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(300)
  await page.locator('#editor .blk .marker').first().click({ button: 'right' })
  await page.waitForTimeout(250)
  const pair = (sel) => page.evaluate((s) => {
    const e = document.querySelector(s)
    const m = document.querySelector('.layer:not(.layer-sub)')
    return { alive: Boolean(m), top: e?.getBoundingClientRect().top ?? null, menuTop: m?.getBoundingClientRect().top ?? null }
  }, sel)
  const up0 = await pair('#editor .blk .marker')
  const offDelta = await page.evaluate(() => Math.ceil(document.querySelector('#editor .blk .marker').getBoundingClientRect().bottom + 60))
  await scrollBy(offDelta)
  await page.waitForTimeout(250)
  const up1 = await pair('#editor .blk .marker')
  check(up1.alive && Math.abs((up1.menuTop - up1.top) - (up0.menuTop - up0.top)) < 2 && up1.menuTop < -20,
    `锚点向上出屏：菜单裁切不关闭（偏移 ${(up0.menuTop - up0.top).toFixed(1)} → ${(up1.menuTop - up1.top).toFixed(1)}，menuTop=${up1.menuTop?.toFixed(1)}）`)
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(250)
  const up2 = await pair('#editor .blk .marker')
  check(up2.alive && Math.abs(up2.menuTop - up0.menuTop) < 2,
    `滚回原位：菜单回到打开位置（${up0.menuTop?.toFixed(1)} → ${up2.menuTop?.toFixed(1)}）`)
  await closeAll()

  // 反方向：往上滚回顶使锚点从下方出屏，同样裁切不关、回来复原
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1200 })
  await page.waitForTimeout(300)
  const mk = await page.evaluate(() => {
    const el = [...document.querySelectorAll('#editor .blk .marker')].find((e) => { const r = e.getBoundingClientRect(); return r.top > 100 && r.bottom < window.innerHeight - 100 })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: el.closest('.blk')?.dataset.blockId }
  })
  if (mk) await page.mouse.click(mk.x, mk.y, { button: 'right' })
  await page.waitForTimeout(250)
  const downSel = `#editor .blk[data-block-id="${mk?.id}"] .marker`
  const dn0 = await pair(downSel)
  check(dn0.alive, '锚点向下出屏场景：菜单已打开')
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(250)
  const dn1 = await pair(downSel)
  check(dn1.alive && Math.abs((dn1.menuTop - dn1.top) - (dn0.menuTop - dn0.top)) < 2 && dn1.top > await page.evaluate(() => window.innerHeight),
    `锚点向下出屏：菜单裁切不关闭（偏移 ${(dn0.menuTop - dn0.top).toFixed(1)} → ${(dn1.menuTop - dn1.top).toFixed(1)}，top=${dn1.top?.toFixed(1)}）`)
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1200 })
  await page.waitForTimeout(250)
  const dn2 = await pair(downSel)
  check(dn2.alive && Math.abs(dn2.menuTop - dn0.menuTop) < 2,
    `滚回原位：菜单复原（${dn0.menuTop?.toFixed(1)} → ${dn2.menuTop?.toFixed(1)}）`)

  // 滚远到锚点行被虚拟化摘掉：回落按打开时基线算，不能丢首段位移留永久偏移
  await closeAll()
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(250)
  await page.locator('#editor .blk .marker').first().click({ button: 'right' })
  await page.waitForTimeout(250)
  const vid = await page.evaluate(() => document.querySelector('#editor .blk .marker')?.closest('.blk')?.dataset.blockId ?? '')
  const v0 = await pair('#editor .blk .marker')
  const far = await page.evaluate(() => {
    const s = document.querySelector('#scroll')
    s.scrollTop = Math.min(s.scrollHeight, 2500)
    return s.scrollTop
  })
  await page.waitForTimeout(300)
  const gone = await page.evaluate((id) => !document.querySelector(`#editor .blk[data-block-id="${id}"]`), vid)
  const vMid = await page.evaluate(() => {
    const m = document.querySelector('.layer:not(.layer-sub)')
    return { alive: Boolean(m), menuTop: m?.getBoundingClientRect().top ?? null }
  })
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(300)
  const v1 = await page.evaluate(() => {
    const m = document.querySelector('.layer:not(.layer-sub)')
    return { alive: Boolean(m), menuTop: m?.getBoundingClientRect().top ?? null }
  })
  check(far >= 1500 && gone && vMid.alive && Math.abs((vMid.menuTop - v0.menuTop) + far) < 2 && v1.alive && Math.abs(v1.menuTop - v0.menuTop) < 2,
    `锚点虚拟化摘除后滚回：菜单复原（far=${far.toFixed(0)} gone=${gone} mid=${vMid.menuTop?.toFixed(1)} ${v0.menuTop?.toFixed(1)} → ${v1.menuTop?.toFixed(1)}）`)
  await closeAll()

  // 反向：从下方出屏并被摘除，再滚回原位
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 2500 })
  await page.waitForTimeout(300)
  const farMk = await page.evaluate(() => {
    const el = [...document.querySelectorAll('#editor .blk .marker')].find((e) => { const r = e.getBoundingClientRect(); return r.top > 100 && r.bottom < window.innerHeight - 100 })
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, id: el.closest('.blk')?.dataset.blockId }
  })
  if (farMk) {
    await page.mouse.click(farMk.x, farMk.y, { button: 'right' })
    await page.waitForTimeout(250)
    const f0 = await page.evaluate(() => {
      const m = document.querySelector('.layer:not(.layer-sub)')
      return { alive: Boolean(m), menuTop: m?.getBoundingClientRect().top ?? null }
    })
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
    await page.waitForTimeout(300)
    const goneBack = await page.evaluate((id) => !document.querySelector(`#editor .blk[data-block-id="${id}"]`), farMk.id)
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 2500 })
    await page.waitForTimeout(300)
    const f1 = await page.evaluate(() => {
      const m = document.querySelector('.layer:not(.layer-sub)')
      return { alive: Boolean(m), menuTop: m?.getBoundingClientRect().top ?? null }
    })
    check(goneBack && f0.alive && f1.alive && Math.abs(f1.menuTop - f0.menuTop) < 2,
      `锚点从下方出屏后滚回：菜单复原（gone=${goneBack} ${f0.menuTop?.toFixed(1)} → ${f1.menuTop?.toFixed(1)}）`)
  } else {
    check(false, '反向虚拟化场景：2500 处找不到可见块标')
  }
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
