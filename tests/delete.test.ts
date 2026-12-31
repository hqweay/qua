/**
 * 删除的代价与落点：确认框问什么、删完去哪。
 *
 * 这两件事都不该由「这块是页还是标签」回答——按身份分档会让同一次删除有两个答案，
 * 兼位的块（页＋标签）连听哪一个都不确定。这里钉住的是：
 *   · 代价只由「这一下带走什么」算（子树块数／成员／声明／值）；
 *   · 落点只由「还有没有可落的东西」算（邻页 → 任一页 → 今日日记流）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { deletionCostOf, isBlankWritableSlot, journalId, mkBlock, needsConfirm, todayISO, type Block } from '../src/core/index.ts'
import { deleteCommands } from '../src/app/commands/delete.ts'
import type { PageDeps } from '../src/app/commands/types.ts'

const page = (name: string): Block => mkBlock('', { props: { _lists: ['page'], _aliases: [name] } })
const tag = (name: string): Block => mkBlock('', { props: { _lists: ['tag'], _aliases: [name] } })
const def = (label: string): Block => mkBlock(label, { props: { _kind: 'text' } })

/** 一块 ＋ 两个子块 */
const withKids = (b: Block, n: number): Block => {
  for (let i = 0; i < n; i++) b.children.push(mkBlock(`子 ${i}`))
  return b
}

test('deletionCostOf：子树按块数、标签按成员与声明、字段定义按声明与值', () => {
  const p = withKids(page('某页'), 2)
  assert.deepEqual(deletionCostOf(p, [p]), { blocks: 3, members: 0, declarations: 0, values: 0 })
  assert.equal(needsConfirm(p, deletionCostOf(p, [p])), true, '命名对象还带着内容 ⇒ 要问')

  const leaf = mkBlock('叶子')
  assert.equal(needsConfirm(leaf, deletionCostOf(leaf, [leaf])), false, '叶子没连带 ⇒ 不问')

  // 正文里带子块的普通块：删掉什么就在眼前，不问（大纲里的日常动作）
  const para = withKids(mkBlock('段落'), 3)
  assert.equal(
    needsConfirm(para, deletionCostOf(para, [para])),
    false,
    '带子块的内容块也是「看得见的范围」，不该停下问一次',
  )

  // 标签：两个成员 ＋ 声明一个字段
  const d = def('状态')
  const t = tag('某标签')
  t.props = { ...t.props, _fieldDefs: [d.id] }
  const m1 = mkBlock('成员 1', { props: { _tags: [t.id] } })
  const m2 = mkBlock('成员 2', { props: { _tags: [t.id] } })
  const forest = [t, d, m1, m2]
  const tc = deletionCostOf(t, forest)
  assert.equal(tc.members, 2, '两个块打着它')
  assert.equal(tc.declarations, 1, '它声明了一个字段')

  // 字段定义：一个标签声明它 ＋ 一块带着它的值
  const dtag = tag('用到它的标签')
  dtag.props = { ...dtag.props, _fieldDefs: [d.id] }
  const valued = mkBlock('有值', { props: { [d.id]: '完成' } })
  const dc = deletionCostOf(d, [d, dtag, valued])
  assert.equal(dc.declarations, 1, '一个标签声明了这份定义')
  assert.equal(dc.values, 1, '一块带着这一格值')
})

interface Stub {
  deps: PageDeps
  log: string[]
}

/**
 * 最小 PageDeps：只装删除用得到的那几个读函数与写入口。
 * 删不掉的路径（spliceOut）默认返回 false —— 删除那一份就该走库级软删。
 */
