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
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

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
    results.push({ name, ok: false, msg: e?.message ?? String(e) })
    log(`\x1b[31mFAIL\x1b[0m  ${name}`)
    log(`      ${e?.stack ?? e}`)
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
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
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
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
          `${s.roleAccel ? `  键等价物=${s.roleAccel}` : ''}${s.enabled === false ? '  (disabled)' : ''}`,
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

await check('E2 MessageChannelMain 端口中转骨架：renderer 拿到的 port 能通到主进程', async () => {
  const { app, page } = await launch('kernel-port')
  const roundTrip = await page.evaluate(async () => {
    const link = await window.kb.kernel.attach()
    const got = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('3s 内没收到端口回包')), 3000)
      link.onMessage((data) => {
        clearTimeout(t)
        resolve(data)
      })
      link.post({ id: 1, type: 'kb/ping', payload: { hello: '世界' } })
    })
    return { kind: typeof link, methods: ['post', 'onMessage', 'close'].filter((m) => typeof link[m] === 'function'), got }
  })
  // 再连一次：拿到的是**两条独立通道**（每次 attach 都新开一条）
  const second = await page.evaluate(async () => {
    const p1 = await window.kb.kernel.attach()
    const p2 = await window.kb.kernel.attach()
    return { sameObject: p1 === p2 }
  })
  await app.close()
  log(`      往返=${JSON.stringify(roundTrip)}`)
  log(`      连续 attach=${JSON.stringify(second)}`)
  log(`      通道面方法=${JSON.stringify(roundTrip.methods)}`)
  assert(roundTrip.kind === 'object', `attach() 应返回通道对象，实际 ${roundTrip.kind}`)
  assert(roundTrip.methods.length === 3, `通道面应暴露 post/onMessage/close，实际 ${JSON.stringify(roundTrip.methods)}`)
  assert(roundTrip.got?.stub === true, `回包应带 stub 标记（现在没有内核），实际 ${JSON.stringify(roundTrip.got)}`)
  assert(roundTrip.got?.id === 1, '回包的 id 不对：中转没把消息原样带回来')
  assert(roundTrip.got?.echoedBy === 'main(no-kernel)', `echoedBy 不对：${roundTrip.got?.echoedBy}`)
  return 'attach() → postMessage → 主进程 stub 回声 → renderer；中转与 contextBridge 过 MessagePort 都成立'
})

/* ═══════════════════════════════════════════════════ E3 应用菜单 */

await check('E3 应用菜单：中文、macOS 规范、⌘Q/⌘W/⌘H/⌘M 的键等价物都挂在 role 上', async () => {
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
  // 在 macOS 上 `CommandOrControl` 就解析成 ⌘。这里断言的正是**注册给 NSMenu 的那个键等价物**。
  // ⚠️ Electron 给 role 的默认加速键**写法本身不统一**：多数是 `CommandOrControl+*`，
  // 而 `hide` 直接给 `Command+H`。两种在 macOS 上都解析成 ⌘，所以两边都收。
  const want = [
    ['相', '退出 相', ['CommandOrControl+Q']],
    ['文件', '关闭窗口', ['CommandOrControl+W']],
    ['相', '隐藏 相', ['Command+H', 'CommandOrControl+H']],
    ['窗口', '最小化', ['CommandOrControl+M']],
  ]
  const got = want.map(([m, i, accs]) => {
    const item = find(m, i)
    assert(item, `菜单项不存在：${m} › ${i}`)
    assert(accs.includes(item.roleAccel), `${m} › ${i} 的键等价物应为 ${accs.join(' 或 ')}，实际 ${item.roleAccel}`)
    return `${i} = ${item.roleAccel}`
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
    w.minimize()
    await new Promise((r) => setTimeout(r, 900))
    const r = w.isMinimized()
    w.restore()
    await new Promise((r2) => setTimeout(r2, 400))
    return r
  })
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
  log('      ⚠️ 真实 ⌘Q/⌘W/⌘H/⌘M 的**系统级按键注入**在当前环境不可用：')
  log('         osascript -e \'tell application "System Events" to keystroke "m" using command down\'')
  log('         ⇒ 报错「System Events 遇到一个错误：发生权限违例 (-10004)」（TCC 未授权辅助功能；当前环境不允许弹授权框）')
  log('         所以这四个快捷键的证据是「role 名 + 注册给 NSMenu 的键等价物」（E3），而不是端到端按键。')
  assert(viaApi === true, 'role=minimize 背后的 w.minimize() 应当有效')
  assert(closed.windows === 0, `关窗后不该还有窗口，实际 ${closed.windows}`)
  assert(appAlive === true, 'macOS 上关掉窗口后 app 不该退出')
  return `六个关键项里五个是原生 role（${['退出', '关闭窗口', '隐藏', '最小化', '全选'].map((k) => roles[k]).join('/')}）；撤销/重做**已摘 role**（归 app 模型栈）；role 动作经 w.minimize()/w.close() 验证有效（关窗后窗口 0 个、app 仍活）；**实测 MenuItem.click() 对 role 项空转**；真实 ⌘Q/⌘W/⌘H/⌘M 因 TCC 禁止 System Events 而**无法端到端实测**`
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
const UPDATE_ASSET = `Qua-9.9.9-${process.arch}.dmg`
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
  const { app, page } = await launch('hotkeys')
  await page.evaluate(() => window.__qua.quiet(true))
  const snapBefore = await page.evaluate(() => ({
    ...window.__qua.snapshot(),
    blocks: window.__qua.blocks().length,
    log: window.__qua.commandLog().length,
  }))

  // ⌘P ＝ 命令面板
  await page.evaluate(() => window.__qua.focus())
  const logBeforeF = await page.evaluate(() => window.__qua.commandLog().length)
  await page.keyboard.press('Meta+p')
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
  await page.keyboard.press('Meta+k')
  await new Promise((r) => setTimeout(r, 250))
  const afterK = await page.evaluate(() => ({
    logDelta: window.__qua.commandLog().length,
    anyFindUI: Boolean(document.querySelector('input[type=search], .find-bar, [class*=find]')),
    searchOpen: Boolean(document.querySelector('.popover.search-overlay .search-face-input')),
    lastCommand: window.__qua.snapshot().lastCommand?.name ?? '',
  }))
  await page.keyboard.press('Escape')
  await new Promise((r) => setTimeout(r, 120))

  // ⌘A（渐进全选的第一档：当前块正文）
  await page.evaluate(() => window.__qua.focus())
  const logBeforeA = await page.evaluate(() => window.__qua.commandLog().length)
  await page.keyboard.press('Meta+a')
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
  const { app: app2, page: page2 } = await launch('select-all-type')
  await page2.evaluate(() => window.__qua.quiet(true))
  const n0 = await page2.evaluate(() => window.__qua.blocks().length)
  await page2.evaluate(() => window.__qua.focus())
  await page2.keyboard.press('Meta+a')
  await page2.keyboard.type('X')
  await new Promise((r) => setTimeout(r, 300))
  const destroyed = await page2.evaluate(() => ({
    blocks: window.__qua.blocks().length,
    firstTexts: window.__qua.text().slice(0, 3),
    hasStorage: window.__qua.snapshot().hasLocalStorage,
  }))
  // 再来一次：⌘A 之后直接按 **Backspace**（第一档＝清当前块正文，不是整篇）
  await page2.evaluate(() => window.__qua.loadState('seed'))
  const n1 = await page2.evaluate(() => window.__qua.blocks().length)
  await page2.evaluate(() => window.__qua.focus())
  await page2.keyboard.press('Meta+a')
  await page2.keyboard.press('Backspace')
  await new Promise((r) => setTimeout(r, 300))
  const deleted = await page2.evaluate(() => ({
    blocks: window.__qua.blocks().length,
    texts: window.__qua.text(),
    domBlocks: document.querySelectorAll('.blk').length,
  }))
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
  return `⌘P＝命令面板；⌘K＝core.search/open（搜索浮层打开、无系统查找 UI）；⌘A＝渐进全选的第一档（当前块正文，DOM 跨 ${afterA.domBlocksSpanned} 块 / ${afterA.domTextLen} 字，走命令层）；紧接打字${
    destroyed.blocks === n0 ? '只替换当前块（块数不变）' : `块数 ${n0} → ${destroyed.blocks}`
  }`
})

/* ═══════════════════════════════════════════════════ E6 中文 IME（composition 通道） */

await check('E6 中文 IME：行内原子两侧组合输入、候选取消、提交后原子只漂 1 格不丢', async () => {
  const { app, page } = await launch('ime')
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
  async function composeAt(side) {
    const before = await page.evaluate((id) => {
      const a = window.__qua.atoms().find((x) => x.blockId === id)
      const b = window.__qua.blocks().find((x) => x.id === id)
      return { atomStart: a.start, atomEnd: a.end, atomCount: window.__qua.atoms().length, text: b.text }
    }, blockId)
    const off = side === 'left' ? before.atomStart : before.atomEnd
    await page.evaluate(({ id, o }) => window.__qua.focusBlock(id, o), { id: blockId, o: off })
    const caret = await page.evaluate(() => {
      const s = document.getSelection()
      const tx = s?.anchorNode?.parentElement?.closest?.('.tx')
      return { anchorOffset: s?.anchorOffset ?? -1, textBefore: tx ? tx.textContent.slice(0, s.anchorOffset) : '' }
    })

    // ① 组合开始：拼音串进预编辑区，**未提交**
    await cdp.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
    await new Promise((r) => setTimeout(r, 200))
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
    await new Promise((r) => setTimeout(r, 200))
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
    await page.evaluate(() => {
      const s = document.getSelection()
      const node = s?.anchorNode
      if (!node) throw new Error('没有选区锚点')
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
      node.parentElement?.closest('.tx')?.dispatchEvent(
        new CompositionEvent('compositionend', { data: '中文', bubbles: true }),
      )
    })
    await new Promise((r) => setTimeout(r, 250))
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

/* ══════════════════════════════════════════════ E9b 正文选区：右键交给系统原生菜单 */

await check('E9b 正文里的文本选区右键**不被自绘菜单吞掉**（冒到主进程走系统菜单）；无选区仍走块菜单', async () => {
  const { page } = await launch('ctx-menu')
  await page.evaluate(() => window.__qua.quiet(true))
  await page.evaluate(() => {
    const first = window.__qua.blocks()[0].id
    window.__qua.focusBlock(first, 0)
    window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: '选区里的字，用来右键' })
  })
  await new Promise((r) => setTimeout(r, 200))

  /**
   * 核心判据：**有没有 `preventDefault`**。
   *
   * 主进程的 `context-menu` 事件只有在 renderer 没吞掉时才会到（实测：被
   * `preventDefault` 后完全不来）。所以「事件有没有被取消」就是「系统菜单会不会
   * 弹」的那份代理物，比去截一张原生菜单截图稳得多。
   */
  const probe = await page.evaluate(() => {
    const tx = [...document.querySelectorAll('.blk .tx')].find((el) => (el.textContent ?? '').includes('选区里的字'))
    if (!tx) return { err: '找不到目标行' }
    const s = document.getSelection()
    s.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(tx)
    s.addRange(r)
    const box = tx.getBoundingClientRect()
    // dispatchEvent 返回 false ⇔ 有人 preventDefault 了
    const fire = (x, y) =>
      tx.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
    // `dispatchEvent` 返回 false ⇔ 被 `preventDefault` 了
    // ① 选区里右键：期望**不**被取消 ⇒ 系统菜单能来
    const insideSel = fire(box.left + 4, box.top + box.height / 2)
    // ② 清掉选区后同一处右键：期望被取消（自绘块菜单接手）
    s.removeAllRanges()
    const noSel = fire(box.left + 4, box.top + box.height / 2)
    return { insideSel, noSel, menuOpen: document.querySelectorAll('.layer .layer-item').length }
  })
  if (probe.err) throw new Error(probe.err)
  assert(probe.insideSel === true, `选区里右键被 preventDefault 了 ⇒ 系统菜单永远不会来：${JSON.stringify(probe)}`)
  assert(probe.noSel === false, `没有选区时块菜单应接手（事件被取消）：${JSON.stringify(probe)}`)

  return `选区里右键未被取消（交给系统原生菜单）；无选区时被取消并弹出块菜单（${probe.menuOpen} 行）`
})

/* ═══════════════════════════════════════════════════ E10 行内资产：CSP 下的真图 */

await check('E10 行内资产：CSP 下真图直出（qua-asset 协议），字节落在**库目录的 assets/**（一图一行一文件）', async () => {
  const { app, page, errors } = await launch('asset-csp')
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
  const dir = join(CACHE, '12-rows')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })

  const { app, page } = await launch('rows', { userData: dir })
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
  for (const t of ['Block', 'BlockProperty', 'BlockAlias', 'BlockList']) {
    assert(tables.includes(t), `内容表 ${t} 不在：${tables.join(',')}`)
  }

  // ② 块数 ＝ Block 行数（真行，不是 JSON 里数出来的）
  const uiCount = await page.evaluate(() => window.__qua.blocks().length)
  const rows = db.prepare('select count(*) as n from Block').all()[0].n
  assert(uiCount > 0, `界面上应当有块，实际 ${uiCount}`)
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

  /**
   * ④ **变更流真的在写**（`op_log` 接了生产写入）。
   *
   * 判据不是「表里有行」（有空洞时照样绿），而是「**每一批落盘**都有账」：
   * 这里数 `op_log` 的行数，并要求它与水位一致 —— 水位是同一事务里推进的，
   * 两者不一致就说明有一批只写了行、没写日志（半截历史）。
   */
  const logRows = db.prepare('select count(*) as n from op_log').all()[0].n
  const seq = (await page.evaluate(() => window.qua.libraryInfo()))?.seq
  assert(logRows > 0, '变更流必须有行：接了之后一次编辑就是一批账')
  assert(logRows === seq, `op_log 行数（${logRows}）必须等于水位（${seq}）—— 不一致就是有批只写了行`)
  const last = db.prepare('select op_json from op_log order by seq desc limit 1').all()[0]
  const parsed = JSON.parse(last.op_json)
  assert(typeof parsed.e === 'string', `op_json 存的是那条 op 本身：${last.op_json}`)
  log(`      op_log = ${logRows} 行（水位 ${seq}）；最后一条 e=${parsed.e}`)
  db.close()

  await app.close()
  return `内容表 = ${tables.sort().join(',')}（无 workspace blob）；Block 行 ${rows}；插一个块只写 ${delta} 行`
})


/* ═══════════════════════════════════════════════════ E13 库卡：首启帮助库、列库、切库 */

await check('E13 库卡：首启进帮助库；左槽列出本机库、当前打勾；点条目只聚焦/开窗，原生库菜单已退役', async () => {
  const dir = join(CACHE, '13-menu-library')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const first = await launch('menu-library', { userData: dir })
  const app = first.app
  const libA = await first.page.evaluate(() => window.qua.libraryInfo())
  assert(libA?.status === 'ok' && libA.id === '00000000000000000000000000000001', `首次启动应进固定 id 的帮助库：${JSON.stringify(libA)}`)
  assert(libA.name !== libA.id, `帮助库应有显示名，不是裸 id：${JSON.stringify(libA)}`)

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
  const currentRow = first.page.locator('#dock-left .library-row[data-library-id="00000000000000000000000000000001"]')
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
  await first.page.fill('input[data-name-prompt]', '帮助库重命名')
  await first.page.press('input[data-name-prompt]', 'Enter')
  await first.page.waitForFunction(
    () => document.querySelector('#dock-left .dock-card[data-card-id="library"] > .dock-card-head > .dock-card-title')?.textContent === '帮助库重命名',
    null,
    { timeout: 8000 },
  )
  const renamed = await first.page.evaluate(() => window.qua.libraryList())
  assert(renamed?.libraries?.find((l) => l.id === '00000000000000000000000000000001')?.name === '帮助库重命名',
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
  const listedB = await first.page.evaluate(() => window.qua.libraryList())
  assert(listedB?.libraries?.some((l) => l.id === LIB_B_ID && l.name === '库 B'),
    `新建库应落注册表：${JSON.stringify(listedB?.libraries)}`)
  const LIB_B_PATH = listedB?.libraries?.find((l) => l.id === LIB_B_ID)?.path
  assert(typeof LIB_B_PATH === 'string' && existsSync(LIB_B_PATH) && LIB_B_PATH.split('/').pop().startsWith('库-B-'),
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
  assert(afterRemove?.libraries?.length === 1 && !afterRemove.libraries.some((l) => l.id === LIB_B_ID),
    `移除应只摘注册表：${JSON.stringify(afterRemove?.libraries)}`)

  await app.close()
  return `首启帮助库；卡头=当前库名；行菜单三动作；改名落注册表；点库聚焦已有窗；移除 B 后注册表剩 1`
})


/* ═══════════════════════════════════════════════════ E13b 库目录找回：注册表路径失效 · 按 manifest id 找回改名副本 */

await check('E13b 库目录找回：注册表里的路径失效时，按 manifest id 在 repos 下找回改名副本并修路径', async () => {
  const dir = join(CACHE, '13b-missing-path')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const first = await launch('missing-path', { userData: dir })
  const app = first.app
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
  renameSync(libBPath, renamed)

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
  const foldId = await first.page.evaluate(() => {
    const b = window.__qua.blocks()[0]
    window.__qua.focusBlock(b.id, 0)
    window.__qua.invoke('core.editor/toggle-collapse', {})
    return b.id
  })
  await first.page.evaluate(() => window.__qua.invoke('core.dock/toggle-left', {}))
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
  }))
  assert(stA2.dock === 'closed', `重启后 A：左槽仍是关的（跟着 A 库走），实际 ${stA2.dock}`)
  assert(stA2.folded[foldId] === true, `重启后 A：折叠恢复：${JSON.stringify(stA2.folded)}`)

  await second.app.close()
  return `折叠/槽开关跟库走：B（新窗与重启）不受 A 影响；A 切回与重启后各自恢复（fold ${foldId.slice(-6)}）`
})


