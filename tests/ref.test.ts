/**
 * **引用解析 ＋ 呈现摘要**的纯逻辑测试。
 *
 * 这里钉的是五件在界面上难复现、但又正是「改名传播」全部内容的事：
 *   ① 显示名来自目标的**主名叶子 > 呈现摘要**，`label` 只在解析不到时兜底；
 *   ② 目标改名（改 `_aliases`）⇒ 解析结果跟着变（**不需要回头改 run**）；
 *   ③ 目标被删 ⇒ `dangling` ＋ 沿用 `label`（错指要看得见，不假装解析成功）；
 *   ④ journal 的正文是空的 ⇒ 显示**日期投影**，不是「无标题」；
 *   ⑤ 一行只有原子（引用／图片／链接）⇒ 呈现摘要读得出东西，不是「无标题」，
 *      且引用解析带预算——互引环在有限层内落回快照，不炸栈。
 *
 * ⚠️ 写正文（描述）**不该**改引用显示名：地址只有 `_aliases` 一份。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Block } from '../src/core/index.ts'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { MATH_TYPE, setBlockType } from '../src/core/model/types.ts'
import { renameAlias, blockLabel, blockSummary, summaryText, copyTextOf, resolveRef, resolveRefs, danglingView, anchorWriteOf, showsTargetName, canWriteRefAnchor, refRunKind } from '../src/core/index.ts'
import { displayTextOf } from '../src/core/identity/alias.ts'
import { journalDateLabel } from '../src/core/identity/journal.ts'
import { mathRunOf, textRuns, type RefRun, type Run } from '../src/core/model/runs.ts'

const b = (id: string, text: string, extra: Partial<Block> = {}): Block => ({ id, content: textRuns(text), children: [], ...extra })
const named = (id: string, alias: string, text = '', extra: Partial<Block> = {}): Block =>
  b(id, text, { ...extra, props: { ...(extra.props ?? {}), _aliases: [alias] } })

/** 森林 → `find`（与 `BlockStore.find` 同一语义：整片森林里按 id 找） */
const finder = (forest: readonly Block[]) => (id: string): Block | undefined => {
  const walk = (list: readonly Block[]): Block | undefined => {
    for (const x of list) {
      if (x.id === id) return x
      const inner = walk(x.children)
      if (inner) return inner
    }
    return undefined
  }
  return walk(forest)
}

/** 一枚引用 run（解析只看 `label` 与 `to`） */
const ref = (extra: Partial<RefRun> = {}): RefRun => ({
  id: 'a1',
  t: 'ref',
  label: '旧名字',
  ...extra,
})

test('① 目标存在 ⇒ 显示主名叶子，不是插入时的 label 快照', () => {
  const forest = [named('p1', '真正的名字', '一段描述')]
  const a = ref({ label: '旧名字', to: 'p1' })
  const v = resolveRef(finder(forest), a)
  assert.equal(v.label, '真正的名字', '主名优先于正文')
  assert.equal(v.state, 'resolved')
})

test('①b 名字带 / ⇒ 引用显示**叶子**（全名仍用于解析）', () => {
  const forest = [named('p1', '项目/设计/规范', '描述')]
  const v = resolveRef(finder(forest), ref({ to: 'p1' }))
  assert.equal(v.label, '规范')
})

test('①c 没有名字时才回落到正文', () => {
  const forest = [b('p1', '  正文做名字  ')]
  const v = resolveRef(finder(forest), ref({ to: 'p1' }))
  assert.equal(v.label, '正文做名字')
})

test('② 改名传播：改主名 ⇒ 解析结果跟着变，原子本身一个字节都没动', () => {
  const target = named('p1', '甲', '描述')
  const forest = [target]
  const a = ref({ label: '甲', to: 'p1' })
  const before = JSON.stringify(a)

  assert.equal(resolveRef(finder(forest), a).label, '甲')
  renameAlias(forest, target, '甲', '乙')
  assert.equal(resolveRef(finder(forest), a).label, '乙')

  // 这条是「靠解析传播，不靠批量改 run」的判据：run 没被回写过
  assert.equal(JSON.stringify(a), before, '改名不该回头改 run')
})

