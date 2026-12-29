import type { AskModel } from '../../core/ai/code-writer.ts'
import { displayTextOf } from '../../core/identity/alias.ts'
import { t } from '../../core/infra/msg.ts'
import { CODE_TYPE } from '../../core/model/types.ts'
import { HTML_BLOCK_LANG } from '../../core/widget/widget.ts'
import type { AssistantNoteTarget } from '../../ui/overlay/assistant-note-writer.ts'
import { chartDraftLabel, type SqlPort } from '../../ui/query/sql-port.ts'
import { widgetDraftPreview } from '../../view/editor/code-projections/widget-preview.ts'
import type { AskDraft, AskOutcome } from '../../view/editor/code-projections/ask-row.ts'
import type { WidgetPort } from '../../view/editor/code-projections/widget.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'

export function assistantNoteTarget(deps: {
  editor: () => BlockEditor
  sql: SqlPort
  widget: WidgetPort
  model: string
  ask: AskModel
  current: () => boolean
  inserted: (name: string) => void
}): AssistantNoteTarget | { error: string } {
  const ed = deps.editor()
  const id = ed.focusBlockId() ?? (ed.doc.roots.length === 1 ? ed.doc.roots[0]?.id : undefined)
  const row = id && ed.rowOf(id)
  if (!id || !row || row.hidden) return { error: t('ui.ai.assistant.insertNeedsCaret') }
  const { modified, ord } = row.block
  const place = displayTextOf(row.block) || t('ui.ai.noteWriter.blank')
  const current = () => {
    if (!deps.current() || deps.editor() !== ed) return false
    const now = ed.rowOf(id)
    return !!now && !now.hidden && now.block.modified === modified && now.block.ord === ord
      && (displayTextOf(now.block) || t('ui.ai.noteWriter.blank')) === place
  }
  const stale = (): AskOutcome => ({ ok: false, text: t('ui.ai.noteWriter.changed') })

  return {
    place, current, model: deps.model, widget: deps.widget.available,
    async run(kind, need, control, previous) {
      if (!current()) return stale()
      const req = { code: previous ?? '', need, error: '' }
      const stage = (code: string, insert: () => string | null, preview?: AskDraft['preview'], summary?: string): AskOutcome => {
        if (!current() || control.signal?.aborted) return stale()
        return {
          ok: true,
          draft: {
            code, current, ...(preview ? { preview } : {}), ...(summary ? { summary } : {}),
            apply() {
              if (!current() || control.signal?.aborted || !insert()) return false
              deps.inserted(place)
              return true
            },
          },
        }
      }
      const on = { ...control, ask: deps.ask }
      if (kind === 'widget') {
        return deps.widget.write(req, {
          ...on,
          save: code => stage(code, () => ed.insert.insertEditableTypeAfter(id, CODE_TYPE, HTML_BLOCK_LANG, code),
            widgetDraftPreview(code, deps.widget.theme)),
        })
      }
      return deps.sql.write(req, {
        ...on,
        save: ({ sql, chart, preview }) => {
          const spec = { kind: 'sql' as const, sql }
          return stage(sql, () => ed.insert.insertQueryAfter(id, chart ? { spec, viewKind: 'chart', chart } : { spec }),
            preview, chart ? chartDraftLabel(chart) : undefined)
        },
      }, { chart: kind === 'chart' ? 'create' : false })
    },
  }
}
