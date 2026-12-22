/**
 * 探针：**虚拟化的滚动联动**（换窗跟随滚动、滚动位置不跳、DOM 有界）。
 *
 * 回答三件事：
 *   ① 打开虚拟化后，一页 N 块的 DOM 只有窗口那几行（不是 N）；
 *   ② 把滚动条往下拖一段 ⇒ 窗口真的跟着换（顶部那一块变了），且 `scrollTop` 不被改写；
 *   ③ 再滚回顶部 ⇒ 窗口回到头，头占位消失。
 *
 * 用法：pnpm build:test && node checks/probe-virtual-scroll.mjs
 * ⚠️ 诊断探针，不进 gate（验收仍以真机手感为准）。
 */
import { _electron } from 'playwright-core'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CACHE = join(ROOT, '.cache', 'virt-scroll')
rmSync(CACHE, { recursive: true, force: true })
mkdirSync(CACHE, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(...a)
const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE

const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${CACHE}`, '--no-sandbox', '--disable-gpu'], env: cleanEnv })
const page = await app.firstWindow()
await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
await page.evaluate(() => window.__qua?.quiet?.(true))
await sleep(500)

const ROWS = 300
/** 往**当前正在看的**那一块底下灌 300 行（编辑器只画它的 doc） */
await page.evaluate((rows) => {
  const hex = (n) => n.toString(16).padStart(32, '0')
  const active = window.__qua.snapshot().activeId
  window.__qua.forceForest((forest) => {
    const flat = []
    const walk = (bs) => {
      for (const b of bs) {
        flat.push(b)
        walk(b.children)
      }
    }
    walk(forest)
    const host = flat.find((b) => b.id === active) ?? flat[0]
    if (!host) return
    host.children.length = 0
    for (let i = 0; i < rows; i++) {
      host.children.push({
        id: hex(0xa0000 + i),
        content: [{ t: 'text', v: `第 ${i} 行 / 共 ${rows} 行` }],
        children: [],
        created: 1,
        modified: 1,
        props: {},
      })
    }
  })
}, ROWS)
await sleep(300)
// 默认即窗口化；对照探针显式关一档量全挂载基线（dev-only，不落盘）
await page.evaluate(() => window.__qua.__editor.setVirtualize(false))
await sleep(200)

const stats = () => page.evaluate(() => window.__qua.snapshot())
const topBlock = () =>
  page.evaluate(() => {
    const host = document.getElementById('scroll')
    const top = host.getBoundingClientRect().top
    for (const el of document.querySelectorAll('#editor .blk')) {
      if (el.getBoundingClientRect().bottom > top) return el.dataset.blockId ?? ''
    }
    return ''
  })
const scrollTo = (y) =>
  page.evaluate((top) => {
    const host = document.getElementById('scroll')
    host.scrollTop = top
    return host.scrollTop
  }, y)
/** 视口内是否出现了占位块（此前用户看到的那条虚线空白框） */
const placeholderInViewport = () =>
  page.evaluate(() => {
    const area = document.getElementById('scroll').getBoundingClientRect()
    return [...document.querySelectorAll('#editor .ph')].some((el) => {
      const r = el.getBoundingClientRect()
      return r.height > 0 && r.bottom > area.top + 1 && r.top < area.bottom - 1
    })
  })

log(`① 先看不开虚拟化：${ROWS + 1} 行的页全进 DOM`)
const before = await stats()
log(`   blocks=${before.blocks} domBlocks=${before.domBlocks} domNodes=${before.domNodes} virtualize=${before.virtualize}`)

log('\n② 打开虚拟化（radius=5）')
await page.evaluate(() => window.__qua.__editor.setVirtualize(true, 5))
await sleep(200)
const v1 = await stats()
const t1 = await topBlock()
const ph1 = await placeholderInViewport()
log(`   domBlocks=${v1.domBlocks} domNodes=${v1.domNodes} virtualize=${v1.virtualize} 顶部=${t1} 视口内有占位=${ph1}`)

log('\n③ 往下滚 4000px：窗口应当跟着换，scrollTop 不被改写')
const applied = await scrollTo(4000)
await sleep(250)
const v2 = await stats()
const t2 = await topBlock()
const kept = await page.evaluate(() => document.getElementById('scroll').scrollTop)
const ph2 = await placeholderInViewport()
log(`   请求 scrollTop=${applied} 实际=${kept} domBlocks=${v2.domBlocks} 顶部=${t2} 视口内有占位=${ph2}`)

log('\n④ 再滚回顶部')
await scrollTo(0)
await sleep(250)
const v3 = await stats()
const t3 = await topBlock()
const head = await page.evaluate(() => document.querySelector('#editor .ph[data-ph="head"]') !== null)
const ph3 = await placeholderInViewport()
log(`   domBlocks=${v3.domBlocks} 顶部=${t3} 还有头占位=${head} 视口内有占位=${ph3}`)

log('\n⑤ 宽度拖动：拖动中不换窗/不重建，落定后最多重建一次，占位仍不进视口')
await page.evaluate(() => {
  window.__qua.perfReset()
  const el = document.querySelector('#editor .blk[data-block-id]')
  window.__probeRow = el
  window.__probeRowId = el?.dataset.blockId ?? ''
})
for (const w of [280, 320, 260, 340, 300]) {
  await page.evaluate((width) => {
    document.getElementById('app').style.setProperty('--dock-right-w', `${width}px`)
  }, w)
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}
const duringWidth = await page.evaluate(() => {
  const p = window.__qua.perf()
  const row = window.__probeRowId
    ? document.querySelector(`#editor .blk[data-block-id="${window.__probeRowId}"]`)
    : null
  return {
    sameRow: window.__probeRow === row,
    applyWindowCalls: p.render.applyWindowCalls,
    heightIndexBuilds: p.render.heightIndexBuilds,
  }
})
await sleep(300)
const afterWidth = await page.evaluate(() => {
  const p = window.__qua.perf()
  return {
    applyWindowCalls: p.render.applyWindowCalls,
    heightIndexBuilds: p.render.heightIndexBuilds,
    phInView: [...document.querySelectorAll('#editor .ph')].some((el) => {
      const area = document.getElementById('scroll').getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return r.height > 0 && r.bottom > area.top + 1 && r.top < area.bottom - 1
    }),
  }
})
await page.evaluate(() => document.getElementById('app').style.removeProperty('--dock-right-w'))
await sleep(200)
log(`   拖动中 sameRow=${duringWidth.sameRow} applyWindow=${duringWidth.applyWindowCalls} heightIndexBuilds=${duringWidth.heightIndexBuilds}`)
log(`   落定后 applyWindow=${afterWidth.applyWindowCalls} heightIndexBuilds=${afterWidth.heightIndexBuilds} 视口内有占位=${afterWidth.phInView}`)

