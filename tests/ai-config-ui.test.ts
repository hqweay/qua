import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ui = readFileSync(new URL('../src/ui/settings/ai-config.ts', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/styles/ai-config.css', import.meta.url), 'utf8')

test('AI overview derives its default route and agent status from existing state', () => {
  assert.match(ui, /assistantDefaultTarget\(ai\)/, 'overview follows the actual chat route, including the selected ACP instance')
  assert.match(ui, /assistantAcpCapabilities\(ai, instance\)/, 'only verified capabilities for this instance count as connected')
  assert.match(ui, /new AiAcpView\(this\.deps\)/)
  assert.match(ui, /deps\.saveAi\(next\)\s+this\.renderOverview\(\)/)
  assert.match(ui, /this\.agentStore\.supported\(\)/)
  assert.match(ui, /this\.agentStore\.isLoaded\(\)/)
  assert.match(ui, /this\.agentStore\.subscribe\(\(\) => this\.renderOverview\(\)\)/)
  assert.match(ui, /item\.install === 'ready' && item\.login === 'logged-in'/)
  const overview = ui.slice(ui.indexOf('private renderOverview():'), ui.indexOf('private buildOverview()'))
  assert.doesNotMatch(overview, /fetch\(|webTest|readQuota|refreshSecrets/, 'overview only reads saved route and existing agent detections')
  assert.doesNotMatch(overview, /replaceChildren/, 'state updates only refresh the existing summary values')
  assert.doesNotMatch(ui, /ai-config-overview-head/, 'do not repeat the settings page heading inside the overview')
})

test('delegation stays separate from model and event-call authorization', () => {
  assert.match(ui, /settingGroup\(\{ title: 'ui\.ai\.delegation\.title', name: 'ai-delegation' \}/)
  assert.match(ui, /name: 'delegation'/)
  assert.match(ui, /'ui\.ai\.overview\.eventAccess'/)
  const advanced = ui.slice(ui.indexOf('private advancedSettings():'), ui.indexOf('private closeModelPicker('))
  assert.match(advanced, /createElement\('details'\)/)
  assert.doesNotMatch(advanced, /\.open\s*=\s*true/)
  assert.match(advanced, /ai\.delegation === true/)
  assert.match(advanced, /else delete ai\.delegation/)
  assert.doesNotMatch(ui, /overviewCard\('delegation'/)
  assert.match(ui, /overviewCard\('external', 'cable', 'ui\.ai\.overview\.mcp', 'mcp'\)/)
  assert.match(ui, /enabledExternalMcpServers\(servers\)\.length/)
  const model = ui.slice(ui.indexOf('private sectionModel('), ui.indexOf('private sectionRecipes('))
  assert.match(model, /this\.advancedSettings\(\)/)
  assert.doesNotMatch(model, /this\.recipeOverrideRow\(/)
  assert.match(model, /this\.selectTab\('recipes'\)/)
})

test('AI navigation keeps tab keys, keyboard behavior, and a narrow-screen layout', () => {
  for (const tab of ['providers', 'model', 'quota', 'recipes', 'agents', 'skills', 'mcp', 'web']) {
    assert.match(ui, new RegExp(`tab: '${tab}'`))
  }
  assert.match(ui, /b\.dataset\.aiTab = tab/)
  assert.match(ui, /e\.key === 'ArrowRight'/)
  assert.match(ui, /e\.key === 'ArrowDown'/)
  assert.match(css, /@container \(max-width: 460px\)/)
  assert.match(css, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/)
  assert.match(css, /overflow: visible/)
  assert.match(css, /:focus-visible/)
})
