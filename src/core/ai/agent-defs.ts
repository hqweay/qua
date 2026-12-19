/**
 * CLI Agent 的单一元数据源：身份、命令、登录参数、设置页文案键。
 * 检测、调用参数、流解码与图标各自按协议实现，但都从这份定义派生 id 与展示信息。
 */
import type { MsgId } from '../infra/msg.ts'

export const CLI_AGENTS = [
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    desc: 'ui.ai.agents.desc.codex',
    install: 'ui.ai.agents.install.codex',
    loginArgs: ['login'],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    desc: 'ui.ai.agents.desc.claude',
    install: 'ui.ai.agents.install.claude',
    loginArgs: ['auth', 'login'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    desc: 'ui.ai.agents.desc.opencode',
    install: 'ui.ai.agents.install.opencode',
    loginArgs: ['auth', 'login'],
  },
  {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    command: 'dsh',
    desc: 'ui.ai.agents.desc.deepseekHarness',
    install: 'ui.ai.agents.install.deepseekHarness',
    loginArgs: ['web'],
  },
] as const satisfies readonly {
  id: string
  name: string
  command: string
  desc: MsgId
  install: MsgId
  loginArgs: readonly string[]
}[]

export type CliAgentId = (typeof CLI_AGENTS)[number]['id']
export type AgentDefinition = (typeof CLI_AGENTS)[number]

export const CLI_AGENT_IDS = CLI_AGENTS.map((def) => def.id) as readonly CliAgentId[]

export function isCliAgentId(v: unknown): v is CliAgentId {
  return typeof v === 'string' && (CLI_AGENT_IDS as readonly string[]).includes(v)
}

export function agentDefinition(id: CliAgentId): AgentDefinition {
  return CLI_AGENTS.find((d) => d.id === id) ?? CLI_AGENTS[0]
}
