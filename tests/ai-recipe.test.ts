import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_RECIPE_PLACEHOLDERS,
  allAiRecipes,
  builtinAiRecipes,
  normalizeAiRecipes,
  renderAiRecipePrompt,
  resolveAiRecipe,
  validateAiRecipe,
  type AiRecipe,
  type AiRecipeValues,
} from '../src/core/ai/recipe.ts'

const base: AiRecipe = {
  id: 'custom/test',
  name: 'Test',
  scene: 'organize',
  kind: 'steps',
  system: 'System text.',
  user: '{{blocks}}',
  context: { blocks: true, children: false, tags: false, candidates: false, properties: [] },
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

test('builtins: stable ids, scene/kind, exact user templates, budget and context', () => {
  const list = builtinAiRecipes()
  assert.deepEqual(list.map((r) => r.id), ['builtin/icon', 'builtin/organize'])
  assert.deepEqual(
    list.map((r) => [r.scene, r.kind]),
    [
      ['icon', 'icon'],
      ['organize', 'steps'],
    ],
  )
  assert.equal(list[0]!.user, '{{blocks}}')
  assert.equal(list[1]!.user, '{"blocks":{{blocks}},"tags":{{tags}},"candidates":{{candidates}}}')
  assert.deepEqual(list[0]!.context, { blocks: true, children: true, tags: false, candidates: false, properties: [] })
  assert.deepEqual(list[1]!.context, { blocks: true, children: true, tags: true, candidates: true, properties: [] })
  for (const r of list) {
    assert.deepEqual(r.budget, { maxBlocks: 20, maxChildren: 6, maxChars: 80 })
    assert.deepEqual(validateAiRecipe(r), [])
  }
})

test('resolve: explicit id wins, scene fallback prefers builtin, missing id is not guessed', () => {
  const custom = recipe({ id: 'custom/organize', scene: 'organize', name: 'Custom' })
  assert.equal(resolveAiRecipe([custom], { scene: 'icon' })?.id, 'builtin/icon')
  assert.equal(resolveAiRecipe([custom], { scene: 'organize' })?.id, 'builtin/organize')
  assert.equal(resolveAiRecipe([custom], { scene: 'organize', id: 'custom/organize' })?.id, 'custom/organize')
  assert.equal(resolveAiRecipe([custom], { scene: 'organize', id: 'missing' }), null)
  assert.equal(resolveAiRecipe([custom], {}), null)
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
  assert.deepEqual(allAiRecipes([valid]).map((r) => r.id), ['builtin/icon', 'builtin/organize', 'custom/a'])
})

test('normalize: extra fields are stripped so a recipe cannot carry a model or key', () => {
  const dirty = { ...recipe({ id: 'custom/clean' }), model: 'secret-model', apiKey: 'secret-key' }
  const out = normalizeAiRecipes([dirty])
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], recipe({ id: 'custom/clean' }))
})

test('validate: the closed placeholder set accepts every documented token', () => {
  assert.deepEqual(AI_RECIPE_PLACEHOLDERS, ['blocks', 'candidates', 'text', 'children', 'tags'])
  assert.deepEqual(
    validateAiRecipe(
      recipe({
        system: '{{text}}{{children}}{{prop:priority}}',
        user: '{{blocks}}{{tags}}{{candidates}}',
        context: { properties: ['priority'] },
      }),
    ),
    [],
  )
})

