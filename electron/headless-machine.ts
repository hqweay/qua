/**
 * 无窗本地机器面（CLI 用）：不启 Electron，也不另写一套业务。
 *
 * 同一份 `MachineGateway` 解析 `?library`/`--library`；同一份 `KernelHost` 提供权威模型与
 * `api/invoke`；宿主通过 per-user/per-library 的本地 socket 共享——App 在跑就接它的宿主，
 * 没跑就按需拉起无窗宿主（空闲自退）。命令信封与契约不在这一步改写。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveQuaDataRoot, resolveUserDataDir } from './data-paths.ts'
import { libraryDir, loadRegistry, type RegistryIo } from './library/registry.ts'
import { MachineGateway, type MachineLibrary } from './machine-gateway.ts'
import type { McpDeps, McpReplyLike } from './mcp.ts'
import { connectKernelSocket, kernelSocketPath, type SocketKernelLink } from '../src/kernel/socket.ts'

export class HeadlessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HeadlessError'
  }
}

export interface HeadlessMachine {
  library: MachineLibrary
  deps: McpDeps
  close(): Promise<void>
}

function hostServiceEntry(): string {
  const dirs: string[] = []
  if (typeof __dirname === 'string' && __dirname !== '') dirs.push(__dirname)
  const entry = process.argv[1]
  if (entry !== undefined && entry !== '') {
    const dir = dirname(entry)
    dirs.push(dir, join(dir, '..', 'electron'), join(dir, '..', 'dist-electron'))
  }
  dirs.push(join(process.cwd(), 'electron'), join(process.cwd(), 'dist-electron'))
  for (const dir of dirs) {
    for (const name of ['kernel.cjs', 'kernel.ts']) {
      const candidate = join(dir, name)
      if (existsSync(candidate)) return candidate
    }
  }
  throw new HeadlessError('headless kernel service entry not found (rebuild: pnpm build:electron)')
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export interface OpenHeadlessMachineOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  /** 命令行显式 `--user-data-dir=`（未给时用平台默认） */
  userDataDir?: string
  /** 命令行显式 `--qua-data-dir=` */
  dataDir?: string
  /** 目标库 id；省略时由 MachineGateway 取 app.json 的 lastOpenedId */
  library?: string
}

