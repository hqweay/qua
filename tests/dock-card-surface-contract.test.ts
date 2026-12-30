/**
 * 侧槽卡表面契约（2026-12-24 拍板 A 软卡片）：
 * 每张卡抬一档纸（raised + 1px 发丝边 + shadow-low + 12px 圆角）；
 * 头/身分隔线只在展开态；卡距 10px、槽上下/组间 16px；
 * 卡头只留三颗 28×28 按钮（收起/只看这张/⋯），关闭与常驻进 ⋯ 菜单。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('A 软卡片：卡底 raised + 1px subtle 边 + shadow-low + 12px 圆角，悬停/聚焦升 border + shadow-mid', () => {
  const slots = read('src/styles/slots.css')

  const card = slots.match(/\n\.dock-card\s*\{([^}]*)\}/)
  assert.ok(card, '存在软卡片壳规则')
  assert.match(card[1]!, /background:\s*var\(--ui-surface-raised\);/, '卡底比槽纸（sunken）抬一档')
  assert.match(card[1]!, /border:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);/, '轮廓是 1px 发丝边')
  assert.match(card[1]!, /border-radius:\s*var\(--ui-radius-card\);/, '圆角 12px 走 --ui-radius-card')
  assert.match(card[1]!, /box-shadow:\s*var\(--ui-shadow-low\);/, '静息柔影')
  assert.doesNotMatch(card[1]!, /background:\s*transparent;/, '不再有透明的工具段')

  assert.match(
    slots,
    /\.dock-card:hover,\s*\.dock-card:focus-within\s*\{[^}]*border-color:\s*var\(--ui-border\);[^}]*box-shadow:\s*var\(--ui-shadow-mid\);/,
    '悬停/聚焦升到 --ui-border + shadow-mid',
  )
  assert.match(
    slots,
    /\.dock-stack\[data-solo='1'\] > \.dock-card\[data-solo-card='1'\],[\s\S]*?border-color:\s*var\(--ui-accent\);[^}]*box-shadow:\s*var\(--ui-shadow-low\);/,
    '单卡只换 1px accent 边，不整卡染紫',
  )
  assert.match(slots, /\.dock-card\[data-flash='1'\][\s\S]*?box-shadow:\s*0 0 0 2px var\(--ui-accent\);/, '定位闪烁仍有描边')
  assert.doesNotMatch(slots, /var\(--c-/, '侧槽样式只引用 --ui-* 语义 token')
})

test('卡头/卡身：40px 左右单行头、展开态发丝线、卡头/正文内距与 10px 卡距', () => {
  const slots = read('src/styles/slots.css')

  const head = slots.match(/\n\.dock-card-head\s*\{([^}]*)\}/)
  assert.ok(head, '存在卡头规则')
  assert.match(head[1]!, /min-height:\s*38px;/, '卡头 38px（加卡壳 1px 上下边 = 约 40px 单行）')
  assert.match(head[1]!, /padding:\s*var\(--ui-gap-2\) var\(--ui-gap-3\) var\(--ui-gap-2\) var\(--ui-gap-4\);/, '卡头 padding 4px 6px 4px 10px')
  assert.doesNotMatch(head[1]!, /background|box-shadow/, '卡头没有色带')

  assert.match(
    slots,
    /\.dock-card:not\(\[data-collapsed='1'\]\) > \.dock-card-head\s*\{[^}]*border-bottom:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);/,
    '展开态卡头下缘 1px 发丝线',
  )
  assert.doesNotMatch(slots, /\.dock-card\[data-collapsed='1'\] > \.dock-card-head\s*\{[^}]*border-bottom/, '折叠态没有头身分隔线')

  const body = slots.match(/\.dock-card-body\s*\{([^}]*)\}/)
  assert.ok(body, '存在卡片身体规则')
  assert.match(
    body[1]!,
    /padding:\s*calc\(var\(--ui-gap-4\) - var\(--ui-gap-1\)\) var\(--ui-gap-4\) var\(--ui-gap-4\);/,
    '正文内距 8px 10px 10px（8 = gap-4 − gap-1）',
  )

  const stack = slots.match(/\n\.dock-stack\s*\{([^}]*)\}/)
  assert.ok(stack, '存在槽栈规则')
  assert.match(stack[1]!, /row-gap:\s*var\(--ui-gap-4\);/, '卡与卡间距 10px')
  assert.match(
    stack[1]!,
    /padding:\s*var\(--ui-gap-5\) calc\(var\(--ui-gap-4\) - min\(var\(--dock-sb, 0px\), var\(--ui-gap-4\)\)\) var\(--ui-gap-5\) var\(--ui-gap-4\);/,
    '槽上下留白 16px（组间同档）',
  )
})

test('只看主要内容时只收窗口自己的行头，镜像里的源行和子行仍显示正文', () => {
  const slots = read('src/styles/slots.css')
  const focus = slots.split('\n').filter((line) => line.startsWith(".dock-card[data-card-mode='focus'] .dock-window-editor "))
  assert.doesNotMatch(focus.join('\n'), /\.dock-window-editor \.blk[ :]/, '后代选择器会穿入镜像编辑器')
  const hide = focus.find((line) => line.includes(':not(.blk-embed-body)'))
  assert.ok(hide?.includes('.dock-window-editor > .sec > .blk > :not('), '只收宿主行的行头并保留嵌入身体')
})

test('卡头按钮：热区 28×28、圆角 8px、图标 16px；收起态只留展开箭头并贴右', () => {
  const slots = read('src/styles/slots.css')
  const btn = slots.match(/\.dock-card-btn\s*\{([^}]*)\}/)
  assert.ok(btn, '存在卡头按钮规则')
  assert.match(btn[1]!, /width:\s*28px;/, '热区 28px')
  assert.match(btn[1]!, /height:\s*28px;/, '热区 28px')
  assert.match(btn[1]!, /border-radius:\s*var\(--ui-radius-menu-row\);/, '圆角 8px')
  const shell = read('src/styles/shell.css')
  assert.match(shell, /\.ico\s*\{[\s\S]*?inline-size:\s*var\(--ui-icon-md\);/, '图标默认 md（16px）')
  assert.match(
    slots,
    /\.dock-card-btn\[aria-pressed='true'\][\s\S]*?background:\s*var\(--ui-accent-soft\);[^}]*color:\s*var\(--ui-accent\);/,
    '选中按钮用 accent-soft',
  )
  assert.match(
    slots,
    /\.dock-card\[data-collapsed='1'\] > \.dock-card-head > :is\(\[data-dock-action='solo'\], \[data-dock-action='more'\]\)\s*\{\s*display:\s*none;/,
    '收起态单卡/⋯ 不占位，展开箭头贴右且与展开态最右按钮同线',
  )
})

test('卡头 DOM：把手在标题左缘；只有收起/只看这张/⋯ 三颗按钮；关闭与常驻不在卡头', () => {
  const dock = read('src/ui/dock/dock.ts')
  const build = dock.match(/export function buildDockCard[\s\S]*?\n\}\n/)?.[0] ?? ''
  assert.ok(build, '找到 buildDockCard')
  const order = ['gripMark()', 'title', 'collapseButton()', 'soloButton()', 'moreButton()'].map((s) => build.indexOf(s))
  assert.ok(order.every((i) => i >= 0) && order.every((v, i) => i === 0 || v > order[i - 1]!), '视觉顺序：把手 → 标题 → 收起 → 单卡 → ⋯')
  assert.doesNotMatch(build, /pinButton|data-dock-action="pin"|label:\s*'lucide:x'/, '关闭/常驻不再画在卡头')
  assert.match(dock, /function moreButton\(\): HTMLButtonElement[\s\S]*?btn\.dataset\.dockAction = 'more'/, '⋯ 按钮存在')
  assert.match(dock, /aria-haspopup', 'menu'/, '⋯ 声明 menu 语义')
  assert.match(dock, /lucide:grip-vertical', 'grip-vertical', 'sm'/, '点阵 14px 在标题左缘')
})

test('关闭 X 沉到 ⋯ 菜单底部红字；窗口卡常驻进菜单；菜单可关盘（解散不带走成员）', () => {
  const menus = read('src/app/wiring/dock-menus.ts')
  assert.match(menus, /id:\s*'close',\s*label:\s*t\('ui\.dock\.closeCardMenu'\),\s*icon:\s*'lucide:x',\s*danger:\s*true,\s*group:\s*'dock\/card-close'/, '关闭行在菜单底部、危险色、与上方隔开')
  assert.match(menus, /if \(entry\?\.kind === 'tray'\) deps\.dissolveTray\(side, key\)\s*else deps\.closeCard\(side, key, tab\.id\)/, '关闭卡走 closeCard；盘走解散')
  assert.match(menus, /id:\s*'pin'[\s\S]*?t\('ui\.dock\.(un)?pinCard'\)[\s\S]*?selected:\s*st\.pinned === true/, '窗口卡常驻在菜单里显示当前态')
  const groups = read('src/ui/overlay/group-titles.ts')
  assert.match(groups, /'dock\/card-close':\s*t\('ui\.dock\.closeCardMenu'\)/, '关闭组 id 映射到同一词：浮层只画分隔线')
})

test('四类卡共用外壳：内容区 vcard 同材质，但不塞卡头按钮', () => {
  const view = read('src/styles/view-table.css')
  const vcard = view.match(/\n\.vcard\s*\{([^}]*)\}/)
  assert.ok(vcard, '存在内容卡规则')
  assert.match(vcard[1]!, /background:\s*var\(--ui-surface-raised\);/, '卡底 raised')
  assert.match(vcard[1]!, /border:\s*var\(--ui-sep\) solid var\(--ui-border-subtle\);/, '1px 发丝边')
  assert.match(vcard[1]!, /border-radius:\s*var\(--ui-radius-card\);/, '12px 圆角')
  assert.match(vcard[1]!, /box-shadow:\s*var\(--ui-shadow-low\);/, 'shadow-low')
  assert.match(view, /\.vcards \.vcard:hover,\s*\.vcard:focus-within\s*\{[^}]*border-color:\s*var\(--ui-border\);[^}]*box-shadow:\s*var\(--ui-shadow-mid\);/, '悬停/聚焦升 border + shadow-mid')
  assert.match(view, /\.vcol-cards\s*\{[^}]*gap:\s*var\(--ui-gap-4\);/, '列内卡距 10px')
  assert.match(view, /\.vcards\[data-layout='columns'\]\s*\{[^}]*gap:\s*var\(--ui-gap-5\);/, '组（列）间距 16px')

  const cards = read('src/ui/views/view-cards.ts')
  const blockCard = cards.match(/private blockCard[\s\S]*?\n  \}\n/)?.[0] ?? ''
  const galleryCard = cards.match(/private galleryCard[\s\S]*?\n  \}\n/)?.[0] ?? ''
  assert.ok(blockCard && galleryCard, '找到两种内容卡产地')
  for (const src of [blockCard, galleryCard]) {
    assert.doesNotMatch(src, /vcard-head|dock-card-head|collapseButton|data-dock-action/, '内容卡不硬塞卡头/三颗按钮')
  }
})
