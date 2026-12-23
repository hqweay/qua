/**
 * 老板键纯逻辑与主进程控制器契约：
 *   · canonical 键位校验/归一化与 Electron 加速键转换；
 *   · 隐藏/恢复窗口计划（只藏可见窗、恢复原焦点、最小化窗不被顺手改状态）；
 *   · 控制器换键时先生效新键再注销旧键，注册失败保留旧键（不静默）；
 *   · 设备偏好缺字段/坏键回默认。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BOSS_KEY,
  bossKeyAccelerator,
  normalizeBossKey,
  toggleBossWindows,
  validateBossKey,
  type BossHiddenState,
  type BossWindow,
} from '../src/core/infra/boss-key.ts'
import { createBossKeyController, type BossShortcutPort } from '../electron/boss-key.ts'

function fakeWindow(id: number, state: { visible?: boolean; minimized?: boolean; focused?: boolean } = {}) {
  let visible = state.visible ?? true
  let minimized = state.minimized ?? false
  let focused = state.focused ?? false
  let destroyed = false
  const calls: string[] = []
  const w: BossWindow = {
    id,
    isDestroyed: () => destroyed,
    isVisible: () => visible && !minimized,
    isMinimized: () => minimized,
    isFocused: () => focused,
    hide: () => {
      calls.push('hide')
      visible = false
      focused = false
    },
    show: () => {
      calls.push('show')
      visible = true
    },
    restore: () => {
      calls.push('restore')
      minimized = false
    },
    focus: () => {
      calls.push('focus')
      focused = true
    },
  }
  return {
    window: w,
    calls,
    destroy: () => {
      destroyed = true
      visible = false
    },
    setVisible: (v: boolean) => {
      visible = v
    },
    setMinimized: (v: boolean) => {
      minimized = v
    },
    state: () => ({ visible, minimized, focused, destroyed }),
  }
}

test('老板键默认键合法且转换成 Electron 加速键（各平台）', () => {
  assert.equal(DEFAULT_BOSS_KEY, 'mod+alt+b')
  assert.deepEqual(validateBossKey(DEFAULT_BOSS_KEY), { ok: true, key: 'mod+alt+b' })
  assert.equal(bossKeyAccelerator(DEFAULT_BOSS_KEY, 'win32'), 'CommandOrControl+Alt+B')
  assert.equal(bossKeyAccelerator(DEFAULT_BOSS_KEY, 'darwin'), 'CommandOrControl+Alt+B')
  assert.equal(bossKeyAccelerator(DEFAULT_BOSS_KEY, 'linux'), 'CommandOrControl+Alt+B')
})

test('键位校验：归一化顺序与大小写；裸键/仅 Shift/保留键/不支持的键都拒绝', () => {
  assert.deepEqual(validateBossKey(' Alt + Shift + MOD + H '), { ok: true, key: 'mod+alt+shift+h' })
  assert.deepEqual(validateBossKey('mod+alt+f12'), { ok: true, key: 'mod+alt+f12' })
  assert.deepEqual(validateBossKey('mod+alt+space'), { ok: true, key: 'mod+alt+space' })
  assert.deepEqual(validateBossKey('mod+alt+enter'), { ok: true, key: 'mod+alt+enter' })
  for (const bad of ['b', 'shift+b', '']) {
    assert.deepEqual(validateBossKey(bad), { ok: false, reason: 'modifier' }, `应判缺主修饰键: ${JSON.stringify(bad)}`)
  }
  for (const bad of ['mod+q', 'mod+w', 'mod+shift+w', 'mod+n', 'alt+f4']) {
    assert.deepEqual(validateBossKey(bad), { ok: false, reason: 'reserved' }, `保留键应拒: ${bad}`)
  }
  for (const bad of ['mod+alt+mod+b', 'mod+alt+', 'mod+alt+a+b', 'mod+alt+f25', 42, null, undefined]) {
    assert.deepEqual(validateBossKey(bad), { ok: false, reason: 'unsupported' }, `坏形状/不支持的键应拒: ${bad}`)
  }
  assert.equal(normalizeBossKey('nope'), DEFAULT_BOSS_KEY, '坏形回默认')
  assert.equal(normalizeBossKey('mod+shift+alt+h'), 'mod+alt+shift+h', '顺序归一')
})

test('加速键转换：显式 ctrl/meta 按平台区分，命名键映射 Electron 名称', () => {
  assert.equal(bossKeyAccelerator('ctrl+shift+k', 'win32'), 'Control+Shift+K')
  assert.equal(bossKeyAccelerator('meta+alt+k', 'darwin'), 'Command+Alt+K')
  assert.equal(bossKeyAccelerator('meta+alt+k', 'win32'), 'Super+Alt+K')
  assert.equal(bossKeyAccelerator('mod+alt+pageup', 'linux'), 'CommandOrControl+Alt+PageUp')
  assert.equal(bossKeyAccelerator('mod+alt+/', 'linux'), 'CommandOrControl+Alt+/')
  assert.equal(bossKeyAccelerator('f9', 'win32'), 'F9', '功能键可以单独用')
  assert.equal(bossKeyAccelerator('mod+alt++', 'linux'), null, '加号是分隔符，不收')
})

test('隐藏/恢复计划：只隐藏可见窗，记下焦点窗；第二次只恢复原先可见的那批', () => {
  const a = fakeWindow(1, { visible: true, focused: false })
  const b = fakeWindow(2, { visible: true, focused: true })
  const c = fakeWindow(3, { visible: false, minimized: true })
  const wins = [a.window, b.window, c.window]
  const hidden = toggleBossWindows(wins, null)
  assert.equal(hidden.action, 'hide')
  assert.deepEqual(hidden.state, { ids: [1, 2], focusId: 2 })
  assert.deepEqual(a.state(), { visible: false, minimized: false, focused: false, destroyed: false })
  assert.deepEqual(b.state(), { visible: false, minimized: false, focused: false, destroyed: false })
  assert.equal(c.calls.length, 0, '原本最小化/不可见的窗口不参与隐藏')

  const restored = toggleBossWindows(wins, hidden.state)
  assert.equal(restored.action, 'restore')
  assert.equal(restored.state, null)
  assert.deepEqual(a.calls, ['hide', 'show'])
  assert.deepEqual(b.calls, ['hide', 'show', 'focus'])
  assert.equal(c.calls.length, 0, '原先最小化的窗口不被老板键顺手恢复')
  assert.equal(b.state().focused, true)
})

test('隐藏/恢复计划：快照里的窗口关掉后跳过；全关完清状态不抛', () => {
  const a = fakeWindow(1)
  const b = fakeWindow(2)
  const hidden: BossHiddenState = { ids: [1, 2], focusId: 2 }
  b.destroy()
  const r1 = toggleBossWindows([a.window, b.window], hidden)
  assert.equal(r1.action, 'restore')
  assert.equal(r1.state, null)
  assert.deepEqual(a.calls, ['show', 'focus'], '原焦点窗没了就聚焦剩下的最后一个')
  a.destroy()
  const r2 = toggleBossWindows([a.window, b.window], hidden)
  assert.deepEqual(r2, { action: 'none', state: null }, '记录的窗口都不在了只清快照')
})

test('隐藏/恢复计划：全部最小化时老板键把窗口叫出来（恢复并聚焦最后开的）', () => {
  const a = fakeWindow(1, { minimized: true })
  const b = fakeWindow(2, { minimized: true })
  const r = toggleBossWindows([a.window, b.window], null)
  assert.equal(r.action, 'restore')
  assert.equal(r.state, null)
  assert.deepEqual(a.calls, ['restore', 'show'])
  assert.deepEqual(b.calls, ['restore', 'show', 'focus'])
})

test('隐藏/恢复计划：没有窗口不崩，返回 none', () => {
  assert.deepEqual(toggleBossWindows([], null), { action: 'none', state: null })
})

function fakeShortcuts(registerResult: (accelerator: string) => boolean = () => true) {
  const registered = new Map<string, () => void>()
  const calls: string[] = []
  const port: BossShortcutPort = {
    register: (accelerator, onTrigger) => {
      calls.push(`register:${accelerator}`)
      if (!registerResult(accelerator)) return false
      registered.set(accelerator, onTrigger)
      return true
    },
    unregister: (accelerator) => {
      calls.push(`unregister:${accelerator}`)
      registered.delete(accelerator)
    },
  }
  return { port, registered, calls }
}

test('控制器：注册成功、重复 apply 不重复注册；回调触发隐藏与恢复', () => {
  const win = fakeWindow(1, { focused: true })
  const shortcuts = fakeShortcuts()
  const controller = createBossKeyController({
    shortcuts: shortcuts.port,
    windows: () => [win.window],
    platform: 'win32',
  })
  assert.deepEqual(controller.apply('mod+alt+b'), { ok: true, accelerator: 'CommandOrControl+Alt+B' })
  assert.deepEqual(shortcuts.calls, ['register:CommandOrControl+Alt+B'])
  assert.equal(controller.apply('mod+alt+b').ok, true)
  assert.deepEqual(shortcuts.calls, ['register:CommandOrControl+Alt+B'], '同键重复 apply 是幂等的')

  shortcuts.registered.get('CommandOrControl+Alt+B')!()
  assert.equal(win.state().visible, false)
  shortcuts.registered.get('CommandOrControl+Alt+B')!()
  assert.equal(win.state().visible, true)
  assert.equal(win.state().focused, true)
})

test('控制器：换键先注册新键再注销旧键；新键注册失败保留旧键并如实回 unavailable', () => {
  const shortcuts = fakeShortcuts()
  const controller = createBossKeyController({
    shortcuts: shortcuts.port,
    windows: () => [],
    platform: 'win32',
  })
  assert.equal(controller.apply('mod+alt+b').ok, true)
  shortcuts.calls.length = 0
  assert.deepEqual(controller.apply('mod+alt+shift+h'), { ok: true, accelerator: 'CommandOrControl+Alt+Shift+H' })
  assert.deepEqual(shortcuts.calls, [
    'register:CommandOrControl+Alt+Shift+H',
    'unregister:CommandOrControl+Alt+B',
  ])
  assert.deepEqual([...shortcuts.registered.keys()], ['CommandOrControl+Alt+Shift+H'])

  const failing = fakeShortcuts((a) => a !== 'CommandOrControl+Alt+J')
  const c2 = createBossKeyController({
    shortcuts: failing.port,
    windows: () => [],
    platform: 'win32',
  })
  c2.apply('mod+alt+b')
  failing.calls.length = 0
  assert.deepEqual(c2.apply('mod+alt+j'), { ok: false, reason: 'unavailable' })
  assert.deepEqual(failing.calls, ['register:CommandOrControl+Alt+J'], '失败时不动旧键')
  assert.deepEqual([...failing.registered.keys()], ['CommandOrControl+Alt+B'])
})

test('控制器：非法键回 invalid 且不碰快捷键；unregister 注销当前键并可重新 apply', () => {
  const shortcuts = fakeShortcuts()
  const controller = createBossKeyController({
    shortcuts: shortcuts.port,
    windows: () => [],
    platform: 'win32',
  })
  assert.deepEqual(controller.apply('mod+q'), { ok: false, reason: 'invalid' })
  assert.deepEqual(shortcuts.calls, [])
  controller.apply('mod+alt+b')
  shortcuts.calls.length = 0
  controller.unregister()
  assert.deepEqual(shortcuts.calls, ['unregister:CommandOrControl+Alt+B'])
  assert.equal(shortcuts.registered.size, 0)
  assert.deepEqual(controller.apply('mod+alt+b'), { ok: true, accelerator: 'CommandOrControl+Alt+B' })
})

test('控制器：revealHidden 只在老板键藏起来后恢复一次（second-instance/activate 入口）', () => {
  const win = fakeWindow(1, { focused: true })
  const shortcuts = fakeShortcuts()
  const controller = createBossKeyController({
    shortcuts: shortcuts.port,
    windows: () => [win.window],
    platform: 'win32',
  })
  controller.apply('mod+alt+b')
  assert.equal(controller.revealHidden(), false, '没藏过时返回 false，交给原入口聚焦')
  shortcuts.registered.get('CommandOrControl+Alt+B')!()
  assert.equal(win.state().visible, false)
  assert.equal(controller.revealHidden(), true)
  assert.equal(win.state().visible, true)
  assert.equal(controller.revealHidden(), false, '恢复后快照清空')
})
