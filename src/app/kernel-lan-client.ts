/**
 * 局域网（远程内核）传输：浏览器经 HTTP POST + SSE 连到桌面端 LAN 网关，
 * 复用与 Electron MessagePort 完全相同的 KernelClient / 宿主协议。
 *
 * 这里只做 transport（请求/回复/事件/编码），不碰块语义；二进制资产走独立 HTTP 路由。
 */
import type { KernelLinkLike } from './kernel-client.ts'
import type { LibraryBridge } from '../core/storage/ipc-adapter.ts'
import { decodeWire, encodeWire } from '../core/kernel/wire.ts'

export interface LanConfig {
  libraryId: string
  name: string
}

export async function probeLanConfig(): Promise<LanConfig | null> {
  if (typeof location === 'undefined') return null
  const params = new URLSearchParams(location.search)
  const fromQuery = params.get('library')
  const match = fromQuery ? null : /^\/l\/([^/]+)(?:\/|$)/.exec(location.pathname)
  const libraryId = fromQuery ?? (match ? decodeURIComponent(match[1]!) : null)
  if (!libraryId) return null
  try {
    const res = await fetch(`/api/config?library=${encodeURIComponent(libraryId)}`, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return null
    const raw = (await res.json()) as { ok?: unknown; mode?: unknown; libraryId?: unknown; name?: unknown }
    if (raw.ok === true && raw.mode === 'lan' && typeof raw.libraryId === 'string') {
      return { libraryId: raw.libraryId, name: typeof raw.name === 'string' ? raw.name : raw.libraryId }
    }
  } catch {
    // 不是 LAN 网关（或未配对）⇒ 继续走浏览器本地库
  }
  return null
}

function parseSseData(raw: string): unknown {
  try {
    return decodeWire(JSON.parse(raw))
  } catch {
    return null
  }
}

export function createLanKernelLink(libraryId: string): KernelLinkLike {
  const query = `library=${encodeURIComponent(libraryId)}`
  const listeners = new Set<(data: unknown) => void>()
  const queue: unknown[] = []
  let closed = false
  let source: EventSource | null = null
  let reconnectChecks = 0

  const deliver = (data: unknown): void => {
    if (listeners.size === 0) {
      queue.push(data)
      return
    }
    for (const cb of listeners) cb(data)
  }

  const openEvents = (): void => {
    if (closed || typeof EventSource === 'undefined') return
    source = new EventSource(`/api/events?${query}`)
    source.onmessage = (event) => {
      reconnectChecks = 0
      const msg = parseSseData(String(event.data))
      if (!msg || typeof msg !== 'object') return
      const maybe = msg as { type?: unknown; event?: unknown; body?: unknown }
      if (
        maybe.type === 'event' &&
        maybe.event === 'invalidate' &&
        typeof maybe.body === 'object' &&
        maybe.body !== null &&
        Array.isArray((maybe.body as { topics?: unknown }).topics) &&
        (maybe.body as { topics: unknown[] }).topics.includes('resync')
      ) {
        location.reload()
        return
      }
      deliver(msg)
    }
    source.onerror = () => {
      // 会话失效（桌面端关闭/重启 LAN）时 EventSource 会无限重试；探测一次配置，
      // 401/404 就整页回到配对页，而不是停在一份静默旧快照上。
      reconnectChecks += 1
      if (reconnectChecks < 2) return
      reconnectChecks = 0
      void fetch(`/api/config?${query}`, { credentials: 'same-origin', headers: { accept: 'application/json' } })
        .then((res) => {
          if (res.status === 401 || res.status === 404) location.reload()
        })
        .catch(() => {
          // 网络暂时不可用：保留重连
        })
    }
  }

  openEvents()

  return {
    post(message: unknown): void {
      if (closed) return
      const id = message && typeof message === 'object' && typeof (message as { id?: unknown }).id === 'string'
        ? (message as { id: string }).id
        : ''
      let body: string
      try {
        body = JSON.stringify(encodeWire(message))
      } catch (e) {
        if (id !== '') {
          deliver({
            type: 'reply',
            id,
            ok: false,
            error: { code: 'bad-request', message: e instanceof Error ? e.message : String(e) },
          })
        }
        return
      }
      void fetch(`/api/kernel?${query}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body,
      })
        .then(async (res) => {
          let data: unknown = null
          try {
            data = decodeWire(await res.json())
          } catch {
            data = null
          }
          if (data && typeof data === 'object' && (data as { type?: unknown }).type === 'reply') {
            deliver(data)
            return
          }
          if (id !== '') {
            deliver({
              type: 'reply',
              id,
              ok: false,
              error: { code: res.ok ? 'internal' : 'host-unavailable', message: `http ${res.status}` },
            })
          }
        })
        .catch((e) => {
          if (id !== '') {
            deliver({
              type: 'reply',
              id,
              ok: false,
              error: { code: 'host-unavailable', message: e instanceof Error ? e.message : String(e) },
            })
          }
        })
    },
    onMessage(cb: (data: unknown) => void): void {
      listeners.add(cb)
      while (queue.length > 0) cb(queue.shift())
    },
    close(): void {
      if (closed) return
      closed = true
      source?.close()
      source = null
      listeners.clear()
      queue.length = 0
    },
  }
}

export function createLanBridge(libraryId: string): Partial<LibraryBridge> {
  const base = `/l/${encodeURIComponent(libraryId)}`
  return {
    libraryList: async () => {
      try {
        const res = await fetch('/api/libraries', { credentials: 'same-origin', headers: { accept: 'application/json' } })
        if (!res.ok) return null
        const raw = (await res.json()) as { ok?: unknown; libraries?: unknown }
        if (raw.ok !== true || !Array.isArray(raw.libraries)) return null
        return {
          status: 'ok',
          libraries: raw.libraries
            .filter((item): item is { id: string; name: string } =>
              Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { name?: unknown }).name === 'string'),
            )
            .map((item) => ({ id: item.id, name: item.name })),
        }
      } catch {
        return null
      }
    },
    openLibrary: async (id: string) => {
      location.href = `/?library=${encodeURIComponent(id)}`
      return { status: 'ok' }
    },
    assetPut: async (bytes: ArrayBuffer, mime: string, dims?: { w?: number; h?: number }) => {
      const headers: Record<string, string> = { 'x-qua-mime': mime }
      if (dims?.w !== undefined) headers['x-qua-w'] = String(dims.w)
      if (dims?.h !== undefined) headers['x-qua-h'] = String(dims.h)
      try {
        const res = await fetch(`${base}/asset`, {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: bytes,
        })
        const raw = (await res.json().catch(() => null)) as unknown
        if (raw && typeof raw === 'object') return raw
        return { status: 'error', error: `http ${res.status}` }
      } catch (e) {
        return { status: 'error', error: e instanceof Error ? e.message : String(e) }
      }
    },
    assetPutPath: undefined,
  }
}
