/**
 * 用户 SQL 的排队与时限：一个常驻的执行进程，一次只跑一条；超时就杀掉整个进程重来。
 *
 * 为什么必须是独立进程：SQLite 在这里是同步的，死循环掐不断，只能连进程一起结束。
 * 放在主进程会冻住所有窗口，放在写库的宿主里会让用户存不了盘。
 */
import { utilityProcess, type UtilityProcess } from 'electron'
import type { SqlReply, SqlRequest } from '../src/core/query/sql.ts'

export interface SqlJob {
  id: number
  file: string
  request: SqlRequest
}

const QUERY_TIMEOUT_MS = 3000
/** 进程启动不算进查询时限：冷启动慢不是查询的错 */
const START_TIMEOUT_MS = 10_000

interface Pending {
  job: SqlJob
  resolve: (reply: SqlReply) => void
}

export class SqlRunner {
  private child: Promise<UtilityProcess> | null = null
  private readonly queue: Pending[] = []
  private busy = false
  private nextId = 1

  constructor(private readonly workerPath: string) {}

  run(file: string, request: SqlRequest): Promise<SqlReply> {
    return new Promise((resolve) => {
      this.queue.push({ job: { id: this.nextId++, file, request }, resolve })
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.busy) return
    this.busy = true
    for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
      next.resolve(await this.execute(next.job))
    }
    this.busy = false
  }

  private spawn(): Promise<UtilityProcess> {
    const child = utilityProcess.fork(this.workerPath, [], { serviceName: 'qua-sql' })
    const ready = new Promise<UtilityProcess>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('sql worker start timeout'))
      }, START_TIMEOUT_MS)
      child.once('message', () => {
        clearTimeout(timer)
        resolve(child)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (this.child === ready) this.child = null
        reject(new Error(`sql worker exited (${String(code)})`))
      })
    })
    this.child = ready
    return ready
  }

  private async execute(job: SqlJob): Promise<SqlReply> {
    let child: UtilityProcess
    try {
      child = await (this.child ?? this.spawn())
    } catch (e) {
      this.child = null
      return { status: 'error', code: 'unavailable', detail: e instanceof Error ? e.message : String(e) }
    }
    return await new Promise<SqlReply>((resolve) => {
      const settle = (reply: SqlReply): void => {
        clearTimeout(timer)
        child.off('message', onMessage)
        child.off('exit', onExit)
        resolve(reply)
      }
      const onMessage = (message: { id?: number; reply?: SqlReply }): void => {
        if (message.id === job.id && message.reply !== undefined) settle(message.reply)
      }
      const onExit = (code: number): void =>
        settle({ status: 'error', code: 'too-big', detail: `sql worker exited (${String(code)})` })
      const timer = setTimeout(() => {
        this.child = null
        child.kill()
        settle({ status: 'error', code: 'timeout', detail: String(QUERY_TIMEOUT_MS / 1000) })
      }, QUERY_TIMEOUT_MS)
      child.on('message', onMessage)
      child.once('exit', onExit)
      child.postMessage(job)
    })
  }
}
