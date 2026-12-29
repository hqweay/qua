/**
 * **设置 · AI · 提供商**：单选列表 ＋ 右侧单编辑区。
 *
 * 列表只负责「选哪一条」，编辑区只负责这一条；两边共用同一份设备偏好活引用。
 * 密钥走 `setSecret`/`hasSecret`，输入框永远不接收已有值。
 *
 * 编辑草稿、密钥状态与测试状态都按配置 id 存：异步回来只更新 id 对应的那一格，
 * 用户切到别的提供商时既不串数据，也不丢尚未保存的输入。
 */
import {
  aiConfigLabel,
  aiEndpointChangeBlocked,
  emptyAiConfig,
  isAiConfigEnabled,
  normalizeBaseUrl,
  validateAiConfig,
  type AiConfig,
  type AiField,
  type AiHttpProtocol,
  type AiModelPick,
  type AiPrefs,
  type AiSecretBinding,
} from '../../core/ai/config.ts'
import type { AiFailure } from '../../core/ai/provider.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { dirPickButton, setDirPickLabel, type OpenDirMenu } from '../chrome/dir-pick.ts'
import { openSettingsModelPicker, type SettingsModelPickerHandle } from './model-choice-picker.ts'

/** 面板要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface AiProviderDeps {
  ai: () => AiPrefs
  saveAi: (next: AiPrefs) => void
  hasSecret: (configId: string) => Promise<boolean>
  setSecret: (configId: string, secret: string) => Promise<{ ok: boolean }>
  probe: (cfg: { id: string; baseUrl: string; model?: string; protocol?: AiHttpProtocol }) => Promise<{ ok: boolean; models?: string[]; reason?: string }>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  confirm?: (o: { title: string; body?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }) => void
  newId: () => string
  openDirMenu: OpenDirMenu
  defaultModel: () => AiModelPick | undefined
  saveDefaultModel: (pick: AiModelPick | undefined) => void
  recentModels: () => readonly string[]
}

type ProviderPresetId = 'openai' | 'openaiResponses' | 'minimaxCn' | 'minimax' | 'zai' | 'qwenIntl' | 'ark' | 'anthropic' | 'gemini' | 'openrouter' | 'deepseek' | 'xai' | 'moonshot' | 'qwen' | 'zhipu' | 'siliconflow' | 'groq' | 'mistral' | 'ollama' | 'lmstudio' | 'magpie'
type ProviderPresetCategory = 'international' | 'china' | 'local'

export interface ProviderPreset {
  id: ProviderPresetId
  labelId: `ui.ai.preset.${ProviderPresetId}`
  nameId: `ui.ai.preset.${ProviderPresetId}Name`
  baseUrl: string
  protocol: AiHttpProtocol
  category: ProviderPresetCategory
}

const PRESET_CATEGORY_LABELS: Record<ProviderPresetCategory, MsgId> = {
  international: 'ui.ai.preset.category.international',
  china: 'ui.ai.preset.category.china',
  local: 'ui.ai.preset.category.local',
}

const HTTP_PROTOCOLS: readonly AiHttpProtocol[] = ['chat-completions', 'responses', 'anthropic', 'gemini']
const PROTOCOL_LABELS: Record<AiHttpProtocol, MsgId> = {
  'chat-completions': 'ui.ai.protocol.chatCompletions',
  responses: 'ui.ai.protocol.responses',
  anthropic: 'ui.ai.protocol.anthropic',
  gemini: 'ui.ai.protocol.gemini',
}

export const AI_PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'openai', labelId: 'ui.ai.preset.openai', nameId: 'ui.ai.preset.openaiName', baseUrl: 'https://api.openai.com/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'openaiResponses', labelId: 'ui.ai.preset.openaiResponses', nameId: 'ui.ai.preset.openaiResponsesName', baseUrl: 'https://api.openai.com/v1', protocol: 'responses', category: 'international' },
  { id: 'anthropic', labelId: 'ui.ai.preset.anthropic', nameId: 'ui.ai.preset.anthropicName', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic', category: 'international' },
  { id: 'gemini', labelId: 'ui.ai.preset.gemini', nameId: 'ui.ai.preset.geminiName', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', protocol: 'gemini', category: 'international' },
  { id: 'openrouter', labelId: 'ui.ai.preset.openrouter', nameId: 'ui.ai.preset.openrouterName', baseUrl: 'https://openrouter.ai/api/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'xai', labelId: 'ui.ai.preset.xai', nameId: 'ui.ai.preset.xaiName', baseUrl: 'https://api.x.ai/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'groq', labelId: 'ui.ai.preset.groq', nameId: 'ui.ai.preset.groqName', baseUrl: 'https://api.groq.com/openai/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'mistral', labelId: 'ui.ai.preset.mistral', nameId: 'ui.ai.preset.mistralName', baseUrl: 'https://api.mistral.ai/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'minimax', labelId: 'ui.ai.preset.minimax', nameId: 'ui.ai.preset.minimaxName', baseUrl: 'https://api.minimax.io/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'zai', labelId: 'ui.ai.preset.zai', nameId: 'ui.ai.preset.zaiName', baseUrl: 'https://api.z.ai/api/paas/v4', protocol: 'chat-completions', category: 'international' },
  { id: 'qwenIntl', labelId: 'ui.ai.preset.qwenIntl', nameId: 'ui.ai.preset.qwenIntlName', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', protocol: 'chat-completions', category: 'international' },
  { id: 'deepseek', labelId: 'ui.ai.preset.deepseek', nameId: 'ui.ai.preset.deepseekName', baseUrl: 'https://api.deepseek.com', protocol: 'chat-completions', category: 'china' },
  { id: 'moonshot', labelId: 'ui.ai.preset.moonshot', nameId: 'ui.ai.preset.moonshotName', baseUrl: 'https://api.moonshot.cn/v1', protocol: 'chat-completions', category: 'china' },
  { id: 'qwen', labelId: 'ui.ai.preset.qwen', nameId: 'ui.ai.preset.qwenName', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'chat-completions', category: 'china' },
  { id: 'zhipu', labelId: 'ui.ai.preset.zhipu', nameId: 'ui.ai.preset.zhipuName', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'chat-completions', category: 'china' },
  { id: 'siliconflow', labelId: 'ui.ai.preset.siliconflow', nameId: 'ui.ai.preset.siliconflowName', baseUrl: 'https://api.siliconflow.cn/v1', protocol: 'chat-completions', category: 'china' },
  { id: 'minimaxCn', labelId: 'ui.ai.preset.minimaxCn', nameId: 'ui.ai.preset.minimaxCnName', baseUrl: 'https://api.minimax.cn/v1', protocol: 'chat-completions', category: 'china' },
  { id: 'ark', labelId: 'ui.ai.preset.ark', nameId: 'ui.ai.preset.arkName', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', protocol: 'chat-completions', category: 'china' },
  { id: 'ollama', labelId: 'ui.ai.preset.ollama', nameId: 'ui.ai.preset.ollamaName', baseUrl: 'http://localhost:11434/v1', protocol: 'chat-completions', category: 'local' },
  { id: 'lmstudio', labelId: 'ui.ai.preset.lmstudio', nameId: 'ui.ai.preset.lmstudioName', baseUrl: 'http://localhost:1234/v1', protocol: 'chat-completions', category: 'local' },
  { id: 'magpie', labelId: 'ui.ai.preset.magpie', nameId: 'ui.ai.preset.magpieName', baseUrl: 'http://127.0.0.1:3425/v1', protocol: 'chat-completions', category: 'local' },
]


export function providerConfigFromPreset(id: string, preset: ProviderPreset): AiConfig {
  return { ...emptyAiConfig(id), name: t(preset.nameId), baseUrl: preset.baseUrl, protocol: preset.protocol, enabled: false }
}

/** 显示名：起过名用名字、否则退到端点；两者都空（刚建、还没填）也要有字 */
export function configTitle(cfg: AiConfig): string {
  const label = aiConfigLabel(cfg)
  return label !== '' ? label : t('ui.ai.configUntitled')
}

