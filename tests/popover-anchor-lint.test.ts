/**
 * 浮层锚点回测：弹窗的锚点必须是实时函数，不能是打开那一刻的矩形快照。
 *
 * 回归对象：查询块 / 底部查询在滚动时弹窗不跟手（锚点快照像钉在屏幕上）。
 * 检查器本身放在 `scripts/check-popover-anchors.mjs`，这里既跑真实源码全量扫描，
 * 也用一份坏样本确认检查器真会报错（不是永远绿的空壳）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanPopoverAnchors } from '../scripts/check-popover-anchors.mjs'

const layersStub = `class Layers {
  openPopover(render: (host: HTMLElement) => void, anchor: (() => DOMRect | null) | null): void {
    const beforeAnchor = anchor?.() ?? null
    const inheritedAnchor = beforeAnchor !== null ? (this.popAnchor ?? this.menuAnchorFn) : null
    this.popFollow = this.offsetOf(box, anchor?.() ?? null)
    this.beginAnchorFallback(anchor?.() ?? null)
    window.addEventListener('scroll', this.reflow, true)
  }
  openMenu(o: MenuOpts): void {
    window.addEventListener('scroll', this.onMenuScroll, true)
    this.menuFollow = this.offsetOf(this.levels[0].el, o.anchor)
    const r = triggered.getBoundingClientRect()
    new DOMRect(r.left + (snapshot.left - triggerRect.left), r.top, 0, 0)
  }
  closeMenu(): void {
    window.removeEventListener('scroll', this.onMenuScroll, true)
  }
  private onMenuScroll = (e: Event): void => {
    const anchor = this.menuAnchorFn?.() ?? null
    if (anchor && this.menuFollow) this.followBox(this.levels[0].el, anchor, this.menuFollow)
  }
  private reflow = (): void => { this.placePopover() }
  private beginAnchorFallback(rect: DOMRect | null): void {}
  private liveAnchor(rect: DOMRect | null): DOMRect | null { return rect }
  private followBox(box: HTMLElement, anchor: DOMRect, f: FollowOffset): void {
    box.style.left = \`\${anchor.left + f.dx}px\`
    box.style.top = \`\${anchor.top + f.dy}px\`
  }
  private placePopover(): void {
    const anchor = this.popAnchor?.() ?? null
  }
}
`

function fixture(badSource) {
  const dir = mkdtempSync(join(tmpdir(), 'qua-popover-lint-'))
  mkdirSync(join(dir, 'src/ui/overlay'), { recursive: true })
  writeFileSync(join(dir, 'src/ui/overlay/layers.ts'), layersStub)
  if (badSource !== undefined) writeFileSync(join(dir, 'src/call.ts'), badSource)
  return dir
}

test('浮层锚点检查：本仓全部弹窗调用都走实时锚点，滚动重定位链路完整', () => {
  assert.deepEqual(scanPopoverAnchors(), [])
})

test('浮层锚点检查：快照锚点（openPopover / openLens）必须报错指到文件行号', () => {
  const dir = fixture(
    [
      'export function bad(layers, el, btn) {',
      '  layers.openPopover(() => {}, el.getBoundingClientRect())',
      '  layers.openLens({ anchor: this.lensAnchor(btn), trigger: btn })',
      '}',
    ].join('\n'),
  )
  try {
    const violations = scanPopoverAnchors(dir)
    assert.equal(violations.length, 2, '两条快照锚点都要被点名')
    assert.match(violations[0].file, /src\/call\.ts$/)
    assert.match(violations[0].message, /openPopover/)
    assert.match(violations[1].message, /openLens/)
    assert.equal(violations[0].line, 2)
    assert.equal(violations[1].line, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('浮层锚点检查：菜单传矩形快照且没有 trigger 必须报错指到行号', () => {
  const dir = fixture(
    [
      'export function bad(layers, el, app) {',
      '  layers.openMenu({ rows: [], anchor: el.getBoundingClientRect() })',
      '  app.showMenu({ kind: "slash", anchor: app.ed.caretRect() })',
      '  layers.openMenu({ rows: [], anchor: el.getBoundingClientRect(), trigger: el })',
      '  layers.openMenu({ rows: [], anchor: () => el.getBoundingClientRect() })',
      '}',
    ].join('\n'),
  )
  try {
    const violations = scanPopoverAnchors(dir)
    assert.equal(violations.length, 2, '两条无 trigger 的快照菜单都要被点名')
    assert.match(violations[0].message, /openMenu/)
    assert.equal(violations[0].line, 2)
    assert.match(violations[1].message, /showMenu/)
    assert.equal(violations[1].line, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('浮层锚点检查：实时函数与 null 放行', () => {
  const dir = fixture(
    [
      'export function good(layers, el) {',
      '  layers.openPopover(() => {}, () => (el.isConnected ? el.getBoundingClientRect() : null))',
      '  layers.openLens({ anchor: () => null })',
      '  layers.openPopover(() => {}, null)',
      '}',
    ].join('\n'),
  )
  try {
    assert.deepEqual(scanPopoverAnchors(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
