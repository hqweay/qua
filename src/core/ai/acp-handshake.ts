import { acpClientCapabilities, acpSessionSystemPromptSupported, parseAcpObject } from './acp.ts'
import { parseAcpInitializeCapabilities, type AcpCapabilities } from './acp-registry.ts'

export type AcpProtocolVersion = 1 | 2

export function acpInitializeParams(version: AcpProtocolVersion, probe = false): Record<string, unknown> {
  if (version === 1) {
    return {
      protocolVersion: 1,
      clientCapabilities: probe ? {} : acpClientCapabilities(),
      clientInfo: { name: 'Qua', version: '0.1.0' },
    }
  }
  return {
    protocolVersion: 2,
    capabilities: {},
    info: { name: 'Qua', version: '0.1.0' },
  }
}

export type AcpHandshakeResult =
  | { ok: false; error: string }
  | { ok: true; version: AcpProtocolVersion; caps: AcpCapabilities; systemPrompt: boolean }

export function parseAcpHandshake(raw: unknown, requested: AcpProtocolVersion): AcpHandshakeResult {
  const result = parseAcpObject(raw)
  const invalid = { ok: false, error: 'bad-initialize-response' } as const
  if (!result || (result.authMethods !== undefined && !Array.isArray(result.authMethods))) return invalid
  const version = result.protocolVersion
  if ((version !== 1 && version !== 2) || version > requested) {
    return { ok: false, error: 'unsupported-protocol-version' }
  }
  let systemPrompt: boolean
  if (version === 2) {
    const info = parseAcpObject(result.info)
    const capabilities = parseAcpObject(result.capabilities)
    if (!info || typeof info.name !== 'string' || !info.name.trim()
      || typeof info.version !== 'string' || !info.version.trim() || !capabilities) return invalid
    systemPrompt = parseAcpObject(parseAcpObject(capabilities.session)?.systemPrompt) !== null
  } else {
    if (result.agentCapabilities !== undefined && !parseAcpObject(result.agentCapabilities)) return invalid
    systemPrompt = acpSessionSystemPromptSupported(result)
  }
  return { ok: true, version, caps: parseAcpInitializeCapabilities(result), systemPrompt }
}
