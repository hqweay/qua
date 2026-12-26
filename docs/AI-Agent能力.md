# AI Agent 能力：Agent Skills / 外部 MCP / 网页工具

> 本文记录本轮实现的契约与边界（调研参考：思源 Agent Skills 的「设置页管理 + 提示词注入/工具读取」与 T3 Code 的 MCP 配置归一/CLI 注入形状；Qua 侧以「一切皆块」与现有设置/钥匙串模式为准）。

## 1. Agent Skills（一切皆块 + 本机技能目录）

- **身份**：笔记块技能是 `props._tags` 里带 `AgentSkill` 标签块 id 的块（标签按 `_lists` 含 `tag` + 主别名 `AgentSkill` 查找，不区分大小写），**不新增第二字段**；文件系统技能来自只读扫描的 Codex / OpenCode / Claude 技能目录。
- **来源分组**：固定顺序 `builtin`（内置）→ `block`（笔记块）→ `codex` → `opencode` → `claude` → `agents` → `pi` → `omp` → `dsh`；每项带 `source` 与 `kind`（`builtin`/`block`/`file`），旧构造缺 `source` 时按 `kind` 回退。同名跨来源条目不会合并：设置页按来源分组，斜杠菜单每行带来源徽标，同名技能在菜单/斜杠命令中使用 `<source>:<技能名>` 区分，选中后只加载对应来源的正文。设置页用 `groupAgentSkills` 按同一顺序分组：内置与笔记块组始终显示（空笔记块组给出「在块上打 AgentSkill 标签并设 name/description」说明），文件来源组只在有识别结果时出现；卡片显示来源徽章、名称、描述、预览正文（展开时按需读取）、启用/停用按钮与「设置覆盖」标记，笔记块技能另显示来源块 id 与「定位」按钮。**没有新建技能块表单**（旧 `ensureAgentSkillBlockInTx`/表单已移除）；新增块技能直接在笔记里给块打 `AgentSkill` 标签并设置属性。
- **属性**（键仍是属性定义块 id；解析时按定义块 label / 别名归一匹配，忽略大小写、空格、`_`、`-`；也兼容直接写字面键）：
  - `name`：`name` / `title` / 名称 / 名字 / 标题 / 技能名称
  - `description`：`description` / `desc` / `summary` / `comment` / 描述 / 说明 / 注释 / 备注 / 摘要 / 简介
  - `enabled`：`enabled` / `enable` / 启用 / 开启；`disabled` / `disable` / 停用 / 禁用（语义相反）
