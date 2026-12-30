import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ASSISTANT_SESSION_DRAFT_MAX, ASSISTANT_SESSION_MAX, ASSISTANT_SESSION_MESSAGE_MAX,
  assistantSessionDayBucket, assistantSessionDayKey, assistantSessionPreview,
  assistantSessionTitle, createAssistantSessionRecord,
  defaultAssistantSessions, filterAssistantSessions, groupAssistantSessions,
  normalizeAssistantChildThread, normalizeAssistantSessions,
  recoverInterruptedAssistantSessions, removeAssistantSession, renameAssistantSession, setActiveAssistantSession, sortAssistantSessions,
  shouldClearAssistantDraftAfterSubmit, toggleAssistantSessionFavorite, updateAssistantSessionDraft,
  type AssistantSessionRecord, type AssistantSessionsState,
} from '../src/core/ai/assistant-sessions.ts'
import { childPermissionLimit, clampChildPermission } from '../src/core/ai/assistant-permission.ts'
import {
  createDeviceStore, createLocalStorageAdapter, DEFAULT_PREFS, DEVICE_KEY, normalizePrefs,
  type Prefs,
} from '../src/core/infra/workspace.ts'
import { assistantChatInput } from '../src/core/ai/assistant.ts'
import { installMemoryLocalStorage, peekMemoryLocalStorage, resetMemoryLocalStorage } from './storage/test-local-storage.ts'

installMemoryLocalStorage()

const materials = (name = '验收页') => ({
  kind: 'page' as const,
  pageId: 'p1',
  name,
  scope: [{ id: 'b1', via: [] }, { id: 'b2', via: [] }],
})

const session = (id: string, at: number, over: Partial<AssistantSessionRecord> = {}): AssistantSessionRecord => ({
  ...createAssistantSessionRecord({ id, materials: materials(), now: at }),
  ...over,
})

const stateOf = (sessions: AssistantSessionRecord[], activeId: string | null = sessions[0]?.id ?? null): AssistantSessionsState => ({
  activeId,
  sessions,
})

test('提交只清除仍对应原输入的受限草稿，完整上限与超长同前缀都可消费', () => {
  const max = ASSISTANT_SESSION_DRAFT_MAX
  const exact = 'a'.repeat(max)
  assert.equal(shouldClearAssistantDraftAfterSubmit(exact, exact, exact), true, '刚好 20,000 字符可清除')
  const padded = '  question  '
  assert.equal(shouldClearAssistantDraftAfterSubmit(padded.trim(), padded, padded), true, 'UI 先 trim 提交值时仍清除原草稿')

  const longer = `${exact}b`
  assert.equal(shouldClearAssistantDraftAfterSubmit(longer, exact, exact), true, '20,001 字符发送完整输入后可清除其存储前缀')
  const paddedLong = `${' '.repeat(2)}${'a'.repeat(max - 2)}b`
  assert.equal(shouldClearAssistantDraftAfterSubmit(paddedLong.trim(), paddedLong.slice(0, max), paddedLong.slice(0, max)), true, '有首尾空白且超长时也识别存储前缀')
  assert.equal(shouldClearAssistantDraftAfterSubmit(longer, exact, 'b'.repeat(max)), false, '发送后输入的新草稿不能被清除')
  assert.equal(shouldClearAssistantDraftAfterSubmit(longer, `${'z'}${exact.slice(1)}`, `${'z'}${exact.slice(1)}`), false, '相同长度但不同前缀的另一草稿不能被清除')
  assert.equal(shouldClearAssistantDraftAfterSubmit(longer, exact, '另一会话草稿'), false, '会话切换后的独立草稿不匹配旧 runtime 快照')
})

test('会话记录默认形状、标题/摘要回退', () => {
  const fresh = createAssistantSessionRecord({ id: 's1', materials: materials('贴纸页'), now: 1000 })
  assert.equal(fresh.title, '')
  assert.equal(fresh.createdAt, 1000)
  assert.equal(fresh.updatedAt, 1000)
  assert.equal(fresh.draft, '')
  assert.deepEqual(fresh.messages, [])
  assert.equal(fresh.permission, 'approval')
  assert.equal(fresh.selectedModel, '')
  assert.equal(assistantSessionTitle(fresh, '未命名'), '贴纸页', '无问题/草稿时标题回退材料页名')
  assert.equal(assistantSessionPreview(fresh), '贴纸页')

  const withDraft = { ...fresh, materials: { kind: 'explicit' as const, scope: [] }, draft: '  待问的问题  ' }
  assert.equal(assistantSessionTitle(withDraft, '未命名'), '待问的问题', '草稿作为标题次选')
  assert.equal(assistantSessionPreview(withDraft), '待问的问题')
  assert.equal(assistantSessionTitle({ ...withDraft, draft: '' }, '未命名'), '未命名', '全空时才用本地化兜底')

  const answered = {
    ...fresh,
    title: '  自定义   名称  ',
    messages: [{
      question: '首条问题',
      text: '',
      sources: [],
    }, {
      question: '第二条',
      text: '最后一条回答正文',
      sources: [{ id: 'b1', text: '出处' }],
    }],
  }
  assert.equal(assistantSessionTitle(answered, '未命名'), '自定义 名称', '自定义标题折叠空白并优先')
  assert.equal(assistantSessionPreview(answered), '最后一条回答正文')
  assert.equal(assistantSessionTitle({ ...answered, title: '' }, '未命名'), '首条问题', '无自定义名时取首条问题')
})

