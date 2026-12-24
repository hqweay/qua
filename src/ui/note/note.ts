/**
 * **便签小窗的页面**：一格字、存到哪、置不置顶。
 *
 * 它是单独的一页，不装载库；字和颜色都由主进程递进来（颜色是应用窗口此刻的那套主题）。
 */
import '../../styles/note.css'
import type { PanelTheme } from '../../core/plugin/panel.ts'
import { createIcon } from '../../view/icons.ts'

export interface NoteDraft {
  text: string
  target: 'journal' | 'page'
  pinned: boolean
}

export interface NoteInit {
  draft: NoteDraft
  theme: PanelTheme | null
  labels: Record<'title' | 'pin' | 'close' | 'placeholder' | 'save' | 'journal' | 'page' | 'failed', string>
}

interface NoteBridge {
  init(): Promise<NoteInit | null>
  onTheme(cb: (theme: PanelTheme) => void): void
  draft(value: NoteDraft): void
  save(): Promise<boolean>
  close(): void
}

const bridge = (window as unknown as { quaNote: NoteBridge }).quaNote
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

function wear(theme: PanelTheme | null): void {
  if (!theme) return
  const { style } = document.documentElement
  style.colorScheme = theme.scheme
  for (const [k, v] of Object.entries(theme.tokens)) style.setProperty(k, v)
}

async function start(): Promise<void> {
  const init = await bridge.init()
  if (!init) return
  const { draft, labels } = init
  wear(init.theme)
  bridge.onTheme(wear)

  const text = el<HTMLTextAreaElement>('text')
  const target = el<HTMLButtonElement>('target')
  const pin = el<HTMLButtonElement>('pin')
  const close = el<HTMLButtonElement>('close')
  const state = el<HTMLOutputElement>('state')
  document.title = el('title').textContent = labels.title
  for (const [b, icon, label] of [[pin, 'pin', labels.pin], [close, 'x', labels.close]] as const) {
    b.append(createIcon(icon))
    b.title = label
    b.setAttribute('aria-label', label)
  }
  text.placeholder = labels.placeholder
  text.value = draft.text
  el('save').textContent = labels.save

  const paint = (): void => {
    target.textContent = labels[draft.target]
    pin.setAttribute('aria-pressed', String(draft.pinned))
  }
  const change = (next: Partial<NoteDraft>): void => {
    Object.assign(draft, next)
    state.textContent = ''
    paint()
    bridge.draft(draft)
  }
  let busy = false
  const save = async (): Promise<void> => {
    if (busy) return
    if (draft.text.trim() === '') return bridge.close()
    busy = true
    const ok = await bridge.save()
    busy = false
    if (!ok) state.textContent = labels.failed
  }

  text.addEventListener('input', () => change({ text: text.value }))
  target.addEventListener('click', () => {
    change({ target: draft.target === 'journal' ? 'page' : 'journal' })
    text.focus()
  })
  pin.addEventListener('click', () => {
    change({ pinned: !draft.pinned })
    text.focus()
  })
  el('save').addEventListener('click', () => void save())
  close.addEventListener('click', () => bridge.close())
  window.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Escape') bridge.close()
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void save()
    }
  })
  paint()
  text.focus()
  text.setSelectionRange(text.value.length, text.value.length)
}

void start()
