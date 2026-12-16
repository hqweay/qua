/**
 * 老板键的主进程装配：注册/换键/注销 `globalShortcut`，触发时按纯计划隐藏或恢复窗口。
 *
 * Electron 本体由调用方注入（`globalShortcut` 与 `BrowserWindow.getAllWindows`），
 * 所以这里没有运行时 Electron import——单测用假端口跑的是与真壳完全同一份控制器。
 */
import {
  bossKeyAccelerator,
  toggleBossWindows,
  validateBossKey,
  type BossHiddenState,
  type BossWindow,
} from '../src/core/infra/boss-key.ts'

export interface BossShortcutPort {
  register(accelerator: string, onTrigger: () => void): boolean
  unregister(accelerator: string): void
}

export interface BossKeyControllerDeps {
  shortcuts: BossShortcutPort
  windows: () => readonly BossWindow[]
  platform: string
}

export type BossKeyApplyResult =
  | { ok: true; accelerator: string }
  | { ok: false; reason: 'invalid' | 'unavailable' }

export interface BossKeyController {
  /** 换键：新键注册成功后才注销旧键，失败保留旧键 */
  apply: (raw: unknown) => BossKeyApplyResult
  /** 触发一次隐藏/恢复（全局快捷键回调与测试共用） */
  toggle: () => 'hide' | 'restore' | 'none'
  /** 从老板键隐藏态恢复（second-instance / activate 等外部入口用）；没藏过返回 false */
  revealHidden: () => boolean
  /** 退出或全部窗口关闭时调用：注销快捷键并丢弃快照 */
  unregister: () => void
}

export function createBossKeyController(deps: BossKeyControllerDeps): BossKeyController {
  let active: string | null = null
  let hidden: BossHiddenState | null = null

  function toggle(): 'hide' | 'restore' | 'none' {
    const result = toggleBossWindows(deps.windows(), hidden)
    hidden = result.state
    return result.action
  }

  const onTrigger = (): void => {
    toggle()
  }

  const apply = (raw: unknown): BossKeyApplyResult => {
    const valid = validateBossKey(raw)
    if (!valid.ok) return { ok: false, reason: 'invalid' }
    const accelerator = bossKeyAccelerator(valid.key, deps.platform)
    if (accelerator === null) return { ok: false, reason: 'invalid' }
    if (accelerator === active) return { ok: true, accelerator }
    let registered = false
    try {
      registered = deps.shortcuts.register(accelerator, onTrigger)
    } catch {
      registered = false
    }
    if (!registered) return { ok: false, reason: 'unavailable' }
    if (active !== null) {
      try {
        deps.shortcuts.unregister(active)
      } catch {
        // 旧键取消失败不挡住新键；退出时主进程还会再清一次
      }
    }
    active = accelerator
    return { ok: true, accelerator }
  }

  const revealHidden = (): boolean => {
    if (hidden === null) return false
    return toggle() !== 'none'
  }

  const unregister = (): void => {
    if (active !== null) {
      try {
        deps.shortcuts.unregister(active)
      } catch {
        // 退出阶段没有更好的补救；不把异常抛到 before-quit
      }
    }
    active = null
    hidden = null
  }

  return { apply, toggle, revealHidden, unregister }
}
