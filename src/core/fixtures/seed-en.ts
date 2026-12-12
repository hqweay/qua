/**
 * 演示种子的英文文案表 —— `seed.ts` 里每个用户可见的中文整句都在这里有一条对应。
 *
 * 只做**整句映射**：`[[引用]]`、`![[图片.png]]`、`[](url)`、`#标签`、`**粗**` 等
 * 行内语法原样保留（名字按同一条规则翻译，保证引用与页名对得上）；资产文件名、
 * 网址、id、图标名不翻译。中文是默认语言，取不到映射时 `s()` 原样返回中文。
 */
export const SEED_EN: Record<string, string> = {
  /* ------------------------------------------------------------ 今日：欢迎与上手 */
  '欢迎来到相 —— 这一屏就是真的编辑面：下面每一行都能改、能拖、能撤销。':
    'Welcome to Qua — this screen is the real editor: every line below can be edited, dragged, and undone.',
  '行尾按 Enter 建下一块，Tab / ⇧Tab 缩进与反缩进；拖行左侧的把手，整段跟着走。':
    'Press Enter at the end of a line to create the next block; Tab / ⇧Tab indent and outdent. Drag the handle to the left of a row and the whole subtree comes along.',
  '选中一段字试试 ⌘B 加粗、⌘I 斜体、⌘E 高亮、⌘＋反引号行内代码；划选气泡里还能写备注。':
    'Select some text and try ⌘B for bold, ⌘I for italic, ⌘E for highlight, ⌘ + backtick for inline code; the selection bubble can also add a note.',
  '行首敲 / 呼出插入菜单；⌘P 搜全部命令，⌘K 按关键词找块，记不住快捷键也没关系。':
    'Type / at the start of a line to open the insert menu; ⌘P searches all commands and ⌘K finds blocks by keyword — no need to memorize shortcuts.',
  '想把常去的块钉在手边：Shift+点击在侧槽开一扇窗，⌘⌥2 收放右槽。':
    'Keep the blocks you visit often close by: Shift-click to open one in a side panel, ⌘⌥2 to toggle the right panel.',
  '界面有中文与英文：⌘, 打开设置就能切，命令、菜单和这份导览会跟着变。':
    'The interface comes in Chinese and English: open Settings (⌘,) to switch, and commands, menus, and this tour all follow.',
  '感兴趣、有疑问，或想找人聊聊？欢迎加入 QQ 群「qua 双链笔记」（群号 1044063116），用 QQ 搜群号就能找到。':
    'Curious, stuck, or just want to chat? Join the QQ group "Qua Linked Notes" (group ID 1044063116) — search the ID in QQ to find it.',
  '几个值得先存下的地址：': 'A few links worth bookmarking:',
  '下载安装包　[](https://github.com/hqweay/qua/releases) （Windows 与 macOS）':
    'Download the installer: [](https://github.com/hqweay/qua/releases) (Windows and macOS)',
  '仓库　[](https://github.com/hqweay/qua)': 'Repository: [](https://github.com/hqweay/qua)',
  '在线演示　[](https://qua.leay.net/) （数据只落在你自己的浏览器里）':
    'Live demo: [](https://qua.leay.net/) (your data stays in your own browser)',
  '架构与数据结构　[](https://qua.leay.net/arch.html) （写给想深入了解的人）':
    'Architecture and data model: [](https://qua.leay.net/arch.html) (for the curious)',
  '正文里可以直接放图：![[欢迎-示例图.png]] 点图看大图，⌥ 点看图片详情。':
    'You can put images right in the text: ![[欢迎-示例图.png]] click to enlarge, ⌥-click for image details.',
  '同一张图贴两次也只存一份（内容寻址）：正文里只记图片的指纹，字节放在图库里。':
    'Paste the same image twice and it is stored once (content addressing): the text keeps only a fingerprint; the bytes live in the asset library.',
  '图丢了也不炸：![[丢失的截图.png]] 显示成占位，是状态，不是错误。':
    'A missing image is not a crash: ![[丢失的截图.png]] shows a placeholder — a state, not an error.',
  '正文里的几件东西，形状就是关系：': 'In the text, shape carries meaning:',
  '页引用写成 [[写作示范]]：粗体＋双方括号，点开就过去，不看正文也知道它指向别处。':
    'A page reference looks like [[Writing Samples]]: bold with double brackets; click to go there, and you can tell it points elsewhere without reading the text.',
  '正文里打 #功能 是一次提及：占正文一格，但**不会**替你打上标签。':
    'Typing #Feature in the text is a mention: it takes a slot in the line but **will not** tag the block for you.',
  '行尾那枚 chip 才是归属：删掉正文里的提及，chip 还在；要摘标签得在抽屉或块菜单里显式摘。':
    'The chip at the end of the line is the real membership: delete the mention in the text and the chip stays; remove the tag explicitly in the drawer or the block menu.',
  '带字段的标签，chip 左侧有一枚三角——点开就地填值，不用绕去属性面板。':
    'A tag with fields has a little triangle on the left of its chip — open it to fill in values right there, no detour to the properties panel.',
  '还没写的页面也能先引用：[[以后再写的页面]]——它只是悬着，不是坏数据。':
    'You can reference a page before writing it: [[A Page to Write Later]] — it is just dangling, not broken data.',
  '普通块也能取名字：右键一块选「块配置…」加一个别名——之后敲 @ 打这个名字，首行就是它。':
    'Any block can have a name: right-click and choose "Block config…" to add an alias — then type @ and that name, and the first line matches it.',
  '把这份欢迎页改成自己的笔记': 'Turn this welcome page into your own note',
  '把斜杠菜单和命令面板各试一遍': 'Try the slash menu and the command palette once each',
  '任务': 'Task',
  '发布': 'Publish',
  '证据': 'Evidence',
  '查询结果能整批操作：最左列勾选、抬头全选，批量加标签、删块、复制；一次撤销全回。':
    'Query results can be handled in bulk: tick the leftmost column or select all from the header, then tag, delete, or copy together — one undo restores everything.',
  '块标签只看名字，三角紧挨在名字左侧，点开就地填值；正文里的提及仍带井号。':
    'Block tag chips show just the name with the caret right beside it, opening the fields in place; mentions in the text still carry the hash sign.',
  '搜索面更顺手：左列平铺、片段两行，报错单独一条；常用查询存成书签，就在搜索框下。':
    'The search panel reads better: flat rows, two-line snippets, errors in their own strip; save frequent queries as bookmarks right under the search box.',
  '右键块有「AI」子菜单：配图标、整理成待执行步骤。提案先列给你看，点头才写；模型配置在 设置 · AI。':
    'Right-click a block for the AI submenu: pick icons, or tidy into reviewable steps. Proposals are listed first and nothing is written until you approve; model configs live in Settings · AI.',
  'AI 配方决定 AI 看什么、怎么问；模型和密钥只留在这台机器上，随库走的是做法，不是账户。':
    'AI recipes decide what the model reads and how it is asked; models and keys stay on this machine — the recipe travels with the library, the account does not.',
  '自动化也能「设置图标」：一条规则跑完，顺手给块换张脸——「收尾」就是样本。':
    'Automations can set icons too: one rule finishes the work and gives the block a new face — the "Wrap Up" sample does exactly that.',
  '文本框里右键是系统原生菜单：剪切、复制、粘贴、全选，和别的桌面应用一样。':
    'Right-clicking a text field opens the native system menu: cut, copy, paste, select all, just like any other desktop app.',
  '属性抽屉多了一页「视图」：当前看法、管理菜单、选项面板在一处，不用再挨个开浮层。':
    'The properties drawer now has a View page: current view, management menu, and options panel in one place, no more opening overlays one by one.',
  '左槽「目录」能按名字新建：输入框里没有同名项时出一行「新建」，页、标签、字段、自动化都行。':
    'The directory card creates by name: when nothing matches, a "New" row appears — for pages, tags, fields, and automations alike.',
  '这一版多了两种行：引述块有七种语气，代码块常显语言徽章——斜杠菜单里都能造。':
    'This build adds two new row kinds: quote callouts with seven tones, and code blocks with an always-visible language badge — both live in the slash menu.',
  '自动化能写多条分支：不同标签命中不同动作，先写的先执行；多选几块一起运行，每块各走一次。':
    'An automation can hold several branches: different tags trigger different actions, first match wins; select several blocks and each runs through its own branch.',
  '选项循环可以限定白名单：只在你指定的几个值里轮换，别的值不参与。':
    'Option cycling can be limited to a whitelist: rotate only through the values you pick, leaving the others out.',
  '语气也能自己造：点引述抬头那颗徽章，菜单末尾「新建类型…」——取名、换图标与颜色。':
    'Tones are yours to invent: click the badge on a callout header, and "New type…" at the end of the menu lets you name it, pick an icon, and choose a color.',
  '光标在正文开头再按 ↑、结尾再按 ↓，就选中上／下一块；对象一个个选中，普通正文行落回光标接着打字。':
    'Press ↑ again at the start of the text, or ↓ at the end, and the neighbouring block is selected; objects are selected one at a time, while a plain text row hands the caret back so you can keep typing.',
  '选中几块后整组一起动：拖薄片换位置、一次 ⌘Z 全回；⌘A 按包含关系一层层扩大选区。':
    'Select a few blocks and they move as one: drag the sheet to reorder, one ⌘Z undoes it all; ⌘A widens the selection by containment, level by level.',
  '代码块默认是只读的：滚动、复制随便来；点进去才是编辑，Mermaid 图表在斜杠菜单里也能造。':
    'Code blocks read by default: scroll and copy freely; clicking in starts the edit, and Mermaid diagrams are in the slash menu too.',
  '图片可以独占一块：空行贴图（或斜杠「图片块」），行是说明、身体是图，行头能折、边缘能拖宽。':
    'An image can own a whole block: paste onto an empty line (or use the slash menu), the line is the caption, the body is the image — foldable from the row head, resizable from the edge.',
  '卡片读的就是块本身：行、身体、子树都在卡里；画廊卡的封面取这一块自己的图，网格还能固定每行几张。':
    'A card shows the block itself: the row, the body, and the subtree all live in the card; a gallery card takes its cover from the block\'s own image, and the grid can pin how many cards sit per row.',
  '日历有了时间轴：功能看板的「日历」看法里切粒度（年／月／周／日），创建时间这种日期时间值落进小时轴。':
    'The calendar grew a time axis: switch scales (year/month/week/day) in the feature board\'s calendar view, and date-time values like created-at land on the hour grid.',
  '表格的格子直接点开就写：↵ 提交下移、Tab 右移，块标点开这一块。':
    'Table cells open straight into editing: ↵ commits and moves down, Tab moves right, and the block marker opens the block itself.',
  '拖动落点按层级说清自己：同层一条「移到此处」，降层会说「和上一行／下一行同层」。':
    'Drop slots name their level: same-level gaps say "Move here", de-indent gaps say "same level as the row above/below".',
  '聚焦一块时，它下面立起属性栏：有值的字段全显，没填的收成「N 项待填」一行，点开就地填。':
    'Focus a block and a property bar stands up under it: every filled field is shown, the empty ones collapse into one "N to fill" line you can open in place.',
  '选项自己带颜色与图标：块左边那枚值图标按它染，看板的分组列头也是同一个颜色。':
    'Options carry their own color and icon: the value icon beside the block marker takes that color, and so does the board column header.',
  '粘一段 Markdown（标题、列表、引述、代码围栏）会直接变成一组块，而不是一坨纯文本。':
    'Paste a Markdown snippet (headings, lists, quotes, fenced code) and it becomes a tree of blocks instead of one blob of text.',
  '块的身体能单独折起来：子块还在，只收住正文那一段。':
    'A block body can fold on its own: the children stay, and only the body is collapsed.',
  '这一屏全是演示内容，但**真的能改**：关掉重开，改动还在。':
    'This whole screen is demo content, but **you can really edit it**: close and reopen, and your changes are still there.',
  '屏幕底部那条「今天的待办」是一条查询：自动收集今天还没做完的事。':
    'The "Today\'s To-dos" strip at the bottom is a query: it automatically collects what is still open today.',
  '页底那几栏（成员、引用、备注）在页与块窗口里是同一套；右槽默认是回收站——删掉的块在那儿原样躺着。':
    'The bars at the bottom of a page (members, references, notes) are the same in a page and in a block window; the right dock defaults to the trash, where deleted blocks wait exactly as they were.',
  '它身上的属性贴在块上：聚焦时的行下属性栏、块标旁那枚小图标、以及属性抽屉里，改的都是同一份值。':
    'The properties it carries live on the block itself: the property bar under a focused row, the small icons beside the block marker, and the properties drawer all edit the same values.',
  '左槽「常用」那格是一张收纳盘：小卡收进一张卡，卡头就是把手；拖出来就还原。':
    'The "Favorites" slot in the left panel is a tray: shortcuts grouped into one card, with the header as its handle; drag one out to restore it.',
  '左槽「目录」把页、标签、属性、自动化摊成四面：前两面拖块进去就是加一条归属，后两面只读。':
    'The "Directory" card in the left panel spreads the library into four faces — pages, tags, properties, automations. Drag a block onto the first two to add a membership; the last two are read-only.',
  '反链栏和成员栏的抬头都有「改指向…」：引用指错了目标，选一次整片改过去，⌘Z 一步回。':
    'Both the backlinks bar and the members bar have "Retarget…" in the header: if references point at the wrong target, pick a new one and they all move together — one ⌘Z to undo.',
  '「自动化」是一块「如果…就…」，左槽「目录 · 自动化」里那条「收尾」就是样本。':
    '"Automation" is a block that reads "if … then …"; the "Wrap up" rule under Directory · Automations in the left panel is the sample.',
  '任何一块都能配看法：右键一块「视图…」，或点它身体抬头那颗「大纲」——「每周复盘」里的「候选功能」现在就读成表格。':
    'Any block can carry a view: right-click and pick "Views…", or click the "Outline" button on its body — "Backlog" on the Weekly Review page is currently read as a table.',
  '自动化也能圈范围：设成「在某块下面新建子块时」，自动打标签——「候选功能」就是这么把新行喂给功能看板的。':
    'Automations can also be scoped: set one to "when a child is added under this block" and it tags the new row — that is how "Backlog" feeds new rows to the feature board.',
  '能直接读的书也是块：粘一张 PDF 或拖一本 EPUB 进来就是书卡，点开进阅读面，划选一段就成一条带出处的摘录——「写作示范」页尾那本样章书就是样本。':
    'Readable books are blocks too: paste a PDF or drag in an EPUB and it becomes a book card; click it to open the reader, select a passage and it becomes an excerpt with a source — the sample book at the foot of the Writing Samples page is the demo.',
  '「所有书」那条查询直接问资产索引：不用给每本书手动打标签，条件认的是「这块的身体是书」。':
    'The "All Books" query asks the asset index directly — no manual tagging per book; the condition is "this block’s body is a book."',
  '字段、排序、分组这些会变长的目录都换成了能打字的选择器，在里面的框里打几个字就能筛到想要的那条，封闭词表仍是原生下拉。':
    'Fields, sorting, and grouping — the lists that grow — are now searchable pickers: type a few letters in the box to narrow to the one you want. Closed vocabularies still use native dropdowns.',
  '标签多了也不挤正文：行尾最多两枚，其余收成一个计数，点开来就是和行里一样的那枚 chip（能配属性、能摘归属）。':
    'Many tags no longer squeeze the text: at most two chips sit at the line end, the rest fold into a count — open it and you get the same chips as in the line (fields editable, membership removable).',
  '⌘Z 一步回：拆块、合并、格式、拖动都能撤销。':
    '⌘Z steps back: splitting, merging, formatting, and dragging are all undoable.',
  '⌘T 回到今日日记；编辑器失焦时 ⌘⌥← / ⌘⌥→ 翻日。':
    '⌘T returns to today\'s journal; when the editor is unfocused, ⌘⌥← / ⌘⌥→ flip through days.',
  '⌘⇧? 查看全部键位——每条命令的键位与生效条件都列在里面。':
    '⌘⇧? shows all keybindings — every command lists its shortcut and when it applies.',

  /* ---------------------------------------------------- 过去几天：像一份真实的日记 */
  '读《卡片盒笔记法》摘了两段：': 'Two passages from How to Take Smart Notes:',
  '「笔记的价值在连接，不在收藏。」': '"The value of a note lies in its connections, not in collecting it."',
  '先写下来，再想怎么归档——归档是写完之后的事。':
    'Write it down first, then think about filing — filing comes after writing.',
  '把第二段划出来写了条批注：划选一段字，从气泡里选「备注」就行。':
    'Highlighted the second passage and added a note: select some text and choose "Note" from the bubble.',
  '顺手把两条摘录都挂了标签，找的时候从标签点进去就是。':
    'Tagged both quotes while I was here — just click a tag to find them later.',
  '下午把待读清单整理成了表格：一列状态、一列日期，看着清楚多了。':
    'In the afternoon I turned the reading list into a table: one column for status, one for date — much easier to scan.',
  '表格的列名就是属性：拖一列换位置，数据一行没动。':
    'Table column names are properties: drag a column to reorder it, and not a single row of data moves.',
  '把「想做的事」从日记里挑出来，排成一块看板：':
    'Pulled the "things I want to do" out of the journal and arranged them on a board:',
  '拖一张卡到别的列，它的状态就跟着变了——卡片上改的就是数据本身。':
    'Drag a card to another column and its status changes — the card edits the data itself.',
  '同一批内容还能切成表格、画廊、日历，换个角度读，不用重新整理一遍。':
    'The same content can also be viewed as a table, gallery, or calendar — a new angle without reorganizing anything.',
  '看板上的分组是按「状态」这个属性排的：列不是手工拖出来的顺序，是值。':
    'Board groups come from the "Status" property: the columns are values, not a hand-dragged order.',
  '看法能自定义：表格挑要显示的栏，排序选「随机」——点刷新换一批顺序，重开这一屏还是原来那份。':
    'Views are configurable: pick which columns a table shows, or set sorting to "Random" — refresh to reshuffle, and reopening this screen restores the same view.',
  '没填日期的卡在日历里会去「未填」那一格，不会丢。':
    'Cards without a date land in the "Undated" bucket on the calendar — nothing gets lost.',
  '今天试着把一条没做完的事留在日记里——左槽「今天的待办」真的把它捞出来了。':
    'I left one unfinished task in today\'s journal — and "Today\'s To-dos" in the left panel actually picked it up.',
  '把最近的读书笔记整成一页：[[写作示范]]。': 'Pulled my recent reading notes into a page: [[Writing Samples]].',
  '引用是活的：那一页改了，这里看到的也是改后的。':
    'References are live: edit that page and what you see here updates too.',
  '发现删除是可以反悔的：误删的一块在回收站里原样躺着，一键回来。':
    'Discovered that deletion is reversible: an accidentally deleted block sits in the trash exactly as it was, one click to restore.',
  '于是开始放心大胆地整理了。': 'So I started organizing without hesitation.',
  '开始用相记日记：默认落点就是今天，不用先找页面。':
    'Started journaling in Qua: it opens on today by default, no page hunting required.',
  '往下滚就是更早的日子，日记流是完整的。': 'Scroll down for earlier days — the journal stream is continuous.',

  /* -------------------------------------------------------------- 页：欢迎 / 写作 / 复盘 */
  '欢迎使用相': 'Welcome to Qua',
  '相把每一段内容都当**块**：一行字可以打标签、加属性、被引用到任何地方。':
    'Qua treats every piece of content as a **block**: a line can be tagged, given properties, and referenced anywhere.',
  '页、日记、标签、视图都不是独立的实体，只是块在不同位置的呈现。':
    'Pages, journals, tags, and views are not separate entities — just blocks presented in different places.',
  '页名和正文是两件事：名字住在地址里（首个别名），下面这些行是它的描述——改正文不改名字。':
    'The page title and its body are two different things: the name lives in the address (the first alias), while the lines below are its description — editing the body does not rename it.',
  '层级可以一直往深里写。': 'You can nest as deep as you like.',
  '面包屑、引用、反链都认得路。': 'Breadcrumbs, references, and backlinks all know the way.',
  '删除是可恢复的：删掉的块进回收站，随时原样找回来。':
    'Deletion is recoverable: deleted blocks go to the trash and can be restored intact whenever you like.',
  '同一块内容可以出现在多处：': 'The same content can appear in multiple places:',
  '[[写作示范]] 里有两行引用着这一页——在右槽的「反链」里能看到谁引用了你。':
    '[[Writing Samples]] has two lines referencing this page — the "Backlinks" panel on the right shows who linked here.',
  '还没写的页面也能先引用：[[这份页面还没写]]——它只是悬着，不是坏数据。':
    'You can reference a page that does not exist yet: [[This Page Isn\'t Written Yet]] — it is just dangling, not broken data.',
  '引用不是拷贝：源头变了，引用处看到的就是新的。':
    'A reference is not a copy: change the source and every reference shows the new text.',
  '关于这份演示内容：处处都可以改；新建一个库时，拿到的也是这样一份内容。':
    'About this demo content: you can edit anything here; a newly created library starts with just this kind of content.',
  '把这份欢迎页改成自己的样子': 'Make this welcome page your own',
  '今天记满一页日记': 'Fill a page of journal entries today',
  '本页的待办': 'To-dos on This Page',
  '最后一行是镜像示例：内容源头在 [[每周复盘]] 的「下一步」——在这里改，源头跟着变。':
    'The last line is a mirror: its source is "Next Steps" on [[Weekly Review]] — edit it here and the source follows.',

  '写作示范': 'Writing Samples',
  '行内的一切都是完整的单元：引用、提及、图片、外链，增删不会伤到旁边的字。':
    'Everything inline is a complete unit: references, mentions, images, and links — adding or removing one never damages the text beside it.',
  '粘贴一个纯网址会自动变成链接：https://github.com/hqweay/qua':
    'Paste a bare URL and it becomes a link automatically: https://github.com/hqweay/qua',
  '从网页复制一段带结构的富文本，粘贴时会按标题、列表、引述落成块，而不是一坨纯文本。':
    'Copy structured rich text from a web page and paste it: headings, lists, and quotes become blocks instead of one blob of text.',
  '一张行内图片：![[写作-示例图.png]] 行高不变，点图放大，⌥ 点看详情。':
    'An inline image: ![[写作-示例图.png]] keeps the line height; click to enlarge, ⌥-click for details.',
  '缺字节的图是「占位」不是错误：![[丢失的截图.png]] 它后面的字照样能编辑。':
    'An image with missing bytes is a "placeholder", not an error: ![[丢失的截图.png]] — the text after it is still editable.',
  '一段带四种格式的句子：**加粗的结论**、*斜体的限定*、==高亮的关键词==、`行内代码`。':
    'A sentence with four formats: **a bold conclusion**, *an italic qualifier*, ==a highlighted keyword==, and `inline code`.',
  '标记顺序不能错：==先高亮== 再 **后加粗**，两个区间都得落在自己那几个字上。':
    'Mark order matters: ==highlight first== then **bold second** — each range must land on exactly its own words.',
  '引述是行容器：抬头只画语气，每一行都是独立的块，能单独引用。':
    'A callout is a row container: the header only shows the tone, and every line is its own block that can be referenced separately.',
  '这一行有自己的 id——行尾写引用，就能跳回这一行本身。':
    'This line has its own id — reference it from another line and you can jump back to this very row.',
  '点抬头换语气：引述／信息／警告／错误／提示／重要／注意。':
    'Click the header to switch tones: quote / info / warning / error / tip / important / note.',
  '变体是值，不是另一个类型：查询可以按「引述类型」把警告筛出来。':
    'The tone is a value, not another type: a query can filter "Callout type = warning".',
  '语气也能自己造：点抬头徽章，菜单末尾「新建类型…」——取名、换图标与颜色。':
    'Tones are yours to invent: click the header badge, and "New type…" at the end of the menu lets you name it, pick an icon, and choose a color.',
  '代码块把语言写在徽章上，点它就能换；59 门有语法，可搜。':
    'A code block shows its language in a badge; click it to switch. 59 languages have real syntax and are searchable.',
  '一段代码': 'A Code Sample',
  '图片块：行是说明、身体是图；行头那颗箭头能把它折起来。':
    'An image block: the row is the caption and the body is the image itself; the arrow on the row head folds it away.',
  '一张 Mermaid 图表：默认只读（点进去才是编辑），改源码失焦后图跟着变。':
    'A Mermaid diagram: read-only by default (click in to edit); edit the source, blur, and the drawing follows.',
  '这一页引用了 [[欢迎使用相]]——那一页右槽的「反链」里，来源就是这一页。':
    'This page references [[Welcome to Qua]] — in that page\'s "Backlinks" panel, this is the source.',
  '一行里混着引用与图片也能继续打字：[[欢迎使用相]] ![[写作-第二张.png]]':
    'You can keep typing in a line that mixes a reference and an image: [[Welcome to Qua]] ![[写作-第二张.png]]',
  '降级样本 · 超长块：': 'Fallback sample · very long block:',
  '降级样本 · 全英文长行（不该溢出容器）：':
    'Fallback sample · long all-English line (should not overflow its container):',
  '标签写在正文之外：这一页打了个标签，归属落在行尾 chip 上，正文一个字没动。':
    'Tags live outside the text: this page has a tag, shown as the chip at the end of the line; the text itself is untouched.',
  '备注是写在字上的批注：下面这句话带了一枚示例备注——选中一段字，从划选气泡里选「备注」就能做到。':
    'A note is a comment on the words: the sentence below carries a sample note — select some text and choose "Note" from the bubble to make one.',
  '写作': 'Writing',
  '第一次见面就能在字上写批注。': 'Right from the start, you can annotate the words themselves.',
  '同一块、两处算作：下面这行笔记同时算作 [[每周复盘]]「下一步」的一员——只多一条归属边，内容没有搬。':
    'One block, two homes: the note below also counts as a member of "Next Steps" on [[Weekly Review]] — just one extra membership edge; the content never moved.',
  '把内容搬去别的库之前：先备份原始字节，再动结构。':
    'Before moving content to another library: back up the raw bytes first, then change the structure.',

  '每周复盘': 'Weekly Review',
  '每周一页：这周做了什么、卡在哪、下周做什么。':
    'One page a week: what I shipped, where I got stuck, what is next.',
  '日记是流水，复盘是挑选：值得继续推进的事，进「下一步」。':
    'A journal is a stream; a review is a selection: anything worth pushing forward goes into "Next Steps".',
  '「下一步」的行头带着状态值（在行头直接改）——这是挂在行头上的属性。':
    '"Next Steps" shows a status value in each row header (edit it right there) — a property attached to the header.',
  '下一步': 'Next Steps',
  '邀请几位朋友试用 beta，收集第一轮反馈。':
    'Invite a few friends to try the beta and gather the first round of feedback.',
  '安装包签名与自动更新。': 'Sign the installer and enable auto-updates.',
  '图库管理：图片多起来之后再想。': 'Asset library management: revisit once the image collection grows.',
  '「候选功能」这一块读成表格：普通容器也能配看法——一块怎么读是它的配置，不是它的类型。':
    '"Backlog" is read as a table: any container can carry views — how a block reads is its configuration, not its type.',
  '「功能地图」这一块读成思维导图：根在中间、子块是分支——换看法不重排内容。':
    'The "Feature map" block reads as a mind map: the root sits in the middle and child blocks become branches — switching the view never reorders content.',
  '功能地图': 'Feature map',
  '思维导图': 'Mind map',
  '写': 'Write',
  '组织': 'Organize',
  '读': 'Read',
  '找': 'Find',
  '块树与行内原子': 'Block tree and inline atoms',
  '备注与颜色': 'Notes and colors',
  '标签与属性': 'Tags and properties',
  '镜像与引用': 'Mirrors and references',
  '七种看法': 'Seven views',
  '搜索与命令面板': 'Search and command palette',
  '候选功能': 'Backlog',
  '导入 Markdown 笔记': 'Import Markdown notes',
  'PDF 批注': 'PDF annotations',
  '在这块下面新建的每一行都会自动打上「功能」标签——左槽「目录 · 自动化」里那条规则就是干这个的。':
    'Every row created under this block is tagged "Feature" automatically — that is what the rule under Directory · Automations does.',
  '候选功能：新行自动带上「功能」': 'Backlog: tag new rows as Feature',
  '把这一页拖进左槽就能开一扇常驻的窗——常去的页面都值得这样放。':
    'Drag this page into the left panel to keep a permanent window — every page you visit often deserves that.',
  '复盘只写「变了什么、为什么」，不抄流水账。':
    'A review only records "what changed and why" — it is not a copy of the daily log.',
  '复盘': 'Review',
  '超长标题的降级：面包屑、左槽、引用选择器三处都要能截断而不破版':
    'Fallback for a very long title: breadcrumbs, the left panel, and the reference picker must all truncate without breaking the layout',
  '无标题页：左槽、面包屑、引用 chip 都要有兜底文案':
    'Untitled page: the left panel, breadcrumbs, and reference chips all need a fallback label',
  '引用一个无标题页：[[ ]]': 'Reference an untitled page: [[ ]]',

  /* ---------------------------------------------- 查询块 / 装配时要拿到 id 的样本 */
  '全部页面': 'All Pages',
  '功能看板': 'Feature Board',
  '功能': 'Feature',
  '看板': 'Board',
  '表格': 'Table',
  '画廊': 'Gallery',
  '日历': 'Calendar',
  '「下一步」的镜像': 'Mirror of "Next Steps"',
  '把内容搬去别的库之前': 'Before moving content to another library',
  '第一次见面': 'Right from the start',
  '就能在字上写批注。': ', you can annotate the words themselves.',
  '示例备注：批注跟着字走——字改了，它还认得自己标的是哪段。':
    'Sample note: the annotation follows the words — edit the text and it still knows what it marked.',

  /* ------------------------------------------------- 「功能」词汇：属性 ＋ 标签 ＋ 实例 */
  '功能状态': 'Feature Status',
  '落地日期': 'Shipped On',
  '探索中': 'Exploring',
  '已落地': 'Shipped',
  '搁置': 'Shelved',
  '参考': 'Reference',
  '命令面板': 'Command Palette',
  '行内图片': 'Inline Images',
  '多库与库根': 'Multiple Libraries and Roots',
  '快速筛选': 'Quick Filter',
  '回收站': 'Trash',
  '备注': 'Notes',
  '查询镜头': 'Query Lenses',
  '多值与附件': 'Multi-value and Attachments',
  '块取名': 'Naming Blocks',
  '视图显示与排序': 'View Display and Sorting',
  '任何块都能配看法': 'Views on Any Block',
  '新子块自动打标签': 'Auto-tag New Children',
  '引述块': 'Callout Blocks',
  '代码块': 'Code Blocks',
  '粘贴 Markdown': 'Paste Markdown',
  '正文折叠': 'Body Folding',
  '块窗口': 'Block Windows',
  '新建页先问名字': 'Name a New Page First',
  '块选区': 'Block Selection',
  '自定义引述类型': 'Custom Callout Types',
  '行下属性栏': 'Manage Row',
  '选项配色': 'Option Colors',
  '定义块折叠': 'Definition Body Folding',
  '图片块': 'Image Blocks',
  '代码块读态': 'Read-Only Code Blocks',
  'Mermaid 图表': 'Mermaid Diagrams',
  '卡片就是这一块': 'Cards Are the Block',
  '画廊封面': 'Gallery Covers',
  '日历时间轴': 'Calendar Time Axis',
  '表格格内编辑': 'In-Cell Editing',
  '格内键盘契约': 'Cell Keyboard Contract',
  '拖拽缝隙落点': 'Drop Slots by Level',
  '选区整组拖动': 'Move Selection As One',
  '资产来源菜单': 'Asset Source Menu',
  '图片粘贴入库': 'Paste Images Into Assets',
  '大文档秒开': 'Large Documents Open Instantly',
  '行内形状语言': 'Inline Shape Language',
  '字段入口三面共用': 'One Field Entry, Three Surfaces',
  '目录四面': 'Four Directory Faces',
  '改指向': 'Retargeting',
  '删除收口': 'One Delete Entry',
  '中英界面': 'Chinese and English UI',
  '新版提示': 'Update Notice',
  '收尾：任务完成，功能落地': 'Wrap up: finish tasks, ship features',
  '推进功能状态：探索 → 已落地': 'Advance Feature Status: Exploring → Shipped',
  '查询批量操作': 'Batch Actions in Query Views',
  '抽屉视图页': 'View Page in the Drawer',
  '搜索书签': 'Saved Searches',
  '目录按名字新建': 'Create From the Directory',
  '目录排序': 'Directory Sorting',
  '归属边右键摘除': 'Right-Click to Remove a Belonging Edge',
  '选项彻底删除': 'Purge Unused Choices',
  '复制为 Markdown': 'Copy as Markdown',
  '搜索命中显示来路': 'Show Where a Hit Came From',
  'AI 配图标': 'AI Picks Icons',
  'AI 整理成步骤': 'AI Tidies into Steps',
  '提案审阅': 'Review Proposals',
  'AI 配方': 'AI Recipes',
  '事件规则调用 AI': 'Event Rules Call AI',
  '自动化设置图标': 'Automation Sets Icons',
  '菜单按对象分组': 'Menus Grouped by Object',
  '原生右键菜单': 'Native Context Menu',
  '搜索换列表淡入': 'Search List Cross-Fades',
  '双击行选整块': 'Double-Click to Select the Row',
  '筛选后日记流补更早': 'Filtered Feed Keeps Filling',
  '多分支自动化': 'Multi-branch Automations',
  '选项循环白名单': 'Cycle Whitelists',
  '手动运行多选': 'Run on Multiple Blocks',
  '结构化粘贴': 'Structured Paste',
  '网址即时成链': 'URLs Become Links',
  '卡片固定列': 'Fixed Card Columns',
  '统一视图面板': 'One View Options Panel',
  '拖拽跨缝隙': 'Drag Across Gaps',
  '引用某一段': 'Reference a Passage',
  'PDF/EPUB 阅读面': 'PDF/EPUB Reader',
  '摘录与出处': 'Excerpts & Sources',
  '机器接口': 'Machine API',
  '目录选择器': 'Directory Pickers',
  '自动化': 'Automation',
  '定时提醒': 'Scheduled Reminders',
  '图库管理': 'Asset Library Management',
  'AI 整理：把选中的块理清': 'AI Tidy: Clean Up the Selected Blocks',
  /* ------------------------------------------- 任务状态词汇：种子里那份定义块与选项 */
  '任务状态': 'Task Status',
  '待办': 'To Do',
  '进行中': 'In Progress',
  '完成': 'Done',
  '放弃': 'Abandoned',
  /* ------------------------- beta.24 之后：行样式 / 文档模式 / 悬浮预览 / 书与标签搬运 */
  '粘一段 Markdown（标题、列表、引述、代码围栏）会直接变成一组块，而不是一坨纯文本；普通 ⌘V 只在整段反复演示语法时才智能导入，⌘⌥V 强制按 Markdown 粘，只想留原文就用「以纯文本粘贴」。':
    'Paste a chunk of Markdown (headings, lists, quotes, code fences) and it becomes a set of blocks instead of one blob of text. Plain ⌘V smart-imports only when the payload repeatedly demonstrates grammar; ⌘⌥V forces Markdown; use "Paste as Plain Text" to keep the literal text.',
  '行样式就在行上：`# ` 变标题、`1. ` 变编号、`- ` 变列表；斜杠菜单里也能把当前行改成段落、编号或标题。':
    'Row style lives on the row: `# ` makes a heading, `1. ` a numbered item, `- ` a list item; the slash menu can also turn the current row into a paragraph, numbered item, or heading.',
  '长文有专门的读法：「写作示范」页尾有一块「文档模式示例」——聚焦它时按可读宽度排，块标悬停才出现，⌘⇧O 在文档与大纲之间切换。':
    'Long-form writing has its own reading mode: near the end of "Writing Samples" there is a "Document Mode Sample" block — while focused it lays out at a readable width and reveals block markers on hover; ⌘⇧O toggles document mode for the focused root.',
  '引用不用先跳：把鼠标停在 [[写作示范]] 上就能预览那一块，点进去才能编辑；按住 Shift，同一块浮面原地换成反链。':
    'A reference no longer needs a jump first: hover [[Writing Samples]] to preview that block, then click in to edit; hold Shift and the same floating surface swaps to its backlinks in place.',
  '图片的右上角有工具条：折身体、加说明、图内文字——只在悬停或聚焦时出现，不遮正文。':
    'An image has a toolbar in its top-right corner: fold the body, add a caption, work with text inside the image — shown only on hover or focus, never covering the body.',
  '书块会自动带上书名：EPUB 读元数据、PDF 用文件名；图片是图、书是文档，右键菜单也按种类分开。':
    'Book blocks get a title automatically: EPUB reads its metadata, PDF falls back to the file name; an image is an image and a book is a document, and their context menus split by kind.',
  'PDF 阅读时框一块区域：可以连图摘出来，也可以只摘识别出的文字；复制的文字保留原始换行。':
    'Marquee a region while reading a PDF: excerpt it with the image, or excerpt only the recognized text; copied text keeps its original line breaks.',
  '标签不只能在正文里：⌘C 复制一枚块标签（可选带上它的值），⌘V 挂到选中的块上；也能直接把标签拖到别的行，原块保留。':
    'Tags are not confined to the text: ⌘C copies a block tag (optionally with its values), ⌘V attaches it to the selected blocks; you can also drag a tag onto another row and the source block stays put.',
  '画廊卡可以关掉标题、封面永远整张不裁——选项在「卡片」段。':
    'Gallery cards can hide their title, and the cover is never cropped — the option lives in the "Cards" section.',
  '刷新不再丢最后几笔：有未落盘内容时页面会等保存完成再刷新。':
    'Refresh no longer loses the last edits: when something is still unsaved, the page waits for the save to finish before reloading.',
  '切页签和开槽的入场只在该出现时播：没有滚动断层就不闪。':
    'Tab and dock entrances play only when they should: no scroll jump, no flash.',
  '菜单点栈外任意处都会关；视图选项悬停即展开，少一次点击。':
    'Menus close on any click outside the stack; view options expand on hover, saving a click.',
  '回收站整卡一档字号，展开就能看子块摘要——清空前先确认自己删的是什么。':
    'Trash cards use one font size and expand to show child summaries — confirm what you are deleting before emptying.',
  '标签胶囊也能拖：把这行行尾的「写作」拖到别的行上，那一行就有了归属——原块保留，一步撤销。':
    'Tag chips can be dragged too: drop the "Writing" chip at the end of this row onto another row and that row gains the tag — the source block stays, one undo reverts it.',
  /* ------------------------- 文档模式示例页 */
  '文档模式示例': 'Document Mode Sample',
  '这一块在聚焦时按文档模式排版：正文是段落，标题分节，列表仍有标记。':
    'This block lays out as a document while focused: body text is paragraphs, headings divide sections, and lists keep their markers.',
  '第一节：标题仍可折':
    'Section one: headings still fold',
  '块标在文档模式里悬停才出现；正文按可读宽度排，不会被大纲的缩进挤窄。':
    'In document mode block markers appear on hover; the body lays out at a readable width instead of being squeezed by outline indentation.',
  '列表还是列表：': 'Lists are still lists:',
  '项目符号保留自己的圆点': 'Bulleted items keep their dots',
  '编号列表按层级现算': 'Numbered lists derive their numbers from the hierarchy',
  '第二节：切换不改数据':
    'Section two: switching changes no data',
  '⌘⇧O 只在文档与大纲之间切换呈现；这一块的 `_style` 与子块一个字节都不动。':
    '⌘⇧O only switches presentation between document and outline; the `_style` of this block and its children does not change by a single byte.',
  '把鼠标停在这条引用 [[每周复盘]] 上，先看一眼再决定去不去。':
    'Hover this reference to [[Weekly Review]] and decide whether to go before jumping.',
  '任何块聚焦成单根都能这样读；页只是最常见的那一个。':
    'Any block can be read this way when it is focused as a single root; a page is just the most common one.',
  /* ------------------------- 新功能介绍清单 */
  '默认粘贴智能导入 Markdown': 'Smart Markdown Paste',
  '行样式：段落/编号/标题': 'Row Styles: Paragraph / Numbered / Heading',
  '文档模式': 'Document Mode',
  '块链接悬浮预览': 'Block Link Hover Preview',
  'Shift 预览反链': 'Shift for Backlinks',
  '图片悬浮工具条': 'Image Hover Toolbar',
  '书块自动书名': 'Automatic Book Titles',
  'PDF 框选文字摘录': 'PDF Region Text Excerpts',
  '画廊标题开关': 'Gallery Title Toggle',
  '标签复制粘贴拖拽': 'Copy / Paste / Drag Tags',
  '刷新等待落盘': 'Refresh Waits for Saves',
  '外链说明文字': 'Link Descriptions',
}

