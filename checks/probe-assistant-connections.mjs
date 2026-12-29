/**
 * Hidden, isolated Electron coverage for HTTP provider presets and ACP drafts.
 * The ACP catalogue and negotiation reply are injected into this temporary app's
 * IPC handlers; this probe never installs, signs in, or starts a real agent.
 * Run after isolated builds: `node checks/probe-assistant-connections.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const fixtureCatalog = {
  ok: true,
  entries: [{
    id: 'fixture-local',
    name: 'Fixture Local Agent',
    version: '1.0',
    source: 'temporary test app',
    license: 'MIT',
    command: 'fixture-agent',
    args: ['--acp'],
    kind: 'binary',
  }],
}
const fixtureProbe = {
  ok: true,
  phase: 'done',
  error: '',
  authStatus: { state: 'authenticated', accounts: ['Research workspace'] },
  capabilities: {
    protocolVersion: 1,
    agent: { name: 'Fixture Agent', version: '1.0' },
    authMethods: [],
    sessions: { load: false, resume: false, list: false },
    tools: { acpToolCalls: true, mcpStdio: true, mcpHttp: false, mcpSse: false },
    prompt: { image: false, audio: false, embeddedContext: false },
    modes: { available: [], currentId: '', canSelect: false },
    models: {
      currentId: 'model-a',
      available: [
        { id: 'model-a', name: 'Model A' },
        { id: 'model-b', name: 'Model B' },
      ],
    },
  },
}

const readDevice = page => page.evaluate(() => JSON.parse(localStorage.getItem('qua.device') ?? '{}'))
const readPrefs = async page => {
  const raw = await readDevice(page)
  return raw.data?.prefs ?? raw
}
const readAi = async page => (await readPrefs(page)).ai ?? {}
const waitSavedAi = (page, kind, expected) => page.waitForFunction(({ kind, expected }) => {
  const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
  const ai = (raw.data?.prefs ?? raw).ai ?? {}
  switch (kind) {
    case 'config-count': return ai.configs?.length === expected
    case 'config-protocol': return ai.configs?.some(config => config.id === expected.id && config.protocol === expected.protocol) === true
    case 'acp-name': return ai.acpInstances?.some(instance => instance.name === expected) === true
    case 'acp-enabled': return ai.acpInstances?.some(instance => instance.id === expected.id && instance.enabled === expected.enabled) === true
    case 'acp-command': return ai.acpInstances?.some(instance => instance.id === expected.id && instance.command === expected.command) === true
    case 'acp-tools': {
      const instance = ai.acpInstances?.find(item => item.id === expected.id)
      return instance !== undefined && (expected.tools === 'none' ? instance.tools === 'none' : instance.tools !== 'none')
    }
    default: return false
  }
}, { kind, expected })
const shot = async (capture, name, target) => capture(name, target)

await withStreamingAssistant(async ({ app, page, card, shot: capture }) => {
  page.setDefaultTimeout(10000)
  if (process.env.QUA_ASSISTANT_SHOTS) mkdirSync(process.env.QUA_ASSISTANT_SHOTS, { recursive: true })

  await app.evaluate(({ ipcMain }, fixture) => {
    ipcMain.removeHandler('qua:ai/agents/detect')
    ipcMain.handle('qua:ai/agents/detect', async () => [])
    ipcMain.removeHandler('qua:ai/has-secret')
    ipcMain.handle('qua:ai/has-secret', async () => ({ ok: true, has: false }))
    ipcMain.removeHandler('qua:ai/set-secret')
    ipcMain.handle('qua:ai/set-secret', async () => ({ ok: false }))
    ipcMain.removeHandler('qua:ai/acp/catalog')
    globalThis.__assistantConnectionsCatalogCalls = 0
    ipcMain.handle('qua:ai/acp/catalog', async () => {
      globalThis.__assistantConnectionsCatalogCalls++
      return fixture.catalog
    })
    ipcMain.removeHandler('qua:ai/acp/probe')
    globalThis.__assistantConnectionsProbeRequests = []
    ipcMain.handle('qua:ai/acp/probe', async (_event, instance) => {
      globalThis.__assistantConnectionsProbeRequests.push({ id: instance?.id, command: instance?.command, args: instance?.args })
      return fixture.probe
    })
  }, { catalog: fixtureCatalog, probe: fixtureProbe })

  await page.setViewportSize({ width: 1440, height: 900 })
  await card.locator('.batch-settings-btn').click()
  await page.locator('.settings-page--ai').waitFor()
  assert.match(await page.locator('.settings-page-title').innerText(), /AI 助手/)
  await shot(capture, 'connections-settings-overview', page.locator('.settings-face'))

  await page.locator('button[data-ai-overview-card="agents"]').click()
  await page.locator('button[data-ai-tab="agents"][aria-selected="true"]').waitFor()
  const agentsMore = page.locator('button[data-ai-agents-more]')
  await agentsMore.waitFor()
  await agentsMore.click()
  const acpSearch = page.locator('input[data-ai-acp-search]')
  await acpSearch.waitFor()
  assert.equal(await acpSearch.evaluate(input => document.activeElement === input), true,
    'agent overview shortcut should focus ACP search')
  await page.locator('[data-ai-acp-source="common"]').click()
  await shot(capture, 'connections-acp-all-presets', page.locator('.settings-face'))
  const count = page.locator('[data-ai-acp-count]')
  const total = await page.locator('[data-ai-acp-candidate]').count()
  assert.equal(await count.innerText(), String(total))
  await acpSearch.fill('o')
  await acpSearch.pressSequentially('pencode')
  assert.equal(await acpSearch.inputValue(), 'opencode', 'typing after shortcut should continue in ACP search')
  assert.equal(await acpSearch.evaluate(input => document.activeElement === input), true,
    'rerendering search results must keep the ACP search focused')
  assert.equal(await page.locator('[data-ai-acp-candidate="opencode"]').isVisible(), true)
  assert.equal(await page.locator('[data-ai-acp-candidate="qwen"]').isVisible(), false)
  const matching = await page.locator('[data-ai-acp-candidate]:visible').count()
  assert.ok(matching > 0 && matching < total)
  assert.equal(await count.innerText(), matching + ' / ' + total)
  await shot(capture, 'connections-acp-search-focus', page.locator('.settings-face'))
  await page.locator('input[data-ai-acp-search]').fill('')

  await page.locator('button[data-ai-tab="providers"]').click()
  await page.locator('[data-ai-preset-toggle]').click()
  const presetSearch = page.locator('[data-ai-preset-search]')
  await presetSearch.waitFor()
  await shot(capture, 'connections-http-all-presets', page.locator('.settings-face'))
  await presetSearch.fill('minimax')
  assert.equal(await page.locator('[data-ai-preset]:visible').count(), 2)
  assert.match(await page.locator('[data-ai-preset="minimaxCn"]').innerText(), /中国/)
  assert.match(await page.locator('[data-ai-preset="minimax"]').innerText(), /国际/)
  await shot(capture, 'connections-regional-endpoints', page.locator('.settings-face'))
  await presetSearch.fill('api.minimax.cn')
  assert.equal(await page.locator('[data-ai-preset]:visible').count(), 1)
  assert.equal(await page.locator('[data-ai-preset="minimaxCn"]').isVisible(), true)
  console.log('PASS regional endpoint search selected only the requested MiniMax region')
  await presetSearch.fill('Messages')
  assert.equal(await page.locator('[data-ai-preset]:visible').count(), 1)
  assert.equal(await page.locator('[data-ai-preset="anthropic"]').isVisible(), true)
  await presetSearch.fill('ollama')
  assert.equal(await page.locator('[data-ai-preset="ollama"]').isVisible(), true, 'preset search should retain the matching local template')
  assert.equal(await page.locator('[data-ai-preset="openai"]').isVisible(), false, 'preset search should filter unrelated templates')
  await page.locator('[data-ai-preset-category="local"]').click()
  assert.equal(await page.locator('[data-ai-preset-category="local"]').getAttribute('aria-pressed'), 'true')
  await shot(capture, 'connections-http-preset-search', page.locator('.settings-face'))
  const beforePreset = await readAi(page)
  const beforeConfigs = structuredClone(beforePreset.configs)
  await page.locator('[data-ai-preset="ollama"]').click()
  await waitSavedAi(page, 'config-count', beforeConfigs.length + 1)
  const afterPreset = await readAi(page)
  const ollama = afterPreset.configs.find(config => config.name.toLowerCase().includes('ollama'))
  assert.ok(ollama, 'local preset must add a fresh Ollama provider')
  assert.equal(ollama.baseUrl, 'http://localhost:11434/v1')
  assert.equal(ollama.protocol ?? 'chat-completions', 'chat-completions')
  assert.deepEqual(afterPreset.configs.filter(config => config.id !== ollama.id), beforeConfigs,
    'choosing a preset must leave existing provider configs and model lists untouched')
  assert.equal(ollama.apiKey, undefined, 'preset must not copy or invent a secret')
  await shot(capture, 'connections-http-local-presets', page.locator('.settings-face'))

  const protocol = page.locator('[data-ai-http-protocol]')
  await protocol.click()
  await page.locator('.layer-item').filter({ hasText: 'OpenAI Responses' }).click()
  assert.equal(await protocol.getAttribute('data-protocol'), 'responses')
  await waitSavedAi(page, 'config-protocol', { id: ollama.id, protocol: 'responses' })
  assert.equal((await readAi(page)).configs.find(config => config.id === ollama.id)?.protocol, 'responses',
    'native HTTP protocol selection must persist without a test request')
  await shot(capture, 'connections-http-responses', page.locator('.settings-face'))

  const originalOllamaModels = structuredClone((await readAi(page)).configs.find(config => config.id === ollama.id).models)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('qua:ai/probe')
    globalThis.__assistantConnectionsHttpProbeRequest = null
    globalThis.__assistantConnectionsReleaseHttpProbe = null
    ipcMain.handle('qua:ai/probe', (_event, config) => {
      globalThis.__assistantConnectionsHttpProbeRequest = config
      return new Promise(resolve => { globalThis.__assistantConnectionsReleaseHttpProbe = resolve })
    })
  })
  const fetchModels = page.locator('[data-ai-fetch]')
  const fetchStatus = page.locator('[data-ai-fetch-status]')
  await fetchModels.click()
  await page.locator('[data-ai-fetch][aria-busy="true"]').waitFor()
  const pendingHttpProbe = await app.evaluate(() => globalThis.__assistantConnectionsHttpProbeRequest)
  assert.equal(pendingHttpProbe.id, ollama.id)
  assert.equal(pendingHttpProbe.protocol, 'responses')
  const changedEndpoint = 'http://127.0.0.1:11435/v1'
  const endpointInput = page.locator('.ai-provider-editor [data-ai-field="baseUrl"]')
  await endpointInput.fill(changedEndpoint)
  await endpointInput.press('Tab')
  await page.waitForFunction(({ id, url }) => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return ((raw.data?.prefs ?? raw).ai?.configs ?? []).some(config => config.id === id && config.baseUrl === url)
  }, { id: ollama.id, url: changedEndpoint })
  assert.equal(await fetchStatus.isHidden(), true, 'editing the endpoint clears the in-flight model fetch state')
  await app.evaluate(() => globalThis.__assistantConnectionsReleaseHttpProbe({ ok: true, models: ['stale-endpoint-model'] }))
  await page.waitForTimeout(100)
  const afterStaleHttpProbe = (await readAi(page)).configs.find(config => config.id === ollama.id)
  assert.deepEqual(afterStaleHttpProbe.models, originalOllamaModels,
    'models returned for the previous endpoint revision must not enter the current provider model list')
  assert.equal(afterStaleHttpProbe.baseUrl, changedEndpoint)
  assert.equal(await fetchStatus.isHidden(), true, 'late completion must not restore a cleared fetch status')
  console.log('PASS HTTP model fetch late result was discarded after endpoint revision changed')

  await page.locator('button[data-ai-tab="agents"]').click()
  await page.locator('[data-ai-acp]').waitFor()
  const acpTitle = page.locator('[data-ai-acp] .ai-acp-title-row h3')
  await acpTitle.waitFor()
  assert.equal((await acpTitle.innerText()).trim(), '更多本机助手 · ACP')
  await shot(capture, 'connections-acp-overview', page.locator('.settings-face'))

  const beforeCancelledDraft = await readAi(page)
  await page.locator('[data-ai-acp-source="common"]').click()
  const commonPreview = page.locator('[data-ai-acp-preview]')
  await acpSearch.fill('zcode')
  const bridge = page.locator('[data-ai-acp-candidate="zcode-bridge"]')
  assert.match(await bridge.innerText(), /ZCode · 第三方桥/)
  await bridge.click()
  assert.equal(await commonPreview.locator('code').innerText(), 'zcode-acp-server')
  assert.match(await commonPreview.innerText(), /ZCode · 第三方桥 · 实验性/)
  assert.match(await commonPreview.innerText(), /github\.com\/william0wang\/zcode-acp/)
  assert.match(await commonPreview.innerText(), /不使用笔记工具/)
  await shot(capture, 'connections-community-bridge', page.locator('.settings-face'))
  await commonPreview.locator('[data-ai-acp-add]').click()
  assert.equal(await page.locator('[data-ai-acp-draft-name]').inputValue(), 'ZCode')
  await page.locator('[data-ai-acp-draft-cancel]').click()
  assert.deepEqual(await readAi(page), beforeCancelledDraft, 'reviewing a community adapter must not enable or run it')
  console.log('PASS community adapter origin visible before adding, note tools default off, localized labels did not change the connection name')
  await acpSearch.fill('')
  await page.locator('[data-ai-acp-candidate="opencode"]').click()
  await commonPreview.waitFor()
  assert.match(await commonPreview.innerText(), /opencode[\s\S]*acp/)
  await shot(capture, 'connections-acp-common-template', page.locator('.settings-face'))
  await commonPreview.locator('[data-ai-acp-add]').click()
  const commonDraft = page.locator('[data-ai-acp-draft]')
  await commonDraft.waitFor()
  assert.equal(await commonDraft.locator('[data-ai-acp-draft-command]').inputValue(), 'opencode')
  assert.equal(await commonDraft.locator('[data-ai-acp-draft-args]').inputValue(), 'acp')
  await commonDraft.locator('[data-ai-acp-draft-cancel]').click()
  assert.deepEqual(await readAi(page), beforeCancelledDraft, 'cancelling a native template draft must not save it')

  await page.locator('[data-ai-acp-source="manual"]').click()
  const invalidDraft = page.locator('[data-ai-acp-draft]')
  await invalidDraft.waitFor()
  await invalidDraft.locator('[data-ai-acp-draft-name]').fill('Invalid draft')
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-save]').isDisabled(), true,
    'draft without a command must not be saveable')
  await shot(capture, 'connections-acp-invalid-draft', page.locator('.settings-face'))
  const pasteLaunch = (form, data) => form.locator('[data-ai-acp-draft-command]').evaluate((input, json) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', JSON.stringify(json))
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    input.dispatchEvent(paste)
    return paste.defaultPrevented
  }, data)
  const launch = { type: 'custom', command: 'C:\\Program Files\\Study\\agent.exe', args: ['acp', '--profile', 'Notes and articles'] }
  const notice = invalidDraft.locator('[data-ai-acp-import]')
  assert.equal(await pasteLaunch(invalidDraft, { ...launch, env: { API_KEY: 'placeholder-only' } }), true)
  assert.match(await notice.innerText(), /移除环境变量/)
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-command]').inputValue(), '')
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-name]').inputValue(), 'Invalid draft')
  assert.equal(await pasteLaunch(invalidDraft, { agent_servers: { One: launch, Two: launch } }), true)
  assert.match(await notice.innerText(), /一次只能/)
  assert.equal(await pasteLaunch(invalidDraft, { agent_servers: { Study: launch } }), true)
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-name]').inputValue(), 'Study')
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-command]').inputValue(), launch.command)
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-args]').inputValue(), launch.args.join('\n'))
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-tools]').isChecked(), false)
  assert.equal(await invalidDraft.locator('[data-ai-acp-draft-save]').isEnabled(), true)
  await invalidDraft.scrollIntoViewIfNeeded()
  await shot(capture, 'connections-pasted-command', page.locator('.settings-face'))
  await invalidDraft.locator('[data-ai-acp-draft-cancel]').click()
  assert.deepEqual(await readAi(page), beforeCancelledDraft, 'invalid and cancelled draft must leave prefs unchanged')

  await page.locator('[data-ai-acp-source="catalog"]').click()
  const loadCatalog = page.locator('[data-ai-acp-catalog-load]')
  await loadCatalog.click()
  const catalogCandidate = page.locator('[data-ai-acp-candidate="catalog-fixture-local"]')
  await catalogCandidate.waitFor()
  assert.equal(await app.evaluate(() => globalThis.__assistantConnectionsCatalogCalls), 1,
    'the ACP catalogue must come from the temporary IPC fixture')
  assert.match(await catalogCandidate.innerText(), /Fixture Local Agent/)
  await catalogCandidate.click()
  const catalogPreview = page.locator('[data-ai-acp-preview]')
  await catalogPreview.waitFor()
  assert.match(await catalogPreview.innerText(), /temporary test app[\s\S]*MIT/)
  await shot(capture, 'connections-acp-catalog-preview', page.locator('.settings-face'))
  await catalogPreview.locator('[data-ai-acp-add]').click()
  const draft = page.locator('[data-ai-acp-draft]')
  await draft.waitFor()
  const customName = 'Fixture Local Connection'
  const customCommand = 'C:\\Program Files\\Qua Fixture\\agent.exe'
  await draft.locator('[data-ai-acp-draft-name]').fill(customName)
  await draft.locator('[data-ai-acp-draft-command]').fill(customCommand)
  await draft.locator('[data-ai-acp-draft-args]').fill('--stdio\nargument with spaces')
  assert.equal(await draft.locator('[data-ai-acp-draft-save]').isDisabled(), false)
  await shot(capture, 'connections-acp-custom-command', page.locator('.settings-face'))
  await draft.locator('[data-ai-acp-draft-save]').click()
  await waitSavedAi(page, 'acp-name', customName)
  let savedAi = await readAi(page)
  let instance = savedAi.acpInstances.find(item => item.name === customName)
  assert.ok(instance)
  assert.equal(instance.command, customCommand, 'command paths with spaces must remain one command')
  assert.deepEqual(instance.args, ['--stdio', 'argument with spaces'], 'args stay separate values, including spaces')
  assert.equal(instance.enabled, false, 'new ACP entries must remain disabled until an explicit enable action')
  const instanceCard = page.locator(`[data-ai-acp-instance="${instance.id}"]`)
  assert.equal(await instanceCard.locator('details').evaluate(node => node.open), true, 'saved connection stays open')
  await instanceCard.locator('[data-ai-acp-enabled]').check()
  await waitSavedAi(page, 'acp-enabled', { id: instance.id, enabled: true })
  assert.equal(await instanceCard.locator('details').evaluate(node => node.open), true, 'enabling keeps probe visible')
  assert.equal(await instanceCard.locator('[data-ai-acp-probe]').isEnabled(), true)
  console.log('PASS ACP manual/catalog drafts: cancel and invalid stayed unpersisted; saved custom command with spaces remained disabled until enabled')

  await page.locator(`[data-ai-acp-probe="${instance.id}"]`).click()
  await page.waitForFunction(id => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    const ai = (raw.data?.prefs ?? raw).ai ?? {}
    const config = ai.configs?.find(item => item.acpInstanceId === id)
    return config?.models?.includes('model-a') && config?.models?.includes('model-b')
  }, instance.id)
  const probeRequests = await app.evaluate(() => globalThis.__assistantConnectionsProbeRequests)
  assert.deepEqual(probeRequests, [{ id: instance.id, command: customCommand, args: ['--stdio', 'argument with spaces'] }],
    'ACP negotiation must be served by the temporary IPC stub, with the command passed as a separate field')
  savedAi = await readAi(page)
  instance = savedAi.acpInstances.find(item => item.name === customName)
  assert.ok(savedAi.acpCapabilities?.[instance.id], 'fake negotiated capabilities should be saved against the command fingerprint')
  assert.match(await instanceCard.locator('[data-ai-acp-status]').innerText(), /已登录 · Research workspace/)
  assert.ok(!JSON.stringify(await readDevice(page)).includes('Research workspace'), 'account labels stay out of device preferences')
  let acpConfig = savedAi.configs.find(config => config.acpInstanceId === instance.id)
  assert.deepEqual(acpConfig.models, ['model-a', 'model-b'], 'both negotiated models should enter the normal model choices')
  assert.equal(await instanceCard.locator('details').evaluate(node => node.open), true, 'probe result stays visible')
  assert.match(await page.locator('[data-ai-overview-card="agents"]').innerText(), /1 个可用/)
  await shot(capture, 'connections-acp-negotiated-models', page.locator('.settings-face'))

  await page.locator('[data-ai-tab="model"]').click()
  const defaultModel = page.locator('[data-ai-default-model]')
  await defaultModel.click()
  const picker = page.locator('#ai-default-model-picker')
  await picker.waitFor()
  await picker.locator(`[data-provider-key="${acpConfig.id}"]`).click()
  const values = await picker.locator('[data-value]').evaluateAll(nodes => nodes.map(node => node.dataset.value ?? ''))
  assert.ok(values.some(value => value.endsWith(':model-a')), `Model A absent from model picker: ${JSON.stringify(values)}`)
  assert.ok(values.some(value => value.endsWith(':model-b')), `Model B absent from model picker: ${JSON.stringify(values)}`)
  const second = picker.locator('[role="option"][data-value$=":model-b"]')
  const name = second.locator('.batch-model-option-name')
  await second.scrollIntoViewIfNeeded()
  await name.waitFor({ state: 'visible' })
  assert.equal(await name.textContent(), 'Model B')
  await second.hover()
  assert.match(await second.getAttribute('aria-label'), /Model B/)
  assert.match(await second.getAttribute('title'), /model-b/)
  await shot(capture, 'connections-model-picker', picker)
  assert.equal(await name.innerText(), 'Model B')
  await second.click()
  await page.waitForFunction(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).ai?.defaultModel?.model === 'model-b'
  })
  assert.equal((await readAi(page)).defaultModel.model, 'model-b', 'a negotiated model should be selectable as default')
  await shot(capture, 'connections-acp-model-selected', page.locator('.settings-face'))

  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua && localStorage.getItem('qua.device')))
  await page.evaluate(() => window.__qua.quiet?.(true))
  await page.locator('#assistant-toggle').click()
  await page.locator('.ai-batch[data-view="dock"] .batch-settings-btn').click()
  await page.locator('[data-ai-tab="agents"]').click()
  await page.locator(`[data-ai-acp-instance="${instance.id}"]`).waitFor()
  await page.locator(`[data-ai-acp-instance="${instance.id}"] summary`).click()
  savedAi = await readAi(page)
  const savedOllama = savedAi.configs.find(config => config.id === ollama.id)
  acpConfig = savedAi.configs.find(config => config.acpInstanceId === instance.id)
  assert.equal(savedOllama?.baseUrl, changedEndpoint, 'the edited HTTP endpoint must survive reload')
  assert.deepEqual(savedOllama.models, originalOllamaModels, 'a discarded result must stay discarded across reload')
  assert.equal(savedOllama?.protocol, 'responses', 'HTTP protocol choice must survive reload')
  assert.equal(savedAi.acpInstances.find(item => item.id === instance.id)?.enabled, true, 'enabled ACP entry must survive reload')
  assert.deepEqual(acpConfig.models, ['model-a', 'model-b'], 'negotiated models must survive reload')
  assert.equal(savedAi.defaultModel.model, 'model-b', 'chosen negotiated model must survive reload')
  assert.doesNotMatch(await instanceCard.innerText(), /Research workspace/, 'last known capabilities do not imply current account')
  assert.match(await instanceCard.locator('[data-ai-acp-badge]').innerText(), /上次检测可用/)
  assert.equal(savedAi.acpSelectedId, instance.id, 'default model must direct chat to this exact agent')
  assert.match(await page.locator('[data-ai-overview-card="route"]').innerText(), /Model B/)
  await shot(capture, 'connections-after-reload', page.locator('.settings-face'))

  await page.locator(`[data-ai-acp-instance="${instance.id}"] [data-ai-acp-edit]`).click()
  const editDraft = page.locator('[data-ai-acp-draft]')
  await editDraft.waitFor()
  assert.equal(await pasteLaunch(editDraft, launch), true)
  assert.equal(await editDraft.locator('[data-ai-acp-draft-command]').inputValue(), customCommand)
  assert.match(await editDraft.locator('[data-ai-acp-draft-error]').innerText(), /避免覆盖已有助手/)
  console.log('PASS pasted launch JSON filled only a new disabled draft, kept literal args, rejected credentials and multiple agents, and protected the saved connection')
  const changedCommand = 'C:\\Program Files\\Qua Fixture\\renamed-agent.exe'
  await editDraft.locator('[data-ai-acp-draft-command]').fill(changedCommand)
  await editDraft.locator('[data-ai-acp-draft-save]').click()
  await waitSavedAi(page, 'acp-command', { id: instance.id, command: changedCommand })
  savedAi = await readAi(page)
  acpConfig = savedAi.configs.find(config => config.acpInstanceId === instance.id)
  assert.ok(!acpConfig.models.includes('model-a') && !acpConfig.models.includes('model-b'),
    'changing command must invalidate capabilities negotiated for the old command fingerprint')
  assert.equal(savedAi.acpInstances.length, 1, 'editing a registered command must update it in place')
  assert.equal(savedAi.acpCapabilities?.[instance.id], undefined, 'old capability record is removed')
  assert.equal(await instanceCard.locator('details').evaluate(node => node.open), true)
  assert.match(await instanceCard.locator('[data-ai-acp-status]').innerText(), /尚未检测/,
    'changed command must require a fresh negotiation')
  await shot(capture, 'connections-acp-command-changed', page.locator('.settings-face'))
  console.log('PASS mocked ACP negotiation: multiple models were selectable, persisted across reload, and invalidated after command change')

  await page.setViewportSize({ width: 940, height: 780 })
  await shot(capture, 'connections-settings-narrow', page.locator('.settings-face'))
  const geometry = await page.locator('.settings-face').evaluate(root => {
    const selectors = ['.ai-acp', '.ai-acp-picker', '.ai-acp-card', '.ai-acp-body', '.ai-acp-status']
    return [root, ...selectors.map(selector => root.querySelector(selector))].map(node =>
      [node.className, node.clientWidth, node.scrollWidth])
  })
  console.log('Narrow connections geometry', JSON.stringify(geometry))
  for (const [name, width, scroll] of geometry) {
    assert.ok(width > 0 && scroll <= width + 1, `${name} horizontal overflow at width ${width}: ${scroll}`)
  }
  assert.ok(geometry[1][1] <= 460, 'exercise a narrow connections column with a desktop-sized window')

  const noteTools = page.locator(`[data-ai-acp-tools="${instance.id}"]`)
  assert.equal(await noteTools.isChecked(), true, 'new ACP entries should initially allow note tools')
  await noteTools.uncheck()
  await waitSavedAi(page, 'acp-tools', { id: instance.id, tools: 'none' })
  assert.equal(await noteTools.isChecked(), false)
  assert.equal(await page.locator(`[data-ai-acp-instance="${instance.id}"] details`).evaluate(node => node.open), true,
    'changing note-tool access should keep the active ACP card open')
  await shot(capture, 'connections-note-tools-disabled', page.locator('.settings-face'))
  await noteTools.check()
  await waitSavedAi(page, 'acp-tools', { id: instance.id, tools: 'enabled' })
  assert.equal(await noteTools.isChecked(), true, 'note-tool access can be turned back on')

  await app.evaluate(({ ipcMain }, stale) => {
    ipcMain.removeHandler('qua:ai/acp/probe')
    let first = true
    ipcMain.handle('qua:ai/acp/probe', () => {
      if (!first) return { ok: false, phase: 'session', error: 'probe-failed', capabilities: {} }
      first = false
      return new Promise(resolve => { globalThis.__finishOldCheck = () => resolve(stale) })
    })
  }, fixtureProbe)
  const enabled = instanceCard.locator('[data-ai-acp-enabled]')
  const probe = instanceCard.locator('[data-ai-acp-probe]')
  await probe.click()
  await instanceCard.locator('[data-ai-acp-badge][data-state="loading"]').waitFor()
  await enabled.uncheck()
  await waitSavedAi(page, 'acp-enabled', { id: instance.id, enabled: false })
  await enabled.check()
  await waitSavedAi(page, 'acp-enabled', { id: instance.id, enabled: true })
  await probe.click()
  await instanceCard.locator('[data-ai-acp-badge][data-state="error"]').waitFor()
  await app.evaluate(() => globalThis.__finishOldCheck())
  await page.evaluate(entry => window.qua.aiAcpProbe(entry), (await readAi(page)).acpInstances[0])
  await instanceCard.locator('[data-ai-acp-edit]').click()
  const newName = customName + ' B'
  await page.locator('[data-ai-acp-draft-name]').fill(newName)
  await page.locator('[data-ai-acp-draft-save]').click()
  await waitSavedAi(page, 'acp-name', newName)
  assert.equal((await readAi(page)).acpCapabilities?.[instance.id], undefined, 'stale check cannot restore models after re-enabling')
  assert.equal(await instanceCard.locator('[data-ai-acp-badge]').getAttribute('data-state'), 'error')
  assert.doesNotMatch(await instanceCard.innerText(), /Research workspace/)
  console.log('PASS late result after disable and re-enable did not replace the newer connection status or saved models')

  const pin = instanceCard.locator('[data-ai-acp-pin-v1]')
  assert.equal(await pin.isChecked(), false)
  await pin.check()
  await page.waitForFunction(id => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).ai?.acpInstances?.find(item => item.id === id)?.protocolVersion === 1
  }, instance.id)
  assert.equal(await pin.isChecked(), true)
  const beforeRemove = await readAi(page)
  assert.equal(beforeRemove.acpSelectedId, instance.id, 'the ACP selected for the default route must still be selected before removal')
  const defaultPick = structuredClone(beforeRemove.defaultModel)
  assert.equal(defaultPick?.configId, acpConfig.id, 'the selected default model must point at this ACP config')
  const remove = page.locator(`[data-ai-acp-instance="${instance.id}"] [data-ai-acp-remove]`)
  assert.equal(await remove.isVisible(), true, 'remove is an explicit component action')
  let unexpectedDialog = null
  const onDialog = dialog => {
    unexpectedDialog = dialog.type()
    void dialog.dismiss()
  }
  page.on('dialog', onDialog)
  await remove.click()
  page.off('dialog', onDialog)
  assert.equal(unexpectedDialog, null, 'removing an ACP must not open an OS/browser dialog')
  await page.waitForFunction(id => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    const ai = (raw.data?.prefs ?? raw).ai ?? {}
    return ai.acpInstances?.some(item => item.id === id) !== true && ai.acpSelectedId === id
  }, instance.id)
  const removedAi = await readAi(page)
  assert.equal(removedAi.acpInstances, undefined, 'removing the only instance clears the optional registry')
  assert.equal(removedAi.configs.some(item => item.acpInstanceId === instance.id), false)
  assert.equal(removedAi.acpSelectedId, instance.id, 'removal should retain an explicit unavailable selection')
  assert.deepEqual(removedAi.defaultModel, defaultPick, 'removal must not select a different provider or model')
  const selectedAcp = page.locator('[data-ai-acp-selected]')
  assert.equal(await selectedAcp.inputValue(), instance.id)
  assert.match(await selectedAcp.locator('option:checked').innerText(), /连接已停用或移除/)
  await shot(capture, 'connections-selected-acp-unavailable', page.locator('.settings-face'))

  await page.locator('[data-settings-tab="interface"]').click()
  await page.locator('.settings-page[data-settings-page="interface"]').waitFor()
  await page.locator('[data-settings-tab="ai"]').click()
  await page.locator('.settings-page[data-settings-page="ai"]').waitFor()
  const unavailableRoute = page.locator('[data-ai-overview-card="route"]')
  assert.equal(await unavailableRoute.getAttribute('data-state'), 'missing')
  assert.match(await unavailableRoute.innerText(), /还没有可用的默认模型/)
  assert.doesNotMatch(await unavailableRoute.innerText(), /Ollama|本地模型|Fixture Local Connection/,
    'a removed selected ACP must not silently switch the overview to another provider')
  assert.equal((await readAi(page)).defaultModel.configId, defaultPick.configId)
  assert.equal((await readAi(page)).acpSelectedId, instance.id)
  console.log('PASS note-tool toggle and selected ACP removal: tools persisted; removed route stayed explicitly unavailable without falling back')
  console.log('PASS hidden connections probe: HTTP template/protocol and mocked ACP lifecycle, no real network or command execution')
})
