/**
 * **设置 · AI · Skills / 外部 MCP / 网页工具** 三页的视图。
 *
 * 面不拥有数据：读 `deps.ai()` 活引用，写全部经 `deps.saveAi` / `deps.setSecret`；
 * 纯判据（技能扫描、MCP 校验、网页配置校验）都在 core/ai，DOM 里不另存一份答案。
 */
import '../../styles/ai-capabilities.css'
import {
  AGENT_SKILL_SOURCE_MSG_IDS,
  agentSkillSource,
  groupAgentSkills,
  setAgentSkillOverride,
  type AgentSkill,
  type AgentSkillIssue,
  type AgentSkillsSnapshot,
  type SkillBodyResult,
} from '../../core/ai/skills.ts'
import {
  normalizeExternalMcpServersPrefs,
  validateExternalMcpServer,
  type ExternalMcpIssue,
  type ExternalMcpServer,
  type ExternalMcpTransport,
} from '../../core/ai/mcp-servers.ts'
import {
  WEB_FETCH_MAX_BYTES_DEFAULT,
  WEB_FETCH_MAX_BYTES_MAX,
  WEB_FETCH_MAX_BYTES_MIN,
  WEB_FETCH_TIMEOUT_DEFAULT,
  WEB_FETCH_TIMEOUT_MAX,
  WEB_FETCH_TIMEOUT_MIN,
  WEB_SEARCH_MAX_RESULTS_DEFAULT,
  WEB_SEARCH_MAX_RESULTS_LIMIT,
  WEB_SEARCH_PROVIDERS,
  normalizeWebPrefs,
  resolveWebConfig,
  validateWebFetchDraft,
  validateWebSearchDraft,
  webSearchSecretId,
  type AiWebPrefs,
  type WebSearchOutcome,
  type WebSearchProvider,
} from '../../core/ai/web.ts'
import type { AiPrefs } from '../../core/ai/config.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { renderIcon, type IconName } from '../../view/icons.ts'

export interface McpProbeView {
  ok: boolean
  state: 'ok' | 'auth' | 'http' | 'timeout' | 'network' | 'bad-response'
  status?: number
  serverName?: string
  message?: string
}

export interface AiCapabilitiesDeps {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
  hasSecret: (id: string) => Promise<boolean>
  setSecret: (id: string, secret: string) => Promise<{ ok: boolean }>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  confirm?: (o: { title: string; body?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }) => void
  newId: () => string
  /** 实时扫描库/属性定义/偏好后的技能快照（主进程装配层给，含文件系统技能缓存） */
  skills?: () => AgentSkillsSnapshot
  /** 重新扫描本机技能目录并更新缓存（设置页刷新按钮与首次挂载用；缺省只重画当前快照） */
  refreshSkills?: () => Promise<AgentSkillsSnapshot | void>
  /** 预览时按需读取技能正文（扫描快照不携带全文） */
  loadSkillBody?: (skill: AgentSkill) => Promise<SkillBodyResult | null> | SkillBodyResult | null
  locateBlock?: (id: string) => void
  mcpProbe?: (server: ExternalMcpServer) => Promise<McpProbeView>
  webTest?: (cfg: AiWebPrefs, query: string) => Promise<WebSearchOutcome>
}

/* ------------------------------------------------------------ 共享 DOM 小件 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

function iconButton(labelId: MsgId, icon: IconName, onClick: () => void, extraClass = 'ui-btn'): HTMLButtonElement {
  const btn = el('button', extraClass)
  btn.type = 'button'
  const iconEl = el('span', 'ai-cap-btn-icon')
  renderIcon(iconEl, `lucide:${icon}`, icon, 'sm')
  btn.append(iconEl, document.createTextNode(t(labelId)))
  btn.addEventListener('click', onClick)
  return btn
}

function textButton(labelId: MsgId, onClick: () => void, extraClass = 'ui-btn'): HTMLButtonElement {
  const btn = el('button', extraClass)
  btn.type = 'button'
  btn.textContent = t(labelId)
  btn.addEventListener('click', onClick)
  return btn
}

function switchButton(label: string, checked: boolean, onClick: () => void): HTMLButtonElement {
  const btn = el('button', 'ui-switch')
  btn.type = 'button'
  btn.setAttribute('role', 'switch')
  btn.setAttribute('aria-checked', String(checked))
  btn.setAttribute('aria-label', label)
  btn.dataset.tip = label
  btn.addEventListener('click', onClick)
  return btn
}

function head(titleId: MsgId, hintId: MsgId, action?: HTMLElement): HTMLElement {
  const wrap = el('div', 'ai-cap-head')
  const intro = el('div', 'ai-cap-intro')
  const title = el('h2', 'settings-sec-title')
  title.textContent = t(titleId)
  const hint = el('p', 'settings-hint')
  hint.textContent = t(hintId)
  intro.append(title, hint)
  wrap.append(intro)
  if (action) wrap.append(action)
  return wrap
}

let fieldSeq = 0

function isFormControl(node: HTMLElement): boolean {
  return node.tagName === 'INPUT' || node.tagName === 'SELECT' || node.tagName === 'TEXTAREA'
}

function field(labelId: MsgId, control: HTMLElement, opts?: { hintId?: MsgId; key?: string }): HTMLElement {
  // div + label[for] 而不是 label 包住整行：组合控件（输入框＋按钮）也只有一个可访问名，提示不进名字
  const row = el('div', 'ai-cap-field')
  if (opts?.key) row.dataset.aiCapField = opts.key
  const label = el('label', 'settings-label')
  const target = isFormControl(control) ? control : control.querySelector<HTMLElement>('input,select,textarea')
  if (target) {
    if (!target.id) target.id = `ai-cap-field-${++fieldSeq}`
    label.htmlFor = target.id
  }
  label.textContent = t(labelId)
  row.append(label, control)
  if (opts?.hintId) {
    const hint = el('p', 'settings-hint')
    hint.textContent = t(opts.hintId)
    row.append(hint)
  }
  return row
}

function errorLine(text = ''): HTMLElement {
  const p = el('p', 'settings-hint ai-cap-error')
  p.dataset.bad = '1'
  p.setAttribute('role', 'alert')
  p.textContent = text
  p.hidden = text === ''
  return p
}

/** 重画列表前记住焦点所在的按钮，重画后还给同一枚（键盘连按不丢焦点） */
function captureListFocus(host: HTMLElement, attrs: readonly string[]): { attr: string; value: string } | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !host.contains(active)) return null
  for (const attr of attrs) {
    const value = active.getAttribute(attr)
    if (value !== null) return { attr, value }
  }
  return null
}

