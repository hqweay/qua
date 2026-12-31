import { test } from 'node:test'
import assert from 'node:assert/strict'
import { focusMainWindowOrRetry, type LaunchWindow } from '../electron/library/launch.ts'

class FakeWindow implements LaunchWindow {
  destroyed = false
  minimized = false
  restored = 0
  shown = 0
  focused = 0
  isDestroyed(): boolean { return this.destroyed }
  isMinimized(): boolean { return this.minimized }
  restore(): void { this.restored++ }
  show(): void { this.shown++ }
  focus(): void { this.focused++ }
}

test('首次开库失败后再次双击会重试，成功后再唤起只聚焦已有库窗', () => {
  let retries = 0
  const closed = new FakeWindow()
  closed.destroyed = true
  const windows = [closed]
  const main = new FakeWindow()
  const retry = () => {
    retries++
    windows.push(main)
  }
  assert.equal(focusMainWindowOrRetry(windows, true, retry), 'retrying')
  assert.equal(focusMainWindowOrRetry(windows, true, retry), 'focused')
  assert.equal(retries, 1)
  assert.equal(closed.shown, 0)
  assert.equal(main.focused, 1)
})

test('已有最小化的主库窗口时恢复焦点，不重复开库', () => {
  const window = new FakeWindow()
  window.minimized = true
  let retries = 0

  assert.equal(focusMainWindowOrRetry([window], true, () => { retries++ }), 'focused')
  assert.equal(window.restored, 1)
  assert.equal(window.shown, 1)
  assert.equal(window.focused, 1)
  assert.equal(retries, 0)
})

test('首轮开库还未就绪时，重复唤起不抢跑', () => {
  let retries = 0
  assert.equal(focusMainWindowOrRetry([], false, () => { retries++ }), 'not-ready')
  assert.equal(retries, 0)
  assert.equal(focusMainWindowOrRetry([], true, () => { retries++ }), 'retrying')
  assert.equal(retries, 1)
})
