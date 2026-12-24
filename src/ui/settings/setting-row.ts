import { t, type MsgId } from '../../core/infra/msg.ts'

/**
 * 设置页唯一的一行：标题 14/600 + 说明 13 灰 + 右侧控件（+ 可选「恢复默认」）。
 * 所有页共用这一种形状：根 class 恒为 `settings-row`，不再按行型加修饰类。
 */
export interface SettingRowOpts {
  title: MsgId
  desc?: MsgId
  control: HTMLElement
  /** 可选「恢复默认」钮（调用方造好元素并接好回调） */
  reset?: HTMLElement
  /** 自动化/测试钩子：data-settings */
  settings?: string
}

export function settingRow(o: SettingRowOpts): HTMLElement {
  const row = document.createElement('div')
  row.className = 'settings-row'
  if (o.settings) row.dataset.settings = o.settings
  const main = document.createElement('div')
  main.className = 'settings-row-main'
  const title = document.createElement('h2')
  title.className = 'settings-row-name'
  title.textContent = t(o.title)
  main.append(title)
  if (o.desc) {
    const desc = document.createElement('p')
    desc.className = 'settings-row-desc settings-hint'
    desc.textContent = t(o.desc)
    main.append(desc)
  }
  const ctrl = document.createElement('div')
  ctrl.className = 'settings-row-control'
  ctrl.append(o.control)
  if (o.reset) ctrl.append(o.reset)
  row.append(main, ctrl)
  return row
}

/**
 * 设置页的一组：组标题（h2.settings-sec-title）+ 圆角 12 卡片。
 * 行与行之间的柔和 1px 分隔线由 `.settings-row + .settings-row` 画，不在每行各写一遍。
 */
export interface SettingGroupOpts {
  title: MsgId
  /** 自动化/测试钩子：data-settings-group */
  name?: string
  /** 组标题旁的计数/附加信息（如快捷键命中数） */
  meta?: string
  /** 组标题右侧的动作按钮 */
  actions?: HTMLElement | readonly HTMLElement[]
}

export function settingGroup(o: SettingGroupOpts, rows: readonly HTMLElement[]): HTMLElement {
  const sec = document.createElement('section')
  sec.className = 'settings-group'
  if (o.name) sec.dataset.settingsGroup = o.name
  const head = document.createElement('div')
  head.className = 'settings-group-head'
  const title = document.createElement('h2')
  title.className = 'settings-sec-title'
  title.textContent = t(o.title)
  head.append(title)
  if (o.meta !== undefined) {
    const meta = document.createElement('span')
    meta.className = 'settings-group-meta'
    meta.textContent = o.meta
    head.append(meta)
  }
  if (o.actions) {
    const acts = document.createElement('div')
    acts.className = 'settings-group-actions'
    acts.append(...(Array.isArray(o.actions) ? o.actions : [o.actions]))
    head.append(acts)
  }
  const card = document.createElement('div')
  card.className = 'settings-card'
  card.append(...rows)
  sec.append(head, card)
  return sec
}
