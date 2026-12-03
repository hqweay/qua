/**
 * **连接器 → S3Config**：把「一条连接器记录 ＋ 它的密钥」翻成 `S3Store` 要的形状。
 *
 * ## 为什么单独一层，而不是让 `S3Store` 直接吃连接器记录
 *
 * `S3Store` 是**协议实现**：它只该知道 `endpoint`／`bucket`／`ak`／`sk`。
 * 连接器记录是**配置存储**的形状：`config` 与 `secrets` 分开、字段名是 UI 的键。
 * 让两者直接耦合会有两个后果：
 *   · 改 UI 字段名就改了协议实现；
 *   · `S3Store` 会拿到一份 `secrets` 的引用，而它**不需要**知道「哪些字段是密钥」。
 *
 * 这一层把「配置形状」与「协议形状」之间的翻译收成一处，且它是纯函数——
 * 可以在不碰网络的前提下测「填的东西对不对」。
 */
import type { ConnectorRecord } from '../../src/core/connectors/connectors.ts'
import type { S3Config } from './s3-store.ts'

/**
 * 把一条已通过校验的 S3 连接器翻成 `S3Config`。
 *
 * 约定：**调用方只在 `resolveConnector` 返回 `ok` 之后调它**——
 * 那时必填项已经过校验，这里只做类型转换与缺省值。
 */
export function s3ConfigOf(record: ConnectorRecord, secrets: Record<string, string>): S3Config {
  const c = record.config
  return {
    endpoint: (c.endpoint ?? '').trim(),
    region: (c.region ?? '').trim() || 'us-east-1',
    bucket: (c.bucket ?? '').trim(),
    // 前缀去掉首尾斜杠：配置里写 `qua/` 与 `qua` 应当等价，否则键会拼出 `qua//dev/…`
    prefix: (c.prefix ?? '').trim().replace(/^\/+|\/+$/g, ''),
    accessKeyId: (c.accessKeyId ?? '').trim(),
    secretAccessKey: secrets.secretAccessKey ?? '',
    /**
     * 只有显式填 `'false'` 才用虚拟主机风格。
     * 缺省走路径风格：它对自建服务（MinIO）更友好，也不依赖通配 DNS。
     */
    forcePathStyle: c.forcePathStyle !== 'false',
  }
}
