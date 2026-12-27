/** 真实预览的统一目标判据：引用/面包屑/标签；操作控件及自己预览内不递归。 */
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
  withCrumb(id: string): this { this.dataset.crumbFor = id; return this }
  withPeek(id: string): this { this.dataset.peekTo = id; return this }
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
  matches(sel: string): boolean {
    return sel.split(',').some((raw) => {
      const s = raw.trim()
      if (s === '[data-ref-to]') return this.dataset.refTo !== undefined
      if (s === '[data-crumb-for]') return this.dataset.crumbFor !== undefined
      if (s === '[data-peek-to]') return this.dataset.peekTo !== undefined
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

test('菜单、确认与块预览自身禁止递归；反链浮面及属性展示面的真实链接可预览', () => {
  for (const c of ['layer', 'confirm', 'surface', 'block-peek', 'popover', 'drawer']) {
    const host = new FakeEl().withClass(c)
    assert.equal(peekTargetOf(asEl(new FakeEl(host).withRef('target-1'))), null)
  }
  const refs = new FakeEl().withClass('surface').withClass('ref-peek')
  const mount = new FakeEl(refs).withClass('mount')
  assert.equal(peekTargetOf(asEl(new FakeEl(mount).withRef('target-1')))?.allowActive, true)
  const drawer = new FakeEl().withClass('drawer')
  const props = new FakeEl(drawer).withClass('props-tag')
  assert.equal(peekTargetOf(asEl(new FakeEl(props).withRef('label')))?.id, 'label')
})

test('标签与实例不需要修饰键，上下文引用允许预览当前页，普通自指仍可去重', () => {
  for (const hit of [new FakeEl().withTagId('tag-1'), new FakeEl().withRef('tag-1').withClass('atom-tag'), new FakeEl().withRef('tag-1').withClass('atom-obj'), new FakeEl().withPeek('tag-1'), new FakeEl().withCrumb('tag-1')]) {
    assert.equal(peekTargetOf(asEl(new FakeEl(hit)))?.id, 'tag-1')
    assert.equal(peekTargetOf(asEl(hit))?.allowActive, true)
  }
  assert.equal(peekTargetOf(asEl(new FakeEl().withRef('page-1')))?.allowActive, false)
})

test('控件命中区赢过预览：字段手柄/标签三角两种通道都不预览，离开判定仍能找回引用', () => {
  const ref = new FakeEl().withRef('target-1')
  const handle = new FakeEl(ref).withRefFields('run-1')
  assert.equal(peekTargetOf(asEl(handle)), null, '手柄上的隐式 hover 不开预览')
  assert.equal(peekTargetOf(asEl(handle), { allowControl: true })?.id, 'target-1', '离开判定从控件内部找回引用')

  const chip = new FakeEl().withTagId('tag-1')
  const caret = new FakeEl(chip).withTagFieldsFor('host-1')
  assert.equal(peekTargetOf(asEl(caret)), null, '标签三角同样归控件')
  assert.equal(peekTargetOf(asEl(caret), { allowControl: true })?.id, 'tag-1')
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
