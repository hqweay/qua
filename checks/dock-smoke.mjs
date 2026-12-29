/**
 * `pnpm check:dock` ——三槽与排版形状的**布局断言**的 A 系列 ＋ 宽度口径）。
 *
 * 为什么单独一个文件（而不是塞进 smoke）：这里全部是**量尺寸**的断言（getBoundingClientRect /
 * getComputedStyle / 改视口），与 smoke 的「敲字／按键／交互」是两类测试；混在一起会让
 * 一次视口变更波及后面所有用例。
 *
 * ⚠️ **只断言能测的**：A5／A6／A9／A10／A11 依赖「视图块系统 / 布局型块 / 编辑态 / 深度上限 /
 * minW 类型声明」——这些在当前实现里**还不存在**，本文件把它们显式标成 SKIP 并写明理由，
 * 不假装通过（宁可少一条绿，不要一条假绿）。
 */
import { assert, freshPage, launch, openPage, resolveBase } from '../scripts/harness.mjs'

const ONLY = process.env.QUA_SMOKE_ONLY ?? ''
const results = []
async function check(name, fn) {
  // 调试过滤：只跑名字含 QUA_SMOKE_ONLY 子串的用例（不设 ＝ 全跑；批次编排不受影响）。
  // 与 checks/smoke.mjs 同一口径：改一条几何断言时点射那一条，不必起整份 check:dock。
  if (ONLY && !name.includes(ONLY)) return
  try {
    const msg = await fn()
    results.push({ name, ok: true, msg: msg ?? '' })
  } catch (e) {
    results.push({ name, ok: false, msg: e?.message ?? String(e) })
  }
}
function skip(name, why) {
  results.push({ name, ok: true, skip: true, msg: `SKIP —— ${why}` })
}

const { base, mode, server } = await resolveBase()
const browser = await launch()
console.log(`\n布局断言：${base}（${mode}）\n`)

/* ---------------------------------------------------------------- 工具 */

/** 三槽的实测矩形（px） */
/** ⚠️ 这个函数会被 `page.evaluate(dockBox)` 序列化后**在页面里跑**，所以不能引用外部变量 */
const dockBox = () =>
  ['left', 'center', 'right'].reduce((acc, side) => {
    const el = document.getElementById(`dock-${side}`)
    if (!el) return acc
    const r = el.getBoundingClientRect()
    acc[side] = { x: r.x, w: r.width, visible: getComputedStyle(el).visibility !== 'hidden' }
    return acc
  }, {})

const setOpen = (page, left, right) =>
  page.evaluate(
    (s) => {
      document.body.dataset.dockLeft = s.left ? 'open' : 'closed'
      document.body.dataset.dockRight = s.right ? 'open' : 'closed'
    },
    { left, right },
  )

/** 打开一页并等排版稳定 */
async function openFirstPage(page) {
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(200)
}

/** 日记流至少要两段真实日期：首屏按视口只装今天时，写昨天再回今日并滚到底补出更早的天。 */
async function ensureTwoFeedDays(page, text = '昨天的一行，用来凑出第二个日期段') {
  const countDays = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll('#editor > .sec')].filter((s) =>
          s.querySelector(':scope > .blk[data-depth="0"][data-role~="journal"]'),
        ).length,
    )
  if ((await countDays()) >= 2) return
  const y = await page.evaluate(() => {
    const d = new Date()
    d.setDate(d.getDate() - 1)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  })
  await page.evaluate((d) => window.__qua.invoke('core.journal/today', { date: d }), y)
  await page.waitForTimeout(250)
  await page.evaluate(() => window.__qua.focus())
  await page.keyboard.type(text)
  await page.waitForTimeout(250)
  await page.evaluate(() => window.__qua.invoke('core.journal/today', {}))
  await page.waitForTimeout(350)
  for (let i = 0; i < 4 && (await countDays()) < 2; i++) {
    await page.evaluate(() => {
      const s = document.getElementById('scroll')
      s.scrollTop = s.scrollHeight
    })
    await page.waitForTimeout(300)
  }
}

/* ---------------------------------------------------------------- A13 */

await check('A13 左右槽是对称实例：同一容器类型、同一 class 前缀，差异只在 data-dock', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  /**
   * ⚠️ A13 的口径是「**两栏是对称实例**」，不是「两栏内容一样」。
   * 槽里装的是**块**，左右槽装的块本来就不同（左＝今日，右＝反链）
   *   ⇒ 比「内部标签序列」会把**内容差异**误判成**结构不对称**。
   *    正确的判据是：**槽自身的骨架**（tag / class / data-dock / 直接子元素结构）一致，
   *    差异只在 `data-dock` 与槽里的内容。
   */
  const shape = await page.evaluate(() => {
    const pick = (id) => {
      const el = document.getElementById(id)
      const stack = el.querySelector(':scope > .dock-stack')
      return {
        tag: el.tagName,
        classes: [...el.classList].sort().join(' '),
        dock: el.dataset.dock,
        // 直接子元素的骨架（不递归进块内容）
        children: [...el.children].map((c) => `${c.tagName}.${[...c.classList].sort().join('.')}`).join(' | '),
        stackClasses: stack ? [...stack.classList].sort().join(' ') : '(none)',
      }
    }
    const chrome = {
      leftHeadToggle: Boolean(document.querySelector('#dock-left-head #dock-left-collapse')),
      rightHeadToggle: Boolean(document.querySelector('#dock-right-head #dock-right-collapse')),
      rightToolsToggle: Boolean(document.querySelector('#topbar-right-tools #dock-right-collapse')),
      leftHeadHasTools: Boolean(document.querySelector('#dock-left-head #topbar-left-tools')),
    }
    return { left: pick('dock-left'), right: pick('dock-right'), chrome }
  })
  assert(shape.left.tag === shape.right.tag, `左右槽标签应一致：${shape.left.tag} vs ${shape.right.tag}`)
  assert(shape.left.classes === shape.right.classes, `左右槽 class 应一致：${shape.left.classes} vs ${shape.right.classes}`)
  assert(shape.left.dock === 'left' && shape.right.dock === 'right', `差异应只在 data-dock：${JSON.stringify(shape)}`)
  assert(shape.left.children === shape.right.children, `槽骨架应一致：\n  ${shape.left.children}\n  ${shape.right.children}`)
  assert(
    shape.chrome.leftHeadToggle && shape.chrome.leftHeadHasTools && shape.chrome.rightToolsToggle && !shape.chrome.rightHeadToggle,
    `顶栏两端各管一只槽开关（左在左格、右在右端工具组，右格只留窗控安全区）：${JSON.stringify(shape.chrome)}`,
  )
  await ctx.close()
  return `同构 ${shape.left.tag}.${shape.left.classes}｜子元素 ${shape.left.children}（data-dock 分别 left/right；槽内块不同属内容差异）；顶栏开关位置已按当前三段口径核对`
})

/* ---------------------------------------------------------------- A14 */

await check('A14 非压缩区间：开关一槽，另一槽宽度不变；中心槽吃掉差值', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  const before = await page.evaluate(dockBox)
  assert(before.left.visible && before.right.visible, `默认两槽应都开：${JSON.stringify(before)}`)

  // 关右槽 ⇒ 左槽宽不变、中心槽变宽
  await setOpen(page, true, false)
  await page.waitForTimeout(120)
  const noRight = await page.evaluate(dockBox)
  assert(Math.abs(noRight.left.w - before.left.w) <= 1, `关右槽不该改变左槽宽：${before.left.w} → ${noRight.left.w}`)
  assert(noRight.center.w > before.center.w, `关右槽后中心槽应变宽：${before.center.w} → ${noRight.center.w}`)

  // 关左槽 ⇒ 右槽宽不变
  await setOpen(page, false, true)
  await page.waitForTimeout(120)
  const noLeft = await page.evaluate(dockBox)
  assert(Math.abs(noLeft.right.w - before.right.w) <= 1, `关左槽不该改变右槽宽：${before.right.w} → ${noLeft.right.w}`)
  await ctx.close()
  return `左 ${before.left.w}→${noRight.left.w}（关右）/ 右 ${before.right.w}→${noLeft.right.w}（关左），中心 ${before.center.w}→${noRight.center.w}`
})

/* ---------------------------------------------------------------- A15 */

await check('A15 宽度手柄：拖动改宽并落盘、clamp 保证中心槽可用；双击恢复默认；关闭/压缩区间不给手柄', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))

  const read = () =>
    page.evaluate(() => {
      const w = (side) => document.getElementById(`dock-${side}`).getBoundingClientRect().width
      const display = (side) => getComputedStyle(document.querySelector(`#dock-${side} .dock-resize`)).display
      return {
        widths: { left: w('left'), center: w('center'), right: w('right') },
        handles: { left: display('left'), right: display('right') },
        dock: window.__qua.snapshot().dock,
        inner: window.innerWidth,
        over: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }
    })

  const still = () => page.waitForFunction(() => !document.querySelector('.dock[data-moving]') && !document.querySelector('#dock-left-head[data-moving]'))

  /** 用真鼠标从手柄中点拖 dx（左槽向右为正；右槽向左为正） */
  const drag = async (side, dx) => {
    const box = await page.locator(`#dock-${side} .dock-resize`).boundingBox()
    assert(box, `${side} 槽手柄应有可拖区域`)
    const x = box.x + box.width / 2
    const y = box.y + Math.min(120, box.height / 2)
    await page.mouse.move(x, y)
    const hit = await page.evaluate(({ x, y, side }) => document.elementFromPoint(x, y)?.closest('.dock-resize')?.dataset.resizeSide === side, { x, y, side })
    assert(hit, '宽度手柄中心必须真能收到鼠标')
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(120)
  }

  /**
   * token 里的默认槽宽：**从 CSS 读，不写死在断言里**。
   *
   * 早先这里直接写 `236` / `320`，于是「改默认宽度」这种纯外观调整会把门禁打红，
   * 而红的是断言本身（它测的是「等于我记住的那个数」），不是行为。
   * 现在它测的是「双击 == 交回 token 默认」这条真性质。
   */
  const tokenDefault = (side) =>
    page.evaluate(
      (s) => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--ui-dock-w-${s}`)),
      side,
    )
  const defLeft = await tokenDefault('left')
  const defRight = await tokenDefault('right')

  const start = await read()
  assert(start.dock.left.width === null && Math.abs(start.widths.left - defLeft) <= 1, `初始应是 token 默认宽（${defLeft}）：${JSON.stringify(start)}`)
  assert(start.handles.left !== 'none' && start.handles.right !== 'none', `开着的槽应显示手柄：${JSON.stringify(start.handles)}`)

  // 左槽向右拖 120：宽度跟着变、写进 prefs、中心槽仍有可用空间
  await drag('left', 120)
  const wide = await read()
  assert(Math.abs(wide.widths.left - (start.widths.left + 120)) <= 2, `左槽应跟着拖宽：${start.widths.left} → ${wide.widths.left}`)
  assert(wide.dock.left.width === Math.round(wide.widths.left), `prefs 里应写入实测宽度：${JSON.stringify(wide.dock.left)}`)
  assert(wide.widths.center >= 480, `中心槽不该被挤到 480 以下：${wide.widths.center}`)
  assert(!wide.over, `拖宽不该横向溢出：${JSON.stringify(wide.widths)}`)

  // 关掉再打开：宽度从 prefs 写回（冷启动 / 切槽走的是同一条 applyChrome）
  await page.evaluate(() => window.__qua.invoke('core.dock/toggle-left'))
  await still()
  const hidden = await read()
  assert(hidden.widths.left <= 0.5, `关掉的左槽应把列宽收成 0：${hidden.widths.left}`)
  await page.evaluate(() => window.__qua.invoke('core.dock/toggle-left'))
  await still()
  const reopened = await read()
  assert(
    Math.abs(reopened.widths.left - wide.widths.left) <= 1 && reopened.dock.left.width === wide.dock.left.width,
    `重新打开应从 prefs 写回宽度：${JSON.stringify(reopened.dock.left)} / ${reopened.widths.left}`,
  )

  // 真正冷启动，验证不是只有运行内 prefs。
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(window.__qua))
  await still()
  const persisted = await read()
  assert(persisted.dock.left.width === wide.dock.left.width && Math.abs(persisted.widths.left-wide.widths.left)<=1, 'reload 应从持久化 prefs 恢复实际槽宽')

  // 拖到远超上限：宽度停在 clamp（视口 − 另一侧 − 中心保底）上，中心槽仍在
  await drag('left', 2000)
  const capped = await read()
  const max = capped.inner - start.widths.right - 480
  assert(Math.abs(capped.widths.left - max) <= 2, `宽度应被 clamp 到 ${max}：${capped.widths.left}`)
  assert(capped.widths.center >= 480 - 1 && !capped.over, `clamp 后中心槽仍应可用：${JSON.stringify(capped.widths)}`)

  // 双击手柄 ⇒ 交回 token 默认
  await page.locator('#dock-left .dock-resize').dblclick()
  await page.waitForTimeout(120)
  const reset = await read()
  assert(reset.dock.left.width === null, `双击后 prefs.width 应为 null：${JSON.stringify(reset.dock.left)}`)
  assert(Math.abs(reset.widths.left - defLeft) <= 1, `双击后应回到默认宽 ${defLeft}：${reset.widths.left}`)

  // 右槽：向左拖 100 ⇒ 变宽（左右手柄方向相反）
  const rightBefore = reset.widths.right
  await drag('right', -100)
  const rightAfter = await read()
  assert(Math.abs(rightAfter.widths.right - (rightBefore + 100)) <= 2, `右槽应向左拖变宽：${rightBefore} → ${rightAfter.widths.right}`)
  assert(rightAfter.dock.right.width === Math.round(rightAfter.widths.right), `右槽宽度应落盘：${JSON.stringify(rightAfter.dock.right)}`)
  await page.locator('#dock-right .dock-resize').dblclick()
  await page.waitForTimeout(120)
  const rightReset = await read()
  assert(rightReset.dock.right.width === null && Math.abs(rightReset.widths.right - defRight) <= 1, `右槽双击恢复默认 ${defRight}：${JSON.stringify(rightReset.dock.right)} / ${rightReset.widths.right}`)

  // 关闭的槽不可拖（手柄不可见）
  await setOpen(page, true, false)
  await page.waitForTimeout(120)
  const closed = await read()
  assert(closed.handles.right === 'none', `关掉的右槽不该露出手柄：${JSON.stringify(closed.handles)}`)
  await setOpen(page, true, true)

  // 窄窗（< 840）：覆盖式侧槽按当前 token 宽度，中心铺满，手柄收起、不横向溢出
  await page.setViewportSize({ width: 800, height: 900 })
  await page.waitForTimeout(120)
  const compact = await read()
  assert(compact.handles.left === 'none' && compact.handles.right === 'none', `压缩区间应收起手柄：${JSON.stringify(compact.handles)}`)
  assert(Math.abs(compact.widths.left - defLeft) <= 1 && Math.abs(compact.widths.right - defRight) <= 1 && Math.abs(compact.widths.center - compact.inner) <= 1, `覆盖区间两侧保持 token 默认宽、中心铺满：${JSON.stringify(compact.widths)}`)
  assert(!compact.over, `压缩区间不该横向溢出：${JSON.stringify(compact.widths)}`)

  await ctx.close()
  return `左 ${defLeft}→${Math.round(wide.widths.left)}（clamp ${max}）→双击 ${defLeft}；右 ${defRight}→${Math.round(rightAfter.widths.right)}；关闭/800px 均无手柄`
})

/* ---------------------------------------------------------------- A15b */

await check('A15b 槽宽度手柄的可见高亮齐平窗口顶边（跨过顶栏一行），命中区留在顶栏下方，顶栏按钮仍可点', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(120)

  const probe = () =>
    page.evaluate(() => {
      const out = {}
      for (const side of ['left', 'right']) {
        const el = document.querySelector(`#dock-${side} .dock-resize`)
        const r = el.getBoundingClientRect()
        const visual = getComputedStyle(el, '::before')
        const x = r.left + r.width / 2
        const btn = document.getElementById(`dock-${side}-collapse`)
        const br = btn.getBoundingClientRect()
        const topHit = document.elementFromPoint(x, 4)
        const btnHit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2)
        out[side] = {
          display: getComputedStyle(el).display,
          top: r.top,
          x,
          beforeTop: visual.top,
          beforeBottom: visual.bottom,
          beforeContent: visual.content,
          beforePointer: visual.pointerEvents,
          beforeBg: visual.backgroundColor,
          topHitInTopbar: !!topHit?.closest('#topbar'),
          topHitIsResize: !!topHit?.closest('.dock-resize'),
          btnHitOk: !!btnHit && (btnHit === btn || btn.contains(btnHit)),
        }
      }
      return out
    })

  const shape = await probe()
  for (const side of ['left', 'right']) {
    const g = shape[side]
    assert(g.display !== 'none', `${side} 槽开着手柄应可见：${JSON.stringify(g)}`)
    assert(Math.abs(g.top + Number.parseFloat(g.beforeTop)) <= 0.5, `${side} 槽高亮顶边应齐窗口顶边（0）：手柄 top ${g.top} + ::before top ${g.beforeTop}`)
    assert(Math.abs(Number.parseFloat(g.beforeBottom)) <= 0.5, `${side} 槽高亮底边应贴窗口底边：::before bottom ${g.beforeBottom}`)
    assert(g.beforeContent !== 'none' && g.beforeContent !== 'normal', `${side} 槽高亮应有可见载体：${JSON.stringify(g)}`)
    assert(g.beforePointer === 'none', `${side} 槽高亮不该接收指针事件：${g.beforePointer}`)
    assert(g.topHitInTopbar && !g.topHitIsResize, `${side} 槽顶栏交界的命中应归顶栏（拖窗/点击安全）：${JSON.stringify(g)}`)
    assert(g.btnHitOk, `${side} 槽顶栏按钮不该被手柄遮住：${JSON.stringify(g)}`)
  }

  // hover 与拖动都点亮可见高亮，并且与顶部齐平的是同一条
  for (const side of ['left', 'right']) {
    const g = shape[side]
    await page.mouse.move(g.x, g.top + 120)
    await page.waitForTimeout(40)
    const bg = await page.evaluate((s) => getComputedStyle(document.querySelector(`#dock-${s} .dock-resize`), '::before').backgroundColor, side)
    assert(bg !== g.beforeBg, `${side} 槽 hover 手柄时高亮应显形：${g.beforeBg} → ${bg}`)
    await page.mouse.move(720, 500)
  }

  const left = shape.left
  await page.mouse.move(left.x, left.top + 120)
  await page.mouse.down()
  const dragging = await page.evaluate(() => {
    const el = document.querySelector('#dock-left .dock-resize')
    return { active: document.body.dataset.dockResizing === '1', bg: getComputedStyle(el, '::before').backgroundColor }
  })
  await page.mouse.up()
  assert(dragging.active, '按下手柄应进入拖动态（body[data-dock-resizing]）')
  assert(dragging.bg !== left.beforeBg, `拖动期间高亮应保持显形：${left.beforeBg} → ${dragging.bg}`)

  // 真点击两侧顶栏槽开关，确认手柄的可见线没有挡住顶栏命中
  for (const side of ['left', 'right']) {
    const id = `dock-${side}-collapse`
    const prev = await page.evaluate((s) => document.body.dataset[`dock${s[0].toUpperCase()}${s.slice(1)}`], side)
    await page.click(`#${id}`)
    await page.waitForFunction(
      ([s, p]) => document.body.dataset[`dock${s[0].toUpperCase()}${s.slice(1)}`] !== p,
      [side, prev],
      { timeout: 2000 },
    )
    const closed = await page.evaluate((s) => document.body.dataset[`dock${s[0].toUpperCase()}${s.slice(1)}`], side)
    await page.click(`#${id}`)
    await page.waitForFunction(
      ([s, p]) => document.body.dataset[`dock${s[0].toUpperCase()}${s.slice(1)}`] !== p,
      [side, closed],
      { timeout: 2000 },
    )
  }

  await ctx.close()
  return `两侧高亮 ≤0..底边；hover/拖动显形；交界命中归顶栏；两侧槽开关真点击均可切换`
})

/* ---------------------------------------------------------------- A17 */