function restoreListFocus(host: HTMLElement, focus: { attr: string; value: string } | null): void {
  if (!focus) return
  const escaped = focus.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  host.querySelector<HTMLElement>(`[${focus.attr}="${escaped}"]`)?.focus({ preventScroll: true })
}

function statusLine(text = ''): HTMLElement {
  const p = el('p', 'settings-hint ai-cap-status')
  p.setAttribute('role', 'status')
  p.setAttribute('aria-live', 'polite')
  p.textContent = text
  p.hidden = text === ''
  return p
}

function skillIssueText(code: string): string {
  switch (code) {
    case 'missing-name':
      return t('ui.ai.skills.issue.missingName')
    case 'missing-description':
      return t('ui.ai.skills.issue.missingDescription')
    case 'duplicate-name':
      return t('ui.ai.skills.issue.duplicateName')
    case 'empty-body':
      return t('ui.ai.skills.issue.emptyBody')
    case 'too-many':
      return t('ui.ai.skills.issue.tooMany')
    case 'unreadable':
      return t('ui.ai.skills.issue.unreadable')
    default:
      return code
  }
}

/* ------------------------------------------------------------ Skills */

function skillSourceLabel(skill: Pick<AgentSkill, 'kind' | 'source'>): string {
  return t(AGENT_SKILL_SOURCE_MSG_IDS[agentSkillSource(skill)])
}

function skillIssueTextOf(issue: AgentSkillIssue): string {
  const source = issue.source ? t(AGENT_SKILL_SOURCE_MSG_IDS[issue.source]) : ''
  const id = issue.name || (issue.id ?? issue.blockId).slice(0, 24)
  const body = skillIssueText(issue.code)
  return source ? `${source} · ${id} · ${body}` : `${id} · ${body}`
}

export class AiSkillsView {
  private readonly deps: AiCapabilitiesDeps
  private listHost: HTMLElement | null = null
  private refreshBtn: HTMLButtonElement | null = null
  private rescanning = false
  private disposed = false

  constructor(deps: AiCapabilitiesDeps) {
    this.deps = deps
  }

  dispose(): void {
    this.disposed = true
    this.listHost = null
    this.refreshBtn = null
  }

  mount(host: HTMLElement): void {
    this.disposed = false
    const wrap = el('div', 'ai-cap')
    wrap.dataset.aiSkills = ''
    const refresh = this.refreshButton()
    this.refreshBtn = refresh
    wrap.append(head('ui.ai.skills.title', 'ui.ai.skills.hint', refresh))
    const listHost = el('div', 'ai-cap-list')
    listHost.dataset.aiSkillsList = ''
    this.listHost = listHost
    wrap.append(listHost)
    host.replaceChildren(wrap)
    this.paintList()
    void this.rescan(true)
  }

  private refreshButton(): HTMLButtonElement {
    const btn = iconButton('ui.ai.skills.refresh', 'refresh-cw', () => void this.rescan(), 'ui-btn ai-cap-action')
    btn.dataset.aiSkillsRefresh = ''
    return btn
  }

  private syncRefreshButton(): void {
    const btn = this.refreshBtn
    if (!btn) return
    btn.disabled = this.rescanning
    btn.setAttribute('aria-busy', this.rescanning ? 'true' : 'false')
  }

  private async rescan(initial = false): Promise<void> {
    if (this.disposed) return
    const refresh = this.deps.refreshSkills
    if (!refresh) {
      if (!initial) this.paintList()
      return
    }
    if (this.rescanning) return
    this.rescanning = true
    this.syncRefreshButton()
    try {
      await refresh()
    } catch {
      /* 扫描失败保留上一次快照，界面不崩 */
    }
    if (this.disposed) return
    this.rescanning = false
    this.syncRefreshButton()
    this.paintList()
  }

  private toggleSkill(skill: AgentSkill): void {
    const ai = this.deps.ai()
    const skills = setAgentSkillOverride(ai.skills, skill.id, !skill.enabled)
    const next: AiPrefs = { ...ai }
    if (skills) next.skills = skills
    else delete next.skills
    this.deps.saveAi(next)
    this.paintList()
  }

  private paintList(): void {
    if (this.disposed || !this.listHost) return
    const host = this.listHost
    const focus = captureListFocus(host, ['data-ai-skill-toggle', 'data-ai-skill-locate'])
    host.replaceChildren()
    const snapshot = this.deps.skills?.()
    if (!snapshot) {
      const p = el('p', 'settings-hint')
      p.textContent = t('ui.ai.skills.unavailable')
      host.append(p)
      return
    }
    const overrides = this.deps.ai().skills?.overrides ?? {}
    for (const group of groupAgentSkills(snapshot.skills)) {
      // 内置与笔记块组始终在场（笔记块空组给出「怎么打标签」说明）；文件来源仅在有识别结果时出现
      if (group.skills.length === 0 && group.source !== 'builtin' && group.source !== 'block') continue
      host.append(this.skillGroup(group, overrides))
    }
    const issues = snapshot.issues ?? snapshot.scan.issues
    if (issues.length > 0) {
      const sec = el('section', 'ai-cap-card ai-cap-card--issues')
      sec.dataset.aiSkillsIssues = ''
      const title = el('h3', 'settings-sec-title')
      title.textContent = t('ui.ai.skills.issuesTitle', { n: String(issues.length) })
      sec.append(title)
      for (const issue of issues) {
        const row = el('div', 'ai-cap-issue')
        const text = el('span', 'settings-hint')
        text.textContent = skillIssueTextOf(issue)
        row.append(text)
        if (issue.blockId !== '' && this.deps.locateBlock) {
          const go = textButton('ui.ai.skills.locate', () => this.deps.locateBlock?.(issue.blockId), 'ui-btn ai-cap-small')
          go.dataset.aiSkillLocate = issue.blockId
          go.setAttribute('aria-label', `${t('ui.ai.skills.locate')} · ${issue.name || issue.blockId.slice(0, 8)}`)
          row.append(go)
        }
        sec.append(row)
      }
      host.append(sec)
    }
    restoreListFocus(host, focus)
  }

  private skillGroup(
    group: ReturnType<typeof groupAgentSkills>[number],
    overrides: Record<string, boolean>,
  ): HTMLElement {
    const sec = el('section', 'ai-cap-skill-group')
    sec.dataset.aiSkillGroup = group.source
    sec.dataset.aiSkillGroupEnabled = group.enabledCount > 0 ? '1' : '0'
    const groupHead = el('div', 'ai-skill-group-head')
    const title = el('h3', 'settings-sec-title ai-skill-group-title')
    title.textContent = t(AGENT_SKILL_SOURCE_MSG_IDS[group.source])
    const count = el('span', 'ai-cap-badge')
    count.textContent = t('ui.ai.skills.groupCount', {
      n: String(group.skills.length),
      on: String(group.enabledCount),
    })
    groupHead.append(title, count)
    sec.append(groupHead)
    if (group.skills.length === 0) {
      const empty = el('p', 'settings-hint ai-cap-empty')
      empty.textContent = t('ui.ai.skills.emptyBlock')
      sec.append(empty)
      return sec
    }
    const list = el('div', 'ai-cap-list ai-skill-list')
    for (const skill of group.skills) list.append(this.skillCard(skill, overrides[skill.id] !== undefined))
    sec.append(list)
    return sec
  }

