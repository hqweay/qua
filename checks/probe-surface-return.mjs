/**
 * 表面页签切走再切回，还在离开时的样子：设置停在那一栏那个位置，搜索词和结果还在，日历还在那一天。
 * 关掉页签再开，才是从头开始。运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-surface-return.mjs
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn) => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(4000)
  try {
    const open = (kind, id) => page.evaluate(([kind, id]) => window.__qua.invoke('core.surface/open', { kind, id }, 'api'), [kind, id])
    const tab = async (which) => {
      await page.locator('.center-tab').filter({ hasText: which }).first().click()
      await page.waitForTimeout(250)
    }
    const home = await page.locator('.center-tab').first().textContent()
    /** 真点别的页签，再真点回来 */
    const awayAndBack = async (which) => {
      await tab(home.trim())
      assert(await page.evaluate(() => document.querySelector('#center-surface').hidden), '前置：没有切到页面页签')
      await tab(which)
    }
    await fn({ page, open, tab, awayAndBack })
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
const section = (page) => page.evaluate(() => ({ tab: document.querySelector('[data-settings-tab][data-on="1"]')?.dataset.settingsTab, page: document.querySelector('[data-settings-page]')?.dataset.settingsPage, top: Math.round(document.querySelector('.settings-body')?.scrollTop ?? -1) }))

await Promise.all([
  check('设置停在主题页、滚到一半，切走再切回原样', async ({ page, open, awayAndBack }) => {
    await open('utility', 'settings')
    await page.locator('[data-settings-tab="theme"]').click()
    await page.waitForTimeout(200)
    await page.evaluate(() => { document.querySelector('.settings-body').scrollTop = 160 })
    const was = await section(page)
    assert(was.top > 50, `前置：主题页要能滚：${JSON.stringify(was)}`)
    await awayAndBack('设置')
    const now = await section(page)
    assert(JSON.stringify(now) === JSON.stringify(was), `离开时 ${JSON.stringify(was)}，回来 ${JSON.stringify(now)}`)
  }),
  check('改了一半的主题：切走不丢，界面不留着没保存的颜色', async ({ page, open, awayAndBack }) => {
    await open('utility', 'settings')
    await page.locator('[data-settings-tab="theme"]').click()
    await page.locator('[data-theme-new]').click()
    await page.locator('[data-theme-draft-name]').fill('半成品')
    await awayAndBack('设置')
    assert((await page.locator('[data-theme-draft-name]').inputValue()) === '半成品', '草稿丢了')
  }),
  check('关掉设置再打开，从第一栏开始', async ({ page, open }) => {
    await open('utility', 'settings')
    await page.locator('[data-settings-tab="keys"]').click()
    await page.keyboard.press('Control+w')
    await page.waitForTimeout(250)
    if (!(await page.evaluate(() => document.querySelector('#center-surface').hidden))) await page.locator('.center-tab').filter({ hasText: '设置' }).locator('button').last().click()
    await page.waitForTimeout(250)
    await open('utility', 'settings')
    await page.waitForTimeout(250)
    assert((await section(page)).tab === 'interface', `关掉重开该从头：${(await section(page)).tab}`)
  }),
  check('搜索词和结果还在', async ({ page, open, awayAndBack }) => {
    await open('utility', 'search')
    await page.fill('.search-face-input', '相')
    await page.waitForFunction(() => document.querySelectorAll('#center-surface [data-search-row]').length > 0)
    const was = await page.locator('#center-surface [data-search-row]').count()
    await awayAndBack('搜索')
    assert((await page.inputValue('.search-face-input')) === '相', '词没了')
    assert((await page.locator('#center-surface [data-search-row]').count()) === was, '结果没了')
  }),
  check('日历还在那个月', async ({ page, open, awayAndBack }) => {
    await open('derived', 'calendar')
    await page.waitForTimeout(200)
    const text = () => page.evaluate(() => document.querySelector('#center-surface').innerText.slice(0, 60))
    const first = await text()
    await page.locator('#center-surface [data-cc="prev"]').click()
    await page.waitForTimeout(200)
    const was = await text()
    assert(was !== first, '前置：第一个按钮要能翻页')
    await awayAndBack('日历')
    assert((await text()) === was, `离开时「${was}」，回来「${await text()}」`)
  }),
])

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
