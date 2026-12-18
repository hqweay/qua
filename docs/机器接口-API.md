# 机器接口 API（本机 HTTP）

供外部程序（浏览器扩展、脚本）读写本地库的 HTTP 接口面。桌面版运行时监听
`http://127.0.0.1:31415`，只有**一个端点**、**四条命令**。

## 接入三要素

| 项 | 值 |
|---|---|
| 端点 | `POST http://127.0.0.1:31415/v1/invoke`（非 POST 回 405，其他路径 404） |
| 鉴权 | 请求头 `Authorization: Bearer <token>`；token 在应用 **设置 → 机器接口** 页查看/轮换（轮换后旧 token 立即失效） |
| 格式 | JSON；请求体上限 2 MiB（超限 413） |

浏览器扩展：fetch 放在 background service worker，manifest 加 `"host_permissions": ["http://127.0.0.1:31415/*"]`；token 存扩展自己的存储（`chrome.storage.local`）。基座已支持 CORS 预检（`OPTIONS` 回 204、所有响应带 `Access-Control-Allow-Origin: *`），popup 或页面脚本直连也能读到回执。

## 信封（所有请求同一个形状）

```json
{
  "command": "core.api/insert-markdown",
  "args": { },
  "clientId": "my-clip-extension",
  "idempotencyKey": "9f1c…uuid"
}
```

- `clientId` + `idempotencyKey` 都给才启用幂等：同键同参数重发 → 重放首次结果、不重复执行；同键参数不同 → `409 idempotency_conflict`。只存成功回执，最近 100 条。**重试必须用同一个 key。**
- 无 Qua 窗口在跑：连接拒绝（fetch 直接抛错）；Qua 在跑但无渲染层可达 → `503 renderer-unavailable`；30 秒无回执 → `504 invoke-timeout`（实际多半是 Qua 窗口已关，重开即可）。

## 回执形状

成功（HTTP 200，业务字段在 `result` 里）：

```json
{ "ok": true, "result": { } }
```

失败：

```json
{ "ok": false, "error": { "code": "not-found", "message": "..." } }
```

HTTP 状态由错误码折算（见文末表）。

## 寻址：两种 ref（判别只看显式键）

```ts
BlockRef = { id: string } | { alias: string } | { date: "YYYY-MM-DD" }  // 恰一；裸字符串拒绝
NameRef  = { id: string } | { name: string }                            // 裸字符串 = {name}，仅此一处允许
```

- `alias` = 页地址名（如 `"收件箱"`）；`date` = 那一天的日记块。
- 写入模式：alias 不存在 → **新建页**；date 不存在 → **物化那天**；标签 name 不存在 → **新建标签块**；select 的 name 不存在 → **新建选项**。id 指向不存在的东西 → 整单报错、零写入。
- 查找模式：**什么都不建**，解析不到 → 回执 `warnings` 列名、结果为空。

**前三条命令的共同纪律**：外部写入不进应用本地的撤销栈（用户按 ⌘Z 不会撤掉外部写入）；校验失败整单零写入。
**第 4 条 `propose-run` 不直接写库**：只把提案交给应用界面，由用户确认后才在同一笔用户事务里执行（可一次撤销）；取消/关闭零变化。

## 命令 1：`core.api/ensure-property`（找或建属性定义）

kind/format/cardinality 必须显式给全（写入命令里从不猜 kind，这条就是补齐构造参数的那一格）。语义天然幂等，可每次启动先调，不必带幂等键。

| 参数 | 必填 | 说明 |
|---|---|---|
| `label` | ✓ | 属性显示名，如 `"来源"` |
| `kind` | ✓ | `text \| number \| date \| checkbox \| select \| ref \| asset`；`url` 是简写（= text + url 格式） |
| `format` | | 必须在 kind 的允许集内：text 的 `plain\|url\|email\|phone`、date 的 `date\|datetime`、asset 的 `image\|file\|any`（不在集内 → `bad-args`）；text 缺省按 `plain` 认 |
| `cardinality` | | `one`（缺省）/ `many`；date、checkbox 不支持 `many`（→ `bad-args`） |
| `ownerTag` | | NameRef：给了 ⇒ 建**专属**定义（只归该标签成员用）并在同一次调用里**声明给该标签成员**；不给 ⇒ 全局定义，不声明 |

