import assert from 'node:assert/strict'

// A valid caret, then the form owns focus for real: both anchoring and committing must use the original position.
export async function linkComposerAnchor(page) {
  const id = await page.evaluate(() => {
    const q = window.__qua
    q.quiet(true)
    return q.__editor.insert.insertBlockAfter(q.blocks()[0].id, '甲乙丙丁')
  })
  assert.ok(id)
  const open = () => page.evaluate((id) => {
    window.__qua.focusBlock(id, 2)
    return window.__qua.invoke('core.editor/insert-link', {}, 'api')
  }, id)
  const form = page.locator('.popover form.popover-anchor')
  const read = () => page.evaluate((id) => window.__qua.__editor.store.find(id)?.content.map((r) => [r.t, r.v, r.url]), id)
  await open()
  const url = form.locator('input[data-link-url]')
  await url.fill('https://example.invalid/qua-regression')
  await form.locator('input[data-link-text]').fill('取消')
  await page.keyboard.press('Escape')
  await form.waitFor({ state: 'detached' })
  assert.deepEqual(await read(), [['text', '甲乙丙丁', undefined]])
  await open()
  await url.fill('https://example.invalid/qua-regression')
  await form.locator('input[data-link-text]').fill('资料')
  await form.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await form.locator('button[type=submit]').click()
  await form.waitFor({ state: 'detached' })
  assert.deepEqual(await read(), [
    ['text', '甲乙', undefined], ['link', '资料', 'https://example.invalid/qua-regression'], ['text', '丙丁', undefined],
  ])
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await page.waitForFunction((id) => window.__qua.__editor.store.find(id)?.content.every((r) => r.t !== 'link'), id)
  assert.deepEqual(await read(), [['text', '甲乙丙丁', undefined]])
}
