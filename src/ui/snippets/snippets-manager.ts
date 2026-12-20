/**
 * 共享代码片段管理器（设置入口与底部直达按钮共用唯一实例）。
 *
 * 两栏紧凑布局：左列 CSS/JS 分类、总开关、搜索/新增、分组与片段；右列名称、CM6 编辑器、
 * 底部预览/保存。低频导入导出/备份/Gist 收进更多菜单；文件夹监听与 Gist 作为辅助视图。
 * 分组拖拽/排序/键盘导航/信任沙箱与设备态持久化沿用原实现。
 */
import '../../styles/snippets.css'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, type LanguageSupport } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { search, searchKeymap } from '@codemirror/search'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { snippetIssueText } from '../../core/infra/snippets.ts'
import {
  SNIPPET_CSS_MAX,
  SNIPPET_JS_MAX,
  SNIPPET_SORT_MODES,
  snippetCollapsedKey,
  snippetFolderId,
  snippetIssues,
  snippetSections,
  snippetTitle,
  serializeSnippetsBundle,
  type Snippet,
  type SnippetGroup,
  type SnippetIssue,
  type SnippetSortMode,
  type SnippetType,
} from '../../core/snippets/snippet.ts'
import { formatSnippetContent } from '../../core/snippets/format.ts'
import { GIST_NEW_URL, parseGistId, parseGistResponse, type GistImportPreview } from '../../core/snippets/gist.ts'
import { createSnippetsZip, parseSnippetsZip, SNIPPETS_ZIP_MAX } from '../../core/snippets/archive.ts'
import type { SnippetApi, SnippetImportMode, SnippetView } from '../../core/snippets/api.ts'
import { codeHighlightStyle } from '../../view/editor/code-highlight.ts'
import { renderIcon } from '../../view/icons.ts'
import type { MenuOpts, Row } from '../overlay/layers.ts'
import { createSnippetsUiState, type SnippetsUiState } from './ui-state.ts'

export interface SnippetsManagerDeps {
  snippets: SnippetApi
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  gistFetch?: (id: string) => Promise<unknown>
  openMenu?: (opts: MenuOpts) => void
  confirmDiscard?: () => Promise<boolean>
  /** 与浮窗/编辑弹窗共享的分类与搜索状态 */
  uiState?: SnippetsUiState
}

interface EditState {
  mode: 'new' | 'edit'
  id?: string
  type: SnippetType
  name: string
  text: string
  enabled: boolean
  issues: SnippetIssue[]
  startName: string
  startText: string
  startEnabled: boolean
  jsTrusted: boolean
}

interface FsDirHandle {
  readonly name: string
  values(): AsyncIterableIterator<FsHandle>
}
interface FsFileHandle {
  readonly kind: 'file'
  readonly name: string
  getFile(): Promise<File>
}
interface FsSubDirHandle {
  readonly kind: 'directory'
  readonly name: string
  values(): AsyncIterableIterator<FsHandle>
}
type FsHandle = FsFileHandle | FsSubDirHandle
interface FolderScan {
  items: Snippet[]
  skipped: number
}

const SORT_LABEL: Record<SnippetSortMode, MsgId> = {
  custom: 'ui.snippets.sort.custom',
  enabled: 'ui.snippets.sort.enabled',
  nameAsc: 'ui.snippets.sort.nameAsc',
  nameDesc: 'ui.snippets.sort.nameDesc',
  nameNaturalAsc: 'ui.snippets.sort.nameNaturalAsc',
  nameNaturalDesc: 'ui.snippets.sort.nameNaturalDesc',
  createdAsc: 'ui.snippets.sort.createdAsc',
  createdDesc: 'ui.snippets.sort.createdDesc',
} as const

const cmTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--ui-fs-sm)',
    backgroundColor: 'var(--ui-code-bg)',
    color: 'var(--ui-text)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--ui-font-mono)',
    lineHeight: 'var(--ui-lh-tight)',
    overflow: 'auto',
  },
  '.cm-content': { padding: 'var(--ui-gap-4) var(--ui-gap-5)' },
  '.cm-gutters': {
    backgroundColor: 'var(--ui-surface)',
    backgroundImage: 'linear-gradient(var(--ui-code-bg), var(--ui-code-bg))',
    color: 'var(--ui-text-tertiary)',
    paddingInlineStart: 'var(--ui-gap-2)',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 var(--ui-gap-3) 0 var(--ui-gap-3)' },
  '.cm-activeLine': { backgroundColor: 'var(--ui-code-bg)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--ui-code-bg)' },
  '.cm-cursor': { borderLeftColor: 'var(--ui-accent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--ui-accent-soft)',
  },
  '.cm-panels': { backgroundColor: 'var(--ui-surface)', color: 'var(--ui-text)' },
  '.cm-searchMatch': { backgroundColor: 'var(--ui-yellow-soft)' },
})

async function loadLanguage(type: SnippetType): Promise<LanguageSupport> {
  if (type === 'css') return (await import('@codemirror/lang-css')).css()
  return (await import('@codemirror/lang-javascript')).javascript()
}

function iconButton(icon: string, fallback: Parameters<typeof renderIcon>[2], tip: string, data: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'ui-btn snippets-icon-btn'
  b.dataset[data] = ''
  b.dataset.tip = tip
  b.setAttribute('aria-label', tip)
  renderIcon(b, `lucide:${icon}`, fallback, 'md')
  return b
}

export class SnippetsManager {
  readonly root: HTMLElement

  private readonly deps: SnippetsManagerDeps
  private readonly api: SnippetApi
  private readonly sidebarEl: HTMLElement
  private readonly mainEl: HTMLElement
  private readonly listEl: HTMLElement
  private readonly editorEl: HTMLElement
  private readonly typeTabs: Record<SnippetType, HTMLButtonElement>
  private readonly countEls: Record<SnippetType, HTMLElement>
  private readonly typeToggle: HTMLInputElement
  private readonly typeToggleLabel: HTMLElement
  private readonly searchInput: HTMLInputElement
  private readonly newBtn: HTMLButtonElement
  private readonly groupAddBtn: HTMLButtonElement
  private readonly listHead: HTMLElement
  private readonly sortBtn: HTMLButtonElement
  private readonly listCount: HTMLElement
  private readonly importInput: HTMLInputElement
  private readonly folderInput: HTMLInputElement
  private readonly unsubscribe: () => void

  private readonly ui: SnippetsUiState
  private get activeType(): SnippetType {
    return this.ui.activeType
  }
  private set activeType(value: SnippetType) {
    this.ui.activeType = value
  }
  private get query(): string {
    return this.ui.query
  }
  private set query(value: string) {
    this.ui.query = value
  }
  private editing: EditState | null = null
  private cm: EditorView | null = null
  private cmDisposed = false
  private readonly langSlot = new Compartment()
  private drag: { kind: 'snippet' | 'group'; id: string } | null = null
  private renamingGroupId: string | null = null
  private previewEnabled = true
  private overwriteImport = false
  private mobilePane: 'list' | 'editor' = 'list'
  private aux: 'folder' | 'gist-import' | 'gist-publish' | null = null
  private gistPreview: GistImportPreview | null = null
  private gistVisibility: 'public' | 'secret' | null = null
  private gistBusy = false
  private folderHandle: FsDirHandle | null = null
  private folderTimer: number | null = null
  private folderIds = new Set<string>()
  private folderName = ''
  private folderBusy = false
  private dirtyBadge: HTMLElement | null = null

