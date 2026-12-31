/**
 * **单主体屏根行大标题**：冗余正文行判据、估高与 DOM/CSS 契约。
 *
 * 判据：
 *   · 页/标签/命名根把别名头排成大标题；正文与主名重复或是空才隐藏，数据一字不动；
 *   · 标签 chip 紧跟标题，引用数/冲突徽章在标题行最右端（标签槽 .blk-tags 与行尾徽标槽 .blk-meta 分工）；
 *   · 普通行的标签槽与 .tx 同处 .blk-flow 行内流，徽标仍住行尾 .blk-meta；
 *   · 封面在标题上方，`--head-rows`/rail/估高与标题行高同源；窄屏降一档且不横溢；
 *   · 普通行/非单主体屏不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkBlock, mkPageBlock, mkTagBlock } from '../src/core/index.ts'
import { textRuns } from '../src/core/model/runs.ts'
import {
  ALIAS_HEAD_H,
  LINE_H,
  MANAGE_ROW_H,
  PROP_LINE_H,
  SUBJECT_TITLE_GAP_H,
  SUBJECT_TITLE_HEAD_H,
  rootDescriptionHidden,
  visibleRowHeight,
} from '../src/view/editor/block-dom.ts'
import { subjectRelationsOf } from '../src/view/editor/subject-relations.ts'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const subjectHeight = (b: Parameters<typeof visibleRowHeight>[0], extra = 0, manage = 0, cover = 0): number =>
  visibleRowHeight(b, extra, false, 0, manage, false, false, cover, true)

test('根正文行判据：空或与主名/叶子重复才隐藏，真实描述保留且不改模型', () => {
  const page = mkPageBlock('暗黑灯火')
  assert.equal(rootDescriptionHidden(page), true, '默认页 content＝主名：重复行隐藏')
  assert.equal(page.content.length > 0, true, '判据只读模型：正文数据原样保留')
  assert.equal(page.children.length, 1, '新建页的空首子块仍是正文落点，不因隐藏描述行被删')

  const tag = mkTagBlock('番剧')
  assert.equal(rootDescriptionHidden(tag), true, '标签默认 content＝主名：重复行隐藏')

  const unnamed = mkPageBlock()
  assert.equal(rootDescriptionHidden(unnamed), true, '空正文（未命名页）不占空行')

  const described = mkPageBlock('标题')
  described.content = textRuns('这是一段作者写的真实描述')
  assert.equal(rootDescriptionHidden(described), false, '与标题不同的描述保留')
  described.content = textRuns('   ')
  assert.equal(rootDescriptionHidden(described), true, '只有空白也按空行处理')

  const path = mkPageBlock('占位')
  path.props = { ...(path.props ?? {}), _aliases: ['分组/叶子'] }
  path.content = textRuns('分组/叶子')
  assert.equal(rootDescriptionHidden(path), true, '正文＝完整主名（含路径）也隐藏')
  path.content = textRuns('叶子')
  assert.equal(rootDescriptionHidden(path), true, '正文＝显示叶子也隐藏')
  path.content = textRuns('另一句话')
  assert.equal(rootDescriptionHidden(path), false, '不同描述保留')

  const plain = mkBlock('普通块正文')
  assert.equal(rootDescriptionHidden(plain), false, '无别名普通块不走隐藏判据')
  const textMode = mkPageBlock('按正文显示')
  textMode.props = { ...(textMode.props ?? {}), _display: 'text' }
  assert.equal(rootDescriptionHidden(textMode), false, '_display=text 不生成别名头，正文行仍是主内容')
})

test('估高：单主体屏根行按大标题算，隐藏正文行不占 LINE_H，封面/管理档同源', () => {
  const page = mkPageBlock('标题')
  const base = visibleRowHeight(page)
  assert.equal(base, LINE_H, '列表里的页面标题与重复正文只占一行')
  assert.equal(visibleRowHeight(mkTagBlock('分类')), LINE_H, '列表中的标签只占一行')
  assert.equal(visibleRowHeight(mkBlock('正文')), LINE_H, '普通块仍按一行估算')
  assert.equal(subjectHeight(page), SUBJECT_TITLE_HEAD_H, '冗余正文行隐藏：只计大标题头高')
  assert.ok(SUBJECT_TITLE_HEAD_H > ALIAS_HEAD_H, '大标题头比旧别名头更高')

  assert.equal(
    subjectHeight(page, 0, 1),
    SUBJECT_TITLE_HEAD_H + SUBJECT_TITLE_GAP_H + MANAGE_ROW_H,
    '管理档属性区额外算标题下间距（与 CSS margin-top 同源）',
  )
  assert.equal(subjectHeight(page, 1), SUBJECT_TITLE_HEAD_H + ALIAS_HEAD_H, '面包屑头单独按普通头高计')

  const described = mkPageBlock('标题')
  described.content = textRuns('真实描述')
  assert.equal(visibleRowHeight(described), 2 * LINE_H, '列表中的独立描述另占一行')
  assert.equal(subjectHeight(described), SUBJECT_TITLE_HEAD_H + LINE_H, '真实描述作为副标题行继续占 LINE_H')
  assert.equal(subjectHeight(described) - subjectHeight(page), LINE_H)

  assert.equal(subjectHeight(page, 0, 0, 240), SUBJECT_TITLE_HEAD_H + 240, '封面高度直接叠加，互不覆盖')
  assert.equal(
    subjectHeight(page, 1, 1, 168),
    SUBJECT_TITLE_HEAD_H + ALIAS_HEAD_H + SUBJECT_TITLE_GAP_H + MANAGE_ROW_H + 168,
    '封面 + 面包屑 + 大标题 + 管理档组合仍逐项相加',
  )

  const plain = mkBlock('聚焦普通块')
  assert.equal(subjectHeight(plain), visibleRowHeight(plain), '无别名根保持原估高（普通块聚焦不放大）')

  const textMode = mkPageBlock('按正文显示')
  textMode.props = { ...(textMode.props ?? {}), _display: 'text' }
  assert.equal(subjectHeight(textMode), visibleRowHeight(textMode), '_display=text 无别名头，估高不变')
})

test('标题取有序直接上级和直接下级，忽略普通引用、标签成员、间接下级、悬空和重复边', () => {
  const parent = mkTagBlock('娱乐记录')
  const other = mkPageBlock('年度计划')
  const child = mkPageBlock('电影')
  const ordinary = mkBlock('无名下级')
  const byId = new Map([parent, other, child, ordinary].map((b) => [b.id, b]))
  const find = (id: string) => byId.get(id)
  for (const b of [mkTagBlock('看番记录'), mkPageBlock('追剧清单')]) {
    const incoming = [
      { kind: 'belongsTo', from: child.id, to: b.id },
      { kind: 'belongsTo', from: child.id, to: b.id },
      { kind: 'belongsTo', from: ordinary.id, to: b.id },
      { kind: 'belongsTo', from: 'grandchild', to: child.id },
      { kind: 'tag', from: 'member', to: b.id },
      { kind: 'inline', from: 'ref', to: b.id },
    ] as const
    const height = (root: boolean, links: boolean) => visibleRowHeight(b, 0, false, 0, 0, false, false, 0, root, links)
    const baseline = height(true, false)
    b.props = { ...b.props, _belongsTo: [parent.id, 'missing', other.id, parent.id], _tags: [other.id] }
    const order = (_id: string, side: 'parents' | 'children') => side === 'parents'
      ? ['missing', other.id, other.id] : [ordinary.id]
    assert.deepEqual(subjectRelationsOf(b, find, incoming, order), {
      parents: [other.id, parent.id], children: [ordinary.id, child.id],
    })
    assert.equal(height(true, true), baseline + PROP_LINE_H)
    assert.equal(height(false, true), height(false, false))
    b.props._belongsTo = ['missing']
    assert.equal(subjectRelationsOf(b, find, []), null)
    assert.deepEqual(subjectRelationsOf(b, find, incoming), { parents: [], children: [child.id, ordinary.id] })
    const rank = (id: string) => [id === ordinary.id ? 1 : 2]
    assert.deepEqual(subjectRelationsOf(b, find, [...incoming].reverse(), undefined, rank)?.children, [ordinary.id, child.id])
    assert.deepEqual(subjectRelationsOf(b, find, incoming, () => [child.id], rank)?.children, [child.id, ordinary.id])
    assert.deepEqual(subjectRelationsOf(b, find, [], undefined, rank, () => true)?.parents, ['missing'])
    b.props._display = 'text'
    assert.equal(height(true, true), LINE_H)
  }
  const plain = mkBlock('普通块')
  plain.props = { _aliases: ['别名'], _belongsTo: [parent.id] }
  assert.equal(subjectRelationsOf(plain, find, []), null)
  plain.props = { ...plain.props, _date: '2026-04-01', _lists: ['page'] }
  assert.equal(subjectRelationsOf(plain, find, []), null)
})

test('DOM 契约：大标题/按钮收进标题行、标签槽挂入标题行、冗余正文行可被光标叫出', () => {
  const blockDom = read('src/view/editor/block-dom.ts')
  const renderOps = read('src/view/editor/render-ops.ts')
  const find = read('src/app/wiring/find.ts')

  assert.match(blockDom, /el\.dataset\.subjectRoot = '1'/, '单主体屏根行打标记（CSS/估高同一判据）')
  assert.match(
    blockDom,
    /if \(subjectRootRow && aliasShown && rootDescriptionHidden\(b\)\) el\.dataset\.rootDescHidden = '1'/,
    '只有单主体屏 + 有别名 + 判据命中才隐藏根正文行',
  )
  assert.match(blockDom, /name\.className = 'blk-alias-name ui-ellipsis'/, '大标题保留单行省略策略与全名 tip')
  assert.match(
    blockDom,
    /if \(subjectRootRow\) \{\s*\n\s*const acts = document\.createElement\('span'\)\s*\n\s*acts\.className = 'blk-alias-acts'\s*\n\s*acts\.append\(config, props\)\s*\n\s*head\.appendChild\(acts\)/,
    '根行把配置/属性按钮收进 .blk-alias-acts 并挂进 head',
  )
  assert.match(
    blockDom,
    /head\.appendChild\(name\)[\s\S]*?acts\.append\(config, props\)\s*\n\s*head\.appendChild\(acts\)/,
    'DOM 位于 title name 后（不再挂到标题行尾部）',
  )
  assert.match(blockDom, /\} else \{\s*\n\s*head\.append\(config, props\)\s*\n\s*\}/, '普通行按钮仍直接排在名字后')
  assert.match(
    blockDom,
    /if \(aliasActs\) titleHead\.appendChild\(aliasActs\)\s*\n\s*if \(hostTags\) titleHead\.appendChild\(hostTags\)\s*\n\s*if \(hostMeta\) titleHead\.appendChild\(hostMeta\)\s*\n\s*if \(rowActs && actsOnTitle\) titleHead\.appendChild\(rowActs\)/,
    '根行标题行按 动作 → 标签 → 徽章 → 身体动作 排（折/全屏住标题行，描述行显隐挪不走）',
  )
  assert.match(blockDom, /if \(hostTags && !tagsInFlow\) el\.appendChild\(hostTags\)/, '无正文流的异常行退回行级标签槽')
  assert.match(blockDom, /if \(hostMeta\) el\.appendChild\(hostMeta\)/, '行尾徽章槽挂在行级')
  assert.match(blockDom, /flow\.appendChild\(hostTags\)/, '普通行把标签槽挂进 .blk-flow 文本流')
  assert.match(
    blockDom,
    /ALLOWED_ROW_CHILDREN: ReadonlySet<string> = new Set\(\[[\s\S]*?'blk-alias'[\s\S]*?'blk-flow'[\s\S]*?'blk-tags'[\s\S]*?'blk-meta'/,
    'DOM 白名单登记 blk-alias / blk-flow / blk-tags / blk-meta',
  )
  assert.match(renderOps, /makeRefBadgeEl\(r\.block\.id, refSourcesOf\(this\.ed\.badgeSourcesOf\(r\.block\.id\)\)\)/, '引用数徽章仍由 makeRefBadgeEl 生成')
  assert.match(renderOps, /makeConflictBadgeEl\(r\.block\.id, entriesOf\(r\.block\)\.length/, '冲突徽章仍同由 makeConflictBadgeEl 生成')
  assert.match(renderOps, /rowTagsEl\(a\)\?\.innerHTML/, '锚点行复用判据走共享的标签槽 helper')
  assert.match(
    renderOps,
    /private adoptRowContent\(el: HTMLElement, nextEl: HTMLElement\): void \{[\s\S]*?for \(const a of \[\.\.\.nextEl\.attributes\]\)[\s\S]*?el\.setAttribute\(a\.name, a\.value\)[\s\S]*?\n  \}/,
    '单行 io 重画（保留 .left 的快路）整批同步行根属性（含 data-root-desc-hidden），描述写出/清空时布局立即切换',
  )
  assert.match(find, /rowTagsEl\(row\)/, '页内查找走共享的标签槽 helper')
})

test('CSS 契约：大标题字号/换行、标签与徽章同排右侧、隐藏正文行、覆盖与轨线几何', () => {
  const css = read('src/styles/blocks.css')
  const start = css.indexOf('/* ---------------------------------------------------------- 单主体屏根行大标题')
  const end = css.indexOf('.blk.drag-src', start)
  assert.ok(start > 0 && end > start, '大标题样式段存在')
  const section = css.slice(start, end)

  assert.match(section, /--subject-title-fs:\s*var\(--ui-fs-2xl\)/, '复用 2xl 字号阶梯做大标题')
  assert.match(section, /--subject-title-lh:\s*calc\(var\(--subject-title-fs\) \* var\(--ui-lh-tight\)\)/, '大标题行高与估高同源')
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-alias\s*\{[^}]*height:\s*var\(--subject-title-lh\);[^}]*font-size:\s*var\(--subject-title-fs\);[^}]*line-height:\s*var\(--ui-lh-tight\);[^}]*font-weight:\s*var\(--ui-fw-medium\);/,
    '大标题：大号、600、紧行高、固定行高（虚拟化估高可控）',
  )
  assert.match(section, /\.blk-alias-name\s*\{[^}]*flex:\s*0 1 auto;[^}]*font-size:\s*inherit;/, '标题名继承大标题字号并在窄屏可收缩省略')
  assert.match(section, /\.blk-alias-acts\s*\{[^}]*display:\s*inline-flex;[^}]*flex:\s*0 0 auto;/, '配置和属性按钮始终占位，窄屏不压缩')
  assert.doesNotMatch(
    section,
    /\.blk-alias-acts\s*\{[^}]*margin-inline-start:\s*auto/,
    '动作组不再用 auto margin 被甩到标题行最右端',
  )
  assert.doesNotMatch(
    section,
    /\] > \.blk-alias > \.blk-alias-acts\s*\{/,
    '不再有单独把动作组推离标题名的覆盖规则',
  )
  assert.doesNotMatch(section, /\.blk-alias-acts\s*\{[^}]*(?:opacity|visibility):|\.blk-alias:(?:hover|focus-within) \.blk-alias-acts/, '配置和属性常显，不依赖悬停或聚焦')
  assert.match(section, /\.blk-alias-acts > \.blk-alias-btn\s*\{[^}]*opacity:\s*1;/, '标题按钮保持完整对比度')
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-alias > \.blk-tags\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;[^}]*max-width:\s*none;/,
    '标题行标签槽吃掉标题右侧剩余宽度（不再受普通行 40% 封顶）',
  )
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-alias > \.blk-meta\s*\{[^}]*flex:\s*0 0 auto;[^}]*margin-inline-start:\s*0;/,
    '引用数/冲突徽章独占行尾徽标槽，贴在标题行最右端',
  )
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-alias > \.blk-acts\s*\{[^}]*align-self:\s*center;[^}]*margin-inline-start:\s*auto;[^}]*font-size:\s*var\(--blk-fs\);/,
    '折/全屏动作组住标题行：按正文档字号算按钮盒、贴标题行右缘',
  )
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\]\[data-root-desc-hidden='1'\]:not\(\[data-caret='1'\]\) > \.blk-flow\s*\{\s*display:\s*none;/,
    '冗余正文行隐藏但光标进入时由 data-caret 叫出（不丢编辑入口）',
  )
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-flow > \.tx\s*\{[^}]*font-size:\s*var\(--ui-fs-md\);[^}]*font-weight:\s*var\(--ui-fw-normal\);/,
    '真实描述作为副标题显示',
  )
  assert.match(
    section,
    /\.blk\[data-subject-root='1'\]\[data-alias='1'\] > \.blk-props-manage\s*\{\s*margin-top:\s*var\(--ui-gap-4\);/,
    '标题与管理档属性区之间留呼吸间距',
  )
  assert.match(
    section,
    /\(var\(--head-rows, 0\) - 1\) \* \(var\(--ui-head-h\) \+ var\(--ui-gap-1\)\)/,
    '隐藏正文行时自段起点上移到标题行（含面包屑/封面的偏移）',
  )
  assert.match(
    section,
    /var\(--subject-title-lh\) - var\(--ui-head-h\)/,
    '有副标题行时段起点按大标题替换一档普通头高',
  )
  assert.match(
    section,
    /> \.rail-self::after\s*\{[^}]*var\(--subject-title-lh\) \/ 2 \+ var\(--ui-rail-gap\)/,
    '标题行内块标（半行高）与延续线起点仍共中线',
  )
  assert.match(section, /@media \(max-width: 720px\)[\s\S]*?--subject-title-fs:\s*var\(--ui-fs-xl\);/, '窄屏降一档字号')
  assert.doesNotMatch(section, /var\(--c-/, '新增样式只用语义 --ui-* token')

  assert.match(
    css,
    /:is\(#editor, \.dock-window-editor\)\[data-presentation='document'\] \.blk\[data-doc-root='1'\]\[data-alias='1'\] > \.left\s*\{\s*\n\s*font-size:\s*var\(--ui-fs-md\);\s*\n\}/,
    '文档模式仍保留副标题行块标字号规则',
  )
  assert.match(
    css,
    /:is\(#editor, \.dock-window-editor\)\[data-presentation='document'\] \.blk\[data-doc-root='1'\]\[data-alias='1'\]:not\(\[data-root-desc-hidden='1'\]\) > \.left\s*\{[^}]*margin-left:\s*0;[^}]*left:\s*calc\(-1 \* \(var\(--ui-content-offset\) \+ var\(--ui-gutter-shift\)\)\);/,
    '文档模式副标题行：块标悬挂不把标题挤出行',
  )
  // 非根普通行仍走原有小头；标签槽在正文流里 inline（不再吃行宽）
  assert.match(css, /\.blk-alias\s*\{[^}]*height:\s*var\(--ui-head-h\);[^}]*color:\s*var\(--ui-text-secondary\);/, '普通别名头高度口径不变')
  assert.match(css, /\.blk \.blk-flow > \.blk-tags\s*\{[^}]*display:\s*inline;[^}]*max-width:\s*none;/, '普通行标签槽与正文同处 inline 流')
})
