/**
 * 工具栏（#topbar）、侧栏（dock 的 chrome：页签条/卡头/页列表）与菜单（.layer）里
 * **同一层级**的图标走同一档：`--ui-icon-md`（16px）；命中区各自不变。
 *
 * 排除面：第二行编辑器抬头 `#center-head`（仍 20px）与侧栏托盘 `#dock-tray-body`
 * 里的小卡（`.dock-tile*`）——两者不在这条统一里。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('图标三档是唯一尺寸源：没有覆盖整面的容器档 token', () => {
  const tokens = read('src/styles/tokens.css')
  assert.match(tokens, /--ui-icon-sm:\s*14px;/, 'sm 档')
  assert.match(tokens, /--ui-icon-md:\s*16px;/, 'md 档：同层级图标的统一档')
  assert.match(tokens, /--ui-icon-lg:\s*20px;/, 'lg 档')
  assert.doesNotMatch(tokens, /--ui-icon-topbar/, '容器不得另开一档把所有 .ico 抹成同一尺寸')
})

test('工具栏不覆盖图标档位，按钮命中区不变（32px）', () => {
  const shell = read('src/styles/shell.css')
  const slots = read('src/styles/slots.css')
  assert.doesNotMatch(shell, /#topbar \.ico\s*\{/, '顶栏不整面覆盖 .ico：三档才能生效')
  assert.match(
    shell,
    /\.topbar-btn,\s*\.center-filter\s*\{[^}]*width:\s*var\(--ui-topbar-btn\);[^}]*height:\s*var\(--ui-topbar-btn\);/, 
    '顶栏按钮命中区仍是 --ui-topbar-btn（32px）',
  )
  assert.match(slots, /#topbar \.dock-btn \{[^}]*width: var\(--ui-row-h\);[^}]*height: var\(--ui-row-h\);/, '槽开关命中区不变')
})

test('侧栏页签与页列表：图标 md、图标槽同尺寸方槽，命中区不变', () => {
  const slots = read('src/styles/slots.css')
  const tabs = read('src/ui/dock/slot-tabs.ts')
  assert.match(tabs, /renderIcon\(icon, tab\.icon, 'file-text'\)/, '页签前置图标走默认 md')
  assert.doesNotMatch(tabs, /renderIcon\(icon, tab\.icon, 'file-text', 'sm'\)/, '页签图标不再掉到 sm')
  assert.match(tabs, /renderIcon\(btn, icon, fallback\)/, '`+` 按钮图标走默认 md')
  assert.match(
    slots,
    /\.dock-tab-icon \{[\s\S]*?width: var\(--ui-icon-md\);[\s\S]*?height: var\(--ui-icon-md\);/,
    '页签图标槽＝图标本档（md 方槽）',
  )
  assert.match(
    slots,
    /\.page-item \.p-ico \{[\s\S]*?width: var\(--ui-icon-md\);[\s\S]*?height: var\(--ui-icon-md\);/,
    '页列表行前图标槽＝md 方槽（与菜单行前图标同尺寸同内缩）',
  )
  assert.match(slots, /\.dock-tab \{[\s\S]*?padding: 0 var\(--ui-gap-3\);/, '页签前置图标内缩与行前图标对齐')
  assert.match(slots, /\.dock-tab \{[\s\S]*?height: 24px;/, '页签命中区不变')
  assert.match(slots, /\.dock-tab-add \{[\s\S]*?width: 22px;[\s\S]*?height: 22px;/, '`+` 命中区不变')
  assert.match(slots, /\.dock-card-btn \{[\s\S]*?width: 20px;[\s\S]*?height: 20px;/, '卡头按钮命中区不变')
})

test('菜单行前图标与侧栏同档：16px 方槽、行内垂直居中', () => {
  const overlays = read('src/styles/overlays.css')
  const layers = read('src/ui/overlay/layers.ts')
  assert.match(overlays, /\.layer-ico \{[\s\S]*?width: var\(--ui-icon-md\);/, '菜单行前图标槽 md')
  assert.match(overlays, /\.layer-item \{[\s\S]*?align-items: center;/, '菜单行内图标与文字共中线')
  assert.match(layers, /renderIcon\(ico, r\.icon, 'circle-help'\)/, '菜单行图标走默认 md')
})

test('排除面保持原样：center-head 仍 20px，侧栏托盘小卡不动', () => {
  const shell = read('src/styles/shell.css')
  const slots = read('src/styles/slots.css')
  assert.match(
    shell,
    /#center-head \.ico \{[^}]*inline-size: var\(--ui-icon-lg\);[^}]*block-size: var\(--ui-icon-lg\);/,
    '第二行编辑器抬头不参与统一（保持 20px）',
  )
  assert.match(slots, /\.dock-tile-x \{[\s\S]*?width: 16px;[\s\S]*?height: 16px;/, '托盘小卡删键命中区不变')
  assert.match(slots, /\.dock-tile \{[\s\S]*?height: 44px;/, '托盘小卡尺寸不变')
})
