import assert from 'node:assert/strict'
import { test } from 'node:test'
import { restoreBackupFilesFor } from '../electron/data-paths.ts'

test('restoreBackupFilesFor: Windows matches case variants of the same library only', () => {
  const dir = 'C:\\Users\\Ada\\Qua\\repos\\Library'
  const selected = 'c:/users/ada/qua/repos/library/backups/1000-manual.db'
  assert.deepEqual(restoreBackupFilesFor(dir, [
    selected,
    'C:\\Users\\Ada\\Qua\\repos\\Library-two\\backups\\1001-other.db',
    'C:\\Users\\Ada\\Qua\\repos\\Other\\backups\\1002-other.db',
  ], 'win32'), [selected])
})

test('restoreBackupFilesFor: POSIX paths remain case-sensitive and preserve argv order', () => {
  const dir = '/Users/ada/Qua/repos/Library'
  const first = '/users/ada/qua/repos/library/backups/1000-other.db'
  const second = '/Users/ada/Qua/repos/Library/backups/2000-manual.db'
  const third = '/Users/ada/Qua/repos/Library/backups/3000-manual.db'
  assert.deepEqual(restoreBackupFilesFor(dir, [first, second, third], 'linux'), [second, third])
})
