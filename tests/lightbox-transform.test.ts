/**
 * **lightbox 视图变换**：缩放夹取、旋转归一化、自由平移（不夹边界）、
 * 以指针为锚缩放、适应/1:1 切换与 CSS 变换串都在这份纯函数里钉住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DRAG_THRESHOLD,
  MAX_ZOOM,
  MIN_ZOOM,
  WHEEL_ZOOM_STEP,
  ZOOM_STEP,
  clampScale,
  displayZoomPercent,
  fitLayout,
  isOneToOne,
  normalizeRotation,
  normalizeView,
  oneToOneScale,
  panBy,
  resetView,
  rotateBy,
  toggleOneToOne,
  transformCss,
  visualSize,
  zoomAt,
  zoomBy,
  type Size,
  type ViewState,
} from '../src/ui/overlay/lightbox-transform.ts'

const LARGE: Size = { width: 1600, height: 1200 }
const SMALL: Size = { width: 100, height: 50 }
const VIEW: Size = { width: 800, height: 600 }

const view = (over: Partial<ViewState> = {}): ViewState => ({ ...resetView(), ...over })

test('缩放上下限：倍率夹在 0.25x~8x，非有限值回到适应', () => {
  assert.equal(MIN_ZOOM, 0.25)
  assert.equal(MAX_ZOOM, 8)
  assert.equal(clampScale(0.01), 0.25)
  assert.equal(clampScale(100), 8)
  assert.equal(clampScale(2), 2)
  assert.equal(clampScale(Number.NaN), 1)
  assert.equal(clampScale(Number.POSITIVE_INFINITY), 1)
  assert.equal(DRAG_THRESHOLD > 0, true)
  assert.equal(WHEEL_ZOOM_STEP > 1 && ZOOM_STEP > 1, true)
})

test('旋转归一化：任意角落到 0/90/180/270，负数与整圈都收敛', () => {
  assert.equal(normalizeRotation(0), 0)
  assert.equal(normalizeRotation(90), 90)
  assert.equal(normalizeRotation(180), 180)
  assert.equal(normalizeRotation(270), 270)
  assert.equal(normalizeRotation(360), 0)
  assert.equal(normalizeRotation(-90), 270)
  assert.equal(normalizeRotation(-180), 180)
  assert.equal(normalizeRotation(-270), 90)
  assert.equal(normalizeRotation(450), 90)
  assert.equal(normalizeRotation(Number.NaN), 0)
})

test('归一化只收拾派生字段：自由平移再远也原样保留，非有限位移归零', () => {
  assert.deepEqual(normalizeView(view({ scale: 99, rotation: 450, tx: 123, ty: -45 })), {
    scale: 8,
    rotation: 90,
    tx: 123,
    ty: -45,
  })
  assert.deepEqual(normalizeView(view({ scale: 0.01, rotation: -90, tx: 99999, ty: -99999 })), {
    scale: 0.25,
    rotation: 270,
    tx: 99999,
    ty: -99999,
  })
  assert.deepEqual(normalizeView(view({ tx: Number.NaN, ty: Number.POSITIVE_INFINITY })), resetView())
})

test('适应布局：大图按舞台缩放不裁切，小图不放大；90° 按交换后的视觉矩形适配', () => {
  assert.deepEqual(fitLayout(LARGE, VIEW, 0), { width: 800, height: 600 })
  const quarter = fitLayout(LARGE, VIEW, 90)
  assert.ok(Math.abs(quarter.width - 600) < 1e-9)
  assert.ok(Math.abs(quarter.height - 450) < 1e-9)
  const rotatedVisual = visualSize(view({ rotation: 90 }), LARGE, VIEW)
  assert.ok(Math.abs(rotatedVisual.width - 450) < 1e-9)
  assert.ok(Math.abs(rotatedVisual.height - 600) < 1e-9)
  assert.deepEqual(fitLayout(SMALL, VIEW, 0), { width: 100, height: 50 })
  assert.deepEqual(visualSize(view({ rotation: 90 }), SMALL, VIEW), { width: 50, height: 100 })
  assert.deepEqual(fitLayout(LARGE, { width: 0, height: 600 }, 0), { width: 0, height: 0 })
})

test('自由平移：小图/适应倍率也能拖、任意距离都不夹取不弹回，旋转后仍可自由拖', () => {
  assert.deepEqual(panBy(resetView(), 30, 20), view({ tx: 30, ty: 20 }))
  assert.deepEqual(panBy(view({ scale: 1, rotation: 0, tx: 0, ty: 0 }), 9999, -9999), {
    scale: 1,
    rotation: 0,
    tx: 9999,
    ty: -9999,
  })
  assert.deepEqual(panBy(view(), -120, 480), view({ tx: -120, ty: 480 }))
  assert.deepEqual(panBy(view({ scale: 2, rotation: 90 }), 15, -10), {
    scale: 2,
    rotation: 90,
    tx: 15,
    ty: -10,
  })
})

test('以指针为锚缩放：锚点下的图片点保持不动，靠边也不夹取平移', () => {
  const start = view()
  const next = zoomAt(start, 2, { x: 100, y: 50 })
  assert.equal(next.scale, 2)
  assert.equal(next.tx, -100)
  assert.equal(next.ty, -50)
  const beforeX = (100 - start.tx) / start.scale
  const beforeY = (50 - start.ty) / start.scale
  const afterX = (100 - next.tx) / next.scale
  const afterY = (50 - next.ty) / next.scale
  assert.ok(Math.abs(beforeX - afterX) < 1e-9)
  assert.ok(Math.abs(beforeY - afterY) < 1e-9)

  const edge = zoomAt(start, 2, { x: 500, y: 400 })
  assert.equal(edge.tx, -500)
  assert.equal(edge.ty, -400)

  const panned = view({ tx: 200, ty: 100 })
  const zoomedPanned = zoomAt(panned, 2, { x: 0, y: 0 })
  assert.equal(zoomedPanned.tx, 400)
  assert.equal(zoomedPanned.ty, 200)

  const back = zoomBy(next, 0.5, { x: 100, y: 50 })
  assert.deepEqual(back, resetView())
  assert.equal(zoomBy(start, Number.NaN, { x: 0, y: 0 }).tx, 0)
})

test('旋转：每次 90° 归一化、保留缩放、平移回到居中；适应时旋转后仍看全', () => {
  assert.deepEqual(rotateBy(view(), 90), view({ rotation: 90 }))
  assert.deepEqual(rotateBy(view(), -90), view({ rotation: 270 }))
  assert.deepEqual(rotateBy(view({ rotation: 270 }), 90), resetView())
  const zoomed = view({ scale: 2, tx: 100, ty: 50 })
  assert.deepEqual(rotateBy(zoomed, 90), view({ scale: 2, rotation: 90 }))
  assert.deepEqual(panBy(rotateBy(view({ scale: 2 }), 90), 15, -10), view({ scale: 2, rotation: 90, tx: 15, ty: -10 }))
  const fit90 = rotateBy(view(), 90)
  assert.equal(fit90.scale, 1)
  assert.equal(fit90.tx, 0)
  assert.equal(fit90.ty, 0)
})

test('适应窗口 / 1:1：按真实像素比切换，居中并保留旋转；小图 1:1 即适应', () => {
  assert.equal(oneToOneScale(LARGE, VIEW, 0), 2)
  assert.equal(isOneToOne(view(), LARGE, VIEW), false)
  const actual = toggleOneToOne(view({ tx: 50, ty: 60 }), LARGE, VIEW)
  assert.deepEqual(actual, view({ scale: 2 }))
  assert.equal(isOneToOne(actual, LARGE, VIEW), true)
  assert.deepEqual(toggleOneToOne(actual, LARGE, VIEW), resetView())
  const rotated = toggleOneToOne(view({ rotation: 90 }), LARGE, VIEW)
  assert.equal(rotated.rotation, 90)
  assert.equal(rotated.scale, 1600 / 600)
  assert.equal(rotated.tx, 0)
  assert.equal(rotated.ty, 0)
  assert.equal(isOneToOne(rotated, LARGE, VIEW), true)
  assert.deepEqual(toggleOneToOne(rotated, LARGE, VIEW), view({ rotation: 90 }))
  assert.equal(oneToOneScale(SMALL, VIEW, 0), 1)
  assert.equal(isOneToOne(view(), SMALL, VIEW), true)
  assert.equal(oneToOneScale({ width: 20000, height: 1000 }, VIEW, 0), 8)
})

test('显示百分比：相对真实图片像素，适应时大图不足 100%，1:1 时回到 100%', () => {
  assert.equal(displayZoomPercent(view(), LARGE, VIEW), 50)
  assert.equal(displayZoomPercent(view({ scale: 2 }), LARGE, VIEW), 100)
  assert.equal(displayZoomPercent(view({ rotation: 90 }), LARGE, VIEW), 38)
  assert.equal(displayZoomPercent(view(), SMALL, VIEW), 100)
  assert.equal(displayZoomPercent(view({ scale: 2 }), SMALL, VIEW), 200)
})

test('变换串：只用 translate/rotate/scale，顺序固定且归一化/自由位移都生效', () => {
  assert.equal(transformCss(resetView()), 'translate(0px, 0px) rotate(0deg) scale(1)')
  assert.equal(
    transformCss(view({ scale: 2, rotation: 90, tx: 12.5, ty: -8 })),
    'translate(12.5px, -8px) rotate(90deg) scale(2)',
  )
  assert.equal(
    transformCss(view({ scale: 99, rotation: -90, tx: 12345, ty: Number.NaN })),
    'translate(12345px, 0px) rotate(270deg) scale(8)',
  )
})
