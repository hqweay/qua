/**
 * 块预览判据（`peek-target.ts`）：
 * · `data-ref-to` 是唯一判据——子元素、空 id、没有祖先引用各判各的；
 * · 排除面（菜单/浮层/抽屉/确认/浮面）里的块链接不算可预览——tip 与 peek 共用这一份，
 *   排除面漏一处，两边就一起漂移，所以逐个类钉；
 * · 路径行：最近两个祖先常显、`…` 收更远的，`title` 给全路径，空祖先不画行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { peekPathText, peekTargetOf } from '../src/ui/block-refs/peek-target.ts'

/** 最小假节点：只实现判据用到的 `closest` 与 `dataset`（没有 import、没有 DOM 依赖） */
class FakeEl {
  dataset: Record<string, string> = {}
  classes = new Set<string>()
  parent: FakeEl | null = null
  constructor(parent: FakeEl | null = null) {
    this.parent = parent
  }
  withRef(id: string, context?: string): this {
    this.dataset.refTo = id
    if (context !== undefined) this.dataset.peekContext = context
    return this
  }
  withClass(c: string): this {
    this.classes.add(c)
    return this
  }
  private matches(sel: string): boolean {
    if (sel === '[data-ref-to]') return this.dataset.refTo !== undefined
    if (sel.includes('.layer')) {
      for (const c of ['layer', 'popover', 'drawer', 'confirm', 'surface']) {
        if (this.classes.has(c)) return true
      }
    }
    return false
  }
  closest(sel: string): FakeEl | null {
    if (this.matches(sel)) return this
    return this.parent?.closest(sel) ?? null
  }
}

const asEl = (n: FakeEl): Element => n as unknown as Element

test('最近的 data-ref-to 祖先即目标：子元素认同一枚锚点，上下文只读 data-peek-context', () => {
  const anchor = new FakeEl().withRef('target-1', '09:00–10:00 (1h)')
  const inner = new FakeEl(anchor)
  const hit = peekTargetOf(asEl(inner))
  assert.equal(hit?.id, 'target-1')
  assert.equal(hit?.el, anchor as unknown as HTMLElement)
  assert.equal(hit?.context, '09:00–10:00 (1h)')
})

test('没有 data-ref-to 祖先、空 id、null：都不是块链接', () => {
  assert.equal(peekTargetOf(asEl(new FakeEl(new FakeEl()))), null)
  assert.equal(peekTargetOf(asEl(new FakeEl().withRef(''))), null)
  assert.equal(peekTargetOf(null), null)
  assert.equal(peekTargetOf(undefined), null)
})

test('排除面逐个钉：菜单/浮层/抽屉/确认/浮面里的块链接不预览', () => {
  for (const c of ['layer', 'popover', 'drawer', 'confirm', 'surface']) {
    const host = new FakeEl().withClass(c)
    const anchor = new FakeEl(host).withRef('target-1')
    assert.equal(peekTargetOf(asEl(anchor)), null, `.${c} 内的块链接不该可预览`)
  }
})

test('嵌套两枚引用取最近的一枚（内层赢，不找外层）', () => {
  const outer = new FakeEl().withRef('outer')
  const inner = new FakeEl(outer).withRef('inner')
  const hit = peekTargetOf(asEl(new FakeEl(inner)))
  assert.equal(hit?.id, 'inner')
})

test('路径行：祖先为空不画；一到两个全显；超过两个收 … 前缀，title 永远全路径', () => {
  assert.deepEqual(peekPathText([]), { text: '', title: '' })
  assert.deepEqual(peekPathText(['页']), { text: '页', title: '页' })
  assert.deepEqual(peekPathText(['页', '章']), { text: '页 / 章', title: '页 / 章' })
  assert.deepEqual(peekPathText(['根', '页', '章']), { text: '… / 页 / 章', title: '根 / 页 / 章' })
  assert.deepEqual(peekPathText(['一', '二', '三', '四']), { text: '… / 三 / 四', title: '一 / 二 / 三 / 四' })
})

test('路径行：空标签不参与（无标题祖先不留空段）', () => {
  assert.deepEqual(peekPathText(['', '页', '']), { text: '页', title: '页' })
})