function stub(
  forest: Block[],
  opts: {
    pages?: Block[]
    activeId?: string
    roots?: string[]
    parent?: (id: string) => Block | undefined
    /** 「这一块是派生面（根＝结果集）此刻的唯一根」：模拟搜索预览/查询结果那一台编辑器 */
    derivedRoot?: (id: string) => boolean
    /** 「这一块是哪一天唯一活着的子块」：模拟日期行那一屏，返回那一天块 */
    soleDayOf?: (id: string) => Block | null
    /** 摘行是否成功：默认 false（走库级软删），单块清空用例传 true 模拟真编辑器 */
    spliceOut?: (id: string) => boolean
  } = {},
): Stub {
  const log: string[] = []
  /** 活的森林与页清单：删掉就从两个清单里退场（读门面就是这么回答的，软删的块不算页） */
  let live = [...forest]
  let pages = opts.pages ?? forest.filter((b) => b.props?._lists?.includes('page'))
  const deps = {
    kb: {
      isLoaded: () => true,
      // 按 id 找块要**走进子树**：一天的最后一个块是那一天的子块，只看顶层会当成「不存在」
      get: (id: string) => {
        let hit: Block | undefined
        const walk = (list: readonly Block[]): void => {
          for (const b of list) {
            if (hit) return
            if (b.id === id) hit = b
            else walk(b.children)
          }
        }
        walk(live)
        return hit
      },
      roots: () => live,
      pages: () => pages,
      parentOf: (id: string) => opts.parent?.(id),
      pathOf: (id: string) => {
        const walk = (list: readonly Block[], path: Block[]): Block[] | null => {
          for (const b of list) {
            const next = [...path, b]
            if (b.id === id) return next
            const hit = walk(b.children, next)
            if (hit) return hit
          }
          return null
        }
        return walk(live, []) ?? []
      },
    },
    run: (fn: (tx: unknown) => unknown) => {
      log.push('run')
      const tx = {
        remove: (id: string) => {
          log.push(`txRemove:${id}`)
          live = live.filter((b) => b.id !== id)
          pages = pages.filter((b) => b.id !== id)
        },
      }
      return { ops: [], result: fn(tx) }
    },
    spliceOut: (id) => {
      log.push('splice')
      return opts.spliceOut?.(id) ?? false
    },
    derivedRoot: (id) => opts.derivedRoot?.(id) ?? false,
    soleDayOf: (id) => opts.soleDayOf?.(id) ?? null,
    removeBlock: (id: string) => {
      log.push(`remove:${id}`)
      live = live.filter((b) => b.id !== id)
      pages = pages.filter((b) => b.id !== id)
    },
    activeId: () => opts.activeId ?? '',
    rootIds: () => opts.roots ?? [],
    setActiveId: (id: string) => {
      log.push(`active:${id}`)
      return true
    },
    loadPage: (roots: Block[]) => log.push(`load:${roots.map((b) => b.id).join(',')}`),
    loadDocThen: (_ids: readonly string[], then: () => void) => then(),
    refreshList: () => log.push('refreshList'),
    refreshTitle: () => log.push('refreshTitle'),
    saveNow: () => log.push('saveNow'),
    toast: (text: string) => log.push(`toast:${text}`),
    confirm: (o: { onConfirm: () => void }) => {
      log.push('confirm')
      o.onConfirm()
    },
  } as unknown as PageDeps
  return { deps, log }
}

/** 落点注入：今日流与父块都记进同一本账，断言读一份日志 */
const landing = (s: Stub) => ({
  openTodayFeed: () => void s.log.push('today'),
  openParent: (id: string) => void s.log.push(`parent:${id}`),
  removeLibraryItems: (ids: readonly string[]) => [...ids],
})
test('落点三档：邻页 → 任一页 → 今日日记流（删掉最后一页落在今日，不是空白）', () => {
  const a = page('A')
  const b = page('B')
  const gone = page('X')

  // 邻页：删 X（装载中）⇒ 换到邻位那一页
  {
    const s = stub([a, b, gone], { pages: [a, gone, b], activeId: gone.id, roots: [gone.id] })
    deleteCommands(s.deps, landing(s)).deleteBlock(gone.id)
    assert.ok(s.log.includes(`active:${b.id}`), `应换到邻位页：${JSON.stringify(s.log)}`)
    assert.ok(!s.log.includes('today'), '还有页就不回今日')
  }

  // 零页：删掉最后一个页 ⇒ 回今日日记流
  {
    const only = page('唯一')
    const s = stub([only], { pages: [only], activeId: only.id, roots: [only.id] })
    deleteCommands(s.deps, landing(s)).deleteBlock(only.id)
    assert.ok(s.log.includes('today'), `没有页可落 ⇒ 回今日日记流：${JSON.stringify(s.log)}`)
  }
})

