/**
 * 镜像、侧栏窗口与正文之间拖行（真鼠标、构建产物 dist）：一律开空位，不出旧的蓝色指示线；空位开在哪就落在哪。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-mirror-drag-room.mjs（ONLY=窗口 只跑名字里带「窗口」的）
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0

/** 外一 外二 [镜像→源块] 外三 外四 源块(里一 里二 里三 里四)；窗口里开着「另一块(窗一 窗二)」 */
const setup = async (page) => {
  await page.evaluate(() => window.__qua.quiet(true))
  const ids = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    const sel = () => q.__editor.sel?.aBlock ?? ''
    inv('core.page/create')
    const o1 = q.__editor.doc.roots[0].children[0].id
    q.focusBlock(o1, 0)
    inv('core.editor/insert-text', { text: '外一' })
    const after = (p, text) => (inv('core.editor/insert-block', { blockId: p, text }), sel())
    const child = (p, text) => (q.focusBlock(p, 0), inv('core.editor/insert-child'), inv('core.editor/insert-text', { text }), sel())
    const o2 = after(o1, '外二')
    const host = after(o2, '')
    const o3 = after(host, '外三')
    const o4 = after(o3, '外四')
    const src = after(o4, '源块')
    const win = after(src, '另一块')
    const c1 = child(src, '里一')
    const c2 = after(c1, '里二')
    const c3 = after(c2, '里三')
    const c4 = after(c3, '里四')
    const w1 = child(win, '窗一')
    const w2 = after(w1, '窗二')
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: src, label: '源块' })
    return { o1, o2, host, o3, o4, src, c1, c2, c3, c4, win, w1, w2 }
  })
  await page.waitForSelector('#editor .blk[data-mirror="auto"][data-embed="1"] .embed-mirror .blk')
  await page.waitForTimeout(400)
  await page.locator('#editor .blk-embed-body .fold').first().click()
  await page.waitForSelector(at(IN, ids.c4))
  await page.waitForTimeout(350)
  return ids
}
const IN = '#editor .embed-mirror .blk[data-block-id="ID"]'
const OUT = '#editor > .sec > .blk[data-block-id="ID"]'
const WIN = '#dock-right .dock-window-editor .blk[data-block-id="ID"]'
const at = (s, id) => s.replace('ID', id)

const openWindow = async (page, id) => {
  await page.evaluate((id) => {
    const src = document.querySelector(`#editor > .sec > .blk[data-block-id="${id}"] > .left [data-drag-for]`)
    const dst = document.querySelector('#dock-right')
    const r = dst.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    const ev = (type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
    src.dispatchEvent(ev('dragstart'))
    for (const type of ['dragover', 'drop']) dst.dispatchEvent(ev(type))
    src.dispatchEvent(ev('dragend'))
  }, id)
  await page.waitForSelector(at(WIN, id))
  await page.waitForTimeout(400)
}

const look = (page) => page.evaluate(() => {
  const line = [...document.querySelectorAll('.blk[data-drop], .drop-end')].filter((e) => {
    const c = getComputedStyle(e)
    return c.boxShadow !== 'none' || (c.outlineStyle !== 'none' && c.outlineWidth !== '0px')
  }).length
  const on = [...document.querySelectorAll('.drag-slot[data-on]')].map((e) => e.getBoundingClientRect())
  return { line, slots: on.length, top: on[0]?.top ?? null, left: on[0]?.left ?? null }
})
const tree = (page, ids) => page.evaluate((ids) => {
  const name = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]))
  const of = (b) => (name[b.id] ?? '?') + (b.children.length ? `(${b.children.map(of).join(' ')})` : '')
  return window.__qua.__editor.doc.roots[0].children.map(of).join(' ')
}, ids)

/** 按住 `from` 的块标，拖到让 `to` 那一行的下半截在指针底下（`dx`、`dy` 再挪几像素），返回停住时画面的样子 */
const hold = async (page, from, to, { dx = 0, dy = 0 } = {}) => {
  const row = page.locator(from).first()
  await row.hover({ position: { x: 60, y: 8 } })
  const m = await row.locator(':scope > .left .marker').first().boundingBox()
  const p = { x: m.x + m.width / 2, y: m.y + m.height / 2 }
  const t = await page.locator(to).first().boundingBox()
  // 跨到另一块滚动区：指着文字，落在同层
  const far = to.startsWith('#dock') !== from.startsWith('#dock') ? await page.locator(to).first().locator(':scope > .left .marker').first().boundingBox() : null
  const goal = { x: far ? far.x + 80 : p.x + dx, y: t.y + Math.min(t.height, 28) - 4 + dy }
  await page.mouse.move(p.x, p.y)
  await page.mouse.down()
  await page.mouse.move(p.x + 3, p.y + 6, { steps: 3 })
  await page.waitForTimeout(80)
  await page.mouse.move(goal.x, goal.y, { steps: 12 })
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(40)
    await page.mouse.move(goal.x + (i % 2), goal.y)
  }
  await page.waitForTimeout(350)
}

