/**
 * 块很多时拖拽不许变卡（真鼠标、构建产物 dist）。数的是「挂了多少行、动了多少元素」，不是毫秒：
 * 毫秒随机器快慢变，这两个数只随写法变。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-many-blocks.mjs
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const N = 800
/** 一屏连同上下预读最多挂多少行 */
const MOUNTED = 220
const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0

/** 当前页换成：几行正文、一处内嵌（查询大纲／查询看板／镜像）、再几十行正文；内嵌里有 N 条 */
const seed = (page, shape) =>
  page.evaluate(([n, shape]) => {
    let c = 0
    const id = () => (0xc000000 + c++).toString(16).padStart(32, '0')
    const mk = (v, props = {}) => ({ id: id(), content: v ? [{ t: 'text', v }] : [], children: [], created: 1, modified: 1, props })
    const active = window.__qua.snapshot().activeId
    window.__qua.forceForest((forest) => {
      const flat = []
      const stack = [...forest]
      while (stack.length) {
        const b = stack.pop()
        flat.push(b)
        stack.push(...b.children)
      }
      const host = flat.find((b) => b.id === active)
      const board = flat.find((b) => b.props?._query && JSON.stringify(b.props._views ?? '').includes('columns'))
      const member = flat.find((b) => b.props?._tags && Object.keys(b.props).length > 1 && JSON.stringify(board.props._query).includes(JSON.stringify(b.props._tags).match(/[0-9a-f]{32}/)?.[0] ?? '~'))
      if (!host || !board || !member) throw new Error('前置：种子里没有功能看板')
      const src = mk('源块')
      for (let i = 0; i < n; i++) src.children.push(mk(`条目 ${i}`, shape === 'mirror' ? {} : structuredClone(member.props)))
      const at = mk('')
      if (shape === 'mirror') at.content = [{ t: 'ref', id: id(), to: src.id }]
      else {
        at.content = [{ t: 'text', v: '查询' }]
        at.props = structuredClone(shape === 'board' ? board.props : { _query: board.props._query })
        delete at.props._aliases
        delete at.props._lists
      }
      host.children.length = 0
      host.children.push(...Array.from({ length: 6 }, (_, i) => mk(`前 ${i}`)), at, ...Array.from({ length: 30 }, (_, i) => mk(`后 ${i}`)))
      forest.push(src)
    })
  }, [N, shape])

/** 期间样式重算一共碰了多少个元素 */
const restyled = async (cdp, run) => {
  const events = []
  const take = (e) => events.push(...e.value)
  cdp.on('Tracing.dataCollected', take)
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline'] } })
  await run()
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
  await cdp.send('Tracing.end')
  await done
  cdp.off('Tracing.dataCollected', take)
  const hits = events.filter((e) => e.name === 'UpdateLayoutTree' && e.args?.elementCount !== undefined)
  assert(hits.length > 0, '一次样式重算都没记到：探针坏了')
  return hits.reduce((sum, e) => sum + e.args.elementCount, 0)
}

const rowsNow = (page) => page.evaluate(() => document.querySelectorAll('#editor .blk').length)

for (const shape of ['outline', 'mirror', 'board']) {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  try {
    await seed(page, shape)
    await page.waitForTimeout(1200)
    if (shape === 'mirror') await page.locator('#editor .blk-embed-body .fold').first().click({ force: true })
    await page.waitForTimeout(1500)
    const notes = []
    if (shape === 'board') {
      const cards = await page.locator('#editor .vcard').count()
      assert(cards >= N, `前置：看板该有 ${N} 张卡，实际 ${cards}`)
    } else {
      const seen = await page.evaluate(async () => {
        const area = document.getElementById('scroll')
        const beat = async () => { for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame) }
        let most = 0
        let gap = null
        const look = () => {
          const v = area.getBoundingClientRect()
          most = Math.max(most, document.querySelectorAll('#editor .blk').length)
          for (const ph of document.querySelectorAll('#editor .ph')) {
            const r = ph.getBoundingClientRect()
            if (Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top) > 4) gap ??= Math.round(area.scrollTop)
          }
        }
        const tall = area.scrollHeight
        for (let y = 0; y < Math.min(tall, 12000); y += 600) { area.scrollTop = y; await beat(); look() }
        // 一下跳到最后，再往回滚：头占位那一侧也要跟上
        area.scrollTop = tall
        await beat()
        for (let i = 0; i < 12; i++) { area.scrollTop -= 600; await beat(); look() }
        area.scrollTop = 0
        await beat()
        return { most, gap, tall }
      })
      assert(seen.tall > N * 20, `前置：${N} 条该很长，实际总高 ${seen.tall}`)
      assert(seen.most <= MOUNTED, `最多同时挂了 ${seen.most} 行：内嵌的列表没有按屏幕开窗`)
      assert(seen.gap === null, `滚到 ${seen.gap} 时露出占位空白`)
      notes.push(`最多挂 ${seen.most} 行`)
    }

    const cdp = await ctx.newCDPSession(page)
    const insert = await restyled(cdp, () => page.evaluate(() => {
      const host = document.createElement('div')
      host.innerHTML = '<div class="blk"><span class="tx">x</span></div>'
      document.body.append(host)
      const h = host.getBoundingClientRect().height
      host.remove()
      return h + document.body.getBoundingClientRect().height
    }))
    assert(insert < 60, `往页面里插一行、拿掉一行，动了 ${insert} 个元素`)

    const row = page.locator('#editor > .sec > .blk', { hasText: '前 1' }).first()
    await row.hover()
    const m = await row.locator(':scope > .left .marker').boundingBox()
    await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2)
    await page.mouse.down()
    await page.mouse.move(m.x + 10, m.y + 20, { steps: 3 })
    await page.waitForTimeout(300)
    const STEPS = 60
    const moved = await restyled(cdp, async () => {
      for (let i = 0; i < STEPS; i++) await page.mouse.move(m.x + 12 + (i % 3), m.y - 20 + i * 2)
    })
    const drop = await restyled(cdp, async () => {
      await page.mouse.up()
      await page.waitForTimeout(700)
    })
    assert(moved / STEPS < 60, `拖动时每一步重算 ${Math.round(moved / STEPS)} 个元素的样式`)
    const order = await page.evaluate(() => [...document.querySelectorAll('#editor > .sec > .blk .tx')].map((x) => x.textContent).filter((x) => x.startsWith('前')))
    assert(order.length === 6 && order.indexOf('前 1') !== 1, `松手后没有换位置：${order}`)
    assert(errors.length === 0, errors.join('\n'))
    notes.push(`插一行动 ${insert} 个元素`, `拖动每步 ${Math.round(moved / STEPS)} 个`, `松手共 ${drop} 个`, `此刻 ${await rowsNow(page)} 行`)
    console.log(`PASS  ${shape}：${notes.join('，')}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${shape}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}
await browser.close()
server?.close?.()
console.log(failed ? `${failed} 项失败` : '全部通过')
process.exit(failed ? 1 : 0)