test('validate: unknown placeholders, property tokens and malformed fields report distinct codes', () => {
  assert.deepEqual(validateAiRecipe(recipe({ user: '{{bogus}}' })), ['unknown-placeholder'])
  assert.deepEqual(validateAiRecipe(recipe({ user: '{{prop:}}' })), ['unknown-placeholder'])
  assert.deepEqual(validateAiRecipe(recipe({ user: '{{prop:missing}}' })), ['bad-property'])
  assert.deepEqual(validateAiRecipe(recipe({ context: { properties: [7] } })), ['bad-property'])

  const badContext = recipe()
  assert.deepEqual(
    validateAiRecipe({ ...badContext, context: { ...badContext.context, blocks: 'yes' } }),
    ['bad-context'],
  )

  const badFields = {
    ...recipe(),
    id: '',
    name: '',
    scene: 'x',
    kind: 'x',
    system: 1,
    user: 2,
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

test('render: every documented placeholder has its own conversion', () => {
  const r = recipe({
    system: 'Plain',
    user: '{{blocks}}|{{text}}|{{children}}|{{tags}}|{{candidates}}|{{prop:score}}|{{prop:note}}',
    context: { properties: ['score', 'note'] },
  })
  const values: AiRecipeValues = {
    blocks: [
      { id: 'b1', text: 'Alpha', children: ['c1', 'c2'] },
      { id: 'b2', text: 'Beta', children: ['c3'] },
    ],
    tags: [{ id: 't1', name: 'Tag' }],
    candidates: { tags: ['t1'] },
    properties: { score: 3, note: 'hi' },
  }
  assert.equal(
    renderAiRecipePrompt(r, values).user,
    JSON.stringify([
      { id: 'b1', text: 'Alpha' },
      { id: 'b2', text: 'Beta' },
    ]) +
      '|Alpha\nBeta|c1\nc2\nc3|' +
      JSON.stringify([{ id: 't1', name: 'Tag' }]) +
      '|' +
      JSON.stringify({ tags: ['t1'] }) +
      '|3|hi',
  )
})

test('render: absent tags/candidates default, missing property and unknown token throw', () => {
  assert.equal(renderAiRecipePrompt(recipe({ user: '{{tags}}/{{candidates}}' }), { blocks: [] }).user, '[]/null')

  const propRecipe = recipe({ user: '{{prop:score}}', context: { properties: ['score'] } })
  assert.throws(() => renderAiRecipePrompt(propRecipe, { blocks: [] }), /unknown property/)
  assert.equal(renderAiRecipePrompt(propRecipe, { blocks: [], properties: { score: { a: 1 } } }).user, '{"a":1}')
  assert.throws(() => renderAiRecipePrompt(recipe({ user: '{{bogus}}' }), { blocks: [] }), /unknown placeholder/)
})

test('render: budget caps blocks, each text, and flattened children before substitution', () => {
  const r = recipe({
    user: '{{blocks}}|{{text}}|{{children}}',
    budget: { maxBlocks: 2, maxChildren: 2, maxChars: 3 },
  })
  const values: AiRecipeValues = {
    blocks: [
      { id: 'b1', text: 'abcdef', children: ['c1', 'c2', 'c3'] },
      { id: 'b2', text: 'ghijkl', children: ['c4', 'c5'] },
      { id: 'b3', text: 'mnopqr', children: ['c6'] },
    ],
  }
  assert.equal(
    renderAiRecipePrompt(r, values).user,
    JSON.stringify([
      { id: 'b1', text: 'abc' },
      { id: 'b2', text: 'ghi' },
    ]) + '|abc\nghi|c1\nc2',
  )
  assert.deepEqual(
    values.blocks.map((b) => b.text),
    ['abcdef', 'ghijkl', 'mnopqr'],
    'rendering must not mutate the caller values',
  )
})

test('render: steps append a fixed envelope carrying the existing execution contract', () => {
  const custom = recipe({ system: 'CUSTOM STEPS SYSTEM', user: '{{blocks}}' })
  const out = renderAiRecipePrompt(custom, { blocks: [] })
  assert.ok(out.system.startsWith('CUSTOM STEPS SYSTEM\n\n'))
  for (const needle of [
    'JSON only',
    '"steps"',
    '"drafts"',
    'core.tags/add',
    'core.props/set-value',
    'core.block/set-icon',
    'never invent an id',
    'choice id',
    'drafts',
  ]) {
    assert.ok(out.system.includes(needle), `missing envelope clause: ${needle}`)
  }
  const other = recipe({ system: 'OTHER', user: '{{blocks}}' })
  const otherOut = renderAiRecipePrompt(other, { blocks: [] })
  assert.equal(out.system.slice('CUSTOM STEPS SYSTEM'.length), otherOut.system.slice('OTHER'.length))
})

test('render: icon append a fixed envelope with the JSON-only icon contract', () => {
  const icon = recipe({ kind: 'icon', scene: 'icon', system: 'CUSTOM ICON SYSTEM', user: '{{blocks}}' })
  const out = renderAiRecipePrompt(icon, { blocks: [] })
  assert.ok(out.system.startsWith('CUSTOM ICON SYSTEM\n\n'))
  for (const needle of ['JSON only', '"icons"', 'Lucide', 'emoji', 'Skip any block']) {
    assert.ok(out.system.includes(needle), `missing envelope clause: ${needle}`)
  }
  const other = recipe({ kind: 'icon', scene: 'icon', system: 'OTHER ICON' })
  const otherOut = renderAiRecipePrompt(other, { blocks: [] })
  assert.equal(out.system.slice('CUSTOM ICON SYSTEM'.length), otherOut.system.slice('OTHER ICON'.length))
})

test('render: built-in steps template produces the original JSON envelope shape', () => {
  const builtin = builtinAiRecipes()[1]!
  const out = renderAiRecipePrompt(builtin, {
    blocks: [{ id: 'b1', text: 'Alpha', children: ['ignored'] }],
    tags: [{ id: 't1', name: 'Tag' }],
    candidates: { tags: ['t1'] },
  })
  assert.deepEqual(JSON.parse(out.user), {
    blocks: [{ id: 'b1', text: 'Alpha' }],
    tags: [{ id: 't1', name: 'Tag' }],
    candidates: { tags: ['t1'] },
  })
})
