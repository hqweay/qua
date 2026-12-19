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
import { assert, freshPage, launch, resolveBase } from '../scripts/harness.mjs'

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
      const head = document.getElementById(`${id}-head`)
      const stack = el.querySelector(':scope > .dock-stack')
      return {
        tag: el.tagName,
        classes: [...el.classList].sort().join(' '),
        dock: el.dataset.dock,
        // 直接子元素的骨架（不递归进块内容）
        children: [...el.children].map((c) => `${c.tagName}.${[...c.classList].sort().join('.')}`).join(' | '),
        headTag: head?.tagName ?? '(none)',
        headClasses: head ? [...head.classList].sort().join(' ') : '(none)',
        headChildren: head ? [...head.children].map((c) => c.tagName).join(',') : '(none)',
        stackClasses: stack ? [...stack.classList].sort().join(' ') : '(none)',
      }
    }
    const leftHead = document.getElementById('dock-left-head')
    const rightHead = document.getElementById('dock-right-head')
    const leftToggle = document.getElementById('dock-left-collapse')
    const leftTools = document.getElementById('topbar-left-tools')
    const rightToggle = document.getElementById('dock-right-collapse')
    const rightTools = document.getElementById('topbar-right-tools')
    const rightPins = document.getElementById('topbar-right-pins')
    const tabs = document.querySelector('.topbar-tabs')
    const centerHead = document.getElementById('center-head')
    return {
      left: pick('dock-left'),
      right: pick('dock-right'),
      heads: {
        left: {
          cls: [...(leftHead?.classList ?? [])].sort().join(' '),
          firstButton: leftHead?.querySelector(':scope > button')?.id ?? '',
          toggleBeforeTools: Boolean(leftToggle && leftTools && (leftToggle.compareDocumentPosition(leftTools) & Node.DOCUMENT_POSITION_FOLLOWING)),
          toolsAdd: Boolean(leftTools?.querySelector('.pin-add')),
        },
        right: {
          cls: [...(rightHead?.classList ?? [])].sort().join(' '),
          buttons: rightHead?.querySelectorAll('button').length ?? -1,
        },
        rightTools: {
          exists: Boolean(rightTools),
          parentIsTopbarMain: rightTools?.parentElement?.classList.contains('topbar-main') ?? false,
          toggleParent: rightToggle?.parentElement?.id ?? '',
          buttons: [...(rightTools?.querySelectorAll('button') ?? [])].map((b) => b.id),
          afterTabs: Boolean(tabs && rightTools && (tabs.compareDocumentPosition(rightTools) & Node.DOCUMENT_POSITION_FOLLOWING)),
          rightPinsBefore: Boolean(rightPins && rightTools && (rightPins.compareDocumentPosition(rightTools) & Node.DOCUMENT_POSITION_FOLLOWING)),
          rightPinsAdd: Boolean(rightPins?.querySelector('.pin-add')),
          topbarTabs: Boolean(document.querySelector('#topbar .topbar-tabs #center-tabs #center-tab-add')),
          topbarTabList: Boolean(document.querySelector('#topbar .topbar-tabs #center-tab-list')),
        },
        center: {
          pins: Boolean(centerHead?.querySelector(':scope > #topbar-pins')),
          filter: Boolean(centerHead?.querySelector(':scope > #center-filter')),
          tabs: Boolean(centerHead?.querySelector('#center-tabs')),
          assistant: Boolean(centerHead?.querySelector('[data-assistant-toggle]')),
        },
      },
    }
  })
  assert(shape.left.tag === shape.right.tag, `左右槽标签应一致：${shape.left.tag} vs ${shape.right.tag}`)
  assert(shape.left.classes === shape.right.classes, `左右槽 class 应一致：${shape.left.classes} vs ${shape.right.classes}`)
  assert(shape.left.dock === 'left' && shape.right.dock === 'right', `差异应只在 data-dock：${JSON.stringify(shape)}`)
  assert(shape.left.children === shape.right.children, `槽骨架应一致：\n  ${shape.left.children}\n  ${shape.right.children}`)
  assert(
    shape.left.headTag === shape.right.headTag && shape.left.headClasses === shape.right.headClasses,
    `左右抬头仍是同一容器类型：${shape.left.headTag}.${shape.left.headClasses} vs ${shape.right.headTag}.${shape.right.headClasses}`,
  )
  assert(
    shape.heads.left.cls === shape.heads.right.cls &&
      shape.heads.left.firstButton === 'dock-left-collapse' &&
      shape.heads.left.toggleBeforeTools &&
      !shape.heads.left.toolsAdd,
    `左抬头最前应是固定左槽开关，其后左区工具容器且无添加按钮：${JSON.stringify(shape.heads)}`,
  )
  assert(shape.heads.right.buttons === 0, `右抬头只留系统窗控安全区、不放按钮：${JSON.stringify(shape.heads.right)}`)
  assert(
    shape.heads.rightTools.exists &&
      shape.heads.rightTools.parentIsTopbarMain &&
      shape.heads.rightTools.toggleParent === 'topbar-right-tools' &&
      shape.heads.rightTools.afterTabs &&
      shape.heads.rightTools.rightPinsBefore &&
      shape.heads.rightTools.buttons.join(',') === 'dock-right-collapse',
    `第一行右端应是页签→上行命令区（…）→右槽开关，Web 无助手：${JSON.stringify(shape.heads.rightTools)}`,
  )
  assert(
    shape.heads.rightTools.topbarTabs &&
      shape.heads.rightTools.topbarTabList &&
      shape.heads.rightTools.rightPinsAdd,
    `第一行应有真实页签/新建 +/全部页签入口，上行右端命令区默认有 … 添加入口：${JSON.stringify(shape.heads.rightTools)}`,
  )
  assert(
    shape.heads.center.pins &&
      shape.heads.center.filter &&
      !shape.heads.center.tabs &&
      !shape.heads.center.assistant,
    `第二行编辑器抬头应有下行命令条与过滤、无页签、Web 无助手：${JSON.stringify(shape.heads.center)}`,
  )
  await ctx.close()
  return `同构 ${shape.left.tag}.${shape.left.classes}｜子元素 ${shape.left.children}（data-dock 分别 left/right；槽内块不同属内容差异）；左抬头固定开关在前＋无添加左区工具，右抬头无按钮；第一行页签/上行命令区/右槽开关，第二行下行命令条/过滤，Web 无助手`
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

  /** 用真鼠标从手柄中点拖 dx（左槽向右为正；右槽向左为正） */
  const drag = async (side, dx) => {
    const box = await page.locator(`#dock-${side} .dock-resize`).boundingBox()
    assert(box, `${side} 槽手柄应有可拖区域`)
    const x = box.x + box.width / 2
    const y = box.y + Math.min(120, box.height / 2)
    await page.mouse.move(x, y)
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
  await page.waitForTimeout(120)
  const hidden = await read()
  assert(hidden.widths.left <= 0.5, `关掉的左槽应把列宽收成 0：${hidden.widths.left}`)
  await page.evaluate(() => window.__qua.invoke('core.dock/toggle-left'))
  await page.waitForTimeout(120)
  const reopened = await read()
  assert(
    Math.abs(reopened.widths.left - wide.widths.left) <= 1 && reopened.dock.left.width === wide.dock.left.width,
    `重新打开应从 prefs 写回宽度：${JSON.stringify(reopened.dock.left)} / ${reopened.widths.left}`,
  )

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

  // 压缩区间（< 840）：手柄收起，宽度回落到下限，且不横向溢出
  await page.setViewportSize({ width: 800, height: 900 })
  await page.waitForTimeout(120)
  const compact = await read()
  assert(compact.handles.left === 'none' && compact.handles.right === 'none', `压缩区间应收起手柄：${JSON.stringify(compact.handles)}`)
  assert(Math.abs(compact.widths.left - 180) <= 1 && Math.abs(compact.widths.right - 180) <= 1, `压缩区间两侧应锁在下限：${JSON.stringify(compact.widths)}`)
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

await check('A18t 收纳盘：盘内小卡贴**盘内容盒**右缘（A18 口径的所在容器）；收起高度与张数无关；三颗按钮与普通卡同列', async () => {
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
        close: headBtn(card, 'close'),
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
    await trayCard.locator('.dock-card-title').click()
    await page.waitForTimeout(150)
  }
  const trayHeight = () =>
    page.evaluate(() => document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]').getBoundingClientRect().height)
  const isCollapsed = () =>
    page.evaluate(() => document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"]').dataset.collapsed === '1')
  const closeOpacity = () =>
    page.evaluate(
      () =>
        Number(
          getComputedStyle(
            document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"] > .dock-card-head [data-dock-action="close"]'),
          ).opacity,
        ),
    )

  // 静置只剩名字：按钮淡出但**永远占位**（列与右缘不动，没有虚边）／悬停这张卡进场／离开回淡出
  assert((await closeOpacity()) === 0, '静置时盘头按钮应淡出（名字留守，留白是标签不是死空间）')
  await trayCard.locator('.dock-card-head').hover()
  await page.waitForTimeout(180)
  assert((await closeOpacity()) === 1, '悬停这张卡应显形盘头按钮')
  await page.mouse.move(720, 400)
  await page.waitForTimeout(180)
  assert((await closeOpacity()) === 0, '离开应回到只剩名字')

  await collapseTray()
  assert(await isCollapsed(), '点盘头应收起这只盘')
  await page.mouse.move(720, 400)
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
  await page.waitForTimeout(180)
  const collapsedHead = await page.evaluate(() => {
    const head = document.querySelector('#dock-left-stack > .dock-card[data-card-id^="tray:"] > .dock-card-head')
    const collapse = head?.querySelector('[data-dock-action="collapse"]')
    const close = head?.querySelector('[data-dock-action="close"]')
    return {
      collapse: collapse ? Number(getComputedStyle(collapse).opacity) : -1,
      close: close ? Number(getComputedStyle(close).opacity) : -1,
    }
  })
  assert(collapsedHead.collapse === 1 && collapsedHead.close === 0,
    `收起的卡只常驻展开箭头，右侧关闭仍需悬停/聚焦：${JSON.stringify(collapsedHead)}`)
  const h4 = await trayHeight()

  // 对照：一张普通卡收起后的高度——盘收起与「一张普通卡头」同构，不新增视觉词汇
  const cal = page.locator('#dock-left-stack > .dock-card[data-card-id="calendar"]')
  await cal.locator('.dock-card-head').first().click()
  await page.waitForTimeout(150)
  const calH = await page.evaluate(() => document.querySelector('#dock-left-stack > .dock-card[data-card-id="calendar"]').getBoundingClientRect().height)
  assert(Math.abs(h4 - calH) <= 1, `收起的盘应与收起的普通卡同高（盘收起＝一颗卡头）：${h4} vs ${calH}`)

  // 三颗按钮与普通卡同列（A24 的列不变量）：收起／单卡／关闭的 x 逐一比对
  const calBtns = await page.evaluate(() => {
    const card = document.querySelector('#dock-left-stack > .dock-card[data-card-id="calendar"]')
    const cx = (action) => {
      const b = card.querySelector(`:scope > .dock-card-head [data-dock-action="${action}"]`)
      const r = b.getBoundingClientRect()
      return +(r.left + r.width / 2).toFixed(1)
    }
    return { collapse: cx('collapse'), solo: cx('solo'), close: cx('close') }
  })
  for (const k of ['collapse', 'solo', 'close']) {
    assert(Math.abs(geo.btns[k] - calBtns[k]) <= 1, `盘头 ${k} 按钮应与普通卡同列：${geo.btns[k]} vs ${calBtns[k]}`)
  }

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

await check('A1 同容器相邻块间距全等（offset 差值集合大小 = 1）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  // 取同一层（data-depth 相同且相邻）的块，量「上一块底 → 本块顶」的间距
  const gaps = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    const out = []
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i].dataset.depth
      if (rows[i - 1].dataset.depth !== d) continue
      const a = rows[i - 1].getBoundingClientRect()
      const b = rows[i].getBoundingClientRect()
      out.push(Math.round((b.top - a.bottom) * 10) / 10)
    }
    return out
  })
  assert(gaps.length >= 3, `假数据里应有足够多的同层相邻块，实际 ${gaps.length}`)
  const uniq = [...new Set(gaps)]
  assert(uniq.length === 1, `同容器相邻块间距应全等，实测 ${JSON.stringify(uniq)}（样本 ${gaps.length}）`)
  await ctx.close()
  return `${gaps.length} 对相邻块，间距恒为 ${uniq[0]}px`
})

