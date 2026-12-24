/**
 * **探针：⌥+拖动区域框选**（光标预告、起拖、拖中取消、复制行）。
 *
 * 三件事：①⌥拖出选框且裁图落库（_cite + _asset）；②拖动中 Esc 取消、不落库；
 * ③普通拖动仍是文本选区（无选框、气泡是文字摘录）。
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-region-alt.mjs`
 */
import { createHash } from 'node:crypto'
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'

/** 一页真 PDF：一个色块 + 一行字（pdf.js 要能解出页与文本层） */
function minimalPdf() {
  const content = '0.2 0.4 0.8 rg 80 500 300 120 re f\nBT /F1 24 Tf 80 700 Td (Hello Region) Tj ET\n'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const pdf = minimalPdf()
const pdfHash = createHash('sha256').update(pdf).digest('hex')
const { base } = await resolveBase()
const browser = await launch()
const { ctx, page } = await freshPage(browser, base)
const out = {}
try {
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.focus())
  // 入库一本 PDF 书卡：显式「插入文件块」命令 + 真 filechooser（字节由 node 侧给）
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 15000 })
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media', { pick: 'owned' }))
  const chooser = await chooserPromise
  await chooser.setFiles({ name: '探针.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.waitForTimeout(800)
  const bookId = await page.evaluate((hash) => {
    const b = window.__qua.allBlocks().find((x) => x.props?._asset === hash)
    return b?.id ?? ''
  }, pdfHash)
  out.bookId = bookId
  if (!bookId) throw new Error('book block not found by hash')
  await page.evaluate((id) => window.__qua.invoke('core.reader/open', { blockId: id }), bookId)
  await page.waitForFunction(() => document.querySelector('.reader-page canvas')?.width > 10, null, { timeout: 20000 })
  await page.waitForTimeout(600)

  const pageBox = await page.locator('.reader-page').first().boundingBox()
  out.pageBox = pageBox
  const cites = () => page.evaluate(() =>
    window.__qua.allBlocks().filter((b) => b.props?._cite?.locator?.kind === 'pdf').length)
  out.citesBefore = await cites()

  // ⌥ 用物理按住（keyboard.down）再动鼠标——冒烟既有口径，mouse.down 的 modifiers 在本机不落 altKey
  const drag = async (x1, y1, x2, y2, alt) => {
    await page.mouse.move(x1, y1)
    if (alt) await page.keyboard.down('Alt')
    await page.mouse.down()
    await page.mouse.move(x2, y2, { steps: 12 })
  }
  const releaseAlt = async () => page.keyboard.up('Alt')
  const sx = pageBox.x + pageBox.width * 0.15
  const sy = pageBox.y + pageBox.height * 0.18

  // ⓪ 按住 ⌥（还没按下鼠标）：页面指针换 crosshair，松开回去
  await page.keyboard.down('Alt')
  await page.mouse.move(sx + 40, sy + 40)
  out.cursorWhileAlt = await page.evaluate(() => {
    const s = document.querySelector('.reader-text-layer span')
    return s ? getComputedStyle(s).cursor : ''
  })
  await page.keyboard.up('Alt')
  await page.mouse.move(sx + 42, sy + 42)
  out.cursorAfterAltUp = await page.evaluate(() => {
    const s = document.querySelector('.reader-text-layer span')
    return s ? getComputedStyle(s).cursor : ''
  })

  // ② ⌥拖动中 Esc：取消，不落库
  await drag(sx, sy, sx + 140, sy + 90, true)
  out.marqueeDuringAltDrag = await page.locator('.reader-region-marquee').count()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await releaseAlt()
  await page.waitForTimeout(500)
  out.afterEsc = {
    cites: await cites(),
    selbar: await page.locator('.selbar').count(),
    regionLayers: await page.locator('.reader-region-layer').count(),
  }

  // ③ 普通拖动：仍是文本选区（字在页顶约 0.09–0.12 高处）
  const ty = pageBox.y + pageBox.height * 0.1
  await drag(pageBox.x + pageBox.width * 0.12, ty, pageBox.x + pageBox.width * 0.42, ty + 10, false)
  out.marqueeDuringPlainDrag = await page.locator('.reader-region-marquee').count()
  await page.mouse.up()
  await page.waitForTimeout(500)
  out.afterPlain = {
    selbarText: (await page.locator('.selbar').textContent().catch(() => ''))?.trim() ?? '',
    selection: await page.evaluate(() => window.getSelection()?.toString() ?? ''),
  }
  // 点页面空白处清选区（Esc 在阅读面是退面，不能借它清选区）
  await page.mouse.click(sx, sy + pageBox.height * 0.6)
  await page.waitForTimeout(300)
  out.readerStillOpen = await page.locator('.reader-page').count()

  // ① ⌥拖完：选框→气泡「摘录图片」→点它落库
  await drag(sx, sy, sx + 160, sy + 100, true)
  out.marqueeDuringAltDrag2 = await page.locator('.reader-region-marquee').count()
  await page.mouse.up()
  await releaseAlt()
  await page.waitForFunction(() => document.querySelector('.selbar'), null, { timeout: 10000 })
  out.selbarAfterAlt = (await page.locator('.selbar').textContent())?.trim() ?? ''
  out.selbarButtons = await page.locator('.selbar .sel-btn').count()
  out.selbarTips = await page.locator('.selbar .sel-btn').evaluateAll((bs) => bs.map((b) => b.dataset.tip ?? ''))
  await page.locator('.sel-btn[data-tip="摘录图片"]').click()
  await page.waitForTimeout(900)
  out.afterAlt = {
    cites: await cites(),
    citeShapes: await page.evaluate(() =>
      window.__qua.allBlocks()
        .filter((b) => b.props?._cite?.locator?.kind === 'pdf')
        .map((b) => ({ asset: Boolean(b.props?._asset), rects: b.props._cite.locator.spans?.[0]?.rects?.length ?? 0 }))),
  }

  console.log(JSON.stringify(out, null, 1))
  const ok =
    out.cursorWhileAlt === 'crosshair' &&
    out.cursorAfterAltUp === 'text' &&
    out.selbarButtons === 2 &&
    out.marqueeDuringAltDrag >= 1 &&
    out.afterEsc.cites === out.citesBefore &&
    out.afterEsc.selbar === 0 &&
    out.marqueeDuringPlainDrag === 0 &&
    out.afterPlain.selection.includes('Hello') &&
    out.selbarTips.includes('摘录图片') &&
    out.selbarTips.includes('复制图片') &&
    out.afterAlt.cites === out.citesBefore + 1 &&
    out.afterAlt.citeShapes.at(-1)?.asset === true
  console.log(ok ? 'PROBE PASS' : 'PROBE FAIL')
  process.exitCode = ok ? 0 : 1
} finally {
  await ctx.close()
  await browser.close()
}
