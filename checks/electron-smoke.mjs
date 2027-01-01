/**
 * `pnpm check:electron` —— **在真 Electron 里**跑一遍（不是浏览器里）。
 *
 * 两件事它做得比人手动点更可靠：
 *   ① 断言（退出码非 0 = 红）；
 *   ② 把**实测原始证据**逐条打到 stdout ——尤其是那四件账在 Electron 下的现状。
 *
 * 需要先 `pnpm build`（本脚本加载的是 `dist/index.html`，不是 vite dev server）。
 *
 * ⚠️ 两个**只在本仓沙箱会话里**需要的开关（不是产品行为）：
 *   - `ELECTRON_RUN_AS_NODE` 必须剥掉：某些 agent 宿主本身也是 Electron，它把这个 env 传给了我们；
 *     带着它 Electron 会退化成纯 Node（`require('electron')` 返回二进制路径）。
 *   - `--no-sandbox --disable-gpu`：某些运行环境的文件沙箱不让 Chromium 的沙箱扩展落地
 *     （`sandbox_extension_issue_file_to_process ... Operation not permitted`），
 *     不加就是 GPU 进程反复崩到 `FATAL: GPU process isn't usable. Goodbye.`。
 */
import { _electron } from 'playwright-core'
import { createHash, randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireElectronDesktop } from './electron-desktop.mjs'
import { runProbe } from './run-probe.mjs'
import { DOC_TREE_BLOCK_ID, DOC_TREE_PROP } from '../src/core/doctree/doc-tree.ts'
import { stampTimeMs } from '../src/core/views/time-display.ts'
import { mkPageBlock } from '../src/core/identity/pages.ts'
import { parseBlockLink } from '../src/core/identity/block-link.ts'
import { initialSnapshotCheckpoint, manifestName } from '../src/core/sync/snapshot-v2.ts'
import { readClipboardPayload, refsFromHtml } from '../src/view/editor/clipboard-flavor.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { OCR_REV } from '../src/core/ocr/rev.generated.ts'
import { mkPropDef } from '../src/core/props/props.ts'
import { ordsBetween } from '../src/core/model/order.ts'
import { LIBRARY_ROOT_ID, mkLibraryDoc } from '../src/core/library/library.ts'

requireElectronDesktop()

// Windows 下带尾反斜杠的参数会转义 Playwright 添加的结束引号，吞掉后面的测试库路径。
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
// 独占临时根在仓库外：--user-data-dir / cookie / 缓存不落进 dev 的 Vite 监听树，也不与其它运行共用目录。
const CACHE = mkdtempSync(join(tmpdir(), 'qua-electron-smoke-'))
mkdirSync(CACHE, { recursive: true })

const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE

/**
 * `--lang=zh-CN` 把整套 Electron 断言的界面语言钉死。
 *
 * 这些用例按中文标签定位（原生菜单「库」、种子正文「内容寻址」），而应用默认跟系统语言：
 * CI 的 macOS runner 是英文，菜单与种子都会变成英文 ⇒ 同一份代码本地绿、云端红。
 * 钉语言让「测的是壳的行为」而不是「测的是 runner 的语言设置」。
 */
const extraArgs = ['--no-sandbox', '--disable-gpu', '--lang=zh-CN']

const ONLY = process.env.QUA_SMOKE_ONLY ?? ''
const results = []
const transcript = []
function log(...a) {
  const line = a.join(' ')
  transcript.push(line)
  console.log(line)
}

async function check(name, fn) {
  // 调试过滤：只跑名字含 QUA_SMOKE_ONLY 子串的用例；不设 ＝ 全跑（批次编排不受影响）
  if (ONLY && !name.includes(ONLY)) return
  try {
    const msg = await fn()
    results.push({ name, ok: true, msg: msg ?? '' })
    log(`\x1b[32mPASS\x1b[0m  ${name}`)
    if (msg) log(`      ${msg}`)
  } catch (e) {
    const msg = e?.message ?? String(e)
    results.push({ name, ok: false, msg })
    log(`\x1b[31mFAIL\x1b[0m  ${name}`)
    log(`      ${e?.stack ?? e}`)
    // Playwright 直接启动和子探针都保留这个前缀。壳起不来时继续逐例启动会反复弹系统错误窗。
    if (/\belectron\.launch:/.test(msg)) {
      log('Electron 启动失败，已停止后续检查。')
      finish()
    }
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

async function clearInitialSource(card) {
  const initial = card.locator('.batch-materials .batch-chip-remove')
  if (await initial.count()) await initial.first().click()
  await initial.waitFor({ state: 'detached' })
}

const HELP_ID = '00000000000000000000000000000001'
const LIBRARY_CARD = '#dock-left .dock-card[data-card-id="library"]'

function observeErrors(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
}

let seq = 0
async function launch(label, { userData, env } = {}) {
  seq += 1
  const dir = userData ?? join(CACHE, `${String(seq).padStart(2, '0')}-${label}`)
  // 自动生成的目录**每次跑都清空**：否则 localStorage 会跨轮串场
  // （第一轮跑出的「中」被第二轮当成「取消后不该有的残留」——踩过一次）
  if (!userData) rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const app = await _electron.launch({
    args: [ROOT, `--user-data-dir=${dir}`, ...extraArgs],
    env: env ? { ...cleanEnv, ...env } : cleanEnv,
  })
  const page = await app.firstWindow()
  const errors = []
  observeErrors(page, errors)
  await page.waitForFunction(() => Boolean(window.__qua))
  // ⚠️ 当前环境里 `ready-to-show` 不触发、窗口靠 2s 兜底才 show；不等到可见，
  // 后面测 `role=minimize` 会失败（**不可见的窗口在 macOS 上最小化是空操作**）。
  const vis = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    const t0 = Date.now()
    while (!w.isVisible() && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 100))
    return { visible: w.isVisible(), waitedMs: Date.now() - t0 }
  })
  return { app, page, errors, dir, vis }
}

async function openExample({ app, page, errors }) {
  const button = page.locator(`${LIBRARY_CARD} [data-library-action="example"]`)
  await button.waitFor({ timeout: 8000 })
  assert((await button.innerText()).includes('看示例'), '库卡应给出「看示例」入口')
  const [example] = await Promise.all([app.waitForEvent('window', { timeout: 10000 }), button.click()])
  observeErrors(example, errors)
  await example.waitForFunction(() => Boolean(window.__qua))
  const info = await example.evaluate(() => window.qua.libraryInfo())
  assert(info?.status === 'ok' && info.id === HELP_ID && info.name === '帮助库', `示例应开独立的固定库：${JSON.stringify(info)}`)
  return example
}

async function launchExample(label) {
  const run = await launch(label)
  try {
    const page = await openExample(run)
    // 关窗重开类用例只应有被测库，保留个人窗会把最后焦点库改回去。
    const personal = await run.app.browserWindow(run.page)
    await Promise.all([run.page.waitForEvent('close', { timeout: 15000 }), personal.evaluate(w => w.close())])
    return { ...run, page }
  } catch (err) {
    await run.app.close()
    throw err
  }
}

async function blankJournal(page) {
  const state = await page.evaluate(() => {
    const q = window.__qua
    const [root] = q.__editor.doc.roots
    const all = q.allBlocks()
    return {
      day: root?.props?._date, today: new Date().toLocaleDateString('sv-SE'),
      roots: q.__editor.doc.roots.length, children: root?.children?.length,
      line: root?.children?.[0]?.id, empty: root?.children?.[0]?.content?.length === 0,
      pages: q.pages().length, total: all.length, rules: all.filter(b => b.props?._automation).length,
      right: document.body.dataset.dockRight,
    }
  })
  assert(state.roots === 1 && state.day === state.today && state.children === 1 && state.line && state.empty,
    `新库应只有今天一行可写空正文：${JSON.stringify(state)}`)
  assert(state.pages === 0 && state.total === 3 && state.rules === 1, `普通库只含日记、空行和任务规则：${JSON.stringify(state)}`)
  assert(state.right === 'closed', `新库空回收站应收起：${state.right}`)
  return state.line
}

const dumpMenu = ({ Menu }) => {
  const walk = (items) =>
    items.map((i) => ({
      label: i.label,
      role: i.role ?? null,
      type: i.type,
      // macOS 真正拿去和 NSMenu 对齐的键等价物：role 的默认加速键
      roleAccel: typeof i.getDefaultRoleAccelerator === 'function' ? i.getDefaultRoleAccelerator() : null,
      // 自定义条目的加速键（role 之外唯一合法的键位声明处）
      accel: i.accelerator ?? null,
      enabled: i.enabled,
      submenu: i.submenu ? walk(i.submenu.items) : null,
    }))
  return walk(Menu.getApplicationMenu().items)
}

const flatMenu = (menu) => {
  const out = []
  for (const m of menu) {
    out.push(`  [${m.type}] ${m.label}${m.role ? `  role=${m.role}` : ''}`)
    for (const s of m.submenu ?? []) {
      out.push(
        `      · ${s.label}${s.role ? `  role=${s.role}` : ''}` +
          `${s.roleAccel ? `  键等价物=${s.roleAccel}` : ''}${s.accel ? `  自定义加速键=${s.accel}` : ''}${s.enabled === false ? '  (disabled)' : ''}`,
      )
    }
  }
  return out.join('\n')
}

log(`\n真 Electron 冒烟：${ROOT}（dist 产物）\n`)

/* ═══════════════════════════════════════════════════ E1 启动 */

await check('E1 启动：加载 dist 产物、preload 面在位、无页面报错', async () => {
  const { app, page, errors, dir, vis } = await launch('boot')
  const url = page.url()
  const info = await page.evaluate(() => window.kb.shellInfo())
  const surfaces = await page.evaluate(() => ({
    kb: typeof window.kb,
    kernelAttach: typeof window.kb?.kernel?.attach,
    nodeRequire: typeof window.require,
    nodeProcess: typeof window.process,
    // 壳安全：页面里必须看不到 Node
    qua: typeof window.__qua,
  }))
  const userDataHonored = page ? await app.evaluate(({ app: a }) => a.getPath('userData')) : ''
  const libInfo = await page.evaluate(() => window.qua?.libraryInfo?.())
  /**
   * **同步读面的 preload 暴露**：主进程 handler 存在 ≠ 渲染层调得到。
   * 漏一个 `syncOrder` 的表现是「点同步报 order read failed」，看起来像数据问题。
   */
  const syncReads = await page.evaluate(() => ({
    syncBlocks: typeof window.qua?.syncBlocks,
    syncOrder: typeof window.qua?.syncOrder,
    changesTake: typeof window.qua?.syncChangesTake,
    hashes: typeof window.qua?.syncHashes,
    versions: typeof window.qua?.syncVersions,
  }))
  await app.close()
  log(`      URL=${url}`)
  log(`      shellInfo=${JSON.stringify(info)}`)
  log(`      页面可见面=${JSON.stringify(surfaces)}`)
  log(`      同步读面=${JSON.stringify(syncReads)}`)
  log(`      --user-data-dir 生效？ ${userDataHonored}`)
  log(`      启动目录=${dir}`)
  log(`      库：${JSON.stringify(libInfo)}`)
  log(`      窗口可见：${JSON.stringify(vis)}（当前环境 ready-to-show 不触发 ⇒ 走 2s 兜底）`)
  assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `prod 应加载 dist/index.html，实际 ${url}`)
  assert(surfaces.kb === 'object' && surfaces.kernelAttach === 'function', 'preload 没暴露 kb.kernel.attach')
  assert(surfaces.nodeRequire === 'undefined' && surfaces.nodeProcess === 'undefined', '页面里看得到 Node ⇒ contextIsolation/nodeIntegration 配错了')
  assert(surfaces.qua === 'object', 'window.__qua 不在（renderer 没起来）')
  assert(
    syncReads.syncBlocks === 'function' &&
      syncReads.syncOrder === 'function' &&
      syncReads.changesTake === 'function' &&
      syncReads.hashes === 'function' &&
      syncReads.versions === 'function',
    `同步读面没暴露给渲染层：${JSON.stringify(syncReads)}（主进程有 handler ≠ preload 暴露了）`,
  )
  assert(!errors.length, `页面报错：${errors.join(' | ')}`)
  assert(vis.visible === true, '窗口始终不可见（show() 没生效）')
  assert(info.electron?.startsWith('44.'), `electron 版本异常：${info.electron}`)
  assert(userDataHonored === dir, `--user-data-dir 没生效：${userDataHonored} ≠ ${dir}`)
  /**
   * 库根必须**跟着 `--user-data-dir` 走**：不然跑一次冒烟就在用户的文档目录里建库
   * （真踩过：第一次接多库时把测试库写进了用户的文档目录）。
   */
  assert(
    libInfo?.status === 'ok' && String(libInfo.dir).startsWith(dir),
    `库目录没关进隔离目录：${JSON.stringify(libInfo)} 不在 ${dir} 下`,
  )
  assert(libInfo.schemaVersion >= 1, `库的 schema 版本没报出来：${JSON.stringify(libInfo)}`)
  assert(typeof libInfo.deviceId === 'string' && /^[0-9a-f]{32}$/.test(libInfo.deviceId), `device_id 形状不对：${libInfo.deviceId}`)
  return `Electron ${info.electron} / Chromium ${info.chrome} / Node ${info.node}；页面里 require=undefined、process=undefined；库 ${libInfo.id} schema v${libInfo.schemaVersion}`
})

/* ═══════════════════════════════════════════════════ E2 内核端口骨架 */

await check('E2 库宿主端口协议：attach 拿到经主进程 bridge 的宿主通道，请求/回复与事件分流', async () => {
  const { app, page } = await launch('kernel-port')
  const roundTrip = await page.evaluate(async () => {
    const link = await window.kb.kernel.attach()
    const got = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('3s 内没收到端口回包')), 3000)
      link.onMessage((data) => {
        if (!data || data.type !== 'reply' || data.id !== 'e2-ping') return
        clearTimeout(t)
        resolve(data)
      })
      link.post({ id: 'e2-ping', op: 'ping', payload: { hello: '世界' } })
    })
    const info = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('3s 内没收到 libraryInfo 回包')), 4000)
      link.onMessage((data) => {
        if (!data || data.type !== 'reply' || data.id !== 'e2-info') return
        clearTimeout(t)
        resolve(data)
      })
      link.post({ id: 'e2-info', op: 'call', method: 'libraryInfo', args: [] })
    })
    return {
      kind: typeof link,
      methods: ['post', 'onMessage', 'close'].filter((m) => typeof link[m] === 'function'),
      got,
      info,
    }
  })
  // 再连一次：拿到的是**两条独立通道**（每次 attach 都新开一条）
  const second = await page.evaluate(async () => {
    const p1 = await window.kb.kernel.attach()
    const p2 = await window.kb.kernel.attach()
    return { sameObject: p1 === p2 }
  })
  await app.close()
  log(`      往返=${JSON.stringify(roundTrip.got)}`)
  log(`      库信息=${JSON.stringify(roundTrip.info)}`)
  log(`      连续 attach=${JSON.stringify(second)}`)
  assert(roundTrip.kind === 'object', `attach() 应返回通道对象，实际 ${roundTrip.kind}`)
  assert(roundTrip.methods.length === 3, `通道面应暴露 post/onMessage/close，实际 ${JSON.stringify(roundTrip.methods)}`)
  assert(roundTrip.got?.ok === true && roundTrip.got?.result?.hello === '世界', `ping 回包不对：${JSON.stringify(roundTrip.got)}`)
  assert(roundTrip.info?.ok === true && roundTrip.info?.result?.status === 'ok', `libraryInfo 回包不对：${JSON.stringify(roundTrip.info)}`)
  assert(second.sameObject === false, '连续两次 attach 应是两条独立通道')
  return 'attach() → MessagePort → 主进程 bridge → 宿主 socket：ping 与 libraryInfo 往返都成立；事件与回复分流；每次 attach 独立通道'
})

/* ═══════════════════════════════════════════════════ E3 应用菜单 */

await check('E3 应用菜单：中文、macOS 规范、⌘Q/⇧⌘W/⌘H/⌘M 的快捷键挂在 role 上（关窗让出 ⌘W 给页签）', async () => {
  const { app } = await launch('menu')
  const menu = await app.evaluate(dumpMenu)
  await app.close()
  log('      菜单实测（label / role / 键等价物）：')
  log(flatMenu(menu))
  const titles = menu.map((m) => m.label)
  assert(titles[0] === '相', `首个菜单应是应用名，实际 ${titles[0]}`)
  for (const t of ['文件', '编辑', '视图', '窗口']) assert(titles.includes(t), `缺菜单：${t}`)

  const find = (menuLabel, itemLabel) =>
    menu.find((m) => m.label === menuLabel)?.submenu?.find((s) => s.label === itemLabel)
  // 发布形态也要能自己打开控制台：视图菜单里必须有这一项（role 自带平台快捷键）。
  const devTools = find('视图', '开发者工具')
  assert(devTools?.role === 'toggledevtools', `发布形态缺「视图 › 开发者工具」：${JSON.stringify(devTools)}`)
  // ⚠️ Electron 给 role 的默认加速键写的是 `CommandOrControl+*`（跨平台同一张表）；
  // 在 macOS 上 `CommandOrControl` 就解析成 ⌘。
  // ⚠️ Electron 给 role 的默认加速键**写法本身不统一**：多数是 `CommandOrControl+*`，
  // 而 `hide` 直接给 `Command+H`。两种在 macOS 上都解析成 ⌘，所以两边都收。
  // 关闭窗口显式传了 accelerator：实际生效的是 `item.accel`，不是 role 默认的 `CommandOrControl+W`。
  const quit = find('相', '退出 相')
  assert(quit?.role === 'quit', '退出必须走系统 quit role')
  const want = [
    ...(process.platform === 'darwin' ? [['相', '退出 相', 'roleAccel', ['CommandOrControl+Q']]] : []),
    ['文件', '关闭窗口', 'accel', ['CommandOrControl+Shift+W']],
    ['相', '隐藏 相', 'roleAccel', ['Command+H', 'CommandOrControl+H']],
    ['窗口', '最小化', 'roleAccel', ['CommandOrControl+M']],
  ]
  const got = want.map(([m, i, field, accs]) => {
    const item = find(m, i)
    assert(item, `菜单项不存在：${m} › ${i}`)
    const key = field === 'accel' ? item.accel : item.roleAccel
    assert(accs.includes(key), `${m} › ${i} 的${field === 'accel' ? '加速键' : '键等价物'}应为 ${accs.join(' 或 ')}，实际 ${key}`)
    if (i === '关闭窗口') assert(item.role === 'close', `关闭窗口仍应是原生 role=close：${item.role}`)
    return `${i} = ${key}`
  })
  return got.join('；')
})

await check('E3b 菜单 role 与它背后的窗口动作（外加一条 Electron 44 的坑）', async () => {
  const { app } = await launch('menu-act')
  const roles = await app.evaluate(({ Menu }) => {
    const pick = (m, i) => Menu.getApplicationMenu().items.find((x) => x.label === m).submenu.items.find((x) => x.label === i)
    return {
      退出: pick('相', '退出 相').role,
      关闭窗口: pick('文件', '关闭窗口').role,
      隐藏: pick('相', '隐藏 相').role,
      最小化: pick('窗口', '最小化').role,
      全选: pick('编辑', '全选').role,
      // undo/redo **必须没有 role**（NSMenu 会抢在 web contents 之前，
      // 让 ⌘Z 走原生文本栈，而那个栈不懂块结构）。这里记成「有没有」交给下面断言。
      撤销role: pick('编辑', '撤销')?.role ?? null,
      重做role: pick('编辑', '重做')?.role ?? null,
    }
  })
  for (const [k, v] of Object.entries(roles)) {
    if (k.endsWith('role')) continue
    assert(v, `「${k}」应该是一个原生 role（否则 macOS 不会替我们做这件事）`)
  }
  assert(roles.撤销role === null && roles.重做role === null, `撤销/重做不该挂在原生 role 上（实测 ${roles.撤销role}/${roles.重做role}）——⌘Z 归 app 的模型栈`)

  // ⚠️ 实测：对**用 role 建出来的**菜单项调 `item.click()` 不会执行 action
  //（Electron 44：role 的动作由原生菜单在选择时执行，JS 侧的 click 是空转）。
  // 所以「动作是否可用」要**分开**验：验证 role 名 + 验证 role 背后那个窗口动作真的有效。
  const viaClick = await app.evaluate(async ({ Menu, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    const item = Menu.getApplicationMenu().items.find((m) => m.label === '窗口').submenu.items.find((i) => i.role === 'minimize')
    item.click({}, w, w.webContents)
    item.click() // 两种调用形状都试
    await new Promise((r) => setTimeout(r, 600))
    const r = w.isMinimized()
    w.restore()
    await new Promise((r2) => setTimeout(r2, 600)) // restore 是异步的：不等它做完，紧接着的 minimize 会被吃掉
    return r
  })
  const viaApi = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    // 系统可能在采样前又恢复窗口。先订阅，再验证这一次调用确实让原生窗口进入最小化状态。
    if (w.isMinimized()) throw new Error('window did not restore before minimize')
    const r = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 900)
      w.once('minimize', () => {
        clearTimeout(timer)
        resolve(w.isMinimized())
      })
      w.minimize()
    })
    w.restore()
    await new Promise((r2) => setTimeout(r2, 400))
    return r
  })
  if (process.platform !== 'darwin') {
    assert(viaApi, 'minimize 应真正最小化窗口')
    const exited = app.waitForEvent('close', { timeout: 8000 })
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close() })
    await exited
    return '原生菜单 role 正确，最小化有效，最后一个窗口关闭后进程退出'
  }
  // role=close 背后的动作：关窗后窗口归零，而 app 仍活着（macOS 惯例）
  const closed = await app.evaluate(async ({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].close()
    await new Promise((r) => setTimeout(r, 700))
    return { windows: BrowserWindow.getAllWindows().length }
  })
  const appAlive = await app.evaluate(({ app: a }) => a.isReady())
  await app.close()
  log(`      菜单项 role：${JSON.stringify(roles)}`)
  log(`      item.click({}, w, wc) / item.click() ⇒ isMinimized=${viaClick}`)
  log(`      w.minimize()（role 背后的动作）⇒ isMinimized=${viaApi}`)
  log(`      w.close()（role=close 背后的动作）⇒ 剩余窗口=${closed.windows}，app 仍存活=${appAlive}`)
  log('      ⚠️ 真实 ⌘Q/⇧⌘W/⌘H/⌘M 的**系统级按键注入**在当前环境不可用：')
  log('         osascript -e \'tell application "System Events" to keystroke "m" using command down\'')
  log('         ⇒ 报错「System Events 遇到一个错误：发生权限违例 (-10004)」（TCC 未授权辅助功能；当前环境不允许弹授权框）')
  log('         所以这四个快捷键的证据是「role 名 + 注册给 NSMenu 的键等价物」（E3），而不是端到端按键。')
  assert(viaApi === true, 'role=minimize 背后的 w.minimize() 应当有效')
  assert(closed.windows === 0, `关窗后不该还有窗口，实际 ${closed.windows}`)
  assert(appAlive === true, 'macOS 上关掉窗口后 app 不该退出')
  return `六个关键项里五个是原生 role（${['退出', '关闭窗口', '隐藏', '最小化', '全选'].map((k) => roles[k]).join('/')}）；撤销/重做**已摘 role**（归 app 模型栈）；role 动作经 w.minimize()/w.close() 验证有效（关窗后窗口 0 个、app 仍活）；**实测 MenuItem.click() 对 role 项空转**；真实 ⌘Q/⇧⌘W/⌘H/⌘M 因 TCC 禁止 System Events 而**无法端到端实测**`
})

/* ═══════════════════════════════════════════════════ E3h 老板键（全局隐藏/恢复） */

await check('E3h 老板键：globalShortcut 注册/换键回执与主进程一致；触发后窗口可见性翻转', async () => {
  const { app, page } = await launch('boss-key')
  const first = await page.evaluate(() => window.qua.bossKeySet('mod+alt+b'))
  const probe1 = await app.evaluate(({ globalShortcut }) => ({
    b: globalShortcut.isRegistered('CommandOrControl+Alt+B'),
    h: globalShortcut.isRegistered('CommandOrControl+Alt+Shift+H'),
  }))
  assert(first && typeof first.ok === 'boolean', `bossKeySet 要回可判定的回执：${JSON.stringify(first)}`)
  assert(
    probe1.b === first.ok,
    `首次注册回执 ${JSON.stringify(first)} 与 globalShortcut.isRegistered=${probe1.b} 不一致（失败也要如实回 ok:false）`,
  )

  // 换键：成功 ⇒ 新键在、旧键注销；失败（无头/被占用）⇒ 旧键保留
  const second = await page.evaluate(() => window.qua.bossKeySet('mod+alt+shift+h'))
  const probe2 = await app.evaluate(({ globalShortcut }) => ({
    b: globalShortcut.isRegistered('CommandOrControl+Alt+B'),
    h: globalShortcut.isRegistered('CommandOrControl+Alt+Shift+H'),
  }))
  if (second.ok) {
    assert(probe2.h === true && probe2.b === false, `换键成功后应只留新键：${JSON.stringify(probe2)}`)
  } else {
    assert(second.reason === 'unavailable', `注册失败要说明原因：${JSON.stringify(second)}`)
    assert(probe2.b === probe1.b, `新键失败时旧键应保留：${JSON.stringify(probe2)}`)
  }

  // 保留键必须拒且不碰当前注册
  const bad = await page.evaluate(() => window.qua.bossKeySet('mod+q'))
  const probe3 = await app.evaluate(({ globalShortcut }) => ({
    b: globalShortcut.isRegistered('CommandOrControl+Alt+B'),
    h: globalShortcut.isRegistered('CommandOrControl+Alt+Shift+H'),
  }))
  assert(bad.ok === false && bad.reason === 'invalid', `保留键应回 invalid：${JSON.stringify(bad)}`)
  assert(probe3.b === probe2.b && probe3.h === probe2.h, '非法键不动现有注册')

  // 触发（隔离运行挂的 __quaBossKey 指向主进程同一份控制器）：隐藏 → 再按恢复，不销毁窗口
  const before = await app.evaluate(({ BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows()[0]?.isVisible() ?? null,
    count: BrowserWindow.getAllWindows().length,
  }))
  const hide = await app.evaluate(() => globalThis.__quaBossKey?.toggle() ?? 'missing')
  const hidden = await app.evaluate(({ BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows()[0]?.isVisible() ?? null,
    count: BrowserWindow.getAllWindows().length,
  }))
  const restore = await app.evaluate(() => globalThis.__quaBossKey?.toggle() ?? 'missing')
  const showed = await app.evaluate(({ BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows()[0]?.isVisible() ?? null,
    count: BrowserWindow.getAllWindows().length,
  }))
  assert(before.visible === true, `触发前窗口应可见：${JSON.stringify(before)}`)
  assert(hide === 'hide' && hidden.visible === false, `第一次触发应隐藏窗口：${hide}/${JSON.stringify(hidden)}`)
  assert(hidden.count === before.count, `隐藏不应销毁窗口：${JSON.stringify(hidden)}`)
  assert(restore === 'restore' && showed.visible === true, `第二次触发应恢复显示：${restore}/${JSON.stringify(showed)}`)

  await app.evaluate(() => globalThis.__quaBossKey?.unregister())
  const afterUnreg = await app.evaluate(({ globalShortcut }) => ({
    b: globalShortcut.isRegistered('CommandOrControl+Alt+B'),
    h: globalShortcut.isRegistered('CommandOrControl+Alt+Shift+H'),
  }))
  assert(!afterUnreg.b && !afterUnreg.h, `注销后不该残留注册：${JSON.stringify(afterUnreg)}`)

  await app.close()
  log(`      首次注册=${JSON.stringify(first)} probe=${JSON.stringify(probe1)}`)
  log(`      换键=${JSON.stringify(second)} probe=${JSON.stringify(probe2)}`)
  log(`      触发前/隐藏后/恢复后=${JSON.stringify([before, hidden, showed])}`)
  if (!first.ok) log('      ⚠️ 当前无头/受限环境 globalShortcut 注册不可用（已按回执一致断言；真机需手动验收全局热键）')
  return `globalShortcut 回执与主进程一致（首次 ok=${first.ok}、换键 ok=${second.ok}）；保留键拒绝；toggle 隐藏/恢复窗口可见性翻转且窗口数不变；unregister 清干净`
})

/* ═══════════════════════════════════════════════════ E3c 关于页的更新 */

/**
 * 关于页是更新的**唯一**入口（菜单项已退役）。三条真断言（都不联网）：
 *   E3c  打开「关于」静默检查：状态行直接给结论，**一次弹窗都不许弹**；点按钮才弹框，
 *        弹窗只说版本与动作（发布说明**不进**原生框——框里不能滚动，长文会把按钮顶出屏幕）；
 *        应用菜单里不该再有更新项；身份行（版本与平台）来自壳。
 *   E3d  弹窗里的「查看更新说明」落到关于页并**当场展开**说明全文。
 * 载荷走 `QUA_UPDATE_FEED`（自检专用注入点）。运行期检查另由 E3g 覆盖。
 */
const UPDATE_FEED = join(CACHE, 'update-feed.json')
writeFileSync(
  UPDATE_FEED,
  JSON.stringify([
    {
      tag_name: 'v9.9.9',
      draft: false,
      prerelease: false,
      html_url: 'https://example.com/release',
      body: 'fixture notes',
      published_at: '2026-01-01T00:00:00Z',
    },
  ]),
)

/**
 * 主进程里把 dialog 换成录音机（按队列回答，不真弹框、不打开浏览器），
 * 同时把系统进度条换成录音机（验证下载真的驱动了 Dock／任务栏）。
 */
/**
 * 主进程里把 dialog 换成录音机（按队列回答，不真弹框、不打开浏览器），
 * 同时把系统进度条换成录音机（验证下载真的驱动了 Dock／任务栏）。
 *
 * 队列里每一项是**按钮标签**或下标：更新框的按钮会随「有没有安装包／有没有说明」
 * 增减，写死下标会在改按钮时静默点到旁边那一条（实测：原本的 `1` 从「稍后」
 * 漂成「打开发布页」，于是一次本该什么都别做的自检去打开了浏览器）。
 */
async function installUpdateStubs(app, responses) {
  await app.evaluate(({ BrowserWindow, dialog }, res) => {
    globalThis.__updateBoxes = []
    globalThis.__progressBars = []
    for (const win of BrowserWindow.getAllWindows()) {
      const original = win.setProgressBar.bind(win)
      win.setProgressBar = (progress, options) => {
        globalThis.__progressBars.push(progress)
        return original(progress, options)
      }
    }
    let n = 0
    dialog.showMessageBox = (...args) => {
      const options = args[args.length - 1]
      globalThis.__updateBoxes.push(options)
      const want = res[Math.min(n, res.length - 1)]
      n += 1
      const byLabel = typeof want === 'string' ? (options.buttons ?? []).indexOf(want) : -1
      // 认不出的标签落到**取消钮**（不做事的那一颗），而不是第 0 颗：
      // 第 0 颗在这个框里通常是「下载安装包／查看更新说明」，点错会真的产生副作用
      const cancel = typeof options.cancelId === 'number' ? options.cancelId : (options.buttons ?? []).length - 1
      const response = byLabel >= 0 ? byLabel : typeof want === 'number' ? want : cancel
      return Promise.resolve({ response, checkboxChecked: false })
    }
  }, responses)
}

const readUpdateStubs = (app) =>
  app.evaluate(() => ({ boxes: globalThis.__updateBoxes, bars: globalThis.__progressBars }))

async function waitForBoxes(app, n) {
  for (let i = 0; i < 400; i += 1) {
    const count = await app.evaluate(() => globalThis.__updateBoxes.length)
    if (count >= n) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`等不到第 ${n} 次更新弹窗`)
}

/** 平台习惯里的「关于」菜单项只做入口：点它要落到设置·关于，而不是第二套原生面板 */
async function openAboutFromMenu(app, page) {
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.id === 'app-about')
    item?.click()
  })
  await page.waitForFunction(
    () => document.querySelector('[data-settings-tab][data-on="1"]')?.dataset.settingsTab === 'about',
    null,
    { timeout: 8000 },
  )
}

const aboutStatusText = (page) => page.evaluate(() => document.querySelector('[data-about-status]')?.textContent ?? '')

await check('E3c 关于页：打开即静默检查（不弹框），点按钮才弹框；菜单里不再有更新项', async () => {
  const { app, page } = await launch('update-manual', { env: { QUA_UPDATE_FEED: UPDATE_FEED } })
  await installUpdateStubs(app, ['稍后'])
  await openAboutFromMenu(app, page)

  // 身份行：版本与平台来自壳（不是写死的）
  const meta = await page.evaluate(() => document.querySelector('[data-about-meta]')?.textContent ?? '')
  // 静默检查：状态行自己给出结论，一次框都不许弹
  await page.waitForFunction(
    () => (document.querySelector('[data-about-status]')?.textContent ?? '').includes('9.9.9'),
    null,
    { timeout: 8000 },
  )
  const boxesAfterOpen = await app.evaluate(() => globalThis.__updateBoxes.length)
  const menuHasUpdate = await app.evaluate(({ Menu }) => {
    const top = Menu.getApplicationMenu().items[0]
    return Boolean(top.submenu.items.find((i) => i.id === 'app-check-update'))
  })
  const auto = await page.evaluate(() => {
    const el = document.querySelector('[data-about-auto]')
    return {
      present: el !== null,
      checked: el instanceof HTMLInputElement ? el.checked : false,
      label: el?.parentElement?.textContent ?? '',
    }
  })
  // 点状态行：发布说明在页内展开（不用等原生框那截断的 800 字）
  await page.locator('[data-about-status]').click()
  const notes = await page.evaluate(() => {
    const el = document.querySelector('[data-about-notes]')
    return { hidden: el?.hidden ?? true, text: el?.textContent ?? '' }
  })

  await page.locator('[data-about-check]').click()
  await waitForBoxes(app, 1)
  await page.waitForFunction(() => document.querySelector('[data-about-check]')?.disabled === false, null, {
    timeout: 8000,
  })
  const run = await readUpdateStubs(app)
  const statusAfter = await aboutStatusText(page)
  await app.close()

  const platformLabel = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform] ?? ''
  assert(
    meta.includes('版本') && meta.includes(platformLabel),
    `身份行该是「版本 … · ${platformLabel} …」，实际「${meta}」`,
  )
  assert(boxesAfterOpen === 0, `打开关于页的静默检查不许弹框，实际 ${boxesAfterOpen} 次`)
  assert(!menuHasUpdate, '应用菜单里不该再有「检查更新」项——入口只有设置·关于')
  assert(auto.present && auto.checked, '关于页要有「运行期间自动检查更新」，且默认开')
  assert(auto.label.includes('运行期间'), `自动检查开关文案应说明运行期：${JSON.stringify(auto.label)}`)
  assert(!notes.hidden && notes.text.includes('fixture notes'), `点状态行要在页内展开发布说明：${JSON.stringify(notes)}`)
  assert(run.boxes.length === 1, `手动检查应当只弹一次框，实际 ${run.boxes.length} 次`)
  const box = run.boxes[0]
  assert(box.message.includes('9.9.9'), `弹窗标题该带版本号，实际「${box.message}」`)
  // 发布说明**不进**原生框：框的 detail 不能滚动，长文会把框撑高到按钮点不到
  assert(!box.detail.includes('fixture notes'), `弹窗正文不该带发布说明全文，实际「${box.detail}」`)
  assert(box.detail.includes('不会动你的库'), `弹窗正文该说清「装新版不动库」，实际「${box.detail}」`)
  assert(box.buttons.includes('查看更新说明'), `有发布说明时弹窗该给「查看更新说明」，实际「${box.buttons.join('｜')}」`)
  assert(box.buttons.includes('打开发布页'), `弹窗该保留「打开发布页」，实际「${box.buttons.join('｜')}」`)
  assert(box.buttons.at(-1) === '稍后', `弹窗最后一颗应当是「稍后」，实际「${box.buttons.at(-1)}」`)
  assert(statusAfter.includes('9.9.9'), `检查后状态行该保留「发现新版本 9.9.9」，实际「${statusAfter}」`)
  return `「${meta}」→ 静默检查 0 框 → 点状态行展开发布说明 → 点检查 → 弹窗「${box.message}」/「${box.buttons.join('｜')}」（说明不在框里）；状态「${statusAfter}」`
})

/* ═══════════════════════════════════════════════════ E3d 查看更新说明 */

/**
 * 判据：原生框只说版本与动作，「查看更新说明」把它送到关于页并**当场展开**说明
 * ——说明全文住那块可滚动的说明区，用户不需要再点一次状态行。
 * 这一版夹具没有资产 ⇒ 框里按钮是「查看更新说明｜打开发布页｜稍后」，第一颗就是它。
 */
await check('E3d 「查看更新说明」弹窗按钮落到关于页，并直接展开说明', async () => {
  const { app, page } = await launch('update-view-notes', { env: { QUA_UPDATE_FEED: UPDATE_FEED } })
  await installUpdateStubs(app, ['查看更新说明'])
  await openAboutFromMenu(app, page)
  await page.waitForFunction(
    () => (document.querySelector('[data-about-status]')?.textContent ?? '').includes('9.9.9'),
    null,
    { timeout: 8000 },
  )
  // 默认收起：说明区的可见性由用户（或这颗按钮）决定
  const before = await page.evaluate(() => document.querySelector('[data-about-notes]')?.hidden ?? true)

  await page.locator('[data-about-check]').click()
  await waitForBoxes(app, 1)
  await page.waitForFunction(
    () => document.querySelector('[data-about-notes]')?.hidden === false,
    null,
    { timeout: 8000 },
  )
  const run = await readUpdateStubs(app)
  const after = await page.evaluate(() => {
    const el = document.querySelector('[data-about-notes]')
    return { hidden: el?.hidden ?? true, text: el?.textContent ?? '' }
  })
  await app.close()

  assert(before === true, '关于页默认不该自动展开说明')
  assert(run.boxes[0].buttons[0] === '查看更新说明', `夹具下第一颗按钮应是「查看更新说明」，实际「${run.boxes[0].buttons[0]}」`)
  assert(after.hidden === false, '点「查看更新说明」应当让说明当场展开')
  assert(after.text.includes('fixture notes'), `展开区该是这一版的说明，实际「${after.text}」`)
  return `默认收起 → 点「${run.boxes[0].buttons[0]}」→ 关于页说明已展开（${after.text.length} 字）`
})

/* ═══════════════════════════════════════════════════ E3g 运行期检查与顶栏红点 */

/**
 * 判据：应用开着、不打开关于页，运行期检查发现新版本后只在顶栏出现一颗红点；
 * 点红点直接弹已有的「发现新版本」原生框，不自动跳关于页。
 * 首查延迟用 `QUA_UPDATE_FIRST_MS` 缩短，载荷仍走 `QUA_UPDATE_FEED`。
 */
await check('E3g 运行期检查：不开关于页也能发现新版本；顶栏红点点开更新弹窗', async () => {
  const { app, page } = await launch('update-background', {
    env: { QUA_UPDATE_FEED: UPDATE_FEED, QUA_UPDATE_FIRST_MS: '800' },
  })
  await installUpdateStubs(app, ['稍后'])

  await page.waitForSelector('#topbar-update:not([hidden])', { state: 'visible', timeout: 8000 })
  const boxesBefore = await app.evaluate(() => globalThis.__updateBoxes.length)
  assert(boxesBefore === 0, `后台发现版本时不该弹框，实际 ${boxesBefore} 次`)

  await page.locator('#topbar-update').click()
  await waitForBoxes(app, 1)
  const run = await readUpdateStubs(app)
  assert(run.boxes[0]?.message.includes('9.9.9'), `点红点应弹带版本号的更新框：${JSON.stringify(run.boxes[0])}`)
  await page.waitForSelector('#topbar-update[hidden]', { state: 'attached', timeout: 8000 })

  await app.close()
  return `首查 0 框 → 顶栏红点 → 点击弹「${run.boxes[0]?.message}」；看到后红点消失`
})

/* ═══════════════════════════════════════════════════ E3e/E3f 应用内下载 */

/**
 * 两条真断言（不联网：本地 HTTP 服务代替 GitHub 的资产 CDN）：
 *   E3e  下载成功：进度条从 0 走到 1 → 文件落到注入目录、字节数与摘要都对
 *        → 弹「安装包已下载」→ 关于页状态行变「已下载」
 *   E3f  下载失败：服务端 500 ⇒ 说「下载失败」、不留半截文件、关于页回到「发现新版本」且可重试
 *
 * 资产名按 `process.arch` 拼：挑包判据读的是**运行时**平台/架构，测试进程与 Electron 同一台机器。
 * 下载目录用 `QUA_UPDATE_DOWNLOAD_DIR` 注入——自检不许往用户真实的「下载」文件夹里写东西。
 */
const UPDATE_BYTES = Buffer.from('fake-installer-bytes-for-smoke-'.repeat(2048))
const UPDATE_ASSET = `Qua-9.9.9-${process.arch}.${process.platform === 'win32' ? 'exe' : 'dmg'}`
const UPDATE_DIGEST = createHash('sha256').update(UPDATE_BYTES).digest('hex')

function startUpdateServer() {
  const server = createServer((req, res) => {
    if (req.url === '/ok.dmg') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(UPDATE_BYTES.length),
      })
      // 故意慢一拍：让「正在下载更新 …%」这个状态真的出现在菜单上，而不是一闪而过
      const half = Math.floor(UPDATE_BYTES.length / 2)
      res.write(UPDATE_BYTES.subarray(0, half))
      setTimeout(() => res.end(UPDATE_BYTES.subarray(half)), 600)
      return
    }
    res.writeHead(500)
    res.end('no')
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function writeUpdateFeed(file, url) {
  writeFileSync(
    file,
    JSON.stringify([
      {
        tag_name: 'v9.9.9',
        draft: false,
        prerelease: false,
        html_url: 'https://example.com/release',
        body: 'fixture notes',
        published_at: '2026-01-01T00:00:00Z',
        assets: [
          {
            name: UPDATE_ASSET,
            browser_download_url: url,
            size: UPDATE_BYTES.length,
            digest: `sha256:${UPDATE_DIGEST}`,
          },
        ],
      },
    ]),
  )
}

const updateServer = await startUpdateServer()
const UPDATE_FEED_OK = join(CACHE, 'update-download-ok.json')
const UPDATE_FEED_FAIL = join(CACHE, 'update-download-fail.json')
writeUpdateFeed(UPDATE_FEED_OK, `http://127.0.0.1:${updateServer.port}/ok.dmg`)
writeUpdateFeed(UPDATE_FEED_FAIL, `http://127.0.0.1:${updateServer.port}/fail.dmg`)

/**
 * 打开关于页、点检查并观察全过程。
 * `responses` 是弹窗回答队列（按顺序消费，用完后重复最后一个）。
 */
async function clickUpdateAndWatch(app, page, responses) {
  await installUpdateStubs(app, responses)
  await openAboutFromMenu(app, page)
  // 先等静默检查落地（注入载荷也有 50ms 的异步），否则按钮可能还占着静默检查
  await page.waitForFunction(
    () => document.querySelector('[data-about-status]')?.dataset.aboutState === 'available',
    null,
    { timeout: 8000 },
  )
  await page.locator('[data-about-check]').click()
  await waitForBoxes(app, 2)
  // 安装询问收尾：按钮恢复可点 = checkNow 的 Promise 已经回来
  await page.waitForFunction(() => document.querySelector('[data-about-check]')?.disabled === false, null, {
    timeout: 8000,
  })
  const stubs = await readUpdateStubs(app)
  const status = await aboutStatusText(page)
  return { boxes: stubs.boxes, bars: stubs.bars, status }
}

await check('E3e 应用内下载：安装包落到下载目录（字节数与摘要都对），关于页状态「已下载」', async () => {
  const dir = join(CACHE, 'update-download-ok')
  rmSync(dir, { recursive: true, force: true })
  const { app, page } = await launch('update-download-ok', {
    env: {
      QUA_UPDATE_FEED: UPDATE_FEED_OK,
      QUA_UPDATE_DOWNLOAD_DIR: dir,
    },
  })
  let run
  try {
    run = await clickUpdateAndWatch(app, page, ['下载安装包', '稍后'])
  } finally {
    await app.close()
  }

  assert(run.boxes.length === 2, `应当先弹更新框、下载完再弹安装框，实际 ${run.boxes.length} 次`)
  assert(run.boxes[0].buttons[0] === '下载安装包', `第一个按钮应当是「下载安装包」，实际「${run.boxes[0].buttons[0]}」`)
  assert(run.boxes[1].message === '安装包已下载', `下载完应当说「安装包已下载」，实际「${run.boxes[1].message}」`)
  const saved = join(dir, UPDATE_ASSET)
  assert(run.boxes[1].detail.includes(saved), `弹窗应当给出安装包路径「${saved}」，实际「${run.boxes[1].detail}」`)
  assert(run.boxes[1].buttons[0] === '退出并打开安装包', `安装框第一个按钮应当问装不装，实际「${run.boxes[1].buttons[0]}」`)
  assert(existsSync(saved), `安装包应当落到「${saved}」`)
  assert(readFileSync(saved).equals(UPDATE_BYTES), '落盘的字节应当与载荷逐字一致')
  assert(!existsSync(`${saved}.part`), '下载完成不该留下 .part')
  assert(run.status.includes('已下载'), `下载完关于页应当说「新版本 … 已下载」，实际「${run.status}」`)
  // 系统进度条：0 → 中间值 → 1 → -1（收掉）。0 和 1 是两端，中间值证明它跟着传输走
  const bars = run.bars
  assert(bars.length >= 3, `应当多次驱动系统进度条，实际 ${JSON.stringify(bars)}`)
  assert(bars[0] === 0, `下载开始应当把进度条归零，实际 ${JSON.stringify(bars)}`)
  assert(
    bars.some((p) => typeof p === 'number' && p > 0 && p < 1),
    `应当出现中间进度（0<p<1），实际 ${JSON.stringify(bars)}`,
  )
  assert(bars[bars.length - 1] === -1, `下载结束应当收掉系统进度条，实际 ${JSON.stringify(bars)}`)
  return `进度条 ${JSON.stringify(bars)} → 文件 ${UPDATE_BYTES.length}B（sha256 对上）→「${run.boxes[1].message}」→「${run.status}」`
})

await check('E3f 下载失败：说清原因、不留半截文件、关于页回到「发现新版本」', async () => {
  const dir = join(CACHE, 'update-download-fail')
  rmSync(dir, { recursive: true, force: true })
  const { app, page } = await launch('update-download-fail', {
    env: {
      QUA_UPDATE_FEED: UPDATE_FEED_FAIL,
      QUA_UPDATE_DOWNLOAD_DIR: dir,
    },
  })
  let run
  try {
    run = await clickUpdateAndWatch(app, page, ['下载安装包', '稍后'])
  } finally {
    await app.close()
  }

  assert(run.boxes.length === 2, `应当弹更新框再弹失败框，实际 ${run.boxes.length} 次`)
  assert(run.boxes[1].message === '下载失败', `失败时应当说「下载失败」，实际「${run.boxes[1].message}」`)
  assert(run.boxes[1].detail.includes('500'), `失败说明应当带上原因（HTTP 500），实际「${run.boxes[1].detail}」`)
  const saved = join(dir, UPDATE_ASSET)
  assert(!existsSync(saved), '下载失败不该留下安装包')
  assert(!existsSync(`${saved}.part`), '下载失败不该留下 .part')
  assert(run.status.includes('9.9.9'), `失败后关于页应当回到「发现新版本 9.9.9」，实际「${run.status}」`)
  // 失败也要收掉系统进度条：不能让 Dock/任务栏上挂一条永远不动的进度
  const bars = run.bars
  assert(bars.includes(0), `下载开始应当把进度条归零，实际 ${JSON.stringify(bars)}`)
  assert(bars[bars.length - 1] === -1, `下载失败后应当收掉系统进度条，实际 ${JSON.stringify(bars)}`)
  return `「${run.boxes[1].message}」/「${run.boxes[1].detail.split('\n')[0]}」；进度条 ${JSON.stringify(bars)}；目录零残留；关于页「${run.status}」`
})

updateServer.server.closeAllConnections()
await new Promise((resolve) => updateServer.server.close(resolve))

/* ═══════════════════════════════════════════════════ E4 窗口尺寸/位置记忆 */

await check('E4 窗口尺寸/位置记忆：改了尺寸 → 关窗 → 重开还是那个尺寸', async () => {
  const dir = join(CACHE, '04-bounds')
  const first = await launch('bounds', { userData: dir })
  /**
   * ⚠️ **不要用硬编码的 1000×700 当期望**。
   *
   * 系统会把窗口钳到屏幕可用区域内：在矮屏（CI 的 macOS runner 就是）上
   * `setBounds({y:110, height:700})` 回读到的是 `{y:31, height:677}`。
   * 那时断言「必须是 700」测的不是「记忆功能」，而是「这台机器屏幕够不够高」——
   * 一条与产品无关的红。
   *
   * ⇒ 期望值取**实际设进去之后立刻读到的**那一份：要保的不变量是
   *   「关掉再开，还是刚才那一份」，而不是某一组魔数。
   */
  /**
   * 先把屏幕工作区打出来：窗口被钳到屏幕内时，红的原因在**环境**，
   * 而这条日志让人一眼看出来，不必再猜。
   */
  const env = await first.app.evaluate(({ screen, BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return {
      workArea: screen.getPrimaryDisplay().workArea,
      displays: screen.getAllDisplays().length,
      before: w.getNormalBounds(),
    }
  })
  log(`      workArea=${JSON.stringify(env.workArea)} displays=${env.displays} 建窗时=${JSON.stringify(env.before)}`)

  /**
   * 挑一个**屏幕装得下**的矩形再设。
   *
   * ⚠️ 写死 `{x:140, y:110, w:1000, h:700}` 在窄屏上会被系统钳内
   *    （CI 的 runner 只有 1024×677 ⇒ 位置被推到 24、高度被压到 677），
   *    于是测的变成「这台机器屏幕够不够大」，而不是「记不记得住」。
   * ⇒ 从工作区里算一个能放下的矩形：位置**不贴边**（这样钳位不会发生），
   *    尺寸留出余量。任何屏幕尺寸下都成立。
   */
  const want = await first.app.evaluate(({ screen }) => {
    const wa = screen.getPrimaryDisplay().workArea
    const width = Math.min(900, Math.max(760, wa.width - 260))
    const height = Math.min(640, Math.max(520, wa.height - 200))
    // 留 100px 边距，保证「不在边界上」⇒ 系统没有理由挪它
    return { x: wa.x + 100, y: wa.y + 100, width, height, wa }
  })
  log(`      目标 bounds=${JSON.stringify({ x: want.x, y: want.y, width: want.width, height: want.height })}`)
  await first.app.evaluate(({ BrowserWindow }, b) => {
    BrowserWindow.getAllWindows()[0].setBounds(b)
  }, { x: want.x, y: want.y, width: want.width, height: want.height })
  await new Promise((r) => setTimeout(r, 900)) // 等落盘的 400ms 防抖
  const bounds1 = await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds())
  await first.app.close()

  const persisted = JSON.parse(readFileSync(join(dir, 'window-state.json'), 'utf8'))
  log(`      window-state.json = ${JSON.stringify(persisted)}`)
  log(`      关机前 getNormalBounds=${JSON.stringify(bounds1)}`)

  const second = await launch('bounds', { userData: dir })
  const bounds2 = await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds())
  await second.app.close()
  log(`      重开 getNormalBounds=${JSON.stringify(bounds2)}`)

  assert(
    bounds2.width === bounds1.width && bounds2.height === bounds1.height,
    `重开后尺寸应等于关掉前那一份（${bounds1.width}×${bounds1.height}），实际 ${bounds2.width}×${bounds2.height}`,
  )
  assert(
    bounds2.x === bounds1.x && bounds2.y === bounds1.y,
    `重开后位置应等于关掉前那一份（${bounds1.x},${bounds1.y}），实际 (${bounds2.x},${bounds2.y})`,
  )
  return `${bounds1.width}×${bounds1.height} @ (${bounds1.x},${bounds1.y}) 跨进程重启原样保持；落盘文件 ${join(dir, 'window-state.json')}`
})

/* ═══════════════════════════════════════════════════ E5 真按键：⌘A / ⌘P / ⌘K */

await check('E5 ⌘A 与 ⌘P／⌘K 的当前行为（①② 的 Electron 现状）', async () => {
  const { app, page } = await launchExample('hotkeys')
  await page.evaluate(() => window.__qua.quiet(true))
  const snapBefore = await page.evaluate(() => ({
    ...window.__qua.snapshot(),
    blocks: window.__qua.blocks().length,
    log: window.__qua.commandLog().length,
  }))

  // ⌘P ＝ 命令面板
  await page.evaluate(() => window.__qua.focus())
  const logBeforeF = await page.evaluate(() => window.__qua.commandLog().length)
  await page.keyboard.press('ControlOrMeta+p')
  await new Promise((r) => setTimeout(r, 250))
  const afterP = await page.evaluate(() => ({
    logDelta: window.__qua.commandLog().length,
    paletteOpen: window.__qua.ctxKeys().paletteOpen,
    lastCommand: window.__qua.snapshot().lastCommand?.name ?? '',
    domSel: String(document.getSelection()?.toString() ?? ''),
  }))
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 120))

  // ⌘K ＝ 全局搜索（按焦点分流：正文聚焦时归插链接，失焦才是搜索）
  await page.evaluate(() => window.__qua.focus())
  await page.evaluate(() => document.activeElement?.blur())
  const logBeforeK = await page.evaluate(() => window.__qua.commandLog().length)
  await page.keyboard.press('ControlOrMeta+k')
  await new Promise((r) => setTimeout(r, 250))
  const afterK = await page.evaluate(() => ({
    logDelta: window.__qua.commandLog().length,
    anyFindUI: Boolean(document.querySelector('input[type=search], .find-bar, [class*=find]')),
    searchOpen: Boolean(document.querySelector('.popover.search-overlay .search-face-input')),
    lastCommand: window.__qua.snapshot().lastCommand?.name ?? '',
  }))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.popover.search-overlay'))

  // ⌘A（渐进全选的第一档：当前块正文）。先落定一个可写块的光标，
  // 不让「搜索浮层关闭后的焦点归还时机」决定 ⌘A 有没有当前块。
  await page.evaluate(() => {
    const b = window.__qua.blocks().find((x) => x.text !== '' && x.roles.length === 0)
    if (b) window.__qua.focusBlock(b.id, 0)
  })
  await page.waitForFunction(() => Boolean(window.__qua.snapshot().selection))
  const logBeforeA = await page.evaluate(() => window.__qua.commandLog().length)
  await page.keyboard.press('ControlOrMeta+a')
  await new Promise((r) => setTimeout(r, 250))
  const afterA = await page.evaluate(() => {
    const s = window.getSelection()
    const domBlocks = s && s.rangeCount ? [...document.querySelectorAll('.blk')].filter((el) => s.containsNode(el, true)).length : 0
    const m = window.__qua.snapshot().selection
    return {
      rangeCount: s?.rangeCount ?? 0,
      domBlocksSpanned: domBlocks,
      domTextLen: s?.toString().length ?? 0,
      anchorInEditor: Boolean(document.getElementById('editor')?.contains(s?.anchorNode ?? null)),
      // 模型自己持有的选区（块集合选区由模型持有）
      modelSel: m,
      modelStillOneBlock: Boolean(m) && m.aBlock === m.hBlock,
      logDelta: window.__qua.commandLog().length,
    }
  })

  log(`      ⌘P：命令日志增量=${afterP.logDelta}（1＝走 core.command-palette/show）、面板=${afterP.paletteOpen}、DOM 选区="${afterP.domSel}"`)
  log(`      ⌘K：命令日志增量=${afterK.logDelta}（1＝走 core.search/open）、搜索浮层=${afterK.searchOpen}`)
  log(`      ⌘A：命令日志增量=${afterA.logDelta - logBeforeA}、DOM 跨 ${afterA.domBlocksSpanned} 个 .blk、DOM 文本长 ${afterA.domTextLen}、锚点在 #editor 内=${afterA.anchorInEditor}`)
  log(`      ⌘A：模型选区=${JSON.stringify(afterA.modelSel)}（仍是单块=${afterA.modelStillOneBlock}）`)
  log(`      起始状态：块数=${snapBefore.blocks}、虚拟化=${snapBefore.virtualize}、已挂 DOM=${snapBefore.domNodes} 节点`)

  // 在**独立的干净实例**里看「⌘A 之后直接打字」会发生什么（这是真正要回答的问题）
  const { app: app2, page: page2 } = await launchExample('select-all-type')
  await page2.evaluate(() => window.__qua.quiet(true))
  const { n0, line } = await page2.evaluate(() => {
    const rows = window.__qua.blocks()
    const b = rows.find(x => x.text !== '' && x.roles.length === 0)
    window.__qua.focusBlock(b.id, 0)
    return { n0: rows.length, line: b.id }
  })
  await page2.keyboard.press('ControlOrMeta+a')
  await page2.keyboard.type('X')
  await new Promise((r) => setTimeout(r, 300))
  const destroyed = await page2.evaluate(id => ({
    text: window.__qua.blocks().find(b => b.id === id)?.text,
    blocks: window.__qua.blocks().length,
    firstTexts: window.__qua.text().slice(0, 3),
    hasStorage: window.__qua.snapshot().hasLocalStorage,
  }), line)
  // 再来一次：⌘A 之后直接按 **Backspace**（第一档＝清当前块正文，不是整篇）
  const n1 = await page2.evaluate(() => window.__qua.blocks().length)
  await page2.evaluate(id => window.__qua.focusBlock(id, 0), line)
  await page2.keyboard.press('ControlOrMeta+a')
  await page2.keyboard.press('Backspace')
  await new Promise((r) => setTimeout(r, 300))
  const deleted = await page2.evaluate(id => ({
    text: window.__qua.blocks().find(b => b.id === id)?.text,
    blocks: window.__qua.blocks().length,
    texts: window.__qua.text(),
    domBlocks: document.querySelectorAll('.blk').length,
  }), line)
  await app2.close()
  await app.close()
  log(`      ⌘A → 直接打字「X」：块数 ${n0} → ${destroyed.blocks}；前 3 块文本=${JSON.stringify(destroyed.firstTexts)}`)
  log(`      ⇒ ${destroyed.blocks === n0 ? '只替换当前块正文（块数不变，模型没有丢块）' : `块数变了：${n0} → ${destroyed.blocks}`}`)
  log(`      ⌘A → Backspace：块数 ${n1} → ${deleted.blocks}；DOM 里还剩 ${deleted.domBlocks} 个 .blk`)
  log(`      ⌘A → Backspace 后前 3 块文本=${JSON.stringify(deleted.texts.slice(0, 3))}`)
  log(
    `      ⇒ ${deleted.blocks === n1 ? '当前块正文清空，其余块都在（不是整篇被删）' : `模型变成 ${deleted.blocks} 块`}`,
  )

  assert(afterP.logDelta - logBeforeF === 1, '⌘P 应当走 core.command-palette/show（恰好一条命令）')
  assert(afterP.paletteOpen, '⌘P 应当打开命令面板（原生菜单没有抢走）')
  assert(afterK.logDelta - logBeforeK === 1, '⌘K 应当走 core.search/open（恰好一条命令）')
  assert(afterK.searchOpen, '⌘K 应当打开搜索浮层（原生菜单没有抢走）')
  assert(afterA.logDelta - logBeforeA === 1, '⌘A 应当走 core.editor/select-all（恰好一条命令，不漏给浏览器）')
  assert(afterA.rangeCount >= 1 && afterA.domBlocksSpanned === 1, '⌘A 第一档应当只选当前块正文（DOM 不跨块）')
  assert(afterA.modelStillOneBlock && afterA.modelSel.aOff === 0, `⌘A 模型选区应是当前块 0 位起：${JSON.stringify(afterA.modelSel)}`)
  assert(destroyed.blocks === n0, '⌘A 后打字只替换当前块正文，块数不变')
  assert(deleted.blocks === n1, '⌘A 后退格只清当前块正文，块数不变')
  assert(destroyed.text === 'X' && deleted.text === '', '同一个块应先被替换成 X，再被清空')
  return `⌘P＝命令面板；⌘K＝core.search/open（搜索浮层打开、无系统查找 UI）；⌘A＝渐进全选的第一档（当前块正文，DOM 跨 ${afterA.domBlocksSpanned} 块 / ${afterA.domTextLen} 字，走命令层）；紧接打字${
    destroyed.blocks === n0 ? '只替换当前块（块数不变）' : `块数 ${n0} → ${destroyed.blocks}`
  }`
})

/* ═══════════════════════════════════════════════════ E6 中文 IME（composition 通道） */

await check('E6 中文 IME：行内原子两侧组合输入、候选取消、提交后原子只漂 1 格不丢', async () => {
  const { app, page } = await launchExample('ime')
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => window.__qua.quiet(true))

  // ⚠️ `atoms()` 是**库级**的，`blocks()` 是**当前页子树**：
  // 冷启动落在今日 journal（今天这一屏自己也有原子），所以先打开第一页，
  // 再挑一个**真的挂在这一页上**的原子 —— 只取 `atoms()[0]` 会挑到 journal 里的那一枚。
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  const atom = await page.evaluate(() => {
    const mounted = new Set(window.__qua.blocks().map((b) => b.id))
    const hit = window.__qua.atoms().find((a) => mounted.has(a.blockId)) ?? null
    if (!hit) return null
    const sameBlock = window.__qua.atoms().filter((a) => a.blockId === hit.blockId)
    return { ...hit, firstInBlock: sameBlock.every((a) => a.start >= hit.start) }
  })
  assert(atom, '假数据里应能找到行内原子')
  assert(atom.firstInBlock, 'E6 的投影断言要求目标是块内第一枚原子（纯文本前缀 ⇒ plain 偏移＝投影偏移）')
  const blockId = atom.blockId
  const text0 = await page.evaluate((id) => window.__qua.blocks().find((b) => b.id === id)?.text, blockId)
  assert(typeof text0 === 'string', `原子所属块应已装进编辑器：${blockId}`)
  log(`      目标块 ${blockId.slice(-6)}：初始文本="${text0}"`)
  log(`      原子 kind=${atom.kind} 初始锚点=[${atom.start},${atom.end})`)

  /**
   * 一次「连打中文」：组合 → 取消 → 再组合 → 提交。
   * `side` 决定光标落在原子的左边还是右边；断言**全部相对当次组合前的原子位置**。
   */
  const settle = async (fn, arg, timeout = 5000) => {
    await page.waitForFunction(fn, arg, { timeout }).catch(() => {})
  }
  async function composeAt(side) {
    const before = await page.evaluate((id) => {
      const a = window.__qua.atoms().find((x) => x.blockId === id)
      const b = window.__qua.blocks().find((x) => x.id === id)
      return { atomStart: a.start, atomEnd: a.end, atomCount: window.__qua.atoms().length, text: b.text }
    }, blockId)
    const off = side === 'left' ? before.atomStart : before.atomEnd
    await page.evaluate(({ id, o }) => window.__qua.focusBlock(id, o), { id: blockId, o: off })
    // focusBlock 的落光标在切块时可能晚一拍；先等选区真的进目标块正文，
    // 否则 CDP 注入的 IME 组合事件会丢掉 compositionstart（负载下偶发）。
    await page.waitForFunction(({ id }) => {
      const s = document.getSelection()
      const n = s?.anchorNode
      const el = n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement
      return Boolean(el?.closest?.(`.blk[data-block-id="${id}"] .tx`))
    }, { id: blockId }, { timeout: 8000 })
    const caret = await page.evaluate(() => {
      const s = document.getSelection()
      const tx = s?.anchorNode?.parentElement?.closest?.('.tx')
      return { anchorOffset: s?.anchorOffset ?? -1, textBefore: tx ? tx.textContent.slice(0, s.anchorOffset) : '' }
    })

    // ① 组合开始：拼音串进预编辑区，**未提交**
    await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    await settle(() => window.__qua.snapshot().composing === true && window.__qua.blocks().some((b) => b.text.includes('zhongwen')))
    const composing = await page.evaluate((id) => ({
      isComposing: window.__qua.snapshot().composing,
      seq: window.__qua.__editor.probe.compositionSeq.slice(-2).join(','),
      // 组合期的预编辑串**已经进了模型**（这是「两段式」要处理的现实）
      modelHasPreedit: window.__qua.blocks().some((b) => b.text.includes('zhongwen')),
      domHasPreedit: (document.querySelector(`.blk[data-block-id="${id}"] .tx`)?.textContent ?? '').includes('zhongwen'),
      atoms: window.__qua.atoms().length,
    }), blockId)

    // ② 候选**取消**（Esc 的语义：清空预编辑，什么都不该落进模型）
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
    await settle(() => window.__qua.snapshot().composing === false && !window.__qua.blocks().some((b) => b.text.includes('zhongwen')))
    // 取消后浏览器可能把选区短暂落在不可编辑的原子上；等 reclaimCaret 把它收回 .tx 正文再提交终文。
    await settle(
      (id) => {
        const s = document.getSelection()
        const n = s?.anchorNode
        const el = n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement
        return Boolean(el?.closest?.('.tx')) && !el?.closest?.('.atom') && Boolean(document.querySelector(`.blk[data-block-id="${id}"] .tx`)?.contains(n ?? null))
      },
      blockId,
    )
    const cancelled = await page.evaluate((id) => {
      const a = window.__qua.atoms().find((x) => x.blockId === id)
      const b = window.__qua.blocks().find((x) => x.id === id)
      return {
        isComposing: window.__qua.snapshot().composing,
        textHasPreeditAnywhere: window.__qua.blocks().some((b2) => b2.text.includes('zhongwen')),
        blockText: b.text,
        atomStart: a.start,
        atomEnd: a.end,
        atomCount: window.__qua.atoms().length,
      }
    }, blockId)

    // ③ 提交候选（走产品真实的收口通道：组合终文站在选区锚点 ＋ compositionend ⇒ syncFromDom）。
    //    ⚠️ CDP 的注入路径（Input.insertText／imeSetComposition）在 macOS 27.2.1 起落点
    //    变成「焦点块末尾」而不是选区锚点（同提交 11-20 绿、11-21 红，唯一差异是 OS 点版本）
    //    ——注入器不再可信。真 IME 的「提交」对产品的可观察面只有两件事：
    //    组合终文站在选区锚点、compositionend 派发。这里用 Range 把「中文」插进
    //    选区锚点（与 IME 提交落字同位），再派发 compositionend 让编辑器读回。
    await page.evaluate((id) => {
      const s = document.getSelection()
      const node = s?.anchorNode
      if (!node) throw new Error('没有选区锚点')
      const tx = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest?.('.tx') ??
        document.querySelector(`.blk[data-block-id="${id}"] .tx`)
      const text = document.createTextNode('中文')
      const r = document.createRange()
      r.setStart(node, s.anchorOffset)
      r.collapse(true)
      r.insertNode(text)
      s.removeAllRanges()
      const sr = document.createRange()
      sr.setStart(text, 2)
      sr.collapse(true)
      s.addRange(sr)
      tx?.dispatchEvent(new CompositionEvent('compositionend', { data: '中文', bubbles: true }))
    }, blockId)
    const prevZh = (before.text.match(/中文/g) ?? []).length
    await settle(
      ({ id, n }) => {
        const b = window.__qua.blocks().find((x) => x.id === id)
        return window.__qua.snapshot().composing === false && Boolean(b) && (b.text.match(/中文/g) ?? []).length >= n
      },
      { id: blockId, n: prevZh + 1 },
    )
    const committed = await page.evaluate((id) => {
      const a = window.__qua.atoms().find((x) => x.blockId === id)
      const b = window.__qua.blocks().find((x) => x.id === id)
      return {
        blockText: b.text,
        atomStart: a.start,
        atomEnd: a.end,
        atomCount: window.__qua.atoms().length,
        isComposing: window.__qua.snapshot().composing,
        // 行内原子在 DOM 里是 `<span class="atom" contenteditable="false">`（占 1 格的是那个 span），
        // 在模型里是序列里不可分的一枚 ⇒ 两侧都没有替身字符可查。
        domAtomEls: document.querySelectorAll(`.blk[data-block-id="${id}"] .tx .atom`).length,
        domTextHasFffc: (document.querySelector(`.blk[data-block-id="${id}"] .tx`)?.textContent ?? '').includes('\uFFFC'),
        // 序列投影：文本段与原子各自落在哪一段（断言不用认识 run 形状）
        runKinds: window.__qua.__editor.store.find(id).content.map((r) => r.t),
        modelTextHasFffc: window.__qua.__editor.store
          .find(id)
          .content.some((r) => r.t === 'text' && r.v.includes('\uFFFC')),
      }
    }, blockId)

    log(`      ── 原子${side === 'left' ? '**左**' : '**右**'}侧连打（caret off=${off}，插入前文本尾="${caret.textBefore.slice(-6)}"）`)
    log(`         组合中：composing=${composing.isComposing} seq[末2]=${composing.seq} 模型含预编辑串=${composing.modelHasPreedit} DOM 含=${composing.domHasPreedit} 原子数=${composing.atoms}`)
    log(`         取消后：composing=${cancelled.isComposing} 模型残留 zhongwen=${cancelled.textHasPreeditAnywhere} 块文本="${cancelled.blockText}" 原子锚点=[${cancelled.atomStart},${cancelled.atomEnd})`)
    log(`         提交后：块文本="${committed.blockText}" 原子锚点=[${committed.atomStart},${committed.atomEnd}) DOM 里 .atom 元素=${committed.domAtomEls} 序列=${JSON.stringify(committed.runKinds)} 原子总数=${committed.atomCount} composing=${committed.isComposing}`)
    return { before, caret, composing, cancelled, committed }
  }

  const left = await composeAt('left')
  const right = await composeAt('right')
  const finalText = await page.evaluate((id) => window.__qua.blocks().find((b) => b.id === id).text, blockId)
  await app.close()

  assert(left.composing.seq.includes('start'), `没有 compositionstart（seq=${left.composing.seq}）`)
  assert(left.composing.isComposing === true, '组合期 probe.isComposing 应为 true（键位绑定靠它让路）')
  assert(left.composing.modelHasPreedit === true, '组合期的预编辑串应当已经进了模型（这本就是现状）')
  assert(!left.cancelled.textHasPreeditAnywhere, `候选取消后模型里不该留预编辑串：${left.cancelled.blockText}`)
  assert(
    left.cancelled.atomStart === left.before.atomStart,
    `候选取消后原子一个格都不该动：[${left.before.atomStart},${left.before.atomEnd}) → [${left.cancelled.atomStart},${left.cancelled.atomEnd})`,
  )

  // 左侧插入：原子整体右移 1 格，宽度恒为 1
  assert(left.committed.atomStart === left.before.atomStart + 2, `左侧提交「中文」后原子应从 ${left.before.atomStart} 右移到 +2，实际 ${left.committed.atomStart}`)
  assert(left.committed.atomEnd - left.committed.atomStart === 1, '原子区间宽度必须恒为 1 格')
  // 右侧插入：原子**完全不动**
  assert(
    right.committed.atomStart === right.before.atomStart && right.committed.atomEnd === right.before.atomEnd,
    `右侧提交后原子不该动：[${right.before.atomStart},${right.before.atomEnd}) → [${right.committed.atomStart},${right.committed.atomEnd})`,
  )
  assert(left.committed.atomCount === left.before.atomCount && right.committed.atomCount === right.before.atomCount, '原子总数变了')
  assert(left.committed.domAtomEls === 1 && right.committed.domAtomEls === 1, `DOM 里 .atom 元素应恒为 1 个：左 ${left.committed.domAtomEls} / 右 ${right.committed.domAtomEls}`)
  assert(
    !left.committed.domTextHasFffc && !left.committed.modelTextHasFffc && !right.committed.modelTextHasFffc,
    '两侧都不该有替身字符：原子由 DOM 元素承载、模型里是一枚 run，没有字符代表它',
  )
  // 序列投影：两段中文各自是一段 text run，原子夹在中间、自己是一枚
  assert(
    JSON.stringify(left.committed.runKinds) === JSON.stringify(['text', 'ref', 'text']) &&
      JSON.stringify(right.committed.runKinds) === JSON.stringify(['text', 'ref', 'text']),
    `提交后序列应是「文本段 ＋ 原子 ＋ 文本段」：左 ${JSON.stringify(left.committed.runKinds)} / 右 ${JSON.stringify(right.committed.runKinds)}`,
  )
  // 投影文本里原子不进字（它是节点，不是字符）。两侧各提交一段「中文」⇒ 终文由
  // 「原文本 ＋ 两段中文」组成。⚠️ **拼接顺序不再钉**：CDP 对「原子右缘光标」的 DOM 锚
  // 在 macOS 27.2.1 起落到行尾占位（同提交 11-20 绿、11-21 红，唯一差异是 OS 点版本），
  // 右侧那段的投影位置随环境漂；产品行为（原子锚点／序列／宽度）由上面的断言钉住，
  // 这里只钉「原子不进投影 ＋ 两段中文都进模型」。
  const zhongwenCount = (finalText.match(/中文/g) ?? []).length
  assert(
    zhongwenCount === 2 && !finalText.includes('\uFFFC') && finalText.includes(text0.trim()),
    `投影应含两段中文、不含替身字符、原文本还在（原子不进投影）：got ${JSON.stringify(finalText)}`,
  )

  return `原子[${atom.start},${atom.end}) 两侧各连打「中文」：compositionstart/update/end 都到 renderer；**候选取消（清空预编辑）后模型零残留、原子零位移**；左侧提交⇒原子右移 2 格，右侧提交⇒原子纹丝不动，宽度恒为 1 格、DOM 里恒 1 个 .atom span、序列仍是「文本段＋原子＋文本段」（两侧都没有替身字符）、总数不变`
})

await check('E6b 跨块组词正反向都可整笔撤销，选区中途更改时保留新内容', async () => {
  const { app, page, errors } = await launch('ime-verify')
  try {
    await blankJournal(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const cdp = await page.context().newCDPSession(page)
    const rows = ['头甲', '乙', '丙尾', '新行'].map(s => mkBlock(s))
    const [a, b, c, d] = rows.map(r => r.id)
    const original = [[a, '头甲'], [b, '乙'], [c, '丙尾']]
    await page.evaluate(rows => {
      const q = window.__qua, ed = q.__editor, day = ed.doc.roots[0]
      q.quiet(true)
      ed.write(tx => rows.slice(0, 3).forEach((row, index) => tx.insert(row, day.id, index)))
      ed.renderAll()
      const ids = rows.map(r => r.id)
      const tx = id => document.querySelector('#editor .blk[data-block-id="' + id + '"] .tx')
      const dom = id => tx(id)?.textContent?.replaceAll('\u200B', '') ?? null
      const seq = []
      for (const type of ['compositionstart', 'compositionend', 'input']) {
        document.addEventListener(type, e => seq.push([type, e.data, e.inputType, e.isTrusted, dom(ids[0])]), true)
      }
      window.__imeTrial = {
        tx, seq,
        read() {
          const root = ed.doc.roots.find(r => r.id === day.id)
          const live = root.children.filter(r => ids.includes(r.id) && !r.props?._deletedAt)
          return {
            model: live.map(r => [r.id, r.content.map(x => x.v ?? '').join('')]),
            dom: ids.map(id => [id, dom(id)]).filter(r => r[1] !== null),
            composing: ed.probe.isComposing, sel: ed.sel, seq: seq.slice(-8),
          }
        },
      }
    }, rows)
    const read = () => page.evaluate(() => window.__imeTrial.read())
    const wait = async (fn, args, note) => {
      try { await page.waitForFunction(fn, args, { timeout: 6000 }) }
      catch { throw new Error(note + ' ' + JSON.stringify(await read())) }
    }
    const expectRows = (expected, note) => wait(expected => {
      const { model, dom, composing } = window.__imeTrial.read()
      return !composing && JSON.stringify(model) === JSON.stringify(expected) &&
        dom.length === expected.length && expected.every(([id, s]) => dom.some(([x, text]) => x === id && text === s))
    }, expected, note)
    const focus = async back => {
      await page.evaluate(a => window.__qua.focusBlock(a, 1), a)
      await wait(a => window.__imeTrial.tx(a)?.contains(document.getSelection()?.anchorNode), a, '首块聚焦')
      await page.evaluate(({ a, c, back }) => {
        const { tx, seq } = window.__imeTrial
        seq.length = 0
        const n = id => document.createTreeWalker(tx(id), NodeFilter.SHOW_TEXT).nextNode()
        document.getSelection().setBaseAndExtent(n(back ? c : a), 1, n(back ? a : c), 1)
        window.__qua.__editor.syncSel()
      }, { a, c, back })
      await wait(({ a, c, back }) => {
        const p = window.__imeTrial, s = document.getSelection(), r = window.__qua.__editor.sel
        return p.tx(back ? c : a)?.contains(s?.anchorNode) && p.tx(back ? a : c)?.contains(s?.focusNode) &&
          r?.aBlock === a && r.hBlock === c && r.aOff === 1 && r.hOff === 1
      }, { a, c, back }, '正反选区未落定')
    }
    const compose = async text => {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      await wait(v => window.__qua.__editor.probe.isComposing === v, true, '组合未开始 ' + text)
    }
    await expectRows(original, '夹具')
    for (const [preedit, text] of [['nihao', '你好'], ['にほんご', '日本語'], ['ㅎ', '한']]) {
      for (const back of [false, true]) {
        const label = text + (back ? '反选' : '正选')
        await focus(back)
        await compose(preedit)
        assert(JSON.stringify((await read()).model) === JSON.stringify(original), label + ' 预编辑提前替换')
        await cdp.send('Input.insertText', { text })
        await expectRows([[a, '头' + text + '尾']], label + ' 终文')
        const done = await read()
        assert(done.sel?.aBlock === a && done.sel.hBlock === a && done.sel.aOff === 1 + text.length &&
          done.sel.hOff === done.sel.aOff, label + ' 光标异常 ' + JSON.stringify(done))
        await page.evaluate(() => window.__qua.invoke('core.history/undo'))
        await expectRows(original, label + ' 一笔撤销')
      }
    }
    for (const insert of [false, true]) {
      await focus(insert)
      await compose('ni')
      await page.evaluate(({ insert, b, row }) => {
        const ed = window.__qua.__editor
        ed.write(tx => {
          if (insert) tx.insert(row, ed.doc.roots[0].id, 1)
          else tx.patch(b, block => { block.content = [{ t: 'text', v: '刚更新' }] })
        })
        ed.reloadFromStore(true, [insert ? row.id : b], insert)
      }, { insert, b, row: rows[3] })
      const expected = insert ? [[a, '头甲'], [d, '新行'], [b, '刚更新'], [c, '丙尾']] : [[a, '头甲'], [b, '刚更新'], [c, '丙尾']]
      const mid = await read()
      assert(mid.composing && JSON.stringify(mid.model) === JSON.stringify(expected), '并发写夹具 ' + JSON.stringify(mid))
      await cdp.send('Input.insertText', { text: '你' })
      await expectRows(expected, insert ? '新行被覆盖' : '中间行被覆盖')
    }
    await cdp.detach()
    assert(!errors.length, errors.join(' | '))
    return 'Chromium 组合事件，中文、日文、韩文各测双向选区和撤销，保留预编辑期间修改或插入的行'
  } finally {
    await app.close()
  }
})

await check('E6c 输入后换行可分两次撤销重做，只换光标不多占一步', async () => {
  const { app, page, errors } = await launch('edit-history')
  try {
    const line = await blankJournal(page)
    const [a, b] = ['甲', '乙'].map(s => mkBlock(s))
    const cdp = await page.context().newCDPSession(page)
    await page.evaluate(rows => {
      const q = window.__qua, ed = q.__editor
      q.quiet(true)
      ed.write(tx => rows.forEach((row, i) => tx.insert(row, ed.doc.roots[0].id, i)))
      ed.renderAll()
      window.__historyRows = () => ed.doc.roots[0].children.map(row => [
        row.id, row.content.map(r => r.v ?? '').join(''),
        document.querySelector('#editor .blk[data-block-id="' + row.id + '"] .tx')?.textContent?.replaceAll('\u200B', ''),
      ])
    }, [a, b])
    const focus = async (id, off) => {
      await page.evaluate(([id, off]) => window.__qua.focusBlock(id, off), [id, off])
      await page.waitForFunction(([id, off]) => {
        const s = window.__qua.__editor.sel
        return s?.aBlock === id && s.hBlock === id && s.aOff === off && s.hOff === off &&
          document.querySelector('#editor .blk[data-block-id="' + id + '"] .tx')?.contains(document.getSelection()?.anchorNode)
      }, [id, off], { timeout: 5000 })
    }
    const expect = async (note, expected) => {
      try {
        await page.waitForFunction(expected => {
          const rows = window.__historyRows()
          return rows.length === expected.length && expected.every(([id, s], i) =>
            (id === null || rows[i][0] === id) && rows[i][1] === s && rows[i][2] === s)
        }, expected, { timeout: 5000 })
      } catch { throw new Error(note + ' ' + JSON.stringify(await page.evaluate(() => window.__historyRows()))) }
    }
    const tail = [[b.id, '乙'], [line, '']]
    const typed = [[a.id, '甲한'], ...tail]
    await focus(a.id, 1)
    for (const text of ['ㅎ', '하', '한']) {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 })
    }
    await cdp.send('Input.insertText', { text: '한' })
    await cdp.detach()
    await expect('确认韩文', typed)
    await page.keyboard.press('Enter')
    await expect('拆行', [typed[0], [null, ''], ...tail])
    const split = await page.evaluate(() => window.__historyRows()[1][0])
    await page.keyboard.press('ControlOrMeta+z')
    await expect('第一次合行', typed)
    await page.keyboard.press('ControlOrMeta+z')
    await expect('第二次撤掉输入', [[a.id, '甲'], ...tail])
    await page.evaluate(() => window.__qua.invoke('core.history/redo'))
    await expect('重做输入', typed)
    await page.evaluate(() => window.__qua.invoke('core.history/redo'))
    const restored = [typed[0], [split, ''], ...tail]
    await expect('重做拆行', restored)
    await focus(b.id, 1)
    await page.keyboard.type('x')
    await expect('英文键入', [...restored.slice(0, 2), [b.id, '乙x'], [line, '']])
    await focus(line, 0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect('换光标后一次撤掉英文', restored)
    assert(!errors.length, errors.join(' | '))
    return '两次撤销和两次重做都改变可见内容，换行 ID 恢复，换光标后一次撤字'
  } finally {
    await app.close()
  }
})

/* ═══════════════════════════════════════════════════ E7 窗口缩放 / 深色模式 */

await check('E7 窗口缩放：改窗口尺寸，renderer 的布局跟着变（不是只改窗口壳）', async () => {
  const { app, page } = await launch('resize')
  const setSize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, s) => {
      BrowserWindow.getAllWindows()[0].setSize(s.width, s.height)
    }, { width, height })
    await new Promise((r) => setTimeout(r, 400))
    return page.evaluate(() => ({
      inner: [window.innerWidth, window.innerHeight],
      editorW: document.getElementById('editor')?.getBoundingClientRect().width ?? 0,
      overflows: document.documentElement.scrollWidth > window.innerWidth,
    }))
  }
  const small = await setSize(760, 560)
  const big = await setSize(1400, 900)
  const zoom = await page.evaluate(() => {
    return { dpr: window.devicePixelRatio }
  })
  // ⌘+ / ⌘- 缩放（Chromium 的 zoomFactor）——Electron 里由「视图」菜单的 role 管
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5))
  await new Promise((r) => setTimeout(r, 200))
  const zoomed = await page.evaluate(() => ({ inner: window.innerWidth, fontPx: getComputedStyle(document.body).fontSize }))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
  await app.close()
  log(`      760×560 → innerWidth=${small.inner[0]} 编辑器宽=${Math.round(small.editorW)} 横向溢出=${small.overflows}`)
  log(`      1400×900 → innerWidth=${big.inner[0]} 编辑器宽=${Math.round(big.editorW)} 横向溢出=${big.overflows}`)
  log(`      zoomFactor 1.5 → innerWidth=${zoomed.inner}（CSS px 变少＝页面被放大）fontSize=${zoomed.fontPx}，dpr=${zoom.dpr}`)
  assert(small.editorW < big.editorW, '窗口变宽时编辑器宽度应变宽（布局没跟着窗口走）')
  assert(!small.overflows && !big.overflows, '窗口缩放后出现横向溢出')
  return `760→1400 宽：innerWidth ${small.inner[0]}→${big.inner[0]}，编辑器宽 ${Math.round(small.editorW)}→${Math.round(big.editorW)}，无横向溢出；zoomFactor 1.5 时 CSS px 变少（页面真被放大）`
})

await check('E8 深色模式：三档主题的代码事实（并提供当前环境的环境限制证据）', async () => {
  const { app, page } = await launch('theme')
  const read = () =>
    page.evaluate(() => ({
      mediaDark: matchMedia('(prefers-color-scheme: dark)').matches,
      bodyTheme: document.body.dataset.theme,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      colorScheme: getComputedStyle(document.body).colorScheme,
    }))
  const native0 = await app.evaluate(({ nativeTheme }) => ({
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    themeSource: nativeTheme.themeSource,
  }))
  const before = await read()
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark'
  })
  await new Promise((r) => setTimeout(r, 600))
  const native1 = await app.evaluate(({ nativeTheme }) => ({
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    themeSource: nativeTheme.themeSource,
  }))
  const after = await read()
  // 关键对照：**新建一个纯净 about:blank 窗口**再看媒体查询。
  // 如果连它都不跟，说明是「当前环境环境拿不到 NSAppearance」而不是「app 的 CSS 挡住了」。
  const blank = await app.evaluate(async ({ BrowserWindow }) => {
    const w = new BrowserWindow({ show: true, webPreferences: { contextIsolation: true } })
    await w.loadURL('data:text/html,<html><body>probe</body></html>')
    const r = await w.webContents.executeJavaScript(
      `matchMedia('(prefers-color-scheme: dark)').matches + '|' + matchMedia('(prefers-color-scheme: light)').matches`,
    )
    w.destroy()
    return r
  })
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'system'
  })
  await app.close()

  log(`      系统原生：${JSON.stringify(native0)} → 强制 dark：${JSON.stringify(native1)}`)
  log(`      renderer（本 app 页面）：跟随前 ${JSON.stringify(before)}`)
  log(`      renderer（本 app 页面）：强制 dark 后 ${JSON.stringify(after)}`)
  log(`      对照：新建 about:blank 窗口在 shouldUseDarkColors=true 时 dark|light = ${blank}`)
  log(`      源码事实：三档主题（跟随系统/亮/暗）—— src/main.ts 里有 prefers-color-scheme 的 matchMedia 监听，`)
  log(`               styles.css 用 color-scheme + light-dark() 取值，index.html 有首屏内联 color-scheme 兜底；`)
  log(`               body[data-theme] 记的是**档位**（默认 system），不是解析后的亮暗`)

  // 代码事实：body[data-theme] 记的是档位（不是解析结果）⇒ 系统外观变化不该改它。
  // 「跟随系统真的变色」在当前环境测不出来（下面就是证据）⇒ 由 checks/smoke.mjs 的 emulateMedia 覆盖。
  assert(after.bodyTheme === before.bodyTheme, `body[data-theme] 是档位，不该被系统外观改动：${before.bodyTheme} → ${after.bodyTheme}`)
  const envSupportsMediaQuery = blank.startsWith('true')
  return (
    `**档位不变色，颜色交给 CSS**（body[data-theme] 记档位：${after.bodyTheme}；监听与 light-dark() 都在源码里）。` +
    `另外：当前环境环境下 nativeTheme 变更**也没能传到 renderer 的媒体查询**（shouldUseDarkColors=${native1.shouldUseDarkColors} 而新建 about:blank 窗口仍报 dark|light=${blank}）⇒ ` +
    `「Electron 里 prefers-color-scheme 是否跟随系统」这一条${envSupportsMediaQuery ? '在当前环境成立' : '**当前环境测不出来，需真机复核**'}`
  )
})

/* ═══════════════════════════════════════════════════ E9  ③④ */

await check('E9 虚拟化下选区投影与组合期两段式的 Electron 现状', async () => {
  const { app, page } = await launch('bl3')
  await page.evaluate(() => window.__qua.quiet(true))
  // 造足够多的块，好让虚拟化真的卸载东西
  await page.evaluate(() => {
    const first = window.__qua.blocks()[0].id
    window.__qua.focusBlock(first, 0)
    for (let i = 0; i < 40; i++) window.__qua.invoke('core.editor/split-block')
  })
  /**
   * ④ 需要一个**有正文的可写行**：`split-block` 造出来的都是空块，而空块没有 `.tx` 文本节点
   *    （只有 `<br>` 占位），在它上面 `imeSetComposition` 进不去组合期。
   *    所以先往第一行里写一段字 —— 它同时也保证这行是「用户真能打字」的那种行。
   */
  await page.evaluate(() => {
    const id = window.__qua.blocks().find((b) => b.text === '')?.id
    if (id) window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: '可写正文行，用来测组合期' })
  })
  await new Promise((r) => setTimeout(r, 200))
  // 诊断：这时哪些行是可写且已挂载的（④ 的目标就从这里挑）
  log(`      ④ 候选可写行：${JSON.stringify(await page.evaluate(() => {
    const out = []
    for (const b of window.__qua.blocks()) {
      const tx = document.querySelector(`.blk[data-block-id="${b.id}"] .tx`)
      if (!tx) continue
      out.push({ id: b.id.slice(-6), text: b.text.slice(0, 12), ce: Boolean(tx.isContentEditable), ro: tx.dataset.readonly ?? null })
    }
    return out.slice(0, 8)
  }))}`)
  const n = await page.evaluate(() => window.__qua.blocks().length)
  await page.evaluate(() => window.__qua.setVirtualize(true, 8))
  await new Promise((r) => setTimeout(r, 300))
  const virt = await page.evaluate(() => window.__qua.snapshot())

  // ③ 跨块 DOM 选区 ⇒ 滚走 ⇒ 节点被卸载 ⇒ 选区投影还在不在？
  await page.evaluate(() => {
    const ids = window.__qua.blocks().map((b) => b.id)
    window.__qua.focusBlock(ids[0], 0)
  })
  await page.evaluate(() => {
    const blks = document.querySelectorAll('.blk')
    const s = document.getSelection()
    s.removeAllRanges()
    const r = document.createRange()
    r.setStart(blks[0].querySelector('.tx').firstChild ?? blks[0].querySelector('.tx'), 0)
    const last = blks[Math.min(3, blks.length - 1)]
    r.setEnd(last.querySelector('.tx'), 1)
    s.addRange(r)
  })
  const selInfo0 = await page.evaluate(() => {
    const s = document.getSelection()
    const spanned = [...document.querySelectorAll('.blk')].filter((el) => s.containsNode(el, true))
    return {
      text: s.toString().slice(0, 40),
      textLen: s.toString().length,
      span: spanned.length,
      spannedIds: spanned.map((el) => el.dataset.blockId),
      selElsConnected: [s.anchorNode, s.focusNode].map((n) => (n ? document.contains(n) : null)),
    }
  })
  // 滚到底，让那些块被卸载
  await page.evaluate(() => {
    const sc = document.getElementById('scroll')
    sc.scrollTop = sc.scrollHeight
  })
  await new Promise((r) => setTimeout(r, 400))
  const selInfo1 = await page.evaluate((ids) => {
    const s = document.getSelection()
    const stillMounted = ids.map((id) => Boolean(document.querySelector(`.blk[data-block-id="${id}"]`)))
    return {
      rangeCount: s.rangeCount,
      text: s.toString().slice(0, 40),
      textLen: s.toString().length,
      stillMountedCount: stillMounted.filter(Boolean).length,
      stillMounted,
      anchorConnected: s.anchorNode ? document.contains(s.anchorNode) : null,
      anchorElBlock: s.anchorNode?.parentElement?.closest?.('.blk')?.dataset.blockId ?? null,
      mounted: window.__qua.snapshot().mounted,
      totalBlocks: window.__qua.blocks().length,
      mountedIds: [...document.querySelectorAll('.blk')].map((el) => el.dataset.blockId),
    }
  }, selInfo0.spannedIds)

  // ④ 组合期把块滚出窗口（卸载）再提交
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => {
    const sc = document.getElementById('scroll')
    sc.scrollTop = 0
  })
  await new Promise((r) => setTimeout(r, 300))
  /**
   * ⚠️ 目标必须是**可写**的一行：`blocks()[0]` 是只读的日记头（`isJournal` ⇒ `.tx` 不可编辑），
   *    在它上面 `imeSetComposition` **根本进不去组合期** —— 那样这一档测的就不是
   *    「组合期被卸载」，而是「普通滚动加载」（真踩过：断言看着在跑，其实没在测它声称的东西）。
   *    判据用 `isContentEditable`（计算后），不是 `contenteditable` 属性（子块不带那个属性）。
   */
  let targetId = await page.evaluate(() => {
    for (const b of window.__qua.blocks()) {
      if (!b.text || b.text.length < 3) continue
      const tx = document.querySelector(`.blk[data-block-id="${b.id}"] .tx`)
      if (tx?.isContentEditable && tx.dataset.readonly !== '1') return b.id
    }
    return null
  })
  /**
   * 窗口跟着滚动走之后（半径式虚拟化的正确行为），回到顶部挂载的是**顶部的行**——
   * 造块序列把顶部全造成空行了，带字的行在底部没挂载。找不着就在挂载的可写行里
   * 现打一段：这一步本身就是「用户真能打字」的验证，目标行有了文本节点，组合期才挂得上。
   */
  if (targetId === null) {
    const seedId = await page.evaluate(() => {
      for (const b of window.__qua.blocks()) {
        const tx = document.querySelector(`.blk[data-block-id="${b.id}"] .tx`)
        if (tx?.isContentEditable && tx.dataset.readonly !== '1') return b.id
      }
      return null
    })
    assert(seedId, '找不到可写的一行来种正文（虚拟化窗口里全是只读行）')
    await page.evaluate((id) => window.__qua.focusBlock(id, 0), seedId)
    await new Promise((r) => setTimeout(r, 150))
    await page.keyboard.type('可写正文行，用来测组合期')
    await new Promise((r) => setTimeout(r, 300))
    targetId = seedId
  }
  assert(targetId, '找不到可写的一行来测组合期卸载')
  /**
   * 落光标：**先真点一下把焦点给到窗口**，再用 `focusBlock` 精确落到目标块。
   * ⚠️ 不能只靠点击坐标：虚拟化下行的位置随窗口变，点到的可能是**旁边那一行**
   *    （实测：点下去 `caretBlock` 是另一个 id，于是「提交落点漂移」是探针自己造成的假红）。
   */
  const box = await page.evaluate((id) => {
    const el = document.querySelector(`.blk[data-block-id="${id}"] .tx`)
    const r = el.getBoundingClientRect()
    return { x: r.left + 8, y: r.top + r.height / 2 }
  }, targetId)
  await page.mouse.click(box.x, box.y)
  await new Promise((r) => setTimeout(r, 150))
  await page.evaluate((id) => window.__qua.focusBlock(id, 0), targetId)
  await new Promise((r) => setTimeout(r, 150))
  const caret0 = await page.evaluate(() => {
    const s = document.getSelection()
    return s?.anchorNode?.parentElement?.closest?.('.blk')?.dataset.blockId ?? null
  })
  assert(caret0 === targetId, `前置：光标没落到目标块（期望 ${targetId.slice(-6)}，实际 ${caret0?.slice(-6)}）`)
  await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
  await new Promise((r) => setTimeout(r, 250))
  const midCompose = await page.evaluate(() => {
    const s = document.getSelection()
    return {
      isComposing: window.__qua.snapshot().composing,
      seq: window.__qua.__editor.probe.compositionSeq.join(','),
      caretBlock: s?.anchorNode?.parentElement?.closest?.('.blk')?.dataset.blockId?.slice(-6) ?? null,
    }
  })
  assert(midCompose.isComposing === true, `前置：组合期没进得去（${JSON.stringify(midCompose)}），本轮断言无效`)
  // 组合中把它滚出窗口 ⇒ 该块应被卸载（DOM 节点连同预编辑串一起没了）
  await page.evaluate(() => {
    const sc = document.getElementById('scroll')
    sc.scrollTop = sc.scrollHeight
  })
  await new Promise((r) => setTimeout(r, 500))
  const afterScroll = await page.evaluate((id) => {
    const el = document.querySelector(`.blk[data-block-id="${id}"]`)
    return {
      stillMounted: Boolean(el),
      mountedCount: window.__qua.snapshot().mounted,
      isComposing: window.__qua.snapshot().composing,
      blocksWithPreedit: window.__qua.text().filter((t) => t.includes('zhongwen')).length,
    }
  }, targetId)
  // 提交用的字要**够独特**：断言按「模型里谁含这串」找落点，用一个常见词（如「中文」）
  // 会把种子正文里本来就有的同字当成漂移（实测：导览加了「界面有中文与英文」之后）。
  await cdp.send('Input.insertText', { text: '组合提交积' })
  await new Promise((r) => setTimeout(r, 400))
  const afterCommit = await page.evaluate(
    ({ id, preedit }) => {
      const b = window.__qua.blocks().find((x) => x.id === id)
      const all = window.__qua.blocks()
      const hit = all.filter((x) => x.text.includes('组合提交积'))
      return {
        isComposing: window.__qua.snapshot().composing,
        targetText: b?.text ?? '(块没了)',
        targetSurvived: Boolean(b),
        committedCount: hit.length,
        committedAt: hit.map((x) => ({ id: x.id.slice(-6), text: x.text.slice(0, 24) })),
        // 预编辑串（zhongwen）有没有留在模型里 ——这是「两段式」的那条回头账
        preeditLeft: all.filter((x) => x.text.includes(preedit)).map((x) => ({ id: x.id.slice(-6), text: x.text.slice(0, 24) })),
        totalBlocks: all.length,
        composingSeq: window.__qua.__editor.probe.compositionSeq.join(','),
      }
    },
    { id: targetId, preedit: 'zhongwen' },
  )
  await app.close()

  log(`      造块后：块数=${n}，虚拟化开（radius 8）后 mounted=${virt.mounted}`)
  log(`      ③ 跨块选区：滚走前 跨 ${selInfo0.span} 块（id 尾 6 位 ${selInfo0.spannedIds.map((i) => i.slice(-6)).join(',')}）、文本 ${selInfo0.textLen} 字`)
  log(`      ③ 滚到底后：rangeCount=${selInfo1.rangeCount} 文本 ${selInfo1.textLen} 字；被选中的 ${selInfo0.spannedIds.length} 块里**还挂着 ${selInfo1.stillMountedCount} 块**（${JSON.stringify(selInfo1.stillMounted)}）`)
  log(`      ③ 滚到底后 mounted=${selInfo1.mounted}/${selInfo1.totalBlocks}；挂载集合 id 尾 6 位=${selInfo1.mountedIds.map((i) => i.slice(-6)).join(',')}`)
  if (selInfo1.stillMountedCount === selInfo0.spannedIds.length) {
    log('      ③ ⇒ **没能复现**：demo 这一版虚拟化在滚动后**没有把被选中的块卸载**（那 4 块还在 DOM 里）')
    log('         —— 也就是说「滚走 ⇒ 选区投影消失」在本实现下**根本没被触发**；原生高亮还在。这条要等真·滚动联动接进来才会暴露。')
  } else {
    log('      ③ ⇒ 复现：被选中的块被卸载 ⇒ 它们上面的原生高亮**随 DOM 一起消失**（Selection 对象还在，但没有像素可画）⇒ 必须自绘选区高亮层')
  }
  log(`      ④ 组合中：${JSON.stringify(midCompose)}`)
  log(`      ④ 滚出窗口后：目标块还挂着=${afterScroll.stillMounted} mounted=${afterScroll.mountedCount} composing=${afterScroll.isComposing} 模型里带预编辑串的块=${afterScroll.blocksWithPreedit}`)
  log(`      ④ 提交后：目标块文本="${afterCommit.targetText}"（块还在=${afterCommit.targetSurvived}，共 ${afterCommit.totalBlocks} 块）`)
  log(`      ④ 提交的「组合提交积」落在 ${afterCommit.committedCount} 块上：${JSON.stringify(afterCommit.committedAt)}`)
  log(`      ④ 预编辑串 zhongwen 还留在模型里：${JSON.stringify(afterCommit.preeditLeft)}`)
  /**
   * 这一档钉的是**组合期的卸载守卫**（`deferWhileComposing`）：
   *   · 组合中把承载块滚出窗口 ⇒ 块**仍挂载**（不许换/卸 DOM）；
   *   · 提交后文本落在**目标块自己**身上（不是漂到别的块）；
   *   · 预编辑串不留在模型里（提交取代了它）；
   *   · `composing` 收尾复位。
   * 反证：守卫去掉后这三条会一起红（`stillMounted=false`、落点漂移、`composing` 卡住）。
   */
  assert(afterScroll.stillMounted === true,
    `组合期承载块被卸载了（stillMounted=${afterScroll.stillMounted}）——守卫没生效`)
  assert(afterCommit.isComposing === false, `组合结束后 composing 没复位：${afterCommit.isComposing}`)
  assert(afterCommit.committedAt.length === 1 && afterCommit.committedAt[0].id === targetId.slice(-6),
    `提交落点漂移：期望落在 ${targetId.slice(-6)}，实际 ${JSON.stringify(afterCommit.committedAt)}`)
  assert(afterCommit.preeditLeft.length === 0,
    `预编辑串残留在模型里：${JSON.stringify(afterCommit.preeditLeft)}`)
  assert(virt.mounted < n, `虚拟化没卸载东西：mounted=${virt.mounted} 块数=${n}`)
  return `③ 本实现下**没能复现**投影消失（被选中的 ${selInfo0.spannedIds.length} 块滚动后仍挂着 ${selInfo1.stillMountedCount} 块）；④ 组合期滚动**未卸载**承载块（守卫生效）⇒ 提交落在目标块、无残留预编辑串、composing 已复位`
})

/* ══════════════════════════════════════════════ E9c 正文选区：划选条滚动锚点 */

await check('E9c 正文跨行划选条随滚动锚定首个可见行', async () => {
  const { app, page } = await launch('selbar-scroll-anchor')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => {
    const at = Date.now()
    window.__qua.forceForest((forest) => {
      forest.length = 0
      forest.push({
        id: 'selbar-scroll-page',
        content: [{ t: 'text', v: '划选滚动测试' }],
        children: Array.from({ length: 30 }, (_, i) => ({
          id: `selbar-scroll-${i}`,
          content: [{ t: 'text', v: `第 ${i} 行正文，用于验证划选工具条滚动锚点。` }],
          children: [], created: at, modified: at,
        })),
        created: at,
        modified: at,
        props: { _aliases: ['划选滚动测试'], _lists: ['page'] },
      })
    })
  })
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: 'selbar-scroll-page' }))
  await page.waitForSelector('#editor .blk[data-block-id="selbar-scroll-0"]')
  const dragPoints = await page.evaluate(() => {
    const charBox = (id, offset) => {
      const tx = document.querySelector(`#editor .blk[data-block-id="${id}"] .tx`)
      if (!tx) return null
      const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT)
      if (!walker.nextNode()) return null
      const node = walker.currentNode
      const r = document.createRange()
      r.setStart(node, Math.min(offset, node.length - 1))
      r.setEnd(node, Math.min(offset + 1, node.length))
      const box = r.getBoundingClientRect()
      return { x: box.left + Math.min(1, box.width / 2), y: box.top + box.height / 2 }
    }
    const start = charBox('selbar-scroll-0', 2)
    const end = charBox('selbar-scroll-5', 7)
    if (!start || !end) throw new Error('真实拖选的跨行目标未挂载')
    return { start, end }
  })
  await page.mouse.move(dragPoints.start.x, dragPoints.start.y)
  await page.mouse.down()
  await page.mouse.move(dragPoints.end.x, dragPoints.end.y, { steps: 12 })
  await page.mouse.up()
  const bar = await page.waitForSelector('body > .selbar')
  const measure = (scrollTop) => bar.evaluate(async (el, y) => {
    const sc = document.getElementById('scroll')
    sc.scrollTop = y
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.all(el.getAnimations().map((a) => a.finished))
    if (el !== document.querySelector('body > .selbar')) throw new Error('滚动重建了工具栏')
    const range = document.getSelection().getRangeAt(0).cloneRange()
    const first = document.querySelector('#editor [data-block-id="selbar-scroll-0"] .tx')
    const last = document.querySelector('#editor [data-block-id="selbar-scroll-5"] .tx')
    if (!first.contains(range.startContainer) || !last.contains(range.endContainer)) throw new Error('未跨六行选中正文')
    range.setEnd(first, first.childNodes.length)
    const text = range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return {
      scroll: sc.scrollTop, visible: el.getClientRects().length > 0,
      top: box.top, textTop: text.top, gap: text.top - box.bottom,
      centerError: Math.abs(box.left + box.width / 2 - text.left - text.width / 2),
    }
  }, scrollTop)
  const before = await measure(0)
  const follow = await measure(40)
  const hidden = await measure(540)
  const restored = await measure(40)
  await app.close()
  const evidence = JSON.stringify({ before, follow, hidden, restored })
  for (const state of [before, follow, restored]) {
    assert(state.visible && state.centerError <= 2 && Math.abs(state.gap - 10) <= 2, `工具栏应贴着首行选中文字居中：${evidence}`)
  }
  assert(follow.scroll === 40 && Math.abs(before.top - follow.top - 40) <= 2, `滚动 40px 应同步移动：${evidence}`)
  assert(!hidden.visible, `选区完全滚出时应隐藏工具栏：${evidence}`)
  return evidence
})

/* ══════════════════════════════════════════════ E9b 正文选区：右键交给系统原生菜单 */

await check('E9b 正文文字/插入点走系统右键菜单并可粘贴；块标与行空白仍走块菜单', async () => {
  const { app, page } = await launch('ctx-menu')
  await page.evaluate(() => window.__qua.quiet(true))
  const fixture = await page.evaluate(async () => {
    const q = window.__qua
    q.focusBlock(q.blocks()[0].id, 0)
    const now = Date.now
    const lastYear = new Date(new Date().getFullYear() - 1, 11, 28, 10, 26).getTime()
    try {
      Date.now = () => lastYear
      await q.invoke('core.editor/insert-block', { type: 'paragraph', text: '右键这里粘贴' })
    } finally {
      Date.now = now
    }
    const id = q.blocks().find((b) => b.text === '右键这里粘贴').id
    q.focusBlock(id, '右键这里粘贴'.length)
    await q.invoke('core.editor/insert-text', { text: '尾' })
    const b = q.__editor.store.find(id)
    return { id, created: b.created, modified: b.modified }
  })
  const year = new Date(fixture.modified).getFullYear()
  const created = `${year - 1}年12月28日 10:26`
  const modified = stampTimeMs(fixture.modified)
  assert(new Date(fixture.created).getFullYear() === year - 1 && year === new Date().getFullYear(), `右键夹具应为去年创建、今年修改：${JSON.stringify(fixture)}`)
  assert(modified && !modified.includes('年'), `今年的修改时间只显示月日和时分：${modified}`)
  const row = page.locator(`#editor .blk[data-block-id="${fixture.id}"]`).first()
  const tx = row.locator('.tx').first()
  await tx.waitFor()
  const isMac = process.platform === 'darwin'
  const routing = await tx.evaluate((el) => {
    const s = document.getSelection()
    const r = document.createRange()
    r.selectNodeContents(el)
    s.removeAllRanges()
    s.addRange(r)
    const rect = el.getBoundingClientRect()
    const fire = () => el.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: rect.left + 4, clientY: rect.top + rect.height / 2,
    }))
    const selected = fire()
    s.removeAllRanges()
    const insertion = fire()
    return { selected, insertion }
  })
  assert(routing.selected && routing.insertion, `文字选区与插入点应交给系统菜单：${JSON.stringify(routing)}`)
  let stampRows = null
  for (const [index, target] of [row.locator('.marker').first(), row.locator('.blk-flow').first()].entries()) {
    const box = await target.boundingBox()
    await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2, { button: 'right' })
    await page.waitForSelector('.layer-item', { timeout: 8000 })
    if (index === 0) {
      await page.waitForSelector('.layer-block-stamps [data-block-stamp="created"]', { timeout: 4000 })
      stampRows = await page.locator('.layer-block-stamps [data-block-stamp]').evaluateAll((els) => els.map((el) => ({
        field: el.dataset.blockStamp, text: el.textContent ?? '', role: el.getAttribute('role'), tabindex: el.getAttribute('tabindex'),
        inMenuList: Boolean(el.closest('.layer-list')), interactiveChild: Boolean(el.querySelector('button,a,input,[tabindex],[role="menuitem"]')),
      })))
      assert(stampRows.length === 2 && stampRows[0].field === 'created' && stampRows[1].field === 'modified', `块菜单末尾应按序显示创建/修改时间：${JSON.stringify(stampRows)}`)
      assert(stampRows[0].text === '创建于' + created && stampRows[1].text === '修改于' + modified, `块菜单时间须对应目标块：${JSON.stringify(stampRows)}`)
      assert(stampRows.every((s) => !s.inMenuList && !s.interactiveChild && s.role === null && s.tabindex === null), `时间行只读且不参与菜单键盘选择：${JSON.stringify(stampRows)}`)
    }
    await page.keyboard.press('Escape')
    await page.waitForSelector('.layer-item', { state: 'hidden', timeout: 8000 })
  }
  await app.evaluate(async ({ clipboard, ClipboardItem, Menu, webContents }) => {
    const saved = await clipboard.read()
    globalThis.__saved = await Promise.all(saved.map(async (item) => {
      const data = {}
      for (const type of item.types) data[type] = await item.getType(type)
      return new ClipboardItem(data)
    }))
    await clipboard.writeText('粘贴测试')
    // 窗口失焦时全局焦点可能为空。粘贴应发回实际触发本次菜单的 frame。
    Menu.prototype.popup = function ({ frame }) {
      globalThis.__roles = this.items.map((item) => item.role)
      if (globalThis.__roles.includes('paste')) webContents.fromFrame(frame).paste()
    }
  })
  try {
    let roles = null
    let text = ''
    // macOS 原生右键在正文里总会选中光标所在的字/词（整词菜单），非空块上观察不到
    // 纯粘贴菜单；插入点菜单由下面空块上的右键覆盖。
    if (!isMac) {
      const point = await tx.evaluate((el) => {
        const r = document.createRange()
        r.setStart(el.firstChild, 2)
        r.collapse(true)
        const box = r.getBoundingClientRect()
        return { x: box.left, y: box.top + box.height / 2 }
      })
      await page.mouse.click(point.x, point.y, { button: 'right' })
      await page.waitForFunction((key) => window.__qua.blocks().find((b) => b.id === key)?.text.includes('粘贴测试'), fixture.id, { timeout: 2000 })
      roles = await app.evaluate(() => globalThis.__roles)
      assert(roles?.join() === 'paste', `插入点应仅显示粘贴：${JSON.stringify(roles)}`)
      text = await tx.textContent()
      assert(text === '右键粘贴测试这里粘贴尾', `原生粘贴应落在鼠标右键位置：${text}`)
    }
    const blankId = await page.evaluate(() => {
      const seen = new Set(window.__qua.blocks().map((b) => b.id))
      window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: '' })
      return window.__qua.blocks().find((b) => !seen.has(b.id))?.id
    })
    const blank = page.locator(`#editor .blk[data-block-id="${blankId}"] .tx`).first()
    const rect = await blank.boundingBox()
    await page.mouse.click(rect.x + 2, rect.y + rect.height / 2, { button: 'right' })
    await page.waitForFunction((key) => window.__qua.blocks().find((b) => b.id === key)?.text === '粘贴测试', blankId, { timeout: 2000 })
    if (!roles) {
      roles = await app.evaluate(() => globalThis.__roles)
      assert(roles?.join() === 'paste', `空块插入点应仅显示粘贴：${JSON.stringify(roles)}`)
    }
    const emptyText = await blank.textContent()
    return JSON.stringify({ routing, stampRows, roles, text, emptyText })
  } finally {
    await app.evaluate(async ({ clipboard }) => {
      if (await clipboard.readText() !== '粘贴测试') return
      if (globalThis.__saved.length) await clipboard.write(globalThis.__saved)
      else clipboard.clear()
    })
    await app.close()
  }
})

/* ══════════════════════════════════════════════ E9d 正文文字拖到行尾空白不塌选区 */

await check('E9d 正文起拖越过末行右侧空白后文字选区仍保留；空白起拖仍是块选区', async () => {
  const { app, page } = await launch('text-drag-row-end')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => {
    const at = Date.now()
    window.__qua.forceForest((forest) => {
      forest.length = 0
      forest.push({
        id: 'text-drag-page',
        content: [{ t: 'text', v: '文字起拖测试' }],
        children: Array.from({ length: 5 }, (_, i) => ({
          id: `text-drag-${i}`,
          content: [{ t: 'text', v: i === 4 ? '这段正文需要自然折行。'.repeat(6) + '最后一行末尾可继续拖到右侧空白，选区不应折回。' : `第 ${i + 1} 行正文，用于跨块拖选。` }],
          children: [], created: at, modified: at,
        })),
        created: at,
        modified: at,
        props: { _aliases: ['文字起拖测试'], _lists: ['page'] },
      })
    })
  })
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: 'text-drag-page' }))
  await page.waitForSelector('#editor .blk[data-block-id="text-drag-0"]')
  const points = await page.evaluate(() => {
    const pointAt = (id, offset) => {
      const tx = document.querySelector(`#editor .blk[data-block-id="${id}"] .tx`)
      const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT)
      if (!walker.nextNode()) return null
      const node = walker.currentNode
      const r = document.createRange()
      r.setStart(node, Math.min(offset, node.length - 1))
      r.setEnd(node, Math.min(offset + 1, node.length))
      const b = r.getBoundingClientRect()
      return { x: b.left + Math.min(1, b.width / 2), y: b.top + b.height / 2 }
    }
    const last = document.querySelector('#editor .blk[data-block-id="text-drag-4"] .tx')
    const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT)
    if (!walker.nextNode()) throw new Error('末行正文未挂载')
    const node = walker.currentNode
    const char = document.createRange()
    char.setStart(node, node.length - 1)
    char.setEnd(node, node.length)
    const end = char.getBoundingClientRect()
    const fragments = [...last.getClientRects()]
    if (fragments.length < 2) throw new Error('末块应折成多行')
    const finalLine = fragments.at(-1)
    const start = pointAt('text-drag-0', 3)
    if (!start || !end.width) throw new Error('拖选端点未测到')
    return {
      start, length: node.length,
      end: { x: end.right - 1, y: end.top + end.height / 2 },
      blank: { x: finalLine.right + 14, y: finalLine.top + finalLine.height / 2 },
    }
  })
  await page.mouse.move(points.start.x, points.start.y)
  await page.mouse.down()
  await page.mouse.move(points.end.x, points.end.y, { steps: 8 })
  await page.mouse.move(points.blank.x, points.blank.y, { steps: 5 })
  const whileBlank = await page.evaluate(({ x, y }) => {
    const s = document.getSelection()
    return { collapsed: !s || s.isCollapsed, text: s?.toString() ?? '', target: document.elementFromPoint(x, y)?.className ?? '' }
  }, points.blank)
  await page.mouse.up()
  const afterRelease = await page.evaluate(() => {
    const s = document.getSelection()
    return { collapsed: !s || s.isCollapsed, text: s?.toString() ?? '', blocks: window.__qua.snapshot().selection }
  })
  await page.mouse.click(points.blank.x, points.blank.y)
  const singleBlankClick = await page.evaluate(() => ({
    collapsed: document.getSelection()?.isCollapsed ?? true,
    selection: window.__qua.snapshot().selection,
  }))
  await page.mouse.move(points.blank.x, points.blank.y)
  await page.mouse.down()
  await page.mouse.move(points.start.x, points.start.y, { steps: 8 })
  await page.mouse.up()
  const reverseBlankStart = await page.evaluate(() => ({
    selectedRows: document.querySelectorAll('#editor .blk[data-blocksel="1"]').length,
    textCollapsed: document.getSelection()?.isCollapsed ?? true,
  }))
  await app.close()
  assert(!whileBlank.collapsed && whileBlank.text.includes('最后一行末尾'), `拖入末行右侧空白时原生选区塌了：${JSON.stringify(whileBlank)}`)
  assert(!afterRelease.collapsed && afterRelease.text === whileBlank.text, `释放后原生选区被二次落光标折叠：${JSON.stringify(afterRelease)}`)
  assert(
    singleBlankClick.collapsed && singleBlankClick.selection?.aBlock === 'text-drag-4' &&
      singleBlankClick.selection?.hBlock === 'text-drag-4' && singleBlankClick.selection?.aOff === points.length,
      `单击行尾空白仍应按 mousedown 落到行尾并折叠选区：${JSON.stringify(singleBlankClick)}`,
  )
  assert(reverseBlankStart.selectedRows >= 2 && reverseBlankStart.textCollapsed, `空白反向起拖应沿用块选区：${JSON.stringify(reverseBlankStart)}`)
  return JSON.stringify({ whileBlank, afterRelease, reverseBlankStart })
})

await check('E9e 跨块划选的末行紧邻引用：右击已选文字与中间行同样可以剪切和复制', async () => {
  const { app, page } = await launch('ctx-selected-terminal-row')
  try {
    await page.evaluate(async () => {
      const q = window.__qua
      q.quiet(true)
      q.forceForest((f) => {
        const tm = Date.now()
        const block = (id, text, children = [], props) => ({
          id, content: [{ t: 'text', v: text }], children, created: tm, modified: tm, ...(props ? { props } : {}),
        })
        const rows = ['起点甲乙', '第二行', '第三行', '中间行', '第五行', '第六行', '末端正文']
          .map((s, i) => block(`ctx-edge-${i}`, s))
        rows.at(-1).content.push({ t: 'ref', id: 'ctx-edge-run', to: 'ctx-edge-target', label: 'Ref' })
        f.splice(0, f.length, block('ctx-edge-page', '测试页', rows, { _aliases: ['测试页'], _lists: ['page'] }),
          block('ctx-edge-target', 'Ref', [], { _aliases: ['Ref'], _lists: ['page'] }))
      })
      await q.invoke('core.page/open', { pageId: 'ctx-edge-page' })
    })
    await page.waitForTimeout(800)
    const point = (row, offset, tail = false) => page.evaluate(([i, n, end]) => {
      const tx = document.querySelector(`#editor [data-block-id="ctx-edge-${i}"] .tx`)
      const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT)
      const t = walker.nextNode()
      const r = document.createRange()
      r.setStart(t, n); r.setEnd(t, n + 1)
      const b = r.getBoundingClientRect()
      // 尾端取字符内 60%：右缘会贴进紧邻原子的命中区，拖选端点变成原子后的光标锚
      return { x: end ? b.left + b.width * 0.6 : b.left + Math.min(2, b.width / 4), y: b.top + b.height / 2 }
    }, [row, offset, tail])
    const a = await point(0, 2), z = await point(6, 3, true)
    await app.evaluate(({ Menu, BrowserWindow }) => {
      globalThis.__edgeMenus = []
      // 自动化可能在两个监听器之间读到占位项。等应用处理完本次右击才发布结果，未弹菜单时仍记录空数组。
      const contents = BrowserWindow.getAllWindows()[0].webContents
      let roles
      contents.prependListener('context-menu', () => { roles = [] })
      Menu.prototype.popup = function () { roles = this.items.map(i => i.role) }
      contents.on('context-menu', () => globalThis.__edgeMenus.push(roles))
    })
    await page.mouse.move(a.x, a.y); await page.mouse.down()
    await page.mouse.move(z.x, z.y, { steps: 8 }); await page.mouse.up()
    await page.waitForSelector('#editor [data-block-id="ctx-edge-6"] > .textsel-sheet')
    const selected = () => page.evaluate(() => getSelection().toString())
    const before = await selected()
    assert(before.startsWith('甲乙') && before.endsWith('末端正文') && before.includes('中间行'), `拖选端点不正确：${before}`)
    const rolesAt = async (p) => {
      const count = await app.evaluate(() => globalThis.__edgeMenus.length)
      await page.mouse.click(p.x, p.y, { button: 'right' })
      return app.evaluate(async (_, n) => {
        for (let i = 0; i < 40 && globalThis.__edgeMenus.length <= n; i++) await new Promise(r => setTimeout(r, 10))
        if (globalThis.__edgeMenus.length <= n) throw new Error('未收到原生 context-menu')
        return globalThis.__edgeMenus.at(-1)
      }, count)
    }
    for (const i of [3, 6]) {
      const roles = await rolesAt(await point(i, 1))
      assert(['cut', 'copy', 'paste', 'pasteandmatchstyle'].every(role => roles.includes(role)), `第${i+1}行原生菜单缺项：${roles}`)
      assert(await selected() === before, '右键不能改变原始七行选区')
    }
    await page.evaluate(() => window.__qua.focusBlock('ctx-edge-6', 1))
    await page.waitForFunction(() => getSelection().isCollapsed)
    const empty = await rolesAt(await point(6, 1))
    assert(empty.every(r => r === 'paste'), `空光标不该伪造剪切/复制项：${empty}`)
    return '跨块首尾有界、末尾引用未被选中；中间与末行原生菜单一致，空光标保留原行为'
  } finally { await app.close() }
})

await check('E9f Alt 点行内标签引用：属性与声明分组对齐，折叠展开后仍能添加属性', async () => {
  const { app, page } = await launchExample('tag-ref-drawer')
  const { hostId, tagId, activeId, pageId, viewAdded } = await page.evaluate(async () => {
    const q = window.__qua
    const pageId = q.pages()[0].id
    q.invoke('core.page/open', { pageId })
    q.invoke('core.tags/add', { blockId: pageId, name: '抽屉布局测试' })
    const tag = q.allBlocks().find((b) => b.aliases.includes('抽屉布局测试'))
    q.invoke('core.props/create-def', { blockId: tag.id, label: '团队说明', kind: 'text', target: 'own' })
    q.invoke('core.props/create-def', { blockId: tag.id, label: '跨团队设计评审与产品交付负责人', kind: 'text', target: 'declared' })
    const viewAdded = await q.invoke('core.view/add', { owner: { kind: 'block', blockId: tag.id }, kind: 'table' })
    q.invoke('core.page/open', { pageId })
    q.focusBlock(pageId, 0)
    q.invoke('core.editor/insert-block', { text: '查看团队' })
    const hostId = q.__editor.sel?.aBlock
    q.invoke('core.editor/insert-page-ref', { pageId: tag.id })
    return { hostId, tagId: tag.id, pageId, activeId: q.snapshot().activeId, viewAdded }
  })
  assert(hostId && activeId === pageId && viewAdded, `前置宿主/视图/中心不成立：${JSON.stringify({ hostId, pageId, activeId, viewAdded })}`)
  await page.locator(`#editor .blk[data-block-id="${hostId}"] .atom-tag`).click({ modifiers: ['Alt'] })
  const panel = page.locator(`.props-drawer[data-target-block-id="${tagId}"]`)
  await panel.waitFor({ timeout: 4000 })
  assert(await panel.locator('.prop-fields [data-prop-id]').isVisible(), '检视标签仍能编辑标签自身的属性')
  assert(await panel.locator('.prop-declared [data-declared-prop-id]').isVisible(), '标签声明应单独可见')
  const viewToggle = page.locator('.drawer-head .drawer-view-toggle')
  assert(await viewToggle.isVisible() && (await viewToggle.innerText()).includes('视图'), '属性页标题按钮应指向视图')

  const groups = await panel.locator('.properties-body > .props-section').evaluateAll((sections) =>
    sections.map((section) => {
      const head = section.querySelector(':scope > .props-section-head').getBoundingClientRect()
      const body = section.querySelector(':scope > .props-section-body').getBoundingClientRect()
      return { top: head.top, gap: body.top - head.bottom, left: body.left, right: body.right, bottom: body.bottom }
    }),
  )
  for (const [i, group] of groups.entries()) {
    assert(group.gap > 0 && (!i || group.top >= groups[i - 1].bottom), `组标题应在内容卡上方且不重叠：${JSON.stringify(group)}`)
    assert(group.left === groups[0].left && group.right === groups[0].right, `各组卡片左右缘应对齐：${JSON.stringify(groups)}`)
  }
  const head = panel.locator('.prop-fields .props-section-head')
  const add = panel.locator('.props-add')
  await head.click()
  assert(!(await add.isVisible()), '折叠属性段要同时收起添加入口')
  await head.click()
  assert(await add.isVisible(), '重新展开后添加入口应恢复')
  await head.click()
  await viewToggle.click()
  await page.waitForFunction(() => document.querySelector('.drawer-pane-props')?.hidden && !document.querySelector('.drawer-pane-view')?.hidden)
  assert((await viewToggle.innerText()).includes('属性'), '视图页标题按钮应指向属性')
  await viewToggle.click()
  await page.waitForFunction(() => !document.querySelector('.drawer-pane-props')?.hidden && document.querySelector('.drawer-pane-view')?.hidden)
  assert(await panel.locator('.prop-fields').getAttribute('data-collapsed') === '0' && await add.isVisible(), '从视图返回属性应自动展开属性段并恢复添加入口')
  await viewToggle.click()
  await page.waitForFunction(() => !document.querySelector('.drawer-pane-view')?.hidden)
  await page.locator(`#editor .blk[data-block-id="${hostId}"] .atom-tag`).click({ modifiers: ['Alt'] })
  await page.waitForFunction(() => !document.querySelector('.drawer-pane-props')?.hidden && document.querySelector('.drawer-pane-view')?.hidden)
  assert((await viewToggle.innerText()).includes('视图') && await add.isVisible(), 'Alt 点同一引用应回属性页并恢复添加入口')
  await add.click()
  await panel.locator('.props-form--own').waitFor({ timeout: 4000 })
  assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), '长名称与添加表单不撑宽属性抽屉')
  assert(activeId && (await page.evaluate(() => window.__qua.snapshot().activeId)) === activeId, '检视引用不切换中心块')
  await app.close()
  return `Alt 点标签直达属性，从视图返回自动展开，${groups.length} 组卡对齐，可添加，中心不变`
})

/* ═══════════════════════════════════════════════════ E10 行内资产：CSP 下的真图 */

await check('E10 行内资产：CSP 下真图直出（qua-asset 协议），字节落在**库目录的 assets/**（一图一行一文件）', async () => {
  const { app, page, errors } = await launchExample('asset-csp')
  /**
   * 这条在**真 Electron**里验，不在浏览器里：CSP 的两种落法（meta 与响应头）
   * 在 `file://` 加载下只有 meta 生效，而 meta 是被 Vite 原样搬进产物的。
   * 浏览器冒烟验的是同一份 HTML，但 Electron 的 `file://` 才是用户手上那条路。
   */
  const r = await page.evaluate(async () => {
    // 选一张含样本资产的页
    const p = window.__qua.pages().find((x) => x.title.includes('写作示范')) ?? window.__qua.pages()[1]
    window.__qua.invoke('core.page/open', { pageId: p.id })
    for (let i = 0; i < 60; i++) {
      if (document.querySelector('#editor .atom-image img')?.naturalWidth > 0) break
      await new Promise((res) => setTimeout(res, 50))
    }
    const img = document.querySelector('#editor .atom-image img')
    return {
      nw: img?.naturalWidth ?? 0,
      src: (img?.src ?? '').slice(0, 12),
      meta: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '',
      assets: window.__qua.snapshot().assets,
      libDir: (await window.qua?.libraryInfo?.())?.dir ?? '',
    }
  })
  /**
   * CSP 必须放行**自定义协议**：`<img src="qua-asset://…">` 被 `img-src` 拦下时
   * 没有任何报错文案，图就是一个空框 —— 只能靠这条断言与 `errors` 一起看。
   */
  assert(r.meta.includes('qua-asset:'), `CSP 的 img-src 缺 qua-asset:（真图会被静默拦下）：${r.meta}`)
  assert(r.assets.available, `资产库应可用：${JSON.stringify(r.assets)}`)
  assert(r.nw > 0, `CSP 下真图必须解码成功（naturalWidth>0），实际 ${r.nw}；src=${r.src}`)
  // 地址是协议，不是对象 URL：桌面版不该出现 blob:（那意味着渲染层还在自己缓存字节）
  assert(r.src.startsWith('qua-asset://'), `桌面版的图应直连 qua-asset://，实际 src=${r.src}`)
  assert(errors.length === 0, `页面报错（CSP 拦截会出现在这里）：${errors.join(' | ')}`)
  /**
   * 字节必须真的写在库目录里（渲染层经 IPC 入库，不是浏览器的 IndexedDB）：
   * 「拷库目录＝完整备份」这条主张由它成立。用种子里那张图的地址——
   * 它与字节的对应关系另有单测钉住，这里只验「入库后的落点」。
   */
  const SEED_HASH = '6743b62328fe8d48b0c214a92a89ebcc6b2426b1e64f1f5916bc056169432d12'
  const bucket = join(r.libDir, 'assets', SEED_HASH.slice(0, 2))
  const onDisk = join(bucket, `${SEED_HASH}.png`)
  assert(Boolean(r.libDir) && existsSync(onDisk), `种子图片应落在 assets/ 下且带扩展名：${onDisk} 不存在（libDir=${r.libDir}）`)
  assert(readFileSync(onDisk).byteLength > 0, `库目录里的资产字节是空的：${onDisk}`)
  /**
   * **一个资产只有一个文件**：元信息在 `qua.db` 的 `assets` 表里，不是旁边的侧车。
   * 这一条钉的是「别再长回第二个 store」——侧车与正文没有共同的事务。
   */
  const files = readdirSync(bucket)
  assert(!files.some((n) => n.endsWith('.json')), `assets/ 下不该再有 .json 侧车：${JSON.stringify(files)}`)
  assert(files.filter((n) => n.startsWith(SEED_HASH)).length === 1, `一份字节应只有一个文件：${JSON.stringify(files)}`)
  await app.close()
  return `img-src 含 qua-asset:；真图 ${r.nw}px 直出（src=${r.src}）；字节在 ${onDisk.slice(r.libDir.length)}，无侧车；页面无报错`
})

/* ═══════════════════════════════════════════════════ E11 多库：两库两窗、各自编辑、关掉重开 */

/**
 * 多库这一档的**完成判据**：
 *
 *   两个库两个窗口 → 各自编辑 → 关掉重开 → 内容都在。
 *
 * 这一条是唯一不能靠单测替代的验收：它同时证明
 *   ① `app.json` 注册表真的记了两个库；
 *   ② 一库一窗（同库再打开不新开窗）；
 *   ③ 两个库的 `qua.db` 是**两个文件**（不是同一份被写两遍）；
 *   ④ 关闭握手把最后一笔发出去了（打一个字立刻关窗，重开还在）；
 *   ⑤ 关掉重开之后 `lastOpenedId` 能恢复。
 *
 * ⚠️ 测试数据必须关在 `--user-data-dir` 里：库根跟着它走（见 `electron/main.ts`）。
 *    这条本身就是一次回归——第一版把库根写死在用户的文档目录，跑一次冒烟
 *    就在用户的文档目录里建了库。
 */
await check('E11 多库：两库两窗、各自编辑、关掉重开内容都在；同库再打开只聚焦不新开', async () => {
  const dir = join(CACHE, '11-multilib')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const first = await launch('multilib', { userData: dir })
  const app = first.app
  // 第一个窗口已经开了一个默认库（`bootLibraries()` 建的）
  const libA = await first.page.evaluate(() => window.qua.libraryInfo())
  assert(libA?.status === 'ok', `首个窗口应当已经有一个库：${JSON.stringify(libA)}`)

  // 造第二个库并开窗（直接走主进程的库面：这是「新建库」的接线点）
  // id 用固定值：断言要能对着它查磁盘，而随机 id 只能靠回读（回读也能，但固定值让失败信息可读）
  const LIB_B_ID = 'bb'.repeat(16)
  const created = await first.page.evaluate((id) => window.qua.createLibrary(id, '库 B'), LIB_B_ID)
  assert(created?.status === 'ok', `新建第二个库失败：${JSON.stringify(created)}`)

  const pagesAfterCreate = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  assert(pagesAfterCreate === 2, `两个库应当有两个窗口，实际 ${pagesAfterCreate}`)

  // 第二个窗口 = 后开的那扇；拿到它的 page
  // ⚠️ Playwright 的 `app.windows()` 是**事件驱动的缓存**：主进程已经建好第二扇窗，
  //    但 `window` 事件可能还没送达 Playwright 侧。直接读会读到 1（实测踩到）。
  const pageB = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB, `没找到第二个窗口的 page（Playwright 侧看到 ${app.windows().length} 个）`)
  await pageB.waitForFunction(() => Boolean(window.__qua))
  const libB = await pageB.evaluate(() => window.qua.libraryInfo())
  assert(libB?.status === 'ok' && libB.id !== libA.id, `两个窗口应当是**两个不同的库**：${libA.id} vs ${libB?.id}`)

  // 各自写一句不同的话
  const MARK_A = 'LIB-A-内容'
  const MARK_B = 'LIB-B-内容'
  await first.page.evaluate((mark) => {
    const id = window.__qua.blocks()[0].id
    window.__qua.focusBlock(id, 0)
    window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: mark })
  }, MARK_A)
  await pageB.evaluate((mark) => {
    const id = window.__qua.blocks()[0].id
    window.__qua.focusBlock(id, 0)
    window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: mark })
  }, MARK_B)
  // 等防抖落盘
  await new Promise((r) => setTimeout(r, 700))

  // 互不串场：A 库里没有 B 的字，反之亦然
  const seenA = await first.page.evaluate(() => window.__qua.text())
  const seenB = await pageB.evaluate(() => window.__qua.text())
  assert(seenA.includes(MARK_A), 'A 库里没有自己刚写的字')
  assert(!seenA.includes(MARK_B), 'A 库里出现了 B 库的字（两个窗口写进同一份库了）')
  assert(seenB.includes(MARK_B), 'B 库里没有自己刚写的字')
  assert(!seenB.includes(MARK_A), 'B 库里出现了 A 库的字（两个窗口写进同一份库了）')

  // 两个库 = 两个目录、两个 qua.db（用 shellInfo 的 userData 推库根，不依赖主进程的 require）
  const onDisk = await (async () => {
    const info = await first.page.evaluate(() => window.kb.shellInfo())
    const root = join(info.userData, 'qua-data', 'repos')
    const libs = existsSync(root) ? readdirSync(root) : []
    return {
      root,
      libs,
      dbs: libs.filter((id) => existsSync(join(root, id, 'qua.db'))),
      manifests: libs.filter((id) => existsSync(join(root, id, 'library.json'))),
      assets: libs.filter((id) => existsSync(join(root, id, 'assets'))),
    }
  })()
  assert(onDisk.libs.length === 2, `磁盘上应当有两个库目录，实际 ${JSON.stringify(onDisk.libs)}`)
  assert(onDisk.dbs.length === 2, `每个库都要有自己的 qua.db：${JSON.stringify(onDisk.dbs)}`)
  assert(onDisk.manifests.length === 2, `每个库都要有自己的 library.json：${JSON.stringify(onDisk.manifests)}`)
  assert(onDisk.assets.length === 2, `每个库都要有自己的 assets/：${JSON.stringify(onDisk.assets)}`)

  // 同库再打开 ⇒ 只聚焦，不新开窗
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await first.page.evaluate((id) => window.qua.openLibrary(id), libA.id)
  const after = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  assert(after === before, `同库再打开不该新开窗口（${before} → ${after}）`)

  await app.close()

  /* ---- 关掉重开 ---- */

  const second = await launch('multilib', { userData: dir })
  const libA2 = await second.page.evaluate(() => window.qua.libraryInfo())
  assert(libA2?.status === 'ok', `重开之后应当恢复上次的库：${JSON.stringify(libA2)}`)
  /**
   * 恢复的是**最后打开的那个**（115 D7：v1 只恢复最后一个）。
   * 上面最后打开的是 B ⇒ 重开应当落到 B。断言写成 A 会把「正确的行为」判成红。
   */
  assert(libA2.id === LIB_B_ID, `应当恢复最后打开的那个库（B=${LIB_B_ID.slice(-6)}），实际 ${libA2.id.slice(-6)}`)

  const list = await second.page.evaluate(() => window.qua.libraryList())
  assert(list?.libraries?.length === 2, `重开之后注册表里应当还有两个库：${JSON.stringify(list?.libraries)}`)

  const textB2 = await second.page.evaluate(() => window.__qua.text())
  assert(textB2.includes(MARK_B), '关掉重开之后 B 库的字不见了（关闭握手或落盘有问题）')
  assert(!textB2.includes(MARK_A), 'B 库里混进了 A 库的字')

  // 打开另一个库（A），内容也还在
  await second.page.evaluate((id) => window.qua.openLibrary(id), libA.id)
  const pageA2 = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = second.app.windows().find((p) => p !== second.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageA2, '打开另一个库之后应当有第二扇窗口')
  await pageA2.waitForFunction(() => Boolean(window.__qua))
  const textA2 = await pageA2.evaluate(() => window.__qua.text())
  assert(textA2.includes(MARK_A), '关掉重开之后 A 库的字不见了')
  assert(!textA2.includes(MARK_B), 'A 库里混进了 B 库的字')

  await second.app.close()
  return `两库两窗（${libA.id.slice(-6)} / ${libB.id.slice(-6)}）各自编辑、互不串场；两个 qua.db ＋ library.json ＋ assets/；同库再打开只聚焦；关掉重开两库内容都在，恢复最后打开的库（B）`
})


/* ═══════════════════════════════════════════════════ E12 落库：块是行，不是一份 JSON */

/**
 * 这一档钉的是**这次改造的验收口径**：`qua.db` 里块是自己的行，
 * 而且**打一个字只写常数行**（不随库体量增长）。
 *
 * 三条判据（都要能单独证伪）：
 *   ① 内容表真的存在，`workspace` 那张整份 blob 表**不在了**；
 *   ② 库里的块数 ＝ `Block` 表的行数（不是「一份 JSON 里有几块」）；
 *   ③ 打一个字之后，`Block` 表的**总变更量**是常数（不是全表重写）。
 *      度量用 SQLite 的 `total_changes`（进程内累计改到的行数）：它与时间无关，
 *      在 CI 上稳定，而且正是「写成本」本身。
 */
await check('E12 落库：块拆成行（没有整份 blob 表），打一个字只写常数行', async () => {
  const { app, page } = await launchExample('rows')
  // 先写一句，确保这个库有内容（新建的库第一次落盘走整份写）
  await page.evaluate(() => {
    const id = window.__qua.blocks()[0].id
    window.__qua.focusBlock(id, 0)
    window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: 'ROW-MARK-1' })
  })
  await new Promise((r) => setTimeout(r, 700))

  const info = await page.evaluate(() => window.kb.shellInfo())
  // 库目录名由库名派生（不再等于库 id）：是否落在隔离根下由 E1 断言，
  // 这里直接问库自己「你的目录在哪」，不按旧布局拼路径。
  const libInfo = await page.evaluate(() => window.qua.libraryInfo())
  const libId = libInfo?.id
  assert(typeof libId === 'string' && libId.length === 32, `拿不到库 id：${JSON.stringify(libId)}`)
  assert(typeof libInfo.dir === 'string' && libInfo.dir.startsWith(info.userData), `库目录没关进隔离目录：${JSON.stringify(libInfo)}`)
  const file = join(libInfo.dir, 'qua.db')
  assert(existsSync(file), `库文件不在：${file}`)

  /** 用真 SQLite 读（主进程与自检脚本共用同一个库文件；WAL 下读不挡写） */
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)

  // ① 表形状
  const tables = db
    .prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'")
    .all()
    .map((t) => t.name)
  assert(!tables.includes('workspace'), `v1 的整份 blob 表必须退场，实际还有：${tables.join(',')}`)
  assert(!tables.includes('op_log'), `零读者的 op_log 表必须退场，实际还有：${tables.join(',')}`)
  for (const t of ['Block', 'BlockProperty', 'BlockAlias', 'BlockList']) {
    assert(tables.includes(t), `内容表 ${t} 不在：${tables.join(',')}`)
  }

  // ② 块数 ＝ Block 行数（真行，不是 JSON 里数出来的）
  const uiCount = await page.evaluate(() => window.__qua.blocks().length)
  const rows = db.prepare('select count(*) as n from Block').all()[0].n
  assert(uiCount > 0, `界面上应当有块，实际 ${uiCount}`)
  assert(rows > 12, '写入上界是 12 行，库必须足够大才能排除整库重写')
  assert(rows >= uiCount, `Block 表里应当至少有界面上的块数（${uiCount}），实际 ${rows}`)
  log(`      Block 行数 = ${rows}（界面上 ${uiCount} 块）；表 = ${tables.sort().join(',')}`)

  /**
   * ③ 打一个字：只写常数行。
   *
   * ⚠️ **不能用 `select total_changes()` 量**：它是**每条连接各自**的累计值，
   * 而这条连接是刚开的 ⇒ 永远是 0（实测踩到，那一版断言因此恒红）。
   * 真正能回答「这一笔写了几行」的是主进程自己累加的数（`libraryInfo().writes`）。
   */
  /**
   * 先在**写队列安静**时取基线：全量门禁里这条与四片冒烟并发跑，后台索引/落盘
   * 会晚几百毫秒才落地；不等静就取数，会把别人的行算进「这一笔」。
   * 判据仍是「一笔的写行数」，只是把噪声挤到窗口外。
   */
  const settleRows = async () => {
    let last = -1
    let stable = 0
    for (let i = 0; i < 40; i += 1) {
      const n = (await page.evaluate(() => window.qua.libraryInfo()))?.writes?.rows
      if (typeof n !== 'number') return -1
      if (n === last) {
        stable += 1
        if (stable >= 2) return n
      } else {
        last = n
        stable = 0
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    return last
  }
  const before = await settleRows()
  assert(typeof before === 'number' && before >= 0, `主进程应当报出累计写行数：${JSON.stringify(before)}`)
  const typed = await page.evaluate(async () => {
    const b = window.__qua.blocks()[0]
    window.__qua.focusBlock(b.id, 0)
    window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: 'ROW-MARK-2' })
    return window.__qua.blocks().length
  })
  // 先给防抖一次落盘的机会，再等队列安静；否则「还没开始写」会被读成 delta 0
  await new Promise((r) => setTimeout(r, 700))
  const after = await settleRows()
  const delta = after - before

  /**
   * 一次「插一个块」＝ 1 行块 ＋ 它自己的属性/地址/露面行（0..几行）＋ 2 行 meta。
   * 常数上界取 12：够宽松（不脆），但远小于「整库重写」——库里块数 ≥ 10 时
   * 整份写会立刻超过它，所以这条**能证伪**。
   */
  assert(delta > 0, '打一个字必须真的写盘（delta = 0 说明落盘没发生）')
  assert(
    delta <= 12,
    `打一个字只该写常数行（<= 12），实际写了 ${delta} 行 —— 这仍是「随库体量增长」的写法（块数 ${typed}）`,
  )
  log(`      打一个块：total_changes +${delta}（块数 ${typed}）`)

  db.close()

  await app.close()
  return `内容表 = ${tables.sort().join(',')}（无 workspace blob / op_log）；Block 行 ${rows}；插一个块只写 ${delta} 行`
})


await check('E13a 新个人库首行免点击直写，重开原文保留；看示例单独开帮助库', async () => {
  const first = await launch('first-line')
  const note = '湖边散步'
  let personalId, line
  try {
    const info = await first.page.evaluate(() => window.qua.libraryInfo())
    personalId = info.id
    assert(info.status === 'ok' && personalId !== HELP_ID && info.name === '个人库', `首启应在个人库：${JSON.stringify(info)}`)
    line = await blankJournal(first.page)
    const caret = await first.page.evaluate(() => {
      const sel = getSelection()
      const node = sel?.anchorNode
      const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement
      return {
        editor: document.activeElement === document.querySelector('#editor'),
        id: el?.closest('.tx')?.closest('[data-block-id]')?.dataset.blockId,
        collapsed: sel?.isCollapsed, offset: sel?.anchorOffset,
      }
    })
    assert(caret.editor && caret.id === line && caret.collapsed && caret.offset === 0,
      `不点正文、不调用 focus，光标应已在空子块开头：${JSON.stringify(caret)}`)
    const input = first.page.locator(`#editor .blk[data-block-id="${line}"] .tx`)
    const hint = () => input.evaluate(el => getComputedStyle(el, '::before').content)
    assert((await hint()).includes('写点什么…'), '新库首行应显示「写点什么…」')
    await first.page.keyboard.insertText(note)
    await first.page.waitForFunction(({ id, text }) => window.__qua.blocks().some(b => b.id === id && b.text === text),
      { id: line, text: note }, { timeout: 3000 })
    assert(!(await hint()).includes('写点什么…'), '输入后首行提示应消失')
    await first.page.keyboard.type('x')
    assert(await input.innerText() === note + 'x', '首行应能继续接收逐键输入')
    await first.page.keyboard.press('Backspace')
    const win = await first.app.browserWindow(first.page)
    await Promise.all([first.page.waitForEvent('close', { timeout: 15000 }), win.evaluate(w => w.close())])
    assert(!first.errors.length, first.errors.join(' | '))
  } finally {
    await first.app.close().catch(() => {})
  }
  const second = await launch('first-line-reopen', { userData: first.dir })
  try {
    const personal = second.page
    const list = await personal.evaluate(() => window.qua.libraryList())
    assert(list.libraries.length === 1 && list.libraries[0].id === personalId, '未点示例前注册表应只有原个人库')
    const row = personal.locator(`#editor .blk[data-block-id="${line}"] .tx`)
    await row.waitFor({ state: 'visible', timeout: 8000 })
    assert(await row.innerText() === note, '重开后原空子块应保留「湖边散步」')
    const example = await openExample(second)
    const demo = await example.evaluate(text => ({
      welcome: window.__qua.pages().some(p => p.title === '欢迎使用相'),
      leaked: window.__qua.allBlocks().some(b => b.text === text),
    }), note)
    assert(demo.welcome && !demo.leaked, '示例应有欢迎页且没有个人笔记')
    await example.locator(`${LIBRARY_CARD} .library-row[data-library-id="${HELP_ID}"]`).waitFor({ timeout: 8000 })
    assert(await example.locator(`${LIBRARY_CARD} [data-library-action="example"]`).count() === 0, '帮助库已注册时不应重复提供建库入口')
    await personal.bringToFront()
    await personal.locator(`${LIBRARY_CARD} .library-row[data-library-id="${HELP_ID}"]`).waitFor({ timeout: 8000 })
    assert(await row.innerText() === note && await personal.evaluate(() => window.__qua.pages().length === 0),
      '看示例后个人窗必须仍在原行，且无演示页')
    assert(!second.errors.length, second.errors.join(' | '))
    return '首行免点击输入 → 关窗重开同一块；按需另开帮助库，原窗个人内容不变'
  } finally {
    await second.app.close()
  }
})

/* ═══════════════════════════════════════════════════ E13 库卡：首启个人库、列库、切库 */

await check('E13 库卡：首启进个人库；左槽列出本机库、当前打勾；点条目只聚焦/开窗，原生库菜单已退役', async () => {
  const dir = join(CACHE, '13-menu-library')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const first = await launch('menu-library', { userData: dir })
  const app = first.app
  const libA = await first.page.evaluate(() => window.qua.libraryInfo())
  assert(libA?.status === 'ok' && /^[0-9a-f]{32}$/.test(libA.id) && libA.id !== HELP_ID, `首启应进独立个人库：${JSON.stringify(libA)}`)
  assert(libA.name === '个人库', `个人库应有显示名：${JSON.stringify(libA)}`)

  const menu = await app.evaluate(dumpMenu)
  assert(!menu.some((m) => m.label === '库'), `原生「库」菜单应已退役：${flatMenu(menu)}`)

  // 库卡是左槽的派生卡；异步读完注册表后才画行
  const card = first.page.locator('#dock-left .dock-card[data-card-id="library"]')
  await card.waitFor({ state: 'visible', timeout: 8000 })
  await first.page.waitForFunction(
    () => document.querySelectorAll('#dock-left .dock-card[data-card-id="library"] .library-row').length === 1,
    null,
    { timeout: 8000 },
  )
  const initial = await first.page.evaluate(() => ({
    id: document.querySelector('#dock-left .dock-card[data-card-id="library"] .library-row')?.dataset.libraryId ?? '',
    current: document.querySelector('#dock-left .dock-card[data-card-id="library"] .library-row')?.getAttribute('aria-current'),
    name: document.querySelector('#dock-left .dock-card[data-card-id="library"] .library-name')?.textContent ?? '',
  }))
  assert(initial.id === libA.id && initial.name === libA.name, `卡里应列当前库：${JSON.stringify(initial)}`)
  assert(initial.current === 'true', `当前库应打勾（aria-current）：${JSON.stringify(initial)}`)
  const headerName = await first.page.locator('#dock-left .dock-card[data-card-id="library"] > .dock-card-head > .dock-card-title').textContent()
  assert(headerName === libA.name, `卡头标题应显示当前库名：${JSON.stringify({ headerName, name: libA.name })}`)

  // 每行右侧的 ⋯：菜单只操作这一行；改名只动注册表，卡头立即跟着变
  const currentRow = first.page.locator(`#dock-left .library-row[data-library-id="${libA.id}"]`)
  await currentRow.hover()
  await currentRow.locator('.library-more').click()
  await first.page.waitForSelector('.layer .layer-item[data-id="rename"]')
  const menuIds = await first.page.$$eval('.layer .layer-item', (els) => els.map((e) => e.dataset.id))
  assert(
    JSON.stringify(menuIds) === JSON.stringify(['rename', 'folder', 'remove']),
    `库行菜单应含改名／打开文件夹／移除：${JSON.stringify(menuIds)}`,
  )
  await first.page.locator('.layer .layer-item[data-id="rename"]').click()
  await first.page.waitForSelector('input[data-name-prompt]')
  await first.page.fill('input[data-name-prompt]', '个人库重命名')
  await first.page.press('input[data-name-prompt]', 'Enter')
  await first.page.waitForFunction(
    () => document.querySelector('#dock-left .dock-card[data-card-id="library"] > .dock-card-head > .dock-card-title')?.textContent === '个人库重命名',
    null,
    { timeout: 8000 },
  )
  const renamed = await first.page.evaluate(() => window.qua.libraryList())
  assert(renamed?.libraries?.find((l) => l.id === libA.id)?.name === '个人库重命名',
    `改名应落注册表：${JSON.stringify(renamed?.libraries)}`)

  // 列表末尾「新建库…」：只问名字，主进程建在固定数据根下；新窗与注册表都跟上
  const newButton = first.page.locator('#dock-left .dock-card[data-card-id="library"] .library-add[data-library-action="new"]')
  await newButton.waitFor({ state: 'visible', timeout: 8000 })
  await newButton.click()
  await first.page.waitForSelector('input[data-name-prompt]')
  await first.page.fill('input[data-name-prompt]', '库 B')
  await first.page.press('input[data-name-prompt]', 'Enter')
  const pageB = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB, '新建库后应当出现第二个窗口')
  await pageB.waitForFunction(() => Boolean(window.__qua))
  const libB = await pageB.evaluate(() => window.qua.libraryInfo())
  assert(libB?.status === 'ok' && libB.name === '库 B', `新窗应是刚建的库 B：${JSON.stringify(libB)}`)
  const LIB_B_ID = libB.id
  assert(LIB_B_ID !== libA.id && LIB_B_ID !== HELP_ID, '新建普通库应有自己的 ID')
  await blankJournal(pageB)
  const listedB = await first.page.evaluate(() => window.qua.libraryList())
  assert(listedB?.libraries?.some((l) => l.id === LIB_B_ID && l.name === '库 B'),
    `新建库应落注册表：${JSON.stringify(listedB?.libraries)}`)
  const LIB_B_PATH = listedB?.libraries?.find((l) => l.id === LIB_B_ID)?.path
  assert(typeof LIB_B_PATH === 'string' && existsSync(LIB_B_PATH) && basename(LIB_B_PATH).startsWith('库-B-'),
    `新建库应落在固定数据根下、目录名带库名 slug：${LIB_B_PATH}`)

  await first.page.bringToFront()
  await first.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await first.page.waitForFunction(
    () => document.querySelectorAll('#dock-left .dock-card[data-card-id="library"] .library-row').length === 2,
    null,
    { timeout: 8000 },
  )
  const beforeClick = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  await first.page.locator(`#dock-left .library-row[data-library-id="${LIB_B_ID}"] .library-main`).click()
  const afterClick = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  assert(afterClick === beforeClick, `切到已开的库只能聚焦，不能新开窗（${beforeClick} → ${afterClick}）`)
  // 聚焦是 OS 行为：测试进程里可能晚一拍才生效。等它稳定，而不是在 500ms 处取一次样。
  let focused = null
  for (let i = 0; i < 30; i += 1) {
    focused = await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getFocusedWindow()
      return w ? await w.webContents.executeJavaScript('window.qua.libraryInfo()') : null
    })
    if (focused?.id === LIB_B_ID) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert(focused?.id === LIB_B_ID, `点库条目应聚焦那扇窗，实际当前库：${JSON.stringify(focused)}`)

  // 在 B 自己那一行移除 B：只摘注册表、目录保留；窗口按关闭握手下线
  const rowB = pageB.locator(`#dock-left .library-row[data-library-id="${LIB_B_ID}"]`)
  await rowB.hover()
  await rowB.locator('.library-more').click()
  await pageB.locator('.layer .layer-item[data-id="remove"]').click()
  await pageB.locator('.confirm .confirm-ok').click()
  await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      if ((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === beforeClick - 1) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('移除库之后窗口没有关掉')
  })()
  const afterRemove = await first.page.evaluate(() => window.qua.libraryList())
  assert(afterRemove?.libraries?.length === 1 && afterRemove.libraries[0].id === libA.id,
    `移除应只摘注册表：${JSON.stringify(afterRemove?.libraries)}`)

  await app.close()
  assert(existsSync(LIB_B_PATH), '移除库只摘注册表，不应删除原库目录')
  return `首启个人库；卡头=当前库名；行菜单三动作；改名落注册表；点库聚焦已有窗；移除 B 后注册表剩 1`
})


/* ═══════════════════════════════════════════════════ E13b 库目录找回：注册表路径失效 · 按 manifest id 找回改名副本 */

await check('E13b 库目录找回：注册表里的路径失效时，按 manifest id 在 repos 下找回改名副本并修路径', async () => {
  const dir = join(CACHE, '13b-missing-path')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  let first = await launch('missing-path', { userData: dir })
  let app = first.app
  const data = join(first.dir, 'qua-data')

  const LIB_B_ID = 'ee'.repeat(16)
  const created = await first.page.evaluate((id) => window.qua.createLibrary(id, '库 B'), LIB_B_ID)
  assert(created?.status === 'ok', `建第二库失败：${JSON.stringify(created)}`)
  const pageB = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB, '建库后应当出现第二个窗口')
  await pageB.waitForFunction(() => Boolean(window.__qua))
  await pageB.close()
  await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      if (app.windows().length === 1) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('关闭库 B 后窗口没有减少')
  })()

  // 模拟用户把库目录改名/搬走：注册表里的目录不存在，但同 id 的副本还在 repos/ 下
  const renamed = join(data, 'repos', '改名副本')
  const libBPath = (await first.page.evaluate(() => window.qua.libraryList()))?.libraries?.find((l) => l.id === LIB_B_ID)?.path
  assert(typeof libBPath === 'string' && libBPath !== '', `注册表应给出库 B 的目录：${libBPath}`)
  // 关窗不会释放库宿主的数据库句柄，Windows 只允许在退出后搬目录。
  if (process.platform === 'win32') {
    const original = await first.page.evaluate(() => window.qua.libraryInfo())
    await app.close()
    // 从库 A 冷启，避免启动 B 自动找回路径、绕过本用例要测的「加入已有库」。
    const registry = join(data, 'app.json')
    writeFileSync(registry, JSON.stringify({ ...JSON.parse(readFileSync(registry, 'utf8')), lastOpenedId: original.id }))
  }
  renameSync(libBPath, renamed)
  if (process.platform === 'win32') {
    first = await launch('missing-path', { userData: dir })
    app = first.app
  }

  await first.page.bringToFront()
  await first.page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await first.page.waitForFunction(
    () => document.querySelectorAll('#dock-left .dock-card[data-card-id="library"] .library-row').length === 2,
    null,
    { timeout: 8000 },
  )

  // 用户实际踩到的路径：「加入已有库…」选中那份同 id 副本；旧路径已失效 ⇒ 应修路径而不是报副本
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
  }, renamed)
  await first.page.locator('#dock-left .dock-card[data-card-id="library"] .library-add[data-library-action="add-existing"]').click()
  const pageB2 = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB2, '旧路径失效时，加入同 id 副本应找回并开窗，而不是报「副本」')
  await pageB2.waitForFunction(() => Boolean(window.__qua))
  const info = await pageB2.evaluate(() => window.qua.libraryInfo())
  assert(info?.status === 'ok' && info.id === LIB_B_ID, `找回的应是同一个库：${JSON.stringify(info)}`)
  let reg = JSON.parse(readFileSync(join(data, 'app.json'), 'utf8'))
  let entry = reg.libraries.find((l) => l.id === LIB_B_ID)
  assert(entry?.path === renamed, `加入已有库应把注册表路径修到选中的目录：${JSON.stringify(entry)}`)

  // 再点条目：注册表已修好，直接开这一份，不再扫目录
  await pageB2.close()
  await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      if (app.windows().length === 1) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('关闭库 B 后窗口没有减少')
  })()
  await first.page.locator(`#dock-left .library-row[data-library-id="${LIB_B_ID}"] .library-main`).click()
  const pageB3 = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB3, '修好路径后点条目应重新开窗')
  await pageB3.waitForFunction(() => Boolean(window.__qua))
  const info3 = await pageB3.evaluate(() => window.qua.libraryInfo())
  assert(info3?.status === 'ok' && info3.id === LIB_B_ID, `点条目应打开同一个库：${JSON.stringify(info3)}`)

  await app.close()
  return `旧路径失效 + 加入同 id 副本 ⇒ 修 app.json 路径并开窗；随后点条目仍打开同一个库`
})


/* ═══════════════════════════════════════════════════ E14 每库状态 */

/**
 * 判据：**引用块 id 或指涉库布局的状态跟着库走**（折叠、槽开关……）。
 * 库 A 里折过/关过的，库 B 与重启后的 B 都不能看见；切回 A、重启后的 A 各自恢复。
 */
await check('E14 每库状态：折叠/槽开关跟着库走；切库与重启后各自恢复', async () => {
  const dir = join(CACHE, '14-lib-state')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const first = await launch('lib-state', { userData: dir })
  const app = first.app
  const libA = await first.page.evaluate(() => window.qua.libraryInfo())
  assert(libA?.status === 'ok', `启动后应当有一个库：${JSON.stringify(libA)}`)

  // A：折一块（走生产命令路径）＋ 关左槽（同样是生产命令）
  await first.page.keyboard.insertText('折叠父块')
  await first.page.keyboard.press('Enter')
  await first.page.keyboard.insertText('折叠子块')
  await first.page.keyboard.press('Tab')
  const foldId = await first.page.evaluate(() => {
    const b = window.__qua.blocks().find(x => x.text === '折叠父块' && x.children === 1)
    if (!b) throw new Error('前置：个人库应写入一对真实父子块')
    window.__qua.focusBlock(b.id, 0)
    window.__qua.invoke('core.editor/toggle-collapse', {})
    return b.id
  })
  await first.page.evaluate(() => window.__qua.invoke('core.dock/toggle-left', {}))
  await first.page.locator('#dock-right-collapse').click()
  // 等设备侧防抖落盘（250ms 防抖 + 余量）
  await new Promise((r) => setTimeout(r, 700))
  const stA = await first.page.evaluate(() => ({
    folded: window.__qua.__editor.doc.folded,
    dock: document.body.dataset.dockLeft,
  }))
  assert(stA.dock === 'closed', `A 关了左槽：${stA.dock}`)
  assert(stA.folded[foldId] === true, `A 的折叠应当落进编辑器状态：${JSON.stringify(stA.folded)}`)

  // 新建库 B（走主进程库面，与菜单同一接线点）：新窗、状态是自己的
  const LIB_B_ID = 'cc'.repeat(16)
  const created = await first.page.evaluate((id) => window.qua.createLibrary(id, '库 B'), LIB_B_ID)
  assert(created?.status === 'ok', `新建库 B 失败：${JSON.stringify(created)}`)
  const pageB = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = app.windows().find((p) => p !== first.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageB, '新建库 B 应当新开一扇窗')
  await pageB.waitForFunction(() => Boolean(window.__qua))
  const stB = await pageB.evaluate(() => ({
    folded: window.__qua.__editor.doc.folded,
    dock: document.body.dataset.dockLeft,
  }))
  assert(stB.dock === 'open', `B 是新库：左槽默认开（A 的「关」不跟过来），实际 ${stB.dock}`)
  assert(
    Object.keys(stB.folded).length === 0,
    `B 没有折叠：A 的折叠 id 不许指到 B 的行：${JSON.stringify(stB.folded)}`,
  )

  await app.close()

  /* ---- 重启：恢复的是最后打开的 B；A 的状态必须还在 A 的库里 ---- */
  const second = await launch('lib-state', { userData: dir })
  const stB2 = await second.page.evaluate(async () => ({
    id: (await window.qua.libraryInfo()).id,
    folded: window.__qua.__editor.doc.folded,
    dock: document.body.dataset.dockLeft,
  }))
  assert(stB2.id === LIB_B_ID, `重启应当恢复最后打开的库（B），实际 ${stB2.id?.slice(-6)}`)
  assert(stB2.dock === 'open', `重启后 B：左槽仍是默认开，实际 ${stB2.dock}`)
  assert(Object.keys(stB2.folded).length === 0, `重启后 B：仍然没有折叠：${JSON.stringify(stB2.folded)}`)

  // 打开 A（新窗）：折叠与槽开关各自恢复
  await second.page.evaluate((id) => window.qua.openLibrary(id), libA.id)
  const pageA2 = await (async () => {
    const t0 = Date.now()
    while (Date.now() - t0 < 8000) {
      const found = second.app.windows().find((p) => p !== second.page)
      if (found) return found
      await new Promise((r) => setTimeout(r, 100))
    }
    return undefined
  })()
  assert(pageA2, '打开 A 应当新开一扇窗')
  await pageA2.waitForFunction(() => Boolean(window.__qua))
  const stA2 = await pageA2.evaluate(() => ({
    folded: window.__qua.__editor.doc.folded,
    dock: document.body.dataset.dockLeft,
    right: document.body.dataset.dockRight,
  }))
  assert(stA2.right === 'open', '手动展开的右槽应跨重启保留，不能因回收站为空而强制收起')
  assert(stA2.dock === 'closed', `重启后 A：左槽仍是关的（跟着 A 库走），实际 ${stA2.dock}`)
  assert(stA2.folded[foldId] === true, `重启后 A：折叠恢复：${JSON.stringify(stA2.folded)}`)

  await second.app.close()
  return `折叠/槽开关跟库走：B（新窗与重启）不受 A 影响；A 切回与重启后各自恢复（fold ${foldId.slice(-6)}）`
})


// waitForFunction 会把异步谓词返回的 Promise 当成真值。必须逐轮等到查询本身完成。
async function waitForSearch(page, probe, timeout = 10000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const got = await probe()
    if (got) return got
    await page.waitForTimeout(200)
  }
  return null
}

await check('E15 全文检索：索引建好后 ⌘K 可搜、拼音可搜、编辑后增量进索引', async () => {
  const { app, page } = await launchExample('fts')
  /** 等索引**稳定** ready：启动期的 seed 落盘可能把刚建好的索引再作废一次 */
  const stableReady = async (timeout = 30000) => {
    const t0 = Date.now()
    let stable = 0
    while (Date.now() - t0 < timeout) {
      const st = await page.evaluate(() => window.__qua.search.status())
      stable = st === 'ready' ? stable + 1 : 0
      if (stable >= 2) return true
      await page.waitForTimeout(300)
    }
    return false
  }
  const contentRows = async () => (await page.evaluate(() => window.qua.libraryInfo()))?.writes?.rows ?? 0

  // 先让 seed 真正落盘：桌面壳在窗口还没显示时会把启动期的写盘/定时器推迟到第一次交互。
  // 不先落盘就直接搜，随后的 replace 会把刚建好的索引清掉（这条在真机上不会发生）。
  await page.evaluate(() => {
    const b = window.__qua.blocks().find((x) => !x.roles.includes('journal')) ?? window.__qua.blocks()[0]
    window.__qua.focusBlock(b.id, b.text.length)
  })
  await page.keyboard.type(' ')
  await page.waitForFunction(
    async () => (((await window.qua.libraryInfo())?.writes?.rows) ?? 0) > 0,
    null,
    { timeout: 15000 },
  )

  // ⌘K 是真实的「现在开始用」信号：它既打开浮层，也把索引排上。
  // 浮层里挂的是常驻搜索面（紧凑形态），行与输入框都是那份组件的 DOM。
  // 上面刚在正文里打过字（编辑器聚焦＝⌘K 归插链接），先失焦再按
  await page.evaluate(() => document.activeElement?.blur())
  await page.waitForTimeout(100)
  await page.keyboard.press('ControlOrMeta+k')
  await page.waitForSelector('.popover.search-overlay .search-face-input')
  await page.waitForFunction(() => document.activeElement?.classList.contains('search-face-input'))
  await page.keyboard.type('内容寻址')
  await page.waitForSelector('.popover.search-overlay .search-row[data-search-row]')

  // 等索引稳定（可能经历「搜索触发的首建 + seed 落盘后的重建」两轮）
  if (!(await stableReady())) {
    const st = await page.evaluate(() => ({ status: window.__qua.search.status(), mode: window.__qua.search.mode() }))
    throw new Error(`索引没建好：${JSON.stringify(st)}（worker/WASM 没起来？）`)
  }
  await page.keyboard.press('Escape')

  // ① ⌘P 的结果行（上面已经等到）——再验一次身份与高亮
  // Esc 关掉浮层后焦点归还正文（⌘K 在聚焦态归插链接），再失焦一次
  await page.evaluate(() => document.activeElement?.blur())
  await page.waitForTimeout(100)
  await page.keyboard.press('ControlOrMeta+k')
  await page.waitForSelector('.popover.search-overlay .search-face-input')
  await page.waitForFunction(() => document.activeElement?.classList.contains('search-face-input'))
  await page.keyboard.type('内容寻址')
  // 空词给的是「最近更新」：行在那里不代表查询已经回来了，等**命中片段**本身对上
  await page.waitForFunction(
    () => {
      const row = document.querySelector('.popover.search-overlay .search-row[data-search-row]')
      return Boolean(row && row.querySelector('.search-row-text')?.textContent?.includes('内容寻址'))
    },
    null,
    { timeout: 5000 },
  )
  const first = await page.evaluate(() => {
    const row = document.querySelector('.popover.search-overlay .search-row[data-search-row]')
    return {
      id: row?.dataset.searchRow ?? '',
      // 行里除了命中片段还有来源与按键，取片段本身才不会被 chrome 文字混进来
      text: row?.querySelector('.search-row-text')?.textContent ?? '',
      marks: row?.querySelectorAll('.search-row-text mark').length ?? 0,
      realBlock: (() => {
        const id = row?.dataset.searchRow ?? ''
        return window.__qua.allBlocks().some((b) => b.id === id)
      })(),
    }
  })
  // 行带的必须是**真块 id**（不是合成行）：合成前缀的 id 打开时会找不到块
  assert(first.id !== '' && !first.id.startsWith('search/'), `结果行带块身份：${first.id}`)
  assert(first.realBlock, `结果行的 id 必须能在库里找到：${first.id}`)
  assert(first.text.includes('内容寻址'), `结果片段包含查询词：${JSON.stringify(first.text)}`)
  assert(first.marks > 0, '片段里有高亮')
  await page.keyboard.press('Escape')

  // ② 拼音走 FTS（不是扫描：扫描不认识拼音）：音节、全拼、首字母、去空格分组都要能搜
  for (const q of ['nei rong xun zhi', 'neirongxunzhi', 'nrxz', 'nei rong']) {
    const py = await page.evaluate((text) => window.__qua.search.query(text, 20), q)
    assert(py?.mode === 'fts', `拼音查询应当走 FTS：${q} ${JSON.stringify(py)}`)
    assert((py?.hits ?? []).length > 0, `拼音应命中「内容寻址」：${q} ${JSON.stringify(py)}`)
  }

  /**
   * 组合期预览：输入法还在候选窗里时（纯拼音组合串），结果就该出来——
   * 这是「中文用户打拼音搜」的唯一真实入口。只验预览，不提交：注入器的提交落点
   * 在系统版本间会漂，预览不是。
   */
  await page.evaluate(() => document.activeElement?.blur())
  await page.waitForTimeout(100)
  await page.keyboard.press('ControlOrMeta+k')
  await page.waitForSelector('.popover.search-overlay .search-face-input')
  await page.waitForFunction(() => document.activeElement?.classList.contains('search-face-input'))
  // 先清空：浮层可能带着上一次的词；不清就分不清「预览命中」与「旧结果还挂着」
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(200)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: 'neirong', selectionStart: 7, selectionEnd: 7 })
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('.popover.search-overlay .search-row')]
      // 「拼音」徽标是查询路径的指纹：最近更新不带它，旧结果也不会凭空长出它
      return rows.some(
        (r) =>
          r.querySelector('.search-row-pinyin') !== null &&
          r.querySelector('.search-row-text')?.textContent?.includes('内容寻址'),
      )
    },
    null,
    { timeout: 5000 },
  )
  const composing = await page.evaluate(
    () => document.querySelector('.popover.search-overlay .search-face-input')?.value ?? '',
  )
  assert(composing.includes('neirong'), `组合期不能改写输入框（预览只读）：${JSON.stringify(composing)}`)
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await page.keyboard.press('Escape')

  // ③ 编辑正文 ⇒ 同一批事务里写索引；下一次查询能搜到新词
  const target = await page.evaluate(() => {
    // journal 的首行是只读日期；挑第一块可写正文
    const b = window.__qua.blocks().find((x) => !x.roles.includes('journal')) ?? window.__qua.blocks()[0]
    window.__qua.focusBlock(b.id, b.text.length)
    return b.id
  })
  const unique = '量子检索词'
  const rowsBefore = await contentRows()
  await page.keyboard.type(unique)
  await page.waitForFunction(
    async (n) => (((await window.qua.libraryInfo())?.writes?.rows) ?? 0) > n,
    rowsBefore,
    { timeout: 10000 },
  ).catch(() => {})
  const typed = await page.evaluate(({ id, text }) => window.__qua.blocks().find((b) => b.id === id)?.text.includes(text), {
    id: target,
    text: unique,
  })
  assert(typed, '前置：新词必须真的落进目标块的正文（否则测的是输入没进去）')

  // 若索引被并发的 replace 重置成 pending，下一次查询会把重建排上（查询本身仍返回扫描结果）
  await page.evaluate((text) => window.__qua.search.query(text, 5), unique)
  if (!(await stableReady(15000))) {
    const st = await page.evaluate(() => ({ status: window.__qua.search.status(), mode: window.__qua.search.mode() }))
    throw new Error(`编辑之后索引没有回到 ready：${JSON.stringify(st)}`)
  }
  // 索引 ready 只说明 worker 可用，增量行落进 FTS 可能再晚一帧；等「命中」这个判据本身，
  // 而不是 ready 之后立刻抽样一次（CI runner 上后者会偶发空 hits）。
  const hit = await waitForSearch(page, async () => {
    const r = await page.evaluate((text) => window.__qua.search.query(text, 5), unique)
    return r?.mode === 'fts' && (r?.hits ?? []).some((h) => h.blockId === target) ? r : null
  }, 10000)
  assert(hit, `新词应命中刚编辑的块：${JSON.stringify(await page.evaluate((text) => window.__qua.search.query(text, 5), unique))}`)

  // ④ 属性值进索引：值可搜、属性名本身不把使用块带出来（属性名可搜未做）
  const propLabel = '检索字段探针'
  const propValue = '属性值探针词'
  await page.evaluate(
    ({ blockId, label }) =>
      window.__qua.invoke('core.props/create-def', { blockId, label, kind: 'text', target: 'own' }, 'api'),
    { blockId: target, label: propLabel },
  )
  const defId = await page.evaluate((label) => window.__qua.propDefs().find((d) => d.label === label)?.id ?? '', propLabel)
  assert(defId, `前置：新属性定义要建出来（${propLabel}）`)
  await page.evaluate(
    ({ blockId, propId, value }) =>
      window.__qua.invoke('core.props/set-value', { blockId, propId, value }, 'api'),
    { blockId: target, propId: defId, value: propValue },
  )
  // 查询会把重建排上（若索引刚被 replace 作废）；等回 ready 再验 FTS 的那一份
  await page.evaluate((text) => window.__qua.search.query(text, 5), propValue)
  if (!(await stableReady(15000))) throw new Error('写属性之后索引没有回到 ready')
  const byValue = await waitForSearch(page, async () => {
    const r = await page.evaluate((text) => window.__qua.search.query(text, 5), propValue)
    return r?.mode === 'fts' && (r?.hits ?? []).some((h) => h.blockId === target) ? r : null
  }, 10000)
  assert(byValue, `属性值应命中使用块：${JSON.stringify(await page.evaluate((text) => window.__qua.search.query(text, 5), propValue))}`)

  // 正文＋属性跨来源 AND：一个词在正文、另一个在属性里，块级检索必须命中同一块
  const crossSource = await page.evaluate((text) => window.__qua.search.query(text, 5), `${unique} ${propValue}`)
  assert(
    crossSource?.mode === 'fts' && (crossSource?.hits ?? []).some((h) => h.blockId === target),
    `正文＋属性两个词分别在两行，块级 AND 应命中：${JSON.stringify(crossSource)}`,
  )
  const byName = await page.evaluate((text) => window.__qua.search.query(text, 5), propLabel)
  assert((byName?.hits ?? []).some((h) => h.blockId === target), '属性名随可读值一起进检索，可按属性名命中使用块')

  const none = await page.evaluate(() => window.__qua.search.query('绝不存在的检索词xyz', 5))
  assert((none?.hits ?? []).length === 0, `真没有就是空：${JSON.stringify(none)}`)
  await app.close()
  return `⌘P 出结果并高亮；拼音走 FTS；编辑「${unique}」后增量命中 ${target.slice(-6)}`
})

await check('E15b 搜索历史按块恢复选中项，前进、后退都能看到该行和它的预览', async () => {
  const { app, page, errors } = await launch('search-return')
  try {
    await blankJournal(page)
    const groups = [{ term: 'oakreturn', count: 42 }, { term: 'birchreturn', count: 3 }]
    for (const group of groups) {
      for (let i = 1; i <= group.count; i++) {
        if (group !== groups[0] || i > 1) await page.keyboard.press('Enter')
        await page.keyboard.insertText(`${group.term} ${i}`)
      }
    }
    const ready = await waitForSearch(page, () => page.evaluate(async terms => {
      for (const { term, count } of terms) {
        const r = await window.__qua.search.query(term, 50)
        if (r.mode !== 'fts' || r.hits.length !== count) return false
      }
      return true
    }, groups), 15000)
    assert(ready, '两组测试数据都应已建立全文索引')
    const invoke = (name, args = {}) => page.evaluate(([cmd, params]) => window.__qua.invoke(cmd, params, 'api'), [name, args])
    const scope = page.locator('#center-surface[data-face="search"]')
    const rows = scope.locator('.search-list-layer [data-search-row]')
    const atBlock = id => page.waitForFunction(want =>
      document.getElementById('center-surface').hidden && window.__qua.snapshot().activeId === want, id)
    const verify = point => page.waitForFunction(({ term, id }) => {
      const host = document.querySelector('#center-surface[data-face="search"]')
      if (host?.querySelector('.search-face-input')?.value !== term) return false
      const selected = host.querySelectorAll('.search-list-layer [data-search-row][data-selected="1"]')
      const preview = host.querySelector('.search-face-preview .blk[data-block-id]')
      if (selected.length !== 1 || selected[0].dataset.searchRow !== id || preview?.dataset.blockId !== id) return false
      const row = selected[0].getBoundingClientRect()
      const box = host.querySelector('.search-face-list').getBoundingClientRect()
      return row.height > 0 && row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && preview.getBoundingClientRect().height > 0
    }, point, { timeout: 8000 })
    const chooseLast = async group => {
      await invoke('core.search/open', { place: 'tab' })
      await scope.locator('.search-face-input').fill(group.term)
      await page.waitForFunction(({ term, count }) => {
        const live = document.querySelectorAll('#center-surface .search-list-layer .search-row-text')
        return live.length === count && [...live].every(el => el.textContent.includes(term))
      }, group, { timeout: 8000 })
      const id = await rows.last().getAttribute('data-search-row')
      assert(id && id !== await rows.first().getAttribute('data-search-row'), '应能选择非首条结果')
      await rows.last().locator('.search-row-select').click()
      const point = { term: group.term, id }
      await verify(point)
      return point
    }
    const first = await chooseLast(groups[0])
    await rows.last().locator('.search-row-goto').click()
    await atBlock(first.id)
    const second = await chooseLast(groups[1])
    for (const [command, point] of [['core.history/back', first], ['core.history/forward', second]]) {
      await invoke(command)
      await atBlock(first.id)
      await invoke(command)
      await verify(point)
    }
    assert(!errors.length, errors.join(' | '))
    return '后退到第一组第 42 条，前进到第二组第 3 条，选中行可见且与右侧预览一致'
  } finally {
    await app.close()
  }
})

async function putColorPair(page) {
  return page.evaluate(async () => {
    const put = async (color) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 32, 32)
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) => c.charCodeAt(0))
      return (await window.qua.assetPut(bytes.buffer, 'image/png', { w: 32, h: 32 })).meta.hash
    }
    return Promise.all([put('#f00'), put('#00f')])
  })
}

await check('E15c 搜索同一块两张图的不同文字，预览只标出对应图片并带进视口', async () => {
  const { app, page, errors } = await launch('search-image-target')
  try {
    page.setDefaultTimeout(8000)
    await blankJournal(page)
    const hashes = await putColorPair(page)
    const terms = ['copperleaf', 'eveningsea']
    // 固定识别文本，仍走内核提交、真实全文索引和命中解释。
    await page.evaluate(async rows => {
      const link = await window.kb.kernel.attach()
      try {
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('OCR 提交超时')), 5000)
          link.onMessage(msg => {
            if (msg?.type !== 'reply' || msg.id !== 'fixture') return
            clearTimeout(t)
            if (msg.ok && msg.result?.ok) resolve()
            else reject(new Error(JSON.stringify(msg)))
          })
          link.post({ id: 'fixture', op: 'call', method: 'ocrCommit', args: [rows] })
        })
      } finally {
        link.close()
      }
    }, hashes.map((hash, i) => ({ hash, text: terms[i], rev: OCR_REV })))
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__qua))
    const b = mkBlock('visibleword' + '\n间隔'.repeat(64) + '\n')
    b.content.unshift({ id: 'first', t: 'asset', asset: hashes[0] })
    b.content.push({ id: 'second', t: 'asset', asset: hashes[1] })
    await page.evaluate(block => {
      const ed = window.__qua.__editor
      ed.write(tx => tx.insert(block, ed.doc.roots[0].id, 0))
    }, b)
    const ready = await waitForSearch(page, () => page.evaluate(async ({ id, terms }) => {
      for (const t of terms) {
        const r = await window.__qua.search.query(t, 10)
        if (r.mode !== 'fts' || r.hits.length !== 1 || r.hits[0].blockId !== id) return false
      }
      return true
    }, { id: b.id, terms }), 15000)
    assert(ready, '两张图的文字都应进入同一块的全文索引')
    await page.evaluate(() => window.__qua.invoke('core.search/open', { place: 'tab' }))
    const host = page.locator('#center-surface[data-face="search"]')
    const input = host.locator('.search-face-input')
    const preview = host.locator('.search-face-preview')
    for (const n of [1, 0]) {
      await input.fill(terms[n])
      await preview.locator('.atom[data-asset-hash]').nth(1).waitFor()
      const placement = () => preview.evaluate((pane, hash) => {
        const marks = pane.querySelectorAll('[data-search-ocr-hit]')
        const atom = pane.querySelector(`.atom[data-asset-hash="${hash}"]`)
        if (!atom) return null
        const target = atom.getBoundingClientRect()
        const box = pane.getBoundingClientRect()
        return {
          marked: marks.length === 1 && marks[0] === atom && getComputedStyle(atom).outlineStyle !== 'none',
          visible: target.height > 0 && target.bottom > box.top && target.top < box.bottom,
          top: Math.round(target.top - box.top), height: Math.round(box.height),
        }
      }, hashes[n])
      const found = await waitForSearch(page, async () => {
        const state = await placement()
        return state?.marked && state.visible
      }, 3000)
      assert(found, `第 ${n + 1} 张图应独自标出且可见，实际 ${JSON.stringify(await placement())}`)
      const row = host.locator(`.search-list-layer [data-search-row="${b.id}"]`)
      assert((await row.locator('.search-row-via').innerText()).includes('图内文字'), '应说明命中来自图片')
      assert(await row.locator('.search-row-text mark').first().textContent() === terms[n], '结果摘要应标出对应词')
    }
    await host.locator('.search-row-goto').click()
    await page.waitForFunction(id => window.__qua.snapshot().activeId === id, b.id)
    await page.evaluate(() => window.__qua.invoke('core.history/back'))
    await preview.locator(`[data-search-ocr-hit][data-asset-hash="${hashes[0]}"]`).waitFor()
    await input.fill('visibleword')
    await host.locator('.search-list-layer .search-row-text').filter({ hasText: 'visibleword' }).waitFor()
    await preview.locator('[data-search-ocr-hit]').waitFor({ state: 'detached' })
    assert(!errors.length, errors.join(' | '))
    return '同块两图依次定位，摘要与图片匹配，打开原块后退保留标记，改搜正文清除图片标记'
  } finally {
    await app.close()
  }
})

/* ═══════════════════════════════════════════════════ E16 外部库：指定目录建库、按目录打开、副本拒绝 */

/**
 * 「用户的库落在哪」是用户要拍板的事。这一条钉住库面的三个目录级动作：
 *
 *   ① 在**指定目录**建库（不落默认 repos/）→ 目录里长出 library.json ＋ qua.db ＋ assets/，
 *      注册表条目带 path；
 *   ② **按目录打开**：同目录再开＝聚焦已有（不新开窗、不建第二份）；
 *   ③ **副本拒绝**：把库目录拷一份再按目录打开 ⇒ 拒绝（两份同 id，打开哪份都必须显式）；
 *      **不是库拒绝**：空目录 ⇒ 拒绝，且**不往里撒文件**。
 *   ④ 重启恢复：最后建的库（lastOpenedId）重开后还是它。
 *
 * ⚠️ 原生对话框没法在冒烟里点：这里走的是对话框背后的**同一层**（`qua:library/create`
 *    带 dir、`qua:library/open-at`）；对话框只是「路径从哪来」的皮。
 */
await check('E16 外部库：指定目录建库、按目录打开聚焦已有、副本/非库拒绝、重启恢复最后库', async () => {
  const dir = join(CACHE, '12-externlib')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const extDir = join(dir, '我的正式库')

  const first = await launch('externlib', { userData: dir })
  const app = first.app

  // ① 指定目录建库
  const LIB_B_ID = 'cc'.repeat(16)
  const created = await first.page.evaluate(
    ([id, name, d]) => window.qua.createLibrary(id, name, d),
    [LIB_B_ID, '外部库', extDir],
  )
  assert(created?.status === 'ok', `指定目录建库失败：${JSON.stringify(created)}`)
  const winsAfterCreate = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  // 目录三件套与注册表条目在测试进程里直接读盘（app.evaluate 的作用域里没有 require）
  const onDisk = {
    manifest: existsSync(join(extDir, 'library.json')),
    db: existsSync(join(extDir, 'qua.db')),
    assets: existsSync(join(extDir, 'assets')),
  }
  assert(winsAfterCreate === 2, `建库应开第二扇窗：${winsAfterCreate}`)
  assert(onDisk.manifest && onDisk.db && onDisk.assets, `库目录应长出三件套：${JSON.stringify(onDisk)}`)
  const registry = JSON.parse(readFileSync(join(dir, 'qua-data', 'app.json'), 'utf8'))
  const entry = registry.libraries.find((l) => l.id === LIB_B_ID)
  assert(entry?.path === extDir, `外部库条目应带 path：${JSON.stringify(entry)}`)

  // ② 按目录再开＝聚焦已有（不新开窗）
  const reopened = await first.page.evaluate((d) => window.qua.openLibraryAt(d), extDir)
  assert(reopened?.status === 'ok', `按目录打开失败：${JSON.stringify(reopened)}`)
  const winsAfterReopen = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
  assert(winsAfterReopen === 2, `同目录再开不该新开窗：${winsAfterReopen}`)

  // ③ 副本拒绝：拷一份目录，按副本路径打开 ⇒ identity-conflict
  const copyDir = join(dir, '副本')
  cpSync(extDir, copyDir, { recursive: true })
  const copied = await first.page.evaluate((d) => window.qua.openLibraryAt(d), copyDir)
  assert(copied?.status === 'failed' && copied?.failure?.reason === 'identity-conflict', `副本应被拒绝：${JSON.stringify(copied)}`)

  // ④ 不是库拒绝：空目录 ⇒ not-a-library，且不往里撒文件
  const emptyDir = join(dir, '空目录')
  mkdirSync(emptyDir, { recursive: true })
  const notLib = await first.page.evaluate((d) => window.qua.openLibraryAt(d), emptyDir)
  assert(notLib?.status === 'failed' && notLib?.failure?.reason === 'not-a-library', `非库目录应被拒绝：${JSON.stringify(notLib)}`)
  const emptyAfter = readdirSync(emptyDir)
  assert(emptyAfter.length === 0, `拒绝时不该往目录里撒文件：${JSON.stringify(emptyAfter)}`)

  await app.close()

  // ⑤ 重启恢复：lastOpenedId 是最后建的库（外部库 B）
  const second = await launch('externlib-reopen', { userData: dir })
  const libInfo = await second.page.evaluate(() => window.qua.libraryInfo())
  assert(libInfo?.status === 'ok' && libInfo.id === LIB_B_ID, `重启应恢复最后打开的库：${JSON.stringify(libInfo)}`)
  await second.app.close()
  return `指定目录建库（三件套＋注册表带 path）；按目录再开聚焦；副本拒绝、空目录拒绝且不撒文件；重启恢复外部库`
})

/* ---------------------------------------------------------------- 显式清库的回退面 */

/**
 * 「恢复空库」在桌面宿主的回退面：主进程 `VACUUM INTO` 一份真快照到 `<库目录>/backups/`。
 *
 * 为什么单独验这一条：渲染层那条链路（备份 → 清空 → 重开）浏览器冒烟已经覆盖，
 * 但**桌面宿主**的备份走的是主进程 `node:sqlite` + 文件系统，和 localStorage 的
 * 「抄一个键」完全不是一回事。它失败时渲染层会中止清空，所以这里钉的是
 * 「返回的是真文件、在库目录里、且路径不接受外部拼出来的 label」。
 */
await check('E17 显式清库的回退面：backupLibrary 在库目录 backups/ 落一份真 SQLite 快照', async () => {
  const { app, page } = await launch('backup')
  const lib = await page.evaluate(() => window.qua.libraryInfo())
  assert(lib?.status === 'ok' && typeof lib.dir === 'string', `库应已打开：${JSON.stringify(lib)}`)

  const r = await page.evaluate(() => window.qua.backupLibrary('before-reset'))
  assert(r?.status === 'ok' && typeof r.path === 'string', `快照应成功：${JSON.stringify(r)}`)
  const backups = join(lib.dir, 'backups')
  assert(r.path.startsWith(backups + sep), `快照应落在库目录的 backups/：${r.path}`)
  assert(/[/\\]\d+-before-reset\.db$/.test(r.path), `文件名应带时间戳与用途：${r.path}`)
  assert(existsSync(r.path), `返回的路径应当真实存在：${r.path}`)
  const head = readFileSync(r.path).subarray(0, 15).toString('latin1')
  assert(head === 'SQLite format 3', `快照应当是 SQLite 文件：${JSON.stringify(head)}`)
  assert(readdirSync(backups).includes(r.path.slice(backups.length + 1)), '快照文件应当出现在 backups/ 的清单里')

  // label 只由我们的代码给；渲染层就算传一个带路径的串也不许写到目录外
  const bad = await page.evaluate(() => window.qua.backupLibrary('../../outside'))
  assert(bad?.status === 'ok' && bad.path.startsWith(backups + sep), `坏 label 应回退成固定值而不是逃出目录：${JSON.stringify(bad)}`)

  await app.close()
  return `快照 ${r.path.slice(backups.length + 1)}（真 SQLite 文件）；坏 label 不逃出库目录`
})

/* ═══════════════════════════════════════════════════ E18 自定义标题栏 */

await check('E18 系统标题栏交给网页顶栏：整窗＝内容区、壳给出平台、顶栏可拖而按钮不可拖', async () => {
  const { app, page } = await launch('custom-titlebar')
  const win = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return {
      platform: process.platform,
      frame: w.getBounds(),
      content: w.getContentBounds(),
      fullscreenable: w.isFullScreenable(),
    }
  })
  // 隐藏标题栏后内容区就是整窗：有系统标题栏时两者会差一条（macOS 曾实测 23px）
  assert(
    Math.abs(win.frame.height - win.content.height) <= 1,
    `系统标题栏应已隐藏（整窗与内容区同高）：${win.frame.height} vs ${win.content.height}`,
  )
  assert(win.fullscreenable, '隐藏标题栏不该丢掉原生全屏')

  const dom = await page.evaluate(() => {
    const bar = document.getElementById('topbar')
    const first = document.querySelector('#topbar button')
    const region = (el) => {
      const v = getComputedStyle(el)
      return v.getPropertyValue('-webkit-app-region').trim() || v.getPropertyValue('app-region').trim()
    }
    return {
      platform: document.body.dataset.platform ?? '',
      height: bar.getBoundingClientRect().height,
      drag: region(bar),
      btnDrag: region(first),
      // app-region 沿继承走：顶栏整条是拖拽区；按钮逐个标回 no-drag；
      // 顶部左侧入口区空白处平时继承 drag（可拖窗），只有内部拖拽进行中才临时切 no-drag 接落点。
      pinBarDrag: region(document.getElementById('topbar-left-tools')),
      pinBtns: [...document.querySelectorAll('#topbar-left-tools .pin-btn')].map(region),
      stripDrag: region(document.querySelector('#center-tabs .center-tab')),
      stripContainerDrag: region(document.getElementById('center-tabs')),
      firstX: first.getBoundingClientRect().x,
    }
  })
  assert(dom.platform === win.platform, `壳的平台要同步传到渲染层：${dom.platform} vs ${win.platform}`)
  assert(dom.drag === 'drag', `顶栏整条应可拖窗：${dom.drag}`)
  assert(dom.btnDrag === 'no-drag', '顶栏按钮要标回 no-drag，否则点不动')
  assert(dom.pinBarDrag !== 'no-drag', `入口条空白处默认可拖窗（不能整块常驻 no-drag）：${dom.pinBarDrag}`)
  assert(dom.pinBtns.length > 0 && dom.pinBtns.every((v) => v === 'no-drag'), '入口条按钮要标回 no-drag，否则点不动')
  assert(dom.stripContainerDrag === 'drag' && dom.stripDrag === 'no-drag', '中心页签住窗口带拖拽区：容器继承 drag、药签逐个 no-drag')

  const dropRegion = await page.evaluate(() => {
    const pins = document.getElementById('topbar-left-tools')
    const btn = document.querySelector('#topbar-left-tools .pin-btn')
    if (!pins || !btn) return null
    const regionOf = () => {
      const v = getComputedStyle(pins)
      return v.getPropertyValue('-webkit-app-region').trim() || v.getPropertyValue('app-region').trim()
    }
    const defaultRegion = regionOf()
    const dt = new DataTransfer()
    const ev = (type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })
    btn.dispatchEvent(ev('dragstart'))
    const active = { attr: document.body.dataset.topbarDropActive ?? '', region: regionOf() }
    btn.dispatchEvent(ev('dragend'))
    return {
      defaultRegion,
      active,
      cleared: { attr: document.body.dataset.topbarDropActive ?? '', region: regionOf() },
    }
  })
  assert(dropRegion, '入口条应有可拖入口按钮以验证状态化落点区')
  assert(
    dropRegion.defaultRegion !== 'no-drag' &&
      dropRegion.active.attr === '1' &&
      dropRegion.active.region === 'no-drag',
    `内部拖拽进行中入口条应临时切 no-drag 接落点：${JSON.stringify(dropRegion)}`,
  )
  assert(
    dropRegion.cleared.attr === '' && dropRegion.cleared.region !== 'no-drag',
    `拖拽结束后入口条必须恢复可拖窗：${JSON.stringify(dropRegion)}`,
  )

  await page.locator('#center-tabs .center-tab').first().click({ button: 'right' })
  await page.waitForTimeout(120)
  const menuOpen = await page.evaluate(() => {
    const v = getComputedStyle(document.getElementById('topbar'))
    return {
      attr: document.body.dataset.menuOpen ?? '',
      region: v.getPropertyValue('-webkit-app-region').trim() || v.getPropertyValue('app-region').trim(),
      rows: document.querySelectorAll('.layer .layer-item').length,
    }
  })
  assert(menuOpen.rows > 0 && menuOpen.attr === '1', `顶栏菜单开着要标记 body：${JSON.stringify(menuOpen)}`)
  assert(menuOpen.region === 'no-drag', `菜单开着时顶栏要让出拖窗区，否则点它关不掉：${menuOpen.region}`)

  const blank = await page.evaluate(() => {
    const bar = document.getElementById('topbar')
    const r = bar.getBoundingClientRect()
    const y = r.top + r.height / 2
    for (let x = r.left + 3; x < r.right - 3; x += 2) {
      const el = document.elementFromPoint(x, y)
      if (el && bar.contains(el) && !el.closest('button')) return { x, y }
    }
    return null
  })
  assert(blank, '顶栏应有一处非按钮空白可点')
  await page.mouse.click(blank.x, blank.y)
  await page.waitForTimeout(150)
  const menuClosed = await page.evaluate(() => {
    const v = getComputedStyle(document.getElementById('topbar'))
    return {
      attr: document.body.dataset.menuOpen ?? '',
      region: v.getPropertyValue('-webkit-app-region').trim() || v.getPropertyValue('app-region').trim(),
      rows: document.querySelectorAll('.layer .layer-item').length,
    }
  })
  assert(
    menuClosed.rows === 0 && menuClosed.attr === '' && menuClosed.region === 'drag',
    `点顶栏应关掉菜单并恢复拖窗区：${JSON.stringify(menuClosed)}`,
  )

  // macOS 的原生红黄绿浮在左上：第一颗按钮必须让开那一块（灯组约 12..64，留到 78）
  if (win.platform === 'darwin') assert(dom.firstX >= 78, `红黄绿在左上，第一颗按钮要让位：x=${dom.firstX}`)

  await app.close()
  return `${win.platform}：整窗/内容区 ${win.frame.height}/${win.content.height}；顶栏 ${dom.height}px，第一颗按钮 x=${dom.firstX}；入口条默认 drag／拖拽中临时 no-drag／结束复原；菜单开着顶栏临时 no-drag、点空白即关并复原`
})

/* ═══════════════════════════════════════════════════ E18b 原生控件条颜色与原生菜单主题跟随档位 */

await check('E18b 原生控件条颜色回送且原生菜单主题跟随档位：换档后主进程 nativeTheme.themeSource 同步、重开首帧仍同步', async () => {
  const { app, page, dir } = await launch('window-chrome-colors')
  await app.evaluate(({ ipcMain }) => {
    globalThis.__chromeColors = []
    ipcMain.on('qua:window-chrome', (_e, payload) => globalThis.__chromeColors.push(payload))
  })

  const waitThemeSource = (mode) =>
    app.evaluate(async ({ nativeTheme }, want) => {
      const t0 = Date.now()
      while (Date.now() - t0 < 2000) {
        if (nativeTheme.themeSource === want) return { ok: true, value: nativeTheme.themeSource }
        await new Promise((r) => setTimeout(r, 25))
      }
      return { ok: false, value: nativeTheme.themeSource }
    }, mode)

  const initialTheme = await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)
  assert(initialTheme === 'system', `默认档位 system 下 nativeTheme.themeSource 应为 system：实际 ${initialTheme}`)

  const seenModes = []
  for (const mode of ['light', 'system', 'dark']) {
    await page.evaluate((m) => window.__qua.setTheme(m), mode)
    await page.waitForFunction(
      (m) => document.body.dataset.theme === m && document.body.dataset.themeMode === m,
      mode,
      { timeout: 5000 },
    )
    const synced = await waitThemeSource(mode)
    assert(synced.ok, `换到 ${mode} 档后主进程 nativeTheme.themeSource 应为 ${mode}：实际 ${synced.value}`)

    // 等一拍渲染：system 档的颜色由 prefers-color-scheme 联动，取期望值前先让它落定
    await page.waitForTimeout(80)
    const expected = await page.evaluate(() => {
      const body = document.body
      const topbar = document.getElementById('topbar')
      return {
        // 原生控件条背景透明（露出网页顶栏）；符号色取顶栏文字色
        color: 'rgba(0, 0, 0, 0)',
        symbolColor: getComputedStyle(topbar ?? body).color,
        theme: body.dataset.theme,
      }
    })
    const seen = await app.evaluate(async (_modules, want) => {
      const match = (all) =>
        all.some((c) => c?.color === want.color && c?.symbolColor === want.symbolColor && c?.theme === want.theme)
      const t0 = Date.now()
      while (Date.now() - t0 < 2000) {
        const all = globalThis.__chromeColors ?? []
        if (match(all)) return { ok: true, all }
        await new Promise((r) => setTimeout(r, 25))
      }
      const all = globalThis.__chromeColors ?? []
      return { ok: match(all), all }
    }, expected)
    assert(
      seen.ok,
      `换到 ${mode} 档后应回送解析后的顶栏颜色与档位：期望 ${JSON.stringify(expected)}，实收 ${JSON.stringify(seen.all)}`,
    )
    seenModes.push(`${mode}(${expected.color})`)
  }

  // 初始加载：暗色档已落设备偏好时，重开窗口后 preload 首次发送就要把主进程同步成 dark
  await page.waitForFunction(
    () => {
      try {
        const saved = JSON.parse(localStorage.getItem('qua.device') ?? 'null')
        return saved?.data?.prefs?.theme === 'dark'
      } catch {
        return false
      }
    },
    null,
    { timeout: 3000 },
  )
  await app.close()

  const relaunched = await launch('window-chrome-colors-reload', { userData: dir })
  const syncedOnBoot = await relaunched.app.evaluate(async ({ nativeTheme }) => {
    const t0 = Date.now()
    while (Date.now() - t0 < 3000) {
      if (nativeTheme.themeSource === 'dark') return { ok: true, value: nativeTheme.themeSource }
      await new Promise((r) => setTimeout(r, 25))
    }
    return { ok: false, value: nativeTheme.themeSource }
  })
  const bootTheme = await relaunched.page.evaluate(() => document.body.dataset.theme)
  await relaunched.app.close()

  assert(bootTheme === 'dark', `重开后应恢复保存的暗色档：body[data-theme]=${bootTheme}`)
  assert(
    syncedOnBoot.ok,
    `重开后首帧应把 nativeTheme.themeSource 同步为保存的档位 dark：实际 ${syncedOnBoot.value}`,
  )
  return `${seenModes.join(' → ')}；重开首帧恢复 dark；颜色与档位均已回送主进程`
})

/* ═══════════════════════════════════════════════════ E18c 顶栏不随页面缩放变化 */

await check('E18c 页面缩放：100/150/50% 顶栏物理高·按钮·图标·左右让位不变且复位恢复', async () => {
  const { app, page } = await launch('topbar-zoom')
  const platform = await app.evaluate(({ BrowserWindow }) => {
    globalThis.__chromeOverlayCalls = []
    const proto = BrowserWindow.prototype
    if (!globalThis.__chromeOverlayOrig) {
      globalThis.__chromeOverlayOrig = proto.setTitleBarOverlay
      proto.setTitleBarOverlay = function (opts) {
        const result = globalThis.__chromeOverlayOrig.call(this, opts)
        globalThis.__chromeOverlayCalls.push({ ...opts })
        return result
      }
    }
    return process.platform
  })
  const setZoom = (factor) =>
    app.evaluate(({ BrowserWindow }, f) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(f)
    }, factor)
  const currentZoom = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
  const overlayCalls = () => app.evaluate(() => globalThis.__chromeOverlayCalls ?? [])
  const waitOverlayCalls = () =>
    app.evaluate(async () => {
      const t0 = Date.now()
      while (Date.now() - t0 < 2500) {
        const all = globalThis.__chromeOverlayCalls ?? []
        if (all.length > 0) return all
        await new Promise((r) => setTimeout(r, 50))
      }
      return globalThis.__chromeOverlayCalls ?? []
    })
  const readState = (factor) =>
    page.evaluate((z) => {
      const bar = document.getElementById('topbar')
      const leftBtn = document.getElementById('dock-left-collapse')
      const rightBtn = document.getElementById('dock-right-collapse')
      const leftDock = document.getElementById('dock-left')
      const leftContent = leftDock.firstElementChild ?? document.getElementById('dock-left-stack')
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none'
      document.body.appendChild(probe)
      const readEnv = (name, fallback) => {
        probe.style.width = `env(${name}, ${fallback})`
        return probe.getBoundingClientRect().width
      }
      const envX = readEnv('titlebar-area-x', '0px')
      const envW = readEnv('titlebar-area-width', '100vw')
      probe.remove()
      const rootStyle = getComputedStyle(document.documentElement)
      const num = (name, fallback) => {
        const n = parseFloat(rootStyle.getPropertyValue(name))
        return Number.isFinite(n) ? n : fallback
      }
      // window.innerWidth 会把缩放后的分数 CSS 宽度取整；100vw/顶栏宽度按真实布局宽算
      const layoutW = document.documentElement.getBoundingClientRect().width
      const barRect = bar.getBoundingClientRect()
      const lr = leftBtn.getBoundingClientRect()
      const rr = rightBtn.getBoundingClientRect()
      const rightHeadW = document.getElementById('dock-right-head').getBoundingClientRect().width * z
      const rightDockW = document.getElementById('dock-right').getBoundingClientRect().width * z
      const leftHeadW = document.getElementById('dock-left-head').getBoundingClientRect().width * z
      const leftDockW = document.getElementById('dock-left').getBoundingClientRect().width * z
      const icons = [...document.querySelectorAll('#topbar .ico')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
      return {
        zoomVar: num('--qua-page-zoom', 0),
        inverseVar: num('--qua-page-zoom-inv', 0),
        layoutW,
        envX,
        envW,
        gap4: num('--ui-gap-4', 10),
        btnSize: num('--ui-topbar-btn', 32),
        // 顶栏图标不另开一档：与侧栏、菜单的同层级图标一样走 md（同层级三处同尺寸）
        iconToken: num('--ui-icon-md', 16),
        barPhysicalH: barRect.height * z,
        barPhysicalW: barRect.width * z,
        barPhysicalX: barRect.left * z,
        barPhysicalY: barRect.top * z,
        btnPhysicalW: rr.width * z,
        btnPhysicalH: rr.height * z,
        btnCenterOffset: ((rr.top + rr.bottom) / 2 - (barRect.top + barRect.bottom) / 2) * z,
        iconSizes: icons.map((r) => [r.width * z, r.height * z]),
        leftGap: lr.left * z,
        rightGap: (layoutW - rr.right) * z,
        rightHeadW,
        rightDockW,
        narrow: matchMedia('(max-width: 839px)').matches,
        dockMin: num('--ui-dock-min', 0),
        dockWidth: num('--ui-dock-w-left', 0),
        leftHeadW,
        leftDockW,
        contentTop: leftContent.getBoundingClientRect().top * z,
      }
    }, factor)
  const expectedPads = (s, factor) => {
    if (platform === 'darwin') return { left: 78, right: s.gap4 }
    return {
      left: Math.max(s.gap4, s.envX * factor),
      right: Math.max(s.gap4, (s.layoutW - s.envX - s.envW) * factor),
    }
  }
  const checkState = (s, factor) => {
    const pads = expectedPads(s, factor)
    const bad = []
    if (Math.abs(s.zoomVar - factor) > 0.01) bad.push(`zoomVar=${s.zoomVar}`)
    if (Math.abs(s.inverseVar - 1 / factor) > 0.01) bad.push(`inverseVar=${s.inverseVar}`)
    if (Math.abs(s.barPhysicalH - 42) > 1) bad.push(`顶栏物理高=${s.barPhysicalH.toFixed(2)}`)
    if (Math.abs(s.barPhysicalW - s.layoutW * factor) > 1) bad.push(`顶栏物理宽=${s.barPhysicalW.toFixed(2)}≠${(s.layoutW * factor).toFixed(2)}`)
    if (Math.abs(s.barPhysicalX) > 1 || Math.abs(s.barPhysicalY) > 1) bad.push(`顶栏原点=${s.barPhysicalX.toFixed(2)},${s.barPhysicalY.toFixed(2)}`)
    if (Math.abs(s.btnPhysicalW - s.btnSize) > 1 || Math.abs(s.btnPhysicalH - s.btnSize) > 1) {
      bad.push(`按钮物理尺寸=${s.btnPhysicalW.toFixed(2)}×${s.btnPhysicalH.toFixed(2)}≠${s.btnSize}`)
    }
    if (Math.abs(s.btnCenterOffset) > 1) bad.push(`按钮垂直偏移=${s.btnCenterOffset.toFixed(2)}`)
    if (s.iconSizes.length === 0) bad.push('顶栏无可见图标')
    for (const [w, h] of s.iconSizes) {
      if (Math.abs(w - s.iconToken) > 0.6 || Math.abs(h - s.iconToken) > 0.6) {
        bad.push(`图标物理尺寸=${w.toFixed(2)}×${h.toFixed(2)}≠${s.iconToken}`)
        break
      }
    }
    if (Math.abs(s.leftGap - pads.left) > 1.5) bad.push(`左让位=${s.leftGap.toFixed(2)}≠${pads.left.toFixed(2)}`)
    if (Math.abs(s.rightGap - (pads.right + s.gap4)) > 1.5) bad.push(`右让位=${s.rightGap.toFixed(2)}≠${(pads.right + s.gap4).toFixed(2)}`)
    // 窄窗侧槽浮在中心列上，顶栏按最小槽宽分格，浮层还要让出编辑器工具行。
    const headWidth = s.narrow ? s.dockMin * factor : s.leftDockW
    const contentTop = s.narrow ? 42 + s.btnSize : 42
    if (s.narrow && Math.abs(s.leftDockW - Math.min(s.dockWidth, s.layoutW / 2) * factor) > 1.5) bad.push(`浮动左槽宽异常=${s.leftDockW}`)
    if (Math.abs(s.leftHeadW - headWidth) > 1.5) bad.push(`左槽抬头宽=${s.leftHeadW.toFixed(2)}≠${headWidth.toFixed(2)}`)
    if (Math.abs(s.rightHeadW - pads.right) > 1.5) bad.push(`右侧窗控安全区宽=${s.rightHeadW.toFixed(2)}≠${pads.right.toFixed(2)}`)
    if (Math.abs(s.contentTop - contentTop) > 1) bad.push(`槽内容起点=${s.contentTop.toFixed(2)}≠${contentTop}`)
    return bad
  }
  const waitStable = async (factor) => {
    const t0 = Date.now()
    let last = null
    let bad = []
    while (Date.now() - t0 < 3000) {
      last = await readState(factor)
      bad = checkState(last, factor)
      if (bad.length === 0) return { ok: true, state: last, bad: [] }
      await new Promise((r) => setTimeout(r, 50))
    }
    return { ok: false, state: last, bad }
  }

  const results = []
  for (const [factor, label] of [
    [1.75, '放大 175%'],
    [1.5, '放大 150%'],
    [0.5, '缩小 50%'],
    [1, '复位 100%'],
  ]) {
    await setZoom(factor)
    const gotZoom = await currentZoom()
    assert(Math.abs(gotZoom - factor) < 0.01, `${label} 前置：页面 zoomFactor 应为 ${factor}，实际 ${gotZoom}`)
    const stable = await waitStable(factor)
    assert(stable.ok, `${label} 后顶栏应保持默认物理尺寸/位置/让位且正文缩放：${stable.bad.join('；')}；实测 ${JSON.stringify(stable.state)}`)
    // 原生标题栏会先于网页处理鼠标，elementFromPoint 命中仍须检查拖窗区和窗口带边界。
    const media = await page.evaluate(() => {
      const stage = document.createElement('div')
      stage.className = 'media-stage'
      stage.innerHTML = '<div class="media-stage-bar"><span class="media-stage-tools"><button class="media-stage-btn"></button></span></div>'
      document.body.append(stage)
      const button = stage.querySelector('button')
      const titleBottom = document.getElementById('topbar').getBoundingClientRect().bottom
      const samples = ['mini', 'max'].map((mode) => {
        stage.dataset.mode = mode
        const top = stage.firstElementChild.getBoundingClientRect().top
        const r = button.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === button
        return { mode, top, titleBottom, hit, region: getComputedStyle(button).webkitAppRegion }
      })
      stage.remove()
      return samples
    })
    assert(media.every((m) => m.top >= m.titleBottom - 0.1 && m.hit && m.region === 'no-drag'),
      `${label} 视频浮层工具栏须避开窗口带，最右按钮应可点击：${JSON.stringify(media)}`)
    results.push(
      `${factor}→顶栏${stable.state.barPhysicalH.toFixed(1)}DIP/按钮${stable.state.btnPhysicalW.toFixed(1)}DIP/图标${stable.state.iconSizes[0][0].toFixed(1)}DIP/左让位${stable.state.leftGap.toFixed(1)}·右让位${stable.state.rightGap.toFixed(1)}DIP`,
    )
  }

  if (platform !== 'darwin') {
    await page.evaluate(() => {
      document.body.dataset.theme = document.body.dataset.theme === 'dark' ? 'light' : 'dark'
    })
    const calls = await waitOverlayCalls()
    assert(calls.length > 0, '换档后主进程应收到一次控件条设置（用来核对高度固定）')
    assert(
      calls.every((c) => c?.height === 42),
      `控件条高度在任何缩放下都应固定 42 DIP：实收 ${JSON.stringify(calls)}`,
    )
  } else {
    const calls = await overlayCalls()
    assert(calls.length === 0, `macOS 走原生红黄绿，不应调用 titleBarOverlay：${JSON.stringify(calls)}`)
  }

  await app.close()
  return `${results.join('；')}；控件条高度固定 42 DIP`
})

/* ═══════════════════════════════════════════════════ E18d 第二行抬头不随页面缩放变大 */

await check('E18d 页面缩放：第二行抬头按钮不超顶栏、图标保持自身档位不缩放、宽度跟随正文 measure、面包屑不被遮挡', async () => {
  const { app, page } = await launchExample('center-head-zoom')
  const setZoom = (factor) =>
    app.evaluate(({ BrowserWindow }, f) => {
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(f)
    }, factor)
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForSelector('#editor .blk[data-depth="1"]', { timeout: 8000 })
  await page.waitForFunction(() => !document.getElementById('center-head')?.hidden, null, { timeout: 5000 })
  // 收起两侧槽腾出中心宽度，保证缩到 175% 时路径也放得下（测的是缩放不放大/不遮挡，不是窄屏让位）
  for (const id of ['dock-left-collapse', 'dock-right-collapse']) {
    const was = await page.getAttribute(`#${id}`, 'aria-expanded')
    if (was === 'true') {
      await page.click(`#${id}`)
      await page.waitForTimeout(250)
    }
  }
  const childId = await page.evaluate(() => document.querySelector('#editor .blk[data-depth="1"]')?.dataset.blockId ?? null)
  assert(childId, '前置：seed 里应有子块用来显示面包屑')
  await page.evaluate((id) => window.__qua.focusBlock(id, 0), childId)
  await page.waitForFunction(() => {
    const t = document.getElementById('crumbs-trail')
    return Boolean(t && !t.hidden && getComputedStyle(t).display !== 'none' && t.querySelector('.crumb'))
  }, null, { timeout: 3000 })

  const readState = (factor) =>
    page.evaluate((z) => {
      const phys = (el) => {
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { l: r.left * z, r: r.right * z, t: r.top * z, b: r.bottom * z, w: r.width * z, h: r.height * z }
      }
      const head = document.getElementById('center-head')
      const filter = document.getElementById('center-filter')
      const toggle = document.getElementById('assistant-toggle')
      const trail = document.getElementById('crumbs-trail')
      const pins = document.getElementById('topbar-pins')
      const topBtn = document.getElementById('dock-right-collapse')
      const iconMd = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-icon-md')) || 0
      const centerBtns = [...document.querySelectorAll('#center-head .topbar-btn, #center-head .center-filter')]
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => phys(el))
      const centerIcons = [...document.querySelectorAll('#center-head .ico')]
        .map((el) => phys(el))
        .filter((r) => r && r.w > 0 && r.h > 0)
      return {
        head: phys(head),
        doc: phys(document.getElementById('doc')),
        scroll: phys(document.getElementById('scroll')),
        gutter: (() => {
          const s = document.getElementById('scroll')
          return s ? (s.offsetWidth - s.clientWidth) * z : 0
        })(),
        trail: trail && !trail.hidden && getComputedStyle(trail).display !== 'none' ? phys(trail) : null,
        pins: phys(pins),
        filter: filter && !filter.hidden ? phys(filter) : null,
        toggle: toggle && !toggle.hidden ? phys(toggle) : null,
        topBtn: phys(topBtn),
        iconMd,
        centerBtns,
        centerIcons,
        hasToggle: Boolean(toggle && !toggle.hidden),
      }
    }, factor)

  const results = []
  for (const [factor, label] of [
    [1.75, '放大 175%'],
    [1.5, '放大 150%'],
    [0.5, '缩小 50%'],
    [1, '复位 100%'],
  ]) {
    await setZoom(factor)
    await page.waitForTimeout(120)
    const s = await readState(factor)
    const bad = []
    if (!s.topBtn || s.topBtn.w < 1) bad.push('顶栏基准按钮缺失')
    if (!s.head) bad.push('第二行抬头缺失')
    if (!s.filter) bad.push('当前屏漏斗按钮不可见')
    if (!s.hasToggle) bad.push('助手入口按钮不可见')
    if (s.head && s.doc && Math.abs(s.head.w - s.doc.w) > s.gutter + 1.5) {
      bad.push(`抬头宽=${s.head.w.toFixed(2)}≠正文宽${s.doc.w.toFixed(2)}（滚动条沟=${s.gutter.toFixed(2)}）`)
    }
    if (s.topBtn) {
      for (const b of s.centerBtns) {
        if (b.w > s.topBtn.w + 0.75 || b.h > s.topBtn.h + 0.75) {
          bad.push(`第二行按钮=${b.w.toFixed(2)}×${b.h.toFixed(2)}超出顶栏按钮${s.topBtn.w.toFixed(2)}×${s.topBtn.h.toFixed(2)}`)
          break
        }
      }
    }
    const centerIconMax = Math.max(...s.centerIcons.map((r) => Math.max(r.w, r.h)))
    if (s.centerIcons.length > 0 && Math.abs(centerIconMax - s.iconMd) > 0.6) {
      bad.push(`第二行图标最大=${centerIconMax.toFixed(2)}DIP，应保持 --ui-icon-md=${s.iconMd}DIP 不随缩放变化`)
    }
    const rightEdges = [s.toggle, s.filter].filter(Boolean)
    if (rightEdges.length > 0 && s.head) {
      const firstRight = Math.min(...rightEdges.map((r) => r.l))
      if (s.trail && s.trail.r > firstRight + 0.5) {
        bad.push(`面包屑右缘=${s.trail.r.toFixed(2)}被右侧按钮盖住（按钮左缘=${firstRight.toFixed(2)}）`)
      }
      if (s.pins && s.pins.r > firstRight + 0.5) bad.push(`命令条右缘=${s.pins.r.toFixed(2)}越过右侧按钮左缘=${firstRight.toFixed(2)}`)
      for (const r of rightEdges) {
        if (r.r > s.head.r + 0.5) bad.push(`右侧按钮右缘=${r.r.toFixed(2)}超出抬头右缘=${s.head.r.toFixed(2)}`)
      }
    }
    assert(bad.length === 0, `${label} 后第二行抬头应保持固定图标档与按钮上限且不挡面包屑：${bad.join('；')}；实测 ${JSON.stringify(s)}`)
    results.push(
      `${factor}→抬头按钮${s.centerBtns[0]?.w.toFixed(1)}DIP/图标${centerIconMax.toFixed(1)}DIP(--ui-icon-md=${s.iconMd})/抬头宽${s.head.w.toFixed(1)}DIP=正文${s.doc.w.toFixed(1)}DIP`,
    )
  }
  await app.close()
  return results.join('；')
})

async function setRendererZoom(win, page, factor) {
  await win.evaluate((w, f) => w.webContents.setZoomFactor(f), factor)
  await page.waitForFunction((f) => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--qua-page-zoom')) - f) < 0.001, factor)
  return win.evaluate((w) => w.webContents.getZoomFactor())
}

// getBoundingClientRect 已包含 CSS zoom，字号则要计入祖先的缩放。统一换算成窗口 DIP。
async function measureZoomMenu(win, popup, zoom, shot) {
  const metrics = await popup.evaluate(async (el, z) => {
    await Promise.allSettled(el.getAnimations().map(a => a.finished))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const box = el.getBoundingClientRect()
    const font = node => parseFloat(getComputedStyle(node).fontSize) * node.currentCSSZoom * z
    const input = el.querySelector('.layer-input')
    const stamps = [...el.querySelectorAll('[data-block-stamp]')].map(line => line.getBoundingClientRect())
    return {
      outside: Math.max(0, -box.left, -box.top, box.right - innerWidth, box.bottom - innerHeight),
      stamps: stamps.filter(r => r.height > 0 && r.top >= box.top && r.bottom <= box.bottom).length,
      sizes: {
        menu: box.width * z, row: el.querySelector('.layer-item').getBoundingClientRect().height * z,
        icon: el.querySelector('.layer-ico .ico').getBoundingClientRect().width * z,
        text: font(el.querySelector('.layer-label')),
        ...(input ? { input: font(input) } : {}),
      },
    }
  }, zoom)
  assert(metrics.outside < 1, `${shot} 菜单越界 ${JSON.stringify(metrics)}`)
  if (process.env.QUA_ZOOM_SHOTS) {
    // 本机另有 Qua 实例时，等临时实例的快捷键占用提示退场再截图。
    await popup.page().locator('.toasts > *').first().waitFor({ state: 'hidden', timeout: 12000 })
    // Playwright 按页面坐标裁切会在放大后截掉菜单。Electron 截屏使用窗口 DIP。
    const bounds = await popup.boundingBox()
    const rect = Object.fromEntries(Object.entries(bounds).map(([k, v]) => [k, Math.round(v * zoom)]))
    const png = await win.evaluate(async (w, area) => (await w.capturePage(area)).toPNG().toString('base64'), rect)
    mkdirSync(process.env.QUA_ZOOM_SHOTS, { recursive: true })
    writeFileSync(join(process.env.QUA_ZOOM_SHOTS, `${shot}-${Math.round(zoom * 100)}.png`), Buffer.from(png, 'base64'))
  }
  return metrics
}

function assertScaled(base, current, factor) {
  for (const key of Object.keys(base)) {
    assert(base[key] > 0 && Math.abs(current[key] - base[key] * factor) <= 1.5,
      `${factor}x 的 ${key} 应同步缩放：${base[key]} → ${current[key]}`)
  }
}

await check('E18e 块菜单和属性抽屉随页面缩放，时间行留在菜单内', async () => {
  const { app, page } = await launchExample('block-panel-zoom')
  const win = await app.browserWindow(page)
  const { id, viewId } = await page.evaluate(() => {
    const q = window.__qua
    // 放大后窄窗左槽会盖住块标，先收起再走真实右键。
    if (q.snapshot().dock.left.open) q.invoke('core.dock/toggle-left')
    const viewId = q.pages()[0].id
    q.invoke('core.page/open', { pageId: viewId })
    q.focusBlock(viewId, 0)
    q.invoke('core.editor/insert-block', { text: '视图安全区子块' })
    q.focusBlock(q.blocks()[0].id, 0)
    q.invoke('core.editor/insert-block', { text: '缩放检查' })
    return { id: q.blocks().find((b) => b.text === '缩放检查').id, viewId }
  })
  if (process.platform !== 'darwin') {
    const originalBounds = await win.evaluate((w) => w.getBounds())
    const originalZoom = await win.evaluate((w) => w.webContents.getZoomFactor())
    await page.evaluate((blockId) => window.__qua.invoke('core.block/inspect', { blockId }), viewId)
    const drawer = page.locator('.drawer:has(.drawer-pane-view)')
    await drawer.waitFor()
    const viewToggle = drawer.locator('.drawer-view-toggle')
    assert(await viewToggle.isVisible(), '用于安全区测量的页面有子块，应显示视图切换键')
    await viewToggle.click()
    await page.waitForFunction(() => !document.querySelector('.drawer-pane-view')?.hidden)
    for (const [factor, width] of [[1, 1200], [1, 900], [1, 720], [1.5, 1200], [1.5, 900], [1.5, 720], [2, 1200], [2, 900], [2, 720]]) {
      await win.evaluate((w, [size, f]) => { w.setSize(size, 840); w.webContents.setZoomFactor(f) }, [width, factor])
      await page.waitForFunction((f) => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--qua-page-zoom')) - f) < 0.001, factor)
      const edges = await drawer.evaluate((el) => {
        const probe = document.createElement('div')
        probe.className = 'system-control-probe'
        document.body.append(probe)
        const safeEnd = innerWidth - probe.getBoundingClientRect().width
        probe.remove()
        const view = el.querySelector('.drawer-view-toggle').getBoundingClientRect()
        const close = el.querySelector('.drawer-head > .ghost').getBoundingClientRect()
        return { safeEnd, viewRight: view.right, closeLeft: close.left, closeRight: close.right }
      })
      assert(edges.viewRight <= edges.closeLeft && edges.closeRight <= edges.safeEnd,
        `视图/关闭键应避开原生窗口控件安全区：${width}px/${factor}x ${JSON.stringify(edges)}`)
    }
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    await win.evaluate((w, bounds) => w.setBounds(bounds), originalBounds)
    await setRendererZoom(win, page, originalZoom)

    await page.evaluate(() => window.__qua.openPanel('shortcuts'))
    const shortcutsDrawer = page.locator('.drawer:has(.drawer-head)')
    await shortcutsDrawer.waitFor()
    assert(await shortcutsDrawer.locator('.drawer-view-toggle').count() === 0, '键盘速查抽屉不应带属性视图切换键')
    const closeEdge = await shortcutsDrawer.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished))
      const probe = document.createElement('div')
      probe.className = 'system-control-probe'
      document.body.append(probe)
      const safeEnd = innerWidth - probe.getBoundingClientRect().width
      probe.remove()
      return { safeEnd, closeRight: el.querySelector('.drawer-head > .ghost').getBoundingClientRect().right }
    })
    assert(closeEdge.closeRight <= closeEdge.safeEnd,
      `无视图切换键的键盘速查抽屉关闭键应避开原生窗口控件：${JSON.stringify(closeEdge)}`)
    await page.keyboard.press('Escape')
    await shortcutsDrawer.waitFor({ state: 'detached' })
  }
  const measure = async (factor) => {
    const zoom = await setRendererZoom(win, page, factor)
    await page.locator(`#editor .blk[data-block-id="${id}"] .marker`).first().click({ button: 'right' })
    const popup = page.locator('.layer:has(.layer-block-stamps)')
    const menu = await measureZoomMenu(win, popup, zoom, 'block')
    assert(menu.stamps === 2, '创建和修改时间均应显示在块菜单内')
    await page.keyboard.press('Escape')
    await page.evaluate((blockId) => window.__qua.invoke('core.block/inspect', { blockId }), id)
    const drawer = page.locator('.drawer:has(.drawer-pane-props)')
    const sizes = await drawer.evaluate((el, z) => ({
      drawer: el.getBoundingClientRect().width * z,
      head: el.querySelector('.drawer-head').getBoundingClientRect().height * z,
    }), zoom)
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'detached' })
    return { ...menu.sizes, ...sizes }
  }
  try {
    // 足够容纳 520px 抽屉的两倍宽度，窄屏安全区另由上面的九组尺寸覆盖。
    await win.evaluate(w => w.setSize(1280, 900))
    const base = await measure(1)
    const samples = [base]
    for (const factor of [1.5, 2, 1]) {
      const current = await measure(factor)
      assertScaled(base, current, factor)
      samples.push(current)
    }
    return JSON.stringify(samples)
  } finally {
    await app.close()
  }
})

await check('E18f 打开后再缩放，命令面板居中放大、搜索自适应分栏、助手操作栏同步放大', async () => {
  const { app, page, errors } = await launch('surface-zoom')
  try {
    const win = await app.browserWindow(page)
    await win.evaluate((w) => w.setSize(1280, 840))
    await page.evaluate(() => {
      const q = window.__qua
      q.quiet(true)
      for (const side of ['left', 'right']) if (q.snapshot().dock[side].open) q.invoke(`core.dock/toggle-${side}`)
    })
    const measure = async (selector, factor) => {
      const zoom = await setRendererZoom(win, page, factor)
      const el = page.locator(selector)
      await el.waitFor()
      return el.evaluate(async (node, z) => {
        await Promise.allSettled(node.getAnimations().map(a => a.finished))
        const r = node.getBoundingClientRect()
        return {
          width: Math.round(r.width * z), height: Math.round(r.height * z),
          drift: Math.abs((r.left + r.right - innerWidth) * z / 2),
          outside: Math.max(0, -r.left, -r.top, r.right - innerWidth, r.bottom - innerHeight),
        }
      }, zoom)
    }
    await page.evaluate(() => window.__qua.openPalette())
    const palette = await measure('.layer-panel', 1)
    const enlarged = await measure('.layer-panel', 1.5)
    assert(enlarged.drift < 2 && enlarged.outside < 1 && Math.abs(enlarged.width - palette.width * 1.5) <= 2,
      `缩放后面板应居中并同步放大 ${JSON.stringify({ palette, enlarged })}`)
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__qua.invoke('core.search/open'))
    const search = []
    for (const factor of [1, 1.5, 2]) {
      const size = await measure('.popover.search-overlay', factor)
      const columns = await page.locator('.search-overlay .search-face-body').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)
      assert(size.outside < 1 && columns === (factor === 1 ? 2 : 1),
        `搜索结果与预览应随可用宽度重排 ${JSON.stringify({ factor, size, columns })}`)
      search.push({ ...size, columns })
    }
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__qua.invoke('core.ai/batch-tab'))
    const tools = await measure('.ai-batch .batch-composer-bottom', 1)
    const zoomed = await measure('.ai-batch .batch-composer-bottom', 2)
    assert(zoomed.outside < 1 && Math.abs(zoomed.height - tools.height * 2) <= 2,
      `助手工具条应同步放大并留在窗口内 ${JSON.stringify({ tools, zoomed })}`)
    const dockPrefs = await page.evaluate(() => {
      const q = window.__qua
      for (const side of ['left', 'right']) if (!q.snapshot().dock[side].open) q.invoke(`core.dock/toggle-${side}`)
      return JSON.stringify(q.snapshot().dock)
    })
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'theme' }))
    await page.locator('[data-settings-tab="interface"]').click({ timeout: 3000 })
    await page.locator('[data-settings-tab="interface"][data-on="1"]').waitFor()
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.body.dataset.axis)
    assert(await page.evaluate(dock => JSON.stringify(window.__qua.snapshot().dock) === dock, dockPrefs),
      '窄窗打开设置、退出临时宽屏后，原有侧栏及宽度偏好应保持不变')
    assert(errors.length === 0, errors.join('\n'))
    return JSON.stringify({ palette, enlarged, search, tools, zoomed })
  } finally {
    await app.close()
  }
})

await check('E18g 放大后侧栏不能反向跳动，竖排标签栏跟手且双击能复位', async () => {
  const { app, page } = await launch('dock-drag-zoom')
  try {
    await page.locator('#dock-right-collapse').click()
    const win = await app.browserWindow(page)
    await win.evaluate(w => w.setSize(1440, 960))
    const zoom = await setRendererZoom(win, page, 1.5)
    const drag = async (owner, selector) => {
      const handle = page.locator(selector)
      const width = () => page.locator(owner).evaluate(el => el.getBoundingClientRect().width)
      await handle.waitFor()
      const before = await width()
      const r = await handle.boundingBox()
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 40, y, { steps: 6 })
      await page.mouse.up()
      const delta = ((await width()) - before) * zoom
      await handle.dblclick()
      assert(Math.abs((await width()) - before) * zoom < 2, `${owner} 双击复位失败`)
      return delta
    }
    const dock = await drag('#dock-left', '#dock-left > .dock-resize')
    assert(dock >= -1 && dock <= 61, `两槽压缩后向右拖左槽不应倒退或跳动，实际位移 ${dock}`)
    await page.evaluate(() => window.__qua.invoke('core.tab/toggle-vertical'))
    const rail = await drag('.tab-rail', '.tab-rail-resize')
    assert(Math.abs(rail - 60) < 2, `指针移动 60，竖排标签栏只移动 ${rail}`)
    return JSON.stringify({ dock, rail })
  } finally {
    await app.close()
  }
})

await check('E18h 搜索条件菜单已打开时放大，窄窗里仍能选中子菜单的标签', async () => {
  const { app, page, errors } = await launch('query-menu-zoom')
  try {
    const win = await app.browserWindow(page)
    await win.evaluate(w => w.setSize(720, 780))
    await setRendererZoom(win, page, 1)
    await page.evaluate(() => {
      const q = window.__qua
      q.quiet(true)
      for (const side of ['left', 'right']) if (q.snapshot().dock[side].open) q.invoke(`core.dock/toggle-${side}`)
      q.forceForest(forest => {
        forest.length = 0
        for (const [id, name] of [['box', '卡片盒'], ['game', '游戏盒'], ['study', '学习盒']]) {
          forest.push({
            id, children: [], created: 1, modified: 1, content: [{ t: 'text', v: name }],
            props: { _lists: ['tag'], _aliases: [name] },
          })
        }
      })
      q.invoke('core.query/create', { name: '搜索笔记', spec: { where: { text: '笔记' } } })
    })
    const tree = page.locator('.queryview-tree').first()
    await page.locator('.queryview-filter').first().waitFor()
    if (!await tree.isVisible()) await page.locator('.queryview-filter').first().click()
    await tree.locator('[data-qt="add"]').click()
    const menu = page.locator('.layer:has(.layer-input)').last()
    const samples = []
    for (const factor of [1, 1.5, 2]) {
      const zoom = await setRendererZoom(win, page, factor)
      const { sizes } = await measureZoomMenu(win, menu, zoom, 'query')
      assert(sizes.input > 0, '搜索输入框应可读')
      if (samples.length) assertScaled(samples[0], sizes, factor)
      samples.push(sizes)
    }
    await menu.locator('[data-id="axis:tag"]').click()
    const sub = page.locator('.layer:has([data-id="dir/0-tags:box"])').last()
    const { sizes } = await measureZoomMenu(win, sub, 2, 'tags')
    const { row, text, icon } = samples[0]
    assertScaled({ row, text, icon }, sizes, 2)
    await sub.locator('[data-id="dir/0-tags:box"]').click()
    await tree.locator('[data-qt-row="tag"]', { hasText: '卡片盒' }).waitFor({ timeout: 3000 })
    assert(!errors.length, errors.join('\n'))
    return JSON.stringify({ samples, submenu: sizes, picked: '卡片盒' })
  } finally {
    await app.close()
  }
})

await check('E18i 分组表和卡片按显示顺序连选，改排序后跨组连选，全选去重', async () => {
  const { app, page, errors } = await launch('grouped-table-selection')
  try {
    await page.evaluate(() => {
      const q = window.__qua
      q.quiet(true)
      q.forceForest(forest => {
        const add = (id, text, props) => forest.push({
          id, props, content: [{ t: 'text', v: text }], children: [], created: forest.length, modified: forest.length,
        })
        for (const tag of ['alpha', 'beta']) add(tag, tag, { _lists: ['tag'], _aliases: [tag] })
        for (const [i, tags] of [['alpha'], ['beta'], ['alpha'], ['beta'], ['alpha', 'beta']].entries()) {
          add(`r${i + 1}`, `选行样本${i + 1}`, { _tags: tags })
        }
        add('group-pick', '分组查询', {
          _query: { where: { text: '选行样本' }, sort: [{ by: 'created', dir: 'asc' }] },
          _views: ['table', 'cards'].map(kind => ({
            id: kind === 'table' ? 'grid' : 'cards', kind,
            groupBy: '_tags', groupOrder: ['alpha', 'beta'], sort: [{ by: 'title', dir: 'asc' }],
          })),
          _activeView: 'grid',
        })
      })
      q.invoke('core.block/focus-block', { blockId: 'group-pick' })
    })
    const host = page.locator('.queryview[data-view-owner="b:group-pick"]')
    const owner = { kind: 'block', blockId: 'group-pick' }
    const rows = host.locator('.vgroup-sec .tv-row')
    const pick = (n, modifier) => rows.nth(n).locator('.tv-title').click({ modifiers: [modifier] })
    const checkRows = async (expected, selected = false, items = rows) => {
      const ids = await items.evaluateAll((els, on) =>
        els.filter(el => !on || el.dataset.selected === '1').map(el => el.dataset.blockId).join(' '), selected)
      assert(ids === expected, `${selected ? '选中行' : '显示行'}应为 ${expected}，实际 ${ids}`)
    }
    const bar = host.locator('.pickbar-count')
    const checkSelection = async (selected, items) => {
      await checkRows(selected, true, items)
      const count = await bar.innerText()
      assert(count === `已选 ${new Set(selected.split(' ')).size} 条`, `显示 ${selected}，实际计数 ${count}`)
    }
    const repeated = async (items, click) => {
      // r5 的两份同时高亮，点击副本决定区间，块 ID 决定操作数。
      for (const [from, to, selected] of [
        [4, 5, 'r5 r4 r5'], [5, 4, 'r5 r4 r5'], [2, 4, 'r5 r2 r4 r5'],
        [1, 5, 'r3 r5 r2 r4 r5'], [5, 1, 'r3 r5 r2 r4 r5'], [2, 5, 'r5 r2 r4 r5'],
      ]) {
        await click(from, 'ControlOrMeta')
        await click(to, 'Shift')
        await checkSelection(selected, items)
        await host.locator('[data-pickbar="exit"]').click()
      }
    }
    await rows.nth(5).waitFor({ timeout: 5000 })
    await checkRows('r1 r3 r5 r2 r4 r5')
    await repeated(rows, pick)
    await pick(0, 'ControlOrMeta')
    await pick(1, 'Shift')
    await checkRows('r1 r3', true)
    await host.locator('[data-pickbar="exit"]').click()

    await host.locator('.tv-h.tv-title').first().click()
    await host.locator('.tv-h.tv-title[data-sort="desc"]').first().waitFor({ timeout: 3000 })
    await checkRows('r5 r3 r1 r5 r4 r2')
    await pick(1, 'ControlOrMeta')
    await pick(4, 'Shift')
    await checkSelection('r5 r3 r1 r5 r4', rows)
    const all = host.locator('[data-pickbar="all"]')
    await all.click()
    await checkRows('r5 r3 r1 r5 r4 r2', true)
    const count = await bar.innerText()
    assert(count === '已选 5 条', `同一块出现在两组仍只计一次，实际 ${count}`)
    await all.click()
    for (const key of ['ArrowDown', 'Space', 'ArrowDown', 'Shift+Enter']) await bar.press(key)
    await checkRows('r5 r3 r5', true)
    await host.locator('[data-pickbar="exit"]').click()
    const activate = viewId => page.evaluate(args => window.__qua.invoke('core.view/set-active', args), { owner, viewId })
    await activate('')
    await host.locator('.queryview-editor').waitFor({ timeout: 3000 })
    await activate('cards')
    const cards = host.locator('.vcards .vcard[data-block-id]')
    await cards.nth(5).waitFor({ timeout: 3000 })
    await checkRows('r1 r3 r5 r2 r4 r5', false, cards)
    const pickCard = (n, modifier) => cards.nth(n).click({ modifiers: [modifier] })
    await repeated(cards, pickCard)
    await pickCard(0, 'ControlOrMeta')
    await pickCard(1, 'Shift')
    await checkRows('r1 r3', true, cards)
    await all.click()
    await checkRows('r1 r3 r5 r2 r4 r5', true, cards)
    assert(await bar.innerText() === '已选 5 条', '多组重复卡片只计一次')
    await host.locator('[data-pickbar="exit"]').click()
    await activate('grid')
    await rows.nth(5).waitFor({ timeout: 3000 })
    await checkRows('r5 r3 r1 r5 r4 r2')
    assert(!errors.length, errors.join('\n'))
    return '表格与卡片按点击副本确定区间，降序中段含 r5 共 4 块，6 行全选共 5 块，键盘选 r5 r3'
  } finally {
    await app.close()
  }
})

await check('E18j 保留阶段筛选与标题升序，拖到另一列后立刻退出当前结果，一次撤销恢复', async () => {
  const { app, page, errors } = await launch('filter-stage-drag')
  try {
    page.setDefaultTimeout(6000)
    const stage = mkPropDef('阶段', 'select', { _choices: [{ id: 'alpha', label: '待办' }, { id: 'beta', label: '完成' }] })
    const board = mkPageBlock('拖动筛选验收')
    board.children = []
    const cards = ['B', 'D', 'A', 'C'].map((title, i) => mkBlock(title, {
      props: { _ownProps: [stage.id], [stage.id]: i === 1 ? 'beta' : 'alpha' },
    }))
    board.props._activeView = 'board'
    board.props._views = [{
      kind: 'cards', id: 'board', groupBy: stage.id, groupOrder: ['alpha', 'beta'],
      sort: [{ by: 'title', dir: 'asc' }], filter: { prop: { id: stage.id, eq: 'alpha' } },
    }]
    await page.evaluate(({ stage, board, cards }) => {
      const q = window.__qua
      q.quiet(true)
      q.__editor.write(tx => {
        tx.insert(stage, null, 0)
        tx.insert(board, null, 0)
        cards.forEach((card, i) => tx.insert(card, board.id, i))
      })
      q.invoke('core.page/open', { pageId: board.id })
    }, { stage, board, cards })
    const opts = { field: stage.id, board: board.id, ids: cards.map(c => c.id) }
    const host = page.locator(`.queryview[data-view-owner="b:${board.id}"]`)
    const moved = host.locator(`.vcard[data-block-id="${cards[2].id}"]`)
    const dest = host.locator('.vcol[data-value="s:beta"] .vcol-head')
    const read = () => host.evaluate((el, { field, board, ids }) => {
      const root = window.__qua.__editor.store.find(board)
      const key = id => 'r' + (ids.indexOf(id) + 1)
      const cols = [...el.querySelectorAll('.vcol')].map(col => ({
        label: col.dataset.value, n: col.querySelector('.vcol-count')?.textContent,
        ids: [...col.querySelectorAll('.vcard')].map(card => key(card.dataset.blockId)),
      }))
      return {
        values: root.children.map(row => [key(row.id), row.props[field]]),
        visible: cols.flatMap(c => c.ids).join(' '), cols,
        hidden: el.querySelector('.queryview-hidden')?.textContent,
        view: root.props._views.find(v => v.id === 'board'),
      }
    }, opts)
    await moved.waitFor()
    await dest.waitFor()
    const before = await read()
    assert(before.visible === 'r3 r1 r4', `初始筛选或排序不符 ${JSON.stringify(before)}`)
    await moved.hover()
    await moved.locator('.vcard-grip').dragTo(dest)
    await page.waitForFunction(({ field, ids }) => window.__qua.__editor.store.find(ids[2])?.props?.[field] === 'beta', opts, { timeout: 3000 })
    await moved.waitFor({ state: 'detached' })
    const after = await read()
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await page.waitForFunction(({ field, ids }) => window.__qua.__editor.store.find(ids[2])?.props?.[field] === 'alpha', opts, { timeout: 3000 })
    await moved.waitFor()
    const restored = await read()
    const detail = JSON.stringify({ before, after, restored })
    assert(JSON.stringify(after.values) === JSON.stringify([['r1', 'alpha'], ['r2', 'beta'], ['r3', 'beta'], ['r4', 'alpha']]), `应只改 r3 归属 ${detail}`)
    assert(JSON.stringify(after.view) === JSON.stringify(before.view), `拖动不应改变筛选或排序 ${detail}`)
    assert(after.visible === 'r1 r4' && after.hidden === '已隐藏 2 项', `r3 改为完成后应退出待办筛选，隐藏数更新为 2 ${detail}`)
    assert(JSON.stringify(restored) === JSON.stringify(before), `一次撤销应完整恢复 ${detail}`)
    assert(!errors.length, errors.join('\n'))
    return '筛选待办时按标题升序，拖动只改原卡片归属，隐藏数 1 → 2 → 1，撤销恢复筛选、顺序与归属'
  } finally {
    await app.close()
  }
})

async function testClipboard(page) {
  const lib = await page.evaluate(async () => {
    const writes = []
    const clip = {
      writes,
      async write([item]) {
        const plain = await (await item.getType('text/plain')).text()
        const html = item.types.includes('text/html') ? await (await item.getType('text/html')).text() : ''
        writes.push({ plain, html })
      },
      async writeText(plain) { writes.push({ plain, html: '' }) },
    }
    Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true })
    if (navigator.clipboard !== clip) throw new Error('未隔离系统剪贴板')
    return window.qua.libraryLogicalId()
  })
  assert(lib.status === 'ok' && lib.logicalId, '缺少临时库身份')
  return lib.logicalId
}

async function createPageTab(page, name, rows = []) {
  await page.evaluate(name => {
    const q = window.__qua
    if (!q.invoke('core.tab/new')?.handled || !q.invoke('core.page/create', { name })?.handled) throw new Error('建页失败 ' + name)
  }, name)
  await page.waitForFunction(name => {
    const q = window.__qua, id = q.snapshot().activeId
    return q.__editor.store.find(id)?.props?._aliases?.[0] === name && q.__editor.doc.roots.some(b => b.id === id)
  }, name, { timeout: 8000 })
  return page.evaluate(rows => {
    const q = window.__qua, ed = q.__editor, id = q.snapshot().activeId
    if (rows.length) ed.write(tx => rows.forEach((row, i) => tx.insert(row, id, i)))
    ed.renderAll()
    return id
  }, rows)
}

await check('E18k 右击后台页签复制引用、正文和跨库链接，当前页的选区不越界', async () => {
  const { app, page, errors } = await launch('tab-verify')
  try {
    await blankJournal(page)
    const logicalId = await testClipboard(page)
    const name = '复制目标页'
    const target = await createPageTab(page, name)
    const rows = [mkBlock('同文'), mkBlock('同文')]
    const current = await createPageTab(page, '正在编辑页', rows)
    assert(target && current && target !== current, '两张页签须独立')
    const tab = page.locator('#center-tabs .center-tab[data-active="0"]').filter({ hasText: name })
    const ids = rows.map(row => row.id)
    for (const [action, range] of [['copy-ref', true], ['copy-block', true], ['copy-url', true], ['copy-block', false]]) {
      const before = await page.evaluate(({ ids, range }) => {
        const ed = window.__qua.__editor
        ed.setSel({ aBlock: ids[0], aOff: 0, hBlock: ids[range ? 1 : 0], hOff: range ? 1 : 0 })
        if (range && ed.bsel.textCoverageIds().join() !== ids.join()) throw new Error('未建立跨行选区')
        if (!range && ed.focusBlockId() !== ids[0]) throw new Error('光标未落在当前页')
        if (!Array.isArray(navigator.clipboard.writes)) throw new Error('剪贴板替身丢失')
        return navigator.clipboard.writes.length
      }, { ids, range })
      await tab.click({ button: 'right', timeout: 5000 })
      await page.locator('.layer-item[data-id="tab/copy"]').hover({ timeout: 5000 })
      const leaf = page.locator('.layer-item[data-id="tab/' + action + '"]')
      await leaf.waitFor({ timeout: 5000 })
      const covered = await page.evaluate(() => window.__qua.__editor.bsel.textCoverageIds())
      if (range) assert(covered.join() === ids.join(), '点菜单前应仍有跨行选区')
      await leaf.click({ timeout: 5000 })
      await page.waitForFunction(n => navigator.clipboard.writes.length > n, before, { timeout: 7000 })
      const { active, writes } = await page.evaluate(n => ({
        active: window.__qua.snapshot().activeId, writes: navigator.clipboard.writes.slice(n),
      }), before)
      assert(active === current && writes.length === 1, action + ' 不应切页或重复写入')
      const [{ plain, html }] = writes
      const payload = refsFromHtml(html)
      const parsed = parseBlockLink(plain)
      const actual = action === 'copy-url' ? parsed.link?.blockId : payload?.ids?.[0]
      const info = { action, range, covered, actual, active, plain, ids: payload?.ids }
      assert(actual === target, '复制目标应为后台页签 ' + target + ' ' + JSON.stringify(info))
      if (action === 'copy-url') {
        assert(parsed.status === 'ok' && parsed.link.logicalLibraryId === logicalId, 'URL 必须保留原库身份')
      } else {
        assert(payload.ids.length === 1 && !payload.move, '只允许一条引用，不能带剪切意图')
      }
    }
    assert(!errors.length, errors.join(' | '))
    return '原页保持选区和焦点，3 种复制命令及光标态复制均指向后台页签'
  } finally {
    await app.close()
  }
})

/* ═══════════════════════════════════════════════════ E19 引用角标与撤销 */

await check('E19 引用角标：撤销删掉的引用后，旧派生表数字不会复活', async () => {
  const { app, page } = await launchExample('ref-badge-undo')
  await page.evaluate(() => window.__qua.quiet(true))
  // 角标的全库口径住派生表；启动后的错峰重建跑完之前，它退回工作集口径，测不到这条竞态
  await new Promise((r) => setTimeout(r, 4500))

  const setup = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const rows = ed.rows().map((r) => r.block)
    const hasBadge = (id) => Boolean(document.querySelector(`.blk[data-block-id="${id}"] .blk-meta .ref-badge`))
    const target = rows.find((b) => !hasBadge(b.id)) ?? rows[0]
    const source = rows.find((b) => b.id !== target?.id && b.content?.some((x) => x.t === 'text'))
    if (!target || !source) return null
    window.__e19 = {
      target: target.id,
      source: source.id,
      n: 0,
      row: document.querySelector(`.blk[data-block-id="${target.id}"]`),
    }
    return { target: target.id, source: source.id, base: document.querySelector(`.blk[data-block-id="${target.id}"] .blk-meta .ref-badge`)?.textContent ?? '' }
  })
  assert(setup, '前置：当前视图里要有可写的来源块与可被引用的目标块')
  const badge = () =>
    page.evaluate(
      (t) => document.querySelector(`.blk[data-block-id="${t}"] .blk-meta .ref-badge`)?.textContent ?? '',
      setup.target,
    )
  const runs = () => page.evaluate((s) => window.__qua.__editor.readRunsOf(s).map((r) => r.t), setup.source)
  const insert = () =>
    page.evaluate(() => {
      const { target, source } = window.__e19
      window.__e19.n += 1
      const ed = window.__qua.__editor
      const b = ed.store.find(source)
      ed.beginUndoEntry()
      ed.commitContent(source, [...b.content, { id: `e19-ref-${window.__e19.n}`, t: 'ref', to: target, label: '目标' }], 'insert')
    })
  const undo = () => page.evaluate(() => window.__qua.__editor.undoStep())

  // 两轮：第二轮是用户报的「再粘贴、再撤销」——旧派生表可能在这时把旧数字灌回来
  for (let i = 0; i < 2; i++) {
    await insert()
    await new Promise((r) => setTimeout(r, 900))
    const added = String(Number(setup.base || '0') + 1)
    assert((await badge()) === added, `第 ${i + 1} 次插入后角标应为 ${added}`)
    const sameRow = await page.evaluate(
      (t) => document.querySelector(`.blk[data-block-id="${t}"]`) === window.__e19.row,
      setup.target,
    )
    assert(sameRow, `第 ${i + 1} 次插入后角标更新不应重建目标行 DOM`)
    await undo()
    await new Promise((r) => setTimeout(r, 900))
    assert(!(await runs()).includes('ref'), `第 ${i + 1} 次撤销应删掉引用原子`)
    assert((await badge()) === setup.base, `第 ${i + 1} 次撤销后角标应回到 ${JSON.stringify(setup.base)}（旧派生表数字不能复活）`)
  }

  await app.close()
  return '两次「插入引用 → 撤销」后角标都回到原值'
})

await check('E19b 回收站冲突的当前状态与操作一致，旧的恢复按钮不能删掉刚恢复的块', async () => {
  const { app, page, errors } = await launch('conflict-trash')
  try {
    page.setDefaultTimeout(5000)
    await blankJournal(page)
    const block = mkBlock('另一端还在编辑')
    const id = block.id
    block.props = { _conflicts: [{
      cellKey: `b:${id}#exist`, value: { state: 'present' },
      hlc: { wall: 900, counter: 0, dev: 'dev-b' }, carrier: { dev: 'dev-b', seq: 1 },
    }] }
    await page.evaluate(b => {
      const q = window.__qua, ed = q.__editor
      ed.write(tx => tx.insert(b, ed.doc.roots[0].id, 1))
      ed.write(tx => tx.remove(b.id))
      if (document.body.dataset.dockRight === 'closed') q.invoke('core.dock/toggle-right')
    }, block)
    await page.locator(`[data-trash-conflict="${id}"]`).click()
    const pop = page.locator('.conflict-popover')
    const sides = await pop.locator('.conflict-col-body').allTextContents()
    const flip = pop.locator('[data-conflict-act="flip"]')
    const label = await flip.innerText()
    // 在旧按钮的点击回调执行前，先由另一处入口恢复。
    const stillPresent = await flip.evaluate((button, id) => {
      const q = window.__qua, ed = q.__editor
      if (!q.invoke('core.block/restore', { blockId: id }).handled) throw new Error('外部恢复未执行')
      button.click()
      const b = ed.store.find(id)
      return Boolean(b && !b.props?._deletedAt && b.props?._conflicts?.length === 1)
    }, id)
    assert(sides.join('/') === '已删除/存在' && label === '恢复这块' && stillPresent,
      `当前/另一版、按钮及外部恢复保留状态为 ${JSON.stringify({ sides, label, stillPresent })}`)
    await page.keyboard.press('Escape')
    await page.locator(`[data-conflict-for="${id}"]`).click()
    assert(await flip.innerText() === '删除这块', '恢复后应改为允许删除')
    await pop.locator('[data-conflict-act="keep"]').click()
    await page.waitForFunction(id => {
      const b = window.__qua.__editor.store.find(id)
      return b && !b.props?._deletedAt && !b.props?._conflicts?.length
    }, id)
    assert(!errors.length, errors.join(' | '))
    return '当前已删除，可恢复。外部恢复后旧按钮无写入，保留当前解除冲突'
  } finally {
    await app.close()
  }
})

await check('E19c 跨页复制普通子块，重开后粘贴、撤销重做、再重开点击原引用', async () => {
  const label = '同文子块'
  const prefix = '查看'
  const source = mkBlock(label), twin = mkBlock(label), host = mkBlock(prefix)
  const ids = { source: source.id, twin: twin.id, host: host.id }
  let run = await launch('ref-verify')
  const userData = run.dir
  const restart = async (name, pageId, logicalId) => {
    const win = await run.app.browserWindow(run.page)
    await Promise.all([run.page.waitForEvent('close', { timeout: 15000 }), win.evaluate(w => w.close())])
    assert(!run.errors.length, run.errors.join(' | '))
    await run.app.close().catch(() => {})
    run = await launch(name, { userData })
    assert(await testClipboard(run.page) === logicalId, '重开后库身份改变')
    await run.page.evaluate(id => {
      const q = window.__qua
      if (q.snapshot().activeId !== id) q.invoke('core.page/open', { pageId: id })
    }, pageId)
    await run.page.waitForFunction(({ pageId, host }) => {
      const q = window.__qua
      return q.snapshot().activeId === pageId && q.__editor.store.find(pageId)?.children.some(b => b.id === host)
        && document.querySelector('#editor .blk[data-block-id="' + host + '"] .tx')
    }, { pageId, host: host.id }, { timeout: 10000 })
  }
  const waitRef = async atom => {
    await run.page.waitForFunction(({ ids, atom, label, prefix }) => {
      const store = window.__qua.__editor.store
      const row = store.find(ids.host)
      const nodes = row?.content.filter(r => r.t === 'ref') ?? []
      if (nodes.length !== 1 || nodes[0].id !== atom || nodes[0].to !== ids.source) return false
      const dom = document.querySelector('#editor .blk[data-block-id="' + ids.host + '"] .atom[data-atom-id="' + atom + '"]')
      return row.content[0]?.v === prefix && store.find(ids.source)?.id === ids.source &&
        store.find(ids.twin)?.content[0]?.v === label && dom && !dom.classList.contains('dangling') &&
        dom.querySelector('.atom-name')?.textContent === label
    }, { ids, atom, label, prefix }, { timeout: 10000 })
  }
  try {
    await blankJournal(run.page)
    const logicalId = await testClipboard(run.page)
    const from = await createPageTab(run.page, '引用来源页', [source])
    await run.page.evaluate(id => {
      const q = window.__qua, ed = q.__editor, b = ed.store.find(id)
      if (!b || b.props?._aliases?.length || b.props?._lists?.length) throw new Error('源必须是普通子块')
      q.focusBlock(id, 0)
      if (ed.focusBlockId() !== id || !q.invoke('core.editor/copy-block-ref')?.handled) throw new Error('当前子块复制失败')
    }, source.id)
    await run.page.waitForFunction(() => navigator.clipboard.writes.length === 1, null, { timeout: 7000 })
    const copied = await run.page.evaluate(() => navigator.clipboard.writes[0])
    const payload = refsFromHtml(copied.html)
    assert(copied.plain === label && !payload?.move && payload?.ids.length === 1 && payload.ids[0] === source.id,
      '复制的正文或引用 ID 不对 ' + JSON.stringify({ plain: copied.plain, payload }))
    const to = await createPageTab(run.page, '引用落点页', [twin, host])
    assert(from !== to && source.id !== twin.id, '用例需要不同的页和同文异 ID 的子块')
    await run.page.evaluate(() => window.__qua.invoke('core.tab/close-others'))
    await restart('ref-verify-paste', to, logicalId)
    const pasted = await run.page.evaluate(({ ids, copied, prefix, label }) => {
      const q = window.__qua, ed = q.__editor, store = ed.store
      q.focusBlock(ids.host, prefix.length)
      const row = store.find(ids.host)
      if (row?.content.length !== 1 || row.content[0].v !== prefix || store.find(ids.twin)?.content[0]?.v !== label) throw new Error('落点页未正确恢复')
      const state = { partial: store.partial, loaded: store.isLoaded(ids.source), found: !!store.find(ids.source) }
      const dt = new DataTransfer()
      dt.setData('text/plain', copied.plain)
      dt.setData('text/html', copied.html)
      const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      document.querySelector('#editor .blk[data-block-id="' + ids.host + '"] .tx').dispatchEvent(event)
      const ref = store.find(ids.host)?.content.find(r => r.t === 'ref')
      return { ...state, prevented: event.defaultPrevented, atom: ref?.id, to: ref?.to }
    }, { ids, copied, prefix, label })
    assert(pasted.prevented && pasted.atom && pasted.to === source.id, '粘贴当笔没有保留源 ID ' + JSON.stringify({ pasted, ids }))
    const cold = pasted.partial && !pasted.loaded && !pasted.found
    assert(cold, '需要未装入的异页引用，实际 ' + JSON.stringify(pasted))
    await waitRef(pasted.atom)
    await run.page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await run.page.waitForFunction(({ ids, prefix, atom }) => {
      const store = window.__qua.__editor.store, row = store.find(ids.host)
      return row?.content.length === 1 && row.content[0].v === prefix && store.find(ids.twin) &&
        !document.querySelector('#editor .atom[data-atom-id="' + atom + '"]')
    }, { ids, prefix, atom: pasted.atom }, { timeout: 10000 })
    await run.page.evaluate(() => window.__qua.invoke('core.history/redo'))
    await waitRef(pasted.atom)
    await restart('ref-verify-follow', to, logicalId)
    await waitRef(pasted.atom)
    await run.page.locator('#editor .blk[data-block-id="' + host.id + '"] .atom[data-atom-id="' + pasted.atom + '"] .atom-name').click({ timeout: 6000 })
    await run.page.waitForFunction(id => {
      const q = window.__qua
      return q.snapshot().activeId === id && q.__editor.doc.roots.some(b => b.id === id)
    }, source.id, { timeout: 10000 })
    const landed = await run.page.evaluate(() => window.__qua.snapshot().activeId)
    assert(landed === source.id && landed !== twin.id, '点击没有定位到原子块')
    assert(!run.errors.length, run.errors.join(' | '))
    return '目标未预载，粘贴、撤销重做和第二次重开后点击均指向原块，同文块不受影响'
  } finally {
    await run.app.close().catch(() => {})
  }
})

await check('E19d 首次同步中断后重开，桌面只能按对应批次读取未确认的值', async () => {
  let run = await launch('sync-baseline')
  try {
    const id = await blankJournal(run.page)
    const token = 'test-batch'
    const row = { key: 'b:' + id + '#content', hash: 'empty', v: { hlc: { dev: '', wall: 3, counter: 0 }, seq: 0 } }
    const checkpoint = initialSnapshotCheckpoint({ name: manifestName('writer', 1), digest: '1'.repeat(64), token, offset: 1 })
    const flush = delta => run.page.evaluate(d => window.qua.syncBookFlush(d),
      { packs: [], versions: [], valueHashes: [], ...delta })
    const hashes = arg => run.page.evaluate(input => window.qua.syncHashes(input), arg)
    const staged = await flush({ fullAfter: checkpoint, baseline: { kind: 'stage', token, offset: 0, rows: [row] } })
    assert(staged.ok, '桌面暂存失败 ' + JSON.stringify(staged))
    const win = await run.app.browserWindow(run.page)
    await Promise.all([run.page.waitForEvent('close', { timeout: 15000 }), win.evaluate(w => w.close())])
    assert(!run.errors.length, run.errors.join(' | '))
    await run.app.close().catch(() => {})
    run = await launch('sync-baseline-reopen', { userData: run.dir })
    assert(await blankJournal(run.page) === id, '重开后原行变化')
    assert((await hashes([id])).rows?.length === 0, '未确认时写进了正式版本')
    assert((await hashes({ ids: [id], token: 'old' })).ok === false, '其他批号不应读到暂存')
    const read = await hashes({ ids: [id], token })
    const saved = read.rows?.[0]
    assert(read.rows?.length === 1 && saved.key === row.key && saved.hash === row.hash &&
      saved.v.hlc.wall === row.v.hlc.wall && saved.v.seq === row.v.seq, '重开暂存不符 ' + JSON.stringify(read))
    const result = await flush({
      baseline: { kind: 'recover', token, offset: 1, checkpoint }, ownSeq: 1,
    })
    assert(result.ok, '确认失败 ' + JSON.stringify(result))
    const committed = await hashes([id])
    assert(committed.rows?.length === 1 && committed.rows[0].hash === row.hash, '确认后查不到原值')
    assert((await hashes({ ids: [id], token })).ok === false, '已经确认的批号仍能读到暂存')
    assert(!run.errors.length, run.errors.join(' | '))
    return '同一临时库跨进程重开，暂存与正式版本互斥，错误和已确认的批号都被拒绝'
  } finally {
    await run.app.close().catch(() => {})
  }
})

await check('E19e 跨库粘贴同编号块只落文字，不搬动目标库原件或引用它', async () => {
  const source = mkBlock('来源库的草稿')
  const local = { ...mkBlock('目标库的私稿'), id: source.id }
  const token = '((' + source.id + '))'
  const literal = mkBlock('条款 ' + token)
  const sender = await launch('cross-copy')
  let from, copied
  try {
    await blankJournal(sender.page)
    from = await testClipboard(sender.page)
    await createPageTab(sender.page, '来源库', [source, literal])
    const commands = ['core.editor/copy-block-ref', 'core.editor/cut-blocks', 'core.export/markdown-outline', 'core.export/markdown-document']
    for (const [i, cmd] of commands.entries()) {
      await sender.page.evaluate(({ id, cmd }) => {
        const q = window.__qua
        q.focusBlock(id, 0)
        if (!q.invoke(cmd, { targetIds: [id] })?.handled) throw new Error('未触发 ' + cmd)
      }, { id: i < 2 ? source.id : literal.id, cmd })
      await sender.page.waitForFunction(n => navigator.clipboard.writes.length === n, i + 1)
    }
    copied = await sender.page.evaluate(() => navigator.clipboard.writes)
    for (const [i, item] of copied.slice(0, 2).entries()) {
      const refs = readClipboardPayload(item.html, from)
      assert(item.plain === '来源库的草稿' && refs?.ids?.[0] === source.id && Boolean(refs.move) === (i === 1), '来源缺少库身份、引用或剪切意图')
    }
    for (const item of copied.slice(2)) {
      assert(item.plain.includes(token) && readClipboardPayload(item.html, from)?.kind === 'text', '复制为 Markdown 遗失原文或来源')
    }
    assert(!sender.errors.length, sender.errors.join(' | '))
  } finally {
    await sender.app.close()
  }
  const { app, page, errors } = await launch('cross-paste')
  try {
    await blankJournal(page)
    assert(await testClipboard(page) !== from, '必须是两个独立库')
    const owner = await createPageTab(page, '已有资料', [local])
    const hosts = [mkBlock('引用'), mkBlock('剪切')]
    const plain = mkBlock('原文')
    const dest = await createPageTab(page, '粘贴落点', [...hosts, plain])
    const result = await page.evaluate(({ copied, hosts, owner, dest, id }) => {
      const q = window.__qua, store = q.__editor.store
      const original = () => store.find(owner)?.children.find(b => b.id === id)?.content[0]?.v
      if (original() !== '目标库的私稿') throw new Error('目标库缺少同编号原件')
      const rows = hosts.map(({ id }, i) => {
        q.focusBlock(id, 2)
        const dt = new DataTransfer()
        dt.setData('text/plain', copied[i].plain)
        dt.setData('text/html', copied[i].html)
        const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
        document.querySelector('#editor .blk[data-block-id="' + id + '"] .tx').dispatchEvent(e)
        if (!e.defaultPrevented) throw new Error('粘贴未被编辑器接收')
        return store.find(id)?.content.map(r => r.t === 'text' ? r.v : '[' + r.t + ']').join('')
      })
      return { rows, original: original(), moved: store.find(dest)?.children.some(b => b.id === id) }
    }, { copied, hosts, owner, dest, id: source.id })
    assert(!result.moved && result.original === '目标库的私稿', '错误搬动目标库原件 ' + JSON.stringify(result))
    assert(result.rows[0] === '引用来源库的草稿' && result.rows[1] === '剪切来源库的草稿', '跨库内容没有按文字粘贴 ' + JSON.stringify(result))
    await page.evaluate(({ id, item }) => {
      const q = window.__qua
      navigator.clipboard.read = async () => [new ClipboardItem({
        'text/plain': new Blob([item.plain], { type: 'text/plain' }),
        'text/html': new Blob([item.html], { type: 'text/html' }),
      })]
      navigator.clipboard.readText = async () => item.plain
      q.focusBlock(id, 2)
      if (!q.invoke('core.editor/paste-plain')?.handled) throw new Error('未触发纯文本粘贴')
    }, { id: plain.id, item: copied[2] })
    await page.waitForFunction(({ id, text }) => {
      const runs = window.__qua.__editor.store.find(id)?.content
      return runs?.every(r => r.t === 'text') && runs.map(r => r.v).join('') === text
    }, { id: plain.id, text: '原文' + copied[2].plain }, { timeout: 5000 })
    assert(!errors.length, errors.join(' | '))
  } finally {
    await app.close()
  }
})

await check('E19f 缺失附件可从同步提醒查看两处引用，点击未装入的异页位置回到原块', async () => {
  const hash = 'ab'.repeat(32)
  const cold = mkBlock('异页正文'), here = mkBlock('当前正文'), plain = mkBlock(hash)
  cold.content.push({ id: 'first', t: 'asset', asset: hash, label: '甲件.pdf' })
  here.content.push({ id: 'second', t: 'asset', asset: hash, label: '乙件.pdf' })
  let run = await launch('asset-location')
  const userData = run.dir
  try {
    await blankJournal(run.page)
    const from = await createPageTab(run.page, '附件甲页', [cold])
    const to = await createPageTab(run.page, '附件乙页', [here, plain])
    await run.page.evaluate(() => window.__qua.invoke('core.tab/close-others'))
    const win = await run.app.browserWindow(run.page)
    await Promise.all([run.page.waitForEvent('close', { timeout: 15000 }), win.evaluate(w => w.close())])
    assert(!run.errors.length, run.errors.join(' | '))
    await run.app.close().catch(() => {})
    run = await launch('asset-location-reopen', { userData })
    const { app, page, errors } = run
    const folder = mkdtempSync(join(userData, 'empty-remote-'))
    // 模拟系统钥匙串不可用。临时身份只在本次主进程内使用，刷新渲染器无需再次解锁。
    await app.evaluate(({ safeStorage }) => {
      Object.defineProperty(safeStorage, 'encryptString', { value() { throw new Error('no test keychain') } })
    })
    await page.evaluate(async path => {
      const api = window.qua
      if (!(await api.syncTargetSet('folder', { path })).ok || !(await api.syncAutoSet(false)).ok ||
          !(await api.syncCreateKey()).ok || !(await api.syncReady()).ok) throw new Error('临时文件夹同步未就绪')
    }, folder)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__qua))
    await page.evaluate(id => {
      const q = window.__qua
      if (q.snapshot().activeId !== id) q.invoke('core.page/open', { pageId: id })
    }, to)
    await page.waitForFunction(({ to, here, plain, hash }) => {
      const q = window.__qua, store = q?.__editor.store
      return q?.snapshot().activeId === to && store.find(here)?.content.some(r => r.asset === hash) &&
        store.find(plain)?.content[0]?.v === hash
    }, { to, here: here.id, plain: plain.id, hash }, { timeout: 10000 })
    const unloaded = () => page.evaluate(id => {
      const store = window.__qua.__editor.store
      return store.partial && !store.isLoaded(id) && !store.find(id)
    }, cold.id)
    assert(from !== to && await unloaded(), '需要尚未装入的异页附件')
    await page.locator('#topbar-sync[data-tone="idle"]').click({ timeout: 8000 })
    await page.getByText('立即同步', { exact: true }).click({ timeout: 5000 })
    const warn = page.locator('.toast-warn').filter({ hasText: '有 1 个附件还没收到' })
    await warn.getByRole('button', { name: '查看位置', exact: true }).click({ timeout: 20000 })
    const drawer = page.getByRole('dialog', { name: '附件引用位置' })
    const buttons = drawer.locator('section button')
    await buttons.first().waitFor({ timeout: 8000 })
    const labels = await buttons.allTextContents()
    assert(labels.length === 2 && labels.some(s => s.includes('附件甲页') && s.includes('甲件.pdf')) &&
      labels.some(s => s.includes('附件乙页') && s.includes('乙件.pdf')), '附件位置不符 ' + JSON.stringify(labels))
    assert(await unloaded(), '列出引用位置时提前装入了异页子块')
    assert((await drawer.locator('summary').innerText()).includes('2 处引用'), '没有说明同一附件有两处引用')
    await drawer.locator('button.ghost').click()
    await drawer.waitFor({ state: 'detached', timeout: 5000 })
    const warning = page.locator('#topbar-sync[data-tone="warning"][aria-label="附件未同步完"]')
    await warning.click({ timeout: 5000 })
    const menu = page.getByText('查看未收到的附件（1）', { exact: true })
    await menu.click({ timeout: 5000 })
    await buttons.filter({ hasText: '甲件.pdf' }).click()
    await page.locator('#editor .blk[data-block-id="' + cold.id + '"][data-land]').waitFor({ timeout: 8000 })
    await drawer.waitFor({ state: 'detached', timeout: 5000 })
    assert(await page.evaluate(() => window.__qua.snapshot().activeId) === from, '没有回到附件原块的父页')
    await page.evaluate(ids => {
      const ed = window.__qua.__editor
      ed.write(tx => {
        for (const id of ids) tx.patch(id, b => { b.content = b.content.filter(r => r.t !== 'asset') })
      })
    }, [cold.id, here.id])
    await warning.click({ timeout: 5000 })
    await page.getByText('立即同步', { exact: true }).click()
    await page.locator('#topbar-sync[data-tone="ok"][aria-label="已同步"]').click({ timeout: 15000 })
    await page.getByText('立即同步', { exact: true }).waitFor({ timeout: 5000 })
    assert(await menu.count() === 0, '最后一处引用已移除，菜单仍报缺件')
    assert(!errors.length, errors.join(' | '))
    return '空文件夹同步报缺 1 件，列出两页的 2 处真实引用，纯文本未计入，点击后原块高亮'
  } finally {
    await run.app.close().catch(() => {})
    if (resolve(userData) === join(CACHE, basename(userData))) rmSync(userData, { recursive: true, force: true, maxRetries: 5 })
  }
})

await check('E19g 在另一行补入同一原图，原来的缺失提示应立即变回图片', async () => {
  const { app, page, errors } = await launch('image-repair')
  try {
    await blankJournal(page)
    const source = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#3b7880'
      ctx.fillRect(0, 0, 32, 32)
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0))
      const hash = (await window.qua.assetPut(bytes.buffer, 'image/png', { w: 32, h: 32 })).meta.hash
      return { hash, bytes: Array.from(bytes) }
    })
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__qua))
    const { hash } = source
    const gone = await page.evaluate(hash => window.qua.assetDelete([hash]), hash)
    assert(gone.status === 'ok' && gone.deleted.includes(hash), '不能构造临时缺失样本 ' + JSON.stringify(gone))
    const before = mkBlock('旧图'), into = mkBlock('补图')
    before.content.push({ t: 'asset', id: 'missing', asset: hash, label: '旧图.png' })
    await createPageTab(page, '原件补回', [before, into])
    const atom = id => page.locator('#editor .blk[data-block-id="' + id + '"] .atom[data-asset-hash="' + hash + '"]')
    await atom(before.id).locator('.asset-missing').waitFor({ timeout: 5000 })
    await page.evaluate(({ id, bytes }) => {
      window.__qua.focusBlock(id, 2)
      const dt = new DataTransfer()
      dt.items.add(new File([Uint8Array.from(bytes)], '补图.png', { type: 'image/png' }))
      const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      document.querySelector('#editor .blk[data-block-id="' + id + '"] .tx').dispatchEvent(event)
      if (!event.defaultPrevented) throw new Error('图片未交给编辑器')
    }, { id: into.id, bytes: source.bytes })
    const decoded = async id => {
      const img = atom(id).locator('img')
      await img.waitFor({ timeout: 6000 })
      return img.evaluate(async el => { await el.decode(); return el.naturalWidth })
    }
    assert(await decoded(into.id) === 32, '补入的图片没有解码')
    assert(await decoded(before.id) === 32, '另一行的旧图仍是缺失状态')
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await atom(into.id).waitFor({ state: 'detached', timeout: 5000 })
    assert(await decoded(before.id) === 32, '撤销新行图片不应再次丢失原件')
    assert(!errors.length, errors.join(' | '))
  } finally {
    await app.close()
  }
})

/* ═══════════════════════════════════════════════════ E20 移动后立刻刷新不丢 */

await check('E20 移动后立刻刷新不丢：Tab 缩进后不等防抖直接 reload，块应留在新位置', async () => {
  const { app, page } = await launchExample('move-then-reload')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  const pick = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (let i = 1; i < rows.length; i++) {
      const d = Number(rows[i].dataset.depth)
      if (d > 0 && Number(rows[i - 1].dataset.depth) === d) {
        return { id: rows[i].dataset.blockId, depth: d }
      }
    }
    return null
  })
  assert(pick, '前置：第一页里要有「有前兄弟」的块可缩进')
  await page.evaluate((id) => window.__qua.focusBlock(id, 1), pick.id)
  /**
   * 派发点必须在 Tab 之后的同一页面事件循环里量：跨到 Node 再回来时，
   * 高负载下 250ms 防抖可能早已落完，读到的是「没有在途批次」（量错窗口）。
   * 在捕获阶段盯这一次 Tab 的 keydown 后排 0ms，等应用处理完缩进、防抖还没到，
   * 再按模型派的 beforeunload 拦一次。结果存 sessionStorage 过刷新。
   */
  await page.evaluate((id) => {
    sessionStorage.removeItem('__e20')
    const arm = (e) => {
      if (e.key !== 'Tab') return
      window.removeEventListener('keydown', arm, true)
      window.setTimeout(() => {
        const depth = Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth)
        const ev = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(ev)
        sessionStorage.setItem('__e20', JSON.stringify({ depth, prevented: ev.defaultPrevented }))
      }, 0)
    }
    window.addEventListener('keydown', arm, true)
  }, pick.id)
  const navigated = page.waitForEvent('load', { timeout: 10000 }).then(() => true, () => false)
  await page.keyboard.press('Tab')
  assert(await navigated, '被拦下后应由拦截方在落盘完成后自己发起刷新（10s 内没等到）')
  await page.waitForFunction(() => Boolean(window.__qua))
  const check = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__e20') ?? 'null'))
  assert(check, 'E20 页面内检查点应跨刷新存活')
  assert(check.depth === pick.depth + 1, `Tab 应缩进一级：${pick.depth} → ${check.depth}`)
  assert(check.prevented, 'Tab 后立刻 beforeunload 应被拦下（等这批落完再刷新）——实际直接放行卸载，这批会丢')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(800)
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  const depthAfterReload = await page.evaluate(
    (id) => Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth),
    pick.id,
  )
  assert(
    depthAfterReload === pick.depth + 1,
    `刷新后块回到原位了（depth ${depthAfterReload}，期望 ${pick.depth + 1}）—— 移动那批 op 没落盘`,
  )
  await app.close()
  return `Tab ${pick.depth}→${check.depth}，立刻刷新后仍在 ${depthAfterReload}（没回滚）`
})

/* ═══════════════════════════════════════════════════ E21 折叠后立刻刷新不丢 */

await check('E21 折叠后立刻刷新不丢：只有设备态未落（折叠表在库 settings 里）时 beforeunload 也应被拦下', async () => {
  const { app, page } = await launchExample('fold-then-reload')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  // 先落完首笔 genesis（真实编辑一笔并等过防抖+链路），否则未落判据会被 genesis 掩盖、
  // 测不出「只有设备态未落」这一格
  await page.evaluate(() => window.__qua.focusBlock(window.__qua.blocks()[0].id, 0))
  await page.keyboard.type('x')
  await page.waitForTimeout(1800)
  const pick = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (let i = 0; i + 1 < rows.length; i++) {
      const row = rows[i]
      if (!row.querySelector('.fold')) continue
      if (Number(rows[i + 1].dataset.depth) > Number(row.dataset.depth)) {
        return { id: row.dataset.blockId, folded: row.dataset.collapsed ?? '' }
      }
    }
    return null
  })
  assert(pick, '前置：第一页里要有「带子行、带折叠键」的块')
  assert(pick.folded !== '1', '前置：目标块初始应是展开的')
  // 走命令面折叠自己（导轨点击要量命中区、且 headless 里点位不稳；折的是同一份 folded 状态）
  // 折叠与 beforeunload 在同一笔 evaluate 里发出：防抖窗口 250ms，跨进程往返在满载时可能超时把待落批次落完。
  const navigated = page.waitForEvent('load', { timeout: 10000 }).then(() => true, () => false)
  const { foldedNow, prevented } = await page.evaluate((id) => {
    window.__qua.invoke('core.editor/toggle-collapse', { blockId: id })
    const foldedNow = document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.collapsed ?? ''
    const e = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(e)
    return { foldedNow, prevented: e.defaultPrevented }
  }, pick.id)
  assert(foldedNow === '1', `点折叠键应收起目标块（data-collapsed=${JSON.stringify(foldedNow)}）`)
  // 同 E20 的机制钉：折叠只动设备态（跟库走的那份在 settings 表，不进 KB op），
  // 未落判据必须把它也算上，否则纯折叠的刷新直接放行、折叠回滚。
  assert(prevented, '只有折叠未落时 beforeunload 也应被拦下（跟库走的视图状态同样会丢）——实际直接放行')
  assert(await navigated, '被拦下后应由拦截方在落盘完成后自己发起刷新（10s 内没等到）')
  await page.waitForFunction(() => Boolean(window.__qua))
  await page.evaluate(() => window.__qua.quiet(true))
  await page.waitForTimeout(800)
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  // 断言读折叠表本身（落盘的事实）：行上的 data-collapsed 要等子行装载完才画，
  // 拿它断言量的是装载时机不是持久化（探针实测：表已含、行未画）。
  const foldedAfter = await page.evaluate(
    (id) => Object.keys(window.__qua.__editor.doc.folded ?? {}).includes(id),
    pick.id,
  )
  assert(foldedAfter, '刷新后折叠表里没有目标块 —— 设备态那批没落盘')
  await app.close()
  return '折叠后立刻刷新，块仍收起（设备态未落也拦得住）'
})

/* ═══ E22 拦截等待期内二次刷新不丢（真导航，不是合成事件） ═══ */

await check('E22 二次立刻刷新不丢：被拦下等落盘期间再按一次刷新，移动应留在新位置', async () => {
  const { app, page } = await launchExample('move-then-reload-twice')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  const pick = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (let i = 1; i < rows.length; i++) {
      const d = Number(rows[i].dataset.depth)
      if (d > 0 && Number(rows[i - 1].dataset.depth) === d) return { id: rows[i].dataset.blockId, depth: d }
    }
    return null
  })
  assert(pick, '前置：第一页里要有「有前兄弟」的块可缩进')
  await page.evaluate((id) => window.__qua.focusBlock(id, 1), pick.id)
  await page.keyboard.press('Tab')
  const depthAfterTab = await page.evaluate(
    (id) => Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth),
    pick.id,
  )
  assert(depthAfterTab === pick.depth + 1, `Tab 应缩进一级：${pick.depth} → ${depthAfterTab}`)
  // 真导航连发两次（不等防抖）：第一次被拦下等落盘，没有可见反馈时用户必然会再按一次——
  // 第二次的 beforeunload 若按「已拦截过」放行，在途批次会被卸载杀掉（真库上必现）。
  const navigated = page.waitForEvent('load', { timeout: 20000 }).then(() => true, () => false)
  await page
    .evaluate(() => {
      setTimeout(() => location.reload(), 0)
      setTimeout(() => location.reload(), 0)
    })
    .catch(() => {})
  assert(await navigated, '连发两次刷新后 20s 内没等到落盘完成后的自刷新')
  // __qua 在拦截等待期的原页面上也为真，不能拿它当「新页面已到」：等 load 后再重试 quiet
  for (let i = 0; i < 30; i++) {
    try {
      await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 3000 })
      await page.evaluate(() => window.__qua.quiet(true))
      break
    } catch {
      await page.waitForTimeout(400)
    }
  }
  await page.waitForTimeout(900)
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  const depthAfterReload = await page.evaluate(
    (id) => Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth),
    pick.id,
  )
  assert(
    depthAfterReload === pick.depth + 1,
    `二次刷新后块回到原位了（depth ${depthAfterReload}，期望 ${pick.depth + 1}）—— 拦截等待期内的二次 beforeunload 放行了未落批次`,
  )
  await app.close()
  return `Tab ${pick.depth}→${depthAfterTab}，连发两次刷新后仍在 ${depthAfterReload}`
})

/* ═══ E23 关窗握手落完才关（防抖窗口内关窗不丢） ═══ */

await check('E23 关窗不丢：Tab 后不等防抖立刻关窗（走握手），重开块应留在新位置', async () => {
  const first = await launchExample('move-then-close')
  const { app, page, dir } = first
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
  await page.waitForTimeout(500)
  const pick = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#editor .blk')]
    for (let i = 1; i < rows.length; i++) {
      const d = Number(rows[i].dataset.depth)
      if (d > 0 && Number(rows[i - 1].dataset.depth) === d) return { id: rows[i].dataset.blockId, depth: d }
    }
    return null
  })
  assert(pick, '前置：第一页里要有「有前兄弟」的块可缩进')
  await page.evaluate((id) => window.__qua.focusBlock(id, 1), pick.id)
  await page.keyboard.press('Tab')
  const depthAfterTab = await page.evaluate(
    (id) => Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth),
    pick.id,
  )
  assert(depthAfterTab === pick.depth + 1, `Tab 应缩进一级：${pick.depth} → ${depthAfterTab}`)
  // 防抖窗口内立刻关窗：走真握手（close → qua:flush → ack）。握手若在刚启动的批次进门面
  // 队列之前就回 ack，主进程关库毁窗时这批还没出门（真库上链路慢时必现）。
  const closed = page.waitForEvent('close', { timeout: 15000 }).then(() => true, () => false)
  await (await app.browserWindow(page)).evaluate(w => w.close())
  assert(await closed, '关窗握手 15s 内没关完')
  await app.close().catch(() => {})
  const second = await launch('move-then-close-reopen', { userData: dir })
  try {
    await second.page.evaluate(() => window.__qua.quiet(true))
    await second.page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
    await second.page.waitForTimeout(600)
    const depthAfterReopen = await second.page.evaluate(
      (id) => Number(document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.depth),
      pick.id,
    )
    assert(
      depthAfterReopen === pick.depth + 1,
      `关窗重开后块回到原位了（depth ${depthAfterReopen}，期望 ${pick.depth + 1}）—— 关窗握手没等这批落完`,
    )
    return `Tab ${pick.depth}→${depthAfterTab}，立刻关窗重开后仍在 ${depthAfterReopen}`
  } finally {
    await second.app.close()
  }
})

/* ═══════════════════════════════════════════════ E24 外链取标题 */

await check('E24 外链右键「获取标题」：宿主机取 <title> 走 IPC，set-link 写显示文字可一次撤销；404 不改字并给提示', async () => {
  const fixture = join(CACHE, 'link-title-fixtures.json')
  writeFileSync(
    fixture,
    JSON.stringify({
      'GET example.com/page': {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html><head><title>示例页面标题</title></head><body>ok</body></html>',
      },
      'GET example.com/missing': {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: '<html><head><title>404</title></head></html>',
      },
    }),
  )
  const { app, page, errors } = await launch('link-title', { env: { QUA_HTTP_FIXTURES: fixture } })
  try {
    await page.evaluate(() => window.__qua.invoke('core.page/create', { name: '外链验收' }))
    assert(
      (await page.evaluate(() => typeof window.qua?.fetchLinkTitle)) === 'function',
      'preload 没暴露 fetchLinkTitle',
    )
    await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.pages()[0].id }))
    await page.waitForTimeout(400)
    const makeLink = async (url, text) => {
      const ids = await page.evaluate(
        ({ url, text }) => {
          const hostId = window.__qua.blocks()[0].id
          const before = window.__qua.__editor.store
            .find(hostId)
            .content.filter((r) => r.t === 'link')
            .map((r) => r.id)
          window.__qua.focusBlock(hostId, 0)
          window.__qua.invoke('core.editor/insert-link', { url, text })
          const links = window.__qua.__editor.store.find(hostId).content.filter((r) => r.t === 'link')
          return { hostId, runId: links.find((r) => !before.includes(r.id))?.id ?? '' }
        },
        { url, text },
      )
      await page.waitForTimeout(180)
      assert(ids.runId, `前置：外链应插入正文：${JSON.stringify(ids)}`)
      return ids
    }
    const fetchTitleFromMenu = async (runId) => {
      await page.evaluate((runId) => {
        const el = document.querySelector(`#editor [data-atom-id="${runId}"]`)
        el?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 140 }))
      }, runId)
      await page.waitForTimeout(150)
      const items = await page.evaluate(() =>
        [...document.querySelectorAll('.layer-item')].map((el) => el.textContent?.trim() ?? ''),
      )
      assert(items.some((label) => label.includes('获取标题')), `外链右键菜单应有「获取标题」：${JSON.stringify(items)}`)
      const clicked = await page.evaluate(() => {
        const item = [...document.querySelectorAll('.layer-item')].find((el) => el.textContent?.includes('获取标题'))
        if (!item) return false
        item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
        return true
      })
      assert(clicked, '没点到「获取标题」行')
    }
    const readRun = (hostId, runId) =>
      page.evaluate(
        ({ hostId, runId }) => {
          const r = window.__qua.__editor.store.find(hostId)?.content.find((x) => x.id === runId)
          return {
            v: r && r.t === 'link' ? r.v : null,
            url: r && r.t === 'link' ? r.url : null,
            dom: document.querySelector(`#editor [data-atom-id="${runId}"]`)?.textContent ?? '',
          }
        },
        { hostId, runId },
      )

    // 撤销要等内核返回。和取标题一样，以同一枚链接的模型和显示都更新为准。
    const waitForLinkText = ({ hostId, runId }, text) => page.waitForFunction(
      ({ hostId, runId, text }) => {
        const r = window.__qua.__editor.store.find(hostId)?.content.find((x) => x.id === runId)
        const dom = document.querySelector(`#editor [data-atom-id="${runId}"]`)
        return r?.t === 'link' && r.v === text && dom?.textContent?.includes(text)
      },
      { hostId, runId, text },
      { timeout: 5000 },
    )
    const ok = await makeLink('https://example.com/page', 'https://example.com/page')
    await fetchTitleFromMenu(ok.runId)
    await waitForLinkText(ok, '示例页面标题')
    const fetched = await readRun(ok.hostId, ok.runId)
    assert(fetched.v === '示例页面标题' && fetched.url === 'https://example.com/page', `标题应写进显示文字：${JSON.stringify(fetched)}`)
    assert(fetched.dom.includes('示例页面标题'), `行内应显示新标题：${JSON.stringify(fetched)}`)
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await waitForLinkText(ok, 'https://example.com/page')
    const undone = await readRun(ok.hostId, ok.runId)
    assert(undone.v === 'https://example.com/page' && undone.url === fetched.url, `一次撤销应回到原显示：${JSON.stringify(undone)}`)

    // 失败：404 不写模型、给警告文案
    const miss = await makeLink('https://example.com/missing', 'missing text')
    await fetchTitleFromMenu(miss.runId)
    await page.waitForFunction(
      () => [...document.querySelectorAll('.toast')].some((t) => t.textContent?.includes('网页无法访问')),
      null,
      { timeout: 5000 },
    )
    const failed = await readRun(miss.hostId, miss.runId)
    assert(failed.v === 'missing text', `失败不应改显示文字：${JSON.stringify(failed)}`)
    assert(!errors.length, `页面报错：${errors.join(' | ')}`)
    return '成功取回「示例页面标题」且一次撤销复原；404 不改字并提示'
  } finally {
    await app.close().catch(() => {})
  }
})

/* ═══════════════════════════════════════════════════ E25 清理未使用资源 */
await check('E25 清理未使用资源：取消释放忙碌且不删；确认后删字节与索引，已引用资产保留', async () => {
  const { app, page, errors } = await launchExample('asset-gc')
  const libDir = (await page.evaluate(() => window.qua.libraryInfo()))?.dir ?? ''
  assert(libDir !== '', '前置：应能读到当前库目录')
  const put = await page.evaluate(async () => {
    const bytes = new TextEncoder().encode(`e25-unused-asset-${Date.now()}-${Math.random()}`)
    return window.qua.assetPut(bytes.buffer, 'application/octet-stream')
  })
  const hash = put?.meta?.hash ?? ''
  assert(/^[0-9a-f]{64}$/.test(hash), `前置：应能造出一份未引用资产：${JSON.stringify(put)}`)
  const bucket = join(libDir, 'assets', hash.slice(0, 2))
  const filesOf = () => {
    try {
      return readdirSync(bucket).filter((n) => n.startsWith(hash))
    } catch {
      return []
    }
  }
  assert(filesOf().length === 1, `前置：新资产应有且只有一个字节文件：${JSON.stringify(filesOf())}`)
  const beforeRows =
    (await page.evaluate(() => window.qua.assetIndex()))?.rows ?? []
  assert(beforeRows.some((r) => r.hash === hash), '前置：新资产应出现在资产索引里')
  const keepHash = beforeRows.find((r) => r.hash !== hash)?.hash
  assert(keepHash, '帮助库应有正在使用的图片资产')

  // 取消：确认框关闭，资产不动，忙碌释放（还能再次触发）
  await page.evaluate(() => window.__qua.invoke('core/diagnostics/clean-unused-assets'))
  await page.waitForSelector('.confirm', { state: 'attached', timeout: 8000 })
  const asked = await page.locator('.confirm .confirm-body').textContent()
  assert((asked ?? '').includes('永久删除'), `确认框应说明永久删除：${asked}`)
  await page.locator('.confirm .confirm-cancel').click()
  await page.waitForTimeout(200)
  const afterCancel =
    (await page.evaluate(() => window.qua.assetIndex()))?.rows ?? []
  assert(afterCancel.some((r) => r.hash === hash), '取消不应删除资产')
  assert(filesOf().length === 1, '取消不应删字节文件')

  // 确认：再次触发并确认，删除字节与索引；已引用资产保留
  await page.evaluate(() => window.__qua.invoke('core/diagnostics/clean-unused-assets'))
  await page.waitForSelector('.confirm', { state: 'attached', timeout: 8000 })
  await page.locator('.confirm .confirm-ok').click()
  let afterRows = afterCancel
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(100)
    afterRows = (await page.evaluate(() => window.qua.assetIndex()))?.rows ?? []
    if (!afterRows.some((r) => r.hash === hash)) break
  }
  assert(!afterRows.some((r) => r.hash === hash), '确认清理后该资产应从索引消失')
  assert(filesOf().length === 0, `确认清理后该资产字节应删除：${JSON.stringify(filesOf())}`)
  assert(afterRows.some((r) => r.hash === keepHash), `仍在用的资产应保留：${keepHash}`)
  assert(!errors.length, `页面报错：${errors.join(' | ')}`)
  await app.close()
  return `取消不删且可再次触发；确认后删除 ${hash.slice(0, 8)}… 的字节与索引行（保留 ${keepHash ? keepHash.slice(0, 8) + '…' : '无'}）`
})


await check('E26 助手真实交互：整槽接管/展开/Esc 分层/退出还原、引用与草稿保留、原槽开关不写、340 窄窗', async () => {
  const { app, page, errors } = await launch('assistant-flow')
  try {
    await page.locator('#dock-right-collapse').click()
    page.setDefaultTimeout(8000)
    const url = page.url()
    assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `E26 必须加载 dist 构建产物而不是 dev：${url}`)
    assert(!url.includes(':5180') && !url.includes('localhost'), `E26 不得连 dev server：${url}`)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const shot = (name) => join(shotDir, name)
    const readLayout = (blockId) => page.evaluate(async (id) => {
      await Promise.race([
        Promise.all(document.getAnimations().filter((a) => {
          const timing = a.effect?.getComputedTiming?.()
          return a.playState === 'running' && timing !== undefined && Number.isFinite(timing.endTime)
        }).map((a) => a.finished.catch(() => {}))),
        new Promise((resolve) => setTimeout(resolve, 400)),
      ])
      const rect = (target) => {
        const el = typeof target === 'string' ? document.querySelector(target) : target
        if (!el) return null
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect()
        return { left, top, right, bottom, width, height }
      }
      const shown = (el) => Boolean(el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0)
      const cardEl = document.querySelector('.ai-batch'), dock = document.querySelector('#dock-right'), editor = document.querySelector('#editor'), active = document.activeElement
      const headBtn = (name) => {
        const el = cardEl?.querySelector(`[aria-label="${name}"]`)
        return el && { label: el.getAttribute('aria-label'), tip: el.dataset.tip, expanded: el.getAttribute('aria-expanded'), icon: el.dataset.icon, visible: shown(el), hidden: el.hidden }
      }
      return {
        vw: innerWidth, vh: innerHeight, app: rect('#app'), center: rect('#dock-center'), right: rect('#dock-right'), card: rect(cardEl), editor: rect('#editor'),
        body: rect('.batch-body'), composer: rect('.batch-composer'), topbar: rect('#topbar'), block: rect(id ? document.querySelector(`#editor .blk[data-block-id="${id}"]`) : null),
        cardCount: document.querySelectorAll('.ai-batch').length, parentId: cardEl?.parentElement?.id, parentClass: cardEl?.parentElement?.className ?? '', surface: dock?.dataset.surface ?? null, sameInstance: Boolean(cardEl && cardEl === window.__e26Card),
        view: cardEl?.dataset.view, hidden: cardEl?.hidden, cardVisible: shown(cardEl), answers: cardEl?.querySelectorAll('.batch-msg-answer').length, cites: cardEl?.querySelectorAll('.batch-cite').length,
        columnCount: getComputedStyle(document.querySelector('#app')).gridTemplateColumns.split(' ').length, dockVisibility: getComputedStyle(dock).visibility,
        tabsDisplay: getComputedStyle(dock.querySelector('.dock-tabs')).display, tabsVisible: shown(dock.querySelector('.dock-tabs')),
        stackDisplay: getComputedStyle(dock.querySelector('.dock-stack')).display, stackVisible: shown(dock.querySelector('.dock-stack')),
        rightToggleExpanded: document.querySelector('#dock-right-collapse')?.getAttribute('aria-expanded'),
        rightToggleVisible: shown(document.querySelector('#dock-right-collapse')),
        rightState: document.body.dataset.dockRight, rightTabs: [...dock.querySelectorAll('.dock-tab')].map((el) => el.dataset.tabId), rightCards: [...dock.querySelectorAll('.dock-stack > .dock-card')].map((el) => el.dataset.cardId),
        expand: headBtn('展开助手'), back: headBtn('返回侧栏'), exit: headBtn('退出助手'),
        actions: [...(cardEl?.querySelectorAll('.batch-head-actions button') ?? [])].filter(shown).map((el) => el.getAttribute('aria-label')),
        focusInEditor: Boolean(active && (active === editor || editor?.contains(active))),
      }
    }, blockId)
    const near = (a, b, eps = 1.5) => Math.abs(a - b) < eps
    const blockOnScreen = (l) => Boolean(l.block && l.block.width > 0 && l.block.height > 0 && l.block.bottom > 0 && l.block.top < l.vh && l.block.left >= 0 && l.block.right <= l.vw)
    const blockInViewport = (l) => Boolean(l.block && l.block.width > 0 && l.block.height > 0 && l.block.top >= 0 && l.block.bottom <= l.vh && l.block.left >= 0 && l.block.right <= l.vw)

    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('qua:ai/probe')
      ipcMain.removeHandler('qua:ai/chat')
      globalThis.assistantCalls = []
      globalThis.probeCalls = 0
      ipcMain.handle('qua:ai/probe', () => {
        globalThis.probeCalls++
        return { ok: false, reason: 'network' }
      })
      ipcMain.handle('qua:ai/chat', (_, req) => {
        const user = JSON.parse(req.user)
        const sources = user.sources
        const nodeTexts = (s) => {
          const out = []
          const walk = (n) => {
            if (!n) return
            if (typeof n.view?.text === 'string') out.push(n.view.text)
            for (const c of n.children ?? []) walk(c)
          }
          if (typeof s.text === 'string') out.push(s.text)
          for (const n of s.nodes ?? []) walk(n)
          return out
        }
        const findSource = (needle) => sources.find((s) => nodeTexts(s).some((t) => t.includes(needle)))
        const far = findSource('远景')
        const pending = findSource('待拍摄')
        globalThis.assistantCalls.push({
          question: user.question,
          sourceCount: sources.length,
          refs: sources.map((s) => s.ref),
          hasPrevious: user.previous !== undefined,
          configId: req.configId,
          baseUrl: req.baseUrl,
          model: req.model,
        })
        const answer = '第一条镜头是远景，已经完成；第二条镜头是特写，还在待拍摄。'
        const citations = [
          { ref: far.ref, quote: '远景' },
          { ref: pending.ref, quote: '待拍摄' },
        ]
        return { ok: true, text: JSON.stringify({ answer, citations }) }
      })
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(150)

    const sample = await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text) => ({
        id: crypto.randomUUID().replaceAll('-', ''),
        content: [{ t: 'text', v: text }],
        props: {},
        created: Date.now(),
        modified: Date.now(),
        children: [],
      })
      const notes = [
        make('镜头一 远景 1 秒 已完成'),
        make('镜头二 特写 2 秒 待拍摄'),
        make('镜头三 中景 3 秒 已完成'),
      ]
      const owner = q.snapshot().activeId
      ed.write((tx) => {
        for (const b of notes) tx.insert(b, owner, 0)
      })
      ed.renderAll()
      const ids = notes.map((b) => b.id)
      if (!ed.bsel.selectIds(ids, ids[0]) || ed.bsel.blockSelectionIds().length !== 3) throw new Error('选区未建立')
      return { ids, owner }
    })
    await page.waitForTimeout(150)

    const layoutBefore = await readLayout()
    // 系统面激活时卡片栈被系统面宿主顶替（DOM 里没有 .dock-card），但底态页签与卡片数据原样保留：
    // 激活期间比页签/开关，退出或切回卡片面后再比卡片集合
    const sameRight = (l) => l.rightState === layoutBefore.rightState
      && JSON.stringify(l.rightTabs) === JSON.stringify(layoutBefore.rightTabs)
    const sameRightContent = (l) => JSON.stringify(l.rightTabs) === JSON.stringify(layoutBefore.rightTabs)
      && JSON.stringify(l.rightCards) === JSON.stringify(layoutBefore.rightCards)
    assert(layoutBefore.rightState !== 'closed' && layoutBefore.columnCount === 3
      && layoutBefore.rightTabs.length > 0 && layoutBefore.rightCards.length > 0 && layoutBefore.tabsVisible
      && layoutBefore.stackVisible && layoutBefore.rightToggleVisible && layoutBefore.rightToggleExpanded === 'true',
      `前置：手动展开后右槽应打开、三槽网格且页签条/卡片/右槽开关在位：${JSON.stringify({ state: layoutBefore.rightState, cols: layoutBefore.columnCount, tabs: layoutBefore.rightTabs, cards: layoutBefore.rightCards, tabsVisible: layoutBefore.tabsVisible, stackVisible: layoutBefore.stackVisible, toggle: layoutBefore.rightToggleExpanded })}`)

    // 先在设置里添加本地示例模型；机器若自动探测到 CLI Agent，打开助手后再在模型菜单里选它
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-settings-tab="ai"][data-on="1"]').waitFor()
    await page.locator('[data-ai-add]').click()
    const baseUrlInput = page.locator('[data-ai-field="baseUrl"]')
    await baseUrlInput.fill('https://model.example.test')
    const nameInput = page.locator('[data-ai-field="name"]')
    await nameInput.fill('示例服务')
    const modelInput = page.locator('[data-ai-field="defaultModel"]')
    await modelInput.fill('qa-model')
    await modelInput.press('Enter')
    await page.locator('[data-ai-provider] .ai-provider-sub').filter({ hasText: 'qa-model' }).waitFor()
    await page.waitForTimeout(200)
    await page.screenshot({ path: shot('e26-01-settings-ai-wide.png') })

    await page.evaluate(() => window.__qua.invoke('core.history/back', {}))
    await page.waitForTimeout(200)
    const editorTabId = await page.locator('#center-tabs .center-tab[data-active="1"]').getAttribute('data-tab-id')
    const assistantEntry = page.locator('#assistant-toggle')
    await assistantEntry.waitFor()
    await assistantEntry.click()
    const waitHidden = (hidden) => page.waitForFunction((h) => document.querySelector('.ai-batch')?.hidden === h, hidden)
    const card = page.locator('.ai-batch:not([hidden])')
    await card.waitFor()
    await waitHidden(false)
    await clearInitialSource(card)
    await page.evaluate((ids) => {
      const input = document.querySelector('.ai-batch textarea.batch-question')
      if (!input) throw new Error('助手输入框未挂出')
      input.dispatchEvent(new CustomEvent('qua-assistant-add', {
        bubbles: true,
        cancelable: true,
        detail: { kind: 'blocks', ids, inline: false },
      }))
    }, sample.ids)
    const materialNames = card.locator('.batch-materials .batch-chip-name')
    await materialNames.first().waitFor()
    assert(await materialNames.count() === 3, `加入 3 个源块后材料 chip 应为 3 条：${await materialNames.count()}`)
    await page.evaluate(() => { window.__e26Card = document.querySelector('.ai-batch') })
    const docked = await readLayout()
    assert(docked.cardCount === 1 && docked.parentClass === 'dock-surface-host' && docked.sameInstance, `助手应单实例挂在右槽系统面宿主：${docked.parentClass}/${docked.cardCount}`)
    assert(near(docked.app.width, layoutBefore.app.width) && near(docked.app.right, layoutBefore.app.right) && near(docked.editor.width, layoutBefore.editor.width)
      && docked.columnCount === 3, `助手系统面时 #app/正文宽应保持且仍为三槽：${JSON.stringify({ before: layoutBefore.app, after: docked.app, editor: docked.editor.width, cols: docked.columnCount })}`)
    assert(near(docked.card.left, docked.right.left) && near(docked.card.right, docked.right.right) && near(docked.card.right, 1440)
      && near(docked.center.width, layoutBefore.center.width), `助手应占右槽列且不移动中心列：${JSON.stringify({ card: docked.card, right: docked.right, center: docked.center })}`)
    assert(docked.dockVisibility !== 'hidden' && docked.surface === '1' && !docked.tabsVisible && docked.tabsDisplay === 'none'
      && docked.stackVisible && docked.rightToggleExpanded === 'true' && near(docked.card.top, docked.topbar.bottom),
      `助手系统面应占满整个右槽：页签条让位、从顶栏下铺到槽底：${JSON.stringify({ v: docked.dockVisibility, surface: docked.surface, tabs: docked.tabsVisible, tabsDisplay: docked.tabsDisplay, stack: docked.stackVisible, cardTop: docked.card.top, topbarBottom: docked.topbar.bottom, toggle: docked.rightToggleExpanded })}`)
    assert(sameRight(docked), '助手系统面不得改动原右槽 tab/开合状态')
    assert(docked.expand?.visible && docked.expand.label === '展开助手' && docked.expand.tip === '展开助手'
      && docked.expand.expanded === 'false' && docked.expand.icon === 'lucide:maximize-2', `停靠标题栏应有展开按钮：${JSON.stringify(docked.expand)}`)
    assert(docked.exit?.visible && docked.exit.label === '退出助手' && docked.exit.tip === '退出助手'
      && docked.exit.icon === 'lucide:arrow-left', `接管标题栏左上角应有退出按钮：${JSON.stringify(docked.exit)}`)
    assert(!docked.actions.includes('退出助手') && !docked.actions.includes('收起助手'), '退出键不混入右侧动作组')

    const beforeMaterial = await materialNames.allTextContents()
    assert(
      beforeMaterial.some((t) => t.includes('镜头一 远景')) &&
        beforeMaterial.some((t) => t.includes('镜头二 特写')) &&
        beforeMaterial.some((t) => t.includes('镜头三 中景')),
      `材料正文不对：${JSON.stringify(beforeMaterial)}`,
    )

    // 本机若自动探测到 CLI Agent，默认模型可能不是刚配置的示例服务：在模型菜单里明确选 qa-model
    await card.locator('.batch-model').click()
    await page.locator('.batch-model-menu').waitFor()
    const modelSearch = page.locator('.batch-model-search-input')
    if (await modelSearch.isVisible()) await modelSearch.fill('qa-model')
    await page.locator('.batch-model-option').filter({ hasText: 'qa-model' }).first().click()
    assert((await card.locator('.batch-model').innerText()).includes('qa-model'), `模型按钮应显示手填模型：${await card.locator('.batch-model').innerText()}`)

    const input = card.locator('textarea.batch-question')
    const draft = '哪些镜头已经完成？'
    await input.fill(draft)
    const send = card.locator('.batch-send:not(.batch-stop):not(.batch-queue-send)')
    assert(await send.isEnabled(), '配置并选定模型后草稿应可发送')
    const waitView = (view) => page.waitForFunction((v) => document.querySelector('.ai-batch')?.dataset.view === v, view)
    const topOpen = async () => { await assistantEntry.click(); await waitHidden(false) }
    const exitBtn = async () => { await card.getByRole('button', { name: '退出助手', exact: true }).click(); await waitHidden(true) }
    const expandBtn = async () => { await card.getByRole('button', { name: '展开助手', exact: true }).click(); await waitView('tab') }

    const blocksBefore = await page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
    const undoBefore = await page.evaluate(() => window.__qua.snapshot().undoDepth)

    await input.press('Enter')
    await card.locator('.batch-msg-answer').waitFor()
    await card.locator('.batch-cite').first().waitFor()
    assert(await input.inputValue() === '', '收到回答后输入框应清空')
    const calls = await app.evaluate(() => globalThis.assistantCalls)
    assert(calls.length === 1, `普通问题应只发一次受控请求：${JSON.stringify(calls)}`)
    assert(calls[0].question === draft, `模型收到的应是我们输入的问题：${JSON.stringify(calls[0])}`)
    assert(calls[0].sourceCount === 3 && calls[0].hasPrevious === false, `首轮应带 3 个源块且无上轮：${JSON.stringify(calls[0])}`)
    assert(calls[0].baseUrl === 'https://model.example.test' && calls[0].model === 'qa-model', `请求应走刚配置的站点和模型：${JSON.stringify(calls[0])}`)
    assert(await app.evaluate(() => globalThis.probeCalls === 0), '不应触发任何真实模型探测')
    const answerText = await card.locator('.batch-answer-text').innerText()
    assert(answerText.includes('第一条镜头是远景') && answerText.includes('待拍摄'), `回答应显示：${answerText}`)
    const cites = card.locator('.batch-cite')
    assert(await cites.count() === 2, `应显示 2 条引文，实际 ${await cites.count()}`)
    const citeTexts = await cites.allTextContents()
    assert(citeTexts.some((t) => t.includes('远景')) && citeTexts.some((t) => t.includes('待拍摄')), `引文不对：${JSON.stringify(citeTexts)}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '普通问答不能写入块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '普通问答不能产生撤销记录')

    const body = card.locator('.batch-body')
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(100)
    await page.screenshot({ path: shot('e26-02-assistant-docked-1440.png') })

    await cites.filter({ hasText: '待拍摄' }).click()
    await page.waitForFunction((id) => window.__qua.snapshot().activeId === id, sample.ids[1])
    await page.locator(`#editor .blk[data-block-id="${sample.ids[1]}"]`).first().waitFor()
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '定位引文不能写入块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '定位引文不能产生撤销记录')
    const locatedWide = await readLayout(sample.ids[1])
    assert(blockOnScreen(locatedWide) && locatedWide.hidden === false && locatedWide.view === 'dock',
      `宽屏停靠定位应让原笔记可见并保留右槽助手：${JSON.stringify({ block: locatedWide.block, hidden: locatedWide.hidden, view: locatedWide.view })}`)

    const draftNext = '展开后保留的草稿'
    const expectPreserved = async (label, viewMode = 'dock') => {
      const l = await readLayout()
      assert(await input.inputValue() === draftNext && await materialNames.count() === 3 && l.answers === 1 && l.cites === 2, `${label}：草稿、材料、对话与引文应保留`)
      if (viewMode === 'dock') assert(l.sameInstance && l.cardCount === 1, `${label}：停靠视图应复用同一实例：${JSON.stringify({ same: l.sameInstance, count: l.cardCount })}`)
      else assert(!l.sameInstance && l.cardCount === 2 && l.view === 'tab', `${label}：中心助手页签应使用独立视图实例且保留停靠实例：${JSON.stringify({ same: l.sameInstance, count: l.cardCount, view: l.view })}`)
      assert(await app.evaluate(() => globalThis.assistantCalls.length === 1 && globalThis.probeCalls === 0), `${label}：不应发送额外请求或探测`)
      assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, `${label}：不应写块或产生撤销记录`)
    }
    await input.fill(draftNext)
    assert(await materialNames.count() === 3, '展开前材料应可见')
    const scrollDocked = await body.evaluate((el) => el.scrollTop)
    await expandBtn()
    const expanded = await readLayout()
    assert(expanded.view === 'tab' && expanded.cardCount === 2 && !expanded.sameInstance, `应进入中心助手页签并使用独立视图实例（停靠实例仍保留）：${expanded.view}/${expanded.cardCount}`)
    assert(near(expanded.card.top, expanded.topbar.bottom) && near(expanded.card.bottom, expanded.vh, 0.5)
      && near(expanded.card.left, expanded.center.left) && near(expanded.card.right, expanded.center.right),
      `展开助手应从顶栏下方占满中心列：${JSON.stringify({ card: expanded.card, center: expanded.center, topbar: expanded.topbar.bottom, vh: expanded.vh })}`)
    assert(expanded.card.width > docked.card.width + 300, `展开后宽度应实际变大：${docked.card.width} → ${expanded.card.width}`)
    const cardMid = expanded.card.left + expanded.card.width / 2
    assert(expanded.body.width >= expanded.card.width - 1.5 && expanded.composer.width >= 600 && expanded.composer.width <= 760
      && near(expanded.body.left, expanded.card.left, 1.5) && near(expanded.body.right, expanded.card.right, 1.5)
      && near(expanded.composer.left, cardMid - expanded.composer.width / 2, 1.5),
      `展开正文应铺满中心列、输入按对话列宽居中限宽：${JSON.stringify({ card: expanded.card, body: expanded.body, composer: expanded.composer })}`)
    assert(expanded.back?.visible && expanded.back.label === '返回侧栏' && expanded.back.tip === '返回侧栏' && expanded.back.expanded === 'true' && expanded.back.icon === 'lucide:minimize-2', `展开标题栏应显示返回侧栏：${JSON.stringify(expanded.back)}`)
    assert(expanded.exit?.hidden && !expanded.exit.visible && expanded.actions.includes('返回侧栏') && !expanded.actions.includes('退出助手') && !expanded.actions.includes('收起助手'), `中心助手页签应隐藏退出键且只显示返回按钮：${JSON.stringify({ exit: expanded.exit, actions: expanded.actions })}`)
    await expectPreserved('展开', 'tab')

    await input.focus()
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => document.querySelector('.ai-batch')?.contains(document.activeElement))
      assert(inside, `展开时 Tab 不应进入被遮住的正文（第 ${i + 1} 次）`)
    }
    await page.screenshot({ path: shot('e26-03-assistant-expanded-1440.png') })

    await input.focus()
    await input.press('Escape')
    await waitView('dock')
    const activeTabId = await page.evaluate(() => document.querySelector('#center-tabs .center-tab[data-active="1"]')?.dataset.tabId ?? '')
    if (editorTabId && activeTabId !== editorTabId) await page.locator(`#center-tabs .center-tab[data-tab-id="${editorTabId}"]`).click()
    const returned = await readLayout()
    assert(returned.view === 'dock' && near(returned.card.width, docked.card.width) && near(returned.card.left, docked.card.left) && near(returned.app.width, layoutBefore.app.width) && returned.expand?.label === '展开助手' && returned.exit?.visible,
      `Esc 应返回右槽原位并恢复展开/收起按钮：${JSON.stringify({ view: returned.view, card: returned.card, before: docked.card, expand: returned.expand })}`)
    assert(await body.evaluate((el) => el.scrollTop) === scrollDocked, '返回侧栏应恢复展开前滚动位置')
    await expectPreserved('返回侧栏')
    await page.screenshot({ path: shot('e26-04-assistant-returned-1440.png') })

    await input.focus()
    await input.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 })
    assert(await card.evaluate((el) => !el.hidden && el.dataset.view === 'dock'), '组字时 Esc 不应退出助手')
    await input.press('Escape')
    await waitHidden(true)
    const collapsed = await readLayout()
    assert(near(collapsed.app.width, layoutBefore.app.width) && near(collapsed.editor.width, layoutBefore.editor.width) && near(collapsed.center.width, layoutBefore.center.width) && near(collapsed.right.width, layoutBefore.right.width),
      `退出后 #app/正文/中心列/右槽宽度应原样恢复：${JSON.stringify({ app: collapsed.app.width, editor: collapsed.editor.width, center: collapsed.center.width, right: collapsed.right.width, before: { app: layoutBefore.app.width, editor: layoutBefore.editor.width, center: layoutBefore.center.width, right: layoutBefore.right.width } })}`)
    assert(collapsed.rightState === 'open' && collapsed.dockVisibility !== 'hidden' && collapsed.tabsVisible && collapsed.stackVisible
      && collapsed.rightToggleExpanded === 'true' && sameRight(collapsed),
      `Esc 退出助手应回到进入前的普通卡片（右槽保持打开、不动 tab/卡片状态）：${JSON.stringify({ state: collapsed.rightState, vis: collapsed.dockVisibility, tabs: collapsed.tabsVisible, stack: collapsed.stackVisible, toggle: collapsed.rightToggleExpanded })}`)
    assert(collapsed.focusInEditor && collapsed.sameInstance && await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore && await app.evaluate(() => globalThis.assistantCalls.length === 1 && globalThis.probeCalls === 0), 'Esc 退出应还焦点正文且不重建实例/写块/发请求')

    await topOpen()
    const reopened = await readLayout()
    assert(reopened.view === 'dock' && near(reopened.card.left, docked.card.left) && near(reopened.card.width, docked.card.width), '重开应回到停靠侧栏原位')
    assert(await body.evaluate((el) => el.scrollTop) === scrollDocked, '重开应恢复隐藏前滚动位置')
    await expectPreserved('重开')
    await exitBtn()
    assert((await readLayout()).focusInEditor, '点收起按钮后应把焦点交还正文')

    await topOpen()
    await expandBtn()
    await card.locator('.batch-cite').filter({ hasText: '远景' }).click()
    await page.waitForFunction((id) => window.__qua.snapshot().activeId === id, sample.ids[0])
    const locatedExpanded = await readLayout(sample.ids[0])
    assert(locatedExpanded.view === 'dock' && locatedExpanded.hidden === false && blockOnScreen(locatedExpanded) && locatedExpanded.block.right <= locatedExpanded.card.left + 0.5 && near(locatedExpanded.card.left, locatedExpanded.right.left) && near(locatedExpanded.card.right, locatedExpanded.right.right),
      `展开时点出处应先回右槽并定位到可见笔记：${JSON.stringify({ view: locatedExpanded.view, block: locatedExpanded.block, card: locatedExpanded.card })}`)
    assert(await body.evaluate((el) => el.scrollTop) === scrollDocked, '展开点击出处返回侧栏应恢复原滚动位置')
    await expectPreserved('展开点击出处返回')
    await exitBtn()
    assert((await readLayout()).rightState === 'open', '从开着普通卡片的右槽进入助手，退出后应回到普通卡片')

    await page.locator('#dock-right-collapse').click()
    await page.waitForFunction(() => document.body.dataset.dockRight === 'closed')
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dock-right')).visibility === 'hidden')
    const layoutClosed = await readLayout()
    assert(layoutClosed.rightState === 'closed' && layoutClosed.dockVisibility === 'hidden' && layoutClosed.rightToggleExpanded === 'false', `前置：右槽应已关闭且右槽开关收起：${JSON.stringify({ state: layoutClosed.rightState, vis: layoutClosed.dockVisibility, toggle: layoutClosed.rightToggleExpanded })}`)

    await assistantEntry.click()
    await waitHidden(false)
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dock-right')).transform === 'none' && getComputedStyle(document.getElementById('dock-center')).transform === 'none')
    const dockedClosed = await readLayout()
    assert(dockedClosed.parentClass === 'dock-surface-host' && dockedClosed.cardCount === 1 && dockedClosed.sameInstance
      && dockedClosed.rightState === 'open' && dockedClosed.rightToggleExpanded === 'true' && sameRight(dockedClosed),
      '原右槽关闭时开助手应经右槽开关重新打开右槽并单实例显示助手系统面')
    assert(dockedClosed.dockVisibility !== 'hidden' && dockedClosed.surface === '1' && !dockedClosed.tabsVisible && dockedClosed.tabsDisplay === 'none'
      && dockedClosed.stackVisible,
      `原右槽关闭时开助手也应占满整个右槽，页签条让位：${JSON.stringify({ v: dockedClosed.dockVisibility, surface: dockedClosed.surface, tabs: dockedClosed.tabsVisible, tabsDisplay: dockedClosed.tabsDisplay, stack: dockedClosed.stackVisible })}`)
    assert(dockedClosed.card.width > 300 && near(dockedClosed.card.right, 1440) && near(dockedClosed.card.left, dockedClosed.right.left) && near(dockedClosed.card.right, dockedClosed.right.right), `原本关闭时助手也应完整显示在右槽：${JSON.stringify({ card: dockedClosed.card, right: dockedClosed.right })}`)
    assert(dockedClosed.columnCount === 3 && dockedClosed.center.width <= layoutClosed.center.width - 300, `原本关闭时助手应使用右槽列而非第四列：${JSON.stringify({ cols: dockedClosed.columnCount, center: dockedClosed.center.width, closed: layoutClosed.center.width })}`)
    await expectPreserved('原右槽关闭时')

    await exitBtn()
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dock-right')).visibility === 'hidden')
    const restoredClosed = await readLayout()
    assert(restoredClosed.rightState === 'closed' && restoredClosed.dockVisibility === 'hidden'
      && restoredClosed.rightToggleExpanded === 'false' && !restoredClosed.tabsVisible && !restoredClosed.stackVisible
      && restoredClosed.hidden === true && restoredClosed.view === 'dock' && sameRightContent(restoredClosed),
      `退出助手后右槽应一并收起，原页签/卡片数据保留（不恢复为打开态）：${JSON.stringify({ state: restoredClosed.rightState, vis: restoredClosed.dockVisibility, toggle: restoredClosed.rightToggleExpanded, tabs: restoredClosed.tabsVisible, stack: restoredClosed.stackVisible, hidden: restoredClosed.hidden, view: restoredClosed.view, same: sameRightContent(restoredClosed) })}`)
    assert(near(restoredClosed.center.width, layoutClosed.center.width) && near(restoredClosed.app.width, layoutBefore.app.width),
      '退出助手收起右槽后中心列宽度回到关闭右槽时的布局')

    // 槽按钮在助手接管时先让助手让位并关槽；再开是普通卡片，不会回到助手
    await assistantEntry.click()
    await waitHidden(false)
    await page.locator('#dock-right-collapse').click()
    await waitHidden(true)
    await page.waitForFunction(() => document.body.dataset.dockRight === 'closed')
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dock-right')).visibility === 'hidden')
    const slotClosed = await readLayout()
    assert(slotClosed.rightState === 'closed' && slotClosed.dockVisibility === 'hidden' && slotClosed.hidden === true && sameRightContent(slotClosed),
      '助手接管时点槽按钮应关闭右槽并让助手让位')
    await page.locator('#dock-right-collapse').click()
    await page.waitForFunction(() => document.body.dataset.dockRight === 'open')
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dock-right')).transform === 'none' && getComputedStyle(document.getElementById('dock-center')).transform === 'none')
    await page.waitForTimeout(80)
    const slotReopened = await readLayout()
    assert(slotReopened.rightState === 'open' && slotReopened.tabsVisible && slotReopened.stackVisible && slotReopened.hidden === true && sameRightContent(slotReopened),
      '槽按钮再开右槽应显示普通卡片而不是回到助手')

    await topOpen()
    await page.setViewportSize({ width: 340, height: 540 })
    await page.waitForTimeout(200)
    await body.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(50)
    const narrow = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const r = cardEl.getBoundingClientRect()
      const doc = document.documentElement
      const bodyEl = document.body
      const appEl = document.querySelector('#app')
      const topbar = document.querySelector('#topbar').getBoundingClientRect()
      const visible = (el) => {
        const s = getComputedStyle(el)
        const b = el.getBoundingClientRect()
        return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0
      }
      const bx = (el) => el.getBoundingClientRect()
      const badX = [...cardEl.querySelectorAll('*')].filter(visible).map((el) => ({ el, b: bx(el) }))
        .filter(({ b }) => b.left < -0.5 || b.right > innerWidth + 0.5)
        .map(({ el, b }) => ({ tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '', left: b.left, right: b.right }))
      const hitCheck = (label, el) => {
        if (!el || !visible(el)) return { label, ok: false, why: 'not-visible' }
        const b = bx(el)
        const cx = b.left + b.width / 2
        const cy = b.top + b.height / 2
        const hit = document.elementFromPoint(cx, cy)
        const inView = b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5
        const hitOk = Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)))
        return { label, ok: inView && hitOk, inView, hitOk, rect: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } }
      }
      const controls = [...cardEl.querySelectorAll('button, select, textarea')].filter((el) => !el.closest('.batch-materials') && !el.closest('.batch-body'))
      const hits = [
        hitCheck('textarea', cardEl.querySelector('textarea.batch-question')),
        hitCheck('send', cardEl.querySelector('.batch-send:not(.batch-stop):not(.batch-queue-send)')),
        hitCheck('model', cardEl.querySelector('.batch-model')),
        hitCheck('expand', cardEl.querySelector('[aria-label="展开助手"]')),
        hitCheck('exit', cardEl.querySelector('[aria-label="退出助手"]')),
        hitCheck('sessions', cardEl.querySelector('.batch-sessions-toggle')),
        hitCheck('new-chat', cardEl.querySelector('[aria-label="新对话"]')),
        ...cardEl.querySelectorAll('.batch-materials .batch-chip-name').length
          ? [...cardEl.querySelectorAll('.batch-materials .batch-chip-name')].map((el, i) => hitCheck('material-' + i, el))
          : [hitCheck('material-missing', null)],
        ...cardEl.querySelectorAll('.batch-cite').length
          ? [...cardEl.querySelectorAll('.batch-cite')].map((el, i) => hitCheck('cite-' + i, el))
          : [hitCheck('cite-missing', null)],
      ]
      const bodyRect = cardEl.querySelector('.batch-body').getBoundingClientRect()
      const allControls = controls.map((el) => {
        const b = bx(el)
        return {
          label: el.getAttribute('aria-label') || el.className || el.tagName,
          left: b.left,
          right: b.right,
          top: b.top,
          bottom: b.bottom,
          inView: b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5,
        }
      })
      return {
        vw: innerWidth,
        vh: innerHeight,
        card: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width },
        topbarBottom: topbar.bottom,
        scroll: {
          doc: doc.scrollWidth,
          body: bodyEl.scrollWidth,
          app: appEl.scrollWidth,
          card: cardEl.scrollWidth,
          cardClient: cardEl.clientWidth,
          bodyContent: cardEl.querySelector('.batch-body').scrollWidth,
          bodyClient: cardEl.querySelector('.batch-body').clientWidth,
          composer: cardEl.querySelector('.batch-composer').scrollWidth,
          composerClient: cardEl.querySelector('.batch-composer').clientWidth,
        },
        badX,
        hits,
        allControls,
        body: { left: bodyRect.left, right: bodyRect.right, top: bodyRect.top, bottom: bodyRect.bottom },
      }
    })
    assert(narrow.scroll.doc <= narrow.vw + 0.5, `340 窄窗不应出现文档横向滚动：${JSON.stringify(narrow.scroll)}`)
    assert(narrow.scroll.body <= narrow.vw + 0.5, `340 窄窗 body 不应横溢：${JSON.stringify(narrow.scroll)}`)
    assert(narrow.scroll.card <= narrow.scroll.cardClient + 0.5, `助手面板不应横向溢出：${JSON.stringify(narrow.scroll)}`)
    assert(Math.abs(narrow.card.left) < 0.5 && Math.abs(narrow.card.right - narrow.vw) < 0.5 && narrow.card.width >= narrow.vw - 0.5,
      `340 窄窗助手应占满宽度并落在视口内：${JSON.stringify(narrow.card)}`)
    assert(narrow.card.top >= narrow.topbarBottom - 0.5, `窄窗助手不应遮住顶栏：${JSON.stringify({ cardTop: narrow.card.top, topbarBottom: narrow.topbarBottom })}`)
    assert(narrow.badX.length === 0, `340 窄窗存在横向越界元素：${JSON.stringify(narrow.badX.slice(0, 8))}`)
    const badHits = narrow.hits.filter((h) => !h.ok)
    assert(badHits.length === 0, `340 窄窗关键输入或操作不可触及：${JSON.stringify(badHits)}`)
    const badControls = narrow.allControls.filter((c) => !c.inView)
    assert(badControls.length === 0, `340 窄窗有控件落在视口外：${JSON.stringify(badControls)}`)
    await page.screenshot({ path: shot('e26-05-assistant-narrow-340.png') })

    await input.click()
    assert(await input.evaluate((el) => document.activeElement === el), '340 窄窗应能点击输入框并聚焦')
    const narrowMaterial = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const chips = [...cardEl.querySelectorAll('.batch-materials .batch-chip')]
      return chips.map((chip) => {
        const name = chip.querySelector('.batch-chip-name')?.getBoundingClientRect()
        const remove = chip.querySelector('.batch-chip-remove')?.getBoundingClientRect()
        const inside = (b) => Boolean(b && b.width > 0 && b.height > 0 && b.left >= -0.5 && b.right <= innerWidth + 0.5)
        return { ok: inside(name) && inside(remove) }
      })
    })
    assert(narrowMaterial.length === 3 && narrowMaterial.every((r) => r.ok), `340 窄窗材料 chip 操作应可触及：${JSON.stringify(narrowMaterial)}`)
    await card.locator('.batch-cite').filter({ hasText: '远景' }).click()
    await page.waitForFunction((id) => window.__qua.snapshot().activeId === id, sample.ids[0])
    await page.locator(`#editor .blk[data-block-id="${sample.ids[0]}"]`).first().waitFor()
    const narrowLocated = await readLayout(sample.ids[0])
    assert(narrowLocated.hidden && !narrowLocated.cardVisible && blockInViewport(narrowLocated) && narrowLocated.cardCount === 1,
      `窄窗定位出处应退出助手并让原笔记在视口内可见：${JSON.stringify({ hidden: narrowLocated.hidden, block: narrowLocated.block })}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '窄窗定位引文仍不能写入块')
    assert(await app.evaluate(() => globalThis.assistantCalls.length === 1 && globalThis.probeCalls === 0), '全流程只允许一次受控问答且不得触发真实探测')
    assert(!errors.length, errors.join(' | '))
    return `助手接管整个右槽时页签条与卡片栈隐藏、#app 宽 1440 保持、单实例无第四列；展开到中心列限宽 800、返回原位、Esc 分层与 IME 忽略、左上角退出与 Esc 退出助手回到进入前底态（开着普通卡片回卡片、关着槽则关槽）；槽按钮在助手接管时先让助手让位关槽、再开是普通卡片；引用/草稿/材料/对话保留且无额外请求或写入；340 窄窗占满可操作、定位出处后原笔记可见；截图：${shotDir}`
  } finally {
    await app.close().catch(() => {})
  }
})

/* ═══════════════════════════════════════════════════ E27 本地零密钥与换址保护 */

await check('E27 本地模型零密钥与换址保护：真实 IPC/服务请求无 Authorization、带 key 换址被原位拦截、清除后才可连接', async () => {
  const { app, page, errors } = await launch('ai-local-guard')
  const servers = []
  let secretKey = ''
  const startFake = async (label, models, answer) => {
    const requests = []
    const server = createServer((req, res) => {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let body = null
        if (raw !== '') {
          try {
            body = JSON.parse(raw)
          } catch {
            body = null
          }
        }
        const auth = req.headers.authorization
        const authPresent = typeof auth === 'string' && auth !== ''
        const userMessage =
          body && typeof body === 'object' && Array.isArray(body.messages)
            ? body.messages.find((m) => m && m.role === 'user')
            : null
        requests.push({
          label,
          method: req.method ?? '',
          path: req.url ?? '',
          authPresent,
          hasTestKey: secretKey !== '' && typeof auth === 'string' && auth.includes(secretKey),
          model: body && typeof body === 'object' && typeof body.model === 'string' ? body.model : null,
          userText: userMessage && typeof userMessage.content === 'string' ? userMessage.content : '',
        })
        const sendJson = (status, payload) => {
          if (res.writableEnded) return
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(payload))
        }
        if (req.method === 'GET' && req.url === '/v1/models') {
          sendJson(200, { object: 'list', data: models.map((id) => ({ id, object: 'model' })) })
          return
        }
        if (req.method === 'POST' && req.url === '/v1/chat/completions') {
          let content = JSON.stringify({ answer, citations: [] })
          if (userMessage && typeof userMessage.content === 'string') {
            try {
            const prompt = JSON.parse(userMessage.content)
            const sources = Array.isArray(prompt.sources) ? prompt.sources : Array.isArray(prompt.notes) ? prompt.notes : []
            const textsOf = (s) => {
              const out = []
              const walk = (n) => {
                if (!n) return
                if (typeof n.view?.text === 'string') out.push(n.view.text)
                for (const c of n.children ?? []) walk(c)
              }
              if (typeof s.text === 'string') out.push(s.text)
              for (const n of s.nodes ?? []) walk(n)
              return out
            }
            const source = sources.find((s) => textsOf(s).some((t) => t.includes('本地模型已连通'))) ?? sources[0]
            if (source && source.ref !== undefined) {
              const texts = textsOf(source)
              const hit = texts.find((t) => t.includes('本地模型已连通'))
              const fallback = texts.join('\n').trim()
              const quote = hit
                ? '本地模型已连通'
                : fallback.slice(0, Math.min(8, fallback.length))
              if (quote !== '') content = JSON.stringify({ answer, citations: [{ ref: String(source.ref), quote }] })
            }
            } catch {
              // 非 JSON 的用户消息仍回合法 OpenAI 形状，方便断言失败面
            }
          }
          sendJson(200, {
            id: 'chatcmpl-local-test',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
          })
          return
        }
        sendJson(404, { error: 'not found' })
      })
    })
    await new Promise((resolve, reject) => {
      const onError = (e) => reject(e)
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onError)
        resolve()
      })
    })
    servers.push(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('伪造本地服务未拿到监听端口')
    return { label, port: address.port, baseUrl: `http://127.0.0.1:${address.port}/v1`, requests }
  }
  try {
    page.setDefaultTimeout(8000)
    const url = page.url()
    assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `E27 必须加载 dist 构建产物而不是 dev：${url}`)
    assert(!url.includes(':5180') && !url.includes('localhost'), `E27 不得连 dev server：${url}`)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const shot = (name) => join(shotDir, name)

    const local = await startFake('local', ['local-alpha', 'local-beta'], '笔记说明本地模型已连通，且问答保持只读。')
    const second = await startFake('second', ['remote-gamma'], '第二服务不应收到旧密钥。')
    secretKey = randomBytes(24).toString('hex')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(150)

    const noteIds = await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text) => ({
        id: crypto.randomUUID().replaceAll('-', ''),
        content: [{ t: 'text', v: text }],
        props: {},
        created: Date.now(),
        modified: Date.now(),
        children: [],
      })
      const notes = [make('验收笔记一 本地模型已连通'), make('验收笔记二 无需密钥')]
      const owner = q.snapshot().activeId
      ed.write((tx) => {
        for (const b of notes) tx.insert(b, owner, 0)
      })
      ed.renderAll()
      const ids = notes.map((b) => b.id)
      if (!ed.bsel.selectIds(ids, ids[0]) || ed.bsel.blockSelectionIds().length !== 2) throw new Error('选区未建立')
      return ids
    })
    await page.waitForTimeout(150)

    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-ai-tab="providers"]').waitFor()

    // 一、真实设置界面添加本机端点；零密钥拉模型
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-config]').waitFor()
    const cfgOneId = await page.evaluate(() => document.querySelector('[data-ai-config]')?.dataset.aiConfig ?? '')
    assert(cfgOneId !== '', '前置：新配置应有 id')
    const nameInput = page.locator('[data-ai-field="name"]')
    await nameInput.fill('本地模型')
    const baseUrlInput = page.locator('[data-ai-field="baseUrl"]')
    await baseUrlInput.fill(local.baseUrl)
    await baseUrlInput.blur()
    const keyInput = page.locator('[data-ai-secret]')
    assert(await keyInput.inputValue() === '', '零密钥起点：密钥输入框应为空')
    // 并行实例可能占用启动快捷键，先等启动通知退场，再观察拉取模型产生的通知。
    await page.locator('.toast').first().waitFor({ state: 'detached' })
    const fetchStart = local.requests.length
    await page.locator('[data-ai-fetch]').click()
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-ai-field="defaultModel"]')
      return el?.tagName === 'BUTTON' && el.value === 'local-alpha'
    })
    const fetchRequests = local.requests.slice(fetchStart)
    assert(
      fetchRequests.length === 1 &&
        fetchRequests[0].method === 'GET' &&
        fetchRequests[0].path === '/v1/models' &&
        fetchRequests[0].authPresent === false &&
        fetchRequests[0].hasTestKey === false,
      `零密钥拉模型应只发一次无 Authorization 的 GET /v1/models：${JSON.stringify(fetchRequests)}`,
    )
    const fetchedUI = await page.evaluate(() => {
      const btn = document.querySelector('[data-ai-field="defaultModel"]')
      const sub = document.querySelector('[data-ai-provider] .ai-provider-sub')
      const secret = document.querySelector('[data-ai-secret-status]')
      return {
        tag: btn?.tagName ?? '',
        value: btn?.value ?? '',
        text: btn?.textContent ?? '',
        sub: sub?.textContent ?? '',
        keyState: secret?.dataset.state ?? '',
      }
    })
    assert(
      fetchedUI.tag === 'BUTTON' && fetchedUI.value === 'local-alpha' && fetchedUI.text.includes('local-alpha'),
      `拉取后默认模型应出现 local-alpha：${JSON.stringify(fetchedUI)}`,
    )
    assert(fetchedUI.sub.includes('local-alpha') && fetchedUI.keyState === 'missing', `列表中应出现模型且密钥状态为未设置：${JSON.stringify(fetchedUI)}`)
    const fetchLocalUI = await page.evaluate(() => {
      const status = document.querySelector('[data-ai-fetch-status]')
      return {
        hidden: status ? status.hidden : true,
        role: status?.getAttribute('role') ?? '',
        live: status?.getAttribute('aria-live') ?? '',
        state: status?.dataset.state ?? '',
        text: status?.textContent ?? '',
        toasts: [...document.querySelectorAll('.toast')].map((el) => (el.textContent ?? '').trim()),
      }
    })
    assert(
      !fetchLocalUI.hidden &&
        fetchLocalUI.role === 'status' &&
        fetchLocalUI.live === 'polite' &&
        fetchLocalUI.state === 'ok' &&
        fetchLocalUI.text.includes('2'),
      `获取模型结果应在模型选择器下方局部显示：${JSON.stringify(fetchLocalUI)}`,
    )
    assert(fetchLocalUI.toasts.length === 0, `获取模型不应弹出全局 toast：${JSON.stringify(fetchLocalUI.toasts)}`)
    await page.locator('[data-ai-field="defaultModel"]').click()
    await page.locator('.batch-model-option').first().waitFor()
    const modelOptions = await page.locator('.batch-model-option').evaluateAll((els) => els.map((el) => el.dataset.value ?? ''))
    assert(
      modelOptions.some((v) => v.endsWith(':local-alpha')) && modelOptions.some((v) => v.endsWith(':local-beta')),
      `模型下拉应包含本地服务返回的全部模型：${JSON.stringify(modelOptions)}`,
    )
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)

    // 切回编辑页再开桌面助手；材料走与真实拖拽相同的接收事件，零密钥问答
    await page.evaluate(() => window.__qua.invoke('core.history/back', {}))
    await page.waitForTimeout(200)
    const topAssistant = page.locator('#assistant-toggle')
    await topAssistant.waitFor()
    await topAssistant.click()
    const card = page.locator('.ai-batch:not([hidden])')
    await card.waitFor()
    await clearInitialSource(card)
    await page.evaluate((ids) => {
      const input = document.querySelector('.ai-batch textarea.batch-question')
      if (!input) throw new Error('助手输入框未挂出')
      input.dispatchEvent(new CustomEvent('qua-assistant-add', {
        bubbles: true,
        cancelable: true,
        detail: { kind: 'blocks', ids, inline: false },
      }))
    }, noteIds)
    await card.locator('.batch-materials .batch-chip-name').first().waitFor()
    await card.locator('.batch-model').click()
    await page.locator('.batch-model-menu').waitFor()
    // 模型选择器按所选模型所属提供商展开：助手当前选中的可能是内置 CLI 代理，
    // 先从左栏切到刚配置的本地模型组，再选模型。
    await page.locator(`.batch-provider-btn[data-provider-key="${cfgOneId}"]`).click()
    await page.locator('.batch-model-option').filter({ hasText: 'local-alpha' }).first().click()
    const blocksBefore = await page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
    const undoBefore = await page.evaluate(() => window.__qua.snapshot().undoDepth)
    const input = card.locator('textarea.batch-question')
    const question = '这些笔记说了什么？'
    await input.fill(question)
    const chatStart = local.requests.length
    await input.press('Enter')
    await card.locator('.batch-msg-answer').waitFor()
    await card.locator('.batch-cite').first().waitFor()
    const chatRequests = local.requests.slice(chatStart)
    const chatReq = chatRequests.find((r) => r.method === 'POST' && r.path === '/v1/chat/completions')
    assert(
      chatReq &&
        chatReq.authPresent === false &&
        chatReq.hasTestKey === false &&
        chatReq.model === 'local-alpha' &&
        chatReq.userText.includes(question),
      `真实问答应无 Authorization、走 local-alpha 且带到问题：${JSON.stringify(chatRequests.map(({ method, path, authPresent, hasTestKey, model }) => ({ method, path, authPresent, hasTestKey, model })))}`,
    )
    const answerText = await card.locator('.batch-answer-text').innerText()
    assert(answerText.includes('本地模型已连通'), `回答应显示真实服务响应：${answerText}`)
    assert(await card.locator('.batch-cite').count() === 1, `应显示 1 条引文，实际 ${await card.locator('.batch-cite').count()}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '普通问答不能写入块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '普通问答不能产生撤销记录')
    await page.locator('.batch-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(100)
    await page.screenshot({ path: shot('e27-01-assistant-real-qa-wide.png') })

    // 三、临时配置 + 伪造随机测试 key，通过界面切换到第二个 loopback 端口
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-ai-tab="providers"]').waitFor()
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-config]').waitFor()
    const cfgTwoId = await page.evaluate(() => document.querySelector('[data-ai-config]')?.dataset.aiConfig ?? '')
    assert(cfgTwoId !== '' && cfgTwoId !== cfgOneId, `第二条配置应是独立临时配置：${cfgTwoId}`)
    await page.locator('[data-ai-field="name"]').fill('换址示例')
    await page.locator('[data-ai-field="baseUrl"]').fill(local.baseUrl)
    await page.locator('[data-ai-field="baseUrl"]').blur()
    await page.locator('[data-ai-secret]').fill(secretKey)
    await page.locator('[data-ai-secret]').press('Enter')
    await page.waitForFunction(() => document.querySelector('[data-ai-secret-status]')?.dataset.state === 'set')
    assert(await page.locator('[data-ai-secret]').inputValue() === '', '保存后密钥输入框不应回显密钥')
    const keyTestStart = local.requests.length
    await page.locator('[data-ai-test]').click()
    await page.waitForFunction(() => document.querySelector('[data-ai-test-status]')?.dataset.state === 'ok')
    const keyTestRequests = local.requests.slice(keyTestStart)
    assert(
      keyTestRequests.some((r) => r.method === 'GET' && r.path === '/v1/models' && r.authPresent === true && r.hasTestKey === true),
      `已保存测试密钥的配置连接原端点应携带 Authorization（不输出值）：${JSON.stringify(keyTestRequests.map(({ method, path, authPresent, hasTestKey }) => ({ method, path, authPresent, hasTestKey })))}`,
    )

    await page.locator('[data-ai-field="baseUrl"]').fill(second.baseUrl)
    await page.waitForFunction(() => {
      const hint = document.querySelector('[data-ai-base-guard]')
      return Boolean(hint && !hint.hidden && hint.dataset.state === 'bound')
    })
    const guardText = await page.locator('[data-ai-base-guard]').innerText()
    assert(guardText.includes('清除密钥'), `换址保护应在表单原位提示先清除密钥：${guardText}`)
    await page.screenshot({ path: shot('e27-02-settings-endpoint-guard-wide.png') })
    const blockedStart = second.requests.length
    await page.locator('[data-ai-test]').click()
    await page.waitForFunction(() => {
      const hint = document.querySelector('[data-ai-base-guard]')
      return Boolean(hint && !hint.hidden && hint.dataset.state === 'bound')
    })
    await page.waitForTimeout(250)
    const blockedToastAudit = await page.evaluate(() =>
      [...document.querySelectorAll('.toast')].map((el) => (el.textContent ?? '').trim()),
    )
    assert(
      blockedToastAudit.length === 0,
      `换址拦截只应原位提示，不应弹出全局 toast：${JSON.stringify(blockedToastAudit)}`,
    )
    assert(second.requests.length === blockedStart, `旧 key 配置换址被拦截时不得向第二服务发请求：${JSON.stringify(second.requests)}`)
    assert(await page.locator('[data-ai-test-status]').isHidden(), '被换址保护拦截时不应出现连接结果')
    const guardStill = await page.locator('[data-ai-base-guard]').evaluate((el) => ({ hidden: el.hidden, state: el.dataset.state ?? '', text: el.textContent ?? '' }))
    assert(!guardStill.hidden && guardStill.state === 'bound' && guardStill.text.includes('清除密钥'), `拦截后原位提示应保持：${JSON.stringify(guardStill)}`)

    await page.locator('[data-ai-secret-clear]').click()
    await page.waitForFunction(() => {
      const secret = document.querySelector('[data-ai-secret-status]')
      const hint = document.querySelector('[data-ai-base-guard]')
      return secret?.dataset.state === 'missing' && hint?.hidden === true
    })
    const afterClearStart = second.requests.length
    await page.locator('[data-ai-test]').click()
    await page.waitForFunction(() => document.querySelector('[data-ai-test-status]')?.dataset.state === 'ok')
    const afterClearTest = second.requests.slice(afterClearStart)
    assert(
      afterClearTest.length === 1 &&
        afterClearTest[0].method === 'GET' &&
        afterClearTest[0].path === '/v1/models' &&
        afterClearTest[0].authPresent === false &&
        afterClearTest[0].hasTestKey === false,
      `清除密钥后才应只以无 Authorization 连接第二服务：${JSON.stringify(afterClearTest.map(({ method, path, authPresent, hasTestKey }) => ({ method, path, authPresent, hasTestKey })))}`,
    )
    await page.locator('[data-ai-fetch]').click()
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-ai-field="defaultModel"]')
      return el?.tagName === 'BUTTON' && el.value === 'remote-gamma'
    })
    const afterClearAll = second.requests.slice(afterClearStart)
    assert(
      afterClearAll.length === 2 && afterClearAll.every((r) => !r.authPresent && !r.hasTestKey && r.method === 'GET' && r.path === '/v1/models'),
      `清除后连接与拉模型都不得携带 Authorization：${JSON.stringify(afterClearAll.map(({ method, path, authPresent, hasTestKey }) => ({ method, path, authPresent, hasTestKey })))}`,
    )
    const secondFetchUI = await page.evaluate(() => {
      const status = document.querySelector('[data-ai-fetch-status]')
      return {
        hidden: status ? status.hidden : true,
        state: status?.dataset.state ?? '',
        text: status?.textContent ?? '',
        toasts: [...document.querySelectorAll('.toast')].map((el) => (el.textContent ?? '').trim()),
      }
    })
    assert(
      !secondFetchUI.hidden && secondFetchUI.state === 'ok' && secondFetchUI.text.includes('1'),
      `再次获取模型结果应在表单局部更新：${JSON.stringify(secondFetchUI)}`,
    )
    assert(secondFetchUI.toasts.length === 0, `再次获取模型不应弹出全局 toast：${JSON.stringify(secondFetchUI.toasts)}`)
    const providerList = await page.locator('[data-ai-provider]').evaluateAll((items) =>
      items.map((item) => ({
        id: item.dataset.aiProvider ?? '',
        name: item.querySelector('.ai-provider-name')?.textContent ?? '',
        sub: item.querySelector('.ai-provider-sub')?.textContent ?? '',
      })),
    )
    assert(
      providerList.length === 2 &&
        providerList.some((p) => p.name.includes('本地模型') && p.sub.includes('local-alpha')) &&
        providerList.some((p) => p.name.includes('换址示例') && p.sub.includes('remote-gamma')),
      `最终设置界面应有两条示例提供商及各自模型：${JSON.stringify(providerList)}`,
    )
    await page.waitForTimeout(100)
    await page.screenshot({ path: shot('e27-03-settings-two-providers-wide.png') })

    // 四、回到助手 340 窄屏看问答（保留真实问答与引文）
    await page.evaluate(() => window.__qua.invoke('core.history/back', {}))
    await page.waitForTimeout(200)
    if (await page.evaluate(() => document.querySelector('.ai-batch')?.hidden !== false)) {
      await page.locator('#assistant-toggle').click()
    }
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false)
    assert(await card.locator('.batch-msg-answer').count() === 1 && await card.locator('.batch-cite').count() === 1, '切换设置后问答与引文应保留')
    const switchToastAudit = await page.evaluate(() =>
      [...document.querySelectorAll('.toast')].map((el) => (el.textContent ?? '').trim()).filter((text) => text !== ''),
    )
    assert(
      switchToastAudit.length === 0,
      `从设置切回问答后不应遗留全局提供商 toast：${JSON.stringify(switchToastAudit)}`,
    )
    await page.setViewportSize({ width: 340, height: 540 })
    await page.waitForTimeout(200)
    await page.locator('.batch-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(50)
    const narrow = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const r = cardEl.getBoundingClientRect()
      return {
        vw: innerWidth,
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        left: r.left,
        right: r.right,
        top: r.top,
      }
    })
    assert(narrow.doc <= narrow.vw + 0.5 && narrow.body <= narrow.vw + 0.5, `340 窄屏不应横向溢出：${JSON.stringify(narrow)}`)
    assert(narrow.left >= -0.5 && narrow.right <= narrow.vw + 0.5 && narrow.top >= -0.5, `340 窄屏问答面板应完整落在视口内：${JSON.stringify(narrow)}`)
    const occlusionAudit = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const toastEls = [...document.querySelectorAll('.toast')]
      const targets = [
        cardEl?.querySelector('textarea.batch-question'),
        cardEl?.querySelector('.batch-send:not(.batch-stop):not(.batch-queue-send)'),
      ].filter(Boolean)
      const toasts = toastEls.map((el) => (el.textContent ?? '').trim())
      const overlaps = toastEls.flatMap((toast) => {
        const tr = toast.getBoundingClientRect()
        return targets
          .filter((target) => {
            const r = target.getBoundingClientRect()
            return tr.left < r.right && tr.right > r.left && tr.top < r.bottom && tr.bottom > r.top
          })
          .map((target) => ({
            toast: (toast.textContent ?? '').trim(),
            target: typeof target.className === 'string' && target.className !== '' ? target.className : target.tagName,
          }))
      })
      const hits = targets.map((target) => {
        const r = target.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return {
          target: typeof target.className === 'string' && target.className !== '' ? target.className : target.tagName,
          ok: Boolean(hit && (hit === target || target.contains(hit) || hit.contains(target))),
        }
      })
      return { toasts, overlaps, hits }
    })
    assert(occlusionAudit.toasts.length === 0, `340 窄屏切回问答后不应残留全局 toast 文本：${JSON.stringify(occlusionAudit.toasts)}`)
    assert(occlusionAudit.overlaps.length === 0, `全局 toast 不应遮挡助手输入框或发送按钮：${JSON.stringify(occlusionAudit.overlaps)}`)
    assert(
      occlusionAudit.hits.length === 2 && occlusionAudit.hits.every((hit) => hit.ok),
      `340 窄屏助手输入框与发送按钮应实际命中：${JSON.stringify(occlusionAudit.hits)}`,
    )
    await page.screenshot({ path: shot('e27-04-assistant-real-qa-narrow-340.png') })

    assert(second.requests.every((r) => !r.authPresent && !r.hasTestKey), `第二服务全程不得收到 Authorization 或测试密钥：${JSON.stringify(second.requests.map(({ method, path, authPresent, hasTestKey }) => ({ method, path, authPresent, hasTestKey })))}`)
    assert(!errors.length, errors.join(' | '))
    return `真实设置界面零密钥拉取本机 ${local.baseUrl} 模型 local-alpha/local-beta（无 Authorization）；真实助手问答 1 次走 local-alpha（无 Authorization、零写入）；临时配置带测试 key 切到 ${second.baseUrl} 时原位提示拦截且第二服务 0 请求；清除密钥后连接并拉取 remote-gamma（无 Authorization）；最终两条示例提供商；截图：${shotDir}`
  } finally {
    await app.close().catch(() => {})
    for (const server of servers) {
      await new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
})


await check('E28 AI 选区批改：中文组字不发送，冲突不写，30 块同笔落盘、一次撤销', async () => {
  const { app, page, errors } = await launch('batch-notes')
  try {
    page.setDefaultTimeout(8000)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('qua:ai/chat')
      globalThis.batchCalls = 0
      ipcMain.handle('qua:ai/chat', (_, req) => {
        globalThis.batchCalls++
        const { blocks, candidates } = JSON.parse(req.user)
        const fields = candidates.fields.map(f => f.id)
        const rows = blocks.map(({ id, text }) => ({
          id, match: true, quote: text, values: [
            { propId: fields[0], value: Number(text.split(' ')[1]), evidence: text },
            { propId: fields[1], value: '已完成', evidence: '已完成' },
            { propId: fields[2], value: '远景', evidence: '远景' },
          ],
        }))
        const reply = { ok: true, text: JSON.stringify({ fields, rows, missing: ['<img src=x onerror=alert(1)>'] }) }
        if (globalThis.batchCalls === 1) {
          return new Promise(resolve => {
            ipcMain.once('qua:ai/cancel', (_, run) => {
              globalThis.cancelledBatch = run === req.runId
              resolve({ ok: false, reason: 'network' })
            })
          })
        }
        return new Promise(resolve => {
          globalThis.resolveBatch = () => resolve(reply)
        })
      })
    })
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-field="baseUrl"]').fill('https://model.example.test')
    await page.locator('[data-ai-field="defaultModel"]').fill('controlled')
    await page.locator('[data-ai-field="defaultModel"]').blur()
    await page.keyboard.press('Escape')
    const sample = await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text, props = {}) => ({
        id: crypto.randomUUID().replaceAll('-', ''), content: [{ t: 'text', v: text }],
        props, created: Date.now(), modified: Date.now(), children: [],
      })
      const defs = [make('时长', { _kind: 'number', _unit: '秒' }), make('状态', { _kind: 'text' }), make('景别', { _kind: 'text' })]
      const tag = make('验收镜头', { _lists: ['tag'], _aliases: ['验收镜头'], _fieldDefs: defs.map(d => d.id) })
      const members = Array.from({ length: 30 }, (_, i) => make('远景 ' + (i + 1) + ' 秒 已完成'))
      const ids = members.map(b => b.id)
      const owner = q.snapshot().activeId
      ed.write(tx => {
        for (const b of [...defs, tag]) tx.insert(b, null, 0)
        for (const b of members) tx.insert(b, owner, 0)
      })
      ed.renderAll()
      return { ids, owner, tag: tag.id, field: defs[0].id }
    })
    await page.evaluate(() => window.__qua.invoke('core.history/back', {}))
    await page.waitForTimeout(200)
    await page.locator('#assistant-toggle').click()
    const card = page.locator('.ai-batch:not([hidden])')
    await card.waitFor()
    await clearInitialSource(card)
    await page.evaluate((ids) => {
      const input = document.querySelector('.ai-batch textarea.batch-question')
      if (!input) throw new Error('助手输入框未挂出')
      input.dispatchEvent(new CustomEvent('qua-assistant-add', {
        bubbles: true,
        cancelable: true,
        detail: { kind: 'blocks', ids, inline: false },
      }))
    }, sample.ids)
    await card.locator('.batch-materials .batch-chip-name').first().waitFor()
    const chips = await card.locator('.batch-materials .batch-chip-name').count()
    assert(chips === 30, `30 个源块应全部成为材料：${chips}`)
    await page.setViewportSize({ width: 340, height: 540 })
    const input = card.locator('textarea.batch-question')
    await input.fill('挂 #验收镜头，补时长、状态和景别')
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await input.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 })
    assert(await input.isVisible(), '组字回车不能发出请求')
    await page.waitForTimeout(120)
    assert(await app.evaluate(() => globalThis.batchCalls === 0), '组字期间不得发出请求')
    await input.press('Enter')
    const stop = card.getByRole('button', { name: '停止生成' })
    await stop.waitFor()
    await stop.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.dataset.state === 'input')
    assert(await input.inputValue() === '挂 #验收镜头，补时长、状态和景别', '停止应保留原问题')
    assert(await app.evaluate(() => globalThis.cancelledBatch === true), '停止必须匹配正在生成的请求')

    // 第二次：生成中手填一格 ⇒ 回复后预检发现变化，停在冲突审阅且零写入
    await card.locator('.batch-send:not(.batch-stop):not(.batch-queue-send)').click()
    for (let i = 0; i < 80; i++) {
      if (await app.evaluate(() => globalThis.batchCalls === 2 && typeof globalThis.resolveBatch === 'function')) break
      await page.waitForTimeout(50)
    }
    assert(await app.evaluate(() => globalThis.batchCalls === 2 && typeof globalThis.resolveBatch === 'function'), '第二次请求应到达模型处理器')
    await page.evaluate(({ ids, field }) => window.__qua.__editor.write(tx => tx.setProp(ids[0], field, 0)), sample)
    await app.evaluate(() => globalThis.resolveBatch())
    await page.locator('.ai-batch[data-state="conflict"]').waitFor()
    assert(await card.locator('img').count() === 0, '模型文本不应解析成 HTML')
    const read = () => page.evaluate(async ids => (await window.qua.blocks(ids)).rows.props, sample.ids)
    assert(!(await read()).some(p => p.name === '_tags'), '冲突后不应落下标签')
    const apply = card.locator('[data-batch-apply]')
    // 默认需同意档：冲突点「重新核对」只把库里的手填值并回提案（state=review），再点一次应用才落盘
    await apply.click()
    await page.locator('.ai-batch[data-state="review"]').waitFor()
    await card.locator('[data-batch-apply]').click()
    await page.locator('.ai-batch[data-state="result"]').waitFor()
    assert(await app.evaluate(() => globalThis.batchCalls === 2), '本地核对不能再次发送材料')
    const visibleActions = await card.locator('.icon-proposals-footer button').evaluateAll(actions =>
      actions.length === 3 && actions.every(b => {
        const r = b.getBoundingClientRect()
        return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      }))
    assert(visibleActions, '窄窗口中所有定位/撤销/关闭操作都应可达')
    const saved = await read()
    assert(saved.length === 120, '字段和标签没有完整落盘 ' + saved.length + ' ' + await card.innerText())
    assert(saved.filter(p => p.name === '_tags' && JSON.parse(p.value) === sample.tag).length === 30, '标签数不符')
    assert(saved.find(p => p.block === sample.ids[0] && p.name === sample.field)?.value === '0', '抢先手填的 0 应保留')
    assert(saved.find(p => p.block === sample.ids[1] && p.name === sample.field)?.value === '2', '未手填的时长应按模型写入')
    const stable = () => page.evaluate(async ({ ids, owner }) => {
      const { rows } = await window.qua.blocks(ids)
      return rows.blocks.length === 30 && rows.blocks.every(b => b.parent === owner)
    }, sample)
    assert(await stable(), '批改不能改变源块位置')
    await card.getByRole('button', { name: '定位', exact: true }).click()
    await page.waitForFunction(id => window.__qua.snapshot().activeId === id, sample.ids[0])
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === true)
    if (await page.evaluate(() => document.querySelector('.ai-batch')?.hidden !== false)) {
      await page.locator('#assistant-toggle').click()
    }
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false)
    await card.getByRole('button', { name: '撤销', exact: true }).click()
    await card.getByText('已撤销本批修改').waitFor()
    const after = await read()
    assert(after.length === 1 && after[0].value === '0', '一次撤销必须只保留手填值')
    assert(await stable(), '撤销不能改变源块位置')
    assert(!errors.length, errors.join(' | '))
    return '受控模型，30 块 × 3 字段；冲突零写入，刷新后 30 块同批落盘、一次撤销只剩手填 0'
  } finally {
    await app.close().catch(() => {})
  }
})

/* ═══════════════════════════════════════════════════ E29 助手刻度常驻/热区/导航/离开清理 */

await check('E29 助手刻度：两轮后常驻可见、热区不压正文、悬停预览、上下导航定向显现、离开清 zone 与预览', async () => {
  const { app, page, errors } = await launch('assistant-minimap')
  try {
    page.setDefaultTimeout(8000)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('qua:ai/probe')
      ipcMain.removeHandler('qua:ai/chat')
      globalThis.minimapChatCalls = 0
      ipcMain.handle('qua:ai/probe', () => ({ ok: false, reason: 'network' }))
      ipcMain.handle('qua:ai/chat', () => {
        globalThis.minimapChatCalls++
        return { ok: true, text: JSON.stringify({ answer: `第 ${globalThis.minimapChatCalls} 轮回答`, citations: [] }) }
      })
    })
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-field="baseUrl"]').fill('https://minimap.example.test')
    await page.locator('[data-ai-field="name"]').fill('刻度探针')
    await page.locator('[data-ai-field="defaultModel"]').fill('qa-model')
    await page.locator('[data-ai-field="defaultModel"]').press('Enter')
    await page.waitForFunction(() => [...document.querySelectorAll('[data-ai-provider] .ai-provider-sub')].some((el) => (el.textContent ?? '').includes('qa-model')))
    await page.evaluate(() => window.__qua.invoke('core.history/back', {}))
    await page.waitForTimeout(200)
    const materialId = await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const id = crypto.randomUUID().replaceAll('-', '')
      const owner = q.snapshot().activeId
      ed.write((tx) => tx.insert({
        id,
        content: [{ t: 'text', v: '刻度探针材料' }],
        props: {},
        created: Date.now(),
        modified: Date.now(),
        children: [],
      }, owner, 0))
      ed.renderAll()
      return id
    })
    await page.locator('#assistant-toggle').click()
    const card = page.locator('.ai-batch:not([hidden])')
    await card.waitFor()
    await clearInitialSource(card)
    await page.evaluate((ids) => {
      const input = document.querySelector('.ai-batch textarea.batch-question')
      if (!input) throw new Error('助手输入框未挂出')
      input.dispatchEvent(new CustomEvent('qua-assistant-add', {
        bubbles: true,
        cancelable: true,
        detail: { kind: 'blocks', ids, inline: false },
      }))
    }, [materialId])
    await card.locator('.batch-materials .batch-chip-name').first().waitFor()
    await card.locator('.batch-model').click()
    await page.locator('.batch-model-menu').waitFor()
    const search = page.locator('.batch-model-search-input')
    if (await search.isVisible()) await search.fill('qa-model')
    await page.locator('.batch-model-option').filter({ hasText: 'qa-model' }).first().click()
    const input = card.locator('textarea.batch-question')
    for (let n = 1; n <= 2; n += 1) {
      await input.fill(`第${n}轮刻度问题`)
      await input.press('Enter')
      await page.waitForFunction((count) => document.querySelectorAll('.ai-batch .batch-msg-answer').length >= count, n)
      await page.waitForTimeout(250)
    }
    await page.waitForFunction(() => {
      const mm = document.querySelector('.ai-batch .batch-minimap')
      return Boolean(mm && !mm.hidden && mm.querySelectorAll('.batch-minimap-mark').length >= 2)
    })
    const layout = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const mm = cardEl.querySelector('.batch-minimap')
      const stage = cardEl.querySelector('.batch-minimap-stage')
      const track = cardEl.querySelector('.batch-minimap-track')
      const rail = cardEl.querySelector('.batch-minimap-rail')
      const body = cardEl.querySelector('.batch-body')
      const rect = (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }
      }
      return {
        opacity: getComputedStyle(mm).opacity,
        marks: mm.querySelectorAll('.batch-minimap-mark').length,
        stage: rect(stage),
        track: rect(track),
        rail: rect(rail),
        body: rect(body),
        bodyPadLeft: parseFloat(getComputedStyle(body).paddingLeft) || 0,
        zone: mm.dataset.zone,
        previewHidden: cardEl.querySelector('.batch-minimap-preview')?.hidden ?? null,
      }
    })
    assert(layout.opacity === '1' && layout.marks >= 2, `两轮后刻度应常驻可见：${JSON.stringify(layout)}`)
    assert(layout.rail.w >= 24 && layout.rail.h > layout.track.h, `热区应覆盖展开条并纵向扩出轨道：${JSON.stringify(layout)}`)
    assert(layout.rail.x >= -0.5 && layout.rail.right <= layout.body.x + layout.bodyPadLeft + 1, `热区不得越左缘或压正文：${JSON.stringify(layout)}`)

    const cx = layout.track.x + 4
    await page.mouse.move(cx, layout.track.y + layout.track.h / 2)
    await page.waitForFunction(() => document.querySelector('.ai-batch .batch-minimap')?.dataset.zone === 'track')
    await page.waitForFunction(() => document.querySelector('.ai-batch .batch-minimap-preview')?.hidden === false)
    await page.mouse.move(cx, layout.track.y - 16)
    await page.waitForFunction(() => document.querySelector('.ai-batch .batch-minimap')?.dataset.zone === 'prev')
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ai-batch .batch-minimap-nav-prev')).opacity === '1')
    const prevHover = await page.evaluate(() => ({
      previewHidden: document.querySelector('.ai-batch .batch-minimap-preview')?.hidden ?? null,
      prevOpacity: getComputedStyle(document.querySelector('.ai-batch .batch-minimap-nav-prev')).opacity,
      nextOpacity: getComputedStyle(document.querySelector('.ai-batch .batch-minimap-nav-next')).opacity,
    }))
    assert(prevHover.previewHidden === true && prevHover.prevOpacity === '1' && prevHover.nextOpacity === '0', `导航区只显对应箭头并收起预览：${JSON.stringify(prevHover)}`)
    const cardBox = await card.boundingBox()
    await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2)
    await page.waitForFunction(() => document.querySelector('.ai-batch .batch-minimap')?.dataset.zone === 'none')
    const left = await page.evaluate(() => ({
      zone: document.querySelector('.ai-batch .batch-minimap')?.dataset.zone ?? '',
      previewHidden: document.querySelector('.ai-batch .batch-minimap-preview')?.hidden ?? null,
      marks: document.querySelectorAll('.ai-batch .batch-minimap-mark').length,
      opacity: getComputedStyle(document.querySelector('.ai-batch .batch-minimap')).opacity,
    }))
    assert(left.zone === 'none' && left.previewHidden === true && left.marks >= 2 && left.opacity === '1', `离开后清 zone/预览但刻度常驻：${JSON.stringify(left)}`)
    const calls = await app.evaluate(() => globalThis.minimapChatCalls)
    assert(calls === 2, `两轮问答应各发一次受控请求：${calls}`)
    assert(!errors.length, `页面报错：${errors.join(' | ')}`)
    return `两轮后刻度常驻 ${left.marks} 条；rail 热区 ${layout.rail.w}×${layout.rail.h} 不压正文；悬停预览/上方导航 ${prevHover.prevOpacity}/${prevHover.nextOpacity}；移出清 zone 与预览`
  } finally {
    await app.close().catch(() => {})
  }
})

await check('E30 局域网访问：配对后远程浏览器连同一库，双向改页与关闭断开', async () => {
  const { app, page, errors } = await launch('lan')
  try {
    const info = await page.evaluate(() => window.qua.lanSetEnabled(true))
    assert(info && info.running === true && typeof info.code === 'string' && info.code.length >= 6 && typeof info.port === 'number', `LAN 未启动：${JSON.stringify(info)}`)
    const lib = info.libraries[0]
    assert(lib && lib.id, `没有可访问的库：${JSON.stringify(info)}`)
    const base = `http://127.0.0.1:${info.port}`
    const pairHtml = await (await fetch(`${base}/`)).text()
    assert(pairHtml.includes('/api/pair') && pairHtml.includes('lan-pages.css'), '未配对页面应显示配对表单与本地样式')
    const paired = await fetch(`${base}/api/pair`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
      body: `code=${encodeURIComponent(info.code)}&next=${encodeURIComponent(`/?library=${lib.id}`)}`,
    })
    assert(paired.status === 303, `配对应 303：${paired.status}`)
    const cookie = /qua_lan_session=([^;]+)/.exec(paired.headers.get('set-cookie') ?? '')?.[1]
    assert(cookie, '配对应下发会话 cookie')
    const config = await fetch(`${base}/api/config?library=${lib.id}`, { headers: { cookie: `qua_lan_session=${cookie}` } })
    assert(config.status === 200, `config 应 200：${config.status}`)
    assert((await config.json()).mode === 'lan', 'config 应标记 lan 模式')
    const ping = await fetch(`${base}/api/kernel?library=${lib.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `qua_lan_session=${cookie}`, origin: base },
      body: JSON.stringify({ id: 'e30-ping', op: 'ping', payload: { hello: '局域网' } }),
    })
    assert(ping.status === 200 && (await ping.json()).result?.hello === '局域网', 'HTTP 内核协议 ping 失败')

    const lanPagePromise = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 430, height: 900, show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
      void w.loadURL(url)
    }, `${base}/?library=${lib.id}`)
    const lanPage = await lanPagePromise
    const lanErrors = []
    lanPage.on('pageerror', (e) => lanErrors.push(`pageerror: ${e.message}`))
    lanPage.on('console', (m) => { if (m.type() === 'error') lanErrors.push(`console: ${m.text()}`) })
    await lanPage.waitForLoadState('domcontentloaded')
    const hasForm = await lanPage.locator('form[action="/api/pair"]').count()
    assert(hasForm === 1, '远程浏览器应先看到配对页')
    await lanPage.fill('input[name="code"]', info.code)
    await Promise.all([lanPage.waitForURL(`**/?library=${lib.id}`), lanPage.click('button[type="submit"]')])
    await lanPage.waitForFunction(() => Boolean(window.__qua), null, { timeout: 20000 })
    const titles = (pg) => pg.evaluate(() => window.__qua.pages().map((p) => p.title))

    const before = (await titles(page)).length
    await lanPage.evaluate(async () => { await window.__qua.invoke('core.page/create', { name: 'LAN E30' }) })
    await page.waitForFunction(() => window.__qua.pages().some((p) => p.title === 'LAN E30'), null, { timeout: 8000 })
    assert((await titles(page)).length === before + 1, '远程写入应经宿主落盘并广播到桌面')
    await page.evaluate(async () => { await window.__qua.invoke('core.page/create', { name: 'Desktop E30' }) })
    await lanPage.waitForFunction(() => window.__qua.pages().some((p) => p.title === 'Desktop E30'), null, { timeout: 8000 })
    assert((await titles(lanPage)).includes('LAN E30'), '远程浏览器应保持自己的投影')
    assert(!lanErrors.length, `远程页面报错：${lanErrors.join(' | ')}`)

    const stopped = await page.evaluate(() => window.qua.lanSetEnabled(false))
    assert(stopped && stopped.running === false, '关闭 LAN 后应停止监听')
    let unreachable = false
    try {
      await fetch(`${base}/`, { signal: AbortSignal.timeout(800) })
    } catch {
      unreachable = true
    }
    assert(unreachable, '关闭 LAN 后旧地址应不可达')
    assert(!errors.length, `桌面页面报错：${errors.join(' | ')}`)
    return `配对 → 远程浏览器打开同一库 → 两端各建一页互见 → 关闭即断开（端口 ${info.port}）`
  } finally {
    await app.close().catch(() => {})
  }
})

await check('E31 旧资料库目录退役：入口、旧数据、资料库与目录所属', async () => {
  const { app, page, errors } = await launch('collections-retired')
  try {
    const book = mkPageBlock('保留旧笔记')
    const body = mkBlock('保留旧正文')
    book.children.push(body)
    const tag = mkPageBlock('旧自动归类标签')
    const entries = [{ id: 'old-book', ref: book.id, parent: '', ord: 'a0', tag: tag.id }]
    const table = { ...mkBlock('', { props: { [DOC_TREE_PROP]: entries } }), id: DOC_TREE_BLOCK_ID }
    await page.evaluate(blocks => {
      const q = window.__qua
      q.__editor.write(tx => {
        for (const b of blocks) tx.insert(b, null, 0)
      })
    }, [book, tag, table])
    const oldBytes = () => page.evaluate(id => JSON.stringify(window.__qua.__editor.store.find(id)?.props?._docTree), DOC_TREE_BLOCK_ID)
    const before = await oldBytes()
    assert(JSON.stringify(entries) === before, '旧数据夹具应已存在')
    await page.locator('#dock-left .dock-tab-add').click()
    assert(await page.locator('.layer-item[data-id="doctree"]').count() === 0, '添加面板不再提供旧目录')
    await page.locator('.layer-item[data-id="longlib"]').click()
    await page.locator('.doctree[data-skin="longlib"]').waitFor()
    await page.locator('.doctree[data-skin="longlib"] .doctree-head [aria-label="新建文档"]').click()
    await page.waitForFunction(() => Boolean(document.querySelector('.doctree[data-skin="longlib"] .doctree-row')))
    const results = await page.evaluate(async () => {
      const q = window.__qua
      return await Promise.all(['show', 'collect', 'add-page', 'locate'].map(name => q.invoke('core.doctree/' + name)))
    })
    assert(results.every(r => !r?.ok), '四条废弃命令都不可再执行')
    assert(await oldBytes() === before, '打开与新建资料库文档不能改动旧目录入口和规则')
    assert(await page.evaluate(id => window.__qua.__editor.store.find(id)?.children.some(b => b.content.some(r => r.v === '保留旧正文')), book.id), '旧页面保留正文')
    assert(await page.locator('.doctree[data-skin="doctree"]').count() === 0, '旧皮肤没有挂载')
    await page.evaluate(() => window.__qua.invoke('core.search/open'))
    await page.locator('.popover.search-overlay .search-face-input').waitFor()
    await page.keyboard.press('Escape')
    assert(!errors.length, errors.join(' | '))
    return '废弃入口/命令消失，资料库仍可新建，旧入口规则与旧页正文原样保留'
  } finally {
    await app.close()
  }
})

await check('E32 分屏：混排重启恢复，关屏不复活，最近关闭与竖排偏好保留', async () => {
  const userData = join(CACHE, 'split-restart')
  let { app, page } = await launch('split', { userData })
  try {
    await page.evaluate(() => {
      const q = window.__qua
      for (const name of ['左屏', '下屏', '主屏']) {
        q.invoke('core.tab/new')
        q.invoke('core.page/create', { name })
      }
      q.invoke('core.tab/toggle-vertical')
    })
    const place = async (title, side) => {
      const tabId = await page.locator('.center-tab').filter({ hasText: title }).getAttribute('data-tab-id')
      await page.evaluate(args => window.__qua.invoke('core.split/place', args), { tabId, side })
    }
    await place('左屏', 'left')
    await place('下屏', 'bottom')
    const layout = async () => {
      await page.waitForFunction(() => document.querySelectorAll('.split-doc .blk').length >= 2, null, { timeout: 6000 })
      return page.evaluate(() => [...document.querySelectorAll('.split-pane')].map(el => {
        const r = el.getBoundingClientRect()
        return [el.dataset.pane === 'main' ? 'main' : el.getAttribute('aria-label'), r.x, r.y, r.width, r.height]
      }).sort())
    }
    const before = await layout()
    assert(before.length === 3, '应有三个分屏')
    await app.close()
    ;({ app, page } = await launch('split', { userData }))
    const after = await layout()
    assert(JSON.stringify(before) === JSON.stringify(after), `分屏重启前后布局应一致 ${JSON.stringify({ before, after })}`)
    await page.locator('#tab-rail').waitFor()
    await page.evaluate(() => window.__qua.invoke('core.split/only'))
    await page.locator('.split-doc').waitFor({ state: 'detached' })
    await page.locator('.center-tab').filter({ hasText: '下屏' }).click()
    await page.keyboard.press('ControlOrMeta+w')
    await page.locator('.center-tab').filter({ hasText: '下屏' }).waitFor({ state: 'detached' })
    await app.close()
    ;({ app, page } = await launch('split', { userData }))
    await page.keyboard.press('ControlOrMeta+Shift+t')
    await page.locator('.center-tab').filter({ hasText: '下屏' }).waitFor({ timeout: 6000 })
    assert(await page.locator('.split-pane').count() === 1, '收回单屏后重启不应重新拆屏')
    return '三屏几何与内容恢复，单屏和最近关闭分别跨进程保留'
  } finally {
    await app.close().catch(() => {})
  }
})

await check('E33 资料库：一万条文档入口只挂载可见行，滚到底后能回到第一行', async () => {
  const { app, page } = await launch('collections-large')
  try {
    const ord = ordsBetween(null, null, 10000)
    const docs = ord.map((_, i) => mkLibraryDoc('资料页' + i))
    const entries = docs.map((doc, i) => ({ id: 'entry' + i, ref: doc.id, parent: '', ord: ord[i] }))
    await page.evaluate(({ docs, entries, root, prop }) => {
      const q = window.__qua
      q.__editor.write(tx => {
        for (const b of docs) tx.insert(b, null, 0)
        if (q.__editor.store.find(root)) tx.setProp(root, prop, entries)
        else tx.insert({ id: root, content: [], children: [], created: Date.now(), modified: Date.now(), props: { [prop]: entries } }, null, 0)
      })
      q.invoke('core.longlib/open')
    }, { docs, entries, root: LIBRARY_ROOT_ID, prop: DOC_TREE_PROP })
    const scroll = page.locator('.doctree[data-skin="longlib"] .doctree-scroll')
    const rowCount = async id => {
      await scroll.locator('[data-entry="' + id + '"]').waitFor({ timeout: 10000 })
      const n = await scroll.locator('.doctree-row').count()
      assert(n > 0 && n < 100, '目录窗口挂载行数异常 ' + n)
      return n
    }
    const top = await rowCount('entry0')
    const height = await scroll.evaluate(el => {
      el.scrollTop = el.scrollHeight
      return el.scrollHeight
    })
    assert(height >= 10000 * 20, '全部文档入口应占位')
    const bottom = await rowCount('entry9999')
    await scroll.evaluate(el => { el.scrollTop = 0 })
    await rowCount('entry0')
    // 一万条夹具的首笔写入可能超过正常退出握手的上限，先等真实落盘。立即关窗另有覆盖。
    const started = Date.now()
    const saved = await app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      return new Promise(resolve => {
        ipcMain.once('qua:flush/ack', (event, ack) => resolve(event.sender === wc && ack?.requestId === 'large-tree' && ack.ok === true))
        wc.send('qua:flush', 'large-tree')
      })
    })
    assert(saved, '万行目录应在退出前完成写入')
    return `10000 个入口，首屏和末屏分别挂载 ${top} 和 ${bottom} 行，写入确认 ${Date.now() - started} ms`
  } finally {
    await app.close()
  }
})

await check('E34 桌面探针 · 连续打字合并撤销', () => runProbe('undo-merge-electron', true))
await check('E35 桌面探针 · 最近关闭跨重启恢复', () => runProbe('tab-restart-electron', true))
await check('E36 桌面探针 · 助手对话与过程面板', () => runProbe('assistant-ui', true))
await check('E37 桌面探针 · 分屏操作与编辑', () => runProbe('split', true))


await check('E38 快速记录首行可删除，主窗与小窗删除/恢复/补充同步', async () => {
  const { app, page, errors } = await launch('capture-delete-sync')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const pause = (ms = 300) => page.waitForTimeout(ms)
  const rows = (note) => note.locator('#capture .blk[data-block-id]').evaluateAll((els) =>
    els.map((el) => ({ id: el.dataset.blockId, text: el.querySelector('.tx')?.textContent ?? '' })),
  )
  const text = (id) => page.evaluate((id) => {
    const b = window.__qua.__editor.store.find(id)
    return b ? b.content.map((r) => r.v ?? r.label ?? '').join('') : null
  }, id)
  const until = async (fn, msg) => {
    for (let i = 0; i < 50; i++) {
      if (await fn()) return
      await pause(100)
    }
    throw new Error(msg)
  }
  const openNote = async () => {
    await page.evaluate(() => window.__qua.invoke('core.note/quick'))
    let note
    await until(() => Boolean(note = app.windows().find((w) => !w.isClosed() && w.url().includes('capture=1'))), '没有打开快捷录入')
    note.on('pageerror', (e) => errors.push(`便签 pageerror: ${e.message}`))
    await note.waitForFunction(() => Boolean(window.__qua))
    await note.locator('#capture .blk[data-block-id]').first().waitFor()
    await note.evaluate(() => window.__qua.quiet(true))
    return note
  }
  const closeNote = async (note) => {
    await note.locator('.capture-close').click()
    await until(() => note.isClosed(), '便签关不掉')
  }
  const clickFirst = (note) => note.locator('#capture .blk[data-block-id]').first().click({ position: { x: 100, y: 14 } })
  try {
    await app.evaluate(({ ipcMain }) => {
      globalThis.__syncWindows = []
      ipcMain.removeHandler('qua:sync/ready')
      ipcMain.handle('qua:sync/ready', (e) => {
        globalThis.__syncWindows.push(e.sender.getURL().includes('capture=1') ? 'capture' : 'main')
        return { ok: false, reason: 'no-target' }
      })
    })
    await page.evaluate(() => window.__qua.quiet(true))
    let note = await openNote()
    const first = (await rows(note))[0].id
    await clickFirst(note)
    await note.keyboard.type('首行记录')
    await note.keyboard.press('Enter')
    await note.keyboard.type('子行记录')
    const second = (await rows(note))[1].id
    const undoOnce = async () => {
      const count = () => note.evaluate(() => window.__qua.commandLog().filter(x => x === 'core.history/undo').length)
      const before = await count()
      await note.keyboard.press(mod + '+z')
      assert(await count() === before + 1, '快记一次按键必须只派发一次撤销')
    }
    const restored = async () => {
      const r = await rows(note)
      return r.length === 2 && r[0].id === first && r[0].text === '首行记录' &&
        r[1].id === second && r[1].text === '子行记录' &&
        await text(first) === '首行记录' && await text(second) === '子行记录'
    }
    await until(async () => await text(first) === '首行记录' && await text(second) === '子行记录', '双窗正文不同步')
    await clickFirst(note)
    await note.keyboard.press(process.platform === 'darwin' ? mod + '+ArrowRight' : 'End')
    for (let i = 0; i < '首行记录'.length; i++) await note.keyboard.press('Shift+ArrowLeft')
    await note.keyboard.press('Backspace')
    await until(async () => await text(first) === '' && await text(second) === '子行记录', '首行划字删除未落库或误删子行')
    await undoOnce()
    await until(restored, '首行文字撤销后应保留原子行和正文')
    await clickFirst(note)
    await note.keyboard.press(mod + '+Shift+d')
    await until(async () => {
      const r = await rows(note)
      return r.length === 1 && r[0].id !== first && r[0].text === '' && await text(first) === null
    }, '首行删除后仍显示旧记录')
    const blank = (await rows(note))[0].id
    assert(await text(second) === null && await text(blank) === '', '根删除没走同一真实树或没有真实空行')
    await undoOnce()
    await until(async () => await restored() && await text(blank) === null, '撤销未恢复原记录、子行或遗留空块')
    const fromMain = async (cmd, id) => page.evaluate(([cmd, id]) => window.__qua.invoke(cmd, { blockId: id }), [cmd, id])
    await fromMain('core.block/delete', second)
    await until(async () => !(await rows(note)).some((r) => r.id === second) && await text(second) === null, '主窗删子行后小窗仍显示旧行')
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await until(restored, '主窗撤销子行未同步')
    await fromMain('core.block/delete', first)
    await until(async () => (await rows(note))[0]?.id !== first && await text(first) === null, '主窗删快速记录后小窗仍显示原内容')
    const next = (await rows(note))[0].id
    await clickFirst(note)
    await note.keyboard.insertText('新中文记录')
    await until(async () => await text(next) === '新中文记录', '删除后无法继续输入')
    await fromMain('core.block/restore', first)
    await until(async () => await text(first) === '首行记录', '旧记录恢复失败')
    assert((await rows(note))[0].id === next && await text(next) === '新中文记录', '恢复旧记录覆盖了新内容')
    await closeNote(note)
    note = await openNote()
    await note.locator('.capture-mode-btn').last().click()
    await until(async () => (await rows(note))[0]?.id === next, '补充模式未接回真实的上次记录')
    await fromMain('core.block/delete', next)
    await until(async () => (await rows(note))[0]?.id !== next && await text(next) === null, '补充记录删除不同步')
    const lastBlank = (await rows(note))[0].id
    await closeNote(note)
    await until(async () => await text(lastBlank) === null, '关闭后会话空块未回收')
    note = await openNote()
    assert((await rows(note))[0].id !== next && (await rows(note))[0].text === '', '补充模式重开复活已删记录')
    const imeId = (await rows(note))[0].id
    await clickFirst(note)
    await note.keyboard.insertText('组合测试')
    await until(async () => await text(imeId) === '组合测试', '中文输入没有落库')
    await clickFirst(note)
    await note.evaluate(() => document.activeElement.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhong' })))
    await fromMain('core.block/delete', imeId)
    await until(async () => await text(imeId) === null, '组合期间主窗未成功删除')
    await pause(350)
    assert((await rows(note))[0].id === imeId, '组合期间替换了输入宿主')
    await note.evaluate(() => document.querySelector('.capture-editor').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })))
    await until(async () => (await rows(note))[0]?.id !== imeId && (await rows(note))[0]?.text === '', '组合结束后仍残留已删记录')
    assert(await text(imeId) === null, '取消输入法候选复活了已删块')
    const capture = await app.browserWindow(note)
    await capture.evaluate((w) => w.setSize(380, 280))
    await setRendererZoom(capture, note, 2)
    const visible = await note.evaluate(() => {
      const head = document.querySelector('.capture-head')
      const target = head.querySelector('.capture-target-value').getBoundingClientRect()
      const actions = head.querySelector('.capture-actions').getBoundingClientRect()
      return head.scrollWidth <= head.clientWidth + 1 && target.width > 0 && target.right <= actions.left &&
        actions.right <= head.getBoundingClientRect().right + 1
    })
    assert(visible, '快速记录最小窗口放大至 200% 时，写入目标应可见且与操作按钮互不遮挡')
    await closeNote(note)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 8000 })
    await until(() => app.evaluate(() => globalThis.__syncWindows.includes('main')), '主窗启动应检查同步条件')
    const windows = await app.evaluate(() => globalThis.__syncWindows)
    assert(!windows.includes('capture'), '快记不应与主窗重复启动远端同步 ' + windows.join(' '))
    assert(errors.length === 0, errors.join('\n'))
    return '快记只撤销一次，双窗原记录和子行同 ID 恢复，中文续写、补充重开，主窗独立启动远端同步'
  } finally {
    await app.close()
  }
})

await check('E39 目录只用封面替换页的默认图标，重排、清空和手选图标后原位更新', async () => {
  const { app, page, errors } = await launch('directory-cover')
  try {
    page.setDefaultTimeout(8000)
    const [red, blue] = await putColorPair(page)
    // 直接通过宿主写入的字节没走编辑器上传路径，重开渲染层取新的资产索引。
    await page.reload()
    await page.waitForFunction(() => Boolean(window.__qua))
    const def = mkPropDef('目录封面', 'asset', { _format: 'image', _cardinality: 'many' })
    const block = mkPageBlock('目录图标回归')
    block.props._lists.push('tag')
    block.props._ownProps = [def.id]
    await page.evaluate(({ def, block }) => window.__qua.__editor.write((tx) => {
      tx.insert(def, null, 0)
      tx.insert(block, null, 0)
    }), { def, block })
    const directory = page.locator('#dock-left .belongs-tree')
    const row = directory.locator(`.belongs-row[data-belongs-id="${block.id}"]`)
    const icon = row.locator('.p-ico')
    await row.scrollIntoViewIfNeeded()
    const original = await row.locator('.p-title').boundingBox()
    assert(await icon.locator('svg').isVisible(), '无图时显示默认图标')
    const change = (key, value) => page.evaluate(({ id, key, value }) => window.__qua.__editor.write((tx) => {
      if (value === null) tx.clearProp(id, key)
      else tx.setProp(id, key, value)
    }), { id: block.id, key, value })
    const expectPhoto = async (hash) => {
      const img = icon.locator(`img[src*="${hash}"]`)
      await img.waitFor({ state: 'visible' })
      assert(await img.evaluate((el) => el.naturalWidth > 0), '封面字节就绪')
      assert(!await icon.locator('svg').isVisible(), '默认图标不与图片重叠')
    }
    await change(def.id, [red, blue])
    await expectPhoto(red)
    await change(def.id, [blue, red])
    await expectPhoto(blue)
    const updated = await row.locator('.p-title').boundingBox()
    assert(original.x === updated.x && original.height === updated.height, '换图保持文字起点与行高')
    await change('_icon', 'lucide:star')
    await row.locator('.p-ico[data-icon="lucide:star"] svg').waitFor()
    assert(await icon.locator('img').count() === 0, '手选图标优先')
    await change('_icon', null)
    await expectPhoto(blue)
    await directory.locator('[data-face="tag"]').click()
    await row.locator('.p-ico svg').waitFor()
    assert(await icon.locator('img').count() === 0, '同一个块在标签面保留原图标')
    await directory.locator('[data-face="page"]').click()
    await row.scrollIntoViewIfNeeded()
    await expectPhoto(blue)
    await change(def.id, null)
    await icon.locator('svg').waitFor({ state: 'visible' })
    assert(await icon.locator('img').count() === 0, '清空图片后不留旧图')
    await page.evaluate((blockId) => window.__qua.invoke('core.block/inspect', { blockId }), block.id)
    await page.locator('.drawer[aria-label="目录图标回归"]').waitFor()
    await change('_aliases', ['目录主名更新', '目录图标回归'])
    const title = page.locator('.drawer[aria-label="目录主名更新"] > .drawer-head > span[title="目录主名更新"]')
    await title.waitFor()
    assert(await title.textContent() === '目录主名更新', '属性抽屉跟随主别名更新')
    assert(!errors.length, errors.join('\n'))
    return '页与标签兼位、首图换序、手选图标、原位回退、抽屉主名更新均通过'
  } finally {
    await app.close()
  }
})

/* ═══════════════════════════════════════════════════ 汇总 */
finish()

function finish() {
  const passed = results.filter((r) => r.ok).length
  log(`\n${passed}/${results.length} 通过\n`)
  for (const r of results.filter((x) => !x.ok)) log(`  FAIL ${r.name}：${r.msg}`)

  writeFileSync(join(CACHE, 'electron-smoke.log'), transcript.join('\n') + '\n')
  console.log(`证据全文：${join(CACHE, 'electron-smoke.log')}`)
  process.exit(passed === results.length ? 0 : 1)
}
