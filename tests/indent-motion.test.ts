/**
 * 缩进/反缩进局部动效（indent-motion）：只量受影响行、从旧视觉位滑到新布局位、
 * 连续操作从当前视觉位续上、reduced-motion 关闭、只动 transform、取 token。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { captureIndentMotion, INDENT_MOTION_ID } from '../src/view/editor/indent-motion.ts'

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
  offset = 0
  anims: FakeAnim[] = []
  calls: { keyframes: Keyframe[]; options: KeyframeAnimationOptions; anim: FakeAnim }[] = []
  rectCalls = 0
  constructor(x: number) {
    this.layoutX = x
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
    // 模拟播放中的位移：只给测试读「当前视觉位」用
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
  g.getComputedStyle = () => ({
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

test('captureIndentMotion：旧视觉位到新布局位、只动 transform、取 token 时长/曲线', () => {
  withEnv(TOKENS, false, () => {
    const el = new FakeEl(100)
    const ed = fakeEd({ a: el })
    const m = captureIndentMotion(ed, ['a'])
    el.layoutX = 80
    m.finish()
    assert.equal(el.calls.length, 1)
    const call = el.calls[0]!
    assert.equal(call.anim.id, INDENT_MOTION_ID)
    assert.equal(call.options.duration, 200)
    assert.equal(call.options.easing, 'cubic-bezier(0.16, 1, 0.3, 1)')
    assert.deepEqual(call.keyframes, [{ transform: 'translateX(20px)' }, { transform: 'translateX(0)' }])
  })
})

test('captureIndentMotion：只量传入的受影响行，不碰别的行', () => {
  withEnv(TOKENS, false, () => {
    const a = new FakeEl(100)
    const b = new FakeEl(50)
    const ed = fakeEd({ a, b })
    const m = captureIndentMotion(ed, ['a'])
    a.layoutX = 80
    b.layoutX = 30
    m.finish()
    assert.equal(a.rectCalls, 2, '捕获 + 完成后各量一次')
    assert.equal(b.rectCalls, 0, '未传入的行一次都不量')
    assert.equal(b.calls.length, 0)
  })
})

test('连续 Tab 打断：从当前视觉位续上，而不是从旧布局位重播', () => {
  withEnv(TOKENS, false, () => {
    const el = new FakeEl(100)
    const ed = fakeEd({ a: el })
    // 上一段动画正停在 layout(100) + offset(10) = 110
    const old = el.animate([{ transform: 'translateX(10px)' }, { transform: 'translateX(0)' }], { duration: 200 })
    old.id = INDENT_MOTION_ID
    const m = captureIndentMotion(ed, ['a'])
    assert.equal(old.cancelled, true, '旧动画先取消')
    el.layoutX = 80
    m.finish()
    const latest = el.calls.at(-1)!
    assert.deepEqual(latest.keyframes, [{ transform: 'translateX(30px)' }, { transform: 'translateX(0)' }], '110 → 80')
  })
})

test('reduced-motion：不产生新动画，并收掉旧动画', () => {
  withEnv(TOKENS, true, () => {
    const el = new FakeEl(100)
    const ed = fakeEd({ a: el })
    const old = el.animate([{ transform: 'translateX(10px)' }, { transform: 'translateX(0)' }], { duration: 200 })
    old.id = INDENT_MOTION_ID
    const m = captureIndentMotion(ed, ['a'])
    el.layoutX = 80
    m.finish()
    assert.equal(old.cancelled, true)
    assert.equal(el.calls.length, 1, '只有测试自己模拟的旧动画，没有新动画')
  })
})

test('秒单位 token 同样识别；缺 token 时不播', () => {
  withEnv({ '--ui-dur-2': '0.2s', '--ui-ease-out': 'ease-out' }, false, () => {
    const el = new FakeEl(100)
    const m = captureIndentMotion(fakeEd({ a: el }), ['a'])
    el.layoutX = 80
    m.finish()
    assert.equal(el.calls[0]!.options.duration, 200)
  })
  withEnv({}, false, () => {
    const el = new FakeEl(100)
    const m = captureIndentMotion(fakeEd({ a: el }), ['a'])
    el.layoutX = 80
    m.finish()
    assert.equal(el.calls.length, 0)
  })
})
