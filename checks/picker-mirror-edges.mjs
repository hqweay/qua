import assert from 'node:assert/strict'

// A fresh context/test library only. Fabricate two identically named blocks under different owners.
export async function pickerAndMirrorEdges(page) {
  const id = (s) => 'qa-edge-' + s
  const source = '一二三四五六七八九十'
  await page.evaluate(({ source }) => {
    const q = window.__qua
    const id = (s) => 'qa-edge-' + s
    const mk = (key, text, props, children = []) => ({
      id: id(key), content: text ? [{ t: 'text', v: text }] : [], children,
      ...(props ? { props } : {}), created: 1, modified: 1,
    })
    q.quiet(true)
    const roots = [
        mk('page', '来源测试页', { _lists: ['page'], _aliases: ['来源测试页'] }, [
          mk('src', '镜像源'), mk('before', source), {
            ...mk('host', ''), content: [{ t: 'ref', id: id('ref'), to: id('src'), label: '镜像源' }],
          }, mk('after', '后面一行'), mk('typing', ''), mk('hash', ''),
        ]),
        mk('date', '', { _date: '2026-12-17' }, [mk('log', '日志', null, [
          mk('match', '针线测试'), mk('tag', '', { _aliases: ['针线主题'], _lists: ['tag'] }),
        ])]),
        mk('other', '归档', null, [mk('dup', '针线测试')]),
        mk('root-tag', '', { _aliases: ['针线顶层'], _lists: ['tag'] }),
    ]
    q.__editor.write((tx) => {
      const add = (b, owner) => {
        tx.insert({ ...b, children: [] }, owner, Number.MAX_SAFE_INTEGER)
        for (const child of b.children) add(child, b.id)
      }
      for (const b of roots) add(b, null)
    })
    q.__editor.renderAll()
    q.invoke('core.page/open', { pageId: id('page') })
  }, { source })
  const focus = (name, off) => page.evaluate(({ id, off }) => {
    window.__qua.focusBlock(id, off)
    window.__qua.__editor.focusSelf({ preventScroll: true })
  }, { id: id(name), off })
  const checkPath = async (row, terms) => {
    await row.waitFor()
    const text = await row.locator('.layer-source-path').innerText()
    for (const term of terms) assert.ok(text.includes(term), text)
    const pos = await row.evaluate((el) => {
      const title = el.querySelector('.layer-label').getBoundingClientRect()
      const path = el.querySelector('.layer-source-path').getBoundingClientRect()
      const box = el.getBoundingClientRect()
      return [path.left, path.bottom, title.left, title.top, title.bottom, box.bottom]
    })
    assert.ok(Math.abs(pos[0] - pos[2]) < 2 && pos[1] <= pos[3] + 1 && pos[4] <= pos[5] + 1, pos.join(', '))
  }
  await page.locator('#editor [data-block-id="qa-edge-host"] .mirror-head').waitFor({ state: 'attached' })
  await focus('typing', 0)
  await page.keyboard.type('@')
  await page.keyboard.insertText('针线')
  const row = (kind, name) => page.locator(`.layer-item[data-id="retrieval/${kind}/${id(name)}"]`)
  const match = row('block', 'match')
  await checkPath(match, ['2026', '日志'])
  await checkPath(row('block', 'dup'), ['归档'])
  assert.equal(await match.locator('.layer-label').innerText(), '[针线测试]')
  assert.ok(await match.locator('.layer-label mark').count() > 0)
  await match.click()
  await page.waitForFunction((id) => window.__qua.__editor.store.find(id)?.content.some((r) =>
    r.t === 'ref' && r.to === 'qa-edge-match' && r.label === '针线测试'), id('typing'))
  await focus('hash', 0)
  await page.keyboard.type('#')
  await page.keyboard.insertText('针线')
  const tag = row('tag', 'tag')
  await checkPath(tag, ['2026', '日志'])
  assert.ok(!(await tag.locator('.layer-label').innerText()).startsWith('['))
  const rootTag = row('tag', 'root-tag')
  await rootTag.waitFor()
  assert.equal(await rootTag.locator('.layer-source-path').count(), 0)
  await tag.click()
  await page.waitForFunction((a) => window.__qua.__editor.store.find(a).props?._tags?.includes('qa-edge-tag'), id('hash'))
  const selectHost = () => page.evaluate((id) => {
    const q = window.__qua
    q.focusBlock(id, 0)
    q.__editor.focusSelf({ preventScroll: true })
    if (!q.__editor.selectMirrorElement(id)) throw new Error('mirror not selected')
  }, id('host'))
  const caret = (name, off) => page.waitForFunction(({ id, off }) => {
    const s = window.__qua.__editor.readSel()
    const dom = document.getSelection()
    const anchor = dom?.anchorNode
    const el = anchor instanceof Element ? anchor : anchor?.parentElement
    return dom?.isCollapsed && el?.closest('.blk')?.dataset.blockId === id
      && s?.aBlock === id && s.aOff === off && s.hBlock === id && s.hOff === off
  }, { id: id(name), off }, { timeout: 5000 })
  const head = async () => {
    await selectHost()
    await page.keyboard.press('ArrowLeft')
    await page.waitForFunction(() => document.activeElement?.matches('.mirror-head'))
  }
  await head()
  assert.ok(await page.evaluate(() => {
    const input = document.activeElement
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', isComposing: true, bubbles: true }))
    return document.activeElement === input
  }), 'do not move out during IME composition')
  await page.keyboard.press('ArrowLeft')
  await caret('before', source.length)
  await page.keyboard.press('ArrowLeft')
  await caret('before', source.length - 1)
  await head()
  await page.keyboard.press('ArrowUp')
  const up = await page.evaluate(() => window.__qua.__editor.readSel())
  assert.equal(up.aBlock, id('before'))
  assert.ok(up.aOff < source.length, 'Up preserves the column, unlike Left')
  await selectHost()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => document.activeElement?.matches('.mirror-tail'))
  await page.keyboard.press('ArrowRight')
  await caret('after', 0)
}
