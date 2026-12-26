/**
 * 大纲拖块让位（真鼠标、构建产物 dist）：其余行实时让开、落点稳定不来回跳、松手滑入、Esc 滑回。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-drag-room.mjs（ONLY=侧栏 只跑名字里带「侧栏」的）
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn, media = 'no-preference') => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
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

/** 叶子行（没有子块、同一层相邻）的画面位置 */
const rows = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#editor > .sec > .blk')].map((el) => {
      const r = el.getBoundingClientRect()
      return { id: el.dataset.blockId, depth: Number(el.dataset.depth), top: r.top, bottom: r.bottom, h: r.height, shift: el.style.transform }
    }),
  )
const order = async (page) => (await rows(page)).map((r) => r.id)
const grab = async (page, id, yOffset = 0) => {
  const row = page.locator(`#editor .blk[data-block-id="${id}"]`).first()
  await row.hover()
  const b = await row.locator(':scope > .left .marker').boundingBox()
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 + yOffset }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 3, at.y + 6, { steps: 3 })
  await page.waitForTimeout(60)
  return at
}
/**
 * 拖到某处停住。Playwright 进入新元素时只派 dragenter；真浏览器停着也会一直派 dragover，
 * 这里原地微动几下补上，等同「手停在那儿」。
 */
const hoverTo = async (page, x, y, steps = 12) => {
  await page.mouse.move(x, y, { steps })
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(40)
    await page.mouse.move(x + (i % 2), y)
  }
}
/** 连续的同层叶子行 */
const run = async (page, n = 4) => {
  const all = await rows(page)
  for (let i = 1; i + n < all.length; i++) {
    const s = all.slice(i, i + n + 1)
    if (s.every((r) => r.depth === s[0].depth && r.h < 60)) return s.slice(0, n)
  }
  throw new Error('前置：找不到连续的同层行')
}

await check('往下拖：中间的行上移让位，松手落到空位里，其余行画面上不跳', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 4, s[2].bottom - 3, 12)
  await page.waitForTimeout(500)
  const mid = await rows(page)
  const top = (list, id) => list.find((r) => r.id === id).top
  assert(Math.abs(top(mid, s[1].id) - (s[1].top - s[0].h)) < 1, `第 2 行该上移 ${s[0].h}px，实际 ${top(mid, s[1].id) - s[1].top}`)
  assert(Math.abs(top(mid, s[3].id) - s[3].top) < 1, '落点以下的行不动')
  const slot = await page.evaluate(() => {
    const e = document.querySelector('.drag-slot')
    const r = e?.getBoundingClientRect()
    return r ? { top: r.top, h: r.height, on: e.dataset.on } : null
  })
  assert(slot?.on === '1' && Math.abs(slot.h - s[0].h) < 1 && Math.abs(slot.top - (s[3].top - s[0].h)) < 1.5, `空位：${JSON.stringify(slot)}`)
  await page.screenshot({ path: '.cache/base/drag-mid.png' })
  // 松手前就开始逐帧记：被拖行的偏移，以及旁边一行画面位置的最大跳变
  await page.evaluate(([id, near]) => {
    const pick = (x) => document.querySelector(`#editor .blk[data-block-id="${x}"]`)
    const t0 = performance.now()
    window.__rec = []
    const step = () => {
      const m = new DOMMatrix(getComputedStyle(pick(id)).transform)
      window.__rec.push({ y: Math.round(m.m42), near: pick(near).getBoundingClientRect().top })
      if (performance.now() - t0 < 1200) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, [s[0].id, s[1].id])
  await page.mouse.up()
  await page.waitForTimeout(1300)
  const rec = await page.evaluate(() => window.__rec)
  const seen = rec.map((r) => r.y).filter((y, i, a) => y !== a[i - 1])
  const jump = Math.max(...rec.slice(1).map((r, i) => Math.abs(r.near - rec[i].near)))
  assert(jump < 2, `旁边的行松手时跳了 ${jump}px`)
  const after = await rows(page)
  const want = [s[1].id, s[2].id, s[0].id, s[3].id]
  assert(JSON.stringify(after.map((r) => r.id).filter((id) => want.includes(id))) === JSON.stringify(want), '顺序不对')
  assert(after.every((r) => r.shift === ''), '停稳后不许留下内联位移')
  assert(seen.length > 4, `松手该滑入，实际直接跳到位：${seen.slice(0, 8)}`)
  return `滑入位移 ${seen.filter((_, i) => i % 4 === 0).join(' → ')} px`
})