  private skillCard(skill: AgentSkill, overridden: boolean): HTMLElement {
    const source = agentSkillSource(skill)
    const card = el('article', 'ai-cap-card ai-cap-skill-card')
    card.dataset.aiSkill = skill.id
    card.dataset.aiSkillKind = skill.kind
    card.dataset.aiSkillSource = source
    card.dataset.aiSkillEnabled = skill.enabled ? '1' : '0'
    const top = el('div', 'ai-cap-card-head')
    const info = el('div', 'ai-cap-card-info')
    const nameRow = el('div', 'ai-cap-name-row')
    const name = el('span', 'settings-name ai-cap-name')
    name.textContent = skill.name
    const badge = el('span', 'ai-cap-badge')
    badge.textContent = skillSourceLabel(skill)
    nameRow.append(name, badge)
    if (!skill.enabled) {
      const off = el('span', 'ai-cap-badge ai-cap-badge--muted')
      off.textContent = t('ui.ai.skills.disabled')
      nameRow.append(off)
    }
    if (overridden) {
      const ov = el('span', 'ai-cap-badge ai-cap-badge--muted')
      ov.textContent = t('ui.ai.skills.overridden')
      nameRow.append(ov)
    }
    const desc = el('p', 'settings-hint ai-cap-desc')
    desc.textContent = skill.description
    info.append(nameRow, desc)
    if (skill.blockId) {
      const sourceLine = el('p', 'settings-hint ai-cap-meta')
      sourceLine.textContent = `${t('ui.ai.skills.sourceBlock')}: ${skill.blockId}`
      info.append(sourceLine)
    }
    if (skill.truncated && skill.totalChars) {
      const trunc = el('p', 'settings-hint ai-cap-meta')
      trunc.textContent = t('ui.ai.skills.truncated', { total: String(skill.totalChars) })
      info.append(trunc)
    }

    const actions = el('div', 'ai-cap-actions')
    const toggleLabel = `${t(skill.enabled ? 'ui.ai.skills.toggleOff' : 'ui.ai.skills.toggleOn')} · ${skill.name}`
    const toggle = switchButton(toggleLabel, skill.enabled, () => this.toggleSkill(skill))
    toggle.dataset.aiSkillToggle = skill.id
    actions.append(toggle)
    if (skill.blockId && this.deps.locateBlock) {
      const go = textButton('ui.ai.skills.locate', () => this.deps.locateBlock?.(skill.blockId!), 'ui-btn')
      go.dataset.aiSkillLocate = skill.blockId
      go.setAttribute('aria-label', `${t('ui.ai.skills.locate')} · ${skill.name}`)
      actions.append(go)
    }
    top.append(info, actions)

    const preview = el('details', 'ai-cap-preview')
    const summary = el('summary')
    summary.textContent = t('ui.ai.skills.preview')
    const pre = el('pre', 'ai-cap-pre')
    pre.textContent = skill.body ?? ''
    let bodyLoaded = typeof skill.body === 'string'
    preview.addEventListener('toggle', () => {
      if (!preview.open || bodyLoaded) return
      const loader = this.deps.loadSkillBody
      if (!loader) {
        pre.textContent = t('ui.ai.skills.previewUnavailable')
        return
      }
      bodyLoaded = true
      pre.textContent = t('ui.ai.skills.previewLoading')
      Promise.resolve(loader(skill)).then((result) => {
        if (!pre.isConnected) return
        if (!result || result.body.trim() === '') {
          bodyLoaded = false
          pre.textContent = t('ui.ai.skills.previewUnavailable')
          return
        }
        pre.textContent = result.body
      }).catch(() => {
        bodyLoaded = false
        if (pre.isConnected) pre.textContent = t('ui.ai.skills.previewUnavailable')
      })
    })
    preview.append(summary, pre)
    card.append(top, preview)
    return card
  }
}

/* ------------------------------------------------------------ 外部 MCP */

const MCP_TRANSPORT_IDS: readonly { value: ExternalMcpTransport; label: MsgId }[] = [
  { value: 'http', label: 'ui.ai.mcp.transport.http' },
  { value: 'sse', label: 'ui.ai.mcp.transport.sse' },
]

function parseHeadersDraft(text: string): { headers: { name: string; value: string }[]; bad: boolean } {
  const headers: { name: string; value: string }[] = []
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    const at = line.indexOf(':')
    if (at <= 0) return { headers, bad: true }
    headers.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() })
  }
  return { headers, bad: false }
}

function headerTextOf(headers: readonly { name: string; value: string }[] | undefined): string {
  return (headers ?? []).map((h) => `${h.name}: ${h.value}`).join('\n')
}

function mcpIssueText(issue: ExternalMcpIssue): string {
  return t(`ui.ai.mcp.err.${issue.code}` as MsgId)
}

function mcpIssueLabel(field: ExternalMcpIssue['field']): string {
  switch (field) {
    case 'name':
      return t('ui.ai.mcp.name')
    case 'transport':
      return t('ui.ai.mcp.transport')
    case 'url':
      return t('ui.ai.mcp.url')
    case 'headers':
      return t('ui.ai.mcp.headers')
    default:
      return 'ID'
  }
}

function probeReasonText(state: McpProbeView['state']): string {
  switch (state) {
    case 'auth':
      return t('ui.ai.mcp.probeReason.auth')
    case 'http':
      return t('ui.ai.mcp.probeReason.http')
    case 'timeout':
      return t('ui.ai.mcp.probeReason.timeout')
    case 'network':
      return t('ui.ai.mcp.probeReason.network')
    case 'bad-response':
      return t('ui.ai.mcp.probeReason.badResponse')
    default:
      return state
  }
}

export class AiMcpView {
  private readonly deps: AiCapabilitiesDeps
  private listHost: HTMLElement | null = null
  private formHost: HTMLElement | null = null
  private editingId: string | null = null
  private secretStates = new Map<string, 'loading' | 'set' | 'missing' | 'error'>()
  private probeStates = new Map<string, { busy: boolean; result?: McpProbeView }>()
  private disposed = false
  private refreshSeq = 0
  private formSeq = 0

