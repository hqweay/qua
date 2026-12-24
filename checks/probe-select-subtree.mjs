/**
 * 选中一块＝选中它和下面看得见的全部子块（真鼠标、真键盘、构建产物 dist）。
 * 逐个入口验：划字、左侧空白拖选、Shift＋点击、Esc 后 ⇧↑/⇧↓、展开折叠、删除与撤销。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-select-subtree.mjs
 */
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
const NAMES = { a: '上面那一行', p: '父块的文字', x: '第一个子块', g: '孙子那一行', y: '第二个子块', b: '下面那一行' }
let failed = 0

const check = async (name, fn) => {
  const { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(4000)
  try {
    const ids = await page.evaluate((n) => {
      const ed = window.__qua.__editor
      const add = (after, text) => ed.insert.insertBlockAfter(after, text)
      const a = add(ed.doc.roots[0].id, n.a)
      const p = add(a, n.p)
      const x = add(p, n.x)
      ed.struct.indent(x)
      const g = add(x, n.g)
      ed.struct.indent(g)
      const y = add(g, n.y)
      ed.struct.outdent(y)
      const b = add(y, n.b)
      ed.struct.outdent(b)
      return { a, p, x, g, y, b }
    }, NAMES)
    await page.waitForTimeout(400)
    const row = (k) => page.locator(`#editor .blk[data-block-id="${ids[k]}"]`).first()
    /** 屏上真正有底色的行 */
    const lit = async () => {
      await page.waitForTimeout(150)
      return page.evaluate((ids) => Object.entries(ids).filter(([, id]) => {
        const e = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
        if (!e) return false
        const s = getComputedStyle(e, '::after')
        return s.content !== 'none' && s.backgroundColor !== 'rgba(0, 0, 0, 0)'
      }).map(([k]) => k).join(''), ids)
    }
    const want = async (expected, what) => {
      const got = await lit()
      assert(got === expected, `${what}：该亮 ${[...expected].map((k) => NAMES[k])}，实际 ${[...got].map((k) => NAMES[k])}`)
    }
    const drag = async (from, to, where) => {
      const at = async (k) => {
        const r = await (where === 'text' ? row(k).locator('.tx') : row(k)).boundingBox()
        return { x: r.x + 6, y: r.y + r.height / 2 }
      }
      const s = await at(from), e = await at(to)
      await page.mouse.move(s.x, s.y)
      await page.mouse.down()
      await page.mouse.move(e.x + 14, e.y, { steps: 8 })
      await page.mouse.up()
    }
    await fn({ page, ids, row, want, drag })
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}

await Promise.all([
  check('从父块往下划字，只划到第一个子块', async ({ want, drag }) => {
    await drag('p', 'x', 'text')
    await want('pxgy', '划字')
  }),
  check('从子块往上划到父块', async ({ want, drag }) => {
    await drag('x', 'p', 'text')
    await want('pxgy', '往上划')
  }),
  check('从左侧空白往下拖选', async ({ want, drag }) => {
    await drag('p', 'x', 'gutter')
    await want('pxgy', '拖选')
  }),
  check('Esc 选中父块，⇧↓ 伸、⇧↑ 缩，每一下都有变化', async ({ page, row, want }) => {
    await row('p').locator('.tx').click()
    await page.keyboard.press('Escape')
    await want('pxgy', 'Esc')
    await page.keyboard.press('Shift+ArrowDown')
    await want('pxgyb', '⇧↓')
    await page.keyboard.press('Shift+ArrowUp')
    await want('pxgy', '⇧↑ 缩回')
    await page.keyboard.press('Shift+ArrowUp')
    await want('apxgy', '⇧↑ 往上长')
  }),
  check('选中一块后 Shift＋点父块', async ({ page, row, want }) => {
    await row('a').locator('.tx').click()
    await page.keyboard.press('Escape')
    const r = await row('p').locator('.tx').boundingBox()
    await page.keyboard.down('Shift')
    await page.mouse.click(r.x + 6, r.y + r.height / 2)
    await page.keyboard.up('Shift')
    await want('apxgy', 'Shift＋点击')
  }),
  check('选着收起的父块，展开后子块也是选中的', async ({ page, ids, want }) => {
    await page.evaluate((id) => window.__qua.__editor.toggleCollapse(id), ids.p)
    await page.waitForTimeout(200)
    await page.evaluate((id) => window.__qua.__editor.bsel.selectIds([id]), ids.p)
    await want('p', '收起时')
    await page.evaluate((id) => window.__qua.__editor.toggleCollapse(id), ids.p)
    await want('pxgy', '展开后')
  }),
  check('改类型只改选过的那一行，不波及跟着亮的子块；删除带走整棵，撤销一次全回来', async ({ page, ids, row, want }) => {
    await row('p').locator('.tx').click()
    await page.keyboard.press('Escape')
    await want('pxgy', 'Esc')
    const rows = await page.evaluate(() => window.__qua.__editor.bsel.selectedRowIds())
    assert(rows.length === 1 && rows[0] === ids.p, `逐行写该只写父块，实际 ${rows.length} 行`)
    await page.keyboard.press('Delete')
    await page.waitForTimeout(250)
    const live = () => page.evaluate((ids) => Object.entries(ids).filter(([, id]) => document.querySelector(`#editor .blk[data-block-id="${id}"]`)).map(([k]) => k).join(''), ids)
    assert((await live()) === 'ab', `删完该剩两行，实际 ${await live()}`)
    await page.keyboard.press('Control+z')
    await page.waitForTimeout(300)
    assert((await live()) === 'apxgyb', `撤销后 ${await live()}`)
  }),
])

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
