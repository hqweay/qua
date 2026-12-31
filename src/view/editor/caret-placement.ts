export type CaretDestination = 'caret' | 'mirror'
export type CaretPlacement = { row: number; atEnd: boolean; destination: CaretDestination } | null

/** Scan visible rows around the anchor and retain which side supplied the fallback. */
export function caretPlacementOf<T>(
  rows: readonly T[],
  anchor: number,
  destinationOf: (row: T) => CaretDestination | null,
): CaretPlacement {
  if (rows.length === 0) return null
  const at = Math.min(Math.max(anchor, 0), rows.length)
  for (let i = at; i < rows.length; i++) {
    const destination = destinationOf(rows[i]!)
    if (destination) return { row: i, atEnd: false, destination }
  }
  // 删到末尾时要能继续打字。前方只剩镜像才回选它，不把光标放进隐藏的正文。
  let mirror: CaretPlacement = null
  for (let i = at - 1; i >= 0; i--) {
    const destination = destinationOf(rows[i]!)
    if (destination === 'caret') return { row: i, atEnd: true, destination }
    if (destination === 'mirror') mirror ??= { row: i, atEnd: true, destination }
  }
  return mirror
}
