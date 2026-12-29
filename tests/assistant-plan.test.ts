import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantPlanMarkdown, continuePlanDraft } from '../src/ui/overlay/assistant-plan.ts'
import type { AiPlan } from '../src/core/ai/plan.ts'
import { parseMarkdown } from '../src/core/markdown/parse.ts'
import { blocksOfParsed } from '../src/core/markdown/build.ts'
import { plainText } from '../src/core/model/runs.ts'
import { checklistCheckedOf, isChecklistBlock } from '../src/core/props/props.ts'

test('继续计划只准备未完成的草稿，已完成步骤不应再次执行', () => {
  const draft = continuePlanDraft({ steps: [
    { step: '已整理记录', status: 'completed' },
    { step: '核对出处', status: 'in_progress' },
    { step: '补上日期', status: 'pending' },
  ] })
  assert.doesNotMatch(draft, /已整理记录/)
  assert.match(draft, /核对出处[\s\S]*补上日期/)
  assert.equal(continuePlanDraft({ steps: [{ step: '已完成', status: 'completed' }] }), '')
})

test('计划序列化后由标准 Markdown 构造真实可编辑勾选块并往返保留原文', () => {
  const plan: AiPlan = {
    steps: [
      { step: '普通文本与 snake_case', status: 'completed' },
      { step: '**字面强调** _下划线_ [链接](javascript:alert(1))', status: 'in_progress' },
      { step: '第一行\n- [x] 伪造的另一项\n第三行', status: 'pending' },
      { step: '反引号 `单个` 和 ``双个``', status: 'pending' },
      { step: '- [ ] ](evil) ```  hostile delimiters', status: 'pending' },
    ],
  }
  const markdown = assistantPlanMarkdown(plan)
  const parsed = parseMarkdown(markdown)
  const blocks = blocksOfParsed(parsed.blocks, { find: () => undefined })

  assert.equal(parsed.blocks.length, plan.steps.length)
  assert.deepEqual(parsed.blocks.map(block => block.checklist), [true, false, false, false, false])
  assert.deepEqual(blocks.map(block => [isChecklistBlock(block), checklistCheckedOf(block)]), [
    [true, true], [true, false], [true, false], [true, false], [true, false],
  ])
  assert.deepEqual(blocks.map(block => plainText(block.content)), plan.steps.map(
    step => step.step.replace(/[\r\n\u2028\u2029]+/g, ' '),
  ))
  assert.ok(parsed.blocks[1]!.inline.every(inline => inline.t === 'text'), 'plan markup stays ordinary editable text')
  assert.match(markdown, /\[x\] 普通文本/)
  assert.doesNotMatch(markdown, /`{1,3}普通文本/, 'ordinary text is not wrapped in code spans')
})

test('stopped plan keeps only provider-reported completion checked', () => {
  const stopped: AiPlan = {
    steps: [
      { step: '已完成的调查', status: 'completed' },
      { step: '停止时仍在进行的工作', status: 'in_progress' },
      { step: '尚未开始的修复', status: 'pending' },
    ],
  }
  const parsed = parseMarkdown(assistantPlanMarkdown(stopped))
  assert.deepEqual(parsed.blocks.map(block => block.checklist), [true, false, false])
})
