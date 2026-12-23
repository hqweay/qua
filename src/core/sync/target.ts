/**
 * **同步存到哪里**（纯判据：有哪几种、各要填什么、填得对不对；零 I/O）。
 *
 * 三种存储走的是同一套协议（`RemoteStore`），差别只有「怎么放一个文件」。所以这里只声明
 * 字段；设置页按声明画，主进程按声明校验，加一种存储不用改界面。
 *
 * ## 归属
 *
 * 非密钥的值存这个库的 `settings` 表（`sync-target`），**不随库同步**：文件夹路径、
 * 内网地址只在这台机器上成立。密钥进系统钥匙串，每种存储一条，换来换去不用重填。
 */
import type { MsgId } from '../infra/msg.ts'
import { isHttpUrl } from '../infra/url.ts'

export type TargetKind = 'folder' | 'webdav' | 's3'

/** 一个字段的声明（同步页按它渲染，校验按它判） */
export interface TargetField {
  key: string
  label: MsgId
  hint?: MsgId
  /** 是不是密钥：是 ⇒ 只进钥匙串，不进库设置、不回显 */
  secret?: boolean
  required?: boolean
  /** 多数人不用管的：收进「更多」里 */
  advanced?: boolean
  placeholder?: string
  type: 'text' | 'url' | 'password' | 'select' | 'folder'
  options?: readonly { value: string; label: MsgId }[]
  default?: string
}

export interface TargetDecl {
  kind: TargetKind
  label: MsgId
  /** 一句话：适合谁、去哪拿要填的东西 */
  hint: MsgId
  fields: readonly TargetField[]
}

/** 一种存储的表单值（含密钥；密钥只在一次保存的调用里经过，不落库） */
export type TargetValues = Record<string, string>

/** 顺序就是设置页上的顺序：越省事的越靠前 */
export const SYNC_TARGETS: readonly TargetDecl[] = [
  {
    kind: 'folder',
    label: 'sync.target.folder',
    hint: 'sync.target.folder.hint',
    fields: [{ key: 'path', label: 'sync.target.folder.path', type: 'folder', required: true }],
  },
  {
    kind: 'webdav',
    label: 'sync.target.webdav',
    hint: 'sync.target.webdav.hint',
    fields: [
      { key: 'url', label: 'sync.target.webdav.url', type: 'url', required: true, placeholder: 'https://dav.jianguoyun.com/dav/' },
      { key: 'username', label: 'sync.target.webdav.username', type: 'text', required: true },
      { key: 'password', label: 'sync.target.webdav.password', hint: 'sync.target.webdav.password.hint', type: 'password', required: true, secret: true },
    ],
  },
  {
    kind: 's3',
    label: 'sync.target.s3',
    hint: 'sync.target.s3.hint',
    fields: [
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
        advanced: true,
        default: 'true',
        options: [
          { value: 'true', label: 'sync.s3.pathStyle.path' },
          { value: 'false', label: 'sync.s3.pathStyle.vhost' },
        ],
      },
    ],
  },
]

export function targetDecl(kind: TargetKind): TargetDecl {
  return SYNC_TARGETS.find((d) => d.kind === kind)!
}

export function isTargetKind(v: unknown): v is TargetKind {
  return SYNC_TARGETS.some((d) => d.kind === v)
}

/** 库 `settings` 表里存非密钥配置的键（与库目录绑定；密钥在钥匙串） */
export const SYNC_TARGET_SETTING = 'sync-target'
/** 只支持 S3 时的旧键：读得到就当成「在用 S3」，下次保存写新键 */
export const LEGACY_S3_SETTING = 'sync-s3'

/** 随库目录走的那半（非密钥）：在用哪种、每种各填了什么、要不要自动同步 */
export interface TargetStored {
  kind: TargetKind
  values: Partial<Record<TargetKind, TargetValues>>
  /** 关掉自动同步；缺省 ＝ 开 */
  auto?: false
}

/** 一条校验失败 */
export interface TargetIssue {
  field: string | null
  message: MsgId
}

/**
 * **逐项校验一种存储的值**。
 *
 * `hasSecret` ＝ 钥匙串里已经有这种存储的密钥：表单从不回显密钥，留空 ＝ 不改。
 */
export function validateTarget(kind: TargetKind, values: TargetValues, hasSecret: boolean): TargetIssue[] {
  const out: TargetIssue[] = []
  for (const f of targetDecl(kind).fields) {
    const v = f.secret ? (values[f.key] ?? '') : (values[f.key] ?? '').trim()
    if (v === '') {
      if (f.required && !(f.secret && hasSecret)) out.push({ field: f.key, message: 'sync.target.error.required' })
      continue
    }
    if (f.type === 'url' && !isHttpUrl(v)) out.push({ field: f.key, message: 'sync.target.error.badUrl' })
    if (f.type === 'select' && f.options && !f.options.some((o) => o.value === v)) {
      out.push({ field: f.key, message: 'sync.target.error.badOption' })
    }
  }
  return out
}

/** 缺省值（新表单的起点）；`from` 里认得的字段盖上去 */
export function targetValuesOf(kind: TargetKind, from: TargetValues = {}): TargetValues {
  const out: TargetValues = {}
  for (const f of targetDecl(kind).fields) out[f.key] = f.secret ? '' : (from[f.key] ?? '').trim() || (f.default ?? '')
  return out
}

/** 拆成「落库的」与「进钥匙串的」：密钥不进 `stored` */
export function splitTargetValues(kind: TargetKind, values: TargetValues): { stored: TargetValues; secret: string } {
  const stored = targetValuesOf(kind, values)
  let secret = ''
  for (const f of targetDecl(kind).fields) {
    if (!f.secret) continue
    delete stored[f.key]
    secret = values[f.key] ?? ''
  }
  return { stored, secret }
}

/** 渲染层／库设置来的一包东西 → 干净的字符串表；形状不对 ⇒ `null` */
export function targetValuesFrom(kind: TargetKind, raw: unknown): TargetValues | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const bag = raw as Record<string, unknown>
  const out: TargetValues = {}
  for (const f of targetDecl(kind).fields) if (typeof bag[f.key] === 'string') out[f.key] = bag[f.key] as string
  return out
}

/** 读库设置；认不出 ⇒ `null`（还没配），不猜半份配置 */
export function parseTargetStored(raw: string | null | undefined, legacyS3?: string | null): TargetStored | null {
  const bag = jsonObject(raw)
  if (bag !== null && isTargetKind(bag.kind)) {
    const values: Partial<Record<TargetKind, TargetValues>> = {}
    const all = bag.values !== null && typeof bag.values === 'object' ? (bag.values as Record<string, unknown>) : {}
    for (const { kind } of SYNC_TARGETS) {
      const v = targetValuesFrom(kind, all[kind])
      if (v !== null) values[kind] = splitTargetValues(kind, v).stored
    }
    return { kind: bag.kind, values, ...(bag.auto === false ? { auto: false as const } : {}) }
  }
  const old = targetValuesFrom('s3', jsonObject(legacyS3))
  return old === null ? null : { kind: 's3', values: { s3: splitTargetValues('s3', old).stored } }
}

function jsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** 在用的那一种**能不能拿去同步**（字段齐 ＋ 需要密钥的话钥匙串里有） */
export function isTargetComplete(stored: TargetStored | null, hasSecret: boolean): boolean {
  if (stored === null) return false
  return validateTarget(stored.kind, stored.values[stored.kind] ?? {}, hasSecret).length === 0
}
