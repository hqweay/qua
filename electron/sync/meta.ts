/**
 * **库的同步 meta**：一个库在所有机器上共用的身份（目前只有逻辑库 id）。
 *
 * ## 为什么是桶里一个对象，而不是库里的块
 *
 * 它属于**同步基建**，不是库内容：用户不该在提纲里看到它、也不该能像块那样删掉它。
 * 而「跨机器相同」又只能靠同步得到 ⇒ 放在桶内固定名字处。
 *
 * ## 固定名字 + 内容加密
 *
 * 名字固定（`lib/meta`），所以能用 `get` 直接读、不需要 listing；
 * 字节用一个**内容对象**封（AAD 不绑位置）——与资产 manifest 同一招：
 * 名字是位置，内容是自解释的 JSON。代价是服务器理论上能把别的内容对象挪到这里，
 * 但内容解出来不是合法 meta ⇒ 按「坏 meta」处理，不采纳、不覆盖。
 */
import { isLogicalLibraryId } from '../../src/core/identity/library.ts'

/** 桶内对象名（桶根，一个桶只服务一个库） */
export const LIBRARY_META_NAME = 'lib/meta'

/** 本机库 `settings` 表里的键（与库目录绑定，不参与同步） */
export const LIBRARY_ID_SETTING = 'lib-id'

/** 库实例的写入者 id（日志前缀／HLC tie-break；跨重启稳定，join 时换新） */
export const WRITER_ID_SETTING = 'sync-writer-id'

/**
 * **本机记住的远端世代**（meta 里的 `gen`）。
 *
 * 它给本地同步簿记（hash／游标／时钟）标了「这是对哪一代远端的缓存」：
 * 桶被清、换桶、整目录克隆后 meta 换了 gen，本机一比对就知道缓存陈旧，
 * 整份作废重建——否则 value_hash 会把「上次记过」误当成「远端还在」，静默不推。
 */
export const META_GEN_SETTING = 'sync-meta-gen'

export interface LibraryMeta {
  v: 1
  /** 逻辑库 id（跨机器稳定；将来进跨库链接） */
  id: string
  /** 远端世代：meta 被重建时换新，驱动本地簿记失效 */
  gen: string
}

/** 编码成落盘字节（明文；加密由调用方做） */
export function encodeLibraryMeta(meta: LibraryMeta): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ v: 1, id: meta.id, gen: meta.gen }))
}

/**
 * 解析桶里那份 meta。
 *
 * 认不出 ⇒ `null`（版本不对／不是对象／id 形状不对）：**不猜**。
 * 猜一个 id 等于把这个库挂到别的身份上，而错误会晚到「链接跳到错库」才显现。
 */
export function parseLibraryMeta(raw: Uint8Array | string): LibraryMeta | null {
  let text: string
  if (typeof raw === 'string') text = raw
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    } catch {
      return null
    }
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as { v?: unknown; id?: unknown; gen?: unknown }
  if (v.v !== 1) return null
  if (!isLogicalLibraryId(v.id)) return null
  // 旧 meta 没有 gen：给固定值当世代，它稳定，不会被误判成「换过」
  const gen = typeof v.gen === 'string' && v.gen !== '' ? v.gen : 'legacy'
  return { v: 1, id: v.id, gen }
}