/* ---------------------------------------------------------------- A2 */

await check('A2 通用块样式 padding-block / margin 为 0（S2：豁免只有渲染器 inset）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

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
   *       豁免只给它：仍要求 margin 为 0，且只有根行带这一格；别的块照旧全零。
   */
  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#editor .blk')].map((el) => {
        const s = getComputedStyle(el)
        return {
          depth: el.dataset.depth,
          titleGap: el.dataset.titleGap === '1',
          pad: parseFloat(s.paddingTop) + parseFloat(s.paddingBottom),
          mar: parseFloat(s.marginTop) + parseFloat(s.marginBottom),
        }
      }),
    )

  const all = await read()
  const bad = all.filter((x) => (x.titleGap ? x.pad > 16.5 || x.mar > 0.5 : x.pad > 0.5 || x.mar > 0.5))
  assert(all.length > 0, '应有块')
  assert(bad.length === 0, `块的 padding-block/margin 必须为 0（只在标题-正文气口留一格）：${JSON.stringify(bad.slice(0, 4))}`)
  const gaps = all.filter((x) => x.titleGap).length
  assert(gaps > 0, '主编辑面的页根行应带标题-正文气口（缺了行高会短 16px）')

  await ctx.close()
  return `单一内建样式：${all.length} 块全零 padding-block/margin（${gaps} 条根行的气口是唯一 inset）`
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
        const tx = el.querySelector(':scope > .tx')
        const mk = el.querySelector(':scope > .left > .marker')
        if (!tx || !mk) continue
        const cs = getComputedStyle(tx)
        const lh = parseFloat(cs.lineHeight)
        const t = tx.getBoundingClientRect()
        const m = mk.getBoundingClientRect()
        const rule = tx.querySelector(':scope > .divider-rule')
        // 分割线没有字：它的「行」就是那条线本身
        const ref = rule ? (r) => (r.top + r.bottom) / 2 : null
        const lineCenter = rule ? ref(rule.getBoundingClientRect()) : t.top + lh / 2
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
          mk('a29-embed', '露面', { _embed: { block: 'a29-q', view: '' } }),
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
      const chip = bx(el.querySelector(':scope > .blk-tags .tag-chip[data-tag-id]'))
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
      const chip = bx(own(next)?.querySelector(':scope > .blk-tags .tag-chip[data-tag-id]'))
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
      lines: Math.round((el.querySelector(':scope > .tx').getBoundingClientRect().height) / parseFloat(getComputedStyle(el.querySelector(':scope > .tx')).lineHeight)),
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
      out.push({
        id: el.dataset.blockId.slice(-4),
        depth: Number(el.dataset.depth),
        gap,
        headCount: heads.length,
        headBottom: heads.length ? +Math.max(...heads.map((h) => h.getBoundingClientRect().bottom)).toFixed(1) : null,
        rowTop: +er.top.toFixed(1),
        rowBottom: +er.bottom.toFixed(1),
        // 块标那一行的**顶**：带头时它落在头的下方（中间隔一道 row-gap），不带头时就是行顶
        contentTop: +lr.top.toFixed(1),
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

  // ④ 不伸进头里：起点在块标下方 ⇒ 必在头底之下
  const inHead = headed.filter((x) => x.visibleTop < x.headBottom - 0.5)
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

await check('A23b 根行同时带面包屑＋别名头（两个头）：偏移按头数乘，不是只让第一个头生效', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1400, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)
  // 页的成员栏按规范序最前；面包屑行住在「引用」栏，先切过去再读
  await page.click('#editor .mount .mount-tabs [data-tab="refs"]')
  await page.waitForTimeout(250)
  await page.waitForTimeout(150)

  /**
   * **判据**：同 A23，但场景是**两个头**（面包屑在上、别名头在下）。
   *
   * 为什么单独一条：起点是 `头数 × (头高 ＋ 行距)`。这个乘法最容易被后人改成
   * 「只在有一个头时加一次」——那种写法在 A23 的场景（一个头）里**完全正确**，
   * 只在两个头时少加一段，而两个头的组合（反链／查询结果就地展开到一页块）恰恰是常见的。
   *
   * 造法：在反链 footer 里点行首面包屑 ⇒ 把那个祖先装成这一栏的根。
   * 祖先若是页块，它自己就带别名头 ⇒ 根行上两个头同时出现。
   */
  const crumbId = await page.evaluate(
    () => document.querySelector('#editor .mount .blk[data-depth="0"] > .blk-context .blk-context-cell')?.dataset.crumbFor ?? '',
  )
  assert(crumbId, '前置：反链行首应有可展开的面包屑')
  await page.locator('#editor .mount .blk[data-depth="0"] > .blk-context .blk-context-cell').first().click()
  await page.waitForTimeout(300)

  const r = await page.evaluate(() => {
    const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-rail-gap'))
    const out = []
    for (const el of document.querySelectorAll('#editor .blk[data-depth="0"]')) {
      const self = el.querySelector(':scope > .rail-self')
      const mk = el.querySelector(':scope > .left > .marker')
      const heads = [...el.querySelectorAll(':scope > .blk-alias, :scope > .blk-context')]
      if (!self || !mk || heads.length < 2) continue
      const sr = self.getBoundingClientRect()
      const mr = mk.getBoundingClientRect()
      const headBottom = Math.max(...heads.map((h) => h.getBoundingClientRect().bottom))
      out.push({
        id: el.dataset.blockId.slice(-4),
        gap,
        headCount: heads.length,
        headRows: getComputedStyle(el).getPropertyValue('--head-rows'),
        headBottom: +headBottom.toFixed(1),
        contentTop: +el.querySelector(':scope > .left').getBoundingClientRect().top.toFixed(1),
        // 命中区（段盒）与可见线分别量：段盒贴块标那一行的顶，可见线从块标下方 gap 起
        startTop: +sr.top.toFixed(1),
        visibleTop: +(sr.top + parseFloat(getComputedStyle(self, '::after').top)).toFixed(1),
        markerCenter: +(mr.top + mr.height / 2).toFixed(1),
      })
    }
    return out
  })

  assert(r.length > 0, `前置：应出现「面包屑＋别名头」两个头的根行：${JSON.stringify(r)}`)
  const badBox = r.filter((x) => Math.abs(x.startTop - x.contentTop) > 1)
  assert(badBox.length === 0, `两个头的根行，段盒须贴块标那一行的顶（头底＋行距），实际：${JSON.stringify(badBox)}`)
  const badStart = r.filter((x) => Math.abs(x.visibleTop - (x.markerCenter + x.gap)) > 0.6)
  assert(badStart.length === 0, `两个头的根行，可见线须从块标下方 ${r[0].gap}px 起，实际：${JSON.stringify(badStart)}`)
  const inHead = r.filter((x) => x.visibleTop < x.headBottom - 0.5)
  assert(inHead.length === 0, `两个头的根行，线不许伸进头里：${JSON.stringify(inHead)}`)

  await ctx.close()
  return `${r.length} 行两个头的根行：可见起点＝块标下方 ${r[0].gap}px、零伸进头里（起点 ${r[0].visibleTop} / 头底 ${r[0].headBottom} / 块标中心 ${r[0].markerCenter} / --head-rows ${r[0].headRows}）`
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

await check('A21 日历卡：一格一天、周一起始、点一格去那天；写过的那天有标记', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(400)

  /**
   * **判据**（四条，都是日历自己要说的事）：
   *   ① 一屏一个月：格数 ＝ 这个月的天数，月外留空（不画邻月日期）；
   *   ② 周一起始：表头是「一…日」，且 1 号落在它真实的那一格；
   *   ③ **写过的那天要看得见**（`data-written`）——日历一半的用处是「这天写过」；
   *   ④ **点一格 ＝ 去那天**：没写过的天空天壳不写库、不点亮圆点；落笔写了才变「写过」。
   *
   * ⚠️ ③ 特别值得钉：只画数字的日历看起来完全正常，但「哪天写过」看不出来 ——
   *    而那正是用户打开日历的理由。
   */
  const before = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    if (!card) return { missing: true }
    const cells = [...card.querySelectorAll('.cal-cell:not(.cal-pad)')]
    return {
      title: card.querySelector('.dock-card-title')?.textContent ?? '',
      label: card.querySelector('.cal-label')?.textContent ?? '',
      weekdays: [...card.querySelectorAll('.cal-week')].map((w) => w.textContent),
      cellCount: cells.length,
      pads: card.querySelectorAll('.cal-pad').length,
      today: cells.filter((c) => c.dataset.today === '1').map((c) => c.dataset.date),
      written: cells.filter((c) => c.dataset.written === '1').map((c) => c.dataset.date),
      dates: cells.map((c) => c.dataset.date),
    }
  })
  assert(!before.missing, '默认左槽应有日历卡（派生卡，靠 cards 里的 `calendar`）')
  assert(before.weekdays.join(',') === '一,二,三,四,五,六,日', `表头应周一起始：${before.weekdays.join(',')}`)
  assert(before.cellCount >= 28 && before.cellCount <= 31, `一屏一个月（28–31 格）：${before.cellCount}`)
  assert(before.today.length === 1, `今天应恰好有一格被标出：${JSON.stringify(before.today)}`)

  // ① 月外留空：格数 ＋ 空位数 ＝ 这个月占的格（含 1 号之前的那几格）
  const y = Number(before.today[0].slice(0, 4))
  const m = Number(before.today[0].slice(5, 7))
  const days = new Date(y, m, 0).getDate()
  assert(before.cellCount === days, `${y}-${m} 应有 ${days} 格，实际 ${before.cellCount}`)
  // 1 号之前的空位数 ＝ 1 号是周几（周一起始 ⇒ 周一为 0）。
  // 月网格把首尾都补齐成整周（尾部空位让最后一行也满 7 格），所以数「1 号之前」那段，
  // 不是全部 .cal-pad
  const gridSeq = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    return [...card.querySelectorAll('.cal-cell')].map((el) => (el.classList.contains('cal-pad') ? 'pad' : 'day'))
  })
  const firstPad = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const leadingPads = gridSeq.indexOf('day')
  assert(leadingPads === firstPad, `1 号之前的空位应是 ${firstPad} 个（周一起始），实际 ${leadingPads}`)
  assert(gridSeq.length % 7 === 0, `网格应补齐成整周（7 的倍数）：${gridSeq.length}`)

  // ③ 写过的那天要有标记（种子库里今天一定写过）
  assert(before.written.length >= 1, `有内容的日期必须标出来（否则日历只剩数字）：${JSON.stringify(before.written)}`)
  assert(before.written.includes(before.today[0]), `今天写过，应带 written 标记：${JSON.stringify(before.written)}`)

  /**
   * ③b **点落在数字的正下方、与数字同一个竖中线**（2026-10-30 加）。
   *
   * 点是对**数字**的描述（「这天写过」）⇒ 它必须落在数字的轴上。贴在格子右下角时
   * 点与数字中心差 8.6px（实测），整片格子读起来是「每个数字右下角各挂了一点」，
   * 而不是「这个数字下面有个点」。
   *
   * ⚠️ **纵向不能拿数字的行盒比**：行盒含半行距（实测 19px，字形只有 9px），
   *    点在字形下方却仍在行盒内 ⇒ 判「点必须在行盒之下」会假红。判**中心**关系：
   *    点的顶在数字中心之下、点的中心明显低于数字中心。
   */
  const dots = await page.evaluate(() => {
    const out = []
    for (const cell of document.querySelectorAll('#dock-left .cal-cell')) {
      const day = cell.querySelector('.cal-day')
      const dot = cell.querySelector('.cal-dot')
      if (!day || !dot) continue
      const d = day.getBoundingClientRect()
      const t = dot.getBoundingClientRect()
      out.push({
        date: cell.dataset.date,
        dx: +(t.left + t.width / 2 - (d.left + d.width / 2)).toFixed(2),
        belowCenter: +(t.top - (d.top + d.height / 2)).toFixed(2),
        centerDrop: +(t.top + t.height / 2 - (d.top + d.height / 2)).toFixed(2),
      })
    }
    return out
  })
  assert(dots.length >= 1, `写过的那天应真的画一颗点：${JSON.stringify(dots)}`)
  const offAxis = dots.filter((d) => Math.abs(d.dx) > 0.6)
  assert(offAxis.length === 0, `点必须与数字同一竖中线（否则读作「数字右下角挂了一点」）：${JSON.stringify(offAxis)}`)
  const notBelow = dots.filter((d) => d.belowCenter < 0 || d.centerDrop < 4)
  assert(notBelow.length === 0, `点必须落在数字下面（顶在数字中心之下、中心明显更低）：${JSON.stringify(notBelow)}`)

  // ④ 点一个**没写过**的日期 ⇒ 中心槽换成那天的空天壳；落笔写了才变「写过」
  const blank = before.dates.find((d) => !before.written.includes(d))
  assert(blank, `本月应有一个没写过的日期可点：${JSON.stringify(before.written)}`)
  await page.locator(`#dock-left .cal-cell[data-date="${blank}"]`).click()
  await page.waitForTimeout(450)
  const openedShell = await page.evaluate((d) => {
    const cell = document.querySelector(`#dock-left .cal-cell[data-date="${d}"]`)
    return {
      written: cell?.dataset.written === '1',
      shell: document.querySelector('#editor .sec[data-shell]')?.dataset.shell ?? '',
      day: Boolean(window.__qua.__editor.store.blocks.find((b) => b.props?._date === d)),
    }
  }, blank)
  assert(openedShell.shell === blank && !openedShell.day, `点没写过的日期应开空天壳、不写库：${JSON.stringify(openedShell)}`)
  assert(!openedShell.written, `只是点开空天不该点亮「写过」圆点：${JSON.stringify(openedShell)}`)
  await page.locator(`#editor .sec[data-shell="${blank}"] .shell-row`).click()
  await page.waitForTimeout(400)
  await page.keyboard.type('日历落笔')
  await page.waitForTimeout(450)
  const after = await page.evaluate((d) => {
    const cell = document.querySelector(`#dock-left .cal-cell[data-date="${d}"]`)
    return {
      written: cell?.dataset.written === '1',
      dot: Boolean(cell?.querySelector('.cal-dot')),
      day: Boolean(window.__qua.__editor.store.blocks.find((b) => b.props?._date === d)),
    }
  }, blank)
  assert(after.written && after.dot && after.day, `落笔写了才标成「写过」并画圆点：${JSON.stringify(after)}`)

  /**
   * ⑤ 翻月之后的年月快跳：月份标签开浮层（卡头只放卡级控件）；浮层里
   * 月份格 → 年份开关切十年格 → 选年回月份格 → 选月落地；底部回到本月；
   * 同一标签再点＝收起。只验证「能翻月」会漏掉远月到不了（闻不到年格）
   * 和快跳不落回卡（月网格不跟着变）两段。
   */
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  await page.locator('#dock-left .cal-head .cal-nav').last().click()
  await page.waitForTimeout(120)
  const far = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    return {
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      month: card?.querySelector('.cal-cell[data-date]')?.dataset.date?.slice(0, 7) ?? '',
    }
  })
  assert(far.label !== before.label && far.month, `← → 应真的翻月：${JSON.stringify({ far, was: before.label })}`)
  await page.locator('#dock-left .cal-label').click()
  await page.waitForSelector('.popover.datepick-pop .cal-jump', { timeout: 3000 })
  const opened = await page.evaluate(() => {
    const pop = document.querySelector('.popover.datepick-pop')
    const root = pop?.querySelector('.cal-jump')
    const units = [...root.querySelectorAll('.datepick-unit')]
    return {
      months: units.length,
      current: units.filter((u) => u.dataset.current === '1').map((u) => u.dataset.date ?? ''),
      year: root.querySelector('.cal-jump-year')?.textContent ?? '',
      aria: root.querySelector('.cal-jump-year')?.getAttribute('aria-expanded') ?? '',
      foot: root.querySelector('.cal-jump-today')?.textContent ?? '',
      overflow: pop ? pop.scrollWidth > pop.clientWidth : null,
      role: pop?.getAttribute('role') ?? '',
    }
  })
  assert(opened.role === 'dialog' && opened.months === 12, `月份标签应开年月快跳（12 个月）：${JSON.stringify(opened)}`)
  assert(
    opened.current.length === 1 && opened.current[0].startsWith(far.month),
    `快跳开窗应高亮卡上当前看的月份：${JSON.stringify({ far, opened })}`,
  )
  assert(opened.year.includes(far.month.slice(0, 4)) && opened.aria === 'false', `头部应显示当前年并可切年格：${JSON.stringify(opened)}`)
  assert(opened.foot && opened.overflow === false, `底部应有回到本月且不横向溢出：${JSON.stringify(opened)}`)

  const farYear = far.month.slice(0, 4)
  await page.locator('.cal-jump .cal-jump-year').click()
  await page.waitForTimeout(150)
  const yearView = await page.evaluate(() => {
    const root = document.querySelector('.cal-jump')
    const units = [...root.querySelectorAll('.datepick-unit')]
    return {
      count: units.length,
      years: units.map((u) => u.textContent ?? ''),
      current: units.find((u) => u.dataset.current === '1')?.textContent ?? '',
      range: root.querySelector('.cal-jump-year')?.textContent ?? '',
      aria: root.querySelector('.cal-jump-year')?.getAttribute('aria-expanded') ?? '',
    }
  })
  assert(yearView.count === 10 && yearView.aria === 'true', `年份开关应切十年格（10 个年格）：${JSON.stringify(yearView)}`)
  const [decadeStart, decadeEnd] = yearView.range.split('–').map(Number)
  assert(
    yearView.current === farYear && Number(farYear) >= decadeStart && Number(farYear) <= decadeEnd,
    `年格应落在当前十年并高亮正在看的那一年：${JSON.stringify({ farYear, yearView })}`,
  )

  const pickedYear = yearView.years.find((y) => y !== farYear)
  assert(pickedYear, `年格应含另一年可跳：${JSON.stringify(yearView)}`)
  await page.locator(`.cal-jump .datepick-unit[data-date="${pickedYear}-01-01"]`).click()
  await page.waitForTimeout(150)
  const backMonth = await page.evaluate(() => {
    const root = document.querySelector('.cal-jump')
    const mid = root?.querySelector('.cal-jump-year')
    return {
      months: root?.querySelectorAll('.datepick-unit').length ?? 0,
      year: mid?.textContent ?? '',
      focus: document.activeElement === mid,
    }
  })
  assert(backMonth.months === 12 && backMonth.year === pickedYear, `选完年应回月份格且头部换成该年：${JSON.stringify(backMonth)}`)
  assert(backMonth.focus, `选完年焦点应留在年份开关（键盘不丢）：${JSON.stringify(backMonth)}`)

  const wantMonth = `${pickedYear}-03`
  await page.locator(`.cal-jump .datepick-unit[data-date="${wantMonth}-01"]`).click()
  await page.waitForTimeout(200)
  const jumped = await page.evaluate(() => {
    const card = document.querySelector('#dock-left .dock-card[data-card-id="calendar"]')
    return {
      popovers: document.querySelectorAll('.popover.datepick-pop').length,
      label: card?.querySelector('.cal-label')?.textContent ?? '',
      month: card?.querySelector('.cal-cell[data-date]')?.dataset.date?.slice(0, 7) ?? '',
    }
  })
  assert(jumped.popovers === 0 && jumped.month === wantMonth, `选月应关浮层并把卡切到该月：${JSON.stringify({ wantMonth, jumped })}`)

  await page.locator('#dock-left .cal-label').click()
  await page.waitForSelector('.cal-jump-today', { timeout: 3000 })
  await page.locator('.cal-jump-today').click()
  await page.waitForTimeout(180)
  const todayBack = await page.evaluate(() => ({
    popovers: document.querySelectorAll('.popover.datepick-pop').length,
    label: document.querySelector('#dock-left .cal-label')?.textContent ?? '',
    month: document.querySelector('#dock-left .dock-card[data-card-id="calendar"] .cal-cell[data-date]')?.dataset.date?.slice(0, 7) ?? '',
  }))
  assert(
    todayBack.popovers === 0 && todayBack.label === before.label && todayBack.month === before.today[0].slice(0, 7),
    `底部回到本月应关闭浮层并把卡切回本月：${JSON.stringify({ before: before.label, todayBack })}`,
  )

  await page.locator('#dock-left .cal-label').click()
  await page.waitForSelector('.cal-jump', { timeout: 3000 })
  await page.locator('#dock-left .cal-label').click()
  await page.waitForTimeout(150)
  const toggledOff = await page.evaluate(() => document.querySelectorAll('.popover.datepick-pop').length)
  assert(toggledOff === 0, `同一月份标签再点一次应收起快跳：${toggledOff}`)

  await ctx.close()
  return `日历 ${before.label}：${before.cellCount} 格 ＋ ${before.pads} 空位（周一起始）；写过 ${before.written.length} 天；点 ${blank} ⇒ 打开且立刻标为写过；月份标签开年月快跳（12 月 / 10 年格），选 ${wantMonth} 落地、回到本月、再点收起`
})

