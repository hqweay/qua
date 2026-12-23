/**
 * 侧槽表面契约：工具段平铺在槽纸上、只有块窗口抬成另一张纸，
 * 段与段之间靠段名和留白分开（含托盘行距与收起态）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧槽是一张纸上的几段：工具段没有底/影/框，只有块窗口才抬成另一张纸', () => {
  const slots = read('src/styles/slots.css')

  const head = slots.match(/\n\.dock-card-head\s*\{([^}]*)\}/)
  assert.ok(head, '存在段头规则')
  assert.doesNotMatch(head[1]!, /background|box-shadow/, '段头没有色带也没有底线，段名自己就是分界')
  assert.match(slots, /\.dock-card-head > :is\(\.dock-card-grip, \[data-dock-action='collapse'\], \[data-dock-action='pin'\]\)\s*\{\s*order:\s*1;/, '静置隐形的把手与收起排在段名之后，段名不被挤成缩进')
  assert.doesNotMatch(read('src/ui/cards/search-card.ts'), /quietHead/, '自明的段也写段名：没有卡框之后，段名就是分段本身')

  const card = slots.match(/\n\.dock-card\s*\{([^}]*)\}/)
  assert.ok(card, '存在卡片壳规则')
  assert.match(card[1]!, /background:\s*transparent;/, '工具段直接写在槽纸上')
  assert.doesNotMatch(card[1]!, /box-shadow|border:/, '工具段没有影与框')
  assert.match(slots, /\.dock-card\[data-window='1'\]\s*\{[^}]*background:\s*var\(--ui-surface-raised\);[^}]*box-shadow:\s*0 0 0 var\(--ui-sep\) var\(--ui-border-subtle\);/, '装着一篇内容的块窗口才抬起来：亮底＋一条发丝线')
  assert.match(slots, /\.dock-card\[data-window='1'\]\[data-flash='1'\]\s*\{[^}]*box-shadow:\s*0 0 0 2px var\(--ui-accent\);/, '定位闪烁仍有描边')

  const body = slots.match(/\.dock-card-body\s*\{([^}]*)\}/)
  assert.ok(body, '存在卡片身体规则')
  assert.match(body[1]!, /padding:\s*var\(--ui-gap-2\)\s+var\(--ui-gap-2\)\s+var\(--ui-gap-3\);/, '身体内距不变')
  assert.doesNotMatch(slots, /var\(--c-/, '侧槽样式只引用 --ui-* 语义 token')
})

test('槽内卡片间距放宽：栈上下留白与行距 16px，托盘行距 10px 而列距仍容得下 4 列', () => {
  const slots = read('src/styles/slots.css')
  const stack = slots.match(/\.dock-stack\s*\{([^}]*)\}/)
  assert.ok(stack, '存在槽栈规则')
  assert.match(stack[1]!, /padding:\s*var\(--ui-gap-5\)\s+calc\(var\(--ui-gap-4\)\s+-\s+min\(var\(--dock-sb, 0px\), var\(--ui-gap-4\)\)\)\s+var\(--ui-gap-5\)\s+var\(--ui-gap-4\);/,
    '上下留白放宽到 16px，左右仍与页签条对齐')
  assert.match(stack[1]!, /row-gap:\s*var\(--ui-gap-5\);/, '卡片行距（含收起/单卡）放宽到 16px')
  assert.match(stack[1]!, /column-gap:\s*var\(--ui-gap-2\);/, '小卡同排仍密排（4px 成组）')

  const tray = slots.match(/\.dock-tray-body\s*\{([^}]*)\}/)
  assert.ok(tray, '存在托盘排布规则')
  assert.match(tray[1]!, /row-gap:\s*var\(--ui-gap-4\);/, '托盘换行行距放宽一档')
  assert.match(tray[1]!, /column-gap:\s*var\(--ui-gap-3\);/, '托盘列距保持 6px（236 槽的盘内容盒恰好 4 列）')
})
