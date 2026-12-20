/**
 * 桌面后台常驻：系统托盘启停、最后一个窗口的隐藏驻留与恢复。
 *
 * 这里不 import Electron（与 boss-key 控制器同一做法）：托盘工厂、菜单、窗口集合、
 * show/quit 都由主进程注入，单测跑的是同一份状态机。硬不变量：
 *   · 只有用户显式启用且托盘创建成功才允许隐藏窗口；托盘不可用/销毁后绝不隐藏；
 *   · 停用/创建失败先把隐藏窗叫回来再收托盘，不留下无法恢复的隐藏窗口；
 *   · 退出路径由调用方 `dispose()` 收托盘，窗口仍交给 `manager.quitAll()` 走 flush 握手。
 */
export interface ResidentWindow {
  id: number
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  hide(): void
  show(): void
  restore(): void
  focus(): void
}

export interface ResidentTray {
  isDestroyed?(): boolean
  destroy(): void
}

export interface ResidentTrayActions {
  show: () => void
  quit: () => void
}

export interface ResidentMenuItem {
  label?: string
  type?: 'separator'
  click?: () => void
}

/** 托盘菜单只有显示与完全退出；不挂任何后台任务入口。 */
export function residentTrayMenuTemplate(
  labels: { show: string; quit: string },
  actions: ResidentTrayActions,
): ResidentMenuItem[] {
  return [
    { label: labels.show, click: actions.show },
    { type: 'separator' },
    { label: labels.quit, click: actions.quit },
  ]
}

export type BackgroundResidentApplyResult =
  | { ok: true; enabled: boolean }
  | { ok: false; reason: 'unavailable' | 'bad-args' }

export interface BackgroundResidentState {
  enabled: boolean
  tray: boolean
  hidden: number[]
}

export interface BackgroundResidentDeps {
  /** 建托盘；不可用/抛错返回 null（调用方负责把已建的托盘销毁后再返回 null） */
  createTray: (actions: ResidentTrayActions) => Promise<ResidentTray | null> | ResidentTray | null
  windows: () => readonly ResidentWindow[]
  /** 托盘点击/菜单「显示」；主进程实现为老板键恢复 → restoreHidden → 聚焦最后窗 */
  show: () => void
  /** 托盘菜单「完全退出」；主进程交给 app.quit()，复用 before-quit 的 flush 流程 */
  quit: () => void
}

export interface BackgroundResidentController {
  apply: (raw: unknown) => Promise<BackgroundResidentApplyResult>
  /** 关闭最后一个窗口时是否改隐藏；仅启用且托盘可用、且它是唯一存活可见窗口时为真 */
  hideOnLastWindowClose: (win: ResidentWindow) => boolean
  restoreHidden: () => boolean
  state: () => BackgroundResidentState
  show: () => void
  quit: () => void
  /** 退出路径：取消在途创建并销毁托盘（不恢复窗口，flush 归 quitAll） */
  dispose: () => void
}

function trayGone(tray: ResidentTray): boolean {
  try {
    return tray.isDestroyed?.() === true
  } catch {
    return true
  }
}