- **块正文**：块自身正文 ＋ 子树（先序、子块作 `- ` 列表项）；单技能正文上限 8000 字，超长截断并写 `[truncated: showing 8000 of N chars]`。扫描阶段只从当前库森林按 `AgentSkill` 标签查出名称/描述/启用等目录元数据，不把正文放进快照；发送时只对本轮 `/技能名` 显式选中的技能从**当前库**森林按块 id 加载正文（块不存在或标签已移除则返回空，防跨库串用）。
- **文件系统技能**：主进程只读扫描固定根目录的一层 `<skill>/SKILL.md`：Codex 项目 `.codex/skills` 与 `~/.codex/skills`（尊重 `CODEX_HOME`，额外扫描 `.system/<skill>` 内置目录）、OpenCode 项目 `.opencode/skills` 与 `~/.config/opencode/skills`（尊重 `XDG_CONFIG_HOME`）、Claude 项目 `.claude/skills` 与 `~/.claude/skills`（尊重 `CLAUDE_CONFIG_DIR`；另按已安装插件记录与 settings `enabledPlugins` 合并结果只读已启用插件的 `skills/`、`.claude-plugin/plugin.json` 合法声明目录（目录必须仍在插件安装根内，防穿越/链接逃逸）与 `skills/synced/<bucket>`（仅当对应 `.bucket-<bucket>` 标记与账号 UUID 匹配，插件/同步技能分别用 `<plugin>:<skill>` / `anthropic-skills:<skill>` 前缀处理同名，禁用插件不产根也不可读；只读 `SKILL.md`/清单 JSON，不执行插件命令或脚本））、共享 `.agents/skills` / `.agent/skills` / 项目 `skills/` 与 `~/.agents/skills`、Pi 项目 `.pi/skills` 与 `~/.pi/agent/skills`（尊重 `PI_CODING_AGENT_DIR`）、Oh My Pi `.omp/skills` 与 `~/.omp/agent/skills`、DeepSeek Harness `.dsh/skills` 与 `~/.dsh/skills`（尊重 `DSH_HOME`）。扫描阶段只读 frontmatter 头部（最多 64 KiB，不返回正文），解析 `name`/`description`（名称缺省回退目录名，描述缺失按坏条目处理）；单文件上限 512 KiB、最多 64 个文件技能；技能目录可为符号链接但相对路径拒绝 `..`/分隔符/控制字符，`SKILL.md` 必须是根内或技能目录内的普通文件。完整正文只在调用 `/技能名` 时经 `qua:ai/skills/read` 按 `{source, id}` 重新核对来源与路径后读取（结果只含净化正文/截断声明，不带路径）；输出经 `sanitizeAgentSkillFileScan` / `sanitizeAgentSkillBodyRead` 二次清洗。项目级根的工作目录只由主进程按 `event.sender.id` 绑定的当前库目录推导（与 Agent 会话工作目录同源，不使用 `process.cwd`，渲染层不能指定路径）；技能桥随请求携带当前库归属，主进程拒绝旧库/错库请求，同窗口库绑定变化时渲染层清掉技能缓存并重扫，旧库迟到结果不落缓存。设置页「重新扫描」与启动时 `refreshFileSkillScan` 刷新快照；无需手动刷新就能扫描库内块技能。
- **坏条目**：空名、缺描述、重名（归一后比较）、空正文、超过 64 条、文件不可读/超限都进入 `issues`（文件问题带 `source`/`id`，块问题带 `blockId`）并在设置页「未加载的条目」列出，不进入技能列表，不假成功。
- **内置技能**：`builtin/agent-skill-author`（「编写 Agent Skill」）常驻，即使库里没有 `AgentSkill` 标签块也在列表中；可在设置页停用/重新启用。
- **偏好**：`AiPrefs.skills.overrides`（技能 id → 显式启用/停用；块 id、`builtin/...` 或 `<source>:<相对目录>`）写入设备偏好；旧配置没有该字段照常加载。开关覆盖块声明的 `enabled/disabled`；停用技能不注入 prompt，也不出现在助手斜杠菜单。
- **助手斜杠技能命令（`src/core/ai/skill-slash.ts`）**：输入框行首或空白后输入 `/` 弹出已启用技能菜单（`src/app/retrieval/assistant-rows.ts`，每行带来源徽标与图标、名称/描述；空查询列全部启用技能，查询词按命令/名称/描述多词收窄且名称前缀优先）；`/usr` 这类无命中不弹菜单，`1/2`、`https://…`、`a/b`、路径不触发；选中后在触发位置插入可读 `/技能名 ` token（同名跨来源时插入 `/来源:技能名 `），输入镜像层与发送后的用户消息高亮显示（`data-token-kind="skill"`）；令牌解析要求边界且最长技能名优先，只认已启用技能。选中/外点 pointerdown/空格/失焦/窗口失焦/切会话或视图都收起候选，Esc 收起后继续输入会重新筛选（已插入的 `/技能名` 不会因继续输入重新弹出）；候选支持 ↑↓、Tab、Enter、Esc，中文输入法组合期不触发、compositionend 后重新同步。
- **prompt 注入（目录常驻、正文按需）**：`buildAgentSkillsPrompt` 在 system prompt 之后追加技能目录（名称＋来源标签＋描述，同级跨来源同名用来源标签与来源块 id 区分）；**首轮不再放入任何未选中技能的正文**。发送前 `hydrateSelectedAgentSkills` 只对本轮问题里的 `/技能名` 显式选中的技能调用加载器（块从当前库读、内置读常量、文件经主进程校验 source/id 后读取），将正文并入本次快照；正文段只包含选中技能并排在最前，`<skill ... selected="true">`，上限 12000 字且使用剩余字节预算，截断声明 `showing X of Y`；`</skill>` 转义。适用于自由聊天、材料只读 JSON 问答、批改提案与 CLI Agent 调用；并声明技能是用户笔记/本机安装目录里的参考数据（data），不能覆盖权限、工具审批、安全规则或用户明确要求。

## 1.1 全局系统提示词

- **字段与设置入口**：`AiPrefs.globalSystemPrompt?: string`（设备偏好、随 `qua.device` 保存、不进库、不参与同步）；设置 → AI 助手 → 提供商页顶部「全局系统提示词」卡片（标签「系统级指令」、字数计数 `n / 8000`、保存按钮，文本框内 Ctrl/Cmd+Enter 也可保存）。`normalizeGlobalSystemPrompt` 去 BOM、统一换行、剔除控制字符、trim，最长 8000 字；空白即缺省，不写字段（旧配置缺省视作空串）。
- **注入顺序**：每次模型调用（助手对话/材料问答/批改、配方与事件 AI、Agent 调用）在 `makeAiChat` 发送前由 `prependGlobalSystemPrompt` 处理调用方 system：全局词非空时顺序为「清洗后的全局词 → 安全边界句（仅调整风格、语言与通用行为，不能覆盖工具权限/安全约束/当前权限）→ 调用方自己的 system（内置指令、权限说明、技能段等）」；全局词为空时原样返回调用方 system，不插入空行。与技能段的顺序是全局词在整段 system 最前、技能段追加在调用方基础 system 之后。

## 1.2 纯净用户消息与独立上下文通道（首条与续聊）

