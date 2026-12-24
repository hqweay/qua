import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DERIVED_CARDS,
  LF_PROP,
  LIB_DURATIONS,
  LIB_SPRINGS,
  buildDocTree,
  countLfRefs,
  lfMetaOf,
  lfTextOf,
  mkBlock,
  mkPageBlock,
  paperReachMs,
  projectLfBlocks,
  projectLibraryHome,
  stepSpring,
  toggleInlineMark,
  type Block,
  type DocTreeEntry,
} from '../src/core/index.ts'

const textOf = (b: Block): string => b.content.map((r) => (r.t === 'text' ? r.v : '')).join('')

test('资料库面板登记为独立派生入口（lucide:library）', () => {
  const decl = DERIVED_CARDS.find((d) => d.id === 'longlib')
  assert.ok(decl, 'DERIVED_CARDS 含 longlib')
  assert.equal(decl!.icon, 'lucide:library')
  assert.equal(decl!.label, 'ui.longlib.title')
})

test('纸叠卡弹簧：三张纸 90% 到位 ≈ 133 / 158 / 183ms（±1 帧）', () => {
  const times = paperReachMs()
  const expected = [133, 158, 183]
  times.forEach((ms, i) => {
    assert.ok(Math.abs(ms - expected[i]!) <= 17, `paper ${i}: ${ms}ms vs ${expected[i]}ms`)
  })
  assert.ok(times[0]! < times[1]! && times[1]! < times[2]!, '前快后慢')
})

test('纸叠卡弹簧：过冲 6–10%，按下 dip 过冲约 33%；可中断（改目标直接反向）', () => {
  for (const p of LIB_SPRINGS.papers) {
    let s = { x: 0, v: 0 }
    let peak = 0
    for (let i = 0; i < 1200; i++) {
      s = stepSpring(s, 1, p, 0.001)
      peak = Math.max(peak, s.x)
    }
    const overshoot = peak - 1
    assert.ok(overshoot >= 0.05 && overshoot <= 0.11, `overshoot ${overshoot}`)
  }
  // 按下＝dip 朝 1 走一步（阶跃响应过冲约 33%），松手回 0
  let d = { x: 0, v: 0 }
  let peak = 0
  for (let i = 0; i < 1200; i++) {
    d = stepSpring(d, 1, LIB_SPRINGS.dip, 0.001)
    peak = Math.max(peak, d.x)
  }
  assert.ok(peak > 1.25 && peak < 1.41, `dip peak ${peak}`)

  // 可中断：升到一半改目标 0，一步后速度反向
  let mid = { x: 0, v: 0 }
  for (let i = 0; i < 80; i++) mid = stepSpring(mid, 1, LIB_SPRINGS.open, 0.001)
  assert.ok(mid.x > 0.1 && mid.v !== 0)
  let back = mid
  for (let i = 0; i < 6; i++) back = stepSpring(back, 0, LIB_SPRINGS.open, 0.016)
  assert.ok(back.x < mid.x, '改目标后随即回落（可中断）')
})

test('浮层时长：菜单 100ms / Tooltip 150ms / 滑块 180ms / Toast 400ms', () => {
  assert.equal(LIB_DURATIONS.menu, 100)
  assert.equal(LIB_DURATIONS.tooltip, 150)
  assert.equal(LIB_DURATIONS.toggle, 180)
  assert.equal(LIB_DURATIONS.toast, 400)
})

test('长文投影：没有 _lf 的旧块按段落 / 引述 / 代码回落', () => {
  const p = mkBlock('普通段落')
  assert.equal(lfMetaOf(p).k, 'p')
  const q = mkBlock('')
  q.props = { _type: 'core/quote' }
  assert.equal(lfMetaOf(q).k, 'quote')
  const c = mkBlock('')
  c.props = { _type: 'core/code', _code: 'const a = 1' }
  assert.equal(lfMetaOf(c).k, 'code')
  assert.equal(lfTextOf(c), 'const a = 1')
})

test('长文投影：标题 / 任务 / 代码 / 日记引用（现查原文，不拷贝）', () => {
  const journal = mkBlock('')
  journal.props = { _date: '2026-12-22' }
  const target = mkBlock('Pyro 里先调 smoke 密度')
  const h2 = mkBlock('Pyro · 火焰与烟雾', { props: { [LF_PROP]: { k: 'h2' } } })
  const task = mkBlock('整理 Vellum 约束强度测试', { props: { [LF_PROP]: { k: 'task', checked: true } } })
  const code = mkBlock('VEX @density = chf("density");', { props: { [LF_PROP]: { k: 'code', lang: 'vex' } } })
  const ref = mkBlock('', { props: { [LF_PROP]: { k: 'ref', ref: target.id, day: journal.id, view: 'embed' } } })
  const get = (id: string): Block | undefined => ({ [journal.id]: journal, [target.id]: target })[id]

  const blocks = projectLfBlocks([h2, task, code, ref], { get })
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['h2', 'task', 'code', 'ref'],
  )
  assert.equal(blocks[0]!.text, 'Pyro · 火焰与烟雾')
  assert.equal(blocks[1]!.checked, true)
  assert.equal(blocks[2]!.lang, 'vex')
  assert.equal(blocks[3]!.ref!.text, 'Pyro 里先调 smoke 密度')
  assert.equal(blocks[3]!.ref!.date, '2026-12-22')
  assert.equal(blocks[3]!.ref!.missing, false)
  assert.equal(countLfRefs(blocks), 1)

  // 引用不是拷贝：原块改了，再投影一次就是新文字
  target.content = mkBlock('Pyro 里先调 smoke 密度，再加 disturbance').content
  const again = projectLfBlocks([ref], { get })
  assert.equal(again[0]!.ref!.text, 'Pyro 里先调 smoke 密度，再加 disturbance')

  // 目标不在了：标 missing，不造内容
  const gone = projectLfBlocks([ref], { get: () => undefined })
  assert.equal(gone[0]!.ref!.missing, true)
  assert.equal(gone[0]!.ref!.text, '')
})