/* ---------------------------------------------------------------- A22 */

await check('A22 卡里的一列块与空态只有一个产地（`card-parts`）：形状一致、空态有话说', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(400)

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
 * （`chrome/reconcile.ts`）：节点身份不变（probe 标记还在、同一元素），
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
    const cells = [...document.querySelectorAll('#dock-left .cal-cell:not(.cal-pad)')]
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

await check('A24 卡头右侧同构：每张卡都是「单卡／关闭」两格；关闭贴内容区右缘、跨卡同一列', async () => {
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
        const gripEl = head.querySelector(':scope > .dock-card-grip')
        const gripRect = gripEl.getBoundingClientRect()
        const gripSvg = gripEl.querySelector('svg')?.getBoundingClientRect()
        out.push({
          id: card.dataset.cardId,
          side,
          kind: card.dataset.window === '1' ? 'window' : card.dataset.widget === '1' ? 'widget' : 'derived',
          headRight: +hr.right.toFixed(1),
          padR: parseFloat(getComputedStyle(head).paddingRight),
          btns,
          grip: {
            transform: getComputedStyle(gripEl).transform,
            w: +gripRect.width.toFixed(2),
            h: +gripRect.height.toFixed(2),
            svgW: gripSvg ? +gripSvg.width.toFixed(2) : 0,
            svgH: gripSvg ? +gripSvg.height.toFixed(2) : 0,
          },
        })
      }
    }
    return out
  })

  assert(m.length >= 4, `应至少量到 4 张卡（派生＋窗口）：${JSON.stringify(m.map((c) => c.id))}`)
  assert(new Set(m.map((c) => c.kind)).size >= 2, `应同时量到两种来源的卡：${JSON.stringify(m.map((c) => c.kind))}`)
  const iconSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-icon-md')),
  )
  for (const c of m) {
    // grip 保持图标原尺寸：1.2x 是显示感应区，不是视觉缩放，也不能改布局盒
    assert(c.grip.transform === 'none', `${c.id}：grip 不应有缩放 transform：${JSON.stringify(c.grip)}`)
    assert(
      Math.abs(c.grip.w - iconSize) <= 0.5 && Math.abs(c.grip.h - iconSize) <= 0.5,
      `${c.id}：grip 渲染盒应为正常图标尺寸 ${iconSize}：${JSON.stringify(c.grip)}`,
    )
    assert(
      Math.abs(c.grip.w - c.grip.svgW) <= 0.5 && Math.abs(c.grip.h - c.grip.svgH) <= 0.5,
      `${c.id}：grip 外盒应与 svg 同尺寸（未被放大）：${JSON.stringify(c.grip)}`,
    )
  }

  // 卡头静置**只剩名字**（按钮淡出但永远占位）：几何不受淡显影响，
  // 但「关闭不能靠透明隐藏」这条要在**按钮显形的那一刻**验——悬停每一张卡读一次。
  for (const c of m) {
    // id 里有 `cmd:` 这类冒号——带引号的属性选择器原样可用（CSS.escape 是页面全局，Node 侧没有）
    const sel = `#dock-${c.side}-stack > .dock-card[data-card-id="${c.id}"] > .dock-card-head`
    await page.hover(sel)
    await page.waitForTimeout(180)
    const op = await page.evaluate((s) => {
      const head = document.querySelector(s)
      return {
        head: Number(getComputedStyle(head).opacity),
        close: Number(getComputedStyle(head.querySelector('[data-dock-action="close"]')).opacity),
        grip: Number(getComputedStyle(head.querySelector(':scope > .dock-card-grip')).opacity),
      }
    }, sel)
    assert(
      op.head === 1 && op.close > 0 && op.grip > 0.95,
      `${c.id}：悬停这张卡应显形按钮与 grip，关闭不可见时不得是单颗透明：${JSON.stringify(op)}`,
    )
  }

  // 悬停循环会把指针留在最后一张卡上：静置读数前先真实移开指针并放弃焦点
  await page.mouse.move(5, 5)
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.waitForTimeout(200)

  // 静置头的文字只报「正文看不出的上下文」：自明卡（quiet）闭嘴只剩留白，
  // 窗口卡的块路径留守；grip 静置隐藏（opacity 0），悬停/焦点时才显形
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
  assert(rest.quiet && rest.quiet.title === 0 && rest.quiet.grip === 0,
    `自明卡静置应闭嘴且 grip 隐藏（「日历」不压着月份导航再报一遍名字）：${JSON.stringify(rest.quiet)}`)
  assert(rest.win && rest.win.title > 0 && rest.win.grip === 0,
    `窗口卡的路径是正文看不出的上下文，静置应留守且 grip 隐藏：${JSON.stringify(rest.win)}`)

  const columns = { left: { close: new Set(), solo: new Set() }, right: { close: new Set(), solo: new Set() } }
  for (const c of m) {
    // 卡头：收起（最左）＋ 常驻（仅窗口卡，紧挨收起）＋ 单卡 ＋ 关闭。
    // 常驻放左侧是有意的：solo／关闭的 x 是跨卡对齐的列不变量，右侧多一颗就会把家具卡推歪。
    // **不许有「本卡专属动作」**：同理，作用于内容的动作长在 body 里。
    const right = c.btns.filter((b) => b.action !== 'collapse' && b.action !== 'pin')
    assert(
      right.length === 2 && (c.kind === 'window' ? c.btns.length === 4 : c.btns.length === 3),
      `${c.id}（${c.kind}）：卡头应有 收起${c.kind === 'window' ? '／常驻' : ''}／单卡／关闭，实际 ${JSON.stringify(c.btns)}`,
    )
    const close = right.find((b) => b.action === 'close')
    const solo = right.find((b) => b.action === 'solo')
    const pin = right.find((b) => b.action === 'pin') ?? c.btns.find((b) => b.action === 'pin')
    assert(close && solo, `${c.id}：右侧应有单卡＋关闭：${JSON.stringify(c.btns)}`)
    assert(c.kind !== 'window' || pin, `${c.id}：窗口卡必须有常驻开关：${JSON.stringify(c.btns)}`)
    assert(c.kind === 'window' || !pin, `${c.id}：家具卡不给常驻开关：${JSON.stringify(c.btns)}`)
    // 判据是「头**可见时**最右一颗贴内容区右缘」：头平时整条淡出（没有半颗按钮藏着的中间态），
    // 显形那一刻的几何由上面的 hover 循环验过 opacity——这里只钉列与右缘。
    assert(
      Math.abs(close.right - (c.headRight - c.padR)) <= 1,
      `${c.id}：关闭应贴内容区右缘：${JSON.stringify({ close, headRight: c.headRight, padR: c.padR })}`,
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
      `${side} 槽所有卡的关闭必须在同一列：${JSON.stringify([...columns[side].close])}`,
    )
    assert(
      columns[side].solo.size === 1,
      `${side} 槽所有卡的单卡必须在同一列：${JSON.stringify([...columns[side].solo])}`,
    )
  }

  await ctx.close()
  return `${m.length} 张卡（${[...new Set(m.map((c) => c.kind))].join('/')}）：左槽关闭 x=${[...columns.left.close][0]}、右槽 x=${[...columns.right.close][0]}；关闭右缘＝内容区右缘`
})

