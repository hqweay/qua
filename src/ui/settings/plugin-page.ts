/**
 * **设置 · 插件页**：装、启用、停用、卸载、改插件自己的设置项。
 *
 * 权限写在启用开关旁边、启用之前就看得到：这是用户唯一一次能决定「让不让它碰笔记」的地方。
 */
import { getLocale, t, type MsgId } from '../../core/infra/msg.ts'
import type { PluginAdminApi, PluginInstallResult, PluginItem, PluginRowItem, PluginSnapshot } from '../../core/plugin/api.ts'
import { pluginText, type PluginSetting } from '../../core/plugin/manifest.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'
import type { ThemePageDeps } from './theme-page.ts'
import '../../styles/settings-theme.css'

export interface PluginPageDeps {
  api: PluginAdminApi
  toast?: ThemePageDeps['toast']
  confirm?: ThemePageDeps['confirm']
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag)
  if (cls !== '') n.className = cls
  if (text !== '') n.textContent = text
  return n
}

export class PluginPage {
  readonly root = el('div', 'plugin-page')
  private readonly deps: PluginPageDeps
  private readonly unsub: () => void
  /** 展开着设置项的那一个 */
  private open = ''
  /** 展开着日志的那一个 */
  private openLogs = ''

  constructor(deps: PluginPageDeps) {
    this.deps = deps
    this.unsub = deps.api.subscribe(() => {
      // 正在填设置项时不重画：会把光标冲掉
      if (!this.root.contains(document.activeElement) || !(document.activeElement instanceof HTMLInputElement) || document.activeElement.type === 'checkbox') this.render()
    })
    this.render()
  }

  dispose(): void {
    this.unsub()
  }

  private button(label: MsgId, icon: IconName | null, key: string, run: () => void): HTMLButtonElement {
    const b = el('button', 'ui-btn')
    b.type = 'button'
    b.dataset[key] = ''
    if (icon) renderIcon(b.appendChild(el('span', 'theme-btn-icon')), `lucide:${icon}`, icon, 'sm')
    b.append(t(label))
    b.addEventListener('click', run)
    return b
  }

  private render(): void {
    const { api } = this.deps
    const snap = api.snapshot()
    const bar = el('div', 'theme-bar')
    const file = el('input')
    file.type = 'file'
    file.accept = '.zip'
    file.hidden = true
    file.dataset.pluginFile = ''
    file.addEventListener('change', () => {
      const f = file.files?.[0]
      file.value = ''
      if (f) void f.arrayBuffer().then((b) => this.install(new Uint8Array(b)))
    })
    bar.append(
      this.button('ui.plugin.install', 'download', 'pluginInstall', () => file.click()),
      this.button('ui.plugin.new', 'plus', 'pluginNew', () => {
        void api.create().then((r) => this.report(r, r.ok ? t('ui.plugin.created', { id: r.id }) : ''))
      }),
      this.button('ui.plugin.folder', 'folder-open', 'pluginFolder', () => {
        void api.reveal().then((ok) => {
          if (!ok) this.deps.toast?.(t('ui.plugin.folderFailed'), 'warn')
        })
      }),
      this.button('ui.plugin.reload', 'refresh-cw', 'pluginReload', () => void api.reload().then(() => this.render())),
      file,
    )
    const list = el('div', 'plugin-list')
    for (const p of snap.plugins) list.append(this.row(p))
    for (const b of snap.broken) {
      const row = el('div', 'plugin-row')
      row.dataset.pluginBroken = b.key
      const main = el('div', 'plugin-main')
      const why = el('p', 'settings-hint', b.issues.map((i) => t(`ui.plugin.issue.${i}`)).join('；'))
      why.dataset.bad = '1'
      main.append(el('span', 'settings-name', b.name), why)
      row.append(this.icon('lucide:triangle-alert'), main, this.button('ui.plugin.uninstall', null, 'pluginRemove', () => this.remove(b.key, b.name)))
      list.append(row)
    }
    if (!snap.loading && snap.plugins.length === 0 && snap.broken.length === 0) {
      list.append(el('p', 'settings-hint', t('ui.plugin.empty')))
    }
    const rows = api.rows()
    const surfaces = rows.length > 0 ? this.surfaceRows(rows, snap) : null
    this.root.replaceChildren(bar, list, ...(surfaces ? [surfaces] : []))
  }

