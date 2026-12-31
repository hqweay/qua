import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  allAiRecipes,
  builtinAiRecipes,
  enabledAiRecipes,
  normalizeAiRecipes,
  rawVariablesIn,
  renderAiRecipePrompt,
  resolveAiRecipe,
  unknownRawVariables,
  validateAiRecipe,
  type AiRecipe,
  type AiRecipeValues,
} from '../src/core/ai/recipe.ts'

const base: AiRecipe = {
  id: 'custom/test',
  name: 'Test',
  system: 'System text.',
  instruction: 'Do the thing.',
  context: { blocks: true, children: false, candidates: false, properties: [] },
  budget: { maxBlocks: 20, maxChildren: 6, maxChars: 80 },
}

function recipe(over: Partial<AiRecipe> = {}): AiRecipe {
  return {
    ...base,
    ...over,
    context: { ...base.context, ...(over.context ?? {}) },
    budget: { ...base.budget, ...(over.budget ?? {}) },
  }
}

test('builtins: one protocol, icon is a scoped preset, context is explicit', () => {
  const list = builtinAiRecipes()
  assert.deepEqual(list.map((r) => r.id), ['builtin/icon', 'builtin/organize', 'builtin/summarize', 'builtin/extract-todos'])
  assert.deepEqual(list.map((r) => r.icon), ['lucide:sparkles', 'lucide:wand-sparkles', 'lucide:file-text', 'lucide:list-checks'])
  assert.deepEqual(list[3]!.allow, ['core.tags/add', 'core.props/set-value'])
  assert.deepEqual(validateAiRecipe(list[3]!), [])
  assert.deepEqual(list[0]!.allow, ['core.block/set-icon'], 'the icon preset is just a narrow scope')
  assert.equal(list[1]!.allow, undefined, 'the generic recipe allows every proposable capability')
  assert.deepEqual(list[0]!.context, { blocks: true, children: true, candidates: false, properties: [] })
  assert.deepEqual(list[1]!.context, { blocks: true, children: true, candidates: true, properties: [] })
  for (const r of list.slice(0, 2)) {
    assert.ok(r.instruction.trim() !== '', 'a recipe must say what to do')
    assert.equal(r.output, undefined, 'steps is the default output')
    assert.deepEqual(r.budget, { maxBlocks: 20, maxChildren: 6, maxChars: 80 })
    assert.deepEqual(validateAiRecipe(r), [])
  }
  // 角色段：内置不写复述式人设；整理那句真增量是约束，住 constraints 不住 system
  assert.equal(list[0]!.system, undefined)
  assert.equal(list[0]!.constraints, undefined)
  assert.equal(list[1]!.system, undefined)
  assert.match(list[1]!.constraints ?? '', /accept or undo/)
  assert.match(list[2]!.constraints ?? '', /will not see the source/)
  // 总结是文本输出：读正文＋子块，不带候选，预算按一本书的摘录量级
  const sum = list[2]!
  assert.equal(sum.output, 'text')
  assert.deepEqual(sum.context, { blocks: true, children: true, candidates: false, properties: [] })
  assert.deepEqual(sum.budget, { maxBlocks: 20, maxChildren: 500, maxChars: 4000 })
  assert.deepEqual(validateAiRecipe(sum), [])
})

test('resolve: id lookup only; the caller owns the default fallback', () => {
  const custom = recipe({ id: 'custom/organize', name: 'Custom' })
  assert.equal(resolveAiRecipe([custom], 'builtin/icon')?.id, 'builtin/icon')
  assert.equal(resolveAiRecipe([custom], 'builtin/organize')?.id, 'builtin/organize')
  assert.equal(resolveAiRecipe([custom], 'custom/organize')?.id, 'custom/organize')
  assert.equal(resolveAiRecipe([custom], 'missing'), null)
})

