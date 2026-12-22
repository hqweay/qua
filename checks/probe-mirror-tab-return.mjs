/**
 * 探针：**折叠镜像蓝框跨真实页签鼠标点击恢复**（中部非首行，鼠标与 ↑ 两种起手）。
 *
 * 覆盖：
 *   ① 鼠标点中部镜像行蓝框 → 实际点击另一个 Qua 页签再点回 ⇒ 恢复原宿主蓝框、不落页首，按键仍有效；
 *   ② 从下方行按 ↑ 取中部蓝框 → 页签往返同样恢复；
 *   ③ 窗口失焦/激活恢复蓝框；Esc 清框后窗口切回不复活；
 *   ④ 普通正文右侧光标、叶子镜像源编辑右侧光标跨页签保持不变。
 *
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-mirror-tab-return.mjs`
 */
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'

let ok = true
const fail = (m) => { ok = false; console.error('FAIL ' + m) }
const check = (c, m) => { if (!c) fail(m) }
const log = (m) => console.log('OK ' + m)

const { base, mode, server } = await resolveBase()
const browser = await launch()
const { ctx, page, errors } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
try {
  await page.evaluate(() => window.__qua.quiet(true))
  const ids = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    const sel = () => q.__editor.sel?.aBlock ?? ''
    inv('core.page/create', { name: '页A' })
    const pageA = q.pages().find((p) => (p.title ?? '') === '页A')?.id ?? q.__editor.doc.roots[0].id
    const stub = q.__editor.doc.roots[0].children[0]?.id
    q.focusBlock(stub, 0)
    inv('core.editor/insert-text', { text: '首行正文末尾' })
    const addAfter = (prev, text) => {
      inv('core.editor/insert-block', { blockId: prev, text })
      const id = sel()
      if (!id || id === prev) throw new Error('insert-block failed')
      return id
    }
    const src = addAfter(stub, '源一')
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '源一子块' })
    const child = sel()
    q.focusBlock(src, 0)
    const host = addAfter(src, '')
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: src, label: '源一' })
    const bottom = addAfter(host, '末行正文')
    inv('core.page/create', { name: '页B' })
    const pageB = q.pages().find((p) => (p.title ?? '') === '页B')?.id ?? q.__editor.doc.roots[0].id
    inv('core.page/open', { pageId: pageA })
    return { pageA, pageB, stub, src, child, host, bottom }
  })
  await page.waitForFunction(
    () => document.querySelectorAll('#editor .blk[data-mirror="auto"][data-embed="1"]').length === 1,
    undefined,
    { timeout: 5000 },
  )
  await page.waitForTimeout(400)

  await page.evaluate(({ pageB }) => window.__qua.invoke('core.block/focus-block', { blockId: pageB, newTab: true }), ids)
  await page.waitForTimeout(450)
  const clickTab = async (title) => {
    const box = await page.evaluate((t) => {
      const el = [...document.querySelectorAll('#center-tabs .center-tab')].find(
        (x) => (x.querySelector('.center-tab-title')?.textContent ?? '') === t,
      )
      const r = el?.getBoundingClientRect()
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
    }, title)
    if (!box) throw new Error('no tab: ' + title)
    await page.mouse.move(box.x, box.y)
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForTimeout(500)
  }
  await clickTab('页A')

  const state = () =>
    page.evaluate(({ host }) => {
      const q = window.__qua
      const ed = q.__editor
      const active = document.activeElement
      const sel = document.getSelection()
      const a = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null
      const tx = a?.closest?.('.tx')
      const blk = a?.closest?.('.blk')
      const rng = sel && sel.rangeCount ? sel.getRangeAt(0) : null
      const txRange = tx ? document.createRange() : null
      let offset = null
      if (tx && rng) {
        txRange.selectNodeContents(tx)
        txRange.setEnd(rng.startContainer, rng.startOffset)
        offset = txRange.toString().length
      }
      return {
        activeTab: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        mirrorSel: ed.mirrorSel,
        mirrorSelected: [...document.querySelectorAll('#editor .blk[data-mirror-selected="1"]')].map((x) => x.dataset.blockId ?? ''),
        activeIsMain: active === ed.container,
        activeClass: typeof active?.className === 'string' ? active.className : '',
        activeInIsland: Boolean(active?.closest?.('[data-edit-island]')),
        activeHead: Boolean(active?.classList?.contains('mirror-head')),
        activeTail: Boolean(active?.classList?.contains('mirror-tail')),
        selBlock: blk?.dataset.blockId ?? '',
        selOffset: offset,
        selText: (tx?.textContent ?? '').slice(0, 20),
        modelSel: ed.sel ? { a: ed.sel.aBlock, ao: ed.sel.aOff, h: ed.sel.hBlock, ho: ed.sel.hOff } : null,
        blocksel: ed.bsel.blockSelectionIds?.() ?? [],
        firstBlock: ed.doc.roots[0]?.children?.[0]?.id ?? '',
        host,
      }
    }, ids)

  const hostContentPt = () =>
    page.evaluate(({ host }) => {
      const el = [...document.querySelectorAll(`#editor .blk[data-block-id="${host}"]`)].find((x) => !x.closest('[data-edit-island]'))
      const tx = el?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"] > .blk-flow > .tx')
      const r = tx?.getBoundingClientRect()
      return r ? { x: r.left + Math.min(r.width / 2, 30), y: r.top + r.height / 2 } : null
    }, ids)

  // ── 1) 鼠标取中部镜像蓝框 → 点另一页签 → 点回 ──
  let pt = await hostContentPt()
  await page.mouse.click(pt.x, pt.y)
  await page.waitForTimeout(180)
  let s = await state()
  console.log('s1 mouse blue', JSON.stringify(s))
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '鼠标点中部镜像应蓝框')
  check(ids.host !== s.firstBlock, '镜像宿主应为中部非首行')
  await clickTab('页B')
  await clickTab('页A')
  s = await state()
  console.log('s2 back from tab (mouse)', JSON.stringify(s))
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '鼠标页签来回应恢复原宿主蓝框')
  check(s.activeIsMain && !s.activeInIsland, '回蓝框焦点应在外层容器')
  check(s.modelSel === null && s.selBlock === '', '蓝框态不应落到页首/任何正文光标')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(160)
  s = await state()
  console.log('s3 enter', JSON.stringify(s))
  check(s.mirrorSel === null && s.activeInIsland, '回蓝框后 Enter 仍可进源编辑')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  s = await state()
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '源内 Esc 回蓝框')
  log('鼠标蓝框 + 页签点击返回恢复 + 按键有效')

  // ── 2) 键盘 ↑ 取中部蓝框 → 页签往返 ──
  await page.evaluate(() => {
    const ed = window.__qua.__editor
    ed.clearMirrorSelection()
    ed.bsel.clearBlockSelection()
  })
  await page.evaluate(({ bottom }) => window.__qua.focusBlock(bottom, 0), ids)
  await page.waitForTimeout(120)
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(180)
  s = await state()
  console.log('s4 up blue', JSON.stringify(s))
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '从下方行按 ↑ 应选中中部镜像蓝框')
  await clickTab('页B')
  await clickTab('页A')
  s = await state()
  console.log('s5 back from tab (keyboard)', JSON.stringify(s))
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '键盘蓝框往返亦应恢复')
  check(s.activeIsMain && s.modelSel === null, '键盘恢复蓝框不落页首光标')
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(160)
  s = await state()
  console.log('s6 arrow right key', JSON.stringify(s))
  check(s.activeTail, '恢复后快捷键/方向键仍有效（→ 进尾格）')
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(160)
  s = await state()
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '尾格 ← 回蓝框')
  log('键盘 ↑ 蓝框 + 页签点击返回恢复')

  // ── 3) 窗口失焦/激活仍恢复蓝框；Esc 清框后不再复活 ──
  const simSwitch = async () => {
    await page.evaluate(() => {
      const ed = window.__qua.__editor
      if (document.activeElement === ed.container) ed.container.blur()
      window.dispatchEvent(new Event('blur'))
      window.dispatchEvent(new Event('focus'))
    })
    await page.waitForTimeout(220)
  }
  await simSwitch()
  s = await state()
  console.log('s7 window switch', JSON.stringify(s))
  check(s.mirrorSel === ids.host && s.mirrorSelected[0] === ids.host, '真实窗口切回应恢复蓝框')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  s = await state()
  console.log('s8 esc clear', JSON.stringify(s))
  check(s.mirrorSel === null && s.mirrorSelected.length === 0 && !s.blocksel.length, 'Esc 主动取消应清框')
  await simSwitch()
  s = await state()
  check(s.mirrorSel === null && s.mirrorSelected.length === 0, 'Esc 取消后窗口切回不复活')
  log('窗口切回恢复 + Esc 取消不复活')

  // ── 4) 普通正文右侧光标跨页签保持不变 ──
  await clickTab('页B')
  await clickTab('页A')
  await page.waitForTimeout(150)
  const len = await page.evaluate(({ stub }) => {
    const b = window.__qua.__editor.store.find(stub)
    return b ? b.content.reduce((n, r) => n + (r.t === 'text' ? r.v.length : 1), 0) : 0
  }, ids)
  await page.evaluate(({ stub, len }) => window.__qua.focusBlock(stub, len), { ...ids, len })
  await page.waitForTimeout(150)
  s = await state()
  console.log('s9 normal right caret', JSON.stringify(s))
  check(s.selBlock === ids.stub && s.selOffset === len, '普通正文末尾光标应就位')
  await clickTab('页B')
  await clickTab('页A')
  s = await state()
  console.log('s10 normal right caret returned', JSON.stringify(s))
  check(s.selBlock === ids.stub && s.selOffset === len, '普通正文右侧光标跨页签应保持：' + JSON.stringify(s))
  log('普通正文右侧光标跨页签不变')

  // ── 5) 普通块引用（叶子镜像）源编辑右侧光标跨页签保持 ──
  const leaf = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    const ed = q.__editor
    // 当前页A里追加一个叶子源块和一个镜像宿主
    const first = ed.doc.roots[0].children[0].id
    q.focusBlock(first, 0)
    inv('core.editor/insert-block', { blockId: first, text: '叶子源内容' })
    const src = q.__editor.sel?.aBlock ?? ''
    inv('core.editor/insert-block', { blockId: src, text: '' })
    const host = q.__editor.sel?.aBlock ?? ''
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: src, label: '叶子源内容' })
    return { src, host }
  })
  await page.waitForTimeout(400)
  // 蓝框选中第二个镜像的宿主，Enter 进源编辑，点正文末尾
  const leafPt = await page.evaluate(({ host }) => {
    const el = [...document.querySelectorAll(`#editor .blk[data-block-id="${host}"]`)].find((x) => !x.closest('[data-edit-island]'))
    const tx = el?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"] > .blk-flow > .tx')
    const r = tx?.getBoundingClientRect()
    return r ? { x: r.left + Math.min(r.width / 2, 30), y: r.top + r.height / 2, right: r.right } : null
  }, leaf)
  await page.mouse.click(leafPt.x, leafPt.y)
  await page.waitForTimeout(160)
  s = await state()
  check(s.mirrorSel === leaf.host, '第二个叶子镜像应蓝框选中')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  s = await state()
  check(s.activeInIsland, 'Enter 应进叶子镜像源编辑')
  await page.keyboard.press('End')
  await page.waitForTimeout(120)
  const beforeLeaf = await state()
  console.log('s11 leaf source caret', JSON.stringify(beforeLeaf))
  const leafLen = await page.evaluate(({ src }) => {
    const b = window.__qua.__editor.store.find(src)
    return b ? b.content.reduce((n, r) => n + (r.t === 'text' ? r.v.length : 1), 0) : 0
  }, leaf)
  await clickTab('页B')
  await clickTab('页A')
  await page.waitForTimeout(150)
  s = await state()
  console.log('s12 leaf source caret returned', JSON.stringify(s))
  check(s.activeInIsland && s.selBlock === leaf.src && s.selOffset === leafLen, '普通块引用源编辑右侧光标跨页签应保持：' + JSON.stringify({ s, leafLen }))
  log('普通块引用（叶子镜像）源编辑右侧光标跨页签保持')

  if (errors?.length) fail('page errors: ' + JSON.stringify(errors))
  console.log(mode, ok ? 'PASS' : 'FAILED')
} catch (e) {
  fail('exception: ' + (e?.stack ?? e))
  console.log('FAILED')
} finally {
  await ctx.close()
  await browser.close?.()
  await server?.close?.()
}
process.exit(ok ? 0 : 1)
