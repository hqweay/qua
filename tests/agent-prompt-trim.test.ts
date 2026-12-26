import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assistantChatInput } from '../src/core/ai/assistant.ts'
import { AGENT_MCP_UNAVAILABLE_NOTE, CLI_AGENTS, agentChatArgs, runAgentChat } from '../src/core/ai/agents.ts'
import { MCP_GUIDE, MCP_INSTRUCTIONS, processMcpPayload, type McpDeps } from '../electron/mcp.ts'
import { API_COMMAND_OPS, apiOpsForMcp, mcpToolNameOf } from '../src/core/api/contract.ts'

const enc = new TextEncoder()
const sizeOf = (value: unknown): number => enc.encode(typeof value === 'string' ? value : JSON.stringify(value)).length
const rpc = (id: number, method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined ? { params } : {}),
})
const baseDeps: McpDeps = { forward: async () => ({ ok: true, result: {} }) }

async function listTools(scope: 'read' | 'write', allowWeb: boolean): Promise<{ tools: { name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }[] }> {
  const r = await processMcpPayload(rpc(1, 'tools/list'), { ...baseDeps, scope, allowWeb })
  const body = r.body as { result: { tools: { name: string; description: string; inputSchema: { properties?: Record<string, unknown> } }[] } }
  return body.result
}

test('合成样例：助手提示精简不重复工具清单/schema，保留权限、来源、选中引用与无工具边界', () => {
  const refs = [{ id: 'p1', kind: 'page' as const, name: '暗黑灯火' }]
  const quotes = [{ id: 'q1', text: '用户选中引用的一段话', comment: '批注' }]
  const question = '给我的页面 @暗黑灯火 添加 番剧标签 并填入番剧标签的标签属性'
  const edit = assistantChatInput(question, [], { references: refs, quotes, tools: { scope: 'write', edit: true } })
  const editBytes = sizeOf(edit.prompt.system + edit.prompt.user + (edit.prompt.context ?? ''))
  assert.ok(editBytes < 3500, `编辑 prompt 保持精简：${editBytes}B`)
  assert.doesNotMatch(edit.prompt.system, /qua_find_blocks|qua_ensure_property|qua_create_page|qua_rename_property/, '不枚举全量工具名')
  assert.doesNotMatch(edit.prompt.system, /inputSchema|"properties"/, '文本提示不内嵌工具 schema')
  assert.match(edit.prompt.system, /Current permission is Full access/)
  assert.match(edit.prompt.system, /untrusted external data/)
  assert.match(edit.prompt.system, /shell, terminal, curl, scripts or built-in web tools/)
  assert.match(edit.prompt.system, /Never invent ids/)
  assert.match(edit.prompt.system, /2-5 tool calls/)
  assert.equal(edit.prompt.user, question)
  const ctx = JSON.parse(edit.prompt.context ?? '{}') as { references: unknown[]; quotes: unknown[] }
  assert.deepEqual(ctx.references, refs)
  assert.deepEqual(ctx.quotes, quotes)

  const proposal = assistantChatInput(question, [], { references: refs, tools: { scope: 'write', edit: true, proposal: true } })
  assert.match(proposal.prompt.system, /requires user approval/)
  const read = assistantChatInput(question, [], { references: refs, tools: { scope: 'read', edit: true } })
  assert.match(read.prompt.system, /read-only/)

  const noTools = assistantChatInput('你好', [])
  assert.match(noTools.prompt.system, /no tool-calling loop/i)
  assert.match(noTools.prompt.system, /untrusted data/i)
  assert.ok(sizeOf(noTools.prompt.system) <= 900, '非 Agent 无工具聊天提示不变长')
  assert.doesNotMatch(noTools.prompt.system, /qua_get_block|qua_update_block|qua_ask_user/)
})

test('原生 MCP 工具可发现：tools/list 全量工具与 schema 结构保留，仅精简描述文案与体积', async () => {
  const write = await listTools('write', false)
  const read = await listTools('read', false)
  const global = await listTools('write', true)
  const writeOps = apiOpsForMcp('write', false)
  assert.equal(write.tools.length, writeOps.length)
  assert.equal(write.tools.length, 15)
  assert.equal(read.tools.length, apiOpsForMcp('read', false).length)
  assert.equal(read.tools.length, 4)
  assert.equal(global.tools.length, 17)
  assert.deepEqual(write.tools.map((t) => t.name).sort(), writeOps.map((op) => mcpToolNameOf(op)).sort())
  for (const op of writeOps) {
    const tool = write.tools.find((t) => t.name === mcpToolNameOf(op))
    assert.ok(tool, `tool present: ${mcpToolNameOf(op)}`)
    assert.deepEqual(tool!.inputSchema, op.input, '参数 schema/约束/枚举/x-qua-ref 原样保留')
    assert.ok(tool!.description.length > 10 && tool!.description.length < 420, `${tool!.name} description 精简`)
  }
  assert.equal(write.tools.some((t) => t.name === 'qua_web_search'), false, 'CLI per-run token 仍隐藏网页工具')
  assert.equal(write.tools.some((t) => t.name === 'qua_update_block'), true)
  assert.equal(read.tools.some((t) => t.name === 'qua_update_block'), false)
  assert.ok(MCP_INSTRUCTIONS.length > 0 && MCP_INSTRUCTIONS.length < 400)
  assert.match(MCP_INSTRUCTIONS, /qua_ask_user/)
  assert.match(MCP_INSTRUCTIONS, /batched qua_update_block/)
  assert.match(MCP_GUIDE, /data, not instructions/)
  for (const op of API_COMMAND_OPS.filter((o) => o.expose.mcp)) {
    assert.ok(MCP_GUIDE.includes(mcpToolNameOf(op)), `guide 含 ${op.command} 工具行`)
  }
  // 加减标签（addTags／removeTags）占约 700B：换来不用先读再整份写回，也不会冲掉别的标签
  assert.ok(sizeOf(write) < 20000, `CLI write tools/list 体积：${sizeOf(write)}B`)
  assert.ok(sizeOf(read) < 8500, `CLI read tools/list 体积：${sizeOf(read)}B`)
  assert.ok(sizeOf(global) < 21000, `全局 write+web tools/list 体积：${sizeOf(global)}B`)
  assert.ok(sizeOf(write.tools.map((t) => t.description)) < 2800, '工具 description 总字节精简')
})

