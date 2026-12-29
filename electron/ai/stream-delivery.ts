export const AI_STREAM_CHANNEL = 'qua:ai/stream'

/** invoke replies and webContents.send can race. A marker on the event channel follows every delta. */
export function finishAiStream(ticket: unknown, reply: unknown, send: (marker: { streamEnd: number }) => void): unknown {
  if (typeof ticket !== 'number' || !Number.isSafeInteger(ticket) || ticket <= 0) return reply
  try {
    send({ streamEnd: ticket })
  } catch {
    return reply
  }
  return { streamEnd: ticket, reply }
}

export function createAiStreamDelivery() {
  let next = 0
  const pending = new Map<number, () => void>()
  return {
    receive(raw: unknown): void {
      if (raw && typeof raw === 'object' && 'streamEnd' in raw && typeof raw.streamEnd === 'number') {
        pending.get(raw.streamEnd)?.()
      }
    },
    async invoke(call: (ticket: number) => Promise<unknown>): Promise<unknown> {
      const ticket = ++next
      const end = Promise.withResolvers<void>()
      pending.set(ticket, end.resolve)
      try {
        const message = await call(ticket)
        if (!message || typeof message !== 'object' || !('streamEnd' in message)
          || message.streamEnd !== ticket || !('reply' in message)) return message
        await end.promise
        return message.reply
      } finally {
        pending.delete(ticket)
      }
    },
  }
}
