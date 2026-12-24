/**
 * **设置页设计稿（2026-12-24）验收契约**：静态钉住分组 / 统一行 / 控件尺寸 / 录制状态 / 确认框与 toast /
 * 主题与外观 / 动效偏好。逐条以「读源码 + 偏好归一」断言；真浏览器点射在人工实测里另记。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalizePrefs } from '../src/core/storage/prefs.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const face = read('src/ui/settings/settings-face.ts')
const row = read('src/ui/settings/setting-row.ts')
const theme = read('src/ui/settings/theme-page.ts')
const center = read('src/styles/center.css')
const themeCss = read('src/styles/settings-theme.css')
const overlays = read('src/styles/overlays.css')
const tokens = read('src/styles/tokens.css')
const shell = read('src/styles/shell.css')
const primitives = read('src/styles/primitives.css')
const layers = read('src/ui/overlay/layers.ts')
const main = read('src/main.ts')
const chrome = read('src/app/wiring/chrome.ts')

test('动效偏好：默认克制、只认两档、坏值回默认，且是设备态', () => {
  assert.equal(normalizePrefs(undefined).motion, 'low', '缺省为克制档')
  assert.equal(normalizePrefs({ motion: 'high' } as never).motion, 'high')
  assert.equal(normalizePrefs({ motion: 'low' } as never).motion, 'low')
  assert.equal(normalizePrefs({ motion: 'medium' } as never).motion, 'low', '坏值回默认')
  assert.equal(normalizePrefs({ motion: 1 } as never).motion, 'low', '非字符串回默认')
  assert.match(read('src/core/storage/state-subject.ts'), /motion: 'device'/, '动效是这台机器的偏好')
})

test('动效真正接线：装配层落盘并写 body[data-motion]，系统减动效强制 low；默认克制档走基准时长，减弱动态统一压到 1ms', () => {
  assert.match(main, /patchMotion: \(motion\) => \{[\s\S]*?prefs\(\)\.motion = motion[\s\S]*?applyChrome\(\)[\s\S]*?scheduleDeviceSave\(\)/)
  assert.match(chrome, /motion: reduceQuery\.matches \? 'low' : prefs\(\)\.motion/, '系统减动效优先于用户档位')
  assert.match(primitives, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?transition-duration: 1ms !important;[\s\S]*?animation-duration: 1ms !important;/, '减弱动态：全部过渡/动画压到 1ms（不用 none，收尾事件仍到）')
  assert.doesNotMatch(primitives, /body\[data-motion='low'\] \*/, '默认克制档不再压成即时：浮层 100 / Tooltip 150 / Toast 400 / 状态 120 照常走')
  assert.match(primitives, /body\[data-motion='high'\] \.doctree-row,\s*\nbody\[data-motion='high'\] \.doctree-card/, '丰富档只给树行与卡片悬停加弹簧')
  assert.match(tokens, /--ui-dur-overlay:\s*100ms;/)
  assert.match(tokens, /--ui-dur-tip:\s*150ms;/)
  assert.match(tokens, /--ui-dur-toast:\s*400ms;/)
  assert.match(tokens, /--ui-dur-state:\s*120ms;/)
  assert.match(tokens, /--ui-overlay-shift:\s*8px;/)
})

