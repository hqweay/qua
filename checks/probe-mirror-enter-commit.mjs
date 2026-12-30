/**
 * 探针：**折叠/无子项镜像蓝框 → Enter 原位编辑 → 第二次普通 Enter 提交并回宿主蓝框**。
 *
 * 实键覆盖：
 *   · 有子块折叠镜像源正文、无子块镜像源正文、页面/标签别名标题、正文中间插入；
 *   · Enter 提交退出回同一宿主蓝框，不分行、不建子块、不改折叠/树结构；
 *   · 标题 Enter 提交改名 vs Esc 取消；正文/标题撤销；保存后重开内容与树结构；
 *   · 展开态/普通块 Enter 原逻辑保持，组合键不拦截。
 *
 * 跑法：`VITE_QUA_TEST=1 vite build` 后
 *   `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-mirror-enter-commit.mjs`
 */
import { launch, freshPage, key, reopenPage, resolveBase } from '../scripts/harness.mjs'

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
let { ctx, page, errors } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
const out = { mode }

const readState = (hostId) =>
  page.evaluate((hid) => {
    const q = window.__qua
    const ed = q.__editor
    const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
      (x) => !x.closest('[data-edit-island]'),
    )
    const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
    const active = document.activeElement
    return {
      mirrorSel: ed.mirrorSel,
      mirrorSelected: [...document.querySelectorAll('#editor .blk[data-mirror-selected="1"]')].map(
        (x) => x.dataset.blockId ?? '',
      ),
      mirrorState: row?.dataset.mirrorState ?? '',
      collapsed: row?.dataset.collapsed === '1',
      hasChildren: row?.dataset.hasChildren === '1',
      activeIsMain: q.snapshot().activeIsMain,
      activeMain: active === ed.container,
      activeInIsland: Boolean(active?.closest?.('.blk-embed-body[data-edit-island], [data-edit-island]')),
      activeTitle: Boolean(active?.classList?.contains('mirror-title')),
      activeClass: typeof active?.className === 'string' ? active.className : '',
      activeEditorMirrorBody: Boolean(q.activeEditor()?.mirrorBody),
      blockSelection: ed.bsel.hasBlockSelection(),
      blockSelectedDom: document.querySelectorAll('#editor .blk[data-blocksel="1"]').length,
      badgeVisible: document.querySelectorAll('.mirror-sync-badge[data-visible="1"]').length,
      rangeCount: document.getSelection()?.rangeCount ?? 0,
    }
  }, hostId)

const treeInfo = (ids) =>
  page.evaluate((targetIds) => {
    const q = window.__qua
    const raw = q.__editor.store.blocks
    const nodes = []
    const walk = (list, parent) => {
      for (const b of list ?? []) {
        nodes.push({
          id: b.id,
          parent,
          children: (b.children ?? []).map((c) => c.id),
          deleted: Boolean(b.props?._deletedAt),
        })
        walk(b.children ?? [], b.id)
      }
    }
    walk(raw, null)
    const all = q.allBlocks()
    const picked = {}
    for (const id of targetIds) {
      const n = nodes.find((x) => x.id === id)
      const a = all.find((x) => x.id === id)
      picked[id] = {
        parent: n?.parent ?? null,
        children: n?.children ?? [],
        text: a?.text ?? '',
        aliases: a?.aliases ?? [],
        lists: a?.lists ?? [],
      }
    }
    return {
      count: nodes.length,
      liveCount: nodes.filter((n) => !n.deleted).length,
      picked,
      pageIds: all.filter((b) => b.lists.includes('page')).map((b) => b.id),
    }
  }, ids)