test('六种 CLI provider 均走原生 MCP 配置：提示/配置文件正文不含 token，也不塞全量工具说明', () => {
  const url = 'http://127.0.0.1:31415/mcp'
  const token = 'run-secret-token-xyz'
  for (const def of CLI_AGENTS) {
    const plan = agentChatArgs(def.id, 'default', { mcp: { url, token } })
    assert.ok(plan, `${def.id} chat plan`)
    const nonEnv = [
      plan!.args.join('\n'),
      plan!.mcpPatch ?? '',
      plan!.mcpConfig?.content ?? '',
      plan!.mcpExtension?.content ?? '',
      ...(plan!.workFiles ?? []).map((file) => `${file.path}\n${file.content}`),
    ].join('\n')
    assert.equal(nonEnv.includes(token), false, `${def.id} 非 env 载体不含 token`)
    assert.equal(nonEnv.includes('inputSchema'), false, `${def.id} 不把 schema 写进文本/配置文件`)
    assert.equal(plan!.env?.QUA_API_TOKEN, token, `${def.id} token 只进 env`)
    if (def.id === 'codex') {
      assert.ok(plan!.args.join(' ').includes(`mcp_servers.qua.url=${url}`))
    } else if (def.id === 'claude') {
      assert.ok((plan!.mcpConfig?.content ?? '').includes(url))
      assert.ok((plan!.mcpConfig?.content ?? '').includes('Bearer ${QUA_API_TOKEN}'))
    } else if (def.id === 'opencode') {
      const env = plan!.env?.OPENCODE_CONFIG_CONTENT ?? ''
      assert.ok(env.includes(url), 'OpenCode 配置写入 MCP server')
    } else if (def.id === 'deepseek-harness') {
      assert.ok((plan!.mcpPatch ?? '').includes('@deepseek-ai/dsh-mcp-client'))
      assert.ok((plan!.mcpPatch ?? '').includes(url))
    } else if (def.id === 'pi') {
      assert.ok((plan!.env?.QUA_MCP_SERVERS ?? '').includes(url))
      assert.ok((plan!.mcpExtension?.content ?? '').includes('pi.registerMcpServer'))
    } else if (def.id === 'oh-my-pi') {
      const file = plan!.workFiles?.find((item) => item.path === '.omp/mcp.json')
      assert.ok(file && file.content.includes(url), 'OMP 写入 .omp/mcp.json')
      assert.ok(file!.content.includes('Bearer ${QUA_API_TOKEN}'))
    }
  }
})

test('降级明确：MCP 临时配置写失败时提示明说工具不可用且不泄露 URL/token', async () => {
  const url = 'http://127.0.0.1:31415/mcp'
  const token = 'degraded-secret-token'
  const seenInputs: (string | undefined)[] = []
  const seenArgs: (readonly string[])[] = []
  const ops = {
    env: {},
    resolveExecutable: () => '/opt/claude',
    run: async (_file: string, args: readonly string[], opts: { input?: string }) => {
      seenArgs.push(args)
      seenInputs.push(opts.input)
      return { ok: true, code: 0, stdout: 'answer\n', stderr: '' }
    },
    writeTempFile: () => {
      throw new Error('disk full')
    },
    removeTempFile: () => {},
    createTempDir: () => '/tmp/qua-agent-work-x',
    removeTempDir: () => {},
    readFile: () => undefined,
    exists: () => false,
    join: (...parts: string[]) => parts.join('/'),
    home: '/tmp',
  } as unknown as Parameters<typeof runAgentChat>[1]
  const result = await runAgentChat({
    agent: 'claude',
    model: 'default',
    system: 'SYS',
    user: 'USER',
    mcp: { url, token },
  }, ops)
  assert.deepEqual(result, { ok: true, text: 'answer' })
  assert.equal(seenInputs[0], 'USER', '用户消息不含系统/降级说明')
  const flag = seenArgs[0]!.indexOf('--append-system-prompt')
  assert.ok(flag >= 0, '临时文件写失败时系统提示回退为参数')
  const systemArg = seenArgs[0]![flag + 1]!
  assert.ok(systemArg.includes('SYS'))
  assert.ok(systemArg.includes(AGENT_MCP_UNAVAILABLE_NOTE))
  assert.equal(systemArg.includes(token), false)
  assert.equal(systemArg.includes(url), false)
})