await check('指针停着不动，落点不来回跳', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[3].id)
  await hoverTo(page, at.x + 4, s[1].top + 4, 10)
  const flips = await page.evaluate(async () => {
    let n = 0
    let last = null
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame)
      const el = document.querySelector('.blk[data-drop]')
      const now = el ? `${el.dataset.blockId}/${el.dataset.drop}` : 'none'
      if (last !== null && now !== last) n++
      last = now
    }
    return { n, last }
  })
  await page.mouse.up()
  assert(flips.n === 0 && flips.last !== 'none', JSON.stringify(flips))
  await page.waitForTimeout(400)
  const got = (await order(page)).filter((id) => s.some((r) => r.id === id))
  assert(JSON.stringify(got) === JSON.stringify([s[0].id, s[3].id, s[1].id, s[2].id]), '往上拖的顺序不对')
})

await check('相同指针落点不受抓手上/下位置影响', async (page) => {
  const s = await run(page)
  const target = s[2]
  const pointerY = (target.top + target.bottom) / 2
  const hover = async (offset) => {
    const at = await grab(page, s[0].id, offset)
    await hoverTo(page, at.x + 4, pointerY, 12)
    await page.waitForTimeout(250)
    const marker = await page.evaluate(() => {
      const e = document.querySelector('#editor .blk[data-drop]')
      return e ? { id: e.dataset.blockId, zone: e.dataset.drop } : null
    })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.waitForTimeout(350)
    return marker
  }
  const upper = await hover(-8)
  const lower = await hover(8)
  assert(upper && lower, `缺少落点标记：${JSON.stringify({ upper, lower })}`)
  assert(JSON.stringify(upper) === JSON.stringify(lower), `同一指针坐标 ${pointerY} 的落点因抓手位置改变：${JSON.stringify({ upper, lower })}`)

  const at = await grab(page, s[0].id, -8)
  await hoverTo(page, at.x + 4, pointerY, 12)
  const before = await page.evaluate(() => {
    const e = document.querySelector('#editor .blk[data-drop]')
    return e ? { id: e.dataset.blockId, zone: e.dataset.drop } : null
  })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const after = await order(page)
  const sourceIndex = after.indexOf(s[0].id)
  const targetIndex = after.indexOf(before?.id)
  assert(before && (before.zone === 'before' ? sourceIndex + 1 === targetIndex : before.zone === 'after' ? sourceIndex === targetIndex + 1 : false),
    `落手顺序未按同一指针提示执行：${JSON.stringify({ before, sourceIndex, targetIndex })}`)
  return `抓取 y=${(s[0].top + 6).toFixed(1)}/${(s[0].bottom - 6).toFixed(1)}；落点指针 y=${pointerY.toFixed(1)}；命中 ${before.id}/${before.zone}`
})

await check('慢慢扫过每一行，松手的位置就是空位的位置', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  for (let y = s[0].top + 8; y < s[3].bottom - 2; y += 4) {
    await page.mouse.move(at.x + 4, y)
    await page.waitForTimeout(16)
  }
  await hoverTo(page, at.x + 4, s[3].bottom - 3, 1)
  await page.waitForTimeout(400)
  const slotTop = await page.evaluate(() => document.querySelector('.drag-slot')?.getBoundingClientRect().top)
  await page.mouse.up()
  await page.waitForTimeout(700)
  const now = (await rows(page)).find((r) => r.id === s[0].id)
  assert(Math.abs(now.top - slotTop) < 2, `空位在 ${slotTop}，落定在 ${now.top}`)
})

await check('往右拖出一格＝成为上一行的下级：空位缩进，上一行变色', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 34, s[2].bottom - 6, 12)
  await page.waitForTimeout(350)
  const t = await page.evaluate(() => {
    const e = document.querySelector('.blk[data-drop="inside"]')
    return e ? { id: e.dataset.blockId, y: e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2 } : null
  })
  assert(t, '没有「放进去」的目标')
  await page.mouse.up()
  await page.waitForTimeout(600)
  const parent = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.parentId ?? null, s[0].id).catch(() => null)
  const now = await rows(page)
  const me = now.find((r) => r.id === s[0].id)
  assert(me && me.depth === s[0].depth + 1, `该缩进一层：${JSON.stringify({ me, parent })}`)
})