test('②b 写正文（描述）不改引用显示名：地址只有 `_aliases` 一份', () => {
  const target = named('p1', '甲', '旧描述')
  const forest = [target]
  writeBlockContent(target, textRuns('新描述'))
  assert.equal(
    resolveRef(finder(forest), ref({ to: 'p1' })).label,
    '甲',
    '正文是描述，不是名字',
  )
})

test('③ 目标被删 ⇒ dangling ＋ 沿用 label（错指要看得见，不假装解析成功）', () => {
  const forest = [named('p1', '甲')]
  const a = ref({ label: '甲', to: 'p1' })
  assert.equal(resolveRef(finder(forest), a).state, 'resolved')

  forest.length = 0
  const v = resolveRef(finder(forest), a)
  assert.equal(v.state, 'dangling')
  assert.equal(v.label, '甲', 'dangling 时显示用户最后见过的名字（fallback）')
})

test('③b 没有 to 的引用 ⇒ dangling（seed 的悬空样本就是这条）', () => {
  const v = resolveRef(finder([]), ref({ label: '这份页面还没写' }))
  assert.equal(v.state, 'dangling')
  assert.equal(v.label, '这份页面还没写')
})

test('④ journal 的正文是空的 ⇒ 显示日期投影，不是「无标题」', () => {
  const forest = [b('j1', '', { props: { _date: '2026-10-20' } })]
  const v = resolveRef(finder(forest), ref({ label: '某天', to: 'j1' }))
  assert.equal(v.state, 'resolved')
  assert.ok(/\d{4}/.test(v.label), `应显示日期投影：${v.label}`)
  assert.notEqual(v.label, '无标题')
})

test('④b 没有名字、正文空白的页 ⇒ 兜底「无标题」（不是空字符串）', () => {
  const forest = [b('p1', '   ')]
  const v = resolveRef(finder(forest), ref({ label: 'x', to: 'p1' }))
  assert.equal(v.label, '无标题')
})

test('blockLabel：主名叶子 > 正文；`_display` 不影响引用；journal 空日期退回名字/正文', () => {
  assert.equal(blockLabel(named('p', 'A/B', '描述')), 'B')
  assert.equal(blockLabel(b('p', '  甲  ')), '甲')
  // `_display` 只决定「这一行自己的头」怎么显示，不参与引用解析
  assert.equal(blockLabel({ ...named('p', '甲', '描述'), props: { _aliases: ['甲'], _display: 'text' } }), '甲')
  // `_date` 为空时没有可显示的投影 ⇒ 退回正文（此时为空 ⇒ 兜底文案）
  assert.equal(blockLabel(b('j', '', { props: { _date: '' } })), '无标题')
  /**
   * ⚠️ **日记块有日期时显示日期**：日记的正文恒空、也没有别名，`displayNameOf` 给空串。
   * 任何「这一块叫什么」都必须用它（`blockLabel`）而不是 `displayNameOf(...) || id` ——
   * 后者会把日记块显示成裸 id（真实踩过：属性面板的候选 chip）。
   */
  const day = b('j2', '', { props: { _date: '2026-11-15' } })
  assert.ok(/\d{4}/.test(blockLabel(day)), `日记块应显示日期投影：${blockLabel(day)}`)
  assert.notEqual(blockLabel(day), '无标题')
})

test('blockLabel：空标题的代码块读首行，空文档才退「未命名代码」；图表块读图表名', () => {
  const diagram = b('d1', '', { props: { _type: 'core/code', _lang: 'mermaid', _code: 'flowchart LR\n  A --> B' } })
  assert.equal(blockLabel(diagram), 'Mermaid 图表')
  const plainCode = b('c1', '', { props: { _type: 'core/code', _lang: 'ts', _code: '\n  const x = 1\nconst y = 2' } })
  assert.equal(blockLabel(plainCode), 'const x = 1')
  const emptyCode = b('c2', '', { props: { _type: 'core/code', _lang: 'ts', _code: '  \n\t' } })
  assert.equal(blockLabel(emptyCode), '未命名代码')
  // 写了标题的图表块：标题优先，兜底只在空标题时出面
  const titled = b('d2', '登录流程', { props: { _type: 'core/code', _lang: 'mermaid' } })
  assert.equal(blockLabel(titled), '登录流程')
})

