/** QUA_NO_DEV=1 node checks/probe-journal-arrows.mjs after a test build. */
import assert from 'node:assert/strict'
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

if (process.env.QUA_NO_DEV !== '1') throw new Error('Set QUA_NO_DEV=1 to use the local test build')
const { base, server } = await resolveBase()
const browser = await launch({ headless: true, args: ['--disable-gpu'] })
try {
  const { page, errors } = await freshPage(browser, base)
  page.setDefaultTimeout(6000)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const headers = page.locator('#editor > .sec > .blk[data-role~="journal"]')
  const prev = headers.first().locator('button[name="journal-prev"]')
  const next = headers.first().locator('button[name="journal-next"]')
  const open = (date) => page.evaluate((date) => window.__qua.invoke('core.journal/today', { date }), date)
  const state = () => page.evaluate(() => {
    const q = window.__qua
    const s = q.snapshot()
    return { date: s.journalDate, roots: s.topBlocks, ops: q.lastOps().length }
  })
  const checkDay = async (date) => {
    await page.waitForFunction((d) => window.__qua.snapshot().journalDate === d, date)
    assert.equal(await headers.count(), 1)
    assert.equal(await headers.locator('.journal-step').count(), 2)
  }
  const checkFeed = async (reason) => {
    assert.ok(await headers.count(), reason)
    assert.equal(await page.locator('#editor > .sec > .journal-title').count(), 0, reason)
    assert.equal(await headers.locator('.journal-step, [data-journal-target]').count(), 0, reason)
  }
  const today = (await state()).date
  assert.equal(await headers.count(), 1)
  await checkFeed('只加载一天的首屏也是日记流')
  await open(today)
  await checkDay(today)
  await page.evaluate(() => window.__qua.invoke('core.journal/today'))
  await checkFeed('同一日期从单日回流，复用行也不保留翻日键')
  await page.evaluate(() => {
    const scroll = document.getElementById('scroll')
    scroll.scrollTop = scroll.scrollHeight
    scroll.dispatchEvent(new Event('scroll'))
  })
  const other = page.locator('#editor > .sec > .blk[data-role~="journal"][data-block-id]').nth(1)
  const { date, active } = await other.evaluate((row) => ({
    date: window.__qua.allBlocks().find((b) => b.id === row.dataset.blockId).props._date,
    active: window.__qua.snapshot().journalDate,
  }))
  assert.notEqual(date, active)
  await checkFeed('下滚追加的日期也不带翻日键')
  await other.locator(':scope > .blk-flow > .tx').click()
  await checkDay(date)
  await page.evaluate(() => window.__qua.invoke('core.history/back'))
  await page.waitForFunction(() => document.querySelectorAll('#editor > .sec > .blk[data-role~="journal"]').length > 1)
  await checkFeed('从单日后退到多日流')
  await page.evaluate(() => window.__qua.invoke('core.journal/review', { days: 7 }))
  assert.ok(await page.locator('#editor > .sec[data-shell-kind="review"]').count())
  await checkFeed('复盘流的真实日与空日都不渲染翻日键')
  console.log('feed', { active, date, reviewDays: await headers.count(), arrows: await headers.locator('.journal-step').count() })

  await open('2040-02-28')
  await checkDay('2040-02-28')
  assert.equal(await page.locator('#editor .journal-step').count(), 2, '普通块不显示翻日按钮')
  for (const button of [prev, next]) {
    const label = await button.getAttribute('aria-label')
    assert.ok(label?.includes(await button.getAttribute('data-journal-target')))
    assert.equal(await button.getAttribute('data-tip'), label)
  }
  const before = await state()
  const prevOffset = () => prev.evaluate((el) => Math.round(el.getBoundingClientRect().x - el.closest('.blk').getBoundingClientRect().x))
  const previousX = await prevOffset()
  for (const [button, day] of [[next, '2040-02-29'], [next, '2040-03-01'], [prev, '2040-02-29']]) {
    await button.click()
    await checkDay(day)
    assert.equal(await prevOffset(), previousX, '有内容的天和空日之间翻动时左键不漂移')
    assert.deepEqual(await state(), { ...before, date: day }, '鼠标连续翻空日不写库')
  }
  await next.press('Enter')
  await checkDay('2040-03-01')
  assert.equal(await next.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  await checkDay('2040-02-29')
  assert.deepEqual(await state(), { ...before, date: '2040-02-29' })
  await page.keyboard.press('Enter')
  await checkDay('2040-02-28')
  assert.ok(await page.evaluate(() => document.activeElement.id === 'editor' && window.__qua.snapshot().selection?.aBlock))
  await next.click()
  await page.locator('#editor .shell-row').click()
  await checkDay('2040-02-29')
  assert.equal((await state()).roots, before.roots + 1, '点落笔位才创建日记')
  console.log('leap day', { previewRoots: before.roots, writtenRoots: (await state()).roots })

  await open('2040-12-31')
  await page.evaluate(() => {
    const q = window.__qua
    for (const side of ['left', 'right']) if (q.snapshot().dock[side].open) q.invoke('core.dock/toggle-' + side)
  })
  await page.setViewportSize({ width: 285, height: 640 })
  await prev.click({ trial: true })
  const geometry = await headers.first().evaluate((row) => {
    const boxes = [...row.querySelectorAll('.journal-step,.fold,.marker,.tx')].map((e) => e.getBoundingClientRect())
    return boxes.every((b, i) => b.left >= 0 && b.right <= innerWidth && (i === 0 || boxes[i - 1].right <= b.left))
  })
  assert.ok(geometry, '窄屏箭头、折叠键、块标和日期不重叠')
  await next.click()
  await checkDay('2041-01-01')
  await prev.click()
  await checkDay('2040-12-31')
  for (const [day, edge] of [['0000-01-01', prev], ['9999-12-31', next]]) {
    await page.evaluate((date) => window.__qua.invoke('core.journal/open', { date }), day)
    await checkDay(day)
    assert.equal(await edge.isDisabled(), true)
  }
  assert.deepEqual(errors, [])
  console.log('narrow 285px, year boundary, mouse and keyboard OK')
} finally {
  await browser.close()
  server?.close()
}