await check('按住 ⌥ 拖：原块留在原处，落点里多一条指向它的引用', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[3].id)
  await page.keyboard.down('Alt')
  await hoverTo(page, at.x + 4, (s[1].top + s[1].bottom) / 2, 12)
  await page.waitForTimeout(350)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await page.waitForTimeout(600)
  const now = await rows(page)
  const old = new Set(s.map((r) => r.id))
  const i = now.findIndex((r) => r.id === s[1].id)
  const made = now[i + 1]
  assert(made && !old.has(made.id) && made.depth === s[1].depth + 1, `没插出引用子块：${JSON.stringify(now.slice(i, i + 3))}`)
  const ref = await page.evaluate((id) => window.__qua.atoms().find((a) => a.blockId === id)?.target?.id, made.id)
  assert(ref === s[3].id, `引用该指向被拖的那一行：${ref}`)
  assert(now.some((r) => r.id === s[3].id && r.depth === s[3].depth), '原块不该搬走')
})

await check('Esc 取消：回到原位，不留位移与空位', async (page) => {
  const before = await order(page)
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 4, s[2].bottom - 3, 8)
  await page.waitForTimeout(200)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForTimeout(700)
  const left = await page.evaluate(() => ({ slot: document.querySelectorAll('.drag-slot').length, room: document.querySelectorAll('[data-drag-room]').length, src: document.querySelectorAll('.drag-src').length }))
  assert(JSON.stringify(left) === '{"slot":0,"room":0,"src":0}', JSON.stringify(left))
  const now = await rows(page)
  assert(now.every((r) => r.shift === ''), '留下了位移')
  assert(JSON.stringify(before) === JSON.stringify(now.map((r) => r.id)), `Esc 之后顺序变了：${before.length} 行 → ${now.length} 行，头一处不同在第 ${before.findIndex((id, i) => id !== now[i]?.id)} 行`)
})

await check('往右拖成下级，再拖回左边松手：落回同一层的空位', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 34, s[2].bottom - 6)
  await page.waitForTimeout(350)
  const slot = () => page.evaluate(() => document.querySelector('.drag-slot').getBoundingClientRect().toJSON())
  const inner = await slot()
  assert(await page.locator('#editor .blk[data-drop="inside"]').count(), '前置：没有缩进成下级')
  await hoverTo(page, at.x + 2, s[2].bottom - 6)
  await page.waitForTimeout(200)
  const outer = await slot()
  assert(inner.left - outer.left > 20, `空位该退回一格：${inner.left} → ${outer.left}`)
  await page.mouse.up()
  await page.waitForTimeout(700)
  const me = (await rows(page)).find((r) => r.id === s[0].id)
  assert(me?.depth === s[0].depth && Math.abs(me.top - outer.top) < 2, `该落在空位 ${outer.top}：${JSON.stringify(me)}`)
})

await check('整行原样跟着指针走，不贴提示文字；松手后不留点击', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 20, s[2].top + 5)
  const seen = await page.evaluate((id) => {
    const e = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
    const r = e.getBoundingClientRect()
    return { left: r.left, top: r.top, opacity: getComputedStyle(e).opacity, cursor: getComputedStyle(document.elementFromPoint(r.left + 40, r.top + 10)).cursor, hint: document.querySelectorAll('.dnd-hint, .dnd-ghost').length }
  }, s[0].id)
  assert(seen.opacity === '1' && seen.cursor === 'grabbing' && seen.hint === 0 && Math.abs(seen.top - (s[0].top + s[2].top + 5 - at.y)) < 2, JSON.stringify(seen))
  await page.mouse.up()
  await page.waitForTimeout(400)
  assert(await page.locator('.layer-item').count() === 0, '松手被当成点击，弹了菜单')
})

await check('拖到全文最后一行下面：落到末尾', async (page) => {
  await page.setViewportSize({ width: 1440, height: 1600 })
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages().find((x) => x.title === '每周复盘').id }))
  await page.waitForTimeout(500)
  const all = await rows(page)
  const src = all.find((r, i) => i > 0 && all[i + 1] && all[i + 1].depth <= r.depth)
  const at = await grab(page, src.id)
  await hoverTo(page, at.x + 4, all.at(-1).bottom + 30)
  await page.mouse.up()
  await page.waitForTimeout(600)
  assert((await order(page)).at(-1) === src.id, '没有落到末尾')
})

