/**
 * 设置 → 代码片段：管理、编辑、启停、导入导出与 JS 本机信任。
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
import { t } from '../../core/infra/msg.ts'
import { themeIssueText } from '../../core/infra/theme.ts'
import { createBlobUrl, revokeBlobUrl } from '../../core/infra/blob-url.ts'
import { snippetIssueText } from '../../core/infra/snippets.ts'
import { filterSnippets, snippetIssues, snippetTitle, type SnippetIssue, type SnippetType } from '../../core/snippets/snippet.ts'
import type { SnippetApi, SnippetSnapshot, SnippetView } from '../../core/snippets/api.ts'
import { codeHighlightStyle } from '../../view/editor/code-highlight.ts'

export interface SnippetsPanelDeps {
  snippets: SnippetApi
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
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
  private readonly importInput: HTMLInputElement
  private readonly searchInput: HTMLInputElement
  private readonly listEl: HTMLElement
  private readonly editorEl: HTMLElement
  private readonly hintEl: HTMLElement

  constructor(deps: SnippetsPanelDeps) {
    this.api = deps.snippets
    this.toast = deps.toast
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
    this.importInput = document.createElement('input')
    this.importInput.type = 'file'
    this.importInput.accept = '.json,application/json'
    this.importInput.hidden = true
    this.importInput.dataset.snippetsImportFile = ''
    this.importInput.addEventListener('change', () => void this.onImportFile())
    const importBtn = document.createElement('button')
    importBtn.type = 'button'
    importBtn.className = 'ui-btn'
    importBtn.dataset.snippetsImport = ''
    importBtn.textContent = t('ui.snippets.import')
    importBtn.addEventListener('click', () => this.importInput.click())
    const exportBtn = document.createElement('button')
    exportBtn.type = 'button'
    exportBtn.className = 'ui-btn'
    exportBtn.dataset.snippetsExport = ''
    exportBtn.textContent = t('ui.snippets.export')
    exportBtn.addEventListener('click', () => this.onExport())
    actions.append(this.newBtn, this.importInput, importBtn, exportBtn)

    toolbar.append(tabs, toggles, actions)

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

    this.listEl = document.createElement('div')
    this.listEl.className = 'snippets-list'
    this.listEl.dataset.snippetsList = ''

    this.editorEl = document.createElement('div')
    this.editorEl.className = 'snippets-editor'
    this.editorEl.dataset.snippetsEditor = ''

    this.root.append(this.hintEl, toolbar, this.searchInput, this.listEl, this.editorEl)
    this.unsubscribe = this.api.subscribe(() => this.renderList())
    this.renderToolbar()
    this.renderList()
    this.renderEditor()
  }

  dispose(): void {
    this.unsubscribe()
    this.closeEditor()
    this.root.replaceChildren()
  }

  private typeTab(type: SnippetType): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'ui-btn snippets-tab'
    b.dataset.snippetsType = type
    b.textContent = type.toUpperCase()
    b.addEventListener('click', () => {
      if (this.activeType === type) return
      this.activeType = type
      this.renderToolbar()
      this.renderList()
    })
    return b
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
    this.newBtn.textContent = t(this.activeType === 'css' ? 'ui.snippets.newCss' : 'ui.snippets.newJs')
  }

  private renderList(): void {
    const snap = this.api.snapshot()
    this.renderToolbar()
    const items = filterSnippets(snap.snippets, { type: this.activeType, query: this.query }) as SnippetView[]
    this.listEl.replaceChildren()
    if (items.length === 0) {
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
      this.listEl.append(empty)
      return
    }
    for (const item of items) this.listEl.append(this.listRow(item, snap))
  }

  private listRow(item: SnippetView, snap: SnippetSnapshot): HTMLElement {
    const row = document.createElement('div')
    row.className = 'snippets-item'
    row.dataset.snippetId = item.id
    row.dataset.snippetType = item.type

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
    if (snap.typeEnabled[item.type] === false) row.classList.add('snippets-item--muted')
    return row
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
    actions.append(save, cancel)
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
    let text = ''
    try {
      text = await file.text()
    } catch {
      this.toast?.(t('ui.snippets.importFailed'), 'warn')
      return
    }
    const r = this.api.importBundle(text, 'merge')
    if (!r.ok) {
      this.toast?.(
        `${t('ui.snippets.importFailed')}: ${(r.issues ?? []).map(snippetIssueText).join(' / ')}`,
        'warn',
      )
      return
    }
    this.toast?.(
      t('ui.snippets.imported', { added: String(r.added ?? 0), updated: String(r.updated ?? 0) }),
      'ok',
    )
  }

  private onExport(): void {
    const text = this.api.exportBundle()
    const blob = new Blob([text], { type: 'application/json' })
    const url = createBlobUrl(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'qua-snippets.json'
    a.click()
    setTimeout(() => revokeBlobUrl(url), 0)
  }
}


