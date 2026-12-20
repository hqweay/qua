/**
 * **代码片段编辑弹窗**（第二张本地参考图）：顶部名称、删除、启用/信任开关；
 * 主体 CodeMirror 6；底部右对齐取消、格式化、保存。
 *
 * 与浮窗/高级管理器共用 `SnippetApi` 与共享 UI 状态；关闭/取消/遮罩/Esc 未保存先确认，
 * 关闭归还焦点由调用方回调与 captureFocus 共同保证；JS 仍只能经沙箱 API 输出样式。
 */
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, type LanguageSupport } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { search, searchKeymap } from '@codemirror/search'
import { t } from '../../core/infra/msg.ts'
import { snippetIssueText } from '../../core/infra/snippets.ts'
import { snippetIssues, type SnippetIssue, type SnippetType } from '../../core/snippets/snippet.ts'
import { formatSnippetContent } from '../../core/snippets/format.ts'
import type { SnippetApi, SnippetView } from '../../core/snippets/api.ts'
import { codeHighlightStyle } from '../../view/editor/code-highlight.ts'
import { renderIcon } from '../../view/icons.ts'
import { captureFocus, type FocusReturn } from '../overlay/focus-return.ts'

export interface SnippetsEditDialogDeps {
  snippets: SnippetApi
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  confirmDiscard?: () => Promise<boolean>
  registerEscape?: (close: () => void) => () => void
}

export interface SnippetsEditOpenOptions {
  type?: SnippetType
  /** 关闭后回到哪个焦点（保存后可传新/旧片段 id，由调用方定位到浮窗行） */
  onClosed?: (savedId?: string) => void
}

interface EditState {
  mode: 'new' | 'edit'
  id?: string
  type: SnippetType
  name: string
  text: string
  enabled: boolean
  jsTrusted: boolean
  startName: string
  startText: string
  startEnabled: boolean
  startTrusted: boolean
  issues: SnippetIssue[]
}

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

export class SnippetsEditDialog {
  private readonly deps: SnippetsEditDialogDeps
  private backdrop: HTMLElement | null = null
  private dialog: HTMLElement | null = null
  private cm: EditorView | null = null
  private cmDisposed = false
  private readonly langSlot = new Compartment()
  private edit: EditState | null = null
  private issuesEl: HTMLElement | null = null
  private dirtyBadge: HTMLElement | null = null
  private focusReturn: FocusReturn | null = null
  private releaseEscape: (() => void) | null = null
  private onClosed: ((savedId?: string) => void) | undefined
  private openState = false
  private closing = false

  constructor(deps: SnippetsEditDialogDeps) {
    this.deps = deps
  }

  isOpen(): boolean {
    return this.openState
  }

  open(snippet: SnippetView | null, opts: SnippetsEditOpenOptions = {}): void {
    if (this.openState) {
      this.releaseEscape?.()
      this.releaseEscape = null
      this.teardown()
    }
    const type = snippet?.type ?? opts.type ?? 'css'
    const edit: EditState = snippet
      ? {
          mode: 'edit',
          id: snippet.id,
          type: snippet.type,
          name: snippet.name,
          text: snippet.content,
          enabled: snippet.enabled,
          jsTrusted: snippet.jsTrusted,
          startName: snippet.name,
          startText: snippet.content,
          startEnabled: snippet.enabled,
          startTrusted: snippet.jsTrusted,
          issues: snippet.issues.slice(),
        }
      : {
          mode: 'new',
          type,
          name: '',
          text: '',
          enabled: true,
          jsTrusted: false,
          startName: '',
          startText: '',
          startEnabled: true,
          startTrusted: false,
          issues: [],
        }
    this.edit = edit
    this.onClosed = opts.onClosed
    this.focusReturn = captureFocus()
    this.build()
  }

