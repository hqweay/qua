/**
 * 设置 → 代码片段：分组/折叠、拖拽排序、多种排序、键盘导航、编辑/格式化/实时预览、
 * 启停/信任、导入导出、用户主动选择文件夹的监听，以及不联网的 Gist 导入/发布入口。
 *
 * 面只消费 `SnippetApi`（装配层实现）；持久化、安全校验、样式注入与 Worker 沙箱都在装配层。
 */
import '../../styles/snippets.css'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, type LanguageSupport } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { search, searchKeymap } from '@codemirror/search'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { themeIssueText } from '../../core/infra/theme.ts'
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
import type { SnippetApi, SnippetImportMode, SnippetSnapshot, SnippetView } from '../../core/snippets/api.ts'
import { codeHighlightStyle } from '../../view/editor/code-highlight.ts'

export interface SnippetsPanelDeps {
  snippets: SnippetApi
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 桌面壳的固定 GitHub Gist 读取通道；web 无此格（CSP 禁止外网） */
  gistFetch?: (id: string) => Promise<unknown>
}

interface EditState {
  mode: 'new' | 'edit'
  id?: string
  type: SnippetType
  name: string
  text: string
  enabled: boolean
  issues: SnippetIssue[]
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
    fontSize: 'var(--ui-fs-sm)',
    backgroundColor: 'var(--ui-code-bg)',
    color: 'var(--ui-text)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--ui-font-mono)',
    lineHeight: 'var(--ui-lh-tight)',
    maxHeight: 'var(--ui-code-max-h)',
    overflow: 'auto',
  },
  '.cm-content': { padding: 'var(--ui-gap-4) 0' },
  '.cm-gutters': {
    backgroundColor: 'var(--ui-surface)',
    backgroundImage: 'linear-gradient(var(--ui-code-bg), var(--ui-code-bg))',
    color: 'var(--ui-text-tertiary)',
  },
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

export class SnippetsPanel {
  readonly root: HTMLElement
  private readonly api: SnippetApi
  private readonly toast: SnippetsPanelDeps['toast']
  private readonly gistFetch: SnippetsPanelDeps['gistFetch']
  private readonly unsubscribe: () => void
  private activeType: SnippetType = 'css'
  private query = ''
  private editing: EditState | null = null
  private cm: EditorView | null = null
  private cmDisposed = false
  private readonly langSlot = new Compartment()
  private readonly typeTabs: Record<SnippetType, HTMLButtonElement>
  private readonly typeToggles: Record<SnippetType, HTMLInputElement>
  private readonly typeToggleLabels: Record<SnippetType, HTMLElement>
  private readonly newBtn: HTMLButtonElement
  private readonly groupAddBtn: HTMLButtonElement
  private readonly sortButtons = new Map<SnippetSortMode, HTMLButtonElement>()
  private readonly importInput: HTMLInputElement
  private readonly importOverwrite: HTMLInputElement
  private readonly restoreBackupBtn: HTMLButtonElement
  private readonly searchInput: HTMLInputElement
  private readonly listEl: HTMLElement
  private readonly editorEl: HTMLElement
  private readonly hintEl: HTMLElement
  private drag: { kind: 'snippet' | 'group'; id: string } | null = null
  private renamingGroupId: string | null = null

  private readonly folderStatus: HTMLElement
  private readonly folderStopBtn: HTMLButtonElement
  private readonly folderInput: HTMLInputElement
  private folderHandle: FsDirHandle | null = null
  private folderTimer: number | null = null
  private folderIds = new Set<string>()
  private folderName = ''
  private folderBusy = false

  private readonly gistPanel: HTMLElement
  private gistMode: 'import' | 'publish' | null = null
  private gistPreview: GistImportPreview | null = null
  private gistVisibility: 'public' | 'secret' | null = null
  private gistBusy = false

