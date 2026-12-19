import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantModelGroups,
  resolveAssistantPickerPosition,
  splitModelLabel,
  type AssistantModelChoice,
  type AssistantPickerPositionOptions,
} from '../src/ui/overlay/assistant-model-picker.ts'

test('模型选择器：按 provider 分组，OpenCode 的 provider/model 拆出 subProvider 并保留完整值', () => {
  const choices: AssistantModelChoice[] = [
    {
      value: 'a:9Router/ag/claude-opus-4-6-thinking',
      label: 'OpenCode · 9Router/ag/claude-opus-4-6-thinking',
      providerKey: 'a',
      providerName: 'OpenCode',
      modelName: 'ag/claude-opus-4-6-thinking',
      agent: 'opencode',
      subProvider: '9Router',
    },
    {
      value: 'a:anthropic/claude-sonnet-5',
      label: 'OpenCode · anthropic/claude-sonnet-5',
      providerKey: 'a',
      providerName: 'OpenCode',
      modelName: 'claude-sonnet-5',
      agent: 'opencode',
      subProvider: 'anthropic',
    },
    {
      value: 'b:local-alpha',
      label: '本地模型 · local-alpha',
      providerKey: 'b',
      providerName: '本地模型',
      modelName: 'local-alpha',
    },
  ]
  const groups = assistantModelGroups(choices)
  assert.deepEqual(groups.map((g) => [g.key, g.name, g.agent ?? '', g.items.length]), [
    ['a', 'OpenCode', 'opencode', 2],
    ['b', '本地模型', '', 1],
  ])
  assert.equal(groups[0]!.items[0]!.subProvider, '9Router')
  assert.equal(groups[0]!.items[0]!.model, 'ag/claude-opus-4-6-thinking')
  assert.equal(groups[0]!.items[0]!.rawModel, '9Router/ag/claude-opus-4-6-thinking')

  // 旧的最小形状（只有 value/label）仍然能分组
  const legacy = assistantModelGroups([{ value: 'x:y', label: 'Provider · model-y' }])
  assert.equal(legacy[0]!.key, 'Provider')
  assert.equal(legacy[0]!.items[0]!.model, 'model-y')
  assert.deepEqual(splitModelLabel('模型 · a/b'), { provider: '模型', model: 'a/b' })
})

const composerOptions: AssistantPickerPositionOptions = {
  maxWidth: 460,
  maxHeight: 420,
  prefer: 'above',
  align: 'end',
  gap: 8,
}

test('模型选择器定位：助手菜单贴模型按钮正上方并右对齐，底边=按钮上沿-gap，夹在视口内', () => {
  const trigger = { left: 1180, top: 820, right: 1310, bottom: 852 }
  const pos = resolveAssistantPickerPosition({
    trigger,
    viewportWidth: 1440,
    viewportHeight: 900,
    contentHeight: 360,
    options: composerOptions,
  })
  assert.equal(pos.placement, 'above')
  assert.equal(pos.layout, 'columns')
  assert.equal(pos.width, 460)
  assert.equal(pos.left, trigger.right - 460)
  assert.equal(pos.top, trigger.top - 8 - 360)
  assert.equal(pos.top + 360, trigger.top - 8)
  assert.ok(pos.left >= 8 && pos.left + pos.width <= 1440 - 8)
  assert.equal(pos.left + pos.width, trigger.right)
})

test('模型选择器定位：340 窄槽不溢出，水平夹在视口内；上方不足时翻到下方', () => {
  const narrowTrigger = { left: 160, top: 462, right: 300, bottom: 494 }
  const narrow = resolveAssistantPickerPosition({
    trigger: narrowTrigger,
    viewportWidth: 340,
    viewportHeight: 540,
    contentHeight: 380,
    options: composerOptions,
  })
  assert.equal(narrow.layout, 'stacked')
  assert.equal(narrow.width, 324)
  assert.equal(narrow.left, 8)
  assert.ok(narrow.left + narrow.width <= 340 - 8 + 0.001)
  assert.equal(narrow.top + 380, narrowTrigger.top - 8)

  const lowTrigger = { left: 160, top: 40, right: 300, bottom: 72 }
  const below = resolveAssistantPickerPosition({
    trigger: lowTrigger,
    viewportWidth: 340,
    viewportHeight: 540,
    contentHeight: 300,
    options: composerOptions,
  })
  assert.equal(below.placement, 'below')
  assert.equal(below.top, lowTrigger.bottom + 8)
  assert.ok(below.top + 300 <= 540 - 8 + 0.001)
})

test('模型选择器定位：设置页默认下方锚定并复用同一 helper，右侧放不下时右对齐', () => {
  const trigger = { left: 240, top: 120, right: 480, bottom: 152 }
  const pos = resolveAssistantPickerPosition({
    trigger,
    viewportWidth: 1440,
    viewportHeight: 900,
    contentHeight: 260,
    options: { maxWidth: 480, maxHeight: 420 },
  })
  assert.equal(pos.placement, 'below')
  assert.equal(pos.width, 480)
  assert.equal(pos.left, 240)
  assert.equal(pos.top, 152 + 6)

  const nearRight = resolveAssistantPickerPosition({
    trigger: { left: 1000, top: 120, right: 1180, bottom: 152 },
    viewportWidth: 1200,
    viewportHeight: 800,
    contentHeight: 260,
    options: { maxWidth: 480, maxHeight: 420 },
  })
  assert.equal(nearRight.left, 1180 - 480)
  assert.equal(nearRight.left + nearRight.width, 1180)
})