test('blockLabel：图片/查询/自动化/露面空标题给各自的脸，不落「无标题」', () => {
  const image = b('i1', '', { props: { _type: 'core/asset', _asset: 'a'.repeat(64) } })
  assert.equal(blockLabel(image), '未命名图片')
  const query = b('q1', '', { props: { _query: { where: { any: [] } } } })
  assert.equal(blockLabel(query), '未命名查询')
  const auto = b('a1', '', { props: { _automation: { triggers: [{ kind: 'manual' }] } } })
  assert.equal(blockLabel(auto), '未命名自动化')
  // 露面块没有自己的标题行：名字跟随源块（不是宿主自己兜「无标题」）
  const host = b('e1', '', { props: { _type: 'core/view-embed', _embed: { block: 'q1', view: '' } } })
  assert.equal(blockLabel(host, finder([host, query])), '未命名查询')
  const gone = b('e2', '', { props: { _type: 'core/view-embed', _embed: { block: 'missing', view: '' } } })
  assert.equal(blockLabel(gone, finder([gone])), '无标题')
})

test('blockLabel：空正文只有块标签 ⇒ 名字取首枚标签名（显示名，不是地址）', () => {
  const tag = named('t1', '日记', '', { props: { _lists: ['tag'] } })
  const group = b('g1', '', { props: { _tags: ['t1'] } })
  assert.equal(blockLabel(group, finder([tag, group])), '日记')
  assert.equal(blockLabel(group), '无标题', '无查找器解析不到标签 ⇒ 仍走旧兜底')
  assert.equal(blockLabel(b('g2', '我的日记', { props: { _tags: ['t1'] } }), finder([tag])), '我的日记', '自己的正文/别名仍优先')
  assert.equal(blockLabel(b('g3', '', { props: { _tags: ['missing'] } }), finder([tag])), '无标题', '悬空标签不冒充名字')
  assert.equal(blockLabel(tag, finder([tag, group])), '日记', '标签块自己的名字不受影响')
})

test('resolveRefs：按 atomId 返回（不是按位置，顺序变了也不会张冠李戴）', () => {
  const forest = [named('p1', '甲'), named('p2', '乙')]
  const find = finder(forest)
  const runs: RefRun[] = [
    { id: 'x', t: 'ref', label: '旧甲', to: 'p1' },
    { id: 'y', t: 'ref', label: '旧乙', to: 'p2' },
    { id: 'z', t: 'ref', label: '孤的', to: 'nope' },
  ]
  const m = resolveRefs(find, runs)
  assert.equal(m.get('x')?.label, '甲')
  assert.equal(m.get('y')?.label, '乙')
  assert.equal(m.get('z')?.state, 'dangling')
  // 反序取一遍：结果与顺序无关
  assert.equal(resolveRefs(find, [...runs].reverse()).get('x')?.label, '甲')
})

test('danglingView：占位符还在但原子记录没了时的兜底', () => {
  const v = danglingView('未知原子')
  assert.deepEqual(v, { label: '未知原子', state: 'dangling', kind: 'page' })
})

/**
 * **锚文本叠在现算名之上**：显示链只有一条，
 * resolved ＝ `anchor ?? 现算名`，dangling ＝ `anchor ?? label ?? ''`。
 */
test('A1 resolved：anchor 压过目标现算出来的名字；目标改名只影响没有 anchor 的那些引用', () => {
  const target = named('p1', '甲', '描述')
  const forest = [target]
  const find = finder(forest)
  const anchored = ref({ to: 'p1', anchor: '合同第三版' })
  const plain = ref({ to: 'p1' })
  assert.equal(resolveRef(find, anchored).label, '合同第三版', 'anchor 是用户显式写的显示名')
  assert.equal(resolveRef(find, plain).label, '甲')

  // 改名：anchor 那一处**不动**（这正是它存在的理由），没有 anchor 的那一处跟着变
  renameAlias(forest, target, '甲', '乙')
  assert.equal(resolveRef(find, anchored).label, '合同第三版')
  assert.equal(resolveRef(find, plain).label, '乙')
})

