/**
 * 闪卡的真机走查：写卡 → 复习 → 撤销 → 关掉重开，进度还在。
 *
 * 单测管判据，这里管接线：角标数字由宿主进程数、复习记录真的落进 `qua.db`、
 * 重开后没打开过那篇笔记也看得到进度。先 `build:test` 与 `build:electron`，再
 * `node checks/probe-cards-electron.mjs`。
 */
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

// 末尾的反斜杠会吃掉命令行里的引号，Electron 就停在启动那一步
const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-cards-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let failed = 0
const check = (name, ok, got) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(got)}`}`)
}

async function start() {
  const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`], env })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  return { app, page }
}

const invoke = (page, name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
const front = (page) => page.evaluate(() => document.querySelector('.card-front')?.textContent.replace(/\u200b/g, '') ?? '')
const badge = (page) => page.evaluate(() => document.querySelector('.pin-btn[data-count]')?.dataset.count ?? '0')
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 8000 }).then(() => true, () => false)
const face = (page, want) => until(page, (w) => document.querySelector('.card-review')?.dataset.face === w, want)
const badgeIs = (page, want) => until(page, (w) => (document.querySelector('.pin-btn[data-count]')?.dataset.count ?? '0') === w, want)

const findDb = (at) =>
  readdirSync(at).flatMap((f) => {
    const p = join(at, f)
    try {
      return statSync(p).isDirectory() ? findDb(p) : f === 'qua.db' ? [p] : []
    } catch {
      return []
    }
  })

let app
let page
try {
  ;({ app, page } = await start())
  await invoke(page, 'core.page/create', { name: '走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('光合作用在哪里进行 >>叶绿体')
  await page.keyboard.press('Enter')
  await page.keyboard.type('首都是{{北京}}')
  check('角标数得出两张', await badgeIs(page, '2'), await badge(page))
  await page.keyboard.press('Enter')
  await page.keyboard.type('配料;;')
  await page.keyboard.press('Enter')
  await page.keyboard.type('煎肉')
  check(';; 加回车：答案写在下一级，箭头朝下', await until(page, () => {
    const row = document.querySelector('#editor .blk[data-card-below]')
    return row?.textContent.includes('配料') === true && row.nextElementSibling?.textContent.includes('煎肉') === true
  }), null)
  for (let i = 0; i < 6; i++) await invoke(page, 'core.history/undo')
  check('撤销后还是两张', await badgeIs(page, '2'), await badge(page))

  const host = await page.evaluate(() => [...document.querySelectorAll('#editor .blk')].find((r) => r.textContent.includes('光合作用'))?.dataset.blockId)
  await invoke(page, 'core.notes/create', { blockId: host })
  await page.locator('.popover .card-note-links summary').waitFor()
  await page.keyboard.type('叶子是绿的')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => window.__qua.allBlocks().some((r) => r.text === '叶子是绿的'))
  await page.locator('.popover .card-note-links').waitFor({ state: 'detached' })

  await invoke(page, 'core.card/open')
  await face(page, 'question')
  await page.keyboard.press('h')
  check('按 H 看到备注', await until(page, () => document.querySelector('.card-notes')?.textContent.includes('叶子是绿的') === true), null)
  await page.keyboard.press('d')
  await page.locator('.card-why input').fill('太简单')
  await page.keyboard.press('Enter')
  check('标成待改', await until(page, () => document.querySelector('.card-path')?.textContent.includes('太简单') === true), null)
  check('先看题，不露答案', (await face(page, 'question')) && (await front(page)) === '光合作用在哪里进行→', await front(page))
  await page.keyboard.press('Space')
  await face(page, 'answer')
  await page.keyboard.press('4')
  check('走到挖空那张', await until(page, () => document.querySelector('.card-front')?.textContent.startsWith('首都是') && document.querySelector('.card-front .card-slot') !== null), await front(page))
  await page.keyboard.press('z')
  const restored = page.locator('.card-review[data-face="answer"] .card-body > .card-live-edit .tx').first()
  await restored.waitFor({ state: 'visible' })
  const answer = (await restored.innerText()).replace(/\u200b/g, '')
  check('撤销回到上一张的答案', answer.startsWith('光合作用在哪里进行') && answer.endsWith('叶绿体'), answer)
  for (let i = 0; i < 2; i++) {
    if (i > 0) await page.keyboard.press('Space')
    await face(page, 'answer')
    await page.keyboard.press('4')
    await face(page, i === 0 ? 'question' : 'done')
  }
  check('复习完', await face(page, 'done'), await front(page))
  check('角标清零', await badgeIs(page, '0'), await badge(page))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)

  // 图片遮挡：画一个框，宿主进程数得出这张卡，重开后框和卡都在
  await page.locator('#editor .blk .blk-flow').last().click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 400, height: 200 })
    c.getContext('2d').fillRect(40, 40, 120, 60)
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'a.png', { type: 'image/png' }))
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  const image = page.locator('#editor .blk .asset-block-img').first()
  await image.waitFor()
  await image.click()
  await page.locator('.lightbox-next').click()
  const pic = await page.locator('.mask-editor .mask-pic').boundingBox()
  await page.mouse.move(pic.x + pic.width * 0.1, pic.y + pic.height * 0.2)
  await page.mouse.down()
  await page.mouse.move(pic.x + pic.width * 0.4, pic.y + pic.height * 0.5, { steps: 4 })
  await page.mouse.up()
  await page.locator('.mask-done').click()
  check('遮挡画完就多一张卡', await badgeIs(page, '1'), await badge(page))
  await invoke(page, 'core.card/panel', { blockId: host, ask: true })
  await page.keyboard.type('叶绿体是干什么的？')
  await page.keyboard.press('Enter')
  check('换个问法再多一张', await badgeIs(page, '2'), await badge(page))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(800)
  await app.close()

  const db = new DatabaseSync(findDb(dir)[0], { readOnly: true })
  const rows = db.prepare("select value from BlockProperty where name = '_reviews'").all()
  db.close()
  check('库里恰好两条记录（撤销的那条没留下）', rows.length === 2, rows.length)

  ;({ app, page } = await start())
  await invoke(page, 'core.card/manage')
  await until(page, () => document.querySelectorAll('.card-row').length === 4)
  const due = await page.evaluate(() => [...document.querySelectorAll('.card-due-cell')].map((x) => x.textContent))
  check('重开后待改还在', await page.evaluate(() => document.querySelector('.card-list')?.textContent.includes('太简单')), null)
  check('重开后进度还在，新加的两张还没学', due.length === 4 && due.filter((x) => /天后/.test(x)).length === 2, due)
  check('重开后那道题还在', await page.evaluate(() => document.querySelector('.card-list')?.textContent.includes('叶绿体是干什么的')), null)
  await page.locator('.card-row .card-open').last().click()
  check('重开后图上的框还在', await until(page, () => document.querySelectorAll('#editor .mask-mark').length === 1), null)
  await app.close()
} catch (e) {
  // 先报真正的原因再收尾：应用还开着时删目录会报 EPERM，把它盖住
  check('走查没有中断', false, String(e).split('\n').slice(0, 4))
  await app?.close().catch(() => {})
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log(failed === 0 ? '全部通过' : `${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
