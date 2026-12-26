/**
 * 探针：**最近关闭**（原位恢复、历史、滚动、钉住、批量关闭、跨重启）与**垂直页签栏**
 * （搬家不换节点、折叠、拖排按纵轴、重启保持）。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-tab-bar.mjs`
 * `QUA_SHOT_DIR=…` 时顺手落几张截图。
 */
import { join } from 'node:path'
import { launch, freshPage, key, reopenPage, resolveBase } from '../scripts/harness.mjs'

const SHOTS = process.env.QUA_SHOT_DIR ?? ''
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const { base, server } = await resolveBase()
const browser = await launch()
let { ctx, page, errors } = await freshPage(browser, base)
const allErrors = [errors]
const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) })
}
const tabs = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('#center-tabs .center-tab')].map((el) => ({
      id: el.dataset.tabId,
      title: el.querySelector('.center-tab-title').textContent,
      active: el.dataset.active === '1',
      pinned: el.dataset.pinned === '1',
    })),
  )
const titles = async () => (await tabs()).map((x) => x.title).join('|')
const active = async () => (await tabs()).find((x) => x.active)?.title
const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
const settle = () => page.waitForTimeout(250)

const pages = await page.evaluate(() => {
  const q = window.__qua
  q.quiet(true)
  const out = {}
  for (const name of ['甲页', '乙页', '丙页']) {
    q.invoke('core.page/create', { name })
    out[name] = q.__editor.doc.roots[0].id
    let at = q.__editor.doc.roots[0].children[0].id
    for (let i = 0; i < 60; i++) {
      q.invoke('core.editor/insert-block', { blockId: at, text: `${name} 第 ${i} 行` })
      at = q.__editor.sel.aBlock
    }
  }
  return out
})
for (const name of ['甲页', '乙页', '丙页']) await invoke('core.block/focus-block', { blockId: pages[name], newTab: true })
await settle()
const names = await titles()
check(names.endsWith('甲页|乙页|丙页') || names.includes('甲页') && names.includes('乙页'), `前置：三页都开着，实际 ${names}`)

/* —— 原位恢复 —— */
const order = (await tabs()).map((x) => x.title)
const mid = (await tabs()).find((x) => x.title === '乙页')
await page.locator(`.center-tab[data-tab-id="${mid.id}"]`).click()
await settle()
await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 700 })
await settle()
const before = await page.evaluate(() => document.querySelector('#scroll').scrollTop)
await invoke('core.tab/toggle-pin', { tabId: mid.id })
await page.keyboard.press(key('mod+w'))
await settle()
check(!(await titles()).includes('乙页'), `关闭后不该还在：${await titles()}`)
await page.keyboard.press(key('mod+Shift+T'))
await settle()
check((await titles()) === order.join('|'), `恢复应回到原位：${await titles()} ≠ ${order.join('|')}`)
check((await active()) === '乙页', `恢复后应是当前页：${await active()}`)
check((await tabs()).find((x) => x.title === '乙页')?.pinned === true, '钉住状态应一并恢复')
const after = await page.evaluate(() => document.querySelector('#scroll').scrollTop)
check(Math.abs(after - before) < 4, `滚动位置应恢复：${before} → ${after}`)
await invoke('core.tab/toggle-pin', { tabId: (await tabs()).find((x) => x.title === '乙页').id })

/* —— 批量关闭，按从右往左逐张恢复；快捷键连按 —— */
await invoke('core.tab/close-others')
await settle()
check((await tabs()).length === 1, `关闭其他后只剩一张：${await titles()}`)
for (let i = 0; i < order.length - 1; i++) {
  await page.keyboard.press(key('mod+Shift+T'))
  await settle()
}
check((await titles()) === order.join('|'), `逐张恢复后次序应还原：${await titles()} ≠ ${order.join('|')}`)

/* —— 表面页签 —— */
await invoke('core.tab/new')
await invoke('core.surface/open', { kind: 'utility', id: 'settings' })
await settle()
const settingsTitle = await active()
await page.keyboard.press(key('mod+w'))
await settle()
await page.keyboard.press(key('mod+Shift+T'))
await settle()
check((await active()) === settingsTitle, `设置页也能恢复：${await active()} ≠ ${settingsTitle}`)
await page.keyboard.press(key('mod+w'))
await settle()

/* —— 名单菜单与已删除的页 —— */
const bing = (await tabs()).find((x) => x.title === '丙页')
await invoke('core.tab/close', { tabId: bing.id })
await settle()
await invoke('core.tab/recently-closed')
await settle()
const menu = await page.evaluate(() => document.body.innerText.includes('最近关闭') && document.body.innerText.includes('刚刚'))
check(menu, '最近关闭名单应列出条目与时间')
await shot('closed-menu')
await page.keyboard.press('Escape')

