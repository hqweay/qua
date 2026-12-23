/**
 * 探针（真 Electron）：删过子行之后行首退格、合并页面（引用者没装载）、自制主题、脚本主题不占满主线程、插件从装到卸。
 * 跑法同 `probe-editing-electron.mjs`。
 */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-extend-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
// 旧版主题文件夹：第一次打开就该转成主题插件
const old = join(dir, 'qua-data/themes/warm')
mkdirSync(old, { recursive: true })
writeFileSync(join(old, 'manifest.json'), JSON.stringify({ schema: 1, id: 'warm', name: '旧暖纸', variant: 'light' }))
writeFileSync(join(old, 'theme.css'), ':root{--ui-surface:#fff7e8}')
cpSync(join(ROOT, 'examples/plugins/word-count'), join(dir, 'qua-data/plugins/word-count'), { recursive: true })

const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  const ready = async () => {
    await page.waitForFunction(() => Boolean(window.__qua), null, { timeout: 30000 })
    await page.evaluate(() => window.__qua.quiet(true))
  }
  await ready()
  const invoke = (n, a = {}) => page.evaluate(([x, y]) => { const r = window.__qua.invoke(x, y); return { ok: r.ok, error: r.error } }, [n, a])
  const settle = (ms = 250) => page.waitForTimeout(ms)
  const open = async (name) => {
    await invoke('core.tab/new')
    await invoke('core.page/create', { name })
    await settle()
    return page.evaluate(() => {
      const root = window.__qua.__editor.doc.roots[0]
      window.__qua.focusBlock(root.children[0].id, 0)
      return root.id
    })
  }
  const texts = () => page.evaluate(() => [...document.querySelectorAll('#editor .tx')].map((e) => e.textContent.trim()))

  /* ---- 退格 ---- */
  await open('退格页')
  await page.keyboard.type('甲')
  await page.keyboard.press('Enter')
  await page.keyboard.type('乙')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.type('子')
  await settle()
  const kid = await page.evaluate(() => window.__qua.__editor.doc.roots[0].children[1].children[0]?.id)
  await invoke('core.block/delete', { blockId: kid })
  await page.evaluate(() => window.__qua.focusBlock(window.__qua.__editor.doc.roots[0].children[1].id, 0))
  await page.keyboard.press('Backspace')
  await settle()
  check((await texts()).includes('甲乙'), `删过子行的那一行，行首退格应并到上一行：${await texts()}`)

  /* ---- 合并 ---- */
  const a = await open('合并甲')
  await page.keyboard.type('甲的内容')
  const b = await open('合并乙')
  await page.keyboard.type('乙的内容')
  const user = await open('引用者')
  await page.evaluate((to) => window.__qua.__editor.insert.insertRef({ to, label: '' }), a)
  await settle(1200)
  await page.reload()
  await ready()
  await settle(800)
  await invoke('core.block/merge-into', { blockId: a, targetId: b })
  await settle(1000)
  await invoke('core.page/open', { pageId: user })
  await settle(500)
  const merged = await page.evaluate(([x, y, u]) => {
    const s = window.__qua.__editor.store
    return { gone: !s.find(x), names: s.find(y)?.props._aliases, to: s.find(u)?.children[0]?.content.find((r) => r.t === 'ref')?.to === y }
  }, [a, b, user])
  check(merged.gone && merged.to && merged.names?.join() === '合并乙,合并甲', `合并后引用改指、两个名字都在：${JSON.stringify(merged)}`)

  /* ---- 主题 ---- */
  await invoke('core.view/set-theme', { mode: 'light' })
  await invoke('core.settings/open', { section: 'theme' })
  await settle(500)
  await page.click('[data-theme-new]')
  await page.locator('[data-theme-color="--ui-surface"]').evaluate((e) => {
    e.value = '#e6f4ec'
    e.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const surface = () => page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--ui-surface').trim())
  check((await surface()) === '#e6f4ec', `选色时整个界面当场跟着变：${await surface()}`)
  await page.click('[data-theme-save]')
  await settle(500)
  check((await surface()) === '#e6f4ec' && (await page.evaluate(() => document.body.dataset.themePreset.startsWith('my-'))), '保存后直接用上')

  await page.locator('[data-theme-option="warm"]').click()
  check((await surface()) === '#fff7e8', `旧主题转成插件后还能选：${await surface()}`)
  writeFileSync(join(dir, 'qua-data/plugins/warm/theme.css'), ':root{--ui-surface:#ffeecc}')
  await page.waitForFunction(() => getComputedStyle(document.body).getPropertyValue('--ui-surface').trim() === '#ffeecc').catch(() => check(false, '改主题插件的样式，存盘就该看到'))
  await page.locator('[data-theme-option="qua-light"]').click()

  /* ---- 插件 ---- */
  await page.click('[data-settings-tab="plugins"]')
  const row = page.locator('[data-plugin-key="word-count"]')
  await row.waitFor()
  check((await invoke('plugin.word-count/open')).ok === false, '没启用时命令不存在')
  await row.locator('[data-plugin-toggle]').check()
  await page.waitForFunction(() => document.querySelector('[data-plugin-key="word-count"]')?.dataset.state === 'on')
  await invoke('plugin.word-count/open')
  await page.waitForSelector('.plugin-panel-frame')
  await settle(700)
  const frame = page.frames().find((f) => f.url().startsWith('qua-plugin:'))
  const inside = await frame.evaluate(async () => {
    const blocked = async (f) => {
      try { await f(); return false } catch { return true }
    }
    return {
      number: Number(document.getElementById('n').textContent),
      page: await blocked(() => parent.document.title),
      store: await blocked(() => localStorage.length),
      net: await blocked(() => fetch('https://example.com')),
      ask: await blocked(() => qua.fetch('https://example.com')),
      admin: await blocked(() => qua.api('core.trash/purge')),
    }
  })
  check(inside.number > 0, `面板应数出当前页的字：${JSON.stringify(inside)}`)
  check(inside.page && inside.store && inside.net && inside.ask && inside.admin, `面板碰不到应用、存储、网络和没声明的能力：${JSON.stringify(inside)}`)
  appendFileSync(join(dir, 'qua-data/plugins/word-count/panel.html'), '\n<!-- x -->')
  await page.waitForFunction(() => document.querySelector('[data-plugin-key="word-count"]')?.dataset.state === 'changed')
  check((await invoke('plugin.word-count/open')).ok === false, '文件变过就停下来，等重新确认')
  await row.locator('[data-plugin-remove]').click()
  await page.locator('.confirm-backdrop button').last().click()
  await settle(500)
  check((await row.count()) === 0, '卸载后从列表里消失')

  /* ---- 从模板新建 ---- */
  await page.click('[data-plugin-new]')
  await page.locator('[data-plugin-key="my-plugin"]').waitFor()
  await page.click('[data-plugin-new]')
  await page.locator('[data-plugin-key="my-plugin-2"]').waitFor()
  const mine = page.locator('[data-plugin-key="my-plugin"]')
  check((await mine.getAttribute('data-state')) === 'on', '自己新建的，建好就开着')
  const script = join(dir, 'qua-data/plugins/my-plugin/index.js')
  appendFileSync(script, "\nqua.command({ id: 'extra', title: '后来加的', run: () => {} })\n")
  await page.waitForFunction(() => window.__qua.invoke('plugin.my-plugin/extra').ok).catch(() => check(false, '自己的插件改完存盘就生效，不用重新加载、不用再开一次开关'))
  const read = await open('模板页')
  await page.keyboard.type('回头看')
  await page.keyboard.press('Enter')
  await settle(500)
  const [line, blank] = await page.evaluate(() => window.__qua.__editor.doc.roots[0].children.map((c) => c.id))
  await invoke('plugin.my-plugin/open')
  await settle(900)
  const list = page.frames().find((f) => f.url().includes('//my-plugin/'))
  // 先挂一个别的标签：收进来、看完了都不该动它
  await list.evaluate((id) => qua.api('update-block', { block: { id }, tags: ['别的'] }), line)
  await invoke('plugin.my-plugin/menu-add', { blockId: line })
  const tagsOf = () => list.evaluate(async (id) => (await qua.api('get-block', { block: { id } })).block.tags.join(), line)
  await list.waitForSelector('li')
  check((await tagsOf()) === '别的,稍后看', `加标签不冲掉原来的：${await tagsOf()}`)
  await list.click('li .done')
  await list.waitForSelector('li', { state: 'detached' })
  check((await tagsOf()) === '别的', `看完了只去掉这一个标签：${await tagsOf()}`)
  await list.fill('#input', '没写完')
  await settle(300)
  await list.evaluate(() => location.reload())
  await settle(900)
  const again = page.frames().find((f) => f.url().includes('//my-plugin/'))
  check((await again.inputValue('#input')) === '没写完', '草稿存得住')
  await again.press('#input', 'Enter')
  await again.waitForSelector('li')
  check((await again.locator('li .open').textContent()) === '没写完', '面板里记的一条进了列表')
  await invoke('plugin.my-plugin/menu-journal', { blockId: read })
  await page.evaluate((id) => window.__qua.focusBlock(id, 0), blank)
  await page.keyboard.type('/插入现在')
  await settle(400)
  check(!(await page.evaluate(() => document.body.innerText)).includes('slash/'), '斜杠菜单不露内部名字')
  await page.keyboard.press('Enter')
  await settle(800)
  check((await texts()).some((x) => x.includes(String(new Date().getFullYear()))), `斜杠命令把时间填进空行：${await texts()}`)
  const today = await again.evaluate(async () => (await qua.api('get-block', { block: { date: new Date().toLocaleDateString('sv') }, includeChildren: true, format: 'text' })).text)
  check(today.includes('模板页') && today.includes('没写完'), '页面引用和面板记的都进了今天的日记')
} finally {
  await app.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // Windows 上句柄可能还没放完；临时目录留给系统清
  }
}
console.log(failed === 0 ? 'probe-extend-electron 通过' : `probe-extend-electron ${failed} 项失败`)
process.exitCode = failed === 0 ? 0 : 1
