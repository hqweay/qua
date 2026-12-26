/**
 * **设置 · 插件页**：装、启用、停用、卸载、改插件自己的设置项；发现 GitHub 上的插件。
 *
 * 权限写在启用开关旁边、启用之前就看得到：这是用户唯一一次能决定「让不让它碰笔记」的地方。
 * 市集只负责「找到、核对、取回字节」；安装仍走 zip 安装那条路（装 ≠ 启用，换包要再确认一次）。
 */
import { getLocale, t, type MsgId } from '../../core/infra/msg.ts'
import type {
  MarketPlanResult,
  MarketSearchState,
  MarketUpdate,
  MarketUpdateState,
  PluginAdminApi,
  PluginInstallPlan,
  PluginInstallResult,
  PluginItem,
  PluginRowItem,
  PluginSnapshot,
} from '../../core/plugin/api.ts'
import { pluginText, type PluginManifest, type PluginSetting } from '../../core/plugin/manifest.ts'
import type { MarketRepo, PermissionDiff } from '../../core/plugin/market.ts'
import { pluginIconRef } from '../../core/plugin/panel.ts'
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

const FAIL_IDS: Record<string, MsgId> = {
  exists: 'ui.plugin.why.exists',
  zip: 'ui.plugin.why.zip',
  files: 'ui.plugin.why.files',
  'too-large': 'ui.plugin.why.tooLarge',
  io: 'ui.plugin.why.io',
  'file-name': 'ui.plugin.issue.file-name',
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
  'theme-css': 'ui.plugin.issue.theme-css',
  'js-missing': 'ui.plugin.issue.js-missing',
  'js-too-long': 'ui.plugin.issue.js-too-long',
  'js-syntax': 'ui.plugin.issue.js-syntax',
  'js-import': 'ui.plugin.issue.js-import',
  'too-many-files': 'ui.plugin.issue.too-many-files',
  'file-missing': 'ui.plugin.issue.file-missing',
  offline: 'ui.plugin.market.fail.offline',
  network: 'ui.plugin.market.fail.network',
  http: 'ui.plugin.market.fail.http',
  'rate-limited': 'ui.plugin.market.fail.rateLimited',
  'bad-repo': 'ui.plugin.market.fail.badRepo',
  'no-repo': 'ui.plugin.market.fail.noRepo',
  'no-release': 'ui.plugin.market.fail.noRelease',
  'no-asset': 'ui.plugin.market.fail.noAsset',
  'no-digest': 'ui.plugin.market.fail.noDigest',
  'digest-mismatch': 'ui.plugin.market.fail.digestMismatch',
  changed: 'ui.plugin.market.fail.changed',
  'version-mismatch': 'ui.plugin.market.fail.versionMismatch',
}

const NOTES_IN_UI_MAX = 600

export class PluginPage {
  readonly root = el('div', 'plugin-page')
  private readonly deps: PluginPageDeps
  private readonly unsub: () => void
  /** 展开着设置项的那一个 */
  private open = ''
  /** 展开着日志的那一个 */
  private openLogs = ''
  /** 手输仓库框里的草稿：重画时不丢 */
  private inputValue = ''
  /** 正在做一件独占的事：`plan`／`install:<repo>`；非空时输入与安装钮都不能点 */
  private busy: string | null = null
  private market: MarketSearchState = { status: 'idle', repos: [] }
  private updates: MarketUpdateState = { status: 'idle', updates: {} }
  private searching = false
  private marketSeq = 0
  private updatesSeq = 0
  private disposed = false

  constructor(deps: PluginPageDeps) {
    this.deps = deps
    this.unsub = deps.api.subscribe(() => {
      // 正在填设置项时不重画：会把光标冲掉
      if (!this.root.contains(document.activeElement) || !(document.activeElement instanceof HTMLInputElement) || document.activeElement.type === 'checkbox') this.render()
    })
    this.render()
    void this.loadMarket(false)
    void this.loadUpdates(false)
  }

  dispose(): void {
    this.disposed = true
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
    if (this.disposed) return
    const { api } = this.deps
    const snap = api.snapshot()
    const hadFocus = this.root.contains(document.activeElement) && (document.activeElement as HTMLElement | null)?.dataset.marketInput !== undefined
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
    this.root.replaceChildren(this.getRow(), this.note(), bar, list, this.marketSection(snap), ...(surfaces ? [surfaces] : []))
    if (hadFocus) {
      const input = this.root.querySelector<HTMLInputElement>('[data-market-input]')
      if (input) {
        input.focus()
        const n = input.value.length
        input.setSelectionRange(n, n)
      }
    }
  }