/* ---------------------------------------------------------------- A24b */

await check('A24b grip 1.2x 只是显示感应区：真实鼠标移动/几何/命中、键盘焦点、邻近空白右键不被吞', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  const targets = [
    { side: 'left', id: 'calendar' },
    { side: 'right', id: 'trash' },
  ]
  const readTarget = async (side, id) => {
    return await page.evaluate(
      ({ side, id }) => {
        const card = document.querySelector(`#dock-${side}-stack > .dock-card[data-card-id="${id}"]`)
        if (!card) return null
        const head = card.querySelector(':scope > .dock-card-head')
        const grip = head?.querySelector(':scope > .dock-card-grip')
        const svg = grip?.querySelector('svg')
        if (!card || !head || !grip || !svg) return null
        const cr = card.getBoundingClientRect()
        const hr = head.getBoundingClientRect()
        const gr = grip.getBoundingClientRect()
        const sr = svg.getBoundingClientRect()
        const out = { x: cr.left - 2, y: gr.top + gr.height / 2 }
        const hitGrip = document.elementFromPoint(gr.left + gr.width / 2, gr.top + gr.height / 2)
        const hitOut = document.elementFromPoint(out.x, out.y)
        return {
          out,
          card: { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, w: cr.width, h: cr.height },
          head: { left: hr.left, right: hr.right, top: hr.top, bottom: hr.bottom },
          grip: { left: gr.left, right: gr.right, top: gr.top, bottom: gr.bottom, w: gr.width, h: gr.height },
          svg: { w: sr.width, h: sr.height },
          opacity: Number(getComputedStyle(grip).opacity),
          titleOpacity: Number(getComputedStyle(head.querySelector(':scope > .dock-card-title')).opacity),
          transform: getComputedStyle(grip).transform,
          near: card.dataset.gripNear ?? '',
          hitGrip: hitGrip
            ? `${hitGrip.tagName}.${String(hitGrip.className)}|grip=${!!hitGrip.closest('.dock-card-grip')}|head=${!!hitGrip.closest('.dock-card-head')}`
            : '(none)',
          hitOut: hitOut
            ? `${hitOut.tagName}.${String(hitOut.className)}|card=${!!hitOut.closest('.dock-card')}|stack=${!!hitOut.closest('.dock-stack')}`
            : '(none)',
        }
      },
      { side, id },
    )
  }

  // 静置：无 hover / 无 focus / 无感应
  await page.mouse.move(5, 5)
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  await page.waitForTimeout(220)

  for (const { side, id } of targets) {
    let s = await readTarget(side, id)
    assert(s, `前置：${side} 槽应有 ${id} 卡`)
    assert(s.opacity === 0, `${side}/${id}：静置 grip 应隐藏：${s.opacity}`)
    assert(s.transform === 'none', `${side}/${id}：grip 不得缩放：${s.transform}`)
    assert(
      Math.abs(s.grip.w - s.svg.w) <= 0.5 && Math.abs(s.grip.h - s.svg.h) <= 0.5,
      `${side}/${id}：grip 外盒应等于图标原尺寸：${JSON.stringify({ grip: s.grip, svg: s.svg })}`,
    )
    assert(s.hitGrip.includes('grip=false') && s.hitGrip.includes('head=true'), `${side}/${id}：grip 自身不得成为命中目标（pointer-events:none）：${s.hitGrip}`)
    assert(s.hitOut.includes('card=false') && s.hitOut.includes('stack=true'), `${side}/${id}：卡外邻近空白命中应是槽栈：${s.hitOut}`)

    // 悬停整张卡（真实鼠标移到卡身）→ grip 与自明卡标题进场；移开 → 隐藏
    const bodyX = s.card.left + s.card.w / 2
    const bodyY = s.card.top + Math.min(s.card.h / 2, 80)
    await page.mouse.move(bodyX, bodyY)
    await page.mouse.move(bodyX + 2, bodyY + 2)
    await page.waitForTimeout(200)
    let hov = await readTarget(side, id)
    assert(hov.opacity > 0.95 && hov.titleOpacity > 0.95, `${side}/${id}：悬停卡片应显示 grip 与标题：${JSON.stringify({ opacity: hov.opacity, title: hov.titleOpacity })}`)
    await page.mouse.move(5, 5)
    await page.waitForTimeout(220)
    let away = await readTarget(side, id)
    assert(away.opacity === 0, `${side}/${id}：鼠标移开应隐藏 grip：${away.opacity}`)

    // 感应区边界：1.2x（各边扩 10%）内挂 data-grip-near，稍微越界即摘；两侧都在卡内以便独立于 hover 验证属性
    s = await readTarget(side, id)
    const padX = s.grip.w * 0.1
    const inZone = { x: s.grip.left - padX * 0.75, y: s.grip.top + s.grip.h / 2 }
    const outZone = { x: s.grip.left - padX - 0.9, y: s.grip.top + s.grip.h / 2 }
    assert(inZone.x > s.card.left && outZone.x > s.card.left, `前置：边界测试点应仍在卡内：${JSON.stringify({ inZone, outZone, cardLeft: s.card.left })}`)
    await page.mouse.move(inZone.x, inZone.y)
    await page.waitForTimeout(160)
    const inNear = await readTarget(side, id)
    assert(inNear.near === '1' && inNear.opacity > 0.95, `${side}/${id}：1.2x 感应区内应显形并标 near：${JSON.stringify({ near: inNear.near, opacity: inNear.opacity })}`)
    await page.mouse.move(outZone.x, outZone.y)
    await page.waitForTimeout(160)
    const outNear = await readTarget(side, id)
    assert(outNear.near === '' && outNear.opacity > 0.95, `${side}/${id}：感应区外应摘 near（hover 仍可显示）：${JSON.stringify({ near: outNear.near, opacity: outNear.opacity })}`)

    // 键盘焦点进卡：鼠标不在卡上，grip 与标题仍保留显形；失焦后回到隐藏
    await page.mouse.move(5, 5)
    await page.waitForTimeout(220)
    const collapseSel = `#dock-${side}-stack > .dock-card[data-card-id="${id}"] > .dock-card-head [data-dock-action="collapse"]`
    await page.locator(collapseSel).focus()
    await page.waitForTimeout(180)
    const focused = await readTarget(side, id)
    assert(focused.opacity > 0.95 && focused.titleOpacity > 0.95, `${side}/${id}：键盘焦点进卡应保留 grip/标题：${JSON.stringify({ opacity: focused.opacity, title: focused.titleOpacity })}`)
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    await page.waitForTimeout(220)
    const blurred = await readTarget(side, id)
    assert(blurred.opacity === 0, `${side}/${id}：失焦后 grip 应回到隐藏：${blurred.opacity}`)

    // 邻近空白右键（卡外 2px，grip 同一行）不能被 grip/感应区吞掉：必须开槽菜单而非卡片菜单
    s = await readTarget(side, id)
    await page.mouse.move(s.out.x, s.out.y)
    await page.mouse.click(s.out.x, s.out.y, { button: 'right' })
    await page.waitForTimeout(160)
    const menu = await page.evaluate(() =>
      [...document.querySelectorAll('.layer-list > .layer-item')].map((el) => el.dataset.id ?? ''),
    )
    assert(
      menu.join(',') === 'add,collapseAll,expandAll',
      `${side}/${id}：卡外邻近空白右键应开槽菜单（不被 grip 吞）：${JSON.stringify(menu)}`,
    )
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)
  }

  await ctx.close()
  return '双侧静置隐藏、卡 hover/1.2x 感应/键盘焦点显形；grip 原尺寸且零命中扩张；邻近空白右键仍开槽菜单'
})

/* ---------------------------------------------------------------- A25 */

