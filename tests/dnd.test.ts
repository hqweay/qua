/**
 * **拖拽的一条缝**：载荷与悬停记忆的形状（纯模型，不碰 DOM 事件）。
 *
 * 这一份钉住三条判据：
 *   · 拖源只报「我是谁」——载荷里只有块 id，不依赖「我认得刚才那次拖拽」；
 *   · 形状不对就当没这回事（外部拖来的文字、别处声明的自定义类型）；
 *   · `dragend` 之后记忆要清掉（拖出窗口松手时它会留脏，下一次悬停就会读到上一次的块）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BLOCK_MIME, CARD_MIME, DOC_REF_MIME, DOCK_TAB_MIME, PIN_MIME, TAB_MIME, TAG_MIME, TRASH_MIME, clearDragBlock, clearDragTag, currentDraggedBlockFolds, currentDraggedId, currentDraggedTagId, draggedBlockId, draggedTagHostId, draggedTagId, hasBlockPayload, hasInternalPayload, hasTagPayload, isBlockId, resolveDropPlace, setDragBlock, setDragBlockFolds, setDragTag } from '../src/view/dnd.ts'

const ID = '0123456789abcdef0123456789abcdef'

/** 假的 `DataTransfer`（node 里没有）：只要 setData／getData／types 三样 */
function fakeDt(): DataTransfer {
  const bag = new Map<string, string>()
  return {
    setData: (k: string, v: string) => void bag.set(k, v),
    getData: (k: string) => bag.get(k) ?? '',
    get types() {
      return [...bag.keys()]
    },
    effectAllowed: 'none',
    dropEffect: 'none',
  } as unknown as DataTransfer
}

test('setDragBlock 之后「现在拖的是谁」是它，载荷里只有块 id（外加可读的 text/plain）', () => {
  const dt = fakeDt()
  setDragBlock(dt, ID)
  assert.equal(currentDraggedId(), ID)
  assert.equal(dt.getData(BLOCK_MIME), ID)
  assert.equal(dt.getData('text/plain'), ID, '拖到外部应用时至少要有一份可读内容')
  assert.ok(hasBlockPayload(dt))
  // 「同一个块可以移、可以建关系、可以钉住」⇒ 三种 effect 都允许
  assert.equal(dt.effectAllowed, 'all')
  clearDragBlock()
  assert.equal(currentDraggedId(), null)
})

test('drag 源折叠快照：随拖源记录、按块 id 取拷贝、新拖/清拖不带旧快照', () => {
  const snapshot = { folded: { root: true, hidden: true }, bodyFolded: { body: true } }
  setDragBlock(fakeDt(), ID)
  assert.equal(currentDraggedBlockFolds(ID), null, '没有实际编辑器来源 ⇒ 无快照')
  setDragBlockFolds(snapshot)
  const got = currentDraggedBlockFolds(ID)
  assert.deepEqual(got, snapshot)
  assert.notEqual(got!.folded, snapshot.folded, '取回的是拷贝，改它不污染拖拽记忆')
  got!.folded.injected = true
  assert.deepEqual(currentDraggedBlockFolds(ID), snapshot)
  const otherId = 'ffffffffffffffffffffffffffffffff'
  assert.equal(currentDraggedBlockFolds(otherId), null, '不是这次拖的块 ⇒ 不给快照')
  clearDragBlock()
  assert.equal(currentDraggedBlockFolds(ID), null, '清拖清掉快照')
  setDragBlock(fakeDt(), ID)
  assert.equal(currentDraggedBlockFolds(ID), null, '新一次拖拽不继承上一次快照')
})

test('draggedBlockId：只认块载荷，且形状不对一律 null（不猜、不兜底）', () => {
  const ok = fakeDt()
  ok.setData(BLOCK_MIME, ID)
  assert.equal(draggedBlockId(ok), ID)

  const text = fakeDt()
  text.setData('text/plain', ID)
  assert.equal(draggedBlockId(text), null, '普通文字不是块')

  const bad = fakeDt()
  bad.setData(BLOCK_MIME, 'not-a-block-id')
  assert.equal(draggedBlockId(bad), null, '形状不对就当没这回事')

  const other = fakeDt()
  other.setData('application/x-something', ID)
  assert.equal(draggedBlockId(other), null, '别的应用的自定义类型不是块')
  assert.equal(draggedBlockId(null), null)
})

