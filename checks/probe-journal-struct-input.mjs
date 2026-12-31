/** Headless diary split/merge probe at two synthetic library scales. */
import assert from 'node:assert/strict'
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

if (process.env.QUA_NO_DEV !== '1') throw new Error('Set QUA_NO_DEV=1 to force the local dist build')
const baseFillerCounts = [100, 10_000]
const backlinkCount = 574
const serialized = []
const { base, mode, server } = await resolveBase()
const browser = await launch({ headless: true, args: ['--disable-gpu', '--renderer-process-limit=1'] })
const percentile = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]

async function checkDeleteAndClick(page, fixture) {
  const ids = await page.evaluate(({ journalId, targetId }) => {
    const ids = Array.from({ length: 10 }, (_, i) => (0x77400000 + i).toString(16).padStart(32, '0'))
    window.__qua.forceForest((forest) => {
      const day = forest.find((b) => b.id === journalId)
      day.children = ids.map((id, i) => ({
        id, created: i + 1, modified: i + 1, children: [], props: {},
        content: i === 6 || i === 8
          ? [{ t: 'ref', to: targetId, id: (0x79000000 + i).toString(16).padStart(32, '0') }]
          : [{ t: 'text', v: '123' }],
      }))
    })
    return ids
  }, fixture)
  const row = (index) => page.locator(`#editor .blk[data-block-id="${ids[index]}"]`).first()
  const tx = (index) => row(index).locator(':scope > .blk-flow > .tx')
  const clickAfterText = async (index) => {
    const point = await tx(index).evaluate((el) => {
      const r = el.getBoundingClientRect()
      const x = r.right + 90
      const y = r.top + r.height / 2
      const hit = document.elementFromPoint(x, y)
      if (!hit?.classList.contains('blk-flow')) throw new Error('Expected inline text followed by blank flow')
      window.addEventListener('mousedown', (e) => { window.__edgeClaimed = e.defaultPrevented }, { once: true })
      return { x, y }
    })
    await page.mouse.click(point.x, point.y)
    assert.equal(await page.evaluate(() => window.__edgeClaimed), true, '行尾空白已由编辑器落光标，浏览器不应再次定位')
  }
  const focus = (index) => page.evaluate((id) => window.__qua.focusBlock(id, 3), ids[index])
  const check = async (index, text) => {
    const result = await page.evaluate((id) => {
      const node = document.getSelection()?.focusNode
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement
      return {
        actual: el?.closest('.blk')?.dataset.blockId,
        model: window.__qua.snapshot().selection?.aBlock,
        text: document.querySelector(`#editor .blk[data-block-id="${id}"] > .blk-flow > .tx`)?.textContent,
      }
    }, ids[index])
    assert.deepEqual(result, { actual: ids[index], model: ids[index], text })
  }
  await focus(5)
  for (const text of ['12', '1', '']) {
    await page.keyboard.press('Backspace')
    await check(5, text)
  }
  await page.keyboard.press('Backspace')
  await check(4, '123')
  await clickAfterText(0)
  await page.keyboard.insertText('的')
  await check(0, '123的')
  await page.keyboard.press('Backspace')
  await check(0, '123')
  await clickAfterText(1)
  await page.keyboard.press('Tab')
  await clickAfterText(3)
  await page.keyboard.type('m')
  await check(3, '123m')
  await page.keyboard.press('Backspace')
  await clickAfterText(1)
  await page.keyboard.press('Shift+Tab')
  for (const index of [1, 3, 0, 4]) {
    await tx(index).click({ position: { x: 2, y: 9 } })
    await page.keyboard.press('Home')
    await page.keyboard.type('x')
    await check(index, 'x123')
    await page.keyboard.press('Backspace')
    await check(index, '123')
  }
  await focus(2)
  await page.keyboard.press('Control+Shift+d')
  assert.equal(await row(2).count(), 0)
  await check(3, '123')
  await tx(0).click()
  await page.keyboard.press('End')
  await page.keyboard.type('y')
  await check(0, '123y')
  await focus(7)
  await page.keyboard.press('Control+Shift+d')
  assert.equal(await row(7).count(), 0)
  assert.equal(await row(8).getAttribute('data-mirror-selected'), '1', '删除两镜像间的文字，应选中相邻镜像')
  await clickAfterText(9)
  await page.keyboard.type('z')
  await check(9, '123z')
  console.log('PASS delete characters, merge, click, shortcut delete, adjacent mirror and click to type')
}

