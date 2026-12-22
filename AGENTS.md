# AGENTS.md —— 动手前必须知道的工程纪律（常驻宪法）

> **本文件只放「不知道就会做错」的不变量。** 细则全文在 [`docs/工程细则.md`](docs/工程细则.md)
> （按需 grep 标题读，不要整份加载）；能机检的进 `arch-check`，不在这里复述。
> **性能预算**：常驻 ≤230 行；超了先搬细则再加新规。新增判词先过准入四问
> （机检能拦→机检；触发明确→skill 路由；都不行才进本文件，且合并优先于新增）。
> 编号与旧版一致：细则节号在 `docs/工程细则.md` 同号。
>
> 产品定位/快速开始在 [`README.md`](README.md)；分支与 PR 在 [`CONTRIBUTING.md`](CONTRIBUTING.md)；
> 模型地基在 [`docs/模型-一切皆块.md`](docs/模型-一切皆块.md)；Electron 坑在 [`docs/ELECTRON-备忘.md`](docs/ELECTRON-备忘.md)。

## 开工五问（非机械改动动手前产出，不许默念）

1. **效果 / 功能 / 保持不变** 三行（用户动作→期望、手段、绝不许变的东西）。第三行缺席 = 还没想全局。
2. **症状 → 机制 → 不变量**，修复落不变量层。只在症状层打补丁 = 头痛医头，换入口必复发。补丁指纹：新增定时器/延迟、标记位、单入口特判去压症状 —— 先停手问「该状态该不该存在/被呈现」。
3. **同类扫描**：grep 同类判据/入口/先例/第二真相，清单落盘；零命中也要写明已扫何处。
4. **状态机**（两个以上 flag/null 组合、生命周期、origin 字段时强制）：贴状态×事件×迁移表，
   非法组合不可表示；贴不出不许加分支。模式用判别联合不用布尔组合，一个模式一个进入入口，能派生不存。
5. **减法选项**：删哪个路径/模式/flag 能让症状不存在？为什么不用？

交付自审：新分支在症状层吗？新 flag 是第二真相吗？新注释过了删除测试（§3 注释行）吗？

---

## 0 这是什么

**「相 / Qua」桌面应用**——块级大纲笔记，Electron 壳，主进程不含业务逻辑。 显示名「相」，英文名 Qua，`bundleId = net.leay.qua`。仍是原型：无内核进程、允许硬编码假数据； 唯一不许退化：输入面形状（块树 + 带 `blockId` 区间锚点）与命令/绑定/上下文键三张表。

- 桌面真相是每库 `qua.db`：块拆行（`Block`/`BlockProperty`/`BlockAlias`/`BlockList`），一次编辑只写动过的块。
  编码唯一定义在 `src/core/storage/db-rows.ts`，主进程只做通用 SQL、不认识块语义。浏览器端仍 `localStorage`（键 `qua.workspace`）。
- **不做旧数据兼容**：改落盘口径升版本，要不要写一步迁移由开发者按代价判断；读写只认当前形状，
  迁移代码集中隔离、发布正式版时可整体删去（细则见 §1.11）。

## 1 铁律（违反就做错，不是风格问题）

### 1.1 模型：库里只有一个东西——块

| 不是实体 | 它是什么 |
|---|---|
| 页 | `_lists` 有 `page` 的块；页名 = 主别名（`_aliases[0]` 显示叶子），正文（`content` 文本投影）是描述，图标 = `_icon` |
| 日记 | 带 `_date` 的块（身份由数据推出）；只读，全局一天一个 |
| 标签 | 一格分类归属（`_tags`）；标签本身是 `_lists` 有 `tag` 的块 |
| 视图 | 对真实树的一次渲染 |
| 侧栏/面板 | 一个槽，里面一列块 |

`workspace.blocks` 是一片森林；没有 `Page` 实体、没有 `pages` 数组，不要造回来。

