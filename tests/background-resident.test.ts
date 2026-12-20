/**
 * 桌面后台常驻控制器契约：
 *   · 默认关，只有显式 apply(true) 且托盘创建成功才隐藏最后一个窗口；
 *   · 托盘不可用/创建失败/托盘被销毁时绝不隐藏（不产生无法恢复的隐藏窗口）；
 *   · 多窗口时不拦截普通关闭；停用先恢复隐藏窗再销毁托盘；退出 dispose 只收托盘；
 *   · 托盘菜单只有显示与完全退出；设备偏好缺省/坏值回 false。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createBackgroundResident,
  residentTrayMenuTemplate,
  type ResidentTray,
  type ResidentTrayActions,
  type ResidentWindow,
} from '../electron/background-resident.ts'
import { DEFAULT_PREFS, normalizePrefs } from '../src/core/infra/workspace.ts'

function fakeWindow(id: number, opts: { visible?: boolean; minimized?: boolean } = {}, log: string[] = []) {
  let visible = opts.visible ?? true
  let minimized = opts.minimized ?? false
  let destroyed = false
  let focused = false
  const calls: string[] = []
  const record = (name: string): void => {
    calls.push(name)
    log.push(`window:${id}:${name}`)
  }
  const win: ResidentWindow = {
    id,
    isDestroyed: () => destroyed,
    // 与 Windows 实测一致：最小化窗口 isVisible() 为 false
    isVisible: () => visible && !destroyed && !minimized,
    isMinimized: () => minimized,
    hide: () => {
      record('hide')
      visible = false
      focused = false
    },
    show: () => {
      record('show')
      visible = true
    },
    restore: () => {
      record('restore')
      minimized = false
    },
    focus: () => {
      record('focus')
      focused = true
    },
  }
  return {
    win,
    calls,
    destroy: () => {
      destroyed = true
      visible = false
    },
    state: () => ({ visible, minimized, focused, destroyed }),
  }
}

function fakeTray(log: string[] = [], name = 'tray') {
  let destroyed = false
  const calls: string[] = []
  const tray: ResidentTray = {
    isDestroyed: () => destroyed,
    destroy: () => {
      calls.push('destroy')
      log.push(`${name}:destroy`)
      destroyed = true
    },
  }
  return {
    tray,
    calls,
    markDestroyed: () => {
      destroyed = true
    },
    state: () => ({ destroyed }),
  }
}

function harness(opts: {
  windows?: ReturnType<typeof fakeWindow>['win'][]
  createTray?: (actions: ResidentTrayActions) => ResidentTray | null | Promise<ResidentTray | null>
} = {}) {
  const log: string[] = []
  const windows = opts.windows ?? []
  const actions: ResidentTrayActions[] = []
  let showCalls = 0
  let quitCalls = 0
  let trayCreates = 0
  const controller = createBackgroundResident({
    windows: () => windows,
    show: () => {
      showCalls += 1
    },
    quit: () => {
      quitCalls += 1
    },
    createTray: (a) => {
      trayCreates += 1
      actions.push(a)
      return opts.createTray ? opts.createTray(a) : fakeTray(log).tray
    },
  })
  return {
    controller,
    log,
    windows,
    actions,
    showCalls: () => showCalls,
    quitCalls: () => quitCalls,
    trayCreates: () => trayCreates,
  }
}

test('设备偏好：后台常驻默认关，只收严格 boolean，坏值回 false', () => {
  assert.equal(DEFAULT_PREFS.backgroundResident, false)
  assert.equal(normalizePrefs(undefined).backgroundResident, false)
  assert.equal(normalizePrefs({ backgroundResident: true }).backgroundResident, true)
  assert.equal(normalizePrefs({ backgroundResident: false }).backgroundResident, false)
  assert.equal(normalizePrefs({ backgroundResident: 'yes' as unknown as boolean }).backgroundResident, false)
})

test('默认关闭：不建托盘，不拦截最后窗口关闭', async () => {
  const a = fakeWindow(1)
  const h = harness({ windows: [a.win] })
  assert.equal(h.controller.hideOnLastWindowClose(a.win), false)
  assert.equal(h.trayCreates(), 0)
  assert.deepEqual(a.calls, [])
  assert.deepEqual(h.controller.state(), { enabled: false, tray: false, hidden: [] })
  assert.deepEqual(await h.controller.apply('true'), { ok: false, reason: 'bad-args' })
  assert.equal(h.trayCreates(), 0)
})

test('托盘不可用/创建抛错：如实回 unavailable，保持关闭且不隐藏窗口', async () => {
  for (const mode of ['null', 'throw', 'destroyed'] as const) {
    const a = fakeWindow(1)
    const created = fakeTray()
    if (mode === 'destroyed') created.markDestroyed()
    const h = harness({
      windows: [a.win],
      createTray: () => {
        if (mode === 'throw') throw new Error('no tray')
        return mode === 'null' ? null : created.tray
      },
    })
    const r = await h.controller.apply(true)
    assert.deepEqual(r, { ok: false, reason: 'unavailable' }, `创建失败要回 unavailable：${mode}`)
    assert.equal(h.controller.state().enabled, false)
    assert.equal(h.controller.state().tray, false)
    assert.equal(h.controller.hideOnLastWindowClose(a.win), false, '无托盘不得隐藏最后窗口')
    assert.deepEqual(a.calls, [])
  }
})

test('显式启用且托盘成功：多窗不拦、最后窗隐藏驻留，托盘菜单只接显示/退出', async () => {
  const a = fakeWindow(1)
  const b = fakeWindow(2)
  const h = harness({ windows: [a.win, b.win] })
  const r = await h.controller.apply(true)
  assert.deepEqual(r, { ok: true, enabled: true })
  assert.deepEqual(h.controller.state(), { enabled: true, tray: true, hidden: [] })
  assert.equal(h.trayCreates(), 1)

  // 幂等开启不再造第二个托盘
  assert.deepEqual(await h.controller.apply(true), { ok: true, enabled: true })
  assert.equal(h.trayCreates(), 1)

  // 多库/多窗口：还有别的存活窗时，普通关闭不被接管
  assert.equal(h.controller.hideOnLastWindowClose(a.win), false)
  assert.deepEqual(a.calls, [])

  // 只剩一扇窗时关闭 ⇒ 隐藏而不是销毁
  b.destroy()
  assert.equal(h.controller.hideOnLastWindowClose(a.win), true)
  assert.deepEqual(a.calls, ['hide'])
  assert.deepEqual(a.state(), { visible: false, minimized: false, focused: false, destroyed: false })
  assert.deepEqual(h.controller.state().hidden, [1])

  // 托盘点击/菜单回调与控制器一致
  const actions = h.actions[0]!
  actions.show()
  actions.quit()
  assert.equal(h.showCalls(), 1)
  assert.equal(h.quitCalls(), 1)

  // 恢复隐藏窗并聚焦
  assert.equal(h.controller.restoreHidden(), true)
  assert.deepEqual(a.calls, ['hide', 'show', 'focus'])
  assert.equal(a.state().visible, true)
  assert.equal(a.state().focused, true)
  assert.deepEqual(h.controller.state().hidden, [])
  assert.equal(h.controller.restoreHidden(), false, '没有隐藏窗时不谎报恢复')
})

test('取消后台常驻：先把隐藏窗叫回来，再销毁托盘（不留无托盘隐藏窗）', async () => {
  const log: string[] = []
  const a = fakeWindow(1, {}, log)
  const tray = fakeTray(log)
  const h = harness({ windows: [a.win], createTray: () => tray.tray })
  await h.controller.apply(true)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), true)
  assert.equal(h.controller.state().hidden.length, 1)

  const r = await h.controller.apply(false)
  assert.deepEqual(r, { ok: true, enabled: false })
  assert.equal(a.state().visible, true, '停用后隐藏窗必须已恢复')
  assert.equal(tray.state().destroyed, true)
  assert.ok(log.indexOf('window:1:show') < log.indexOf('tray:destroy'), `必须先恢复再收托盘：${log.join(',')}`)
  assert.deepEqual(h.controller.state(), { enabled: false, tray: false, hidden: [] })
  assert.equal(h.controller.hideOnLastWindowClose(a.win), false)
  assert.deepEqual(await h.controller.apply(false), { ok: true, enabled: false })
})

test('托盘被外部销毁后绝不隐藏；重新开启会重建托盘', async () => {
  const a = fakeWindow(1)
  const first = fakeTray()
  let created = 0
  const h = harness({
    windows: [a.win],
    createTray: () => {
      created += 1
      return created === 1 ? first.tray : fakeTray().tray
    },
  })
  await h.controller.apply(true)
  first.markDestroyed()
  assert.equal(h.controller.state().tray, false)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), false, '托盘没了就不能把窗口变成无法恢复的隐藏态')
  assert.deepEqual(a.calls, [])
  assert.deepEqual(await h.controller.apply(true), { ok: true, enabled: true })
  assert.equal(created, 2)
  assert.equal(h.controller.state().tray, true)
})

test('退出 dispose：销毁托盘、取消在途创建，不把旧托盘留给下次', async () => {
  const log: string[] = []
  const a = fakeWindow(1, {}, log)
  const tray = fakeTray(log)
  const h = harness({ windows: [a.win], createTray: () => tray.tray })
  await h.controller.apply(true)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), true)
  h.controller.dispose()
  assert.equal(tray.state().destroyed, true)
  assert.deepEqual(h.controller.state(), { enabled: false, tray: false, hidden: [] })
  assert.equal(a.state().visible, false, '退出路径交给 quitAll 关窗，不先 show')
  h.controller.dispose()
  assert.equal(tray.calls.length, 1, '重复 dispose 幂等')

  // 在途创建遇上 dispose/停用：返回的托盘当场销毁，不残留图标
  let release!: (t: ResidentTray) => void
  const late = fakeTray()
  const h2 = harness({
    windows: [],
    createTray: () => new Promise<ResidentTray>((resolve) => {
      release = resolve
    }),
  })
  const pending = h2.controller.apply(true)
  h2.controller.dispose()
  release(late.tray)
  const r = await pending
  assert.deepEqual(r, { ok: true, enabled: false })
  assert.equal(late.state().destroyed, true)
  assert.deepEqual(h2.controller.state(), { enabled: false, tray: false, hidden: [] })
})

test('并发开启只允许一次托盘创建在途：不并行造出重复图标', async () => {
  let release!: (t: ResidentTray) => void
  const created = fakeTray()
  const h = harness({
    windows: [],
    createTray: () =>
      new Promise<ResidentTray>((resolve) => {
        release = resolve
      }),
  })
  const p1 = h.controller.apply(true)
  const p2 = h.controller.apply(true)
  assert.equal(h.trayCreates(), 1, '同一次开启的并发同步只应建一个托盘')
  release(created.tray)
  const [r1, r2] = await Promise.all([p1, p2])
  assert.deepEqual(r1, { ok: true, enabled: true })
  assert.deepEqual(r2, { ok: true, enabled: true })
  assert.equal(h.trayCreates(), 1)
  assert.equal(created.state().destroyed, false)
  assert.deepEqual(h.controller.state(), { enabled: true, tray: true, hidden: [] })
})

test('停用发生在托盘创建途中：旧托盘落地即销毁，重开后串行重建不叠图标', async () => {
  let releaseFirst!: (t: ResidentTray) => void
  const first = fakeTray([], 'first')
  const second = fakeTray([], 'second')
  let calls = 0
  const h = harness({
    windows: [],
    createTray: () => {
      calls += 1
      if (calls === 1) {
        return new Promise<ResidentTray>((resolve) => {
          releaseFirst = resolve
        })
      }
      return second.tray
    },
  })
  const pending = h.controller.apply(true)
  assert.deepEqual(await h.controller.apply(false), { ok: true, enabled: false })
  const reopen = h.controller.apply(true)
  releaseFirst(first.tray)
  assert.deepEqual(await pending, { ok: true, enabled: false })
  assert.equal(first.state().destroyed, true, '被停用取代的旧托盘落地后必须销毁')
  assert.deepEqual(await reopen, { ok: true, enabled: true })
  assert.equal(calls, 2)
  assert.equal(second.state().destroyed, false)
  assert.deepEqual(h.controller.state(), { enabled: true, tray: true, hidden: [] })
})

test('已不可见的窗口不再接管关闭（避免关不掉的幽灵窗）', async () => {
  const a = fakeWindow(1, { visible: false })
  const h = harness({ windows: [a.win] })
  await h.controller.apply(true)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), false)
  assert.deepEqual(a.calls, [])
})

test('最小化的最后窗口仍接管关闭并可经托盘恢复（Windows isVisible 为假但可恢复）', async () => {
  const a = fakeWindow(1, { minimized: true }, [])
  const h = harness({ windows: [a.win] })
  await h.controller.apply(true)
  assert.equal(a.win.isVisible(), false, 'Windows 最小化窗口 isVisible() 为 false')
  assert.equal(a.win.isMinimized(), true)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), true)
  assert.equal(a.state().destroyed, false)
  assert.deepEqual(h.controller.state().hidden, [1])
  assert.equal(h.controller.restoreHidden(), true)
  assert.deepEqual(a.calls, ['hide', 'restore', 'show', 'focus'])
  assert.equal(a.state().minimized, false)
  assert.equal(a.state().visible, true)
})

test('外部入口把隐藏窗重新显示后，hidden 集合自动清掉（老板键恢复不谎报）', async () => {
  const a = fakeWindow(1)
  const h = harness({ windows: [a.win] })
  await h.controller.apply(true)
  assert.equal(h.controller.hideOnLastWindowClose(a.win), true)
  assert.deepEqual(h.controller.state().hidden, [1])
  // 模拟老板键直接 show()：不经过控制器
  a.win.show()
  assert.deepEqual(h.controller.state().hidden, [])
  assert.equal(h.controller.restoreHidden(), false)
})

test('托盘菜单只有显示与完全退出两项（不挂后台 AI/自动任务）', () => {
  let shown = 0
  let quit = 0
  const items = residentTrayMenuTemplate(
    { show: 'Show window', quit: 'Quit completely' },
    {
      show: () => {
        shown += 1
      },
      quit: () => {
        quit += 1
      },
    },
  )
  assert.equal(items.length, 3)
  assert.equal(items[0]!.label, 'Show window')
  assert.deepEqual(items[1], { type: 'separator' })
  assert.equal(items[2]!.label, 'Quit completely')
  assert.equal(shown, 0, '建菜单不该触发动作')
  assert.equal(quit, 0)
  items[0]!.click!()
  assert.equal(shown, 1)
  assert.equal(quit, 0)
  items[2]!.click!()
  assert.equal(shown, 1)
  assert.equal(quit, 1)
  assert.deepEqual(
    items.filter((i) => i.click).length,
    2,
    '菜单只允许显示与退出两个动作',
  )
})
