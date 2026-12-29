import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PropsDraftState, draftIsOpenFor, toggleDraftForm } from '../src/ui/block-ui/props-add-form.ts'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('declared form stays scoped to the explicitly selected tag', () => {
  const draft = new PropsDraftState()
  toggleDraftForm(draft, 'declared', 'tag-a')
  assert.equal(draftIsOpenFor(draft, 'tag-a'), true)
  assert.equal(draftIsOpenFor(draft, 'tag-b'), false)

  toggleDraftForm(draft, 'declared', 'tag-b')
  assert.equal(draft.formOpen, 'declared', 'picking another tag moves the open form')
  assert.equal(draftIsOpenFor(draft, 'tag-a'), false)
  assert.equal(draftIsOpenFor(draft, 'tag-b'), true)

  toggleDraftForm(draft, 'declared', 'tag-b')
  assert.equal(draft.formOpen, null, 'clicking the same tag closes its form')
  assert.equal(draft.declaredOwnerId, null)
})

test('member property panel keeps one value row and gives each bound tag its own declaration group', () => {
  const panel = read('src/ui/block-ui/properties.ts')
  const section = read('src/ui/block-ui/declared-fields-section.ts')
  assert.match(panel, /this\.fields\.render\(target, rows, labels, \{ disambiguateSource: true \}\)/)
  assert.match(panel, /if \(prevBlockId !== target\.id\) this\.declaredByTag\.clear\(\)/, 'changing panel target clears prior tag editor state')
  assert.match(panel, /const boundTags = this\.deps\.tags\(target\)\.filter/)
  assert.match(panel, /!renderedOwners\.has\(tag\.id\)/, 'a tag that is the panel target is not rendered twice')
  assert.match(panel, /section\.render\(labels, \{ scopedOwner: true \}\)/)
  assert.match(section, /section\.dataset\.declaredOwnerId = target\.id/)
  assert.match(section, /draftIsOpenFor\(this\.deps\.draft, target\.id\)/)
  assert.match(section, /this\.deps\.undeclareField\(target, item\.id, del\)/, 'removal keeps the existing owner-scoped guarded path')
})