### 1.2 地址与露面两套语义；身份由数据推出

- **地址** `props._aliases`：0..N、首个主名、全局唯一、允许 `/`、显示取叶子。正文不在地址空间。
- **露面** `props._lists`：`page`/`tag` 可兼位可空、顺序无语义。`hasList(x)` 只答「戴没戴」不答「是不是」；
  身份排除用正向判据或 `hasList(x) && !hasList(y)`，同一判据只留一个纯函数 （读写只走 `hasList`/`listsOf`/`identityTags`/`addList`/`removeList`，存在性问 `hasIdentity`）。
- **显示什么**住 `_display`（`alias`/`text`），只影响本行行头，引用/反链永远叫主名叶子。
- 派生身份：有 `_date` 是日记、有 `_kind` 是字段定义、`_query` 合法是查询视图——别加标记，那是第二份答案。
- 系统属性 `_` 开头。⇒ 无 `role`/`roles` 字段；`props._roles` 是旧键判 corrupt。
- 地址/露面放属性袋的收益：整块浅拷 `props` 不漏搬身份。

### 1.3 数据答「是什么」，显示归查询/视图配置

不给块加「要不要进搜索/AI 看」字段，用查询表达。视图状态（滚动/折叠/宽度）不挂块：折叠在 `Doc.folded`/`DeviceState.folded`。

### 1.4 交付层：槽里只有块

❌ 页面列表组件/页面容器/「我的库」导航/入口条。✅ `renderBlock(block, ctx)`：外观按类型、chrome 按 `identityTags`。 槽内卡片按 tab 分份（tab = 一份卡片摆放，块页签归块；同一块同侧可进两个 tab 共用窗口实例）。

### 1.5 分层（`arch-check [13]`，按目录判层）

```
core ← view ← ui ← app ← host
```

`core` 零 DOM；`view` 不得 import `ui`；`main.ts` 只 wiring。组织看缝不看行数： 消费方/生命周期/领域同缝才同住；模块 = 藏「会变的决策」；抽取判据是答同一个问题，不是形状像。

### 1.6 命令 handler 不碰 DOM（`arch-check [18]`）

`src/core/commands/*`、`src/app/commands-impl.ts` 不得操作 `document`/`window`；焦点/滚动/剪贴板走 `App` 门面。 判据：命令落到内存 `tx()`，不知道 UI 长什么样。

### 1.7 文案走字典（`arch-check [11]`）

用户可见字符串 `t('id')`（`src/core/infra/msg.ts`），不写裸中文；开发者日志用英文。种子/`checks`/`scripts` 在白名单。

### 1.8 只用语义 token（`arch-check [19]`）

组件只引 `--ui-*`（`src/styles/tokens.css`），不得直连 `var(--c-*)`（`@token` 段外）。 运行时长度用 `CSS.px(n).toString()`，拼 `'px'` 被 `[12]` 拦。

### 1.9 组件自持 DOM · 1.10 换主题不改 DOM 形状

组件构造时取自己的元素收起，`main.ts` 无全局查找。换肤只改 token/少量结构，不改 DOM 形状 （冒烟钉 `data-depth`/`data-block-id`/`data-role` 序列不变）。

### 1.11 不做旧数据兼容；要不要迁移由开发者判断

改落盘口径升版本：值得保的数据写一步一次性迁移搬到当前形状，开发期数据／可再生状态可直接作废重建；读写只认当前形状，不写双读/兼容分支。选了迁移时：桌面 `DB_SCHEMA_VERSION`（`PRAGMA user_version`）＋ `electron/library/migrations.ts` 的 `MIGRATIONS`（迁移前 `VACUUM INTO` 快照、单事务回滚、版本偏新拒绝打开）；内容迁移是幂等一次性纯函数。