  constructor(deps: AiCapabilitiesDeps) {
    this.deps = deps
  }

  dispose(): void {
    this.disposed = true
    this.refreshSeq += 1
    this.formSeq += 1
    this.listHost = null
    this.formHost = null
  }

  mount(host: HTMLElement): void {
    this.disposed = false
    const wrap = el('div', 'ai-cap')
    wrap.dataset.aiMcp = ''
    const add = iconButton('ui.ai.mcp.add', 'plus', () => this.openForm(null), 'ui-btn sync-primary ai-cap-action')
    add.dataset.aiMcpAdd = ''
    wrap.append(head('ui.ai.mcp.title', 'ui.ai.mcp.hint', add))
    const note = el('p', 'settings-hint ai-cap-note')
    note.textContent = t('ui.ai.mcp.scopeNote')
    wrap.append(note)
    const listHost = el('div', 'ai-cap-list')
    listHost.dataset.aiMcpList = ''
    const formHost = el('div')
    formHost.dataset.aiMcpFormHost = ''
    this.listHost = listHost
    this.formHost = formHost
    wrap.append(listHost, formHost)
    host.replaceChildren(wrap)
    this.paintList()
    this.openForm(null)
    void this.refreshSecrets()
  }

  private servers(): ExternalMcpServer[] {
    return this.deps.ai().mcpServers ?? []
  }

  private saveServers(next: ExternalMcpServer[]): void {
    const ai = this.deps.ai()
    const clean = normalizeExternalMcpServersPrefs(next)
    const nextAi: AiPrefs = { ...ai }
    if (clean) nextAi.mcpServers = clean
    else delete nextAi.mcpServers
    this.deps.saveAi(nextAi)
    this.paintList()
    void this.refreshSecrets()
  }

  private async refreshSecrets(): Promise<void> {
    const seq = ++this.refreshSeq
    const servers = this.servers()
    for (const server of servers) {
      if (!this.secretStates.has(server.id)) this.secretStates.set(server.id, 'loading')
    }
    await Promise.all(
      servers.map(async (server) => {
        if (server.auth !== 'bearer') {
          this.secretStates.set(server.id, 'missing')
          return
        }
        try {
          const has = await this.deps.hasSecret(server.id)
          if (this.disposed || seq !== this.refreshSeq) return
          this.secretStates.set(server.id, has ? 'set' : 'missing')
        } catch {
          if (this.disposed || seq !== this.refreshSeq) return
          this.secretStates.set(server.id, 'error')
        }
      }),
    )
    if (!this.disposed && seq === this.refreshSeq) this.paintList()
  }

  private paintList(): void {
    if (this.disposed || !this.listHost) return
    const host = this.listHost
    const focus = captureListFocus(host, ['data-ai-mcp-toggle', 'data-ai-mcp-probe', 'data-ai-mcp-edit', 'data-ai-mcp-delete'])
    host.replaceChildren()
    const servers = this.servers()
    if (servers.length === 0) {
      const empty = el('p', 'settings-hint ai-cap-empty')
      empty.textContent = t('ui.ai.mcp.empty')
      host.append(empty)
      return
    }
    for (const server of servers) host.append(this.serverCard(server))
    restoreListFocus(host, focus)
  }

  private serverCard(server: ExternalMcpServer): HTMLElement {
    const card = el('article', 'ai-cap-card')
    card.dataset.aiMcpServer = server.id
    card.dataset.aiMcpEnabled = server.enabled !== false ? '1' : '0'
    const top = el('div', 'ai-cap-card-head')
    const info = el('div', 'ai-cap-card-info')
    const nameRow = el('div', 'ai-cap-name-row')
    const name = el('span', 'settings-name ai-cap-name')
    name.textContent = server.name
    const transport = el('span', 'ai-cap-badge')
    transport.textContent = t(server.transport === 'sse' ? 'ui.ai.mcp.transport.sse' : 'ui.ai.mcp.transport.http')
    const tokenState = el('span', 'ai-cap-badge')
    const secret = this.secretStates.get(server.id) ?? 'loading'
    tokenState.textContent = t(
      secret === 'set'
        ? 'ui.ai.mcp.tokenSet'
        : secret === 'error'
          ? 'ui.ai.mcp.tokenError'
          : secret === 'loading'
            ? 'ui.ai.mcp.tokenLoading'
            : 'ui.ai.mcp.tokenMissing',
    )
    if (server.auth !== 'bearer' || secret !== 'set') tokenState.classList.add('ai-cap-badge--muted')
    nameRow.append(name, transport, tokenState)
    if (server.enabled === false) {
      const off = el('span', 'ai-cap-badge ai-cap-badge--muted')
      off.textContent = t('ui.ai.skills.disabled')
      nameRow.append(off)
    }
    const url = el('p', 'settings-hint ai-cap-meta')
    url.textContent = server.url
    info.append(nameRow, url)

    const actions = el('div', 'ai-cap-actions')
    const probeState = this.probeStates.get(server.id)
    const enabled = server.enabled !== false
    const toggle = switchButton(
      `${t(enabled ? 'ui.ai.skills.toggleOff' : 'ui.ai.skills.toggleOn')} · ${server.name}`,
      enabled,
      () => {
        const next = this.servers().map((s) => (s.id === server.id ? { ...s, ...(enabled ? { enabled: false } : { enabled: true }) } : s))
        this.saveServers(next)
      },
    )
    toggle.dataset.aiMcpToggle = server.id
    const probe = textButton('ui.ai.mcp.probe', () => void this.probe(server), 'ui-btn')
    probe.dataset.aiMcpProbe = server.id
    probe.setAttribute('aria-label', `${t('ui.ai.mcp.probe')} · ${server.name}`)
    probe.setAttribute('aria-busy', probeState?.busy ? 'true' : 'false')
    const edit = textButton('ui.ai.mcp.edit', () => this.openForm(server), 'ui-btn')
    edit.dataset.aiMcpEdit = server.id
    edit.setAttribute('aria-label', `${t('ui.ai.mcp.edit')} · ${server.name}`)
    const del = textButton('ui.ai.mcp.delete', () => this.deleteServer(server), 'ui-btn')
    del.dataset.aiMcpDelete = server.id
    del.setAttribute('aria-label', `${t('ui.ai.mcp.delete')} · ${server.name}`)
    actions.append(toggle, probe, edit, del)
    top.append(info, actions)

    const status = statusLine()
    if (probeState?.busy) status.textContent = t('ui.ai.mcp.probeBusy')
    else if (probeState?.result) {
      status.textContent = probeState.result.ok
        ? t('ui.ai.mcp.probeOk', { name: probeState.result.serverName ?? 'MCP' })
        : t('ui.ai.mcp.probeFailed', { reason: probeReasonText(probeState.result.state) })
    } else {
      status.textContent = t('ui.ai.mcp.probeUnverified')
      status.dataset.muted = '1'
    }
    status.hidden = false
    card.append(top, status)
    return card
  }

