/**
 * **快捷录入**：全局快捷键呼出的置顶小窗，渲染的是当前库真实块（落点与打开方式可配）。
 *
 * 小窗不是单独的一套输入面：它加载主页面（`?capture=1`）并挂到同一个库宿主上，
 * 块由渲染层经既有事务写入；壳只负责窗口、呼出键与置顶。关窗前让渲染层收尾
 * （flush 与空块回收），避免把空块留在日志里。
 */
import { app, BrowserWindow, globalShortcut, ipcMain, screen } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../src/core/infra/msg.ts'
import { createGlobalKey } from './boss-key.ts'

export interface QuickNoteDeps {
  /** 当前库 id（没有主窗时用上次打开的库） */
  libraryId: () => string | null
  /** 确保该库宿主已起：没有主窗也要能写 */
  ensureLibrary: (id: string) => Promise<boolean>
  /** 把这个窗口登记为某库的客户端（kernel attach / 库查询按 sender 路由） */
  bindWindow: (win: BrowserWindow, libraryId: string) => void
  /** 主 preload（与库窗口同一份，页面才拿得到 kernel 通道） */
  preload: string
  /** 装 `?capture=1` 页面 */
  load: (w: BrowserWindow, pinned: boolean) => void
}

const WIDTH = 520
const HEIGHT = 400
const CLOSE_WAIT_MS = 1500

export function installQuickNote(deps: QuickNoteDeps): { unregister: () => void } {
  const file = join(app.getPath('userData'), 'quick-note.json')
  let pinned = true
  let position: { x: number; y: number } | null = null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { pinned?: unknown; x?: unknown; y?: unknown }
    if (raw.pinned === false) pinned = false
    if (
      typeof raw.x === 'number' && Number.isFinite(raw.x) &&
      typeof raw.y === 'number' && Number.isFinite(raw.y)
    ) {
      position = { x: raw.x, y: raw.y }
    }
  } catch {
    // 没有配置就用默认（置顶）
  }
  const persist = (): void => {
    try {
      if (win && !win.isDestroyed()) {
        const bounds = win.getBounds()
        position = { x: bounds.x, y: bounds.y }
      }
      writeFileSync(file, JSON.stringify({ pinned, ...(position ? { x: position.x, y: position.y } : {}) }))
    } catch {
      // 置顶偏好写不进盘时本次会话仍生效
    }
  }

  let win: BrowserWindow | null = null
  let opening: Promise<void> | null = null
  let closing = false
  let closeTimer: NodeJS.Timeout | undefined
  let quitting = false
  let theme: unknown = null
  app.on('before-quit', () => {
    quitting = true
  })

  const open = (): Promise<void> => {
    if (win && !win.isDestroyed()) {
      win.show()
      win.focus()
      return Promise.resolve()
    }
    if (opening) return opening
    opening = (async () => {
      const libraryId = deps.libraryId()
      if (!libraryId) return
      if (!(await deps.ensureLibrary(libraryId))) return
      if (win && !win.isDestroyed()) return
      const cursorArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
      let x = cursorArea.x + cursorArea.width - WIDTH - 24
      let y = cursorArea.y + cursorArea.height - HEIGHT - 24
      if (position) {
        const saved = position
        const display = screen.getAllDisplays().find((d) => {
          const a = d.workArea
          const visibleW = Math.min(saved.x + WIDTH, a.x + a.width) - Math.max(saved.x, a.x)
          const visibleH = Math.min(saved.y + HEIGHT, a.y + a.height) - Math.max(saved.y, a.y)
          return visibleW >= 80 && visibleH >= 48
        })
        if (display) {
          const a = display.workArea
          x = Math.min(Math.max(saved.x, a.x), Math.max(a.x, a.x + a.width - WIDTH))
          y = Math.min(Math.max(saved.y, a.y), Math.max(a.y, a.y + a.height - HEIGHT))
        }
      }
      const w = new BrowserWindow({
        width: WIDTH,
        height: HEIGHT,
        x,
        y,
        minWidth: 380,
        minHeight: 280,
        frame: false,
        transparent: true,
        skipTaskbar: true,
        maximizable: false,
        fullscreenable: false,
        alwaysOnTop: pinned,
        show: false,
        title: t('note.title'),
        webPreferences: { preload: deps.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      win = w
      closing = false
      deps.bindWindow(w, libraryId)
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      w.webContents.on('will-navigate', (e) => e.preventDefault())
      w.once('ready-to-show', () => {
        if (w.isDestroyed()) return
        w.show()
        w.focus()
      })
      const showFallback = setTimeout(() => {
        if (!w.isDestroyed() && !w.isVisible()) {
          w.show()
          w.focus()
        }
      }, 2000)
      const trackPosition = (): void => {
        if (w.isDestroyed()) return
        const bounds = w.getBounds()
        position = { x: bounds.x, y: bounds.y }
      }
      w.on('move', trackPosition)
      w.on('close', (e) => {
        trackPosition()
        if (closing || quitting) return
        e.preventDefault()
        w.webContents.send('qua:quick-note/close-request')
        clearTimeout(closeTimer)
        closeTimer = setTimeout(() => {
          if (closing || w.isDestroyed()) return
          closing = true
          w.close()
        }, CLOSE_WAIT_MS)
      })
      w.on('closed', () => {
        clearTimeout(showFallback)
        clearTimeout(closeTimer)
        if (win === w) win = null
        persist()
      })
      deps.load(w, pinned)
      if (theme !== null) w.webContents.once('did-finish-load', () => w.webContents.send('qua:quick-note/theme', theme))
    })().finally(() => {
      opening = null
    })
    return opening
  }

  /** 没开就开；开着但在后面就提到前面；正在用就请求收尾关闭 */
  const toggle = (): void => {
    if (!win) void open()
    else if (win.isVisible() && win.isFocused()) win.close()
    else {
      win.show()
      win.focus()
    }
  }

  const fromNote = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
    win !== null && !win.isDestroyed() && e.sender.id === win.webContents.id

  ipcMain.on('qua:quick-note/close', (e) => {
    if (!fromNote(e) || !win) return
    clearTimeout(closeTimer)
    closing = true
    win.close()
  })
  ipcMain.on('qua:quick-note/pin', (e, raw: unknown) => {
    if (!fromNote(e) || typeof raw !== 'boolean') return
    pinned = raw
    win?.setAlwaysOnTop(pinned)
    persist()
  })
  ipcMain.on('qua:quick-note/open', () => {
    void open()
  })
  ipcMain.on('qua:quick-note/theme', (_e, next: unknown) => {
    theme = next
    if (win && !win.isDestroyed()) win.webContents.send('qua:quick-note/theme', next)
  })

  const key = createGlobalKey({ shortcuts: globalShortcut, platform: process.platform }, toggle)
  ipcMain.handle('qua:quick-note/set-key', (_e, raw: unknown) => key.apply(raw))
  return {
    unregister: () => {
      key.unregister()
      persist()
    },
  }
}