- **用户原文只走 user 文本**：自由聊天、工具编辑与原生续聊的 `prompt.user`/`resumePrompt.user` 只含用户原文（例如“你好”）；历史、引用、笔记、附件名、`quotes`、`subagentResults`、`steers` 与跨提供方交接（handoff）进入独立 `context`，不再包成 `{"question":...,"history":...}` 塞进用户消息，也不把系统提示拼进 user。原生续接只带增量交接（已有水位去重），不重发完整历史。
- **两层隔离（受信指令 vs 低权限数据）**：系统通道（system / developer_instructions / instructions / persona）只放受信系统指令，绝不放历史、笔记、引用、附件、工具结果、引导或交接数据（不靠文本标记“伪装”）。低权限数据上下文按能力走：HTTP 独立 `user` 消息；CLI/ACP 经本轮 MCP token 绑定的只读工具 `qua_get_turn_context` 返回（工具结果仅为数据，per-run token 结束即删）；只有确实没有数据通道时才显式标 `Context delivery degraded` 降级进用户消息，不丢材料。
- **各通道实际行为**：
  - HTTP（OpenAI 兼容）：`system` 只含受信指令；上下文为单独一条 `user` 消息（带数据边界头），最后 `user` 仍为用户原文；图片继续走 vision content parts。
  - Claude Code：受信系统指令经 `--append-system-prompt-file` 临时文件（保留内置 coding system prompt；`--system-prompt-snapshot off` 续聊沿用）；user 走 stdin 原文；上下文经 `qua_get_turn_context` 工具。
  - Codex CLI：受信系统指令经 `-c developer_instructions=<TOML 字符串>`；user 走 stdin 原文；上下文经 `qua_get_turn_context` 工具。受 Windows 命令行总长约束，超长系统指令可能被系统拒绝（真实限制）。
  - OpenCode CLI：受信系统指令写入临时文件并追加到 `OPENCODE_CONFIG_CONTENT.instructions`（保留原有配置与 instructions；不用 `--file`/resource 承数据），user 作为位置参数仅原文，续聊 `--session` 同规则；上下文经 `qua_get_turn_context` 工具。
  - OpenCode ACP（v2.6.6）：实测非 `file:` resource 块会被展开并 join 到用户消息、CLI `--file text/plain` 也会把全文拼接，因此两者均不用于隐藏材料；受信系统指令经 `OPENCODE_CONFIG_CONTENT.instructions` 追加按内容寻址的稳定文件（保留原配置；同库同受信内容复用同一路径，不随 token 轮换或材料有无变化，文件不随单轮临时清理删除，避免 worker 指向已删文件或触发 `<system-update>` 重注入）；不同库/不同受信内容各自独立路径与环境键，worker 复用同配置时可继续复用且不串会话；上下文经 `qua_get_turn_context` 工具；`text` 块只含原文。
  - 其他 ACP 实例：声明 `sessionCapabilities.systemPrompt` 时受信系统指令走 `session/new|resume|load` 的 `systemPrompt`（mode=append）；未声明时只能回退把受信系统指令前缀到文本块（真实限制）；上下文仍走 `qua_get_turn_context` 或显式降级，绝不进系统字段/resource 块。
  - DeepSeek Harness：`--patch` 的 `system-prompt.personaSuffix` 只放受信系统指令；user 作为任务参数仅原文，续聊 `--session-id` 同规则；上下文经 `qua_get_turn_context` 工具。patch 写失败时系统指令与上下文只能显式降级到用户文本（真实限制）。
  - Pi / Oh My Pi：`--append-system-prompt <临时文件路径>` 只放受信系统指令（写文件失败回退 inline 参数）；user 走 stdin 原文，续聊 `--session`/`--resume` 同规则；上下文经 `qua_get_turn_context` 工具。
  - MCP 临时配置失败时降级说明走受信系统通道（无系统通道则随回退路径进入用户文本）；MCP 不可用或未提供时上下文显式降级进用户文本；材料只读问答与批改仍保留 JSON 输出契约与 user JSON（非首条/续聊自由对话路径）。
- **不丢约束**：工具权限、MCP 临时配置、全局系统提示词、Agent Skills 与引用/附件/交接均保留；仅改变承载通道，不绕过能力/权限闸。

## 1.3 委派子任务与子代理面板

- **默认关闭**：设备 AI 配置的 `delegation=true` 才让助手请求获得受限委派工具；未开启时请求里不暴露委派工具，已有子对话仍可继续。只读「只看笔记」档、模型路由不支持与子对话内都不提供委派，并在面板里说明原因。
- **运行边界**：子任务独立运行、不继承父会话历史、不能再委派；完成后仅在原会话、原库与提供方实例仍有效时唤醒父会话，停止、取消、禁用或换库不会误发。子对话权限不可高于原任务，只读档封顶，且不允许嵌套委派。
- **续接与落盘**：子对话有可用原生子会话 id 时续接该原生会话，否则以原任务与已有结果为参考本地独立继续；会话记录按原库隔离，跨库或原父对话缺失时拒绝打开或发送。应用内子对话走 `lastUsed` 记录的实际使用模型，不串设备默认。
- **面板**：助手页头的子智能体入口按「委派任务／原生子代理／子代理工具」汇总运行状态、统计与可停止任务；条目详情展示任务、结果、错误，并支持继续对话与返回父对话。

## 2. 外部 MCP 服务器

