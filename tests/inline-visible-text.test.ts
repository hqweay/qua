import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assetRunVisibleText,
  inlineVisibleTextOf,
  mkBlock,
  resolveRef,
  refRunVisibleText,
  type Block,
  type Content,
} from '../src/core/index.ts'
import type { AssetView } from '../src/core/infra/assets.ts'
import { setLocale } from '../src/core/infra/msg.ts'

const lookup = (blocks: readonly Block[]) => (id: string) => blocks.find((b) => b.id === id)

test('可见文本：正文、外链文字与公式源按出现顺序拼接', () => {
  const content: Content = [
    { t: 'text', v: '先看 ' },
    { id: 'l1', t: 'link', v: '在线演示', url: 'https://example.com' },
    { t: 'text', v: ' 和 ' },
    { id: 'm1', t: 'math', tex: 'x^2' },
  ]
  assert.equal(inlineVisibleTextOf(content, () => undefined), '先看 在线演示 和 x^2')
})

test('可见文本：页引用带 [[ ]]；显式别名不带括号；标签带 #；实例只留名字', () => {
  const page = mkBlock('说明', { props: { _aliases: ['设计页'] } })
  const tag = mkBlock('工作', { props: { _lists: ['tag'] } })
  const obj = mkBlock('任务一', { props: { _aliases: ['任务一'], _tags: [tag.id] } })
  const blocks = [page, tag, obj]
  const find = lookup(blocks)
  const content: Content = [
    { id: 'r1', t: 'ref', to: page.id },
    { id: 'r2', t: 'ref', to: page.id, anchor: '别名' },
    { id: 'r3', t: 'ref', to: tag.id, flavor: 'tag' },
    { id: 'r4', t: 'ref', to: obj.id, flavor: 'obj' },
  ]
  assert.equal(inlineVisibleTextOf(content, find), '[[设计页]]别名#工作任务一')
  const pageRef = content[0] as Extract<Content[number], { t: 'ref' }>
  assert.equal(refRunVisibleText(pageRef, resolveRef(find, pageRef)), '[[设计页]]')
})

test('可见文本：悬空引用退回快照（无 anchor 带括号，有 anchor 只留显示名）', () => {
  const find = () => undefined
  const content: Content = [
    { id: 'r1', t: 'ref', to: 'gone', label: '旧名' },
    { id: 'r2', t: 'ref', to: 'gone', label: '旧名', anchor: '小名' },
  ]
  assert.equal(inlineVisibleTextOf(content, find), '[[旧名]]小名')
})

test('可见文本：文件 chip 用文件名与状态后缀；就位图片不占字；公式源参与', () => {
  setLocale('zh')
  const image: AssetView = { state: 'ready', mime: 'image/png', url: 'blob:x' }
  const file: AssetView = { state: 'ready', mime: 'application/pdf' }
  const missing: AssetView = { state: 'missing', mime: 'application/pdf' }
  const content: Content = [
    { id: 'a1', t: 'asset', asset: 'h1', label: '图一' },
    { id: 'a2', t: 'asset', asset: 'h2', label: '资料.pdf' },
    { id: 'a3', t: 'asset', asset: 'h3', label: '旧.pdf' },
  ]
  const views: Record<string, AssetView> = { h1: image, h2: file, h3: missing }
  const text = inlineVisibleTextOf(content, () => undefined, (hash) => views[hash])
  assert.equal(text, '资料.pdf旧.pdf（缺失）')
  assert.equal(assetRunVisibleText({ label: 'x' }, { state: 'pending' }), 'x（同步中）')
  assert.equal(assetRunVisibleText({ label: 'x' }, { state: 'unavailable' }), 'x（库不可用）')
  assert.equal(assetRunVisibleText({ label: 'x' }, image), '')
})