await check('A18 小卡按列均分、整排右缘与大卡对齐；高度固定 44px；大卡跨整行', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  // 默认左槽只剩 2 颗命令小卡（其余窗口级命令住顶栏入口条）；补 3 颗快捷卡回小卡排，
  // 保持这条几何用例仍量「5 张的换行/铺满/删减」。
  await page.evaluate(() => {
    const left = window.__qua.snapshot().dock.left.cards
    const taken = new Set(left.flatMap((e) => (typeof e === 'object' && e.cards ? e.cards : [e])))
    const ids = window.__qua.blocks().map((b) => b.id).filter((id) => !taken.has(`shortcut:${id}`)).slice(0, 3)
    for (const id of ids) window.__qua.invoke('core.dock/add-shortcut', { blockId: id })
  })
  await page.waitForTimeout(250)
  const m = await page.evaluate(() => {
    const stack = document.getElementById('dock-left-stack')
    const cs = getComputedStyle(stack)
    const sr = stack.getBoundingClientRect()
    const tiles = [...stack.querySelectorAll(':scope > .dock-tile')].map((el) => {
      const r = el.getBoundingClientRect()
      return { w: +r.width.toFixed(1), h: +r.height.toFixed(1), top: +r.top.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1) }
    })
    const card = [...stack.querySelectorAll(':scope > .dock-card')].find((el) => !el.hidden)
    const cr = card ? card.getBoundingClientRect() : null
    return {
      tiles,
      rightTiles: document.querySelectorAll('#dock-right-stack > .dock-tile').length,
      // 内容盒右缘按 `clientWidth` 算：栈常驻滚动条沟（`scrollbar-gutter: stable`），
      // 边框盒右缘比内容盒多出那条沟的宽
      stack: { left: +sr.left.toFixed(1), right: +sr.left.toFixed(1) + stack.clientWidth },
      padL: parseFloat(cs.paddingLeft),
      padR: parseFloat(cs.paddingRight),
      gap: parseFloat(cs.gap),
      card: cr ? { left: +cr.left.toFixed(1), right: +cr.right.toFixed(1), top: +cr.top.toFixed(1), width: +cr.width.toFixed(1) } : null,
    }
  })

  assert(m.tiles.length === 5, `默认左槽应有 5 张小卡，实际 ${m.tiles.length}`)
  assert(m.rightTiles === 0, `默认右槽不该有小卡，实际 ${m.rightTiles}`)

  /**
   * **判据（对齐，不是绝对宽度）**：小卡排成一整行时，**最后一格的右缘 ＝ 大卡的右缘
   * ＝ 内容区右缘**。A18 的口径是「贴**所在容器**的内容盒右缘」——槽这半条在这里，
   * 盘那半条（贴盘内容盒）在 A18t；盘的 body 换了容器，对齐基准跟着换。
   *
   * 为什么不再断言「固定 44px」：固定宽会留下一条 30px 的尾巴（224px 的内容区
   * 只放得下 4×44 ＋ 3×6 ＝ 194px），于是小卡右缘与大卡右缘差 30px —— 看起来像没摆正。
   * 现在列宽由网格均分，格子会在 40–56px 之间浮动，但**右缘永远对齐**。
   * 宽度只保留一个「不许被压成一条」的下限。
   */
  const contentRight = m.stack.right - m.padR
  const rowsAtDefault = [...new Set(m.tiles.map((t) => t.top))]
  assert(rowsAtDefault.length === 2, `默认 236 宽放不下 5 张，应换行：${JSON.stringify(rowsAtDefault)}`)
  const firstRowLast = m.tiles.filter((t) => t.top === rowsAtDefault[0]).at(-1)
  assert(Math.abs(firstRowLast.right - contentRight) <= 1, `首行最后一格应贴内容区右缘（不留尾巴）：${JSON.stringify({ firstRowLast, contentRight })}`)
  assert(Math.abs(m.card.right - contentRight) <= 1, `大卡右缘也应贴内容区右缘（两者必须对齐）：${JSON.stringify(m.card)}`)
  assert(Math.abs(firstRowLast.right - m.card.right) <= 1, `小卡与大卡的右缘必须对齐：${JSON.stringify({ tileRight: firstRowLast.right, cardRight: m.card.right })}`)

  for (const t of m.tiles) {
    assert(t.h === 44, `小卡高度仍固定 44px（一排要一样高）：${JSON.stringify(t)}`)
    // 宽度均分后不许被压成一条（槽很窄时列会缩，但不该小于可点的下限）
    assert(t.w >= 36, `小卡宽度不该被压到不可点：${JSON.stringify(t)}`)
  }

  assert(m.card.top >= m.tiles[0].top + 44, `大卡应换到小卡下一行：${JSON.stringify(m)}`)
  assert(Math.abs(m.card.width - (m.stack.right - m.stack.left - m.padL - m.padR)) <= 1, `大卡应跨整行：${JSON.stringify(m)}`)

  /** 设槽宽 → 等 ResizeObserver 重算列数 → 量一次几何 */
  const tileLayout = async (width) => {
    await page.evaluate((w) => document.getElementById('app').style.setProperty('--dock-left-w', `${w}px`), width)
    await page.waitForTimeout(150)
    return page.evaluate(() => {
      const stack = document.getElementById('dock-left-stack')
      const cs = getComputedStyle(stack)
      const sr = stack.getBoundingClientRect()
      const tiles = [...stack.querySelectorAll(':scope > .dock-tile')].map((el) => {
        const r = el.getBoundingClientRect()
        return { w: +r.width.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), top: +r.top.toFixed(1) }
      })
      return {
        tiles,
        cols: Number(cs.getPropertyValue('--dock-tile-cols')) || 0,
        contentLeft: sr.left + parseFloat(cs.paddingLeft),
        // 内容盒右缘按 `clientWidth`（＝边框盒减去常驻滚动条沟），不是边框盒右缘
        contentRight: sr.left + stack.clientWidth - parseFloat(cs.paddingRight),
      }
    })
  }
  const rowsOf = (layout) => {
    const rows = new Map()
    for (const t of layout.tiles) rows.set(t.top, [...(rows.get(t.top) ?? []), t])
    return [...rows.values()]
  }
  /** 同一槽里格宽必须一致（换行不拉伸）；满行（除末行外）必须贴右缘；缝必须恒等 */
  const assertRows = (layout, label, expectRows) => {
    const rows = rowsOf(layout)
    if (expectRows !== undefined) assert(rows.length === expectRows, `${label}：应排 ${expectRows} 行，实际 ${rows.length}`)
    const widths = new Set(layout.tiles.map((t) => t.w))
    assert(widths.size === 1, `${label}：小卡格宽必须一致（换行不拉伸）：${JSON.stringify([...widths])}`)
    for (const row of rows.slice(0, -1)) {
      assert(
        Math.abs(row[row.length - 1].right - layout.contentRight) <= 1,
        `${label}：满行应贴内容区右缘：${JSON.stringify({ row, contentRight: layout.contentRight })}`,
      )
    }
    assert(Math.abs(rows[0][0].left - layout.contentLeft) <= 0.5, `${label}：首格应贴内容区左缘`)
    for (const row of rows) {
      const gaps = row.slice(1).map((t, i) => +(t.left - row[i].right).toFixed(1))
      assert(new Set(gaps).size <= 1, `${label}：同一行相邻缝必须恒等：${JSON.stringify(gaps)}`)
    }
  }

  /**
   * **槽拖宽之后仍要铺满**：默认 236 恰好是「4 列」的宽度区间，只测它会漏掉
   * 「张数少于列数 ⇒ 多一条空轨」那种缝（实测 270 宽时有 5 列、小卡右缘差 53px）。
   * 列数由装配层算（min(放得下几列, 几张)），所以这里也要等它重算。
   */
  for (const width of [270, 320]) {
    const layout = await tileLayout(width)
    assert(layout.tiles.length === 5, `槽宽 ${width} 时仍应有 5 张小卡，实际 ${layout.tiles.length}`)
    assertRows(layout, `槽宽 ${width}`, 1)
    assert(layout.cols === 5, `槽宽 ${width} 时列数应等于张数：${JSON.stringify({ cols: layout.cols })}`)
    assert(
      Math.abs(layout.tiles[layout.tiles.length - 1].right - layout.contentRight) <= 1,
      `槽宽 ${width} 时最后一格小卡也要贴内容区右缘：${JSON.stringify(layout)}`,
    )
  }

  /**
   * **换行不拉伸**：槽窄到放不下 5 张时，末行只剩一张也不能被拉成整宽动作带
   * （曾是 flex 均分的毛病：180 宽时第 4 张变成 168px）。
   */
  const narrow = await tileLayout(180)
  const narrowRows = rowsOf(narrow)
  assert(narrowRows.length === 2, `槽宽 180 时 5 张小卡应换成两行：${JSON.stringify(narrowRows.length)}`)
  assertRows(narrow, '槽宽 180', 2)
  assert(
    narrow.tiles[narrow.tiles.length - 1].right < narrow.contentRight - 20,
    `换行后的末行小卡不许被拉宽：${JSON.stringify(narrow)}`,
  )

  /**
   * **删到 4 / 3 / 2 张仍要铺满**——这是「删一张就露缝」的原始现场：
   * 列数若还按「放得下几列」算（而不是 min(列, 张数)），3 张就会停在 3/4 处。
   * 走真实路径：点小卡的 ✕（`removeTile` ⇒ prefs ⇒ 重画 ⇒ 列数重算）。
   */
  for (const keep of [4, 3, 2]) {
    await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('#dock-left-stack > .dock-tile')]
      tiles[tiles.length - 1].querySelector('.dock-tile-x').click()
    })
    await page.waitForTimeout(150)
    for (const width of [236, 270]) {
      const layout = await tileLayout(width)
      assert(layout.tiles.length === keep, `删到 ${keep} 张后应剩 ${keep} 张小卡，实际 ${layout.tiles.length}`)
      assert(layout.cols === keep, `${keep} 张 @ ${width}：列数应等于张数：${JSON.stringify({ cols: layout.cols })}`)
      assertRows(layout, `${keep} 张 @ ${width}`, 1)
      assert(
        Math.abs(layout.tiles[layout.tiles.length - 1].right - layout.contentRight) <= 1,
        `${keep} 张 @ ${width}：应铺满整行：${JSON.stringify(layout)}`,
      )
    }
  }

  /** 只剩一张：N 张就是 N 等分——一张也是一整行的一格（不留缝、不封顶） */
  await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('#dock-left-stack > .dock-tile')]
    tiles[tiles.length - 1].querySelector('.dock-tile-x').click()
  })
  await page.waitForTimeout(150)
  const single = await tileLayout(270)
  assert(single.tiles.length === 1, `应只剩一张小卡，实际 ${single.tiles.length}`)
  assertRows(single, '单张 @ 270', 1)
  assert(
    Math.abs(single.tiles[0].right - single.contentRight) <= 1,
    `只剩一张也要铺满整行：${JSON.stringify(single)}`,
  )

  await page.evaluate(() => document.getElementById('app').style.removeProperty('--dock-left-w'))

  await ctx.close()
  return `左槽 5 张小卡均分（各 ${m.tiles[0].w}px）、首行右缘与大卡对齐（${firstRowLast.right}＝${m.card.right}）；高度 44px；右槽 0 张小卡；槽拖到 270/320 仍铺满；180 宽换行不拉伸；删到 4/3/2 张仍铺满；单张也铺满`
})

/* ---------------------------------------------------------------- A18t */

await check('A18t 收纳盘：盘内小卡贴**盘内容盒**右缘（A18 口径的所在容器）；收起高度与张数无关；展开态三颗按钮同列，折叠态箭头贴右', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  // 默认左槽只有 2 颗命令小卡；补 3 颗快捷卡回小卡排，保持本用例量「5 张进盘」的几何。
  await page.evaluate(() => {
    const left = window.__qua.snapshot().dock.left.cards
    const taken = new Set(left.flatMap((e) => (typeof e === 'object' && e.cards ? e.cards : [e])))
    const ids = window.__qua.blocks().map((b) => b.id).filter((id) => !taken.has(`shortcut:${id}`)).slice(0, 3)
    for (const id of ids) window.__qua.invoke('core.dock/add-shortcut', { blockId: id })
  })
  await page.waitForTimeout(250)

  /**
   * 建盘走真实路径：右键一颗小卡 →「收进新收纳盘」→ 盘头右键 →「把其余小卡收进来」。
   * 建完左槽顶层没有裸排小卡，4 张全在盘里。
   *
   * 演示库的左槽自带一只命名演示盘（种子 dock）；本用例的盘插在第一颗小卡原位
   * ＝ DOM 里第一只 `.dock-card` ⇒ 下文 `^="tray:"` 的 querySelector 首匹配恒是它。
   * 定位器按捕获到的 key 精确认，不与演示盘混淆。
   */
  await page.locator('#dock-left-stack > .dock-tile').first().click({ button: 'right' })
  await page.waitForTimeout(150)
  await page.locator('.layer .layer-item', { hasText: '收进新收纳盘' }).first().click()
  await page.waitForTimeout(150)
  const trayKey = await page.evaluate(
    () => document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]')?.dataset.cardId ?? '',
  )
  assert(trayKey !== '', '建盘后左槽应出现一只新盘卡（容器从内容里长出来）')
  const trayCard = page.locator(`#dock-left-stack > .dock-card[data-card-id="${trayKey}"]`)
  assert((await trayCard.count()) === 1, '建盘后左槽应有一只盘卡（容器从内容里长出来）')
  assert((await trayCard.getAttribute('data-quiet-head')) === '1', '未命名的盘静置闭嘴（成员摆在那里，计数不报第二遍）')
  await trayCard.locator('.dock-card-head').click({ button: 'right' })
  await page.waitForTimeout(150)
  await page.locator('.layer .layer-item', { hasText: '把其余小卡收进来' }).first().click()
  await page.waitForTimeout(200)

  const geo = await page.evaluate(() => {
    const card = document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]')
    const band = card.querySelector(':scope > .dock-card-body > .dock-tray-body')
    const cs = getComputedStyle(band)
    const br = band.getBoundingClientRect()
    const tiles = [...band.querySelectorAll(':scope > .dock-tile')].map((el) => {
      const r = el.getBoundingClientRect()
      return { w: +r.width.toFixed(1), h: +r.height.toFixed(1), top: +r.top.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1) }
    })
    const headBtn = (cardEl, action) => {
      const b = cardEl.querySelector(`:scope > .dock-card-head [data-dock-action="${action}"]`)
      if (!b) return null
      const r = b.getBoundingClientRect()
      return +(r.left + r.width / 2).toFixed(1)
    }
    return {
      tiles,
      cols: Number(cs.getPropertyValue('--dock-tile-cols')) || 0,
      bandLeft: +br.left.toFixed(1),
      bandRight: +br.right.toFixed(1),
      btns: {
        collapse: headBtn(card, 'collapse'),
        solo: headBtn(card, 'solo'),
        more: headBtn(card, 'more'),
      },
    }
  })
  assert(geo.tiles.length === 5, `一次收完后盘里应有 5 张小卡，实际 ${geo.tiles.length}`)
  // 236 宽的盘放得下 4 列，5 张会换行；末行按同样格宽留白，不许拉宽
  assert(geo.cols === 4, `盘内列数由容量决定（min(容量, 张数)）：${geo.cols}`)
  const rows = [...new Set(geo.tiles.map((t) => t.top))]
  assert(rows.length === 2, `盘内 5 张应换行：${JSON.stringify(rows)}`)
  const firstRowLast = geo.tiles.filter((t) => t.top === rows[0]).at(-1)
  assert(Math.abs(firstRowLast.right - geo.bandRight) <= 1, `盘内首行最后一格应贴内容盒右缘：${JSON.stringify({ firstRowLast, bandRight: geo.bandRight })}`)
  assert(Math.abs(geo.tiles[0].left - geo.bandLeft) <= 0.5, `盘内第一格应贴盘内容盒左缘：${JSON.stringify(geo)}`)
  for (const t of geo.tiles) assert(t.h === 44, `盘内小卡高度仍固定 44px：${JSON.stringify(t)}`)
  for (const top of rows) {
    const row = geo.tiles.filter((t) => t.top === top)
    const gaps = row.slice(1).map((t, i) => +(t.left - row[i].right).toFixed(1))
    if (gaps.length > 0) assert(new Set(gaps).size === 1, `盘内同一行相邻小卡的缝必须恒等：${JSON.stringify(gaps)}`)
  }

  /** 收起复用 collapsedCards（键 tray:<id>）：点盘头空白＝开合，只藏 body */
  const collapseTray = async () => {
    const wasCollapsed = await isCollapsed()
    await trayCard.locator('.dock-card-title').click()
    await page.waitForFunction(({ key, previous }) => {
      const tray = document.querySelector(`#dock-left-stack > .dock-card[data-card-id="${key}"]`)
      return tray && (tray.dataset.collapsed === '1') !== previous
    }, { key: trayKey, previous: wasCollapsed }, { timeout: 1500 })
    if (!wasCollapsed) await waitOpacity('collapse', 1)
  }
  const trayHeight = () =>
    page.evaluate(() => document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]').getBoundingClientRect().height)
  const isCollapsed = () =>
    page.evaluate(() => document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]').dataset.collapsed === '1')
  const moreOpacity = () =>
    page.evaluate(
      () =>
        Number(
          getComputedStyle(
            document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"] > .dock-card-head [data-dock-action="more"]'),
          ).opacity,
        ),
    )

  // 无头低优先级下 compositor 可能晚一帧启动 transition；等真实终态，不放松透明度/几何断言。
  const waitOpacity = (action, expected) => page.waitForFunction(({ key, action, expected }) => {
    const btn = document.querySelector(`#dock-left-stack > .dock-card[data-card-id="${key}"] > .dock-card-head [data-dock-action="${action}"]`)
    return btn && Number(getComputedStyle(btn).opacity) === expected
  }, { key: trayKey, action, expected }, { timeout: 1500 })
  // 展开态静置只剩名字：按钮淡出但占位；悬停进场，离开淡出。折叠只留展开箭头。
  await page.mouse.click(720, 400)
  await waitOpacity('more', 0)
  assert((await moreOpacity()) === 0, '静置时盘头按钮应淡出（名字留守，留白是标签不是死空间）')
  await trayCard.locator('.dock-card-head').hover()
  await waitOpacity('more', 1)
  assert((await moreOpacity()) === 1, '悬停这张卡应显形盘头按钮')
  await page.mouse.move(720, 400)
  await waitOpacity('more', 0)
  assert((await moreOpacity()) === 0, '离开应回到只剩名字')

  await collapseTray()
  assert(await isCollapsed(), '点盘头应收起这只盘')
  const foldedHead = await trayCard.evaluate(card => {
    const buttons = [...card.querySelectorAll(':scope > .dock-card-head > button')]
    return buttons.filter(e => getComputedStyle(e).display !== 'none').map(e => ({ action:e.dataset.dockAction, opacity:getComputedStyle(e).opacity, x:e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2 }))
  })
  assert(foldedHead.length === 1 && foldedHead[0].action === 'collapse' && foldedHead[0].opacity === '1' && Math.abs(foldedHead[0].x-geo.btns.more)<=1, '收起只留展开箭头、与展开态 More 同列：'+JSON.stringify(foldedHead))
  const h4 = await trayHeight()

  // 对照：一张普通卡收起后的高度——盘收起与「一张普通卡头」同构，不新增视觉词汇
  const cal = page.locator('#dock-left-stack > .dock-card[data-card-id="calendar"]')

  // 展开态三颗按钮同列，折叠态箭头贴右（A24 的列不变量）：收起／单卡／关闭的 x 逐一比对
  const calBtns = await page.evaluate(() => {
    const card = document.querySelector('#dock-left-stack > .dock-card[data-card-id="calendar"]')
    const cx = (action) => {
      const b = card.querySelector(`:scope > .dock-card-head [data-dock-action="${action}"]`)
      const r = b.getBoundingClientRect()
      return +(r.left + r.width / 2).toFixed(1)
    }
    return { collapse: cx('collapse'), solo: cx('solo'), more: cx('more') }
  })
  for (const k of ['collapse', 'solo', 'more']) {
    assert(Math.abs(geo.btns[k] - calBtns[k]) <= 1, `盘头 ${k} 按钮应与普通卡同列：${geo.btns[k]} vs ${calBtns[k]}`)
  }

  await cal.locator('.dock-card-head').first().click()
  await page.waitForTimeout(150)
  const calH = await cal.evaluate(el => el.getBoundingClientRect().height)
  assert(Math.abs(h4 - calH) <= 1, '收起的盘应与收起的普通卡同高：'+h4+' vs '+calH)

  // 高度与张数无关：把盘里的成员摘到只剩 1 张，再收起——同一颗头的高度不变
  await cal.locator('.dock-card-head').first().click()
  await page.waitForTimeout(120)
  await trayCard.locator('.dock-card-title').click()
  await page.waitForTimeout(150)
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => {
      const band = document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"] .dock-tray-body')
      band.querySelector(':scope > .dock-tile .dock-tile-x').click()
    })
    await page.waitForTimeout(120)
  }
  // 只数本用例那只盘的成员（左槽还有一只种子演示盘，跨盘的 querySelectorAll 会把它也数进去）
  const rest = await page.evaluate(
    (key) => document.querySelector(`#dock-left-stack > .dock-card[data-card-id="${key}"] .dock-tray-body`)
      ?.querySelectorAll(':scope > .dock-tile').length ?? 0,
    trayKey,
  )
  assert(rest === 1, `摘到只剩 1 张成员，实际 ${rest}`)
  await collapseTray()
  const h1 = await trayHeight()
  assert(Math.abs(h1 - h4) <= 0.5, `收起后高度应与张数无关：5 张 ${h4}px vs 1 张 ${h1}px`)

  await ctx.close()
  return `盘内 5 张换行、首行贴内容盒右缘（${firstRowLast.right}＝${geo.bandRight}）、列数 4、缝恒等；收起 ${h4}px（普通卡收起 ${calH}px、1 张时 ${h1}px，均同高）；三颗按钮同列`
})

/* ---------------------------------------------------------------- A18g */

await check('A18g 滚动条出现不改变槽的内容宽度与列数（常驻滚动条沟；经典滚动条平台）', async () => {
  /**
   * 判据：**同一槽宽下，「溢出／不溢出」两种状态的列数与格宽必须相同。**
   *
   * 列数由装配层用 `clientWidth` 算；经典滚动条一出现就吃掉 11px 内容盒宽度 ⇒
   * 容量掉一列 ⇒ 整排小卡重排，卡少一张滚动条消失又翻回来。这是一次真实的观感 bug
   * （加/删一张卡，一排小卡集体换位）。
   *
   * ⚠️ 必须用**会画滚动条**的浏览器：门禁默认带 `--hide-scrollbars`，
   * 那条沟恒为 0，断言会恒真（假绿）。所以这里自己起一只剥掉该开关的浏览器。
   */
  const sbBrowser = await launch({ ignoreDefaultArgs: ['--hide-scrollbars'] })
  // 视口够高 ⇒ 默认演示盘（快捷排＋收纳盘＋库／日历／归属树）不溢出：这是「滚动条没出现」那一面
  const { ctx, page } = await freshPage(sbBrowser, base, { viewport: { width: 1440, height: 1200 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => document.getElementById('app').style.setProperty('--dock-left-w', '236px'))
  await page.waitForTimeout(200)

  const read = () =>
    page.evaluate(() => {
      const stack = document.getElementById('dock-left-stack')
      const cs = getComputedStyle(stack)
      const tile = stack.querySelector(':scope > .dock-tile')
      return {
        offsetW: stack.offsetWidth,
        clientW: stack.clientWidth,
        gutterW: stack.offsetWidth - stack.clientWidth,
        cols: Number(cs.getPropertyValue('--dock-tile-cols')) || 0,
        tileW: tile ? +tile.getBoundingClientRect().width.toFixed(2) : 0,
        overflowing: stack.scrollHeight > stack.clientHeight,
      }
    })

  const tall = await read()
  assert(tall.gutterW > 0, `前置：这只浏览器应画经典滚动条（沟宽 > 0），实际 ${tall.gutterW}`)
  await page.setViewportSize({ width: 1440, height: 320 })
  await page.waitForTimeout(400)
  const short = await read()
  assert(short.overflowing !== tall.overflowing, `前置：两次测量的溢出状态必须不同：${JSON.stringify({ tall, short })}`)

  assert(short.clientW === tall.clientW, `内容宽度不该随滚动条出现而变：${tall.clientW} → ${short.clientW}`)
  assert(short.cols === tall.cols, `列数不该随滚动条出现而变（这正是「一排小卡集体换位」的来源）：${tall.cols} → ${short.cols}`)
  assert(Math.abs(short.tileW - tall.tileW) <= 0.5, `格宽不该随滚动条出现而变：${tall.tileW} → ${short.tileW}`)

  await ctx.close()
  await sbBrowser.close()
  return `沟 ${tall.gutterW}px 常驻：溢出前后 clientW ${tall.clientW}、列数 ${tall.cols}、格宽 ${tall.tileW}px 均不变`
})

/* ---------------------------------------------------------------- 保底 */

await check('中心槽保底 480：840 以上守住；840 以下解除且**无横向溢出**', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  const rows = []
  for (const w of [1440, 1100, 1036, 1000, 900, 840, 839, 800, 760, 720]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.waitForTimeout(80)
    const m = await page.evaluate(() => {
      // ⚠️ 这里在**页面上下文**里跑：不能调用 Node 侧的 `dockBox`，只能内联同样的量法
      const box = (side) => {
        const el = document.getElementById(`dock-${side}`)
        return el ? el.getBoundingClientRect().width : 0
      }
      return {
        left: { w: box('left') },
        center: { w: box('center') },
        right: { w: box('right') },
        over: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }
    })
    rows.push({ w, left: Math.round(m.left.w), center: Math.round(m.center.w), right: Math.round(m.right.w), over: m.over })
  }
  for (const r of rows) {
    assert(!r.over, `${r.w}px 宽不该横向溢出：${JSON.stringify(r)}`)
    if (r.w >= 840) assert(r.center >= 480, `${r.w}px 宽中心槽应保住 480：${r.center}`)
    assert(r.left >= 180 - 1 && r.right >= 180 - 1, `${r.w}px 宽侧槽应不低于 180：${JSON.stringify(r)}`)
  }
  await ctx.close()
  return rows.map((r) => `${r.w}:${r.left}/${r.center}/${r.right}`).join(' ')
})

/* ---------------------------------------------------------------- A1 */

await check('A1 正文与派生结果分别按同容器验证均匀间距，卡片间留白且不重叠', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  await page.evaluate(() => window.__qua.setVirtualize(false))
  const readMeasured = () => page.evaluate(() => {
    const pairs = (sections) => sections.flatMap(sec => {
      const rows = [...sec.querySelectorAll(':scope > .blk')]
      return rows.slice(1).flatMap((el, i) => rows[i].dataset.depth === el.dataset.depth
        ? [el.getBoundingClientRect().top - rows[i].getBoundingClientRect().bottom] : [])
    })
    const prose = [...document.querySelectorAll('#editor > .sec')]
    const derived = [...document.querySelectorAll('#editor :is(.mount-editor,.queryview-editor) > .sec')]
    const cards = derived.filter(q => q.getBoundingClientRect().height > 0)
    const spacing = cards.slice(1).flatMap((el,i) => cards[i].parentElement === el.parentElement
      ? [el.getBoundingClientRect().top - cards[i].getBoundingClientRect().bottom + parseFloat(getComputedStyle(cards[i], '::after').bottom)] : [])
    const frames = cards.map(el => {
      const cs=getComputedStyle(el,'::after')
      return { border:parseFloat(cs.borderTopWidth), gap:parseFloat(cs.bottom) }
    })
    return { prose:pairs(prose), derived:pairs(derived), spacing, frames, cardCount:cards.length }
  })
  const measured=await readMeasured()
  assert(measured.prose.length >= 3, '正文应有足够同层样本：'+JSON.stringify(measured))
  const uniform = v => v.every(n => n>=-0.1 && Math.abs(n-v[0])<=0.1)
  assert(uniform(measured.prose), '正文同一容器相邻块间距均匀且不重叠：'+JSON.stringify(measured.prose))
  assert(measured.cardCount >= 2 && measured.spacing.length > 0 && measured.spacing.every(n=>n>=1) && measured.frames.every(f=>f.border>=1&&f.gap>=1), '派生结果各卡片不重叠：'+JSON.stringify(measured))
  await page.locator('#editor .mount .mount-tabs button[data-tab="refs"]').click()
  await page.locator('#editor .mount .blk[data-depth="0"] > .blk-context .blk-context-cell').first().click()
  await page.waitForTimeout(250)
  const expanded=await readMeasured()
  assert(expanded.derived.length >= 2 && uniform(expanded.derived), '展开派生卡后内部相邻同层块间距均匀：'+JSON.stringify(expanded.derived))
  await ctx.close()
  return '正文'+measured.prose.length+'对同层间距一致，派生'+measured.cardCount+'张描边卡不重叠、展开后'+expanded.derived.length+'对同层间距均匀'
})