  constructor(deps: SnippetsPanelDeps) {
    this.api = deps.snippets
    this.toast = deps.toast
    this.gistFetch = deps.gistFetch
    this.root = document.createElement('section')
    this.root.className = 'settings-sec settings-snippets'
    this.root.dataset.settings = 'snippets'

    this.hintEl = document.createElement('p')
    this.hintEl.className = 'settings-hint'
    this.hintEl.textContent = t('ui.snippets.hint')

    const toolbar = document.createElement('div')
    toolbar.className = 'snippets-toolbar'
    const tabs = document.createElement('div')
    tabs.className = 'snippets-tabs'
    this.typeTabs = { css: this.typeTab('css'), js: this.typeTab('js') }
    tabs.append(this.typeTabs.css, this.typeTabs.js)

    const toggles = document.createElement('div')
    toggles.className = 'snippets-type-toggles'
    this.typeToggleLabels = { css: document.createElement('label'), js: document.createElement('label') }
    this.typeToggles = { css: this.typeToggle('css'), js: this.typeToggle('js') }
    toggles.append(this.typeToggleLabels.css, this.typeToggleLabels.js)

    const actions = document.createElement('div')
    actions.className = 'snippets-actions'
    this.newBtn = document.createElement('button')
    this.newBtn.type = 'button'
    this.newBtn.className = 'ui-btn'
    this.newBtn.dataset.snippetsNew = ''
    this.newBtn.addEventListener('click', () => this.openEditor(null))
    this.groupAddBtn = document.createElement('button')
    this.groupAddBtn.type = 'button'
    this.groupAddBtn.className = 'ui-btn'
    this.groupAddBtn.dataset.snippetsGroupAdd = ''
    this.groupAddBtn.textContent = t('ui.snippets.newGroup')
    this.groupAddBtn.addEventListener('click', () => this.addGroup())
    this.importInput = document.createElement('input')
    this.importInput.type = 'file'
    this.importInput.accept = '.json,.zip,application/json,application/zip'
    this.importInput.hidden = true
    this.importInput.dataset.snippetsImportFile = ''
    this.importInput.addEventListener('change', () => void this.onImportFile())
    const importBtn = document.createElement('button')
    importBtn.type = 'button'
    importBtn.className = 'ui-btn'
    importBtn.dataset.snippetsImport = ''
    importBtn.textContent = t('ui.snippets.import')
    importBtn.addEventListener('click', () => this.importInput.click())
    const overwriteLabel = document.createElement('label')
    overwriteLabel.className = 'settings-toggle snippets-import-overwrite'
    this.importOverwrite = document.createElement('input')
    this.importOverwrite.type = 'checkbox'
    this.importOverwrite.dataset.snippetsImportOverwrite = ''
    const overwriteText = document.createElement('span')
    overwriteText.textContent = t('ui.snippets.importOverwrite')
    overwriteLabel.append(this.importOverwrite, overwriteText)
    const exportBtn = document.createElement('button')
    exportBtn.type = 'button'
    exportBtn.className = 'ui-btn'
    exportBtn.dataset.snippetsExport = ''
    exportBtn.textContent = t('ui.snippets.export')
    exportBtn.addEventListener('click', () => this.onExport())
    const exportZipBtn = document.createElement('button')
    exportZipBtn.type = 'button'
    exportZipBtn.className = 'ui-btn'
    exportZipBtn.dataset.snippetsExportZip = ''
    exportZipBtn.textContent = t('ui.snippets.exportZip')
    exportZipBtn.addEventListener('click', () => this.onExportZip())
    this.restoreBackupBtn = document.createElement('button')
    this.restoreBackupBtn.type = 'button'
    this.restoreBackupBtn.className = 'ui-btn'
    this.restoreBackupBtn.dataset.snippetsRestoreBackup = ''
    this.restoreBackupBtn.hidden = true
    this.restoreBackupBtn.addEventListener('click', () => {
      if (this.api.restoreBackup(0)) this.toast?.(t('ui.snippets.backupRestored'), 'ok')
    })
    actions.append(
      this.newBtn,
      this.groupAddBtn,
      this.importInput,
      importBtn,
      overwriteLabel,
      exportBtn,
      exportZipBtn,
      this.restoreBackupBtn,
    )
    toolbar.append(tabs, toggles, actions)

    const sortBar = document.createElement('div')
    sortBar.className = 'snippets-sorts'
    const sortLabel = document.createElement('span')
    sortLabel.className = 'snippets-sort-label'
    sortLabel.textContent = t('ui.snippets.sortLabel')
    sortBar.append(sortLabel)
    for (const mode of SNIPPET_SORT_MODES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ui-btn snippets-sort-btn'
      b.dataset.snippetsSort = mode
      b.textContent = t(SORT_LABEL[mode])
      b.addEventListener('click', () => {
        this.api.setSort(mode)
      })
      this.sortButtons.set(mode, b)
      sortBar.append(b)
    }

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

    const keyboardHint = document.createElement('p')
    keyboardHint.className = 'settings-hint'
    keyboardHint.textContent = t('ui.snippets.keyboardHint')

    this.listEl = document.createElement('div')
    this.listEl.className = 'snippets-list'
    this.listEl.dataset.snippetsList = ''
    this.listEl.tabIndex = -1
    this.listEl.addEventListener('keydown', (e) => this.onListKeydown(e))

    this.editorEl = document.createElement('div')
    this.editorEl.className = 'snippets-editor'
    this.editorEl.dataset.snippetsEditor = ''

    // 文件夹监听
    const folderSec = document.createElement('div')
    folderSec.className = 'snippets-subsec'
    folderSec.dataset.snippetsFolder = ''
    const folderTitle = document.createElement('h3')
    folderTitle.className = 'snippets-subsec-title'
    folderTitle.textContent = t('ui.snippets.folderTitle')
    const folderHint = document.createElement('p')
    folderHint.className = 'settings-hint'
    folderHint.textContent = t('ui.snippets.folderHint')
    const folderControls = document.createElement('div')
    folderControls.className = 'snippets-subsec-actions'
    const folderChoose = document.createElement('button')
    folderChoose.type = 'button'
    folderChoose.className = 'ui-btn'
    folderChoose.dataset.snippetsFolderChoose = ''
    folderChoose.textContent = t('ui.snippets.folderChoose')
    folderChoose.addEventListener('click', () => void this.pickFolder())
    this.folderStopBtn = document.createElement('button')
    this.folderStopBtn.type = 'button'
    this.folderStopBtn.className = 'ui-btn'
    this.folderStopBtn.dataset.snippetsFolderStop = ''
    this.folderStopBtn.textContent = t('ui.snippets.folderStop')
    this.folderStopBtn.hidden = true
    this.folderStopBtn.addEventListener('click', () => this.stopFolderWatch(true))
    this.folderInput = document.createElement('input')
    this.folderInput.type = 'file'
    this.folderInput.multiple = true
    ;(this.folderInput as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true
    this.folderInput.hidden = true
    this.folderInput.dataset.snippetsFolderInput = ''
    this.folderInput.addEventListener('change', () => void this.onFolderFilesPicked())
    folderControls.append(folderChoose, this.folderStopBtn, this.folderInput)
    this.folderStatus = document.createElement('p')
    this.folderStatus.className = 'settings-hint snippets-status'
    this.folderStatus.dataset.snippetsFolderStatus = ''
    this.folderStatus.textContent = t('ui.snippets.folderNone')
    folderSec.append(folderTitle, folderHint, folderControls, this.folderStatus)

    // Gist 入口（不联网、不读凭据）
    const gistSec = document.createElement('div')
    gistSec.className = 'snippets-subsec'
    gistSec.dataset.snippetsGist = ''
    const gistTitle = document.createElement('h3')
    gistTitle.className = 'snippets-subsec-title'
    gistTitle.textContent = t('ui.snippets.gistTitle')
    const gistHint = document.createElement('p')
    gistHint.className = 'settings-hint'
    gistHint.textContent = t('ui.snippets.gistHint')
    const gistControls = document.createElement('div')
    gistControls.className = 'snippets-subsec-actions'
    const gistImportBtn = document.createElement('button')
    gistImportBtn.type = 'button'
    gistImportBtn.className = 'ui-btn'
    gistImportBtn.dataset.snippetsGistImportShow = ''
    gistImportBtn.textContent = t('ui.snippets.gistImport')
    gistImportBtn.addEventListener('click', () => this.showGist('import'))
    const gistPublishBtn = document.createElement('button')
    gistPublishBtn.type = 'button'
    gistPublishBtn.className = 'ui-btn'
    gistPublishBtn.dataset.snippetsGistPublishShow = ''
    gistPublishBtn.textContent = t('ui.snippets.gistPublish')
    gistPublishBtn.addEventListener('click', () => this.showGist('publish'))
    gistControls.append(gistImportBtn, gistPublishBtn)
    this.gistPanel = document.createElement('div')
    this.gistPanel.className = 'snippets-gist-body'
    this.gistPanel.dataset.snippetsGistBody = ''
    gistSec.append(gistTitle, gistHint, gistControls, this.gistPanel)

    this.root.append(this.hintEl, toolbar, sortBar, this.searchInput, keyboardHint, this.listEl, this.editorEl, folderSec, gistSec)
    this.unsubscribe = this.api.subscribe(() => this.renderList())
    this.renderToolbar()
    this.renderList()
    this.renderEditor()
  }

  dispose(): void {
    this.stopFolderWatch(false)
    this.unsubscribe()
    this.closeEditor()
    this.gistPanel.replaceChildren()
    this.root.replaceChildren()
  }

  private typeTab(type: SnippetType): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn snippets-tab'
    b.dataset.snippetsType = type
    b.textContent = type.toUpperCase()
    b.addEventListener('click', () => this.switchType(type))
    return b
  }

