# 助手连接与协议

## 在相里连接助手

打开「设置 → AI 助手」，按你已有的账号和运行方式选一个入口。不同入口会遇到同一个产品，例如 OpenCode 同时可以用内置连接和 ACP 启动。每项配置独立，数量不能相加当作独立产品数。

| 手上已有的东西 | 入口 | 接入方式 |
|---|---|---|
| 本机已经登录的 CLI | 本机助手 | 内置 Codex、Claude Code、OpenCode、DeepSeek Harness、Pi、Oh My Pi 共 6 种。使用本机已有的安装和登录方式。 |
| 支持 ACP 的本机程序 | 本机助手 → 添加更多助手 | 34 个常用模板，包括 Gemini、Copilot、Cursor、Kimi、Qwen、Grok、Kiro、Antigravity。见[逐项命令与凭据来源](AI-本机助手清单.md)。 |
| 其他兼容 ACP 的程序 | 更多本机助手 → 官方目录或自定义 | 主动读取[官方目录](https://agentclientprotocol.com/get-started/registry)，按当前系统和架构筛选，也可以直接填写程序路径和参数。 |
| 远程模型或本地推理服务 | 提供商 → 快速添加提供商 | 21 个模板。可自定义服务地址和协议。服务端要支持选用的 HTTP 协议。 |

### 用本机助手

1. 选模板，先看清来源、程序和每个参数。自定义时填可执行文件名或绝对路径，参数每行一项，路径里有空格也不另加引号。不要把密钥写进明文参数。
   也可以选「自定义」，把单个启动配置粘贴进「可执行文件」。支持 `{"name":"示例","command":"my-agent","args":["acp"]}` 和 [Zed 的单条 agent_servers](https://zed.dev/docs/ai/external-agents) 写法。粘贴只填入草稿。手动填写和粘贴创建的自定义连接均默认关闭笔记工具。环境变量与凭据应留在本机助手配置中。参数不会展开变量或路径缩写，每次启动最多 32 项。超限和无效参数会使整条连接无效，避免漏掉某个参数后启动。
2. 保存后打开「启用连接」，点击「检测连接」。新连接默认关闭。检测用独立临时目录和空工具列表，不发送笔记或问题。第三方程序本身可能访问网络。仅添加可信的程序。
3. 支持账号查询的程序可以报告登录状态，账号标签只显示在本次检测中，不写入偏好。明确未登录时不会创建会话。提示登录时，按助手给出的方式操作。只在用户点击支持的登录按钮后发起程序认证。需要终端或环境变量的程序，在本机配置后重新检测。普通检测不会代替用户批准工具请求。修改本机助手的启动命令后会重新检测，旧命令的迟到结果不会替代新配置。
4. 到「对话设置」选默认模型，或在某次对话里切换。按助手实际报告的模型名展示，可用原始模型 ID 搜索。未提供模型列表时用程序默认值。停用或删除当前连接后需要重新选择，避免把下一条笔记交给其他提供方。
5. 默认协商 [ACP v2 预览版](https://agentclientprotocol.com/protocol/v2/migration) 或 v1。程序拒绝新版握手时，勾选「仅使用 ACP v1」再试。支持按参数创建多条配置，上限 64 条。多个实例如果指向同一程序的默认登录目录，仍可能共享该程序的账号。使用程序自身支持的 profile 参数区分账号。
6. 「允许使用笔记工具」决定要不要提供相的工具。还需程序声明对应的 MCP 能力。OpenClaw 默认关闭。关闭工具不影响你主动发送的文字和材料，也不限制第三方程序本身的权限。需要单次授权的操作显示在输入框上方，可选择拒绝或仅允许这一次。

官方目录为只读。原生条目仅生成本机可执行文件名，npm 和 Python 条目使用固定版本与离线参数，依赖需要提前在本机可用。读取目录和保存模板不会自动安装、更新或运行程序。目录中没有适用启动方式的条目会被过滤。没有兼容对话协议的终端工具需要另配适配器。Amp 和 ZCode 需要第三方桥，添加前会标明来源。ZCode 使用 `zcode-acp-server`，Rovo Dev 需要支持 `rovo acp` 的版本。这三个模板默认关闭笔记工具。Grok 走本机 Grok Build CLI。没有复刻外部应用的私有 SDK、账号或仓库管理功能。

### 用模型服务

| 协议 | 模板 | 连接时做什么 |
|---|---|---|
| Chat Completions | OpenAI 兼容、OpenRouter、xAI、Groq、Mistral、DeepSeek、Moonshot、通义千问、智谱、Z.ai、MiniMax、火山方舟、硅基流动、Ollama、LM Studio、Magpie | 用服务的兼容接口。自建网关可改基础地址。 |
| Responses | OpenAI Responses | 使用 Responses 输入、推理强度和流式事件。 |
| Messages | Anthropic | 使用原生消息、图片块和流式事件。 |
| GenerateContent | Google Gemini | 使用原生内容、图片、流式输出和用量。 |

用名称、地址或协议搜索模板，例如输入 Messages 可找到 Anthropic。先确认地址和协议，再保存当前配置的密钥并获取模型。远程服务使用独立密钥，本机回环地址可留空。模型列表不可用时可手填模型 ID。部分服务需要用一条短请求验证指定模型，该请求可能计费。切换提供方之前核对服务地址。测试和会话都按配置的协议发送。

同一品牌在不同地区的密钥和模型列表可能各自独立。选择与账号一致的端点。相不会跨地区重试。新增模板使用 [MiniMax 国内](https://platform.minimaxi.com/docs/api-reference/text-openai-api)和[国际](https://platform.minimax.io/docs/api-reference/text-openai-api)、[阿里云新加坡](https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope)、[Z.ai](https://docs.z.ai/api-reference/introduction) 和[火山方舟](https://docs.volcengine.com/docs/ark/compatible-with-openai-sdk?lang=zh)公布的 Chat Completions 接口。

### 回答、计划和子任务

- 在对话里输入 `/plan` 整理步骤或 `/recap` 回顾会话。计划由已收到的步骤计算进度。等待授权时只收起详情，进度与当前步骤保留。点标题可展开，插入笔记时保留勾选状态。
- 在启用 ACP 的会话里先发一条普通消息。如果助手公布了[原生命令](https://agentclientprotocol.com/protocol/v2/slash-commands)，下一次在输入框开头键入 `/` 就能看到标有「当前助手」的候选。选中只会填入命令。比如提供方也有 `/plan`，选择它会填入 `/acp:plan`，发送时程序收到 `/plan`。切换会话、连接或权限后，旧命令不能直接调用。命令列表不写入历史，重开应用后等助手重新公布。
- 使用真正的 Markdown 表格，表头和分隔行齐备后逐行显示。明确标成代码的示例保留代码语义。助手修订同一条消息时，替换相应正文或推理内容，避免把更正追加成第二份回答。
- 工具和子任务的状态取决于提供方上报。完成一次分派与子任务执行完毕是两个事件。父任务正常结束时允许受支持的后台子任务继续回传，停止和失败后则收尾。没有终态的记录保留为未报告。
- 笔记授权、图片、模型选择、推理强度、计划、子代理以及原生续聊均按实际能力提供。修改启动程序、参数、协议版本或工具策略后，原能力缓存失效，旧会话标识不会送给新的程序。

## 设计与验收依据

### 开工五问

**效果**　用户可以在一个笔记助手里选择已配置的模型服务、本机助手或 ACP 程序，知道可用能力与下一步，切换时保留会话与草稿。

**功能**　扩展现有设置、配置归一、已有请求和流式归并通路。代理可从常用名单和 ACP 目录选取，也可手动指定本机程序与逐项参数。模型服务按明确协议处理连接、模型、问答和流式输出。

**保持不变**　不读取其他应用的登录文件，不在首次打开时自动安装、运行新程序或启动登录。现有用户配置、模型选择、按实例隔离、密钥串、授权检查、笔记回写确认和默认关闭的委派保留。窗口与仓库管理不进入笔记助手。

### 症状、机制与不变量

改造前有六种内置助手和三个通用模板，HTTP 路径一律拼接 Chat Completions。新增一个名称无法改变请求格式。已填写、可用、已授权和支持某项能力是四件不同的事。每一个请求的目标、协议与实例必须保持绑定。未识别的协议不出站。由实际握手、响应与终态决定可用功能和完成情况。缺失账号、缺少程序和配置无效分别反馈，切换目标不能把前一实例的结果写到后一实例。

### 同类扫描

| 判据 | 对照位置 |
|---|---|
| 本机、ACP、模型和会话 | `agent-defs.ts`、`agents.ts`、`acp-registry.ts`、`acp-probe.ts`、`acp-chat.ts`、`assistant-agent.ts`、`acp-route.ts`。内置 CLI 独立探测，通用入口原有 16 实例上限。 |
| 协议、路由和重试 | `config.ts`、`provider.ts`、`stream.ts`、`src/main.ts`、`electron/{preload,main}.ts`、`electron/ai/service.ts`。测试连接与流式、非流式、返回 JSON 的流式请求三个分支必须使用相同协议。 |
| 流结束与保存 | `electron/main.ts`、`electron/preload.ts`、`electron/ai/stream-delivery.ts`、`ai-live.ts`、`ai-batch.ts`。桌面实测遇到 invoke 回执先于最后一个 send 事件，页面收起后漏存最后一项进度。所有流式提供方共用按请求隔离的结束确认。 |
| 设置和用户入口 | `ai-config.ts`、`ai-providers.ts`、`ai-agents.ts`、`ai-acp.ts`、`assistant-model-picker.ts`。已有配置、能力缓存和设备保存入口。 |
| 原生斜杠命令 | `acp-chat.ts` 处理 [v1 会话通知](https://agentclientprotocol.com/protocol/v1/slash-commands)与 [v2 创建和恢复会话的结果](https://agentclientprotocol.com/protocol/v2/session-setup)。`stream.ts` 只传元数据，`ai-batch.ts` 保留当前会话能力，`assistant-rows.ts` 与原有技能共用输入框菜单。 |
| 参考产品 | [T3 Code 安装与提供方](https://t3.codes/docs/install)、[通用 ACP](https://t3.codes/docs/providers-acp)、[Orca 结构化对话](https://orca.dev/docs/agents/native-chat)、[Orca 终端目录](https://orca.dev/docs/agents/supported)、[官方 ACP 名录](https://agentclientprotocol.com/get-started/registry)。区分能与笔记对话的程序、只能驱动终端的工具与需要额外桥接的服务。 |

### 状态与事件

| 原状态 | 输入 | 迁移 |
|---|---|---|
| 未选择 | 选模板、搜索、预览 | 仅本地草稿，不运行、不写钥匙串 |
| 配置草稿 | 用户保存 | 保存一条独立配置，程序启用遵循显式开关 |
| 已配置 | 用户发起测试 | 用当前协议与实例探测，不向其他目标重发 |
| 探测中 | 切换实例、改目标、停用再启用、删除 | 仅当请求对象仍是当前检测且命令指纹匹配才同步界面和偏好。相同命令再次启用也不能复活旧的检测结果 |
| 收到认证状态 | 已登录、无需登录或状态未知 | 继续尝试建立空会话。账号标签只保留在此次检测中 |
| 收到认证状态 | 明确未登录 | 保留登录指引，不自动登录和创建会话 |
| 自定义草稿 | 粘贴启动配置 | 仅解析单个命令。无法无损保存的参数直接拒绝，忽略多余启动参数的旧行为已移除。已有连接拒绝原地粘贴覆盖 |
| 已握手 | 新会话或恢复 | 只采用该实例报告的模式、模型与能力 |
| 会话建立中 | 收到指令列表 | v1 等最终会话 ID 确认归属；v2 取创建或恢复结果。同一批数据中响应后的通知仍按接收顺序生效 |
| 会话可用 | 根会话更新了指令列表 | 用完整列表替换，空数组清空。元数据不会标记问题已接受。子会话和其他实例不影响当前列表 |
| 指令草稿 | 用户发送 | 当前会话、路由、权限和命令仍有效才发出。保持首个文本块的命令前缀，材料继续走上下文。无效时给出行内提示并保留草稿 |
| ACP v2 等待 | 收到 messageId 回执或首次空闲 | 回执只表示请求已被接收。没有活动的空闲不结束本轮 |
| ACP v2 运行中 | 收到 requires_action 或问题卡 | 等待当前会话答复，单次授权由用户选择。无合法目标、已取消或超时的请求一律拒绝 |
| ACP v2 活动后空闲 | 有本轮回执 | 检查终止原因。按消息 ID 合并追加和修订，忽略旧会话回放。只有成功完成才保留在途子任务 |
| 流式请求 | 收到结果或同通道的结束标记 | 两者都到达才落定该轮。使用独立请求序号，交错到达不会跨轮唤醒。启动前失败或无法发标记时直接返回原结果，无延时重试 |
| 请求中 | 错误、取消、结束、断流 | 复用现有分类、取消和历史提交规则，未完成流不能当成成功 |
| 目录可见 | 选择第三方条目 | 展示来源、启动方式和参数，由用户决定是否落为本机实例 |

### 减法选择

复用 ACP、原有 CLI 与网络传输。各提供方共用配置、事件归并和授权通道。模板只描述如何启动，程序能做什么由握手与实际结果决定。

### 验证范围

隐藏 Electron 验证使用独立目录。未打包的测试入口会令本机服务监听系统分配的回环端口，设置和主、子调用共用实际绑定值。日常启动和打包版本仍固定使用原端口，端口不可用时不会给其他进程发本轮授权。

`node --test "tests/ai-*.test.ts" "tests/assistant-*.test.ts"` 验证协议、配置、模型选择、历史和事件归并。构建测试版渲染器和 Electron 后，`checks/probe-assistant-connections.mjs` 点测设置、刷新及迟到回执，`checks/probe-assistant-acp.mjs` 与 `checks/probe-assistant-v2.mjs` 用本地进程验证 IPC、模型传递、授权、计划、表格和续接，`checks/probe-assistant-http.mjs` 用本地 HTTP 服务验证四种请求格式和流式终态。这些场景不需要外部账号，不能证明某台设备上的第三方程序已安装、已登录或具备对应权限。

协议参考见 [ACP v1 认证](https://agentclientprotocol.com/protocol/v1/authentication)、[ACP v2 认证](https://agentclientprotocol.com/protocol/v2/authentication)、[ACP v2 会话](https://agentclientprotocol.com/protocol/v2/session-setup) 与 [ACP 目录](https://agentclientprotocol.com/get-started/registry)。
