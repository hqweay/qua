/**
 * 探针：**分屏**——拖拽落区、方向与三屏上限、独立编辑／撤销、副面板内导航与历史、
 * 主面板换位（日记流）、收起与收编、长页窗口化、删除与重置。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-split.mjs`；`QUA_SHOT_DIR=…` 落截图。
 * `QUA_SPLIT_ELECTRON=1` 在真 Electron 里跑同一套（库按需装载、撤销走库宿主；先 `pnpm build:electron`）。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { launch, freshPage, key, resolveBase } from '../scripts/harness.mjs'

const SHOTS = process.env.QUA_SHOT_DIR ?? ''
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const ELECTRON = process.env.QUA_SPLIT_ELECTRON === '1'
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const { base, server } = ELECTRON ? { base: '', server: null } : await resolveBase()
const browser = ELECTRON ? null : await launch()
const openPage = async () => {
  if (!ELECTRON) return freshPage(browser, base)
  const dir = mkdtempSync(join(tmpdir(), 'qua-split-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(400)
  return { page, errors, ctx: { close: async () => { await app.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }) } } }
}

const scenario = async (name, fn) => {
  const { ctx, page, errors } = await openPage()
  page.setDefaultTimeout(5000)
  const h = {
    page,
    invoke: (n, a = {}) => page.evaluate(([x, y]) => window.__qua.invoke(x, y), [n, a]),
    settle: (ms = 260) => page.waitForTimeout(ms),
    shot: async (n) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${n}.png`) })
    },
    tabId: (title) => page.evaluate((t) => [...document.querySelectorAll('.center-tab')].find((x) => x.querySelector('.center-tab-title').textContent === t)?.dataset.tabId ?? null, title),
    tabs: () => page.evaluate(() => [...document.querySelectorAll('.center-tab')].map((x) => x.querySelector('.center-tab-title').textContent)),
    current: () => page.evaluate(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent),
    /** 屏上每一格：标题 ＋ 几何（舞台内比例） */
    panes: () => page.evaluate(() => {
      const s = document.querySelector('#center-stage').getBoundingClientRect()
      const r2 = (n) => Math.round(n * 100) / 100
      return [...document.querySelectorAll('.split-pane')].map((el) => {
        const r = el.getBoundingClientRect()
        const main = el.dataset.pane === 'main'
        const surface = main && !document.querySelector('#center-surface').hidden
        const title = surface ? `[${document.querySelector('#center-surface').dataset.face}]`
          : (main ? (window.__qua.isFeed?.() ?? null) : null) ?? (el.querySelector('.blk[data-depth="0"] .blk-alias-name, .blk[data-depth="0"] .blk-alias')?.textContent?.trim() || el.querySelector('.blk[data-depth="0"] .tx')?.textContent || '')
        return { pane: main ? 'main' : 'side', title, focused: el.dataset.focused === '1', x: r2((r.left - s.left) / s.width), y: r2((r.top - s.top) / s.height), w: r2(r.width / s.width), h: r2(r.height / s.height) }
      }).sort((a, b) => a.x - b.x || a.y - b.y)
    }),
    drag: async (title, fx, fy, opts = {}) => {
      const from = await page.locator('.center-tab', { hasText: title }).first().boundingBox()
      const s = await page.locator('#center-stage').boundingBox()
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 3 })
      await page.mouse.move(s.x + s.width * fx, s.y + s.height * fy, { steps: 8 })
      await page.mouse.move(s.x + s.width * fx + 1, s.y + s.height * fy + 1)
      await page.waitForTimeout(60)
      const zone = await page.evaluate(() => {
        const z = document.querySelector('.split-drop')
        return z.hidden ? null : z.getBoundingClientRect().toJSON()
      })
      if (opts.shot) await h.shot(opts.shot)
      await page.mouse.up()
      await page.waitForTimeout(300)
      return zone
    },
    make: (names, lines = 6) => page.evaluate(({ names: ns, lines: n }) => {
      const q = window.__qua
      q.quiet(true)
      const ids = {}
      for (const name of ns) {
        q.invoke('core.tab/new')
        q.invoke('core.page/create', { name })
        ids[name] = q.__editor.doc.roots[0].id
        const first = q.__editor.doc.roots[0].children[0].id
        q.focusBlock(first, 0)
        q.invoke('core.editor/insert-text', { text: `${name}-0` })
        let at = first
        for (let i = 1; i < n; i++) {
          q.invoke('core.editor/insert-block', { blockId: at, text: `${name}-${i}` })
          at = q.__editor.sel.aBlock
        }
      }
      return ids
    }, { names, lines }),
    text: (id) => page.evaluate((x) => window.__qua.allBlocks().find((b) => b.id === x)?.text, id),
    child: (id, i) => page.evaluate(([x, n]) => window.__qua.__editor.store.find(x).children.filter((c) => !c.props?._deletedAt)[n]?.id, [id, i]),
  }
  try {
    await fn(h)
    check(errors.length === 0, `${name}：页面报错 ${errors.join(' | ')}`)
  } catch (e) {
    failed++
    console.error(`FAIL ${name}：${String(e).slice(0, 400)}`)
  } finally {
    await ctx.close()
  }
}
/** 场景排队跑：Electron 窗口互相遮挡会让系统级拖放与动画帧失真，一次只开一台 */
const LANES = ELECTRON ? 1 : 5
const queue = []
const later = (name, fn) => queue.push([name, fn])
const drain = () => Promise.all(Array.from({ length: LANES }, async () => {
  while (queue.length > 0) await scenario(...queue.shift())
}))
const has = (panes, title) => panes.find((p) => p.title.includes(title))