log('\n⑥ 虚拟化下滚追加：增量续尾，不退回整页，DOM 仍有界')
const beforeAppend = await page.evaluate(() => {
  window.__qua.perfReset()
  const ed = window.__qua.__editor
  return { roots: ed.doc.roots.length, rows: ed.rows().length }
})
await page.evaluate(() => {
  const sc = document.getElementById('scroll')
  sc.scrollTop = sc.scrollHeight
  sc.dispatchEvent(new Event('scroll'))
})
await sleep(900)
const afterAppend = await page.evaluate(() => {
  const ed = window.__qua.__editor
  const p = window.__qua.perf()
  const area = document.getElementById('scroll').getBoundingClientRect()
  const phInView = [...document.querySelectorAll('#editor .ph')].some((el) => {
    const r = el.getBoundingClientRect()
    return r.height > 0 && r.bottom > area.top + 1 && r.top < area.bottom - 1
  })
  return {
    roots: ed.doc.roots.length,
    rows: ed.rows().length,
    domBlocks: window.__qua.snapshot().domBlocks,
    renderAllCalls: p.render.renderAllCalls,
    heightIndexBuilds: p.render.heightIndexBuilds,
    phInView,
    tail: document.querySelector('#editor > .ph[data-ph="tail"]') !== null,
  }
})
const appendOk =
  afterAppend.rows > beforeAppend.rows &&
  afterAppend.domBlocks < afterAppend.rows / 2 &&
  afterAppend.renderAllCalls === 0 &&
  afterAppend.heightIndexBuilds === 0 &&
  afterAppend.phInView === false
log(`   roots=${beforeAppend.roots}→${afterAppend.roots} rows=${beforeAppend.rows}→${afterAppend.rows} domBlocks=${afterAppend.domBlocks} renderAll=${afterAppend.renderAllCalls} heightIndexBuilds=${afterAppend.heightIndexBuilds} 尾占位=${afterAppend.tail} 占位入视口=${afterAppend.phInView}`)

const bounded = v1.domBlocks > 0 && v1.domBlocks < ROWS / 2 && v2.domBlocks > 0 && v2.domBlocks < ROWS / 2
const settleBounded = duringWidth.sameRow && duringWidth.applyWindowCalls === 0 && duringWidth.heightIndexBuilds === 0 && afterWidth.applyWindowCalls <= 1 && afterWidth.heightIndexBuilds <= 1 && afterWidth.phInView === false
const pass =
  bounded &&
  ph1 === false &&
  ph2 === false &&
  ph3 === false &&
  t1 !== '' &&
  t2 !== '' &&
  t1 !== t2 &&
  kept === applied &&
  t3 === t1 &&
  head === false &&
  settleBounded &&
  appendOk
log(`\n${pass ? 'PASS' : 'FAIL'}：DOM 有界=${v1.domBlocks}/${v2.domBlocks}（<${ROWS / 2}） 占位不入视口=${!ph1 && !ph2 && !ph3} 换窗=${t1}→${t2} scrollTop 保持=${kept === applied} 回顶=${t3 === t1} 宽度拖动中不重建=${duringWidth.sameRow && duringWidth.applyWindowCalls === 0 && duringWidth.heightIndexBuilds === 0} 落定≤1=${afterWidth.applyWindowCalls}/${afterWidth.heightIndexBuilds} 虚拟化追加=${appendOk}`)
await app.close()
process.exit(pass ? 0 : 1)