test('准入：今天删不掉（说得出口地拒绝），过去的日记天可以删', () => {
  const today = mkBlock('', { props: { _date: todayISO() } })
  const past = mkBlock('', { props: { _date: '2020-01-02' } })
  const s = stub([today, past])
  const cmds = deleteCommands(s.deps, landing(s))

  assert.equal(cmds.deleteBlock(today.id), false)
  assert.ok(s.log.some((x) => x.startsWith('toast:')), '拒绝要给一句实话，不是静默什么都没发生')
  assert.ok(!s.log.includes(`remove:${today.id}`), '拒绝就不许真删')

  // 过去的日记天：删完回今日日记流（它的邻位就是流）
  s.log.length = 0
  assert.equal(cmds.deleteBlock(past.id), true)
  assert.ok(s.log.includes(`remove:${past.id}`))
  assert.ok(!s.log.includes('confirm'), '一天没子块、没连带 ⇒ 不问')

  // 装载中的那一天：删完**回日记流**，不是甩到某一页（落点跟着这块的家走）
  {
    const today2 = mkBlock('', { props: { _date: '2020-01-03' } })
    const a = page('A')
    const s2 = stub([a, today2], { activeId: today2.id, roots: [today2.id] })
    deleteCommands(s2.deps, landing(s2)).deleteBlock(today2.id)
    assert.ok(s2.log.includes('today'), `删掉正在看的一天 ⇒ 回日记流：${JSON.stringify(s2.log)}`)
  }
})

test('确认按代价：有连带就问一次，问完才删', () => {
  const p = withKids(page('大页'), 3)
  const s = stub([p])
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlock(p.id), true)
  const iConfirm = s.log.indexOf('confirm')
  const iRemove = s.log.indexOf(`remove:${p.id}`)
  assert.ok(iConfirm >= 0, '有子块 ⇒ 要问')
  assert.ok(iRemove > iConfirm, `问完才删：${JSON.stringify(s.log)}`)
})

test('聚焦根删除：库级软删并退出到父块，不在原处补空块', () => {
  const host = mkBlock('父块')
  const focus = mkBlock('')
  host.children.push(focus)
  const other = page('另一页')
  const s = stub([host, focus, other], {
    pages: [other],
    activeId: focus.id,
    roots: [focus.id],
    parent: (id) => (id === focus.id ? host : undefined),
  })
  deleteCommands(s.deps, landing(s)).deleteBlock(focus.id)
  assert.ok(s.log.includes(`remove:${focus.id}`), '真删（库级软删），不是视图摘行')
  assert.ok(s.log.includes(`parent:${host.id}`), '退出聚焦回父块，不是页清单邻位')
  assert.ok(!s.log.includes('today'), '有父块就不回今日流')
  assert.ok(!s.log.includes(`active:${other.id}`), '有父块就不甩到另一页')
})

test('聚焦根是顶层块（没有父块）⇒ 回落到页清单三档', () => {
  const lone = mkBlock('')
  const other = page('另一页')
  const s = stub([lone, other], { pages: [other], activeId: lone.id, roots: [lone.id] })
  deleteCommands(s.deps, landing(s)).deleteBlock(lone.id)
  assert.ok(s.log.includes(`active:${other.id}`), '没有父块就用页清单兜底')
  assert.ok(!s.log.includes('today'), '还有页就不回今日')
})