test('A1a 行内标签的锚文本只能清回主名，不能改成任意字', () => {
  assert.equal(canWriteRefAnchor({ flavor: 'tag' }, ''), true, '清空＝回到主名')
  assert.equal(canWriteRefAnchor({ flavor: 'tag' }, '   '), true, '空白等于清空')
  assert.equal(canWriteRefAnchor({ flavor: 'tag' }, '自定义'), false, '不给任意字：会出现 #自定义指向别的标签')
  assert.equal(canWriteRefAnchor({}, '合同第三版'), true, '普通引用仍可任意命名这一处')
})

test('A1b anchor 是空串 ⇒ 不当作「用户写了空名字」，照样按现算名显示', () => {
  const forest = [named('p1', '甲')]
  // 空串与「没写」在库里是同一个形状（写空＝删键），所以判据只看非空
  assert.equal(resolveRef(finder(forest), ref({ to: 'p1', anchor: '' })).label, '甲')
})

test('A2 dangling：anchor ?? label；两者皆无 ⇒ 空串占位（现状不变）', () => {
  const forest = [named('p1', '甲')]
  const find = finder(forest)
  // 目标还在：label 不参与（它是快照，不是显示名）
  assert.equal(resolveRef(find, ref({ to: 'p1', label: '旧名字', anchor: '锚' })).label, '锚')

  forest.length = 0
  const dangling = finder(forest)
  assert.equal(resolveRef(dangling, ref({ to: 'p1', label: '旧名字', anchor: '锚' })).label, '锚', 'anchor 优先')
  assert.equal(resolveRef(dangling, ref({ to: 'p1', label: '旧名字' })).label, '旧名字', '没有 anchor ⇒ 快照兜底')
  assert.equal(resolveRef(dangling, ref({ to: 'p1', label: undefined })).label, '', '两者皆无 ⇒ 空串')
  // 状态始终是 dangling：anchor 不给「解析成功」的错觉
  assert.equal(resolveRef(dangling, ref({ to: 'p1', anchor: '锚' })).state, 'dangling')
})

test('A2b anchor 不是身份：它不进 `_aliases`，也不影响任何一次「按名字取块」', () => {
  const target = named('p1', '甲')
  const forest = [target]
  const a = ref({ to: 'p1', anchor: '合同第三版' })
  resolveRef(finder(forest), a)
  assert.deepEqual(target.props?._aliases, ['甲'], '解析是纯读：不回写 run，也不回写目标')
  assert.equal(JSON.stringify(a), JSON.stringify({ id: 'a1', t: 'ref', label: '旧名字', to: 'p1', anchor: '合同第三版' }))
})

/**
 * 引用目标的**呈现身份**只看归属：`props._tags` 非空 ⇒ `obj`。
 *
 * 这条看起来像漏判（一个页被打了块标签就显示成「实例」），其实是口径：
 * 归属即实例 —— 打上标签的块同时也是那个标签的一条记录。
 * 钉住它，是为了下次有人觉得「页不该算实例」时先撞到断言，而不是先改代码。
 */
