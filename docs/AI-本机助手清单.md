# AI 本机助手清单

这份清单列出相可直接启动的 ACP agent。`命令` 与 `参数` 是进程 argv 的两段；参数逐项传递，不经过 shell。Amp 与 ZCode 使用社区 bridge；其他条目有上游 ACP CLI 或随产品发布的 companion binary 入口。相只复用 CLI 自己的登录态和 provider 设置，不保存或代理其账号凭据。

核对日期：2026-12-29。版本门槛以链接中的上游说明为准；安装/升级仍由用户管理。

| 名称 | 命令 | 参数 | 账号与模型来源 | 实验标记与已知限制 | 上游证据 |
| --- | --- | --- | --- | --- | --- |
| OpenCode | `opencode` | `acp` | OpenCode 自己的 provider 配置和 `opencode auth login` | ACP v1，stdio/NDJSON；可用 `--print-logs` 放在 `acp` 前排查启动输出 | [ACP CLI](https://opencode.ai/docs/cli/acp/) |
| Gemini CLI | `gemini` | `--acp` | Gemini CLI 登录或其配置的 API 凭据 | ACP stdio/NDJSON；上游 ACP 文档使用稳定参数 `--acp`，ACP Registry 当前包版本为 0.74.1 | [Gemini ACP 模式](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md), [ACP Registry](https://github.com/agentclientprotocol/registry/blob/main/README.md) |
| Qwen Code | `qwen` | `--acp` | Qwen Code 自己的登录/provider 配置 | 上游 ACP 集成要求 CLI 0.16.0+ | [Qwen Code ACP 设置](https://docs.qwencloud.com/developer-guides/clients-and-developer-tools/qwen-code) |
| GitHub Copilot | `copilot` | `--acp` `--stdio` | GitHub Copilot CLI 登录；也可用 CLI 支持的 BYOK provider 配置 | GitHub 将 ACP 标为 public preview，协议和参数可能变化 | [Copilot ACP server](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) |
| Kimi Code | `kimi` | `acp` | Kimi Code CLI 自己的 `kimi login` / provider 配置 | 用当前 Kimi Code CLI；旧 `kimi-cli` ACP Registry 安装项曾指向归档项目 | [Kimi ACP](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html), [CLI/IDE 配置](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/ides) |
| Kiro CLI | `kiro-cli` | `acp` `--agent-engine` `v3` | Kiro CLI 自己的登录；支持 AWS Builder ID、IAM Identity Center 等方式 | 需要支持 v3 引擎的 CLI 和设备。使用 Kiro 默认的 CLI 认证 | [ACP 命令参考](https://kiro.dev/docs/cli/reference/cli-commands/), [ACP 指南](https://kiro.dev/docs/cli/acp/) |
| Google Antigravity | `agy` | `acp` | Google 账号、Gemini API key 或 GCP/Vertex 配置，均由 Antigravity 管理 | T3 对自身原生集成要求 Antigravity 1.5.1+、推荐 1.5.22+；独立手动 ACP 兼容性以 CLI 为准 | [T3 Antigravity 指南](https://t3.codes/docs/providers-antigravity) |
| Vercel fx | `fx` | `acp` | fx 自己的 provider 设置；可按其配置选 Gateway、Google、Codex、Grok 等 | ACP v1 stdio；全局工作区参数（如 `--add-dir`）需放在 `acp` 前 | [fx ACP server](https://fx.sh/docs/using-fx/acp) |
| Cursor Agent | `cursor-agent` | `acp` | Cursor CLI 的账号/API 配置 | `agent` 是常见别名；若与其他 CLI 的 `agent` 冲突，优先填绝对路径 | [Cursor ACP](https://cursor.com/docs/cli/acp) |
| Goose | `goose` | `acp` | Goose 自己的 provider 配置和凭据/keyring | 可选参数 `--with-builtin developer,memory`；keyring 在无人值守环境可能等待系统授权 | [Goose CLI ACP](https://github.com/block/goose/blob/main/documentation/docs/guides/goose-cli-commands.md) |
| Hermes Agent | `hermes` | `acp` | Hermes 自己的 CLI 登录/provider 配置 | 需要 Hermes 0.23.0+；ACP 没有 question tool | [Orca Hermes 说明](https://orca.dev/docs/agents/hermes) |
| Augment Code | `auggie` | `--acp` | Augment Code 自己的登录和账号 | ACP 命令按公开 registry/editor 配置核对 | [ACP agent entry](https://zed.dev/acp/agent/augment-code) |
| Factory Droid | `droid` | `exec` `--output-format` `acp` | Factory 自己的账号和 CLI 配置 | ACP 通过 `exec` 的输出格式选择，不是 `droid acp` 子命令 | [Factory IDE integrations](https://docs.factory.ai/ide-integrations) |
| Kilo Code | `kilo` | `acp` | Kilo 自己的 provider/API-key 配置 | ACP CLI 入口；能力随 Kilo CLI 版本变化 | [Kilo CLI platforms](https://kilo.ai/docs/code-with-ai/platforms/cli) |
| MiMo Code | `mimo` | `acp` | MiMo CLI 自己的账号/provider 配置 | ACP 启动入口来自项目上游说明 | [MiMo Code](https://github.com/XiaomiMiMo/MiMo-Code) |
| MiniMax Code | `mcode` | `acp` | MiniMax Code 自己的账号/provider 配置 | 文档要求 0.8.5+ | [MiniMax Code ACP](https://github.com/mcode-webui/minimax-code/blob/main/docs/product/acp-and-sdks.md) |
| Muse Code | `muse` | `acp` | Muse Code 账号登录；该 ACP 入口不接受其他 provider 的 API key | 上游明确标实验性、无兼容承诺；企业/远程配置可关闭，关闭时退出码 5 | [Muse ACP 1.5](https://meta-models.github.io/muse-code-sdk/1.5/guides/editors-acp/) |
| Grok Build CLI | `grok` | `agent` `stdio` | xAI Grok Build CLI 自己的登录/账号配置 | xAI 官方 Agent stdio (ACP) 模式；ACP Registry 目录项为 `@xai-official/grok@1.0.122`。这是 Grok Build 自带 ACP，与 T3 当前使用 Cursor SDK 的 Grok Build provider 是不同接入方式 | [xAI Grok Build Agent mode](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md), [Grok Build shell](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/README.md), [T3 Grok Build provider](https://t3.codes/docs/providers-grok) |
| Prime Agent | `prime-agent` | `--mode` `acp` | Prime Agent 自己的模型/provider 配置 | ACP 模式可用但上游 CLI help 曾未列出该模式；启动时固定模型，不承诺会话内模型选择 | [Prime Agent changelog](https://github.com/PrimeIntellect-ai/prime-agent/blob/main/CHANGELOG.md), [CLI help issue](https://github.com/PrimeIntellect-ai/prime-agent/issues/620) |
| Ante | `ante` | `acp` | Ante 自己的账号/provider 配置 | 官方 ACP Agent 目录列出的原生入口 | [ACP agent directory](https://agentclientprotocol.com/get-started/agents) |
| Autohand | `autohand` | `--acp` | Autohand 自己的账号/provider 配置 | 0.9.16+；ACP Registry 有跨平台 binary distribution | [Autohand ACP](https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md), [ACP Registry](https://github.com/agentclientprotocol/registry/blob/main/README.md) |
| Cline | `cline` | `--acp` | Cline CLI 自己的 provider config，可用 Cline provider、OpenAI、Anthropic、Bedrock、Vertex 等 | 原生 CLI ACP；ACP Registry 以 npm package 分发 | [Cline CLI](https://cline.bot/cli), [Cline ACP announcement](https://cline.bot/blog/introducing-cline-cli-2-0) |
| CodeBuddy Code | `codebuddy` | `--acp` | CodeBuddy Code 自己的登录/provider 配置 | `--acp` 用 stdio NDJSON；不要和仅 `--serve` 的 HTTP ACP 路由混淆 | [CodeBuddy CLI](https://www.codebuddy.cn/cli/), [CLI reference](https://www.codebuddy.cn/docs/cli/cli-reference) |
| Devin | `devin` | `acp` | Devin CLI 自己的 `devin auth login`；可用 `WINDSURF_API_KEY` | 官方 CLI ACP over stdio；远端编辑器的 CLI 必须安装在 server host 上 | [Devin CLI ACP](https://docs.devin.ai/cli/acp/jetbrains), [Devin CLI](https://docs.devin.ai/cli) |
| Mistral Vibe | `vibe-acp` | （无） | Vibe 自己的 API key/OIDC 登录与 `~/.vibe` 设置 | 需先按 Vibe 文档完成设置；这是随 Vibe 发布的 companion ACP binary，不是第三方 bridge | [Vibe ACP setup](https://github.com/mistralai/mistral-vibe/blob/main/docs/acp-setup.md) |
| Qoder CLI | `qoder` | `--acp` | Qoder CLI 登录；支持个人 PAT 和 service account key | 官方支持 macOS/Linux/Windows，Windows ARM64 暂不支持 | [Qoder ACP](https://docs.qoder.com/cli/acp), [Qoder authentication](https://docs.qoder.com/cli/authentication) |
| TRAE CLI | `traecli` | `acp` `serve` | TRAE CLI 自己的账号和 provider 配置 | 官方 ACP stdio server；`serve` 子命令启动协议服务 | [TRAE CLI ACP](https://docs.trae.cn/cli_agent-client-protocol) |
| Charm Crush | `crush` | `acp` | Crush 自己的登录/provider/API key 配置 | 上游内置 ACP server，stdio | [Crush](https://github.com/charmbracelet/crush) |
| Reasonix | `reasonix` | `acp` | Reasonix 自己配置的 provider/model | ACP v1，JSON-RPC NDJSON over stdio；可在 `acp` 前增加 `--model <name>` 选模型 | [Reasonix docs](https://reasonix.io/docs/) |
| Command Code | `command-code` | `acp` | Command Code 自己的 `cmd login` 账号和 provider 设置 | Windows 模板使用 Zed 配置中记录的长可执行名 `command-code`，避免与系统 `cmd.exe` 混淆；ACP stdio | [Command Code ACP](https://commandcode.ai/docs/acp) |
| ZCode | `zcode-acp-server` | （无） | 复用本机 ZCode app-server 的登录与 provider 配置 | 社区 bridge，不是 ZCode 官方内置 ACP；需先安装 bridge 包、配置 ZCode，并满足 README 的 Node 版本要求。相设 `tools: none`，避免 host 向 bridge 传 MCP 列表。预置命令是 `zcode-acp-server`，不是会启动桌面 workbench 的 `zcode-acp` | [zcode-acp-server README](https://github.com/william0wang/zcode-acp/blob/main/README.md) |
| Rovo Dev | `rovo` | `acp` | Rovo CLI 自己的 `rovo login` 与默认配置 | 实验性入口：尚未找到 Atlassian 官方 ACP 文档；社区 harness 文档分别记录 `rovo acp`，均要求带 ACP 支持的 Rovo CLI。相设 `tools: none`，发送空 MCP 列表。不可与 Atlassian 的 `acli rovodev run` 单次 prompt 命令混为一谈 | [Agetor harness](https://github.com/alamops/agetor/blob/main/docs/architecture/harness-rovo.md), [Omnigent Rovo 0.2.0](https://pypi.org/project/omnigent-rovo/0.2.0/) |
| OpenClaw | `openclaw` | `acp` | 本机/远端 OpenClaw Gateway 配置或 token-file；Gateway 必须运行 | native stdio-to-WebSocket Gateway adapter；不支持非空 session `mcpServers`。相为此模板设置 `tools: none`，ACP 请求会发空数组以兼容它 | [OpenClaw ACP](https://docs.openclaw.ai/cli/acp) |
| Amp | `amp-acp` | （无） | Amp CLI / account credentials，由 bridge 复用 | 社区 bridge，不是 Amp 官方 ACP 命令；用户需自行安装并信任 bridge。相设 `tools: none`，不传外部 MCP 列表 | [amp-acp bridge](https://github.com/tao12345666333/amp-acp) |

## 仅记录、不设默认模板

- **Aider** 有社区维护的 `aider-acp` wrapper，但它不是 Aider 自带的 ACP 命令或已安装的独立命令。其 README 要求克隆仓库、安装 Node 依赖并构建，再以 `node <绝对路径>/dist/index.js` 启动；相暂不预置。Aider 本体也需另行安装。参考 [aider-acp README](https://github.com/jorgejhms/aider-acp/blob/main/README.md)。

## 接入边界

- 通用 ACP 是本机 stdio 子进程协议；这些模板不会安装 CLI、登录账号或向外部服务转发凭据。没有本机 CLI 时应先由用户按上游方式安装和登录。
- 模板不声明 ACP 能力。模型、模式、会话恢复等只按该 CLI 的真实 ACP `initialize` / `session/new` 响应展示；不要按品牌名补能力。
- 个别 T3 第一方 provider 另有专用 adapter（Antigravity、Kiro、Copilot、fx 等）。本清单只配置 ACP 入口，不等于复刻 T3 的专用 adapter 行为。
- Grok Build CLI 的 `grok agent stdio` 有 xAI 官方 ACP/Agent stdio 文档；T3 provider 当前走 Cursor SDK，属于不同 adapter。
- OpenClaw 的 `tools: none` 是运行契约：它拒绝非空 `session/new.mcpServers`，但接受空数组。普通 ACP 项照握手能力协商注入 MCP；OpenClaw 由 host 发送 `mcpServers: []`。
- Amp 与 ZCode 是社区 bridge，不代表厂商原生 ACP 支持；Aider 的社区 bridge 需手工构建，故只记录、不预置。
- Orca 结构化清单中已有的 DeepSeek Harness `dsh --profile acp` 不重复放模板：相已经作为内置 CLI agent 支持它。
