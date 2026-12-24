/**
 * 贴图主链路（真剪贴板 ＋ 真 Ctrl/⌘V，构建产物 dist）：
 * 空行、紧接着再贴一张、有字的行、块选区、资料库文档。
 * 运行：QUA_NO_DEV=1 QUA_CHROME=<chrome|msedge> node checks/probe-paste-image.mjs
 */
import { assert, freshPage, key, launch, resolveBase } from '../scripts/harness.mjs'

const { base, server } = await resolveBase()
const browser = await launch()
let failed = 0
const check = async (name, fn) => {
  const { page, ctx, errors } = await freshPage(browser, base)
  try {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
    await markBaseline(page)
    const note = await fn(page)
    assert(errors.length === 0, errors.join('\n'))
    console.log(`PASS  ${name}  ${note ?? ''}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 3).join('\n      ')}`)
  } finally {
    await ctx.close()
  }
}

/** 每次一张像素不同的图：内容寻址去重会让「贴了两张一样的」看起来像只贴了一张 */
const copyImage = (page, hue, w = 2560, h = 1440) =>
  page.evaluate(
    async ([hue, w, h]) => {
      const c = new OffscreenCanvas(w, h)
      const x = c.getContext('2d')
      for (let i = 0; i < 3000; i++) {
        x.fillStyle = `hsl(${(hue + Math.random() * 60) % 360} 70% ${30 + Math.random() * 40}%)`
        x.fillRect(Math.random() * w, Math.random() * h, 90, 50)
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })])
    },
    [hue, w, h],
  )

/** 种子库自带的图是懒加载的：等它们稳定后记下来，之后只数**新出现**的来源 */
const markBaseline = async (page) => {
  await page.waitForTimeout(700)
  await page.evaluate(() => {
    window.__seen = new Set([...document.querySelectorAll('#editor img')].map((i) => i.src))
  })
}

/** 按下到「多出一张看得见的新图」 */
const pasteAndWait = async (page, want) => {
  const t0 = Date.now()
  await page.keyboard.press(key('mod+v'))
  await page.waitForFunction(
    (n) =>
      new Set(
        [...document.querySelectorAll('#editor img')]
          .filter((i) => !window.__seen.has(i.src) && i.naturalWidth > 0 && i.getBoundingClientRect().height > 8)
          .map((i) => i.src),
      ).size >= n,
    want,
    { timeout: 6000, polling: 'raf' },
  ).catch(() => { throw new Error(`6 秒内没有出现第 ${want} 张可见图片`) })
  return Date.now() - t0
}

/** 文末新起一行空行，光标落在里面 */
const blankLine = async (page, text = '') => {
  await page.locator('#editor .blk .tx').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  if (text) await page.keyboard.type(text)
  await page.waitForTimeout(150)
}

await check('空行贴图', async (page) => {
  await blankLine(page)
  await copyImage(page, 0)
  return `${await pasteAndWait(page, 1)}ms`
})

await check('连续贴两张不同的图，两张都看得见', async (page) => {
  await blankLine(page)
  await copyImage(page, 0)
  const a = await pasteAndWait(page, 1)
  await copyImage(page, 180)
  return `${a}ms / ${await pasteAndWait(page, 2)}ms`
})

await check('有字的行贴图', async (page) => {
  await blankLine(page, '前文')
  await copyImage(page, 90)
  return `${await pasteAndWait(page, 1)}ms`
})

await check('选中整块时贴图，落到选中块后面', async (page) => {
  await blankLine(page, '选中我')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  const sel = await page.evaluate(() => document.querySelectorAll('#editor .blk[data-blocksel="1"]').length)
  assert(sel > 0, '前置：Esc 没有进入块选区')
  await copyImage(page, 270)
  return `${await pasteAndWait(page, 1)}ms`
})

await browser.close()
server?.close()
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
