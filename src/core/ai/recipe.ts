/**
 * AI recipe registry (pure, zero DOM).
 *
 * A recipe is data: one system persona, one user template, the context flags that
 * told the caller how to fill the template, and a budget for that fill. The output
 * envelope is deliberately NOT part of the stored data. It is appended here by
 * kind so a custom persona cannot weaken the execution contract that the rest of
 * the AI pipeline relies on.
 */
export type AiRecipeKind = 'icon' | 'steps'
export type AiRecipeScene = 'icon' | 'organize'

const AI_RECIPE_KINDS: readonly AiRecipeKind[] = ['icon', 'steps']
const AI_RECIPE_SCENES: readonly AiRecipeScene[] = ['icon', 'organize']

export interface AiRecipeBudget {
  maxBlocks: number
  maxChildren: number
  maxChars: number
}

export interface AiRecipeContext {
  blocks: boolean
  children: boolean
  tags: boolean
  candidates: boolean
  properties: readonly string[]
}

export interface AiRecipe {
  id: string
  name: string
  scene: AiRecipeScene
  kind: AiRecipeKind
  system: string
  user: string
  context: AiRecipeContext
  budget: AiRecipeBudget
}

export interface AiRecipeValues {
  blocks: readonly { id: string; text: string; children?: readonly string[] }[]
  tags?: readonly { id: string; name: string }[]
  candidates?: unknown
  properties?: Readonly<Record<string, unknown>>
}

/** Closed token set; `prop:<id>` is accepted through its prefix, not listed here. */
export const AI_RECIPE_PLACEHOLDERS = ['blocks', 'candidates', 'text', 'children', 'tags'] as const

/** Fixed output contract for steps. Kept here, not in the recipe data. */
const STEPS_OUTPUT_ENVELOPE =
  'Reply with JSON only, an object {"steps": [...], "drafts": [...]}. Each step is one of: ' +
  '{"id": blockId, "cmd": "core.tags/add", "tagId": tagId} | ' +
  '{"id": blockId, "cmd": "core.props/set-value", "propId": propId, "value": value} | ' +
  '{"id": blockId, "cmd": "core.block/set-icon", "icon": "lucide:<name>" or one emoji}. ' +
  'Use only block ids, tag ids, prop ids and choice ids from the input; never invent an id. ' +
  'For a select property the value must be a choice id. ' +
  'If a tag, field or choice is missing, put a short suggestion in "drafts" instead of creating it. ' +
  'Skip blocks you cannot judge. Do not explain.'

/** Fixed output contract for icon proposals. */
const ICON_OUTPUT_ENVELOPE =
  'Reply with JSON only: an object {"icons": [{"id": string, "icon": string}]}. ' +
  'The icon must be one Lucide icon name (lowercase, hyphenated, e.g. "rocket", "book-open") or a single emoji. ' +
  'Only use names you are sure exist; if unsure, reply with a single emoji instead. ' +
  'Skip any block that has no clear meaning by leaving it out of "icons". Do not explain.'

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

function isPositiveNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

function placeholderTokens(...templates: string[]): string[] {
  const out: string[] = []
  for (const template of templates) {
    for (const m of template.matchAll(/\{\{([^{}]*)\}\}/g)) {
      const token = m[1]
      if (token !== undefined) out.push(token)
    }
  }
  return out
}

function iconBuiltin(): AiRecipe {
  return {
    id: 'builtin/icon',
    name: 'Icon',
    scene: 'icon',
    kind: 'icon',
    system: 'You propose icons for outline blocks.',
    user: '{{blocks}}',
    context: { blocks: true, children: true, tags: false, candidates: false, properties: [] },
    budget: { maxBlocks: 20, maxChildren: 6, maxChars: 80 },
  }
}

function organizeBuiltin(): AiRecipe {
  return {
    id: 'builtin/organize',
    name: 'Organize',
    scene: 'organize',
    kind: 'steps',
    system: 'You prepare outline edits for a person to review.',
    user: '{"blocks":{{blocks}},"tags":{{tags}},"candidates":{{candidates}}}',
    context: { blocks: true, children: true, tags: true, candidates: true, properties: [] },
    budget: { maxBlocks: 20, maxChildren: 6, maxChars: 80 },
  }
}

/** Fresh records on every call: callers must not be able to mutate a shared builtin. */
export function builtinAiRecipes(): readonly AiRecipe[] {
  return [iconBuiltin(), organizeBuiltin()]
}

/**
 * Validate one recipe. Codes are unique: one bad field must not produce two
 * copies of the same code when both a template and the context point at it.
 */