/* ---------------------------------------------------------------- A2 */

await check('A2 通用块样式 padding-block / margin 为 0（S2：豁免只有渲染器 inset）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  await page.evaluate(() => window.__qua.setVirtualize(false))
  /**
   * ⚠️ 口径：**通用块样式**里 `padding-block: 0; margin: 0`。
   *    「块的垂直留白只来自渲染器的 inset 与容器的 gap」。
   *
   *    ⚠️ 2026-10-20：**甲/乙/丙三皮肤整体删除**，内建只有一种样式
   *       ⇒ 原先「甲必须全 0、丙卡片允许 inset」的两段测量失去对象。
   *       现在的口径更简单也更严：**单一样式下所有块都该全零**（没有卡片渲染器了）。
   *
   *    ⚠️ 2026-11-26：**标题-正文气口**（页/日记根行的 `data-title-gap`）是本口径下
   *       第一个**渲染器 inset**：它是一条可点的命中面（点它＝在第一块之前建块），
   *       必须算进行高，所以只能住 `padding-bottom`（见 `styles/blocks.css` 那段论证）。
   *       正文豁免给它：仍要求 margin 为 0，其余正文块照旧全零；派生结果根/末行另有卡片 inset。
   */
  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#editor .blk')].map((el) => {
        const s = getComputedStyle(el)
        return {
          depth: el.dataset.depth,
          derived: el.parentElement?.parentElement?.matches('.mount-editor,.queryview-editor'),
          last: el.matches(':nth-last-child(1 of .blk)'),
          top: parseFloat(s.paddingTop), bottom:parseFloat(s.paddingBottom),
          inset:parseFloat(s.getPropertyValue('--result-inset')), gap:parseFloat(s.getPropertyValue('--result-gap')),
          titleExpected:parseFloat(s.getPropertyValue('--ui-gap-5')),
          titleGap: el.dataset.titleGap === '1',
          pad: parseFloat(s.paddingTop) + parseFloat(s.paddingBottom),
          mar: parseFloat(s.marginTop) + parseFloat(s.marginBottom),
        }
      }),
    )

  const all = await read()
  const regular = all.filter(x=>!x.derived)
  const derived = all.filter(x=>x.derived)
  const bad = regular.filter(x => x.mar > 0.5 || x.top>0.5 || Math.abs(x.bottom-(x.titleGap?x.titleExpected:0))>0.5)
  assert(regular.length >= 3 && regular.some(x=>x.titleGap), '正文应包含标题-正文气口和正文行')
  assert(bad.length === 0, '普通正文除根标题气口必须零垂直 padding/margin：'+JSON.stringify(bad))
  assert(derived.length > 0, '应验到派生结果卡片：'+JSON.stringify(all))
  const badInset = derived.filter(x=>!Number.isFinite(x.inset)||!Number.isFinite(x.gap)||x.mar>0.5||
    Math.abs(x.top-(x.depth==='0'?x.inset:0))>0.5 ||
    Math.abs(x.bottom-(x.last?x.inset+x.gap:0))>0.5)
  assert(badInset.length===0, '派生卡的 inset 只能位于根和末行、间距读同一token：'+JSON.stringify(badInset))

  await ctx.close()
  return '正文'+regular.length+'块零常规留白；派生'+derived.length+'块按根/末行的卡片 inset'
})

/* ---------------------------------------------------------------- A3 */

await check('A3 嵌套深度 ≥1 的块不带 border / box-shadow（层级不靠画框）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  const bad = await page.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll('#editor .blk')) {
      if (Number(el.dataset.depth) < 1) continue
      const s = getComputedStyle(el)
      const bw = parseFloat(s.borderTopWidth) + parseFloat(s.borderBottomWidth) + parseFloat(s.borderLeftWidth) + parseFloat(s.borderRightWidth)
      if (bw > 0.5 || s.boxShadow !== 'none') out.push({ depth: el.dataset.depth, bw, shadow: s.boxShadow })
    }
    return out
  })
  assert(bad.length === 0, `嵌套块不该有 border/shadow：${JSON.stringify(bad.slice(0, 4))}`)
  await ctx.close()
  return `深度 ≥1 的块全部无 border / 无 shadow`
})

/* ---------------------------------------------------------------- A7 */

await check('A7 正文行宽不超过 measure，且不窄于可读下限', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  const m = await page.evaluate(() => {
    const doc = document.getElementById('doc')
    const cs = getComputedStyle(document.documentElement)
    const measure = parseFloat(getComputedStyle(doc).width)
    const limit = parseFloat(cs.getPropertyValue('--ui-editor-w')) || 720
    const fs = parseFloat(getComputedStyle(doc).fontSize) || 16
    return { measure, limit, fs, docW: Math.round(doc.getBoundingClientRect().width) }
  })
  // 20em 的可读下限按**正文基准字号**算
  const minReadable = m.fs * 20
  assert(m.measure <= m.limit + 1, `正文宽 ${m.measure} 不应超过 measure ${m.limit}`)
  assert(m.measure >= Math.min(minReadable, 320), `正文不该窄到不可读（20em≈${Math.round(minReadable)}，实际 ${m.measure}）`)
  await ctx.close()
  return `正文栏 ${m.docW}px（measure 上限 ${m.limit}px，20em≈${Math.round(minReadable)}px）`
})

/* ---------------------------------------------------------------- A8 */

await check('A8 View 态没有缩放手柄；拖拽把手已并进块标，静止态不可见', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  const r = await page.evaluate(() => {
    const visible = (el) => {
      const s = getComputedStyle(el)
      return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01
    }
    return {
      resizes: document.querySelectorAll('#editor .resize, #editor [data-resize]').length,
      // D4：把手与块标合并 ⇒ 不再有独立的 `.handle` 槽位；判据改为「抓手图标静止不可见」
      grips: [...document.querySelectorAll('#editor .marker .grip')].filter(visible).length,
      gripTotal: document.querySelectorAll('#editor .marker .grip').length,
      // 编辑器失焦 = View 态
      focusInEditor: document.getElementById('editor').contains(document.activeElement),
    }
  })
  assert(r.resizes === 0, `View 态不该有缩放手柄：${r.resizes}`)
  assert(r.grips === 0, `View 态（编辑器失焦）不该有可见的抓手图标，实际 ${r.grips}/${r.gripTotal}`)
  await ctx.close()
  return `View 态：可见抓手 ${r.grips}/${r.gripTotal} 个、缩放手柄 ${r.resizes} 个（把手已并进块标，D4）`
})

/* ---------------------------------------------------------------- A16 */

await check('A16 每一行的块标与正文首行共中线（含子块；跨字号与密度）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  /**
   * 冷启动是**日记流**：日期行的大字在 `::before`（`_date` 的只读投影）里，不是文本节点。
   * 但 A16 量的是**行盒**，不是字形盒 ⇒ 日期行照样可测；它也是当前唯一保留大字的根。
   */
  await page.waitForTimeout(150)

  /**
   * **判据**：同一行里「块标中心」与「正文首行的**行盒中心**」同高（差 ≤ 0.6px）。
   *
   * 为什么不能拿 `--ui-line-h` 当基准：它是**行高下限**（28px），而正文首行的行盒是
   * `字号 × --ui-lh-relaxed`（子块 13.5 × 1.85 ≈ 25px，深度 0 ≈ 28.7px）。
   * 两者不是同一个数 ⇒ 用固定高度给 gutter 定高时，**只有字号恰好撑满 28px 的行**看起来齐
   * （日记的日期行正好如此，于是「只有它对齐」）。gutter 必须按 `1lh` 跟这一行自己的字号走。
   *
   * ⚠️ 量的是**行盒**（`.tx` 顶部 ＋ 一个 `line-height`），不是字形盒（Range 的 client rects）：
   *    字形盒是字体的 em 框，同一段文字在 14.5px 与 15.5px 下各有自己的舍入，
   *    拿它当基准会引入 0.5–1px 的字体度量噪声（实测同一条规则在压缩密度下报 0.91px）。
   *    块标本来就跟行盒居中，行盒才是它该对齐的东西。
   * ⚠️ 要**跨字号**取样：只测一种字号时比值恒等，上面那个 bug 从 28 ≡ 28 里看不出来。
   */
  const measure = () =>
    page.evaluate(() => {
      const out = []
      for (const el of document.querySelectorAll('#editor .blk')) {
        const flow = el.querySelector(':scope > .blk-flow')
        const tx = flow?.querySelector(':scope > .tx')
        const mk = el.querySelector(':scope > .left > .marker')
        if (!flow || !tx || !mk) continue
        const cs = getComputedStyle(tx)
        const lh = parseFloat(cs.lineHeight)
        // `.tx` 是行内文本流里的 inline 元素，它的 rect 是字形盒；行盒顶来自承载它的块容器。
        const fcs = getComputedStyle(flow)
        const boxTop = flow.getBoundingClientRect().top + parseFloat(fcs.borderTopWidth) + parseFloat(fcs.paddingTop)
        const m = mk.getBoundingClientRect()
        const rule = tx.querySelector(':scope > .divider-rule')
        // 分割线没有字：它的「行」就是那条线本身
        const ref = rule ? (r) => (r.top + r.bottom) / 2 : null
        const lineCenter = rule ? ref(rule.getBoundingClientRect()) : boxTop + lh / 2
        out.push({
          depth: Number(el.dataset.depth),
          role: el.dataset.role ?? '',
          fs: parseFloat(cs.fontSize),
          kind: rule ? 'divider' : (tx.textContent ?? '').trim() ? 'text' : 'empty',
          delta: Math.round((m.top + m.height / 2 - lineCenter) * 100) / 100,
          text: (tx.textContent ?? '').slice(0, 10),
        })
      }
      return out
    })

  const rows = await measure()
  assert(rows.length >= 5, `应有足够多的行可测：${rows.length}`)
  // 日记日期行没有 textContent（日期在 ::before 里），但它是唯一的大字根 ⇒ 按 role 收进来
  const textRows = rows.filter((r) => r.kind === 'text' || r.role.includes('journal'))
  const fontSizes = [...new Set(textRows.map((r) => r.fs))]
  assert(fontSizes.length >= 2, `样本必须跨字号（否则这条断言看不出问题）：${JSON.stringify(fontSizes)}`)
  const bad = rows.filter((r) => Math.abs(r.delta) > 0.6)
  assert(bad.length === 0, `块标应与正文首行共中线（差 ≤0.6px），实测：${JSON.stringify(bad.slice(0, 4))}`)

  // 压缩密度只改 token：同一判据必须仍成立
  await page.evaluate(() => {
    document.body.dataset.density = 'compact'
  })
  await page.waitForTimeout(150)
  const compact = await measure()
  const badCompact = compact.filter((r) => Math.abs(r.delta) > 0.6)
  assert(badCompact.length === 0, `压缩密度下块标仍应与正文首行共中线：${JSON.stringify(badCompact.slice(0, 4))}`)
  await page.evaluate(() => {
    delete document.body.dataset.density
  })

  await ctx.close()
  const worst = Math.max(...rows.map((r) => Math.abs(r.delta)))
  const worstCompact = Math.max(...compact.map((r) => Math.abs(r.delta)))
  return `${rows.length} 行 × ${fontSizes.length} 档字号（${fontSizes.join('/')}px），最大偏差 ${worst}px；压缩密度 ${worstCompact}px`
})

/* ---------------------------------------------------------------- A29 */

await check('A29 行首旁注件与首行共中线，且「行下身体的面」与下一行的面之间有可读的缝', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  /**
   * 场景：面板块（自动化体／查询体／定义体／露面投影）后面紧跟一行带行尾标签 chip 的行。
   * 这是**两个填充面挨在一起**的唯一常见组合（面 → chip），也是用户报的那一处。
   */
  await page.evaluate(() => {
    const at = Date.now()
    const mk = (id, text, props, children = []) => ({ id, content: [{ t: 'text', v: text }], children, created: at, modified: at, ...(props ? { props } : {}) })
    const mkRef = (id, target) => ({ id, content: [{ id: `r-${id}`, t: 'ref', to: target }], children: [], created: at, modified: at })
    const autoDef = { enabled: true, triggers: ['manual'], branches: [{ steps: [{ cmd: 'core.tree/move', args: { blockId: { ref: 'target' }, parentId: 'pg' } }] }] }
    window.__qua.forceForest((forest) => {
      forest.length = 0
      forest.push(
        mk('a29-tag', 'Book', { _aliases: ['Book'], _lists: ['tag'] }),
        mk('a29-def', '任务状态', { _kind: 'select' }),
        mk('a29-q', '源查询', { _query: { where: { role: 'tag' } } }),
        mk('a29-pg', 'A29 页', { _aliases: ['A29 页'], _lists: ['page'] }, [
          mk('a29-auto', '自动化', { _automation: autoDef }),
          mk('a29-c1', '面板下一行', { _tags: ['a29-tag'] }),
          mk('a29-qrow', '查询', { _query: { where: { role: 'tag' } } }),
          mk('a29-c2', '查询下一行', { _tags: ['a29-tag'] }),
          mk('a29-defrow', '任务状态', { _kind: 'select' }),
          mk('a29-c3', '定义下一行', { _tags: ['a29-tag'] }),
          mkRef('a29-embed', 'a29-q'),
          mk('a29-c4', '露面下一行', { _tags: ['a29-tag'] }),
          mk('a29-kind', '带 kind 徽章的行', { _kind: 'select' }),
        ]),
      )
    })
    window.__qua.invoke('core.page/open', { pageId: 'a29-pg' })
  })
  await page.waitForFunction(() => document.querySelectorAll('#editor .blk').length >= 8, null, { timeout: 8000 })
  await page.waitForTimeout(300)

  const m = await page.evaluate(() => {
    const bx = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), h: +r.height.toFixed(2), center: +((r.top + r.bottom) / 2).toFixed(2) }
    }
    /**
     * ⚠️ **只量文档自己的行**：同一个块 id 会在**嵌套装载**里再出现一次
     * （查询结果、露面镜像都各自渲染一份），而那里行的几何与这一屏无关。
     * 按 `closest` 排掉，否则会量到镜像里那一份的偏移（实测差 756px）。
     */
    const ownRows = [...document.querySelectorAll('#editor .blk')].filter(
      (el) => !el.closest('.queryview, .blk-embed-body'),
    )

    /** ① 旁注件的中心 vs 首行行盒中心（标签 chip / kind 徽章；计数徽章不是标签） */
    const offs = []
    for (const el of ownRows) {
      const line = bx(el.querySelector(':scope > .left'))
      if (!line) continue
      const chip = bx(el.querySelector(':scope > .blk-flow > .blk-tags .tag-chip[data-tag-id]'))
      const kind = bx(el.querySelector(':scope > .blk-kind'))
      const id = el.dataset.blockId
      if (chip) offs.push({ id, part: 'chip', off: +(chip.center - line.center).toFixed(2) })
      if (kind) offs.push({ id, part: 'kind', off: +(kind.center - line.center).toFixed(2) })
    }

    const own = (id) => ownRows.find((el) => el.dataset.blockId === id) ?? null

    /** ② 面板底 → 下一行行尾 chip 顶 的缝 */
    const gaps = []
    for (const [host, hostSel, next] of [
      ['a29-auto', '.blk-auto', 'a29-c1'],
      ['a29-qrow', '.blk-view-body .queryview', 'a29-c2'],
      ['a29-defrow', '.blk-view-body .blk-def-body', 'a29-c3'],
      ['a29-embed', '.embed-panel', 'a29-c4'],
    ]) {
      const face = bx(own(host)?.querySelector(hostSel))
      const chip = bx(own(next)?.querySelector(':scope > .blk-flow > .blk-tags .tag-chip[data-tag-id]'))
      if (!face || !chip) {
        gaps.push({ host, gap: null, missing: true })
        continue
      }
      gaps.push({ host, gap: +(chip.top - face.bottom).toFixed(2) })
    }
    return { offs, gaps }
  })

  assert(m.offs.length >= 5, `应有足够多的行首旁注件可测：${JSON.stringify(m.offs)}`)
  const badOffs = m.offs.filter((o) => Math.abs(o.off) > 0.6)
  assert(badOffs.length === 0, `旁注件（chip／kind 徽章）应与首行行盒共中线（差 ≤0.6px）：${JSON.stringify(badOffs.slice(0, 4))}`)

  const missing = m.gaps.filter((g) => g.missing)
  assert(missing.length === 0, `场景前置缺失（面板或 chip 没画出来）：${JSON.stringify(missing)}`)
  const badGaps = m.gaps.filter((g) => g.gap < 4)
  assert(badGaps.length === 0, `行下身体的面与下一行的面之间应有 ≥4px 的缝（缝读不出来就读成咬在一起）：${JSON.stringify(badGaps)}`)

  await ctx.close()
  const minGap = Math.min(...m.gaps.map((g) => g.gap))
  const worstOff = Math.max(...m.offs.map((o) => Math.abs(o.off)))
  return `${m.offs.length} 处旁注件共中线（最大偏差 ${worstOff}px）；4 类面板 → chip 的缝最小 ${minGap}px`
})

/* ---------------------------------------------------------------- A17 */

await check('A17 父块的竖线在本行换行后不断：自身延续段 ＋ 子行段拼成一条连续线', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1000, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  /**
   * **判据**：把一条父块的正文写长到换行（≥3 行）之后，指向它的竖线从**它自己的块标中心**
   * 一直连到**最后一个子行的底边**，中间不许有豁口。
   *
   * 为什么会有豁口：导轨是按「每一行画**祖先**的段」生成的 —— 一条线活在**子行**上。
   * ⇒ 父块**自己那一行**没有属于它的线。父块单行时这段空隙不到 10px 看不出来，
   *   正文一换行，那几行正文的左侧就整片是空的，看起来像线断了。
   * 修法是把父块的线**两处拼起来**：自己这一行（`.rail-self`）＋ 所有子行（`.rail`）。
   *
   * ⚠️ 必须**真的写长**再量：不换行时这个 bug 的偏差小于肉眼阈值，断言会假绿。
   */
  const target = await page.evaluate(() => {
    for (const el of document.querySelectorAll('#editor .blk')) {
      if (Number(el.dataset.depth) === 1 && el.dataset.hasChildren === '1') return el.dataset.blockId
    }
    return null
  })
  assert(target, '假数据里应有「深度 1 且有子块」的行可测')

  await page.evaluate((id) => window.__qua.focusBlock(id, 0), target)
  await page.keyboard.press('End')
  await page.keyboard.type('，故意写长一点，让它换行成三行左右，再看这一块自己的竖线有没有跟着走下来。')
  await page.waitForTimeout(250)
  await page.evaluate(() => document.activeElement?.blur?.())
  await page.waitForTimeout(150)

  const r = await page.evaluate((id) => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    const el = document.querySelector(`.blk[data-block-id="${id}"]`)
    const rowRect = el.getBoundingClientRect()
    const mk = el.querySelector(':scope > .left > .marker').getBoundingClientRect()
    const self = el.querySelector(':scope > .rail-self')
    // 这一块自己的线：自身段 ＋ 所有子行上指向它的段
    const segs = []
    if (self) {
      const b = self.getBoundingClientRect()
      segs.push({ top: b.top, bottom: b.bottom, src: 'self' })
    }
    for (const row of rows) {
      for (const rail of row.querySelectorAll(':scope > .rails > .rail')) {
        if (rail.dataset.foldLineFor !== id) continue
        const b = rail.getBoundingClientRect()
        segs.push({ top: b.top, bottom: b.bottom, src: 'child' })
      }
    }
    segs.sort((a, b) => a.top - b.top)
    const holes = []
    let cur = segs[0]?.top ?? 0
    for (const s of segs) {
      if (s.top - cur > 0.6) holes.push({ from: +cur.toFixed(1), to: +s.top.toFixed(1), size: +(s.top - cur).toFixed(1) })
      cur = Math.max(cur, s.bottom)
    }
    const lineX = self ? Math.round(self.getBoundingClientRect().left + self.getBoundingClientRect().width / 2) : null
    const markerX = Math.round(mk.left + mk.width / 2)
    // **可见**线的起点：段盒的 top ＋ `::after` 的 top（段盒本身是命中区，覆盖整行）
    const after = self ? getComputedStyle(self, '::after') : null
    return {
      gap: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap')),
      visibleTop: self ? self.getBoundingClientRect().top + parseFloat(after.top) : null,
      lines: Math.round((el.querySelector(':scope > .blk-flow > .tx').getBoundingClientRect().height) / parseFloat(getComputedStyle(el.querySelector(':scope > .blk-flow > .tx')).lineHeight)),
      rowH: +rowRect.height.toFixed(1),
      hasSelf: Boolean(self),
      segCount: segs.length,
      rowTop: +rowRect.top.toFixed(1),
      startTop: segs[0] ? +segs[0].top.toFixed(1) : null,
      markerCenter: +(mk.top + mk.height / 2).toFixed(1),
      endBottom: +cur.toFixed(1),
      lastChildBottom: +rows[rows.indexOf(el) + 1] ? 0 : 0,
      holes,
      lineX,
      markerX,
    }
  }, target)

  assert(r.lines >= 3, `前置：这一块应已换行成 ≥3 行（否则看不出豁口），实际 ${r.lines} 行`)
  assert(r.hasSelf, `有子块的行应生成自己的延续段（.rail-self），实际没有`)
  assert(r.holes.length === 0, `父块的竖线在换行后不该断开，实测豁口：${JSON.stringify(r.holes)}`)
  /**
   * 可见线的起点是**块标下方 gap**（2026-10-30 的口径：线挂在块标下面，不穿过它）。
   * 段盒（命中区）仍是行顶到行底 —— 换行后正文左侧那一段也点得到 —— 但可见线从这里起。
   */
  assert(
    Math.abs(r.visibleTop - (r.markerCenter + r.gap)) <= 0.6,
    `可见线应从块标下方 ${r.gap}px 起：起点 ${r.visibleTop} vs 块标中心 ${r.markerCenter}`,
  )
  assert(r.startTop <= r.markerCenter, `命中区仍须覆盖块标所在那一行：段盒顶 ${r.startTop} vs 块标中心 ${r.markerCenter}`)
  assert(r.lineX === r.markerX, `自己的线应与自己的块标在同一 x：线 ${r.lineX} vs 块标 ${r.markerX}`)

  /**
   * 折叠后子行不挂载 ⇒ 不留悬空的下段。
   * ⚠️ 用的是「折**自己**」（`toggleCollapse`，也就是点折叠三角），不是「折子块」那条：
   *    折子块时父块仍展开、下段仍然有意义；折自己才会让子行整体不挂载。
   * ⚠️ 判据是「**节点消失**」：节点只在「有子块且未折叠」时生成（线的语义是子树的范围），
   *    折叠之后它没有子树可表示 ⇒ 整段不该存在。
   */
  await page.evaluate((id) => window.__qua.__editor.toggleCollapse(id), target)
  await page.waitForTimeout(250)
  const folded = await page.evaluate((id) => {
    const el = document.querySelector(`.blk[data-block-id="${id}"]`)
    return { collapsed: el?.dataset.collapsed === '1', hasSelf: Boolean(el?.querySelector(':scope > .rail-self')) }
  }, target)
  assert(folded.collapsed, `前置：应已折叠：${JSON.stringify(folded)}`)
  assert(!folded.hasSelf, `折叠（子行不挂载）时不该留一段悬空的自身线段：${JSON.stringify(folded)}`)

  await ctx.close()
  return `换行 ${r.lines} 行（行高 ${r.rowH}px）时线仍连续：${r.segCount} 段、可见起点 ${r.visibleTop?.toFixed(1)}（块标中心 ${r.markerCenter} ＋ gap ${r.gap}）、零豁口；折叠后自身段撤掉`
})

/* ---------------------------------------------------------------- A23 */