await check('折叠的行带着里面的内容一起走，落到别的折叠行后面不拆散它', async (page) => {
  const all = await rows(page)
  const parents = all.filter((r, i) => i > 0 && r.depth === 1 && all[i + 1]?.depth === 2).slice(0, 2)
  assert(parents.length === 2, '前置：要两个有子块的行')
  for (const p of parents) {
    const row = page.locator(`#editor .blk[data-block-id="${p.id}"]`).first()
    await row.hover()
    await row.locator(':scope > .left > .fold').click()
  }
  await page.waitForTimeout(400)
  const kids = () => page.evaluate((ids) => ids.map((id) => window.__qua.__editor.store.find(id).children.length), parents.map((r) => r.id))
  // 测试工具在折叠动画没播完时点击会自己滚页面：先回到顶上再量
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(200)
  const before = await kids()
  const now = await rows(page)
  const [a, b] = parents.map((p) => now.find((r) => r.id === p.id))
  assert(now[now.indexOf(a) + 1].depth === 1, '前置：没有折起来')
  const at = await grab(page, a.id)
  await hoverTo(page, at.x + 4, b.bottom - 3)
  await page.mouse.up()
  await page.waitForTimeout(600)
  const ids = await order(page)
  assert(ids.indexOf(a.id) === ids.indexOf(b.id) + 1, '该紧跟在后面')
  assert(JSON.stringify(await kids()) === JSON.stringify(before), `子块数变了：${before} → ${await kids()}`)
})

await check('隔着选的几行一起拖：按原序落在一起', async (page) => {
  const s = await run(page)
  const picked = await page.evaluate((ids) => {
    const b = window.__qua.__editor.bsel
    b.selectIds(ids)
    return b.selectedRootIds()
  }, [s[0].id, s[2].id])
  assert(picked.length === 2, `前置：没有选上两行（${picked.length}）`)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 4, s[3].bottom - 3)
  await page.waitForTimeout(300)
  const slot = await page.evaluate(() => { const r = document.querySelector('.drag-slot')?.getBoundingClientRect(); return r && { top: r.top, h: r.height } })
  await page.mouse.up()
  await page.waitForTimeout(700)
  const now = await rows(page)
  const got = now.filter((r) => s.some((x) => x.id === r.id))
  assert(JSON.stringify(got.map((r) => r.id)) === JSON.stringify([s[1].id, s[3].id, s[0].id, s[2].id]), '顺序不对')
  assert(slot && Math.abs(slot.h - s[0].h - s[2].h) < 1 && Math.abs(slot.top - got[2].top) < 2, `空位 ${JSON.stringify(slot)}，落定 ${got[2].top}`)
})

await check('拖着滚远再在外面松手：不留空位与标记', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 4, s[2].top + 3)
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 6000 })
  await page.waitForTimeout(300)
  await page.mouse.move(60, 20, { steps: 4 })
  await page.mouse.up()
  await page.mouse.move(80, 30, { steps: 3 })
  await page.waitForTimeout(300)
  const left = await page.evaluate(() => document.querySelectorAll('.drag-slot, [data-drag-room], .drag-src, .dnd-ghost').length)
  assert(left === 0, `留下 ${left} 处`)
})

await check('几天并排：在第 2 列里拖，仍落在第 2 列', async (page) => {
  await page.setViewportSize({ width: 2400, height: 900 })
  await page.evaluate(() => window.__qua.invoke('core.journal/review', { days: 3 }))
  await page.waitForTimeout(700)
  const cols = await page.evaluate(() =>
    [...document.querySelectorAll('#editor > .sec')].map((sec) =>
      [...sec.querySelectorAll(':scope > .blk')].map((el) => {
        const r = el.getBoundingClientRect()
        return { id: el.dataset.blockId, depth: Number(el.dataset.depth), left: r.left, top: r.top, bottom: r.bottom }
      }),
    ),
  )
  const c = cols.findIndex((x, i) => i > 0 && x.length >= 3 && x[0].left > cols[0][0].left + 100)
  assert(c > 0, `前置：没有并排的第二列（${cols.map((x) => x.length)}）`)
  const src = cols[c].at(-1)
  const to = cols[c][1]
  await grab(page, src.id)
  await hoverTo(page, to.left + 90, to.top + 3)
  await page.mouse.up()
  await page.waitForTimeout(500)
  const now = await page.evaluate((id) => [...document.querySelectorAll('#editor > .sec')].findIndex((sec) => sec.querySelector(`:scope > .blk[data-block-id="${id}"]`)), src.id)
  assert(now === c, `从第 ${c + 1} 列落到了第 ${now + 1} 列`)
  return `第 ${c + 1} 列`
})

