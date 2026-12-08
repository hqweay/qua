/**
 * **设置 · AI**：模型配置（多实例）与「按场景选」。
 *
 * ## 一行一件事
 *
 * 一条配置是一张卡：名字／接口地址／密钥／默认模型，末尾三个动作（拉取模型、测试、删除）。
 * 场景表在卡下面：一行一个场景，没选就是「跟随默认」。不另开「编辑页」——
 * 配置只有四格，多一层反而多一次往返。
 *
 * ## 面不拥有数据
 *
 * 读 `deps.ai()`（活引用），写全部经 `deps.saveAi`；密钥不进这份偏好，走
 * `deps.setSecret`／`deps.hasSecret`（主进程钥匙串）。于是「保存表单」这个动作
 * **在类型上就碰不到密钥**——这是工具箱那条 `secretRef` 想解决、但用字符串引用
 * 解决得不够干净的问题（引用会悬空，按 id 派生不会）。
 *
 * ## 失焦即整份保存
 *
 * 与同步页同一条：字段失焦就把这一条配置整份写回（配置是整体，端点／模型要一起对）。
 * 成功无声——转下一个字段时不该被 toast 打断；失败才就地标红。
 */
import { aiConfigLabel, emptyAiConfig, normalizeBaseUrl, validateAiConfig, type AiConfig, type AiField, type AiPrefs, type AiScenePick } from '../../core/ai/config.ts'
import { allAiRecipes, renderAiRecipePrompt, validateAiRecipe, type AiRecipe } from '../../core/ai/recipe.ts'
import { AI_SCENE_DECLS } from '../../core/ai/scenes.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { pickOne } from '../chrome/pick-one.ts'

type AiAuthMode = 'ask' | 'off'
type RecipeContextKey = 'blocks' | 'children' | 'tags' | 'candidates'
type RecipeBudgetKey = 'maxBlocks' | 'maxChildren' | 'maxChars'

const RECIPE_CONTEXT_FIELDS: readonly { key: RecipeContextKey; label: MsgId }[] = [
  { key: 'blocks', label: 'ui.ai.recipeContext.blocks' },
  { key: 'children', label: 'ui.ai.recipeContext.children' },
  { key: 'tags', label: 'ui.ai.recipeContext.tags' },
  { key: 'candidates', label: 'ui.ai.recipeContext.candidates' },
]

const RECIPE_BUDGET_FIELDS: readonly { key: RecipeBudgetKey; label: MsgId }[] = [
  { key: 'maxBlocks', label: 'ui.ai.recipeBudget.maxBlocks' },
  { key: 'maxChildren', label: 'ui.ai.recipeBudget.maxChildren' },
  { key: 'maxChars', label: 'ui.ai.recipeBudget.maxChars' },
]

/** 面板要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface AiConfigDeps {
  /** 现在的设备偏好（活引用） */
  ai: () => AiPrefs
  /** 整份写回（装配层落盘） */
  saveAi: (next: AiPrefs) => void
  /** 这条配置有没有密钥 */
  hasSecret: (configId: string) => Promise<boolean>
  /** 写／清密钥（空串＝清空） */
  setSecret: (configId: string, secret: string) => Promise<{ ok: boolean }>
  /** 探针（主进程发请求）；`models` 是端点报的可用模型 */
  probe: (cfg: { id: string; baseUrl: string; model?: string }) => Promise<{ ok: boolean; models?: string[]; reason?: string }>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 危险动作确认（删除一条配置）；缺省就直接删 */
  confirm?: (o: { title: string; body?: string; confirmLabel: string; danger?: boolean; onConfirm: () => void }) => void
  /** 生成新配置 id（装配层给；组件不造 id） */
  newId: () => string
  /** 这个宿主能不能调模型（web 没有桥） */
  available?: () => boolean
  /** 现在的自定义配方（内置配方由 allAiRecipes 并入） */
  aiRecipes: () => readonly AiRecipe[]
  /** 只写自定义配方 */
  saveAiRecipes: (next: readonly AiRecipe[]) => void
  /** 场景 → 配方 id；缺项＝该场景用内置默认 */
  aiRecipePicks: () => Record<string, string>
  saveAiRecipePicks: (next: Record<string, string>) => void
  /** 生成新配方 id（装配层给；组件不造 id） */
  newRecipeId: () => string
  /** 设备侧的问模型确认档（不进库） */
  aiAuthMode: () => AiAuthMode
  saveAiAuthMode: (next: AiAuthMode) => void
}