  constructor(deps: SnippetsManagerDeps) {
    this.deps = deps
    this.api = deps.snippets
    this.ui = deps.uiState ?? createSnippetsUiState()
    this.root = document.createElement('div')
    this.root.className = 'snippets-manager'
    this.root.dataset.pane = 'list'

    this.sidebarEl = document.createElement('aside')
    this.sidebarEl.className = 'snippets-sidebar'
    this.mainEl = document.createElement('section')
    this.mainEl.className = 'snippets-main'

    const sideHead = document.createElement('div')
    sideHead.className = 'snippets-side-head'
    const tabs = document.createElement('div')
    tabs.className = 'snippets-tabs'
    this.typeTabs = { css: this.typeTab('css'), js: this.typeTab('js') }
    this.countEls = {
      css: this.typeTabs.css.querySelector<HTMLElement>('.snippets-count')!,
      js: this.typeTabs.js.querySelector<HTMLElement>('.snippets-count')!,
    }
    tabs.append(this.typeTabs.css, this.typeTabs.js)
    this.typeToggleLabel = document.createElement('label')
    this.typeToggleLabel.className = 'settings-toggle snippets-type-toggle'
    this.typeToggle = document.createElement('input')
    this.typeToggle.type = 'checkbox'
    this.typeToggle.dataset.snippetsTypeToggle = ''
    this.typeToggle.addEventListener('change', () => {
      this.api.setTypeEnabled(this.activeType, this.typeToggle.checked)
    })
    const toggleText = document.createElement('span')
    this.typeToggleLabel.append(this.typeToggle, toggleText)
    sideHead.append(tabs, this.typeToggleLabel)

    const searchRow = document.createElement('div')
    searchRow.className = 'snippets-search-row'
    this.searchInput = document.createElement('input')
    this.searchInput.className = 'ui-field snippets-search'
    this.searchInput.type = 'search'
    this.searchInput.dataset.snippetsSearch = ''
    this.searchInput.placeholder = t('ui.snippets.searchPlaceholder')
    this.searchInput.setAttribute('aria-label', t('ui.snippets.searchPlaceholder'))
    this.searchInput.addEventListener('input', () => {
      this.query = this.searchInput.value
      this.renderList()
    })
    this.newBtn = iconButton('plus', 'plus', t('ui.snippets.newGroup'), 'snippetsNew')
    this.newBtn.dataset.tip = t('ui.snippets.newSnippetShort')
    this.newBtn.setAttribute('aria-label', t('ui.snippets.newSnippetShort'))
    this.newBtn.addEventListener('click', () => void this.openEditor(null))
    this.groupAddBtn = iconButton('folder-plus', 'folder-plus', t('ui.snippets.newGroup'), 'snippetsGroupAdd')
    this.groupAddBtn.addEventListener('click', () => this.addGroup())
    searchRow.append(this.searchInput, this.newBtn, this.groupAddBtn)

    const listHead = document.createElement('div')
    listHead.className = 'snippets-list-head'
    this.listHead = listHead
    this.listCount = document.createElement('span')
    this.listCount.className = 'snippets-list-count'
    this.sortBtn = iconButton('arrow-up-down', 'arrow-up-down', t('ui.snippets.sortLabel'), 'snippetsSortMenu')
    this.sortBtn.addEventListener('click', () => this.openSortMenu(this.sortBtn))
    listHead.append(this.listCount, this.sortBtn)

    this.listEl = document.createElement('div')
    this.listEl.className = 'snippets-list'
    this.listEl.dataset.snippetsList = ''
    this.listEl.tabIndex = -1
    this.listEl.addEventListener('keydown', (e) => this.onListKeydown(e))

    this.sidebarEl.append(sideHead, searchRow, listHead, this.listEl)

    this.editorEl = document.createElement('div')
    this.editorEl.className = 'snippets-editor'
    this.editorEl.dataset.snippetsEditor = ''
    this.mainEl.append(this.editorEl)

    this.importInput = document.createElement('input')
    this.importInput.type = 'file'
    this.importInput.accept = '.json,.zip,application/json,application/zip'
    this.importInput.hidden = true
    this.importInput.dataset.snippetsImportFile = ''
    this.importInput.addEventListener('change', () => void this.onImportFile())
    this.folderInput = document.createElement('input')
    this.folderInput.type = 'file'
    this.folderInput.multiple = true
    ;(this.folderInput as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true
    this.folderInput.hidden = true
    this.folderInput.dataset.snippetsFolderInput = ''
    this.folderInput.addEventListener('change', () => void this.onFolderFilesPicked())

    this.root.append(this.sidebarEl, this.mainEl, this.importInput, this.folderInput)
    this.unsubscribe = this.api.subscribe(() => this.renderList())
    this.renderToolbar()
    this.renderList()
    this.renderMain()
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.renderToolbar()
    this.renderList()
    this.renderMain()
  }

  unmount(): void {
    this.root.remove()
  }

  focusInitial(): void {
    this.searchInput.focus()
  }

  dispose(): void {
    this.stopFolderWatch(false)
    this.unsubscribe()
    this.closeEditor()
    this.root.replaceChildren()
  }

  hasUnsaved(): boolean {
    const e = this.editing
    if (!e) return false
    return e.name !== e.startName || e.text !== e.startText || e.enabled !== e.startEnabled
  }

  private async guardDirty(): Promise<boolean> {
    if (!this.hasUnsaved()) return true
    if (!this.deps.confirmDiscard) return true
    return this.deps.confirmDiscard()
  }

  /** 对话框关闭前调用：未保存确认 → 丢弃编辑并停止监听/辅助视图；保留分类/搜索视图状态 */
  async prepareClose(): Promise<boolean> {
    if (!(await this.guardDirty())) return false
    this.closeEditor()
    this.aux = null
    this.gistPreview = null
    this.gistVisibility = null
    this.stopFolderWatch(false)
    this.mobilePane = 'list'
    this.paintPane()
    this.renderMain()
    this.renderList()
    return true
  }

  private typeTab(type: SnippetType): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn snippets-tab'
    b.dataset.snippetsType = type
    const label = document.createElement('span')
    label.textContent = type.toUpperCase()
    const count = document.createElement('span')
    count.className = 'snippets-count'
    b.append(label, count)
    b.addEventListener('click', () => void this.switchType(type))
    return b
  }

  private async switchType(type: SnippetType, focusList = false): Promise<void> {
    if (this.activeType === type) return
    if (!(await this.guardDirty())) return
    this.closeEditor()
    this.aux = null
    this.activeType = type
    this.renamingGroupId = null
    this.mobilePane = 'list'
    this.paintPane()
    this.renderToolbar()
    this.renderList()
    this.renderMain()
    if (focusList) this.focusList()
  }

  private focusList(): void {
    const first = this.listEl.querySelector<HTMLElement>('.snippets-group-header, .snippets-item')
    if (first) first.focus()
    else this.listEl.focus()
  }

  private paintPane(): void {
    this.root.dataset.pane = this.mobilePane
  }

  private renderToolbar(): void {
    const snap = this.api.snapshot()
    for (const type of ['css', 'js'] as const) {
      const tab = this.typeTabs[type]
      const count = snap.snippets.filter((s) => s.type === type).length
      this.countEls[type].textContent = String(count)
      this.countEls[type].classList.toggle('is-zero', count === 0)
      tab.classList.toggle('snippets-tab--on', this.activeType === type)
      tab.setAttribute('aria-pressed', String(this.activeType === type))
    }
    this.typeToggle.dataset.snippetsTypeToggle = this.activeType
    this.typeToggle.checked = snap.typeEnabled[this.activeType]
    const text = this.typeToggleLabel.querySelector('span')
    if (text) text.textContent = t(this.activeType === 'css' ? 'ui.snippets.typeCss' : 'ui.snippets.typeJs')
    this.newBtn.dataset.tip = t(this.activeType === 'css' ? 'ui.snippets.newCss' : 'ui.snippets.newJs')
    this.newBtn.setAttribute('aria-label', this.newBtn.dataset.tip)
    this.sortBtn.dataset.tip = `${t('ui.snippets.sortLabel')}：${t(SORT_LABEL[snap.sort])}`
  }

  private addGroup(): void {
    const snap = this.api.snapshot()
    const n = snap.groups.filter((g) => g.type === this.activeType).length + 1
    const r = this.api.createGroup(this.activeType, t('ui.snippets.defaultGroupName', { n: String(n) }))
    if (!r.ok) this.toast(r.issues.map(snippetIssueText).join(' / '), 'warn')
  }

  private toast(text: string, kind: 'ok' | 'warn' | 'info' = 'info'): void {
    this.deps.toast?.(text, kind)
  }

