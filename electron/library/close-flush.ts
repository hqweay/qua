export type FlushDecision =
  | { status: 'saved' }
  | { status: 'failed' }
  | { status: 'timeout' }
  | { status: 'not-ready' }
  | { status: 'renderer-gone' }

export type CloseDecision =
  | { status: 'closed'; reason: 'saved' | 'not-ready' | 'renderer-gone' }
  | { status: 'blocked'; reason: 'save-failed' | 'timeout' | 'close-failed' }

export function flushAckStatus(requestId: number, raw: unknown): 'saved' | 'failed' | 'stale' {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'stale'
  const ack = raw as { requestId?: unknown; ok?: unknown }
  if (ack.requestId !== requestId || typeof ack.ok !== 'boolean') return 'stale'
  return ack.ok ? 'saved' : 'failed'
}

export function closeAfterFlush(result: FlushDecision, close: () => void): CloseDecision {
  if (result.status === 'failed') return { status: 'blocked', reason: 'save-failed' }
  if (result.status === 'timeout') return { status: 'blocked', reason: 'timeout' }
  try {
    close()
  } catch {
    return { status: 'blocked', reason: 'close-failed' }
  }
  return result.status === 'saved'
    ? { status: 'closed', reason: 'saved' }
    : { status: 'closed', reason: result.status }
}

export function allFlushesAllowClose(results: readonly FlushDecision[]): boolean {
  return results.every((result) => result.status !== 'failed' && result.status !== 'timeout')
}
