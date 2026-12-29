/**
 * 查询条件 `{search}` 的 FTS 候选：字面／拼音／漏字三档都必须在候选中出现。
 *
 * 真 SQLite ＋ 真 tokenizer：写侧 `BlockFTS` 的候选字符/拼音列 → 计划 SQL → 分页读面；
 * 等式只钉「候选 ⊇ contentMatches 命中」，候选多给由 matcher 收敛。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { mkBlock, type Block } from '../../src/core/model/model.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { walkForest } from '../../src/core/model/walk.ts'
import { workspaceToRowWrites, type StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { ftsSourceTexts, buildAllFtsWrites } from '../../src/core/search/rows.ts'
import { tokenizeText, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import { contentMatches } from '../../src/core/search/content-match.ts'
import { candidateBuildOf } from '../../src/core/storage/query-candidates.ts'
import { readCandidatePage } from '../../src/kernel/library/reads.ts'
import { applyRowWrites, openLibraryDb } from '../../src/kernel/library/sqlite.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)

test('{search} 候选计划：字面／拼音／漏字与精准档的命中都 ⊆ 候选', () => {
  const tag = mkTagBlock('项目标签')
  const blocks: Block[] = [
    mkBlock('本周计划：整理反链面板', { created: 1, modified: 1 }),
    mkBlock('反链面板的说明', { created: 2, modified: 2 }),
    mkBlock('周四下午改到三点', { created: 3, modified: 3, props: { _tags: [tag.id] } }),
    mkBlock('Project Plan v2', { created: 4, modified: 4, props: { _aliases: ['项目计划'] } }),
    mkBlock('', { created: 5, modified: 5, props: { _aliases: ['隐藏别名'] } }),
  ]
  const all = [tag, ...blocks]
  const ws: StoredWorkspace = { blocks: all, activeId: '', savedAt: 1 }
  const dir = mkdtempSync(join(tmpdir(), 'qua-search-cand-'))
  const opened = openLibraryDb(join(dir, 'qua.db'))
  assert.equal(opened.status, 'created')
  const db = opened.db!
  applyRowWrites(db, workspaceToRowWrites(ws))
  const ids = new Set(all.map((b) => b.id))
  const texts = ftsSourceTexts(ws, ids)
  const tokens = new Map(texts.map((x) => [x.key, tokenize(x.text)]))
  const built = buildAllFtsWrites(ws, tokens)
  applyRowWrites(db, [
    ...built.writes,
    { table: 'meta', op: 'upsert', key: { key: 'fts_state' }, values: { value: 'ready' } },
    { table: 'meta', op: 'upsert', key: { key: 'fts_rowid_seq' }, values: { value: String(built.nextRowid) } },
  ])

  const byId = new Map(all.map((b) => [b.id, b]))
  const find = (id: string): Block | undefined => byId.get(id)
  const hitsOf = (match: { match: string; exact?: true }): string[] => {
    const out: string[] = []
    walkForest(ws.blocks, (b) => {
      if (contentMatches(b, match, find)) out.push(b.id)
    })
    return out
  }
  const candidatesOf = (match: { match: string; exact?: true }): string[] => {
    const plan = candidateBuildOf({ where: { search: match } }, undefined, [], {}).plan
    assert.equal(plan.k, 'search', `搜索条件应编译为候选计划：${JSON.stringify(match)}`)
    const out: string[] = []
    let after: string | null = null
    for (let i = 0; i < 100; i++) {
      const page = readCandidatePage(db, plan, { after, limit: 3 })
      out.push(...page.ids)
      after = page.next
      if (after === null) break
    }
    return out
  }
  for (const match of [
    { match: '计划' },
    { match: '计划', exact: true },
    { match: 'jihua' },
    { match: '反面板' },
    { match: '反链面板' },
    { match: 'Project Plan' },
    { match: '项目标签' },
    { match: '隐藏别名' },
  ]) {
    const hits = hitsOf(match)
    const candidates = new Set(candidatesOf(match))
    for (const id of hits) assert.ok(candidates.has(id), `${JSON.stringify(match)} 命中块 ${id} 不在候选中`)
  }
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