  private switchType(type: SnippetType, focusList = false): void {
    if (this.activeType === type) return
    this.activeType = type
    this.renamingGroupId = null
    this.renderToolbar()
    this.renderList()
    if (focusList) {
      const first = this.listEl.querySelector<HTMLElement>('.snippets-group-header, .snippets-item')
      if (first) first.focus()
      else this.listEl.focus()
    }
  }

  private typeToggle(type: SnippetType): HTMLInputElement {
    const label = this.typeToggleLabels[type]
    label.className = 'settings-toggle snippets-type-toggle'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.dataset.snippetsTypeToggle = type
    box.addEventListener('change', () => {
      this.api.setTypeEnabled(type, box.checked)
    })
    const text = document.createElement('span')
    text.textContent = t(type === 'css' ? 'ui.snippets.typeCss' : 'ui.snippets.typeJs')
    label.replaceChildren(box, text)
    return box
  }

  private renderToolbar(): void {
    const snap = this.api.snapshot()
    for (const type of ['css', 'js'] as const) {
      const tab = this.typeTabs[type]
      const count = snap.snippets.filter((s) => s.type === type).length
      tab.textContent = t(type === 'css' ? 'ui.snippets.tabCss' : 'ui.snippets.tabJs', { count: String(count) })
      tab.classList.toggle('snippets-tab--on', this.activeType === type)
      const box = this.typeToggles[type]
      box.checked = snap.typeEnabled[type]
      this.typeToggleLabels[type].dataset.on = box.checked ? '1' : '0'
    }
    for (const [mode, b] of this.sortButtons) {
      b.classList.toggle('snippets-sort-btn--on', snap.sort === mode)
      b.setAttribute('aria-pressed', String(snap.sort === mode))
    }
    this.newBtn.textContent = t(this.activeType === 'css' ? 'ui.snippets.newCss' : 'ui.snippets.newJs')
    this.restoreBackupBtn.hidden = snap.backupCount === 0
    this.restoreBackupBtn.textContent = t('ui.snippets.restoreBackup', { count: String(snap.backupCount) })
  }

