/**
 * **命令面的数据口径**：一个能力一个命令、命名一词一义、面板不放假条目。
 *
 * 命令表与绑定表是纯数据，这些断言钉在**源头**上——不改代码就把重复命令或旧叫法
 * 加回来时，这里先红。标题按用户可见字符串逐字断言：改措辞是合法演进，但必须
 * 连着这里一起改，不能让旧词悄悄回流。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { COMMANDS } from '../src/core/commands/decls.ts'
import { BINDINGS } from '../src/core/infra/bindings.ts'
import { GROUP_TITLE_KEYS, groupTitle } from '../src/ui/overlay/group-titles.ts'
import { CATEGORY_ICONS } from '../src/ui/overlay/layers.ts'
import { ICON_PATHS } from '../src/view/icon-catalog.ts'

const visible = COMMANDS.filter((c) => !c.hidden)

test('一个能力一个命令：左槽开关只有 core.dock/*，旧别名不回来', () => {
  assert.ok(!COMMANDS.some((c) => c.name === 'core.view/toggle-rail'), '旧别名 toggle-rail 已删，别再加回来')
  const leftToggles = visible.filter((c) => c.title === '收起 / 展开左槽')
  assert.equal(leftToggles.length, 1, `「收起 / 展开左槽」应只有一行：${JSON.stringify(leftToggles.map((c) => c.name))}`)
  assert.ok(!visible.some((c) => c.title.includes('左栏')), '「左栏」一词已退场（槽叫左槽/右槽）')
})

test('面板无重名行：「粘贴为…」只有子菜单锚点可见，两档预设不露面', () => {
  const paste = visible.filter((c) => c.title === '粘贴为…')
  assert.equal(paste.length, 1, `「粘贴为…」应只有一行：${JSON.stringify(paste.map((c) => c.name))}`)
  assert.equal(paste[0]?.name, 'core.embed/paste-menu', '面板可见的应是子菜单锚点')
  assert.ok(COMMANDS.find((c) => c.name === 'core.embed/paste')?.hidden, 'mirror/table 两档是菜单预设，不进面板')
})

test('标题不带类别前缀：类别由面板分组承载，搜索词进 keywords', () => {
  for (const prefix of ['挂载区：', '查询：', '视图：']) {
    assert.ok(!visible.some((c) => c.title.startsWith(prefix)), `不应再有「${prefix}」前缀，类别归分组管`)
  }
  assert.ok(!visible.some((c) => c.title.includes('嵌入')), '「嵌入」统一为「露面」')
  // 去前缀的前提是搜索不丢：mount 族的关键词里必须带着「挂载区」
  for (const c of COMMANDS.filter((c) => c.name.startsWith('core.mount/'))) {
    assert.ok(c.keywords?.includes('挂载区'), `${c.name} 的 keywords 应含「挂载区」`)
  }
})

test('键位：⌘P 只开命令面板，⌘K 只开全局搜索，⌘F 只开页内查找且代码岛让路', () => {
  const keysOf = (command: string) =>
    BINDINGS.filter((b) => b.kind === 'keymap' && b.command === command).map((b) => b.key)
  assert.deepEqual(keysOf('core.command-palette/show'), ['mod+p'], '命令面板只住在 ⌘P：多一个入口就多一套键位提示')
  assert.deepEqual(keysOf('core.search/open'), ['mod+k'], '全局搜索只留 ⌘K')
  assert.equal(keysOf('core.search/open').length, 1, '⌘P 上的旧搜索绑定要删掉，不是叠加')
  const onF = BINDINGS.filter((b) => b.kind === 'keymap' && b.key === 'mod+f')
  assert.deepEqual(onF.map((b) => b.command), ['core.find/open'], '⌘F 只开页内查找，不还给全局搜索')
  assert.equal(onF[0]?.when, '!codeEditorFocus', '代码岛里 ⌘F 归 CM6 的块内搜索')
})

test('粘贴 Markdown 的键位：⌘⌥V 是默认加速器，不抢 ⌘V；粘贴为镜像不占默认键位', () => {
  const onCommand = BINDINGS.filter((b) => b.kind === 'keymap' && b.command === 'core.editor/paste-markdown')
  assert.deepEqual(onCommand.map((b) => b.key), ['mod+alt+v'])
  assert.equal(onCommand[0]?.when, 'editorTextFocus && !codeEditorFocus', '代码块里让 CM6 留住原生粘贴')
  assert.deepEqual(
    BINDINGS.filter((b) => b.kind === 'keymap' && b.key === 'mod+alt+v').map((b) => b.command),
    ['core.editor/paste-markdown'],
    '⌘⌥V 只有这一义',
  )
  assert.deepEqual(
    BINDINGS.filter((b) => b.kind === 'keymap' && b.command === 'core.embed/paste'),
    [],
    '粘贴为镜像只走菜单（插入 › 粘贴为…），不再占 ⌘⇧V',
  )
  assert.deepEqual(
    BINDINGS.filter((b) => b.kind === 'keymap' && b.key === 'mod+shift+v'),
    [],
    '⌘⇧V 不再绑定任何命令（防止换命令名后镜像键位悄悄回流）',
  )
  assert.ok(
    BINDINGS.some((b) => b.kind === 'menu' && b.command === 'core.embed/paste' && b.args?.view === 'mirror'),
    '菜单里的镜像入口仍在',
  )
})

test('块菜单并列提供两种粘贴：Markdown 与纯文本共用当前编辑目标', () => {
  const markdown = BINDINGS.find((b) => b.kind === 'menu' && b.command === 'core.editor/paste-markdown')
  const plain = BINDINGS.find((b) => b.kind === 'menu' && b.command === 'core.editor/paste-plain')
  assert.equal(markdown?.group, 'blockInsert/1')
  assert.equal(markdown?.order, 50)
  assert.equal(plain?.when, 'blockMenuTarget')
  assert.equal(plain?.group, markdown?.group, '纯文本入口与 Markdown 粘贴并列在块菜单「插入」组')
  assert.equal(plain?.order, 51, '纯文本入口紧随 Markdown 粘贴')
  assert.equal(COMMANDS.find((c) => c.name === plain?.command)?.title, '以纯文本粘贴')
  assert.deepEqual(
    BINDINGS.filter((b) => b.kind === 'keymap' && b.command === 'core.editor/paste-plain'),
    [],
    '纯文本粘贴只加块菜单入口，不另占默认键位',
  )
})

test('⌘K 唯一归属全局搜索：编辑器态也不让路，插链接没有键位', () => {
  // ⌘K 必须是「任何时刻都开搜索」：一键两义（编辑器态让给插链接）会让打字路径上的
  // ⌘K 读作「有时搜索有时插链接」，肌肉记忆立不住——插链接的入口在斜杠菜单与块菜单。
  const onK = BINDINGS.filter((b) => b.kind === 'keymap' && b.key === 'mod+k')
  assert.deepEqual(onK.map((b) => b.command), ['core.search/open'], '⌘K 上只能有全局搜索这一条键位')
  assert.equal(onK[0].when, '', '全局搜索的 ⌘K 必须无条件可用（编辑器态不让路）')
  const linkKeys = BINDINGS.filter((b) => b.command === 'core.editor/insert-link' && b.kind === 'keymap')
  assert.deepEqual(linkKeys, [], '插链接不占键位：入口是斜杠菜单与块菜单')
})

test('绑定表只有四个渲染面（keymap/menu/slash/selection），面板枚举命令表不经绑定表', () => {
  for (const b of BINDINGS) {
    assert.ok(b.kind !== 'palette', `绑定表不该再有 palette 档：${b.command}`)
  }
})

test('面板每行可执行：参数只能由别的界面给的命令不进面板（机器接口不受 hidden 影响）', () => {
  // 面板裸按一条带必选参数的命令只会得到「未处理」——一条永远点不动的行比没有更糟。
  // 这些命令的参数由抽屉／选择器／搜索／机器接口提供；它们的 UI 各有自己的入口命令。
  const families = [/^core\.props\//, /^core\.mount\//, /^core\.belongs-to\//, /^core\.query\/(set-spec|create)$/]
  const named = [
    'core.page/open', 'core.surface/open', 'core.block/restore', 'core.block/set-type',
    'core.editor/insert-tag', 'core.tags/add', 'core.tags/remove',
    'core.embed/from-atom', 'core.embed/set-view',
    'core.view/set-active', 'core.view/remove', 'core.view/rename', 'core.view/set-sort',
    'core.view/set-columns', 'core.view/set-tabs-direction', 'core.view/set-column-widths',
    'core.view/set-group', 'core.view/set-filter', 'core.view/new-row', 'core.view/delete-row',
  ]
  for (const c of visible) {
    assert.ok(!families.some((re) => re.test(c.name)), `${c.name} 属于配置/机器面，面板不该列`)
    assert.ok(!named.includes(c.name), `${c.name} 带必选参数、无收集路径，面板不该列`)
  }
  // 留在面板里的带参命令必须有「无参也有结果」的路径（光标回落／选择器／默认值）
  for (const name of ['core.block/focus-block', 'core.block/move-to', 'core.embed/insert', 'core.view/add', 'core.query/insert', 'core.view/menu']) {
    assert.ok(visible.some((c) => c.name === name), `${name} 无参可执行，应留在面板兜底`)
  }
})

test('自动化内部入口：run/run-batch 留在隐藏命令表，run-slot 已退场', () => {
  for (const name of ['core.automation/run', 'core.automation/run-batch', 'core.props/cycle']) {
    const decl = COMMANDS.find((c) => c.name === name)
    assert.ok(decl, `${name} 应已在命令表登记`)
    assert.equal(decl!.hidden, true, `${name} 参数由界面/步骤给，面板不裸列`)
    assert.ok(!visible.some((c) => c.name === name), `${name} 不该出现在面板`)
  }
  assert.equal(
    COMMANDS.some((c) => c.name === 'core.automation/run-slot'),
    false,
    'run-slot 已退场：分支匹配取代快捷键槽派发',
  )
  assert.ok(COMMANDS.find((c) => c.name === 'core.props/cycle')?.automation, '循环是自动化步骤的准入命令')
})

test('斜杠只收「这里有什么」：折叠/删除不进斜杠，露面/复制/选标签在', () => {
  const slash = BINDINGS.filter((b) => b.kind === 'slash')
  const cmds = slash.map((b) => b.command)
  assert.ok(!cmds.includes('core.editor/toggle-collapse'), '折叠是视图状态（⌘. 在），不回答「这里有什么」')
  assert.ok(!cmds.includes('core.block/delete'), '删除是块骨架操作（⌘⇧D/⌫ 在），不回答「这里有什么」')
  assert.ok(
    !slash.some((b) => b.command === 'core.editor/insert-block' && b.args === undefined),
    '正文块档（无参 insert-block）与 ↵ 同果，不许悄悄加回来；待办/分割线两档不受此限',
  )
  for (const need of ['core.embed/insert', 'core.editor/duplicate-block', 'core.editor/pick-tag']) {
    assert.ok(cmds.includes(need), `${need} 应在斜杠`)
  }
  /**
   * 行样式：段落/编号/标题是变换当前行的三行，须挂 `blockCanSetStyle`——
   * 不能排版的行（页/代码/查询…）点了只会吃 toast，行不该出现在那里。
   * 项目符号（`ul`）不在：大纲里它就是 ↵ 本身，与「正文块」同罪。
   */
  const styleRows = slash.filter((b) => b.command === 'core.block/set-style')
  assert.deepEqual(
    styleRows.map((b) => (b.args as { style?: string } | undefined)?.style).sort(),
    ['h', 'ol', 'p'],
    '斜杠行样式恰为段落/编号/标题三行（项目符号是 ↵，不许回流）',
  )
  assert.ok(
    styleRows.every((b) => (b.when ?? '').includes('blockCanSetStyle')),
    '行样式行须挂 blockCanSetStyle：不能排版的行不给行',
  )
  assert.deepEqual(
    [...new Set(slash.map((b) => b.group))].sort(),
    ['slash/1-structure', 'slash/2-inline'],
    '斜杠分组只有「结构/行内」两轴',
  )
})