  private surfaceRows(rows: readonly PluginRowItem[], snap: PluginSnapshot): HTMLElement {
    const box = el('section', 'plugin-rows')
    box.dataset.pluginRows = ''
    box.append(el('h3', 'plugin-rows-title', t('ui.plugin.rowsTitle')), el('p', 'settings-hint', t('ui.plugin.rowsHint')))
    const names = new Map(snap.plugins.map((p) => [p.key, pluginText(p.manifest.name, getLocale())]))
    for (const kind of ['slash', 'menu'] as const) {
      const list = rows.filter((r) => r.kind === kind)
      if (list.length === 0) continue
      const surface = el('div', 'plugin-rows-surface')
      surface.dataset.pluginRowSurface = kind
      surface.append(el('h4', 'plugin-rows-kind', t(kind === 'slash' ? 'ui.plugin.rows.slash' : 'ui.plugin.rows.menu')))
      const listEl = el('div', 'plugin-rows-list')
      list.forEach((r, i) => {
        const sameGroup = (j: number): boolean => j >= 0 && j < list.length && list[j]!.group === r.group
        const item = el('div', 'plugin-row-item')
        item.dataset.pluginRow = r.id
        item.dataset.pluginRowKind = r.kind
        const label = el('label', 'settings-toggle plugin-row-show')
        const checkbox = el('input')
        checkbox.type = 'checkbox'
        checkbox.checked = !r.hidden
        checkbox.dataset.pluginRowVisible = ''
        checkbox.setAttribute('aria-label', t('ui.plugin.rowShow', { title: r.title }))
        checkbox.addEventListener('change', () => this.deps.api.setRowHidden(r.kind, r.id, !checkbox.checked))
        label.append(checkbox, el('span', 'plugin-row-name ui-ellipsis', r.title), el('span', 'settings-hint ui-ellipsis', names.get(r.plugin) ?? r.plugin))
        const tools = el('div', 'plugin-row-tools')
        tools.append(
          this.rowMoveButton('chevron-up', t('ui.plugin.rowUp', { title: r.title }), 'up', !sameGroup(i - 1), () => this.deps.api.moveRow(r.kind, r.id, -1)),
          this.rowMoveButton('chevron-down', t('ui.plugin.rowDown', { title: r.title }), 'down', !sameGroup(i + 1), () => this.deps.api.moveRow(r.kind, r.id, 1)),
        )
        item.append(label, tools)
        listEl.append(item)
      })
      surface.append(listEl)
      box.append(surface)
    }
    return box
  }

  private rowMoveButton(icon: IconName, label: string, dir: 'up' | 'down', disabled: boolean, run: () => void): HTMLButtonElement {
    const b = el('button', 'plugin-row-move')
    b.type = 'button'
    b.dataset[dir === 'up' ? 'pluginRowUp' : 'pluginRowDown'] = ''
    b.dataset.tip = label
    b.setAttribute('aria-label', label)
    b.disabled = disabled
    renderIcon(b, `lucide:${icon}`, icon, 'sm')
    b.addEventListener('click', run)
    return b
  }

  private icon(ref: string): HTMLElement {
    const i = el('span', 'plugin-icon')
    renderIcon(i, ref, 'puzzle', 'md')
    return i
  }

