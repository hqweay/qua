/**
 * **媒体块的手动封面（`_poster`）**：形状、写清、引用闭包。
 *
 * 它在媒体卡上覆盖解析/站点封面；因此必须同时进入资产引用闭包（同步/GC/重画），
 * 不能只是一条没人收集的块属性。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock, POSTER_PROP, posterOf } from '../src/core/model/model.ts'
import { ASSET_TYPE } from '../src/core/model/types.ts'
import { applyPosterPatch, isPosterValue } from '../src/core/views/poster.ts'
import { parseWorkspaceValue, WORKSPACE_VERSION } from '../src/core/storage/shape.ts'
import { assetRefsOfForest } from '../src/core/sync/asset-refs.ts'
import { blockRefsAsset } from '../src/core/props/props.ts'
import { scanUnusedAssets } from '../src/core/storage/asset-gc.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'

const H = 'ab'.repeat(32)
const URL = 'https://cdn.example.com/cover.png'

test('poster：合法引用可读可写，幂等且保留其它属性', () => {
  const b = mkBlock('播客', { props: { _type: ASSET_TYPE, keep: 'x' } })
  assert.equal(posterOf(b), '')
  assert.equal(isPosterValue(H), true)
  assert.equal(isPosterValue(URL), true)
  assert.equal(isPosterValue('javascript:alert(1)'), false)
  assert.equal(isPosterValue(''), false)
  assert.equal(isPosterValue(123), false)

  assert.equal(applyPosterPatch(b, H), true)
  assert.equal(posterOf(b), H)
  assert.equal(applyPosterPatch(b, H), false, '同值不产事务')
  assert.equal(applyPosterPatch(b, URL), true)
  assert.equal(posterOf(b), URL)
  assert.equal(b.props?.keep, 'x')
  assert.equal(applyPosterPatch(b, null), true)
  assert.equal(posterOf(b), '')
  assert.equal(POSTER_PROP in (b.props ?? {}), false)
  assert.equal(applyPosterPatch(b, 'not a ref'), false, '非法引用不写')
})

test('poster：系统属性登记与落盘形状一致', () => {
  assert.equal(systemPropViolation(POSTER_PROP, H), null)
  assert.equal(systemPropViolation(POSTER_PROP, URL), null)
  assert.notEqual(systemPropViolation(POSTER_PROP, 'javascript:alert(1)'), null)
  assert.notEqual(systemPropViolation(POSTER_PROP, 1), null)

  const ok = mkBlock('播客', { props: { _type: ASSET_TYPE, [POSTER_PROP]: H } })
  const ws = { version: WORKSPACE_VERSION, blocks: [ok], activeId: ok.id, savedAt: 0 }
  assert.equal(parseWorkspaceValue(ws).status, 'ok')
  const bad = mkBlock('播客', { props: { _type: ASSET_TYPE, [POSTER_PROP]: 'file:///bad' } })
  assert.equal(parseWorkspaceValue({ ...ws, blocks: [bad] }).status, 'corrupt')
})

test('poster 进入资产引用闭包：同步/GC/重画都看见它', () => {
  const b = mkBlock('播客', { props: { _type: ASSET_TYPE, [POSTER_PROP]: H } })
  assert.equal(blockRefsAsset(b, H), true)
  assert.deepEqual(assetRefsOfForest([b]), [H])
  const scan = scanUnusedAssets([b], [{ hash: H, mime: 'image/png', size: 10, createdAt: 1 }])
  assert.equal(scan.referencedCount, 1)
  assert.equal(scan.unusedCount, 0)
})
