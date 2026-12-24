/**
 * 长文档滚动（真滚轮、构建产物 dist）：一格滑过去、起步快；窗里的行留用不重搭；视口里从不露空白；
 * 滚完的画面与从头重建一致；滑块滚动时出现、停下后消失、能拖。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-scroll.mjs（mac 不适用：滚轮与滚动条归系统）
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn, media = 'no-preference') => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(4000)
  try {
    await page.emulateMedia({ reducedMotion: media })
    await page.evaluate(() => {
      const ed = window.__qua.__editor
      let p = ed.doc.roots[0].id
      for (let i = 0; i < 260; i++) {
        p = ed.insert.insertBlockAfter(p, `第 ${i} 行 ${'文字 abc '.repeat(i % 14)}`)
        if (i % 5 === 1) ed.struct.indent(p)
        if (i % 5 === 4) ed.struct.outdent(p)
      }
      document.querySelector('#scroll').scrollTop = 0
    })
    await page.waitForTimeout(1500)
    const box = await page.locator('#scroll').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const note = await fn(page, box)
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}  ${note ?? ''}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
const record = (page) => page.evaluate(() => {
  const s = document.querySelector('#scroll')
  const rec = (window.__rec = [])
  window.__on = true
  const tick = (t) => {
    rec.push([t, s.scrollTop])
    if (window.__on) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})
const read = (page) => page.evaluate(() => { window.__on = false; return window.__rec })

await Promise.all([
  check('滚一格：一路向前，头 60ms 过半，停得准', async (page) => {
    await record(page)
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(500)
    const rec = await read(page)
    const i = rec.findIndex((r) => r[1] > 0)
    const t0 = rec[i - 1][0]
    const end = rec.at(-1)[1]
    assert(Math.abs(end - 120) <= 1, `该走 120px，走了 ${end}`)
    assert(rec.every((r, k) => k === 0 || r[1] >= rec[k - 1][1]), '中途往回走了')
    // 每帧开头读到的是上一帧画的位置：无头浏览器只有 30 帧，不把这一帧算进去就会差一截
    const beat = rec.slice(1).map((r, k) => r[0] - rec[k][0]).sort((a, b) => a - b)[rec.length >> 1]
    const at = rec.filter((r) => r[0] - t0 <= 60 + beat).at(-1)[1]
    assert(at > 60, `60ms 才走了 ${at}`)
    assert(rec.filter((r) => r[1] > 0 && r[1] < end - 1).length >= Math.floor(100 / beat), '没有中间帧，是跳过去的')
    return `60ms 走了 ${Math.round(at)}px`
  }),
  check('连着滚过大半篇：留用的行不重搭，视口里不露空白，画面与从头重建一致', async (page) => {
    await page.evaluate(() => {
      const w = (window.__w = { born: 0, blank: 0 })
      new MutationObserver((ms) => {
        for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) w.born += (n.matches('.blk') ? 1 : 0) + n.querySelectorAll('.blk[data-block-id]').length
      }).observe(document.querySelector('#editor'), { childList: true, subtree: true })
      const s = document.querySelector('#scroll')
      const tick = () => {
        const v = s.getBoundingClientRect()
        for (const ph of document.querySelectorAll('#editor > .ph')) {
          const r = ph.getBoundingClientRect()
          if (r.height > 0 && r.top < v.bottom - 1 && r.bottom > v.top + 1) w.blank++
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    for (let i = 0; i < 36; i++) {
      await page.mouse.wheel(0, i < 26 ? 120 : -120)
      await page.waitForTimeout(45)
    }
    await page.waitForTimeout(600)
    const r = await page.evaluate(async () => {
      const ed = window.__qua.__editor
      const { born, blank } = window.__w
      const s = document.querySelector('#scroll')
      const shape = () => new Map([...document.querySelectorAll('#editor > .sec > .blk')].map((e) => [e.dataset.blockId, [e.outerHTML.replace(/ (style|data-rev|data-caret|data-render-settling|data-tip)="[^"]*"/g, ''), Math.round(e.getBoundingClientRect().top)].join('@')]))
      const live = shape(), tall = s.scrollHeight
      ed.render.applyWindow()
      await new Promise((r) => setTimeout(r, 100))
      const full = shape()
      const diff = [...full].filter(([id, x]) => live.has(id) && live.get(id) !== x)
      return { born, blank, diff: diff.length, sample: diff[0] ? [live.get(diff[0][0]), diff[0][1]] : null, same: [...full].filter(([id]) => live.has(id)).length, tall: s.scrollHeight - tall }
    })
    assert(r.blank === 0, `有 ${r.blank} 帧露出了空白占位`)
    assert(r.same > 15 && r.diff === 0, `${r.diff}/${r.same} 行和从头重建的不一样：${JSON.stringify(r.sample)?.slice(0, 300)}`)
    assert(Math.abs(r.tall) <= 2, `总高差 ${r.tall}px`)
    assert(r.born < 260, `滚过约 100 行却搭了 ${r.born} 行`)
    return `新搭 ${r.born} 行`
  }),
  check('滑块：滚动时出现，停下后消失，拖到底就到底', async (page) => {
    const on = () => page.evaluate(() => Number(getComputedStyle(document.querySelector('.scroll-thumb')).opacity))
    assert((await on()) === 0, '没滚动时该藏着')
    await page.mouse.wheel(0, 240)
    await page.waitForTimeout(350)
    assert((await on()) > 0.9, `滚动时该看得见：${await on()}`)
    await page.waitForTimeout(1000)
    assert((await on()) < 0.05, `停下后该淡出：${await on()}`)
    const t = await page.locator('.scroll-thumb').boundingBox()
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2)
    await page.waitForTimeout(250)
    assert((await on()) > 0.9, '指上去该看得见')
    await page.mouse.down()
    await page.mouse.move(t.x + t.width / 2, t.y + 3000, { steps: 10 })
    await page.waitForTimeout(400)
    const left = await page.evaluate(() => { const s = document.querySelector('#scroll'); return s.scrollHeight - s.clientHeight - s.scrollTop })
    await page.mouse.up()
    assert(left <= 2, `拖到底还差 ${left}px`)
  }),
  check('系统减弱动态：不接管', async (page) => {
    await record(page)
    await page.mouse.wheel(0, 120)
    await page.waitForTimeout(300)
    const mid = (await read(page)).filter((r) => r[1] > 1 && r[1] < 119)
    assert(mid.length === 0, `减弱动态时还滑了 ${mid.length} 帧`)
  }, 'reduce'),
])

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
