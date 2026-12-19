/**
 * 演示种子 —— 一份**像真实笔记的库**，同时是**新用户的第一屏**。
 *
 * 默认落点是今日 journal，所以「第一次打开看到什么」由这一屏承担：
 * 一段欢迎、几条马上能上手的操作、外链与行内图片、引用与悬空引用、
 * 提及与归属的分工（`#名` 只占正文一格，行尾 chip 才是归属）、待办两种状态、嵌套，
 * 以及「这一屏可以随便改」的提醒。
 * 顶层另有**属性 / 实例 / 看法**的完整样本：`功能` 标签声明两个属性、几条实例填着值、
 * 一条「功能看板」查询在四张看法（看板 / 表格 / 画廊 / 日历）之间切换；
 * 几条手动『自动化』（「收尾」顺带换图标、「推进状态」、一条交给 AI 配方）让「目录 · 自动化」那一面也有东西可点；
 * 另一条是**圈住父块的事件自动化**：「候选功能」下新建的每一行自动打上「功能」标签；
 * 而「候选功能」本身是一块**普通容器**，配了一张表格看法（`_views` 挂在谁身上都行）——
 * 每个已落地的能力都有一份**能摸到的数据**，而不是一句文档。
 * 一条示例备注（划选写批注）挂在「写作示范」页；槽的样本在**设备侧**（`seedDock()`）：
 * 左槽一只演示收纳盘，两颗快捷卡指到功能看板与写作示范。
 * 「写作示范」页尾另有一本**真 EPUB 样章书**（书卡可点进阅读面）与一条**摘录**
 * （`_cite` 指出处，行尾 chip 点开回原文）；顶层「所有书」查询直接问资产索引要书。
 *
 * 为什么不是一张「欢迎页」：页 / 日记 / 标签都只是块的呈现方式，**开场落点就是真实的
 * 编辑面**——用户看到的第一块不是只读介绍，而是可以拆、可以改、可以撤销的内容。
 *
 * 正文用迷你 DSL 写（见 `inline.ts`），由它解析成 run 序列（文本段带格式、引用与图片是 run）。
 * 三个演示状态（空 / 稀疏 / 降级）在 `states.ts`，冷启动首屏在 `core/infra/bootstrap.ts`：
 * 它们与「满态种子」是**不同的用途**，混在一个文件里会让「改首屏」和「改满态」互相牵连。
 *
 * ⚠️ 内容里的几个名字是**判据**，不是文案：`欢迎使用相` 必须是第一页
 *    （首行＝页块正文、页底查询与反链都挂在它上面），`写作示范` 背着行内内容的样本，
 *    六天的 journal 保证日记流能滚、能向后加载。改它们要连带跑门禁。
 *    `seedDock()` 的快捷卡按确定性 id 指到 `功能看板` 与 `写作示范`——这几块改名可以，
 *    换 id 就要连带 `seedDock()` 与它的断言。
 */
import {
  ACTIVE_VIEW_PROP,
  appendEdge,
  ALIASES_PROP,
  ASSET_PROP,
  ASSET_TYPE,
  builtinCalloutTypes,
  CHILD_PROPS_PROP,
  CODE_TEXT_PROP,
  CODE_TYPE,
  CALLOUT_PROP,
  DIVIDER_TYPE,
  MATH_TEXT_PROP,
  MATH_TYPE,
  QUOTE_TYPE,
  declareField,
  DEFAULT_PROP,
  DOC_MODE_PROP,
  derivedId,
  mkAutomationBlock,
  mkBlock,
  mkCalloutTypesBlock,
  mkObjRecord,
  mkPropDef,
  mkQueryBlock,
  mkTagBlock,
  plainText,
  setChoices,
  shiftISO,
  STYLE_PROP,
  TASK_STATUS_ABANDONED_ID,
  TASK_STATUS_DONE_ID,
  TASK_STATUS_PROP_ID,
  textRuns,
  todayISO,
  VIEWS_PROP,
  type Anno,
  type Block,
  type MountEntry,
  type PropChoice,
} from '../index.ts'
import { writeBlockContent } from '../model/model.ts'
import { insertAt } from '../model/order.ts'
import { ANNOTATES_PROP } from '../relations/annotates.ts'
import { choicesOf } from '../props/choices.ts'
import { taskStatusVocabulary, TASK_STATUS_LABEL } from './task-vocabulary.ts'
import { taskStatusRule } from './task-status-rule.ts'
import { getLocale, t } from '../infra/msg.ts'
import type { Workspace } from '../infra/workspace.ts'
import { DEFAULT_DOCK, type DockPrefs } from '../storage/prefs.ts'
import type { DockEntry } from '../views/dock.ts'
import { forest, longParagraph, LONG_EN, mkJournal, mkPage, resolveRefs, resolveSeedTags, SEED_AT } from './build.ts'
import type { SeedBlock } from './inline.ts'
import { SEED_ASSET_HASH, SEED_BOOK_HASH } from './assets.ts'
import { CITE_PROP } from '../relations/cite.ts'
import { SEED_EN, SEED_EN_LONG_PARAGRAPH } from './seed-en.ts'

/* ------------------------------------------------------- 种子文案的 locale 分派 */

/** 中文是默认；英文走整句映射，没翻到的整句原样留下（便于一眼看出漏项）。 */
const s = (zh: string): string => (getLocale() === 'en' ? (SEED_EN[zh] ?? zh) : zh)

/** 迷你 DSL 的正文与标签在种子层完成本地化，之后才交给 build.ts 解析成 run。 */
function localizeSeed(node: SeedBlock): SeedBlock {
  return {
    ...node,
    text: s(node.text),
    tags: node.tags?.map(s),
    children: node.children?.map(localizeSeed),
  }
}

function seedJournal(date: string, seeds: SeedBlock[]) {
  return mkJournal(date, seeds.map(localizeSeed))
}

function seedPage(title: string, icon: string | undefined, seeds: SeedBlock[], id?: string) {
  return id === undefined
    ? mkPage(s(title), icon, seeds.map(localizeSeed))
    : mkPage(s(title), icon, seeds.map(localizeSeed), id)
}

/* --------------------------------------------------------------- 演示种子 */

