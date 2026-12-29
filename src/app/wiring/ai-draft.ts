import type { WriteControl } from '../../core/ai/code-writer.ts'
import {
  applyAiStreamEvent, createAssistantStreamState, parseAiStreamEnvelope, type AiStreamEvent,
} from '../../core/ai/stream.ts'
import type { LibraryBridge } from '../../core/storage/ipc-adapter.ts'

type DraftBridge = Pick<LibraryBridge, 'onAiStream' | 'aiCancel'>

export function listenToAiRun(
  bridge: DraftBridge | undefined | null, runId: string, receive: (event: AiStreamEvent) => void,
): () => void {
  const off = bridge?.onAiStream?.(payload => {
    const parsed = parseAiStreamEnvelope(payload)
    if (parsed?.runId === runId) receive(parsed.event)
  })
  return off ?? (() => {})
}

/** Each retry has its own transport id. The parent signal cancels only its active call. */
export async function requestAiDraft<T>(
  bridge: DraftBridge,
  control: WriteControl,
  send: (runId: string, stream: boolean) => Promise<T>,
): Promise<T | null> {
  const { signal, preview } = control
  if (signal?.aborted) return null
  const runId = crypto.randomUUID()
  const stream = Boolean(preview && bridge.onAiStream)
  const cancel = (): void => bridge.aiCancel?.(runId)
  let state = createAssistantStreamState()
  const off = stream ? listenToAiRun(bridge, runId, event => {
    if (signal?.aborted || (event.type !== 'text' && event.type !== 'reset')) return
    state = applyAiStreamEvent(state, event)
    preview?.(state.text)
  }) : undefined
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const result = await send(runId, stream)
    return signal?.aborted ? null : result
  } finally {
    signal?.removeEventListener('abort', cancel)
    off?.()
  }
}
