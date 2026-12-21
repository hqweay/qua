/**
 * 内置 CLI 原生会话输出扫描（纯逻辑、逐行、零 I/O）。
 *
 * 只认各 CLI 已核实的事件/id 字段；不同 id 出现两次记 conflict，由调用方
 * 拒绝把当前轮记到新会话，避免把「切换/重建」当成续接成功。
 */
import type { CliAgentId } from './config.ts'
import { isSafeNativeSessionId } from './native-sessions.ts'

const MAX_LINE_CHARS = 2_000_000

export interface NativeCliScanResult {
  nativeId: string | null
  conflict: boolean
}

function objectOf(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
}

function safeId(value: unknown): string | null {
  return isSafeNativeSessionId(value) ? value : null
}

function candidateOf(agent: CliAgentId, o: Record<string, unknown>): string | null {
  const type = typeof o.type === 'string' ? o.type : ''
  if (agent === 'claude') {
    if (type !== 'system' || o.subtype !== 'init') return null
    return safeId(o.session_id)
  }
  if (agent === 'codex') {
    if (type !== 'thread.started') return null
    const thread = objectOf(o.thread)
    return safeId(o.thread_id) ?? safeId(o.threadId) ?? safeId(thread?.id) ?? safeId(o.session_id)
  }
  if (agent === 'opencode') return safeId(o.sessionID)
  if (agent === 'pi' || agent === 'oh-my-pi') return type === 'session' ? safeId(o.id) : null
  if (agent === 'deepseek-harness') {
    return type === 'session' ? safeId(o.sessionId) ?? safeId(o.session_id) : null
  }
  return null
}

export function createNativeCliSessionScanner(agent: CliAgentId): {
  push: (chunk: string) => void
  end: () => NativeCliScanResult
} {
  let buf = ''
  let nativeId: string | null = null
  let conflict = false
  const observe = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed === '' || !trimmed.startsWith('{')) return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return
    }
    const o = objectOf(parsed)
    if (!o) return
    const id = candidateOf(agent, o)
    if (id === null) return
    if (nativeId === null) nativeId = id
    else if (nativeId !== id) conflict = true
  }
  const drainLines = (flush: boolean): void => {
    if (buf.length > MAX_LINE_CHARS && !buf.includes('\n')) {
      buf = ''
      conflict = true
      return
    }
    for (;;) {
      const nl = buf.indexOf('\n')
      if (nl < 0) break
      const line = buf.slice(0, nl).replace(/\r$/, '')
      buf = buf.slice(nl + 1)
      observe(line)
    }
    if (flush && buf !== '') {
      observe(buf)
      buf = ''
    }
  }
  return {
    push(chunk) {
      if (chunk === '') return
      buf += chunk
      drainLines(false)
    },
    end() {
      drainLines(true)
      return { nativeId, conflict }
    },
  }
}

export function scanNativeCliSessionId(agent: CliAgentId, stdout: string): NativeCliScanResult {
  const scanner = createNativeCliSessionScanner(agent)
  scanner.push(stdout)
  return scanner.end()
}
