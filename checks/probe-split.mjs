/**
 * 探针：**分屏**——拖拽落区、四屏上限、选页、整屏换位与恢复、独立编辑／撤销、副面板内导航与历史、
 * 主面板换位（日记流）、收起与收编、长页窗口化、删除与重置。
 *
 * 跑法：`pnpm build:test` 后 `QUA_NO_DEV=1 QUA_CHROME=... node checks/probe-split.mjs`；`QUA_SHOT_DIR=…` 落截图。
 * `QUA_SPLIT_ELECTRON=1` 在真 Electron 里跑同一套（先 `pnpm build:electron`），`QUA_SHOW=1` 显示窗口。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { launch, freshPage, key, resolveBase } from '../scripts/harness.mjs'

const SHOTS = process.env.QUA_SHOT_DIR ?? ''
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const ELECTRON = process.env.QUA_SPLIT_ELECTRON === '1'
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const { base, server } = ELECTRON ? { base: '', server: null } : await resolveBase()
const browser = ELECTRON ? null : await launch()
const openPage = async () => {
  if (!ELECTRON) return freshPage(browser, base)
  const dir = mkdtempSync(join(tmpdir(), 'qua-split-'))
  const env = { ...process.env, QUA_EPHEMERAL_API: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.KB_DEV_SERVER_URL
  const quiet = process.env.QUA_SHOW ? [] : ['-r', join(ROOT, 'checks/quiet-window.cjs')]
  const app = await _electron.launch({ args: [...quiet, ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.waitForTimeout(400)
  return { page, errors, ctx: { close: async () => { await app.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }) } } }
}

const scenario = async (name, fn) => {
  const { ctx, page, errors } = await openPage()
  page.setDefaultTimeout(5000)
  const h = {
    page,
    invoke: (n, a = {}) => page.evaluate(([x, y]) => window.__qua.invoke(x, y), [n, a]),
    settle: (ms = 260) => page.waitForTimeout(ms),
    frame: () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve))),
    settledPanes: () => page.waitForFunction(() => [...document.querySelectorAll('.split-pane')]
      .every(el => el.getAnimations().every(a => a.playState !== 'running')), null, { polling: 50 }),
    shot: async (n) => {
      if (SHOTS) await page.screenshot({ path: join(SHOTS, `${n}.png`) })
    },
    tabId: (title) => page.evaluate((t) => [...document.querySelectorAll('.center-tab')].find((x) => x.querySelector('.center-tab-title').textContent === t)?.dataset.tabId ?? null, title),
    tabs: () => page.evaluate(() => [...document.querySelectorAll('.center-tab')].map((x) => x.querySelector('.center-tab-title').textContent)),
    current: () => page.evaluate(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent),
    /** 屏上每一格：标题 ＋ 几何（舞台内比例） */
    panes: () => page.evaluate(() => {
      const s = document.querySelector('#center-stage').getBoundingClientRect()
      const r2 = (n) => Math.round(n * 100) / 100
      return [...document.querySelectorAll('.split-pane:not([hidden])')].map((el) => {
        const r = el.getBoundingClientRect()
        const main = el.dataset.pane === 'main'
        const surface = main && !document.querySelector('#center-surface').hidden
        const root = el.querySelector('.blk[data-depth="0"][data-block-id]')
        const title = surface ? `[${document.querySelector('#center-surface').dataset.face}]`
          : root?.querySelector('.blk-alias-name, .blk-alias')?.textContent?.trim() || root?.querySelector('.tx')?.textContent || ''
        return { pane: main ? 'main' : 'side', title, focused: el.dataset.focused === '1', x: r2((r.left - s.left) / s.width), y: r2((r.top - s.top) / s.height), w: r2(r.width / s.width), h: r2(r.height / s.height) }
      }).sort((a, b) => a.x - b.x || a.y - b.y)
    }),
    drag: async (title, fx, fy, opts = {}) => {
      const from = await page.locator('.center-tab', { hasText: title }).first().boundingBox()
      const s = await page.locator('#center-stage').boundingBox()
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 3 })
      await page.mouse.move(s.x + s.width * fx, s.y + s.height * fy, { steps: 8 })
      await page.mouse.move(s.x + s.width * fx + 1, s.y + s.height * fy + 1)
      await page.waitForTimeout(60)
      const zone = await page.evaluate(() => {
        const z = document.querySelector('.split-drop')
        return z.hidden ? null : z.getBoundingClientRect().toJSON()
      })
      if (opts.shot) await h.shot(opts.shot)
      await page.mouse.up()
      await page.waitForTimeout(300)
      return zone
    },
    dragGrip: async (source, target) => {
      const grip = await source.locator('.split-grip').boundingBox()
      const dest = await target.boundingBox()
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
      await page.mouse.down()
      await page.mouse.move(dest.x + dest.width / 10, dest.y + dest.height / 10, { steps: 4 })
    },
    make: (pages) => page.evaluate((entries) => {
      const q = window.__qua
      q.quiet(true)
      const ids = {}
      for (const [name, lines] of entries) {
        q.invoke('core.tab/new')
        q.invoke('core.page/create', { name })
        ids[name] = q.__editor.doc.roots[0].id
        const first = q.__editor.doc.roots[0].children[0].id
        q.focusBlock(first, 0)
        q.invoke('core.editor/insert-text', { text: lines[0] })
        let at = first
        for (const text of lines.slice(1)) {
          q.invoke('core.editor/insert-block', { blockId: at, text })
          at = q.__editor.sel.aBlock
        }
      }
      return ids
    }, Array.isArray(pages) ? pages.map(name => [name, Array.from({ length: 6 }, (_, i) => `${name}-${i}`)]) : Object.entries(pages)),
    text: (id) => page.evaluate((x) => window.__qua.allBlocks().find((b) => b.id === x)?.text, id),
    child: (id, i) => page.evaluate(([x, n]) => window.__qua.__editor.store.find(x).children.filter((c) => !c.props?._deletedAt)[n]?.id, [id, i]),
  }
  try {
    const before = failed
    await fn(h)
    check(errors.length === 0, `${name}：页面报错 ${errors.join(' | ')}`)
    if (before === failed) console.log(`PASS ${name}`)
  } catch (e) {
    failed++
    console.error(`FAIL ${name}：${String(e).slice(0, 400)}`)
    await h.shot(`failure-${name}`)
  } finally {
    await ctx.close()
  }
}
/** 场景排队跑：Electron 窗口互相遮挡会让系统级拖放与动画帧失真，一次只开一台 */
const LANES = ELECTRON ? 1 : 5
const queue = []
const later = (name, fn) => queue.push([name, fn])
const drain = () => Promise.all(Array.from({ length: LANES }, async () => {
  while (queue.length > 0) await scenario(...queue.shift())
}))
const has = (panes, title) => panes.find((p) => p.title.includes(title))

