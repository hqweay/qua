/**
 * 探针：**反复做同一件事，内存不许跟着次数涨**。
 *
 * 每个场景先热身，再测两段同样长的循环；强制回收后比较 DOM 节点、事件监听与 JS 堆。
 * 看的是「每一轮净增多少」：缓存会在热身里长满，真泄漏在第二段仍按次数线性增长。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-memory.mjs`
 * `QUA_MEM_ONLY=名字片段` 只跑一部分；`QUA_MEM_REPORT=1` 只报数不判红。
 */
import { launch, freshPage, key, resolveBase } from '../scripts/harness.mjs'

const ONLY = process.env.QUA_MEM_ONLY ?? ''
const REPORT = process.env.QUA_MEM_REPORT === '1'
/** 每轮净增的上限：节点与监听允许零头（浏览器自己的惰性对象），堆按 KB 计 */
const LIMIT = { nodes: 4, listeners: 1, heapKB: 24 }
const { base, server } = await resolveBase()
const browser = await launch()
const results = []

const inv = (page, name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
const rest = (page, ms = 60) => page.waitForTimeout(ms)

/** 造几页：普通、带镜像、带表格视图与查询 */
const seed = (page) =>
  page.evaluate(() => {
    const q = window.__qua
    q.quiet(true)
    const inv = (n, a = {}) => q.invoke(n, a)
    const pages = []
    for (let p = 0; p < 6; p++) {
      inv('core.page/create', { name: `内存页 ${p}` })
      const root = q.__editor.doc.roots[0]
      let at = root.children[0].id
      const lines = []
      for (let i = 0; i < 40; i++) {
        inv('core.editor/insert-block', { blockId: at, text: `第 ${p}-${i} 行，写一点不长不短的内容` })
        at = q.__editor.sel.aBlock
        lines.push(at)
      }
      pages.push({ id: root.id, lines })
    }
    // 镜像页：十面镜像指向第 0 页的行
    inv('core.page/create', { name: '镜像页' })
    const mirror = q.__editor.doc.roots[0].id
    let at = q.__editor.doc.roots[0].children[0].id
    for (let i = 0; i < 10; i++) {
      inv('core.editor/insert-block', { blockId: at, text: `m${i}` })
      const host = q.__editor.sel.aBlock
      inv('core.editor/insert-block', { blockId: host, text: `隔行 ${i}` })
      at = q.__editor.sel.aBlock
      q.focusBlock(host, 0)
      inv('core.editor/select-all')
      q.__editor.setSel({ aBlock: host, aOff: 0, hBlock: host, hOff: 0 })
      q.__editor.write((tx) => tx.patch(host, (b) => { b.content = [] }))
      q.__editor.renderBlock(host)
      q.focusBlock(host, 0)
      q.__editor.insert.insertRef({ to: pages[0].lines[i], label: `第 0-${i} 行` })
    }
    return { pages, mirror }
  })

const SCENARIOS = {
  '切换页面': async (page, d, i) => {
    await inv(page, 'core.block/focus-block', { blockId: d.pages[i % 6].id })
    await rest(page)
  },
  '进出镜像页': async (page, d) => {
    await inv(page, 'core.block/focus-block', { blockId: d.mirror })
    await rest(page, 90)
    await inv(page, 'core.block/focus-block', { blockId: d.pages[1].id })
    await rest(page)
  },
  '开关页签': async (page, d, i) => {
    await inv(page, 'core.block/focus-block', { blockId: d.pages[1 + (i % 5)].lines[i % 40], newTab: true })
    await rest(page)
    await inv(page, 'core.tab/close')
    await rest(page)
  },
  '开关分屏': async (page, d, i) => {
    if (i === 0) await inv(page, 'core.block/focus-block', { blockId: d.pages[2].id, newTab: true })
    const id = await page.evaluate(() => [...document.querySelectorAll('.center-tab')].find((x) => x.dataset.active !== '1')?.dataset.tabId)
    await inv(page, 'core.split/place', { tabId: id, side: 'right' })
    await rest(page, 90)
    await inv(page, 'core.split/close')
    await rest(page)
  },
  '右侧窗口': async (page, d, i) => {
    await inv(page, 'core.dock/open-block', { blockId: d.pages[1 + (i % 5)].id, side: 'right' })
    await rest(page, 90)
    await page.evaluate(() => document.querySelector('#dock-right .dock-card[data-window="1"] [data-dock-action="close"], #dock-right .dock-card[data-window="1"] > .dock-card-head > button:last-child')?.click())
    await rest(page)
  },
  '命令面板与菜单': async (page) => {
    await page.keyboard.press(key('mod+p'))
    await rest(page)
    await page.keyboard.press('Escape')
    await page.locator('.center-tab').first().click({ button: 'right' })
    await rest(page)
    await page.keyboard.press('Escape')
    await rest(page, 30)
  },
  '设置与搜索': async (page) => {
    await inv(page, 'core.surface/open', { kind: 'utility', id: 'settings' })
    await rest(page)
    await inv(page, 'core.surface/open', { kind: 'utility', id: 'search' })
    await rest(page)
    await inv(page, 'core.tab/close')
    await inv(page, 'core.tab/close')
    await rest(page)
  },
  '表格视图': async (page, d, i) => {
    if (i === 0) await page.evaluate((id) => window.__qua.invoke('core.view/insert', { blockId: id, kind: 'table' }), d.pages[3].id)
    await inv(page, 'core.block/focus-block', { blockId: d.pages[3].id })
    await rest(page, 90)
    await inv(page, 'core.block/focus-block', { blockId: d.pages[1].id })
    await rest(page)
  },
  '页内查找': async (page) => {
    await page.evaluate(() => window.__qua.__editor.focusSelf())
    await page.keyboard.press(key('mod+f'))
    await rest(page, 40)
    await page.keyboard.type('内容')
    await rest(page)
    await page.keyboard.press('Escape')
    await rest(page, 30)
  },
  '滚动日记流': async (page) => {
    await inv(page, 'core.journal/today')
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 1e6 })
    await rest(page)
    await page.evaluate(() => { document.querySelector('#scroll').scrollTop = 0 })
    await rest(page)
  },
}