await check('E15 全文检索：索引建好后 ⌘K 可搜、拼音可搜、编辑后增量进索引', async () => {
  const { app, page } = await launch('fts')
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
  /** 轮询一个返回 null 表示「还没到」的探针，直到拿到结果或超时。 */
  const waitFor = async (probe, timeout = 10000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      const got = await probe()
      if (got) return got
      await page.waitForTimeout(200)
    }
    return null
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
  await page.keyboard.press('Meta+k')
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
  await page.keyboard.press('Meta+k')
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
  await page.keyboard.press('Meta+k')
  await page.waitForSelector('.popover.search-overlay .search-face-input')
  await page.waitForFunction(() => document.activeElement?.classList.contains('search-face-input'))
  // 先清空：浮层可能带着上一次的词；不清就分不清「预览命中」与「旧结果还挂着」
  await page.keyboard.press('Meta+a')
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
  const hit = await waitFor(async () => {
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
  const byValue = await waitFor(async () => {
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
  assert(!(byName?.hits ?? []).some((h) => h.blockId === target), '属性名本身不把使用块带出来')

  const none = await page.evaluate(() => window.__qua.search.query('绝不存在的检索词xyz', 5))
  assert((none?.hits ?? []).length === 0, `真没有就是空：${JSON.stringify(none)}`)
  await app.close()
  return `⌘P 出结果并高亮；拼音走 FTS；编辑「${unique}」后增量命中 ${target.slice(-6)}`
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
      topbarBtnDrags: [...document.querySelectorAll('#topbar button')].map(region),
      // 第二行入口条已离开顶栏拖窗带（按钮不继承 drag），拖拽进行中仍临时切 no-drag 接落点。
      pinBarInTopbar: Boolean(document.querySelector('#topbar #topbar-pins')),
      pinBarDrag: region(document.getElementById('topbar-pins')),
      pinBtns: [...document.querySelectorAll('#topbar-pins .pin-btn')].map(region),
      stripDrag: region(document.getElementById('center-tabs')),
      tabsInTopbar: Boolean(document.querySelector('#topbar .topbar-tabs #center-tabs')),
      tabClickDrags: [...document.querySelectorAll(
        '#topbar .center-tab, #topbar .center-tab-close, #topbar .center-tab-list, #topbar .center-tab-add',
      )].map(region),
      firstX: first.getBoundingClientRect().x,
    }
  })
  assert(dom.platform === win.platform, `壳的平台要同步传到渲染层：${dom.platform} vs ${win.platform}`)
  assert(dom.drag === 'drag', `顶栏整条应可拖窗：${dom.drag}`)
  assert(dom.btnDrag === 'no-drag', '顶栏按钮要标回 no-drag，否则点不动')
  assert(
    dom.topbarBtnDrags.length > 0 && dom.topbarBtnDrags.every((v) => v === 'no-drag'),
    `顶栏按钮要逐个标回 no-drag，否则点不动：${JSON.stringify(dom.topbarBtnDrags)}`,
  )
  assert(
    !dom.pinBarInTopbar && dom.pinBtns.length > 0 && dom.pinBtns.every((v) => v !== 'drag'),
    `第二行入口条已离开拖窗带，其按钮不得落在 drag 区：${JSON.stringify({ inTopbar: dom.pinBarInTopbar, btns: dom.pinBtns, bar: dom.pinBarDrag })}`,
  )
  assert(dom.tabsInTopbar, '真实页签应已搬入顶栏第一行')
  assert(dom.stripDrag === 'drag', `页签容器空白处应继承拖窗 drag（容器计算值永远是 drag）：${dom.stripDrag}`)
  assert(
    dom.tabClickDrags.length > 0 && dom.tabClickDrags.every((v) => v === 'no-drag'),
    `页签药丸/关闭/集合/新建 + 要逐个标回 no-drag，否则点不动：${JSON.stringify(dom.tabClickDrags)}`,
  )

  const dropRegion = await page.evaluate(() => {
    const pins = document.getElementById('topbar-pins')
    const btn = document.querySelector('#topbar-pins .pin-btn')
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
    `拖拽结束后入口条必须恢复原态：${JSON.stringify(dropRegion)}`,
  )

  const pinBtn = page.locator('#topbar-pins .pin-btn:not([aria-disabled="true"])').first()
  await pinBtn.click({ button: 'right' })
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
      `换到 ${mode} 档后应回送透明控件条底色、顶栏符号色与档位：期望 ${JSON.stringify(expected)}，实收 ${JSON.stringify(seen.all)}`,
    )
    seenModes.push(`${mode}(${expected.symbolColor})`)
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

/* ═══════════════════════════════════════════════════ E18c 两行顶栏不随页面缩放变化 */

await check('E18c 两行顶栏缩放安全：第一行左开关/红区/页签/上行右端组（…+右槽开关+安全区）固定物理尺寸与间距；第二行助手/命令条/设置/工具+/过滤靠右不出界；80/100/125% 及侧栏助手开合下不漂移', async () => {
  // 更新红点是条件出现的独立状态（E3g 验它）；这里喂空发布源，避免它出现时挤动上行右端
  const noUpdateFeed = join(CACHE, 'e18c-no-update-feed.json')
  writeFileSync(noUpdateFeed, '[]')
  const { app, page } = await launch('topbar-zoom', { env: { QUA_UPDATE_FEED: noUpdateFeed } })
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
  const resize = async (w, h) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.unmaximize()
      win.setContentSize(w, h)
    }, [w, h])
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h], { timeout: 3000 })
    await page.waitForTimeout(180)
  }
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
  const readState = (factor, label) =>
    page.evaluate(({ factor, label }) => {
      const z = factor
      const rect = (el) => {
        if (!el) return null
        const b = el.getBoundingClientRect()
        return { l: b.left * z, t: b.top * z, r: b.right * z, b: b.bottom * z, w: b.width * z, h: b.height * z }
      }
      const byId = (id) => document.getElementById(id)
      const bar = byId('topbar')
      const leftBtn = byId('dock-left-collapse')
      const rightBtn = byId('dock-right-collapse')
      const assistantBtn = byId('assistant-toggle')
      const gear = document.querySelector('#topbar-pins .pin-btn[data-pin-id="cmd:core.settings/open"]')
      const leftTools = byId('topbar-left-tools')
      const back = leftTools?.querySelector('.pin-btn[data-pin-id="cmd:core.history/back"]')
      const forward = leftTools?.querySelector('.pin-btn[data-pin-id="cmd:core.history/forward"]')
      const topRightPins = byId('topbar-right-pins')
      const topTabs = document.querySelector('.topbar-tabs')
      const centerTabs = byId('center-tabs')
      const tabAdd = byId('center-tab-add')
      const rightTools = byId('topbar-right-tools')
      const centerHead = byId('center-head')
      const bottomPins = byId('topbar-pins')
      const centerFilter = byId('center-filter')
      const leftDock = byId('dock-left')
      const rightDock = byId('dock-right')
      const center = byId('dock-center')
      const leftHead = byId('dock-left-head')
      const rightHead = byId('dock-right-head')
      const panel = document.querySelector('.ai-batch:not([hidden])')
      const expandBtn = panel?.querySelector(
        '.batch-head-actions button[aria-label="展开助手"], .batch-head-actions button[aria-label="返回侧栏"]',
      )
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
      const layoutW = document.documentElement.getBoundingClientRect().width
      const icons = [...document.querySelectorAll('#topbar .ico')]
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
      return {
        label,
        zoom: z,
        platform: document.body.dataset.platform ?? '',
        vw: innerWidth,
        vh: innerHeight,
        layoutW,
        envX,
        envW,
        gap4: num('--ui-gap-4', 10),
        gap3: num('--ui-gap-3', 6),
        gap2: num('--ui-gap-2', 4),
        rowH: num('--ui-topbar-btn', 32),
        iconToken: num('--ui-icon-topbar', 20),
        bar: rect(bar),
        leftBtn: rect(leftBtn),
        rightBtn: rect(rightBtn),
        assistantBtn: rect(assistantBtn),
        expandBtn: rect(expandBtn),
        gear: rect(gear),
        leftTools: rect(leftTools),
        back: rect(back),
        forward: rect(forward),
        topRightPins: rect(topRightPins),
        topRightAdd: rect(topRightPins?.querySelector(':scope > .pin-add')),
        topRightAddIcon: topRightPins?.querySelector(':scope > .pin-add')?.dataset.icon ?? '',
        topRightButtons: [...(topRightPins?.querySelectorAll('button') ?? [])].map((b) => b.className),
        topTabs: rect(topTabs),
        centerTabs: rect(centerTabs),
        tabAdd: rect(tabAdd),
        tabAddParent: tabAdd?.parentElement?.id ?? '',
        rightTools: rect(rightTools),
        rightToolsButtons: [...(rightTools?.querySelectorAll('button') ?? [])].map((b) => b.id),
        centerHead: rect(centerHead),
        centerHeadKids: [...(centerHead?.children ?? [])].map((el) => ({ id: el.id, cls: el.className })),
        bottomPins: rect(bottomPins),
        bottomPinsOrder: [...(bottomPins?.children ?? [])].map((el) => el.className.split(' ')[0]),
        centerFilter: rect(centerFilter),
        filterParent: centerFilter?.parentElement?.id ?? '',
        scroll: rect(byId('scroll')),
        centerHeadPosition: centerHead ? getComputedStyle(centerHead).position : '',
        centerHeadPointer: centerHead ? getComputedStyle(centerHead).pointerEvents : '',
        centerHeadHitSelf: (() => {
          if (!centerHead) return false
          const r = centerHead.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + Math.min(8, r.width / 2), r.top + r.height / 2)
          return Boolean(hit && centerHead.contains(hit))
        })(),
        centerHasTabs: Boolean(centerHead?.querySelector('#center-tabs')),
        topHasAssistant: Boolean(document.querySelector('#topbar [data-assistant-toggle]')),
        centerHeadBg: centerHead ? getComputedStyle(centerHead).backgroundColor : '',
        leftAdds: document.querySelectorAll('#topbar-left-tools .pin-add').length,
        bottomAdds: document.querySelectorAll('#topbar-pins .pin-add').length,
        leftToggleIcon: leftBtn?.dataset.icon ?? '',
        leftToggleLabel: leftBtn?.getAttribute('aria-label') ?? '',
        leftToggleTip: leftBtn?.dataset.tip ?? '',
        leftToggleExpanded: leftBtn?.getAttribute('aria-expanded') ?? '',
        rightToggleIcon: rightBtn?.dataset.icon ?? '',
        rightToggleLabel: rightBtn?.getAttribute('aria-label') ?? '',
        rightToggleTip: rightBtn?.dataset.tip ?? '',
        rightToggleExpanded: rightBtn?.getAttribute('aria-expanded') ?? '',
        leftHead: rect(leftHead),
        rightHead: rect(rightHead),
        leftDock: rect(leftDock),
        rightDock: rect(rightDock),
        center: rect(center),
        panel: rect(panel),
        iconSizes: icons.map((r) => [r.width * z, r.height * z]),
        contentTop: rect(leftDock?.firstElementChild)?.t ?? 0,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        dockLeft: document.body.dataset.dockLeft,
        dockRight: document.body.dataset.dockRight,
      }
    }, { factor, label })
  const near = (a, b, eps = 1.5) => Math.abs(a - b) <= eps
  const padsOf = (s) => {
    if (platform === 'darwin') return { left: 78, right: s.gap4 }
    return {
      left: Math.max(s.gap4, s.envX * s.zoom),
      right: Math.max(s.gap4, (s.layoutW - s.envX - s.envW) * s.zoom),
    }
  }
  const checkTopbar = (s, factor) => {
    const pads = padsOf(s)
    const bad = []
    const check = (cond, msg) => {
      if (!cond) bad.push(msg)
    }
    check(near(s.zoom, factor, 0.01), `zoom=${s.zoom}`)
    check(near(s.bar.h, 42, 1), `顶栏物理高=${s.bar.h.toFixed(2)}`)
    check(near(s.bar.w, s.layoutW * factor, 1), `顶栏物理宽=${s.bar.w.toFixed(2)}≠${(s.layoutW * factor).toFixed(2)}`)
    check(near(s.bar.l, 0, 1) && near(s.bar.t, 0, 1), `顶栏原点=${s.bar.l.toFixed(2)},${s.bar.t.toFixed(2)}`)
    // 第一行左：固定槽开关（物理尺寸不随缩放变）+ 红区后退/前进，无添加/占位
    check(
      s.leftBtn && near(s.leftBtn.w, s.rowH, 1) && near(s.leftBtn.h, s.rowH, 1),
      `左开关物理尺寸=${s.leftBtn ? `${s.leftBtn.w.toFixed(2)}×${s.leftBtn.h.toFixed(2)}` : 'missing'}≠${s.rowH}`,
    )
    check(s.leftBtn && near(s.leftBtn.l, pads.left, 1.5), `左开关左让位=${s.leftBtn?.l.toFixed(2)}≠${pads.left.toFixed(2)}`)
    check(s.leftBtn && near((s.leftBtn.t + s.leftBtn.b) / 2 - (s.bar.t + s.bar.b) / 2, 0, 1), '左开关应垂直居中')
    check(s.leftTools && s.leftBtn && s.leftTools.l >= s.leftBtn.r - 0.5, '红区工具应在左开关之后')
    check(s.leftAdds === 0, `左区不得有添加入口：${s.leftAdds}`)
    check(s.back && near(s.back.w, s.rowH, 1) && near(s.back.h, s.rowH, 1), `后退物理尺寸=${s.back ? `${s.back.w.toFixed(2)}×${s.back.h.toFixed(2)}` : 'missing'}≠${s.rowH}`)
    check(s.forward && near(s.forward.w, s.rowH, 1) && near(s.forward.h, s.rowH, 1), `前进物理尺寸=${s.forward ? `${s.forward.w.toFixed(2)}×${s.forward.h.toFixed(2)}` : 'missing'}≠${s.rowH}`)
    check(s.back && s.forward && s.back.r <= s.forward.l + 0.5, '后退应在前进之前')
    // 第一行中：真实页签左对齐在顶栏内，关闭/新建 + 在页签条内
    check(
      s.topTabs && s.centerTabs && s.tabAdd && s.leftHead &&
        s.topTabs.l >= s.leftHead.r - 0.5 && s.topTabs.r <= s.bar.r &&
        s.centerTabs.l >= s.topTabs.l - 0.5 && s.centerTabs.r <= s.topTabs.r + 0.5 &&
        s.tabAdd.l >= s.centerTabs.l - 0.5 && s.tabAdd.r <= s.centerTabs.r + 0.5 && s.tabAddParent === 'center-tabs',
      `第一行真实页签应左对齐在顶栏内且新建 + 在页签条内：${JSON.stringify({ tabs: s.topTabs, centerTabs: s.centerTabs, tabAdd: s.tabAdd, leftHead: s.leftHead })}`,
    )
    // 第一行右端：页签 → 上行常用命令区（默认只有 …）→ 右槽开关 → 系统安全区
    check(
      s.rightToolsButtons.join(',') === 'dock-right-collapse' && s.topRightAddIcon === 'lucide:ellipsis',
      `第一行右端应是 … 添加入口与右槽开关：${JSON.stringify({ topRight: s.topRightAddIcon, rightTools: s.rightToolsButtons })}`,
    )
    check(s.rightTools && s.rightBtn && near(s.rightBtn.w, s.rowH, 1) && near(s.rightBtn.h, s.rowH, 1), `右槽开关物理尺寸=${s.rightBtn ? `${s.rightBtn.w.toFixed(2)}×${s.rightBtn.h.toFixed(2)}` : 'missing'}≠${s.rowH}`)
    check(s.rightBtn && near((s.rightBtn.t + s.rightBtn.b) / 2 - (s.bar.t + s.bar.b) / 2, 0, 1), '右槽开关应垂直居中')
    check(
      s.topTabs && s.topRightPins && s.rightTools &&
        s.topTabs.r <= s.topRightPins.l + 0.5 && s.topRightPins.r <= s.rightTools.l + 0.5 &&
        near(s.rightTools.l - s.topRightPins.r, s.gap3, 1.5),
      `第一行右端顺序/间距应为页签→…→右槽开关：${JSON.stringify({ tabs: s.topTabs, topPins: s.topRightPins, rightTools: s.rightTools, gap3: s.gap3 })}`,
    )
    const groupGap = s.rightHead && s.rightTools ? s.rightHead.l - s.rightTools.r : NaN
    check(Number.isFinite(groupGap) && near(groupGap, s.gap4, 1.5), `第一行右端组到系统安全区间距=${Number.isFinite(groupGap) ? groupGap.toFixed(2) : 'missing'}≠${s.gap4}`)
    check(s.rightTools && s.rightTools.r <= s.layoutW * factor + 0.5, '第一行右端组不得越出视口')
    check(s.rightHead && near(s.rightHead.w, pads.right, 1.5), `右系统安全区宽=${s.rightHead?.w.toFixed(2)}≠${pads.right.toFixed(2)}`)
    check(s.rightHead && near(s.rightHead.r, s.layoutW * factor, 1), '右系统安全区应贴窗口右缘')
    if (s.dockLeft !== 'closed') {
      check(s.leftHead && s.leftDock && near(s.leftHead.w, s.leftDock.w, 1.5), `左抬头宽=${s.leftHead?.w.toFixed(2)}≠槽宽${s.leftDock?.w.toFixed(2)}`)
    }
    check(s.iconSizes.length > 0, '顶栏无可见图标')
    for (const [w, h] of s.iconSizes) {
      if (Math.abs(w - s.iconToken) > 0.6 || Math.abs(h - s.iconToken) > 0.6) {
        bad.push(`顶栏图标物理尺寸=${w.toFixed(2)}×${h.toFixed(2)}≠${s.iconToken}`)
        break
      }
    }
    check(near(s.contentTop, 42, 1), `槽内容起点=${s.contentTop.toFixed(2)}≠42`)
    // 第二行：下行命令条（无工具 +）→ 助手 → 过滤，全部靠右留在 #center-head 与视口内
    check(!s.topHasAssistant && !s.centerHasTabs, '助手入口不得留在第一行；页签不得回第二行')
    check(
      s.centerHead && s.bottomPins && s.centerFilter && s.filterParent === 'center-head' &&
        s.centerHeadKids.map((k) => k.id).join(',') === 'topbar-pins,assistant-toggle,center-filter',
      `第二行顺序应为可拖命令条→助手→过滤：${JSON.stringify(s.centerHeadKids)}`,
    )
    check(
      s.centerHead && s.assistantBtn && s.bottomPins && s.centerFilter &&
        s.bottomPins.l >= s.centerHead.l - 0.5 && s.bottomPins.r <= s.assistantBtn.l + 0.5 &&
        s.assistantBtn.r <= s.centerFilter.l + 0.5 && s.centerFilter.r <= s.centerHead.r + 0.5 &&
        s.centerFilter.r <= s.layoutW * factor + 0.5,
      `第二行命令条/助手/过滤应依次靠右在编辑区抬头内：${JSON.stringify({ head: s.centerHead, assistant: s.assistantBtn, pins: s.bottomPins, filter: s.centerFilter, vw: s.layoutW * factor })}`,
    )
    check(
      near(s.assistantBtn.l - s.bottomPins.r, s.gap2 * factor, 1.5) &&
        near(s.centerFilter.l - s.assistantBtn.r, s.gap2 * factor, 1.5),
      `助手星标应紧贴命令条右侧与过滤左侧（物理 gap=${s.gap2 * factor}）：${JSON.stringify({ pins: s.bottomPins, assistant: s.assistantBtn, filter: s.centerFilter })}`,
    )
    check(
      s.bottomPinsOrder.join(',') === 'pin-btn,pin-btn,pin-btn,pin-gap,pin-btn,pin-more,pin-drop-caret' &&
        s.gear && s.bottomPins && s.gear.l >= s.bottomPins.l - 0.5 && s.gear.r <= s.bottomPins.r + 0.5,
      `下行命令条无工具 +，设置仍在右段：${JSON.stringify({ order: s.bottomPinsOrder, gear: s.gear, pins: s.bottomPins })}`,
    )
    check(s.bottomAdds === 0, `第二行不应再有工具 + 添加入口：${s.bottomAdds}`)
    check(
      s.centerHeadBg === 'transparent' || s.centerHeadBg === 'rgba(0, 0, 0, 0)',
      `第二行编辑器抬头背景应始终透明：${s.centerHeadBg}`,
    )
    check(
      s.centerHeadPosition === 'absolute' && s.centerHeadPointer === 'none',
      `第二行编辑器抬头应是穿透点击的绝对覆盖层：position=${s.centerHeadPosition} pointer-events=${s.centerHeadPointer}`,
    )
    check(
      s.centerHead && near(s.centerHead.t, s.bar.b, 1.5) &&
        s.scroll && near(s.scroll.t, s.bar.b, 1.5) &&
        !s.centerHeadHitSelf,
      `编辑器滚动起点应直接贴顶栏底边（覆盖层不占行高、空白处不挡正文）：${JSON.stringify({ head: s.centerHead, bar: s.bar, scroll: s.scroll, hitSelf: s.centerHeadHitSelf })}`,
    )
    const leftClosed = s.dockLeft === 'closed'
    const rightClosed = s.dockRight === 'closed'
    check(
      s.leftToggleIcon === (leftClosed ? 'lucide:square' : 'lucide:panel-left') &&
        s.rightToggleIcon === (rightClosed ? 'lucide:square' : 'lucide:panel-right'),
      `槽开关展开用实线面板、收起用空面板框（无箭头/无虚线）：${JSON.stringify({ left: s.leftToggleIcon, right: s.rightToggleIcon, dockLeft: s.dockLeft, dockRight: s.dockRight })}`,
    )
    check(
      [s.leftToggleLabel, s.leftToggleTip, s.rightToggleLabel, s.rightToggleTip].every((x) => x.length > 0) &&
        s.leftToggleLabel === s.leftToggleTip &&
        s.rightToggleLabel === s.rightToggleTip &&
        s.leftToggleExpanded === String(!leftClosed) &&
        s.rightToggleExpanded === String(!rightClosed),
      `左右槽开关 aria-label/tip/aria-expanded 应同源并随开合翻面：${JSON.stringify({ left: [s.leftToggleLabel, s.leftToggleTip, s.leftToggleExpanded], right: [s.rightToggleLabel, s.rightToggleTip, s.rightToggleExpanded] })}`,
    )
    if (s.panel && s.expandBtn) {
      check(
        s.expandBtn.l >= s.panel.l - 0.5 && s.expandBtn.r <= s.panel.r + 0.5 && s.expandBtn.r <= s.layoutW * factor + 0.5 && s.expandBtn.b <= s.vh * factor + 0.5,
        `斜箭头展开按钮应在助手面板与视口内：${JSON.stringify({ expand: s.expandBtn, panel: s.panel, vw: s.layoutW * factor })}`,
      )
    }
    check(!s.overflowX, '页面不应横向溢出')
    return bad
  }
  const waitTopbar = async (factor, label) => {
    const t0 = Date.now()
    let s = null
    let bad = []
    while (Date.now() - t0 < 2500) {
      s = await readState(factor, label)
      bad = checkTopbar(s, factor)
      if (bad.length === 0) return { ok: true, s, bad: [] }
      await new Promise((r) => setTimeout(r, 50))
    }
    return { ok: false, s, bad }
  }
  const sameTopbar = (a, b, ignore = []) => {
    const fields = ['bar', 'leftBtn', 'back', 'forward', 'topTabs', 'topRightPins', 'topRightAdd', 'rightTools', 'rightBtn', 'rightHead']
    const bad = []
    for (const f of fields) {
      if (ignore.includes(f)) continue
      const x = a[f]
      const y = b[f]
      if (!x || !y) {
        bad.push(`${f} missing`)
        continue
      }
      for (const k of ['l', 'r', 't', 'b', 'w', 'h']) {
        if (!near(x[k], y[k], 1.5)) {
          bad.push(`${f}.${k}=${x[k].toFixed(2)}→${y[k].toFixed(2)}`)
          break
        }
      }
    }
    return bad
  }

  const results = []
  await resize(1440, 900)
  for (const [factor, label] of [
    [0.8, '缩小 80%'],
    [1, '100%'],
    [1.25, '放大 125%'],
    [1.5, '放大 150%'],
    [1.75, '放大 175%'],
    [0.5, '缩小 50%'],
  ]) {
    await setZoom(factor)
    const gotZoom = await currentZoom()
    assert(Math.abs(gotZoom - factor) < 0.01, `${label} 前置：页面 zoomFactor 应为 ${factor}，实际 ${gotZoom}`)
    const stable = await waitTopbar(factor, label)
    assert(
      stable.ok,
      `${label} 后两行顶栏应保持第一行固定物理尺寸/位置/安全区间距且第二行不出界：${stable.bad.join('；')}；实测 ${JSON.stringify(stable.s)}`,
    )
    results.push(
      `${factor}→第一行${stable.s.bar.h.toFixed(1)}DIP/左开关${stable.s.leftBtn.w.toFixed(1)}DIP/右端组距安全区${(stable.s.rightHead.l - stable.s.rightTools.r).toFixed(1)}DIP/第二行在界内`,
    )
  }

  // 1440/1668 及侧栏/助手开合调宽：第一行右侧（页签/…/右槽开关/安全区）与左开关/后退前进不漂移；第二行工具仍在编辑区抬头内
  await setZoom(1)
  await page.waitForTimeout(300)
  await resize(1440, 900)
  const base = await waitTopbar(1, '1440 默认')
  assert(base.ok, `1440 默认：${base.bad.join('；')}`)
  const change = async (label, ignore = []) => {
    const st = await waitTopbar(1, label)
    assert(st.ok, `${label}：${st.bad.join('；')}`)
    const drift = sameTopbar(base.s, st.s, ignore)
    assert(drift.length === 0, `${label} 顶栏第一行关键几何漂移：${drift.join('；')}`)
    return st.s
  }
  await page.locator('#dock-left-collapse').click()
  await page.waitForFunction(() => document.body.dataset.dockLeft === 'closed')
  // 左槽收起会改第一列宽：页签区随左区左移（左对齐），但左开关/右端组/安全区不漂
  let s = await change('1440 左槽收起', ['topTabs'])
  assert(s.leftBtn.l >= 9 && s.leftBtn.r <= s.leftBtn.l + s.leftBtn.w + 0.5, '左槽收起后左开关仍固定在左上')
  assert(s.topTabs && s.topTabs.l < base.s.topTabs.l - 10, `左槽收起后页签区应随左区左移：${base.s.topTabs.l}→${s.topTabs?.l}`)
  await page.locator('#dock-left-collapse').click()
  await page.waitForFunction(() => document.body.dataset.dockLeft !== 'closed')
  await page.locator('#dock-right-collapse').click()
  await page.waitForFunction(() => document.body.dataset.dockRight === 'closed')
  await change('1440 右槽收起')
  await page.locator('#dock-right-collapse').click()
  await page.waitForFunction(() => document.body.dataset.dockRight !== 'closed')

  const assistantToggle = page.locator('#center-head [data-assistant-toggle]')
  assert(await assistantToggle.count() === 1, '桌面端助手入口应在第二行编辑器抬头')
  await assistantToggle.click()
  await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false, null, { timeout: 3000 })
  await page.waitForTimeout(350)
  await change('1440 助手开')
  // 助手调宽：顶栏仍按窗口整宽绘制，第一行右端组/安全区/左开关不随工作区让宽移动；第二行助手/命令条/过滤仍在界内
  const handle = page.locator('#dock-right .dock-resize')
  if ((await handle.count()) && (await handle.isVisible())) {
    const hb = await handle.boundingBox()
    if (hb) {
      await page.mouse.move(hb.x + hb.width / 2, hb.y + 160)
      await page.mouse.down()
      await page.mouse.move(hb.x + hb.width / 2 - 60, hb.y + 160, { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(250)
      await change('1440 助手调宽')
      await handle.dblclick()
      await page.waitForTimeout(250)
      await change('1440 助手调宽复位')
    }
  }
  for (const factor of [0.8, 1.25]) {
    await setZoom(factor)
    await page.waitForTimeout(350)
    const st = await waitTopbar(factor, `1440 助手开 ${factor}`)
    assert(st.ok, `1440 助手开 ${factor}：${st.bad.join('；')}`)
    results.push(`助手开 ${factor}→第一行右端组距安全区${(st.s.rightHead.l - st.s.rightTools.r).toFixed(1)}DIP/第二行在界内`)
  }
  await setZoom(1)
  await page.waitForTimeout(300)

  // 1668 宽：默认与助手开合、80/125% 缩放
  await resize(1668, 901)
  const wide = await waitTopbar(1, '1668 默认')
  assert(wide.ok, `1668 默认：${wide.bad.join('；')}`)
  await assistantToggle.click()
  await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === true, null, { timeout: 3000 })
  await page.waitForTimeout(250)
  const wideClosed = await waitTopbar(1, '1668 助手关')
  assert(wideClosed.ok, `1668 助手关：${wideClosed.bad.join('；')}`)
  await assistantToggle.click()
  await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false, null, { timeout: 3000 })
  await page.waitForTimeout(350)
  const wideOpen = await waitTopbar(1, '1668 助手开')
  assert(wideOpen.ok, `1668 助手开：${wideOpen.bad.join('；')}`)
  const wideDrift = sameTopbar(wide.s, wideOpen.s)
  assert(wideDrift.length === 0, `1668 助手开合第一行几何漂移：${wideDrift.join('；')}`)
  for (const factor of [0.8, 1.25]) {
    await setZoom(factor)
    await page.waitForTimeout(350)
    const st = await waitTopbar(factor, `1668 助手开 ${factor}`)
    assert(st.ok, `1668 助手开 ${factor}：${st.bad.join('；')}`)
    results.push(`1668 助手开 ${factor}→第一行右端组距安全区${(st.s.rightHead.l - st.s.rightTools.r).toFixed(1)}DIP`)
  }
  await setZoom(1)
  await page.waitForTimeout(300)
  await assistantToggle.click()
  await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === true, null, { timeout: 3000 })
  await page.waitForTimeout(200)

  // 窄窗（实际最小窗 720）：第一行右端组与第二行工具仍可操作、不出界
  await resize(720, 700)
  const narrow = await waitTopbar(1, '720 窄屏')
  assert(narrow.ok, `720 窄屏：${narrow.bad.join('；')}`)
  assert(
    narrow.s.rightTools && narrow.s.rightBtn && narrow.s.topRightPins &&
      narrow.s.topRightPins.l >= narrow.s.leftHead.r - 0.5 &&
      narrow.s.rightTools.r <= narrow.s.rightHead.l - 0.5 &&
      narrow.s.rightTools.r <= narrow.s.vw + 0.5 &&
      narrow.s.centerHead && narrow.s.centerFilter &&
      narrow.s.centerFilter.r <= narrow.s.centerHead.r + 0.5,
    `720 窄屏第一行右端组与第二行工具应仍完整在视口内：${JSON.stringify({ tabs: narrow.s.topTabs, topPins: narrow.s.topRightPins, tools: narrow.s.rightTools, rightHead: narrow.s.rightHead, head: narrow.s.centerHead, filter: narrow.s.centerFilter })}`,
  )
  results.push(`720 窄屏→第一行右端组距安全区${(narrow.s.rightHead.l - narrow.s.rightTools.r).toFixed(1)}DIP/第二行工具在界内`)
  await resize(1440, 900)

  // 提示不被右上系统控件区遮住：聚焦设置齿轮（第二行）与右槽开关（第一行），80/100/125% 实际缩放
  for (const [selector, label] of [
    ['#topbar-pins .pin-btn[data-pin-id="cmd:core.settings/open"]', '设置齿轮'],
    ['#dock-right-collapse', '右槽开关'],
  ]) {
    for (const factor of [0.8, 1, 1.25]) {
      await setZoom(factor)
      await page.waitForTimeout(300)
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      })
      const target = page.locator(selector)
      const expectedTip = (await target.getAttribute('data-tip')) ?? ''
      assert(expectedTip.length > 0, `${label} 应有 data-tip`)
      await target.focus()
      await page.waitForTimeout(600)
      const tip = await page.evaluate(() => {
        const el = document.querySelector('.ui-tip[role="tooltip"]')
        if (!el) return null
        const z = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--qua-page-zoom')) || 1
        const b = el.getBoundingClientRect()
        const bar = document.getElementById('topbar').getBoundingClientRect()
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
        const layoutW = document.documentElement.getBoundingClientRect().width
        return {
          text: el.textContent ?? '',
          opacity: getComputedStyle(el).opacity,
          activeId: document.activeElement?.id ?? '',
          activePin: document.activeElement?.getAttribute('data-pin-id') ?? '',
          activeTip: document.activeElement?.getAttribute('data-tip') ?? '',
          tips: [...document.querySelectorAll('.ui-tip')].map((t) => ({
            cls: t.className,
            role: t.getAttribute('role') ?? '',
            text: t.textContent ?? '',
            opacity: getComputedStyle(t).opacity,
          })),
          l: b.left * z,
          r: b.right * z,
          t: b.top * z,
          b: b.bottom * z,
          barBottom: bar.bottom * z,
          safeLeft: (envX + envW) * z,
          vw: layoutW * z,
          vh: innerHeight * z,
        }
      })
      assert(
        tip && tip.opacity === '1' && tip.text === expectedTip,
        `${label} ${factor}：聚焦应出提示（期望 ${expectedTip}）：${JSON.stringify(tip)}`,
      )
      assert(
        tip.l >= -0.5 && tip.r <= tip.vw + 0.5 && tip.t >= -0.5 && tip.b <= tip.vh + 0.5,
        `${label} ${factor}：提示应在视口内：${JSON.stringify(tip)}`,
      )
      if (platform !== 'darwin') {
        const overlaps = tip.l < tip.vw && tip.r > tip.safeLeft && tip.t < tip.barBottom && tip.b > 0
        assert(!overlaps, `${label} ${factor}：提示不得被右上原生系统控件区遮住：${JSON.stringify(tip)}`)
      }
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      })
      await page.waitForTimeout(120)
    }
  }
  await setZoom(1)
  await page.waitForTimeout(200)

  // 第一行 … 添加的常用命令落第二行命令条、紧贴助手星标左侧（隔离 Electron 实机几何）
  await page.locator('#topbar-right-pins .pin-add').click()
  await page.waitForSelector('.layer .layer-list > .layer-item')
  assert(
    (await page.locator('.layer-list > .layer-item[data-id="cmd/core.journal/prev"]').count()) === 1,
    '第一行 … 应打开现有命令选择器并列出未固定的 core.journal/prev',
  )
  await page.locator('.layer-list > .layer-item[data-id="cmd/core.journal/prev"]').click()
  await page.waitForTimeout(300)
  const added = await page.evaluate(() => {
    const root = document.getElementById('topbar-pins')
    const pin = root?.querySelector('.pin-btn[data-pin-id="cmd:core.journal/prev"]')
    const settings = root?.querySelector('.pin-btn[data-pin-id="cmd:core.settings/open"]')
    const assistant = document.getElementById('assistant-toggle')
    const filter = document.getElementById('center-filter')
    const pr = pin?.getBoundingClientRect()
    const sr = settings?.getBoundingClientRect()
    const ar = assistant?.getBoundingClientRect()
    const fr = filter?.getBoundingClientRect()
    return {
      exists: Boolean(pin),
      inPins: Boolean(root && pin && root.contains(pin)),
      afterSettings: Boolean(pr && sr && pr.left >= sr.right - 0.5),
      beforeAssistant: Boolean(pr && ar && pr.right <= ar.left + 0.5),
      assistantBeforeFilter: Boolean(ar && fr && ar.right <= fr.left + 0.5),
      topPinsCount: document.querySelectorAll('#topbar-right-pins .pin-btn').length,
      order: [...(root?.children ?? [])].map((el) => el.className.split(' ')[0]),
    }
  })
  assert(
    added.exists &&
      added.inPins &&
      added.afterSettings &&
      added.beforeAssistant &&
      added.assistantBeforeFilter &&
      added.topPinsCount === 0,
    `… 添加命令应落第二行命令条、设置之后、助手星标左侧：${JSON.stringify(added)}`,
  )

  // 顶部按钮拖到助手星标左侧：整条命中区显示落点提示/插入线，松手落到右段并持久化
  const dragToAssistant = await page.evaluate(() => {
    const src = document.querySelector('#topbar-left-tools .pin-btn[data-pin-id="cmd:core.history/forward"]')
    const root = document.getElementById('topbar-pins')
    if (!src || !root) return { missing: { src: !src, root: !root } }
    const rb = root.getBoundingClientRect()
    const x = rb.right - 2
    const y = rb.top + rb.height / 2
    const dt = new DataTransfer()
    const ev = (type) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
    src.dispatchEvent(ev('dragstart'))
    root.dispatchEvent(ev('dragover'))
    const caret = root.querySelector(':scope > .pin-drop-caret')
    const cr = caret?.getBoundingClientRect()
    const during = {
      active: document.body.dataset.topbarDropActive ?? '',
      hint: document.querySelector('.dnd-hint')?.textContent ?? '',
      dropEnd: root.dataset.dropEnd ?? '',
      markedAfter: [...root.querySelectorAll('.pin-btn[data-drop-after="1"]')].map((el) => el.dataset.pinId ?? ''),
      caretShown: Boolean(caret && !caret.hidden),
      caretRight: cr?.right ?? -1,
      rootRight: rb.right,
    }
    root.dispatchEvent(ev('drop'))
    src.dispatchEvent(ev('dragend'))
    return {
      missing: null,
      during,
      cleared: {
        active: document.body.dataset.topbarDropActive ?? '',
        hintGone: document.querySelector('.dnd-hint') === null,
        dropEnd: root.dataset.dropEnd ?? '',
        markedAfter: [...root.querySelectorAll('.pin-btn[data-drop-after="1"]')].map((el) => el.dataset.pinId ?? ''),
        caretHidden: Boolean(caret?.hidden),
      },
    }
  })
  assert(!dragToAssistant.missing, `拖动前置：前进按钮与第二行命令条应在场：${JSON.stringify(dragToAssistant)}`)
  assert(
    dragToAssistant.during.active === '1' &&
      dragToAssistant.during.hint.includes('顶栏') &&
      (dragToAssistant.during.dropEnd === 'right' ||
        dragToAssistant.during.markedAfter.includes('cmd:core.journal/prev')) &&
      dragToAssistant.during.caretShown &&
      Math.abs(dragToAssistant.during.caretRight - dragToAssistant.during.rootRight) <= 2,
    `拖到助手左侧应出现顶栏落点提示与贴右插入线：${JSON.stringify(dragToAssistant.during)}`,
  )
  assert(
    dragToAssistant.cleared.active === '' &&
      dragToAssistant.cleared.hintGone &&
      dragToAssistant.cleared.dropEnd === '' &&
      dragToAssistant.cleared.markedAfter.length === 0 &&
      dragToAssistant.cleared.caretHidden,
    `松手后落点提示/插入线应清干净：${JSON.stringify(dragToAssistant.cleared)}`,
  )
  await page.waitForTimeout(300)
  const dragged = await page.evaluate(() => {
    const root = document.getElementById('topbar-pins')
    const assistant = document.getElementById('assistant-toggle')
    const filter = document.getElementById('center-filter')
    const forward = root?.querySelector('.pin-btn[data-pin-id="cmd:core.history/forward"]')
    const pr = forward?.getBoundingClientRect()
    const ar = assistant?.getBoundingClientRect()
    const fr = filter?.getBoundingClientRect()
    const prefs = window.__qua.snapshot().dock.topbar
    return {
      leftIds: [...document.querySelectorAll('#topbar-left-tools > .pin-btn')].map((b) => b.dataset.pinId ?? ''),
      rightIds: [...(root?.querySelectorAll(':scope > .pin-btn[data-align="right"]') ?? [])].map((b) => b.dataset.pinId ?? ''),
      forwardAlign: forward?.dataset.align ?? '',
      beforeAssistant: Boolean(pr && ar && pr.right <= ar.left + 0.5),
      assistantBeforeFilter: Boolean(ar && fr && ar.right <= fr.left + 0.5),
      prefsRight: prefs.right.map((e) => (e.kind === 'cmd' ? e.command : e.kind)),
      prefsLeftTools: prefs.leftTools.map((e) => (e.kind === 'cmd' ? e.command : e.kind)),
      prefsRightTools: prefs.rightTools.length,
    }
  })
  assert(
    !dragged.leftIds.includes('cmd:core.history/forward') &&
      dragged.forwardAlign === 'right' &&
      dragged.rightIds.join(',') === 'cmd:core.settings/open,cmd:core.journal/prev,cmd:core.history/forward' &&
      dragged.prefsRight.join(',') === 'core.settings/open,core.journal/prev,core.history/forward' &&
      !dragged.prefsLeftTools.includes('core.history/forward') &&
      dragged.prefsRightTools === 0,
    `拖到助手左侧应落第二行右段并持久化顺序：${JSON.stringify(dragged)}`,
  )
  assert(dragged.beforeAssistant && dragged.assistantBeforeFilter, `拖入后的命令应位于助手星标左侧、星标紧贴过滤：${JSON.stringify(dragged)}`)

  if (platform !== 'darwin') {
    await page.evaluate(() => {
      document.body.dataset.theme = document.body.dataset.theme === 'dark' ? 'light' : 'dark'
    })
    const calls = await waitOverlayCalls()
    assert(calls.length > 0, '换档后主进程应收到一次控件条设置（用来核对高度固定）')
    assert(
      calls.every((c) => c?.height === 42 && c?.color === 'rgba(0, 0, 0, 0)'),
      `控件条高度固定 42 DIP 且背景透明：实收 ${JSON.stringify(calls)}`,
    )
  } else {
    const calls = await overlayCalls()
    assert(calls.length === 0, `macOS 走原生红黄绿，不应调用 titleBarOverlay：${JSON.stringify(calls)}`)
  }

  // 重开验证：拖入顺序与助手左侧几何仍保持，第二行背景仍透明
  await page.waitForTimeout(500)
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(window.__qua), undefined, { timeout: 15_000 })
  await page.waitForTimeout(400)
  const reopened = await page.evaluate(() => {
    const root = document.getElementById('topbar-pins')
    const head = document.getElementById('center-head')
    const assistant = document.getElementById('assistant-toggle')
    const filter = document.getElementById('center-filter')
    const forward = root?.querySelector('.pin-btn[data-pin-id="cmd:core.history/forward"]')
    const pr = forward?.getBoundingClientRect()
    const ar = assistant?.getBoundingClientRect()
    const fr = filter?.getBoundingClientRect()
    const prefs = window.__qua.snapshot().dock.topbar
    return {
      rightIds: [...(root?.querySelectorAll(':scope > .pin-btn[data-align="right"]') ?? [])].map((b) => b.dataset.pinId ?? ''),
      prefsRight: prefs.right.map((e) => (e.kind === 'cmd' ? e.command : e.kind)),
      beforeAssistant: Boolean(pr && ar && pr.right <= ar.left + 0.5),
      assistantBeforeFilter: Boolean(ar && fr && ar.right <= fr.left + 0.5),
      headBg: head ? getComputedStyle(head).backgroundColor : '',
    }
  })
  assert(
    reopened.rightIds.join(',') === 'cmd:core.settings/open,cmd:core.journal/prev,cmd:core.history/forward' &&
      reopened.prefsRight.join(',') === 'core.settings/open,core.journal/prev,core.history/forward' &&
      reopened.beforeAssistant &&
      reopened.assistantBeforeFilter &&
      (reopened.headBg === 'transparent' || reopened.headBg === 'rgba(0, 0, 0, 0)'),
    `重开后拖入顺序与助手左侧几何应保持且第二行背景透明：${JSON.stringify(reopened)}`,
  )

  await app.close()
  return `${results.join('；')}；控件条高度固定 42 DIP/背景透明；… 与拖入都落助手星标左侧且重开保持；两行顶栏缩放/开合不漂移且提示不被系统控件区遮`
})