const FAILURE_MESSAGES = {
  'auth': 'ui.ai.errAuth',
  'no-key': 'ui.ai.noKey',
  'bad-model': 'ui.ai.errBadModel',
  'rate-limited': 'ui.ai.errRateLimited',
  'quota': 'ui.ai.errQuota',
  'network': 'ui.ai.errNetwork',
  'timeout': 'ui.ai.errTimeout',
  'cancelled': 'ui.ai.errCancelled',
  'bad-response': 'ui.ai.errBadResponse',
  'no-config': 'ui.ai.noConfig',
  'bad-args': 'ui.ai.errBadArgs',
  'reasoning-rejected': 'ui.ai.errReasoningRejected',
  'images-unsupported': 'ui.ai.errImagesUnsupported',
  'mode-unavailable': 'ui.ai.errModeUnavailable',
  'mode-rejected': 'ui.ai.errModeRejected',
  'connection-interrupted': 'ui.ai.errConnectionInterrupted',
} satisfies Record<AiFailure, MsgId>

export function reasonText(reason: string | undefined): string {
  if (reason && Object.hasOwn(FAILURE_MESSAGES, reason)) return t(FAILURE_MESSAGES[reason as AiFailure])
  return t('ui.ai.errBadResponse')
}

/** 设备默认真实生效的提供商：显式选中停用 ⇒ 没有；缺省/悬空 ⇒ 第一条启用配置 */
export function effectiveDefaultConfigId(ai: AiPrefs): string | null {
  const pick = ai.defaultModel
  if (pick) {
    const explicit = ai.configs.find((c) => c.id === pick.configId)
    if (explicit) return isAiConfigEnabled(explicit) ? explicit.id : null
  }
  return ai.configs.find((c) => isAiConfigEnabled(c))?.id ?? null
}

interface ProviderDraft {
  name: string
  baseUrl: string
  defaultModel: string
}

interface TestStatus {
  state: 'busy' | 'ok' | 'fail'
  text: string
}

type SecretState = 'loading' | 'set' | 'missing' | 'error'
type FetchStatusState = 'ok' | 'fail' | 'info'

interface ProviderItemRefs {
  btn: HTMLButtonElement
  name: HTMLSpanElement
  sub: HTMLSpanElement
  status: HTMLSpanElement
}

interface EditorRefs {
  cfgId: string
  root: HTMLElement
  persist: (opts?: { explain?: boolean }) => boolean
  focusName: () => void
  updateSecretUI: () => void
  updateKeyFeedbackUI: () => void
  updateEnabledUI: () => void
  updateDefaultUI: () => void
  updateTestUI: () => void
  updateFetchUI: () => void
  setFetchStatus: (state: FetchStatusState | null, text?: string) => void
  applyFetchedModel: (model: string) => void
}

export class AiProvidersView {
  private readonly deps: AiProviderDeps
  private readonly drafts = new Map<string, ProviderDraft>()
  private readonly secretState = new Map<string, SecretState>()
  private readonly secretRefreshing = new Map<string, Promise<void>>()
  private readonly keyFeedback = new Map<string, string>()
  private readonly testState = new Map<string, TestStatus>()
  private readonly testRun = new Map<string, number>()
  private readonly fetchRun = new Map<string, number>()
  private readonly endpointRevisions = new Map<string, number>()
  private readonly listItems = new Map<string, ProviderItemRefs>()

  private host: HTMLElement | null = null
  private editorHost: HTMLElement | null = null
  private selectedId: string | null = null
  private editor: EditorRefs | null = null
  private modelPicker: SettingsModelPickerHandle | null = null
  private pendingFocusName: string | null = null
  private runSeq = 0
  private disposed = false

  constructor(deps: AiProviderDeps) {
    this.deps = deps
  }

  mount(host: HTMLElement): void {
    this.host = host
    this.renderHost()
  }

  dispose(): void {
    this.disposed = true
    this.closeModelPicker()
    this.host = null
    this.editorHost = null
    this.editor = null
    this.listItems.clear()
  }

  private closeModelPicker(): void {
    this.modelPicker?.destroy()
    this.modelPicker = null
  }

  /** 只编辑 HTTP 提供商；CLI Agent 生成配置在 Agent 标签页管理 */
  private providerConfigs(): AiConfig[] {
    return this.deps.ai().configs.filter((c) => c.agent === undefined && c.acpInstanceId === undefined)
  }

  /** 校验重名时只和可见的 HTTP 提供商比较（Agent 配置不在提供商列表里） */
  private providerConfigsForValidation(): AiConfig[] {
    return this.providerConfigs()
  }

  /** 密钥状态是异步的：问到再按 id 更新当前编辑区，不重画整棵树 */
  async refreshSecrets(onlyMissing = false): Promise<void> {
    const ids = this.providerConfigs()
      .map((c) => c.id)
      .filter((id) => {
        if (!onlyMissing) return true
        const state = this.secretState.get(id)
        return state === undefined || state === 'error'
      })
    await Promise.all(ids.map((id) => this.loadSecret(id)))
  }

  /** 显式重试单条配置的密钥状态查询 */
  async refreshSecret(id: string): Promise<void> {
    if (!this.currentConfig(id)) return
    const existing = this.secretRefreshing.get(id)
    if (existing) {
      await existing
      return
    }
    await this.loadSecret(id)
  }

  private async loadSecret(id: string): Promise<void> {
    const existing = this.secretRefreshing.get(id)
    if (existing) {
      await existing
      return
    }
    const task = (async () => {
      this.setSecretState(id, 'loading')
      let has: boolean
      try {
        has = await this.deps.hasSecret(id)
      } catch {
        if (this.disposed) return
        if (!this.deps.ai().configs.some((c) => c.id === id)) return
        this.setSecretState(id, 'error')
        return
      }
      if (this.disposed) return
      if (!this.deps.ai().configs.some((c) => c.id === id)) return
      this.applySecret(id, has)
    })().finally(() => {
      this.secretRefreshing.delete(id)
    })
    this.secretRefreshing.set(id, task)
    await task
  }

  private currentConfig(id: string): AiConfig | undefined {
    return this.deps.ai().configs.find((c) => c.id === id)
  }

  private patchConfig(id: string, fn: (cfg: AiConfig) => AiConfig): AiConfig | null {
    const next = this.deps.ai()
    let updated: AiConfig | null = null
    const configs = next.configs.map((c) => {
      if (c.id !== id) return c
      updated = fn(c)
      return updated
    })
    if (!updated) return null
    this.deps.saveAi({ ...next, configs })
    return updated
  }

  private applySecret(id: string, has: boolean): void {
    this.secretState.set(id, has ? 'set' : 'missing')
    if (this.selectedId === id && this.editor?.cfgId === id) this.editor.updateSecretUI()
  }

  private setSecretState(id: string, state: SecretState): void {
    this.secretState.set(id, state)
    if (this.selectedId === id && this.editor?.cfgId === id) this.editor.updateSecretUI()
  }

  private updateEditorIf(id: string, fn: (editor: EditorRefs) => void): void {
    if (this.selectedId === id && this.editor?.cfgId === id) fn(this.editor)
  }

  private setKeyFeedback(id: string, text: string | null): void {
    if (text === null) this.keyFeedback.delete(id)
    else this.keyFeedback.set(id, text)
    this.updateEditorIf(id, (editor) => editor.updateKeyFeedbackUI())
  }

  private bumpEndpointRevision(id: string): void {
    this.endpointRevisions.set(id, (this.endpointRevisions.get(id) ?? 0) + 1)
  }

  private endpointRevision(id: string): number {
    return this.endpointRevisions.get(id) ?? 0
  }

  private nextRunToken(): number {
    return ++this.runSeq
  }

  /* ---------------------------------------------------------- 容器与列表 */

