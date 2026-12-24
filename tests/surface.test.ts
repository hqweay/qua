/**
 * 中心表面目录与 tab 去重的纯判据：
 * · 表面目录唯一一份（工具面目录空集也是闭集——守卫拒绝一切 id）；
 * · 派生/工具 tab 按 kind 去重（同一张面全局一张）；
 * · 中心接得住的派生卡 ⊆ 派生卡目录（子集关系钉死，加卡漏接守卫先红）；
 * · 表面 tab 的固定名取自目录（字典 id，UI 调 t() 取字）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDerivedCardId } from '../src/core/views/dock.ts'
import {
  CENTER_DERIVED_CARDS,
  SETTINGS_SECTIONS,
  UTILITY_FACES,
  centerDerivedOpenable,
  isSettingsSection,
  isUtilityFaceId,
  surfaceRefKey,
  surfaceTitleOf,
  validSurfaceRef,
} from '../src/core/views/surface.ts'

test('中心接得住的派生卡是派生卡目录的子集（目录唯一一份，子清单不另立门户）', () => {
  for (const id of CENTER_DERIVED_CARDS) {
    assert.ok(isDerivedCardId(id), `${id} 必须在派生卡目录里`)
  }
})

test('中心派生卡守卫：接得住的放行，槽绑定的持久卡与未知 id 拒绝', () => {
  assert.equal(centerDerivedOpenable('trash'), true, '回收站的身体是纯派生 DOM ⇒ 中心接得住')
  assert.equal(centerDerivedOpenable('calendar'), true, '系统日历的身体是纯派生 DOM ⇒ 中心接得住')
  // 属性检视卡已退场（属性贴在块上：行下管理档／抽屉），目录里不再有它——
  // 拿一个不存在的 id 当「拒绝」的样本只会重复 `'nope'`，所以这里只留真正槽绑定的那一张。
  assert.equal(centerDerivedOpenable('mount'), false, '挂载区卡是每槽一台的编辑器')
  assert.equal(centerDerivedOpenable('nope'), false)
})

test('工具面目录是闭集：搜索／设置／助手三行；清单外的 id 一律不认', () => {
  assert.deepEqual(UTILITY_FACES.map((d) => d.id), ['search', 'settings', 'assistant'])
  // 槽卡身是逐面声明的：只有搜索能钉进槽（设置是「一次性的动作面」，助手住右槽共享面板/中心 tab 的同一会话挂载）
  assert.deepEqual(UTILITY_FACES.filter((d) => d.slot === true).map((d) => d.id), ['search'])
  assert.equal(isUtilityFaceId('search'), true)
  assert.equal(isUtilityFaceId('settings'), true)
  assert.equal(isUtilityFaceId('assistant'), true)
  // 同步不再是一张工具面：配置住设置·连接页，运行状态住顶栏
  assert.equal(isUtilityFaceId('sync'), false)
  assert.equal(isUtilityFaceId('widgets'), false)
  assert.equal(isUtilityFaceId(42), false)
})

test('表面守卫返回规范形态：派生＝card、工具＝face；不过与坏形状给 null', () => {
  assert.deepEqual(validSurfaceRef({ kind: 'derived', id: 'trash' }), { kind: 'derived', card: 'trash' })
  assert.deepEqual(validSurfaceRef({ kind: 'derived', id: 'calendar' }), { kind: 'derived', card: 'calendar' })
  assert.deepEqual(validSurfaceRef({ kind: 'utility', id: 'search' }), { kind: 'utility', face: 'search' })
  assert.equal(validSurfaceRef({ kind: 'utility', id: 'widgets' }), null, '目录外的工具面不放行')
  assert.equal(validSurfaceRef({ kind: 'widget', id: 'x' }), null)
  assert.equal(validSurfaceRef(null), null)
  assert.equal(validSurfaceRef({ kind: 'derived' }), null, '缺 id 不放行')
})

test('派生/工具按 kind 去重：同 kind 同 id 是同一张，kind 不同不互撞', () => {
  assert.equal(surfaceRefKey({ kind: 'derived', card: 'trash' }), 'derived:trash')
  assert.equal(surfaceRefKey({ kind: 'utility', face: 'search' }), 'utility:search')
  const a = surfaceRefKey({ kind: 'derived', card: 'trash' })
  const b = surfaceRefKey({ kind: 'derived', card: 'calendar' })
  assert.notEqual(a, b, '不同卡是不同张')
})

test('表面 tab 的固定名取自目录（字典 id）；不在目录里的给 null', () => {
  assert.equal(surfaceTitleOf({ kind: 'derived', card: 'trash' }), 'ui.dock.trash')
  assert.equal(surfaceTitleOf({ kind: 'derived', card: 'calendar' }), 'ui.cal.title')
  assert.equal(surfaceTitleOf({ kind: 'utility', face: 'search' }), 'ui.surface.search')
  assert.equal(surfaceTitleOf({ kind: 'utility', face: 'assistant' }), 'cmd.ai.assistant')
  assert.equal(surfaceTitleOf({ kind: 'utility', face: 'widgets' }), null, '目录外 ⇒ 没有名字可取')
})

test('设置页是闭集：八页放行（界面/日历/代码片段/快捷键/同步/AI/机器接口/关于），别的值在守卫处挡下', () => {
  for (const s of SETTINGS_SECTIONS) assert.equal(isSettingsSection(s), true)
  assert.equal(SETTINGS_SECTIONS.length, 8)
  assert.equal(isSettingsSection('calendar'), true)
  assert.equal(isSettingsSection('snippets'), true)
  assert.equal(isSettingsSection('api'), true)
  assert.equal(isSettingsSection('nope'), false)
  assert.equal(isSettingsSection(42), false)
  assert.equal(isSettingsSection(null), false)
})
