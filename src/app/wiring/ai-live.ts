import { assistantChatText } from '../../core/ai/assistant.ts'

/** Bind one run's event listener without losing synchronous first events or cleanup reentry. */
export function bindLiveEvents(
  runId: string,
  subscribe: ((runId: string, listener: (event: unknown) => void) => () => void) | undefined,
  isCurrent: () => boolean,
  receive: (event: unknown) => void,
  onFailure: () => void,
): () => void {
  let active = true
  let unsubscribe = () => {}
  const cleanup = () => {
    if (!active) return
    active = false
    unsubscribe()
  }
  if (subscribe) {
    try {
      unsubscribe = subscribe(runId, event => {
        if (active && isCurrent()) receive(event)
      })
      if (!isCurrent()) cleanup()
    } catch {
      active = false
      onFailure()
    }
  }
  return cleanup
}

export function liveSnapshotText(
  stream: Readonly<{ text: string }>,
  jsonMode: boolean,
  decodeJson: (text: string, mode?: 'chat') => string,
  question = '',
): () => string {
  let decoded: string | undefined
  return () => decoded ??= jsonMode ? decodeJson(stream.text) : assistantChatText(stream.text, question, decodeJson)
}