  private async probe(server: ExternalMcpServer): Promise<void> {
    if (this.probeStates.get(server.id)?.busy) return
    if (!this.deps.mcpProbe) {
      this.probeStates.set(server.id, { busy: false, result: { ok: false, state: 'bad-response', message: 'probe unavailable' } })
      this.paintList()
      return
    }
    this.probeStates.set(server.id, { busy: true })
    this.paintList()
    let result: McpProbeView
    try {
      result = await this.deps.mcpProbe(server)
    } catch {
      result = { ok: false, state: 'network' }
    }
    if (this.disposed) return
    this.probeStates.set(server.id, { busy: false, result })
    this.paintList()
  }

  private deleteServer(server: ExternalMcpServer): void {
    const doDelete = (): void => {
      this.saveServers(this.servers().filter((s) => s.id !== server.id))
      void this.deps.setSecret(server.id, '').catch(() => {})
      this.secretStates.delete(server.id)
      this.probeStates.delete(server.id)
      if (this.editingId === server.id) this.openForm(null)
      this.paintList()
    }
    if (this.deps.confirm) {
      this.deps.confirm({
        title: t('ui.ai.mcp.deleteConfirmTitle'),
        body: t('ui.ai.mcp.deleteConfirmBody', { name: server.name }),
        confirmLabel: t('ui.ai.mcp.delete'),
        danger: true,
        onConfirm: doDelete,
      })
    } else doDelete()
  }

  private openForm(server: ExternalMcpServer | null): void {
    if (!this.formHost) return
    const seq = ++this.formSeq
    this.editingId = server?.id ?? null
    const existing = server ?? null
    const card = el('section', 'ai-cap-card')
    card.dataset.aiMcpEditor = existing?.id ?? 'new'
    const title = el('h3', 'settings-sec-title')
    title.textContent = t(existing ? 'ui.ai.mcp.editTitle' : 'ui.ai.mcp.addTitle')

    const name = el('input', 'ui-field')
    name.type = 'text'
    name.spellcheck = false
    name.dataset.aiMcpName = ''
    name.value = existing?.name ?? ''
    name.placeholder = t('ui.ai.mcp.namePlaceholder')

    const transport = pickOne({
      options: MCP_TRANSPORT_IDS.map((opt) => ({ value: opt.value, label: t(opt.label) })),
      value: existing?.transport ?? 'http',
      className: 'ui-field',
      ariaLabel: t('ui.ai.mcp.transport'),
    })
    transport.dataset.aiMcpTransport = ''

    const url = el('input', 'ui-field')
    url.type = 'text'
    url.spellcheck = false
    url.dataset.aiMcpUrl = ''
    url.value = existing?.url ?? ''
    url.placeholder = t('ui.ai.mcp.urlPlaceholder')

    const headers = el('textarea', 'ui-field ai-cap-textarea')
    headers.rows = 3
    headers.spellcheck = false
    headers.dataset.aiMcpHeaders = ''
    headers.value = headerTextOf(existing?.headers)
    headers.placeholder = t('ui.ai.mcp.headersPlaceholder')

    const token = el('input', 'ui-field')
    token.type = 'password'
    token.autocomplete = 'off'
    token.spellcheck = false
    token.dataset.aiMcpToken = ''
    const hasSavedToken = existing?.auth === 'bearer'
    token.placeholder = t(hasSavedToken ? 'ui.ai.mcp.tokenPlaceholderSet' : 'ui.ai.mcp.tokenPlaceholderEmpty')

    let saving = false
    const clearToken = textButton('ui.ai.mcp.tokenClear', () => {
      if (!existing || saving || clearToken.disabled) return
      clearToken.disabled = true
      token.value = ''
      token.placeholder = t('ui.ai.mcp.tokenPlaceholderEmpty')
      void this.deps.setSecret(existing.id, '')
        .catch(() => ({ ok: false }))
        .then((r) => {
          if (this.disposed || seq !== this.formSeq) return
          if (!r.ok) {
            clearToken.disabled = false
            this.deps.toast?.(t('ui.ai.mcp.tokenClearFailed'), 'warn')
            return
          }
          const { auth: _auth, ...rest } = existing
          this.secretStates.set(existing.id, 'missing')
          this.probeStates.delete(existing.id)
          this.saveServers(this.servers().map((s) => (s.id === existing.id ? rest : s)))
          this.openForm(rest)
          this.deps.toast?.(t('ui.ai.mcp.tokenCleared'), 'info')
        })
    }, 'ui-btn')
    clearToken.hidden = !hasSavedToken
    clearToken.dataset.aiMcpTokenClear = ''

    const enabled = el('input')
    enabled.type = 'checkbox'
    enabled.dataset.aiMcpEnabledCheck = ''
    enabled.checked = existing ? existing.enabled !== false : true
    const enabledRow = el('label', 'ai-cap-check')
    const enabledText = el('span')
    enabledText.textContent = t('ui.ai.mcp.enabled')
    enabledRow.append(enabled, enabledText)

    const error = errorLine()
    const actions = el('div', 'ai-cap-actions')
    const save = iconButton('ui.ai.mcp.save', 'circle-check', () => {
      if (saving) return
      const parsedHeaders = parseHeadersDraft(headers.value)
      const id = existing?.id ?? this.deps.newId()
      const tokenValue = token.value.trim()
      const candidate: ExternalMcpServer = {
        id,
        name: name.value.trim(),
        transport: transport.value === 'sse' ? 'sse' : 'http',
        url: url.value.trim(),
        ...(parsedHeaders.headers.length > 0 ? { headers: parsedHeaders.headers } : {}),
        ...(hasSavedToken || tokenValue !== '' ? { auth: 'bearer' as const } : {}),
        ...(enabled.checked ? {} : { enabled: false }),
      }
      const issues = validateExternalMcpServer(candidate, this.servers())
      if (parsedHeaders.bad) issues.push({ field: 'headers', code: 'badHeader' })
      if (issues.length > 0) {
        error.hidden = false
        error.textContent = t('ui.ai.mcp.invalid', {
          issues: issues.map((issue) => `${mcpIssueLabel(issue.field)}: ${mcpIssueText(issue)}`).join('; '),
        })
        return
      }
      const savePreferences = (authValue: boolean): void => {
        const cleanCandidate: ExternalMcpServer = { ...candidate }
        if (!authValue) delete cleanCandidate.auth
        const list = this.servers()
        const next = existing ? list.map((s) => (s.id === existing.id ? cleanCandidate : s)) : [...list, cleanCandidate]
        this.probeStates.delete(id)
        this.saveServers(next)
        this.editingId = null
        this.openForm(null)
        this.deps.toast?.(t('ui.ai.mcp.saved'), 'ok')
      }
      if (tokenValue !== '') {
        saving = true
        save.disabled = true
        cancel.disabled = true
        clearToken.disabled = true
        void this.deps.setSecret(id, tokenValue)
          .catch(() => ({ ok: false }))
          .then((r) => {
            if (this.disposed || seq !== this.formSeq) return
            if (!r.ok) {
              saving = false
              save.disabled = false
              cancel.disabled = false
              clearToken.disabled = false
              error.hidden = false
              error.textContent = t('ui.ai.mcp.tokenSaveFailed')
              return
            }
            this.probeStates.delete(id)
            savePreferences(true)
          })
        return
      }
      savePreferences(candidate.auth === 'bearer')
    }, 'ui-btn sync-primary')
    save.dataset.aiMcpSave = ''
    const cancel = textButton('ui.ai.mcp.cancel', () => {
      if (saving) return
      this.openForm(null)
    }, 'ui-btn')
    cancel.dataset.aiMcpCancel = ''
    actions.append(save, cancel)

    card.append(
      title,
      field('ui.ai.mcp.name', name, { key: 'name' }),
      field('ui.ai.mcp.transport', transport, { key: 'transport' }),
      field('ui.ai.mcp.url', url, { key: 'url' }),
      field('ui.ai.mcp.headers', headers, { key: 'headers', hintId: 'ui.ai.mcp.headersHint' }),
      field('ui.ai.mcp.token', token, { key: 'token' }),
      clearToken,
      enabledRow,
      actions,
      error,
    )
    this.formHost.replaceChildren(card)
    if (!existing) name.focus()
  }
}

