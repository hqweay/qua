/** QUA_NO_DEV=1 node checks/probe-backlinks-pagination.mjs，使用独立临时浏览器上下文。 */
import assert from 'node:assert/strict'
import { freshPage, launch, resolveBase } from '../scripts/harness.mjs'

if (process.env.QUA_NO_DEV !== '1') throw new Error('Set QUA_NO_DEV=1 to test the local build')
const total = 165
const overflow = []
async function measureMirror(row, state) {
  const metrics = await row.evaluate((el, mode) => {
    const card = el.closest('.mount-editor > .sec')
    const pseudoBox = (node, pseudo) => {
      const outer = node.getBoundingClientRect()
      const style = getComputedStyle(node, pseudo)
      const scale = node.currentCSSZoom || 1
      return {
        left: outer.left + parseFloat(style.left) * scale,
        right: outer.right - parseFloat(style.right) * scale,
        top: outer.top + parseFloat(style.top) * scale,
        bottom: outer.bottom - parseFloat(style.bottom) * scale,
      }
    }
    const frame = pseudoBox(card, '::after')
    const margins = (box) => [
      box.left - frame.left, frame.right - box.right, box.top - frame.top, frame.bottom - box.bottom,
    ].map((n) => Math.round(n * 10) / 10)
    const boxes = {}
    const add = (key, selector) => {
      const node = el.querySelector(selector)
      if (node?.getBoundingClientRect().width) boxes[key] = margins(node.getBoundingClientRect())
    }
    add('marker', ':scope > .left > .marker')
    add('fold', ':scope > .left > .fold')
    if (mode === 'editing') {
      boxes.border = margins(pseudoBox(el, '::before'))
      add('badge', ':scope > .mirror-sync-badge[data-visible="1"]')
      if (boxes.badge) boxes.badgeInRow = [boxes.badge[2] - boxes.border[2], boxes.badge[3] - boxes.border[3]]
    } else add('ring', ':scope > .mirror-hug-ring')
    return boxes
  }, state)
  console.log(state, JSON.stringify(metrics))
  assert.ok(metrics.marker && (state === 'editing' ? metrics.badge : metrics.ring))
  for (const [part, margins] of Object.entries(metrics)) {
    if (!margins.every((v) => v >= -0.5)) overflow.push({ state, part, margins })
  }
}
const { base, server } = await resolveBase()
const browser = await launch({ headless: true, args: ['--disable-gpu', '--renderer-process-limit=1'] })
try {
  const { page, errors } = await freshPage(browser, base, { viewport: { width: 900, height: 620 }, dsf: 1 })
  page.setDefaultTimeout(8500)
  const [host, last] = await page.evaluate((n) => {
    window.__qua.quiet(true)
    const hex = (i) => i.toString(16).padStart(32, '0')
    const target = hex(0xb000000)
    window.__qua.forceForest((forest) => {
      const block = (id, content, created) => ({ id, content, children: [], created, modified: created, props: {} })
      const destination = block(target, [{ t: 'text', v: 'Pagination '.repeat(15) }], 1)
      destination.props._mounts = [{ kind: 'derived', id: 'refs', source: 'refs', where: { any: [{ ref: { to: '$self' } }] } }]
      forest.push(destination)
      for (let i = 0; i < n; i++) {
        forest.push(block(hex(0xc000000 + i), [
          ...(i === n - 1 ? [] : [{ t: 'text', v: 'Source ' + i + ' ' }]),
          { id: hex(0xd000000 + i), t: 'ref', to: target },
        ], i + 1))
      }
    })
    return [target, hex(0xc000000)]
  }, total)
  await page.evaluate((blockId) => window.__qua.invoke('core.block/focus-block', { blockId }), host)
  const mount = page.locator('#editor .sec-mount .mount').first()
  await mount.locator('.mount-tab[data-tab="refs"]').click()
  const count = mount.locator('.mount-derived-count')
  const waitFor = async (n) => {
    const want = n < total ? n + ' / ' + total : String(total)
    await page.waitForFunction((text) =>
      document.querySelector('#editor .mount-derived-count')?.textContent === text, want)
    console.log('refs', await count.textContent())
  }
  await waitFor(80)
  const visible = await mount.locator('.mount-editor > .sec').count()
  assert.ok(visible > 0 && visible <= 80)
  console.log('outline mounted', visible, 'of 80 loaded')
  const mirror = mount.locator('.mount-editor .blk[data-mirror="auto"]').first()
  await mirror.locator('.blk-embed-body .blk .tx').first().click({ position: { x: 5, y: 8 } })
  const ring = mirror.locator('.blk[data-mirror-state="selected"] > .mirror-hug-ring').first()
  await ring.waitFor()
  await measureMirror(mirror.locator('.blk[data-mirror-state="selected"]').first(), 'block')
  await page.keyboard.press('Escape')
  await mount.locator('.mount-derived-view-btn').click()
  const chip = page.locator('.viewgrid-settings .mount-derived-kind[data-kind="inline"]')
  await chip.filter({ hasText: String(total) }).waitFor()
  console.log('inline filter', await chip.textContent())
  await page.locator('.viewgrid [data-view-pick="table"]').click()
  await page.keyboard.press('Escape')
  const table = mount.locator('.tv-scroll')
  await table.waitFor({ state: 'visible' })
  const first = await table.locator('.tv-row').first().elementHandle()
  const box = await table.evaluate((el) => {
    el.style.maxWidth = '320px'
    return [el.clientWidth, el.clientHeight, el.scrollHeight, el.scrollWidth]
  })
  assert.ok(box[0] > 0 && box[0] <= 320 && box[1] > 0 && box[2] > box[1] && box[3] > box[0], JSON.stringify(box))
  for (const n of [160, total]) {
    await table.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await waitFor(n)
    assert.equal(await first.evaluate((el) => el.isConnected), true, 'Pagination detached the first row')
    assert.equal(await table.locator('.tv-row').count(), n)
  }
  await table.evaluate((el) => { el.scrollTop = el.scrollHeight })
  assert.equal(await table.locator('.tv-row').last().getAttribute('data-block-id'), last)
  assert.equal(await table.locator('.tv-row').last().evaluate((el) => {
    const row = el.getBoundingClientRect()
    const viewport = el.closest('.tv-scroll').getBoundingClientRect()
    return row.top >= viewport.top && row.bottom <= viewport.bottom + 1
  }), true)

  await mount.locator('.mount-derived-view-btn').click()
  await page.locator('.viewgrid [data-view-pick="calendar"]').click()
  await page.keyboard.press('Escape')
  await mount.locator('.vc-day[data-today="1"]').waitFor()
  assert.ok(await mount.locator('.vc-day').count() >= 28)
  console.log('calendar days', await mount.locator('.vc-day').count())

  const target = await page.evaluate(() => {
    const q = window.__qua
    const id = (i) => i.toString(16).padStart(32, '0')
    const pageId = id(0xfa0000)
    q.forceForest((forest) => {
      const block = (n, props, children = [], content = []) => ({ id: id(n), created: n, modified: n, content, children, props })
      const source = block(0xfa0000, { _lists: ['page'], _aliases: ['日志'] }, [block(0xfa0001, {})])
      const ref = block(0xfa0002, {}, [], [{ t: 'ref', id: id(0xfa0003), to: pageId }])
      forest.push(source, block(0xfa0004, { _date: '2026-12-30' }, [ref]))
    })
    return pageId
  })
  await page.evaluate((blockId) => window.__qua.invoke('core.block/focus-block', { blockId }), target)
  await mount.locator('.mount-tab[data-tab="refs"]').click()
  const titleRow = mount.locator('.mount-editor .blk[data-mirror-page-root="1"]').first()
  await titleRow.waitFor()
  if (await titleRow.getAttribute('data-has-children') === '1' && await titleRow.getAttribute('data-collapsed') !== '1') {
    await titleRow.locator(':scope > .left > .fold').click()
  }
  await titleRow.locator('.mirror-title').click()
  if (await titleRow.getAttribute('data-mirror-state') === 'selected') {
    await measureMirror(titleRow, 'page')
    await page.keyboard.press('Enter')
  }
  await titleRow.locator('.mirror-sync-badge[data-visible="1"]').waitFor()
  await measureMirror(titleRow, 'editing')
  await page.keyboard.press('Escape')
  await titleRow.locator(':scope > .mirror-hug-ring').waitFor()
  assert.equal(await titleRow.getAttribute('data-mirror-state'), 'selected')
  await measureMirror(titleRow, 'page')

  await page.setViewportSize({ width: 1440, height: 900 })
  const toggleLeft = () => page.evaluate(() => window.__qua.invoke('core.dock/toggle-left', {}, 'api'))
  const addPages = (from, n) => page.evaluate(([start, size]) => {
    window.__qua.forceForest((forest) => {
      for (let i = start; i < start + size; i++) {
        const name = 'Directory probe ' + String(i).padStart(3, '0') + (i === 0 ? ' Spec '.repeat(35) : '')
        const parent = i > 0 && i <= 18 ? { _belongsTo: [(0xe000000 + i - 1).toString(16).padStart(32, '0')] } : {}
        forest.push({
          id: (0xe000000 + i).toString(16).padStart(32, '0'), content: [], children: [],
          created: i + 1, modified: i + 1, props: { _aliases: [name], _lists: ['page', 'tag'], ...parent },
        })
      }
    })
  }, [from, n])
  const belongs = page.locator('#dock-left .belongs-list')
  const rows = belongs.locator('.belongs-row')
  const progress = belongs.locator('.belongs-count')
  await addPages(0, total)
  if (await page.evaluate(() => document.body.dataset.dockLeft === 'closed')) await toggleLeft()
  await belongs.waitFor({ state: 'visible' })
  const filter = page.locator('#dock-left .belongs-filter')
  await filter.fill('Directory probe')
  assert.equal(await rows.count(), 80, '目录首屏只创建一页行')
  assert.equal(await progress.textContent(), '80 / 165')
  const bounds = () => belongs.evaluate((list) => {
    const box = list.getBoundingClientRect()
    const itemBoxes = [...list.querySelectorAll('.belongs-row .page-item')].map((item) => item.getBoundingClientRect())
    return {
      width: list.clientWidth, scrollWidth: list.scrollWidth, height: list.clientHeight,
      right: Math.round(box.right - Math.max(...itemBoxes.map((item) => item.right))),
      partial: itemBoxes.filter((item) => item.top < box.bottom - 0.5 && item.bottom > box.bottom + 0.5).length,
    }
  })
  for (const height of [900, 747]) {
    await page.setViewportSize({ width: 1440, height })
    const directory = await bounds()
    console.log('directory bounds', JSON.stringify(directory))
    if (directory.scrollWidth > directory.width || directory.right < 0 || directory.partial) overflow.push(directory)
  }
  const scrollForMore = async (shown, count) => {
    const top = await belongs.evaluate((list) => {
      list.scrollTop = list.scrollHeight
      return list.scrollTop
    })
    await progress.filter({ hasText: shown + ' / ' + count }).waitFor()
    assert.equal(await rows.count(), shown, '触底自动续一批')
    assert.equal(await belongs.evaluate((list) => list.scrollTop), top, '追加后保留原滚动位置')
  }
  await scrollForMore(160, 165)
  assert.ok(await filter.evaluate((input) => document.activeElement === input), '自动加载不抢走输入焦点')

  await toggleLeft()
  assert.equal(await page.evaluate(() => document.body.dataset.dockLeft), 'closed')
  await belongs.evaluate((list) => {
    window.__probeDirectoryMutations = 0
    const observer = new MutationObserver((records) => { window.__probeDirectoryMutations += records.length })
    observer.observe(list, { childList: true, subtree: true, characterData: true, attributes: true })
    window.__probeDirectoryObserver = observer
  })
  await addPages(total, 1)
  const changes = await page.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    window.__probeDirectoryObserver.disconnect()
    return window.__probeDirectoryMutations
  })
  assert.equal(changes, 0, '收起左槽期间模型变化不得重画目录')
  await toggleLeft()
  await progress.filter({ hasText: '160 / 166' }).waitFor()
  await scrollForMore(166, 166)
  assert.equal(await belongs.locator('.belongs-more').count(), 0, '末页不再提供翻页入口')
  await filter.fill('Directory probe 165')
  assert.equal(await rows.count(), 1, '搜索可命中关闭侧栏期间新增的最后一页')
  await page.locator('#dock-left .belongs-tab[data-face="tag"]').click()
  await filter.fill('Directory probe')
  assert.equal(await rows.count(), 80, '切到标签后从第一批开始')
  await belongs.evaluate((list) => {
    const tree = list.closest('.belongs-tree')
    tree.style.maxHeight = CSS.px(tree.offsetHeight - list.clientHeight / 2).toString()
    tree.style.overflow = 'clip'
  })
  await scrollForMore(160, 166)
  await filter.fill('Directory PROBE')
  assert.equal(await belongs.evaluate((list) => list.scrollTop), 0, '换词后回到第一行')
  assert.equal(await rows.count(), 80, '换词后重置分页预算')
  await belongs.evaluate((list) => { list.style.maxHeight = 'none' })
  await progress.filter({ hasText: '166 / 166' }).waitFor()
  assert.equal(await rows.count(), 166, '内层列表未撑满时自动续页，外层裁切不影响判断')
  console.log('directory 80 -> 160 -> 166, hidden mutations', changes)

  assert.deepEqual(errors, [])
  assert.deepEqual(overflow, [], '反链镜像装饰和目录行均须留在可见卡片内')
  console.log('PASS table pagination and directory lifecycle; table viewport', box)
} finally {
  await browser.close()
  server?.close()
}