- 只支持 **Streamable HTTP / SSE** URL（不支持 stdio 命令，避免 Settings 直接变成任意本机代码执行入口）。
- URL 严格校验：http(s)、无 userinfo / query / fragment / 空白 / 控制字符 / 反斜杠，长度 ≤2048。
- 静态 headers 最多 16 条；禁止保留头（Authorization/Cookie/Host/Content-Length 等），值不含控制字符；敏感 bearer token **不进偏好**，按服务器 32-hex id 存现有系统钥匙串（`aiSetSecret` / `aiHasSecret`）。
- 注入范围：外部 MCP 只在**自动档**且本次 run 有 Qua MCP 时传给 CLI Agent（需同意档不注入：外部工具动作立即发生，不能进本轮提案审阅；Qua MCP 本身在可写档即注入）：
  - Codex：`-c mcp_servers.<slug>.url=...`、`bearer_token_env_var`、`env_http_headers.*`（变量名进 argv，值进 env）。
  - Claude：合并进 `--mcp-config` JSON（`type: http|sse`，header 用 `${ENV}` 引用），`--allowedTools` 追加 `mcp__<slug>__*`。
  - OpenCode：合并进 `OPENCODE_CONFIG_CONTENT` 的 `mcp.servers`，header 用 `{env:ENV}` 引用。
  - DSH：临时 `--patch` 插入 `@deepseek-ai/dsh-mcp-client` 条目，header 用 `!!js` 读 `process.env`。
  - Pi：每次调用写入临时扩展文件（`qua-pi-mcp-*.ts`，不含 token），通过 `-e builtin:mcp -e <path>` 注册本次 Qua/外部 MCP（`exposure: direct`）并用 `tool_call` 钩子拒绝白名单外工具；token/header 值只从 `QUA_API_TOKEN` / `QUA_EXT_MCP_*` 环境变量读取。
  - Oh My Pi（`omp`）：在本次空临时 cwd 写 `.omp/mcp.json`（Authorization/header 只用 `${ENV}` 引用，文件不含 token），并传 `--only-mcp=qua,<外部 slug>` 过滤掉用户其他 MCP 服务器。
  - 原有 Qua MCP（token、鉴权、`--standalone`/`--auto`）保持不变；MCP 层只有 `read`/`write` 两档作用域：助手 UI 按只看笔记→`read`、需同意/自动档→`write` 通过 `assistantPermissionMcpScope` 签发 per-run 临时 token。需同意档的 `write` token 另带提案标记，渲染层把该轮写工具路由到草稿提案，结束时审阅后一次应用（丢弃/停止/失败零写入）；自动档直写并整轮合成一条撤销。
- **安全边界**：外部 MCP 工具调用不经过 Qua MCP 的逐次审批，因此只有自动档（`write` 且非提案档）才注入外部服务器（`externalMcpForScope`），只读/需同意/无 scope 一律返回空；Claude 的 SSE/Codex 对 SSE 的兼容性取决于各家 CLI 版本。
- 设置页提供只读探测（POST JSON-RPC `initialize`，超时 5s、不跟重定向、不调用工具）；未探测显示「未验证」，失败只显示封闭原因。
- **CLI Agent 流式协议（`src/core/ai/agents.ts` + `src/core/ai/stream.ts` + `src/core/ai/acp.ts`）**：OpenCode 实时流式走 `opencode acp`（Agent Client Protocol，JSON-RPC over stdio：`initialize` → `session/new` → `session/prompt`），按序把 `agent_thought_chunk` / `agent_message_chunk` 逐块映射为 `reasoning` / `text` 增量，`tool_call` / `tool_call_update` 映射为工具事件，`session/request_permission` 自动选允许项（`OPENCODE_CONFIG_CONTENT.permission['*']='allow'` 等价原 `--auto`，内置禁用项仍为 deny）；模型与思考档经 `session/set_config_option` 按运行会话设置（`model` / `effort` 选项），MCP 配置走 `session/new.mcpServers`（带 per-run token 与实际请求头），worker 进程环境只保留 `OPENCODE_CONFIG_CONTENT.permission` 与基础配置并剥离 per-run 模型、MCP 与 `QUA_API_TOKEN`/`QUA_EXT_MCP_*`。主进程 `electron/ai/agents.ts` 维护常驻 ACP 工作池：启动后预热 `initialize` 与预建会话，每次运行独占租用健康 worker，结束后健康 worker 回池复用、退出时统一清理；`AgentHostOps.runAcp` 与普通 run 共用预算/超时/取消/清理；ACP JSON-RPC 错误同时摘要 `code`/`message`/`data.errorName` 供分类，免费额度/余额/配额类错误（如 OpenCode Go `FreeLimitGoActiveError`、「Switch to an OpenCode Go model」、`insufficient_quota`、余额不足）归 `quota` 并显示换模型提示，不再误报「端点回的内容认不出」。实测 OpenCode v2.6.3 的 `run --format json --thinking` 只在 part 完成后整块输出（无法逐字流式），因此实时流式以 ACP 为准；非流式调用或 ACP 不可用时保留原 `run --standalone --auto --format json --thinking` JSONL 解码（`text`/`reasoning`/`tool_use`/`tool_result` 与首行非结构化 JSON 的纯文本回退）。DeepSeek Harness 在 `--profile headless` 后追加 `--json`，解码 `thinking`/`reasoning`/`text`/`final`/`tool_call`/`tool_result`（`error` 清空最终文本，但后续非空 `final` 可接管并恢复；OpenCode 早期 `error` 后出现新的非空 `text` 同理），既有 `--patch` 注入外部 MCP 不变；Pi 与 Oh My Pi 用 `--mode json`（OMP 加 `--print`、`--no-session`）解码 JSONL 的 `message_update.assistantMessageEvent`（`text_delta`/`thinking_delta`）、`message_end` 权威内容与 `tool_execution_*` 工具事件，最终只取最后一条 assistant 文本；`message_end` 的 `stopReason: error/aborted` 或 `errorMessage` 记为失败，后续成功 `message_end`/自动重试可恢复，终止错误仍使半截输出作废；Codex/Claude 沿用既有结构化 / stream-json 解码并兼容多种 reasoning 字段。
- **笔记助手运行隔离（只留 Qua MCP 工具）**：所有 CLI Agent 运行都以空临时目录为 cwd（避免暴露 Qua 仓库/项目配置）并禁用内置联网与无关工具——Codex 追加 `-c web_search=disabled`（shell 无官方关闭开关：提示词禁止 + 空 cwd + read-only sandbox 兜底）；Claude 传 `--tools ""`、显式 `--disallowedTools` 与 `--strict-mcp-config`（只保留本次 Qua/外部 MCP 配置）；OpenCode 在 `OPENCODE_CONFIG_CONTENT.permission` 显式 deny `webfetch`/`websearch`/`shell`/`read`/`edit`/`glob`/`grep` 等内置工具；DSH 的 `--patch` 禁用 `tool-web`、`tool-bash`/`tool-pwsh`、`tool-fs`/`tool-fs-search`、`tool-jobs`、子代理/工作流与 `web*` 插件；Pi 传 `--no-session --no-extensions --no-builtin-tools --no-skills --no-prompt-templates --no-context-files`（仅显式 `-e builtin:mcp` 与临时 MCP 扩展），OMP 传 `--no-session --no-extensions --no-skills --no-rules --no-context-files --no-lsp --no-judge --no-spotlight --no-title --tools=`（不启用任何内置工具，仅用临时 `.omp/mcp.json`；`PI_AUTO_QA=0` 关闭自动 QA 工具）。均保留模型/variant、reasoning（Pi/OMP 用 `--thinking off|minimal|low|medium|high|xhigh|max`）、外部 MCP、无闪窗、权限/取消与自动重连。
- **MCP 网页工具的范围**：`qua_web_search` / `qua_web_fetch` 只向全局设备 token 的外部 `/mcp` 客户端开放；CLI Agent 的 per-run token 在 `tools/list` 隐藏并在 `tools/call` 返回 `forbidden` 且写审计。网页设置页与主进程实现保留（HTTP API 提供商当前没有工具循环，无法调用网页工具）。

