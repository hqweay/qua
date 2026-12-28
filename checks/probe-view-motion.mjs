/**
 * 正文动效逐帧实测（真鼠标、构建产物 dist）：日记分割线跟着折叠走、收身体不叠字、镜像外层的行跟着让；
 * 拖到末行不多空一行、成为下级时整行连空位铺底、块更跟手；页签轻淡/块标导航反馈、复制不连累别的行变色。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-view-motion.mjs（ONLY=复制 只跑名字里带它的）
 */
import { MOD, assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn) => {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(5000)
  try {
    await page.waitForTimeout(500)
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
/** 逐帧跑 `fn`，返回停录并取结果的函数 */
const record = async (page, fn, arg) => {
  await page.evaluate(`window.__pick = ${fn}`)
  await page.evaluate((a) => {
    window.__rec = []
    const tick = () => { window.__rec.push(window.__pick(a)); window.__raf = requestAnimationFrame(tick) }
    tick()
  }, arg)
  return () => page.evaluate(() => (cancelAnimationFrame(window.__raf), window.__rec))
}
const row = (page, text) => page.locator('#editor .blk', { hasText: text }).first()
const mid = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const clickFold = async (page, r) => {
  await r.hover()
  const at = mid(await r.locator(':scope > .left > .fold').boundingBox())
  await page.mouse.click(at.x, at.y)
}
const grab = async (page, r) => {
  await r.hover()
  const at = mid(await r.locator(':scope > .left .marker').boundingBox())
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  await page.mouse.move(at.x + 3, at.y + 6, { steps: 3 })
  await page.waitForTimeout(80)
  return at
}
/** 停在那儿：真浏览器会一直派 dragover，这里原地微动补上 */
const hoverTo = async (page, x, y) => {
  await page.mouse.move(x, y, { steps: 10 })
  for (let i = 0; i < 10; i++) { await page.waitForTimeout(40); await page.mouse.move(x + (i % 2), y) }
}
/** 一页几行：甲（页名）乙丙丁戊，丁有一个子块「丁子」 */
const shortPage = async (page) => {
  await page.evaluate(() => window.__qua.loadState('empty'))
  await page.waitForTimeout(400)
  await page.locator('#editor .blk-insert').last().click({ force: true })
  await page.keyboard.type('甲行')
  for (const t of ['乙行', '丙行', '丁行', '戊行']) { await page.keyboard.press('Enter'); await page.keyboard.type(t) }
  await page.waitForTimeout(300)
}
const slotRect = () => {
  const box = (s) => { const e = document.querySelector(s); const r = e?.getBoundingClientRect(); return r && e.dataset.on === '1' ? { top: r.top, bottom: r.bottom } : null }
  return { slot: box('.drag-slot'), zone: box('.drag-zone') }
}

await Promise.all([
  check('折叠：日记分割线、段尾的＋和下面的行一起走', async (page) => {
    await page.mouse.move(700, 600)
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 700); await page.waitForTimeout(100) }
    const r = row(page, '把「想做的事」从日记里')
    await r.scrollIntoViewIfNeeded()
    const stop = await record(page, () => [...document.querySelectorAll('#editor > .sec[data-journal]')].filter((s) => s.querySelector('.blk')).map((s) => {
      const top = (e) => e.getBoundingClientRect().top
      return { line: top(s.querySelector('.blk')) - top(s), plus: top(s.querySelector('.sec-mount')) - [...s.querySelectorAll(':scope > .blk')].at(-1).getBoundingClientRect().bottom, y: top(s) }
    }))
    await clickFold(page, r)
    await page.waitForTimeout(500)
    await clickFold(page, r)
    await page.waitForTimeout(500)
    const f = await stop()
    const spread = (k) => Math.max(...f[0].slice(1).map((_, i) => { const v = f.filter((x) => x.length === f[0].length).map((x) => x[i + 1][k]); return Math.max(...v) - Math.min(...v) }))
    const moved = Math.max(...f.map((x) => x.at(-1).y)) - Math.min(...f.map((x) => x.at(-1).y))
    assert(moved > 20, `前置：下面的段没动（${moved}px）`)
    assert(spread('line') < 1.1, `分割线和日期差了 ${spread('line').toFixed(1)}px`)
    return `下面的段走了 ${moved.toFixed(0)}px，分割线与日期最多差 ${spread('line').toFixed(1)}px`
  }),
  check('收身体、展开身体：下面的行贴着边走；收身体不留副本，展开由真实行揭开', async (page) => {
    await page.evaluate(() => window.__qua.invoke('core.block/focus-block', { blockId: '27bd894d4279795833664e970ce4a425' }))
    await page.waitForTimeout(700)
    const id = await page.evaluate(() => {
      const el = document.querySelector('#editor .blk:has(> .blk-asset-body)')
      el.scrollIntoView({ block: 'center' })
      return el.dataset.blockId
    })
    const pick = (id) => {
      const el = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
      const cut = (e) => Number.parseFloat(/inset\(\S+ \S+ (-?[\d.]+)px/.exec(getComputedStyle(e).clipPath)?.[1] ?? '0')
      const r = el.getBoundingClientRect()
      return {
        edge: r.bottom - cut(el),
        below: el.nextElementSibling.getBoundingClientRect().top,
        height: r.height,
        ghosts: document.querySelectorAll('.fold-ghost').length,
      }
    }
    const notes = []
    for (const what of ['收', '展']) {
      const stop = await record(page, pick, id)
      await page.evaluate((x) => window.__qua.__editor.toggleBodyCollapse(x), id)
      await page.waitForTimeout(450)
      const f = await stop()
      const ys = [...new Set(f.map((x) => Math.round(x.below)))]
      const hs = [...new Set(f.slice(1).map((x) => Math.round(x.height)))]
      assert(ys.length > 5, `${what}身体：下面的行没有滑（${ys}）`)
      assert(f.every((x) => x.ghosts === 0), `${what}身体：不该留折叠副本`)
      assert(hs.length === 1, `${what}身体：行高应提交即到位，不靠副本演（${hs}）`)
      const moved = Math.abs(f.at(-1).below - f[0].below).toFixed(0)
      if (what === '收') {
        const settled = Math.abs(f.at(-1).below - f.at(-1).edge)
        assert(settled < 1.6, `收身体：下面那行没贴到新行底，差 ${settled.toFixed(1)}px`)
        notes.push(`${what} ${moved}px 贴底`)
      } else {
        const off = Math.max(...f.map((x) => Math.abs(x.edge - x.below)))
        assert(off < 1.6, `展身体：边和下面那行差了 ${off.toFixed(1)}px`)
        notes.push(`${what} ${moved}px 差 ${off.toFixed(1)}px`)
      }
    }
    return notes.join('，')
  }),
  check('镜像里折叠：镜像外面的行跟着滑，不当场跳', async (page) => {
    await shortPage(page)
    const ids = await page.evaluate(() => {
      const ed = window.__qua.__editor
      const of = (t) => [...document.querySelectorAll('#editor > .sec > .blk')].find((e) => e.textContent.includes(t)).dataset.blockId
      let last = of('丙行')
      const src = last
      for (let i = 0; i < 4; i++) { last = ed.insert.insertBlockAfter(last, `丙子${i}`); if (i === 0) ed.struct.indent(last) }
      return { src, after: of('丁行') }
    })
    await page.waitForTimeout(300)
    await page.evaluate(([src, at]) => { window.__qua.invoke('core.embed/insert', { blockId: at, targetId: src }) }, [ids.src, ids.after])
    await page.waitForTimeout(600)
    const inner = page.locator('#editor .embed-mirror .blk .fold').first()
    assert((await inner.count()) > 0, '前置：没造出镜像')
    const host = await page.evaluate(() => document.querySelector('#editor .embed-mirror').closest('#editor > .sec > .blk').dataset.blockId)
    // 新开的页面里第一次折镜像要卡一帧（冷启动，与动画无关）：先折展一个来回
    for (let i = 0; i < 2; i++) { const b = mid(await inner.boundingBox()); await page.mouse.click(b.x, b.y); await page.waitForTimeout(450) }
    const stop = await record(page, (h) => document.querySelector(`#editor > .sec > .blk[data-block-id="${h}"]`).nextElementSibling.getBoundingClientRect().top, host)
    const at = mid(await inner.boundingBox())
    await page.mouse.click(at.x, at.y)
    await page.waitForTimeout(500)
    const ys = await stop()
    const steps = ys.slice(1).map((y, i) => Math.abs(y - ys[i]))
    const total = Math.abs(ys.at(-1) - ys[0])
    assert(total > 50 && Math.max(...steps) < total * 0.6, `外面的行一帧跳了 ${Math.max(...steps)} / ${total}`)
    return `外面的行走了 ${total}px，单帧最多 ${Math.max(...steps).toFixed(0)}px`
  }),
  check('拖到最后一行：空位紧挨着上一行，不多空一行', async (page) => {
    await shortPage(page)
    const last = await row(page, '戊行').boundingBox()
    const at = await grab(page, row(page, '乙行'))
    await hoverTo(page, at.x + 4, last.y + last.height + 20)
    const { slot } = await page.evaluate(slotRect)
    const above = await page.evaluate(() => [...document.querySelectorAll('#editor > .sec > .blk:not([data-drag-lift])')].at(-1).getBoundingClientRect().bottom)
    await page.mouse.up()
    assert(slot && Math.abs(slot.top - above) < 1, `空位离上一行 ${slot && (slot.top - above).toFixed(1)}px`)
    return `空位顶 ${slot.top.toFixed(0)}，上一行底 ${above.toFixed(0)}`
  }),
  check('要成为下级：整行连同空位铺底，已有子块的也一样', async (page) => {
    await shortPage(page)
    const notes = []
    for (const kids of [false, true]) {
      if (kids) {
        await row(page, '丁行').locator('.tx').click()
        await page.keyboard.press('Tab')
        await page.waitForTimeout(400)
      }
      const host = await row(page, '丙行').boundingBox()
      const at = await grab(page, row(page, '乙行'))
      await hoverTo(page, at.x + 40, host.y + host.height - 3)
      const now = await page.evaluate(slotRect)
      const h = await row(page, '丙行').boundingBox()
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await page.waitForTimeout(500)
      assert(now.zone && Math.abs(now.zone.top - h.y) < 1 && Math.abs(now.zone.bottom - now.slot.bottom) < 1, `${kids ? '已有子块' : '没有子块'}：${JSON.stringify({ ...now, h })}`)
      notes.push(`${kids ? '有子块' : '无子块'}：底色 ${now.zone.top.toFixed(0)}–${now.zone.bottom.toFixed(0)}`)
    }
    return notes.join('，')
  }),
  check('块更跟手：匀速拖着走，落后指针不到 50ms 的路', async (page) => {
    const r = row(page, '行首敲 / 呼出')
    const id = await r.getAttribute('data-block-id')
    const from = (await r.boundingBox()).y
    const at = await grab(page, r)
    // 指针位置与行位置在同一帧里读：测的是落后多少，不是测试脚本派事件的快慢
    await page.evaluate(() => window.addEventListener('dragover', (e) => { window.__py = e.clientY }, true))
    const stop = await record(page, (i) => ({ t: performance.now(), p: window.__py, y: document.querySelector(`#editor .blk[data-block-id="${i}"]`).getBoundingClientRect().top }), id)
    for (let i = 1; i <= 60; i++) { await page.mouse.move(at.x + 3, at.y + 6 + i * 4); await page.waitForTimeout(8) }
    const f = (await stop()).filter((x) => x.p !== undefined).slice(20)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    const speed = (f.at(-1).p - f[0].p) / (f.at(-1).t - f[0].t)
    const lag = f.map((x) => x.p - at.y - (x.y - from)).reduce((a, b) => a + b, 0) / f.length
    assert(lag / speed < 50, `落后 ${(lag / speed).toFixed(0)}ms`)
    return `平均落后 ${lag.toFixed(1)}px，约 ${(lag / speed).toFixed(0)}ms`
  }),
  check('换页：局部到达/聚焦/返回与块标命中区', async (page) => {
    await page.evaluate(() => {
      window.__feedback = new Set(); window.__feedbackTransitions = []
      const own = Element.prototype.animate
      Element.prototype.animate = function (frames, options) {
        const animation = own.call(this, frames, options)
        window.__feedback.add(animation)
        return animation
      }
      const ownPlay = Animation.prototype.play
      Animation.prototype.play = function (...args) { window.__feedback.add(this); return ownPlay.apply(this, args) }
      document.addEventListener('transitionrun', (event) => window.__feedbackTransitions.push({ el: event.target, property: event.propertyName }), true)
    })
    const capture = async (act) => {
      await page.evaluate(() => { window.__feedback = new Set(); window.__feedbackTransitions.length = 0; window.__feedbackConnected = null })
      await act()
      await page.evaluate(() => {
        const animations = [...window.__feedback]
        window.__feedbackConnected = { now: animations.map((a) => Boolean(a.effect?.target?.isConnected)), next: [] }
        return new Promise((resolve) => requestAnimationFrame(() => {
          window.__feedbackConnected.next = animations.map((a) => Boolean(a.effect?.target?.isConnected))
          resolve()
        }))
      })
      await page.waitForTimeout(230)
      return page.evaluate(() => ({
        animations: [...window.__feedback].map((animation, index) => {
          const effect = animation.effect
          const el = effect?.target
          const frames = effect?.getKeyframes?.() ?? []
          return {
            id: animation.id, blockId: el?.closest?.('.blk')?.dataset.blockId ?? '', markerId: el?.closest?.('.marker')?.closest?.('.blk')?.dataset.blockId ?? '',
            target: el?.id ? `#${el.id}` : `${el?.tagName?.toLowerCase() ?? ''}.${String(el?.className?.baseVal ?? el?.className ?? '').trim().replace(/\s+/g, '.')}`,
            pseudo: effect?.pseudoElement ?? '', connectedNow: window.__feedbackConnected?.now[index] ?? false,
            connectedNextFrame: window.__feedbackConnected?.next[index] ?? false,
            surface: el?.matches?.('#doc, #editor, #center-surface, .center-surface') ?? false,
            frames: frames.map((f) => ({ transform: f.transform, opacity: f.opacity, filter: f.filter })), duration: effect?.getTiming?.().duration ?? 0,
          }
        }),
        transitions: window.__feedbackTransitions.map(({ el, property }) => ({ id: el.id, surface: el.matches?.('#doc, #editor, #center-surface, .center-surface') ?? false, property })),
      }))
    }
    const pages = await page.evaluate(() => window.__qua.pages().slice(0, 2).map((p) => p.id))
    assert(pages.length === 2, `前置：第一篇假页之外还要有第二页：${JSON.stringify(pages)}`)
    const openPage = (id) => page.evaluate((pageId) => window.__qua.invoke('core.page/open', { pageId }), id)
    const active = (id) => page.waitForFunction((pageId) => window.__qua.snapshot().activeId === pageId, id)
    const arrived = async (id) => {
      const result = await capture(() => openPage(id)); await active(id)
      const local = result.animations.filter((a) => a.id === 'qua-arrive')
      assert(local.length === 1 && local[0].target.includes('.center-tab-title'), `切页反馈应落在当前页签标题：${JSON.stringify(result.animations)}`)
      assert(local[0].connectedNow && local[0].connectedNextFrame, `页签反馈目标首帧前断连：${JSON.stringify(local[0])}`)
      assert(local[0].duration > 0 && local[0].duration <= 300, `切页反馈超时：${local[0].duration}`)
      const opacity = local[0].frames.map((f) => f.opacity).filter((v) => v !== undefined)
      assert(opacity.length >= 2 && opacity[0] >= 0.6 && opacity[0] < 1 && Math.abs(opacity.at(-1) - 1) < 0.03, `切页只应中等强度淡入页签标题：${JSON.stringify(local[0].frames)}`)
      assert(local[0].frames.every((f) => f.transform === undefined), `页签反馈不应位移：${JSON.stringify(local[0].frames)}`)
      assert(!result.animations.some((a) => a.surface) && !result.transitions.some((e) => e.surface), `正文/整屏被动画：${JSON.stringify(result)}`)
      return result
    }
    const first = await arrived(pages[0]); await arrived(pages[1]); await arrived(pages[0])
    const childId = await page.locator('#editor .blk[data-depth="1"]').first().getAttribute('data-block-id')
    assert(childId, '前置：第一篇假页没有深度 1 块')
    const focus = await capture(() => page.evaluate((id) => window.__qua.invoke('core.block/focus-block', { blockId: id }), childId)); await active(childId)
    const focused = focus.animations.filter((a) => a.id === 'qua-focus')
    assert(focused.length === 1 && focused[0].markerId === childId && focused[0].target.includes('.marker'), `聚焦反馈应落在目标块标或其内部图形：${JSON.stringify(focus.animations)}`)
    assert(focused[0].connectedNow && focused[0].connectedNextFrame, `聚焦反馈目标首帧前断连：${JSON.stringify(focused[0])}`)
    assert(focused[0].frames[0]?.transform?.includes('3px') && focused[0].frames.at(-1)?.transform === 'none', `聚焦方向/终点错误：${JSON.stringify(focused[0].frames)}`)
    assert(focused[0].frames.every((f) => f.filter === undefined), `聚焦反馈不得用 filter：${JSON.stringify(focused[0].frames)}`)
    assert(!focus.animations.some((a) => a.surface) && !focus.transitions.some((e) => e.surface), `聚焦时正文/整屏被动画：${JSON.stringify(focus)}`)
    const back = await capture(() => page.evaluate(() => window.__qua.invoke('core.history/back', {}))); await active(pages[0])
    const returned = back.animations.filter((a) => a.id === 'qua-return')
    assert(returned.length === 1 && returned[0].markerId === childId && returned[0].target.includes('.marker'), `历史返回应在刚退出的子块标或其内部图形给反馈：${JSON.stringify(back.animations)}`)
    assert(returned[0].connectedNow && returned[0].connectedNextFrame, `返回反馈目标首帧前断连：${JSON.stringify(returned[0])}`)
    assert(returned[0].frames[0]?.transform?.includes('-3px') && returned[0].frames.at(-1)?.transform === 'none', `返回方向/终点错误：${JSON.stringify(returned[0].frames)}`)
    assert(returned[0].frames.every((f) => f.filter === undefined), `返回反馈不得用 filter：${JSON.stringify(returned[0].frames)}`)
    assert(!back.animations.some((a) => a.surface) && !back.transitions.some((e) => e.surface), `历史返回时正文/整屏被动画：${JSON.stringify(back)}`)
    const refresh = await capture(() => page.evaluate(async () => { await window.__qua.invoke('core.page/open', { pageId: window.__qua.snapshot().activeId }); window.__qua.__editor.renderAll() }))
    assert(refresh.animations.length === 0 && refresh.transitions.length === 0, `同页重绘不应反馈：${JSON.stringify(refresh)}`)
    const marker = page.locator(`#editor .blk[data-block-id="${childId}"] > .left > .marker`)
    const rect = () => marker.boundingBox(); const before = await rect()
    await marker.hover(); await page.waitForTimeout(180); const hover = await rect()
    await page.mouse.down(); await page.waitForTimeout(40); const pressed = await rect()
    const sameRect = (a, b) => Boolean(a && b && ['x', 'y', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) < 0.1))
    assert(sameRect(before, hover) && sameRect(hover, pressed), `块标悬停/按下改变命中区：${JSON.stringify({ before, hover, pressed })}`)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reducedArrival = await capture(() => openPage(pages[1])); await active(pages[1])
    const reducedRoot = await capture(() => openPage(pages[0])); await active(pages[0])
    const reducedFocus = await capture(() => page.evaluate((id) => window.__qua.invoke('core.block/focus-block', { blockId: id }), childId)); await active(childId)
    const reducedReturn = await capture(() => page.evaluate(() => window.__qua.invoke('core.history/back', {}))); await active(pages[0])
    assert(![reducedArrival, reducedRoot, reducedFocus, reducedReturn].some((r) => r.animations.some((a) => /^qua-(arrive|focus|return)$/.test(a.id))), '减弱动态下仍播放页面/聚焦反馈')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const samples = [first.animations.find((a) => a.id === 'qua-arrive'), focused[0], returned[0]].map((a) => `${Number(a.connectedNow)}/${Number(a.connectedNextFrame)}`).join(',')
    return `页签到达/聚焦/返回目标 isConnected 当前/下一帧=${samples}；块标命中区稳定；减弱动态跳过反馈`
  }),
  check('复制：只有被抄的那一行有反应，别的行一个像素都不变', async (page) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await row(page, '选中一段字试试').locator('.tx').click()
    await page.keyboard.press('Escape')
    await page.mouse.move(1300, 800)
    await page.waitForTimeout(600)
    const at = await page.evaluate(() => [...document.querySelectorAll('#editor > .sec > .blk')].map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.left + 40, y: r.top, width: r.width - 40, height: r.height })).filter((r) => r.y > 90 && r.y + r.height < 880))
    const own = await row(page, '选中一段字试试').boundingBox()
    const before = await page.screenshot()
    await page.evaluate(() => { const o = window.setTimeout; window.setTimeout = (f, ms, ...a) => o(f, ms === 400 ? 4000 : ms, ...a) })
    await page.keyboard.press(`${MOD}+c`)
    await page.waitForFunction(() => document.getAnimations().some((a) => a.animationName === 'blk-pulse'))
    await page.evaluate(() => { for (const a of document.getAnimations()) if (a.animationName === 'blk-pulse') { a.pause(); a.currentTime = 1 } })
    await page.waitForTimeout(100)
    const after = await page.screenshot()
    const changed = await page.evaluate(async ([a, b, rows]) => {
      const load = async (s) => { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); return x }
      const [p, q] = [await load(a), await load(b)]
      return rows.map((r) => {
        const cut = (c) => c.getImageData(r.x, Math.ceil(r.y), r.width, Math.floor(r.height) - 1).data
        const [m, n] = [cut(p), cut(q)]
        let k = 0
        for (let i = 0; i < m.length; i++) if (Math.abs(m[i] - n[i]) > 8) k++
        return k
      })
    }, [before.toString('base64'), after.toString('base64'), at])
    const others = changed.filter((_, i) => Math.abs(at[i].y - own.y) > 2)
    assert(Math.max(...others) === 0, `${others.filter((n) => n > 0).length} 行跟着变了颜色`)
    return `另外 ${others.length} 行全部没变`
  }),
])

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
