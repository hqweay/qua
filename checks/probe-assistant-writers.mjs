/** Hidden Electron probe for block writers: local SSE draft, explicit apply, cancel, disposal, undo. */
import assert from 'node:assert/strict'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const projection = 'name AS "标题", length(name) AS "标题字数" FROM blocks ORDER BY name DESC'
const sql = `SELECT id, ${projection} LIMIT 2`
const revisedSql = `SELECT id, ${projection} LIMIT 8`
const html = '<h2>Local draft</h2><script>window.generatedRan = true</script>'

await withStreamingAssistant(async ({ app, page, nextChat, send, finish, shot }) => {
  const invoke = (name, args = {}) => page.evaluate(([n, a]) => window.__qua.invoke(n, a), [name, args])
  const sqlBlocks = () => page.evaluate(() => window.__qua.allBlocks().filter((b) => b.props?._query?.kind === 'sql'))
  const row = page.locator('#editor .blk-ask').last()
  const preview = row.locator('[data-ask-preview]')
  const applyButton = row.locator('[data-ask-apply]')
  const apply = () => applyButton.click()
  const tryLateReply = (response) => {
    try {
      send(response, '```sql\nSELECT id FROM blocks\n```')
      finish(response)
    } catch {}
  }
  const until = async (predicate, timeout = 8000) => {
    const end = Date.now() + timeout
    let last
    do {
      last = await predicate()
      if (last) return last
      await page.waitForTimeout(40)
    } while (Date.now() < end)
    return last
  }
  const messageText = body => body.messages.map(({ content }) =>
    typeof content === 'string' ? content : content.map(part => part.text).join('')
  ).join('\n')
  const sendDraft = async (text) => {
    const input = page.locator('#editor .blk-ask-input')
    assert.equal(await input.evaluate((el) => el.tagName), 'TEXTAREA', '块助手输入应支持多行')
    await input.fill(text)
    const pending = nextChat()
    await input.press('Enter')
    const [response, body] = await pending
    assert.equal(body.stream, true)
    const prompt = messageText(body)
    assert.ok(prompt.includes(text.split('\n')[0]), '模型请求包含用户指令')
    if (text.includes('\n')) assert.ok(prompt.includes(text.split('\n')[1]), '模型请求保留多行指令')
    return { response, body }
  }
  const addSql = async (name) => {
    await invoke('core.page/create', { name })
    await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
    await page.keyboard.type('/sql')
    await page.keyboard.press('Enter')
    await page.locator('#editor .blk-sql-read').last().waitFor()
    await page.locator('#editor .blk-sql-read').last().hover()
    await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').last().click()
    await page.locator('#editor .blk-ask-input').last().waitFor()
    return (await sqlBlocks()).at(-1)
  }

  await addSql('确认后写回')
  const original = (await sqlBlocks()).at(-1).props._query.sql
  const run = await sendDraft('按名称倒序列出标题和字数\n只读查询，先看两条')
  send(run.response, '```sql\nSELECT id, ')
  await preview.waitFor()
  assert.match(await preview.textContent(), /SELECT id,/)
  assert.equal((await sqlBlocks()).at(-1).props._query.sql, original, '流式草稿不得提前改写源块')
  await shot('writer-sql-streaming', page.locator('#editor'))
  send(run.response, projection + ' LIMIT 2\n```')
  finish(run.response)
  await applyButton.waitFor({ state: 'visible' })
  assert.equal(await row.getAttribute('data-state'), 'ready')
  assert.equal((await sqlBlocks()).at(-1).props._query.sql, original, '完整草稿仍需用户明确应用')
  const sample = row.locator('[data-sql-draft-preview]')
  await sample.waitFor()
  assert.equal(await sample.locator('tbody tr').count(), 2, '取本次试跑的两条结果')
  assert.equal(await preview.isHidden(), true)
  await row.locator('[data-ask-source]').click()
  assert.equal(await preview.isVisible(), true)
  const firstDraft = await preview.textContent()
  assert.equal(firstDraft?.trim(), sql)
  const continueButton = row.locator('[data-ask-continue]')
  await continueButton.click()
  const input = row.locator('.blk-ask-input')
  assert.equal(await input.inputValue(), '', '继续修改时输入框只放新需求')
  assert.equal(await preview.textContent(), firstDraft, '继续修改时上一版仍留在预览')
  const revision = await sendDraft('只把 LIMIT 改为 8')
  const revisionPrompt = messageText(revision.body)
  assert.ok(revisionPrompt.includes('Current code:') && revisionPrompt.includes(sql), '上一版作为独立 Current code 传给模型')
  assert.ok(revisionPrompt.includes('只把 LIMIT 改为 8'), '新需求独立传给模型')
  send(revision.response, '```sql\n' + revisedSql + '\n```')
  finish(revision.response)
  await applyButton.waitFor({ state: 'visible' })
  assert.equal((await sqlBlocks()).at(-1).props._query.sql, original, '继续修改的完整稿仍待确认')
  assert.equal((await preview.textContent())?.trim(), revisedSql)
  assert.equal(await sample.locator('tbody tr').count(), 5, '试跑八行只展示前五行')
  assert.match(await sample.locator('.blk-sql-note').innerText(), /5\/8/)
  assert.deepEqual(await sample.locator('thead th').allTextContents(), ['标题', '标题字数'])
  const [title, length] = await sample.locator('tbody tr').first().locator('td').allTextContents()
  assert.notEqual(title, '—')
  assert.equal(Number(length), Array.from(title).length, '试跑预览展示真实查询列值')
  console.log('PASS SQL preview showed 5/8, named columns and a title length calculated locally')
  await shot('writer-sql-ready', page.locator('#editor'))
  await page.evaluate(() => {
    window.addEventListener('keydown', function undoFocus(event) {
      if (event.key.toLowerCase() !== 'z') return
      window.__writerUndoInEditor = document.querySelector('#editor')?.contains(event.target)
      window.removeEventListener('keydown', undoFocus, true)
    }, true)
  })
  await apply()
  await until(async () => (await sqlBlocks()).at(-1).props._query.sql === revisedSql)
  assert.equal((await sqlBlocks()).at(-1).props._query.sql, revisedSql)
  await page.keyboard.press('ControlOrMeta+z')
  assert.equal(await page.evaluate(() => window.__writerUndoInEditor), true, '立即撤销必须由笔记编辑器接收')
  await until(async () => (await sqlBlocks()).at(-1).props._query.sql === original)
  assert.equal((await sqlBlocks()).at(-1).props._query.sql, original, '一次撤销还原生成前的 SQL')
  await shot('writer-sql-undone', page.locator('#editor'))
  console.log('PASS two SQL drafts and local samples, explicit apply, immediate Ctrl+Z in the editor restored original SQL')

  await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').last().click()
  const cancelledOriginal = (await sqlBlocks()).at(-1).props._query.sql
  const cancelled = await sendDraft('这稿会停止')
  await page.locator('#editor .blk-ask-go').last().click()
  assert.equal(await until(() => cancelled.response.destroyed && !cancelled.response.writableEnded), true, '停止按钮应中止尚未结束的真实 SSE HTTP 响应')
  tryLateReply(cancelled.response)
  assert.equal(await until(async () => (await sqlBlocks()).at(-1).props._query.sql === cancelledOriginal && await row.getAttribute('data-state') === 'editing' && await preview.isHidden() && await applyButton.isHidden()), true, '停止后的迟到回执不得写回，旧稿动作应隐藏')
  await shot('writer-stopped', page.locator('#editor'))

  await page.locator('#editor .blk-sql-act[aria-label="让 AI 写"]').last().click()
  const deleting = (await sqlBlocks()).at(-1)
  const deletingRun = await sendDraft('删源期间的稿')
  await invoke('core.block/delete', { blockId: deleting.id, targetIds: [deleting.id] })
  assert.equal(await until(() => deletingRun.response.destroyed && !deletingRun.response.writableEnded), true, '删除来源应中止尚未结束的真实 SSE HTTP 响应')
  tryLateReply(deletingRun.response)
  assert.equal((await sqlBlocks()).some((b) => b.id === deleting.id), false, '探针删除了生成来源')
  assert.equal(await row.count(), 0, '删除来源后行级 writer 应被卸载，迟到回执无法重建可应用稿')
  await shot('writer-source-deleted', page.locator('#editor'))

  await invoke('core.page/create', { name: 'HTML 确认' })
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('/widget')
  await page.keyboard.press('Enter')
  await page.locator('#editor .blk-ask-input').last().waitFor()
  const widgetBefore = await page.evaluate(() => {
    const id = document.querySelector('#editor .blk-widget')?.closest('.blk')?.dataset.blockId
    const block = window.__qua.allBlocks().find((b) => b.id === id)
    return { id, content: block?.content, props: block?.props }
  })
  const widgetInput = page.locator('#editor .blk-ask-input').last()
  await widgetInput.fill('做一个只显示本地标题的小工具')
  const widgetPending = nextChat()
  await widgetInput.press('Enter')
  const [widgetResponse, widgetBody] = await widgetPending
  assert.equal(widgetBody.stream, true)
  send(widgetResponse, html)
  await preview.waitFor({ state: 'visible' })
  assert.equal(await preview.textContent(), html, 'HTML 草稿按文本预览')
  const widgetStillOriginal = await page.evaluate((before) => {
    const block = window.__qua.allBlocks().find((b) => b.id === before.id)
    return Boolean(block) && JSON.stringify(block.content) === JSON.stringify(before.content) && JSON.stringify(block.props) === JSON.stringify(before.props)
  }, widgetBefore)
  assert.equal(widgetStillOriginal, true, 'HTML 预览不得提前改写来源块')
  await shot('writer-html-preview', page.locator('#editor'))
  await finish(widgetResponse)
  await applyButton.waitFor({ state: 'visible' })
  const staticPreview = row.frameLocator('iframe.blk-ask-static')
  await staticPreview.locator('h2').waitFor()
  assert.equal(await staticPreview.locator('h2').textContent(), 'Local draft')
  assert.equal(await staticPreview.locator('script').count(), 0, '静态稿不含运行脚本')
  assert.equal(await row.locator('webview').count(), 0, '草稿没有连接执行桥')
  await shot('writer-html-ready', page.locator('#editor'))
  await apply()
  await page.locator('#editor .blk-widget-allow').waitFor()
  assert.equal(await page.locator('#editor .blk-widget-allow').isVisible(), true, '应用 HTML 后仍需小工具运行确认')
  const widgetAfterApply = await page.evaluate((id) => window.__qua.allBlocks().find((b) => b.id === id)?.props?._code ?? '', widgetBefore.id)
  assert.equal(widgetAfterApply, html, '确认应用后才写入 HTML 源')
  const guestRanBeforeAllow = await app.evaluate(({ webContents }) => {
    const guest = webContents.getAllWebContents().find((w) => w.getURL().startsWith('qua-widget:'))
    return guest ? guest.executeJavaScript('window.generatedRan === true') : false
  })
  assert.notEqual(guestRanBeforeAllow, true, '应用稿件本身不能代替 HTML 执行确认')
  await shot('writer-html-needs-run-confirmation', page.locator('#editor'))
})

console.log('assistant writer probe passed')