await check('A23 行首带头的块：自己的竖线从块标下方起，不伸进头里', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1200, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  await page.waitForTimeout(150)

  /**
   * **判据**：`.rail-self` 的**可见线**（`::after`）从**块标下方 `--ui-rail-gap`** 起、
   * 落到**行底**；带头的行不许伸进头里。
   *
   * 为什么不是「行首到行底」（2026-10-30 改）：线读作「父块标的延长线」，挂在块标**下面**。
   *   从行顶起时，块标上方那一截上面常常什么都没有（段首行、上一个
   *   兄弟是叶子）⇒ 悬空的一小截；而且同一列上线离**上**一颗块标近、离**下**一颗远。
   *
   * ⚠️ 带别名头的行，块标与正文被推到**头下面**那一行，所以块标中心（进而线的起点）
   *    必须先跨过头 —— 这就是上一轮那个「线伸进页名里」的同一个量：
   *    `--head-rows × (头高 ＋ 行距)`。
   * ⚠️ 判据量的是**真实矩形**而不是 `--head-rows` 的值：后者是结构（头数），
   *    它算对了但 CSS 乘错了照样难看 —— 只有矩形能同时钉住这两半。
   */
  const r = await page.evaluate(() => {
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap'))
    const out = []
    for (const el of document.querySelectorAll('#editor .blk')) {
      const self = el.querySelector(':scope > .rail-self')
      const mk = el.querySelector(':scope > .left > .marker')
      if (!self || !mk) continue
      const heads = [...el.querySelectorAll(':scope > .blk-alias, :scope > .blk-context')]
      const sr = self.getBoundingClientRect()
      const mr = mk.getBoundingClientRect()
      const er = el.getBoundingClientRect()
      const lr = el.querySelector(':scope > .left').getBoundingClientRect()
      // 可见线 ＝ 段盒里 `::after` 那一截（`::after` 是 `bottom: 0` ⇒ 终点就是段盒底）
      const visibleTop = sr.top + parseFloat(getComputedStyle(self, '::after').top)
      const headBottom = heads.length ? +Math.max(...heads.map((h) => h.getBoundingClientRect().bottom)).toFixed(1) : null
      out.push({
        id: el.dataset.blockId.slice(-4),
        depth: Number(el.dataset.depth),
        gap,
        headCount: heads.length,
        headBottom,
        rowTop: +er.top.toFixed(1),
        rowBottom: +er.bottom.toFixed(1),
        // 块标那一行的**顶**：带头时它落在头的下方（中间隔一道 row-gap），不带头时就是行顶
        contentTop: +lr.top.toFixed(1),
        // 单主体屏根行的大标题与块标同一行（标题行内含标记）：线从标记下方起步仍在标题行内，
        // 只与标题文字并排、不压字，不算「伸进头里」
        sharesHeadRow: headBottom !== null && lr.top < headBottom - 0.5,
        startTop: +sr.top.toFixed(1),
        visibleTop: +visibleTop.toFixed(1),
        endBottom: +sr.bottom.toFixed(1),
        markerCenter: +(mr.top + mr.height / 2).toFixed(1),
      })
    }
    return out
  })

  assert(r.length > 0, `应至少量到一行带自身延续段：${JSON.stringify(r)}`)
  const headed = r.filter((x) => x.headCount > 0)
  assert(headed.length > 0, `前置：应有带别名头的根行可测（聚焦页的第一行就是）：${JSON.stringify(r)}`)
  const gap = r[0].gap

  // ① 可见线从块标**下方 gap** 起（挂在块标下面，不穿过它）
  const badStart = r.filter((x) => Math.abs(x.visibleTop - (x.markerCenter + gap)) > 0.6)
  assert(badStart.length === 0, `可见线应从块标下方 ${gap}px 起：${JSON.stringify(badStart)}`)

  // ② 落到行底：终点贴行底（差 ≤0.5px）
  const notToBottom = r.filter((x) => Math.abs(x.endBottom - x.rowBottom) > 0.5)
  assert(notToBottom.length === 0, `线的终点应贴行底：${JSON.stringify(notToBottom)}`)

  // ③ 命中区仍覆盖块标所在那一行（换行后正文左侧也点得到）
  const badBox = r.filter((x) => Math.abs(x.startTop - x.contentTop) > 1)
  assert(badBox.length === 0, `命中区应贴块标那一行的顶（带头＝头底＋行距）：${JSON.stringify(badBox)}`)

  // ④ 不伸进头里：起点在块标下方 ⇒ 必在头底之下（标题行内嵌块标的大标题根行除外）
  const inHead = headed.filter((x) => !x.sharesHeadRow && x.visibleTop < x.headBottom - 0.5)
  assert(inHead.length === 0, `带头的行，线不许伸进头里：${JSON.stringify(inHead)}`)

  await ctx.close()
  return `${r.length} 行自身延续段（其中 ${headed.length} 行带别名头）：均从块标下方 ${gap}px 起、落到行底、命中区覆盖整行（带头行起点 ${headed[0].visibleTop} / 头底 ${headed[0].headBottom} / 块标中心 ${headed[0].markerCenter}）`
})

/* ---------------------------------------------------------------- A23c */

await check('A23c 同一列上，线从「有子块那一行的块标下方」一路连续到它子树的底，中间零断口', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1200, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  await page.waitForTimeout(150)

  /**
   * **判据**（用户原话「线距离上下两个块标距离不相等」）：一条竖线在视觉上是**一列**。
   * 对每一颗**有子块**的块标，它那一列上的线必须：
   *   ① 从**这块标下方 `--ui-rail-gap`** 开始（线挂在块标下面）；
   *   ② 一路连续到它**子树的底**，中间零断口。
   *
   * 为什么会有断口：`.rail-self` 曾经从块标中心开始画，而 `.rail`（祖先段）从**行顶**开始画。
   * 于是「A 的子树结束于 B 的行顶」与「B 的线从 B 的块标中心才开始」之间差了半行
   * （实测 12.49px），全落在**上方**那一侧 ⇒ 看起来像线离上面那颗近、离下面那颗远。
   *
   * ⚠️ **判据对象是「有子块的块标」**，不是「同列相邻两颗块标」：没有子块的块本来就没有
   *    「往下延续」的东西，它那一行不该有线。按「相邻两颗」判会把正常的空行判成断口。
   * ⚠️ 判据按**列**判，不按行判：逐行看每一段都各有各的正确起止，只有拼起来才看得出断口。
   * ⚠️ 段要取**可见**那一段（`.rail-self` 的 `::after`），不是段盒：段盒是命中区，
   *    它覆盖整行 ⇒ 拿段盒判会把「块标上方那一截」也算成线（2026-10-30）。
   */
  const r = await page.evaluate(() => {
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap'))
    const rows = [...document.querySelectorAll('#editor .blk')]
    /**
     * 每一列（同一个 x）的**可见**段：
     *   · `.rails > .rail`（祖先段）＝ 整行（它的 `::before` 是 `top:0;bottom:0`）；
     *   · `.rail-self` ＝ 段盒里 `::after` 那一截（段盒本身是命中区，覆盖整行）。
     */
    const cols = new Map()
    for (const el of rows) {
      for (const rl of el.querySelectorAll(':scope > .rails > .rail')) {
        const b = rl.getBoundingClientRect()
        const x = +(b.left + b.width / 2).toFixed(1)
        if (!cols.has(x)) cols.set(x, [])
        cols.get(x).push([+b.top.toFixed(1), +b.bottom.toFixed(1)])
      }
      const self = el.querySelector(':scope > .rail-self')
      if (self) {
        const b = self.getBoundingClientRect()
        const x = +(b.left + b.width / 2).toFixed(1)
        if (!cols.has(x)) cols.set(x, [])
        cols.get(x).push([+(b.top + parseFloat(getComputedStyle(self, '::after').top)).toFixed(1), +b.bottom.toFixed(1)])
      }
    }
    // 每颗有子块的块标：它自己那一列（= 自己块标的 x），范围应从它中心到子树底
    const out = []
    for (let i = 0; i < rows.length; i++) {
      const el = rows[i]
      if (el.dataset.hasChildren !== '1') continue
      const mk = el.querySelector(':scope > .left > .marker')
      if (!mk) continue
      const mr = mk.getBoundingClientRect()
      const x = +(mr.left + mr.width / 2).toFixed(1)
      const y = +(mr.top + mr.height / 2).toFixed(1)
      // 子树底 ＝ 后面**连续**那些更深的行的最后一个的底（遇到 depth ≤ 自己的就停）。
      // ⚠️ 不能取「后面第一行 depth ≤ 自己的那一行的顶」：正文与挂载区之间本来就有一道
      //    区域间隔（实测 43.6px），那一段不是线的断口，按「下一行的顶」判会把它算成豁口。
      const depth = Number(el.dataset.depth)
      let subtreeBottom = +el.getBoundingClientRect().bottom.toFixed(1)
      for (let j = i + 1; j < rows.length; j++) {
        if (Number(rows[j].dataset.depth) <= depth) break
        subtreeBottom = +rows[j].getBoundingClientRect().bottom.toFixed(1)
      }
      /**
       * 覆盖范围从**块标下方 gap**（`startWant`）起，不是从块标中心起。
       *
       * ⚠️ 这一点是这条断言的关键：只判「从中心到子树底」时，旧写法（起点＝中心）
       *    会**照样通过** —— 因为它确实从中心一路连到子树底，缺的是**中心那半行**。
       *    实测反证：把起点改回 `1lh / 2`，只判中心→底的版本仍然全绿。
       */
      const contentTop = +el.querySelector(':scope > .left').getBoundingClientRect().top.toFixed(1)
      const startWant = +(y + gap).toFixed(1)
      const segs = (cols.get(x) ?? []).sort((a, b) => a[0] - b[0])
      // 合并成连续区间
      const merged = []
      for (const [t, bm] of segs) {
        const last = merged[merged.length - 1]
        if (last && t <= last[1] + 0.5) last[1] = Math.max(last[1], bm)
        else merged.push([t, bm])
      }
      const cover = merged.find(([t, bm]) => t <= startWant + 0.5 && bm >= subtreeBottom - 0.5)
      out.push({
        id: el.dataset.blockId.slice(-4),
        depth,
        x,
        gap,
        contentTop,
        startWant,
        y,
        subtreeBottom,
        covered: Boolean(cover),
        coverSpan: cover ? [+cover[0].toFixed(1), +cover[1].toFixed(1)] : null,
        // 缺的那一段：从期望起点到第一段线的起点
        firstSegTop: segs[0] ? +segs[0][0].toFixed(1) : null,
      })
    }
    return out
  })

  assert(r.length > 0, `前置：假数据里应有「有子块」的行可测：${JSON.stringify(r)}`)
  const broken = r.filter((p) => !p.covered)
  assert(
    broken.length === 0,
    `有子块的块标，线须从它下方 ${r[0].gap}px 连续到子树底（零断口）；缺口 = 起点之前那一段：${JSON.stringify(
      broken.map((b) => ({ id: b.id, 缺口: [b.startWant, b.firstSegTop], 缺: +(b.firstSegTop - b.startWant).toFixed(1) })),
    )}`,
  )

  await ctx.close()
  return `${r.length} 颗有子块的块标：线均从自己下方 ${r[0].gap}px 连续到子树底，零断口（例 ${r[0].id} 覆盖 ${r[0].coverSpan?.join('..')}，子树底 ${r[0].subtreeBottom}）`
})

/* ---------------------------------------------------------------- A23b */

await check('A23b 展开到命名祖先：面包屑、合并别名与导轨不遮正文', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1400, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  // 页的成员栏按规范序最前；面包屑行住在「引用」栏，先切过去再读
  await page.click('#editor .mount .mount-tabs [data-tab="refs"]')
  await page.waitForTimeout(250)
  await page.waitForTimeout(150)

  /** 反链展开到命名祖先：面包屑独占头、别名并入正文流。结果根的 inset 同时挪正文和导轨。 */
  const crumbId = await page.evaluate(
    () => document.querySelector('#editor .mount .blk[data-depth="0"] > .blk-context .blk-context-cell')?.dataset.crumbFor ?? '',
  )
  assert(crumbId, '前置：反链行首应有可展开的面包屑')
  await page.locator('#editor .mount .blk[data-depth="0"] > .blk-context .blk-context-cell').first().click()
  await page.waitForTimeout(300)
  await page.locator(`#editor .mount .blk[data-depth="0"][data-block-id="${crumbId}"]`).first().scrollIntoViewIfNeeded()
  await page.waitForTimeout(120)

  const r = await page.evaluate((id) => {
    const el = [...document.querySelectorAll('#editor .mount .blk[data-depth="0"]')].find(e=>e.dataset.blockId===id)
    if(!el) return null
    const self = el.querySelector(':scope > .rail-self')
    const mk = el.querySelector(':scope > .left > .marker')
    const heads = [...el.querySelectorAll(':scope > .blk-context')]
    const alias=el.querySelector(':scope > .blk-alias, :scope > .blk-flow > .blk-alias')
    const flow=el.querySelector(':scope > .blk-flow')
    if(!self || !mk || !heads.length || !alias || !flow) return { missing:true, html:el.outerHTML.slice(0,1200) }
    const sr=self.getBoundingClientRect(), mr=mk.getBoundingClientRect(), fr=flow.getBoundingClientRect(), ar=alias.getBoundingClientRect()
    const headBottom=Math.max(...heads.map(h=>h.getBoundingClientRect().bottom))
    const gap=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap'))
    return { id, gap, headBottom, aliasText:alias.textContent.trim(), aliasVisible:ar.width>0&&ar.height>0, aliasTop:ar.top, aliasBottom:ar.bottom,
      flowTop:fr.top,flowBottom:fr.bottom, contentTop:el.querySelector(':scope > .left').getBoundingClientRect().top,
      markerCenter:mr.top+mr.height/2, startTop:sr.top,
      visibleTop:sr.top+parseFloat(getComputedStyle(self,'::after').top), headRows:getComputedStyle(el).getPropertyValue('--head-rows') }
  }, crumbId)
  assert(r && !r.missing && r.aliasVisible && r.aliasText, '展开命名祖先应保留实际别名与面包屑：'+JSON.stringify(r))
  assert(r.headBottom <= r.flowTop+1, '面包屑不遮正文：'+JSON.stringify(r))
  assert(r.aliasTop >= r.flowTop-1 && r.aliasBottom <= r.flowBottom+1, '别名合并在正文行内：'+JSON.stringify(r))
  assert(Math.abs(r.startTop-r.contentTop)<=1, '导轨盒贴正文标记列：'+JSON.stringify(r))
  assert(Math.abs(r.visibleTop-(r.markerCenter+r.gap))<=0.6 && r.visibleTop>=r.headBottom-0.5, '可见导轨从标记下方起且不穿面包屑：'+JSON.stringify(r))
  await ctx.close()
  return '展开命名祖先：面包屑、行内别名和导轨互不相压'
})

/* ---------------------------------------------------------------- A23d */

await check('A23d 线挂在块标下面：块标上方无线、下方留 --ui-rail-gap 起步，叶子块不碰线', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1200, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  await page.waitForTimeout(150)

  /**
   * **判据**（2026-10-30 改的形状）：线读作「**父块标的延长线**」—— 导轨 x 与父块标 x
   * 对齐 ⇒ 它**挂在块标下面**，不穿过块标。
   *
   * 四条子判据：
   *   ① `--ui-rail-gap` 必须是一个正的像素值；
   *   ② **块标上方没有线**（`.rail-self::before` 必须是 `none`）—— 这一条同时是
   *      「段首行（日记流第二个日期）块标上方不许悬着一截」的判据；
   *   ③ 下段的上端点离块标中心 ＝ gap；
   *   ④ **叶子行不生成 `.rail-self`** —— 圆点上下都没有段。
   *
   * 为什么「块标上方不许有线」是设计而不是细节：带上段时两个后果用户都看见了 ——
   *   · 段首那一行的块标上方悬着一小截（日记流第二个日期尤其明显，它上面是分割线）；
   *   · 同一列上「线离上面那颗块标近（只有 gap）、离下面那颗远（子树结束后还差半行）」。
   * 去掉上段之后：线从「块标下方 gap」起、到「子树底」止，两端各自离块标 ≈ 半行。
   *
   * ⚠️ ④ 曾经被我写成反面（「叶子也要画上段，才叫留白一致」）—— 那是错的：
   *    叶子圆点上方那一截线上面什么都没有，它既不表示子树、也不表示「上方有东西」，
   *    只是凭空多出一截。
   */
  const r = await page.evaluate(() => {
    const out = []
    const gapToken = getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap').trim()
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (const el of rows) {
      const self = el.querySelector(':scope > .rail-self')
      const mk = el.querySelector(':scope > .left > .marker')
      if (!mk) continue
      const mr = mk.getBoundingClientRect()
      const row = {
        id: el.dataset.blockId.slice(-4),
        depth: Number(el.dataset.depth),
        hasChildren: el.dataset.hasChildren === '1',
        // 身体行（查询内联体／露面投影）的线画的是「身体这一层」：它没有 children
        // 但有可折的下一层，不算「碰线的叶子」
        hasBody:
          el.dataset.viewBody === '1' ||
          el.querySelector(':scope > .blk-embed-body[data-embed-body="view"]') !== null,
        hasRail: Boolean(self),
      }
      if (self) {
        const sr = self.getBoundingClientRect()
        const centerRel = mr.top + mr.height / 2 - sr.top
        const above = getComputedStyle(self, '::before')
        const below = getComputedStyle(self, '::after')
        const belowTop = below.content === 'none' ? null : parseFloat(below.top)
        row.aboveContent = above.content
        row.centerRel = +centerRel.toFixed(1)
        row.belowGap = belowTop === null ? null : +(belowTop - centerRel).toFixed(1)
        row.selfTop = +sr.top.toFixed(1)
        row.selfBottom = +sr.bottom.toFixed(1)
        row.rowBottom = +el.getBoundingClientRect().bottom.toFixed(1)
      }
      out.push(row)
    }
    return { rows: out, gapToken }
  })

  const rows = r.rows
  assert(rows.length > 0, `应至少量到一行：${JSON.stringify(rows)}`)
  const gap = parseFloat(r.gapToken)
  assert(Number.isFinite(gap) && gap > 0, `--ui-rail-gap 必须是一个正的像素值，实际「${r.gapToken}」`)

  // ① 叶子行不碰线（叶子＝没有子块也没有身体：查询块那条线画的是身体层，不算叶子）
  const leaves = rows.filter((x) => !x.hasChildren && !x.hasBody)
  assert(leaves.length > 0, `假数据里应有叶子行（否则这条判据测不到）：${JSON.stringify(rows)}`)
  const leafRails = leaves.filter((x) => x.hasRail)
  assert(
    leafRails.length === 0,
    `叶子块（没有子块也没有身体）不该碰线 —— 线的语义是「下一层的范围」，它圆点上下都该是空的：${JSON.stringify(leafRails)}`,
  )

  const withRail = rows.filter((x) => x.hasRail)
  assert(withRail.length > 0, `应至少有一行有子块：${JSON.stringify(rows)}`)

  // ② 块标上方没有线：`.rail-self` 不再画 `::before`
  const withAbove = withRail.filter((x) => x.aboveContent !== 'none')
  assert(withAbove.length === 0, `块标上方不许有线（线挂在块标下面，不是穿过它）：${JSON.stringify(withAbove)}`)

  // ③ 下段的起点离块标中心 ＝ gap
  const badBelow = withRail.filter((x) => x.belowGap === null || Math.abs(x.belowGap - gap) > 0.6)
  assert(badBelow.length === 0, `下段的起点应离块标中心 ${gap}px，实际：${JSON.stringify(badBelow)}`)

  // ④ 下段必须真的落到行底（否则换行时会出现豁口 —— A17 盯的那个）
  const notToBottom = withRail.filter((x) => Math.abs(x.selfBottom - x.rowBottom) > 0.5)
  assert(notToBottom.length === 0, `下段应落到行底：${JSON.stringify(notToBottom)}`)

  await ctx.close()
  return `${rows.length} 行（${withRail.length} 有子块、${leaves.length} 叶子行不碰线）：块标上方无线、下方 ${gap}px 起步、均落到行底`
})

/* ---------------------------------------------------------------- A23e */

await check('A23e 日记流第二个日期段：线不越过段首块标（段首行块标上方那一截不存在）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1200, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(300)

  /**
   * **判据**（用户报的是这一条）：日记流里**第二个及之后**的日期段，段首那一行
   * （日期块）的块标**上方不许有线**。
   *
   * 为什么会多出一截：`.rail-self` 曾经有「上段」，准入是「上一行的 depth 更深」。
   * 在普通大纲里那是对的（同列上方确实有线接过来）；但日记流里每一行 depth 0 都是
   * **新的一段**，段与段之间还有一条分割线 ⇒ 上段就变成「挂在分割线下面的一小截」，
   * 它上面什么都没有，却越过了日期自己的块标（实测 10.3px）。
   *
   * ⚠️ 判据按**段首行**逐行量可见段，不判「有没有 `.rail-self` 节点」：
   *    节点还在（它是命中区，覆盖整行），消失的只是块标上方那一截可见线。
   */
  // 假数据只有今天 ⇒ 首屏按视口只装一天时，先给昨天写一行再回今日并滚到底补出来
  await ensureTwoFeedDays(page)

  const r = await page.evaluate(() => {
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap'))
    const out = []
    for (const el of document.querySelectorAll('#editor .blk[data-depth="0"]')) {
      const mk = el.querySelector(':scope > .left > .marker')
      if (!mk) continue
      const er = el.getBoundingClientRect()
      const mr = mk.getBoundingClientRect()
      // 这一行里、自己这一列上的**可见**段（段盒是命中区，取 `::after` 那一截）
      const segs = []
      const self = el.querySelector(':scope > .rail-self')
      if (self) {
        const b = self.getBoundingClientRect()
        segs.push([+(b.top + parseFloat(getComputedStyle(self, '::after').top)).toFixed(1), +b.bottom.toFixed(1)])
      }
      for (const rl of el.querySelectorAll(':scope > .rails > .rail')) {
        const b = rl.getBoundingClientRect()
        segs.push([+b.top.toFixed(1), +b.bottom.toFixed(1)])
      }
      out.push({
        id: el.dataset.blockId.slice(-4),
        gap,
        rowTop: +er.top.toFixed(1),
        rowBottom: +er.bottom.toFixed(1),
        markerCenter: +(mr.top + mr.height / 2).toFixed(1),
        segs,
      })
    }
    return out
  })

  assert(r.length >= 2, `前置：日记流应有 ≥2 个日期段，实际 ${r.length}：${JSON.stringify(r.map((x) => x.id))}`)
  const withLine = r.filter((x) => x.segs.length > 0)
  assert(withLine.length > 0, `前置：至少应有一个日期段带子块（有线可量）：${JSON.stringify(r)}`)
  // ① 块标上方不许有线：任何可见段的起点都不能高过「块标中心 ＋ gap」
  const above = withLine.filter((x) => x.segs.some(([t]) => t < x.markerCenter + x.gap - 0.6))
  assert(above.length === 0, `日期段首行的块标上方不许有线（不许越过块标）：${JSON.stringify(above)}`)
  // ② 线仍要落到行底（否则子块那一段会断开 —— 只是把多出来的一截去掉，不是整条撤掉）
  const notToBottom = withLine.filter((x) => !x.segs.some(([, b]) => b >= x.rowBottom - 0.5))
  assert(notToBottom.length === 0, `线仍须落到段首行的行底：${JSON.stringify(notToBottom)}`)

  await ctx.close()
  return `${r.length} 个日期段：${withLine.length} 个带子块的段首行，块标上方均无线、线仍落到行底（gap ${r[0].gap}px）`
})

/* ---------------------------------------------------------------- A19 */

