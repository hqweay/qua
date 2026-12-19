/**
 * **资产导入默认 owned**：拖入/粘贴带本机路径的文件不再询问「拷贝还是链接」，
 * 直接内容寻址进资产库（并通知同步触发）；外部引用只走显式命令/API。
 * 缺失的外部引用找回本机文件时可一键「找回并并入资产库」（external→owned）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { BlockStore } from '../src/core/model/store.ts'
import { REF_PROP, mkBlock, type AssetRef, type AssetSource } from '../src/core/model/model.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { setupAssets, type AssetsDeps } from '../src/app/wiring/assets.ts'
import { useAssetStore } from '../src/view/asset-views.ts'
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
  const placed: { blockId: string; source: AssetSource; title?: string }[] = []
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
