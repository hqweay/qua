import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryId } from '../src/core/identity/library.ts'
import { uuidv7Hex } from '../src/core/model/ids.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { mkTagBlock, tagIdsOf } from '../src/core/identity/tags.ts'
import { declareField, mkPropDef } from '../src/core/props/props.ts'
import { batchInput, batchScope, parseBatch } from '../src/core/ai/batch.ts'
import {
  assistantKind, assistantInput,
} from '../src/core/ai/assistant.ts'
import {
  assistantPermissionAllows, assistantPermissionGrant, assistantPermissionGrantValid,
  assistantPermissionMcpScope, assistantPermissionProposesWrites, assistantPermissionRevision,
  assistantPermissionRevisionCurrent, assistantPermissionSwitch, defaultAssistantPermission,
  normalizeAssistantPermissionMode,
} from '../src/core/ai/assistant-permission.ts'
import { applyBatch, type BatchWriter } from '../src/app/wiring/ai-batch-write.ts'
import { workspaceToRowWrites, rowWritesFor, rowsToWorkspace } from '../src/core/storage/db-rows.ts'
import { createWorkspaceStore } from '../src/core/storage/index.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import type { ReviewedWrite } from '../src/core/storage/library-reads.ts'
import { openSession, saveContent, readBlocks } from '../electron/library/session.ts'
import { commitReviewed, reviewedReceipt } from '../electron/library/reviewed.ts'

function fixture(t: TestContext) {
  const tag = mkTagBlock('镜头')
  const duration = mkPropDef('时长', 'number', { _unit: '秒' })
  declareField(tag, duration.id)
  const item = mkBlock('镜头 1，长 2.5 秒')
  const ws = { version: WORKSPACE_VERSION, blocks: [tag, duration, item], savedAt: 1, activeId: item.id }
  const blocks = new BlockStore(ws.blocks)
  const kb = new MemoryKb(blocks)
  const scope = batchScope(kb, [item.id])
  const input = () => batchInput(kb, scope, '挂 #镜头，补时长')
  const review = () => parseBatch(input(), JSON.stringify({
    fields: [duration.id],
    missing: [],
    rows: [{
      id: item.id, match: true, quote: '镜头',
      values: [{ propId: duration.id, value: 2.5, evidence: '2.5 秒' }],
    }],
  }))
  const dir = mkdtempSync(join(tmpdir(), 'qua-permission-'))
  const id = libraryId()
  const session = (() => {
    const opened = openSession(dir, { expectId: id, deviceId: 'test-device' })
    assert.equal(opened.status, 'ok')
    return opened.session
  })()
  t.after(() => { session.close(); rmSync(dir, { recursive: true, force: true }) })
  saveContent(session, workspaceToRowWrites(ws), { replace: true })
  const requests: ReviewedWrite[] = []
  const store = createWorkspaceStore({
    kind: 'test', consumes: 'rows',
    commit: async () => assert.fail('reviewed batches must not enter ordinary retry'),
    clear: async () => {},
  })
  const writer: BatchWriter = {
    store, kb, blocks, workspace: () => ws, selection: () => null, repaint: () => {}, flush: async () => true,
    send: (req, checkOnly) => {
      if (checkOnly) return reviewedReceipt(session, req)
      requests.push(req)
      return commitReviewed(session, req)
    },
    undo: () => {
      const r = blocks.undo(null, null)
      assert.ok(r)
      saveContent(session, rowWritesFor(ws, r.ops))
    },
  }
  const itemOnDisk = () => rowsToWorkspace(readBlocks(session, [item.id])).blocks.find(b => b.id === item.id)
  return {
    tag, duration, item, writer, requests, itemOnDisk,
    review, id, key: uuidv7Hex(),
  }
}

test('只看笔记保留只读问答，批改在生成前被拒；默认需同意且无自动授权', () => {
  const read = assistantPermissionSwitch(defaultAssistantPermission(), 'read')
  assert.equal(assistantPermissionAllows(read, 'qa'), true)
  assert.equal(assistantPermissionAllows(read, 'batch'), false)
  assert.equal(assistantPermissionGrant(read), null)
  assert.equal(assistantPermissionGrantValid(read, null), false)
  assert.equal(assistantKind('哪些镜头已完成？'), 'qa')
  assert.equal(assistantKind('挂 #镜头 补时长'), 'batch')
  const prompt = assistantInput([{ ref: '1', id: 'b1', text: '镜头 1 已完成' }], '哪些已完成？')
  assert.match(prompt.prompt.system, /read-only/i)

  const fallback = defaultAssistantPermission()
  assert.deepEqual(fallback, { mode: 'approval', revision: 0 })
  assert.equal(assistantPermissionAllows(fallback, 'qa'), true)
  assert.equal(assistantPermissionAllows(fallback, 'batch'), true)
  assert.equal(assistantPermissionGrantValid(fallback, assistantPermissionGrant(fallback)), true)
  assert.equal(assistantPermissionGrantValid(fallback, null), false)
  assert.equal(assistantPermissionSwitch(fallback, 'approval'), fallback)
  assert.equal(normalizeAssistantPermissionMode('approval'), 'approval', '旧审批档归为需同意')
  assert.equal(normalizeAssistantPermissionMode('collab'), 'approval', '旧 collab 档归为需同意')
  assert.equal(normalizeAssistantPermissionMode('weird'), 'approval', '未知档回默认需同意')
  assert.equal(normalizeAssistantPermissionMode('read'), 'read')
  assert.equal(normalizeAssistantPermissionMode('full'), 'full')
})

