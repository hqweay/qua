/**
 * 探针：**折叠镜像蓝框 → Enter 原位编辑 → Esc 还原同一宿主蓝框 → 再 Esc 清框**。
 *
 * 覆盖两类根（真实按键，不走程序化 selectMirrorElement）：
 *   ① 普通块镜像：Enter 进源块岛编辑器（正文编辑保留），Esc 回宿主蓝框；
 *   ② 页面/标签别名镜像：Enter 进原位标题编辑器（Esc 取消改名、不写别名），Esc 回宿主蓝框；
 *   ③ 蓝框上立即 ←/→ 进首/尾格并回蓝框、再 Enter 重进编辑、二次 Esc 清框；
 *   ④ 展开态普通编辑 Esc 不误选宿主蓝框、不造块选区；无黄色同步胶囊/残留输入焦点。
 *
 * 跑法：`VITE_QUA_TEST=1 pnpm build` 后 `QUA_NO_DEV=1 node checks/probe-mirror-esc-return.mjs`
 */
import { launch, freshPage, key, resolveBase } from '../scripts/harness.mjs'

let ok = true
const fail = (msg) => {
  ok = false
  console.error(`FAIL ${msg}`)
}
const check = (cond, msg) => {
  if (!cond) fail(msg)
}

const { base, mode, server } = await resolveBase()
const browser = await launch()
const { ctx, page, errors } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
const out = { mode }
try {
  await page.evaluate(() => window.__qua.quiet(true))

  const readState = (hostId) =>
    page.evaluate((hid) => {
      const q = window.__qua
      const ed = q.__editor
      const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
        (x) => !x.closest('[data-edit-island]'),
      )
      const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
      const active = document.activeElement
      const insideIsland = Boolean(active?.closest?.('.blk-embed-body[data-edit-island], [data-edit-island]'))
      return {
        mirrorSel: ed.mirrorSel,
        activeIsMain: q.snapshot().activeIsMain,
        activeMain: active === ed.container,
        activeTag: active?.tagName ?? '',
        activeClass: typeof active?.className === 'string' ? active.className : '',
        activeInIsland: insideIsland,
        activeTitle: Boolean(active?.classList?.contains('mirror-title')),
        activeHead: Boolean(active?.classList?.contains('mirror-head')),
        activeTail: Boolean(active?.classList?.contains('mirror-tail')),
        blockSelection: ed.bsel.hasBlockSelection(),
        blockSelectedDom: document.querySelectorAll('#editor .blk[data-blocksel="1"]').length,
        mirrorSelected: [...document.querySelectorAll('#editor .blk[data-mirror-selected="1"]')].map(
          (x) => x.dataset.blockId ?? '',
        ),
        mirrorState: row?.dataset.mirrorState ?? '',
        badgeVisible: [...document.querySelectorAll('.mirror-sync-badge[data-visible="1"]')].length,
        rangeCount: document.getSelection()?.rangeCount ?? 0,
      }
    }, hostId)

  const mirrorPoint = async (hostId, kind = 'content') => {
    const p = await page.evaluate(
      ({ hid, k }) => {
        const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
          (x) => !x.closest('[data-edit-island]'),
        )
        const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
        const target =
          k === 'title'
            ? row?.querySelector('.mirror-title')
            : row?.querySelector(':scope > .blk-flow > .tx') ??
              row?.querySelector('.mirror-title') ??
              row?.querySelector(':scope > .blk-flow')
        if (!target) return null
        const r = target.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return null
        return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }
      },
      { hid: hostId, k: kind },
    )
    if (!p) throw new Error(`找不到镜像点击点：${hostId} ${kind}`)
    return p
  }

  const assertBlue = (label, st, hostId) => {
    check(st.mirrorSel === hostId, `${label}：应还原同一宿主蓝框 mirrorSel=${JSON.stringify(st.mirrorSel)} host=${hostId}`)
    check(
      st.mirrorSelected.length === 1 && st.mirrorSelected[0] === hostId,
      `${label}：DOM 蓝框应在宿主上：${JSON.stringify(st.mirrorSelected)}`,
    )
    check(st.mirrorState === 'selected', `${label}：镜像根行应进入 selected 态：${st.mirrorState}`)
    check(st.activeIsMain && st.activeMain, `${label}：焦点应回外层编辑器容器：${JSON.stringify(st)}`)
    check(!st.activeInIsland, `${label}：不应残留岛内输入焦点：${JSON.stringify(st)}`)
    check(!st.blockSelection && st.blockSelectedDom === 0, `${label}：不应产生黄色整行块选区：${JSON.stringify(st)}`)
    check(st.badgeVisible === 0, `${label}：不应残留黄色同步胶囊：${st.badgeVisible}`)
  }

  const assertTitleEditing = (label, st) => {
    check(st.mirrorSel === null, `${label}：标题编辑时不应残留宿主蓝框：${JSON.stringify(st)}`)
    check(st.mirrorState === 'editing' && st.activeTitle && st.activeInIsland, `${label}：焦点应在原位标题编辑器：${JSON.stringify(st)}`)
    check(!st.blockSelection && st.blockSelectedDom === 0, `${label}：不应产生整行块选区：${JSON.stringify(st)}`)
  }

  /* ── ① 普通块镜像：Enter 进源块正文 → Esc 回蓝框 ── */
  const plain = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    inv('core.page/create', { name: '合成·镜像正文页' })
    const root = q.__editor.doc.roots[0]
    const stub = root.children[0]?.id
    if (!stub) throw new Error('新页应带一个空子块')
    q.focusBlock(stub, 0)
    inv('core.editor/insert-text', { text: '源正文' })
    inv('core.editor/insert-block', { blockId: stub, text: '' })
    const host = q.__editor.sel?.aBlock ?? ''
    if (!host || host === stub) throw new Error('宿主块未建出')
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: stub, label: '源正文' })
    return { src: stub, host, page: root.id }
  })
  out.plain = plain
  await page.waitForFunction(
    (hid) => Boolean(document.querySelector(`#editor .blk[data-block-id="${hid}"] .blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]`)),
    plain.host,
    { timeout: 5000 },
  )
  await page.waitForTimeout(220)

  const p1 = await mirrorPoint(plain.host, 'content')
  await page.mouse.click(p1.x, p1.y)
  await page.waitForTimeout(140)
  let st = await readState(plain.host)
  out.plainSelected = st
  check(st.mirrorSel === plain.host, `普通块镜像单击应蓝框选中宿主：${JSON.stringify(st)}`)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  st = await readState(plain.host)
  out.plainEnter = st
  check(st.mirrorSel === null, `普通块镜像 Enter 应退出蓝框进源编辑：${JSON.stringify(st)}`)
  check(st.activeInIsland && !st.activeTitle && !st.activeIsMain, `普通块镜像 Enter 应聚焦岛内源编辑器：${JSON.stringify(st)}`)

  await page.keyboard.type('X')
  await page.waitForTimeout(100)
  let srcText = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.text ?? '', plain.src)
  out.plainTyped = srcText
  check(srcText === '源正文X', `正文编辑应即时写回源块：${JSON.stringify(srcText)}`)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(plain.host)
  out.plainEsc = st
  assertBlue('普通块镜像正文 Esc', st, plain.host)
  check(!st.activeTitle && !st.activeHead && !st.activeTail, `普通块镜像正文 Esc 不应停在任何输入面：${JSON.stringify(st)}`)
  srcText = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.text ?? '', plain.src)
  check(srcText === '源正文X', `正文 Esc 退出后已输入正文应保留：${JSON.stringify(srcText)}`)

  // 蓝框上立即再 Enter → 再 Esc 仍回蓝框
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  st = await readState(plain.host)
  check(st.mirrorSel === null && st.activeInIsland, `蓝框还原后应立即能再 Enter 进编辑：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(plain.host)
  out.plainEscAgain = st
  assertBlue('普通块镜像二次 Esc 回蓝框', st, plain.host)

  /* ── ② 蓝框上 ←/→ 进首尾格并可回蓝框；二次 Esc 清框 ── */
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(160)
  st = await readState(plain.host)
  out.plainLeft = st
  check(st.activeHead, `蓝框上 ← 应进首格：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(160)
  st = await readState(plain.host)
  assertBlue('首格 Esc 回蓝框', st, plain.host)

  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(160)
  st = await readState(plain.host)
  out.plainRight = st
  check(st.activeTail, `蓝框上 → 应进尾格：${JSON.stringify(st)}`)
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(160)
  st = await readState(plain.host)
  assertBlue('尾格 ← 回蓝框', st, plain.host)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(160)
  st = await readState(plain.host)
  out.plainSecondEsc = st
  check(st.mirrorSel === null, `蓝框上再 Esc 应按既有元素取消逻辑清框：${JSON.stringify(st)}`)
  check(st.mirrorSelected.length === 0, `清框后不应残留 data-mirror-selected：${JSON.stringify(st.mirrorSelected)}`)
  check(st.mirrorState === 'idle', `清框后镜像根行应回 idle：${st.mirrorState}`)
  check(!st.blockSelection && st.blockSelectedDom === 0, `清框不应造块选区：${JSON.stringify(st)}`)
  check(!st.activeInIsland, `清框后不应残留输入焦点：${JSON.stringify(st)}`)

  /* ── ③ 页面/标签别名镜像：Enter 进标题 → Esc 取消改名并回蓝框 ── */
  const alias = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    inv('core.page/create', { name: '合成·镜像别名源' })
    const targetRoot = q.__editor.doc.roots[0]
    const child = targetRoot.children[0]?.id
    if (!child) throw new Error('别名源页应带空子块')
    q.focusBlock(child, 0)
    inv('core.editor/insert-text', { text: '别名源子块' })
    inv('core.page/create', { name: '合成·镜像别名宿主' })
    const hostRoot = q.__editor.doc.roots[0]
    const host = hostRoot.children[0]?.id
    if (!host) throw new Error('别名宿主页应带空子块')
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: targetRoot.id, label: '合成·镜像别名源' })
    return { target: targetRoot.id, host, title: '合成·镜像别名源' }
  })
  out.alias = alias
  await page.waitForFunction(
    (hid) => Boolean(document.querySelector(`#editor .blk[data-block-id="${hid}"] .mirror-title`)),
    alias.host,
    { timeout: 5000 },
  )
  await page.waitForTimeout(220)

  const p2 = await mirrorPoint(alias.host, 'title')
  await page.mouse.click(p2.x, p2.y)
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  out.aliasClick = st
  assertTitleEditing('别名标题原生单击进入编辑', st)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  assertBlue('未改标题 Esc 回蓝框', st, alias.host)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  out.aliasEnter = st
  assertTitleEditing('蓝框 Enter 进入别名标题编辑', st)

  await page.keyboard.type('改')
  await page.waitForTimeout(100)
  const titleTyped = await page.evaluate(
    (hid) => document.querySelector(`#editor .blk[data-block-id="${hid}"] .mirror-title`)?.textContent ?? '',
    alias.host,
  )
  out.aliasTyped = titleTyped
  check(titleTyped === '合成·镜像别名源改', `标题应可原位输入：${JSON.stringify(titleTyped)}`)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  out.aliasEsc = st
  assertBlue('别名镜像标题 Esc', st, alias.host)
  const aliasAfter = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.aliases ?? [], alias.target)
  const titleAfter = await page.evaluate(
    (hid) => document.querySelector(`#editor .blk[data-block-id="${hid}"] .mirror-title`)?.textContent ?? '',
    alias.host,
  )
  out.aliasAfter = { aliases: aliasAfter, titleText: titleAfter }
  check(aliasAfter.includes('合成·镜像别名源'), `标题 Esc 应取消改名、不写源别名：${JSON.stringify(aliasAfter)}`)
  check(titleAfter === '合成·镜像别名源', `标题 Esc 应还原原标题文本：${JSON.stringify(titleAfter)}`)

  // 立即再 Enter → 再 Esc 回蓝框 → 再 Esc 清框
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  check(st.mirrorSel === null && st.activeTitle, `别名蓝框还原后应立即能再 Enter 进标题：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  assertBlue('别名镜像二次 Esc 回蓝框', st, alias.host)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(160)
  st = await readState(alias.host)
  out.aliasSecondEsc = st
  check(st.mirrorSel === null && st.mirrorSelected.length === 0, `别名镜像二次 Esc 清框：${JSON.stringify(st)}`)
  check(st.mirrorState === 'idle' && !st.blockSelection && st.blockSelectedDom === 0, `别名清框应回 idle 且无块选区：${JSON.stringify(st)}`)

  /* ── ④ 展开态普通编辑 Esc 不误选宿主蓝框 ── */
  const p3 = await mirrorPoint(alias.host, 'title')
  await page.mouse.click(p3.x, p3.y)
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  assertTitleEditing('清框后标题单击重新进入编辑', st)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  assertBlue('标题 Esc 后蓝框可继续操作', st, alias.host)
  await page.keyboard.press(key('mod+.'))
  await page.waitForTimeout(240)
  const expanded = await page.evaluate((hid) => {
    const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
      (x) => !x.closest('[data-edit-island]'),
    )
    const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
    return { collapsed: row?.dataset.collapsed === '1', hasChildren: row?.dataset.hasChildren === '1' }
  }, alias.host)
  out.expanded = expanded
  check(!expanded.collapsed && expanded.hasChildren, `别名镜像应可展开：${JSON.stringify(expanded)}`)
  st = await readState(alias.host)
  out.expandedEnter = st
  check(st.mirrorSel === null && st.activeInIsland, `展开态应自动进普通源编辑：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  out.expandedEsc = st
  check(st.mirrorSel === null, `展开态普通编辑 Esc 不应误选宿主蓝框：${JSON.stringify(st)}`)
  check(st.mirrorSelected.length === 0, `展开态普通编辑 Esc 不应画宿主蓝框：${JSON.stringify(st.mirrorSelected)}`)
  check(!st.blockSelection && st.blockSelectedDom === 0, `展开态普通编辑 Esc 不应造块选区：${JSON.stringify(st)}`)
  check(!st.activeInIsland, `展开态普通编辑 Esc 不应残留岛内输入焦点：${JSON.stringify(st)}`)

  out.errors = errors
  check(errors.length === 0, `页面报错：${JSON.stringify(errors)}`)
} catch (e) {
  fail(e?.stack ?? String(e))
} finally {
  console.log(JSON.stringify(out, null, 1))
  await ctx.close().catch(() => {})
  await browser.close().catch(() => {})
  if (server) server.close()
}
console.log(ok ? 'PROBE PASS' : 'PROBE FAIL')
process.exit(ok ? 0 : 1)
