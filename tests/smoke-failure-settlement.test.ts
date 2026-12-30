import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const smoke = readFileSync(new URL('../checks/smoke.mjs', import.meta.url), 'utf8')
const settlementCode = 'if (failedMatched) {'
const summaryCode = 'const known = results.filter'

const settlesAfterLastRegistration = (source: string): boolean => {
  const registrations = [...source.matchAll(/^[ \t]*await check\(/gm)]
  const settlement = source.indexOf(settlementCode)
  const summary = source.indexOf(summaryCode, settlement)
  return registrations.length > 0 && settlement >= 0 && summary > settlement && registrations.at(-1)!.index < settlement
}

test('only-failed stale entries settle after the last smoke case registration', () => {
  assert.ok(settlesAfterLastRegistration(smoke), 'the real failedMatched settlement block must follow every awaited smoke case')

  const settlement = smoke.indexOf(settlementCode)
  const summary = smoke.indexOf(summaryCode, settlement)
  const registrations = [...smoke.matchAll(/^[ \t]*await check\(/gm)]
  const lastRegistration = registrations.at(-1)!.index
  const block = smoke.slice(settlement, summary)
  const withoutBlock = smoke.slice(0, settlement) + smoke.slice(summary)
  const movedBeforeLastCase = withoutBlock.slice(0, lastRegistration) + block + withoutBlock.slice(lastRegistration)

  assert.equal(
    settlesAfterLastRegistration(movedBeforeLastCase),
    false,
    'moving settlement before the final case must make this guard fail',
  )
})