later('拖拽与三屏', async (h) => {
    const ids = await h.make(['甲页', '乙页', '丙页', '丁页'])
    await h.settle()
    const zone = await h.drag('甲页', 0.95, 0.5, { shot: 'split-drag' })
    check(zone !== null, '拖到右缘应出现落区预览')
    let p = await h.panes()
    check(p.length === 2 && has(p, '甲页')?.x === 0.5 && has(p, '甲页')?.focused, `拖到右缘应左右分屏并聚焦新屏：${JSON.stringify(p)}`)
    check((await h.current()) === '甲页', `当前页签应跟着新屏：${await h.current()}`)
    await h.shot('split-two')
    await h.drag('乙页', 0.75, 0.96)
    p = await h.panes()
    check(p.length === 3 && has(p, '乙页')?.y === 0.5 && has(p, '乙页')?.x === 0.5, `右半再拖到下缘应上下分：${JSON.stringify(p)}`)
    await h.shot('split-three')
    const refused = await h.drag('丙页', 0.02, 0.5)
    p = await h.panes()
    check(refused === null && p.length === 3, `满三屏时边缘不给落区：${JSON.stringify(p)}`)
    await h.drag('丙页', 0.75, 0.25)
    p = await h.panes()
    check(p.length === 3 && has(p, '丙页')?.x === 0.5 && !has(p, '甲页'), `满屏时放中间＝换这一屏的内容：${JSON.stringify(p)}`)
    // 已露着的互换
    await h.drag('丁页', 0.75, 0.25)
    p = await h.panes()
    check(has(p, '丁页')?.x === 0.5 && has(p, '丙页')?.x === 0, `两张都露着时放中间＝互换：${JSON.stringify(p)}`)
    // 没有把页签 id 当文字插进笔记
    const leaked = await h.page.evaluate(() => window.__qua.allBlocks().some((b) => /^tab-\d+/.test(b.text ?? '')))
    check(!leaked, '拖放不许把页签 id 写进笔记')
    // 分隔条
    const d = await h.page.locator('.split-divider[data-dir="row"]').boundingBox()
    await h.page.mouse.move(d.x + 4, d.y + 100)
    await h.page.mouse.down()
    await h.page.mouse.move(d.x - 200, d.y + 100, { steps: 5 })
    await h.page.mouse.up()
    await h.settle()
    p = await h.panes()
    check(p[0].w < 0.4 && Math.abs(p[0].w + p[1].w - 1) < 0.02, `拖分隔条应改比例：${JSON.stringify(p)}`)
    await h.page.locator('.split-divider[data-dir="row"]').dblclick({ position: { x: 3, y: 90 } })
    await h.settle()
    check((await h.panes())[0].w === 0.5, '双击分隔条平分')
    check(Boolean(ids['甲页']), '')
  })