/* —— 固定到顶栏：从按钮点开，名单贴着那颗按钮；再点收起；快捷命令仍落在页签条 —— */
const pinTo = async (zone) => {
  await page.locator('#topbar-right-pins .pin-add').click()
  await settle()
  await page.keyboard.type('最近关闭')
  await settle()
  await page.keyboard.press('Enter')
  await settle()
  await page.locator(`.layer-item[data-id="place-${zone}"]`).click()
  await settle()
}
const PIN = '[data-pin-id="cmd:core.tab/recently-closed"]'
const menuBox = () => page.evaluate(() => {
  const el = document.querySelector('.layer-item[data-id^="closed:"]')?.closest('.layer')
  return el ? el.getBoundingClientRect().toJSON() : null
})
const beside = async (sel, where) => {
  await page.locator(sel).click()
  await settle()
  const m = await menuBox()
  const b = await page.locator(sel).boundingBox()
  check(m !== null && m.top >= b.y + b.height - 1 && m.top - (b.y + b.height) < 16 && m.left <= b.x + b.width && m.right >= b.x && m.right <= page.viewportSize().width,
    `${where}：名单应贴着被点的按钮且不出屏：菜单 ${JSON.stringify(m)} 按钮 ${JSON.stringify(b)}`)
  await shot(`closed-pin-${where}`)
  await page.locator(sel).click()
  await settle()
  check((await menuBox()) === null, `${where}：再点一次应收起`)
}
page.setDefaultTimeout(5000)
await pinTo('rightTools')
await beside(`#topbar-right-pins ${PIN}`, '横排')
await invoke('core.tab/toggle-vertical')
await settle()
await beside(`#topbar-right-pins ${PIN}`, '竖排')
await invoke('core.tab/toggle-vertical')
await settle()
await invoke('core.tab/recently-closed')
await settle()
const loose = await menuBox()
const home = await page.evaluate(() => {
  const list = document.querySelector('#center-tab-list')
  return (list.hidden ? document.querySelector('#center-tab-add') : list).getBoundingClientRect().toJSON()
})
check(loose !== null && loose.top >= home.bottom - 1 && loose.left <= home.right && loose.right >= home.left, `不从按钮调用时仍落在页签条：${JSON.stringify([loose, home])}`)
await page.keyboard.press('Escape')
await settle()

/* —— 垂直页签 —— */
const node = await page.evaluate(() => {
  window.__firstTab = document.querySelector('.center-tab')
  return true
})
await invoke('core.tab/toggle-vertical')
await settle()
const v = await page.evaluate(() => {
  const rail = document.querySelector('#tab-rail').getBoundingClientRect()
  const rows = [...document.querySelectorAll('#tab-rail .center-tab')].map((x) => x.getBoundingClientRect())
  const scroll = document.querySelector('#scroll').getBoundingClientRect()
  return {
    same: document.querySelector('#tab-rail .center-tab') === window.__firstTab,
    stacked: rows.every((r, i) => i === 0 || r.top >= rows[i - 1].bottom - 1),
    inside: rows.every((r) => r.left >= rail.left && r.right <= rail.right + 0.5),
    gap: scroll.left - rail.right,
    top: scroll.top,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }
})
check(node && v.same, '横竖切换应搬节点，不重建')
check(v.stacked && v.inside, `竖排几何不对：${JSON.stringify(v)}`)
check(Math.abs(v.gap) < 2 && v.overflow <= 0, `正文应紧接页签栏且不横向溢出：${JSON.stringify(v)}`)
await shot('vertical')
const firstBefore = (await tabs())[0].title
const box = await page.locator('#tab-rail .center-tab').first().boundingBox()
const last = await page.locator('#tab-rail .center-tab').last().boundingBox()
await page.mouse.move(box.x + 60, box.y + box.height / 2)
await page.mouse.down()
await page.mouse.move(last.x + 60, last.y + last.height - 4, { steps: 8 })
await page.mouse.move(last.x + 60, last.y + last.height - 3)
await page.mouse.up()
await settle()
check((await tabs()).at(-1).title === firstBefore, `竖排拖到末行之后应排最后：${await titles()}`)
await invoke('core.tab/toggle-rail')
await settle()
const cw = await page.evaluate(() => document.querySelector('#tab-rail').offsetWidth)
check(cw < 60, `折叠后应是一列图标：${cw}`)
await shot('vertical-collapsed')
await invoke('core.tab/toggle-rail')

/* —— 重启：名单与摆法都在 —— */
await page.waitForTimeout(600)
;({ ctx, page, errors } = await reopenPage(browser, ctx, base, page))
allErrors.push(errors)
await settle()
check(await page.evaluate(() => !document.querySelector('#tab-rail').hidden), '重启后仍是竖排')
await page.keyboard.press(key('mod+Shift+T'))
await page.waitForTimeout(500)
check((await titles()).includes('丙页'), `重启后仍能恢复最近关闭：${await titles()}`)
await invoke('core.tab/new')
await settle()
await shot('newtab-recent')
await invoke('core.tab/toggle-vertical')
await settle()
check(await page.evaluate(() => document.querySelector('.topbar-tabs > #center-tabs') !== null && document.querySelector('#tab-rail').hidden), '切回顶部应搬回顶栏')
await shot('horizontal')

check(allErrors.flat().length === 0, `页面报错：${allErrors.flat().join(' | ')}`)
await browser.close()
server?.close()
console.log(failed ? `${failed} 条失败` : '页签条探针全部通过')
process.exitCode = failed ? 1 : 0
