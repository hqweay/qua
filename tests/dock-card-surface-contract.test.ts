/**
 * 侧槽卡片表面契约：顶栏色带与卡身分家、卡身用柔和落影而非满强度边框＋影、
 * 卡片之间留出呼吸间距（含托盘行距与收起态）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧槽卡片顶栏有独立语义底色，卡身用柔和落影且不配满强度边框', () => {
  const tokens = read('src/styles/tokens.css')
  const slots = read('src/styles/slots.css')

  assert.match(
    tokens,
    /body\s*\{[^}]*--ui-card-head-bg:\s*color-mix\(in srgb,\s*var\(--ui-text\)\s+\d+%,\s*var\(--ui-surface-raised\)\)/,
    '顶栏底色从当前主题墨色与卡身表面派生，并放在 body 上求值（内置预设覆盖的 --ui-* 一并代入）',
  )
  assert.match(
    tokens,
    /--ui-shadow-card:\s*0 1px 2px light-dark\([\s\S]*?\)\s*,[\s\S]*?0 4px 12px light-dark\([\s\S]*?\)\s*,[\s\S]*?0 12px 28px -10px light-dark\([\s\S]*?;\s*\n\s*--ui-shadow-mid:/,
    '卡片落影是贴边＋近距柔影＋远距扩散的分层 token',
  )

  const head = slots.match(/\.dock-card-head\s*\{([^}]*)\}/)
  assert.ok(head, '存在卡片头规则')
  assert.match(head[1]!, /background:\s*var\(--ui-card-head-bg\);/, '卡片头铺独立底色')
  assert.match(
    head[1]!,
    /box-shadow:\s*inset 0 calc\(-1 \* var\(--ui-sep\)\) 0 var\(--ui-border-subtle\);/,
    '色带底缘用极淡内描边分隔，不占高度',
  )
  assert.match(head[1]!, /padding:\s*var\(--ui-gap-3\)\s+var\(--ui-gap-2\);/, '色带上下对称内距')

  const card = slots.match(/\.dock-card\s*\{([^}]*)\}/)
  assert.ok(card, '存在卡片壳规则')
  assert.match(card[1]!, /background:\s*var\(--ui-surface-raised\);/, '卡身仍用 raised 表面')
  assert.match(card[1]!, /box-shadow:\s*var\(--ui-shadow-card\);/, '卡身落影走卡片专用柔和层')
  assert.doesNotMatch(card[1]!, /\bborder:\s*[^;]*solid\s+var\(--ui-border\)/, '卡身不加满强度边框，避免双框')
  assert.doesNotMatch(card[1]!, /--ui-shadow-(mid|pop)/, '卡身不用浮层级的强影')
  assert.match(slots, /\.dock-card\[data-flash='1'\]\s*\{[^}]*box-shadow:\s*var\(--ui-shadow-card\), 0 0 0 2px var\(--ui-accent\);/,
    '闪烁描边时保留卡片落影')

  const body = slots.match(/\.dock-card-body\s*\{([^}]*)\}/)
  assert.ok(body, '存在卡片身体规则')
  assert.match(body[1]!, /padding:\s*var\(--ui-gap-2\)\s+var\(--ui-gap-2\)\s+var\(--ui-gap-3\);/, '卡身顶部给色带下沿留一档呼吸')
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