/**
 * 英文的「超长块」样本：与 build.ts 的 longParagraph() 同用途，给排版 / 虚拟化量长度。
 * 中文默认仍用 longParagraph()，两种语言各自测自己的长行。
 */
export const SEED_EN_LONG_PARAGRAPH =
  'A block-based document model looks, at first glance, like nothing more than cutting a paragraph into pieces — but the real cost lives at the **boundaries**: every keystroke, deletion, paste, or cross-block replacement has to decide again which piece is which, and the tiniest ambiguity about an insertion that lands exactly between two pieces will, after a few edits, leave you with bold text that swallows one word too many or a reference box wrapped around something unrelated. We settled on one rule: **formatting follows the text, and atoms are their own piece**, each with an unambiguous position in the sequence, so inserting in the middle of a format and inserting against its edge stay different, explicitly distinguished facts. Structural changes are harder still: splitting a block moves the right half into a new block, merging appends one block’s content to the previous one, and copying a subtree must give every atom a fresh id. Finally there is the question of who owns the selection: a DOM Range only describes the two endpoints currently mounted in the viewport, so a selection spanning an unmounted block cannot be expressed there; the selection therefore lives in the model, as a block id plus an offset, and the DOM is only one projection of it. That makes cross-block selection, selection inside collapsed blocks, and selection outside the viewport all expressible — at the price of projecting the model selection back onto the DOM on every render. Shapes like this look redundant right up to the moment they save you, and they are the parts most likely to be deleted by a later reader who never saw the failure they prevent.'