test('会话搜索按标题与摘要大小写不敏感过滤；空查询保持原序', () => {
  const items = [
    { id: 'a', title: '番剧清单', preview: '暗黑灯火的状态' },
    { id: 'b', title: 'Reading Notes', preview: 'MCP edits' },
    { id: 'c', title: '大纲整理', preview: '页面结构' },
  ]
  assert.deepEqual(filterAssistantSessions(items, '  ').map(item => item.id), ['a', 'b', 'c'])
  assert.deepEqual(filterAssistantSessions(items, '番剧').map(item => item.id), ['a'])
  assert.deepEqual(filterAssistantSessions(items, 'mcp').map(item => item.id), ['b'], '摘要也参与匹配且不区分大小写')
  assert.deepEqual(filterAssistantSessions(items, '页面').map(item => item.id), ['c'])
  assert.deepEqual(filterAssistantSessions(items, '不存在'), [])
  assert.notEqual(filterAssistantSessions(items, ''), items, '返回新数组，调用方可安全持有')
})

test('会话按本地创建日期分今天/昨天/具体日期，收藏置顶成组且搜索后仍保持', () => {
  const local = (y: number, m: number, d: number, h = 12, min = 0): number => new Date(y, m - 1, d, h, min, 0, 0).getTime()
  const now = local(2026, 12, 18, 15, 0)
  assert.equal(assistantSessionDayKey(now), '2026-12-18')
  assert.equal(assistantSessionDayBucket(now, local(2026, 12, 18, 0, 0)), 'today')
  assert.equal(assistantSessionDayBucket(now, local(2026, 12, 17, 23, 59)), 'yesterday')
  assert.equal(assistantSessionDayBucket(now, local(2026, 12, 16, 23, 59)), 'earlier')
  assert.equal(assistantSessionDayBucket(now, local(2026, 12, 19, 8, 0)), 'today', '未来时间也收进今天组')

  const items = [
    { id: 'fav-old', createdAt: local(2026, 12, 10), favorite: true, title: '收藏旧会话', preview: '' },
    { id: 'today-a', createdAt: local(2026, 12, 18, 9), title: '今天会话', preview: '' },
    { id: 'yest', createdAt: local(2026, 12, 17, 10), title: '昨天会话', preview: '' },
    { id: 'fav-today', createdAt: local(2026, 12, 18, 11), favorite: true, title: '收藏新会话', preview: '' },
    { id: 'older', createdAt: local(2026, 12, 15, 8), title: '更早会话', preview: '' },
    { id: 'older2', createdAt: local(2026, 12, 16, 8), title: '次早会话', preview: '' },
  ]
  const groups = groupAssistantSessions(items, now)
  assert.deepEqual(
    groups.map(group => [group.kind, group.date, group.items.map(item => item.id)]),
    [
      ['favorite', '', ['fav-old', 'fav-today']],
      ['today', '', ['today-a']],
      ['yesterday', '', ['yest']],
      ['date', '2026-12-16', ['older2']],
      ['date', '2026-12-15', ['older']],
    ],
    '收藏不分日期统一置顶，其余按创建日今天/昨天/具体日期，日期组由新到旧，组内保持原序',
  )
  assert.deepEqual(groupAssistantSessions([], now), [], '空列表不产出空组')

  const searched = filterAssistantSessions(items, '收藏')
  const searchedGroups = groupAssistantSessions(searched, now)
  assert.equal(searchedGroups.length, 1)
  assert.equal(searchedGroups[0]!.kind, 'favorite')
  assert.deepEqual(searchedGroups[0]!.items.map(item => item.id), ['fav-old', 'fav-today'], '搜索跨组过滤后收藏组仍置顶')
})

