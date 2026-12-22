/**
 * 改名后的**增量 FTS 更新**（属性定义名 / 选项名 / 标签名）：
 * 共享投影把属性名、属性可读值与 `_belongsTo` 标签名编进 FTS 行后，改名不能等手动重建；
 * 每一步都与同一份模型的全量重建逐查询对拍，并覆盖桌面工作集未装载依赖块的 SQL 路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cut } from 'jieba-wasm'
import { pinyin } from 'pinyin-pro'
import { mkBlock } from '../../src/core/model/model.ts'
import { uuidv7Hex } from '../../src/core/model/ids.ts'
import { BlockStore } from '../../src/core/model/store.ts'
import { MemoryKb } from '../../src/core/kb/memory.ts'
import { mkTagBlock } from '../../src/core/identity/tags.ts'
import { mkPropDef } from '../../src/core/props/props.ts'
import { allChoicesOf, newChoiceId, patchChoice, setChoices } from '../../src/core/props/choices.ts'
import type { Op } from '../../src/core/kb/types.ts'
import type { Block } from '../../src/core/model/model.ts'
import type { RawLibraryRows, StoredWorkspace } from '../../src/core/storage/db-rows.ts'
import { workspaceToRowWrites } from '../../src/core/storage/db-rows.ts'
import { readBlockRows, readDependents, readDocRows, readRootIds } from '../../src/kernel/library/reads.ts'
import { applyRowWrites, openLibraryDb, searchFts, type Db } from '../../src/kernel/library/sqlite.ts'
import { compileMatch } from '../../src/core/search/query.ts'
import { tokenizeText, FTS_TOKENIZER_VERSION, type TokenizedText } from '../../src/core/search/tokenizer.ts'
import { SearchIndexer, tokenizeManyWith } from '../../src/app/search/indexer.ts'
import { rebuildSearch } from '../../src/app/search/rebuild.ts'
import { rebuildFtsStreaming } from '../../src/app/boot/fts-rebuild.ts'
import type { LibraryClient } from '../../src/core/storage/library-client.ts'

const tokenize = (text: string): TokenizedText => tokenizeText(text, cut, pinyin as never)
const tokenizeMany = tokenizeManyWith(tokenize)

function tempDb(t: { after: (fn: () => void) => void }): { db: Db } {
  const dir = mkdtempSync(join(tmpdir(), 'qua-fts-rename-'))
  const r = openLibraryDb(join(dir, 'qua.db'))
  assert.ok(r.status === 'created' || r.status === 'ok')
  const db = r.db!
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db }
}

function hitsOf(db: Db, text: string): string[] {
  const match = compileMatch(text)
  assert.ok(match, `查询 ${text} 应能编译`)
  return searchFts(db, match, 100)
    .map((h) => `${h.blockId}|${h.source}`)
    .sort()
}

async function rebuildInto(db: Db, store: BlockStore): Promise<SearchIndexer> {
  const indexer = new SearchIndexer(undefined, tokenizeMany)
  const r = await rebuildSearch({
    forest: () => store.blocks,
    indexer,
    save: async (w) => {
      applyRowWrites(db, w)
      return { ok: true }
    },
  })
  assert.equal(r.ok, true)
  return indexer
}

async function commit(db: Db, store: BlockStore, indexer: SearchIndexer, ops: readonly Op[]): Promise<void> {
  const plan = await indexer.plan({ blocks: store.blocks, activeId: '', savedAt: 1 }, ops)
  if (!plan) return
  applyRowWrites(db, plan.writes)
  plan.apply()
}

async function assertMatchesFullRebuild(
  t: { after: (fn: () => void) => void },
  incrementalDb: Db,
  store: BlockStore,
  queries: readonly string[],
): Promise<void> {
  const { db: fresh } = tempDb(t)
  await rebuildInto(fresh, store)
  for (const q of queries) {
    assert.deepEqual(hitsOf(incrementalDb, q), hitsOf(fresh, q), `增量结果应与全量重建一致：${q}`)
  }
}

test('属性定义改名：增量重铺成员属性行（属性名换新、旧名不再命中），与全量重建一致', async (t) => {
  const def = mkPropDef('阶段', 'select')
  const choiceId = newChoiceId()
  setChoices(def, [{ id: choiceId, label: '在看' }])
  const member = mkBlock('葬送', { props: { [def.id]: choiceId } })
  const store = new BlockStore([def, member])
  const kb = new MemoryKb(store)
  const { db } = tempDb(t)
  const indexer = await rebuildInto(db, store)

  assert.ok(hitsOf(db, '阶段').includes(`${member.id}|prop`), '改名前的属性名可搜')
  assert.ok(hitsOf(db, '在看').includes(`${member.id}|prop`), '可读选项名可搜（作为对照）')
  assert.ok(!hitsOf(db, '状态').includes(`${member.id}|prop`))

  await commit(db, store, indexer, kb.tx((tx) => tx.renameDef(def.id, '状态')).ops)

  assert.ok(!hitsOf(db, '阶段').includes(`${member.id}|prop`), '旧属性名不再经成员命中')
  assert.ok(hitsOf(db, '状态').includes(`${member.id}|prop`), '新属性名增量命中成员')
  assert.ok(hitsOf(db, '在看').includes(`${member.id}|prop`), '选项值不因属性改名丢失')
  await assertMatchesFullRebuild(t, db, store, ['阶段', '状态', '在看', '葬送'])
})

test('选项改名：增量重铺取值块属性行（可读值换新），与全量重建一致', async (t) => {
  const def = mkPropDef('状态', 'select')
  const choiceId = newChoiceId()
  setChoices(def, [{ id: choiceId, label: '在看' }])
  const member = mkBlock('葬送', { props: { [def.id]: choiceId } })
  const store = new BlockStore([def, member])
  const kb = new MemoryKb(store)
  const { db } = tempDb(t)
  const indexer = await rebuildInto(db, store)

  assert.ok(hitsOf(db, '在看').includes(`${member.id}|prop`), '改名前的选项名可搜')

  await commit(
    db,
    store,
    indexer,
    kb.tx((tx) =>
      tx.patch(def.id, (b) => setChoices(b, patchChoice(allChoicesOf(b), choiceId, (c) => ({ ...c, label: '已看' })))),
    ).ops,
  )

  assert.ok(!hitsOf(db, '在看').includes(`${member.id}|prop`), '旧选项名不再经值命中')
  assert.ok(hitsOf(db, '已看').includes(`${member.id}|prop`), '新选项名增量命中')
  assert.ok(hitsOf(db, '状态').includes(`${member.id}|prop`), '属性名不因选项改名丢失')
  await assertMatchesFullRebuild(t, db, store, ['在看', '已看', '状态', '葬送'])
})

test('标签改名：_tags / 行内 #提及 / _belongsTo / 引用属性值同步重铺，与全量重建一致', async (t) => {
  const tag = mkTagBlock('旧标签')
  const refDef = mkPropDef('相关', 'ref')
  const tagged = mkBlock('成员', { props: { _tags: [tag.id] } })
  const child = mkBlock('归属子块', { props: { _belongsTo: [tag.id] } })
  const inline = mkBlock([
    { id: uuidv7Hex(), t: 'ref', to: tag.id, label: '旧标签', flavor: 'tag' },
  ])
  const refHolder = mkBlock('引用属性', { props: { [refDef.id]: tag.id } })
  const store = new BlockStore([tag, refDef, tagged, child, inline, refHolder])
  const kb = new MemoryKb(store)
  const { db } = tempDb(t)
  const indexer = await rebuildInto(db, store)

  for (const [id, source] of [
    [tagged.id, 'tag'],
    [child.id, 'tag'],
    [inline.id, 'tag'],
    [refHolder.id, 'prop'],
  ] as const) {
    assert.ok(hitsOf(db, '旧标签').includes(`${id}|${source}`), `改名前行：${id}|${source}`)
  }

  await commit(db, store, indexer, kb.tx((tx) => tx.setAliases(tag.id, ['新标签'])).ops)

  for (const [id, source] of [
    [tagged.id, 'tag'],
    [child.id, 'tag'],
    [inline.id, 'tag'],
    [refHolder.id, 'prop'],
  ] as const) {
    assert.ok(!hitsOf(db, '旧标签').includes(`${id}|${source}`), `旧标签名不再经 ${id}|${source} 命中`)
    assert.ok(hitsOf(db, '新标签').includes(`${id}|${source}`), `新标签名增量命中 ${id}|${source}`)
  }
  await assertMatchesFullRebuild(t, db, store, ['旧标签', '新标签'])
})

test('桌面跨工作集：属性定义/标签改名经 SQL 依赖方把未装载依赖块一并重铺', async (t) => {
  const def = mkPropDef('状态', 'select')
  const choiceId = newChoiceId()
  setChoices(def, [{ id: choiceId, label: '在看' }])
  const tag = mkTagBlock('旧标签')
  const member = mkBlock('葬送', { props: { [def.id]: choiceId } })
  const child = mkBlock('归属子块', { props: { _belongsTo: [tag.id] } })
  const full: Block[] = [def, tag, member, child]
  const fullWs: StoredWorkspace = { blocks: full, activeId: '', savedAt: 1 }
  const { db: sqlDb } = tempDb(t)
  applyRowWrites(sqlDb, workspaceToRowWrites(fullWs))

  // 独立全量库只读依赖方 SQL：属性定义返回持有该属性键的块；标签返回 _belongsTo 归属块
  assert.ok(readDependents(sqlDb, def.id).prop.includes(member.id), '属性定义依赖方含取值块')
  assert.ok(readDependents(sqlDb, tag.id).tag.includes(child.id), '标签依赖方含 _belongsTo 子块')

  // 桌面工作集：只装定义与标签，成员/子块不在工作集；改名后靠 dependentsOf+loadBlocks 补入
  const partialBlocks: Block[] = [
    mkPropDef('状态', 'select', { _choices: [{ id: choiceId, label: '在看' }] }, def.id),
    { ...tag },
  ]
  const partialStore = new BlockStore(partialBlocks)
  const partial = { blocks: partialStore.blocks, activeId: '', savedAt: 1 }
  const loaded = new Set(partialBlocks.map((b) => b.id))
  const byId = new Map(full.map((b) => [b.id, b]))
  const fastTokenize = async (items: readonly { id: string; text: string }[]) =>
    new Map(items.map((x) => [x.id, { seg: x.text, chars: x.text, pinyin: '' }]))
  const indexer = new SearchIndexer(
    { map: new Map(), state: 'ready', rowidSeq: 0, tokenizer: FTS_TOKENIZER_VERSION },
    fastTokenize,
    {
      dependentsOf: async (id) => readDependents(sqlDb, id),
      loadBlocks: async (ids) => {
        for (const id of ids) {
          if (loaded.has(id)) continue
          const b = byId.get(id)
          if (b) {
            partialStore.blocks.push(b)
            loaded.add(id)
          }
        }
      },
    },
  )

  const kbDef = new MemoryKb(partialStore)
  const defOps = kbDef.tx((tx) => tx.renameDef(def.id, '新状态')).ops
  const defPlan = await indexer.plan(partial, defOps)
  assert.ok(defPlan)
  defPlan.apply()
  assert.ok(indexer.rowidOf(member.id, 'prop') !== undefined, '未装载成员随 SQL 依赖方重铺 prop 行')

  const tagOps = kbDef.tx((tx) => tx.setAliases(tag.id, ['新标签'])).ops
  const tagPlan = await indexer.plan(partial, tagOps)
  assert.ok(tagPlan)
  tagPlan.apply()
  assert.ok(indexer.rowidOf(child.id, 'tag') !== undefined, '未装载 _belongsTo 子块随 SQL 依赖方重铺 tag 行')
})

const emptyRows = (): RawLibraryRows => ({ blocks: [], props: [], aliases: [], lists: [], meta: {} })

test('跨根流式重建：仅 _belongsTo、无 _tags 的成员经父标签 helper 按父名命中，与全量投影一致', async (t) => {
  const parent = mkTagBlock('父标签')
  const member = mkBlock('成员正文', { props: { _belongsTo: [parent.id] } })
  const forest: Block[] = [parent, member]
  const ws: StoredWorkspace = { blocks: forest, activeId: '', savedAt: 1 }

  const streamDb = tempDb(t)
  const fullDb = tempDb(t)
  applyRowWrites(streamDb.db, workspaceToRowWrites(ws))
  applyRowWrites(fullDb.db, workspaceToRowWrites(ws))

  await rebuildInto(fullDb.db, new BlockStore(forest))
  const client: LibraryClient = {
    doc: async (ids) => ({ status: 'ok', value: readDocRows(streamDb.db, ids) }),
    blocks: async (ids) => ({ status: 'ok', value: readBlockRows(streamDb.db, ids) }),
    roots: async () => ({ status: 'ok', value: readRootIds(streamDb.db) }),
    identity: async () => ({ status: 'ok', value: emptyRows() }),
    ftsMap: async () => ({ status: 'ok', value: [] }),
    dependents: async () => ({ status: 'ok', value: { content: [], tag: [], prop: [] } }),
    candidates: async () => ({ status: 'ok', value: [] }),
    tree: async () => ({ status: 'ok', value: emptyRows() }),
    catalog: async () => ({ status: 'ok', value: {} as never }),
    relations: async () => ({ status: 'ok', value: { rows: [], ready: true } }),
  }
  const indexer = new SearchIndexer(undefined, tokenizeMany)
  const r = await rebuildFtsStreaming({
    client,
    store: {
      commitRaw: async (w: readonly { table: string }[]) => {
        applyRowWrites(streamDb.db, w as never)
        return { ok: true as const }
      },
    } as never,
    indexer,
  })
  assert.equal(r.ok, true)
  assert.equal(indexer.status, 'ready')

  for (const q of ['父标签', '成员正文']) {
    assert.deepEqual(hitsOf(streamDb.db, q), hitsOf(fullDb.db, q), `跨根流式与全量投影应一致：${q}`)
  }
  assert.ok(
    hitsOf(streamDb.db, '父标签').includes(`${member.id}|tag`),
    '仅 _belongsTo 的成员应按父标签名命中 tag 行（流式 helper 闭包须带 _belongsTo 父）',
  )
})
