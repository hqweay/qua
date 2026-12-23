/**
 * 库宿主唯一入口（纯 Node）：读环境变量启动同一 `KernelHost`，监听本地 socket。
 * App 与无窗 CLI 都通过 socket 连它；宿主不再接受 Electron MessagePort / parentPort。
 *
 * 入参走环境变量：
 *   QUA_KERNEL_SOCKET   本地 socket / named pipe 路径
 *   QUA_KERNEL_INIT     base64(JSON HostInit)
 *   QUA_KERNEL_IDLE_MS  无客户端自退毫秒数；0/缺省=常驻（App-owned）
 */
import { KernelHost, type HostInit } from '../src/kernel/host.ts'
import { listenKernelSocket } from '../src/kernel/socket.ts'

function parseInit(raw: string): HostInit {
  const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('QUA_KERNEL_INIT must encode a HostInit object')
  }
  const init = parsed as Partial<HostInit>
  if (typeof init.id !== 'string' || typeof init.dir !== 'string' || init.id === '' || init.dir === '') {
    throw new Error('QUA_KERNEL_INIT requires id and dir')
  }
  return parsed as HostInit
}

async function main(): Promise<void> {
  const socketPath = process.env.QUA_KERNEL_SOCKET ?? ''
  const rawInit = process.env.QUA_KERNEL_INIT ?? ''
  if (socketPath === '' || rawInit === '') {
    process.stderr.write('kernel host: QUA_KERNEL_SOCKET and QUA_KERNEL_INIT are required\n')
    process.exitCode = 2
    return
  }
  const rawIdle = process.env.QUA_KERNEL_IDLE_MS
  const idleRaw = rawIdle === undefined ? 2000 : Number(rawIdle)
  const idleExitMs = Number.isFinite(idleRaw) && idleRaw >= 50 ? idleRaw : undefined
  const host = new KernelHost()
  await host.start(parseInit(rawInit))
  let server: Awaited<ReturnType<typeof listenKernelSocket>> | null = null
  const stop = async (): Promise<void> => {
    await server?.close().catch(() => undefined)
    await host.dispose().catch(() => undefined)
    process.exit(0)
  }
  server = await listenKernelSocket(host, socketPath, {
    ...(idleExitMs !== undefined
      ? {
          idleExitMs,
          onIdle: () => {
            void stop()
          },
        }
      : {}),
  })
  process.on('SIGTERM', () => void stop())
  process.on('SIGINT', () => void stop())
}

void main().catch((e) => {
  process.stderr.write(`kernel host: ${e instanceof Error ? e.message : String(e)}\n`)
  process.exitCode = 1
})