test('kind 只看归属：带 `_tags` 的页也算实例，标签类优先，其余是页', () => {
  const forest: Block[] = [
    // 标签类：`_lists` 里有 tag ⇒ 判 tag（先于归属）
    b('t', '咖啡', { props: { _aliases: ['咖啡'], _lists: ['tag'], _tags: ['t'] } }),
    // 页 + 块标签：地址在了，但归属非空 ⇒ obj（口径如此）
    named('p', '星巴克', '一家店', { props: { _aliases: ['星巴克'], _lists: ['page'], _tags: ['t'] } }),
    // 普通内容块 + 块标签 ⇒ obj
    b('r', '一杯拿铁', { props: { _tags: ['t'] } }),
    // 只有正文里那枚行内提及（`_tags` 为空）⇒ 还是 page
    b('m', '提到咖啡', { props: {} }),
    named('q', '干净页'),
  ]
  const find = finder(forest)
  assert.equal(resolveRef(find, { to: 't' }).kind, 'tag', '露面为 tag 的块先判标签类')
  assert.equal(resolveRef(find, { to: 'p' }).kind, 'obj', '带归属的页也是那个标签的实例')
  assert.equal(resolveRef(find, { to: 'r' }).kind, 'obj', '归属非空即实例（不看正文）')
  assert.equal(resolveRef(find, { to: 'm' }).kind, 'page', '没有归属 ⇒ 不是实例')
  assert.equal(resolveRef(find, { to: 'q' }).kind, 'page')
})

/**
 * **这一枚 run 屏幕上的种类**只看 run 的显式风味，不看目标身份：
 * 普通引用指向带标签的块仍是普通页引用；显式 tag/obj 恒按自身呈现。
 */
test('refRunKind：普通引用恒是 page；显式 tag/obj 不看目标身份', () => {
  const forest: Block[] = [
    b('t', '咖啡', { props: { _aliases: ['咖啡'], _lists: ['tag'] } }),
    b('r', '一杯拿铁', { props: { _tags: ['t'] } }),
  ]
  const find = finder(forest)
  const ordinaryObj = ref({ to: 'r' })
  assert.equal(resolveRef(find, ordinaryObj).kind, 'obj', '目标身份仍是带归属的实例')
  assert.equal(refRunKind(ordinaryObj), 'page', '普通引用不因目标带标签变成实例')

  const tagRun = ref({ to: 'r', flavor: 'tag' })
  assert.equal(refRunKind(tagRun), 'tag', '显式 tag 指向实例仍是行内标签')

  const objRun = ref({ to: 't', flavor: 'obj' })
  assert.equal(refRunKind(objRun), 'obj', '显式 obj 指向标签类仍是实例胶囊')

  const ordinaryTag = ref({ to: 't' })
  assert.equal(refRunKind(ordinaryTag), 'page', '普通引用指向标签类也按页引用')
})

/**
 * **可读文本只有一个来源**（`displayTextOf`）。
 *
 * 它此前藏在 `refTitle` 的日记特判里；一旦「按文本匹配」的查询也用得上它，
 * 第二份实现就会出现——于是把投影上移成函数，`refTitle` 只负责兜底文案。
 * 这里钉的是「上移没有改变任何一句话」：投影本身逐字相等，兜底仍旧只发生在 `refTitle`。
 */
test('U1 displayTextOf：日记 ⇒ 日期投影（不是空串、不是「无标题」）', () => {
  const j = b('j', '', { props: { _date: '2026-10-26' } })
  assert.equal(displayTextOf(j), journalDateLabel('2026-10-26'))
  assert.notEqual(displayTextOf(j), '')
  assert.notEqual(displayTextOf(j), '无标题')
})

test('U1b displayTextOf：主名叶子 > 正文；都空 ⇒ 空串（不兜「无标题」）', () => {
  assert.equal(displayTextOf(named('p', 'A/B', '描述')), 'B')
  assert.equal(displayTextOf(b('p', '  正文  ')), '正文')
  assert.equal(displayTextOf(b('p', '   ')), '', '空就是空：查询拿「无标题」去匹配会命中一批怪东西')
})

test('U2 blockLabel 与 displayTextOf 对日记是同一个串（收成一个入口，不是两份答案）', () => {
  for (const date of ['2026-10-26', '2026-01-01', '2026-12-31']) {
    const j = b(`j-${date}`, '', { props: { _date: date } })
    assert.equal(blockLabel(j), displayTextOf(j))
  }
})

/* ------------------------------------------------- 呈现摘要（原子进得来） */

/** 造带任意 run 的块 */
const withRuns = (id: string, runs: Run[], extra: Partial<Block> = {}): Block => ({
  id,
  content: runs,
  children: [],
  ...extra,
})

