/** 真机回归：运行 build:test 和 build:electron 后，单独执行本脚本。不碰桌面的正式库。 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { setPriority, tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const work = mkdtempSync(join(tmpdir(), 'qua-card-review-'))
const profile = join(work, 'profile')
const library = join(work, 'library')
const env = { ...process.env }
delete env.KB_DEV_SERVER_URL
delete env.ELECTRON_RUN_AS_NODE
try { setPriority(19) } catch { /* 某些平台不提供进程优先级。 */ }
let app, page
let passed = false
const errors = []

async function boot() {
  app = await _electron.launch({
    args: [root, '--user-data-dir=' + profile, '--qua-data-dir=' + library, '--disable-gpu', '--disable-background-networking'],
    env, timeout: 45000,
  })
  page = await app.firstWindow()
  const info = await app.evaluate(({ app }) => ({
    profile: app.getPath('userData'), library: process.argv.find((a) => a.startsWith('--qua-data-dir=')),
    pids: app.getAppMetrics().map((p) => p.pid),
  }))
  assert.equal(resolve(info.profile), profile)
  assert.equal(info.library, '--qua-data-dir=' + library)
  for (const pid of info.pids) try { setPriority(pid, 19) } catch { /* 已退出的渲染进程。 */ }
  page.on('pageerror', (e) => errors.push(e.message))
  await page.clock.install({ time: new Date(2026, 11, 26, 12) })
  await page.reload()
  await page.waitForFunction(() => !!window.__qua)
  await page.evaluate(() => window.__qua.setTheme('dark'))
}

const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 8000 })
const face = (name) => wait((f) => document.querySelector('.card-review')?.dataset.face === f, name)
const open = () => invoke('core.card/open', { place: 'float' })
const bounds = () => page.locator('.card-window').boundingBox()
const setSize = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => {
  const win = BrowserWindow.getAllWindows()[0]
  if (win.isMaximized()) win.unmaximize()
  win.setContentSize(w, h)
}, [w, h])
const reviews = () => page.evaluate(() => window.__qua.allBlocks().flatMap((b) => b.props?._reviews ?? []))
const halt = async () => { await app?.close(); app = undefined }
const screenshot = async (name) => {
  if (process.env.QUA_QA_SHOT_DIR) await page.locator('.card-window').screenshot({ path: join(process.env.QUA_QA_SHOT_DIR, name + '.png') })
}
const disk = (plainBlock) => {
  const file = readdirSync(library, { recursive: true, withFileTypes: true }).find((d) => d.isFile() && d.name === 'qua.db')
  assert.ok(file)
  const db = new DatabaseSync(join(file.parentPath, file.name), { readOnly: true })
  try {
    if (plainBlock) {
      const row = db.prepare('SELECT content FROM Block WHERE id = ?').get(plainBlock)
      assert.deepEqual(JSON.parse(row.content), [{ t: 'text', v: '题目答案' }], '取消卡片只移除箭头，正文原样落盘')
    }
    return db.prepare("SELECT value FROM BlockProperty WHERE name='_reviews'").all().flatMap((r) => JSON.parse(r.value))
  }
  finally { db.close() }
}

