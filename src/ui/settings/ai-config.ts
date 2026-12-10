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
import { aiConfigLabel, emptyAiConfig, normalizeBaseUrl, validateAiConfig, type AiConfig, type AiField, type AiModelPick, type AiPrefs } from '../../core/ai/config.ts'
import { aiRecipeLabel, allAiRecipes, builtinAiRecipes, enabledAiRecipes, renderAiRecipePrompt, unknownRawVariables, validateAiRecipe, type AiRecipe, type AiRecipeValues } from '../../core/ai/recipe.ts'
import { t, type MsgId } from '../../core/infra/msg.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, setDirPickLabel, type OpenDirMenu } from '../chrome/dir-pick.ts'
import { PROPOSABLE_COMMANDS } from '../../core/commands/capabilities.ts'
import { DECL_BY_NAME } from '../../core/commands/decls.ts'

import { renderIcon, type IconName } from '../../view/icons.ts'
import type { Row } from '../overlay/layers.ts'

type AiAuthMode = 'ask' | 'off'
type RecipeContextKey = 'blocks' | 'children' | 'candidates'
type RecipeBudgetKey = 'maxBlocks' | 'maxChildren' | 'maxChars'

const RECIPE_CONTEXT_FIELDS: readonly { key: RecipeContextKey; label: MsgId }[] = [
  { key: 'blocks', label: 'ui.ai.recipeContext.blocks' },
  { key: 'children', label: 'ui.ai.recipeContext.children' },
  { key: 'candidates', label: 'ui.ai.recipeContext.candidates' },
]

const RECIPE_BUDGET_FIELDS: readonly { key: RecipeBudgetKey; label: MsgId }[] = [
  { key: 'maxBlocks', label: 'ui.ai.recipeBudget.maxBlocks' },
  { key: 'maxChildren', label: 'ui.ai.recipeBudget.maxChildren' },
  { key: 'maxChars', label: 'ui.ai.recipeBudget.maxChars' },
]

/**
 * 折叠态是**这一次会话的界面状态**，不落库也不落设备态。
 *
 * 但它要跟着「离开再回来」走：设置面每次露面都重建一棵（装配层每次 render 新建
 * `SettingsFace`），放进面板实例里会让「折好 → 切走 → 回来」又全部展开。
 * 新建的配置不在表里 ⇒ 默认展开（先填字段的那条路不能多一次点击）。
 */
const collapsedConfigIds = new Set<string>()

function infoTip(id: MsgId): HTMLElement {
  const el = document.createElement('span')
  el.className = 'ai-info'
  el.dataset.tip = t(id)
  el.setAttribute('aria-label', t(id))
  el.tabIndex = 0
  renderIcon(el, 'lucide:info', 'info', 'sm')
  return el
}

function sectionHead(titleId: MsgId, tipId: MsgId, extra?: HTMLElement): HTMLElement {
  const head = document.createElement('div')
  head.className = 'ai-sec-head'
  const title = document.createElement('h2')
  title.className = 'settings-sec-title'
  title.textContent = t(titleId)
  head.append(title, infoTip(tipId))
  if (extra) head.append(extra)
  return head
}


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
  /** 右键菜单里展示哪些 AI 配方（库态，配方卡头开关写）；缺省＝全部内置 */
  aiMenuRecipes: () => readonly string[] | undefined
  saveAiMenuRecipes: (ids: readonly string[]) => void
  /** 常开多选菜单：勾选即回写，菜单不关（与自动化步骤菜单同一条原语） */
  openMenu: (rows: Row[], onPick: (row: Row) => void, title: string, keepOpen?: boolean) => { setRows(rows: Row[]): void }
  /** 模型目录（拉取结果／手填清单，随账号增长）：可搜索目录菜单 */
  openDirMenu: OpenDirMenu
  /** 字段定义（配方「读哪些属性」的多选候选） */
  propertyDefs?: () => readonly { id: string; label: string }[]
  /** 图标选择器（配方自己的脸；与块脸/选项图标同一份目录） */
  pickIcon?: (anchor: DOMRect, current: string, onPick: (icon: string) => void, trigger?: HTMLElement) => void
  /** 这台机器的默认模型；缺省＝第一条配置 */
  defaultModel: () => AiModelPick | undefined
  saveDefaultModel: (pick: AiModelPick | undefined) => void
  /** 配方级模型覆盖（设备态，按库态配方 id 索引） */
  recipeModel: (recipeId: string) => AiModelPick | undefined
  saveRecipeModel: (recipeId: string, pick: AiModelPick | undefined) => void
  /** 生成新配方 id（装配层给；组件不造 id） */
  newRecipeId: () => string
  /** 设备侧的问模型确认档（不进库） */
  aiAuthMode: () => AiAuthMode
  saveAiAuthMode: (next: AiAuthMode) => void
}