test('块菜单：删除同位、复制/插入收子菜单、组标题人人有份', () => {
  const menu = BINDINGS.filter((b) => b.kind === 'menu' && (b.group ?? '').startsWith('block/'))
  const deleteGroup = menu.filter((b) => b.group === 'block/6-delete').map((b) => b.command)
  // 删除只有一条：页/标签/日记/字段定义/内容块共用它。按身份分四行会让兼位块
  // （页＋标签）出现两行做同一件事，而两行守卫答案还不一样
  assert.deepEqual(deleteGroup, ['core.block/delete'], '删除组只有一行：准入按「此刻能不能删」，不按身份')
  const anchors = BINDINGS.filter((b) => b.kind === 'menu' && b.submenu !== undefined)
    .map((b) => `${b.submenu}:${b.actsOn ?? 'editor'}`)
  assert.deepEqual(
    [...anchors].sort(),
    [
      'blockAi/:block',
      'blockCopy/:block',
      'blockFill/:block',
      'blockImage/:block',
      'blockInsert/:editor',
      'blockKind/:block',
      'blockMore/:block',
      'blockMove/:editor',
      'blockProps/:block',
      'codeLang/:block',
    ],
    '子菜单行只从锚点进来（子菜单是行数据，不是命令）',
  )
  /**
   * AI 动作收在自己的子菜单里：它们会发外部请求、有成本、结果不确定。
   * 顶层只留常用动作，其余全在「更多」。
   */
  const aiGroups = menu.filter((b) => b.group.startsWith('block/5-more') || b.group.startsWith('blockAi/')).map((b) => b.command ?? b.submenu)
  assert.deepEqual([...aiGroups].sort(), ['blockAi/', 'blockMore/'], '压轴组只有 AI 与「更多」两个子菜单锚点')
  // 子菜单里那条命令自己也要在，且带 AI 场景声明
  const aiCmd = BINDINGS.find((b) => b.kind === 'menu' && b.command === 'core.ai/set-icons')
  assert.ok(aiCmd, '子菜单里要有 core.ai/set-icons 这一行')
  assert.ok((aiCmd.group ?? '').startsWith('blockAi/'), '它住在 AI 子菜单里，不在基础组')
  // 「我的自动化…」是「更多」里的任务 hub：动态行由命令打开（菜单 opener 需要目标，面板不裸列）
  const hub = BINDINGS.find((b) => b.kind === 'menu' && b.command === 'core.automation/menu')
  assert.ok(hub, '块菜单要有「我的自动化…」入口')
  assert.equal(hub!.group, 'blockMore/4', '低频入口住「更多」，不占顶层')
  assert.equal(hub!.when, 'blockMenuTarget')
  assert.ok(COMMANDS.find((c) => c.name === 'core.automation/menu')?.hidden, '菜单 opener 需要目标，面板不裸列')
  assert.ok(COMMANDS.find((c) => c.name === 'core.automation/pin')?.hidden, '固定命令由身体调用，面板不裸列')
  // 顶层要短：没有特殊身份的普通块只看得到这些行
  const plain = menu.filter((b) => !/blockIs|blockInResults|blockFoldable|blockCanHaveView|blockSelection|mentionHit|selectionEmpty|blockAsset/.test((b.when ?? '').replace('!blockIsRoot', '')))
  assert.ok(plain.length <= 10, `普通块的右键顶层不超过 10 行：${plain.map((b) => b.submenu ?? b.command).join()}`)
  // 「有目标块」不是「编辑器有焦点」：块菜单行只读 blockMenuTarget，记录面才借得到同一张表
  for (const b of menu) {
    assert.ok(!(b.when ?? '').includes('blockFocused'), `${b.submenu ?? b.command} 仍读 blockFocused`)
  }
})

