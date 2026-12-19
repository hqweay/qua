/**
 * **模型配置**（纯判据：形状、校验、归一、按配方解析）。
 *
 * ## 一条配置 = 一个账户，不是一条模型
 *
 * 凭据的边界是账户：同一个服务商账号下的两个模型共用一把 key。做成「一条配置一个模型」
 * 会让同一把 key 在钥匙串里存 N 份、轮换要改 N 处，而且几条记录会悄悄漂成
 * 「同账户不同端点」——指向同一个实物却没有守卫。
 *
 * 所以形状是 `{ baseUrl, 一把钥匙, 已知模型表, 默认模型 }`；机器上再有一层
 * 「默认用谁 + 哪份配方例外」。
 *
 * ## 为什么住设备态
 *
 * 配置里有凭据的影子（钥匙本身住系统钥匙串，不在这里）。库是会同步、会整体导出的东西，
 * 凭据跟着库走就等于跟着每一台设备走。⇒ 配置与钥匙都留在这台机器。
 *
 * 判据的反面同样重要：**库态的值不许按 id 引用设备态的配置**。换一台机器那条引用就悬空，
 * 而悬空引用还躺在会同步的库内容里。所以「哪份配方用哪个模型」住设备态——
 * 设备引用库态配方 id 是允许的方向（悬空时回默认、能显示），反过来不行。
 *
 * ## 为什么没有「场景」了
 *
 * 场景曾是「同类提案共用一个模型槽」的分组；现在只剩一种提案协议，
 * 分组没有成员可分了。模型选择变成两层：**默认模型**（这台机器）＋
 * **配方级覆盖**（同层，按配方 id 索引）。配方本身仍不带模型：
 * 它是库态、会被分享，键和额度不跟库走。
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
  /** 这条配置的默认模型（配方没有覆盖时用它） */
  defaultModel: string
  /** 是否启用；缺省视为启用，显式 false 才停用 */
  enabled?: boolean
}

/** 一条「配置 × 模型」的选择（设备态，与配置同层） */
export interface AiModelPick {
  /** 指向 `AiConfig.id`；悬空 ⇒ 回落第一条配置 */
  configId: string
  /** 覆盖模型；缺省用配置的 `defaultModel` */
  model?: string
}

/** 设备态里那一格 */
export interface AiPrefs {
  configs: AiConfig[]
  /** 这台机器的默认模型；没有这一格 ⇒ 用第一条配置 */
  defaultModel?: AiModelPick
  /** 配方级覆盖（设备态按库态配方 id 索引；悬空 ⇒ 回默认） */
  recipeModels?: Record<string, AiModelPick>
  /**
   * Event-triggered AI authorization. `ask` means an explicit dialog before the
   * outbound call; `off` means event rules never call AI. Silent AI is not a
   * supported value: an event alone is not authorization.
   */
  authMode: 'ask' | 'off'
}

export const EMPTY_AI_PREFS: AiPrefs = { configs: [], authMode: 'ask' }

/* ------------------------------------------------------------ 校验 */

/** 一条校验失败（与 S3 配置同形：字段 ＋ 一句话的 id） */
export interface AiIssue {
  field: AiField | null
  message: 'ui.ai.error.required' | 'ui.ai.error.badUrl' | 'ui.ai.error.badId' | 'ui.ai.error.duplicate'
}

export type AiField = 'id' | 'name' | 'baseUrl' | 'defaultModel'

/**
 * 严格解析 `http(s)://host[:port][/path]`。
 *
 * ⚠️ 必须挡住 `new URL` 的宽容解析：它会把 `https://a b` 里的空格编码成 `%20`
 * 然后告诉你这是个合法 URL。地址只能是纯端点：拒绝 userinfo、query、fragment
 * 与控制字符，也不收反斜杠（WHATWG 会把它悄悄归一成路径）。
 */
export function parseHttpBaseUrl(s: string): URL | null {
  if (s === '' || /[\s\u0000-\u001f\u007f\\]/.test(s)) return null
  if (s.includes('?') || s.includes('#')) return null
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username !== '' || u.password !== '') return null
    if (u.search !== '' || u.hash !== '') return null
    const authority = s.slice(s.indexOf('://') + 3).split('/', 1)[0] ?? ''
    if (authority === '' || authority.includes('@') || authority.endsWith(':')) return null
    return u
  } catch {
    return null
  }
}

/** `http(s)://host[:port][/path]` 的**整段**判据（不接受 userinfo、query、fragment） */
export function isHttpUrl(s: string): boolean {
  return parseHttpBaseUrl(s) !== null
}

/** 两个端点是否同源（协议、主机、端口都相同；路径不同不算） */
export function sameHttpOrigin(a: string, b: string): boolean {
  const ua = parseHttpBaseUrl(normalizeBaseUrl(a))
  const ub = parseHttpBaseUrl(normalizeBaseUrl(b))
  return ua !== null && ub !== null && ua.origin === ub.origin
}