test('会话收藏可切换、旧数据缺字段不补写，收藏随设备偏好往返且不动更新时间', () => {
  const a = session('a', 100)
  const b = session('b', 200)
  const faved = toggleAssistantSessionFavorite([a, b], 'a')
  assert.equal(faved.find(s => s.id === 'a')!.favorite, true)
  assert.equal(faved.find(s => s.id === 'a')!.updatedAt, 100, '收藏不改更新时间')
  assert.equal('favorite' in (faved.find(s => s.id === 'b')!), false, '只翻目标会话')
  const unfaved = toggleAssistantSessionFavorite(faved, 'a')
  assert.equal('favorite' in (unfaved.find(s => s.id === 'a')!), false, '取消收藏移除可选字段')
  assert.deepEqual(toggleAssistantSessionFavorite([a, b], 'missing'), [a, b], '未知会话原样返回')

  const normalized = normalizeAssistantSessions({
    activeId: 'fav',
    sessions: [
      { id: 'fav', createdAt: 1, updatedAt: 3, favorite: true },
      { id: 'plain', createdAt: 1, updatedAt: 2 },
      { id: 'bad', createdAt: 1, updatedAt: 1, favorite: 'yes' },
    ],
  })
  assert.equal(normalized.sessions.find(s => s.id === 'fav')!.favorite, true, '收藏标记归一保留')
  assert.equal('favorite' in (normalized.sessions.find(s => s.id === 'plain')!), false, '旧会话缺收藏字段时不补写')
  assert.equal('favorite' in (normalized.sessions.find(s => s.id === 'bad')!), false, '非布尔收藏值丢弃')
})

test('排序按最近更新、重命名与草稿更新改时间、活跃切换与删除安全落点', () => {
  const a = session('a', 100)
  const b = session('b', 300)
  const c = session('c', 200)
  const sorted = sortAssistantSessions([a, b, c])
  assert.deepEqual(sorted.map(s => s.id), ['b', 'c', 'a'])
  assert.notEqual(sorted, [a, b, c], '排序返回新数组而不原地改入参')

  const renamed = renameAssistantSession(sorted, 'a', '  新标题  ', 400)
  assert.equal(renamed.find(s => s.id === 'a')!.title, '新标题')
  assert.equal(renamed.find(s => s.id === 'a')!.updatedAt, 400)
  assert.equal(renamed.find(s => s.id === 'a')!.createdAt, 100, '重命名不动创建时间')
  const cleared = renameAssistantSession(renamed, 'a', '   ', 500)
  assert.equal(cleared.find(s => s.id === 'a')!.title, '', '清空标题回落到派生标题')

  const drafted = updateAssistantSessionDraft(stateOf(renamed, 'b'), 'a', '草稿', 600)
  assert.equal(drafted.sessions.find(s => s.id === 'a')!.draft, '草稿')
  assert.equal(drafted.sessions.find(s => s.id === 'a')!.updatedAt, 600)
  assert.equal(drafted.sessions.find(s => s.id === 'b')!.draft, '', '草稿只改目标会话')
  assert.equal(updateAssistantSessionDraft(drafted, 'missing', 'x', 700), drafted, '未知会话不改状态')

  assert.equal(setActiveAssistantSession(drafted, 'missing').activeId, null, '悬空活跃 id 不进入状态')
  assert.equal(setActiveAssistantSession(drafted, 'c').activeId, 'c')

  const activeB = stateOf(sortAssistantSessions([drafted.sessions[0]!, drafted.sessions[1]!, drafted.sessions[2]!]), 'b')
  const removedB = removeAssistantSession(activeB, 'b')
  assert.equal(removedB.removed?.id, 'b')
  assert.equal(removedB.nextActiveId, 'a', '删除当前会话落到剩余里最近更新的一条')
  assert.equal(removedB.state.activeId, 'a')
  assert.deepEqual(removedB.state.sessions.map(s => s.id).sort(), ['a', 'c'])

  const activeC = stateOf(activeB.sessions, 'c')
  const removedOther = removeAssistantSession(activeC, 'a')
  assert.equal(removedOther.state.activeId, 'c', '删除非当前会话保持当前活跃不变')

  const empty = removeAssistantSession(stateOf([session('only', 100)]), 'only')
  assert.equal(empty.nextActiveId, null, '删空后活跃落点为 null')
  assert.deepEqual(empty.state.sessions, [])
})

