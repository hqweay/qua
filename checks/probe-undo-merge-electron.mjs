/**
 * 探针：桌面版连续打字是**一步撤销**，粘贴与停顿后再打各自独占一步。
 *
 * 桌面版的撤销账本在宿主进程，编辑器每次击键都是一个「动作袋」；合并意图没带过去时，
 * 每个字各成一步，⌘Z 要按十几次才退得掉一句话（网页版一直是好的，两条路不是同一份代码）。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-undo-merge-electron.mjs`
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-undo-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (actual, expected, msg) => {
  if (actual === expected) return
  failed++
  console.error(`FAIL ${msg}：${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`)
}
const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(500)
  const id = await page.evaluate(() => {
    const q = window.__qua
    q.quiet(true)
    q.invoke('core.page/create')
    const first = q.__editor.doc.roots[0].children[0].id
    q.focusBlock(first, 0)
    return first
  })
  await page.waitForTimeout(300)
  const text = () => page.evaluate((id) => document.querySelector(`#editor .blk[data-block-id="${id}"] .tx`)?.textContent ?? null, id)
  const press = async (key) => {
    await page.keyboard.press(key)
    await page.waitForTimeout(250)
  }
  /**
   * CDP 的 keyboard.type 偶发单次 >1s 的派发延迟，会被 1200ms 合并窗口当成用户停顿，
   * 把同一段连续输入误拆成两步撤销。逐字走同步编辑命令：仍触发同一 input/撤销路径，
   * 但派发间隔由探针自己掌握。
   */
  const type = async (chars) => {
    for (const ch of chars) {
      const ok = await page.evaluate((c) => document.execCommand('insertText', false, c), ch)
      if (!ok) throw new Error(`insertText failed: ${ch}`)
      await page.waitForTimeout(40)
    }
  }
  const erase = async (count) => {
    for (let i = 0; i < count; i++) {
      const ok = await page.evaluate(() => document.execCommand('delete'))
      if (!ok) throw new Error('execCommand delete failed')
      await page.waitForTimeout(40)
    }
  }

  // 首字的输入路径会带上一次性的装载/重排开销；负载下那次开销可能超过合并窗口，
  // 把首字单独切成一步。先用一发「打字＋删除」把它耗掉，再等过合并窗口开始计量。
  await type('x')
  await erase(1)
  await page.waitForTimeout(1800)
  check(await text(), '', '预热后应为空')
  await type('hello world')
  await page.waitForTimeout(1500)
  await type(' again')
  await page.waitForTimeout(300)
  check(await text(), 'hello world again', '前置')
  await press('ControlOrMeta+z')
  check(await text(), 'hello world', '停顿后打的那段应一步退掉')
  await press('ControlOrMeta+z')
  check(await text(), '', '第一段也应一步退掉')
  await press('ControlOrMeta+y')
  check(await text(), 'hello world', '重做应整段回来')
  await press('ControlOrMeta+y')
  check(await text(), 'hello world again', '再重做应回到停手那一刻')

  // 连删同理；删与打不并在一起
  await erase(6)
  await page.waitForTimeout(300)
  check(await text(), 'hello world', '连删六下')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    const animate = Element.prototype.animate
    window.__restored = []
    Element.prototype.animate = function (frames, options) {
      if (options?.id === 'qua-edit' || options?.id === 'qua-restore-text') {
        window.__restored.push({ id: options.id, blockId: this.closest('.blk')?.dataset.blockId })
      }
      return animate.call(this, frames, options)
    }
  })
  await press('ControlOrMeta+z')
  check(await text(), 'hello world again', '连删应一步撤回')
  check(await page.evaluate((blockId) => window.__restored.some((a) => a.id === 'qua-restore-text' && a.blockId === blockId), id), true, '撤回连删应只标出补回的文字')
  await page.waitForFunction(() => !document.querySelector('.restored-text'))

  // 桌面端先应用宿主返回的操作，再恢复选区。中间重绘可能把本该淡入的行提前画完。
  await page.evaluate((blockId) => window.__qua.focusBlock(blockId, 'hello world again'.length), id)
  await press('Enter')
  const split = await page.evaluate(() => window.__qua.__editor.sel?.aBlock)
  if (!split || split === id) throw new Error('回车后应落在新块')
  await press('Backspace')
  await page.evaluate(() => { window.__restored.length = 0 })
  await press('ControlOrMeta+z')
  await page.waitForFunction((blockId) => window.__qua.__editor.blockEl(blockId), split)
  check(await page.evaluate((blockId) => window.__restored.filter((a) => a.blockId === blockId && a.id === 'qua-edit').length, split), 1, '撤回合并只让恢复的块入场一次')

  // 删块后光标在下一行。恢复的行还在屏内时，不能再按光标行的位置把整屏拉走。
  const removed = await page.evaluate((blockId) => {
    const q = window.__qua
    const ed = q.__editor
    const ids = [blockId]
    for (let i = 0; i < 40; i++) ids.push(ed.insert.insertBlockAfter(ids.at(-1), `Line ${i}`))
    const target = ids.at(-4)
    q.focusBlock(target, 3)
    ed.blockEl(target).scrollIntoView({ block: 'center' })
    return target
  }, split)
  await press('Escape')
  await press('Delete')
  await page.waitForFunction((key) => !window.__qua.__editor.blockEl(key), removed)
  await page.evaluate(() => {
    const scroll = document.querySelector('#scroll')
    const top = scroll.scrollTop
    if (top <= 0 || top >= scroll.scrollHeight - scroll.clientHeight) throw new Error('撤回前应停在可滚动页面中段')
    let drift = 0
    let frame
    const sample = () => {
      drift = Math.max(drift, Math.abs(scroll.scrollTop - top))
      frame = requestAnimationFrame(sample)
    }
    sample()
    window.__stopDrift = () => {
      cancelAnimationFrame(frame)
      return Math.max(drift, Math.abs(scroll.scrollTop - top))
    }
  })
  await press('ControlOrMeta+z')
  await page.waitForFunction((key) => window.__qua.__editor.blockEl(key), removed)
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.id === 'qua-edit').map((a) => a.finished)))
  check(await page.evaluate(() => window.__stopDrift()), 0, '撤回屏内删除时，每帧视口偏移都应为零')
} finally {
  await app.close()
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {}
}
console.log(failed ? `${failed} 条失败` : '桌面撤销合并通过')
process.exitCode = failed ? 1 : 0