await check('A19 浮层里的输入行：输入框拿到可用的宽度，说明文字独占一行', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  /**
   * **判据**：`.popover-anchor`（锚文本那一行、外链输入框）里，输入框的**可用宽度**
   * 不能小于浮层内容宽的一半，且说明那一行必须**在输入框下方**（不是被挤进同一行）。
   *
   * 为什么这条要量而不是看图：说明是 `flex: 1 0 100%`——它要独占整行，
   * 但容器**不换行**时这条 basis 只会去挤同一行：输入框被压成 14px 宽、拉成 100 多像素高，
   * 外观上「浮层里有几个竖条」，而**用户打不进字**。字面看 CSS 每一条都对，
   * 缺的只是容器上的 `flex-wrap`（实测：380px 浮层里输入框只剩 14px）。
   */
  const setup = await page.evaluate(() => {
    // 先造一枚页引用，再右键「查看详情」开它的详情浮层（锚文本输入框在这里）
    const target = window.__qua.pages()[1].id
    const b = window.__qua.blocks()[0]
    window.__qua.focusBlock(b.id, 0)
    window.__qua.invoke('core.editor/insert-page-ref', { pageId: target })
    return { blockId: b.id, target }
  })
  assert(setup.target, `前置：应能取到第二页：${JSON.stringify(setup)}`)
  await page.waitForTimeout(200)
  await page.evaluate(() => {
    document
      .querySelector('#editor .atom-page')
      ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 240, clientY: 160 }))
  })
  await page.waitForTimeout(150)
  await page.evaluate(() => {
    ;[...document.querySelectorAll('.layer-item')]
      .find((el) => el.textContent?.includes('查看详情'))
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(200)

  const m = await page.evaluate(() => {
    const read = (label) => {
      const box = document.querySelector(`.popover form.popover-anchor`)
      if (!box) return { label, missing: true }
      const inputs = [...box.querySelectorAll('input')]
      const note = box.querySelector('.popover-note')
      const content = box.getBoundingClientRect()
      const widest = inputs.length ? Math.max(...inputs.map((i) => i.getBoundingClientRect().width)) : 0
      return {
        label,
        count: inputs.length,
        contentW: +content.width.toFixed(1),
        widestInputW: +widest.toFixed(1),
        // 说明是不是真的换到下一行了：它的顶边要在**每一个输入框**的底边之下
        noteBelow: note ? inputs.every((i) => note.getBoundingClientRect().top >= i.getBoundingClientRect().bottom - 0.5) : null,
        inputH: inputs.length ? +Math.max(...inputs.map((i) => i.getBoundingClientRect().height)).toFixed(1) : 0,
      }
    }
    return { anchor: read('锚文本') }
  })
  assert(!m.anchor.missing, `右键查看详情应开出带锚文本输入行的浮层：${JSON.stringify(m)}`)
  assert(m.anchor.count >= 1, `锚文本那一行应有输入框：${JSON.stringify(m.anchor)}`)
  assert(
    m.anchor.widestInputW >= m.anchor.contentW / 2,
    `输入框应拿到至少半个浮层宽（否则打不进字）：${JSON.stringify(m.anchor)}`,
  )
  assert(m.anchor.noteBelow === true, `说明应换到输入框下方，而不是挤在同一行：${JSON.stringify(m.anchor)}`)
  // 高度也别被拉变形：一行输入框的高度不该超过两倍行高（被挤成竖条时实测 113px）
  assert(m.anchor.inputH <= 48, `输入框高度应是一行（≤48px），实际 ${m.anchor.inputH}px：${JSON.stringify(m.anchor)}`)

  // 同一条几何也被外链输入框复用（两个字段 ＋ 按钮 ＋ 说明）：一起验
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.__qua.invoke('core.editor/insert-link', {}))
  await page.waitForTimeout(200)
  const link = await page.evaluate(() => {
    const box = document.querySelector('.popover form.popover-anchor')
    if (!box) return { missing: true }
    const inputs = [...box.querySelectorAll('input')]
    const note = box.querySelector('.popover-note')
    const content = box.getBoundingClientRect()
    return {
      count: inputs.length,
      contentW: +content.width.toFixed(1),
      widestInputW: +Math.max(...inputs.map((i) => i.getBoundingClientRect().width)).toFixed(1),
      noteBelow: note ? inputs.every((i) => note.getBoundingClientRect().top >= i.getBoundingClientRect().bottom - 0.5) : null,
      inputH: +Math.max(...inputs.map((i) => i.getBoundingClientRect().height)).toFixed(1),
    }
  })
  assert(!link.missing, `插入外链应开出一个问地址的浮层：${JSON.stringify(link)}`)
  assert(link.count === 2, `外链浮层应有地址与显示文本两个输入框：${JSON.stringify(link)}`)
  /**
   * 这一行是两个字段**并排**（地址 ＋ 显示文本 ＋ 按钮），所以判据不是「半个浮层」，
   * 而是**每个字段都还剩能打字的宽度**——挤成竖条时每个只剩 14px。
   */
  assert(
    link.widestInputW >= 120,
    `外链的输入框都该有能打字的宽度（≥120px），实测最宽 ${link.widestInputW}px：${JSON.stringify(link)}`,
  )
  assert(link.noteBelow === true, `外链浮层的说明应独占一行：${JSON.stringify(link)}`)
  assert(link.inputH <= 48, `外链输入框高度应是一行（≤48px），实际 ${link.inputH}px：${JSON.stringify(link)}`)

  await ctx.close()
  return `锚文本输入框 ${m.anchor.widestInputW}px（浮层 ${m.anchor.contentW}px）、说明换行；外链两框 ${link.widestInputW}px`
})

/* ---------------------------------------------------------------- A20 */

await check('A20 单行省略原语：名字足够长时也不折行、不撑破容器', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  /**
   * **判据**：`.ui-ellipsis` 的元素在**长名字**下仍然
   * ① `white-space: nowrap` ＋ `text-overflow: ellipsis`（省略而不是折行）；
   * ② 右缘不越过容器内容区（`min-width: 0` 真的生效）。
   *
   * 为什么要专门喂长名字：这四条声明漏任何一条，**短名字下都看不出来**
   * ——而真实库里的页名／标签名经常很长。这条用例的前身是「11 处逐字相同的五条声明」，
   * 现在是「一处原语 ＋ 一条只喂长名字的断言」。
   *
   * ⚠️ 顺带钉住 `ui-ellipsis` 与 `ui-ellipsis-grow` 是**两件事**：前者是文本行为、
   *    后者是布局行为。合成一条时，被外层定宽的那些元素（块别名、看图标题）
   *    会被硬塞一个 `flex: 1`，宽度分配当场变样。
   */
  const probe = await page.evaluate(() => {
    /**
     * 把第一个页名改成一个**很长的**名字。
     *
     * ⚠️ 用 `forceForest`（模型层的探针入口）而不是命令面：这里要验的是**渲染**，
     *    不是「改名命令写对了没有」。走命令面会把两件事的失败混在一条断言里。
     */
    const long = '一个非常长的页名'.repeat(8)
    window.__qua.forceForest((forest) => {
      const P = forest[0]
      P.props = { ...(P.props ?? {}), _aliases: [long] }
    })
    window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id })
    return { long }
  })
  await page.waitForTimeout(350)

  const m = await page.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll('#dock-left .ui-ellipsis, #dock-right .ui-ellipsis')) {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const pr = el.parentElement.getBoundingClientRect()
      const lines = Math.round(r.height / (parseFloat(cs.lineHeight) || 16))
      out.push({
        cls: el.className,
        ws: cs.whiteSpace,
        to: cs.textOverflow,
        lines,
        overflowsParent: r.right > pr.right + 1,
        text: (el.textContent ?? '').slice(0, 12),
      })
    }
    return out
  })
  assert(m.length >= 2, `槽里应有若干走省略原语的名字：${JSON.stringify(m)}`)
  const wrapped = m.filter((x) => x.ws !== 'nowrap' || x.to !== 'ellipsis')
  assert(wrapped.length === 0, `省略原语必须是 nowrap ＋ ellipsis（不许退化成折行）：${JSON.stringify(wrapped)}`)
  const tall = m.filter((x) => x.lines > 1)
  assert(tall.length === 0, `长名字下也不许折成两行：${JSON.stringify(tall)}`)
  const spill = m.filter((x) => x.overflowsParent)
  assert(spill.length === 0, `长名字不许撑破容器（min-width: 0 要真的生效）：${JSON.stringify(spill)}`)

  await ctx.close()
  void probe
  return `${m.length} 处省略原语在长名字下仍单行、不溢出（最长名字 ${probe.long.length} 字）`
})

/* ---------------------------------------------------------------- A21 */

