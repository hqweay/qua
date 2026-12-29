import test from 'node:test'
import assert from 'node:assert/strict'
import { createSqlPort } from '../src/app/wiring/sql-blocks.ts'
import { paintSqlDraftPreview } from '../src/ui/query/sql-draft-preview.ts'
import type { SqlReply } from '../src/core/query/sql.ts'
import { t } from '../src/core/infra/msg.ts'

class PreviewElement {
  readonly tagName: string
  constructor(tagName = '') { this.tagName = tagName }
  className = ''
  textContent = ''
  scope = ''
  tabIndex = 0
  readonly dataset: Record<string, string> = {}
  readonly attrs: Record<string, string> = {}
  readonly children: PreviewElement[] = []
  parentElement: PreviewElement | null = null
  append(...items: PreviewElement[]): void {
    for (const item of items) {
      item.parentElement = this
      this.children.push(item)
    }
  }
  replaceChildren(...items: PreviewElement[]): void {
    for (const child of this.children) child.parentElement = null
    this.children.length = 0
    this.append(...items)
  }
  setAttribute(name: string, value: string): void { this.attrs[name] = value }
  remove(): void {
    if (!this.parentElement) return
    const at = this.parentElement.children.indexOf(this)
    if (at >= 0) this.parentElement.children.splice(at, 1)
    this.parentElement = null
  }
  createTHead(): PreviewElement {
    const head = new PreviewElement('thead')
    this.append(head)
    return head
  }
  createTBody(): PreviewElement {
    const body = new PreviewElement('tbody')
    this.append(body)
    return body
  }
  insertRow(): PreviewElement {
    const row = new PreviewElement('tr')
    this.append(row)
    return row
  }
  insertCell(): PreviewElement {
    const cell = new PreviewElement('td')
    this.append(cell)
    return cell
  }
}

const result = (label: string): Extract<SqlReply, { status: 'ok' }> => ({
  status: 'ok', columns: ['name', 'value', 'other'],
  rows: Array.from({ length: 8 }, (_, i) => [`${label}-${i}`, i, 'x']), total: 8, exact: true,
})
const tableOf = (host: PreviewElement): PreviewElement => host.children[1]!.children[0]!
const cellsOf = (table: PreviewElement): string[] => table.children[1]!.children.flatMap((row) => row.children.map((cell) => cell.textContent))

test('preview reuses SQL result paint, caps tables at five rows and disposes owned DOM', () => {
  const oldDocument = globalThis.document
  ;(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new PreviewElement(tag) }
  try {
    const host = new PreviewElement()
    const dispose = paintSqlDraftPreview(host as unknown as HTMLElement, result('FINAL'))
    assert.equal(host.dataset.sqlDraftPreview, '1')
    assert.equal(host.children[0]!.attrs.role, 'status')
    const table = tableOf(host)
    assert.equal(table.children[1]!.children.length, 5)
    assert.equal(cellsOf(table).filter((text) => text.startsWith('FINAL-')).length, 5)
    dispose()
    assert.equal(host.children.length, 0)
    assert.equal(host.dataset.sqlDraftPreview, undefined)

    const fallbackHost = new PreviewElement('host')
    const fallbackReply = result('FALLBACK')
    const fallbackDispose = paintSqlDraftPreview(fallbackHost as unknown as HTMLElement, fallbackReply, {
      kind: 'bar', x: 'missing', y: ['value'],
    })
    assert.equal(tableOf(fallbackHost).tagName, 'table', 'chart compile failure falls back to a table')
    assert.equal(fallbackHost.children[0]!.textContent, t('ui.sql.draftPreviewCount', { shown: 5, total: 8 }))
    fallbackDispose()
  } finally {
    if (oldDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = oldDocument
  }
})

test('SQL port preview captures only the final successful run and does not rerun or send rows to the model', async () => {
  const oldDocument = globalThis.document
  ;(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new PreviewElement(tag) }
  try {
    const replies = [result('FIRST_PRIVATE_ROW'), result('FINAL_PRIVATE_ROW')]
    let runCount = 0
    let modelInput = ''
    let preview: ((host: HTMLElement) => void | (() => void)) | undefined
    let turn = 0
    const port = createSqlPort({
      bridge: { sql: async () => replies[runCount++]! },
      store: { subscribe: () => () => undefined } as never,
      flush: async () => true,
      open: () => undefined,
      layers: {} as never,
      propDefs: () => [],
      createAsk: () => async (_system, user) => {
        modelInput += user
        const sql = turn++ === 0 ? "SELECT 1 FROM tags WHERE tag = '未知'" : 'SELECT 2'
        return { ok: true, text: `\`\`\`sql\n${sql}\n\`\`\``, reason: '' }
      },
      vocab: () => ({ tags: ['读书'], fields: [] }),
    })
    await port.write({ need: 'x', code: '', error: '' }, {
      progress: () => undefined,
      save: (saved) => {
        preview = saved.preview
        return { ok: true }
      },
    })
    assert.equal(runCount, 2)
    assert.equal(modelInput.includes('FIRST_PRIVATE_ROW'), false)
    assert.equal(modelInput.includes('FINAL_PRIVATE_ROW'), false)
    assert.ok(preview)
    const host = new PreviewElement()
    const dispose = preview!(host as unknown as HTMLElement)
    assert.equal(runCount, 2, '打开本地预览不再次调用 SQL')
    assert.equal(cellsOf(tableOf(host)).some((text) => text.startsWith('FINAL_PRIVATE_ROW')), true)
    assert.equal(cellsOf(tableOf(host)).some((text) => text.startsWith('FIRST_PRIVATE_ROW')), false)
    dispose?.()
  } finally {
    if (oldDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = oldDocument
  }
})