const clickMirror = async (hostId, kind = 'content') => {
  const p = await page.evaluate(
    async ({ hid, k }) => {
      const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
        (x) => !x.closest('[data-edit-island]'),
      )
      host?.scrollIntoView({ block: 'center' })
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
      const target =
        k === 'title'
          ? row?.querySelector('.mirror-title')
          : row?.querySelector(':scope > .blk-flow > .tx') ?? row?.querySelector('.mirror-title') ?? row?.querySelector(':scope > .blk-flow')
      if (!target) return null
      const r = target.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return null
      return { x: r.left + Math.min(r.width / 2, 36), y: r.top + r.height / 2 }
    },
    { hid: hostId, k: kind },
  )
  if (!p) throw new Error(`找不到镜像点击点：${hostId} ${kind}`)
  await page.mouse.click(p.x, p.y)
  await page.waitForTimeout(180)
}

const assertBlue = (label, st, hostId) => {
  check(st.mirrorSel === hostId, `${label}：应回同一宿主蓝框：${JSON.stringify(st)}`)
  check(st.mirrorSelected.length === 1 && st.mirrorSelected[0] === hostId, `${label}：蓝框 DOM 应在宿主：${JSON.stringify(st.mirrorSelected)}`)
  check(st.mirrorState === 'selected', `${label}：镜像根行应为 selected：${st.mirrorState}`)
  check(st.activeIsMain && st.activeMain, `${label}：焦点应回外层容器：${JSON.stringify(st)}`)
  check(!st.activeInIsland && !st.activeTitle, `${label}：不应残留输入焦点：${JSON.stringify(st)}`)
  check(!st.blockSelection && st.blockSelectedDom === 0, `${label}：不应造块选区：${JSON.stringify(st)}`)
  check(st.badgeVisible === 0, `${label}：不应残留黄色同步胶囊：${st.badgeVisible}`)
}

const assertTitleEditing = (label, st) => {
  check(st.mirrorSel === null, `${label}：标题编辑时不应残留宿主蓝框：${JSON.stringify(st)}`)
  check(st.mirrorState === 'editing' && st.activeTitle && st.activeInIsland, `${label}：焦点应在原位标题编辑器：${JSON.stringify(st)}`)
  check(!st.blockSelection && st.blockSelectedDom === 0, `${label}：不应产生整行块选区：${JSON.stringify(st)}`)
}

