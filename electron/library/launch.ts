export interface LaunchWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

export function focusMainWindowOrRetry(
  windows: readonly LaunchWindow[],
  bootReady: boolean,
  retryBoot: () => void,
): 'focused' | 'retrying' | 'not-ready' {
  const win = [...windows].reverse().find((candidate) => !candidate.isDestroyed())
  if (win) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return 'focused'
  }
  if (!bootReady) return 'not-ready'
  retryBoot()
  return 'retrying'
}