test('损坏数据降级：坏会话/重复 id/坏字段逐项丢弃，截断上限并修正活跃 id', () => {
  assert.deepEqual(normalizeAssistantSessions(undefined), defaultAssistantSessions())
  assert.deepEqual(normalizeAssistantSessions('nope'), defaultAssistantSessions())

  const raw = {
    activeId: 'gone',
    sessions: [
      null,
      'bad',
      { id: '' },
      { id: 'dup', createdAt: 10, updatedAt: 20, draft: 'first' },
      { id: 'dup', createdAt: 90, updatedAt: 99, draft: 'second' },
      {
        id: 'good',
        title: '  标题  ',
        createdAt: -5,
        updatedAt: 'bad',
        draft: 'd'.repeat(ASSISTANT_SESSION_DRAFT_MAX + 50),
        selectedModel: 'cfg:model',
        permission: 'weird',
        reasoningTarget: 'cfg:model',
        reasoningSelected: 'high',
        messages: [
          { question: '', text: 'orphan' },
          { question: '问', text: '答', sources: [{ id: 'b1', text: '证' }, { id: 'b1', text: '重复' }, { id: '' }, 'bad'] },
          ...Array.from({ length: ASSISTANT_SESSION_MESSAGE_MAX + 5 }, (_, i) => ({ question: 'q' + i, text: 'a' + i, sources: [] })),
        ],
        materials: {
          kind: 'page',
          pageId: 'p1',
          name: '页',
          scope: [{ id: 'b1', via: ['m1', 'm1', '', 2] }, { id: 'b1', via: [] }, { id: '' }, null],
        },
        attachments: [
          { id: 'a1', name: 'n.md', kind: 'markdown', size: 12, text: 'hello' },
          { id: 'a1', name: 'dup.md', kind: 'markdown', size: 12, text: 'dup' },
          { id: 'a2', name: 'bad.exe', kind: 'exe', size: 1, text: 'x' },
          { id: '', name: 'x', kind: 'text', size: 1, text: 'x' },
          { id: 'a3', name: 'empty', kind: 'text', size: 1, text: '' },
          { id: 'a4', name: 'big', kind: 'text', size: 1, text: 'x'.repeat(999999) },
        ],
      },
      { id: 'page-no-id', materials: { kind: 'page', pageId: '', scope: [] } },
    ],
  }
  const normalized = normalizeAssistantSessions(raw)
  assert.deepEqual(normalized.sessions.map(s => s.id), ['dup', 'good', 'page-no-id'], '合法会话按更新时间排序，重复保留首条')
  assert.equal(normalized.activeId, 'dup', '悬空 activeId 回到最新一条')
  assert.equal(normalized.sessions[0]!.draft, 'first', '重复 id 保留首条')

  const good = normalized.sessions.find(s => s.id === 'good')!
  assert.equal(good.title, '标题')
  assert.equal(good.createdAt, 0, '负时间回落到 0')
  assert.equal(good.updatedAt, 0, '坏时间回落到创建时间')
  assert.equal(good.draft.length, ASSISTANT_SESSION_DRAFT_MAX, '草稿按上限截断')
  assert.equal(good.permission, 'approval', '未知权限回落默认需同意')
  assert.equal(good.selectedModel, 'cfg:model')
  assert.equal(good.messages.length, ASSISTANT_SESSION_MESSAGE_MAX, '消息条数封顶')
  assert.equal(good.messages[0]!.question, '问', '空问题消息被丢弃、重复出处清洗后保留')
  assert.deepEqual(good.messages[0]!.sources, [{ id: 'b1', text: '证' }])
  assert.equal(good.messages[1]!.question, 'q0')
  assert.equal(good.materials.kind, 'page')
  assert.deepEqual(good.materials.scope, [{ id: 'b1', via: ['m1'] }], '作用域按 id 去重并清洗 via')
  assert.deepEqual(good.attachments, [{ id: 'a1', name: 'n.md', kind: 'markdown', size: 12, text: 'hello' }], '附件坏项与重复 id 丢弃')

  const explicitFallback = normalizeAssistantSessions({
    sessions: [{ id: 'p', materials: { kind: 'page', pageId: '', name: 'x', scope: [{ id: 'b', via: [] }] } }],
  })
  assert.deepEqual(explicitFallback.sessions[0]!.materials, { kind: 'explicit', scope: [{ id: 'b', via: [] }] }, '缺 pageId 的页材料降级为显式作用域')
  const explicitEmpty = normalizeAssistantSessions({
    sessions: [{ id: 'e', materials: { kind: 'explicit', scope: [] } }],
  })
  assert.deepEqual(explicitEmpty.sessions[0]!.materials, { kind: 'explicit', scope: [] }, '空显式作用域可恢复')
})

test('消息内联引用与附件快照随会话归一与设备持久化往返', () => {
  const raw = {
    activeId: 's1',
    sessions: [{
      id: 's1',
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        question: '看看 @页1 和 [图片 1] 与 [文件 notes.md]',
        text: '已看',
        sources: [],
        mentions: [
          { id: 'p1', kind: 'page', name: '页1' },
          { id: 'bad', kind: 'weird', name: '忽略' },
          { id: 'p1', kind: 'page', name: '重复' },
        ],
        attachments: [
          {
            id: 'a1', name: 'shot.png', kind: 'image', size: 8,
            placeholder: '[图片 1]', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA',
          },
          { id: 'a2', name: 'notes.md', kind: 'markdown', size: 5, placeholder: '[文件 notes.md]' },
          {
            id: 'a3', name: 'bad.png', kind: 'image', size: 4,
            placeholder: '[图片 2]', mime: 'image/png', dataUrl: 'https://example.test/x.png',
          },
          { id: 'bad', name: 'x.exe', kind: 'exe', size: 1 },
        ],
      }],
    }],
  }
  const normalized = normalizeAssistantSessions(raw)
  const message = normalized.sessions[0]!.messages[0]!
  assert.deepEqual(message.mentions, [{ id: 'p1', kind: 'page', name: '页1' }])
  assert.deepEqual(message.attachments, [
    {
      id: 'a1', name: 'shot.png', kind: 'image', size: 8,
      placeholder: '[图片 1]', mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA',
    },
    { id: 'a2', name: 'notes.md', kind: 'markdown', size: 5, placeholder: '[文件 notes.md]' },
    { id: 'a3', name: 'bad.png', kind: 'image', size: 4, placeholder: '[图片 2]', mime: 'image/png' },
  ])
  const pref = normalizePrefs({ ...DEFAULT_PREFS, assistantSessions: normalized })
  assert.deepEqual(pref.assistantSessions.sessions[0]!.messages[0], message)
})

