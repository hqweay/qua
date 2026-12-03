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
 *    `[A-Za-z0-9/_.-]`（包名是 `dev/<dev>/log/<seq12>`），不需要额外处理。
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

/** 连接配置（未来由「连接器」面板填；这里只定形状） */
export interface S3Config {
  /** 端点；AWS 是 `https://s3.<region>.amazonaws.com`，R2 是 `https://<account>.r2.cloudflarestorage.com` */
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /**
   * 库在这个桶里的前缀（多库共用一个桶时靠它分开）。
   *
   * 为什么必填而不是可选：缺省成空串会让「配错桶」变成「悄悄写进别人的库」——
   * 一个显式前缀让这件事至少是可读的。
   */
  prefix: string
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
  method: 'GET' | 'PUT' | 'DELETE'
  /** 完整 URL（已含 bucket 与前缀） */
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
 * 所有键都自动加上配置里的 `prefix`——于是「多库共用一个桶」只是配不同的前缀，
 * 不需要在协议层引入「库 id」这个概念。
 */
export class S3Store implements RemoteStore {
  private readonly cfg: S3Config
  private readonly now: () => Date
  private readonly fetchImpl: typeof fetch

  constructor(cfg: S3Config, opts: { now?: () => Date; fetch?: typeof fetch } = {}) {
    this.cfg = cfg
    this.now = opts.now ?? (() => new Date())
    this.fetchImpl = opts.fetch ?? fetch
  }

  /** 一个键的完整 URL（路径风格 or 虚拟主机风格） */
  private urlOf(key: string): string {
    const base = this.cfg.endpoint.replace(/\/+$/, '')
    const path = `${this.cfg.prefix.replace(/^\/+|\/+$/g, '')}/${key}`.replace(/^\/+/, '')
    if (this.cfg.forcePathStyle === false) {
      const u = new URL(base)
      u.host = `${this.cfg.bucket}.${u.host}`
      u.pathname = `/${uriEncode(path, false)}`
      return u.toString()
    }
    return `${base}/${this.cfg.bucket}/${uriEncode(path, false)}`
  }

  private async send(args: {
    method: 'GET' | 'PUT' | 'DELETE'
    key: string
    query?: string
    body?: Uint8Array
  }): Promise<Response> {
    const url = this.urlOf(args.key)
    const bodyHash = args.body ? sha256Hex(args.body) : EMPTY_SHA256
    const { amzDate, dateStamp } = amzDates(this.now())
    const signed = signRequest({
      method: args.method,
      url,
      query: args.query ?? '',
      headers: {},
      bodyHash,
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.cfg.secretAccessKey,
      region: this.cfg.region,
      amzDate,
      dateStamp,
    })
    return this.fetchImpl(signed.url, {
      method: args.method,
      headers: signed.headers,
      body: args.body,
    })
  }

  async put(name: string, bytes: Uint8Array): Promise<void> {
    const r = await this.send({ method: 'PUT', key: name, body: bytes })
    if (!r.ok) throw new S3Error(r.status, 'PutObject', await r.text())
  }

  async get(name: string): Promise<Uint8Array | undefined> {
    const r = await this.send({ method: 'GET', key: name })
    // 404 ＝ 没有这个对象，不是错误（协议里「没收到」与「读失败」是两件事）
    if (r.status === 404) return undefined
    if (!r.ok) throw new S3Error(r.status, 'GetObject', await r.text())
    return new Uint8Array(await r.arrayBuffer())
  }

  /**
   * **列一个前缀下的键**（`ListObjectsV2`，自动翻页）。
   *
   * `prefix` 是**逻辑前缀**（`dev/`），实际查询时加上配置前缀。
   * 返回的键**去掉配置前缀**——上层看到的是「库内路径」，不是「桶内路径」。
   * 这条分界让「换桶／换前缀」不需要改协议层。
   */
  async list(prefix: string): Promise<string[]> {
    const cfgPrefix = this.cfg.prefix.replace(/^\/+|\/+$/g, '')
    const full = `${cfgPrefix}/${prefix}`.replace(/^\/+/, '')
    const out: string[] = []
    let token: string | undefined
    for (;;) {
      const xml = await this.listPage(full, token, 1000)
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g)) {
        const key = decodeXmlEntities(m[1]!)
        /**
         * **只剥配置前缀，保留逻辑前缀**：上层看到的是「库内路径」(`dev/a/log/…`)。
         * 剥掉逻辑前缀会让调用方拿到 `a/log/…`——它再拼自己的前缀就拼错了。
         */
        out.push(cfgPrefix !== '' && key.startsWith(`${cfgPrefix}/`) ? key.slice(cfgPrefix.length + 1) : key)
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
   * **连通性探针**：一次 `ListObjectsV2(max-keys=1)`，**不翻页**。
   *
   * 为什么单开而不是调 `list('')`：`list` 会把整个桶翻完（1000/页），
   * 「测连接」不该为了回答一件事走一遍大桶。这一次请求已经能一起验掉
   * endpoint／区域／凭据签名／桶名／列权限——失败码再区分是哪一样。
   *
   * 前缀只让它与真实读路径同形：前缀不存在也是 200 空列表，
   * 所以探针**验不出「前缀存在」**，只能验「这套配置能列」。
   */
  async probe(): Promise<void> {
    const cfgPrefix = this.cfg.prefix.replace(/^\/+|\/+$/g, '')
    await this.listPage(cfgPrefix === '' ? '' : `${cfgPrefix}/`, undefined, 1)
  }

  /** 发一页 ListObjectsV2（签名 ＋ GET）；不合法状态抛 `S3Error` */
  private async listPage(prefix: string, token: string | undefined, maxKeys: number): Promise<string> {
    const params: [string, string][] = [
      ['list-type', '2'],
      ['prefix', prefix],
      ['max-keys', String(maxKeys)],
    ]
    if (token) params.push(['continuation-token', token])
    params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const query = params.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&')

    const url = `${this.cfg.endpoint.replace(/\/+$/, '')}/${this.cfg.bucket}`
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
    const r = await this.send({ method: 'DELETE', key: name })
    // 204 与 404 都算成功：GC 重删不是错误
    if (!r.ok && r.status !== 404) throw new S3Error(r.status, 'DeleteObject', await r.text())
  }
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