  /** 已有想装的：手输 GitHub 仓库（owner/repo、github:owner/repo 或链接）直接装 */
  private getRow(): HTMLElement {
    const row = el('div', 'plugin-get')
    const input = el('input', 'ui-field plugin-get-input')
    input.type = 'text'
    input.spellcheck = false
    input.value = this.inputValue
    input.placeholder = t('ui.plugin.market.placeholder')
    input.dataset.marketInput = ''
    input.setAttribute('aria-label', t('ui.plugin.market.inputLabel'))
    const go = el('button', 'plugin-get-go', this.busy === 'plan' ? t('ui.plugin.market.fetching') : t('ui.plugin.market.go'))
    go.type = 'button'
    go.dataset.marketGo = ''
    const sync = (): void => {
      go.disabled = this.busy !== null || input.value.trim() === ''
    }
    input.addEventListener('input', () => {
      this.inputValue = input.value
      sync()
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.submitInput()
      }
    })
    go.addEventListener('click', () => this.submitInput())
    sync()
    row.append(el('label', 'plugin-get-label', t('ui.plugin.market.inputLabel')), input, go)
    return row
  }

  private note(): HTMLElement {
    const note = el('p', 'plugin-note')
    const icon = el('span', 'plugin-note-icon')
    renderIcon(icon, 'lucide:shield', 'shield', 'sm')
    note.append(icon, el('span', 'plugin-note-text', t('ui.plugin.market.note')))
    return note
  }

  private icon(ref: string): HTMLElement {
    const i = el('span', 'plugin-icon')
    renderIcon(i, ref, 'puzzle', 'md')
    return i
  }

  /* ------------------------------------------------------------ 市集 */

  private async loadMarket(force: boolean): Promise<void> {
    if (this.searching) return
    const seq = ++this.marketSeq
    this.searching = true
    this.market = { ...this.market, status: 'loading' }
    this.render()
    let r: MarketSearchState
    try {
      r = await this.deps.api.market.search(force)
    } catch {
      r = { status: 'error', repos: [], error: 'network' }
    }
    if (this.disposed || seq !== this.marketSeq) return
    this.searching = false
    this.market = r
    this.render()
  }

  private async loadUpdates(force: boolean): Promise<void> {
    const seq = ++this.updatesSeq
    this.updates = { ...this.updates, status: 'loading' }
    this.render()
    let r: MarketUpdateState
    try {
      r = await this.deps.api.market.checkUpdates(force)
    } catch {
      r = { status: 'idle', updates: {}, error: 'network' }
    }
    if (this.disposed || seq !== this.updatesSeq) return
    this.updates = r
    this.render()
  }

  private submitInput(): void {
    const text = this.inputValue.trim()
    if (text === '' || this.busy !== null) return
    void this.planAndConfirm(text)
  }

  /** 先算计划（不下载）→ 确认框把来源、权限、与已装版本的差说清 → 确认后才下载安装 */
  private async planAndConfirm(input: string): Promise<void> {
    if (this.busy !== null) return
    this.busy = 'plan'
    this.render()
    let r: MarketPlanResult
    try {
      r = await this.deps.api.market.plan(input)
    } catch {
      r = { ok: false, reason: 'network' }
    }
    if (this.disposed) return
    this.busy = null
    if (!r.ok) {
      this.render()
      this.deps.toast?.(t('ui.plugin.market.fail', { reason: this.why(r.reason) }), 'warn')
      return
    }
    this.render()
    this.confirmPlan(r.plan)
  }

  private async runPlan(plan: PluginInstallPlan): Promise<void> {
    if (this.busy !== null) return
    this.busy = 'install'
    this.render()
    let r: PluginInstallResult
    try {
      r = await this.deps.api.market.install(plan)
    } catch {
      r = { ok: false, reason: 'io' }
    }
    if (this.disposed) return
    this.busy = null
    if (r.ok) this.inputValue = ''
    this.report(r)
    if (r.ok) void this.loadUpdates(false)
  }

  private confirmPlan(plan: PluginInstallPlan): void {
    const locale = getLocale()
    const name = plan.manifest ? pluginText(plan.manifest.name, locale) : plan.repo.name
    const installed = plan.installed
    const update = installed !== undefined && plan.sameSource
    const title = update
      ? t('ui.plugin.market.updateTitle', { name, version: plan.release.version })
      : installed !== undefined
        ? t('ui.plugin.market.replaceTitle', { name, repo: plan.repo.fullName })
        : t('ui.plugin.market.installTitle', { name, version: plan.release.version })
    const lines: string[] = [t('ui.plugin.market.sourceLine', { repo: plan.repo.fullName })]
    if (installed !== undefined && !plan.sameSource) {
      lines.push(t('ui.plugin.market.replaceBody', { from: installed.source?.repo ?? t('ui.plugin.market.localSource') }))
    }
    if (plan.manifest) lines.push(this.can(plan.manifest))
    else {
      lines.push(t('ui.plugin.market.noPreview'))
      if (plan.manifestIssue !== undefined) lines.push(t('ui.plugin.market.previewIssue', { reason: this.why(plan.manifestIssue) }))
    }
    const diff = plan.diff ? this.diffText(plan.diff) : ''
    if (diff !== '') lines.push(diff)
    if (plan.release.notes !== undefined) {
      const notes = plan.release.notes.length > NOTES_IN_UI_MAX ? `${plan.release.notes.slice(0, NOTES_IN_UI_MAX)}…` : plan.release.notes
      lines.push(t('ui.plugin.market.notes', { notes }))
    }
    const run = (): void => {
      void this.runPlan(plan)
    }
    if (!this.deps.confirm) return run()
    this.deps.confirm({
      title,
      body: lines.join('\n'),
      confirmLabel: update ? t('ui.plugin.market.confirmUpdate') : t('ui.plugin.market.confirmInstall'),
      onConfirm: run,
    })
  }

  private permLabel(permission: string): string {
    const id = permission === 'read' ? 'ui.plugin.market.perm.read' : permission === 'write' ? 'ui.plugin.market.perm.write' : permission === 'network' ? 'ui.plugin.market.perm.network' : null
    return id ? t(id) : permission
  }

  private diffText(d: PermissionDiff): string {
    const added = [...d.permissionsAdded.map((x) => this.permLabel(x)), ...d.hostsAdded.map((x) => x.replace(/^https?:\/\//, ''))]
    const removed = [...d.permissionsRemoved.map((x) => this.permLabel(x)), ...d.hostsRemoved.map((x) => x.replace(/^https?:\/\//, ''))]
    const parts: string[] = []
    if (added.length > 0) parts.push(t('ui.plugin.market.diffAdded', { list: added.join(', ') }))
    if (removed.length > 0) parts.push(t('ui.plugin.market.diffRemoved', { list: removed.join(', ') }))
    return parts.join('; ')
  }

  private marketSection(snap: PluginSnapshot): HTMLElement {
    const box = el('section', 'plugin-market')
    box.dataset.pluginMarket = ''
    const head = el('div', 'plugin-market-head')
    head.append(el('h3', 'plugin-market-title', t('ui.plugin.market.title')))
    const refresh = el('button', 'ui-btn')
    refresh.type = 'button'
    refresh.dataset.marketRefresh = ''
    renderIcon(refresh.appendChild(el('span', 'theme-btn-icon')), 'lucide:refresh-cw', 'refresh-cw', 'sm')
    refresh.append(t('ui.plugin.market.refresh'))
    refresh.disabled = this.searching
    refresh.addEventListener('click', () => void this.loadMarket(true))
    head.append(refresh)
    box.append(head, el('p', 'settings-hint plugin-market-hint', t('ui.plugin.market.hint')))
    const m = this.market
    if (m.status === 'loading' && m.repos.length === 0) {
      box.append(el('p', 'settings-hint plugin-market-state', t('ui.plugin.market.loading')))
      return box
    }
    if (m.status === 'error') {
      box.append(el('p', 'settings-hint plugin-market-state', t('ui.plugin.market.fail', { reason: this.why(m.error ?? 'network') })))
      return box
    }
    if (m.repos.length === 0) {
      box.append(el('p', 'settings-hint plugin-market-state', t('ui.plugin.market.empty')))
      return box
    }
    if (m.stale === true) box.append(el('p', 'settings-hint plugin-market-state', t('ui.plugin.market.stale')))
    const list = el('div', 'plugin-market-list')
    for (const repo of m.repos) list.append(this.marketCard(repo, snap))
    box.append(list)
    return box
  }

  private marketCard(repo: MarketRepo, snap: PluginSnapshot): HTMLElement {
    const card = el('div', 'plugin-market-card')
    card.dataset.marketRepo = repo.fullName
    const icon = el('span', 'plugin-icon')
    renderIcon(icon, 'lucide:puzzle', 'puzzle', 'md')
    const main = el('div', 'plugin-market-main')
    const title = el('div', 'plugin-market-name')
    title.append(el('span', 'settings-name', repo.name))
    if (repo.stars > 0) title.append(el('span', 'settings-hint plugin-market-stars', String(repo.stars)))
    main.append(title, el('p', 'settings-hint plugin-market-repo', repo.fullName))
    if (repo.description !== undefined) main.append(el('p', 'plugin-market-desc', repo.description))
    const side = el('div', 'plugin-side')
    const installed = snap.plugins.find((p) => p.source?.kind === 'github' && p.source.repoId === repo.repoId)
    const update = installed ? this.updates.updates[installed.key] : undefined
    if (update) {
      side.append(this.marketButton(t('ui.plugin.market.updateTo', { version: update.version }), `update:${repo.fullName}`, () => void this.planAndConfirm(repo.fullName)))
    } else if (installed) {
      const done = this.marketButton(t('ui.plugin.market.installed'), `done:${repo.fullName}`, () => {})
      done.disabled = true
      side.append(done)
    } else {
      side.append(this.marketButton(t('ui.plugin.market.install'), `install:${repo.fullName}`, () => void this.planAndConfirm(repo.fullName)))
    }
    card.append(icon, main, side)
    return card
  }

  private marketButton(label: string, action: string, run: () => void): HTMLButtonElement {
    const b = el('button', 'ui-btn plugin-market-install', label)
    b.type = 'button'
    b.dataset.marketAction = action
    b.disabled = this.busy !== null
    b.addEventListener('click', run)
    return b
  }

  /* ------------------------------------------------------------ 已装列表 */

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
    main.append(el('p', 'settings-hint plugin-can', this.can(m)))
    if (p.source) main.append(el('p', 'settings-hint plugin-source', t('ui.plugin.market.from', { repo: p.source.repo })))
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
    const update = this.updates.updates[p.key]
    if (update && p.source) side.append(this.updateButton(p, update))
    const toggle = el('label', 'settings-toggle')
    const box = el('input')
    box.type = 'checkbox'
    box.dataset.pluginToggle = ''
    box.checked = p.state === 'on' || p.state === 'starting' || p.state === 'error'
    box.setAttribute('aria-label', t('ui.plugin.enable', { name }))
    box.addEventListener('change', () => this.deps.api.setEnabled(p.key, box.checked))
    toggle.append(box)
    if (p.runs) side.append(toggle)
    row.append(this.icon(pluginIconRef(p.key, m.icon)), main, side)
    if (this.open === p.key && m.settings.length > 0) {
      const form = el('div', 'plugin-settings')
      for (const s of m.settings) form.append(this.setting(p, s))
      row.append(form)
    }
    if (this.openLogs === p.key) row.append(this.logs(p))
    return row
  }

  private updateButton(p: PluginItem, update: MarketUpdate): HTMLButtonElement {
    const b = el('button', 'ui-btn plugin-update')
    b.type = 'button'
    b.dataset.pluginUpdate = ''
    b.disabled = this.busy !== null
    b.append(t('ui.plugin.market.updateTo', { version: update.version }))
    if (update.notes !== undefined) b.title = update.notes.slice(0, 400)
    b.addEventListener('click', () => {
      if (p.source) void this.planAndConfirm(p.source.repo)
    })
    return b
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
  private can(m: PluginManifest): string {
    const { permissions, hosts } = m
    const parts: string[] = []
    if (m.themes.length > 0) parts.push(t('ui.plugin.can.themes', { n: m.themes.length }))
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
        body: this.can(added.manifest),
        confirmLabel: t('ui.plugin.turnOn'),
        onConfirm: () => {
          this.deps.api.setEnabled(added.key, true)
          void this.loadUpdates(false)
        },
      })
    } else if (r.ok) this.deps.toast?.(done, 'ok')
    else this.deps.toast?.(t('ui.plugin.installFailed', { reason: this.why(r.reason) }), 'warn')
    this.render()
  }

  private why(reason: string): string {
    return t(FAIL_IDS[reason] ?? 'ui.plugin.why.io')
  }

  private remove(key: string, name: string): void {
    const run = (): void => void this.deps.api.uninstall(key).then((ok) => {
      if (!ok) this.deps.toast?.(t('ui.plugin.uninstallFailed'), 'warn')
      this.render()
      void this.loadUpdates(false)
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