**一次迁移的落点与退场**（动手前先过 `设计-数据迁移.md` 的第一性原理检查表）：
- 一次性纯迁移（workspace／prefs／math／旧风味合并）统一放 `src/core/migrations/`，**当前模型不得 import 迁移目录**；旧值只允许活在迁移函数里（当前形状的判据面如 `model/ref-flavor.ts` 只认 `tag | obj`）。
- 桌面 `MIGRATIONS` 只做执行表（DDL／事务／版本抬升／快照），内容搬迁调用 `core/migrations/` 的纯函数；迁移改了关系/检索语义时同一步把派生与 FTS 打回 `pending`，改内容置同步 `dirty_all`。
- 新写入、种子与夹具不得再产生旧形状（否则迁移永远退不了场）；旧形状的读时兼容另列清单，不混进迁移目录。
- 迁移测试统一在 `tests/migrations/`；目录内 `README.md` 是退场清单：正式版删 `core/migrations/`、对应 `MIGRATIONS` 步骤、白名单与旧数据测试，版本号与当前形状定义保留。

### 1.11.1 / 1.12 / 1.13 / 1.14（细则在 `docs/工程细则.md` 同号节，grep 标题读）

- **1.11.1 快照恢复只在启动时**（`--restore-backup=`）：活会话换库文件不报错三连；恢复前先拍回退快照，
  版本偏大拒绝、库根从快照路径反推。动手前读细则。
- **1.12 动效**：频率定动画（上百次/天不动画、命令路上没有动效）；≤300ms、只动 `transform`/`opacity`、
  焦点迁移不等动画、每帧值不写公共祖先 CSS 变量。数值表在细则。
- **1.13 顶栏**：`#topbar` 一条 absolute 窗口带（左右槽抬头＋中格入口条/状态）；中心列抬头 `#center-head`
  放页签与当前屏漏斗；槽只 `padding-top` 让位、不重排 grid；页签按宽度平铺溢出才进集合入口；
  同一块只许一张 tab（状态层去重，不在显示层补丁）。
- **1.14 粘贴落点**：光标标记可见行位置；空行占位由搬来的块接管（`isBlankPlaceholder`/`blankRowKind`
  唯一判据 `core/model/tree.ts`），三条守卫退回不删空行；同批连续搬先原位 no-op 钉落点。

## 2 命令