  private renderHost(): void {
    const host = this.host
    if (!host || this.disposed) return
    this.closeModelPicker()
    const configs = this.providerConfigs()
    this.listItems.clear()
    this.editor = null
    this.editorHost = null

    if (this.selectedId === null || !configs.some((c) => c.id === this.selectedId)) {
      this.selectedId = configs[0]?.id ?? null
    }

    const layout = document.createElement('div')
    layout.className = 'ai-providers-layout'

    const side = document.createElement('div')
    side.className = 'ai-provider-side'

    const list = document.createElement('div')
    list.className = 'ai-provider-list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', t('ui.ai.providerList'))
    list.addEventListener('keydown', (e) => this.onListKey(e))
    for (const cfg of configs) {
      const item = this.buildItem(cfg.id)
      this.listItems.set(cfg.id, item)
      list.append(item.btn)
    }

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ui-btn ai-provider-add'
    add.dataset.aiAdd = ''
    const addIcon = document.createElement('span')
    addIcon.className = 'ai-provider-add-icon'
    renderIcon(addIcon, 'lucide:plus', 'plus', 'sm')
    add.append(addIcon, document.createTextNode(t('ui.ai.addProvider')))
    add.addEventListener('click', () => this.addProvider())

    const presetToggle = document.createElement('button')
    presetToggle.type = 'button'
    presetToggle.className = 'ui-btn ai-provider-preset-toggle'
    presetToggle.dataset.aiPresetToggle = ''
    presetToggle.setAttribute('aria-expanded', 'false')
    presetToggle.textContent = t('ui.ai.preset.quickAdd')
    const catalog = this.buildPresetCatalog()
    catalog.hidden = true
    const editorHost = document.createElement('div')
    editorHost.className = 'ai-provider-editor-host'
    presetToggle.setAttribute('aria-controls', catalog.id)
    presetToggle.addEventListener('click', () => {
      const open = catalog.hidden
      catalog.hidden = !open
      editorHost.hidden = open
      presetToggle.setAttribute('aria-expanded', open ? 'true' : 'false')
      if (open) catalog.querySelector<HTMLInputElement>('[data-ai-preset-search]')?.focus()
    })

    side.append(list, presetToggle, add)
    layout.append(side, editorHost, catalog)
    host.replaceChildren(layout)
    this.editorHost = editorHost

    this.updateAllListItems()

