/**
 * 工具调用的人话：`qua_find_blocks {"query":"分屏"}` → 「搜索笔记」＋「分屏」。
 *
 * 只认得出名字的才换说法，认不出的原样显示——工具来自任意 Agent 与外部 MCP，
 * 猜错一个动词比露出原名更误导。纯函数，不进模型上下文，只给过程面板用。
 */
import type { MsgId } from '../infra/msg.ts'

/** 相自己的工具（恒带 `qua_` 前缀） */
const QUA_TOOLS: Readonly<Record<string, MsgId>> = {
  find_blocks: 'ui.ai.tool.findNotes',
  get_block: 'ui.ai.tool.readNote',
  render_markdown: 'ui.ai.tool.renderMarkdown',
  read_asset: 'ui.ai.tool.readAsset',
  get_turn_context: 'ui.ai.tool.readContext',
  insert_markdown: 'ui.ai.tool.insertNote',
  update_block: 'ui.ai.tool.updateNote',
  delete_block: 'ui.ai.tool.deleteNote',
  move_block: 'ui.ai.tool.moveNote',
  create_page: 'ui.ai.tool.createPage',
  ensure_journal: 'ui.ai.tool.openJournal',
  create_query: 'ui.ai.tool.createQuery',
  ensure_property: 'ui.ai.tool.editProperty',
  rename_property: 'ui.ai.tool.editProperty',
  add_choice: 'ui.ai.tool.editProperty',
  ensure_tag: 'ui.ai.tool.editTag',
  propose_run: 'ui.ai.tool.propose',
  web_search: 'ui.ai.tool.webSearch',
  web_fetch: 'ui.ai.tool.webFetch',
  ask_user: 'ui.ai.tool.askUser',
  update_plan: 'ui.ai.tool.updatePlan',
}

/** 各家 Agent 自带的工具，与不带前缀的委派工具 */
const AGENT_TOOLS: Readonly<Record<string, MsgId>> = {
  web_search: 'ui.ai.tool.webSearch',
  websearch: 'ui.ai.tool.webSearch',
  web_search_call: 'ui.ai.tool.webSearch',
  web_fetch: 'ui.ai.tool.webFetch',
  webfetch: 'ui.ai.tool.webFetch',
  delegate_task: 'ui.ai.tool.delegate',
  update_plan: 'ui.ai.tool.updatePlan',
  task: 'ui.ai.tool.delegate',
  task_status: 'ui.ai.tool.taskStatus',
  task_cancel: 'ui.ai.tool.taskCancel',
  command_execution: 'ui.ai.tool.command',
  bash: 'ui.ai.tool.command',
  shell: 'ui.ai.tool.command',
  read: 'ui.ai.tool.readFile',
  read_file: 'ui.ai.tool.readFile',
  write: 'ui.ai.tool.writeFile',
  write_file: 'ui.ai.tool.writeFile',
  edit: 'ui.ai.tool.writeFile',
  file_change: 'ui.ai.tool.writeFile',
  grep: 'ui.ai.tool.searchFiles',
  glob: 'ui.ai.tool.searchFiles',
}

/** 参数里最能说明「对着什么」的那一格，按这个次序取第一个有字的 */
const DETAIL_KEYS = [
  'query', 'q', 'title', 'name', 'url', 'path', 'file_path', 'command', 'pattern', 'date', 'text', 'markdown', 'question', 'prompt',
] as const
const DETAIL_MAX = 80

/**
 * `mcp__qua__qua_get_block` → 「读取笔记」。
 * 两张表分开查：带 `qua_` 的 `read` 不是 Agent 的读文件，混着查会说错对象。
 */
export function toolLabelId(name: string): MsgId | null {
  const last = name.trim().split(/__|[/.:]/).filter(part => part !== '').pop() ?? ''
  const key = last.toLowerCase().replace(/-/g, '_')
  const own = key.startsWith('qua_')
  const table = own ? QUA_TOOLS : AGENT_TOOLS
  const bare = own ? key.slice('qua_'.length) : key
  return Object.hasOwn(table, bare) ? table[bare]! : null
}

function clip(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const chars = [...line]
  return chars.length > DETAIL_MAX ? `${chars.slice(0, DETAIL_MAX).join('')}…` : line
}

export function toolCallDetail(args: string): string {
  const raw = args.trim()
  if (raw === '' || raw === '{}') return ''
  if (!raw.startsWith('{')) return clip(raw)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // 参数还在流式到达：半截 JSON 不值得显示
    return ''
  }
  if (typeof parsed !== 'object' || parsed === null) return ''
  const record = parsed as Record<string, unknown>
  for (const key of DETAIL_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return clip(value)
  }
  return ''
}
