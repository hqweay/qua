import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const review = readFileSync(new URL('../src/ui/overlay/ai-review.ts', import.meta.url), 'utf8')
const text = readFileSync(new URL('../src/ui/overlay/ai-text.ts', import.meta.url), 'utf8')
const steps = readFileSync(new URL('../src/ui/overlay/ai-steps.ts', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/styles/overlays.css', import.meta.url), 'utf8')

test('text recipe previews complete snapshots as safe streaming Markdown while pending', () => {
  assert.match(text, /createMarkdownStreamRenderer\(body\)/)
  assert.match(text, /update: \(text\) => stream\.update\(text\)/)
  assert.match(text, /stream\.finish\(ready\.text\)/)
  assert.match(text, /dataset\.aiTextSource = ''/, 'raw-source toggle has a stable probe')
  assert.match(text, /body\.textContent = ready\.text/, 'raw Markdown is rendered as text, never interpreted as HTML')
  assert.match(text, /source\.setAttribute\('aria-pressed', String\(view === 'source'\)\)/)
  assert.match(text, /footer\.replaceChildren\(source, insert, copy, close\)/)
  assert.doesNotMatch(text, /host\.replaceChildren\(/, 'completion preserves the preview container')
  assert.match(text, /ready\.onInsert\(\)/)
  assert.match(text, /ready\.onCopy\(\)/)
  assert.match(review, /preview: \(text\) =>/)
  assert.match(review, /disposePreview\(\)/)
  assert.match(review, /phase !== 'pending' \|\| !livePreview/, 'late stream snapshots after cancel or fill are ignored')
  assert.match(review, /if \(cancel\) o\.onCancel\(\)/, 'dismiss aborts only an in-flight request')
  assert.match(css, /\.ai-text-body\.batch-markdown/)
})

test('review context is text-only on pending and ready surfaces; steps wait for parsed rows', () => {
  assert.match(review, /el\.textContent = text/)
  assert.match(review, /aiReviewContext\(o\.contextLabel\)/)
  assert.match(steps, /function renderSteps\([\s\S]*?contextLabel\?: string\)/)
  assert.match(steps, /host\.dataset\.aiStepsReady = ''/)
  assert.doesNotMatch(steps, /createPendingPreview/)
  assert.match(review, /className = 'ui-ellipsis'/)
  assert.match(review, /dataset\.aiReviewContext/)
  assert.doesNotMatch(css, /icon-proposals-context/)
})