await check('系统减弱动态：不让位，仍是指示线，照样能落', async (page) => {
  const s = await run(page)
  const at = await grab(page, s[0].id)
  await hoverTo(page, at.x + 4, s[2].bottom - 3, 8)
  await page.waitForTimeout(150)
  assert((await rows(page)).every((r) => r.shift === ''), '减弱动态下行不该动')
  assert(await page.locator('#editor .blk[data-drop]').count(), '该有指示线')
  await page.mouse.up()
  await page.waitForTimeout(300)
  const got = (await order(page)).filter((id) => s.some((r) => r.id === id))
  assert(got[2] === s[0].id, '顺序不对')
}, 'reduce')

/**
 * 逐帧查层级线：每一列（同一个父块的那条线）从头到尾不许有缝。
 * 浮在指针上、正滑回去的行不算；横向滑动的行，外层的线必须停在原来那一列。
 */
const watchRails = (page, ids) => page.evaluate((ids) => {
  const want = new Set(ids)
  window.__rail = { frames: 0, bad: [], max: 0 }
  let last = performance.now()
  const tick = (t) => {
    if (!window.__rail) return
    const rec = window.__rail
    if (rec.frames > 1) rec.max = Math.max(rec.max, t - last)
    last = t
    rec.frames++
    const cols = new Map()
    const add = (x, top, bottom, name) => {
      const k = [...cols.keys()].find((c) => Math.abs(c - x) < 1.2) ?? x
      cols.set(k, [...(cols.get(k) ?? []), { top, bottom, name }])
    }
    for (const el of document.querySelectorAll('#editor .blk')) {
      if (!want.has(el.dataset.blockId)) continue
      for (const r of el.querySelectorAll(':scope > .rails > .rail')) {
        if (r.style.opacity === '0') continue
        const b = r.getBoundingClientRect()
        add(b.left + b.width / 2, b.top, b.bottom, el.dataset.blockId)
      }
    }
    for (const r of document.querySelectorAll('.drag-rails[data-on] .drag-rail')) {
      const b = r.getBoundingClientRect()
      add(b.left + b.width / 2, b.top, b.bottom, 'slot')
    }
    const base = Math.min(...cols.keys())
    for (const [x, list] of cols) {
      // 每一列都该落在缩进格上；歪了就是跟着行一起滑了
      const off = Math.abs((x - base) / 28 - Math.round((x - base) / 28)) * 28
      if (off > 1.2) rec.bad.push(`第 ${rec.frames} 帧：线偏了 ${off.toFixed(1)}px`)
      // 只查一直连着的那两列（外层与父块自己的）
      if ((x - base) / 28 > 1.5) continue
      list.sort((a, b) => a.top - b.top)
      let end = list[0].bottom
      for (const s of list.slice(1)) {
        if (s.top - end > 1.5) rec.bad.push(`第 ${rec.frames} 帧：缝 ${(s.top - end).toFixed(1)}px`)
        end = Math.max(end, s.bottom)
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}, ids)
const railsDone = async (page, what) => {
  const r = await page.evaluate(() => { const r = window.__rail; window.__rail = null; return r })
  assert(r.frames > 8, `${what}：只录到 ${r.frames} 帧`)
  assert(r.bad.length === 0, `${what}：${r.frames} 帧里有 ${r.bad.length} 处断线，如 ${r.bad.slice(0, 3).join('；')}`)
  return `${what} ${r.frames} 帧`
}
/** 一个父块带五个子块 */
const family = async (page) => {
  const ids = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const parent = ed.insert.insertBlockAfter(ed.doc.roots[0].id, '父')
    const out = [parent]
    for (const s of ['一', '二，这一行写长一点让它折行，'.repeat(6), '三', '四', '五']) {
      const id = ed.insert.insertBlockAfter(out.at(-1), s)
      if (out.length === 1) ed.struct.indent(id)
      out.push(id)
    }
    return out
  })
  await page.waitForTimeout(400)
  return ids
}

await check('拖动与松手：层级线每一帧都连着', async (page) => {
  const ids = await family(page)
  const box = (i) => page.locator(`#editor .blk[data-block-id="${ids[i]}"]`).first().boundingBox()
  const said = []
  for (const [from, to, dx, name] of [[4, 1, 0, '往上拖'], [1, 5, 0, '往下拖'], [3, 3, 34, '往右成下级']]) {
    const at = await grab(page, ids[from])
    const t = await box(to)
    await watchRails(page, ids.slice(1))
    await hoverTo(page, at.x + dx, t.y + t.height / 2 + (to > from ? 6 : -6), 16)
    await page.waitForTimeout(250)
    await page.mouse.up()
    await page.waitForTimeout(500)
    said.push(await railsDone(page, name))
  }
  return said.join('，')
})

await check('Tab 缩进与 Shift+Tab 反缩进：层级线每一帧都停在原列、不断开', async (page) => {
  const ids = await family(page)
  const said = []
  for (const [i, key, name] of [[3, 'Tab', '缩进'], [4, 'Tab', '再缩进一行'], [4, 'Shift+Tab', '反缩进']]) {
    await page.locator(`#editor .blk[data-block-id="${ids[i]}"] .tx`).first().click()
    await page.waitForTimeout(250)
    await watchRails(page, ids.slice(1))
    await page.waitForTimeout(40)
    await page.keyboard.press(key)
    await page.waitForTimeout(420)
    said.push(await railsDone(page, name))
  }
  return said.join('，')
})

await check('引述是一整块：转完马上有正文，选中盖住抬头和正文，拖起来只有一个抓手', async (page) => {
  const q = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const a = ed.insert.insertBlockAfter(ed.doc.roots[0].id, '前一行')
    const id = ed.insert.insertBlockAfter(a, '引述的正文')
    ed.insert.insertBlockAfter(id, '后一行')
    window.__qua.invoke('core.block/set-type', { blockId: id, type: 'core/quote' })
    return id
  })
  await page.waitForTimeout(300)
  const plates = () => page.evaluate((id) => {
    const head = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
    const body = head.nextElementSibling
    const of = (e) => {
      const s = getComputedStyle(e, '::after')
      return { on: s.content !== 'none' && s.backgroundColor !== 'rgba(0, 0, 0, 0)', left: Math.round(parseFloat(s.left)), text: e.querySelector('.tx')?.textContent ?? '' }
    }
    return { head: of(head), body: of(body), after: of(body.nextElementSibling), marker: Math.round(head.querySelector('.marker').getBoundingClientRect().left - head.getBoundingClientRect().left) }
  }, q)
  const before = await plates()
  assert(before.body.text.includes('引述的正文'), `正文没有马上出来，下一行是「${before.body.text}」`)
  await page.evaluate((id) => window.__qua.__editor.bsel.selectIds([id]), q)
  await page.waitForTimeout(150)
  const sel = await plates()
  assert(sel.head.on && sel.body.on, `选中没盖全：抬头 ${sel.head.on}，正文 ${sel.body.on}`)
  assert(!sel.after.on, '底色盖到了后面一行')
  assert(sel.head.left === sel.body.left, `抬头和正文左边没对齐：${sel.head.left} / ${sel.body.left}`)
  assert(Math.abs(sel.head.left - sel.marker) <= 16, `底色没从内容左边开始：底色 ${sel.head.left}，块标 ${sel.marker}`)
  await page.evaluate(() => window.__qua.invoke('core.selection/clear'))
  await page.waitForTimeout(100)
  const at = await grab(page, q)
  await hoverTo(page, at.x, at.y - 40, 10)
  await page.waitForTimeout(250)
  const grips = await page.evaluate(() => [...document.querySelectorAll('#editor .blk[data-drag-lift] > .left > .marker .grip')].filter((e) => Number(getComputedStyle(e).opacity) > 0.1).length)
  const lifted = await page.locator('#editor .blk[data-drag-lift]').count()
  await page.mouse.up()
  assert(lifted === 2, `应该两行一起浮起，实际 ${lifted}`)
  assert(grips === 1, `应该只有一个抓手，实际 ${grips}`)
  return `底色左边 ${sel.head.left}px，块标 ${sel.marker}px`
})

