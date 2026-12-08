/**
 * **S3 兼容对象存储适配器**（主进程；`RemoteStore` 的一种实现）。
 *
 * ## 为什么自己签 SigV4，不引 SDK
 *
 * 我们只需要四个动作（PUT／GET／LIST／DELETE）。AWS SDK 会把「凭据解析链、
 * 重试策略、区域重定向、凭证刷新」整套拖进来，而**我们的凭据只有一种**
 * （用户填的 access key ＋ secret，存在连接器配置里）。
 * 自己签名的代价是约 80 行 HMAC，换来的是：无额外依赖、可审计、可控的失败行为。
 *
 * ## 三条与协议有关的形状
 *
 * 1. **名字即地址**：键原样拼进 URL 路径（已按 RFC 3986 编码）。我们的键只含
 *    `[A-Za-z0-9/_.-]`（包名是 `logs/<dev>/<seq12>`），不需要额外处理。
 *    端点形状有两种：端点不带桶（桶拼进 path 或虚拟主机）与**端点自己已带桶名**
 *    （`https://<bucket>.<域名>`，七牛这类服务就是这么给的）。后者不能再拼一次桶——
 *    否则对象键多一层 `<bucket>/`，PUT 成功但 LIST 永远空。
 * 2. **LIST 用 `ListObjectsV2`**：返回按 key 字典序排列，正是我们需要的
 *    「按名字排序即按序号排序」。
 * 3. **DELETE 幂等**：S3 对不存在的 key 返回 204，正好符合 GC 的语义
 *    （重删不是错误）。
 *
 * ## 不用条件写
 *
 * 整套协议**不需要** `If-Match`／`If-None-Match`：各设备只写自己的前缀，
 * 写冲突在结构上不存在。所以「provider 支不支持条件写」这个问题消失——
 * 任何实现了四个基本动作的 S3 兼容服务都能用。
 */
import { createHash, createHmac } from 'node:crypto'
import type { RemoteStore } from '../../src/core/sync/engine.ts'
import type { Transport } from '../net/transport.ts'
import { withRetry, type RetryBudget, type RetryClock } from './retry.ts'

/** 连接配置（未来由「连接器」面板填；这里只定形状） */
export interface S3Config {
  /** 端点；AWS 是 `https://s3.<region>.amazonaws.com`，R2 是 `https://<account>.r2.cloudflarestorage.com` */
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /**
   * 路径风格 vs 虚拟主机风格。
   *
   * MinIO 默认路径风格（`endpoint/bucket/key`），AWS 两种都行，R2 两种都行。
   * 默认路径风格：它对自建服务更友好，且不依赖通配 DNS。
   */
  forcePathStyle?: boolean
}

/** S3 的一次错误（带状态码与响应体，便于诊断） */
export class S3Error extends Error {
  readonly status: number
  readonly code: string
  readonly body: string

  constructor(status: number, code: string, body: string) {
    super(`s3 ${status} ${code}: ${body.slice(0, 200)}`)
    this.status = status
    this.code = code
    this.body = body
  }
}

/** 供断言用：AWS 的 `x-amz-content-sha256` 常量（空体） */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Uint8Array, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