async function checkPaperGaps(page, count = 3) {
  // 面板占满整格，纸面边界在内侧，分隔条的命中区另算。
  const gaps = await page.evaluate(() => {
    const panes = [...document.querySelectorAll('.split-pane:not([hidden])')].map(el => ({
      rect: el.getBoundingClientRect(), edge: getComputedStyle(el, '::after'),
    }))
    const result = []
    for (const { rect: a, edge: x } of panes) for (const { rect: b, edge: y } of panes) {
      if (Math.abs(a.right - b.left) < 1 && a.top < b.bottom && a.bottom > b.top)
        result.push(b.left - a.right + parseFloat(x.right) + parseFloat(y.left))
      if (Math.abs(a.bottom - b.top) < 1 && a.left < b.right && a.right > b.left)
        result.push(b.top - a.bottom + parseFloat(x.bottom) + parseFloat(y.top))
    }
    return result
  })
  check(gaps.length === count && gaps.every(g => Math.abs(g - 8) < 0.1), `相邻纸面间距应为 8px：${gaps}`)
  console.log('  纸面间距', gaps.join(' / '), 'px')
}

later('拖拽与四屏', async (h) => {
    const ids = await h.make(['甲页', '乙页', '丙页', '戊页', '丁页'])
    await h.settle()
    const zone = await h.drag('甲页', 0.95, 0.5, { shot: 'split-drag' })
    check(zone !== null, '拖到右缘应出现落区预览')
    let p = await h.panes()
    check(p.length === 2 && has(p, '甲页')?.x === 0.5 && has(p, '甲页')?.focused, `拖到右缘应左右分屏并聚焦新屏：${JSON.stringify(p)}`)
    check((await h.current()) === '甲页', `当前页签应跟着新屏：${await h.current()}`)
    await h.shot('split-two')
    await h.drag('乙页', 0.75, 0.96)
    p = await h.panes()
    check(p.length === 3 && has(p, '乙页')?.y === 0.5 && has(p, '乙页')?.x === 0.5, `右半再拖到下缘应上下分：${JSON.stringify(p)}`)
    await checkPaperGaps(h.page)
    await h.shot('split-three')
    await h.drag('戊页', 0.25, 0.96)
    p = await h.panes()
    check(p.length === 4 && has(p, '戊页')?.x === 0 && has(p, '戊页')?.y === 0.5, `左半也能上下分：${JSON.stringify(p)}`)
    const refused = await h.drag('丙页', 0.02, 0.25)
    p = await h.panes()
    check(refused === null && p.length === 4, `满四屏时边缘不给落区：${JSON.stringify(p)}`)
    await h.drag('丙页', 0.75, 0.25)
    p = await h.panes()
    check(p.length === 4 && has(p, '丙页')?.x === 0.5 && !has(p, '甲页'), `满屏时放中间＝换这一屏的内容：${JSON.stringify(p)}`)
    // 已露着的互换
    await h.drag('丁页', 0.75, 0.25)
    p = await h.panes()
    check(has(p, '丁页')?.x === 0.5 && has(p, '丙页')?.x === 0, `两张都露着时放中间＝互换：${JSON.stringify(p)}`)
    // 没有把页签 id 当文字插进笔记
    const leaked = await h.page.evaluate(() => window.__qua.allBlocks().some((b) => /^tab-\d+/.test(b.text ?? '')))
    check(!leaked, '拖放不许把页签 id 写进笔记')
    const divider = h.page.locator('.split-divider[data-dir="row"]')
    const d = await divider.boundingBox()
    const { mouse, keyboard } = h.page
    await mouse.move(d.x + 4, d.y + 100)
    await mouse.down()
    await mouse.move(d.x - 60, d.y + 100, { steps: 3 })
    await h.frame()
    check((await divider.boundingBox()).x < d.x - 50, '调宽过程中应预览新的分界')
    await keyboard.press('Escape')
    await mouse.move(d.x + 44, d.y + 100)
    await mouse.up()
    await h.frame()
    check(Math.abs((await divider.boundingBox()).x - d.x) < 1, 'Esc 应还原比例，随后移动和松手不能重新提交')
    const stage = await h.page.locator('#center-stage').boundingBox()
    const x = Math.round(stage.x + stage.width * 0.3)
    await mouse.move((await divider.boundingBox()).x + 4, d.y + 100)
    await mouse.down()
    await mouse.move(x, d.y + 100, { steps: 5 })
    await mouse.up()
    await mouse.move(d.x + 44, d.y + 100)
    await h.frame()
    p = await h.panes()
    check(p[0].w === 0.3 && Math.abs(p[0].w + p[2].w - 1) < 0.02, `分隔条应停在松手位置：${JSON.stringify(p)}`)
    await divider.dblclick({ position: { x: 3, y: 90 } })
    await h.settle()
    check((await h.panes())[0].w === 0.5, '双击分隔条平分')
    check(Boolean(ids['甲页']), '')
  })

