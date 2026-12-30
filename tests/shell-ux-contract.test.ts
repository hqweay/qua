/**
 * 壳层体验契约：槽头按钮静置隐藏（含收起态）、左右页签与中心页签共用重命名浮层、
 * 右上角助手入口随中心表面/页签状态隐藏。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('侧槽卡片头按钮默认隐藏（含收起态），hover/focus 才显形，触屏常驻可点', () => {
  const slots = read('src/styles/slots.css')
  const rule = slots.match(/\.dock-card-head > button\s*\{([^}]*)\}/)
  assert.ok(rule, '卡片头按钮基础规则存在')
  assert.match(rule[1]!, /opacity:\s*0;/, '默认不可见')
  assert.match(rule[1]!, /transition:\s*none;/, '卡头按钮显隐必须与点击命中同步，收起后的唯一展开入口不能等动画')
  assert.match(
    slots,
    /\.dock-card:hover > \.dock-card-head > button,\s*\.dock-card:focus-within > \.dock-card-head > button,\s*\.dock-card\[data-collapsed='1'\] > \.dock-card-head > \[data-dock-action='collapse'\],\s*\.dock-card-head > button:focus-visible\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    'hover / 键盘聚焦 / focus-visible 时显形可点；收起态只常驻展开箭头',
  )
  assert.doesNotMatch(
    slots,
    /\.dock-card\[data-collapsed='1'\] > \.dock-card-head > button\s*\{[^}]*opacity:\s*1/,
    '收起态不再让右侧展开/关闭两个头图图标常驻，仍需 hover/focus',
  )
  assert.match(
    slots,
    /@media \(hover: none\)\s*\{\s*\.dock-card-head > button\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/,
    '无悬停设备（触屏/窄屏）头图按钮常驻可见可点',
  )
  assert.match(
    slots,
    /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.dock-card-head > button[\s\S]*?transition:\s*none;/,
    '减动效偏好去掉过渡',
  )
})

test('侧栏窗口编辑宿主：鼠标点进 contenteditable 不画 UA 焦点框，卡头/按钮键盘焦点与拖放指示保留', () => {
  const slots = read('src/styles/slots.css')
  const blocks = read('src/styles/blocks.css')
  const center = read('src/styles/center.css')
  assert.match(slots, /\.dock-window-editor:focus\s*\{\s*outline:\s*none;\s*\}/, '窗口编辑器宿主聚焦不画额外边框')
  assert.match(center, /#editor\s*\{\s*outline:\s*none;\s*\}/, '正文编辑器同一口径')
  assert.match(blocks, /\.mount-editor\s*\{[^}]*outline:\s*none;/, '挂载区编辑器同一口径')
  assert.doesNotMatch(slots, /(^|\n)\s*\*\s*\{[^}]*outline:\s*none;/, '不得全局去掉 outline')
  assert.match(slots, /\.dock-tile-main:focus-visible[\s\S]{0,160}?outline:\s*2px solid var\(--ui-focus-ring-color\);/, '键盘焦点环保留（统一灰环）')
  assert.match(slots, /\.dock-card:focus-within > \.dock-card-head > button[\s\S]*?opacity:\s*1;/, '卡头悬停/键盘焦点显形规则保留')
})

test('页签重命名只有保存键，中心与左右侧槽共用同一浮层入口', () => {
  const main = read('src/main.ts')
  const docks = read('src/app/wiring/docks.ts')
  const slotTabs = read('src/ui/dock/slot-tabs.ts')
  const tabRename = read('src/ui/overlay/tab-rename.ts')
  const panels = read('src/ui/overlay/panels.ts')
  const overlays = read('src/styles/overlays.css')
  const slots = read('src/styles/slots.css')

  assert.match(main, /import \{ openTabRenamePrompt \} from '\.\/ui\/overlay\/tab-rename\.ts'/, '中心页签用共享重命名浮层')
  assert.match(main, /openTabRenamePrompt\(layers, el, \{[\s\S]*?onSubmit: \(name\) => \{[\s\S]*?core\.tab\/rename/, '中心页签提交仍走重命名命令')
  assert.doesNotMatch(main, /cancelText:\s*t\('ui\.tabs\.renameCancel'\)/, '中心页签重命名不再带取消键')
  assert.match(docks, /import \{ openTabRenamePrompt \} from '\.\.\/\.\.\/ui\/overlay\/tab-rename\.ts'/, '侧槽页签用同一共享浮层')
  assert.match(docks, /openTabRenamePrompt\(deps\.layers, anchor, \{[\s\S]*?placeholder,[\s\S]*?onSubmit: \(title\) => renameTab\(side, id, title\)/, '左右槽共用 renderSlotTabs 的 rename 回调')

  assert.match(tabRename, /renderNamePrompt\(box, \{/, '共享页签重命名浮层复用 renderNamePrompt')
  assert.doesNotMatch(tabRename, /cancelText|onCancel/, '页签重命名浮层不传取消键')
  assert.match(tabRename, /layers\.closePopover\(\)\s*\n\s*opts\.onSubmit\(name\)/, '提交先收浮层再写页签名')
  assert.match(tabRename, /allowEmpty: true/, '清空提交由调用方恢复默认名')

  assert.match(panels, /cancelText\?: string/, 'NamePrompt 取消键改为可选')
  assert.match(panels, /onCancel\?: \(\) => void/, 'NamePrompt 取消回调改为可选')
  assert.match(panels, /host\.classList\.add\('name-prompt'\)/, '名字浮层带专属样式类')
  assert.match(panels, /if \(deps\.cancelText !== undefined && deps\.onCancel !== undefined\)/, '未传取消键时不绘制取消按钮')
  assert.match(panels, /submit\.className = 'ui-btn name-prompt-save'/, '保存键有稳定钩子')

  assert.match(slotTabs, /rename\(id: string, anchor: HTMLElement, current: string, placeholder: string\): void/, '侧槽页签只上报改名请求与锚点')
  assert.match(slotTabs, /handlersOf\.get\(root\)\?\.rename\(id, tabEl, current, fullTitle\('', ordinal\)\)/, '双击标题弹出共享浮层并带默认名占位')
  assert.doesNotMatch(slotTabs, /dock-tab-input|dataset\.renaming|insertBefore\(input/, '侧槽页签不再自造行内输入框')
  assert.doesNotMatch(slots, /\.dock-tab-input/, '行内页签输入框样式随之移除')

  assert.match(overlays, /\.popover\.name-prompt\s*\{/, '重命名弹层专属尺寸/内距')
  assert.match(overlays, /\.name-prompt \.popover-anchor\s*\{[^}]*align-items:\s*center;/, '输入框与按钮垂直居中对齐')
  assert.match(overlays, /\.name-prompt \.popover-anchor-input\s*\{[^}]*height:\s*var\(--ui-row-h\);[^}]*border-radius:\s*var\(--ui-radius-md\);/, '输入框圆角与高度对齐整体控件')
  assert.match(overlays, /\.name-prompt \.ui-btn\s*\{[^}]*height:\s*var\(--ui-row-h\);[^}]*border-radius:\s*var\(--ui-radius-md\);/, '按钮与输入框同高同圆角')
})

test('第二行编辑器抬头只在编辑区整行显示：整行 hidden、助手入口与漏斗共用编辑区判据', () => {
  const main = read('src/main.ts')
  const shell = read('src/styles/shell.css')
  const center = read('src/styles/center.css')
  const html = read('index.html')
  assert.match(html, /<div id="center-head" class="center-head" hidden>/, '模板默认隐藏，非编辑面首帧不露一行')
  assert.match(main, /import \{ editorFaceActive \} from '\.\/core\/views\/center-face\.ts'/, '使用纯判据决定编辑器抬头可见性')
  assert.match(
    main,
    /function syncCenterHeadVisibility\(\): void \{[\s\S]*?const visible = editorFaceActive\(listTabs\(\)\)[\s\S]*?chrome\.centerHeadEl\.hidden = !visible[\s\S]*?if \(assistantToggleEl\) assistantToggleEl\.hidden = !visible/,
    '整行 hidden 与助手入口由同一判据同拍刷新',
  )
  for (const hook of ['onTabsChanged', 'onSurface', 'onReader', 'onPlayer', 'onLoaded']) {
    assert.match(main, new RegExp(`${hook}:[\\s\\S]*?syncCenterHeadVisibility\\(\\)`), `${hook} 实时刷新整行可见性`)
  }
  assert.match(main, /nonEditorShown: \(\) => \(splitView\?\.focusedEditor\(\) \?\? null\) === null && !editorFaceActive\(listTabs\(\)\)/, '当前屏漏斗同样只在编辑区可用')
  assert.match(main, /assistantToggleEl = toggle/, '装配层持有入口节点')
  assert.match(shell, /\[hidden\]\s*\{\s*display:\s*none !important;/, 'hidden 属性彻底移出布局，不留空行/占位/额外 spacing')
  assert.match(center, /\.center-head\s*>\s*\[data-assistant-toggle\]\s*\{/, '入口样式仍挂在第二行编辑器抬头')
})