test('派生面里的唯一根：库级软删，不摘行、不换落点（删搜索结果不该补一块空行）', () => {
  /**
   * 搜索预览/查询结果这类面的 `doc.roots` 是**结果集**，「删这一行」等于删这块内容。
   * 摘行那条路会给它补一块空根（`structural.remove` 的 rootRemoveFill：补的块真落进库），
   * 还会 structTail 到新块上 → `focusSourceInMain` 把中心抢过去。所以这种删除只做软删。
   */
  const content = mkBlock('内容块')
  const other = mkBlock('别处')
  const s = stub([content, other], { derivedRoot: (id) => id === content.id })
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlock(content.id), true)
  assert.ok(s.log.includes(`remove:${content.id}`), `走库级软删：${JSON.stringify(s.log)}`)
  assert.ok(!s.log.includes('splice'), `不摘行（摘行会补一块真落进库的空根）：${JSON.stringify(s.log)}`)
  assert.ok(
    !s.log.some((x) => x.startsWith('active:') || x.startsWith('load:') || x === 'today' || x.startsWith('parent:')),
    `不换落点、不抢中心：${JSON.stringify(s.log)}`,
  )
})

test('一天的最后一块：非今天映射为删除这一天；今天有内容照删（清空今天），空槽仍拒绝', () => {
  /**
   * 日期行只读、写入漏斗（`keepWritableSlots`）会在删空后补一块空块：
   *   · 非今天：删最后一块等价于删掉这一天的 journal 块（空天不单独存在）；
   *   · 今天：天不许删，但唯一块有内容时照常删（写出口同笔补空槽＝清空今天）；
   *     只有这一块本来就是空槽时删除才是空转 ⇒ 拒绝并说清原因。
   */
  const day = mkBlock('', { props: { _date: '2020-01-02' } })
  const only = mkBlock('')
  day.children.push(only)
  const s = stub([day], { soleDayOf: (id) => (id === only.id ? day : null) })
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlock(only.id), true, '非今天：成功交出去（删整天）')
  assert.ok(s.log.includes(`remove:${day.id}`), `删的是 journal 天块本身：${JSON.stringify(s.log)}`)
  assert.ok(!s.log.includes(`remove:${only.id}`), `不是只删子块：${JSON.stringify(s.log)}`)

  const todayDay = mkBlock('', { props: { _date: todayISO() } })
  const todayOnly = mkBlock('')
  todayDay.children.push(todayOnly)
  const st = stub([todayDay], { soleDayOf: (id) => (id === todayOnly.id ? todayDay : null) })
  const cmdsToday = deleteCommands(st.deps, landing(st))
  assert.equal(cmdsToday.deleteBlock(todayOnly.id), false, '今天的空槽删除是空转，仍拒绝，不报成功')
  assert.ok(st.log.some((x) => x.startsWith('toast:')), `拒绝要说得出口：${JSON.stringify(st.log)}`)
  assert.ok(!st.log.includes(`remove:${todayDay.id}`), `今天的天不许删：${JSON.stringify(st.log)}`)
  assert.ok(!st.log.includes(`remove:${todayOnly.id}`), `拒绝就不许真删子块：${JSON.stringify(st.log)}`)

  // 今天：唯一块有内容 ⇒ 走编辑器摘行（写出口同笔补空槽）；删的仍是这一块，不是这一天
  const todayContentDay = mkBlock('', { props: { _date: todayISO() } })
  const todayContent = mkBlock('今天的正文')
  todayContentDay.children.push(todayContent)
  const sc = stub([todayContentDay], {
    soleDayOf: (id) => (id === todayContent.id ? todayContentDay : null),
    spliceOut: (id) => id === todayContent.id,
  })
  const cmdsContent = deleteCommands(sc.deps, landing(sc))
  assert.equal(cmdsContent.deleteBlock(todayContent.id), true, '有内容的唯一块照常删')
  assert.ok(sc.log.includes('splice'), `走编辑器摘行（写出口补空槽）：${JSON.stringify(sc.log)}`)
  assert.ok(!sc.log.includes(`remove:${todayContentDay.id}`), `不删今天这一天：${JSON.stringify(sc.log)}`)
  assert.ok(!sc.log.includes(`remove:${todayContent.id}`), `不绕库级软删另走一条：${JSON.stringify(sc.log)}`)

  // 同一天里还有别的块时照常删单块，不把整天带走
  const second = mkBlock('还有别的')
  const day2 = mkBlock('', { props: { _date: '2020-01-02' } })
  const other = mkBlock('')
  day2.children.push(second, other)
  const s2 = stub([day2], { soleDayOf: (id) => (id === other.id ? day2 : null) })
  assert.equal(deleteCommands(s2.deps, landing(s2)).deleteBlock(second.id), true)
  assert.ok(s2.log.includes(`remove:${second.id}`), `有别的块时只删目标块：${JSON.stringify(s2.log)}`)
  assert.ok(!s2.log.includes(`remove:${day2.id}`), `多块的一天不删天：${JSON.stringify(s2.log)}`)
})

