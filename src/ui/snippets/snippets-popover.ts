/**
 * 代码片段小浮窗（第一张本地参考图）：固定在顶栏命令按钮下方/非按钮入口附近。
 *
 * 顶栏：CSS/JS 数量标签、搜索、设置（高级管理）、刷新、分组、新建、类型总开关；
 * 列表：分组/折叠 + 片段行 + 行级启停（JS 行另有本机信任开关）；
 * 点击行或新建打开大编辑弹窗（不在此处直接开大管理器）；与高级管理器共享 UI 状态。
 */
import '../../styles/snippets.css'
import { t } from '../../core/infra/msg.ts'
import { snippetIssueText } from '../../core/infra/snippets.ts'
import {
  snippetCollapsedKey,
  snippetSections,
  snippetTitle,
  type Snippet,
  type SnippetType,
} from '../../core/snippets/snippet.ts'
import type { SnippetApi, SnippetView } from '../../core/snippets/api.ts'
import { renderIcon } from '../../view/icons.ts'
import type { SnippetsUiState } from './ui-state.ts'

export interface SnippetsPopoverDeps {
  snippets: SnippetApi
  uiState: SnippetsUiState
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 设置/高级管理：打开完整管理器 */
  openAdvanced: () => void
  /** 点击行或新建：打开大编辑弹窗，参数 onClosed 用于归焦 */
  openEdit: (snippet: SnippetView | null, type: SnippetType, onClosed: (savedId?: string) => void) => void
  /** 关闭当前浮窗（设置/高级管理切换前） */
  closePopover?: () => void
}

export class SnippetsPopover {
  private readonly deps: SnippetsPopoverDeps
  private readonly api: SnippetApi
  private readonly ui: SnippetsUiState
  private readonly root: HTMLElement
  private readonly typeTabs: Record<SnippetType, HTMLButtonElement>
  private readonly countEls: Record<SnippetType, HTMLElement>
  private readonly masterSwitch: HTMLInputElement
  private readonly searchBtn: HTMLButtonElement
  private readonly searchRow: HTMLElement
  private readonly searchInput: HTMLInputElement
  private readonly newBtn: HTMLButtonElement
  private readonly listEl: HTMLElement
  private readonly unsubscribe: () => void