返回：

```json
{ "propId": "…", "created": true }
```

- `created:false` = 已有同名同形定义，直接拿 `propId` 用（兼作只读探针）。
- 同名但 kind/format/cardinality 不同 → 分别回 `kind-conflict` / `format-conflict` / `cardinality-conflict`（409），**不建第二个**。机器面的名字就是句柄，多义会毒化后续按名解析。
- `ownerTag` 按名给且标签不存在 → 顺带建标签；按 id 给而不存在 → `not-found`。异 owner 的同名专属定义合法共存（按 owner 分槽）；全局同名不挡专属新建。
- 新建定义住森林顶层；声明缺席不挡 own 值落盘（insert 同路）。

## 命令 2：`core.api/find-blocks`（存在性查询）

全部条件 AND；**至少一个条件**（空条件 `bad-args`，防恒真）；**只读、零写入**（date 读模式不物化）。

| 参数 | 说明 |
|---|---|
| `props` | 属性名 → 值（select 传 NameRef、ref 传 BlockRef；多值属性传数组 = 命中任一） |
| `textContains` | 正文包含的子串 |
| `tags` | NameRef[]，块必须同时属于全部标签 |
| `block` | BlockRef，命中块自身 |
| `limit` | 返回条数，缺省 20、上限 100（自动钳制） |

返回：

```json
{
  "exists": true, "total": 3,
  "matches": [
    { "blockId": "…", "parentId": "…", "text": "摘录正文", "props": { "<定义id>": "…" } }
  ],
  "warnings": []
}
```

- `exists`：有没有命中；`total`：截断前命中总数（`limit` 只截 `matches` 数组）。
- `matches[].props` 的**键是属性定义 id**（不是名字），值是落盘原值（select/ref 存 id）——判断存在请用 `exists/total`，不要解析这个键。
- 解析不到字段/标签/选项 → `exists:false` 且 `warnings` 列名（HTTP 仍 200，这不是错误）。能由此区分两种 false：定义没建（`warnings` 非空，去走 `ensure-property`）vs 定义在但值没人填过（`warnings` 为空、可以放心插入）。

这是去重查询：`props` 按 kind **精确等值**匹配，所以去重键的规范化（去追踪参数、统一末尾斜杠等）是调用方自己的事。`textContains` 是子串包含，只适合检索，不适合做唯一键。

> 注意非原子性：查重与插入是两个请求，并发时可能各插一份（应用侧没有属性唯一约束）。
> 防重复的组合：本查询去重 + 每项操作一个固定 `idempotencyKey`（重试不重插）+ 调用方单飞（同一键同时只发一次）。

## 命令 3：`core.api/insert-markdown`（插入 Markdown 树）

| 参数 | 必填 | 说明 |
|---|---|---|
| `markdown` | ✓ | Markdown 原文（标题定层级、列表缩进成子块、`>` 引文成引文块、围栏成代码块） |
| `parent` | ✓ | BlockRef：`{date}` 剪到那天、`{alias}` 剪到某页、`{id}` 指定块下 |
| `index` | | 父块子块中的插入位（缺省末尾） |
| `tags` | | NameRef[]，同笔挂到**每棵根**上（不含子块）；不存在则建 |
| `props` | | 属性名 → 自然值，同笔挂到每棵根 |

props 按定义 kind 传值：`text/url` 传字符串、`number` 传数字、`date` 传字符串（如 `"2026-12-09"`）、`checkbox` 传布尔、`select` 传 NameRef（不存在则建选项；存盘为选项 id）、`ref` 传 BlockRef 对象（裸字符串拒绝；alias 不存在则建页）。多值属性传数组；单值属性传多于一项 → `invalid-value`。

属性名必须已存在（先用命令 1 建好；不存在 → 整单 `not-found` 零写入）。标签专属定义按名可用：本次调用的 `tags` 命中其 owner 时，专属定义优先于同名全局定义。

返回：

```json
{
  "rootIds": ["…"], "insertedCount": 12,
  "unsupported": ["image"],
  "created": {
    "parentCreated": false,
    "tags": ["新建名…"],
    "choices": [{ "prop": "状态", "label": "待处理" }]
  }
}
```