test('未知权限值归一为需同意；refs 与图片附件归一保留，坏图片丢弃', () => {
  const normalized = normalizeAssistantSessions({
    activeId: 'legacy',
    sessions: [
      {
        id: 'legacy',
        createdAt: 10,
        updatedAt: 20,
        permission: 'legacy-unknown',
        materials: {
          kind: 'explicit',
          scope: [],
          refs: [
            { id: 'p1', kind: 'page', name: '空页', scope: [] },
            { id: 'b1', kind: 'block', name: '空镜', scope: [{ id: 'b1', via: [] }] },
          ],
        },
        attachments: [
          { id: 'img1', name: 'shot.png', kind: 'image', size: 8, mime: 'image/png', dataUrl: 'data:image/png;base64,AAAA' },
          { id: 'bad-url', name: 'x.png', kind: 'image', size: 1, mime: 'image/png', dataUrl: 'https://example.test/x.png' },
          { id: 'bad-mime', name: 'x.png', kind: 'image', size: 1, mime: 'image/png', dataUrl: 'data:image/jpeg;base64,AAAA' },
        ],
      },
      { id: 'approval', createdAt: 1, updatedAt: 4, permission: 'approval' },
      { id: 'full', createdAt: 1, updatedAt: 2, permission: 'full' },
      { id: 'read', createdAt: 1, updatedAt: 3, permission: 'read' },
    ],
  })
  const legacy = normalized.sessions.find(s => s.id === 'legacy')!
  assert.equal(legacy.permission, 'approval')
  assert.equal(normalized.sessions.find(s => s.id === 'approval')!.permission, 'approval')
  assert.equal(normalized.sessions.find(s => s.id === 'full')!.permission, 'full')
  assert.equal(normalized.sessions.find(s => s.id === 'read')!.permission, 'read')
  assert.equal(legacy.materials.refs?.length, 2)
  assert.deepEqual(legacy.materials.refs?.map(ref => [ref.kind, ref.id, ref.name]), [
    ['page', 'p1', '空页'], ['block', 'b1', '空镜'],
  ])
  assert.deepEqual(legacy.materials.scope, [{ id: 'b1', via: [] }])
  assert.deepEqual(legacy.attachments.map(a => a.id), ['img1'])
  assert.equal(legacy.attachments[0]!.kind, 'image')
  assert.equal(legacy.attachments[0]!.mime, 'image/png')
  assert.equal(legacy.attachments[0]!.text, '')
})

test('assistant session message round-trips a normalized plan snapshot and drops invalid plans', () => {
  const plan = { steps: [
    { step: '找出证据', status: 'completed' },
    { step: '核对材料', status: 'in_progress' },
  ], explanation: '分两步完成' }
  const normalized = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      ...createAssistantSessionRecord({ id: 's1', materials: materials(), now: 1 }),
      messages: [
        { question: 'q', text: '', sources: [], runId: 'run-plan', plan },
        { question: 'q2', text: 'answer', sources: [], plan: { steps: [{ step: '', status: 'running' }] } },
      ],
    }],
  })
  assert.deepEqual(normalized.sessions[0]?.messages[0]?.plan, plan)
  assert.equal(normalized.sessions[0]?.messages[0]?.runId, 'run-plan')
  assert.equal(normalized.sessions[0]?.messages[1]?.plan, undefined)
  assert.deepEqual(normalizeAssistantSessions(normalized).sessions[0]?.messages[0]?.plan, plan,
    'device preference normalization preserves the last valid plan snapshot')
})

test('损坏字段在合法消息里也逐个清洗，并保留上限 50 条最新会话', () => {
  const one = normalizeAssistantSessions({
    sessions: [{
      id: 's',
      messages: [
        { question: '问', text: '答', sources: [{ id: 'b1', text: '证', name: '块' }, { id: 'b1', text: '重复' }, { id: '' }] },
        { question: '', text: 'orphan' },
        { question: '没有正文', text: 42 },
      ],
      attachments: [],
    }],
  }).sessions[0]!
  assert.deepEqual(one.messages, [{ question: '问', text: '答', sources: [{ id: 'b1', text: '证', name: '块' }] }])

  const many: AssistantSessionRecord[] = []
  for (let i = 0; i < ASSISTANT_SESSION_MAX + 12; i++) {
    many.push(session('s' + i, 1000 + i))
  }
  const capped = normalizeAssistantSessions({ activeId: 's0', sessions: many })
  assert.equal(capped.sessions.length, ASSISTANT_SESSION_MAX, '最多保留 50 条最新会话')
  assert.equal(capped.sessions[0]!.id, 's' + (ASSISTANT_SESSION_MAX + 11), '最新在前')
  assert.equal(capped.sessions[capped.sessions.length - 1]!.id, 's12', '最旧的 12 条被截掉')
  assert.equal(capped.activeId, capped.sessions[0]!.id, '活跃会话被截掉时回落到最新一条')
})