later('空白抬头、越界回拖与编辑焦点', async (h) => {
  const { page } = h
  const { mouse, keyboard } = page
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await h.make(['右页', '左页'])
  await h.invoke('core.split/place', { tabId: await h.tabId('右页'), side: 'right' })
  const main = page.locator('#center-main')
  const side = page.locator('.split-pane:not([data-pane="main"])')
  const mainLine = main.locator('.tx', { hasText: '左页-1' })
  const line = side.locator('.tx', { hasText: '右页-1' })
  await mainLine.click()
  await keyboard.press('End')
  await line.click()
  await keyboard.press('End')
  const left = await main.boundingBox()
  const right = await side.boundingBox()
  const edge = Math.round(right.x)
  const zone = page.locator('.split-drop')
  const blank = (pane) => pane.locator('.center-head, .split-head').evaluate(head => {
    const r = head.getBoundingClientRect()
    const y = Math.round(r.top + r.height / 2)
    for (let x = Math.floor(r.right - 6); x > r.left; x -= 4) {
      const target = document.elementFromPoint(x, y)
      if (target === head || target?.id === 'topbar-pins') return { x, y }
    }
    throw new Error('抬头没有能拖动的空白')
  })
  const press = async (pane) => {
    const point = await blank(pane)
    await mouse.move(point.x, point.y)
    await mouse.down()
    return point
  }
  const release = async () => {
    await mouse.up()
    await h.settledPanes()
    check(!await zone.isVisible(), '手势结束应收起落区')
  }

  const start = await press(main)
  const y = start.y + 48
  await mouse.move(edge + 2, y, { steps: 3 })
  await h.frame()
  const lifted = await main.boundingBox()
  const grabX = lifted.x + (start.x - left.x) * lifted.width / left.width
  const grabY = lifted.y + (start.y - left.y) * lifted.height / left.height
  check(Math.hypot(grabX - edge - 2, grabY - y) < 2, `提起后抓点应跟手：${grabX},${grabY}`)
  check(!await zone.isVisible(), '指针越界 2px 不应切换落区')
  await release()
  check((await main.boundingBox()).x === left.x, '轻微越界松手不换位')

  await press(main)
  await mouse.move(edge + 80, y, { steps: 3 })
  await h.frame()
  const landing = await zone.boundingBox()
  check(landing && Math.abs(landing.x + landing.width / 2 - right.x - right.width / 2) < 1 &&
    Math.abs(landing.y + landing.height / 2 - right.y - right.height / 2) < 1 &&
    Math.abs(landing.width - right.width) <= 10 && Math.abs(landing.height - right.height) <= 10,
    `深入右栏时轮廓应标出整栏：${JSON.stringify(landing)}`)
  await h.shot('split-head-preview')
  await mouse.move(edge - 2, y)
  check(await zone.isVisible(), '指针反向越界 2px 时仍应保持上一个落点')
  await release()
  check((await main.boundingBox()).x === right.x, '松手应按预览换位，不能按指针所在格重新判断')
  await keyboard.type('x')
  check(await h.current() === '右页' && await line.textContent() === '右页-1x', '搬动其他栏后继续在原光标处打字')

  const point = await blank(main)
  await mouse.click(point.x, point.y)
  await keyboard.type('y')
  check(await h.current() === '左页' && await mainLine.textContent() === '左页-1y', '只点空白应回到该屏原光标处输入')
  await press(side)
  await mouse.move(edge + 80, y, { steps: 3 })
  check(await zone.isVisible(), '副屏空白也能起拖')
  await mouse.move(edge - 80, y)
  check(!await zone.isVisible(), '明确拖回自己一侧应撤掉换位预览')
  await mouse.move(edge + 80, y)
  await keyboard.press('Escape')
  await release()
  await keyboard.type('z')
  check((await main.boundingBox()).x === right.x && await h.current() === '左页' &&
    await mainLine.textContent() === '左页-1yz', '取消后位置和原输入焦点应保持不变')
})

later('两屏拖到四边、取消和手柄菜单换向', async (h) => {
  const { page } = h
  const { mouse, keyboard } = page
  const ids = await h.make(['乙页', '甲页'])
  await h.invoke('core.split/place', { tabId: await h.tabId('乙页'), side: 'right' })
  const side = page.locator('.split-pane:not([data-pane="main"])')
  const grip = side.locator('.split-grip')
  const zone = page.locator('.split-drop')
  const stage = await page.locator('#center-stage').boundingBox()
  const tabs = await h.tabs()
  const rect = { 左: [0, 0, 0.5, 1], 右: [0.5, 0, 0.5, 1], 上: [0, 0, 1, 0.5], 下: [0, 0.5, 1, 0.5] }
  const pair = async (edge) => {
    await h.settledPanes()
    const p = await h.panes()
    const [x, y, w, height] = rect[edge]
    const at = (r, left, top) => r?.x === left && r.y === top && r.w === w && r.h === height
    check(p.length === 2 && at(has(p, '乙页'), x, y) && at(has(p, '甲页'), 1 - w - x, 1 - height - y),
      `乙页应在${edge}半屏：${JSON.stringify(p)}`)
    check(!await zone.isVisible() && !await page.getByText(/^改为(上下|左右)分屏$/).isVisible(), '换向后应收起轮廓和菜单')
  }
  const drag = async (edge, fx, fy, cancel = false) => {
    const start = await grip.boundingBox()
    const y0 = start.y + start.height / 2
    await mouse.move(start.x + start.width / 2, y0)
    await mouse.down()
    // 手柄就在上沿或左沿，先离开再回来才是明确选择这一侧。
    if (edge === '上' || edge === '左') await mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2, { steps: 3 })
    await mouse.move(stage.x + stage.width * fx, fy == null ? y0 : stage.y + stage.height * fy, { steps: 5 })
    await h.frame()
    const r = await zone.boundingBox()
    const [x, y, w, height] = rect[edge]
    check(r && Math.abs(r.x - stage.x - stage.width * x) < 6 && Math.abs(r.y - stage.y - stage.height * y) < 6 &&
      Math.abs(r.width - stage.width * w) < 10 && Math.abs(r.height - stage.height * height) < 10,
      `应预览整块${edge}半屏：${JSON.stringify(r)}`)
    if (edge === '下' && !cancel) await h.shot('split-bottom-preview')
    if (cancel) await keyboard.press('Escape')
    await mouse.up()
    await pair(cancel ? '右' : edge)
  }

  await side.locator('.tx', { hasText: '乙页-1' }).click()
  await keyboard.press('End')
  await keyboard.press('ArrowLeft')
  await drag('下', 0.45, 0.9)
  await keyboard.type('x')
  check(await h.text(await h.child(ids['乙页'], 1)) === '乙页-x1', '换向后输入应落在原栏原光标处')
  await checkPaperGaps(page, 1)
  await h.shot('split-stacked')
  await drag('右', 0.93, 0.48)
  await checkPaperGaps(page, 1)
  await drag('上', 0.45, 0.08)
  await drag('左', 0.07, 0.48)
  await drag('右', 0.75) // 沿上缘横移只换位
  await drag('下', 0.45, 0.9, true)
  for (const [label, edge] of [['改为上下分屏', '下'], ['改为左右分屏', '右']]) {
    await grip.click()
    await page.getByText(label, { exact: true }).click()
    await pair(edge)
  }
  check((await h.tabs()).join() === tabs.join(), '换方向不应增减或重排页签')
})