await check('A25 常驻：Shift+点开的窗口重启即清、pin 过的保留；置顶移到窗口组最前；槽空白菜单可收起全部', async () => {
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
  assert(!snap.pinned.includes(ids[0]) && !snap.pinned.includes(ids[1]), `Shift+点开的窗口缺省不 pin：${JSON.stringify(snap.pinned)}`)

  // 卡头常驻开关：点第二张窗口卡的 pin，aria-pressed 翻 true、prefs 落键
  const pinBtn = page.locator(`.dock-card[data-card-id="${ids[1]}"] > .dock-card-head [data-dock-action="pin"]`)
  assert(await pinBtn.count(), '窗口卡应有常驻开关')
  assert((await pinBtn.getAttribute('aria-pressed')) === 'false', '缺省未 pin')
  await page.locator(`.dock-card[data-card-id="${ids[1]}"] > .dock-card-head`).hover()
  await pinBtn.click()
  await page.waitForTimeout(120)
  assert((await pinBtn.getAttribute('aria-pressed')) === 'true', '点击后应翻成已 pin')
  snap = await page.evaluate(() => window.__qua.snapshot().dock)
  assert(snap.pinned.includes(ids[1]), `pin 应写进 prefs：${JSON.stringify(snap.pinned)}`)

  // 置顶：把 ids[0] 的窗口移到窗口组最前（在 ids[1] 之前）
  await page.evaluate((id) => window.__qua.invoke('core.dock/top-window', { blockId: id }), ids[0])
  const order = await page.evaluate(
    () => [...document.querySelectorAll('#dock-right-stack > .dock-card[data-window]')].map((c) => c.dataset.cardId),
  )
  assert(order.indexOf(ids[0]) < order.indexOf(ids[1]), `置顶后 ids[0] 应在 ids[1] 之前：${JSON.stringify(order)}`)

  // 收起所有卡走右槽空白处右键菜单（旧槽头「收起全部」按钮已退场）：
  // 真实鼠标在槽栈里找一处空白右键 → 菜单有可用「收起所有卡」→ 点后每张卡都收起
  const blank = await page.evaluate(() => {
    const stack = document.getElementById('dock-right-stack')
    if (!stack) return null
    stack.scrollTop = stack.scrollHeight
    const r = stack.getBoundingClientRect()
    const x = r.left + r.width / 2
    for (let y = r.bottom - 4; y > r.top + 4; y -= 4) {
      const el = document.elementFromPoint(x, y)
      if (!el || el.closest('.dock-card, .dock-tile, .dock-resize')) continue
      if (el === stack || stack.contains(el)) return { x, y }
    }
    return null
  })
  assert(blank, '右槽应有可右键的空白区域')
  await page.mouse.move(blank.x, blank.y)
  await page.mouse.click(blank.x, blank.y, { button: 'right' })
  await page.waitForTimeout(160)
  const slotMenu = await page.evaluate(() =>
    [...document.querySelectorAll('.layer-list > .layer-item')].map((el) => ({
      id: el.dataset.id ?? '',
      disabled: el instanceof HTMLButtonElement ? el.disabled : false,
    })),
  )
  assert(
    slotMenu.some((r) => r.id === 'collapseAll' && !r.disabled),
    `右槽空白右键菜单应有可用的「收起所有卡」：${JSON.stringify(slotMenu)}`,
  )
  await page.locator('.layer-list > .layer-item[data-id="collapseAll"]').click()
  await page.waitForTimeout(220)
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
  assert(snap.pinned.includes(ids[1]), `pin 位重启后还在：${JSON.stringify(snap.pinned)}`)

  await ctx.close()
  return `开两窗 → pin 其一 → 置顶另一窗 → 右槽空白菜单收起全部 → reload：未 pin 消失、pin 保留（${ids[1].slice(0, 6)}…）`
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
  await backrefs.locator('> .dock-card-head').hover()
  await backrefs.locator('> .dock-card-head [data-dock-action="solo"]').click()
  await page.waitForTimeout(100)
  assert(await page.locator('#dock-right-stack[data-solo="1"]').count(), '应进入单卡')
  assert(!(await backrefs.getAttribute('data-collapsed')), '单卡目标应展开（槽里只剩它一张）')
  assert((await prefFolded()).includes('trash'), '单卡不该改落盘的收起表（退出才能恢复）')
  await backrefs.locator('> .dock-card-head').hover()
  await backrefs.locator('> .dock-card-head [data-dock-action="solo"]').click()
  await page.waitForTimeout(100)
  assert((await backrefs.getAttribute('data-collapsed')) === '1', '退出单卡应回到收着（叠加撤销）')

  /**
   * ①b 单卡期间**自己收起** ⇒ 以这次为准：退出单卡并收起来（不能「点了没反应」）。
   */
  await backrefs.locator('> .dock-card-head').hover()
  await backrefs.locator('> .dock-card-head [data-dock-action="solo"]').click()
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
  const isPanel = (p) => p && p.bg !== 'rgba(0, 0, 0, 0)' && p.radius > 0 && p.padTop > 0 && p.padInline > 0
  assert(isPanel(panels.mount), `段尾挂载区应是一块面板（底色/圆角/内边距）：${JSON.stringify(panels.mount)}`)

  // 正文内联的查询体：抬一层面板，别和手写正文同一条底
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
      rowOutside: !v.contains(document.querySelector(`.blk[data-block-id="${id}"] > .tx`)),
    }
  }, qid)
  assert(isPanel(inline), `内联查询体应是一块面板（底色/圆角/内边距）：${JSON.stringify(inline)}`)
  assert(inline.rowOutside, '面板裹的是「结果」，查询块自己那一行仍在正文里')

  await ctx.close()
  return `日记流 ${feed.length} 段（段间 ${feed[1].top - feed[0].bottom}px＋分隔线）；挂载区与内联查询体均为面板（圆角 ${panels.mount.radius}px）`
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

