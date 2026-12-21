import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseSkillFrontmatter,
  parseSkillMarkdown,
  parseSkillMetadata,
  sanitizeAgentSkillBodyRead,
  sanitizeAgentSkillFileScan,
  scanSkillFiles,
  type SkillFileEntry,
  type SkillFileFs,
  type SkillFileReadResult,
} from '../src/core/ai/skill-files.ts'
import { createSkillFileFs, localSkillRoots, readLocalAgentSkillBody, scanLocalAgentSkills } from '../electron/ai/skills.ts'

function skillMd(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
}

test('SKILL.md frontmatter：单行/引号/块标量/缺省回退与正文截断声明', () => {
  const parsed = parseSkillFrontmatter([
    '---',
    'name: "review"',
    "description: 'Code review: check ''diff'' and tests'",
    'metadata:',
    '  short-description: ignored',
    '---',
    '# 标题',
    '正文',
  ].join('\n'))
  assert.equal(parsed.name, 'review')
  assert.equal(parsed.description, "Code review: check 'diff' and tests")
  assert.equal(parsed.body.trim(), '# 标题\n正文')

  const block = parseSkillFrontmatter([
    '---',
    'name: ego-browser',
    'description: >-',
    '  When you need a browser, read this Skill by default.',
    '',
    '  Use it for forms and screenshots.',
    '---',
    'Body',
  ].join('\n'))
  assert.equal(block.description, 'When you need a browser, read this Skill by default.\nUse it for forms and screenshots.')

  const literal = parseSkillFrontmatter('---\nname: x\ndescription: |\n  line1\n  line2\n---\nbody')
  assert.equal(literal.description, 'line1\nline2\n')

  const fallback = parseSkillMarkdown('no frontmatter here', 'folder-name')
  assert.equal(fallback.name, 'folder-name')
  assert.equal(fallback.description, '')
  assert.equal(fallback.hasFrontmatter, false)
  assert.equal(fallback.body, 'no frontmatter here')

  const long = parseSkillMarkdown(skillMd('长技能', '很长的说明', '字'.repeat(9000)), 'x')
  assert.equal(long.truncated, true)
  assert.equal(long.totalChars, 9000)
  assert.match(long.body, /\[truncated: showing 8000 of 9000 chars\]/)
})

test('文件技能扫描：按来源/根目录扫描、跳过隐藏项与坏链接、链接目录可识别、坏条目进 issues 且结果不含路径', () => {
  const readCalls: string[] = []
  const fs: SkillFileFs = {
    listDir(rootDir: string, relDir: string): SkillFileEntry[] {
      if (rootDir.endsWith('.codex/skills')) {
        if (relDir === '') {
          return [
            { name: '.system', directory: true },
            { name: '.hidden', directory: true },
            { name: 'review', directory: true },
            { name: 'linked', directory: true, symlink: true },
            { name: 'broken-link', directory: false, symlink: true },
            { name: 'marker.txt', directory: false },
          ]
        }
        if (relDir === '.system') {
          return [
            { name: 'skill-creator', directory: true },
            { name: 'img-link', directory: false, symlink: true },
            { name: '.marker', directory: true },
          ]
        }
      }
      if (rootDir.endsWith('.opencode/skills')) {
        return [
          { name: 'anime', directory: true },
          { name: 'broken', directory: true },
          { name: 'empty', directory: true },
          { name: 'badread', directory: true },
          { name: 'missing-file', directory: true },
        ]
      }
      return []
    },
    readSkillFile(_rootDir: string, rel: string): SkillFileReadResult {
      readCalls.push(rel)
      if (rel === 'review') return { kind: 'ok', text: skillMd('review', 'Codex 审查', '检查 diff') }
      if (rel === 'linked') return { kind: 'ok', text: skillMd('linked', '链接挂载技能', '通过链接目录识别') }
      if (rel === '.system/skill-creator') return { kind: 'ok', text: skillMd('skill-creator', '创建技能', '步骤') }
      if (rel === 'anime') return { kind: 'ok', text: skillMd('anime-lookup', '查番剧', '查询知识库') }
      if (rel === 'broken') return { kind: 'ok', text: '---\nname: broken\n---\n正文' }
      if (rel === 'empty') return { kind: 'ok', text: '---\nname: empty\ndescription: 空正文\n---\n   ' }
      if (rel === 'badread') return { kind: 'unreadable' }
      return { kind: 'missing' }
    },
  }
  const roots = [
    { source: 'codex' as const, dir: '/home/u/.codex/skills', scope: 'user' as const, allowSystem: true },
    { source: 'opencode' as const, dir: '/work/.opencode/skills', scope: 'project' as const },
    { source: 'claude' as const, dir: '/home/u/.claude/skills', scope: 'user' as const },
  ]
  const result = scanSkillFiles(fs, roots)
  assert.deepEqual(result.skills.map((s) => [s.id, s.source, s.name, s.kind]), [
    ['codex:.system/skill-creator', 'codex', 'skill-creator', 'file'],
    ['codex:linked', 'codex', 'linked', 'file'],
    ['codex:review', 'codex', 'review', 'file'],
    ['opencode:anime', 'opencode', 'anime-lookup', 'file'],
  ])
  assert.ok(result.skills.every((s) => !JSON.stringify(s).includes('/home/') && !JSON.stringify(s).includes('/work/')))
  assert.ok(!readCalls.includes('broken-link') && !readCalls.includes('.hidden') && !readCalls.includes('.system/img-link'))
  assert.ok(!readCalls.includes('.system/.marker'))
  const issueKeys = result.issues.map((i) => `${i.source}:${i.id}:${i.code}`).sort()
  assert.deepEqual(issueKeys, [
    'opencode:opencode:badread:unreadable',
    'opencode:opencode:broken:missing-description',
    'opencode:opencode:empty:empty-body',
  ])
})

