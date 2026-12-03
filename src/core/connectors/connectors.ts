/**
 * **连接器：一份配置，多处勾选**（纯函数，零 I/O、零 DOM）。
 *
 * ## 一句话
 *
 * 连接器 ＝ `{id, kind, name, config}`。`kind` 决定「有哪些字段」，`id` 是**唯一引用**。
 * 别处要「用哪个 S3」就存那个 `id`，不存 endpoint／bucket。
 *
 * ## 三条判据
 *
 * 1. **同一种 kind 可以有多个实例**：两个桶、两个 AI provider 是常态。
 *    ⇒ 引用必须按 `id`，不能按 `kind`（按 kind 就只能有一个）。
 * 2. **字段由 kind 声明**：UI 不写死表单，它读 `KIND_DECLS` 渲染。
 *    加一种连接器 ＝ 加一条声明，不改 UI。
 * 3. **凭据与配置分开存**：`config` 可以进库／导出／给人看；
 *    `secrets` 只在本机，**不进库、不进同步、不进导出**。
 *
 * ## 为什么凭据必须分开（这条最要紧）
 *
 * 库是 E2EE 同步的，且能整体导出。凭据若住在 `config` 里：
 *   · 它会跟着库同步到每一台设备（包括以后可能加入的共享设备）；
 *   · 它会出现在导出的 JSON 里（用户随手发一份就是泄漏）；
 *   · 它会被写进快照与日志（那些是「内容」，不是「设备状态」）。
 * ⇒ 凭据只住本机的设备状态，且**永不**进 `config`。这不是「建议」，是判据：
 *    `config` 的类型里根本没有存密钥的字段。
 *
 * ## 与「引用块 id 跟库走 / 纯设备能力留设备」的关系
 *
 * 连接器的**选择**（「这个库同步到哪个桶」）跟库走——它指涉一个库级决定；
 * 连接器的**内容**（含凭据）留设备——它描述「这台机器能连什么」。
 * 所以：库里存 `{ connectorId }`，设备上存 `{ id, kind, config, secrets }`。
 */
import type { MsgId } from '../infra/msg.ts'

/* ------------------------------------------------------------ 种类声明 */

/** 一个字段的声明（UI 按它渲染，校验按它判） */
export interface FieldDecl {
  /** 字段名（`config` 里的键） */
  key: string
  /** 标签（走字典） */
  label: MsgId
  /** 说明（走字典；可省） */
  hint?: MsgId
  /** 是不是密钥：是 ⇒ 住 `secrets`，不进 `config`、不进导出 */
  secret?: boolean
  /** 必填 */
  required?: boolean
  /** 占位（示例值，不是默认值） */
  placeholder?: string
  /**
   * 值域：`text` 单行、`url`、`password`（输入时遮蔽）、`select`（配 `options`）。
   * 只影响渲染与基础校验，不影响存储形状（都是字符串）。
   */
  type: 'text' | 'url' | 'password' | 'select'
  /** `type: 'select'` 的选项（`label` 走字典） */
  options?: readonly { value: string; label: MsgId }[]
  /** 缺省值（新建时填上；可省） */
  default?: string
}

/** 一种连接器的声明 */
export interface KindDecl {
  kind: string
  /** 显示名（走字典） */
  label: MsgId
  /** 一句话说明它接什么 */
  summary: MsgId
  /** 字段表（顺序即渲染顺序） */
  fields: readonly FieldDecl[]
}

/**
 * **已登记的连接器种类**。
 *
 * 加一种连接器 ＝ 在这里加一条。UI、校验、导出都从这张表派生，
 * 所以「新增一种」不需要改 UI 代码。
 */