test('normalize: custom-only, invalid dropped, first duplicate wins, cap 50', () => {
  const valid = recipe({ id: 'custom/a' })
  const duplicate = recipe({ id: 'custom/a', name: 'Duplicate' })
  const builtin = builtinAiRecipes()[0]!
  const invalid = recipe({ id: '' })
  const many = Array.from({ length: 60 }, (_, i) => recipe({ id: `custom/${i}` }))
  const out = normalizeAiRecipes([builtin, valid, duplicate, invalid, ...many])
  assert.equal(out.length, 50)
  assert.equal(out[0]!.id, 'custom/a')
  assert.equal(out[0]!.name, 'Test')
  assert.ok(!out.some((r) => r.id.startsWith('builtin/')))
  assert.equal(new Set(out.map((r) => r.id)).size, 50)
  assert.deepEqual(allAiRecipes([valid]).map((r) => r.id), [
    'builtin/icon',
    'builtin/organize',
    'builtin/summarize',
    'builtin/extract-todos',
    'custom/a',
  ])
})

test('normalize: extra fields are stripped so a recipe cannot carry a model or key', () => {
  const dirty = { ...recipe({ id: 'custom/clean', icon: 'lucide:star' }), model: 'secret-model', apiKey: 'secret-key' }
  const out = normalizeAiRecipes([dirty])
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], recipe({ id: 'custom/clean', icon: 'lucide:star' }), 'a recipe icon is content, not a secret')
})

test('validate: context/instruction/budget/allow/icon shapes', () => {
  assert.deepEqual(validateAiRecipe(recipe()), [])
  assert.deepEqual(
    validateAiRecipe(recipe({ context: { blocks: false, children: false, candidates: false, properties: ['p1'] } })),
    [],
  )

  const badContext = recipe()
  assert.deepEqual(
    validateAiRecipe({ ...badContext, context: { ...badContext.context, blocks: 'yes' } }),
    ['bad-context'],
  )
  assert.deepEqual(validateAiRecipe({ ...recipe(), context: { ...recipe().context, properties: [7] } }), ['bad-property'])

  const badFields = {
    ...recipe(),
    id: '',
    name: '',
    scene: 'x',
    kind: 'x',
    system: 1,
    instruction: 2,
    budget: { maxBlocks: 0, maxChildren: 6, maxChars: 80 },
  }
  const codes = validateAiRecipe(badFields)
  for (const code of ['bad-id', 'bad-name', 'bad-scene', 'bad-kind', 'bad-system', 'bad-user', 'bad-budget']) {
    assert.ok(codes.includes(code), `missing ${code}`)
  }
  for (const budget of [
    { maxBlocks: 20, maxChildren: 0, maxChars: 80 },
    { maxBlocks: 20, maxChildren: 6, maxChars: -1 },
  ]) {
    assert.ok(validateAiRecipe({ ...recipe(), budget }).includes('bad-budget'))
  }
})

test('validate: 能力范围只收窄、闭集、非空、去重；图标可选但必须非空', () => {
  assert.deepEqual(validateAiRecipe(recipe({ allow: ['core.block/set-icon'] })), [])
  assert.ok(validateAiRecipe(recipe({ allow: [] })).includes('bad-allow'))
  assert.ok(validateAiRecipe(recipe({ allow: ['core.tree/move'] })).includes('bad-allow'))
  assert.ok(validateAiRecipe(recipe({ allow: ['core.tags/add', 'core.tags/add'] })).includes('bad-allow'))
  assert.deepEqual(validateAiRecipe(recipe({ icon: 'lucide:star' })), [])
  assert.ok(validateAiRecipe(recipe({ icon: '' })).includes('bad-icon'))
  assert.ok(validateAiRecipe(recipe({ icon: 7 as unknown as string })).includes('bad-icon'))
})

const values: AiRecipeValues = {
  blocks: [
    { id: 'b1', text: 'Alpha', children: ['c1', 'c2'] },
    { id: 'b2', text: 'Beta', children: ['c3'] },
  ],
  candidates: { tags: ['t1'] },
  properties: { score: 3 },
}

test('render: user payload is composed from instruction + selected reads', () => {
  const r = recipe({
    instruction: 'Do it.',
    context: { blocks: true, children: false, candidates: true, properties: ['score'] },
  })
  const out = renderAiRecipePrompt(r, values)
  assert.deepEqual(JSON.parse(out.user), {
    instruction: 'Do it.',
    blocks: [
      { id: 'b1', text: 'Alpha' },
      { id: 'b2', text: 'Beta' },
    ],
      candidates: { tags: ['t1'] },
    properties: { score: 3 },
  })
  assert.ok(out.system.startsWith('# Role\nSystem text.\n\n# Output contract\n'))
  assert.match(out.system, /core\.tags\/add/)
})

