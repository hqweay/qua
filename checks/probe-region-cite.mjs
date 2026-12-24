/**
 * **探针：摘录高亮点击定位（PDF＋EPUB 同一形状）**。
 *
 * ①悬停高亮只换指针（PDF 看计算样式、EPUB 看帧内根元素 cursor）；
 * ②plain click 高亮 → 右槽开摘录的父容器卡并落行（光标进那一行），阅读面不离场；
 * ③点空白处不触发（卡不新开）。
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-region-cite.mjs`
 */
import { createHash } from 'node:crypto'
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'
import { SEED_BOOK_HASH, seedBookBytes } from '../src/core/fixtures/assets.ts'
import { SEED_BOOK_ID } from '../src/core/fixtures/seed.ts'

/** 一页真 PDF：一个色块 + 一行字（与 probe-region-alt 同一份字节） */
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
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 15000 })
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media', { pick: 'owned' }))
  await (await chooserPromise).setFiles({ name: '探针.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.waitForTimeout(800)
  const bookId = await page.evaluate((hash) => window.__qua.allBlocks().find((b) => b.props?._asset === hash)?.id ?? '', pdfHash)
  if (!bookId) throw new Error('book block not found')

  // 先造一条区域摘录（⌥拖动，与 probe-region-alt 同一路径）
  await page.evaluate((id) => window.__qua.invoke('core.reader/open', { blockId: id }), bookId)
  await page.waitForFunction(() => document.querySelector('.reader-page canvas')?.width > 10, null, { timeout: 20000 })
  await page.waitForTimeout(600)
  const pageBox = await page.locator('.reader-page').first().boundingBox()
  const sx = pageBox.x + pageBox.width * 0.15
  const sy = pageBox.y + pageBox.height * 0.18
  await page.mouse.move(sx, sy)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(sx + 160, sy + 100, { steps: 12 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await page.waitForFunction(() => document.querySelector('.selbar'), null, { timeout: 10000 })
  await page.locator('.sel-btn[data-tip="摘录图片"]').click()
  await page.waitForTimeout(900)
  const excerptId = await page.evaluate(() =>
    window.__qua.allBlocks().find((b) => b.props?._cite?.locator?.kind === 'pdf')?.id ?? '')
  out.pdfExcerptId = excerptId
  if (!excerptId) throw new Error('region excerpt not created')
  const dockCardsFor = (id) => page.locator(`.dock-card[data-card-id="${id}"]`).count()

  // ① 悬停高亮中心：指针变 pointer；移开回 text
  const cx = sx + 80
  const cy = sy + 50
  await page.mouse.move(cx, cy, { steps: 6 })
  await page.waitForTimeout(300)
  out.pdfCursorOnCite = await page.evaluate(() => {
    const s = document.querySelector('.reader-text-layer span')
    return s ? getComputedStyle(s).cursor : ''
  })
  await page.mouse.move(pageBox.x + pageBox.width * 0.5, pageBox.y + pageBox.height * 0.85, { steps: 6 })
  await page.waitForTimeout(300)
  out.pdfCursorOffCite = await page.evaluate(() => {
    const s = document.querySelector('.reader-text-layer span')
    return s ? getComputedStyle(s).cursor : ''
  })

  // ③ 点空白（页底，无摘录）：不开卡
  await page.mouse.click(pageBox.x + pageBox.width * 0.5, pageBox.y + pageBox.height * 0.85)
  await page.waitForTimeout(500)
  out.dockCardsAfterBlankClick = await dockCardsFor(bookId)

  // ② 点高亮中心：右槽开书卡、落行到摘录、阅读面还在
  await page.mouse.click(cx, cy)
  await page.waitForTimeout(1500)
  out.afterPdfClick = await page.evaluate((eid) => {
    const card = document.querySelector('.dock-card[data-card-id] .blk')?.closest('.dock-card')
    const allCards = [...document.querySelectorAll('.dock-card[data-card-id]')]
    const row = document.querySelector(`.dock-card .blk[data-block-id="${eid}"]`)
    const sel = window.getSelection()
    return {
      cardIds: allCards.map((c) => c.dataset.cardId),
      rowInDock: Boolean(row),
      caretInRow: row && sel?.anchorNode ? row.contains(sel.anchorNode) : false,
      readerPages: document.querySelectorAll('.reader-page').length,
      card: card?.dataset.cardId ?? '',
    }
  }, excerptId)
  out.pdfDone = true

  // —— EPUB：自己注一本真 EPUB（种子书字节），帧内选字造摘录，再点高亮——
  const epubChooserPromise = page.waitForEvent('filechooser', { timeout: 15000 })
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media', { pick: 'owned' }))
  await (await epubChooserPromise).setFiles({
    name: '探针.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(seedBookBytes()),
  })
  await page.waitForTimeout(1000)
  const epubBookId = await page.evaluate(({ hash, seedId }) =>
    window.__qua.allBlocks().find((b) => b.props?._asset === hash && b.id !== seedId)?.id ?? '', { hash: SEED_BOOK_HASH, seedId: SEED_BOOK_ID })
  await page.evaluate((id) => window.__qua.invoke('core.reader/open', { blockId: id }), epubBookId)
  await page.waitForTimeout(2000)
  const frameLoc = page.locator('.reader-epub-frame').first()
  await frameLoc.waitFor({ state: 'attached', timeout: 30000 })
  await page.waitForFunction(async () => {
    const f = document.querySelector('.reader-epub-frame')
    return Boolean(f?.contentDocument?.body && f.contentDocument.body.textContent?.trim())
  }, null, { timeout: 30000 })
  await page.waitForTimeout(800)
  // 帧内选第一段文字前 24 字 → 选区气泡 → 点「摘录」造一条 EPUB 摘录
  await frameLoc.evaluate((el) => {
    const doc = el.contentDocument
    const win = el.contentWindow
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node && !(node.textContent ?? '').trim()) node = walker.nextNode()
    if (!node) throw new Error('no text node in epub frame')
    const range = doc.createRange()
    range.setStart(node, 0)
    range.setEnd(node, Math.min(24, node.textContent.length))
    const sel = win.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  await page.waitForFunction(() => document.querySelector('.selbar'), null, { timeout: 10000 })
  await page.locator('.sel-btn[data-tip="摘录"]').click()
  await page.waitForTimeout(1200)
  const epubExcerptId = await page.evaluate((bookId2) =>
    window.__qua.allBlocks().find((b) => b.props?._cite?.block === bookId2 && b.props?._cite?.locator?.kind === 'epub')?.id ?? '', epubBookId)
  out.epubIds = { epubBookId, epubExcerptId }
  if (!epubExcerptId) throw new Error('epub excerpt not created')
  await page.waitForTimeout(300)
  const frameBox = await frameLoc.boundingBox()
  const epubRect = await frameLoc.evaluate((el) => {
    const w = el.contentWindow
    const h = w?.CSS?.highlights?.get('qua-reader-cite')
    if (!h) return null
    for (const range of h) {
      const r = range.getClientRects()[0]
      if (r && r.width > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }
    return null
  })
  out.epubRect = epubRect
  if (epubRect && frameBox) {
    const px = frameBox.x + epubRect.x
    const py = frameBox.y + epubRect.y
    await page.mouse.move(px, py, { steps: 8 })
    await page.waitForTimeout(400)
    out.epubCursorOnCite = await frameLoc.evaluate((el) => el.contentDocument?.documentElement?.style.cursor ?? '')
    await page.mouse.click(px, py)
    // 落行含卡装载重试：等光标真进摘录行（上限 6s，装载跟不上就老实报 false）
    await page.waitForFunction((eid) => {
      const sel = window.getSelection()
      const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
      return Boolean(anchor?.closest?.('.blk')?.dataset?.blockId === eid && anchor?.closest?.('.dock-card'))
    }, epubExcerptId, { timeout: 6000 }).catch(() => {})
    out.afterEpubClick = await page.evaluate((eid) => {
      const allCards = [...document.querySelectorAll('.dock-card[data-card-id]')]
      const row = document.querySelector(`.dock-card .blk[data-block-id="${eid}"]`)
      const sel = window.getSelection()
      const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
      const ae = document.activeElement
      return {
        cardIds: allCards.map((c) => c.dataset.cardId),
        rowInDock: Boolean(row),
        // 光标判据按锚点归属：同一块可能在多张卡里各画一行（盘内小卡/窗口卡），
        // querySelector 取到的第一行未必是落光标那张卡的那一行
        caretInRow: (anchor?.closest?.('.blk')?.dataset?.blockId ?? '') === eid && anchor?.closest?.('.dock-card') != null,
        activeDesc: ae ? `${ae.tagName}.${ae.className}`.slice(0, 60) : '',
      }
    }, epubExcerptId)
  }
  console.log(JSON.stringify(out, null, 1))
  const ok =
    out.pdfCursorOnCite === 'pointer' &&
    out.pdfCursorOffCite === 'text' &&
    out.dockCardsAfterBlankClick === 0 &&
    out.afterPdfClick.cardIds.includes(bookId) &&
    out.afterPdfClick.rowInDock &&
    out.afterPdfClick.readerPages === 1 &&
    Boolean(epubRect) &&
    out.epubCursorOnCite === 'pointer' &&
    out.afterEpubClick?.cardIds.includes(epubBookId) &&
    out.afterEpubClick?.rowInDock &&
    out.afterEpubClick?.caretInRow
  console.log(ok ? 'PROBE PASS' : 'PROBE FAIL')
  process.exitCode = ok ? 0 : 1
} finally {
  await ctx.close()
  await browser.close()
}