await check('A21 日历卡：日期抬头/信息格/周号、邻月弱化、选中态、标记点与导航（窄栏不挤掉导航）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(400)

  /** ISO 周号（测试侧独立算一遍，不引用产品函数） */
  const isoWeek = (day) => {
    const [y, m, d] = day.split('-').map(Number)
    const time = Date.UTC(y, m - 1, d)
    const offset = (new Date(time).getUTCDay() + 6) % 7
    const thursday = time + (3 - offset) * 86_400_000
    const year = new Date(thursday).getUTCFullYear()
    const jan4 = Date.UTC(year, 0, 4)
    const firstThursday = jan4 + (3 - ((new Date(jan4).getUTCDay() + 6) % 7)) * 86_400_000
    return Math.round((thursday - firstThursday) / (7 * 86_400_000)) + 1
  }

  /**
   * **判据**（都是日历自己要说的事）：
   *   ① 一屏一个月（6 整周）：本月日期与邻月日期同屏，邻月弱化（`data-out`）但可点；
   *   ② 周一起始 + 左侧 ISO 周号列；抬头大字日期与年/季/月/周信息格跟着选中日走；
   *   ③ 选中态与今天分开：今天有强调标记，选中格有软底；标记点落在数字右下角且不出格；
   *   ④ **点一格 ＝ 去那天**：没写过的天空天壳不写库、不点亮圆点；落笔写了才变「写过」。
   *   ⑤ 保留导航：今天、刷新标记、← →、月信息格开年月快跳、底部回本月；
   *      窄面板下三颗导航仍可见、不溢出、不互相压住。
   *
   * ⚠️ ③ 特别值得钉：只画数字的日历看起来完全正常，但「哪天写过」看不出来 ——
   *    而那正是用户打开日历的理由。
   */
  const before = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    if (!card) return { missing: true }
    const cells = [...card.querySelectorAll('.cal-cell:not(.cal-pad)')]
    const inMonth = cells.filter((c) => c.dataset.out !== '1')
    const outCells = cells.filter((c) => c.dataset.out === '1')
    return {
      title: card.querySelector('.dock-card-title')?.textContent ?? '',
      heading: card.querySelector('.cal-title')?.textContent ?? '',
      label: card.querySelector('.cal-label')?.textContent ?? '',
      chips: [...card.querySelectorAll('.cal-chip')].map((c) => c.textContent ?? ''),
      weekhead: card.querySelector('.cal-weeknum-head')?.textContent ?? '',
      weekdays: [...card.querySelectorAll('.cal-week:not(.cal-weeknum-head)')].map((w) => w.textContent),
      weeknums: [...card.querySelectorAll('.cal-weeknum')].map((w) => w.textContent ?? ''),
      cellCount: cells.length,
      pads: card.querySelectorAll('.cal-pad').length,
      outCount: outCells.length,
      today: cells.filter((c) => c.dataset.today === '1').map((c) => c.dataset.date),
      selected: cells.filter((c) => c.dataset.selected === '1').map((c) => c.dataset.date),
      written: cells.filter((c) => c.dataset.written === '1').map((c) => c.dataset.date),
      dates: cells.map((c) => c.dataset.date),
      inMonthDates: inMonth.map((c) => c.dataset.date),
      outDates: outCells.map((c) => c.dataset.date),
    }
  })
  assert(!before.missing, '默认左槽应有日历卡（派生卡，靠 cards 里的 `calendar`）')
  assert(before.weekdays.join(',') === '一,二,三,四,五,六,日', `表头应周一起始：${before.weekdays.join(',')}`)
  assert(before.weekhead === '周', `周号列头应为「周」：${JSON.stringify(before.weekhead)}`)
  assert(before.weeknums.length === 6, `六整周应各有周号：${JSON.stringify(before.weeknums)}`)
  assert(before.cellCount === 42 && before.pads === 0, `六整周 42 格、邻月弱化而非留空：${JSON.stringify({ cells: before.cellCount, pads: before.pads })}`)
  assert(before.today.length === 1, `今天应恰好有一格被标出：${JSON.stringify(before.today)}`)
  assert(before.selected.length === 1 && before.selected[0] === before.today[0], `初始选中日应是今天且只有一格：${JSON.stringify(before.selected)}`)

  const y = Number(before.today[0].slice(0, 4))
  const m = Number(before.today[0].slice(5, 7))
  const d = Number(before.today[0].slice(8, 10))
  const ym = `${y}-${String(m).padStart(2, '0')}`
  const days = new Date(y, m, 0).getDate()
  assert(before.outCount === 42 - days, `邻月弱化格应是 ${42 - days} 个：${before.outCount}`)
  assert(before.inMonthDates.length === days, `${ym} 应有 ${days} 个本月格：${before.inMonthDates.length}`)
  assert(before.inMonthDates.every((x) => x.startsWith(ym)), `本月格都应落在 ${ym}：${before.inMonthDates.slice(0, 3)}`)
  assert(before.outDates.every((x) => !x.startsWith(ym)), `邻月格不应落在 ${ym}：${before.outDates.slice(0, 3)}`)
  const firstOffset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  assert(before.dates.indexOf(`${ym}-01`) === firstOffset, `1 号应落在周一起始的第 ${firstOffset} 格：${before.dates.indexOf(`${ym}-01`)}`)

  const expectedWeeks = Array.from({ length: 6 }, (_, i) => String(isoWeek(before.dates[i * 7])))
  assert(before.weeknums.join(',') === expectedWeeks.join(','), `周号应按每行周一算 ISO 周：${before.weeknums.join(',')} vs ${expectedWeeks.join(',')}`)

  const q = Math.floor((m - 1) / 3) + 1
  assert(before.heading === `${m}月${d}日`, `大字日期标题应是选中日：${before.heading}`)
  const wantChips = [String(y), `Q${q}`, `${m}月`, `第 ${isoWeek(before.today[0])} 周`]
  assert(before.chips.join('|') === wantChips.join('|'), `年/季/月/周信息格应跟着选中日：${before.chips.join('|')} vs ${wantChips.join('|')}`)
  assert(before.label === `${m}月`, `月份信息格同时是年月快跳入口：${before.label}`)

  // ③ 写过的那天要有标记（种子库里今天一定写过）
  assert(before.written.length >= 1, `有内容的日期必须标出来（否则日历只剩数字）：${JSON.stringify(before.written)}`)
  assert(before.written.includes(before.today[0]), `今天写过，应带 written 标记：${JSON.stringify(before.written)}`)

  // ③b 标记点在每格底部水平居中、住独立点带、不出格也不压日期/农历
  const dots = await page.evaluate(() => {
    const out = []
    for (const cell of document.querySelectorAll('#dock-left .cal-cell[data-date]')) {
      const dot = cell.querySelector('.cal-dot')
      if (!dot) continue
      const cr = cell.getBoundingClientRect()
      const dr = dot.getBoundingClientRect()
      const lunar = cell.querySelector('.cal-lunar')
      const lr = lunar && getComputedStyle(lunar).display !== 'none' ? lunar.getBoundingClientRect() : null
      out.push({
        date: cell.dataset.date,
        dx: +(dr.left + dr.width / 2 - (cr.left + cr.width / 2)).toFixed(2),
        bottomGap: +(cr.bottom - dr.bottom).toFixed(2),
        inside:
          dr.left >= cr.left - 0.5 && dr.right <= cr.right + 0.5 && dr.top >= cr.top - 0.5 && dr.bottom <= cr.bottom + 0.5,
        belowLunar: lr ? dr.top >= lr.bottom - 0.5 : true,
      })
    }
    return out
  })
  assert(dots.length >= 1, `写过的那天应真的画一颗点：${JSON.stringify(dots)}`)
  const misplaced = dots.filter((x) => Math.abs(x.dx) > 0.6 || x.bottomGap < 1 || !x.inside || !x.belowLunar)
  assert(misplaced.length === 0, `标记点应在每格底部水平居中、独立点带、不出格不压字：${JSON.stringify(misplaced)}`)

  // ④ 点一个**没写过**的本月日期 ⇒ 中心槽换成那天的空天壳；选中态/标题跟着走
  const blank = before.inMonthDates.find((x) => x !== before.today[0] && !before.written.includes(x))
  assert(blank, `本月应有一个没写过的日期可点：${JSON.stringify(before.written)}`)
  await page.locator(`#dock-left .cal-cell[data-date="${blank}"]`).click()
  await page.waitForTimeout(450)
  const openedShell = await page.evaluate((x) => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const cell = card?.querySelector(`.cal-cell[data-date="${x}"]`)
    const bm = Number(x.slice(5, 7))
    const bd = Number(x.slice(8, 10))
    return {
      written: cell?.dataset.written === '1',
      selected: card?.querySelectorAll('.cal-cell[data-selected="1"]').length === 1 && cell?.dataset.selected === '1',
      heading: card?.querySelector('.cal-title')?.textContent ?? '',
      wantHeading: `${bm}月${bd}日`,
      shell: document.querySelector('#editor .sec[data-shell]')?.dataset.shell ?? '',
      day: Boolean(window.__qua.__editor.store.blocks.find((b) => b.props?._date === x)),
    }
  }, blank)
  assert(openedShell.shell === blank && !openedShell.day, `点没写过的日期应开空天壳、不写库：${JSON.stringify(openedShell)}`)
  assert(!openedShell.written, `只是点开空天不该点亮「写过」圆点：${JSON.stringify(openedShell)}`)
  assert(openedShell.selected && openedShell.heading === openedShell.wantHeading, `点格应更新选中态与大字日期：${JSON.stringify(openedShell)}`)
  // 选中态/今天/跨月都只换颜色，不改格子尺寸或位置
  const geo = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const cells = [...(card?.querySelectorAll('.cal-cell[data-date]') ?? [])]
    const sizes = new Set(cells.map((c) => {
      const r = c.getBoundingClientRect()
      return `${r.width.toFixed(1)}x${r.height.toFixed(1)}`
    }))
    const pick = (sel) => card?.querySelector(sel)
    const sel = pick('.cal-cell[data-selected="1"]')
    const today = pick('.cal-cell[data-today="1"]')
    const out = pick('.cal-cell[data-out="1"]')
    const same = (el) => {
      if (!el || !sel) return false
      const r = el.getBoundingClientRect()
      const sr = sel.getBoundingClientRect()
      return Math.abs(r.width - sr.width) < 0.05 && Math.abs(r.height - sr.height) < 0.05
    }
    return { sizes: [...sizes], selected: sel?.dataset.date ?? '', today: today?.dataset.date ?? '', out: out?.dataset.date ?? '', same: same(today) && same(out) }
  })
  assert(
    geo.sizes.length === 1 && geo.same && geo.selected !== geo.today && geo.out !== '',
    `选中/今天/跨月不应偏移尺寸：${JSON.stringify(geo)}`,
  )
  await page.locator(`#editor .sec[data-shell="${blank}"] .shell-row`).click()
  await page.waitForTimeout(400)
  await page.keyboard.type('日历落笔')
  await page.waitForTimeout(450)
  const after = await page.evaluate((x) => {
    const cell = document.querySelector(`#dock-left .cal-cell[data-date="${x}"]`)
    return {
      written: cell?.dataset.written === '1',
      dot: Boolean(cell?.querySelector('.cal-dot')),
      day: Boolean(window.__qua.__editor.store.blocks.find((b) => b.props?._date === x)),
    }
  }, blank)
  assert(after.written && after.dot && after.day, `落笔写了才标成「写过」并画圆点：${JSON.stringify(after)}`)

  // 邻月弱化格可点：点它 ＝ 去那天并把屏幕翻到它所在的月
  const outDate = before.outDates[0]
  assert(outDate, '前置：应有邻月弱化格可点')
  await page.locator(`#dock-left .cal-cell[data-date="${outDate}"]`).click()
  await page.waitForTimeout(450)
  const outClicked = await page.evaluate((x) => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const cell = card?.querySelector(`.cal-cell[data-date="${x}"]`)
    return {
      selected: cell?.dataset.selected === '1' && cell?.dataset.out !== '1',
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      shell: document.querySelector('#editor .sec[data-shell]')?.dataset.shell ?? '',
    }
  }, outDate)
  assert(
    outClicked.selected && outClicked.label === `${Number(outDate.slice(5, 7))}月` && outClicked.shell === outDate,
    `点邻月弱化格应选中它、开到该月并打开那天：${JSON.stringify(outClicked)}`,
  )
  await page.locator('#dock-left .cal-today').click()
  await page.waitForTimeout(200)
  const backToday = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    return {
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      selected: card?.querySelector('.cal-cell[data-selected="1"]')?.dataset.date ?? '',
      today: card?.querySelector('.cal-cell[data-today="1"]')?.dataset.date ?? '',
    }
  })
  assert(
    backToday.label === before.label && backToday.selected === before.today[0] && backToday.today === before.today[0],
    `顶部「今天」应回到本月并选中今天：${JSON.stringify(backToday)}`,
  )

  /**
   * ⑤ 五个跳转入口、无边框减块排版、键盘/Esc/外点/焦点返回/窄屏避边：
   *   1) 顶部大日期（统一日期跳转：选年/月/日 + 今天 + 写过点标记）
   *   2) 年（十年格 + 闰日夹日 2024-02-29 → 2025-02-28）
   *   3) 季度（跨年 + Q1..Q4 范围 + 月末夹日 2026-03-31 → 2027-04-30）
   *   4) 月（12 月格 + 年份切十年格 + 月末夹日 2026-01-31 → 2026-02-28 + 回到本月）
   *   5) ISO 周（含日期范围 + 跨年周 2026 W53 → 2027-01-03、2026 W01 → 2025-12-29）
   */
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  await page.waitForTimeout(120)
  const far = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const chips = [...(card?.querySelectorAll('.cal-chip') ?? [])]
    return {
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      heading: card?.querySelector('.cal-title')?.textContent ?? '',
      month: card?.querySelector('.cal-cell[data-date]:not([data-out="1"])')?.dataset.date?.slice(0, 7) ?? '',
      chipTags: chips.map((c) => c.tagName),
      chipBg: chips.map((c) => getComputedStyle(c).backgroundColor),
      titleTag: card?.querySelector('.cal-title')?.tagName ?? '',
    }
  })
  assert(far.label !== before.label && far.month && far.heading !== before.heading, `← → 应真的翻月且日期抬头跟上：${JSON.stringify({ far, was: before })}`)
  assert(
    far.titleTag === 'BUTTON' && far.chipTags.every((tag) => tag === 'BUTTON'),
    `顶部大日期与年/季/月/周四个标签都应是可点击按钮：${JSON.stringify(far)}`,
  )
  assert(
    far.chipBg.every((bg) => bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent'),
    `年/季/月/周在静置态不应带灰色色块底：${JSON.stringify(far.chipBg)}`,
  )
  // 去掉刷新按钮：数据变更自动更新已由上面「落笔即补点」验证；卡头只保留今天与翻月
  const noRefresh = await page.evaluate(() => ({
    refresh: document.querySelectorAll('#dock-left .cal-refresh').length,
    actions: [...document.querySelectorAll('#dock-left .cal-actions > button')].map((b) => b.className),
  }))
  assert(
    noRefresh.refresh === 0 && noRefresh.actions.length === 3,
    `不应再有刷新按钮，卡头保留今天/翻月三颗：${JSON.stringify(noRefresh)}`,
  )

  // ④a 月份入口：开 12 月格 → 切十年格 → 选年回月格 → 选月落地 → 回到本月 → 再点收起
  await page.locator('#dock-left .cal-chip-month').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-month', { timeout: 3000 })
  const opened = await page.evaluate(() => {
    const pop = document.querySelector('.popover.datepick-pop')
    const root = pop?.querySelector('.cal-jump-month')
    const units = [...(root?.querySelectorAll('.datepick-unit') ?? [])]
    return {
      months: units.length,
      current: units.filter((u) => u.dataset.current === '1').map((u) => u.dataset.date ?? ''),
      year: root?.querySelector('.cal-jump-year')?.textContent ?? '',
      aria: root?.querySelector('.cal-jump-year')?.getAttribute('aria-expanded') ?? '',
      foot: root?.querySelector('.cal-jump-today')?.textContent ?? '',
      overflow: pop ? pop.scrollWidth > pop.clientWidth : null,
      role: pop?.getAttribute('role') ?? '',
    }
  })
  assert(opened.role === 'dialog' && opened.months === 12, `月份入口应开 12 个月格：${JSON.stringify(opened)}`)
  assert(
    opened.current.length === 1 && opened.current[0].startsWith(far.month),
    `月份浮窗开窗应高亮当前选中月：${JSON.stringify({ far, opened })}`,
  )
  assert(opened.year.includes(far.month.slice(0, 4)) && opened.aria === 'false', `头部应显示当前年并可切年格：${JSON.stringify(opened)}`)
  assert(opened.foot && opened.overflow === false, `底部应有回到本月且不横向溢出：${JSON.stringify(opened)}`)

  const farYear = far.month.slice(0, 4)
  await page.locator('.cal-jump .cal-jump-year').click()
  await page.waitForTimeout(150)
  const yearView = await page.evaluate(() => {
    const root = document.querySelector('.cal-jump')
    const units = [...(root?.querySelectorAll('.datepick-unit') ?? [])]
    return {
      count: units.length,
      years: units.map((u) => u.textContent ?? ''),
      current: units.find((u) => u.dataset.current === '1')?.textContent ?? '',
      range: root?.querySelector('.cal-jump-year')?.textContent ?? '',
      aria: root?.querySelector('.cal-jump-year')?.getAttribute('aria-expanded') ?? '',
    }
  })
  assert(yearView.count === 10 && yearView.aria === 'true', `年份开关应切十年格（10 个年格）：${JSON.stringify(yearView)}`)
  const [decadeStart, decadeEnd] = yearView.range.split('–').map(Number)
  assert(
    yearView.current === farYear && Number(farYear) >= decadeStart && Number(farYear) <= decadeEnd,
    `年格应落在当前十年并高亮正在看的那一年：${JSON.stringify({ farYear, yearView })}`,
  )

  const pickedYear = yearView.years.find((x) => x !== farYear)
  assert(pickedYear, `年格应含另一年可跳：${JSON.stringify(yearView)}`)
  await page.locator(`.cal-jump .datepick-unit[data-date="${pickedYear}-01-01"]`).click()
  await page.waitForTimeout(150)
  const backMonth = await page.evaluate(() => {
    const root = document.querySelector('.cal-jump')
    const mid = root?.querySelector('.cal-jump-year')
    return {
      months: root?.querySelectorAll('.datepick-unit').length ?? 0,
      year: mid?.textContent ?? '',
      focusInPop: Boolean(root && document.activeElement && root.contains(document.activeElement)),
    }
  })
  assert(backMonth.months === 12 && backMonth.year.includes(pickedYear), `选完年应回月份格且头部换成该年：${JSON.stringify(backMonth)}`)
  assert(backMonth.focusInPop, `选完年焦点应留在浮窗内（键盘不丢）：${JSON.stringify(backMonth)}`)

  const wantMonth = `${pickedYear}-03`
  await page.locator(`.cal-jump .datepick-unit[data-date="${wantMonth}-01"]`).click()
  await page.waitForTimeout(200)
  const jumped = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    return {
      popovers: document.querySelectorAll('.popover.datepick-pop').length,
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      month: card?.querySelector('.cal-cell[data-date]:not([data-out="1"])')?.dataset.date?.slice(0, 7) ?? '',
      focusBack: document.activeElement === card?.querySelector('.cal-chip-month'),
    }
  })
  assert(jumped.popovers === 0 && jumped.month === wantMonth && jumped.focusBack, `选月应关浮层、切月并把焦点还回触发按钮：${JSON.stringify({ wantMonth, jumped })}`)

  // 底部回到本月
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  await page.waitForTimeout(100)
  await page.locator('#dock-left .cal-chip-month').click()
  await page.waitForSelector('.cal-jump-today', { timeout: 3000 })
  await page.locator('.cal-jump-today').click()
  await page.waitForTimeout(180)
  const todayBack = await page.evaluate(() => ({
    popovers: document.querySelectorAll('.popover.datepick-pop').length,
    label: document.querySelector('#dock-left .cal-label')?.textContent ?? '',
    month: document.querySelector('#dock-left .dock-card[data-card-id="calendar"] .cal-cell[data-date]:not([data-out="1"])')?.dataset.date?.slice(0, 7) ?? '',
  }))
  assert(
    todayBack.popovers === 0 && todayBack.label === before.label && todayBack.month === before.today[0].slice(0, 7),
    `底部回到本月应关闭浮层并把卡切回本月：${JSON.stringify({ before: before.label, todayBack })}`,
  )

  // 同触发器再点收起
  await page.locator('#dock-left .cal-chip-month').click()
  await page.waitForSelector('.cal-jump-month', { timeout: 3000 })
  await page.locator('#dock-left .cal-chip-month').click()
  await page.waitForTimeout(150)
  assert((await page.locator('.popover.datepick-pop').count()) === 0, '同一月份按钮再点一次应收起浮窗')

  // ④b 统一日期跳转（顶部大日期）：先切到 2024-02-29（闰日），测试顶部大日期选年/月/日与写过点标记
  const cardState = () =>
    page.evaluate(() => {
      const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
      return {
        heading: card?.querySelector('.cal-title')?.textContent ?? '',
        chips: [...(card?.querySelectorAll('.cal-chip') ?? [])].map((c) => c.textContent ?? ''),
        selected: card?.querySelector('.cal-cell[data-selected="1"]')?.dataset.date ?? '',
        month: card?.querySelector('.cal-cell[data-date]:not([data-out="1"])')?.dataset.date?.slice(0, 7) ?? '',
      }
    })

  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-date', { timeout: 3000 })
  const datePop = await page.evaluate(() => {
    const pop = document.querySelector('.cal-jump-date')
    return {
      yearBtn: pop?.querySelector('.cal-jump-year')?.textContent ?? '',
      monthBtn: pop?.querySelector('.cal-jump-month')?.textContent ?? '',
      days: pop?.querySelectorAll('.cal-cell:not(.cal-pad)').length ?? 0,
      dots: pop?.querySelectorAll('.cal-dot').length ?? 0,
      todayBtn: pop?.querySelector('.cal-jump-today')?.textContent ?? '',
    }
  })
  assert(datePop.yearBtn && datePop.monthBtn && datePop.days === 42 && datePop.dots >= 1 && datePop.todayBtn, `顶部大日期应开统一日期跳转浮窗（含年月/日格/点标记/今天）：${JSON.stringify(datePop)}`)

  // 在统一日期跳转里选 2024 年 → 2 月 → 29 日（闰日）
  await page.locator('.cal-jump-date .cal-jump-year').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2024-01-01"]').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .cal-jump-month').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2024-02-01"]').click()
  await page.waitForTimeout(150)
  await page.locator('.cal-jump-date .cal-cell[data-date="2024-02-29"]').click()
  await page.waitForTimeout(200)
  const leapPicked = await cardState()
  assert(
    leapPicked.selected === '2024-02-29' && leapPicked.heading === '2月29日' && leapPicked.chips.join('|') === '2024|Q1|2月|第 9 周',
    `统一日期跳转选中 2024-02-29 应同步标题/网格/目标日期：${JSON.stringify(leapPicked)}`,
  )

  // ④c 年份入口：2024-02-29 点年份切到 2025 → 闰日夹日到 2025-02-28
  await page.locator('#dock-left .cal-chip-year').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-year', { timeout: 3000 })
  const yearCur = await page.evaluate(() => document.querySelector('.cal-jump-year .datepick-unit[data-current="1"]')?.textContent ?? '')
  assert(yearCur === '2024', `年份浮窗应清楚高亮当前年份 2024：${yearCur}`)
  await page.locator('.cal-jump-year .datepick-unit[data-date="2025-01-01"]').click()
  await page.waitForTimeout(200)
  const clampedLeap = await cardState()
  assert(
    clampedLeap.selected === '2025-02-28' && clampedLeap.heading === '2月28日' && clampedLeap.chips.join('|') === '2025|Q1|2月|第 9 周',
    `闰日 2024-02-29 切 2025 年应夹到 2025-02-28：${JSON.stringify(clampedLeap)}`,
  )

  // ④d 月份月末夹日 + 季度入口（跨年 + 月末夹日）
  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.cal-jump-date', { timeout: 3000 })
  await page.locator('.cal-jump-date .cal-jump-month').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2025-03-01"]').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .cal-cell[data-date="2025-03-31"]').click()
  await page.waitForTimeout(180)
  assert((await cardState()).selected === '2025-03-31', '前置：应已选中 2025-03-31')

  await page.locator('#dock-left .cal-chip-quarter').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-quarter', { timeout: 3000 })
  const qInfo = await page.evaluate(() => ({
    count: document.querySelectorAll('.cal-jump-quarter .cal-pick-quarter').length,
    current: document.querySelector('.cal-jump-quarter .cal-pick-quarter[data-current="1"]')?.dataset.quarter ?? '',
    ranges: [...document.querySelectorAll('.cal-jump-quarter .cal-pick-quarter-range')].map((x) => x.textContent ?? ''),
  }))
  assert(qInfo.count === 4 && qInfo.current === '1' && qInfo.ranges[1] === '4–6月', `季度浮窗应展示 Q1..Q4 与月范围并高亮 Q1：${JSON.stringify(qInfo)}`)
  // 跨年到 2026 并选 Q2（4月）→ 31 号夹到 2026-04-30
  await page.locator('.cal-jump-quarter .cal-nav').last().click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-quarter .cal-pick-quarter[data-quarter="2"]').click()
  await page.waitForTimeout(200)
  const qJumped = await cardState()
  assert(
    qJumped.selected === '2026-04-30' && qJumped.heading === '4月30日' && qJumped.chips.join('|') === '2026|Q2|4月|第 18 周',
    `跨年选 Q2 应夹日到 2026-04-30：${JSON.stringify(qJumped)}`,
  )

  // ④e ISO 周入口：含日期范围、跨年周（2026 W53 → 2027-01-03；2026 W01 → 2025-12-29）
  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.cal-jump-date', { timeout: 3000 })
  await page.locator('.cal-jump-date .cal-jump-month').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2026-12-01"]').click()
  await page.waitForTimeout(120)
  await page.locator('.cal-jump-date .cal-cell[data-date="2026-12-20"]').click()
  await page.waitForTimeout(180)
  assert((await cardState()).selected === '2026-12-20', '前置：应已选中 2026-12-20（周日）')

  await page.locator('#dock-left .cal-chip-week').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-week', { timeout: 3000 })
  const wInfo = await page.evaluate(() => ({
    rows: document.querySelectorAll('.cal-jump-week .cal-weekpick-row').length,
    current: document.querySelector('.cal-jump-week .cal-weekpick-row[data-current="1"]')?.dataset.week ?? '',
    w53Range: document.querySelector('.cal-jump-week .cal-weekpick-row[data-week="53"] .cal-weekpick-range')?.textContent ?? '',
  }))
  assert(wInfo.rows === 53 && wInfo.current === '51' && wInfo.w53Range.includes('2026-12-28') && wInfo.w53Range.includes('2027-01-03'), `ISO 周浮窗应含 53 周与跨年日期范围：${JSON.stringify(wInfo)}`)
  await page.locator('.cal-jump-week .cal-weekpick-row[data-week="53"]').click()
  await page.waitForTimeout(200)
  const wCross = await cardState()
  assert(
    wCross.selected === '2027-01-03' && wCross.heading === '1月3日' && wCross.chips.join('|') === '2027|Q1|1月|第 53 周',
    `选跨年 ISO 周 W53 应同步为 2027-01-03（年2027、第53周）：${JSON.stringify(wCross)}`,
  )

  // 反向跨年周：切回 2026-01-05（周一）→ 选 2026 W01（2025-12-29–2026-01-04）→ 落到 2025-12-29（日期年份 2025 + 第 1 周）
  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.cal-jump-date', { timeout: 3000 })
  await page.locator('.cal-jump-date .cal-jump-month').click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .cal-nav').first().click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2026-01-01"]').click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .cal-cell[data-date="2026-01-05"]').click()
  await page.waitForTimeout(150)
  await page.locator('#dock-left .cal-chip-week').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-week', { timeout: 3000 })
  await page.locator('.cal-jump-week .cal-weekpick-row[data-week="1"]').click()
  await page.waitForTimeout(180)
  const wBackCross = await cardState()
  assert(
    wBackCross.selected === '2025-12-29' && wBackCross.heading === '12月29日' && wBackCross.chips.join('|') === '2025|Q4|12月|第 1 周',
    `选跨年 ISO 周 2026 W01 应同步为 2025-12-29（日期年份 2025 + 第 1 周）：${JSON.stringify(wBackCross)}`,
  )

  // 月份月末夹日：2026-01-31 点月份切 2 月 → 夹到 2026-02-28
  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.cal-jump-date', { timeout: 3000 })
  await page.locator('.cal-jump-date .cal-jump-month').click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .cal-nav').last().click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .datepick-unit[data-date="2026-01-01"]').click()
  await page.waitForTimeout(100)
  await page.locator('.cal-jump-date .cal-cell[data-date="2026-01-31"]').click()
  await page.waitForTimeout(150)
  await page.locator('#dock-left .cal-chip-month').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-month', { timeout: 3000 })
  await page.locator('.cal-jump-month .datepick-unit[data-date="2026-02-01"]').click()
  await page.waitForTimeout(180)
  const mClamped = await cardState()
  assert(
    mClamped.selected === '2026-02-28' && mClamped.heading === '2月28日',
    `月末 2026-01-31 切 2 月应夹日到 2026-02-28：${JSON.stringify(mClamped)}`,
  )

  // ④f 键盘导航（方向键移动 + Enter 确认 / Esc 取消焦点返回）与外点关闭
  await page.locator('#dock-left .cal-chip-year').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('.popover.datepick-pop .cal-jump-year', { timeout: 3000 })
  await page.waitForFunction(
    () => document.activeElement?.matches('.popover.datepick-pop .datepick-unit[data-current="1"]'),
    null,
    { timeout: 3000 },
  )
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(180)
  const keyPicked = await cardState()
  const keyFocusBack = await page.evaluate(() => document.activeElement === document.querySelector('#dock-left .cal-chip-year'))
  assert(keyPicked.selected === '2027-02-28' && keyFocusBack, `键盘方向键+Enter 应选定 2027-02-28 并归还焦点：${JSON.stringify({ keyPicked, keyFocusBack })}`)

  await page.locator('#dock-left .cal-chip-year').focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('.popover.datepick-pop .cal-jump-year', { timeout: 3000 })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  const escClosed = await page.evaluate(() => ({
    popovers: document.querySelectorAll('.popover.datepick-pop').length,
    focusReturned: document.activeElement === document.querySelector('#dock-left .cal-chip-year'),
  }))
  assert(escClosed.popovers === 0 && escClosed.focusReturned, `Esc 应关浮窗并将焦点还回触发按钮：${JSON.stringify(escClosed)}`)

  await page.locator('#dock-left .cal-chip-quarter').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-quarter', { timeout: 3000 })
  await page.mouse.click(720, 450)
  await page.waitForTimeout(150)
  assert((await page.locator('.popover.datepick-pop').count()) === 0, '外点应关闭日历浮窗')

  // 用顶部大日期「今天」一键回到今天
  await page.locator('#dock-left .cal-title').click()
  await page.waitForSelector('.cal-jump-date .cal-jump-today', { timeout: 3000 })
  await page.locator('.cal-jump-date .cal-jump-today').click()
  await page.waitForTimeout(180)
  assert((await cardState()).selected === before.today[0], '统一日期跳转「今天」应回到今天')

  // 窄面板（800px 视口 ⇒ 两槽锁 180）：五入口与三颗导航仍可见、不溢出、不互相压住，浮窗避边不越界
  await page.setViewportSize({ width: 800, height: 900 })
  await page.waitForTimeout(250)
  await page.locator('#dock-left .cal-chip-week').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump-week', { timeout: 3000 })
  const narrowPop = await page.evaluate(() => {
    const pop = document.querySelector('.popover.datepick-pop')
    const r = pop?.getBoundingClientRect()
    return r
      ? {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          vw: window.innerWidth,
          vh: window.innerHeight,
          overflow: pop.scrollWidth > pop.clientWidth + 1,
        }
      : null
  })
  assert(
    narrowPop && narrowPop.left >= 7.5 && narrowPop.right <= narrowPop.vw - 7.5 && narrowPop.top >= 7.5 && narrowPop.bottom <= narrowPop.vh - 7.5 && !narrowPop.overflow,
    `窄屏下周浮窗应避边不越界且不横向溢出：${JSON.stringify(narrowPop)}`,
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  const narrow = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const head = card.querySelector('.cal-head-card')
    const title = card.querySelector('.cal-title')
    const actions = card.querySelector('.cal-actions')
    const grid = card.querySelector('.cal-grid')
    const cell = card.querySelector('.cal-cell[data-date]:not(.cal-pad)')
    const rect = (el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height }
    }
    const cardRect = card.getBoundingClientRect()
    const titleRect = rect(title)
    const actionsRect = rect(actions)
    const buttons = [...card.querySelectorAll('.cal-actions > button')].map((b) => ({ cls: b.className, ...rect(b) }))
    return {
      dockW: document.querySelector('#dock-left').getBoundingClientRect().width,
      defaultW:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-dock-w-left')),
      centerW:document.querySelector('#dock-center').getBoundingClientRect().width,
      viewport:innerWidth,
      cardOverflow: card.scrollWidth > card.clientWidth + 1,
      headOverflow: head.scrollWidth > head.clientWidth + 1,
      gridOverflow: grid.scrollWidth > grid.clientWidth + 1,
      cardRight: cardRect.right,
      titleInside: titleRect.left >= cardRect.left - 1 && titleRect.right <= cardRect.right + 1,
      actionsInside: actionsRect.left >= cardRect.left - 1 && actionsRect.right <= cardRect.right + 1,
      noOverlap: titleRect.right <= actionsRect.left + 1 || actionsRect.top >= titleRect.bottom - 1,
      buttons: buttons.map((b) => ({ cls: b.cls, visible: b.w > 0 && b.h > 0, inside: b.left >= cardRect.left - 1 && b.right <= cardRect.right + 1 })),
      cells: card.querySelectorAll('.cal-cell:not(.cal-pad)').length,
      weekCol: grid.dataset.weeknums ?? null,
      weekVisible: (() => {
        const w = card.querySelector('.cal-weeknum')
        return Boolean(w) && getComputedStyle(w).display !== 'none' && w.getBoundingClientRect().width > 0
      })(),
      weekHeadVisible: (() => {
        const w = card.querySelector('.cal-weeknum-head')
        return Boolean(w) && getComputedStyle(w).display !== 'none' && w.getBoundingClientRect().width > 0
      })(),
      lunarLine: grid.dataset.lunarLine ?? null,
      lunarVisible: (() => {
        const l = card.querySelector('.cal-lunar')
        return Boolean(l) && getComputedStyle(l).display !== 'none' && l.getBoundingClientRect().width > 0
      })(),
      cellW: cell.getBoundingClientRect().width,
      titleFont: getComputedStyle(title).fontSize,
    }
  })
  assert(Math.abs(narrow.dockW - narrow.defaultW)<=1 && Math.abs(narrow.centerW-narrow.viewport)<=1, `前置：800px 视口覆盖左槽保持默认宽，中心铺满：${narrow.dockW}`)
  assert(!narrow.cardOverflow && !narrow.headOverflow && !narrow.gridOverflow, `窄面板不该横向溢出：${JSON.stringify(narrow)}`)
  assert(narrow.titleInside && narrow.actionsInside && narrow.noOverlap, `窄面板标题与导航应各在其位、不互压：${JSON.stringify(narrow)}`)
  assert(
    narrow.buttons.length === 3 && narrow.buttons.every((b) => b.visible && b.inside),
    `窄面板三颗导航（今天/←/→）应全部可见且不出卡：${JSON.stringify(narrow.buttons)}`,
  )
  assert(
    narrow.weekCol === '1' && narrow.weekVisible && narrow.weekHeadVisible && narrow.lunarLine === '1' && narrow.lunarVisible,
    `236px 覆盖槽按实际可用格宽显示周号和农历；180px边界由A21b实测：${JSON.stringify(narrow)}`,
  )
  assert(narrow.cells === 42 && narrow.cellW > 0, `窄面板仍保持 7 列（42 格都有宽）：${JSON.stringify(narrow)}`)

  const monthBefore = (await cardState()).selected.slice(0,7)
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  const monthAfter = (await cardState()).selected.slice(0,7)
  assert(monthAfter !== monthBefore,'覆盖层真实鼠标前进导航可达')
  await ctx.close()
  return `日历 ${before.heading}｜${before.cellCount} 格（弱化 ${before.outCount}）＋周号 ${before.weeknums[0]}–${before.weeknums[5]}；信息格 ${before.chips.join('/')}；点 ${blank} ⇒ 选中＋打开＋落笔标点；邻月格 ${outDate} ⇒ 翻月选中；快跳选 ${wantMonth}、今天/底部回本月、再点收起；窄栏 ${Math.round(narrow.dockW)}px 三键不溢出、周号/农历按实测显示（格宽 ${narrow.cellW.toFixed(1)}px）`
})

/* ---------------------------------------------------------------- A21b */

