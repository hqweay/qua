/**
 * **探针：从收起／无子块自动镜像行按住拖动，走普通跨块拖选路径**
 *
 * 覆盖：
 *   ① 从镜像非交互正文／右侧空白向下、向上拖到其他行（含经过第二个镜像）；
 *   ② 反向从普通行拖入镜像；单镜像按一个宿主块选中，不选内部源行；
 *   ③ 模型块选区与 DOM 漆层一致；镜像内部不叠 blocksel／mirror-selected；
 *   ④ 单击仍只作镜像单元素框选；
 *   ⑤ 展开镜像后内部照常走普通编辑文本选区。
 *
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-mirror-drag-range.mjs`
 */
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'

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
  const ids = await page.evaluate(() => {
    const q = window.__qua
    const inv = (n, a = {}) => q.invoke(n, a)
    const sel = () => q.__editor.sel?.aBlock ?? ''
    inv('core.page/create')
    const root = q.__editor.doc.roots[0].id
    const stub = q.__editor.doc.roots[0].children[0]?.id
    if (!stub) throw new Error('new page should have an empty first child')
    q.focusBlock(stub, 0)
    inv('core.editor/insert-text', { text: '上邻行' })
    const addAfter = (prev, text) => {
      inv('core.editor/insert-block', { blockId: prev, text })
      const id = sel()
      if (!id || id === prev) throw new Error(`insert-block after ${prev} failed`)
      return id
    }
    const hostA = addAfter(stub, '')
    const middle = addAfter(hostA, '中间行')
    const hostB = addAfter(middle, '')
    const bottom = addAfter(hostB, '下行')
    const srcA = addAfter(bottom, '源一（有子块）')
    const srcB = addAfter(srcA, '源二（叶子）')
    q.focusBlock(srcA, 0)
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '源一的子块' })
    const childA = sel()
    // 自动镜像＝正文只有一枚普通块引用；宿主自有子块/附文都不算
    q.focusBlock(hostA, 0)
    q.__editor.insert.insertRef({ to: srcA, label: '源一（有子块）' })
    q.focusBlock(hostB, 0)
    q.__editor.insert.insertRef({ to: srcB, label: '源二（叶子）' })
    return { root, top: stub, hostA, middle, hostB, bottom, srcA, childA, srcB }
  })
  out.ids = ids
  await page.waitForFunction(
    () => document.querySelectorAll('#editor .blk[data-mirror="auto"][data-embed="1"]').length === 2,
    undefined,
    { timeout: 5000 },
  )
  await page.waitForTimeout(300)

  const mirrorPoint = async (hostId, where) => {
    const p = await page.evaluate(
      ({ hid, kind }) => {
        const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
          (x) => !x.closest('[data-edit-island]'),
        )
        if (!host) return null
        const row = host.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
        if (!row) return null
        const target = kind === 'blank' ? row.querySelector(':scope > .blk-flow') ?? row : row.querySelector(':scope > .blk-flow > .tx') ?? row
        const r = target.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return null
        const x = kind === 'blank' ? r.right - 24 : r.left + Math.min(r.width / 2, 40)
        const y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        return {
          x,
          y,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          hit: hit ? `${hit.tagName}.${String(hit.className)}` : null,
        }
      },
      { hid: hostId, kind: where },
    )
    if (!p) throw new Error(`no mirror point: ${hostId} ${where}`)
    return p
  }

  const normalPoint = async (id, where = 'content') => {
    const p = await page.evaluate(
      ({ bid, kind }) => {
        const blk = [...document.querySelectorAll(`#editor .blk[data-block-id="${bid}"]`)].find(
          (x) => !x.closest('[data-edit-island]'),
        )
        const flow = blk?.querySelector(':scope > .blk-flow')
        const target = kind === 'blank' ? flow : flow?.querySelector(':scope > .tx') ?? blk
        if (!target) return null
        const r = target.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return null
        const x = kind === 'blank' ? r.right - 24 : r.left + Math.min(r.width / 2, 30)
        const y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        return { x, y, hit: hit ? `${hit.tagName}.${String(hit.className)}` : null }
      },
      { bid: id, kind: where },
    )
    if (!p) throw new Error(`no normal point: ${id} ${where}`)
    return p
  }

  const clearSelections = () =>
    page.evaluate(() => {
      const ed = window.__qua.__editor
      ed.bsel.endMouseSelect()
      ed.bsel.clearBlockSelection()
      ed.clearMirrorSelection()
      document.getSelection()?.removeAllRanges()
    })

  const readState = () =>
    page.evaluate(() => {
      const ed = window.__qua.__editor
      const own = (el) => !el.closest('[data-edit-island]')
      const blocksel = [...document.querySelectorAll('#editor .blk[data-blocksel="1"]')]
        .filter(own)
        .map((el) => el.dataset.blockId)
      const innerBlocksel = [...document.querySelectorAll('#editor .blk-embed-body .blk[data-blocksel="1"]')].length
      const mirrorSelected = [...document.querySelectorAll('#editor .blk[data-mirror-selected="1"]')].map(
        (el) => el.dataset.blockId,
      )
      const ringSelected = [...document.querySelectorAll('.blk-embed-body .blk[data-mirror-state="selected"]')].length
      const ds = document.getSelection()
      let selInMirror = false
      if (ds && ds.rangeCount > 0 && ds.anchorNode) {
        const el = ds.anchorNode instanceof Element ? ds.anchorNode : ds.anchorNode.parentElement
        selInMirror = Boolean(el?.closest('.blk-embed-body'))
      }
      return {
        ids: ed.bsel.blockSelectionIds(),
        blocksel,
        innerBlocksel,
        mirrorSelected,
        ringSelected,
        mirrorSel: ed.mirrorSel,
        dragClass: ed.container.classList.contains('blocksel-drag'),
        selectionRanges: ds?.rangeCount ?? 0,
        selInMirror,
      }
    })

  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    const steps = 14
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * i) / steps,
        from.y + ((to.y - from.y) * i) / steps,
      )
    }
    await page.waitForTimeout(40)
    await page.mouse.up()
    await page.waitForTimeout(100)
  }

  const expectIds = (label, state, expected) => {
    const got = state.ids
    const same = got.length === expected.length && got.every((id, i) => id === expected[i])
    check(same, `${label}：模型块选区应为 ${JSON.stringify(expected)}，实际 ${JSON.stringify(got)}`)
    const paintedSame =
      state.blocksel.length === expected.length && state.blocksel.every((id, i) => id === expected[i])
    check(paintedSame, `${label}：DOM data-blocksel 应与模型同集，实际 ${JSON.stringify(state.blocksel)}`)
    check(state.innerBlocksel === 0, `${label}：镜像内部不得再染 data-blocksel（叠色），实际 ${state.innerBlocksel}`)
    check(state.mirrorSelected.length === 0, `${label}：拖选态不得保留 mirror-selected：${JSON.stringify(state.mirrorSelected)}`)
    check(state.ringSelected === 0, `${label}：拖选态不得保留镜像贴合框选中态，实际 ${state.ringSelected}`)
    check(state.mirrorSel === null, `${label}：拖选态 mirrorSel 应为空，实际 ${state.mirrorSel}`)
    check(!state.dragClass, `${label}：松手后不应残留 blocksel-drag`)
    check(!state.selInMirror, `${label}：DOM 文本选区不得落进镜像内部`)
  }

  // ① 从镜像正文按下，向下拖到第二个镜像（经过中间普通行；终点落在镜像内部）
  await clearSelections()
  await drag(await mirrorPoint(ids.hostA, 'content'), await mirrorPoint(ids.hostB, 'content'))
  const downToMirror = await readState()
  out.downToMirror = downToMirror
  expectIds('镜像A正文→向下拖到镜像B', downToMirror, [ids.hostA, ids.middle, ids.hostB])

  // ② 从镜像右侧空白按下，向上拖到上邻普通行
  await clearSelections()
  out.blankA = await mirrorPoint(ids.hostA, 'blank')
  out.topPoint = await normalPoint(ids.top)
  await drag(await mirrorPoint(ids.hostA, 'blank'), await normalPoint(ids.top))
  const upFromBlank = await readState()
  out.upFromBlank = upFromBlank
  expectIds('镜像A空白→向上拖到上邻行', upFromBlank, [ids.top, ids.hostA])

  // ③ 从更下面的镜像空白向上拖，跨过多个镜像/普通行到上邻行
  await clearSelections()
  await drag(await mirrorPoint(ids.hostB, 'blank'), await normalPoint(ids.top))
  const upAcross = await readState()
  out.upAcross = upAcross
  expectIds('镜像B空白→向上跨多行到顶行', upAcross, [ids.top, ids.hostA, ids.middle, ids.hostB])

  // ④ 反向：从普通行空白按下，向下跨入镜像B正文（终点在镜像内部）
  await clearSelections()
  out.topBlank = await normalPoint(ids.top, 'blank')
  await drag(out.topBlank, await mirrorPoint(ids.hostB, 'content'))
  const reverseIn = await readState()
  out.reverseIn = reverseIn
  expectIds('顶行→向下跨入镜像B', reverseIn, [ids.top, ids.hostA, ids.middle, ids.hostB])

  // ⑤ 反向向上：从下邻普通行空白按下，向上拖入镜像A正文
  await clearSelections()
  await drag(await normalPoint(ids.bottom, 'blank'), await mirrorPoint(ids.hostA, 'content'))
  const reverseUp = await readState()
  out.reverseUp = reverseUp
  expectIds('下行→向上跨入镜像A', reverseUp, [ids.hostA, ids.middle, ids.hostB, ids.bottom])

  // ⑥ 单镜像内小幅拖动：仍按一个宿主块选中，不落到内部源块
  await clearSelections()
  const pA = await mirrorPoint(ids.hostA, 'content')
  await drag(pA, { x: pA.x + 28, y: pA.y })
  const singleDrag = await readState()
  out.singleDrag = singleDrag
  expectIds('单镜像内拖动', singleDrag, [ids.hostA])

  // ⑦ 单击镜像正文：仍只作镜像单元素框选
  await clearSelections()
  await page.mouse.click(pA.x, pA.y)
  await page.waitForTimeout(140)
  const singleClick = await readState()
  out.singleClick = singleClick
  check(singleClick.mirrorSel === ids.hostA, `单击应只框选宿主镜像：mirrorSel=${singleClick.mirrorSel}`)
  check(singleClick.ids.length === 0, `单击不应建立块选区：${JSON.stringify(singleClick.ids)}`)
  check(
    singleClick.mirrorSelected.length === 1 && singleClick.mirrorSelected[0] === ids.hostA,
    `单击应标 data-mirror-selected 于宿主：${JSON.stringify(singleClick.mirrorSelected)}`,
  )
  check(singleClick.ringSelected === 1, `单击应显示贴合蓝框：${singleClick.ringSelected}`)
  check(singleClick.blocksel.length === 0, `单击不应染整行 blocksel 底：${JSON.stringify(singleClick.blocksel)}`)

  // ⑦b 单击镜像右侧空白：仍落宿主尾格光标（首尾落点不被拖选入口吞掉）
  await clearSelections()
  const blankB = await mirrorPoint(ids.hostB, 'blank')
  await page.mouse.click(blankB.x, blankB.y)
  await page.waitForTimeout(140)
  const blankClick = await page.evaluate((hid) => {
    const ed = window.__qua.__editor
    const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
      (x) => !x.closest('[data-edit-island]'),
    )
    const active = document.activeElement
    return {
      blockIds: ed.bsel.blockSelectionIds(),
      mirrorSel: ed.mirrorSel,
      activeClass: active ? String(active.className) : '',
      inHostTail: Boolean(active && host?.contains(active) && active.classList.contains('mirror-tail')),
    }
  }, ids.hostB)
  out.blankClick = blankClick
  check(blankClick.blockIds.length === 0, `空白单击不应起块选区：${JSON.stringify(blankClick.blockIds)}`)
  check(blankClick.mirrorSel === null, `空白单击落尾格时不应保留镜像框选：${blankClick.mirrorSel}`)
  check(blankClick.inHostTail, `空白单击应落到宿主尾格：${JSON.stringify(blankClick)}`)

  // ⑧ 展开镜像后：内部照常普通编辑选区（不再是原子框选）
  await clearSelections()
  const foldPoint = await page.evaluate((hid) => {
    const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
      (x) => !x.closest('[data-edit-island]'),
    )
    const fold = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"] > .left > .fold')
    if (!fold) return null
    const r = fold.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, ids.hostA)
  if (!foldPoint) fail('镜像A找不到折叠钮')
  else {
    await page.mouse.click(foldPoint.x, foldPoint.y)
    await page.waitForTimeout(220)
  }
  const expanded = await page.evaluate(
    ({ hid, cid }) => {
      const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
        (x) => !x.closest('[data-edit-island]'),
      )
      const row = host?.querySelector('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="0"]')
      const child = host?.querySelector(`.blk-embed-body[data-embed-body="mirror"] .blk[data-block-id="${cid}"]`)
      return { collapsed: row?.dataset.collapsed === '1', childVisible: Boolean(child) }
    },
    { hid: ids.hostA, cid: ids.childA },
  )
  out.expanded = expanded
  check(!expanded.collapsed && expanded.childVisible, `折叠钮应展开镜像A：${JSON.stringify(expanded)}`)

  const innerPoints = await page.evaluate(
    ({ hid, sid, cid }) => {
      const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
        (x) => !x.closest('[data-edit-island]'),
      )
      const root = host?.querySelector(`.blk-embed-body .blk[data-block-id="${sid}"] > .blk-flow > .tx`)
      const child = host?.querySelector(`.blk-embed-body .blk[data-block-id="${cid}"] > .blk-flow > .tx`)
      const pt = (el) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + Math.min(r.width / 2, 20), y: r.top + r.height / 2 }
      }
      return { root: pt(root), child: pt(child) }
    },
    { hid: ids.hostA, sid: ids.srcA, cid: ids.childA },
  )
  if (!innerPoints.root || !innerPoints.child) fail(`展开后镜像内缺少文本点：${JSON.stringify(innerPoints)}`)
  else {
    await clearSelections()
    await drag(innerPoints.root, innerPoints.child)
    const editSel = await page.evaluate(({ hid }) => {
      const ed = window.__qua.__editor
      const host = [...document.querySelectorAll(`#editor .blk[data-block-id="${hid}"]`)].find(
        (x) => !x.closest('[data-edit-island]'),
      )
      const ds = document.getSelection()
      const anchorEl =
        ds?.anchorNode instanceof Element ? ds.anchorNode : ds?.anchorNode?.parentElement ?? null
      return {
        blockIds: ed.bsel.blockSelectionIds(),
        mirrorSel: ed.mirrorSel,
        rangeCount: ds?.rangeCount ?? 0,
        collapsed: ds?.isCollapsed ?? true,
        inInner: Boolean(anchorEl?.closest('.blk-embed-body') && host?.contains(anchorEl)),
      }
    }, { hid: ids.hostA })
    out.expandedEditSelection = editSel
    check(editSel.blockIds.length === 0, `展开后内部拖选不应冒成外层块选区：${JSON.stringify(editSel.blockIds)}`)
    check(editSel.mirrorSel === null, `展开后不应保留镜像框选：${editSel.mirrorSel}`)
    check(editSel.rangeCount > 0 && editSel.inInner, `展开后内部拖选应留下原生文本选区：${JSON.stringify(editSel)}`)
  }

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