/** 严格判定的本机回环地址：只认 http(s) 下的 localhost、127.0.0.1、[::1] */
export function isLoopbackHttpUrl(s: string): boolean {
  const u = parseHttpBaseUrl(s)
  if (!u) return false
  if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1' && u.hostname !== '[::1]') return false
  const authority = s.slice(s.indexOf('://') + 3).split('/', 1)[0] ?? ''
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(authority)
}

export type AiSecretBinding = 'set' | 'missing' | 'unknown'

/**
 * 旧端点是否绑住了密钥、因而不许把新端点写回同一条配置。
 *
 * 空白新配置（尚无已保存端点）从第一次填写起不受限；只有密钥状态已知为
 * `missing` 才放行跨 origin 修改，未知/读取失败都按可能有密钥拦截。
 */
export function aiEndpointChangeBlocked(savedBaseUrl: string, nextBaseUrl: string, secret: AiSecretBinding): boolean {
  if (secret === 'missing') return false
  const saved = normalizeBaseUrl(savedBaseUrl)
  const next = normalizeBaseUrl(nextBaseUrl)
  if (saved === '' || next === '') return false
  if (!isHttpUrl(next)) return false
  return !sameHttpOrigin(saved, next)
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
   * 端点相同不构成冲突；而两条配置同名，用户在模型下拉里就分不出选的是哪条。
   */
  const name = (cfg.name ?? '').trim()
  if (name !== '' && others.some((o) => o.id !== cfg.id && o.name.trim() === name)) {
    out.push({ field: 'name', message: 'ui.ai.error.duplicate' })
  }
  return out
}

/* ------------------------------------------------------------ 归一 */

/** 链式配置是否启用：旧配置没写 `enabled` 时视为启用 */
export function isAiConfigEnabled(cfg: Pick<AiConfig, 'enabled'>): boolean {
  return cfg.enabled !== false
}

/** 造一条空配置（新表单的起点；id 由调用方给，便于测试） */
export function emptyAiConfig(id: string): AiConfig {
  return { id, name: '', baseUrl: '', models: [], defaultModel: '' }
}

/**
 * **归一设备态里那一格**。
 *
 * 认不出的项整条丢掉（不是猜半个）：一条 baseUrl 坏掉的配置留着只会让模型下拉里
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
        ...(typeof o.enabled === 'boolean' ? { enabled: o.enabled } : {}),
      })
    }
  }
  const readPick = (v: unknown): AiModelPick | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
    const p = v as Record<string, unknown>
    if (typeof p.configId !== 'string' || p.configId === '') return undefined
    const model = typeof p.model === 'string' ? p.model.trim() : ''
    return { configId: p.configId, ...(model !== '' ? { model } : {}) }
  }
  const defaultModel = readPick(bag.defaultModel)
  const recipeModels: Record<string, AiModelPick> = {}
  const rawRecipeModels = bag.recipeModels
  if (rawRecipeModels && typeof rawRecipeModels === 'object' && !Array.isArray(rawRecipeModels)) {
    for (const [recipeId, pick] of Object.entries(rawRecipeModels as Record<string, unknown>)) {
      if (recipeId === '') continue
      const p = readPick(pick)
      if (p) recipeModels[recipeId] = p
    }
  }
  return {
    configs,
    ...(defaultModel ? { defaultModel } : {}),
    ...(Object.keys(recipeModels).length > 0 ? { recipeModels } : {}),
    authMode: bag.authMode === 'off' ? 'off' : 'ask',
  }
}

/* ------------------------------------------------------------ 解析 */

/** 一次 AI 调用要用哪条配置、哪个模型 */
export interface AiTarget {
  config: AiConfig
  model: string
}

/**
 * **解析出这次调用要用谁**：配方级覆盖 → 默认模型 → 第一条启用配置。
 *
 * 顺序固定：
 *   ① 这份配方在设备态有覆盖（且配置还在且启用）⇒ 用它；
 *   ② 否则用默认模型（配置还在且启用）；
 *   ③ 显式挑中的配置已停用 ⇒ `null`（用户刚停用或选了它，不能悄悄换接收方）；
 *   ④ 都没挑 / 引用悬空 ⇒ **第一条启用配置**；
 *   ⑤ 没有启用配置或模型全空 ⇒ `null`（调用方给一句「先去设置里加一条」，不静默失败）。
 *
 * 悬空按「没挑」处理，不按「坏了」——删掉一条配置之后，剩下的那条直接接上。
 */
export function resolveAiTarget(ai: AiPrefs, recipeId?: string): AiTarget | null {
  const override = recipeId !== undefined ? ai.recipeModels?.[recipeId] : undefined
  const pick = override ?? ai.defaultModel
  const explicit = pick ? ai.configs.find((c) => c.id === pick.configId) : undefined
  if (explicit && !isAiConfigEnabled(explicit)) return null
  const config = explicit ?? ai.configs.find((c) => isAiConfigEnabled(c))
  if (!config) return null
  const model = (explicit && pick?.model) || config.defaultModel || config.models[0] || ''
  if (model === '') return null
  return { config, model }
}

/** 显示名：没起名就显示端点（下拉里永远有东西可读，不出现空白项） */
export function aiConfigLabel(cfg: AiConfig): string {
  return cfg.name.trim() !== '' ? cfg.name.trim() : cfg.baseUrl
}
