/**
 * 探针：插入代码块后**直接打字**——字必须进这个代码块。
 *
 * 曾经的坏法：离屏测高替屏上的行另造一份，而代码岛每块只有一份，被搬进那行离屏 DOM；
 * 可见的代码块当场清空、焦点掉到 body，接着打的字全丢（空闲回调触发，约 40–150ms 后）。
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 node checks/probe-code-insert-focus.mjs`
 */
import { launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const state = (id) => page.evaluate((id) => {
  const host = document.querySelector(`#editor .blk[data-block-id="${id}"] .blk-code-host`)
  return {
    height: host?.getBoundingClientRect().height ?? 0,
    inCode: Boolean(host?.contains(document.activeElement)),
    // 代码正文存在 `_code` 属性里，不在行内容里
    text: JSON.stringify(window.__qua.__editor.store.find(id)?.props?._code ?? ''),
  }
}, id)
try {
  await page.goto(base)
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(400)
  const code = await page.evaluate(() => {
    const q = window.__qua
    q.quiet(true)
    q.invoke('core.page/create')
    q.focusBlock(q.__editor.doc.roots[0].children[0].id, 0)
    q.invoke('core.editor/insert-block', { type: 'code' })
    return q.__editor.sel?.aBlock ?? ''
  })
  // 等过离屏测高的空闲回调
  await page.waitForTimeout(700)
  const before = await state(code)
  check(before.height > 0 && before.inCode, `插入后代码块应看得见且拿着键盘：${JSON.stringify(before)}`)
  await page.keyboard.type('let a = 1')
  await page.waitForTimeout(300)
  const after = await state(code)
  check(after.text.includes('let a = 1') && after.inCode, `打的字应进代码块：${JSON.stringify(after)}`)

  // 接着在下面插一行：键盘跟着光标走，不许被代码块抢回去
  const below = await page.evaluate((id) => {
    const q = window.__qua
    q.invoke('core.editor/insert-block', { blockId: id, text: '' })
    return q.__editor.sel?.aBlock ?? ''
  }, code)
  await page.waitForTimeout(700)
  await page.keyboard.type('下一行')
  await page.waitForTimeout(200)
  const kept = await state(code)
  const next = await page.evaluate((id) => window.__qua.__editor.store.find(id)?.content.map((run) => run.v ?? '').join(''), below)
  check(kept.text.includes('let a = 1') && kept.height > 0 && next === '下一行', `新行应收到字、代码不变：${JSON.stringify({ kept, next })}`)
} finally {
  await browser.close()
  server?.close()
}
console.log(failed ? `${failed} 条失败` : '代码块插入即写通过')
process.exitCode = failed ? 1 : 0