try {
  for (const fillerCount of baseFillerCounts) {
    const { ctx, page, errors } = await freshPage(browser, base, { viewport: { width: 900, height: 620 }, dsf: 1 })
    try {
      page.setDefaultTimeout(12_000)
      const fixture = await page.evaluate(({ fillerCount: fillers, backlinkCount: refs }) => {
        const q = window.__qua
        q.quiet(true)
        const journalId = q.snapshot().activeId
        const hex = (n) => n.toString(16).padStart(32, '0')
        const targetId = hex(0x71000000)
        const mirrorId = hex(0x72000000)
        const textId = hex(0x73000000)
        const block = (id, content, props = {}) => ({ id, content, children: [], created: 1, modified: 1, props })
        q.forceForest((forest) => {
          const day = forest.find((row) => row.id === journalId)
          if (!day) throw new Error('今日 journal 不在活动森林中')
          day.children = [block(mirrorId, []), block(textId, [{ t: 'text', v: '123' }])]
          forest.push(block(targetId, [{ t: 'text', v: '日志' }], { _aliases: ['日志'], _lists: ['page'] }))
          // The mirror inserted below contributes one source.
          for (let i = 1; i < refs; i++) {
            forest.push(block(hex(0x74000000 + i), [
              { t: 'text', v: `反链来源 ${i} ` },
              { id: hex(0x75000000 + i), t: 'ref', to: targetId, label: '日志' },
            ]))
          }
          for (let i = 0; i < fillers; i++) {
            forest.push(block(hex(0x76000000 + i), [{ t: 'text', v: `填充块 ${i}` }]))
          }
        })
        return { journalId, targetId, mirrorId, textId }
      }, { fillerCount, backlinkCount })

      await page.evaluate(({ host, target }) => window.__qua.invoke('core.embed/insert', {
        blockId: host, targetId: target, view: 'mirror',
      }), { host: fixture.mirrorId, target: fixture.targetId })
      await page.waitForFunction(({ mirror, text }) =>
        document.querySelector(`.blk[data-block-id="${mirror}"][data-embed="1"]`) &&
        document.querySelector(`.blk[data-block-id="${text}"] > .blk-flow > .tx`)?.textContent === '123',
      { mirror: fixture.mirrorId, text: fixture.textId })
      await page.evaluate((id) => window.__qua.focusBlock(id, 3), fixture.textId)

      const before = await page.evaluate((target) => {
        const forest = window.__qua.__editor.store.blocks
        const blocks = []
        const walk = (rows) => {
          for (const block of rows) {
            blocks.push(block)
            walk(block.children)
          }
        }
        walk(forest)
        const serialized = JSON.stringify(forest)
        const encoder = new TextEncoder()
        const start = performance.now()
        const rects = [...document.querySelectorAll('#editor .blk')].map((el) => {
          const r = el.getBoundingClientRect()
          return [r.x, r.y, r.width, r.height]
        })
        const domGeometryMs = performance.now() - start
        return {
          workspaceBlocks: blocks.length,
          backlinks: blocks.reduce((n, b) => n + b.content.filter((r) => r.t === 'ref' && r.to === target).length, 0),
          modelJsonBytes: encoder.encode(serialized).byteLength,
          domRowsMeasured: rects.length,
          domGeometryMs,
        }
      }, fixture.targetId)
      assert.equal(before.backlinks, backlinkCount, '日志页合成反链数不符')

      await page.evaluate(() => {
        const stringify = JSON.stringify
        const encoder = new TextEncoder()
        const events = ['keydown', 'beforeinput', 'input', 'keyup']
        let current
        const track = (e) => { current = e }
        for (const type of events) window.addEventListener(type, track, true)
        const encoded = []
        window.__structFields = window.__qua.__editor.store.index.cacheProbe.fieldBuilds
        JSON.stringify = function (...args) {
          const text = stringify.apply(this, args)
          if (text && current?.eventPhase) encoded.push(text)
          return text
        }
        window.__endStructMeasure = () => {
          JSON.stringify = stringify
          for (const type of events) window.removeEventListener(type, track, true)
          return {
            bytes: encoded.reduce((n, text) => n + encoder.encode(text).byteLength, 0),
            fieldBuilds: window.__qua.__editor.store.index.cacheProbe.fieldBuilds - window.__structFields,
          }
        }
      })
      const timings = []
      for (let i = 0; i < 24; i++) {
        const start = performance.now()
        await page.keyboard.press('Enter')
        await page.keyboard.press('Backspace')
        timings.push(performance.now() - start)
      }
      const costs = await page.evaluate(() => window.__endStructMeasure())
      assert.ok(costs.bytes > 0)
      assert.equal(costs.fieldBuilds, 0, '普通回车和退格不应失效字段表')
      serialized.push(costs.bytes)
      const caret = await page.evaluate((id) => {
        const selection = window.__qua.snapshot().selection
        const row = document.querySelector(`#editor .blk[data-block-id="${id}"] > .blk-flow > .tx`)
        return {
          blockId: selection.aBlock,
          offset: selection.aOff,
          text: row?.textContent ?? '',
          childCount: window.__qua.__editor.store.find(id)?.children.length ?? -1,
        }
      }, fixture.textId)
      assert.equal(caret.blockId, fixture.textId, '合并后焦点应回到 123')
      assert.equal(caret.offset, 3, '合并后光标应在 123 末尾')
      assert.equal(caret.text, '123')
      assert.equal(caret.childCount, 0)
      if (fillerCount === baseFillerCounts[0]) await checkDeleteAndClick(page, fixture)
      assert.deepEqual(errors, [], '页面不应产生 console/page errors')
      console.log(JSON.stringify({
        fillerBlocks: fillerCount,
        mode,
        ...before,
        costs,
        keyPairMs: { min: Math.min(...timings), p50: percentile(timings, 0.5), p95: percentile(timings, 0.95), max: Math.max(...timings) },
        caret,
      }))
    } finally {
      await ctx.close()
    }
  }
  assert.equal(serialized[0], serialized[1], '两档库在同一按键序列中的序列化字节应相同')
} finally {
  await browser.close()
  server?.close()
}
