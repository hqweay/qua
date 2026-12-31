import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyLibraryStart } from '../src/app/boot/empty-library.ts'
import { HELP_LIBRARY_ID } from '../src/core/identity/library.ts'
import { LIBRARY_STATE_KEY } from '../src/core/storage/device.ts'

const bridge = {
  syncStatus: async () => ({ joinPending: false }),
  getSetting: async (key: string) => {
    assert.equal(key, LIBRARY_STATE_KEY)
    return { status: 'empty' }
  },
}

test('桌面空库只有固定帮助库 id 进入演示，普通库可以直接写', async () => {
  assert.equal(await emptyLibraryStart(HELP_LIBRARY_ID, bridge), 'example')
  assert.equal(await emptyLibraryStart('personal', bridge), 'personal')
})

test('已有布局或无法确认布局时不折叠右栏、不抢焦点', async () => {
  for (const getSetting of [async () => ({ status: 'ok', value: '{}' }), async () => Promise.reject(new Error('offline'))]) {
    assert.equal(await emptyLibraryStart('personal', { ...bridge, getSetting }), 'personal-with-layout')
  }
})

test('同步加入和读不到加入标记时不播种任务规则或演示', async () => {
  for (const syncStatus of [async () => ({ joinPending: true }), async () => ({ status: 'no-library' }), async () => Promise.reject(new Error('offline'))]) {
    assert.equal(await emptyLibraryStart('personal', { ...bridge, syncStatus }), 'sync')
    assert.equal(await emptyLibraryStart(HELP_LIBRARY_ID, { ...bridge, syncStatus }), 'sync')
  }
})