/* ------------------------------------------------------------ 网页搜索与抓取 */

function webErrorText(code: string): string {
  const key = `ui.ai.web.err.${code}` as MsgId
  return t(key)
}

const PROVIDER_LABEL: Record<WebSearchProvider, MsgId> = {
  tavily: 'ui.ai.web.provider.tavily',
  brave: 'ui.ai.web.provider.brave',
  searxng: 'ui.ai.web.provider.searxng',
  custom: 'ui.ai.web.provider.custom',
}

export class AiWebView {
  private readonly deps: AiCapabilitiesDeps
  private disposed = false
  private provider: WebSearchProvider = 'tavily'
  private providerSelect: HTMLSelectElement | null = null
  private endpointInput: HTMLInputElement | null = null
  private endpointHint: HTMLElement | null = null
  private keyStateHost: HTMLElement | null = null
  private keyInput: HTMLInputElement | null = null
  private clearKeyBtn: HTMLButtonElement | null = null
  private saveBtn: HTMLButtonElement | null = null
  private saving = false
  private keyState: 'loading' | 'set' | 'missing' | 'error' = 'loading'
  private searchEnabled: HTMLInputElement | null = null
  private maxResultsInput: HTMLInputElement | null = null
  private testQueryInput: HTMLInputElement | null = null
  private testStatus: HTMLElement | null = null
  private testSeq = 0
  private fetchEnabled: HTMLInputElement | null = null
  private timeoutInput: HTMLInputElement | null = null
  private maxBytesInput: HTMLInputElement | null = null
  private allowPrivateInput: HTMLInputElement | null = null
  private allowDomainsInput: HTMLTextAreaElement | null = null
  private denyDomainsInput: HTMLTextAreaElement | null = null
  private error: HTMLElement | null = null

  constructor(deps: AiCapabilitiesDeps) {
    this.deps = deps
  }

  dispose(): void {
    this.disposed = true
  }

