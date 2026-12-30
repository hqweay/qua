import { test } from 'node:test'
import assert from 'node:assert/strict'
import { journalCommands } from '../src/app/commands/journal.ts'
import type { PageDeps } from '../src/app/commands/types.ts'

function depsThatMustNotBeRead(activeDate?: string): PageDeps {
  return new Proxy(
    activeDate ? { activeJournalDate: () => activeDate } : {},
    {
      get(target, key, receiver) {
        if (key in target) return Reflect.get(target, key, receiver)
        throw new Error(`invalid journal date reached dependency: ${String(key)}`)
      },
    },
  ) as PageDeps
}

test('日记边界翻日和非法日期物化在派生日记 id 前终止', () => {
  const previous = journalCommands(depsThatMustNotBeRead('0000-01-01'))
  assert.doesNotThrow(() => previous.journalShift(-1))

  const next = journalCommands(depsThatMustNotBeRead('9999-12-31'))
  assert.doesNotThrow(() => next.journalShift(1))

  const invalid = journalCommands(depsThatMustNotBeRead())
  assert.equal(invalid.ensureJournal('0000-02-30'), null)
  assert.doesNotThrow(() => invalid.openJournal('0000-02-30'))
  assert.doesNotThrow(() => invalid.journalToday('0000-02-30'))
  assert.doesNotThrow(() => invalid.journalShellWrite('9999-13-01', 'day'))
})
