#!/usr/bin/env node
/**
 * **冷启动的真实成本**（不是 stub）。
 *
 * `perf-sync-1m.mjs` 里的 `synthLibrary` 是空实现：`lookup` 永远返回空、`apply` 是 no-op。
 * 那只测了「解析 + 合并 + 生成 op」，**没测**：
 *   · 本地块查询（真实是 Map/DB 查，每格一次）
 *   · 真正应用 op 到块树
 *   · 版本/哈希记账的写回
 *
 * 这里用一个**最小但真实**的本地库：Map 存块，lookup/apply 真跑，
 * 量「新设备装一个 100k root 的库」到底要多久。
 *
 * 用法：
 *   node scripts/probe-cold-real.mjs
 *   QUA_REAL_ROOTS=20000 node scripts/probe-cold-real.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkBlock, writeBlockContent } from '../src/core/model/model.ts'
import { textRuns } from '../src/core/model/runs.ts'
import { SyncEngine } from '../src/core/sync/engine.ts'
import { parseManifest } from '../src/core/sync/snapshot-v2.ts'

const ROOTS = Math.max(10, Math.trunc(Number(process.env.QUA_REAL_ROOTS ?? 20000)) || 20000)
const PER_ROOT = Math.max(1, Math.trunc(Number(process.env.QUA_REAL_BLOCKS ?? 10)) || 10)

/* ------------------------------------------------------------ 存储（内存） */

class MemStore {
  constructor() {
    this.m = new Map()
    this.gets = 0
    this.puts = 0
    this.lists = 0
  }
  async put(n, b) {
    this.puts++
    this.m.set(n, b)
  }
  async get(n) {
    this.gets++
    return this.m.get(n)
  }
  async list(p, opts) {
    this.lists++
    const after = opts?.startAfter
    const out = []
    for (const k of this.m.keys()) if (k.startsWith(p) && (after === undefined || k > after)) out.push(k)
    return out.sort()
  }
  async listPrefixes(p) {
    this.lists++
    const s = new Set()
    for (const k of this.m.keys()) {
      if (!k.startsWith(p)) continue
      const rest = k.slice(p.length)
      const i = rest.indexOf('/')
      if (i > 0) s.add(p + rest.slice(0, i + 1))
    }
    return [...s].sort()
  }
  async delete(n) {
    this.m.delete(n)
  }
  async deleteMany(ns) {
    for (const n of ns) this.m.delete(n)
  }
  async listWithTime(p) {
    return [...this.m.keys()].filter((k) => k.startsWith(p)).map((name) => ({ name, at: Date.now() }))
  }
}

const sealer = {
  async sealContent(_k, _e, plain) {
    return { name: `s${plain.length.toString(16)}${plain.byteLength}`, bytes: plain }
  },
  async openContent(_k, _e, bytes) {
    return bytes
  },
  async sealUnique(_k, _e, dev, seq, plain) {
    return { name: `${dev}/${seq}`, bytes: plain }
  },
  async openUnique(_k, _e, bytes) {
    return bytes
  },
}

/* ------------------------------------------------------------ 真实本地库 */

/**
 * 一个最小但真实的 `LocalLibrary`：块存 Map，`lookup` 真查、`apply` 真改。
 *
 * 只实现冷启动路径用到的面（place/lookup/ensure/apply/flush/blockPage/roots/rootPage）。
 * `roots`/`rootPage` 只在**构建**快照时用，冷启动不需要。
 */
function realLibrary(store) {
  const blocks = new Map() // id → { block, parent }
  return {
    stats: { lookups: 0, applies: 0 },
    place(id) {
      const e = blocks.get(id)
      return e ? { parent: e.parent, ord: e.block.ord } : undefined
    },
    lookup(id) {
      this.stats.lookups++
      const e = blocks.get(id)
      return { block: e?.block, parent: e?.parent }
    },
    async ensure() {},
    apply(ops) {
      this.stats.applies += ops.length
      for (const op of ops) {
        if (op.e !== 'block') continue
        if (op.op === 'upsert' && op.value) {
          const cur = blocks.get(op.id)
          const block = cur?.block ?? mkBlock('')
          block.id = op.id
          if (op.value.content) writeBlockContent(block, op.value.content)
          if (op.value.ord !== undefined) block.ord = op.value.ord
          blocks.set(op.id, { block, parent: op.value.parent ?? cur?.parent ?? null })
        } else if (op.op === 'remove') {
          blocks.delete(op.id)
        }
      }
    },
    async flush() {
      return true
    },
    async blockPage() {
      return { entries: [], next: null }
    },
  }
}