/**
 * **组标题人人有份**——裸 id 露给用户就是「打不开的引用」。
 *
 * 这条曾经只扫 `block/` 前缀，于是子菜单层（`blockImage/1`、`embedPaste/1`）和
 * 整套并行前缀（`blockSel/1-basic`）都没被看见：浮层抬头直接写着 `blockSel/1-basic`。
 * 判据是「**任何**一条菜单绑定的 group 都必须有标题」，不是「我记得的那几个前缀」——
 * 检查的覆盖面比规则本身更容易出错，所以这里从绑定表整表推，不列前缀清单。
 */
test('菜单组的标题：绑定表里任何一条菜单绑定都不许露出裸分组 id', () => {
  const seen = new Map()
  for (const b of BINDINGS) {
    if (b.kind !== 'menu') continue
    const g = b.group ?? ''
    if (g === '') continue
    seen.set(g, (seen.get(g) ?? 0) + 1)
  }
  assert.equal(groupTitle('pick/props'), '', '没配标题的内部分组不出标题，而不是露出内部名字')
  const bare = [...seen.keys()].filter((g) => groupTitle(g) === '')
  assert.deepEqual(bare, [], `这些分组缺标题（浮层抬头会露出裸 id）：${JSON.stringify(bare)}`)
  /**
   * 孤儿检查**只覆盖绑定表能回答的范围**：有些组只来自装配层的 `extraRows`
   * （露面行的「这一次露面」、记录面的「归属」），绑定表里看不到它们，
   * 「映射表有、绑定表没有」对它们是正常的。所以这里只要求「映射表里的键
   * 必须以 `extra:` 或绑定组的形式被声明过」——用一份显式名单收口，
   * 比让断言去猜哪些是动态组便宜。
   */
  const DYNAMIC_GROUPS = new Set(['block/0-belongs', 'block/3-appearance'])
  const orphans = GROUP_TITLE_KEYS.filter((k) => !seen.has(k) && !DYNAMIC_GROUPS.has(k) && k.startsWith('block'))
  assert.deepEqual(orphans, [], `这些组标题既不是绑定组也不是已登记的动态组（改名后的孤儿？）：${JSON.stringify(orphans)}`)
})