  constructor(deps: SnippetsPopoverDeps) {
    this.deps = deps
    this.api = deps.snippets
    this.ui = deps.uiState
    this.root = document.createElement('div')
    this.root.className = 'snippets-popover'
    this.root.dataset.snippetsPopover = ''

    const head = document.createElement('div')
    head.className = 'snippets-pop-head'
    const tabs = document.createElement('div')
    tabs.className = 'snippets-tabs snippets-pop-tabs'
    this.typeTabs = { css: this.typeTab('css'), js: this.typeTab('js') }
    this.countEls = {
      css: this.typeTabs.css.querySelector<HTMLElement>('.snippets-count')!,
      js: this.typeTabs.js.querySelector<HTMLElement>('.snippets-count')!,
    }
    tabs.append(this.typeTabs.css, this.typeTabs.js)

    const actions = document.createElement('div')
    actions.className = 'snippets-pop-actions'
    this.searchBtn = this.iconButton('search', 'search', t('ui.snippets.search'), 'snippetsPopSearch')
    this.searchBtn.addEventListener('click', () => {
      this.ui.searchOpen = !this.ui.searchOpen
      if (!this.ui.searchOpen) {
        this.ui.query = ''
        this.searchInput.value = ''
      }
      this.renderSearch()
      this.renderList()
      if (this.ui.searchOpen) this.searchInput.focus()
    })
    const settingsBtn = this.iconButton('settings', 'settings', t('ui.snippets.settings'), 'snippetsPopSettings')
    settingsBtn.addEventListener('click', () => {
      this.deps.closePopover?.()
      this.deps.openAdvanced()
    })
    const refreshBtn = this.iconButton('refresh-cw', 'refresh-cw', t('ui.snippets.refresh'), 'snippetsPopRefresh')
    refreshBtn.addEventListener('click', () => {
      this.api.refresh()
      this.deps.toast?.(t('ui.snippets.refreshed'), 'info')
    })
    const groupBtn = this.iconButton('folder-plus', 'folder-plus', t('ui.snippets.newGroup'), 'snippetsGroupAdd')
    groupBtn.addEventListener('click', () => this.addGroup())
    const plus = this.iconButton('plus', 'plus', t('ui.snippets.newSnippetShort'), 'snippetsNew')
    plus.addEventListener('click', () => this.openEdit(null))
    this.newBtn = plus

    const master = document.createElement('label')
    master.className = 'snippets-pop-master'
    this.masterSwitch = document.createElement('input')
    this.masterSwitch.type = 'checkbox'
    this.masterSwitch.className = 'snippets-switch'
    this.masterSwitch.dataset.snippetsTypeToggle = this.ui.activeType
    this.masterSwitch.addEventListener('change', () => {
      this.api.setTypeEnabled(this.ui.activeType, this.masterSwitch.checked)
    })
    master.append(this.masterSwitch)

    const tools = document.createElement('div')
    tools.className = 'snippets-pop-tools'
    tools.append(this.searchBtn, settingsBtn, refreshBtn, groupBtn)
    actions.append(tools, plus, master)
    head.append(tabs, actions)

    this.searchRow = document.createElement('div')
    this.searchRow.className = 'snippets-pop-searchrow'
    this.searchInput = document.createElement('input')
    this.searchInput.className = 'ui-field snippets-search'
    this.searchInput.type = 'search'
    this.searchInput.dataset.snippetsSearch = ''
    this.searchInput.placeholder = t('ui.snippets.searchPlaceholder')
    this.searchInput.setAttribute('aria-label', t('ui.snippets.searchPlaceholder'))
    this.searchInput.value = this.ui.query
    this.searchInput.addEventListener('input', () => {
      this.ui.query = this.searchInput.value
      this.renderList()
    })
    this.searchRow.append(this.searchInput)

    this.listEl = document.createElement('div')
    this.listEl.className = 'snippets-pop-list'
    this.listEl.dataset.snippetsList = ''
    this.listEl.addEventListener('keydown', (e) => this.onListKeydown(e))
    this.root.append(head, this.searchRow, this.listEl)
    this.unsubscribe = this.api.subscribe(() => {
      this.renderHeader()
      this.renderSearch()
      this.renderList()
    })
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.renderHeader()
    this.renderSearch()
    this.renderList()
    const first = this.listEl.querySelector<HTMLElement>('.snippets-item-title')
    if (first) first.focus()
    else this.newBtn.focus()
  }

  dispose(): void {
    this.unsubscribe()
    this.root.remove()
  }

  focusAfterEdit(savedId?: string): void {
    if (savedId) {
      const row = this.listEl.querySelector<HTMLElement>(`.snippets-item[data-snippet-id="${CSS.escape(savedId)}"] .snippets-item-title`)
      if (row) {
        row.focus()
        return
      }
    }
    const first = this.listEl.querySelector<HTMLElement>('.snippets-item-title')
    ;(first ?? this.newBtn).focus()
  }