export function createBackgroundResident(deps: BackgroundResidentDeps): BackgroundResidentController {
  let enabled = false
  let desired = false
  let tray: ResidentTray | null = null
  const hidden = new Set<number>()
  let opSeq = 0
  /** 同一时刻只允许一次托盘创建在途：并发 apply(true) 复用同一次，绝不并行 new 出第二颗图标 */
  let inflight: { gen: number; promise: Promise<BackgroundResidentApplyResult> } | null = null

  const actions: ResidentTrayActions = {
    show: () => deps.show(),
    quit: () => deps.quit(),
  }

  const alive = (): ResidentWindow[] => deps.windows().filter((w) => !w.isDestroyed())
  const trayUsable = (): boolean => tray !== null && !trayGone(tray)

  const pruneHidden = (): void => {
    const byId = new Map(alive().map((w) => [w.id, w] as const))
    for (const id of hidden) {
      const w = byId.get(id)
      // 外部入口（老板键）把驻留隐藏窗重新显示后，这里不再把它算作隐藏
      if (!w || w.isVisible()) hidden.delete(id)
    }
  }

  const destroyTray = (): void => {
    const current = tray
    tray = null
    if (!current || trayGone(current)) return
    try {
      current.destroy()
    } catch {
      // 托盘已随系统退出销毁时没有补救；不把异常抛到退出流程
    }
  }

  const restoreHidden = (): boolean => {
    pruneHidden()
    const byId = new Map(alive().map((w) => [w.id, w] as const))
    const targets: ResidentWindow[] = []
    for (const id of hidden) {
      const w = byId.get(id)
      if (w) targets.push(w)
    }
    hidden.clear()
    if (targets.length === 0) return false
    for (const w of targets) {
      if (w.isMinimized()) w.restore()
      w.show()
    }
    targets[targets.length - 1]!.focus()
    return true
  }

  const apply = (raw: unknown): Promise<BackgroundResidentApplyResult> => {
    if (typeof raw !== 'boolean') return Promise.resolve({ ok: false, reason: 'bad-args' })
    if (!raw) {
      desired = false
      opSeq += 1
      // 先叫回被隐藏的窗口再收托盘：任何时刻都不存在「无托盘 + 隐藏窗口」
      restoreHidden()
      destroyTray()
      enabled = false
      return Promise.resolve({ ok: true, enabled: false })
    }
    if (enabled && trayUsable()) return Promise.resolve({ ok: true, enabled: true })
    if (inflight && desired) return inflight.promise

    desired = true
    const gen = ++opSeq
    const previous = inflight
    const run = async (): Promise<BackgroundResidentApplyResult> => {
      if (previous) {
        try {
          await previous.promise
        } catch {
          // 旧创建失败不影响本次重试
        }
      }
      if (gen !== opSeq) return { ok: true, enabled }
      if (enabled && trayUsable()) return { ok: true, enabled: true }
      if (tray) destroyTray()
      enabled = false

      let created: ResidentTray | null = null
      try {
        created = await deps.createTray(actions)
      } catch {
        created = null
      }
      if (gen !== opSeq) {
        // 被更新的停用/dispose 取代：新托盘当场销毁，不让图标与状态分叉
        if (created && !trayGone(created)) {
          try {
            created.destroy()
          } catch {
            // 竞态下已失败的托盘无需再补救
          }
        }
        return { ok: true, enabled }
      }
      if (!created || trayGone(created)) {
        if (created && !trayGone(created)) {
          try {
            created.destroy()
          } catch {
            // 同上
          }
        }
        tray = null
        enabled = false
        return { ok: false, reason: 'unavailable' }
      }
      tray = created
      enabled = true
      return { ok: true, enabled: true }
    }
    const promise = run()
    inflight = { gen, promise }
    const clear = (): void => {
      if (inflight?.promise === promise) inflight = null
    }
    promise.then(clear, clear)
    return promise
  }

  const hideOnLastWindowClose = (win: ResidentWindow): boolean => {
    if (!enabled || !trayUsable() || win.isDestroyed()) return false
    const live = alive()
    if (live.length !== 1 || live[0]!.id !== win.id) return false
    // 最小化窗口在 Windows 上 isVisible() 为 false，但仍是可恢复的活窗；
    // 只有既不可见又未最小化的窗不接管，避免把它变成关不掉的隐藏窗
    if (!win.isVisible() && !win.isMinimized()) return false
    try {
      win.hide()
    } catch {
      return false
    }
    hidden.add(win.id)
    return true
  }

  const state = (): BackgroundResidentState => {
    pruneHidden()
    return { enabled, tray: trayUsable(), hidden: [...hidden] }
  }

  const dispose = (): void => {
    opSeq += 1
    desired = false
    enabled = false
    hidden.clear()
    destroyTray()
  }

  return {
    apply,
    hideOnLastWindowClose,
    restoreHidden,
    state,
    show: actions.show,
    quit: actions.quit,
    dispose,
  }
}
