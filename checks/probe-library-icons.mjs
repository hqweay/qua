/** Cold-start library icons, on current source and disposable browser data. */
import { createServer } from 'vite'
import { mkLibraryDoc, mkLibraryRoot } from '../src/core/library/library.ts'
import { DOC_TREE_PROP } from '../src/core/doctree/doc-tree.ts'
import { CORE_ICON_PATHS } from '../src/view/icon-core.ts'
import { assert, launch, openPage } from '../scripts/harness.mjs'

const server = await createServer({ mode: 'test', server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } })
let browser
try {
  await server.listen(0)
  const base = 'http://127.0.0.1:' + server.httpServer.address().port + '/'
  browser = await launch()
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const { page, errors } = await openPage(browser, ctx, base)
  const untitled = mkLibraryDoc('')
  const folder = mkLibraryDoc('')
  const custom = mkLibraryDoc('自定义图标')
  custom.props._icon = 'lucide:star'
  const child = mkLibraryDoc('普通子文档')
  const entries = [
    { id: 'empty-leaf', ref: untitled.id, parent: '', ord: 'a0' },
    { id: 'empty-folder', ref: folder.id, parent: '', ord: 'a1' },
    { id: 'custom-icon', ref: custom.id, parent: '', ord: 'a2' },
    { id: 'child', ref: child.id, parent: folder.id, ord: 'a0' },
    { id: 'child-copy', ref: child.id, parent: '', ord: 'a3' },
  ]
  await page.evaluate(({ docs, root, prop, entries }) => {
    const q = window.__qua
    q.__editor.write(tx => {
      for (const doc of docs) tx.insert(doc, null, 0)
      if (!q.__editor.store.find(root.id)) tx.insert(root, null, 0)
      tx.setProp(root.id, prop, entries)
    })
    q.invoke('core.longlib/open')
  }, { docs: [untitled, folder, custom, child], root: mkLibraryRoot(Date.now()), prop: DOC_TREE_PROP, entries })
  const side = page.locator('.doctree[data-skin="longlib"]')
  const row = id => side.locator('.doctree-row[data-entry="' + id + '"]')
  await row('empty-folder').waitFor()
  const actual = await page.evaluate(() => Object.fromEntries(['empty-leaf','empty-folder','custom-icon','child-copy'].map(id => {
    const row = document.querySelector('.doctree[data-skin="longlib"] [data-entry="' + id + '"]')
    const icon = row.querySelector('.doctree-icon')
    return [id, { name: row.querySelector('.doctree-name').textContent, ref: icon.dataset.icon, path: icon.querySelector('svg').innerHTML, tip: icon.dataset.tip ?? '' }]
  })))
  for (const [id, name] of [['empty-leaf','file-text'], ['empty-folder','folder'], ['custom-icon','star'], ['child-copy','file-text']]) {
    const want = CORE_ICON_PATHS[name]
    assert(actual[id].ref === 'lucide:' + name && actual[id].path !== '', JSON.stringify(actual[id]))
    const same = await page.evaluate(({id,want}) => {
      const icon = document.querySelector('.doctree[data-skin="longlib"] [data-entry="' + id + '"] .doctree-icon svg')
      const temp = document.createElementNS('http://www.w3.org/2000/svg','svg')
      temp.innerHTML = want
      return icon.innerHTML === temp.innerHTML
    }, {id,want})
    assert(same && !actual[id].tip, id + ' rendered incorrect/placeholder icon ' + JSON.stringify(actual[id]))
  }
  assert(actual['empty-leaf'].name === '未命名文档' && actual['empty-folder'].name === '未命名文档', 'test title not identical')
  assert(await row('child-copy').locator('.doctree-mark[data-shared="1"]').count() === 1, 'clone mark retained')
  await row('empty-folder').locator('[data-act="twist"]').click()
  await page.waitForFunction(() => [...document.querySelectorAll('.doctree[data-skin="longlib"] .doctree-name')].filter(el => el.textContent === '普通子文档').length === 2)
  const icon = row('empty-folder').locator('.doctree-icon svg')
  const stable = await icon.evaluate(el => {
    const row = el.closest('.doctree-row')
    for (let i=0;i<12;i++) row.querySelector('[data-act="twist"]').click()
    return el === row.querySelector('.doctree-icon svg')
  })
  assert(stable, 'rapid expansion breaks stable icon')
  assert(errors.length === 0, errors.join('\n'))
  console.log('PASS unnamed leaf=file-text, unnamed parent=folder, custom=star, cloned row mark retained, rapid toggles keep SVG stable')
} finally {
  await browser?.close()
  await server.close()
}