    const selected = this.selectedId
    if (selected !== null && this.currentConfig(selected)) {
      this.editor = this.buildEditor(selected)
      editorHost.append(this.editor.root)
      if (this.pendingFocusName === selected) {
        this.pendingFocusName = null
        this.editor.focusName()
      }
    } else {
      editorHost.append(this.emptyState())
    }
    void this.refreshSecrets(true)
  }

  private addPresetProvider(preset: ProviderPreset): void {
    const id = this.deps.newId()
    const next = this.deps.ai()
    const cfg = providerConfigFromPreset(id, preset)
    this.deps.saveAi({ ...next, configs: [...next.configs, cfg] })
    this.selectedId = id
    this.pendingFocusName = id
    this.renderHost()
  }

  private buildPresetCatalog(): HTMLElement {
    const catalog = document.createElement('section')
    catalog.id = 'ai-provider-preset-catalog'
    catalog.className = 'ai-preset-catalog'
    catalog.setAttribute('aria-label', t('ui.ai.preset.quickAdd'))
    const search = document.createElement('input')
    search.type = 'search'
    search.className = 'ui-field ai-preset-search'
    search.placeholder = t('ui.ai.preset.search')
    search.setAttribute('aria-label', t('ui.ai.preset.search'))
    search.dataset.aiPresetSearch = ''
    const categories = document.createElement('div')
    categories.className = 'ai-preset-categories'
    categories.setAttribute('role', 'group')
    const cards = document.createElement('div')
    cards.className = 'ai-preset-cards'
    const empty = document.createElement('p')
    empty.className = 'ai-preset-empty'
    empty.textContent = t('ui.ai.preset.noResults')
    empty.hidden = true
    let activeCategory: ProviderPresetCategory | null = null
    const categoryButtons = new Map<ProviderPresetCategory, HTMLButtonElement>()
    const groups = new Map<ProviderPresetCategory, { root: HTMLElement; items: HTMLElement }>()
    for (const category of ['international', 'china', 'local'] as const) {
      const root = document.createElement('section')
      root.className = 'ai-preset-group'
      root.dataset.category = category
      root.setAttribute('aria-label', t(PRESET_CATEGORY_LABELS[category]))
      const heading = document.createElement('h4')
      heading.className = 'ai-preset-group-title'
      heading.textContent = t(PRESET_CATEGORY_LABELS[category])
      const items = document.createElement('div')
      items.className = 'ai-preset-group-items'
      root.append(heading, items)
      cards.append(root)
      groups.set(category, { root, items })
    }
    const items: { button: HTMLButtonElement; preset: ProviderPreset; searchText: string }[] = []
    const filter = (): void => {
      const query = search.value.trim().toLocaleLowerCase()
      let shown = 0
      for (const item of items) {
        const matches = (activeCategory === null || item.preset.category === activeCategory) && (query === '' || item.searchText.includes(query))
        item.button.hidden = !matches
        if (matches) shown++
      }
      for (const [category, group] of groups) {
        group.root.hidden = (activeCategory !== null && activeCategory !== category) || !group.items.querySelector('button:not([hidden])')
        group.root.querySelector('h4')!.hidden = activeCategory !== null
      }
      empty.hidden = shown !== 0
    }
    for (const category of ['international', 'china', 'local'] as const) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ui-btn ai-preset-category'
      button.dataset.aiPresetCategory = category
      button.setAttribute('aria-pressed', 'false')
      const count = AI_PROVIDER_PRESETS.filter(item => item.category === category).length
      button.textContent = t(PRESET_CATEGORY_LABELS[category]) + ' · ' + count
      button.addEventListener('click', () => {
        activeCategory = activeCategory === category ? null : category
        for (const [key, item] of categoryButtons) item.setAttribute('aria-pressed', activeCategory === key ? 'true' : 'false')
        filter()
      })
      categories.append(button)
      categoryButtons.set(category, button)
    }
    for (const preset of AI_PROVIDER_PRESETS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ai-preset-card'
      button.dataset.aiPreset = preset.id
      button.dataset.category = preset.category
      const protocol = t(PROTOCOL_LABELS[preset.protocol])
      button.title = protocol + '\n' + preset.baseUrl
      button.setAttribute('aria-label', [t(preset.labelId), protocol, preset.baseUrl].join(' · '))
      const label = document.createElement('span')
      label.className = 'ai-preset-card-label ui-ellipsis'
      label.textContent = t(preset.labelId)
      const url = document.createElement('span')
      url.className = 'ai-preset-card-url ui-ellipsis'
      url.textContent = preset.baseUrl
      button.append(label, url)
      button.addEventListener('click', () => this.addPresetProvider(preset))
      groups.get(preset.category)!.items.append(button)
      const searchText = [t(preset.labelId), t(preset.nameId), preset.id, preset.baseUrl, protocol, preset.protocol].join(' ')
      items.push({ button, preset, searchText: searchText.toLocaleLowerCase() })
    }
    search.addEventListener('input', () => {
      if (search.value.trim() !== '') {
        activeCategory = null
        for (const button of categoryButtons.values()) button.setAttribute('aria-pressed', 'false')
      }
      filter()
    })
    catalog.append(search, categories, cards, empty)
    return catalog
  }
  private emptyState(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'ai-empty'
    wrap.dataset.aiEmpty = ''

    const face = document.createElement('span')
    face.className = 'ai-empty-face'
    renderIcon(face, 'lucide:plug-zap', 'plug-zap', 'lg')

    const title = document.createElement('h3')
    title.className = 'ai-empty-title'
    title.textContent = t('ui.ai.emptyTitle')

    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.empty')

    wrap.append(face, title, hint)
    return wrap
  }

  private buildItem(id: string): ProviderItemRefs {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ai-provider-item'
    btn.dataset.aiProvider = id
    btn.setAttribute('role', 'option')
    btn.setAttribute('aria-selected', 'false')
    btn.tabIndex = -1

    const name = document.createElement('span')
    name.className = 'ai-provider-name ui-ellipsis'
    const sub = document.createElement('span')
    sub.className = 'ai-provider-sub ui-ellipsis'
    const status = document.createElement('span')
    status.className = 'ai-provider-status'

    btn.append(name, sub, status)
    btn.addEventListener('click', () => this.selectProvider(id))
    return { btn, name, sub, status }
  }

  private updateAllListItems(): void {
    for (const id of this.listItems.keys()) this.updateListItem(id)
    this.updateSelection()
  }

  private updateSelection(): void {
    for (const [id, item] of this.listItems) {
      const active = id === this.selectedId
      item.btn.setAttribute('aria-selected', active ? 'true' : 'false')
      item.btn.tabIndex = active ? 0 : -1
      if (active) item.btn.dataset.active = '1'
      else delete item.btn.dataset.active
    }
  }

  private updateListItem(id: string): void {
    const item = this.listItems.get(id)
    const cfg = this.currentConfig(id)
    if (!item || !cfg) return
    const draft = this.drafts.get(id)
    const rawName = draft ? draft.name : cfg.name
    const rawBase = draft ? draft.baseUrl : cfg.baseUrl
    const title =
      rawName.trim() !== ''
        ? rawName.trim()
        : rawBase.trim() !== ''
          ? normalizeBaseUrl(rawBase)
          : t('ui.ai.configUntitled')
    item.name.textContent = title
    const model = (draft ? draft.defaultModel : cfg.defaultModel).trim()
    item.sub.textContent = model !== '' ? model : t('ui.ai.modelUnset')

    const enabled = isAiConfigEnabled(cfg)
    const isDefault = effectiveDefaultConfigId(this.deps.ai()) === id
    item.status.replaceChildren()
    if (!enabled) {
      const badge = document.createElement('span')
      badge.className = 'ai-provider-badge'
      badge.dataset.state = 'off'
      badge.textContent = t('ui.ai.providerDisabled')
      item.status.append(badge)
    }
    if (isDefault) {
      const badge = document.createElement('span')
      badge.className = 'ai-provider-badge'
      badge.dataset.state = 'default'
      badge.textContent = t('ui.ai.providerDefault')
      item.status.append(badge)
    }
    item.status.hidden = item.status.childElementCount === 0
  }

  private onListKey(e: KeyboardEvent): void {
    const ids = this.providerConfigs().map((c) => c.id)
    if (ids.length === 0) return
    let index = this.selectedId === null ? -1 : ids.indexOf(this.selectedId)
    let next = index
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = index + 1 >= ids.length ? 0 : index + 1
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = index - 1 < 0 ? ids.length - 1 : index - 1
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = ids.length - 1
    else return
    e.preventDefault()
    const id = ids[next]
    if (!id) return
    if (id !== this.selectedId) this.selectProvider(id)
    this.listItems.get(id)?.btn.focus()
  }

  private selectProvider(id: string): void {
    if (!this.currentConfig(id) || this.selectedId === id) return
    this.editor?.persist()
    this.closeModelPicker()
    this.selectedId = id
    this.updateSelection()
    if (!this.editorHost) return
    this.editor = this.buildEditor(id)
    this.editorHost.replaceChildren(this.editor.root)
  }

  private addProvider(): void {
    const id = this.deps.newId()
    const next = this.deps.ai()
    this.deps.saveAi({ ...next, configs: [...next.configs, emptyAiConfig(id)] })
    this.selectedId = id
    this.pendingFocusName = id
    this.renderHost()
  }

  private removeConfig(id: string): void {
    const next = this.deps.ai()
    const index = next.configs.findIndex((c) => c.id === id)
    const remaining = next.configs.filter((c) => c.id !== id)
    void this.deps.setSecret(id, '').catch(() => undefined)
    const recipeModels = Object.fromEntries(
      Object.entries(next.recipeModels ?? {}).filter(([, p]) => p.configId !== id),
    )
    const nextAi: AiPrefs = { ...next, configs: remaining }
    if (nextAi.defaultModel && nextAi.defaultModel.configId === id) delete nextAi.defaultModel
    if (Object.keys(recipeModels).length > 0) nextAi.recipeModels = recipeModels
    else delete nextAi.recipeModels
    this.deps.saveAi(nextAi)
    this.drafts.delete(id)
    this.secretState.delete(id)
    this.secretRefreshing.delete(id)
    this.keyFeedback.delete(id)
    this.testState.delete(id)
    this.testRun.delete(id)
    this.fetchRun.delete(id)
    this.endpointRevisions.delete(id)

    if (this.selectedId === id) {
      const neighbor = remaining[index] ?? remaining[index - 1] ?? remaining[0]
      this.selectedId = neighbor?.id ?? null
    }
    this.renderHost()

    if (this.selectedId !== null) {
      const selectedItem = this.listItems.get(this.selectedId)?.btn
      if (selectedItem) {
        selectedItem.focus()
        return
      }
    }
    this.host?.querySelector<HTMLButtonElement>('[data-ai-add]')?.focus()
  }

  /* ---------------------------------------------------------- 编辑区 */

  private buildEditor(cfgId: string): EditorRefs {
    return AiProvidersView.buildEditorFor(this, cfgId)
  }

  /** 编辑器闭包显式持有接收者：嵌套函数不必各自捕获 `this`。 */
  private static buildEditorFor(view: AiProvidersView, cfgId: string): EditorRefs {
    const initial = view.currentConfig(cfgId) ?? emptyAiConfig(cfgId)
    const draft = view.drafts.get(cfgId)
    let modelValue = draft?.defaultModel ?? initial.defaultModel
    let manualModel = false
    let keySaving: Promise<boolean> | null = null
    let clearingKey = false
    let removeArmed = false
    let editor: EditorRefs | null = null
    const touched = new Set<AiField>()

    function currentCfg(): AiConfig {
      return view.currentConfig(cfgId) ?? initial
    }

    /* ---- 名称 ---- */
    const nameInput = document.createElement('input')
    nameInput.className = 'ui-field'
    nameInput.type = 'text'
    nameInput.id = `${cfgId}-name`
    nameInput.value = draft?.name ?? initial.name
    nameInput.placeholder = t('ui.ai.namePlaceholder')
    nameInput.dataset.aiField = 'name'
    nameInput.setAttribute('aria-label', t('ui.ai.name'))

    const nameRow = document.createElement('div')
    nameRow.className = 'sync-row ai-pf-row'
    nameRow.dataset.aiFieldRow = 'name'
    const nameLabel = document.createElement('label')
    nameLabel.className = 'settings-label'
    nameLabel.htmlFor = nameInput.id
    nameLabel.textContent = t('ui.ai.name')
    nameRow.append(nameLabel, nameInput)

    /* ---- 启用 ---- */
    const switchRow = document.createElement('div')
    switchRow.className = 'ai-pf-row ai-pf-switch-row'
    const switchLabel = document.createElement('span')
    switchLabel.className = 'settings-label'
    switchLabel.textContent = t('ui.ai.enable')
    const switchBtn = document.createElement('button')
    switchBtn.type = 'button'
    switchBtn.className = 'ai-switch'
    switchBtn.setAttribute('role', 'switch')
    switchBtn.setAttribute('aria-label', t('ui.ai.enable'))
    switchBtn.dataset.aiEnabled = cfgId
    const thumb = document.createElement('span')
    thumb.className = 'ai-switch-thumb'
    switchBtn.append(thumb)
    switchRow.append(switchLabel, switchBtn)

    const protocolRow = document.createElement('div')
    protocolRow.className = 'sync-row ai-pf-row ai-pf-protocol-row'
    const protocolLabel = document.createElement('span')
    protocolLabel.className = 'settings-label'
    protocolLabel.textContent = t('ui.ai.protocol.label')
    const protocolButton = dirPickButton({
      className: 'ai-pf-protocol',
      label: t(PROTOCOL_LABELS[initial.protocol ?? 'chat-completions']),
      ariaLabel: t('ui.ai.protocol.label'),
      chevron: true,
      onOpen: (trigger) => view.deps.openDirMenu({
        trigger,
        title: t('ui.ai.protocol.label'),
        current: currentCfg().protocol ?? 'chat-completions',
        options: HTTP_PROTOCOLS.map((value) => ({ id: value, label: t(PROTOCOL_LABELS[value]) })),
        onPick: (value) => {
          if (!HTTP_PROTOCOLS.includes(value as AiHttpProtocol)) return
          const protocol = value as AiHttpProtocol
          const updated = view.patchConfig(cfgId, (c) => ({ ...c, protocol }))
          if (!updated) return
          view.bumpEndpointRevision(cfgId)
          clearTestStatus()
          clearFetchStatus()
          setDirPickLabel(protocolButton, t(PROTOCOL_LABELS[protocol]))
          protocolButton.dataset.protocol = protocol
        },
      }),
    })
    protocolButton.dataset.aiHttpProtocol = ''
    protocolButton.setAttribute('aria-haspopup', 'menu')
    protocolButton.dataset.protocol = initial.protocol ?? 'chat-completions'
    const protocolHint = document.createElement('p')
    protocolHint.id = cfgId + '-protocol-hint'
    protocolButton.setAttribute('aria-describedby', protocolHint.id)
    protocolHint.className = 'settings-hint ai-pf-protocol-hint'
    protocolHint.textContent = t('ui.ai.protocol.hint')
    protocolRow.append(protocolLabel, protocolButton, protocolHint)

    /* ---- API 协议 + 接口地址 ---- */
    const baseUrlInput = document.createElement('input')
    baseUrlInput.className = 'ui-field'
    baseUrlInput.type = 'text'
    baseUrlInput.id = `${cfgId}-baseUrl`
    baseUrlInput.value = draft?.baseUrl ?? initial.baseUrl
    baseUrlInput.placeholder = t('ui.ai.baseUrlPlaceholder')
    baseUrlInput.dataset.aiField = 'baseUrl'
    baseUrlInput.setAttribute('aria-label', t('ui.ai.baseUrl'))

    const baseUrlRow = document.createElement('div')
    baseUrlRow.className = 'sync-row ai-pf-row'
    baseUrlRow.dataset.aiFieldRow = 'baseUrl'
    const baseUrlLabel = document.createElement('label')
    baseUrlLabel.className = 'settings-label'
    baseUrlLabel.htmlFor = baseUrlInput.id
    baseUrlLabel.textContent = t('ui.ai.baseUrl')
    const guardHint = document.createElement('p')
    guardHint.className = 'sync-hint sync-hint--warn ai-pf-base-hint'
    guardHint.dataset.aiBaseGuard = ''
    guardHint.hidden = true
    baseUrlRow.append(baseUrlLabel, baseUrlInput, guardHint)

    /* ---- 密钥 ---- */
    const keyRow = document.createElement('div')
    keyRow.className = 'sync-row ai-pf-row'
    keyRow.dataset.aiFieldRow = 'apiKey'
    const keyHead = document.createElement('div')
    keyHead.className = 'ai-pf-key-head'
    const keyLabel = document.createElement('label')
    keyLabel.className = 'settings-label'
    keyLabel.htmlFor = `${cfgId}-apiKey`
    keyLabel.textContent = t('ui.ai.apiKey')
    const secretStatus = document.createElement('span')
    secretStatus.className = 'ai-pf-key-status'
    secretStatus.dataset.aiSecretStatus = ''
    const keyRetryBtn = document.createElement('button')
    keyRetryBtn.type = 'button'
    keyRetryBtn.className = 'ui-btn ai-pf-key-retry'
    keyRetryBtn.dataset.aiKeyRetry = ''
    keyRetryBtn.textContent = t('ui.ai.keyRetry')
    keyRetryBtn.hidden = true
    keyRetryBtn.addEventListener('click', () => {
      void view.refreshSecret(cfgId)
    })
    keyHead.append(keyLabel, secretStatus, keyRetryBtn)

    const keyLine = document.createElement('div')
    keyLine.className = 'ai-pf-key-line'
    const keyInput = document.createElement('input')
    keyInput.className = 'ui-field'
    keyInput.type = 'password'
    keyInput.id = `${cfgId}-apiKey`
    keyInput.value = ''
    keyInput.autocomplete = 'off'
    keyInput.spellcheck = false
    keyInput.dataset.aiSecret = ''
    keyInput.setAttribute('aria-label', t('ui.ai.apiKey'))
    const clearKeyBtn = document.createElement('button')
    clearKeyBtn.type = 'button'
    clearKeyBtn.className = 'ui-btn ai-pf-key-clear'
    clearKeyBtn.dataset.aiSecretClear = ''
    clearKeyBtn.textContent = t('ui.ai.clearKey')
    keyLine.append(keyInput, clearKeyBtn)
    const keyFeedback = document.createElement('p')
    keyFeedback.className = 'sync-hint sync-hint--warn ai-pf-key-feedback'
    keyFeedback.dataset.aiKeyFeedback = ''
    keyFeedback.setAttribute('role', 'status')
    keyFeedback.setAttribute('aria-live', 'polite')
    keyFeedback.hidden = true
    const keyHint = document.createElement('p')
    keyHint.className = 'settings-hint ai-pf-key-hint'
    keyHint.textContent = t('ui.ai.keySecurityHint')
    keyRow.append(keyHead, keyLine, keyFeedback, keyHint)

    /* ---- 默认模型 + 获取模型 ---- */
    const modelRow = document.createElement('div')
    modelRow.className = 'sync-row ai-pf-row'
    modelRow.dataset.aiFieldRow = 'defaultModel'
    const modelLabel = document.createElement('span')
    modelLabel.className = 'settings-label'
    modelLabel.textContent = t('ui.ai.defaultModel')
    const modelLine = document.createElement('div')
    modelLine.className = 'ai-pf-model-line'
    const modelHost = document.createElement('div')
    modelHost.className = 'ai-pf-model-host'
    const fetchBtn = document.createElement('button')
    fetchBtn.type = 'button'
    fetchBtn.className = 'ui-btn'
    fetchBtn.dataset.aiFetch = ''
    fetchBtn.textContent = t('ui.ai.fetchModels')
    modelLine.append(modelHost, fetchBtn)
    const fetchStatus = document.createElement('p')
    fetchStatus.className = 'sync-hint ai-pf-fetch-status'
    fetchStatus.dataset.aiFetchStatus = ''
    fetchStatus.setAttribute('role', 'status')
    fetchStatus.setAttribute('aria-live', 'polite')
    fetchStatus.hidden = true
    modelRow.append(modelLabel, modelLine, fetchStatus)

    /* ---- 默认 / 测试状态 ---- */
    const actionsRow = document.createElement('div')
    actionsRow.className = 'ai-pf-row ai-pf-actions-row'
    const actionsLine = document.createElement('div')
    actionsLine.className = 'ai-pf-actions-line'
    const defaultBtn = document.createElement('button')
    defaultBtn.type = 'button'
    defaultBtn.className = 'ui-btn ai-pf-default'
    defaultBtn.dataset.aiSetDefault = ''
    defaultBtn.textContent = t('ui.ai.setDefault')
    const testBtn = document.createElement('button')
    testBtn.type = 'button'
    testBtn.className = 'ui-btn'
    testBtn.dataset.aiTest = ''
    testBtn.textContent = t('ui.ai.test')
    const testStatus = document.createElement('span')
    testStatus.className = 'ai-pf-test-status'
    testStatus.dataset.aiTestStatus = ''
    testStatus.setAttribute('role', 'status')
    testStatus.setAttribute('aria-live', 'polite')
    testStatus.hidden = true
    actionsLine.append(defaultBtn, testBtn, testStatus)
    const defaultFeedback = document.createElement('p')
    defaultFeedback.className = 'sync-hint sync-hint--warn ai-pf-default-feedback'
    defaultFeedback.dataset.aiDefaultFeedback = ''
    defaultFeedback.setAttribute('role', 'status')
    defaultFeedback.setAttribute('aria-live', 'polite')
    defaultFeedback.hidden = true
    actionsRow.append(actionsLine, defaultFeedback)

    /* ---- 校验提示 ---- */
    const issues = document.createElement('p')
    issues.className = 'sync-hint sync-hint--warn ai-pf-issues'
    issues.hidden = true

    /* ---- 底部移除 ---- */
    const footer = document.createElement('div')
    footer.className = 'ai-pf-footer'
    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.className = 'ui-btn ai-provider-remove'
    removeBtn.dataset.aiRemove = ''
    removeBtn.textContent = t('ui.ai.removeProvider')
    footer.append(removeBtn)

    const rows = new Map<AiField, HTMLElement>([
      ['name', nameRow],
      ['baseUrl', baseUrlRow],
      ['defaultModel', modelRow],
    ])

    const root = document.createElement('div')
    root.className = 'ai-provider-editor'
    root.dataset.aiConfig = cfgId
    root.setAttribute('role', 'group')
    root.setAttribute('aria-label', configTitle(initial))
    root.append(nameRow, switchRow, protocolRow, baseUrlRow, keyRow, modelRow, actionsRow, issues, footer)

    /* ---- 闭包：草稿 / 校验 / 保存 ---- */

    function saveDraft(): void {
      view.drafts.set(cfgId, { name: nameInput.value, baseUrl: baseUrlInput.value, defaultModel: modelValue })
    }

    function setFetchStatusUI(state: FetchStatusState | null, text = ''): void {
      if (state === null) {
        fetchStatus.hidden = true
        fetchStatus.textContent = ''
        delete fetchStatus.dataset.state
        return
      }
      fetchStatus.hidden = false
      fetchStatus.dataset.state = state
      fetchStatus.textContent = text
    }

    function updateKeyFeedbackUI(): void {
      const text = view.keyFeedback.get(cfgId)
      if (text) {
        keyFeedback.hidden = false
        keyFeedback.textContent = text
      } else {
        keyFeedback.hidden = true
        keyFeedback.textContent = ''
      }
    }

    function setDefaultFeedback(text: string | null): void {
      if (text !== null && text !== '') {
        defaultFeedback.hidden = false
        defaultFeedback.textContent = text
      } else {
        defaultFeedback.hidden = true
        defaultFeedback.textContent = ''
      }
    }

    function clearTestStatus(): void {
      const hadStatus = view.testState.delete(cfgId)
      view.testRun.delete(cfgId)
      if (hadStatus) editor?.updateTestUI()
    }

    function clearFetchStatus(): void {
      const hadRun = view.fetchRun.delete(cfgId)
      setFetchStatusUI(null)
      if (hadRun) editor?.updateFetchUI()
    }

    function markAddressEdited(): void {
      view.bumpEndpointRevision(cfgId)
      clearTestStatus()
      clearFetchStatus()
      updateBaseUrlGuardUI()
    }

    /** 密钥真正归属哪一边：保存/清除进行中也算「未知」，跨 origin 必须先等它落定 */
    function secretPresence(): AiSecretBinding {
      if (keySaving !== null || clearingKey) return 'unknown'
      const state = view.secretState.get(cfgId)
      return state === 'set' || state === 'missing' ? state : 'unknown'
    }

    function endpointBlocked(): boolean {
      return aiEndpointChangeBlocked(currentCfg().baseUrl, baseUrlInput.value, secretPresence())
    }

    function updateBaseUrlGuardUI(): void {
      if (!endpointBlocked()) {
        guardHint.hidden = true
        guardHint.textContent = ''
        delete guardHint.dataset.state
        return
      }
      const presence = secretPresence()
      guardHint.hidden = false
      guardHint.dataset.state = presence === 'set' ? 'bound' : 'unknown'
      guardHint.textContent = t(presence === 'set' ? 'ui.ai.keyBoundHint' : 'ui.ai.keyGuardWait')
    }

    function paintIssues(found: ReturnType<typeof validateAiConfig>, explain: boolean): void {
      for (const row of rows.values()) row.classList.remove('sync-row--bad')
      const shown = explain ? found : found.filter((i) => i.field === null || touched.has(i.field))
      for (const i of shown) if (i.field) rows.get(i.field)?.classList.add('sync-row--bad')
      if (shown.length > 0) {
        issues.hidden = false
        issues.textContent = shown.map((i) => t(i.message)).join('；')
      } else {
        issues.hidden = true
        issues.textContent = ''
      }
    }

    function persist(opts?: { explain?: boolean }): boolean {
      const before = currentCfg()
      const patch: AiConfig = {
        ...before,
        name: nameInput.value.trim(),
        baseUrl: normalizeBaseUrl(baseUrlInput.value),
        defaultModel: modelValue.trim(),
      }
      updateBaseUrlGuardUI()
      const found = validateAiConfig(patch, view.providerConfigsForValidation())
      if (found.length > 0) {
        paintIssues(found, opts?.explain === true)
        updateBaseUrlGuardUI()
        return false
      }
      issues.hidden = true
      issues.textContent = ''
      for (const row of rows.values()) row.classList.remove('sync-row--bad')
      if (endpointBlocked()) {
        // 新地址只留在草稿里；其它字段仍可落到原端点，但绝不把密钥带去新接收方
        const savedPatch: AiConfig = { ...patch, baseUrl: before.baseUrl }
        if (savedPatch.name !== before.name || savedPatch.defaultModel !== before.defaultModel) {
          const next = view.deps.ai()
          view.deps.saveAi({ ...next, configs: next.configs.map((c) => (c.id === cfgId ? savedPatch : c)) })
          view.updateListItem(cfgId)
          updateDefaultUI()
        }
        updateBaseUrlGuardUI()
        return false
      }
      const next = view.deps.ai()
      view.deps.saveAi({ ...next, configs: next.configs.map((c) => (c.id === cfgId ? patch : c)) })
      view.drafts.delete(cfgId)
      view.updateListItem(cfgId)
      updateDefaultUI()
      updateBaseUrlGuardUI()
      if (before.baseUrl !== patch.baseUrl || before.defaultModel !== patch.defaultModel) clearTestStatus()
      return true
    }

    function persistOrExplain(): boolean {
      return persist({ explain: true })
    }

    /* ---- 密钥 / 开关 / 测试 / 获取 / 默认 ---- */

    function updateSecretUI(): void {
      const state = view.secretState.get(cfgId) ?? 'loading'
      const has = state === 'set'
      const status =
        state === 'set'
          ? t('ui.ai.configKeySet')
          : state === 'missing'
            ? t('ui.ai.configKeyMissing')
            : state === 'error'
              ? t('ui.ai.configKeyError')
              : t('ui.ai.configKeyUnknown')
      secretStatus.dataset.state = state === 'set' ? 'set' : state === 'missing' ? 'missing' : 'unknown'
      secretStatus.dataset.key = state === 'set' ? 'set' : state === 'missing' ? 'missing' : 'unknown'
      secretStatus.textContent = status
      keyRetryBtn.hidden = state !== 'error'
      keyInput.placeholder = has ? '••••••••' : t('ui.ai.apiKeyPlaceholder')
      clearKeyBtn.hidden = !has
      updateBaseUrlGuardUI()
    }

    async function saveKey(): Promise<boolean> {
      if (keySaving) {
        const ok = await keySaving
        if (!ok) return false
        if (keyInput.value === '') return true
      }
      const value = keyInput.value
      if (value === '') return true
      view.setKeyFeedback(cfgId, null)
      const req = (async (): Promise<boolean> => {
        const r = await view.deps.setSecret(cfgId, value).catch(() => ({ ok: false }))
        if (!r.ok) {
          if (view.currentConfig(cfgId)) view.setKeyFeedback(cfgId, t('ui.ai.saveFailed'))
          return false
        }
        view.applySecret(cfgId, true)
        if (keyInput.value === value) keyInput.value = ''
        return true
      })()
      keySaving = req
      updateBaseUrlGuardUI()
      const ok = await req
      if (keySaving === req) keySaving = null
      if (view.selectedId === cfgId && view.editor?.cfgId === cfgId) updateSecretUI()
      return ok
    }

    async function prepareProbe(): Promise<boolean> {
      if (endpointBlocked()) {
        persistOrExplain()
        return false
      }
      if (!persistOrExplain()) return false
      if (!(await saveKey())) return false
      return true
    }

    function updateEnabledUI(): void {
      const on = isAiConfigEnabled(currentCfg())
      switchBtn.dataset.on = on ? '1' : '0'
      switchBtn.setAttribute('aria-checked', on ? 'true' : 'false')
      updateDefaultUI()
    }

    function updateDefaultUI(): void {
      const cfg = currentCfg()
      const enabled = isAiConfigEnabled(cfg)
      const hasModel = cfg.defaultModel.trim() !== '' || cfg.models.length > 0
      const isDefault = effectiveDefaultConfigId(view.deps.ai()) === cfgId
      defaultBtn.disabled = !enabled
      defaultBtn.textContent = t(isDefault ? 'ui.ai.isDefault' : 'ui.ai.setDefault')
      if (isDefault) defaultBtn.dataset.active = '1'
      else delete defaultBtn.dataset.active
      if (!enabled) defaultBtn.dataset.tip = t('ui.ai.defaultNeedEnabled')
      else if (!hasModel) defaultBtn.dataset.tip = t('ui.ai.defaultNeedModel')
      else delete defaultBtn.dataset.tip
    }

    function updateTestUI(): void {
      const status = view.testState.get(cfgId)
      const busy = status?.state === 'busy'
      testBtn.dataset.busy = busy ? '1' : '0'
      testBtn.setAttribute('aria-busy', busy ? 'true' : 'false')
      testBtn.textContent = t(busy ? 'ui.ai.testing' : 'ui.ai.test')
      if (!status) {
        testStatus.hidden = true
        testStatus.textContent = ''
        delete testStatus.dataset.state
        return
      }
      testStatus.hidden = false
      testStatus.dataset.state = status.state
      testStatus.textContent = status.text
    }

    function updateFetchUI(): void {
      const busy = view.fetchRun.has(cfgId)
      fetchBtn.dataset.busy = busy ? '1' : '0'
      fetchBtn.setAttribute('aria-busy', busy ? 'true' : 'false')
      fetchBtn.textContent = t(busy ? 'ui.ai.fetching' : 'ui.ai.fetchModels')
    }

    function effectiveModel(): string {
      return modelValue !== '' ? modelValue : (currentCfg().models[0] ?? '')
    }

    function saveModel(v: string): void {
      modelValue = v
      setDefaultFeedback(null)
      const savedDraft = view.drafts.get(cfgId)
      if (savedDraft) savedDraft.defaultModel = v
      const updated = view.patchConfig(cfgId, (c) => ({ ...c, defaultModel: v }))
      if (!updated) return
      clearTestStatus()
      view.updateListItem(cfgId)
      updateDefaultUI()
      }

    function paintModelControl(opts?: { focusInput?: boolean }): void {
      const cfg = currentCfg()
      const models = cfg.models
      view.closeModelPicker()
      modelHost.replaceChildren()
      if (models.length > 0 && !manualModel) {
        const effective = effectiveModel()
        const btn = dirPickButton({
          className: 'ui-field',
          ariaLabel: t('ui.ai.defaultModel'),
          label: effective !== '' ? effective : t('ui.ai.modelUnset'),
          chevron: true,
          onOpen: () => {
            const list = models.includes(modelValue) || modelValue === '' ? models : [modelValue, ...models]
            const choices = list.map((m) => ({
              value: `${cfgId}:${m}`,
              label: `${configTitle(cfg)} · ${m}`,
              providerKey: cfgId,
              providerName: configTitle(cfg),
              modelName: m,
              ...(cfg.agent !== undefined ? { agent: cfg.agent } : {}),
            }))
            const selected = effectiveModel() === '' ? '' : `${cfgId}:${effectiveModel()}`
            view.modelPicker = openSettingsModelPicker({
              id: `${cfgId}-default-model-picker`,
              trigger: btn,
              choices,
              selected,
              favorites: () => view.deps.ai().favoriteModels ?? [],
              recent: () => view.deps.recentModels(),
              onChoose: (v) => {
                const model = v.startsWith(`${cfgId}:`) ? v.slice(cfgId.length + 1) : v
                saveModel(model)
                btn.value = model
                setDirPickLabel(btn, model !== '' ? model : t('ui.ai.modelUnset'))
              },
              onToggleFavorite: (value) => {
                const cur = view.deps.ai()
                const favorites = cur.favoriteModels ?? []
                const next = favorites.includes(value) ? favorites.filter((x) => x !== value) : [...favorites, value].slice(-64)
                const nextAi: AiPrefs = { ...cur }
                if (next.length > 0) nextAi.favoriteModels = next
                else delete nextAi.favoriteModels
                view.deps.saveAi(nextAi)
              },
              onClose: () => {
                view.modelPicker = null
              },
            })
          },
        })
        btn.value = effective
        btn.dataset.aiField = 'defaultModel'
        const manualBtn = document.createElement('button')
        manualBtn.type = 'button'
        manualBtn.className = 'ui-btn ai-pf-model-manual'
        manualBtn.dataset.aiModelManual = ''
        manualBtn.textContent = t('ui.ai.modelManual')
        manualBtn.setAttribute('aria-label', t('ui.ai.modelManual'))
        manualBtn.addEventListener('click', () => {
          manualModel = true
          paintModelControl({ focusInput: true })
        })
        modelHost.append(btn, manualBtn)
        return
      }
      const inp = document.createElement('input')
      inp.className = 'ui-field'
      inp.type = 'text'
      inp.id = `${cfgId}-defaultModel`
      inp.value = modelValue
      inp.placeholder = t('ui.ai.defaultModelPlaceholder')
      inp.dataset.aiField = 'defaultModel'
      inp.setAttribute('aria-label', t('ui.ai.defaultModel'))
      inp.addEventListener('input', () => {
        modelValue = inp.value
        setDefaultFeedback(null)
        saveDraft()
        clearTestStatus()
        view.updateListItem(cfgId)
      })
      inp.addEventListener('blur', () => {
        touched.add('defaultModel')
        const ok = persist()
        if (ok && manualModel && currentCfg().models.length > 0) {
          manualModel = false
          paintModelControl()
        }
      })
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          inp.blur()
        }
      })
      modelHost.append(inp)
      if (opts?.focusInput === true) {
        inp.focus()
        inp.setSelectionRange(inp.value.length, inp.value.length)
      }
    }

    function applyFetchedModel(model: string): void {
      const hadFocus = modelHost.contains(document.activeElement)
      modelValue = model
      manualModel = false
      setDefaultFeedback(null)
      const savedDraft = view.drafts.get(cfgId)
      if (savedDraft) savedDraft.defaultModel = model
      paintModelControl()
      if (hadFocus && !modelHost.contains(document.activeElement)) {
        modelHost.querySelector<HTMLElement>('[data-ai-field="defaultModel"]')?.focus()
      }
      updateDefaultUI()
      view.updateListItem(cfgId)
    }

    /* ---- 事件绑定 ---- */

    nameInput.addEventListener('input', () => {
      saveDraft()
      view.updateListItem(cfgId)
      const title =
        nameInput.value.trim() !== ''
          ? nameInput.value.trim()
          : baseUrlInput.value.trim() !== ''
            ? normalizeBaseUrl(baseUrlInput.value)
            : t('ui.ai.configUntitled')
      root.setAttribute('aria-label', title)
    })
    nameInput.addEventListener('blur', () => {
      touched.add('name')
      persist()
    })

    baseUrlInput.addEventListener('input', () => {
      saveDraft()
      markAddressEdited()
      view.updateListItem(cfgId)
    })
    baseUrlInput.addEventListener('blur', () => {
      touched.add('baseUrl')
      persist()
    })

    keyInput.addEventListener('input', () => {
      if (view.keyFeedback.has(cfgId)) view.setKeyFeedback(cfgId, null)
    })
    keyInput.addEventListener('blur', () => {
      void saveKey()
    })
    keyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void saveKey()
      }
    })
    clearKeyBtn.addEventListener('click', () => {
      if (clearingKey) return
      clearingKey = true
      view.setKeyFeedback(cfgId, null)
      updateBaseUrlGuardUI()
      clearKeyBtn.dataset.busy = '1'
      clearKeyBtn.setAttribute('aria-busy', 'true')
      void (async () => {
        if (keySaving) await keySaving.catch(() => false)
        const r = await view.deps.setSecret(cfgId, '').catch(() => ({ ok: false }))
        clearingKey = false
        delete clearKeyBtn.dataset.busy
        clearKeyBtn.setAttribute('aria-busy', 'false')
        const active = view.selectedId === cfgId && view.editor?.cfgId === cfgId
        if (!r.ok) {
          if (active) updateSecretUI()
          if (view.currentConfig(cfgId)) view.setKeyFeedback(cfgId, t('ui.ai.saveFailed'))
          return
        }
        if (view.currentConfig(cfgId)) view.applySecret(cfgId, false)
        if (active && keyInput.isConnected) {
          updateSecretUI()
          if (view.drafts.has(cfgId)) persist()
        }
        if (keyInput.isConnected) keyInput.focus()
      })()
    })

    switchBtn.addEventListener('click', () => {
      const nextEnabled = !isAiConfigEnabled(currentCfg())
      const updated = view.patchConfig(cfgId, (c) => ({ ...c, enabled: nextEnabled }))
      if (!updated) return
      updateEnabledUI()
      view.updateAllListItems()
    })

    fetchBtn.addEventListener('click', () => {
      void (async () => {
        if (view.fetchRun.has(cfgId)) return
        view.updateEditorIf(cfgId, (e) => e.setFetchStatus(null))
        const revision = view.endpointRevision(cfgId)
        if (!(await prepareProbe())) return
        if (view.fetchRun.has(cfgId)) return
        if (view.endpointRevision(cfgId) !== revision) return
        const now = view.currentConfig(cfgId)
        if (!now) return
        const token = view.nextRunToken()
        view.fetchRun.set(cfgId, token)
        view.updateEditorIf(cfgId, (e) => e.updateFetchUI())
        const r = await view.deps
          .probe({ id: cfgId, baseUrl: now.baseUrl, model: now.defaultModel || now.models[0] || '', protocol: now.protocol ?? 'chat-completions' })
          .catch((): { ok: boolean; models?: string[]; reason?: string } => ({ ok: false, reason: 'network' }))
        const isLatest = view.fetchRun.get(cfgId) === token
        if (isLatest) view.fetchRun.delete(cfgId)
        if (!isLatest) return
        view.updateEditorIf(cfgId, (e) => e.updateFetchUI())
        if (!view.currentConfig(cfgId)) return
        if (view.endpointRevision(cfgId) !== revision) return
        if (!r.ok) {
          view.updateEditorIf(cfgId, (e) =>
            e.setFetchStatus('fail', t('ui.ai.fetchFail', { reason: reasonText(r.reason) })),
          )
          return
        }
        const models = r.models ?? []
        if (models.length === 0) {
          view.updateEditorIf(cfgId, (e) => e.setFetchStatus('info', t('ui.ai.fetchNoList')))
          return
        }
        const startedDraft = view.drafts.get(cfgId)
        const userEditedModel = startedDraft !== undefined && startedDraft.defaultModel !== now.defaultModel
        const next = view.deps.ai()
        const current = next.configs.find((c) => c.id === cfgId)
        if (!current || current.baseUrl !== now.baseUrl) return
        const chosen = userEditedModel
          ? startedDraft!.defaultModel
          : current.defaultModel !== '' && models.includes(current.defaultModel)
            ? current.defaultModel
            : models[0]!
        const updated: AiConfig = { ...current, models, defaultModel: chosen }
        view.deps.saveAi({ ...next, configs: next.configs.map((c) => (c.id === cfgId ? updated : c)) })
        view.updateListItem(cfgId)
        if (!userEditedModel) {
          if (view.selectedId === cfgId && view.editor?.cfgId === cfgId) view.editor.applyFetchedModel(updated.defaultModel)
        }
        view.updateEditorIf(cfgId, (e) =>
          e.setFetchStatus('ok', t('ui.ai.fetchOk', { n: String(models.length) })),
        )
      })()
    })

    testBtn.addEventListener('click', () => {
      void (async () => {
        if (view.testRun.has(cfgId)) return
        const revision = view.endpointRevision(cfgId)
        if (!(await prepareProbe())) return
        if (view.testRun.has(cfgId)) return
        if (view.endpointRevision(cfgId) !== revision) return
        const now = view.currentConfig(cfgId)
        if (!now) return
        const token = view.nextRunToken()
        view.testRun.set(cfgId, token)
        view.testState.set(cfgId, { state: 'busy', text: t('ui.ai.testing') })
        view.updateEditorIf(cfgId, (e) => e.updateTestUI())
        const r = await view.deps
          .probe({ id: cfgId, baseUrl: now.baseUrl, model: now.defaultModel || now.models[0] || '', protocol: now.protocol ?? 'chat-completions' })
          .catch((): { ok: boolean; models?: string[]; reason?: string } => ({ ok: false, reason: 'network' }))
        const isLatest = view.testRun.get(cfgId) === token
        if (isLatest) view.testRun.delete(cfgId)
        if (!isLatest) return
        if (!view.currentConfig(cfgId)) {
          view.testState.delete(cfgId)
          return
        }
        if (view.endpointRevision(cfgId) !== revision) {
          if (view.testState.get(cfgId)?.state === 'busy') {
            view.testState.delete(cfgId)
            view.updateEditorIf(cfgId, (e) => e.updateTestUI())
          }
          return
        }
        const status: TestStatus = r.ok
          ? { state: 'ok', text: t('ui.ai.testOk') }
          : { state: 'fail', text: t('ui.ai.testFail', { reason: reasonText(r.reason) }) }
        view.testState.set(cfgId, status)
        view.updateEditorIf(cfgId, (e) => e.updateTestUI())
      })()
    })

    defaultBtn.addEventListener('click', () => {
      if (effectiveDefaultConfigId(view.deps.ai()) === cfgId) return
      if (!isAiConfigEnabled(currentCfg())) return
      setDefaultFeedback(null)
      if (!persistOrExplain()) return
      const cfg = view.currentConfig(cfgId)
      if (!cfg || !isAiConfigEnabled(cfg)) return
      const model = cfg.defaultModel.trim() !== '' ? cfg.defaultModel.trim() : (cfg.models[0] ?? '')
      if (model === '') {
        setDefaultFeedback(t('ui.ai.defaultNeedModel'))
        return
      }
      setDefaultFeedback(null)
      view.deps.saveDefaultModel({ configId: cfg.id, model })
      view.updateAllListItems()
      view.updateEditorIf(cfgId, (e) => e.updateDefaultUI())
    })

    removeBtn.addEventListener('blur', () => {
      if (!removeArmed) return
      removeArmed = false
      delete removeBtn.dataset.confirm
      removeBtn.textContent = t('ui.ai.removeProvider')
    })
    removeBtn.addEventListener('click', () => {
      const doRemove = (): void => {
        view.removeConfig(cfgId)
      }
      if (view.deps.confirm) {
        view.deps.confirm({
          title: t('ui.ai.removeProviderConfirm', { name: configTitle(currentCfg()) }),
          body: t('ui.ai.removeProviderBody'),
          confirmLabel: t('ui.ai.removeProvider'),
          danger: true,
          onConfirm: doRemove,
        })
        return
      }
      if (!removeArmed) {
        removeArmed = true
        removeBtn.dataset.confirm = '1'
        removeBtn.textContent = t('ui.ai.removeAgain')
        return
      }
      removeArmed = false
      doRemove()
    })

    editor = {
      cfgId,
      root,
      persist,
      focusName: () => {
        nameInput.focus()
        nameInput.select()
      },
      updateSecretUI,
      updateKeyFeedbackUI,
      updateEnabledUI,
      updateDefaultUI,
      updateTestUI,
      updateFetchUI,
      setFetchStatus: setFetchStatusUI,
      applyFetchedModel,
    }

    updateSecretUI()
    updateKeyFeedbackUI()
    paintModelControl()
    updateEnabledUI()
    updateTestUI()
    updateFetchUI()
    return editor
  }
}
