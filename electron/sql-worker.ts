/**
 * 用户 SQL 的执行进程入口：收一条、跑一条、回一条。
 *
 * 它随时可能被外面整个杀掉（查询超时），所以不持有任何要善后的东西：
 * 每次只读打开、用完就关，不碰写库的宿主。
 */
import { runUserSql } from '../src/kernel/library/sql-run.ts'
import type { SqlJob } from './sql-runner.ts'

const port = process.parentPort
port.on('message', (e) => {
  const job = e.data as SqlJob
  port.postMessage({ id: job.id, reply: runUserSql(job.file, job.request) })
})
port.postMessage({ ready: true })
