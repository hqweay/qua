/**
 * 主进程 Gist 读取（固定 GitHub API，无 Authorization / 无凭据）。
 *
 * 渲染层只给 Gist id（已由 UI 从 URL/ID 解析），这里重新校验形状后拼固定基址
 * `https://api.github.com/gists/<id>`；不跟随重定向到其它主机（fetch redirect:'error'），
 * 超时 15 秒、响应体上限 1.2 MB。发布不在此处：项目没有 GitHub OAuth/Token 安全授权通道，
 * 发布走手动复制 + 打开 gist.github.com/new（见 docs/代码片段.md）。
 */
import type { Transport } from './net/transport.ts'

export const GIST_FETCH_TIMEOUT_MS = 15_000
export const GIST_FETCH_MAX_BYTES = 1_200_000
const GIST_ID_RE = /^[A-Za-z0-9]{8,32}$/

export type GistFetchErrorCode = 'bad-id' | 'not-found' | 'rate-limit' | 'too-large' | 'timeout' | 'network' | 'server'

export type GistFetchResult =
  | { ok: true; text: string; status: number }
  | { ok: false; code: GistFetchErrorCode; status?: number }

export interface GistFetchOptions {
  timeoutMs?: number
  maxBytes?: number
}
export function gistApiUrlForId(id: string): string {
  return `https://api.github.com/gists/${encodeURIComponent(id)}`
}

export async function fetchGistById(
  http: Transport,
  rawId: unknown,
  options: GistFetchOptions = {},
): Promise<GistFetchResult> {
  if (typeof rawId !== 'string' || !GIST_ID_RE.test(rawId)) return { ok: false, code: 'bad-id' }
  const timeoutMs = options.timeoutMs ?? GIST_FETCH_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? GIST_FETCH_MAX_BYTES
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await http(gistApiUrlForId(rawId), {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'error',
      signal: controller.signal,
    })
    if (!response.ok) {
      if (response.status === 404) return { ok: false, code: 'not-found', status: 404 }
      if (response.status === 403) return { ok: false, code: 'rate-limit', status: 403 }
      return { ok: false, code: 'server', status: response.status }
    }
    const declared = Number(response.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, code: 'too-large', status: response.status }
    const text = await response.text()
    if (new TextEncoder().encode(text).length > maxBytes) return { ok: false, code: 'too-large', status: response.status }
    return { ok: true, text, status: response.status }
  } catch (error) {
    const name = (error as { name?: string } | null)?.name
    if (name === 'AbortError' || name === 'TimeoutError') return { ok: false, code: 'timeout' }
    return { ok: false, code: 'network' }
  } finally {
    clearTimeout(timer)
  }
}