export function seedWorkspace(onStatusRule?: (automationId: string) => void): Workspace {
  /* ------------------------------------------------------------ 今日：欢迎与上手 */

  const journal = seedJournal(todayISO(), [
    {
      text: '欢迎来到相 —— 这一屏就是真的编辑面：下面每一行都能改、能拖、能撤销。',
      children: [
        { text: '行尾按 Enter 建下一块，Tab / ⇧Tab 缩进与反缩进；拖行左侧的把手，整段跟着走。' },
        { text: '选中一段字试试 ⌘B 加粗、⌘I 斜体、⌘E 高亮、⌘＋反引号行内代码；划选气泡里还能写备注。' },
        { text: '行首敲 / 呼出插入菜单；⌘P 搜全部命令，⌘K 按关键词找块，记不住快捷键也没关系。' },
        { text: '想把常去的块钉在手边：Shift+点击在侧槽开一扇窗，⌘⌥2 收放右槽。' },
        { text: '界面有中文与英文：⌘, 打开设置就能切，命令、菜单和这份导览会跟着变。' },
      ],
    },
    {
      text: '感兴趣、有疑问，或想找人聊聊？欢迎加入 QQ 群「qua 双链笔记」（群号 1044063116），用 QQ 搜群号就能找到。',
    },
    {
      text: '几个值得先存下的地址：',
      children: [
        // 这几行是**首屏唯一的外链样本**：点一下交给系统浏览器、⌥ 看详情（地址与「打开」）。
        // 显示名留空 ⇒ 显示地址本身，读者一眼看见要去哪；换成「仓库」这种名字就只剩一处可点的字。
        { text: '下载安装包　[](https://github.com/hqweay/qua/releases) （Windows 与 macOS）' },
        { text: '仓库　[](https://github.com/hqweay/qua)' },
        { text: '在线演示　[](https://qua.leay.net/) （数据只落在你自己的浏览器里）' },
        { text: '架构与数据结构　[](https://qua.leay.net/arch.html) （写给想深入了解的人）' },
      ],
    },
    {
      text: '正文里可以直接放图：![[欢迎-示例图.png]] 点图看大图，⌥ 点看图片详情。',
      children: [
        { text: '同一张图贴两次也只存一份（内容寻址）：正文里只记图片的指纹，字节放在图库里。' },
        { text: '图丢了也不炸：![[丢失的截图.png]] 显示成占位，是状态，不是错误。' },
      ],
    },
    {
      text: '正文里的几件东西，形状就是关系：',
      children: [
        // 行内 `[[页]]`：粗体＋淡化的双方括号；Shift+点击在侧槽开窗
        { text: '页引用写成 [[写作示范]]：粗体＋双方括号，点开就过去，不看正文也知道它指向别处。' },
        // 行内 `#名` 是**提及**，不写归属 —— 这是形状语言里最容易被误会的一条
        { text: '正文里打 #功能 是一次提及：占正文一格，但**不会**替你打上标签。' },
        // 归属在行尾：chip 由 `_tags` 决定，删正文里的字不会摘掉它
        { text: '行尾那枚 chip 才是归属：删掉正文里的提及，chip 还在；要摘标签得在抽屉或块菜单里显式摘。' },
        { text: '带字段的标签，chip 左侧有一枚三角——点开就地填值，不用绕去属性面板。' },
        { text: '还没写的页面也能先引用：[[以后再写的页面]]——它只是悬着，不是坏数据。' },
        { text: '普通块也能取名字：右键一块选「块配置…」加一个别名——之后敲 @ 打这个名字，首行就是它。' },
      ],
    },
    // 值（做没做完）与分类（这块属于任务）分开：值走属性，分类走标签。
    // 今日这一页留一条未完成，左槽那条「今天的待办」查询才不是空结果。
    { text: '把这份欢迎页改成自己的笔记', tags: ['任务', '发布'], task: false },
    { text: '把斜杠菜单和命令面板各试一遍', tags: ['任务', '证据'], task: true },
    ...filler([
      '查询结果能整批操作：最左列勾选、抬头全选，批量加标签、删块、复制；一次撤销全回。',
      '块标签只看名字，三角紧挨在名字左侧，点开就地填值；正文里的提及仍带井号。',
      '搜索面更顺手：左列平铺、片段两行，报错单独一条；常用查询存成书签，就在搜索框下。',
      '右键块有「AI」子菜单：配图标、整理成待执行步骤。提案先列给你看，点头才写；模型配置在 设置 · AI。',
      'AI 配方决定 AI 看什么、怎么问；模型和密钥只留在这台机器上，随库走的是做法，不是账户。',
      '自动化也能「设置图标」：一条规则跑完，顺手给块换张脸——「收尾」就是样本。',
      '文本框里右键是系统原生菜单：剪切、复制、粘贴、全选，和别的桌面应用一样。',
      '属性抽屉多了一页「视图」：当前看法、管理菜单、选项面板在一处，不用再挨个开浮层。',
      '左槽「目录」能按名字新建：输入框里没有同名项时出一行「新建」，页、标签、字段、自动化都行。',
      '这一版多了两种行：引述块有七种语气，代码块常显语言徽章——斜杠菜单里都能造。',
      '自动化能写多条分支：不同标签命中不同动作，先写的先执行；多选几块一起运行，每块各走一次。',
      '选项循环可以限定白名单：只在你指定的几个值里轮换，别的值不参与。',
      '语气也能自己造：点引述抬头那颗徽章，菜单末尾「新建类型…」——取名、换图标与颜色。',
      '光标在正文开头再按 ↑、结尾再按 ↓，就选中上／下一块；对象一个个选中，普通正文行落回光标接着打字。',
      '选中几块后整组一起动：拖薄片换位置、一次 ⌘Z 全回；⌘A 按包含关系一层层扩大选区。',
      '代码块默认是只读的：滚动、复制随便来；点进去才是编辑，Mermaid 图表在斜杠菜单里也能造。',
      '图片可以独占一块：空行贴图（或斜杠「图片块」），行是说明、身体是图，行头能折、边缘能拖宽。',
      '卡片读的就是块本身：行、身体、子树都在卡里；画廊卡的封面取这一块自己的图，网格还能固定每行几张。',
      '日历有了时间轴：功能看板的「日历」看法里切粒度（年／月／周／日），创建时间这种日期时间值落进小时轴。',
      '表格的格子直接点开就写：↵ 提交下移、Tab 右移，块标点开这一块。',
      '拖动落点按层级说清自己：同层一条「移到此处」，降层会说「和上一行／下一行同层」。',
      '聚焦一块时，它下面立起属性栏：有值的字段全显，没填的收成「N 项待填」一行，点开就地填。',
      '选项自己带颜色与图标：块左边那枚值图标按它染，看板的分组列头也是同一个颜色。',
      '粘一段 Markdown（标题、列表、引述、代码围栏）会直接变成一组块，而不是一坨纯文本；普通 ⌘V 只在整段反复演示语法时才智能导入，⌘⌥V 强制按 Markdown 粘，只想留原文就用「以纯文本粘贴」。',
      '行样式就在行上：`# ` 变标题、`1. ` 变编号、`- ` 变列表；斜杠菜单里也能把当前行改成段落、编号或标题。',
      '长文有专门的读法：「写作示范」页尾有一块「文档模式示例」——聚焦它时按可读宽度排，块标悬停才出现，⌘⇧O 在文档与大纲之间切换。',
      '引用不用先跳：把鼠标停在 [[写作示范]] 上就能预览那一块，点进去才能编辑；按住 Shift，同一块浮面原地换成反链。',
      '图片的右上角有工具条：折身体、加说明、图内文字——只在悬停或聚焦时出现，不遮正文。',
      '书块会自动带上书名：EPUB 读元数据、PDF 用文件名；图片是图、书是文档，右键菜单也按种类分开。',
      'PDF 阅读时框一块区域：可以连图摘出来，也可以只摘识别出的文字；复制的文字保留原始换行。',
      '标签不只能在正文里：⌘C 复制一枚块标签（可选带上它的值），⌘V 挂到选中的块上；也能直接把标签拖到别的行，原块保留。',
      '画廊卡可以关掉标题、封面永远整张不裁——选项在「卡片」段。',
      '刷新不再丢最后几笔：有未落盘内容时页面会等保存完成再刷新。',
      '切页签和开槽的入场只在该出现时播：没有滚动断层就不闪。',
      '菜单点栈外任意处都会关；视图选项悬停即展开，少一次点击。',
      '回收站整卡一档字号，展开就能看子块摘要——清空前先确认自己删的是什么。',
      '块的身体能单独折起来：子块还在，只收住正文那一段。',
      '这一屏全是演示内容，但**真的能改**：关掉重开，改动还在。',
      '屏幕底部那条「今天的待办」是一条查询：自动收集今天还没做完的事。',
      '页底那几栏（成员、引用、备注）在页与块窗口里是同一套；右槽默认是回收站——删掉的块在那儿原样躺着。',
      '它身上的属性贴在块上：聚焦时的行下属性栏、块标旁那枚小图标、以及属性抽屉里，改的都是同一份值。',
      '左槽「常用」那格是一张收纳盘：小卡收进一张卡，卡头就是把手；拖出来就还原。',
      '左槽「目录」把页、标签、属性、自动化摊成四面：前两面拖块进去就是加一条归属，后两面只读。',
      '反链栏和成员栏的抬头都有「改指向…」：引用指错了目标，选一次整片改过去，⌘Z 一步回。',
      '「自动化」是一块「如果…就…」，左槽「目录 · 自动化」里那条「收尾」就是样本。',
      '任何一块都能配看法：右键一块「视图…」，或点它身体抬头那颗「大纲」——「每周复盘」里的「候选功能」现在就读成表格。',
      '自动化也能圈范围：设成「在某块下面新建子块时」，自动打标签——「候选功能」就是这么把新行喂给功能看板的。',
      '能直接读的书也是块：粘一张 PDF 或拖一本 EPUB 进来就是书卡，点开进阅读面，划选一段就成一条带出处的摘录——「写作示范」页尾那本样章书就是样本。',
      '「所有书」那条查询直接问资产索引：不用给每本书手动打标签，条件认的是「这块的身体是书」。',
      '字段、排序、分组这些会变长的目录都换成了能打字的选择器，在里面的框里打几个字就能筛到想要的那条，封闭词表仍是原生下拉。',
      '标签多了也不挤正文：行尾最多两枚，其余收成一个计数，点开来就是和行里一样的那枚 chip（能配属性、能摘归属）。',
      '⌘Z 一步回：拆块、合并、格式、拖动都能撤销。',
      '⌘T 回到今日日记；在日记里 ⌘⌥← / ⌘⌥→ 翻日。',
      '⌘⇧/ 查看全部键位——每条命令的键位与生效条件都列在里面。',
      '数学也能写：行内用 $…$，块级打 $$ 回车——块级公式的表头是标题、身体是排版后的式子。',
      '行首打三个连字符再回车就是分割线；全角的「１．」也认作有序列表，不用切输入法。',
      '一张 Markdown 表格粘进来会变成大纲表格：表头是直接子块，一列就是那个子块的孩子。',
      '电脑里的图片、视频和书可以直接引用：授权一个文件夹之后，选中文件就建立一个引用块，字节不复制。',
      '看视频时按「记一笔」会暂停并建一条带时间锚的子块，出处 chip 写着 mm:ss，点它跳回那一刻。',
      '右键块可以「复制为图片」：整块（连子块、多选的一整组）导出成一张图，直接粘到聊天窗口。',
      '自动化的动作里也能插入文字：模板只认 now / today / selection / clipboard 四个令牌，产出仍是普通块。',
      '设置里的键位可搜索：搜命令名就能找到它，手动运行一条自动化也能直接跳过去。',
      '日记的日期标签可以在设置里换写法；它只管呈现，日期本身仍是内容。',
      '打包版的开发者工具也留着：视图菜单或 F12 随时打开，出问题时先看控制台。',
    ]),
  ])

  /* ------------------------------------------------------- 过去几天：像一份真实的日记 */

  const yesterday = seedJournal(shiftISO(todayISO(), -1), [
    {
      text: '读《卡片盒笔记法》摘了两段：',
      children: [
        { text: '「笔记的价值在连接，不在收藏。」' },
        { text: '先写下来，再想怎么归档——归档是写完之后的事。' },
      ],
    },
    { text: '把第二段划出来写了条批注：划选一段字，从气泡里选「备注」就行。' },
    ...filler([
      '顺手把两条摘录都挂了标签，找的时候从标签点进去就是。',
      '下午把待读清单整理成了表格：一列状态、一列日期，看着清楚多了。',
      '表格的列名就是属性：拖一列换位置，数据一行没动。',
    ]),
  ])

  const dayBefore = seedJournal(shiftISO(todayISO(), -2), [
    {
      text: '把「想做的事」从日记里挑出来，排成一块看板：',
      children: [
        { text: '拖一张卡到别的列，它的状态就跟着变了——卡片上改的就是数据本身。' },
        { text: '同一批内容还能切成表格、画廊、日历，换个角度读，不用重新整理一遍。' },
      ],
    },
    ...filler([
      '看板上的分组是按「状态」这个属性排的：列不是手工拖出来的顺序，是值。'
      ,
      '看法能自定义：表格挑要显示的栏，排序选「随机」——点刷新换一批顺序，重开这一屏还是原来那份。',
      '没填日期的卡在日历里会去「未填」那一格，不会丢。',
      '今天试着把一条没做完的事留在日记里——左槽「今天的待办」真的把它捞出来了。',
    ]),
  ])

  const day3 = seedJournal(shiftISO(todayISO(), -3), [
    { text: '把最近的读书笔记整成一页：[[写作示范]]。' },
    { text: '引用是活的：那一页改了，这里看到的也是改后的。' },
  ])
  const day4 = seedJournal(shiftISO(todayISO(), -4), [
    { text: '发现删除是可以反悔的：误删的一块在回收站里原样躺着，一键回来。' },
    { text: '于是开始放心大胆地整理了。' },
  ])
  const day5 = seedJournal(shiftISO(todayISO(), -5), [
    { text: '开始用相记日记：默认落点就是今天，不用先找页面。' },
    { text: '往下滚就是更早的日子，日记流是完整的。' },
  ])

  /* -------------------------------------------------------------- 页：欢迎 / 写作 / 复盘 */

  const p1 = seedPage('欢迎使用相', 'lucide:hand-heart', [
    {
      text: '相把每一段内容都当**块**：一行字可以打标签、加属性、被引用到任何地方。',
      children: [
        { text: '页、日记、标签、视图都不是独立的实体，只是块在不同位置的呈现。' },
        {
          text: '页名和正文是两件事：名字住在地址里（首个别名），下面这些行是它的描述——改正文不改名字。',
          // 这两层是**给降级验收用的**：缩进、折叠、虚拟化都要有「更深一层」可量。
          children: [
            { text: '层级可以一直往深里写。', children: [{ text: '面包屑、引用、反链都认得路。' }] },
          ],
        },
        { text: '删除是可恢复的：删掉的块进回收站，随时原样找回来。' },
      ],
    },
    {
      text: '同一块内容可以出现在多处：',
      children: [
        { text: '[[写作示范]] 里有两行引用着这一页——在右槽的「反链」里能看到谁引用了你。' },
        { text: '还没写的页面也能先引用：[[这份页面还没写]]——它只是悬着，不是坏数据。' },
        { text: '引用不是拷贝：源头变了，引用处看到的就是新的。' },
      ],
    },
    { text: '关于这份演示内容：处处都可以改；新建一个库时，拿到的也是这样一份内容。' },
    // 待办样本：这一页恰好一条未完成，页底那条查询才稳定只有 1 行结果。
    { text: '把这份欢迎页改成自己的样子', tags: ['任务'], task: false },
    { text: '今天记满一页日记', tags: ['任务', '证据'], task: true },
    /**
     * **查询块**的演示样本：条件＝「本页之下、还没做完的待办」（`{up:{is:$self}}` ＋ 属性）。
     *
     * ⚠️ 只是**数据侧**（A）：条件写在 `_query` 里，块的正文是它的名字。
     * 结果是**每个表面实例**自己冻结的（内存里，重开重算），不预置 ——
     *   否则 seed 里写死一份结果，就永远测不出「冻结是求值产生的」这件事。
     */
    {
      text: '本页的待办',
      // 「未完成」＝ 有这一栏、值不是终态（`neq` 只对有这一栏的块成立）：
      // 靠标签声明拿到这一栏的块由读侧缺省读出「待办」，一样命中，不需要专用原子。
      // 「完成」与「放弃」都是关闭：前者做成了，后者明确不做了，都不算还欠着。
      // 「本页之下」显式写成方向条件：范围轴退场后，缺省就是整库。
      props: {
        _icon: 'lucide:list-filter',
        _query: {
          where: {
            all: [
              { prop: { id: TASK_STATUS_PROP_ID, neq: TASK_STATUS_DONE_ID } },
              { prop: { id: TASK_STATUS_PROP_ID, neq: TASK_STATUS_ABANDONED_ID } },
              { up: { is: '$self' } },
            ],
          },
        },
      },
    },
    // 最后是**镜像样本**：宿主块在装配段构造（要指向 p3 的「下一步」，那时 id 才存在）。
    { text: '最后一行是镜像示例：内容源头在 [[每周复盘]] 的「下一步」——在这里改，源头跟着变。' },
  ])

  const p2 = seedPage('写作示范', 'lucide:pen-line', [
    {
      text: '行内的一切都是完整的单元：引用、提及、图片、外链，增删不会伤到旁边的字。',
      children: [
        // 粘贴纯网址自动成链的样本：一行里只有地址，读起来就是要去哪
        { text: '粘贴一个纯网址会自动变成链接：https://github.com/hqweay/qua' },
        { text: '从网页复制一段带结构的富文本，粘贴时会按标题、列表、引述落成块，而不是一坨纯文本。' },
        { text: '一张行内图片：![[写作-示例图.png]] 行高不变，点图放大，⌥ 点看详情。' },
        { text: '缺字节的图是「占位」不是错误：![[丢失的截图.png]] 它后面的字照样能编辑。' },
      ],
    },
    // 这两行是**反链计数与面包屑的钉子**：引用行必须是页的直接子块（面包屑只有一层页名），
    // 嵌进子块里就会出现两层面包屑、T117 的定位器数到两枚。
    // ⚠️ 表格试金石（T152 换行编辑）按内容挑**纯文本**行：行里带原子时，点下去会开大图
    //    或导航走人（那是原子的正常行为），量到的就不再是「换行编辑」。
    { text: '一段带四种格式的句子：**加粗的结论**、*斜体的限定*、==高亮的关键词==、`行内代码`。' },
    { text: '标记顺序不能错：==先高亮== 再 **后加粗**，两个区间都得落在自己那几个字上。' },
    // **引述块**是行容器：抬头只画变体（正文只读），每一行是独立子块 ⇒ 可单独引用
    { text: '引述是行容器：抬头只画语气，每一行都是独立的块，能单独引用。' },
    {
      text: '',
      props: { _type: QUOTE_TYPE, [CALLOUT_PROP]: 'tip' },
      children: [
        { text: '这一行有自己的 id——行尾写引用，就能跳回这一行本身。' },
        { text: '点抬头换语气：引述／信息／警告／错误／提示／重要／注意。' },
      ],
    },
    {
      text: '',
      props: { _type: QUOTE_TYPE, [CALLOUT_PROP]: 'warning' },
      children: [{ text: '变体是值，不是另一个类型：查询可以按「引述类型」把警告筛出来。' }],
    },
    /**
     * **自定义语气**的样本：内置七种之外，种子自带一条用户类型「参考」。
     * 类型记录挂在隐藏单例块上（与第一次在 UI 里新建走同一条形状），
     * 这里摸得到的是它的**用处**——名字、图标与颜色都来自那条记录。
     */
    {
      text: '',
      props: { _type: QUOTE_TYPE, [CALLOUT_PROP]: SEED_CALLOUT_TYPE_ID },
      children: [{ text: '语气也能自己造：点抬头徽章，菜单末尾「新建类型…」——取名、换图标与颜色。' }],
    },
    // **代码块**的正文住在 `_code`（身体），这一行是标题；标题行尾常显语言徽章
    { text: '代码块把语言写在徽章上，点它就能换；59 门有语法，可搜。' },
    {
      text: '一段代码',
      props: {
        _type: CODE_TYPE,
        _lang: 'ts',
        [CODE_TEXT_PROP]: 'const block = { id, content, children }\n// 行是块，代码是身体；标题行上的徽章说的就是这门语言\n',
      },
    },
    { text: '这一页引用了 [[欢迎使用相]]——那一页右槽的「反链」里，来源就是这一页。' },
    { text: '一行里混着引用与图片也能继续打字：[[欢迎使用相]] ![[写作-第二张.png]]' },
    /**
     * **图片块**：行是说明、身体是那张图（资产就是种子里那一份字节）。
     * 示范页里放一行，让这种身体在演示库与冒烟里都有样本——
     * 没有样本的身体种类，「折叠入口漏接」这类错测不出来（实测踩过一次）。
     */
    {
      text: '图片块：行是说明、身体是图；行头那颗箭头能把它折起来。',
      props: { _type: ASSET_TYPE, [ASSET_PROP]: SEED_ASSET_HASH },
    },
    {
      text: '一张 Mermaid 图表：默认只读（点进去才是编辑），改源码失焦后图跟着变。',
      props: {
        _type: CODE_TYPE,
        _lang: 'mermaid',
        [CODE_TEXT_PROP]: 'flowchart LR\n  写下来 --> 反复使用\n  反复使用 --> 标签与属性\n  反复使用 --> 看法与查询',
      },
    },
    // **数学块**：行是标题，公式源住在身体里（KaTeX 排版）；行内 `$…$` 仍是同一枚 run 的行内露面
    {
      text: '数学块：行是标题，公式在身体里——点进去改源码，排版跟着变；行内 $a^2 + b^2 = c^2$ 也能写。',
      props: { _type: MATH_TYPE, [MATH_TEXT_PROP]: 'E = mc^2' },
    },
    { text: '行首打三个连字符再回车，就是一条分割线——它也只是一块，删掉即可。', props: { _type: DIVIDER_TYPE } },
    { text: s('降级样本 · 超长块：') + (getLocale() === 'en' ? SEED_EN_LONG_PARAGRAPH : longParagraph()) },
    { text: s('降级样本 · 全英文长行（不该溢出容器）：') + LONG_EN },
    // 归属是**块级**的一格：正文里不出现 `#写作`，chip 仍在行尾——删字不摘标签
    { text: '标签写在正文之外：这一页打了个标签，归属落在行尾 chip 上，正文一个字没动。', tags: ['写作'] },
    // **多标签折叠**的样本：>2 枚只画前两枚＋计数，点 `+N` 在同形 chip 里展开（位置恒定、宽度有界）。
    // ⚠️ task:true 是必须的：带 `任务` 标签又没填状态的块会被缺省读成「待办」，会污染「写作示范」页的待办查询（T197 钉 $self 零命中）。
    { text: '标签多了也不挤正文：行尾最多两枚，其余收进计数。', tags: ['写作', '任务', '复盘', '功能'], task: true },
    // 标签引用也是可搬运的东西：拖到别的块＝挂上去，⌘C/⌘V 走同一份载荷（原块保留、值只填空）
    { text: '标签胶囊也能拖：把这行行尾的「写作」拖到别的行上，那一行就有了归属——原块保留，一步撤销。', tags: ['写作'] },
    { text: '备注是写在字上的批注：下面这句话带了一枚示例备注——选中一段字，从划选气泡里选「备注」就能做到。' },
    // 这一行是**备注宿主**：装配段给它挂上区间锚，顶层那枚示例备注块指向它
    { text: '第一次见面就能在字上写批注。' },
    // **算作**样本：下面这行会被 appendEdge 到 p3 的「下一步」下（装配段做，那时父块 id 才存在）。
    { text: '同一块、两处算作：下面这行笔记同时算作 [[每周复盘]]「下一步」的一员——只多一条归属边，内容没有搬。' },
    { text: '把内容搬去别的库之前：先备份原始字节，再动结构。' },
    // 确定性 id：演示盘（`seedDock()`）的快捷卡按 id 指到这一页——建库与设备状态分开调用，id 必须两边一致
    /**
     * **文档模式示例**：同一棵树，聚焦这一块时按长文排版。
     *
     * `_docMode` 只是这一块的呈现开关（不重写 `_style`）：段落与标题都在行上，
     * 父级大纲里仍是一行普通块。放在样本页里而不是新建一页，是因为它讲的是
     * 「任意块都能这样读」，而不是又一种页面。
     */
    {
      text: '文档模式示例',
      props: { [DOC_MODE_PROP]: true },
      children: [
        {
          text: '这一块在聚焦时按文档模式排版：正文是段落，标题分节，列表仍有标记。',
          props: { [STYLE_PROP]: 'p' },
        },
        {
          text: '第一节：标题仍可折',
          props: { [STYLE_PROP]: 'h' },
          children: [
            {
              text: '块标在文档模式里悬停才出现；正文按可读宽度排，不会被大纲的缩进挤窄。',
              props: { [STYLE_PROP]: 'p' },
            },
            {
              text: '列表还是列表：',
              props: { [STYLE_PROP]: 'p' },
              children: [
                { text: '项目符号保留自己的圆点', props: { [STYLE_PROP]: 'ul' } },
                { text: '编号列表按层级现算', props: { [STYLE_PROP]: 'ol' } },
              ],
            },
          ],
        },
        {
          text: '第二节：切换不改数据',
          props: { [STYLE_PROP]: 'h' },
          children: [
            {
              text: '⌘⇧O 只在文档与大纲之间切换呈现；这一块的 `_style` 与子块一个字节都不动。',
              props: { [STYLE_PROP]: 'p' },
            },
            {
              text: '把鼠标停在这条引用 [[每周复盘]] 上，先看一眼再决定去不去。',
              props: { [STYLE_PROP]: 'p' },
            },
          ],
        },
        {
          text: '任何块聚焦成单根都能这样读；页只是最常见的那一个。',
          props: { [STYLE_PROP]: 'p' },
        },
      ],
    },
  ], SEED_INPUT_NOTES_ID)

  const p3 = seedPage('每周复盘', 'lucide:notebook-pen', [
    {
      text: '每周一页：这周做了什么、卡在哪、下周做什么。',
      children: [
        { text: '日记是流水，复盘是挑选：值得继续推进的事，进「下一步」。' },
        { text: '「下一步」的行头带着状态值（在行头直接改）——这是挂在行头上的属性。' },
      ],
    },
    {
      text: '下一步',
      // **子块行头属性**的演示：父块声明 `_childProps`，直接子块行头显示这一栏的值。
      props: { [CHILD_PROPS_PROP]: [FEATURE_STATUS_PROP_ID] },
      children: [
        {
          text: '邀请几位朋友试用 beta，收集第一轮反馈。',
          props: { [FEATURE_STATUS_PROP_ID]: FEATURE_STATUS_EXPLORING_ID },
        },
        {
          text: '安装包签名与自动更新。',
          props: { [FEATURE_STATUS_PROP_ID]: FEATURE_STATUS_EXPLORING_ID },
        },
        {
          text: '图库管理：图片多起来之后再想。',
          props: { [FEATURE_STATUS_PROP_ID]: FEATURE_STATUS_SHELVED_ID },
        },
      ],
    },
    // **视图配置 ＋ 事件自动化**两份样本都挂在**普通容器块**上（不是查询块）：
    //   ① 一块怎么读是它的**配置**（`_views` 挂在谁身上都行），不是它的类型；
    //   ② 触发器可以圈**父块**（`{up:{is}}`）——在这块下新建的每一行，出生就被打上「功能」标签。
    // 两件事共用这一块，是因为它们在这一块上互相解释：新行进来即成为「功能」实例，表格与看板读的是同一批值。
    { text: '「候选功能」这一块读成表格：普通容器也能配看法——一块怎么读是它的配置，不是它的类型。' },
    {
      text: '候选功能',
      props: {
        [VIEWS_PROP]: [
          {
            id: SEED_BACKLOG_VIEW_ID,
            name: s('表格'),
            kind: 'table',
            // 露出哪一栏也是配置：挑「功能状态」，于是这些行与功能看板读同一批值
            displayProps: [FEATURE_STATUS_PROP_ID],
          },
        ],
        [ACTIVE_VIEW_PROP]: SEED_BACKLOG_VIEW_ID,
      },
      children: [
        {
          text: '导入 Markdown 笔记',
          tags: ['功能'],
          props: { [FEATURE_STATUS_PROP_ID]: FEATURE_STATUS_EXPLORING_ID },
        },
        // 不填状态：缺省从定义上读出「探索中」，表格里照样有这一栏
        { text: 'PDF 批注', tags: ['功能'] },
      ],
    },
    // **同一批子块，换个看法**：导图不另存一份内容，它就是「把子块摊成一张图」。
    // 四根分支（两根各带两个孩子）是故意留出的第二层：导图的价值在层级，不在单层的扇面。
    { text: '「功能地图」这一块读成思维导图：根在中间、子块是分支——换看法不重排内容。' },
    {
      text: '功能地图',
      props: {
        [VIEWS_PROP]: [{ id: SEED_MAP_VIEW_ID, name: s('思维导图'), kind: 'mindmap', mindmap: { direction: 'both' } }],
        [ACTIVE_VIEW_PROP]: SEED_MAP_VIEW_ID,
      },
      children: [
        { text: '写', children: [{ text: '块树与行内原子' }, { text: '备注与颜色' }] },
        { text: '组织', children: [{ text: '标签与属性' }, { text: '镜像与引用' }] },
        { text: '读', children: [{ text: '七种看法' }] },
        { text: '找', children: [{ text: '搜索与命令面板' }] },
      ],
    },
    // **结构映射表**的样本：表头＝直接子块、一列＝那个子块的孩子（转置）。
    // 它不按属性对齐，也不合并同名——位置就是唯一判据；所以这里只放三列两行的小表。
    // 放在「每周复盘」而不是「写作示范」：后者被冒烟当作「没有任何视图宿主」的纯大纲页。
    {
      text: '能力对照（这一块读成表格）：表头是直接子块，一列就是那个子块的孩子——行列完全由树推导。',
      props: {
        [VIEWS_PROP]: [{ id: SEED_COMPARE_VIEW_ID, name: s('表格'), kind: 'list-table' }],
        [ACTIVE_VIEW_PROP]: SEED_COMPARE_VIEW_ID,
      },
      children: [
        { text: '写', children: [{ text: '块树' }, { text: '行内原子' }] },
        { text: '读', children: [{ text: '大纲' }, { text: '表格' }] },
        { text: '算', children: [{ text: '汇总' }, { text: '公式' }] },
      ],
    },
    { text: '在这块下面新建的每一行都会自动打上「功能」标签——左槽「目录 · 自动化」里那条规则就是干这个的。' },
    { text: '把这一页拖进左槽就能开一扇常驻的窗——常去的页面都值得这样放。' },
    { text: '复盘只写「变了什么、为什么」，不抄流水账。', tags: ['复盘'] },
  ])

  const p4 = seedPage(
    'How I Learned to Stop Worrying and Love the Block-Based Document Model in Personal Knowledge Tools',
    'lucide:book-open',
    [
      { text: '超长标题的降级：面包屑、左槽、引用选择器三处都要能截断而不破版' },
      { text: 'English-only page. **Anchors** carry a `blockId`; a *quote snapshot* can relocate them later.' },
    ],
  )

  const p5 = seedPage('', undefined, [
    { text: '无标题页：左槽、面包屑、引用 chip 都要有兜底文案' },
    { text: '引用一个无标题页：[[ ]]' },
  ])
  if (getLocale() === 'en') {
    const alias = (p5.page.props?.[ALIASES_PROP] as string[] | undefined)?.[0] ?? ''
    if (alias.startsWith('未命名-')) {
      p5.page.props = { ...p5.page.props, [ALIASES_PROP]: [`Untitled-${alias.slice(-6)}`] }
    }
  }

  const built = [journal, yesterday, dayBefore, day3, day4, day5, p1, p2, p3, p4, p5]
  const blocks = built.map((b) => b.page)

  /**
   * **全部页面**＝一个查询块。要「所有页在一处看」的工作台，造的是**条件**（`role:'page'`
   * 问的就是「页」这份身份判据），不是第二个目录实体——列表本身能排序能切片，因为它是查询。
   */
  const allPages = mkQueryBlock({ name: s('全部页面'), spec: { where: { role: 'page' } }, icon: 'lucide:list' })
  allPages.created = SEED_AT
  allPages.modified = SEED_AT
  blocks.push(allPages)

  /**
   * **功能看板**＝属性 / 实例 / 看法三件事共用的一条查询：条件按标签归属取成员，
   * 四张命名看法（看板 / 表格 / 画廊 / 日历）挂在源块上——切看法不换数据。
   *
   * ⚠️ 同「全部页面」：只造**条件与配置**，不预置结果——冻结是求值产生的。
   */
  const featureBoard = mkQueryBlock({
    name: s('功能看板'),
    // ⚠️ 这里的名字只是占位：标签块要到 `coreVocabulary()` 之后才存在，条件在装配段
    //    换成真实的标签 id（`{tag}` 只认 id，名字形态零命中——见装配段那段注释）。
    spec: { where: { tag: s(FEATURE_TAG_LABEL) } },
    views: [
      {
        id: 'seed-kanban',
        name: s('看板'),
        kind: 'cards',
        // 看板＝卡片按值分列：组按选项 id 实时导出，呈现顺序钉成声明序
        groupBy: FEATURE_STATUS_PROP_ID,
        groupOrder: [FEATURE_STATUS_EXPLORING_ID, FEATURE_STATUS_SHIPPED_ID, FEATURE_STATUS_SHELVED_ID],
      },
      {
        id: 'seed-table',
        name: s('表格'),
        kind: 'table',
        displayProps: [FEATURE_STATUS_PROP_ID, FEATURE_DATE_PROP_ID],
      },
      {
        id: 'seed-gallery',
        name: s('画廊'),
        kind: 'cards',
        // 画廊是同一批记录的另一种卡面；固定每行三张，扫一眼就知道有几项
        cards: { preset: 'gallery', columns: 3 },
      },
      {
        id: 'seed-calendar',
        name: s('日历'),
        kind: 'calendar',
        // 时间轴三格：落点按落地日期、粒度月（视图选项里可切年/周/日）、未落地的列在下方
        calendar: { dateBy: FEATURE_DATE_PROP_ID, mode: 'month', showUndated: true },
      },
    ],
    activeView: 'seed-kanban',
  })
  featureBoard.created = SEED_AT
  featureBoard.modified = SEED_AT
  // 同「写作示范」：演示盘的快捷卡按 id 指到这块（确定性 id，见顶部常量）
  featureBoard.id = SEED_FEATURE_BOARD_ID

  /**
   * **所有书**：`{asset:'book'}` 原子直接问资产索引要身体能力，不用先给书打标签。
   * 种子里那本样章书此刻就在库里（装配段生成的书块），这一查打开就是一条命中；
   * 以后真导入的书自动出现在这里——查询不是手工维护的书单。
   */
  const allBooks = mkQueryBlock({
    name: s('所有书'),
    spec: { where: { asset: 'book' } },
    icon: 'lucide:book-open',
  })
  allBooks.created = SEED_AT
  allBooks.modified = SEED_AT
  blocks.push(allBooks)

  // 核心词汇（定义块 ＋ 标签块）先在森林顶层就位：`ensureTag` 要能找到 `任务` 并复用，
  // 否则种子会建出第二个同名标签；`[[ ]]` 与 `#标签` 的解析也要在这之后（标签同样占地址）。
  const vocab = coreVocabulary()
  blocks.push(...vocab.blocks)

  // 自动化样本：一块「如果…就…」——「目录 · 自动化」那一面不是空的，定义体也能直接摸。
  // 手动触发 ⇒ 只在人点「运行…」时跑；两条分支按书写顺序命中：任务收尾、功能落地。
  // 同一张「收尾」菜单能处理两种对象，是因为分支条件自己圈目标，而不是建两份规则。
  const automation = mkAutomationBlock({
    name: s('收尾：任务完成，功能落地'),
    icon: 'lucide:zap',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [
        {
          when: { tag: vocab.taskTagId },
          steps: [
            { cmd: 'core.props/set-value', args: { propId: TASK_STATUS_PROP_ID, value: TASK_STATUS_DONE_ID } },
            // 「设置图标」也是步骤：收尾顺手把块标换成勾，不必再开一次菜单
            { cmd: 'core.block/set-icon', args: { icon: 'lucide:circle-check-big' } },
          ],
        },
        {
          when: { tag: vocab.featureTagId },
          steps: [
            { cmd: 'core.props/set-value', args: { propId: FEATURE_STATUS_PROP_ID, value: FEATURE_STATUS_SHIPPED_ID } },
          ],
        },
      ],
    },
  })
  automation.created = SEED_AT
  automation.modified = SEED_AT
  blocks.push(automation)

  // 第二条手动规则：只在一组白名单选项里轮换（探索 → 已落地），「搁置」不在循环里。
  // 选项循环的白名单住在步骤参数上，随规则一起保存；不是又一个字段定义。
  const advance = mkAutomationBlock({
    name: s('推进功能状态：探索 → 已落地'),
    icon: 'lucide:zap',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [
        {
          when: { tag: vocab.featureTagId },
          steps: [
            {
              cmd: 'core.props/cycle',
              args: {
                propId: FEATURE_STATUS_PROP_ID,
                choiceIds: [FEATURE_STATUS_EXPLORING_ID, FEATURE_STATUS_SHIPPED_ID],
              },
            },
          ],
        },
      ],
    },
  })
  advance.created = SEED_AT
  advance.modified = SEED_AT
  blocks.push(advance)

  // 第三条手动规则：分支交给 AI 配方（「整理」内置配方）。手动运行本身就是显式授权，
  // 所以不弹事件确认；没有模型配置时会提示先去「设置 · AI」加一条。
  // 数据里只有配方 id，不存模型与密钥——模型配置是设备状态，不进库、不参与同步。
  const aiRule = mkAutomationBlock({
    name: s('AI 整理：把选中的块理清'),
    icon: 'lucide:sparkles',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [{ when: { tag: vocab.featureTagId }, recipeId: 'builtin/organize', steps: [] }],
    },
  })
  aiRule.created = SEED_AT
  aiRule.modified = SEED_AT
  blocks.push(aiRule)

  // 普通手动规则：用户可改可删，没有固定 id。造出来那一刻把生成的 id 交给装配层，
  // 由它走与用户绑键同一条写路径配库态 ⌘↵——删了就删了，不重建。
  const statusRule = taskStatusRule(t('ui.automation.statusSlotDefault'))
  statusRule.created = SEED_AT
  statusRule.modified = SEED_AT
  blocks.push(statusRule)
  onStatusRule?.(statusRule.id)

  // 第四条手动规则：**文本动作**——在光标处插入一段按模板渲染的文本。
  // 模板词汇是闭集（now／today／selection／clipboard），落点由 `{{cursor}}` 指定；
  // 它演示的是「自动化的产物不一定是属性，也可以是一段写下来的话」。
  const stampRule = mkAutomationBlock({
    name: s('时光戳：在光标处插入日期'),
    icon: 'lucide:clipboard-type',
    def: {
      enabled: true,
      triggers: ['manual'],
      branches: [
        {
          steps: [{ cmd: 'core.editor/insert-text', args: { text: '{{today}} {{now}} {{cursor}}' } }],
        },
      ],
    },
  })
  stampRule.created = SEED_AT
  stampRule.modified = SEED_AT
  blocks.push(stampRule)

  // 标签归属先落成 id（新标签块会在这时进森林），再解析 `[[ ]]` 与 `#标签`
  resolveSeedTags(blocks, built.flatMap((b) => b.pendingTags))

  /**
   * **功能看板的条件收成标签 id**：`{tag}` 判定按**标签块 id**找成员（`collectTags` 只认 id），
   * 写名字的条件一个块都不命中——看板会是一条空表。建块时标签块还没立起来，
   * 所以这里在词汇就位之后把条件换成 id（与用户从标签行「复制为查询栏」得到的字节同形）。
   */
  featureBoard.props = {
    ...(featureBoard.props ?? {}),
    _query: { where: { tag: vocab.featureTagId } },
  }
  resolveRefs(blocks, built)

  // 实例样本：条数与值的分布开——看板每一列有卡、日历有落点、缺省值有一条没填的样本
  blocks.push(...featureInstances(vocab.featureTagId))
  blocks.push(featureBoard)

  /**
   * **引述类型表的样本**：内置七种 ＋ 一条用户类型「参考」。
   *
   * 表挂在固定 id 的隐藏单例块上（无正文／别名／露面，只承载记录）——与第一次在 UI 里
   * 新建类型时物化出来的那一块同一个形状。种子先把「自定义语气」这件事变成数据，
   * 于是「写作示范」里那段引述一打开就能看到名字、图标与颜色都来自这条记录。
   */
  const calloutTypes = mkCalloutTypesBlock([
    ...builtinCalloutTypes(),
    { id: SEED_CALLOUT_TYPE_ID, label: s('参考'), icon: 'lucide:book-marked', color: 'purple' },
  ])
  calloutTypes.created = SEED_AT
  calloutTypes.modified = SEED_AT
  blocks.push(calloutTypes)

  /* ---------------------------------------------- 要拿到已建块 id 才能写的样本 */

  /**
   * **新子块自动打标签**：一条事件自动化，范围圈在「候选功能」这一块上——
   * 在它下面新建的每一行，诞生那一刻就被打上「功能」标签（于是当场进功能看板）。
   *
   * 为什么住在装配段：触发器要写**父块 id**，而那个 id 只有页建完才有（与镜像、备注同层）。
   * `birth: true` ＋ `{up:{is}}` 是「在某一块下面新建子块时」的唯一合法形状——
   * `up` 是诞生时刻对容纳链的一次性判定，白名单见 `automation/trigger-query.ts`。
   */
  const backlog = childByPlain(p3.page, s('候选功能'))
  if (backlog) {
    const auto = mkAutomationBlock({
      name: s('候选功能：新行自动带上「功能」'),
      icon: 'lucide:zap',
      def: {
        enabled: true,
        triggers: [{ on: 'entered', birth: true, query: { up: { is: backlog.id } } }],
        branches: [
          {
            // 步骤里存**标签 id**（名字会漂，id 不漂）：与所有引用同一条纪律
            steps: [{ cmd: 'core.tags/add', args: { tagId: vocab.featureTagId } }],
          },
        ],
      },
    })
    auto.created = SEED_AT
    auto.modified = SEED_AT
    blocks.push(auto)
  }

  const nextStep = childByPlain(p3.page, s('下一步'))
  // 镜像：p1 的宿主块指向 p3 的「下一步」（`view:''` ＝ 跟随源块的默认看法）
  if (nextStep) {
    const mirror = mkBlock(textRuns(s('「下一步」的镜像')), {
      props: { _embed: { block: nextStep.id, view: '' } },
      created: SEED_AT,
      modified: SEED_AT,
    })
    insertAt(p1.page.children, mirror, p1.page.children.length)
    // 算作：p2 的迁移笔记同时算作「下一步」的一员——多一条父边，树没有搬
    const migrationNote = childByPlain(p2.page, s('把内容搬去别的库之前'))
    if (migrationNote) appendEdge(migrationNote, nextStep)
  }

  // **备注样本**：宿主是 p2 里那句话，顶层一枚备注块指向它身上的区间锚。
  // 锚的 id 用确定性 id：装配段的指向槽要拿到同一个 id（建块与指向分两步写）。
  const annotated = childByPlain(p2.page, s('第一次见面'))
  if (annotated) {
    const quote = s('第一次见面')
    const anno: Anno = {
      id: SEED_NOTE_ANNO_ID,
      range: { start: 0, end: quote.length },
      quote: { exact: quote, prefix: '', suffix: s('就能在字上写批注。') },
    }
    annotated.annos = [anno]
    const note = mkBlock(textRuns(s('示例备注：批注跟着字走——字改了，它还认得自己标的是哪段。')), {
      props: { [ANNOTATES_PROP]: [{ block: annotated.id, anno: anno.id }] },
      created: SEED_AT,
      modified: SEED_AT,
    })
    blocks.push(note)
  }

  /**
   * **样本书卡 ＋ 一条摘录**：书块是标准资产块（字节 = `SEED_BOOK_HASH` 那本真 EPUB），
   * 点它进阅读面；摘录是普通块，`_cite` 槽指着书块与第一章第一段的位置——
   * 行尾出处 chip 点开就回原文闪高亮。
   *
   * 为什么要确定性 id：`_cite.block` 存的是块 id，装配段得先拿到书块 id 才能写摘录；
   * 同 `SEED_INPUT_NOTES_ID` 一条纪律（建块与指向分两步写）。
   * CFI 取真实生成的形状（`epubcfi(/6/2!/4/2,/1:0,/1:14)`：节 → 段 → 字符区间），
   * 不是随便拼的字符串——回跳时引擎要按它解出选区。
   */
  const book = mkBlock(textRuns(s('[样章] 卡片盒笔记法')), {
    props: { _type: ASSET_TYPE, [ASSET_PROP]: SEED_BOOK_HASH },
    created: SEED_AT,
    modified: SEED_AT,
  })
  book.id = SEED_BOOK_ID
  insertAt(p2.page.children, book, p2.page.children.length)
  const excerpt = mkBlock(textRuns(s('笔记的价值在连接，不在收藏。')), {
    props: {
      [CITE_PROP]: {
        block: SEED_BOOK_ID,
        locator: { kind: 'epub', cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:14)' },
      },
    },
    created: SEED_AT,
    modified: SEED_AT,
  })
  blocks.push(excerpt)

  return forest(blocks, built)
}

