import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('原生会话缺失元数据：成功正文保留、仅警告重启，不伪造绑定/不 failRun 恢复草稿；拒绝仍失败', () => {
  const wiring = read('src/app/wiring/ai-batch.ts')
  const result = read('src/core/ai/native-sessions.ts')
  const zh = read('src/core/infra/msg.ts')
  const en = read('src/core/infra/msg-en-4.ts')

  // 结算统一走纯函数；没有 session 字段与有但非法/归属冲突分开处置
  assert.match(result, /if \(input\.raw === undefined\) return \{ kind: 'missing' \}/)
  assert.match(result, /export function applyNativeSessionOutcome/)
  assert.match(result, /if \(!canWriteNativeOutcome\(input\.guard, input\.state\)\) return \{ kind: 'rejected' \}/)
  assert.match(wiring, /const result = applyNativeSessionOutcome\(\{[\s\S]*?currentRunId: phase\.kind === 'generating' \? phase\.run\.runId : null,[\s\S]*?\}\)/)
  assert.match(wiring, /if \(result\.kind === 'accepted' && result\.binding !== null\) \{\s*\n\s*nativeSessions = upsertNativeSessionBinding\(nativeSessions, result\.binding\)\s*\n\s*\}/)
  assert.doesNotMatch(wiring, /result\.kind === 'missing'\) \{\s*nativeSessions =/, '缺失元数据禁止伪造绑定')

  // 旧主进程没有 session：只提示重启，不进入 failRun（否则会恢复草稿/重复发送）
  assert.match(wiring, /function warnMissingNativeMetadata\(\): void \{\s*\n\s*if \(nativeMetadataWarned\) return\s*\n\s*nativeMetadataWarned = true\s*\n\s*d\.warn\(t\('ui\.ai\.native\.restartForResume'\)\)\s*\n\s*\}/, '重启提示只走 warn 且不碰失败状态')
  const branches = wiring.match(/if \(disposition === 'rejected'\) return failRun\(d\.failure\('bad-response'\), meta\)\s*\n\s*if \(disposition === 'missing'\) warnMissingNativeMetadata\(\)/g) ?? []
  assert.equal(branches.length, 3, '聊天/材料问答/批改预览三路成功结算同一处置')
  assert.match(wiring, /const disposition = acceptNativeOutcome\(reply\.session, nativePlan, assistantHandoffItemIds\(turns, d\.libraryId\)\)/, '以本轮回复 session 结算')
  assert.match(wiring, /const work = finishLive\(owner[\s\S]*?const hasWorkProgress = \(work\.tools\?\.length \?\? 0\) > 0 \|\| \(work\.subagents\?\.length \?\? 0\) > 0[\s\S]*?parseAssistantChat\(reply\.text, \{ allowEmpty: hasWorkProgress \}\)/, '工具轮空正文只在有真实进度证据时允许')
  assert.match(wiring, /\n\s*persist\(\)\n\s*if \(proposal\)/, '成功路径继续持久化与后续队列推进')
  assert.match(wiring, /completeRunSuccess\(\)/, '成功路径完成队列推进而非 failRun')
  assert.equal((wiring.match(/warnMissingNativeMetadata\(\)/g) ?? []).length, 4, '定义 + 三处调用')

  // 中英文案明确是已保存 + 旧主进程 + 重启后续接
  assert.match(zh, /'ui\.ai\.native\.restartForResume': '[^']*已保存[^']*重启[^']*'/)
  assert.match(en, /'ui\.ai\.native\.restartForResume': '[^']*saved[^']*[Rr]estart[^']*'/)
})

test('工具/子任务空正文边界：仅 ACP 或 OpenCode 有真实进度事件时放行，其余失败码原样保留', () => {
  const agents = read('src/core/ai/agents.ts')
  const acp = read('src/core/ai/acp-chat.ts')
  const assistant = read('src/core/ai/assistant.ts')
  assert.match(acp, /if \(event\.type === 'tool' \|\| event\.type === 'subagent'\) toolSeen = true/, 'ACP 工具与子代理事件都算进度证据')
  assert.match(assistant, /export function parseAssistantChat\(raw: string, options\?: \{ allowEmpty\?: boolean \}\): string/)
  assert.match(agents, /current\.toolSeen && current\.failureText\.trim\(\) === ''/)
})