for (const light of [true, false]) later(`回弹时再次抓起，${light ? '轻移不换位' : '继续拖到首栏'}`, async (h) => {
  const { page } = h
  const { mouse, keyboard } = page
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1800, height: 820 })
  const ids = await h.make(['中栏', '右栏', '左栏'])
  for (const name of ['中栏', '右栏']) {
    await h.invoke('core.split/place', { tabId: await h.tabId(name), side: 'right' })
  }
  const pane = name => page.locator(`.split-pane:has(.blk[data-block-id="${ids[name]}"])`)
  const left = await pane('左栏').boundingBox()
  const middle = await pane('中栏').boundingBox()
  const grip = pane('右栏').locator('.split-grip')
  const point = () => grip.evaluate(el => {
    const r = el.getBoundingClientRect()
    const x = Math.round(r.left + r.width / 2)
    const y = Math.round(r.top + r.height / 2)
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) }
  })
  const start = await point()
  await mouse.move(start.x, start.y)
  await mouse.down()
  await mouse.move(left.x + left.width / 2, start.y + 8)
  await h.settledPanes()
  await keyboard.press('Escape')
  // 固定回弹进度，让指针对准正在经过中栏的右栏手柄，不能靠机器快慢碰运气。
  await page.evaluate(() => {
    for (const a of document.querySelector('#center-stage').getAnimations({ subtree: true })) {
      if (a.id !== 'qua-split') continue
      a.pause()
      a.currentTime = a.effect.getTiming().duration / 8
    }
  })
  await mouse.up()
  const grab = await point()
  if (!grab.hit || grab.x <= middle.x || grab.x >= middle.x + middle.width) {
    throw new Error(`右栏手柄应在中栏范围内且能被命中：${JSON.stringify({ grab, middle })}`)
  }
  await mouse.move(grab.x, grab.y)
  await mouse.down()
  await mouse.move(light ? grab.x + 6 : left.x + left.width / 2, grab.y)
  check(await page.locator('.split-drop').isVisible() === !light, '轻移不应预览换位，明确拖到首栏才预览')
  await mouse.up()
  await h.settledPanes()
  const order = (await h.panes()).map(p => p.title).join()
  check(order === (light ? '左栏,中栏,右栏' : '右栏,左栏,中栏'), `接抓后的顺序不对：${order}`)
  check(!await page.locator('.split-drop').isVisible() && !await page.locator('.drag-shield').count(), '二次松手后不残留落区或遮罩')
})

later('顶栏选页、四栏换位与恢复', async (h) => {
  const { page } = h
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1600, height: 920 })
  await page.locator('#dock-left-collapse').click()
  await page.locator('#dock-right-collapse').click()
  const ids = await h.make({
    调研笔记: ['整理访谈录音', '对照原始记录', '标出待确认的问题'],
    设计方案: ['展示首页草图', '讨论结果', '补充窄屏布局'],
    会议纪要: ['确认试用范围', '周五下午评审', '同步下一版时间'],
    本周计划: ['完成用户访谈', '整理两版草图', '准备评审材料'],
  })
  const pane = (title) => page.locator(`.split-pane:has(.blk[data-block-id="${ids[title]}"])`)
  const add = page.locator('#topbar-split')
  const picker = page.locator('.split-picker')
  const input = picker.locator('input')
  const columns = async (titles, widths = titles.map(() => 1 / titles.length)) => {
    await h.settledPanes()
    const panes = await h.panes()
    console.log('  分栏', panes.map(p => `${p.title} ${Math.round(p.w * 100)}%`).join(' | '))
    let x = 0
    const expected = titles.every((title, i) => {
      const p = panes[i]
      const left = x
      x += widths[i]
      return p?.title.includes(title) && Math.abs(p.x - left) < 0.01 &&
        Math.abs(p.w - widths[i]) < 0.01 && p.y === 0 && p.h === 1
    })
    check(panes.length === titles.length && expected, `应按顺序显示 ${titles}，宽度 ${widths}：${JSON.stringify(panes)}`)
    if (titles.length > 1) check(panes.filter((p) => p.focused).length === 1, `只有一栏获得焦点：${JSON.stringify(panes)}`)
    else check(await h.current() === titles[0], '取消选择后回到原页签')
  }

  await add.click()
  await input.waitFor()
  check(await input.evaluate((el) => el === document.activeElement), '分屏选择器打开后能直接搜索')
  await add.click()
  check(await picker.count() === 1, '再次点分屏只保留一个选择器')
  await h.shot('split-picker')
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  await columns(['本周计划'])

  for (const title of ['调研笔记', '设计方案', '会议纪要']) {
    await add.click()
    await input.waitFor()
    await page.keyboard.insertText(title)
    const option = picker.locator(`[data-block-id="${ids[title]}"]`)
    await option.waitFor()
    if (title === '调研笔记') await page.keyboard.press('Enter')
    else await option.click()
    await picker.waitFor({ state: 'hidden' })
    await pane(title).waitFor()
  }
  const original = ['本周计划', '调研笔记', '设计方案', '会议纪要']
  await columns(original)
  await checkPaperGaps(page)
  await h.shot('split-four')
  if (await add.isEnabled()) await add.click()
  check(!await picker.isVisible(), '四栏时不再增加选择器')
  const tabs = await h.tabs()
  check(original.every((name) => tabs.filter((t) => t === name).length === 1), `已开页签应复用：${tabs}`)

  const main = page.locator('.split-pane[data-pane="main"]')
  const notes = pane('调研笔记')
  const end = pane('会议纪要')
  const start = await main.boundingBox()
  const neighbor = await notes.boundingBox()
  await h.dragGrip(main, end)
  await h.settledPanes()
  const floating = await main.boundingBox()
  check(floating.x > neighbor.x && floating.width < start.width, `拖动时整栏缩小并跟随鼠标：${JSON.stringify(floating)}`)
  check((await notes.boundingBox()).x < neighbor.x, '拖过相邻栏时为主屏让位')
  await h.shot('split-reordering')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await columns(original)
  await h.dragGrip(main, end)
  await page.mouse.up()
  const moved = ['调研笔记', '设计方案', '会议纪要', '本周计划']
  await columns(moved)
  check(JSON.stringify(await h.tabs()) === JSON.stringify(tabs), '手柄只移动整栏，不重排页签')

  const design = pane('设计方案')
  const line = design.locator('.tx', { hasText: '讨论结果' })
  await line.click()
  await page.keyboard.press('End')
  await page.keyboard.type('已记录')
  await design.locator('.split-minimize').click()
  await columns(['调研笔记', '会议纪要', '本周计划'], [0.25, 0.5, 0.25])
  await h.shot('split-first-minimized')
  await main.locator('.split-minimize').click()
  await columns(['调研笔记', '会议纪要'], [0.25, 0.75])
  const chips = page.locator('.split-restore')
  check(await chips.count() === 2, '连续最小化主副屏后应保留两个恢复入口')
  await h.shot('split-minimized')
  await chips.filter({ hasText: '设计方案' }).click()
  await columns(['调研笔记', '设计方案', '会议纪要'], [0.25, 0.25, 0.5])
  check(await line.textContent() === '讨论结果已记录' && await h.current() === '设计方案', '恢复后保留编辑内容并聚焦原页签')
  await h.shot('split-first-restored')
  await chips.filter({ hasText: '本周计划' }).click()
  await columns(moved)
  check(await chips.count() === 0 && await h.current() === '本周计划', '主屏恢复到换位后的位置并获得焦点')
  await h.shot('split-restored')

  await page.setViewportSize({ width: 900, height: 760 })
  await columns(moved)
  for (const title of moved) {
    await pane(title).locator('.split-grip').click({ trial: true })
    await pane(title).locator('.split-minimize').click({ trial: true })
  }
  await page.mouse.move(10, 750)
  await h.shot('split-narrow')
})

