/**
 * 侧槽卡片「只看主要内容」真机走查：
 * - 同一个 SQL 查询块在左右槽各摆一张；右槽切 focus 后左槽保持完整；
 * - focus 卡片里块行 chrome 隐藏、查询头/筛选隐藏、图表仍可见且铺满卡片；
 * - 编辑器宿主变只读（不是隐藏一个可编辑标题）；切回完整恢复；
 * - 设备偏好落盘，重载后仍保留。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-dock-focus-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let failed = 0
const check = (name, ok, got) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(got)}`}`)
}

const quiet = process.env.QUA_SHOW ? [] : ['-r', join(ROOT, 'checks/quiet-window.cjs')]
const app = await _electron.launch({ args: [...quiet, ROOT, `--user-data-dir=${dir}`], env, timeout: 30_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  const waitReady = () => page.waitForFunction(() => Boolean(window.__qua))
  await waitReady()
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const shot = async (name) => {
    if (!process.env.QUA_SHOT) return
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(process.env.QUA_SHOT, `${name}.png`), animations: 'disabled' })
  }

  const sqlBlock = () =>
    page.evaluate(() => {
      const blocks = window.__qua.allBlocks().filter((b) => b.props?._query?.kind === 'sql')
      return blocks.at(-1)?.id ?? null
    })

  const card = (side, id) => page.locator(`#dock-${side}-stack > .dock-card[data-card-id="${id}"]`)
  const openCardMenu = async (side, id) => {
    await card(side, id).locator(':scope > .dock-card-head').click({ button: 'right' })
    await page.locator('.layer-item').first().waitFor()
  }
  const pickCardMenu = async (label) => {
    await page.locator('.layer-item').filter({ hasText: label }).first().click()
    await page.waitForTimeout(300)
  }
  const cardState = (side, id) =>
    card(side, id).evaluate((el) => {
      const editor = el.querySelector('.dock-window-editor')
      const head = el.querySelector('.queryview-head')
      const filters = el.querySelector('.blk-sql-filters')
      const flow = el.querySelector('.blk > .blk-flow')
      const left = el.querySelector('.blk > .left')
      const body = el.querySelector('.blk > .blk-view-body')
      const svg = el.querySelector('.blk-sql-chart svg')
      const chart = svg?.getBoundingClientRect()
      return {
        mode: el.dataset.cardMode ?? '',
        editable: editor?.getAttribute('contenteditable') ?? null,
        head: head ? getComputedStyle(head).display : null,
        filters: filters ? getComputedStyle(filters).display : null,
        flow: flow ? getComputedStyle(flow).display : null,
        left: left ? getComputedStyle(left).display : null,
        body: body ? getComputedStyle(body).display : null,
        chart: chart ? [Math.round(chart.width), Math.round(chart.height)] : null,
        padding: getComputedStyle(el.querySelector('.dock-card-body')).paddingLeft,
      }
    })

  await invoke('core.page/create', { name: '侧槽焦点走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('甲')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sql')
  await page.waitForTimeout(300)
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-sql-read').waitFor()
  await page.locator('#editor .blk-sql-act[aria-label="编辑查询"]').last().click()
  const input = page.locator('.sql-source-code .cm-content').last()
  await input.waitFor()
  await input.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(
    "SELECT '甲' AS 类别, 18 AS 数量 UNION ALL SELECT '乙', 42 UNION ALL SELECT '丙', 27",
  )
  await page.locator('.sql-source-save').last().click()
  await page.waitForTimeout(200)
  await page.locator('#editor .qv-view-current').last().click()
  await page.locator('.viewgrid [data-view-pick="chart"]').last().click()
  await page.waitForTimeout(300)
  const id = await sqlBlock()
  check('查询块能打开图表视图', typeof id === 'string' && (await page.locator('#editor .blk-sql-chart svg').count()) > 0, id)

  await invoke('core.dock/open-block', { blockId: id, side: 'left' })
  await invoke('core.dock/open-block', { blockId: id, side: 'right' })
  await card('left', id).waitFor()
  await card('right', id).waitFor()
  await page.waitForTimeout(500)
  const before = await cardState('right', id)
  check('初始两张卡都是完整显示，图表在卡里', before.mode === '' && before.editable === 'true' && before.chart !== null, before)

  await openCardMenu('right', id)
  await pickCardMenu('常驻')
  await openCardMenu('right', id)
  await pickCardMenu('只看主要内容')
  const focusRight = await cardState('right', id)
  const focusLeft = await cardState('left', id)
  check(
    '右卡切为只看主要内容：行 chrome/查询头/筛选隐藏，只留图表',
    focusRight.mode === 'focus' &&
      focusRight.editable === 'false' &&
      focusRight.head === 'none' &&
      (focusRight.filters === null || focusRight.filters === 'none') &&
      focusRight.flow === 'none' &&
      focusRight.left === 'none' &&
      focusRight.body !== 'none' &&
      focusRight.chart !== null &&
      focusRight.chart[0] > 0 &&
      focusRight.chart[1] > 0 &&
      focusRight.padding === '0px',
    focusRight,
  )
  check('同一块在左槽保持完整显示（模式按卡片实例独立）', focusLeft.mode === '' && focusLeft.editable === 'true', focusLeft)
  await shot('focus-card')

  await openCardMenu('right', id)
  await pickCardMenu('完整显示')
  const restored = await cardState('right', id)
  check('切回完整显示恢复可编辑与查询头', restored.mode === '' && restored.editable === 'true' && restored.head !== 'none' && restored.left !== 'none', restored)

  await openCardMenu('right', id)
  await pickCardMenu('只看主要内容')
  await page.waitForTimeout(500)
  await page.reload()
  await waitReady()
  await card('right', id).waitFor()
  await page.waitForTimeout(500)
  const reloaded = await cardState('right', id)
  check('重载后仍记得右卡只看主要内容', reloaded.mode === 'focus' && reloaded.editable === 'false' && reloaded.chart !== null, reloaded)

  // HTML 块：只看主要内容只收行 chrome，主体 iframe 仍要渲染
  await invoke('core.page/create', { name: 'HTML 块焦点走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('/html')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-widget-empty .blk-ask-hand').first().click()
  await page.locator('#editor .blk-code-edit .cm-content').waitFor()
  await page.keyboard.insertText('<p id="ok">focus html</p>')
  await page.keyboard.press('Escape')
  await page.locator('#editor .blk-widget-allow').waitFor()
  await page.locator('#editor .blk-widget-allow', { hasText: '允许运行' }).click()
  await page.locator('#editor .blk-widget .blk-widget-guest').waitFor()
  await page.waitForTimeout(400)
  const htmlId = await page.locator('#editor .blk:has(.blk-widget)').last().getAttribute('data-block-id')
  check('HTML 块能插入并运行', typeof htmlId === 'string' && htmlId.length > 0, htmlId)
  await invoke('core.dock/open-block', { blockId: htmlId, side: 'left' })
  await invoke('core.dock/open-block', { blockId: htmlId, side: 'right' })
  await card('right', htmlId).waitFor()
  await card('left', htmlId).waitFor()
  await card('right', htmlId).locator('.blk-widget-guest').waitFor()
  await card('left', htmlId).locator('.blk-widget-guest').waitFor()
  await page.waitForTimeout(500)
  const headerState = (side, blockId) =>
    card(side, blockId).evaluate((el) => {
      const title = el.querySelector(':scope > .dock-card-head > .dock-card-title')
      return {
        text: title?.querySelector('.dock-card-label')?.textContent ?? title?.textContent ?? '',
        tip: title?.title ?? '',
        opacity: title ? Number(getComputedStyle(title).opacity) : null,
        quiet: el.dataset.quietHead ?? '',
        mode: el.dataset.cardMode ?? '',
      }
    })
  const emptyHeaders = { left: await headerState('left', htmlId), right: await headerState('right', htmlId) }
  const headerPathOk = (h) => h.tip.includes('HTML 块焦点走查') && h.tip.includes('HTML 块')
  check(
    '空标题 HTML 块卡头常显类型名，路径在提示里（不靠 hover 才出现）',
    ['left', 'right'].every((side) => {
      const h = emptyHeaders[side]
      return h.text === 'HTML 块' && h.opacity === 1 && h.quiet === '' && headerPathOk(h)
    }),
    emptyHeaders,
  )
  const htmlState = (side, blockId) =>
    card(side, blockId).evaluate((el) => {
      const iframe = el.querySelector('.blk-widget-guest')
      const rect = iframe?.getBoundingClientRect()
      const host = el.querySelector('.blk > .blk-code-host')
      const foot = el.querySelector('.blk-widget > .blk-sql-foot')
      return {
        mode: el.dataset.cardMode ?? '',
        editable: el.querySelector('.dock-window-editor')?.getAttribute('contenteditable') ?? null,
        host: host ? getComputedStyle(host).display : null,
        foot: foot ? getComputedStyle(foot).display : null,
        iframe: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
      }
    })
  const htmlBefore = await htmlState('right', htmlId)
  check(
    'HTML 块在侧槽完整显示',
    htmlBefore.mode === '' && htmlBefore.host !== 'none' && htmlBefore.iframe !== null && htmlBefore.iframe[0] > 0 && htmlBefore.iframe[1] > 0,
    htmlBefore,
  )
  await openCardMenu('right', htmlId)
  await pickCardMenu('只看主要内容')
  await page.waitForTimeout(500)
  const htmlFocus = await htmlState('right', htmlId)
  const htmlFocusLeft = await htmlState('left', htmlId)
  const focusHeader = await headerState('right', htmlId)
  check('只看主要内容时卡头仍常显块名', focusHeader.mode === 'focus' && focusHeader.text === 'HTML 块' && focusHeader.opacity === 1, focusHeader)
  check(
    'HTML 块切只看主要内容仍渲染 iframe、行与页脚 chrome 收口',
    htmlFocus.mode === 'focus' &&
      htmlFocus.editable === 'false' &&
      htmlFocus.host !== 'none' &&
      htmlFocus.iframe !== null &&
      htmlFocus.iframe[0] > 0 &&
      htmlFocus.iframe[1] > 0 &&
      htmlFocus.foot === 'none',
    htmlFocus,
  )
  check('同一 HTML 块在左槽保持完整显示', htmlFocusLeft.mode === '' && htmlFocusLeft.iframe !== null && htmlFocusLeft.iframe[1] > 0, htmlFocusLeft)

  // 在正文改 HTML 块标题：左槽同一块只更新标题，不重建行/身体宿主（iframe 不刷新）
  const leftFrame = await card('left', htmlId).locator('.blk-widget-guest').elementHandle().then((h) => h?.contentFrame())
  await leftFrame?.evaluate(() => { window.__titleMarker = 'keep' })
  await page.evaluate((bid) => {
    const leftRow = document.querySelector(`#dock-left-stack > .dock-card[data-card-id="${bid}"] .dock-window-editor .blk[data-block-id="${bid}"]`)
    window.__dockHtmlRow = leftRow
    window.__dockHtmlHost = leftRow?.querySelector(':scope > .blk-code-host')
    window.__qua.focusBlock(bid, 0)
  }, htmlId)
  const titleState = (bid) =>
    page.evaluate((id) => {
      const leftRow = document.querySelector(`#dock-left-stack > .dock-card[data-card-id="${id}"] .dock-window-editor .blk[data-block-id="${id}"]`)
      const mainRow = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
      return {
        sameRow: leftRow === window.__dockHtmlRow,
        sameHost: leftRow?.querySelector(':scope > .blk-code-host') === window.__dockHtmlHost,
        dockHidden: leftRow?.dataset.nameHidden ?? '',
        dockTitle: leftRow?.querySelector(':scope > .blk-flow > .tx')?.textContent ?? '',
        mainTitle: mainRow?.querySelector(':scope > .blk-flow > .tx')?.textContent ?? '',
      }
    }, bid)
  // 首字也要同步进左槽（不能等防抖重载才补）：空标题 → 首字会让名字行显形，延迟一拍读作整块刷新
  await page.keyboard.type('标')
  await page.waitForTimeout(50)
  const firstState = await titleState(htmlId)
  const firstHeader = await headerState('left', htmlId)
  const firstMarker = await leftFrame?.evaluate(() => window.__titleMarker).catch(() => null)
  check(
    '正文第一次编辑标题：左槽同帧更新、名字行显形、iframe 不刷新',
    firstMarker === 'keep' &&
      firstState.sameRow &&
      firstState.sameHost &&
      firstState.dockHidden === '' &&
      firstState.dockTitle.includes('标') &&
      firstState.mainTitle.includes('标') &&
      firstHeader.text === '标' &&
      firstHeader.opacity === 1,
    { firstMarker, ...firstState, firstHeader },
  )
  await page.keyboard.type('题')
  await page.waitForTimeout(350)
  const lastState = await titleState(htmlId)
  const titleMarker = await leftFrame?.evaluate(() => window.__titleMarker).catch(() => null)
  check(
    '后续编辑同样原地更新：左槽同块、iframe 不刷新',
    titleMarker === 'keep' && lastState.sameRow && lastState.sameHost && lastState.dockTitle.includes('标题') && lastState.mainTitle.includes('标题'),
    { titleMarker, ...lastState },
  )
  const titledHeaders = { left: await headerState('left', htmlId), right: await headerState('right', htmlId) }
  check(
    '改标题后左右卡头同步显示 title，路径提示含页面且不混进主名',
    ['left', 'right'].every((side) => {
      const h = titledHeaders[side]
      return h.text === '标题' && h.opacity === 1 && h.tip.includes('HTML 块焦点走查') && h.tip.includes('标题')
    }),
    titledHeaders,
  )
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