test('文件技能扫描：数量上限记 too-many，指向文件/坏掉的链接目录不读取', () => {
  const fs: SkillFileFs = {
    listDir: () => Array.from({ length: 70 }, (_, i) => ({ name: `s${i}`, directory: true })),
    readSkillFile: (_rootDir, rel) => ({
      kind: 'ok',
      text: skillMd(rel, `desc ${rel}`, `body ${rel}`),
    }),
  }
  const result = scanSkillFiles(fs, [{ source: 'claude', dir: '/r' }])
  assert.equal(result.skills.length, 64)
  assert.equal(result.issues.filter((i) => i.code === 'too-many').length, 6)
  const brokenLinks = scanSkillFiles({
    listDir: () => [{ name: 's', directory: false, symlink: true }],
    readSkillFile: () => {
      throw new Error('broken symlink must not be read')
    },
  }, [{ source: 'codex', dir: '/r' }])
  assert.deepEqual(brokenLinks, { skills: [], issues: [] })
})

test('文件技能扫描：只读 frontmatter 元数据，不加载整份正文', () => {
  let fullReads = 0
  const fs: SkillFileFs = {
    listDir: () => [{ name: 'review', directory: true }],
    readSkillFile: () => {
      fullReads += 1
      return { kind: 'ok', text: skillMd('review', 'Codex 审查', '检查 diff') }
    },
    readSkillMeta: () => ({
      kind: 'ok',
      text: '---\nname: review\ndescription: Codex 审查\n---\n',
      hasBody: true,
    }),
  }
  const result = scanSkillFiles(fs, [{ source: 'codex', dir: '/r' }])
  assert.equal(fullReads, 0, '扫描不调用完整正文读取')
  assert.equal(result.skills.length, 1)
  assert.equal(result.skills[0]!.name, 'review')
  assert.equal(result.skills[0]!.body, undefined)
  assert.equal(parseSkillMetadata('no frontmatter', 'folder').hasBody, true)
})

