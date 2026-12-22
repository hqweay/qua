/**
 * 探针：**重画不得让指针态图标闪一下**（真浏览器／真键盘／真鼠标）。
 *
 * 三类动作各验一条：
 *   · 中文输入法提交（`.blk-insert` 段尾＋、块标旁 `.fold`）；
 *   · 回车新建块（旧行／段尾挂载区不得被摘掉重挂）；
 *   · 历史后退／前进（跨页重装时新挂出的图标不得播放 hover 过渡）。
 *
 * 判据不是截图：`transitionstart`（`opacity`）计数 ＋ 目标行/段尾 chrome 的节点身份
 * ＋ 渲染落定期内被摘掉的祖先节点数。改坏成「整行 replaceWith／整屏重画」会红。
 * 运行：`node checks/probe-render-settling.mjs`（有 dev server 连 5180，否则用 dist）。
 */
import { assert, freshPage, key as kbd, launch, resolveBase } from '../scripts/harness.mjs'

const ICON_SELECTOR = '.blk-insert, .fold, .blk-act'
const REMOVED_SELECTOR = '.blk, .sec, .sec-mount, .blk-insert, .fold'

/** 安装一次动作的观测器：transitionstart 事件 ＋ 从 #editor 子树摘掉的图标/行/段壳。 */
const watch = (page) =>
  page.evaluate(
    ({ iconSel, removedSel }) => {
      window.__watch = { trans: [], removed: [], icons: [] }
      const w = window.__watch
      const onTrans = (e) => {
        if (!(e.target instanceof Element)) return
        if (!e.target.closest('#editor')) return
        if (!e.target.matches(iconSel) && !e.target.closest(iconSel)) return
        if (e.propertyName !== 'opacity' && e.propertyName !== 'transform') return
        w.trans.push({ cls: e.target.className, prop: e.propertyName })
      }
      document.addEventListener('transitionstart', onTrans, true)
      w.offTrans = () => document.removeEventListener('transitionstart', onTrans, true)
      const hit = (n) =>
        n instanceof Element &&
        (n.matches(removedSel) || n.querySelector(removedSel) !== null)
      w.mo = new MutationObserver((ms) => {
        for (const m of ms) {
          if (m.type !== 'childList') continue
          for (const n of m.removedNodes) if (hit(n)) w.removed.push(n instanceof Element ? n.className : 'node')
        }
      })
      w.mo.observe(document.querySelector('#editor'), { childList: true, subtree: true })
      w.stop = () => {
        w.offTrans?.()
        w.mo.disconnect()
      }
      return true
    },
    { iconSel: ICON_SELECTOR, removedSel: REMOVED_SELECTOR },
  )

const readWatch = (page) =>
  page.evaluate(() => {
    const w = window.__watch
    w.stop?.()
    return { trans: w.trans, removed: w.removed }
  })

const hoverChild = async (page, id) => {
  const r = await page.locator(`.blk[data-block-id="${id}"] .tx`).boundingBox()
  assert(r, `找不到可悬停的行 ${id}`)
  await page.mouse.move(r.x + Math.min(32, r.width / 2), r.y + r.height / 2)
  await page.waitForTimeout(280)
}

const newPageWithChild = async (page) => {
  const out = await page.evaluate(async () => {
    const q = window.__qua
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const before = new Set(q.pages().map((p) => p.id))
    await q.invoke('core.page/create')
    await wait(350)
    const pageId = q.pages().find((p) => !before.has(p.id)).id
    const ed = q.__editor
    const child = ed.rows().find((r) => r.depth > 0 && !r.block.roles?.includes('journal'))
    return { pageId, childId: child.block.id }
  })
  assert(out.pageId && out.childId, `建页夹具失败：${JSON.stringify(out)}`)
  await page.waitForTimeout(250)
  return out
}