  private row(p: PluginItem): HTMLElement {
    const m = p.manifest
    const name = pluginText(m.name, getLocale())
    const row = el('div', 'plugin-row')
    row.dataset.pluginKey = p.key
    row.dataset.state = p.state
    const main = el('div', 'plugin-main')
    const title = el('div', 'plugin-title')
    title.append(el('span', 'settings-name', name), el('span', 'settings-hint', [m.version, m.author ?? ''].filter(Boolean).join(' · ')))
    main.append(title)
    if (m.description) main.append(el('p', 'settings-hint', pluginText(m.description, getLocale())))
    main.append(el('p', 'settings-hint plugin-can', this.can(p)))
    if (p.dev && p.runs) main.append(el('p', 'settings-hint', t('ui.plugin.dev')))
    if (p.state === 'changed') main.append(this.bad(t('ui.plugin.changed')))
    if (p.state === 'error') main.append(this.bad(t('ui.plugin.failed', { reason: p.error ?? '' })))

    const side = el('div', 'plugin-side')
    if (m.settings.length > 0) {
      side.append(this.button('ui.plugin.settings', null, 'pluginSettings', () => {
        this.open = this.open === p.key ? '' : p.key
        this.render()
      }))
    }
    if (p.runs) {
      side.append(this.button('ui.plugin.logs', null, 'pluginLogs', () => {
        this.openLogs = this.openLogs === p.key ? '' : p.key
        this.render()
      }))
    }
    side.append(this.button('ui.plugin.uninstall', null, 'pluginRemove', () => this.remove(p.key, name)))
    if (p.state === 'changed') side.append(this.button('ui.plugin.confirmChange', null, 'pluginConfirm', () => this.deps.api.setEnabled(p.key, true)))
    const toggle = el('label', 'settings-toggle')
    const box = el('input')
    box.type = 'checkbox'
    box.dataset.pluginToggle = ''
    box.checked = p.state === 'on' || p.state === 'starting' || p.state === 'error'
    box.setAttribute('aria-label', t('ui.plugin.enable', { name }))
    box.addEventListener('change', () => this.deps.api.setEnabled(p.key, box.checked))
    toggle.append(box)
    if (p.runs) side.append(toggle)
    row.append(this.icon(m.icon), main, side)
    if (this.open === p.key && m.settings.length > 0) {
      const form = el('div', 'plugin-settings')
      for (const s of m.settings) form.append(this.setting(p, s))
      row.append(form)
    }
    if (this.openLogs === p.key) row.append(this.logs(p))
    return row
  }

  private logs(p: PluginItem): HTMLElement {
    const wrap = el('div', 'plugin-logs')
    wrap.dataset.pluginLogs = p.key
    const list = this.deps.api.logs(p.key)
    if (list.length === 0) {
      wrap.append(el('p', 'settings-hint', t('ui.plugin.noLogs')))
      return wrap
    }
    for (const item of list) {
      const line = el('div', 'plugin-log-line', `[${item.source}] ${item.text}`)
      line.dataset.level = item.level
      wrap.append(line)
    }
    return wrap
  }

  private bad(text: string): HTMLElement {
    const e = el('p', 'settings-hint', text)
    e.dataset.bad = '1'
    return e
  }