/* ═══════════════════════════════════════════════════ E19 引用角标与撤销 */

await check('E19 引用角标：撤销删掉的引用后，旧派生表数字不会复活', async () => {
  const { app, page } = await launch('ref-badge-undo')
  await page.evaluate(() => window.__qua.quiet(true))
  // 角标的全库口径住派生表；启动后的错峰重建跑完之前，它退回工作集口径，测不到这条竞态
  await new Promise((r) => setTimeout(r, 4500))

  const setup = await page.evaluate(() => {
    const ed = window.__qua.__editor
    const rows = ed.rows().map((r) => r.block)
    const hasBadge = (id) => Boolean(document.querySelector(`.blk[data-block-id="${id}"] .blk-tags .ref-badge`))
    const target = rows.find((b) => !hasBadge(b.id)) ?? rows[0]
    const source = rows.find((b) => b.id !== target?.id && b.content?.some((x) => x.t === 'text'))
    if (!target || !source) return null
    window.__e19 = { target: target.id, source: source.id, n: 0 }
    return { target: target.id, source: source.id, base: document.querySelector(`.blk[data-block-id="${target.id}"] .blk-tags .ref-badge`)?.textContent ?? '' }
  })
  assert(setup, '前置：当前视图里要有可写的来源块与可被引用的目标块')
  const badge = () =>
    page.evaluate(
      (t) => document.querySelector(`.blk[data-block-id="${t}"] .blk-tags .ref-badge`)?.textContent ?? '',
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
    await undo()
    await new Promise((r) => setTimeout(r, 900))
    assert(!(await runs()).includes('ref'), `第 ${i + 1} 次撤销应删掉引用原子`)
    assert((await badge()) === setup.base, `第 ${i + 1} 次撤销后角标应回到 ${JSON.stringify(setup.base)}（旧派生表数字不能复活）`)
  }

  await app.close()
  return '两次「插入引用 → 撤销」后角标都回到原值'
})

/* ═══════════════════════════════════════════════════ E20 移动后立刻刷新不丢 */

await check('E20 移动后立刻刷新不丢：Tab 缩进后不等防抖直接 reload，块应留在新位置', async () => {
  const { app, page } = await launch('move-then-reload')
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
  const { app, page } = await launch('fold-then-reload')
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
  await page.evaluate((id) => window.__qua.invoke('core.editor/toggle-collapse', { blockId: id }), pick.id)
  await page.waitForTimeout(60)
  const foldedNow = await page.evaluate(
    (id) => document.querySelector(`#editor .blk[data-block-id="${id}"]`)?.dataset.collapsed ?? '',
    pick.id,
  )
  assert(foldedNow === '1', `点折叠键应收起目标块（data-collapsed=${JSON.stringify(foldedNow)}）`)
  // 同 E20 的机制钉：折叠只动设备态（跟库走的那份在 settings 表，不进 KB op），
  // 未落判据必须把它也算上，否则纯折叠的刷新直接放行、折叠回滚。
  const navigated = page.waitForEvent('load', { timeout: 10000 }).then(() => true, () => false)
  const prevented = await page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(e)
    return e.defaultPrevented
  })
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
  const { app, page } = await launch('move-then-reload-twice')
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
  const first = await launch('move-then-close')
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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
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

    // 成功：右键菜单行 → 点击 → IPC 取标题 → v 换标题、url 不动、一次撤销回原显示
    const ok = await makeLink('https://example.com/page', 'https://example.com/page')
    await fetchTitleFromMenu(ok.runId)
    await page.waitForFunction(
      ({ hostId, runId }) => {
        const r = window.__qua.__editor.store.find(hostId)?.content.find((x) => x.id === runId)
        return r && r.t === 'link' && r.v === '示例页面标题'
      },
      { hostId: ok.hostId, runId: ok.runId },
      { timeout: 5000 },
    )
    const fetched = await readRun(ok.hostId, ok.runId)
    assert(fetched.v === '示例页面标题' && fetched.url === 'https://example.com/page', `标题应写进显示文字：${JSON.stringify(fetched)}`)
    assert(fetched.dom.includes('示例页面标题'), `行内应显示新标题：${JSON.stringify(fetched)}`)
    await page.evaluate(() => window.__qua.invoke('core.history/undo'))
    await page.waitForTimeout(150)
    const undone = await readRun(ok.hostId, ok.runId)
    assert(undone.v === 'https://example.com/page', `一次撤销应回到原显示：${JSON.stringify(undone)}`)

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
  const { app, page, errors } = await launch('asset-gc')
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
  const keepHash = beforeRows.find((r) => r.hash !== hash)?.hash ?? ''

  // 取消：确认框关闭，资产不动，忙碌释放（还能再次触发）
  await page.evaluate(() => window.__qua.invoke('core/diagnostics/clean-unused-assets'))
  await page.waitForSelector('.confirm', { timeout: 5000 })
  const asked = await page.locator('.confirm .confirm-body').textContent()
  assert((asked ?? '').includes('永久删除'), `确认框应说明永久删除：${asked}`)
  await page.locator('.confirm .ghost').click()
  await page.waitForTimeout(200)
  const afterCancel =
    (await page.evaluate(() => window.qua.assetIndex()))?.rows ?? []
  assert(afterCancel.some((r) => r.hash === hash), '取消不应删除资产')
  assert(filesOf().length === 1, '取消不应删字节文件')

  // 确认：再次触发并确认，删除字节与索引；已引用资产保留
  await page.evaluate(() => window.__qua.invoke('core/diagnostics/clean-unused-assets'))
  await page.waitForSelector('.confirm', { timeout: 5000 })
  await page.locator('.confirm .confirm-ok').click()
  let afterRows = afterCancel
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(100)
    afterRows = (await page.evaluate(() => window.qua.assetIndex()))?.rows ?? []
    if (!afterRows.some((r) => r.hash === hash)) break
  }
  assert(!afterRows.some((r) => r.hash === hash), '确认清理后该资产应从索引消失')
  assert(filesOf().length === 0, `确认清理后该资产字节应删除：${JSON.stringify(filesOf())}`)
  if (keepHash !== '') assert(afterRows.some((r) => r.hash === keepHash), `仍在用的资产应保留：${keepHash}`)
  assert(!errors.length, `页面报错：${errors.join(' | ')}`)
  await app.close()
  return `取消不删且可再次触发；确认后删除 ${hash.slice(0, 8)}… 的字节与索引行（保留 ${keepHash ? keepHash.slice(0, 8) + '…' : '无'}）`
})