test('设置导航：常用 / 扩展与数据两组，有组标题与 aria-label，当前项 aria-current + 紫底紫条', () => {
  assert.match(face, /\{ group: 0, label: 'ui\.settings\.nav\.common' \}/)
  assert.match(face, /\{ group: 1, label: 'ui\.settings\.nav\.extended' \}/)
  assert.match(face, /section\.setAttribute\('role', 'group'\)[\s\S]*?section\.setAttribute\('aria-label', t\(group\.label\)\)/)
  assert.match(face, /b\.setAttribute\('aria-current', 'page'\)/)
  // 常用组在前（界面/主题/日历/闪卡/快捷键），扩展与数据在后（插件/AI/同步/机器接口/关于）
  const tabs = [...face.matchAll(/\{ tab: '(\w+)', label: 'ui\.settings\.tab\.\w+', icon: '[\w-]+', group: (\d) \}/g)].map((m) => `${m[2]}:${m[1]}`)
  assert.deepEqual(tabs, [
    '0:interface',
    '0:theme',
    '0:calendar',
    '0:cards',
    '0:keys',
    '1:plugins',
    '1:ai',
    '1:sync',
    '1:api',
    '1:about',
  ])
  assert.match(center, /\.settings-tab\[data-on='1'\]\s*\{[^}]*background:\s*var\(--ui-accent-soft\);[^}]*color:\s*var\(--ui-accent\);/s)
  assert.match(center, /\.settings-tab\[data-on='1'\]::before\s*\{[^}]*width:\s*3px;[^}]*background:\s*var\(--ui-accent\);/s)
})

test('界面页 11 项收进 4 张卡片，每组有 <h2 class="settings-sec-title">，一项不漏', () => {
  const section = face.slice(face.indexOf('private sectionInterface()'), face.indexOf('/**\n   * **日历设置**'))
  for (const [name, title] of [
    ['language', 'ui.settings.sec.language'],
    ['layout', 'ui.settings.sec.layout'],
    ['links', 'ui.settings.sec.links'],
    ['background', 'ui.settings.sec.background'],
  ] as const) {
    assert.match(section, new RegExp(`settingGroup\\(\\{ title: '${title.replace(/\./g, '\\.')}', name: '${name}' \\}`), `${name} 组`)
  }
  for (const fn of [
    'rowLanguage',
    'rowJournalDate',
    'rowPropsLine',
    'rowTabBar',
    'rowDockRail',
    'rowEnterStyle',
    'rowImageAvif',
    'rowLinkTitle',
    'rowLinkFavicons',
    'rowBackgroundResident',
    'rowDebugOverlay',
  ]) {
    assert.match(section, new RegExp(`this\\.${fn}\\(\\)`), `界面页缺 ${fn}`)
  }
  assert.match(row, /const title = document\.createElement\('h2'\)[\s\S]*?title\.className = 'settings-sec-title'/, '组标题是 h2.settings-sec-title')
})

test('SettingRow 只有一种形状：根 class 恒为 settings-row，标题 / 说明 / 控件 / 可选恢复默认', () => {
  assert.match(row, /export interface SettingRowOpts \{[\s\S]*?title: MsgId[\s\S]*?desc\?: MsgId[\s\S]*?control: HTMLElement[\s\S]*?reset\?: HTMLElement/)
  assert.match(row, /row\.className = 'settings-row'/, '根 class 不拼修饰类')
  assert.match(row, /title\.className = 'settings-row-name'/)
  assert.match(row, /desc\.className = 'settings-row-desc settings-hint'/)
  assert.match(row, /ctrl\.className = 'settings-row-control'[\s\S]*?ctrl\.append\(o\.control\)[\s\S]*?if \(o\.reset\) ctrl\.append\(o\.reset\)/)
  assert.doesNotMatch(face, /settings-row--/, '不再按行型加 settings-row--* 修饰类')
  assert.match(center, /\.settings-group\s*\{/)
  assert.match(center, /\.settings-card\s*\{[^}]*border-radius:\s*var\(--ui-radius-card\);/s)
  assert.match(center, /\.settings-row\s*\{[^}]*padding:\s*12px 16px;/s, '行 padding 12×16')
  assert.match(center, /\.settings-row \+ \.settings-row\s*\{[^}]*border-top:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);/s, '行间 1px 柔和分隔')
})

test('控件契约：分段 36 / 输入与按钮 32 / 圆角 8·10·12 / 焦点 2px 灰环 / 禁用 40% / 危险软底', () => {
  assert.match(tokens, /--ui-radius-ctl-sm:\s*8px;/)
  assert.match(tokens, /--ui-radius-ctl:\s*10px;/)
  assert.match(tokens, /--ui-radius-card:\s*12px;/)
  assert.match(tokens, /--ui-ctl-h:\s*36px;/)
  assert.match(tokens, /--ui-ctl-h-sm:\s*32px;/)
  assert.match(tokens, /--ui-focus-ring:\s*0 0 0 2px var\(--ui-focus-ring-color\);/)
  assert.match(tokens, /--ui-focus-ring-color:\s*light-dark\(#8e9196, #9a9da3\);/)
  assert.match(tokens, /--ui-faint:\s*0\.4;/)
  assert.match(center, /\.settings-theme\s*\{[^}]*height:\s*var\(--ui-ctl-h\);[^}]*border-radius:\s*var\(--ui-radius-ctl\);/s)
  assert.match(center, /\.settings-theme-opt\s*\{[^}]*height:\s*28px;[^}]*border-radius:\s*var\(--ui-radius-ctl-sm\);/s)
  assert.match(center, /\.settings-theme:has\(:focus-visible\)\s*\{[^}]*box-shadow:\s*var\(--ui-focus-ring\);/s)
  assert.match(center, /\.settings-face \.ui-btn\s*\{[^}]*height:\s*var\(--ui-ctl-h-sm\);[^}]*border-radius:\s*var\(--ui-radius-ctl\);/s)
  assert.match(center, /\.settings-face \.ui-field:disabled\s*\{[^}]*opacity:\s*var\(--ui-faint\);/s)
  assert.match(center, /\.settings-key-field--bad[\s\S]*?border-color:\s*var\(--ui-danger\);[^}]*box-shadow:\s*var\(--ui-danger-ring\);/)
})

