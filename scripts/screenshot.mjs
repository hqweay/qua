/**
 * `pnpm shots` —— 用 **playwright-core ＋ 系统 Chrome** 给原型拍图，存 `shots/`。
 *
 * 两条口径：
 *   · **一张图只讲一件事**：README 里的每张图都在回答一个具体问题（块长什么样、
 *     一个块能换几种看法、露面与源的关系…）。讲不清的图不如不放。
 *   · **拍出来的必须是真的**：每个场景都从**全新的假数据库**开始，用真命令面造出
 *     要拍的状态（`window.__qua.invoke`），不 P 图、不写死 DOM。
 *
 * ⚠️ 测试面的调试件（右下角角标、调试按钮）在演示产品里不存在，
 *    所以按产品构图把它们摘掉——它们不是这个应用的一部分。
 */
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { freshPage, launch, resolveBase, shot } from './harness.mjs'

const SHOTS = fileURLToPath(new URL('../shots/', import.meta.url))
const VIEW = { width: 1440, height: 900 }

const { base, mode, server } = await resolveBase()
const browser = await launch()
await mkdir(SHOTS, { recursive: true })
const written = []

/** 把角标、调试按钮、状态栏这几件**测试面专属**的家具摘掉（产品构建里本来就没有） */
const asProduct = () =>
  document.querySelectorAll('#badge, #badge-panel, #state-menu-btn, #status').forEach((el) => el.remove())

async function scene(name, fn, opts = {}) {
  const { ctx, page, errors } = await freshPage(browser, base, { viewport: opts.viewport ?? VIEW })
  try {
    await page.evaluate(() => window.__qua.quiet(true))
    if (opts.state) await page.evaluate((s) => window.__qua.loadState(s), opts.state)
    if (opts.theme) await page.evaluate((t) => window.__qua.setTheme(t), opts.theme)
    if (opts.product !== false) await page.evaluate(asProduct)
    if (opts.page !== undefined) {
      await page.evaluate(
        (i) => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[i].id }),
        opts.page,
      )
    }
    await fn(page)
    await page.waitForTimeout(180)
    const file = `${SHOTS}${name}.png`
    await shot(page, file)
    written.push(`${name}.png`)
    if (errors.length) console.log(`  ⚠ ${name}: ${errors.join(' | ')}`)
  } finally {
    await ctx.close()
  }
}

/** 按标题前缀打开一页（种子库里那几页的名字是判据，改种子要连带改这里） */
const openPage = (page, prefix) =>
  page.evaluate((p) => {
    const hit = window.__qua.pages().find((x) => (x.title ?? '').startsWith(p))
    if (!hit) throw new Error(`no page like ${p}`)
    window.__qua.invoke('core.page/open', { pageId: hit.id })
  }, prefix)

/**
 * 英文头图：`README.en.md` 引的那一张。
 *
 * 不能在 `scene()` 里顺手拍——整轮都带 `?locale=en` 时 16 张会全变英文、文件名却不变，
 * 中文 README 的图就被静默换掉了。所以英文图**单独开一页、单独存**，
 * 只拍这一张（`?locale=en` 是装配层认的显式入口）。
 */
async function enScene(name, fn) {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2, locale: 'en-US' })
  const page = await ctx.newPage()
  try {
    await page.goto(`${base}?locale=en`, { waitUntil: 'load' })
    await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15_000 })
    await page.evaluate(() => window.__qua.quiet(true))
    await page.evaluate(asProduct)
    await fn(page)
    await page.waitForTimeout(180)
    await shot(page, `${SHOTS}${name}.png`)
    written.push(`${name}.png`)
  } finally {
    await ctx.close()
  }
}

const blockByText = (page, text) =>
  page.evaluate((s) => {
    const b = window.__qua.blocks().find((x) => x.text.startsWith(s))
    if (!b) throw new Error(`no block like ${s}`)
    return b.id
  }, text)

console.log(`\n截图：${base}（${mode}）\n`)

/* ------------------------------------------------------------- 首屏 */

// 头图：默认落点（今日日记流）。这一屏就是产品导览——主张、地址、行内图片、
// 引用与悬空引用、标签、待办两态，全都是可拆可改的真内容。
await scene(
  'readme-hero',
  async (p) => {
    const id = await blockByText(p, '欢迎来到相 ——')
    await p.evaluate((bid) => window.__qua.focusBlock(bid, 2), id)
  },
  { theme: 'light' },
)

// 英文头图（`README.en.md` 用）。种子文案走英文整句表，所以按英文首句找那一块。
await enScene('readme-hero-en', async (p) => {
  const id = await blockByText(p, 'Welcome to Qua —')
  await p.evaluate((bid) => window.__qua.focusBlock(bid, 2), id)
})

// 一张有内容的页：页头别名、行内引用、四种区间格式、待办、标签 chip、页底查询与引用栏。
await scene(
  'readme-page',
  async (p) => {
    await openPage(p, '欢迎使用相')
    await p.waitForTimeout(120)
    const id = await blockByText(p, '同一块内容可以出现在多处')
    await p.evaluate((bid) => window.__qua.focusBlock(bid, 0), id)
  },
  { theme: 'light' },
)