/** 按正文前缀找页的直接子块（装配段用它拿到 DSL 造不出来的那几个 id） */
function childByPlain(page: Block, prefix: string): Block | undefined {
  return page.children.find((c) => plainText(c.content).startsWith(prefix))
}

/**
 * 每天补几行，保证首屏 3 天就能滚（「下滚加载更早」的验收需要能滚）。
 * 用「同一主题的短句」而不是空块：空块在截图与观感上像 bug。
 * 它住在造库这一层而不是某一天里：三天的节奏一样，改一天不该动到另外两天。
 */
function filler(lines: readonly string[]): SeedBlock[] {
  return lines.map((text) => ({ text }))
}

/* ------------------------------------------------- 「功能」词汇：属性 ＋ 标签 ＋ 实例 */

export const TASK_TAG_LABEL = '任务'
export const FEATURE_TAG_LABEL = '功能'
export const FEATURE_STATUS_LABEL = '功能状态'
export const FEATURE_DATE_LABEL = '落地日期'

/**
 * 「功能」词汇的**确定性 id**：查询条件、看板分组、日历落点认的都是 id——
 * 种子每次构建都重跑，id 必须跨重开稳定（与任务状态词汇同一条纪律）。
 */
export const FEATURE_STATUS_PROP_ID = derivedId('prop', 'seed/feature-status')
export const FEATURE_DATE_PROP_ID = derivedId('prop', 'seed/feature-date')
export const FEATURE_STATUS_EXPLORING_ID = derivedId('choice', 'seed/feature-status/exploring')
export const FEATURE_STATUS_SHIPPED_ID = derivedId('choice', 'seed/feature-status/shipped')
export const FEATURE_STATUS_SHELVED_ID = derivedId('choice', 'seed/feature-status/shelved')