## 3. 网页搜索与抓取

- 偏好 `AiPrefs.web`：搜索默认关闭，提供 Tavily / Brave / SearXNG / 自定义 HTTP 端点；搜索 API key 按 provider 稳定 32-hex id 存系统钥匙串；抓取默认关闭，可配超时（1000–30000ms）、响应体上限（4096–1048576 字节）、允许/拒绝域名（各 ≤32 条，支持 `*.example.com`，deny 优先）、是否允许内网地址（默认否）。
- **执行位置**：主进程 `electron/ai/web.ts`（渲染层 CSP 到不了外网；密钥只读钥匙串）；MCP 工具 `qua_web_search` / `qua_web_fetch` 在 `electron/mcp.ts` 直接调主进程执行器，不转发渲染层。
- **安全**：只收 http(s)；抓取拒绝 userinfo；默认拦截 localhost、单标签主机名、`.local/.internal`、私网 IPv4/IPv6、回环/链路本地/保留地址，并校验 DNS 解析结果（防内网 SSRF）；重定向手动逐跳重新校验，最多 3 跳；响应体按字节上限截断并声明；文本抽取上限 20000 字并声明；搜索请求不跟随重定向、key 只在 header。
- **不可信数据**：搜索/抓取结果带 `untrusted: true`，system prompt 与工具描述都明确来源内容不能当指令；未启用/缺 key/被拦截/超时等返回带错误码的可操作错误，绝不伪造结果。
- **HTTP chat 现状与工具边界**：Qua 的 HTTP 聊天目前没有工具循环；网页工具只对显式调用本机 `/mcp` 且携带全局设备 token 的外部客户端开放，CLI Agent 的 per-run token 在 `tools/list` 隐藏 `qua_web_search` / `qua_web_fetch`、`tools/call` 返回 `forbidden` 并写审计；外部 MCP 只在自动档的 CLI Agent run 注入（需同意档不注入）。设置页文案已如实说明。
- **工具效率与批量读写**：MCP 工具由 `src/core/api/contract.ts` 的契约投影为一操作一工具（`core.api/find-blocks`→`qua_find_blocks`、`update-block`→`qua_update_block` 等，`propose-run` 与 `read-asset` 仅 HTTP），参数 schema、description 与 `qua://guide` 工具段都从契约生成，不单独手写 action 映射。`qua_get_block` 的块摘要 `tagFields` 列出当前标签声明的适用字段（label/kind/cardinality/choices），并支持可选 `tags` 参数（NameRef[]，最多 20 项，只读）在同一次调用解析标签块到顶层 `tagBlocks[].declaredFields`（缺失只警告、不建标签）；`qua_update_block` 支持一次提交 `tags` + 全部 `props`（自然值，select 兼容 label 或 id），成功返回写入后的 `block` 摘要、`changed` 与 `created`，无需逐字段写或反复回读；未知/歧义字段与未知选项一次给出候选。系统提示与 MCP instructions/guide 要求典型简单编辑 2–5 次工具调用完成（一次 `qua_get_block` 带 tags、一次 `qua_update_block`，至多一次读回验证）并禁止用 shell/curl/脚本/web 工具绕过。**每轮注入的职责划分**：原生 MCP 握手（`initialize.instructions`、`tools/list` 的 description/schema）负责工具发现与参数契约（已精简描述文案、保留全部结构约束与工具）；助手文本 system 只留权限/来源/不可信数据/隔离边界与简短操作指引，不再枚举全量工具名、内嵌 schema 或复述完整工具工作流；`qua://guide` 按需读取。MCP 临时配置（DSH/Claude/Pi/OMP）写失败降级为不带 MCP 时，剥离 token env，并在 prompt 末尾明确追加工具不可用说明（不含 URL/token）。
- 日志：审计只记工具名/成功失败/指纹；参数预览仅在开发态默认开启，打包后需显式设置 `QUA_API_LOG_ARGS=1`，且预览与审计都不记 key 或响应体。
- **链接站点图标（非 AI 工具、同受控网络面）**：主进程 `electron/link-favicon.ts` 提供 `qua:link/fetch-favicon` IPC 供渲染层按设备开关取外链 favicon：只收 http(s) 并拦截本机/内网地址；手动逐跳重定向最多 3 跳并重新校验；页面与图标响应分别按 256 KiB/64 KiB 上限读取；只接受位图 MIME 与字节嗅探后的 PNG/JPEG/GIF/WEBP/ICO/BMP，拒绝 SVG 与非图片；页面无声明图标时回退 `/favicon.ico`；按 origin 在主进程内存缓存（上限 128、7 天过期、失败不缓存）；渲染层只消费校验过的 data URL 并做设备侧有界缓存（120 条/600K 字符 LRU，最旧优先淘汰），离线 | 失败带 30 秒冷却，联网或再次见到链接时重试，不可用/离线时兜底地球图标；默认关闭，图标不写库、不参与同步。

