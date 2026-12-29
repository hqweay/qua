// node --run build:test && node --run build:electron && node checks/probe-assistant-acp.mjs
// The same file is the local mock ACP process. It never reads environment credentials or calls a network.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function optionSet(currentValue) {
  return [{
    id: 'model', category: 'model', type: 'select', name: 'Model', currentValue,
    options: [
      { value: 'config-fast', name: 'Config Fast' },
      { value: 'config-smart', name: 'Config Smart' },
    ],
  }]
}

function fixtureReply(mode, method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: 1,
      agentInfo: { name: `Local ${mode}`, version: '1.0' },
      authMethods: [
        { id: 'local-login', name: 'Local mock login', description: 'No credentials', type: 'agent', envVars: [] },
        { id: 'browser-login', name: 'Browser login', description: 'Not runnable in tests', type: 'browser', envVars: [] },
      ],
      agentCapabilities: {
        loadSession: false, sessionCapabilities: {}, promptCapabilities: { image: mode === 'config' },
        ...(mode === 'auth' ? { auth: { status: {} } } : {}),
      },
    }
  }
  if (method === 'session/new') {
    return mode === 'config'
      ? { sessionId: 'session-config', configOptions: optionSet('config-fast') }
      : {
          sessionId: 'session-legacy',
          models: {
            currentModelId: 'legacy-fast',
            availableModels: [
              { modelId: 'legacy-fast', name: 'Legacy Fast' },
              { modelId: 'legacy-smart', name: 'Legacy Smart' },
            ],
          },
        }
  }
  if (method === 'session/set_config_option') {
    return { configOptions: optionSet(typeof params.value === 'string' ? params.value : 'config-fast') }
  }
  if (method === 'session/set_model') {
    return {
      currentModelId: params.modelId,
      models: {
        currentModelId: params.modelId,
        availableModels: [
          { modelId: 'legacy-fast', name: 'Legacy Fast' },
          { modelId: 'legacy-smart', name: 'Legacy Smart' },
        ],
      },
    }
  }
  if (method === 'session/prompt') return { stopReason: 'end_turn' }
  return undefined
}