const run = async (browser, base, virt) => {
  /* ── ① 中文输入法提交：零过渡、零行/段壳摘除、节点原样 ---------- */
  {
    const { ctx, page } = await freshPage(browser, base)
    await page.evaluate(() => window.__qua.quiet(true))
    if (virt) {
      await page.evaluate(() => {
        window.__qua.__editor.setVirtualize(true, 12)
        window.__qua.__editor.renderAll()
      })
      await page.waitForTimeout(350)
    }
    const { childId } = await newPageWithChild(page)
    await page.evaluate((id) => window.__qua.focusBlock(id, 0), childId)
    await page.waitForTimeout(150)
    await hoverChild(page, childId)
    const before = await page.evaluate((id) => {
      const ed = window.__qua.__editor
      window.__keep = {
        row: ed.blockEl(id),
        mark: document.querySelector('#editor .sec-mount > .blk-insert'),
      }
      return {
        markO: getComputedStyle(window.__keep.mark).opacity,
        quiet: window.__keep.row.dataset.markerQuiet,
      }
    }, childId)
    assert(before.markO === '0.6', `前置：悬停行应露出段尾＋（0.6），实测 ${before.markO}`)
    await watch(page)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: 'fen', selectionStart: 3, selectionEnd: 3 })
    await page.waitForTimeout(180)
    await cdp.send('Input.insertText', { text: '分' })
    await page.waitForTimeout(520)
    const w = await readWatch(page)
    assert(w.trans.length === 0, `IME 提交不该触发图标过渡：${JSON.stringify(w.trans)}`)
    assert(w.removed.length === 0, `IME 提交不该摘掉行/段壳/插入标记：${JSON.stringify(w.removed)}`)
    const after = await page.evaluate((id) => {
      const ed = window.__qua.__editor
      const row = ed.blockEl(id)
      const mark = document.querySelector('#editor .sec-mount > .blk-insert')
      return {
        rowSame: row === window.__keep.row,
        markSame: mark === window.__keep.mark,
        text: row?.querySelector('.tx')?.textContent ?? '',
        o: mark ? getComputedStyle(mark).opacity : null,
        quiet: row?.dataset.markerQuiet,
      }
    }, childId)
    assert(after.rowSame && after.markSame, `IME 提交后行与段尾＋应是同一节点：${JSON.stringify(after)}`)
    assert(after.text.includes('分'), `IME 提交后文字应落进行里：${JSON.stringify(after)}`)
    assert(after.o === '0.6', `IME 提交后悬停＋应直接是 0.6，不该重播：${JSON.stringify(after)}`)
    assert(after.quiet === undefined, `首次中文字落进空行后，静默块标应恢复：${JSON.stringify(after)}`)
    assert(before.quiet === '1', `前置：空行应带 data-marker-quiet：${JSON.stringify(before)}`)
    await ctx.close()
  }

  /* ── ② 回车新建块：旧行与段尾 chrome 原样，只多一行 ---------- */
  {
    const { ctx, page } = await freshPage(browser, base)
    await page.evaluate(() => window.__qua.quiet(true))
    const { childId } = await newPageWithChild(page)
    await page.evaluate((id) => window.__qua.focusBlock(id, 0), childId)
    await page.waitForTimeout(150)
    await page.keyboard.type('abc')
    await page.waitForTimeout(200)
    if (virt) {
      await page.evaluate(() => {
        window.__qua.__editor.setVirtualize(true, 12)
        window.__qua.__editor.renderAll()
      })
      await page.waitForTimeout(350)
    }
    await page.evaluate((id) => window.__qua.focusBlock(id, 999), childId)
    await page.waitForTimeout(150)
    await hoverChild(page, childId)
    const before = await page.evaluate((id) => {
      const ed = window.__qua.__editor
      window.__keep = {
        row: ed.blockEl(id),
        mark: document.querySelector('#editor .sec-mount > .blk-insert'),
        count: ed.rows().length,
      }
      return { row: true, mark: Boolean(window.__keep.mark), markO: window.__keep.mark ? getComputedStyle(window.__keep.mark).opacity : null }
    }, childId)
    assert(before.mark && before.markO === '0.6', `前置：新建块前悬停＋应为 0.6：${JSON.stringify(before)}`)
    await watch(page)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(600)
    const w = await readWatch(page)
    assert(w.trans.length === 0, `回车新建块不该触发图标过渡：${JSON.stringify(w.trans)}`)
    assert(w.removed.length === 0, `回车新建块不该摘掉行/段壳/插入标记：${JSON.stringify(w.removed)}`)
    const after = await page.evaluate((id) => {
      const ed = window.__qua.__editor
      const row = ed.blockEl(id)
      const mark = document.querySelector('#editor .sec-mount > .blk-insert')
      return {
        rowSame: row === window.__keep.row,
        markSame: mark === window.__keep.mark,
        rows: ed.rows().length,
        count: window.__keep.count,
        markO: mark ? getComputedStyle(mark).opacity : null,
        caret: ed.sel?.aBlock ?? null,
      }
    }, childId)
    assert(after.rowSame, `回车新建块后旧行节点应原样保留：${JSON.stringify(after)}`)
    assert(after.markSame, `回车新建块后段尾＋节点应原样保留：${JSON.stringify(after)}`)
    assert(after.rows === after.count + 1, `应只新增一行：${JSON.stringify(after)}`)
    assert(after.caret !== null && after.caret !== childId, `光标应落在新块：${JSON.stringify(after)}`)
    assert(after.markO === '0.6', `新建块后悬停＋应直接保持 0.6：${JSON.stringify(after)}`)
    await ctx.close()
  }

  /* ── ③ 历史后退／前进：跨页新挂图标直接按悬停态出生，不播过渡 ---------- */
  {
    const { ctx, page } = await freshPage(browser, base)
    await page.evaluate(() => window.__qua.quiet(true))
    if (virt) {
      await page.evaluate(() => {
        window.__qua.__editor.setVirtualize(true, 12)
        window.__qua.__editor.renderAll()
      })
      await page.waitForTimeout(350)
    }
    const pages = await page.evaluate(() => window.__qua.pages().slice(0, 2).map((p) => p.id))
    assert(pages.length >= 2, `前置：至少两页才能测历史后退/前进：${JSON.stringify(pages)}`)
    await page.evaluate((id) => window.__qua.invoke('core.page/open', { pageId: id }), pages[0])
    await page.waitForTimeout(300)
    await page.evaluate((id) => window.__qua.invoke('core.page/open', { pageId: id }), pages[1])
    await page.waitForTimeout(350)
    // 悬停到一行的正文上（若该行有子块，`.fold` 也会被带出来）
    const pos = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#editor > .sec > .blk')]
      const row =
        rows.find((el) => !el.hasAttribute('data-title-gap') && el.querySelector(':scope > .left > .fold') && el.querySelector('.tx')) ??
        rows.find((el) => el.querySelector('.tx'))
      const rect = row?.querySelector('.tx')?.getBoundingClientRect()
      return rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null
    })
    assert(pos, '前置：目标页找不到可悬停的行')
    await page.mouse.move(pos.x + Math.min(32, pos.w / 2), pos.y + pos.h / 2)
    await page.waitForTimeout(350)
    await watch(page)
    const editorBefore = await page.evaluateHandle(() => document.querySelector('#editor'))
    await page.keyboard.press(kbd('mod+BracketLeft'))
    await page.waitForTimeout(520)
    const back = await readWatch(page)
    assert(back.trans.length === 0, `后退后新挂出的图标不该播放 hover 过渡：${JSON.stringify(back.trans)}`)
    await watch(page)
    await page.keyboard.press(kbd('mod+BracketRight'))
    await page.waitForTimeout(520)
    const fwd = await readWatch(page)
    assert(fwd.trans.length === 0, `前进后新挂出的图标不该播放 hover 过渡：${JSON.stringify(fwd.trans)}`)
    const stable = await page.evaluate((el) => document.querySelector('#editor') === el && el.isConnected, editorBefore)
    assert(stable, '历史导航不该摘掉编辑器容器本身（祖先节点保持）')
    await ctx.close()
  }
}

const { base, server } = await resolveBase()
const browser = await launch()
try {
  for (const virt of [false, true]) {
    await run(browser, base, virt)
    console.log(`\u2713 渲染落定期探针通过（virtualize=${virt}）：IME 提交 / 回车新建 / 历史后退前进`)
  }
} finally {
  await browser.close()
  if (server) server.close()
}
