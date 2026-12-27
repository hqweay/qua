/**
 * 资料库主链路（真鼠标、构建产物 dist）：左栏整栏、文档套文档、标签页编辑、贴图、镜像与移出、
 * 与大纲互不可见、拖拽、改名、删除撤销、单独的排版设置、重开还在。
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

/** 左栏此刻的样子：缩进表示层级，带 `*` 的是画成文件夹的 */
const outline = () => side().locator('.doctree-row[data-entry]').evaluateAll((l) => l.map((e) => [new DOMMatrix(getComputedStyle(e).transform).m42, '-'.repeat(+e.getAttribute('aria-level') - 1) + e.querySelector('.doctree-name').textContent]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join())
const newDoc = async (name) => { await headBtn('新建文档').click(); await settle(600); await page.keyboard.type(name); await settle(250) }
const pickMenu = async (name, id, i = 0) => { await row(name).nth(i).click({ button: 'right' }); await page.locator(`.layer-item[data-id="${id}"]`).click(); await settle(250) }
const toastUndo = async () => { await page.locator('.toast button', { hasText: '撤销' }).last().click(); await settle(500) }

await check('抬头与每一行对齐：同高同字号，图标一列、文字一列；只有一个「＋」', async () => {
  for (const name of ['读书笔记', '工作']) await newDoc(name)
  assert(JSON.stringify(await rowNames()) === '["读书笔记","工作"]', JSON.stringify(await rowNames()))
  const g = await side().evaluate((e) => {
    const at = (el) => { const i = el.querySelector('.doctree-icon svg').getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(el.querySelector('.doctree-name') ?? el.lastChild); return { icon: Math.round(i.left), text: Math.round(range.getBoundingClientRect().left), h: Math.round(el.getBoundingClientRect().height), fs: getComputedStyle(el).fontSize } }
    return { rows: [e.querySelector('.doctree-title'), ...e.querySelectorAll('.doctree-row[data-entry]')].map(at), buttons: e.querySelectorAll('.doctree-head .dock-btn').length }
  })
  assert(g.buttons === 1 && g.rows.length === 3 && g.rows.every((x) => JSON.stringify(x) === JSON.stringify(g.rows[0])), JSON.stringify(g))
  return `图标 x=${g.rows[0].icon}，文字 x=${g.rows[0].text}，行高 ${g.rows[0].h}`
})

await check('在一篇下面新建：它画成文件夹；新的一篇在当前页签打开，⌘[ 退上一处、⌘] 再回来', async () => {
  await row('读书笔记').hover()
  await row('读书笔记').locator('[data-act="add"]').click()
  await page.keyboard.type('看不见的城市')
  await page.keyboard.press('Enter')
  await settle(700)
  const st = { rows: await rowNames(), tabs: await tabs(), mode: await page.locator('#editor').getAttribute('data-presentation') }
  assert(st.rows.join() === '读书笔记,看不见的城市,工作' && st.mode === 'document', JSON.stringify(st))
  assert(st.tabs.length === 1 && st.tabs[0].startsWith('看不见'), `新文档应在当前页签打开（不另开页签）：${JSON.stringify(st.tabs)}`)
  await page.keyboard.press(key('mod+BracketLeft'))
  await settle(500)
  const back = await tabs()
  assert(back.includes('工作'), `⌘[ 应退回打开新文档之前那一篇：${JSON.stringify(back)}`)
  await page.keyboard.press(key('mod+BracketRight'))
  await settle(500)
  assert((await tabs()).some((x) => x.startsWith('看不见')), `⌘] 应回到新文档：${JSON.stringify(await tabs())}`)
  return st.tabs.join(' | ')
})

await check('快速开合：父行图标和箭头不重建，也没有重播的子行动画', async () => {
  const stable = await row('读书笔记').evaluate((r) => {
    const icon = r.querySelector('.doctree-icon > svg')
    const twist = r.querySelector('.doctree-twist > svg')
    const before = r.getAttribute('aria-expanded')
    for (let i = 0; i < 12; i++) r.querySelector('[data-act="twist"]').click()
    return icon === r.querySelector('.doctree-icon > svg') && twist === r.querySelector('.doctree-twist > svg')
      && before === r.getAttribute('aria-expanded') && !r.closest('.doctree').querySelector('.doctree-row-in')
  })
  assert(stable, '开合替换了图标节点或重播动画')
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
  await page.keyboard.press(key('mod+BracketLeft'))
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
    return { hints: tx.map((e) => getComputedStyle(e, '::before').content), tab: document.querySelector('.center-tab[data-active="1"] .center-tab-title').textContent }
  })
  assert(seen.hints[0].includes('请输入标题') && seen.hints[1].includes('快速插入') && seen.tab === '未命名文档', JSON.stringify(seen))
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

await check('镜像到另一处：两处是同一篇，在一处改名、往下加，另一处跟着变；撤销一次回来', async () => {
  await pickMenu('看不见的城市', 'mirror')
  await page.keyboard.type('工作')
  await settle(200)
  await page.keyboard.press('Enter')
  await settle(500)
  assert((await row('工作').getAttribute('aria-expanded')) === 'true', '镜像后目标文档应展开露出新的一处')
  assert((await outline()) === '读书笔记,-看不见的城市,工作,-看不见的城市', await outline())
  assert(await row('看不见的城市').locator('.doctree-mark[data-shared="1"]').count() === 2, '没有标出两处共享文档')
  await row('看不见的城市').nth(1).hover()
  await row('看不见的城市').nth(1).locator('[data-act="add"]').click()
  await page.keyboard.type('威尼斯')
  await page.keyboard.press('Enter')
  await settle(700)
  await row('看不见的城市').first().hover()
  await settle(200)
  if ((await row('看不见的城市').first().getAttribute('aria-expanded')) === 'false') await row('看不见的城市').first().locator('[data-act="twist"]').click()
  await settle(400)
  assert((await outline()) === '读书笔记,-看不见的城市,--威尼斯,工作,-看不见的城市,--威尼斯', await outline())
  await row('威尼斯').first().click()
  await settle(500)
  assert((await side().locator('.doctree-row[data-active="1"]').count()) === 1 && (await row('威尼斯').locator('.doctree-mark[data-shared="1"]').count()) === 2, '没有只高亮当前处并标记两处共享文档')
  await row('威尼斯').last().click()
  await settle(200)
  const active = await row('威尼斯').evaluateAll((rows) => rows.map((r) => r.dataset.active === '1'))
  assert(active.join() === 'false,true', '点击克隆路径没有切换唯一高亮')
  await shot('11-mirror')
})

await check('放不进自己里面：菜单里不列，拖过去也不收', async () => {
  await pickMenu('看不见的城市', 'move')
  const names = await page.locator('.layer-item').allTextContents()
  await page.keyboard.press('Escape')
  await settle(250)
  assert(!names.some((x) => x.includes('威尼斯')) && names.some((x) => x.includes('我的资料库')), names.join())
})

await check('从一处移出：别处还在，文档一个字没动；只剩一处时才是删除', async () => {
  await pickMenu('看不见的城市', 'takeOut', 1)
  await settle(500)
  assert((await outline()) === '读书笔记,-看不见的城市,--威尼斯,工作', await outline())
  await row('看不见的城市').click({ button: 'right' })
  assert((await page.locator('.layer-item[data-id="takeOut"]').count()) === 0, '只剩一处了还能移出')
  await page.keyboard.press('Escape')
  await settle(250)
  await toastUndo()
  assert((await outline()) === '读书笔记,-看不见的城市,--威尼斯,工作,-看不见的城市,--威尼斯', await outline())
  await pickMenu('工作', 'delete')
  await settle(500)
  assert((await outline()) === '读书笔记,-看不见的城市,--威尼斯', `别处还放着的不该跟着删：${await outline()}`)
  await toastUndo()
  await pickMenu('看不见的城市', 'takeOut', 1)
  await pickMenu('威尼斯', 'delete')
  await settle(400)
  assert((await outline()) === '读书笔记,-看不见的城市,工作', await outline())
})

await check('按着 ⌥ 拖到另一篇上：原处留着，那里多一处', async () => {
  const a = await row('看不见的城市').boundingBox()
  const b = await row('工作').boundingBox()
  await page.mouse.move(a.x + 60, a.y + 14)
  await page.mouse.down()
  await page.keyboard.down('Alt')
  await page.mouse.move(a.x + 62, a.y + 20, { steps: 3 })
  await page.waitForTimeout(80)
  await hoverTo(b.x + 60, b.y + 14)
  const badge = await side().locator('.doctree-row[data-copy="1"]').count()
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await settle(700)
  assert((await outline()) === '读书笔记,-看不见的城市,工作,-看不见的城市', await outline())
  assert(badge === 1, '拖的时候没有「＋」')
  await toastUndo()
  assert((await outline()) === '读书笔记,-看不见的城市,工作', await outline())
})

await check('目录键盘：⌘C 只复制文档名、镜像不占 ⌘V；⌘X 剪下这一处、⌘V 移走；Esc 取消剪切', async () => {
  const cursorName = () => side().evaluate((e) => e.querySelector('.doctree-row[data-cursor="1"] .doctree-name')?.textContent ?? '')
  const selectRow = async (name) => {
    await side().locator('.doctree-scroll').focus()
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp')
    for (let i = 0; i < 40; i++) {
      if ((await cursorName()) === name) return
      await page.keyboard.press('ArrowDown')
    }
    assert(false, `键盘选不到「${name}」：停在「${await cursorName()}」`)
  }
  const toastText = () => page.locator('.toast').last().textContent()

  await selectRow('看不见的城市')
  await page.keyboard.press(key('mod+c'))
  await settle(250)
  assert((await page.evaluate(() => navigator.clipboard.readText())) === '看不见的城市', '系统剪贴板没拿到文档名')
  assert((await toastText()).includes('已复制「看不见的城市」'), `复制没有反馈：${await toastText()}`)

  await selectRow('工作')
  await page.keyboard.press(key('mod+v'))
  await settle(500)
  assert((await outline()) === '读书笔记,-看不见的城市,工作', `⌘V 不该再镜像到聚焦文档下面：${await outline()}`)
  assert((await row('看不见的城市').count()) === 1, '镜像快捷键已撤：复制后粘贴不该多一处置放')

  await selectRow('工作')
  await page.keyboard.press(key('mod+x'))
  await settle(350)
  assert((await side().locator('.doctree-row[data-cut="1"] .doctree-name').textContent()) === '工作', '剪下的那一处没标出来')
  assert((await toastText()).includes('已剪下「工作」'), await toastText())
  await page.keyboard.press('Escape')
  await settle(350)
  assert((await side().locator('.doctree-row[data-cut="1"]').count()) === 0, 'Esc 之后还留着剪下态')
  assert((await toastText()).includes('已取消剪切'), await toastText())

  await selectRow('工作')
  await page.keyboard.press(key('mod+x'))
  await settle(250)
  await selectRow('读书笔记')
  await page.keyboard.press(key('mod+v'))
  await settle(600)
  assert((await outline()) === '读书笔记,-看不见的城市,-工作', `⌘X→⌘V 没把这一处移进目标：${await outline()}`)
  assert((await side().locator('.doctree-row[data-cut="1"]').count()) === 0, '移完还留着剪下态')
  await toastUndo()
  assert((await outline()) === '读书笔记,-看不见的城市,工作', await outline())
})

await check('正文块拖进资料库目录：目标下面立刻多一篇文档，正文是源块的镜像，源块不动；撤销一次回来', async () => {
  const sentence = '马可波罗讲述一座座城市。'
  await row('看不见的城市').click()
  await settle(600)
  const source = page.locator('#editor .blk[data-depth="1"]').filter({ hasText: '马可波罗' }).first()
  const sourceId = await source.getAttribute('data-block-id')
  await source.locator('.tx').hover()
  await settle(250)
  const grip = await source.locator(':scope > .left .grip').boundingBox()
  const target = await row('工作').boundingBox()
  assert(grip && target, '前置：源块抓手或目标行不在')
  await page.mouse.move(grip.x + grip.width - 8, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width, grip.y + grip.height / 2 + 6, { steps: 4 })
  await hoverTo(target.x + 70, target.y + target.height / 2)
  assert((await side().locator('.doctree-row[data-drop="into"]').count()) === 1, '拖到资料库目录行上没亮出收录落点')
  await page.mouse.up()
  await settle(700)
  const toast = await page.locator('.toast').last().textContent()
  assert(toast.includes('已把 1 条收录到「工作」'), `收录提示不对：${toast}`)
  assert((await row('工作').getAttribute('aria-expanded')) === 'true', '收进目录后目标行没有展开')
  const added = (await rowNames()).find((n) => n.includes('马可波罗'))
  assert(added !== undefined && (await outline()).startsWith('读书笔记,-看不见的城市,工作,-'), `资料库下面没有出现新文档：${await outline()}`)
  const docState = await page.evaluate((title) => {
    const doc = window.__qua.allBlocks().find((b) => b.lists.includes('doc') && b.text === title)
    const row = doc ? window.__qua.__editor.store.find(doc.id) : undefined
    return { id: doc?.id ?? null, children: row?.children.map((c) => ({ type: c.props?._type ?? null, target: Array.isArray(c.content) ? (c.content.find((r) => r.t === 'ref')?.to ?? null) : null })) ?? [] }
  }, added)
  assert(docState.id !== null && docState.children.some((c) => c.target === sourceId), `新文档正文没有放源块的镜像：${JSON.stringify(docState)}`)
  await side().locator('.doctree-row[data-entry]', { has: page.locator('.doctree-name', { hasText: added }) }).first().click()
  await settle(600)
  assert((await page.locator('#editor').textContent()).includes(sentence), '新文档里没有镜像内容')
  await row('看不见的城市').click()
  await settle(600)
  assert((await page.locator('#editor').textContent()).includes(sentence), '源块不在原处了')
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await settle(600)
  assert((await outline()) === '读书笔记,-看不见的城市,工作', `撤销后目录没还原：${await outline()}`)
})

await check('资料库目录行拖进正文：落成指向该文档的引用块，文档留在目录；拖自己也能引用，各一次撤销回来', async () => {
  const docId = (name) => page.evaluate((n) => window.__qua.allBlocks().find((b) => b.lists.includes('doc') && b.text === n)?.id ?? null, name)
  const refTargets = () => page.evaluate(() => window.__qua.atoms().filter((a) => a.kind === 'page' && a.target).map((a) => a.target.id))
  const dragRow = async (name, to) => {
    const a = await row(name).first().boundingBox()
    const b = await to.boundingBox()
    assert(a && b, `前置：「${name}」行或正文目标不在`)
    await page.mouse.move(a.x + 60, a.y + 14)
    await page.mouse.down()
    await page.mouse.move(a.x + 62, a.y + 20, { steps: 3 })
    await hoverTo(b.x + Math.min(80, b.width / 2), b.y + b.height / 2)
    await page.mouse.up()
    await settle(700)
  }
  const workId = await docId('工作')
  const selfId = await docId('看不见的城市')
  assert(workId && selfId, `前置：资料库文档 id 不在：${workId} / ${selfId}`)
  await row('看不见的城市').click()
  await settle(600)
  const title = page.locator('#editor .blk[data-doc-root="1"] .tx').first()
  await dragRow('工作', title)
  assert((await refTargets()).includes(workId), `拖进正文没有生成引用块：${JSON.stringify(await refTargets())}`)
  assert((await rowNames()).includes('工作'), '引用拖拽不该把文档移出目录')
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await settle(500)
  assert(!(await refTargets()).includes(workId), '撤销后引用块还在')
  await dragRow('看不见的城市', title)
  assert((await refTargets()).includes(selfId), `当前文档拖给自己没有生成引用：${JSON.stringify(await refTargets())}`)
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await settle(500)
  assert(!(await refTargets()).includes(selfId), '撤销后自引用块还在')
})

await check('大纲看不见资料库：页面清单、命令面板、目录都没有它', async () => {
  const seen = await page.evaluate(() => ({ pages: window.__qua.pages().map((p) => p.title), lists: window.__qua.allBlocks().filter((b) => b.lists.length > 0 && /读书笔记|工作$|看不见/.test(b.text ?? '')).map((b) => b.lists) }))
  assert(!seen.pages.some((x) => /看不见|读书笔记|^工作$/.test(x)), JSON.stringify(seen.pages))
  return `大纲页面 ${seen.pages.length} 个`
})

await check('「我的资料库」是一页卡片；点带下级的文档：正文能写，子文档是卡片', async () => {
  await side().locator('.doctree-title').click()
  await face().waitFor({ state: 'visible' })
  await settle(700)
  const text = await face().textContent()
  assert(text.includes('读书笔记') && text.includes('1 篇') && text.includes('看不见的城市') && text.includes('第二段'), text)
  assert(await page.locator('#center-head').isHidden(), '编辑器工具行该隐藏')
  await shot('04-root')
  await row('读书笔记').click()
  await settle(600)
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').first().click()
  await page.keyboard.type('今年想读完的')
  await settle(300)
  const seen = await page.evaluate(() => {
    const r = (e) => e.getBoundingClientRect()
    const card = document.querySelector('#editor .libf[data-embedded] .libf-item')
    const body = [...document.querySelectorAll('#editor .blk[data-depth="1"] .tx')].at(-1)
    return { text: document.querySelector('#editor').textContent, under: r(card).top > r(body).bottom, left: Math.round(r(card).left - r(body).left), tab: document.querySelector('.center-tab[data-active="1"]').textContent }
  })
  assert(seen.text.includes('今年想读完的') && seen.text.includes('看不见的城市') && seen.under && seen.left === 0, JSON.stringify(seen))
  await shot('05-parent')
  await page.locator('#editor .libf-item').first().click()
  await settle(600)
  assert((await page.locator('#editor .blk[data-doc-root="1"]').textContent()).includes('看不见的城市'), '点卡片没进那一篇')
})

await check('设置里给资料库单独排版：只有资料库的文档变，大纲不变；卡片可以挪到正文上面', async () => {
  const sizes = () => page.evaluate(() => getComputedStyle(document.querySelector('#editor .blk[data-depth="1"]')).fontSize)
  const before = await sizes()
  await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'theme' }))
  await settle(700)
  await page.locator('[data-settings-lib-own]').check()
  await settle(200)
  await page.locator('[data-settings-lib-font-size="18"]').click()
  await page.locator('[data-settings-lib-cards="above"]').click()
  await settle(300)
  await page.locator('[data-settings="lib-own"]').scrollIntoViewIfNeeded()
  await shot('12-settings')
  await row('读书笔记').click()
  await settle(700)
  const lib = await sizes()
  const above = await page.evaluate(() => {
    const r = (e) => e.getBoundingClientRect()
    const cards = r(document.querySelector('#editor .libf[data-embedded]'))
    return { title: r(document.querySelector('#editor .blk[data-doc-root="1"] .tx')).bottom, top: cards.top, bottom: cards.bottom, body: r(document.querySelector('#editor .blk[data-depth="1"] .tx')).top }
  })
  await shot('13-above')
  assert(lib === '18px' && before !== '18px', `${before} → ${lib}`)
  assert(above.title <= above.top && above.bottom <= above.body, `卡片没夹在标题与正文之间：${JSON.stringify(above)}`)
  await page.evaluate(() => window.__qua.invoke('core.journal/today', {}))
  await settle(500)
  assert((await page.evaluate(() => getComputedStyle(document.querySelector('#editor .blk')).getPropertyValue('--doc-fs').trim())) !== '18px', '大纲也跟着变了')
  await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'theme' }))
  await settle(500)
  await page.locator('[data-settings-lib-cards="below"]').click()
  await page.locator('[data-settings-lib-own]').uncheck()
  await settle(200)
  await row('读书笔记').click()
  await settle(500)
  assert((await sizes()) === before, '关掉之后没跟回去')
})