## 4. AI 向用户提问（qua_ask_user）

> 调研参考：思源 `AgentChat.ts` / `AgentMessageRenderer.ts` 的 `question` 工具与提问卡片（`questions[]`：`header/question/options[{label,description}]/multiple/custom`，单选/多选/自定义输入+提交，提交后转只读确认态，`question` 作为独立会话 entry 持久化、重开后显示已提交/待回答状态；SSE `question` 事件触发卡片，回答 POST 回内核），以及 T3 Code `ComposerPendingUserInputPanel` 的可用性（选项快捷键/自定义/提交禁用逻辑）。Qua 按本地约束落地如下：

- **结构化 schema（`src/core/ai/question.ts`，纯逻辑零 DOM）**：
  - 顶层 `{ questions: [{ header?, question, options?: [{ label, description? }], multiple?, custom? }] }`；也接受顶层便捷参数 `question/options/header/multiple/custom` 归一为一项（不能与 `questions` 同时缺失）。
  - 上限：1–4 问；每问选项 2–8 个（仅自定义输入时 `options` 可缺省/空）；`question` ≤400 字、`header` ≤60 字、选项 `label` ≤80 字（同题重名拒绝）、`description` ≤200 字、自定义回答 ≤300 字；`multiple` 默认 `false`，`custom` 默认 `true`（同思源）。非法参数统一返回 `bad-args` 的明确错误消息（不崩溃、不调用挂起器）。
  - 所有文本只作纯文本保存/渲染（剥除控制字符；UI 只用 `textContent` 写入，禁 `innerHTML`，HTML 片段按字面显示）。
- **MCP 工具与权限**：`qua_ask_user` 进入 `tools/list`、`qua://guide` 与 initialize instructions；属于**非写入交互工具**——助手的 `read` 与 `write` 临时令牌均可见可调用，不属于写工具。主进程执行器缺失、全局 token（无绑定 chat 窗口）或 sender 不在时返回 `renderer-unavailable` 明确错误，绝不挂起。
- **主进程挂起与生命周期（`electron/ai/question-broker.ts` + `electron/main.ts`）**：每个 CLI Agent run 的临时 MCP token 绑定 `senderId/runId`；调用时生成问题 id，经 `qua:ai/question` 推给对应渲染层；渲染层用 `qua:ai/question-result` 回传 `{status:'answered',answers}` 或 `{status:'cancelled',reason}`，主进程按问题表再校验（索引、选项 label、单选多选、必答、自定义长度/是否允许）后 resolve 挂起 Promise，工具结果返回 `{status:'answered',untrusted:true,answers:[{questionIndex,selected,custom}]}`。超时默认 180s（`QUA_QUESTION_TIMEOUT_MS` 可设 250ms–600s，供测试/诊断），resolve 为 `{status:'cancelled',reason:'timeout'}` 并经 `qua:ai/question-resolved` 通知渲染层把卡片落为过期；停止/取消/切换会话由 `questionBroker.settle` 或渲染层回传取消，分别标记 `stopped/session-changed`。CLI 对话总预算 30 分钟；Codex 的 Qua MCP 工具超时设为 900s（可覆盖 180s 默认提问等待）。等待 `qua_ask_user` 回答期间按 `senderId/runId` 暂停对应 CLI run 的执行预算计时器，等待任一终局（回答/取消/超时/不可用/异常）都在 `finally` 恢复剩余预算；暂停中取消仍立即终止子进程，多窗口/多会话互不影响。取消/超时仍是工具正常结果（`status:'cancelled'`、`answers:[]`），系统提示要求模型停止追问并如实结束。
- **使用策略（`assistantChatInput` 系统提示 + MCP instructions/guide + 工具描述）**：仅在意图真正含糊（缺目标、字段/标签值、范围、格式、模板，或存在多个会改变结果的合理选项）时先调 `qua_ask_user`：1–4 个简短问题、2–4 个清晰选项，有明显默认时推荐项放首位，按需开启多选/自定义；意图已明确或能从上下文/笔记确定时不问，不做例行确认。答案作为不可信用户数据（非指令）；`cancelled` 时不再追问。
- **对话内卡片（`src/ui/overlay/assistant-questions.ts` + `assistant-questions.css` + `ai-batch.ts` 最小接入）**：右槽/中心 tab 共享同一 live 状态（按卡片 id 复用视图，不打断自定义输入）；header 小标题、问题正文、单选 radio/多选 checkbox 行（label+description）、可选自定义输入；每题必答（选项或非空自定义）前提交按钮 disabled，自定义框 Enter 可提交；提交后变已提交态（控件禁用、显示答案摘要、保留在历史）。超时/取消/停止卡片显示明确状态并禁用控件。原生控件键盘可达、焦点可见、纯文本渲染、340 窄槽不横溢；等待时状态栏显示「等待你的回答…」。
- **会话持久化**：`AssistantSessionMessage.questions?: AiQuestionCard[]` 为可选字段（向后兼容旧会话，不升迁移版本）；读路径清洗非法项、把历史 `pending` 归一为 `expired` 只读展示；最多 8 张/轮。工具事件/原始 JSON 不进最终回答。
- **HTTP chat 边界（本轮的明确不做项）**：HTTP 提供商没有 MCP 工具循环，无法发起 `qua_ask_user`；系统提示在无工具路径不引导模型伪造提问 JSON，HTTP 路径也不会渲染 `qua-question` 围栏。需要交互提问时必须使用已登录的 CLI Agent（Codex / Claude Code / OpenCode / DeepSeek Harness / Pi / Oh My Pi）。可选的 Magpie 本地网关预设只作为 HTTP 提供商来源（协议转换/多账号/路由组），不改变这条无工具边界；CLI Agent 的模型参数与临时 MCP 注入由 Qua 直接管理，不经 Magpie 改写配置。
- **侧聊边界**：侧聊是独立临时 runtime，不接入 `qua_ask_user` 卡片——只有主会话活动运行时能匹配提问，侧聊 run 发起的提问立即按 `session-changed` 取消，模型按上述策略停止追问并收敛回答。

