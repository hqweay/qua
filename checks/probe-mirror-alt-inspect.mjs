/**
 * **探针：镜像里的引用 / 行内标签 / 块标签 / 实例在 ⌥+点击下只开一次正确面板**
 *
 * 三件事（全部走真实鼠标事件与物理 Alt 键）：
 *   ① 普通行与镜像里的 `data-ref-to`（页引用、行内标签、行尾标签 chip、实例胶囊）
 *      ⌥+点击 ⇒ 只调一次 `openDrawer`，抽屉停在正确目标；
 *   ② 松开 Alt、鼠标移走后**仍然开着**；点外面 / Esc / 再次点原入口照常关闭；
 *   ③ 展开/收起镜像、属性三角、普通点击导航都照旧。
 *
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-mirror-alt-inspect.mjs`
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
    const tagId = window.__tagId('功能')
    inv('core.page/create')
    const root = q.__editor.doc.roots[0].id
    const stub = q.__editor.doc.roots[0].children[0].id
    inv('core.editor/insert-block', { text: '源块 ' })
    const src = sel()
    const pageId = q.pages().find((p) => p.id !== root)?.id ?? ''
    inv('core.editor/insert-page-ref', { pageId })
    inv('core.editor/insert-page-ref', { pageId: tagId })
    inv('core.tags/add', { blockId: src, tagId })
    const rec =
      q.allBlocks().find((b) => b.id !== src && b.text === '多分支自动化') ??
      q.allBlocks().find((b) => b.id !== src && (b.props?._tags ?? []).includes(tagId))
    if (!rec) throw new Error('no record with tag 功能')
    // 实例胶囊（flavor:'obj'）：端点已在尾部，直接交给 insert 门面
    const b = q.__editor.store.find(src)
    const end = b.content.reduce((n, r) => n + (r.t === 'text' ? (r.v?.length ?? 0) : 1), 0)
    q.focusBlock(src, end)
    q.__editor.insert.insertRef({ to: rec.id, label: rec.text, flavor: 'obj' })
    // 子块：让镜像根有折/展可点
    q.focusBlock(src, 0)
    inv('core.editor/insert-child')
    inv('core.editor/insert-text', { text: '镜像子块' })
    const child = sel()
    q.focusBlock(src, 0)
    inv('core.editor/insert-block', { text: '镜像宿主' })
    const host = sel()
    q.focusBlock(stub, 0)
    inv('core.block/delete')
    inv('core.embed/insert', { blockId: host, targetId: src, view: 'mirror' })
    return { root, src, child, host, pageId, tagId, recId: rec.id, recText: rec.text }
  })
  out.ids = ids
  await page.waitForTimeout(500)

  const clearUiSelections = () =>
    page.evaluate(() => {
      const ed = window.__qua.__editor
      ed.bsel.clearBlockSelection()
      ed.clearMirrorSelection?.()
      ed.tagNav?.clear?.()
      document.querySelectorAll('.blocksel-sheet').forEach((el) => el.remove())
    })
  await clearUiSelections()

  await page.evaluate(() => {
    const L = window.__qua.__layers
    window.__log = { open: 0, close: 0 }
    if (!L.__probePatched) {
      L.__probePatched = true
      const open = L.openDrawer.bind(L)
      L.openDrawer = (...a) => {
        window.__log.open++
        return open(...a)
      }
      const close = L.closeDrawer.bind(L)
      L.closeDrawer = (...a) => {
        window.__log.close++
        return close(...a)
      }
    }
  })
  const resetLog = () =>
    page.evaluate(() => {
      window.__log.open = 0
      window.__log.close = 0
    })
  const drawerState = () =>
    page.evaluate(() => ({
      present: Boolean(document.querySelector('.drawer')),
      title: document.querySelector('.drawer-head span')?.textContent ?? '',
      log: { ...window.__log },
    }))
  const closeDrawer = async () => {
    await page.evaluate(() => window.__qua.__layers?.closeDrawer?.(false))
    await page.waitForTimeout(40)
  }

  out.dom = await page.evaluate(() => {
    const body = document.querySelector('.blk-embed-body[data-embed-body="mirror"]')
    const row = body?.querySelector('.blk[data-depth="0"]')
    const kinds = [...(row?.querySelectorAll('[data-ref-to]') ?? [])].map((el) => ({
      cls: el.className,
      text: (el.textContent ?? '').slice(0, 30),
      refTo: el.dataset.refTo ?? '',
      atomKind: el.dataset.atomKind ?? '',
      cell: Boolean(el.querySelector('[data-ref-fields]')),
    }))
    return {
      body: Boolean(body),
      rowId: row?.dataset.blockId ?? '',
      kinds,
      childRows: row ? row.parentElement?.querySelectorAll('.blk[data-depth="1"]').length ?? 0 : 0,
    }
  })
  check(out.dom.body && out.dom.rowId === ids.src, `镜像根行应是源块：${JSON.stringify(out.dom)}`)
  check(out.dom.kinds.length >= 4, `镜像根行应有页引用/行内标签/块标签/实例四枚：${JSON.stringify(out.dom.kinds)}`)
  const hasKind = (pred) => out.dom.kinds.some(pred)
  check(hasKind((k) => k.cls.includes('atom-page')), '缺页引用')
  check(hasKind((k) => k.cls.includes('atom-tag')), '缺行内标签')
  check(hasKind((k) => k.cls.includes('tag-chip')), '缺块标签 chip')
  check(hasKind((k) => k.cls.includes('atom-obj')), '缺实例胶囊')

  /** 真实 Alt+鼠标点击一个元素中心；返回点击后与松开 Alt 鼠标移走后两拍读数 */
  const altClick = async (locator, title) => {
    const box = await locator.boundingBox()
    if (!box) return fail(`找不到可点元素：${title}`)
    await clearUiSelections()
    await closeDrawer()
    await resetLog()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.keyboard.down('Alt')
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForTimeout(120)
    const mid = await drawerState()
    await page.keyboard.up('Alt')
    await page.mouse.move(8, 8)
    await page.waitForTimeout(140)
    const after = await drawerState()
    return { title, mid, after, box }
  }

  const expectInspect = (label, res, expectedTitle) => {
    out[label] = { expectedTitle, ...res }
    check(res && res.mid.present, `${label}：⌥+点击后抽屉应打开（${expectedTitle}）`)
    check(res && res.mid.title === expectedTitle, `${label}：抽屉标题应为目标「${expectedTitle}」，实际「${res?.mid.title}」`)
    check(
      res && res.mid.log.open === 1 && res.mid.log.close === 1,
      `${label}：一次手势只开一次抽屉，实际 open=${res?.mid.log.open} close=${res?.mid.log.close}`,
    )
    check(res && res.after.present, `${label}：松开 Alt、鼠标移走后应保持打开`)
    check(res && res.after.log.open === 1, `${label}：松开/移走后不该重复打开`)
  }

  const mirror = page.locator('.blk-embed-body[data-embed-body="mirror"]')
  const mirrorRow = mirror.locator('.blk[data-depth="0"]')
  const pageTitle = await page.evaluate((pid) => {
    const b = window.__qua.__editor.store.find(pid)
    return b ? b.content.map((r) => (r.t === 'text' ? r.v : '')).join('') : ''
  }, ids.pageId)

  // ① 普通行（源行本体，不在镜像里）：基线
  const normalRow = page.locator(`#editor .blk[data-block-id="${ids.src}"]`).first()
  expectInspect('normalRowPageRef', await altClick(normalRow.locator('.atom-page'), '普通行页引用'), pageTitle)
  await closeDrawer()

  // ② 展开镜像（首次默认收起 ⇒ 先点折叠钮展开）
  const rootFold = () => mirrorRow.locator('.fold, [data-fold-for]').first()
  const childCount = () => page.evaluate(() => document.querySelectorAll('.blk-embed-body[data-embed-body="mirror"] .blk[data-depth="1"]').length)
  const beforeExpand = await childCount()
  await clearUiSelections()
  await rootFold().click({ force: true })
  await page.waitForTimeout(160)
  const afterExpand = await childCount()
  out.fold = { beforeExpand, afterExpand }
  check(afterExpand > beforeExpand, `镜像首次折叠钮应展开子块：${JSON.stringify(out.fold)}`)

  expectInspect('mirrorPageRef', await altClick(mirrorRow.locator('.atom-page'), '镜像页引用'), pageTitle)
  await closeDrawer()
  expectInspect('mirrorInlineTag', await altClick(mirrorRow.locator('.atom-tag'), '镜像行内标签'), '功能')
  await closeDrawer()
  expectInspect('mirrorBlockTag', await altClick(mirrorRow.locator('.tag-chip .tag-chip-label'), '镜像块标签'), '功能')
  await closeDrawer()
  expectInspect('mirrorInstance', await altClick(mirrorRow.locator('.atom-obj .atom-label'), '镜像实例'), ids.recText)
  await closeDrawer()

  // ③ 属性三角：普通点击仍开标签字段卡，且不碰属性抽屉
  const caret = mirrorRow.locator('.tag-chip-caret')
  const caretBox = await caret.boundingBox()
  if (caretBox) {
    await clearUiSelections()
    await page.mouse.click(caretBox.x + caretBox.width / 2, caretBox.y + caretBox.height / 2)
    await page.waitForTimeout(150)
    const fieldState = await page.evaluate(() => ({
      expanded: document.querySelector('.blk-embed-body[data-embed-body="mirror"] .tag-chip-caret')?.getAttribute('aria-expanded') ?? '',
      drawer: Boolean(document.querySelector('.drawer')),
    }))
    out.tagFields = fieldState
    check(fieldState.expanded === 'true', `属性三角点击应展开标签字段卡：${JSON.stringify(fieldState)}`)
    check(!fieldState.drawer, '属性三角不应打开属性抽屉')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(80)
  } else fail('镜像里找不到属性三角')

  // ④ 收起镜像（再点折叠钮）：根行仍在，⌥+点击引用照旧一次开且保持
  await clearUiSelections()
  await rootFold().click({ force: true })
  await page.waitForTimeout(160)
  const afterCollapse = await childCount()
  out.fold.afterCollapse = afterCollapse
  check(afterCollapse < afterExpand, `镜像折叠钮应收起子块：${JSON.stringify(out.fold)}`)
  expectInspect('collapsedMirrorPageRef', await altClick(mirrorRow.locator('.atom-page'), '收起镜像页引用'), pageTitle)
  await closeDrawer()
  await clearUiSelections()
  await rootFold().click({ force: true })
  await page.waitForTimeout(160)

  // ⑤ 正常关闭：点外面仍会关；再次点原入口（同一目标）仍 toggle 收起
  const reopen = await altClick(mirrorRow.locator('.atom-tag'), '镜像行内标签')
  check(reopen.mid.present && reopen.after.present, '正常关闭前置：抽屉应已打开')
  const outsidePoint = await page.evaluate(() => {
    const r = document.querySelector('#scroll')?.getBoundingClientRect()
    return r ? { x: r.left + r.width / 2, y: Math.min(r.bottom - 12, innerHeight - 20) } : { x: 8, y: 8 }
  })
  await page.mouse.click(outsidePoint.x, outsidePoint.y)
  await page.waitForTimeout(180)
  const afterOutside = await drawerState()
  out.afterOutside = afterOutside
  check(!afterOutside.present, '点抽屉外面应照常关闭（没有吞正常关闭）')

  const toggleRes = await altClick(mirrorRow.locator('.atom-tag'), '再次点原入口')
  check(toggleRes.mid.present, '再次点原入口应先打开')
  await page.keyboard.down('Alt')
  await page.mouse.click(toggleRes.box.x + toggleRes.box.width / 2, toggleRes.box.y + toggleRes.box.height / 2)
  await page.keyboard.up('Alt')
  await page.waitForTimeout(160)
  const afterToggle = await drawerState()
  out.afterOriginToggle = afterToggle
  check(!afterToggle.present, '同一入口再按一次（toggle）应收起抽屉')

  // ⑥ 普通点击导航语义：点镜像里的页引用 ⇒ 中心打开目标页（不是打开抽屉）
  await closeDrawer()
  await clearUiSelections()
  const navBox = await mirrorRow.locator('.atom-page').boundingBox()
  await page.mouse.click(navBox.x + navBox.width / 2, navBox.y + navBox.height / 2)
  await page.waitForTimeout(450)
  const nav = await page.evaluate(() => ({
    activeId: window.__qua.snapshot().activeId,
    drawer: Boolean(document.querySelector('.drawer')),
  }))
  out.normalNav = { ...nav, expected: ids.pageId }
  check(nav.activeId === ids.pageId, `普通点击页引用应导航到目标：${JSON.stringify(out.normalNav)}`)
  check(!nav.drawer, '普通点击不应打开属性抽屉')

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