  private typeTab(type: SnippetType): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn snippets-tab snippets-pop-tab'
    b.dataset.snippetsType = type
    const label = document.createElement('span')
    label.textContent = type.toUpperCase()
    const count = document.createElement('span')
    count.className = 'snippets-count'
    b.append(label, count)
    b.addEventListener('click', () => {
      if (this.ui.activeType === type) return
      this.ui.activeType = type
      this.renderHeader()
      this.renderList()
    })
    return b
  }

  private iconButton(icon: string, fallback: Parameters<typeof renderIcon>[2], tip: string, data: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn snippets-icon-btn'
    b.dataset[data] = ''
    b.dataset.tip = tip
    b.setAttribute('aria-label', tip)
    renderIcon(b, `lucide:${icon}`, fallback, 'md')
    return b
  }

  private renderHeader(): void {
    const snap = this.api.snapshot()
    for (const type of ['css', 'js'] as const) {
      const tab = this.typeTabs[type]
      const count = snap.snippets.filter((s) => s.type === type).length
      this.countEls[type].textContent = String(count)
      this.countEls[type].classList.toggle('is-zero', count === 0)
      tab.classList.toggle('snippets-tab--on', this.ui.activeType === type)
      tab.setAttribute('aria-pressed', String(this.ui.activeType === type))
    }
    this.masterSwitch.dataset.snippetsTypeToggle = this.ui.activeType
    this.masterSwitch.checked = snap.typeEnabled[this.ui.activeType]
    this.masterSwitch.setAttribute('aria-label', t(this.ui.activeType === 'css' ? 'ui.snippets.typeCss' : 'ui.snippets.typeJs'))
    this.masterSwitch.dataset.tip = t(this.ui.activeType === 'css' ? 'ui.snippets.typeCss' : 'ui.snippets.typeJs')
    this.newBtn.dataset.tip = t(this.ui.activeType === 'css' ? 'ui.snippets.newCss' : 'ui.snippets.newJs')
    this.newBtn.setAttribute('aria-label', this.newBtn.dataset.tip)
  }

  private renderSearch(): void {
    this.searchRow.hidden = !this.ui.searchOpen && this.ui.query === ''
    this.searchBtn.classList.toggle('snippets-icon-btn--on', this.ui.searchOpen)
  }

  private addGroup(): void {
    const snap = this.api.snapshot()
    const n = snap.groups.filter((g) => g.type === this.ui.activeType).length + 1
    const r = this.api.createGroup(this.ui.activeType, t('ui.snippets.defaultGroupName', { n: String(n) }))
    if (!r.ok) this.deps.toast?.(r.issues.map(snippetIssueText).join(' / '), 'warn')
  }

  private renderList(): void {
    const snap = this.api.snapshot()
    const views = new Map(snap.snippets.map((s) => [s.id, s]))
    const sections = snippetSections(snap.snippets, snap.groups, this.ui.activeType, snap.sort)
    const hasGroups = snap.groups.some((g) => g.type === this.ui.activeType)
    const q = this.ui.query.trim().toLowerCase()
    const matches = (s: Snippet): boolean =>
      q === '' || s.name.toLowerCase().includes(q) || s.content.toLowerCase().includes(q)
    const toView = (s: Snippet): SnippetView | undefined => views.get(s.id)
    this.listEl.replaceChildren()

    const totalOfType = snap.snippets.filter((s) => s.type === this.ui.activeType).length
    if (!hasGroups) {
      const items = (sections[0]?.items ?? []).map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      if (items.length === 0) {
        this.listEl.append(this.emptyLine(totalOfType))
        return
      }
      for (const item of items) this.listEl.append(this.row(item, null))
      return
    }
    let rendered = 0
    for (const section of sections) {
      const group = section.group
      const items = section.items.map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      if (q !== '' && items.length === 0) continue
      const collapsed = snap.collapsed[snippetCollapsedKey(this.ui.activeType, group?.id ?? null)] === true
      this.listEl.append(this.groupHeader(group, items.length, collapsed))
      if (!collapsed) {
        for (const item of items) {
          this.listEl.append(this.row(item, group?.id ?? null))
          rendered++
        }
      }
    }
    if (rendered === 0 && q !== '' && !this.listEl.querySelector('.snippets-pop-group')) {
      this.listEl.append(this.emptyLine(totalOfType))
    }
  }

  private emptyLine(totalOfType: number): HTMLElement {
    const p = document.createElement('p')
    p.className = 'settings-hint snippets-empty-list'
    p.dataset.snippetsEmpty = ''
    p.textContent = t(
      totalOfType > 0
        ? 'ui.snippets.emptyFiltered'
        : this.ui.activeType === 'css'
          ? 'ui.snippets.emptyCss'
          : 'ui.snippets.emptyJs',
    )
    return p
  }

  private groupHeader(group: { id: string; name: string } | null, count: number, collapsed: boolean): HTMLElement {
    const header = document.createElement('div')
    header.className = 'snippets-pop-group'
    header.dataset.snippetsGroup = group?.id ?? 'ungrouped'
    header.dataset.collapsed = collapsed ? '1' : '0'
    header.tabIndex = 0
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ui-btn snippets-group-toggle'
    toggle.dataset.snippetsGroupToggle = ''
    toggle.textContent = collapsed ? '▸' : '▾'
    toggle.setAttribute('aria-label', t(collapsed ? 'ui.snippets.expandGroup' : 'ui.snippets.collapseGroup'))
    toggle.addEventListener('click', (e) => {
      e.stopPropagation()
      this.api.setGroupCollapsed(this.ui.activeType, group?.id ?? null, !collapsed)
    })
    const name = document.createElement('span')
    name.className = 'snippets-group-name ui-ellipsis'
    name.textContent = group ? group.name || t('ui.snippets.unnamedGroup') : t('ui.snippets.ungrouped')
    const badge = document.createElement('span')
    badge.className = 'snippets-group-count'
    badge.textContent = String(count)
    header.append(toggle, name, badge)
    header.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return
      this.api.setGroupCollapsed(this.ui.activeType, group?.id ?? null, !collapsed)
    })
    return header
  }

  private row(item: SnippetView, groupId: string | null): HTMLElement {
    const row = document.createElement('div')
    row.className = 'snippets-pop-row'
    row.dataset.snippetId = item.id
    row.dataset.snippetGroup = groupId ?? 'ungrouped'
    if (groupId !== null) row.classList.add('snippets-pop-row--grouped')

    const title = document.createElement('button')
    title.type = 'button'
    title.className = 'ui-btn snippets-item-title ui-ellipsis'
    title.dataset.snippetsEdit = ''
    title.tabIndex = 0
    title.textContent = snippetTitle(item) || t('ui.snippets.untitled')
    title.addEventListener('click', () => this.openEdit(item))

    const ops = document.createElement('div')
    ops.className = 'snippets-pop-row-ops'
    if (item.type === 'js') {
      const trustLabel = document.createElement('label')
      trustLabel.className = 'snippets-row-switch'
      trustLabel.dataset.tip = t('ui.snippets.trustJs')
      trustLabel.addEventListener('click', (e) => e.stopPropagation())
      const trust = document.createElement('input')
      trust.type = 'checkbox'
      trust.className = 'snippets-switch'
      trust.dataset.snippetsTrust = ''
      trust.checked = item.jsTrusted
      trust.disabled = item.content.trim() === ''
      trust.setAttribute('aria-label', t('ui.snippets.trustJs'))
      trust.addEventListener('change', () => {
        this.api.setJsTrust(item.id, trust.checked)
        this.deps.toast?.(t(trust.checked ? 'ui.snippets.jsTrusted' : 'ui.snippets.jsUntrustedToast'), 'info')
      })
      trustLabel.append(trust)
      ops.append(trustLabel)
    }
    const enableLabel = document.createElement('label')
    enableLabel.className = 'snippets-row-switch'
    enableLabel.dataset.tip = t(item.enabled ? 'ui.snippets.disable' : 'ui.snippets.enable')
    enableLabel.addEventListener('click', (e) => e.stopPropagation())
    const enable = document.createElement('input')
    enable.type = 'checkbox'
    enable.className = 'snippets-switch'
    enable.dataset.snippetsToggle = ''
    enable.checked = item.enabled
    enable.setAttribute('aria-label', t(item.enabled ? 'ui.snippets.disable' : 'ui.snippets.enable'))
    enable.addEventListener('change', () => this.api.setEnabled(item.id, enable.checked))
    enableLabel.append(enable)
    ops.append(enableLabel)

    row.append(title, ops)
    if (item.issues.length > 0) {
      row.dataset.bad = '1'
      row.dataset.tip = item.issues.map(snippetIssueText).join(' / ')
    }
    return row
  }

  private openEdit(item: SnippetView | null): void {
    this.deps.openEdit(item, this.ui.activeType, (savedId) => this.focusAfterEdit(savedId))
  }

  private onListKeydown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const target = e.target as HTMLElement | null
    if (!target || target.matches('input, textarea')) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const next: SnippetType = this.ui.activeType === 'css' ? 'js' : 'css'
      this.ui.activeType = next
      this.renderHeader()
      this.renderList()
      const first = this.listEl.querySelector<HTMLElement>('.snippets-item-title')
      ;(first ?? this.typeTabs[next]).focus()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const els = [...this.listEl.querySelectorAll<HTMLElement>('.snippets-item-title')]
      if (els.length === 0) return
      e.preventDefault()
      const cur = target.closest<HTMLElement>('.snippets-pop-row')?.querySelector<HTMLElement>('.snippets-item-title') ?? null
      const idx = cur ? els.indexOf(cur) : -1
      const next = e.key === 'ArrowDown' ? (idx + 1) % els.length : (idx - 1 + els.length) % els.length
      els[next]?.focus()
      return
    }
    if (e.key === 'Enter') {
      const row = target.closest<HTMLElement>('.snippets-pop-row')
      if (!row) return
      const view = this.api.snapshot().snippets.find((s) => s.id === row.dataset.snippetId)
      if (view) {
        e.preventDefault()
        this.openEdit(view)
      }
    }
  }
}