await check('A31 槽页签关闭键：单页签不画；多页签只在悬停时出场（当前页不常驻）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await setOpen(page, true, true)
  await page.waitForTimeout(200)

  // 把左槽收成单页签（seed 以后若多给一张，也不让前置变成另一件事）
  await page.evaluate(() => {
    const root = document.querySelector('#dock-left .dock-tabs')
    for (const el of [...(root?.querySelectorAll('.dock-tab-close') ?? [])]) el.click()
  })
  await page.waitForTimeout(180)

  const read = () =>
    page.evaluate(() => {
      const root = document.querySelector('#dock-left .dock-tabs')
      const close = root?.querySelector('.dock-tab-close')
      const tabs = root?.querySelectorAll('.dock-tab') ?? []
      const active = root?.querySelector('.dock-tab[data-active="1"]')
      return {
        tabs: tabs.length,
        single: root?.dataset.single ?? '',
        closeDisplay: close ? getComputedStyle(close).display : '',
        closeOpacity: close ? getComputedStyle(close).opacity : '',
        closeWidth: close ? Math.round(close.getBoundingClientRect().width) : -1,
        activeOpacity: active ? getComputedStyle(active.querySelector('.dock-tab-close')).opacity : '',
        opacities: [...tabs].map((t) => Number(getComputedStyle(t.querySelector('.dock-tab-close')).opacity)),
      }
    })

  const one = await read()
  assert(one.tabs === 1 && one.single === '1', `前置：左槽应是一张页签：${JSON.stringify(one)}`)
  assert(one.closeDisplay === 'none' && one.closeWidth === 0, `单页签不该画关闭键，也不该留位：${JSON.stringify(one)}`)

  const sole = await page.evaluate(() => {
    const r = document.querySelector('#dock-left .dock-tab').getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(sole.x, sole.y)
  await page.waitForTimeout(160)
  const soleHover = await read()
  assert(soleHover.closeDisplay === 'none', `单页签悬停也不该冒出关闭键：${JSON.stringify(soleHover)}`)

  // `+` 打开紧凑「添加面板」菜单：候选是 Qua 真实面板，已有/不可用项禁用并说明原因
  await page.locator('#dock-left .dock-tab-add').click()
  await page.locator('.layer-item').first().waitFor()
  const panelMenu = await page.evaluate(() => ({
    title: document.querySelector('.layer-head')?.textContent ?? '',
    input: Boolean(document.querySelector('.layer-input')),
    items: [...document.querySelectorAll('.layer-item')].map((el) => ({
      label: el.querySelector('.layer-label')?.textContent ?? '',
      hint: el.querySelector('.layer-hint')?.textContent ?? '',
      disabled: el.disabled === true,
    })),
  }))
  assert(panelMenu.title === '添加面板' && panelMenu.input === false, `+ 应打开紧凑无搜索的添加面板菜单：${JSON.stringify(panelMenu)}`)
  const labels = panelMenu.items.map((i) => i.label)
  assert(['AI 助手', '搜索', '目录 / 所属', '知识库', '日历', '回收站', '固定块 / 页面', '新建空白页签'].every((l) => labels.includes(l)),
    `添加面板菜单应列齐 Qua 真实面板：${JSON.stringify(labels)}`)
  assert(panelMenu.items.every((i) => !/浏览器|终端|文件|差异|拉取请求|设备|子智能体/.test(i.label)), `菜单不应出现 Qua 没有的面板：${JSON.stringify(labels)}`)
  const itemOf = (label) => panelMenu.items.find((i) => i.label === label)
  assert(itemOf('AI 助手')?.disabled && itemOf('AI 助手')?.hint === '仅桌面版可用', `Web 上助手项禁用并说明原因：${JSON.stringify(itemOf('AI 助手'))}`)
  assert(itemOf('知识库')?.disabled === false && !itemOf('知识库')?.hint, `已有面板仍可再添加实例：${JSON.stringify(itemOf('知识库'))}`)
  assert(!itemOf('搜索')?.disabled && !itemOf('回收站')?.disabled && !itemOf('新建空白页签')?.disabled, `未加入/兜底项应可用：${JSON.stringify(panelMenu.items)}`)
  await page.locator('.layer-item').filter({ hasText: '新建空白页签' }).click()
  await page.waitForTimeout(220)
  await page.mouse.move(10, 10)
  await page.waitForTimeout(160)
  const twoRest = await read()
  assert(twoRest.tabs === 2 && twoRest.single === '0', `加一张后应回到多页签：${JSON.stringify(twoRest)}`)
  assert(
    twoRest.closeDisplay === 'grid' && twoRest.opacities.every((x) => x < 0.05),
    `多页签静息不画关闭键（占位保留）：${JSON.stringify(twoRest)}`,
  )
  assert(Number(twoRest.activeOpacity) < 0.05, `当前页也不能常驻关闭键：${JSON.stringify(twoRest)}`)

  // 空页签显示居中「打开面板」启动器；↑↓ 高亮 + Enter 执行真实加入搜索卡，页签图标随之派生
  const launcher = await page.evaluate(() => {
    const el = document.querySelector('#dock-left .dock-launcher')
    const inner = el?.querySelector('.dock-launcher-inner')?.getBoundingClientRect()
    const stack = document.querySelector('#dock-left .dock-stack')?.getBoundingClientRect()
    const icons = [...(el?.querySelectorAll('.dock-tab-icon') ?? [])].map((n) => n.dataset.icon ?? '')
    const tabs = [...document.querySelectorAll('#dock-left .dock-tab')].map((t) => ({
      kind: t.dataset.tabKind ?? '', icon: t.querySelector('.dock-tab-icon')?.dataset.icon ?? '',
      closable: t.dataset.closable ?? '', lead: Boolean(t.querySelector('.dock-tab-lead')),
    }))
    return {
      present: Boolean(el),
      title: el?.querySelector('.dock-launcher-title')?.textContent ?? '',
      items: [...(el?.querySelectorAll('.dock-launcher-item') ?? [])].map((b) => ({
        label: b.querySelector('.dock-launcher-label')?.textContent ?? '',
        hint: b.querySelector('.dock-launcher-hint')?.textContent ?? '',
        disabled: b.disabled === true,
      })),
      topAligned: Boolean(inner && stack && inner.top - stack.top >= 0 && inner.top - stack.top < 120),
      tabs, icons,
    }
  })
  assert(launcher.present && launcher.title === '打开面板', `空页签应显示打开面板启动器：${JSON.stringify(launcher)}`)
  assert(launcher.items.length === 8 && launcher.items.some((i) => i.label === '搜索' && !i.disabled)
    && launcher.items.some((i) => i.label === 'AI 助手' && i.disabled && i.hint === '仅桌面版可用'),
    `启动器候选与添加菜单同一份表且禁用项有原因：${JSON.stringify(launcher.items)}`)
  assert(launcher.topAligned, `启动器应贴近槽顶排布（不再垂直居中留大空区）：${JSON.stringify(launcher)}`)
  assert(launcher.tabs.length === 2 && launcher.tabs.every((t) => t.lead && t.kind === 'cards'),
    `胶囊页签带前置图标槽：${JSON.stringify(launcher.tabs)}`)
  assert(launcher.tabs[1]?.icon === 'lucide:square-plus', `空页签图标为添加提示：${JSON.stringify(launcher.tabs)}`)
  await page.locator('#dock-left .dock-launcher').focus()
  await page.keyboard.press('ArrowDown')
  const highlighted = await page.evaluate(() => ({
    active: document.querySelector('#dock-left .dock-launcher-item[data-active="1"] .dock-launcher-label')?.textContent ?? '',
  }))
  assert(highlighted.active === '搜索', `↓ 应高亮第一项可用面板：${JSON.stringify(highlighted)}`)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => Boolean(document.querySelector('#dock-left .dock-stack > .dock-card[data-card-id^="utility:search"]')))
  await page.waitForTimeout(160)
  const afterLauncher = await page.evaluate(() => ({
    launcher: Boolean(document.querySelector('#dock-left .dock-launcher')),
    search: Boolean(document.querySelector('#dock-left .dock-stack > .dock-card[data-card-id^="utility:search"]')),
    activeIcon: document.querySelector('#dock-left .dock-tab[data-active="1"] .dock-tab-icon')?.dataset.icon ?? '',
  }))
  assert(!afterLauncher.launcher && afterLauncher.search && afterLauncher.activeIcon === 'lucide:search',
    `启动器 Enter 应真的加入搜索卡并按单卡派生页签图标：${JSON.stringify(afterLauncher)}`)
  await page.mouse.move(10, 10)
  await page.waitForTimeout(160)

  const second = await page.evaluate(() => {
    const r = document.querySelectorAll('#dock-left .dock-tab')[1].getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(second.x, second.y)
  await page.waitForTimeout(180)
  const twoHover = await read()
  assert(twoHover.opacities[1] > 0.95, `悬停页签才在图标位切成关闭键：${JSON.stringify(twoHover)}`)

  await page.mouse.move(10, 10)
  await page.waitForTimeout(180)
  const twoAway = await read()
  assert(twoAway.opacities.every((x) => x < 0.05), `指针离开后关闭键应退场：${JSON.stringify(twoAway)}`)

  // 聚焦页签但指针不在它上面：关闭 × 不得常驻在图标位
  await page.locator('#dock-left .dock-tab').nth(1).focus()
  await page.mouse.move(10, 10)
  await page.waitForTimeout(180)
  const focusAway = await read()
  assert(focusAway.opacities.every((x) => x < 0.05), `聚焦页签但未悬停时关闭键不应常驻：${JSON.stringify(focusAway)}`)

  await ctx.close()
  return `单页签 ${one.closeDisplay}（宽 ${one.closeWidth}）；多页签悬停 ${twoHover.opacities[1]} / 离开 ${twoAway.opacities[1]} / 聚焦离开 ${focusAway.opacities[1]}；添加面板菜单 8 项；空态启动器贴顶且键盘加搜索卡`
})

/* ---------------------------------------------------------------- A32 */

await check('A32 双侧槽空白右键菜单：可添加、全折叠/全展开互不串侧；卡片/小卡自身菜单不抢', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await openFirstPage(page)

  const readMenu = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.layer-list > .layer-item')].map((el) => ({
        id: el.dataset.id ?? '',
        label: (el.querySelector('.layer-label')?.textContent ?? '').trim(),
        disabled: el instanceof HTMLButtonElement ? el.disabled : false,
      })),
    )
  const layerHead = () =>
    page.evaluate(() => document.querySelector('.layer .layer-head')?.textContent?.trim() ?? '')
  const escClose = async () => {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)
  }
  const rightClickLocator = async (selector) => {
    const loc = page.locator(selector).first()
    const n = await loc.count()
    assert(n > 0, `前置：找不到右键目标 ${selector}`)
    await loc.scrollIntoViewIfNeeded()
    const box = await loc.boundingBox()
    assert(box, `前置：右键目标不可见 ${selector}`)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.click(x, y, { button: 'right' })
    await page.waitForTimeout(160)
  }
  /** 在槽栈里找一处真实空白：命中必须落在槽栈本身（不在任何卡/小卡/感应区上） */
  const blankPoint = async (side) => {
    const pt = await page.evaluate((side) => {
      const stack = document.querySelector(`#dock-${side}-stack`)
      if (!stack) return null
      stack.scrollTop = stack.scrollHeight
      const r = stack.getBoundingClientRect()
      const x = r.left + r.width / 2
      for (let y = r.bottom - 4; y > r.top + 4; y -= 4) {
        const el = document.elementFromPoint(x, y)
        if (!el || el.closest('.dock-card, .dock-tile, .dock-resize')) continue
        if (el === stack || stack.contains(el)) return { x, y, tag: `${el.tagName}.${String(el.className)}` }
      }
      return null
    }, side)
    assert(pt, `${side} 槽应有可右键的空白区域`)
    return pt
  }
  const openSlotMenu = async (side) => {
    const pt = await blankPoint(side)
    await page.mouse.move(pt.x, pt.y)
    await page.mouse.click(pt.x, pt.y, { button: 'right' })
    await page.waitForTimeout(160)
    return { pt, rows: await readMenu() }
  }
  const clickMenuRow = async (id) => {
    const row = page.locator(`.layer-list > .layer-item[data-id="${id}"]`)
    assert((await row.count()) === 1, `菜单应有唯一一行 ${id}`)
    await row.click()
    await page.waitForTimeout(260)
  }
  const cardState = () =>
    page.evaluate(() => {
      const out = {}
      for (const side of ['left', 'right']) {
        out[side] = {
          ids: [...document.querySelectorAll(`#dock-${side}-stack > [data-card-id]`)].map((el) => el.dataset.cardId),
          collapsed: Object.fromEntries(
            [...document.querySelectorAll(`#dock-${side}-stack > .dock-card`)].map((el) => [
              el.dataset.cardId,
              el.dataset.collapsed === '1',
            ]),
          ),
        }
      }
      return out
    })

  // 右槽先加一张窗口卡（与默认的回收站卡并存，验证“全折叠”有不止一张大卡）
  const blockId = await page.evaluate(
    () => window.__qua.blocks().find((x) => !(x.roles?.length) && !x.todo && x.text.length > 2)?.id ?? '',
  )
  assert(blockId, '前置：应有一个可开的块')
  await page.evaluate((id) => window.__qua.invoke('core.block/focus-block', { blockId: id }), blockId)
  await page.locator(`.blk[data-block-id="${blockId}"] > .left > .marker`).click({ modifiers: ['Shift'] })
  await page.waitForTimeout(240)
  const hasWindow = await page.evaluate(
    () => document.querySelectorAll('#dock-right-stack > .dock-card[data-window="1"]').length,
  )
  assert(hasWindow === 1, `前置：右槽应开出一张窗口卡：${hasWindow}`)

  // 卡片自身菜单不抢：左卡片头、右卡片头、左侧小卡右键都必须是自己的菜单
  await rightClickLocator('#dock-left-stack > .dock-card[data-card-id="calendar"] > .dock-card-head .dock-card-title')
  let rows = await readMenu()
  let ids = rows.map((r) => r.id)
  assert(
    ids.includes('toggle') && ids.includes('solo') && !ids.includes('add') && !ids.includes('collapseAll'),
    `左卡片头右键应是卡片菜单而非槽菜单：${JSON.stringify(rows)}`,
  )
  await escClose()

  await rightClickLocator('#dock-right-stack > .dock-card[data-card-id="trash"] > .dock-card-head .dock-card-title')
  rows = await readMenu()
  ids = rows.map((r) => r.id)
  assert(
    ids.includes('toggle') && ids.includes('solo') && !ids.includes('add') && !ids.includes('collapseAll'),
    `右卡片头右键应是卡片菜单而非槽菜单：${JSON.stringify(rows)}`,
  )
  await escClose()

  await rightClickLocator('#dock-left-stack > .dock-tile[data-card-id="cmd:core.journal/prev"]')
  rows = await readMenu()
  ids = rows.map((r) => r.id)
  assert(ids.join(',') === 'trayNew', `小卡右键应是它自己的菜单而非槽菜单：${JSON.stringify(rows)}`)
  await escClose()

  // 左槽空白右键：三行（添加卡片/收起所有卡/展开所有卡），并能打开画廊添加卡片
  let slot = await openSlotMenu('left')
  ids = slot.rows.map((r) => r.id)
  assert(ids.join(',') === 'add,collapseAll,expandAll', `左槽空白右键菜单行不对：${JSON.stringify(slot.rows)}`)
  assert(
    slot.rows.every((r) => r.label.length > 0) && slot.rows.find((r) => r.id === 'add')?.disabled === false,
    `左槽菜单行应有可用的「添加卡片」：${JSON.stringify(slot.rows)}`,
  )
  assert(slot.rows.find((r) => r.id === 'expandAll')?.disabled === true, '左槽无收起卡时「展开所有卡」应禁用')
  await clickMenuRow('add')
  assert((await layerHead()) === '添加卡片', `点「添加卡片」应打开添加卡片画廊：${await layerHead()}`)
  await clickMenuRow('cmd/core.page/new-document')
  let state = await cardState()
  assert(
    state.left.ids.includes('cmd:core.page/new-document') && !state.right.ids.includes('cmd:core.page/new-document'),
    `左槽添加应只落在左槽：${JSON.stringify({ l: state.left.ids, r: state.right.ids })}`,
  )
  assert((await page.locator('.layer').count()) === 0, '选完卡片画廊应收起')

  // 右槽空白右键添加：同样只落在右槽
  slot = await openSlotMenu('right')
  ids = slot.rows.map((r) => r.id)
  assert(ids.join(',') === 'add,collapseAll,expandAll', `右槽空白右键菜单行不对：${JSON.stringify(slot.rows)}`)
  await clickMenuRow('add')
  assert((await layerHead()) === '添加卡片', `右槽菜单也应打开添加卡片画廊：${await layerHead()}`)
  await clickMenuRow('cmd/core.sync/open')
  state = await cardState()
  assert(
    state.right.ids.includes('cmd:core.sync/open') && !state.left.ids.includes('cmd:core.sync/open'),
    `右槽添加应只落在右槽：${JSON.stringify({ l: state.left.ids, r: state.right.ids })}`,
  )

  // 派生卡多实例：左槽已有日历，从右槽画廊再加应创建新实例，不搬走左边那张
  slot = await openSlotMenu('right')
  await clickMenuRow('add')
  assert((await layerHead()) === '添加卡片', `右槽再次添加也应打开画廊：${await layerHead()}`)
  await clickMenuRow('derived:calendar')
  state = await cardState()
  assert(
    state.right.ids.some((id) => id === 'calendar' || id.startsWith('calendar@')) && state.left.ids.includes('calendar'),
    `跨侧派生卡应各自独立并存：${JSON.stringify({ l: state.left.ids, r: state.right.ids })}`,
  )

  // 先在右槽手动收起回收站（保留右窗口展开），作为“左槽全折叠不应波及对侧”的探针
  await page.locator('#dock-right-stack > .dock-card[data-card-id="trash"] > .dock-card-head .dock-card-title').click()
  await page.waitForTimeout(180)
  state = await cardState()
  assert(state.right.collapsed.trash === true, `前置：右槽回收站应收起：${JSON.stringify(state.right.collapsed)}`)
  assert(
    Object.entries(state.right.collapsed).some(([id, c]) => id !== 'trash' && c === false),
    `前置：右槽窗口卡应仍展开：${JSON.stringify(state.right.collapsed)}`,
  )

  // 左槽空白右键 → 收起所有卡：只收左槽；右槽（收起探针＋展开窗口）原封不动
  slot = await openSlotMenu('left')
  await clickMenuRow('collapseAll')
  state = await cardState()
  assert(
    Object.keys(state.left.collapsed).length > 0 && Object.values(state.left.collapsed).every(Boolean),
    `左槽全折叠后每张大卡都应收起：${JSON.stringify(state.left.collapsed)}`,
  )
  assert(
    state.right.collapsed.trash === true &&
      Object.entries(state.right.collapsed).some(([id, c]) => id !== 'trash' && c === false),
    `左槽全折叠不得影响右槽：${JSON.stringify(state.right.collapsed)}`,
  )

  // 左槽空白右键 → 展开所有卡：全展开且右槽仍不变
  slot = await openSlotMenu('left')
  rows = slot.rows
  assert(
    rows.find((r) => r.id === 'collapseAll')?.disabled === true &&
      rows.find((r) => r.id === 'expandAll')?.disabled === false,
    `全收起后菜单应禁用收起、放开展开：${JSON.stringify(rows)}`,
  )
  await clickMenuRow('expandAll')
  state = await cardState()
  assert(
    Object.values(state.left.collapsed).every((c) => c === false),
    `左槽全展开后每张大卡都应展开：${JSON.stringify(state.left.collapsed)}`,
  )
  assert(
    state.right.collapsed.trash === true &&
      Object.entries(state.right.collapsed).some(([id, c]) => id !== 'trash' && c === false),
    `左槽全展开不得影响右槽：${JSON.stringify(state.right.collapsed)}`,
  )

  // 右槽空白右键 → 收起所有卡：右槽全收，左槽全展保持不变
  slot = await openSlotMenu('right')
  await clickMenuRow('collapseAll')
  state = await cardState()
  assert(
    Object.values(state.right.collapsed).every(Boolean),
    `右槽全折叠后每张大卡都应收起：${JSON.stringify(state.right.collapsed)}`,
  )
  assert(
    Object.values(state.left.collapsed).every((c) => c === false),
    `右槽全折叠不得影响左槽：${JSON.stringify(state.left.collapsed)}`,
  )

  // 右槽空白右键 → 展开所有卡：右槽全展，左槽仍全展
  slot = await openSlotMenu('right')
  rows = slot.rows
  assert(
    rows.find((r) => r.id === 'collapseAll')?.disabled === true &&
      rows.find((r) => r.id === 'expandAll')?.disabled === false,
    `右槽全收起后菜单应禁用收起、放开展开：${JSON.stringify(rows)}`,
  )
  await clickMenuRow('expandAll')
  state = await cardState()
  assert(
    Object.values(state.right.collapsed).every((c) => c === false),
    `右槽全展开后每张大卡都应展开：${JSON.stringify(state.right.collapsed)}`,
  )
  assert(
    Object.values(state.left.collapsed).every((c) => c === false),
    `右槽全展开不得影响左槽：${JSON.stringify(state.left.collapsed)}`,
  )
  assert(
    state.left.ids.includes('cmd:core.page/new-document') &&
      state.right.ids.includes('cmd:core.sync/open') &&
      state.left.ids.includes('calendar') &&
      state.right.ids.some((id) => id === 'calendar' || id.startsWith('calendar@')),
    `添加的卡片折叠/展开后仍留在各自侧：${JSON.stringify({ l: state.left.ids, r: state.right.ids })}`,
  )

  await ctx.close()
  return '双侧空白右键三行菜单、画廊添加只落本侧且多实例派生卡并存；全折叠/全展开互不串侧；卡片/小卡自身右键菜单不被抢'
})

