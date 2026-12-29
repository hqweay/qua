/**
 * 「让 AI 写」的真机走查：说需求 → 看生成稿 → 明确应用 → 可撤销。
 *
 * 模型是本机起的假服务，按剧本回答，不联网也不花钱；真的部分是请求、试跑、写回和界面。
 * 先 `build:test` 与 `build:electron`，再 `node checks/probe-sql-ai-electron.mjs`；
 * 给 `QUA_ASSISTANT_SHOTS=目录` 会顺手存图。窗口默认不露面，想看着它跑就给 `QUA_SHOW=1`。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qua-sql-ai-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
// 第二道保险：让应用找不到本机的 AI 命令行
for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') env[k] = process.platform === 'win32' ? `${process.env.SystemRoot}\\System32` : '/usr/bin:/bin'

let failed = 0
const check = (name, ok, got) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${JSON.stringify(got)}`}`)
}

const fence = (code) => `\`\`\`sql\n${code}\n\`\`\``
let script = []
const seen = []
const server = createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', async () => {
    const send = (body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET') return send({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] })
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    seen.push(body.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n---\n'))
    await new Promise((r) => setTimeout(r, 250))
    send({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: script.shift() ?? '没有剧本了' }, finish_reason: 'stop' }] })
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))

const quiet = process.env.QUA_SHOW ? [] : ['-r', join(ROOT, 'checks/quiet-window.cjs')]
const app = await _electron.launch({ args: [...quiet, ROOT, `--user-data-dir=${dir}`], env, timeout: 30_000 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => check('没有未捕获的错误', false, e.message))
  await page.waitForFunction(() => Boolean(window.__qua))
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const shot = async (name) => {
    if (process.env.QUA_ASSISTANT_SHOTS) await page.screenshot({ path: join(process.env.QUA_ASSISTANT_SHOTS, `${name}.png`), animations: 'disabled' })
  }
  const face = () =>
    page.evaluate(() => {
      const el = document.querySelector('#editor .blk-sql-read')
      const ask = el?.querySelector('.blk-ask')
      return el && {
        face: el.dataset.face,
        state: el.dataset.state,
        note: el.querySelector('.blk-sql-note')?.textContent,
        rows: [...el.querySelectorAll('tbody tr')].map((r) => [...r.cells].map((c) => c.textContent)),
        cards: [...el.querySelectorAll('.blk-sql-card')].map((c) => c.textContent),
        ask: ask && !ask.hidden ? ask.querySelector('.blk-ask-status').textContent : null,
        fix: el.closest('.queryview')?.querySelector('.blk-sql-fix')?.hidden === false,
        focus: document.activeElement?.className,
      }
    })
  const until = async (pred, ms = 8000) => {
    const end = Date.now() + ms
    let last
    do {
      last = await face()
      if (last && pred(last)) return [true, last]
      await page.waitForTimeout(50)
    } while (Date.now() < end)
    return [false, last]
  }
  const source = () => page.evaluate(() => {
    const q = window.__qua.allBlocks().find((b) => b.props?._query?.kind === 'sql')?.props?._query
    return q?.sql ?? ''
  })
  const say = async (text) => {
    await page.locator('#editor .blk-ask-input').fill(text)
    await page.keyboard.press('Enter')
  }
  const preview = page.locator('#editor .blk-ask [data-ask-preview]')
  const apply = () => page.locator('#editor .blk-ask [data-ask-apply]').click()

  // 先把假模型设成默认再提问：应用会自动认出本机装的 AI 命令行，不指定就可能真的去调它
  await invoke('core.settings/open', { section: 'ai' })
  await page.locator('[data-ai-tab="providers"]').waitFor()
  await page.locator('[data-ai-add]').click()
  await page.locator('[data-ai-field="name"]').fill('假模型')
  await page.locator('[data-ai-field="baseUrl"]').fill(`http://127.0.0.1:${server.address().port}/v1`)
  await page.locator('[data-ai-field="baseUrl"]').blur()
  await page.locator('[data-ai-fetch]').click()
  await page.waitForFunction(() => document.querySelector('[data-ai-field="defaultModel"]')?.value === 'fake-model')
  await page.locator('[data-ai-set-default]').click()
  await page.locator('[data-ai-set-default]', { hasText: '当前设备默认' }).waitFor()

  await invoke('core.page/create', { name: 'AI 走查' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('秘密内容不外传')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sql')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-sql-read').waitFor()
  await page.locator('#editor .blk-sql-read').hover()
  await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').click()
  let [ok, got] = await until((f) => f.ask !== null && /blk-ask-input/.test(f.focus))
  check('插入查询块后点星星就能说需求，光标在框里', ok, got)
  await shot('ai-empty')

  script = [
    fence("SELECT count(*) AS 条数 FROM tags WHERE tag = '不存在的标签'"),
    fence('SELECT cuont(*) AS "笔记总数(条)" FROM blocks'),
    fence('SELECT count(*) AS "笔记总数(条)", 100 AS "完成率(%)" FROM blocks'),
  ]
  await say('有多少条笔记')
  ;[ok, got] = await until(async () => await preview.isVisible().catch(() => false))
  check('生成稿先进入预览；明确应用前查询不变', ok && (await source()).startsWith('SELECT id, name, modified'), got)
  await shot('ai-fixing')
  await apply()
  ;[ok, got] = await until((f) => f.face === 'cards' && f.ask === null)
  check('明确应用后才写入 SQL，输入框收起', ok && got.cards.length === 1 && (await source()).startsWith('SELECT count(*)'), got)
  await shot('ai-done')
  check('退回去时带着原因', /sql\.unknown_tag .*不存在的标签/.test(seen[1] ?? '') && /cuont/.test(seen[2] ?? ''), seen.map((s) => s.slice(-300)))
  check('发出去的有标签名，没有笔记内容', seen.every((s) => !s.includes('秘密内容不外传')) && /Tags: .*任务/.test(seen[0] ?? ''), seen[0]?.slice(-500))

  await page.locator('#editor .blk-sql-body').hover()
  await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').click()
  script = ['你想按哪个字段分？库里有几个相近的。']
  await say('再分得细一点')
  ;[ok, got] = await until((f) => /相近/.test(f.ask ?? ''))
  check('模型反问：把话给用户看，代码不动', ok && got.face === 'cards', got)

  script = [fence("SELECT tag AS 标签, count(*) AS 条数 FROM tags GROUP BY 1 ORDER BY 2 DESC")]
  await say('按标签')
  ;[ok, got] = await until(async () => await preview.isVisible().catch(() => false))
  check('后续要求先产生新预览，原 SQL 仍留在块里', ok && /GROUP BY 1/.test(await preview.textContent() ?? '') && /count\(\*\)/.test(await source()), got)
  await apply()
  ;[ok, got] = await until((f) => f.rows.length > 1 && f.ask === null)
  check('应用新稿后才切换到分组查询', ok && /GROUP BY 1/.test(await source()), got)
  check('改的时候带上了现有代码', /Current code:[\s\S]*笔记总数/.test(seen.at(-1)), seen.at(-1)?.slice(-300))

  await page.locator('#editor .blk-sql-act[aria-label="编辑查询"]').last().click()
  const edit = page.locator('.sql-source-code .cm-content').last()
  await edit.waitFor()
  await edit.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('SELECT titel FROM blocks')
  await page.locator('.sql-source-save').last().click()
  await page.waitForTimeout(180)
  ;[ok, got] = await until((f) => f.state === 'error' && f.fix)
  check('手写的（或助手插进来的）报错：给「让 AI 改」', ok, got)
  await shot('ai-error')
  script = [fence('SELECT id, name AS 名称 FROM blocks LIMIT 3')]
  await page.locator('#editor .blk-sql-fix').click()
  ;[ok, got] = await until((f) => f.rows.length === 3)
  check('点一下就修好，不用再说话', ok && /It failed: sql\.error .*no such column: titel/.test(seen.at(-1)), { got, sent: seen.at(-1)?.slice(-200) })
  await page.waitForTimeout(300)
  await page.locator('#editor .blk-flow', { hasText: '秘密内容不外传' }).first().click()
  await page.keyboard.press("ControlOrMeta+z")
  await page.waitForTimeout(400)
  check('AI 改的那一步能撤销', (await source()) === 'SELECT titel FROM blocks', await source())

  await invoke('core.page/create', { name: 'AI 配图' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('饼图数据')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/sql')
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-sql-read').waitFor()
  await page.locator('#editor .qv-view-current').last().click()
  await page.locator('.viewgrid [data-view-pick="chart"]').last().click()
  await page.waitForTimeout(400)
  await page.locator('#editor .blk-sql-read').hover()
  await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').click()
  script = [
    fence("SELECT tag AS 标签, count(*) AS 条数 FROM tags GROUP BY 1"),
    '```json\n{"kind":"pie","x":"标签","y":["条数"]}\n```',
  ]
  await say('按标签画成饼图')
  await page.locator('#editor .blk-ask [data-ask-preview]').waitFor()
  const beforeApply = await page.evaluate(() => {
    const b = window.__qua.allBlocks().filter((x) => x.props?._query?.kind === 'sql').at(-1)
    const v = b?.props?._views?.find((x) => x.id === b.props._activeView)
    return { sql: b?.props?._query?.sql, chart: v?.chart }
  })
  check('图表与 SQL 先显示为生成稿，块数据未提前改变', beforeApply.chart === undefined && /GROUP BY 1/.test(beforeApply.sql ?? ''), beforeApply)
  await apply()
  await page.waitForFunction(
    () => {
      const qs = window.__qua.allBlocks().filter((b) => b.props?._query?.kind === 'sql')
      const b = qs.at(-1)
      const v = b?.props?._views?.find((x) => x.id === b.props._activeView)
      return v?.chart?.kind === 'pie'
    },
    null,
    { timeout: 10_000 },
  )
  const chartConfig = await page.evaluate(() => {
    const qs = window.__qua.allBlocks().filter((b) => b.props?._query?.kind === 'sql')
    const b = qs.at(-1)
    const v = b?.props?._views?.find((x) => x.id === b.props._activeView)
    return v?.chart
  })
  check('AI 配图：第二段写出语义配置：饼图、标签列、条数列，仅存语义字段', chartConfig?.kind === 'pie' && chartConfig?.x === '标签' && chartConfig?.y?.[0] === '条数' && chartConfig?.echarts === undefined, chartConfig)
  check('AI 配图：第二阶段看到列名与类型，不带行数据', /标签 \[category\]/.test(seen.at(-1) ?? '') && /条数 \[numeric\]/.test(seen.at(-1) ?? '') && seen.every((s) => !s.includes('秘密内容不外传')), seen.at(-1)?.slice(-400))
  await page.locator('#editor .blk-flow', { hasText: '饼图数据' }).first().click()
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForTimeout(500)
  const undone = await page.evaluate(() => {
    const qs = window.__qua.allBlocks().filter((b) => b.props?._query?.kind === 'sql')
    const b = qs.at(-1)
    const v = b?.props?._views?.find((x) => x.id === b.props._activeView)
    return { sql: b?.props?._query?.sql, chart: v?.chart }
  })
  check('应用 AI SQL 与图表配置是一笔撤销：一次 ⌘Z 一起回退', /^SELECT id, name, modified\nFROM blocks\nORDER BY modified DESC\nLIMIT 20$/.test(undone.sql ?? '') && undone.chart === undefined, undone)
} finally {
  await app.close()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项没过`)
process.exit(failed === 0 ? 0 : 1)
