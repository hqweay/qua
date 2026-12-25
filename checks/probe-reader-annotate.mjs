/**
 * **探针：阅读「批注」快捷操作（PDF 区域 + EPUB 文字同一形状）**。
 *
 * 批注 ＝ 摘录 + 摘录下第一个空子块 + 焦点落进子块。钉五件事：
 * ① 划选/框选气泡里有「批注」按钮；② 点它建出摘录块，摘录恰好一个子块且为空；
 * ③ 右槽开书卡、光标真落在子块行里，阅读面不离场；④ 直接打字进子块（不用再找落点）；
 * ⑤ 一次 ⌘Z 把一整条摘录连子块一起撤回（同一笔事务；输入会话内的打字撤销走右槽
 * 编辑器既有语义，不在这里钉）。
 * 跑法：`VITE_QUA_TEST=1 vite build` 后 `QUA_NO_DEV=1 node checks/probe-reader-annotate.mjs`
 */
import { createHash } from 'node:crypto'
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'
import { SEED_BOOK_HASH, seedBookBytes } from '../src/core/fixtures/assets.ts'
import { SEED_BOOK_ID } from '../src/core/fixtures/seed.ts'

/** 一页真 PDF：一个色块 + 一行字（与 probe-region-cite 同一份字节） */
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

/** 光标真落在某块行里（右槽卡内）——与 probe-region-cite 同一份判据 */
const caretInDockRow = (blockId) =>
  page.waitForFunction(
    (bid) => {
      const sel = window.getSelection()
      const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
      return Boolean(anchor?.closest?.('.blk')?.dataset?.blockId === bid && anchor?.closest?.('.dock-card'))
    },
    blockId,
    { timeout: 8000 },
  )