> **node 必须是 26.x**（`.node-version` 钉住）。依赖只在有人明说 `pnpm install` 时装
> （`verifyDepsBeforeRun: error` 拦住先照提示装一次；报 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`
> 才 `CI=true pnpm install`，共用 node_modules 先打招呼）。
> **浏览器部分暂不维护**：`pnpm gate` 不再跑浏览器冒烟（`check:smoke` / `check:dock` 仍可手动点射）。

```bash
pnpm gate           # 全量（用户起）：lint+静态+单测+构建+真 Electron（不含浏览器冒烟）
pnpm gate:queued    # 排队版：文件锁串行+隔离 worktree 构建已提交 HEAD+干树要求
pnpm gate:fast      # 按改动面跳支并逐条列出（收工不认它，见 §2.1）
pnpm gate:web       # 不含 Electron（静态+单测+浏览器构建；无浏览器冒烟）
pnpm arch:check     # 每逻辑单元必跑；pnpm lint 只扫 tests/checks/scripts
pnpm test:one tests/x.test.ts                       # 改的模块有同名单测就跑
QUA_SMOKE_ONLY="T187" pnpm check:smoke              # 点射（跑 dist：先 pnpm build:test）
pnpm dev / pnpm dev:web                              # vite+electron / 只 vite
pnpm check:dock / pnpm check:electron / pnpm shots / pnpm build:mac
```

冒烟点射必记：`check:smoke` 验构建产物、不连 5180 dev server（`QUA_NO_DEV=1`）； 改 src 先 `pnpm build:test` 否则测旧产物假绿。`build:electron` 是门禁必需，缺它 E 组测旧 `main.cjs`。

### 2.1 三档与交付（全文见 `docs/工程细则.md` §2.1/§2.2）

内环（`test:one`/点射）判「这处对没对」，中环 `gate:fast` 只少跑不猜，外环 `pnpm gate` 才算收工。 越界清单（直接全量）：种子、`WORKSPACE_VERSION`/`DB_SCHEMA_VERSION`、命令/键位表、`tokens.css`、 `scripts/**`、跨三层。红了先 `--plan` 定面 + `QUA_SMOKE_ONLY` 收窄，不许整锅重跑。 做完即提交（路径限定自己的文件、门禁绿才提、不自动 push）；冒烟偶发失败先原样重跑一次 再定性（`FLAKY` 名单机制在细则）。交付措辞统一为「已改，未跑全量；跑了 X、Y；请实测 Z」， 欠账登记在交付记录的「未跑全量」里。

## 3 代码纪律速查

| 想做 | 要 | 不要 |
|---|---|---|
| 可见字符串/颜色 | `t('id')`+字典项 / `--ui-*` token | 裸中文 / `var(--c-*)`、写死色值（token 段外） |
| 加键位/命令 | `bindings.ts` 数据 / `decls.ts` 声明+`capability`/`undoable` | `if(e.key===…)` 硬分支 / handler 直改 UI 状态 |
| 命令放哪个面 | 按「作用对象+此刻心智」：全量索引→⌘P（无参可执行才可见）、这里要什么→斜杠（须 ↵ 做不到的能力）、对这块做什么→块菜单（成组进级联，组标题在 `group-titles.ts`）、这段变样→划选气泡、对这批→同一块菜单 `when:'blockSelection'`；键位只是加速器，特异绑定排一般之后 | 按频率直觉归面；面板列点了没反应的行；新组忘配标题 |
| 命令碰 DOM | 走 `App` 门面 | handler 里 `document.xxx` |
| `view` 用 UI | 从 `ui` 层拿，不反向 import | `view` import `ui` |
| 全局状态/选区 | 进 `core`（模型持有选区） | 散在 `view` 局部变量 |
| 改落盘口径 | 升版本；写不写一步迁移由开发者判断（值得保就搬，否则作废重建）；迁移代码隔离、正式版可整体删 | 新旧双读/兼容分支 |
| 关窗前等落盘 | 等在途批次真出门（`flushSave()`/`settle()` 判静止） | 拿「已拦截/已启动」当已落盘 |
| 加动画/每帧写值 | 过 §1.12 频率表；值写受益元素 `transform` | `transition: all`；值写公共祖先（继承=整树重算，先跑 `probe-dock-var.mjs`） |
| 改块行编码 | 只改 `db-rows.ts`（唯一定义，`[2+]` 拦主进程块语义） | 主进程写块语义 |
| 新增块类型 | 先过四问（类型 vs 身份/属性/视图、行内 vs 身体、标题 vs 身体），清单见 [`docs/新增块类型.md`](docs/新增块类型.md)；块标在 `faces.ts` 的 `STRUCTURAL_FACE`+`faceOf`/`iconOf`，默认图标不落盘不挂点击 | 为属性/身份/视图造类型；第二标题；通用 `_body`；只改 `faceOf` 不改 `iconOf` |
| 给行加身体 | `data-*` 身份格 + CSS 与虚拟化估高同一来源 | 两处各算（漏占位⇒滚动条系统性偏小） |
| 走块树 | `walkForest`（`core/model/walk.ts`，先序带 path/hidden） | 自写递归（`arch-check [22]` 拦） |
| 加「插一块」入口 | 落点走 `insertSiteOf`：空块原地转、section 根落首子、余落下一兄弟；无可写正文同笔补空块；缺省目标=光标块 `caretBlock()` | 自写落点公式；拿 `activeId` 当目标（日记流里飞到流顶）；插完光标悬空 |
| 渲染可编辑一列 | `EditableBlock`（订阅+焦点+整份事件表全包） | 自拼 `BlockEditor` 只接一半事件；叠第二份防抖 |
| 属性值录入（任意宿主） | `makeCellEditor`（提交／取消／IME／非法回退一份；新面传 `surface`） | 自写值 input＋keydown 分支；绕开它直写值 |
| 选已有名字入口 | `name-choice.ts` 候选浮层（`openNameChoice` 按 kind 一份路由） | 手写 input 手打名字（必漂移；真踩过） |
| 里层编辑器打字对、键位偏 | 先查 `app.ed` 是谁（⌘A 看选区宿主）：打字走事件层、键位走命令层 | 去改事件层（`focusin` 冒泡真踩过） |
| 空块光标 | 落 `.tx` 元素 0 位（`<br>` 前） | 落 `<br>` 后（拼音首字被冻成正文，真踩过） |
| 优化 O(整库) 路径 | 测真实按键链路，断言字节数在 100/10000 块库相同 | 只测刚改的函数（另一份快照曾占 95%） |
| 读门面加方法/索引加表 | 先问索引有没有现成表（有走表、无补表且全量增量同打）；等式断言逐条抓全量/增量/改名摘表/删块摘表接手 | 「建了表」当「用了表」；只抓两处漏第三处 |
| 改种子 | 先 grep `checks/` 硬依赖，改完跑全量 | 只跑 `gate:fast` |
| 能力进 N 入口 | 先抽纯判据（`core/open.ts` 的 `openPlaceOf`）+装配层一路由 | 逐入口补 `if`（前 N-1 份早漂移） |
| 加机制／新入口／新状态 | 先答判据 ⑥ 三问（现有机制哪一个答了它／接不住哪条不变量／统一掉哪条旧路径）：能扩展就扩展；接不住才新造且替换旧路径 | 平行造第二套机制并存；用「更清晰」当理由；没有消费者的提前统一 |
| 加前置校验/可用性闸 | 闸挂「带着当前状态做会不会坏」上；中间态不是错误；能力查最宽实际需求层 | 把中间态判必填（恰好拦住补它的动作）；闸查宽于页面致整页被藏 |
| 喂截断内容 | 同时声明总量（`(+N)`/`已显示 x/y`） | 只给切片（子集会被读成全集） |
| **注释** | 默认不写；删掉会改错才写（不变量/顺序/平台怪癖/安全边界/契约），只写为什么与后果 1–3 行 | 复述代码、作者进度、TODO/将来时；长说明进 docs/测试名；挂读者打不开的编号引用 |
| 提交信息 | 写为什么，读者打不开的引用不写 | ——（公开历史，同注释边界） |

## 4 文档纪律

设计判据在 `docs/模型-一切皆块.md`，架构断言逐条账在 `docs/ARCH-断言.md`，壳的坑在 `docs/ELECTRON-备忘.md`。注释只解释为什么，不复述三份。被推翻想法留痕。结论区分 「实测/看源码/未验证」。断言写进测试名——失败时那句话即全部上下文。

## 5 路由表（触发 → 先读，只读命中的那一份）

| 触发 | 先读 |
|---|---|
| 动效、顶栏、粘贴落点、快照恢复、门禁三档、偶发失败 | `docs/工程细则.md` 同号节（§1.11.1–§1.14、§2.1–§2.2） |
| 新增块类型 | `docs/新增块类型.md` |
| 模型/身份/三轴 | `docs/模型-一切皆块.md` |
| 架构断言清单 | `docs/ARCH-断言.md`；Electron 怪癖 → `docs/ELECTRON-备忘.md` |
| 块编辑器疑难（点空白/光标/选区/IME） | 先 grep `.agents/skills/` 同主题 skill（标题带触发词） |

## 6 更深的东西

`README.md`（定位/能力/交互）· `CONTRIBUTING.md`（流程/门禁）· `docs/ROADMAP.md` · `docs/机器接口-API.md` · `docs/设计-Widget.md`