  private renderList(): void {
    const snap = this.api.snapshot()
    this.renderToolbar()
    const views = new Map(snap.snippets.map((s) => [s.id, s]))
    const sections = snippetSections(snap.snippets, snap.groups, this.activeType, snap.sort)
    const hasGroups = snap.groups.some((g) => g.type === this.activeType)
    const q = this.query.trim().toLowerCase()
    const matches = (s: Snippet): boolean =>
      q === '' || s.name.toLowerCase().includes(q) || s.content.toLowerCase().includes(q)
    const toView = (s: Snippet): SnippetView | undefined => views.get(s.id)
    const totalOfType = snap.snippets.filter((s) => s.type === this.activeType).length
    const sortTip = t('ui.snippets.sortLabel') + '：' + t(SORT_LABEL[snap.sort])
    let visibleCount = 0
    this.listEl.replaceChildren()

    if (!hasGroups) {
      const items = (sections[0]?.items ?? []).map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      visibleCount = items.length
      this.listHead.hidden = visibleCount === 0
      this.listCount.textContent = t('ui.snippets.listCount', { shown: String(visibleCount) })
      this.listCount.dataset.tip = sortTip
      this.sortBtn.dataset.tip = sortTip
      if (items.length === 0) {
        this.listEl.append(this.emptyLine(totalOfType))
        return
      }
      for (const item of items) this.listEl.append(this.listRow(item, null))
      return
    }

    for (const section of sections) {
      const group = section.group
      const items = section.items.map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      if (q !== '' && items.length === 0) continue
      visibleCount += items.length
      const collapsed = snap.collapsed[snippetCollapsedKey(this.activeType, group?.id ?? null)] === true
      this.listEl.append(this.groupHeader(group, items.length, collapsed))
      if (!collapsed) {
        for (const item of items) {
          this.listEl.append(this.listRow(item, group?.id ?? null))
        }
      }
    }
    this.listHead.hidden = visibleCount === 0
    this.listCount.textContent = t('ui.snippets.listCount', { shown: String(visibleCount) })
    this.listCount.dataset.tip = sortTip
    this.sortBtn.dataset.tip = sortTip
    if (visibleCount === 0 && (q !== '' || totalOfType === 0)) {
      this.listEl.append(this.emptyLine(totalOfType))
    }
  }

  private emptyLine(totalOfType: number): HTMLElement {
    const empty = document.createElement('p')
    empty.className = 'settings-hint snippets-empty-list'
    empty.dataset.snippetsEmpty = ''
    empty.textContent = t(
      totalOfType > 0
        ? 'ui.snippets.emptyFiltered'
        : this.activeType === 'css'
          ? 'ui.snippets.emptyCss'
          : 'ui.snippets.emptyJs',
    )
    return empty
  }

