# 插件 API 设计准则

写给两类人：写 Qua 插件的人（想知道「这件事该向本体要什么、怎么提」），和给 Qua 本体加接口的人（想知道「加什么、长什么样」）。[插件开发](插件开发.md) 是现有接口的手册，[机器接口 API](机器接口-API.md) 是 HTTP/MCP 的契约；本文讲边界背后的判据。

**目录**：[三条第一性原理](#三条第一性原理) · [什么归本体、什么归插件](#什么归本体什么归插件) · [值得开放的能力](#值得开放的能力) · [不开放的东西](#不开放的东西) · [一个 API 的准入清单](#一个-api-的准入清单) · [接口形状守则](#接口形状守则) · [从哪落到哪](#从哪落到哪) · [向本体要 API 怎么写](#向本体要-api-怎么写) · [反模式](#反模式)

---

## 三条第一性原理

1. **真身在谁那里，能力就在谁那里。**
   库里的块是唯一真相：正文是 run 数组（文字＋格式，引用/链接/图片/公式/闪卡是原子），属性、标签、地址、关系、索引都归本体。插件要改这些，只能走本体给的**语义操作**或**同形的保真数据**——不能自己存一份影子状态，也不能碰存储、索引、同步。插件自己的状态归插件：这台电脑的偏好放 `plugin.json` 的 `settings`，跟库走的数据放 `qua.data`。

2. **读和写必须同构；投影只读。**
   同一份数据的读形状和写形状要是同一个（`get-block` 的 `content` 与 `update-block` 的 `content` 都是 run 数组：读出来原样写回，一个字节不变）。纯文本、Markdown 这类有损投影只能是只读视图；如果要留一个「用 Markdown 写回去」的便捷写法，必须写明它是整份重造、不保真，不能成为保真的唯一道路。

3. **操作是本体的完整动作，不是内部零件。**
   一次调用要么落在一笔事务里、要么是插件一次运行里的一个撤销步；要么原子成功，要么整笔拒收并说清哪里错。插件不拿事务句柄、不拿撤销栈、不拿 DOM、不拿事件拦截权。界面、焦点、输入法、快捷键、菜单的外观归本体；插件只提交声明（命令、菜单项、斜杠命令、隔离面板、设置项、CSS 主题）。

一句话：**本体管「是什么、怎么保真、怎么不出错」；插件管「拿这些能力去做什么」。**

## 什么归本体、什么归插件

| 事情 | 归谁 | 插件拿到什么 |
|---|---|---|
| 笔记（块、正文 runs、属性、标签、地址、查询、日记） | 本体 | `qua.api` 读写（插件、HTTP、MCP 共用同一份契约） |
| 身份、关系、索引、搜索、同步、落盘 | 本体 | 不直接碰；只经语义命令（`update-block`、`move-block`、`create-page`…） |
| 编辑、撤销、事务、事务里的自动化 | 本体 | 一次插件运行 = 一个撤销步；自动化只走显式请求或确认后才写库 |
| 界面 chrome、顶栏、侧栏、面板容器、主题 | 本体 | 命令（用户自己钉顶栏/配快捷键）、隔离网页面板、纯 CSS 主题 |
| 键位、输入法、选区、剪贴板、焦点 | 本体 | 命令的 `run` 收到 `{ blockIds, pageId }` 这一份上下文；碰不到 DOM |
| 插件自己的偏好/数据 | 插件 | `settings`（本机）／`qua.data`（按库，上限 8 MB） |
| 联网 | 插件声明，本体代发 | `qua.fetch` + `hosts` 域名白名单；Worker 里没有 `fetch` |
| 业务策略（排版、翻译、发布、统计…） | 插件 | 本体只给通用能力，不放某一个插件的业务规则 |

## 值得开放的能力

按插件真正想完成的**用户动作**分组。★ 是现在已有的（用法见[插件开发](插件开发.md)）；其余是方向候选，不是待办清单——等第一个真实需求按[准入清单](#一个-api-的准入清单)过一遍再开。

### 读

- ★ **查**：`find-blocks`（文字、标签、属性、父块、种类，条件是且）
- ★ **取块**：`get-block`（`content` 保真 runs、自然值 `props`、字段行 `fields`、子块、反链、声明哪些标签/属性；带 `truncated`/`incomplete`）
- ★ **通用投影**：`render-markdown`（与导出同一份书写器）、`read-asset`（资产字节，单份 ≤8 MB）
- ★ **给 AI 的便宜视图**：`get-block` 的 `format: 'text'`、`find-blocks` 的摘要
- 以后可能要：查询块的求值结果（现在只能读 `query` 的 spec，读结果要走界面）；光标/选区的只读快照（现在只有所在块 `blockIds`）；页面/折叠等视图状态（只读）。

### 写

- ★ **插**：`insert-markdown`（Markdown 树落到父块下）
- ★ **改一块**：`update-block`（`content` 保真换正文；`text`／`tags`／`addTags`／`removeTags`／`props`／`aliases`／`docMode`；`validateOnly`）
- ★ **删/搬**：`delete-block`（进回收站，可恢复）、`move-block`
- ★ **建壳与定义**：`create-page`、`ensure-journal`、`ensure-tag`、`ensure-property`、`add-choice`、`rename-property`、`create-query`
- 以后可能要：属性定义管理补齐（删选项、调选项顺序）；资产写入（本机 HTTP 有 `POST /v1/assets`，插件侧 `qua.api` 还没有「上传字节换 hash」）；批量写（只在出现「一次改很多块且必须一笔事务」的真实需求时，给命令加批量形状而不是让插件循环调单块）。

### 把它交回给用户（外部/异步/有副作用的事）

- ★ **`propose-run`**：请用户确认后对目标块运行一条自动化；用户点同意前零写入。
- 以后可能要：提案式写回（插件算好一批改动或从外部取回内容，摆给用户看、确认后再写）。先推广 `propose-run` 这一类「先审阅后提交」，不另立第二套审批机制。

### 插件的外延（不碰笔记本身）

- ★ **登记**：`qua.command`（命令面板、可绑键、可钉顶栏/侧栏）、`qua.menu`（右键菜单的插件层）、`qua.slash`（正文斜杠）
- ★ **界面**：`panels` 隔离网页面板 + `qua.openPanel`（侧栏卡/居中浮窗）+ `qua.post` 传话；`themes` 纯 CSS 主题
- ★ **事件**：`qua.on('page' | 'change' | 'settings' | 'message')`——只读通知；`change` 只是「哪些块变过」，不附带操作权
- ★ **提示与打开**：`qua.toast`、`qua.open`
- 以后可能要：宿主自绘的声明式界面原语（插件只交数据与声明，chrome/焦点/主题/无障碍归宿主，不开放应用 DOM）；宿主代选文件/保存导出的对话框。

### 自动化：快路径关闭，插件属慢路径

事件自动化（打标签、属性变化等触发）的步骤是**同步、并入触发事务、规则本身是可同步分享的数据**。插件是异步 Worker，写库经 API（机器来源，不触发事件自动化）。

所以：**插件命令不进事件自动化的步骤清单**。想做到「打上标签就排版」这类事，方向是引入慢路径运行对象（异步阶段、显式产物、审阅后一笔提交）后，把插件命令作为显式阶段接入、写入仍须用户确认；在此之前是手工触发——命令、快捷键、顶栏按钮、右键菜单。

## 不开放的东西

这些是设计红线，不是「还没排期」：

- **应用 DOM、内部组件树、应用状态**：插件不改界面、不当键盘/输入法事件拦截器、不读选区。面板是隔离开的网页，主题只能写 CSS。
- **事务、撤销栈、存储、索引、同步**：不让插件开事务/控制撤销粒度/写 SQL 或 FTS/碰落盘文件与同步传输；这些不变量一漏就是数据损坏或跨端分叉。
- **原始系统属性与内部派生结构**：只给自然值与保真 runs（`props` 按显示名、`fields`、`content`），不暴露 `_aliases`/`_tags`/`_docMode` 这类存储位；命名走 `aliases`/`tags`/`docMode` 参数。
- **在可同步的规则里放可执行代码**：自动化块不嵌脚本。插件本身是有清单、有授权、隔离运行的显式安装物，不能伪装成规则的一部分。
- **绕过权限与确认**：没有 `read`/`write` 声明不能调对应 API；`network` 只到 `hosts`；外链只认 http(s)；联网取回的内容写库、或大范围改动，先给用户看。
- **任意网络、文件、进程**：Worker 里没有 `fetch`/`fs`/`require`；联网由 `qua.fetch` 代发（30 秒、8 MB），新增域名要改 `hosts` 让用户看见并确认。
- **实时编辑入口**：插件改文字只有整块 `update-block`（或插 Markdown），不做「在光标处插字」「替换选区」这类抢编辑器的原语——光标处的文本动作属于本体命令/自动化步骤。

## 一个 API 的准入清单

加新 API 前逐条问（写进 issue、PR 说明或讨论）：

1. **解决哪一类用户的哪件事？** 举出真实插件 + 用户动作。只有一个插件的一时便利 → 先用现有命令拼，或留在插件里。
2. **状态的真身在谁那里？** 在库/本体 → 由本体出语义操作；在插件 → `settings`/`qua.data`，不加进 API。
3. **能不能扩已有的？** 优先给已有命令加同类字段（如给 `get-block` 加 `content`）、加同类对象（如 runs 的未知种类透传），而不是平行新造命令或专用命令。
4. **读和写同构吗？** 新增可写数据必须同时给出保真的读形状与写形状；读→写→读不变；有损投影只能当便捷写法并写明后果。
5. **原子性与撤销怎么摆？** 一次调用一笔事务；失败整笔拒收，稳定错误码 + 精确路径；支持 `validateOnly` 的地方用同一套校验；插件一次 `run` 内所有 `await` 的写合并成一个撤销步。
6. **截断怎么报？** 有预算/上限的读都带 `truncated` / `incomplete`（`reason`、省略数），绝不把截断伪装成完整；写路径没有「半份成功」。
7. **权限与确认？** `read` / `write` / `network` 哪项；默认拒绝；外部或大范围的动作要不要用户确认（参考 `propose-run`）。
8. **前向兼容吗？** 读到未来才懂的形状（未知 run 种类、未知字段）要原样保留、写回不丢；新增可选字段不破坏旧插件。
9. **命名与形状一致吗？** 动词沿用现有族：读 `find-`/`get-`/`render-`/`read-`，写 `insert-`/`update-`/`delete-`/`move-`/`create-`/`ensure-`/`add-`/`rename-`/`propose-`；指块用 `BlockRef`、指名字用 `NameRef`、属性用自然值；回执带 `changed`/`created` 这类可核对清单。
10. **契约落一处了吗？** 只在 `src/core/api/contract.ts` 声明一次（描述、输入 schema、capability、http/mcp 暴露），插件 `qua.api`、HTTP、MCP、`qua.d.ts` 与文档从它派生；不在某个传输层写第二份校验或只给插件开后门。
11. **测试能钉住什么？** 无损往返、幂等、坏值整笔拒收带路径、`validateOnly` 零写入、截断显式、权限拒绝、撤销合并、文档里的代码能编译。

过了这 11 条，它才是「本体的一个语义动作」，而不是某个插件的补丁。

## 接口形状守则

- **一种意图一条命令。** 「块」默认含子树（删除、移动、复制、排版都一样），不拆「块」/「块及子块」两条命令；不同作用范围用参数区分（`pageId` / `blockIds`）。
- **参数是判别联合，不是开关堆。** 例：`update-block` 写正文是 `text`（单行 Markdown）**或** `content`（Run[]），同给报 `bad-args`；不用 `useContent: true` 这类模式位。
- **对象不用裸字符串偷懒。** 指块用 `{id} | {alias} | {date}`（三种读法显式），指标签/属性用 `string | {id} | {name}`；属性值按 kind 传自然值（select 标签或 id、ref 传 BlockRef、多值传数组、null 清空）。
- **回执可核对。** 写操作返回 `changed`/`created` 和写后的块摘要；列表读返回 `total`/`truncated`。不要「返回 void，自己再读一次」。
- **错误分两层。** 稳定错误码（`bad-args`、`not-found`、`invalid-value`、`alias-conflict`、`not-loaded`、`ambiguous`…）+ 人能看懂、带位置的消息（`content[1].marks.ink …`）。`validateOnly` 与真正写入走同一套校验。
- **策略不进核心。** 本体只认识通用概念（块、runs、属性、查询、自动化）。排版、翻译、发布、特定站点解析都是插件的事；除非它本来就是所有人的产品能力（那它就是一等命令，不是插件 API）。
- **显式胜过聪明。** 不猜用户意图（日记流里 `pageId` 只是锚点那天，提示里要带日期）；不替用户「修正」名字（改名走 `aliases`，正文走 `content`）；不静默扩权（`hosts` 精确到域名）；截断时停手而不是排半页。
- **前向兼容是义务。** 未知 run 种类/未知字段原样透传；新增 optional 字段默认可省；后端多了一种东西旧插件不崩。
- **体量有界。** 大读取用预算（`budget`）并显式报截断；单次返回有上限（批量 50 块、查找 100 条、资产 8 MB、网络 30 秒/8 MB）；让调用方能分批/按层读（`get-block` 的 `blocks` + `depth`）。
- **文档写清「干什么、什么时候不行」。** 每个字段一句人话；破坏性/有损的语义要明说（例如 `text` 是整份重造，`content` 才是保真）。

## 从哪落到哪

| 落点 | 放什么 |
|---|---|
| `src/core/api/contract.ts` | 唯一契约：命令名、描述、输入 JSON Schema、`read`/`write` capability、http/mcp 暴露 |
| `src/core/api/types.ts` | 回执与数据形状类型（`ApiRun`、`ApiBlockSummary`…） |
| `src/core/api/runs.ts` 等 `src/core/api/` | 纯校验/归一化（可单测，不带 IO） |
| `src/app/commands/api.ts` | handler（事务、领域校验、返回回执） |
| `src/app/api-dispatch.ts` | 信封 → 白名单 → schema → 幂等 → prepare → invoke |
| `src/core/plugin/*` | Worker 沙箱、权限、`qua.api` → 契约命令 |
| `examples/plugins/plugin-sample/qua.d.ts` | 给插件作者的类型说明（与契约/文档对齐，`plugin-template` 测试会核对） |
| `docs/插件开发.md`、`docs/机器接口-API.md` | 使用手册 / HTTP·MCP 契约文档 |
| `tests/api-*.test.ts`、`tests/plugin-template.test.ts` | 上述保证的自动化验证 |

插件作者这一侧的顺序是：**先用现有 API 拼**；拼不出来（缺能力、要绕路、要碰不该碰的东西）才来提，而不是一上来要求本体加一个「XX 一下」。

## 向本体要 API 怎么写

用一段话或一个 issue 都行，讲清这六件事：

1. **用户动作与期望**：谁、在什么场景、做什么操作、希望看到什么结果。
2. **现在卡在哪**：用了哪些现有 `qua.api`，缺哪一步（贴最小代码或报错）；别只说「给个 XX 方法」。
3. **要读/写的形状**：哪类块、哪些字段或 run 种类、要不要保真、有没有截断/体量问题。
4. **权限与确认**：需要 `read`/`write`/`network` 哪项；有没有外部或不可逆动作要先让用户确认。
5. **原子性与撤销**：一次要改几块，失败时期望整笔回滚还是逐块成败。
6. **为什么不能留在插件里**：本体真相/保真/一致性的理由（例：「要改字但保留加粗、颜色、引用」，纯文本写回会丢，所以需要 runs 级读写）。

维护者按[准入清单](#一个-api-的准入清单)逐条对：能扩就扩、能合就合；决定做之后，先落契约与类型，再接 handler 与各传输面，同步 `qua.d.ts` 与文档，最后补测试。

## 反模式

- ❌ **用有损投影当写入口**：拿 `text` 整行写回会丢加粗/链接；要保真就给 `content`，便捷写法另行标注。
- ❌ **给插件开后门**：只有插件能调的隐藏接口。契约一处，各面同权，权限按 capability 过滤。
- ❌ **另造平行机制**：新的审批、新的自动化触发器、新的数据存储。先复用 `propose-run`、自动化慢路径、`qua.data`、`settings`、命令契约。
- ❌ **只做一半**：只读不给写、只写不给读、截断不报、错误码飘、参数一半校验一半不管。
- ❌ **把单个插件的业务规则放进核心**：排版规则、发布逻辑、特定站点解析都属于插件。
- ❌ **多开一个侧门字段**：已有形状能表达的就补完整（runs 里能放的不另加 `formattedText`）。
- ❌ **绕过确认**：外部取回的内容直接写库、或把脚本塞进会同步的自动化规则。
- ❌ **把库的派生数据缓存成插件自己的第二真相**：派生可重算，读库即可；`qua.data` 只存插件独有的状态。

---

## English summary

Which capabilities belong in the host API, and what a good new API looks like.

- **Truth lives in the host.** Notes (blocks, inline `Run[]` content, props, tags, aliases, queries) belong to Qua; plugins reach them only through semantic operations or lossless, isomorphic data (`get-block.content` ↔ `update-block.content`). Plugin-owned state goes to `settings` (this computer) or `qua.data` (per library).
- **Reads and writes are isomorphic; projections are read-only.** Plain text and Markdown are lossy views; a lossy write (plain `text`) must be documented as whole-content replace.
- **Operations are complete host actions.** One call = one transaction or one undo step of a plugin run; failures reject the whole call with stable codes and exact paths; no DOM, transactions, undo stack, storage, index or sync access.
- **Open when a real user action needs it**: reading blocks/runs/projections/assets, writing content/tags/props/structure, proposing user-confirmed runs, registering commands/menus/slash items, isolated panels, themes, read-only events, host-mediated fetch. **Closed by design**: app DOM and styling, input/IME/selection, transactions/undo, raw system props, scripts inside syncable automations, raw network/filesystem.
- **Automation.** Event automations are synchronous, transactional, shareable data; plugin commands are asynchronous Worker code and do not become event steps. Tag-triggered plugin actions belong to a slower run model that does not exist yet; today plugins are triggered by commands, shortcuts, pinned buttons or context menus.
- **Admission checklist** (11 questions): real user need → state ownership → extend existing shapes before new commands → lossless read/write pair → atomicity & undo → explicit truncation → permissions & confirmation → forward compatibility → naming consistency → single contract (`src/core/api/contract.ts`) projected to plugin/HTTP/MCP/typings → tests that pin round-trip, rejection, zero-write validation and docs snippets.
