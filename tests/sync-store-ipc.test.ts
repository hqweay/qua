import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleStoreList, handleStorePut } from '../electron/sync/ipc-handlers.ts'

const prefix = 'logs/writer/'
const first = prefix + '000000000001'

function library() {
  const upload = Promise.withResolvers<void>()
  const names: string[] = []
  const store = {
    async put(name: string) {
      await upload.promise
      names.push(name)
    },
    async list(path: string) {
      return names.filter((name) => name.startsWith(path))
    },
  }
  return { upload, deps: { store: () => store, pendingPuts: new Map<Promise<void>, string>() } }
}

test('重载后查自己的日志序号看得见旧窗口在途的上传，其他库和前缀不等待', async () => {
  const { deps, upload } = library()
  const old = handleStorePut(deps, first, new Uint8Array([1]))
  const afterReload = handleStoreList({ ...deps }, prefix)
  assert.deepEqual(await handleStoreList(library().deps, prefix), { ok: true, names: [] })
  assert.deepEqual(await handleStoreList(deps, 'snapshots/'), { ok: true, names: [] })
  upload.resolve()
  assert.deepEqual(await old, { ok: true })
  assert.deepEqual(await afterReload, { ok: true, names: [first] })
  assert.equal(deps.pendingPuts.size, 0)
})

test('旧窗口上传失败只报给原调用者，重载后仍按远端实际列表选序号', async () => {
  const { deps, upload } = library()
  const old = handleStorePut(deps, first, new Uint8Array([1]))
  const afterReload = handleStoreList({ ...deps }, prefix)
  upload.reject(new Error('network unavailable'))
  assert.deepEqual(await old, { ok: false, error: 'network' })
  assert.deepEqual(await afterReload, { ok: true, names: [] })
  assert.equal(deps.pendingPuts.size, 0)
})
