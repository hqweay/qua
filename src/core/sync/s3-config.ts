/**
 * **库级 S3 配置**（纯函数：字段声明、校验、拆分、解析）。
 *
 * ## 为什么是「库级」而不是连接器
 *
 * S3 回答的是「**这个库**的内容往哪个桶去」——它是库的属性，不是这台机器能连什么。
 * 做成设备级连接器再让库去「选」，配置与选择就分居两层：换桶、共用一条连接器、
 * 选中悬空都成了要单独处理的错。
 *
 * ## 密钥不进库
 *
 * 非密钥字段随库设置走（`settings` 表的 `sync-s3` 一格）；`secretAccessKey`
 * 只进本机钥匙串，按库 id 分开。导出的库、同步的内容里都没有它。
 */
import type { MsgId } from '../infra/msg.ts'

/** 一个字段的声明（同步页按它渲染，校验按它判） */
export interface S3FieldDecl {
  key: S3Key
  label: MsgId
  hint?: MsgId
  /** 是不是密钥：是 ⇒ 只进钥匙串，不进库设置、不回显 */
  secret?: boolean
  required?: boolean
  placeholder?: string
  type: 'text' | 'url' | 'password' | 'select'
  options?: readonly { value: string; label: MsgId }[]
  default?: string
}

export type S3Key = 'endpoint' | 'region' | 'bucket' | 'accessKeyId' | 'secretAccessKey' | 'forcePathStyle'

/** 表单值（含密钥；密钥只在一次保存的调用里经过，不落库） */
export type S3Values = Record<S3Key, string>

/** 随库走的那半（非密钥） */
export interface S3Stored {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  forcePathStyle: string
}

export const S3_FIELDS: readonly S3FieldDecl[] = [
  { key: 'endpoint', label: 'sync.s3.endpoint', type: 'url', required: true, placeholder: 'https://s3.us-east-1.amazonaws.com' },
  { key: 'region', label: 'sync.s3.region', type: 'text', required: true, default: 'us-east-1' },
  { key: 'bucket', label: 'sync.s3.bucket', type: 'text', required: true },
  { key: 'accessKeyId', label: 'sync.s3.accessKeyId', type: 'text', required: true },
  { key: 'secretAccessKey', label: 'sync.s3.secretAccessKey', type: 'password', required: true, secret: true },
  {
    key: 'forcePathStyle',
    label: 'sync.s3.pathStyle',
    hint: 'sync.s3.pathStyle.hint',
    type: 'select',
    default: 'true',
    options: [
      { value: 'true', label: 'sync.s3.pathStyle.path' },
      { value: 'false', label: 'sync.s3.pathStyle.vhost' },
    ],
  },
]

/** 库 `settings` 表里存非密钥配置的键（与库目录绑定；密钥在钥匙串） */
export const SYNC_S3_SETTING = 'sync-s3'

/** 一条校验失败 */
export interface S3Issue {
  field: S3Key | null
  message: MsgId
}

/**
 * **校验一份表单值**。
 *
 * 只判「填得对不对」（必填、URL 形状、值域），不做连通性测试——那是
 * 「测试连接」按钮的事（要发网络请求），不在打字路径上跑。
 * 密钥是否「已有值」由调用方告诉这里（`hasSecret`）：表单里的空串表示「不改」。
 */
export function validateS3Values(values: Partial<S3Values>, hasSecret: boolean): S3Issue[] {
  const out: S3Issue[] = []
  for (const f of S3_FIELDS) {
    if (f.secret) {
      if (f.required && !hasSecret && (values.secretAccessKey ?? '') === '') {
        out.push({ field: f.key, message: 'sync.s3.error.required' })
      }
      continue
    }
    const v = (values[f.key] ?? '').trim()
    if (f.required && v === '') {
      out.push({ field: f.key, message: 'sync.s3.error.required' })
      continue
    }
    if (v === '') continue
    if (f.type === 'url' && !isHttpUrl(v)) out.push({ field: f.key, message: 'sync.s3.error.badUrl' })
    if (f.type === 'select' && f.options && !f.options.some((o) => o.value === v)) {
      out.push({ field: f.key, message: 'sync.s3.error.badOption' })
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

/** 缺省值（新表单的起点） */
export function emptyS3Values(): S3Values {
  const out = {} as S3Values
  for (const f of S3_FIELDS) out[f.key] = f.secret ? '' : (f.default ?? '')
  return out
}

/**
 * **把表单值拆成两半**。
 *
 * `stored` 进库设置（非密钥）；`secret` 只交给钥匙串。
 * 「空串 ＝ 不改」在调用方处理：这里拿到空密钥就返回 `''`，由调用方决定沿用旧值。
 */
export function splitS3Values(values: Partial<S3Values>): { stored: S3Stored; secret: string } {
  const v = (k: S3Key): string => (values[k] ?? '').trim()
  return {
    stored: {
      endpoint: v('endpoint'),
      region: v('region') || 'us-east-1',
      bucket: v('bucket'),
      accessKeyId: v('accessKeyId'),
      forcePathStyle: v('forcePathStyle') || 'true',
    },
    secret: values.secretAccessKey ?? '',
  }
}

/**
 * 解析库设置里那格 JSON。
 *
 * 认不出 ⇒ `null`（「还没配」）；字段缺省按空串补——「配了一半」由 `validate`
 * 报出来，而不是在这里猜。密钥不在里面。
 */
export function parseS3Stored(raw: string | null | undefined): S3Stored | null {
  if (!raw) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  const str = (k: S3Key): string => (typeof o[k] === 'string' ? (o[k] as string) : '')
  return {
    endpoint: str('endpoint'),
    region: str('region') || 'us-east-1',
    bucket: str('bucket'),
    accessKeyId: str('accessKeyId'),
    forcePathStyle: str('forcePathStyle') || 'true',
  }
}

/** 一份已存的配置是否**能拿去同步**（字段齐 ＋ 钥匙串里有密钥） */
export function isS3Complete(stored: S3Stored | null, hasSecret: boolean): boolean {
  if (!stored) return false
  if (!hasSecret) return false
  return validateS3Values({ ...stored, secretAccessKey: '' }, true).length === 0
}