await check('E26 助手真实交互：新入口默认当前页、右槽共享面板/中心标签页、点开收起/展开/宽度联动复位、引用与草稿保留、工具栏接线、@/# 材料、真实拖入、340 窄窗与键盘', async () => {
  const { app, page, errors } = await launch('assistant-flow')
  try {
    page.setDefaultTimeout(10000)
    const url = page.url()
    assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `E26 必须加载 dist 构建产物而不是 dev：${url}`)
    assert(!url.includes(':5180') && !url.includes('localhost'), `E26 不得连 dev server：${url}`)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const shot = (name) => join(shotDir, name)
    const near = (a, b, eps = 1.5) => Math.abs(a - b) < eps
    const readLayout = (blockId) => page.evaluate((id) => {
      const rect = (target) => {
        const el = typeof target === 'string' ? document.querySelector(target) : target
        if (!el) return null
        const { left, top, right, bottom, width, height } = el.getBoundingClientRect()
        return { left, top, right, bottom, width, height }
      }
      const shown = (el) => Boolean(el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0)
      const dockEl = document.querySelector('#dock-right')
      const dockCardEl = document.querySelector('.ai-batch[data-view="dock"]')
      const dockCardAny = document.querySelector('.ai-batch[data-view="dock"]')
      const tabCardEl = document.querySelector('#center-surface .ai-batch')
      const cardEl = dockCardEl?.hidden === false ? dockCardEl : (tabCardEl?.hidden === false ? tabCardEl : (dockCardEl ?? tabCardEl ?? dockCardAny ?? document.querySelector('.ai-batch')))
      const dock = dockEl
      const editor = document.querySelector('#editor')
      const active = document.activeElement
      const toggleEl = document.querySelector('#center-head [data-assistant-toggle]')
      const headBtn = (name) => {
        const el = cardEl?.querySelector(`.batch-head-actions [aria-label="${name}"]`)
        return el && {
          label: el.getAttribute('aria-label'), tip: el.dataset.tip, expanded: el.getAttribute('aria-expanded'),
          visible: shown(el), hidden: el.hidden, disabled: el.disabled,
        }
      }
      const chipInfo = (c) => ({
        kind: c.dataset.kind,
        name: c.querySelector('.batch-chip-name')?.textContent ?? '',
        tip: c.querySelector('.batch-chip-name')?.dataset.tip ?? '',
        removeLabel: c.querySelector('.batch-remove')?.getAttribute('aria-label') ?? '',
      })
      const slot = (name) => cardEl?.querySelector(`[data-assistant-slot="${name}"]`)
      const rsel = cardEl?.querySelector('.assistant-reasoning-select')
      return {
        vw: innerWidth, vh: innerHeight,
        app: rect('#app'), center: rect('#dock-center'), right: rect('#dock-right'), card: rect(cardEl), editor: rect('#editor'),
        body: rect('.batch-body'), composer: rect('.batch-composer'), topbar: rect('#topbar'), head: rect('#center-head'),
        block: rect(id ? document.querySelector(`#editor .blk[data-block-id="${id}"]`) : null),
        cardCount: document.querySelectorAll('.ai-batch').length,
        visibleCount: document.querySelectorAll('.ai-batch:not([hidden])').length,
        dockVisible: shown(dockCardEl), tabVisible: shown(tabCardEl),
        dockHidden: dockCardAny?.hidden ?? true,
        parentTag: cardEl?.parentElement?.tagName ?? '', parentIsBody: cardEl?.parentElement === document.body,
        inDock: Boolean(cardEl && cardEl.parentElement === dock),
        inCenter: Boolean(cardEl && cardEl.closest('#center-surface')),
        dockAssistant: dock?.dataset.assistant ?? '',
        bodyAssistant: document.body.dataset.assistant ?? '',
        activeTabTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        sameInstance: Boolean(cardEl && cardEl === window.__e26Card),
        view: cardEl?.dataset.view, hidden: cardEl?.hidden, cardVisible: shown(cardEl),
        answers: cardEl?.querySelectorAll('.batch-msg-answer').length ?? 0,
        cites: cardEl?.querySelectorAll('.batch-cite').length ?? 0,
        chips: [...(cardEl?.querySelectorAll('.batch-materials .batch-chip') ?? [])].map(chipInfo),
        chipCount: cardEl?.querySelectorAll('.batch-materials .batch-chip').length ?? 0,
        countText: cardEl?.querySelector('.batch-material-count')?.textContent ?? '',
        emptyText: cardEl?.querySelector('.batch-material-empty')?.textContent ?? '',
        status: cardEl?.querySelector('.batch-status')?.textContent ?? '',
        statusHidden: cardEl?.querySelector('.batch-status')?.hidden ?? true,
        hasConfigGuide: Boolean(cardEl?.querySelector('.batch-config-guide')),
        materialsHidden: cardEl?.querySelector('.batch-materials')?.hidden ?? true,
        recipientText: cardEl?.querySelector('.batch-recipient')?.textContent ?? '',
        recipientHidden: cardEl?.querySelector('.batch-recipient')?.hidden ?? true,
        modelName: cardEl?.querySelector('.batch-model-name')?.textContent ?? '',
        modelProvider: cardEl?.querySelector('.batch-model-provider')?.textContent ?? '',
        modelMenuHidden: cardEl?.querySelector('.batch-model-menu')?.hidden ?? true,
        sendDisabled: cardEl?.querySelector('.batch-send')?.disabled ?? true,
        sendLabel: cardEl?.querySelector('.batch-send')?.getAttribute('aria-label') ?? '',
        questionValue: cardEl?.querySelector('.batch-question')?.value ?? '',
        columnCount: getComputedStyle(document.querySelector('#app')).gridTemplateColumns.split(' ').length,
        dockVisibility: getComputedStyle(dock).visibility,
        tabsDisplay: getComputedStyle(dock.querySelector('.dock-tabs')).display,
        stackDisplay: getComputedStyle(dock.querySelector('.dock-stack')).display,
        stackVisible: shown(dock.querySelector('.dock-stack')),
        rightState: document.body.dataset.dockRight,
        rightTabs: [...dock.querySelectorAll('.dock-tab')].map((el) => el.dataset.tabId),
        rightCards: [...dock.querySelectorAll('.dock-stack > .dock-card')].map((el) => el.dataset.cardId),
        rightPrefOpen: window.__qua.snapshot().dock.right.open,
        toggle: toggleEl ? {
          label: toggleEl.getAttribute('aria-label'), tip: toggleEl.dataset.tip,
          pressed: toggleEl.getAttribute('aria-pressed'), expanded: toggleEl.getAttribute('aria-expanded'),
          active: toggleEl.dataset.active ?? '', visible: shown(toggleEl),
        } : null,
        expand: headBtn('展开助手'), back: headBtn('返回侧栏'), collapse: headBtn('收起助手'),
        actions: [...(cardEl?.querySelectorAll('.batch-head-actions button') ?? [])].filter(shown).map((el) => el.getAttribute('aria-label')),
        focusInEditor: Boolean(active && (active === editor || editor?.contains(active))),
        focusInCard: Boolean(active && cardEl && cardEl.contains(active)),
        toolbar: {
          attachmentSlot: Boolean(slot('attachment')), attachmentAdd: shown(cardEl?.querySelector('.assistant-attachment-add')),
          reasoningSlot: Boolean(slot('reasoning')), reasoningVisible: shown(rsel),
          reasoningValue: rsel ? rsel.value : null,
          reasoningOptions: rsel ? [...rsel.options].map((o) => o.value) : [],
          permissionSlot: Boolean(slot('permission')), permissionVisible: shown(cardEl?.querySelector('.assistant-permission-trigger')),
          permissionLabel: cardEl?.querySelector('.assistant-permission-trigger')?.getAttribute('aria-label') ?? '',
          modelVisible: shown(cardEl?.querySelector('.batch-model')),
        },
      }
    }, blockId)
    const blockOnScreen = (l) => Boolean(l.block && l.block.width > 0 && l.block.height > 0 && l.block.bottom > 0 && l.block.top < l.vh && l.block.left >= 0 && l.block.right <= l.vw)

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
        const far = sources.find((s) => s.text.includes('远景'))
        const pending = sources.find((s) => s.text.includes('待拍摄'))
        globalThis.assistantCalls.push({
          question: user.question,
          sourceCount: sources.length,
          texts: sources.map((s) => s.text),
          refs: sources.map((s) => s.ref),
          hasPrevious: user.previous !== undefined,
          configId: req.configId,
          baseUrl: req.baseUrl,
          model: req.model,
          reasoning: typeof req.reasoning === 'string' ? req.reasoning : null,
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
    await page.waitForTimeout(200)

    const created = await page.evaluate(() => {
      const q = window.__qua
      q.invoke('core.page/create', { name: '验收助手页' })
      return { pageId: q.snapshot().activeId }
    })
    await page.waitForTimeout(400)
    const sample = await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text, props = {}) => ({
        id: crypto.randomUUID().replaceAll('-', ''),
        content: [{ t: 'text', v: text }], props, created: Date.now(), modified: Date.now(), children: [],
      })
      const notes = [
        make('镜头一 远景 1 秒 已完成'),
        make('镜头二 特写 2 秒 待拍摄'),
        make('镜头三 中景 3 秒 已完成'),
      ]
      const tag = make('验收镜头', { _lists: ['tag'], _aliases: ['验收镜头'] })
      const owner = q.snapshot().activeId
      ed.write((tx) => {
        tx.insert(tag, null, 0)
        for (const b of notes) tx.insert(b, owner, 0)
      })
      ed.write((tx) => {
        for (const b of notes.slice(0, 2)) tx.setProp(b.id, '_tags', [tag.id])
      })
      ed.renderAll()
      const ids = notes.map((b) => b.id)
      if (!ed.bsel.selectIds([ids[0], ids[2]], ids[0]) || ed.bsel.blockSelectionIds().length !== 2) throw new Error('选区未建立')
      return { ids, owner, tagId: tag.id, pageId: owner }
    })
    assert(created.pageId === sample.pageId, `前置：当前页应是刚建页：${created.pageId} vs ${sample.pageId}`)
    await page.waitForTimeout(250)
    const blocksBefore = await page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
    const undoBefore = await page.evaluate(() => window.__qua.snapshot().undoDepth)
    const layoutBefore = await readLayout()
    const sameRight = (l) => l.rightState === layoutBefore.rightState
      && JSON.stringify(l.rightTabs) === JSON.stringify(layoutBefore.rightTabs)
      && JSON.stringify(l.rightCards) === JSON.stringify(layoutBefore.rightCards)
      && l.rightPrefOpen === layoutBefore.rightPrefOpen
    assert(layoutBefore.rightState !== 'closed' && layoutBefore.dockVisibility !== 'hidden'
      && layoutBefore.tabsDisplay !== 'none' && layoutBefore.stackDisplay !== 'none' && layoutBefore.stackVisible
      && layoutBefore.columnCount === 3 && layoutBefore.rightTabs.length > 0 && layoutBefore.rightCards.length > 0,
      `前置：默认右槽应打开可见且三槽网格含 tab/卡片：${JSON.stringify({ state: layoutBefore.rightState, cols: layoutBefore.columnCount, tabs: layoutBefore.rightTabs, cards: layoutBefore.rightCards, vis: layoutBefore.dockVisibility })}`)

    const toggle = page.locator('#center-head [data-assistant-toggle]')
    await toggle.waitFor()
    const waitHidden = (hidden) => page.waitForFunction((h) => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === h, hidden)
    const waitTab = () => page.waitForFunction(() => {
      const el = document.querySelector('#center-surface .ai-batch')
      return Boolean(el && !el.hidden && el.dataset.view === 'tab')
    })
    const waitDock = () => page.waitForFunction(() => {
      const el = document.querySelector('.ai-batch[data-view="dock"]')
      return Boolean(el && !el.hidden)
    })
    await toggle.click()
    const card = page.locator('.ai-batch[data-view="dock"]')
    const tabCard = page.locator('#center-surface .ai-batch')
    await card.waitFor()
    await card.locator('.batch-materials .batch-chip').filter({ hasText: '验收助手页' }).waitFor()
    await page.waitForTimeout(150)
    await page.evaluate(() => { window.__e26Card = document.querySelector('.ai-batch[data-view="dock"]') })
    const docked = await readLayout()
    assert(docked.cardCount === 1 && docked.inDock && docked.sameInstance
      && docked.dockAssistant === '1' && docked.bodyAssistant === 'dock',
      `助手应单实例挂在右槽共享面板内（#dock-right 同一列，不是 body 浮层）：${JSON.stringify({ parent: docked.parentTag, inDock: docked.inDock, cards: docked.cardCount, dockAssistant: docked.dockAssistant, bodyAssistant: docked.bodyAssistant })}`)
    assert(docked.chipCount === 1 && docked.chips[0].kind === 'page' && docked.chips[0].name.includes('验收助手页')
      && docked.countText.includes('3') && docked.countText.includes('30'),
      `新入口默认应取当前页 3 个源块而非 2 个块选区：${JSON.stringify({ chips: docked.chips, count: docked.countText, selection: await page.evaluate(() => window.__qua.snapshot().blockSelectionCount) })}`)
    assert(await page.evaluate(() => window.__qua.snapshot().blockSelectionCount) === 2, '前置：块选区仍应为 2（与当前页 3 块区分）')
    assert(near(docked.card.top, docked.topbar.bottom) && near(docked.card.right, docked.vw) && docked.card.bottom <= docked.vh + 0.5
      && near(docked.card.left, docked.right.left) && near(docked.card.width, docked.right.width)
      && near(docked.app.width, docked.vw) && docked.columnCount === 3,
      `助手应占满右槽同一列（贴右缘、顶栏下、不另占第二列也不缩窄 #app）：${JSON.stringify({ card: docked.card, right: docked.right, app: docked.app, cols: docked.columnCount })}`)
    assert(docked.dockVisibility !== 'hidden' && docked.rightState === 'open' && docked.right.width > 0
      && docked.tabsDisplay === 'none' && docked.stackDisplay === 'none' && sameRight(docked),
      `助手显示时右槽共享面板只切换内容面（原 tab/卡片/开关偏好保留但不叠在下面）：${JSON.stringify({ right: docked.right, app: docked.app, state: docked.rightState, tabs: docked.tabsDisplay, stack: docked.stackDisplay })}`)
    assert(docked.toggle?.label === '收起助手' && docked.toggle.pressed === 'true' && docked.toggle.expanded === 'true'
      && docked.toggle.active === '1' && docked.expand?.visible && docked.expand.label === '展开助手'
      && docked.collapse?.visible && docked.collapse.label === '收起助手',
      `点开助手后顶栏开关应激活且面板标题栏应有展开/收起：${JSON.stringify({ toggle: docked.toggle, expand: docked.expand, collapse: docked.collapse })}`)
    assert(docked.toolbar.attachmentSlot && docked.toolbar.attachmentAdd && docked.toolbar.reasoningSlot
      && docked.toolbar.permissionSlot && docked.toolbar.permissionVisible && await card.locator('.batch-config-btn').isVisible(),
      `初始输入工具栏应接好附件/思考/权限槽与模型配置入口：${JSON.stringify({ toolbar: docked.toolbar, configBtn: await card.locator('.batch-config-btn').isVisible() })}`)

    const input = card.locator('textarea')
    const draft = '哪些镜头已经完成？'
    await input.fill(draft)
    assert(docked.hasConfigGuide === false && await card.locator('.batch-config-btn').isVisible(),
      '未配置时不应显示空态引导文案，但保留配置模型入口')
    assert(await card.locator('.batch-send').isDisabled(), '未配置时只有草稿也不应可发送')

    // 顶栏开关：点开后再点收起，再点开保留同一实例、材料与草稿
    await toggle.click()
    await waitHidden(true)
    const collapsed = await readLayout()
    assert(collapsed.hidden && !collapsed.cardVisible && near(collapsed.app.width, layoutBefore.app.width)
      && near(collapsed.editor.width, layoutBefore.editor.width) && near(collapsed.center.width, layoutBefore.center.width)
      && near(collapsed.right.width, layoutBefore.right.width) && collapsed.dockAssistant === '' && collapsed.bodyAssistant === ''
      && collapsed.toggle?.label === '助手' && collapsed.toggle.pressed === 'false' && collapsed.toggle.active === ''
      && collapsed.focusInEditor,
      `顶栏助手开关收起后应隐藏视图、右槽恢复原卡片并保持三列宽度与正文焦点：${JSON.stringify({ app: collapsed.app, toggle: collapsed.toggle, focus: collapsed.focusInEditor })}`)
    assert(collapsed.tabsDisplay !== 'none' && collapsed.stackDisplay !== 'none' && collapsed.stackVisible && sameRight(collapsed),
      `收起后原右槽应原样保留：${JSON.stringify({ tabs: collapsed.tabsDisplay, stack: collapsed.stackDisplay })}`)
    await toggle.click()
    await waitHidden(false)
    const reopened = await readLayout()
    assert(reopened.view === 'dock' && reopened.inDock && reopened.sameInstance && reopened.cardCount === 1
      && reopened.chipCount === 1 && reopened.chips[0].kind === 'page' && reopened.questionValue === draft,
      `再次点开应复用同一实例并保留当前页材料与草稿：${JSON.stringify({ view: reopened.view, same: reopened.sameInstance, chips: reopened.chips, draft: reopened.questionValue })}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore
      && await app.evaluate(() => globalThis.assistantCalls.length === 0 && globalThis.probeCalls === 0),
      '点开/收起/重开不应写块、产生撤销或发请求')

    // 宽屏拖动调宽、双击复位
    const dockResize = page.locator('#dock-right .dock-resize')
    const resizeBox = await dockResize.boundingBox()
    assert(resizeBox && resizeBox.width >= 4 && resizeBox.height > 200, `助手宽度应复用右槽左缘手柄：${JSON.stringify(resizeBox)}`)
    const startWidth = docked.card.width
    const rx = resizeBox.x + resizeBox.width / 2
    const ry = resizeBox.y + Math.min(200, resizeBox.height / 2)
    await page.mouse.move(rx, ry)
    await page.mouse.down()
    await page.mouse.move(rx - 120, ry, { steps: 8 })
    const during = await page.evaluate(() => ({
      resizing: document.body.dataset.dockResizing,
      cursor: getComputedStyle(document.body).cursor,
    }))
    await page.mouse.up()
    await page.waitForTimeout(120)
    const resized = await readLayout()
    assert(during.resizing === '1' && during.cursor === 'col-resize',
      `拖动右槽手柄期间应进入调宽态：${JSON.stringify({ during, startWidth })}`)
    assert(resized.toggle?.active === '1' && resized.sameInstance && near(resized.card.width, startWidth + 120, 2)
      && near(resized.app.width, resized.vw, 2) && near(resized.card.left, resized.vw - resized.card.width, 1)
      && resized.rightState === 'open' && near(resized.right.width, resized.card.width, 2)
      && resized.inDock && resized.tabsDisplay === 'none' && resized.stackDisplay === 'none' && sameRight(resized),
      `拖宽右槽后助手同列跟随、#app 仍为三列：${JSON.stringify({ card: resized.card, app: resized.app, right: resized.right })}`)
    const resetBox = await dockResize.boundingBox()
    await page.mouse.dblclick(resetBox.x + resetBox.width / 2, resetBox.y + Math.min(200, resetBox.height / 2))
    await page.waitForTimeout(120)
    const reset = await readLayout()
    assert(near(reset.card.width, 360, 2) && near(reset.app.width, reset.vw, 2) && reset.right.width > 0,
      `双击复位应回到右槽默认 360 宽：${JSON.stringify({ card: reset.card, app: reset.app })}`)
    await page.screenshot({ path: shot('e26-02-assistant-composer-wide-1440.png') })

    // 展开：同一会话在中心「助手」标签页呈现（主区域列、居中限宽 800），右槽恢复自己的卡片
    await card.locator('.batch-head-actions [aria-label="展开助手"]').click()
    await waitTab()
    await page.waitForTimeout(120)
    const expanded = await readLayout()
    assert(expanded.view === 'tab' && expanded.visibleCount === 1 && expanded.inCenter
      && expanded.dockHidden === true
      && expanded.dockAssistant === '' && expanded.bodyAssistant === 'tab' && expanded.activeTabTitle === '助手'
      && expanded.card.left >= expanded.center.left - 0.5 && expanded.card.right <= expanded.center.right + 0.5
      && near(expanded.card.top, expanded.head.bottom) && near(expanded.card.bottom, expanded.vh, 0.5)
      && expanded.body.width >= 778 && expanded.body.width <= 842 && expanded.composer.width >= 778 && expanded.composer.width <= 842
      && near(expanded.body.left + expanded.body.width / 2, (expanded.card.left + expanded.card.right) / 2)
      && near(expanded.composer.left + expanded.composer.width / 2, (expanded.card.left + expanded.card.right) / 2),
      `展开助手应在中心「助手」标签页、主区域列居中限宽约 800，侧面收起：${JSON.stringify({ card: expanded.card, center: expanded.center, head: expanded.head, body: expanded.body, composer: expanded.composer, tab: expanded.activeTabTitle, visible: expanded.visibleCount })}`)
    assert(expanded.tabsDisplay !== 'none' && expanded.stackDisplay !== 'none' && expanded.stackVisible && sameRight(expanded),
      `展开为标签页后右槽恢复原页签与卡片：${JSON.stringify({ tabs: expanded.tabsDisplay, stack: expanded.stackDisplay })}`)
    assert(expanded.back?.visible && expanded.back.label === '返回侧栏'
      && expanded.back.expanded === 'true' && expanded.collapse?.visible && expanded.collapse.label === '收起助手'
      && expanded.actions.includes('返回侧栏') && expanded.actions.includes('收起助手'),
      `标签页标题栏应同时显示返回侧栏与收起助手：${JSON.stringify({ actions: expanded.actions, back: expanded.back, collapse: expanded.collapse })}`)
    assert(expanded.chipCount === 1 && expanded.questionValue === draft && expanded.toolbar.permissionVisible,
      '展开后材料、草稿与工具栏应保留')
    await page.screenshot({ path: shot('e26-03-assistant-expanded-1440.png') })
    await tabCard.locator('textarea').focus()
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => Boolean(document.querySelector('#center-surface .ai-batch')?.contains(document.activeElement) && document.activeElement !== document.body))
      assert(inside, `展开时 Tab 不应进入被遮住的正文（第 ${i + 1} 次）`)
    }
    await tabCard.locator('.batch-head-actions [aria-label="返回侧栏"]').click()
    await waitDock()
    await page.waitForTimeout(120)
    const returned = await readLayout()
    assert(returned.view === 'dock' && returned.inDock && returned.sameInstance && returned.visibleCount === 1
      && near(returned.card.width, 360, 2)
      && near(returned.card.left, returned.vw - returned.card.width, 2) && near(returned.app.width, returned.vw, 2)
      && returned.activeTabTitle !== '助手' && returned.dockAssistant === '1'
      && returned.chipCount === 1 && returned.questionValue === draft && returned.toolbar.permissionVisible,
      `返回侧栏应关闭助手 tab 并回到右槽共享面板，保留草稿/材料：${JSON.stringify({ card: returned.card, app: returned.app, draft: returned.questionValue, tab: returned.activeTabTitle })}`)

    // Esc 分层：标签页→右槽侧面→收起；组字 Esc 忽略
    await card.locator('.batch-head-actions [aria-label="展开助手"]').click()
    await waitTab()
    await tabCard.locator('textarea').focus()
    await tabCard.locator('textarea').press('Escape')
    await waitDock()
    assert(await page.evaluate(() => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === false), '标签页态 Esc 只应返回右槽面板而不是收起')
    await input.focus()
    await input.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 })
    assert(await card.evaluate((el) => !el.hidden && el.dataset.view === 'dock'), '组字时 Esc 不应收起助手')
    await input.press('Escape')
    await waitHidden(true)
    const escCollapsed = await readLayout()
    assert(near(escCollapsed.app.width, layoutBefore.app.width) && escCollapsed.focusInEditor
      && escCollapsed.toggle?.label === '助手' && sameRight(escCollapsed),
      `侧栏 Esc 应收起并还原工作区、还焦点正文：${JSON.stringify({ app: escCollapsed.app, toggle: escCollapsed.toggle })}`)
    await toggle.click()
    await waitHidden(false)
    const beforeConfig = await readLayout()
    assert(beforeConfig.sameInstance && beforeConfig.chipCount === 1 && beforeConfig.questionValue === draft
      && await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore,
      'Esc 收起再点开应保留同实例/材料/草稿且零写')
    await page.screenshot({ path: shot('e26-01b-assistant-docked-1440.png') })

    // 标签页与右槽侧面独立：右键/命令开中心 tab 时左右可同时显示同一会话，顶栏按钮只切侧面
    await toggle.click({ button: 'right' })
    await page.locator('.layer-item').filter({ hasText: '在标签页打开助手' }).click()
    await waitTab()
    await page.waitForTimeout(120)
    const both = await page.evaluate(() => {
      const dockEl = document.querySelector('.ai-batch[data-view="dock"]')
      const tabEl = document.querySelector('#center-surface .ai-batch')
      return {
        dockVisible: Boolean(dockEl && !dockEl.hidden),
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        dockValue: dockEl?.querySelector('textarea')?.value ?? '',
        tabValue: tabEl?.querySelector('textarea')?.value ?? '',
        dockChips: dockEl?.querySelectorAll('.batch-materials .batch-chip').length ?? 0,
        tabChips: tabEl?.querySelectorAll('.batch-materials .batch-chip').length ?? 0,
        tabTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        body: document.body.dataset.assistant ?? '',
      }
    })
    assert(both.dockVisible && both.tabVisible && both.dockValue === draft && both.tabValue === draft
      && both.dockChips === 1 && both.tabChips === 1 && both.tabTitle === '助手' && both.body === 'tab',
      `右键在标签页打开助手时右槽侧面不被关掉，两处共享同一会话材料与草稿：${JSON.stringify(both)}`)
    // 右上角助手按钮只控侧面：收起/展开都不关闭中心助手标签页
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === true)
    await page.waitForTimeout(100)
    const sideCollapsed = await page.evaluate(() => {
      const dockEl = document.querySelector('.ai-batch[data-view="dock"]')
      const tabEl = document.querySelector('#center-surface .ai-batch')
      const toggleEl = document.querySelector('#center-head [data-assistant-toggle]')
      return {
        dockHidden: dockEl?.hidden ?? false,
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        tabTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        tabValue: tabEl?.querySelector('textarea')?.value ?? '',
        toggleLabel: toggleEl?.getAttribute('aria-label') ?? '',
        toggleActive: toggleEl?.dataset.active ?? '',
        tabsDisplay: getComputedStyle(document.querySelector('#dock-right .dock-tabs')).display,
        stackDisplay: getComputedStyle(document.querySelector('#dock-right .dock-stack')).display,
      }
    })
    assert(sideCollapsed.dockHidden && sideCollapsed.tabVisible && sideCollapsed.tabTitle === '助手'
      && sideCollapsed.tabValue === draft && sideCollapsed.toggleLabel === '助手' && sideCollapsed.toggleActive === ''
      && sideCollapsed.tabsDisplay !== 'none' && sideCollapsed.stackDisplay !== 'none',
      `右上角按钮收起只影响右槽侧面，中心助手标签页保持打开：${JSON.stringify(sideCollapsed)}`)
    await toggle.click()
    await waitDock()
    await page.waitForTimeout(100)
    const sideReopened = await page.evaluate(() => {
      const dockEl = document.querySelector('.ai-batch[data-view="dock"]')
      const tabEl = document.querySelector('#center-surface .ai-batch')
      const toggleEl = document.querySelector('#center-head [data-assistant-toggle]')
      return {
        dockVisible: Boolean(dockEl && !dockEl.hidden),
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        dockSame: dockEl === window.__e26Card,
        dockValue: dockEl?.querySelector('textarea')?.value ?? '',
        tabTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        toggleLabel: toggleEl?.getAttribute('aria-label') ?? '',
        toggleActive: toggleEl?.dataset.active ?? '',
      }
    })
    assert(sideReopened.dockVisible && sideReopened.tabVisible && sideReopened.dockSame
      && sideReopened.dockValue === draft && sideReopened.tabTitle === '助手'
      && sideReopened.toggleLabel === '收起助手' && sideReopened.toggleActive === '1',
      `右上角按钮展开右槽侧面时中心助手标签页仍保持打开且恢复同一会话：${JSON.stringify(sideReopened)}`)
    // 关闭中心助手 tab 不影响右槽侧面；再从侧面收起后可用命令只开标签页
    const e26ActiveTab = await page.evaluate(() => document.querySelector('#center-tabs .center-tab[data-active="1"]')?.dataset.tabId ?? '')
    assert(e26ActiveTab !== '', '前置：应能取到当前激活页签 id')
    await page.evaluate((tabId) => window.__qua.invoke('core.tab/close', { tabId }), e26ActiveTab)
    await page.waitForFunction(() => {
      const title = document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? ''
      return title !== '助手' && document.querySelector('#center-surface .ai-batch') === null
    })
    const closedTab = await readLayout()
    assert(closedTab.dockVisible && closedTab.view === 'dock' && closedTab.sameInstance
      && closedTab.chipCount === 1 && closedTab.questionValue === draft && closedTab.activeTabTitle !== '助手'
      && closedTab.toggle?.active === '1',
      `关闭助手标签页只移除中心视图，右槽侧面与同一会话原样保留：${JSON.stringify({ dockVisible: closedTab.dockVisible, view: closedTab.view, chips: closedTab.chipCount, draft: closedTab.questionValue, tab: closedTab.activeTabTitle })}`)
    await toggle.click()
    await waitHidden(true)
    assert(await page.evaluate(() => Boolean(window.__e26Card && window.__e26Card === document.querySelector('.ai-batch[data-view="dock"]') && window.__e26Card.querySelector('textarea')?.value === '哪些镜头已经完成？')),
      '收起右槽侧面不得销毁同一会话或清空草稿')
    await page.evaluate(() => window.__qua.invoke('core.ai/batch-tab', {}))
    await waitTab()
    const cmdTab = await readLayout()
    assert(cmdTab.view === 'tab' && cmdTab.inCenter && cmdTab.visibleCount === 1 && cmdTab.dockHidden
      && cmdTab.activeTabTitle === '助手' && cmdTab.questionValue === draft && cmdTab.chipCount === 1,
      `侧面隐藏时命令 core.ai/batch-tab 只打开中心助手标签页并恢复同一会话：${JSON.stringify({ view: cmdTab.view, tab: cmdTab.activeTabTitle, visible: cmdTab.visibleCount, value: cmdTab.questionValue })}`)
    await page.locator('#center-tab-add').click()
    await page.waitForFunction(() => {
      const tabEl = document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')
      return tabEl && tabEl.textContent !== '助手' && document.querySelector('#center-surface .ai-batch') === null
    })
    const switchedAway = await readLayout()
    assert(switchedAway.visibleCount === 0 && switchedAway.bodyAssistant === '' && switchedAway.dockAssistant === ''
      && switchedAway.activeTabTitle !== '助手',
      `切到别的标签页时中心助手视图收回且不在正文/右槽浮出：${JSON.stringify({ visible: switchedAway.visibleCount, body: switchedAway.bodyAssistant, tab: switchedAway.activeTabTitle })}`)
    await page.getByRole('tab', { name: '助手', exact: true }).click()
    await waitTab()
    const switchedBack = await readLayout()
    assert(switchedBack.view === 'tab' && switchedBack.inCenter
      && switchedBack.questionValue === draft && switchedBack.chipCount >= 1,
      `切回助手标签页应恢复同一会话与草稿：${JSON.stringify({ view: switchedBack.view, draft: switchedBack.questionValue, chips: switchedBack.chipCount })}`)
    await tabCard.locator('.batch-head-actions [aria-label="返回侧栏"]').click()
    await waitDock()
    await page.waitForTimeout(120)
    const backToDock = await readLayout()
    assert(backToDock.view === 'dock' && backToDock.inDock && backToDock.visibleCount === 1 && backToDock.toggle?.active === '1'
      && backToDock.questionValue === draft,
      `从标签页返回应关闭助手 tab 并回到右槽共享面板：${JSON.stringify({ view: backToDock.view, inDock: backToDock.inDock, visible: backToDock.visibleCount })}`)

    // 配置模型：设置页填写，点顶栏开关回到草稿；工具栏槽接线保留
    assert(await card.locator('.batch-send').isDisabled(), '配置前草稿不可发送')
    await card.locator('.batch-config-btn').click()
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-settings-tab="ai"][data-on="1"]').waitFor()
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-field="baseUrl"]').fill('https://model.example.test')
    await page.locator('[data-ai-field="name"]').fill('示例服务')
    await page.locator('[data-ai-field="defaultModel"]').fill('qa-model')
    await page.locator('[data-ai-field="defaultModel"]').press('Enter')
    await page.locator('[data-ai-provider] .ai-provider-sub').filter({ hasText: 'qa-model' }).waitFor()
    await page.waitForTimeout(200)
    await page.screenshot({ path: shot('e26-01-settings-ai-wide.png') })
    await toggle.click()
    await waitHidden(false)
    await page.waitForTimeout(150)
    const configured = await readLayout()
    assert(configured.sameInstance && configured.questionValue === draft && configured.chipCount === 1
      && configured.chips[0].kind === 'page' && configured.recipientHidden === false
      && configured.recipientText.includes('qa-model') && configured.recipientText.includes('model.example.test')
      && configured.modelName === 'qa-model' && configured.hasConfigGuide === false && await card.locator('.batch-send').isEnabled(),
      `从设置点顶栏开关返回后应保留草稿与原材料并刷新接收方/模型：${JSON.stringify({ draft: configured.questionValue, chips: configured.chips, recipient: configured.recipientText, model: configured.modelName, sendDisabled: configured.sendDisabled })}`)
    assert(configured.toolbar.attachmentSlot && configured.toolbar.attachmentAdd && configured.toolbar.reasoningVisible
      && configured.toolbar.permissionSlot && configured.toolbar.permissionVisible && configured.toolbar.modelVisible
      && JSON.stringify(configured.toolbar.reasoningOptions) === JSON.stringify(['', 'low', 'medium', 'high']),
      `配置后输入工具栏应保留附件/模型/思考/权限接线：${JSON.stringify(configured.toolbar)}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore,
      '配置过程不应写块')

    // 模型菜单键盘打开/关闭、推理参数选择及输入后不丢
    const modelBtn = card.locator('.batch-model')
    await modelBtn.focus()
    await page.keyboard.press('ArrowDown')
    await card.locator('.batch-model-menu').waitFor({ state: 'visible' })
    const modelMenu = await page.evaluate(() => {
      const menu = document.querySelector('.batch-model-menu')
      return {
        hidden: menu?.hidden, active: menu?.getAttribute('aria-activedescendant') ?? '',
        focused: document.activeElement === menu,
        options: [...(menu?.querySelectorAll('.batch-model-option') ?? [])].map((o) => ({
          name: o.querySelector('.batch-model-option-name')?.textContent ?? '',
          selected: o.getAttribute('aria-selected'), active: o.dataset.active ?? '',
        })),
      }
    })
    assert(modelMenu.hidden === false && modelMenu.focused && modelMenu.options.length === 1
      && modelMenu.options[0].name === 'qa-model' && modelMenu.options[0].selected === 'true'
      && modelMenu.active.includes('-option-0'),
      `键盘打开模型菜单应显示已选模型：${JSON.stringify(modelMenu)}`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.batch-model-menu')?.hidden === true)
    assert(await page.evaluate(() => document.activeElement === document.querySelector('.batch-model')), '键盘选中模型后焦点应回模型按钮')
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(() => document.querySelector('.batch-model-menu')?.hidden === false)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('.batch-model-menu')?.hidden === true)
    assert(await card.evaluate((el) => !el.hidden), 'Esc 关闭模型菜单不应收起助手')
    const reasonSelect = card.locator('.assistant-reasoning-select')
    await reasonSelect.selectOption('high')
    assert(await reasonSelect.inputValue() === 'high', '应可选思考档位 high')
    await input.focus()
    await input.press('End')
    await page.keyboard.type(' ')
    await page.keyboard.press('Backspace')
    assert(await card.locator('textarea').inputValue() === draft, '测试输入后草稿应仍为原问题')
    assert(await reasonSelect.inputValue() === 'high' && await reasonSelect.isVisible(), '输入刷新后思考档位不应丢失')
    assert(configured.toolbar.attachmentAdd && await card.locator('.assistant-attachment-add').isVisible()
      && await card.locator('.assistant-permission-trigger').isVisible(), '输入刷新后附件/权限入口不应丢失')

    await input.press('Enter')
    await card.locator('.batch-msg-answer').waitFor()
    await card.locator('.batch-cite').first().waitFor()
    assert(await input.inputValue() === '', '收到回答后输入框应清空')
    const calls = await app.evaluate(() => globalThis.assistantCalls)
    assert(calls.length === 1, `普通问题应只发一次受控请求：${JSON.stringify(calls)}`)
    assert(calls[0].question === draft, `模型收到的应是我们输入的问题：${JSON.stringify(calls[0])}`)
    assert(calls[0].sourceCount === 3 && calls[0].texts.some((t) => t.includes('镜头一 远景'))
      && calls[0].texts.some((t) => t.includes('镜头二 特写')) && calls[0].texts.some((t) => t.includes('镜头三 中景'))
      && calls[0].hasPrevious === false,
      `当前页问答应带 3 个页面源块且无上轮：${JSON.stringify(calls[0])}`)
    assert(calls[0].baseUrl === 'https://model.example.test' && calls[0].model === 'qa-model' && calls[0].reasoning === 'high',
      `请求应走刚配置的站点/模型并带所选推理参数：${JSON.stringify(calls[0])}`)
    assert(await app.evaluate(() => globalThis.probeCalls === 0), '不应触发任何真实模型探测')
    const answerText = await card.locator('.batch-answer-text').innerText()
    assert(answerText.includes('第一条镜头是远景') && answerText.includes('待拍摄'), `回答应显示：${answerText}`)
    const cites = card.locator('.batch-cite')
    assert(await cites.count() === 2, `应显示 2 条引文，实际 ${await cites.count()}`)
    const citeTexts = await cites.allTextContents()
    assert(citeTexts.some((t) => t.includes('远景')) && citeTexts.some((t) => t.includes('待拍摄')), `引文不对：${JSON.stringify(citeTexts)}`)
    assert(await card.locator('.assistant-reasoning-select').inputValue() === 'high', '回答后思考档位仍应保留')
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '普通问答不能写入块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '普通问答不能产生撤销记录')
    await page.screenshot({ path: shot('e26-04-assistant-answer-wide-1440.png') })

    // 引用定位：打开原笔记、保留停靠助手、不写块
    await cites.filter({ hasText: '待拍摄' }).click()
    await page.waitForFunction((id) => window.__qua.snapshot().activeId === id, sample.ids[1])
    await page.locator(`#editor .blk[data-block-id="${sample.ids[1]}"]`).first().waitFor()
    await page.waitForTimeout(150)
    const locatedWide = await readLayout(sample.ids[1])
    assert(locatedWide.cardVisible && locatedWide.view === 'dock' && locatedWide.answers === 1 && locatedWide.cites === 2
      && locatedWide.editor.width > 0 && blockOnScreen(locatedWide),
      `宽屏停靠定位应让原笔记可见并保留问答：${JSON.stringify({ view: locatedWide.view, editor: locatedWide.editor, block: locatedWide.block, answers: locatedWide.answers })}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '定位引文不能写入块')
    // 回到整页以验证从编辑区真实拖入
    await page.evaluate((pageId) => window.__qua.invoke('core.page/open', { pageId }), sample.pageId)
    await page.waitForTimeout(250)
    assert((await readLayout()).editor.width > 0, '打开当前页后正文应可见以进行拖入测试')

    // 真实拖入：单块、多选块；只收引用材料、不移动源块、不进撤销
    const handle = page.locator(`#editor .blk[data-block-id="${sample.ids[2]}"] .marker.handle`).first()
    await handle.waitFor()
    assert(await handle.isVisible(), '单块拖拽手柄应可见')
    await handle.dragTo(card.locator('.batch-composer'), { targetPosition: { x: 80, y: 70 } })
    await page.waitForTimeout(300)
    const afterSingle = await readLayout()
    assert(afterSingle.chipCount === 1 && afterSingle.chips[0].kind === 'block' && afterSingle.chips[0].name.includes('镜头三')
      && afterSingle.countText.includes('1') && afterSingle.questionValue === '',
      `拖入单块应把材料切为该源块且不写 id 文本到输入框：${JSON.stringify({ chips: afterSingle.chips, count: afterSingle.countText, value: afterSingle.questionValue })}`)
    assert(JSON.stringify(await page.evaluate(() => window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore,
      '拖入单块不能移动/改写源块或产生撤销')
    await page.evaluate(({ ids }) => {
      const ed = window.__qua.__editor
      ed.bsel.selectIds([ids[0], ids[1]], ids[0])
    }, sample)
    await page.waitForTimeout(200)
    const sheets = page.locator('#editor .blocksel-sheet')
    assert(await sheets.count() === 2, `前置：块多选应显示两片拖拽面：${await sheets.count()}`)
    await sheets.first().dragTo(card.locator('.batch-composer'), { targetPosition: { x: 90, y: 80 } })
    await page.waitForTimeout(300)
    const afterMulti = await readLayout()
    assert(afterMulti.chipCount === 3 && afterMulti.chips.every((c) => c.kind === 'block')
      && afterMulti.chips.some((c) => c.name.includes('镜头一')) && afterMulti.chips.some((c) => c.name.includes('镜头二'))
      && afterMulti.chips.some((c) => c.name.includes('镜头三')) && afterMulti.countText.includes('3')
      && afterMulti.questionValue === '',
      `拖入多选整组应按组追加材料且不插入文本：${JSON.stringify({ chips: afterMulti.chips, count: afterMulti.countText, value: afterMulti.questionValue })}`)
    assert(JSON.stringify(await page.evaluate(() => window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore,
      '拖入多选块不能移动/改写源块或产生撤销')
    assert(afterMulti.toolbar.attachmentAdd && afterMulti.toolbar.reasoningVisible && afterMulti.toolbar.permissionVisible
      && afterMulti.toolbar.reasoningValue === 'high',
      `拖入材料后工具栏槽与思考选择不应丢失：${JSON.stringify(afterMulti.toolbar)}`)

    // 材料 chip 移除
    await card.locator('.batch-materials .batch-chip .batch-remove').first().click()
    await page.waitForTimeout(120)
    const afterRemove = await readLayout()
    assert(afterRemove.chipCount === 2 && afterRemove.countText.includes('2') && afterRemove.toolbar.permissionVisible,
      `材料 chip 移除应减少纳入数且不丢工具栏：${JSON.stringify({ chips: afterRemove.chips, count: afterRemove.countText })}`)

    // @ 找页/块，键盘选择；Esc 只关候选；# 找标签；明确挂标签只补全标签名
    await input.fill('@验收')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const atPage = await page.evaluate(() => {
      const popup = document.querySelector('.assistant-completion')
      const r = popup.getBoundingClientRect()
      return {
        items: [...popup.querySelectorAll('.assistant-completion-item')].map((it) => it.querySelector('.assistant-completion-label')?.textContent ?? ''),
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        vw: innerWidth, vh: innerHeight,
      }
    })
    assert(atPage.items.some((t) => t.includes('验收助手页')) && atPage.rect.left >= -0.5 && atPage.rect.right <= atPage.vw + 0.5
      && atPage.rect.top >= 0 && atPage.rect.bottom <= atPage.vh + 0.5,
      `@ 应列出当前页且候选浮层在视口内：${JSON.stringify(atPage)}`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('.assistant-completion')?.hidden === true)
    assert(await card.locator('textarea').inputValue() === '@验收' && await card.evaluate((el) => !el.hidden),
      'Esc 只应关闭候选而不是收起助手或清空输入')
    // 再次打开候选并回车选页：清空触发串并把当前页 3 个源块并入
    await input.fill('')
    await input.focus()
    await page.keyboard.type('@验收')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const atPageAgain = await page.evaluate(() => [...document.querySelectorAll('.assistant-completion-item')].map((it) => it.querySelector('.assistant-completion-label')?.textContent ?? ''))
    assert(atPageAgain.some((t) => t === '验收助手页'), `@ 选页候选应含当前页：${JSON.stringify(atPageAgain)}`)
    await page.locator('.assistant-completion-item').filter({ has: page.locator('.assistant-completion-label', { hasText: '验收助手页' }) }).first().click()
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return !p || p.hidden
    })
    assert(await card.locator('textarea').inputValue() === '', '@ 选页后应移除触发串')
    const afterAtPage = await readLayout()
    assert(afterAtPage.chips.some((c) => c.name.includes('镜头三')) && afterAtPage.countText.includes('3'),
      `@ 选页应纳入当前页 3 个源块：${JSON.stringify(afterAtPage.chips)}`)
    await input.fill('')
    await page.mouse.move(5, 5)
    await input.focus()
    await page.keyboard.type('@镜头三')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const atBlock = await page.evaluate(() => [...document.querySelectorAll('.assistant-completion-item')].map((it) => it.querySelector('.assistant-completion-label')?.textContent ?? ''))
    assert(atBlock.some((t) => t.includes('镜头三')), `@ 应能找到块：${JSON.stringify(atBlock)}`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return !p || p.hidden
    })
    assert(await card.locator('textarea').inputValue() === '', '@ 选块后应移除触发串')
    await page.waitForTimeout(120)
    const afterAtBlock = await readLayout()
    assert(afterAtBlock.chips.some((c) => c.name.includes('镜头三')) && afterAtBlock.countText.includes('3'),
      `@ 选块应并入材料：${JSON.stringify(afterAtBlock.chips)}`)

    // 清空材料后验证 # 标签材料与明确挂标签补全
    while (await card.locator('.batch-materials .batch-chip .batch-remove').count() > 0) {
      await card.locator('.batch-materials .batch-chip .batch-remove').first().click()
      await page.waitForTimeout(80)
    }
    const emptyMaterial = await readLayout()
    assert(emptyMaterial.chipCount === 0 && emptyMaterial.countText === '' && emptyMaterial.emptyText === '' && emptyMaterial.sendDisabled,
      `移除全部材料后不显示空态提示/计数占位且不可发送：${JSON.stringify({ count: emptyMaterial.chipCount, countText: emptyMaterial.countText, empty: emptyMaterial.emptyText, sendDisabled: emptyMaterial.sendDisabled })}`)
    await input.fill('')
    await input.focus()
    await page.keyboard.type('#验收')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const hashItems = await page.evaluate(() => [...document.querySelectorAll('.assistant-completion-item')].map((it) => it.querySelector('.assistant-completion-label')?.textContent ?? ''))
    assert(hashItems.some((t) => t.includes('#验收镜头')), `# 应只列已有标签：${JSON.stringify(hashItems)}`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return !p || p.hidden
    })
    await page.waitForTimeout(120)
    const tagMaterial = await readLayout()
    assert(tagMaterial.chipCount === 2 && tagMaterial.chips.some((c) => c.name.includes('镜头一'))
      && tagMaterial.chips.some((c) => c.name.includes('镜头二')) && tagMaterial.countText.includes('2')
      && tagMaterial.questionValue === '',
      `# 选标签应纳入标签成员块：${JSON.stringify({ chips: tagMaterial.chips, count: tagMaterial.countText, value: tagMaterial.questionValue })}`)
    await input.fill('挂 #验收')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const batchTagItems = await page.evaluate(() => [...document.querySelectorAll('.assistant-completion-item')].map((it) => it.querySelector('.assistant-completion-label')?.textContent ?? ''))
    assert(batchTagItems.some((t) => t.includes('#验收镜头')), `批改语境 # 应补全标签名：${JSON.stringify(batchTagItems)}`)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.assistant-completion')?.hidden === true)
    const batchTagText = await card.locator('textarea').inputValue()
    assert(batchTagText === '挂 #验收镜头', `明确挂标签应原地补全为 #验收镜头：${batchTagText}`)
    assert((await readLayout()).chipCount === 2, '补全标签名不应改变材料')
    assert(await app.evaluate(() => globalThis.assistantCalls.length === 1 && globalThis.probeCalls === 0), '材料/补全交互不应发模型请求')
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '材料/补全交互不应写块或产生撤销')

    // 340 窄屏：占满、无横溢、控件可命中、键盘 Tab/Esc/开关、候选不出界；截图输入框
    const draftNarrow = '窄屏继续提问'
    await input.fill(draftNarrow)
    await page.setViewportSize({ width: 340, height: 540 })
    await page.waitForTimeout(250)
    await page.locator('.batch-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(80)
    const narrow = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const r = cardEl.getBoundingClientRect()
      const topbar = document.querySelector('#topbar').getBoundingClientRect()
      const visible = (el) => {
        const s = getComputedStyle(el)
        const b = el.getBoundingClientRect()
        return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0 && el.getClientRects().length > 0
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
        return { label, ok: inView && Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))), inView, hitDesc: hit ? (hit.id || hit.tagName + '.' + (typeof hit.className === 'string' ? hit.className : '')) : '', rect: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } }
      }
      const controls = [...cardEl.querySelectorAll('button, select, textarea, input')].filter(visible)
      const allControls = controls.map((el) => {
        const b = bx(el)
        const cx = b.left + b.width / 2
        const cy = b.top + b.height / 2
        const hit = document.elementFromPoint(cx, cy)
        return {
          label: el.getAttribute('aria-label') || (typeof el.className === 'string' ? el.className : el.tagName) || el.tagName,
          inView: b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5,
          hit: Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))),
          rect: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
        }
      })
      const hits = [
        hitCheck('textarea', cardEl.querySelector('textarea')),
        hitCheck('send', cardEl.querySelector('.batch-send')),
        hitCheck('model', cardEl.querySelector('.batch-model')),
        hitCheck('reasoning', cardEl.querySelector('.assistant-reasoning-select')),
        hitCheck('permission', cardEl.querySelector('.assistant-permission-trigger')),
        hitCheck('attachment', cardEl.querySelector('.assistant-attachment-add')),
        hitCheck('new-chat', cardEl.querySelector('.batch-head-actions [aria-label="新对话"]')),
        hitCheck('settings', cardEl.querySelector('.batch-head-actions [aria-label="设置"]')),
        hitCheck('expand', cardEl.querySelector('.batch-head-actions [aria-label="展开助手"]')),
        hitCheck('collapse', cardEl.querySelector('.batch-head-actions [aria-label="收起助手"]')),
        ...['.batch-materials .batch-chip-name', '.batch-materials .batch-chip .batch-remove'].flatMap((sel) =>
          [...cardEl.querySelectorAll(sel)].map((el, i) => hitCheck(`${sel}-${i}`, el))),
      ]
      const bodyRect = bx(cardEl.querySelector('.batch-body'))
      const composerRect = bx(cardEl.querySelector('.batch-composer'))
      return {
        vw: innerWidth, vh: innerHeight,
        card: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width },
        topbarBottom: topbar.bottom,
        scroll: {
          doc: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
          card: cardEl.scrollWidth, cardClient: cardEl.clientWidth,
          composer: cardEl.querySelector('.batch-composer').scrollWidth,
          composerClient: cardEl.querySelector('.batch-composer').clientWidth,
        },
        badX, hits, allControls,
        body: { left: bodyRect.left, right: bodyRect.right, top: bodyRect.top, bottom: bodyRect.bottom },
        composer: { left: composerRect.left, right: composerRect.right, top: composerRect.top, bottom: composerRect.bottom, width: composerRect.width },
        value: cardEl.querySelector('.batch-question')?.value ?? '',
      }
    })
    assert(narrow.scroll.doc <= narrow.vw + 0.5 && narrow.scroll.body <= narrow.vw + 0.5,
      `340 窄窗不应出现文档/body 横向滚动：${JSON.stringify(narrow.scroll)}`)
    assert(narrow.scroll.card <= narrow.scroll.cardClient + 0.5 && narrow.scroll.composer <= narrow.scroll.composerClient + 0.5,
      `340 窄窗助手与输入区内部不应横溢：${JSON.stringify(narrow.scroll)}`)
    assert(Math.abs(narrow.card.left) < 0.5 && Math.abs(narrow.card.right - narrow.vw) < 0.5 && narrow.card.width >= narrow.vw - 0.5
      && narrow.card.top >= narrow.topbarBottom - 0.5 && narrow.card.bottom <= narrow.vh + 0.5,
      `340 窄窗助手应占满宽度且不遮顶栏：${JSON.stringify(narrow.card)}`)
    assert(narrow.badX.length === 0, `340 窄窗助手内存在越界元素：${JSON.stringify(narrow.badX.slice(0, 8))}`)
    const badHits = narrow.hits.filter((h) => !h.ok)
    assert(badHits.length === 0, `340 窄窗关键输入/工具/材料操作不可触及：${JSON.stringify(badHits)}`)
    const badControls = narrow.allControls.filter((c) => !c.inView || !c.hit)
    assert(badControls.length === 0, `340 窄窗有控件出视口或不可命中：${JSON.stringify(badControls)}`)
    assert(narrow.value === draftNarrow, '窄屏切换后输入框草稿应保留')
    await page.screenshot({ path: shot('e26-05-assistant-composer-narrow-340.png') })

    // 窄屏候选浮层不出界，Esc 只关候选
    await input.fill('')
    await input.focus()
    await page.keyboard.type('@验收')
    await page.waitForFunction(() => {
      const p = document.querySelector('.assistant-completion')
      return Boolean(p && !p.hidden && p.querySelectorAll('.assistant-completion-item').length > 0)
    })
    const narrowPopup = await page.evaluate(() => {
      const p = document.querySelector('.assistant-completion')
      const r = p.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight }
    })
    assert(narrowPopup.left >= -0.5 && narrowPopup.right <= narrowPopup.vw + 0.5 && narrowPopup.top >= 0 && narrowPopup.bottom <= narrowPopup.vh + 0.5,
      `340 窄窗候选浮层不应越界：${JSON.stringify(narrowPopup)}`)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('.assistant-completion')?.hidden === true)
    assert(await card.evaluate((el) => !el.hidden && el.dataset.view === 'dock'), '窄屏 Esc 应只关候选不收起助手')
    await input.fill(draftNarrow)
    await input.focus()
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => Boolean(document.querySelector('.ai-batch')?.contains(document.activeElement) && document.activeElement !== document.body))
      assert(inside, `340 窄屏 Tab 不得离开助手（第 ${i + 1} 次）`)
    }
    await input.focus()
    await input.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 })
    assert(await card.evaluate((el) => !el.hidden), '340 窄屏组字 Esc 不应收起助手')
    await input.press('Escape')
    await waitHidden(true)
    const narrowClosed = await readLayout()
    assert(narrowClosed.focusInEditor && narrowClosed.toggle?.label === '助手' && narrowClosed.dockAssistant === '',
      `340 窄屏 Esc 收起应还焦点正文并复位开关：${JSON.stringify({ focus: narrowClosed.focusInEditor, toggle: narrowClosed.toggle, dock: narrowClosed.dockAssistant })}`)
    await page.evaluate(() => document.querySelector('#center-head [data-assistant-toggle]')?.focus())
    await page.keyboard.press('Enter')
    await waitHidden(false)
    const keyboardOpen = await readLayout()
    assert(keyboardOpen.view === 'dock' && keyboardOpen.focusInCard && keyboardOpen.questionValue === draftNarrow
      && keyboardOpen.chipCount === 2 && keyboardOpen.answers === 1 && keyboardOpen.cites === 2
      && keyboardOpen.toolbar.permissionVisible && keyboardOpen.toolbar.reasoningVisible && keyboardOpen.toolbar.attachmentAdd,
      `340 窄屏键盘 Enter 应重新聚焦可操作输入并保留草稿/材料/问答/工具栏：${JSON.stringify({ view: keyboardOpen.view, focus: keyboardOpen.focusInCard, value: keyboardOpen.questionValue, chips: keyboardOpen.chipCount, answers: keyboardOpen.answers, toolbar: keyboardOpen.toolbar })}`)
    assert(await app.evaluate(() => globalThis.assistantCalls.length === 1 && globalThis.probeCalls === 0), '全流程只允许一次受控问答且不得触发真实探测')
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore
      && await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '全流程助手交互不得写块或产生撤销')
    assert(!errors.length, errors.join(' | '))
    return `新入口点开→收起→再点开同实例、默认当前页 3 块（块选区仅 2）、右槽共享面板同列不缩 #app 且原 tab/卡片/开关保留；右槽手柄拖动加宽后双击复位 360、展开为中心「助手」标签页居中 800 且双出口/Tab 限定、Esc 分层与组字忽略；右槽/草稿/材料/问答/引文保留且零写；模型 qa-model 配置返回、键盘菜单、思考 high 进真实 IPC、定位出处回笔记；单/多选真实拖入不移动源块、chip 移除、@页/块与#标签候选、补全标签名；340 窄屏占满无横溢、全部控件可命中、候选不出界、键盘重开；截图：${shotDir}`
  } finally {
    await app.close().catch(() => {})
  }
})



