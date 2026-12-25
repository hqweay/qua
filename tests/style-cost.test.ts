/**
 * 松手、回车、缩进的那一下不许让整页重算样式。
 * 「祖先上的状态 ＋ 后代 *」每次挂上和摘下，都会让祖先底下每个元素重算一遍——几十毫秒，正好卡在手势收尾。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const dir = new URL('../src/styles/', import.meta.url)

function splitSelectors(raw: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of raw) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  return [...out, cur].map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '')
}

const rules = readdirSync(dir)
  .filter((f) => f.endsWith('.css'))
  .flatMap((file) => {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].flatMap((m) =>
      splitSelectors(m[1] ?? '').map((sel) => ({ file, sel, body: m[2] ?? '' })),
    )
  })

/** 会一开一关的状态：data-* 属性、或名字里带「正在…」的类 */
const STATE = String.raw`(?:\[data-[\w-]+[^\]]*\]|\.[\w-]*(?:dragging|resizing|moving|active)[\w-]*)`
const toggledUniversal = (sel: string): boolean =>
  new RegExp(`${STATE}[^ ]* (?:\\*|::selection)(?:::?[\\w-]+)?$`).test(sel)

/** 状态挂在一行或一小块上，底下就那几个元素 */
const SMALL = new Set(['.blk[data-drag-lift] ::selection'])

test('没有「状态祖先 ＋ 后代 *」的规则', () => {
  const bad = rules.filter((r) => toggledUniversal(r.sel) && !SMALL.has(r.sel)).map((r) => `${r.file}  ${r.sel}`)
  assert.deepEqual(bad, [], '点名真正要变的部件；整页换光标用 view/drag-shield.ts')
})

test('判据本身会红', () => {
  assert.ok(toggledUniversal(`:root[data-pointer-drag] *`))
  assert.ok(toggledUniversal(`[data-render-settling='1'] *::before`))
  assert.ok(toggledUniversal(`.libf-dragging *`))
  assert.ok(toggledUniversal(`[data-drag-room] ::selection`))
  assert.ok(!toggledUniversal(`.search-saved-strip[data-collapsed='1'] > *`), '直接子元素不算')
  assert.ok(!toggledUniversal(`.libf *`), '没有状态，不会一开一关')
})

/** 不长在编辑器的行里，或本来就要在重画后接着播 */
const NOT_IN_ROWS = new Set(['drag-slot', 'drag-zone', 'drag-rails'])

test('行里带过渡的部件都在「渲染落定期」名单里：漏一个，它每次重画都会闪一下', () => {
  const settle = rules.filter((r) => r.sel.startsWith('[data-render-settling]')).map((r) => r.sel).join(' ')
  const named = new Set([...settle.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!))
  assert.ok(named.size > 10, '名单读不出来，本条在空转')
  const missing = new Set<string>()
  for (const { file, sel, body } of rules) {
    if (file !== 'blocks.css' && file !== 'view-table.css') continue
    const t = /(?:^|[;\s])transition:\s*([^;]+)/.exec(body)?.[1]?.trim()
    if (!t || t.startsWith('none')) continue
    const last = sel.split(/[\s>+~]+(?![^(]*\))/).at(-1)!
    const classes = [...sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
    const own = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
    // `.ico` 这种通用件靠外面那层认
    const keys = own.length > 0 && own[0] !== 'ico' ? own : classes.slice(-2)
    if (!keys.some((k) => named.has(k) || NOT_IN_ROWS.has(k))) missing.add(sel)
  }
  assert.deepEqual([...missing], [])
})