export const KIND_DECLS: readonly KindDecl[] = [
  {
    kind: 's3',
    label: 'connector.s3.label',
    summary: 'connector.s3.summary',
    fields: [
      { key: 'endpoint', label: 'connector.s3.endpoint', type: 'url', required: true, placeholder: 'https://s3.us-east-1.amazonaws.com' },
      { key: 'region', label: 'connector.s3.region', type: 'text', required: true, default: 'us-east-1' },
      { key: 'bucket', label: 'connector.s3.bucket', type: 'text', required: true },
      {
        key: 'prefix',
        label: 'connector.s3.prefix',
        hint: 'connector.s3.prefix.hint',
        type: 'text',
        required: true,
        placeholder: 'qua',
      },
      { key: 'accessKeyId', label: 'connector.s3.accessKeyId', type: 'text', required: true },
      { key: 'secretAccessKey', label: 'connector.s3.secretAccessKey', type: 'password', required: true, secret: true },
      {
        key: 'forcePathStyle',
        label: 'connector.s3.pathStyle',
        hint: 'connector.s3.pathStyle.hint',
        type: 'select',
        default: 'true',
        options: [
          { value: 'true', label: 'connector.s3.pathStyle.path' },
          { value: 'false', label: 'connector.s3.pathStyle.vhost' },
        ],
      },
    ],
  },
]

/** 按 kind 找声明；未知 kind ⇒ `null`（读路径按「认不出来」降级，不是抛错） */
export function declOf(kind: string): KindDecl | null {
  return KIND_DECLS.find((d) => d.kind === kind) ?? null
}

/* ------------------------------------------------------------ 记录形状 */

/**
 * **一条连接器记录**（存在本机设备状态里）。
 *
 * `config` 只装**非密钥**字段。密钥**不在这里**——它们住主进程的 OS 钥匙串
 * （见 `secretFields` 的说明）。
 */
export interface ConnectorRecord {
  /** 稳定 id（uuid v7 hex）；别处引用它 */
  id: string
  /** 种类（决定字段表） */
  kind: string
  /** 用户起的名字（显示用；可重复——身份是 id） */
  name: string
  /** 非密钥字段的值 */
  config: Record<string, string>
  /**
   * **哪些密钥字段已经有值**（只有名字，没有值）。
   *
   * 为什么需要它：设置面要显示「已填 / 未填」，而它**同步渲染**（不能每次 await 主进程）。
   * 它是一份**元信息**：说「这个槽里有东西」，不说「东西是什么」。
   *
   * 为什么值不在这里：凭据是**持久能力**（能读、写、删整个桶），与 RK 同类。
   * RK 住主进程钥匙串，凭据也该同侧——渲染层的可达面最大（未来的插件、DevTools），
   * 把凭据放在那里等于交给它。
   */
  secretFields?: string[]
}

/**
 * **一台机器上的连接器集合**。
 *
 * ⚠️ 这里**没有** `secrets` 字段——凭据不在渲染层。导出/同步/备份天然拿不到它，
 * 因为它在另一个进程的钥匙串里。
 */
export interface ConnectorState {
  records: ConnectorRecord[]
}

export const EMPTY_CONNECTORS: ConnectorState = { records: [] }

/* ------------------------------------------------------------ 校验 */

/** 一条校验失败 */
export interface ConnectorIssue {
  /** 哪个字段（记录级问题为 `null`） */
  field: string | null
  /** 一句人话（走字典） */
  message: MsgId
}

/**
 * **校验一条记录**（含密钥）。
 *
 * 判据从 `KIND_DECLS` 派生：必填、URL 形状、`select` 的值域。
 * 不做「连通性测试」——那是连接器自己的事（要发网络请求），
 * 本函数只回答「填得对不对」，这样它能在打字路径上跑。
 */
