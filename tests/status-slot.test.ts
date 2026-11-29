/**
 * **默认状态槽**：规则住自动化（可改可删），键默认 ⌘↵。
 *
 * 钉住四件事：
 *   · 种子/空白库各只有一条默认规则（手动、启用、无 `when`、cycle 任务状态）；
 *   · 旧库一次性安装：标记在就跳过；删掉规则后不重建；
 *   · `KeyAction.defaultKey` 被额外 keymap 绑定读取（不需要静态重复绑定）；
 *   · 槽内规则真的把普通块的任务状态循环起来；删掉规则后提示无匹配，不静默回退。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  STATUS_SLOT,
  installStatusSlotOnce,
  shortcutDefaultKey,
  statusSlotBlock,
} from '../src/core/automation/status-slot.ts'
import { readAutomation } from '../src/core/automation/automation.ts'
import { seedWorkspace } from '../src/core/infra/seed.ts'
import { blankWorkspace } from '../src/core/fixtures/states.ts'
import { automationCommands } from '../src/app/commands/automation.ts'
import { bindingIdOf, resolveKey, setKeyActions, setLibraryKeys } from '../src/core/infra/bindings.ts'
import { t } from '../src/core/infra/msg.ts'
import {
  TASK_STATUS_DOING_ID,
  TASK_STATUS_PROP_ID,
  TASK_STATUS_TODO_ID,
  mkBlock,
  type Block,
} from '../src/core/index.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'

const statusRules = (blocks: readonly Block[]): Block[] =>
  blocks.filter((b) => readAutomation(b)?.shortcut?.slot === STATUS_SLOT)

test('种子与空白库各带一条默认规则：手动、启用、无 when、cycle 任务状态', () => {
  for (const ws of [seedWorkspace(), blankWorkspace()]) {
    const rules = statusRules(ws.blocks)
    assert.equal(rules.length, 1)
    const def = readAutomation(rules[0]!)!
    assert.equal(def.enabled, true)
    assert.deepEqual(def.triggers, ['manual'])
    assert.equal(def.when, undefined, '无 when ＝ 兜底')
    assert.equal(def.shortcut?.priority, 100)
    assert.deepEqual(def.steps, [{ cmd: 'core.props/cycle', args: { propId: TASK_STATUS_PROP_ID } }])
  }
})

test('一次性安装：缺规则建一条；标记在就跳过；删掉后不重建', async () => {
  let installed = false
  let automations: Block[] = []
  let created = 0
  const deps = {
    name: '切换任务状态',
    installed: async () => installed,
    automations: () => automations,
    create: (name: string) => {
      created++
      automations = [...automations, statusSlotBlock(name)]
    },
    markInstalled: async () => {
      installed = true
      return true
    },
  }

  assert.equal(await installStatusSlotOnce(deps), 'installed')
  assert.equal(created, 1, '只建一条')
  assert.equal(await installStatusSlotOnce(deps), 'skipped')
  assert.equal(created, 1, '第二次不再建')

  // 用户删掉默认规则：标记仍在 ⇒ 不复活
  automations = []
  assert.equal(await installStatusSlotOnce(deps), 'skipped')
  assert.equal(created, 1, '删除是最终决定')
})

test('一次性安装：规则已在但标记缺失 ⇒ 只补标记，不再建第二条', async () => {
  let marked = false
  let created = 0
  const existing = statusSlotBlock('已有的')
  const result = await installStatusSlotOnce({
    name: '切换任务状态',
    installed: async () => false,
    automations: () => [existing],
    create: () => {
      created++
    },
    markInstalled: async () => {
      marked = true
      return true
    },
  })
  assert.equal(result, 'existing')
  assert.equal(created, 0)
  assert.equal(marked, true)
})

test('默认键由 KeyAction 提供，额外 keymap 绑定读取它；用户覆盖优先', () => {
  const args = { slot: STATUS_SLOT }
  const id = bindingIdOf({ command: 'core.automation/run-slot', args, kind: 'keymap' })
  setKeyActions([
    {
      id,
      command: 'core.automation/run-slot',
      title: 'Shortcut: status',
      args,
      defaultKey: shortcutDefaultKey(STATUS_SLOT),
      scope: 'library',
    },
  ])
  const enter = { key: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false } as KeyboardEvent
  const hit = resolveKey(enter, {}, true).hit
  assert.equal(hit?.command, 'core.automation/run-slot')
  assert.deepEqual(hit?.args, args)

  setLibraryKeys({ [id]: 'mod+shift+enter' })
  assert.notEqual(resolveKey(enter, {}, true).hit?.args?.slot, STATUS_SLOT, '覆盖后旧键不再命中')
  const moved = { key: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true } as KeyboardEvent
  assert.equal(resolveKey(moved, {}, true).hit?.args?.slot, STATUS_SLOT, '新键命中')
  setLibraryKeys({})
})

function harness(blocks: Block[]) {
  const store = new BlockStore(blocks)
  const kb = new MemoryKb(store)
  const toasts: string[] = []
  const cmd = automationCommands({
    kb,
    tx: (fn) => kb.tx(fn),
    runGroup: (fn) => fn(),
    repaintBlocks: () => {},
    openBlock: () => {},
    toast: (text) => void toasts.push(text),
  })
  return { kb, cmd, toasts }
}

test('默认槽把普通块的任务状态循环起来；删掉规则后提示无匹配', () => {
  const ws = seedWorkspace()
  const target = mkBlock('普通块')
  ws.blocks.push(target)
  const { kb, cmd, toasts } = harness(ws.blocks)

  assert.equal(target.props?.[TASK_STATUS_PROP_ID], undefined, '前置：普通块没有任务状态')
  assert.equal(cmd.runAutomationSlot(STATUS_SLOT, target.id), true)
  assert.equal(target.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_TODO_ID, '第一次循环落「待办」')
  assert.equal(cmd.runAutomationSlot(STATUS_SLOT, target.id), true)
  assert.equal(target.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_DOING_ID, '第二次循环到「进行中」')

  // 删掉默认规则：不重建，也不退回任何内建切换
  for (const b of kb.automations()) {
    if (readAutomation(b)?.shortcut?.slot === STATUS_SLOT) kb.tx((tx) => tx.remove(b.id))
  }
  assert.equal(cmd.runAutomationSlot(STATUS_SLOT, target.id), false)
  assert.equal(target.props?.[TASK_STATUS_PROP_ID], TASK_STATUS_DOING_ID, '无匹配不写库')
  assert.ok(toasts.includes(t('ui.automation.slotNoMatch', { slot: STATUS_SLOT })), '提示无匹配，不静默')
})
