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
          }, mk('after', '后面一行'), mk('typing', ''), mk('hash', ''), mk('layout', ''), mk('hash-layout', ''),
        ]),
        mk('date', '', { _date: '2026-12-17' }, [mk('log', '日志', null, [
          mk('match', '针线测试'), mk('literal', '[针线原文]'),
          { ...mk('mixed', ''), content: [{ t: 'text', v: '针线引用 ' }, { t: 'ref', id: id('mixed-ref'), to: id('wide-target'), anchor: 'Qua 别名', label: 'Qua' }, { t: 'text', v: ' 的正文' }] },
          mk('tag', '', { _aliases: ['针线主题'], _lists: ['tag'] }),
        ])]),
        mk('other', '归档', null, [mk('dup', '针线测试')]),
        mk('root-tag', '', { _aliases: ['针线顶层'], _lists: ['tag'] }),
        mk('short', '短针特有'), mk('wide-target', 'Qua'),
        { ...mk('wide-ref', '', null, [mk('wide', '短针超长布局' + '长针内容逐行展开'.repeat(12))]),
          content: [{ t: 'ref', id: id('pathref'), to: id('wide-target'), label: 'Qua' }] },
        mk('hash-long', '', { _aliases: ['长针标签' + '用来验证超长名称自动换行'.repeat(7)], _lists: ['tag'] }),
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
  assert.equal(await match.locator('.layer-label').innerText(), '针线测试')
  assert.equal(await row('block', 'literal').locator('.layer-label').innerText(), '[针线原文]')
  assert.equal(await row('block', 'mixed').locator('.layer-label').innerText(), '针线引用 [Qua 别名] 的正文')
  assert.ok(await match.locator('.layer-label mark').count() > 0)
  await match.hover()
  const preview = (key) => page.locator(`.layer-retrieval .search-face-preview .blk[data-block-id="${id(key)}"]`)
  await preview('match').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => {
    const active = document.querySelector('.layer-retrieval .layer-item[data-active="1"]')
    const pickId = active?.dataset.id?.split('/').at(-1)
    return active && pickId && document.querySelector(`.layer-retrieval .search-face-preview .blk[data-block-id="${CSS.escape(pickId)}"]`)
  })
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
  await tag.hover()
  await preview('tag').waitFor()
  await tag.click()
  await page.waitForFunction((a) => window.__qua.__editor.store.find(a).props?._tags?.includes('qa-edge-tag'), id('hash'))
  // @ 当前查询越短列表越窄；长候选换行且左列宽度不超过 500 CSS px。
  await page.setViewportSize({ width: 1440, height: 900 })
  await focus('layout', 0)
  await page.keyboard.type('@')
  await page.keyboard.insertText('短针')
  const popup = page.locator('.layer-retrieval')
  const measure = () => popup.evaluate((el) => {
    const bounds = el.getBoundingClientRect()
    const list = el.querySelector('.layer-list-wrap').getBoundingClientRect()
    const preview = el.querySelector('.search-face-preview').getBoundingClientRect()
    return { outer: bounds.width, list: list.width, preview: preview.width, left: bounds.left, right: bounds.right, vw: innerWidth }
  })
  const wide = row('block', 'wide')
  await wide.waitFor()
  await checkPath(wide, ['[Qua]'])
  assert.ok((await wide.locator('.layer-label').innerText()).startsWith('短针超长布局'), '普通长正文不加整体方括号')
  await wide.hover()
  await preview('wide').waitFor()
  const largest = await measure()
  assert.ok(largest.list <= 500 && largest.list >= 490 && largest.preview >= 240 && largest.outer <= 950, JSON.stringify(largest))
  const density = await wide.evaluate((el) => ({
    pathFont: parseFloat(getComputedStyle(el.querySelector('.layer-source-path')).fontSize),
    titleFont: parseFloat(getComputedStyle(el.querySelector('.layer-label')).fontSize),
    singleRow: el.parentElement.querySelector('[data-id="retrieval/block/qa-edge-short"]').getBoundingClientRect().height,
  }))
  assert.ok(density.pathFont <= 11.5 && density.titleFont >= 12 && density.singleRow <= 28, JSON.stringify(density))
  const multiline = await wide.locator('.layer-label').evaluate((el) => ({h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight)}))
  assert.ok(multiline.h > multiline.lh * 1.5, JSON.stringify(multiline))
  await page.setViewportSize({ width: 740, height: 850 })
  await page.waitForFunction(() => document.querySelector('.layer-retrieval').getBoundingClientRect().right <= innerWidth - 7)
  const medium = await measure()
  assert.ok(medium.list < largest.list && medium.preview >= 230 && medium.left >= 7, JSON.stringify(medium))
  await page.setViewportSize({ width: 500, height: 760 })
  await page.waitForFunction(() => document.querySelector('.layer-retrieval')?.hasAttribute('data-preview-hidden'))
  const narrow = await measure()
  assert.ok(narrow.preview === 0 && narrow.right <= narrow.vw && narrow.left >= 7, JSON.stringify(narrow))
  await page.setViewportSize({ width: 1440, height: 900 })
  await preview('wide').waitFor()
  // Narrow the live query in the same popup: short single hit shrinks list without losing editor focus.
  await page.keyboard.insertText('特有')
  await row('block', 'short').waitFor()
  await wide.waitFor({state: 'detached'})
  const shortSize = await measure()
  assert.ok(shortSize.list < largest.list, JSON.stringify(shortSize))
  await page.keyboard.press('Escape')
  await focus('hash-layout', 0)
  await page.keyboard.type('#')
  await page.keyboard.insertText('长针标签')
  const hashLong = row('tag', 'hash-long')
  await hashLong.hover()
  await preview('hash-long').waitFor()
  const hashWide = await measure()
  const hashLines = await hashLong.locator('.layer-label').evaluate((el) => ({h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight)}))
  assert.ok(hashWide.list <= 500 && hashLines.h > hashLines.lh * 1.5, JSON.stringify({ hashWide, hashLines }))
  const composed = await page.evaluate(() => {
    const before = document.querySelector('.layer-retrieval .layer-item[data-active="1"]')?.dataset.id
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', isComposing: true, bubbles: true }))
    return before === document.querySelector('.layer-retrieval .layer-item[data-active="1"]')?.dataset.id
  })
  assert.ok(composed, 'IME composition leaves the active row untouched')
  await page.keyboard.press('Escape')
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