  mount(host: HTMLElement): void {
    this.disposed = false
    this.saving = false
    const cfg = resolveWebConfig(this.deps.ai().web)
    this.provider = cfg.search.provider
    this.keyState = 'loading'
    const wrap = el('div', 'ai-cap')
    wrap.dataset.aiWeb = ''
    wrap.append(head('ui.ai.web.title', 'ui.ai.web.hint'))

    const searchCard = el('section', 'ai-cap-card')
    searchCard.dataset.aiWebSearch = ''
    const searchTitle = el('h3', 'settings-sec-title')
    searchTitle.textContent = t('ui.ai.web.searchTitle')

    const searchEnabled = el('input')
    searchEnabled.type = 'checkbox'
    searchEnabled.dataset.aiWebSearchEnabled = ''
    searchEnabled.checked = cfg.search.enabled
    const searchEnabledRow = el('label', 'ai-cap-check')
    const searchEnabledText = el('span')
    searchEnabledText.textContent = t('ui.ai.web.searchEnabled')
    searchEnabledRow.append(searchEnabled, searchEnabledText)
    this.searchEnabled = searchEnabled

    const providerSelect = pickOne({
      options: WEB_SEARCH_PROVIDERS.map((p) => ({ value: p, label: t(PROVIDER_LABEL[p]) })),
      value: cfg.search.provider,
      className: 'ui-field',
      ariaLabel: t('ui.ai.web.provider'),
    })
    providerSelect.dataset.aiWebProvider = ''
    this.providerSelect = providerSelect
    providerSelect.addEventListener('change', () => {
      this.provider = providerSelect.value as WebSearchProvider
      // 立即进「读取 Key 状态…」，不沿用上一个提供商的已保存/缺失结论
      this.keyState = 'loading'
      this.syncProviderUI()
      this.paintKeyState()
      this.testSeq += 1
      if (this.testStatus) {
        this.testStatus.hidden = true
        this.testStatus.textContent = ''
      }
      if (this.error) {
        this.error.hidden = true
        this.error.textContent = ''
      }
      void this.loadKeyState()
    })

    const endpoint = el('input', 'ui-field')
    endpoint.type = 'text'
    endpoint.spellcheck = false
    endpoint.dataset.aiWebEndpoint = ''
    endpoint.value = cfg.search.endpoint
    endpoint.placeholder = t('ui.ai.web.endpointPlaceholder')
    this.endpointInput = endpoint
    const endpointHint = el('p', 'settings-hint')
    endpointHint.textContent = t('ui.ai.web.endpointHintFixed')
    this.endpointHint = endpointHint

    const maxResults = el('input', 'ui-field')
    maxResults.type = 'number'
    maxResults.min = '1'
    maxResults.max = String(WEB_SEARCH_MAX_RESULTS_LIMIT)
    maxResults.inputMode = 'numeric'
    maxResults.dataset.aiWebMaxResults = ''
    maxResults.value = String(cfg.search.maxResults || WEB_SEARCH_MAX_RESULTS_DEFAULT)
    this.maxResultsInput = maxResults

    const keyInput = el('input', 'ui-field')
    keyInput.type = 'password'
    keyInput.autocomplete = 'off'
    keyInput.spellcheck = false
    keyInput.dataset.aiWebKey = ''
    this.keyInput = keyInput
    const keyStateHost = el('p', 'settings-hint ai-cap-meta')
    keyStateHost.dataset.aiWebKeyState = ''
    this.keyStateHost = keyStateHost
    const clearKey = textButton('ui.ai.web.apiKeyClear', () => void this.clearKey(), 'ui-btn')
    clearKey.dataset.aiWebKeyClear = ''
    this.clearKeyBtn = clearKey

    const query = el('input', 'ui-field')
    query.type = 'text'
    query.spellcheck = false
    query.dataset.aiWebTestQuery = ''
    query.value = 'Qua'
    this.testQueryInput = query
    const testBtn = iconButton('ui.ai.web.test', 'search', () => void this.testSearch(), 'ui-btn')
    testBtn.dataset.aiWebTest = ''
    const testRow = el('div', 'ai-cap-inline')
    testRow.append(query, testBtn)
    const testStatus = statusLine()
    this.testStatus = testStatus

    searchCard.append(
      searchTitle,
      searchEnabledRow,
      field('ui.ai.web.provider', providerSelect, { key: 'provider' }),
      field('ui.ai.web.endpoint', endpoint, { key: 'endpoint' }),
      endpointHint,
      field('ui.ai.web.maxResults', maxResults, { key: 'maxResults' }),
      field('ui.ai.web.apiKey', keyInput, { key: 'apiKey' }),
      keyStateHost,
      clearKey,
      field('ui.ai.web.testQuery', testRow, { key: 'test' }),
      testStatus,
    )

    const fetchCard = el('section', 'ai-cap-card')
    fetchCard.dataset.aiWebFetch = ''
    const fetchTitle = el('h3', 'settings-sec-title')
    fetchTitle.textContent = t('ui.ai.web.fetchTitle')
    const fetchEnabled = el('input')
    fetchEnabled.type = 'checkbox'
    fetchEnabled.dataset.aiWebFetchEnabled = ''
    fetchEnabled.checked = cfg.fetch.enabled
    const fetchEnabledRow = el('label', 'ai-cap-check')
    const fetchEnabledText = el('span')
    fetchEnabledText.textContent = t('ui.ai.web.fetchEnabled')
    fetchEnabledRow.append(fetchEnabled, fetchEnabledText)
    this.fetchEnabled = fetchEnabled

    const timeout = el('input', 'ui-field')
    timeout.type = 'number'
    timeout.min = String(WEB_FETCH_TIMEOUT_MIN)
    timeout.max = String(WEB_FETCH_TIMEOUT_MAX)
    timeout.inputMode = 'numeric'
    timeout.dataset.aiWebTimeout = ''
    timeout.value = String(cfg.fetch.timeoutMs || WEB_FETCH_TIMEOUT_DEFAULT)
    this.timeoutInput = timeout

    const maxBytes = el('input', 'ui-field')
    maxBytes.type = 'number'
    maxBytes.min = String(WEB_FETCH_MAX_BYTES_MIN)
    maxBytes.max = String(WEB_FETCH_MAX_BYTES_MAX)
    maxBytes.inputMode = 'numeric'
    maxBytes.dataset.aiWebMaxBytes = ''
    maxBytes.value = String(cfg.fetch.maxBytes || WEB_FETCH_MAX_BYTES_DEFAULT)
    this.maxBytesInput = maxBytes

    const allowDomains = el('textarea', 'ui-field ai-cap-textarea')
    allowDomains.rows = 2
    allowDomains.spellcheck = false
    allowDomains.dataset.aiWebAllowDomains = ''
    allowDomains.value = cfg.fetch.allowDomains.join('\n')
    this.allowDomainsInput = allowDomains

    const denyDomains = el('textarea', 'ui-field ai-cap-textarea')
    denyDomains.rows = 2
    denyDomains.spellcheck = false
    denyDomains.dataset.aiWebDenyDomains = ''
    denyDomains.value = cfg.fetch.denyDomains.join('\n')
    this.denyDomainsInput = denyDomains

    const allowPrivate = el('input')
    allowPrivate.type = 'checkbox'
    allowPrivate.dataset.aiWebAllowPrivate = ''
    allowPrivate.checked = cfg.fetch.allowPrivate
    const allowPrivateRow = el('label', 'ai-cap-check ai-cap-check--warn')
    const allowPrivateText = el('span')
    allowPrivateText.textContent = t('ui.ai.web.allowPrivate')
    allowPrivateRow.append(allowPrivate, allowPrivateText)
    this.allowPrivateInput = allowPrivate

    const fetchNote = el('p', 'settings-hint ai-cap-note')
    fetchNote.textContent = t('ui.ai.web.fetchNote')

    fetchCard.append(
      fetchTitle,
      fetchEnabledRow,
      field('ui.ai.web.timeout', timeout, { key: 'timeout' }),
      field('ui.ai.web.maxBytes', maxBytes, { key: 'maxBytes' }),
      field('ui.ai.web.allowDomains', allowDomains, { key: 'allowDomains' }),
      field('ui.ai.web.denyDomains', denyDomains, { key: 'denyDomains' }),
      allowPrivateRow,
      fetchNote,
    )

    const error = errorLine()
    this.error = error
    const actions = el('div', 'ai-cap-actions')
    const save = iconButton('ui.ai.web.save', 'circle-check', () => void this.save(), 'ui-btn sync-primary')
    save.dataset.aiWebSave = ''
    this.saveBtn = save
    actions.append(save)

    wrap.append(searchCard, fetchCard, actions, error)
    host.replaceChildren(wrap)
    this.syncProviderUI()
    this.paintKeyState()
    void this.loadKeyState()
  }

  private syncProviderUI(): void {
    const provider = this.provider
    const usesEndpoint = provider === 'searxng' || provider === 'custom'
    if (this.endpointInput) {
      this.endpointInput.disabled = !usesEndpoint
      if (!usesEndpoint) this.endpointInput.value = ''
    }
    if (this.endpointHint) {
      this.endpointHint.textContent = t(
        provider === 'searxng'
          ? 'ui.ai.web.endpointHintSearxng'
          : provider === 'custom'
            ? 'ui.ai.web.endpointHintCustom'
            : 'ui.ai.web.endpointHintFixed',
      )
      this.endpointHint.hidden = !usesEndpoint
    }
    if (this.keyInput) {
      this.keyInput.placeholder = t(this.keyState === 'set' ? 'ui.ai.web.apiKeySet' : 'ui.ai.web.apiKeyEmpty')
    }
  }

