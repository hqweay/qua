// node checks/probe-masonry-switch.mjs — 只挂内存中的日记反链栏，零条记录也能改看法。
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { launch } from '../scripts/harness.mjs'

const fixture = `
  import './src/styles.css'
  import { todayISO } from './src/core/identity/journal.ts'
  import { mountEntriesOf, withDerivedLens } from './src/core/views/mount.ts'
  import { MountArea } from './src/ui/chrome/mount-area.ts'
  const host = { id: 'day', props: { _date: todayISO() }, content: [], children: [], created: 1, modified: 1 }
  let entries = withDerivedLens(mountEntriesOf(host, {}), 'refs', { cards: { preset: 'gallery' } })
  const area = new MountArea({
    host: () => host, journalMounts: () => entries, derivedKind: () => 'cards',
    store: { revision: 0, partial: true, subscribe: () => () => {} },
    kb: { roots: () => [host], get: () => host, propDefs: () => [] },
    createDerivedStream: () => ({
      page: async () => ({ rows: [], next: null, total: 0, revision: 0 }),
      count: async () => ({ kind: 'exact', value: 0 }), dispose() {},
    }),
    setDerivedLens: (_, source, patch) => {
      entries = withDerivedLens(entries, source, patch)
      window.changes.push(entries.find(e => e.source === 'refs').cards.masonry === true)
      area.render()
      return true
    },
    openPopover: render => {
      const box = document.createElement('div')
      box.className = 'popover'
      render(box)
      document.body.append(box)
    },
  })
  window.changes = []
  document.body.append(area.root)
`
const { outputFiles } = await build({
  stdin: { contents: fixture, resolveDir: process.cwd() },
  bundle: true, write: false, outfile: 'probe.js', target: 'esnext',
})
function contrast(a, b) {
  const [l, h] = [a, b].sort((x, y) => x - y)
  return (h + 0.05) / (l + 0.05)
}

async function state(button) {
  return button.evaluate(async el => {
    await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished))
    const track = getComputedStyle(el)
    const thumb = getComputedStyle(el, '::after')
    const ctx = document.createElement('canvas').getContext('2d')
    const luminance = color => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, n => {
        const c = n / 255
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    return {
      on: el.getAttribute('aria-checked') === 'true',
      x: new DOMMatrixReadOnly(thumb.transform === 'none' ? '' : thumb.transform).m41,
      round: parseFloat(track.borderRadius) >= el.offsetHeight / 2 && track.borderWidth === '0px',
      track: luminance(track.backgroundColor), thumb: luminance(thumb.backgroundColor),
    }
  })
}
const browser = await launch()
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<!doctype html><body data-theme="dark"></body>')
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text })
    else await page.addScriptTag({ content: file.text })
  }
  await page.addStyleTag({ content: `
    .popover { left: 50px; top: 45px; }
    body.external {
      --ui-surface: #111; --ui-surface-raised: #1f1f1f; --ui-surface-sunken: #191919;
      --ui-border: #393939; --ui-text: #fae7ae; --ui-accent: #fee4a1; --ui-bg-hover: #303030;
    }
  ` })
  assert.equal(await page.locator('.mount-derived-count').innerText(), '0')
  await page.locator('.mount-derived-view-btn').click()
  const button = page.getByRole('switch', { name: '瀑布流' })
  const original = await button.elementHandle()
  const field = page.locator('.vopt-row:has(.ui-switch) .vopt-field-ico')
  const columns = page.locator('.vopt-row:has([data-focus-key="cards-columns"]) .vopt-field-ico')
  assert.equal((await field.boundingBox()).x, (await columns.boundingBox()).x)
  assert.equal(await field.evaluate(el => getComputedStyle(el, '::after').content), '"瀑布流"')
  for (const theme of ['light', 'dark', 'external']) {
    await page.evaluate(name => {
      document.body.dataset.theme = name === 'light' ? 'light' : 'dark'
      document.body.classList.toggle('external', name === 'external')
    }, theme)
    await page.mouse.move(0, 0)
    const off = await state(button)
    assert.ok(!off.on && off.x === 0 && off.round)
    await button.hover()
    assert.deepEqual(await state(button), off)
    await page.mouse.down()
    assert.deepEqual(await state(button), off)
    await page.mouse.up()
    const on = await state(button)
    assert.ok(on.on && on.x === 16 && on.round)
    assert.ok(await original.evaluate(el => el.matches(':hover:focus')))
    await page.mouse.down()
    assert.deepEqual(await state(button), on)
    await page.mouse.up()
    assert.deepEqual(await state(button), off)
    const ratios = [contrast(off.thumb, off.track), contrast(on.thumb, on.track), contrast(on.track, off.track)]
    console.log(theme, 'thumb off/on, track change', ratios.map(n => n.toFixed(2)))
    assert.ok(ratios.every(n => n >= 3))
    await field.click()
    assert.deepEqual(await state(button), on)
    await button.press('Space')
    assert.deepEqual(await state(button), off)
    assert.ok(await original.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'))
    await button.press('Enter')
    assert.deepEqual(await state(button), on)
    await button.click()
  }
  const box = await button.boundingBox()
  await page.mouse.click(box.x + 10, box.y + 10, { clickCount: 10 })
  assert.deepEqual(await page.evaluate(() => window.changes), Array.from({ length: 28 }, (_, i) => i % 2 === 0))
  assert.ok(await original.evaluate(el => el.isConnected && el.matches(':focus') && el.getAttribute('aria-checked') === 'false'))
  assert.deepEqual(errors, [])
  console.log('28 activations, one switch, focus retained')
} finally {
  await browser.close()
}