export async function openHeadlessMachine(options: OpenHeadlessMachineOptions = {}): Promise<HeadlessMachine> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const home = options.homeDir ?? (env.HOME ?? process.env.HOME ?? homedir())
  const resolvedUserData = resolveUserDataDir(env, platform, home, options.userDataDir)
  const dataRoot = resolveQuaDataRoot({
    ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
    ...(options.userDataDir !== undefined ? { explicitUserDataDir: options.userDataDir } : {}),
    userDataDir: resolvedUserData,
    documentsDir: join(home, 'Documents'),
  })
  const io: RegistryIo = { file: join(dataRoot, 'app.json'), reposDir: join(dataRoot, 'repos') }

  const registryView = () => {
    if (!existsSync(io.file)) return { libraries: [] as MachineLibrary[], lastOpenedId: null }
    const loaded = loadRegistry(io)
    return {
      libraries: loaded.registry.libraries.map((entry) => ({
        id: entry.id,
        dir: libraryDir(io, entry),
        name: entry.name,
      })),
      lastOpenedId: loaded.registry.lastOpenedId ?? null,
    }
  }

  const links = new Map<string, SocketKernelLink>()
  const connecting = new Map<string, Promise<SocketKernelLink>>()

  const connectOrSpawn = async (libraryId: string): Promise<SocketKernelLink> => {
    const existing = links.get(libraryId)
    if (existing && !existing.closed) return existing
    if (existing) links.delete(libraryId)
    const socketPath = kernelSocketPath(resolvedUserData, libraryId)
    try {
      const link = await connectKernelSocket(socketPath, 300)
      registerLink(libraryId, link)
      return link
    } catch {
      // 没有活宿主：按需拉起无窗宿主
    }
    const loaded = existsSync(io.file) ? loadRegistry(io) : null
    const entry = loaded?.registry.libraries.find((item) => item.id === libraryId)
    if (!entry || !loaded) {
      throw new HeadlessError(`no-library: library not found: ${libraryId}`)
    }
    const init = {
      id: entry.id,
      dir: libraryDir(io, entry),
      name: entry.name,
      deviceId: loaded.registry.deviceId,
    }
    const spawnEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...env,
      QUA_KERNEL_SOCKET: socketPath,
      QUA_KERNEL_INIT: Buffer.from(JSON.stringify(init)).toString('base64'),
    }
    if (process.versions.electron !== undefined) spawnEnv.ELECTRON_RUN_AS_NODE = '1'
    const child = spawn(process.execPath, [hostServiceEntry()], {
      env: spawnEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    let exited = false
    child.on('error', () => {
      exited = true
    })
    child.on('exit', () => {
      exited = true
    })
    child.unref()
    const deadline = Date.now() + 12_000
    let lastError: unknown = null
    while (Date.now() < deadline && !exited) {
      try {
        const link = await connectKernelSocket(socketPath, 250)
        registerLink(libraryId, link)
        return link
      } catch (e) {
        lastError = e
        if (exited) break
        await sleep(40)
      }
    }
    if (exited) {
      // 自己拉起的进程可能在 bind 竞争中输给另一个 App/CLI 宿主；先试连赢的那个
      try {
        const link = await connectKernelSocket(socketPath, 250)
        registerLink(libraryId, link)
        return link
      } catch {
        throw new HeadlessError(`headless kernel host exited before listening for library ${libraryId}`)
      }
    }
    throw new HeadlessError(
      `headless kernel host did not start for library ${libraryId}${lastError instanceof Error ? `: ${lastError.message}` : ''}`,
    )
  }

  const registerLink = (libraryId: string, link: SocketKernelLink): void => {
    links.set(libraryId, link)
    link.onClose(() => {
      if (links.get(libraryId) === link) links.delete(libraryId)
    })
  }

  const linkFor = (libraryId: string): Promise<SocketKernelLink> => {
    const existing = links.get(libraryId)
    if (existing && !existing.closed) return Promise.resolve(existing)
    const inflight = connecting.get(libraryId)
    if (inflight) return inflight
    const job = connectOrSpawn(libraryId).finally(() => connecting.delete(libraryId))
    connecting.set(libraryId, job)
    return job
  }

  const requestHost = async (
    libraryId: string,
    message: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<McpReplyLike> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const link = await linkFor(libraryId)
      const reply = await link.request({ id: randomUUID(), ...message }, timeoutMs)
      if (!reply.ok) {
        if (reply.error.code === 'host-unavailable' && attempt === 0) continue
        return { ok: false, error: { code: reply.error.code, message: reply.error.message } }
      }
      return reply.result === undefined
        ? { ok: false, error: { code: 'invoke-failed', message: 'empty kernel reply' } }
        : (reply.result as McpReplyLike)
    }
    return { ok: false, error: { code: 'host-unavailable', message: 'library host unavailable' } }
  }

  const gateway = new MachineGateway({
    registry: registryView,
    hosts: {
      forwardApi: async (libraryId, envelope, action) =>
        await requestHost(
          libraryId,
          { op: 'api/invoke', envelope, ...(action !== undefined ? { action } : {}) },
          30_000,
        ),
      forwardAssetPut: async (libraryId, bytes, mime, name) => {
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        return await requestHost(
          libraryId,
          { op: 'api/asset-put', bytes: buffer, mime, ...(name ? { name } : {}) },
          30_000,
        )
      },
    },
  })

  const resolved = gateway.resolve(options.library !== undefined ? { library: options.library } : {})
  if (!resolved.ok) {
    const err = resolved.reply.ok ? { code: 'invoke-failed', message: 'library resolve failed' } : resolved.reply.error
    throw new HeadlessError(`${err.code}: ${err.message}`)
  }
  const target = resolved.library
  const deps: McpDeps = {
    forward: (envelope, action) => gateway.invoke(target, envelope, action),
    scope: 'write',
    allowWeb: false,
    allowAsk: false,
  }
  return {
    library: target,
    deps,
    async close() {
      for (const link of links.values()) link.close()
      links.clear()
    },
  }
}