test('S1 呈现摘要逐 run 读法：文本连成流、链接读文本、图片读文件名快照', () => {
  const runs: Run[] = [
    { t: 'text', v: '看 ' },
    { id: 'l1', t: 'link', v: '官方文档', url: 'https://x' },
    { t: 'text', v: '，配图 ' },
    { id: 'a1', t: 'asset', asset: 'ab12', label: '发票.jpg' },
  ]
  assert.equal(summaryText(runs), '看 官方文档，配图 发票.jpg')
  // 没带文件名快照的图片：占位「图片」，不许读成空
  assert.equal(summaryText([{ id: 'a2', t: 'asset', asset: 'cd34' }]), '图片')
})

test('S1b 复制投影：引用出现解析目标名、#标签带 #、实例不带 #、不吞选区首尾空格（与 summaryText 的差别）', () => {
  const runs: Run[] = [
    { t: 'text', v: '  括号：' },
    { id: 'r1', t: 'ref', label: '旧快照', to: 'p1' },
    { t: 'text', v: '。用完 ' },
    { id: 'r2', t: 'ref', label: '旧标签', to: 'tag1', flavor: 'tag' },
    { t: 'text', v: ' 与 ' },
    { id: 'r3', t: 'ref', label: '旧记录', to: 'rec1', flavor: 'obj' },
  ]
  const find = finder([
    named('p1', '写作示范', '目标描述'),
    named('tag1', '标签名', '', { props: { _lists: ['tag'] } }),
    named('rec1', '记录名', '', { props: { _tags: ['tag1'] } }),
  ])
  // 首尾空格是用户划进去的内容，不能像 summaryText 那样 trim（输入开头的两个空格必须留下）；
  // `#` 只属于标签（屏幕那一格就是 `#标签名`）；实例屏幕上只有名字，复制不多带 `#`；
  // 引用读现名而不是插入时的快照。
  assert.equal(copyTextOf(runs, find), '  括号：写作示范。用完 #标签名 与 记录名')
  // 没有 find ⇒ 退回快照，同样不 trim；显式 tag 仍带 #，显式 obj 不带
  assert.equal(copyTextOf(runs), '  括号：旧快照。用完 #旧标签 与 旧记录')
})

test('S2 一行只有一个块引用 ⇒ 呈现摘要就是目标的名字（面包屑的「无标题」由此修掉）', () => {
  const line = withRuns('host', [{ id: 'r1', t: 'ref', label: '设计方案', to: 'p1' }])
  const find = finder([line, named('p1', '设计方案', '目标正文')])
  assert.equal(blockLabel(line, find), '设计方案')
  // 引用 chip 的语义同一条链（resolveRef → blockLabel）
  assert.equal(resolveRef(find, ref({ to: 'host' })).label, '设计方案')
})

test('S2b 目标的名字链优先：有主名的目标读主名，不读它正文', () => {
  const forest = [named('p1', '甲', '这是描述')]
  const line = withRuns('host', [{ id: 'r1', t: 'ref', to: 'p1' }])
  assert.equal(blockLabel(line, finder(forest)), '甲')
})

test('S3 呈现摘要「空就是空」（不兜底的是 blockSummary，兜底的是 blockLabel）', () => {
  assert.equal(blockSummary(b('p', '   ')), '')
  assert.equal(blockLabel(b('p', '   ')), '无标题')
  // 混合行：引用没写快照、目标也不在 ⇒ 引用那一格读空，但前面的字还在
  const line = withRuns('host', [{ t: 'text', v: '开头 ' }, { id: 'r1', t: 'ref', to: 'gone' }])
  assert.equal(blockSummary(line, finder([])), '开头')
})

