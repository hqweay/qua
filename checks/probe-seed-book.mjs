/**
 * **探针：种子里的样本书与摘录长出来没有**。
 *
 * 点射只能证明「没把旧东西弄坏」，证不了「新样本立住了」——所以两面都读：
 *   ① DOM：书卡（`.asset-book`）与摘录行尾出处 chip（`.blk-cite`）；
 *   ② 模型：书块 `_asset` 指向样本书 hash、摘录 `_cite` 指向书块、「所有书」查询命中。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 node checks/probe-seed-book.mjs`
 */
import { launch, freshPage, resolveBase } from '../scripts/harness.mjs'
import { SEED_BOOK_HASH } from '../src/core/fixtures/assets.ts'

const { base } = await resolveBase()
const browser = await launch()
const { ctx, page } = await freshPage(browser, base)
const out = {}
try {
  await page.evaluate(() => window.__qua.quiet(true))
  // 打开「写作示范」页（书块宿主在这一页）
  await page.evaluate(() => {
    const p = window.__qua.pages().find((x) => (x.title ?? '').startsWith('写作示范'))
    if (!p) throw new Error('no 写作示范 page')
    window.__qua.invoke('core.page/open', { pageId: p.id })
  })
  await page.waitForTimeout(800)

  out.dom = await page.evaluate(() => {
    const bookCard = document.querySelector('.asset-book')
    return {
      bookCards: document.querySelectorAll('.asset-book').length,
      bookTitle: bookCard?.querySelector('.asset-book-head')?.textContent?.trim() ?? '',
      bookBadge: bookCard?.querySelector('.asset-book-badge')?.textContent?.trim() ?? '',
    }
  })

  out.model = await page.evaluate((bookHash) => {
    const all = window.__qua.allBlocks()
    const book = all.find((b) => b.props?._type === 'core/asset' && b.props?._asset === bookHash)
    const excerpt = all.find((b) => b.props?._cite?.block && b.id !== book?.id)
    const booksQuery = all.find((b) => b.props?._query?.where?.asset === 'book')
    return {
      bookFound: Boolean(book),
      bookId: book?.id ?? '',
      bookText: book?.text ?? '',
      excerptFound: Boolean(excerpt),
      excerptId: excerpt?.id ?? '',
      excerptCite: excerpt ? {
        block: excerpt.props._cite.block,
        locator: excerpt.props._cite.locator,
        text: excerpt.text,
      } : null,
      excerptPointsToBook: Boolean(book && excerpt && excerpt.props._cite.block === book.id),
      booksQueryFound: Boolean(booksQuery),
      booksQuerySpec: booksQuery?.props?._query ?? null,
    }
  }, SEED_BOOK_HASH)

  // 摘录是森林顶层块：默认屏（journal 流 / 写作示范页）都不装载它 —— 定位它的行再读 chip
  if (out.model.excerptId) {
    await page.evaluate((id) => window.__qua.invoke('core.block/focus-block', { blockId: id }), out.model.excerptId)
    await page.waitForTimeout(1200)
    await page.evaluate(() => document.querySelector('#editor')?.scrollBy(0, 400))
    await page.waitForTimeout(600)
  }
  out.domExcerpt = await page.evaluate(() => {
    const chip = document.querySelector('.blk-cite')
    return {
      excerptFound: Boolean(chip),
      chipText: chip?.textContent?.trim() ?? '',
      chipClass: chip?.className ?? '',
      chipForBook: chip?.dataset.cite ?? '',
      chipDangling: chip?.dataset.dangling ?? '',
    }
  })

  console.log(JSON.stringify(out, null, 1))
  const ok =
    out.dom.bookCards >= 1 &&
    out.domExcerpt.excerptFound &&
    out.domExcerpt.chipText.length > 0 &&
    out.domExcerpt.chipDangling !== '1' &&
    out.model.bookFound &&
    out.model.excerptPointsToBook &&
    out.model.booksQueryFound
  console.log(ok ? 'PROBE PASS' : 'PROBE FAIL')
  process.exitCode = ok ? 0 : 1
} finally {
  await ctx.close()
  await browser.close()
}
