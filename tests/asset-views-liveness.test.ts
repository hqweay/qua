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
  assetClickActionOf,
  assetMetaOf,
  assetRefView,
  assetViewOf,
  loadAssetIndex,
  markAssetMissing,
  markAssetsPending,
  onAssetsChange,
  primeAsset,
  primeFetchedAssets,
  settlePendingAssets,
  useAssetStore,
} from '../src/view/asset-views.ts'
import type { AssetMeta } from '../src/core/infra/assets.ts'
import type { AssetStorePort } from '../src/core/storage/asset-port.ts'

const HASH = 'c'.repeat(64)
const HASH2 = 'd'.repeat(64)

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
const meta2: AssetMeta = { hash: HASH2, mime: 'image/png', size: 256, createdAt: 2 }

test('本机补回已报错或在途的原件时先恢复再通知，重复导入和同值索引刷新不再通知', async () => {
  const port = fakePort()
  useAssetStore(port)
  const changes: string[][] = []
  const off = onAssetsChange((keys) => changes.push(keys.map(key => `${key}:${assetViewOf(key).state}`)))
  try {
    primeAsset(meta)
    assert.deepEqual(changes, [], '普通新图由插入命令自己画')
    markAssetMissing(HASH.toUpperCase())
    markAssetsPending([HASH2])
    changes.length = 0
    primeAsset({ ...meta, hash: HASH.toUpperCase() })
    primeAsset(meta2)
    primeAsset(meta)
    settlePendingAssets([HASH2])
    port.index = async () => [meta, meta2]
    await loadAssetIndex()
    assert.deepEqual(changes, [[`${HASH}:ready`], [`${HASH2}:ready`]])
  } finally {
    off()
    useAssetStore(null)
  }
})

test('同步下载的资产：登记进索引并通知引用者重画（否则停在 missing 到刷新）', () => {
  useAssetStore(fakePort())
  const changed: (readonly string[])[] = []
  const off = onAssetsChange((hashes) => changed.push(hashes))
  try {
    assert.equal(assetViewOf(HASH).state, 'missing', '装载快照里没有这份字节')

    markAssetMissing(HASH)
    markAssetsPending([HASH2])
    changed.length = 0
    primeFetchedAssets([meta, meta2, { ...meta, hash: HASH.toUpperCase() }])

    assert.deepEqual(changed, [[HASH, HASH2]], '一批字节只通知一次：订阅者按整组扫描，不逐份重扫森林')
    const view = assetViewOf(HASH)
    assert.equal(view.state, 'ready')
    assert.equal(view.url, `asset://${HASH}`)
    assert.equal(assetViewOf(HASH2).state, 'ready')
  } finally {
    off()
    useAssetStore(null)
  }
})

test('其它窗口入库后重取索引：新行当场变真图并通知引用者，删掉的行也通知', async () => {
  let list: AssetMeta[] = []
  const port: AssetStorePort = {
    put: async () => {
      throw new Error('not used')
    },
    index: async () => list,
    urlOf: (hash) => `asset://${hash}`,
    onAddressChange: () => () => {},
  }
  useAssetStore(port)
  const changed: string[][] = []
  const off = onAssetsChange((hashes) => changed.push([...hashes]))
  try {
    await loadAssetIndex()
    assert.deepEqual(changed, [], '首次装载无变化不通知')

    list = [meta]
    await loadAssetIndex()
    assert.deepEqual(changed, [[HASH]], '新到的行通知引用了它的面重画')
    assert.equal(assetViewOf(HASH).state, 'ready', '不再停在 missing')

    await loadAssetIndex()
    assert.deepEqual(changed, [[HASH]], '索引没变不重复通知')

    list = []
    await loadAssetIndex()
    assert.deepEqual(changed, [[HASH], [HASH]], '删掉的行也要通知')
    assert.equal(assetViewOf(HASH).state, 'missing')
  } finally {
    off()
    useAssetStore(null)
  }
})

test('同步在途：先 pending，落盘转 ready，回合结束仍缺才 missing', () => {
  useAssetStore(fakePort())
  const changed: string[][] = []
  const off = onAssetsChange((hashes) => changed.push([...hashes]))
  try {
    markAssetsPending([HASH, HASH2])
    assert.deepEqual(
      [assetViewOf(HASH).state, assetViewOf(HASH2).state],
      ['pending', 'pending'],
      '引用先到、字节未到：这是在途，不是「图片不可用」',
    )
    assert.deepEqual(changed, [[HASH, HASH2]], '登记只通知一次（订阅者按整组扫描）')

    primeFetchedAssets([meta])
    assert.equal(assetViewOf(HASH).state, 'ready', '落盘的那份当场变真图')
    assert.equal(assetViewOf(HASH2).state, 'pending', '没落盘的仍在途')

    settlePendingAssets([HASH, HASH2])
    assert.equal(assetViewOf(HASH).state, 'ready', '已落盘的不受回合收尾影响')
    assert.equal(assetViewOf(HASH2).state, 'missing', '回合结束仍没到才收敛成缺失')
  } finally {
    off()
    useAssetStore(null)
  }
})

test('大写内部 hash 共享 pending、ready、元数据、点击动作与 missing 地址', () => {
  const upper = HASH.toUpperCase()
  useAssetStore(fakePort())
  try {
    markAssetsPending([upper])
    assert.equal(assetViewOf(HASH).state, 'pending')
    assert.equal(assetViewOf(upper).state, 'pending')
    assert.equal(assetRefView(upper).state, 'pending')

    primeFetchedAssets([{ ...meta, hash: upper }])
    assert.equal(assetViewOf(upper).state, 'ready')
    assert.equal(assetViewOf(upper).url, `asset://${HASH}`)
    assert.equal(assetRefView(upper).state, 'ready')
    assert.equal(assetMetaOf(upper)?.hash, HASH)
    const action = assetClickActionOf(upper)
    assert.equal(action.t, 'lightbox')
    if (action.t === 'lightbox') {
      assert.equal(action.url, `asset://${HASH}`)
      assert.equal(action.subtitle, `128 B · ${HASH.slice(0, 8)}`)
    }

    markAssetMissing(upper)
    assert.equal(assetViewOf(HASH).state, 'missing', '大写 miss 必须锁住同一小写地址')
    assert.equal(assetRefView(HASH).state, 'missing')

    primeAsset({ ...meta, hash: upper })
    assert.equal(assetViewOf(HASH).state, 'ready', '本地入库也要清掉同一规范键的 miss')
    assert.equal(assetMetaOf(HASH)?.hash, HASH)
  } finally {
    useAssetStore(null)
  }
})

test('外链原地址和非 hash 特殊键仍按原串访问', () => {
  const external = 'https://example.test/Path/Logo.PNG'
  const special = 'special/Case'
  useAssetStore(fakePort())
  try {
    primeAsset({ ...meta, hash: special })
    assert.deepEqual(assetRefView(external), { state: 'ready', url: external })
    assert.deepEqual(assetClickActionOf(external), { t: 'external', url: external })
    assert.equal(assetViewOf(special).state, 'ready')
    assert.equal(assetViewOf(special).url, `asset://${special}`)
    assert.equal(assetViewOf('special/case').state, 'missing')
  } finally {
    useAssetStore(null)
  }
})
