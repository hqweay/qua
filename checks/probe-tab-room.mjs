/**
 * 拖页签让位（真鼠标、构建产物 dist）：其余页签实时让开、停着不来回跳、松手滑入、Esc 与离开都收干净。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-tab-room.mjs
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn, media = 'no-preference') => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  try {
    await page.emulateMedia({ reducedMotion: media })
    // 三张名字长短不同的页签，加上日记流共四张
    await page.evaluate(() => window.__qua.pages().slice(0, 3).forEach((p) => window.__qua.invoke('core.block/focus-block', { blockId: p.id, newTab: true })))
    await page.waitForTimeout(500)
    assert((await tabs(page)).length === 4, `前置：要有四张页签，实际 ${(await tabs(page)).length}`)
    const note = await fn(page)
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}  ${note ?? ''}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
const tabs = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#center-tabs .center-tab')].map((el) => {
      const r = el.getBoundingClientRect()
      return { id: el.dataset.tabId, x: r.left, w: r.width, y: r.top + r.height / 2, shift: el.style.transform, drag: el.dataset.dragging ?? '' }
    }),
  )
const ids = async (page) => (await tabs(page)).map((x) => x.id).join()
const grab = async (page, t) => {
  await page.mouse.move(t.x + t.w * 0.6, t.y)
  await page.mouse.down()
  await page.mouse.move(t.x + t.w * 0.6 + 6, t.y, { steps: 3 })
}
const hoverTo = async (page, x, y) => {
  await page.mouse.move(x, y, { steps: 12 })
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(40)
    await page.mouse.move(x + (i % 2), y)
  }
}
const clean = async (page) => {
  const left = (await tabs(page)).filter((x) => x.shift !== '' || x.drag !== '')
  assert(left.length === 0, `收场后不许有残留：${JSON.stringify(left)}`)
}

await check('往右拖到最后：中间的左移让位，松手滑进空位，顺序对', async (page) => {
  const s = await tabs(page)
  await grab(page, s[1])
  await hoverTo(page, s[3].x + s[3].w - 4, s[3].y)
  await page.waitForTimeout(450)
  const mid = await tabs(page)
  const stride = s[2].x - s[1].x
  assert(mid[1].drag === 'lift' && Math.abs(mid[2].x - (s[2].x - stride)) < 1 && Math.abs(mid[3].x - (s[3].x - stride)) < 1 && mid[0].x === s[0].x, JSON.stringify(mid))
  await page.evaluate((id) => {
    const el = document.querySelector(`#center-tabs [data-tab-id="${id}"]`)
    window.__rec = []
    const t0 = performance.now()
    const step = () => {
      window.__rec.push(Math.round(new DOMMatrix(getComputedStyle(el).transform).m41))
      if (performance.now() - t0 < 900) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, s[1].id)
  await page.mouse.up()
  await page.waitForTimeout(1000)
  assert((await ids(page)) === [s[0], s[2], s[3], s[1]].map((x) => x.id).join(), '顺序不对')
  await clean(page)
  const seen = (await page.evaluate(() => window.__rec)).filter((x, i, a) => x !== a[i - 1])
  assert(seen.length > 4, `松手该滑入，实际直接跳到位：${seen}`)
})

await check('往左拖；停着不动时空位不来回跳', async (page) => {
  const s = await tabs(page)
  await grab(page, s[3])
  await hoverTo(page, s[1].x + 6, s[1].y)
  await page.waitForTimeout(450)
  const a = JSON.stringify(await tabs(page))
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(s[1].x + 6 + (i % 2), s[1].y)
    await page.waitForTimeout(60)
    assert(JSON.stringify(await tabs(page)) === a, '指针没动，页签却在动')
  }
  await page.mouse.up()
  await page.waitForTimeout(700)
  assert((await ids(page)) === [s[0], s[3], s[1], s[2]].map((x) => x.id).join(), '顺序不对')
  await clean(page)
})

await check('Esc 取消、拖出页签条再松手：顺序不变，不留残影', async (page) => {
  const s = await tabs(page)
  for (const end of ['esc', 'out']) {
    await grab(page, s[1])
    await hoverTo(page, s[3].x + s[3].w - 4, s[3].y)
    if (end === 'esc') await page.keyboard.press('Escape')
    // 标题栏右侧的空处：不是分屏落区
    else await hoverTo(page, 1300, 700)
    await page.mouse.up()
    await page.waitForTimeout(700)
    assert((await ids(page)) === s.map((x) => x.id).join(), `${end}：顺序变了`)
    await clean(page)
  }
})

await check('系统减弱动态：不让位，画插入线，照样能排', async (page) => {
  const s = await tabs(page)
  await grab(page, s[1])
  await hoverTo(page, s[3].x + s[3].w - 4, s[3].y)
  const line = await page.evaluate(() => document.querySelectorAll('#center-tabs [data-drop-after="1"]').length)
  assert(line === 1 && (await tabs(page)).every((x) => x.shift === ''), `插入线 ${line}`)
  await page.mouse.up()
  await page.waitForTimeout(200)
  assert((await ids(page)) === [s[0], s[2], s[3], s[1]].map((x) => x.id).join(), '顺序不对')
  await clean(page)
}, 'reduce')

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
