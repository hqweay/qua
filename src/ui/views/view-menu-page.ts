/**
 * **视图菜单的第二级页面**：在同一个 popover 里画一组行（菜单行的压缩形）。
 *
 * 与 `layers` 的菜单行同一套字段分工：图标＝哪一类、决定名、短值 `hint`、长解释 `tip`（ⓘ）、
 * 当前选择打勾、有下一层给箭头。宿主只换内容不换面，Esc 仍由浮层统一收。
 */
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { sectionInfo } from '../../view/info.ts'
import { groupTitle } from '../overlay/group-titles.ts'
import type { Row } from '../overlay/layers.ts'

export interface ViewMenuPageOpts {
  title: string
  rows: readonly Row[]
  onPick: (row: Row) => void
  focus?: string
  onBack?: () => void
}

export function renderViewMenuPage(host: HTMLElement, o: ViewMenuPageOpts): void {
  host.classList.add('viewmenu')
  const head = document.createElement('div')
  head.className = 'viewmenu-head'
  const back = document.createElement('button')
  back.type = 'button'
  back.className = 'viewmenu-back ui-bare'
  back.dataset.tip = t('ui.view.menu.back')
  back.setAttribute('aria-label', t('ui.view.menu.back'))
  const backIco = document.createElement('span')
  backIco.className = 'viewmenu-back-ico'
  renderIcon(backIco, 'lucide:chevron-left', 'chevron-left', 'sm')
  const title = document.createElement('span')
  title.className = 'viewmenu-title ui-ellipsis'
  title.textContent = o.title
  back.append(backIco, title)
  if (o.onBack) back.addEventListener('click', o.onBack)
  head.appendChild(back)

  const body = document.createElement('div')
  body.className = 'viewmenu-body'
  let lastGroup = ''
  for (const row of o.rows) {
    const g = groupTitle(row.group)
    if (g && g !== lastGroup) {
      lastGroup = g
      const h = document.createElement('div')
      h.className = 'viewgrid-group'
      h.textContent = g
      body.appendChild(h)
    }
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'viewgrid-row viewmenu-row ui-bare'
    b.dataset.viewOpt = row.id
    if (row.selected) {
      b.dataset.selected = '1'
      b.setAttribute('aria-current', 'true')
    }
    if (row.disabled) b.disabled = true
    if (row.danger) b.dataset.danger = '1'
    const ico = document.createElement('span')
    ico.className = 'viewgrid-ico'
    if (row.icon) renderIcon(ico, row.icon, 'circle-help', 'sm')
    const label = document.createElement('span')
    label.className = 'ui-ellipsis viewmenu-label'
    label.textContent = row.label
    b.append(ico, label)
    if (row.tip) b.append(sectionInfo(row.tip))
    if (row.hint !== undefined && row.hint !== '') {
      const hint = document.createElement('span')
      hint.className = 'viewmenu-hint ui-ellipsis'
      hint.textContent = row.hint
      b.appendChild(hint)
    }
    if (row.keyHint) {
      const key = document.createElement('span')
      key.className = 'viewmenu-key'
      key.textContent = row.keyHint
      b.appendChild(key)
    }
    if ((row.children?.length ?? 0) > 0) {
      const chev = document.createElement('span')
      chev.className = 'viewmenu-chev'
      chev.textContent = '›'
      chev.setAttribute('aria-hidden', 'true')
      b.appendChild(chev)
    }
    b.addEventListener('click', () => {
      if (row.disabled) return
      o.onPick(row)
    })
    body.appendChild(b)
  }
  host.replaceChildren(...(o.onBack ? [head, body] : [body]))

  host.onkeydown = (e) => {
    const all = [...body.querySelectorAll<HTMLButtonElement>('.viewmenu-row:not([disabled])')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (all.length === 0) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      all[i < 0 ? (step > 0 ? 0 : all.length - 1) : (i + step + all.length) % all.length]?.focus()
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key === 'ArrowRight' && i >= 0 && all[i]?.querySelector('.viewmenu-chev')) {
      all[i]?.click()
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key === 'ArrowLeft' && o.onBack) {
      back.focus()
      e.preventDefault()
      e.stopPropagation()
    }
  }
  if (o.onBack || o.focus) {
    const wanted = o.focus ? body.querySelector<HTMLElement>(`[data-view-opt="${CSS.escape(o.focus)}"]:not([disabled])`) : null
    ;(wanted ?? body.querySelector<HTMLButtonElement>('.viewmenu-row:not([disabled])'))?.focus({ preventScroll: true })
  }
}