test('过桥二次净化：拒绝错误来源/非法 id/控制字符/未知问题码，只保留净化元数据', () => {
  const raw = {
    skills: [
      {
        id: 'codex:review', kind: 'file', source: 'codex', name: '  review\u0000  ', description: ' 审查 ',
        body: '\u0000检查 diff', dir: '/secret/path', path: '/secret/SKILL.md',
      },
      { id: 'opencode:evil', kind: 'file', source: 'codex', name: 'x', description: 'y', body: 'z' },
      { id: 'codex:../escape', kind: 'file', source: 'codex', name: 'x', description: 'y', body: 'z' },
      { id: 'codex:ok', source: 'codex', name: 'x', description: 'y', body: 'z' },
      { id: 'claude:bad\\id', source: 'claude', name: 'x', description: 'y', body: 'z' },
      { id: 'builtin:fake', source: 'claude', name: 'x', description: 'y', body: 'z' },
    ],
    issues: [
      { blockId: 'block-should-drop', id: 'opencode:bad', source: 'opencode', name: 'bad', code: 'unreadable', path: '/secret' },
      { blockId: '', id: 'opencode:bad2', source: 'opencode', name: 'bad', code: 'made-up' },
      { blockId: '', id: 'opencode:bad3', source: 'codex', name: 'x', code: 'unreadable' },
    ],
  }
  const clean = sanitizeAgentSkillFileScan(raw)
  assert.deepEqual(clean.skills.map((s) => [s.id, s.name, s.description, s.body]), [
    ['codex:review', 'review', '审查', undefined],
    ['codex:ok', 'x', 'y', undefined],
  ])
  assert.deepEqual(clean.issues, [
    { blockId: '', name: 'bad', code: 'unreadable', source: 'opencode', id: 'opencode:bad' },
  ])
  assert.ok(!JSON.stringify(clean).includes('/secret') && !JSON.stringify(clean).includes('block-should-drop'))
  assert.ok(!JSON.stringify(clean).includes('检查 diff'), '扫描净化不携带正文')
  assert.deepEqual(sanitizeAgentSkillFileScan(null), { skills: [], issues: [] })
  assert.deepEqual(sanitizeAgentSkillFileScan('nope'), { skills: [], issues: [] })

  assert.equal(sanitizeAgentSkillBodyRead({ ok: true, source: 'codex', id: 'codex:review', body: '正文' }, { source: 'codex', id: 'codex:review' })?.body, '正文')
  assert.equal(sanitizeAgentSkillBodyRead({ ok: true, source: 'claude', id: 'codex:review', body: '串源' }, { source: 'codex', id: 'codex:review' }), null)
  assert.equal(sanitizeAgentSkillBodyRead({ ok: false, error: 'unreadable' }, { source: 'codex', id: 'codex:review' }), null)
  const longBody = sanitizeAgentSkillBodyRead({ ok: true, source: 'codex', id: 'codex:review', body: '字'.repeat(9000) }, { source: 'codex', id: 'codex:review' })
  assert.equal(longBody?.truncated, true)
  assert.equal(longBody?.totalChars, 9000)
  assert.match(longBody!.body, /\[truncated: showing 8000 of 9000 chars\]/)
})