await check('T551 助手空态提示清理、标签页与右槽独立、配置模型复用设置标签页不替换助手', async () => {
  const { app, page, errors } = await launch('assistant-tabs-hints')
  try {
    page.setDefaultTimeout(10000)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const toggle = page.locator('#center-head [data-assistant-toggle]')
    const dockCard = page.locator('.ai-batch[data-view="dock"]')
    const tabCard = page.locator('#center-surface .ai-batch')
    const readTabs = () => page.evaluate(() => ({
      tabs: [...document.querySelectorAll('#center-tabs .center-tab')].map((el) => ({
        id: el.dataset.tabId ?? '',
        title: el.querySelector('.center-tab-title')?.textContent ?? '',
        active: el.dataset.active === '1',
      })),
      activeTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
      surface: document.getElementById('center-surface')?.dataset.face ?? '',
    }))
    const waitTab = () => page.waitForFunction(() => {
      const el = document.querySelector('#center-surface .ai-batch')
      return Boolean(el && !el.hidden && el.dataset.view === 'tab')
    })
    const closeActiveTab = async () => {
      const active = (await readTabs()).tabs.find((t) => t.active)
      assert(active && active.id, `前置：应有激活页签可关闭：${JSON.stringify(await readTabs())}`)
      await page.evaluate((tabId) => window.__qua.invoke('core.tab/close', { tabId }), active.id)
    }

    await page.evaluate(() => window.__qua.invoke('core.page/create', { name: 'T551 验收页' }))
    await page.waitForTimeout(200)
    await toggle.click()
    await dockCard.waitFor()
    await page.waitForTimeout(120)
    const dockInstance = await page.evaluateHandle(() => document.querySelector('.ai-batch[data-view="dock"]'))

    // 1) 0 材料与未配置模型：不显示空态提示/计数占位，配置入口仍可达
    while (await dockCard.locator('.batch-materials .batch-chip .batch-remove').count() > 0) {
      await dockCard.locator('.batch-materials .batch-chip .batch-remove').first().click()
      await page.waitForTimeout(80)
    }
    const empty = await dockCard.evaluate((el) => {
      const visible = (node) => Boolean(node && getComputedStyle(node).display !== 'none' && !node.hidden)
      const configs = [...el.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? '').includes('配置模型') || (b.textContent ?? '').includes('配置模型'))
      return {
        chips: el.querySelectorAll('.batch-materials .batch-chip').length,
        materialEmpty: el.querySelectorAll('.batch-material-empty').length,
        materialCount: el.querySelectorAll('.batch-material-count').length,
        materialsVisible: visible(el.querySelector('.batch-materials')),
        configGuide: el.querySelectorAll('.batch-config-guide').length,
        text: el.textContent ?? '',
        configButtons: configs.filter(visible).map((b) => b.getAttribute('aria-label') || b.textContent || ''),
        textarea: Boolean(el.querySelector('textarea')),
        sendDisabled: Boolean(el.querySelector('.batch-send')?.disabled),
      }
    })
    assert(empty.chips === 0 && empty.materialEmpty === 0 && empty.materialCount === 0 && !empty.materialsVisible
      && empty.configGuide === 0 && empty.textarea && empty.sendDisabled,
      `0 材料时不应显示材料空态/计数占位或空态引导：${JSON.stringify(empty)}`)
    assert(!empty.text.includes('还没有材料') && !empty.text.includes('已纳入 0/30') && !empty.text.includes('还没有模型配置'),
      `助手界面不得出现被删除的空态提示文案：${JSON.stringify(empty.text.slice(0, 240))}`)
    assert(empty.configButtons.length >= 1, `未配置模型时仍应保留可用的「配置模型」入口：${JSON.stringify(empty.configButtons)}`)

    const draft = 'T551 草稿保留'
    const dockInput = dockCard.locator('textarea')
    await dockInput.fill(draft)

    // 2) 右键在标签页打开：右槽侧面与中心助手标签页可同时存在并共享同一草稿
    await toggle.click({ button: 'right' })
    await page.locator('.layer-item').filter({ hasText: '在标签页打开助手' }).click()
    await waitTab()
    await page.waitForTimeout(100)
    const both = await page.evaluate(() => {
      const dockEl = document.querySelector('.ai-batch[data-view="dock"]')
      const tabEl = document.querySelector('#center-surface .ai-batch')
      return {
        dockVisible: Boolean(dockEl && !dockEl.hidden),
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        dockValue: dockEl?.querySelector('textarea')?.value ?? '',
        tabValue: tabEl?.querySelector('textarea')?.value ?? '',
        activeTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
      }
    })
    assert(both.dockVisible && both.tabVisible && both.dockValue === draft && both.tabValue === draft && both.activeTitle === '助手',
      `右槽侧面与中心助手标签页应独立共存且共享同一会话草稿：${JSON.stringify(both)}`)
    // 两个视图共享同一会话草稿：任一侧输入实时同步到另一侧
    await dockCard.locator('textarea').fill('T551 双视图同步')
    await page.waitForFunction((v) => document.querySelector('#center-surface .ai-batch textarea')?.value === v, 'T551 双视图同步')
    await tabCard.locator('textarea').fill(draft)
    await page.waitForFunction((v) => document.querySelector('.ai-batch[data-view="dock"] textarea')?.value === v, draft)
    // 右上角按钮只收起/展开右槽侧面，不关闭中心助手标签页
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === true)
    const afterSideCollapse = await page.evaluate(() => {
      const tabEl = document.querySelector('#center-surface .ai-batch')
      return {
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        activeTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
        toggleLabel: document.querySelector('#center-head [data-assistant-toggle]')?.getAttribute('aria-label') ?? '',
        toggleActive: document.querySelector('#center-head [data-assistant-toggle]')?.dataset.active ?? '',
      }
    })
    assert(afterSideCollapse.tabVisible && afterSideCollapse.activeTitle === '助手'
      && afterSideCollapse.toggleLabel === '助手' && afterSideCollapse.toggleActive === '',
      `右上角按钮收起只隐藏右侧助手，中心助手标签页保持激活：${JSON.stringify(afterSideCollapse)}`)
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === false)
    const afterSideShow = await page.evaluate(() => {
      const dockEl = document.querySelector('.ai-batch[data-view="dock"]')
      const tabEl = document.querySelector('#center-surface .ai-batch')
      return {
        dockVisible: Boolean(dockEl && !dockEl.hidden),
        tabVisible: Boolean(tabEl && !tabEl.hidden),
        dockValue: dockEl?.querySelector('textarea')?.value ?? '',
        activeTitle: document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? '',
      }
    })
    assert(afterSideShow.dockVisible && afterSideShow.tabVisible && afterSideShow.dockValue === draft
      && afterSideShow.activeTitle === '助手',
      `右上角按钮展开只显示右侧助手，中心助手标签页仍保持打开：${JSON.stringify(afterSideShow)}`)
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch[data-view="dock"]')?.hidden === true)
    await page.waitForTimeout(80)

    // 3) 仅助手 tab：点配置模型应新开设置标签页，助手 tab 保留且不丢草稿
    const beforeConfig = await readTabs()
    assert(beforeConfig.activeTitle === '助手' && beforeConfig.tabs.filter((t) => t.title === '助手').length === 1
      && !beforeConfig.tabs.some((t) => t.title === '设置'),
      `前置：仅助手标签页与起始页，尚无设置标签页：${JSON.stringify(beforeConfig)}`)
    const assistantTabId = beforeConfig.tabs.find((t) => t.title === '助手')?.id ?? ''
    await tabCard.locator('.batch-config-btn').click()
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-settings-tab="ai"][data-on="1"]').waitFor()
    const afterConfig = await readTabs()
    assert(afterConfig.activeTitle === '设置' && afterConfig.surface === 'settings'
      && afterConfig.tabs.length === beforeConfig.tabs.length + 1
      && afterConfig.tabs.some((t) => t.id === assistantTabId && t.title === '助手' && !t.active)
      && afterConfig.tabs.filter((t) => t.title === '设置').length === 1
      && afterConfig.tabs.findIndex((t) => t.id === assistantTabId) < afterConfig.tabs.findIndex((t) => t.title === '设置'),
      `仅助手 tab 点配置模型应新开独立设置标签页并保留助手 tab：${JSON.stringify({ before: beforeConfig, after: afterConfig })}`)
    await page.screenshot({ path: join(shotDir, 't551-01-assistant-tab-kept.png') })

    // 返回助手 tab：同一会话草稿仍在
    await page.getByRole('tab', { name: '助手', exact: true }).click()
    await waitTab()
    assert(await tabCard.locator('textarea').inputValue() === draft, '从设置返回助手标签页应保留草稿')

    // 关闭助手 tab，再新开助手 tab：此时已有设置 tab，配置模型应复用设置 tab 而非再叠一个
    await closeActiveTab()
    await page.waitForFunction(() => {
      const el = document.querySelector('#center-surface .ai-batch')
      const title = document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? ''
      return !el && title !== '助手'
    })
    await page.evaluate(() => window.__qua.invoke('core.ai/batch-tab', {}))
    await waitTab()
    const beforeSecondConfig = await readTabs()
    assert(beforeSecondConfig.activeTitle === '助手'
      && beforeSecondConfig.tabs.filter((t) => t.title === '助手').length === 1
      && beforeSecondConfig.tabs.filter((t) => t.title === '设置').length === 1
      && await tabCard.locator('textarea').inputValue() === draft,
      `已有设置 tab 时新开助手 tab 应保留两者且草稿不丢：${JSON.stringify(beforeSecondConfig)}`)
    const secondAssistantId = beforeSecondConfig.tabs.find((t) => t.title === '助手')?.id ?? ''
    await tabCard.locator('.batch-config-btn').click()
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-settings-tab="ai"][data-on="1"]').waitFor()
    const afterSecondConfig = await readTabs()
    assert(afterSecondConfig.activeTitle === '设置' && afterSecondConfig.surface === 'settings'
      && afterSecondConfig.tabs.length === beforeSecondConfig.tabs.length
      && JSON.stringify(afterSecondConfig.tabs.map((t) => t.id)) === JSON.stringify(beforeSecondConfig.tabs.map((t) => t.id))
      && afterSecondConfig.tabs.filter((t) => t.title === '设置').length === 1
      && afterSecondConfig.tabs.some((t) => t.id === secondAssistantId && t.title === '助手' && !t.active),
      `已有设置 tab 时配置模型应复用并激活原设置 tab，不新增/合并且助手 tab 保持打开：${JSON.stringify({ before: beforeSecondConfig, after: afterSecondConfig })}`)

    // 关闭设置 tab 后助手 tab 仍在，返回保留会话
    await closeActiveTab()
    await page.waitForFunction(() => {
      const title = document.querySelector('#center-tabs .center-tab[data-active="1"] .center-tab-title')?.textContent ?? ''
      return title !== '设置'
    })
    await page.getByRole('tab', { name: '助手', exact: true }).click()
    await waitTab()
    assert(await tabCard.locator('textarea').inputValue() === draft, '关闭设置标签页并返回助手后草稿仍在')
    assert(await page.evaluate((el) => el === document.querySelector('.ai-batch[data-view="dock"]') && el.hidden === true, dockInstance),
      '助手中心标签页的配置/关闭流程不应销毁或改写右槽侧面实例')
    assert(!errors.length, `页面报错：${errors.join(' | ')}`)
    return '0 材料与未配置模型时无空态提示/计数占位且配置入口可达；右上角助手按钮只切右槽侧面，中心助手 tab 保持打开且共享同一草稿；仅助手 tab 配置模型新开设置 tab、已有设置 tab 时复用且不替换/合并且助手 tab 与草稿保留；关闭设置后助手 tab 仍可返回；截图：' + shotDir
  } finally {
    await app.close().catch(() => {})
  }
})