/* --------------------------------------------------------- 控件与浮层 */

await scene('overlay-命令面板', async (p) => {
  await p.evaluate(() => window.__qua.focus())
  await p.evaluate(() => window.__qua.openPalette())
  await p.locator('.layer-input').fill('视图')
})

await scene('overlay-块菜单', async (p) => {
  await p.evaluate(() => {
    // 块标左键 = 聚焦；菜单在**右键**
    const el = document.querySelectorAll('.blk .marker')[1]
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
})

// AI 子菜单：不配模型也能看（行是「配图标」「整理」，点下去才需要配置）
await scene('overlay-AI菜单', async (p) => {
  await p.evaluate(() => {
    const el = document.querySelectorAll('.blk .marker')[1]
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  await p.waitForTimeout(150)
  await p.locator('.layer .layer-item').filter({ hasText: 'AI' }).first().click()
  await p.waitForTimeout(250)
})

await scene('overlay-斜杠菜单', async (p) => {
  await p.evaluate(() => {
    const bs = window.__qua.blocks()
    window.__qua.focusBlock(bs[bs.length - 1].id, 0)
  })
  await p.keyboard.press('End')
  await p.keyboard.press('Enter')
  await p.keyboard.type('/')
})

/* --------------------------------------------------------- 一个块几种看法 */

/**
 * **同一个查询，七种看法**。条件只有一条（`#任务`），成员始终是那四块；
 * 看法只决定怎么画——这一组图要说明的正是「换看法不重查」。
 */
const taskPage = async (p, kind) => {
  // 条件里的 `{tag}` 收的是**标签块 id**，不是名字：按名字找块再取 id，
  // 不按下标（`propDefs()`／块列表的次序会随种子变化，按下标取会静默指到别的标签）。
  const ids = await p.evaluate(() => {
    const all = window.__qua.allBlocks()
    // 归属标签：带 `_tags` 的块里取第一个。按标签名找标签块不行——`allBlocks` 的
    // `text` 是块正文，标签块那段文本与「任务」不一定逐字相同；而成员自己带着归属 id。
    const tagged = all.find((b) => (b.props?._tags ?? []).length > 0)
    return { tag: tagged?.props?._tags?.[0] ?? '' }
  })
  if (!ids.tag) throw new Error('no tagged block in the seed')
  await p.evaluate((tagId) => {
    window.__qua.invoke('core.query/create', {
      name: '任务总览',
      spec: { where: { tag: tagId }, scope: 'all' },
    })
  }, ids.tag)
  const id = await p.evaluate(() => String(window.__qua.snapshot().activeId))
  await p.waitForTimeout(120)
  // 看板＝卡片按值分组：kind 仍是 `cards`，分组键单写（`board` 不是 kind——写错会静默
  // 落到「未知看法」，图里就只剩一行空结果）。
  const statusProp = await p.evaluate(
    () => window.__qua.propDefs().find((d) => d.label === '任务状态')?.id ?? '',
  )
  await p.evaluate(
    ([owner, kind]) => window.__qua.invoke('core.view/add', { owner, kind }),
    [{ kind: 'block', blockId: id }, kind],
  )
  if (kind === 'cards' && statusProp) {
    const viewId = await p.evaluate(
      (bid) => window.__qua.allBlocks().find((b) => b.id === bid)?.props?._activeView ?? '',
      id,
    )
    await p.evaluate(
      ([owner, viewId, groupBy]) =>
        window.__qua.invoke('core.view/set-group', { owner, viewId, groupBy }),
      [{ kind: 'block', blockId: id }, viewId, statusProp],
    )
  }
  // 整屏打开的查询默认摊开条件树；图里让它收成一条 chip，结果区占满一屏
  await p.evaluate(() => document.querySelectorAll('[data-qt="close"]').forEach((b) => b.click()))
  await p.waitForTimeout(150)
  return id
}

await scene(
  'view-表格',
  async (p) => {
    await taskPage(p, 'table')
    await p.waitForTimeout(150)
  },
  { theme: 'light' },
)

await scene(
  'view-看板',
  async (p) => {
    const id = await taskPage(p, 'cards')
    // 看板按值分列，列数比正文列宽：换宽屏档位（两侧槽收起、阅读宽度放开）才有完整的列。
    // 换档位会重装这一屏 ⇒ 先换档、再聚焦，否则焦点在重装里丢掉（与思维导图同一顺序）。
    await p.evaluate(() => window.__qua.invoke('core.view/axis-to', { mode: 'wide' }))
    await p.waitForTimeout(300)
    await p.evaluate((bid) => window.__qua.invoke('core.block/focus-block', { blockId: bid }), id)
    await p.waitForTimeout(300)
  },
  { theme: 'light' },
)

// 思维导图：同一棵子树换个方向读——根在中间，分支向两侧铺开。
// 用**宽屏档位**拍：导图本来就比正文列宽，宽屏（两侧槽收起、阅读宽度放开）才是它
// 该被比对的观感；常规档位下图会横向可拖，那不是这张图要说明的事。
await scene(
  'view-思维导图',
  async (p) => {
    await openPage(p, '每周复盘')
    await p.waitForTimeout(150)
    // 先换档位再聚焦：换档位会重装这一屏，焦点放在前面会被丢掉（实测截图还是整页）
    await p.evaluate(() => window.__qua.invoke('core.view/axis-to', { mode: 'wide' }))
    await p.waitForTimeout(300)
    const id = await blockByText(p, '功能地图')
    // 聚焦在这一块上（正文只剩它 ＋ 身体）：图的观感要比的是图，不是整页
    await p.evaluate((bid) => window.__qua.invoke('core.block/focus-block', { blockId: bid }), id)
    await p.waitForTimeout(300)
  },
  // 窗口压矮：图本身就是这一屏的主角，整页留白不该占掉一半画幅
  { theme: 'light', viewport: { width: 1440, height: 590 } },
)

// 条件树展开时的样子：一行一条、读成一句话，且/或 ＋ 每层一个「非」。
await scene(
  'query-条件树',
  async (p) => {
    await openPage(p, '欢迎使用相')
    await p.waitForTimeout(150)
    const id = await blockByText(p, '本页的待办')
    await p.evaluate((bid) => window.__qua.invoke('core.block/focus-block', { blockId: bid }), id)
    await p.waitForTimeout(300)
    // 行内体的条件默认收成一条 chip：点它就地在抬头下摊开（整屏查询则是默认展开的）
    await p.evaluate(() => {
      const chip = [...document.querySelectorAll('[data-query-chip="summary"]')].find((el) => el.offsetHeight > 0)
      chip?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await p.waitForTimeout(200)
  },
  { theme: 'light' },
)

/* ------------------------------------------------- 同一块在两处：露面与窗口 */

// 露面：把一页以「大纲表格」摆进另一页的正文里。空心块标说的就是
// 「这一行的身体不是一份独立内容」——同一块，两个位置，一处编辑两处同步。
await scene(
  'embed-大纲表格',
  async (p) => {
    await openPage(p, '写作示范')
    await p.waitForTimeout(150)
    const at = await blockByText(p, '一段带四种格式的句子')
    const target = await p.evaluate(() => window.__qua.pages().find((x) => (x.title ?? '').startsWith('欢迎使用相')).id)
    await p.evaluate(
      ([blockId, targetId]) =>
        window.__qua.invoke('core.embed/insert', { blockId, targetId, view: 'table' }),
      [at, target],
    )
    await p.waitForTimeout(200)
    await p.evaluate(() => window.__qua.invoke('core.dock/toggle-right', {}))
    await p.waitForTimeout(150)
    await p.evaluate(() => {
      const b = window.__qua.blocks().find((x) => x.text.startsWith('一段带四种格式的句子'))
      window.__qua.focusBlock(b.id, 0)
    })
    await p.waitForTimeout(150)
  },
  { theme: 'light' },
)

// 侧槽窗口：打开一个块＝槽里多一张钉住的窗口卡，卡里是同一份内容，能直接改。
// 右边那一列是槽的家当：窗口卡 ＋ 挂载区（反链/成员/同类/提及是其中的栏） ＋ 回收站
//（一张卡回答一个问题）。
await scene(
  'dock-窗口卡',
  async (p) => {
    await openPage(p, '欢迎使用相')
    await p.waitForTimeout(150)
    const sub = await blockByText(p, '删除是可恢复的')
    await p.evaluate((bid) => window.__qua.invoke('core.dock/open-block', { blockId: bid, side: 'right' }), sub)
    await p.waitForTimeout(200)
    const line = await blockByText(p, '还没写的页面也能先引用')
    await p.evaluate((bid) => window.__qua.focusBlock(bid, 0), line)
    await p.waitForTimeout(150)
  },
  { theme: 'light' },
)

/* ------------------------------------------------------------- 主题 */

await scene('theme-暗色', async () => {}, { theme: 'dark' })

/* ------------------------------------------------------- 状态与降级 */

await scene('state-空态', async () => {}, { state: 'empty' })
await scene('state-稀疏态', async () => {}, { state: 'sparse' })
await scene('state-降级态', async () => {}, { state: 'degraded' })

/* ------------------------------------------------- 编辑器真的在打字 */

await scene('proof-真实编辑', async (p) => {
  await p.evaluate(() => {
    const rows = [...document.querySelectorAll('.blk')]
    const pick = rows.find((r) => Number(r.dataset.depth) === 2) ?? rows[3]
    window.__qua.focusBlock(pick.dataset.blockId, 2)
  })
  await p.keyboard.press('Enter')
  await p.keyboard.type('现场敲出来的一个新块，然后 ⌘B 加粗')
  await p.keyboard.press('Shift+Home')
  await p.keyboard.press('Meta+b')
})

await browser.close()
if (server) server.close()
console.log(`共 ${written.length} 张：${written.join('、')}\n`)
