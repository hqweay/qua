/**
 * 外部来源：库内 hash 与库外 `root+相对路径` 是同一根轴上的两种 scheme。
 *
 * 钉的是「坏形状进不来、两种来源不并存、地址不把绝对路径带出去」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSET_PROP,
  REF_PROP,
  REMOTE_PROP,
  assetSourceOf,
  isAssetRefValue,
  mkBlock,
  remoteUrlOf,
  sourceKeyOf,
  writeBlockSource,
  type AssetRef,
} from '../src/core/model/model.ts'
import { ASSET_TYPE, setBlockType } from '../src/core/model/types.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { blockLabel, linePlaceholderOf, nameFieldOf, nameRowHidden } from '../src/core/relations/ref.ts'
import { t } from '../src/core/infra/msg.ts'
import { parseWorkspaceValue, WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { assetKindOf, externalFileUrl, externalThumbUrl, sniffAssetMime } from '../src/core/infra/assets.ts'
import { isSafeAssetRelPath } from '../src/core/infra/safe-path.ts'

const ref = (over: Partial<AssetRef> = {}): AssetRef => ({
  root: 'a1b2c3d4',
  path: 'media/lecture 01.mp4',
  mime: 'video/mp4',
  size: 1024,
  mtime: 1_700_000_000_000,
  ...over,
})

const bytes = (...xs: number[]): Uint8Array => Uint8Array.from(xs)
const ascii = (s: string): number[] => [...new TextEncoder().encode(s)]

test('外部引用形状：相对路径只认根内路径', () => {
  assert.equal(isSafeAssetRelPath('a/b.mp4'), true)
  assert.equal(isSafeAssetRelPath('a/../b.mp4'), false)
  assert.equal(isSafeAssetRelPath('/a.mp4'), false)
  assert.equal(isSafeAssetRelPath('a\\b.mp4'), false)
  assert.equal(isSafeAssetRelPath(''), false)
  assert.equal(isAssetRefValue(ref()), true)
  assert.equal(isAssetRefValue(ref({ path: '../x.mp4' })), false)
  assert.equal(isAssetRefValue(ref({ root: 'x' })), false)
  assert.equal(isAssetRefValue(ref({ size: -1 })), false)
  assert.equal(systemPropViolation(REF_PROP, ref()), null)
  assert.equal(systemPropViolation(REF_PROP, ref({ path: '../x' })), 'invalid value for system prop "_ref"')
})

test('来源：owned 与 external 互斥；通知键不撞内容 hash', () => {
  const owned = mkBlock('图', { props: { _type: ASSET_TYPE, [ASSET_PROP]: 'a'.repeat(64) } })
  assert.deepEqual(assetSourceOf(owned), { kind: 'owned', hash: 'a'.repeat(64) })
  const ext = mkBlock('视频', { props: { _type: ASSET_TYPE, [REF_PROP]: ref() } })
  assert.deepEqual(assetSourceOf(ext), { kind: 'external', ref: ref() })
  writeBlockSource(ext, { kind: 'owned', hash: 'b'.repeat(64) })
  assert.equal(ext.props?.[ASSET_PROP], 'b'.repeat(64))
  assert.equal(ext.props?.[REF_PROP], undefined, '写 owned 清掉外部槽')
  assert.equal(sourceKeyOf({ kind: 'external', ref: ref() }), 'x:a1b2c3d4:media/lecture 01.mp4')
})

test('视频像图不像书：文件名不进正文，空标题在身体展开时不占位', () => {
  const empty = mkBlock('', { props: { _type: ASSET_TYPE, [REF_PROP]: ref() } })
  assert.equal(nameFieldOf(empty, 'video'), 'title')
  assert.equal(nameRowHidden(empty, false, 'video'), true, '身体是脸：空标题不占位')
  assert.equal(nameRowHidden(empty, true, 'video'), false, '身体收起：标题行是唯一的脸')
  assert.equal(linePlaceholderOf(empty, false, 'video'), t('ui.block.videoTitleAdd'))
  assert.equal(linePlaceholderOf(empty, true, 'video'), t('ui.asset.videoUntitled'))
  assert.equal(blockLabel(empty), t('ui.asset.videoUntitled'), '引用兜底是未命名视频，不是文件名')
  const titled = mkBlock('第三讲', { props: { _type: ASSET_TYPE, [REF_PROP]: ref() } })
  assert.equal(nameRowHidden(titled, false, 'video'), false)
  assert.equal(blockLabel(titled), '第三讲')
  // 书仍是例外：书名是身份，空着也占位
  const book = mkBlock('', { props: { _type: ASSET_TYPE, [REF_PROP]: ref({ mime: 'application/pdf' }) } })
  assert.equal(nameRowHidden(book, false, 'book'), false)
})

test('落盘形状：来源三槽 `_asset`／`_ref`／`_remote` 互斥', () => {
  const both = mkBlock('x', { props: { _type: ASSET_TYPE, [ASSET_PROP]: 'a'.repeat(64), [REF_PROP]: ref() } })
  const ws = { version: WORKSPACE_VERSION, blocks: [both], activeId: both.id, savedAt: 0 }
  assert.equal(parseWorkspaceValue(ws).status, 'corrupt')
  const remote = mkBlock('r', { props: { _type: ASSET_TYPE, [REMOTE_PROP]: 'https://youtu.be/dQw4w9WgXcQ' } })
  assert.equal(remoteUrlOf(remote), 'https://youtu.be/dQw4w9WgXcQ')
  const remoteAudio = mkBlock('a', {
    props: { _type: ASSET_TYPE, [REMOTE_PROP]: 'https://cdn.example.com/podcast.mp3' },
  })
  assert.equal(parseWorkspaceValue({ ...ws, blocks: [remoteAudio] }).status, 'ok')
  const mixed = mkBlock('m', {
    props: { _type: ASSET_TYPE, [REMOTE_PROP]: 'https://youtu.be/dQw4w9WgXcQ', [ASSET_PROP]: 'a'.repeat(64) },
  })
  assert.equal(parseWorkspaceValue({ ...ws, blocks: [mixed] }).status, 'corrupt')
  const ext = mkBlock('y', { props: { _type: ASSET_TYPE, [REF_PROP]: ref() } })
  assert.equal(parseWorkspaceValue({ ...ws, blocks: [ext] }).status, 'ok')
})

test('换骨架时外部来源也退场', () => {
  const ext = mkBlock('视频', { props: { _type: ASSET_TYPE, [REF_PROP]: ref() } })
  assert.equal(setBlockType(ext, 'outline'), true)
  assert.equal(ext.props?.[REF_PROP], undefined)
})

test('视频容器嗅探：MP4/MOV/WebM；AVIF 仍是图', () => {
  const mp4 = bytes(0, 0, 0, 0x18, ...ascii('ftypisom'), ...ascii('isomiso2avc1mp41'))
  assert.equal(sniffAssetMime(mp4), 'video/mp4')
  const mov = bytes(0, 0, 0, 0x14, ...ascii('ftypqt  '))
  assert.equal(sniffAssetMime(mov), 'video/quicktime')
  const webm = bytes(0x1a, 0x45, 0xdf, 0xa3, ...ascii('....webm....'))
  assert.equal(sniffAssetMime(webm), 'video/webm')
  const avif = bytes(0, 0, 0, 0x18, ...ascii('ftypavif'), ...ascii('avifmif1'))
  assert.equal(sniffAssetMime(avif), 'image/avif')
  assert.equal(assetKindOf('video/mp4'), 'video')
  assert.equal(assetKindOf('video/webm'), 'video')
})

test('外部地址：只带根 id 与相对路径，不说绝对路径；mime 随 query 走', () => {
  const url = externalFileUrl(ref())
  assert.equal(url.startsWith('qua-file://a1b2c3d4/'), true)
  assert.equal(url.includes('lecture%2001.mp4'), true)
  assert.equal(url.includes('m=video%2Fmp4'), true)
  assert.equal(url.includes('/Users/'), false)
  const thumb = externalThumbUrl(ref())
  assert.equal(thumb, 'qua-thumb://file/a1b2c3d4/media/lecture%2001.mp4')
})