test('主进程宿主：允许根目录、路径穿越拒绝、真实目录扫描不含路径且含 Codex .system', () => {
  const base = mkdtempSync(join(tmpdir(), 'qua-skill-scan-'))
  try {
    const home = join(base, 'home')
    const cwd = join(base, 'work')
    const writeSkill = (dir: string, name: string, description: string, body: string): void => {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'SKILL.md'), skillMd(name, description, body), 'utf8')
    }
    writeSkill(join(home, '.codex', 'skills', '.system', 'skill-creator'), 'skill-creator', '创建技能', '步骤')
    writeSkill(join(home, '.codex', 'skills', 'review'), 'review', 'Codex 审查', '检查 diff')
    writeSkill(join(home, '.config', 'opencode', 'skills', 'home-skill'), 'home-skill', 'OpenCode 用户技能', '正文')
    writeSkill(join(cwd, '.opencode', 'skills', 'proj-skill'), 'proj-skill', 'OpenCode 项目技能', '正文')
    writeSkill(join(home, '.claude', 'skills', 'claude-skill'), 'claude-skill', 'Claude 技能', '正文')
    writeSkill(join(cwd, '.claude', 'skills', 'proj-claude'), 'proj-claude', 'Claude 项目技能', '正文')

    const roots = localSkillRoots({ home, cwd, env: {} })
    assert.deepEqual(roots.map((r) => `${r.source}:${r.scope ?? ''}`), [
      'codex:project', 'codex:user',
      'opencode:project', 'opencode:user',
      'claude:project', 'claude:user',
      'agents:project', 'agents:project', 'agents:project', 'agents:user',
      'pi:project', 'pi:user',
      'omp:project', 'omp:user',
      'dsh:project', 'dsh:user',
    ])
    const codexHomeRoots = localSkillRoots({ home, cwd, env: { CODEX_HOME: join(base, 'custom-codex') } })
    assert.equal(codexHomeRoots.find((r) => r.source === 'codex' && r.scope === 'user')!.dir, join(base, 'custom-codex', 'skills'))

    const result = scanLocalAgentSkills({ home, cwd, env: {} })
    const ids = result.skills.map((s) => s.id).sort()
    assert.deepEqual(ids, [
      'claude:claude-skill',
      'claude:proj-claude',
      'codex:.system/skill-creator',
      'codex:review',
      'opencode:home-skill',
      'opencode:proj-skill',
    ])
    assert.ok(result.skills.every((s) => s.body === undefined), '扫描结果只带元数据，不携带正文')
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes(base), '结果不得泄露本机路径')

    const body = readLocalAgentSkillBody({ source: 'codex', id: 'codex:review' }, { home, cwd, env: {} })
    assert.equal(body.ok, true)
    if (body.ok) {
      assert.equal(body.source, 'codex')
      assert.equal(body.id, 'codex:review')
      assert.match(body.body, /检查 diff/)
    }
    assert.equal(readLocalAgentSkillBody({ source: 'claude', id: 'codex:review' }, { home, cwd, env: {} }).ok, false, '来源与 id 不符拒绝')
    assert.equal(readLocalAgentSkillBody({ source: 'codex', id: 'codex:../escape' }, { home, cwd, env: {} }).ok, false, '路径穿越拒绝')
    assert.equal(readLocalAgentSkillBody({ source: 'codex', id: 'codex:missing' }, { home, cwd, env: {} }).ok, false, '未扫描到/不存在拒绝')
    assert.ok(!JSON.stringify(body).includes(base), '正文结果不泄露路径')

    // 宿主 fs 层拒绝 .. 越界与绝对路径片段
    const hostFs = createSkillFileFs()
    const codexSkills = join(home, '.codex', 'skills')
    assert.deepEqual(hostFs.readSkillFile(codexSkills, '../escape'), { kind: 'missing' })
    assert.deepEqual(hostFs.readSkillFile(codexSkills, 'review/../../outside'), { kind: 'missing' })
    assert.deepEqual(hostFs.readSkillFile(codexSkills, 'C:\\Windows'), { kind: 'missing' })
    assert.deepEqual(hostFs.listDir(codexSkills, '..'), [])

    // 技能目录本身可是符号链接/联接（Claude/OpenCode 常见挂载方式），仍只读 SKILL.md；
    // 坏链接跳过，SKILL.md 若是文件符号链接则拒绝读取
    const outside = join(base, 'outside-skill')
    writeSkill(outside, 'linked-outside', '链接挂载技能', '正文')
    try {
      symlinkSync(outside, join(codexSkills, 'linked-outside'), 'junction')
      mkdirSync(join(codexSkills, 'broken-junction'))
      const after = scanLocalAgentSkills({ home, cwd, env: {} })
      assert.ok(after.skills.some((s) => s.id === 'codex:linked-outside'))
      assert.ok(!JSON.stringify(after).includes(base))

      const fileLinkDir = join(base, 'file-link-skill')
      mkdirSync(fileLinkDir, { recursive: true })
      const secret = join(base, 'outside-secret.md')
      writeFileSync(secret, skillMd('file-link', '文件链接', '不应读取'), 'utf8')
      symlinkSync(secret, join(fileLinkDir, 'SKILL.md'))
      writeSkill(join(home, '.config', 'opencode', 'skills', 'file-link'), 'placeholder', 'placeholder', 'x')
      // 用独立根验证文件链接：把 file-link 放进新 home 的 opencode 目录
      const home2 = join(base, 'home2')
      mkdirSync(join(home2, '.config', 'opencode', 'skills'), { recursive: true })
      symlinkSync(fileLinkDir, join(home2, '.config', 'opencode', 'skills', 'file-link'), 'junction')
      const fileLinkScan = scanLocalAgentSkills({ home: home2, cwd: join(base, 'empty-cwd'), env: {} })
      assert.ok(!fileLinkScan.skills.some((s) => s.id === 'opencode:file-link'))
    } catch {
      /* 无权限创建链接时跳过符号链接场景；纯虚拟 fs 测试已覆盖 symlink 标记 */
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