export function validateConnector(record: ConnectorRecord): ConnectorIssue[] {
  const decl = declOf(record.kind)
  if (!decl) return [{ field: null, message: 'connector.error.unknownKind' }]
  const out: ConnectorIssue[] = []
  if (record.name.trim() === '') out.push({ field: 'name', message: 'connector.error.nameRequired' })

  const filled = new Set(record.secretFields ?? [])
  for (const f of decl.fields) {
    /**
     * 密钥字段只判「填过没有」（值不在这一层）。
     * 判据是元信息，不是值——所以这一层**不可能**因为校验而把凭据读进来。
     */
    if (f.secret) {
      if (f.required && !filled.has(f.key)) out.push({ field: f.key, message: 'connector.error.required' })
      continue
    }
    const raw = record.config[f.key]
    const v = (raw ?? '').trim()
    if (f.required && v === '') {
      out.push({ field: f.key, message: 'connector.error.required' })
      continue
    }
    if (v === '') continue
    if (f.type === 'url' && !isHttpUrl(v)) {
      out.push({ field: f.key, message: 'connector.error.badUrl' })
    }
    if (f.type === 'select' && f.options && !f.options.some((o) => o.value === v)) {
      out.push({ field: f.key, message: 'connector.error.badOption' })
    }
  }
  return out
}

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

/**
 * **按声明把一份「混合填写的值」拆成两半**。
 *
 * | 去处 | 内容 | 谁保管 |
 * |---|---|---|
 * | `config` ＋ `secretFields` | 非密钥值 ＋ 「哪些密钥槽有值」 | 设备状态（渲染层可见） |
 * | `secrets` | 密钥**值** | 主进程钥匙串（渲染层看不到） |
 *
 * 为什么拆一次就够：「密钥混进 config」在类型上不可能发生（`config` 的键来自
 * 声明的非密钥字段），而「值留在渲染层」也不可能发生（`secrets` 立刻被交出去）。
 *
 * `secretFields` 只收**有值**的那些：空字符串意味着「用户想清掉这一格」，
 * 不是「填了一个空密钥」。
 */
export function splitByDecl(
  kind: string,
  values: Readonly<Record<string, string>>,
): { config: Record<string, string>; secretFields: string[]; secrets: Record<string, string> } {
  const decl = declOf(kind)
  const config: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  if (!decl) return { config, secretFields: [], secrets }
  const secretKeys = new Set(decl.fields.filter((f) => f.secret).map((f) => f.key))
  for (const [k, v] of Object.entries(values)) {
    if (!secretKeys.has(k)) {
      config[k] = v
      continue
    }
    if (v !== '') secrets[k] = v
  }
  return { config, secretFields: Object.keys(secrets), secrets }
}

/**
 * **导出用的投影**：只含 `records`，密钥被剥掉。
 *
 * 这是「凭据不进导出」的唯一落点——导出方只调这一个函数，
 * 它没有机会拿到 `secrets`。判据不是「记得别导出密钥」，是**导出路径拿不到它**。
 */
export function exportable(state: ConnectorState): { records: ConnectorRecord[] } {
  return { records: state.records.map((r) => ({ ...r, config: { ...r.config } })) }
}

/* ------------------------------------------------------------ 引用 */

/**
 * **一处「勾选」的形状**：只存 id。
 *
 * 为什么只存 id 不存快照：配置改了要能立刻生效（改了桶前缀，同步就用新前缀）。
 * 存快照会让「改了没生效」变成一个需要解释的状态。
 */
export interface ConnectorRef {
  connectorId: string
}

/**
 * 一个引用解析出来的结果：**只有记录**。
 *
 * 密钥不在这里——它在主进程钥匙串里，由需要它的那一侧（主进程）自己取。
 * 这样「渲染层能不能读到凭据」这个问题的答案是结构性的「不能」。
 */
export interface ResolvedConnector {
  record: ConnectorRecord
}

/**
 * **解析一个引用**。
 *
 * 三种失败分开说，因为它们对用户是三件事：
 *   · `missing`：这条连接器被删了（引用悬空）；
 *   · `unknown-kind`：这条是更新版写的（这台机器认不出这种连接器）；
 *   · `incomplete`：字段没填全（含密钥缺失——换机器后密钥不会跟过来）。
 */
export type ResolveResult =
  | { ok: true; value: ResolvedConnector }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'unknown-kind'; kind: string }
  | { ok: false; reason: 'incomplete'; issues: ConnectorIssue[] }