try {
  await page.evaluate(() => window.__qua.quiet(true))

  /* ── 合成数据：有子块源 + 无子块源 + 宿主页 ── */
  const fx = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    inv('core.page/create', { name: '合成·Enter 宿主页' })
    const root = q.__editor.doc.roots[0]
    const stub = root.children[0]?.id
    if (!stub) throw new Error('宿主页应带空子块')
    q.focusBlock(stub, 0)
    inv('core.editor/insert-text', { text: '有子源甲乙丙' })
    const srcFold = stub
    // 给有子源加子块
    q.focusBlock(srcFold, 0)
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '折叠子块' })
    const childId = q.__editor.sel?.aBlock ?? ''
    // 新建普通块
    const addAfter = (prev, text) => {
      inv('core.editor/insert-block', { blockId: prev, text })
      return q.__editor.sel?.aBlock ?? ''
    }
    const hostFold = addAfter(srcFold, '')
    const srcLeaf = addAfter(hostFold, '无子源丁戊己')
    const hostLeaf = addAfter(srcLeaf, '')
    const normal = addAfter(hostLeaf, '普通块庚辛')
    const srcExpand = addAfter(normal, '展开源子丑寅')
    q.focusBlock(srcExpand, 0)
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '展开子块' })
    const expandChild = q.__editor.sel?.aBlock ?? ''
    const hostExpand = addAfter(srcExpand, '')
    const srcCombo = addAfter(hostExpand, '组合键源卯辰巳')
    const hostCombo = addAfter(srcCombo, '')
    // 宿主块插单枚引用 → 自动镜像
    q.focusBlock(hostFold, 0)
    q.__editor.insert.insertRef({ to: srcFold, label: '有子源甲乙丙' })
    q.focusBlock(hostLeaf, 0)
    q.__editor.insert.insertRef({ to: srcLeaf, label: '无子源丁戊己' })
    q.focusBlock(hostExpand, 0)
    q.__editor.insert.insertRef({ to: srcExpand, label: '展开源子丑寅' })
    q.focusBlock(hostCombo, 0)
    q.__editor.insert.insertRef({ to: srcCombo, label: '组合键源卯辰巳' })
    return { pageId: root.id, srcFold, childId, hostFold, srcLeaf, hostLeaf, normal, srcExpand, expandChild, hostExpand, srcCombo, hostCombo }
  })
  out.fx = fx
  await page.waitForFunction(
    (ids) =>
      ids.every((id) =>
        Boolean(document.querySelector(`#editor .blk[data-block-id="${id}"] .blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]`)),
      ),
    [fx.hostFold, fx.hostLeaf, fx.hostExpand, fx.hostCombo],
    { timeout: 5000 },
  )
  await page.waitForTimeout(220)

  /* ── ① 有子块折叠镜像源正文：蓝框 Enter → 中间插入 → Enter 提交回蓝框 ── */
  let baseTree = await treeInfo([fx.srcFold, fx.childId, fx.hostFold, fx.hostLeaf, fx.srcLeaf])
  out.baseTree = baseTree
  await clickMirror(fx.hostFold, 'content')
  let st = await readState(fx.hostFold)
  check(st.mirrorSel === fx.hostFold, `有子源单击应蓝框选中：${JSON.stringify(st)}`)
  check(st.collapsed && st.hasChildren, `有子源镜像应默认折叠：${JSON.stringify(st)}`)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  st = await readState(fx.hostFold)
  out.foldEnter = st
  check(st.mirrorSel === null && st.activeInIsland && !st.activeTitle, `有子源 Enter 应进源正文编辑：${JSON.stringify(st)}`)
  check(st.activeEditorMirrorBody, `活动编辑器应是镜像体岛：${JSON.stringify(st)}`)

  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('中')
  await page.waitForTimeout(100)
  let info = await treeInfo([fx.srcFold])
  out.foldTyped = info.picked[fx.srcFold].text
  check(info.picked[fx.srcFold].text === '有子源甲乙中丙', `正文中间应可输入：${JSON.stringify(out.foldTyped)}`)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  st = await readState(fx.hostFold)
  out.foldCommitted = st
  assertBlue('有子源正文 Enter 提交', st, fx.hostFold)
  check(st.collapsed && st.hasChildren, `Enter 提交不应改变折叠/子块：${JSON.stringify(st)}`)
  let afterTree = await treeInfo([fx.srcFold, fx.childId, fx.hostFold])
  out.foldAfterTree = afterTree
  check(afterTree.count === baseTree.count, `有子源 Enter 不应拆块/建块：${afterTree.count} !== ${baseTree.count}`)
  check(afterTree.picked[fx.srcFold].text === '有子源甲乙中丙', `提交后源正文应保存：${JSON.stringify(afterTree.picked[fx.srcFold].text)}`)
  check(
    afterTree.picked[fx.srcFold].children.length === 1 && afterTree.picked[fx.srcFold].children[0] === fx.childId,
    `有子源子块结构应不变：${JSON.stringify(afterTree.picked[fx.srcFold].children)}`,
  )

  await page.keyboard.press(key('mod+z'))
  await page.waitForTimeout(220)
  info = await treeInfo([fx.srcFold, fx.childId])
  out.foldUndo = info.picked[fx.srcFold]
  check(info.picked[fx.srcFold].text === '有子源甲乙丙', `正文提交后撤销应还原内容：${JSON.stringify(info.picked[fx.srcFold].text)}`)
  check(info.count === baseTree.count, `撤销不应改树结构：${info.count} !== ${baseTree.count}`)
  check(info.picked[fx.srcFold].children[0] === fx.childId, `撤销后子块仍在：${JSON.stringify(info.picked[fx.srcFold].children)}`)

  /* ── ② 无子块镜像源正文：蓝框 Enter → 中间插入 → Enter 提交回蓝框 ── */
  await clickMirror(fx.hostLeaf, 'content')
  st = await readState(fx.hostLeaf)
  check(st.mirrorSel === fx.hostLeaf, `无子源单击应蓝框选中：${JSON.stringify(st)}`)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  st = await readState(fx.hostLeaf)
  out.leafEnter = st
  check(st.mirrorSel === null && st.activeInIsland && !st.activeTitle, `无子源 Enter 应进源正文编辑：${JSON.stringify(st)}`)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('中')
  await page.waitForTimeout(80)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  st = await readState(fx.hostLeaf)
  out.leafCommitted = st
  assertBlue('无子源正文 Enter 提交', st, fx.hostLeaf)
  afterTree = await treeInfo([fx.srcLeaf, fx.hostLeaf])
  out.leafAfterTree = afterTree
  check(afterTree.count === baseTree.count, `无子源 Enter 不应拆块/建块：${afterTree.count} !== ${baseTree.count}`)
  check(afterTree.picked[fx.srcLeaf].text === '无子源丁戊中己', `无子源中间编辑应提交保存：${JSON.stringify(afterTree.picked[fx.srcLeaf].text)}`)
  check(afterTree.picked[fx.srcLeaf].children.length === 0, `无子源不应长出子块：${JSON.stringify(afterTree.picked[fx.srcLeaf].children)}`)
  await page.keyboard.press(key('mod+z'))
  await page.waitForTimeout(220)
  info = await treeInfo([fx.srcLeaf])
  out.leafUndo = info.picked[fx.srcLeaf]
  check(info.picked[fx.srcLeaf].text === '无子源丁戊己', `无子源撤销应还原：${JSON.stringify(info.picked[fx.srcLeaf].text)}`)
  check(info.count === baseTree.count, `无子源撤销不应改树结构：${info.count} !== ${baseTree.count}`)

  /* ── ③ 页面/标签别名标题：Enter 提交回蓝框；Esc 取消；撤销 ── */
  const alias = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    inv('core.page/create', { name: '合成·Enter 标题源页' })
    const targetRoot = q.__editor.doc.roots[0]
    const child = targetRoot.children[0]?.id
    if (!child) throw new Error('标题源页应带空子块')
    q.focusBlock(child, 0)
    inv('core.editor/insert-text', { text: '标题源子块' })
    inv('core.page/create', { name: '合成·Enter 标题宿主页' })
    const hostRoot = q.__editor.doc.roots[0]
    const host = hostRoot.children[0]?.id
    if (!host) throw new Error('标题宿主页应带空子块')
    q.focusBlock(host, 0)
    q.__editor.insert.insertRef({ to: targetRoot.id, label: '合成·Enter 标题源页' })
    return { target: targetRoot.id, child, host, pageId: hostRoot.id, alias: '合成·Enter 标题源页' }
  })
  out.alias = alias
  await page.waitForFunction(
    (hid) => Boolean(document.querySelector(`#editor .blk[data-block-id="${hid}"] .mirror-title`)),
    alias.host,
    { timeout: 5000 },
  )
  await page.waitForTimeout(220)
  const aliasBase = await treeInfo([alias.target, alias.child, alias.host])
  out.aliasBase = aliasBase

  await clickMirror(alias.host, 'title')
  st = await readState(alias.host)
  assertTitleEditing('标题原生单击直接进入原位编辑', st)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  assertBlue('标题直点后 Esc 回蓝框', st, alias.host)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  st = await readState(alias.host)
  out.titleEnter = st
  assertTitleEditing('蓝框 Enter 进入标题编辑', st)
  await page.keyboard.type('改')
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  st = await readState(alias.host)
  out.titleCommitted = st
  assertBlue('标题 Enter 提交', st, alias.host)
  check(st.collapsed && st.hasChildren, `标题 Enter 提交不应改折叠/子块：${JSON.stringify(st)}`)
  info = await treeInfo([alias.target, alias.child])
  out.titleAfter = info.picked[alias.target]
  check(info.picked[alias.target].aliases.includes(`${alias.alias}改`), `标题 Enter 应提交改名：${JSON.stringify(info.picked[alias.target].aliases)}`)
  check(info.picked[alias.target].children[0] === alias.child && info.count === aliasBase.count, `标题提交不应改树结构：${info.count} / ${JSON.stringify(info.picked[alias.target].children)}`)
  const titleText = await page.evaluate(
    (hid) => document.querySelector(`#editor .blk[data-block-id="${hid}"] .mirror-title`)?.textContent ?? '',
    alias.host,
  )
  check(titleText === `${alias.alias}改`, `标题文本应更新为提交值：${JSON.stringify(titleText)}`)

  await page.keyboard.press(key('mod+z'))
  await page.waitForTimeout(220)
  info = await treeInfo([alias.target, alias.child])
  out.titleUndo = info.picked[alias.target]
  check(info.picked[alias.target].aliases.includes(alias.alias), `标题提交后撤销应还原别名：${JSON.stringify(info.picked[alias.target].aliases)}`)
  check(info.count === aliasBase.count, `标题撤销不应改树结构：${info.count} !== ${aliasBase.count}`)

  // Esc 仍取消标题，不提交
  await clickMirror(alias.host, 'title')
  st = await readState(alias.host)
  assertTitleEditing('标题单击进入取消测试', st)
  await page.keyboard.type('错')
  await page.waitForTimeout(80)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  out.titleEsc = st
  assertBlue('标题 Esc 取消回蓝框', st, alias.host)
  info = await treeInfo([alias.target])
  check(info.picked[alias.target].aliases.includes(alias.alias) && !info.picked[alias.target].aliases.some((a) => a.endsWith('错')), `Esc 应取消标题不写别名：${JSON.stringify(info.picked[alias.target].aliases)}`)

  // 标题编辑中的组合键不拦截（Shift+Enter 不提交、不退出、不回蓝框）
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  await page.keyboard.type('组')
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  out.titleShiftEnter = st
  check(st.activeTitle && st.mirrorSel === null && st.mirrorState === 'editing', `标题 Shift+Enter 不应被新逻辑拦截提交/退出：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(160)
  st = await readState(alias.host)
  assertBlue('标题组合键后 Esc 取消回蓝框', st, alias.host)
  info = await treeInfo([alias.target])
  check(info.picked[alias.target].aliases.includes(alias.alias), `标题组合键后 Esc 不应写入别名：${JSON.stringify(info.picked[alias.target].aliases)}`)

  /* ── ④ 展开态 / 普通块 / 组合键 Enter 原逻辑保持 ── */
  await page.evaluate((id) => window.__qua.invoke('core.page/open', { pageId: id }), fx.pageId)
  await page.waitForTimeout(260)
  // 普通块 Enter 原逻辑：仍拆出新块
  const beforeNormal = await treeInfo([fx.normal])
  await page.evaluate((id) => window.__qua.focusBlock(id, 2), fx.normal)
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  const afterNormal = await treeInfo([fx.normal])
  out.normalEnter = { before: beforeNormal.count, after: afterNormal.count }
  check(afterNormal.count === beforeNormal.count + 1, `普通块 Enter 应仍拆块：${JSON.stringify(out.normalEnter)}`)

  // 无子镜像：Shift+Enter 组合键不拦截（仍走原 insert-child，不退出回蓝框）
  await clickMirror(fx.hostCombo, 'content')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  const beforeShift = await treeInfo([fx.srcCombo])
  await page.keyboard.press('Shift+Enter')
  await page.waitForTimeout(180)
  st = await readState(fx.hostCombo)
  const afterShift = await treeInfo([fx.srcCombo])
  out.shiftEnter = { state: st, before: beforeShift.count, after: afterShift.count }
  check(st.mirrorSel === null && st.activeInIsland && !st.activeTitle, `组合键 Shift+Enter 不应被新逻辑退出回蓝框：${JSON.stringify(st)}`)
  check(afterShift.count > beforeShift.count, `Shift+Enter 应保持原逻辑建子块：${JSON.stringify(out.shiftEnter)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(140)

  // 展开态普通 Enter 原逻辑：不返回蓝框
  await clickMirror(fx.hostExpand, 'content')
  await page.keyboard.press(key('mod+.'))
  await page.waitForTimeout(240)
  st = await readState(fx.hostExpand)
  out.expandedEnterBefore = st
  check(st.mirrorSel === null && st.activeInIsland && !st.activeTitle, `展开应自动进普通源编辑：${JSON.stringify(st)}`)
  const beforeExpandedEnter = await treeInfo([fx.srcExpand])
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  st = await readState(fx.hostExpand)
  const afterExpandedEnter = await treeInfo([fx.srcExpand])
  out.expandedEnterAfter = { state: st, before: beforeExpandedEnter.count, after: afterExpandedEnter.count }
  check(st.mirrorSel === null, `展开态 Enter 不应误回蓝框：${JSON.stringify(st)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(140)

  /* ── ⑤ 保存后内容与树结构：最后一次提交不撤销，重开验证 ── */
  // 用无子源再提交一次
  await clickMirror(fx.hostLeaf, 'content')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('终')
  await page.waitForTimeout(80)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  st = await readState(fx.hostLeaf)
  out.savedStateBefore = st
  assertBlue('保存前无子源 Enter 提交', st, fx.hostLeaf)
  // 标题也提交一次用于持久化
  await page.evaluate((id) => window.__qua.invoke('core.page/open', { pageId: id }), alias.pageId)
  await page.waitForTimeout(240)
  await clickMirror(alias.host, 'title')
  st = await readState(alias.host)
  assertTitleEditing('保存前标题单击直接进入编辑', st)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(180)
  st = await readState(alias.host)
  assertBlue('保存前标题 Esc 回蓝框', st, alias.host)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(140)
  st = await readState(alias.host)
  assertTitleEditing('保存前蓝框 Enter 进入标题编辑', st)
  await page.keyboard.type('存')
  await page.waitForTimeout(80)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)
  st = await readState(alias.host)
  assertBlue('保存前标题 Enter 提交', st, alias.host)
  const beforeReopen = await treeInfo([fx.srcLeaf, alias.target, alias.child, fx.srcFold])
  out.beforeReopen = beforeReopen
  check(beforeReopen.picked[fx.srcLeaf].text === '无子源丁戊终己', `保存前无子源内容应为终稿：${JSON.stringify(beforeReopen.picked[fx.srcLeaf].text)}`)
  check(beforeReopen.picked[alias.target].aliases.includes(`${alias.alias}存`), `保存前标题应为终稿：${JSON.stringify(beforeReopen.picked[alias.target].aliases)}`)
  // 真正关页重开，从 localStorage 复原同一份库
  ;({ ctx, page, errors } = await reopenPage(browser, ctx, base, page))
  await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15000 })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(250)
  const reopened = await treeInfo([fx.srcLeaf, alias.target, alias.child, fx.srcFold])
  out.reopened = reopened
  check(reopened.picked[fx.srcLeaf].text === '无子源丁戊终己', `重开后无子源内容应保留：${JSON.stringify(reopened.picked[fx.srcLeaf].text)}`)
  check(reopened.picked[alias.target].aliases.includes(`${alias.alias}存`), `重开后标题提交应保留：${JSON.stringify(reopened.picked[alias.target].aliases)}`)
  check(reopened.picked[alias.target].children[0] === alias.child, `重开后标题子块结构应保留：${JSON.stringify(reopened.picked[alias.target].children)}`)
  check(reopened.picked[fx.srcFold].children[0] === fx.childId, `重开后有子源子块结构应保留：${JSON.stringify(reopened.picked[fx.srcFold].children)}`)
  check(reopened.count === beforeReopen.count, `重开后树块数应保持不变：${reopened.count} !== ${beforeReopen.count}`)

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
