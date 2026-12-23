/**
 * **便签**：全局快捷键呼出的置顶小窗，写完存进当前库。
 *
 * 为什么是单独的小窗而不是再开一个应用窗口：它要在别的软件前面立刻出现，
 * 而一个完整的编辑器窗口要装载整个库。小窗只收文字，落库交给已经开着的应用窗口
 * （写入口只有渲染层那一份），所以这里不认识块、也不碰数据库。
 *
 * 草稿住主进程，边写边落盘：小窗随时会被关掉、应用也可能崩，没存成功的字不能跟着丢。
 */
import { app, BrowserWindow, globalShortcut, ipcMain, screen } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../src/core/infra/msg.ts'
import type { PanelTheme } from '../src/core/plugin/panel.ts'
import type { NoteDraft, NoteInit } from '../src/ui/note/note.ts'
import { createGlobalKey } from './boss-key.ts'

export interface QuickNoteDeps {
  /** 应用窗口（装着某个库的那些），当前库的排最前 */
  appWindows: () => BrowserWindow[]
  preload: string
  /** 小窗页面（`note.html`）怎么装：开发走 vite，产品走包内文件 */
  load: (w: BrowserWindow) => void
}

const ACK_TIMEOUT = 8000

export function installQuickNote(deps: QuickNoteDeps): { unregister: () => void } {
  const file = join(app.getPath('userData'), 'quick-note.json')
  const draft: NoteDraft = { text: '', target: 'journal', pinned: true }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<NoteDraft>
    if (typeof raw.text === 'string') draft.text = raw.text
    if (raw.target === 'page') draft.target = 'page'
    if (raw.pinned === false) draft.pinned = false
  } catch {
    // 没有草稿文件就是空便签
  }
  let saving: NodeJS.Timeout | undefined
  const persist = (): void => {
    clearTimeout(saving)
    try {
      writeFileSync(file, JSON.stringify(draft))
    } catch {
      // 草稿写不进盘时内存里还有一份
    }
  }

  let win: BrowserWindow | null = null
  let theme: PanelTheme | null = null
  let seq = 0
  const waiting = new Map<number, (ok: boolean) => void>()

  const open = (): void => {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = 340
    const height = 300
    const w = new BrowserWindow({
      width,
      height,
      x: area.x + area.width - width - 24,
      y: area.y + area.height - height - 24,
      minWidth: 260,
      minHeight: 180,
      frame: false,
      skipTaskbar: true,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: draft.pinned,
      show: false,
      title: t('note.title'),
      webPreferences: { preload: deps.preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    win = w
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    w.once('ready-to-show', () => {
      w.show()
      w.focus()
    })
    w.on('closed', () => {
      if (win === w) win = null
      persist()
    })
    deps.load(w)
  }

  /** 没开就开；开着但在后面就提到前面；正在用就收起（草稿留着） */
  const toggle = (): void => {
    if (!win) open()
    else if (win.isVisible() && win.isFocused()) win.close()
    else {
      win.show()
      win.focus()
    }
  }

  const save = async (): Promise<boolean> => {
    const target = deps.appWindows()[0]
    if (!target) return false
    const id = ++seq
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ACK_TIMEOUT)
      waiting.set(id, (done) => {
        clearTimeout(timer)
        resolve(done)
      })
      target.webContents.send('qua:quick-note/add', { id, text: draft.text, target: draft.target })
    })
    waiting.delete(id)
    if (ok) draft.text = ''
    persist()
    return ok
  }

  const fromNote = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
    win !== null && e.sender.id === win.webContents.id
  ipcMain.on('qua:quick-note/theme', (_e, next: unknown) => {
    theme = next as PanelTheme
    win?.webContents.send('qua:quick-note/theme', theme)
  })
  ipcMain.handle('qua:quick-note/init', (e): NoteInit | null =>
    fromNote(e)
      ? {
          draft,
          theme,
          labels: {
            title: t('note.title'),
            pin: t('note.pin'),
            close: t('note.close'),
            placeholder: t('note.placeholder'),
            save: t('note.save'),
            journal: t('note.toJournal'),
            page: t('note.toPage'),
            failed: t('note.failed'),
          },
        }
      : null)
  ipcMain.on('qua:quick-note/draft', (e, raw: unknown) => {
    if (!fromNote(e) || typeof raw !== 'object' || raw === null) return
    const next = raw as Partial<NoteDraft>
    if (typeof next.text === 'string') draft.text = next.text
    if (next.target === 'journal' || next.target === 'page') draft.target = next.target
    if (typeof next.pinned === 'boolean') {
      draft.pinned = next.pinned
      win?.setAlwaysOnTop(next.pinned)
    }
    clearTimeout(saving)
    saving = setTimeout(persist, 400)
  })
  ipcMain.handle('qua:quick-note/save', async (e) => {
    if (!fromNote(e)) return false
    const ok = await save()
    if (ok) win?.close()
    return ok
  })
  ipcMain.on('qua:quick-note/close', (e) => {
    if (fromNote(e)) win?.close()
  })
  ipcMain.on('qua:quick-note/ack', (e, id: unknown, ok: unknown) => {
    if (typeof id === 'number' && deps.appWindows().some((w) => w.webContents.id === e.sender.id)) waiting.get(id)?.(ok === true)
  })
  ipcMain.on('qua:quick-note/open', () => {
    if (!win) open()
    else {
      win.show()
      win.focus()
    }
  })

  // 便签不能独自撑着应用不退出：最后一个应用窗口关了，它也收起
  app.on('browser-window-created', (_e, w) => {
    w.on('closed', () => {
      if (win && w !== win && deps.appWindows().length === 0) win.close()
    })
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
