/**
 * 探针：**派生面订阅收敛之后，每次触发到底重画几遍？**
 *
 * 背景：侧槽卡＋中心面的重画收敛到一个去抖入口（正文 `change` 与 `store.apply`
 * 订阅两个触发源同口）。要回答的三个数（诊断探针，不进 gate）：
 *   ① 正文打字一 burst：槽 DOM 重建几 pass（双触发源是否被去抖合并）；
 *   ② 外部写（模拟同步 pull 的 `lib.apply`：`applyOps`＋`store.apply`）：
 *      编辑器绘制几遍、槽重建几 pass（`refreshAfterExternalWrite` 的手动
 *      `renderAll` 不在本探针射程内——它不在测试面暴露，本探针量的是订阅侧那一遍）；
 *   ③ 长任务有没有被订阅路径顶出来。
 *
 * 用法：pnpm build:test && node checks/probe-derived-refresh.mjs
 * 对照：注释掉 `main.ts` 的 `blocks.subscribe(...)` 一行并重建后重跑（场景 B 应为 0 pass）。
 */
import { _electron } from 'playwright-core'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CACHE = join(ROOT, '.cache', 'derived-refresh')
rmSync(CACHE, { recursive: true, force: true })
mkdirSync(CACHE, { recursive: true })
const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${CACHE}`, '--no-sandbox', '--disable-gpu'], env: cleanEnv })
const page = await app.firstWindow()
await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
await page.evaluate(() => window.__qua?.quiet?.(true))
await sleep(500)
await page.evaluate(() => window.__qua.setVirtualize(true, 12))
await sleep(300)

/** 灌 3000 行到活动页下：放大整槽重排里目录卡/窗口卡的 DOM 量 */
await page.evaluate((rows) => {
  const hex = (i) => i.toString(16).padStart(32, '0')
  const active = window.__qua.snapshot().activeId
  window.__qua.forceForest((forest) => {
    const flat = []
    const walk = (bs) => { for (const b of bs) { flat.push(b); walk(b.children) } }
    walk(forest)
    const host = flat.find((b) => b.id === active) ?? flat[0]
    if (!host) return
    host.children.length = 0
    for (let i = 0; i < rows; i++) {
      host.children.push({
        id: hex(0xb000000 + i),
        content: [{ t: 'text', v: `探针行 ${i}` }],
        children: [], created: 1, modified: 1, props: {},
      })
    }
  })
}, 3000)
await page.waitForFunction((want) => window.__qua.__editor.rows().length >= want, 3000, { timeout: 180000, polling: 500 })
await sleep(800)

/** 装计数器：编辑器两个整屏绘制口 + 两槽 DOM mutation + 长任务 */
await page.evaluate(() => {
  const ed = window.__qua.__editor
  const c = { renderAll: 0, preserving: 0, dockBatches: 0, dockAdded: 0, longtasks: 0, reset: null }
  const wrap = (obj, key, bucket) => {
    const orig = obj[key].bind(obj)
    obj[key] = (...a) => { c[bucket]++; return orig(...a) }
  }
  wrap(ed, 'renderAll', 'renderAll')
  wrap(ed.render, 'renderAllPreservingAnchor', 'preserving')
  const obs = new MutationObserver((muts) => {
    c.dockBatches++
    for (const m of muts) c.dockAdded += m.addedNodes.length
  })
  for (const sel of ['#dock-left', '#dock-right']) {
    const el = document.querySelector(sel)
    if (el) obs.observe(el, { childList: true, subtree: true })
  }
  try {
    new PerformanceObserver((list) => { c.longtasks += list.getEntries().length }).observe({ entryTypes: ['longtask'] })
  } catch { /* 无该入口的平台：数就是 0，别让探针死在数 0 上 */ }
  c.reset = () => { c.renderAll = 0; c.preserving = 0; c.dockBatches = 0; c.dockAdded = 0; c.longtasks = 0 }
  window.__probe = c
})

const snap = () => page.evaluate(() => ({
  probe: { ...window.__probe },
  editor: { ...window.__qua.perf().editor },
  store: { ...window.__qua.perf().store },
}))
const reset = () => page.evaluate(() => { window.__probe.reset(); window.__qua.perfReset() })

/* —— 场景 A：正文打字一 burst（30 键）—— */
const targetId = await page.evaluate(() => window.__qua.__editor.rows()[10]?.id ?? '')
await page.evaluate((id) => window.__qua.focusBlock(id, 0), targetId)
await reset()
const t0 = Date.now()
await page.keyboard.type('derived-refresh-probe-typing!', { delay: 10 })
await sleep(600)
const a = await snap()
console.log('A typing30', JSON.stringify({ wallMs: Date.now() - t0, ...a.probe, changeCalls: a.editor.changeCalls, notify: a.store.notifyCount }))

/* —— 场景 B：外部 apply 三连（模拟 pull 的 lib.apply 出口）—— */
await reset()
await page.evaluate(async () => {
  const ed = window.__qua.__editor
  const id = window.__qua.snapshot().activeId
  const sleep2 = (ms) => new Promise((r) => setTimeout(r, ms))
  for (let i = 0; i < 3; i++) {
    ed.store.apply([{ e: 'prop', block: id, name: '_icon', op: 'set', value: `lucide:probe-${i}`, at: Date.now() }])
    await sleep2(30)
  }
})
await sleep(600)
const b = await snap()
console.log('B externalApply3', JSON.stringify({ ...b.probe, notify: b.store.notifyCount }))

await app.close()