if (ELECTRON) later('日记旁的助手换位、最小化与草稿', async (h) => {
  const { page } = h
  await page.setViewportSize({ width: 1500, height: 900 })
  const main = page.locator('.split-pane[data-pane="main"]')
  await page.locator('#topbar-split').click()
  await page.locator('.split-picker [data-target="assistant"]').click()
  const assistant = page.locator('.split-pane:has(.assistant-face .ai-batch[data-view="tab"])')
  const input = assistant.locator('textarea.batch-question')
  const newChat = assistant.locator('.batch-no-sessions .batch-empty-action')
  await input.or(newChat).first().waitFor()
  if (await newChat.isVisible()) await newChat.click()
  const draft = '汇总今天的笔记，先保留草稿'
  await input.click()
  await page.keyboard.insertText(draft)
  check((await assistant.boundingBox()).x > (await main.boundingBox()).x, '助手应在日记右边打开')
  await h.shot('split-assistant')
  await h.dragGrip(assistant, main)
  await page.mouse.up()
  await h.settledPanes()
  check((await assistant.boundingBox()).x < (await main.boundingBox()).x, '手柄将助手移到日记左边')
  await assistant.locator('.split-minimize').click()
  await assistant.waitFor({ state: 'hidden' })
  await page.locator('.split-restore').click()
  await input.waitFor()
  await h.settledPanes()
  check((await assistant.boundingBox()).x < (await main.boundingBox()).x && await input.inputValue() === draft, '恢复到日记左边，保留未发送的草稿')
  await h.shot('split-assistant-restored')
  await page.locator('#topbar-split').click()
  await page.locator('.split-picker [data-target="assistant"]').click()
  await page.locator('.split-picker').waitFor({ state: 'hidden' })
  check(await page.locator('.ai-batch[data-view="tab"]').count() === 1 && await input.inputValue() === draft, '再次选择助手沿用同一份草稿')
})

later('独立编辑、撤销与导航', async (h) => {
    const ids = await h.make(['左页', '右页', '第三页'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId('右页'), side: 'right' })
    await h.settle()
    const line = await h.child(ids['右页'], 1)
    const row = h.page.locator(`.split-pane:not([data-pane="main"]) .blk[data-block-id="${line}"] .tx`)
    await row.click()
    await h.page.keyboard.press('End')
    await h.page.keyboard.type('副屏写字')
    await h.settle()
    check((await h.text(line)) === '右页-1副屏写字', `副面板应能直接打字：${await h.text(line)}`)
    await h.page.keyboard.press('Enter')
    await h.page.keyboard.type('新行')
    await h.settle()
    const n = await h.page.evaluate((x) => window.__qua.__editor.store.find(x).children.filter((c) => !c.props?._deletedAt).length, ids['右页'])
    check(n === 7, `副面板回车应拆出新行：${n}`)
    for (let i = 0; i < 4; i++) await h.page.keyboard.press(key('mod+z'))
    await h.settle()
    check((await h.text(line)) === '右页-1', `副面板撤销应回到原文：${await h.text(line)}`)
    check(await h.page.evaluate(() => document.querySelector('.split-pane:not([data-pane="main"])').contains(document.activeElement)), '撤销后焦点仍在副面板')

    // 当前屏是副面板：打开别的页就在这一格里换
    let p = await h.panes()
    const child = await h.child(ids['左页'], 2)
    await h.invoke('core.block/focus-block', { blockId: child })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p.some((x) => x.pane === 'side' && x.title.includes('左页-2')), `副面板内聚焦块应就地换：${JSON.stringify(p)}`)
    check(await h.page.evaluate(() => !document.querySelector('.split-head .topbar-btn').hidden), '有历史时抬头应露出后退')
    await h.page.keyboard.press(key('mod+['))
    await h.settle()
    p = await h.panes()
    check(p.some((x) => x.pane === 'side' && x.title.includes('右页')), `副面板后退：${JSON.stringify(p)}`)
    await h.page.keyboard.press(key('mod+]'))
    await h.settle()
    p = await h.panes()
    check(p.some((x) => x.pane === 'side' && x.title.includes('左页-2')), `副面板前进：${JSON.stringify(p)}`)
    // 目标已露在主面板 ⇒ 键盘过去，不在副面板再开一份
    await h.invoke('core.block/focus-block', { blockId: ids['第三页'] })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p.find((x) => x.pane === 'main').focused && has(p, '第三页')?.pane === 'main', `打开已露着的页应聚焦那一屏：${JSON.stringify(p)}`)
    await h.page.keyboard.press('F6')
    await h.settle()
    // F6 在各屏之间走；主面板导航不影响副面板
    await h.page.keyboard.press('F6')
    await h.settle()
    p = await h.panes()
    check(p.find((x) => x.pane === 'main').focused, `F6 应回到主面板：${JSON.stringify(p)}`)
    await h.shot('split-focus-main')
  })