  private addGroup(): void {
    const snap = this.api.snapshot()
    const n = snap.groups.filter((g) => g.type === this.activeType).length + 1
    const r = this.api.createGroup(this.activeType, t('ui.snippets.defaultGroupName', { n: String(n) }))
    if (!r.ok) this.toast?.(r.issues.map(snippetIssueText).join(' / '), 'warn')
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

    this.listEl.replaceChildren()
    if (!hasGroups) {
      const items = (sections[0]?.items ?? []).map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      if (items.length === 0) {
        this.listEl.append(this.emptyLine(snap))
        return
      }
      for (const item of items) this.listEl.append(this.listRow(item, null))
      return
    }

    let renderedItems = 0
    for (const section of sections) {
      const group = section.group
      const items = section.items.map(toView).filter((v): v is SnippetView => Boolean(v)).filter(matches)
      if (q !== '' && items.length === 0) continue
      const key = snippetCollapsedKey(this.activeType, group?.id ?? null)
      const collapsed = snap.collapsed[key] === true
      this.listEl.append(this.groupHeader(group, items.length, collapsed))
      if (!collapsed) {
        for (const item of items) {
          this.listEl.append(this.listRow(item, group?.id ?? null))
          renderedItems++
        }
      }
    }
    if (renderedItems === 0 && q !== '' && !this.listEl.querySelector('.snippets-group-header')) {
      this.listEl.append(this.emptyLine(snap))
    }
  }