test('设备偏好归一与 qua.device 落盘往返：会话随设备保存，损坏整格回默认且不存明文密钥', async () => {
  assert.deepEqual(normalizePrefs(undefined).assistantSessions, defaultAssistantSessions())
  assert.deepEqual(normalizePrefs({ assistantSessions: 'bad' as unknown as AssistantSessionsState }).assistantSessions, defaultAssistantSessions())

  const record = session('s1', 1234, {
    title: '验收会话',
    favorite: true,
    draft: '问题草稿',
    messages: [{ question: '问', text: '答', sources: [{ id: 'b1', text: '证' }] }],
    attachments: [{ id: 'a1', name: 'n.md', kind: 'markdown', size: 5, text: 'hello' }],
    selectedModel: 'cfg-1:model-a',
    permission: 'read',
    reasoningTarget: 'cfg-1:model-a',
    reasoningSelected: 'high',
  })
  const state: AssistantSessionsState = { activeId: 's1', sessions: [record] }
  const normalized = normalizePrefs({ ...DEFAULT_PREFS, assistantSessions: state })
  assert.deepEqual(normalized.assistantSessions, state)
  assert.equal(JSON.stringify(normalized.assistantSessions).includes('apiKey'), false, '会话存储不携带密钥字段')
  assert.equal(JSON.stringify(normalized.assistantSessions).includes('secret'), false)

  resetMemoryLocalStorage()
  const key = `${DEVICE_KEY}-sessions-test`
  const store = createDeviceStore(createLocalStorageAdapter(key))
  const saved = await store.save({
    prefs: { ...DEFAULT_PREFS, assistantSessions: state } as Prefs,
    folded: {},
    bodyFolded: {},
  })
  assert.equal(saved.ok, true)
  const raw = peekMemoryLocalStorage(key) ?? ''
  assert(raw.includes('cfg-1:model-a'), '只存 configId:model 选择值')
  assert.equal(raw.includes('apiKey'), false)
  assert.equal(raw.includes('sk-'), false)
  const loaded = await store.load()
  assert.deepEqual(loaded.prefs.assistantSessions, state, '重启读回会话列表、草稿、消息、材料与选择')

  const corruptKey = `${DEVICE_KEY}-sessions-corrupt`
  const corruptStore = createDeviceStore(createLocalStorageAdapter(corruptKey))
  const corruptSaved = await corruptStore.save({
    prefs: { ...DEFAULT_PREFS, assistantSessions: { activeId: 'nope', sessions: [null, { id: 'x', draft: 3 }] } as unknown as AssistantSessionsState },
    folded: {},
    bodyFolded: {},
  })
  assert.equal(corruptSaved.ok, true)
  const recovered = await corruptStore.load()
  assert.equal(recovered.prefs.assistantSessions.sessions.length, 1, '坏会话项丢弃但不影响设备打开')
  assert.equal(recovered.prefs.assistantSessions.sessions[0]!.id, 'x')
  assert.equal(recovered.prefs.assistantSessions.activeId, 'x', '活跃 id 修正到尚存会话')
})

test('子会话权限上限：缺省 cap 只读封顶，归一化不补写不提权，正常父会话不变', () => {
  assert.equal(childPermissionLimit(undefined), 'full')
  assert.equal(clampChildPermission('full', undefined), 'full')
  assert.equal(clampChildPermission('approval', undefined), 'approval')
  assert.equal(childPermissionLimit({}), 'read')
  assert.equal(clampChildPermission('full', {}), 'read')
  assert.equal(clampChildPermission('read', {}), 'read')
  assert.equal(childPermissionLimit({ permissionCap: 'read', proposalCap: false }), 'read')
  assert.equal(childPermissionLimit({ permissionCap: 'write', proposalCap: false }), 'full')
  assert.equal(childPermissionLimit({ permissionCap: 'write', proposalCap: true }), 'approval')
  assert.equal(clampChildPermission('full', { permissionCap: 'write', proposalCap: true }), 'approval')
  assert.equal(clampChildPermission('read', { permissionCap: 'write', proposalCap: false }), 'read')

  const legacy = normalizeAssistantChildThread({
    parentSessionId: 'p', libraryId: 'lib', source: 'delegated', sourceId: 'dt-legacy',
    permissionCap: 'bogus', proposalCap: 'yes',
  })
  assert.ok(legacy)
  assert.equal('permissionCap' in legacy, false)
  assert.equal('proposalCap' in legacy, false)
  assert.equal(clampChildPermission('full', legacy), 'read')
  const explicit = normalizeAssistantChildThread({
    parentSessionId: 'p', libraryId: 'lib', source: 'delegated', sourceId: 'dt-write',
    permissionCap: 'write', proposalCap: false,
  })
  assert.ok(explicit)
  assert.equal(explicit.permissionCap, 'write')
  assert.equal(explicit.proposalCap, false)
  assert.equal(clampChildPermission('full', explicit), 'full')
  const unreported = normalizeAssistantChildThread({
    parentSessionId: 'p', libraryId: 'lib', source: 'native', sourceId: 'child-unreported',
    initialStatus: 'unreported',
  })
  assert.equal(unreported?.initialStatus, 'unreported', 'child-thread records preserve the parent-closed unknown status')
})

