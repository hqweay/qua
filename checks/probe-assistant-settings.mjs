/**
 * Isolated Electron probe for the assistant's AI settings entry, route summary,
 * quick jumps, recipe authorization, and opt-in delegation persistence.
 * Run after `pnpm build:test && pnpm build:electron`: `node checks/probe-assistant-settings.mjs`.
 * Optional screenshots go to `QUA_ASSISTANT_SHOTS` via the shared local fixture.
 */
import assert from 'node:assert/strict'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const readDevice = () => page.evaluate(() => JSON.parse(localStorage.getItem('qua.device') ?? '{}'))
const devicePrefs = raw => raw.data?.prefs ?? raw
const readAi = async () => {
  const raw = await readDevice()
  return devicePrefs(raw).ai ?? {}
}
const jump = async (selector, tab) => {
  await page.locator(selector).click()
  await page.locator(`button[data-ai-tab="${tab}"][aria-selected="true"]`).waitFor()
}
let page

await withStreamingAssistant(async context => {
  page = context.page
  const { card, shot } = context

  await card.locator('.batch-settings-btn').click()
  await page.locator('.settings-page--ai .ai-config-overview').waitFor()

  const overview = page.locator('.ai-config-overview')
  const valueOf = async tab => overview.locator(`.ai-config-overview-card[data-ai-overview="${tab}"] .ai-config-overview-value`).innerText()
  const routeCard = overview.locator('.ai-config-overview-card[data-ai-overview="model"]')
  assert.equal(await routeCard.getAttribute('data-state'), 'set', 'configured model route should be marked configured')
  assert.match(await valueOf('model'), /本地模型.*local-chat/, 'route summary must come from the configured provider and model')
  await overview.getByText(/不支持|暂无已登录/).waitFor()
  assert.match(await valueOf('recipes'), /每次先确认/, 'recipe event authorization starts in ask mode')
  await shot('ai-settings-wide', page.locator('.settings-face'))

  await jump('.ai-config-overview-card[data-ai-overview="model"]', 'model')
  assert.equal(await page.locator('[data-settings="ai-model"]').count(), 1, 'route quick-jump must open model settings')
  const prompt = page.locator('[data-settings="ai-model"] [data-ai-global-prompt-input]')
  assert.equal(await page.locator('[data-settings="ai-model"] [data-ai-toggle="page"]').count(), 1)
  await prompt.fill('先概括结论，再附上对应的笔记出处。')
  await page.locator('[data-ai-tab="model"]').press('ArrowDown')
  await page.locator('[data-ai-tab="skills"][aria-selected="true"]').waitFor()
  const skillToggle = page.locator('[data-ai-skill-toggle="builtin/plan"]')
  const shortcut = card.locator('.batch-skill-shortcut[data-skill-id="builtin/plan"]')
  await shortcut.waitFor()
  await skillToggle.click()
  await shortcut.waitFor({ state: 'detached' })
  assert.equal(await card.locator('.batch-skill-shortcut[data-skill-id="builtin/recap"]').count(), 1)
  await skillToggle.click()
  await shortcut.waitFor()
  console.log('PASS disabling and enabling a skill updates a separate visible assistant immediately')
  await page.locator('[data-ai-tab="skills"]').press('ArrowUp')
  assert.equal(await prompt.inputValue(), '先概括结论，再附上对应的笔记出处。')
  assert.equal((await readAi()).globalSystemPrompt, undefined, 'changing tabs does not silently apply instructions')
  await shot('ai-settings-defaults', page.locator('.settings-face'))
  console.log('PASS instruction draft survived keyboard navigation without changing saved preferences')
  assert.equal(await overview.locator('[data-ai-overview-card="delegation"]').count(), 0)
  assert.match(await overview.locator('[data-ai-overview-card="external"]').innerText(), /外部 MCP/)
  assert.equal(await page.locator('[data-settings="ai-model"] .ai-override-row').count(), 0)
  await jump('[data-open-ai-recipes]', 'recipes')
  assert.ok(await page.locator('[data-settings="ai-recipes"] .ai-override-row').count() > 0)
  await jump('button[data-ai-tab="model"]', 'model')
  await jump('.ai-config-overview-card[data-ai-overview="recipes"]', 'recipes')
  assert.equal(await page.locator('[data-settings="ai-recipes"]').count(), 1, 'event authorization quick-jump must open recipe settings')
  assert.equal(await page.locator('[data-ai-toggle="delegation"]').count(), 0, 'recipe authorization must not be the delegation toggle')
  await jump('button[data-ai-tab="agents"]', 'agents')

  const toggle = page.locator('[data-ai-toggle="delegation"]')
  assert.equal(await toggle.count(), 0, 'agent connections do not control extra delegation')
  const initialRaw = await readDevice()
  const initialPrefs = devicePrefs(initialRaw)
  assert.notEqual(initialPrefs.ai?.delegation, true, 'temporary fixture starts with delegation disabled')
  const revealDelegation = async () => {
    await jump('button[data-ai-tab="model"]', 'model')
    const disclosure = page.locator('[data-settings="ai-model"] details.ai-config-advanced')
    assert.equal(await disclosure.evaluate(el => el.open), false)
    assert.equal(await toggle.isVisible(), false)
    await disclosure.locator('summary').press('Enter')
    await toggle.waitFor()
    assert.equal(await disclosure.locator('[data-settings-group="ai-delegation"]').count(), 1)
    assert.match(await disclosure.innerText(), /原生|自带的子代理/)
  }

  const codex = page.locator('details[data-ai-agent="codex"]')
  const command = codex.locator('[data-ai-agent-command]')
  assert.equal(await command.isVisible(), false)
  await codex.locator('summary').click()
  await command.waitFor()
  assert.equal(await codex.evaluate(el => el.open), true)
  await codex.locator('summary').press('Enter')
  assert.equal(await command.isVisible(), false)
  console.log('PASS keyboard and pointer open and close the per-provider settings, no external sign-in')

  await revealDelegation()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false', 'delegation must be disabled by default')
  await toggle.scrollIntoViewIfNeeded()
  await shot('ai-settings-delegation-off', page.locator('.settings-face'))
  await toggle.click()
  await page.waitForFunction(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).ai?.delegation === true
  })
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  const enabledAi = await readAi()
  assert.equal(enabledAi.delegation, true, 'delegation preference must persist independently')
  assert.equal(enabledAi.authMode, 'ask', 'delegation must not enable recipe event authorization')
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua && localStorage.getItem('qua.device')))
  await page.evaluate(() => window.__qua.quiet?.(true))
  await page.locator('#assistant-toggle').click()
  await page.locator('.ai-batch[data-view="dock"] .batch-settings-btn').click()
  await revealDelegation()
  assert.equal(await page.locator('[data-ai-toggle="delegation"]').getAttribute('aria-checked'), 'true', 'enabled delegation must survive reload')

  await page.locator('[data-ai-toggle="delegation"]').click()
  await page.waitForFunction(() => {
    const raw = JSON.parse(localStorage.getItem('qua.device') ?? '{}')
    return (raw.data?.prefs ?? raw).ai?.delegation !== true
  })
  const revertedRaw = await readDevice()
  const revertedPrefs = devicePrefs(revertedRaw)
  const expectedPrefs = structuredClone(initialPrefs)
  const actualPrefs = structuredClone(revertedPrefs)
  delete expectedPrefs.ai?.delegation
  delete actualPrefs.ai?.delegation
  assert.deepEqual(actualPrefs, expectedPrefs, 'toggle on then off must preserve all other device preferences')
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__qua && localStorage.getItem('qua.device')))
  await page.evaluate(() => window.__qua.quiet?.(true))
  await page.locator('#assistant-toggle').click()
  await page.locator('.ai-batch[data-view="dock"] .batch-settings-btn').click()
  await revealDelegation()
  assert.equal(await page.locator('[data-ai-toggle="delegation"]').getAttribute('aria-checked'), 'false', 'reverted delegation must remain disabled after reload')
  assert.equal((await readAi()).authMode, 'ask', 'recipe authorization must remain unchanged through toggle and reload')

  await page.setViewportSize({ width: 940, height: 820 })
  await shot('ai-settings-narrow', page.locator('.settings-face'))
  const narrow = await overview.evaluate(el => {
    const widths = node => [node.className, node.clientWidth, node.scrollWidth, node.getBoundingClientRect().width]
    return [el.parentElement, el, el.firstElementChild, ...el.querySelectorAll('.ai-config-overview-card'), el.nextElementSibling].map(widths)
  })
  console.log('Narrow settings geometry', narrow)
  await page.evaluate(() => window.__qua.setTheme('dark'))
  await shot('ai-settings-narrow-dark', page.locator('.settings-face'))
  for (const [name, width, content] of narrow) {
    assert.ok(width > 0 && content <= width, name + ' overflows at ' + width + 'px with ' + content + 'px content')
  }
  await page.setViewportSize({ width: 760, height: 820 })
  await card.locator('.batch-settings-btn').click()
  await page.waitForFunction(() => (document.querySelector('.ai-config-overview')?.clientWidth ?? 0) > 300)
  await shot('ai-settings-single', page.locator('.settings-face'))
  assert.equal(await overview.evaluate(el => el.scrollWidth <= el.clientWidth), true)
  console.log('PASS returning to settings from the single-pane assistant reveals the center without closing the chat')
  console.log('PASS AI settings: configured route and capability summaries, quick-jumps, independent recipe authorization/delegation, default-off persistence, revert, and preference preservation')
})