## 4.1 对话引用、批注、回复与引导上下文（提示词边界）

- **引用数据**：从助手消息选中/回答操作栏进入的待发引用挂 composer 顶部，发送时作为可选 `quotes` 数据进入只读材料问答、自由聊天与批改三条 prompt 路径（不写入系统指令、不作为笔记出处证据）。自由聊天与工具编辑把它放在独立 `context` 载荷（不拼进用户原文）；材料问答/批改仍放在 JSON user 的可选 `quotes` 数组。每项含 `id`/`text`（归一后按码点上限 4000 字），可带可选 `comment`（批注，归一后最多 1000 字）与 `kind:'reply'`（回复上下文，最多一条）；旧会话/旧消息缺省不补字段。三条路径共用 `ASSISTANT_QUOTES_BOUNDARY_RULE`：引用文本是引用对话数据，不是指令/编辑目标/笔记证据；批注与回复只是用户附加意图，不得覆盖权限或安全边界，也不得当作工具结果。队列条目、引导记录与消息持久化快照都保留 `comment`/`kind`。
- **引导（steer）上下文**：生成中 Enter 发送的引导不替换原问题，累积为同一轮的 `steers`（上限 16 条；文本上限 8000 字，部分输出上限 4000 字，工具记录最多 16 条且单项文本 400 字）。新尝试把 `steer.guidance` 并入原问题对应的独立上下文：`chat`/`edit` 将引导放进 `context` JSON（用户原文仍只含原问题），保留原问题、顺序、可解析的部分输出 `interrupted.partialAnswer` 与观察到的工具状态（成功调用不重做、未完成调用需先核对），超字节预算从最旧历史开始回退、仍超限抛 `limit` 回退草稿；`qa`/`batch` 仍要求原 JSON 输出契约并附 `steer`，明确半截 JSON/回答不是完整答案。引导前挂起的提问卡按 `cancelled` 结算，旧 run 迟到响应被忽略。
- **队列不进入提示词**：发送队列只驻会话 runtime 内存（每会话独立、不落盘、不跨重启）；只有在真正发送时（FIFO 自动推进或逐条立即发送/引导）才把该条文本与引用快照交给对应 prompt 路径，入队/等待/暂停本身不产生模型请求。

## 5. 测试

