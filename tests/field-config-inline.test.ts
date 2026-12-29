import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const fields = readFileSync(new URL('../src/ui/block-ui/fields-section.ts', import.meta.url), 'utf8')
const config = readFileSync(new URL('../src/ui/block-ui/def-config-section.ts', import.meta.url), 'utf8')

test('field row configuration stays inline, live, and isolated to its expanded definition', () => {
  assert.match(fields, /renderDefConfig\?: \(def: Block\) => HTMLElement \| null/)
  assert.match(fields, /this\.expandedDefId === row\.def\.id[\s\S]*?this\.deps\.renderDefConfig\?\.\(row\.def\)/)
  assert.match(fields, /e\.detail > 1[\s\S]*?mods\.metaKey[\s\S]*?deps\.openRef\?\.\(def\.id, mods\)/)
  assert.match(fields, /if \(this\.targetId !== target\.id\)[\s\S]*?this\.expandedDefId = undefined[\s\S]*?this\.deps\.resetDefConfig\?\.\(\)/)
  assert.match(config, /const live = this\.deps\.blockById\(def\.id\)[\s\S]*?if \(!live\) return null/)
  assert.doesNotMatch(config, /blockById\(live\.id\) \?\? def/)
  assert.match(config, /resetInline\(\): void \{\s*this\.inlineSection = undefined/)
})

test('rejected discrete definition writes repaint controls from the model', () => {
  assert.match(config, /setCardinality\(def\.id, box\.checked \? 'many' : 'one'\)[\s\S]*?this\.deps\.repaintNow\(\)/)
  assert.match(config, /setKind\(def\.id, sel\.value as PropKind\)[\s\S]*?this\.deps\.repaintNow\(\)/)
  assert.equal((config.match(/setFormat\(def\.id, sel\.value\)[\s\S]*?this\.deps\.repaintNow\(\)/g) ?? []).length, 2)
  assert.match(config, /setUiPosition\(def\.id, box\.checked \? 'block-left' : 'panel'\)[\s\S]*?this\.deps\.repaintNow\(\)/)
})
