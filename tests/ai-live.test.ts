import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bindLiveEvents, liveSnapshotText } from '../src/app/wiring/ai-live.ts'
import { applyAiStreamEvent, createAssistantStreamState, extractStreamingJsonAnswer, hasAssistantProgress } from '../src/core/ai/stream.ts'

test('live subscription receives synchronous first event and ignores events during and after reentrant cleanup', () => {
  let listener: ((event: unknown) => void) | undefined
  let current = true
  let cleaned = 0
  const received: unknown[] = []
  const cleanup = bindLiveEvents('run', (_runId, next) => {
    listener = next
    next('first')
    return () => { cleaned++ }
  }, () => current, event => {
    received.push(event)
    current = false
  }, () => assert.fail('successful synchronous delivery must not fail subscription'))

  assert.deepEqual(received, ['first'])
  assert.equal(cleaned, 1)
  listener?.('late')
  cleanup()
  assert.deepEqual(received, ['first'])
  assert.equal(cleaned, 1)
})

test('subscription failure invalidates its callback and a later run can subscribe normally', () => {
  let stale: ((event: unknown) => void) | undefined
  let failed = 0
  let current = true
  const received: unknown[] = []
  const failedCleanup = bindLiveEvents('bad-run', (_runId, listener) => {
    stale = listener
    throw new Error('bridge unavailable')
  }, () => current, event => received.push(event), () => {
    failed++
    current = false
  })
  stale?.('late from failed registration')
  failedCleanup()

  current = true
  const next = bindLiveEvents('next-run', (_runId, listener) => {
    listener('next event')
    return () => {}
  }, () => current, event => received.push(event), () => assert.fail('next run should subscribe'))
  next()
  assert.equal(failed, 1)
  assert.deepEqual(received, ['next event'])
})

test('JSON preview snapshots capture immutable stream text and decode once when first read', () => {
  let decodeCalls = 0
  const decode = (text: string) => {
    decodeCalls++
    return extractStreamingJsonAnswer(text)
  }
  let current = { text: '{"answer":"旧快照|表格\\n行一"' }
  const oldSnapshotText = liveSnapshotText(current, true, decode)
  assert.equal(decodeCalls, 0, 'snapshot construction must not scan JSON')

  current = { text: '{"answer":"新快照|表格\\n行二"' }
  const newSnapshotText = liveSnapshotText(current, true, decode)
  assert.equal(oldSnapshotText(), '旧快照|表格\n行一')
  assert.equal(oldSnapshotText(), '旧快照|表格\n行一')
  assert.equal(newSnapshotText(), '新快照|表格\n行二')
  assert.equal(newSnapshotText(), '新快照|表格\n行二')
  assert.equal(decodeCalls, 2, 'each immutable snapshot decodes at most once')
})

test('ordinary chat snapshots return captured text without invoking JSON decoding', () => {
  let decodeCalls = 0
  const snapshotText = liveSnapshotText({ text: '普通聊天正文' }, false, () => {
    decodeCalls++
    return ''
  })
  assert.equal(snapshotText(), '普通聊天正文')
  assert.equal(snapshotText(), '普通聊天正文')
  assert.equal(decodeCalls, 0)
})

test('普通文本或思考预览不足以保留半截回复，计划、工具和子代理进度可以独立保留', () => {
  const draft = { ...createAssistantStreamState(), text: '尚未完成', reasoning: '正在检查' }
  assert.equal(hasAssistantProgress(draft), false)
  assert.ok(hasAssistantProgress({ ...draft, plan: { steps: [{ step: '查出处', status: 'pending' }] } }))
  assert.ok(hasAssistantProgress({ subagents: [{ id: 'worker', status: 'running', text: '' }] }))
  assert.ok(hasAssistantProgress({ tools: [{ id: 'read', name: 'read', args: '', status: 'success', output: '' }] }))
  assert.equal(hasAssistantProgress(applyAiStreamEvent(draft, { type: 'reset' })), false)
})

test('a retry reset clears the prior attempt plan before accepting the next snapshot', () => {
  const first = applyAiStreamEvent(createAssistantStreamState(), {
    type: 'plan',
    plan: { steps: [{ step: 'old attempt', status: 'in_progress' }] },
  })
  assert.equal(first.plan?.steps[0]?.step, 'old attempt')
  const retry = applyAiStreamEvent(first, { type: 'reset' })
  assert.equal(retry.plan, undefined, 'retry starts with no plan from the prior attempt')
  const second = applyAiStreamEvent(retry, {
    type: 'plan',
    plan: { steps: [{ step: 'new attempt', status: 'pending' }] },
  })
  assert.equal(second.plan?.steps[0]?.step, 'new attempt')
})

test('batch runtime installs ownership before subscribing and tags the live snapshot with runId', () => {
  const source = readFileSync(new URL('../src/app/wiring/ai-batch.ts', import.meta.url), 'utf8')
  const begin = source.indexOf('function beginLive(')
  const end = source.indexOf('function finishLive(', begin)
  const live = begin >= 0 && end > begin ? source.slice(begin, end) : ''
  assert.ok(live.indexOf('live = owner') < live.indexOf('bindLiveEvents('), 'owner must be current before subscribe can synchronously deliver')
  assert.match(live, /\(\) => \{\s*if \(live === owner\) live = null\s*\}/, 'registration failure invalidates that run owner')
  assert.match(live, /event\.type === 'reset'[\s\S]*?toolStarts\.clear\(\)[\s\S]*?toolNameStarts\.clear\(\)/, 'a retry starts with fresh attempt timers')
  const snapshot = source.slice(source.indexOf('function liveSnapshot('), source.indexOf('function cancelLiveCards('))
  assert.match(snapshot, /runId: live\.runId/, 'stream snapshots identify their run for DOM handoff')
  assert.match(snapshot, /const stream = live\.stream[\s\S]*?get text\(\) \{ return text\(\) \}/,
    'the snapshot text getter must close over this run attempt stream and defer its decode')
})
