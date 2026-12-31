/**
 * **行身体实例缓存**（`view/editor/row-bodies.ts`）的纯逻辑单测。
 *
 * 它守的是「行重画不重建 ViewHost」这条判据：外来编辑（右槽敲字…）会让整屏行
 * 重建，行内查询体若随之销毁重建，冻结成员被静默重算、stale 清零、滚动丢失。
 * 用假对象驱动（不需要 DOM）：缓存只调 `into.appendChild(root)` 与 `dispose()`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkBlock } from '../src/core/index.ts'
import { createRowBodyCache } from '../src/view/editor/row-bodies.ts'

/** 假容器：只记 appendChild 收到过哪些 root */
const fakeInto = (): { appendChild: (r: unknown) => void; got: unknown[] } => {
  const got: unknown[] = []
  return { appendChild: (r) => void got.push(r), got }
}

const tick = () => new Promise<void>((resolve) => queueMicrotask(resolve))

test('行重画（先 dispose、同一任务里重新 open）不重建实例：DOM 搬进新容器，实例不拆', async () => {
  const calls = { mounts: 0, disposals: 0 }
  const root = { tag: 'root' }
  // 首挂的落容器由 mount 工厂负责（`mountBlockView` 自己 appendChild）；缓存只管搬家
  const cache = createRowBodyCache((_b, into) => {
    calls.mounts++
    ;(into as unknown as { appendChild: (r: unknown) => void }).appendChild(root)
    return { root: root as HTMLElement, dispose: () => void calls.disposals++ }
  })
  const b = mkBlock('查询')
  const into1 = fakeInto()
  const dispose1 = cache(b, into1 as HTMLElement)
  assert.equal(calls.mounts, 1)
  assert.deepEqual(into1.got, [root], '首挂：工厂把 root 放进容器')

  // 行重建就是这个顺序：disposeAll → 同一任务里逐行重新 open
  dispose1()
  const into2 = fakeInto()
  const dispose2 = cache(b, into2 as HTMLElement)
  await tick()
  assert.equal(calls.mounts, 1, '同一块的行身体不重建（冻结/stale/滚动都还在）')
  assert.equal(calls.disposals, 0, '被接回屏幕的实例不拆（订阅不泄漏）')
  assert.deepEqual(into2.got, [root], '实例的 DOM 被搬进新容器')

  // 真卸载：dispose 之后不再回来 ⇒ 下一拍就拆
  dispose2()
  await tick()
  assert.equal(calls.disposals, 1, '块离开屏幕要真拆（不能泄漏订阅）')
})

test('同一块、两份缓存（两台编辑器）各建各的实例；重复 dispose 幂等', async () => {
  const calls = { mounts: 0, disposals: 0 }
  const cache = () =>
    createRowBodyCache(() => {
      calls.mounts++
      return { root: { tag: 'root' } as HTMLElement, dispose: () => void calls.disposals++ }
    })
  const b = mkBlock('查询')
  const a = cache()
  const c = cache()
  const disposeA = a(b, fakeInto() as HTMLElement)
  const disposeC = c(b, fakeInto() as HTMLElement)
  assert.equal(calls.mounts, 2, '同屏两处（正文＋右槽窗口）是两台实例，不是共享一台')
  disposeA()
  disposeA() // 幂等：编辑器可能对同一行调两次
  disposeC()
  await tick()
  assert.equal(calls.disposals, 2, '各拆各的；重复 dispose 不多拆')
})

// 真实 appendChild 会把节点从旧宿主移走。只记录 append 次数会漏掉“后一组把前一组搬空”。
class Slot {
  parent?: Slot
  children: Slot[] = []

  appendChild(node: Slot): void {
    node.remove()
    this.children.push(node)
    node.parent = this
  }

  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this)
    this.parent = undefined
  }

  get el(): HTMLElement {
    return this as unknown as HTMLElement
  }
}

function groupedBody() {
  const calls = { mounts: 0, disposals: 0 }
  const root = new Slot()
  const block = mkBlock('嵌套查询')
  const cache = createRowBodyCache((_b, into) => {
    calls.mounts++
    into.appendChild(root.el)
    return { root: root.el, dispose: () => { calls.disposals++; root.remove() } }
  })
  const show = (slot: Slot) => cache(block, slot.el, () => new Slot().el)
  return { root, calls, block, cache, show }
}

test('同块在两组只挂一台身体，先卸任一份，剩余组都能展示原实例', async () => {
  for (const first of [true, false]) {
    const { root, calls, show } = groupedBody()
    const a = new Slot()
    const b = new Slot()
    const dropA = show(a)
    const dropB = show(b)
    assert.equal(root.parent, a)
    assert.equal(b.children.length, 1)
    assert.notEqual(b.children[0], root)
    const drop = first ? dropA : dropB
    drop()
    await tick()
    const remaining = first ? b : a
    assert.equal(root.parent, remaining)
    assert.equal(remaining.children.length, 1, '接管后不残留轻量入口')
    drop()
    await tick()
    assert.deepEqual(calls, { mounts: 1, disposals: 0 })
    if (first) dropB()
    else dropA()
    await tick()
    assert.equal(calls.disposals, 1)
  }
})

test('编辑第二组时首组保留入口，岛内重画与退出编辑后两组仍有内容', async () => {
  const { root, calls, block, cache, show } = groupedBody()
  const a = new Slot()
  const b = new Slot()
  const dropA = show(a)
  const dropB = show(b)
  const editor = new Slot()
  const exit = cache(block, editor.el)
  assert.equal(root.parent, editor)
  assert.equal(a.children.length, 1)
  assert.notEqual(a.children[0], root)
  dropB()
  exit()
  const next = new Slot()
  const close = cache(block, next.el)
  exit()
  const c = new Slot()
  const dropC = show(c)
  await tick()
  assert.equal(root.parent, next)
  assert.equal(c.children.length, 1)
  close()
  await tick()
  assert.equal(root.parent, a)
  assert.equal(a.children.length, 1)
  assert.equal(c.children.length, 1)
  assert.deepEqual(calls, { mounts: 1, disposals: 0 })
  dropA()
  dropC()
  cache.dispose()
  await tick()
  assert.equal(calls.disposals, 1, '整面卸载与在途回收不能重拆')
})

test('先重绘后收到旧回收，普通编辑器新宿主仍持有身体', async () => {
  const { root, calls, block, cache } = groupedBody()
  const release = cache(block, new Slot().el)
  const next = new Slot()
  const close = cache(block, next.el)
  release()
  await tick()
  assert.equal(root.parent, next)
  assert.equal(calls.disposals, 0)
  close()
  await tick()
  assert.equal(calls.disposals, 1)
})
