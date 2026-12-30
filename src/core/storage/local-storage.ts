/**
 * `localStorage` 适配器 —— **唯一允许碰 `localStorage` 的文件**。
 *
 * 它只做三件事：字节的进、字节的出、信封的自描述。
 *   · 「这坨字节是不是一份能打开的库」归 `shape.ts`（纯函数，可单测）；
 *   · 「什么时候提交、提交什么」归装配层。
 *
 * **信封**：落盘值不是裸的库 JSON，而是
 *
 * ```json
 * { "qua.workspace": 1, "data": { …整份库… } }
 * ```
 *
 * 为什么值得多一层：这个键位上可能残留别的后端写的东西；
 * 有 `backend` 字段就能说清「这是另一个后端的库」（`incompatible`），
 * 而不是误判成 `corrupt`、让用户以为数据坏了。
 *
 * ⚠️ 写信封会让**升级前的旧库读不出来**（旧值是裸 JSON）。现在 v55–v57 → 当前版本的库形状
 *    迁移由 `shape.ts`／`migrations.ts` 完成（历史 `#` 合并为显式风味）；更旧版本仍走
 *    `expired` 显式作废重 seed。
 */
import type { CommitBatch, LoadResult, SaveResult, StoragePort } from './port.ts'
import { createSerialQueue } from './queue.ts'

const BACKEND = 'local-storage'
const ENVELOPE = 1
const fallbackWrites = createSerialQueue()

interface Envelope {
  backend: typeof BACKEND
  envelope: typeof ENVELOPE
  data: unknown
}

function isEnvelope(x: unknown): x is Envelope {
  if (!x || typeof x !== 'object') return false
  const e = x as Partial<Envelope>
  return e.backend === BACKEND && e.envelope === ENVELOPE && 'data' in e
}

/**
 * **同步读设备字节**——只给启动定档用（见 `src/app/boot/locale.ts`）。
 *
 * 装载走的是异步 `load()`，但界面语言必须赶在命令表求值前定好（那些 title 在 import 时
 * 就取走文案了）。所以这里给一个**只读、不解析形状**的同步出口：信封怎么拆由调用方判，
 * 适配器仍然只有这一处碰 `localStorage`。
 */
export function readRawSync(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * 同步写一个**设备侧小键**（非库字节，如图标缓存）——与 `readRawSync` 成对。
 * 仍只在本文件碰 `localStorage`；写失败（配额满/隐私模式）返回 false，由调用方决定是否只留内存。
 */
export function writeRawSync(key: string, raw: string): boolean {
  try {
    localStorage.setItem(key, raw)
    return true
  } catch {
    return false
  }
}

export function createLocalStorageAdapter(key: string): StoragePort {
  /** 串行队列（单写者）：合同见 `queue.ts`，失败由各批 `commit` 自己如实返回 */
  const queue = createSerialQueue()

  return {
    kind: BACKEND,
    /**
     * 浏览器没有库，只能存一份字节 ⇒ 要整份序列化。
     * 这条 `consumes` 就是「门面要不要序列化整库」的唯一判据（见 `port.ts`）。
     */
    consumes: 'bytes',

    withWriteLock(write) {
      if (typeof navigator !== 'undefined' && navigator.locks) return navigator.locks.request(key, write)
      return fallbackWrites.run(write)
    },

    async load(): Promise<LoadResult> {
      let raw: string | null
      try {
        raw = localStorage.getItem(key)
      } catch (error) {
        return { status: 'storage-error', error }
      }
      if (raw === null) return { status: 'empty' }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        // 连 JSON 都不是：交给上层判 `corrupt(parse)`，这里不替它下结论
        return { status: 'ok', raw }
      }
      // 裸库（升级前写的 / 别的适配器留的）：原样交出去，让 `shape.ts` 用 version 判 expired
      if (!isEnvelope(parsed) && parsed && typeof parsed === 'object' && 'version' in parsed) {
        return { status: 'ok', raw }
      }
      if (!isEnvelope(parsed)) return { status: 'incompatible', reason: 'not a library envelope' }
      return { status: 'ok', raw: JSON.stringify(parsed.data) }
    },

    commit(batch: CommitBatch): Promise<SaveResult> {
      const run = async (): Promise<SaveResult> => {
        // `payload` 一定在：门面按 `consumes: 'bytes'` 序列化过（见 `storage/index.ts`）
        const envelope: Envelope = { backend: BACKEND, envelope: ENVELOPE, data: JSON.parse(batch.payload ?? 'null') }
        try {
          localStorage.setItem(key, JSON.stringify(envelope))
          return { ok: true, savedAt: batch.savedAt }
        } catch (error) {
          // 配额满 / 隐私模式：**返回失败**，由装配层给用户可见提示；不假装存上了
          console.warn('[storage] localStorage commit failed', error)
          return { ok: false, error }
        }
      }
      return queue.run(run)
    },

    async clear(): Promise<void> {
      await queue.snapshot()
      try {
        localStorage.removeItem(key)
      } catch {
        /* ignore：清不掉不是致命错误，下一次 commit 会覆盖 */
      }
    },

    /**
     * 把当前字节抄到一个**独立键**，返回那个键名。
     *
     * 为什么抄原始字符串而不是解析后再序列化：损坏的库正是「解析不了」的那份，
     * 能抄的只有字节本身；备份的意义就是让用户事后还能用开发者工具把它导出。
     * 没有可抄的字节（从没保存过）⇒ `null`。
     * 写不进去（配额满 / 隐私模式）必须抛出：调用方会因此中止覆盖。
     */
    async backup(): Promise<string | null> {
      await queue.snapshot()
      const raw = localStorage.getItem(key)
      if (raw === null) return null
      const at = new Date().toISOString().replace(/[:.]/g, '-')
      const backupKey = `${key}.bak.${at}`
      localStorage.setItem(backupKey, raw)
      return backupKey
    },

    async settle(): Promise<void> {
      await queue.settle()
    },
  }
}