/** 一行身上此刻有没有底色（行底板或卡片），以及从哪开始 */
const plate = (page, ids) => page.evaluate((ids) => ids.map((id) => {
  const e = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
  const s = getComputedStyle(e, '::after')
  const on = s.content !== 'none' && s.backgroundColor !== 'rgba(0, 0, 0, 0)'
  return { on, bg: s.backgroundColor, left: on ? Math.round(parseFloat(s.left)) : null, anim: s.animationName, edge: Math.round(e.getBoundingClientRect().left) }
}), ids)

for (const [name, pick] of [['块选区', (page, ids) => page.evaluate((ids) => window.__qua.__editor.bsel.selectIds(ids), ids)], ['跨行文字选区', async (page, ids) => {
  const tx = (id) => page.locator(`#editor .blk[data-block-id="${id}"] .tx`).first().boundingBox()
  const a = await tx(ids[0]), b = await tx(ids[2])
  await page.mouse.move(a.x + 2, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + 12, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(250)
}]]) {
  await check(`${name}：父行连同子行选中，按着子行拖，整组按原序搬走，颜色只有一层`, async (page) => {
    const ids = await page.evaluate(() => {
      const ed = window.__qua.__editor
      const I = ed.insert
      const prev = I.insertBlockAfter(ed.doc.roots[0].id, '前一行')
      const top = I.insertBlockAfter(prev, '上一行')
      const parent = I.insertBlockAfter(top, '父行')
      const a = I.insertBlockAfter(parent, '子行一')
      ed.struct.indent(a)
      const b = I.insertBlockAfter(a, '子行二')
      return { prev, top, group: [parent, a, b] }
    })
    await page.waitForTimeout(400)
    await pick(page, ids.group)
    await page.waitForTimeout(150)
    const sel = await plate(page, ids.group)
    assert(sel.every((p) => p.on && p.left === sel[0].left), `选中底色不齐：${JSON.stringify(sel)}`)
    const last = page.locator(`#editor .blk[data-block-id="${ids.group[2]}"] .tx`).first()
    const r = await last.boundingBox()
    const at = { x: r.x + 20, y: r.y + r.height / 2 }
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.move(at.x + 4, at.y - 6, { steps: 3 })
    await page.waitForTimeout(60)
    const prev = await page.locator(`#editor .blk[data-block-id="${ids.prev}"]`).first().boundingBox()
    await hoverTo(page, at.x + 4, prev.y + prev.height * 0.75, 14)
    await page.waitForTimeout(350)
    await page.screenshot({ path: '.cache/base/pick-mid.png' })
    const mid = await plate(page, ids.group)
    const lifted = await page.locator('#editor .blk[data-drag-lift]').count()
    assert(lifted === 3, `该三行一起浮起，实际 ${lifted}`)
    assert(mid[0].on && !mid[1].on && !mid[2].on, `浮起时该只有一张卡片的底：${JSON.stringify(mid)}`)
    const slot = await page.evaluate(() => [...document.querySelectorAll('.drag-layer > *')].filter((e) => Number(getComputedStyle(e).opacity) > 0.1 && getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)').map((e) => getComputedStyle(e).backgroundColor))
    assert(slot.length === 1 && slot[0] !== sel[0].bg, `空位该只有一层，且不用选中的颜色：${slot} / 选中 ${sel[0].bg}`)
    await page.mouse.up()
    await page.waitForTimeout(120)
    await page.screenshot({ path: '.cache/base/pick-land.png' })
    const land = await plate(page, ids.group)
    assert(land.every((p) => p.on && p.bg === sel[0].bg && p.left === land[0].left && p.anim === 'none'), `松手后该还是同一层选中底色：${JSON.stringify(land)}`)
    await page.waitForTimeout(1300)
    const got = (await rows(page)).filter((x) => ids.group.includes(x.id))
    assert(JSON.stringify(got.map((x) => x.id)) === JSON.stringify(ids.group), '一组被拆散或顺序变了')
    const all = await rows(page)
    assert(all.findIndex((x) => x.id === ids.prev) < all.findIndex((x) => x.id === ids.group[0]) && all.findIndex((x) => x.id === ids.group[0]) < all.findIndex((x) => x.id === ids.top), '父行应该落在两行之间')
    assert(got[1].depth === got[0].depth + 1 && got[2].depth === got[0].depth + 1, `子行离开了父行：${got.map((x) => x.depth)}`)
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(300)
    const back = (await rows(page)).filter((x) => ids.group.includes(x.id)).map((x) => x.id)
    assert(JSON.stringify(back) === JSON.stringify(ids.group), '撤销一次没有回到原样')
  })
}

await check('选中几行拖进侧栏窗口：整组按原序进去，不只搬手按着的那一行，撤销一次回来', async (page) => {
  const ids = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const I = ed.insert
    const host = I.insertBlockAfter(ed.doc.roots[0].id, '窗口里的块')
    const x = I.insertBlockAfter(host, '甲')
    const y = I.insertBlockAfter(x, '乙')
    const z = I.insertBlockAfter(y, '丙')
    return { host, group: [x, y, z] }
  })
  await page.waitForTimeout(300)
  const drag = (from, to) => page.evaluate(({ from, to }) => {
    const src = document.querySelector(from), dst = document.querySelector(to)
    const r = dst.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    const ev = (type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
    src.dispatchEvent(ev('dragstart'))
    for (const type of ['dragover', 'drop']) dst.dispatchEvent(ev(type))
    src.dispatchEvent(ev('dragend'))
  }, { from, to })
  await drag(`#editor [data-drag-for="${ids.host}"]`, '#dock-right')
  await page.waitForTimeout(400)
  await page.evaluate((g) => window.__qua.__editor.bsel.selectIds(g), ids.group)
  await page.waitForTimeout(150)
  const kids = () => page.evaluate((id) => (window.__qua.__editor.store.find(id)?.children ?? []).map((b) => b.id), ids.host)
  await drag(`#editor .blk[data-block-id="${ids.group[1]}"] > .left [data-drag-for]`, `#dock-right .dock-window-editor .blk[data-block-id="${ids.host}"]`)
  await page.waitForTimeout(500)
  assert(JSON.stringify(await kids()) === JSON.stringify(ids.group), `窗口里该有三行按原序，实际 ${(await kids()).length} 行`)
  const shown = await page.locator('#dock-right .dock-window-editor .blk[data-depth="1"]').count()
  assert(shown === 3, `窗口里画出 ${shown} 行`)
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await page.waitForTimeout(400)
  const back = (await order(page)).filter((id) => ids.group.includes(id))
  assert((await kids()).length === 0 && JSON.stringify(back) === JSON.stringify(ids.group), `撤销一次没有按原序回来：窗口 ${(await kids()).length} 行，正文 ${back.map((x) => ids.group.indexOf(x))}`)
})

await check('长文档松手：没动的行还是原来那些节点，滑动时侧栏不跟着重画', async (page) => {
  const ids = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const out = []
    let p = ed.doc.roots[0].id
    for (let i = 0; i < 160; i++) out.push((p = ed.insert.insertBlockAfter(p, `第 ${i} 行`)))
    return out
  })
  await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
  await page.waitForTimeout(700)
  assert((await page.locator('#editor > .ph').count()) > 0, '前置：没有占位，不是长文档')
  const at = await grab(page, ids[2])
  await hoverTo(page, at.x + 4, at.y + 150)
  await page.waitForTimeout(900)
  await page.evaluate((ids) => {
    const own = [...document.querySelectorAll('#editor .blk')]
    const w = (window.__w = { own, side: [], moving: true, frames: 0 })
    for (const s of ['#dock-left', '#dock-right']) new MutationObserver((m) => { if (w.frames > 0 && document.querySelector(`#editor .blk[data-block-id="${ids}"]`).style.transform !== '') w.side.push(m.slice(0, 3).map((q) => `${w.frames}帧 ${q.target.className} 加 ${[...q.addedNodes].map((n) => n.className ?? n.nodeName)} 减 ${[...q.removedNodes].map((n) => n.className ?? n.nodeName)}`).join('；')) }).observe(document.querySelector(s), { childList: true, subtree: true })
    window.addEventListener('drop', () => {
      const tick = () => {
        const e = document.querySelector(`#editor .blk[data-block-id="${ids}"]`)
        if (++w.frames > 3 && e.style.transform === '') return void (w.moving = false)
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, { capture: true, once: true })
  }, ids[2])
  await page.mouse.up()
  await page.waitForTimeout(1200)
  const r = await page.evaluate(() => ({ gone: window.__w.own.filter((e) => !e.isConnected).length, all: window.__w.own.length, side: window.__w.side, frames: window.__w.frames, moving: window.__w.moving }))
  assert(!r.moving && r.frames > 6, `没录到滑动：${JSON.stringify(r)}`)
  assert(r.gone <= 3, `只搬一行，却换掉了 ${r.gone}/${r.all} 行`)
  assert(r.side.length === 0, `滑动的 ${r.frames} 帧里侧栏重画了：${r.side[0]}`)
  return `滑动 ${r.frames} 帧，换掉 ${r.gone}/${r.all} 行`
})

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