later('日记流换位、收起与收编', async (h) => {
    const feed = (await h.tabs())[0]
    await h.make(['笔记'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId(feed), side: 'right' })
    await h.settle()
    let p = await h.panes()
    check(p.length === 2 && p[1].pane === 'main' && p[0].title.includes('笔记'), `日记流放到右侧：主面板搬过去、笔记留在左侧：${JSON.stringify(p)}`)
    check((await h.current()) === feed, `焦点应在日记流：${await h.current()}`)
    await h.shot('split-feed')
    // 设置与日记流不能同屏
    await h.invoke('core.surface/open', { kind: 'utility', id: 'settings' })
    await h.settle()
    p = await h.panes()
    check(p.length === 2 && p[1].title === '[settings]', `打开设置只换主面板：${JSON.stringify(p)}`)
    await h.shot('split-settings')
    // 关主面板的页签 ⇒ 副面板被收编成整屏（面是位置：设置在这张页签里打开，⌘W 关的是整张页签）
    await h.page.keyboard.press(key('mod+w'))
    await h.settle()
    p = await h.panes()
    check(p.length === 1 && p[0].w === 1 && p[0].title.includes('笔记'), `关掉主面板页签后另一屏铺满：${JSON.stringify(p)}`)
    check(!(await h.tabs()).includes(feed), `面是位置：设置与日记流同一张页签，关掉即整张没了：${await h.tabs()}`)
    // 再分，收起副面板（页签留着）
    await h.make(['另一页'])
    await h.settle()
    await h.invoke('core.split/place', { tabId: await h.tabId('笔记'), side: 'left' })
    await h.settle()
    await h.invoke('core.split/focus-next')
    await h.invoke('core.split/close')
    await h.settle()
    p = await h.panes()
    check(p.length === 1 && (await h.tabs()).includes('笔记'), `收起只收这一屏，页签留着：${JSON.stringify(p)} ${await h.tabs()}`)
    check(await h.page.evaluate(() => document.querySelectorAll('.split-divider').length === 0), '单屏时没有分隔条')
  })

later('自己让半屏、命令选页、删除', async (h) => {
    const ids = await h.make(['A 页', 'B 页'])
    await h.settle()
    // 把当前这张拖到自己的右缘：左边补上邻近的一张
    await h.drag('B 页', 0.96, 0.5)
    let p = await h.panes()
    check(p.length === 2 && p[1].title.includes('B 页') && p[0].title.includes('A 页'), `拖自己到右缘：${JSON.stringify(p)}`)
    await h.invoke('core.split/only')
    await h.settle()
    check((await h.panes()).length === 1, '只看这一屏')
    await h.page.keyboard.press(key('mod+\\'))
    await h.settle()
    await h.shot('split-pick')
    await h.page.keyboard.press('Enter')
    await h.settle()
    p = await h.panes()
    check(p.length === 2, `Ctrl+\\ 选一张并排：${JSON.stringify(p)}`)
    // 删掉露在副面板里的页 ⇒ 这一屏收掉
    const side = p.find((x) => x.pane === 'side')
    const name = side.title.includes('A 页') ? 'A 页' : 'B 页'
    const id = ids[name]
    const until = async (step, ready) => {
      try { await h.page.waitForFunction(ready, { id, name }) }
      catch (cause) {
        const recent = await h.page.evaluate(() => window.__qua.commandLog().slice(-4))
        throw new Error(`${step}（${name}，${id}），页签 ${await h.tabs()}，最近命令 ${recent}`, { cause })
      }
    }
    await h.invoke('core.block/delete', { blockId: id })
    await until('删除确认未就绪', () => document.activeElement?.classList.contains('confirm-ok'))
    await h.page.keyboard.press('Enter')
    await until('确认后副屏页未删除', ({ id, name }) => {
      const b = window.__qua.__editor.store.find(id)
      return (!b || b.props?._deletedAt) && document.querySelectorAll('.split-pane').length === 1 &&
        ![...document.querySelectorAll('.center-tab-title')].some(el => el.textContent === name)
    })
    p = await h.panes()
    check(p.length === 1 && !(await h.tabs()).includes(name), `删掉副面板里的页应连页签一起收掉：${JSON.stringify(p)} ${await h.tabs()}`)
    await h.page.keyboard.press(key('mod+z'))
    await until('撤销未恢复原页与页名', ({ id, name }) => {
      const b = window.__qua.__editor.store.find(id)
      return b?.props?._aliases?.[0] === name && !b.props._deletedAt
    })
    await h.page.keyboard.press(key('mod+Shift+T'))
    await until('最近关闭未打开原页', ({ id, name }) =>
      window.__qua.__editor.doc.roots[0]?.id === id &&
      document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === name)
    check((await h.tabs()).includes(name), `撤销删除后可从最近关闭找回，名字不变：${await h.tabs()}`)
  })