await check('E27 本地模型零密钥与换址保护：真实 IPC/服务请求无 Authorization、模型选择与推理参数、带 key 换址被原位拦截、清除后才可连接', async () => {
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
          reasoningEffort: body && typeof body === 'object' && typeof body.reasoning_effort === 'string' ? body.reasoning_effort : null,
          hasReasoningEffort: Boolean(body && typeof body === 'object' && Object.prototype.hasOwnProperty.call(body, 'reasoning_effort')),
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
              const sources = Array.isArray(prompt.sources) ? prompt.sources : []
              const source =
                sources.find((s) => typeof s?.text === 'string' && s.text.includes('本地模型已连通')) ?? sources[0]
              if (source && typeof source.text === 'string' && source.ref !== undefined) {
                const quote = source.text.includes('本地模型已连通')
                  ? '本地模型已连通'
                  : source.text.trim().slice(0, Math.min(8, source.text.trim().length))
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
    page.setDefaultTimeout(10000)
    const url = page.url()
    assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `E27 必须加载 dist 构建产物而不是 dev：${url}`)
    assert(!url.includes(':5180') && !url.includes('localhost'), `E27 不得连 dev server：${url}`)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const shot = (name) => join(shotDir, name)
    const toastTexts = () => page.evaluate(() =>
      [...document.querySelectorAll('.toast')].map((el) => (el.textContent ?? '').trim()).filter((text) => text !== ''),
    )

    const local = await startFake('local', ['local-alpha', 'local-beta'], '笔记说明本地模型已连通，且问答保持只读。')
    const second = await startFake('second', ['remote-gamma'], '第二服务不应收到旧密钥。')
    secretKey = randomBytes(24).toString('hex')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(150)

    await page.evaluate(() => window.__qua.invoke('core.page/create', { name: '本地验收页' }))
    await page.waitForTimeout(400)
    await page.evaluate(() => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text) => ({
        id: crypto.randomUUID().replaceAll('-', ''),
        content: [{ t: 'text', v: text }], props: {}, created: Date.now(), modified: Date.now(), children: [],
      })
      const notes = [make('验收笔记一 本地模型已连通'), make('验收笔记二 无需密钥')]
      const owner = q.snapshot().activeId
      ed.write((tx) => {
        for (const b of notes) tx.insert(b, owner, 0)
      })
      ed.renderAll()
    })
    await page.waitForTimeout(200)

    const toggle = page.locator('#center-head [data-assistant-toggle]')
    const card = page.locator('.ai-batch')
    const waitHidden = (hidden) => page.waitForFunction((h) => document.querySelector('.ai-batch')?.hidden === h, hidden)
    await toggle.click()
    await card.waitFor()
    await card.locator('.batch-materials .batch-chip').filter({ hasText: '当前页' }).waitFor()
    await page.waitForTimeout(150)
    const blocksBefore = await page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
    const undoBefore = await page.evaluate(() => window.__qua.snapshot().undoDepth)
    assert(await page.evaluate(() => window.__qua.snapshot().blockSelectionCount) === 0, 'E27 前置：无块选区，默认取当前页')
    await card.locator('.batch-config-btn').click()
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-settings-tab="ai"][data-on="1"]').waitFor()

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
    await page.waitForTimeout(400)
    const toastsBeforeFetch = await toastTexts()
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
    const addedFetchToasts = fetchLocalUI.toasts.filter((text) => !toastsBeforeFetch.includes(text))
    assert(addedFetchToasts.length === 0, `获取模型不应新增全局 toast：${JSON.stringify(addedFetchToasts)}`)


    // 二、通过顶栏开关回到已折叠的助手（草稿/材料保留），真实 assistant 问答走真实 IPC + electron/ai/service.ts
    await toggle.click()
    await waitHidden(false)
    await page.waitForTimeout(150)
    assert(await card.locator('.batch-materials .batch-chip').count() === 1
      && (await card.locator('.batch-materials .batch-chip').innerText()).includes('本地验收页'),
      '从设置返回助手应保留当前页材料')
    const modelBtn = card.locator('.batch-model')
    assert(await modelBtn.isVisible() && (await card.locator('.batch-model-name').innerText()).includes('local-alpha'),
      '返回后模型按钮应显示默认 local-alpha')
    // 模型菜单列出两台本机模型，键盘切到 local-beta；换模型会重置思考档位
    await modelBtn.focus()
    await page.keyboard.press('ArrowDown')
    await card.locator('.batch-model-menu').waitFor({ state: 'visible' })
    const modelOptions = await page.locator('.batch-model-menu .batch-model-option').evaluateAll((els) =>
      els.map((el) => ({
        name: el.querySelector('.batch-model-option-name')?.textContent ?? '',
        provider: el.querySelector('.batch-model-option-provider')?.textContent ?? '',
        selected: el.getAttribute('aria-selected'),
      })),
    )
    assert(modelOptions.length === 2 && modelOptions.some((o) => o.name === 'local-alpha' && o.provider.includes('本地模型'))
      && modelOptions.some((o) => o.name === 'local-beta' && o.provider.includes('本地模型'))
      && modelOptions[0].selected === 'true',
      `模型菜单应列出本地两台模型：${JSON.stringify(modelOptions)}`)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('.batch-model-menu')?.hidden === true)
    const switched = await page.evaluate(() => ({
      model: document.querySelector('.batch-model-name')?.textContent ?? '',
      recipient: document.querySelector('.batch-recipient')?.textContent ?? '',
      recipientHidden: document.querySelector('.batch-recipient')?.hidden ?? true,
      reasoning: document.querySelector('.assistant-reasoning-select')?.value ?? null,
      options: [...(document.querySelector('.assistant-reasoning-select')?.options ?? [])].map((o) => o.value),
    }))
    assert(switched.model === 'local-beta' && switched.recipientHidden === false && switched.recipient.includes('local-beta')
      && switched.recipient.includes(`127.0.0.1:${local.port}`) && switched.reasoning === ''
      && JSON.stringify(switched.options) === JSON.stringify(['', 'low', 'medium', 'high']),
      `键盘选择 local-beta 后接收方应更新且思考档位重置：${JSON.stringify(switched)}`)
    await card.locator('.assistant-reasoning-select').selectOption('high')
    const reasoningNow = await card.locator('.assistant-reasoning-select').inputValue()
    assert(reasoningNow === 'high', `本机兼容端点应可显式选择 high 思考档：${reasoningNow}`)

    const input = card.locator('textarea')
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
        chatReq.model === 'local-beta' &&
        chatReq.reasoningEffort === 'high' &&
        chatReq.hasReasoningEffort === true &&
        chatReq.userText.includes(question),
      `真实问答应无 Authorization、走所选 local-beta、带 reasoning_effort=high 且带到问题：${JSON.stringify(chatRequests.map(({ method, path, authPresent, hasTestKey, model, reasoningEffort }) => ({ method, path, authPresent, hasTestKey, model, reasoningEffort })))}`,
    )
    assert(chatRequests.length === 1, `一次问答只应发一次真实请求：${JSON.stringify(chatRequests)}`)
    const answerText = await card.locator('.batch-answer-text').innerText()
    assert(answerText.includes('本地模型已连通'), `回答应显示真实服务响应：${answerText}`)
    assert(await card.locator('.batch-cite').count() === 1, `应显示 1 条引文，实际 ${await card.locator('.batch-cite').count()}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, '普通问答不能写入块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, '普通问答不能产生撤销记录')
    await page.locator('.batch-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(100)
    await page.screenshot({ path: shot('e27-01-assistant-real-qa-wide.png') })

    // 三、临时配置 + 伪造随机测试 key，通过界面切换到第二个 loopback 端口
    await card.locator('.batch-head-actions [aria-label="设置"]').click()
    await page.locator('[data-settings="ai"]').waitFor()
    await waitHidden(true)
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
    const toastsBeforeBlocked = await toastTexts()
    const blockedStart = second.requests.length
    await page.locator('[data-ai-test]').click()
    await page.waitForFunction(() => {
      const hint = document.querySelector('[data-ai-base-guard]')
      return Boolean(hint && !hint.hidden && hint.dataset.state === 'bound')
    })
    await page.waitForTimeout(250)
    const blockedToastAudit = (await toastTexts()).filter((text) => !toastsBeforeBlocked.includes(text))
    assert(
      blockedToastAudit.length === 0,
      `换址拦截只应原位提示，不应新增全局 toast：${JSON.stringify(blockedToastAudit)}`,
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
    const addedSecondFetchToasts = secondFetchUI.toasts.filter((text) => !toastsBeforeBlocked.includes(text))
    assert(addedSecondFetchToasts.length === 0, `再次获取模型不应新增全局 toast：${JSON.stringify(addedSecondFetchToasts)}`)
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

    // 四、点顶栏开关回到助手（保留真实问答、引文与所选模型/思考），340 窄屏看问答
    const toastsBeforeReturn = await toastTexts()
    await toggle.click()
    await waitHidden(false)
    await page.waitForTimeout(150)
    assert(await card.locator('.batch-msg-answer').count() === 1 && await card.locator('.batch-cite').count() === 1,
      '切换设置后问答与引文应保留')
    const backState = await page.evaluate(() => ({
      model: document.querySelector('.batch-model-name')?.textContent ?? '',
      reasoning: document.querySelector('.assistant-reasoning-select')?.value ?? null,
      permission: Boolean(document.querySelector('.assistant-permission-trigger')),
      attachment: Boolean(document.querySelector('.assistant-attachment-add')),
    }))
    assert(backState.model === 'local-beta' && backState.reasoning === 'high' && backState.permission && backState.attachment,
      `从设置返回应保留会话模型/思考与工具栏接线：${JSON.stringify(backState)}`)
    const switchToastAudit = (await toastTexts()).filter((text) => !toastsBeforeReturn.includes(text))
    assert(
      switchToastAudit.length === 0,
      `从设置切回问答后不应新增全局提供商 toast：${JSON.stringify(switchToastAudit)}`,
    )
    await page.setViewportSize({ width: 340, height: 540 })
    await page.waitForTimeout(250)
    await page.locator('.batch-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await page.waitForTimeout(80)
    const narrow = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const r = cardEl.getBoundingClientRect()
      const topbar = document.getElementById('topbar').getBoundingClientRect()
      return {
        vw: innerWidth,
        vh: innerHeight,
        doc: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        left: r.left,
        right: r.right,
        top: r.top,
        topbarBottom: topbar.bottom,
        bottom: r.bottom,
        cardSW: cardEl.scrollWidth,
        cardCW: cardEl.clientWidth,
        composerSW: cardEl.querySelector('.batch-composer').scrollWidth,
        composerCW: cardEl.querySelector('.batch-composer').clientWidth,
      }
    })
    assert(narrow.doc <= narrow.vw + 0.5 && narrow.body <= narrow.vw + 0.5,
      `340 窄屏不应横向溢出：${JSON.stringify(narrow)}`)
    assert(narrow.left >= -0.5 && narrow.right <= narrow.vw + 0.5 && narrow.top >= narrow.topbarBottom - 0.5 && narrow.bottom <= narrow.vh + 0.5,
      `340 窄屏问答面板应完整落在顶栏下视口内：${JSON.stringify(narrow)}`)
    assert(narrow.cardSW <= narrow.cardCW + 0.5 && narrow.composerSW <= narrow.composerCW + 0.5,
      `340 窄屏助手与输入区内部不应横溢：${JSON.stringify(narrow)}`)
    const occlusionAudit = await page.evaluate(() => {
      const cardEl = document.querySelector('.ai-batch')
      const toastEls = [...document.querySelectorAll('.toast')]
      const targets = [
        cardEl?.querySelector('textarea'),
        cardEl?.querySelector('.batch-send'),
        cardEl?.querySelector('.batch-model'),
        cardEl?.querySelector('.assistant-reasoning-select'),
        cardEl?.querySelector('.assistant-permission-trigger'),
        cardEl?.querySelector('.assistant-attachment-add'),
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
          inView: r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5,
          ok: Boolean(hit && (hit === target || target.contains(hit) || hit.contains(target))),
        }
      })
      return { toasts, overlaps, hits }
    })
    assert(occlusionAudit.toasts.length === 0, `340 窄屏切回问答后不应残留全局 toast 文本：${JSON.stringify(occlusionAudit.toasts)}`)
    assert(occlusionAudit.overlaps.length === 0, `全局 toast 不应遮挡助手输入框或工具栏：${JSON.stringify(occlusionAudit.overlaps)}`)
    assert(
      occlusionAudit.hits.length === 6 && occlusionAudit.hits.every((hit) => hit.ok && hit.inView),
      `340 窄屏助手输入框、发送及工具栏应实际可命中：${JSON.stringify(occlusionAudit.hits)}`,
    )
    await page.screenshot({ path: shot('e27-04-assistant-real-qa-narrow-340.png') })

    assert(second.requests.every((r) => !r.authPresent && !r.hasTestKey), `第二服务全程不得收到 Authorization 或测试密钥：${JSON.stringify(second.requests.map(({ method, path, authPresent, hasTestKey }) => ({ method, path, authPresent, hasTestKey })))}`)
    assert(await page.evaluate(() => JSON.stringify(window.__qua.allBlocks())) === blocksBefore, 'E27 全流程零写块')
    assert(await page.evaluate(() => window.__qua.snapshot().undoDepth) === undoBefore, 'E27 全流程不产生撤销记录')
    assert(!errors.length, errors.join(' | '))
    return `真实设置界面零密钥拉取本机 ${local.baseUrl} 模型 local-alpha/local-beta（无 Authorization）；助手从设置返回保留当前页材料；键盘切模型 local-beta 并选思考 high，真实问答 1 次走 local-beta 且 HTTP body reasoning_effort=high、无 Authorization、零写入；临时配置带测试 key 切到 ${second.baseUrl} 时原位提示拦截且第二服务 0 请求；清除密钥后连接并拉取 remote-gamma（无 Authorization）；最终两条示例提供商；340 窄屏可命中；截图：${shotDir}`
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



await check('E28 AI 选区批改经新入口：默认当前页 30 块、中文组字不发送、停止取消、冲突不写、30 块同笔落盘、一次撤销', async () => {
  const { app, page, errors } = await launch('batch-notes')
  const shotDirE28 = join(CACHE, 'screenshots')
  mkdirSync(shotDirE28, { recursive: true })
  try {
    page.setDefaultTimeout(10000)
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
        if (globalThis.batchCalls > 1) return reply
        return new Promise(resolve => {
          ipcMain.once('qua:ai/cancel', (_, run) => {
            globalThis.cancelledBatch = run === req.runId
            resolve({ ok: false, reason: 'network' })
          })
        })
      })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(200)
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-field="baseUrl"]').fill('https://model.example.test')
    await page.locator('[data-ai-field="defaultModel"]').fill('controlled')
    await page.locator('[data-ai-field="defaultModel"]').blur()
    await page.evaluate(() => window.__qua.invoke('core.page/create', { name: '验收批改页' }))
    await page.waitForTimeout(400)
    await page.evaluate(() => window.__qua.invoke('core.page/open', { pageId: window.__qua.snapshot().activeId }))
    await page.waitForTimeout(250)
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
      const placeholder = (ed.store.find(owner)?.children ?? []).map(b => b.id)
      ed.write(tx => {
        for (const id of placeholder) tx.remove(id)
        for (const b of [...defs, tag]) tx.insert(b, null, 0)
        for (let i = 0; i < members.length; i++) tx.insert(members[i], owner, i)
      })
      ed.renderAll()
      return { ids, owner, tag: tag.id, field: defs[0].id, ownerChildren: ed.store.find(owner)?.children.length ?? -1 }
    })
    await page.waitForTimeout(200)
    assert(await page.evaluate(() => !document.querySelector('[data-settings="ai"]') || document.getElementById('editor').getBoundingClientRect().width > 0),
      '前置：新建当前页后正文应可见，批改走当前页而非隐藏设置面')
    const toggle = page.locator('#center-head [data-assistant-toggle]')
    await toggle.click()
    const card = page.locator('.ai-batch')
    await card.waitFor()
    await card.locator('.batch-materials .batch-chip').filter({ hasText: '验收批改页' }).waitFor()
    await page.waitForTimeout(150)
    const pageMaterial = {
      chips: await card.locator('.batch-materials .batch-chip').allInnerTexts(),
      count: await card.locator('.batch-material-count').innerText(),
      status: await card.locator('.batch-status').innerText(),
      active: await page.evaluate(() => window.__qua.snapshot().activeId),
      owner: sample.owner,
      selection: await page.evaluate(() => window.__qua.snapshot().blockSelectionCount),
    }
    assert(pageMaterial.chips.length === 1 && pageMaterial.chips[0].includes('当前页') && pageMaterial.count.includes('30/30'),
      `新入口应默认纳入当前页全部 30 个直属块：${JSON.stringify(pageMaterial)}`)
    const permissionLabel = await card.locator('.assistant-permission-trigger').getAttribute('aria-label')
    assert(permissionLabel && permissionLabel.includes('协作编辑'), `前置：默认应为协作编辑可生成批改提案：${permissionLabel}`)
    await page.setViewportSize({ width: 340, height: 540 })
    await page.waitForTimeout(200)
    const input = card.locator('textarea')
    await input.fill('挂 #验收镜头，补时长、状态和景别')
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await input.dispatchEvent('keydown', { key: 'Escape', keyCode: 229 })
    assert(await input.isVisible(), '组字回车不能发出请求')
    await input.press('Enter')
    await card.getByRole('button', { name: '停止生成' }).click()
    assert(await input.inputValue() === '挂 #验收镜头，补时长、状态和景别', '停止应保留原问题')
    await input.press('Enter')
    const apply = card.locator('[data-batch-apply]')
    await apply.waitFor()
    assert(await app.evaluate(() => globalThis.cancelledBatch === true), '停止必须匹配正在生成的请求')
    assert(await card.locator('img').count() === 0, '模型文本不应解析成 HTML')
    const visibleActions = await card.locator('.icon-proposals-footer button').evaluateAll((actions) =>
      actions.length >= 3 && actions.every(b => {
        const r = b.getBoundingClientRect()
        return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      }))
    assert(visibleActions, '窄窗口中所有确认和取消操作都应可达')
    await page.screenshot({ path: join(shotDirE28, 'e28-01-batch-review-340.png') })
    await card.locator('summary').click()
    const last = card.locator('section').last()
    await last.locator('input[type="checkbox"]').uncheck()
    await card.locator('section').nth(1).locator('input[type="number"]').fill('42')
    assert((await apply.innerText()).includes('29'), '排除一项应更新计数')
    await page.evaluate(({ ids, field }) => window.__qua.__editor.write(tx => tx.setProp(ids[0], field, 0)), sample)
    await apply.evaluate(b => { b.click(); b.click() })
    await page.locator('.ai-batch[data-state="conflict"]').waitFor()
    const read = () => page.evaluate(async ids => (await window.qua.blocks(ids)).rows.props, sample.ids)
    assert(!(await read()).some(p => p.name === '_tags'), '冲突后不应落下标签')
    await apply.click()
    await page.locator('.ai-batch[data-state="review"]').waitFor()
    assert(await app.evaluate(() => globalThis.batchCalls === 2), '本地核对不能再次发送材料')
    await card.locator('summary').click()
    const include = last.locator('input[type="checkbox"]')
    assert(!await include.isChecked(), '冲突刷新丢失排除项')
    await include.check()
    assert((await apply.innerText()).includes('30'), '重新纳入未生效')
    await apply.focus()
    await page.keyboard.press('Enter')
    await page.locator('.ai-batch[data-state="result"]').waitFor()
    const saved = await read()
    assert(saved.length === 120, '字段和标签没有完整落盘 ' + saved.length + ' ' + await card.innerText())
    assert(saved.filter(p => p.name === '_tags' && JSON.parse(p.value) === sample.tag).length === 30, '标签数不符')
    assert(saved.find(p => p.block === sample.ids[0] && p.name === sample.field)?.value === '0', '抢先手填的 0 应保留')
    assert(saved.find(p => p.block === sample.ids[1] && p.name === sample.field)?.value === '42', '人工修订的时长应保留')
    const stable = () => page.evaluate(async ({ ids, owner }) => {
      const { rows } = await window.qua.blocks(ids)
      return rows.blocks.length === 30 && rows.blocks.every(b => b.parent === owner)
    }, sample)
    assert(await stable(), '批改不能改变源块位置')
    await page.screenshot({ path: join(shotDirE28, 'e28-02-batch-result-340.png') })
    await card.getByRole('button', { name: '定位', exact: true }).click()
    await page.waitForFunction(id => window.__qua.snapshot().activeId === id, sample.ids[0])
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === true)
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false)
    await card.getByRole('button', { name: '撤销', exact: true }).click()
    await card.getByText('已撤销本批修改').waitFor()
    const after = await read()
    assert(after.length === 1 && after[0].value === '0', '一次撤销必须只保留手填值')
    assert(await stable(), '撤销不能改变源块位置')
    assert(!errors.length, errors.join(' | '))
    return '新入口默认当前页 30 块，受控模型 30 块 × 3 字段，组字/停止取消、冲突不写与一次撤销，保留手填 0；截图：' + shotDirE28
  } finally {
    await app.close().catch(() => {})
  }
})

/* ═══════════════════════════════════════════════════ E30 权限撤回与附件真实 UI */

await check('E30 权限与附件真实 UI：审阅/冲突切只读撤回、生成中撤回、迟到失效、折起保持；附件选择确认与只读问答、取消/换接收方/材料变更失效、带附件禁批改；340px 与宽屏工具栏四控件无溢出', async () => {
  const { app, page, errors } = await launch('assistant-batch4-e30')
  const servers = []
  const held = []
  let tempAttachDir = ''
  try {
    page.setDefaultTimeout(10000)
    const url = page.url()
    assert(url.startsWith('file://') && url.endsWith('/dist/index.html'), `E30 必须加载 dist 构建产物而不是 dev：${url}`)
    assert(!url.includes(':5180') && !url.includes('localhost'), `E30 不得连 dev server：${url}`)
    const shotDir = join(CACHE, 'screenshots')
    mkdirSync(shotDir, { recursive: true })
    const shot = (name) => join(shotDir, name)

    tempAttachDir = mkdtempSync(join(tmpdir(), 'qua-e30-attach-'))
    const attachPath = join(tempAttachDir, '验收附件.md')
    const attachText = '附件线索：联合线索在附件，补充 2.5 秒。\n第二行。'
    writeFileSync(attachPath, attachText, 'utf8')

    /* ---------- 本机假服务：不联网、无真实密钥；记录真实请求体与次数 ---------- */
    const models = ['model-alpha', 'model-beta']
    const httpRequests = []
    const chatRequests = []
    let holdNextChat = false
    const sendJson = (res, status, payload) => {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    const quoteFor = (source) => {
      const text = typeof source?.text === 'string' ? source.text : ''
      for (const probe of ['联合线索在笔记', '联合线索在附件', '附件线索', '海岸镜头', '山脊镜头']) {
        if (text.includes(probe)) return probe
      }
      const trimmed = text.trim()
      return trimmed ? trimmed.slice(0, Math.min(4, trimmed.length)) : ''
    }
    const makeQaReply = (userObj) => {
      const sources = Array.isArray(userObj?.sources) ? userObj.sources : []
      const question = typeof userObj?.question === 'string' ? userObj.question : ''
      if (question.includes('联合')) {
        const citations = sources.map((source) => ({ ref: String(source.ref), quote: quoteFor(source) }))
          .filter((citation) => citation.quote !== '')
        return JSON.stringify({ answer: '联合回答：笔记与附件都包含线索。', citations })
      }
      const first = sources[0]
      const quote = first ? quoteFor(first) : ''
      return JSON.stringify({
        answer: '单独附件回答：已读取附件文本。',
        citations: quote && first ? [{ ref: String(first.ref), quote }] : [],
      })
    }
    const makeBatchReply = (userObj) => {
      const blocks = Array.isArray(userObj?.blocks) ? userObj.blocks : []
      const rows = blocks.map(({ id, text }) => ({ id, match: true, quote: text, values: [] }))
      return JSON.stringify({ fields: [], rows, missing: [] })
    }
    const server = createServer((req, res) => {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        let body = null
        try { body = raw ? JSON.parse(raw) : null } catch { body = null }
        const entry = {
          method: req.method ?? '', path: req.url ?? '',
          auth: req.headers.authorization ?? '',
          model: body && typeof body.model === 'string' ? body.model : null,
          body, raw, system: '', userText: '', userObj: null, replyText: '',
          completed: false, aborted: false,
        }
        httpRequests.push(entry)
        const respondChat = (replyText) => {
          if (res.writableEnded || res.destroyed) {
            if (entry.completed !== true) entry.aborted = true
            return
          }
          entry.completed = true
          sendJson(res, 200, {
            id: 'chatcmpl-e30-local',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
          })
        }
        res.on('close', () => { if (!res.writableEnded) entry.aborted = true })
        if (req.method === 'GET' && req.url === '/v1/models') {
          entry.completed = true
          sendJson(res, 200, { object: 'list', data: models.map((id) => ({ id, object: 'model' })) })
          return
        }
        if (req.method === 'POST' && req.url === '/v1/chat/completions') {
          const messages = Array.isArray(body?.messages) ? body.messages : []
          const systemMessage = messages.find((m) => m && m.role === 'system')
          const userMessage = messages.find((m) => m && m.role === 'user')
          entry.system = typeof systemMessage?.content === 'string' ? systemMessage.content : ''
          entry.userText = typeof userMessage?.content === 'string' ? userMessage.content : ''
          try { entry.userObj = JSON.parse(entry.userText) } catch { entry.userObj = null }
          entry.replyText = entry.userObj && Array.isArray(entry.userObj.sources)
            ? makeQaReply(entry.userObj)
            : makeBatchReply(entry.userObj)
          chatRequests.push(entry)
          if (holdNextChat) {
            holdNextChat = false
            held.push({ entry, respond: () => respondChat(entry.replyText) })
            return
          }
          respondChat(entry.replyText)
          return
        }
        sendJson(res, 404, { error: 'not found' })
      })
    })
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error)
      server.once('error', onError)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', onError)
        resolve()
      })
    })
    servers.push(server)
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('本机假服务未取得端口')
    const host = `127.0.0.1:${address.port}`
    const baseUrl = `http://${host}/v1`

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForTimeout(150)

    /* ---------- 真实设置界面配置本机假服务（零密钥，拉两个模型） ---------- */
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'ai' }))
    await page.locator('[data-settings="ai"]').waitFor()
    await page.locator('[data-ai-tab="providers"]').waitFor()
    await page.locator('[data-ai-add]').click()
    await page.locator('[data-ai-config]').waitFor()
    const settingsStart = httpRequests.length
    await page.locator('[data-ai-field="name"]').fill('批四本机假服务')
    const baseInput = page.locator('[data-ai-field="baseUrl"]')
    await baseInput.fill(baseUrl)
    await baseInput.blur()
    assert(await page.locator('[data-ai-secret]').inputValue() === '', '假服务配置不得填写密钥')
    await page.locator('[data-ai-fetch]').click()
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-ai-field="defaultModel"]')
      return el?.tagName === 'BUTTON' && el.value === 'model-alpha'
    })
    const settingsRequests = httpRequests.slice(settingsStart)
    assert(settingsRequests.length === 1 && settingsRequests[0].method === 'GET' && settingsRequests[0].path === '/v1/models',
      `配置只应发一次本机 GET /v1/models：${JSON.stringify(settingsRequests.map((r) => [r.method, r.path]))}`)
    assert(settingsRequests[0].auth === '', `本机无密钥请求不应带 Authorization：${settingsRequests[0].auth}`)

    /* ---------- 真实页面与材料：当前页两个直属正文块 ---------- */
    const sample = await page.evaluate(async () => {
      const q = window.__qua
      const ed = q.__editor
      const make = (text, props = {}) => ({
        id: crypto.randomUUID().replaceAll('-', ''),
        content: text ? [{ t: 'text', v: text }] : [],
        props, created: Date.now(), modified: Date.now(), children: [],
      })
      const field = make('时长', { _kind: 'number', _unit: '秒' })
      const tag = make('星轨镜头', { _lists: ['tag'], _aliases: ['星轨镜头'], _fieldDefs: [field.id] })
      const pageBlock = make('批四验收页', { _lists: ['page'], _aliases: ['批四验收页'] })
      const notes = [
        make('星轨笔记一 海岸镜头 备注：联合线索在笔记'),
        make('星轨笔记二 山脊镜头 备注：只有笔记二'),
      ]
      ed.write((tx) => {
        tx.insert(field, null, 0)
        tx.insert(tag, null, 0)
        tx.insert(pageBlock, null, 0)
        for (let i = 0; i < notes.length; i++) tx.insert(notes[i], pageBlock.id, i)
      })
      ed.renderAll()
      await q.invoke('core.page/open', { pageId: pageBlock.id })
      return { pageId: pageBlock.id, ids: notes.map((b) => b.id), tagId: tag.id, fieldId: field.id }
    })
    await page.waitForTimeout(150)

    await page.locator('#assistant-toggle').waitFor()
    await page.locator('#assistant-toggle').click()
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false)
    const card = page.locator('.ai-batch')
    await card.getByText('已纳入 2/30 块', { exact: false }).waitFor()
    await card.locator('.assistant-permission[data-mode="collab"]').waitFor()

    const input = card.locator('textarea.batch-question')
    const sendBtn = card.locator('.batch-send')
    const statusLine = card.locator('.batch-status')
    const permissionRoot = card.locator('.assistant-permission')
    const permissionTrigger = card.locator('.assistant-permission-trigger')
    const permissionPopover = card.locator('.assistant-permission-popover')
    const waitState = (state) => page.waitForFunction((s) => document.querySelector('.ai-batch')?.dataset.state === s, state)
    const waitMode = (mode) => page.waitForFunction((m) => document.querySelector('.ai-batch .assistant-permission')?.dataset.mode === m, mode)
    const statusText = async () => (await statusLine.textContent() ?? '').trim()
    const allBlocks = () => page.evaluate(() => JSON.stringify(window.__qua.allBlocks()))
    const undoDepth = () => page.evaluate(() => window.__qua.snapshot().undoDepth)
    const readProps = () => page.evaluate(async (ids) => (await window.qua.blocks(ids)).rows.props, sample.ids)
    const choosePermission = async (mode) => {
      if ((await permissionRoot.getAttribute('data-mode')) === mode) return
      if ((await permissionTrigger.getAttribute('aria-expanded')) !== 'true') await permissionTrigger.click()
      await permissionPopover.waitFor({ state: 'visible' })
      await permissionPopover.locator(`.assistant-permission-option[data-mode="${mode}"]`).click()
      await waitMode(mode)
      await page.waitForFunction(() => document.querySelector('.assistant-permission-popover')?.hidden === true)
    }
    const batchQuestion = '按 #星轨镜头 挂标签'
    const jointQuestion = '联合问答：附件和笔记各说了什么？'
    const soloQuestion = '只总结附件里的线索'

    /* ---------- A 只读批改零请求 ---------- */
    await choosePermission('read')
    await input.fill(batchQuestion)
    assert(await sendBtn.isEnabled(), '只读模式草稿应可发送（由本地权限闸拦截批改）')
    const readStart = chatRequests.length
    const blocksBase = await allBlocks()
    const undoBase = await undoDepth()
    await input.press('Enter')
    await page.waitForFunction(() => {
      const text = document.querySelector('.ai-batch .batch-status')?.textContent ?? ''
      return text.includes('只看笔记')
    })
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '只读批改应停在输入态')
    assert(chatRequests.length === readStart, `只读批改不得发请求：${chatRequests.length - readStart}`)
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '只读批改不得出现审阅')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase, '只读批改不得写库或产生撤销记录')

    /* ---------- B 协作生成中撤回 + 迟到失效 + 切回不复活 ---------- */
    await choosePermission('collab')
    await input.fill(batchQuestion)
    holdNextChat = true
    const b1Start = chatRequests.length
    await input.press('Enter')
    await waitState('generating')
    await page.waitForFunction((n) => document.querySelector('.ai-batch')?.dataset.state === 'generating' && n >= 0, b1Start)
    await page.waitForTimeout(80)
    assert(chatRequests.length === b1Start + 1, `协作生成应真实发出 1 次请求：${chatRequests.length - b1Start}`)
    assert(chatRequests[b1Start].model === 'model-alpha' && chatRequests[b1Start].auth === '', '请求应发到本机假服务的 model-alpha 且无 Authorization')
    assert(await permissionTrigger.isVisible() && await permissionTrigger.isEnabled(), '生成中权限入口必须可见可用')
    await choosePermission('read')
    await waitState('input')
    await page.waitForFunction(() => (document.querySelector('.ai-batch .batch-status')?.textContent ?? '').includes('作废'))
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '生成中撤回应返回输入态')
    const b1Held = held.shift()
    assert(b1Held, '假服务应持有第一份迟到响应')
    b1Held.respond()
    await page.waitForTimeout(260)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '撤回后迟到响应不得改状态')
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '撤回后迟到响应不得生成旧提案')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase, '生成中撤回不得写库')
    assert(chatRequests.length === b1Start + 1, '迟到响应不得追加请求')

    await choosePermission('collab')
    await input.fill(batchQuestion)
    holdNextChat = true
    const b2Start = chatRequests.length
    await input.press('Enter')
    await waitState('generating')
    await page.waitForTimeout(80)
    assert(chatRequests.length === b2Start + 1, '第二次生成应发出 1 次请求')
    await choosePermission('read')
    await waitState('input')
    await choosePermission('collab')
    await waitMode('collab')
    const b2Held = held.shift()
    assert(b2Held, '假服务应持有第二份迟到响应')
    b2Held.respond()
    await page.waitForTimeout(300)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '切回协作后旧迟到响应不得让状态复活')
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '切回协作不得复活旧提案')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase, '切回协作后迟到响应不得写库')
    assert(chatRequests.length === b2Start + 1, '切回协作后迟到响应不得追加请求')

    /* ---------- C 审阅态：可见键盘可达撤回入口 + 折起保持 + 切回不复活 ---------- */
    await input.fill(batchQuestion)
    holdNextChat = false
    const cStart = chatRequests.length
    await input.press('Enter')
    await waitState('review')
    assert(chatRequests.length === cStart + 1, `协作生成应只发 1 次请求：${chatRequests.length - cStart}`)
    assert(chatRequests[cStart].userObj && Array.isArray(chatRequests[cStart].userObj.blocks), '批改请求应包含真实材料')
    assert(await card.locator('.batch-composer').evaluate((el) => el.hidden) === true, '审阅时 composer 应隐藏')
    const retractReview = card.locator('[data-permission-retract]')
    await retractReview.waitFor()
    const reviewRetractInfo = await retractReview.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return {
        text: (el.textContent ?? '').trim(), tag: el.tagName, tabIndex: el.tabIndex,
        disabled: el.disabled, visible: r.width > 0 && r.height > 0,
        inView: r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5,
        hitOk: Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))),
      }
    })
    assert(reviewRetractInfo.text.includes('只看笔记') && reviewRetractInfo.tag === 'BUTTON'
      && reviewRetractInfo.tabIndex >= 0 && !reviewRetractInfo.disabled && reviewRetractInfo.visible
      && reviewRetractInfo.inView && reviewRetractInfo.hitOk,
      `审阅态应有可见键盘可达的切只读撤回按钮：${JSON.stringify(reviewRetractInfo)}`)
    assert(await card.locator('.batch-review').count() === 1 && await card.locator('[data-batch-apply]').count() === 1, '审阅态应显示提案与确认按钮')
    await page.screenshot({ path: shot('e30-01-review-retract-wide.png') })

    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === true)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'review', '折起审阅态应保持审阅状态')
    assert(chatRequests.length === cStart + 1 && await allBlocks() === blocksBase && await undoDepth() === undoBase, '折起不得重发或写库')
    await page.locator('#assistant-toggle').click()
    await page.waitForFunction(() => document.querySelector('.ai-batch')?.hidden === false)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'review', '重新展开应仍是原审阅态')
    assert(await card.locator('.batch-review').count() === 1 && await retractReview.isVisible(), '重新展开后提案与撤回入口应保留')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase, '重新展开不得写库')

    await retractReview.focus()
    assert(await retractReview.evaluate((el) => document.activeElement === el), '撤回入口应可键盘聚焦')
    await page.keyboard.press('Enter')
    await waitState('input')
    await waitMode('read')
    await page.waitForFunction(() => (document.querySelector('.ai-batch .batch-status')?.textContent ?? '').includes('作废'))
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '审阅撤回应作废旧提案')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase && chatRequests.length === cStart + 1, '审阅撤回不得写库或发请求')
    await choosePermission('collab')
    await page.waitForTimeout(260)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '审阅撤回后切回协作应留在输入态')
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '切回协作不得复活旧审阅提案')
    assert(await allBlocks() === blocksBase && await undoDepth() === undoBase && chatRequests.length === cStart + 1, '切回协作不得写库或重发')

    /* ---------- D 冲突态：同一撤回入口 + 键盘激活 + 本地零请求 ---------- */
    await input.fill(batchQuestion)
    const dStart = chatRequests.length
    await input.press('Enter')
    await waitState('review')
    assert(chatRequests.length === dStart + 1, '冲突前应生成一个真实提案')
    await page.evaluate(({ id, fieldId }) => {
      window.__qua.__editor.write((tx) => tx.setProp(id, fieldId, 0))
    }, { id: sample.ids[0], fieldId: sample.fieldId })
    await page.waitForTimeout(120)
    const afterMutation = await allBlocks()
    const undoAfterMutation = await undoDepth()
    await card.locator('[data-batch-apply]').click()
    await waitState('conflict')
    assert(chatRequests.length === dStart + 1, '冲突检测必须本地零请求')
    const propsAtConflict = await readProps()
    assert(!propsAtConflict.some((p) => p.name === '_tags'), '冲突时不得写入标签')
    const retractConflict = card.locator('[data-permission-retract]')
    await retractConflict.waitFor()
    assert(await retractConflict.isVisible(), '冲突态必须显示切只读撤回入口')
    assert((await card.locator('.batch-review').innerText()).includes('整批未应用'), '冲突态应明确整批未应用')
    await page.screenshot({ path: shot('e30-02-conflict-retract-wide.png') })
    await retractConflict.focus()
    assert(await retractConflict.evaluate((el) => document.activeElement === el), '冲突撤回入口应可键盘聚焦')
    await page.keyboard.press('Space')
    await waitState('input')
    await waitMode('read')
    await page.waitForFunction(() => (document.querySelector('.ai-batch .batch-status')?.textContent ?? '').includes('作废'))
    assert(await card.locator('.batch-review').count() === 0 && await card.locator('[data-batch-apply]').count() === 0, '冲突撤回应作废旧提案')
    assert(await allBlocks() === afterMutation && await undoDepth() === undoAfterMutation, '冲突撤回不得再写库')
    assert(!(await readProps()).some((p) => p.name === '_tags'), '冲突撤回不得写入标签')
    await choosePermission('collab')
    await page.waitForTimeout(260)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '冲突撤回后切回协作不得复活')
    assert(await card.locator('.batch-review').count() === 0 && !(await readProps()).some((p) => p.name === '_tags'), '冲突撤回后切回协作不得复活或写入')
    assert(chatRequests.length === dStart + 1, '冲突撤回与切回不得发请求')

    /* ---------- E 协作应用结果：回执与撤销保留 ---------- */
    await input.fill(batchQuestion)
    const eStart = chatRequests.length
    await input.press('Enter')
    await waitState('review')
    assert(chatRequests.length === eStart + 1, '应用前应生成一个真实提案')
    await card.locator('[data-batch-apply]').click()
    await waitState('result')
    const resultStatus = await statusText()
    assert(resultStatus.includes('已更新 2 个块'), `结果回执应显示已更新 2 个块：${resultStatus}`)
    const resultButtons = await card.locator('.icon-proposals-footer button').allTextContents()
    assert(resultButtons.some((text) => text.includes('定位')) && resultButtons.some((text) => text.includes('撤销')), `结果应保留定位与撤销：${JSON.stringify(resultButtons)}`)
    assert((await readProps()).filter((p) => p.name === '_tags' && String(p.value).includes(sample.tagId)).length === 2, '应用后两个块应落盘带标签')
    assert(await card.locator('.batch-composer').evaluate((el) => el.hidden) === true, '结果态不显示 composer')
    await page.screenshot({ path: shot('e30-03-result-receipt-undo-wide.png') })
    await card.getByRole('button', { name: '撤销', exact: true }).click()
    await page.waitForFunction(() => (document.querySelector('.ai-batch .batch-status')?.textContent ?? '').includes('已撤销'))
    assert(!(await readProps()).some((p) => p.name === '_tags'), '一次撤销应移除本批标签')
    const afterUndoButtons = await card.locator('.icon-proposals-footer button').allTextContents()
    assert(afterUndoButtons.some((text) => text.includes('定位')) && afterUndoButtons.some((text) => text.includes('关闭')), `撤销后仍应保留结果回执与出口：${JSON.stringify(afterUndoButtons)}`)
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'result', '撤销后仍停留在结果回执态')

    /* ---------- 附件：新对话重置会话，保留当前页笔记材料 ---------- */
    await card.locator('.batch-head-actions button[aria-label="新对话"]').click()
    await page.waitForFunction(() => {
      const cards = document.querySelectorAll('.ai-batch')
      return cards.length === 1 && cards[0]?.dataset.state === 'input'
    })
    await card.getByText('已纳入 2/30 块', { exact: false }).waitFor()
    await card.locator('.assistant-permission[data-mode="collab"]').waitFor()
    const blocksBeforeAttach = await allBlocks()
    const undoBeforeAttach = await undoDepth()
    const addBtn = card.locator('.assistant-attachment-add')
    const fileInput = card.locator('[data-assistant-slot="attachment"] input[type="file"]')
    assert(await fileInput.getAttribute('accept') !== null && (await fileInput.getAttribute('accept')).includes('.md'), '文件输入应限制允许的文本扩展名')
    await addBtn.waitFor()

    const pickAttachment = async () => {
      const chooserPromise = page.waitForEvent('filechooser', { timeout: 8000 })
      await addBtn.click()
      const chooser = await chooserPromise
      await chooser.setFiles(attachPath)
      await card.locator('.assistant-attachment-chip').waitFor()
      await page.waitForFunction(() => {
        const name = document.querySelector('.ai-batch .assistant-attachment-name')?.textContent ?? ''
        return name === '验收附件.md'
      })
    }
    await pickAttachment()
    const chipName = await card.locator('.assistant-attachment-name').innerText()
    assert(chipName === '验收附件.md' && !chipName.includes('\\') && !chipName.includes('/') && !chipName.includes(tempAttachDir),
      `附件只显示清洗后的文件名：${chipName}`)
    assert((await card.locator('.assistant-attachment-meta').innerText()).includes('Markdown'), '附件应显示类型与大小元信息')
    await page.waitForTimeout(220)
    assert(chatRequests.length === eStart + 1, '选择附件不得自动发送请求')
    assert(await card.locator('.assistant-attachment-confirm').isHidden(), '选择附件不得自动进入发送确认')
    assert(await allBlocks() === blocksBeforeAttach && await undoDepth() === undoBeforeAttach, '选择附件不得写库')

    // 移除后再加回，验证移除按钮与文件名
    await card.locator('.assistant-attachment-chip .batch-remove').click()
    await page.waitForFunction(() => document.querySelectorAll('.ai-batch .assistant-attachment-chip').length === 0)
    assert(chatRequests.length === eStart + 1, '移除附件不得发请求')
    await pickAttachment()

    /* ---------- 附件发送确认：无自动发送、取消、换接收方、材料变更不得沿用旧批准 ---------- */
    const confirmBox = card.locator('.assistant-attachment-confirm')
    await input.fill(jointQuestion)
    const attachStart = chatRequests.length
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    assert(chatRequests.length === attachStart, '附件问答在确认前不得自动发送')
    const confirmTitle = (await confirmBox.locator('.assistant-attachment-confirm-title').innerText()).trim()
    assert(confirmTitle.includes('model-alpha') && confirmTitle.includes(host), `确认框应显示接收模型与站点：${confirmTitle}`)
    const confirmFileText = (await confirmBox.locator('.assistant-attachment-confirm-files').innerText()).trim()
    assert(confirmFileText.includes('验收附件.md') && !confirmFileText.includes(tempAttachDir), `确认框只应显示附件文件名：${confirmFileText}`)
    assert((await confirmBox.locator('.assistant-attachment-confirm-note').innerText()).includes('2'), '同时带笔记时应说明笔记源块数量')
    await page.screenshot({ path: shot('e30-04-attachment-confirm-wide.png') })

    // 取消：隐藏确认且零请求
    await confirmBox.getByRole('button', { name: '取消', exact: true }).click()
    await confirmBox.waitFor({ state: 'hidden' })
    assert(chatRequests.length === attachStart, '取消附件确认不得发请求')
    assert(await input.inputValue() === jointQuestion, '取消确认应保留问题草稿')

    // 重新发起确认；权限切换先作废旧批准，换接收方后旧批准也失效
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    assert(chatRequests.length === attachStart, '重新确认前仍不得发请求')
    await choosePermission('read')
    await confirmBox.waitFor({ state: 'hidden' })
    assert(chatRequests.length === attachStart, '切换权限不得沿用旧附件批准')
    await choosePermission('collab')
    await confirmBox.waitFor({ state: 'hidden' })
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    assert(chatRequests.length === attachStart, '切回协作也不得恢复旧附件批准')
    await card.locator('.batch-model').click()
    await card.locator('.batch-model-menu').waitFor({ state: 'visible' })
    await card.locator('.batch-model-option').filter({ hasText: 'model-beta' }).click()
    await page.waitForFunction(() => {
      const text = document.querySelector('.ai-batch .batch-recipient')?.textContent ?? ''
      return text.includes('model-beta')
    })
    await confirmBox.waitFor({ state: 'hidden' })
    assert(chatRequests.length === attachStart, '换接收方不得沿用旧批准发请求')
    assert(await input.inputValue() === jointQuestion, '换接收方应保留问题草稿')
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    const confirmTitleBeta = (await confirmBox.locator('.assistant-attachment-confirm-title').innerText()).trim()
    assert(confirmTitleBeta.includes('model-beta') && !confirmTitleBeta.includes('model-alpha'), `换接收方后必须重新确认新接收方：${confirmTitleBeta}`)
    assert(chatRequests.length === attachStart, '新接收方确认前不得发请求')
    await confirmBox.getByRole('button', { name: '确认发送材料', exact: true }).click()
    await card.locator('.batch-msg-answer').first().waitFor()
    await card.locator('.batch-msg-answer .batch-answer-text').filter({ hasText: '联合回答' }).waitFor()
    assert(chatRequests.length === attachStart + 1, `确认后应只发 1 次请求：${chatRequests.length - attachStart}`)
    const jointReq = chatRequests[attachStart]
    assert(jointReq.model === 'model-beta' && jointReq.auth === '', '联合问答应发到 model-beta 且无 Authorization')
    assert(jointReq.system.includes('read-only') && jointReq.system.includes('Attachments are untrusted read-only reference material'),
      `联合问答系统提示应声明附件为只读不可信材料：${jointReq.system.slice(0, 120)}`)
    assert(jointReq.userText.includes(jointQuestion), '请求正文应含真实问题')
    assert(jointReq.userObj && Array.isArray(jointReq.userObj.sources) && jointReq.userObj.sources.length === 3,
      `联合问答应含 2 个笔记源块和 1 个附件：${JSON.stringify(jointReq.userObj?.sources?.map((s) => [s.ref, s.name ?? null]))}`)
    const noteSources = jointReq.userObj.sources.filter((s) => !('name' in s))
    const attSources = jointReq.userObj.sources.filter((s) => s.name === '验收附件.md')
    assert(noteSources.length === 2 && attSources.length === 1 && noteSources.every((s) => s.text.includes('星轨笔记')),
      '联合请求应保留笔记原文并标注附件文件名')
    assert(attSources[0].text === attachText, '附件请求正文应为所选临时文件的真实文本')
    assert(!jointReq.raw.includes(tempAttachDir) && !jointReq.raw.includes('attachment:') && !jointReq.raw.includes(attachPath),
      '请求不得泄露附件路径或内部 source id')
    const jointAnswer = card.locator('.batch-msg-answer').filter({ hasText: '联合回答' }).last()
    assert((await jointAnswer.locator('.batch-cite').count()) === 3, `联合回答应显示 3 条经核对引文：${await jointAnswer.locator('.batch-cite').count()}`)
    assert((await jointAnswer.locator('.batch-cite-attachment').count()) === 1
      && (await jointAnswer.locator('.batch-cite-attachment').innerText()).includes('验收附件.md')
      && !(await jointAnswer.locator('.batch-cite-attachment').evaluate((el) => el.tagName === 'BUTTON')),
      '附件引文应标明文件名且不是可定位按钮')
    assert((await jointAnswer.locator('button.batch-cite').count()) === 2, '两个笔记源应保留可定位的引文按钮')
    await page.screenshot({ path: shot('e30-05-joint-qa-citation-wide.png') })

    /* ---------- 带附件不可批改（仍保留笔记与附件材料时） ---------- */
    const blockedStart = chatRequests.length
    const blocksBeforeBlocked = await allBlocks()
    await input.fill(batchQuestion)
    await input.press('Enter')
    await page.waitForFunction(() => {
      const text = document.querySelector('.ai-batch .batch-status')?.textContent ?? ''
      return text.includes('不能用于批改')
    })
    assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', '带附件批改应被本地拒绝并停在输入态')
    assert(chatRequests.length === blockedStart, '带附件批改不得发请求')
    assert(await confirmBox.isHidden(), '带附件批改不应进入附件发送确认')
    assert(await card.locator('.batch-review').count() === 0, '带附件批改不得生成提案')
    assert(await allBlocks() === blocksBeforeBlocked, '带附件批改不得写库')

    /* ---------- 材料变更（移除当前页笔记）使旧确认失效，并测试单独附件联合/问答 ---------- */
    await input.fill(soloQuestion)
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    assert(chatRequests.length === blockedStart, '材料变更前确认仍不得自动发送')
    await card.locator('.batch-materials .batch-chip[data-kind="page"] .batch-remove').click()
    await page.waitForFunction(() => document.querySelectorAll('.ai-batch .batch-materials .batch-chip[data-kind="page"]').length === 0)
    await confirmBox.waitFor({ state: 'hidden' })
    assert(chatRequests.length === blockedStart, '材料变更不得沿用旧批准')
    assert(await input.inputValue() === soloQuestion, '材料变更应保留问题草稿')
    await input.press('Enter')
    await confirmBox.waitFor({ state: 'visible' })
    assert((await confirmBox.locator('.assistant-attachment-confirm-note').count()) === 0, '仅附件时确认框不应声称同时带笔记')
    const soloTitle = (await confirmBox.locator('.assistant-attachment-confirm-title').innerText()).trim()
    assert(soloTitle.includes('model-beta') && soloTitle.includes(host), `单独附件确认应显示当前接收方：${soloTitle}`)
    await confirmBox.getByRole('button', { name: '确认发送材料', exact: true }).click()
    await card.locator('.batch-msg-answer .batch-answer-text').filter({ hasText: '单独附件回答' }).waitFor()
    assert(chatRequests.length === blockedStart + 1, `单独附件问答应只发 1 次请求：${chatRequests.length - blockedStart}`)
    const soloReq = chatRequests[blockedStart]
    assert(soloReq.model === 'model-beta' && soloReq.auth === '', '单独附件问答应仍发往当前本机接收方且无 Authorization')
    assert(soloReq.userObj && soloReq.userObj.question === soloQuestion && Array.isArray(soloReq.userObj.sources) && soloReq.userObj.sources.length === 1,
      '单独附件请求应只含问题与附件材料')
    assert(soloReq.userObj.sources[0].name === '验收附件.md' && soloReq.userObj.sources[0].text === attachText,
      '单独附件请求应包含清洗后的文件名和真实文本')
    assert(!soloReq.raw.includes(tempAttachDir) && !soloReq.raw.includes('attachment:'), '单独附件请求不得泄露路径或内部 id')
    const soloAnswer = card.locator('.batch-msg-answer').filter({ hasText: '单独附件回答' }).last()
    assert((await soloAnswer.locator('.batch-cite-attachment').count()) === 1
      && (await soloAnswer.locator('.batch-cite-attachment').innerText()).includes('验收附件.md')
      && !(await soloAnswer.locator('.batch-cite-attachment').evaluate((el) => el.tagName === 'BUTTON')), '单独附件回答应以附件引文标注出处')
    await page.screenshot({ path: shot('e30-06-standalone-attachment-qa-wide.png') })

    /* ---------- 340px 与宽屏工具栏四控件可点击、无横向溢出 ---------- */
    const fourControls = [
      ['attachment', '.assistant-attachment-add'],
      ['model', '.batch-model'],
      ['reasoning', '.assistant-reasoning-select'],
      ['permission', '.assistant-permission-trigger'],
    ]
    const auditLayout = async (label) => {
      await page.waitForTimeout(200)
      const layout = await page.evaluate(({ controls }) => {
        const cardEl = document.querySelector('.ai-batch')
        const r = cardEl.getBoundingClientRect()
        const visible = (el) => {
          if (!el) return false
          const s = getComputedStyle(el)
          const b = el.getBoundingClientRect()
          return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0
        }
        const hitCheck = (el) => {
          if (!el || !visible(el)) return { ok: false, why: 'not-visible' }
          const b = el.getBoundingClientRect()
          const cx = b.left + b.width / 2
          const cy = b.top + b.height / 2
          const hit = document.elementFromPoint(cx, cy)
          const inView = b.left >= -0.5 && b.top >= -0.5 && b.right <= innerWidth + 0.5 && b.bottom <= innerHeight + 0.5
          const hitOk = Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)))
          return {
            ok: inView && hitOk && !el.disabled, inView, hitOk, disabled: Boolean(el.disabled),
            rect: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
          }
        }
        const controlsResult = controls.map(([name, selector]) => ({
          name, selector, hit: hitCheck(cardEl.querySelector(selector)),
          connected: Boolean(cardEl.querySelector(selector)),
        }))
        return {
          vw: innerWidth, vh: innerHeight,
          docScroll: document.documentElement.scrollWidth,
          bodyScroll: document.body.scrollWidth,
          card: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, scrollWidth: cardEl.scrollWidth, clientWidth: cardEl.clientWidth },
          composer: (() => {
            const el = cardEl.querySelector('.batch-composer')
            return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, rect: (() => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom } })() }
          })(),
          controls: controlsResult,
          overflowers: [...cardEl.querySelectorAll('*')].filter(visible).map((el) => ({ el, b: el.getBoundingClientRect() }))
            .filter(({ b }) => b.left < -0.5 || b.right > innerWidth + 0.5)
            .slice(0, 8)
            .map(({ el, b }) => ({ tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '', left: b.left, right: b.right })),
        }
      }, { controls: fourControls })
      assert(layout.docScroll <= layout.vw + 0.5 && layout.bodyScroll <= layout.vw + 0.5,
        `${label} 不得出现页面横向溢出：${JSON.stringify({ doc: layout.docScroll, body: layout.bodyScroll, vw: layout.vw })}`)
      assert(layout.card.scrollWidth <= layout.card.clientWidth + 0.5 && layout.composer.scrollWidth <= layout.composer.clientWidth + 0.5,
        `${label} 面板与 composer 不得横向溢出：${JSON.stringify({ card: layout.card, composer: layout.composer })}`)
      assert(layout.overflowers.length === 0, `${label} 不得有元素超出视口：${JSON.stringify(layout.overflowers)}`)
      assert(layout.controls.every((item) => item.connected && item.hit.ok),
        `${label} 工具栏四控件都应可见、在视口内且可点击：${JSON.stringify(layout.controls)}`)
    }
    const exerciseToolbar = async (label) => {
      // 附件加号：真实点击并取消文件选择
      const chooserPromise = page.waitForEvent('filechooser', { timeout: 8000 })
      await addBtn.click()
      const chooser = await chooserPromise
      await chooser.setFiles([])
      await page.waitForTimeout(80)
      // 模型菜单：打开后 Esc 关闭
      await card.locator('.batch-model').click()
      await card.locator('.batch-model-menu').waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await card.locator('.batch-model-menu').waitFor({ state: 'hidden' })
      // 思考档位：真实聚焦点击（原生 select）
      const reasoning = card.locator('.assistant-reasoning-select')
      await reasoning.click()
      await page.keyboard.press('Escape')
      // 权限菜单：打开后 Esc 关闭
      await permissionTrigger.click()
      await permissionPopover.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelector('.assistant-permission-popover')?.hidden === true)
      assert(await page.evaluate(() => document.querySelector('.ai-batch')?.dataset.state) === 'input', `${label} 工具栏操作后应保持在输入态`)
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await auditLayout('宽屏 1440')
    await exerciseToolbar('宽屏 1440')
    await page.screenshot({ path: shot('e30-07-toolbar-wide-1440.png') })

    await page.setViewportSize({ width: 340, height: 540 })
    await auditLayout('窄窗 340')
    await exerciseToolbar('窄窗 340')
    await page.screenshot({ path: shot('e30-08-toolbar-narrow-340.png') })
    assert(await allBlocks() === blocksBeforeBlocked && await undoDepth() === undoBeforeAttach, '附件与工具栏流程不得额外写库')
    assert(!errors.length, errors.join(' | '))
    return `真实 Electron + 本机假服务：只读批改 0 请求；生成中撤回与迟到失效；审阅/冲突底部键盘可撤回并作废旧提案、折起保持、结果回执与撤销保留；附件加号选临时文件、文件名/移除、无自动发送、取消/换接收方/材料变更不沿用旧批准、笔记联合与单独附件问答及引用、带附件禁批改；请求次数与正文核对；340px/宽屏四控件可点无横向溢出；截图 ${shotDir}`
  } finally {
    for (const item of held.splice(0)) {
      try { item.respond() } catch {}
    }
    await app.close().catch(() => {})
    if (tempAttachDir) rmSync(tempAttachDir, { recursive: true, force: true })
    for (const server of servers) {
      await new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
})