test('设备态在途轮次归一：pendingRun 只留安全快照，坏项丢弃不补字段', () => {
  const normalized = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2, materials: { kind: 'explicit', scope: [] },
      messages: [{
        question: '旧问题', text: '中断中', sources: [], interrupted: true,
        answeredAt: 3,
      }],
      pendingRun: {
        runId: 'run-1', question: '在途问题', askedAt: 10, accepted: true,
        targetKey: '["cfg-a","http://x","m"]', provider: 'opencode-acp',
        providerInstance: 'opencode:cfg-a', token: 'secret',
      },
    }],
  })
  const record = normalized.sessions[0]!
  assert.deepEqual(record.pendingRun, {
    runId: 'run-1', question: '在途问题', askedAt: 10, accepted: true,
    targetKey: '["cfg-a","http://x","m"]', provider: 'opencode-acp',
    providerInstance: 'opencode:cfg-a',
  })
  assert.equal(JSON.stringify(record).includes('secret'), false)
  assert.deepEqual(record.messages[0]?.interrupted, true, '读路径保留中断标记')
  const bad = normalizeAssistantSessions({
    sessions: [{ id: 's2', createdAt: 1, updatedAt: 1, materials: { kind: 'explicit', scope: [] }, pendingRun: { runId: '', question: 'q' } }],
  }).sessions[0]!
  assert.equal('pendingRun' in bad, false, '缺 runId 的 pendingRun 丢弃')
})

test('重启按真实接受态恢复：未接受回草稿不重发，已接受记 interrupted 不算成功，保留已保存历史', () => {
  const saved = { question: '已保存问题', text: '已保存回答', sources: [] }
  const accepted = session('s1', 10, {
    messages: [saved],
    pendingRun: {
      runId: 'run-acc', question: '已接受但未知结果', askedAt: 11, accepted: true,
      targetKey: '["cfg"]', provider: 'opencode-acp', providerInstance: 'opencode:cfg',
    },
  })
  const unaccepted = session('s2', 20, {
    messages: [saved],
    draft: '手头草稿',
    pendingRun: {
      runId: 'run-sent', question: '只发出未接受', askedAt: 21, accepted: false,
      targetKey: '["cfg"]', provider: 'opencode-acp', providerInstance: 'opencode:cfg',
    },
  })
  const plain = session('s3', 30)
  const recovered = recoverInterruptedAssistantSessions(stateOf([accepted, unaccepted, plain], 's1'))
  assert.deepEqual(recovered.recovered.map(item => [item.sessionId, item.runId, item.outcome, item.accepted]), [
    ['s1', 'run-acc', 'interrupted', true],
    ['s2', 'run-sent', 'unaccepted', false],
  ])
  const [r1, r2] = recovered.state.sessions
  assert.equal('pendingRun' in r1!, false)
  assert.deepEqual(r1!.messages[0], saved, '已保存历史原样保留')
  assert.equal(r1!.messages.length, 2)
  const interrupted = r1!.messages[1]!
  assert.equal(interrupted.question, '已接受但未知结果')
  assert.equal(interrupted.text, '', '未知结果不写正文，不标成功')
  assert.equal(interrupted.answeredAt, undefined, '无落定时刻（非成功）')
  assert.equal(interrupted.interrupted, true)
  assert.equal(r1!.draft, '', '已接受不回到待发草稿，避免重复发送')
  assert.equal('pendingRun' in r2!, false)
  assert.deepEqual(r2!.messages, [saved], '未接受不写入 assistant 历史')
  assert.equal(r2!.draft, '只发出未接受\n手头草稿', '未接受问题回到草稿且保留已有草稿，不自动重发')
  assert.equal(recovered.state.sessions[2], plain, '无在途轮次的会话原样保留')

  const noop = recoverInterruptedAssistantSessions(stateOf([plain]))
  assert.deepEqual(noop.recovered, [])
  assert.equal(noop.state.sessions[0], plain)
})