/* ------------------------------------------------------------ 构建一个库（用 stub lib） */

function blockOf(root, k) {
  const id = k === 0 ? root : `${root}.${k}`
  const b = mkBlock('', { created: 1, modified: 1 })
  b.id = id
  b.ord = k
  writeBlockContent(b, textRuns(`这是 ${root} 的第 ${k} 块正文，长度贴近真实笔记的一段话。`))
  return b
}

function builderLib() {
  return {
    place: () => undefined,
    lookup: () => ({ block: undefined, parent: undefined }),
    apply: () => {},
    ensure: async () => {},
    flush: async () => true,
    blockPage: async () => ({ entries: [], next: null }),
    roots: async () => Array.from({ length: ROOTS }, (_, i) => `r${String(i).padStart(6, '0')}`),
    rootPage: async (root, after, limit) => {
      let from = 0
      if (after !== null) from = Number(after.slice(after.lastIndexOf('.') + 1)) + 1
      const to = Math.min(from + limit, PER_ROOT)
      const entries = []
      for (let k = from; k < to; k++) {
        const b = blockOf(root, k)
        entries.push({ block: b, place: { parent: k === 0 ? null : root, ord: k } })
      }
      return { entries, next: to < PER_ROOT ? `${root}.${to - 1}` : null }
    },
  }
}

class Book {
  async load() {
    return {
      cursors: () => ({}),
      ownSeq: () => 0,
      hlc: () => ({ wall: 0, counter: 0 }),
      logBytes: () => 0,
      purged: () => new Set(),
      pendingPurged: () => [],
      purgePacks: () => [],
    }
  }
  async ctxsOf() {
    return new Map()
  }
  async versionsOf() {
    return new Map()
  }
  async hashesOfBlocks() {
    return new Map()
  }
  async flush() {}
}

/* ------------------------------------------------------------ 跑 */

const store = new MemStore()
const buildEngine = new SyncEngine({
  store,
  sealer,
  book: new Book(),
  lib: builderLib(),
  opts: { dev: 'dev-build', schema: 24, epoch: 1, now: () => Date.now() },
})
const t0 = performance.now()
const snap = await buildEngine.snapshot()
const buildMs = performance.now() - t0
const manifestBytes = await store.get(snap.name)
const manifest = parseManifest(manifestBytes)
const segCount = manifest.roots.reduce((n, r) => n + r.p.length, 0)

/* 冷启动：空库、真实 lib */
const coldStore = store // 共享同一份对象（模拟「同一个桶」）
const coldLib = realLibrary(coldStore)
const coldBook = new Book()
const coldEngine = new SyncEngine({
  store: coldStore,
  sealer,
  book: coldBook,
  lib: coldLib,
  opts: { dev: 'dev-cold', schema: 24, epoch: 1, now: () => Date.now() },
})
const getsBefore = store.gets
const t1 = performance.now()
const cold = await coldEngine.bootstrap()
const coldMs = performance.now() - t1
const coldGets = store.gets - getsBefore

console.log(`真实冷启动：${ROOTS} roots × ${PER_ROOT} 块 = ${ROOTS * PER_ROOT} 块`)
console.log(`  构建快照       ${Math.round(buildMs)}ms · ${segCount} 分片 · manifest ${(manifestBytes.length / 1024).toFixed(0)}KB`)
console.log(`  冷启动（真实）  ${Math.round(coldMs)}ms · 应用 ${cold.ops} op · GET ${coldGets} · lookup ${coldLib.stats.lookups} · apply ${coldLib.stats.applies}`)
console.log(`  ⇒ ${((coldMs / (ROOTS * PER_ROOT)) * 1000).toFixed(1)}µs/块`)