/** 失败码 → 一句人话 */
function reasonText(reason: string | undefined): string {
  switch (reason) {
    case 'auth':
      return t('ui.ai.errAuth')
    case 'no-key':
      return t('ui.ai.noKey')
    case 'bad-model':
      return t('ui.ai.errBadModel')
    case 'rate-limited':
      return t('ui.ai.errRateLimited')
    case 'network':
      return t('ui.ai.errNetwork')
    case 'timeout':
      return t('ui.ai.errTimeout')
    case 'bad-response':
      return t('ui.ai.errBadResponse')
    case 'no-config':
      return t('ui.ai.noConfig')
    default:
      return t('ui.ai.errIncomplete')
  }
}

export class AiConfigPanel {
  readonly root: HTMLElement
  private readonly deps: AiConfigDeps
  /** 每条配置的密钥「有没有」（异步问出来的；没问到按没有画） */
  private readonly hasSecret = new Map<string, boolean>()
  /** 当前展开的配方卡（一次只开一台，避免两处同时编辑） */
  private openRecipeId: string | null = null
  private disposed = false

  constructor(deps: AiConfigDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'ai-config'
  }

  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
  }

  /** 密钥状态是异步的：先画一帧，问到再重画 */
  async refresh(): Promise<void> {
    const cfgIds = this.deps.ai().configs.map((c) => c.id)
    await Promise.all(
      cfgIds.map(async (id) => {
        const has = await this.deps.hasSecret(id).catch(() => false)
        this.hasSecret.set(id, has)
      }),
    )
    if (!this.disposed) this.render()
  }

  dispose(): void {
    this.disposed = true
    this.root.replaceChildren()
  }

  render(): void {
    if (this.deps.available && !this.deps.available()) {
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.ai.noBridge')
      this.root.replaceChildren(hint)
      return
    }
    const ai = this.deps.ai()
    const parts: HTMLElement[] = [this.sectionConfigs(ai)]
    if (ai.configs.length > 0) parts.push(this.sectionScenes(ai))
    parts.push(this.sectionRecipes())
    this.root.replaceChildren(...parts)
    // 密钥状态可能是第一次进这一页才要知道的
    void this.refreshIfNeeded()
  }

  private refreshIfNeeded(): void {
    const missing = this.deps.ai().configs.filter((c) => !this.hasSecret.has(c.id))
    if (missing.length > 0) void this.refresh()
  }

  /* ---------------------------------------------------------- 配置列表 */

  private sectionConfigs(ai: AiPrefs): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-configs'

    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.section')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.sectionHint')
    sec.append(title, hint)

    if (ai.configs.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'settings-hint'
      empty.dataset.aiEmpty = ''
      empty.textContent = t('ui.ai.empty')
      sec.append(empty)
    }

    for (const cfg of ai.configs) sec.append(this.configCard(cfg))

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ui-btn sync-primary'
    add.dataset.aiAdd = ''
    add.textContent = t('ui.ai.add')
    add.addEventListener('click', () => {
      const next = this.deps.ai()
      this.deps.saveAi({ ...next, configs: [...next.configs, emptyAiConfig(this.deps.newId())] })
      this.render()
    })
    sec.append(add)
    return sec
  }

  private configCard(cfg: AiConfig): HTMLElement {
    const card = document.createElement('div')
    card.className = 'ai-card'
    card.dataset.aiConfig = cfg.id

    const inputs = new Map<AiField, HTMLInputElement | HTMLSelectElement>()
    const rows = new Map<AiField, HTMLElement>()
    const issues = document.createElement('p')
    issues.className = 'sync-hint sync-hint--warn'
    issues.hidden = true

    /** 整份写回这一条（其余配置原样） */
    const persist = (): boolean => {
      /**
       * 现读这一条的模型表（不用渲染时的快照）：同一张卡上「拉取模型」与改名可能先后发生，
       * 用快照会把刚拉到的模型表写回成旧的那份。
       */
      const current = this.deps.ai().configs.find((c) => c.id === cfg.id) ?? cfg
      const patch: AiConfig = {
        id: cfg.id,
        name: inputs.get('name')!.value.trim(),
        baseUrl: normalizeBaseUrl(inputs.get('baseUrl')!.value),
        models: current.models,
        defaultModel: inputs.get('defaultModel')!.value.trim(),
      }
      /**
       * 校验拿 `this.deps.ai().configs`（现读）：同一张卡上两条配置可能刚被改名，
       * 用渲染时的快照会把「重名」判在已经不存在的旧名字上。
       */
      const found = validateAiConfig(patch, this.deps.ai().configs)
      for (const row of rows.values()) row.classList.remove('sync-row--bad')
      if (found.length > 0) {
        for (const i of found) if (i.field) rows.get(i.field)?.classList.add('sync-row--bad')
        issues.hidden = false
        issues.textContent = found.map((i) => t(i.message)).join('；')
        return false
      }
      issues.hidden = true
      const next = this.deps.ai()
      this.deps.saveAi({ ...next, configs: next.configs.map((c) => (c.id === cfg.id ? patch : c)) })
      return true
    }

    /**
     * **校验不过时按钮也要说话**。
     *
     * 只把那一行标红是不够的：红边框在四行里很容易被忽略，用户读到的是「点了没反应」。
     * 按钮类动作（拉取模型／测试）在返回前给一句汇总，行内红框仍然保留（指出是哪一格）。
     */
    const persistOrExplain = (): boolean => {
      if (persist()) return true
      const text = issues.textContent ?? ''
      this.deps.toast?.(text !== '' ? text : t('ui.ai.errIncomplete'), 'warn')
      return false
    }

    const field = (
      key: AiField,
      label: string,
      value: string,
      opts?: { placeholder?: string; password?: boolean },
    ): HTMLInputElement => {
      const row = document.createElement('div')
      row.className = 'sync-row'
      row.dataset.aiFieldRow = key
      const lab = document.createElement('label')
      lab.className = 'sync-label'
      lab.textContent = label
      const inp = document.createElement('input')
      inp.className = 'ui-field'
      inp.type = opts?.password === true ? 'password' : 'text'
      inp.value = value
      inp.dataset.aiField = key
      if (opts?.placeholder) inp.placeholder = opts.placeholder
      inp.addEventListener('blur', () => {
        persist()
      })
      row.append(lab, inp)
      rows.set(key, row)
      inputs.set(key, inp)
      card.append(row)
      return inp
    }

    field('name', t('ui.ai.name'), cfg.name, { placeholder: t('ui.ai.namePlaceholder') })
    field('baseUrl', t('ui.ai.baseUrl'), cfg.baseUrl, { placeholder: t('ui.ai.baseUrlPlaceholder') })
    /**
     * 密钥格：**永不回显**。有值就留占位，输入框永远空着（屏幕上没有明文这个泄漏面）。
     * 留空 ＝ 不改；换密钥就重新输入一次。
     *
     * 它不走 `field()`：密钥不是 `AiConfig` 的一格（不进偏好、不进导出），
     * 所以没有 `AiField` 这个键——单独一行、单独一条写路径，保存时也不参与整份校验。
     */
    const keyRow = document.createElement('div')
    keyRow.className = 'sync-row'
    keyRow.dataset.aiFieldRow = 'apiKey'
    const keyLabel = document.createElement('label')
    keyLabel.className = 'sync-label'
    keyLabel.textContent = t('ui.ai.apiKey')
    const keyInput = document.createElement('input')
    keyInput.className = 'ui-field'
    keyInput.type = 'password'
    keyInput.value = ''
    keyInput.dataset.aiSecret = ''
    keyInput.placeholder = this.hasSecret.get(cfg.id) === true ? '••••••••' : t('ui.ai.apiKeyPlaceholder')
    keyInput.addEventListener('blur', () => {
      const v = keyInput.value
      if (v === '') return
      void this.deps.setSecret(cfg.id, v).then((r) => {
        if (!r.ok) {
          this.deps.toast?.(t('ui.ai.saveFailed'), 'warn')
          return
        }
        this.hasSecret.set(cfg.id, true)
        keyInput.value = ''
        keyInput.placeholder = '••••••••'
      })
    })
    keyRow.append(keyLabel, keyInput)
    card.append(keyRow)
    /**
     * **默认模型**：有列表就用下拉，没有就手填。
     *
     * 两个都要，不是二选一：`/models` 是便利（省得记名字），但有的端点不提供它，
     * 或者列表里没有你要的那个（自建别名、刚上线的模型）——那时手填是唯一的路。
     * 所以「拉取模型」的产出不是「一个值」，是**把这一格换成下拉**。
     */
    const modelRow = document.createElement('div')
    modelRow.className = 'sync-row'
    modelRow.dataset.aiFieldRow = 'defaultModel'
    const modelLabel = document.createElement('label')
    modelLabel.className = 'sync-label'
    modelLabel.textContent = t('ui.ai.defaultModel')
    const models = this.deps.ai().configs.find((c) => c.id === cfg.id)?.models ?? cfg.models
    let modelInput: HTMLInputElement | HTMLSelectElement
    if (models.length > 0) {
      const sel = pickOne({
        options: [
          ...models.map((m) => ({ value: m, label: m })),
          // 当前值是手填的、不在列表里 ⇒ 留着它（不静默把用户的输入换成第一个）
          ...(cfg.defaultModel !== '' && !models.includes(cfg.defaultModel)
            ? [{ value: cfg.defaultModel, label: cfg.defaultModel }]
            : []),
        ],
        value: cfg.defaultModel !== '' ? cfg.defaultModel : (models[0] ?? ''),
        className: 'ui-field',
        ariaLabel: t('ui.ai.defaultModel'),
        onChange: (v) => {
          const next = this.deps.ai()
          this.deps.saveAi({
            ...next,
            configs: next.configs.map((c) => (c.id === cfg.id ? { ...c, defaultModel: v } : c)),
          })
        },
      })
      sel.dataset.aiField = 'defaultModel'
      modelInput = sel
    } else {
      const inp = document.createElement('input')
      inp.className = 'ui-field'
      inp.type = 'text'
      inp.value = cfg.defaultModel
      inp.placeholder = t('ui.ai.defaultModelPlaceholder')
      inp.dataset.aiField = 'defaultModel'
      inp.addEventListener('blur', () => {
        persist()
      })
      modelInput = inp
    }
    rows.set('defaultModel', modelRow)
    inputs.set('defaultModel', modelInput)
    modelRow.append(modelLabel, modelInput)
    card.append(modelRow)

    card.append(issues)

    const actions = document.createElement('div')
    actions.className = 'sync-actions-row'

    const fetchBtn = document.createElement('button')
    fetchBtn.type = 'button'
    fetchBtn.className = 'ui-btn'
    fetchBtn.dataset.aiFetch = ''
    fetchBtn.textContent = t('ui.ai.fetchModels')
    fetchBtn.addEventListener('click', () => {
      if (!persistOrExplain()) return
      fetchBtn.disabled = true
      fetchBtn.textContent = t('ui.ai.fetching')
      const now = this.deps.ai().configs.find((c) => c.id === cfg.id) ?? cfg
      void this.deps.probe({ id: cfg.id, baseUrl: now.baseUrl, model: now.defaultModel }).then((r) => {
        fetchBtn.disabled = false
        fetchBtn.textContent = t('ui.ai.fetchModels')
        if (!r.ok) {
          this.deps.toast?.(t('ui.ai.fetchFail', { reason: reasonText(r.reason) }), 'warn')
          return
        }
        const models = r.models ?? []
        if (models.length === 0) {
          /**
           * **端点不提供 `/models`**（不少本地推理服务如此）。这不是失败：探针已经通了，
           * 只是没有清单可列。这时该说的是「手填模型名」，而不是报一个「拉不到」让用户
           * 以为配置错了——那会把一条正常的端点判成坏的。
           */
          this.deps.toast?.(t('ui.ai.fetchNoList'), 'info')
          return
        }
        const next = this.deps.ai()
        this.deps.saveAi({
          ...next,
          configs: next.configs.map((c) =>
            c.id === cfg.id
              ? { ...c, models, defaultModel: c.defaultModel !== '' && models.includes(c.defaultModel) ? c.defaultModel : models[0]! }
              : c,
          ),
        })
        this.deps.toast?.(t('ui.ai.fetchOk', { n: String(models.length) }), 'ok')
        // 面板可能在请求期间被切页拆掉：那时不重画（`render` 会往游离树里画）
        if (!this.disposed) this.render()
      })
    })

    const testBtn = document.createElement('button')
    testBtn.type = 'button'
    testBtn.className = 'ui-btn'
    testBtn.dataset.aiTest = ''
    testBtn.textContent = t('ui.ai.test')
    testBtn.addEventListener('click', () => {
      if (!persistOrExplain()) return
      testBtn.disabled = true
      testBtn.textContent = t('ui.ai.testing')
      const now = this.deps.ai().configs.find((c) => c.id === cfg.id) ?? cfg
      void this.deps.probe({ id: cfg.id, baseUrl: now.baseUrl, model: now.defaultModel }).then((r) => {
        testBtn.disabled = false
        testBtn.textContent = t('ui.ai.test')
        this.deps.toast?.(r.ok ? t('ui.ai.testOk') : t('ui.ai.testFail', { reason: reasonText(r.reason) }), r.ok ? 'ok' : 'warn')
      })
    })

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'ui-btn'
    remove.dataset.aiRemove = ''
    remove.textContent = t('ui.ai.remove')
    remove.addEventListener('click', () => {
      const doRemove = (): void => {
        void this.deps.setSecret(cfg.id, '').catch(() => undefined)
        const next = this.deps.ai()
        const scenes: Record<string, AiScenePick> = {}
        for (const [scene, pick] of Object.entries(next.scenes)) {
          if (pick.configId !== cfg.id) scenes[scene] = pick
        }
        this.deps.saveAi({ ...next, configs: next.configs.filter((c) => c.id !== cfg.id), scenes })
        this.hasSecret.delete(cfg.id)
        this.render()
      }
      if (this.deps.confirm) {
        this.deps.confirm({
          title: t('ui.ai.removeConfirm', { name: aiConfigLabel(cfg) }),
          body: t('ui.ai.removeConfirmBody'),
          confirmLabel: t('ui.ai.remove'),
          danger: true,
          onConfirm: doRemove,
        })
      } else doRemove()
    })

    actions.append(fetchBtn, testBtn, remove)
    card.append(actions)
    return card
  }

  /* ---------------------------------------------------------- 场景 */

  private sectionScenes(ai: AiPrefs): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-scenes'
    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.scenes')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.scenesHint')
    sec.append(title, hint)

    for (const decl of AI_SCENE_DECLS) {
      const row = document.createElement('div')
      row.className = 'sync-row ai-scene-row'
      row.dataset.aiScene = decl.scene
      const lab = document.createElement('label')
      lab.className = 'sync-label'
      lab.textContent = t(decl.label)
      lab.title = t(decl.hint)
      const pick = ai.scenes[decl.scene]
      /**
       * 选项是「配置 × 模型」的两级，但压成一级：用户读到的是「哪条配置的哪个模型」，
       * 不是两个下拉再拼一次。值的形状 `configId|model`，解析在保存时拆开。
       */
      const options: { value: string; label: string }[] = [{ value: '', label: t('ui.ai.scene.useDefault') }]
      for (const cfg of ai.configs) {
        const label = aiConfigLabel(cfg)
        for (const model of cfg.models.length > 0 ? cfg.models : cfg.defaultModel !== '' ? [cfg.defaultModel] : []) {
          options.push({ value: `${cfg.id}|${model}`, label: `${label} · ${model}` })
        }
      }
      const current = pick ? `${pick.configId}|${pick.model ?? ''}` : ''
      const sel = pickOne({
        options,
        value: options.some((o) => o.value === current) ? current : '',
        className: 'ui-field',
        ariaLabel: t(decl.label),
        onChange: (v) => {
          const next = this.deps.ai()
          const scenes = { ...next.scenes }
          if (v === '') delete scenes[decl.scene]
          else {
            const [configId, model] = v.split('|')
            if (configId) scenes[decl.scene] = { configId, ...(model ? { model } : {}) }
          }
          this.deps.saveAi({ ...next, scenes })
          this.render()
        },
      })
      row.append(lab, sel)
      sec.append(row)
    }
    return sec
  }

  /* ---------------------------------------------------------- 配方 */

  private sectionRecipes(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-recipes'

    const title = document.createElement('h2')
    title.className = 'settings-sec-title'
    title.textContent = t('ui.ai.recipes')
    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.recipesHint')
    sec.append(title, hint, this.recipeAuthRow())

    const picks = this.deps.aiRecipePicks()
    const recipes = allAiRecipes(this.deps.aiRecipes())
    if (recipes.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'ai-recipe-empty'
      empty.textContent = t('ui.ai.recipeEmpty')
      sec.append(empty)
      return sec
    }
    for (const recipe of recipes) sec.append(this.recipeCard(recipe, picks))
    return sec
  }

  private recipeAuthRow(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.dataset.aiRecipeAuth = ''

    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('label')
    lab.className = 'sync-label'
    lab.textContent = t('ui.ai.authMode')
    const sel = pickOne({
      options: [
        { value: 'ask', label: t('ui.ai.authMode.ask') },
        { value: 'off', label: t('ui.ai.authMode.off') },
      ],
      value: this.deps.aiAuthMode() === 'off' ? 'off' : 'ask',
      className: 'ui-field',
      ariaLabel: t('ui.ai.authMode'),
      onChange: (v) => this.deps.saveAiAuthMode(v === 'off' ? 'off' : 'ask'),
    })
    sel.dataset.aiRecipeAuthMode = ''

    const hint = document.createElement('p')
    hint.className = 'settings-hint'
    hint.textContent = t('ui.ai.authModeHint')
    row.append(lab, sel)
    wrap.append(row, hint)
    return wrap
  }

  private recipeCard(recipe: AiRecipe, picks: Record<string, string>): HTMLElement {
    const card = document.createElement('div')
    card.className = 'ai-recipe-card'
    card.dataset.aiRecipe = recipe.id

    const builtin = recipe.id.startsWith('builtin/')
    const isDefault = picks[recipe.scene] === recipe.id

    const head = document.createElement('div')
    head.className = 'ai-recipe-card-head'
    const title = document.createElement('div')
    title.className = 'ai-recipe-title'
    title.textContent = builtin ? t(recipe.scene === 'icon' ? 'ui.ai.scene.icon' : 'ui.ai.scene.organize') : recipe.name
    const badges = document.createElement('div')
    badges.className = 'ai-recipe-badges'
    const owner = document.createElement('span')
    owner.className = 'ai-recipe-badge'
    owner.textContent = t(builtin ? 'ui.ai.recipeBuiltin' : 'ui.ai.recipeMine')
    badges.append(owner)
    if (isDefault) {
      const badge = document.createElement('span')
      badge.className = 'ai-recipe-badge'
      badge.dataset.aiRecipeDefault = ''
      badge.textContent = t('ui.ai.recipeDefault')
      badges.append(badge)
    }
    head.append(title, badges)

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions'
    if (builtin) {
      actions.append(this.recipeAction(t('ui.ai.recipeCopy'), 'copy', () => this.copyRecipe(recipe)))
    } else {
      const edit = this.recipeAction(t('ui.ai.recipeEdit'), 'edit', () => {
        this.setRecipeEditorOpen(card, this.openRecipeId !== recipe.id)
      })
      edit.setAttribute('aria-expanded', this.openRecipeId === recipe.id ? 'true' : 'false')
      edit.setAttribute('aria-controls', `ai-recipe-editor-${recipe.id}`)
      actions.append(
        edit,
        this.recipeAction(t('ui.ai.recipeCopy'), 'copy', () => this.copyRecipe(recipe)),
      )
      if (!isDefault) {
        actions.append(
          this.recipeAction(t('ui.ai.recipeSetDefault'), 'default', () => {
            this.deps.saveAiRecipePicks({ ...this.deps.aiRecipePicks(), [recipe.scene]: recipe.id })
            this.render()
          }),
        )
      }
      actions.append(this.recipeAction(t('ui.ai.recipeDelete'), 'delete', () => this.deleteRecipe(recipe)))
    }

    card.append(head, actions)
    if (!builtin) card.append(this.recipeEditor(recipe))
    return card
  }

  private recipeAction(label: string, act: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn'
    btn.dataset.aiRecipeAction = act
    btn.textContent = label
    btn.addEventListener('click', onClick)
    return btn
  }

  private copyRecipe(recipe: AiRecipe): void {
    const id = this.deps.newRecipeId()
    const label = recipe.id.startsWith('builtin/')
      ? t(recipe.scene === 'icon' ? 'ui.ai.scene.icon' : 'ui.ai.scene.organize')
      : recipe.name
    const next: AiRecipe = {
      ...recipe,
      id,
      name: label,
      context: { ...recipe.context, properties: [...recipe.context.properties] },
      budget: { ...recipe.budget },
    }
    this.deps.saveAiRecipes([...this.deps.aiRecipes(), next])
    this.openRecipeId = id
    this.render()
  }

  private deleteRecipe(recipe: AiRecipe): void {
    const doDelete = (): void => {
      this.deps.saveAiRecipes(this.deps.aiRecipes().filter((r) => r.id !== recipe.id))
      const picks = { ...this.deps.aiRecipePicks() }
      if (picks[recipe.scene] === recipe.id) {
        delete picks[recipe.scene]
        this.deps.saveAiRecipePicks(picks)
      }
      if (this.openRecipeId === recipe.id) this.openRecipeId = null
      this.render()
    }
    if (this.deps.confirm) {
      this.deps.confirm({
        title: t('ui.ai.recipeDelete'),
        body: t('ui.ai.recipeDeleteConfirm'),
        confirmLabel: t('ui.ai.recipeDelete'),
        danger: true,
        onConfirm: doDelete,
      })
    } else doDelete()
  }

  private setRecipeEditorOpen(card: HTMLElement, open: boolean): void {
    const editor = card.querySelector<HTMLElement>('.ai-recipe-editor')
    if (!editor) return
    if (open) {
      for (const other of this.root.querySelectorAll<HTMLElement>('.ai-recipe-editor[data-open]')) {
        if (other === editor) continue
        delete other.dataset.open
        other
          .closest<HTMLElement>('.ai-recipe-card')
          ?.querySelector<HTMLElement>('[data-ai-recipe-action="edit"]')
          ?.setAttribute('aria-expanded', 'false')
      }
      editor.dataset.open = ''
      this.openRecipeId = editor.dataset.aiRecipeEditor ?? null
    } else {
      delete editor.dataset.open
      if (this.openRecipeId === editor.dataset.aiRecipeEditor) this.openRecipeId = null
    }
    card
      .querySelector<HTMLElement>('[data-ai-recipe-action="edit"]')
      ?.setAttribute('aria-expanded', open ? 'true' : 'false')
  }

  private recipeField(label: string, control: HTMLElement, key: string): HTMLElement {
    const row = document.createElement('label')
    row.className = 'ai-recipe-field'
    row.dataset.aiRecipeField = key
    const span = document.createElement('span')
    span.className = 'sync-label'
    span.textContent = label
    row.append(span, control)
    return row
  }

  private recipeEditor(recipe: AiRecipe): HTMLElement {
    const editor = document.createElement('div')
    editor.className = 'ai-recipe-editor'
    editor.id = `ai-recipe-editor-${recipe.id}`
    editor.dataset.aiRecipeEditor = recipe.id
    if (this.openRecipeId === recipe.id) editor.dataset.open = ''

    const inner = document.createElement('div')
    inner.className = 'ai-recipe-editor-inner'
    editor.append(inner)

    const name = document.createElement('input')
    name.className = 'ui-field'
    name.type = 'text'
    name.value = recipe.name
    name.dataset.aiRecipeField = 'name'

    const system = document.createElement('textarea')
    system.className = 'ui-field'
    system.rows = 4
    system.value = recipe.system
    system.dataset.aiRecipeField = 'system'

    const user = document.createElement('textarea')
    user.className = 'ui-field'
    user.rows = 4
    user.value = recipe.user
    user.dataset.aiRecipeField = 'user'

    inner.append(
      this.recipeField(t('ui.ai.recipeName'), name, 'name'),
      this.recipeField(t('ui.ai.recipeSystem'), system, 'system'),
      this.recipeField(t('ui.ai.recipeUser'), user, 'user'),
    )

    const ctxHead = document.createElement('div')
    ctxHead.className = 'ai-recipe-field'
    const ctxLabel = document.createElement('span')
    ctxLabel.className = 'sync-label'
    ctxLabel.textContent = t('ui.ai.recipeContext')
    ctxHead.append(ctxLabel)
    inner.append(ctxHead)

    const checks: Record<RecipeContextKey, HTMLInputElement> = {
      blocks: document.createElement('input'),
      children: document.createElement('input'),
      tags: document.createElement('input'),
      candidates: document.createElement('input'),
    }
    for (const f of RECIPE_CONTEXT_FIELDS) {
      const check = checks[f.key]
      check.type = 'checkbox'
      check.checked = recipe.context[f.key] === true
      check.dataset.aiRecipeContext = f.key
      const row = document.createElement('label')
      row.className = 'ai-recipe-field'
      row.dataset.aiRecipeField = f.key
      const span = document.createElement('span')
      span.className = 'sync-label'
      span.textContent = t(f.label)
      row.append(check, span)
      inner.append(row)
    }

    const props = document.createElement('input')
    props.className = 'ui-field'
    props.type = 'text'
    props.value = recipe.context.properties.join(', ')
    props.dataset.aiRecipeField = 'properties'
    inner.append(this.recipeField(t('ui.ai.recipeProperties'), props, 'properties'))

    const budgetHead = document.createElement('div')
    budgetHead.className = 'ai-recipe-field'
    const budgetLabel = document.createElement('span')
    budgetLabel.className = 'sync-label'
    budgetLabel.textContent = t('ui.ai.recipeBudget')
    budgetHead.append(budgetLabel)
    inner.append(budgetHead)

    const nums: Record<RecipeBudgetKey, HTMLInputElement> = {
      maxBlocks: document.createElement('input'),
      maxChildren: document.createElement('input'),
      maxChars: document.createElement('input'),
    }
    for (const f of RECIPE_BUDGET_FIELDS) {
      const num = nums[f.key]
      num.className = 'ui-field'
      num.type = 'number'
      num.min = '0'
      num.value = String(recipe.budget[f.key])
      num.dataset.aiRecipeBudget = f.key
      inner.append(this.recipeField(t(f.label), num, f.key))
    }

    const previewHead = document.createElement('div')
    previewHead.className = 'ai-recipe-field'
    const previewLabel = document.createElement('span')
    previewLabel.className = 'sync-label'
    previewLabel.textContent = t('ui.ai.recipePreview')
    previewHead.append(previewLabel)
    const preview = document.createElement('pre')
    preview.className = 'ai-recipe-preview'
    preview.dataset.aiRecipePreview = ''
    inner.append(previewHead, preview)

    const readRecipe = (): AiRecipe => ({
      ...recipe,
      name: name.value.trim(),
      system: system.value,
      user: user.value,
      context: {
        blocks: checks.blocks.checked,
        children: checks.children.checked,
        tags: checks.tags.checked,
        candidates: checks.candidates.checked,
        properties: props.value
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s !== ''),
      },
      budget: {
        maxBlocks: Number(nums.maxBlocks.value),
        maxChildren: Number(nums.maxChildren.value),
        maxChars: Number(nums.maxChars.value),
      },
    })

    const refreshPreview = (): void => {
      try {
        const rendered = renderAiRecipePrompt(readRecipe(), { blocks: [] })
        preview.textContent = `${rendered.system}\n\n${rendered.user}`
      } catch {
        preview.textContent = ''
      }
    }
    inner.addEventListener('input', refreshPreview)
    inner.addEventListener('change', refreshPreview)
    refreshPreview()

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions'
    const save = this.recipeAction(t('ui.ai.recipeSave'), 'save', () => {
      const candidate = readRecipe()
      const issues = validateAiRecipe(candidate)
      if (issues.length > 0) {
        this.deps.toast?.(t('ui.ai.recipeInvalid', { issues: issues.join(', ') }), 'warn')
        return
      }
      try {
        renderAiRecipePrompt(candidate, { blocks: [] })
      } catch (err) {
        this.deps.toast?.(
          t('ui.ai.recipeInvalid', { issues: err instanceof Error ? err.message : String(err) }),
          'warn',
        )
        return
      }
      this.deps.saveAiRecipes([...this.deps.aiRecipes().filter((r) => r.id !== candidate.id), candidate])
      this.openRecipeId = candidate.id
      this.render()
    })
    const cancel = this.recipeAction(t('ui.ai.recipeCancel'), 'cancel', () => {
      const card = editor.closest<HTMLElement>('.ai-recipe-card')
      if (card) this.setRecipeEditorOpen(card, false)
    })
    actions.append(save, cancel)
    inner.append(actions)

    return editor
  }
}