/** RFC 3986 编码：S3 要求 `/` 在路径里不编码，其余按标准转义 */
function uriEncode(s: string, encodeSlash = true): string {
  return s
    .split('')
    .map((c) => {
      if (/[A-Za-z0-9\-_.~]/.test(c)) return c
      if (c === '/' && !encodeSlash) return c
      return `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
    })
    .join('')
}

/** 一次请求的签名结果 */
export interface SignedRequest {
  url: string
  headers: Record<string, string>
}

/**
 * **签一个 SigV4 请求**（v4 的四个规范部分：canonical request → string to sign → key → signature）。
 *
 * 导出是为了单测：签名的正确性**只能靠对拍**（拿 AWS 官方示例的已知输入输出比）。
 * 把它藏在 `S3Store` 里就只能靠「跑真桶」验证，而那条路用户要自己走。
 */
export function signRequest(args: {
  method: 'GET' | 'PUT' | 'DELETE' | 'POST'
  /** 完整 URL（已含 bucket） */
  url: string
  /** 已排序的查询串（不含 `?`）；空 ⇒ 空串 */
  query: string
  /** 要参与签名的头（小写名）；`host` 与 `x-amz-*` 必须在内 */
  headers: Record<string, string>
  bodyHash: string
  accessKeyId: string
  secretAccessKey: string
  region: string
  /** `20231203T120000Z` 形状 */
  amzDate: string
  /** `20231203` */
  dateStamp: string
}): SignedRequest {
  const u = new URL(args.url)
  const canonicalUri = u.pathname || '/'
  const canonicalQuery = args.query
  const headers: Record<string, string> = {
    ...args.headers,
    host: u.host,
    'x-amz-content-sha256': args.bodyHash,
    'x-amz-date': args.amzDate,
  }
  const names = Object.keys(headers)
    .map((h) => h.toLowerCase())
    .sort()
  const canonicalHeaders = names.map((h) => `${h}:${(headers[h] ?? '').trim()}\n`).join('')
  const signedHeaders = names.join(';')

  const canonicalRequest = [
    args.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    args.bodyHash,
  ].join('\n')

  const scope = `${args.dateStamp}/${args.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', args.amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const kDate = hmac(`AWS4${args.secretAccessKey}`, args.dateStamp)
  const kRegion = hmac(kDate, args.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    url: args.url,
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${args.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  }
}

/** `20231203T120000Z` 与 `20231203` */
function amzDates(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

/**
 * **S3 实现**（`RemoteStore`）。
 *
 * 键就是桶内路径：**一个桶服务一个库**（同思源的 S3 同步——它也没有可配的前缀，
 * 多工作区靠换桶而不是换目录）。桶根的固定命名空间：`logs/`、`snapshots/`、
 * `logs/`、`snapshots/`、`chunks/`（资产块）、`segments/`（快照分片）、`assets/`（资产清单）、`lib/meta`。
 */
export class S3Store implements RemoteStore {
  private readonly cfg: S3Config
  private readonly now: () => Date
  private readonly fetchImpl: Transport

  /** 单次请求的超时（毫秒）：没有它，一个挂起的连接会让整轮同步永远 busy */
  private readonly timeoutMs: number
  private readonly retry: RetryBudget
  private readonly clock: RetryClock | undefined
  /**
   * 退避抖动的随机源。生产留空 ＝ `Math.random`；测试注入确定值，
   * 否则 `backoffMs` 的全抖动可能一直抽到 0，总时长预算永远不触发。
   */
  private readonly random: (() => number) | undefined

  constructor(
    cfg: S3Config,
    opts: {
      now?: () => Date
      fetch?: Transport
      timeoutMs?: number
      retry?: RetryBudget
      clock?: RetryClock
      random?: () => number
    } = {},
  ) {
    this.cfg = cfg
    this.now = opts.now ?? (() => new Date())
    this.fetchImpl = opts.fetch ?? fetch
    this.timeoutMs = opts.timeoutMs ?? 30_000
    this.retry = opts.retry ?? { attempts: 3, baseDelayMs: 500, maxDelayMs: 8_000, totalMs: 20_000 }
    this.clock = opts.clock
    this.random = opts.random
  }

  /**
   * **端点自己是否已经带上了桶名**（host 是 `<bucket>.<域名>`，或 host 就是桶名）。
   *
   * 七牛、部分自建网关给的端点形状就是「桶已经进 host」：
   * `https://<bucket>.s3.<region>.example.com`。此时若再按路径风格把桶拼进 path，
   * 对象键会多出一层 `<bucket>/`——PUT 看着成功，`list('logs/')` 却永远空，
   * 两台机器互相看不见（真机上撞过）。
   *
   * 判据只看 host：桶已经在地址里，寻址风格就无从谈起了，用户选哪一档都按这一种走。
   */
  private bucketInEndpoint(): boolean {
    try {
      const host = new URL(this.cfg.endpoint).hostname.toLowerCase()
      const bucket = this.cfg.bucket.toLowerCase()
      return host === bucket || host.startsWith(`${bucket}.`)
    } catch {
      return false
    }
  }

  /**
   * **桶根 URL**（不带尾斜杠）：PUT／GET／DELETE／LIST 共用同一套寻址。
   *
   * `list` 之前自己拼 `${endpoint}/${bucket}`，与 `urlOf` 分叉：选了虚拟主机风格时
   * 写入进 host、列出却走 path，两处不是同一个桶根。统一到这里，两者不可能再漂。
   */
  private bucketRoot(): string {
    const base = this.cfg.endpoint.replace(/\/+$/, '')
    if (this.bucketInEndpoint()) return base
    if (this.cfg.forcePathStyle === false) {
      const u = new URL(base)
      u.host = `${this.cfg.bucket}.${u.host}`
      return u.toString().replace(/\/+$/, '')
    }
    return `${base}/${this.cfg.bucket}`
  }

  /** 一个键的完整 URL（路径风格 or 虚拟主机风格；桶已在端点里时直接用端点） */
  private urlOf(key: string): string {
    return `${this.bucketRoot()}/${uriEncode(key.replace(/^\/+/, ''), false)}`
  }

  private async send(args: {
    method: 'GET' | 'PUT' | 'DELETE' | 'POST'
    key: string
    query?: string
    body?: Uint8Array
    headers?: Record<string, string>
  }): Promise<Response> {
    // 桶级请求（`?delete`）没有对象键：地址是桶根本身，不能多一个尾斜杠（签名按 pathname 算）
    const url = args.key === '' ? this.bucketRoot() : this.urlOf(args.key)
    const bodyHash = args.body ? sha256Hex(args.body) : EMPTY_SHA256
    const { amzDate, dateStamp } = amzDates(this.now())
    const signed = signRequest({
      method: args.method,
      url,
      query: args.query ?? '',
      headers: args.headers ?? {},
      bodyHash,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      amzDate,
      dateStamp,
    })
    // 查询串参与签名，也必须真的发出去（`?delete` 是删除请求的语义位）
    const requestUrl = args.query ? `${signed.url}?${args.query}` : signed.url
    /**
     * **每次请求都有超时**：`fetch` 自己不会超时，一个不响应的连接会挂住整轮同步。
     * 超时用 `AbortSignal.timeout`（它抛 `TimeoutError`，`classifyFailure` 认得）。
     */
    return this.fetchImpl(requestUrl, {
      method: args.method,
      headers: signed.headers,
      body: args.body,
      signal: AbortSignal.timeout(this.timeoutMs),
    })
  }

  /**
   * **带重试地跑一次请求**。
   *
   * 重试放在这一层而不是每个调用点：`put`/`get`/`list`/`delete` 的幂等性由协议保证
   * （键是内容寻址或 `(dev, seq)`，同名覆盖安全；DELETE 对不存在的键返回 204），
   * 所以它们可以共用同一条重试策略。
   */
  private sendRetrying(args: Parameters<S3Store['send']>[0]): Promise<Response> {
    /**
     * 判据「要不要重试」需要看状态码，而 `send` 只返回 `Response`——所以在这里把
     * 可重试的响应转成错误，让重试层能分类。**4xx 不转**（除 429）：调用方对 404
     * 有自己的语义（`get` 返回 undefined、`delete` 算成功），提前抛会毁掉它们。
     */
    return withRetry(
      async () => {
        const r = await this.send(args)
        if (r.status === 429 || r.status >= 500) {
          throw new S3Error(r.status, `${args.method}Object`, await r.text())
        }
        return r
      },
      {
        budget: this.retry,
        ...(this.clock !== undefined ? { clock: this.clock } : {}),
        ...(this.random !== undefined ? { random: this.random } : {}),
      },
    )
  }

  async put(name: string, bytes: Uint8Array): Promise<void> {
    const r = await this.sendRetrying({ method: 'PUT', key: name, body: bytes })
    if (!r.ok) throw new S3Error(r.status, 'PutObject', await r.text())
  }

  async get(name: string): Promise<Uint8Array | undefined> {
    const r = await this.sendRetrying({ method: 'GET', key: name })
    // 404 ＝ 没有这个对象，不是错误（协议里「没收到」与「读失败」是两件事）
    if (r.status === 404) return undefined
    if (!r.ok) throw new S3Error(r.status, 'GetObject', await r.text())
    return new Uint8Array(await r.arrayBuffer())
  }

  /**
   * **列一个前缀下的键**（`ListObjectsV2`，自动翻页）。
   *
   * `prefix` 是桶内的真实前缀（`logs/`）；返回的键就是桶内路径。
   *
   * `opts.startAfter` 只在**第一页**发（S3：带 continuation-token 时忽略 start-after）；
   * 协议语义是严格大于，正好对上「已应用到 seq」——包名零填充，名字序即序号序。
   */
  async list(prefix: string, opts: { startAfter?: string } = {}): Promise<string[]> {
    const out: string[] = []
    let token: string | undefined
    let startAfter = opts.startAfter
    for (;;) {
      const xml = await this.listPage(prefix, token, 1000, { startAfter })
      // start-after 只对第一页有意义（后续页由 continuation-token 接着走）
      startAfter = undefined
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
        out.push(decodeXmlEntities(m[1]!))
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
      if (!truncated) break
      const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)
      if (!next) break
      token = decodeXmlEntities(next[1]!)
    }
    return out.sort()
  }

  /**
   * **按前缀列名字与写入时刻**（`LastModified`）：分片 GC 用。
   *
   * 为什么单开而不是复用 `list`：GC 判据要「对象年龄」，而年龄只能来自存储层。
   * 逐个 `get` 拿时间会把十万分片全下载（1GB）；`ListObjectsV2` 本来就在
   * `<Contents>` 里带 `LastModified`，一次列举免费给。
   */
  async listWithTime(prefix: string): Promise<{ name: string; at: number }[]> {
    const out: { name: string; at: number }[] = []
    let token: string | undefined
    for (;;) {
      const xml = await this.listPage(prefix, token, 1000)
      // 每个 `<Contents>` 一个对象：`<Key>` 与 `<LastModified>` 成对
      for (const block of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const body = block[1]!
        const key = /<Key>([^<]*)<\/Key>/.exec(body)
        if (!key) continue
        const when = /<LastModified>([^<]*)<\/LastModified>/.exec(body)
        // 解析不了 ⇒ NaN：GC 的纯判据会把它当「不可信、不删」（保守方向）
        const at = when ? Date.parse(when[1]!) : Number.NaN
        out.push({ name: decodeXmlEntities(key[1]!), at })
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
      if (!truncated) break
      const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)
      if (!next) break
      token = decodeXmlEntities(next[1]!)
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  /**
   * **只列直接子段**（`delimiter=%2F` ⇒ `CommonPrefixes`）：`logs/` → `logs/<dev>/`。
   *
   * 用它枚举设备，比「列全日志区再切名字」少一个数量级：子段数与设备数同阶，
   * 与包数无关。返回带尾斜杠的前缀，按字典序去重。
   */
  async listPrefixes(prefix: string): Promise<string[]> {
    const out = new Set<string>()
    let token: string | undefined
    for (;;) {
      const xml = await this.listPage(prefix, token, 1000, { delimiter: '/' })
      for (const block of xml.matchAll(/<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/g)) {
        const m = /<Prefix>([^<]*)<\/Prefix>/.exec(block[1]!)
        if (m) out.add(decodeXmlEntities(m[1]!))
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
      if (!truncated) break
      const next = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)
      if (!next) break
      token = decodeXmlEntities(next[1]!)
    }
    return [...out].sort()
  }

  /**
   * **连通性探针**：一次 `ListObjectsV2(max-keys=1)`，**不翻页**。
   *
   * 为什么单开而不是调 `list('')`：`list` 会把整个桶翻完（1000/页），
   * 「测连接」不该为了回答一件事走一遍大桶。这一次请求已经能一起验掉
   * endpoint／区域／凭据签名／桶名／列权限——失败码再区分是哪一样。
   */
  async probe(): Promise<void> {
    await this.listPage('', undefined, 1)
  }

  /**
   * **桶根有没有对象**（一次 `max-keys=1`，不翻页；只回答「空不空」）。
   *
   * 给「加入已有库」的探钥用：日志区空有两种——桶真空（新库），或桶里有东西
   * 但不在同步布局下（端点/寻址指错，或旧版本把对象写到了别的前缀）。
   * 后者当成空桶会让加入「成功」，随后本地内容推上去、远端内容永远看不见。
   */
  async hasAnyObject(): Promise<boolean> {
    const xml = await this.listPage('', undefined, 1)
    return /<Key>/.test(xml)
  }

  /** 发一页 ListObjectsV2（签名 ＋ GET）；不合法状态抛 `S3Error` */
  private async listPage(
    prefix: string,
    token: string | undefined,
    maxKeys: number,
    opts: { startAfter?: string; delimiter?: string } = {},
  ): Promise<string> {
    const params: [string, string][] = [
      ['list-type', '2'],
      ['max-keys', String(maxKeys)],
    ]
    // 空前缀（探针／列桶根）就别发这个参数：`prefix=` 与「没有前缀」语义相同，少一段噪音
    if (prefix !== '') params.push(['prefix', prefix])
    if (token) params.push(['continuation-token', token])
    // 带 continuation-token 时 S3 忽略 start-after，所以调用方只在第一页传
    if (opts.startAfter !== undefined && opts.startAfter !== '') params.push(['start-after', opts.startAfter])
    if (opts.delimiter !== undefined) params.push(['delimiter', opts.delimiter])
    params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const query = params.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&')

    const url = this.bucketRoot()
    const { amzDate, dateStamp } = amzDates(this.now())
    const signed = signRequest({
      method: 'GET',
      url,
      query,
      headers: {},
      bodyHash: EMPTY_SHA256,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      amzDate,
      dateStamp,
    })
    const r = await this.fetchImpl(`${signed.url}?${query}`, { method: 'GET', headers: signed.headers })
    if (!r.ok) throw new S3Error(r.status, 'ListObjectsV2', await r.text())
    return r.text()
  }

  async delete(name: string): Promise<void> {
    const r = await this.sendRetrying({ method: 'DELETE', key: name })
    // 204 与 404 都算成功：GC 重删不是错误
    if (!r.ok && r.status !== 404) throw new S3Error(r.status, 'DeleteObject', await r.text())
  }

  /**
   * **批量删**（`DeleteObjects`，单请求 ≤1000）。
   *
   * 为什么值得单开而不是循环 `delete`：截断一次常要删几千个包，逐对象在 1M 库上
   * 是几千次签名往返。S3 的批量接口是 `POST /?delete` ＋ XML 体，
   * 必须带 `Content-MD5`（服务端据此判完整），`Quiet` 只回失败项。
   *
   * 幂等口径与单删相同：不存在的键在成功后不报错（`Deleted` 里有它）。
   */
  async deleteMany(names: readonly string[]): Promise<void> {
    const BATCH = 1000
    for (let i = 0; i < names.length; i += BATCH) {
      const batch = names.slice(i, i + BATCH)
      if (batch.length === 0) continue
      const body = new TextEncoder().encode(
        `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>${batch
          .map((n) => `<Object><Key>${xmlEscape(n)}</Key></Object>`)
          .join('')}</Delete>`,
      )
      const md5 = createHash('md5').update(body).digest('base64')
      // 查询串按签名规则排序（只有一个参数）；`delete` 无值 ⇒ `delete=`
      const r = await this.sendRetrying({
        method: 'POST',
        key: '',
        query: 'delete=',
        body,
        headers: { 'content-md5': md5, 'content-type': 'application/xml' },
      })
      if (!r.ok) throw new S3Error(r.status, 'DeleteObjects', await r.text())
      const text = await r.text()
      // 200 也可能带逐键失败（`<Error>`）；静默当作删掉了会让截断永远清不干净
      if (/<Error>/.test(text)) throw new S3Error(200, 'DeleteObjects', text)
    }
  }
}

/** XML 文本转义（键只含 `[A-Za-z0-9/_.-]`，仍按最坏情况转义） */
function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** XML 里的五个实体（S3 的 key 只可能出现这几种） */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

/**
 * **探针失败 → 给用户看的「哪一类」**（返回键，渲染层翻译）。
 *
 * 三类失败对用户是三件事，不该压成一句「连不上」：
 *   · `auth`（403）：凭据或区域不对——填错 key／secret，或 region 与桶不在一处；
 *   · `not-found`（404）：桶名或端点不对；
 *   · `network`：连不到端点（网络／域名拼错）。
 * 认不出的状态码如实带出来，不猜。
 */
export function probeFailureReason(err: unknown): string {
  if (err instanceof S3Error) {
    if (err.status === 403) return 'auth'
    if (err.status === 404) return 'not-found'
    return `s3 ${err.status}`
  }
  return 'network'
}
