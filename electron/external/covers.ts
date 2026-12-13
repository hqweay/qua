/**
 * 封面：**设备上的视觉索引，不是内容**。
 *
 * - 库内资产按 hash 缓存，地址即内容 ⇒ 可 immutable；
 * - 外部文件按当前 size/mtime 生成新 key；文件变了就换封面，绝不把旧图当新图；
 * - 缓存只住 `userData/covers`，不随库备份/同步；丢了重新生成即可。
 *
 * 生成优先交给 OS 缩略图（macOS/Windows QuickLook），不自己写视频解码器。
 * 没图/不支持 ⇒ `missing`，由卡片退回类型占位；封面失败不代表源文件不可用。
 */
import { app, nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { externalVersionKey, resolveExternalFile } from './roots.ts'

export type CoverResult =
  | { status: 'ok'; bytes: Buffer; cache: 'immutable' | 'no-cache'; etag: string }
  | { status: 'missing' | 'unsupported' }

export interface CoverServiceDeps {
  /** 库内资产：hash → 路径与 MIME（与协议处理器同一份定位） */
  locateOwned: (hash: string) => { path: string; mime: string } | null
}

const THUMB_WIDTH = 512

export function createCoverService(deps: CoverServiceDeps) {
  let dir = ''
  const inflight = new Map<string, Promise<CoverResult>>()

  function cacheDir(): string {
    if (dir === '') {
      dir = join(app.getPath('userData'), 'covers')
      mkdirSync(dir, { recursive: true })
    }
    return dir
  }

  async function renderThumb(path: string): Promise<Buffer | null> {
    try {
      const img = await nativeImage.createThumbnailFromPath(path, { width: THUMB_WIDTH, height: THUMB_WIDTH })
      if (!img.isEmpty()) return img.resize({ width: THUMB_WIDTH, quality: 'good' }).toJPEG(82)
    } catch {
      // Linux/无 QuickLook/文件不在：退回下面
    }
    try {
      const img = nativeImage.createFromPath(path)
      if (!img.isEmpty()) return img.resize({ width: THUMB_WIDTH, quality: 'good' }).toJPEG(82)
    } catch {
      // 不支持的类型：交给调用方画占位
    }
    return null
  }

  async function coverFor(key: string, path: string, cache: 'immutable' | 'no-cache', etag: string): Promise<CoverResult> {
    const file = join(cacheDir(), `${key}.jpg`)
    if (existsSync(file)) {
      try {
        return { status: 'ok', bytes: readFileSync(file), cache, etag }
      } catch {
        // 读不出就重生成
      }
    }
    const pending = inflight.get(key)
    if (pending) return pending
    const job = (async (): Promise<CoverResult> => {
      const bytes = await renderThumb(path)
      if (!bytes) return { status: 'unsupported' }
      try {
        const tmp = `${file}.tmp-${process.pid}`
        writeFileSync(tmp, bytes)
        renameSync(tmp, file)
      } catch {
        // 缓存写失败不影响这次响应
      }
      return { status: 'ok', bytes, cache, etag }
    })()
    inflight.set(key, job)
    try {
      return await job
    } finally {
      inflight.delete(key)
    }
  }

  async function owned(hash: string): Promise<CoverResult> {
    if (!/^[0-9a-f]{64}$/.test(hash)) return { status: 'missing' }
    const hit = deps.locateOwned(hash)
    if (!hit) return { status: 'missing' }
    const etag = `"a-${hash}"`
    return coverFor(`a-${hash.slice(0, 32)}`, hit.path, 'immutable', etag)
  }

  async function external(rootId: string, relPath: string): Promise<CoverResult> {
    const res = await resolveExternalFile(rootId, relPath)
    if (res.status !== 'ok') return { status: 'missing' }
    const version = externalVersionKey(rootId, relPath, res.size, res.mtime)
    const key = `x-${createHash('sha256').update(`${rootId}\0${relPath}`).digest('hex').slice(0, 16)}-${version}`
    return coverFor(key, res.path, 'no-cache', `"${version}"`)
  }

  return { owned, external }
}
