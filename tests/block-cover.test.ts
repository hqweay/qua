/**
 * **块封面（单主体屏根行横幅）**：模型、几何钳制、落盘归一化与 DOM/交互契约。
 *
 * 判据：
 *   · 封面来源只认块上声明的图片 asset 属性（`_cover.prop`），多值取第一枚合法图（封面）；
 *   · 来源属性被删/不是 asset/空值/图缺失或不是图时给出可恢复的 fallback，不装破图；
 *   · 高度与垂直位置（`object-position` 只动 Y）夹在合法区间，一次手势/键盘一步写回，
 *     落盘形状经 `isCoverConfig` 与 `SYSTEM_PROP_CHECKS` 同一份判据；
 *   · 只有单主体屏（`focusRootOf`）根行渲染，估高与渲染同一份判据；配置入口两宿主共用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AssetView } from '../src/core/infra/assets.ts'
import { coverDisplayForView, previewCover } from '../src/view/editor/cover-preview.ts'
import {
  BlockStore,
  COVER_DEFAULT_HEIGHT,
  COVER_DEFAULT_Y,
  COVER_HEIGHT_STEP,
  COVER_KEY_BOOST,
  COVER_MAX_HEIGHT,
  COVER_MIN_HEIGHT,
  COVER_PROP,
  COVER_Y_STEP,
  applyCoverPatch,
  applyAssetCover,
  automaticCoverPropOf,
  assetRefsWithFirst,
  canonicalCoverConfig,
  clampCoverHeight,
  clampCoverY,
  coverAssetOf,
  coverConfigOf,
  coverDisplayOf,
  coverHeightAfterDrag,
  coverHeightAfterKey,
  coverHeightOf,
  firstImageAssetOf,
  imagesFirst,
  coverSourceChoices,
  coverYAfterDrag,
  coverYAfterKey,
  coverYOf,
  fieldRows,
  focusRootOf,
  isCoverConfig,
  mkBlock,
  mkPropDef,
  type Block,
  type CoverDisplay,
  type FieldRow,
} from '../src/core/index.ts'
import { MemoryKb } from '../src/core/kb/memory.ts'
import { normalizeOrds } from '../src/core/model/order.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { visibleRowHeight } from '../src/view/editor/block-dom.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('有图优先保留两组内部次序，也不改变原始记录顺序', () => {
  const items = Object.freeze(['A', 'B', 'C', 'D', 'E'])
  assert.deepEqual(imagesFirst(items, (s) => s === 'B' || s === 'D'), ['B', 'D', 'A', 'C', 'E'])
  assert.deepEqual(imagesFirst(items, () => false), items)
  assert.deepEqual(imagesFirst(items, () => true), items)
})

const H1 = 'a'.repeat(32)
const H2 = 'b'.repeat(32)
const EXTERNAL_URL = 'https://example.com/cover.png'

const coverDef = (id = 'def-cover', label = '封面', extra: Record<string, unknown> = {}): Block =>
  mkPropDef(label, 'asset', { _format: 'image', ...extra }, id)

const textDef = (id = 'def-note', label = '备注'): Block => mkPropDef(label, 'text', {}, id)

const blockOf = (id: string, props?: Record<string, unknown>): Block => {
  const b = mkBlock(id, props ? { props } : {})
  b.id = id
  return b
}

const findOf = (...blocks: Block[]): ((id: string) => Block | undefined) => {
  const map = new Map(blocks.map((b) => [b.id, b]))
  return (id) => map.get(id)
}

const readyPng = (url: string): AssetView => ({ state: 'ready', mime: 'image/png', url })

const layoutDisplay = (b: Block, defs: Block[], views: Record<string, AssetView>) =>
  coverDisplayOf(b, findOf(...defs), (ref) => views[ref] ?? { state: 'missing' })

test('封面配置：`_cover` 形状判据、读侧归一化与越界夹取（缺省值不落盘）', () => {
  assert.equal(isCoverConfig({ prop: 'p' }), true)
  assert.equal(isCoverConfig({ prop: 'p', h: COVER_MIN_HEIGHT, y: 0 }), true)
  assert.equal(isCoverConfig({ prop: 'p', h: COVER_MAX_HEIGHT, y: 100 }), true)
  for (const bad of [
    null,
    undefined,
    'p',
    [],
    {},
    { prop: '' },
    { prop: '   ' },
    { prop: 'p', h: COVER_MIN_HEIGHT - 1 },
    { prop: 'p', h: COVER_MAX_HEIGHT + 1 },
    { prop: 'p', h: Number.NaN },
    { prop: 'p', h: '120' },
    { prop: 'p', y: -1 },
    { prop: 'p', y: 101 },
    { prop: 'p', y: Number.POSITIVE_INFINITY },
    { off: false },
    { off: true, prop: 'p' },
    { prop: 'p', extra: 1 },
  ]) {
    assert.equal(isCoverConfig(bad), false, `坏形状必须被拒：${JSON.stringify(bad)}`)
  }

  const page = blockOf('p', { [COVER_PROP]: { prop: ' p1 ', h: 999, y: -5 } })
  assert.deepEqual(coverConfigOf(page), { prop: 'p1', h: COVER_MAX_HEIGHT, y: 0 }, '读侧宽容：裁剪到合法区间并去掉首尾空白')
  assert.equal(coverHeightOf(page), COVER_MAX_HEIGHT)
  assert.equal(coverYOf(page), 0)

  const defaults = blockOf('p2', { [COVER_PROP]: { prop: 'p1', h: COVER_DEFAULT_HEIGHT, y: COVER_DEFAULT_Y } })
  assert.deepEqual(coverConfigOf(defaults), { prop: 'p1' }, '缺省高度/位置不留在归一化配置里')
  assert.equal(coverHeightOf(defaults), COVER_DEFAULT_HEIGHT)
  assert.equal(coverYOf(defaults), COVER_DEFAULT_Y)

  assert.equal(coverConfigOf(blockOf('none')), undefined)
  assert.deepEqual(coverConfigOf(blockOf('off', { [COVER_PROP]: { off: true } })), { off: true }, '显式关闭保留为配置状态')
  assert.equal(coverConfigOf(blockOf('bad', { [COVER_PROP]: { prop: '' } })), undefined)
  assert.deepEqual(canonicalCoverConfig({ prop: ' p1 ', h: 123.4, y: 88 }), { prop: 'p1', h: 123, y: 88 })

  assert.equal(systemPropViolation(COVER_PROP, { prop: 'p1', h: 120, y: 40 }), null, '系统属性判据表认 `_cover`')
  assert.notEqual(systemPropViolation(COVER_PROP, { prop: 'p1', h: 10 }), null, '越界高度在 op 发看点被拒')
})

test('封面来源：图片 asset 属性第一枚合法图为封面；坏值跳过、外链可用、多值只取第一张', () => {
  const def = coverDef()
  const page = blockOf('p', { [def.id]: ['not-a-ref', H1, H2], [COVER_PROP]: { prop: def.id, h: 260, y: 30 } })
  const ready = layoutDisplay(page, [def], { [H1]: readyPng('u1'), [H2]: readyPng('u2') })
  assert.equal(ready.state, 'ready')
  if (ready.state !== 'ready') return
  assert.equal(ready.ref, H1, '第一枚合法引用是封面，不跳到第二张')
  assert.equal(ready.count, 2)
  assert.equal(ready.url, 'u1')
  assert.equal(ready.height, 260)
  assert.equal(ready.y, 30)

  // 视图 pin 是显式指令：压过块自己的 _cover；视图不选时才沿用块来源
  assert.equal(coverAssetOf(page, def.id, findOf(def)), H1)
  assert.equal(coverAssetOf(page, 'empty-pin', findOf(def)), '', '视图显式钉了空栏：不回退到块封面或自动')
  const plain = blockOf('plain', { [def.id]: H1 })
  assert.equal(coverAssetOf(plain, def.id, findOf(def)), H1, '记录没设 _cover 时视图钉栏生效')
  assert.equal(coverAssetOf(plain, 'empty-pin', findOf(def)), '', '视图钉栏为空不回退自动')
  assert.equal(coverAssetOf(plain, H1, findOf(def)), '', '视图钉栏不是图片属性时不给图')
  const otherDef = coverDef('p-other', '另一图')
  const both = blockOf('both', { [def.id]: H1, [otherDef.id]: H2, [COVER_PROP]: { prop: def.id } })
  assert.equal(coverAssetOf(both, otherDef.id, findOf(def, otherDef)), H2, '视图显式选字段压过块自己的 _cover')
  assert.equal(coverAssetOf(both, '', findOf(def, otherDef)), H1, '视图选自动时沿用块自己的 _cover')
  const pdfDef = mkPropDef('附件', 'asset', { _format: 'file' }, 'pdf-cover') as Block
  const pdfPage = blockOf('pdf', { 'pdf-cover': H1 })
  assert.equal(coverAssetOf(pdfPage, 'pdf-cover', findOf(pdfDef)), '', '非图片格式的 asset 不作封面来源')
  const emptyRecord = blockOf('er', { [COVER_PROP]: { prop: 'empty-pin' }, [def.id]: H1, _asset: H2 })
  assert.equal(coverAssetOf(emptyRecord, '', findOf(def)), '', '视图自动时块显式选了一栏但该栏空了：不回退自动')
  assert.equal(coverAssetOf(emptyRecord, def.id, findOf(def)), H1, '视图显式选了有值的字段时按视图取')

  const firstDef = coverDef('first-image', '第一图片')
  const secondDef = coverDef('second-image', '第二图片')
  const withImages = blockOf('images', { [firstDef.id]: [H1, H2], [secondDef.id]: EXTERNAL_URL, _asset: 'body-image' })
  const imageRows = fieldRows(withImages, [firstDef, secondDef, withImages])
  assert.equal(firstImageAssetOf(imageRows), H1, '自动取属性定义顺序里首个有值图片属性的第一张')
  assert.equal(firstImageAssetOf([{ ...imageRows[0]!, filled: false }, imageRows[1]!]), EXTERNAL_URL, '首个图片属性未填时继续取下一项')
  assert.equal(firstImageAssetOf([{ ...imageRows[0]!, format: 'file' }, imageRows[1]!]), EXTERNAL_URL, '文件属性即使有值也不参与取图')
  assert.equal(firstImageAssetOf([]), '')
  assert.equal(coverAssetOf(withImages, undefined, findOf(firstDef, secondDef), H1), H1, '图片属性优先于身体槽')
  assert.equal(automaticCoverPropOf(withImages, [firstDef, secondDef, withImages]), firstDef.id, '自动来源与首个已填图片属性判据一致')
  const autoDisplay = coverDisplayOf(withImages, findOf(firstDef, secondDef), (ref) => ref === H1 ? readyPng('auto-first') : { state: 'missing' }, undefined, firstDef.id)
  assert.equal(autoDisplay.state === 'ready' ? autoDisplay.ref : '', H1, '默认自动封面使用图片属性第一张')
  assert.equal(coverAssetOf(withImages, firstDef.id, findOf(firstDef, secondDef), H2), H1, '视图显式属性优先于自动图片属性')
  const explicitEmpty = blockOf('explicit-empty', { [COVER_PROP]: { prop: 'empty-pin' }, [secondDef.id]: H2, _asset: 'body-image' })
  assert.equal(coverAssetOf(explicitEmpty, undefined, findOf(secondDef), H2), '', '块显式空来源不回退到自动图片属性')
  const emptyDef = coverDef('empty-pin')
  const emptyAuto = coverDisplayOf(explicitEmpty, findOf(emptyDef, secondDef), () => readyPng('wrong'), undefined, secondDef.id)
  assert.equal(emptyAuto.state === 'fallback' ? emptyAuto.reason : '', 'empty', '显式空来源不回退到自动首图')

  const disabled = blockOf('disabled', { [firstDef.id]: [H1], [COVER_PROP]: { off: true } })
  assert.equal(coverDisplayOf(disabled, findOf(firstDef), () => readyPng('u'), undefined, firstDef.id).state, 'none', '显式关闭压住默认首图')
  assert.equal(coverAssetOf(disabled, '', findOf(firstDef), H1), '', '关闭也作用于画廊自动来源')
  assert.equal(coverAssetOf(disabled, firstDef.id, findOf(firstDef)), H1, '画廊视图显式钉栏保留独立优先级')
  assert.equal(applyCoverPatch(disabled, { enabled: true }), true, '重新启用自动首图')
  assert.equal(coverDisplayOf(disabled, findOf(firstDef), () => readyPng('u'), undefined, firstDef.id).state, 'ready', '重新开启后由块数据恢复自动封面')

  const external = blockOf('p', { [def.id]: EXTERNAL_URL, [COVER_PROP]: { prop: def.id } })
  const ext = layoutDisplay(external, [def], { [EXTERNAL_URL]: { state: 'ready', url: EXTERNAL_URL } })
  assert.equal(ext.state, 'ready', '外链作为 asset 引用可直接作封面')
  if (ext.state === 'ready') assert.equal(ext.url, EXTERNAL_URL)
})

test('封面回退：来源属性被删/非 asset/空值/在途/缺失/不可用/非图各有明确呈现', () => {
  const def = coverDef('def-cover', '封面')
  const text = textDef('def-note', '备注')
  const onProp = (prop: string) => blockOf('p', { [prop]: H1, [COVER_PROP]: { prop } })

  const dangling = layoutDisplay(onProp('gone'), [def], { [H1]: readyPng('u1') })
  assert.deepEqual(
    { state: dangling.state, reason: dangling.state === 'fallback' ? dangling.reason : '', prop: dangling.state === 'fallback' ? dangling.prop : '' },
    { state: 'fallback', reason: 'dangling', prop: 'gone' },
    '属性定义被删（或查不到）⇒ 可恢复提示，不静默拿旧值冒充',
  )

  const deletedDef = { ...def, props: { ...(def.props ?? {}), _deletedAt: 1 } }
  const deleted = layoutDisplay(onProp(def.id), [deletedDef], { [H1]: readyPng('u1') })
  assert.equal(deleted.state === 'fallback' ? deleted.reason : '', 'dangling', '进了回收站的来源属性同样按失效处理')

  const notAsset = blockOf('p', { [text.id]: 'hello', [COVER_PROP]: { prop: text.id } })
  const notAssetShown = layoutDisplay(notAsset, [text], { [H1]: readyPng('u1') })
  assert.equal(notAssetShown.state === 'fallback' ? notAssetShown.reason : '', 'not-asset')

  const empty = layoutDisplay(blockOf('p', { [COVER_PROP]: { prop: def.id } }), [def], {})
  assert.equal(empty.state === 'fallback' ? empty.reason : '', 'empty')

  const pending = layoutDisplay(onProp(def.id), [def], { [H1]: { state: 'pending' } })
  assert.equal(pending.state, 'pending')
  if (pending.state === 'pending') {
    assert.equal(pending.height, COVER_DEFAULT_HEIGHT)
    assert.equal(pending.y, COVER_DEFAULT_Y)
  }

  const missing = layoutDisplay(onProp(def.id), [def], { [H1]: { state: 'missing' } })
  assert.equal(missing.state === 'fallback' ? missing.reason : '', 'missing')

  const unavailable = layoutDisplay(onProp(def.id), [def], { [H1]: { state: 'unavailable' } })
  assert.equal(unavailable.state === 'fallback' ? unavailable.reason : '', 'unavailable')

  const pdf = layoutDisplay(onProp(def.id), [def], { [H1]: { state: 'ready', mime: 'application/pdf', url: 'u' } })
  assert.equal(pdf.state === 'fallback' ? pdf.reason : '', 'not-image', '非图片字节不当封面')

  assert.equal(coverDisplayOf(blockOf('plain'), findOf(def), () => ({ state: 'ready', url: 'u' })).state, 'none')
})

test('拖拽预览：封面层拥有按块＋属性的临时首图覆盖，值控件只上报与清除', () => {
  const def = coverDef('p1', '图集')
  const page = blockOf('b1', { _cover: { prop: 'p1' }, p1: [H1, H2] })
  const find = findOf(def, page)
  const refView = (ref: string): AssetView =>
    ref === H1 ? readyPng('u-a') : ref === H2 ? readyPng('u-b') : { state: 'missing' }
  const refOf = (d: CoverDisplay): string => (d.state === 'ready' ? d.ref : '')
  assert.equal(refOf(coverDisplayForView(page, find, refView)), H1)
  previewCover('b1', 'p1', H2)
  assert.equal(refOf(coverDisplayForView(page, find, refView)), H2, '预览覆盖注入封面判据')
  assert.deepEqual(page.props?.p1, [H1, H2], '模型值未被预览改写')
  previewCover('b1', 'other', undefined)
  assert.equal(refOf(coverDisplayForView(page, find, refView)), H2, '清别的属性不影响本来源预览')
  previewCover('b1', 'p1', undefined)
  assert.equal(refOf(coverDisplayForView(page, find, refView)), H1, '结束后回到模型首张')
})

test('封面来源候选：只列块上声明的图片 asset 属性（带首图与张数）', () => {
  const def = coverDef()
  const text = textDef()
  const fileDef = mkPropDef('附件', 'asset', { _format: 'file' }, 'def-file')
  const tag = mkBlock('番剧')
  tag.id = 'tag'
  tag.props = { _aliases: ['番剧'], _lists: ['tag'], _fieldDefs: [def.id, text.id, fileDef.id] }
  const page = blockOf('p', { _tags: ['tag'], [def.id]: [H1, H2], [text.id]: 'x', [fileDef.id]: H1 })
  tag.props[def.id] = H2
  const rows: readonly FieldRow[] = fieldRows(page, [tag, def, text, fileDef, page])
  const choices = coverSourceChoices(page, rows)
  assert.deepEqual(choices, [{ propId: def.id, label: '封面', count: 2, ref: H1 }], '非图片附件与文本栏不进封面来源')
  assert.equal(automaticCoverPropOf(page, [tag, def, text, fileDef, page]), def.id, '自动来源由标签声明的成员字段决定')
  const tagValueDisplay = coverDisplayOf(page, findOf(tag, def, text, fileDef), (ref) => readyPng(ref), undefined, automaticCoverPropOf(page, [tag, def, text, fileDef, page]))
  assert.equal(tagValueDisplay.state === 'ready' ? tagValueDisplay.ref : '', H1, '标签自身的字段值不扩散；成员值 H1 才是封面')
})

test('设为封面：被点图片移至首位、其余顺序保留，撤销恢复值与来源', () => {
  const def = coverDef('picked-image', '图片')
  const page = blockOf('picked-page', { [def.id]: [H1, H2, EXTERNAL_URL] })
  assert.deepEqual(assetRefsWithFirst(page.props?.[def.id], EXTERNAL_URL), [EXTERNAL_URL, H1, H2])
  assert.equal(applyAssetCover(page, def.id, EXTERNAL_URL), true)
  assert.deepEqual(page.props?.[def.id], [EXTERNAL_URL, H1, H2])
  assert.deepEqual(coverConfigOf(page), { prop: def.id })
  assert.equal(applyAssetCover(page, def.id, EXTERNAL_URL), false, '重复选同一首图与来源是幂等空操作')

  const undoPage = blockOf('undo-page', { [def.id]: [H1, H2, EXTERNAL_URL] })
  const store = new BlockStore([undoPage])
  const kb = new MemoryKb(store)
  const tx = kb.tx((write) => write.patch(undoPage.id, (live) => { applyAssetCover(live, def.id, H2) }))
  store.record(tx.undo, null, 'other', 1)
  assert.deepEqual(store.find(undoPage.id)?.props?.[def.id], [H2, H1, EXTERNAL_URL])
  assert.deepEqual(coverConfigOf(store.find(undoPage.id)), { prop: def.id })
  store.undo('test', null)
  assert.deepEqual(store.find(undoPage.id)?.props?.[def.id], [H1, H2, EXTERNAL_URL], '撤销恢复原值顺序')
  assert.equal(store.find(undoPage.id)?.props?.[COVER_PROP], undefined, '同一步撤销也恢复来源设置')
})

test('封面几何：高度/垂直位置夹取；拖拽只看纵向；键盘方向键与 Shift 加速', () => {
  assert.equal(clampCoverHeight(10), COVER_MIN_HEIGHT)
  assert.equal(clampCoverHeight(9999), COVER_MAX_HEIGHT)
  assert.equal(clampCoverHeight(Number.NaN), COVER_DEFAULT_HEIGHT)
  assert.equal(clampCoverHeight(200.6), 201)
  assert.equal(clampCoverY(-5), 0)
  assert.equal(clampCoverY(105), 100)
  assert.equal(clampCoverY(Number.NaN), COVER_DEFAULT_Y)

  assert.equal(coverHeightAfterDrag(200, 50), 250, '向下拉大')
  assert.equal(coverHeightAfterDrag(200, -50), 150, '向上缩小')
  assert.equal(coverHeightAfterDrag(COVER_MAX_HEIGHT - 10, 100), COVER_MAX_HEIGHT, '上限钳制')
  assert.equal(coverHeightAfterDrag(COVER_MIN_HEIGHT + 10, -100), COVER_MIN_HEIGHT, '下限钳制')
  assert.equal(coverHeightAfterDrag(200, Number.NaN), 200)

  assert.equal(coverYAfterDrag(50, 0, 200), 50)
  assert.equal(coverYAfterDrag(50, 50, 200), 25, '图片向下拉 1/4 高 ⇒ Y 减小 25（露上部）')
  assert.equal(coverYAfterDrag(50, -50, 200), 75, '图片向上拉 ⇒ Y 增大（露下部）')
  assert.equal(coverYAfterDrag(50, 9999, 200), 0, '夹到 0')
  assert.equal(coverYAfterDrag(50, -9999, 200), 100, '夹到 100')
  assert.equal(coverYAfterDrag(50, 80, 0), 50, '高度非法时不跳位')

  assert.equal(coverHeightAfterKey(200, 'ArrowDown'), 200 + COVER_HEIGHT_STEP)
  assert.equal(coverHeightAfterKey(200, 'ArrowUp'), 200 - COVER_HEIGHT_STEP)
  assert.equal(coverHeightAfterKey(200, 'ArrowDown', true), 200 + COVER_HEIGHT_STEP * COVER_KEY_BOOST)
  assert.equal(coverHeightAfterKey(COVER_MAX_HEIGHT, 'ArrowDown'), COVER_MAX_HEIGHT)
  assert.equal(coverHeightAfterKey(200, 'Home'), null)

  assert.equal(coverYAfterKey(50, 'ArrowUp'), 50 - COVER_Y_STEP)
  assert.equal(coverYAfterKey(50, 'ArrowDown'), 50 + COVER_Y_STEP)
  assert.equal(coverYAfterKey(50, 'ArrowDown', true), 50 + COVER_Y_STEP * COVER_KEY_BOOST)
  assert.equal(coverYAfterKey(0, 'ArrowUp'), 0)
  assert.equal(coverYAfterKey(100, 'ArrowDown'), 100)
  assert.equal(coverYAfterKey(50, 'PageDown'), null)
})

test('封面固化：applyCoverPatch 归一化/保留高度与位置/清键；经事务产出系统属性 op', () => {
  const only = blockOf('p', { [COVER_PROP]: { prop: 'p1' } })
  assert.equal(applyCoverPatch(only, { prop: null }), true)
  assert.equal(only.props, undefined, '只带封面的属性袋清空后不留空对象')

  const b = blockOf('p', { keep: 'x' })
  assert.equal(applyCoverPatch(b, { prop: 'p1' }), true)
  assert.deepEqual(b.props?.[COVER_PROP], { prop: 'p1' })
  assert.equal(applyCoverPatch(b, { prop: 'p1' }), false, '幂等：没变不写')
  assert.equal(applyCoverPatch(b, { height: 260 }), true)
  assert.deepEqual(b.props?.[COVER_PROP], { prop: 'p1', h: 260 })
  assert.equal(applyCoverPatch(b, { y: 35 }), true)
  assert.deepEqual(b.props?.[COVER_PROP], { prop: 'p1', h: 260, y: 35 })
  assert.equal(applyCoverPatch(b, { prop: 'p2' }), true)
  assert.deepEqual(b.props?.[COVER_PROP], { prop: 'p2', h: 260, y: 35 }, '切换来源属性保留已固化的高度/位置')
  assert.equal(applyCoverPatch(b, { height: 9999 }), true)
  assert.equal((b.props?.[COVER_PROP] as { h?: number } | undefined)?.h, COVER_MAX_HEIGHT, '越界高度写入时夹取')
  assert.equal(applyCoverPatch(b, { height: COVER_MAX_HEIGHT }), false)
  assert.equal(applyCoverPatch(b, { height: COVER_DEFAULT_HEIGHT }), true)
  assert.equal('h' in ((b.props?.[COVER_PROP] as object) ?? {}), false, '回到缺省高度不落盘')
  assert.equal(applyCoverPatch(b, { y: COVER_DEFAULT_Y }), true)
  assert.deepEqual(b.props?.[COVER_PROP], { prop: 'p2' }, '缺省位置不落盘')
  assert.equal(applyCoverPatch(b, { prop: null }), true)
  assert.equal(COVER_PROP in (b.props ?? {}), false)
  assert.equal(b.props?.keep, 'x', '别的属性原样保留')
  assert.equal(applyCoverPatch(b, { height: 300 }), true, '自动封面可持久化用户调过的高度')
  assert.deepEqual(b.props?.[COVER_PROP], { h: 300 }, '自动来源只记录几何，不钉住属性')
  assert.equal(applyCoverPatch(b, { height: COVER_DEFAULT_HEIGHT }), true)
  assert.equal(b.props?.[COVER_PROP], undefined, '自动来源的几何回缺省时不留空配置')

  // 真实事务：写入产生 `_cover` prop op，且通过系统属性判据
  const def = coverDef('p1')
  const page = blockOf('page')
  const forest = [def, page]
  normalizeOrds(forest)
  const kb = new MemoryKb(new BlockStore(forest), { now: () => 1000 })
  const r = kb.tx((tx) => {
    tx.patch(page.id, (x) => {
      assert.equal(applyCoverPatch(x, { prop: 'p1', height: 240, y: 20 }), true)
    })
  })
  const coverOps = r.ops.filter((o) => o.e === 'prop' && o.name === COVER_PROP)
  assert.equal(coverOps.length, 1)
  assert.deepEqual((coverOps[0] as { value: unknown }).value, { prop: 'p1', h: 240, y: 20 })
  assert.deepEqual(kb.get(page.id)?.props?.[COVER_PROP], { prop: 'p1', h: 240, y: 20 })
  assert.equal(isCoverConfig(kb.get(page.id)?.props?.[COVER_PROP]), true)
})

test('封面只对单主体屏根行显示：渲染与虚拟化估高同源，不进入静态投影', () => {
  // 装载形状判据：单根才是主体屏
  const a = blockOf('a')
  const c = blockOf('c')
  assert.equal(focusRootOf([a]), 'a')
  assert.equal(focusRootOf([a, c]), undefined)
  assert.equal(
    visibleRowHeight(a, 0, false, 0, 0, false, false, 240),
    visibleRowHeight(a) + 240,
    '封面占位直接加进行高估算（与渲染同一份高度）',
  )

  const renderOps = read('src/view/editor/render-ops.ts')
  const viewCards = read('src/ui/views/view-cards.ts')
  const blockDom = read('src/view/editor/block-dom.ts')
  const coverDom = read('src/view/editor/cover-dom.ts')

  assert.match(
    renderOps,
    /private isSubjectRoot\(r: VisibleRow\): boolean \{\s*\n\s*return this\.ed\.focusSurface && r\.depth === 0 && this\.subjectRootRow\(r\.block\.id\) && !isJournalBlock\(r\.block\)/,
    '只有中心聚焦面 + 深度 0 + focusRootOf 根行、且不是日记日期根才挂封面',
  )
  assert.match(renderOps, /const subjectRoot = this\.isSubjectRoot\(r\)/, '渲染与估高共用同一份主体根判据')
  assert.match(
    renderOps,
    /const autoProp = automaticCoverPropOf\(r\.block, this\.ed\.store\.blocks, this\.deriveOf\(\)\)\s*\n\s*const display = coverDisplayForView\(r\.block, \(id\) => this\.ed\.store\.find\(id\), assetRefView, autoProp\)\s*\n\s*return coverRowHeightOf\(display\)/,
    '虚拟化估高与渲染共用封面判据/coverRowHeightOf（含拖拽预览覆盖）',
  )
  assert.match(renderOps, /\/\/ 封面（含与标题行的间距）；只在单主体屏根行[\s\S]*?this\.subjectCoverHeight\(r\)/, 'rowHeight 把封面高度算进占位')
  assert.match(renderOps, /'blk-cover'[\s\S]*?ROW_CHROME_CLASSES|ROW_CHROME_CLASSES = \[[\s\S]*?'blk-cover'/, '锚点行换回判据把封面壳算进结构件')
  assert.match(renderOps, /\.\.\.\(subjectRoot && cover \? \{ subjectRoot: true, cover \} : \{\}\)/, '封面钩子只在主体根行传入')

  assert.match(blockDom, /if \(opts\.subjectRoot && opts\.cover\) \{/, '渲染层只在显式主体根行 + 有封面钩子时建封面')
  assert.match(blockDom, /const cover = makeBlockCoverEl\(b, hooks\)[\s\S]*?el\.dataset\.cover = '1'/, '有封面配置才打 data-cover')
  assert.match(blockDom, /ALLOWED_ROW_CHILDREN: ReadonlySet<string> = new Set\(\[\s*\n\s*'blk-cover',/, '封面登记进行 DOM 白名单，收光标不被当游离节点删掉')
  assert.match(blockDom, /export function visibleRowHeight\([\s\S]*?coverHeight = 0,/, 'visibleRowHeight 接封面估高参数')
  assert.match(blockDom, /coverHeight \+\s*\n\s*\(aliasHead \+ extraHeads\)/, '估高把封面加进总高')
  assert.doesNotMatch(read('src/ui/block-ui/block-rows.ts'), /blk-cover|makeBlockCoverEl|coverDisplayOf/, '静态投影/卡片行不吃根行封面')
  assert.match(viewCards, /const config = coverConfigOf\(r\.block\)[\s\S]*?if \(config\?\.off === true\) return ''\s*\n\s*return this\.firstImageProps/, '显式关闭压住普通块卡自动首图')
  assert.doesNotMatch(coverDom, /focusRootOf|doc\.roots/, '封面层不自己判断主体屏；角色由 render-ops 给')
})

test('封面 DOM/交互契约：底部粗短横线手柄、纵向拖拽、键盘可达、可恢复 fallback', () => {
  const coverDom = read('src/view/editor/cover-dom.ts')
  const blocksCss = read('src/styles/blocks.css')

  // DOM + 无障碍
  assert.match(coverDom, /root\.className = 'blk-cover'/, '封面根节点契约类名')
  assert.match(coverDom, /root\.contentEditable = 'false'[\s\S]*?root\.setAttribute\(EDIT_ISLAND_ATTR, '1'\)/, '封面是编辑岛：不落光标、不抢外层编辑器焦点')
  assert.match(coverDom, /frame\.className = 'blk-cover-frame'[\s\S]*?frame\.tabIndex = 0[\s\S]*?frame\.dataset\.rowFocus = 'cover-frame'/, '图片框可键盘聚焦，并在行重画后保住焦点')
  assert.match(coverDom, /img\.className = 'blk-cover-img'[\s\S]*?img\.draggable = false[\s\S]*?img\.style\.objectPosition = `50% \$\{display\.y\}%`/, '图片不可原生拖拽，object-position 只设垂直百分比')
  assert.match(coverDom, /handle\.className = 'blk-cover-resize'[\s\S]*?handle\.dataset\.rowFocus = 'cover-resize'[\s\S]*?setAttribute\('role', 'separator'\)[\s\S]*?aria-orientation[\s\S]*?aria-valuemin[\s\S]*?aria-valuemax[\s\S]*?aria-valuenow/, '底部手柄是带 aria 值的水平 separator')
  assert.match(coverDom, /bar\.className = 'blk-cover-resize-bar'/, '手柄中间那根粗短横线')

  // 拖拽：实时改 DOM、松手才提交、取消还原；只读 clientY
  assert.match(coverDom, /handle\.addEventListener\('pointerdown'[\s\S]*?handle\.setPointerCapture\?\.\(e\.pointerId\)/, '高度手柄按住捕获指针')
  assert.match(coverDom, /handle\.addEventListener\('pointermove'[\s\S]*?coverHeightAfterDrag\(hDrag\.startH, dy\)/, '高度拖拽实时计算并钳制')
  assert.match(coverDom, /handle\.addEventListener\('pointerup'[\s\S]*?handle\.addEventListener\('pointercancel'/, '松手提交、pointercancel 还原')
  assert.match(coverDom, /const applyHeightDom = [\s\S]*?root\.style\.height = CSS\.px\(h\)\.toString\(\)[\s\S]*?setOuter\(h \+ COVER_GAP_H\)/, '拖拽中只改封面自身高度与行占位变量')
  assert.match(coverDom, /frame\.addEventListener\('pointerdown'[\s\S]*?frame\.addEventListener\('pointermove'[\s\S]*?coverYAfterDrag\(yDrag\.startY, dy, boxH\)/, '封面图拖拽按纵向位移换算 Y')
  assert.match(coverDom, /frame\.addEventListener\('pointerup'[\s\S]*?frame\.addEventListener\('pointercancel'/, '垂直位置松手提交、取消还原')
  assert.doesNotMatch(coverDom, /clientX/, '封面拖拽完全不读横向坐标，只改垂直位置')
  assert.match(coverDom, /if \(d\.moved && curH !== d\.startH\) hooks\.commitHeight\?\.\(curH\)/, '高度没动不写库')
  assert.match(coverDom, /if \(d\.moved && curY !== d\.startY\) hooks\.commitY\?\.\(curY\)/, '位置没动不写库')

  // 键盘：方向键 + Shift 加速 + 阻止冒泡（不触发编辑器方向键）
  assert.match(coverDom, /handle\.addEventListener\('keydown'[\s\S]*?coverHeightAfterKey\(curH, e\.key, e\.shiftKey\)[\s\S]*?hooks\.commitHeight\?\.\(next\)/, '高度手柄方向键调整并写回')
  assert.match(coverDom, /frame\.addEventListener\('keydown'[\s\S]*?coverYAfterKey\(curY, e\.key, e\.shiftKey\)[\s\S]*?hooks\.commitY\?\.\(next\)/, '封面框方向键调整垂直位置并写回')
  assert.match(coverDom, /e\.preventDefault\(\)\s*\n\s*e\.stopPropagation\(\)/, '封面按键不冒泡成正文命令')
  assert.match(
    read('src/view/editor/render-ops.ts'),
    /activeEl\.dataset\.rowFocus[\s\S]*?\[data-row-focus="\$\{CSS\.escape\(rowFocusKey\)\}"\][\s\S]*?\.focus\(\{ preventScroll: true \}\)/,
    '写回重画整行后把焦点交回新的封面控件（方向键可连按）',
  )

  // 图片失效回退：内部资产上锁并本地换 fallback；fallback 可设置/移除
  assert.match(coverDom, /img\.addEventListener\(\s*'error'[\s\S]*?assetRefKindOf\(display\.ref\) === 'internal'[\s\S]*?hooks\.onAssetError\?\.\(display\.ref\)[\s\S]*?fillFallback\('missing'\)/, '破图上锁缺失并退回可恢复提示')
  assert.match(coverDom, /className = 'blk-cover blk-cover-fallback'/, 'fallback 轻提示根')
  assert.match(coverDom, /action\('configure', t\('ui\.cover\.configure'\)[\s\S]*?action\('clear', t\('ui\.cover\.clear'\)/, 'fallback 提供设置/移除封面入口')
  assert.match(coverDom, /case 'dangling':\s*\n\s*return t\('ui\.cover\.fallback\.dangling'\)/, '回退文案走字典')
  assert.doesNotMatch(coverDom, /--c-|innerHTML|insertAdjacentHTML/, '只用 DOM API 与语义 token')

  // 样式：hover 底部浮出、居中粗短横线、焦点样式、触屏常驻、减动效、圆角 token
  assert.match(blocksCss, /\.blk\[data-cover='1'\]\s*\{[^}]*flex-wrap:\s*wrap;[^}]*row-gap:\s*var\(--ui-gap-1\);/, '根行折行让封面独占一行')
  assert.match(blocksCss, /\.blk-cover\s*\{[^}]*flex:\s*0 0 100%;[^}]*margin-bottom:\s*var\(--ui-gap-4\);/, '封面占内容整宽并与标题留气口')
  assert.match(blocksCss, /\.blk-cover-frame\s*\{[^}]*height:\s*100%;[^}]*overflow:\s*hidden;[^}]*border-radius:\s*var\(--ui-radius-lg\);/, '圆角走语义 token、裁切溢出')
  assert.match(blocksCss, /\.blk-cover-frame:focus-visible\s*\{[^}]*box-shadow:\s*var\(--ui-focus-ring\);/, '封面框焦点样式（统一灰环）')
  assert.match(blocksCss, /\.blk-cover-img\s*\{[^}]*object-fit:\s*cover;[^}]*object-position:\s*50% 50%;/, '图片 cover 裁切，垂直位置默认居中')
  assert.match(blocksCss, /\.blk-cover-resize\s*\{[^}]*bottom:\s*0;[^}]*justify-content:\s*center;[^}]*opacity:\s*0;/, '手柄默认藏')
  assert.match(blocksCss, /\.blk-cover-resize:hover,\s*\n\.blk-cover-resize:focus-visible,\s*\n\.blk-cover\[data-cover-dragging='height'\] \.blk-cover-resize\s*\{[^}]*opacity:\s*1;/, '悬停底部/键盘聚焦/拖拽中显形')
  assert.match(blocksCss, /\.blk-cover-resize-bar\s*\{[^}]*width:\s*48px;[^}]*height:\s*4px;[^}]*border-radius:\s*var\(--ui-radius-pill\);/, '居中较粗短横线手柄')
  assert.match(blocksCss, /\.blk-cover-resize:focus-visible \.blk-cover-resize-bar\s*\{[^}]*outline:\s*2px solid var\(--ui-focus-ring-color\)/, '手柄键盘焦点样式（统一灰环）')
  assert.match(blocksCss, /@media \(hover: none\)\s*\{\s*\.blk-cover-resize\s*\{[^}]*opacity:\s*var\(--ui-soft\);/, '触屏没有 hover 时常驻手柄')
  assert.match(blocksCss, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.blk-cover-resize\s*\{\s*transition:\s*none;/, '减动效去过渡')
  assert.match(blocksCss, /\.blk \.rail-self\s*\{[^}]*top:\s*calc\(var\(--rail-start-inset, 0px\) \+ var\(--cover-h, 0px\) \+ var\(--head-rows/, '根行延续段跨过封面与标题，同时保留派生根导轨 inset 的零回退')
  assert.doesNotMatch(blocksCss, /\.blk-cover[^{]*\{[^}]*var\(--c-/, '封面样式只用 --ui-* 语义 token')
})

test('封面接线：属性缩略图右键设为封面，原子设置所点图片与属性来源', () => {
  const blockProps = read('src/app/wiring/block-props.ts')
  const editorEvents = read('src/app/wiring/editor-events.ts')
  const ports = read('src/core/infra/ports.ts')
  const main = read('src/main.ts')
  const coverConfig = read('src/ui/block-ui/cover-config.ts')
  const valueEditor = read('src/ui/block-ui/value-editor.ts')
  const panels = read('src/app/wiring/panels.ts')
  const blockConfig = read('src/ui/block-ui/block-config.ts')
  const properties = read('src/ui/block-ui/properties.ts')

  assert.match(blockProps, /function setBlockCover\(target: BlockTarget, patch: CoverPatch\): boolean \{[\s\S]*?commitBlockEdits\(ids, \(tx, b\) => \{[\s\S]*?applyCoverPatch\(probe, patch\)[\s\S]*?tx\.patch\(b\.id, \(x\) => \{\s*\n\s*applyCoverPatch\(x, patch\)/, '封面写回走 commitBlockEdits（一笔事务、一步撤销、重画与落盘排期）')
  assert.match(blockProps, /setBlockIcon,\s*\n\s*setBlockCover,/, 'setupBlockProps 导出 setBlockCover')
  assert.match(ports, /setBlockCover\(blockId: BlockTarget, patch: CoverPatch\): boolean/, 'App 门面声明 setBlockCover')
  assert.match(main, /setBlockCover: \(blockId, patch\) => setBlockCover\(blockId, patch\)/, '装配层实现 App.setBlockCover')
  assert.match(editorEvents, /coverHeight: \(blockId, height\) => \{\s*\n\s*getApp\(\)\.setBlockCover\(blockId, \{ height \}\)\s*\n\s*\}/, '高度松手提交回 `_cover.h`')
  assert.match(editorEvents, /coverY: \(blockId, y\) => \{\s*\n\s*getApp\(\)\.setBlockCover\(blockId, \{ y \}\)\s*\n\s*\}/, '位置松手提交回 `_cover.y`')
  assert.match(editorEvents, /coverClear: \(blockId\) => \{\s*\n\s*getApp\(\)\.setBlockCover\(blockId, \{ enabled: false \}\)\s*\n\s*\}/, '移除封面显式关闭自动来源')
  assert.match(editorEvents, /coverConfigure: \(blockId, anchor\) => \{\s*\n\s*getApp\(\)\.openBlockConfig\(blockId, \{ anchor \}\)\s*\n\s*\}/, '设置封面开既有块配置弹窗')

  assert.match(coverConfig, /coverSourceChoices\(b, ctx\.kb\.fieldsOf\(b\.id\)\)/, '候选来源来自块自己的字段派生（与属性面板同一批栏）')
  assert.match(coverConfig, /if \(!b \|\| isJournalBlock\(b\)\) return \[\]/, '日记日期根不提供封面配置')
  assert.match(coverConfig, /scopeSegment\('cover-source', t\('ui\.cover\.source'\)[\s\S]*?ctx\.write\(\(\) => \{\s*\n\s*applyCoverPatch\(live, picked === '__qua_cover_off__' \? \{ enabled: false \} : picked === '' \? \{ prop: null, enabled: true \} : \{ prop: picked \}\)/, '自动、关闭与手选走既有写入路径')
  assert.match(coverConfig, /t\('ui\.cover\.sourceMissing'\)/, '来源属性失效时仍显示并可选其它/清除')
  assert.match(coverConfig, /t\('ui\.cover\.multiHint', \{ count: activeChoice\.count \}\)/, '多图明确提示第一张作封面')
  assert.match(coverConfig, /t\('ui\.cover\.noImageProp'\)/, '没有图片属性时给出说明而不是空控件')
  assert.doesNotMatch(coverConfig, /innerHTML|prop-asset-thumb|prop-asset/, '不重做属性面板图片缩略图（保留给属性面板分支）')

  assert.match(blockConfig, /if \(!isJournalBlock\(b\)\) host\.appendChild\(section\(t\('ui\.cover\.title'\), coverConfigContent\(ctx\)\)\)/, '块配置弹窗有封面段，日记日期根不显示')
  assert.match(properties, /section\.append\(\.\.\.coverRows\(this\.cfg\(target\)\)\)/, '属性面板的块配置段共用同一份封面行')
  assert.match(valueEditor, /ownerId && isImageAssetRow\(row\) && deps\?\.assetContextMenu/, '仅属性面板的图片属性缩略图接右键菜单')
  assert.match(valueEditor, /assetContextMenu\?\.\(ownerId, row\.propId, ref, thumb\)/, '右键传入所属块、来源属性与被点图片')
  assert.match(panels, /assetContextMenu: \(blockId, propId, ref, trigger\) => \{[\s\S]*?app\.setAssetCover\(blockId, propId, ref\)/, '「设为封面」原子选择被点图片并设置属性来源')
  assert.match(read('src/styles/blocks.css'), /\.prop-cover-hint\s*\{/, '封面来源行沿用 .prop-* 行契约')
  assert.match(read('src/styles/overlays.css'), /\.block-config \.dye-scope,\s*\n\.block-config \.ref-expand,\s*\n\.block-config \.cover-config\s*\{/, '弹窗里的封面段与既有配置段同一密度')
})