test('render: unselected reads are omitted; children add indented lines; budget caps', () => {
  const r = recipe({
    context: { blocks: true, children: true, candidates: false, properties: [] },
    budget: { maxBlocks: 1, maxChildren: 1, maxChars: 3 },
  })
  const out = JSON.parse(renderAiRecipePrompt(r, values).user)
  assert.deepEqual(out, {
    instruction: 'Do the thing.',
    blocks: [{ id: 'b1', text: 'Alp\n  c1' }],
  })

  const idsOnly = recipe({ context: { blocks: false, children: true, candidates: false, properties: [] } })
  assert.deepEqual(JSON.parse(renderAiRecipePrompt(idsOnly, values).user), {
    instruction: 'Do the thing.',
    blocks: [{ id: 'b1' }, { id: 'b2' }],
  })
})

test('output: text envelope carries no step forms; bad output is rejected; normalize keeps it', () => {
  const text = recipe({ output: 'text' })
  const out = renderAiRecipePrompt(text, { blocks: [] })
  assert.match(out.system, /summary text only/)
  assert.doesNotMatch(out.system, /"steps"/)
  assert.doesNotMatch(out.system, /core\.tags\/add/)
  assert.deepEqual(validateAiRecipe(text), [])
  assert.ok(validateAiRecipe(recipe({ output: 'bogus' as never })).includes('bad-output'))
  assert.equal(normalizeAiRecipes([text])[0]!.output, 'text')
  assert.equal(normalizeAiRecipes([recipe({ id: 'custom/plain' })])[0]!.output, undefined, 'absent stays absent (steps)')
})

test('enabled: undefined means every builtin (derived, not a literal list); stored list wins both ways', () => {
  const custom = recipe({ id: 'custom/a' })
  assert.deepEqual(enabledAiRecipes([custom], undefined).map((r) => r.id), [
    'builtin/icon',
    'builtin/organize',
    'builtin/summarize',
    'builtin/extract-todos',
  ])
  assert.deepEqual(
    enabledAiRecipes([custom], ['builtin/summarize', 'custom/a']).map((r) => r.id),
    ['builtin/summarize', 'custom/a'],
    'a builtin can be switched off and a custom one on, by the same list',
  )
  assert.deepEqual(enabledAiRecipes([custom], []).map((r) => r.id), [], 'empty list hides the whole AI group')
})

test('render: sections assemble role → constraints → contract; absent sections are omitted', () => {
  const both = renderAiRecipePrompt(
    recipe({ system: 'Be terse.', constraints: 'Never mention X.' }),
    { blocks: [] },
  ).system
  const iRole = both.indexOf('# Role')
  const iCons = both.indexOf('# Constraints')
  const iContract = both.indexOf('# Output contract')
  assert.ok(iRole >= 0 && iRole < iCons && iCons < iContract, `section order wrong:\n${both}`)
  const bare = renderAiRecipePrompt(recipe({ system: undefined, constraints: undefined }), { blocks: [] }).system
  assert.ok(bare.startsWith('# Output contract\n'), `no role/constraints ⇒ contract only:\n${bare}`)
  assert.deepEqual(validateAiRecipe(recipe({ system: undefined })), [])
  assert.ok(validateAiRecipe(recipe({ constraints: 7 as unknown as string })).includes('bad-constraints'))
  assert.ok(validateAiRecipe(recipe({ system: 7 as unknown as string })).includes('bad-system'))
  const kept = normalizeAiRecipes([recipe({ id: 'custom/c', constraints: 'Keep Y.' })])
  assert.equal(kept[0]!.constraints, 'Keep Y.')
})