  private build(): void {
    const edit = this.edit
    if (!edit) return
    const backdrop = document.createElement('div')
    backdrop.className = 'snippets-edit-backdrop'
    backdrop.dataset.snippetsEditBackdrop = ''
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) void this.requestClose()
    })
    const dialog = document.createElement('div')
    dialog.className = 'snippets-edit-dialog'
    dialog.dataset.snippetsEditDialog = ''
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    dialog.setAttribute('aria-label', t(edit.mode === 'new' ? 'ui.snippets.newSnippetShort' : 'ui.snippets.editTitle'))
    dialog.tabIndex = -1

    const head = document.createElement('div')
    head.className = 'snippets-edit-head'
    const nameInput = document.createElement('input')
    nameInput.className = 'ui-field snippets-edit-name'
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
    const typeBadge = document.createElement('span')
    typeBadge.className = 'snippets-badge'
    typeBadge.textContent = edit.type.toUpperCase()
    head.append(nameInput, typeBadge)

    if (edit.mode === 'edit' && edit.id) {
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'ui-btn snippets-icon-btn snippets-danger'
      del.dataset.snippetsEditDelete = ''
      del.dataset.tip = t('ui.snippets.delete')
      del.setAttribute('aria-label', t('ui.snippets.delete'))
      renderIcon(del, 'lucide:trash-2', 'trash-2', 'sm')
      del.addEventListener('click', () => {
        if (edit.id) this.deps.snippets.remove(edit.id)
        this.deps.toast?.(t('ui.snippets.deleted'), 'info')
        this.closeRaw(undefined)
      })
      head.append(del)
    }

    const switchLabel = (labelKey: 'ui.snippets.enabledLabel' | 'ui.snippets.trustJs', checked: boolean, onChange: (on: boolean) => void, data: string, disabled = false): HTMLElement => {
      const label = document.createElement('label')
      label.className = 'snippets-edit-switch'
      label.dataset.tip = t(labelKey)
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.className = 'snippets-switch'
      box.dataset[data] = ''
      box.checked = checked
      box.disabled = disabled
      box.setAttribute('aria-label', t(labelKey))
      box.addEventListener('change', () => onChange(box.checked))
      label.append(box)
      return label
    }
    head.append(
      switchLabel('ui.snippets.enabledLabel', edit.enabled, (on) => {
        edit.enabled = on
        this.paintDirty()
      }, 'snippetsEditEnabled'),
    )
    if (edit.type === 'js' && edit.mode === 'edit' && edit.id) {
      head.append(
        switchLabel('ui.snippets.trustJs', edit.jsTrusted, (on) => {
          edit.jsTrusted = on
          this.paintDirty()
        }, 'snippetsTrust', edit.text.trim() === ''),
      )
    }

    const issuesEl = document.createElement('div')
    issuesEl.className = 'snippets-issues snippets-edit-issues'
    issuesEl.dataset.snippetsIssues = ''
    const body = document.createElement('div')
    body.className = 'snippets-edit-body'
    const cmHost = document.createElement('div')
    cmHost.className = 'snippets-edit-cm'
    body.append(cmHost)
    const dirty = document.createElement('span')
    dirty.className = 'snippets-badge snippets-dirty'
    dirty.dataset.snippetsDirty = ''
    dirty.textContent = t('ui.snippets.dirtyLabel')
    dirty.hidden = !this.hasUnsaved()

    const foot = document.createElement('div')
    foot.className = 'snippets-edit-footer'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn'
    cancel.dataset.snippetsCancel = ''
    cancel.textContent = t('ui.snippets.cancel')
    cancel.addEventListener('click', () => void this.requestClose())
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
      this.applyPreview()
      this.paintDirty()
      this.deps.toast?.(t('ui.snippets.formatted'), 'info')
    })
    const save = document.createElement('button')
    save.type = 'button'
    save.className = 'ui-btn snippets-save'
    save.dataset.snippetsSave = ''
    save.textContent = t('ui.snippets.save')
    save.addEventListener('click', () => this.save())
    foot.append(dirty, cancel, format, save)

    dialog.append(head, issuesEl, body, foot)
    backdrop.append(dialog)
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.trapTab(e)
    })

    this.backdrop = backdrop
    this.dialog = dialog
    this.issuesEl = issuesEl
    this.dirtyBadge = dirty
    this.openState = true
    this.closing = false
    document.body.append(backdrop)
    this.mountEditor(cmHost, edit)
    this.paintIssues()
    this.applyPreview()
    this.paintDirty()
    this.releaseEscape =
      this.deps.registerEscape?.(() => void this.requestClose()) ??
      (() => {
        const onKey = (e: KeyboardEvent): void => {
          if (e.key !== 'Escape' || e.defaultPrevented) return
          e.preventDefault()
          void this.requestClose()
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      })()
    nameInput.focus()
  }

  private hasUnsaved(): boolean {
    const e = this.edit
    if (!e) return false
    return (
      e.name !== e.startName ||
      e.text !== e.startText ||
      e.enabled !== e.startEnabled ||
      e.jsTrusted !== e.startTrusted
    )
  }

  private paintDirty(): void {
    if (this.dirtyBadge) this.dirtyBadge.hidden = !this.hasUnsaved()
  }

  private mountEditor(host: HTMLElement, edit: EditState): void {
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
            this.applyPreview()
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

  private refreshIssues(): void {
    const edit = this.edit
    if (!edit) return
    edit.issues = snippetIssues({ type: edit.type, name: edit.name, content: edit.text })
    this.paintIssues()
  }

  private paintIssues(): void {
    const edit = this.edit
    if (!edit || !this.issuesEl) return
    this.issuesEl.replaceChildren(
      ...edit.issues.map((issue) => {
        const p = document.createElement('p')
        p.className = 'settings-hint'
        p.dataset.bad = '1'
        p.textContent = snippetIssueText(issue)
        return p
      }),
    )
    this.issuesEl.hidden = edit.issues.length === 0
  }

  private applyPreview(): void {
    const edit = this.edit
    if (!edit || edit.type !== 'css') {
      this.deps.snippets.previewCss(null)
      return
    }
    if (edit.issues.length > 0) {
      this.deps.snippets.previewCss(null)
      return
    }
    this.deps.snippets.previewCss(edit.text)
  }

  private async requestClose(): Promise<void> {
    if (!this.openState || this.closing) return
    if (this.hasUnsaved()) {
      this.closing = true
      let discard = true
      if (this.deps.confirmDiscard) discard = await this.deps.confirmDiscard()
      this.closing = false
      if (!discard) return
    }
    this.closeRaw(undefined)
  }

  private save(): void {
    const edit = this.edit
    if (!edit) return
    const result = edit.mode === 'new'
      ? this.deps.snippets.create({ name: edit.name, type: edit.type, content: edit.text, enabled: edit.enabled })
      : edit.id
        ? this.deps.snippets.update(edit.id, { name: edit.name, content: edit.text, enabled: edit.enabled })
        : { ok: false as const, issues: [{ code: 'snippet-id' as const }] }
    if (!result.ok) {
      edit.issues = result.issues
      this.paintIssues()
      return
    }
    const id = result.snippet.id
    if (edit.type === 'js' && edit.mode === 'edit' && edit.id && edit.jsTrusted !== edit.startTrusted) {
      this.deps.snippets.setJsTrust(id, edit.jsTrusted)
    }
    this.deps.toast?.(t(edit.mode === 'new' ? 'ui.snippets.created' : 'ui.snippets.saved'), 'ok')
    this.closeRaw(id)
  }

  private closeRaw(savedId: string | undefined): void {
    const fr = this.focusReturn
    const dialog = this.dialog
    const release = this.releaseEscape
    const onClosed = this.onClosed
    this.teardown()
    fr?.restore(dialog)
    onClosed?.(savedId)
    release?.()
  }

  private teardown(): void {
    this.cmDisposed = true
    this.cm?.destroy()
    this.cm = null
    this.deps.snippets.previewCss(null)
    this.backdrop?.remove()
    this.backdrop = null
    this.dialog = null
    this.issuesEl = null
    this.dirtyBadge = null
    this.edit = null
    this.focusReturn = null
    this.releaseEscape = null
    this.onClosed = undefined
    this.openState = false
    this.closing = false
  }

  private trapTab(e: KeyboardEvent): void {
    const dialog = this.dialog
    if (!dialog) return
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]',
      ),
    ).filter((el) => el.hidden !== true && el.getClientRects().length > 0)
    if (focusables.length === 0) {
      e.preventDefault()
      dialog.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement
    if (e.shiftKey) {
      if (active === first || !(active instanceof Node) || !dialog.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !(active instanceof Node) || !dialog.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }
}