test('重启恢复合并超限时保留新草稿和完整问题，满历史仍受限且不重发', () => {
  const max = ASSISTANT_SESSION_DRAFT_MAX
  const limit = ASSISTANT_SESSION_MESSAGE_MAX
  const saved = Array.from({ length: limit }, (_, i) => ({ question: 'q' + i, text: 'answer', sources: [] }))
  for (const [accepted, question, draft, messages] of [
    [false, 'q', 'd'.repeat(max - 2) + 'XY', []],
    [false, 'q'.repeat(max), 'next', []],
    [true, 'q'.repeat(max), 'next', saved],
    [false, 'q'.repeat(max), 'next', saved],
  ] as const) {
    const pendingRun = { runId: 'r', question, accepted, askedAt: 2, libraryId: 'original' }
    const input = stateOf([session('s', 1, { draft, pendingRun, messages: [...messages] })])
    const { state, recovered } = recoverInterruptedAssistantSessions(input)
    const restored = normalizeAssistantSessions(JSON.parse(JSON.stringify(state)))
    const record = restored.sessions[0]!
    assert.equal(record.draft.length, draft.length)
    assert.equal(record.draft, draft)
    assert.equal(record.pendingRun, undefined)
    assert.equal(recovered[0]?.outcome, accepted ? 'interrupted' : 'unaccepted')
    assert.equal(record.messages.length, Math.min(limit, messages.length + 1))
    assert.deepEqual(record.messages.slice(0, -1), messages.slice(1 - limit))
    assert.deepEqual(record.messages.at(-1), {
      question, text: '', sources: [], askedAt: 2, libraryId: 'original', interrupted: true,
    })
    assert.equal(recoverInterruptedAssistantSessions(restored).state, restored)
  }
  const draft = 'x'.repeat(max - 2)
  const pendingRun = { runId: 'fit', question: 'q', accepted: false, askedAt: 3 }
  const fit = recoverInterruptedAssistantSessions(stateOf([session('fit', 1, { draft, pendingRun })])).state.sessions[0]!
  assert.equal(fit.draft, 'q\n' + draft)
  assert.deepEqual(fit.messages, [])
})

test('中断轮次呈现：中文字典明确提示且不作为模型上下文，不显示空回答', () => {
  const zh = readFileSync(new URL('../src/core/infra/msg.ts', import.meta.url), 'utf8')
  const en = readFileSync(new URL('../src/core/infra/msg-en-4.ts', import.meta.url), 'utf8')
  const ui = readFileSync(new URL('../src/ui/overlay/ai-batch.ts', import.meta.url), 'utf8')
  assert.match(zh, /'ui\.ai\.turn\.interrupted': '上次回复已中断'/, '中文字典明确提示上次回复已中断')
  assert.match(en, /'ui\.ai\.turn\.interrupted': 'Last reply was interrupted'/)
  assert.match(ui, /if \(turn\.interrupted === true\) \{[\s\S]*?t\('ui\.ai\.turn\.interrupted'\)[\s\S]*?return answer/, '中断轮次渲染明确提示而不是空回答')
  for (const key of ['ui.ai.native.ownerConflict', 'ui.ai.native.ownerAmbiguous']) {
    assert.match(zh, new RegExp("'" + key.replace(/\./g, '\\.') + "'"), '中文字典包含归属阻断提示')
    assert.match(en, new RegExp("'" + key.replace(/\./g, '\\.') + "'"), '英文字典包含归属阻断提示')
  }
  const prompt = assistantChatInput('新问题', [{ question: '旧问题', text: '', interrupted: true }], { libraryId: 'lib-a' })
  assert.equal(prompt.prompt.user, '新问题')
  assert.equal(prompt.prompt.context, undefined, '中断轮次不作为模型上下文')
  assert.equal(prompt.history.length, 0)
})

test('消息附件文本预览与引用名称随会话归一往返；旧数据缺省不补造', () => {
  const raw = {
    activeId: 's1',
    sessions: [{
      id: 's1',
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        question: '问',
        text: '答',
        sources: [{ id: 'b1', text: '证', name: '页/块' }],
        attachments: [{
          id: 'a1', name: 'notes.md', kind: 'markdown', size: 12,
          placeholder: '[文件 notes.md]', preview: '第一行\n  第二行',
        }],
      }],
    }],
  }
  const normalized = normalizeAssistantSessions(raw)
  const message = normalized.sessions[0]!.messages[0]!
  assert.deepEqual(message.sources, [{ id: 'b1', text: '证', name: '页/块' }])
  assert.deepEqual(message.attachments, [{
    id: 'a1', name: 'notes.md', kind: 'markdown', size: 12,
    placeholder: '[文件 notes.md]', preview: '第一行 第二行',
  }])
  const legacy = normalizeAssistantSessions({
    activeId: 's1',
    sessions: [{
      id: 's1', createdAt: 1, updatedAt: 2,
      messages: [{
        question: '旧问', text: '旧答', sources: [],
        attachments: [{ id: 'a2', name: 'old.txt', kind: 'text', size: 3, placeholder: '[文件 old.txt]' }],
      }],
    }],
  })
  assert.deepEqual(legacy.sessions[0]!.messages[0]!.attachments, [
    { id: 'a2', name: 'old.txt', kind: 'text', size: 3, placeholder: '[文件 old.txt]' },
  ], '旧附件无预览字段不补造')
})
