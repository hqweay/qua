/** Canonical, bounded plan snapshots shared by provider event adapters and persistence. */
export interface AiPlanStep {
  step: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface AiPlan {
  steps: readonly AiPlanStep[]
  explanation?: string
}

export type AiPlanEvent = { type: 'plan'; plan: AiPlan | null }

const MAX_STEPS = 100
const MAX_STEP_CHARS = 2_000
const MAX_EXPLANATION_CHARS = 4_000
const STATUSES = new Set<AiPlanStep['status']>(['pending', 'in_progress', 'completed'])

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : undefined
}

function ownDataValue(source: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(source, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function safeText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
  if (!text || text.length > max) return undefined
  return text
}

/** Only an explicitly empty update clears progress. Invalid events leave the previous snapshot intact. */
export function normalizeAiPlanUpdate(raw: unknown): AiPlanEvent | undefined {
  const source = record(raw)
  if (!source) return undefined
  const rawSteps = ownDataValue(source, 'steps')
  if (!Array.isArray(rawSteps) || rawSteps.length > MAX_STEPS) return undefined

  const steps: AiPlanStep[] = []
  for (const rawStep of rawSteps) {
    const item = record(rawStep)
    if (!item) return undefined
    const step = safeText(ownDataValue(item, 'step'), MAX_STEP_CHARS)
    const status = ownDataValue(item, 'status')
    if (!step || typeof status !== 'string' || !STATUSES.has(status as AiPlanStep['status'])) return undefined
    steps.push({ step, status: status as AiPlanStep['status'] })
  }

  const rawExplanation = ownDataValue(source, 'explanation')
  const explanation = safeText(rawExplanation, MAX_EXPLANATION_CHARS)
  if (rawExplanation !== undefined && !explanation) return undefined
  if (steps.length === 0) return { type: 'plan', plan: null }
  return { type: 'plan', plan: explanation ? { steps, explanation } : { steps } }
}

export function normalizeAiPlan(raw: unknown): AiPlan | undefined {
  return normalizeAiPlanUpdate(raw)?.plan ?? undefined
}

export function sameAiPlan(a: AiPlan | undefined, b: AiPlan | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.steps.length !== b.steps.length || a.explanation !== b.explanation) return false
  return a.steps.every((step, index) => {
    const other = b.steps[index]
    return other !== undefined && step.step === other.step && step.status === other.status
  })
}

/** Converts Codex exec todo_list snapshots. Empty is an explicit clear; malformed is ignored. */
export function codexTodoPlanEvent(rawItems: unknown): AiPlanEvent | undefined {
  if (!Array.isArray(rawItems)) return undefined
  if (rawItems.length === 0) return { type: 'plan', plan: null }
  if (rawItems.length > MAX_STEPS) return undefined

  const steps: AiPlanStep[] = []
  for (const rawItem of rawItems) {
    const item = record(rawItem)
    if (!item) return undefined
    const step = safeText(ownDataValue(item, 'text'), MAX_STEP_CHARS)
    const completed = ownDataValue(item, 'completed')
    if (!step || typeof completed !== 'boolean') return undefined
    steps.push({ step, status: completed ? 'completed' : 'pending' })
  }
  return { type: 'plan', plan: { steps } }
}

/** Converts an ACP v1 plan checklist. Priority is protocol-validated, while the shared plan keeps order/status. */
export function acpPlanEvent(rawEntries: unknown): AiPlanEvent | undefined {
  if (!Array.isArray(rawEntries)) return undefined
  if (rawEntries.length === 0) return { type: 'plan', plan: null }
  if (rawEntries.length > MAX_STEPS) return undefined

  const steps: AiPlanStep[] = []
  for (const rawEntry of rawEntries) {
    const entry = record(rawEntry)
    if (!entry) return undefined
    const step = safeText(ownDataValue(entry, 'content'), MAX_STEP_CHARS)
    const priority = ownDataValue(entry, 'priority')
    const status = ownDataValue(entry, 'status')
    if (!step || (priority !== 'high' && priority !== 'medium' && priority !== 'low')
      || typeof status !== 'string' || !STATUSES.has(status as AiPlanStep['status'])) return undefined
    steps.push({ step, status: status as AiPlanStep['status'] })
  }
  return { type: 'plan', plan: { steps } }
}