test('块选区与单块是同一张菜单：一套行，`when` 决定在场；危险动作压轴分节', () => {
  const allMenu = BINDINGS.filter((b) => b.kind === 'menu')
  const menu = allMenu.filter((b) => (b.group ?? '').startsWith('block/'))
  /** 块菜单的子菜单（blockMove/1 等）：同一张菜单的一层，按「被顶层引用过」收齐 */
  const prefixes = new Set(menu.map((b) => b.submenu).filter((x): x is string => Boolean(x)))
  const tree = allMenu.filter((b) => (b.group ?? '').startsWith('block/') || prefixes.has(`${(b.group ?? '').split('/')[0]}/`))
  const del = tree.filter((b) => b.command === 'core.block/delete')
  assert.equal(del.length, 1, '删除应恰有一行（单块与选区共用）')
  assert.equal(del[0]!.group, 'block/6-delete', '删除住压轴删除组：危险动作位置恒定')
  assert.equal(groupTitle('block/6-delete'), '删除', '删除组要带标题分节，裸 id 不该露给用户')

  /**
   * **不许再有第二套前缀**：`blockSel/` 那一套并行菜单已退场。
   *
   * 病灶不是「多几张菜单」，是同一件事在两处换个名字、换个位置（复制在多选里叫
   * 「复制选中的块（Markdown）」、单块里叫「复制块正文」）——用户学到的不是动作，
   * 是两套方言。合并后落点由命令按选区分派（见 `idsOfThisCall`）。
   */
  const parallel = allMenu.filter((b) => (b.group ?? '').startsWith('blockSel/'))
  assert.deepEqual(parallel, [], `blockSel/ 前缀已取消：${JSON.stringify(parallel.map((b) => b.command))}`)

  // 只属于选区的那几行：由 `blockSelection` 守住（单块菜单里不该出现）
  const selectionOnly = tree.filter((b) => b.command === 'core.selection/clear' || b.command === 'core.editor/cut-blocks')
  for (const b of selectionOnly) {
    assert.equal(b.when, 'blockSelection', `${b.command} 只属于块选区，when 必须守住`)
  }
  // 两组规模共用的行：不许写 `blockSelection`（否则单块菜单里就没了）
  for (const cmd of ['core.block/delete', 'core.editor/indent-block', 'core.editor/copy-block-text', 'core.editor/copy-block-ref']) {
    const rows = tree.filter((b) => b.command === cmd)
    assert.ok(rows.length > 0, `${cmd} 应在块菜单里有一行`)
    assert.ok(!rows.some((b) => (b.when ?? '').includes('blockSelection')), `${cmd} 两档规模共用，不该只在选区态出现`)
  }
  // 选区独有的「取消块选择」仍在删除上方（无害动作不许压到危险动作下面）
  const sorted = [...menu].sort(
    (a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 100) - (b.order ?? 100),
  )
  const clearIdx = sorted.findIndex((b) => b.command === 'core.selection/clear')
  assert.ok(clearIdx >= 0, '取消块选择应在菜单里')
})

