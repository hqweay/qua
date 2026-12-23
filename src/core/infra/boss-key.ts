/**
 * 老板键（全局一键隐藏／恢复窗口）的纯判据。
 *
 * 偏好里存的是渲染层事件键形（`mod+alt+b`，与 `bindings.ts` 的 `keyLabel` 同一套字形），
 * 主进程注册时换成 Electron 加速键。键位合法性与窗口切换计划都住这里——
 * 渲染层、主进程、单测共用同一份，避免两边对「合法键」或「恢复哪些窗口」各说各话。
 */
// 不用 mod+shift+b：Qua 在阅读面已把它绑给「在右槽打开当前书」（bindings.ts），
// 全局快捷键会把它从应用内抢走；mod+alt+b 在 Qua 键位表与常用系统键里都不占位。
export const DEFAULT_BOSS_KEY = 'mod+alt+b'

const MOD_ORDER = ['mod', 'ctrl', 'meta', 'alt', 'shift'] as const
const MOD_SET = new Set<string>(MOD_ORDER)
const PRIMARY_MODS = ['mod', 'ctrl', 'meta', 'alt'] as const
/** 这些组合归窗口/系统：全局截走会造出「按键失灵」的观感 */
const RESERVED = new Set(['mod+q', 'mod+w', 'mod+shift+w', 'mod+n', 'alt+f4'])

const NAMED_KEYS = new Set([
  'space',
  'tab',
  'enter',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'escape',
])

const NAMED_ACCEL: Record<string, string> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  escape: 'Escape',
}

/** Electron 加速键认得的标点（`+` 是分隔符，不收） */
const PUNCTUATION = new Set([..."`-=[]\\;',./"])

export type BossKeyIssue = 'modifier' | 'reserved' | 'unsupported'

type ParsedBossKey =
  | { ok: true; key: string; mods: string[]; base: string }
  | { ok: false; reason: BossKeyIssue }

function supportedBase(base: string): boolean {
  if (/^[a-z]$/.test(base) || /^[0-9]$/.test(base)) return true
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(base)) return true
  return NAMED_KEYS.has(base) || PUNCTUATION.has(base)
}

function parseBossKey(raw: unknown): ParsedBossKey {
  if (typeof raw !== 'string') return { ok: false, reason: 'unsupported' }
  const text = raw.trim().toLowerCase()
  if (text === '') return { ok: false, reason: 'modifier' }
  const parts = text.split('+').map((p) => p.trim())
  if (parts.some((p) => p === '')) return { ok: false, reason: 'unsupported' }
  const mods: string[] = []
  const bases: string[] = []
  for (const p of parts) {
    if (MOD_SET.has(p)) {
      if (mods.includes(p)) return { ok: false, reason: 'unsupported' }
      mods.push(p)
    } else {
      bases.push(p)
    }
  }
  if (bases.length > 1) return { ok: false, reason: 'unsupported' }
  const base = bases[0] ?? ''
  // 功能键不产生文字，可以单独当全局键；其余必须带修饰键，否则在别的软件里就打不出这个字了
  if (!/^f\d+$/.test(base) && !PRIMARY_MODS.some((m) => mods.includes(m))) return { ok: false, reason: 'modifier' }
  if (base === '') return { ok: false, reason: 'unsupported' }
  if (!supportedBase(base)) return { ok: false, reason: 'unsupported' }
  const orderedMods = MOD_ORDER.filter((m) => mods.includes(m))
  const key = [...orderedMods, base].join('+')
  if (RESERVED.has(key)) return { ok: false, reason: 'reserved' }
  return { ok: true, key, mods: orderedMods, base }
}

/** 校验并归一化一颗老板键；坏形给出原因，不悄悄回退 */
export function validateBossKey(raw: unknown): { ok: true; key: string } | { ok: false; reason: BossKeyIssue } {
  const p = parseBossKey(raw)
  return p.ok ? { ok: true, key: p.key } : { ok: false, reason: p.reason }
}

/** 设备偏好形状兜底：缺字段/坏形状回默认，不把非法值带进偏好 */
export function normalizeBossKey(raw: unknown, fallback = DEFAULT_BOSS_KEY): string {
  const p = parseBossKey(raw)
  return p.ok ? p.key : fallback
}

/** canonical 键形 → Electron `globalShortcut` 加速键；不合法返回 null */
export function bossKeyAccelerator(raw: unknown, platform: string): string | null {
  const p = parseBossKey(raw)
  if (!p.ok) return null
  const modifiers = p.mods.map((m) => {
    if (m === 'mod') return 'CommandOrControl'
    if (m === 'ctrl') return 'Control'
    if (m === 'meta') return platform === 'darwin' ? 'Command' : 'Super'
    if (m === 'alt') return 'Alt'
    return 'Shift'
  })
  const base = NAMED_ACCEL[p.base] ?? p.base.toUpperCase()
  return [...modifiers, base].join('+')
}

/** 主进程切换老板键时只依赖这几个窗口方法（BrowserWindow 结构上满足） */
export interface BossWindow {
  id: number
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  isFocused(): boolean
  hide(): void
  show(): void
  restore(): void
  focus(): void
}

/** 隐藏时记下的窗口 id 与当时的焦点窗口；仅隐藏当时可见的窗口，最小化的留给用户自己恢复 */
export interface BossHiddenState {
  ids: number[]
  focusId: number | null
}

export interface BossToggleResult {
  action: 'hide' | 'restore' | 'none'
  state: BossHiddenState | null
}

/**
 * 一次老板键切换的窗口计划：
 *   · 有隐藏快照 ⇒ 恢复快照里仍存活的窗口（之前最小化的不动），聚焦原焦点窗口；
 *   · 还有可见窗口 ⇒ 隐藏它们并记快照；
 *   · 全部最小化/不可见 ⇒ 视为「想把它叫出来」，恢复并聚焦最后开的窗口。
 *
 * 只调 `hide()` 不调 `setSkipTaskbar`：Windows 上隐藏窗口已经离开任务栏/Alt-Tab，
 * show() 即原样回来；再动 skipTaskbar 只会多一份要还原的状态。
 */
export function toggleBossWindows(
  windows: readonly BossWindow[],
  hidden: BossHiddenState | null,
): BossToggleResult {
  const alive = windows.filter((w) => !w.isDestroyed())
  if (hidden) {
    const byId = new Map(alive.map((w) => [w.id, w]))
    const restored = hidden.ids
      .map((id) => byId.get(id))
      .filter((w): w is BossWindow => w !== undefined)
    if (restored.length === 0) return { action: 'none', state: null }
    for (const w of restored) {
      if (w.isMinimized()) w.restore()
      w.show()
    }
    const focused = hidden.focusId !== null ? byId.get(hidden.focusId) : undefined
    const target = focused && restored.includes(focused) ? focused : restored[restored.length - 1]!
    target.focus()
    return { action: 'restore', state: null }
  }

  const visible = alive.filter((w) => w.isVisible() && !w.isMinimized())
  if (visible.length > 0) {
    const focusId = visible.find((w) => w.isFocused())?.id ?? null
    for (const w of visible) w.hide()
    return { action: 'hide', state: { ids: visible.map((w) => w.id), focusId } }
  }

  if (alive.length === 0) return { action: 'none', state: null }
  for (const w of alive) {
    if (w.isMinimized()) w.restore()
    w.show()
  }
  alive[alive.length - 1]!.focus()
  return { action: 'restore', state: null }
}