later('独立编辑、撤销与导航', async (h) => {
    const ids = await h.make(['左页', '右页', '第三页'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId('右页'), side: 'right' })
    await h.settle()
    const line = await h.child(ids['右页'], 1)
    const row = h.page.locator(`.split-pane:not([data-pane="main"]) .blk[data-block-id="${line}"] .tx`)
    await row.click()
    await h.page.keyboard.press('End')
    await h.page.keyboard.type('副屏写字')
    await h.settle()
    check((await h.text(line)) === '右页-1副屏写字', `副面板应能直接打字：${await h.text(line)}`)
    await h.page.keyboard.press('Enter')
    await h.page.keyboard.type('新行')
    await h.settle()
    const n = await h.page.evaluate((x) => window.__qua.__editor.store.find(x).children.filter((c) => !c.props?._deletedAt).length, ids['右页'])
    check(n === 7, `副面板回车应拆出新行：${n}`)
    for (let i = 0; i < 4; i++) await h.page.keyboard.press(key('mod+z'))
    await h.settle()
    check((await h.text(line)) === '右页-1', `副面板撤销应回到原文：${await h.text(line)}`)
    check(await h.page.evaluate(() => document.querySelector('.split-pane:not([data-pane="main"])').contains(document.activeElement)), '撤销后焦点仍在副面板')

    // 当前屏是副面板：打开别的页就在这一格里换
    let p = await h.panes()
    const child = await h.child(ids['左页'], 2)
    await h.invoke('core.block/focus-block', { blockId: child })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p.some((x) => x.pane === 'side' && x.title.includes('左页-2')), `副面板内聚焦块应就地换：${JSON.stringify(p)}`)
    check(await h.page.evaluate(() => !document.querySelector('.split-head .topbar-btn').hidden), '有历史时抬头应露出后退')
    await h.page.keyboard.press(key('mod+['))
    await h.settle()
    p = await h.panes()
    check(p.some((x) => x.pane === 'side' && x.title.includes('右页')), `副面板后退：${JSON.stringify(p)}`)
    await h.page.keyboard.press(key('mod+]'))
    await h.settle()
    p = await h.panes()
    check(p.some((x) => x.pane === 'side' && x.title.includes('左页-2')), `副面板前进：${JSON.stringify(p)}`)
    // 目标已露在主面板 ⇒ 键盘过去，不在副面板再开一份
    await h.invoke('core.block/focus-block', { blockId: ids['第三页'] })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p.find((x) => x.pane === 'main').focused && has(p, '第三页')?.pane === 'main', `打开已露着的页应聚焦那一屏：${JSON.stringify(p)}`)
    await h.page.keyboard.press('F6')
    await h.settle()
    // F6 在各屏之间走；主面板导航不影响副面板
    await h.page.keyboard.press('F6')
    await h.settle()
    p = await h.panes()
    check(p.find((x) => x.pane === 'main').focused, `F6 应回到主面板：${JSON.stringify(p)}`)
    await h.shot('split-focus-main')
  })