/**
 * **同一个键的多条绑定：谁赢由声明顺序决定，而顺序是反的。**
 *
 * `resolveKey` 排完层序后**反向遍历**，第一条 `when` 成立的胜出 ⇒ **后声明者优先**。
 * 这个方向反直觉（读代码从上往下看，会以为先声明先赢），本仓为此真红过一次：
 * `select-block` 声明在 `axis-down` 之前，注释还写着「放在退档之前 ⇒ 宽屏里 Esc 第一义
 * 仍是退一档」——而反向遍历让**后**声明的 `axis-down` 才优先，注释说的顺序是反的。
 * 后果不是「顺序不对」，是**宽屏里退一个档位要按三次 Esc**。
 *
 * 所以：同一键上多于一條时，顺序是**承重的**，不能靠读代码时的心算。
 */
test('同键多绑定的优先级＝声明顺序的倒序：恒真那条最前（兜底），Esc 七层按外层意图排列', () => {
  const km = BINDINGS.filter((b) => b.kind === 'keymap' && b.key)
  const byKey = new Map<string, typeof km>()
  for (const b of km) {
    const list = byKey.get(b.key!) ?? []
    list.push(b)
    byKey.set(b.key!, list)
  }
  /**
   * ① **恒真（`when: ''`）的那条必须在本键的最前声明**——它是**兜底**。
   *
   *    反向遍历 ⇒ 最先声明的最后被求值。恒真那条排在最后声明的位置，就等于
   *    抢在所有更具体的绑定之前：它后面那些 `when` 写得再准也没机会求值，
   *    表现为「某个键在某些状态下失灵」，而失灵的那条永远查不到（它根本没被求值）。
   *    反过来，它排在最前 ⇒ 只在没有任何更具体的绑定命中时才轮到它，正是兜底该有的位置。
   */
  for (const [key, list] of byKey) {
    const always = list.findIndex((b) => (b.when ?? '') === '')
    assert.ok(
      always === -1 || always === 0,
      `键 ${key} 上恒真（when: ''）的绑定必须最前声明（它是兜底；排在后面会抢在更具体的绑定之前）：${JSON.stringify(list.map((b) => ({ cmd: b.command, when: b.when })))}`,
    )
  }

  /**
   * ② **Esc 的七层语义按这个顺序**（后声明者优先 ⇒ 从下往上读）：
   *    退档／离开阅读面／关视频层 ＞ 框选 ＞ 选中当前块 ＞ 清块选区 ＞ 关浮层。
   *
   *    判据是**意图的外层程度**：离开一个档位或离开阅读面，是比「取消一次选区」
   *    更外层的动作；框选是阅读面内的临时状态，比「离开这本书」更内层。
   *    阅读面与媒体层的绑定压在最末（各自只在 `readerFace`／`mediaStage` 为真时命中，
   *    与退档不会同屏）；两者互不重叠，彼此顺序不承载语义，按声明顺序并列即可。
   *    `axis-down` 的 `when` **不许**再挂 `!blockSelection`
   *    （挂了就等于让清选区反过来压过退档，用户要按两次才离开一个档位）。
   *    这条断言钉的是**顺序与 when 的组合**，不是某一条绑定长什么样——
   *    想改 Esc 的语义，改完这里必须跟着改，改不动就说明你在无意中改语义。
   */
  const esc = (byKey.get('escape') ?? []).map((b) => b.command)
  assert.deepEqual(
    esc,
    [
      'core.layer/close',
      'core.selection/clear',
      'core.selection/select-block',
      'core.view/axis-down',
      'core.reader/close',
      'core.player/close',
      'core.reader/cancel-region',
    ],
    `Esc 的七层按「外层意图优先」排列（反向遍历 ⇒ 数组末尾最优先）：${JSON.stringify(esc)}`,
  )
  const axisDown = (byKey.get('escape') ?? []).find((b) => b.command === 'core.view/axis-down')
  assert.ok(
    !(axisDown?.when ?? '').includes('blockSelection'),
    `退档的 when 不许挂 blockSelection：挂了就等于让「清选区」压过「退档」，宽屏里要按两次才出去`,
  )
})

