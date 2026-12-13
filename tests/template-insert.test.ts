/**
 * 模板体：Markdown 建树 + 三支落点 + `{{cursor}}`。
 *
 * 这里钉的是「一段渲染好的 Markdown 长成哪几块、落到光标处的哪一支、光标停哪」——
 * 解析与建树复用粘贴那台编译器（`parseMarkdown`/`blocksOfParsed`），本文件只验模板自己的
 * 落点判据与记号剥离；端到端步骤链在 `automation.test.ts`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, type Block } from '../src/core/model/model.ts'
import { plainText } from '../src/core/model/runs.ts'
import { styleOf } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import {
  buildTemplateBody,
  writeTemplateInsert,
  templatePlanOf,
  type TemplateTxHost,
} from '../src/core/automation/template-insert.ts'

const NOW = new Date(2026, 11, 13, 9, 5, 7).getTime()
const deps = { find: () => undefined }

function shape(blocks: readonly Block[], depth = 0): string[] {
  return blocks.flatMap((b) => [
    `${'  '.repeat(depth)}${plainText(b.content) || (b.props?._code !== undefined ? '（代码）' : '（空）')}`,
    ...shape(b.children, depth + 1),
  ])
}

test('Markdown 嵌套列表建树；列表项本身是一块', () => {
  const body = buildTemplateBody('- 站会\n  - 议题一\n  - 议题二\n- 收尾', NOW, { deps })
  assert.deepEqual(shape(body.roots), ['站会', '  议题一', '  议题二', '收尾'])
  assert.equal(body.cursor, null, '没有 {{cursor}} ⇒ 不额外指定落点')
})

test('模板体里的 ==高亮== 落成背景黄（与粘贴同一台编译器）', () => {
  const body = buildTemplateBody('前 ==重点== 后', NOW, { deps })
  const hit = body.roots[0]!.content.find((r) => r.t === 'text' && r.v === '重点')
  assert.ok(hit && hit.t === 'text')
  assert.equal(hit.marks?.bg, 'yellow')
})

test('围栏落成代码块（身体进 _code）；标题行是它的名字', () => {
  const body = buildTemplateBody('```ts\nconst a = 1\n```', NOW, { deps })
  assert.equal(body.roots.length, 1)
  const code = body.roots[0]!
  assert.equal(code.props?._code, 'const a = 1')
  assert.equal(styleOf(code), 'ul', '代码块行不属于正文样式')
})

test('{{cursor}} 定位后从正文里抹掉；记号零宽，两侧空格原样保留', () => {
  const marker = 'CURSOR-MARK'
  const body = buildTemplateBody(`- 站会\n- ${marker} 待补`, NOW, { deps, cursorMarker: marker })
  const item = body.roots[1]!
  assert.equal(plainText(item.content), ' 待补')
  assert.deepEqual(body.cursor, { blockId: item.id, offset: 0 })
})

test('空格写在 {{cursor}} 前保留、光标落在空格之后', () => {
  const marker = 'CURSOR-MARK'
  const body = buildTemplateBody(`你好 ${marker}世界`, NOW, { deps, cursorMarker: marker })
  assert.equal(plainText(body.roots[0]!.content), '你好 世界')
  assert.deepEqual(body.cursor, { blockId: body.roots[0]!.id, offset: 3 })
})

test('模板裸行末尾空格经字面保真进块（不需要 {{cursor}} 锚定）', () => {
  const body = buildTemplateBody('08:00 ', NOW, { deps })
  assert.equal(plainText(body.roots[0]!.content), '08:00 ')
})

test('段根：页/天这类身份容器整片落成首个子块（不并进它的描述行）', () => {
  const page = mkBlock('页名', { props: { _lists: ['page'] } })
  const blankPage = mkBlock('', { props: { _lists: ['page'] } })
  const { kb } = fixture([page, blankPage])
  const body = buildTemplateBody('## 议程\n- A', NOW, { deps })
  assert.equal(templatePlanOf(page, true, body.roots), 'child')
  assert.equal(templatePlanOf(blankPage, true, body.roots), 'child', '空描述的页也不接管')
  write(kb, page.id, 0, 0, body)
  const after = kb.roots()[0]!
  assert.equal(plainText(after.content), '页名', '页的描述行不动')
  assert.deepEqual(shape(after.children), ['议程', '  A'])
  assert.equal(styleOf(after.children[0]!), 'h', 'Markdown 标题带了行样式')
})

test('内容根（focus 的普通块）上，单块模板仍并入那一行；多块才落子块', () => {
  const focused = mkBlock('前X后')
  const { kb } = fixture([focused])
  const inline = buildTemplateBody('今日', NOW, { deps })
  assert.equal(templatePlanOf(focused, true, inline.roots), 'merge')
  write(kb, focused.id, 1, 2, inline)
  assert.equal(plainText(kb.get(focused.id)!.content), '前今日后')
  const blocks = buildTemplateBody('一\n\n二', NOW, { deps })
  assert.equal(templatePlanOf(kb.get(focused.id)!, true, blocks.roots), 'child')
})

test('空占位：接管这一行（类型/正文/子块都随首块）', () => {
  const parent = mkBlock('父')
  const blank = mkBlock('')
  parent.children = [blank]
  const { kb } = fixture([parent])
  const body = buildTemplateBody('```js\nx()\n```\n尾巴', NOW, { deps })
  assert.equal(templatePlanOf(blank, false, body.roots), 'takeover')
  write(kb, blank.id, 0, 0, body)
  const row = kb.get(blank.id)!
  assert.equal(row.props?._code, 'x()', '首块的身体接管了空行')
  assert.equal(kb.get(parent.id)!.children.length, 2, '余下块成为下一兄弟')
})

test('单块正文：并入光标行、保留其后的文字、带上它的行样式', () => {
  const parent = mkBlock('父')
  const target = mkBlock('前X后')
  parent.children = [target]
  const { kb } = fixture([parent])
  const body = buildTemplateBody('## 今日', NOW, { deps })
  assert.equal(templatePlanOf(target, false, body.roots), 'merge')
  write(kb, target.id, 1, 2, body)
  assert.equal(plainText(kb.get(target.id)!.content), '前今日后')
  assert.equal(styleOf(kb.get(target.id)!), 'h')
})

test('并入时 {{cursor}} 的偏移换算到目标行上', () => {
  const parent = mkBlock('父')
  const target = mkBlock('前 后')
  parent.children = [target]
  const { kb } = fixture([parent])
  const marker = 'C-MARK'
  const body = buildTemplateBody(`${marker}会议`, NOW, { deps, cursorMarker: marker })
  const r = write(kb, target.id, 1, 2, body)
  assert.equal(plainText(kb.get(target.id)!.content), '前会议后')
  assert.deepEqual(r.landing, { blockId: target.id, from: 1, to: 1 })
})

test('首块带身体：不并入，整片插到光标行之后', () => {
  const parent = mkBlock('父')
  const target = mkBlock('有字')
  parent.children = [target]
  const { kb } = fixture([parent])
  const body = buildTemplateBody('```\ncode\n```', NOW, { deps })
  assert.equal(templatePlanOf(target, false, body.roots), 'after')
  write(kb, target.id, 0, 0, body)
  assert.equal(plainText(kb.get(target.id)!.content), '有字', '目标行一个字没动')
  assert.equal(parent.children.length, 2)
  assert.equal(parent.children[1]!.props?._code, 'code')
})

test('{{cursor}} 落进代码身体：不进产物、也不当落点', () => {
  const marker = 'CUR-MARK'
  const body = buildTemplateBody(`\`\`\`ts\nconst a = 1 // ${marker}\n\`\`\``, NOW, { deps, cursorMarker: marker })
  const code = body.roots[0]!
  assert.equal(String(code.props?._code).includes(marker), false)
  assert.equal(body.cursor, null, '身体槽不是可打字位置')
})

test('((id)) 引用由 deps.find 解析；找不到时原样保留', () => {
  const target = mkBlock('被引用')
  const body = buildTemplateBody(`见 ((${target.id}))`, NOW, {
    deps: { find: (id) => (id === target.id ? target : undefined) },
  })
  const first = body.roots[0]!
  assert.equal(first.content.some((r) => r.t === 'ref' && r.to === target.id), true)
  const miss = buildTemplateBody('见 ((nope))', NOW, { deps })
  assert.equal(plainText(miss.roots[0]!.content), '见 ((nope))')
})

test('文档呈现：段落落 p（与粘贴同一条 paragraphStyle）', () => {
  const outline = buildTemplateBody('一段话', NOW, { deps })
  assert.equal(styleOf(outline.roots[0]!), 'ul', '大纲里段落是缺省块')
  const document = buildTemplateBody('一段话', NOW, { deps, document: true })
  assert.equal(styleOf(document.roots[0]!), 'p', '文档里段落保 p')
})

test('没有 {{cursor}} 时落末块末尾（先序最后一块）', () => {
  const parent = mkBlock('父')
  const target = mkBlock('甲')
  parent.children = [target]
  const { kb } = fixture([parent])
  const body = buildTemplateBody('- 一\n  - 二', NOW, { deps })
  const r = write(kb, target.id, 0, 1, body)
  const nested = parent.children[1]!.children[0]!
  assert.deepEqual(r.landing, { blockId: nested.id, from: 1, to: 1 })
})

function write(kb: MemoryKb, targetId: string, from: number, to: number, body: ReturnType<typeof buildTemplateBody>) {
  let out: ReturnType<typeof writeTemplateInsert> | null = null
  kb.tx((tx) => {
    const host: TemplateTxHost = {
      get: (id) => kb.get(id),
      roots: () => kb.roots(),
      pathOf: (id) => kb.pathOf(id),
      patch: (id, fn) => tx.patch(id, fn),
      insert: (b, parentId, index) => tx.insert(b, parentId, index),
    }
    out = writeTemplateInsert(host, targetId, from, to, body, NOW)
  })
  return out!
}

function fixture(blocks: Block[]): { kb: MemoryKb } {
  const store = new BlockStore(blocks)
  return { kb: new MemoryKb(store) }
}