test('快捷键页：搜索/录制钮固定在标题行右侧、计数在组标题旁、录制行内展开、冲突红字 role=alert + toast、空态有出口', () => {
  assert.match(face, /private keysPage\(\): \[HTMLElement, HTMLElement\]/)
  assert.match(face, /head\.append\(tools\)/, '搜索与录制筛选挂在标题行右侧')
  assert.match(face, /groupHead\.append\(cap, count\)/, '计数放在组标题旁')
  assert.match(face, /count\.textContent = `\$\{filtered\.length\} \/ \$\{rows\.length\}`/, '计数始终报 已显示/总数')
  // 录制状态机：回车保存、Esc 取消（不改键）、退格清草稿重输、再次按同键确认冲突
  assert.match(face, /if \(e\.key === 'Escape'\) \{\s*this\.cancelCapture\(\)/)
  assert.match(face, /if \(e\.key === 'Enter'\) \{\s*if \(cur\.draft !== null\) this\.commitCapture\(\)/)
  assert.match(face, /\(e\.key === 'Backspace' \|\| e\.key === 'Delete'\) && cur\.draft !== null/)
  assert.match(face, /cap\.draft === key && cap\.confirmOwner === null/, '冲突时再按同一颗才算确认覆盖')
  assert.match(face, /this\.deps\.toast\?\.\(\s*t\(global \? 'ui\.settings\.bossKeyConflict' : 'ui\.keys\.conflict'/)
  assert.match(face, /err\.setAttribute\('role', 'alert'\)/, '冲突态行内红字可被读屏听到')
  assert.match(face, /data-settings-keys-clear|settingsKeysClear/, '空态带「清空搜索」出口')
  assert.match(face, /ui\.settings\.keysClearSearch/)
  // 保存/取消按钮 mousedown 阻止抢焦点，否则 blur 会先把录制框换掉
  assert.match(face, /b\.addEventListener\('mousedown', \(e\) => e\.preventDefault\(\)\)/)
  assert.match(center, /\.settings-keys-head \.settings-page-title\s*\{[^}]*flex:\s*1 1 auto;/s)
  assert.match(center, /\.settings-search\s*\{[^}]*width:\s*208px;/s)
  assert.match(center, /\.settings-key-row--capturing\s*\{[^}]*flex-direction:\s*column;/s)
  assert.match(center, /\.settings-key-field--rec,\s*\n\.settings-key-field--rec:focus-visible\s*\{[^}]*border-color:\s*var\(--ui-accent\);[^}]*box-shadow:\s*var\(--ui-focus-ring\);/s)
  assert.match(center, /\.settings-keys-empty\s*\{[^}]*align-items:\s*center;[^}]*text-align:\s*center;/s)
})

test('设置页顶栏渐隐过渡：仅设置面激活时 .topbar-main 从 surface 渐变到 sunken，底端接设置导航', () => {
  assert.match(
    shell,
    /body\[data-center-face='settings'\] \.topbar-main\s*\{[^}]*background:\s*linear-gradient\(to bottom,\s*var\(--ui-surface\) 0%,\s*var\(--ui-surface-sunken\) 100%\);/s,
    '仅设置面激活时顶栏页签条走 surface → sunken 渐变',
  )
  assert.match(shell, /\.topbar-main\s*\{[^}]*background:\s*transparent;/s, '默认顶栏仍透明')
  assert.match(center, /\.settings-nav\s*\{[^}]*background:\s*var\(--ui-surface-sunken\);/s, '设置导航底色＝渐变终点')
})

test('确认框：34px 图标块 + 16px 标题 + 13px 正文 + 36 高按钮；遮罩 32%；危险走 --ui-danger', () => {
  assert.match(layers, /head\.className = 'confirm-head'/)
  assert.match(layers, /icon\.className = 'confirm-icon'/)
  assert.match(layers, /const iconName = o\.danger \? 'trash-2' : 'info'/)
  assert.match(layers, /cancel\.className = 'confirm-cancel'/)
  assert.match(overlays, /\.confirm-backdrop\s*\{[^}]*background:\s*var\(--ui-scrim-soft\);/s, '确认框遮罩走软遮罩 token')
  assert.match(tokens, /--ui-scrim-soft:\s*light-dark\(rgba\(20, 22, 26, 0\.32\)/, '遮罩 32%（≤40%）')
  assert.match(tokens, /--ui-scrim:\s*light-dark\(rgba\(20, 22, 26, 0\.72\)/, '全屏看图遮罩保持 72% 不动')
  assert.match(overlays, /\.confirm-icon\s*\{[^}]*width:\s*34px;[^}]*height:\s*34px;/s)
  assert.match(overlays, /\.confirm-title\s*\{[^}]*font-size:\s*16px;/s)
  assert.match(overlays, /\.confirm-body\s*\{[^}]*font-size:\s*var\(--ui-fs-sm\);[^}]*line-height:\s*1\.65;/s)
  assert.match(overlays, /\.confirm-cancel,\n\.confirm-ok\s*\{[^}]*height:\s*var\(--ui-ctl-h\);/s)
  assert.match(overlays, /\.confirm\[data-danger='1'\] \.confirm-ok\s*\{\s*background:\s*var\(--ui-danger\);/)
  assert.match(overlays, /\.confirm\[data-danger='1'\] \.confirm-icon\s*\{\s*background:\s*var\(--ui-danger-soft\);\s*color:\s*var\(--ui-danger\);/)
})

test('Toast：底部胶囊带色点（成功绿/提醒橙），4 秒自动消失', () => {
  assert.match(layers, /dot\.className = 'toast-dot'/)
  assert.match(layers, /const dotIcon = kind === 'ok' \? 'check' : 'info'/)
  assert.match(layers, /const life = actions\.length > 0 \? 8000 : 4000/, '普通 toast 4 秒消失')
  assert.match(overlays, /\.toast-dot\s*\{[^}]*width:\s*18px;[^}]*height:\s*18px;[^}]*border-radius:\s*50%;/s)
  assert.match(overlays, /\.toast-ok \.toast-dot\s*\{\s*background:\s*var\(--ui-ok\);/)
  assert.match(overlays, /\.toast-warn \.toast-dot\s*\{\s*background:\s*var\(--ui-warn\);/)
})

test('主题与外观：外观卡片含外观模式（实时双色块 + 分段）与动效分段；亮/暗两架各 4 列，紫环标当前', () => {
  assert.match(face, /page\.append\(this\.pageHead\('ui\.settings\.themePageTitle'\)\)/)
  assert.match(theme, /this\.root\.replaceChildren\(this\.appearanceCard\(snap\), this\.interfaceCard\(\), this\.documentCard\(\), this\.libraryDocCard\(\), this\.library\(snap\)\)/, '主题页顺序：外观 → 界面 → 文档 → 主题卡片墙')
  assert.match(theme, /const swatch = el\('span', 'theme-swatch'\)/)
  assert.match(theme, /half\.dataset\.variant = variant[\s\S]*?half\.dataset\.themePreset = variant === 'light' \? snap\.lightTheme : snap\.darkTheme/, '双色块用当前亮/暗主题的真实预设')
  assert.match(theme, /b\.dataset\.settingsTheme = m\.mode/, '外观模式分段保留 data-settings-theme')
  assert.match(theme, /b\.dataset\.settingsMotion = m\.value/, '动效分段')
  assert.match(theme, /settingGroup\(\{ title: 'ui\.settings\.appearanceCard', name: 'appearance' \}, \[modeRow, motionRow\]\)/, '外观模式与动效同在一张「外观」卡片')
  assert.match(theme, /shelves\.append\(this\.shelf\(snap, 'light'\), this\.shelf\(snap, 'dark'\)\)/, '亮暗两架')
  assert.match(themeCss, /\.theme-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\);/s)
  assert.match(themeCss, /\.theme-card-use\[aria-pressed='true'\] \.theme-wire\s*\{[^}]*border-color:\s*var\(--ui-accent\);[^}]*box-shadow:\s*var\(--ui-select-ring\);/s)
  assert.match(themeCss, /\.theme-swatch\s*\{[^}]*width:\s*52px;[^}]*height:\s*28px;/s)
})

test('新增文案中英齐全（导航组 / 分组 / 录制 / 冲突 / 空态 / 主题外观 / 动效）', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-3.ts')
  for (const key of [
    'ui.settings.nav.common',
    'ui.settings.nav.extended',
    'ui.settings.desc.interface',
    'ui.settings.sec.language',
    'ui.settings.sec.layout',
    'ui.settings.sec.links',
    'ui.settings.sec.background',
    'ui.settings.sec.calendar',
    'ui.settings.keysNote',
    'ui.settings.keysSave',
    'ui.settings.keysCancel',
    'ui.settings.keysClearSearch',
    'ui.settings.keysConflict',
    'ui.settings.themePageTitle',
    'ui.settings.appearanceCard',
    'ui.settings.appearanceMode',
    'ui.settings.appearanceModeHint',
    'ui.settings.motion',
    'ui.settings.motionHint',
    'ui.settings.motionLow',
    'ui.settings.motionHigh',
    'ui.settings.themeGroup',
    'ui.settings.themeWallHint',
  ]) {
    assert.ok(zh.includes(`'${key}':`), `中文文案缺 ${key}`)
    assert.ok(en.includes(`'${key}':`), `英文文案缺 ${key}`)
  }
})