later('日记流换位、收起与收编', async (h) => {
    const feed = (await h.tabs())[0]
    await h.make(['笔记'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId(feed), side: 'right' })
    await h.settle()
    let p = await h.panes()
    check(p.length === 2 && p[1].pane === 'main' && p[0].title.includes('笔记'), `日记流放到右侧：主面板搬过去、笔记留在左侧：${JSON.stringify(p)}`)
    check((await h.current()) === feed, `焦点应在日记流：${await h.current()}`)
    await h.shot('split-feed')
    // 设置与日记流不能同屏
    await h.invoke('core.surface/open', { kind: 'utility', id: 'settings' })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p[1].title === '[settings]', `打开设置只换主面板：${JSON.stringify(p)}`)
    await h.shot('split-settings')
    // 关主面板的页签 ⇒ 副面板被收编成整屏（面是位置：设置在这张页签里打开，⌘W 关的是整张页签）
    await h.page.keyboard.press(key('mod+w'))
    await h.settle()
    p = await h.panes()
    check(p.length === 1 && p[0].w === 1 && p[0].title.includes('笔记'), `关掉主面板页签后另一屏铺满：${JSON.stringify(p)}`)
    check(!(await h.tabs()).includes(feed), `面是位置：设置与日记流同一张页签，关掉即整张没了：${await h.tabs()}`)
    // 再分，收起副面板（页签留着）
    await h.make(['另一页'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId('笔记'), side: 'left' })
    await h.settle()
    await h.invoke('core.split/focus-next')
    await h.invoke('core.split/close')
    await h.settle()
    p = await h.panes()
    check(p.length === 1 && (await h.tabs()).includes('笔记'), `收起只收这一屏，页签留着：${JSON.stringify(p)} ${await h.tabs()}`)
    check(await h.page.evaluate(() => document.querySelectorAll('.split-divider').length === 0), '单屏时没有分隔条')
  })

later('自己让半屏、命令选页、删除', async (h) => {
    const ids = await h.make(['A 页', 'B 页'])
    await h.settle()
    // 把当前这张拖到自己的右缘：左边补上邻近的一张
    await h.drag('B 页', 0.96, 0.5)
    let p = await h.panes()
    check(p.length === 2 && p[1].title.includes('B 页') && p[0].title.includes('A 页'), `拖自己到右缘：${JSON.stringify(p)}`)
    await h.invoke('core.split/only')
    await h.settle()
    check((await h.panes()).length === 1, '只看这一屏')
    await h.page.keyboard.press(key('mod+\\'))
    await h.settle()
    await h.shot('split-pick')
    await h.page.keyboard.press('Enter')
    await h.settle()
    p = await h.panes()
    check(p.length === 2, `Ctrl+\\ 选一张并排：${JSON.stringify(p)}`)
    // 删掉露在副面板里的页 ⇒ 这一屏收掉
    const side = p.find((x) => x.pane === 'side')
    const name = side.title.includes('A 页') ? 'A 页' : 'B 页'
    const id = ids[name]
    const until = async (step, ready) => {
      try { await h.page.waitForFunction(ready, { id, name }) }
      catch (cause) {
        const recent = await h.page.evaluate(() => window.__qua.commandLog().slice(-4))
        throw new Error(`${step}（${name}，${id}），页签 ${await h.tabs()}，最近命令 ${recent}`, { cause })
      }
    }
    await h.invoke('core.block/delete', { blockId: id })
    await until('删除确认未就绪', () => document.activeElement?.classList.contains('confirm-ok'))
    await h.page.keyboard.press('Enter')
    await until('确认后副屏页未删除', ({ id, name }) => {
      const b = window.__qua.__editor.store.find(id)
      return (!b || b.props?._deletedAt) && document.querySelectorAll('.split-pane').length === 1 &&
        ![...document.querySelectorAll('.center-tab-title')].some(el => el.textContent === name)
    })
    p = await h.panes()
    check(p.length === 1 && !(await h.tabs()).includes(name), `删掉副面板里的页应连页签一起收掉：${JSON.stringify(p)} ${await h.tabs()}`)
    await h.page.keyboard.press(key('mod+z'))
    await until('撤销未恢复原页与页名', ({ id, name }) => {
      const b = window.__qua.__editor.store.find(id)
      return b?.props?._aliases?.[0] === name && !b.props._deletedAt
    })
    await h.page.keyboard.press(key('mod+Shift+T'))
    await until('最近关闭未打开原页', ({ id, name }) =>
      window.__qua.__editor.doc.roots[0]?.id === id &&
      document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === name)
    check((await h.tabs()).includes(name), `撤销删除后可从最近关闭找回，名字不变：${await h.tabs()}`)
  })