- `unsupported` 非致命：task/table/image/html/footnote 语法**原文带出**并在此列名。**图片行不会被抓取**（只保留原文行）。
- 父块是空行（无正文无子块）且 index 缺省/0 时，首棵根接管该行（此时 `rootIds[0]` 是父块 id）。
- 以 alias 新建的页自带空首行、插入内容在其后；以 date 插入只加子块，日记日期行本身不受影响。
- `created` 清单让副作用可观测：标签被改名后按旧名插入会新建同名标签，能从这里看出来。

## 命令 4：`core.api/propose-run`（提交自动化运行提案）

把「用某条手动自动化处理这几块」交给应用，**只生成待确认提案**：不写库、不自动执行。
确认/放弃只在应用界面里发生——外部调用方拿不到确认入口。

| 参数 | 必填 | 说明 |
|---|---|---|
| `automationId` | ✓ | 自动化块 id（可先用 `core.api/find-blocks` 按文本/名字等找到） |
| `targetIds` | ✓ | 显式目标块 id 数组；去重、保持调用方顺序；不接受查询圈目标 |

返回（`ok:true`）：

```json
{
  "runId": "0190…",
  "automationId": "…",
  "name": "整理规则",
  "targetIds": ["id-b", "id-a"],
  "stepCount": 2
}
```

- 提案冻结每个目标当前命中的分支下标与步骤副本（深拷）；之后改规则定义不影响已审阅的这份提案。
- 应用界面弹出确认框，列出「目标块 → 步骤」；用户点运行才执行：全部目标包进**一笔**用户事务（失败整批回滚，成功一次撤销）；取消/关闭/被新提案顶掉只丢 pending，库零变化。
- 确认前复核：规则不存在/坏定义/停用/无手动触发、目标缺失、无分支命中、AI 分支、空步骤、需光标步骤、自指——任何一项都整份拒，库零变化。
- 确认前规则被改：分支下标或目标对不上 → 整份拒并提示重新发起；规则步骤被改但命中分支与目标未变 → 执行的仍是用户审阅过的冻结副本。
- pending 只住**当前运行窗口的内存**（引用块 id，不进设备态/库态、不跨设备）；刷新或关窗即丢，需要时重新提交提案即可。
- 确认/放弃后 `runId` 失效；重复确认不会重复执行。HTTP 层同 `clientId + idempotencyKey` 仍按信封重放首次成功回执，不会生成第二个 pending。

```js
// 外部脚本提案（确认在应用界面里由用户完成）
const found = await quaInvoke('core.api/find-blocks', { textContains: '整理规则', limit: 5 })
const automationId = found.matches.find((m) => m.text.includes('整理规则'))?.blockId
if (!automationId) throw new Error('rule not found')
const proposal = await quaInvoke('core.api/propose-run', { automationId, targetIds: ['…', '…'] })
console.log(proposal.runId, proposal.stepCount) // 库尚未改变；用户确认后才写入
```

拒绝时回稳定 `code`：

| code | HTTP | 含义 |
|---|---|---|
| `bad-args` | 400 | `automationId` 缺失/空串；`targetIds` 不是数组或含非字符串/空串 |
| `unknown-automation` | 404 | `automationId` 不存在、已删除或不是自动化块 |
| `broken` | 409 | 自动化定义读不出合法形状 |
| `disabled` | 409 | 规则已停用 |
| `noManual` | 409 | 规则没有手动触发（事件-only 规则不能经本命令提案） |
| `selfTarget` | 409 | 目标里包含规则自己 |
| `noTarget` | 409 | 目标为空，或任一目标不存在/已删除（整份拒） |
| `whenFailed` | 409 | 某目标当前没有任何分支命中 |
| `aiNeedsReview` | 409 | 命中分支是 AI 配方分支（无固定步骤，走应用内 AI 配方审阅） |
| `noSteps` | 409 | 命中分支没有步骤 |
| `needsCaret` | 409 | 命中分支含需要光标的文本动作（外部提案没有光标） |

## 错误码 → HTTP 状态