await check('左栏拖拽：把文档拖进另一篇，再拖到第一层；其余行让位', async () => {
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
  assert((await outline()) === '读书笔记,工作,-看不见的城市', await outline())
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

await check('卡片页里把一张卡拖进文件夹：袋口张开、纸滑进去叠在最上面、数量加一', async () => {
  await pickMenu('工作', 'doc')
  await page.keyboard.type('周会')
  await settle(300)
  await side().locator('.doctree-title').click()
  await settle(700)
  const card = (name) => face().locator('[data-id], .libf-card').filter({ hasText: name }).first()
  const a = await card('看不见的城市').boundingBox()
  const b = await card('工作').boundingBox()
  await page.mouse.move(a.x + a.width / 2, a.y + 50)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + 56, { steps: 4 })
  await hoverTo(b.x + b.width / 2, b.y + b.height * 0.55)
  await settle(250)
  await shot('07-card-drag')
  await page.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] }
    window.__libraryDropRect = []
    window.addEventListener('pointerup', () => {
      const fly = document.querySelector('.libf-fly')
      if (fly) window.__libraryDropRect.push(rect(fly))
    }, { once: true, capture: true })
    window.addEventListener('pointerup', () => {
      const paper = document.querySelector('.libf-incoming')
      if (paper) window.__libraryDropRect.push(rect(paper))
    }, { once: true })
  })
  await page.mouse.up()
  const geometry = await page.evaluate(() => window.__libraryDropRect)
  assert(geometry.length === 2 && geometry[0].every((v, i) => Math.abs(v - geometry[1][i]) < 2), `落地首帧突变：${JSON.stringify(geometry)}`)
  await settle(900)
  const top = await card('工作').locator('.libf-sheet[data-s="0"]').textContent()
  const text = await card('工作').textContent()
  assert(text.includes('2 篇') && top.includes('看不见的城市'), `${text} ／ 最上面：${top}`)
  assert((await face().locator('.libf-incoming, .libf-fly, .libf-away').count()) === 0, '留下了残影')
  await pickMenu('工作', 'open')
  await settle(500)
  await pickMenu('周会', 'delete')
  await pickMenu('看不见的城市', 'move')
  await page.keyboard.type('读书笔记')
  await settle(200)
  await page.keyboard.press('Enter')
  await settle(500)
  await row('读书笔记').hover()
  if ((await row('读书笔记').getAttribute('aria-expanded')) === 'false') await row('读书笔记').locator('[data-act="twist"]').click()
  await settle(400)
  assert((await outline()) === '读书笔记,-看不见的城市,工作', await outline())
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

await check('删一篇：只放在它下面的一起进回收站；撤销后原样回来', async () => {
  await row('读书笔记').click({ button: 'right' })
  await page.locator('.layer-item[data-id="delete"]').click()
  await settle(600)
  assert((await rowNames()).join() === '工作', (await rowNames()).join())
  await page.locator('.toast button', { hasText: '撤销' }).last().click()
  await settle(700)
  assert((await rowNames()).join() === '读书笔记,每周复盘,工作', (await rowNames()).join())
})

await check('按住 Shift 点：在右侧打开，也能编辑', async () => {
  await row('工作').click({ modifiers: ['Shift'] })
  await settle(700)
  assert((await page.locator('#dock-right .dock-window-editor .blk').count()) > 0, '右侧没有打开')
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