test('主题页新外观偏好：默认值 / 归一 / 设备态；未确认的 Quiet 项不新增', () => {
  const base = normalizePrefs(undefined)
  assert.equal(base.uiFontFamily, '')
  assert.equal(base.uiFontSize, 'default')
  assert.equal(base.docFontFamily, '')
  assert.equal(base.codeFontFamily, '')
  assert.equal(base.docFallbackFont, '')
  assert.equal(base.docFontSize, 14.5)
  assert.equal(base.docLineHeight, 1.85)
  assert.equal(base.docParaGap, 0)
  assert.equal(base.docShowInfo, false)
  // 坏值/越界：字体名剥引号并拒危险字符；字号/行高/段距夹取并吸附步进
  const bad = normalizePrefs({
    uiFontFamily: '  "Microsoft YaHei"  ',
    uiFontSize: 'huge' as never,
    docFontFamily: 'Bad;Color:red',
    codeFontFamily: 'Cascadia\\Code',
    docFallbackFont: 'Noto Serif SC',
    docFontSize: 99,
    docLineHeight: 0.2,
    docParaGap: 99,
    docShowInfo: 'yes' as never,
  })
  assert.equal(bad.uiFontFamily, 'Microsoft YaHei')
  assert.equal(bad.uiFontSize, 'default')
  assert.equal(bad.docFontFamily, '')
  assert.equal(bad.codeFontFamily, '')
  assert.equal(bad.docFallbackFont, 'Noto Serif SC')
  assert.equal(bad.docFontSize, 20)
  assert.equal(bad.docLineHeight, 1.4)
  assert.equal(bad.docParaGap, 24)
  assert.equal(bad.docShowInfo, false)
  assert.equal(normalizePrefs({ docFontSize: 15.2 }).docFontSize, 15)
  assert.equal(normalizePrefs({ docLineHeight: 1.97 }).docLineHeight, 1.95)
  assert.equal(normalizePrefs({ docParaGap: 7 }).docParaGap, 8)
  const subjects = read('src/core/storage/state-subject.ts')
  for (const k of ['uiFontFamily', 'uiFontSize', 'docFontFamily', 'codeFontFamily', 'docFallbackFont', 'docFontSize', 'docLineHeight', 'docParaGap', 'docShowInfo']) {
    assert.match(subjects, new RegExp(`${k}: 'device'`), `${k} 是设备态`)
  }
  const prefsSrc = read('src/core/storage/prefs.ts')
  for (const absent of ['emojiStyle', 'docFirstLineIndent', 'docWidth', 'docTitleSize', 'windowBackdrop']) {
    assert.doesNotMatch(prefsSrc, new RegExp(`^\\s*${absent}[?:]`, 'm'), `未确认项 ${absent} 不应进 Prefs`)
  }
})