/** 示例备注的区间锚 id：宿主上的锚与备注块的指向槽必须拿到同一个（见装配段） */
export const SEED_NOTE_ANNO_ID = derivedId('anno', 'seed/welcome-note')

/**
 * 收纳盘的快捷卡要**指向种子刚建出来的块**，而盘住在设备状态里、与建库分开调用 ——
 * 两边必须拿到同一个 id ⇒ 这几块用确定性 id（与属性定义同一条纪律）。
 * 指针按 id 存，id 稳定 ⇒ 盘里的快捷卡不会因重种而悬空。
 */
export const SEED_FEATURE_BOARD_ID = derivedId('block', 'seed/feature-board')
export const SEED_INPUT_NOTES_ID = derivedId('block', 'seed/input-notes')
/** 「候选功能」那张表格看法的 id：块上的 `_activeView` 与 `_views[]` 要拿到同一个 */
export const SEED_BACKLOG_VIEW_ID = 'seed-backlog-table'
/** 「功能地图」那张思维导图看法的 id（同样要 `_views[]` 与 `_activeView` 对齐） */
export const SEED_MAP_VIEW_ID = 'seed-functional-map'
/** 「能力对照」那张结构映射表的 id（同上） */
export const SEED_COMPARE_VIEW_ID = 'seed-compare-list-table'
export const SEED_TRAY_ID = derivedId('tray', 'seed/quick')