await check('A21b 日历日格自适应：180/260/宽槽与缩放按实际格宽高显隐；节日降农历、农历整版隐藏；英文只公历', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(450)

  const setWidth = async (width) => {
    await page.evaluate((w) => document.getElementById('app').style.setProperty('--dock-left-w', `${w}px`), width)
    await page.waitForTimeout(280)
  }
  const goMonth = async (ym) => {
    const year = ym.slice(0, 4)
    await page.locator('#dock-left .cal-label').click()
    await page.waitForSelector('.popover.datepick-pop .cal-jump', { timeout: 3000 })
    await page.locator('.cal-jump .cal-jump-year').click()
    await page.waitForTimeout(140)
    for (let i = 0; i < 20; i++) {
      if ((await page.locator(`.cal-jump .datepick-unit[data-date="${year}-01-01"]`).count()) > 0) break
      const range = (await page.locator('.cal-jump .cal-jump-year').textContent()) ?? ''
      const start = Number(range.split('–')[0])
      await page.locator('.cal-jump .cal-nav').nth(Number(year) < start ? 0 : 1).click()
      await page.waitForTimeout(100)
    }
    await page.locator(`.cal-jump .datepick-unit[data-date="${year}-01-01"]`).click()
    await page.waitForTimeout(140)
    await page.locator(`.cal-jump .datepick-unit[data-date="${ym}-01"]`).click()
    await page.waitForTimeout(320)
  }
  const probe = (date) =>
    page.evaluate((d) => {
      const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
      const grid = card?.querySelector('.cal-grid')
      const cell = card?.querySelector(`.cal-cell[data-date="${d}"]`)
      const lunar = cell?.querySelector('.cal-lunar')
      const festival = cell?.querySelector('.cal-festival')
      const visible = (el) => Boolean(el) && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0
      const inside = (s, c) => {
        const sr = s.getBoundingClientRect()
        const cr = c.getBoundingClientRect()
        return sr.left >= cr.left - 0.5 && sr.right <= cr.right + 0.5 && sr.top >= cr.top - 0.5 && sr.bottom <= cr.bottom + 0.5
      }
      const all = [...(card?.querySelectorAll('.cal-cell[data-date]') ?? [])]
      const badBoxes = all.filter((c) =>
        [...c.querySelectorAll('.cal-day,.cal-lunar,.cal-festival')].some((s) => visible(s) && !inside(s, c)),
      ).length
      const truncated = all.filter((c) =>
        [...c.querySelectorAll('.cal-lunar,.cal-festival')].some((s) => {
          if (!visible(s)) return false
          const sr = s.getBoundingClientRect()
          const cr = c.getBoundingClientRect()
          return s.scrollWidth > s.clientWidth + 1 || sr.width > cr.width - 7.5
        }),
      ).length
      const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : 0
      return {
        day: cell?.querySelector('.cal-day')?.textContent ?? '',
        lunar: lunar?.textContent ?? '',
        lunarVisible: visible(lunar),
        festival: festival?.textContent ?? '',
        festivalVisible: visible(festival),
        festivalLine: grid?.dataset.festivalLine ?? null,
        lunarLine: grid?.dataset.lunarLine ?? null,
        weekCol: grid?.dataset.weeknums ?? null,
        weekVisible: visible(card?.querySelector('.cal-weeknum')),
        weekHeadVisible: visible(card?.querySelector('.cal-weeknum-head')),
        gridW: +(grid?.getBoundingClientRect().width ?? 0).toFixed(1),
        cellW: +(cell?.getBoundingClientRect().width ?? 0).toFixed(1),
        cellH: +(cell?.getBoundingClientRect().height ?? 0).toFixed(1),
        cells: all.length,
        cols,
        badBoxes,
        truncated,
        lunarHiddenAll: all.every((c) => {
          const l = c.querySelector('.cal-lunar')
          return !l || getComputedStyle(l).display === 'none'
        }),
      }
    }, date)

  // 2026-02：含春节（2026-02-17 正月）；默认 236 第二行共用一格：节日顶掉当天农历，其余日照常显示农历
  await goMonth('2026-02')
  const base236 = await probe('2026-02-17')
  const base236d18 = await probe('2026-02-18')
  assert(base236.day === '17' && base236.lunar === '' && base236.festival === '春节', `节日当天第二行应显示节日、农历让位：${JSON.stringify(base236)}`)
  assert(base236d18.lunar === '初二' && base236d18.festival === '', `非节日应照常显示农历：${JSON.stringify(base236d18)}`)
  assert(base236.weekCol === '1' && base236.weekVisible && base236.weekHeadVisible, `正常宽度默认显示周号整列：${JSON.stringify(base236)}`)
  assert(base236.festivalVisible && !base236.lunarVisible && base236d18.lunarVisible && !base236d18.festivalVisible, `默认宽度节日与农历各在各格显示：${JSON.stringify({ base236, base236d18 })}`)
  assert(base236.cells === 42 && base236.cols === 8 && base236.badBoxes === 0 && base236.truncated === 0, `默认宽度：7 日列+周号、无重叠/截断：${JSON.stringify(base236)}`)

  // 180：周号整列与农历都放不下 → 整列隐藏，公历仍 7 列 42 格
  await setWidth(180)
  const w180 = await probe('2026-02-17')
  assert(
    w180.weekCol === null && !w180.weekVisible && !w180.weekHeadVisible && w180.cols === 7,
    `180px 应隐藏周号整列并保持 7 日列：${JSON.stringify(w180)}`,
  )
  assert(
    w180.lunarLine === null && !w180.lunarVisible && w180.lunarHiddenAll,
    `180px 农历整版隐藏（不是逐格截断）：${JSON.stringify(w180)}`,
  )
  assert(w180.day === '17' && w180.cells === 42 && w180.badBoxes === 0 && w180.truncated === 0, `180px 公历 7 列仍完整：${JSON.stringify(w180)}`)

  // 260：周号恢复、节日/农历共用的第二行放得下；静止无属性抖动
  await setWidth(260)
  const w260 = await probe('2026-02-17')
  const w260d18 = await probe('2026-02-18')
  assert(w260.weekCol === '1' && w260.weekVisible && w260.cols === 8, `260px 应恢复周号列：${JSON.stringify(w260)}`)
  assert(w260.lunarLine === '1' && w260.festivalLine === '1' && w260.festivalVisible && !w260.lunarVisible && w260d18.lunarVisible, `260px 第二行节日/农历各显：${JSON.stringify({ w260, w260d18 })}`)
  assert(w260.badBoxes === 0 && w260.truncated === 0, `260px 第二行完整容纳不截断不重叠：${JSON.stringify(w260)}`)
  const stableMutations = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const grid = document.querySelector('#dock-left .cal-grid')
        let n = 0
        const mo = new MutationObserver((recs) => {
          n += recs.length
        })
        mo.observe(grid, { attributes: true, attributeFilter: ['data-weeknums', 'data-lunar-line', 'data-festival-line'] })
        setTimeout(() => {
          mo.disconnect()
          resolve(n)
        }, 420)
      }),
  )
  assert(stableMutations === 0, `静置后显隐属性不应抖动（防临界震荡）：${stableMutations}`)

  // 宽槽：节日与普通日农历都完整
  await setWidth(420)
  const w420 = await probe('2026-02-17')
  const w420d18 = await probe('2026-02-18')
  assert(w420.weekCol === '1' && w420.festivalLine === '1' && w420.festivalVisible && w420d18.lunarVisible, `宽槽显示周号+节日/农历：${JSON.stringify({ w420, w420d18 })}`)
  assert(w420.badBoxes === 0 && w420.truncated === 0, `宽槽不重叠不截断：${JSON.stringify(w420)}`)

  // 缩放：260 槽 + 1.25 倍视觉缩放（等效更窄的 CSS 可用宽）仍按实测裁决，不溢出
  await setWidth(260)
  await page.evaluate(() => {
    document.documentElement.style.zoom = '1.25'
  })
  await page.waitForTimeout(300)
  const zoom = await probe('2026-02-17')
  const zoomd18 = await probe('2026-02-18')
  assert(zoom.weekCol === '1' && zoom.festivalVisible && zoomd18.lunarVisible, `缩放后仍按实测格宽显示周号+节日/农历：${JSON.stringify({ zoom, zoomd18 })}`)
  assert(zoom.badBoxes === 0 && zoom.truncated === 0, `缩放后不重叠不截断：${JSON.stringify(zoom)}`)
  await page.evaluate(() => {
    document.documentElement.style.zoom = ''
  })
  await page.waitForTimeout(250)

  // 长节日（2026-10-01 国庆节）：格内用短名「国庆」进第二行，节日当天农历让位；非节日日照常农历
  await setWidth(300)
  await goMonth('2026-10')
  const oct300 = await probe('2026-10-01')
  const oct300d2 = await probe('2026-10-02')
  assert(oct300.festival === '国庆' && oct300.lunar === '', `节日当天第二行应是节日短名、农历让位：${JSON.stringify(oct300)}`)
  assert(oct300.festivalLine === '1' && oct300.festivalVisible && oct300d2.lunarVisible && oct300d2.lunar === '廿二', `300 槽节日与其余日农历各显：${JSON.stringify({ oct300, oct300d2 })}`)
  assert(oct300.badBoxes === 0 && oct300.truncated === 0, `节日仍不重叠不截断：${JSON.stringify(oct300)}`)
  await setWidth(420)
  const oct420 = await probe('2026-10-01')
  assert(oct420.festivalLine === '1' && oct420.festivalVisible && oct420.lunar === '', `宽槽国庆短名仍显示：${JSON.stringify(oct420)}`)

  // 三字农历（2025-07-25 闰六月）：260 槽农历整版隐藏（连两字格一起藏）；420 槽整版恢复
  await setWidth(260)
  await goMonth('2025-07')
  const leap260 = await probe('2025-07-25')
  assert(leap260.lunar === '闰六月', `前置：2025-07-25 农历应为闰六月：${JSON.stringify(leap260)}`)
  assert(leap260.lunarLine === null && leap260.lunarHiddenAll, `农历最长字串放不下应整版隐藏：${JSON.stringify(leap260)}`)
  assert(leap260.day === '25' && leap260.cells === 42 && leap260.badBoxes === 0, `农历隐藏后公历仍完整：${JSON.stringify(leap260)}`)
  await setWidth(420)
  const leap420 = await probe('2025-07-25')
  assert(leap420.lunarLine === '1' && leap420.lunarVisible, `宽槽闰六月完整容纳后显示：${JSON.stringify(leap420)}`)
  assert(leap420.badBoxes === 0 && leap420.truncated === 0, `宽槽闰六月不截断不重叠：${JSON.stringify(leap420)}`)

  await ctx.close()

  // 英文界面：日格只有公历数字，不生成农历/节日节点
  const enCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
  const en = await openPage(browser, enCtx, `${base}?locale=en`)
  await en.page.evaluate(() => window.__qua.quiet(true))
  await en.page.waitForTimeout(450)
  const enCells = await en.page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    const cells = [...(card?.querySelectorAll('.cal-cell:not(.cal-pad):not(.cal-weekrow)') ?? [])]
    return {
      cells: cells.length,
      lunar: card?.querySelectorAll('.cal-lunar').length ?? 0,
      festival: card?.querySelectorAll('.cal-festival').length ?? 0,
      firstChildren: cells[0] ? cells[0].children.length : 0,
      digitsOnly: cells.every((c) => /^\d+$/.test((c.querySelector('.cal-day')?.textContent ?? '').trim())),
    }
  })
  assert(enCells.cells >= 28, `英文日历应有日格：${JSON.stringify(enCells)}`)
  assert(
    enCells.lunar === 0 && enCells.festival === 0 && enCells.firstChildren === 1 && enCells.digitsOnly,
    `英文日格应只展示公历（无农历/节日节点）：${JSON.stringify(enCells)}`,
  )
  await en.ctx.close()

  return `2026-02-17：默认 ${base236.gridW}px 周号+农历（节日藏）→ 180px 周号/农历整列藏、7 日列 → 260px 周号+农历 → 420px 三行；缩放 1.25 倍仍稳；国庆节在 300px 降农历、420px 显示；闰六月在 260px 整版隐藏、420px 恢复；英文只公历`
})

/* ---------------------------------------------------------------- A22 */

await check('A22 卡里的一列块与空态只有一个产地（`card-parts`）：形状一致、空态有话说', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(400)
  // 默认槽已精简；从真实组件画廊添加第二处列表，不放宽两处共同原语的断言。
  await page.evaluate(() => window.__qua.invoke('core.dock/add-card-left'))
  await page.locator('.layer-item[data-id="derived:belongs"]').click()
  await page.waitForTimeout(200)

  /**
   * **判据**：所有派生卡里的「一列块」都带 `block-list`（同一个行距来源），
   * 所有空态都带 `dock-empty`（同一种「为什么这里是空的」写法）。
   *
   * 为什么这条值得有：这两样此前在四张派生卡 ＋ 组件卡 ＋ 槽空态里各手写一遍。
   * 抄漏 `block-list` 的后果是「这一列块没有行距」——而在两三行的短列表上，
   * 行距差不出来。抄漏空态则是「一个什么都没有的框」，用户分不清「没内容」和「没加载」。
   */
  const m = await page.evaluate(() => {
    const lists = [...document.querySelectorAll('#dock-left .dock-card .block-list, #dock-right .dock-card .block-list')]
    const notes = [...document.querySelectorAll('#dock-left .dock-empty, #dock-right .dock-empty')]
    const emptyWithText = notes.filter((n) => (n.textContent ?? '').trim() !== '')
    return {
      listCount: lists.length,
      // 一列块的形状来源：`display: flex` ＋ 纵向（来自 `.block-list`）
      listShapes: lists.map((el) => {
        const cs = getComputedStyle(el)
        return { display: cs.display, dir: cs.flexDirection }
      }),
      noteCount: notes.length,
      notesWithoutText: notes.filter((n) => (n.textContent ?? '').trim() === '').length,
      emptyWithText: emptyWithText.length,
    }
  })
  assert(m.listCount >= 2, `槽里应有若干「一列块」容器：${JSON.stringify(m)}`)
  const bad = m.listShapes.filter((s) => s.display !== 'flex' || s.dir !== 'column')
  assert(bad.length === 0, `「一列块」都该来自同一份原语（flex ＋ column）：${JSON.stringify(bad)}`)
  assert(m.notesWithoutText === 0, `空态必须说一句为什么（不许留空框）：${JSON.stringify(m)}`)

  await ctx.close()
  return `${m.listCount} 处一列块共用同一形状；${m.noteCount} 处空态都有话`
})

/* ---------------------------------------------------------------- A30 */

/**
 * 点击不换节点（2026-12-16）：点日历格／回收站折叠钮时，被点的那颗按钮
 * 悬停底色（全局 button 120ms 过渡）与上方说明层（data-tip）都会闪——
 * 因为点击触发的整槽重画把卡身整片重建、指针下那颗换了节点：底色掉回
 * 透明重淡、tip 淡出后按新节点身份 400ms 后又浮回来。判据就是原语
 * （`view/reconcile.ts`）：节点身份不变（probe 标记还在、同一元素），
 * 且点击窗口内卡身子树零摘除（新增子行是追加，不算摘除）。
 * 反向验证：把月网格/回收站改回整片重建，此条必红（旧探针实测三处全换）。
 */
await check('A30 点日历格与回收站折叠钮：按钮节点不换、悬停底色那颗不闪', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)

  const armClick = async (sel, cardSel) => {
    const loc = page.locator(sel)
    await loc.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const box = await loc.boundingBox()
    // 真鼠标先建立 hover 并等底色过渡与 tip 落定——合成 click 量不到这一层
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForTimeout(600)
    await page.evaluate(
      ([s, c]) => {
        const q = window.__qua
        const el = document.querySelector(s)
        el.dataset.probe = 'a30'
        q.__a30 = { el, removed: 0 }
        q.__a30.obs = new MutationObserver((recs) => {
          for (const r of recs)
            for (const n of r.removedNodes) if (n.nodeType === 1) q.__a30.removed++
        })
        q.__a30.obs.observe(document.querySelector(c), { childList: true, subtree: true })
      },
      [sel, cardSel],
    )
    const box2 = await page.locator(sel).boundingBox()
    await page.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2)
    await page.waitForTimeout(700)
    return page.evaluate(
      ([s]) => {
        const q = window.__qua
        q.__a30.obs.disconnect()
        const cur = document.querySelector(s)
        const out = {
          sameNode: cur === q.__a30.el,
          probeKept: cur?.dataset.probe === 'a30',
          removed: q.__a30.removed,
        }
        delete q.__a30
        return out
      },
      [sel],
    )
  }

  // ① 日历空白天格：点完开空天壳（不写库），但格子不许换节点
  const blank = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#dock-left .cal-cell:not(.cal-pad):not([data-out="1"])')]
    return cells.find((c) => !c.dataset.written && !c.dataset.today)?.dataset.date ?? ''
  })
  assert(blank, '前置：本月应有一格没写过的日期')
  const cal = await armClick(`#dock-left .cal-cell[data-date="${blank}"]`, '#dock-left .dock-card[data-card-id="calendar"]')
  assert(cal.sameNode && cal.probeKept, `点过日历格应还是同一颗：${JSON.stringify(cal)}`)
  assert(cal.removed === 0, `点日历格不应摘除卡身任何节点：${JSON.stringify(cal)}`)
  // 空天壳没有内容块可造预览子树：回到一页再做下面的回收站折叠钮探针
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(350)

  // ② 回收站父块折叠钮：造「根→子」删根，点展开钮：子行出现且钮不换节点
  const parentId = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const root = ed.doc.roots.find((b) => !b.props?._date) ?? ed.doc.roots[0]
    const parent = ed.insert.insertBlockAfter(root.id, 'A30预览根')
    const child = ed.insert.insertBlockAfter(parent, 'A30预览子')
    ed.struct.indent(child)
    ed.struct.remove(parent)
    return parent
  })
  await page.waitForTimeout(350)
  const trash = await armClick(`[data-trash-expand="${parentId}"]`, '.dock-card[data-card-id="trash"]')
  assert(trash.sameNode && trash.probeKept, `点过折叠钮应还是同一颗：${JSON.stringify(trash)}`)
  assert(trash.removed === 0, `展开折叠钮不应摘除卡身任何节点：${JSON.stringify(trash)}`)
  const kids = await page.evaluate(() => document.querySelectorAll('[data-card-id="trash"] [data-trash-child]').length)
  assert(kids === 1, `展开应列出子块：${kids}`)

  await ctx.close()
  return '日历格与折叠钮点击后节点身份不变、卡身零摘除'
})

/* ---------------------------------------------------------------- A24 */

await check('A24 卡头右侧同构：展开卡都是「收起／单卡／更多」三格；更多贴内容区右缘、跨卡同一列', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  // 再开一张窗口卡：两种来源（派生／窗口）同时在场才叫「跨卡」
  const id = await page.evaluate(
    () => window.__qua.blocks().find((x) => !(x.roles?.length) && !x.todo && x.text.length > 2)?.id ?? '',
  )
  assert(id, '前置：应有一个可开的块')
  await page.evaluate((id) => window.__qua.invoke('core.block/focus-block', { blockId: id }), id)
  await page.locator(`.blk[data-block-id="${id}"] > .left > .marker`).click({ modifiers: ['Shift'] })
  await page.waitForTimeout(200)

  // 收起态只有展开箭头；这里比较展开卡头的列与实际菜单。
  for (const card of await page.locator('#dock-left-stack > .dock-card[data-collapsed="1"], #dock-right-stack > .dock-card[data-collapsed="1"]').all()) {
    await card.locator(':scope > .dock-card-head .dock-card-title').click()
  }
  const m = await page.evaluate(() => {
    const out = []
    for (const side of ['left', 'right']) {
      for (const card of document.querySelectorAll(`#dock-${side}-stack > .dock-card`)) {
        if (card.hidden) continue
        const head = card.querySelector(':scope > .dock-card-head')
        if (!head) continue
        const hr = head.getBoundingClientRect()
        const btns = [...head.querySelectorAll(':scope > button')].map((b) => {
          const r = b.getBoundingClientRect()
          return {
            action: b.dataset.dockAction ?? '',
            op: Number(getComputedStyle(b).opacity),
            x: +r.left.toFixed(1),
            right: +r.right.toFixed(1),
            w: +r.width.toFixed(1),
          }
        })
        out.push({
          id: card.dataset.cardId,
          side,
          kind: card.dataset.window === '1' ? 'window' : card.dataset.widget === '1' ? 'widget' : 'derived',
          headRight: +hr.right.toFixed(1),
          padR: parseFloat(getComputedStyle(head).paddingRight),
          btns,
        })
      }
    }
    return out
  })

  assert(m.length >= 4, `应至少量到 4 张卡（派生＋窗口）：${JSON.stringify(m.map((c) => c.id))}`)
  assert(new Set(m.map((c) => c.kind)).size >= 2, `应同时量到两种来源的卡：${JSON.stringify(m.map((c) => c.kind))}`)

  // 展开卡静置只剩名字；按钮淡出但占位。真鼠标悬停逐张验证 More 显形和菜单内容。
  for (const c of m) {
    // id 里有 `cmd:` 这类冒号——带引号的属性选择器原样可用（CSS.escape 是页面全局，Node 侧没有）
    const sel = `#dock-${c.side}-stack > .dock-card[data-card-id="${c.id}"] > .dock-card-head`
    await page.hover(sel)
    await page.waitForTimeout(180)
    const op = await page.evaluate((s) => {
      const head = document.querySelector(s)
      return {
        head: Number(getComputedStyle(head).opacity),
        more: Number(getComputedStyle(head.querySelector('[data-dock-action="more"]')).opacity),
      }
    }, sel)
    assert(op.head === 1 && op.more > 0, `${c.id}：悬停这张卡时 More 应显形：${JSON.stringify(op)}`)
    await page.locator(sel+' [data-dock-action="more"]').click()
    assert(await page.locator('.layer-item[data-id="close"]').count() === 1, '每张卡的 More 都必须有关闭')
    assert(await page.locator('.layer-item[data-id="pin"]').count() === (c.kind==='window'?1:0), '只有窗口卡的 More 有常驻')
    await page.keyboard.press('Escape')
  }
  await page.mouse.click(720,400)
  await page.waitForTimeout(180)

  // 工具段没有卡框，段名就是分段本身 ⇒ 静置常写；窗口卡卡头常显块名（身份 chrome，不随正文 title 隐退）。
  // 判据看 opacity，不看有没有字；把手标两边都随 hover 才显
  const rest = await page.evaluate(() => {
    const read = (card) => ({
      title: Number(getComputedStyle(card.querySelector(':scope > .dock-card-head > .dock-card-title')).opacity),
      grip: Number(getComputedStyle(card.querySelector(':scope > .dock-card-head > .dock-card-grip')).opacity),
    })
    const quietCard =
      document.querySelector('#dock-left-stack > .dock-card[data-card-id="calendar"]') ??
      document.querySelector('#dock-right-stack > .dock-card[data-card-id="calendar"]')
    const windowCard = document.querySelector('#dock-left-stack > .dock-card[data-window="1"]')
      ?? document.querySelector('#dock-right-stack > .dock-card[data-window="1"]')
    return { quiet: quietCard ? read(quietCard) : null, win: windowCard ? read(windowCard) : null }
  })
  assert(rest.quiet && rest.quiet.title === 1 && rest.quiet.grip === 0,
    `工具段静置应写段名、把手收起：${JSON.stringify(rest.quiet)}`)
  assert(rest.win && rest.win.title === 1 && rest.win.grip === 0,
    `窗口卡静置常显块名，把手标随 hover 显：${JSON.stringify(rest.win)}`)

  const columns = { left: { close: new Set(), solo: new Set() }, right: { close: new Set(), solo: new Set() } }
  for (const c of m) {
    assert(c.btns.map(b=>b.action).join(',') === 'collapse,solo,more', '卡头统一只留收起、单卡、更多：'+JSON.stringify(c.btns))
    const close = c.btns.find(b => b.action === 'more')
    const solo = c.btns.find(b => b.action === 'solo')
    assert(close && solo, '展开态必须有单卡和更多')
    // 判据是「头**可见时**最右 More 贴内容区右缘」：头平时整条淡出（没有半颗按钮藏着的中间态），
    // 显形那一刻的几何由上面的 hover 循环验过 opacity——这里只钉列与右缘。
    assert(
      Math.abs(close.right - (c.headRight - c.padR)) <= 1,
      `${c.id}：更多应贴内容区右缘：${JSON.stringify({ close, headRight: c.headRight, padR: c.padR })}`,
    )
    assert(close.w === solo.w, `${c.id}：两颗按钮同宽：${JSON.stringify({ close, solo })}`)
    // 对齐是**同一槽内**的事：左右槽的 x 当然不同；判的是「一列卡里这些图标是否同列」
    columns[c.side].close.add(close.x)
    columns[c.side].solo.add(solo.x)
  }
  for (const side of ['left', 'right']) {
    const n = m.filter((c) => c.side === side).length
    assert(n >= 2, `${side} 槽应至少量到两张卡（否则「跨卡对齐」无从判断）：${n}`)
    assert(
      columns[side].close.size === 1,
      `${side} 槽所有卡的更多必须在同一列：${JSON.stringify([...columns[side].close])}`,
    )
    assert(
      columns[side].solo.size === 1,
      `${side} 槽所有卡的单卡必须在同一列：${JSON.stringify([...columns[side].solo])}`,
    )
  }

  await ctx.close()
  return `${m.length} 张卡（${[...new Set(m.map((c) => c.kind))].join('/')}）：左槽更多 x=${[...columns.left.close][0]}、右槽 x=${[...columns.right.close][0]}；更多右缘＝内容区右缘`
})

/* ---------------------------------------------------------------- A25 */

await check('A25 常驻：Shift+点开的窗口重启即清、pin 过的保留；置顶移到窗口组最前；槽头有收起全部', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  // 开两个窗口（Shift+点＝「看一眼」，缺省不 pin），把第二个 pin 住
  const ids = await page.evaluate(() =>
    window.__qua
      .blocks()
      .filter((x) => !x.todo && x.text.length > 2)
      .slice(0, 2)
      .map((x) => x.id),
  )
  assert(ids.length === 2, `前置：应有两个可开的块：${JSON.stringify(ids)}`)
  for (const id of ids) {
    // 窗口里可能装着同块的镜像（父子块开窗），主编辑器那份在 DOM 前面——点它，不点岛里的
    await page.locator(`.blk[data-block-id="${id}"] > .left > .marker`).first().click({ modifiers: ['Shift'] })
    await page.waitForTimeout(120)
  }
  let snap = await page.evaluate(() => window.__qua.snapshot().dock)
  const pinnedHas = (list, id) => list.some((k) => k.endsWith(':' + id))
  assert(!pinnedHas(snap.pinned, ids[0]) && !pinnedHas(snap.pinned, ids[1]), `Shift+点开的窗口缺省不 pin：${JSON.stringify(snap.pinned)}`)

  // 常驻开关现住在 More 菜单；菜单行的选中态与落盘键须一致。
  const pinCard = page.locator(`.dock-card[data-card-id="${ids[1]}"]`).first()
  const openPin = async () => {
    await pinCard.hover()
    await pinCard.locator(':scope > .dock-card-head [data-dock-action="more"]').click()
    return page.locator('.layer-item[data-id="pin"]')
  }
  const pin = await openPin()
  assert(await pin.count() === 1 && (await pin.getAttribute('data-selected')) !== '1', '缺省未 pin')
  await pin.click()
  const pinAfter = await openPin()
  assert((await pinAfter.getAttribute('data-selected')) === '1', '菜单再次打开必须显示已 pin')
  await page.keyboard.press('Escape')
  snap = await page.evaluate(() => window.__qua.snapshot().dock)
  assert(pinnedHas(snap.pinned, ids[1]), `pin 应写进 prefs：${JSON.stringify(snap.pinned)}`)

  // 置顶：把 ids[0] 的窗口移到窗口组最前（在 ids[1] 之前）
  await page.evaluate((id) => window.__qua.invoke('core.dock/top-window', { blockId: id }), ids[0])
  const order = await page.evaluate(
    () => [...document.querySelectorAll('#dock-right-stack > .dock-card[data-window]')].map((c) => c.dataset.cardId),
  )
  assert(order.indexOf(ids[0]) < order.indexOf(ids[1]), `置顶后 ids[0] 应在 ids[1] 之前：${JSON.stringify(order)}`)

  // 槽空白处右键菜单「收起所有卡」（原槽头按钮已移到槽菜单；键盘命令保留）：右槽当前页签全部收起
  await page.evaluate(() => {
    document.querySelector('#dock-right > .dock-stack').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 200 }),
    )
  })
  await page.waitForTimeout(180)
  await page.locator('.layer .layer-item').filter({ hasText: '收起' }).first().click()
  await page.waitForTimeout(120)
  const folded = await page.evaluate(
    () => [...document.querySelectorAll('#dock-right-stack > .dock-card')].filter((c) => c.dataset.collapsed === '1').length,
  )
  const rightCards = await page.evaluate(() => document.querySelectorAll('#dock-right-stack > .dock-card').length)
  assert(folded === rightCards && rightCards > 0, `收起全部后每张卡都该是收起态：${folded}/${rightCards}`)

  // 重启（同页 reload ＝ 同一份设备状态重新走启动段）：未 pin 的窗口清掉，pin 过的回来
  await page.reload()
  await page.waitForTimeout(400)
  snap = await page.evaluate(() => window.__qua.snapshot().dock)
  const winIds = await page.evaluate(() =>
    [...document.querySelectorAll('#dock-right-stack > .dock-card[data-window]')].map((c) => c.dataset.cardId),
  )
  assert(!winIds.includes(ids[0]), `未 pin 的窗口重启后应清掉：${JSON.stringify(winIds)}`)
  assert(winIds.includes(ids[1]), `pin 过的窗口重启后应保留：${JSON.stringify(winIds)}`)
  assert(pinnedHas(snap.pinned, ids[1]), `pin 位重启后还在：${JSON.stringify(snap.pinned)}`)

  await ctx.close()
  return `开两窗 → pin 其一 → 置顶另一窗 → 收起全部 → reload：未 pin 消失、pin 保留（${ids[1].slice(0, 6)}…）`
})