  private paintKeyState(): void {
    if (!this.keyStateHost) return
    const required = this.provider === 'tavily' || this.provider === 'brave'
    this.keyStateHost.textContent = t(
      this.keyState === 'set'
        ? 'ui.ai.web.apiKeyStateSet'
        : this.keyState === 'error'
          ? 'ui.ai.web.apiKeyStateError'
          : this.keyState === 'loading'
            ? 'ui.ai.web.apiKeyStateLoading'
            : required
              ? 'ui.ai.web.apiKeyStateMissing'
              : 'ui.ai.web.apiKeyOptional',
    )
    if (this.keyInput) {
      this.keyInput.placeholder = t(this.keyState === 'set' ? 'ui.ai.web.apiKeySet' : 'ui.ai.web.apiKeyEmpty')
    }
    if (this.clearKeyBtn) this.clearKeyBtn.hidden = this.keyState !== 'set'
  }

  private async loadKeyState(): Promise<void> {
    const provider = this.provider
    const id = webSearchSecretId(provider)
    try {
      const has = await this.deps.hasSecret(id)
      if (this.disposed || provider !== this.provider) return
      this.keyState = has ? 'set' : 'missing'
    } catch {
      if (this.disposed || provider !== this.provider) return
      this.keyState = 'error'
    }
    this.paintKeyState()
  }

  private async clearKey(): Promise<void> {
    if (this.saving) return
    const provider = this.provider
    const r = await this.deps.setSecret(webSearchSecretId(this.provider), '').catch(() => ({ ok: false }))
    if (this.disposed) return
    if (!r.ok) {
      this.deps.toast?.(t('ui.ai.web.apiKeyClearFailed'), 'warn')
      return
    }
    if (provider !== this.provider) return
    if (this.keyInput) this.keyInput.value = ''
    this.keyState = 'missing'
    this.paintKeyState()
    this.deps.toast?.(t('ui.ai.web.apiKeyCleared'), 'info')
  }

  private draftPrefs(): { ok: true; web: AiWebPrefs } | { ok: false; text: string } {
    const searchValidated = validateWebSearchDraft({
      provider: this.provider,
      endpoint: this.endpointInput?.value ?? '',
      maxResults: this.maxResultsInput?.value ?? '',
    })
    if ('error' in searchValidated) {
      return { ok: false, text: t(`ui.ai.web.${searchValidated.error}` as MsgId) }
    }
    const fetchValidated = validateWebFetchDraft({
      timeoutMs: this.timeoutInput?.value ?? '',
      maxBytes: this.maxBytesInput?.value ?? '',
      allowDomains: this.allowDomainsInput?.value ?? '',
      denyDomains: this.denyDomainsInput?.value ?? '',
    })
    if ('error' in fetchValidated) {
      return { ok: false, text: t(`ui.ai.web.${fetchValidated.error}` as MsgId) }
    }
    return {
      ok: true,
      web: {
        search: {
          enabled: this.searchEnabled?.checked === true,
          provider: searchValidated.provider,
          ...(searchValidated.endpoint !== '' ? { endpoint: searchValidated.endpoint } : {}),
          maxResults: searchValidated.maxResults,
        },
        fetch: {
          enabled: this.fetchEnabled?.checked === true,
          timeoutMs: fetchValidated.timeoutMs,
          maxBytes: fetchValidated.maxBytes,
          ...(fetchValidated.allowDomains.length > 0 ? { allowDomains: fetchValidated.allowDomains } : {}),
          ...(fetchValidated.denyDomains.length > 0 ? { denyDomains: fetchValidated.denyDomains } : {}),
          allowPrivate: this.allowPrivateInput?.checked === true,
        },
      },
    }
  }

  private async testSearch(): Promise<void> {
    if (!this.testStatus) return
    const draft = this.draftPrefs()
    if (!draft.ok) {
      this.testSeq += 1
      this.testStatus.hidden = false
      this.testStatus.textContent = t('ui.ai.web.testFailed', { reason: draft.text })
      return
    }
    if (!this.deps.webTest) {
      this.testSeq += 1
      this.testStatus.hidden = false
      this.testStatus.textContent = t('ui.ai.web.testUnavailable')
      return
    }
    const seq = ++this.testSeq
    this.testStatus.hidden = false
    this.testStatus.textContent = t('ui.ai.web.testing')
    let outcome: WebSearchOutcome
    try {
      outcome = await this.deps.webTest(draft.web, this.testQueryInput?.value.trim() || 'Qua')
    } catch {
      outcome = { ok: false, error: { code: 'network', message: 'network error' } }
    }
    if (this.disposed || seq !== this.testSeq || !this.testStatus) return
    if (outcome.ok) {
      this.testStatus.textContent =
        outcome.results.length === 0
          ? t('ui.ai.web.testEmpty')
          : t('ui.ai.web.testOk', { n: String(outcome.results.length), first: outcome.results[0]!.title })
      return
    }
    this.testStatus.textContent = t('ui.ai.web.testFailed', { reason: webErrorText(outcome.error.code) })
  }

  private async save(): Promise<void> {
    if (this.saving || !this.error) return
    const draft = this.draftPrefs()
    if (!draft.ok) {
      this.error.hidden = false
      this.error.textContent = draft.text
      return
    }
    const provider = this.provider
    const keyValue = this.keyInput?.value.trim() ?? ''
    if (keyValue !== '') {
      this.saving = true
      if (this.saveBtn) this.saveBtn.disabled = true
      if (this.providerSelect) this.providerSelect.disabled = true
      const r = await this.deps.setSecret(webSearchSecretId(this.provider), keyValue).catch(() => ({ ok: false }))
      if (this.disposed) return
      this.saving = false
      if (this.saveBtn) this.saveBtn.disabled = false
      if (this.providerSelect) this.providerSelect.disabled = false
      if (!r.ok) {
        this.error.hidden = false
        this.error.textContent = t('ui.ai.web.apiKeySaveFailed')
        return
      }
      if (provider === this.provider) {
        if (this.keyInput) this.keyInput.value = ''
        this.keyState = 'set'
        this.paintKeyState()
      }
    }
    const ai = this.deps.ai()
    const clean = normalizeWebPrefs(draft.web)
    const next: AiPrefs = { ...ai }
    if (clean) next.web = clean
    else delete next.web
    this.deps.saveAi(next)
    this.error.hidden = true
    this.error.textContent = ''
    this.deps.toast?.(t('ui.ai.web.saved'), 'ok')
  }
}


