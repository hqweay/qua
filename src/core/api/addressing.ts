/**
 * 机器接口的库寻址参数（网关层寻址，不进 `core.api/*` 命令 args/schema）。
 *
 * 三个端点（`/v1/invoke`、`/v1/assets`、`/mcp`）与 CLI 共用这一份
 * `?library=<id>` 编解码；只保留一个标准入口（不接受 header 第二份口径）。
 * 解析只负责参数形状，库是否存在/是否合法由 `MachineGateway` 对照注册表判定。
 */
import { parseStrictHttpUrl } from '../infra/url.ts'

export const LIBRARY_QUERY_PARAM = 'library'

export type MachineLibraryQuery =
  | { ok: true; library?: string }
  | { ok: false; code: 'bad-args'; message: string }

/** 只允许没有 query 或恰好一个 `library`；未知参数/重复参数直接拒绝，避免拼错时静默落默认库。 */
export function parseMachineLibraryQuery(search: URLSearchParams): MachineLibraryQuery {
  let library: string | undefined
  for (const [key, value] of search) {
    if (key !== LIBRARY_QUERY_PARAM) {
      return { ok: false, code: 'bad-args', message: `unknown query parameter: ${key}` }
    }
    if (library !== undefined) {
      return { ok: false, code: 'bad-args', message: 'library query parameter must appear once' }
    }
    library = value
  }
  return library === undefined ? { ok: true } : { ok: true, library }
}

/** 本机 MCP 端点 URL；`libraryId` 缺省时返回不带 query 的基址（服务端才走 lastOpenedId）。 */
export function machineMcpUrl(port: number, libraryId?: string | null): string {
  const base = `http://127.0.0.1:${port}/mcp`
  return libraryId === undefined || libraryId === null || libraryId === ''
    ? base
    : `${base}?${LIBRARY_QUERY_PARAM}=${encodeURIComponent(libraryId)}`
}

/**
 * 交给子进程的 Qua MCP URL 形状：严格 http(s) 基址（无凭据/fragment）＋ 只允许一个
 * `library` query。外部 MCP 服务器仍走既有 `parseStrictHttpUrl`（不接受 query）——
 * 这里放开只服务 Qua 自己的端点寻址，别把它误用为通用 URL 判据。
 */
export function isMachineMcpUrl(raw: string): boolean {
  if (raw === '' || /[\s\u0000-\u001f\u007f\\]/.test(raw) || raw.includes('#')) return false
  const q = raw.indexOf('?')
  const base = q === -1 ? raw : raw.slice(0, q)
  const search = q === -1 ? '' : raw.slice(q + 1)
  if (parseStrictHttpUrl(base) === null) return false
  if (q !== -1 && !parseMachineLibraryQuery(new URLSearchParams(search)).ok) return false
  return true
}
