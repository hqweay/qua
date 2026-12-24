/**
 * 探针（真 Electron）：镜像里打列表记号、↑↓ 进出引用行保列、图注在图下方、右键顶层行数、便签落库。
 * 跑法：先起带测试面的 vite（`VITE_QUA_TEST=1 vite --host 127.0.0.1`）与 `node scripts/build-electron.mjs`，
 * 再 `KB_DEV_SERVER_URL=http://127.0.0.1:5180/ node checks/probe-editing-electron.mjs`；不给地址就用 `dist`。
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { journalId, todayISO } from '../src/core/identity/journal.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-editing-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
  await page.evaluate(() => window.__qua.quiet(true))
  const invoke = (n, a = {}) => page.evaluate(([x, y]) => void window.__qua.invoke(x, y), [n, a])
  const settle = (ms = 200) => page.waitForTimeout(ms)
  const open = async (name) => {
    await invoke('core.tab/new')
    await invoke('core.page/create', { name })
    await settle()
    await page.evaluate(() => window.__qua.focusBlock(window.__qua.__editor.doc.roots[0].children[0].id, 0))
  }
  const kids = () => page.evaluate(() => window.__qua.__editor.doc.roots[0].children.map((b) => b.id))

  await open('镜像页')
  await page.keyboard.type('源块')
  await page.keyboard.press('Enter')
  await page.keyboard.type('子行')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Shift+Tab')
  await settle()
  const ids = await kids()
  await invoke('core.embed/insert', { blockId: ids.at(-1), targetId: ids[0], view: 'mirror' })
  await settle(400)
  await page.locator('#editor .embed-mirror .tx', { hasText: '源块' }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('1. 甲', { delay: 15 })
  await settle()
  const mirror = await page.evaluate(() => [...document.querySelectorAll('#editor .embed-mirror .blk')].map((e) => `${e.dataset.style ?? ''}:${e.querySelector('.tx').textContent}`))
  check(mirror.includes('ol:甲'), `镜像里打 \`1. \` 应当场变编号且不留记号：${mirror}`)

  await open('引用页')
  for (const [i, line] of ['目标块', '第一行', '引', '第三行'].entries()) {
    if (i) await page.keyboard.press('Enter')
    await page.keyboard.type(line)
  }
  await settle()
  const rows = await kids()
  await page.evaluate((r) => window.__qua.__editor.clip.pasteRefsAt({ blockId: r[2], offset: 0, cut: { from: 0, to: 1 } }, { ids: [r[0]] }), rows)
  await settle(400)
  await page.locator('#editor .tx', { hasText: '第三行' }).click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await settle(80)
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('ArrowUp')
    await settle(100)
  }
  const at = await page.evaluate(() => [window.__qua.__editor.sel?.hBlock, window.__qua.__editor.sel?.hOff])
  check(at[0] === rows[1] && at[1] === 1, `越过引用行应落在上一行同一列：${at} ≠ ${rows[1]},1`)
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp')
  await settle(100)
  check(await page.evaluate((id) => window.__qua.__editor.sel?.hBlock === id, rows[0]), '第一行再往上光标应留在原地')

  await page.locator(`#editor .blk[data-block-id="${rows[1]}"] .marker`).click({ button: 'right' })
  await settle()
  const top = await page.locator('.layer:not(.layer-sub) .layer-item').count()
  check(top > 0 && top <= 10, `普通块右键顶层不超过 10 行：${top}`)
  await page.keyboard.press('Escape')

  await open('图片页')
  await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 300
    c.height = 160
    c.getContext('2d').fillRect(0, 0, 300, 160)
    const bytes = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (x) => x.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], 'a.png', { type: 'image/png' }))
    document.querySelector('#editor').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  const figure = page.locator('#editor .blk[data-figure]')
  await figure.locator('img').hover()
  await figure.locator('.tx').click()
  await page.keyboard.type('图注')
  await settle()
  const gap = await figure.evaluate((el) => el.querySelector('.tx').getBoundingClientRect().top - el.querySelector('img').getBoundingClientRect().bottom)
  check(gap >= 0 && gap < 24, `说明应在图的正下方：${gap}`)

  await invoke('core.note/quick')
  let note
  for (let i = 0; i < 80 && !note; i++) {
    note = app.windows().find((w) => w.url().includes('capture=1'))
    await settle(100)
  }
  check(Boolean(note), '快捷录入小窗应打开')
  check(!(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+N'))), '便签默认不占系统级快捷键')
  if (note) {
    await note.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
    await note.waitForSelector('#capture .blk')
    await settle(400)
    const blockId = await note.evaluate(() => document.querySelector('#capture .blk')?.dataset.blockId ?? '')
    check(blockId !== '', '快捷录入面应直接渲染一个真实块')
    await note.locator('#capture .blk').first().click({ position: { x: 120, y: 14 } })
    await note.keyboard.type('便签探针一')
    await settle(500)
    const today = journalId(todayISO())
    const saved = await page.evaluate(([id, day]) => {
      const q = window.__qua
      const inJournal = q.__editor.store.find(day)?.children.some((c) => c.id === id && !c.props?._deletedAt) === true
      const text = q.allBlocks().find((b) => b.id === id)?.text ?? ''
      return { inJournal, text }
    }, [blockId, today])
    check(saved.inJournal, '快捷录入写进今日日志下的块')
    check(saved.text === '便签探针一', `录入内容进入块正文：${JSON.stringify(saved.text)}`)
    let noteFile = ''
    try {
      noteFile = readFileSync(join(dir, 'quick-note.json'), 'utf8')
    } catch {}
    check(!noteFile.includes('便签探针'), '不再把正文写进本机草稿文件')
    await page.evaluate(() => window.__qua.invoke('core.view/set-theme-preset', { variant: 'light', themeId: 'paper-light' }))
    await settle(300)
    const raised = (w) => w.evaluate(() => {
      const el = document.createElement('div')
      el.style.background = 'var(--ui-surface-raised)'
      document.body.append(el)
      const color = getComputedStyle(el).backgroundColor
      el.remove()
      return color
    })
    check((await raised(note)) === (await raised(page)), `快捷录入小窗跟着应用的主题：${await raised(note)} / ${await raised(page)}`)
    const paperBg = await note.evaluate(() => getComputedStyle(document.querySelector('#capture .capture-paper')).backgroundColor)
    check(paperBg !== 'rgba(0, 0, 0, 0)' && paperBg !== 'transparent', `快捷录入纸张不透明：${paperBg}`)
    await note.locator('.capture-close').click()
    await settle(500)
  }
} catch (e) {
  failed++
  console.error(`FAIL ${String(e).slice(0, 500)}`)
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
}
console.log(failed ? `${failed} 条失败` : '编辑手感探针全部通过')
process.exitCode = failed ? 1 : 0