test('S4 预算制：摘要里的引用解析到目标的名字，目标自己的引用退回快照（不无限追链）', () => {
  // A 引 B（B 无名、正文只有一枚指向 C 的引用），C 有名
  const c = named('c', '丙')
  const bLine = withRuns('bl', [{ id: 'rb', t: 'ref', label: '丙', to: 'c' }])
  const aLine = withRuns('al', [{ id: 'ra', t: 'ref', label: 'bl', to: 'bl' }])
  const find = finder([aLine, bLine, c])
  // chip 指向 A：A 的引用解析到 B 的标签，B 自己那层（引用 C）不再现算——取快照「丙」
  assert.equal(resolveRef(find, ref({ to: 'al' })).label, '丙')
  // 直接呈现 A：同一份答案
  assert.equal(blockLabel(aLine, find), '丙')
})

test('S4b 互引环不炸：A 引 B、B 引 A，块标签在预算内落回快照并终止', () => {
  const a = withRuns('a', [{ id: 'ra', t: 'ref', label: '乙行', to: 'b' }])
  const bLine = withRuns('b', [{ id: 'rb', t: 'ref', label: '甲行', to: 'a' }])
  const find = finder([a, bLine])
  // 有 find：解析一层后预算耗尽 ⇒ 快照名（不是无限递归，也不会栈溢出）
  assert.equal(blockLabel(a, find), '乙行')
  // 没有 find：全部走快照，同一答案
  assert.equal(blockLabel(a), '乙行')
})

test('C1 替身染目标的身份色：显式 `_color` 带进 RefView；无色与非法值不带；dangling 不带', () => {
  // 显式色（板 key 与 hex 同一值域）
  const red = named('red', '红块', '', { props: { _color: 'red' } })
  const hex = named('hex', '自色', '', { props: { _color: '#ff0000' } })
  const plain = named('plain', '无色')
  const bad = named('bad', '坏值', '', { props: { _color: 'not-a-color' } })
  const find = finder([red, hex, plain, bad])
  assert.equal(resolveRef(find, ref({ to: 'red' })).color, 'red')
  assert.equal(resolveRef(find, ref({ to: 'hex' })).color, '#ff0000')
  assert.equal(resolveRef(find, ref({ to: 'plain' })).color, undefined)
  // 非法值按缺席处理（「无颜色」是合法态，渲染回落中性）
  assert.equal(resolveRef(find, ref({ to: 'bad' })).color, undefined)
  assert.equal(resolveRef(find, ref({ to: 'gone' })).color, undefined)
})

test('C1b 替身前置目标图标：显式 `_icon` 带进 RefView；结构旗 hash 不带（`#` 装饰已是那个信号）；dangling 不带', () => {
  const star = named('st', '有脸', '', { props: { _icon: 'lucide:star' } })
  const tag = named('tg', '有脸签', '', { props: { _lists: { tag: ['self'] } } })
  const plain = named('pl', '无脸')
  const find = finder([star, tag, plain])
  assert.equal(resolveRef(find, ref({ to: 'st' })).icon, 'lucide:star')
  // 标签块的结构旗脸是 hash：行内 `#名` 已经画出 #，再画一枚是同一句话说两遍
  assert.equal(resolveRef(find, ref({ to: 'tg' })).icon, undefined)
  assert.equal(resolveRef(find, ref({ to: 'pl' })).icon, undefined)
  assert.equal(resolveRef(find, ref({ to: 'gone' })).icon, undefined)
})

test('C2 借色借形同一资格：目标自己的缺席、恰一个有显式脸色的标签 ⇒ 替身借到', () => {
  const tag = named('tg', '蓝签', '', { props: { _color: 'blue', _icon: 'lucide:star' } })
  // 成员：归属指向有色标签（_tags 存标签块 id），自己不配色不配脸
  const member = named('m', '成员', '', { props: { _tags: ['tg'] } })
  const find = finder([tag, member])
  // 块标借色借形同一份判据：脸染蓝带星，替身也染蓝带星
  assert.equal(resolveRef(find, ref({ to: 'm' })).color, 'blue')
  assert.equal(resolveRef(find, ref({ to: 'm' })).icon, 'lucide:star')
  // 两个有色标签 ⇒ 环：替身取第一色（与块标内点同）
  const tag2 = named('tg2', '红签', '', { props: { _color: 'red' } })
  const multi = named('mm', '多签', '', { props: { _tags: ['tg', 'tg2'] } })
  const find2 = finder([tag, tag2, multi])
  assert.equal(resolveRef(find2, ref({ to: 'mm' })).color, 'blue')
})