later('撤销后立即重开不能误取更早关闭的页', async (h) => {
    await h.make(['更早关闭'])
    await h.invoke('core.tab/close')
    await h.make(['留在屏幕', '邻页'])
    await h.invoke('core.tab/close')
    const title = '刚刚删除'
    const id = (await h.make([title]))[title]
    await h.invoke('core.block/delete', { blockId: id })
    await h.page.waitForFunction(() => document.activeElement?.classList.contains('confirm-ok'))
    await h.page.keyboard.press('Enter')
    await h.page.waitForFunction(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === '邻页')
    check(!(await h.tabs()).includes(title), '删除当前页后由邻页接替')
    // 同一轮发出，确保第二个命令早于异步撤销回执。
    await h.page.evaluate(() => {
      const q = window.__qua
      if (!q.invoke('core.history/undo')?.handled || !q.invoke('core.tab/reopen-closed')?.handled) throw new Error('撤销或重开未处理')
    })
    await h.page.waitForFunction(({ id, title }) => {
      const b = window.__qua.__editor.store.find(id)
      const active = document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent
      return b && !b.props?._deletedAt && (active === title || active === '更早关闭')
    }, { id, title })
    check(await h.current() === title && await h.page.evaluate(id => window.__qua.__editor.doc.roots[0]?.id === id, id),
      `连续撤销重开应回到刚删除的页，当前页签 ${await h.tabs()}`)
    await h.page.keyboard.press(key('mod+Shift+T'))
    await h.page.waitForFunction(() => document.querySelector('.center-tab[data-active="1"] .center-tab-title')?.textContent === '更早关闭')
    check((await h.tabs()).includes(title), '第二次重开才能取出更早关闭的页')
  })

later('长页窗口化与滚动', async (h) => {
    const id = await h.page.evaluate(() => {
      const q = window.__qua
      q.quiet(true)
      q.invoke('core.tab/new')
      q.invoke('core.page/create', { name: '长页' })
      const root = q.__editor.doc.roots[0]
      const text = Array.from({ length: 1500 }, (_, i) => `- 第 ${i} 行`).join('\n')
      q.focusBlock(root.children[0].id, 0)
      const dt = new DataTransfer()
      dt.setData('text/plain', text)
      q.__editor.container.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      return root.id
    })
    await h.settle(900)
    await h.make(['短页'])
    await h.invoke('core.split/place', { tabId: await h.tabId('长页'), side: 'right' })
    await h.settle(500)
    const total = await h.page.evaluate((x) => window.__qua.__editor.store.find(x).children.length, id)
    const count = () => h.page.evaluate(() => document.querySelectorAll('.split-pane:not([data-pane="main"]) .blk').length)
    const first = await count()
    check(total >= 1400 && first < 300, `长页在副面板里只挂可见行：共 ${total} 行，挂了 ${first}`)
    await h.page.evaluate(() => { document.querySelector('.split-scroll').scrollTop = 20000 })
    const mid = await (await h.page.waitForFunction(() => {
      const s = document.querySelector('.split-scroll')
      const r = s.getBoundingClientRect()
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.blk[data-block-id]')
      return el?.querySelector('.tx')?.textContent ?? null
    }, null, { polling: 50 })).jsonValue()
    check(/第 [2-9]\d\d 行/.test(mid ?? ''), `滚下去应有真实内容：${mid}`)
    check((await count()) < 300, `滚动后仍只挂窗口内的行：${await count()}`)
    // 位置跟着页签：收起再切回来
    // 比「顶上是哪一行」：两边栏宽不同，像素位置本来就不该相等
    const topLine = (sel) => h.page.evaluate((s) => {
      const box = document.querySelector(s).getBoundingClientRect()
      const row = [...document.querySelectorAll(`${s} .blk`)].find((x) => x.getBoundingClientRect().bottom > box.top + 2)
      return Number(/第 (\d+) 行/.exec(row?.querySelector('.tx')?.textContent ?? '')?.[1] ?? -1)
    }, sel)
    const top = await topLine('.split-scroll')
    await h.invoke('core.split/focus-next')
    const longTab = await h.tabId('长页')
    await h.page.locator(`.center-tab[data-tab-id="${longTab}"]`).click()
    await h.invoke('core.split/close')
    await h.settle()
    await h.page.locator(`.center-tab[data-tab-id="${longTab}"]`).click()
    await h.settle(500)
    const mainTop = await topLine('#scroll')
    check(top > 100 && Math.abs(mainTop - top) <= 1, `副面板读到哪一行应带回主面板：第 ${top} 行 → 第 ${mainTop} 行`)
  })
