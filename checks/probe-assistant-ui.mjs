/**
 * 探针：真 Electron 里的助手界面——种一段带表格/代码/思考/工具/待办的会话，核对
 *   ① 会话栏在宽页签常驻、收起后记住、Esc 不把它当浮层关；
 *   ② 工具行说人话、失败才写状态；③ 代码块复制/上色、待办勾选框、宽表格不撑列；
 *   ④ 「插入到笔记」一笔撤销；⑤「改一改再问」不覆盖草稿；⑥ 长问题先折叠；⑦ 空对话回到最近会话。
 * 跑法：`pnpm build:test && pnpm build:electron` 后 `node checks/probe-assistant-ui.mjs`
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-assistant-ui-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let failed = 0
let widths = ''
const check = (cond, msg) => {
  if (cond) return
  failed++
  console.error(`FAIL ${msg}`)
}
const CONFIG = '7'.padStart(32, '0')
const now = Date.now()
const answer = '结论在表里。\n\n| 方案 | 内存 |\n| --- | ---: |\n| 复用表面 | 低 |\n\n```ts\nconst edge = 0.25\n```\n\n- [ ] 写单测\n- [x] 定方案'
const session = (id, title, messages, age) => ({
  id, title, createdAt: now - age, updatedAt: now - age, draft: '', messages,
  materials: { kind: 'explicit', scope: { ids: [], label: '' } }, attachments: [],
  selectedModel: `${CONFIG}:qa-model`, permission: 'ask', reasoningTarget: '', reasoningSelected: '',
})
const turn = (question, extra = {}) => ({ question, text: answer, sources: [], model: 'qa-model', askedAt: now - 9000, answeredAt: now - 5000, workMs: 4000, ...extra })
const long = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行材料`).join('\n')
const seed = {
  ai: { configs: [{ id: CONFIG, name: '示例服务', baseUrl: 'https://model.example.test', models: ['qa-model'], defaultModel: 'qa-model' }], authMode: 'ask' },
  assistantSessions: {
    activeId: 'a',
    sessions: [
      session('a', '分屏方案', [
        turn(long),
        turn('给个方案', {
          reasoning: '先看结构。',
          tools: [
            { id: 't1', name: 'qua_find_blocks', args: '{"query":"分屏"}', status: 'success', output: 'ok', ms: 120 },
            { id: 't2', name: 'qua_web_search', args: '{"query":"split view"}', status: 'failed', output: '离线', ms: 2100 },
          ],
        }),
      ], 1000),
      session('b', '旅行计划', [turn('去哪')], 2 * 864e5),
    ],
  },
}

const app = await _electron.launch({ args: [ROOT, `--user-data-dir=${dir}`, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const ready = () => page.waitForFunction(() => Boolean(window.__qua))
  await ready()
  await page.waitForTimeout(400)
  await app.context().addInitScript((value) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    Object.assign(raw.data?.prefs ?? raw, value)
    localStorage.setItem('qua.device', JSON.stringify(raw))
  }, seed)
  await page.reload()
  await ready()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(500)
  await page.evaluate(() => window.__qua.quiet?.(true))

  const card = (view) => `.ai-batch[data-view="${view}"]:not([hidden])`
  const count = (sel) => page.locator(sel).count()
  await page.locator('#assistant-toggle').click()
  const dock = card('dock')
  await page.locator(`${dock} .batch-msg-answer`).first().waitFor()

  // ② 工具行
  await page.locator(`${dock} button.batch-work-head`).last().click()
  const tools = await page.locator(`${dock} .batch-tool`).evaluateAll((rows) => rows.map((row) => ({
    name: row.querySelector('.batch-tool-name').textContent,
    detail: row.querySelector('.batch-tool-detail').textContent,
    status: getComputedStyle(row.querySelector('.batch-tool-status')).display !== 'none',
  })))
  check(JSON.stringify(tools) === JSON.stringify([
    { name: '搜索笔记', detail: '分屏', status: false },
    { name: '搜索网页', detail: 'split view', status: true },
  ]), `工具行：${JSON.stringify(tools)}`)

  // ③ 正文装点
  const last = `${dock} .batch-msg-answer:last-child`
  await page.waitForFunction((sel) => document.querySelector(`${sel} .md-code .tok-kw`), last)
  const deco = await page.locator(last).evaluate((el) => ({
    lang: el.querySelector('.md-code-lang').textContent,
    code: el.querySelector('.md-code pre').textContent.trim(),
    tasks: [...el.querySelectorAll('.md-task')].map((li) => [li.dataset.done, li.textContent.trim()]),
    table: el.querySelector('.md-table').scrollWidth <= el.clientWidth,
    marks: /[\u2610\u2611]/.test(el.textContent),
  }))
  check(deco.lang === 'TypeScript' && deco.code === 'const edge = 0.25', `代码块：${JSON.stringify(deco)}`)
  check(JSON.stringify(deco.tasks) === JSON.stringify([['0', '写单测'], ['1', '定方案']]) && !deco.marks, `待办：${JSON.stringify(deco)}`)
  check(deco.table, '表格不应撑宽对话列')
  await app.evaluate(({ clipboard }) => clipboard.writeText(''))
  await page.locator(`${last} .md-code-copy`).click()
  await page.waitForFunction((sel) => document.querySelector(`${sel} .md-code-copy[data-copied="1"]`), last)
  check(await app.evaluate(({ clipboard }) => clipboard.readText()) === 'const edge = 0.25', '复制的应是代码原文')

  // ⑥ 长问题折叠
  const bubble = page.locator(`${dock} .batch-user-bubble`).first()
  const folded = await bubble.evaluate((el) => el.clientHeight)
  await page.locator(`${dock} .batch-user-fold`).first().click()
  const opened = await bubble.evaluate((el) => el.clientHeight)
  check(opened > folded * 2, `折叠 ${folded} → 展开 ${opened}`)

  // ⑤ 改一改再问：接在草稿后面，不发送
  const input = page.locator(`${dock} textarea.batch-question`)
  await input.fill('草稿')
  const asked = await count(`${dock} .batch-msg-user`)
  await page.locator(`${dock} .batch-msg-user`).last().hover()
  await page.locator(`${dock} [data-msg-action="reuse"]`).last().click()
  check(await input.inputValue() === '草稿\n\n给个方案', `改一改再问：${JSON.stringify(await input.inputValue())}`)
  check(await count(`${dock} .batch-msg-user`) === asked, '改一改再问不应自动发送')
  await input.fill('')

  // ④ 插入到笔记，一次撤销
  const snapshot = () => page.evaluate(() => JSON.stringify(window.__qua.allBlocks(), (key, value) => (key === 'modified' ? undefined : value)))
  const before = await snapshot()
  await page.locator(`${last} [data-msg-action="insert"]`).click()
  await page.waitForTimeout(300)
  const after = await snapshot()
  check(after !== before && after.includes('复用表面') && after.includes('const edge = 0.25'), '回答应作为块写进笔记')
  await page.locator('#editor').evaluate((el) => el.focus())
  await page.evaluate(() => window.__qua.invoke('core.history/undo'))
  await page.waitForTimeout(400)
  check(await snapshot() === before, '插入应能一次撤销干净')

  // ① 会话栏
  await page.locator(`${dock} [aria-label="展开助手"]`).click()
  const tab = card('tab')
  await page.locator(tab).waitFor()
  const rail = `${tab} .batch-sessions[data-placement="rail"]:not([hidden])`
  check(await count(rail) === 1, '宽页签应默认摆出会话栏')
  await page.locator(`${tab} .batch-sessions-search-input`).focus()
  await page.keyboard.press('Escape')
  check(await count(rail) === 1 && await page.locator(tab).count() === 1, '栏内 Esc 只归还键盘，不关栏也不离开页签')
  check(await page.evaluate(() => document.activeElement?.classList.contains('batch-question')), '栏内 Esc 后键盘应在输入框')
  await page.locator(`${tab} .batch-session`, { hasText: '旅行计划' }).locator('.batch-session-pick').click()
  await page.waitForTimeout(200)
  check(await count(rail) === 1 && (await page.locator(`${tab} .batch-title-text`).innerText()).includes('旅行计划'), '切换会话不收栏')
  // 新个人库右槽收起，1440 窗口能同时容纳三栏。展开右槽后才进入两栏区间。
  const width = () => page.locator(tab).evaluate(el => el.clientWidth)
  const wide = await width()
  const tasks = page.locator(`${tab} .batch-subagents-toggle`)
  await tasks.click()
  check(wide >= 1060 && await tasks.getAttribute('aria-expanded') === 'true' && await count(rail) === 1,
    `宽页签应能同时容纳三栏，实际宽度 ${wide}`)
  await tasks.click()
  await page.locator('#dock-right-collapse[aria-expanded="false"]').click()
  await page.waitForFunction(sel => document.querySelector(sel)?.clientWidth < 1060, tab)
  const narrow = await width()
  check(narrow >= 820 && narrow < 1060, `展开右槽后应仅能容纳两栏，实际宽度 ${narrow}`)
  widths = `助手页签宽度 ${wide} → ${narrow}`
  check(await count(rail) === 1, '两栏宽度下，打开子任务面板前会话栏仍应在场')
  await tasks.click()
  await page.waitForTimeout(150)
  check(await tasks.getAttribute('aria-expanded') === 'true' && await count(rail) === 0, '子任务面板打开、宽度不够三栏时会话栏让位')
  await tasks.click()
  await page.waitForTimeout(150)
  check(await count(rail) === 1, '子任务面板关掉后会话栏应回来')

  // ⑦ 空对话
  await page.locator(`${tab} .batch-head-actions [aria-label="新对话"]`).click()
  await page.locator(`${tab} .batch-empty`).waitFor()
  check(await page.locator(`${tab} .batch-empty-recent`).isVisible() === false, '会话栏在场时不重复列最近会话')
  await page.locator(`${tab} .batch-sessions-close`).click()
  check(await count(rail) === 0 && await page.locator(`${tab} .batch-empty-recent`).isVisible(), '收起会话栏后空对话列出最近会话')
  await page.waitForTimeout(700)
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('qua.device')).data.prefs.assistantRail) === false, '收起的选择应落盘')
  await page.locator(`${tab} .batch-empty-recent-item`).first().click()
  await page.waitForTimeout(200)
  check(await count(`${tab} .batch-empty`) === 0 && await count(rail) === 0, '点最近会话应直接回到它，且不擅自摆出会话栏')
  check(errors.length === 0, errors.join(' | '))
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
}
console.log(failed ? `${failed} 条失败` : `助手界面通过，${widths}`)
process.exitCode = failed ? 1 : 0