test('写两档：需同意与自动档签发 grant、只读不签发，MCP 作用域映射 read/write', () => {
  const read = assistantPermissionSwitch(defaultAssistantPermission(), 'read')
  const approval = defaultAssistantPermission()
  const full = assistantPermissionSwitch(approval, 'full')
  for (const mode of [approval, full]) {
    assert.equal(assistantPermissionAllows(mode, 'batch'), true)
    assert.equal(assistantPermissionGrantValid(mode, assistantPermissionGrant(mode)), true)
  }
  assert.equal(assistantPermissionGrantValid(full, assistantPermissionGrant(read)), false)
  assert.equal(assistantPermissionMcpScope('read'), 'read')
  assert.equal(assistantPermissionMcpScope('approval'), 'write')
  assert.equal(assistantPermissionMcpScope('full'), 'write')
})

test('切到只读使旧提案与晚到响应失效，切回可写档不复活旧批准', async () => {
  let state = defaultAssistantPermission()
  const revision = assistantPermissionRevision(state)
  const oldGrant = assistantPermissionGrant(state)
  assert.equal(oldGrant, 0)
  const pending = Promise.resolve('late proposal')

  state = assistantPermissionSwitch(state, 'read')
  assert.equal(assistantPermissionGrant(state), null)
  assert.equal(assistantPermissionGrantValid(state, oldGrant), false)
  assert.equal(assistantPermissionRevisionCurrent(state, revision), false)

  state = assistantPermissionSwitch(state, 'full')
  assert.equal(assistantPermissionGrantValid(state, oldGrant), false)
  assert.equal(assistantPermissionRevisionCurrent(state, revision), false)
  assert.equal(await pending, 'late proposal')
  assert.equal(assistantPermissionRevisionCurrent(state, revision), false)
  assert.equal(assistantPermissionGrantValid(state, oldGrant), false)

  const fresh = assistantPermissionGrant(state)
  assert.equal(fresh, 2)
  assert.equal(assistantPermissionGrantValid(state, fresh), true)
  assert.equal(assistantPermissionRevisionCurrent(state, assistantPermissionRevision(state)), true)
})

test('真实执行层拒绝只看笔记：不 flush、不写入、无撤销', async t => {
  const f = fixture(t)
  const permission = assistantPermissionSwitch(defaultAssistantPermission(), 'read')
  const grant = assistantPermissionGrant(permission)
  let flushes = 0
  f.writer.flush = async () => {
    flushes += 1
    return true
  }
  const result = await applyBatch(f.writer, f.review(), new Set(), f.id, f.key,
    () => assistantPermissionGrantValid(permission, grant))
  assert.equal(result.status, 'failed')
  assert.equal(flushes, 0)
  assert.equal(f.requests.length, 0)
  assert.equal(f.writer.blocks.undoStack.depth(), 0)
  assert.equal(f.itemOnDisk()?.props?.[f.duration.id], undefined)
  assert.deepEqual(tagIdsOf(f.itemOnDisk()!), [])
})

test('授权撤回与切回完整权限都不复活旧批准：真实提交前复核与提交回调均拒绝写入', async t => {
  for (const stage of ['flush', 'commit'] as const) {
    await t.test(stage, async t2 => {
      const f = fixture(t2)
      let permission = defaultAssistantPermission()
      const grant = assistantPermissionGrant(permission)
      const authorized = () => assistantPermissionGrantValid(permission, grant)
      if (stage === 'flush') {
        f.writer.flush = async () => {
          permission = assistantPermissionSwitch(permission, 'read')
          permission = assistantPermissionSwitch(permission, 'full')
          return true
        }
      } else {
        const inner = f.writer.store
        f.writer.store = {
          ...inner,
          commit: (ws, ops, opts) => {
            permission = assistantPermissionSwitch(permission, 'read')
            permission = assistantPermissionSwitch(permission, 'full')
            return inner.commit(ws, ops, opts)
          },
        }
      }
      const result = await applyBatch(f.writer, f.review(), new Set(), f.id, f.key, authorized)
      assert.equal(result.status, 'conflict')
      assert.equal(f.requests.length, 0)
      assert.equal(f.writer.blocks.undoStack.depth(), 0)
      assert.equal(f.itemOnDisk()?.props?.[f.duration.id], undefined)
      assert.deepEqual(tagIdsOf(f.itemOnDisk()!), [])
    })
  }
})