test('setDragTag：载荷只有标签 id，宿主只住在悬停记忆里', () => {
  const dt = fakeDt()
  setDragTag(dt, ID, 'host-1', '任务')
  assert.equal(currentDraggedTagId(), ID)
  assert.equal(draggedTagHostId(), 'host-1')
  assert.equal(dt.getData(TAG_MIME), ID)
  assert.equal(dt.getData('text/plain'), '任务', '外部应用只拿到可读名字')
  assert.equal(dt.effectAllowed, 'copyMove', '一次拖拽两种落点：同宿主重排是 move、跨块挂标签是 copy；只许 copy 时浏览器会在重排设 move 那刻撤销整次拖拽')
  assert.ok(hasTagPayload(dt))
  assert.equal(draggedTagId(dt), ID)
  assert.equal(hasBlockPayload(dt), false, '标签不是块，不能走搬块落点')
  clearDragTag()
  assert.equal(currentDraggedTagId(), null)
  assert.equal(draggedTagHostId(), null)
})

test('hasInternalPayload：八种自家 MIME 任一在场；外部纯文本与空载荷不算', () => {
  for (const mime of [BLOCK_MIME, DOC_REF_MIME, TRASH_MIME, CARD_MIME, DOCK_TAB_MIME, PIN_MIME, TAB_MIME, TAG_MIME]) {
    const dt = fakeDt()
    dt.setData(mime, 'x')
    assert.ok(hasInternalPayload(dt), `${mime} 应算内部载荷`)
  }
  const external = fakeDt()
  external.setData('text/plain', '一段外部文字')
  assert.equal(hasInternalPayload(external), false, '纯文本拖入不是内部载荷，原生插入照常')
  assert.equal(hasInternalPayload(null), false)
})

test('isBlockId：32 位十六进制（块 id 的形状，不查库）', () => {
  assert.equal(isBlockId(ID), true)
  assert.equal(isBlockId(ID.toUpperCase()), false, '大写不是我们写出去的形状')
  assert.equal(isBlockId(ID.slice(0, 31)), false)
  assert.equal(isBlockId(`${ID}0`), false)
  assert.equal(isBlockId(''), false)
  assert.equal(isBlockId(null), false)
})

test('落点语义：同层与父→首子合并成「下一行前面」，一条提示一个落点', () => {
  // 同层兄弟：下一行 depth 相同 ⇒ 改写成 before next
  assert.deepEqual(
    resolveDropPlace({ zone: 'after', depth: 1, prev: null, next: { depth: 1 }, acceptsChildren: true }),
    { zone: 'before', place: 'between', useNext: true },
  )
  // 父→首子：下一行更深一层 ⇒ 同一格，也改写；不再出「上一行后面」那条假线
  assert.deepEqual(
    resolveDropPlace({ zone: 'after', depth: 1, prev: null, next: { depth: 2 }, acceptsChildren: true }),
    { zone: 'before', place: 'between', useNext: true },
  )
  // 正常的「下一行前面」：上一行不比它深 ⇒ 单格
  assert.deepEqual(
    resolveDropPlace({ zone: 'before', depth: 1, prev: { depth: 1 }, next: null, acceptsChildren: true }),
    { zone: 'before', place: 'between', useNext: false },
  )
})

test('落点语义：降层保留两侧，提示按「层」说而不是按「前/后」', () => {
  // 上一行更深 ⇒ 上一行底边是深层这一侧
  assert.deepEqual(
    resolveDropPlace({ zone: 'after', depth: 2, prev: null, next: { depth: 1 }, acceptsChildren: true }),
    { zone: 'after', place: 'levelUp', useNext: false },
  )
  // 下一行更浅 ⇒ 下一行顶边是浅层这一侧
  assert.deepEqual(
    resolveDropPlace({ zone: 'before', depth: 1, prev: { depth: 2 }, next: null, acceptsChildren: true }),
    { zone: 'before', place: 'levelDown', useNext: false },
  )
})

test('落点语义：inside / 末尾 / 不许有子块的目标', () => {
  assert.deepEqual(
    resolveDropPlace({ zone: 'inside', depth: 1, prev: null, next: null, acceptsChildren: true }),
    { zone: 'inside', place: 'inside', useNext: false },
  )
  assert.deepEqual(
    resolveDropPlace({ zone: 'after', depth: 1, prev: null, next: null, acceptsChildren: true }),
    { zone: 'after', place: 'end', useNext: false },
  )
  // 分割线／露面：中间没有「里面」这一区 ⇒ 折算成 after，再按同层规则重定向
  assert.deepEqual(
    resolveDropPlace({ zone: 'inside', depth: 1, prev: null, next: { depth: 1 }, acceptsChildren: false }),
    { zone: 'before', place: 'between', useNext: true },
  )
})
