/**
 * 筛选控件与图表的真机走查：插入图表 → 真画出来 → 换亮暗 → 筛选 → 存默认 → 坏配置。
 *
 * 单测管「配置怎么补、控件怎么推」，这里管接线：图真的画成 SVG、颜色跟着主题、
 * 在输入框里打字不会打进正文。先 `build:test` 与 `build:electron`，再
 * `node checks/probe-sql-chart-electron.mjs`；给 `QUA_SHOT=目录` 会顺手存图。
 * 窗口默认不露面，想看着它跑就给 `QUA_SHOW=1`。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-chart-'))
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
  const net = []
  page.on('request', (r) => /^https?:/.test(r.url()) && net.push(r.url()))
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const shot = async (name) => {
    if (!process.env.QUA_SHOT) return
    await page.waitForTimeout(350)
    // 窗口没露面时浮层的入场动画停在第一帧，直接跳到末尾才拍得到
    await page.screenshot({ path: join(process.env.QUA_SHOT, `${name}.png`), animations: 'disabled' })
  }
  const face = () =>
    page.evaluate(() => {
      const el = document.querySelector('#editor .blk-sql-read')
      if (!el) return null
      const svg = el.querySelector('.blk-sql-chart svg')
      const box = svg?.getBoundingClientRect()
      const marks = [...(svg?.querySelectorAll('path') ?? [])].filter((p) => p.getAttribute('fill')?.startsWith('var('))
      return {
        face: el.dataset.face,
        state: el.dataset.state,
        note: el.querySelector('.blk-sql-note')?.textContent,
        rows: [...el.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.textContent)),
        texts: [...(svg?.querySelectorAll('text') ?? [])].map((x) => x.textContent),
        fills: marks.map((p) => [p.getAttribute('fill'), getComputedStyle(p).fill]),
        size: box && [Math.round(box.width), Math.round(box.height)],
        spill: box ? [...svg.querySelectorAll('text')].filter((x) => { const r = x.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1 }).map((x) => x.textContent) : [],
        filters: [...el.querySelectorAll('.blk-sql-filter')].map((x) => [x.querySelector('.blk-sql-filter-name').textContent, x.querySelector('input')?.value ?? x.querySelector('.blk-sql-pick-value').textContent]),
        acts: [...el.querySelectorAll('.blk-sql-filter-act')].filter((x) => !x.hidden).map((x) => x.textContent),
      }
    })
  const until = async (pred, ms = 6000) => {
    const end = Date.now() + ms
    let last
    do {
      last = await face()
      if (last && pred(last)) return [true, last]
      await page.waitForTimeout(80)
    } while (Date.now() < end)
    return [false, last]
  }
  const act = (label) => page.locator(`#editor .blk-sql-act[aria-label="${label}"]`)
  const write = async (sql, option) => {
    await act('编辑查询').last().click()
    const editor = page.locator('.sql-source-code .cm-content').last()
    await editor.waitFor()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.insertText(sql)
    await page.locator('.sql-source-save').last().click()
    await page.waitForTimeout(180)
    if (option !== undefined) {
      await act('图表设置').last().click()
      const details = page.locator('.sql-chart-advanced').last()
      await details.waitFor()
      if (!(await details.evaluate((el) => el.open))) await details.locator('summary').click()
      const json = page.locator('.sql-chart-json')
      await json.waitFor()
      await json.fill(JSON.stringify(option))
      await page.locator('.sql-chart-editor .sql-source-save').last().click()
      await page.waitForTimeout(220)
    }
  }
  const switchKind = async (kind) => {
    await page.locator('#editor .qv-view-current').last().click()
    await page.locator(`.viewgrid [data-view-pick="${kind}"]`).last().click()
    await page.waitForTimeout(350)
  }
  const source = () => page.evaluate(() => {
    const q = window.__qua.allBlocks().find((b) => b.props?._query?.kind === 'sql')?.props?._query
    return q?.sql ?? ''
  })
  const queryProps = () => page.evaluate(() => window.__qua.allBlocks().find((b) => b.props?._query?.kind === 'sql')?.props?._query)

  await invoke('core.page/create', { name: '图表走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  for (const line of ['苹果一号', '苹果二号', '香蕉一号']) {
    await page.keyboard.type(line)
    await page.keyboard.press('Enter')
  }
  // 没露面的窗口一秒只画几帧，动画量不出来；录屏开着，它才照常逐帧画
  const cdp = await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame', (e) => void cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {}))
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 10 })
  // 每帧记一次最高那根柱子：一露面就是满的，说明入场动画被截掉了
  await page.evaluate(() => {
    const seen = (window.__barHeights = [])
    const tick = () => {
      const bars = [...document.querySelectorAll('#editor .blk-sql-chart path[fill="var(--ui-text)"]')]
      if (bars.length > 0) seen.push(Math.round(Math.max(...bars.map((p) => p.getBBox().height))))
      if (seen.length < 120) requestAnimationFrame(tick)
    }
    tick()
  })
  await page.keyboard.type('/sql')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-sql-read').waitFor()
  await write("SELECT '一月' AS 月份, 42 AS 笔记 UNION ALL SELECT '二月', 88 UNION ALL SELECT '三月', 161 UNION ALL SELECT '四月', 73")
  await switchKind('chart')
  let [ok, got] = await until((f) => f.face === 'chart' && f.fills.length > 0)
  check('斜杠插入查询块，切到图表视图后能画出来', ok, got)
  await page.waitForFunction(() => window.__barHeights.length >= 120)
  const grown = await page.evaluate(() => window.__barHeights)
  await cdp.detach()
  const full = grown.at(-1)
  check('柱子是长出来的，不是一露面就满', full > 20 && grown.filter((h) => h > 1 && h < full - 1).length >= 3, grown.slice(0, 40))

  const toolbar = await page.evaluate(() => {
    const read = document.querySelector('#editor .blk-sql-read')
    const host = read?.closest('.queryview')
    const head = host?.querySelector('.queryview-head')
    const actions = head?.querySelector('.queryview-sql-actions')
    const views = head?.querySelector('.queryview-views')
    const a = actions?.getBoundingClientRect()
    const v = views?.getBoundingClientRect()
    const h = head?.getBoundingClientRect()
    return {
      inHead: Boolean(read && actions?.querySelector('.blk-sql-act')),
      footer: Boolean(read?.querySelector('.blk-sql-foot')),
      gap: a && v ? Math.round(v.left - a.right) : -1,
      right: h && v ? Math.round(h.right - v.right) : -1,
    }
  })
  check('结果动作在抬头右上角，不在卡片底部', toolbar.inHead && !toolbar.footer, toolbar)
  check('动作与视图切换靠在一起在右上角', toolbar.gap >= 0 && toolbar.gap <= 20 && toolbar.right <= 24, toolbar)

  await act('图表设置').last().click()
  const chartEditor = page.locator('.sql-chart-editor')
  await chartEditor.waitFor()
  const basic = await chartEditor.evaluate((el) => {
    const pop = el.closest('.popover')
    const select = el.querySelector('.sql-chart-select')
    const pr = pop?.getBoundingClientRect()
    const sr = select?.getBoundingClientRect()
    return {
      types: [...el.querySelectorAll('.sql-chart-type')].map((x) => x.textContent),
      select: Boolean(select),
      folded: !el.querySelector('.sql-chart-advanced')?.open,
      jsonEmpty: (el.querySelector('.sql-chart-json')?.value ?? '') === '',
      inside: Boolean(pr && sr && sr.right <= pr.right + 0.5),
      width: pr ? Math.round(pr.width) : 0,
    }
  })
  check('图表设置默认是基础配置，高级 JSON 折叠、控件不溢出浮层', basic.types.length === 5 && basic.select && basic.folded && basic.jsonEmpty && basic.inside, basic)
  await chartEditor.locator('.sql-chart-type[data-chart-type="line"]').click()
  await chartEditor.locator('.sql-source-save').click()
  await page.waitForTimeout(600)
  const basicKind = await page.evaluate(() => {
    const b = window.__qua.allBlocks().find((x) => x.props?._query?.kind === 'sql')
    return b?.props?._views?.find((v) => v.id === b.props._activeView)?.chart?.kind
  })
  check('基础配置写回 chart 视图', basicKind === 'line', basicKind)

  const chartSig = () =>
    page.evaluate(() => {
      const svg = document.querySelector('#editor .blk-sql-chart svg')
      return {
        texts: [...(svg?.querySelectorAll('text') ?? [])].map((x) => x.textContent).join('|'),
        fills: [...(svg?.querySelectorAll('path') ?? [])].filter((p) => p.getAttribute('fill')?.startsWith('var(')).length,
      }
    })
  const beforePie = await chartSig()
  await act('图表设置').last().click()
  await page.locator('.sql-chart-editor .sql-chart-type[data-chart-type="pie"]').last().click()
  await page.locator('.sql-chart-editor .sql-source-save').last().click()
  await page.waitForTimeout(600)
  const afterPie = await chartSig()
  const pieKind = await page.evaluate(() => {
    const b = window.__qua.allBlocks().find((x) => x.props?._query?.kind === 'sql')
    return b?.props?._views?.find((v) => v.id === b.props._activeView)?.chart?.kind
  })
  check('基础配置保存后图表当场重画，不只是改模型', pieKind === 'pie' && afterPie.texts !== beforePie.texts, { pieKind, beforePie, afterPie })

  await write("SELECT '苹果' AS 果, 10 AS 数 UNION ALL SELECT '香蕉', 20")
  ;[ok, got] = await until((f) => f.face === 'chart' && /不在结果中/.test(f.note ?? ''))
  const repairVisible = await page.evaluate(() => {
    const b = document.querySelector('#editor .blk-sql-act[aria-label="改用自动配置"]')
    return Boolean(b && !b.hidden)
  })
  check('SQL 换列后，旧图表配置给出诊断并露出改用自动配置', ok && repairVisible, got)
  await page.locator('#editor .blk-sql-act[aria-label="改用自动配置"]').click()
  await page.waitForTimeout(600)
  const repaired = await page.evaluate(() => {
    const b = window.__qua.allBlocks().find((x) => x.props?._query?.kind === 'sql')
    const view = b?.props?._views?.find((v) => v.id === b.props._activeView)
    const el = document.querySelector('#editor .blk-sql-read')
    return { chart: view?.chart, face: el?.dataset.face, note: el?.querySelector('.blk-sql-note')?.textContent }
  })
  check(
    '改用自动配置写回并清掉诊断',
    repaired.chart?.kind === 'bar' && repaired.chart?.x === '果' && repaired.chart?.y?.[0] === '数' && repaired.face === 'chart' && repaired.note === '',
    repaired,
  )

  const data = "SELECT '一月' AS 月份, 42 AS 笔记, 18 AS 任务 UNION ALL SELECT '二月', 88, 35 UNION ALL SELECT '三月', 161, 60 UNION ALL SELECT '四月', 73, 52"
  await write(data, { title: { text: '新增文档' }, series: [{ type: 'bar' }] })
  ;[ok, got] = await until((f) => f.texts.includes('三月') && f.texts.includes('新增文档'))
  const light = got?.fills.find(([a]) => a === 'var(--ui-text)')?.[1]
  check('轴、标题、柱子都在，颜色真的解析出来了', ok && Boolean(light) && light !== 'none' && got.spill.length === 0, got)
  await shot('chart-bar')
  await page.emulateMedia({ colorScheme: 'dark' })
  const ink = (f) => f.fills.find(([a]) => a === 'var(--ui-text)')?.[1]
  ;[ok, got] = await until((f) => ink(f) !== undefined && ink(f) !== light)
  const dark = ink(got)
  check('换成深色，图的颜色跟着变，没有重画', dark !== undefined && dark !== light, { light, dark })
  await shot('chart-bar-dark')
  await page.emulateMedia({ colorScheme: 'light' })

  const bar = page.locator('#editor .blk-sql-chart path[fill="var(--ui-text)"]').nth(2)
  const at = await bar.boundingBox()
  const bars = (await face()).fills.filter(([a]) => a === 'var(--ui-text)').length
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  ;[ok, got] = await until((f) => f.texts.some((x) => /161/.test(x)) && f.texts.filter((x) => x.includes('三月')).length > 1)
  check('指上去看得到数，那根柱子还在', ok && got.fills.filter(([a]) => a === 'var(--ui-text)').length >= bars, { bars, got })
  await shot('chart-hover')

  await act('图表设置').last().click()
  const switchEditor = page.locator('.sql-chart-editor').last()
  await switchEditor.waitFor()
  const selectedType = await switchEditor.locator('.sql-chart-type[aria-pressed="true"]').textContent()
  const foldedWithOption = !(await switchEditor.locator('.sql-chart-advanced').evaluate((el) => el.open))
  check('高级配置存在时仍按有效类型选中，且默认折叠', selectedType === '柱状' && foldedWithOption, { selectedType, foldedWithOption })
  await switchEditor.locator('.sql-chart-type[data-chart-type="area"]').click()
  await switchEditor.locator('.sql-source-save').click()
  await page.waitForTimeout(500)
  const areaConfig = await page.evaluate(() => {
    const b = window.__qua.allBlocks().find((x) => x.props?._query?.kind === 'sql')
    const view = b?.props?._views?.find((v) => v.id === b.props._activeView)
    return view?.chart
  })
  const areaSeries = areaConfig?.echarts?.series?.[0]
  check(
    '高级配置存在时仍能切换面积图，且只存整份 echarts 逃生口',
    areaSeries?.type === 'line' && Boolean(areaSeries?.areaStyle) && areaConfig?.kind === undefined && Boolean(areaConfig?.echarts),
    areaConfig,
  )

  await act('图表设置').last().click()
  const backEditor = page.locator('.sql-chart-editor').last()
  await backEditor.waitFor()
  const advUi = await backEditor.evaluate((el) => ({
    rows: [...el.querySelectorAll('.sql-chart-row')].filter((x) => !x.hidden).length,
    backHidden: el.querySelector('.sql-chart-basic')?.hidden,
    advanced: el.dataset.advanced,
  }))
  check('高级模式隐藏基础列设置，并给出回到基础配置', advUi.rows === 0 && advUi.backHidden === false && advUi.advanced === '1', advUi)
  await backEditor.locator('.sql-chart-basic').click()
  const backUi = await backEditor.evaluate((el) => ({
    rows: [...el.querySelectorAll('.sql-chart-row')].filter((x) => !x.hidden).length,
    json: el.querySelector('.sql-chart-json')?.value,
    advanced: el.dataset.advanced,
  }))
  check('回到基础配置清空高级 JSON 并恢复基础控件', backUi.rows === 2 && backUi.json === '' && backUi.advanced === '', backUi)
  await backEditor.locator('.ui-btn', { hasText: '取消' }).click()

  await write(data, { series: [{ type: 'line', areaStyle: {} }, { type: 'line' }] })
  ;[ok, got] = await until((f) => f.texts.includes('笔记') && f.texts.includes('任务'))
  check('两组数有图例', ok, got?.texts)
  await shot('chart-line')
  await write("SELECT '知识管理' AS 领域, 42 AS 条数 UNION ALL SELECT '内容创作与发布的一个很长的名字', 21 UNION ALL SELECT '<b>身心健康</b>', 17 UNION ALL SELECT '读书', 9", { series: [{ type: 'pie' }] })
  ;[ok, got] = await until((f) => f.texts.some((x) => x.includes('<b>')))
  check('饼图：名字里的标签只是字，长名字不冲出边', ok && got.spill.length === 0, got)
  await shot('chart-pie')

  await switchKind('table')
  ;[ok, got] = await until((f) => f.face === 'table' && f.rows.length === 4)
  check('能切到表格看原数', ok, got)
  await switchKind('chart')
  ;[ok] = await until((f) => f.face === 'chart' && f.fills.length > 0)
  check('再切回图表', ok)

  await write('SELECT \'x\' AS a, 2 AS b')
  await switchKind('chart')
  await act('图表设置').last().click()
  const badDetails = page.locator('.sql-chart-advanced').last()
  await badDetails.waitFor()
  if (!(await badDetails.evaluate((el) => el.open))) await badDetails.locator('summary').click()
  const badJson = page.locator('.sql-chart-json')
  await badJson.waitFor()
  await badJson.fill(JSON.stringify({ series: [{ type: 'bar', symbol: 'image://https://example.com/x.png' }] }))
  await page.locator('.sql-chart-editor .sql-source-save').last().click()
  await page.waitForTimeout(200)
  const badHint = await page.locator('.sql-chart-editor .sql-source-hint').textContent()
  check('图表里的联网图片被拒', /图片/.test(badHint ?? ''), badHint)
  await page.locator('.sql-chart-editor .ui-btn', { hasText: '取消' }).click()
  await switchKind('table')

  await write(`SELECT id, text AS 名称 FROM blocks
WHERE text LIKE '%一号' OR text LIKE '%二号'
GROUP BY id HAVING (:关键词 IS NULL OR text LIKE '%' || :关键词 || '%') AND (:开始日期 IS NULL OR created >= :开始日期)
ORDER BY 2`)
  ;[ok, got] = await until((f) => f.filters.length === 2 && f.rows.length === 3)
  check('SQL 里写了名字，上面就长出控件；空着不筛', ok && got.filters[0].join() === '关键词,' && got.filters[1].join() === '开始日期,不限', got)
  await shot('filters')

  const before = await page.evaluate(() => window.__qua.allBlocks().map((b) => b.text).join('|'))
  await page.locator('#editor .blk-sql-input').click()
  await page.keyboard.type('苹果', { delay: 60 })
  ;[ok, got] = await until((f) => f.rows.length === 2)
  const focused = await page.evaluate(() => document.activeElement?.className)
  const after = await page.evaluate(() => window.__qua.allBlocks().map((b) => b.text).join('|'))
  check('打字就筛，光标留在框里，正文一个字没变', ok && /blk-sql-input/.test(focused) && before === after, { got, focused })
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  ;[ok, got] = await until((f) => f.rows.length === 3)
  check('退格只删框里的字，块还在', ok, got)

  await page.keyboard.type('香蕉')
  ;[ok, got] = await until((f) => f.rows.length === 1 && f.acts.length === 2)
  await page.locator('#editor .blk-sql-filter-act', { hasText: '存为默认' }).click()
  ;[ok, got] = await until((f) => f.acts.length === 0 && f.rows.length === 1)
  check('存为默认：写进 _query.params，按钮收起', ok && (await queryProps())?.params?.关键词 === '香蕉' && !(await source()).includes('-- :'), { got, q: await queryProps() })

  await page.locator('#editor .blk-sql-pick-value').click()
  await page.locator('.datepick-pop').waitFor()
  await shot('filters-date')
  await page.locator('.datepick-pop button', { hasText: /^明天$/ }).first().click()
  ;[ok, got] = await until((f) => /^\d{4}-\d\d-\d\d$/.test(f.filters[1]?.[1]) && f.rows.length === 0)
  check('日期从日历里选，选了就筛', ok, got)
  await page.locator('#editor .blk-sql-pick-clear').click()
  ;[ok, got] = await until((f) => f.filters[1]?.[1] === '不限' && f.rows.length === 1)
  check('点叉清掉', ok, got)

  await write("SELECT DISTINCT tag AS 名字 FROM tags WHERE (:标签 IS NULL OR tag = :标签)")
  ;[ok, got] = await until((f) => f.filters[0]?.[0] === '标签' && f.rows.length > 1)
  const want = got.rows[1][0]
  await page.locator('#editor .blk-sql-pick-value').click()
  const option = page.locator('.layer-item').filter({ hasText: want }).first()
  await option.waitFor()
  await shot('filters-menu')
  await option.click()
  ;[ok, got] = await until((f) => f.rows.length === 1)
  check('标签的候选从库里来，选一个就筛', ok && got.rows[0][0] === want && got.filters[0][1] === want, got)

  check('全程没有联网', net.length === 0, net)
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
