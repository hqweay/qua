/**
 * 卡片页与右侧按钮（2026-12-24 拍板 6 项）的文案 / 资料库卡名 / 菜单入口契约。
 * 几何与按钮规范在 dock-card-surface-contract.test.ts；这里钉身份与文案。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { groupTitle } from '../src/ui/overlay/group-titles.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('资料库卡：卡头标题就是当前库名，不再叠固定「资料库」主标签或同名副标题', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')
  // 入口名说的是动作：「资料库」这个名字归文档区（`ui.lib.title`），两个入口不能同名
  assert.match(zh, /'ui\.library\.title':\s*'切换库'/, '中文入口名是「切换库」')
  assert.match(en, /'ui\.library\.title':\s*'Switch library'/, '英文入口名')

  const lib = read('src/ui/cards/library-card.ts')
  assert.doesNotMatch(lib, /subtitle:/, '建卡时不挂副标题槽：不同时显示「资料库 + 库名」')
  assert.match(
    lib,
    /private setTitle\(current: LibraryEntry \| null\): void \{\s*setDockCardTitle\(this\.el, current\?\.name \?\? this\.deps\.title\)\s*\}/,
    '卡头标题取当前库名（无当前库才退回通用卡名）',
  )
  assert.match(lib, /this\.setTitle\(current\)/, '拿到当前库后刷新卡头标题')
  assert.doesNotMatch(lib, /setSubtitle/, '不再走副标题路径')
  // 切换列表保留：新建库 / 加入已有库
  assert.match(lib, /t\('ui\.library\.new'\)/, '保留「新建库…」')
  assert.match(lib, /t\('ui\.library\.addExisting'\)/, '保留「加入已有库…」')
})

test('卡头 ⋯ 与底部关闭：可见文案全部走 t()，中英文都在词典里', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-1.ts')
  for (const [file, label] of [
    [zh, 'zh'],
    [en, 'en'],
  ] as const) {
    assert.match(file, /'ui\.dock\.closeCardMenu':\s*'[^']+'/, `${label}: 关闭菜单行短标签`)
    assert.match(file, /'ui\.dock\.moreActions':\s*'[^']+'/, `${label}: ⋯ 按钮无障碍名`)
  }
  assert.match(zh, /'ui\.dock\.closeCardMenu':\s*'关闭卡片'/, '关闭菜单行中文短标签')

  const dock = read('src/ui/dock/dock.ts')
  assert.match(dock, /btn\.dataset\.tip = t\('ui\.dock\.moreActions'\)/, '⋯ 走词典')
  assert.match(dock, /renderIcon\(btn, 'lucide:ellipsis', 'ellipsis'\)/, '⋯ 图标走统一图标档')
  assert.doesNotMatch(dock, /data-dock-action="close"|data-dock-action = 'close'/, '卡头不再有常驻关闭 X')
  assert.doesNotMatch(dock, /data-dock-action="pin"|data-dock-action = 'pin'/, '窗口卡头不再有常驻 pin')
})

test('卡片菜单：底部关闭组给出无标题分隔线；常驻/关闭由卡状态现算', () => {
  assert.equal(groupTitle('dock/card-close'), '关闭卡片', '关闭组与行标签同词 => 浮层画分隔线而非重复组名')
  const menus = read('src/app/wiring/dock-menus.ts')
  assert.match(menus, /id:\s*'close',[\s\S]*?danger:\s*true,[\s\S]*?group:\s*'dock\/card-close'/, '关闭行带危险色与分组')
  assert.match(menus, /id:\s*'pin',[\s\S]*?selected:\s*st\.pinned === true/, '窗口卡常驻状态在菜单行可见')
  assert.match(menus, /case 'close':[\s\S]*?deps\.dissolveTray\(side, key\)[\s\S]*?deps\.closeCard\(side, key, tab\.id\)/, '关闭动作走既有删除入口')
})
