import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSISTANT_SELECTION_TOOLBAR_GAP, ASSISTANT_SELECTION_TOOLBAR_MARGIN,
  resolveAssistantSelectionToolbarMaxWidth, resolveAssistantSelectionToolbarPosition,
} from '../src/core/ai/assistant-selection.ts'

const bounds = { left: 0, top: 40, right: 400, bottom: 640 }
const viewport = { width: 1280, height: 800 }
const size = { width: 180, height: 36 }

test('工具条最大宽度按消息区与视口交集扣两侧留白，越界时不小于 0', () => {
  assert.equal(resolveAssistantSelectionToolbarMaxWidth({ bounds, viewport }), 400 - 2 * ASSISTANT_SELECTION_TOOLBAR_MARGIN)
  assert.equal(resolveAssistantSelectionToolbarMaxWidth({
    bounds: { left: 200, top: 0, right: 520, bottom: 600 }, viewport,
  }), 320 - 16)
  assert.equal(resolveAssistantSelectionToolbarMaxWidth({
    bounds: { left: -100, top: 0, right: 1000, bottom: 600 }, viewport: { width: 600, height: 600 },
  }), 600 - 16, '左右都受视口约束')
  assert.equal(resolveAssistantSelectionToolbarMaxWidth({
    bounds: { left: 900, top: 0, right: 1100, bottom: 600 }, viewport: { width: 800, height: 600 },
  }), 0, '完全在视口外时宽度夹到 0')
})

test('工具条默认贴选区下方且不遮选区，水平居中并夹在边界内', () => {
  const selection = { left: 120, right: 220, top: 200, bottom: 224 }
  const pos = resolveAssistantSelectionToolbarPosition({ bounds, selection, viewport, size })
  assert.equal(pos.top, 224 + ASSISTANT_SELECTION_TOOLBAR_GAP, '优先落在选区下方留 gap')
  assert.equal(pos.top >= selection.bottom, true, '不遮挡选区')
  assert.equal(pos.left, 120 + (100 - 180) / 2, '水平居中于选区')
})

test('右侧靠边时水平夹取、底部放不下翻到选区上方，不越出消息区', () => {
  const rightEdge = resolveAssistantSelectionToolbarPosition({
    bounds, selection: { left: 360, right: 399, top: 200, bottom: 224 }, viewport, size,
  })
  assert.equal(rightEdge.left, 400 - ASSISTANT_SELECTION_TOOLBAR_MARGIN - 180)
  const leftEdge = resolveAssistantSelectionToolbarPosition({
    bounds, selection: { left: 0, right: 12, top: 200, bottom: 224 }, viewport, size,
  })
  assert.equal(leftEdge.left, ASSISTANT_SELECTION_TOOLBAR_MARGIN)

  const bottom = resolveAssistantSelectionToolbarPosition({
    bounds, selection: { left: 100, right: 200, top: 560, bottom: 600 }, viewport, size,
  })
  assert.equal(bottom.top, 560 - ASSISTANT_SELECTION_TOOLBAR_GAP - 36, '下方放不下翻到选区上方')
  assert.equal(bottom.top + 36 <= 560, true)
})

test('选区铺满可见区时钉在可见区上沿，且垂直方向仍受 bounds 与视口交集约束', () => {
  const full = resolveAssistantSelectionToolbarPosition({
    bounds, selection: { left: 0, right: 400, top: 40, bottom: 640 }, viewport, size,
  })
  assert.equal(full.top, 40 + ASSISTANT_SELECTION_TOOLBAR_MARGIN, '上下都放不下时钉在上沿')
  const clipped = resolveAssistantSelectionToolbarPosition({
    bounds: { left: 0, top: 200, right: 400, bottom: 900 },
    selection: { left: 100, right: 200, top: 720, bottom: 760 },
    viewport: { width: 500, height: 800 },
    size,
  })
  assert.equal(clipped.top, 720 - ASSISTANT_SELECTION_TOOLBAR_GAP - 36, '消息区下沿超出视口时仍可在选区上方放下')
  const cramped = resolveAssistantSelectionToolbarPosition({
    bounds: { left: 0, top: 200, right: 400, bottom: 900 },
    selection: { left: 100, right: 200, top: 205, bottom: 790 },
    viewport: { width: 500, height: 800 },
    size,
  })
  assert.equal(cramped.top, 200 + ASSISTANT_SELECTION_TOOLBAR_MARGIN, '上下都放不下时按视口与 bounds 交集钉在上沿')
})