later('撤销后立即重开不能误取更早关闭的页', async (h) => {
    await h.make(['更早关闭'])
    await h.invoke('core.tab/close')
    await h.make(['留在屏幕', '邻页'])
    await h.invoke('core.tab/close')
    const title = '刚刚删除'
    const id = (await h.make([title]))[title]
    await h.invoke('core.block/delete', { blockId: id })
    await h.page.waitForFunction(() => document.activeElement?.classList.contains('confirm-ok'))
    await h.page.keyboard.press('Enter')
    await h.page.waitForFunction(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === '邻页')
    check(!(await h.tabs()).includes(title), '删除当前页后由邻页接替')
    // 同一轮发出，确保第二个命令早于异步撤销回执。
    await h.page.evaluate(() => {
      const q = window.__qua
      if (!q.invoke('core.history/undo')?.handled || !q.invoke('core.tab/reopen-closed')?.handled) throw new Error('撤销或重开未处理')
    })
    await h.page.waitForFunction(({ id, title }) => {
      const b = window.__qua.__editor.store.find(id)
      const active = document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent
      return b && !b.props?._deletedAt && (active === title || active === '更早关闭')
    }, { id, title })
    check(await h.current() === title && await h.page.evaluate(id => window.__qua.__editor.doc.roots[0]?.id === id, id),
      `连续撤销重开应回到刚删除的页，当前页签 ${await h.tabs()}`)
    await h.page.keyboard.press(key('mod+Shift+T'))
    await h.page.waitForFunction(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === '更早关闭')
    check((await h.tabs()).includes(title), '第二次重开才能取出更早关闭的页')
  })

later('长页窗口化与滚动', async (h) => {
    const id = await h.page.evaluate(() => {
      const q = window.__qua
      q.quiet(true)
      q.invoke('core.tab/new')
      q.invoke('core.page/create', { name: '长页' })
      const root = q.__editor.doc.roots[0]
      const text = Array.from({ length: 1500 }, (_, i) => `- 第 ${i} 行`).join('\n')
      q.focusBlock(root.children[0].id, 0)
      const dt = new DataTransfer()
      dt.setData('text/plain', text)
      q.__editor.container.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      return root.id
    })
    await h.settle(900)
    await h.make(['短页'])
    await h.invoke('core.split/place', { tabId: await h.tabId('长页'), side: 'right' })
    await h.settle(500)
    const total = await h.page.evaluate((x) => window.__qua.__editor.store.find(x).children.length, id)
    const count = () => h.page.evaluate(() => document.querySelectorAll('.split-pane:not([data-pane="main"]) .blk').length)
    const first = await count()
    check(total >= 1400 && first < 300, `长页在副面板里只挂可见行：共 ${total} 行，挂了 ${first}`)
    await h.page.evaluate(() => { document.querySelector('.split-scroll').scrollTop = 20000 })
    await h.settle(500)
    const mid = await h.page.evaluate(() => {
      const s = document.querySelector('.split-scroll')
      const r = s.getBoundingClientRect()
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.blk')
      return el?.querySelector('.tx')?.textContent ?? null
    })
    check(/第 [2-9]\d\d 行/.test(mid ?? ''), `滚下去应有真实内容：${mid}`)
    check((await count()) < 300, `滚动后仍只挂窗口内的行：${await count()}`)
    // 位置跟着页签：收起再切回来
    // 比「顶上是哪一行」：两边栏宽不同，像素位置本来就不该相等
    const topLine = (sel) => h.page.evaluate((s) => {
      const box = document.querySelector(s).getBoundingClientRect()
      const row = [...document.querySelectorAll(`${s} .blk`)].find((x) => x.getBoundingClientRect().bottom > box.top + 2)
      return Number(/第 (\d+) 行/.exec(row?.querySelector('.tx')?.textContent ?? '')?.[1] ?? -1)
    }, sel)
    const top = await topLine('.split-scroll')
    await h.invoke('core.split/focus-next')
    const longTab = await h.tabId('长页')
    await h.page.locator(`.center-tab[data-tab-id="${longTab}"]`).click()
    await h.invoke('core.split/close')
    await h.settle()
    await h.page.locator(`.center-tab[data-tab-id="${longTab}"]`).click()
    await h.settle(500)
    const mainTop = await topLine('#scroll')
    check(top > 100 && Math.abs(mainTop - top) <= 1, `副面板读到哪一行应带回主面板：第 ${top} 行 → 第 ${mainTop} 行`)
  })