test('render: envelope forms follow the recipe scope', () => {
  const iconOnly = recipe({ allow: ['core.block/set-icon'] })
  const out = renderAiRecipePrompt(iconOnly, { blocks: [] })
  assert.match(out.system, /core\.block\/set-icon/)
  assert.doesNotMatch(out.system, /core\.tags\/add/)
  assert.doesNotMatch(out.system, /Only remove a tag/)
  assert.match(renderAiRecipePrompt(recipe(), { blocks: [] }).system, /core\.tags\/remove/)
})

test('raw: full system and user template, closed variables, budget applies to the outline', () => {
  const raw = recipe({
    id: 'custom/raw',
    output: 'text',
    raw: true,
    system: 'You are terse.',
    constraints: 'ignored in raw mode',
    instruction: 'Blocks:\n{{blocks}}\nCandidates:\n{{candidates}}\nProps:\n{{properties}}',
    context: { blocks: true, children: true, candidates: true, properties: ['p1'] },
    budget: { maxBlocks: 1, maxChildren: 1, maxChars: 5 },
  })
  assert.deepEqual(validateAiRecipe(raw), [])
  const out = renderAiRecipePrompt(raw, {
    blocks: [
      { id: 'b1', text: 'abcdefg', children: ['child-one', 'child-two'] },
      { id: 'b2', text: 'second' },
    ],
    candidates: { tags: [{ id: 't1', name: 'tag' }] },
    properties: { p1: 42 },
  })
  assert.equal(out.system, 'You are terse.', 'raw system is used as written; constraints are not appended')
  assert.doesNotMatch(out.system + out.user, /ignored in raw mode/)
  assert.match(out.user, /Blocks:\n- abcde\n  - child\n/)
  assert.doesNotMatch(out.user, /child-two/, 'maxChildren applies to the outline')
  assert.doesNotMatch(out.user, /second/, 'maxBlocks applies to the outline')
  assert.match(out.user, /"tags"/)
  assert.match(out.user, /"p1": 42/)
  assert.doesNotMatch(out.user, /\{\{/, 'all variables are substituted')
})

test('raw: unknown variables, empty template, and steps output are rejected', () => {
  const raw = recipe({ id: 'custom/raw2', output: 'text', raw: true, instruction: '{{blocks}}' })
  assert.deepEqual(validateAiRecipe(raw), [])
  assert.deepEqual(validateAiRecipe({ ...raw, instruction: '{{nope}}' }), ['bad-placeholder'])
  assert.deepEqual(validateAiRecipe({ ...raw, instruction: '' }), ['bad-user'])
  assert.deepEqual(validateAiRecipe({ ...raw, output: 'steps' }), ['bad-raw'])
  assert.deepEqual(validateAiRecipe({ ...raw, raw: 'yes' as unknown as boolean }), ['bad-raw'])
  assert.deepEqual(rawVariablesIn('{{ blocks }} {{Blocks}} {{nope}}'), ['blocks', 'nope'], 'variable names are case-insensitive')
  assert.deepEqual(unknownRawVariables('{{ blocks }} {{nope}}'), ['nope'])
  assert.deepEqual(unknownRawVariables('{{prop:x}}'), ['prop:x'], 'unsupported shapes are caught too')
  assert.throws(() => renderAiRecipePrompt({ ...raw, instruction: '{{nope}}' }, { blocks: [] }), /unknown variable/)
  assert.throws(() => renderAiRecipePrompt({ ...raw, instruction: '{{prop:x}}' }, { blocks: [] }), /unknown variable/)
  assert.throws(() => renderAiRecipePrompt({ ...raw, output: 'steps' }, { blocks: [] }), /text-only/)
})

test('normalize: raw survives only as a text recipe and carries no command scope', () => {
  const raw = recipe({
    id: 'custom/raw3',
    output: 'text',
    raw: true,
    instruction: '{{blocks}}',
    allow: ['core.block/set-icon'],
  })
  const bad = { ...raw, id: 'custom/bad', output: 'steps' as const }
  const out = normalizeAiRecipes([raw, bad])
  assert.deepEqual(out.map((r) => r.id), ['custom/raw3'])
  assert.equal(out[0]!.raw, true)
  assert.equal(out[0]!.output, 'text')
  assert.equal(out[0]!.allow, undefined, 'raw mode has no command scope')
})
