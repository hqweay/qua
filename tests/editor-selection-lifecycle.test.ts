import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bindEditorEvents, type EditorBridge } from '../src/view/editor/editor-events.ts'

for (const reason of ['mouseup', 'blur', 'pointercancel', 'dragend', 'no-button', 'secondary-only'] as const) {
  test(`拖选遇到 ${reason} 后保留最后选区，再次按下才能续选`, (t) => {
    const doc = new EventTarget()
    const win = Object.assign(new EventTarget(), { setTimeout })
    const env = {
      document: doc,
      window: win,
      MutationObserver: class { observe() {} disconnect() {} },
    }
    for (const [name, value] of Object.entries(env)) {
      const old = Object.getOwnPropertyDescriptor(globalThis, name)
      Object.defineProperty(globalThis, name, { value, configurable: true })
      t.after(() => {
        if (old) Object.defineProperty(globalThis, name, old)
        else Reflect.deleteProperty(globalThis, name)
      })
    }

    const container = Object.assign(new EventTarget(), { closest: () => null })
    const positions: number[] = []
    let selecting = false
    const dispose = bindEditorEvents({
      container, blankArea: container,
      stashMirrorForWindow() {}, stashTagNavForWindow() {},
      setPointerDown() {}, clearDropTarget() {},
      updateMouseSelect(x: number) {
        if (selecting) positions.push(x)
        return selecting
      },
      endMouseSelect() { selecting = false },
    } as unknown as EditorBridge)
    const down = () => {
      doc.dispatchEvent(Object.assign(new Event('mousedown'), { button: 0 }))
      selecting = true
    }
    const move = (clientX: number, buttons: number): boolean => {
      const e = Object.assign(new Event('mousemove', { cancelable: true }), { clientX, clientY: 0, buttons })
      doc.dispatchEvent(e)
      return e.defaultPrevented
    }
    try {
      down()
      assert.equal(move(10, 1), true)
      if (reason === 'no-button' || reason === 'secondary-only') {
        assert.equal(move(20, reason === 'no-button' ? 0 : 2), false)
      } else {
        const target = reason === 'mouseup' ? doc : win
        target.dispatchEvent(Object.assign(new Event(reason), { button: 0 }))
      }
      assert.equal(selecting, false)
      assert.equal(move(30, 0), false)
      down()
      assert.equal(move(40, 1), true)
      assert.deepEqual(positions, [10, 40])
    } finally {
      dispose()
    }
    assert.equal(move(50, 1), false)
  })
}
