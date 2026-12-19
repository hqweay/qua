import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantPlaceAfterTabUnmount,
  assistantToggleAction,
  type AssistantPlaceFacts,
} from '../src/core/ai/assistant-place.ts'

const facts = (over: Partial<AssistantPlaceFacts>): AssistantPlaceFacts => ({
  session: true,
  place: 'hidden',
  dockOpen: true,
  tabExists: false,
  tabActive: false,
  ...over,
})

test('助手落点：无会话先建，落右槽；右槽共享面板可见再点只收起不销毁', () => {
  assert.equal(assistantToggleAction(facts({ session: false })), 'create', '首次打开建会话并落右槽')
  assert.equal(assistantToggleAction(facts({ place: 'dock', dockOpen: true })), 'collapse', '右槽可见时再点收起')
  assert.equal(assistantToggleAction(facts({ place: 'dock', dockOpen: false })), 'show-dock', '右槽槽关着时点入口重新打开共享面板')
  assert.equal(assistantToggleAction(facts({ place: 'hidden' })), 'show-dock', '会话收起后恢复同一会话')
})

test('助手标签页：激活时再点收起，存在但不在前时只切回该标签页不新建会话', () => {
  assert.equal(
    assistantToggleAction(facts({ place: 'tab', tabExists: true, tabActive: true })),
    'collapse',
    '助手 tab 在前时点入口收起（关 tab、保留会话）',
  )
  assert.equal(
    assistantToggleAction(facts({ place: 'tab', tabExists: true, tabActive: false })),
    'activate-tab',
    '助手 tab 开着但被切走，点入口激活同一张 tab',
  )
  assert.equal(
    assistantToggleAction(facts({ place: 'tab', tabExists: false })),
    'show-dock',
    'tab 被关掉后落点回右槽，不留悬空 tab 状态',
  )
})

test('助手 tab 卸载：切走留 tab 位等待切回，关闭才收回 hidden', () => {
  assert.equal(assistantPlaceAfterTabUnmount('tab', true), 'tab', '切到别的 tab 时助手 tab 仍在')
  assert.equal(assistantPlaceAfterTabUnmount('tab', false), 'hidden', '关闭助手 tab 后落点归 hidden')
  assert.equal(assistantPlaceAfterTabUnmount('dock', true), 'dock', '右槽面板不受中心表面卸载影响')
  assert.equal(assistantPlaceAfterTabUnmount('hidden', false), 'hidden')
})
