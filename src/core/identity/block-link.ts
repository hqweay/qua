/**
 * 块链接地址：`qua://<逻辑库id>/<块id>`。
 *
 * 两段都是 32 位小写 hex。库 id 用**逻辑库 id**而不是本机目录 id 或设备 id：
 * 目录 id 是副本身份（换机器「加入」同一个桶就变），设备 id 是写者身份，
 * 只有逻辑 id 跨机稳定且不随目录改名／密钥轮换变化。
 *
 * 块 id 也必须留在地址里：实测复制库后同一个块 id 会出现在两个库，
 * 只按块 id 找库会打开错的那一个。
 *
 * 这里是纯函数，主进程解析外部链接和渲染层生成导出串共用同一份判据，
 * 不在两侧各写一遍「什么算合法链接」。
 */
import { isUuidv7Hex } from '../model/ids.ts'
import { isLogicalLibraryId } from './library.ts'

export const BLOCK_LINK_SCHEME = 'qua'

export interface BlockLink {
  logicalLibraryId: string
  blockId: string
}

export type BlockLinkParse =
  | { status: 'ok'; link: BlockLink }
  | { status: 'rejected'; reason: 'scheme' | 'library' | 'block' | 'extra' }

/** 只认精确形状：协议、两个 id、没有 query/hash/端口/用户信息。 */
export function parseBlockLink(raw: string): BlockLinkParse {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return { status: 'rejected', reason: 'scheme' }
  }
  if (u.protocol !== `${BLOCK_LINK_SCHEME}:`) return { status: 'rejected', reason: 'scheme' }
  if (!isLogicalLibraryId(u.hostname)) return { status: 'rejected', reason: 'library' }
  const path = u.pathname
  if (path.length !== 33 || path[0] !== '/' || !isUuidv7Hex(path.slice(1))) {
    return { status: 'rejected', reason: 'block' }
  }
  if (u.search !== '' || u.hash !== '' || u.port !== '' || u.username !== '' || u.password !== '') {
    return { status: 'rejected', reason: 'extra' }
  }
  return { status: 'ok', link: { logicalLibraryId: u.hostname, blockId: path.slice(1) } }
}

/** 地址的唯一产地：导出串与将来的「复制块链接」共用，不另拼字符串。 */
export function buildBlockLink(logicalLibraryId: string, blockId: string): string {
  return `${BLOCK_LINK_SCHEME}://${logicalLibraryId}/${blockId}`
}