/**
 * **解析一个引用**（只判「这条记录本身可不可用」）。
 *
 * ⚠️ 它**不取密钥**：密钥在主进程钥匙串，渲染层拿不到。
 * 需要真正连存储的调用方（主进程）在这一步之后自己去取密钥；
 * 这一层只回答「配置填全了没有」。
 */
export function resolveConnector(state: ConnectorState, ref: ConnectorRef | undefined): ResolveResult {
  if (!ref) return { ok: false, reason: 'missing' }
  const record = state.records.find((r) => r.id === ref.connectorId)
  if (!record) return { ok: false, reason: 'missing' }
  if (!declOf(record.kind)) return { ok: false, reason: 'unknown-kind', kind: record.kind }
  const issues = validateConnector(record)
  if (issues.length > 0) return { ok: false, reason: 'incomplete', issues }
  return { ok: true, value: { record } }
}

/**
 * **引用解析失败 → 该显示哪句文案**（返回**字典键**，不返回字符串）。
 *
 * 为什么 core 不自己调 `t()`：主进程也要用这个模块（它要解析连接器去造 S3 存储），
 * 而主进程的准入白名单不允许它拉进文案字典。返回键让两边各取所需：
 * 渲染层 `t(key)`，主进程只把键当字符串传下去。
 */
export function resolveMessageKey(
  r: Exclude<ResolveResult, { ok: true }>,
): { key: MsgId; args?: Record<string, string> } {
  switch (r.reason) {
    case 'missing':
      return { key: 'connector.error.missing' }
    case 'unknown-kind':
      return { key: 'connector.error.unknownKindNamed', args: { kind: r.kind } }
    case 'incomplete':
      return { key: 'connector.error.incomplete' }
  }
}

/* ------------------------------------------------------------ 增删改 */

/** 新 id（不依赖 uuid 库：这是**设备状态**的 id，不进库、不参与同步，不需要 UUIDv7 的时间序） */
export function newConnectorId(rand: () => number = Math.random): string {
  let s = ''
  for (let i = 0; i < 32; i++) s += Math.floor(rand() * 16).toString(16)
  return s
}

/**
 * 加一条（`config` 按声明填缺省值；密钥留空，等用户填）。
 *
 * `args.config` 是**调用方预设的非密钥值**（例如新连接器的前缀默认成逻辑库 id）。
 * 它只覆盖声明里存在的非密钥字段：密钥没有进 `config` 的路——这一点由这里守住，
 * 而不是靠调用方记得别传。
 */
export function addConnector(
  state: ConnectorState,
  args: { kind: string; name: string; id?: string; config?: Readonly<Record<string, string>> },
): ConnectorState {
  const decl = declOf(args.kind)
  const config: Record<string, string> = {}
  for (const f of decl?.fields ?? []) {
    if (f.secret) continue
    const given = args.config?.[f.key]
    if (given !== undefined) config[f.key] = given
    else if (f.default !== undefined) config[f.key] = f.default
  }
  const record: ConnectorRecord = { id: args.id ?? newConnectorId(), kind: args.kind, name: args.name, config }
  return { records: [...state.records, record] }
}

/**
 * **改一条**（`values` 是整份扁平表单）。
 *
 * 返回**两半**：新的 `state`（只含非密钥）与 `secrets`（要交给主进程钥匙串的那部分）。
 * 调用方必须把 `secrets` 送出去——留在自己手里等于凭据回到了渲染层。
 *
 * 为什么分开返回而不是直接写进去：`ConnectorState` 里根本没有装密钥的地方
 * （见它的注释），所以「忘了送出去」在类型上不会静默发生——`secrets` 就在返回值里，
 * 不处理它编译不报错，但 `updateConnector` 的调用点只有一处（设置面），可审。
 */
