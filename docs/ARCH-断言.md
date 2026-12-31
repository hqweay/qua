# ARCH-断言 · 工程底座自己的账

> 本仓有 **91** 条在跑的硬断言（覆盖禁裸中文、层级依赖、token 化、换肤不改 DOM 形状、机器面白名单、
> 以及「视图配置只有一条写路径」这类拥有者模型的约束）。这份文档只回答三个问题：
> **哪几条真的在跑**、**哪几条只能靠约定＋为什么**、**哪几条等内核**。
>
> 一条命令：`pnpm gate`。单跑静态那一层：`pnpm arch:check`（`scripts/arch-check.mjs`）。
> 本文所有「命中数」都是那次运行会打印出来的东西 —— 数字对不上就是文档过期了，以脚本输出为准。
>
> 想先看全貌：[架构与数据结构](https://qua.leay.net/arch.html) —— 一张图的分层、块字段、
> 写/读路径。它从 [`public/arch.html`](../public/arch.html) 发布，抬头上的版本号与门禁基线由
> `scripts/fill-arch-diagram.mjs` 在部署时现算（`{{占位符}}` 是源，不是成品）。

---

## 0. 门禁入口

```bash
pnpm gate         # 类型 + 单测 + 构建 + 静态断言 + 浏览器冒烟 + 布局断言 + 真 Electron 冒烟（条数以本次输出为准）
pnpm gate:queued  # 同 gate，但文件锁串行＋在隔离 worktree 里构建已提交的 HEAD（多人/多任务共用一台机器）
pnpm gate:fast    # 按这次改动的路径只跑碰得到的那几支（日常小改动用；不是收工门禁）
pnpm gate:bundle  # gate + 4 条打包产物冒烟（要 .app，慢，所以单列）
pnpm arch:check   # 只跑静态那一层（秒级）
```

`gate` 是**编排**出来的（`scripts/gate.mjs`），不是一条 `&&` 链 —— 按产物依赖分三段、段内并发：

```
① 静态与单测（并发）
    pnpm typecheck          # tsc（renderer + electron，两套 tsconfig）
    pnpm arch:check         # ← 本文的主角
    pnpm test:core          # tests/*.test.ts
② 构建（并发）
    pnpm build:test         # tsc + vite build（带测试面 → dist/）
    pnpm build:electron     # esbuild（electron/*.ts → dist-electron/*.cjs）
③ 冒烟（并发）
    # 浏览器冒烟（check:smoke／check:dock）暂不维护，gate 默认跳过；脚本保留可手动点射
    pnpm check:electron     # 真 Electron（跑 dist/ + dist-electron/）
```

切片数取 `min(4, 核数/2)`（③ 里还有 dock 与 electron 要抢核）；`--shards=N` 可覆盖。

两个**必须写下来的坑**：

1. **`check:electron` 测的是 `dist-electron/` 里的旧产物**（package.json 的 `main` 指向它）。
   所以 gate 里 **`build:electron` 必须在 `check:electron` 之前**；单独跑 `pnpm check:electron`
   前先 `pnpm build:electron`，否则你验的是上一次改动的壳（本轮就是这么踩到的：改了菜单文案，
   不重建 `main.cjs` 的话 E3 会拿旧菜单过）。
2. **`check:bundle` 测的是 `release/` 里的 `.app`**（`pnpm build:mac` 的产物），不是 `dist/`。
   它不跟着 gate 跑；`gate:bundle` 也不会自动重打包 `.app` —— 要验证新代码，先 `pnpm build:mac`。

---

## 0.5 架构背景（从 README 回流的工程说明）

### 三张表落在哪

| 表 | 文件 | 说明 |
|---|---|---|
| **命令表** | `src/core/commands/decls.ts` `COMMANDS` | 纯语义：`name/title/args/capability/undoable/version`。**没有 key、没有 context、没有 host** |
| **绑定表** | `src/core/infra/bindings.ts` `BINDINGS` | `{command, kind: keymap\|menu\|slash\|selection, key?, when?, args?, group?, order?, layer}`，一个机制四处复用（键位／块菜单／斜杠／划选气泡）；命令面板枚举命令表本身 |
| **上下文键** | `src/view/editor/editor.ts` `ctxKeys()` ＋ `src/main.ts` `uiCtx()` | 开放键空间；`composing` 也是一个键（不是一个 if） |

- `resolveKey()`：**从下往上求值，第一条 `key` ＋ `when` 都匹配的胜出**；层次序 `user > plugin > core`。
- `resolveBindings(kind, ctx, {prefix, query})`：块菜单／斜杠／划选气泡共用一个渲染器（`src/ui/overlay/layers.ts`）；键位由 `resolveKey()` 求值，命令面板枚举命令表本身。
- 命令面板列的是**命令表的全部命令**（`COMMANDS` 的 335 条字面声明＋16 条 `core.api/*` 契约投影，共 351 条，其中大部分没有任何键位）——这就是键盘可达性的兜底。

### 核心模块的来源（**不许退化的部分**）

`src/core/` 复用自一个独立的输入面原型（按职责分片，口径不变） ＋ 三处扩展，**没有改动任何一条已验证口径**：

复用：`uuidv7Hex` / `diffText` 前缀后缀 diff / `locate` / `flatten` / `splitBlockBefore` /
`mergeIntoPrev` / `replaceBlockRange` / `normSel` / `blockIdsOf` / `fromBlockSet` / `selToTextRanges` /
`UndoStack`（1200ms 合并窗口）/ `CommandLog`。

**行内内容**换过一次形（这一步不再复用原型的锚点机制）：正文＝**一串 run**（文本段带格式，
引用／外链／图片是不可分的一枚），可引用区间（`annos`）只在真被引用时才物化、住在块上。
于是「原子在字符串里占一格」的占位符、逐端粘性映射（`mapOffset`／`mapMarks`／`mapAtoms`）
与「锚点带 blockId 的库级扁平数组」**全部退场**——它们的活由序列语义与块上归属接管。
`arch-check` `[25]` 钉住这套旧零件不复活。

原型扩展（**加字段不改口径**）：

1. 格式（bold / italic / highlight / code）是 **text run 上的属性**：一段字自己带格式，
   打字时新字继承邻位格式是序列的自然结果，不需要任何映射；
2. 行内原子（引用／外链／图片）是 **序列里不可分的一枚**，`to` 指向**实体 id**、带名字快照，
   解析不到就是 `dangling`（不静默错指）。删掉它一定是显式动作——不会「删字顺手吃掉」；
3. 结构操作：缩进/取消缩进/兄弟交换/拖拽挂载（带循环守卫）/复制子树（全部发新 id）/折叠/待办。

**视图层**（`src/view/editor/editor.ts`）沿用同一套输入面原型的形状：单一 `contenteditable` 容器 ＋ **扁平块级 DOM ＋ `data-depth` ＋ padding 缩进**
（DOM 层级会与窗口化虚拟化打架），组合期不重渲染该块、`compositionend` 后补渲染。
本层**一个键位都不处理**：document 上只有一个 dispatcher，它做的是
`resolveKey(事件, 上下文键)` → `registry.invoke(命令, 参数, 'keymap')`。

---

## 1. 断言总表（17 条基础 ＋ 15 条额外）

图例：**跑**＝每次 gate 真跑的断言（静态或真浏览器/真 Electron）；**约定**＝只能靠约定/评审；
**内核**＝等内核，本轮明确不查（理由见 §4）。

| # | 断言 | 落地 | 状态 |
|---|---|---|---|
| 1 | 不得绕过 `DbClient`；不得写 SQL | 无对象可查 | **内核** |
| 2 | 主进程不得 import 数据层 | `arch-check` `[2+]` | **跑** |
| 3 | 命令 decl 不得含 `context`／`host`／`key` | `arch-check` `[15]`（顺带查 `title` 必须走 `t()`） | **跑** |
| 4 | 同名命令不可二次注册 | `arch-check` `[4+]` | **跑** |
| 5 | 授权/审计不入 KB 表；绑定入 KB | 无表结构可查 | **内核** |
| 6 | ID 同型（32-hex UUIDv7） | 静态只能证明函数在 | **内核**（单测口径） |
| 7 | 三寄存器存在、无单一 `hlc` 列 | 无 migration 可查 | **内核** |
| 8 | ~~写事务必产 op-log 批~~ | 已退场（DB v30 删 `op_log`；由 `tests/op-log-timing.test.ts` 守「不许长回来」） | **退场** |
| 9 | 机器面白名单收在命名空间：`expose.http` 只有 `core.api/*` 能带（且其清单齐全） | `arch-check` `[9]`（双向对账；反证两向都红过） | **跑** |
| 10 | 派生索引可全量重建且与增量逐字节一致 | 那本质是集成测试 | **内核** |
| 11 | 不得有裸中文字符串（i18n） | `arch-check` `[11]` | **跑** |
| 12 | 不得有颜色/间距字面量（token 之外） | `arch-check` `[12]`（硬）＋ `[12b]`（欠账，不拦门） | **跑（部分）** |
| 13 | 层级依赖方向（`core←view←ui←host`；`view` 禁 React） | `arch-check` `[13]` | **跑** |
| 14 | 原生模块白名单（只 `better-sqlite3`） | `arch-check` `[14]` | **跑** |
| 15 | `userData` 不含非 ASCII 且以 `net.leay.qua` 结尾 | `checks/electron-smoke.mjs` E1＋`checks/bundle-smoke.mjs` B2 | **跑**（不在 arch-check：要真起 Electron） |
| 16 | 换外观不得改 DOM 类名/形状（亮/暗 `data-depth` 一致） | `arch-check` `[16]`（静态确认断言还在）＋ smoke T11 真跑 | **跑** |
| 17 | 组件不得直改 KB 状态（只经命令） | `arch-check` `[17]` | **跑（只能查一半，见下）** |

额外的断言（不在 17 条基础清单里，但都是真在跑的硬约束）：

| # | 断言 | 落地 | 状态 |
|---|---|---|---|
| `[key]` | `localStorage` 键名固定 `qua.workspace`（换键＝静默丢数据） | `arch-check` `[key]` | **跑** |
| `[3+]` | 主题档位只用 CSS 变量＋`color-scheme` 双轨、不做 JS 切类、首屏有兜底（内置预设与插件注册项有 `data-theme-preset`，插件只注入独立样式表/Worker） | `arch-check` `[3+]`＋ smoke T11 / T553 | **跑** |
| `[18]` | **命令 handler 不得碰 DOM**（`document`／`window`） | `arch-check` `[18]`（反证过：把违规行放回去会红） | **跑** |
| `[19]` | 组件不得直接引用基础色 `--c-*`（只能用语义槽 `--ui-*`） | `arch-check` `[19]` | **跑** |
| `[20]` | 持久化收口：`localStorage` 只出现在一个适配器文件里；上层不再 import 同步 save/load | `arch-check` `[20]` | **跑** |
| `[21]` | 列表判定只走 `hasList`（禁读单值 `.role` 与裸 `.roles`） | `arch-check` `[21]`（反证过：放一行 `b.role === 'page'` 会红；裸读 `.roles` 在换载体后会静默恒假，同样拦） | **跑** |
| `[22]` | **块树遍历只有一个入口**（禁自写递归走 `children`） | `arch-check` `[22]`（反证过：放两种自写递归的写法都会红）＋ `tests/traversal.test.ts` | **跑** |
| `[23]` | app／ui 不得 import 块存储（数据只经注入的依赖面与读门面） | `arch-check` `[23]` | **跑** |
| `[24]` | app／ui 的依赖接口不得注入「整片森林」 | `arch-check` `[24]` | **跑** |
| `[25]` | **行内内容只有 run 序列一套**（禁旧形状的零件复活；含 `ImageRun` / `thumbUri` / `t:'image'`） | `arch-check` `[25]`（反证过：把 `mapAtoms` 放回去会红） | **跑** |
| `[26]` | **资产库只有一个产地**：`indexedDB` 只在适配器里；`URL.createObjectURL` 只在唯一文件里 | `arch-check` `[26]` | **跑** |
| `[27]` | **块只有四个内容槽**：`Block` 不得长出 `parent`／`left`／`text` 这类的第二份真相 | `arch-check` `[27]`（反证过：加一个 `parent?: string` 会红） | **跑** |
| `[28]` | **层叠层级只能走 `--ui-z-*`**（裸 `z-index: <数字>` 只能表达「比谁大」，表达不了「这一层是什么」；猜错的表现是静默被盖住） | `arch-check` `[28]` | **跑** |
| `[29]` | **原语的几何不许在组件里再写一份**（改形状只改 `styles/primitives.css`；判「整组声明逐字相同」） | `arch-check` `[29]` | **跑** |
| `[30]` | **被引用的 `var(--…)` 必须有定义**（悬空引用＝声明静默失效：不报错、不红、单测与类型都拦不住，只有把那行悬停上去的人眼能发现） | `arch-check` `[30]`（落地当天就抓到 5 处内联样式的悬空引用） | **跑** |
| `[32]` | **拥有者模型的旧形状不得复活**：`_queryResult`／`journalMountsId`／`user:<index>`／`spec.todo` 零命中 | `arch-check` `[32]`（AST：字符串与标识符；注释不算命中，讲「为什么删掉」的记录留得住） | **跑** |
| `[33]` | **视图配置的写路径唯一**：`_views`／`_activeView`／`_defaultFilter`／`_mounts` 只许 `core/view-owner.ts`／`core/mount.ts`／`app/wiring/owners.ts` 碰 | `arch-check` `[33]` | **跑** |
| `[34]` | **源 × kind 的兼容表只有一份**（`STORED_KINDS_BY_SOURCE`） | `arch-check` `[34]` | **跑** |
| `[35]` | **页的「字段声明」入口不存在**（能写没人读的值不许留着） | `arch-check` `[35]`（配 smoke T125 的界面一侧） | **跑** |
| `[36]` | **系统键登记表唯一**：`SystemPropId` 联合与 `SYSTEM_PROP_CHECKS` 判据表一一对应（24 键双向比对；`typeof X` 经 core 全域常量表解析） | `arch-check` `[36]`（漏登记的键在收端等于不设防，掉进 `BlockProperty` 行还能跑） | **跑** |
| `[37]` | **搜索面的预览只有一台编辑器**：搜索浮层预览与详情不各自挂一台可编辑实例 | `arch-check` `[37]` | **跑** |
| `[38]` | **图标引用对账**：引用的图标名在目录里存在、生成脚本不残留 `<svg>` 外壳 | `arch-check` `[38]` | **跑** |
| `[39]` | **内容写入只许走 `writeBlockContent`**（`anno.range` 的唯一维护点） | `arch-check` `[39]`（AST 找 `.content = …`，豁免重放／回滚／落盘编码三类恒等式） | **跑** |
| `[40]` | **命令调用的参数键与声明表对账**：调用的键 ⊆ `decls.ts` 的 `args` 键，声明的 `required` ⊆ 调用的键（`...spread` 跳过必需键那半） | `arch-check` `[40]`（AST：转发器 `invoke`／`run`／`propWrite` 的 `core.*` 字面量调用；动态载荷归 `Registry.invoke` 的运行时闸） | **跑** |
| `[41]` | **卡片落点的 `dropEffect` 必须被载荷的 `effectAllowed` 允许**（失配时真拖不 drop，合成事件照样绿） | `arch-check` `[41]`（反证过：把 tab 落点改回 `effect:'copy'` 会红；`copyMove` 等价写法照样过） | **跑** |
| `[42]` | **指针→行映射只走 `row-hit`**（事件层与块选区不再各自扫 `.blk[data-block-id]`） | `arch-check` `[42]` | **跑** |
| `[43]` | **TS 里的层级也走 `--ui-z-*`**（`[28]` 只扫 CSS；`style.zIndex = String(1000 + n)` 这类逃逸会静默盖住菜单／确认框／提示条） | `arch-check` `[43]`（AST：`zIndex` 赋值、`setProperty('z-index', …)`、字符串里的 `z-index: <数字>`；读 token 再叠位次的写法不命中。反证过：把浮面栈改回 `1000 + n` 会红） | **跑** |
| `[44]` | **断言自身要能失败**：`hits` 不许是字面量（永不红＝空转）、`method`／`scope`／`whitelist` 必填、`scope` 要报集合人数（扫描面坏了才看得出来） | `arch-check` `[44]`（AST 扫自己：每条 `add({...})`。落地当天抓到 10 条 `scope` 不报人数、1 条缺 `whitelist`。反证两向：`hits: 0` 与删 `whitelist` 都红；`hits` 走中间变量、`scope` 用带数字的拼接都仍绿） | **跑** |
| `[46]` | **原生 `<select>` 只许从 `pick-one.ts` 出生**：封闭词表走 pickOne、开放目录走 dir-pick 的按钮＋菜单；消费方不许绕过原语手写 select | `arch-check` `[46]`（AST：`document.createElement('select')` 只许在 `src/ui/chrome/pick-one.ts`。反证两向：临时文件写裸 select 会红并报行号，删掉即绿；全仓走原语的写法绿） | **跑** |
| `[45]` | **阅读引擎的包只许从 `src/view/reader/` 出生**：pdf.js 与 foliate 各带一份文档生命周期，第二个 import 点不报错，只会多开一份文档／worker | `arch-check` `[45]`（AST：静态 import 与 `import()`；`pdfjs-dist`／`foliate-js` 两个包。反证两向：临时文件写 `import { EPUB } from 'foliate-js/epub.js'` 会红并报行号；放进适配器目录的等价写法仍绿） | **跑** |

| `[47]` | **资产能力判定只有一个家**：`image/*` 前缀与书 mime 只许住在 `core/infra/assets.ts`（`isImageMime`／`bookKindOf`／`isBookMime`）；书卡、块标、阅读面、查询都读同一份 | `arch-check` `[47]`（AST：书 mime 字面量与 `.startsWith('image/')`；豁免判定家与 fixtures 数据。反证两向：临时文件写 3 处违规会红并报行号；换成 `isBookMime(m)`／`isImageMime(m)` 即绿） | **跑** |
| `[48]` | **圆角只能走 `--ui-radius-*`**（裸像素圆角改档不跟、读成另一副面孔） | `arch-check` `[48]`（CSS 逐项判；`0`／`50%`／`inherit` 放行，`!important` 是修饰先剥。反证两向已跑） | **跑** |
| `[49]` | **反链 readiness 只有一份**：`ui/block-refs` 下只有 `refs-ready.ts` 可以声明或直读那道闸 | `arch-check` `[49]`（消费面只收 `RefsReadyOwner`；反证两向已跑） | **跑** |
| `[50]` | **源码不许躺字面控制字符**：转义只能写成转义序列（制表/回车/换行除外） | `arch-check` `[50]`（逐行按码点扫；真控制字节进源码是静默三连：diff 不可读、grep 失明、编译仍可能过） | **跑** |
| `[51]` | **Markdown 行末空格保真只许模板一处开启**（粘贴与导入走规范） | `arch-check` `[51]`（反证两向已跑） | **跑** |
| `[52]` | **storage 串行队列只有一份实现**（`let tail: Promise` 只在 `queue.ts`） | `arch-check` `[52]`（反证两向已跑） | **跑** |
| `[53]` | **click 认领只有一份实现**（`at: performance.now()` 只在 `click-claim.ts`） | `arch-check` `[53]`（反证两向已跑） | **跑** |
| `[54]` | **共用判据只有一份实现**（`sameValue`／URL 判据只在 `same-value.ts`／`url.ts`） | `arch-check` `[54]`（反证两向已跑） | **跑** |
| `[55]` | **electron 只有明确壳模块可依赖 Electron**（11 个壳模块登记） | `arch-check` `[55]`（反证两向已跑） | **跑** |
| `[56]` | **宿主/网关/HTTP 核心实现只有一份定义** | `arch-check` `[56]`（反证两向已跑） | **跑** |
| `[57]` | **写库出口必须按 op 形状决定重画范围**（`txRun` 所在函数须调 `structuralOf`） | `arch-check` `[57]`（反证两向已跑） | **跑** |
| `[58]` | **拖行只有一套：落点按「一整屏」算**（镜像与正文共用落点） | `arch-check` `[58]`（反证两向已跑） | **跑** |
| `[59]` | **逐帧动画按真实时间走**（不截长帧，弹簧步进走 `FrameClock`） | `arch-check` `[59]`（反证两向已跑） | **跑** |
| `[60]` | **资料库的位置表只走 `core/library` 的改法**（禁大纲目录改法碰位置表） | `arch-check` `[60]`（反证两向已跑） | **跑** |
| `[61]` | **不许大范围 `:has()`**（外层容器或往兄弟里找） | `arch-check` `[61]`（反证两向已跑） | **跑** |
| `[62]` | **编辑器的视口只问 `ed.port`**（不直接量 `blankArea`） | `arch-check` `[62]`（反证两向已跑） | **跑** |
| `[63]` | **提示要有收场**（常驻提示有盖法；一次性开关有复位） | `arch-check` `[63]`（反证两向已跑） | **跑** |
| `[64]` | **复习数据只有一个写入口，排期算法只有一处引用** | `arch-check` `[64]`（反证两向已跑） | **跑** |
| `[65]` | **盖满全屏的浮层：统一进场、默认退场、不参与拖窗** | `arch-check` `[65]`（反证已跑） | **跑** |
| `[66]` | **焦点框一种颜色、一个距离**（窄条走登记变量内画） | `arch-check` `[66]`（反证两向已跑）＋ `checks/probe-focus-ring.mjs` | **跑** |
| `[68]` | **反链与查询结果不画逐行复选框，批量点选只走 `bindRowPick`** | `arch-check` `[68]`（反证两向已跑） | **跑** |
| `[69]` | **看得见结果的条件编辑改了就生效**（三处写条件须 `live: true`；自动化除外） | `arch-check` `[69]`（反证两向已跑） | **跑** |
| `[70]` | **结果抬头的刷新不数结果、不扫字段**（亮灭与提示只读已有配置） | `arch-check` `[70]`（反证已跑） | **跑** |
| `[71]` | **设置面板开着时，画面一重画它就跟着重画**（`repaintPanels()`） | `arch-check` `[71]`（反证已跑） | **跑** |
| `[72]` | **拖拽与侧槽的动效各只有一份**（`follow.ts` 弹簧、`withDockMotion`） | `arch-check` `[72]` | **跑** |
| `[73]` | **顶栏入口按钮的角标不伸出按钮** | `arch-check` `[73]` | **跑** |
| `[74]` | **窗口外框推不动，右槽换面孔不和滑动叠在一起**（`clip` 替代滚动） | `arch-check` `[74]`（反证已跑） | **跑** |
| `[75]` | **一行里播位移动画，别的行不许跟着变色**（动画行抬到最后画） | `arch-check` `[75]`（反证已跑） | **跑** |
| `[77]` | **换页动效只有一个出口**（真换屏才走 `settleIn()`） | `arch-check` `[77]`（反证已跑） | **跑** |
| `[78]` | **引述的行不画自己的底，分屏的格子不重复铺纸** | `arch-check` `[78]` | **跑** |
| `[79]` | **点「筛选」只展开条件，不弹窗、不抢焦点** | `arch-check` `[79]` | **跑** |
| `[80]` | **底部各栏的规则只从 `derivedBaseOf`／`derivedQuerySpecOf` 取** | `arch-check` `[80]` | **跑** |
| `[81]` | **栏名后面不写条数，分组排序面板只管分组和排序** | `arch-check` `[81]` | **跑** |
| `[82]` | **换排序时旧结果与量过的行高都留着**（`RowWindow.swap`／`retainHeights`） | `arch-check` `[82]` | **跑** |
| `[83]` | **悬浮块预览统一控制器与目标入口**（一种预览控制器、两种阅读浮面共用浮面壳，七类显示入口都带真实目标标识） | `arch-check` `[83]`（反证已跑） | **跑** |
| `[84]` | **查询结果只当文字画，不拼 HTML**（SQL 结果渲染文件不许碰 `innerHTML` 一族） | `arch-check` `[84]`（反证已跑） | **跑** |
| `[85]` | **视图宿主里每种身体都登记在一张拆卸表里，拆卸只走 `dropBodies`** | `arch-check` `[85]`（反证已跑） | **跑** |
| `[86]` | **图表只有一条路**：引擎按需加载、配置先过 `chartOptionOf`、浮窗不拼 HTML、入场动画不被截掉 | `arch-check` `[86]`（反证已跑） | **跑** |
| `[87]` | **让 AI 写代码时，笔记内容与查询结果不进提示词**（`core/ai/*-writer.ts` 不引 model／kb／storage／search、不读查询回复的行列） | `arch-check` `[87]`（反证已跑） | **跑** |
| `[88]` | **HTML 块走 iframe 文档框、自定义协议与显式信任提示，不再使用 `<webview>`** | `arch-check` `[88]`（反证已跑）＋ `checks/probe-widget-electron.mjs` | **跑** |
| `[89]` | **行表只有 `blockEl` 一个读入口**（未登记时按本编辑岛判据回退；另写只读行表的查找会让跨视图更新静默跳过） | `arch-check` `[89]`（反证两向已跑）＋ `checks/probe-dock-focus.mjs` | **跑** |
| `[90]` | **显示名传播只做原地补丁**（禁重建行/身体宿主；整行重建会把 iframe 搬家并重载） | `arch-check` `[90]`（反证两向已跑）＋ `checks/probe-dock-focus.mjs` | **跑** |
| `[91]` | **源码中的命令字面量必须是命令表里注册的命令**（含 AI 提示词、能力表单、契约描述、错误文案；命令表是唯一真相） | `arch-check` `[91]`（反证两向已跑）＋ `tests/widget.test.ts` | **跑** |
| `[92]` | **网页/请求地址只用通用 http(s) 判据**（禁止严格端点判据；覆盖 HTML 块、媒体输入、链接粘贴/Markdown、外链打开、标题/图标抓取、更新包） | `arch-check` `[92]`（反证两向已跑）＋ `checks/probe-widget-electron.mjs` | **跑** |
| `[93]` | **提示词与错误文案里点名的 `window.qua` 方法必须在 `WIDGET_API_METHODS` 里**（API 名与运行时一致） | `arch-check` `[93]`（反证两向已跑）＋ `tests/widget.test.ts` | **跑** |
| `[94]` | **隔离页面提示词与基础样式里的 `--ui-*` 变量必须在 `PANEL_TOKENS` 里**（宿主真注入，页面里才有值） | `arch-check` `[94]`（反证两向已跑）＋ `tests/plugin-template.test.ts` | **跑** |
| `[95]` | **菜单、面板与内容跟随页面缩放；仅窗口 chrome 反向补偿**（顶栏／路径栏／快捷录入窗抬头） | `arch-check` `[95]`、Electron E18e/f/h | **跑** |
| `[96]` | **批量判定收敛到 `matchIds`**（循环／批量回调里禁逐块 `matchesSpec`，一次建环境） | `arch-check` `[96]`（反证两向已跑） | **跑** |
| `[97]` | **查询门面走 `QuerySession`，不绕过会话直调 `queryByIndex*`**（跨页复用环境与 matcher） | `arch-check` `[97]`（反证两向已跑） | **跑** |
| `[98]` | **查询执行收敛**（共享 `QueryPaginator`、严格批量判定、流动分页与排序 run 合并，无死分页或静默回退） | `arch-check` `[98]`（反证两向已跑）＋ `scripts/perf-query-paging.mjs` | **跑** |

**当前基线**：`pnpm arch:check` 硬断言 **91/91 过**（`[12b]` 是如实记账、不拦门的欠账；
另有 4 条「等内核」，见 §4）。

---

## 2. 每条「真在跑」的具体口径

`scripts/arch-check.mjs` 的输出格式是固定的：**检查方式／扫描范围／白名单／命中数**。
下面把每条的白名单**为什么**写清 —— 白名单是这套东西里最容易被滥用的地方。

### `[11]` 禁裸中文字面量

- **检查方式**：TypeScript 自带 parser 建 AST，遍历 `StringLiteral` / 模板片段（`TemplateHead/Middle/Tail`）。
  注释根本不在 AST 里 ⇒ 「注释里的中文保留不动」是结构性成立的，不是靠正则躲。
  `index.html` 与 CSS 去注释后逐行扫。
- **扫描范围**：`src/**/*.ts`、`src/**/*.css`、`electron/**/*.ts`、`index.html`。
- **白名单与理由**：
  - `src/core/infra/msg.ts` —— 字典本身；`src/core/infra/seed.ts` —— 假数据（笔记正文不是 UI 文案）；
  - **`console.*` 的实参**（本仓 7 处）—— 开发者日志，不是用户可见文案；把它们塞进 i18n 字典
    会让字典变成杂物间。判定是按 AST 找 `console.log/warn/...` 的实参位置，不是行级猜测。
  - `checks/**`、`scripts/**` —— 测试与脚本，本来就不该被「用户文案」的纪律约束（也不在扫描范围）。
  - **`index.html` 里已经没有中文**：静态 attribute / 文案全部空壳化，启动时由 `paintStaticCopy()`
    从字典灌进去。这样首屏之前没有中文可漏，也没必要给 HTML 开白名单。
- **本轮唯一的非逐字改动**：`electron/main.ts` 的兜底显示原因 `'2s 兜底'` → `'2s-fallback'`。
  它只进 `console.warn`，是开发者日志标签；其余 **329 个**中文片段**逐字保留**（HEAD 共 330 个，
  有一次性核对脚本，见 §6）。

### `[13]` 层级依赖方向

- **检查方式**：AST 遍历 `import` / `export … from`，按**显式映射表**判层；相对路径按目标文件判，
  目标层序高于来源层序＝违规。`view` 层里出现 `react` / `react-dom`＝违规。
- **为什么是映射表**：四层是**目录**（`core/ view/ ui/ host/`），本仓现在是平铺文件
  （`src/core/**`、`src/view/**`、`src/ui/**`、`src/main.ts`、`electron/*`）。
  目录没落地的阶段，**映射表就是那条约定**；将来拆目录时，这张表删掉、换成按目录判。
  `src/main.ts` 单列为 `app`（renderer 装配入口，四层里没有它）。
- **白名单：类型导入**（`import type`）。本仓只有一条：`src/core/infra/ports.ts` → `src/view/editor/editor.ts` 的
  `BlockEditor` 类型（`App.ed` 要它）。`import type` 在编译期就被擦掉，运行时零耦合；
  要连它也禁，得把 `App` 门面从 `ports.ts` 挪出去 —— 那是另一件事（记在 §5 第 1 条旁边）。
- **现状**：`view` 里没有 React（一条都没有），`core` 没有反向 import（除上面那条类型边），
  `host` 只 import 了 `src/msg`（纯字典）。

### `[14]` 原生模块白名单

- **检查方式**：①`package.json` 的 **dependencies**（生产依赖）逐个探 `binding.gyp` / `gypfile` /
  目录下 `*.node`；②源码里 import 的裸模块同上。
- **为什么只查 dependencies**：`devDependencies` 里的 esbuild / electron 本身就是原生二进制，
  它们是**工具链与壳**，不是「应用跑起来要加载的原生模块」；把它们算进来只会逼人写一堆例外。
- **白名单**：`better-sqlite3`（还没接）；`electron` 是壳本体（E1 的 `require('electron')` 都靠它）。
- **现状**：生产依赖 0 个 ⇒ **命中 0**，符合「现在应为 0」。

### `[15]` 命令 decl 不得含 `context`／`host`／`key`；`title` 必须走 `t()`

- **检查方式**：AST 定位 `src/core/commands/decls.ts` 的 `COMMANDS` 数组，逐条 `ObjectLiteral` 查属性名；
  `title` 必须是 `t(...)` 调用。
- **为什么把 `title` 也加进来**：命令表的 `title` 是命令的三个收敛点之一（命令表只存语义、不存 UI 文案）。
  只禁三个字段的话，`title: '拆分块'` 还是能混过去 —— 所以顺手把收敛点也钉了。
- 属性名精确匹配 ⇒ `keywords:` 里的 `key` 不会误伤。

### `[9]` `expose.http` 只有 `core.api/*` 能带（且清单齐全）

- **检查方式**：AST 扫 `COMMANDS`／`DEV_COMMANDS` 每条 decl 的 `expose` 对象，双向对账——非 `core.api/*` 带 `http` 键红，`core.api/*` 缺 `http` 键也红；`scope` 报命令总数与带 `expose.http` 的条数（扫描面坏了看得见）。
- **为什么收在命名空间**：HTTP 面是传输层判白名单最便宜的地方——名字前缀即准入，不需要第二张名单（第二张名单必然与声明漂移）。渲染层 dispatcher 再核声明一遍，两处都过才放行。
- **白名单为空**：旧四条已撤（依赖光标的 `insert-page-ref`／`insert-link`、破坏性的 `purge-choice`、只供内部的 `create-choice-and-set`）——新命令要进机器面就起 `core.api` 名并写全参数契约。
- **反证两向**（2026-12-09 激活当天实测）：给 `insert-page-ref` 临时挂 `expose.http` ⇒ 红并报行号；摘掉 `core.api/find-blocks` 的 `expose.http` ⇒ 红并报行号；恢复 ⇒ 绿。

### `[4+]` 同名命令不可二次注册

AST 取 `COMMANDS` 与 `DEV_COMMANDS` 两个数组的 `name` 查重。现状 187 条声明 / 187 个唯一名（其中 4 条 `dev.*` 只在带测试面的构建里存在，产品构建 183 条）。

### `[2+]` 主进程不得 import 数据层

AST 遍历 `electron/**/*.ts`，按**白名单**判：只放行 `node:*`／`electron`／主进程自己目录内／
`src/core/msg`（纯字典）／`src/core/library`（库身份与版本判据）／`src/core/assets`
（字节 → 类型／后缀／地址的纯函数，零依赖、无块语义）。

最后一个叶子是 2026-10-29 加的：**同一条协议的两端必须用同一份判据** ——
后缀由入库那侧算（`extOf`），地址由协议那侧认（`ASSET_SCHEME`／`isAssetHash`），
各写一份就是「两份答案」。它没有任何块语义，所以不在「数据层」之列。

### `[12]` 颜色 / 间距字面量（**硬**）

拆成两半，口径不同（这是本轮最重要的一个取舍）：

1. **TS/组件代码**：颜色（`#hex` / `rgb()` / `hsl()` / `oklch()` / `color-mix()`）与
   长度（`px/rem/em/pt/vh/vw`）**一个都不许有**。原先把 `'8px'` 这种内联样式写在
   `main.ts` 里，现在是 `.popover-note` 类 + `--sp-3b`。
2. **`src/styles/tokens.css`**：按 `/* @token:begin */` … `/* @token:end */` 切段，**段外只硬卡颜色**；其余分片整份按段外扫。
   本轮把皮肤段里唯一的 `rgba(0,0,0,.02)` 收进了 `--card-shadow`，所以段外颜色 **0**。
3. **`[12b]`（欠账，不拦门）**：段外的**长度**字面量还有 **111 行**（`1px` 描边、`100vh`、
   `calc(6px + …)` 的缩进几何、字号/圆角……）。清零 = 重写整份 CSS 并逐个复核三种皮肤 × 亮暗的
   视觉，**不在本轮**（本轮的任务是「TS/组件里的字面量清零」；CSS 里先卡住颜色，长度如实记账）。
   这条欠账要消失，得单独排一轮「token 化全量 CSS」，不是顺手能干的。
- **白名单与理由**：
  - `src/core/infra/msg.ts` / `src/core/infra/seed.ts`（里面没有样式）；
  - （原 `thumbUri` 的 SVG 取色白名单已随资产层落地删除：那张程序生成的渐变图不再是「真图」的替身。）
  - `electron/main.ts` 的 `BrowserWindow.backgroundColor`：主进程**没有 CSS**，首帧前的窗口底色
    只能由 shell 给（现在是 `nativeTheme.shouldUseDarkColors ? 暗 : 亮`，避免暗色系统上先闪一帧白）。

### `[16]` 换外观不改 DOM 形状

这条**一半静态、一半动态**：

- 静态（`arch-check` `[16]`）：确认 `checks/smoke.mjs` 里那条断言还在（`domShape` 亮/暗两次取样 +
  `a.domShape === light.domShape === dark.domShape`，以及「body 无 `data-skin`」的否定式断言）。
  它防的是「有人把断言删了」。
  ⚠️ **2026-10-20 改口径**：三皮肤已删，「换肤」这个动作不存在了 ⇒ 断言改为
  「换**主题**不改 DOM 形状」。不变量本身没变（同一套 token 的两次取值，DOM 必须逐行一致），
  变的是采样次数：三 → 二。
- 动态（`pnpm check` 的 T11）：真 Chrome、真 `data-depth` 序列。**DOM 形状只有浏览器说了算**，
  静态检查永远只是它的影子。

### `[17]` 组件不得直改 KB 状态

**能查的**（静态）：`src/ui/**` 与 `src/view/**` 不得 import `workspace.ts` / `seed.ts`、
源码里不得出现 `localStorage` / `saveWorkspace` / `clearWorkspace` / `loadWorkspace`。现状 0 命中。

**查不了的**（写清理由）：「经命令 vs 直改」在当前实现里**分不开**——`view.ts` 就是内存文档的持有者，
命令最终也落到它的 `tx()` 上，两者在静态上都是「调一个方法改一个对象」。真正的判据是
「写路径只有 `DbClient` 事务」——**等内核**。`src/main.ts` 是**装配层**（不是组件），
它是唯一允许持有 workspace / seed 的地方。

### `[key]` localStorage 键名

把 `'qua.workspace'` 钉死在断言里。换键 ＝ 用户已存的库**静默消失**；真要换，
必须先改这条断言、再写迁移 —— 让「换键」变成一件**必须动手改门禁**的事。

### `[3+]` 主题双轨

静态查：`src/core/infra/theme.ts`（re-export 到 `src/main.ts`）里有 `prefers-color-scheme` 的
`matchMedia` 监听；`index.html` 有首屏 `color-scheme` 兜底；JS 里没有「按主题切 class」。
多主题仍只动数据属性与 token/CSS：`data-theme` 记档位，`data-theme-preset` 记当前生效的主题 id
（内置预设覆盖只在 `tokens.css` 的 token 段；自己调的与插件带来的主题走独立的 `#qua-theme-css` 样式表），`data-theme-resolved` 记解析后的亮暗供预览与系统切换；DOM 形状不变。
**「跟随系统真的变色」是渲染行为**，静态查不了 ⇒ 由 smoke T11 用
Playwright 的 `emulateMedia({ colorScheme })` 真跑（真 Chrome 里 `data-theme` 恒为 `system`、
底色从亮变暗）；自己调的主题的存改删、收发与回退由 smoke T553 真跑。

### `[22]` 块树遍历只有一个入口

- **检查方式**：AST 扫 `src/**/*.ts` 的**函数**（`function f()` 与 `const f = () => …` 两种写法），
  命中条件是「这个函数自己递归走 `children`」：① 自调用且实参里出现 `.children`（`walk(b.children)`），
  或 ② `for (const x of ….children)` 且同一个函数里调用了自己（`for (const c of b.children) walk(c)`）。
  两种写法都覆盖：前者是「把子树传下去」，后者是「循环 children 再逐个子树递归」。
- **为什么必须机检**：多写一处递归**不报错、类型也过得去**，只是让「哪些块算活着、按什么顺序走」
  多一份答案；分歧那天没人知道，直到某处功能静默失效。实测过一次：日记流只看顶层、索引走整片森林
  ⇒ 同一天两个答案。
- **白名单与理由**：
  - **`src/core/model/walk.ts`** —— 唯一入口 `walkForest` 本身（它就是那处递归）。
  - **DOM 遍历不算**：它们走 `childNodes`（`for (const c of Array.from(n.childNodes))`），
    表达式里没有 `.children`，天然不命中。
  - **`cloneSubtree` 的 `cp` 不算**：它用 `x.children.map(cp)` —— 那是**造树**不是**走树**
    （自调用是作为回调传进 `map` 的，不是「自己调自己」），天然不命中。
  - **`seed.ts` 的 `buildTree` 是造树**：它 `b.children = buildTree(s.children, out)` —— 造**新**节点。
    判据落在 AST 上：自调用的结果若是 `children:` 属性或 `X.children =` 的右值，就不算「走树」。
- **反证**：把两种写法各放一处（临时文件）⇒ 立刻两条命中、门禁红；删掉即回绿。
- **行为那一半由单测钉**：`tests/traversal.test.ts` 断言派生出来的读路径**互相一致**
  （同一片森林、同一个先序）、早退真的立刻停、折叠只改 `hidden` 不改「走不走得到」。

### `[25]` 行内内容只有 run 序列一套

- **检查方式**：AST 扫 `src/**/*.ts` 的**标识符与属性名**，命中 `ATOM_PLACEHOLDER`／
  `writeBlockText`／`setAnnotations`／`normalizeMarks`／`mapAtoms`／`mapMarks`／`syncAnchors`
  即复活。注释不进 AST ⇒ 讲「为什么不再用它」不算命中。
- **为什么必须机检**：旧形状自带一套**自洽**的解释（原子在字符串里占一格、锚点靠逐端粘性映射跟随），
  所以把它写回来时类型检查与既有单测都不会喊；只有真编辑几轮之后才会显形
  （「删字顺手吃掉原子」「插在端点处多吞一个字」）。这条断言的作用是让「写回来」当场变红。
- **白名单：无**——那些名字对应的机制已被序列语义与块上归属取代，没有正当用途。
- **反证**：在 `src/core/model/runs.ts` 末尾加一行 `export const mapAtoms = 1` ⇒ 立刻红；
  删掉即回绿。
- **资产那一半**：`ImageRun` / `thumbUri` 也在同一张禁用名单里，另外单扫
  「`t:` 的值是 `'image'`」——那是**不需要标识符**的复活方式（写个字面量就成立），
  而它会让形状校验把整份库判成 corrupt（比静默错更糟：打不开）。

### `[26]` 资产库只有一个产地

- **检查方式**：AST 扫 `src/**/*.ts` 的 `indexedDB` 标识符（属性名不算）与
  `.createObjectURL` 属性访问；**两个产地现在都在 `core/storage/asset-idb.ts`**
  （2026-10-29 起）。上一版对象 URL 在 `view/asset-views.ts` —— 那是「渲染层只拿到字节，
  只好自己建 URL」的形状；现在端口给的是**地址**（`urlOf`），地址的生命周期归实现，
  于是创建者与回收者是同一个文件，视图层连 `URL` 这个标识符都不该碰。
- **为什么是硬断言**：两条都不是风格问题 —— 一条是**数据静默消失**
  （IDB 库名 `qua.assets` 是不可逆契约，换名等于已有资产没了；散出去就守不住），
  一条是**慢性泄漏**（每次重渲染都建一个对象 URL，浏览器不回收，直到文档卸载）。
- **反证**：在 `src/main.ts` 里加一行 `URL.createObjectURL(new Blob([]))` ⇒ 立刻红。

### `[27]` 块形状只有四个内容槽

- **检查方式**：AST 读 `src/core/model/model.ts` 的 `interface Block`，成员名必须都在白名单里
  （`id`／`content`／`children`／`created`／`modified`／`annos`／`props`）。加字段就要改白名单，
  **那是一次显式动作**，不会顺手发生。
- **为什么是硬断言**：`parent`／`left` 一旦进块，就和 `children` 成了并列的两份父子关系。
  移动／复制／撤销／软删每处都要维护一次，漏一处就**静默分叉**（面包屑画出旧路径、子树在两处各有一个父亲），
  而它们本该是派生的：内存里只有 `children` 一份，取路径走派生索引 `Index.parentOf`（O(depth)），
  插件读路径走读门面（`kb.pathOf(id)`）。同一层存两份，等于让可丢弃的那份去追一个能算出来的东西。
- **反证**：给 `Block` 加一行 `parent?: string` ⇒ 立刻红（`命中 1 · Block.parent 不在白名单`）；删掉即回绿。

### `[39]` 内容写入只许走 `writeBlockContent`

- **检查方式**：AST 找 `.content = …` 赋值，按文件豁免四类：`kb/diff.ts`（op 重放恒等式 ×3）、
  `kb/memory.ts`（事务回滚恢复改前快照）、`storage/db-rows.ts`（op → 行的编码，写的是 `values`
  不是 `Block`）、`model/model.ts`（唯一入口自身）。其余任何一处命中即红。
- **为什么是硬断言**：`anno.range` 的维护点住在 `writeBlockContent`（29 个调用点），绕过它写
  `.content` ⇒ 那一处的区间锚悄悄漂了，**不报错、类型与单测都拦不住**。两处真绕过（Esc 取消
  把打开那一刻的内容写回、改选项名直接 `b.content = textRuns(name)`）已收进唯一入口。
- **为什么重放必须豁免**：op 里的 `content` 就是权威，再映射一次是二次加工，`replay == state`
  当场破；回滚恢复的是「含 annos 一起回」的改前快照，再映射等于回滚时又改了一次锚。
  **假约束比没有约束更糟** —— 把恒等式也拦下来，会逼着后面的人给重放加映射。

### `[40]` 命令调用的参数键与声明表对账

- **检查方式**：AST 读 `COMMANDS` 每条的 `args` 键与 `required`；再扫源码里转发器
  （`invoke`／`run`／`propWrite`）中第一个实参是 `core.*` 字面量、第二个是对象字面量的调用，
  判两点：① 调用的键 ⊆ 声明的键；② 声明的 `required` ⊆ 调用的键（调用里带 `...spread` 时
  ② 跳过——推不出展开里有什么）。动态载荷与 `invokeGroup([{ name, args }])` 的数组步骤不在
  静态面，归 `Registry.invoke` 的运行时闸（缺 `required` ⇒ toast＋`ok:false`）。
- **为什么是硬断言**：两次真事故（属性定义把属性名按 `propId` 传、归属把子块按 `blockId` 传，
  而命令读 `label`／`childId`）都满足：typecheck 全绿（两个 id 空间都是 `string`）、
  handler `if (!x) return false` 早退、零写入零报错。契约一直写在声明表里，只是没人对账；
  逐事件补断言挡不住第三族，这条把「键名对不上」收成一次机制检查。
- **为什么静态规则先于类型**：命令名是字符串、参数是 `Record<string, unknown>`，派生类型
  要对整张数据表做类型体操；而调用点九成是字面量，AST 对账能覆盖它们，且对持久化的自动化
  载荷（可能带旧键）保持宽容——那个面只该「响」，不该「拦」。

---

## 3. 只能靠约定的（为什么查不了）

| 项 | 为什么只能靠约定 |
|---|---|
| **皮肤只改 token、不改 DOM 形状** | 「结构规则」这四个字没有语法边界：`body[data-skin='c'] .blk { border: … }` 合法、`… { display: flex }` 也不违法，但后者会动版式。静态判不出「动了形状没有」；证据只能是 T11 的 `data-depth` 序列＋视觉复核。 |
| **命令不知道 UI**（命令表的字段里没有 UI 概念） | 字段名能查（`[15]`），但「命令把手伸进 DOM」查不出——**本仓现在真有一处**：`core.page/rename` 的 handler 里 `document.getElementById('page-title')`. 见 §5 第 1 条。 |
| **主题不做 JS 切类** | 能查 `classList.*('dark')`，查不出「用 `style.background` 手改色」。 |
| **注释里的中文保留不动** | 这条其实**是结构性成立的**：AST 里没有注释，所以 `[11]` 天然不碰注释（不是靠白名单放水）。 |
| **文案措辞不许改** | 静态只能查「有没有走 `t()`」，查不出「字典里的值有没有被偷偷改字」。本轮用一次性核对脚本对 `HEAD` 做了逐字比对（见 §6）。 |
| **`userData` 纯 ASCII** | 这是**运行时路径**，只能在 Electron 里真起一次（E1/B2）。 |
| **首屏不闪** | 「闪」是时序现象，静态查不出。能做的是：把 `color-scheme` 内联进 `<head>`、让窗口底色跟随系统 —— 然后靠人眼/录屏复核。 |

---

## 4. 等内核（本轮明确不查，不假装在跑）

| # | 断言 | 为什么本轮不做 |
|---|---|---|
| 1 | 不得绕过 `DbClient`；不得写 SQL | 桌面库已经用 `node:sqlite`（`electron/library/sqlite.ts`），主进程只做通用 SQL。静态扫 SQL 关键词会把命令名/字段名当假阳性；改成「新增 import 只允许经内核门面」要等静态检查能区分 SQL 字面量与文本，暂不假装在跑。 |
| 5 | 授权/审计不入 KB 表；绑定入 KB | 这是**表结构**事实（哪张表放什么）：库表已在 `src/core/storage/db-rows.ts` 定死；静态检查不覆盖表语义，归运行时与 schema 断言。 |
| 6 | ID 同型（32-hex UUIDv7） | 运行时/单测口径；静态只能证明 `uuidv7Hex()` 在，证明不了每个落库 id 同型。 |
| 7 | 三寄存器存在、无单一 `hlc` 列 | 库已落地（`PRAGMA user_version` 16），寄存器是 migration 里的事实；静态检查证明不了列形状，归运行时/单测口径。 |
| 8 | ~~写事务必产 op-log 批~~ | **已退场（DB v30）**：`op_log` 零生产读者、只写不读且无限增长，删表并清 `meta.seq`；`tests/op-log-timing.test.ts` 改为守「建表脚本与生产写路径不许再把它长回来」。 |
| 9 | ~~未 `expose` 的命令不出现在 HTTP／MCP／CLI 面~~ | **已激活（2026-12-09）**：HTTP 基座落地，白名单由 `arch-check` `[9]` 双向对账（见 §1 第 9 条）；MCP／CLI 面仍未起，其子面届时同法扩格。 |
| 10 | 派生索引可全量重建且与增量逐字节一致 | FTS 派生表已落地并有逐字节一致性断言；这条本质是集成测试，不进静态门禁——由 `tests/derived-*` 与 FTS 相关单测覆盖，此处只记「不进 `arch-check`」的原因。 |

---

## 5. 本轮发现的新问题（宁多勿少）

1. **命令越界碰 DOM（曾是真违规，已修）**：~~`src/app/handlers.ts` 的 `core.page/rename` 处理器直接碰 DOM~~ —— 已修：处理器现在只调
   `app.focusTitle()`（装配层实现），并由 `[18]` 静态守住「handler 不得出现 `document`/`window`」。
2. **`view.ts` 的 `LINE_H = 30` 与 CSS 的 `--line-h`（28/30，随皮肤变）不是同一个数**：虚拟化占位
   高度是按 30px × 行数算的，乙皮肤真实行高 24px ⇒ 占位与真实滚动高度有偏差。既有近似，
   本轮没动（它参与布局计算，token 化会动行为）。记在这里。
3. ~~**缩略图配色不随主题/皮肤走**~~ —— 已消解：行内图现在是资产库里的**真实字节**
   （`blob:` URL），颜色由图片自己决定，与主题无关；程序生成的渐变图已删除。
4. **`check:electron` 与 `dist-electron/` 的时序坑**：本轮改了 Electron 菜单文案，如果不
   `pnpm build:electron`，E3 会拿**旧** `main.cjs` 过（假绿）。已在 `gate` 里补上
   `build:electron`，并在 §0 写死；但单独跑 `check:electron` 仍然有这个坑。
5. **Electron 里测不出「跟随系统」**：当前环境 `nativeTheme.themeSource='dark'` 后，连新建的
   `about:blank` 窗口的 `prefers-color-scheme` 都不变（E8 的证据）。所以真跟随的证据放在
   **真 Chrome** 的 smoke T11；Electron 侧要真机复核（这条限制 E8 自己也打印）。
6. **`body[data-theme]` 的语义变了**：它现在记的是**档位**（`system|light|dark`），不是解析后的
   亮暗。任何依赖 `data-theme='dark'` 的样式/脚本，在「跟随系统 + 系统是暗」时不会命中。
   本轮把唯一一处（`.atom:hover` 的增亮）改成 token `--atom-hover`；以后别再拿 `data-theme` 当
   「当前是暗色」用 —— 要解析值请用 `window.__qua.resolvedTheme()`。
7. **设备状态全部拆到 `qua.device`**（2026-10-24）：`prefs` 搬出 `Workspace`（库版本 15），
   随后 `folded` 也搬过去（库版本 16）。`qua.device` 与库是两个键、两个写队列；
   拆键不做迁移（原型期旧库作废、重新 seed）。换库时 `folded` 清空：块 id 是库内的局部身份。
8. **`sample()` 从 `core.ts` 搬到了 `seed.ts`**（零引用夹具，为了「中文只许出现在字典/种子」
   这条白名单不是假话）。`core.ts` 的导出面因此少了一个符号 —— 全仓零引用，已核对。
9. **`index.html` 空壳化的代价**：`<title>`、`#badge` 的静态 `title`、`#page-title` 的
   `placeholder` 都变成启动时灌入。JS 起来之前那一小段窗口里没有 tooltip/占位文案
   （视觉上只是空着，不影响使用）；将来若要做静态截图/SSR 需要重新考虑。
10. **字典里有 3 条「假数据」文案**（`ui.arg.*` / `ui.sample.asset*Name`）：严格说它们该进
    `seed.ts`，本轮为了不动 `commands.ts` 的 import 图先留在字典里。下次清理时一起挪。
11. **门禁的重复跑已经收掉了**：`gate:web` 以前先跑一遍 `build`、紧接着 `check` 里的 `build:test`
    又把它覆盖掉（白跑一次构建）；`typecheck:electron` 也跑两遍。现在 gate 是 `scripts/gate.mjs`
    编排出来的——构建只在 ② 跑一次，③ 直接用那份产物。
    `pnpm check` 仍然是自洽的（自己 `build:test` 再跑冒烟），所以**单独跑它**不受影响。
    想再省就 `pnpm gate:fast`；别再往编排脚本里塞第二条 `&&` 链。
12. **`checks/electron-smoke.mjs` E8 的叙述已改**（原来写「不跟随系统」，现在写「档位不变色、
    颜色交给 CSS」）；断言本身一个字没动。E8 的标题也改了 —— 断言集合与数量仍是 10 条。

---

## 6. 「逐字保留」是怎么核的（一次性脚本，不入库）

改了 12 个源文件之后，用 `git show HEAD:<file>` 取改动前版本，AST 抽出**所有含中文的字符串/模板片段**，
再要求每一个片段都能在「现仓库的合法文案池」（`msg.ts` 的值 + 现存的字面量 + `index.html`）里
**原样**找到：

```
HEAD 中文片段 330；原样在现仓库里找到 329；找不到 1
  MISSING electron/main.ts:260 "2s 兜底"     ← 故意改成 ASCII 的开发者日志标签
HEAD index.html 中文片段 9；找不到 1
  "点击查看上下文键与最近按键命中"            ← 它本来就会被 updateBadge() 覆盖，静态占位没有存在意义
```

也就是说：**用户可见文案 0 处措辞改动**；唯一的一处字符串变化是 console 日志标签（§2 `[11]`）。

### `[45]` 阅读引擎的包只许从 `src/view/reader/` 出生

- **检查方式**：TypeScript AST 扫 `src/**/*.ts ＋ electron/**/*.ts` 的静态 import 与 `import()`：模块名以 `pdfjs-dist`／`foliate-js` 开头，且文件不在 `src/view/reader/` ⇒ 命中。
- **判据**：引擎拿 DOM 与字节，各带自己的生命周期；阅读面只认一份 `ReaderEngine`，第二处 import 不会报错，只会多出一份 worker／解析器与一套缓存。
- **反证两向**（已跑）：在 `src/ui/` 临时文件写 `import { EPUB } from 'foliate-js/epub.js'` ⇒ 本条红并报文件行号；把同一句放进 `src/view/reader/` 的适配器 ⇒ 绿。

### `[47]` 资产能力判定只有一个家

- **检查方式**：TypeScript AST 扫 `src/**/*.ts ＋ electron/**/*.ts`：字符串/模板字面量等于 `application/pdf`／`application/epub+zip`，或调用 `.startsWith('image/')`，都只许出现在 `src/core/infra/assets.ts`（`isImageMime`／`bookKindOf`／`isBookMime` 是唯一判定面）。`src/core/fixtures/**` 豁免：种子/假数据里的 mime 是数据，不是判定。
- **判据**：`图 / 书` 是**同一块形状的两种身体能力**，能力由资产索引的 mime 派生。渲染与查询各认一次 mime ⇒ 改一条规则漏一处，同一块在书卡、块标、阅读面、查询里出现两个答案，且不报错。
- **反证两向**（已跑）：临时文件写书 mime 字面量＋`.startsWith('image/')` ⇒ 本条红、报 3 处行号；改用 `isBookMime(m)`／`isImageMime(m)` ⇒ 绿。等价写法（`bookKindOf(mime) === 'pdf'` 精确分格式）不命中：它不含字面量。

### `[46]` 原生 `<select>` 只许从 `pick-one.ts` 出生

- **检查方式**：TypeScript AST 扫 `src/**/*.ts ＋ electron/**/*.ts`：`document.createElement('select')` 只许出现在 `src/ui/chrome/pick-one.ts`（原生下拉的唯一工厂）。
- **判据是候选集语义，不是长度**：封闭词表（升降、比例、列数、粒度、是/否）走 `pickOne` 原生下拉，平台维护键盘/输入法/滚动；开放目录（随库增长、名字由人写：字段、分组键、日期列、封面列、选项值、标签、模型清单）走 `dir-pick.ts` 的按钮＋可搜索菜单。长度阈值（「超过 N 条才切搜索」）会让同一个值因数量变成两种交互，故不设。
- **失败形态是静默的**：裸 select 不报错，只让同一个目录在不同面长出两种交互，并绕过覆盖率标注、禁用项与统一皮肤。反证两向：临时文件写一个裸 select ⇒ 本条红并报文件行号；删掉即绿（全仓走原语的写法恒绿）。

### `[48]` 圆角只能走 `--ui-radius-*`

- **检查方式**：逐行扫 `src/**/*.css` 非 token 段（先剥注释再判，同 `[28]`）：`border-radius:` 声明先剥末尾的 `!important` 修饰，值里每一项必须是 `var(--ui-radius-…)`、`0`、`50%` 或 `inherit`，多值简写逐项判。
- **判据**：圆角是按角色命名的形状语言（xs 微件 / sm 行内 / md 卡片 / lg 容器 / float 浮层 / pill 胶囊），与颜色、间距同一族 token 纪律（`[19]`）。裸像素圆角改一档时不跟、读起来像另一副面孔，且不报错。档位按角色定、不按当前像素抄近路：20px 以下的微件（热力格、记号条、内联背景）用 xs，4px 在那个尺寸上圆过头；新尺寸先进 `tokens.css` 再引用。
- **反证两向**（已跑）：本条落地前全仓 12 处字面量圆角（2px 热力格/标记条、4px 色板格、带 fallback 的两处）逐一报行号并红；迁完 token 后绿。临时探针文件写 `border-radius: 7px` ⇒ 仅该行红；`var(--ui-radius-sm)`、`0`、`50%`、`inherit`、`0 !important`、`0 var(--ui-radius-sm) var(--ui-radius-sm) 0` 并排放 ⇒ 不命中；`border-radius: 7px !important` 仍红（`!important` 只省优先级，不收窄值域）。删探针即全绿。

### `[51]` Markdown 行末空格保真只许模板一处开启

- **检查方式**：正则扫 `src/**/*.ts`（去掉注释）：`preserveTrailingSpaces: true` 只许出现在模板编译器（`src/core/automation/template-insert.ts`）；`decode` 的开关判定与 `parse` 的透传不是开启。
- **判据**：行末空格保真是反规范偏离（CommonMark 把它当语法/噪声），唯一合理的存在理由是模板字面输入面；粘贴与导入必须走规范。偏离从哪开启必须静态可查——下一个入口顺手打开，全体静默改默认且不报错。
- **反证两向**（已跑）：探针文件在另一处写 `parseMarkdown('x', { preserveTrailingSpaces: true })` ⇒ 本条红并报行号；删探针即全绿。机制的逐字行为由 markdown-contract 的开关组测试钉，本条只钉开启点。

### `[52]` storage 串行队列只有一份实现

- **检查方式**：正则扫 `src/core/storage/**/*.ts`（去掉注释）：`let tail: Promise` 与 `.then(run, run)` 入队惯用法除 `queue.ts` 外一处都不许有。
- **判据**：tail 链（入队串行＋settle 等静止）曾在门面/设备态/两份端口里抄了四遍，等待合同改口径要改四处、漏一处就是某一层在卸载时先放行。机制收进 `createSerialQueue` 后不许再长第二份；OCR 的 commitChain 是另一域的串行，不在本条范围。
- **反证两向**（已跑）：探针文件写 `let tail: Promise<unknown>` 与 `.then(run, run)` 各一行 ⇒ 两行都被报出；删探针即全绿。逐字行为（串行序、跨微任务入队的 settle、失败不堵后批）由 serial-queue 单测钉。

### `[53]` click 认领只有一份实现

- **检查方式**：正则扫 `src/view/editor/**/*.ts`（去掉注释）：`at: performance.now()` 盖章形状除 `click-claim.ts` 外一处都不许有。
- **判据**：mousedown→click 的一次认领曾手搓两份——时间窗在两个消费点各写一遍、消费后不清、重置散在多个 mousedown 路径，漏写一次复位就是陈年认领静默吞掉后来点击的导航。合同（set/take 命中消费/clear/过期清除）收进 `createClickClaim` 后不许再手搓。
- **反证两向**（已跑）：探针文件写 `{ id: 'x', at: performance.now() }` ⇒ 本条红并报行号；删探针即全绿。命中/未命中/过期逐项行为由 click-claim 单测（假时钟）钉。

### `[54]` 共用判据只有一份实现

- **检查方式**：正则扫 `src/**/*.ts`（去掉注释）：定义 `sameValue`／`sameJsonValue`／`parseStrictHttpUrl`／`parseHttpBaseUrl`／`isHttpUrl` 除 `src/core/infra/same-value.ts` 与 `src/core/infra/url.ts` 外一处都不许有。
- **判据**：结构相等曾四份（props／conflicts／proposal／pack）、端点 URL 判据曾两份（AI 配置`s3-config`），对键序 / undefined 键 / query / userinfo 各认一个——同一个问题两个答案且不报错。收进叶子模块后，第二份定义必须当场失败。
- **反证两向**（已跑）：探针文件写 `export const sameValue = (a, b) => a === b` 与 `export function isHttpUrl(s) { return s.startsWith('http') }` ⇒ 两行都被报出；改成 import 共用叶子后归零。逐项行为由 props／sync／ai-config 相关单测钉。

### `[55]` electron 只有明确壳模块可依赖 Electron

- **检查方式**：TypeScript AST 扫全部 `electron/**/*.ts` 的 import/export-from：除 11 个壳模块（`quick-note`／`video`／`video-guest-preload`／`main`／`preload`／`kernel-registry`／`library/windows`／`external/covers`／`external/roots`／`sync/key-store`／`updates/index`）外，`electron` 只允许 `import type`。
- **判据**：HTTP/MCP 适配、网关、无窗 CLI、路径与数据适配必须是可独立 Node 运行的纯模块；新增壳依赖必须显式进白名单，否则会静默把无窗能力钉回 Electron 进程。
- **反证两向**（已跑）：在 `electron/api-server.ts` 顶部加 `import 'electron'` ⇒ `[55]` 红并报 `electron/api-server.ts:1`；还原即绿。

### `[56]` 宿主/网关/HTTP 核心实现只有一份定义

- **检查方式**：TypeScript AST 扫 `src/**/*.ts` + `electron/**/*.ts` 的 ClassDeclaration/FunctionDeclaration/VariableDeclaration：`KernelHost`→`src/kernel/host.ts`、`MachineGateway`→`electron/machine-gateway.ts`、`listenKernelSocket`→`src/kernel/socket.ts`、`createApiServer`→`electron/api-server.ts` 只许在各自规范文件定义。
- **判据**：约束的是**实现唯一**，不是调用点/实例唯一。多库宿主、App/CLI/daemon 各自实例化同一实现是合法复用；每库唯一写者由 socket bind + 运行时测试保证。
- **反证两向**（已跑）：临时文件定义 `class MachineGateway {}`、`function createApiServer() {}` ⇒ `[56]` 报行；调用 `new MachineGateway(...)` 不报；删除探针即绿。

### `[57]` 写库出口必须按 op 形状决定重画范围

- **查**：每个 `txRun(…)` 调用所在的具名函数里，必须也调用 `structuralOf(…)`。
- **为什么**：把一行转成引述会多插一行正文；出口只换改过的那几行，新行就不上屏，拖动、选中也跟着错。
- **白名单**：`persistence.ts` 的 `run`（只转交结果）；回调只有一句 `tx.patch(…)`（行数不变）。
- **反证两向**（已跑）：删掉 `commitBlockEdits` 里的判断 ⇒ `[57]` 报 `block-props.ts`；还原即绿，单句 `tx.patch` 的 `patchBlockUndoable` 类写法不报。

### `[58]` 拖行只有一套：落点按「一整屏」算

- **查**：① `editor-events.ts` 里 `acceptDrag`／`dropRefused`／`showDropTarget`／`dropDrag`／`dropTrashDrag` 只能从 `dropAt(e).to` 上调；② `drag-room.ts` 除 `open`／`measure` 外不许调 `rows()`／`rowPosition()`／`blockEl()`；③ `DragRoom` 只由 `drag.ts` 开；④ `mirrorBody: true` 的装载必须带 `embedOwner` 与 `embedHostId`。
- **为什么**：镜像是另一台编辑器。让位曾归起拖的那一台私有，一跨过镜像的边，另一台就退回蓝色指示线，或把空位留在错的地方。
- **白名单**：拖文件的处理器（开头就是 `if (!filesOnly(e)) return`）：写进指针底下那一行，不开缝。
- **反证两向**（已跑）：`at.to.dropDrag` 改回 `br.dropDrag` ⇒ 报 `editor-events.ts`；删掉镜像的 `embedOwner` ⇒ 报 `embed-body.ts`；还原即绿。

### `[59]` 逐帧动画按真实时间走

- **查**：① `Math.min(数字, …dt／now - last…)` 这种把长帧截短的写法；② `core/infra/spring.ts` 之外直接调 `stepSpring`；③ 用了弹簧步进又有 `requestAnimationFrame` 的文件必须 `new FrameClock()`。
- **为什么**：每帧最多算 32ms 时，动画是按帧数走的。电脑一忙，松手后本该 0.4 秒的落定拖到 3 秒多，行还在滑，看着像没收拾干净。
- **白名单**：`spring.ts`（唯一定义处）；`library-proto/motion.ts` 的 `springReachMs`（只量到位时间，不画）。
- **反证两向**（已跑）：`offsets.ts` 写回截短 ⇒ 报该行；换成 `clock.tick(now)` ⇒ 绿。

### `[63]` 提示要有收场

- **查**：① 常驻提示 `showNotice(文字)` 没给关闭的办法（只读还在生效时那一种除外）；② 「说过一次就不再说」的开关全文件没有一处复位。
- **为什么**：保存失败的提示两样都占了：报错挂在屏幕上去不掉，之后再存失败反而一声不吭，人以为已经存上了。
- **白名单**：`ai-batch.ts` 的 `nativeMetadataWarned`（要重启才会好，本次打开说一次就够）。
- **反证两向**（已跑）：`persistence.ts` 去掉关闭回调、写回 `saveFailureShown` 那种开关 ⇒ 各报一行；还原即绿。
- **配套**：内核握手要报的版本格 `shape` 是必填类型，漏报编译不过，不另设断言。

### `[60]` 资料库的位置表只走 `core/library` 的改法

- **查**：碰资料库位置表的文件里不许出现大纲目录的改法（`addDocTreeEntry`／`moveDocTreeEntry`／`removeDocTreeEntry`／`docTreeRefusal`／`setDocTreeRule`／`pinDocTreeEntry`）。
- **为什么**：两张表的记录同形，`parent` 的意思却不同：大纲指上级那一行，资料库指上级那一篇。混用时类型通得过、也不报错，只是镜像的那一处下面少了东西。
- **白名单**：无。
- **反证两向**（已跑）：`wiring/library.ts` 引回 `moveDocTreeEntry` ⇒ 报该行；还原即绿。

### `[61]` 不许大范围 `:has()`

- **查**：`:has()` 挂在外层容器（`body`／`#dock-center`／`#scroll`／`#editor`／`.sec` 等）上，或参数往后面的兄弟里找（`:has(~ …)`）。
- **为什么**：浏览器为了知道条件变没变，页面里插进或拿掉任何一行，都要让这些容器底下的每一行重算样式。实测看板有 785 张卡时，插一行会牵动近千个元素；拖动、滚动、后台量行高每一下都在插行，于是电脑一直满负荷。
- **改法**：由代码在知道答案的地方写一个属性（`body[data-center-face]`、`body[data-main-layout]`、`.sec[data-journal]`、`.blk[data-tail-row]`）。
- **白名单**：无。小部件自己身上的 `:has()` 照用。
- **反证两向**（已跑）：`shell.css` 写回 `body:has(…)` ⇒ 报该行；还原即绿。

### `[62]` 编辑器的视口只问 `ed.port`

- **查**：`src/view/editor/**` 里直接量 `blankArea` 的高度或位置。
- **为什么**：查询结果、挂载区、镜像、侧槽窗口的 `blankArea` 就是内容本身，拿它当视口等于「全都看得见」，窗口化对它们从没生效过：1500 条结果挂 1500 行、10 万个节点，松手冻 1.4 秒。
- **白名单**：`view/scroll-port.ts`（唯一定义处）。
- **反证两向**（已跑）：`render-ops.ts` 写回 `blankArea.clientHeight` ⇒ 报该行；还原即绿。

### `[64]` 复习数据只有一个写入口，排期算法只有一处引用

- **查**：四种写法各自只许出现在名单里的文件：`putReviews`／`putCardFlags`；键名字面量 `'_reviews'`／`'_cards'`；`addReview`／`dropReview`／`setCardFlag`；`import … from 'ts-fsrs'`。
- **为什么**：复习不是编辑。绕开入口直接写，不会报错，只会把刷过的笔记全顶到「最近修改」，或者让笔记里的 Ctrl+Z 退掉昨晚的复习。
- **白名单**：`cards/record.ts`（定义处）、`cards/write.ts`（写入口）、`cards/follow.ts`（记录跟着卡搬家）、`model.ts`（系统键清单）、`wiring/cards.ts`（唯一调用方）、`cards/schedule.ts`（算法）。
- **反证两向**（已跑）：`wiring/library.ts` 里加一句 `addReview(` ⇒ 报该行；还原即绿。

### `[65]` 盖满全屏的浮层：统一进场、默认退场、不参与拖窗

- **查**：铺了遮罩色的全屏浮层必须用 `overlay-in` 进场，并登记在 `app-region: no-drag` 名单里；`.is-out` 必须有默认退场；只有 `overlay-dismiss.ts` 能挂 `is-out`，且摘节点前要先问 `getAnimations()`。
- **为什么**：两样漏了都不报错。退场函数原来死等 `animationend`，样式没写退场就干等 400ms，看着是「关闭卡一下」；顶栏是拖窗区，没登记的浮层压在上面那一条点了没反应。闪卡悬浮窗两样都漏了，「图内文字」面板漏了后一样。
- **白名单**：透明的拖动挡板与截图窗不铺遮罩色，不在此列。
- **反证**（已跑）：删掉 `.card-veil` 的进场、no-drag 登记、`getAnimations` 那句 ⇒ 各报一条；还原即绿。

### `[66]` 焦点框一种颜色、一个距离

- **查**：用 `--ui-focus-ring-color` 画的 outline，`outline-offset` 写了正的字面长度；或 `:focus` 规则里的 outline 用了别的颜色。
- **为什么**：环画在控件外面 4px，顶栏、页签条、侧栏页签这些贴边又裁切的窄条会把它切掉一截；巡检第一次跑，主界面就有十种控件中招。
- **改法**：窄条在 `primitives.css` 登记一次，变量改成负值，里面的控件都把环画在自己里面；不逐个补留白。
- **白名单**：`--ui-text-inverse`（看图浮层是黑底，灰环看不清）。
- **反证两向**（已跑）：`primitives.css` 写回 `outline-offset: 2px`、`cards.css` 写回 `var(--ui-accent)` ⇒ 报该行；还原即绿。
- **配套**：静态查不出「哪条窄条忘了登记」，由 `checks/probe-focus-ring.mjs` 把二十个面上的控件逐个聚焦量出来。

### `[68]` 反链与查询结果不画逐行复选框，批量点选只走 `bindRowPick`

- **查**：`src/view`、`src/ui/views` 里的渲染器自己改选择态；css 里出现旧的逐行勾选类名；`bindRowPick` 接入点少于两处。
- **为什么**：大纲、表格、卡片曾各画一颗复选框、各写一套点选，左边那一列只要出现就挤内容。现在进入批量选择后整条结果都能点，手势只有一份。
- **改法**：渲染器只收 `selection.has` 画选中底色；点选、全选、退出归宿主。
- **白名单**：无。
- **反证两向**（已跑）：`view-table.ts` 加 `this.deps.selection?.pick(id)`、`view-table.css` 加 `.tv-sel {}` ⇒ 各报一行；还原即绿。

### `[69]` 看得见结果的条件编辑改了就生效

- **查**：写 `core.query/set-spec`、`core.view/set-filter`、`core.mount/set-derived-lens` 的条件编辑没有 `live: true`。
- **为什么**：同一张面板里筛选点了就变、排序和条件却要再按「应用」，用户会以为没生效。
- **白名单**：自动化条件、中心大纲筛选不写这三条命令，仍按「应用」：半套自动化条件会真的跑起来。
- **反证两向**（已跑）：删掉 `openViewSlice` 的 `live: true` ⇒ 报该处；还原即绿。

### `[67]` 用户写的 SQL 只有一条路

- **查**：`kernel/library/sql-run.ts` 只许被 `electron/sql-worker.ts` 引用；它打开库必须带 `readOnly: true`，并且调用过 `setAuthorizer`。
- **为什么**：执行是同步的，一条死循环会占住整个线程。放进主进程会冻住所有窗口，放进写库的宿主会让用户存不了盘；只读与授权漏掉任何一样，用户贴来的 SQL 就能改库或读到设置。三样漏了平时都看不出来。
- **白名单**：无。单测直接调用执行器，不在扫描范围。
- **反证**（已跑）：`electron/library/windows.ts` 引 `runUserSql` ⇒ 报该行；删 `readOnly` 或 `setAuthorizer` ⇒ 各报一条；还原即绿。
- **配套**：同名 CTE、不点名列的计数这类绕法静态看不出来，由 `tests/sql-run.test.ts` 逐条钉住。

### `[84]` 查询结果只当文字画

- **查**：`src/ui/query/sql*.ts` 里访问 `innerHTML`、`insertAdjacentHTML` 这类能把字符串变成元素的接口。
- **为什么**：结果的每一格都来自笔记正文，其中有剪藏来的网页片段；拼成 HTML 就会真的执行。
- **白名单**：无。图标走 `createIcon`。
- **反证两向**（已跑）：`sql-result.ts` 的一处 `textContent` 换成 `innerHTML`、另一处写成 `['innerHTML']` ⇒ 各报一行；还原即绿。

### `[85]` 视图宿主里的身体只在 `dropBodies` 一处拆

- **查**：`src/ui/query/query-view.ts` 里类型为 `View… | null` 的字段没登记进 `BODY_OF_KIND`，或在 `dropBodies` 以外单独 `dispose()`。
- **为什么**：拆卸清单曾手抄四份，整体拆掉时漏了页签与分组表格。它们的编辑器离了屏幕还在听整库的改动，不报错，只是越用越慢。
- **白名单**：`ViewOptionsPanel` 是浮层面板、`ViewSelection` 是选择状态，都不是身体。
- **反证两向**（已跑）：`BODY_OF_KIND` 删掉 `tabs`、`dispose()` 里补一句 `this.cards?.dispose()` ⇒ 各报一行；还原即绿。
- **配套**：块视图的 `BODY_OF_KIND` 按实际身体穷尽；SQL 查询的 `chart` 视图由查询身体（`SqlQueryBody`）的渲染器画，不占块视图的身体槽位，单独由 `SqlQueryBody.dispose` 收尾。

### `[86]` 图表只有一条路

- **查**：`echarts` 只许 `sql-chart-engine.ts` 引，它只许被 `sql-chart.ts` 用 `import()` 加载；`setOption` 只许吃 `chartOptionOf` 的结果；浮窗写死 `renderMode: 'richText'`；唯一的 `resize()` 前先和画过的宽度比；`still` 只看系统的「减少动态效果」。
- **为什么**：引擎有半兆多，静态引一次就进了首屏。配置写在笔记里、可能来自别人，不过名单就能带进联网图片；浮窗缺省按 HTML 拼，笔记里的标签会真的执行。尺寸观察器一挂上就会先叫一次，不比宽度就重画，入场动画第一帧就被截掉，不报错，只是图从来不会长出来；动效档位的「克制」是默认档，拿它当「不动」结果一样。
- **白名单**：无。
- **反证**（已跑）：`sql-chart.ts` 改成静态引、`setOption` 直接吃 `option`、`richText` 改成 `html`、去掉宽度比较、挂引擎后不记宽度 ⇒ 各报一条；还原即绿。`still` 改看动效档位这一条的反证未跑。
- **配套**：哪些格子收、哪些拒，由 `tests/sql-blocks.test.ts` 钉；悬停时图形不消失、柱子真的长出来，由 `checks/probe-sql-chart-electron.mjs` 钉。

### `[87]` 让 AI 写代码时，笔记内容与查询结果不进提示词

- **查**：`src/core/ai/*-writer.ts` 引了 model、kb、storage、search，或读了查询回复的 `rows`、`columns`。
- **为什么**：界面上写着「不发笔记内容」。试跑的结果就在手边，顺手拼进提示词不会报错，却让那句话变成假的。
- **白名单**：无。标签名与字段名由装配层挑好递进来。
- **反证**（已跑）：把 `reply.rows` 拼进失败原因、引 `model.ts` ⇒ 各报一行；还原即绿。

### `[88]` HTML 块：iframe 文档框、自定义协议与显式信任提示

- **查**：主进程注册 `WIDGET_SCHEME` 协议与 `qua:widget/{put,file,fetch}` IPC；`core/widget` 注入 `window.qua` 运行时；投影只创建 `iframe`、走 `postMessage`、带显式信任提示；禁止投影再出现 `createElement('webview')`、`main.ts` 再挂 `guardWidgetGuests`、`electron/widget.ts` 再开 `fromPartition` 会话。
- **为什么**：HTML 块从 `webview` 收敛成一个 iframe 文档框，能力由桥与显式提醒承担。少一条协议/IPC/提示，或偷回 webview，界面不会报错而是静默退化回「嵌入的小浏览器 / 无提醒运行」。
- **白名单**：无。
- **反证**（已跑）：把投影的 `iframe` 改回 `webview`、删掉 `qua:widget/put` 的 IPC handler ⇒ 各报一条；还原即绿。
- **配套**：真机行为由 `checks/probe-widget-electron.mjs` 核对（iframe 加载、桥、来源切换与信任提示）。

### `[89]` 行表只有 `blockEl` 一个读入口

- **查**：`src/view/editor/editor.ts` 里所有 `rowEls.get`／`rowEls.has` 读调用只许出现在 `blockEl` 方法体内；并且 `blockEl` 真读到行表（防改名/删回退导致空转）。
- **为什么**：侧槽窗口先建编辑器后把 DOM 挂进槽里，窗口首屏的行可能还没登记进行表而 DOM 里已有行。另写一个只读行表的查找（之前的 `ownRowEl`）会在跨视图改标题时判成「没挂载」静默跳过，只能等 120ms 防抖重载把标题补上——用户看到首笔编辑后整块刷新。行表 miss 必须和 `blockEl` 走同一条本编辑岛判据回退。
- **白名单**：`blockEl` 内的读取；写侧 `resetRowEls`／`setRowEl`／`dropRowEl` 与 `scanRowEls` 不在扫描面（不读行表）。`ownRowEl` 已删除，调用方直接走 `blockEl`。
- **反证两向**（已跑）：在 `ownRowEls()` 里临时加 `const __proof = this.rowEls?.get('x')` ⇒ `[89]` 红并报该行；等价改写成 `this.blockEl('x')` ⇒ 85/85 绿；还原即绿。
- **配套**：`checks/probe-dock-focus.mjs` 的「正文第一次编辑标题」断言左槽同帧更新且 iframe 不刷新。

### `[90]` 显示名传播只做原地补丁

- **查**：`patchLabels`／`renderLabelSources`／`renderLabelTargets` 三个方法体的全部调用里，禁止 `renderBlock`／`renderAll`／`applyWindow`／`refreshWindow`／`reloadFromStore`／`adoptRowContent`／`makeBlockEl`／`renderRows`／`replaceWith`；三个入口必须在场（否则空转）。
- **为什么**：显示名传播只改标签/正文，整行重建会把缓存的 iframe 身体从旧宿主搬到新宿主（父节点变化 ⇒ 浏览器重新加载），查询体/媒体体也会白搬。属性同变时只原地补标签、不提前登记 `rowRefs`，整行外观交给常规 `reconcileRows`，这样内容级更新永远不会搬身体。
- **白名单**：无（`patchRowLabelsInPlace`／`patchRowText` 等原地补丁不在禁令里）。
- **反证两向**（已跑）：`patchLabels` 里临时加 `if (false) this.renderBlock(id)` ⇒ `[90]` 红并报该行；换成等价原地补丁 `if (false) this.patchRowText(el, row)` ⇒ 83/83 绿；还原即绿。
- **配套**：`checks/probe-dock-focus.mjs` 钉住首字 50ms 内（早于防抖）左槽更新且 `.blk-code-host`／iframe 节点不变；`checks/probe-widget-electron.mjs` 钉住正文编辑标题不重挂 iframe。

### `[91]` 源码中的命令字面量必须是命令表里注册的命令

- **查**：TS AST 扫 `src/**/*.ts` 与 `electron/**/*.ts` 里的字符串与模板字面量（注释不算），取出 `core.<命名空间>/<命令>` token，对照 `COMMANDS`／`DEV_COMMANDS`／`API_COMMAND_OPS` 的注册名；要求扫到命令声明与命令 token（否则报空转）。只豁免两处非命令一致性的兼容/动态前缀文件：`src/core/views/dock.ts`（退役 id 过滤清单）与 `src/ui/overlay/layers.ts`（拼 `core.anno/set-`/`toggle-` 前缀）。
- **为什么**：提示词是 AI 的行为脚本。HTML 技能曾把 `core.editor/insert-block` 写成 `core.block/insert-block`，模型照着写，`qua.run` 到运行时才报「未注册」；错误出现在模型输出，不在代码编译。范围不局限提示词目录：能力表单（capabilities）、工具契约描述（contract）、错误文案与代码里的命令字面量都认同一份命令表。
- **白名单**：只列上面两处兼容/动态前缀文件（不是提示词、不是完整命令名）；其余源码只能写注册名。
- **反证两向**（已跑）：把技能示例改回 `core.block/insert-block` ⇒ `[91]` 红并报 `html-skill.ts:14`；写成另一个已注册命令 `core.block/delete` ⇒ 87/87 绿；还原即绿。
- **配套**：`tests/widget.test.ts` 钉住 HTML 技能含真实命令名与完整 URL 示例。

### `[92]` 网页/请求地址只用通用 http(s) 判据

- **查**：AST 扫 16 个网页/请求地址消费面（HTML 块与来源输入、`widget-blocks`、媒体输入/远程媒体/视频链接、Markdown 与 HTML 粘贴链接、外链打开、MCP 之外的标题/图标抓取、更新包选择）的 URL 判据标识符：禁止严格端点判据 `isHttpUrl`／`parseStrictHttpUrl`，要求使用通用判据 `isHttpUrlAddress`／`parseHttpUrl`／`checkExternalUrl`，并确认每个文件在场。
- **为什么**：`parseStrictHttpUrl` 是「配置端点」判据（不收 query／fragment／userinfo），被 `qua.fetch` 和 HTML 网址来源误用后，`https://api.example.com/items?limit=10` 被拒成「url 必须是 http(s) 地址」；AI 生成的请求直接失败。同一类错误还存在于媒体输入、链接粘贴、外链打开、标题/图标抓取、更新包等散落的 `^https?:` 正则里——这些全收敛到通用判据/`checkExternalUrl`。
- **白名单**：无；严格端点判据继续留在 AI 配置／MCP／同步目标等真正需要它的地方；域名专属正则（如 B 站短链）不在判据面。
- **反证两向**（已跑）：把 `widget.ts` 或 `media-input.ts` 的 `isHttpUrlAddress` 换回 `isHttpUrl` ⇒ `[92]` 红并报该处；换用 `parseHttpUrl(...) !== null` ⇒ 87/87 绿；还原即绿。
- **配套**：`tests/widget.test.ts` 钉住带路径/查询/片段的地址可通过、相对路径与其他协议被拒；`checks/probe-widget-electron.mjs` 钉住带查询参数的 `qua.fetch`、相对路径的干净错误、网络失败不露 Electron IPC 包装，以及带查询参数的网址来源。

### `[93]` 提示词与错误文案里点名的 `window.qua` 方法必须在客户端 API 目录里

- **查**：TS AST 读取 `src/core/widget/widget.ts` 的 `WIDGET_API_METHODS`，再扫 `src/**/*.ts` 与 `electron/**/*.ts` 字符串/模板里的 `qua.<方法>(` token；要求 API 目录与 token 都非空。
- **为什么**：HTML 技能与错误文案是 AI/用户的接口文档；写错方法名和写错命令名同类——模型照抄，运行时才报错。`WIDGET_API_METHODS` 与 `runtimeScript` 由 `tests/widget.test.ts` 双向核对（每个目录方法都在生成页面里有定义，`WIDGET_METHODS` ⊆ 目录）。
- **白名单**：无；只认 `qua.<方法>(` 形态，网址里的 `qua.leay.net` 不会误收。
- **反证两向**（已跑）：把技能里的 `qua.fetch` 改成 `qua.missing` ⇒ `[93]` 红并报 `html-skill.ts:7`；改回真实方法 `qua.query` ⇒ 87/87 绿；还原即绿。
- **配套**：`tests/widget.test.ts` 钉住 API 目录与运行时定义一致；`checks/probe-widget-electron.mjs` 钉住 `qua.fetch` 返回键与技能说明一致。

### `[94]` 隔离页面提示词与基础样式里的 `--ui-*` 变量必须在 `PANEL_TOKENS` 里

- **查**：TS AST 读 `src/core/plugin/panel.ts` 的 `PANEL_TOKENS`，再扫 `src/core/fixtures`、`src/core/ai` 与 `src/core/widget/widget.ts` 字符串里的 `--ui-*` token；要求两端非空。
- **为什么**：隔离页面（HTML 块与插件面板）没有父页面 CSS 继承，变量只由宿主按 `PANEL_TOKENS` 注入。技能曾承诺 `--ui-canvas`／`--ui-radius-lg`／`--ui-line-h`，但名单没给，`var(--ui-radius-lg)` 在卡片基础样式里静默失效。补进名单并同步 `docs/插件开发.md` 的变量表（`plugin-template.test.ts` 校验名单与文档/主题 tokens 对齐）。
- **白名单**：无。
- **反证两向**（已跑）：从 `PANEL_TOKENS` 临时删 `--ui-canvas` ⇒ `[94]` 红并报 `html-skill.ts:21`；加回 ⇒ 87/87 绿；把技能里的 `--ui-canvas` 换成既有变量名（等价写法）不命中。
- **配套**：`tests/widget.test.ts` 与 `tests/plugin-template.test.ts`。


---

## 7. 维护姿势

- 加一条断言：在 `scripts/arch-check.mjs` 里 `add({...})`，**必须**写清 `method / scope / whitelist`，
  并且 `hits` 是算出来的、不是常量 0 —— 这四条由 `[44]` 自己机检，缺一条就红。
- 想开白名单：先在本文对应小节写**为什么**（一句「不好查」不算），再动脚本。
- 断言红了的正确反应是**看命中列表**，不是把 `expect` 调大。
- 等内核的 4 条落地时，把 `KERNEL_TODO` 里对应项删掉、换成真断言，并在本文 §4 划掉。
- **写完必须做反证两向**（`[44]` 只保证形状，不保证真会红/不会乱红）：
  ① 放一段违规写法 ⇒ 必须红且报对文件行号；② 放一段**另一种正确写法** ⇒ 必须仍绿。
  两次结果记进本表那一行的备注（`反证过：…`）。验收程序见 skill `agent-arch-assertion`。

### `[70]` 结果抬头的刷新不数结果、不扫字段

反链面板与查询块的抬头跟着每一条库通知刷新，打字也算一条。三颗图标的亮灭与提示只许读已经存着的配置；
取全部结果、算字段覆盖率、列分组候选，都等到面板打开那一刻。

反证：在 `paintTools()` 里调一次 `this.arrangeAxes()` ⇒ 报该行；还原即绿。

### `[71]` 设置面板开着时，画面一重画它就跟着重画

「分组和排序」「显示哪些内容」开着时，视图和配置还会从别处变。查询宿主的 `paintChrome` 与反链面板的 `render`
都要调一次 `repaintPanels()`；漏掉时面板停在旧视图上，能选的灰着、选中的是上一次的。

反证过：删掉 `paintChrome` 里那一行 ⇒ 报 query-view.ts 该处；还原即绿。

### `[72]` 拖拽与侧槽的动效各只有一份

手上拿着的东西（正文的块、块的小卡片、左栏的行、查询条件、资料库的卡）都由 `view/follow.ts` 的弹簧追着指针，
停手时轻轻过冲一下（块用更硬的 `HAND_SPRING`，更跟手；卡片盒保持 `ROW_SPRING`）；侧槽开合都走 `withDockMotion`，与折叠子块同一条曲线、同一套时长。
页签、文件、入口按钮用的是系统拖影，由操作系统画，不在此列。

### `[73]` 顶栏入口按钮的角标不伸出按钮

入口条要裁切溢出的按钮，角标往外伸 2px 就少 2px。

### `[74]` 窗口外框推不动，右槽换面孔不和滑动叠在一起

`overflow: hidden` 的盒子仍然可以被滚动。右槽从窗口外滑进来时，助手的输入框一抢焦点，浏览器就把整个 `#app`
往左滚一个槽宽去露出它：左槽、正文一起窜走再弹回来，右槽自己反而看不出在滑。`clip` 的盒子不能滚，谁抢焦点都推不动。
右槽换面孔：开槽之前先把系统面挂上（不然入场量到的是原来的卡片）；槽是为了助手才打开时，收起要等槽滑完再撤系统面、把卡片藏回 body，不然滑走的是卡片。

反证过：`#app` 改回 `hidden` ⇒ 报 shell.css 该行；`openAssistantDock` 先 `setDockOpen` 后挂系统面 ⇒ 报该函数；删 `clearDockSurfaceAfterSlide` 的 `whenDockStill` ⇒ 报该处；`collapseSide` 先 `parkHidden` 再 `closeDock` ⇒ 报该函数；还原即绿。

### `[75]` 一行里播位移动画，别的行不许跟着变色

播 transform 动画的那一格自成图层，排在它后面画的文字都会从彩色平滑变成灰度（Windows）。把这一行抬到最后画，后面就没有文字可连累。

反证过：删掉 `.blk[data-pulse='1']` 的 `z-index` ⇒ 报 blocks.css 抖动那条；还原即绿。

### `[77]` 换页动效只有一个出口

切页签、点目录、点引用、前进后退都在装完一屏后走 `settleIn()`：真的换了一屏才滑进来，切视图、排序、刷新认得出是同一屏，不动。

反证过：删掉 `loadRoots` 里的 `settleIn()` ⇒ 报该函数；还原即绿。

### `[78]` 引述的行不画自己的底，分屏的格子不重复铺纸

引述的抬头与正文是分开的行，行盒又从最左的留白起。主题给「引述块」画整行卡片，就只框住抬头、还压过层级线；
所以引述行自己的底、边框、圆角一律撤掉，选中等整行底色仍走行底板。`.split-pane` 底下已经是同一张纸，再铺一层只会盖住主题的背景。

### `[79]` 点「筛选」只展开条件，不弹窗、不抢焦点

扫每个 `toggleConditions()`：里面不许打开浮层、开始添加或移焦点。要加条件，用户自己点搜索那一行。

### `[80]` 底部各栏的规则只从 `derivedBaseOf`／`derivedQuerySpecOf` 取

默认规则可以被用户改掉。结果、分页候选、计数各取一次规则，哪一处直接读 `derivedSpecOf`，哪一处就还是旧规则。

### `[81]` 栏名后面不写条数，分组排序面板只管分组和排序

页签只写栏名。当前派生栏在筛选按钮前显示进度，刷新按钮位于工具栏末尾。排序或取页已经算准的总数随窗口快照返回，只有 `refs` 可以主动补取总数，避免为提及等栏重复扫描全库。总数待定时用「…」占位，已装载行数只能写在斜线前。

`ArrangeModel` 只许有 `group`／`sort`／`limit`。折叠在组标题上，显示内容在视图菜单，多选在右键，改指向在选中后的操作条。

### `[82]` 换排序时旧结果与量过的行高都留着

同一栏换条件或排序走 `RowWindow.swap`，编辑器换根走 `retainHeights`。丢掉重来的话，列表先塌到一页高、再一页页长回来，看着就是闪。

### `[98]` 查询执行收敛：共享 QueryPaginator、严格批量判定、无死分页/静默回退

`core/query/stream.ts` 的 `QueryPaginator` 是唯一分页执行引擎：内核（SQL `readCandidatesWithPaths` 适配成 `CandidateSource`）与内存后端（`QuerySession.candidateSource()`）共用 `drain/page`。无排序沿候选页推进并受 `QUERY_PAGE_READ_BUDGET` 约束；排序逐页判定成有序 run，`limit` 有限时用容量为 limit 的 top-K 堆，否则收尾用最小堆合并；排序键在每页每命中只算一次并随 run 携带，不在比较器里重复定位。两种游标都绑定 `scopeKey` 与推进 epoch，终页删除状态；非法、过期、重放游标一律抛 `QueryCursorError`（宿主映射 `bad-args`），不静默重扫。内存候选源按页惰性遍历森林，不预物化全部 id／byId 表；会话只缓存查询无关派生表，不缓存逐候选定位或排序投影。`KernelHost` 通过共享 `querySessionKey`（canonical 条件＋contextKey，limit 不进键）准备一次 `PreparedQuery`，`queryFullHitsFor` 走 `drain`，`queryPage` 走 `page`；候选源只有一处 `readCandidatesWithPaths`；查询状态失效收成 `invalidateQueryState`，模型修订推进收成 `advanceModelRevision`（每次写后同时释放缓存、会话与游标）。`MemoryKb` 复用共享键／LRU／base spec，并在写事务与资产事实换代时清会话。`QuerySession.matchIds`／`matchIdsRaw` 共用严格 `matchStrict`：只走 `evaluateQueryIds`，定位不到抛 `QuerySiteUnavailableError`，不得回退整林或用 `?? []` 静默空；可选的 `queryIds` 契约已删除，渲染层逐页增量只走 `matchIds`。工作集派生流缺少 `queryPage` 时显式报错，生产装配 `derivedQueryPage` 始终注入。`queryPageByIndex`／`matchByIndexIds`／`runPage` 已删除，`index-port.ts` 不得再调用 `evaluateQueryPage(s)`。静态断言扫上述契约；反证：host 加回重复扫描或直接 `model.rev++`、index-port 加回逐候选缓存／`?? []`、stream 去掉 scope 校验或 top-K 均报具体文件与行号，恢复即绿。

### `[97]` 查询门面走 `QuerySession`，不绕过会话直调 `queryByIndex*`

`queryByIndex`／`queryByIndexIds`／`queryByIndexCandidates` 每次调用都会重建条件环境与 matcher；查询门面若绕过会话缓存，分页与派生判定会退化成逐页重建。`MemoryKb` 唯一入口是 `openQuerySession` 拿到的会话（跨页复用 q／env／matcher，工作集装载变化只刷新动态字段表与标签成员表）。静态断言扫 `src/**/*.ts` 的调用点（低层实现 `src/core/infra/index-port.ts` 除外），并确认 `memory.ts` 接入 `openQuerySession`；反证：在门面临时加一处直调会报行号，恢复会话调用即绿。

### `[96]` 批量判定收敛到 `matchIds`

逐块调用 `matchesSpec` 会为每个块重建一次查询环境与 matcher；大批量场景会退化成 O(N) 次环境构建。批量判定统一走 `matchIds`（一次建环境，批判给定的 id），单块判定只留在事件与单候选入口。静态断言扫批量判定面（`app`／`core/views`／`core/kb`／`core/storage`／`ui/query`）的 `matchesSpec`，禁止出现在循环或 `filter/map/forEach/flatMap/reduce` 批量回调里；反证：循环内临时放 `matchesSpec` 会报该行，换成 `matchIds` 或在循环外只调一次 `matchesSpec` 仍绿。

### `[95]` 菜单、面板与内容跟随页面缩放

应用内缩放由 Chromium 统一处理。只有窗口 chrome（顶栏、主屏／分屏路径栏、快捷录入窗抬头）保留反向补偿，使窗口控件大小稳定、最小窗高倍率下写入目标仍与按钮同屏。浮层用可用视口限制宽高，空间不足时重排内容或滚动列表。Electron 测试按窗口实际缩放倍数核对菜单文字、图标、行高和边界。
