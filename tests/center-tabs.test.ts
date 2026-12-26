/**
 * 中心页签导航的落点判据：钉住页签不换内容，目标另开/切到已有页签。
 *
 * 断言口径：`centerNavPlan` 的四种组合（块/表面 × 钉住/未钉住）、同一视图身份与
 * 同一落点身份（面也是位置，按身份键比）；装配层 `setActiveId` 只按这一个判据分流。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { centerNavPlan, sameCenterPlace, sameCenterView } from '../src/core/views/tabs.ts'

const block = (activeId: string, feed: boolean, pinned: boolean) => ({ kind: 'block' as const, activeId, feed, pinned })

test('未钉住的块页签：导航仍在当前页签里换内容（维持原有语义）', () => {
  assert.equal(centerNavPlan(block('page-a', false, false), { id: 'page-b', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', false, false), { id: 'today', feed: true }), 'current')
})

test('钉住的块页签导航到别的块/页面/日记形态：原页签不动，判 fork 另开或切到已有页签', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-b', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a-child', feed: false }), 'fork')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: false }), 'fork', '日记流 ↔ 单日是两种视图形态')
  assert.equal(centerNavPlan(block('today', false, true), { id: 'today', feed: true }), 'fork')
})

test('钉住的块页签导航到它自己：同块刷新/定位留在原页签，不无谓另开 tab', () => {
  assert.equal(centerNavPlan(block('page-a', false, true), { id: 'page-a', feed: false }), 'current')
  assert.equal(centerNavPlan(block('today', true, true), { id: 'today', feed: true }), 'current')
})

test('面是位置：未钉住的页签从面导航到块仍在当前页签（面进后退栈）；钉住则不换，判 fork', () => {
  assert.equal(centerNavPlan({ kind: 'surface', pinned: false }, { id: 'page-a', feed: false }), 'current')
  assert.equal(centerNavPlan({ kind: 'surface', pinned: true }, { id: 'page-a', feed: false }), 'fork')
})

test('空白页签：没有状态，任何导航目标都原地占这一格（replace）', () => {
  assert.equal(centerNavPlan({ kind: 'blank' }, { id: 'page-a', feed: false }), 'replace')
  assert.equal(centerNavPlan({ kind: 'blank' }, { id: 'today', feed: true }), 'replace')
})

test('同一落点：块按视图身份、面按身份键（面内位置不同仍是同一处）、空白只等于空白', () => {
  assert.equal(sameCenterPlace({ kind: 'block', id: 'a', feed: false }, { kind: 'block', id: 'a', feed: false }), true)
  assert.equal(sameCenterPlace({ kind: 'block', id: 'a', feed: false }, { kind: 'block', id: 'a', feed: true }), false)
  const settings = { kind: 'utility' as const, face: 'settings' as const }
  assert.equal(
    sameCenterPlace(
      { kind: 'surface', ref: settings, state: { kind: 'settings', section: 'theme' } },
      { kind: 'surface', ref: { kind: 'utility', face: 'settings' } },
    ),
    true,
  )
  assert.equal(sameCenterPlace({ kind: 'surface', ref: settings }, { kind: 'surface', ref: { kind: 'utility', face: 'search' } }), false)
  assert.equal(sameCenterPlace({ kind: 'surface', ref: settings }, { kind: 'block', id: 'a', feed: false }), false)
  assert.equal(sameCenterPlace({ kind: 'blank' }, { kind: 'blank' }), true)
  assert.equal(sameCenterPlace({ kind: 'blank' }, { kind: 'surface', ref: settings }), false)
})

test('同一视图身份只看（块 id，日记流形态）：id 相同但 feed 不同不算同一个视图', () => {
  assert.equal(sameCenterView({ id: 'a' }, { id: 'a', feed: false }), true)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a' }), false)
  assert.equal(sameCenterView({ id: 'a', feed: true }, { id: 'a', feed: true }), true)
  assert.equal(sameCenterView({ id: 'a' }, { id: 'b' }), false)
})