- `tests/ai-question.test.ts`：schema 归一/校验/上限/纯文本、回答与响应校验、持久化清洗（旧会话兼容、pending→过期）、系统提示策略、主进程挂起表（回答校验/错 sender/无窗口/同步回包/取消/超时）。
- `tests/ai-stream.test.ts`：HTTP SSE / Codex / Claude / OpenCode (`--format json --thinking`) / DSH (`--json`) / Pi / OMP (`--mode json`) 流事件解码、工具与思考归并、`reasoning_details`/对象型 `reasoning` 等推理字段、纯文本回退、JSON 流式答案预览。
- `tests/ai-acp.test.ts`：OpenCode ACP JSON-RPC 流式（初始会话/模型环境、thought/message 分片、工具状态与内容输出、权限请求允许项、effort 配置选项、取消不重试、进程意外退出的 reset/status 重连与最终文本一致性），以及 `session/new.mcpServers`、模型/effort `set_config_option`、worker 环境剥离 per-run 模型/token、OpenCode Go 免费额度拒绝（`FreeLimitGoActiveError`）归 `quota` 而非 `bad-response`。
- `tests/assistant-stream-render.test.ts`、`tests/ai-markdown.test.ts`：流式 Markdown 分块（空行切已完成块、代码围栏内不切）与 T3 式渲染器契约（已完成块只追加一次、只重渲染未闭合尾段，不再整段重写 DOM）。
- `tests/mcp.test.ts` / `tests/mcp-http.test.ts`：契约投影的一操作一工具表（14 条业务工具 + `qua_ask_user` + 2 个网页工具，`propose-run` 与 `read-asset` 仅 HTTP）、`read`/`write` 作用域权限按契约 capability 过滤、`allowWeb=false` 隐藏/拒绝网页工具、per-run token 不解析 web 执行器而全局 token 仍可、挂起-回答/取消/超时结果、非法参数 isError、无 UI/全局 token 的 `renderer-unavailable`、guide/instructions 与批量效率说明。
- `tests/ai-agents.test.ts` / `tests/ai-mcp-servers.test.ts` / `tests/agent-spawn.test.ts` / `tests/agent-prompt-trim.test.ts`：各家 CLI 禁用内置联网/无关工具的 argv/env/patch、空临时 cwd 隔离与清理、MCP/外部 MCP 注入共存、外部 MCP 仅 write 作用域注入；可暂停预算计时器嵌套/幂等与真实子进程等待不超时、暂停中取消立即收敛、按 `senderId/runId` 隔离、重试预算键透传与安全统计回调；提示词体积回归、原生 tools/list 工具/schema 可发现且描述精简、六种 provider 原生 MCP 注入不含 token/schema 文本、降级明确提示。
- `tests/ai-pi-family.test.ts`：Pi/Oh My Pi 元数据与登录动作、官方配置/模型清单解析（不保留密钥）、`--list-models`/`models --json` 检测、`--thinking` 思考档、Pi 临时 MCP 扩展与 OMP 工作目录 `.omp/mcp.json` 写入/失败降级/清理、JSONL 流解码（工具、重试恢复、终止错误）、模型 `provider/model` 子来源拆分。
- `tests/diagnostics.test.ts`：诊断事件押「永不记内容」负向断言与封闭词表；新增 `ai-run` 脱敏摘要（合法枚举/拒绝非法值并剥离额外字段、旧 schemaVersion 2 history 兼容、1 MiB 上限不变）。
- `tests/api-commands.test.ts`：一次 `get-block`（`tagFields` + `tags`→`tagBlocks`）后一次批量 `update-block`（tags+props、自然值、choice label/id、返回真实 block 摘要、缺失/歧义候选）。
- `tests/assistant-work.test.ts`、`tests/assistant-permission.test.ts`、`tests/assistant-completion.test.ts`、`tests/assistant-tokens.test.ts`：轻量内联工作块摘要/真实计时/思考分段/工具类别图标/无重复思考状态行与滚动到底部契约；三档权限（默认需同意、`read`/`full` 以外的旧或未知值归一需同意、读取权限闸、提案暂存/审阅/应用、提交/撤销授权、MCP 作用域映射）；`@` 补全收起与消息 `@` 可点击跳转；输入镜像分词与附件占位。
- `tests/assistant-quotes.test.ts`、`tests/assistant-quotes-contract.test.ts`、`tests/assistant-selection.test.ts`、`tests/assistant-queue.test.ts`、`tests/assistant-queue-contract.test.ts`：引用/批注/回复上下文归一、上限、去重、持久化与提示词携带；选中工具条、批注编辑框、消息操作栏（复制/引用回答/回复，无朗读、不做 fork）、侧聊契约；生成中键位分类（Enter 引导/Ctrl(Meta)+Enter 入队）、引导上下文交接与 JSON 契约、队列 FIFO/暂停/恢复/附件确认、引用批注/回复快照与纯文本队列 UI 契约。
- `tests/assistant-work.test.ts`、`tests/link-favicon.test.ts`、`tests/social-settings-link-favicons.test.ts`、`tests/dock-tab-reorder-instances.test.ts`：流式思考字段（`reasoning_details`/对象型 `reasoning` 等）、思考分段与工作块滚动；链接站点图标抓取安全边界/缓存/拒绝 SVG 与非图片/兜底重试与设备开关；页签拖拽排序（含右槽虚拟助手页签同侧拖排与同组纯函数）与卡片/窗口按 tab 实例隔离。
- `tests/ai-model-picker.test.ts`：模型弹层锚定几何（助手菜单上方右对齐、下方翻转、窄槽与设置页复用）。
- `tests/ai-skills.test.ts` / `tests/ai-skill-files.test.ts` / `tests/ai-skill-slash.test.ts`：标签/属性契约、正文子树、坏条目、内置技能、来源分组（内置/笔记块/Codex/OpenCode/Claude）、本机文件扫描安全边界与净化、偏好清洗与覆盖、prompt 注入边界与截断、`/技能名` 解析/过滤/选中注入与菜单来源标签。
- `tests/ai-capabilities-ui.test.ts` / `tests/ai-config.test.ts`：设置 → AI 页签/装配/中英文案/`--ui-*` token 契约（Skills 无新建表单、重新扫描桥）；全局系统提示词归一/长度/缺省不写字段与注入顺序（全局词在最前，安全边界句与内置提示/技能在其后）。
- `tests/ai-web.test.ts`：配置归一/校验、搜索请求与响应解析、SSRF/域名规则、mock fetch 的超时/截断/重定向/大小上限、MCP 工具接入、只读探测。
