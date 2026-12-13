/**
 * **串行队列**：storage 四层（门面／设备态／IPC 端口／localStorage 端口）各有一条，
 * 入队与等待的合同只在这里定义一遍——合同改口径时四层一起改，不靠抄。
 *
 * 合同两条：
 *   · `run` 严格串行：前批无论成败，后批都接着跑（`then(job, job)`），返回本批结果；
 *   · `settle` 等到**静止**：等待期间新入队的批次也算数（装配层把提交推迟到微任务里
 *     发出，快照式等待会先返回、批次随后被卸载杀掉）。
 * `snapshot` 只是队尾快照（clear/backup「等已入队的这批」契约用），不要拿它冒充 settle。
 */

export interface SerialQueue {
  /** 入队：严格串行于已入队的批次之后，返回本批的结果 promise */
  run<T>(job: () => Promise<T>): Promise<T>
  /** 等到队列静止（等待中途新入队的也等），然后才算等完 */
  settle(): Promise<void>
  /** 当前队尾那一批的 promise（快照语义） */
  snapshot(): Promise<unknown>
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    run<T>(job: () => Promise<T>): Promise<T> {
      const next = tail.then(job, job)
      tail = next
      return next
    },
    async settle(): Promise<void> {
      let t: Promise<unknown>
      do {
        t = tail
        await t
      } while (t !== tail)
    },
    snapshot(): Promise<unknown> {
      return tail
    },
  }
}
