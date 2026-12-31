/** 先按测试模式构建，再运行 node checks/probe-card-cover.mjs。只使用临时浏览器上下文和本地拦截的图片。 */
import assert from 'node:assert/strict'
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

process.env.QUA_NO_DEV = '1'
const { base, server } = await resolveBase()
const browser = await launch()
try {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1480, height: 1040 } })
  page.setDefaultTimeout(5000)
  const external = 'https://cover.test/picture?id=portrait'
  const wide = 'https://cover.test/picture?id=landscape'
  const navigations = []
  page.on('popup', (p) => navigations.push(p.url()))
  await page.route('https://cover.test/**', (route) => {
    if (route.request().resourceType() !== 'image') {
      navigations.push(route.request().url())
      return route.abort()
    }
    const dims = route.request().url() === external ? 'width="180" height="320"' : 'width="320" height="180"'
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" ${dims}><rect width="100%" height="100%" fill="teal"/></svg>` })
  })
  await page.evaluate(() => {
    const q = window.__qua
    q.quiet(true)
    const p = q.pages().find((p) => p.title.includes('写作示范')) ?? q.pages()[1]
    q.invoke('core.page/open', { pageId: p.id })
  })
  const seedImage = page.locator('#editor .atom-image img').first()
  await seedImage.waitFor()
  const [hash, local] = await seedImage.evaluate((img) => [img.closest('.atom-asset').dataset.assetHash, img.src])
  assert.match(local, /^blob:/)
  const ids = await page.evaluate(({ external, wide, hash }) => {
    const q = window.__qua
    const id = (n) => n.toString(16).padStart(32, '0')
    const [group, photos, tag, host] = [1, 2, 3, 4].map((v) => id(0xaf000 + v))
    const cardIds = []
    const row = (id, text, props) => ({ id, content: [{ t: 'text', v: text }], props, created: 1, modified: 1, children: [] })
    q.forceForest((forest) => {
      forest.push(row(group, '栏目', { _kind: 'text' }), row(photos, '图片', { _kind: 'asset', _cardinality: 'many' }))
      forest.push(row(tag, '测试标签', { _lists: ['tag'], _aliases: ['封面点击测试'] }))
      for (const [i, values] of [[external, wide, hash], [hash], [wide], [external], []].entries()) {
        const blockId = id(0xaf010 + i)
        cardIds.push(blockId)
        forest.push(row(blockId, '海报 ' + i, { _tags: [tag], [group]: i % 2 ? '乙' : '甲', ...(values.length ? { [photos]: values } : {}) }))
      }
      const cards = { columns: 3, masonry: true, gallery: { coverProp: photos } }
      forest.push(row(host, '封面视图', {
        _query: { where: { tag } },
        _views: [{ id: 'cards', kind: 'cards', cards, displayProps: [photos] }],
        _activeView: 'cards',
      }))
    })
    q.invoke('core.block/focus-block', { blockId: host })
    return { host, group, photos, cardIds }
  }, { external, wide, hash })
  const grid = page.locator('#editor .vcards:visible').first()
  const card = (n) => grid.locator(`.vcard[data-block-id="${ids.cardIds[n]}"]`)
  const cover = (n) => card(n).locator(':scope > .vcard-cover')
  const change = (cmd, patch) => page.evaluate(({ cmd, patch, blockId }) =>
    window.__qua.invoke(cmd, { owner: { kind: 'block', blockId }, viewId: 'cards', ...patch }), { cmd, patch, blockId: ids.host })
  const active = () => page.evaluate(() => window.__qua.snapshot().activeId)
  const preview = async (target, expected, key) => {
    const before = await active()
    if (key) await target.press(key)
    else await target.click()
    const viewer = page.locator('.lightbox')
    await viewer.locator('.lightbox-img[data-ready="1"]').waitFor()
    assert.equal(await viewer.count(), 1)
    assert.equal(await viewer.locator('img').getAttribute('src'), expected)
    const scale = Number(await viewer.getAttribute('data-scale'))
    await viewer.locator('[data-action="zoom-in"]').click()
    assert.ok(Number(await viewer.getAttribute('data-scale')) > scale)
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'detached' })
    assert.equal(await active(), before, '预览不能进入卡片')
    assert.equal(await page.locator('.props-drawer:visible, .vcard .inline-editor').count(), 0)
    assert.deepEqual(navigations, [])
  }
  await cover(0).locator('img').waitFor()
  assert.equal(await grid.getAttribute('data-preset'), 'block')
  assert.equal(await grid.getAttribute('data-masonry'), '1')
  assert.equal(await cover(4).count(), 0)
  await preview(cover(0).locator('img'), external)
  await preview(cover(1), local, 'Enter')
  await preview(cover(2), wide, 'Space')
  const dims = await cover(0).evaluate((el) => [el.clientWidth, el.clientHeight, el.firstElementChild.clientWidth])
  assert.ok(Math.abs(dims[0] * 16 / 9 - dims[1]) < 2 && dims[0] === dims[2], '封面铺满卡宽并保留原比例')
  await card(0).locator('.vcard-body .tx').first().click()
  await card(0).locator('.inline-editor').waitFor()
  await page.keyboard.press('Escape')
  await card(0).locator('.inline-editor').waitFor({ state: 'detached' })
  console.log('PASS 块卡、正文编辑、瀑布流、空图、内外图片、键盘、缩放、Esc')
  await change('core.view/set-cards-preset', { preset: 'gallery' })
  await card(0).locator('.vcard-summary').waitFor()
  await preview(cover(0), external)
  const photos = (n) => card(n).locator(`.vcard-prop[data-prop-id="${ids.photos}"] .prop-asset-img`)
  assert.equal(await photos(0).count(), 3)
  for (const [i, ref] of [external, wide, local].entries()) await preview(photos(0).nth(i), ref)
  await preview(photos(1), local)
  console.log('PASS 画廊封面和单值、多值图片缩略图只打开命中图')
  await change('core.view/set-group', { groupBy: ids.group })
  await card(0).locator('.vcard-grip').waitFor()
  await preview(cover(0), external)
  await card(0).locator('.vcard-grip').dragTo(card(1))
  await page.waitForFunction(({ cardIds, group }) => window.__qua.__editor.store.find(cardIds[0]).props[group] === '乙', ids)
  await preview(cover(0), external)
  await card(0).locator('.vcard-summary').click({ position: { x: 3, y: 3 } })
  await page.waitForFunction((id) => window.__qua.snapshot().activeId === id, ids.cardIds[0])
  assert.equal(await page.locator('.lightbox').count(), 0)
  console.log('PASS 分组、拖卡换列、点击摘要空白仍打开原卡')
  await ctx.close()
} finally {
  await browser.close()
  server.close()
}
