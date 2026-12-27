/**
 * 查询上方的一排筛选控件：SQL 里写了哪些 `:名字`，这里就有哪些。
 *
 * 填的值只在这一屏有效，不写进笔记；点「存为默认」才写回源码开头的注释。
 */
import { t } from '../../../core/infra/msg.ts'
import { sqlControlsOf, sqlValueOf, type SqlControl, type SqlField } from '../../../core/query/sql-controls.ts'
import type { SqlSource } from '../../../core/query/sql-source.ts'
import type { SqlValues } from '../../../core/query/sql.ts'
import { EDIT_ISLAND_ATTR } from '../edit-island.ts'
import { createIcon } from '../../icons.ts'

/** 停手这么久才查：连着打字不必每个字跑一次 */
const TYPING_MS = 300

export interface SqlPick {
  control: SqlControl
  current: string
  anchor: HTMLElement
  onPick: (value: string) => void
}

export interface SqlFilters {
  readonly el: HTMLElement
  update(source: SqlSource): void
  values(): SqlValues
  dispose(): void
}

export function createSqlFilters(opts: {
  fieldOf: (name: string) => SqlField | null
  pick: (p: SqlPick) => void
  changed: () => void
  onSave?: (values: ReadonlyMap<string, string>) => void
}): SqlFilters {
  const el = document.createElement('div')
  el.className = 'blk-sql-filters'
  el.hidden = true
  // 这一排里的字归输入框，不能被外面的正文编辑器当成在打正文
  el.setAttribute(EDIT_ISLAND_ATTR, '1')
  el.contentEditable = 'false'
  for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend', 'paste', 'copy', 'cut'] as const)
    el.addEventListener(type, (e) => e.stopPropagation())

  const row = document.createElement('div')
  row.className = 'blk-sql-filter-row'
  const save = action(t('ui.sql.saveDefaults'), () => opts.onSave?.(current))
  const reset = action(t('ui.sql.resetFilters'), () => {
    current = new Map(defaults)
    paint()
    opts.changed()
  })
  el.append(row, save, reset)

  let controls: readonly SqlControl[] = []
  let defaults: ReadonlyMap<string, string> = new Map()
  let current = new Map<string, string>()
  let shape = ''
  let typing: number | null = null
  const repaint = new Map<string, () => void>()

  function action(text: string, act: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'blk-sql-filter-act'
    b.textContent = text
    b.addEventListener('click', act)
    return b
  }

  const valueOf = (name: string): string => current.get(name) ?? ''
  const settle = (): void => {
    if (typing !== null) window.clearTimeout(typing)
    typing = null
  }
  const set = (name: string, value: string): void => {
    settle()
    if (valueOf(name) === value) return
    if (value === '') current.delete(name)
    else current.set(name, value)
    paint()
    opts.changed()
  }

  const paint = (): void => {
    for (const f of repaint.values()) f()
    const same = controls.every((c) => valueOf(c.name) === (defaults.get(c.name) ?? ''))
    save.hidden = same || !opts.onSave
    reset.hidden = same
  }

  const picker = (control: SqlControl): HTMLElement => {
    const box = document.createElement('span')
    box.className = 'blk-sql-pick'
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'blk-sql-pick-value'
    open.setAttribute('aria-haspopup', control.input === 'date' ? 'dialog' : 'menu')
    const text = document.createElement('span')
    text.className = 'ui-ellipsis'
    const arrow = createIcon('chevron-down')
    open.append(text, arrow)
    open.addEventListener('click', () =>
      opts.pick({ control, current: valueOf(control.name), anchor: open, onPick: (v) => set(control.name, v) }),
    )
    const clear = document.createElement('button')
    clear.type = 'button'
    clear.className = 'blk-sql-pick-clear'
    clear.setAttribute('aria-label', t('ui.sql.clearFilter', { name: control.name }))
    clear.append(createIcon('x'))
    clear.addEventListener('click', () => {
      set(control.name, '')
      open.focus()
    })
    box.append(open, clear)
    repaint.set(control.name, () => {
      const value = valueOf(control.name)
      const label = opts.fieldOf(control.name)?.options.find((o) => String(o.value) === value)?.label ?? value
      text.textContent = value === '' ? t('ui.sql.any') : label
      open.setAttribute('aria-label', `${control.name}: ${text.textContent}`)
      box.toggleAttribute('data-set', value !== '')
      clear.hidden = value === ''
      arrow.toggleAttribute('hidden', value !== '')
    })
    return box
  }

  const field = (control: SqlControl): HTMLElement => {
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'ui-field blk-sql-input'
    input.spellcheck = false
    input.setAttribute('aria-label', control.name)
    input.placeholder = t('ui.sql.any')
    if (control.input === 'number') {
      input.inputMode = 'decimal'
      input.dataset.num = '1'
    }
    const later = (): void => {
      settle()
      typing = window.setTimeout(() => set(control.name, input.value.trim()), TYPING_MS)
    }
    input.addEventListener('input', (e) => {
      if (!(e as InputEvent).isComposing) later()
    })
    input.addEventListener('compositionend', later)
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Enter') set(control.name, input.value.trim())
      if (e.key === 'Escape') input.blur()
    })
    input.addEventListener('blur', () => set(control.name, input.value.trim()))
    repaint.set(control.name, () => {
      // 正在打的字不动它：防抖回来时用户可能又多打了几个
      if (document.activeElement !== input) input.value = valueOf(control.name)
    })
    return input
  }

  return {
    el,
    update(source) {
      controls = sqlControlsOf(source.sql, opts.fieldOf)
      const before = defaults
      defaults = source.defaults
      const next = new Map<string, string>()
      for (const { name } of controls) {
        const was = before.get(name) ?? ''
        const now = defaults.get(name) ?? ''
        // 默认值改了就跟着默认值；没改，用户这一屏填的留着
        const value = shape !== '' && was === now ? valueOf(name) : now
        if (value !== '') next.set(name, value)
      }
      current = next
      el.hidden = controls.length === 0
      const nextShape = JSON.stringify(controls)
      if (nextShape !== shape) {
        shape = nextShape
        repaint.clear()
        row.replaceChildren(
          ...controls.map((c) => {
            const item = document.createElement('div')
            item.className = 'blk-sql-filter'
            const name = document.createElement('span')
            name.className = 'blk-sql-filter-name'
            name.textContent = c.name
            item.append(name, c.input === 'number' || c.input === 'text' ? field(c) : picker(c))
            return item
          }),
        )
      }
      paint()
    },
    values: () =>
      Object.fromEntries(controls.map((c) => [c.name, sqlValueOf(c, valueOf(c.name), opts.fieldOf(c.name)?.options ?? [])])),
    dispose: settle,
  }
}