/** 显示名：起过名用名字、否则退到端点；两者都空（刚建、还没填）也要有字 */
function configTitle(cfg: AiConfig): string {
  const label = aiConfigLabel(cfg)
  return label !== '' ? label : t('ui.ai.configUntitled')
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
  /** Newly created recipe id whose editor should open after render. */
  private newRecipeId: string | null = null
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
    const parts: HTMLElement[] = [this.sectionConfigs(ai), this.sectionModel(ai), this.sectionRecipes()]
    this.root.replaceChildren(...parts)
    this.afterRender()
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

    sec.append(sectionHead('ui.ai.section', 'ui.ai.sectionHint'))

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

    const collapsed = collapsedConfigIds.has(cfg.id)
    if (collapsed) card.dataset.collapsed = ''

    const head = document.createElement('div')
    head.className = 'ai-config-head'
    const face = document.createElement('span')
    face.className = 'ai-config-face'
    renderIcon(face, 'lucide:cog', 'cog', 'sm')
    const name = document.createElement('span')
    name.className = 'settings-name ui-ellipsis ui-ellipsis-grow'
    name.textContent = configTitle(cfg)
    const status = document.createElement('span')
    status.className = 'ai-config-status'
    status.dataset.key = this.hasSecret.get(cfg.id) === true ? 'set' : 'missing'
    status.dataset.tip = t(status.dataset.key === 'set' ? 'ui.ai.configKeySet' : 'ui.ai.configKeyMissing')
    status.setAttribute('aria-label', status.dataset.tip)
    renderIcon(status, 'lucide:key-round', 'key-round', 'sm')
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ui-btn ai-config-toggle'
    toggle.dataset.aiConfigToggle = ''
    toggle.dataset.tip = t(collapsed ? 'ui.ai.configExpand' : 'ui.ai.configCollapse')
    toggle.setAttribute('aria-label', toggle.dataset.tip)
    toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
    renderIcon(toggle, collapsed ? 'lucide:chevron-right' : 'lucide:chevron-down', 'chevron-right', 'sm')
    toggle.addEventListener('click', () => {
      if (collapsedConfigIds.has(cfg.id)) collapsedConfigIds.delete(cfg.id)
      else collapsedConfigIds.add(cfg.id)
      this.render()
    })
    head.append(face, name, status, toggle)
    card.append(head)

    const body = document.createElement('div')
    const bodyInner = document.createElement('div')
    bodyInner.className = 'ai-config-body-inner'
    body.append(bodyInner)
    body.className = 'ai-config-body'
    card.append(body)

    const inputs = new Map<AiField, HTMLInputElement | HTMLButtonElement>()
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
      lab.className = 'settings-label'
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
      bodyInner.append(row)
      return inp
    }

    const nameInput = field('name', t('ui.ai.name'), cfg.name, { placeholder: t('ui.ai.namePlaceholder') })
    nameInput.addEventListener('input', () => { name.textContent = configTitle({ ...cfg, name: nameInput.value }) })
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
    keyLabel.className = 'settings-label'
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
    bodyInner.append(keyRow)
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
    modelLabel.className = 'settings-label'
    modelLabel.textContent = t('ui.ai.defaultModel')
    const models = this.deps.ai().configs.find((c) => c.id === cfg.id)?.models ?? cfg.models
    let modelInput: HTMLInputElement | HTMLButtonElement
    if (models.length > 0) {
      const effective = cfg.defaultModel !== '' ? cfg.defaultModel : (models[0] ?? '')
      const saveModel = (v: string): void => {
        const next = this.deps.ai()
        this.deps.saveAi({
          ...next,
          configs: next.configs.map((c) => (c.id === cfg.id ? { ...c, defaultModel: v } : c)),
        })
      }
      const btn = dirPickButton({
        className: 'ui-field',
        ariaLabel: t('ui.ai.defaultModel'),
        label: effective,
        chevron: true,
        onOpen: (trigger) => {
          this.deps.openDirMenu({
            trigger,
            title: t('ui.ai.defaultModel'),
            current: effective,
            options: [
              ...models.map((m) => ({ id: m, label: m })),
              // 当前值是手填的、不在列表里 ⇒ 留着它（不静默把用户的输入换成第一个）
              ...(cfg.defaultModel !== '' && !models.includes(cfg.defaultModel)
                ? [{ id: cfg.defaultModel, label: cfg.defaultModel }]
                : []),
            ],
            onPick: (v) => {
              saveModel(v)
              // persist() 按 inputs 表的 .value 整份写回：按钮的值必须跟手势同步，
              // 否则下一次 persist 会把旧默认模型写回去
              btn.value = v
              setDirPickLabel(btn, v)
            },
          })
        },
      })
      btn.value = effective
      btn.dataset.aiField = 'defaultModel'
      modelInput = btn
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
    bodyInner.append(modelRow)

    bodyInner.append(issues)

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
        const recipeModels = Object.fromEntries(
          Object.entries(next.recipeModels ?? {}).filter(([, p]) => p.configId !== cfg.id),
        )
        this.deps.saveAi({
          configs: next.configs.filter((c) => c.id !== cfg.id),
          ...(next.defaultModel && next.defaultModel.configId !== cfg.id ? { defaultModel: next.defaultModel } : {}),
          ...(Object.keys(recipeModels).length > 0 ? { recipeModels } : {}),
          authMode: next.authMode,
        })
        this.hasSecret.delete(cfg.id)
        collapsedConfigIds.delete(cfg.id)
        this.render()
      }
      if (this.deps.confirm) {
        this.deps.confirm({
          title: t('ui.ai.removeConfirm', { name: configTitle(cfg) }),
          body: t('ui.ai.removeConfirmBody'),
          confirmLabel: t('ui.ai.remove'),
          danger: true,
          onConfirm: doRemove,
        })
      } else doRemove()
    })

    actions.append(fetchBtn, testBtn, remove)
    bodyInner.append(actions)
    return card
  }

  /* ---------------------------------------------------------- 模型 */

  /** 「配置 × 模型」压成一级选项：读到的是「哪条配置的哪个模型」 */
  private modelOptions(ai: AiPrefs, autoLabel: string): { value: string; label: string }[] {
    const options: { value: string; label: string }[] = [{ value: '', label: autoLabel }]
    for (const cfg of ai.configs) {
      const label = configTitle(cfg)
      for (const model of cfg.models.length > 0 ? cfg.models : cfg.defaultModel !== '' ? [cfg.defaultModel] : []) {
        options.push({ value: `${cfg.id}|${model}`, label: `${label} · ${model}` })
      }
    }
    return options
  }

  private pickFromModelValue(v: string): AiModelPick | undefined {
    if (v === '') return undefined
    const [configId, model] = v.split('|')
    return configId ? { configId, ...(model ? { model } : {}) } : undefined
  }

  /** 多选原语：一行「标签 ＋ 已选摘要」，点开是常开勾选菜单（不改几何） */
  private multiRow(
    labelId: MsgId,
    options: readonly { value: string; label: string }[],
    initial: ReadonlySet<string>,
    onChange: (next: Set<string>) => void,
    dataAttr: string,
  ): HTMLElement {
    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('span')
    lab.className = 'settings-label'
    lab.textContent = t(labelId)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-field ai-multi'
    btn.dataset[dataAttr] = ''
    btn.setAttribute('aria-label', t(labelId))
    const text = document.createElement('span')
    text.className = 'ui-ellipsis'
    const chev = document.createElement('span')
    renderIcon(chev, 'lucide:chevron-down', 'chevron-down', 'sm')
    btn.append(text, chev)
    const set = new Set(initial)
    const sync = (): void => {
      const names = options.filter((o) => set.has(o.value)).map((o) => o.label)
      text.textContent = names.length > 0 ? names.join('、') : t('ui.ai.multiEmpty')
      lab.title = text.textContent
    }
    const rows = (): Row[] =>
      options.map((o) => ({
        id: o.value,
        label: o.label,
        icon: set.has(o.value) ? 'lucide:check' : 'lucide:circle',
      }))
    btn.addEventListener('click', () => {
      const handle = this.deps.openMenu(
        rows(),
        (picked) => {
          if (set.has(picked.id)) set.delete(picked.id)
          else set.add(picked.id)
          sync()
          onChange(new Set(set))
          handle.setRows(rows())
        },
        t(labelId),
        true,
      )
    })
    sync()
    row.append(lab, btn)
    return row
  }

  private sectionModel(ai: AiPrefs): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-model'
    sec.append(sectionHead('ui.ai.model', 'ui.ai.modelHint'))

    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('label')
    lab.className = 'settings-label'
    lab.textContent = t('ui.ai.model')
    const pick = ai.defaultModel
    const current = pick ? `${pick.configId}|${pick.model ?? ''}` : ''
    const options = this.modelOptions(ai, t('ui.ai.modelAuto'))
    const sel = dirPickButton({
      className: 'ui-field',
      ariaLabel: t('ui.ai.model'),
      label: options.find((o) => o.value === current)?.label ?? (options[0]?.label ?? ''),
      chevron: true,
      onOpen: (btn) => {
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.ai.model'),
          current: options.some((o) => o.value === current) ? current : '',
          options: options.map((o) => ({ id: o.value, label: o.label })),
          onPick: (v) => {
            this.deps.saveDefaultModel(this.pickFromModelValue(v))
            setDirPickLabel(btn, options.find((o) => o.value === v)?.label ?? (options[0]?.label ?? ''))
          },
        })
      },
    })
    sel.dataset.aiDefaultModel = ''
    row.append(lab, sel)
    sec.append(row)

    if (ai.configs.length === 0) {
      const hint = document.createElement('p')
      hint.className = 'settings-hint'
      hint.textContent = t('ui.ai.modelNoConfig')
      sec.append(hint)
    }
    sec.append(this.recipeAuthRow())
    return sec
  }

  /* ---------------------------------------------------------- 配方 */

  private sectionRecipes(): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'settings-sec'
    sec.dataset.settings = 'ai-recipes'

    sec.append(sectionHead('ui.ai.recipes', 'ui.ai.recipesHint'), this.recipeCreateRow())

    const recipes = allAiRecipes(this.deps.aiRecipes())
    if (recipes.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'ai-recipe-empty'
      empty.textContent = t('ui.ai.recipeEmpty')
      sec.append(empty)
      return sec
    }
    for (const recipe of recipes) sec.append(this.recipeCard(recipe))
    return sec
  }

  private recipeCreateRow(): HTMLElement {
    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row ai-recipe-create'
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ui-btn sync-primary'
    add.dataset.aiRecipeAdd = ''
    add.dataset.tip = t('ui.ai.recipeAddHint')
    add.setAttribute('aria-label', t('ui.ai.recipeAddHint'))
    renderIcon(add, 'lucide:plus', 'plus', 'sm')
    add.append(document.createTextNode(t('ui.ai.recipeAdd')))
    add.addEventListener('click', () => this.addRecipe())
    row.append(add)
    return row
  }

  private addRecipe(): void {
    // 空白配方跑不起来；从通用「整理」预设复制，范围与上下文由编辑器再改
    const builtin = builtinAiRecipes().find((r) => r.id === 'builtin/organize')
    if (!builtin) return
    const id = this.deps.newRecipeId()
    const next: AiRecipe = {
      ...builtin,
      id,
      name: t('ui.ai.recipeNameNew'),
      context: { ...builtin.context, properties: [...builtin.context.properties] },
      budget: { ...builtin.budget },
    }
    if (builtin.allow !== undefined) next.allow = [...builtin.allow]
    this.deps.saveAiRecipes([...this.deps.aiRecipes(), next])
    this.newRecipeId = id
    this.openRecipeId = id
    this.render()
  }

  private recipeAuthRow(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.dataset.aiRecipeAuth = ''

    const row = document.createElement('div')
    row.className = 'sync-row ai-scene-row'
    const lab = document.createElement('label')
    lab.className = 'settings-label'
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

    lab.append(infoTip('ui.ai.authModeHint'))
    row.append(lab, sel)
    wrap.append(row)
    return wrap
  }

  /**
   * 这份配方在不在块菜单里：状态住在配方卡头上（与自动化启停同一位置），
   * 不再另开一段按名字复述名单。缺省清单由 core 派生（全部内置）。
   */
  private recipeMenuToggle(recipe: AiRecipe): HTMLButtonElement {
    const enabled = new Set(
      enabledAiRecipes(this.deps.aiRecipes(), this.deps.aiMenuRecipes()).map((r) => r.id),
    )
    const on = enabled.has(recipe.id)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn ai-icon-btn ai-recipe-enabled'
    btn.dataset.aiRecipeEnabled = recipe.id
    btn.dataset.on = on ? '1' : '0'
    btn.setAttribute('aria-pressed', on ? 'true' : 'false')
    const tip = t(on ? 'ui.ai.recipeMenuOn' : 'ui.ai.recipeMenuOff')
    btn.dataset.tip = tip
    btn.setAttribute('aria-label', tip)
    renderIcon(btn, 'lucide:power', 'power', 'sm')
    btn.addEventListener('click', () => {
      const next = new Set(enabled)
      if (on) next.delete(recipe.id)
      else next.add(recipe.id)
      const ordered = allAiRecipes(this.deps.aiRecipes())
        .map((r) => r.id)
        .filter((id) => next.has(id))
      this.deps.saveAiMenuRecipes(ordered)
      this.render()
    })
    return btn
  }

  private recipeCard(recipe: AiRecipe): HTMLElement {
    const card = document.createElement('div')
    card.className = 'ai-recipe-card'
    card.dataset.aiRecipe = recipe.id

    const builtin = recipe.id.startsWith('builtin/')

    const head = document.createElement('div')
    head.className = 'ai-recipe-card-head'
    const identity = document.createElement('div')
    identity.className = 'ai-recipe-identity'
    const face = document.createElement('span')
    face.className = 'ai-recipe-face'
    renderIcon(face, recipe.icon, recipe.id === 'builtin/organize' ? 'wand-sparkles' : 'sparkles', 'sm')
    const title = document.createElement('span')
    title.className = 'settings-name ui-ellipsis ui-ellipsis-grow'
    title.textContent = aiRecipeLabel(recipe)
    identity.append(face, title)

    const badges = document.createElement('div')
    badges.className = 'ai-recipe-badges'
    const owner = document.createElement('span')
    owner.className = 'ai-recipe-badge'
    owner.dataset.tip = t(builtin ? 'ui.ai.recipeBuiltin' : 'ui.ai.recipeMine')
    owner.setAttribute('aria-label', owner.dataset.tip)
    renderIcon(owner, builtin ? 'lucide:circle' : 'lucide:circle-check', 'circle', 'sm')
    badges.append(owner)

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions'
    actions.append(this.recipeMenuToggle(recipe))
    if (!builtin) {
      const edit = this.recipeAction('ui.ai.recipeAction.edit', 'edit', 'pencil', () => {
        this.setRecipeEditorOpen(card, this.openRecipeId !== recipe.id)
      })
      edit.setAttribute('aria-expanded', this.openRecipeId === recipe.id ? 'true' : 'false')
      edit.setAttribute('aria-controls', `ai-recipe-editor-${recipe.id}`)
      actions.append(edit)
      actions.append(this.recipeAction('ui.ai.recipeAction.copy', 'copy', 'copy', () => this.copyRecipe(recipe)))
    } else {
      // 内置是参照物：铅笔不改它本身，而是复制为你的配方并展开编辑——模板永远干净，改的是副本
      actions.append(this.recipeAction('ui.ai.recipeCopy', 'edit', 'pencil', () => this.copyRecipe(recipe)))
    }
    if (!builtin) {
      actions.append(this.recipeAction('ui.ai.recipeAction.delete', 'delete', 'trash-2', () => this.deleteRecipe(recipe)))
    }

    const meta = document.createElement('div')
    meta.className = 'ai-recipe-meta'
    meta.append(actions, this.recipeModelRow(recipe))
    identity.append(badges)
    head.append(identity, meta)
    card.append(head)
    if (!builtin) card.append(this.recipeEditor(recipe))
    return card
  }

  /** 配方级模型覆盖：设备态，共享配方不带模型（标签写明只在这台机器生效） */
  private recipeModelRow(recipe: AiRecipe): HTMLElement {
    const row = document.createElement('div')
    row.className = 'ai-recipe-model'
    const lab = document.createElement('label')
    lab.className = 'settings-label'
    lab.textContent = t('ui.ai.recipeModel')
    const override = this.deps.recipeModel(recipe.id)
    const current = override ? `${override.configId}|${override.model ?? ''}` : ''
    const options = this.modelOptions(this.deps.ai(), t('ui.ai.recipeModelAuto'))
    const sel = dirPickButton({
      className: 'ui-field',
      ariaLabel: t('ui.ai.recipeModel'),
      label: options.find((o) => o.value === current)?.label ?? (options[0]?.label ?? ''),
      chevron: true,
      onOpen: (btn) => {
        this.deps.openDirMenu({
          trigger: btn,
          title: t('ui.ai.recipeModel'),
          current: options.some((o) => o.value === current) ? current : '',
          options: options.map((o) => ({ id: o.value, label: o.label })),
          onPick: (v) => {
            this.deps.saveRecipeModel(recipe.id, this.pickFromModelValue(v))
            setDirPickLabel(btn, options.find((o) => o.value === v)?.label ?? (options[0]?.label ?? ''))
          },
        })
      },
    })
    sel.dataset.aiRecipeModel = recipe.id
    row.append(lab, sel)
    return row
  }

  private recipeAction(tipId: MsgId, act: string, icon: IconName, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn ai-icon-btn'
    btn.dataset.aiRecipeAction = act
    btn.dataset.tip = t(tipId)
    btn.setAttribute('aria-label', t(tipId))
    renderIcon(btn, `lucide:${icon}`, icon, 'sm')
    btn.addEventListener('click', onClick)
    return btn
  }

  private copyRecipe(recipe: AiRecipe): void {
    const id = this.deps.newRecipeId()
    const label = aiRecipeLabel(recipe)
    const next: AiRecipe = {
      ...recipe,
      id,
      name: t('ui.ai.recipeCopyName', { name: label }),
      context: { ...recipe.context, properties: [...recipe.context.properties] },
      budget: { ...recipe.budget },
    }
    // 复制并编辑的意图包含「用上它」：副本生成即在菜单启用（不想用上再到卡头关掉）
    const enabled = new Set(
      enabledAiRecipes(this.deps.aiRecipes(), this.deps.aiMenuRecipes()).map((r) => r.id),
    )
    enabled.add(id)
    const customs = [...this.deps.aiRecipes(), next]
    this.deps.saveAiRecipes(customs)
    this.deps.saveAiMenuRecipes(
      allAiRecipes(customs)
        .map((r) => r.id)
        .filter((x) => enabled.has(x)),
    )
    this.openRecipeId = id
    this.render()
  }

  private deleteRecipe(recipe: AiRecipe): void {
    const doDelete = (): void => {
      this.deps.saveAiRecipes(this.deps.aiRecipes().filter((r) => r.id !== recipe.id))
      const menu = this.deps.aiMenuRecipes()
      if (menu?.includes(recipe.id) === true) this.deps.saveAiMenuRecipes(menu.filter((id) => id !== recipe.id))
      // 配方没了，设备态的覆盖也一起清掉（悬空 id 不留在偏好里）
      this.deps.saveRecipeModel(recipe.id, undefined)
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
    span.className = 'settings-label'
    span.textContent = label
    row.append(span, control)
    return row
  }

  private afterRender(): void {
    if (this.newRecipeId === null) return
    const card = this.root.querySelector<HTMLElement>(`[data-ai-recipe="${this.newRecipeId}"]`)
    const editor = card?.querySelector<HTMLElement>('.ai-recipe-editor')
    if (card && editor) {
      editor.dataset.open = ''
      card.querySelector<HTMLElement>('[data-ai-recipe-action="edit"]')?.setAttribute('aria-expanded', 'true')
    }
    this.newRecipeId = null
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

    let iconValue = recipe.icon ?? ''
    let raw = recipe.raw === true
    const iconBtn = document.createElement('button')
    iconBtn.type = 'button'
    iconBtn.className = 'ui-btn'
    iconBtn.dataset.aiRecipeIcon = ''
    const paintIcon = (): void => {
      iconBtn.replaceChildren()
      const ico = document.createElement('span')
      ico.className = 'ai-recipe-face'
      renderIcon(ico, iconValue, 'sparkles', 'sm')
      iconBtn.append(ico)
      iconBtn.dataset.tip = t('ui.ai.recipeIconHint')
      iconBtn.setAttribute('aria-label', t('ui.ai.recipeIconHint'))
    }
    paintIcon()
    iconBtn.addEventListener('click', () => {
      this.deps.pickIcon?.(iconBtn.getBoundingClientRect(), iconValue, (next) => {
        iconValue = next
        paintIcon()
      }, iconBtn)
    })

    const name = document.createElement('input')
    name.className = 'ui-field'
    name.type = 'text'
    name.value = recipe.name
    name.dataset.aiRecipeField = 'name'

    const system = document.createElement('textarea')
    system.className = 'ui-field'
    system.rows = 3
    system.value = recipe.system ?? ''
    system.dataset.aiRecipeField = 'system'

    const constraints = document.createElement('textarea')
    constraints.className = 'ui-field'
    constraints.rows = 3
    constraints.value = recipe.constraints ?? ''
    constraints.dataset.aiRecipeField = 'constraints'

    const instruction = document.createElement('textarea')
    instruction.className = 'ui-field'
    instruction.rows = 3
    instruction.value = recipe.instruction
    instruction.dataset.aiRecipeField = 'instruction'

    const instructionHint = document.createElement('p')
    instructionHint.className = 'settings-hint'

    const outputHint = document.createElement('p')
    outputHint.className = 'settings-hint'
    outputHint.textContent = t('ui.ai.outputHint')

    // 产物决定消费方：步骤会先审后写，文本只显示、由人决定复制或插入
    let outputKind: 'steps' | 'text' = recipe.output === 'text' ? 'text' : 'steps'
    const outputSel = pickOne({
      options: [
        { value: 'steps', label: t('ui.ai.outputSteps') },
        { value: 'text', label: t('ui.ai.outputText') },
      ],
      value: outputKind,
      className: 'ui-field',
      ariaLabel: t('ui.ai.recipeOutput'),
      onChange: (v) => {
        outputKind = v === 'text' ? 'text' : 'steps'
        // 完整提示词没有写侧合同，切回步骤时自动退回结构化，避免存出无效组合
        if (outputKind === 'steps' && raw) {
          raw = false
          promptMode.value = 'structured'
        }
        syncMode()
      },
    })
    outputSel.dataset.aiRecipeField = 'output'

    const instructionRow = this.recipeField(t('ui.ai.recipeUser'), instruction, 'instruction')
    const outputRow = this.recipeField(t('ui.ai.recipeOutput'), outputSel, 'output')
    inner.append(
      this.recipeField(t('ui.ai.recipeIcon'), iconBtn, 'icon'),
      this.recipeField(t('ui.ai.recipeName'), name, 'name'),
      instructionRow,
      instructionHint,
      outputRow,
      outputHint,
    )

    // 读什么：结构化配方用多选；完整提示词由模板里的变量决定，这里收起
    let contextSet = new Set<RecipeContextKey>(
      RECIPE_CONTEXT_FIELDS.filter((f) => recipe.context[f.key] === true).map((f) => f.key),
    )
    const contextRow = this.multiRow(
      'ui.ai.recipeContext',
      RECIPE_CONTEXT_FIELDS.map((f) => ({ value: f.key, label: t(f.label) })),
      contextSet,
      (next) => {
        contextSet = next as Set<RecipeContextKey>
        refreshPreview()
        syncBudgetVisibility()
      },
      'aiRecipeContext',
    )
    contextRow.dataset.aiRecipeField = 'context'
    inner.append(contextRow)

    let propIds = new Set(recipe.context.properties)
    const defs = this.deps.propertyDefs?.() ?? []
    const propOptions = [
      ...defs.map((d) => ({ value: d.id, label: d.label })),
      ...[...propIds].filter((id) => !defs.some((d) => d.id === id)).map((id) => ({ value: id, label: id })),
    ]
    const propsRow = this.multiRow(
      'ui.ai.recipeProperties',
      propOptions,
      propIds,
      (next) => {
        propIds = next
        refreshPreview()
      },
      'aiRecipeProperties',
    )
    propsRow.dataset.aiRecipeField = 'properties'
    inner.append(propsRow)

    /**
     * 能力范围：这份配方最多能出哪几步。全选＝不写 allow（缺省全部）。
     * 只能收窄，不能超出注册表——验证层会拒收未知命令。
     */
    let allow = new Set(recipe.allow ?? PROPOSABLE_COMMANDS)
    const scopeRow = this.multiRow(
      'ui.ai.recipeScope',
      PROPOSABLE_COMMANDS.map((cmd) => ({ value: cmd, label: DECL_BY_NAME.get(cmd)?.title ?? cmd })),
      allow,
      (next) => {
        allow = next
        refreshPreview()
      },
      'aiRecipeAllow',
    )

    // 提示词模式：结构化由应用组装读取格式与输出合同；完整提示词由用户写系统与用户段。
    // 完整模式只对文本产物开放——步骤产物的合同是写侧校验的接口，不能交给配置。
    const promptMode = pickOne({
      options: [
        { value: 'structured', label: t('ui.ai.promptStructured') },
        { value: 'raw', label: t('ui.ai.promptRaw') },
      ],
      value: raw ? 'raw' : 'structured',
      className: 'ui-field',
      ariaLabel: t('ui.ai.recipePromptMode'),
      onChange: (v) => {
        raw = v === 'raw'
        syncMode()
      },
    })
    promptMode.dataset.aiRecipeField = 'promptMode'
    const promptModeRow = this.recipeField(t('ui.ai.recipePromptMode'), promptMode, 'promptMode')
    const promptModeHint = document.createElement('p')
    promptModeHint.className = 'settings-hint'
    inner.insertBefore(promptModeRow, instructionRow)
    inner.insertBefore(promptModeHint, instructionRow)

    // 预算是一个决定（最多读多少内容）里的三个单位，不是三张表单行：
    // 「最多 20 块 · 每块 6 行 / 每行 80 字」——字数按行截断，标签必须说清
    const budgetRow = document.createElement('div')
    budgetRow.className = 'ai-recipe-field ai-budget-row'
    const budgetLabel = document.createElement('span')
    budgetLabel.className = 'settings-label'
    budgetLabel.textContent = t('ui.ai.recipeBudget')
    budgetLabel.dataset.tip = t('ui.ai.recipeBudgetHint')
    budgetLabel.setAttribute('aria-label', budgetLabel.dataset.tip)
    const budgetLine = document.createElement('div')
    budgetLine.className = 'ai-budget'
    const nums: Record<RecipeBudgetKey, HTMLInputElement> = {
      maxBlocks: document.createElement('input'),
      maxChildren: document.createElement('input'),
      maxChars: document.createElement('input'),
    }
    const num = (key: RecipeBudgetKey): HTMLInputElement => {
      const el = nums[key]
      const f = RECIPE_BUDGET_FIELDS.find((x) => x.key === key)!
      el.className = 'ui-field ai-budget-num'
      el.type = 'number'
      el.min = '1'
      el.inputMode = 'numeric'
      el.value = String(recipe.budget[key])
      el.dataset.aiRecipeBudget = key
      el.setAttribute('aria-label', t(f.label))
      return el
    }
    const word = (text: string, cls = ''): HTMLElement => {
      const el = document.createElement('span')
      el.className = cls
      el.textContent = text
      return el
    }
    // 子块行数只在「读取子块」时有意义；没勾就藏掉，别留一个永远不生效的预算格
    const childBudget = document.createElement('span')
    childBudget.className = 'ai-budget-child'
    childBudget.append(
      num('maxChildren'),
      word(t('ui.ai.budget.lines')),
      word('/', 'ai-budget-sep'),
    )
    // 「每块 N 行」只在读子块时有意义；「每行 M 字」始终成立，不跟着藏
    const perBlockGroup = document.createElement('span')
    perBlockGroup.className = 'ai-budget-block'
    perBlockGroup.append(word(t('ui.ai.budget.perBlock')), childBudget)
    budgetLine.append(
      word(t('ui.ai.budget.max')),
      num('maxBlocks'),
      word(t('ui.ai.budget.blocks')),
      word('·', 'ai-budget-sep'),
      perBlockGroup,
      word(t('ui.ai.budget.perLine')),
      num('maxChars'),
      word(t('ui.ai.budget.chars')),
    )
    function syncBudgetVisibility(): void {
      // 完整提示词总是渲染子块（由 {{blocks}} 决定），行预算一直有意义
      perBlockGroup.hidden = !raw && !contextSet.has('children')
    }
    budgetRow.append(budgetLabel, budgetLine)

    const previewHead = document.createElement('div')
    previewHead.className = 'ai-recipe-field'
    const previewLabel = document.createElement('span')
    previewLabel.className = 'settings-label'
    previewLabel.textContent = t('ui.ai.recipePreview')
    previewHead.append(previewLabel)
    const preview = document.createElement('pre')
    preview.className = 'ai-recipe-preview'
    preview.dataset.aiRecipePreview = ''
    const previewSize = document.createElement('p')
    previewSize.className = 'settings-hint'
    previewSize.dataset.aiRecipePreviewSize = ''
    const previewHint = document.createElement('p')
    previewHint.className = 'settings-hint'
    previewHint.textContent = t('ui.ai.recipePreviewHint')

    // 高级面：角色、能力范围、预算、预览都是「可以不动」的决定；主面只留任务与读取
    const advanced = document.createElement('details')
    advanced.className = 'ai-recipe-advanced'
    const advancedHead = document.createElement('summary')
    const advancedCaret = document.createElement('span')
    advancedCaret.className = 'ai-adv-caret'
    renderIcon(advancedCaret, 'lucide:chevron-right', 'chevron-right', 'sm')
    advancedHead.append(advancedCaret, document.createTextNode(t('ui.ai.recipeAdvanced')))
    const systemRow = this.recipeField(t('ui.ai.recipeSystem'), system, 'system')
    const constraintsRow = this.recipeField(t('ui.ai.recipeConstraints'), constraints, 'constraints')
    advanced.append(
      advancedHead,
      systemRow,
      constraintsRow,
      scopeRow,
      budgetRow,
      previewHead,
      preview,
      previewSize,
      previewHint,
    )
    inner.append(advanced)

    /** 范围全勾＝缺省（全部可提案能力）；空集在保存前拦下 */
    const readAllow = (): readonly string[] => PROPOSABLE_COMMANDS.filter((cmd) => allow.has(cmd))
    const readRecipe = (): AiRecipe => {
      const next: AiRecipe = {
        ...recipe,
        name: name.value.trim(),
        instruction: instruction.value,
        context: {
          blocks: contextSet.has('blocks'),
          children: contextSet.has('children'),
          candidates: contextSet.has('candidates'),
          properties: propOptions.map((o) => o.value).filter((id) => propIds.has(id)),
        },
        budget: {
          maxBlocks: Number(nums.maxBlocks.value),
          maxChildren: Number(nums.maxChildren.value),
          maxChars: Number(nums.maxChars.value),
        },
      }
      // 角色/约束两格清空＝不写该节（缺省即不存在，与 allow/output 同一缺省口径）
      if (system.value.trim() === '') delete next.system
      else next.system = system.value
      if (constraints.value.trim() === '') delete next.constraints
      else next.constraints = constraints.value
      if (raw) {
        // 完整提示词只对文本产物成立；写侧合同（allow）不参与
        next.raw = true
        next.output = 'text'
        delete next.allow
      } else {
        delete next.raw
        if (outputKind === 'text') {
          next.output = 'text'
          delete next.allow
        } else {
          delete next.output
          const allowed = readAllow()
          if (allowed.length === PROPOSABLE_COMMANDS.length) delete next.allow
          else next.allow = allowed
        }
      }
      if (iconValue === '') delete next.icon
      else next.icon = iconValue
      return next
    }

    const refreshPreview = (): void => {
      try {
        const current = readRecipe()
        // 示例值：配方没有「当前选区」，但预览必须把「会读到什么」的形状演出来；
        // 真实调用时块/标签/属性会换成当前库里的实体。
        const sample: AiRecipeValues = {
          blocks: [{ id: 'blockId', text: t('ui.ai.recipe.sampleBlock'), children: [t('ui.ai.recipe.sampleChild')] }],
          candidates: {
            tags: [{ id: 'tagId', name: t('ui.ai.recipe.sampleTag') }],
            blockTags: [{ blockId: 'blockId', tags: [] }],
            properties: [{ id: 'propId', label: t('ui.ai.recipe.sampleProp'), kind: 'text', choices: [] }],
          },
          properties: Object.fromEntries(current.context.properties.map((id) => [id, t('ui.ai.recipe.sampleValue')])),
        }
        const rendered = renderAiRecipePrompt(current, sample)
        const text = `${rendered.system}\n\n${rendered.user}`
        preview.textContent = text
        previewSize.textContent = t('ui.ai.recipePreviewSize', { n: String(text.length) })
      } catch (err) {
        // 未知变量等错误就地显示：空白预览会被读成「配方没问题」
        preview.textContent = err instanceof Error ? err.message : String(err)
        previewSize.textContent = ''
      }
    }
    /**
     * 模式切换只改可见面，不搬字段：完整提示词与结构化共用同一份 system /
     * instruction / 预算；切回来值还在。唯一强制的是「完整 → 文本产物」。
     */
    const syncMode = (): void => {
      if (raw) {
        outputKind = 'text'
        outputSel.value = 'text'
      }
      const isRaw = raw
      scopeRow.hidden = isRaw || outputKind === 'text'
      constraintsRow.hidden = isRaw
      contextRow.hidden = isRaw
      const systemLabel = systemRow.querySelector<HTMLElement>('.settings-label')
      if (systemLabel) systemLabel.textContent = t(isRaw ? 'ui.ai.recipeSystemRaw' : 'ui.ai.recipeSystem')
      const instructionLabel = instructionRow.querySelector<HTMLElement>('.settings-label')
      if (instructionLabel) {
        instructionLabel.textContent = t(isRaw ? 'ui.ai.recipeUserRaw' : 'ui.ai.recipeUser')
      }
      instructionHint.textContent = t(isRaw ? 'ui.ai.recipeInstructionHintRaw' : 'ui.ai.recipeInstructionHint')
      promptModeHint.textContent = t(isRaw ? 'ui.ai.promptModeHintRaw' : 'ui.ai.promptModeHintStructured')
      instruction.rows = isRaw ? 8 : 3
      system.rows = isRaw ? 6 : 3
      if (isRaw) advanced.open = true
      syncBudgetVisibility()
      refreshPreview()
    }
    inner.addEventListener('input', refreshPreview)
    inner.addEventListener('change', refreshPreview)
    syncMode()

    const actions = document.createElement('div')
    actions.className = 'ai-recipe-actions'
    const save = this.recipeAction('ui.ai.recipeSave', 'save', 'circle-check', () => {
      if (outputKind !== 'text' && readAllow().length === 0) {
        this.deps.toast?.(t('ui.ai.recipeScopeEmpty'), 'warn')
        return
      }
      if (raw) {
        const unknown = unknownRawVariables(instruction.value)
        if (unknown.length > 0) {
          this.deps.toast?.(
            t('ui.ai.recipeUnknownVar', { names: unknown.map((n) => `{{${n}}}`).join(', ') }),
            'warn',
          )
          return
        }
      }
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
      this.newRecipeId = null
      this.openRecipeId = candidate.id
      this.render()
    })
    const cancel = this.recipeAction('ui.ai.recipeCancel', 'cancel', 'x', () => {
      const card = editor.closest<HTMLElement>('.ai-recipe-card')
      if (card) this.setRecipeEditorOpen(card, false)
    })
    actions.append(save, cancel)
    inner.append(actions)


    return editor
  }
}
