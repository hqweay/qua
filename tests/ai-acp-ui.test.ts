import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ui = readFileSync(new URL('../src/ui/settings/ai-acp.ts', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/styles/ai-connections.css', import.meta.url), 'utf8')
const registry = readFileSync(new URL('../src/core/ai/acp-registry.ts', import.meta.url), 'utf8')

test('ACP candidates are previewed before a local disabled draft is saved', () => {
  assert.match(ui, /preview\.dataset\.aiAcpPreview = ''/)
  assert.match(ui, /save\.dataset\.aiAcpDraftSave = ''/)
  assert.match(ui, /enabled: false/)
  assert.match(ui, /cancel\.dataset\.aiAcpDraftCancel = ''/)
  assert.match(ui, /catalogLoad\.dataset\.aiAcpCatalogLoad = ''/)
  assert.match(ui, /source: p\.source/)
  assert.match(ui, /textContent = .*chosen\.source/)
})

test('manual and pasted ACP drafts start with note tools off and cancel leaves saved config untouched', () => {
  assert.match(ui, /: \{ name: '', command: '', args: \[\], tools: 'none' \}/)
  assert.match(ui, /tools\.checked = this\.draft\.tools !== 'none'/)
  assert.match(ui, /tools\.checked = false\s+update\(\)/, 'accepted pasted config stays in the off-tools draft')
  assert.match(ui, /cancel\.addEventListener\('click', \(\) => \{ this\.draft = null; this\.render\(\) \}\)/)
  const save = ui.slice(ui.indexOf('private saveDraft()'), ui.indexOf('private draftError'))
  assert.match(save, /enabled: false/)
  assert.match(save, /draft\.tools === 'none'/)
})

test('ACP settings expose a searchable common catalog and explicit connection selection', () => {
  assert.match(ui, /search\.dataset\.aiAcpSearch = ''/)
  assert.match(ui, /button\.dataset\.aiAcpSource = source/)
  assert.match(ui, /select\.dataset\.aiAcpSelected = ''/)
  assert.match(ui, /probeBtn\.dataset\.aiAcpProbe = instance\.id/)
  assert.match(ui, /removeBtn\.dataset\.aiAcpRemove = instance\.id/)
  assert.match(ui, /input\.dataset\[key\] = instance\.id/)
  assert.match(ui, /toggle\('aiAcpEnabled', instance\.enabled/)
  assert.match(ui, /toggle\('aiAcpPinV1', instance\.protocolVersion === 1/)
  assert.match(ui, /this\.replaceInstance\(instance\.id, patch\(input\.checked\)\)/)
  assert.match(registry, /key: 'opencode'/)
})

test('late probe results are discarded after the command or arguments change', () => {
  assert.match(ui, /const fingerprint = acpInstanceFingerprint\(instance\)/)
  assert.match(ui, /check\.fingerprint === acpInstanceFingerprint\(instance\)/)
  const land = ui.indexOf('this.deps.saveAi(withAcpCapabilities(')
  const guard = ui.indexOf('if (!current || this.checkFor(current) !== request) return')
  assert.ok(guard > 0 && land > guard, 'the same live request must still own the saved capabilities')
  const save = ui.slice(ui.indexOf('private save('), ui.indexOf('private replaceInstance'))
  assert.match(save, /!nextInstance\.enabled/)
  assert.match(save, /acpInstanceFingerprint\(previous\) !== acpInstanceFingerprint\(nextInstance\)/)
  assert.match(save, /this\.checks\.delete\(previous\.id\)/)
  assert.doesNotMatch(readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), /withAcpCapabilities\(/, 'the bridge must not write preferences before the caller checks the request')
  assert.match(ui, /toggle\('aiAcpTools', instance\.tools !== 'none'/)
  assert.match(ui, /tools\.dataset\.aiAcpDraftTools = ''/)
})

test('ACP search filters existing candidate nodes without replacing the input during IME', () => {
  const search = ui.slice(ui.indexOf("search.addEventListener('compositionstart'"), ui.indexOf('const sourceTabs'))
  assert.doesNotMatch(search, /this\.render\(/)
  assert.match(search, /compositionstart/)
  assert.match(search, /compositionend/)
  assert.match(search, /this\.filterCandidates\(\)/)
  assert.match(ui, /candidate\.hidden = !matches/)
  assert.match(ui, /ui\.ai\.acp\.search\.empty/)
})

test('removing the selected ACP instance leaves an explicit unavailable selection', () => {
  const remove = ui.slice(ui.indexOf('private removeInstance'), ui.indexOf('private async probe'))
  assert.match(remove, /selected = this\.deps\.ai\(\)\.acpSelectedId === id \? id : undefined/)
  assert.match(ui, /selectOptions\.push\(\{ value: selected, label: t\('ui\.ai\.acp\.selectUnavailable'\) \}\)/)
})

test('probe and user-triggered authentication share one ticket path and notify on landed results', () => {
  assert.match(ui, /private async runCheck\(id: string, methodId\?: string\)/)
  assert.match(ui, /await this\.runCheck\(id\)/)
  assert.match(ui, /await this\.runCheck\(id, methodId\)/)
  assert.match(ui, /this\.deps\.saveAi\(withAcpCapabilities\(this\.deps\.ai\(\), current, result\.ok \? result\.capabilities : null\)\)/)
  assert.match(ui, /focusPicker\(\): void/)
  assert.match(ui, /search\.scrollIntoView\?\.\(\{ block: 'nearest' \}\)/)
})

test('rerenders preserve expanded cards, focused controls, and text selection', () => {
  assert.match(ui, /const openIds = new Set/)
  assert.match(ui, /details\.open = id !== undefined && \(openIds\.has\(id\) \|\| expandId === id\)/)
  assert.match(ui, /target\.setSelectionRange\(selection\.start, selection\.end\)/)
  assert.match(ui, /this\.render\(savedId\)/)
  assert.match(ui, /this\.focusSavedInstance\(expandId\)/)
  assert.match(ui, /editBtn\.addEventListener\('click', \(\) => this\.openDraft\(instance, instance\.id\)\)/)
})

test('valid saved capabilities are restored on restart and draft limits show a reason', () => {
  assert.match(ui, /assistantAcpCapabilities\(this\.deps\.ai\(\), instance\)/)
  assert.match(ui, /ui\.ai\.acp\.status\.lastAvailable/)
  for (const key of ['nameRequired', 'nameTooLong', 'commandRequired', 'commandTooLong', 'tooManyArgs', 'argTooLong', 'tooManyInstances', 'invalidText']) {
    assert.match(ui, new RegExp(`ui\\.ai\\.acp\\.draft\\.error\\.${key}`))
  }
  assert.match(ui, /save\.disabled = currentIssue !== undefined/)
  assert.match(ui, /baseName\.slice\(0, ACP_REGISTRY_MAX_NAME - suffix\.length\)/)
})

test('candidate commands use a compact two-column layout and remain fully visible in preview', () => {
  assert.match(css, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(ui, /candidateCommand\.className = 'ai-acp-candidate-command ui-ellipsis'/)
  assert.match(ui, /candidateCommand\.title = candidate\.command/)
  assert.match(ui, /command\.textContent = chosen\.command/)
  const renderedTop = ui.slice(ui.indexOf('private render('), ui.indexOf('const picker'))
  assert.doesNotMatch(renderedTop, /ui\.ai\.acp\.security|ui\.ai\.acp\.enableHint/)
  assert.match(ui, /ui\.ai\.acp\.security/)
  assert.match(ui, /ui\.ai\.acp\.enableHint/)
})

test('ACP connection controls remain usable in narrow layouts and with keyboard focus', () => {
  assert.match(css, /@container \(max-width: 460px\)/, 'settings width, not the outer Electron window, determines the compact layout')
  assert.match(css, /:focus-visible/)
  assert.match(css, /overflow-wrap: anywhere/)
  assert.match(css, /var\(--ui-[^)]+\)/)
  assert.doesNotMatch(css, /var\(--c-/)
})
