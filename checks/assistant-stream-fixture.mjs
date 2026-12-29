import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))

export async function withStreamingAssistant(run, sessions = [{ id: 'a' }], provider = {}, connections = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-assistant-stream-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const model = 'local-chat'
  const config = '7'.padStart(32, '0')
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    let raw = ''
    request.setEncoding('utf8')
    for await (const part of request) raw += part
    const body = JSON.parse(raw)
    response.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json', 'cache-control': 'no-cache' })
    response.flushHeaders()
    server.emit('chat', response, body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const primary = { id: config, name: '本地模型', baseUrl, ...provider, models: [model], defaultModel: model }
  const prefs = typeof connections === 'function' ? connections(primary) : connections
  const seed = {
    ai: { configs: [primary], authMode: 'ask', ...prefs },
    assistantSessions: {
      activeId: sessions[0].id,
      sessions: sessions.map(session => ({
        createdAt: Date.now(), updatedAt: Date.now(), title: '', draft: '', messages: [],
        materials: { kind: 'explicit', scope: [] }, attachments: [],
        selectedModel: config + ':' + model, permission: 'read', reasoningTarget: '', reasoningSelected: '',
        ...session,
      })),
    },
  }
  const send = (response, content) => response.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n')
  const finish = response => response.end('data: [DONE]\r\n\r\n')
  const selector = '.ai-batch[data-view="dock"]:not([hidden])'
  const live = selector + ' .batch-msg-streaming .batch-answer-text'
  let app
  try {
    const entry = join(root, 'checks', 'assistant-hidden.cjs')
    app = await _electron.launch({ args: [entry, '--user-data-dir=' + dir, '--no-sandbox', '--disable-gpu', '--lang=zh-CN'], env })
    const page = await app.firstWindow()
    const hidden = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible()))
    assert.equal(await hidden(), true, '助手探针不能显示窗口')
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(20000)
    const ready = () => page.waitForFunction(() => Boolean(window.__qua && localStorage.getItem('qua.device')))
    await ready()
    await app.context().addInitScript(value => {
      if (window !== window.top || sessionStorage.getItem('assistant-seeded')) return
      sessionStorage.setItem('assistant-seeded', '1')
      const prefs = JSON.parse(localStorage.getItem('qua.device'))
      Object.assign(prefs.data?.prefs ?? prefs, value)
      localStorage.setItem('qua.device', JSON.stringify(prefs))
    }, seed)
    await page.reload()
    await ready()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => window.__qua.quiet?.(true))
    await page.locator('#assistant-toggle').click()
    const card = page.locator(selector)
    const input = card.locator('textarea.batch-question')
    const shot = async (name, target = card) => {
      if (!env.QUA_ASSISTANT_SHOTS) return
      await page.locator('.toast', { hasText: '全局键' }).first().waitFor({ state: 'hidden' })
      await target.screenshot({ path: join(env.QUA_ASSISTANT_SHOTS, name + '.png'), animations: 'disabled' })
    }
    const nextChat = () => once(server, 'chat', { signal: AbortSignal.timeout(10000) })
    const ask = async question => {
      await input.fill(question)
      const pending = nextChat()
      await input.press('Enter')
      const [response, body] = await pending
      assert.equal(body.model, model)
      assert.equal(body.stream, true)
      return response
    }
    await input.waitFor()
    const setZoom = async factor => {
      const win = await app.browserWindow(page)
      await win.evaluate((w, zoom) => w.webContents.setZoomFactor(zoom), factor)
      await page.waitForFunction(zoom =>
        Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--qua-page-zoom')) - zoom) < 0.001, factor)
    }
    let requests = 0
    server.on('chat', () => { requests++ })
    await run({ app, page, card, input, ask, nextChat, send, finish, shot, selector, live, model, setZoom, countRequests: () => requests })
    assert.equal(await hidden(), true, '助手探针结束时仍应保持窗口隐藏')
    assert.deepEqual(errors, [], '助手渲染期间不应产生未捕获的错误')
  } finally {
    server.close()
    server.closeAllConnections()
    await app?.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
}
