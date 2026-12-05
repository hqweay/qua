/**
 * **同步下载的字节到了，渲染层的索引也得跟着到**。
 *
 * 索引是随库装载的快照（`AssetStorePort.index()` 只在启动/换库时读）。同步下载发生在
 * 主进程，渲染层拿不到「库表变了」的通知——所以 `AssetSyncResult.fetched` 必须登记进
 * 索引，并且**通知**订阅者重画。只登记不通知，图会停在 `missing` 占位符，直到用户刷新。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assetViewOf,
  onAssetChange,
  primeFetchedAssets,
  useAssetStore,
} from '../src/view/asset-views.ts'
import type { AssetMeta, AssetStorePort } from '../src/core/index.ts'

const HASH = 'c'.repeat(64)

function fakePort(): AssetStorePort {
  return {
    put: async () => {
      throw new Error('not used')
    },
    index: async () => [],
    urlOf: (hash) => `asset://${hash}`,
    onAddressChange: () => () => {},
  }
}

const meta: AssetMeta = { hash: HASH, mime: 'image/png', size: 128, createdAt: 1 }

test('同步下载的资产：登记进索引并通知引用者重画（否则停在 missing 到刷新）', () => {
  useAssetStore(fakePort())
  const changed: string[] = []
  const off = onAssetChange((hash) => changed.push(hash))
  try {
    assert.equal(assetViewOf(HASH).state, 'missing', '装载快照里没有这份字节')

    primeFetchedAssets([meta])

    assert.deepEqual(changed, [HASH], '登记之后必须通知：画着同 hash 的行靠这条重画')
    const view = assetViewOf(HASH)
    assert.equal(view.state, 'ready')
    assert.equal(view.url, `asset://${HASH}`)
  } finally {
    off()
    useAssetStore(null)
  }
})