  private emptyLine(snap: SnippetSnapshot): HTMLElement {
    const empty = document.createElement('p')
    empty.className = 'settings-hint'
    empty.dataset.snippetsEmpty = ''
    empty.textContent = t(
      snap.snippets.some((s) => s.type === this.activeType)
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
    nameWrap.className = 'snippets-group-name'
    if (group && this.renamingGroupId === group.id) {
      const input = document.createElement('input')
      input.className = 'ui-field snippets-group-name-input'
      input.type = 'text'
      input.dataset.snippetsGroupRenameInput = ''
      input.value = group.name
      const commit = (): void => {
        const r = this.api.renameGroup(group.id, input.value)
        if (!r.ok) {
          this.toast?.(r.issues.map(snippetIssueText).join(' / '), 'warn')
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
      const rename = document.createElement('button')
      rename.type = 'button'
      rename.className = 'ui-btn'
      rename.dataset.snippetsGroupRename = ''
      rename.textContent = t('ui.snippets.renameGroup')
      rename.addEventListener('click', (e) => {
        e.stopPropagation()
        this.renamingGroupId = group.id
        this.renderList()
        this.listEl.querySelector<HTMLInputElement>('[data-snippets-group-rename-input]')?.focus()
      })
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'ui-btn snippets-danger'
      del.dataset.snippetsGroupDelete = ''
      del.textContent = t('ui.snippets.deleteGroup')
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
    row.dataset.snippetId = item.id
    row.dataset.snippetType = item.type
    row.dataset.snippetGroup = groupId ?? 'ungrouped'
    row.tabIndex = 0
    row.draggable = this.query.trim() === ''

    const toggleLabel = document.createElement('label')
    toggleLabel.className = 'settings-toggle snippets-item-toggle'
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.dataset.snippetsToggle = ''
    toggle.checked = item.enabled
    toggle.setAttribute('aria-label', t(item.enabled ? 'ui.snippets.disable' : 'ui.snippets.enable'))
    toggle.addEventListener('change', () => {
      this.api.setEnabled(item.id, toggle.checked)
    })
    toggleLabel.append(toggle)

    const main = document.createElement('div')
    main.className = 'snippets-item-main'
    const title = document.createElement('button')
    title.type = 'button'
    title.className = 'snippets-item-title'
    title.dataset.snippetsEdit = ''
    title.textContent = snippetTitle(item) || t('ui.snippets.untitled')
    title.addEventListener('click', () => this.openEditor(item))
    const badges = document.createElement('span')
    badges.className = 'snippets-badges'
    const typeBadge = document.createElement('span')
    typeBadge.className = 'snippets-badge'
    typeBadge.textContent = item.type.toUpperCase()
    badges.append(typeBadge)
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
      badges.append(status)
    }
    main.append(title, badges)
    if (item.type === 'js' && item.jsStatus === 'error' && item.jsError) {
      const err = document.createElement('p')
      err.className = 'settings-hint'
      err.dataset.bad = '1'
      err.textContent = themeIssueText({ code: item.jsError.code, ...(item.jsError.detail !== undefined ? { detail: item.jsError.detail } : {}) })
      main.append(err)
    }
    for (const issue of item.issues) {
      const line = document.createElement('p')
      line.className = 'settings-hint'
      line.dataset.bad = '1'
      line.textContent = snippetIssueText(issue)
      main.append(line)
    }

    const side = document.createElement('div')
    side.className = 'snippets-item-side'
    if (item.type === 'js') {
      const trustLabel = document.createElement('label')
      trustLabel.className = 'settings-toggle snippets-trust'
      const trust = document.createElement('input')
      trust.type = 'checkbox'
      trust.dataset.snippetsTrust = ''
      trust.checked = item.jsTrusted
      trust.disabled = item.content.trim() === ''
      trust.addEventListener('change', () => {
        this.api.setJsTrust(item.id, trust.checked)
        this.toast?.(t(trust.checked ? 'ui.snippets.jsTrusted' : 'ui.snippets.jsUntrustedToast'), 'info')
      })
      const trustText = document.createElement('span')
      trustText.textContent = t('ui.snippets.trustJs')
      trustLabel.append(trust, trustText)
      side.append(trustLabel)
    }
    const actions = document.createElement('div')
    actions.className = 'snippets-item-actions'
    const edit = this.actionButton('ui.snippets.edit', () => this.openEditor(item), 'snippetsEditRow')
    const dup = this.actionButton('ui.snippets.duplicate', () => {
      const r = this.api.duplicate(item.id)
      if (!r.ok) this.toast?.(r.issues.map(snippetIssueText).join(' / '), 'warn')
    }, 'snippetsDuplicate')
    const del = this.actionButton('ui.snippets.delete', () => this.api.remove(item.id), 'snippetsDelete')
    actions.append(edit, dup, del)
    side.append(actions)

    row.append(toggleLabel, main, side)
    row.dataset.snippetGroupId = groupId ?? 'ungrouped'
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
    if (this.api.snapshot().typeEnabled[item.type] === false) row.classList.add('snippets-item--muted')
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
    if (!target) return
    if (target.matches('input, textarea')) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      this.switchType(this.activeType === 'css' ? 'js' : 'css', true)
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
          this.openEditor(view)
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

  private actionButton(label: 'ui.snippets.edit' | 'ui.snippets.duplicate' | 'ui.snippets.delete', onClick: () => void, data: string): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn'
    b.dataset[data] = ''
    b.textContent = t(label)
    b.addEventListener('click', onClick)
    return b
  }

  private openEditor(item: SnippetView | null): void {
    this.closeEditor()
    if (item) {
      this.editing = {
        mode: 'edit',
        id: item.id,
        type: item.type,
        name: item.name,
        text: item.content,
        enabled: item.enabled,
        issues: item.issues.slice(),
      }
    } else {
      this.editing = {
        mode: 'new',
        type: this.activeType,
        name: '',
        text: '',
        enabled: true,
        issues: [],
      }
    }
    this.renderEditor()
    this.editorEl.querySelector<HTMLInputElement>('[data-snippets-name]')?.focus()
  }

  private closeEditor(): void {
    this.cmDisposed = true
    this.cm?.destroy()
    this.cm = null
    this.editing = null
    this.api.previewCss(null)
  }

  private renderEditor(): void {
    this.editorEl.replaceChildren()
    const edit = this.editing
    if (!edit) return

    const head = document.createElement('div')
    head.className = 'snippets-editor-head'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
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
    head.append(title, type)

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
    })

    const cmHost = document.createElement('div')
    cmHost.className = 'snippets-cm'
    cmHost.dataset.snippetsEditorHost = ''

    const issuesEl = document.createElement('div')
    issuesEl.className = 'snippets-issues'
    issuesEl.dataset.snippetsIssues = ''

    const enabledLabel = document.createElement('label')
    enabledLabel.className = 'settings-toggle snippets-editor-enabled'
    const enabledBox = document.createElement('input')
    enabledBox.type = 'checkbox'
    enabledBox.dataset.snippetsEditorEnabled = ''
    enabledBox.checked = edit.enabled
    enabledBox.addEventListener('change', () => {
      edit.enabled = enabledBox.checked
    })
    const enabledText = document.createElement('span')
    enabledText.textContent = t('ui.snippets.enabledLabel')
    enabledLabel.append(enabledBox, enabledText)

    const actions = document.createElement('div')
    actions.className = 'snippets-editor-actions'
    const format = document.createElement('button')
    format.type = 'button'
    format.className = 'ui-btn'
    format.dataset.snippetsFormat = ''
    format.textContent = t('ui.snippets.format')
    format.addEventListener('click', () => {
      const formatted = formatSnippetContent(edit.type, edit.text)
      edit.text = formatted
      if (this.cm) {
        this.cm.dispatch({ changes: { from: 0, to: this.cm.state.doc.length, insert: formatted } })
      }
      this.refreshIssues()
      this.applyCssPreview()
      this.toast?.(t('ui.snippets.formatted'), 'info')
    })
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'ui-btn snippets-save'
    save.dataset.snippetsSave = ''
    save.textContent = t('ui.snippets.save')
    save.addEventListener('click', () => this.saveEditor())
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn'
    cancel.dataset.snippetsCancel = ''
    cancel.textContent = t('ui.snippets.cancel')
    cancel.addEventListener('click', () => {
      this.closeEditor()
      this.renderEditor()
    })
    actions.append(format, save, cancel)
    if (edit.mode === 'edit' && edit.id) {
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'ui-btn snippets-danger'
      del.dataset.snippetsEditorDelete = ''
      del.textContent = t('ui.snippets.delete')
      del.addEventListener('click', () => {
        if (edit.id) this.api.remove(edit.id)
        this.closeEditor()
        this.renderEditor()
      })
      actions.append(del)
    }

    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t(
      edit.type === 'css'
        ? 'ui.snippets.editorHintCss'
        : 'ui.snippets.editorHintJs',
    )

    this.editorEl.append(head, nameInput, hint, cmHost, issuesEl, enabledLabel, actions)
    this.mountCodeMirror(cmHost, edit)
    this.paintIssues()
    this.applyCssPreview()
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

  private refreshIssues(): void {
    const edit = this.editing
    if (!edit) return
    edit.issues = snippetIssues({ type: edit.type, name: edit.name, content: edit.text })
    this.paintIssues()
  }

  private applyCssPreview(): void {
    const edit = this.editing
    if (!edit || edit.type !== 'css') return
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
        ? this.api.update(edit.id, { name: edit.name, content: edit.text, enabled: edit.enabled })
        : { ok: false as const, issues: [{ code: 'snippet-id' as const }] }
    if (!result.ok) {
      edit.issues = result.issues
      this.paintIssues()
      return
    }
    this.toast?.(t(edit.mode === 'new' ? 'ui.snippets.created' : 'ui.snippets.saved'), 'ok')
    this.closeEditor()
    this.renderEditor()
    this.renderList()
  }

  private async onImportFile(): Promise<void> {
    const file = this.importInput.files?.[0]
    this.importInput.value = ''
    if (!file) return
    const overwrite = this.importOverwrite.checked
    const mode: SnippetImportMode = overwrite ? 'overwrite' : 'merge'
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
      if (file.size > SNIPPETS_ZIP_MAX) {
        this.toast?.(`${t('ui.snippets.importFailed')}: ${snippetIssueText({ code: 'zip-size', detail: String(file.size) })}`, 'warn')
        return
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = await parseSnippetsZip(bytes)
        if (!parsed.ok) {
          this.toast?.(`${t('ui.snippets.importFailed')}: ${parsed.issues.map(snippetIssueText).join(' / ')}`, 'warn')
          return
        }
        const r = this.api.importBundle(serializeSnippetsBundle(parsed.snippets), mode, { revokeTrust: true })
        this.reportImport(r)
      } catch {
        this.toast?.(t('ui.snippets.importFailed'), 'warn')
      }
      return
    }
    let text = ''
    try {
      text = await file.text()
    } catch {
      this.toast?.(t('ui.snippets.importFailed'), 'warn')
      return
    }
    this.reportImport(this.api.importBundle(text, mode, { revokeTrust: true }))
  }

  private reportImport(r: ReturnType<SnippetApi['importBundle']>): void {
    if (!r.ok) {
      this.toast?.(
        `${t('ui.snippets.importFailed')}: ${(r.issues ?? []).map(snippetIssueText).join(' / ')}`,
        'warn',
      )
      return
    }
    const base = t('ui.snippets.imported', { added: String(r.added ?? 0), updated: String(r.updated ?? 0) })
    this.toast?.(r.backup ? `${base} · ${t('ui.snippets.backupNotice')}` : base, 'ok')
  }

  private onExport(): void {
    const text = this.api.exportBundle()
    this.download(new Blob([text], { type: 'application/json' }), 'qua-snippets.json')
  }

  private onExportZip(): void {
    try {
      const bytes = createSnippetsZip(this.api.snapshot().snippets)
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      this.download(new Blob([copy], { type: 'application/zip' }), 'qua-snippets.zip')
    } catch {
      this.toast?.(t('ui.snippets.exportZipFailed'), 'warn')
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

  /* ------------------------------------------------------------ 文件夹监听 */

  private async pickFolder(): Promise<void> {
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FsDirHandle> }).showDirectoryPicker
    if (typeof picker === 'function') {
      try {
        this.folderStatus.textContent = t('ui.snippets.folderScanning')
        const handle = await picker()
        await this.startFolderWatch(handle)
        return
      } catch (error) {
        if ((error as { name?: string } | null)?.name === 'AbortError') return
        this.toast?.(t('ui.snippets.folderFailed', { reason: String(error) }), 'warn')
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
    this.folderStatus.textContent = t('ui.snippets.folderScanning')
    try {
      const scan = await this.scanDirHandle(handle, '')
      this.applyFolderScan(scan, true)
      this.folderTimer = window.setInterval(() => void this.pollFolder(), 5000)
      this.folderStopBtn.hidden = false
    } catch (error) {
      this.folderStatus.textContent = t('ui.snippets.folderFailed', { reason: String(error) })
      this.folderStopBtn.hidden = true
      this.folderHandle = null
    }
  }

  private async pollFolder(): Promise<void> {
    if (!this.folderHandle || this.folderBusy) return
    this.folderBusy = true
    try {
      const scan = await this.scanDirHandle(this.folderHandle, '')
      this.applyFolderScan(scan, true)
    } catch (error) {
      this.folderStatus.textContent = t('ui.snippets.folderFailed', { reason: String(error) })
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
    this.folderStopBtn.hidden = true
    if (updateStatus) {
      this.folderIds = new Set<string>()
      this.folderStatus.textContent = t('ui.snippets.folderNone')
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
      out.items.push({
        id: snippetFolderId(type, relativePath),
        name,
        type,
        content,
        enabled: true,
      })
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
  }

  private applyFolderScan(scan: FolderScan, watching: boolean): void {
    const bundle = serializeSnippetsBundle(scan.items)
    const result = this.api.importBundle(bundle, 'merge')
    if (!result.ok) {
      this.folderStatus.textContent = t('ui.snippets.folderFailed', {
        reason: (result.issues ?? []).map(snippetIssueText).join(' / '),
      })
      return
    }
    const nextIds = new Set(scan.items.map((s) => s.id))
    for (const oldId of this.folderIds) {
      if (!nextIds.has(oldId)) this.api.remove(oldId)
    }
    this.folderIds = nextIds
    const skipped = scan.skipped > 0 ? t('ui.snippets.folderSkipped', { count: String(scan.skipped) }) : ''
    this.folderStatus.textContent = t(watching ? 'ui.snippets.folderWatching' : 'ui.snippets.folderSnapshot', {
      name: this.folderName,
      count: String(scan.items.length),
      skipped,
    })
    this.folderStopBtn.hidden = !watching
  }

  /* ------------------------------------------------------------ Gist */

  private showGist(mode: 'import' | 'publish'): void {
    if (this.gistMode === mode) {
      this.gistMode = null
      this.gistPreview = null
      this.gistVisibility = null
      this.gistPanel.replaceChildren()
      return
    }
    this.gistMode = mode
    this.gistPreview = null
    this.gistVisibility = null
    this.gistPanel.replaceChildren()
    if (mode === 'import') this.renderGistImport()
    else this.renderGistPublish()
  }

  private renderGistImport(): void {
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
      if (!this.gistFetch) {
        showError(t('ui.snippets.gistUnsupported'))
        return
      }
      if (this.gistBusy) return
      this.gistBusy = true
      fetchBtn.disabled = true
      delete status.dataset.bad
      status.textContent = t('ui.snippets.gistFetching')
      try {
        const raw = await this.gistFetch(gistId)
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
      this.toast?.(
        `${t('ui.snippets.imported', { added: String(r.added ?? 0), updated: String(r.updated ?? 0) })} · ${t('ui.snippets.gistJsUntrusted')}`,
        'ok',
      )
      this.gistPreview = null
      previewEl.replaceChildren()
      confirm.disabled = true
      status.textContent = t('ui.snippets.gistImported')
    })
    this.gistPanel.append(hint, row, status, previewEl, confirm)
  }

  private paintGistPreview(host: HTMLElement, preview: GistImportPreview): void {
    host.replaceChildren()
    const summary = document.createElement('p')
    summary.className = 'settings-hint'
    const bits = [t('ui.snippets.gistPreviewSummary', {
      count: String(preview.items.length),
      skipped: String(preview.skipped.length),
    })]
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

  private renderGistPublish(): void {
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
      summary.textContent = t('ui.snippets.gistPublishSummary', {
        count: String(items.length),
        visibility: visText,
      })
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
        this.toast?.(t('ui.snippets.gistManualOpened', {
          visibility: vis === 'public' ? t('ui.snippets.gistPublic') : t('ui.snippets.gistSecret'),
        }), 'info')
      }
      const clip = navigator.clipboard
      if (clip && typeof clip.writeText === 'function') {
        void clip.writeText(textValue).then(
          () => {
            this.toast?.(t('ui.snippets.gistCopied'), 'ok')
            open()
          },
          () => {
            this.toast?.(t('ui.snippets.gistCopyFailed'), 'warn')
            open()
          },
        )
      } else {
        this.toast?.(t('ui.snippets.gistCopyFailed'), 'warn')
        open()
      }
    })
    recompute()
    this.gistPanel.append(hint, list, visRow, summary, output, confirmLabel, submit)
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