test('C3 改名输入的原样提交不覆盖：预填名原样回车 ⇒ 继续跟随目标（不写 anchor）', () => {
  // 没有 anchor：输入框预填的是目标现算名，原样提交 ⇒ 空串（维持「不覆盖」）
  assert.equal(anchorWriteOf(undefined, '项目计划', '项目计划'), '')
  // 已有 anchor：此刻显示的就是它，原样提交 ⇒ 原值（写入口判无变化，不产 op）
  assert.equal(anchorWriteOf('合同第三版', '合同第三版', '合同第三版'), '合同第三版')
  // 真改了 ⇒ 写用户打的字（两侧空白去掉）
  assert.equal(anchorWriteOf(undefined, '项目计划', '  这个方案 '), '这个方案')
  // 清空 ⇒ 删键（回到跟随）
  assert.equal(anchorWriteOf('合同第三版', '合同第三版', ''), '')
  // dangling：快照名原样提交同样不覆盖
  assert.equal(anchorWriteOf(undefined, '旧名字', '旧名字'), '')
})

test('C4 targetLabel：显示名被覆盖后，目标自己的名字仍可读（tooltip 用它）', () => {
  const target = named('t', '项目计划')
  const find = finder([target])
  const shown = resolveRef(find, ref({ to: 't', anchor: '*' }))
  assert.equal(shown.label, '*', '这一处读作符号')
  assert.equal(shown.targetLabel, '项目计划', '指向谁仍读得出来')
  const plain = resolveRef(find, ref({ to: 't' }))
  assert.equal(plain.label, '项目计划')
  assert.equal(plain.targetLabel, '项目计划')
  // dangling 没有可解析的目标名：不给 targetLabel，退回显示名/快照
  const gone = resolveRef(find, ref({ to: 'gone', anchor: '*' }))
  assert.equal(gone.state, 'dangling')
  assert.equal(gone.targetLabel, undefined)
})

test('C5 括号只在显示目标名时成立：alias（尤其 *）不画 [[ ]]', () => {
  const target = named('t', '项目计划')
  const find = finder([target])
  // 显示名覆盖成符号：不是目标的名字 ⇒ 不画括号
  const shown = resolveRef(find, ref({ to: 't', anchor: '*' }))
  assert.equal(showsTargetName({ anchor: '*' }, shown), false)
  // 没有覆盖：显示的就是目标名 ⇒ 画括号
  assert.equal(showsTargetName({}, resolveRef(find, ref({ to: 't' }))), true)
  // 固定成目标当前名：显示结果仍是目标名 ⇒ 括号成立（跟随/固定不改变外观）
  assert.equal(showsTargetName({ anchor: '项目计划' }, resolveRef(find, ref({ to: 't', anchor: '项目计划' }))), true)
  // dangling：无 anchor 是快照（画括号）；有 anchor 是别名（不画）
  assert.equal(showsTargetName({}, resolveRef(find, ref({ to: 'gone' }))), true)
  assert.equal(showsTargetName({ anchor: '*' }, resolveRef(find, ref({ to: 'gone', anchor: '*' }))), false)
})

test('数学式：复制带定界符，数学块的脸读源而不是「无标题」', () => {
  const inline = b('m1', '')
  inline.content = [...textRuns('质能 '), mathRunOf('E=mc^2'), ...textRuns(' 结束')]
  assert.equal(copyTextOf(inline.content), '质能 $E=mc^2$ 结束')

  const display = mkBlock('')
  setBlockType(display, MATH_TYPE)
  display.props = { ...(display.props ?? {}), _math: 'e^{i\\pi}+1=0' }
  const find = finder([display])
  assert.equal(blockLabel(display, find), 'e^{i\\pi}+1=0', '数学块的脸是身体里的 TeX 源')
})
