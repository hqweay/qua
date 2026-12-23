/**
 * 懒建 worker 的请求/回复客户端骨架：请求按 id 配对，失败如实拒绝。
 *
 * 两处延迟都必须有：
 *   · worker 懒建 —— 没有对应需求的库永远不付 worker 产物的代价（ORT 胶水／4MB WASM）；
 *   · worker 构造器懒加载 —— 单测注入假的实现时，不该因为静态 import 去解析 WASM。
 *
 * 构造器必须走 Vite 的 `?worker` 包装（不是地址）：dev 下 worker 以 `type: 'module'`
 * 起（ESM），构建产物按 `worker.format`（本仓是 iife）落成经典脚本；手写 `new Worker(url)`
 * 只在构建里对，dev 下第一行 import 就抛 `Cannot use import statement outside a module`。
 * 包装仍是懒的：模块只带构造器与地址，worker 的整份产物在真正 `new` 之前不会被求值。
 *
 * worker 报错或销毁后，所有在途请求如实拒绝，之后的新请求沿用同一条错误。
 *
 * 空闲退场（`idleMs`）不是销毁：模型与 WASM 内存只随线程一起还给系统，留着一台闲的就是
 * 几百 MB 常驻。没有在途请求满 `idleMs` 就结束线程，下一次请求照常懒建。
 */
export interface WorkerRpcOptions<Req, Res> {
  /** worker 名与错误文案前缀（`<name> worker failed` 等） */
  name: string
  load: () => Promise<new (options?: { name?: string }) => Worker>
  /** 发请求（含 id）；需要 transfer 的在调用方把 transferables 传上 */
  post: (worker: Worker, id: number, req: Req) => void
  /** 解码成功回复（`error` 已由骨架排除） */
  decode: (msg: Record<string, unknown>) => Res
  /** 没有在途请求多久之后结束线程；省略 ＝ 常驻 */
  idleMs?: number
}

export interface WorkerRpc<Req, Res> {
  call(req: Req): Promise<Res>
  dispose(): void
}

export function createWorkerRpc<Req, Res>(opts: WorkerRpcOptions<Req, Res>): WorkerRpc<Req, Res> {
  let worker: Worker | null = null
  let ctorPromise: Promise<new (options?: { name?: string }) => Worker> | null = null
  let seq = 0
  let dead: string | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const waiting = new Map<number, { resolve: (v: Res) => void; reject: (e: Error) => void }>()

  const failAll = (message: string): void => {
    dead = message
    for (const w of waiting.values()) w.reject(new Error(message))
    waiting.clear()
  }

  const keepAlive = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = null
  }
  const settleIdle = (): void => {
    keepAlive()
    if (opts.idleMs === undefined || waiting.size > 0 || !worker) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (waiting.size > 0) return
      worker?.terminate()
      worker = null
    }, opts.idleMs)
  }

  const ensure = async (): Promise<Worker> => {
    if (dead) throw new Error(dead)
    if (worker) return worker
    ctorPromise ??= opts.load()
    const Ctor = await ctorPromise
    if (dead) throw new Error(dead)
    if (worker) return worker
    worker = new Ctor({ name: opts.name })
    worker.onmessage = (e: MessageEvent<Record<string, unknown>>) => {
      const msg = e.data
      if (typeof msg.id !== 'number') return
      const slot = waiting.get(msg.id)
      if (!slot) return
      waiting.delete(msg.id)
      settleIdle()
      if (typeof msg.error === 'string' && msg.error !== '') {
        slot.reject(new Error(msg.error))
        return
      }
      slot.resolve(opts.decode(msg))
    }
    worker.onerror = (e) => failAll(e.message || `${opts.name} worker failed`)
    worker.onmessageerror = () => failAll(`${opts.name} worker message error`)
    return worker
  }

  return {
    call(req) {
      const id = ++seq
      return new Promise<Res>((resolve, reject) => {
        // 先占住在途名额再等构造：空闲计时器不会在这中间把刚要用的线程收走
        keepAlive()
        waiting.set(id, { resolve, reject })
        void ensure().then(
          (w) => {
            try {
              opts.post(w, id, req)
            } catch (e) {
              waiting.delete(id)
              settleIdle()
              reject(e instanceof Error ? e : new Error(String(e)))
            }
          },
          (e) => {
            waiting.delete(id)
            reject(e instanceof Error ? e : new Error(String(e)))
          },
        )
      })
    },
    dispose() {
      keepAlive()
      worker?.terminate()
      worker = null
      failAll(`${opts.name} worker disposed`)
    },
  }
}