test('行内格式：粗体 / 斜体 / 行内代码在选区上翻转并写回 text runs 的 mark；空选区不动', () => {
  const text = '新段落：实测回车拆块'
  const runs = [{ t: 'text' as const, v: text }]
  const bold = toggleInlineMark(runs, text, 0, 6, 'bold') as { t: string; v: string; marks?: { bold?: boolean } }[]
  assert.equal(bold.map((r) => r.v).join(''), text)
  assert.equal(bold[0]!.v, '新段落：实测')
  assert.equal(bold[0]!.marks?.bold, true)
  assert.equal(bold[1]!.marks?.bold, undefined)

  // 同一选区再翻一次 ⇒ 去掉粗体
  const plain = toggleInlineMark(bold as never, text, 0, 6, 'bold') as { marks?: { bold?: boolean } }[]
  assert.ok(plain.every((r) => r.marks?.bold !== true))

  // 斜体叠加在粗体上，两块相邻格式各自保留
  const both = toggleInlineMark(bold as never, text, 2, 8, 'italic') as { v: string; marks?: { bold?: boolean; italic?: boolean; code?: boolean } }[]
  assert.equal(both.map((r) => r.v).join(''), text)
  assert.ok(both.some((r) => r.marks?.bold && r.marks?.italic))
  assert.ok(both.some((r) => r.marks?.bold && !r.marks?.italic))

  // 空选区 = 不翻
  const same = toggleInlineMark(runs, text, 3, 3, 'italic')
  assert.deepEqual(same, runs)
})

test('首页投影：目录树里的笔记本 → 页面 → 子页，未进树的页面落进未分组', () => {
  const nb = mkPageBlock('Houdini 学习')
  nb.props = { ...(nb.props ?? {}), lfNotebook: true }
  const main = mkPageBlock('Houdini 学习/Houdini 学习地图')
  const sub = mkPageBlock('Houdini 学习/Houdini 学习地图/Pyro 参数')
  const loose = mkPageBlock('阅读摘录/安静的设计原则')
  const pages = [nb, main, sub, loose]
  const entries: DocTreeEntry[] = [
    { id: 'e-nb', ref: nb.id, parent: '', ord: 'a0' },
    { id: 'e-main', ref: main.id, parent: 'e-nb', ord: 'a0' },
    { id: 'e-sub', ref: sub.id, parent: 'e-main', ord: 'a0' },
  ]
  const byId = new Map(pages.map((p) => [p.id, p]))
  const tree = buildDocTree(entries, { get: (id) => byId.get(id), targets: () => [] })
  const home = projectLibraryHome(tree, pages, (id) => byId.get(id), '未分组')

  assert.equal(home.notebooks.length, 2)
  const real = home.notebooks[0]!
  assert.equal(real.id, `nb:${nb.id}`)
  assert.equal(real.name, 'Houdini 学习')
  assert.deepEqual(real.docIds, [main.id, sub.id])
  assert.equal(real.virtual, false)

  const mainDoc = home.docs.find((d) => d.id === main.id)!
  const subDoc = home.docs.find((d) => d.id === sub.id)!
  assert.equal(mainDoc.title, 'Houdini 学习地图')
  assert.equal(mainDoc.subpages, 1)
  assert.equal(subDoc.parentId, main.id)

  const unsorted = home.notebooks[1]!
  assert.equal(unsorted.virtual, true)
  assert.equal(unsorted.name, '未分组')
  assert.deepEqual(unsorted.docIds, [loose.id])
  const looseDoc = home.docs.find((d) => d.id === loose.id)!
  assert.equal(looseDoc.title, '安静的设计原则', '显示取地址叶子')
  assert.equal(looseDoc.notebookId, 'unsorted')
  assert.equal(home.docs.some((d) => d.id === nb.id), false, '笔记本本身不算文档')
})

test('首页投影：没有目录树时所有页面都在未分组，不凭空造笔记本', () => {
  const a = mkPageBlock('欢迎使用相')
  const b = mkPageBlock('写作示范')
  const tree = buildDocTree([], { get: () => undefined, targets: () => [] })
  const home = projectLibraryHome(tree, [a, b], () => undefined, '未分组')
  assert.equal(home.notebooks.length, 1)
  assert.equal(home.notebooks[0]!.virtual, true)
  assert.equal(home.docs.length, 2)
  assert.equal(textOf(a), '欢迎使用相')
})