export function updateConnector(
  state: ConnectorState,
  id: string,
  values: Readonly<Record<string, string>>,
  name: string,
): { state: ConnectorState; secrets: Record<string, string> } {
  const record = state.records.find((r) => r.id === id)
  if (!record) return { state, secrets: {} }
  const { config, secretFields, secrets } = splitByDecl(record.kind, values)
  /**
   * **密钥「缺席」＝不改**：表单永远拿不到密钥值（它在钥匙串里），
   * 所以不能用「这次没带这个键」推断「用户清掉了」——否则改一次名字或普通字段，
   * 都会把「这一格有值」的元信息抹掉，下一屏又把它标成必填。
   */
  const kept = (record.secretFields ?? []).filter((k) => values[k] === undefined || values[k] === '')
  const nextSecretFields = [...new Set([...secretFields, ...kept])]
  return {
    state: {
      records: state.records.map((r) => (r.id === id ? { ...r, name, config, secretFields: nextSecretFields } : r)),
    },
    secrets,
  }
}

/**
 * 删一条。
 *
 * ⚠️ **不检查引用**：调用方（设置面）负责在删除前告诉用户「还有 N 处在用它」。
 * 这里不查是因为「引用」可能住在库的各个角落（同步设置、以后的 AI 配置），
 * 连接器层不认识它们；硬查会把这一层变成一个需要知道所有消费者的中心。
 * 悬空引用的行为是**确定的**：`resolveConnector` 返回 `missing`，用它的地方给一句人话。
 */
export function removeConnector(state: ConnectorState, id: string): ConnectorState {
  return { records: state.records.filter((r) => r.id !== id) }
}

/**
 * **一条记录在表单里的扁平值**。
 *
 * 密钥字段**不给值**（渲染层没有它）——它们出现在表里是为了让 UI 知道
 * 「有这一格」，值由用户重新输入时覆盖。
 */
export function flatValues(state: ConnectorState, id: string): Record<string, string> {
  const record = state.records.find((r) => r.id === id)
  return record ? { ...record.config } : {}
}

/* ------------------------------------------------------------ 自动绑定 */

/** 一个「待绑定的引用位」：用在哪、要哪种 kind */
export interface BindingSlot {
  /** 调用方自己的标识（例如 `sync.s3`）；回调据此写回 */
  slot: string
  /** 只接受这种 kind；缺省 ＝ 任意 */
  kind?: string
}

/**
 * **同类唯一时自动绑定**（参考「勾选」的默认值问题）。
 *
 * 判据只有一条：**候选恰好一个**才绑。
 *   · 0 个 ⇒ 用户还没建，留空（UI 提示「去加一条」）；
 *   · ≥2 个 ⇒ 选择是用户的决定，不能替他挑——留空并提示「有多条，选一条」。
 *
 * 为什么这条值得单独一个函数：它是「多个实例」与「开箱可用」之间的唯一折中。
 * 若默认总是绑第一条，用户加第二个桶时会发现「同步悄悄换桶了」；
 * 若从不自动绑，每个新库都要手动选一次，而绝大多数人只有一个。
 *
 * ⚠️ 只对**尚未选择**的槽生效（`current` 为空）——已有选择永不被覆盖。
 */
export function autoBind(
  state: ConnectorState,
  slots: readonly BindingSlot[],
  current: Readonly<Record<string, ConnectorRef | undefined>>,
): Record<string, ConnectorRef> {
  const out: Record<string, ConnectorRef> = {}
  for (const slot of slots) {
    if (current[slot.slot]) continue
    const candidates = state.records.filter((r) => !slot.kind || r.kind === slot.kind)
    if (candidates.length === 1) out[slot.slot] = { connectorId: candidates[0]!.id }
  }
  return out
}

/**
 * **kind 创建后不可改**。
 *
 * 为什么不做「改 kind」：不同 kind 的字段表不同，改 kind 等于把一条记录换成另一种
 * 连接——旧字段全部无意义、新字段全部待填。那不是「编辑」，是「删了重建」。
 * 做成显式两步（删 + 加）反而更诚实：新记录拿到新 id，悬空引用也就能被看见。
 *
 * 这个函数存在的意义是**让「不可改」成为可判定的**：`updateConnector` 不接受 kind，
 * 而想改 kind 的调用方会在这里拿到一个明确的 `false`，而不是一个静默的半改状态。
 */
export function canChangeKind(from: string, to: string): boolean {
  return from === to
}
