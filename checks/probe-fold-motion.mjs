/**
 * 折叠展开的动画，逐帧量（真鼠标、构建产物 dist）：
 * 下面的行连续滑到位、不跳；收起时子行当场消失不碰副本、展开时真实子行被揭开；层级线不断；连点从眼前位置接着走；演完不留痕迹。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-fold-motion.mjs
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
    const ids = await page.evaluate(() => {
      const ed = window.__qua.__editor
      const add = (a, s) => ed.insert.insertBlockAfter(a, s)
      const root = add(ed.doc.roots[0].id, '外层')
      const p = add(root, '父')
      ed.struct.indent(p)
      const kids = []
      let last = p
      for (let i = 0; i < 5; i++) {
        last = add(last, `子 ${i}`)
        if (i === 0) ed.struct.indent(last)
        kids.push(last)
      }
      const below = add(last, '下面一行')
      ed.struct.outdent(below)
      const tail = add(below, '再下面')
      return { root, p, kids, below, tail }
    })
    await page.waitForTimeout(500)
    /** 每一帧：下面那行画在哪、真实子行露出多少、当前还剩几行子行、有没有留下副本 */
    const record = () => page.evaluate((ids) => {
      const rec = (window.__rec = [])
      const row = (id) => document.querySelector(`#editor .blk[data-block-id="${id}"]`)
      const cutOf = (e) => Number.parseFloat(/inset\(\S+ \S+ (-?[\d.]+)px/.exec(getComputedStyle(e).clipPath)?.[1] ?? '0')
      const t0 = performance.now()
      const tick = () => {
        const b = row(ids.below).getBoundingClientRect()
        const p = row(ids.p).getBoundingClientRect()
        const live = ids.kids.map(row).filter(Boolean)
        const kids = live.map((e) => { const r = e.getBoundingClientRect(); return Math.min(r.bottom, r.bottom - cutOf(e)) }).filter((y) => y > 0)
        const ghosts = document.querySelectorAll('.fold-ghost').length
        rec.push({ t: performance.now() - t0, below: b.top, parent: p.top, edge: kids.length ? Math.max(...kids) : p.bottom, kids: live.length, ghosts })
        if (performance.now() - t0 < 700) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, ids)
    const read = () => page.evaluate(() => window.__rec)
    const fold = async () => {
      const row = page.locator(`#editor .blk[data-block-id="${ids.p}"]`).first()
      await row.hover()
      const f = await row.locator(':scope > .left > .fold').boundingBox()
      await page.mouse.click(f.x + f.width / 2, f.y + f.height / 2)
    }
    const note = await fn({ page, ids, record, read, fold })
    const left = await page.evaluate(() => ({ ghosts: document.querySelectorAll('.fold-ghost').length, anims: document.querySelector('#editor').getAnimations({ subtree: true }).filter((a) => a.id === 'qua-fold').length }))
    assert(left.ghosts === 0 && left.anims === 0, `演完留了东西：${JSON.stringify(left)}`)
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}  ${note ?? ''}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}

/** 一段滑动该有的样子：单向、有中间帧、边与下面那行贴着走 */
const smooth = (rec, dir, distance) => {
  const ys = rec.map((r) => r.below)
  const mid = ys.filter((y) => Math.abs(y - ys.at(-1)) > 1 && Math.abs(y - ys[0]) > 1)
  assert(mid.length >= 5, `中间只画了 ${mid.length} 帧`)
  for (let i = 1; i < ys.length; i++) assert((ys[i] - ys[i - 1]) * dir > -0.6, `第 ${i} 帧往回跳了 ${(ys[i] - ys[i - 1]).toFixed(1)}px`)
  assert(Math.abs(Math.abs(ys.at(-1) - ys[0]) - distance) < 1.5, `该滑 ${distance}px，实际 ${(ys.at(-1) - ys[0]).toFixed(1)}`)
  assert(rec.every((r) => r.ghosts === 0), '折叠动画里不该出现副本')
  if (dir > 0) {
    const gap = Math.max(...rec.map((r) => Math.abs(r.edge - r.below)))
    assert(gap < 1.6, `展开的边和下面那行差了 ${gap.toFixed(1)}px：${rec.slice(0, 40).map((r) => (r.edge - r.below).toFixed(1)).join(' ')}`)
  } else {
    const deadAt = rec.findIndex((r) => r.kids === 0)
    assert(deadAt >= 0 && rec.slice(deadAt).every((r) => r.kids === 0), '收起后子行没有当场消失')
    const settled = Math.abs(rec.at(-1).below - rec.at(-1).edge)
    assert(settled < 1.6, `收起后下面那行没贴到父行：差 ${settled.toFixed(1)}px`)
  }
  assert(rec.every((r) => Math.abs(r.parent - rec[0].parent) < 0.6), '父行自己动了')
  const moving = rec.filter((r) => Math.abs(r.below - ys.at(-1)) > 0.5)
  return `${mid.length} 帧，${Math.round(moving.at(-1).t - (moving.find((r) => Math.abs(r.below - ys[0]) > 0.5)?.t ?? 0))}ms`
}

await Promise.all([
  check('点三角收起，再点展开', async ({ page, record, read, fold }) => {
    await record()
    await fold()
    await page.waitForTimeout(800)
    const close = smooth(await read(), -1, 140)
    await record()
    await fold()
    await page.waitForTimeout(800)
    return `收起 ${close}；展开 ${smooth(await read(), 1, 140)}`
  }),
  check('连点两下：从眼前的位置接着走，不跳', async ({ page, record, read, fold }) => {
    await record()
    await fold()
    await page.waitForTimeout(60)
    await fold()
    await page.waitForTimeout(800)
    const ys = (await read()).map((r) => r.below)
    assert(Math.abs(ys.at(-1) - ys[0]) < 1, '该回到展开的样子')
    // 先往上、再往下，只掉一次头：先跳到终点再从头演，方向会多变一次
    const turns = ys.slice(1).map((y, i) => y - ys[i]).filter((d) => Math.abs(d) > 1).map(Math.sign).filter((d, i, a) => i > 0 && d !== a[i - 1]).length
    assert(turns === 1, `方向变了 ${turns} 次：${ys.map(Math.round).join(' ')}`)
    return `最高走到 ${Math.round(ys[0] - Math.min(...ys))}px 处掉头`
  }),
  check('系统减弱动态：一步到位', async ({ page, record, read, fold }) => {
    await record()
    await fold()
    await page.waitForTimeout(800)
    const ys = [...new Set((await read()).map((r) => Math.round(r.below)))]
    assert(ys.length === 2, `不该有中间帧：${ys}`)
  }, 'reduce'),
])

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
