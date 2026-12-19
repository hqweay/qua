/**
 * 设置 → AI 能力页的静态契约：页签/装配在、文案中英齐全、只用 --ui-* token、
 * 以及敏感操作（清除 token、校验后保存、调用共享纯函数）没有在 DOM 里另造一份逻辑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('设置 → AI 新增 Skills / MCP / 网页三页签，装配层给出扫描、重新扫描、定位、探测与测试桥', () => {
  const aiConfig = read('src/ui/settings/ai-config.ts')
  const main = read('src/main.ts')
  const preload = read('electron/preload.ts')
  const bridge = read('src/core/storage/ipc-adapter.ts')
  const cap = read('src/ui/settings/ai-capabilities.ts')
  const electronMain = read('electron/main.ts')

  assert.match(aiConfig, /type AiTab = 'providers' \| 'agents' \| 'model' \| 'recipes' \| 'skills' \| 'mcp' \| 'web'/)
  assert.match(aiConfig, /\{ tab: 'skills', label: 'ui\.ai\.tab\.skills', icon: 'book-open' \}/)
  assert.match(aiConfig, /\{ tab: 'mcp', label: 'ui\.ai\.tab\.mcp', icon: 'server' \}/)
  assert.match(aiConfig, /\{ tab: 'web', label: 'ui\.ai\.tab\.web', icon: 'globe' \}/)
  assert.match(aiConfig, /new AiSkillsView\(capDeps\)/)
  assert.match(aiConfig, /new AiMcpView\(capDeps\)/)
  assert.match(aiConfig, /new AiWebView\(capDeps\)/)
  assert.match(aiConfig, /this\.skillsView\.mount\(host\)/)
  assert.match(aiConfig, /this\.mcpView\.mount\(host\)/)
  assert.match(aiConfig, /this\.webView\.mount\(host\)/)

  assert.match(main, /skills: \(\) => skillsSnapshotNow\(\)/)
  assert.match(main, /refreshSkills: \(\) => refreshFileSkillScan\(\)/)
  assert.match(main, /function refreshFileSkillScan\(\)[\s\S]*?bridge\.aiScanSkills\(\)[\s\S]*?sanitizeAgentSkillFileScan\(raw\)/)
  assert.match(main, /system: prependGlobalSystemPrompt\(ai\.globalSystemPrompt, system\)/)
  assert.match(main, /setupAssistantCompletion\(\{[\s\S]*?skills: \(\) => enabledAgentSkills\(skillsSnapshotNow\(\)\.skills\)/)
  assert.doesNotMatch(main, /createAgentSkill|ensureAgentSkillBlockInTx/)
  assert.doesNotMatch(aiConfig, /createAgentSkill/)
  assert.match(main, /mcpProbe: async \(server\) =>[\s\S]*?LIBRARY_BRIDGE\?\.aiMcpProbe\?\.\(clean\)/)
  assert.match(main, /webTest: async \(cfg, query\) =>[\s\S]*?LIBRARY_BRIDGE\?\.aiWebTest\?\.\(\{ web: clean, query \}\)/)
  assert.match(main, /saveAi: \(next\) => \{[\s\S]*?LIBRARY_BRIDGE\?\.aiWebConfig\?\.\(next\.web\)/)
  assert.match(main, /syncAiWebConfig\(\)/)
  assert.match(main, /\.\.\.\(ai\.web \? \{ web: ai\.web \} : \{\}\),\s*\n\s*\.\.\.\(ai\.mcpServers\?\.length \? \{ externalMcp: ai\.mcpServers \} : \{\}\)/)
  assert.match(preload, /aiWebConfig:[\s\S]*?ipcRenderer\.send\('qua:ai\/web-config', cfg\)/)
  assert.match(preload, /aiWebTest:[\s\S]*?ipcRenderer\.invoke\('qua:web\/test', req\)/)
  assert.match(preload, /aiMcpProbe:[\s\S]*?ipcRenderer\.invoke\('qua:ai\/mcp-probe', server\)/)
  assert.match(preload, /aiScanSkills:[\s\S]*?ipcRenderer\.invoke\('qua:ai\/skills\/scan'\)/)
  assert.match(electronMain, /ipcMain\.handle\('qua:ai\/skills\/scan', \(\) => scanLocalAgentSkills\(\)\)/)
  assert.match(bridge, /aiWebConfig\?\(cfg: unknown\): void/)
  assert.match(bridge, /aiWebTest\?\(req: \{ web\?: unknown; query\?: string \}\): Promise<unknown>/)
  assert.match(bridge, /aiMcpProbe\?\(server: unknown\): Promise<unknown>/)
  assert.match(bridge, /aiScanSkills\?\(\): Promise<unknown>/)

  assert.match(cap, /validateExternalMcpServer\(candidate, this\.servers\(\)\)/)
  assert.match(cap, /this\.deps\.setSecret\(server\.id, ''\)/)
  assert.match(cap, /validateWebSearchDraft\(/)
  assert.match(cap, /validateWebFetchDraft\(/)
  assert.match(cap, /webSearchSecretId\(this\.provider\)/)
  assert.match(cap, /setAgentSkillOverride\(ai\.skills, skill\.id, !skill\.enabled\)/)
  assert.match(cap, /groupAgentSkills\(snapshot\.skills\)/)
  assert.match(cap, /this\.deps\.refreshSkills/)
  assert.doesNotMatch(cap, /createAgentSkill|createForm|aiSkillsCreate|ui\.ai\.skills\.create/)
  assert.doesNotMatch(aiConfig, /ui\.ai\.skills\.create|createForm/)
  assert.match(aiConfig, /sec\.append\(this\.globalPromptCard\(\), sectionHead\('ui\.ai\.section'/)
  assert.match(aiConfig, /dataset\.aiGlobalPromptInput|dataset\.aiGlobalPromptSave/)
  assert.match(aiConfig, /normalizeGlobalSystemPrompt\(textarea\.value\)/)
})

test('AI 能力页新文案中英齐全（含动态错误码键），设置页无裸中文/裸色值/非 token 颜色变量', () => {
  const zh = read('src/core/infra/msg.ts')
  const en = ['src/core/infra/msg-en-1.ts', 'src/core/infra/msg-en-2.ts', 'src/core/infra/msg-en-3.ts', 'src/core/infra/msg-en-4.ts']
    .map(read)
    .join('\n')
  const cap = read('src/ui/settings/ai-capabilities.ts')
  const aiConfig = read('src/ui/settings/ai-config.ts')
  const keys = new Set<string>()
  for (const m of `${cap}\n${aiConfig}`.matchAll(/'((?:ui\.ai\.(?:skills|mcp|web|globalPrompt)|ui\.ai\.tab\.(?:skills|mcp|web))\.[A-Za-z0-9_.-]+)'/g)) {
    keys.add(m[1]!)
  }
  const dynamicKeys = [
    'ui.ai.skills.issue.missingName',
    'ui.ai.skills.issue.missingDescription',
    'ui.ai.skills.issue.duplicateName',
    'ui.ai.skills.issue.emptyBody',
    'ui.ai.skills.issue.tooMany',
    'ui.ai.skills.issue.unreadable',
    'ui.ai.mcp.err.required',
    'ui.ai.mcp.err.badId',
    'ui.ai.mcp.err.badName',
    'ui.ai.mcp.err.duplicate',
    'ui.ai.mcp.err.badTransport',
    'ui.ai.mcp.err.badUrl',
    'ui.ai.mcp.err.tooLong',
    'ui.ai.mcp.err.badHeader',
    'ui.ai.mcp.err.tooMany',
    'ui.ai.web.badProvider',
    'ui.ai.web.missingEndpoint',
    'ui.ai.web.badEndpoint',
    'ui.ai.web.badMaxResults',
    'ui.ai.web.badTimeout',
    'ui.ai.web.badMaxBytes',
    'ui.ai.web.badDomain',
    'ui.ai.web.err.not-configured',
    'ui.ai.web.err.no-key',
    'ui.ai.web.err.bad-args',
    'ui.ai.web.err.bad-url',
    'ui.ai.web.err.blocked-host',
    'ui.ai.web.err.unsupported',
    'ui.ai.web.err.timeout',
    'ui.ai.web.err.network',
    'ui.ai.web.err.http',
    'ui.ai.web.err.bad-response',
    'ui.ai.web.err.redirect-limit',
  ]
  for (const key of dynamicKeys) keys.add(key)
  assert.ok(keys.size > 50)
  for (const key of keys) {
    assert.match(zh, new RegExp(`'${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}':`), `zh missing ${key}`)
    assert.match(en, new RegExp(`'${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}':`), `en missing ${key}`)
  }
  const css = read('src/styles/ai-capabilities.css')
  assert.doesNotMatch(css, /var\(--c-/)
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  assert.match(css, /@media \(max-width: 560px\)/)
  assert.match(css, /min-width: 0/)
})
