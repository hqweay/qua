/**
 * 真 Electron 里打开、关上 AI 助手，逐帧量：只有右槽在滑，左槽与正文不许横着窜；滑走的一直是助手，不是原来的卡片。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-assistant-open.mjs`
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-assistant-open-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) failed++
}
const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(1000)
  const click = async (sel) => {
    await page.evaluate(() => {
      const x = (s) => Math.round(document.querySelector(s).getBoundingClientRect().left)
      const seen = (s) => (document.querySelector(s)?.getClientRects().length ?? 0) > 0
      window.__rec = []
      const t0 = performance.now()
      const tick = () => {
        const dockEl = document.querySelector('#dock-right')
        const moving = dockEl.dataset.moving !== undefined
        const assistantUp = seen('#dock-right > .dock-stack > .dock-surface-host')
        window.__rec.push({ dock: x('#dock-right'), left: x('#dock-left'), doc: x('#doc'), cards: moving && !assistantUp && (dockEl.querySelector(':scope > .dock-stack')?.childElementCount ?? 0) > 0, stacked: document.getAnimations().some((a) => /^assistant-session/.test(a.animationName ?? '')) && moving })
        if (performance.now() - t0 < 600) requestAnimationFrame(tick)
      }
      tick()
    })
    await page.locator(sel).click()
    await page.waitForTimeout(700)
    return page.evaluate(() => window.__rec)
  }
  if ((await page.evaluate(() => document.body.dataset.dockRight)) === 'open') await click('#dock-right-collapse')
  for (const what of ['第一次打开', '关上', '再打开', '再关上']) {
    const f = await click('#assistant-toggle')
    const frames = new Set(f.map((x) => x.dock)).size
    const span = (k) => Math.max(...f.map((x) => x[k])) - Math.min(...f.map((x) => x[k]))
    const settled = Math.abs(f.at(-1).doc - f[0].doc)
    check(frames > 5 && span('left') === 0 && span('doc') <= settled + 1, `${what}：右槽滑了 ${frames} 个位置，左槽窜 ${span('left')}px，正文走 ${span('doc')}px（该走 ${settled}px）`)
    check(!f.some((x) => x.cards || x.stacked), `${what}：滑动时没有露出原来的卡片，也没有第二段进场`)
  }
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
