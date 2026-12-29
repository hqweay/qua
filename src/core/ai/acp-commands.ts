export interface AcpCommand {
  name: string
  description: string
  hint?: string
}

export const ACP_COMMAND_PREFIX = '/acp:'

const NAME = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}_.:+-]{0,63}$/u
const clean = (value: string, max: number): string => value.slice(0, max)
  .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()

/** ACP v2 reserves other command and input types. Never offer them as plain slash text. */
export function parseAcpCommands(raw: unknown, version?: 1 | 2): AcpCommand[] | null {
  if (!Array.isArray(raw) || raw.length > 256) return null
  const names = new Set<string>()
  const result: AcpCommand[] = []
  for (const value of raw) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const { name, description, type, input, hint } = value
    if (typeof name !== 'string' || !NAME.test(name) || names.has(name) || typeof description !== 'string') continue
    if (version === 2 && type !== 'command') continue
    if (type !== undefined && type !== 'command') continue
    if (version !== undefined && input != null && (typeof input !== 'object' || Array.isArray(input)
      || (version === 2 && input.type !== 'text'))) continue
    const rawHint = version === undefined ? hint : input?.hint
    const label = typeof rawHint === 'string' ? clean(rawHint, 160) : ''
    names.add(name)
    result.push({ name, description: clean(description, 320), ...(label ? { hint: label } : {}) })
  }
  return result
}

export function normalizeAcpCommands(raw: unknown): AcpCommand[] | null {
  return parseAcpCommands(raw)
}

export function acpCommandInvocation(question: string): { name: string; text: string } | null {
  if (!question.startsWith(ACP_COMMAND_PREFIX)) return null
  const body = question.slice(ACP_COMMAND_PREFIX.length)
  const name = body.split(/\s/, 1)[0] ?? ''
  return NAME.test(name) ? { name, text: '/' + body } : null
}
