import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizePrefs } from '../src/core/storage/prefs.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('链接站点图标偏好：默认关闭、只认布尔、坏值回默认', () => {
  assert.equal(normalizePrefs(undefined).linkFavicons, false)
  assert.equal(normalizePrefs({ linkFavicons: true } as never).linkFavicons, true)
  assert.equal(normalizePrefs({ linkFavicons: 'yes' } as never).linkFavicons, false)
})

test('设置页开关：AI Skills/MCP/表单复选框统一胶囊开关，技能与 MCP 按钮为 role=switch', () => {
  const primitives = read('src/styles/primitives.css')
  const caps = read('src/ui/settings/ai-capabilities.ts')
  const face = read('src/ui/settings/settings-face.ts')
  const main = read('src/main.ts')
  assert.match(primitives, /\.ui-switch\s*\{[^}]*width:\s*36px;[^}]*height:\s*20px;[^}]*border-radius:\s*var\(--ui-radius-pill\);/s, '共享胶囊开关样式使用语义 token')
  assert.match(primitives, /\.settings-toggle input\[type='checkbox'\],[^{]*\.ai-cap-check input\[type='checkbox'\]\s*\{[^}]*appearance:\s*none;/s, '设置页原生复选框改胶囊开关')
  assert.match(primitives, /\.ai-cap-check input\[type='checkbox'\]:checked[^{]*\{[^}]*background-color:\s*var\(--ui-accent\);/s, '选中态填充 accent')
  assert.match(primitives, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ui-switch,[\s\S]*?transition:\s*none;/, 'reduced-motion 关闭开关过渡')
  assert.match(caps, /function switchButton\(label: string, checked: boolean, onClick: \(\) => void\): HTMLButtonElement \{\s*\n\s*const btn = el\('button', 'ui-switch'\)[\s\S]*?btn\.setAttribute\('role', 'switch'\)[\s\S]*?btn\.setAttribute\('aria-checked', String\(checked\)\)/, 'switchButton 输出 role=switch/aria-checked')
  assert.match(caps, /const toggle = switchButton\(toggleLabel, skill\.enabled, \(\) => this\.toggleSkill\(skill\)\)[\s\S]*?toggle\.dataset\.aiSkillToggle = skill\.id/, '技能启停使用胶囊开关')
  assert.match(caps, /const toggle = switchButton\([\s\S]*?enabled,[\s\S]*?toggle\.dataset\.aiMcpToggle = server\.id/, '外部 MCP 启停使用胶囊开关')
  assert.doesNotMatch(caps, /setAttribute\('aria-pressed', skill\.enabled/, '技能开关不再使用按钮 aria-pressed 语义')
  assert.match(face, /this\.toggleInput\(\s*'settingsLinkFavicons',[\s\S]*?on => this\.deps\.patchLinkFavicons\(on\)/, '设置页提供链接图标开关并写回')
  assert.match(main, /patchLinkFavicons: \(on\) => \{[\s\S]*?prefs\(\)\.linkFavicons = on[\s\S]*?syncAllLinkFavicons\(\)/, '装配层落盘并立即重扫当前链接')
})

test('链接站点图标：渲染层只消费主进程 data URL、有界缓存、失败重试与兜底地球；run-dom 挂载图标位', () => {
  const fav = read('src/view/link-favicons.ts')
  const runDom = read('src/view/editor/run-dom.ts')
  const preload = read('electron/preload.ts')
  const main = read('electron/main.ts')
  const wiring = read('src/main.ts')
  const blocks = read('src/styles/blocks.css')
  assert.match(fav, /const MAX_ENTRIES = 120[\s\S]*?const MAX_TOTAL_CHARS = 600_000/, '渲染层缓存有数量与总量上限')
  assert.match(fav, /export const LINK_FAVICON_CACHE_KEY = 'qua\.linkFavicons\.v1'/, '缓存键由视图模块声明并交给装配层')
  assert.doesNotMatch(fav, /localStorage/, '视图模块不直接碰 localStorage')
  assert.match(wiring, /readCache: \(\) => readRawSync\(LINK_FAVICON_CACHE_KEY\)[\s\S]*?writeCache: \(raw: string\) => \{[\s\S]*?writeRawSync\(LINK_FAVICON_CACHE_KEY, raw\)/, '装配层通过存储适配器注入缓存读写')
  assert.match(fav, /renderIcon\(span, 'lucide:globe', 'globe', 'sm'\)/, '未识别/离线时显示地球兜底')
  assert.match(fav, /window\.addEventListener\('online', \(\) => \{[\s\S]*?failedAt\.clear\(\)[\s\S]*?syncAllLinkFavicons\(\)/, '恢复联网后重试未识别/失败的链接')
  assert.match(fav, /navigator\.onLine === false/, '离线时不发无效请求')
  assert.match(fav, /if \(!enabled \|\| origin === null\) \{\s*\n\s*existing\?\.remove\(\)/, '开关关闭时不生成图标 DOM')
  assert.match(fav, /\^data:image\\\/\(\?:png\|jpeg\|gif\|webp\|x-icon/, '只接受受控位图 data URL')
  assert.doesNotMatch(fav, /innerHTML|insertAdjacentHTML|outerHTML/, '图标模块只用 DOM API/textContent')
  assert.match(runDom, /el\.dataset\.linkUrl = r\.url\s*\n\s*attachLinkFavicon\(el, r\.url\)/, '外链原子记录 URL 并挂图标位')
  assert.match(blocks, /\.atom-link \.atom-favicon\s*\{[^}]*width:\s*var\(--ui-icon-sm\);[^}]*border-radius:\s*var\(--ui-radius-xs\);/s, '图标尺寸/圆角走语义 token')
  assert.match(preload, /fetchLinkFavicon: \(url: string\): Promise<unknown> => ipcRenderer\.invoke\('qua:link\/fetch-favicon', url\)/, 'preload 暴露只读 favicon IPC')
  assert.match(main, /ipcMain\.handle\('qua:link\/fetch-favicon',[\s\S]*?fetchLinkFavicon\(raw, http\.fetch\)/, '主进程校验参数后走受控传输抓取')
})

test('设置页链接图标提示中英文案齐全', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-3.ts')
  for (const key of ['ui.settings.linkFavicon', 'ui.settings.linkFaviconHint']) {
    assert.ok(zh.includes(`'${key}':`), `中文文案缺 ${key}`)
    assert.ok(en.includes(`'${key}':`), `英文文案缺 ${key}`)
  }
})