/**
 * **样本书块**的确定性 id：装配段造的摘录要指向它（`_cite.block` 存 id 不存名字）。
 * 书块本体是标准的资产块形状（`_type: core/asset` ＋ `_asset` = 样本书 hash），
 * 住在「写作示范」页里——那一页本来就是行内内容的样本场。
 */
export const SEED_BOOK_ID = derivedId('block', 'seed/book-sample')

/**
 * 种子里那条**自定义引述类型**的 id。
 *
 * 类型记录挂在隐藏单例块上（`_calloutTypes`），块的 id 由 core 的 `derivedId('core','callout-types')`
 * 固定；这里只需要记录那一条用户类型的 id——引用它的引述块写的是 id，不是名字。
 */
export const SEED_CALLOUT_TYPE_ID = derivedId('callout', 'seed/reference')

/**
 * 「功能」标签 ＋ 声明给它的两个属性定义。
 *
 * 它们住在**森林顶层**（身份不参与组织，位置不承载信息）；顺序：定义块在前、标签在后——
 * 标签声明字段，读一遍就知道它声明的是谁。这份词汇只有种子一个使用者：
 * 用户手敲 `#功能` 时按需物化出来的标签**不带**这些声明——那是一条普通标签，
 * 演示用的属性与实例是种子内容，不是核心词汇。
 */