/* ---------------------------------------------------------------- A26 */

await check('A26 卡头交互：左键头部＝折叠/展开这张卡；右键头部＝卡片菜单，「关闭其他窗口」只动窗口', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  const id = await page.evaluate(
    () => window.__qua.blocks().find((x) => !x.todo && x.text.length > 2)?.id ?? '',
  )
  assert(id, '前置：应有一个可开的块')
  // 左键头部（标题区，不落在按钮上）＝折叠
  const title = page.locator(`.dock-card[data-card-id="trash"] > .dock-card-head .dock-card-title`)
  await title.click()
  await page.waitForTimeout(120)
  let collapsed = await page.evaluate(
    () => document.querySelector('.dock-card[data-card-id="trash"]')?.dataset.collapsed,
  )
  assert(collapsed === '1', `左键头部应收起这张卡：${collapsed}`)
  await title.click()
  await page.waitForTimeout(120)
  collapsed = await page.evaluate(
    () => document.querySelector('.dock-card[data-card-id="trash"]')?.dataset.collapsed,
  )
  assert(!collapsed, `再点应展开：${collapsed}`)

  // 开两个窗口，右键其中一个的头 → 菜单里「关闭其他窗口」把另一张清掉，家具卡不动
  const ids = await page.evaluate(() =>
    window.__qua
      .blocks()
      .filter((x) => !x.todo && x.text.length > 2)
      .slice(0, 2)
      .map((x) => x.id),
  )
  for (const wid of ids) {
    await page.locator(`.blk[data-block-id="${wid}"] > .left > .marker`).first().click({ modifiers: ['Shift'] })
    await page.waitForTimeout(120)
  }
  await page.locator(`.dock-card[data-card-id="${ids[0]}"] > .dock-card-head .dock-card-title`).click({
    button: 'right',
  })
  await page.waitForTimeout(150)
  const menu = await page.evaluate(() =>
    [...document.querySelectorAll('.layer-list > .layer-item > .layer-label')].map((r) => r.textContent?.trim() ?? ''),
  )
  assert(
    menu.some((t) => t.includes('关闭其他窗口')) && menu.some((t) => t.includes('在正文中打开')),
    `卡片菜单应有关闭其他/在正文打开：${JSON.stringify(menu)}`,
  )
  await page.getByText('关闭其他窗口').click()
  await page.waitForTimeout(150)
  const winIds = await page.evaluate(
    () => [...document.querySelectorAll('#dock-right-stack > .dock-card[data-window]')].map((c) => c.dataset.cardId),
  )
  assert(!winIds.includes(ids[1]) && winIds.includes(ids[0]), `应只剩右键的那张窗口：${JSON.stringify(winIds)}`)
  const derived = await page.evaluate(
    () => [...document.querySelectorAll('#dock-right-stack > .dock-card')].filter((c) => !c.dataset.window).length,
  )
  assert(derived > 0, '家具卡（派生卡）不应被关闭其他窗口波及')

  await ctx.close()
  return `左键头部折叠/展开 ✓；右键菜单关闭其他窗口：窗口 ${JSON.stringify(winIds)}、家具卡 ${derived} 张保留`
})

/* ---------------------------------------------------------------- A27 */

await check('A27 单卡期间目标展开、退出回到收着（与中心「聚焦即展开」同一条）；面包屑点祖先段＝这张卡原地换看那个祖先', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  /**
   * ① 收起反链卡 → 单卡：**这一张此刻展开**（槽里只剩它一颗头，「看」就落空）；
   *    退出单卡：回到收着 —— 展开是叠在渲染上的一层，落盘的收起表一个字节没动。
   *
   * 为什么不是「退出仍展开」：那要靠「进入时把 `collapsedCards` 删掉」，
   * 于是用户原来的收起**被这次查看吃掉了**（下次单卡前它已经不再是收着的）。
   * 叠一层的好处是退出自动恢复，且不需要记「solo 前收没收」的第三态。
   */
  const backrefs = page.locator('.dock-card[data-card-id="trash"]')
  await backrefs.locator('> .dock-card-head .dock-card-title').click() // 收起
  await page.waitForTimeout(100)
  assert((await backrefs.getAttribute('data-collapsed')) === '1', '前置：反链卡应收起')
  const prefFolded = () => page.evaluate(() => window.__qua.snapshot().dock.collapsed)
  assert((await prefFolded()).includes('trash'), '前置：收起态应落在设备状态里')
  await backrefs.locator('> .dock-card-head').click({ button: 'right' })
  await page.locator('.layer-item[data-id="solo"]').click()
  await page.waitForTimeout(100)
  assert(await page.locator('#dock-right-stack[data-solo="1"]').count(), '应进入单卡')
  assert(!(await backrefs.getAttribute('data-collapsed')), '单卡目标应展开（槽里只剩它一张）')
  assert((await prefFolded()).includes('trash'), '单卡不该改落盘的收起表（退出才能恢复）')
  await backrefs.locator('> .dock-card-head').click({ button: 'right' })
  await page.locator('.layer-item[data-id="solo"]').click()
  await page.waitForTimeout(100)
  assert((await backrefs.getAttribute('data-collapsed')) === '1', '退出单卡应回到收着（叠加撤销）')

  /**
   * ①b 单卡期间**自己收起** ⇒ 以这次为准：退出单卡并收起来（不能「点了没反应」）。
   */
  await backrefs.locator('> .dock-card-head').click({ button: 'right' })
  await page.locator('.layer-item[data-id="solo"]').click()
  await page.waitForTimeout(100)
  assert(!(await backrefs.getAttribute('data-collapsed')), '前置：单卡目标展开着')
  await backrefs.locator('> .dock-card-head .dock-card-title').click() // 单卡期间点头部＝收起
  await page.waitForTimeout(150)
  assert(!(await page.locator('#dock-right-stack[data-solo="1"]').count()), '收起单卡目标应退出单卡')
  assert((await backrefs.getAttribute('data-collapsed')) === '1', '单卡期间自己收起 ⇒ 真的收起来')

  // ② 上下文展开（与引用同一条机制）：窗口卡正文行首带祖先 trail，点一格把那个祖先
  //     装成卡的根（中心不动、`cards` 条目不动、不新增窗口），展开根行首有「收起上下文」
  const pair = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (let i = 1; i < rows.length; i++) {
      if (Number(rows[i].dataset.depth) === 2 && Number(rows[i - 1].dataset.depth) === 1) {
        return { child: rows[i].dataset.blockId, parent: rows[i - 1].dataset.blockId }
      }
    }
    return null
  })
  assert(pair, '前置：应有一对 depth-2/depth-1 父子块')
  await page.locator(`.blk[data-block-id="${pair.child}"] > .left > .marker`).first().click({ modifiers: ['Shift'] })
  await page.waitForTimeout(150)
  const card = page.locator(`.dock-card[data-card-id="${pair.child}"]`)
  // 正文行首 trail：最后一格＝最近的祖先（父）
  const cell = card.locator('.blk-context .blk-context-cell').last()
  assert(await cell.count(), '窗口卡正文行首应有祖先 trail（与引用同一条）')
  await cell.click()
  await page.waitForTimeout(150)
  const state = await page.evaluate((child) => {
    const winCard = document.querySelector(`.dock-card[data-card-id="${child}"]`)
    const root = winCard?.querySelector('.blk[data-depth="0"]')
    return {
      winIds: [...document.querySelectorAll('#dock-right-stack .dock-card[data-window]')].map((c) => c.dataset.cardId),
      rootId: root?.dataset.blockId,
      hasTrail: !!winCard?.querySelector('.blk[data-depth="0"] .blk-context'),
      hasBack: !!winCard?.querySelector('.blk-context-back'),
    }
  }, pair.child)
  assert(state.rootId === pair.parent, `点 trail 一格应把父块装成卡的根：${JSON.stringify(state)}`)
  assert(state.winIds.includes(pair.child) && state.winIds.length === 1, `cards 条目不该动、不该多开窗：${JSON.stringify(state.winIds)}`)
  assert(state.hasTrail && state.hasBack, `展开根应有 trail 与「收起上下文」：${JSON.stringify(state)}`)

  // ③ 收起上下文：逐层退回——退一层回到原来的块；头始终只是名字（身份）
  await page.locator(`.dock-card[data-card-id="${pair.child}"] .blk-context-back`).click()
  await page.waitForTimeout(150)
  const back = await page.evaluate((child) => {
    const winCard = document.querySelector(`.dock-card[data-card-id="${child}"]`)
    return {
      rootId: winCard?.querySelector('.blk[data-depth="0"]')?.dataset.blockId,
      hasBack: !!winCard?.querySelector('.blk-context-back'),
      headText: winCard?.querySelector('.dock-card-head .dock-card-title')?.textContent ?? '',
    }
  }, pair.child)
  assert(back.rootId === pair.child && !back.hasBack, `收起上下文应退回原来的块：${JSON.stringify(back)}`)
  assert(back.headText.length > 0, `头部应始终是块名（身份）：${JSON.stringify(back)}`)

  await ctx.close()
  return `单卡展开/退出保持 ✓；上下文展开：子 ${pair.child.slice(-6)} 原地展开到父 ${pair.parent.slice(-6)}、收起退回 ✓；卡片条目不动 ✓`
})

/* ---------------------------------------------------------------- A28 */

await check('A28 日记段与面板有可见的分层：段间留白/分隔线，查询与挂载区从正文里浮出来', async () => {
  /**
   * 两条观感各钉一条**可量**的判据：
   *   ① 日记流里「一天」是段，不是连续正文：段间要有留白与分隔线（阅读时不会把两天读成一天）；
   *   ② 查询结果与段尾挂载区是**面板**：有底色/圆角/内边距，不是又一行正文。
   * 只钉机制（非透明底色 ＋ 圆角 ＋ 留白），不钉具体色值——换主题时这条仍然成立。
   */
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(250)
  await ensureTwoFeedDays(page)
  await page.evaluate(() => { window.__qua.setVirtualize(false); document.getElementById('scroll').scrollTop = 0 })
  await page.waitForTimeout(150)

  const feed = await page.evaluate(() => {
    const secs = [...document.querySelectorAll('#editor .sec')].filter((s) =>
      s.querySelector(':scope > .blk[data-depth="0"][data-role~="journal"]'),
    )
    return secs.map((s, i) => {
      const cs = getComputedStyle(s)
      const r = s.getBoundingClientRect()
      const head = s.querySelector(':scope > .blk[data-depth="0"][data-role~="journal"]')
      return {
        i,
        firstChild:s.matches(':first-child'), previous:s.previousElementSibling?.className ?? '',
        display: cs.display,
        borderTop: parseFloat(cs.borderTopWidth),
        padTop: parseFloat(cs.paddingTop),
        marginTop: parseFloat(cs.marginTop),
        top: r.top,
        bottom: r.bottom,
        headOffset: head ? head.getBoundingClientRect().top - r.top : 0,
      }
    })
  })
  assert(feed.length >= 2, `前置：日记流应有 ≥2 天，实际 ${feed.length}`)
  const later = feed.filter((s) => s.i > 0)
  assert(
    later.every((s) => s.display === 'block' && s.borderTop >= 1 && s.padTop >= 8 && s.marginTop >= 16),
    `日记段要是一个盒子：段间留白 ≥16、线下留白 ≥8、分隔线 ≥1：${JSON.stringify(feed)}`,
  )
  for (let i = 1; i < feed.length; i++) {
    const gap = feed[i].top - feed[i - 1].bottom
    assert(gap >= 16, `上一天的内容与下一天的段首之间应有留白：第 ${i} 段只有 ${gap}px`)
  }
  assert(feed[0].borderTop === 0, '第一天在顶部，不该凭空多一条分隔线')

  const panels = await page.evaluate(() => {
    const mount = document.querySelector('#editor .sec .mount')
    const read = (el) => {
      if (!el) return null
      const cs = getComputedStyle(el)
      return {
        bg: cs.backgroundColor,
        radius: parseFloat(cs.borderTopLeftRadius),
        padTop: parseFloat(cs.paddingTop),
        padInline: parseFloat(cs.paddingLeft),
      }
    }
    return { mount: read(mount) }
  })
  // 结果各自是一张描边的卡：面板再垫一层底就是框里套框
  assert(panels.mount?.bg === 'rgba(0, 0, 0, 0)', `段尾挂载区不垫底色：${JSON.stringify(panels.mount)}`)

  // 正文内联的查询体：与挂载区同款
  const qid = await page.evaluate(() => {
    const p = window.__qua.pages().find((x) => (x.title ?? '').includes('欢迎使用相'))
    window.__qua.invoke('core.page/open', { pageId: p.id })
    let found = ''
    // 值返回的先序遍历：先找到的那份查询块获胜，外层不许覆盖
    // （整片森林上还有别的顶层查询块；命中即层层 return，不再看后面的兄弟）
    const walk = (list) => {
      for (const b of list) {
        if (b.props?._query) return b.id
        const r = walk(b.children)
        if (r) return r
      }
      return ''
    }
    found = walk(window.__qua.__editor.store.blocks)
    return found
  })
  assert(qid, '前置：应有一个查询块')
  await page.evaluate((id) => window.__qua.__editor.reveal(id), qid)
  await page.waitForTimeout(450)
  const inline = await page.evaluate((id) => {
    const v = document.querySelector(`.blk[data-block-id="${id}"] .blk-view-body .queryview[data-surface="inline"]`)
    if (!v) return null
    const cs = getComputedStyle(v)
    return {
      bg: cs.backgroundColor,
      radius: parseFloat(cs.borderTopLeftRadius),
      padTop: parseFloat(cs.paddingTop),
      padInline: parseFloat(cs.paddingLeft),
      rowOutside: !v.contains(document.querySelector(`.blk[data-block-id="${id}"] > .blk-flow > .tx`)),
    }
  }, qid)
  assert(inline?.bg === 'rgba(0, 0, 0, 0)', `内联查询体与反链面板同款，不垫底色：${JSON.stringify(inline)}`)
  assert(inline.rowOutside, '查询体只含结果，查询块自己那一行仍在正文里')

  await ctx.close()
  return `日记流 ${feed.length} 段（段间 ${feed[1].top - feed[0].bottom}px＋分隔线）；挂载区与内联查询体都不垫底色`
})

/* ---------------------------------------------------------------- A30 */

await check('A30 槽栈滚动条静息藏、悬停显形：thumb 只在指针进槽时在场，沟与几何不变', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await setOpen(page, true, true)
  await openFirstPage(page)
  await page.mouse.move(720, 450)
  await page.waitForTimeout(150)
  const rest = await page.evaluate(() => {
    const el = document.querySelector('#dock-left .dock-stack')
    return { color: getComputedStyle(el).scrollbarColor, cw: el.clientWidth }
  })
  assert(rest.color === 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)', `静息时槽栈 thumb 应透明：${rest.color}`)
  const box = await page.evaluate(() => {
    const r = document.querySelector('#dock-left .dock-stack').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(box.x, box.y)
  await page.waitForTimeout(150)
  const hov = await page.evaluate(() => {
    const el = document.querySelector('#dock-left .dock-stack')
    return { color: getComputedStyle(el).scrollbarColor, cw: el.clientWidth }
  })
  assert(
    hov.color !== 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)' && hov.color.endsWith(' rgba(0, 0, 0, 0)'),
    `悬停时 thumb 应回到全局结构线色（轨道仍透明）：${hov.color}`,
  )
  assert(hov.cw === rest.cw, `悬停不许改几何（沟常驻，显隐只是换色）：${rest.cw} → ${hov.cw}`)
  await ctx.close()
  return `静息 ${rest.color}；悬停 ${hov.color}；clientWidth ${rest.cw} 前后一致`
})

/* ---------------------------------------------------------------- A31 */

await check('A31 槽页签：只有图标＋标题、悬停不出关闭键；右键对象菜单给重命名与关闭（单页签无关闭行）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await setOpen(page, true, true)
  await page.waitForTimeout(200)

  const read = () =>
    page.evaluate(() => {
      const root = document.querySelector('#dock-left .dock-tabs')
      const tabs = [...(root?.querySelectorAll('.dock-tab') ?? [])]
      return {
        tabs: tabs.length,
        closeButtons: root?.querySelectorAll('.dock-tab-close').length ?? -1,
        buttons: tabs.map((t) => t.querySelectorAll('button').length),
        titles: tabs.map((t) => t.querySelector('.dock-tab-title')?.textContent ?? ''),
      }
    })
  const menuRows = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.layer-item')].map(
        (r) => r.querySelector('.layer-label')?.textContent?.trim() ?? r.textContent?.trim() ?? '',
      ),
    )

  // 先收到只剩一张页签（seed 以后若多给，也不让前置变成另一件事）
  for (let guard = 0; guard < 8; guard++) {
    const n = await page.evaluate(() => document.querySelectorAll('#dock-left .dock-tab').length)
    if (n <= 1) break
    await page.locator('#dock-left .dock-tab').last().click({ button: 'right' })
    await page.waitForTimeout(120)
    await page.locator('.layer-item').filter({ hasText: '关闭这个页签' }).first().click()
    await page.waitForTimeout(160)
  }

  const one = await read()
  assert(one.tabs === 1, `前置：左槽应只剩一张页签：${JSON.stringify(one)}`)
  assert(one.closeButtons === 0, `页签上不应再画关闭键：${JSON.stringify(one)}`)
  assert(one.buttons.every((n) => n === 0), `页签胶囊里不该有按钮：${JSON.stringify(one)}`)

  const sole = await page.evaluate(() => {
    const r = document.querySelector('#dock-left .dock-tab').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(sole.x, sole.y)
  await page.waitForTimeout(120)
  const soleHover = await read()
  assert(
    soleHover.closeButtons === 0 && soleHover.buttons.every((n) => n === 0),
    `单页签悬停也不该冒出关闭键：${JSON.stringify(soleHover)}`,
  )

  // 单页签右键：有重命名，无关闭行（最后一张不可关）
  await page.locator('#dock-left .dock-tab').first().click({ button: 'right' })
  await page.waitForTimeout(160)
  const soleMenu = await menuRows()
  assert(soleMenu.some((s) => s.includes('重命名页签')), `单页签右键应有重命名：${JSON.stringify(soleMenu)}`)
  assert(!soleMenu.some((s) => s.includes('关闭这个页签')), `单页签右键不应给关闭行：${JSON.stringify(soleMenu)}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)

  // 加第二张空白页签：+ 打开面板菜单 → 新建空白页签
  await page.locator('#dock-left .dock-tab-add').click()
  await page.waitForTimeout(140)
  await page.locator('.layer-item').filter({ hasText: '新建空白页签' }).first().click()
  await page.waitForTimeout(180)
  const twoRest = await read()
  assert(twoRest.tabs === 2, `加一张后应有两张页签：${JSON.stringify(twoRest)}`)
  assert(
    twoRest.closeButtons === 0 && twoRest.buttons.every((n) => n === 0),
    `多页签也不该有常驻或悬停关闭键：${JSON.stringify(twoRest)}`,
  )

  const second = await page.evaluate(() => {
    const r = document.querySelectorAll('#dock-left .dock-tab')[1].getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(second.x, second.y)
  await page.waitForTimeout(120)
  const twoHover = await read()
  assert(
    twoHover.closeButtons === 0 && twoHover.buttons.every((n) => n === 0),
    `悬停页签也不该出场关闭键：${JSON.stringify(twoHover)}`,
  )

  // 有第二张后右键：重命名与关闭都在；先走重命名（共享浮层）
  await page.locator('#dock-left .dock-tab').nth(1).click({ button: 'right' })
  await page.waitForTimeout(160)
  const twoMenu = await menuRows()
  assert(
    twoMenu.some((s) => s.includes('重命名页签')) && twoMenu.some((s) => s.includes('关闭这个页签')),
    `多页签右键应有重命名与关闭：${JSON.stringify(twoMenu)}`,
  )
  await page.locator('.layer-item').filter({ hasText: '重命名页签' }).first().click()
  await page.waitForTimeout(160)
  const prompt = await page.evaluate(() => {
    const input = document.querySelector('input[data-name-prompt]')
    return { open: Boolean(input), placeholder: input?.placeholder ?? '' }
  })
  assert(prompt.open && prompt.placeholder === '页签 2', `右键重命名应弹共享浮层并带默认名占位：${JSON.stringify(prompt)}`)
  await page.locator('input[data-name-prompt]').fill('收件箱')
  await page.locator('.name-prompt-save').click()
  await page.waitForTimeout(160)
  const renamed = await read()
  assert(renamed.titles[1] === '收件箱', `右键改名后页签标题应更新：${JSON.stringify(renamed)}`)

  // 再右键关闭第二张：只撤这一叠，回到一张
  await page.locator('#dock-left .dock-tab').nth(1).click({ button: 'right' })
  await page.waitForTimeout(160)
  await page.locator('.layer-item').filter({ hasText: '关闭这个页签' }).first().click()
  await page.waitForTimeout(180)
  const backToOne = await read()
  assert(backToOne.tabs === 1, `右键关闭后应只剩一张页签：${JSON.stringify(backToOne)}`)

  await ctx.close()
  return `单页签无关闭键（悬停后仍无）；单页签菜单 ${soleMenu.length} 行；多页签菜单重命名→「${renamed.titles[1]}」→关闭回到 1 张`
})

/* ---------------------------------------------------------------- 不适用项 */

skip('A5／A6 布局型块的列数降级与右栏转覆盖', '当前实现还没有「布局型块（表格/看板/白板）」与 minW 类型声明；右栏转覆盖按宽度口径回扫后标为后置')
skip('A9 进/出 Edit 态所有块 rect 不变（±0.5px）', '当前实现没有独立的「布局编辑双态」（View/Edit 切换按钮）；当前是「失焦＝View」，无切换动作可测')
skip('A10 深度 ≥3 的节点不存在（插第 4 层被拒）', '`indentBlock` 目前无深度上限（这条要等「深度上限」的口径定下来再断言）')
skip('A11 容器内 cols ≤ floor(宽/minW(type))', '依赖类型声明里的 `minW`，当前实现尚无布局型块')
skip('A12 单一内建样式下 A1–A11 全绿', 'A1–A3／A7／A8 已在唯一内建样式下断言（三皮肤已删）；跨外观矩阵等 A5/A6/A9/A10/A11 可行后一起跑')

/* ---------------------------------------------------------------- 汇总 */

await browser.close()
if (server) server.close()

console.log('')
let fail = 0
for (const r of results) {
  const tag = r.ok ? (r.skip ? '\u001b[33mSKIP\u001b[0m' : '\u001b[32mPASS\u001b[0m') : '\u001b[31mFAIL\u001b[0m'
  console.log(`${tag}  ${r.name}`)
  if (r.msg) console.log(`      ${String(r.msg).replace(/\n/g, '\n      ')}`)
  if (!r.ok) fail++
}
const ran = results.filter((r) => !r.skip).length
console.log(`\n${ran - fail}/${ran} 通过　·　${results.length - ran} 条 SKIP（当前实现尚无对应机制）\n`)
process.exit(fail === 0 ? 0 : 1)