const measure = async (cdp) => {
  for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage')
  const dom = await cdp.send('Memory.getDOMCounters')
  const heap = await cdp.send('Runtime.getHeapUsage')
  return { nodes: dom.nodes, listeners: dom.jsEventListeners, heapKB: heap.usedSize / 1024 }
}

const run = async (name, step) => {
  const { ctx, page, errors } = await freshPage(browser, base, { dsf: 1 })
  page.setDefaultTimeout(5000)
  try {
    const data = await seed(page)
    await rest(page, 400)
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('HeapProfiler.enable')
    let i = 0
    const loop = async (n) => {
      for (let k = 0; k < n; k++) await step(page, data, i++)
    }
    const W = 12
    const N = 24
    await loop(W)
    const a = await measure(cdp)
    await loop(N)
    const b = await measure(cdp)
    await loop(N)
    const c = await measure(cdp)
    const per = (x, y, k) => (y[k] - x[k]) / N
    const row = { name, errors: errors.slice(0, 2), at: { nodes: c.nodes, listeners: c.listeners, heapMB: c.heapKB / 1024 } }
    for (const k of ['nodes', 'listeners', 'heapKB']) row[k] = Math.min(per(a, b, k), per(b, c, k))
    row.bad = row.nodes > LIMIT.nodes || row.listeners > LIMIT.listeners || row.heapKB > LIMIT.heapKB
    results.push(row)
  } catch (e) {
    results.push({ name, bad: true, error: String(e).slice(0, 200) })
  } finally {
    await ctx.close()
  }
}

const queue = Object.entries(SCENARIOS).filter(([n]) => n.includes(ONLY))
await Promise.all(Array.from({ length: 5 }, async () => {
  while (queue.length > 0) await run(...queue.shift())
}))
const f = (n) => (n === undefined ? '-' : n.toFixed(1)).padStart(8)
console.log('每轮净增（取两段中较小的）      节点    监听    堆KB  |  结束时 节点 / 监听 / 堆MB')
for (const r of results.sort((x, y) => (y.nodes ?? 1e9) - (x.nodes ?? 1e9))) {
  console.log(`${r.bad ? '涨' : '稳'} ${r.name.padEnd(12, '　')} ${f(r.nodes)}${f(r.listeners)}${f(r.heapKB)}  |  ${r.at ? `${r.at.nodes} / ${r.at.listeners} / ${r.at.heapMB.toFixed(1)}` : r.error}${r.errors?.length ? `  ${r.errors[0]}` : ''}`)
}
await browser.close()
server?.close()
if (!REPORT && results.some((r) => r.bad)) process.exitCode = 1