  private groupHeader(group: SnippetGroup | null, count: number, collapsed: boolean): HTMLElement {
    const header = document.createElement('div')
    header.className = 'snippets-group-header'
    header.dataset.snippetsGroup = group?.id ?? 'ungrouped'
    header.dataset.groupType = this.activeType
    header.dataset.collapsed = collapsed ? '1' : '0'
    header.tabIndex = 0
    header.draggable = group !== null && this.query.trim() === ''
    const gid = group?.id ?? null
    const groupName = group
      ? group.name !== ''
        ? group.name
        : t('ui.snippets.unnamedGroup')
      : t('ui.snippets.ungrouped')

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'snippets-group-toggle'
    toggle.dataset.snippetsGroupToggle = ''
    toggle.textContent = collapsed ? '▸' : '▾'
    toggle.setAttribute('aria-label', t(collapsed ? 'ui.snippets.expandGroup' : 'ui.snippets.collapseGroup'))
    toggle.addEventListener('click', (e) => {
      e.stopPropagation()
      this.toggleGroup(gid, collapsed)
    })

    const nameWrap = document.createElement('span')
    nameWrap.className = group && this.renamingGroupId === group.id ? 'snippets-group-name' : 'snippets-group-name ui-ellipsis'
    if (group && this.renamingGroupId === group.id) {
      const input = document.createElement('input')
      input.className = 'ui-field snippets-group-name-input'
      input.type = 'text'
      input.dataset.snippetsGroupRenameInput = ''
      input.value = group.name
      const commit = (): void => {
        const r = this.api.renameGroup(group.id, input.value)
        if (!r.ok) {
          this.toast(r.issues.map(snippetIssueText).join(' / '), 'warn')
          return
        }
        this.renamingGroupId = null
        this.renderList()
      }
      input.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Enter') commit()
        else if (e.key === 'Escape') {
          this.renamingGroupId = null
          this.renderList()
        }
      })
      const save = document.createElement('button')
      save.type = 'button'
      save.className = 'ui-btn'
      save.dataset.snippetsGroupRenameSave = ''
      save.textContent = t('ui.snippets.saveGroupName')
      save.addEventListener('click', (e) => {
        e.stopPropagation()
        commit()
      })
      nameWrap.append(input, save)
    } else {
      nameWrap.textContent = groupName
    }

    const badge = document.createElement('span')
    badge.className = 'snippets-group-count'
    badge.textContent = t('ui.snippets.groupCount', { count: String(count) })
    header.append(toggle, nameWrap, badge)

    if (group) {
      const actions = document.createElement('span')
      actions.className = 'snippets-group-actions'
      const rename = iconButton('pencil', 'pencil', t('ui.snippets.renameGroup'), 'snippetsGroupRename')
      rename.addEventListener('click', (e) => {
        e.stopPropagation()
        this.renamingGroupId = group.id
        this.renderList()
        this.listEl.querySelector<HTMLInputElement>('[data-snippets-group-rename-input]')?.focus()
      })
      const del = iconButton('trash-2', 'trash-2', t('ui.snippets.deleteGroup'), 'snippetsGroupDelete')
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        this.api.removeGroup(group.id)
      })
      actions.append(rename, del)
      header.append(actions)
    }

    header.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, input')) return
      this.toggleGroup(gid, collapsed)
    })

    if (group) {
      header.addEventListener('dragstart', (e) => {
        this.drag = { kind: 'group', id: group.id }
        header.classList.add('snippets-dragging')
        e.dataTransfer?.setData('text/plain', group.id)
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      })
      header.addEventListener('dragend', () => this.clearDrag())
    }
    header.addEventListener('dragover', (e) => {
      if (!this.drag) return
      if (this.drag.kind === 'group' && !group) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      header.classList.add('snippets-drop')
    })
    header.addEventListener('dragleave', () => header.classList.remove('snippets-drop'))
    header.addEventListener('drop', (e) => {
      e.preventDefault()
      header.classList.remove('snippets-drop')
      const drag = this.drag
      if (!drag) return
      if (drag.kind === 'group' && group && drag.id !== group.id) {
        const snap = this.api.snapshot()
        const ids = snap.groups.map((g) => g.id)
        const oldIndex = ids.indexOf(drag.id)
        const targetIndex = ids.indexOf(group.id)
        if (oldIndex >= 0 && targetIndex >= 0) {
          const rect = header.getBoundingClientRect()
          const before = e.clientY < rect.top + rect.height / 2
          let at = targetIndex + (before ? 0 : 1)
          if (oldIndex < at) at--
          this.api.moveGroup(drag.id, at)
        }
      } else if (drag.kind === 'snippet') {
        const snap = this.api.snapshot()
        if (snap.sort !== 'custom') this.api.setSort('custom')
        this.api.moveSnippet(drag.id, gid, Number.MAX_SAFE_INTEGER)
      }
      this.clearDrag()
    })
    return header
  }

  private toggleGroup(groupId: string | null, collapsed: boolean): void {
    this.api.setGroupCollapsed(this.activeType, groupId, !collapsed)
  }

  private listRow(item: SnippetView, groupId: string | null): HTMLElement {
    const row = document.createElement('div')
    row.className = 'snippets-item'
    if (groupId !== null) row.classList.add('snippets-item--grouped')
    if (this.editing?.mode === 'edit' && this.editing.id === item.id) row.classList.add('snippets-item--active')
    row.dataset.snippetId = item.id
    row.dataset.snippetType = item.type
    row.dataset.snippetGroup = groupId ?? 'ungrouped'
    row.tabIndex = 0
    row.draggable = this.query.trim() === ''

    const main = document.createElement('div')
    main.className = 'snippets-item-main'
    const title = document.createElement('button')
    title.type = 'button'
    title.className = 'snippets-item-title ui-ellipsis'
    title.dataset.snippetsEdit = ''
    title.textContent = snippetTitle(item) || t('ui.snippets.untitled')
    title.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.openEditor(item)
    })
    main.append(title)
    if (item.type === 'js') {
      const status = document.createElement('span')
      status.className = 'snippets-badge'
      status.dataset.snippetsJsStatus = item.jsStatus
      const key =
        item.jsStatus === 'ready'
          ? 'ui.snippets.jsReady'
          : item.jsStatus === 'starting'
            ? 'ui.snippets.jsStarting'
            : item.jsStatus === 'error'
              ? 'ui.snippets.jsError'
              : item.jsStatus === 'untrusted'
                ? 'ui.snippets.jsUntrusted'
                : 'ui.snippets.jsOff'
      status.textContent = t(key)
      status.dataset.tip = t(key)
      main.append(status)
    }
    if (item.issues.length > 0) {
      const line = document.createElement('span')
      line.className = 'snippets-item-issue ui-ellipsis'
      line.dataset.bad = '1'
      line.textContent = snippetIssueText(item.issues[0]!)
      line.dataset.tip = item.issues.map(snippetIssueText).join(' / ')
      main.append(line)
    }

    const actions = document.createElement('div')
    actions.className = 'snippets-item-actions'
    const dup = iconButton('copy', 'copy', t('ui.snippets.duplicate'), 'snippetsDuplicate')
    dup.addEventListener('click', (e) => {
      e.stopPropagation()
      const r = this.api.duplicate(item.id)
      if (!r.ok) this.toast(r.issues.map(snippetIssueText).join(' / '), 'warn')
    })
    const del = iconButton('trash-2', 'trash-2', t('ui.snippets.delete'), 'snippetsDelete')
    del.addEventListener('click', (e) => {
      e.stopPropagation()
      this.api.remove(item.id)
    })
    actions.append(dup, del)

    const toggleLabel = document.createElement('label')
    toggleLabel.className = 'settings-toggle snippets-item-toggle'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.dataset.snippetsToggle = ''
    toggle.checked = item.enabled
    toggle.setAttribute('aria-label', t(item.enabled ? 'ui.snippets.disable' : 'ui.snippets.enable'))
    toggle.addEventListener('click', (e) => e.stopPropagation())
    toggle.addEventListener('change', () => {
      this.api.setEnabled(item.id, toggle.checked)
    })
    toggleLabel.append(toggle)

    row.append(main, actions, toggleLabel)
    if (this.api.snapshot().typeEnabled[item.type] === false) row.classList.add('snippets-item--muted')
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button, input, label')) return
      void this.openEditor(item)
    })
    row.addEventListener('dragstart', (e) => {
      this.drag = { kind: 'snippet', id: item.id }
      row.classList.add('snippets-dragging')
      e.dataTransfer?.setData('text/plain', item.id)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    })
    row.addEventListener('dragend', () => this.clearDrag())
    row.addEventListener('dragover', (e) => {
      if (this.drag?.kind !== 'snippet') return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      row.classList.add('snippets-drop')
    })
    row.addEventListener('dragleave', () => row.classList.remove('snippets-drop'))
    row.addEventListener('drop', (e) => {
      e.preventDefault()
      e.stopPropagation()
      row.classList.remove('snippets-drop')
      const drag = this.drag
      if (!drag || drag.kind !== 'snippet') return
      const snap = this.api.snapshot()
      const targetGroup = groupId
      const sections = snippetSections(snap.snippets, snap.groups, this.activeType, snap.sort)
      const section = sections.find((sec) => (sec.group?.id ?? null) === targetGroup)
      const ids = (section?.items ?? []).map((s) => s.id).filter((id) => id !== drag.id)
      const rect = row.getBoundingClientRect()
      const after = e.clientY > rect.top + rect.height / 2
      const at = Math.max(0, ids.indexOf(item.id))
      const index = at + (after ? 1 : 0)
      if (snap.sort !== 'custom') this.api.setSort('custom')
      this.api.moveSnippet(drag.id, targetGroup, index)
      this.clearDrag()
    })
    return row
  }

  private clearDrag(): void {
    this.drag = null
    for (const el of this.listEl.querySelectorAll('.snippets-dragging, .snippets-drop')) {
      el.classList.remove('snippets-dragging', 'snippets-drop')
    }
  }

  private onListKeydown(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const target = e.target as HTMLElement | null
    if (!target || target.matches('input, textarea')) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      void this.switchType(this.activeType === 'css' ? 'js' : 'css', true)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const els = [...this.listEl.querySelectorAll<HTMLElement>('.snippets-group-header, .snippets-item')]
      if (els.length === 0) return
      const cur = target.closest<HTMLElement>('.snippets-group-header, .snippets-item')
      const idx = cur ? els.indexOf(cur) : -1
      const next = e.key === 'ArrowDown' ? (idx + 1) % els.length : (idx - 1 + els.length) % els.length
      els[next]?.focus()
      return
    }
    if (e.key === 'Enter') {
      if (target.matches('button')) return
      const row = target.closest<HTMLElement>('.snippets-item')
      if (row) {
        const view = this.api.snapshot().snippets.find((s) => s.id === row.dataset.snippetId)
        if (view) {
          e.preventDefault()
          void this.openEditor(view)
        }
        return
      }
      const header = target.closest<HTMLElement>('.snippets-group-header')
      if (header) {
        e.preventDefault()
        const gid = header.dataset.snippetsGroup === 'ungrouped' ? null : header.dataset.snippetsGroup ?? null
        this.toggleGroup(gid, header.dataset.collapsed === '1')
      }
    }
  }

  private openSortMenu(anchorEl: HTMLElement): void {
    if (!this.deps.openMenu) return
    const snap = this.api.snapshot()
    const rows: Row[] = SNIPPET_SORT_MODES.map((mode) => ({
      id: `sort:${mode}`,
      label: `${t(SORT_LABEL[mode])}${snap.sort === mode ? ' ✓' : ''}`,
    }))
    this.deps.openMenu({
      rows,
      anchor: anchorEl.getBoundingClientRect(),
      title: t('ui.snippets.sortMenuTitle'),
      width: 220,
      searchable: false,
      trigger: anchorEl,
      onPick: (row) => {
        if (row.id.startsWith('sort:')) this.api.setSort(row.id.slice(5) as SnippetSortMode)
      },
    })
  }

  openMore(anchorEl: HTMLElement): void {
    if (!this.deps.openMenu) return
    const snap = this.api.snapshot()
    const rows: Row[] = [
      { id: 'import', label: t('ui.snippets.moreImport') },
      { id: 'overwrite', label: `${t('ui.snippets.importOverwrite')}${this.overwriteImport ? ' ✓' : ''}` },
      { id: 'export-json', label: t('ui.snippets.moreExportJson') },
      { id: 'export-zip', label: t('ui.snippets.exportZip') },
      ...(snap.backupCount > 0
        ? [{ id: 'restore-backup', label: t('ui.snippets.restoreBackup', { count: String(snap.backupCount) }) }]
        : []),
      { id: 'folder', label: t('ui.snippets.moreFolder') },
      { id: 'gist-import', label: t('ui.snippets.gistImport') },
      { id: 'gist-publish', label: t('ui.snippets.gistPublish') },
    ]
    this.deps.openMenu({
      rows,
      anchor: anchorEl.getBoundingClientRect(),
      title: t('ui.snippets.moreTitle'),
      width: 240,
      searchable: false,
      trigger: anchorEl,
      onPick: (row) => void this.runMoreAction(row.id),
    })
  }

  private async runMoreAction(id: string): Promise<void> {
    if (id === 'import') {
      this.importInput.click()
      return
    }
    if (id === 'overwrite') {
      this.overwriteImport = !this.overwriteImport
      this.toast(t(this.overwriteImport ? 'ui.snippets.overwriteOn' : 'ui.snippets.overwriteOff'), 'info')
      return
    }
    if (id === 'export-json') {
      this.onExportJson()
      return
    }
    if (id === 'export-zip') {
      this.onExportZip()
      return
    }
    if (id === 'restore-backup') {
      if (this.api.restoreBackup(0)) this.toast(t('ui.snippets.backupRestored'), 'ok')
      return
    }
    if (id === 'folder') {
      await this.openAux('folder')
      return
    }
    if (id === 'gist-import' || id === 'gist-publish') {
      await this.openAux(id as 'gist-import' | 'gist-publish')
    }
  }

  private async openAux(kind: 'folder' | 'gist-import' | 'gist-publish'): Promise<void> {
    if (!(await this.guardDirty())) return
    this.closeEditor()
    this.aux = kind
    this.gistPreview = null
    this.gistVisibility = null
    this.mobilePane = 'editor'
    this.paintPane()
    this.renderList()
    this.renderMain()
  }

  private closeAux(): void {
    this.aux = null
    this.gistPreview = null
    this.gistVisibility = null
    this.mobilePane = 'list'
    this.paintPane()
    this.renderList()
    this.renderMain()
  }

  private openEditor(item: SnippetView | null): void {
    void this.openEditorAsync(item)
  }

  private async openEditorAsync(item: SnippetView | null): Promise<void> {
    if (!(await this.guardDirty())) return
    this.closeEditor()
    this.aux = null
    if (item) {
      this.editing = {
        mode: 'edit',
        id: item.id,
        type: item.type,
        name: item.name,
        text: item.content,
        enabled: item.enabled,
        issues: item.issues.slice(),
        startName: item.name,
        startText: item.content,
        startEnabled: item.enabled,
        jsTrusted: item.jsTrusted,
      }
    } else {
      this.editing = {
        mode: 'new',
        type: this.activeType,
        name: '',
        text: '',
        enabled: true,
        issues: [],
        startName: '',
        startText: '',
        startEnabled: true,
        jsTrusted: false,
      }
    }
    this.mobilePane = 'editor'
    this.paintPane()
    this.renderList()
    this.renderMain()
    this.editorEl.querySelector<HTMLInputElement>('[data-snippets-name]')?.focus()
  }

  private closeEditor(): void {
    this.cmDisposed = true
    this.cm?.destroy()
    this.cm = null
    this.editing = null
    this.dirtyBadge = null
    this.api.previewCss(null)
  }

  private async backToList(): Promise<void> {
    if (!(await this.guardDirty())) return
    this.closeEditor()
    this.aux = null
    this.gistPreview = null
    this.gistVisibility = null
    this.mobilePane = 'list'
    this.paintPane()
    this.renderList()
    this.renderMain()
    this.focusList()
  }

  private renderMain(): void {
    this.editorEl.replaceChildren()
    this.editorEl.classList.toggle('snippets-editor--aux', this.aux !== null)
    if (this.aux) {
      this.renderAux()
      return
    }
    const edit = this.editing
    if (!edit) {
      const empty = document.createElement('div')
      empty.className = 'snippets-main-empty'
      const ico = document.createElement('span')
      ico.className = 'snippets-empty-icon'
      renderIcon(ico, 'lucide:braces', 'braces', 'lg')
      const text = document.createElement('p')
      text.className = 'settings-hint'
      text.textContent = t('ui.snippets.editorEmpty')
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'ui-btn snippets-empty-action'
      add.dataset.snippetsEmptyNew = ''
      add.textContent = t(this.activeType === 'css' ? 'ui.snippets.newCss' : 'ui.snippets.newJs')
      add.addEventListener('click', () => void this.openEditor(null))
      empty.append(ico, text, add)
      this.editorEl.append(empty)
      return
    }

    const back = iconButton('chevron-left', 'chevron-left', t('ui.snippets.backToList'), 'snippetsBack')
    back.classList.add('snippets-back')
    back.addEventListener('click', () => void this.backToList())
    const head = document.createElement('div')
    head.className = 'snippets-main-head'
    const title = document.createElement('h2')
    title.className = 'snippets-editor-title ui-ellipsis'
    title.textContent = t(
      edit.mode === 'new'
        ? edit.type === 'css'
          ? 'ui.snippets.newCss'
          : 'ui.snippets.newJs'
        : 'ui.snippets.editTitle',
    )
    const type = document.createElement('span')
    type.className = 'snippets-badge'
    type.textContent = edit.type.toUpperCase()
    this.dirtyBadge = document.createElement('span')
    this.dirtyBadge.className = 'snippets-badge snippets-dirty'
    this.dirtyBadge.dataset.snippetsDirty = ''
    this.dirtyBadge.textContent = t('ui.snippets.dirtyLabel')
    this.dirtyBadge.hidden = !this.hasUnsaved()
    head.append(back, title, type)
    if (edit.mode === 'edit' && edit.type === 'js' && edit.id) {
      const trustLabel = document.createElement('label')
      trustLabel.className = 'settings-toggle snippets-trust'
      const trust = document.createElement('input')
      trust.type = 'checkbox'
      trust.dataset.snippetsTrust = ''
      trust.checked = edit.jsTrusted
      trust.disabled = edit.text.trim() === ''
      trust.addEventListener('change', () => {
        edit.jsTrusted = trust.checked
        if (edit.id) this.api.setJsTrust(edit.id, trust.checked)
        this.toast(t(trust.checked ? 'ui.snippets.jsTrusted' : 'ui.snippets.jsUntrustedToast'), 'info')
      })
      const trustText = document.createElement('span')
      trustText.textContent = t('ui.snippets.trustJsShort')
      trustLabel.append(trust, trustText)
      head.append(trustLabel)
    }
    head.append(this.dirtyBadge)

    const nameInput = document.createElement('input')
    nameInput.className = 'ui-field snippets-name'
    nameInput.type = 'text'
    nameInput.dataset.snippetsName = ''
    nameInput.placeholder = t('ui.snippets.namePlaceholder')
    nameInput.setAttribute('aria-label', t('ui.snippets.namePlaceholder'))
    nameInput.value = edit.name
    nameInput.addEventListener('input', () => {
      edit.name = nameInput.value
      this.refreshIssues()
      this.paintDirty()
    })

    const cmHost = document.createElement('div')
    cmHost.className = 'snippets-cm'
    cmHost.dataset.snippetsEditorHost = ''
    const issuesEl = document.createElement('div')
    issuesEl.className = 'snippets-issues'
    issuesEl.dataset.snippetsIssues = ''
    const footer = document.createElement('div')
    footer.className = 'snippets-editor-footer'
    const left = document.createElement('div')
    left.className = 'snippets-footer-left'
    const format = document.createElement('button')
    format.type = 'button'
    format.className = 'ui-btn'
    format.dataset.snippetsFormat = ''
    format.textContent = t('ui.snippets.format')
    format.addEventListener('click', () => {
      const formatted = formatSnippetContent(edit.type, edit.text)
      edit.text = formatted
      if (this.cm) this.cm.dispatch({ changes: { from: 0, to: this.cm.state.doc.length, insert: formatted } })
      this.refreshIssues()
      this.applyCssPreview()
      this.paintDirty()
      this.toast(t('ui.snippets.formatted'), 'info')
    })
    left.append(format)
    if (edit.type === 'css') {
      const previewLabel = document.createElement('label')
      previewLabel.className = 'settings-toggle snippets-preview-toggle'
      const previewBox = document.createElement('input')
      previewBox.type = 'checkbox'
      previewBox.dataset.snippetsPreviewToggle = ''
      previewBox.checked = this.previewEnabled
      previewBox.addEventListener('change', () => {
        this.previewEnabled = previewBox.checked
        this.applyCssPreview()
      })
      const previewText = document.createElement('span')
      previewText.textContent = t('ui.snippets.previewLabel')
      previewLabel.append(previewBox, previewText)
      left.append(previewLabel)
    }
    const right = document.createElement('div')
    right.className = 'snippets-footer-right'
    const done = document.createElement('button')
    done.type = 'button'
    done.className = 'ui-btn'
    done.dataset.snippetsCancel = ''
    done.textContent = t('ui.snippets.cancel')
    done.addEventListener('click', () => {
      void (async () => {
        if (!(await this.guardDirty())) return
        this.closeEditor()
        this.mobilePane = 'list'
        this.paintPane()
        this.renderList()
        this.renderMain()
      })()
    })
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'ui-btn snippets-save'
    save.dataset.snippetsSave = ''
    save.textContent = t('ui.snippets.save')
    save.addEventListener('click', () => this.saveEditor())
    right.append(done, save)
    if (edit.mode === 'edit' && edit.id) {
      const del = iconButton('trash-2', 'trash-2', t('ui.snippets.delete'), 'snippetsEditorDelete')
      del.classList.add('snippets-danger')
      del.addEventListener('click', () => {
        if (!edit.id) return
        this.api.remove(edit.id)
        this.closeEditor()
        this.mobilePane = 'list'
        this.paintPane()
        this.renderEditorListAndMain()
      })
      left.prepend(del)
    }
    footer.append(left, right)
    this.editorEl.append(head, nameInput, cmHost, issuesEl, footer)
    this.mountCodeMirror(cmHost, edit)
    this.paintIssues()
    this.applyCssPreview()
  }

  private renderEditorListAndMain(): void {
    this.renderList()
    this.renderMain()
  }

  private mountCodeMirror(host: HTMLElement, edit: EditState): void {
    this.cmDisposed = false
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: edit.text,
        extensions: [
          EditorView.lineWrapping,
          lineNumbers(),
          highlightActiveLineGutter(),
          drawSelection(),
          bracketMatching(),
          indentOnInput(),
          closeBrackets(),
          syntaxHighlighting(codeHighlightStyle),
          search({ top: true }),
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            indentWithTab,
          ]),
          this.langSlot.of([]),
          cmTheme,
          EditorView.updateListener.of((update) => {
            if (this.cmDisposed || !update.docChanged) return
            edit.text = update.state.doc.toString()
            this.refreshIssues()
            this.applyCssPreview()
            this.paintDirty()
          }),
        ],
      }),
    })
    this.cm = view
    const type = edit.type
    void loadLanguage(type).then((ext) => {
      if (this.cmDisposed || this.cm !== view) return
      view.dispatch({ effects: this.langSlot.reconfigure(ext) })
    })
  }

  private paintDirty(): void {
    if (!this.dirtyBadge) return
    this.dirtyBadge.hidden = !this.hasUnsaved()
  }

  private refreshIssues(): void {
    const edit = this.editing
    if (!edit) return
    edit.issues = snippetIssues({ type: edit.type, name: edit.name, content: edit.text })
    this.paintIssues()
  }

  private applyCssPreview(): void {
    const edit = this.editing
    if (!edit || edit.type !== 'css' || !this.previewEnabled) {
      if (edit?.type === 'css') this.api.previewCss(null)
      return
    }
    if (edit.issues.length > 0) {
      this.api.previewCss(null)
      return
    }
    this.api.previewCss(edit.text)
  }

  private paintIssues(): void {
    const edit = this.editing
    const issuesEl = this.editorEl.querySelector<HTMLElement>('[data-snippets-issues]')
    if (!edit || !issuesEl) return
    issuesEl.replaceChildren(
      ...edit.issues.map((issue) => {
        const p = document.createElement('p')
        p.className = 'settings-hint'
        p.dataset.bad = '1'
        p.textContent = snippetIssueText(issue)
        return p
      }),
    )
    issuesEl.hidden = edit.issues.length === 0
  }

  private saveEditor(): void {
    const edit = this.editing
    if (!edit) return
    const result = edit.mode === 'new'
      ? this.api.create({ name: edit.name, type: edit.type, content: edit.text, enabled: edit.enabled })
      : edit.id
        ? this.api.update(edit.id, { name: edit.name, content: edit.text })
        : { ok: false as const, issues: [{ code: 'snippet-id' as const }] }
    if (!result.ok) {
      edit.issues = result.issues
      this.paintIssues()
      return
    }
    this.toast(t(edit.mode === 'new' ? 'ui.snippets.created' : 'ui.snippets.saved'), 'ok')
    this.closeEditor()
    this.mobilePane = 'list'
    this.paintPane()
    this.renderList()
    this.renderMain()
  }

  private async onImportFile(): Promise<void> {
    const file = this.importInput.files?.[0]
    this.importInput.value = ''
    if (!file) return
    const mode: SnippetImportMode = this.overwriteImport ? 'overwrite' : 'merge'
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
      if (file.size > SNIPPETS_ZIP_MAX) {
        this.toast(`${t('ui.snippets.importFailed')}: ${snippetIssueText({ code: 'zip-size', detail: String(file.size) })}`, 'warn')
        return
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = await parseSnippetsZip(bytes)
        if (!parsed.ok) {
          this.toast(`${t('ui.snippets.importFailed')}: ${parsed.issues.map(snippetIssueText).join(' / ')}`, 'warn')
          return
        }
        this.reportImport(this.api.importBundle(serializeSnippetsBundle(parsed.snippets), mode, { revokeTrust: true }))
      } catch {
        this.toast(t('ui.snippets.importFailed'), 'warn')
      }
      return
    }
    let text = ''
    try {
      text = await file.text()
    } catch {
      this.toast(t('ui.snippets.importFailed'), 'warn')
      return
    }
    this.reportImport(this.api.importBundle(text, mode, { revokeTrust: true }))
  }

  private reportImport(r: ReturnType<SnippetApi['importBundle']>): void {
    if (!r.ok) {
      this.toast(`${t('ui.snippets.importFailed')}: ${(r.issues ?? []).map(snippetIssueText).join(' / ')}`, 'warn')
      return
    }
    const base = t('ui.snippets.imported', { added: String(r.added ?? 0), updated: String(r.updated ?? 0) })
    this.toast(r.backup ? `${base} · ${t('ui.snippets.backupNotice')}` : base, 'ok')
  }

  private onExportJson(): void {
    this.download(new Blob([this.api.exportBundle()], { type: 'application/json' }), 'qua-snippets.json')
  }

  private onExportZip(): void {
    try {
      const bytes = createSnippetsZip(this.api.snapshot().snippets)
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      this.download(new Blob([copy], { type: 'application/zip' }), 'qua-snippets.zip')
    } catch {
      this.toast(t('ui.snippets.exportZipFailed'), 'warn')
    }
  }

  private download(blob: Blob, filename: string): void {
    const url = createBlobUrl(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    setTimeout(() => revokeBlobUrl(url), 0)
  }

  /* ------------------------------------------------------------ 辅助视图（文件夹 / Gist） */

  private renderAux(): void {
    const kind = this.aux
    if (!kind) return
    const head = document.createElement('div')
    head.className = 'snippets-main-head'
    const back = iconButton('chevron-left', 'chevron-left', t('ui.snippets.backToList'), 'snippetsBack')
    back.classList.add('snippets-back')
    back.addEventListener('click', () => this.closeAux())
    const title = document.createElement('h2')
    title.className = 'snippets-editor-title ui-ellipsis'
    title.textContent = t(
      kind === 'folder'
        ? 'ui.snippets.folderTitle'
        : kind === 'gist-import'
          ? 'ui.snippets.gistImport'
          : 'ui.snippets.gistPublish',
    )
    head.append(back, title)
    const body = document.createElement('div')
    body.className = 'snippets-aux-body'
    this.editorEl.append(head, body)
    if (kind === 'folder') this.renderFolderAux(body)
    else if (kind === 'gist-import') this.renderGistImportAux(body)
    else this.renderGistPublishAux(body)
  }

  private renderFolderAux(host: HTMLElement): void {
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.snippets.folderHint')
    const controls = document.createElement('div')
    controls.className = 'snippets-subsec-actions'
    const choose = document.createElement('button')
    choose.type = 'button'
    choose.className = 'ui-btn'
    choose.dataset.snippetsFolderChoose = ''
    choose.textContent = t('ui.snippets.folderChoose')
    choose.addEventListener('click', () => void this.pickFolder())
    const stop = document.createElement('button')
    stop.type = 'button'
    stop.className = 'ui-btn'
    stop.dataset.snippetsFolderStop = ''
    stop.textContent = t('ui.snippets.folderStop')
    stop.hidden = this.folderHandle === null
    stop.addEventListener('click', () => {
      this.stopFolderWatch(true)
      this.renderMain()
    })
    controls.append(choose, stop)
    const status = document.createElement('p')
    status.className = 'settings-hint'
    status.dataset.snippetsFolderStatus = ''
    status.textContent = this.folderHandle
      ? t('ui.snippets.folderWatching', { name: this.folderName, count: String(this.folderIds.size), skipped: '' })
      : t('ui.snippets.folderNone')
    host.append(hint, controls, status)
  }

  private async pickFolder(): Promise<void> {
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FsDirHandle> }).showDirectoryPicker
    if (typeof picker === 'function') {
      try {
        const handle = await picker()
        await this.startFolderWatch(handle)
        return
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'AbortError') return
        this.toast(t('ui.snippets.folderFailed', { reason: String(error) }), 'warn')
        return
      }
    }
    this.folderInput.click()
  }

  private async startFolderWatch(handle: FsDirHandle): Promise<void> {
    this.stopFolderWatch(false)
    this.folderHandle = handle
    this.folderName = handle.name
    this.folderIds = new Set<string>()
    try {
      const scan = await this.scanDirHandle(handle, '')
      this.applyFolderScan(scan, true)
      this.folderTimer = window.setInterval(() => void this.pollFolder(), 5000)
    } catch (error) {
      this.toast(t('ui.snippets.folderFailed', { reason: String(error) }), 'warn')
      this.folderHandle = null
    }
    if (this.aux === 'folder') this.renderMain()
  }

  private async pollFolder(): Promise<void> {
    if (!this.folderHandle || this.folderBusy) return
    this.folderBusy = true
    try {
      const scan = await this.scanDirHandle(this.folderHandle, '')
      this.applyFolderScan(scan, true)
      if (this.aux === 'folder') this.renderMain()
    } catch (error) {
      this.toast(t('ui.snippets.folderFailed', { reason: String(error) }), 'warn')
    } finally {
      this.folderBusy = false
    }
  }

  private stopFolderWatch(updateStatus: boolean): void {
    if (this.folderTimer !== null) {
      window.clearInterval(this.folderTimer)
      this.folderTimer = null
    }
    this.folderHandle = null
    this.folderBusy = false
    if (updateStatus) {
      this.folderIds = new Set<string>()
      this.folderName = ''
    }
  }

  private async scanDirHandle(dir: FsDirHandle, prefix: string): Promise<FolderScan> {
    const out: FolderScan = { items: [], skipped: 0 }
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') {
        if (entry.name.startsWith('.')) continue
        const sub = await this.scanDirHandle(entry, `${prefix}${entry.name}/`)
        out.items.push(...sub.items)
        out.skipped += sub.skipped
        continue
      }
      await this.collectFolderFile(entry.name, `${prefix}${entry.name}`, await entry.getFile(), out)
    }
    return out
  }

  private async collectFolderFile(fileName: string, relativePath: string, file: File, out: FolderScan): Promise<void> {
    const lower = fileName.toLowerCase()
    const type: SnippetType | null = lower.endsWith('.css') ? 'css' : lower.endsWith('.js') ? 'js' : null
    if (!type) return
    if (file.size > (type === 'css' ? SNIPPET_CSS_MAX : SNIPPET_JS_MAX)) {
      out.skipped++
      return
    }
    try {
      const content = await file.text()
      const name = relativePath.slice(0, 120)
      const issues = snippetIssues({ type, name, content })
      if (issues.length > 0) {
        out.skipped++
        return
      }
      out.items.push({ id: snippetFolderId(type, relativePath), name, type, content, enabled: true })
    } catch {
      out.skipped++
    }
  }

  private async onFolderFilesPicked(): Promise<void> {
    const files = Array.from(this.folderInput.files ?? [])
    this.folderInput.value = ''
    if (files.length === 0) return
    const out: FolderScan = { items: [], skipped: 0 }
    this.folderName = files[0]?.webkitRelativePath?.split('/')[0] ?? 'folder'
    for (const file of files) {
      const path = file.webkitRelativePath || file.name
      const lower = file.name.toLowerCase()
      const type: SnippetType | null = lower.endsWith('.css') ? 'css' : lower.endsWith('.js') ? 'js' : null
      if (!type) continue
      if (file.size > (type === 'css' ? SNIPPET_CSS_MAX : SNIPPET_JS_MAX)) {
        out.skipped++
        continue
      }
      try {
        const content = await file.text()
        const name = path.slice(0, 120)
        const issues = snippetIssues({ type, name, content })
        if (issues.length > 0) {
          out.skipped++
          continue
        }
        out.items.push({ id: snippetFolderId(type, path), name, type, content, enabled: true })
      } catch {
        out.skipped++
      }
    }
    this.applyFolderScan(out, false)
    if (this.aux === 'folder') this.renderMain()
  }

  private applyFolderScan(scan: FolderScan, watching: boolean): void {
    const result = this.api.importBundle(serializeSnippetsBundle(scan.items), 'merge')
    if (!result.ok) {
      this.toast(t('ui.snippets.folderFailed', { reason: (result.issues ?? []).map(snippetIssueText).join(' / ') }), 'warn')
      return
    }
    const nextIds = new Set(scan.items.map((s) => s.id))
    for (const oldId of this.folderIds) {
      if (!nextIds.has(oldId)) this.api.remove(oldId)
    }
    this.folderIds = nextIds
    const skipped = scan.skipped > 0 ? t('ui.snippets.folderSkipped', { count: String(scan.skipped) }) : ''
    this.toast(
      t(watching ? 'ui.snippets.folderWatching' : 'ui.snippets.folderSnapshot', {
        name: this.folderName,
        count: String(scan.items.length),
        skipped,
      }),
      'info',
    )
  }

  /* ------------------------------------------------------------ Gist */

  private renderGistImportAux(host: HTMLElement): void {
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.snippets.gistImportHint')
    const row = document.createElement('div')
    row.className = 'snippets-gist-row'
    const input = document.createElement('input')
    input.className = 'ui-field'
    input.type = 'text'
    input.dataset.snippetsGistUrl = ''
    input.placeholder = t('ui.snippets.gistUrlPlaceholder')
    input.setAttribute('aria-label', t('ui.snippets.gistUrlPlaceholder'))
    const fetchBtn = document.createElement('button')
    fetchBtn.type = 'button'
    fetchBtn.className = 'ui-btn'
    fetchBtn.dataset.snippetsGistFetch = ''
    fetchBtn.textContent = t('ui.snippets.gistFetch')
    row.append(input, fetchBtn)
    const status = document.createElement('p')
    status.className = 'settings-hint'
    status.dataset.snippetsGistStatus = ''
    const previewEl = document.createElement('div')
    previewEl.className = 'snippets-gist-preview-box'
    previewEl.dataset.snippetsGistPreview = ''
    const confirm = document.createElement('button')
    confirm.type = 'button'
    confirm.className = 'ui-btn snippets-save'
    confirm.dataset.snippetsGistImportConfirm = ''
    confirm.textContent = t('ui.snippets.gistImportConfirm')
    confirm.disabled = true

    const showError = (text: string): void => {
      status.dataset.bad = '1'
      status.textContent = text
      previewEl.replaceChildren()
      confirm.disabled = true
      this.gistPreview = null
    }

    const fetchNow = async (): Promise<void> => {
      const gistId = parseGistId(input.value)
      if (gistId === null) {
        showError(t('ui.snippets.gistInvalidId'))
        return
      }
      if (!this.deps.gistFetch) {
        showError(t('ui.snippets.gistUnsupported'))
        return
      }
      if (this.gistBusy) return
      this.gistBusy = true
      fetchBtn.disabled = true
      delete status.dataset.bad
      status.textContent = t('ui.snippets.gistFetching')
      try {
        const raw = await this.deps.gistFetch(gistId)
        const result = gistFetchOutcome(raw)
        if (!result.ok) {
          const keys: Record<string, MsgId> = {
            'bad-id': 'ui.snippets.gistInvalidId',
            'not-found': 'ui.snippets.gistNotFound',
            'rate-limit': 'ui.snippets.gistRateLimit',
            'too-large': 'ui.snippets.gistTooLarge',
            timeout: 'ui.snippets.gistTimeout',
            network: 'ui.snippets.gistNetwork',
            server: 'ui.snippets.gistServer',
            unsupported: 'ui.snippets.gistUnsupported',
          }
          showError(t(keys[result.code] ?? 'ui.snippets.gistNetwork'))
          return
        }
        const parsed = parseGistResponse(result.text, gistId, this.api.snapshot().snippets)
        if (!parsed.ok) {
          showError(`${t('ui.snippets.gistParseFailed')}: ${parsed.issues.map(snippetIssueText).join(' / ')}`)
          return
        }
        this.gistPreview = parsed.preview
        delete status.dataset.bad
        status.textContent = t('ui.snippets.gistFetched', { count: String(parsed.preview.items.length) })
        this.paintGistPreview(previewEl, parsed.preview)
        confirm.disabled = parsed.preview.items.length === 0
      } catch {
        showError(t('ui.snippets.gistNetwork'))
      } finally {
        this.gistBusy = false
        fetchBtn.disabled = false
      }
    }
    fetchBtn.addEventListener('click', () => void fetchNow())
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void fetchNow()
      }
    })
    confirm.addEventListener('click', () => {
      const preview = this.gistPreview
      if (!preview || preview.items.length === 0) return
      const r = this.api.importBundle(serializeSnippetsBundle(preview.snippets), 'merge', { revokeTrust: true })
      if (!r.ok) {
        showError(`${t('ui.snippets.importFailed')}: ${(r.issues ?? []).map(snippetIssueText).join(' / ')}`)
        return
      }
      this.toast(
        `${t('ui.snippets.imported', { added: String(r.added ?? 0), updated: String(r.updated ?? 0) })} · ${t('ui.snippets.gistJsUntrusted')}`,
        'ok',
      )
      this.gistPreview = null
      previewEl.replaceChildren()
      confirm.disabled = true
      status.textContent = t('ui.snippets.gistImported')
    })
    host.append(hint, row, status, previewEl, confirm)
  }

  private paintGistPreview(host: HTMLElement, preview: GistImportPreview): void {
    host.replaceChildren()
    const summary = document.createElement('p')
    summary.className = 'settings-hint'
    const bits = [t('ui.snippets.gistPreviewSummary', { count: String(preview.items.length), skipped: String(preview.skipped.length) })]
    if (preview.description !== '') bits.push(preview.description)
    if (preview.public !== undefined) bits.push(t(preview.public ? 'ui.snippets.gistPublic' : 'ui.snippets.gistSecret'))
    summary.textContent = bits.join(' · ')
    host.append(summary)
    for (const item of preview.items) {
      const row = document.createElement('div')
      row.className = 'snippets-gist-item'
      row.dataset.gistItemId = item.id
      const head = document.createElement('div')
      head.className = 'snippets-badges'
      const badge = document.createElement('span')
      badge.className = 'snippets-badge'
      badge.textContent = t(item.action === 'update' ? 'ui.snippets.gistActionUpdate' : 'ui.snippets.gistActionNew')
      const typeBadge = document.createElement('span')
      typeBadge.className = 'snippets-badge'
      typeBadge.textContent = item.type.toUpperCase()
      const name = document.createElement('span')
      name.className = 'snippets-gist-item-name'
      name.textContent = `${item.name || t('ui.snippets.untitled')} · ${item.filename}`
      head.append(badge, typeBadge, name)
      const pre = document.createElement('pre')
      pre.className = 'snippets-gist-preview'
      pre.textContent = item.content.length > 600 ? `${item.content.slice(0, 600)}\n…` : item.content
      row.append(head, pre)
      host.append(row)
    }
    for (const skip of preview.skipped) {
      const line = document.createElement('p')
      line.className = 'settings-hint'
      line.dataset.bad = '1'
      const why = skip.issues && skip.issues.length > 0
        ? skip.issues.map(snippetIssueText).join(' / ')
        : t(`ui.snippets.gistSkip.${skip.reason}` as MsgId)
      line.textContent = `${skip.filename}: ${why}`
      host.append(line)
    }
  }

  private renderGistPublishAux(host: HTMLElement): void {
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.snippets.gistPublishHint')
    const snap = this.api.snapshot()
    const selected = new Set<string>()
    const list = document.createElement('div')
    list.className = 'snippets-gist-pick-list'
    if (snap.snippets.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.textContent = t('ui.snippets.emptyCss')
      list.append(empty)
    }
    for (const s of snap.snippets) {
      const label = document.createElement('label')
      label.className = 'settings-toggle snippets-gist-pick'
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.dataset.snippetsGistPick = s.id
      const text = document.createElement('span')
      text.textContent = `${s.type.toUpperCase()} · ${snippetTitle(s) || t('ui.snippets.untitled')}`
      label.append(box, text)
      list.append(label)
      box.addEventListener('change', () => {
        if (box.checked) selected.add(s.id)
        else selected.delete(s.id)
        recompute()
      })
    }
    const visRow = document.createElement('div')
    visRow.className = 'snippets-subsec-actions'
    const visLabel = document.createElement('span')
    visLabel.className = 'snippets-sort-label'
    visLabel.textContent = t('ui.snippets.gistVisibility')
    const visButtons = new Map<'public' | 'secret', HTMLButtonElement>()
    for (const v of ['public', 'secret'] as const) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn snippets-sort-btn'
      b.dataset.snippetsGistVisibility = v
      b.textContent = t(v === 'public' ? 'ui.snippets.gistPublic' : 'ui.snippets.gistSecret')
      b.setAttribute('aria-pressed', 'false')
      b.addEventListener('click', () => {
        this.gistVisibility = v
        for (const [key, btn] of visButtons) {
          btn.classList.toggle('snippets-sort-btn--on', key === v)
          btn.setAttribute('aria-pressed', String(key === v))
        }
        recompute()
      })
      visButtons.set(v, b)
      visRow.append(b)
    }
    visRow.prepend(visLabel)
    const summary = document.createElement('p')
    summary.className = 'settings-hint'
    summary.dataset.snippetsGistPublishSummary = ''
    const output = document.createElement('textarea')
    output.className = 'ui-field snippets-gist-text'
    output.rows = 7
    output.readOnly = true
    output.dataset.snippetsGistOutput = ''
    const confirmLabel = document.createElement('label')
    confirmLabel.className = 'settings-toggle snippets-gist-confirm'
    const confirmBox = document.createElement('input')
    confirmBox.type = 'checkbox'
    confirmBox.dataset.snippetsGistConfirm = ''
    const confirmText = document.createElement('span')
    confirmText.textContent = t('ui.snippets.gistConfirmManual')
    confirmLabel.append(confirmBox, confirmText)
    const submit = document.createElement('button')
    submit.type = 'button'
    submit.className = 'ui-btn snippets-save'
    submit.dataset.snippetsGistManualSubmit = ''
    submit.textContent = t('ui.snippets.gistManualSubmit')
    submit.disabled = true
    const recompute = (): void => {
      const items = snap.snippets.filter((s) => selected.has(s.id))
      const vis = this.gistVisibility
      const visText = vis
        ? t(vis === 'public' ? 'ui.snippets.gistPublic' : 'ui.snippets.gistSecret')
        : t('ui.snippets.gistVisibilityUnset')
      summary.textContent = t('ui.snippets.gistPublishSummary', { count: String(items.length), visibility: visText })
      output.value = items.length > 0 ? serializeSnippetsBundle(items) : ''
      submit.disabled = !(items.length > 0 && vis !== null && confirmBox.checked)
    }
    confirmBox.addEventListener('change', recompute)
    submit.addEventListener('click', () => {
      const textValue = output.value
      const vis = this.gistVisibility
      if (textValue === '' || vis === null || !confirmBox.checked) return
      const open = (): void => {
        window.open(GIST_NEW_URL, '_blank', 'noopener,noreferrer')
        this.toast(t('ui.snippets.gistManualOpened', {
          visibility: vis === 'public' ? t('ui.snippets.gistPublic') : t('ui.snippets.gistSecret'),
        }), 'info')
      }
      const clip = navigator.clipboard
      if (clip && typeof clip.writeText === 'function') {
        void clip.writeText(textValue).then(
          () => {
            this.toast(t('ui.snippets.gistCopied'), 'ok')
            open()
          },
          () => {
            this.toast(t('ui.snippets.gistCopyFailed'), 'warn')
            open()
          },
        )
      } else {
        this.toast(t('ui.snippets.gistCopyFailed'), 'warn')
        open()
      }
    })
    recompute()
    host.append(hint, list, visRow, summary, output, confirmLabel, submit)
  }
}

function gistFetchOutcome(raw: unknown): { ok: true; text: string } | { ok: false; code: string } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as { ok?: unknown; text?: unknown; code?: unknown }
    if (r.ok === true && typeof r.text === 'string') return { ok: true, text: r.text }
    if (r.ok === false) return { ok: false, code: typeof r.code === 'string' ? r.code : 'network' }
  }
  return { ok: false, code: 'network' }
}
