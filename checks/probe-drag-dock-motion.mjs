/**
 * 动效逐帧实测（真鼠标、构建产物 dist）：拎起的块停手后轻轻过冲、侧槽开合不直切、半路折返不跳、角标不被裁。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-drag-dock-motion.mjs（SHOTS=<目录> 顺带截图）
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn, media = 'no-preference') => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  try {
    await page.emulateMedia({ reducedMotion: media })
    await page.waitForTimeout(600)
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
const shot = async (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })

/** 逐帧记下 `sel` 的位置；返回停录函数 */
const record = async (page, sels) => {
  await page.evaluate((list) => {
    const out = (window.__rec = [])
    const tick = () => {
      out.push(list.map((s) => {
        const r = document.querySelector(s)?.getBoundingClientRect()
        return r ? [r.left, r.top, r.width] : null
      }))
      window.__raf = requestAnimationFrame(tick)
    }
    tick()
  }, sels)
  return () => page.evaluate(() => (cancelAnimationFrame(window.__raf), window.__rec))
}
const changes = (xs) => xs.filter((x, i) => i > 0 && Math.abs(x - xs[i - 1]) > 0.05).length

await check('拎起的块：手停住后过冲一下再稳住', async (page) => {
  const id = await page.evaluate(() => [...document.querySelectorAll('#editor > .sec > .blk')].find((el, i, all) => all[i + 1]?.dataset.depth === el.dataset.depth && Number(el.dataset.depth) > 0).dataset.blockId)
  const sel = `#editor .blk[data-block-id="${id}"]`
  await page.locator(sel).first().hover()
  const b = await page.locator(`${sel} > .left .marker`).first().boundingBox()
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const top = (await page.locator(sel).first().boundingBox()).y
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 3, at.y + 6, { steps: 3 })
  await page.waitForTimeout(200)
  const stop = await record(page, [sel])
  await page.mouse.move(at.x + 3, at.y + 126)
  await page.waitForTimeout(700)
  const ys = (await stop()).map((f) => f[0][1] - top)
  await shot(page, 'drag')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  const peak = Math.max(...ys)
  assert(peak > 126.5 && peak < 140, `没有过冲：最远 ${peak}`)
  assert(Math.abs(ys.at(-1) - 126) < 0.5, `没停在指针上：${ys.at(-1)}`)
  return `目标 126px，最远 ${peak.toFixed(1)}px，停在 ${ys.at(-1).toFixed(1)}px，${changes(ys)} 帧`
})

for (const side of ['left', 'right']) {
  await check(`侧槽 ${side}：收起、展开都是滑过去`, async (page) => {
    const btn = page.locator(`#dock-${side}-collapse`)
    const opened = () => page.evaluate((s) => document.body.dataset[s === 'left' ? 'dockLeft' : 'dockRight'] === 'open', side)
    if (!(await opened())) { await btn.click(); await page.waitForTimeout(500) }
    const notes = []
    for (const what of ['收起', '展开']) {
      const was = await page.evaluate(() => document.querySelector('#doc').getBoundingClientRect().left)
      const stop = await record(page, [`#dock-${side}`, '#doc'])
      await btn.click()
      await page.waitForTimeout(90)
      await shot(page, `dock-${side}-${what === '收起' ? 'close' : 'open'}`)
      await page.waitForTimeout(500)
      const f = await stop()
      const dock = f.map((x) => x[0][0])
      const doc = f.map((x) => x[1][0])
      const first = doc.find((x) => Math.abs(x - was) > 0.05) ?? was
      const total = Math.abs(doc.at(-1) - was)
      assert(changes(dock) > 4, `槽${what}只动了 ${changes(dock)} 帧`)
      assert(total < 1 || Math.abs(first - was) < total * 0.6, `正文${what}第一帧就跳了 ${Math.abs(first - was)} / ${total}`)
      notes.push(`${what} ${changes(dock)} 帧`)
    }
    const left = await page.evaluate(() => ({ moving: document.querySelectorAll('[data-moving], .dock[inert]').length, anims: document.getAnimations().filter((a) => a.id === 'qua-dock').length }))
    assert(left.moving === 0 && left.anims === 0, `留下残余：${JSON.stringify(left)}`)
    return notes.join('，')
  })
}

await check('侧槽半路折返：从眼前的位置接着走', async (page) => {
  const stop = await record(page, ['#dock-left'])
  await page.locator('#dock-left-collapse').click()
  await page.waitForTimeout(60)
  await page.locator('#dock-left-collapse').click()
  await page.waitForTimeout(500)
  const xs = (await stop()).map((f) => f[0][0])
  const jump = Math.max(...xs.slice(1).map((x, i) => Math.abs(x - xs[i])))
  assert(Math.abs(xs.at(-1) - xs[0]) < 0.5, '没回到原位')
  assert(jump < 120, `单帧跳了 ${jump}px`)
  return `单帧最多 ${jump.toFixed(0)}px`
})

await check('减弱动态：侧槽直接到位', async (page) => {
  await page.locator('#dock-left-collapse').click()
  assert((await page.evaluate(() => document.getAnimations().filter((a) => a.id === 'qua-dock').length)) === 0, '不该有动画')
}, 'reduce')

await check('入口按钮的角标完整露出；空页没有快捷键提示', async (page) => {
  const cut = await page.evaluate(() => {
    const el = document.querySelector('#topbar-pins .pin-btn, #topbar-right-pins .pin-btn')
    el.dataset.count = '2'
    const s = getComputedStyle(el, '::after')
    return { content: s.content, sides: [s.top, s.right].map(Number.parseFloat) }
  })
  await shot(page, 'badge')
  assert(cut.content === '"2"' && cut.sides.every((n) => n >= 0), JSON.stringify(cut))
  await page.evaluate(() => window.__qua.loadState('empty'))
  assert(!(await page.locator('#doc').innerText()).includes('斜杠命令'), '提示还在')
})

await browser.close()
server?.close()
process.exit(failed ? 1 : 0)