try {
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.focus())

  // —— PDF：按住主修饰键框选 → 气泡点「批注图片」——
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 15000 })
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media', { pick: 'owned' }))
  await (await chooserPromise).setFiles({ name: '探针.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.waitForTimeout(800)
  const bookId = await page.evaluate((hash) => window.__qua.allBlocks().find((b) => b.props?._asset === hash)?.id ?? '', pdfHash)
  if (!bookId) throw new Error('book block not found')

  await page.evaluate((id) => window.__qua.invoke('core.reader/open', { blockId: id }), bookId)
  await page.waitForFunction(() => document.querySelector('.reader-page canvas')?.width > 10, null, { timeout: 20000 })
  await page.waitForTimeout(600)
  const pageBox = await page.locator('.reader-page').first().boundingBox()
  const sx = pageBox.x + pageBox.width * 0.15
  const sy = pageBox.y + pageBox.height * 0.18
  await page.mouse.move(sx, sy)
  await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control')
  await page.mouse.down()
  await page.mouse.move(sx + 160, sy + 100, { steps: 12 })
  await page.mouse.up()
  await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control')
  await page.waitForFunction(() => document.querySelector('.selbar'), null, { timeout: 10000 })
  out.pdfAnnotateBtn = await page.locator('.sel-btn[data-tip="批注图片"]').count()
  await page.locator('.sel-btn[data-tip="批注图片"]').click()
  await page.waitForTimeout(1200)

  out.pdf = await page.evaluate(() => {
    // allBlocks 是投影（不带 children）：子块归属走真实 store
    const exProj = window.__qua.allBlocks().find((b) => b.props?._cite?.locator?.source === 'region')
    const ex = exProj ? window.__qua.__editor.store.find(exProj.id) : undefined
    const row = ex?.children?.[0]
    const childId = row?.id ?? ''
    const childRow = childId ? document.querySelector(`.dock-card .blk[data-block-id="${childId}"]`) : null
    const sel = window.getSelection()
    const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
    return {
      excerptId: ex?.id ?? '',
      childCount: ex?.children?.length ?? -1,
      childEmpty: row ? (row.content?.length ?? 0) === 0 || (row.content ?? []).every((r) => !r.text) : false,
      childId,
      childRowInDock: Boolean(childRow),
      caretInChild: (anchor?.closest?.('.blk')?.dataset?.blockId ?? '') === childId && anchor?.closest?.('.dock-card') != null,
      readerPages: document.querySelectorAll('.reader-page').length,
    }
  })
  if (!out.pdf.childId) throw new Error(`pdf annotate did not create child: ${JSON.stringify(out.pdf)}`)
  await caretInDockRow(out.pdf.childId).catch(() => {})
  out.pdf.caretInChildAfterWait = await page.evaluate((cid) => {
    const sel = window.getSelection()
    const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
    return (anchor?.closest?.('.blk')?.dataset?.blockId ?? '') === cid && anchor?.closest?.('.dock-card') != null
  }, out.pdf.childId)


  // —— EPUB：帧内选字 → 气泡点「批注」→ 打字进子块——
  const epubChooserPromise = page.waitForEvent('filechooser', { timeout: 15000 })
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-media', { pick: 'owned' }))
  await (await epubChooserPromise).setFiles({
    name: '探针.epub',
    mimeType: 'application/epub+zip',
    buffer: Buffer.from(seedBookBytes()),
  })
  try {
    await page.waitForFunction(({ hash, seedId }) =>
      Boolean(window.__qua.allBlocks().find((b) => b.props?._asset === hash && b.id !== seedId)), { hash: SEED_BOOK_HASH, seedId: SEED_BOOK_ID }, { timeout: 15000 })
  } catch {
    const dump = await page.evaluate(() => ({
      assets: window.__qua.allBlocks().filter((b) => b.props?._asset).map((b) => ({ id: b.id, asset: String(b.props._asset).slice(0, 8) })),
      active: window.__qua.activeEditor?.()?.sel ?? null,
      caretBlock: window.__qua.activeEditor?.()?.caretBlock?.() ?? null,
    })).catch(() => null)
    throw new Error(`epub book not found; dump=${JSON.stringify(dump)}`)
  }
  const epubBookId = await page.evaluate(({ hash, seedId }) =>
    window.__qua.allBlocks().find((b) => b.props?._asset === hash && b.id !== seedId)?.id ?? '', { hash: SEED_BOOK_HASH, seedId: SEED_BOOK_ID })
  if (!epubBookId) throw new Error('epub book not found')

  await page.evaluate((id) => window.__qua.invoke('core.reader/open', { blockId: id }), epubBookId)
  await page.waitForTimeout(2000)
  const frameLoc = page.locator('.reader-epub-frame').first()
  await frameLoc.waitFor({ state: 'attached', timeout: 30000 })
  await page.waitForFunction(async () => {
    const f = document.querySelector('.reader-epub-frame')
    return Boolean(f?.contentDocument?.body && f.contentDocument.body.textContent?.trim())
  }, null, { timeout: 30000 })
  await page.waitForTimeout(800)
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
  out.epubAnnotateBtn = await page.locator('.sel-btn[data-tip="批注"]').count()
  await page.locator('.sel-btn[data-tip="批注"]').click()

  // 焦点落进子块（右槽卡装载可能慢，给足时间；等不到就如实记 false）
  const epubChildId = await page
    .waitForFunction(
      (bid) => {
        const exProj = window.__qua.allBlocks().find((b) => b.props?._cite?.block === bid && b.props?._cite?.locator?.kind === 'epub')
        const ex = exProj ? window.__qua.__editor.store.find(exProj.id) : undefined
        return ex?.children?.[0]?.id ?? false
      },
      epubBookId,
      { timeout: 8000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => '')
  out.epubChildId = epubChildId
  if (!epubChildId) throw new Error('epub annotate did not create child')
  await caretInDockRow(epubChildId).catch(() => {})

  out.epub = await page.evaluate((cid) => {
    const sel = window.getSelection()
    const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
    return {
      caretInChild: (anchor?.closest?.('.blk')?.dataset?.blockId ?? '') === cid && anchor?.closest?.('.dock-card') != null,
      epubFrames: document.querySelectorAll('.reader-epub-frame').length,
    }
  }, epubChildId)

  // 直接打字：焦点已在子块里，字应进子块。读数走 store 真值——同块可能在多张卡各画一行，
  // 按 DOM 第一行读会读到别张卡的投影（probe-region-cite 同一条坑）
  await page.keyboard.type('我的批注')
  await page.waitForTimeout(900)
  out.epub.focusBeforeUndo = await page.evaluate((cid) => {
    const sel = window.getSelection()
    const anchor = sel?.anchorNode instanceof Element ? sel.anchorNode : sel?.anchorNode?.parentElement
    return (anchor?.closest?.('.blk')?.dataset?.blockId ?? '') === cid
  }, epubChildId)
  out.epub.typedText = await page.evaluate((cid) => {
    const b = window.__qua.__editor.store.find(cid)
    const fromStore = (b?.content ?? []).filter((r) => r.t === 'text').map((r) => r.v).join('')
    if (fromStore) return fromStore
    const rows = [...document.querySelectorAll(`.dock-card .blk[data-block-id="${cid}"] .tx`)]
    return rows.map((el) => (el.textContent ?? '').trim()).filter(Boolean).join('/')
  }, epubChildId)

  out.epub.excerptExists = await page.evaluate((bid) =>
    window.__qua.allBlocks().some((b) => b.props?._cite?.block === bid && b.props?._cite?.locator?.kind === 'epub'), epubBookId)

  // ⑤ 同笔事务：一次 ⌘Z 撤掉 EPUB 摘录（连子块），再一次撤掉 PDF 区域摘录（连子块）；
  // 分两笔时一次只会撤掉子块、摘录还在。撤销放最后：中途撤销会让右槽光标停在已删行上，
  // 后续插入命令按活动编辑器落点静默落空（探针时序坑，不是产品路径）。
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  out.epub.goneAfterOneUndo = await page.evaluate((bid) =>
    window.__qua.allBlocks().every((b) => !(b.props?._cite?.block === bid && b.props?._cite?.locator?.kind === 'epub')), epubBookId)
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(800)
  out.pdf.goneAfterTwoUndos = await page.evaluate(() =>
    window.__qua.allBlocks().every((b) => b.props?._cite?.locator?.source !== 'region'))

  console.log(JSON.stringify(out, null, 1))
  const ok =
    out.pdfAnnotateBtn === 1 &&
    out.pdf.childCount === 1 &&
    out.pdf.childEmpty &&
    out.pdf.childRowInDock &&
    out.pdf.caretInChildAfterWait &&
    out.pdf.readerPages === 1 &&
    out.pdf.goneAfterTwoUndos &&
    out.epubAnnotateBtn === 1 &&
    out.epub.caretInChild &&
    out.epub.epubFrames >= 1 &&
    out.epub.typedText.includes('我的批注') &&
    out.epub.excerptExists &&
    out.epub.goneAfterOneUndo
  console.log(ok ? 'PROBE PASS' : 'PROBE FAIL')
  process.exitCode = ok ? 0 : 1
} finally {
  // 收尾挂起不该吞掉结论：关不掉就限时放行让进程退出
  const giveUp = new Promise((r) => setTimeout(r, 5000))
  await Promise.race([ctx.close(), giveUp]).catch(() => {})
  await Promise.race([browser.close(), giveUp]).catch(() => {})
}
