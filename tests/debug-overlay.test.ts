import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizePrefs } from '../src/core/storage/prefs.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('调试浮窗偏好：默认关闭、只认布尔、坏值回默认', () => {
  assert.equal(normalizePrefs(undefined).debugOverlay, false)
  assert.equal(normalizePrefs({ debugOverlay: true } as never).debugOverlay, true)
  assert.equal(normalizePrefs({ debugOverlay: 'yes' } as never).debugOverlay, false)
  assert.equal(normalizePrefs({ debugOverlay: 1 } as never).debugOverlay, false)
})

test('设置·界面：调试浮窗开关走设备偏好回调，默认关', () => {
  const face = read('src/ui/settings/settings-face.ts')
  const main = read('src/main.ts')
  const prefs = read('src/core/storage/prefs.ts')
  const html = read('index.html')
  const badge = read('src/ui/chrome/badge.ts')
  assert.match(face, /debugOverlay: boolean/, '设置面只承认这一格设备偏好')
  assert.match(face, /patchDebugOverlay: \(on: boolean\) => void/, '装配层注入唯一写回调')
  assert.match(face, /this\.rowDebugOverlay\(\)/, '界面页包含调试浮窗行')
  assert.match(face, /this\.toggleInput\(\s*'settingsDebugOverlay',[\s\S]*?this\.deps\.prefs\(\)\.debugOverlay,[\s\S]*?on => this\.deps\.patchDebugOverlay\(on\)/, '开关现读设备偏好并写回')
  assert.match(prefs, /debugOverlay: typeof p\.debugOverlay === 'boolean' \? p\.debugOverlay : false/, '坏值回默认关闭')
  assert.match(main, /function applyDebugOverlay\(\): void \{[\s\S]*?stateMenuBtn\.hidden = !on[\s\S]*?document\.body\.dataset\.debugOverlay = '1'[\s\S]*?badge\.setVisible\(on\)[\s\S]*?if \(!on\) layers\.closeMenu\(\)/, '开关一处同时控制入口、角标与已开菜单')
  assert.match(read('src/styles/tokens.css'), /--ui-corner-inset: 0px;[\s\S]*?body\[data-debug-overlay='1'\] \{\s*--ui-corner-inset: 44px;/, '默认不预留调试角标空边，显式开启才让位')
  assert.match(main, /patchDebugOverlay: \(on\) => \{[\s\S]*?prefs\(\)\.debugOverlay = on[\s\S]*?applyDebugOverlay\(\)[\s\S]*?scheduleDeviceSave\(\)/, '设置写回后立即生效并落设备盘')
  assert.match(main, /applyDebugOverlay\(\)[\s\S]*?if \(prefs\(\)\.debugOverlay && prefs\(\)\.badgeOpen\) badge\.toggle\(true\)/, '启动按显式设置恢复浮窗与面板')
  assert.match(html, /<div id="badge" hidden><\/div>/, '首屏前状态角标默认隐藏')
  assert.match(badge, /function setVisible\(next: boolean\): void \{[\s\S]*?badgeEl\.hidden = !next[\s\S]*?panelEl\.hidden = true/, '隐藏时连诊断面板一起收')
  assert.match(badge, /if \(!visible \|\| raf\) return/, '隐藏时不排诊断刷新')
})

test('调试浮窗文案中英文齐全', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-3.ts')
  for (const key of ['ui.settings.debugOverlay', 'ui.settings.debugOverlayHint']) {
    assert.ok(zh.includes(`'${key}':`), `中文文案缺 ${key}`)
    assert.ok(en.includes(`'${key}':`), `英文文案缺 ${key}`)
  }
})
