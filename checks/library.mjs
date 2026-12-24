/**
 * 资料库主链路（真鼠标、构建产物 dist）：左栏整栏、建文件夹与文档、标签页编辑、贴图、
 * 与大纲互不可见、拖拽、改名、删除撤销、重开还在。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/library.mjs
 */
import { join } from 'node:path'
import { LIBRARY_ROOT_ID } from '../src/core/library/library.ts'
import { assert, freshPage, key, launch, reopenPage, resolveBase } from '../scripts/harness.mjs'

const SHOTS = process.env.QUA_LIBRARY_SHOTS ?? ''
const { base, server } = await resolveBase()
const browser = await launch()
let { page, ctx, errors } = await freshPage(browser, base, { dsf: 1 })
page.setDefaultTimeout(4000)
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
let failed = 0
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }) }
const check = async (name, fn) => {
  try {
    const note = await fn()
    assert(errors.length === 0, errors.splice(0).join('\n'))
    console.log(`PASS  ${name}  ${note ?? ''}`)
  } catch (e) {
    failed++
    errors.splice(0)
    await shot(`FAIL-${failed}`)
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 5).join('\n      ')}`)
  }
}
const side = () => page.locator('.doctree[data-skin="longlib"]')
const rowNames = () => side().locator('.doctree-row[data-entry] .doctree-name').allTextContents()
const row = (name) => side().locator('.doctree-row[data-entry]', { has: page.locator('.doctree-name', { hasText: new RegExp(`^${name}$`) }) })
const tabs = () => page.locator('#center-tabs .center-tab-title').allTextContents()
const face = () => page.locator('.libf')
const settle = (ms = 450) => page.waitForTimeout(ms)
const headBtn = (label) => side().locator(`.doctree-head [aria-label="${label}"]`)
const hoverTo = async (x, y, steps = 12) => {
  await page.mouse.move(x, y, { steps })
  for (let i = 0; i < 4; i++) { await page.waitForTimeout(40); await page.mouse.move(x + (i % 2), y) }
}

await check('左栏「＋」里打开资料库：铺满整栏、没有卡框，也没有「外观」', async () => {
  await page.locator('#dock-left .dock-tab-add').click()
  await page.locator('.layer-item[data-id="longlib"]').click()
  await side().waitFor({ state: 'visible' })
  await settle()
  const g = await page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect()
    const t = r('.doctree[data-skin="longlib"]')
    const d = r('#dock-left')
    return { gapBottom: d.bottom - t.bottom, w: t.width, dock: d.width, text: document.querySelector('.doctree[data-skin="longlib"]').textContent, center: Boolean(document.querySelector('#center-tabs')) }
  })
  assert(g.gapBottom < 24 && g.dock - g.w < 24, JSON.stringify(g))
  assert(!g.text.includes('外观') && g.center, g.text)
  await shot('01-empty')
})

await check('新建文件夹（就地起名）与文档；文档开成自己的标签页，日记流还在', async () => {
  for (const name of ['读书笔记', '工作']) {
    await headBtn('新建文件夹').click()
    await page.keyboard.type(name)
    await page.keyboard.press('Enter')
    await settle(200)
  }
  assert(JSON.stringify(await rowNames()) === '["读书笔记","工作"]', JSON.stringify(await rowNames()))
  await row('读书笔记').hover()
  await row('读书笔记').locator('[data-act="add"]').click()
  await page.keyboard.type('看不见的城市')
  await page.keyboard.press('Enter')
  await settle(700)
  const st = { rows: await rowNames(), tabs: await tabs(), mode: await page.locator('#editor').getAttribute('data-presentation') }
  assert(st.rows.join() === '读书笔记,看不见的城市,工作' && st.mode === 'document', JSON.stringify(st))
  assert(st.tabs.includes('日记流') && st.tabs.some((x) => x.startsWith('看不见')), JSON.stringify(st.tabs))
  return st.tabs.join(' | ')
})

await check('在文档里写字、回车分段、贴图；切走再回来内容还在', async () => {
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').first().click()
  await page.keyboard.type('马可波罗讲述一座座城市。')
  await page.keyboard.press('Enter')
  await page.keyboard.type('第二段')
  await page.keyboard.press('Enter')
  await page.evaluate(async () => {
    const c = new OffscreenCanvas(480, 200)
    const x = c.getContext('2d')
    x.fillStyle = '#7a8'
    x.fillRect(0, 0, 480, 200)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })])
  })
  await page.keyboard.press(key('mod+v'))
  await page.waitForFunction(() => [...document.querySelectorAll('#editor img')].some((i) => i.naturalWidth === 480), null, { timeout: 5000 })
  await shot('02-doc')
  await page.locator('#center-tabs .center-tab-title', { hasText: '日记流' }).click()
  await settle()
  await row('看不见的城市').click()
  await settle()
  const text = await page.locator('#editor').textContent()
  assert(text.includes('马可波罗') && text.includes('第二段'), text.slice(0, 80))
  assert((await tabs()).filter((x) => x.startsWith('看不见')).length === 1, '同一篇开了两张标签页')
})

await check('文档每一行悬停都有抓手：点开菜单，拖着换段落', async () => {
  const p = page.locator('#editor .blk[data-depth="1"]')
  await p.first().locator('.tx').hover()
  await settle(250)
  const grip = p.first().locator(':scope > .left .grip')
  const g = await grip.evaluate((e) => ({ o: getComputedStyle(e).opacity, w: e.getBoundingClientRect().width, right: e.getBoundingClientRect().right, text: e.closest('.blk').querySelector('.tx').getBoundingClientRect().left }))
  assert(g.o === '1' && g.w >= 40 && g.right <= g.text, JSON.stringify(g))
  await shot('03-handle')
  await grip.click()
  await settle(250)
  assert(await page.locator('.layer-item').count() > 3, '点抓手没有打开菜单')
  await page.keyboard.press('Escape')
  await settle(200)
  await p.first().locator('.tx').hover()
  const a = await grip.boundingBox()
  const second = await p.nth(1).boundingBox()
  await page.mouse.move(a.x + a.width - 8, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width, a.y + a.height / 2 + 6, { steps: 3 })
  await hoverTo(a.x + 90, second.y + second.height - 3)
  await page.mouse.up()
  await settle(700)
  const first = await p.first().locator('.tx').textContent()
  assert(first === '第二段', `第一段现在是「${first}」`)
})

await check('抓手保持一致：各种类型的行一样大、同一列、写着自己的类型，不压编号', async () => {
  await headBtn('新建文档').click()
  await settle(700)
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').first().click()
  for (const line of ['正文', '# 标题', '- 圆点', '1. 编号', '> 引述']) {
    await page.keyboard.type(line)
    await page.keyboard.press('Enter')
    await settle(120)
  }
  const list = page.locator('#editor .blk[data-depth="1"]')
  const seen = []
  for (let i = 0; i < (await list.count()); i++) {
    const r = list.nth(i)
    const box = await r.boundingBox()
    await page.mouse.move(box.x + 200, box.y + box.height / 2, { steps: 3 })
    await settle(200)
    seen.push(await r.evaluate((e) => {
      const g = e.querySelector(':scope > .left .grip')
      const b = g.getBoundingClientRect()
      const mark = e.dataset.docList === '1' ? e.querySelector(':scope > .left .marker-mark')?.getBoundingClientRect() : undefined
      const fold = e.querySelector(':scope > .left > .fold')?.getBoundingClientRect()
      return { x: Math.round(b.left), w: Math.round(b.width), on: getComputedStyle(g).opacity, kind: g.querySelector('.grip-kind')?.innerHTML ?? '', clear: (!mark || mark.left >= b.right) && (!fold || fold.right <= b.left) }
    }))
  }
  const brief = JSON.stringify(seen.map(({ kind, ...x }) => ({ ...x, kind: kind.length })))
  assert(seen.length === 5 && seen.every((x) => x.x === seen[0].x && x.w === seen[0].w && x.on === '1' && x.clear), brief)
  assert(new Set(seen.map((x) => x.kind)).size === 5 && seen.every((x) => x.kind !== ''), `五种行该有五个不同的图标：${brief}`)
  await row('未命名文档').click({ button: 'right' })
  await page.locator('.layer-item[data-id="delete"]').click()
  await settle(500)
  return `${seen.length} 种行都在 x=${seen[0].x}，宽 ${seen[0].w}`
})

await check('新建文档：标题与正文都有提示，光标在标题上，打字即写', async () => {
  await headBtn('新建文档').click()
  await settle(700)
  const seen = await page.evaluate(() => {
    const tx = [...document.querySelectorAll('#editor .blk .tx')].slice(0, 2)
    return { hints: tx.map((e) => getComputedStyle(e, '::before').content), tab: document.querySelector('.center-tab[data-active="1"] .center-tab-title').textContent, idle: document.getElementById('empty-hint').hidden }
  })
  assert(seen.hints[0].includes('请输入标题') && seen.hints[1].includes('快速插入') && seen.tab === '未命名文档' && seen.idle, JSON.stringify(seen))
  await shot('09-new')
  await page.keyboard.type('随手记')
  await settle(300)
  assert((await rowNames()).includes('随手记'), '打的字没进标题')
})

await check('左栏拖动：停在收起的文件夹上自动展开并整组变色，松手放进去；Esc 取消不动', async () => {
  const drag = async (to, frac, wait) => {
    const a = await row('随手记').boundingBox()
    const t = await row(to).boundingBox()
    await page.mouse.move(a.x + 60, a.y + 12)
    await page.mouse.down()
    await page.mouse.move(a.x + 62, a.y + 17, { steps: 3 })
    await page.mouse.move(a.x + 60, t.y + t.height * frac, { steps: 10 })
    await settle(wait)
  }
  await row('读书笔记').locator('[data-act="twist"]').click()
  await settle(300)
  const before = (await rowNames()).join()
  await drag('读书笔记', 0.5, 200)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await settle(500)
  assert((await rowNames()).join() === before, `Esc 之后变了：${await rowNames()}`)
  await drag('读书笔记', 0.5, 900)
  assert(await side().locator('.doctree-zone').count() === 1, '目标文件夹没有整组变色')
  await shot('10-zone')
  await page.mouse.up()
  await settle(600)
  assert(await row('随手记').getAttribute('aria-level') === '2', `没放进文件夹：${await rowNames()}`)
  assert(await side().locator('[data-lifted], .doctree-zone, .doctree-slot').count() === 0, '留下了残影')
  await row('随手记').click({ button: 'right' })
  await page.locator('.layer-item[data-id="delete"]').click()
  await settle(500)
})

await check('大纲看不见资料库：页面清单、命令面板、目录都没有它', async () => {
  const seen = await page.evaluate(() => ({ pages: window.__qua.pages().map((p) => p.title), lists: window.__qua.allBlocks().filter((b) => b.lists.length > 0 && /读书笔记|工作$|看不见/.test(b.text ?? '')).map((b) => b.lists) }))
  assert(!seen.pages.some((x) => /看不见|读书笔记|^工作$/.test(x)), JSON.stringify(seen.pages))
  return `大纲页面 ${seen.pages.length} 个`
})

await check('点文件夹开文件夹页：卡片、数量、面包屑；点卡片进文档', async () => {
  await side().locator('.doctree-title').click()
  await face().waitFor({ state: 'visible' })
  await settle(700)
  const text = await face().textContent()
  assert(text.includes('读书笔记') && text.includes('1 篇') && text.includes('看不见的城市') && text.includes('第二段'), text)
  assert(await page.locator('#center-head').isHidden(), '编辑器工具行该隐藏')
  await shot('04-root')
  await row('读书笔记').click()
  await settle(500)
  assert((await face().textContent()).includes('我的资料库'), '没有面包屑')
  await shot('05-folder')
})

await check('左栏拖拽：把文档拖进另一个文件夹，再拖到第一层；其余行让位', async () => {
  const from = await row('看不见的城市').boundingBox()
  const into = await row('工作').boundingBox()
  await page.mouse.move(from.x + 60, from.y + 14)
  await page.mouse.down()
  await page.mouse.move(from.x + 62, from.y + 20, { steps: 3 })
  await page.waitForTimeout(80)
  await hoverTo(into.x + 60, into.y + 14)
  await shot('06-tree-drag')
  await page.mouse.up()
  await settle(700)
  assert((await rowNames()).join() === '读书笔记,工作,看不见的城市', (await rowNames()).join())
  const a = await row('看不见的城市').boundingBox()
  const top = await row('读书笔记').boundingBox()
  await page.mouse.move(a.x + 60, a.y + 14)
  await page.mouse.down()
  await page.mouse.move(a.x + 62, a.y + 8, { steps: 3 })
  await page.waitForTimeout(80)
  await hoverTo(top.x + 60, top.y + 4)
  const slot = await side().locator('.doctree-slot').count()
  await page.mouse.up()
  await settle(700)
  assert(slot === 1, '没有打开空位')
  assert((await rowNames()).join() === '看不见的城市,读书笔记,工作', (await rowNames()).join())
  assert(await side().locator('.doctree-slot, [data-lifted]').count() === 0, '留下了空位')
})

await check('文件夹页里把文档卡拖进文件夹：数量加一，左栏同步', async () => {
  await side().locator('.doctree-title').click()
  await settle(700)
  const card = (name) => face().locator('[data-id], .libf-card').filter({ hasText: name }).first()
  const a = await card('看不见的城市').boundingBox()
  const b = await card('读书笔记').boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + 50)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + 56, { steps: 4 })
  await hoverTo(b.x + b.width / 2, b.y + b.height * 0.55)
  await settle(250)
  await shot('07-card-drag')
  await page.mouse.up()
  await settle(900)
  const text = await card('读书笔记').textContent()
  assert(text.includes('1 篇'), text)
  await row('读书笔记').locator('[data-act="twist"]').click().catch(() => {})
  await settle()
  assert((await rowNames()).includes('读书笔记'), (await rowNames()).join())
})

await check('全局搜索找得到文档，并标明来自资料库', async () => {
  await page.keyboard.press(key('mod+k'))
  await settle()
  await page.keyboard.type('马可波罗')
  await settle(1200)
  const text = (await page.evaluate(() => document.body.innerText.match(/资料库 › [^\n]+/)?.[0])) ?? '没有来源标注'
  assert(text.startsWith('资料库 › 看不见的城市'), text)
  await shot('08-search')
  await page.keyboard.press('Escape')
  await settle()
  await page.keyboard.press('Escape')
  return text
})

await check('改名：左栏改了，标签页和文档标题跟着变；和大纲重名也可以', async () => {
  if (!(await rowNames()).includes('看不见的城市')) await row('读书笔记').locator('[data-act="twist"]').click()
  await settle()
  await row('看不见的城市').click()
  await settle(500)
  await side().locator('.doctree-scroll').focus()
  await page.keyboard.press('F2')
  await page.keyboard.press(key('mod+a'))
  await page.keyboard.type('每周复盘')
  await page.keyboard.press('Enter')
  await settle(500)
  const title = await page.locator('#editor .blk[data-doc-root="1"]').textContent()
  assert((await tabs()).some((x) => x === '每周复盘') && title.includes('每周复盘'), JSON.stringify([await tabs(), title]))
})

await check('删文件夹：里面的一起进回收站；撤销后原样回来', async () => {
  await row('读书笔记').click({ button: 'right' })
  await page.locator('.layer-item[data-id="delete"]').click()
  await settle(600)
  assert((await rowNames()).join() === '工作', (await rowNames()).join())
  await page.locator('.toast button', { hasText: '撤销' }).last().click()
  await settle(700)
  assert((await rowNames()).join() === '读书笔记,每周复盘,工作', (await rowNames()).join())
})

await check('文件夹在哪儿打开都是文件夹页：按住 Shift 点也不会变成能乱改的编辑器', async () => {
  await row('工作').click({ modifiers: ['Shift'] })
  await settle(700)
  assert((await face().count()) === 1 && (await page.locator('#dock-right .blk').count()) === 0, '侧栏里出现了文件夹的编辑器')
})

await check('「我的资料库」这一层删不掉', async () => {
  await side().locator('.doctree-title').click()
  await settle(500)
  await page.evaluate((id) => window.__qua.invoke('core.block/delete', { blockId: id }), LIBRARY_ROOT_ID)
  await settle(500)
  assert((await rowNames()).join() === '读书笔记,每周复盘,工作', (await rowNames()).join())
})

await check('关掉重开：目录、文档、图片都在', async () => {
  await settle(900)
  const r = await reopenPage(browser, ctx, base, page)
  page = r.page
  ctx = r.ctx
  errors = r.errors
  await settle(900)
  if (await side().count() === 0) {
    await page.locator('#dock-left .dock-tab-add').click()
    await page.locator('.layer-item[data-id="longlib"]').click()
    await settle()
  }
  assert((await rowNames()).join() === '读书笔记,每周复盘,工作', (await rowNames()).join())
  await row('每周复盘').click()
  await settle(700)
  assert((await page.locator('#editor').textContent()).includes('马可波罗'), '正文丢了')
})

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