| HTTP | code | 含义 |
|---|---|---|
| 400 | `bad-args` / `invalid-value` / `ambiguous` / `bad-envelope` / `bad-json` | 参数缺失或形状错 / 值不合 kind 或超基数 / 同名定义多个 / 信封坏 / JSON 解析失败 |
| 401 | `unauthorized` | token 缺失或错误（多半被轮换了，提示用户重抄） |
| 403 | `forbidden` / `forbidden-host` | 命令不在 `core.api/` / Host 头不是本机名 |
| 404 | `not-found` / `unknown-automation` | id 不存在、别名/标签/定义/选项不存在、路径不对 / 自动化不存在或不是自动化块 |
| 405 | `method-not-allowed` | 非 POST |
| 409 | `idempotency_conflict` / `kind-conflict` / `format-conflict` / `cardinality-conflict` / `not-loaded` / `alias-unchecked` | 幂等键参数不一致 / 同名定义异形 / 目标块未装载（重开应用窗口重试） |
| 409 | `broken` / `disabled` / `noManual` / `selfTarget` / `noTarget` / `whenFailed` / `aiNeedsReview` / `noSteps` / `needsCaret` | `propose-run` 业务拒因：规则/目标当前不能这样跑（整份拒，库零变化；见命令 4） |
| 413 | `payload-too-large` | 请求体 > 2 MiB |
| 500 | `prepare-failed` / `invoke-failed` | 装载失败 / 执行失败（看 message） |
| 503 | `renderer-unavailable` | 无渲染层可达 |
| 504 | `invoke-timeout` | 30 秒无回执（多半窗口已关） |

## 调用示例（MV3 background，含自举与去重）

```js
const QUA = 'http://127.0.0.1:31415/v1/invoke'

async function quaInvoke(command, args, idemKey) {
  const { quaToken } = await chrome.storage.local.get('quaToken')
  const res = await fetch(QUA, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${quaToken}` },
    body: JSON.stringify({
      command, args,
      clientId: 'my-clip-extension',
      ...(idemKey ? { idempotencyKey: idemKey } : {}),
    }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.ok) throw new QuaError(res.status, body?.error?.code, body?.error?.message)
  return body.result
}

// 启动自举（幂等，可每次调；409 冲突＝用户已在应用里建了同名异形定义，应提示用户处理而非重试）
await quaInvoke('core.api/ensure-property', { label: '来源', kind: 'text', format: 'url' })
await quaInvoke('core.api/ensure-property', { label: '状态', kind: 'select' })

// 剪藏当前页（markdown 由扩展侧 Readability + Turndown 生成）
const key = crypto.randomUUID()               // 每篇剪藏一个键，失败重试用同一个
const found = await quaInvoke('core.api/find-blocks', { props: { 来源: url } })
if (!found.exists) {
  const r = await quaInvoke('core.api/insert-markdown', {
    markdown,
    parent: { date: todayLocal() },
    tags: ['剪藏'],
    props: { 来源: url, 状态: '待处理' },     // 状态选项不存在时会顺带建
  }, key)
  console.log(r.rootIds, r.created.tags, r.unsupported)
}
```

标签专属属性的自举（成员行会直接显示该栏）：

```js
await quaInvoke('core.api/ensure-property', {
  label: '来源', kind: 'text', format: 'url', ownerTag: { name: '剪藏' },
})
```

## 已知边界（v1）

- 应用必须运行且有窗口开着；多库多窗口时请求进**最后 attach 的窗口所属库**（单库自用无此问题；幂等按库隔离不会串）。
- 无列举定义命令：发现 schema 靠 `ensure-property` 的 `created`/冲突回执，或 `find-blocks` 的 `warnings`。
- 定义面只到“找或建”：改定义、删定义、把全局定义单独声明给某标签，仍在应用界面完成（扩展不要静默改 schema）。
- 图片不抓取；附件类属性值请勿传。本地回环单机口径：token 即全部凭据，无多用户、无 scope 分级。
- `propose-run` 的待确认提案只住**当前运行窗口的内存**：刷新或关窗即丢，不做持久化／跨设备运行账本；确认/放弃只能由应用界面里的用户完成，HTTP 没有确认入口。
