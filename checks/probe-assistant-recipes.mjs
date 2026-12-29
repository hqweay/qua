/**
 * Hidden Electron probe for recipe drafts and real menu execution.
 * Run after `pnpm build:test && pnpm build:electron`: `node checks/probe-assistant-recipes.mjs`.
 * Optional screenshots use `QUA_ASSISTANT_SHOTS` through the shared local fixture.
 */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { withStreamingAssistant } from './assistant-stream-fixture.mjs'

const prefsOf = raw => raw.data?.prefs ?? raw
const overrideId = '8'.repeat(32)
const overrideModel = 'recipe-probe-model'

await withStreamingAssistant(async ({ page, model, shot, nextChat, send, finish }) => {
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('qua.device') ?? '{}'))
  const ai = async () => prefsOf(await read()).ai ?? {}
  const escapeCss = value => page.evaluate(text => CSS.escape(text), value)
  const jump = async (selector, tab) => {
    await page.locator(selector).click()
    await page.locator(`button[data-ai-tab="${tab}"][aria-selected="true"]`).waitFor()
  }

  assert.deepEqual((await ai()).configs.map(c => c.models), [[model], [overrideModel]])
  const assistant = page.locator('.ai-batch[data-view="dock"]:not([hidden])')
  await assistant.locator('.batch-settings-btn').click()
  await page.locator('.settings-page--ai .ai-config-overview').waitFor()
  await jump('.ai-config-overview-card[data-ai-overview="recipes"]', 'recipes')
  const settings = page.locator('[data-settings="ai-recipes"]')
  const customs = () => settings.locator('[data-ai-recipe]:not([data-ai-recipe^="builtin/"])')
  const cardById = id => settings.locator(`[data-ai-recipe="${id}"]`)
  const closeSettings = async () => {
    await page.evaluate(() => window.__qua.invoke('core.tab/close'))
    await page.locator('#editor .blk[data-block-id]').first().waitFor()
  }
  const library = async () => {
    const reply = await page.evaluate(() => window.qua.getSetting('view-state'))
    if (reply.status === 'empty') return {}
    assert.equal(reply.status, 'ok', 'recipe checks require an open library')
    return JSON.parse(reply.value)
  }
  const savedIds = async () => (await library()).aiRecipes?.map(recipe => recipe.id) ?? []
  const menuIds = async () => (await library()).aiMenuRecipes ?? []
  const waitForSaved = async (ids, id, present = true) => {
    const limit = Date.now() + 8000
    while ((await ids()).includes(id) !== present) {
      assert.ok(Date.now() < limit, `library did not persist ${ids.name} for ${id} (expected ${present})`)
      await delay(50)
    }
  }

  await settings.locator('[data-ai-recipe-add]').click()
  assert.equal(await customs().count(), 1, 'new draft ID selects one custom recipe card')
  let draft = customs().last()
  const cancelledId = await draft.getAttribute('data-ai-recipe')
  const cancelledCard = cardById(await escapeCss(cancelledId))
  assert.equal(await draft.getAttribute('data-ai-recipe-state'), 'draft')
  assert.equal((await savedIds()).includes(cancelledId), false, 'draft is not persisted before Save')
  assert.equal(await draft.locator('input[data-ai-recipe-field="name"]').evaluate(node => node === document.activeElement), true)
  assert.equal(await draft.locator('select[data-ai-recipe-field="output"]').inputValue(), 'text')
  await draft.locator('[data-ai-recipe-action="save"]').click()
  await draft.locator('[data-ai-recipe-error]').waitFor()
  assert.equal((await savedIds()).includes(cancelledId), false, 'missing instruction must leave the draft editable')
  assert.equal(await draft.locator('textarea[data-ai-recipe-field="instruction"]').evaluate(node => node === document.activeElement), true)
  await draft.locator('[data-ai-recipe-action="cancel"]').click()
  assert.equal(await cancelledCard.count(), 0)
  assert.equal((await savedIds()).includes(cancelledId), false, 'Cancel discards the draft')
  console.log('PASS cancel removes a new draft without saving it')

  await settings.locator('[data-ai-recipe-add]').click()
  assert.equal(await customs().count(), 1, 'new custom recipe card is unique')
  draft = customs().last()
  const recipeId = await draft.getAttribute('data-ai-recipe')
  const safeRecipeId = await escapeCss(recipeId)
  const recipeCard = () => cardById(safeRecipeId)
  const recipeName = '整理会议纪要'
  await draft.locator('input[data-ai-recipe-field="name"]').fill(recipeName)
  await draft.locator('textarea[data-ai-recipe-field="instruction"]').fill('把要点整理成表格，标明每一项的进展。')
  await draft.locator('select[data-ai-recipe-field="output"]').selectOption('text')
  assert.equal(await draft.getAttribute('data-ai-recipe-output'), 'text')
  await jump('button[data-ai-tab="model"]', 'model')
  await jump('button[data-ai-tab="recipes"]', 'recipes')
  draft = recipeCard()
  await draft.waitFor()
  assert.equal(await draft.getAttribute('data-ai-recipe-state'), 'draft')
  assert.equal(await draft.locator('input[data-ai-recipe-field="name"]').inputValue(), recipeName)
  assert.equal((await savedIds()).includes(recipeId), false, 'tab navigation does not save a draft')
  await shot('ai-recipe-draft', draft)
  await draft.locator('[data-ai-recipe-action="save"]').click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-state'), 'saved')
  await closeSettings()
  await assistant.locator('.batch-settings-btn').click()
  await jump('.ai-config-overview-card[data-ai-overview="recipes"]', 'recipes')
  await recipeCard().waitFor()
  await waitForSaved(savedIds, recipeId)
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-state'), 'saved', 'saved recipe survives unmounting the AI settings')
  assert.equal(await recipeCard().getAttribute('data-ai-recipe'), recipeId, 'clip targets the real saved recipe card')
  await shot('ai-recipe-card-saved', recipeCard())
  console.log('PASS draft survives leaving and returning; explicit Save persists its recipe card')

  await recipeCard().locator('[data-ai-recipe-action="edit"]').click()
  await recipeCard().locator('input[data-ai-recipe-field="name"]').fill('只改草稿')
  await settings.locator('[data-ai-recipe="builtin/organize"] [data-ai-recipe-action="edit"]').click()
  const copy = settings.locator('[data-ai-recipe-state="draft"]')
  const copyId = await copy.getAttribute('data-ai-recipe')
  assert.equal(await copy.locator('[data-ai-recipe-enabled]').getAttribute('aria-checked'), 'true')
  assert.equal((await savedIds()).includes(copyId), false)
  assert.equal((await menuIds()).includes(copyId), false)
  assert.equal(await settings.locator('[data-ai-recipe-editor]').count(), 1)
  await copy.locator('details.ai-recipe-advanced > summary').click()
  await copy.locator('select[data-ai-recipe-field="promptMode"]').selectOption('raw')
  await copy.locator('textarea[data-ai-recipe-field="instruction"]').fill('{{unknown_variable}}')
  await copy.locator('[data-ai-recipe-action="save"]').click()
  await copy.locator('[data-ai-recipe-error]').waitFor()
  assert.match(await copy.locator('[data-ai-recipe-error]').innerText(), /unknown_variable/)
  assert.equal((await savedIds()).includes(copyId), false)
  await copy.locator('[data-ai-recipe-action="cancel"]').click()
  await recipeCard().locator('[data-ai-recipe-action="edit"]').click()
  assert.equal(await recipeCard().locator('input[data-ai-recipe-field="name"]').inputValue(), '只改草稿')
  await recipeCard().locator('[data-ai-recipe-action="cancel"]').click()
  assert.equal(await recipeCard().locator('.ai-recipe-identity .settings-name').innerText(), recipeName)
  console.log('PASS copy cancellation, unknown variable and separate unsaved edits do not overwrite saved recipes')

  const toggle = () => recipeCard().locator(`[data-ai-recipe-enabled="${safeRecipeId}"]`)
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'disabled')
  await recipeCard().locator('[data-ai-recipe-action="edit"]').click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-state'), 'editing')
  await toggle().click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'enabled', 'editing shows the staged menu value')
  assert.equal((await menuIds()).includes(recipeId), false, 'edit toggle does not persist before Save')
  await jump('button[data-ai-tab="model"]', 'model')
  await jump('button[data-ai-tab="recipes"]', 'recipes')
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'enabled', 'tab redraw keeps the staged menu value')
  assert.equal((await menuIds()).includes(recipeId), false, 'tab redraw still does not persist the edit')
  await recipeCard().locator('[data-ai-recipe-action="cancel"]').click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'disabled', 'Cancel restores the saved menu value')
  assert.equal((await menuIds()).includes(recipeId), false, 'Cancel leaves menu preferences unchanged')
  console.log('PASS editing stages menu changes across tab redraws and Cancel discards them')

  await recipeCard().locator('[data-ai-recipe-action="edit"]').click()
  await toggle().click()
  assert.equal((await menuIds()).includes(recipeId), false, 'edit menu remains staged before save')
  await jump('button[data-ai-tab="model"]', 'model')
  await jump('button[data-ai-tab="recipes"]', 'recipes')
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'enabled')
  await recipeCard().locator('[data-ai-recipe-action="save"]').click()
  await waitForSaved(menuIds, recipeId)
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-state'), 'saved')
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'enabled', 'Save commits the staged menu value')
  console.log('PASS Save commits an edited recipe menu change')

  await toggle().click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'disabled')
  await waitForSaved(menuIds, recipeId, false)
  await toggle().click()
  assert.equal(await recipeCard().getAttribute('data-ai-recipe-menu'), 'enabled')
  await waitForSaved(menuIds, recipeId)
  console.log('PASS saved card switches persist immediately in the active library')

  assert.equal((await ai()).recipeModels?.[recipeId], undefined, 'recipe inherits the default route initially')
  await shot('ai-recipe-model-inherited', recipeCard())
  await closeSettings()
  await page.evaluate(() => window.__qua.invoke('core.page/create', { name: '配方审阅' }))
  await page.locator('#editor .blk[data-depth="1"] .blk-flow').last().click()
  await page.keyboard.type('Source note for recipe preview')

  const target = page.locator('#editor .blk[data-block-id]').filter({ hasText: 'Source note for recipe preview' }).last()
  const targetId = await target.getAttribute('data-block-id')
  assert.ok(targetId, 'fixture provides a real block target')
  const noteId = await page.evaluate(() => window.__qua.pages().find(item => item.title === '配方审阅')?.id)
  assert.ok(noteId, 'the saved page can be reopened after settings')
  const openRecipe = async () => {
    const marker = page.locator(`#editor .blk[data-block-id="${targetId}"] .marker`)
    if (!await marker.count()) {
      await page.evaluate(pageId => window.__qua.invoke('core.page/open', { pageId }), noteId)
    }
    await marker.click({ button: 'right' })
    const roots = page.locator('.layer:not(.layer-sub)')
    assert.equal(await roots.count(), 1, 'one root menu is open for the block action')
    const aiRow = roots.locator('.layer-item').filter({ has: page.locator('.layer-label').filter({ hasText: /^AI$/ }) })
    if (await aiRow.count() !== 1) console.log('Available menu labels', await roots.locator('.layer-label').allTextContents())
    assert.equal(await aiRow.count(), 1, 'AI submenu entry is unique in the opened block menu')
    await aiRow.click()
    const submenu = page.locator('.layer-sub')
    await submenu.waitFor()
    assert.equal(await submenu.count(), 1, 'opening AI adds one submenu layer')
    const row = submenu.locator(`[data-id="ai-recipe/${safeRecipeId}"]`)
    assert.equal(await row.locator('.layer-label').textContent(), recipeName)
    assert.equal(await row.count(), 1, 'enabled recipe has one row in the real AI submenu')
    return row
  }
  const before = await page.evaluate(() => window.__qua.allBlocks().length)
  const beginRun = async () => {
    const row = await openRecipe()
    const pending = nextChat()
    await row.click()
    return pending
  }
  const first = await beginRun()
  assert.equal(first[1].model, model, 'real menu dispatch inherits the default route')
  const aborted = once(first[0], 'close', { signal: AbortSignal.timeout(5000) })
    .then(() => first[0].destroyed && !first[0].writableEnded, () => false)
  const header = '| Field | Value |\n| --- | --- |\n'
  send(first[0], header + '| first | partial |\n')
  const pendingReview = page.locator('[data-ai-text-pending]')
  await pendingReview.waitFor()
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-ai-text-pending] [data-ai-text-body]')?.textContent ?? ''
    return body.includes('Field') && body.includes('Value')
  })
  assert.equal(
    await pendingReview.locator('[data-ai-text-insert]').count(),
    0,
    'Insert is unavailable during streaming',
  )
  await pendingReview.locator('tbody tr').first().waitFor()
  assert.equal(await pendingReview.locator('tbody tr').count(), 1)
  const firstRow = await pendingReview.locator('tbody tr').first().elementHandle()
  send(first[0], '| next | more |\n')
  await pendingReview.locator('tbody tr').nth(1).waitFor()
  assert.equal(await firstRow.evaluate(row => row.isConnected), true, 'already painted table rows stay mounted')
  await shot('ai-recipe-text-streaming', pendingReview)
  await pendingReview.locator('[data-ai-text-cancel]').click()
  assert.equal(await aborted, true, 'cancelling review aborts the in-flight HTTP stream')
  assert.equal(await page.evaluate(() => window.__qua.allBlocks().length), before, 'cancelled stream writes nothing')
  console.log('PASS partial Markdown table previews while pending; cancel aborts the live stream')

  await assistant.locator('.batch-settings-btn').click()
  await page.locator('.settings-page--ai .ai-config-overview').waitFor()
  await jump('.ai-config-overview-card[data-ai-overview="recipes"]', 'recipes')
  const pickerId = await escapeCss(`ai-recipe-model-picker-${recipeId}`)
  const override = page.locator(`[data-ai-recipe-override="${safeRecipeId}"] [data-ai-recipe-model="${safeRecipeId}"]`)
  assert.equal(await override.count(), 1, 'saved recipe has one model override selector')
  await override.click()
  const picker = page.locator(`#${pickerId}`)
  await picker.waitFor()
  await picker.locator('.batch-model-search-input').fill(overrideModel)
  const routeValue = `${overrideId}:${overrideModel}`
  assert.ok((await ai()).configs.some(c => c.id === overrideId), 'override provider is configured')
  assert.deepEqual(await picker.locator('.batch-model-option').evaluateAll(rows => rows.map(row => row.dataset.value)), [routeValue])
  const routeOption = picker.locator(`[data-value="${routeValue}"]`)
  await routeOption.waitFor()
  assert.equal(await routeOption.count(), 1, 'override model is one picker option')
  await routeOption.click()
  await page.waitForFunction(([recipe, model]) => {
    const raw = JSON.parse(localStorage.getItem('qua.device'))
    return (raw.data?.prefs ?? raw).ai?.recipeModels?.[recipe]?.model === model
  }, [recipeId, overrideModel])
  assert.deepEqual((await ai()).recipeModels?.[recipeId], { configId: overrideId, model: overrideModel })
  await shot('ai-recipe-model-override', recipeCard())
  await closeSettings()
  console.log('PASS recipe model override is saved after proving default inheritance')

  const pending = await beginRun()
  const [response, request] = await pending
  assert.equal(request.model, overrideModel, 'real menu dispatch uses the recipe route override')
  const partial = header + '| item | ready |\n'
  send(response, partial)
  const streaming = page.locator('[data-ai-text-pending]')
  await streaming.waitFor()
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-ai-text-pending] [data-ai-text-body]')?.textContent ?? ''
    return body.includes('Field') && body.includes('Value')
  })
  assert.equal(await streaming.locator('[data-ai-text-insert]').count(), 0)
  const tail = '| status | done |'
  const externalTag = '<img src="https://example.invalid/preview.png" onerror="window.__quaExternalExecuted = true">'
  const preview = await streaming.locator('[data-ai-text-body]').elementHandle()
  const completedRow = await streaming.locator('tbody tr').first().elementHandle()
  const expected = partial + tail + '\n\n' + externalTag
  await page.evaluate(() => { window.__quaExternalExecuted = false })
  const externalRequests = []
  const captureExternalRequest = request => {
    if (request.url().startsWith('https://example.invalid/')) externalRequests.push(request.url())
  }
  page.on('request', captureExternalRequest)
  send(response, tail + '\n\n' + externalTag)
  finish(response)
  const review = page.locator('[data-ai-text-ready]')
  await review.waitFor()
  assert.equal(await preview.evaluate(body => body.isConnected), true, 'completion preserves the preview container')
  assert.equal(await completedRow.evaluate(row => row.isConnected), true, 'completion preserves rendered rows')
  assert.deepEqual(await review.locator('[data-ai-text-body] tbody tr td').allTextContents(), ['item', 'ready', 'status', 'done'])
  const formattedTable = await review.locator('[data-ai-text-body] table').elementHandle()
  assert.equal(await review.locator('[data-ai-text-insert]').count(), 1, 'Insert appears only when the stream is ready')
  assert.equal(await review.locator('[data-ai-text-body] img').count(), 0, 'external image markup stays text, so it cannot run or fetch')
  assert.equal(await page.evaluate(() => window.__quaExternalExecuted), false, 'untrusted HTML event attributes never execute')
  assert.deepEqual(externalRequests, [], 'formatted preview does not request the external image')
  const sourceToggle = review.locator('[data-ai-text-source]')
  assert.equal(await sourceToggle.count(), 1, 'the final review exposes the raw Markdown toggle')
  await sourceToggle.click()
  assert.equal(await sourceToggle.getAttribute('aria-pressed'), 'true')
  assert.equal(await review.locator('[data-ai-text-body]').textContent(), expected, 'raw mode shows the exact Markdown response')
  assert.equal(await review.locator('[data-ai-text-body] table').count(), 0, 'raw mode does not replace the source with rendered HTML')
  await sourceToggle.click()
  assert.equal(await sourceToggle.getAttribute('aria-pressed'), 'false')
  assert.equal(await review.locator('[data-ai-text-body] tbody tr').count(), 2, 'formatted mode restores the rendered table')
  await sourceToggle.click()
  assert.equal(await review.locator('[data-ai-text-body]').textContent(), expected, 'a second source round trip preserves every character')
  await sourceToggle.click()
  assert.deepEqual(await review.locator('[data-ai-text-body] tbody tr td').allTextContents(), ['item', 'ready', 'status', 'done'])
  assert.equal(
    await review.locator('[data-ai-text-body] table').evaluate((table, original) => table === original, formattedTable),
    true,
    'returning to formatted mode restores the same table instead of losing the streamed result',
  )
  assert.deepEqual(externalRequests, [], 'repeated view switches still do not fetch external markup')
  await shot('ai-recipe-text-review', review)
  await review.locator('[data-ai-text-insert]').click()
  const inserted = await page.evaluate(() => window.__qua.allBlocks())
  assert.ok(inserted.some(block => block.text === expected), 'Insert preserves the exact streamed text')
  page.off('request', captureExternalRequest)
  console.log('PASS stream completion preserves exact text and explicit Insert writes it')
}, [{ id: 'recipe-probe' }], {}, primary => ({
  configs: [primary, {
    ...primary,
    id: overrideId,
    name: 'Recipe probe route',
    models: [overrideModel],
    defaultModel: overrideModel,
  }],
  defaultModel: { configId: primary.id, model: primary.defaultModel },
}))
