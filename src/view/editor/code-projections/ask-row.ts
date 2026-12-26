/**
 * 块上的「让 AI 写」：一行输入框，说需求、等结果、听回话。
 *
 * 写成功后由宿主改源码，这一行收起；没成就把原因留在这里，输入框里的话不清掉，改两个字就能再试。
 */
import { t } from '../../../core/infra/msg.ts'
import { EDIT_ISLAND_ATTR } from '../edit-island.ts'

export type AskOutcome = { ok: true } | { ok: false; text: string }

export interface AskRow {
  readonly el: HTMLElement
  /** 露出来，不抢焦点 */
  show(): void
  open(): void
  close(): void
  /** 直接开跑，不等用户输入（「让 AI 改」） */
  start(need: string): void
  dispose(): void
}

/** 插入命令要求「一落块就说需求」：块可能还没挂上，先记着 */
const waiting = new Set<string>()
const mounted = new Map<string, AskRow>()

export function openAskRow(blockId: string): void {
  const row = mounted.get(blockId)
  if (row) row.open()
  else waiting.add(blockId)
}

export function createAskRow(
  blockId: string,
  opts: { placeholder: string; note: string; run: (need: string, progress: (text: string) => void) => Promise<AskOutcome>; toggled: () => void },
): AskRow {
  const el = document.createElement('div')
  el.className = 'blk-ask'
  el.hidden = true
  el.setAttribute(EDIT_ISLAND_ATTR, '1')
  el.contentEditable = 'false'
  for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend', 'paste', 'copy', 'cut'] as const)
    el.addEventListener(type, (e) => e.stopPropagation())

  const form = document.createElement('form')
  form.className = 'blk-ask-form'
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'ui-field blk-ask-input'
  input.placeholder = opts.placeholder
  input.setAttribute('aria-label', opts.placeholder)
  const go = document.createElement('button')
  go.type = 'submit'
  go.className = 'ui-btn blk-ask-go'
  const status = document.createElement('div')
  status.className = 'blk-ask-status'
  status.setAttribute('role', 'status')
  form.append(input, go)
  el.append(form, status)

  /** 正在跑的那一趟；取消只是不再理它，回来也不写 */
  let live = 0
  let turn = 0

  const paint = (text: string, bad = false): void => {
    el.toggleAttribute('data-busy', live !== 0)
    input.disabled = live !== 0
    go.textContent = t(live === 0 ? 'ui.ask.go' : 'ui.ask.stop')
    status.textContent = text
    status.toggleAttribute('data-bad', bad)
  }

  const start = (need: string): void => {
    const mine = ++turn
    live = mine
    paint(t('ui.ask.writing'))
    opts
      .run(need, (text) => {
        if (live === mine) paint(text)
      })
      .then(
        (r) => r,
        (e: unknown): AskOutcome => ({ ok: false, text: e instanceof Error ? e.message : String(e) }),
      )
      .then((r) => {
        if (live !== mine) return
        live = 0
        if (r.ok) row.close()
        else {
          paint(r.text, true)
          if (el.isConnected) input.focus()
        }
      })
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    if (live !== 0) {
      live = 0
      paint(opts.note)
      input.focus()
    } else if (input.value.trim() !== '') start(input.value.trim())
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && input.value === '') row.close()
  })

  const focus = (tries = 0): void => {
    if (el.isConnected && !el.hidden) input.focus()
    else if (tries < 10) requestAnimationFrame(() => focus(tries + 1))
  }

  const row: AskRow = {
    el,
    show() {
      if (!el.hidden) return
      el.hidden = false
      paint(opts.note)
      opts.toggled()
    },
    open() {
      row.show()
      focus()
    },
    close() {
      if (el.hidden) return
      live = 0
      input.value = ''
      el.hidden = true
      opts.toggled()
    },
    start(need) {
      el.hidden = false
      opts.toggled()
      start(need)
    },
    dispose() {
      live = 0
      if (mounted.get(blockId) === row) mounted.delete(blockId)
    },
  }
  mounted.set(blockId, row)
  // 宿主还没装配完，等它这一拍做完
  if (waiting.delete(blockId)) queueMicrotask(() => row.open())
  return row
}
