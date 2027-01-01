/**
 * **资产导入默认 owned**：拖入/粘贴带本机路径的文件不再询问「拷贝还是链接」，
 * 直接内容寻址进资产库（并通知同步触发）；外部引用只走显式命令/API。
 * 缺失的外部引用找回本机文件时可一键「找回并并入资产库」（external→owned）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { BlockStore } from '../src/core/model/store.ts'
import { REF_PROP, mkBlock, type AssetRef, type AssetSource, type BlockSource } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { setupAssets, type AssetsDeps } from '../src/app/wiring/assets.ts'
import { assetViewOf, loadAssetIndex, markAssetMissing, useAssetStore } from '../src/view/asset-views.ts'
import type { AssetMeta } from '../src/core/infra/assets.ts'
import type { AssetStorePort } from '../src/core/storage/asset-port.ts'
import type { BlockEditor } from '../src/view/editor/editor.ts'

const png = (seed = 0): Uint8Array => {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  b.set([0, 0, 0, 13], 8)
  b.set(new TextEncoder().encode('IHDR'), 12)
  b[16] = (seed >>> 24) & 0xff
  b[17] = (seed >>> 16) & 0xff
  b[18] = (seed >>> 8) & 0xff
  b[19] = seed & 0xff
  b.set([8, 2, 0, 0, 0], 24)
  return b
}
const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

function metaFor(bytes: Uint8Array, mime = 'image/png'): AssetMeta {
  return { hash: hashOf(bytes), mime, size: bytes.byteLength, createdAt: 1 }
}

function fakeAssetStore(): AssetStorePort {
  return {
    put: async (blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      return metaFor(bytes)
    },
    index: async () => [],
    urlOf: (hash) => `qua-asset://${hash}`,
    onAddressChange: () => () => {},
  }
}

function setup(over: Partial<AssetsDeps> = {}) {
  const events: string[] = []
  const placed: { blockId: string; source: BlockSource; title?: string }[] = []
  const replaced: { blockId: string; source: AssetSource }[] = []
  const externalRef: AssetRef = {
    root: 'a1b2c3d4',
    path: 'media/photo.png',
    mime: 'image/png',
    size: 33,
    mtime: 1,
  }
  const deps: AssetsDeps = {
    assetStore: fakeAssetStore(),
    shouldCompressImages: () => false,
    pathOfFile: () => 'C:\\tmp\\photo.png',
    getEd: () =>
      ({
        insert: {
          caretPoint: () => ({ blockId: 'b1', offset: 0 }),
          insertAssetAt: () => 'run1',
        },
      }) as unknown as BlockEditor,
    scheduleDrawer: () => {},
    scheduleBadge: () => {},
    toast: (text) => void events.push(`toast:${text}`),
    blocks: new BlockStore([]),
    repaintBlock: () => {},
    repaintRow: () => {},
    replaceAssetSource: (blockId, source) => {
      replaced.push({ blockId, source })
      return true
    },
    relocateRoot: async () => 'ok',
    turnBlankIntoAssetBlock: (blockId, source, title) => {
      placed.push({ blockId, source, title })
      return true
    },
    insertAssetBlockAfter: () => 'b2',
    fillMediaDraft: () => assert.fail('普通导入不应写入媒体草稿'),
    pickExternalRef: async () => ({ ref: externalRef, name: 'photo.png' }),
    registerExternalPath: async () => {
      events.push('external-register')
      return externalRef
    },
    copyIntoLibraryRef: async () => {
      events.push('copy-into-library')
      return metaFor(png(7))
    },
    runGroup: (fn) => fn(),
    onAssetImported: () => events.push('imported'),
    ...over,
  }
  useAssetStore(deps.assetStore)
  return { assets: setupAssets(deps), events, placed, replaced, externalRef }
}

for (const initial of ['无索引行', '已有行但取图失败', '索引刷新先到'] as const) {
  test(`异处补入同一张图（${initial}），旧行和旧图块各重画一次，正常重导不重画`, async () => {
    const bytes = png(41)
    const meta = metaFor(bytes)
    const inline = mkBlock([{ t: 'asset', id: 'run', asset: meta.hash.toUpperCase() }])
    const body = mkBlock('body', { props: { _type: ASSET_TYPE, _asset: meta.hash } })
    const rows = [inline, body, mkBlock('unrelated')]
    normalizeOrds(rows)
    const painted: string[] = []
    const port = fakeAssetStore()
    const { assets } = setup({
      blocks: new BlockStore(rows),
      assetStore: port,
      repaintBlock: id => painted.push(`${id}:${assetViewOf(meta.hash).state}`),
    })
    if (initial === '已有行但取图失败') {
      port.index = async () => [meta]
      await loadAssetIndex()
      markAssetMissing(meta.hash)
      painted.length = 0
    }
    assert.equal(assetViewOf(meta.hash).state, 'missing')
    port.index = async () => [meta]
    if (initial === '索引刷新先到') await loadAssetIndex()
    const blob = new Blob([bytes], { type: 'image/png' })
    assert.equal((await assets.ingestAssetBlob(blob)).ok, true)
    assert.equal((await assets.ingestAssetBlob(blob)).ok, true)
    await loadAssetIndex()
    assert.deepEqual(painted.sort(), [`${inline.id}:ready`, `${body.id}:ready`].sort())
  })
}

test('本机无旧引用的新图与正常重导不触发整库重画，反向索引预热后不再读取正文', t => {
  for (const count of [100, 10000]) {
    const rows = Array.from({ length: count }, () => mkBlock('plain'))
    const blocks = new BlockStore(rows)
    let reads = 0, draws = 0
    const { assets } = setup({ blocks, scheduleDrawer: () => { draws++ } })
    assert.equal(blocks.index.assetRefs, null)
    for (const row of rows) {
      const content = row.content
      Object.defineProperty(row, 'content', { get() { reads++; return content } })
    }
    const first = metaFor(png(71))
    assets.registerImportedAsset(first)
    const cold = reads
    assert.ok(cold <= count, '仅首次允许反向索引冷建')
    reads = 0
    assets.registerImportedAsset(first)
    assets.registerImportedAsset(metaFor(png(72)))
    assert.equal(reads, 0)
    assert.equal(draws, 0)
    t.diagnostic(`${count} blocks: cold=${cold} warm=${reads} repaint=${draws}`)
  }
})

test('拖入/粘贴带路径的文件默认直接拷贝入库 owned，不再弹拷贝/链接选择器', async () => {
  const { assets, events, placed } = setup()
  const file = new File([png(1)], 'photo.png', { type: 'image/png' })
  const ok = await assets.insertDroppedFiles([file], { blockId: 'b1', offset: 0 }, { anchor: { x: 10, y: 20 } })
  assert.equal(ok, true)
  assert.equal(placed.length, 1)
  assert.equal(placed[0]?.source.kind, 'owned')
  assert.equal(placed[0]?.source.kind === 'owned' ? placed[0].source.hash : '', hashOf(png(1)))
  assert.deepEqual(events, ['imported'], '默认拖入应触发库内导入通知，不能走外部登记')
})

test('显式 insertExternalFiles 仍只登记外部引用，不拷贝字节', async () => {
  const { assets, events, placed } = setup()
  const file = new File([png(2)], 'photo.png', { type: 'image/png' })
  const ok = await assets.insertExternalFiles([file], { blockId: 'b1', offset: 0 })
  assert.equal(ok, true)
  assert.equal(placed[0]?.source.kind, 'external')
  assert.ok(events.includes('external-register'))
  assert.ok(!events.includes('imported'))
})

test('缺失的外部引用：找回本机文件并直接并入资产库（external→owned，一步撤销）', async () => {
  const ref: AssetRef = { root: 'a1b2c3d4', path: 'media/photo.png', mime: 'image/png', size: 33, mtime: 1 }
  const ext = mkBlock('旧外部图', { props: { _type: ASSET_TYPE, [REF_PROP]: ref } })
  ext.id = 'ext1'
  const forest = [ext]
  normalizeOrds(forest)
  const { assets, events, replaced } = setup({ blocks: new BlockStore(forest) })
  const ok = await assets.reimportExternalBlock('ext1')
  assert.equal(ok, true)
  assert.equal(replaced.length, 1)
  assert.equal(replaced[0]?.source.kind, 'owned')
  assert.equal(replaced[0]?.source.kind === 'owned' ? replaced[0].source.hash : '', hashOf(png(7)))
  assert.ok(events.includes('copy-into-library'))
  assert.ok(events.includes('imported'), '并入资产库后也要触发同步')
})

test('ingestAssetBlob（机器接口上传同一入口）：设置开启时静态图先压 AVIF 再入库，hash 按最终字节算', async () => {
  const stored: Array<{ bytes: number[]; mime: string }> = []
  const avif = Uint8Array.from([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0])
  const store: AssetStorePort = {
    put: async (blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      stored.push({ bytes: [...bytes], mime: blob.type })
      return { hash: hashOf(bytes), mime: blob.type || 'application/octet-stream', size: bytes.byteLength, createdAt: 1 }
    },
    index: async () => [],
    urlOf: (hash) => `qua-asset://${hash}`,
    onAddressChange: () => () => {},
  }
  let compressCalls = 0
  const { assets, events } = setup({
    assetStore: store,
    pathOfFile: () => null,
    shouldCompressImages: () => true,
    compressImage: async () => {
      compressCalls += 1
      return new Blob([avif], { type: 'image/avif' })
    },
  })
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const result = await assets.ingestAssetBlob(new Blob([jpeg], { type: 'image/jpeg' }))
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(compressCalls, 1, '开启设置时静态 JPEG 会走压缩')
  assert.deepEqual(stored[0]?.bytes, [...avif])
  assert.equal(stored[0]?.mime, 'image/avif')
  assert.equal(result.meta.hash, hashOf(avif), 'hash 是最终入库字节的 hash，不是上传字节')
  assert.equal(result.meta.mime, 'image/avif')
  assert.deepEqual(events, ['imported'])
})

test('ingestAssetBlob：设置关闭时原样入库；GIF 即使开启也不压（动图保留）', async () => {
  const stored: number[][] = []
  const store: AssetStorePort = {
    put: async (blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      stored.push([...bytes])
      return { hash: hashOf(bytes), mime: blob.type || 'application/octet-stream', size: bytes.byteLength, createdAt: 1 }
    },
    index: async () => [],
    urlOf: (hash) => `qua-asset://${hash}`,
    onAddressChange: () => () => {},
  }
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46])
  const off = setup({
    assetStore: store,
    pathOfFile: () => null,
    shouldCompressImages: () => false,
    compressImage: async () => assert.fail('关闭设置不该调压缩'),
  })
  const r1 = await off.assets.ingestAssetBlob(new Blob([jpeg], { type: 'image/jpeg' }))
  assert.equal(r1.ok, true)
  if (r1.ok) assert.equal(r1.meta.hash, hashOf(jpeg))
  assert.deepEqual(stored[0], [...jpeg])

  const gif = new TextEncoder().encode('GIF89a\x01\x00\x01\x00\x00\x00\x00;')
  const on = setup({
    assetStore: store,
    pathOfFile: () => null,
    shouldCompressImages: () => true,
    compressImage: async () => assert.fail('GIF 不该调压缩'),
  })
  const r2 = await on.assets.ingestAssetBlob(new Blob([gif], { type: 'image/gif' }))
  assert.equal(r2.ok, true)
  assert.deepEqual(stored[1], [...gif])
})
