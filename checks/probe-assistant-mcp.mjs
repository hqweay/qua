/**
 * Hidden Electron probe for external MCP settings and the initialize-only check.
 * Every protocol request goes to this process's loopback fixture; no external host is used.
 * Run after `pnpm build:test && pnpm build:electron`: `node checks/probe-assistant-mcp.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const requests = []
let releaseLate
let stream
let streamEnded
const mcp = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/events') {
    stream = response
    streamEnded = once(response, 'close', { signal: AbortSignal.timeout(6000) }).then(() => true, () => false)
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    response.write(': keep-alive\n\nevent: endpoint\ndata: /messages?session=local-test\n\n')
    return
  }
  let raw = ''
  request.setEncoding('utf8')
  for await (const part of request) raw += part
  const body = JSON.parse(raw)
  requests.push({ method: request.method, path: request.url, body })
  assert.equal(request.method, 'POST', 'MCP probe must send POST')
  assert.equal(body.method, 'initialize', 'MCP probe must only negotiate initialize')
  if (request.url === '/messages?session=local-test') {
    assert.ok(stream, 'SSE must open the event channel first')
    response.writeHead(202).end()
    const payload = { jsonrpc: '2.0', id: body.id, result: {
      protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'Notes SSE', version: '1.0' },
    } }
    stream.write('event: message\ndata: ' + JSON.stringify(payload) + '\n\n')
    return
  }
  if (request.url === '/initialize-late') {
    await new Promise(resolve => { releaseLate = resolve })
  }
  if (request.url === '/initialize-unauthorized') {
    response.writeHead(401, { 'content-type': 'application/json' }).end('{}')
    return
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    jsonrpc: '2.0',
    id: body.id,
    result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'Loopback Fixture MCP', version: '1.0' } },
  }))
})
mcp.listen(0, '127.0.0.1')
await once(mcp, 'listening')
const baseUrl = `http://127.0.0.1:${mcp.address().port}`
const readAi = page => page.evaluate(() => {
  const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
  return (raw.data?.prefs ?? raw).ai ?? {}
})
const savedDelegation = (page, enabled) => page.waitForFunction(on => {
  const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
  return (raw.data?.prefs ?? raw).ai?.delegation === (on ? true : undefined)
}, enabled)
const savedServer = (page, id, expected) => page.waitForFunction(({ id, expected }) => {
  const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
  const ai = (raw.data?.prefs ?? raw).ai ?? {}
  const server = ai.mcpServers?.find(item => item.id === id)
  if (expected === null) return server === undefined
  return server !== undefined && Object.entries(expected).every(([key, value]) => server[key] === value)
}, { id, expected })

try {
  await withStreamingAssistant(async ({ app, page, card, shot }) => {
    page.setDefaultTimeout(10000)
    if (process.env.QUA_ASSISTANT_SHOTS) mkdirSync(process.env.QUA_ASSISTANT_SHOTS, { recursive: true })
    await app.evaluate(({ ipcMain }) => {
      globalThis.__mcpProbeAgentDetectCalls = []
      globalThis.__mcpProbeAgentDetectStage = 'startup'
      ipcMain.removeHandler('qua:ai/agents/detect')
      ipcMain.handle('qua:ai/agents/detect', () => {
        globalThis.__mcpProbeAgentDetectCalls.push(globalThis.__mcpProbeAgentDetectStage)
        return []
      })
      globalThis.__mcpProbeSecretWrites = []
      globalThis.__mcpProbeSecretPresent = false
      ipcMain.removeHandler('qua:ai/set-secret')
      ipcMain.handle('qua:ai/set-secret', (_event, _id, value) => {
        if (globalThis.__mcpWaitForSecret) {
          return new Promise(resolve => { globalThis.__mcpRejectSecret = () => resolve({ ok: false }) })
        }
        if (globalThis.__mcpFailClear && !value) return { ok: false }
        const present = typeof value === 'string' && value.length > 0
        globalThis.__mcpProbeSecretWrites.push(present)
        globalThis.__mcpProbeSecretPresent = present
        return { ok: true }
      })
      ipcMain.removeHandler('qua:ai/has-secret')
      ipcMain.handle('qua:ai/has-secret', () => ({ ok: true, has: globalThis.__mcpProbeSecretPresent }))
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await app.evaluate(() => { globalThis.__mcpProbeAgentDetectStage = 'initial-ai-settings' })
    await card.locator('.batch-settings-btn').click()
    await page.locator('.settings-page--ai .ai-config-overview').waitFor()
    await page.locator('.ai-config-overview').getByText(/不支持|暂无已登录/).waitFor()
    const initialAgentDetectCalls = await app.evaluate(() => [...globalThis.__mcpProbeAgentDetectCalls])
    assert.deepEqual(initialAgentDetectCalls, ['initial-ai-settings'],
      'opening AI settings performs one initial silent CLI detection')
    await page.locator('[data-ai-tab="mcp"]').click()
    await page.locator('[data-ai-tab="mcp"][aria-selected="true"]').waitFor()
    const pane = page.locator('[data-settings="ai-mcp"]')
    const editor = pane.locator('[data-ai-mcp-editor]')
    await pane.locator('[data-ai-mcp-native]').waitFor()
    await app.evaluate(() => { globalThis.__mcpProbeAgentDetectStage = 'mcp-settings' })
    await shot('mcp-settings-empty', page.locator('.settings-face'))

    await pane.locator('[data-ai-mcp-add]').click()
    await editor.waitFor()
    await editor.locator('[data-ai-mcp-name]').fill('Loopback MCP')
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-ok`)
    await editor.locator('[data-ai-mcp-cancel]').click()
    assert.equal((await readAi(page)).mcpServers, undefined, 'cancelled new server must not persist')

    await pane.locator('[data-ai-mcp-add]').click()
    await editor.locator('[data-ai-mcp-name]').fill('Loopback MCP')
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-ok`)
    const requestHeaders = editor.locator('[data-ai-mcp-headers]')
    assert.equal(await requestHeaders.isVisible(), false, 'extra headers are collapsed by default')
    await editor.locator('[data-ai-mcp-advanced] > summary').click()
    await requestHeaders.fill('X-Fixture: local-only')
    await editor.locator('[data-ai-mcp-save]').click()
    await page.waitForFunction(() => {
      const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
      return ((raw.data?.prefs ?? raw).ai?.mcpServers?.length ?? 0) === 1
    })
    let server = (await readAi(page)).mcpServers[0]
    assert.equal(server.name, 'Loopback MCP')
    assert.equal(server.url, `${baseUrl}/initialize-ok`)
    assert.deepEqual(server.headers, [{ name: 'X-Fixture', value: 'local-only' }])
    const id = server.id
    const entry = pane.locator(`[data-ai-mcp-server="${id}"]`)
    await entry.waitFor()
    await shot('mcp-settings-configured', page.locator('.settings-face'))

    const toggle = entry.locator(`[data-ai-mcp-toggle="${id}"]`)
    await toggle.click()
    await savedServer(page, id, { enabled: false })
    assert.equal(await entry.getAttribute('data-ai-mcp-enabled'), '0')
    await toggle.click()
    await savedServer(page, id, {})
    assert.equal(await entry.getAttribute('data-ai-mcp-enabled'), '1')

    await entry.locator(`[data-ai-mcp-probe="${id}"]`).click()
    const status = entry.locator(`[data-ai-mcp-status="${id}"]`)
    await page.waitForFunction(id => /Loopback Fixture MCP/.test(document.querySelector(`[data-ai-mcp-status="${id}"]`)?.textContent ?? ''), id)
    assert.match(await status.innerText(), /Loopback Fixture MCP/, 'initialize result should identify the local fixture')
    const successRequest = requests.find(item => item.path === '/initialize-ok')
    assert.ok(successRequest, 'the probe must reach the loopback initialize endpoint')
    assert.deepEqual(Object.keys(successRequest.body).sort(), ['id', 'jsonrpc', 'method', 'params'])
    await shot('mcp-settings-initialize-ok', page.locator('.settings-face'))

    assert.match(await entry.locator(`[data-ai-mcp-status="${id}"]`).innerText(), /Loopback Fixture MCP/,
      'cancelled edit keeps the last successful probe state')

    await pane.locator('[data-ai-mcp-add]').click()
    await editor.locator('[data-ai-mcp-name]').fill('Unsaved MCP Draft')
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-ok`)
    const advanced = editor.locator('[data-ai-mcp-advanced]')
    await advanced.locator('summary').click()
    await advanced.locator('[data-ai-mcp-headers]').fill('X-Draft: preserve across tabs')
    await shot('mcp-settings-advanced-headers', page.locator('.settings-face'))
    await page.locator('[data-ai-tab="model"]').click()
    await page.locator('[data-ai-tab="model"][aria-selected="true"]').waitFor()
    const mcpBeforeDelegation = structuredClone((await readAi(page)).mcpServers)
    const delegationDisclosure = page.locator('[data-settings="ai-model"] details.ai-config-advanced')
    if (!(await delegationDisclosure.evaluate(node => node.open))) await delegationDisclosure.locator('summary').click()
    const delegation = page.locator('[data-ai-toggle="delegation"]')
    await delegation.waitFor()
    const delegationBefore = await delegation.getAttribute('aria-checked')
    await delegation.click()
    await savedDelegation(page, delegationBefore !== 'true')
    assert.deepEqual((await readAi(page)).mcpServers, mcpBeforeDelegation,
      'changing extra delegation while an MCP draft is open must not mutate saved MCP connections')
    await delegation.click()
    await savedDelegation(page, delegationBefore === 'true')
    assert.deepEqual((await readAi(page)).mcpServers, mcpBeforeDelegation,
      'reverting extra delegation must still leave MCP connections unchanged')
    await page.locator('[data-ai-tab="mcp"]').click()
    await page.locator('[data-ai-tab="mcp"][aria-selected="true"]').waitFor()
    await editor.waitFor()
    assert.equal(await editor.locator('[data-ai-mcp-name]').inputValue(), 'Unsaved MCP Draft')
    assert.equal(await editor.locator('[data-ai-mcp-url]').inputValue(), `${baseUrl}/initialize-ok`)
    assert.equal(await advanced.locator('[data-ai-mcp-headers]').inputValue(), 'X-Draft: preserve across tabs')
    await editor.locator('[data-ai-mcp-cancel]').click()
    assert.equal((await readAi(page)).mcpServers.length, 1, 'cancel after AI tab navigation must discard the new draft')


    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-unauthorized`)
    await editor.locator('[data-ai-mcp-save]').click()
    await savedServer(page, id, { url: `${baseUrl}/initialize-unauthorized` })
    await entry.locator(`[data-ai-mcp-probe="${id}"]`).click()
    await page.waitForFunction(id => {
      const text = document.querySelector(`[data-ai-mcp-status="${id}"]`)?.textContent ?? ''
      return /授权|鉴权|HTTP 401|401/.test(text)
    }, id)
    assert.match(await status.innerText(), /HTTP 401/, 'preserve the response code')
    assert.match(await status.innerText(), /授权失败|鉴权失败|authorization failed/i, 'explain that authorization failed')
    assert.match(await status.innerText(), /令牌|token/i, 'explain what to correct')
    const authRecoveryEdit = entry.locator(`[data-ai-mcp-edit="${id}"]`)
    assert.equal(await authRecoveryEdit.isEnabled(), true, 'failed auth leaves a direct edit action to correct credentials')
    assert.match(await authRecoveryEdit.getAttribute('aria-label'), /编辑令牌|Edit token/)
    await shot('mcp-settings-initialize-error', page.locator('.settings-face'))

    await authRecoveryEdit.click()
    const authField = editor.locator('[data-ai-mcp-token]')
    assert.equal(await authField.evaluate(el => el === document.activeElement), true, '401 recovery opens the token field')
    assert.equal(await authField.inputValue(), '', 'a stored secret must not be filled back into the form')
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-late`)
    await editor.locator('[data-ai-mcp-save]').click()
    await savedServer(page, id, { url: `${baseUrl}/initialize-late` })
    await entry.locator(`[data-ai-mcp-probe="${id}"]`).click()
    await page.waitForFunction(id => document.querySelector(`[data-ai-mcp-server="${id}"] [data-ai-mcp-probe]`)?.getAttribute('aria-busy') === 'true', id)
    for (let i = 0; i < 50 && !releaseLate; i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(typeof releaseLate, 'function', 'late initialize request should be held by the loopback fixture')
    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/initialize-ok`)
    await editor.locator('[data-ai-mcp-save]').click()
    await savedServer(page, id, { url: `${baseUrl}/initialize-ok` })
    assert.equal(await entry.locator(`[data-ai-mcp-probe="${id}"]`).isEnabled(), true,
      'saving a new endpoint allows a new probe before the previous one completes')
    releaseLate()
    await page.waitForTimeout(100)
    assert.doesNotMatch(await status.innerText(), /Loopback Fixture MCP|401|授权|鉴权/,
      'a late response for the replaced endpoint must not overwrite the current probe state')
    assert.equal(await entry.locator('[data-ai-mcp-probe]').getAttribute('aria-busy'), 'false')
    await shot('mcp-settings-stale-result-isolated', page.locator('.settings-face'))

    const fakeToken = 'probe-only-mcp-token-not-a-credential'
    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-token]').fill(fakeToken)
    await app.evaluate(() => { globalThis.__mcpWaitForSecret = true })
    const saveToken = editor.locator('[data-ai-mcp-save]')
    await saveToken.click()
    assert.equal(await saveToken.getAttribute('aria-busy'), 'true')
    assert.equal(await pane.locator('[data-ai-mcp-machine-settings]').isDisabled(), true)
    assert.equal(await pane.locator('[data-ai-mcp-add]').isDisabled(), true)
    await app.evaluate(() => {
      globalThis.__mcpWaitForSecret = false
      globalThis.__mcpRejectSecret()
    })
    await editor.locator('.ai-cap-error').waitFor()
    assert.equal(await saveToken.isEnabled(), true)
    assert.equal((await readAi(page)).mcpServers.find(item => item.id === id).auth, undefined)
    assert.equal(await pane.locator('[data-ai-mcp-machine-settings]').isEnabled(), true)
    await saveToken.click()
    await savedServer(page, id, { auth: 'bearer' })
    await page.waitForFunction(() => JSON.stringify(JSON.parse(localStorage.getItem('qua.device') ?? '{}')).includes('probe-only-mcp-token-not-a-credential') === false)
    let secretWrites = await app.evaluate(() => [...globalThis.__mcpProbeSecretWrites])
    assert.deepEqual(secretWrites, [true], 'only the boolean fact of a non-empty fake token is observed by the IPC mock')
    assert.equal(await app.evaluate(() => globalThis.__mcpProbeSecretPresent), true)
    assert.equal(JSON.stringify(await readAi(page)).includes(fakeToken), false, 'fake token never enters device preferences')

    const beforeWrongOrigin = requests.length
    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-url]').fill(`http://localhost:${mcp.address().port}/initialize-ok`)
    await editor.locator('[data-ai-mcp-save]').click()
    await editor.locator('[data-ai-mcp-url][aria-invalid="true"]').waitFor()
    assert.equal(await editor.locator('[data-ai-mcp-url]').evaluate(input => document.activeElement === input), true,
      'origin-bound token validation focuses the URL that must be corrected')
    assert.equal(requests.length, beforeWrongOrigin, 'origin mismatch is a form validation failure and must not probe either host')
    assert.equal((await readAi(page)).mcpServers.find(item => item.id === id).url, `${baseUrl}/initialize-ok`)
    assert.equal((await readAi(page)).mcpServers.find(item => item.id === id).auth, 'bearer')
    await editor.locator('[data-ai-mcp-cancel]').click()

    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-token-clear]').click()
    await editor.locator('[data-ai-mcp-cancel]').click()
    await page.waitForTimeout(80)
    secretWrites = await app.evaluate(() => [...globalThis.__mcpProbeSecretWrites])
    assert.deepEqual(secretWrites, [true], 'cancel after requesting token removal leaves the saved token untouched')
    assert.equal(await app.evaluate(() => globalThis.__mcpProbeSecretPresent), true)
    assert.equal((await readAi(page)).mcpServers.find(item => item.id === id).auth, 'bearer')

    await entry.locator(`[data-ai-mcp-edit="${id}"]`).click()
    await editor.locator('[data-ai-mcp-token-clear]').click()
    await editor.locator('[data-ai-mcp-save]').click()
    await page.waitForFunction(id => {
      const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
      const ai = (raw.data?.prefs ?? raw).ai ?? {}
      return ai.mcpServers?.find(item => item.id === id)?.auth !== 'bearer'
    }, id)
    secretWrites = await app.evaluate(() => [...globalThis.__mcpProbeSecretWrites])
    assert.deepEqual(secretWrites, [true, false], 'token is cleared only when the edited server is saved')
    assert.equal(await app.evaluate(() => globalThis.__mcpProbeSecretPresent), false)
    assert.equal(JSON.stringify(await readAi(page)).includes(fakeToken), false)
    await shot('mcp-settings-token-cleared', page.locator('.settings-face'))

    await entry.locator('[data-ai-mcp-edit]').click()
    await editor.locator('[data-ai-mcp-transport]').selectOption('sse')
    await editor.locator('[data-ai-mcp-url]').fill(`${baseUrl}/events`)
    await editor.locator('[data-ai-mcp-save]').click()
    await savedServer(page, id, { url: `${baseUrl}/events`, transport: 'sse' })
    await entry.locator('[data-ai-mcp-probe]').click()
    await status.filter({ hasText: 'Notes SSE' }).waitFor()
    assert.equal(requests.filter(item => item.path === '/messages?session=local-test').length, 1)
    assert.equal(await streamEnded, true, 'receipt of initialize closes the event stream without waiting for server EOF')
    await shot('mcp-settings-sse', page.locator('.settings-face'))
    console.log('PASS SSE channel GET, endpoint POST initialize, response on GET, client-side close')
    const mcpAgentDetectCalls = await app.evaluate(() => [...globalThis.__mcpProbeAgentDetectCalls])
    assert.deepEqual(mcpAgentDetectCalls, initialAgentDetectCalls,
      'MCP page edits and initialize requests add no CLI detection to the initial AI settings baseline')
    const machineJump = pane.locator('[data-ai-mcp-machine-settings]')
    await machineJump.click()
    await page.locator('[data-settings-tab="api"][aria-current="page"]').waitFor()
    await page.locator('.settings-page[data-settings-page="api"]').waitFor()
    await page.locator('[data-settings="api"] [data-api-mcp-endpoint]').waitFor()
    await app.evaluate(() => { globalThis.__mcpProbeAgentDetectStage = 'ai-tools-return' })
    await page.locator('[data-ai-tools]').click()
    await page.locator('[data-ai-tab="mcp"][aria-selected="true"]').waitFor()
    await page.locator('[data-ai-mcp-native]').waitFor()
    await page.locator('.ai-config-overview').getByText(/不支持|暂无已登录/).waitFor()
    const finalAgentDetectCalls = await app.evaluate(() => [...globalThis.__mcpProbeAgentDetectCalls])
    assert.deepEqual(finalAgentDetectCalls, [...initialAgentDetectCalls, 'ai-tools-return'],
      'returning through AI tools performs one normal panel initialization and no MCP-specific detection')
    await page.setViewportSize({ width: 940, height: 820 })
    await shot('mcp-settings-narrow', page.locator('.settings-face'))
    const geometry = await page.locator('.settings-face').evaluate(root => {
      const page = root.querySelector('.settings-page[data-settings-page="ai"]')
      const pane = page?.querySelector('[data-settings="ai-mcp"]')
      const entries = [
        ['settings-face', root],
        ['settings-page', page],
        ['ai-mcp', pane],
        ...Array.from(pane?.querySelectorAll('[data-ai-mcp-native], [data-ai-mcp-server], [data-ai-mcp-editor]') ?? [])
          .map(node => [node.getAttribute('data-ai-mcp-server') ?? node.getAttribute('data-ai-mcp-editor') ?? 'native', node]),
      ]
      return entries.filter(([, node]) => node).map(([name, node]) => [name, node.clientWidth, node.scrollWidth])
    })
    for (const [name, width, scroll] of geometry) {
      assert.ok(width > 0 && scroll <= width + 1, `${name} overflows the 940px settings view: ${scroll}px > ${width}px`)
    }
    const settingsPageWidth = geometry.find(([name]) => name === 'settings-page')?.[1] ?? 0
    assert.ok(settingsPageWidth > 0 && settingsPageWidth <= 760,
      `MCP probe should exercise the settings page's 760px content cap, got ${settingsPageWidth}px`)

    await entry.locator('[data-ai-mcp-edit]').click()
    await editor.locator('[data-ai-mcp-token]').fill(fakeToken)
    await editor.locator('[data-ai-mcp-save]').click()
    await savedServer(page, id, { auth: 'bearer' })
    await app.evaluate(() => { globalThis.__mcpFailClear = true })
    const remove = async () => {
      await entry.locator('[data-ai-mcp-delete]').click()
      await page.locator('.confirm .confirm-ok').click()
    }
    await remove()
    await entry.locator('[data-probe-state="remove-failed"]').waitFor()
    assert.equal((await readAi(page)).mcpServers[0].id, id, 'deleting the token failed, keep the connection')
    assert.equal(await app.evaluate(() => globalThis.__mcpProbeSecretPresent), true)
    await app.evaluate(() => { globalThis.__mcpFailClear = false })
    await remove()
    await entry.waitFor({ state: 'detached' })
    await savedServer(page, id, null)
    assert.equal(await app.evaluate(() => globalThis.__mcpProbeSecretPresent), false)
    assert.equal(((await readAi(page)).mcpServers ?? []).length, 0)
    console.log('PASS failed token removal kept the server; retry cleared the mock credential and server')
    assert.equal(requests.every(item => item.body.method === 'initialize'), true,
      'probe must not call tools or send another MCP method')
    console.log('PASS hidden MCP probe: add/cancel, cross-tab draft retention, advanced headers, enable/disable, initialize success and actionable 401, stale response isolation, mocked token save/cancel/origin validation/clear, narrow layout, machine settings jump, and legacy detection baseline isolation')
  })
} finally {
  releaseLate?.()
  mcp.close()
  mcp.closeAllConnections()
}