  /** 一句话说清它碰得到什么 */
  private can(p: PluginItem): string {
    const { permissions, hosts } = p.manifest
    const parts: string[] = []
    if (p.manifest.themes.length > 0) parts.push(t('ui.plugin.can.themes', { n: p.manifest.themes.length }))
    if (permissions.includes('write')) parts.push(t(permissions.includes('read') ? 'ui.plugin.can.readWrite' : 'ui.plugin.can.write'))
    else if (permissions.includes('read')) parts.push(t('ui.plugin.can.read'))
    if (permissions.includes('network')) parts.push(t('ui.plugin.can.network', { hosts: hosts.map((h) => h.replace(/^https?:\/\//, '')).join('、') }))
    return parts.length === 0 ? t('ui.plugin.can.nothing') : parts.join('；')
  }

  private setting(p: PluginItem, s: PluginSetting): HTMLElement {
    const locale = getLocale()
    const value = p.settings[s.key]
    const set = (v: string | number | boolean): void => this.deps.api.setSetting(p.key, s.key, v)
    let input: HTMLInputElement | HTMLSelectElement
    if (s.type === 'select') {
      input = el('select', 'ui-field')
      for (const o of s.options) input.append(Object.assign(el('option', '', pluginText(o.label, locale)), { value: o.value }))
      input.value = String(value)
      input.addEventListener('change', () => set(input.value))
    } else {
      const field = el('input', s.type === 'toggle' ? '' : 'ui-field')
      input = field
      field.type = s.type === 'toggle' ? 'checkbox' : s.type
      if (s.type === 'toggle') {
        field.checked = value === true
        field.addEventListener('change', () => set(field.checked))
      } else {
        field.value = String(value)
        field.addEventListener('change', () => {
          if (s.type === 'text') set(field.value)
          else if (Number.isFinite(field.valueAsNumber)) set(field.valueAsNumber)
          else field.value = String(this.deps.api.snapshot().plugins.find((x) => x.key === p.key)?.settings[s.key] ?? s.default)
        })
      }
    }
    input.dataset.pluginSetting = s.key
    const row = el('label', 'plugin-setting settings-toggle')
    const text = el('span', 'plugin-setting-name', pluginText(s.title, locale))
    if (s.hint) text.append(el('span', 'settings-hint', pluginText(s.hint, locale)))
    row.append(text, input)
    return row
  }

  private async install(zip: Uint8Array, replace = false): Promise<void> {
    const r = await this.deps.api.install(zip, replace)
    if (!r.ok && r.reason === 'exists' && this.deps.confirm) {
      this.deps.confirm({
        title: t('ui.plugin.replaceTitle'),
        body: t('ui.plugin.replaceBody'),
        confirmLabel: t('ui.plugin.replace'),
        onConfirm: () => void this.install(zip, true),
      })
      return
    }
    this.report(r)
  }

  private report(r: PluginInstallResult, done = t('ui.plugin.installed')): void {
    const added = r.ok ? this.deps.api.snapshot().plugins.find((p) => p.key === r.id) : undefined
    if (added?.runs && added.state !== 'on' && added.state !== 'starting' && this.deps.confirm) {
      // 装它多半就是要用：权限在这里说清，点一下就开，不用再回列表里找开关
      this.deps.confirm({
        title: t('ui.plugin.openNow', { name: pluginText(added.manifest.name, getLocale()) }),
        body: this.can(added),
        confirmLabel: t('ui.plugin.turnOn'),
        onConfirm: () => this.deps.api.setEnabled(added.key, true),
      })
    } else if (r.ok) this.deps.toast?.(done, 'ok')
    else this.deps.toast?.(t('ui.plugin.installFailed', { reason: this.why(r.reason) }), 'warn')
    this.render()
  }

  private why(reason: string): string {
    const known: Record<string, MsgId> = {
      exists: 'ui.plugin.why.exists',
      zip: 'ui.plugin.why.zip',
      files: 'ui.plugin.why.files',
      'too-large': 'ui.plugin.why.tooLarge',
      io: 'ui.plugin.why.io',
      'manifest-missing': 'ui.plugin.issue.manifest-missing',
      'manifest-json': 'ui.plugin.issue.manifest-json',
      id: 'ui.plugin.issue.id',
      name: 'ui.plugin.issue.name',
      version: 'ui.plugin.issue.version',
      api: 'ui.plugin.issue.api',
      permissions: 'ui.plugin.issue.permissions',
      hosts: 'ui.plugin.issue.hosts',
      panels: 'ui.plugin.issue.panels',
      settings: 'ui.plugin.issue.settings',
      themes: 'ui.plugin.issue.themes',
    }
    return t(known[reason] ?? 'ui.plugin.why.io')
  }

  private remove(key: string, name: string): void {
    const run = (): void => void this.deps.api.uninstall(key).then((ok) => {
      if (!ok) this.deps.toast?.(t('ui.plugin.uninstallFailed'), 'warn')
      this.render()
    })
    if (!this.deps.confirm) return run()
    this.deps.confirm({
      title: t('ui.plugin.removeTitle', { name }),
      body: t('ui.plugin.removeBody'),
      confirmLabel: t('ui.plugin.uninstall'),
      danger: true,
      onConfirm: run,
    })
  }
}