test('完整权限提交回执与撤销可用；撤回后已提交回执仍在，旧授权不能撤销', async t => {
  const f = fixture(t)
  let permission = defaultAssistantPermission()
  const grant = assistantPermissionGrant(permission)
  const authorized = () => assistantPermissionGrantValid(permission, grant)
  const before = f.itemOnDisk()
  const result = await applyBatch(f.writer, f.review(), new Set(), f.id, f.key, authorized)
  assert.equal(result.status, 'applied')
  assert.equal(f.requests.length, 1)
  assert.deepEqual(tagIdsOf(f.itemOnDisk()!), [f.tag.id])
  assert.equal(f.itemOnDisk()?.props?.[f.duration.id], 2.5)
  assert.equal(f.writer.blocks.undoStack.depth(), 1)
  assert.equal(await result.undo(), true)
  assert.deepEqual(f.itemOnDisk(), before)

  const g = fixture(t)
  let p2 = defaultAssistantPermission()
  const g2 = assistantPermissionGrant(p2)
  const result2 = await applyBatch(g.writer, g.review(), new Set(), g.id, g.key,
    () => assistantPermissionGrantValid(p2, g2))
  assert.equal(result2.status, 'applied')
  p2 = assistantPermissionSwitch(p2, 'read')
  p2 = assistantPermissionSwitch(p2, 'full')
  assert.equal(await result2.undo(), false)
  assert.equal(g.writer.blocks.undoStack.depth(), 1)
  assert.deepEqual(tagIdsOf(g.itemOnDisk()!), [g.tag.id])
  assert.equal(g.itemOnDisk()?.props?.[g.duration.id], 2.5)
})

test('权限 UI 三档（只看笔记/需同意/自动档）且无逐次弹窗审批分支', () => {
  const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const core = read('src/core/ai/assistant-permission.ts')
  const ui = read('src/ui/overlay/assistant-permission.ts')
  const wiring = read('src/app/wiring/ai-batch.ts')
  const main = read('src/main.ts')
  const prompt = read('src/core/ai/assistant.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  assert.match(core, /export type AssistantPermissionMode = 'read' \| 'approval' \| 'full'/, '核心权限三档')
  assert.match(core, /DEFAULT_ASSISTANT_PERMISSION_MODE: AssistantPermissionMode = 'approval'/, '默认需同意')
  assert.equal(assistantPermissionProposesWrites('approval'), true)
  assert.equal(assistantPermissionProposesWrites('full'), false)
  assert.equal(assistantPermissionProposesWrites('read'), false)
  assert.match(ui, /const MODES: readonly AssistantPermissionMode\[\] = \['read', 'approval', 'full'\]/, 'UI 分段三档')
  assert.doesNotMatch(prompt, /per-call approval/i, '提示词无逐次审批分支')
  assert.doesNotMatch(wiring, /approvalRequested|approvalResolved|approvals\b/, '装配层无逐次审批挂起/回执流程')
  assert.doesNotMatch(main, /onMcpApprovalRequest|approvalRequested|approvalResolved/, '渲染入口无逐次审批弹窗流程')
  for (const key of ['approvalTitle', 'approvalBody', 'approvalAllow', 'approvalDeny']) {
    assert.ok(!zh.includes(`'ui.ai.permission.${key}'`), `中文字典仍含逐次审批文案 ui.ai.permission.${key}`)
    assert.ok(!en.includes(`'ui.ai.permission.${key}'`), `英文字典仍含逐次审批文案 ui.ai.permission.${key}`)
  }
  assert.match(prompt, /requires user approval/i, '提示词含需同意档口径')
  assert.ok(zh.includes("'ui.ai.permission.approval'") && zh.includes("'ui.ai.permission.approvalDesc'"), '需同意文案齐全')
  assert.ok(en.includes("'ui.ai.permission.approval'") && en.includes("'ui.ai.permission.approvalDesc'"), '英文需同意文案齐全')
  assert.ok(zh.includes("'ui.ai.permission.full'") && zh.includes("'ui.ai.permission.read'"), '其余档文案齐全')
  assert.ok(en.includes("'ui.ai.permission.full'") && en.includes("'ui.ai.permission.read'"), '英文其余档文案齐全')
  assert.ok(!zh.includes('需要我审批'), '中文权限文案不再出现需要我审批')
})