export function validateAiRecipe(v: unknown): string[] {
  const issues = new Set<string>()
  if (!isRecord(v)) {
    for (const code of [
      'bad-id',
      'bad-name',
      'bad-scene',
      'bad-kind',
      'bad-system',
      'bad-user',
      'bad-context',
      'bad-budget',
    ]) {
      issues.add(code)
    }
    return [...issues]
  }

  if (!isNonEmptyString(v.id)) issues.add('bad-id')
  if (!isNonEmptyString(v.name)) issues.add('bad-name')
  if (!(AI_RECIPE_SCENES as readonly unknown[]).includes(v.scene)) issues.add('bad-scene')
  if (!(AI_RECIPE_KINDS as readonly unknown[]).includes(v.kind)) issues.add('bad-kind')
  if (typeof v.system !== 'string') issues.add('bad-system')
  if (typeof v.user !== 'string') issues.add('bad-user')

  const ctx = v.context
  if (
    !isRecord(ctx) ||
    typeof ctx.blocks !== 'boolean' ||
    typeof ctx.children !== 'boolean' ||
    typeof ctx.tags !== 'boolean' ||
    typeof ctx.candidates !== 'boolean'
  ) {
    issues.add('bad-context')
  }
  let declared: readonly string[] = []
  if (!isRecord(ctx) || !Array.isArray(ctx.properties)) {
    issues.add('bad-property')
  } else if (!ctx.properties.every(isNonEmptyString)) {
    issues.add('bad-property')
  } else {
    declared = ctx.properties
  }

  const budget = v.budget
  if (
    !isRecord(budget) ||
    !isPositiveNumber(budget.maxBlocks) ||
    !isPositiveNumber(budget.maxChildren) ||
    !isPositiveNumber(budget.maxChars)
  ) {
    issues.add('bad-budget')
  }

  const declaredSet = new Set(declared)
  for (const token of placeholderTokens(
    typeof v.system === 'string' ? v.system : '',
    typeof v.user === 'string' ? v.user : '',
  )) {
    if ((AI_RECIPE_PLACEHOLDERS as readonly string[]).includes(token)) continue
    if (token.startsWith('prop:')) {
      const id = token.slice('prop:'.length)
      if (id === '') issues.add('unknown-placeholder')
      else if (!declaredSet.has(id)) issues.add('bad-property')
    } else {
      issues.add('unknown-placeholder')
    }
  }
  return [...issues]
}

/**
 * Normalize the custom slice only. Builtin ids are reserved: a persisted custom
 * record with one would otherwise shadow the builtin in `allAiRecipes`.
 */
export function normalizeAiRecipes(raw: unknown): AiRecipe[] {
  if (!Array.isArray(raw)) return []
  const out: AiRecipe[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (validateAiRecipe(item).length !== 0) continue
    const r = item as AiRecipe
    if (r.id.startsWith('builtin/') || seen.has(r.id)) continue
    seen.add(r.id)
    out.push({
      id: r.id,
      name: r.name,
      scene: r.scene,
      kind: r.kind,
      system: r.system,
      user: r.user,
      context: { ...r.context, properties: [...r.context.properties] },
      budget: { ...r.budget },
    })
    if (out.length === 50) break
  }
  return out
}

/** Builtins first: a scene fallback must prefer the built-in recipe. */
export function allAiRecipes(custom: readonly AiRecipe[]): readonly AiRecipe[] {
  return [...builtinAiRecipes(), ...custom.filter((r) => !r.id.startsWith('builtin/'))]
}

/** Explicit id wins; a missing id falls back to the first recipe in the scene. */
export function resolveAiRecipe(
  custom: readonly AiRecipe[],
  opts: { scene?: AiRecipeScene; id?: string },
): AiRecipe | null {
  const recipes = allAiRecipes(custom)
  if (typeof opts.id === 'string' && opts.id !== '') {
    return recipes.find((r) => r.id === opts.id) ?? null
  }
  if (opts.scene !== undefined) {
    return recipes.find((r) => r.scene === opts.scene) ?? null
  }
  return null
}

/**
 * Fill the tokens and append the fixed envelope. The envelope is appended after
 * rendering so a custom system that mentions a token is filled too. Budgets are
 * applied before substitution; the values object is never mutated.
 */
export function renderAiRecipePrompt(recipe: AiRecipe, values: AiRecipeValues): { system: string; user: string } {
  const maxBlocks = Math.max(0, Math.floor(recipe.budget.maxBlocks))
  const maxChildren = Math.max(0, Math.floor(recipe.budget.maxChildren))
  const maxChars = Math.max(0, Math.floor(recipe.budget.maxChars))
  const blocks = values.blocks.slice(0, maxBlocks).map((b) => ({ id: b.id, text: b.text.slice(0, maxChars) }))
  const blocksJson = JSON.stringify(blocks)
  const text = blocks.map((b) => b.text).join('\n')
  const children = values.blocks
    .slice(0, maxBlocks)
    .flatMap((b) => b.children ?? [])
    .slice(0, maxChildren)
    .join('\n')
  const tagsJson = JSON.stringify(values.tags ?? [])
  const candidatesJson = JSON.stringify(values.candidates ?? null)

  const render = (template: string): string =>
    template.replace(/\{\{([^{}]*)\}\}/g, (_all: string, token: string) => {
      if ((AI_RECIPE_PLACEHOLDERS as readonly string[]).includes(token)) {
        switch (token) {
          case 'blocks':
            return blocksJson
          case 'candidates':
            return candidatesJson
          case 'text':
            return text
          case 'children':
            return children
          case 'tags':
            return tagsJson
          default:
            throw new Error(`unknown placeholder: {{${token}}}`)
        }
      }
      if (token.startsWith('prop:')) {
        const id = token.slice('prop:'.length)
        const props = values.properties
        if (
          id === '' ||
          !props ||
          !Object.prototype.hasOwnProperty.call(props, id) ||
          props[id] === undefined
        ) {
          throw new Error(`unknown property: ${id}`)
        }
        const value = props[id]
        return typeof value === 'string' ? value : JSON.stringify(value)
      }
      throw new Error(`unknown placeholder: {{${token}}}`)
    })

  const envelope = recipe.kind === 'steps' ? STEPS_OUTPUT_ENVELOPE : ICON_OUTPUT_ENVELOPE
  return { system: `${render(recipe.system)}\n\n${envelope}`, user: render(recipe.user) }
}
