/**
 * **一次请求最多等多久**：固定 30 秒，再按上传的大小加（按 64KB/s 的慢网算）。
 *
 * 只给固定值会让大块在慢网上永远传不完：每次都在快传完时被掐断、重来。
 */
export function timeoutFor(uploadBytes: number, baseMs = 30_000): number {
  return baseMs + Math.ceil(uploadBytes / 64)
}
