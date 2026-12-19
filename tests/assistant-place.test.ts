import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assistantSideToggleAction,
  type AssistantSideFacts,
} from '../src/core/ai/assistant-place.ts'

const facts = (over: Partial<AssistantSideFacts>): AssistantSideFacts => ({
  session: true,
  sideVisible: false,
  tabOpen: false,
  tabActive: false,
  ...over,
})

test('右槽助手开关：无会话先建；侧面可见只隐藏助手回当前普通页签；隐藏后再点恢复侧面', () => {
  assert.equal(assistantSideToggleAction(facts({ session: false })), 'create', '首次打开建会话并落右槽')
  assert.equal(
    assistantSideToggleAction(facts({ sideVisible: true })),
    'collapse',
    '右槽共享面板可见时再点只隐藏助手并回到当前普通页签（右槽保持打开）',
  )
  assert.equal(
    assistantSideToggleAction(facts({ sideVisible: false })),
    'show',
    '侧面隐藏时点入口重新展开同一会话',
  )
  assert.equal(
    assistantSideToggleAction(facts({ session: false, sideVisible: true })),
    'collapse',
    '删除最后一个会话后空面板仍可见时，再点入口只隐藏助手并回到当前普通页签而非立即新建',
  )
})

test('右上角助手按钮只管右槽侧面：中心助手标签页存在或激活不影响收起/展开判断', () => {
  assert.equal(
    assistantSideToggleAction(facts({ sideVisible: true, tabOpen: true, tabActive: true })),
    'collapse',
    '中心助手 tab 激活时，侧面可见仍只收起侧面（不关 tab）',
  )
  assert.equal(
    assistantSideToggleAction(facts({ sideVisible: false, tabOpen: true, tabActive: true })),
    'show',
    '中心助手 tab 激活时，侧面隐藏仍只展开侧面（不动 tab）',
  )
  assert.equal(
    assistantSideToggleAction(facts({ sideVisible: false, tabOpen: true, tabActive: false })),
    'show',
    '中心助手 tab 在后台时，点入口也展开侧面而非切 tab',
  )
})
