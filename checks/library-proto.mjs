/**
 * 资料库（Quiet 复刻体验面）—— 真机主链路冒烟（Edge + Playwright，构建产物 dist）。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<msedge> node checks/library-proto.mjs
 * 截图落到 QUA_LIBPROTO_SHOTS（缺省系统临时目录/library-dev-shots）。
 *
 * 主链路：添加面板「资料库」→ 整窗 Quiet 体验面（侧栏 + 首页卡堆/文档卡）→ 载入示例打开长文文档
 *        → 编辑排版（输入/回车/快捷/粗体/撤销重做）→ 新建页面 → 引用日记块（日期 chip）→ 点回原日记
 *        → 侧栏/搜索/标签 → 卡片⇄列表 → 文件夹卡弹簧悬停 → 短菜单/完整旧版菜单/Toast → 暖纸/深色 → 返回相。
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launch, freshPage, resolveBase, assert } from '../scripts/harness.mjs'

const SHOTS = process.env.QUA_LIBPROTO_SHOTS ?? join(tmpdir(), 'library-dev-shots')
await mkdir(SHOTS, { recursive: true })

const results = []
const check = async (name, fn) => {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`✔ ${name}`)
  } catch (e) {
    results.push({ name, ok: false, err: String(e?.message ?? e) })
    console.log(`✘ ${name}\n    ${String(e?.message ?? e)}`)
  }
}

const { base, mode } = await resolveBase()
console.log(`base=${base} (${mode})`)
const browser = await launch()
const { page, errors } = await freshPage(browser, base)
const shot = (name) => page.screenshot({ path: join(SHOTS, name) })
const doc = () => page.locator('.lf-doc:not([hidden])')

async function openLibraryPanel() {
  await page.locator('#dock-left .dock-tab-add').click()
  const row = page.locator('.layer-item[data-id="longlib"]')
  await row.waitFor({ state: 'visible', timeout: 4000 })
  const label = (await row.locator('.layer-label').textContent())?.trim()
  assert(label === '资料库', `入口名应为「资料库」：${label}`)
  await row.click()
  await page.locator('.lf').waitFor({ state: 'visible', timeout: 4000 })
}

await check('入口：左槽「+ 添加面板」里有独立「资料库」；打开为整窗 Quiet 体验面（侧栏 + 扁平纸面），不混入普通卡片', async () => {
  await openLibraryPanel()
  await page.waitForTimeout(350)
  const st = await page.evaluate(() => {
    const root = document.querySelector('.lf')
    const r = root.getBoundingClientRect()
    const side = root.querySelector('.lf-side')
    const main = root.querySelector('.lf-main')
    return {
      pos: getComputedStyle(root).position,
      rect: { w: Math.round(r.width), h: Math.round(r.height) },
      vw: window.innerWidth,
      vh: window.innerHeight,
      z: getComputedStyle(root).zIndex,
      look: root.getAttribute('data-look'),
      sideW: Math.round(side.getBoundingClientRect().width),
      mainBg: getComputedStyle(main).backgroundColor,
      mainShadow: getComputedStyle(main).boxShadow !== 'none',
      nav: [...root.querySelectorAll('.lf-side-nav .lf-nav-row')].map((x) => x.textContent?.trim()),
      foot: root.querySelector('.lf-side-foot-btn')?.textContent?.trim(),
      ws: root.querySelector('.lf-ws-name')?.textContent,
      close: !!root.querySelector('.lf-close'),
      crumb: root.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
      search: !!root.querySelector('.lf-search-input'),
      seg: [...root.querySelectorAll('.lf-seg-btn')].map((b) => b.textContent?.trim()),
      newBtn: !!root.querySelector('.lf-new-btn'),
      folders: [...root.querySelectorAll('.lf-folder')].map((f) => f.textContent?.replace(/\s+/g, ' ').trim().slice(0, 24)),
      cards: root.querySelectorAll('.lf-card').length,
      tagRows: root.querySelectorAll('.lf-nav-tag').length,
    }
  })
  assert(st.pos === 'fixed' && st.rect.w === st.vw && st.rect.h === st.vh, `整窗覆盖：${JSON.stringify(st.rect)} / ${st.vw}x${st.vh}`)
  assert(Number(st.z) >= 90, `层级在 Qua 全部界面之上：${st.z}`)
  assert(st.look === 'auto', `默认外观跟随系统：${st.look}`)
  assert(st.sideW >= 200 && st.sideW <= 260, `Quiet 侧栏宽：${st.sideW}`)
  assert(st.mainShadow, '纸面仅靠左缘投影与侧栏分层')
  assert(st.nav[0] === '主页' && st.nav[1]?.startsWith('全部文档'), `侧栏应含 主页 / 全部文档：${JSON.stringify(st.nav)}`)
  assert(st.ws === '资料库' && st.close, '侧栏抬头：资料库 + 返回相')
  assert(st.foot === '外观与动效', `侧栏底部：${st.foot}`)
  assert(st.crumb?.includes('资料库') && st.crumb?.includes('主页'), `面包屑：${st.crumb}`)
  assert(st.search && st.newBtn && st.seg.join('/') === '卡片/列表', `顶栏搜索/新建/滑块：${JSON.stringify(st)}`)
  assert(st.tagRows >= 4, `侧栏应有标签：${st.tagRows}`)
  assert(st.folders.some((x) => x.includes('新建笔记本')), `首页应有新建笔记本卡：${JSON.stringify(st.folders)}`)
  assert(st.cards === 5, `原有 5 篇页面应作为松纸文档卡：${st.cards}`)
  await shot('01-home.png')
})

await check('首页 → 载入 Houdini 示例 → 打开长文文档页（Quiet 长文排版 + 引用日记块）', async () => {
  await page.locator('.lf-folder-new [data-lib-example]').click()
  await doc().locator('.lf-blk[data-kind="h2"]').first().waitFor({ state: 'visible', timeout: 6000 })
  await page.waitForTimeout(300)
  const st = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.lf-doc')].find((x) => !x.hidden)
    return {
      title: d.querySelector('.lf-doc-title')?.textContent,
      crumb: document.querySelector('.lf-doc:not([hidden]) .lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
      kinds: [...d.querySelectorAll('.lf-blk')].map((b) => b.getAttribute('data-kind')),
      h2: [...d.querySelectorAll('.lf-blk[data-kind="h2"] .lf-txt')].map((e) => e.textContent),
      code: d.querySelector('.lf-code')?.textContent ?? '',
      tasks: d.querySelectorAll('.lf-blk[data-kind="task"]').length,
      chips: [...d.querySelectorAll('.lf-ref-chip')].map((c) => c.textContent),
      refs: [...d.querySelectorAll('.lf-ref-text')].map((r) => r.textContent),
      meta: d.querySelector('.lf-doc-meta')?.textContent ?? '',
      lineHeight: getComputedStyle(d.querySelector('.lf-blk[data-kind="p"] .lf-txt')).lineHeight,
      bodySize: getComputedStyle(d.querySelector('.lf-blk[data-kind="p"] .lf-txt')).fontSize,
      side: [...document.querySelectorAll('.lf-side-nav .lf-nav-row')].map((r) => ({ text: r.textContent?.trim(), active: r.getAttribute('data-active') })),
      innerW: Math.round(d.querySelector('.lf-doc-inner').getBoundingClientRect().width),
    }
  })
  assert(st.title === 'Houdini 学习地图', `文档标题：${st.title}`)
  assert(st.crumb?.includes('资料库') && st.crumb?.includes('Houdini 学习地图'), `文档面包屑：${st.crumb}`)
  for (const k of ['h2', 'p', 'ref', 'code', 'task']) assert(st.kinds.includes(k), `正文缺 ${k}：${st.kinds}`)
  assert(st.h2.includes('Pyro · 火焰与烟雾') && st.h2.includes('Vellum · 布料与约束'), `H2：${st.h2}`)
  assert(st.code.includes('@density') && st.tasks === 2, '代码块与任务块应渲染')
  assert(st.bodySize === '16px' && st.lineHeight !== 'normal', `长文正文 16px 行高：${st.bodySize}/${st.lineHeight}`)
  assert(st.innerW <= 800, `长文页宽应有可读上限：${st.innerW}`)
  assert(st.chips.length >= 2 && st.chips.every((c) => c.includes('来自日记')), `日期来源 chip：${JSON.stringify(st.chips)}`)
  assert(st.chips.some((c) => /月\s*\d+\s*日/.test(c)), `chip 应含原日期：${st.chips}`)
  assert(st.refs.every((r) => r.trim() !== ''), '引用块应现查原块文字')
  assert(st.meta.includes('引用 2 个日记块'), `meta 引用数：${st.meta}`)
  assert(st.side.some((x) => x.text === 'Houdini 学习地图' && x.active === '1'), `侧栏当前文档应紫强调：${JSON.stringify(st.side)}`)
  await shot('02-doc-longform.png')
})

await check('编辑器：输入写回块模型；回车拆块；Markdown 快捷；撤销/重做；行内粗体写回 run 标记', async () => {
  const firstP = doc().locator('.lf-blk[data-kind="p"] .lf-txt').first()
  const firstId = await firstP.evaluate((el) => el.closest('[data-block-id]').getAttribute('data-block-id'))
  await firstP.click()
  await firstP.evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
  })
  await page.keyboard.type('【实测】')
  await page.waitForTimeout(500)
  const stored = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.text ?? '', firstId)
  assert(stored.includes('【实测】'), `输入应写回 store：${stored.slice(-30)}`)

  await page.keyboard.press('Enter')
  await page.keyboard.type('新段落：实测回车拆块')
  await page.waitForTimeout(500)
  const afterEnter = await page.evaluate(() => [...document.querySelectorAll('.lf-doc:not([hidden]) .lf-blk[data-kind="p"] .lf-txt')].map((e) => e.textContent))
  assert(afterEnter.some((x) => x === '新段落：实测回车拆块'), `回车后应有新段落：${JSON.stringify(afterEnter)}`)

  await doc().locator('[data-tb="undo"]').click()
  await page.waitForTimeout(250)
  const afterUndo = await page.evaluate(() => [...document.querySelectorAll('.lf-doc:not([hidden]) .lf-blk[data-kind="p"] .lf-txt')].map((e) => e.textContent))
  assert(!afterUndo.includes('新段落：实测回车拆块'), `撤销应收回新段落：${JSON.stringify(afterUndo)}`)
  await doc().locator('[data-tb="redo"]').click()
  await page.waitForTimeout(250)
  const afterRedo = await page.evaluate(() => [...document.querySelectorAll('.lf-doc:not([hidden]) .lf-blk[data-kind="p"] .lf-txt')].map((e) => e.textContent))
  assert(afterRedo.includes('新段落：实测回车拆块'), `重做应恢复新段落：${JSON.stringify(afterRedo)}`)

  const target = doc().locator('.lf-blk[data-kind="p"] .lf-txt').filter({ hasText: '新段落：实测回车拆块' }).first()
  await target.click()
  await page.keyboard.press('Home')
  await page.keyboard.type('## ')
  await page.waitForTimeout(300)
  const h2el = doc().locator('.lf-blk[data-kind="h2"] .lf-txt').filter({ hasText: '新段落：实测回车拆块' }).first()
  assert((await h2el.count()) === 1, '输入「## 」应变成 H2 且去掉前缀')
  const h2id = await h2el.evaluate((el) => el.closest('[data-block-id]').getAttribute('data-block-id'))
  await h2el.evaluate((el) => {
    const r = document.createRange()
    r.setStart(el.firstChild, 0)
    r.setEnd(el.firstChild, 6)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(r)
  })
  await doc().locator('.lf-tb-btn[data-inline="bold"]').click()
  await page.waitForTimeout(250)
  const boldHtml = await doc().locator(`.lf-blk[data-block-id="${h2id}"] .lf-txt`).innerHTML()
  assert(boldHtml.includes('<strong>'), `粗体应写回 text run 并重投影：${boldHtml.slice(0, 120)}`)
  await shot('03-doc-edited.png')
})

await check('新建页面：侧栏「主页」→ 顶栏「新建」→ 面板内命名 → 新文档页签 → 写第一段', async () => {
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="home"]').click()
  await page.waitForTimeout(200)
  await page.locator('.lf-new-btn').click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '新建页面' }).click()
  await page.locator('.lf-prompt-input').waitFor({ state: 'visible', timeout: 2000 })
  await page.locator('.lf-prompt-input').fill('实测新文档')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(450)
  const st = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.lf-doc')].find((x) => !x.hidden)
    return { title: d?.querySelector('.lf-doc-title')?.textContent, crumb: d?.querySelector('.lf-crumb')?.textContent, start: !!d?.querySelector('.lf-start'), emptyP: !!d?.querySelector('.lf-blk[data-kind="p"] .lf-txt') }
  })
  assert(st.title === '实测新文档' && st.crumb?.includes('实测新文档'), `新文档应打开：${JSON.stringify(st)}`)
  assert(st.start || st.emptyP, '新文档应有可写空段落')
  const startBtn = doc().locator('.lf-start')
  if ((await startBtn.count()) > 0) await startBtn.click()
  else await doc().locator('.lf-blk[data-kind="p"] .lf-txt').first().click()
  await page.waitForTimeout(200)
  await page.keyboard.type('第一段：新建文档实测')
  await page.waitForTimeout(500)
  const typed = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.lf-doc')].find((x) => !x.hidden)
    const row = d.querySelector('.lf-blk[data-kind="p"]')
    const id = row?.getAttribute('data-block-id')
    return { dom: row?.querySelector('.lf-txt')?.textContent, stored: window.__qua.allBlocks().find((b) => b.id === id)?.text ?? '' }
  })
  assert(typed.dom === '第一段：新建文档实测' && typed.stored === '第一段：新建文档实测', `第一段应写回块模型：${JSON.stringify(typed)}`)
})

await check('引用日记块：工具栏 → 选择器（搜索/嵌入）→ 日期来源 chip 引用块（现查原文，不拷贝）', async () => {
  const before = await page.evaluate(() => document.querySelectorAll('.lf-doc:not([hidden]) .lf-blk[data-kind="ref"]').length)
  await doc().locator('.lf-tb-cite').click()
  await page.locator('.lf-picker').waitFor({ state: 'visible', timeout: 3000 })
  await page.locator('.lf-picker .lf-picker-input').fill('')
  await page.waitForTimeout(200)
  const rows = page.locator('.lf-picker .lf-pick-row')
  const count = await rows.count()
  assert(count > 0, '选择器里应有日记块候选')
  const firstText = await rows.first().locator('.lf-pick-text').textContent()
  await shot('04-cite-picker.png')
  const kw = (firstText ?? '').slice(0, 4)
  await page.locator('.lf-picker .lf-picker-input').fill(kw)
  await page.waitForTimeout(200)
  const filtered = await page.locator('.lf-picker .lf-pick-row').count()
  assert(filtered >= 1 && filtered <= count, `搜索应过滤：${count} → ${filtered}`)
  await page.locator('.lf-picker .lf-pick-row').first().locator('[data-view="embed"]').click()
  await page.waitForTimeout(350)
  const after = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.lf-doc')].find((x) => !x.hidden)
    const refs = [...d.querySelectorAll('.lf-blk[data-kind="ref"]')]
    const last = refs[refs.length - 1]
    return {
      n: refs.length,
      chip: last?.querySelector('.lf-ref-chip')?.textContent ?? '',
      text: last?.querySelector('.lf-ref-text')?.textContent ?? '',
      view: last?.querySelector('.lf-ref')?.getAttribute('data-view'),
      meta: d.querySelector('.lf-doc-meta')?.textContent ?? '',
    }
  })
  assert(after.n === before + 1, `应新增 1 个引用块：${before} → ${after.n}`)
  assert(after.chip.includes('来自日记') && after.chip.includes('月'), `新引用 chip：${after.chip}`)
  assert(after.text.trim() !== '' && after.view === 'embed', '引用块应显示原文（嵌入）')
  assert(after.meta.includes(`引用 ${after.n} 个日记块`), `meta 应更新引用数：${after.meta}`)
  // 引用不是拷贝：块模型里只记 {ref, day, view}，正文为空
  const refContent = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.lf-doc')].find((x) => !x.hidden)
    const refs = [...d.querySelectorAll('.lf-blk[data-kind="ref"]')]
    const id = refs[refs.length - 1]?.getAttribute('data-block-id')
    const b = window.__qua.allBlocks().find((x) => x.id === id)
    return b?.text ?? 'missing'
  })
  assert(refContent === '', `引用块不应拷贝原文（块正文应为空）：${JSON.stringify(refContent)}`)
  await shot('05-doc-after-cite.png')
})

await check('点「回到日记」→ 中间屏打开原日记（面板仍在，文档保留）', async () => {
  const d = doc()
  const chipText = await d.locator('.lf-blk[data-kind="ref"] .lf-ref-chip').last().textContent()
  const m = /(\d+)\s*月\s*(\d+)\s*日/.exec(chipText ?? '')
  assert(m, `chip 里应有日期：${chipText}`)
  const month = Number(m[1])
  const day = Number(m[2])
  const before = await d.locator('.lf-doc-title').textContent()
  await d.locator('.lf-blk[data-kind="ref"] .lf-ref-go').last().click()
  await page.waitForTimeout(700)
  const st = await page.evaluate(() => {
    const snap = window.__qua.snapshot()
    const lf = document.querySelector('.lf')
    return { journalDate: snap.journalDate, docTitle: document.querySelector('.lf-doc:not([hidden]) .lf-doc-title')?.textContent, lfVisible: !!lf && lf.getBoundingClientRect().width === window.innerWidth }
  })
  assert(st.journalDate === `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, `中间屏应落在该日记：${st.journalDate}，chip=${month}/${day}`)
  assert(st.docTitle === before && st.lfVisible, '资料库体验面与文档应保留')
  await shot('06-back-to-journal.png')
})

await check('首页：侧栏 + 新建笔记本卡 + 三纸笔记本卡 + 松纸文档卡；悬停弹簧（纸片升起/前片后仰/按钮渐入）', async () => {
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="home"]').click()
  await page.waitForTimeout(300)
  const home = await page.evaluate(() => {
    const folders = [...document.querySelectorAll('.lf-folder[data-nb-id]')]
    const f = folders[0]
    return {
      homeVisible: !document.querySelector('.lf-home')?.hidden,
      docsHidden: [...document.querySelectorAll('.lf-doc')].every((d) => d.hidden),
      folders: folders.map((x) => ({ name: x.querySelector('.lf-folder-name')?.textContent, meta: x.querySelector('.lf-folder-meta')?.textContent, papers: x.querySelectorAll('.lf-folder-paper').length, titles: [...x.querySelectorAll('.lf-fp-title')].map((p) => p.textContent) })),
      newFolder: !!document.querySelector('.lf-folder-new'),
      cards: document.querySelectorAll('.lf-card').length,
      titles: [...document.querySelectorAll('.lf-card-title')].map((x) => x.textContent),
      cardShadow: f ? getComputedStyle(document.querySelector('.lf-card'))?.boxShadow : '',
      crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
      activeNav: document.querySelector('.lf-side-nav .lf-nav-row[data-active="1"]')?.textContent?.trim(),
    }
  })
  assert(home.homeVisible && home.docsHidden, '回到首页后文档隐藏')
  assert(home.newFolder, '首页应有新建笔记本卡')
  assert(home.folders.length === 1 && home.folders[0].name === 'Houdini 学习' && home.folders[0].papers === 3, `应有 1 个三纸笔记本卡：${JSON.stringify(home.folders)}`)
  assert(home.folders[0].titles.includes('Houdini 学习地图') && home.folders[0].titles.length === 3, `三张纸应预览 3 篇文档：${home.folders[0].titles}`)
  assert(home.cards === 6 && home.titles.includes('实测新文档'), `未分组文档卡：${home.cards} / ${home.titles}`)
  assert(home.activeNav?.includes('主页'), `侧栏当前项应高亮：${home.activeNav}`)
  await shot('07-home.png')

  const folder = page.locator('.lf-folder[data-nb-id]').first()
  const box = await folder.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(230)
  const vars = await folder.evaluate((el) => ({
    open: Number(el.style.getPropertyValue('--lf-open')),
    p0: Number(el.style.getPropertyValue('--lf-p0')),
    p1: Number(el.style.getPropertyValue('--lf-p1')),
    p2: Number(el.style.getPropertyValue('--lf-p2')),
    acts: Number(getComputedStyle(el.querySelector('.lf-folder-acts')).opacity),
    front: getComputedStyle(el.querySelector('.lf-folder-paper.p0')).transform,
    frontPad: getComputedStyle(el.querySelector('.lf-folder-front')).paddingRight,
    hover: el.matches(':hover'),
  }))
  assert(vars.hover && vars.open > 0.8 && vars.p0 > 0.7 && vars.p1 > 0.6 && vars.p2 > 0.5, `悬停弹簧应升起三张纸：${JSON.stringify(vars)}`)
  assert(vars.acts > 0.5, `悬停按钮应渐入：${vars.acts}`)
  assert(vars.front.includes('matrix') && !vars.front.startsWith('matrix(1, 0, 0, 1, 0, 0)'), `前片应位移/后仰：${vars.front}`)
  assert(parseFloat(vars.frontPad) > 60, `悬停名称区让位给按钮：${vars.frontPad}`)
  // 按下回弹：dip 速度被推起（--lf-dip 不再恒为 0）
  await page.mouse.down()
  await page.waitForTimeout(90)
  const dip = await folder.evaluate((el) => Number(el.style.getPropertyValue('--lf-dip')))
  assert(dip > 0.2, `按下应回弹（dip）：${dip}`)
  await shot('08-folder-hover.png')
  // 指针移出卡再松手（不触发进入笔记本）
  await page.mouse.move(box.x - 40, box.y + 40)
  await page.mouse.up()
  await page.waitForTimeout(700)
})

await check('进入笔记本（面包屑/侧栏树）→ 卡片⇄列表滑块 → 搜索 → 标签', async () => {
  await page.locator('.lf-folder[data-nb-id]').first().click()
  await page.waitForTimeout(300)
  const nb = await page.evaluate(() => ({
    crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
    cards: [...document.querySelectorAll('.lf-card-title')].map((e) => e.textContent),
    sideDocs: [...document.querySelectorAll('.lf-side-nav .lf-nav-doc')].map((r) => ({ t: r.textContent?.trim(), active: r.getAttribute('data-active') })),
    activeFolder: document.querySelector('.lf-side-nav .lf-nav-folder[data-active="1"]')?.textContent?.trim(),
  }))
  assert(nb.crumb?.includes('资料库') && nb.crumb?.includes('Houdini 学习'), `笔记本面包屑：${nb.crumb}`)
  assert(nb.cards.length === 3 && nb.cards.includes('Pyro 参数') && nb.cards.includes('Vellum 布料'), `笔记本内文档：${nb.cards}`)
  const names = nb.sideDocs.map((x) => x.t);
  assert(['Houdini 学习地图', 'Pyro 参数', 'Vellum 布料'].every((x) => names.includes(x)) && nb.activeFolder?.includes('Houdini 学习'), `侧栏树应展开子文档且当前笔记本高亮：${JSON.stringify(nb.sideDocs)} / ${nb.activeFolder}`)
  await shot('09-notebook.png')

  await page.locator('.lf-seg-btn[data-mode="list"]').click()
  await page.waitForTimeout(260)
  const list = await page.evaluate(() => ({
    mode: document.querySelector('.lf-seg')?.getAttribute('data-mode'),
    rows: [...document.querySelectorAll('.lf-row')].map((r) => r.textContent?.replace(/\s+/g, ' ').trim()),
    head: document.querySelector('.lf-list-head')?.textContent?.replace(/\s+/g, ' ').trim(),
    thumb: getComputedStyle(document.querySelector('.lf-seg-thumb')).transform,
  }))
  assert(list.mode === 'list' && list.rows.length === 3 && list.rows.some((r) => r.includes('Houdini 学习地图')), `列表视图：${JSON.stringify(list)}`)
  assert(list.head?.includes('名称') && list.head?.includes('修改时间'), `列表表头：${list.head}`)
  assert(list.thumb !== 'matrix(1, 0, 0, 1, 0, 0)', `滑块应滑到列表：${list.thumb}`)
  await shot('10-list.png')

  // 搜索
  await page.locator('.lf-search-input').fill('Pyro')
  await page.waitForTimeout(250)
  const searched = await page.evaluate(() => ({
    titles: [...document.querySelectorAll('.lf-card-title, .lf-row-title')].map((e) => e.textContent),
    crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
    rows: document.querySelectorAll('.lf-row').length,
  }))
  assert(searched.crumb?.includes('搜索') && searched.crumb?.includes('Pyro'), `搜索面包屑：${searched.crumb}`)
  assert(searched.rows >= 1 && searched.rows < 3 && searched.titles.includes('Pyro 参数'), `搜索应命中「Pyro 参数」并收窄列表：${JSON.stringify(searched)}`)
  await page.locator('.lf-search-input').press('Escape')
  await page.waitForTimeout(200)
  const cleared = await page.evaluate(() => ({ q: document.querySelector('.lf-search-input')?.value, rows: document.querySelectorAll('.lf-row').length, crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim() }))
  assert(cleared.q === '' && cleared.rows === 3 && cleared.crumb?.includes('Houdini 学习'), `Esc 清除搜索应回到笔记本：${JSON.stringify(cleared)}`)
  await page.locator('.lf-seg-btn[data-mode="card"]').click()
  await page.waitForTimeout(200)

  // 标签（侧栏）
  const tag = page.locator('.lf-side-nav .lf-nav-tag').filter({ hasText: /[1-9]/ }).first()
  const tagCount = await page.locator('.lf-side-nav .lf-nav-tag').filter({ hasText: /[1-9]/ }).count()
  assert(tagCount > 0, '侧栏标签应带非零计数')
  const tagName = (await tag.locator('.lf-nav-text').textContent())?.trim() ?? ''
  await tag.click()
  await page.waitForTimeout(250)
  const tagged = await page.evaluate(() => ({
    crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim(),
    cards: document.querySelectorAll('.lf-card').length,
    empty: !!document.querySelector('.lf-empty'),
    activeTag: document.querySelector('.lf-side-nav .lf-nav-tag[data-active="1"]')?.textContent?.trim(),
  }))
  assert(tagged.crumb?.includes(`#${tagName}`) && tagged.activeTag?.includes(tagName) && (tagged.cards > 0 || tagged.empty), `标签筛选：${JSON.stringify(tagged)}`)
  await shot('11-tag.png')

  // 全部文档
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="all"]').click()
  await page.waitForTimeout(250)
  const all = await page.evaluate(() => ({ cards: document.querySelectorAll('.lf-card').length, crumb: document.querySelector('.lf-crumb')?.textContent?.replace(/\s+/g, ' ').trim() }))
  assert(all.cards === 9 && all.crumb?.includes('全部文档'), `全部文档应有 9 篇：${JSON.stringify(all)}`)
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="home"]').click()
  await page.waitForTimeout(250)
})

await check('短菜单（行高 32 / 100ms）→ 完整旧版菜单 → 导出 Toast（400ms）；↑↓ 单行高亮；Esc 还焦点', async () => {
  const card = page.locator('.lf-card').first()
  await card.hover()
  await card.locator('.lf-card-more').click()
  await page.locator('.lf-menu').waitFor({ state: 'visible', timeout: 2000 })
  const menu = await page.evaluate(() => {
    const m = document.querySelector('.lf-menu')
    const rows = [...m.querySelectorAll('.lf-menu-row')]
    return {
      labels: rows.map((r) => r.querySelector('.lf-menu-label')?.textContent),
      active: m.querySelectorAll('.lf-menu-row[data-active="1"]').length,
      anim: getComputedStyle(m).animationDuration,
      rowH: Math.round(rows[0].getBoundingClientRect().height),
      radius: getComputedStyle(m).borderRadius,
      shadow: getComputedStyle(m).boxShadow,
    }
  })
  assert(menu.labels.length === 6 && menu.labels[0] === '打开' && menu.labels[5] === '完整旧版菜单…', `短菜单：${JSON.stringify(menu.labels)}`)
  assert(menu.active === 1, `打开时恰好一行高亮：${menu.active}`)
  assert(menu.anim === '0.1s' && menu.rowH === 32, `菜单 100ms / 行高 32：${menu.anim} / ${menu.rowH}`)
  assert(menu.radius === '12px' && menu.shadow !== 'none', `菜单圆角 12 / 有投影：${menu.radius} / ${menu.shadow}`)
  await page.waitForTimeout(160)
  await shot('12-short-menu.png')
  await page.locator('.lf-menu .lf-menu-row').nth(1).hover()
  await page.mouse.move(6, 600)
  await page.waitForTimeout(80)
  const off = await page.evaluate(() => document.querySelectorAll('.lf-menu .lf-menu-row[data-active="1"]').length)
  assert(off === 0, `指针离开菜单应全部熄灭：${off}`)
  // ↑↓ 键盘（焦点回到菜单）
  await page.locator('.lf-menu .lf-menu-row').first().focus()
  await page.keyboard.press('ArrowDown')
  const afterKey = await page.evaluate(() => document.querySelectorAll('.lf-menu .lf-menu-row[data-active="1"]').length)
  assert(afterKey === 1, '↑↓ 后仍只有一行高亮')
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '完整旧版菜单' }).click()
  await page.locator('.lf-menu').waitFor({ state: 'visible', timeout: 2000 })
  const full = await page.evaluate(() => [...document.querySelectorAll('.lf-menu .lf-menu-row')].map((r) => r.querySelector('.lf-menu-label')?.textContent))
  assert(full.length >= 9 && full.includes('在右侧打开') && full.includes('导出为 Markdown 压缩包') && full.includes('自动收录（标签）'), `完整旧版菜单：${JSON.stringify(full)}`)
  await page.waitForTimeout(160)
  await shot('13-full-menu.png')
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '导出为 Markdown 压缩包' }).click()
  await page.locator('.lf-toast').waitFor({ state: 'visible', timeout: 2000 })
  await page.waitForTimeout(480)
  const toast = await page.evaluate(() => {
    const t = document.querySelector('.lf-toast')
    return { text: t?.textContent, transition: getComputedStyle(t).transitionDuration, radius: getComputedStyle(t).borderRadius, opacity: getComputedStyle(t).opacity }
  })
  assert(toast.text?.includes('已导出资料库') && toast.text?.includes('9 篇'), `Toast 文案：${toast.text}`)
  assert(toast.transition.startsWith('0.4s') && toast.radius === '20px', `Toast 400ms / 圆角 20：${toast.transition} / ${toast.radius}`)
  assert(Number(toast.opacity) > 0.9, `Toast 应已滑入到位：${toast.opacity}`)
  await shot('14-toast.png')
})

await check('外观三档：暖纸 / 深色抽查；克制⇄丰富；返回相关层后回到 Qua 原界面', async () => {
  const ws = page.locator('.lf-ws-btn')
  await ws.click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '外观 · 暖纸' }).click()
  await page.waitForTimeout(350)
  const warm = await page.evaluate(() => {
    const root = document.querySelector('.lf')
    return { look: root.getAttribute('data-look'), paper: getComputedStyle(root.querySelector('.lf-main')).backgroundColor, navActive: getComputedStyle(root.querySelector('.lf-nav-row[data-active="1"]')).backgroundColor, motion: root.getAttribute('data-motion') }
  })
  assert(warm.look === 'warm' && warm.paper === 'rgb(251, 246, 234)', `暖纸外观：${JSON.stringify(warm)}`)
  await shot('15-warm-home.png')
  // 打开一篇文档看暖纸长文
  await page.locator('.lf-card').first().click()
  await page.waitForTimeout(450)
  await shot('16-warm-doc.png')
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="home"]').click()
  await page.waitForTimeout(200)

  await ws.click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '外观 · 深色' }).click()
  await page.waitForTimeout(350)
  const dark = await page.evaluate(() => {
    const root = document.querySelector('.lf')
    return { look: root.getAttribute('data-look'), paper: getComputedStyle(root.querySelector('.lf-main')).backgroundColor, fg: getComputedStyle(root.querySelector('.lf-title, .lf-card-title')).color }
  })
  assert(dark.look === 'dark' && dark.paper === 'rgb(28, 28, 28)', `深色外观：${JSON.stringify(dark)}`)
  await shot('17-dark-home.png')
  await page.locator('.lf-card').first().click()
  await page.waitForTimeout(450)
  await shot('18-dark-doc.png')
  await page.locator('.lf-side-nav .lf-nav-row[data-nav="home"]').click()
  await page.waitForTimeout(200)

  // 切回跟随系统 + 丰富档
  await ws.click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '外观 · 浅色' }).click()
  await page.waitForTimeout(200)
  await ws.click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '动效：克制' }).click()
  await page.waitForTimeout(250)
  const rich = await page.evaluate(() => document.querySelector('.lf')?.getAttribute('data-motion'))
  assert(rich === 'rich', `动效应可切到丰富：${rich}`)
  await ws.click()
  await page.locator('.lf-menu .lf-menu-row').filter({ hasText: '动效：丰富' }).click()
  await page.waitForTimeout(200)
  const look = await page.evaluate(() => document.querySelector('.lf')?.getAttribute('data-look'))
  assert(look === 'auto', `应切回跟随系统：${look}`)

  // 返回相
  await page.locator('.lf-close').click()
  await page.waitForTimeout(350)
  const closed = await page.evaluate(() => ({
    lf: !!document.querySelector('.lf')?.isConnected,
    full: document.querySelector('#dock-left')?.getAttribute('data-full') ?? null,
    leftCards: document.querySelectorAll('#dock-left .dock-stack > .dock-card, #dock-left .dock-stack > .dock-tile').length,
    appVisible: !!document.querySelector('#app')?.offsetParent,
  }))
  assert(closed.lf === false && closed.full !== '1' && closed.leftCards > 0 && closed.appVisible, `返回相后应回到 Qua 原界面：${JSON.stringify(closed)}`)
  await shot('19-closed-back-to-qua.png')
})

await check('控制台无 error / pageerror', async () => {
  assert(errors.length === 0, `errors: ${errors.join(' | ')}`)
})

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过 · 截图目录 ${SHOTS}`)
await browser.close()
process.exit(failed.length === 0 ? 0 : 1)