test('批量删除：某天的最后一块同样映射为删这一天，并按目标去重；今天的空槽跳过、有内容照删', () => {
  const day = mkBlock('', { props: { _date: '2020-01-02' } })
  const only = mkBlock('')
  day.children.push(only)
  const leaf = mkBlock('别的叶块')
  const s = stub([day, leaf], { soleDayOf: (id) => (id === only.id ? day : null) })
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlocks([only.id, leaf.id, only.id]), true)
  assert.ok(s.log.includes(`txRemove:${day.id}`), `最后一块换成删除这一天：${JSON.stringify(s.log)}`)
  assert.ok(!s.log.includes(`txRemove:${only.id}`), `不单独删子块：${JSON.stringify(s.log)}`)
  assert.ok(s.log.includes(`txRemove:${leaf.id}`), `其它目标照删：${JSON.stringify(s.log)}`)

  // 今天：空槽跳过、不删天
  const todayDay = mkBlock('', { props: { _date: todayISO() } })
  const todayOnly = mkBlock('')
  todayDay.children.push(todayOnly)
  const st = stub([todayDay], { soleDayOf: (id) => (id === todayOnly.id ? todayDay : null) })
  assert.equal(deleteCommands(st.deps, landing(st)).deleteBlocks([todayOnly.id]), false)
  assert.ok(!st.log.includes(`txRemove:${todayDay.id}`))
  assert.ok(!st.log.includes(`txRemove:${todayOnly.id}`))

  // 今天：唯一块有内容 ⇒ 目标仍是这一块（写出口同笔补空槽），不删今天这一天
  const todayContentDay = mkBlock('', { props: { _date: todayISO() } })
  const todayContent = mkBlock('今天的正文')
  todayContentDay.children.push(todayContent)
  const sc = stub([todayContentDay], {
    soleDayOf: (id) => (id === todayContent.id ? todayContentDay : null),
  })
  assert.equal(deleteCommands(sc.deps, landing(sc)).deleteBlocks([todayContent.id]), true)
  assert.ok(sc.log.includes(`txRemove:${todayContent.id}`), `删的是唯一子块：${JSON.stringify(sc.log)}`)
  assert.ok(!sc.log.includes(`txRemove:${todayContentDay.id}`), `不删今天这一天：${JSON.stringify(sc.log)}`)
})