try {
  await boot()
  await setSize(1220, 830)
  await invoke('core.page/create', { name: 'QA flash cards' })
  await wait(() => {
    const id = window.__qua.snapshot().activeId
    return window.__qua.allBlocks().some((b) => b.id === id && b.text === 'QA flash cards') &&
      document.querySelector(`#editor .sec[data-sec="${id}"] .blk[data-depth="1"]`)
  })
  const arrowRow = page.locator('#editor .blk[data-depth="1"]').last()
  const arrowBlock = await arrowRow.getAttribute('data-block-id')
  assert.ok(arrowBlock)
  const caret = (off) => page.evaluate(([id, off]) => {
    const ed = window.__qua.__editor
    ed.focusSelf()
    ed.setSel({ aBlock: id, hBlock: id, aOff: off, hOff: off })
  }, [arrowBlock, off])
  await caret(0)
  await page.keyboard.type('题目》》答案')
  await wait((id) => {
    const row = document.querySelector(`#editor .blk[data-block-id="${id}"]`)
    return Boolean(row?.querySelector(':scope > .blk-cards') && document.querySelector('#editor [data-card-badge]') && document.querySelector('.pin-btn[data-count="1"]'))
  }, arrowBlock)
  await caret(3)
  await page.keyboard.press('Backspace')
  assert.equal(await arrowRow.locator('.tx').innerText(), '题目答案')
  assert.equal(await arrowRow.locator(':scope > .blk-cards').count(), 0)

  await page.keyboard.type('12345678', { delay: 100 })
  assert.equal(await page.locator('#editor [data-card-badge], .pin-btn[data-count="1"]').count(), 0, '连续输入时不等停笔才清理角标')
  assert.equal(await arrowRow.locator('.tx').innerText(), '题目12345678答案')
  assert.equal(await arrowRow.locator(':scope > .blk-cards').count(), 0)

  await invoke('core.history/undo')
  await wait((id) => window.__qua.allBlocks().some((b) => b.id === id && b.text === '题目答案'), arrowBlock)
  await invoke('core.history/undo')
  await wait((id) => window.__qua.__editor.store.find(id)?.content.some((r) => r.t === 'card') === true, arrowBlock)
  await wait(() => Boolean(document.querySelector('#editor [data-card-badge]') && document.querySelector('.pin-btn[data-count="1"]')))
  await arrowRow.locator(':scope > .blk-cards').click()
  await page.locator('.card-panel').getByRole('button', { name: /取消箭头卡|Remove card arrow/ }).click()
  await arrowRow.locator(':scope > .blk-cards').waitFor({ state: 'detached' })
  await wait(() => !document.querySelector('#editor [data-card-badge]') && !document.querySelector('.pin-btn[data-count="1"]'))

  await caret(4)
  await page.keyboard.press('Enter')
  for (let i = 1; i <= 4; i++) {
    await page.keyboard.type('QA' + i + '>>answer' + i)
    await page.keyboard.press('Enter')
  }
  await page.keyboard.type('SourceXYZ')
  const all = await page.evaluate(() => window.__qua.allBlocks())
  const first = all.find((r) => r.text === 'QA1answer1')?.id
  const source = all.find((r) => r.text === 'SourceXYZ')?.id
  assert.ok(first && source)
  await invoke('core.notes/create', { blockId: first })
  await page.locator('.popover .card-note-links summary').waitFor()
  await page.keyboard.type('QA note XYZ')
  await page.keyboard.press('Escape')
  const note = await page.evaluate(() => window.__qua.allBlocks().find((r) => r.text === 'QA note XYZ')?.id)
  assert.ok(note)
  await page.locator('#editor .blk[data-block-id="' + source + '"] .blk-flow').first().click()
  await page.keyboard.press('End')
  await page.evaluate((id) => window.__qua.__editor.insert.insertRef({ to: id, label: 'QA note XYZ' }), note)
  await wait((id) => !!document.querySelector('#editor [data-ref-to="' + id + '"]'), note)

  await open()
  await face('question')
  await page.locator('.card-tool').filter({ hasText: /编辑|Edit/i }).click()
  await page.locator('.card-edit [contenteditable=true]').waitFor()
  await page.keyboard.press('End')
  await page.keyboard.type('ED1234')
  assert.equal((await reviews()).length, 0, '编辑数字不能评分')
  await page.keyboard.press('Escape')
  await face('question')
  await wait((id) => window.__qua.allBlocks().some((b) => b.id === id && b.text.includes('ED1234')), first)
  await page.locator('.card-tool[data-act=notes]').click()
  const links = page.locator('.card-notes .card-note-links')
  await links.locator('summary').waitFor()
  assert.notEqual(await links.getAttribute('open'), null)
  const row = links.locator('[data-block-id="' + source + '"]').first()
  await row.waitFor()
  await screenshot('note-backlinks')
  await row.locator('.tx').first().click()
  await wait((id) => window.__qua.snapshot().activeId === id && !document.querySelector('.card-veil:not(.is-out)'), source)

  await open()
  await face('question')
  await page.waitForTimeout(250) // 等入场动效结束再测实际位置。
  const before = await bounds()
  const grip = await page.locator('.card-head-gap').boundingBox()
  assert.ok(grip.height >= 20 && grip.width >= 24)
  const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 115, y + 80, { steps: 8 })
  await page.mouse.up()
  const moved = await bounds()
  assert.ok(Math.abs(moved.x - before.x - 115) < 2 && Math.abs(moved.y - before.y - 80) < 2)
  await page.keyboard.press('Escape')
  await page.locator('.card-veil').waitFor({ state: 'detached' })
  await open()
  await face('question')
  const legal = await bounds()
  assert.ok(Math.abs(legal.x - moved.x) <= 1 && Math.abs(legal.y - moved.y) <= 1)
  await setSize(890, 610)
  await wait(() => {
    const r = document.querySelector('.card-window').getBoundingClientRect()
    return Math.abs(r.x * 2 + r.width - innerWidth) <= 2 && Math.abs(r.y * 2 + r.height - innerHeight) <= 2
  })
  const centered = await bounds()
  await screenshot('review-centered')

  for (let g = 1; g <= 4; g++) {
    await face('question')
    assert.ok((await page.locator('.card-front').innerText()).includes('QA' + g))
    await page.locator('.card-main').click()
    await face('answer')
    if (g === 1) {
      const text = page.locator('.card-body > .card-live-edit [data-block-id="' + first + '"] .tx').first()
      await text.waitFor()
      await text.click()
      await page.keyboard.press('End')
      await page.keyboard.insertText('直编1234')
      assert.equal((await reviews()).length, 0)
      await page.keyboard.press('Escape')
      await wait((id) => window.__qua.allBlocks().some((b) => b.id === id && b.text.includes('直编1234')), first)
    }
    await page.locator('.card-grade').nth(g - 1).evaluate((b) => { b.click(); b.click(); b.click() })
    await face(g === 4 ? 'done' : 'question')
    assert.equal((await reviews()).length, g, '连点不多记、不跳过下一张')
  }
  await page.locator('.card-next-due').waitFor()
  await screenshot('review-saved')
  await page.keyboard.press('Escape')
  await page.locator('.card-veil').waitFor({ state: 'detached' })
  await open()
  await face('done')
  await halt()
  const saved = disk(arrowBlock)
  assert.deepEqual(saved.map((r) => r.grade).sort(), [1, 2, 3, 4])
  assert.equal(new Set(saved.map((r) => r.id)).size, 4)
  await boot()
  await setSize(890, 610)
  await open()
  await face('done')
  const restored = await bounds()
  assert.ok(Math.abs(restored.x - centered.x) <= 2 && Math.abs(restored.y - centered.y) <= 2)
  const due = saved.find((r) => r.grade === 1).after.due
  await page.clock.fastForward(Math.max(1, due - await page.evaluate(() => Date.now()) + 500))
  await page.locator('.card-done-acts .card-main').click({ timeout: 6000 })
  await face('question')
  assert.ok((await page.locator('.card-front').innerText()).includes('QA1'))
  assert.equal(disk().length, 4, '到期展示不等于评分')
  await page.locator('.card-main').click()
  await face('answer')
  const live = page.locator('.card-body .card-live-edit .tx').first()
  await live.click()
  await live.locator('[data-atom-kind="card"]').evaluate((atom) => {
    const range = document.createRange()
    range.selectNode(atom)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Escape')
  await face('done')
  assert.equal((await reviews()).length, 4, '复习中取消当前卡时不追加评分')
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS: arrow removal, counts, undo, panel, source edit, note backlinks, drag/resize/restore, 4 durable grades, no early requeue, due-time wake, live removal')
} finally {
  await halt()
  if (passed && dirname(resolve(work)) === resolve(tmpdir()) && basename(work).startsWith('qua-card-review-')) {
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
  } else console.log('Isolated QA evidence:', work)
}