async function serveMockAcp() {
  const mode = process.argv.find(value => value.startsWith('--mode='))?.slice('--mode='.length) ?? 'config'
  const journal = process.argv.find(value => value.startsWith('--journal='))?.slice('--journal='.length)
  const record = value => {
    if (journal) appendFileSync(journal, JSON.stringify(value) + '\n', 'utf8')
  }
  const send = value => process.stdout.write(JSON.stringify(value) + '\n')
  const read = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let signedIn = false
  let pendingPermission
  const finishPrompt = ({ promptId, sessionId, text, permissionAllowed }) => {
    if (!permissionAllowed) {
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } })
      return
    }
    const model = mode === 'config' ? (globalThis.model ?? 'config-fast') : (globalThis.model ?? 'legacy-fast')
    const first = `${mode}:${model}: `
    send({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '检查本地夹具。' } },
    } })
    send({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId: `${mode}-step`, title: 'local_check', status: 'in_progress', rawInput: { source: mode } },
    } })
    send({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId: `${mode}-step`, title: 'local_check', status: 'completed', rawOutput: '本地步骤完成。' },
    } })
    send({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: first } },
    } })
    send({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    } })
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
  }
  for await (const line of read) {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      continue
    }
    const method = typeof request.method === 'string' ? request.method : ''
    const params = request.params && typeof request.params === 'object' ? request.params : {}
    if (method === '' && pendingPermission && request.id === pendingPermission.permissionId) {
      const outcome = request.result?.outcome?.outcome
      const optionId = request.result?.outcome?.optionId
      record({ method: 'permission-reply', outcome, optionId: typeof optionId === 'string' ? optionId : null })
      const pending = pendingPermission
      pendingPermission = undefined
      finishPrompt({ ...pending, permissionAllowed: outcome === 'selected' && optionId === 'allow_once' })
      continue
    }
    record({ method, params, pid: process.pid })
    if (method === 'session/prompt') {
      const text = Array.isArray(params.prompt)
        ? params.prompt.map(part => typeof part?.text === 'string' ? part.text : '').join('')
        : ''
      const marker = ['PERMISSION_FIXTURE_ALLOW', 'PERMISSION_FIXTURE_DENY', 'PERMISSION_FIXTURE_NO_SESSION']
        .find(value => text.includes(value))
      if (marker) {
        const permissionId = Number(request.id) + 1000
        pendingPermission = { permissionId, promptId: request.id, sessionId: params.sessionId, text }
        const toolTitle = marker
        const permissionParams = {
          sessionId: params.sessionId,
          toolCall: { toolCallId: `${mode}-permission`, title: toolTitle, kind: 'read', rawInput: { fixture: true } },
          options: [
            { optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          ],
        }
        record({ method: 'permission-request', params: permissionParams })
        send({ jsonrpc: '2.0', id: permissionId, method: 'session/request_permission', params: permissionParams })
        continue
      }
      finishPrompt({ promptId: request.id, sessionId: params.sessionId, text, permissionAllowed: true })
      continue
    }
    if (method === 'session/set_config_option' && typeof params.value === 'string') globalThis.model = params.value
    if (method === 'session/set_model' && typeof params.modelId === 'string') globalThis.model = params.modelId
    if (method === 'auth/status' && mode === 'auth') {
      const result = signedIn
        ? { state: 'authenticated', accounts: [{ label: 'Research', description: 'private detail' }] }
        : { state: 'unauthenticated' }
      send({ jsonrpc: '2.0', id: request.id, result })
      continue
    }
    if (method === 'authenticate') {
      signedIn = true
      send({ jsonrpc: '2.0', id: request.id, result: {} })
      continue
    }
    const result = fixtureReply(mode, method, params)
    if (result === undefined) {
      send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
    } else {
      send({ jsonrpc: '2.0', id: request.id, result })
    }
  }
}

function readJournal(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
}

