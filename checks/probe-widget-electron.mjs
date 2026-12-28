/**
 * HTML 块的真机走查：iframe 文档框（不是 webview）→ 信任提示 → `window.qua` 桥 →
 * 代码改字不重问 → 文件/网址来源 → 相对资源、错误回显与持久化。
 *
 * 先 `build:test` 与 `build:electron`，再 `node checks/probe-widget-electron.mjs`；
 * 给 `QUA_SHOT=目录` 会顺手存图。窗口默认不露面，想看着它跑就给 `QUA_SHOW=1`。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-widget-'))
const site = join(dir, 'site')
mkdirSync(site, { recursive: true })
writeFileSync(join(site, 'index.html'), `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1 id="t">文件 HTML 块</h1><script src="app.js"></script></body></html>`)
writeFileSync(join(site, 'style.css'), `#t { color: rgb(12, 34, 56); }`)
writeFileSync(join(site, 'app.js'), `document.body.dataset.ran = '1'`)

let failed = 0
const check = (name, ok, got) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(got)}`}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const http = createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://local').pathname
  if (pathname === '/api') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, n: 42 }))
    return
  }
  if (pathname === '/remote.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><h1 id="remote">远程页</h1><script>window.remoteRan = true</script>')
    return
  }
  res.writeHead(404)
  res.end()
})
await new Promise((r) => http.listen(0, '127.0.0.1', r))
const PORT = http.address().port
const REMOTE = `http://127.0.0.1:${PORT}/remote.html?from=source`
const API = `http://127.0.0.1:${PORT}/api?limit=42`

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const quiet = process.env.QUA_SHOW ? [] : ['-r', join(ROOT, 'checks/quiet-window.cjs')]
const app = await _electron.launch({ args: [...quiet, ROOT, `--user-data-dir=${dir}`], env, timeout: 30_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  // 故意跑到 nope() 的那一帧会把脚本错误记成 pageerror；那是本探针要验证的错误回显
  page.on('pageerror', (e) => {
    if (!/nope is not defined/.test(e.message)) check('没有未捕获的错误', false, e.message)
  })
  await page.waitForFunction(() => Boolean(window.__qua))
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const shot = async (name) => {
    if (process.env.QUA_SHOT) await page.screenshot({ path: join(process.env.QUA_SHOT, `${name}.png`), animations: 'disabled' })
  }
  const frameOf = (prefix) => page.frames().find((f) => f.url().startsWith(prefix))
  const waitFrame = async (prefix, ms = 6000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const f = frameOf(prefix)
      if (f) return f
      await sleep(60)
    }
    return null
  }
  const widget = () => page.locator('#editor .blk:has(.blk-widget)').first()
  const iframeH = () => page.locator('#editor .blk-widget-guest').evaluate((el) => Math.round(el.getBoundingClientRect().height))
  const SELECT_ALL = process.platform === 'darwin' ? 'Meta+A' : 'Control+A'
  const writeCode = async (code) => {
    await page.locator('#editor .blk-widget .blk-sql-act[aria-label="编辑代码"]').click()
    await page.locator('#editor .blk-code-edit .cm-content').waitFor()
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.insertText(code)
    await page.keyboard.press('Escape')
  }
  const allow = () => page.locator('#editor .blk-widget-allow', { hasText: '允许运行' }).click()
  const visibleBlockText = (text) => page.waitForFunction((t) => document.querySelector('#editor')?.textContent?.includes(t) === true, text)

  await invoke('core.page/create', { name: 'HTML 块走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  for (const line of ['苹果一号', '苹果二号']) {
    await page.keyboard.type(line)
    await page.keyboard.press('Enter')
  }
  await page.keyboard.type('/html')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  const asked = await page.locator('#editor .blk-ask-input').waitFor().then(() => true, () => false)
  check('斜杠插入：空块先给 AI 输入与来源选择', asked)
  await page.locator('#editor .blk-widget-empty .blk-ask-hand').first().click()
  await page.locator('#editor .blk-code-edit .cm-content').waitFor()
  await page.keyboard.insertText(`<style>h3{margin:0 0 8px}b{font-size:24px}</style><h3>苹果</h3><b id="n">…</b><script>
window.ran = true
async function draw() {
  const rows = await qua.query("SELECT id, text FROM blocks WHERE text LIKE :p ORDER BY text", { p: '苹果%' })
  n.textContent = rows.length
  window.rows = rows
}
qua.onChange(draw); draw()
qua.fetch(${JSON.stringify(API)}).then(r => { window.api = JSON.parse(r.text); window.fetchShape = Object.keys(r).sort() })
qua.storage.set('k', { n: 7 }); window.stored = qua.storage.get('k')
</script>`)
  await page.keyboard.press('Escape')
  await page.locator('#editor .blk-widget-allow').waitFor()
  check('允许前只有提示、没有 iframe', (await page.locator('#editor .blk-widget-guest').count()) === 0 && (await page.locator('webview').count()) === 0)
  await shot('widget-locked')

  await allow()
  const f1 = await waitFrame('qua-widget:')
  check('允许后是 iframe 文档（不是 webview）', f1 !== null && (await page.locator('#editor .blk-widget-guest').count()) === 1 && (await page.locator('webview').count()) === 0)
  if (f1) {
    await f1.waitForFunction(() => Array.isArray(window.rows) && window.rows.length === 2)
    check('iframe 里查得到笔记，带参数', (await f1.evaluate(() => window.rows.length)) === 2)
    check('qua.fetch 经宿主代发（带查询参数、跨域也不受 CORS 限制）', (await f1.waitForFunction(() => window.api?.n === 42).then(() => f1.evaluate(() => window.api.n)).catch(() => null)) === 42)
    const fetchShape = await f1.evaluate(() => window.fetchShape)
    check('qua.fetch 返回形状与技能说明一致', ['headers', 'ok', 'status', 'statusText', 'text', 'truncated'].every((k) => fetchShape?.includes(k)), fetchShape)
    const badFetch = await f1.evaluate(() => window.qua.fetch('/api').then(() => 'resolved', (e) => (e && e.message) || String(e)))
    check('qua.fetch 拒相对路径：错误说清完整 http(s) 地址且不露 IPC 包装', badFetch.includes('完整的 http(s) 地址') && !badFetch.includes('Error invoking remote method') && !badFetch.includes('qua:widget/fetch'), badFetch)
    const netErr = await f1.evaluate(() => window.qua.fetch('http://127.0.0.1:1/nope').then(() => 'resolved', (e) => (e && e.message) || String(e)))
    check('qua.fetch 网络失败也不露 IPC 包装', netErr.length > 0 && !netErr.includes('Error invoking remote method') && !netErr.includes('qua:widget/fetch'), netErr)
    check('按块 JSON 存储可读回', (await f1.evaluate(() => window.stored?.n)) === 7)
    const pageColor = await page.evaluate(() => {
      const p = document.createElement('i')
      p.style.color = 'var(--ui-text)'
      document.body.append(p)
      const c = getComputedStyle(p).color
      p.remove()
      return c
    })
    check('外观跟着应用 token', (await f1.evaluate(() => getComputedStyle(document.body).color)) === pageColor)
    await f1.waitForFunction(() => document.body.getBoundingClientRect().height > 60)
    const h = await page.locator('#editor .blk-widget-guest').evaluate((el) => Math.round(el.getBoundingClientRect().height))
    check('高度由内容撑开', h > 60, h)
    // 改 HTML 块的标题不应重建行身体：iframe 不刷新、身体宿主还是同一个节点
    const titleBlockId = await widget().getAttribute('data-block-id')
    await f1.evaluate(() => { window.__titleMarker = 'keep' })
    await page.evaluate((id) => {
      window.__widgetHostBefore = document.querySelector('#editor .blk:has(.blk-widget) > .blk-code-host')
      window.__qua.focusBlock(id, 0)
    }, titleBlockId)
    await page.keyboard.type('标题')
    await page.waitForTimeout(300)
    const titleEdit = await page.evaluate(() => {
      const row = document.querySelector('#editor .blk:has(.blk-widget)')
      return {
        sameHost: row?.querySelector(':scope > .blk-code-host') === window.__widgetHostBefore,
        title: row?.querySelector(':scope > .blk-flow > .tx')?.textContent ?? '',
        hidden: row?.dataset.nameHidden ?? '',
      }
    })
    const titleMarker = await f1.evaluate(() => window.__titleMarker).catch(() => null)
    check('编辑标题不重挂 iframe 与身体宿主', titleMarker === 'keep' && titleEdit.sameHost && titleEdit.title.includes('标题') && titleEdit.hidden === '', { titleMarker, ...titleEdit })
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
    const rowId = await f1.evaluate(async () => (await qua.query("SELECT id FROM blocks WHERE text = '苹果一号'"))[0]?.id)
    const readBack = await f1.evaluate((id) => qua.read(id), rowId)
    check('qua.read 读得到块', readBack?.id === rowId, readBack)
    await page.locator('#editor .blk-flow', { hasText: '苹果二号' }).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type('改')
    const changed = await f1
      .waitForFunction(() => window.rows?.some((r) => String(r.text).includes('改')))
      .then(() => true)
      .catch(() => false)
    check('笔记变了，HTML 块自己重查', changed)
    const blockId = await widget().getAttribute('data-block-id')
    // 结构性写入会重画行、拆掉这一帧；命令本身先落盘，这里只等笔记出现新块
    await f1.evaluate((id) => qua.run('core.editor/insert-block', { blockId: id, text: '来自 HTML 块', reuseBlank: false }), blockId).catch(() => null)
    await visibleBlockText('来自 HTML 块')
    check('qua.run 走命令面写入笔记', true)
    await shot('widget-run')
  }

  // 改代码不重问：同一块＋代码来源的信任键没变
  await writeCode(`<p id="v2">改过了</p><script>window.v2 = 1</script>`)
  await page.waitForTimeout(300)
  check('改代码不用重新允许', (await page.locator('#editor .blk-widget-allow').count()) === 0)
  const f2 = await waitFrame('qua-widget:')
  check('改过的代码直接运行', f2 !== null && (await f2.waitForFunction(() => window.v2 === 1).then(() => true).catch(() => false)))

  // 高度：很高的内容封顶并在框内滚动；很矮的内容有可用下限
  const vh = await page.evaluate(() => window.innerHeight)
  await writeCode(`<div style="height:3000px"></div>`)
  const fTall = await waitFrame('qua-widget:')
  await page.waitForTimeout(300)
  const tallH = await iframeH()
  const scrolls = fTall ? await fTall.evaluate(() => document.documentElement.scrollHeight > document.documentElement.clientHeight + 500) : false
  check('很高的内容封顶并在框内滚动', tallH <= Math.round(vh * 0.7) + 2 && tallH >= Math.round(vh * 0.5) && scrolls, { tallH, vh, scrolls })
  await writeCode('<p>x</p>')
  await page.waitForTimeout(300)
  const smallH = await iframeH()
  check('很矮的内容有可用下限', smallH >= 64 && smallH <= 120, smallH)

  // 运行期错误回显 + AI 修入口
  await writeCode(`<script>nope()</script>`)
  await page.waitForFunction(() => /nope is not defined/.test(document.querySelector('#editor .blk-widget .blk-sql-note')?.textContent ?? ''))
  check('运行期错误说清楚并给「让 AI 改」', await page.locator('#editor .blk-widget .blk-sql-fix').isVisible())
  await writeCode(`<p id="ok">ok</p><script>window.ok = 1</script>`)
  await page.waitForTimeout(300)

  // 停用 → 重新允许；信任重开后还在
  await page.locator('#editor .blk-widget .blk-sql-act[aria-label^="停用"]').click()
  await page.locator('#editor .blk-widget-allow').waitFor()
  check('停用立刻拆掉 iframe、回到提示', (await page.locator('#editor .blk-widget-guest').count()) === 0)
  await allow()
  const f3 = await waitFrame('qua-widget:')
  check('重新允许后跑起来', f3 !== null && (await f3.waitForFunction(() => window.ok === 1).then(() => true).catch(() => false)))
  await page.waitForTimeout(700)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua))
  if ((await page.locator('#editor .blk-widget').count()) === 0) {
    const pageId = await page.evaluate(() => window.__qua.pages().find((p) => p.title === 'HTML 块走查')?.id)
    await invoke('core.page/open', { pageId })
  }
  const f4 = await waitFrame('qua-widget:')
  check('重开应用不用再点允许', f4 !== null && (await page.locator('#editor .blk-widget-allow').count()) === 0)

  // 文件来源：选本地文件（patch 主进程 dialog），相对 CSS/JS 照常
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, join(site, 'index.html'))
  await page.locator('#editor .blk-widget .blk-sql-act[data-kind]').click()
  await page.locator('#editor .blk-widget-source-tab[data-kind="file"]').click()
  await page.locator('#editor .blk-widget-source-row:not([hidden]) button').click()
  await page.locator('#editor .blk-widget-allow').waitFor()
  await allow()
  const ff = await waitFrame('qua-widget:')
  const fileOk = ff ? await ff.waitForFunction(() => document.body.dataset.ran === '1' && document.querySelector('#t')?.textContent === '文件 HTML 块').then(() => true).catch(() => false) : false
  check('本地 HTML 文件来源能加载相对 CSS/JS', fileOk && ff !== null && (await ff.evaluate(() => getComputedStyle(document.querySelector('#t')).color)) === 'rgb(12, 34, 56)')

  // 网址来源：iframe 直接加载远程页，不给桥；换目标要重新确认
  await page.locator('#editor .blk-widget .blk-sql-act[data-kind]').click()
  await page.locator('#editor .blk-widget-source-tab[data-kind="url"]').click()
  await page.locator('#editor .blk-widget-source-input').fill(REMOTE)
  await page.locator('#editor .blk-widget-source-row:not([hidden]) button').click()
  await page.locator('#editor .blk-widget-allow').waitFor()
  check('换来源目标要重新确认', await page.locator('#editor .blk-widget-allow').isVisible())
  await allow()
  const fr = await waitFrame(`http://127.0.0.1:${PORT}/`)
  const remoteOk = fr ? await fr.waitForFunction(() => window.remoteRan === true && document.querySelector('#remote')?.textContent === '远程页').then(() => true).catch(() => false) : false
  check('网址来源在 iframe 里打开', remoteOk && (await fr.evaluate(() => typeof window.qua)) === 'undefined')
  await shot('widget-url')

  // 外站量不到内容高：自动高度是默认档（不是 48px 细条）；拖底边调高并持久化
  const urlH0 = await iframeH()
  check('网址默认高度是可用的一档', urlH0 >= 150, urlH0)
  const handle = page.locator('#editor .blk-widget-resize')
  const hb = await handle.boundingBox()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2 + 90, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(200)
  const urlH1 = await iframeH()
  check('拖动底边调高', urlH1 >= urlH0 + 70 && urlH1 <= urlH0 + 110 && (await page.locator('#editor .blk-widget').getAttribute('data-size')) === 'fixed', { urlH0, urlH1 })
  await page.waitForTimeout(700)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua))
  if ((await page.locator('#editor .blk-widget').count()) === 0) {
    const pageId = await page.evaluate(() => window.__qua.pages().find((p) => p.title === 'HTML 块走查')?.id)
    await invoke('core.page/open', { pageId })
  }
  const fr2 = await waitFrame(`http://127.0.0.1:${PORT}/`)
  await page.waitForTimeout(250)
  const urlH2 = await iframeH()
  check('拖出的高度重开后还在', fr2 !== null && Math.abs(urlH2 - urlH1) <= 2 && (await page.locator('#editor .blk-widget').getAttribute('data-size')) === 'fixed', { urlH1, urlH2 })
  const hb2 = await handle.boundingBox()
  await page.mouse.dblclick(hb2.x + hb2.width / 2, hb2.y + hb2.height / 2)
  await page.waitForTimeout(250)
  const urlH3 = await iframeH()
  check('双击恢复自动高度', Math.abs(urlH3 - urlH0) <= 2 && (await page.locator('#editor .blk-widget').getAttribute('data-size')) === 'auto', { urlH0, urlH3 })
} finally {
  await app.close()
  http.close()
}
rmSync(dir, { recursive: true, force: true })
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
