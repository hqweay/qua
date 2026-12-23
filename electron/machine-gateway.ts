/**
 * **机器网关**：库寻址与宿主转发的唯一入口。
 *
 * `?library=<id>` / `--library <id>` 的解析只在这里做：请求显式给了库就按它取注册表条目
 * （id 形状 + 注册表存在性）；没给才回退到 `app.json` 的 `lastOpenedId`（不是窗口焦点的
 * `activeLibraryId`；单库也不猜第一个）。解析结果绑定成 `MachineLibraryTarget`，后续
 * `invoke` / `putAsset` 只认这个目标，不在调用途中换库。
 *
 * 命令信封 `{command,args,clientId,idempotencyKey}` 不变：库 id 不进 args、不进驻契约 schema。
 * 宿主启动/转发仍由 `KernelRegistry.forwardApi` / `forwardAssetPut` → `ensureHostFor(id)` 完成。
 */
import { isLibraryId } from '../src/core/identity/library.ts'

export type MachineReply =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } }

export interface MachineLibrary {
  id: string
  dir: string
  name?: string
}

export interface MachineRegistryView {
  libraries: readonly MachineLibrary[]
  lastOpenedId: string | null
}

export interface MachineResolveInput {
  /** 请求显式带的库（省略＝走默认；空串是显式非法值，不是省略） */
  library?: string
  /** 应用内 per-run token 绑定的库：请求省略时用它代替 lastOpenedId；显式给别的库＝forbidden */
  boundLibraryId?: string
}

export type MachineResolveResult =
  | { ok: true; library: MachineLibrary }
  | { ok: false; reply: MachineReply }

export interface MachineHosts {
  forwardApi: (libraryId: string, envelope: unknown, action?: string) => Promise<unknown | null>
  forwardAssetPut: (libraryId: string, bytes: Uint8Array, mime: string, name?: string) => Promise<unknown | null>
}

export interface MachineGatewayDeps {
  /** 每次解析现读注册表（条目 → 目录）；返回空列表时一律 no-library，不偷建第二份库 */
  registry: () => MachineRegistryView
  hosts: MachineHosts
}

export interface MachineGatewayPort {
  resolve: (input: MachineResolveInput) => MachineResolveResult
  invoke: (library: MachineLibrary, envelope: unknown, action?: string) => Promise<MachineReply>
  putAsset?: (library: MachineLibrary, bytes: Uint8Array, mime: string, name?: string) => Promise<MachineReply>
}

const fail = (code: string, message: string): MachineReply => ({ ok: false, error: { code, message } })

function normalizeHostReply(value: unknown): MachineReply {
  if (value === null || value === undefined) {
    return fail('host-unavailable', 'library host unavailable')
  }
  if (typeof value === 'object' && value !== null && 'ok' in value) {
    const reply = value as { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }
    if (reply.ok === true) return { ok: true, result: reply.result }
    if (reply.ok === false) {
      const code = typeof reply.error?.code === 'string' && reply.error.code !== '' ? reply.error.code : 'invoke-failed'
      const message = typeof reply.error?.message === 'string' ? reply.error.message : 'library request failed'
      return fail(code, message)
    }
  }
  return fail('invoke-failed', 'empty kernel reply')
}

export class MachineGateway implements MachineGatewayPort {
  private readonly deps: MachineGatewayDeps

  constructor(deps: MachineGatewayDeps) {
    this.deps = deps
  }

  resolve(input: MachineResolveInput = {}): MachineResolveResult {
    const requested = input.library
    if (requested !== undefined && !isLibraryId(requested)) {
      return { ok: false, reply: fail('no-library', requested === '' ? 'library parameter is empty' : 'invalid library id') }
    }
    if (requested !== undefined && input.boundLibraryId !== undefined && requested !== input.boundLibraryId) {
      return { ok: false, reply: fail('forbidden', 'library is not accessible to this token') }
    }
    const view = this.deps.registry()
    const id = requested ?? input.boundLibraryId ?? view.lastOpenedId
    if (id === null || id === undefined || id === '') {
      return { ok: false, reply: fail('no-library', 'no library specified and no last opened library') }
    }
    if (!isLibraryId(id)) return { ok: false, reply: fail('no-library', 'invalid library id') }
    const library = view.libraries.find((entry) => entry.id === id)
    if (!library) return { ok: false, reply: fail('no-library', `library not found: ${id}`) }
    return { ok: true, library }
  }

  async invoke(library: MachineLibrary, envelope: unknown, action?: string): Promise<MachineReply> {
    const reply = await this.deps.hosts.forwardApi(library.id, envelope, action)
    return normalizeHostReply(reply)
  }

  async putAsset(library: MachineLibrary, bytes: Uint8Array, mime: string, name?: string): Promise<MachineReply> {
    const reply = await this.deps.hosts.forwardAssetPut(library.id, bytes, mime, name)
    return normalizeHostReply(reply)
  }
}