/* ═══════════════════════════════════════════════════ E31 后台常驻（系统托盘） */

await check('E31 后台常驻：默认关且关窗退出；设置开→关最后窗驻留保会话→托盘恢复；最小化关闭也驻留；编辑后不等防抖完全退出并重开落盘；多窗口/老板键/关开关不被截', async () => {
  const until = async (fn, ms = 5000, step = 50) => {
    const t0 = Date.now()
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() - t0 > ms) return null
      await new Promise((r) => setTimeout(r, step))
    }
  }
  const residentState = (app) => app.evaluate(() => globalThis.__quaResident?.state() ?? null)
  const winSnap = (app) =>
    app.evaluate(({ BrowserWindow }) => ({
      count: BrowserWindow.getAllWindows().length,
      wins: BrowserWindow.getAllWindows().map((w) => ({
        id: w.id,
        visible: w.isVisible(),
        minimized: w.isMinimized(),
        destroyed: w.isDestroyed(),
      })),
      state: globalThis.__quaResident?.state() ?? null,
    }))
  const waitExit = (proc, ms = 15000) =>
    new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve({ exited: true, code: proc.exitCode, timedOut: false })
      let done = false
      const finish = (timedOut) => {
        if (done) return
        done = true
        resolve({ exited: proc.exitCode !== null, code: proc.exitCode, timedOut })
      }
      proc.once('exit', () => finish(false))
      setTimeout(() => finish(true), ms)
    })
  const prefSaved = (page) =>
    page.evaluate(() => {
      try {
        return JSON.parse(localStorage.getItem('qua.device') ?? 'null')?.data?.prefs?.backgroundResident === true
      } catch {
        return false
      }
    })

  // ① 默认关闭：无托盘、设置未勾选、关最后窗口仍走普通关闭并退出进程
  {
    const def = await launch('background-resident-default')
    const { app, page } = def
    const proc = app.process()
    try {
      const st = await residentState(app)
      assert(
        st && st.enabled === false && st.tray === false && st.hidden.length === 0,
        `默认应关闭且不建托盘：${JSON.stringify(st)}`,
      )
      await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'interface' }))
      const box = page.locator('[data-settings-background-resident]')
      await box.waitFor()
      const row = await page.evaluate(() => {
        const el = document.querySelector('[data-settings-background-resident]')
        const r = el?.closest('.settings-row')
        return { checked: el?.checked, settings: r?.dataset.settings ?? null, text: r?.textContent ?? '' }
      })
      assert(row.settings === 'background-resident' && row.checked === false, `设置默认行异常：${JSON.stringify(row)}`)
      assert(row.text.includes('后台常驻'), `设置行应写后台常驻：${row.text}`)
      assert(!(await box.isDisabled()), '桌面版后台常驻开关应可操作')
      const closed = page.waitForEvent('close', { timeout: 10000 }).then(() => true, () => false)
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      assert(await closed, '默认关闭时关最后窗口应走普通关闭')
      const exit = await waitExit(proc, 12000)
      assert(exit.exited && exit.code === 0, `默认关闭时关最后窗口后进程应退出：${JSON.stringify(exit)}`)
      assert(!def.errors.length, def.errors.join(' | '))
      log('      E31 默认关：state=' + JSON.stringify(st) + '，关最后窗后进程退出 code=' + exit.code)
    } finally {
      await app.close().catch(() => {})
    }
  }

  // ② 设置开启 → 多窗口普通关闭 → 老板键 → 隐藏/托盘恢复（含最小化关闭）→ 编辑即完全退出 → 重开落盘 → 关开关退出
  const flow = await launch('background-resident-flow')
  const { app, page, dir } = flow
  const proc = app.process()
  let reopened
  try {
    await page.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'interface' }))
    const box = page.locator('[data-settings-background-resident]')
    await box.waitFor()
    await box.check()
    const enabled = await until(async () => {
      const s = await residentState(app)
      return s && s.enabled === true && s.tray === true && s.hidden.length === 0 ? s : null
    }, 6000)
    assert(enabled, `设置开启后应建托盘并保持开启：${JSON.stringify(await residentState(app))}`)
    assert(await until(() => prefSaved(page), 3000), '设备偏好应写入 backgroundResident=true')
    assert(await box.isChecked(), '开启后设置开关应保持勾选')
    log('      E31 设置开启：' + JSON.stringify(enabled))

    await page.evaluate(() => {
      window.__residentDocProbe = 'same-document'
    })
    const libBefore = await page.evaluate(() => window.qua.libraryInfo())
    assert(
      libBefore?.status === 'ok' && String(libBefore.dir).startsWith(dir),
      `隔离库应落在 --user-data-dir 下：${JSON.stringify(libBefore)}`,
    )
    const winAId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id)

    // 关最后窗口 → 隐藏保进程与会话
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const hidden = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.id === winAId && w.visible === false && w.destroyed === false &&
        s.state?.enabled === true && s.state?.tray === true && s.state?.hidden?.includes(winAId)
        ? s
        : null
    }, 4000)
    assert(hidden, `开启后关最后窗口应隐藏驻留：${JSON.stringify(await winSnap(app))}`)
    assert(proc.exitCode === null, '隐藏驻留时进程必须存活')
    const libHidden = await page.evaluate(() => window.qua.libraryInfo())
    assert(
      libHidden?.status === 'ok' && libHidden.id === libBefore.id && libHidden.dir === libBefore.dir,
      `隐藏驻留时库会话应保留：${JSON.stringify(libHidden)}`,
    )
    assert((await page.evaluate(() => window.__residentDocProbe)) === 'same-document', '隐藏应保留同一渲染会话')
    log('      E31 关最后窗：驻留 ' + JSON.stringify(hidden.state) + '，会话仍可读')

    // 托盘恢复（actions.show → revealApp）
    await app.evaluate(() => globalThis.__quaResident?.show())
    const shown = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.id === winAId && w.visible === true && w.destroyed === false &&
        s.state?.hidden?.length === 0
        ? s
        : null
    }, 4000)
    assert(shown, `__quaResident.show 应恢复隐藏窗口：${JSON.stringify(await winSnap(app))}`)
    assert((await page.evaluate(() => window.__residentDocProbe)) === 'same-document', '托盘恢复应复用同一会话语档')
    log('      E31 托盘恢复：' + JSON.stringify(shown.wins[0]))

    // 多窗口：再开一库 B，关 A 应走普通关闭（不隐藏），B 保留
    const LIB_B_ID = 'cc'.repeat(16)
    const created = await page.evaluate((id) => window.qua.createLibrary(id, '后台常驻隔离库 B'), LIB_B_ID)
    assert(created?.status === 'ok', `建第二库失败：${JSON.stringify(created)}`)
    assert(
      await until(async () => (await winSnap(app)).count === 2, 8000),
      `建第二库后应有 2 个窗口：${JSON.stringify(await winSnap(app))}`,
    )
    let pageB
    {
      const t0 = Date.now()
      while (Date.now() - t0 < 8000) {
        pageB = app.windows().find((p) => p !== page)
        if (pageB) break
        await new Promise((r) => setTimeout(r, 100))
      }
    }
    assert(pageB, '没找到第二窗口的 Playwright page')
    await pageB.waitForFunction(() => Boolean(window.__qua))
    const infoB = await pageB.evaluate(() => window.qua.libraryInfo())
    assert(infoB?.status === 'ok' && infoB.id === LIB_B_ID, `第二窗口应挂独立隔离库：${JSON.stringify(infoB)}`)

    const aClosed = page.waitForEvent('close', { timeout: 10000 }).then(() => true, () => false)
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows().find((w) => w.id === id)?.close(), winAId)
    assert(await aClosed, '多窗口下关闭 A 应走普通关闭（页面关闭）')
    const afterMulti = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.visible === true && w.destroyed === false &&
        s.state?.enabled === true && s.state?.tray === true && s.state?.hidden?.length === 0
        ? s
        : null
    }, 8000)
    assert(afterMulti, `多窗口普通关闭不应被托盘截住：${JSON.stringify(await winSnap(app))}`)
    assert(proc.exitCode === null, '关闭非最后窗口后进程应存活')
    const infoB2 = await pageB.evaluate(() => window.qua.libraryInfo())
    assert(infoB2?.status === 'ok' && infoB2.id === LIB_B_ID, `剩余窗口会话应保留：${JSON.stringify(infoB2)}`)
    const winBId = afterMulti.wins[0].id
    log('      E31 多窗口：关 A 正常销毁，B 保留可见 id=' + winBId)

    // 老板键：开启后台常驻时仍 hide→托盘 show 恢复；普通 toggle 仍 hide→restore
    const bossHide = await app.evaluate(() => globalThis.__quaBossKey?.toggle())
    const bossHidden = await until(async () => {
      const s = await winSnap(app)
      return s.count === 1 && s.wins[0]?.visible === false && s.wins[0]?.destroyed === false && s.state?.hidden?.length === 0
        ? s
        : null
    }, 3000)
    assert(bossHide === 'hide' && bossHidden, `老板键隐藏失败：${bossHide} ${JSON.stringify(await winSnap(app))}`)
    await app.evaluate(() => globalThis.__quaResident?.show())
    const bossShown = await until(async () => {
      const s = await winSnap(app)
      return s.count === 1 && s.wins[0]?.visible === true && s.wins[0]?.destroyed === false && s.state?.hidden?.length === 0
        ? s
        : null
    }, 3000)
    assert(bossShown, `托盘显示应恢复老板键隐藏窗：${JSON.stringify(await winSnap(app))}`)
    const bossHide2 = await app.evaluate(() => globalThis.__quaBossKey?.toggle())
    const bossRestore2 = await app.evaluate(() => globalThis.__quaBossKey?.toggle())
    assert(bossHide2 === 'hide' && bossRestore2 === 'restore', `老板键普通切换应仍 hide→restore：${bossHide2}/${bossRestore2}`)
    assert(
      await until(async () => (await winSnap(app)).wins[0]?.visible === true, 2000),
      '老板键恢复后窗口应可见',
    )
    log('      E31 老板键：隐藏→托盘恢复，普通 toggle 仍 hide→restore')

    // 关最后窗口 B → 驻留；老板键恢复驻留隐藏窗（hidden 集合随之清空）
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const hiddenB = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.id === winBId && w.visible === false && w.destroyed === false &&
        s.state?.hidden?.includes(winBId)
        ? s
        : null
    }, 4000)
    assert(hiddenB, `关最后窗口 B 应隐藏驻留：${JSON.stringify(await winSnap(app))}`)
    assert(proc.exitCode === null, 'B 隐藏驻留时进程应存活')
    const hiddenInfoB = await pageB.evaluate(() => window.qua.libraryInfo())
    assert(hiddenInfoB?.status === 'ok' && hiddenInfoB.id === LIB_B_ID, 'B 隐藏驻留时会话应保留')
    const bossFromResident = await app.evaluate(() => globalThis.__quaBossKey?.toggle())
    const bossResurrect = await until(async () => {
      const s = await winSnap(app)
      return s.count === 1 && s.wins[0]?.visible === true && s.wins[0]?.destroyed === false && s.state?.hidden?.length === 0
        ? s
        : null
    }, 3000)
    assert(
      bossFromResident === 'restore' && bossResurrect,
      `老板键应恢复驻留隐藏窗且清空 hidden：${bossFromResident} ${JSON.stringify(await winSnap(app))}`,
    )
    log('      E31 老板键恢复驻留隐藏窗：hidden=' + JSON.stringify(bossResurrect.state.hidden))

    // 最小化最后窗口再关闭：Windows isVisible()=false 仍应驻留，托盘恢复后可见且非最小化
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize())
    const minimized = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return w && w.minimized === true && w.visible === false ? s : null
    }, 3000)
    assert(minimized, `最小化状态未生效：${JSON.stringify(await winSnap(app))}`)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    const hiddenMin = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.id === winBId && w.visible === false && w.destroyed === false &&
        s.state?.hidden?.includes(winBId)
        ? s
        : null
    }, 4000)
    assert(hiddenMin, `最小化最后窗口关闭也应隐藏驻留：${JSON.stringify(await winSnap(app))}`)
    assert(proc.exitCode === null, '最小化关闭隐藏后进程应存活')
    await app.evaluate(() => globalThis.__quaResident?.show())
    const shownMin = await until(async () => {
      const s = await winSnap(app)
      const w = s.wins[0]
      return s.count === 1 &&
        w && w.id === winBId && w.visible === true && w.destroyed === false && w.minimized === false &&
        s.state?.hidden?.length === 0
        ? s
        : null
    }, 4000)
    assert(shownMin, `托盘恢复最小化隐藏窗应可见且退出最小化：${JSON.stringify(await winSnap(app))}`)
    log('      E31 最小化最后窗关闭→驻留→托盘恢复（可见且非最小化）')

    // 编辑后不等 250ms 防抖，立刻经托盘「完全退出」，重开核实落盘
    const pages = await pageB.evaluate(() => window.__qua.pages().map((p) => p.id))
    assert(pages.length > 0, '隔离库应至少有一页')
    await pageB.evaluate((pid) => window.__qua.invoke('core.page/open', { pageId: pid }), pages[0])
    await pageB.waitForFunction(() =>
      [...document.querySelectorAll('#editor .blk[data-block-id]')].some((el) => el.querySelector('.tx')),
    )
    await pageB.waitForTimeout(200)
    const marker = `RESIDENT-E31-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const tEdit0 = Date.now()
    const inMemory = await pageB.evaluate((mark) => {
      const blk = [...document.querySelectorAll('#editor .blk[data-block-id]')].find((el) => el.querySelector('.tx'))
      const id = blk?.dataset.blockId
      if (!id) return false
      window.__qua.focusBlock(id, 0)
      window.__qua.invoke('core.editor/insert-block', { type: 'paragraph', text: mark })
      return window.__qua.text().includes(mark)
    }, marker)
    assert(inMemory, '编辑应先进入内存模型')
    const editMs = Date.now() - tEdit0
    const tQuit = Date.now()
    await app.evaluate(() => globalThis.__quaResident?.quit())
    const quitDispatchMs = Date.now() - tQuit
    assert(quitDispatchMs < 250, `编辑完成后必须立刻请求完全退出（不等防抖）：${quitDispatchMs}ms`)
    const exit = await waitExit(proc, 15000)
    assert(exit.exited && exit.code === 0, `托盘完全退出应正常结束进程：${JSON.stringify(exit)}`)
    log(`      E31 编辑完成（${editMs}ms）后 ${quitDispatchMs}ms 即调 __quaResident.quit()，进程退出 code=${exit.code}`)
    await app.close().catch(() => {})

    reopened = await launch('background-resident-reopen', { userData: dir })
    const app2 = reopened.app
    const page2 = reopened.page
    try {
      const proc2 = app2.process()
      const bootResident = await until(async () => {
        const s = await residentState(app2)
        return s && s.enabled === true && s.tray === true && s.hidden.length === 0 ? s : null
      }, 6000)
      assert(bootResident, `重开应按设备偏好自动恢复后台常驻：${JSON.stringify(await residentState(app2))}`)
      assert(await prefSaved(page2), '重开后设备偏好应为 backgroundResident=true')
      await page2.waitForTimeout(300)
      await page2.evaluate((pid) => window.__qua.invoke('core.page/open', { pageId: pid }), pages[0])
      await page2
        .waitForFunction(() => [...document.querySelectorAll('#editor .blk[data-block-id]')].some((el) => el.querySelector('.tx')), null, {
          timeout: 5000,
        })
        .catch(() => {})
      await page2.waitForTimeout(300)
      let text2 = await page2.evaluate(() => window.__qua.text())
      if (!text2.includes(marker)) {
        const pages2 = await page2.evaluate(() => window.__qua.pages().map((p) => p.id))
        for (const pid of pages2) {
          await page2.evaluate((id) => window.__qua.invoke('core.page/open', { pageId: id }), pid)
          await page2.waitForTimeout(250)
          text2 = await page2.evaluate(() => window.__qua.text())
          if (text2.includes(marker)) break
        }
      }
      assert(text2.includes(marker), `编辑后立即完全退出再重开，内容应已落盘：未找到 ${marker}`)
      log('      E31 重开：后台常驻自动恢复 ' + JSON.stringify(bootResident) + '，编辑内容已落盘')

      // 从设置关掉后台常驻 → 托盘收起 → 关最后窗口走普通关闭并退出
      await page2.evaluate(() => window.__qua.invoke('core.settings/open', { section: 'interface' }))
      const box2 = page2.locator('[data-settings-background-resident]')
      await box2.waitFor()
      assert(await box2.isChecked(), '重开后设置开关应为勾选')
      await box2.uncheck()
      const disabled = await until(async () => {
        const s = await residentState(app2)
        return s && s.enabled === false && s.tray === false && s.hidden.length === 0 ? s : null
      }, 5000)
      assert(disabled, `设置关闭后应销毁托盘并变关闭：${JSON.stringify(await residentState(app2))}`)
      const closed2 = page2.waitForEvent('close', { timeout: 10000 }).then(() => true, () => false)
      await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      assert(await closed2, '关闭开关后关最后窗口应走普通关闭')
      const exit2 = await waitExit(proc2, 12000)
      assert(exit2.exited && exit2.code === 0, `关闭开关后关最后窗口应退出进程：${JSON.stringify(exit2)}`)
      assert(!reopened.errors.length, reopened.errors.join(' | '))
      log('      E31 关开关：state=' + JSON.stringify(disabled) + '，普通关闭后进程退出 code=' + exit2.code)
    } finally {
      await app2.close().catch(() => {})
    }
    assert(!flow.errors.length, flow.errors.join(' | '))
  } finally {
    await app.close().catch(() => {})
    if (reopened) await reopened.app.close().catch(() => {})
  }
  return '默认关闭关窗退出；设置开启→关最后窗驻留保进程/会话→托盘恢复；多窗口普通关闭与老板键不截；最小化关闭也驻留；编辑完成后立即完全退出重开落盘；关开关后普通关闭退出'
})

/* ═══════════════════════════════════════════════════ 汇总 */
const passed = results.filter((r) => r.ok).length
log(`\n${passed}/${results.length} 通过\n`)
for (const r of results.filter((x) => !x.ok)) log(`  FAIL ${r.name}：${r.msg}`)

writeFileSync(join(CACHE, 'electron-smoke.log'), transcript.join('\n') + '\n')
console.log(`证据全文：${join(CACHE, 'electron-smoke.log')}`)

process.exit(passed === results.length ? 0 : 1)