function featureVocabulary(): { blocks: Block[]; tagId: string } {
  // 选项是**定义块上的记录**（`_choices`）：不进森林，数组序＝选项序
  const statusDef = mkPropDef(
    s(FEATURE_STATUS_LABEL),
    'select',
    // 缺省值住在定义上：实例没填这一栏时，面板读出来的就是它
    { [DEFAULT_PROP]: FEATURE_STATUS_EXPLORING_ID },
    FEATURE_STATUS_PROP_ID,
  )
  // 选项自己带图标与颜色（色板 key）：块左侧那枚值图标按它染，看板列头同色。
  // 颜色的取值域与身份色板同一组名字（`isColorValue`）；写 hex 也可以，只是种子用板色。
  const choice = (label: string, id: string, icon: string, color: string): PropChoice => ({
    id,
    label,
    icon: `lucide:${icon}`,
    color,
  })
  setChoices(statusDef, [
    choice(s('探索中'), FEATURE_STATUS_EXPLORING_ID, 'loader-circle', 'blue'),
    choice(s('已落地'), FEATURE_STATUS_SHIPPED_ID, 'circle-check', 'green'),
    choice(s('搁置'), FEATURE_STATUS_SHELVED_ID, 'minus', 'orange'),
  ])
  const dateDef = mkPropDef(s(FEATURE_DATE_LABEL), 'date', {}, FEATURE_DATE_PROP_ID)
  const tag = mkTagBlock(s(FEATURE_TAG_LABEL))
  tag.props = { ...(tag.props ?? {}), _icon: 'lucide:sliders-horizontal' }
  declareField(tag, FEATURE_STATUS_PROP_ID)
  declareField(tag, FEATURE_DATE_PROP_ID)
  // 同一个固定时刻：留 `Date.now()` 会让种子每次重开都跟别的内容差一年
  for (const b of [statusDef, dateDef, tag]) {
    b.created = SEED_AT
    b.modified = SEED_AT
  }
  return { blocks: [statusDef, dateDef, tag], tagId: tag.id }
}

