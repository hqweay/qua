/**
 * 回收站拖拽恢复的静态契约：源端载荷、正文落点接线、单笔事务与样式/文案。
 *
 * 纯逻辑（MIME 解析、落点、恢复+移动事务与撤销）在 `dnd.test.ts`、`move.test.ts`、
 * `trash.test.ts`；这里钉 DOM 事件与跨层接线不被顺手改坏（尤其「恢复按钮仍在」与
 * 「普通块拖拽/载荷不混用」）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { TRASH_MIME, hasInternalPayload, hasTrashPayload } from '../src/view/dnd.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

/** 最小 DataTransfer：悬停期只读 types，这里只需要 MIME 列表与空载荷 */
const dtWith = (mime: string): DataTransfer =>
  ({
    types: [mime],
    getData: () => '',
    setData: () => {},
    effectAllowed: 'none',
    dropEffect: 'none',
  }) as unknown as DataTransfer

test('回收站行拖源：只有根条目可拖，从按钮起拖先取消，展开/冲突/恢复按钮与清空入口原样保留', () => {
  const card = read('src/ui/dock/dock-content.ts')
  const css = read('src/styles/slots.css')

  assert.match(card, /import \{ setDragTrashBlock \} from '\.\.\/\.\.\/view\/dnd\.ts'/, '回收站拖源走独立已删块载荷')
  assert.match(card, /row\.addEventListener\('dragstart'[\s\S]*?if \(!row\.draggable\) return[\s\S]*?target\?\.closest\('button'\)[\s\S]*?e\.preventDefault\(\)[\s\S]*?setDragTrashBlock\(e\.dataTransfer, id\)/, '行内按钮不抢起拖')
  assert.match(card, /row\.draggable = isRoot/, '只有回收站根条目（操作根）可拖出恢复')
  assert.match(card, /if \(isRoot\) row\.dataset\.tip = t\('ui\.dock\.trashDrag'\)/, '拖出行有提示文案（走字典）')
  assert.match(card, /restore\.addEventListener\('click'[\s\S]*?this\.deps\.restoreBlock\(id\)/, '恢复按钮仍走命令面')
  assert.match(card, /mark\.addEventListener\('click'[\s\S]*?this\.deps\.openConflicts\?\.\(id, mark\)/, '冲突入口保留')
  assert.match(card, /clearBtn\.addEventListener\('click'[\s\S]*?deps\.purgeTrash\(ids\)/, '清空入口保留')
  assert.match(css, /\.trash-row\[draggable='true'\] \{\s*cursor: grab;/, '可拖行有抓取光标')
  assert.doesNotMatch(css, /\.trash-row\[draggable='true'\][\s\S]*?var\(--c-/, '样式只用语义 token')
})

test('正文落点契约：已删块走独立 kind，落手恢复移动；普通块拖拽/段落父块闸保留', () => {
  const dnd = read('src/view/dnd.ts')
  const events = read('src/view/editor/editor-events.ts')
  const drag = read('src/view/editor/drag.ts')
  const struct = read('src/view/editor/structure-ops.ts')
  const editor = read('src/view/editor/editor.ts')

  assert.match(dnd, /export const TRASH_MIME = 'application\/x-qua-trash-block'/, '已删块载荷 MIME 与普通块分开')
  assert.match(dnd, /trash: \{ now: currentDraggedTrashBlockId, has: hasTrashPayload, read: draggedTrashBlockId, clear: clearDragTrashBlock \}/, '落点表登记 trash 载荷')
  assert.equal(hasTrashPayload(dtWith(TRASH_MIME)), true, '回收站 MIME 被识别为已删块载荷')
  assert.equal(hasInternalPayload(dtWith(TRASH_MIME)), true, '内部载荷总判据必须含回收站载荷（否则悬停残余兜底会吞掉）')
  assert.equal(hasInternalPayload(dtWith('text/plain')), false, '外部纯文本不算内部载荷')

  assert.match(events, /kind: 'trash'[\s\S]*?acceptTrashDrag\(id\)[\s\S]*?dropRefused\(id, at\.targetId, at\.zone\)[\s\S]*?trashDropHint\(dropAt\(e\)\.place\)[\s\S]*?dropTrashDrag\(draggedId, at\.targetId, at\.zone\)/, '回收站落点复用三区解析与可落性预告')
  assert.match(editor, /acceptTrashDrag: \(id\) => this\.struct\.isTrashBlock\(id\)/, '落点只接仍在回收站里的块')
  assert.match(editor, /dropTrashDrag: \(draggedId, targetId, zone\) => this\.drag\.dropTrash\(draggedId, targetId, zone\)/, '落手转给拖拽协作对象')
  assert.match(drag, /dropTrash\(draggedId: string, targetId: string \| null, zone: DropZone\): void \{[\s\S]*?isTrashBlock\(draggedId\)[\s\S]*?requestParagraphParent\(parent, \(\) => this\.dropTrash\(draggedId, targetId, zone\)\)[\s\S]*?restoreFromTrashAt\(draggedId, targetId, zone\)/, '恢复移动沿同一道段落父块闸')
  assert.match(
    struct,
    /private restoreMovePlan\(id: string, targetId: string \| null, zone: 'before' \| 'after' \| 'inside'\): MovePlan \| null \{[\s\S]*?dropRestoreMove\(this\.ed\.doc, dragged, targetId, zone\)[\s\S]*?scopeAllowsMove\(id, plan\)/,
    '落点纯判据共用 dropRestoreMove + 作用域闸',
  )
  assert.match(
    struct,
    /restoreFromTrashAt\(id: string, targetId: string \| null, zone: 'before' \| 'after' \| 'inside'\): boolean \{[\s\S]*?restoreMovePlan\(id, targetId, zone\)[\s\S]*?beginUndoEntry\(\)[\s\S]*?this\.ed\.write\(\(tx\) => \{[\s\S]*?tx\.restoreAt\(id, plan\.parentId, plan\.index\)[\s\S]*?structTail\(\{ id, off: 0 \}\)/,
    '恢复+移动同一笔事务、一次撤销、光标落到恢复块',
  )
  assert.match(struct, /tx\.restore\(id\)\n\s*\}\)\n\s*this\.ed\.structTail\(\)/, '原「恢复」按钮路径保持原位恢复')
})

test('引用修复沿用原位恢复守卫：被软删祖先遮挡时不宣称恢复或改指', () => {
  const editor = read('src/view/editor/editor.ts')
  const start = editor.indexOf('repairRef(runId: string):')
  const end = editor.indexOf('\n  /**', start)
  const repair = editor.slice(start, end)

  assert.ok(start >= 0 && end > start, 'repairRef method is present')
  assert.match(
    repair,
    /if \(to !== '' && trashOf\(this\.store\.blocks\)\.some\(\(b\) => b\.id === to\)\) \{\s*if \(!canRestoreAtOrigin\(this\.store\.blocks, to\)\) return false\s*tx\.restore\(to\)\s*mode = 'restored'/,
    'a trashed target with a deleted ancestor aborts before restore and cannot fall through to name-based repointing',
  )
})

test('AliasClaimError 仅记中性日志：回收站地址不误报为未装载', () => {
  const editor = read('src/view/editor/editor.ts')
  const triggerOps = read('src/view/editor/trigger-ops.ts')

  assert.doesNotMatch(editor, /exists on an unloaded block/, 'editor handles trash, unloaded, and unchecked claims')
  assert.doesNotMatch(triggerOps, /exists on an unloaded block/, 'trigger picks handle the same claim family')
  assert.match(editor, /has a reserved alias/, 'editor log states the shared blocking condition')
  assert.match(triggerOps, /has a reserved alias/, 'trigger log states the shared blocking condition')
})
