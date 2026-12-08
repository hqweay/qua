/**
 * **模型配置**（纯判据：形状、校验、归一、按场景解析）。
 *
 * ## 一条配置 = 一个账户，不是一条模型
 *
 * 凭据的边界是账户：同一个服务商账号下的两个模型共用一把 key。做成「一条配置一个模型」
 * 会让同一把 key 在钥匙串里存 N 份、轮换要改 N 处，而且几条记录会悄悄漂成
 * 「同账户不同端点」——指向同一个实物却没有守卫。
 *
 * 所以形状是 `{ baseUrl, 一把钥匙, 已知模型表, 默认模型 }`，场景只是在它之上挑一个模型。
 *
 * ## 为什么住设备态
 *
 * 配置里有凭据的影子（钥匙本身住系统钥匙串，不在这里）。库是会同步、会整体导出的东西，
 * 凭据跟着库走就等于跟着每一台设备走。⇒ 配置与钥匙都留在这台机器。
 *
 * 判据的反面同样重要：**库态的值不许按 id 引用设备态的配置**。换一台机器那条引用就悬空，
 * 而悬空引用还躺在会同步的库内容里。场景映射因此也只能住设备态——它和配置同一层。
 *
 * ## 场景是**命令的声明**，不是用户输入的字符串
 *
 * 场景清单从命令表派生（见 `scenes.ts`）：声明了「这条命令由 AI 驱动」的命令，各带一个场景 id。
 * 用户永远不输入场景 ⇒ 它不会退化成第二个自由字符串；加一个 AI 功能 = 加一条命令，
 * 设置面自动多一行，不需要另一份会漂的候选表。
 */

/** 一条模型配置（设备态；钥匙不在这里，按 `id` 住系统钥匙串） */
export interface AiConfig {
  /** 稳定 id（32 位十六进制）；钥匙串条目按它派生，改名不改 id */
  id: string
  /** 显示名（用户可改；空则回落 `baseUrl`） */
  name: string
  /** OpenAI 兼容端点，如 `https://api.deepseek.com`（不带 `/v1` 由调用方补） */
  baseUrl: string
  /** 这条配置下已知的模型 id（拉过 `/models` 或手填；顺序即下拉顺序） */
  models: string[]
  /** 这条配置的默认模型（场景没有覆盖时用它） */
  defaultModel: string
}

/** 场景 → 挑哪条配置的哪个模型（设备态，与配置同层） */
export interface AiScenePick {
  /** 指向 `AiConfig.id`；悬空 ⇒ 解析失败，回落「没配」 */
  configId: string
  /** 覆盖模型；缺省用配置的 `defaultModel` */
  model?: string
}

/** 设备态里那一格 */
export interface AiPrefs {
  configs: AiConfig[]
  /** 键是场景 id（见 `scenes.ts`）；没有这一格 ⇒ 用第一条配置 */
  scenes: Record<string, AiScenePick>
  /**
   * Event-triggered AI authorization. `ask` means an explicit dialog before the
   * outbound call; `off` means event rules never call AI. Silent AI is not a
   * supported value: an event alone is not authorization.
   */
  authMode: 'ask' | 'off'
}

export const EMPTY_AI_PREFS: AiPrefs = { configs: [], scenes: {}, authMode: 'ask' }

/* ------------------------------------------------------------ 校验 */

/** 一条校验失败（与 S3 配置同形：字段 ＋ 一句话的 id） */
export interface AiIssue {
  field: AiField | null
  message: 'ui.ai.error.required' | 'ui.ai.error.badUrl' | 'ui.ai.error.badId' | 'ui.ai.error.duplicate'
}

export type AiField = 'id' | 'name' | 'baseUrl' | 'defaultModel'

/**
 * `http(s)://host[:port][/path]` 的**整段**判据。
 *
 * ⚠️ 必须挡住 `new URL` 的宽容解析：它会把 `https://a b` 里的空格编码成 `%20`
 * 然后告诉你这是个合法 URL。所以先判空白，再交给 `URL`。
 */