async function runProbe() {
  const { withStreamingAssistant } = await import('./assistant-stream-fixture.mjs')
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
  const script = fileURLToPath(import.meta.url)
  const scratch = mkdtempSync(join(tmpdir(), 'qua-acp-probe-'))
  const journal = id => join(scratch, id + '.jsonl')
  const makeInstance = (id, mode, path = journal(id)) => ({
    id,
    name: `Mock ${id}`,
    command: process.execPath,
    args: [script, '--mock-acp-child', `--mode=${mode}`, `--journal=${path}`],
    enabled: true,
  })
  const config = makeInstance('config-instance', 'config')
  const legacy = makeInstance('legacy-instance', 'legacy')
  const auth = makeInstance('auth-instance', 'auth')
  const disabled = { ...makeInstance('disabled-instance', 'config'), enabled: false }
  const missingPath = join(scratch, 'missing-node.exe')
  const missing = { ...makeInstance('missing-instance', 'config'), command: missingPath }
  const ghostPath = journal('unregistered')
  const ghost = makeInstance('unregistered-instance', 'config', ghostPath)

  try {
    await withStreamingAssistant(async ({ app, page }) => {
      const permission = makeInstance('permission-instance', 'config')
      const registeredRest = [legacy, auth, disabled, missing, permission]
      const registry = await page.evaluate(instances => window.qua.aiAcpRegistrySync(instances), [config, ...registeredRest])
      assert.deepEqual(registry, { ok: true, count: 6 }, 'registry sync registers the exact local instance set')

      const probe = instance => page.evaluate(value => window.qua.aiAcpProbe(value), instance)
      const configProbe = await probe(config)
      assert.equal(configProbe.ok, true, JSON.stringify(configProbe))
      assert.equal(configProbe.capabilities.agent?.name, 'Local config')
      assert.deepEqual(configProbe.capabilities.models, {
        currentId: 'config-fast',
        available: [
          { id: 'config-fast', name: 'Config Fast' },
          { id: 'config-smart', name: 'Config Smart' },
        ],
      })
      const legacyProbe = await probe(legacy)
      assert.equal(legacyProbe.ok, true, JSON.stringify(legacyProbe))
      assert.deepEqual(legacyProbe.capabilities.models, {
        currentId: 'legacy-fast',
        available: [
          { id: 'legacy-fast', name: 'Legacy Fast' },
          { id: 'legacy-smart', name: 'Legacy Smart' },
        ],
      })
      assert.deepEqual(readJournal(journal('config-instance')).map(item => item.method), ['initialize', 'session/new'])
      assert.deepEqual(readJournal(journal('legacy-instance')).map(item => item.method), ['initialize', 'session/new'])
      for (const id of ['config-instance', 'legacy-instance']) {
        for (const item of readJournal(journal(id)).filter(entry => entry.method === 'session/new')) {
          const cwd = resolve(item.params.cwd)
          const fromRoot = relative(root, cwd)
          assert.ok(fromRoot === '..' || fromRoot.startsWith('..' + sep) || isAbsolute(fromRoot), 'probe cwd is outside the repository')
          assert.deepEqual(item.params.mcpServers, [], 'probe starts with no injected tools or credentials')
          assert.equal(existsSync(item.params.cwd), false, 'probe temp cwd is removed after handshake')
        }
      }
      console.log('PASS enabled registry, real ACP initialize/session/new, configOptions and legacy model discovery')

      const authProbe = await probe(auth)
      assert.equal(authProbe.ok, false)
      assert.equal(authProbe.error, 'auth_required')
      assert.deepEqual(readJournal(journal('auth-instance')).map(item => item.method), ['initialize', 'auth/status'])
      const authResult = await page.evaluate(instance => window.qua.aiAcpAuthenticate(instance, 'local-login'), auth)
      assert.equal(authResult.ok, true, JSON.stringify(authResult))
      assert.deepEqual(authResult.authStatus, { state: 'authenticated', accounts: ['Research'] })
      assert.ok(!JSON.stringify(authResult).includes('private detail'))
      assert.deepEqual(readJournal(journal('auth-instance')).slice(-4).map(item => item.method), [
        'initialize', 'authenticate', 'auth/status', 'session/new',
      ])
      assert.equal(readJournal(journal('auth-instance')).at(-3)?.params?.methodId, 'local-login')
      const beforeBadAuth = readJournal(journal('auth-instance')).length
      const rejectedAuth = await page.evaluate(instance => window.qua.aiAcpAuthenticate(instance, 'browser-login'), auth)
      assert.equal(rejectedAuth.ok, false)
      assert.equal(rejectedAuth.error, 'auth-method-unavailable')
      assert.deepEqual(readJournal(journal('auth-instance')).slice(beforeBadAuth).map(item => item.method), ['initialize'])
      console.log('PASS auth/status skips signed-out session; explicit sign-in returns only account labels, unsupported login rejected')

      const unregisteredProbe = await probe(ghost)
      assert.equal(unregisteredProbe.ok, false)
      assert.equal(unregisteredProbe.error, 'disabled')
      assert.equal(existsSync(ghostPath), false, 'unregistered command was not started')
      const disabledProbe = await probe(disabled)
      assert.equal(disabledProbe.ok, false)
      assert.equal(disabledProbe.error, 'disabled')
      assert.equal(existsSync(journal('disabled-instance')), false, 'disabled command was not started')
      const invalidProbe = await probe(missing)
      assert.equal(invalidProbe.ok, false)
      assert.equal(invalidProbe.error, 'executable-not-found')
      assert.equal(existsSync(journal('missing-instance')), false, 'missing executable cannot run')
      console.log('PASS unregistered, disabled, and invalid executables cannot start a probe process')

      const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
      const images = [{ mime: 'image/png', dataUrl: 'data:image/png;base64,' + imageData }]
      const requests = [
        { id: config.id, runId: 'probe-acp-config', model: 'config-smart', user: 'question for config instance', images },
        { id: legacy.id, runId: 'probe-acp-legacy', model: 'legacy-smart', user: 'question for legacy instance' },
      ]
      const chats = await page.evaluate(async (runs) => {
        const events = Object.fromEntries(runs.map(run => [run.runId, []]))
        const stop = window.qua.onAiStream(({ runId, event }) => {
          if (events[runId]) events[runId].push(event)
        })
        try {
          const results = await Promise.all(runs.map(run => window.qua.aiChat({
            runId: run.runId,
            configId: '7'.padStart(32, '0'),
            baseUrl: '',
            model: run.model,
            user: run.user,
            images: run.images,
            acpInstanceId: run.id,
            stream: true,
            assistantSessionId: run.id,
          })))
          return results.map((result, index) => ({
            ok: result.ok,
            reason: result.reason,
            text: result.text,
            events: events[runs[index].runId],
          }))
        } finally {
          stop()
        }
      }, requests)
      assert.equal(chats.length, 2)
      for (let index = 0; index < requests.length; index++) {
        const request = requests[index]
        const chat = chats[index]
        assert.equal(chat.ok, true, chat.reason)
        assert.ok(chat.text.includes(request.model), chat.text)
        assert.ok(chat.text.includes(request.user), chat.text)
        const textEvents = chat.events.filter(event => event.type === 'text')
        assert.equal(textEvents.length, 2, JSON.stringify(chat.events))
        assert.equal(textEvents.map(event => event.delta).join(''), chat.text)
        assert.ok(chat.events.some(event => event.type === 'reasoning' && event.delta === '检查本地夹具。'))
        const toolEvents = chat.events.filter(event => event.type === 'tool')
        assert.deepEqual(toolEvents.map(event => event.status), ['running', 'success'])
        assert.ok(toolEvents.every(event => event.id === (request.id === config.id ? 'config-step' : 'legacy-step')))
      }
      const configChatLog = readJournal(journal('config-instance'))
      const legacyChatLog = readJournal(journal('legacy-instance'))
      assert.ok(configChatLog.some(item => item.method === 'session/set_config_option' && item.params.value === 'config-smart'))
      assert.ok(legacyChatLog.some(item => item.method === 'session/set_model' && item.params.modelId === 'legacy-smart'))
      assert.ok(configChatLog.filter(item => item.method === 'session/prompt').every(item => JSON.stringify(item.params).includes('question for config instance')))
      assert.ok(legacyChatLog.filter(item => item.method === 'session/prompt').every(item => JSON.stringify(item.params).includes('question for legacy instance')))
      for (const id of ['config-instance', 'legacy-instance']) {
        for (const item of readJournal(journal(id)).filter(entry => entry.method === 'session/new')) {
          assert.equal(existsSync(item.params.cwd), false, 'chat temp cwd is removed after process close')
        }
      }
      console.log('PASS parallel aiChat/onAiStream uses each instance model path and keeps streamed events isolated')
      const blocks = configChatLog.find(item => item.method === 'session/prompt').params.prompt
      assert.deepEqual(blocks.filter(part => part.type === 'image'), [
        { type: 'image', mimeType: 'image/png', data: imageData },
      ])
      assert.ok(!JSON.stringify(legacyChatLog).includes(imageData))
      const declined = await page.evaluate(({ id, images }) => window.qua.aiChat({
        runId: 'acp-unsupported-image',
        configId: '7'.padStart(32, '0'), baseUrl: '', model: 'legacy-smart', user: 'do not forward',
        acpInstanceId: id, images,
      }), { id: legacy.id, images })
      assert.equal(declined.ok, false)
      assert.equal(declined.reason, 'images-unsupported')
      const deniedLog = readJournal(journal('legacy-instance')).slice(legacyChatLog.length)
      assert.ok(!deniedLog.some(entry => entry.method === 'session/prompt'))
      assert.ok(!JSON.stringify(deniedLog).includes(imageData))
      console.log('PASS image sent only to the advertising agent; other connection rejects before prompt')

      await app.evaluate(({ BrowserWindow }) => {
        const webContents = BrowserWindow.getAllWindows()[0]?.webContents
        if (!webContents) throw new Error('hidden assistant window is missing')
        const originalSend = webContents.send.bind(webContents)
        const questions = []
        globalThis.__probeAcpPermission = { webContents, originalSend, questions }
        webContents.send = function (channel, ...args) {
          const payload = args[0]
          const hasPermissionTitle = channel === 'qua:ai/question'
            && Array.isArray(payload?.questions)
            && payload.questions.some(question => String(question?.question ?? '').includes('PERMISSION_FIXTURE_'))
          if (hasPermissionTitle) {
            questions.push(payload)
            return true
          }
          return originalSend(channel, ...args)
        }
      })
      const nextPermissionQuestion = async () => {
        const deadline = Date.now() + 10000
        while (Date.now() < deadline) {
          const question = await app.evaluate(() => globalThis.__probeAcpPermission?.questions.shift() ?? null)
          if (question) return question
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        assert.fail('ACP permission question was not sent through qua:ai/question')
      }
      const startPermissionChat = (runId, user) => page.evaluate(async request => {
        const events = []
        const stop = window.qua.onAiStream(({ runId: eventRunId, event }) => {
          if (eventRunId === request.runId) events.push(event)
        })
        try {
          const result = await window.qua.aiChat({
            runId: request.runId,
            configId: '7'.padStart(32, '0'), baseUrl: '', model: 'config-fast', user: request.user,
            acpInstanceId: request.instanceId, stream: true,
          })
          return { ...result, events }
        } finally {
          stop()
        }
      }, { runId, user, instanceId: permission.id })
      const answerPermission = (id, label) => page.evaluate(({ questionId, selected }) => {
        window.qua.respondAiQuestion(questionId, {
          status: 'answered', answers: [{ index: 0, selected: [selected], custom: '' }],
        })
      }, { questionId: id, selected: label })

      const allowRunId = 'acp-permission-allow-once'
      const allowPending = startPermissionChat(allowRunId, 'PERMISSION_FIXTURE_ALLOW')
      const allowQuestion = await nextPermissionQuestion()
      assert.equal(allowQuestion.runId, allowRunId)
      assert.equal(allowQuestion.questions[0]?.header, '本机助手权限')
      assert.ok(allowQuestion.questions[0]?.question.includes('PERMISSION_FIXTURE_ALLOW'))
      assert.deepEqual(allowQuestion.questions[0]?.options.map(option => option.label), ['拒绝', '仅允许这一次'])
      assert.equal(allowQuestion.questions[0]?.multiple, false)
      assert.equal(allowQuestion.questions[0]?.custom, false)
      await answerPermission(allowQuestion.id, '仅允许这一次')
      const allowedChat = await allowPending
      assert.equal(allowedChat.ok, true, allowedChat.reason)
      const allowedReply = readJournal(journal('permission-instance')).find(item => item.method === 'permission-reply')
      assert.deepEqual(allowedReply, { method: 'permission-reply', outcome: 'selected', optionId: 'allow_once' })
      const allowedRequest = readJournal(journal('permission-instance')).find(item => item.method === 'permission-request')
      assert.deepEqual(allowedRequest?.params.options.map(option => option.optionId), [
        'allow_always', 'reject_once', 'allow_once',
      ], 'fixture presents permission options out of order to prove selection follows kind, not position')

      const denyRunId = 'acp-permission-deny'
      const denyPending = startPermissionChat(denyRunId, 'PERMISSION_FIXTURE_DENY')
      const denyQuestion = await nextPermissionQuestion()
      assert.equal(denyQuestion.runId, denyRunId)
      await answerPermission(denyQuestion.id, '拒绝')
      const deniedPermissionChat = await denyPending
      assert.equal(deniedPermissionChat.ok, false)
      const permissionReplies = readJournal(journal('permission-instance')).filter(item => item.method === 'permission-reply')
      assert.deepEqual(permissionReplies.at(-1), { method: 'permission-reply', outcome: 'cancelled', optionId: null })

      const noRunChat = await page.evaluate(({ instanceId }) => window.qua.aiChat({
        configId: '7'.padStart(32, '0'), baseUrl: '', model: 'config-fast',
        user: 'PERMISSION_FIXTURE_NO_SESSION', acpInstanceId: instanceId,
      }), { instanceId: permission.id })
      assert.equal(noRunChat.ok, false)
      const noRunJournal = readJournal(journal('permission-instance'))
      const noRunPromptIndex = noRunJournal.findLastIndex(item => item.method === 'session/prompt'
        && JSON.stringify(item.params).includes('PERMISSION_FIXTURE_NO_SESSION'))
      assert.ok(noRunPromptIndex >= 0, 'no-session fixture reached ACP prompt')
      const noRunReply = noRunJournal.slice(noRunPromptIndex + 1).find(item => item.method === 'permission-reply')
      assert.deepEqual(noRunReply, { method: 'permission-reply', outcome: 'cancelled', optionId: null })
      const forwardedNoRunQuestion = await app.evaluate(() => globalThis.__probeAcpPermission?.questions
        .some(question => question.questions?.some(item => String(item.question).includes('PERMISSION_FIXTURE_NO_SESSION'))) ?? false)
      assert.equal(forwardedNoRunQuestion, false, 'chat without a live run cannot surface an ACP permission question')
      await app.evaluate(() => {
        const state = globalThis.__probeAcpPermission
        if (state) state.webContents.send = state.originalSend
        delete globalThis.__probeAcpPermission
      })
      console.log('PASS explicit allow-once maps to allow_once; deny and no-run permission requests cancel')

      const configLogBeforeStale = readJournal(journal('config-instance')).length
      const changed = { ...config, args: [...config.args, '--new-fingerprint'] }
      await page.evaluate(instances => window.qua.aiAcpRegistrySync(instances), [changed, ...registeredRest])
      const staleProbe = await probe(config)
      assert.equal(staleProbe.ok, false)
      assert.equal(staleProbe.error, 'disabled')
      assert.equal(readJournal(journal('config-instance')).length, configLogBeforeStale, 'stale fingerprint never starts ACP')

      const noConfigRun = () => page.evaluate(id => window.qua.aiChat({
        runId: `removed-${id}`,
        configId: '7'.padStart(32, '0'), baseUrl: '', model: 'config-fast', user: 'must not launch',
        acpInstanceId: id, stream: true,
      }), 'config-instance')
      const disabledChat = await page.evaluate(id => window.qua.aiChat({
        runId: 'disabled-acp-chat',
        configId: '7'.padStart(32, '0'), baseUrl: '', model: 'config-fast', user: 'must not launch',
        acpInstanceId: id, stream: true,
      }), disabled.id)
      assert.equal(disabledChat.ok, false)
      assert.equal(disabledChat.reason, 'no-config')
      assert.equal(existsSync(journal('disabled-instance')), false, 'disabled instance cannot run chat')
      await page.evaluate(instances => window.qua.aiAcpRegistrySync(instances), registeredRest)
      const removed = await noConfigRun(config.id)
      assert.equal(removed.ok, false)
      assert.equal(removed.reason, 'no-config')
      assert.equal(readJournal(journal('config-instance')).length, configLogBeforeStale, 'removed instance cannot run chat')
      console.log('PASS stale command fingerprint and removed instance cannot probe or run chat')
    })
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    assert.equal(existsSync(scratch), false, 'mock journals and temp directories are cleaned up')
  }
}

if (process.argv.includes('--mock-acp-child')) await serveMockAcp()
else await runProbe()
