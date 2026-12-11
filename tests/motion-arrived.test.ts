/**
 * `armArrivedIn`：一次入场淡入播完即摘类。
 *
 * 为什么这条值得单测：类若留着，元素每次被摘下重挂（整页重画搬一次家）动画
 * 就重播，整面从透明淡一次——在真机上读作闪烁、在断言上只是「节点还在」，
 * 探针要量到摘除次数才看得见（见 T194c 的 IME／撤销两支）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { armArrivedIn } from '../src/ui/motion.ts'

function fakeEl() {
  const classes = new Set<string>()
  const listeners = new Map<string, Set<(e: object) => void>>()
  const el = {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    addEventListener: (type: string, fn: (e: object) => void) => {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener: (type: string, fn: (e: object) => void) => listeners.get(type)?.delete(fn),
    fire: (type: string, e: object) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(e)
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  }
  return el
}

test('播完即摘：自身 arrived-in 的 animationend 之后类不在了', () => {
  const el = fakeEl()
  armArrivedIn(el as unknown as HTMLElement, 'mount-arrived')
  assert.equal(el.classList.contains('mount-arrived'), true, '边沿先挂上类')
  el.fire('animationend', { target: el, animationName: 'arrived-in' })
  assert.equal(el.classList.contains('mount-arrived'), false, '播完必须摘掉——留着会被重挂重播')
  assert.equal(el.listenerCount('animationend'), 0, '收尾后监听自己摘掉，不留常驻')
})

test('子孙冒泡的 animationend 不算数（它有自己的动画，摘早了会把淡入截在半截）', () => {
  const el = fakeEl()
  const child = {}
  armArrivedIn(el as unknown as HTMLElement, 'mount-arrived')
  el.fire('animationend', { target: child, animationName: 'arrived-in' })
  assert.equal(el.classList.contains('mount-arrived'), true, '别人的动画结束不摘本元素的类')
})

test('别的名字的动画结束也不摘（同元素上有别的入场动画时同理）', () => {
  const el = fakeEl()
  armArrivedIn(el as unknown as HTMLElement, 'queryview-arrived')
  el.fire('animationend', { target: el, animationName: 'pending-in' })
  assert.equal(el.classList.contains('queryview-arrived'), true)
})

test('animationend 永不来时超时兜底照样摘（reduced-motion 下动画根本不跑）', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const el = fakeEl()
  armArrivedIn(el as unknown as HTMLElement, 'mount-arrived')
  t.mock.timers.tick(399)
  assert.equal(el.classList.contains('mount-arrived'), true, '120ms 动画期里不摘')
  t.mock.timers.tick(1)
  assert.equal(el.classList.contains('mount-arrived'), false, '兜底时限到必须摘')
})