export function isHttpUrl(s: string): boolean {
  if (/\s/.test(s)) return false
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

/** 端点归一：削尾斜杠（`https://a.com/` 与 `https://a.com` 是同一个端点） */
export function normalizeBaseUrl(s: string): string {
  return s.trim().replace(/\/+$/, '')
}

/** 32 位十六进制（与块 id 同一形状，便于复用既有判据） */
export function isAiConfigId(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
}

/**
 * **校验一条配置**。
 *
 * 只判「填得对不对」（必填、URL 形状、id 形状、重名），不做连通性测试——
 * 那是「测试」按钮的事（要发网络请求），不在打字路径上跑。
 * 密钥不在这里判：它住钥匙串，表单只报「有没有」。
 *
 * ⚠️ **默认模型不是必填**。它有两种来源（拉取模型列表里选、或手填），
 * 而「拉取」这一步本身要先能发请求——把它判成必填就成了自己绊自己：
 * 新配置的默认模型是空的，于是点「拉取模型」时第一道校验就拦下了，
 * 请求一次都没发出去，用户看到的是一颗没反应的按钮。
 * 它「还没配」由 `resolveAiTarget` 返回 `null` 兜住（调用点说「先去配一个模型」）。
 */
export function validateAiConfig(cfg: Partial<AiConfig>, others: readonly AiConfig[] = []): AiIssue[] {
  const out: AiIssue[] = []
  if (!isAiConfigId(cfg.id)) out.push({ field: 'id', message: 'ui.ai.error.badId' })
  const baseUrl = normalizeBaseUrl(cfg.baseUrl ?? '')
  if (baseUrl === '') out.push({ field: 'baseUrl', message: 'ui.ai.error.required' })
  else if (!isHttpUrl(baseUrl)) out.push({ field: 'baseUrl', message: 'ui.ai.error.badUrl' })
  /**
   * 重名只判**显示名**（不是端点）：同一台机器连同一个服务商的正式环境与测试环境是常态，
   * 端点相同不构成冲突；而两条配置同名，用户在场景下拉里就分不出选的是哪条。
   */
  const name = (cfg.name ?? '').trim()
  if (name !== '' && others.some((o) => o.id !== cfg.id && o.name.trim() === name)) {
    out.push({ field: 'name', message: 'ui.ai.error.duplicate' })
  }
  return out
}

/* ------------------------------------------------------------ 归一 */

/** 造一条空配置（新表单的起点；id 由调用方给，便于测试） */
export function emptyAiConfig(id: string): AiConfig {
  return { id, name: '', baseUrl: '', models: [], defaultModel: '' }
}

/**
 * **归一设备态里那一格**。
 *
 * 认不出的项整条丢掉（不是猜半个）：一条 baseUrl 坏掉的配置留着只会让场景下拉里
 * 多一个选了必失败的行。模型表去重保序；`defaultModel` 不在表里也留着——
 * 手填的模型 id 本来就允许不在 `/models` 的返回里。
 */
export function normalizeAiPrefs(raw: unknown): AiPrefs {
  const bag = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const configs: AiConfig[] = []
  const seen = new Set<string>()
  if (Array.isArray(bag.configs)) {
    for (const item of bag.configs) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const o = item as Record<string, unknown>
      if (!isAiConfigId(o.id) || seen.has(o.id)) continue
      const baseUrl = normalizeBaseUrl(typeof o.baseUrl === 'string' ? o.baseUrl : '')
      if (baseUrl === '' || !isHttpUrl(baseUrl)) continue
      const models = Array.isArray(o.models)
        ? [...new Set(o.models.filter((m): m is string => typeof m === 'string' && m.trim() !== '').map((m) => m.trim()))]
        : []
      const defaultModel = typeof o.defaultModel === 'string' ? o.defaultModel.trim() : ''
      seen.add(o.id)
      configs.push({
        id: o.id,
        name: typeof o.name === 'string' ? o.name.trim() : '',
        baseUrl,
        models,
        defaultModel: defaultModel !== '' ? defaultModel : (models[0] ?? ''),
      })
    }
  }
  const scenes: Record<string, AiScenePick> = {}
  const rawScenes = bag.scenes
  if (rawScenes && typeof rawScenes === 'object' && !Array.isArray(rawScenes)) {
    for (const [scene, pick] of Object.entries(rawScenes as Record<string, unknown>)) {
      if (scene === '' || !pick || typeof pick !== 'object' || Array.isArray(pick)) continue
      const p = pick as Record<string, unknown>
      if (typeof p.configId !== 'string' || p.configId === '') continue
      const model = typeof p.model === 'string' ? p.model.trim() : ''
      scenes[scene] = { configId: p.configId, ...(model !== '' ? { model } : {}) }
    }
  }
  return { configs, scenes, authMode: bag.authMode === 'off' ? 'off' : 'ask' }
}

/* ------------------------------------------------------------ 解析 */

/** 一次 AI 调用要用哪条配置、哪个模型 */
export interface AiTarget {
  config: AiConfig
  model: string
}

/**
 * **按场景解析出这次调用要用谁**。
 *
 * 三条回落，顺序固定：
 *   ① 场景显式挑的那条配置（模型取场景覆盖，否则取配置默认）；
 *   ② 没挑、或挑的那条已经不存在 ⇒ **第一条配置**（只有一条时它就是答案，
 *      这是「填完就能用」的关键：用户不必先去场景表里再选一遍）；
 *   ③ 一条配置都没有 ⇒ `null`（调用方给一句「先去设置里加一条」，不静默失败）。
 *
 * ② 是刻意的：悬空引用按「没挑」处理，不按「坏了」——删掉一条配置之后，
 * 剩下的那条应该直接接上，而不是让每个场景都报错。
 */
export function resolveAiTarget(ai: AiPrefs, scene: string): AiTarget | null {
  const pick = ai.scenes[scene]
  const explicit = pick ? ai.configs.find((c) => c.id === pick.configId) : undefined
  const config = explicit ?? ai.configs[0]
  if (!config) return null
  const model = (explicit && pick?.model) || config.defaultModel || config.models[0] || ''
  if (model === '') return null
  return { config, model }
}

/** 显示名：没起名就显示端点（下拉里永远有东西可读，不出现空白项） */
export function aiConfigLabel(cfg: AiConfig): string {
  return cfg.name.trim() !== '' ? cfg.name.trim() : cfg.baseUrl
}