later('副面板的路径住抬头', async (h) => {
  const ids = await h.make(['甲页', '乙页'])
  const child = await h.child(ids['甲页'], 0)
  await h.invoke('core.block/focus-block', { blockId: child, newTab: true })
  await h.settle()
  // 先让乙页当主屏，带路径的那张才会落进副面板
  const tab = await h.page.evaluate(() => document.querySelector('.center-tab[data-active="1"]').dataset.tabId)
  await h.page.locator(`.center-tab[data-tab-id="${await h.tabId('乙页')}"]`).click()
  await h.settle()
  await h.invoke('core.split/place', { tabId: tab, side: 'right' })
  await h.settle()
  const state = () => h.page.evaluate(() => {
    const px = (el) => Math.round(Number.parseFloat(getComputedStyle(el).fontSize) * el.currentCSSZoom * 100) / 100
    const box = (el) => el.getBoundingClientRect()
    const head = document.querySelector('.split-head')
    const crumbs = [...head.querySelectorAll('.crumb')]
    return {
      labels: crumbs.map((x) => x.textContent).join('/'),
      px: crumbs[0] ? px(crumbs[0]) : null,
      inHead: crumbs.every((x) => box(x).top >= box(head).top - 1 && box(x).bottom <= box(head).bottom + 1),
      left: crumbs[0] ? Math.abs(box(crumbs[0]).left - box(document.querySelector('.split-doc')).left) : null,
      inText: document.querySelectorAll('.split-doc .dock-window-editor .blk-context').length,
      titled: [...head.querySelectorAll('*')].some((x) => !x.matches('.crumb-sr') && x.children.length === 0 && x.textContent.includes('甲页-0')),
    }
  })
  let s = await state()
  check(s.labels === '甲页' && s.inHead && s.inText === 0 && !s.titled, `路径应在抬头、正文里不重复、不占标题：${JSON.stringify(s)}`)
  check(s.left !== null && s.left < 12, `路径左缘应与正文栏对齐：${JSON.stringify(s)}`)
  await h.shot('split-crumbs')
  await h.page.evaluate(() => {
    document.documentElement.style.setProperty('--qua-page-zoom', '1.25')
    document.documentElement.style.setProperty('--qua-page-zoom-inv', '0.8')
  })
  const zoomed = await state()
  check(s.px === 13 && Math.abs(zoomed.px - 10.4) < 0.1, `页面缩放应被抵消：${s.px} → ${zoomed.px}`)
  await h.page.evaluate(() => {
    document.documentElement.style.removeProperty('--qua-page-zoom')
    document.documentElement.style.removeProperty('--qua-page-zoom-inv')
  })
  await h.page.locator('.split-head .crumb').first().click()
  await h.settle()
  let p = await h.panes()
  check(p.length === 2 && has(p, '甲页')?.pane === 'side' && has(p, '乙页')?.pane === 'main', `点路径应只在这一屏里走：${JSON.stringify(p)}`)
  await h.page.locator('.split-doc .blk .tx', { hasText: '甲页-2' }).click()
  await h.settle()
  s = await state()
  check(s.labels === '甲页', `路径应跟着光标：${JSON.stringify(s)}`)
  // 窄窗：左槽展开时副面板可能只剩约 240px，路径仍须完整可见并贴正文栏
  await h.page.setViewportSize({ width: 900, height: 820 })
  await h.settle()
  s = await state()
  check(s.labels === '甲页' && s.left !== null && s.left < 12, `窄窗路径左缘应与正文栏对齐：${JSON.stringify(s)}`)
})
later('抬头那排按钮跟着聚焦走', async (h) => {
  await h.make(['甲页', '乙页'])
  await h.invoke('core.split/place', { tabId: await h.tabId('甲页'), side: 'right' })
  await h.settle()
  const where = () => h.page.evaluate(() => ['#topbar-pins', '#center-filter'].map((s) => (document.querySelector(s).closest('.split-head') ? 'side' : document.querySelector(s).closest('#center-head') ? 'main' : 'lost')).join())
  check((await where()) === 'side,side', `聚焦副屏时应在副屏：${await where()}`)
  check(await h.page.evaluate(() => {
    const c = document.querySelector('#crumbs-trail .crumb')
    return c !== null && Math.abs(c.getBoundingClientRect().left - document.querySelector('#editor').getBoundingClientRect().left) < 12
  }), '按钮搬走后主屏路径仍应靠左')
  await h.shot('split-tools-side')
  // 筛选只作用在聚焦的那一屏
  const rows = (sel) => h.page.evaluate((s) => document.querySelectorAll(`${s} .blk`).length, sel)
  const before = [await rows('.split-doc .dock-window-editor'), await rows('#editor')]
  await h.page.locator('#center-filter').click()
  await h.settle()
  check(await h.page.evaluate(() => document.querySelector('.filterpop') !== null), '副屏上点筛选应打开面板')
  await h.shot('split-tools-filter')
  await h.page.locator('.filterpop .quick-filter-pages .quick-filter-chip').first().click({ modifiers: ['Shift'] })
  await h.settle()
  const after = [await rows('.split-doc .dock-window-editor'), await rows('#editor')]
  check(after[0] < before[0] && after[1] === before[1], `筛选只应藏掉副屏的行：${before} → ${after}`)
  await h.page.keyboard.press('Escape')
  await h.settle()
  await h.page.locator('#editor .tx', { hasText: '乙页-1' }).click()
  await h.settle()
  check((await where()) === 'main,main', `聚焦主屏时应回主屏：${await where()}`)
  check(await h.page.evaluate(() => document.querySelector('#center-head').lastElementChild.matches('.split-main-close')), '关闭钮仍在主屏抬头最右')
  await h.shot('split-tools-main')
  await h.invoke('core.split/focus-next')
  await h.settle()
  check((await where()) === 'side,side', `点回副屏应再跟过去：${await where()}`)
  await h.invoke('core.split/close')
  await h.settle()
  check((await where()) === 'main,main', `收起那一屏后按钮不能丢：${await where()}`)
})
later('钉住页签在副面板里后退不改原页签', async (h) => {
    const ids = await h.make(['钉页', '别页'])
    await h.settle()
    const tabId = await h.tabId('钉页')
    await h.invoke('core.split/place', { tabId, side: 'right' })
    await h.settle()
    const child = await h.child(ids['钉页'], 2)
    await h.invoke('core.block/focus-block', { blockId: child })
    await h.settle()
    let p = await h.panes()
    check(has(p, '钉页-2')?.pane === 'side', `前置：副面板应导航到子块：${JSON.stringify(p)}`)
    await h.invoke('core.tab/toggle-pin', { tabId })
    await h.settle()
    const tabsOf = () => h.page.evaluate(() => [...document.querySelectorAll('.center-tab')].map((x) => ({
      id: x.dataset.tabId ?? '', pinned: x.dataset.pinned === '1',
    })))
    const before = await tabsOf()
    check(before.some((x) => x.id === tabId && x.pinned), `前置：副面板页签应已钉住：${JSON.stringify(before)}`)
    await h.page.locator('.split-pane:not([data-pane="main"]) .split-head button[aria-label^="后退"]').click()
    await h.settle()
    const after = await tabsOf()
    const added = after.filter((x) => !before.some((y) => y.id === x.id))
    check(after.length === before.length + 1 && added.length === 1 && !added[0].pinned, `后退应另开未钉住页签：${JSON.stringify({ before, after })}`)
    check(after.some((x) => x.id === tabId && x.pinned), '原钉住页签必须保持钉住')
    p = await h.panes()
    check(has(p, '钉页') !== undefined && has(p, '钉页-2') === undefined, `副面板应显示历史落点而不是改钉住页签：${JSON.stringify(p)}`)
    await h.page.locator(`.center-tab[data-tab-id="${tabId}"]`).click()
    await h.settle()
    p = await h.panes()
    check(has(p, '钉页-2')?.pane === 'side', `钉住页签自己的内容应原样保留：${JSON.stringify(p)}`)
})

await drain()
await browser?.close()
server?.close()
console.log(failed ? `${failed} 条失败` : '分屏探针全部通过')
process.exitCode = failed ? 1 : 0
