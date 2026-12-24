/**
 * **按配置造一个存储**（主进程）：三种存储对上层长得一样。
 */
import type { RemoteStore } from '../../src/core/sync/engine.ts'
import type { TargetKind, TargetValues } from '../../src/core/sync/target.ts'
import type { Transport } from '../net/transport.ts'
import { FolderStore, FolderError } from './folder-store.ts'
import { S3Store, S3Error } from './s3-store.ts'
import { WebDavStore, WebDavError } from './webdav-store.ts'

/** 引擎要的那几个动作之外，设置页还要能「试一下」和「看看里面有没有东西」 */
export interface SyncTarget extends RemoteStore {
  listWithTime(prefix: string): Promise<{ name: string; at: number }[]>
  /** 验证地址、凭据、读写权限；不行就抛 */
  probe(): Promise<void>
  hasAnyObject(): Promise<boolean>
}

export function createTarget(kind: TargetKind, values: TargetValues, secret: string, http?: Transport): SyncTarget {
  const v = (key: string): string => values[key] ?? ''
  const opts = http ? { fetch: http } : {}
  switch (kind) {
    case 'folder':
      return new FolderStore(v('path'))
    case 'webdav':
      return new WebDavStore({ url: v('url'), username: v('username'), password: secret }, opts)
    case 's3':
      return new S3Store(
        {
          endpoint: v('endpoint'),
          region: v('region') || 'us-east-1',
          bucket: v('bucket'),
          accessKeyId: v('accessKeyId'),
          secretAccessKey: secret,
          forcePathStyle: v('forcePathStyle') !== 'false',
        },
        opts,
      )
  }
}

/**
 * **失败 → 原因码**（界面翻成一句人话）。认不出的状态码如实带出来，不猜。
 */
export function targetFailureReason(err: unknown): string {
  if (err instanceof FolderError) return err.code
  if (err instanceof S3Error || err instanceof WebDavError) {
    if (err.status === 401 || err.status === 403) return 'auth'
    if (err.status === 404 || err.status === 409) return 'not-found'
    if (err.status === 429 || err.status === 503) return 'throttled'
    if (err.status === 507) return 'full'
    return `http ${err.status}`
  }
  return 'network'
}