test('isBlankWritableSlot：只有真空可写槽算删除空转，行样式不算内容', () => {
  assert.equal(isBlankWritableSlot(mkBlock('')), true)
  assert.equal(isBlankWritableSlot(mkBlock('', { props: { _style: 'p' } })), true)
  assert.equal(isBlankWritableSlot(mkBlock('字')), false, '有正文')
  assert.equal(isBlankWritableSlot(mkBlock('', { props: { _tags: ['t'] } })), false, '带属性')
  const withChild = mkBlock('')
  withChild.children.push(mkBlock('子'))
  assert.equal(isBlankWritableSlot(withChild), false, '带子块')
  assert.equal(isBlankWritableSlot(page('页')), false, '带身份')
})

test('单删普通父行不加确认，成功提示含活着的孙块、不含已在回收站的子块，叶子保留短提示', () => {
  const parent = mkBlock('父')
  const leaf = mkBlock('叶')
  parent.children.push(withKids(mkBlock('子'), 2), mkBlock('旧', { props: { _deletedAt: 1 } }))
  const s = stub([parent, leaf])
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlock(parent.id), true)
  assert.equal(cmds.deleteBlock(leaf.id), true)
  assert.equal(s.log.includes('confirm'), false)
  assert.deepEqual(s.log.filter((x) => x.startsWith('toast:')), ['toast:已删除这行及 3 个子块', 'toast:已删除'])
})

test('批量删除：祖先去重、一笔事务、一次确认', () => {
  const p = withKids(page('大页'), 2)
  const leaf = mkBlock('叶子')
  const s = stub([p, leaf])
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlocks([p.id, p.children[0]!.id, leaf.id]), true)
  assert.equal(s.log.filter((x) => x === 'run').length, 1, '整批只开一笔事务')
  assert.ok(s.log.includes(`txRemove:${p.id}`), `父块真删：${JSON.stringify(s.log)}`)
  assert.ok(!s.log.includes(`txRemove:${p.children[0]!.id}`), '祖先已删，子块不再重复删')
  assert.ok(s.log.includes(`txRemove:${leaf.id}`), `同级叶子也删：${JSON.stringify(s.log)}`)
  assert.equal(s.log.filter((x) => x === 'confirm').length, 1, '一次批量只问一次')
})

test('批量删除：今天跳过、其余照删（拒绝说得出口）', () => {
  const today = mkBlock('', { props: { _date: todayISO() } })
  const past = mkBlock('', { props: { _date: '2020-01-02' } })
  const s = stub([today, past])
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlocks([today.id, past.id]), true)
  assert.ok(!s.log.includes(`txRemove:${today.id}`), `今天不删：${JSON.stringify(s.log)}`)
  assert.ok(s.log.includes(`txRemove:${past.id}`), `过去的天照删：${JSON.stringify(s.log)}`)
  assert.ok(s.log.some((x) => x.startsWith('toast:')), '拒绝今天要给一句实话')
})

test('批量删除：删掉当前打开的对象 ⇒ 只换一次落点', () => {
  const a = page('A')
  const b = page('B')
  const s = stub([a, b], { pages: [a, b], activeId: a.id, roots: [a.id] })
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlocks([a.id, b.id]), true)
  const landings = s.log.filter((x) => x.startsWith('active:') || x === 'today' || x.startsWith('parent:'))
  assert.equal(landings.length, 1, `一次批量只换一次落点：${JSON.stringify(s.log)}`)
  assert.ok(s.log.includes('today'), `没有页可落就回今日：${JSON.stringify(s.log)}`)
})

test('批量删除：空集与全不存在 ⇒ false（不留下空事务）', () => {
  const s = stub([mkBlock('在')])
  const cmds = deleteCommands(s.deps, landing(s))
  assert.equal(cmds.deleteBlocks([]), false)
  assert.equal(cmds.deleteBlocks(['missing']), false)
  assert.ok(!s.log.includes('run'), '没有目标就不许开事务')
})

test('journalId 是确定性派生的：删除后复活靠它认同一块（这里只钉住「同一天同一个 id」）', () => {
  assert.equal(journalId('2020-01-02'), journalId('2020-01-02'))
})
