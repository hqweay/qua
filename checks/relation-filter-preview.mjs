import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { evaluate, evaluateUnion, rules } from '../docs/relation-filter/model.ts'
import { sampleIndex, tagId } from '../docs/relation-filter/sample.ts'

const root = resolve(import.meta.dirname, '..')
const html = resolve(root, process.env.QUA_PREVIEW_HTML ?? 'shots/qua-relation-filter.html')
const shots = resolve(root, 'shots')
const ids = (values) => [...values].sort((a, b) => a.localeCompare(b))

function browserPath() {
  const requested = process.env.QUA_PREVIEW_BROWSER
  if (requested && requested !== 'chromium' && requested !== 'edge') return resolve(requested)

  const edgePaths = [
    process.env['PROGRAMFILES(X86)'] && `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    process.env.PROGRAMFILES && `${process.env.PROGRAMFILES}\\Microsoft\\Edge\\Application\\msedge.exe`,
    process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ].filter(Boolean)
  const playwrightPath = chromium.executablePath()
  const candidates = requested === 'edge' ? edgePaths : [playwrightPath, ...edgePaths]
  const path = candidates.find(existsSync)
  assert.ok(path, `No browser executable found; set QUA_PREVIEW_BROWSER to its path`)
  return path
}

async function main() {
  assert.equal(rules.length, 17, 'The preview must expose all 17 relation conditions')
  assert.ok(existsSync(html), `Preview HTML not found: ${html}`)
  mkdirSync(shots, { recursive: true })

  const browser = await chromium.launch({ executablePath: browserPath(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  page.setDefaultTimeout(4000)
  page.setDefaultNavigationTimeout(4000)
  const consoleErrors = []
  const pageErrors = []
  const remoteRequests = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('request', (request) => {
    if (/^(https?:|wss?:)/i.test(request.url())) remoteRequests.push(request.url())
  })

  try {
    await page.goto(pathToFileURL(html).href, { waitUntil: 'load' })
    const ruleButtons = page.locator('[data-rule]')
    const domRuleIds = ids(await ruleButtons.evaluateAll((nodes) => nodes.map((node) => node.dataset.rule)))
    assert.deepEqual(domRuleIds, ids(rules.map((rule) => String(rule.id))), 'Condition buttons must match model rules')
    const directoryOrder = await ruleButtons.evaluateAll((nodes) => nodes.map((node) => node.dataset.rule))
    assert.deepEqual(directoryOrder, ['7', '6', '3', '2', '1', '4', '5', '8', '10', '9', '12', '11', '16', '15', '13', '17', '14'],
      'Condition directory must follow the formal menu order')

    const pageSelect = page.locator('#page')
    const originalPage = await pageSelect.inputValue()
    const pageOptions = await pageSelect.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value).filter(Boolean))
    const pageId = pageOptions.find((id) => id !== originalPage)
    assert.deepEqual(ids(pageOptions), ids(['page-moon', 'page-station', 'page-galaxy']), 'Only tagged works are eligible')
    assert.equal(await page.locator('[data-rule][aria-current=true]').getAttribute('data-rule'), '7')
    await page.screenshot({ path: resolve(shots, 'qua-relation-desktop.png') })

    let comparisons = 0
    let pathChecks = 0
    const evidence = []
    async function verifyConditions(requestedPage) {
      for (const rule of rules) {
        if (requestedPage && rule.scope === 'tag') continue
        await page.locator(`[data-rule="${rule.id}"]`).click()
        const scopeVisible = await pageSelect.isVisible()
        assert.equal(scopeVisible, rule.scope !== 'tag', `Rule ${rule.id} exposes the wrong scope`)
        const selectedPage = scopeVisible ? requestedPage : ''
        if (scopeVisible && await pageSelect.inputValue() !== selectedPage) await pageSelect.selectOption(selectedPage)
        const expected = evaluate(sampleIndex, tagId, rule.id, scopeVisible ? selectedPage || undefined : undefined)
        const actual = await page.locator('[data-hit]').evaluateAll((nodes) => nodes.map((node) => node.dataset.hit))
        assert.equal(new Set(actual).size, actual.length, `Rule ${rule.id} emitted duplicate result buttons`)
        assert.deepEqual(ids(actual), ids(expected.map((item) => item.id)), `Rule ${rule.id} endpoints differ`)
        if (!requestedPage) {
          const title = await page.locator('#rule-title').innerText()
          const hits = await page.locator('[data-hit] .hit-title').allInnerTexts()
          assert.equal(title, rule.name)
          assert.equal(hits.length, expected.length)
          evidence.push({ id: rule.id, title, count: hits.length, hits })
        }
        comparisons++

        if (expected.length) {
          const resultButtons = page.locator('[data-hit]')
          await resultButtons.first().click()
          const selectedId = await resultButtons.first().getAttribute('data-hit')
          const first = expected.find((item) => item.id === selectedId)
          assert.ok(first, `Rule ${rule.id} selected an unexpected endpoint ${selectedId}`)
          const actualPath = await page.locator('#path-panel [data-node]').evaluateAll((nodes) => nodes.map((node) => ({
            id: node.dataset.node,
            via: node.querySelector('.path-relation')?.textContent ?? '',
          })))
          assert.deepEqual(actualPath, first.path.map((node) => ({ id: node.id, via: node.via })), `Rule ${rule.id} path for ${first.id} differs`)
          pathChecks++
        } else {
          assert.equal(await page.locator('#path-panel [data-node]').count(), 0, `Rule ${rule.id} left a stale path for an empty result`)
        }
      }
    }

    await verifyConditions(originalPage)
    for (const id of pageOptions) await verifyConditions(id)
    await pageSelect.selectOption(pageId)

    async function verifyUnion(ruleIds, label) {
      const expected = evaluateUnion(sampleIndex, tagId, ruleIds)
      const actual = await page.locator('[data-hit]').evaluateAll((nodes) => nodes.map((node) => node.dataset.hit))
      assert.equal(new Set(actual).size, actual.length, `${label} contains duplicate result buttons`)
      assert.deepEqual(ids(actual), ids(expected.map((hit) => hit.id)), `${label} endpoints differ from the model union`)
      if (expected.length) {
        await page.locator(`[data-hit="${expected[0].id}"]`).click()
        const path = await page.locator('#path-panel [data-node]').evaluateAll((nodes) => nodes.map((node) => ({
          id: node.dataset.node,
          via: node.querySelector('.path-relation')?.textContent ?? '',
        })))
        assert.deepEqual(path, expected[0].path.map((node) => ({ id: node.id, via: node.via })), `${label} lost its representative path`)
      }
      return expected.length
    }

    await page.locator('[data-rule="7"]').click()
    await pageSelect.selectOption('')
    await page.locator('#multi-open').click()
    assert.deepEqual(await page.locator('#multi-list input:checked').evaluateAll((nodes) => nodes.map((node) => Number(node.value))), [7], 'Opening multi-select from a single range should check that range')
    await page.locator('#multi-done').click()
    assert.equal(await verifyUnion([7], 'One selected range'), evaluateUnion(sampleIndex, tagId, [7]).length)
    assert.equal(await page.locator('#rule-title').innerText(), rules.find((rule) => rule.id === 7).name, 'A one-item selection should return to the original single-range title')

    await page.locator('#multi-open').click()
    await page.locator('#multi-list input[value="8"]').check()
    await page.locator('#multi-cancel').click()
    await verifyUnion([7], 'Cancelled multi-select')
    await page.locator('#multi-open').click()
    assert.deepEqual(await page.locator('#multi-list input:checked').evaluateAll((nodes) => nodes.map((node) => Number(node.value))), [7], 'Cancel should preserve the previously applied range')
    await page.locator('#multi-list input[value="8"]').check()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#multi-dialog').isVisible(), false, 'Escape did not cancel multi-select')
    await verifyUnion([7], 'Escape-cancelled multi-select')

    await page.locator('#multi-open').click()
    await page.locator('#multi-clear').click()
    assert.equal(await page.locator('#multi-done').isDisabled(), true, 'Zero selected ranges must disable completion')
    for (const ruleId of Array.from({ length: 10 }, (_, index) => index + 1)) {
      await page.locator(`#multi-list input[value="${ruleId}"]`).check()
    }
    assert.equal(await page.locator('#multi-count').innerText(), `已选 10 / ${rules.length} 项`)
    await page.locator('#multi-done').click()
    const tenCount = await verifyUnion(Array.from({ length: 10 }, (_, index) => index + 1), 'Ten selected ranges')
    await page.locator('#search').fill('看番记录')
    assert.equal(await page.locator('#hits [data-hit]:visible').count(), 2, 'Ten selected ranges should show exactly two 看番记录 results')
    await page.locator('#search').fill('')

    for (const ruleId of [2, 9]) {
      const ruleName = rules.find((item) => item.id === ruleId).name
      await page.locator('#filter').fill(ruleName)
      const selectedRuleButton = page.locator(`[data-rule="${ruleId}"]`)
      assert.equal(await selectedRuleButton.getAttribute('aria-pressed'), 'true', `Range ${ruleId} should remain selected after left-side search`)
      assert.equal(await selectedRuleButton.getAttribute('aria-current'), 'false', `Range ${ruleId} should not look like the only selected range`)
      const groupClass = await selectedRuleButton.locator('xpath=ancestor::section[contains(@class,"group")]').getAttribute('class')
      assert.match(groupClass ?? '', /active-group/, `Range ${ruleId}'s group should remain active after left-side search`)
    }
    await page.locator('#filter').fill('')

    await page.locator('#multi-open').click()
    await page.locator('#multi-search').fill('属性')
    const propertyChoices = await page.locator('#multi-list input').evaluateAll((nodes) => nodes.map((node) => Number(node.value)))
    assert.ok([4, 5, 11, 12].every((id) => propertyChoices.includes(id)), 'Keyword search should retain property-related choices')
    assert.equal(await page.locator('#multi-count').innerText(), `已选 10 / ${rules.length} 项`, 'Filtering must not change the draft selection')
    await page.locator('#multi-list input[value="11"]').check()
    assert.equal(await page.locator('#multi-count').innerText(), `已选 11 / ${rules.length} 项`, 'Checkbox changes must work while keyword-filtered')
    await page.locator('#multi-search').fill('')
    assert.equal(await page.locator('#multi-list input[value="11"]').isChecked(), true, 'Clearing search must preserve a newly checked range')
    await page.locator('#multi-cancel').click()
    await verifyUnion(Array.from({ length: 10 }, (_, index) => index + 1), 'Cancelled keyword-filtered selection')

    await page.locator('#multi-open').click()
    await page.locator('#multi-select-all').click()
    assert.equal(await page.locator('#multi-count').innerText(), `已选 ${rules.length} / ${rules.length} 项`)
    await page.locator('#multi-done').click()
    const allCount = await verifyUnion(rules.map((rule) => rule.id), 'All 17 selected ranges')
    assert.ok(allCount >= tenCount, 'Adding selected ranges must not reduce the union')

    await page.locator('#multi-all').click()
    await verifyUnion(rules.map((rule) => rule.id), 'One-click all ranges')

    await page.locator('#multi-open').click()
    assert.equal(await page.locator('#multi-list input:checked').count(), rules.length, 'Reopening the applied all-ranges choice should restore every checkbox')
    await page.locator('#multi-list input[value="17"]').uncheck()
    await page.keyboard.press('Escape')
    await verifyUnion(rules.map((rule) => rule.id), 'Cancelled edit of all ranges')

    const conditionSearch = page.locator('#filter')
    const rule = rules[0]
    await conditionSearch.fill(rule.name)
    assert.equal(await page.locator('[data-rule]:visible').count(), 1, 'Condition search should isolate one condition')
    await conditionSearch.fill('qua-no-condition-match')
    assert.equal(await page.locator('[data-rule]:visible').count(), 0, 'Unmatched condition search should show an empty set')
    await conditionSearch.fill('')
    assert.equal(await page.locator('[data-rule]:visible').count(), 17, 'Clearing condition search should restore all conditions')

    const openSample = page.locator('#open-sample')
    await openSample.click()
    assert.equal(await page.locator('#sample-drawer').isVisible(), true, 'Sample drawer did not open')
    const tree = await page.locator('#sample-tree').innerText()
    assert.match(tree, /属性引用 · 出处 → 周报/)
    assert.match(tree, /正文引用 → .*×2/)
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#sample-drawer').isVisible(), false, 'Escape did not close sample drawer')
    assert.equal(await openSample.evaluate((button) => button === document.activeElement), true, 'Closing sample should restore focus')

    const resultSearch = page.locator('#search')
    await page.locator('[data-rule="7"]').click()
    await pageSelect.selectOption(pageId)
    const searchScope = await pageSelect.isVisible() ? await pageSelect.inputValue() : ''
    const rule7 = evaluate(sampleIndex, tagId, 7, searchScope || undefined)
    const rule7Count = await page.locator('[data-hit]').count()
    assert.ok(rule7.length > 0, 'Rule 7 must have results for result search verification')
    assert.equal(rule7Count, rule7.length, 'Rule 7 result search fixture must be fully rendered')
    const targetText = await page.locator('[data-hit] .hit-title').first().innerText()
    await resultSearch.fill(targetText)
    assert.ok(await page.locator('[data-hit]:visible').count() > 0, 'Result search should retain the named result')
    await resultSearch.fill('qua-no-result-match')
    assert.equal(await page.locator('[data-hit]:visible').count(), 0, 'Unmatched result search should show an empty set')
    assert.equal(await page.locator('#path-panel [data-node]').count(), 0, 'An empty filtered set must not retain a stale path')
    await resultSearch.fill('')
    assert.equal(await page.locator('[data-hit]').count(), rule7Count, 'Clearing result search should restore the result set')
    await resultSearch.fill('吐槽记录')
    assert.equal(await page.locator('[data-hit]').count(), 1, 'The selected page has one tagged comment')
    await resultSearch.fill('')

    await page.setViewportSize({ width: 1280, height: 900 })
    const checkLayout = async (label) => {
      const overflow = await page.evaluate(() => {
        const selectors = ['body', '.content', '.page-head', '.workspace', '.results-panel', '.inspector', '#search', '#filter']
        return selectors.flatMap((selector) => {
          const element = document.querySelector(selector)
          if (!element) return [`missing ${selector}`]
          const box = element.getBoundingClientRect()
          return box.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 1 ? [selector] : []
        })
      })
      assert.deepEqual(overflow, [], `${label} content/input overflow: ${overflow.join(', ')}`)
    }
    for (const width of [320, 390, 768, 820, 821, 900, 901, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await checkLayout(String(width))
    }

    await page.locator('[data-rule="11"]').click()
    const scope11 = await pageSelect.isVisible() ? await pageSelect.inputValue() : ''
    const rule11 = evaluate(sampleIndex, tagId, 11, scope11 || undefined)
    const dom11 = await page.locator('[data-hit]').evaluateAll((nodes) => nodes.map((node) => node.dataset.hit))
    assert.deepEqual(ids(dom11), ids(rule11.map((hit) => hit.id)), 'Rule 11 rendered endpoints differ from the current model')
    assert.ok(rule11.length > 0, 'Rule 11 needs a representative result for its screenshot')
    await page.locator(`[data-hit="${rule11[0].id}"]`).click()
    await page.screenshot({ path: resolve(shots, 'qua-relation-11.png'), fullPage: true })

    await page.locator('[data-rule="12"]').click()
    const scope12 = await pageSelect.isVisible() ? await pageSelect.inputValue() : ''
    const rule12 = evaluate(sampleIndex, tagId, 12, scope12 || undefined)
    const dom12 = await page.locator('[data-hit]').evaluateAll((nodes) => nodes.map((node) => node.dataset.hit))
    assert.deepEqual(ids(dom12), ids(rule12.map((hit) => hit.id)), 'Rule 12 rendered endpoints differ from the current model')
    assert.ok(rule12.length > 0, 'Rule 12 needs a representative result for its screenshot')
    await page.locator(`[data-hit="${rule12[0].id}"]`).click()
    await page.screenshot({ path: resolve(shots, 'qua-relation-12.png'), fullPage: true })

    await page.locator('[data-rule="7"]').click()
    const switchScope = await pageSelect.isVisible() ? await pageSelect.inputValue() : ''
    const switchHits = evaluate(sampleIndex, tagId, 7, switchScope || undefined)
    assert.ok(switchHits.length > 1, 'Rule 7 needs multiple results to verify last-item path switching')
    const lastId = await page.locator('[data-hit]').last().getAttribute('data-hit')
    const last = switchHits.find((hit) => hit.id === lastId)
    assert.ok(last, `Last result ${lastId} is absent from rule 7 model output`)
    await page.locator('[data-hit]').last().click()
    const lastPath = await page.locator('#path-panel [data-node]').evaluateAll((nodes) => nodes.map((node) => ({
      id: node.dataset.node,
      via: node.querySelector('.path-relation')?.textContent ?? '',
    })))
    assert.deepEqual(lastPath, last.path.map((node) => ({ id: node.id, via: node.via })), 'Last result did not switch the displayed path')

    await page.setViewportSize({ width: 360, height: 800 })
    await page.locator('#multi-open').click()
    const dialogBox = await page.locator('#multi-dialog').boundingBox()
    assert.ok(dialogBox && dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= 360, 'Multi-select dialog must fit a narrow viewport')
    await page.locator('#multi-search').fill('隔一层')
    assert.ok(await page.locator('#multi-list input').count() >= 2, 'Narrow multi-select keyword search should find second-step ranges')
    await page.keyboard.press('Escape')
    for (const rule of rules) {
      const button = page.locator(`[data-rule="${rule.id}"]`)
      await button.click()
      assert.equal(await button.getAttribute('aria-current'), 'true', `Narrow screen cannot reach rule ${rule.id}`)
      const first = page.locator('[data-hit]').first()
      if (await first.count()) {
        await first.click()
        assert.ok(await page.locator('#inspector').isVisible(), `Narrow rule ${rule.id} hides its first result path`)
        assert.equal(await page.locator('#path-panel [data-node]').last().getAttribute('data-node'),
          await first.getAttribute('data-hit'), `Narrow rule ${rule.id} shows a stale path`)
      }
    }
    await checkLayout('Narrow')
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: resolve(shots, 'qua-relation-narrow.png'), fullPage: true })

    assert.deepEqual(remoteRequests, [], 'Offline preview made network requests')
    assert.deepEqual(consoleErrors, [], 'Browser console reported errors')
    assert.deepEqual(pageErrors, [], 'Browser page raised exceptions')
    writeFileSync(resolve(shots, 'qua-relation-results.json'), JSON.stringify(evidence, null, 2) + '\n')
    console.log(`relation preview: rules=${rules.length}, endpoint comparisons=${comparisons}, paths=${pathChecks}, unions=1/10/17 verified, scoped pages=${pageOptions.length}, narrow entries=${rules.length}, overflow=0, console errors=0, network requests=0`)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
