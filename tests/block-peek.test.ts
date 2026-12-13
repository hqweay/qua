/**
 * 块预览判据（`peek-target.ts`）：
 * · `data-ref-to` 是唯一判据——子元素、空 id、没有祖先引用各判各的；
 * · 排除面（菜单/浮层/抽屉/确认/浮面）里的块链接不算可预览——tip 与 peek 共用这一份，
 *   排除面漏一处，两边就一起漂移，所以逐个类钉；
 * · 归属 chip（`data-tag-id`）不走隐式、只走显式；控件（字段手柄/标签三角）两种通道都不抢；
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
  withTagId(id: string): this {
    this.withRef(id)
    this.dataset.tagId = id
    return this
  }
  withRefFields(runId: string): this {
    this.dataset.refFields = runId
    return this
  }
  withTagFieldsFor(hostId: string): this {
    this.dataset.tagFieldsFor = hostId
    return this
  }
  withClass(c: string): this {
    this.classes.add(c)
    return this
  }
  contains(node: FakeEl | null): boolean {
    for (let cur = node; cur; cur = cur.parent) {
      if (cur === this) return true
    }
    return false
  }
  private matches(sel: string): boolean {
    return sel.split(',').some((raw) => {
      const s = raw.trim()
      if (s === '[data-ref-to]') return this.dataset.refTo !== undefined
      if (s === '[data-ref-fields]') return this.dataset.refFields !== undefined
      if (s === '[data-tag-fields-for]') return this.dataset.tagFieldsFor !== undefined
      if (s.startsWith('.')) return this.classes.has(s.slice(1))
      return false
    })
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

test('归属 chip：隐式不预览，显式允许，并带 ownership 标记', () => {
  const chip = new FakeEl().withTagId('tag-1')
  assert.equal(peekTargetOf(asEl(chip)), null, '行尾标签 chip 普通 hover 不弹')
  const explicit = peekTargetOf(asEl(chip), { allowOwnership: true })
  assert.equal(explicit?.id, 'tag-1')
  assert.equal(explicit?.ownership, true)

  const ref = peekTargetOf(asEl(new FakeEl().withRef('page-1')))
  assert.equal(ref?.ownership, false, '正文引用不是归属 chip')
})

test('控件命中区赢过预览：字段手柄/标签三角两种通道都不预览，离开判定仍能找回引用', () => {
  const ref = new FakeEl().withRef('target-1')
  const handle = new FakeEl(ref).withRefFields('run-1')
  assert.equal(peekTargetOf(asEl(handle)), null, '手柄上的隐式 hover 不开预览')
  assert.equal(peekTargetOf(asEl(handle), { allowOwnership: true }), null, '显式通道也不抢控件')
  assert.equal(peekTargetOf(asEl(handle), { allowControl: true })?.id, 'target-1', '离开判定从控件内部找回引用')

  const chip = new FakeEl().withTagId('tag-1')
  const caret = new FakeEl(chip).withTagFieldsFor('host-1')
  assert.equal(peekTargetOf(asEl(caret), { allowOwnership: true }), null, '标签三角同样归控件')
  assert.equal(peekTargetOf(asEl(caret), { allowOwnership: true, allowControl: true })?.id, 'tag-1')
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