/* ---------------------------------------------------------------- A33 */

await check('A33 两行顶栏与红绿区：左区无添加、默认后退前进；开关不可拖走；红绿双向拖放/排序/重载保持；第一行页签+…+右槽开关，第二行命令条+过滤（Web 无助手）', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(300)

  const read = () =>
    page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const b = el.getBoundingClientRect()
        return { l: +b.left.toFixed(1), r: +b.right.toFixed(1), t: +b.top.toFixed(1), b: +b.bottom.toFixed(1), w: +b.width.toFixed(1) }
      }
      const ids = (sel) => [...document.querySelectorAll(`${sel} > .pin-btn`)].map((b) => b.dataset.pinId ?? '')
      const toggle = document.getElementById('dock-left-collapse')
      const rightToggle = document.getElementById('dock-right-collapse')
      const rightTools = document.getElementById('topbar-right-tools')
      const rightPins = document.getElementById('topbar-right-pins')
      const filter = document.getElementById('center-filter')
      const centerHead = document.getElementById('center-head')
      return {
        vw: innerWidth,
        topbar: rect('#topbar'),
        toggle: rect('#dock-left-collapse'),
        toggleParent: toggle?.parentElement?.id ?? '',
        toggleDraggable: toggle?.draggable === true,
        leftToggleIcon: toggle?.dataset.icon ?? '',
        rightToggleIcon: rightToggle?.dataset.icon ?? '',
        leftTools: rect('#topbar-left-tools'),
        leftIds: ids('#topbar-left-tools'),
        leftAdds: document.querySelectorAll('#topbar-left-tools .pin-add').length,
        leftMores: document.querySelectorAll('#topbar-left-tools .pin-more:not([hidden])').length,
        greenIds: ids('#topbar-pins'),
        greenAligns: [...document.querySelectorAll('#topbar-pins > .pin-btn')].map(
          (b) => `${b.dataset.align ?? ''}:${b.dataset.pinId ?? ''}`,
        ),
        greenAdds: document.querySelectorAll('#topbar-pins .pin-add').length,
        pinOrder: [...(document.querySelector('#topbar-pins')?.children ?? [])].map((el) => el.className.split(' ')[0]),
        tabs: rect('.topbar-tabs'),
        tabAdd: rect('#center-tab-add'),
        tabAddInTopbar: Boolean(document.querySelector('#topbar .topbar-tabs #center-tabs #center-tab-add')),
        tabListInTopbar: Boolean(document.querySelector('#topbar .topbar-tabs #center-tab-list')),
        rightPins: rect('#topbar-right-pins'),
        rightPinsButtons: [...(rightPins?.querySelectorAll('.pin-btn') ?? [])].map((b) => b.dataset.pinId ?? ''),
        rightPinsAdd: rightPins?.querySelector('.pin-add')?.dataset.icon ?? '',
        centerHead: rect('#center-head'),
        centerHeadKids: [...(centerHead?.children ?? [])].map((el) => el.id),
        centerPins: rect('#topbar-pins'),
        centerTabs: Boolean(centerHead?.querySelector('#center-tabs')),
        filter: rect('#center-filter'),
        filterParent: filter?.parentElement?.id ?? '',
        rightTools: rect('#topbar-right-tools'),
        rightToolsParent: rightTools?.parentElement?.className ?? '',
        rightToolsButtons: [...(rightTools?.querySelectorAll('button') ?? [])].map((b) => b.id),
        assistantToggle: Boolean(document.querySelector('[data-assistant-toggle]')),
        rightToggle: rect('#dock-right-collapse'),
        rightToggleParent: rightToggle?.parentElement?.id ?? '',
        rightHead: rect('#dock-right-head'),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }
    })

  const dragPin = (sourceSel, rootSel, xFrac) =>
    page.evaluate(
      ({ sourceSel, rootSel, xFrac }) => {
        const src = document.querySelector(sourceSel)
        const root = document.querySelector(rootSel)
        if (!src || !root) return { missing: { src: !src, root: !root } }
        const rb = root.getBoundingClientRect()
        const x = rb.left + rb.width * xFrac
        const y = rb.top + rb.height / 2
        const dt = new DataTransfer()
        const ev = type =>
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
        src.dispatchEvent(ev('dragstart'))
        root.dispatchEvent(ev('dragover'))
        const marked = Boolean(root.querySelector('[data-drop-before="1"], [data-drop-after="1"], [data-drop-end="1"]'))
        root.dispatchEvent(ev('drop'))
        src.dispatchEvent(ev('dragend'))
        return { missing: null, marked, activeAfter: document.body.dataset.topbarDropActive ?? '' }
      },
      { sourceSel, rootSel, xFrac },
    )

  let s = await read()
  assert(s.toggle && s.toggle.l === 10 && s.toggleParent === 'dock-left-head', `左槽开关应固定在窗口左上（x=10，住 #dock-left-head）：${JSON.stringify(s)}`)
  assert(!s.toggleDraggable, '左槽开关不得可拖走（不在入口条排序里）')
  assert(
    s.leftToggleIcon === 'qua:dock-left-open' && s.rightToggleIcon === 'qua:dock-right-open',
    `槽展开态应使用自绘左右窗框实心条图标：${JSON.stringify({ left: s.leftToggleIcon, right: s.rightToggleIcon })}`,
  )
  assert(
    s.leftIds[0] === 'cmd:core.history/back' && s.leftIds[1] === 'cmd:core.history/forward',
    `默认红区应是后退/前进：${JSON.stringify(s.leftIds)}`,
  )
  assert(s.leftTools && s.leftTools.l > s.toggle.r, `红区工具容器应在固定开关之后：${JSON.stringify({ toggle: s.toggle, tools: s.leftTools })}`)
  assert(
    s.leftAdds === 0 && s.leftMores === 0 && s.greenAdds === 0 && s.tabAddInTopbar && s.tabListInTopbar,
    `左区不得有添加按钮/占位；第二行不留工具 +；第一行页签+与全部页签入口在场：${JSON.stringify({ leftAdds: s.leftAdds, leftMores: s.leftMores, greenAdds: s.greenAdds, tabAdd: s.tabAddInTopbar, tabList: s.tabListInTopbar })}`,
  )
  assert(
    s.greenAligns.join(',') ===
      'left:cmd:core.search/open,left:cmd:core.journal/today,left:cmd:core.command-palette/show,right:cmd:core.settings/open',
    `下行命令条默认应是搜索/今天/面板（左段）＋设置（右段）：${JSON.stringify(s.greenAligns)}`,
  )
  assert(
    s.pinOrder.join(',') === 'pin-btn,pin-btn,pin-btn,pin-gap,pin-btn,pin-more,pin-drop-caret',
    `第二行命令条无 +、左右两段后只剩更多/落点线：${JSON.stringify(s.pinOrder)}`,
  )
  assert(
    !s.assistantToggle && s.rightPinsButtons.length === 0 && s.rightPinsAdd === 'lucide:ellipsis',
    `Web 上行右端默认只应有 … 添加入口且不额外显示助手：${JSON.stringify({ pins: s.rightPinsButtons, add: s.rightPinsAdd, assistant: s.assistantToggle })}`,
  )
  assert(
    s.rightToolsButtons.join(',') === 'dock-right-collapse' &&
      s.rightToggleParent === 'topbar-right-tools' && s.rightToolsParent.includes('topbar-main'),
    `第一行右端应只有右槽开关（Web 无助手）：${JSON.stringify({ btns: s.rightToolsButtons, parent: s.rightToggleParent, toolsParent: s.rightToolsParent })}`,
  )
  assert(
    s.tabAddInTopbar && s.tabAdd && s.tabs && s.tabs.l >= s.leftTools.l &&
      s.rightPins && s.tabs.r <= s.rightPins.l + 0.5 && s.rightPins.r <= s.rightTools.l + 0.5,
    `第一行应左对齐真实页签、右端 … 与右槽开关：${JSON.stringify({ tabs: s.tabs, tabAdd: s.tabAdd, rightPins: s.rightPins, rightTools: s.rightTools })}`,
  )
  assert(
    s.filterParent === 'center-head' && s.filter && s.centerPins && !s.centerTabs &&
      s.centerHeadKids.join(',') === 'topbar-pins,center-filter' &&
      s.centerPins.r <= s.filter.l + 0.5,
    `第二行编辑器抬头应是下行命令条在左、过滤在最右（Web 无助手的子节点顺序）：${JSON.stringify({ parent: s.filterParent, heads: s.centerHeadKids, pins: s.centerPins, filter: s.filter, tabs: s.centerTabs })}`,
  )

  // 1440 / 1668 / 840：开关仍在左上，第一行右端固定组贴安全区左侧；第二行工具不出编辑区
  for (const [width, height] of [[1440, 900], [1668, 901], [840, 700], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(150)
    s = await read()
    assert(s.toggle.l === 10 && s.toggleParent === 'dock-left-head', `${width} 宽：左槽开关应仍固定左上：${JSON.stringify(s.toggle)}`)
    assert(
      s.rightToggle && s.rightTools && s.rightHead && s.rightPins && s.tabs &&
        s.rightToggleParent === 'topbar-right-tools' &&
        s.rightTools.l >= s.toggle.r && s.rightTools.r <= s.rightHead.l + 0.5 && s.rightTools.r <= s.topbar.r + 0.5 &&
        s.rightToggle.l >= s.rightTools.l - 0.5 && s.rightToggle.r <= s.rightTools.r + 0.5 &&
        s.tabs.r <= s.rightPins.l + 0.5 && s.rightPins.r <= s.rightTools.l + 0.5 &&
        s.topbar.r <= s.vw + 0.5,
      `${width} 宽：第一行应是页签→上行命令区→右槽开关→安全区且不出界：${JSON.stringify({ tabs: s.tabs, pins: s.rightPins, toggle: s.rightToggle, tools: s.rightTools, rightHead: s.rightHead, topbar: s.topbar, vw: s.vw })}`,
    )
    assert(
      s.centerHead && s.centerPins && s.filter && s.assistantToggle === false &&
        s.centerHeadKids.join(',') === 'topbar-pins,center-filter' &&
        s.centerPins.r <= s.centerHead.r + 0.5 && s.filter.l >= s.centerHead.l - 0.5 && s.filter.r <= s.centerHead.r + 0.5 &&
        s.centerPins.r <= s.filter.l + 0.5,
      `${width} 宽：第二行下行命令条与过滤应靠右留在编辑区抬头内：${JSON.stringify({ head: s.centerHead, heads: s.centerHeadKids, pins: s.centerPins, filter: s.filter })}`,
    )
    assert(!s.overflow, `${width} 宽：顶栏与槽不应横向溢出：${JSON.stringify(s)}`)
  }

  // 红 → 绿：把绿区「搜索」拖到红区末尾
  let r = await dragPin('#topbar-pins .pin-btn[data-pin-id="cmd:core.search/open"]', '#topbar-left-tools', 0.98)
  assert(!r.missing && r.marked && r.activeAfter === '', `绿→红拖放应亮落点并在松手后收干净：${JSON.stringify(r)}`)
  await page.waitForTimeout(200)
  s = await read()
  assert(
    s.leftIds.join(',') === 'cmd:core.history/back,cmd:core.history/forward,cmd:core.search/open',
    `绿区搜索应落到红区末尾：${JSON.stringify(s.leftIds)}`,
  )
  assert(!s.greenIds.includes('cmd:core.search/open'), `搜索搬走后绿区不应还在：${JSON.stringify(s.greenIds)}`)

  // 红 → 绿：把红区「前进」拖回绿区左段最前（今天之前）
  r = await dragPin('#topbar-left-tools .pin-btn[data-pin-id="cmd:core.history/forward"]', '#topbar-pins', 0.001)
  assert(!r.missing && r.marked && r.activeAfter === '', `红→绿拖放应亮落点并在松手后收干净：${JSON.stringify(r)}`)
  await page.waitForTimeout(200)
  s = await read()
  assert(s.leftIds.join(',') === 'cmd:core.history/back,cmd:core.search/open', `前进搬走后红区应只剩后退/搜索：${JSON.stringify(s.leftIds)}`)
  assert(
    s.greenIds.slice(0, 3).join(',') ===
      'cmd:core.history/forward,cmd:core.journal/today,cmd:core.command-palette/show',
    `前进应落在绿区左段最前：${JSON.stringify(s.greenIds)}`,
  )

  // 红区内排序：把搜索拖到后退之前
  r = await dragPin('#topbar-left-tools .pin-btn[data-pin-id="cmd:core.search/open"]', '#topbar-left-tools', 0.001)
  assert(!r.missing && r.marked && r.activeAfter === '', `红区内排序应亮落点：${JSON.stringify(r)}`)
  await page.waitForTimeout(200)
  s = await read()
  assert(
    s.leftIds.join(',') === 'cmd:core.search/open,cmd:core.history/back',
    `红区内排序应改顺序：${JSON.stringify(s.leftIds)}`,
  )

  // 不可拖走开关：按钮本身 draggable=false，模拟从它起拖不产生载荷、不改任何列表/位置
  const beforeAttempt = await read()
  const attempt = await page.evaluate(() => {
    const src = document.getElementById('dock-left-collapse')
    const root = document.getElementById('topbar-pins')
    if (!src || !root) return null
    const sb = src.getBoundingClientRect()
    const rb = root.getBoundingClientRect()
    const dt = new DataTransfer()
    const ev = (type, el, x, y) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
    src.dispatchEvent(ev('dragstart', src, sb.left + 5, sb.top + 5))
    root.dispatchEvent(ev('dragover', root, rb.left + 30, rb.top + 20))
    root.dispatchEvent(ev('drop', root, rb.left + 30, rb.top + 20))
    src.dispatchEvent(ev('dragend', src, sb.left + 5, sb.top + 5))
    return { draggable: src.draggable, types: [...dt.types], active: document.body.dataset.topbarDropActive ?? '' }
  })
  assert(attempt && attempt.draggable === false && attempt.types.length === 0 && attempt.active === '', `开关不可拖出：${JSON.stringify(attempt)}`)
  const afterAttempt = await read()
  assert(
    afterAttempt.leftIds.join(',') === beforeAttempt.leftIds.join(',') &&
      afterAttempt.greenIds.join(',') === beforeAttempt.greenIds.join(',') &&
      afterAttempt.toggle.l === beforeAttempt.toggle.l,
    `从开关起拖不得改入口或开关位置：${JSON.stringify({ before: beforeAttempt.leftIds, after: afterAttempt.leftIds })}`,
  )

  // 重载保持红/绿顺序与默认右段设置
  await page.waitForTimeout(450)
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15_000 })
  await page.waitForTimeout(300)
  s = await read()
  assert(
    s.leftIds.join(',') === 'cmd:core.search/open,cmd:core.history/back',
    `重载后红区顺序应保持：${JSON.stringify(s.leftIds)}`,
  )
  assert(
    s.greenAligns.join(',') ===
      'left:cmd:core.history/forward,left:cmd:core.journal/today,left:cmd:core.command-palette/show,right:cmd:core.settings/open',
    `重载后绿区顺序/左右段应保持：${JSON.stringify(s.greenAligns)}`,
  )
  assert(s.toggle.l === 10, `重载后左槽开关仍固定在左上：${JSON.stringify(s.toggle)}`)

  // 收起左槽后开关仍可达且不漂移，红区工具不随槽消失
  await page.click('#dock-left-collapse')
  await page.waitForFunction(() => document.body.dataset.dockLeft === 'closed', null, { timeout: 2000 })
  await page.waitForTimeout(150)
  s = await read()
  assert(s.toggle.l === 10 && s.leftTools && s.leftTools.w > 0 && s.leftIds.length === 2, `左槽收起后开关与红区工具仍可达：${JSON.stringify(s)}`)
  assert(s.leftToggleIcon === 'qua:dock-left-closed', `左槽收起态图标应换成同外框＋槽侧细竖线：${s.leftToggleIcon}`)
  await page.click('#dock-left-collapse')
  await page.waitForFunction(() => document.body.dataset.dockLeft !== 'closed', null, { timeout: 2000 })
  await page.waitForTimeout(120)
  s = await read()
  assert(s.leftToggleIcon === 'qua:dock-left-open', `左槽重新展开应恢复左侧实心条窗框图标：${s.leftToggleIcon}`)

  await ctx.close()
  return '左开关固定 x=10 且不可拖；左区无添加且默认后退/前进；红绿（下行命令条）双向拖放、排序、重载保持；1440/1668/840 第一行页签+…+右槽开关贴安全区左侧，第二行命令条+设置在过滤左侧且无工具+，无溢出'
})

