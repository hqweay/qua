/** 字节 → 标准 base64。不依赖 Node Buffer：机器接口与插件桥在渲染侧也要用。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof native.toBase64 === 'function') return native.toBase64()
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x4000) {
    const end = Math.min(i + 0x4000, bytes.length)
    let chunk = ''
    for (let j = i; j < end; j++) chunk += String.fromCharCode(bytes[j]!)
    binary += chunk
  }
  return btoa(binary)
}
