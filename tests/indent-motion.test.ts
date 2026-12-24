/**
 * 缩进/反缩进局部动效（indent-motion）：匹配真实 `.blk` padding-left 缩进契约、
 * 跨越 reconcileRows 行节点替换、只量受影响行、连续操作从当前视觉位续上、
 * reduced-motion 收掉旧动画并跳过测量与新动画、只动 transform、时长 240–280ms。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { captureIndentMotion, INDENT_MOTION_DURATION_MS, INDENT_MOTION_ID } from '../src/view/editor/indent-motion.ts'

interface RectLike {
  left: number
  width: number
  height: number
}

class FakeAnim {
  id = ''
  cancelled = false
  cancel(): void {
    this.cancelled = true
  }
}

class FakeEl {
  layoutX: number
  paddingLeft: number
  offset = 0
  anims: FakeAnim[] = []
  calls: { keyframes: Keyframe[]; options: KeyframeAnimationOptions; anim: FakeAnim }[] = []
  rectCalls = 0
  constructor(layoutX: number, paddingLeft = 0) {
    this.layoutX = layoutX
    this.paddingLeft = paddingLeft
  }
  getBoundingClientRect(): RectLike {
    this.rectCalls += 1
    return { left: this.layoutX + this.offset, width: 100, height: 20 }
  }
  getAnimations(): FakeAnim[] {
    return this.anims.filter((a) => !a.cancelled)
  }
  animate(keyframes: Keyframe[], options: KeyframeAnimationOptions): FakeAnim {
    const anim = new FakeAnim()
    const origCancel = anim.cancel.bind(anim)
    anim.cancel = () => {
      if (anim.cancelled) return
      origCancel()
      this.offset = 0
    }
    const first = keyframes[0] as { transform?: string } | undefined
    const m = /translateX\((-?[\d.]+)px\)/.exec(first?.transform ?? '')
    if (m) this.offset = Number(m[1])
    this.anims.push(anim)
    this.calls.push({ keyframes, options, anim })
    return anim
  }
}

function withEnv(
  tokens: Record<string, string>,
  reduced: boolean,
  fn: () => void,
): void {
  const g = globalThis as Record<string, unknown>
  const savedDoc = g.document
  const savedGCS = g.getComputedStyle
  const savedMM = g.matchMedia
  g.document = { documentElement: {} }
  g.getComputedStyle = (target: unknown) => ({
    paddingLeft: target instanceof FakeEl ? `${target.paddingLeft}px` : '0px',
    getPropertyValue: (name: string) => tokens[name] ?? '',
  })
  g.matchMedia = () => ({ matches: reduced })
  try {
    fn()
  } finally {
    if (savedDoc === undefined) delete g.document
    else g.document = savedDoc
    if (savedGCS === undefined) delete g.getComputedStyle
    else g.getComputedStyle = savedGCS
    if (savedMM === undefined) delete g.matchMedia
    else g.matchMedia = savedMM
  }
}

function fakeEd(els: Record<string, FakeEl>) {
  return {
    blockEl: (id: string) => (els[id] ?? null) as unknown as HTMLElement | null,
  } as unknown as Parameters<typeof captureIndentMotion>[0]
}

const TOKENS = { '--ui-dur-2': '200ms', '--ui-ease-out': 'cubic-bezier(0.16, 1, 0.3, 1)' }

test('captureIndentMotion：blk 左缘不变而 padding-left 变化（真实缩进契约）时两向生成 translateX', () => {
  withEnv(TOKENS, false, () => {
    const els: Record<string, FakeEl> = { a: new FakeEl(276, 60) }
    const ed = fakeEd(els)
    // Tab 缩进：reconcileRows 替换成新节点，layoutX 仍是 276，paddingLeft 60 → 84
    const indentM = captureIndentMotion(ed, ['a'])
    const replacedIn = new FakeEl(276, 84)
    els.a = replacedIn
    indentM.finish()
    assert.equal(replacedIn.calls.length, 1)
    const inCall = replacedIn.calls[0]!
    assert.equal(inCall.anim.id, INDENT_MOTION_ID)
    assert.equal(inCall.options.duration, INDENT_MOTION_DURATION_MS)
    assert.ok(INDENT_MOTION_DURATION_MS >= 240 && INDENT_MOTION_DURATION_MS <= 280)
    assert.equal(inCall.options.easing, 'cubic-bezier(0.16, 1, 0.3, 1)')
    assert.deepEqual(inCall.keyframes, [{ transform: 'translateX(-24px)' }, { transform: 'translateX(0)' }])

    // Shift+Tab 反缩进：动画播完回到 0 后，paddingLeft 84 → 60
    replacedIn.offset = 0
    const outdentM = captureIndentMotion(ed, ['a'])
    const replacedOut = new FakeEl(276, 60)
    els.a = replacedOut
    outdentM.finish()
    assert.equal(replacedOut.calls.length, 1)
    assert.deepEqual(replacedOut.calls[0]!.keyframes, [{ transform: 'translateX(24px)' }, { transform: 'translateX(0)' }])
  })
})

test('captureIndentMotion：只量传入的受影响行，不碰别的行', () => {
  withEnv(TOKENS, false, () => {
    const a = new FakeEl(276, 60)
    const b = new FakeEl(276, 60)
    const ed = fakeEd({ a, b })
    const m = captureIndentMotion(ed, ['a'])
    a.paddingLeft = 84
    b.paddingLeft = 84
    m.finish()
    assert.equal(a.rectCalls, 2, '捕获 + 完成后各量一次')
    assert.equal(b.rectCalls, 0, '未传入的行一次都不量')
    assert.equal(b.calls.length, 0)
  })
})

test('连续 Tab 打断：在 padding-left 递增与节点替换下从当前视觉位无跳变续上', () => {
  withEnv(TOKENS, false, () => {
    const el1 = new FakeEl(276, 84)
    const els: Record<string, FakeEl> = { a: el1 }
    // 上一段动画正停在 translateX(-10px)，视觉内容横坐标 = 276 - 10 + 84 = 350
    const old = el1.animate([{ transform: 'translateX(-10px)' }, { transform: 'translateX(0)' }], { duration: 260 })
    old.id = INDENT_MOTION_ID
    const m = captureIndentMotion(fakeEd(els), ['a'])
    assert.equal(old.cancelled, true, '旧动画先取消')
    const el2 = new FakeEl(276, 108)
    els.a = el2
    m.finish()
    // 新布局内容横坐标 = 276 + 108 = 384，需从 350 滑到 384 ⇒ translateX(-34px)
    const latest = el2.calls.at(-1)!
    assert.deepEqual(latest.keyframes, [{ transform: 'translateX(-34px)' }, { transform: 'translateX(0)' }])
  })
})

test('系统 reduced-motion 下仍保留缩进滑动反馈', () => {
  withEnv(TOKENS, true, () => {
    const el = new FakeEl(276, 60)
    const ed = fakeEd({ a: el })
    const old = el.animate([{ transform: 'translateX(-10px)' }, { transform: 'translateX(0)' }], { duration: 260 })
    old.id = INDENT_MOTION_ID
    const m = captureIndentMotion(ed, ['a'])
    el.paddingLeft = 84
    m.finish()
    assert.equal(old.cancelled, true)
    assert.equal(el.rectCalls, 2)
    assert.equal(el.calls.length, 2)
    assert.deepEqual(el.calls[1]!.keyframes, [{ transform: 'translateX(-34px)' }, { transform: 'translateX(0)' }])
  })
})

test('abort 阻止收尾补动画；缺缓动 token 时回退 ease-out', () => {
  withEnv({}, false, () => {
    const el = new FakeEl(276, 60)
    const m = captureIndentMotion(fakeEd({ a: el }), ['a'])
    el.paddingLeft = 84
    m.abort()
    m.finish()
    assert.equal(el.calls.length, 0)

    const m2 = captureIndentMotion(fakeEd({ a: el }), ['a'])
    el.paddingLeft = 108
    m2.finish()
    assert.equal(el.calls.length, 1)
    assert.equal(el.calls[0]!.options.duration, INDENT_MOTION_DURATION_MS)
    assert.equal(el.calls[0]!.options.easing, 'ease-out')
  })
})
