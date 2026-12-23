import { t, type MsgId } from '../../core/infra/msg.ts'

/** 设置页的一行：左边名字和说明，右边控件 */
export function settingRow(name: MsgId, control: HTMLElement, opts?: { desc?: MsgId; settings?: string; modifier?: string }): HTMLElement {
  const row = document.createElement('div')
  row.className = opts?.modifier ? `settings-row ${opts.modifier}` : 'settings-row'
  if (opts?.settings) row.dataset.settings = opts.settings
  const main = document.createElement('div')
  main.className = 'settings-row-main'
  const title = document.createElement('h2')
  title.className = 'settings-row-name'
  title.textContent = t(name)
  main.append(title)
  if (opts?.desc) {
    const desc = document.createElement('p')
    desc.className = 'settings-hint'
    desc.textContent = t(opts.desc)
    main.append(desc)
  }
  const ctrl = document.createElement('div')
  ctrl.className = 'settings-row-control'
  ctrl.append(control)
  row.append(main, ctrl)
  return row
}
