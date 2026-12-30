#!/usr/bin/env node
/**
 * 内核 `queryPage` 分页基准（真 SQLite + KernelHost，Node 宿主进程，不含渲染器 DOM）。
 *
 * 测量面：临时库、固定 N 块、无排序文档序分页与排序有限 limit 分页；
 * 每个形状从 null 游标开始逐页调用直到到底，报告总耗时、调用数、单次最大耗时与命中数。
 * 数字用于回归对照，不是真实 Electron 端到端。
 *
 * 用法：
 *   node scripts/perf-query-paging.mjs
 *   QUA_QUERY_N=50000 node scripts/perf-query-paging.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSession, saveContent } from '../src/kernel/library/session.ts'
import { KernelHost } from '../src/kernel/host.ts'
import { libraryId } from '../src/core/identity/library.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { workspaceToRowWrites } from '../src/core/storage/db-rows.ts'
import { WORKSPACE_VERSION } from '../src/core/storage/shape.ts'

const N = Math.max(1_000, Math.trunc(Number(process.env.QUA_QUERY_N ?? 20_000)) || 20_000)
const PAGE = Math.max(1, Math.trunc(Number(process.env.QUA_QUERY_PAGE ?? 100)) || 100)
const dir = mkdtempSync(join(tmpdir(), 'qua-perf-paging-'))
const id = libraryId()
const blocks = Array.from({ length: N }, (_, i) =>
  mkBlock(`查询基准条目 ${i}`, { created: 1_700_000_000_000 + i, modified: 1_700_000_000_000 + i }),
)
const opened = openSession(dir, { expectId: id })
if (opened.status !== 'ok') throw new Error(`openSession failed: ${opened.status}`)
saveContent(
  opened.session,
  workspaceToRowWrites({
    version: WORKSPACE_VERSION,
    blocks,
    savedAt: 1,
    activeId: blocks[0]?.id ?? '',
  }),
  { replace: true },
)
opened.session.close()

const host = new KernelHost()
await host.start({ id, dir, name: 'perf-paging' })
host.attachClient({ id: 'bench', post: () => {}, close: () => {} })
let seq = 0
const call = async (method, args) => {
  const reply = await host.handleRequest('bench', { id: `p${++seq}`, op: 'call', method, args })
  if (!reply?.ok) throw new Error(`${method}: ${JSON.stringify(reply?.error ?? reply)}`)
  return reply.result
}

async function runShape(name, spec) {
  const started = performance.now()
  const callMs = []
  let pages = 0
  let hits = 0
  let after = null
  let error = null
  try {
    for (let i = 0; i < 100_000; i++) {
      const s = performance.now()
      const page = await call('queryPage', [spec, {}, after, PAGE])
      const ms = performance.now() - s
      callMs.push(ms)
      if (page.status !== 'ok') {
        error = page
        break
      }
      pages += 1
      hits += page.hits.length
      after = page.next
      if (after === null) break
    }
  } catch (e) {
    error = String(e)
  }
  callMs.sort((a, b) => a - b)
  const total = performance.now() - started
  const p95 = callMs[Math.min(callMs.length - 1, Math.max(0, Math.ceil(callMs.length * 0.95) - 1))] ?? 0
  return {
    name,
    totalMs: +total.toFixed(1),
    pages,
    hits,
    maxPageMs: +(callMs[callMs.length - 1] ?? 0).toFixed(1),
    p95PageMs: +p95.toFixed(1),
    ...(error ? { error } : {}),
  }
}

const coldStart = performance.now()
await call('queryPage', [{ where: { is: 'NOPE' } }, {}, null, 1])
const coldMs = +(performance.now() - coldStart).toFixed(1)
const shapes = [
  ['document-order', { where: { not: { is: 'NOPE' } } }],
  ['sorted-created-limit', { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }], limit: 100 }],
  ['sorted-created-unbounded', { where: { not: { is: 'NOPE' } }, sort: [{ by: 'created', dir: 'desc' }] }],
  ['text-hit-document', { where: { text: '查询基准条目' } }],
  ['text-no-hit-document', { where: { text: '不存在的查询文本' } }],
]

const out = []
for (const [name, spec] of shapes) out.push(await runShape(name, spec))
await host.dispose()
rmSync(dir, { recursive: true, force: true })
console.log(JSON.stringify({ n: N, page: PAGE, coldMs, shapes: out }, null, 2))