const cases = [
  ['镜像里面拖', IN, 'c1', IN, 'c3', {}, 'o1 o2 host o3 o4 src(c2 c3 c1 c4) win(w1 w2)'],
  ['正文 → 镜像里', OUT, 'o1', IN, 'c2', {}, 'o2 host o3 o4 src(c1 c2 o1 c3 c4) win(w1 w2)'],
  ['镜像里 → 正文', IN, 'c2', OUT, 'o3', { dx: -28 }, 'o1 o2 host o3 c2 o4 src(c1 c3 c4) win(w1 w2)'],
  ['正文的行越过镜像', OUT, 'o1', OUT, 'o3', {}, 'o2 host o3 o1 o4 src(c1 c2 c3 c4) win(w1 w2)'],
  ['拖镜像自己：搬走的是镜像，源块不动', IN, 'src', OUT, 'o4', { dy: -56 }, 'o1 o2 o3 o4 host src(c1 c2 c3 c4) win(w1 w2)'],
  ['正文 → 侧栏窗口', OUT, 'o1', WIN, 'w1', {}, 'o2 host o3 o4 src(c1 c2 c3 c4) win(w1 o1 w2)'],
  ['镜像里 → 侧栏窗口', IN, 'c2', WIN, 'w1', {}, 'o1 o2 host o3 o4 src(c1 c3 c4) win(w1 c2 w2)'],
  ['窗口里本来就画着它：挨着自己放也有空位', OUT, 'w1', WIN, 'win', {}, 'o1 o2 host o3 o4 src(c1 c2 c3 c4) win(w1 w2)'],
  // 它的另一份画在空位上方，搬走后下面整体上移一行
  ['在窗口里给正文的行换次序', OUT, 'w1', WIN, 'w2', { up: 28 }, 'o1 o2 host o3 o4 src(c1 c2 c3 c4) win(w2 w1)'],
  ['镜像里本来就画着它：在镜像里换次序', OUT, 'c1', IN, 'c2', { up: 28 }, 'o1 o2 host o3 o4 src(c2 c1 c3 c4) win(w1 w2)'],
  ['侧栏窗口 → 镜像里', WIN, 'w1', IN, 'c2', {}, 'o1 o2 host o3 o4 src(c1 c2 w1 c3 c4) win(w2)'],
]
const run = async ([name, from, a, to, b, o, want]) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(6000)
  try {
    const ids = await setup(page)
    if (from === WIN || to === WIN) await openWindow(page, ids.win)
    await hold(page, at(from, ids[a]), at(to, ids[b]), o)
    const seen = await look(page)
    await page.screenshot({ path: `.cache/base/m-${name.replace(/[^\p{L}]/gu, '')}.png` })
    assert(seen.line === 0, `还画着旧的指示线：${JSON.stringify(seen)}`)
    assert(seen.slots >= 1, `没有空位：${JSON.stringify(seen)}`)
    // 松手后逐帧看：搬走的行不许在原处闪回来
    await page.evaluate(([from, id]) => {
      window.__back = 0
      const old = document.querySelector(from)?.closest('.embed-mirror, .dock-window-editor, #editor')
      const t0 = performance.now()
      const step = () => {
        if (performance.now() - t0 > 20 && old && [...old.querySelectorAll(`.blk[data-block-id="${id}"]`)].some((e) => e.closest('.embed-mirror, .dock-window-editor, #editor') === old)) window.__back++
        if (performance.now() - t0 < 500) requestAnimationFrame(step)
      }
      addEventListener('pointerup', () => setTimeout(() => requestAnimationFrame(step), 0), { once: true })
    }, [at(from, ids[a]), ids[a]])
    await page.mouse.up()
    await page.waitForTimeout(800)
    const got = await tree(page, ids)
    assert(got === want, `该是 ${want}\n      实际 ${got}`)
    const land = await page.evaluate((sel) => document.querySelector(sel)?.getBoundingClientRect().top ?? null, at(a === 'src' ? IN : to, ids[a]))
    assert(land !== null && Math.abs(land + (o.up ?? 0) - seen.top) < 2, `空位开在 ${seen.top}，落在 ${land}`)
    if (from === IN && to !== IN && a !== 'src') assert((await page.evaluate(() => window.__back)) === 0, '搬走的行在原处又闪了出来')
    const left = await page.evaluate(() => [...document.querySelectorAll('.drag-slot, [data-drag-room], [data-drag-lift], [data-drag-carrier], .drag-src, .blk[data-drop]')].map((e) => e.className) + [...document.querySelectorAll('.blk')].filter((e) => e.style.transform !== '').length)
    assert(left === '0', `没收拾干净：${left}`)
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await page.waitForTimeout(300)
    assert((await tree(page, ids)) === 'o1 o2 host o3 o4 src(c1 c2 c3 c4) win(w1 w2)', `撤销一次没有回来：${await tree(page, ids)}`)
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 5).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(run))
await browser.close()
await server?.close?.()
console.log(failed ? `${failed} 项失败` : '全部通过')
process.exit(failed ? 1 : 0)