/* ---------------------------------------------------------------- A34 */

await check('A34 第一行右端 … 添加常用命令：落第二行命令条、设置之后过滤左侧、真实可执行、可移除、重启保持；第二行无 +', async () => {
  const { ctx, page } = await freshPage(browser, base, { viewport: { width: 1440, height: 900 } })
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(300)
  const topRoot = '#topbar-right-pins'
  const bottomRoot = '#topbar-pins'
  const pin = `${bottomRoot} .pin-btn[data-pin-id="cmd:core.journal/prev"]`
  assert((await page.locator(`${topRoot} .pin-btn`).count()) === 0, '前置：第一行右端默认没有固定命令')
  assert((await page.locator(`${topRoot} .pin-add`).getAttribute('data-icon')) === 'lucide:ellipsis', '第一行右端默认应只有 … 添加入口')
  assert((await page.locator(`${bottomRoot} .pin-add`).count()) === 0, '第二行不应再有工具 + 添加入口')
  assert((await page.locator('#topbar-left-tools .pin-add').count()) === 0, '左区不应有添加入口')

  // … 点击用现有命令选择器（不是装饰空菜单）
  await page.locator(`${topRoot} .pin-add`).click()
  await page.waitForSelector('.layer .layer-list > .layer-item')
  const picker = await page.evaluate(() => ({
    title: document.querySelector('.layer .layer-head')?.textContent ?? '',
    ids: [...document.querySelectorAll('.layer-list > .layer-item')].map((el) => el.dataset.id ?? ''),
    labels: [...document.querySelectorAll('.layer-list > .layer-item .layer-label')].map((el) => el.textContent ?? ''),
  }))
  assert(picker.ids.length > 0 && picker.labels.some((s) => s.includes('前一天')), `… 应打开现有命令选择器并列出可用命令：${JSON.stringify(picker)}`)
  assert(
    picker.ids.includes('cmd/core.journal/prev') && !picker.ids.includes('cmd/core.settings/open'),
    `选择器应列未固定的命令、不重复已在第二行命令条里的设置：${JSON.stringify(picker.ids)}`,
  )
  await page.locator('.layer-list > .layer-item[data-id="cmd/core.journal/prev"]').click()
  await page.waitForTimeout(250)
  assert((await page.locator(pin).count()) === 1, '添加后第二行命令条应出现真实命令按钮')
  let snap = await page.evaluate(() => window.__qua.snapshot().dock.topbar)
  assert(
    JSON.stringify(snap.right.map((e) => (e.kind === 'cmd' ? e.command : e.kind))) ===
      JSON.stringify(['core.settings/open', 'core.journal/prev']) &&
      snap.rightTools.length === 0,
    `添加应写入 prefs.dock.topbar.right（设置之后）且不写 rightTools：${JSON.stringify(snap)}`,
  )
  const order = await page.evaluate(() => {
    const root = document.getElementById('topbar-pins')
    const filter = document.getElementById('center-filter')
    const pinEl = root?.querySelector('.pin-btn[data-pin-id="cmd:core.journal/prev"]')
    const settingsEl = root?.querySelector('.pin-btn[data-pin-id="cmd:core.settings/open"]')
    const pr = pinEl?.getBoundingClientRect()
    const sr = settingsEl?.getBoundingClientRect()
    const fr = filter?.getBoundingClientRect()
    const rr = root?.getBoundingClientRect()
    return {
      rootBeforeFilter: Boolean(root && filter && (root.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING)),
      pinBeforeFilter: Boolean(pinEl && filter && (pinEl.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING)),
      afterSettings: Boolean(pr && sr && pr.left >= sr.right - 0.5),
      insideRoot: Boolean(pr && rr && pr.left >= rr.left - 0.5 && pr.right <= rr.right + 0.5),
      pinRight: pr?.right ?? -1,
      filterLeft: fr?.left ?? -1,
      topPinsCount: document.querySelectorAll('#topbar-right-pins .pin-btn').length,
    }
  })
  assert(
    order.rootBeforeFilter &&
      order.pinBeforeFilter &&
      order.afterSettings &&
      order.insideRoot &&
      order.pinRight <= order.filterLeft + 0.5 &&
      order.topPinsCount === 0,
    `… 添加命令应落第二行命令条、设置之后、过滤左侧，不混入第一行右端：${JSON.stringify(order)}`,
  )

  // 真实可执行：点它走 core.journal/prev，日记日期变化
  const before = await page.evaluate(() => window.__qua.snapshot().journalDate)
  await page.locator(pin).click()
  await page.waitForTimeout(260)
  const ran = await page.evaluate(() => ({ date: window.__qua.snapshot().journalDate, last: window.__qua.snapshot().lastCommand }))
  assert(ran.last?.name === 'core.journal/prev' && ran.date !== before, `命令应真实执行 core.journal/prev：${JSON.stringify({ before, ran })}`)

  // 重启保持
  await page.waitForTimeout(450)
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15_000 })
  await page.waitForTimeout(300)
  assert((await page.locator(pin).count()) === 1, '重启后第二行命令条添加的命令应保持')
  const persisted = await page.evaluate(() => window.__qua.snapshot().dock.topbar)
  assert(
    JSON.stringify(persisted.right.map((e) => (e.kind === 'cmd' ? e.command : e.kind))) ===
      JSON.stringify(['core.settings/open', 'core.journal/prev']) &&
      persisted.rightTools.length === 0,
    `重启后 right 顺序应保持且 rightTools 仍为空：${JSON.stringify(persisted)}`,
  )

  // 右键可移除，重载后不复活
  await page.locator(pin).click({ button: 'right' })
  await page.waitForTimeout(160)
  const menu = await page.evaluate(() => [...document.querySelectorAll('.layer-list > .layer-item')].map((el) => el.dataset.id ?? ''))
  assert(menu.includes('bar-remove'), `命令右键菜单应有移除：${JSON.stringify(menu)}`)
  await page.locator('.layer-list > .layer-item[data-id="bar-remove"]').click()
  await page.waitForTimeout(250)
  assert((await page.locator(`${bottomRoot} .pin-btn[data-pin-id="cmd:core.journal/prev"]`).count()) === 0, '移除后第二行命令条不再有该命令')
  assert((await page.locator(`${topRoot} .pin-add`).count()) === 1, '移除命令后第一行 … 添加入口仍应在')
  await page.waitForTimeout(450)
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15_000 })
  await page.waitForTimeout(250)
  snap = await page.evaluate(() => window.__qua.snapshot().dock.topbar)
  assert(
    !snap.right.some((e) => e.kind === 'cmd' && e.command === 'core.journal/prev') &&
      JSON.stringify(snap.right.map((e) => (e.kind === 'cmd' ? e.command : e.kind))) === JSON.stringify(['core.settings/open']) &&
      snap.rightTools.length === 0,
    `移除应落盘且重载不复活：${JSON.stringify(snap)}`,
  )

  await ctx.close()
  return '第一行 … 打开现有选择器→添加 core.journal/prev→写入第二行右段（设置之后、过滤左侧）→真实执行→重载保持→右键移除→重载不复活；第二行无工具 +'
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