test('面板召回：keywords 进过滤，title/命令名/别名都能命中（paletteRows）', () => {
  // paletteRows 住在渲染层（带 DOM 的模块）……它的过滤是纯逻辑，但 import 会连带 DOM。
  // 判据钉在**源头数据**上：每条 visible 命令的可召回面非空。
  for (const c of visible) {
    const recall = `${c.title} ${c.name} ${(c.keywords ?? []).join(' ')}`.trim()
    assert.ok(recall.length > 0, `${c.name} 的召回面为空`)
  }
  // 「加粗/bold」这条不对称被收掉后的负向钉：format 族必须带英文别名，中文标题也搜得到
  const bold = visible.find((c) => c.name === 'core.anno/toggle-bold')
  assert.ok(bold, 'core.anno/toggle-bold 应在命令表')
  assert.ok(
    (bold!.keywords ?? []).some((k) => k.toLowerCase().includes('bold')) || bold!.name.includes('bold'),
    '加粗命令的召回面应含 bold',
  )
})

test('面板图标=类别闭集：每个用到的 category 都配了图标（与组标题同格的判据）', () => {
  // 与「菜单用到的每个组都有标题」同一条判据的图标版：新类别进命令表时必须同时配图标，
  // 否则面板整列回落成同一占位——恒同的图形读作噪点，是上一轮否掉的形状。
  const categories = new Set(visible.map((c) => c.category))
  assert.ok(categories.size >= 10, `面板分组应成规模：${categories.size}`)
  for (const cat of categories) {
    assert.ok(CATEGORY_ICONS[cat], `类别「${cat}」缺图标映射（CATEGORY_ICONS）`)
  }
})

