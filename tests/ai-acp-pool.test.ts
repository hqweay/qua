import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  acpClaimPermissionRequest,
  acpTakePermissionCancel,
  acpTakePermissionReply,
} from '../electron/ai/agents.ts'
import { acpInitializeParams, parseAcpHandshake } from '../src/core/ai/acp-handshake.ts'

test('ACP pool initializes in the requested wire version and validates the negotiated version', () => {
  const v1Params = acpInitializeParams(1)
  assert.equal(v1Params.protocolVersion, 1)
  assert.deepEqual(v1Params.clientInfo, { name: 'Qua', version: '0.1.0' })
  assert.equal(typeof v1Params.clientCapabilities, 'object')
  assert.deepEqual(acpInitializeParams(2), {
    protocolVersion: 2,
    capabilities: {},
    info: { name: 'Qua', version: '0.1.0' },
  })
  const v2 = {
    protocolVersion: 2,
    info: { name: 'agent', version: '1' },
    capabilities: { session: {} },
  }
  assert.equal(parseAcpHandshake(v2, 2).ok, true)
  assert.equal(parseAcpHandshake(v2, 1).ok, false)
  assert.equal(parseAcpHandshake({ protocolVersion: 1 }, 2).ok, true)
})

test('ACP permissions are forwarded only for owned sessions and typed pending ids', () => {
  const pending = new Map<string, number | string>()
  const roots = new Set(['root'])
  const children = new Set(['child'])
  assert.equal(acpClaimPermissionRequest({ sessionId: 'root' }, 7, roots, children, [], pending), true)
  assert.equal(acpClaimPermissionRequest({ sessionId: 'other' }, '7', roots, children, [], pending), false)
  assert.equal(acpTakePermissionReply({ id: '7', result: { outcome: { outcome: 'selected' } } }, pending), false)
  assert.equal(acpTakePermissionReply({ id: 7, result: { outcome: { outcome: 'selected' } } }, pending), true)
  assert.equal(acpTakePermissionReply({ id: 7, result: {} }, pending), false)

  assert.equal(acpClaimPermissionRequest({ sessionId: 'child' }, 'allow-1', roots, children, [], pending), true)
  assert.equal(acpTakePermissionCancel({ method: '$/cancel_request', params: { requestId: 'allow-1' } }, pending), true)
  assert.equal(acpTakePermissionReply({ id: 'allow-1', error: { code: -32800 } }, pending), false)
})