test('资料库可以有自己的排版：默认跟着「文档」走，坏值夹回合法区间，设备态', () => {
  const base = normalizePrefs(undefined).libraryDoc
  assert.deepEqual([base.own, base.cards], [false, 'below'])
  const bad = normalizePrefs({ libraryDoc: { own: 'yes', fontSize: 99, lineHeight: 0, paraGap: 7, cards: 'left', fontFamily: 'Bad;x' } as never }).libraryDoc
  assert.deepEqual(bad, { own: false, fontFamily: '', fontSize: 20, lineHeight: 1.4, paraGap: 8, cards: 'below' })
  assert.match(read('src/core/storage/state-subject.ts'), /libraryDoc: 'device'/)
})

test('主题页分组顺序与设置项：外观 → 界面（字体/字号）→ 文档（字体/代码/第二字体/字号/行高/段距/文档信息）→ 主题卡片墙；块下属性留在界面布局', () => {
  assert.match(theme, /replaceChildren\(this\.appearanceCard\(snap\), this\.interfaceCard\(\), this\.documentCard\(\), this\.libraryDocCard\(\), this\.library\(snap\)\)/)
  for (const s of [
    "'ui-font'",
    "'ui-font-size'",
    "'doc-font'",
    "'code-font'",
    "'doc-fallback-font'",
    '`${kind}-font-size`',
    '`${kind}-line-height`',
    '`${kind}-para-gap`',
    "'doc-show-info'",
  ]) {
    assert.ok(theme.includes(s), `主题页缺 ${s}`)
  }
  assert.match(theme, /name: 'interface-appearance'/)
  assert.match(theme, /name: 'document-appearance'/)
  assert.match(face, /sectionInterface\(\)[\s\S]*?name: 'layout'[\s\S]*?this\.rowPropsLine\(\)/, '块下属性仍在界面 › 界面布局')
  assert.doesNotMatch(theme, /props-line|propsDensity/, '文档属性未迁入主题页')
  const prefsSrc = read('src/core/storage/prefs.ts')
  assert.match(prefsSrc, /uiFontFamily: ''/)
  assert.match(prefsSrc, /uiFontSize: 'default'/)
  assert.match(prefsSrc, /docFontSize: 14\.5/)
  assert.match(prefsSrc, /docLineHeight: 1\.85/)
  assert.match(prefsSrc, /docParaGap: 0/)
  assert.match(prefsSrc, /docShowInfo: false/)
})

