/**
 * 「运行自动化」目标行源：页/标签身份不因命中来路丢失——
 * 名字命中仍是身份组；正文/属性命中的页/标签仍按身份归组，具名普通块也不因名字没命中被正文漏掉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockStore, textRuns, type Block } from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { runTargetRows } from '../src/app/retrieval/run-target-rows.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({
  id,
  content: textRuns(text),
  children: [],
  created: 1,
  modified: 1,
  ...extra,
})

test('运行目标：正文/属性命中的页与标签仍按身份组列出，普通具名块与普通块归正文组', () => {
  const forest: Block[] = [
    b('page-named', '描述', { props: { _aliases: ['项目页'], _lists: ['page'] } }),
    b('page-body', '项目说明', { props: { _aliases: ['说明页'], _lists: ['page'] } }),
    b('tag-body', '项目分类', { props: { _aliases: ['分类'], _lists: ['tag'] } }),
    b('both-body', '项目提示', { props: { _aliases: ['提示词'], _lists: ['page', 'tag'] } }),
    b('ordinary-named', '无关正文', { props: { _aliases: ['项目卡'] } }),
    b('ordinary-body', '项目正文', { props: { _aliases: ['卡片'] } }),
    b('plain', '项目正文'),
  ]
  const kb = new MemoryKb(new BlockStore(forest))
  const rows = runTargetRows({ kb, automationId: 'auto' })('项目')
  const byId = new Map(rows.map((r) => [r.id, r]))

  assert.equal(byId.get('page-named')?.group, 'pick/1-identity', '名字命中的页仍在身份组')
  assert.equal(byId.get('page-body')?.group, 'pick/1-identity', '正文命中的页仍按页身份归组')
  assert.equal(byId.get('tag-body')?.group, 'pick/1-identity', '正文命中的标签仍按标签身份归组')
  assert.equal(byId.get('both-body')?.group, 'pick/1-identity', '兼位页+标签经正文命中仍按身份归组')
  assert.equal(byId.get('ordinary-named')?.group, 'pick/2-named', '带地址普通块的名字命中仍是具名块组')
  assert.equal(byId.get('ordinary-body')?.group, 'pick/3-text', '带地址普通块的正文命中不被名字分组漏掉')
  assert.equal(byId.get('plain')?.group, 'pick/3-text')

  assert.ok(byId.get('page-body')?.hint?.includes('说明页'), `正文片段要报出页名：${byId.get('page-body')?.hint}`)
  assert.ok(byId.get('page-body')?.parts?.some((p) => p.mark === true && p.text === '项目'), '命中词要打标')
  const ids = rows.map((r) => r.id)
  assert.equal(new Set(ids).size, ids.length, '同一目标只出一行')
  assert.ok(ids.indexOf('page-body') < ids.indexOf('ordinary-named'), '身份组排在具名块前')
  assert.ok(ids.indexOf('tag-body') < ids.indexOf('ordinary-body'), '标签身份组排在正文组前')
})
