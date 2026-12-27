/** Regression: removed Collections panel and retained notes. Serves current source in a separate test-mode Vite on a random port. */
import { createServer } from 'vite'
import { DOC_TREE_BLOCK_ID, DOC_TREE_PROP } from '../src/core/doctree/doc-tree.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { assert, launch, openPage, reopenPage, key } from '../scripts/harness.mjs'

const server = await createServer({ mode: 'test', server: { host: '127.0.0.1', port: 0, strictPort: false, open: false, hmr: false } })
let browser, ctx, page, errors
try {
  await server.listen(0)
  const base = 'http://127.0.0.1:' + server.httpServer.address().port + '/'
  browser = await launch()
  const legacyPanel = { kind: 'derived', card: 'doctree', instance: 'retired' }
  ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await ctx.addInitScript(({ legacyPanel }) => {
    if (localStorage.getItem('qua-retired-fixture')) return
    localStorage.setItem('qua-retired-fixture', '1')
    localStorage.setItem('qua.device', JSON.stringify({ backend: 'local-storage', envelope: 1, data: {
      prefs: {
        dock: { seededDefaults: 4, left: { open: true, activeTab: 'old', tabs: [
          { id: 'surviving', title: '保留其它卡', cards: ['calendar'] },
          { id: 'old', full: true, cards: [legacyPanel] },
        ] }, right: { open: true, activeTab: 'r', tabs: [{ id: 'r', cards: ['belongs'] }] } },
        keys: { 'core.doctree/show|null': 'ctrl+9' },
        docTreeOpen: { 'old-book': true },
      },
      folded: {}, bodyFolded: {},
    } }))
  }, { legacyPanel })
  ;({ page, errors } = await openPage(browser, ctx, base))
  const oldPage = mkPageBlock('保留旧笔记')
  oldPage.children.push(mkBlock('保留旧正文'))
  const tag = mkPageBlock('保留旧规则来源')
  const entries = [{ id: 'old-book', ref: oldPage.id, parent: '', ord: 'a0', tag: tag.id }]
  const table = { ...mkBlock('', { props: { [DOC_TREE_PROP]: entries } }), id: DOC_TREE_BLOCK_ID }
  await page.evaluate(bs => {
    const q = window.__qua
    q.__editor.write(tx => { for (const b of bs) tx.insert(b, null, 0) })
  }, [oldPage, tag, table])
  const snapshot = () => page.evaluate(() => window.__qua.snapshot())
  const legacyBytes = () => page.evaluate(id => JSON.stringify(window.__qua.__editor.store.find(id)?.props?._docTree), DOC_TREE_BLOCK_ID)
  const before = await legacyBytes()
  assert(before === JSON.stringify(entries), '旧目录位置表需要原样存在')
  await page.locator('#dock-left .dock-tab-add').click()
  assert(await page.locator('.layer-item[data-id="doctree"]').count() === 0, '添加面板不应提供已删除的入口')
  assert(await page.locator('.layer-item[data-id="longlib"]').count() === 1, '资料库入口保留')
  assert(await page.locator('.layer-item[data-id="belongs"]').count() === 1, '目录/所属入口保留')
  await page.locator('.layer-item[data-id="longlib"]').click()
  const side = () => page.locator('.doctree[data-skin="longlib"]')
  await side().waitFor()
  const create = async name => {
    await side().locator('.doctree-head [aria-label="新建文档"]').click()
    await page.waitForTimeout(300)
    await page.keyboard.type(name)
    await page.waitForTimeout(350)
  }
  const row = name => side().locator('.doctree-row[data-entry]', { hasText: name })
  await create('新资料A')
  await create('新资料B')
  await row('新资料A').waitFor()
  await row('新资料B').waitFor()
  await row('新资料A').click({ button: 'right' })
  await page.locator('.layer-item[data-id="mirror"]').click()
  await page.keyboard.type('新资料B')
  await page.waitForTimeout(250)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  const parent = row('新资料B')
  if (await parent.getAttribute('aria-expanded') === 'false') await parent.locator('[data-act="twist"]').click()
  assert(await row('新资料A').count() === 2, '新版资料库镜像两处')
  const results = await page.evaluate(async () => {
    const q = window.__qua
    return await Promise.all(['show', 'collect', 'add-page', 'locate'].map(name => q.invoke('core.doctree/' + name)))
  })
  assert(results.every(r => !r?.ok), '四条旧命令不再可执行')
  await page.keyboard.press(key('ctrl+9'))
  assert(await page.locator('.doctree[data-skin="doctree"]').count() === 0, '旧快捷键不再打开面板')
  await page.evaluate(() => window.__qua.invoke('core.search/open'))
  const input = page.locator('.popover.search-overlay .search-face-input')
  await input.waitFor()
  await input.fill('保留旧正文')
  await page.locator('.popover.search-overlay .search-row').filter({ hasText: '保留旧正文' }).first().waitFor()
  await page.keyboard.press('Escape')
  assert(await legacyBytes() === before, '新资料库操作不能写旧目录数据')
  assert(!errors.length, errors.join(' | '))
  ;({ ctx, page, errors } = await reopenPage(browser, ctx, base, page))
  assert(await legacyBytes() === before, '重新打开后旧规则/位置表字节保留')
  assert(await page.evaluate(id => window.__qua.__editor.store.find(id)?.children.some(b => b.content.some(r => r.v === '保留旧正文')), oldPage.id), '重新打开后原正文保留')
  assert(await page.locator('.doctree[data-skin="doctree"]').count() === 0, '重开不会恢复旧皮肤')
  const state = await snapshot()
  assert(!JSON.stringify(state).includes('doctree@retired'), '旧布局的条目已干净降级')
  assert(!errors.length, errors.join(' | '))
  console.log('PASS old pane/shortcut/commands removed; old placement+rule+body unchanged across reopening; new library create/mirror and search working')
} finally {
  await browser?.close()
  await server.close()
}
