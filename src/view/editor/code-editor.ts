/**
 * 独立代码编辑器的共用外壳：与代码块写态同主题、同语言加载、同高亮与行号。
 * 调用方自己持有文本（例如 SQL 源浮层在保存时才写回）；不接应用撤销栈。
 */
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, type KeyBinding } from '@codemirror/view'
import { closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { foldKeymap } from '@codemirror/language'
import { searchKeymap } from '@codemirror/search'
import type { CodeLang } from '../../core/index.ts'
import { codeEditorBaseExtensions, loadCodeLanguage } from './code-island.ts'

export interface CodeEditorOptions {
  doc: string
  lang: CodeLang
  into: HTMLElement
  wrap?: boolean
  className?: string
  ariaLabel?: string
  history?: boolean
  onSave?: () => void
  onCancel?: () => void
  onChange?: (text: string) => void
}

export interface CodeEditorHandle {
  root: HTMLElement
  focus(): void
  text(): string
  dispose(): void
}

export function mountCodeEditor(o: CodeEditorOptions): CodeEditorHandle {
  const root = document.createElement('div')
  root.className = o.className ?? 'code-editor'
  root.contentEditable = 'false'
  root.setAttribute('data-edit-island', '')
  o.into.appendChild(root)

  const wrapCompartment = new Compartment()
  const languageSlot = new Compartment()
  let disposed = false

  const special: KeyBinding[] = []
  if (o.onSave) special.push({ key: 'Mod-Enter', run: () => { o.onSave?.(); return true }, stopPropagation: true })
  if (o.onCancel) special.push({ key: 'Escape', run: () => { o.onCancel?.(); return true }, stopPropagation: true })

  const view = new EditorView({
    parent: root,
    state: EditorState.create({
      doc: o.doc,
      extensions: [
        ...codeEditorBaseExtensions(wrapCompartment, languageSlot, o.wrap ?? true),
        ...(o.history ? [history()] : []),
        EditorView.contentAttributes.of({
          spellcheck: 'false',
          ...(o.ariaLabel ? { 'aria-label': o.ariaLabel } : {}),
        }),
        keymap.of([
          ...special,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...(o.history ? historyKeymap : []),
          ...searchKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        ...(o.onChange
          ? [
              EditorView.updateListener.of((u) => {
                if (!disposed && u.docChanged) o.onChange?.(u.state.doc.toString())
              }),
            ]
          : []),
      ],
    }),
  })

  void loadCodeLanguage(o.lang).then((ext) => {
    if (!disposed) view.dispatch({ effects: languageSlot.reconfigure(ext) })
  })

  return {
    root,
    focus: () => view.focus(),
    text: () => view.state.doc.toString(),
    dispose: () => {
      if (disposed) return
      disposed = true
      view.destroy()
      root.remove()
    },
  }
}