/**
 * 实例样本：**一条普通的内容块**，靠 `props._tags` 归属在「功能」下——没有新实体。
 *
 * 内容是自指的：这几条就是相自己的功能清单，随阶段翻新。值的分布是刻意的：
 * 已落地的带日期（日历有落点）、「定时提醒」不填状态（缺省读出「探索中」，看板的
 * 「未设置」列也要有一条撑着）、探索与搁置各有一条（看板每一列都有卡）。
 */
function featureInstances(tagId: string): Block[] {
  const record = (name: string, status?: string, shippedOn?: string): Block => {
    const r = mkObjRecord(name, tagId)
    if (status !== undefined) r.props = { ...(r.props ?? {}), [FEATURE_STATUS_PROP_ID]: status }
    if (shippedOn !== undefined) r.props = { ...(r.props ?? {}), [FEATURE_DATE_PROP_ID]: shippedOn }
    // 它们同样是种子内容 ⇒ 与其它种子同一个固定时刻
    r.created = SEED_AT
    r.modified = SEED_AT
    return r
  }
  return [
    record(s('多分支自动化'), FEATURE_STATUS_SHIPPED_ID, '2026-12-02'),
    record(s('选项循环白名单'), FEATURE_STATUS_SHIPPED_ID, '2026-12-02'),
    record(s('手动运行多选'), FEATURE_STATUS_SHIPPED_ID, '2026-12-02'),
    record(s('结构化粘贴'), FEATURE_STATUS_SHIPPED_ID, '2026-12-01'),
    record(s('网址即时成链'), FEATURE_STATUS_SHIPPED_ID, '2026-12-01'),
    record(s('卡片固定列'), FEATURE_STATUS_SHIPPED_ID, '2026-12-02'),
    record(s('统一视图面板'), FEATURE_STATUS_SHIPPED_ID, '2026-12-02'),
    record(s('拖拽跨缝隙'), FEATURE_STATUS_SHIPPED_ID, '2026-12-03'),
    // beta.18 之后的新功能：查询批量、抽屉视图页、搜索书签、目录新建与排序、复制为 Markdown…
    record(s('查询批量操作'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    record(s('抽屉视图页'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    record(s('搜索书签'), FEATURE_STATUS_SHIPPED_ID, '2026-12-07'),
    record(s('目录按名字新建'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    record(s('目录排序'), FEATURE_STATUS_SHIPPED_ID, '2026-12-05'),
    record(s('归属边右键摘除'), FEATURE_STATUS_SHIPPED_ID, '2026-12-05'),
    record(s('选项彻底删除'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    record(s('复制为 Markdown'), FEATURE_STATUS_SHIPPED_ID, '2026-12-07'),
    record(s('搜索命中显示来路'), FEATURE_STATUS_SHIPPED_ID, '2026-12-07'),
    // beta.20 之后的新功能：AI 配图标与整理、提案审阅、AI 配方、自动化设图标、菜单按对象分组…
    record(s('AI 配图标'), FEATURE_STATUS_SHIPPED_ID, '2026-12-08'),
    record(s('AI 整理成步骤'), FEATURE_STATUS_SHIPPED_ID, '2026-12-08'),
    record(s('提案审阅'), FEATURE_STATUS_SHIPPED_ID, '2026-12-08'),
    record(s('AI 配方'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('事件规则调用 AI'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('自动化设置图标'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('菜单按对象分组'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('原生右键菜单'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('搜索换列表淡入'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('双击行选整块'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    record(s('筛选后日记流补更早'), FEATURE_STATUS_SHIPPED_ID, '2026-12-06'),
    // beta.21 之后的新功能：阅读面（书卡/摘录/出处 chip）、机器接口、目录选择器、⌥ 口径、行尾标签折叠…
    record(s('PDF/EPUB 阅读面'), FEATURE_STATUS_SHIPPED_ID, '2026-12-10'),
    record(s('摘录与出处'), FEATURE_STATUS_SHIPPED_ID, '2026-12-10'),
    record(s('机器接口'), FEATURE_STATUS_SHIPPED_ID, '2026-12-09'),
    record(s('目录选择器'), FEATURE_STATUS_SHIPPED_ID, '2026-12-10'),
    record(s('命令面板'), FEATURE_STATUS_SHIPPED_ID, '2026-09-30'),
    record(s('行内图片'), FEATURE_STATUS_SHIPPED_ID, '2026-10-27'),
    record(s('多库与库根'), FEATURE_STATUS_SHIPPED_ID, '2026-11-05'),
    record(s('快速筛选'), FEATURE_STATUS_SHIPPED_ID, '2026-11-05'),
    record(s('回收站'), FEATURE_STATUS_SHIPPED_ID, '2026-11-09'),
    record(s('备注'), FEATURE_STATUS_SHIPPED_ID, '2026-11-13'),
    record(s('查询镜头'), FEATURE_STATUS_SHIPPED_ID, '2026-11-14'),
    record(s('多值与附件'), FEATURE_STATUS_SHIPPED_ID, '2026-11-15'),
    record(s('块取名'), FEATURE_STATUS_SHIPPED_ID, '2026-11-18'),
    record(s('视图显示与排序'), FEATURE_STATUS_SHIPPED_ID, '2026-11-19'),
    record(s('大文档秒开'), FEATURE_STATUS_SHIPPED_ID, '2026-11-20'),
    record(s('行内形状语言'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('字段入口三面共用'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('自动化'), FEATURE_STATUS_SHIPPED_ID, '2026-11-21'),
    record(s('目录四面'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('改指向'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('删除收口'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('中英界面'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('新版提示'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('任何块都能配看法'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('新子块自动打标签'), FEATURE_STATUS_SHIPPED_ID, '2026-11-22'),
    record(s('引述块'), FEATURE_STATUS_SHIPPED_ID, '2026-11-27'),
    record(s('代码块'), FEATURE_STATUS_SHIPPED_ID, '2026-11-26'),
    record(s('粘贴 Markdown'), FEATURE_STATUS_SHIPPED_ID, '2026-11-26'),
    record(s('正文折叠'), FEATURE_STATUS_SHIPPED_ID, '2026-11-26'),
    record(s('块窗口'), FEATURE_STATUS_SHIPPED_ID, '2026-11-25'),
    record(s('新建页先问名字'), FEATURE_STATUS_SHIPPED_ID, '2026-11-25'),
    record(s('块选区'), FEATURE_STATUS_SHIPPED_ID, '2026-11-27'),
    record(s('自定义引述类型'), FEATURE_STATUS_SHIPPED_ID, '2026-11-27'),
    record(s('行下属性栏'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('选项配色'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('定义块折叠'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('图片块'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('代码块读态'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('Mermaid 图表'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('卡片就是这一块'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('画廊封面'), FEATURE_STATUS_SHIPPED_ID, '2026-11-28'),
    record(s('日历时间轴'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('表格格内编辑'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('格内键盘契约'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('拖拽缝隙落点'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('选区整组拖动'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('资产来源菜单'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    record(s('图片粘贴入库'), FEATURE_STATUS_SHIPPED_ID, '2026-11-29'),
    // beta.24 之后的新功能：Markdown 智能粘贴与行样式、文档模式、悬浮预览、图片/书的名字与工具条、
    // 区域 OCR 摘录、画廊标题开关、标签引用搬运、刷新保存与观感收口。
    record(s('默认粘贴智能导入 Markdown'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    record(s('行样式：段落/编号/标题'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    record(s('文档模式'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    record(s('块链接悬浮预览'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('Shift 预览反链'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('图片悬浮工具条'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('书块自动书名'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('PDF 框选文字摘录'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('画廊标题开关'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('标签复制粘贴拖拽'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('刷新等待落盘'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('外链说明文字'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    // beta.25 之后：数学块、表格进出、外部媒体与视频时间锚、复制为图片、文本动作、快捷键搜索…
    record(s('数学块与行内公式'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('Markdown 表格进出'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('结构映射表格'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('外部本机媒体引用'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('视频时间锚笔记'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('复制块为图片'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('自动化文本动作'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('分割线快捷创建'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('全角编号与句号识别'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('可搜索的键位设置'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('可配置日记日期格式'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('菜单宽度三档'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    record(s('页签对象菜单'), FEATURE_STATUS_SHIPPED_ID, '2026-12-12'),
    record(s('生产包开发者工具'), FEATURE_STATUS_SHIPPED_ID, '2026-12-13'),
    record(s('引用某一段'), FEATURE_STATUS_EXPLORING_ID),
    record(s('定时提醒')),
    record(s('图库管理'), FEATURE_STATUS_SHELVED_ID),
  ]
}

/* --------------------------------------------------------------- 设备侧 */

/**
 * **日记面板的演示栏**（`Prefs.journalMounts` 的种子）。
 *
 * 为什么不是库里的一块：日记表面是**系统视图**，不是块 —— 它不可寻址、不进回收站、
 * 不参与复制。它的配置属于「这台设备怎么看」，与 `feedLayout` 同层。
 * 曾经这里造一个**没有列表露面的内部块**来装它，那是拿一个不可寻址的块当拥有者。
 *
 * 种子里挂一栏演示查询，是为了让首次装载真的走一次「local tab」那条分支 ——
 * 一份只在内置三栏上测过的实现，会在「有用户栏」时才暴露排序、空态、摘除的问题。
 * 条件里的日期用 `$self`：它在今天求值时指今天，所以这一栏的名字与内容不必写死日期。
 */
export function seedJournalMounts(): MountEntry[] {
  return [
    {
      id: 't-seed-today-todos',
      kind: 'local',
      label: t('ui.mount.demo.todayTodos'),
      spec: {
        where: {
          all: [
            // 「这一天下面」＝ 某个祖先既是日记块、日期又等于宿主那一天（`$self` 解析成宿主的 `_date`）
            { up: { all: [{ role: 'journal' }, { prop: { id: '_date', eq: '$self' } }] } },
            // 「还没关」＝ 不是「完成」也不是「放弃」（两者都是终态，见「本页的待办」）
            { prop: { id: TASK_STATUS_PROP_ID, neq: TASK_STATUS_DONE_ID } },
            { prop: { id: TASK_STATUS_PROP_ID, neq: TASK_STATUS_ABANDONED_ID } },
          ],
        },
      },
      views: [],
    },
  ]
}

/**
 * **演示库的槽布局**（`Prefs.dock` 的种子）＝ 默认布局 ＋ 一只**演示收纳盘**。
 *
 * 为什么是追加而不是把默认四颗快捷收进盘里：默认布局是所有新库的家当，演示不该扭曲它 ——
 * 「小卡攒多了才收进盘」，默认四颗快捷还没有「多」到要收。演示盘讲的是另一个故事：
 * **常去的块可以收进一张卡**，成员是两颗快捷卡，指到种子内容里最值得看的地方
 * （功能看板 ＝ 属性/实例/看法的样本，写作示范 ＝ 行内内容的样本）——
 * 访客点一颗就从槽里进了产品叙事。
 *
 * 与 `seedJournalMounts` 同层：槽布局是设备状态（`storage/device.ts`「跟库走」的四格之一），
 * 只在「这一份库是刚种出来的」时给（`main.ts` 启动段），已有库不自动改布局。
 * ⚠️ 盘一进初始状态，checks 里「左槽唯一一只盘」「首匹配 `^="tray:"`」的假设就多了一只 ——
 *    动这里（或默认槽布局）前先盘点 smoke/dock-smoke 的初始布局钉子，改写按捕获 key 精确认。
 * 成员按确定性 id 指块（见顶部常量）；id 立不住的后果与所有快捷卡相同——置灰，不炸。
 */
/**
 * **演示库的保存搜索**（`Prefs.savedSearches` 的种子）＝ 搜索书签的样本。
 *
 * 为什么是设备/库态而不是库里的块：保存的搜索是「这个库的常用入口」，不是内容——
 * 它随库走、不进回收站、不参与复制。演示里放两条**真的能命中 DEMO 内容**的词，
 * 访客点开 ⌘K 就能看到书签怎么出现、怎么回填。
 */
export function seedSavedSearches(): { id: string; query: string }[] {
  return [
    { id: derivedId('search', 'seed/query-automation'), query: s('自动化') },
    { id: derivedId('search', 'seed/query-view'), query: s('视图') },
  ]
}

export function seedDock(): DockPrefs {
  const d = DEFAULT_DOCK
  const leftTab = d.left.tabs[0]!
  // 小卡聚成一排（与 `insertShortcut` 的落点口径一致：新小卡插在最后一张顶层小卡之后），
  // 盘插在快捷排之后、第一张大卡之前——它是左槽最显眼的位置，但不挤掉快捷与日历。
  const found = leftTab.cards.findIndex((e) => e.kind !== 'cmd')
  const at = found === -1 ? leftTab.cards.length : found
  const tray: DockEntry = {
    kind: 'tray',
    id: SEED_TRAY_ID,
    title: t('ui.dock.demo.trayTitle'),
    cards: [
      { kind: 'shortcut', block: SEED_FEATURE_BOARD_ID },
      { kind: 'shortcut', block: SEED_INPUT_NOTES_ID },
    ],
  }
  return {
    left: { ...d.left, tabs: [{ ...leftTab, cards: [...leftTab.cards.slice(0, at), tray, ...leftTab.cards.slice(at)] }] },
    right: { ...d.right, tabs: [{ ...d.right.tabs[0]!, cards: [...d.right.tabs[0]!.cards] }] },
    topbar: {
      leftTools: d.topbar.leftTools.map((e) => ({ ...e })),
      rightTools: d.topbar.rightTools.map((e) => ({ ...e })),
      left: d.topbar.left.map((e) => ({ ...e })),
      right: d.topbar.right.map((e) => ({ ...e })),
    },
    collapsedCards: {},
    pinnedCards: {},
    seededDefaults: d.seededDefaults,
  }
}

function coreVocabulary(): { blocks: Block[]; taskTagId: string; featureTagId: string } {
  // 定义块与选项从 core 的构造器来：种子与写路径的按需物化共用同一份形状，
  // 两边各造一份就会漂移（种子有的选项、按需物化的没有，查询就分叉）。
  // 选项 id 仍是核心词汇的**确定性 id**（默认 ⌘↵ 的循环与种子查询按 id 认「完成」）。
  const taskStatus = taskStatusVocabulary()
  if (getLocale() === 'en') {
    writeBlockContent(taskStatus, textRuns(s(TASK_STATUS_LABEL)))
    setChoices(taskStatus, choicesOf(taskStatus).map((c) => ({ ...c, label: s(c.label) })))
  }
  const task = mkTagBlock(s(TASK_TAG_LABEL))
  task.props = { ...(task.props ?? {}), _icon: 'lucide:check-square' }
  declareField(task, TASK_STATUS_PROP_ID)
  // 「功能」词汇只有种子这一个使用者（见 `featureVocabulary` 的注释），时刻由它自己盖
  const feature = featureVocabulary()
  // 它们也是**种子内容**（会进库、会导出）⇒ 与其它种子同一个固定时刻：
  // 留 `Date.now()` 会让这些块每次 seed 都跟别的内容差一年，而它们本该是同一份快照。
  for (const b of [taskStatus, task]) {
    b.created = SEED_AT
    b.modified = SEED_AT
  }
  return { blocks: [taskStatus, task, ...feature.blocks], taskTagId: task.id, featureTagId: feature.tagId }
}
