import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCliStreamDecoder, type AiStreamEvent } from '../src/core/ai/stream.ts'

test('captured Codex exec JSONL: receiver id is real, wrapper completion does not finish child', () => {
  const lines = [
    '{"type":"thread.started","thread_id":"01a2bd87-3136-7963-bb73-8028199bcdb1"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `gpt-5.1` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.","severity":"warning"}}',
    '{"type":"turn.started"}',
    '{"type":"item.started","item":{"id":"item_1","type":"collab_tool_call","tool":"spawn_agent","sender_thread_id":"01a2bd87-3136-7963-bb73-8028199bcdb1","receiver_thread_ids":["01a2bd87-3181-7b81-90b4-c630a8cbf787"],"prompt":null,"agents_states":{},"status":"in_progress"}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"collab_tool_call","tool":"spawn_agent","sender_thread_id":"01a2bd87-3136-7963-bb73-8028199bcdb1","receiver_thread_ids":["01a2bd87-3181-7b81-90b4-c630a8cbf787"],"prompt":null,"agents_states":{},"status":"completed"}}',
    '{"type":"item.started","item":{"id":"item_2","type":"collab_tool_call","tool":"wait","sender_thread_id":"01a2bd87-3136-7963-bb73-8028199bcdb1","receiver_thread_ids":[],"prompt":null,"agents_states":{},"status":"in_progress"}}',
    '{"type":"item.started","item":{"id":"item_3","type":"sub_agent_activity","kind":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"sub_agent_activity","kind":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_2","type":"collab_tool_call","tool":"wait","sender_thread_id":"01a2bd87-3136-7963-bb73-8028199bcdb1","receiver_thread_ids":[],"prompt":null,"agents_states":{},"status":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"Subagent fixture turn completed."}}',
    '{"type":"turn.completed","usage":{"input_tokens":3,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":3,"reasoning_output_tokens":0}}',
  ]
  const decoder = createCliStreamDecoder('codex')
  const events: AiStreamEvent[] = [...decoder.push(`${lines.join('\n')}\n`), ...decoder.end()]
  const childId = '01a2bd87-3181-7b81-90b4-c630a8cbf787'
  assert.equal(decoder.text(), 'Subagent fixture turn completed.', 'agent_message without child thread_id remains parent output')
  assert.equal(events.filter(event => event.type === 'subagent' && event.id === childId).length, 2,
    'only the two collab snapshots for the actual receiver id create/update a child')
  assert.equal(events.some(event => event.type === 'subagent' && event.id === childId && event.status === 'completed'), false,
    'collab wrapper status and unattributed sub_agent_activity do not prove child completion')
  assert.equal(events.some(event => event.type === 'subagent' && event.id !== childId), false,
    'an activity without agent_thread_id must not invent a child id')
  assert.equal(decoder.usage()?.input, 3)
  assert.equal(decoder.usage()?.output, 3)
  assert.equal(decoder.errorText(), '')
})
