import assert from 'node:assert/strict'
import { test } from 'node:test'
import { systemBrowserCandidates } from '../scripts/browser-paths.mjs'

test('Windows system browser candidates prefer Edge and include Chrome under each install root', () => {
  assert.deepEqual(systemBrowserCandidates('win32', {
    PROGRAMFILES: 'C:\\Program Files',
    'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
  }), [
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\Test\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Users\\Test\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ])
})

test('system browser candidate lists preserve macOS and Linux defaults', () => {
  assert.deepEqual(systemBrowserCandidates('darwin'), ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'])
  assert.deepEqual(systemBrowserCandidates('linux'), ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'])
})