later('副面板的路径住抬头', async (h) => {
  const ids = await h.make(['甲页', '乙页'])
  const child = await h.child(ids['甲页'], 0)
  await h.invoke('core.block/focus-block', { blockId: child, newTab: true })
  await h.settle()
  // 先让乙页当主屏，带路径的那张才会落进副面板
  const tab = await h.page.evaluate(() => document.querySelector('.center-tab[data-active="1"]').dataset.tabId)
  await h.page.locator(`.center-tab[data-tab-id="${await h.tabId('乙页')}"]`).click()
  await h.settle()
  await h.invoke('core.split/place', { tabId: tab, side: 'right' })
  await h.settle()
  const state = () => h.page.evaluate(() => {
    const px = (el) => Math.round(Number.parseFloat(getComputedStyle(el).fontSize) * el.currentCSSZoom * 100) / 100
    const box = (el) => el.getBoundingClientRect()
    const head = document.querySelector('.split-head')
    const crumbs = [...head.querySelectorAll('.crumb')]
    return {
      labels: crumbs.map((x) => x.textContent).join('/'),
      px: crumbs[0] ? px(crumbs[0]) : null,
      inHead: crumbs.every((x) => box(x).top >= box(head).top - 1 && box(x).bottom <= box(head).bottom + 1),
      left: crumbs[0] ? Math.abs(box(crumbs[0]).left - box(document.querySelector('.split-doc')).left) : null,
      inText: document.querySelectorAll('.split-doc .dock-window-editor .blk-context').length,
      titled: [...head.querySelectorAll('*')].some((x) => !x.matches('.crumb-sr') && x.children.length === 0 && x.textContent.includes('甲页-0')),
    }
  })
  let s = await state()
  check(s.labels === '甲页' && s.inHead && s.inText === 0 && !s.titled, `路径应在抬头、正文里不重复、不占标题：${JSON.stringify(s)}`)
  check(s.left !== null && s.left < 12, `路径左缘应与正文栏对齐：${JSON.stringify(s)}`)
  await h.shot('split-crumbs')
  await h.page.evaluate(() => {
    document.documentElement.style.setProperty('--qua-page-zoom', '1.25')
    document.documentElement.style.setProperty('--qua-page-zoom-inv', '0.8')
  })
  const zoomed = await state()
  check(s.px === 13 && Math.abs(zoomed.px - 10.4) < 0.1, `页面缩放应被抵消：${s.px} → ${zoomed.px}`)
  await h.page.evaluate(() => {
    document.documentElement.style.removeProperty('--qua-page-zoom')
    document.documentElement.style.removeProperty('--qua-page-zoom-inv')
  })
  await h.page.locator('.split-head .crumb').first().click()
  await h.settle()
  let p = await h.panes()
  check(p.length === 2 && has(p, '甲页')?.pane === 'side' && has(p, '乙页')?.pane === 'main', `点路径应只在这一屏里走：${JSON.stringify(p)}`)
  await h.page.locator('.split-doc .blk .tx', { hasText: '甲页-2' }).click()
  await h.settle()
  s = await state()
  check(s.labels === '甲页', `路径应跟着光标：${JSON.stringify(s)}`)
  // 窄窗：左槽展开时副面板可能只剩约 240px，路径仍须完整可见并贴正文栏
  await h.page.setViewportSize({ width: 900, height: 820 })
  await h.settle()
  s = await state()
  check(s.labels === '甲页' && s.left !== null && s.left < 12, `窄窗路径左缘应与正文栏对齐：${JSON.stringify(s)}`)
})
later('抬头那排按钮跟着聚焦走', async (h) => {
  await h.make(['甲页', '乙页'])
  await h.invoke('core.split/place', { tabId: await h.tabId('甲页'), side: 'right' })
  await h.settle()
  const where = () => h.page.evaluate(() => ['#topbar-pins', '#center-filter'].map((s) => (document.querySelector(s).closest('.split-head') ? 'side' : document.querySelector(s).closest('#center-head') ? 'main' : 'lost')).join())
  check((await where()) === 'side,side', `聚焦副屏时应在副屏：${await where()}`)
  check(await h.page.evaluate(() => {
    const c = document.querySelector('#crumbs-trail .crumb')
    return c !== null && Math.abs(c.getBoundingClientRect().left - document.querySelector('#editor').getBoundingClientRect().left) < 12
  }), '按钮搬走后主屏路径仍应靠左')
  await h.shot('split-tools-side')
  // 筛选只作用在聚焦的那一屏
  const rows = (sel) => h.page.evaluate((s) => document.querySelectorAll(`${s} .blk`).length, sel)
  const before = [await rows('.split-doc .dock-window-editor'), await rows('#editor')]
  await h.page.locator('#center-filter').click()
  await h.settle()
  check(await h.page.evaluate(() => document.querySelector('.filterpop') !== null), '副屏上点筛选应打开面板')
  await h.shot('split-tools-filter')
  await h.page.locator('.filterpop .quick-filter-pages .quick-filter-chip').first().click({ modifiers: ['Shift'] })
  await h.settle()
  const after = [await rows('.split-doc .dock-window-editor'), await rows('#editor')]
  check(after[0] < before[0] && after[1] === before[1], `筛选只应藏掉副屏的行：${before} → ${after}`)
  await h.page.keyboard.press('Escape')
  await h.settle()
  await h.page.locator('#editor .tx', { hasText: '乙页-1' }).click()
  await h.settle()
  check((await where()) === 'main,main', `聚焦主屏时应回主屏：${await where()}`)
  check(await h.page.evaluate(() => document.querySelector('#center-head').lastElementChild.matches('.split-main-close')), '关闭钮仍在主屏抬头最右')
  await h.shot('split-tools-main')
  await h.invoke('core.split/focus-next')
  await h.settle()
  check((await where()) === 'side,side', `点回副屏应再跟过去：${await where()}`)
  await h.invoke('core.split/close')
  await h.settle()
  check((await where()) === 'main,main', `收起那一屏后按钮不能丢：${await where()}`)
})
later('钉住页签在副面板里后退不改原页签', async (h) => {
    const ids = await h.make(['钉页', '别页'])
    await h.settle()
    const tabId = await h.tabId('钉页')
    await h.invoke('core.split/place', { tabId, side: 'right' })
    await h.settle()
    const child = await h.child(ids['钉页'], 2)
    await h.invoke('core.block/focus-block', { blockId: child })
    await h.settle()
    let p = await h.panes()
    check(has(p, '钉页-2')?.pane === 'side', `前置：副面板应导航到子块：${JSON.stringify(p)}`)
    await h.invoke('core.tab/toggle-pin', { tabId })
    await h.settle()
    const tabsOf = () => h.page.evaluate(() => [...document.querySelectorAll('.center-tab')].map((x) => ({
      id: x.dataset.tabId ?? '', pinned: x.dataset.pinned === '1',
    })))
    const before = await tabsOf()
    check(before.some((x) => x.id === tabId && x.pinned), `前置：副面板页签应已钉住：${JSON.stringify(before)}`)
    await h.page.locator('.split-pane:not([data-pane="main"]) .split-head button[aria-label^="后退"]').click()
    await h.settle()
    const after = await tabsOf()
    const added = after.filter((x) => !before.some((y) => y.id === x.id))
    check(after.length === before.length + 1 && added.length === 1 && !added[0].pinned, `后退应另开未钉住页签：${JSON.stringify({ before, after })}`)
    check(after.some((x) => x.id === tabId && x.pinned), '原钉住页签必须保持钉住')
    p = await h.panes()
    check(has(p, '钉页') !== undefined && has(p, '钉页-2') === undefined, `副面板应显示历史落点而不是改钉住页签：${JSON.stringify(p)}`)
    await h.page.locator(`.center-tab[data-tab-id="${tabId}"]`).click()
    await h.settle()
    p = await h.panes()
    check(has(p, '钉页-2')?.pane === 'side', `钉住页签自己的内容应原样保留：${JSON.stringify(p)}`)
})

const total = queue.length
await drain()
await browser?.close()
server?.close()
console.log(failed ? `${failed} 条失败` : `分屏探针全部通过（${total} 组）`)
process.exitCode = failed ? 1 : 0