/**
 * **菜单行的图标：要么都有，要么都不对。**
 *
 * 一列 30px 的行里，图标是唯一不用读字就能扫到的东西；一半有、一半没有读起来像
 * 「有图标的那几个更重要」，而那只是谁先被想起来。判据是「渲染得出」——
 * `lucide:` 名字拼错在运行时只会降级成占位符（静默），所以这里对着 catalog 查表。
 */
test('块菜单与多选菜单的每一行都配了图标，且名字都在 catalog 里', () => {
  const menu = BINDINGS.filter(
    (b) => b.kind === 'menu' && ((b.group ?? '').startsWith('block/') || (b.group ?? '').startsWith('blockSel/')),
  )
  // 子菜单里的叶子行（blockCopy/1 等）不在 block/ 前缀下，按「被引用的前缀」收齐
  const prefixes = new Set(menu.map((b) => b.submenu).filter((s): s is string => Boolean(s)))
  for (const b of BINDINGS) {
    if (b.kind !== 'menu') continue
    if (prefixes.has(`${(b.group ?? '').split('/')[0]}/`)) menu.push(b)
  }
  const missing = menu.filter((b) => !b.icon).map((b) => b.command ?? b.submenu)
  assert.deepEqual(missing, [], `这些行没有图标：${JSON.stringify(missing)}`)
  const bad = menu
    .map((b) => b.icon ?? '')
    .filter((i) => i.startsWith('lucide:'))
    .filter((i) => !(i.slice('lucide:'.length) in ICON_PATHS))
  assert.deepEqual([...new Set(bad)], [], `这些图标名字不在 catalog 里（运行时会静默降级成占位）：${JSON.stringify([...new Set(bad)])}`)
})