test('外观 token 与作用域：界面字号只改 --ui-fs 阶梯；文档字体/字号/行高/段距只读 --doc-*，默认值不变', () => {
  assert.match(tokens, /--ui-font-system-stack:/)
  assert.match(tokens, /--ui-font-body:\s*var\(--ui-font-system-stack\);/)
  assert.match(tokens, /--doc-font:\s*var\(--ui-font-system-stack\);/)
  assert.match(tokens, /--doc-code-font:\s*var\(--ui-font-mono\);/)
  assert.match(tokens, /--doc-fs-default:\s*14\.5px;/)
  assert.match(tokens, /--doc-fs:\s*var\(--doc-fs-default\);/)
  assert.match(tokens, /--doc-lh:\s*var\(--ui-lh-relaxed\);/)
  assert.match(tokens, /--doc-gap:\s*0px;/)
  assert.match(tokens, /body\[data-ui-fontsize='small'\]\s*\{[^}]*--ui-fs-md:\s*13\.5px;/s)
  assert.match(tokens, /body\[data-ui-fontsize='large'\]\s*\{[^}]*--ui-fs-md:\s*16px;/s)
  const blocks = read('src/styles/blocks.css')
  assert.match(blocks, /:is\(#editor, \.dock-window-editor(?:, \.capture-editor)?\)\s*\{[^}]*--doc-font:\s*var\(--doc-font-user, var\(--ui-font-system-stack\)\);[^}]*--doc-fs:\s*var\(--doc-fs-user, var\(--doc-fs-default\)\);/s)
  assert.match(blocks, /\.blk\s*\{[^}]*--blk-fs:\s*var\(--doc-fs\);[^}]*font-family:\s*var\(--doc-font\);[^}]*line-height:\s*var\(--doc-lh\);[^}]*--blk-lh:\s*calc\(var\(--blk-fs\) \* var\(--doc-lh\)\);/s)
  assert.match(blocks, /\.blk\[data-code='1'\] > \.blk-flow\s*\{[^}]*font-family:\s*var\(--doc-code-font\);/s)
  assert.match(blocks, /\.mk-code\s*\{[^}]*font-family:\s*var\(--doc-code-font\);/s)
  assert.match(blocks, /margin-top:\s*var\(--doc-gap\);/)
  const app = read('src/app/wiring/appearance.ts')
  assert.match(app, /body\.dataset\.uiFontsize = p\.uiFontSize/)
  assert.match(app, /set\('--ui-font-body', uiFontStackOf\(p\.uiFontFamily\)\)/)
  assert.match(app, /set\('--doc-font-user', docFontStackOf\(p\.docFontFamily, p\.docFallbackFont\)\)/)
  assert.match(app, /set\('--doc-code-font-user', docCodeFontStackOf\(p\.codeFontFamily, p\.docFallbackFont\)\)/)
  assert.match(app, /set\('--doc-fs-user',/)
  assert.match(app, /set\('--doc-lh-user',/)
  assert.match(app, /set\('--doc-gap-user',/)
  const blockDom = read('src/view/editor/block-dom.ts')
  assert.match(blockDom, /'blk-doc-info'/, '文档信息行登记进 ALLOWED_ROW_CHILDREN')
  assert.match(blockDom, /if \(docRoot && opts\.showDocInfo === true\)/, '文档信息只在文档根标题下')
  assert.match(blockDom, /ui\.settings\.docInfoCreated/)
  assert.match(blockDom, /ui\.settings\.docInfoModified/)
  assert.match(main, /showDocInfo: \(\) => prefs\(\)\.docShowInfo/)
  assert.match(main, /refreshAppearanceInLiveEditors\(\)/)
})
