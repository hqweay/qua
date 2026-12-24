/**
 * **本地文件夹当存储**（`RemoteStore` 的一种实现）。
 *
 * 选网盘的同步文件夹（坚果云、OneDrive、iCloud、Dropbox），网盘负责搬；选移动硬盘或
 * 局域网共享也行。对象名就是相对路径。
 *
 * ## 三条由「网盘在旁边搬文件」决定的规矩
 *
 * 1. **先写临时文件再改名**：网盘和另一台电脑都不会看到写了一半的文件。
 *    后缀用 `.tmp`，各家网盘都不上传它。
 * 2. **根目录不在就报错，绝不新建**：移动硬盘没插、网盘没登录时，建一个空目录会被当成
 *    「远端清空了」，触发整库重传。
 * 3. **只认自己写的名字**：网盘冲突时会多出「xxx (1)」这种副本，一律当作不存在。
 *
 * 文件可能乱序送到、送到一半，由引擎处理（见 `LogGaps`），这里不管。
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { SyncTarget } from './target.ts'

export class FolderError extends Error {
  readonly code: 'folder-missing' | 'folder-readonly'
  constructor(code: 'folder-missing' | 'folder-readonly') {
    super(code)
    this.code = code
  }
}

/** 目录和文件名里会出现的字符（设备 id、序号、哈希） */
const SEGMENT = /^[A-Za-z0-9_-]+$/

function codeOf(err: unknown): string {
  return err !== null && typeof err === 'object' && 'code' in err ? String(err.code) : ''
}

export class FolderStore implements SyncTarget {
  private readonly root: string

  constructor(root: string) {
    this.root = root
  }

  private fileOf(name: string): string {
    const parts = name.split('/')
    if (!parts.every((p) => SEGMENT.test(p))) throw new Error(`sync: bad object name (${name})`)
    return join(this.root, ...parts)
  }

  private async requireRoot(): Promise<void> {
    const s = await stat(this.root).catch(() => null)
    if (s === null || !s.isDirectory()) throw new FolderError('folder-missing')
  }

  async put(name: string, bytes: Uint8Array): Promise<void> {
    const file = this.fileOf(name)
    await this.requireRoot()
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`
    try {
      await writeFile(tmp, bytes)
      await renameRetrying(tmp, file)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }

  async get(name: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.fileOf(name)))
    } catch (err) {
      if (codeOf(err) !== 'ENOENT') throw err
      await this.requireRoot() // 「没有这个对象」和「整个文件夹不见了」是两件事
      return undefined
    }
  }

  /** 走一遍 `prefix` 所在的目录；目录不在 ⇒ 空 */
  private async walk(prefix: string): Promise<string[]> {
    await this.requireRoot()
    const out: string[] = []
    const visit = async (dir: string): Promise<void> => {
      const entries = await readdir(join(this.root, ...dir.split('/')), { withFileTypes: true }).catch((err: unknown) => {
        if (codeOf(err) === 'ENOENT') return []
        throw err
      })
      for (const e of entries) {
        if (!SEGMENT.test(e.name)) continue
        const name = dir === '' ? e.name : `${dir}/${e.name}`
        if (e.isDirectory()) await visit(name)
        else out.push(name)
      }
    }
    await visit(prefix.slice(0, Math.max(0, prefix.lastIndexOf('/'))))
    return out.filter((n) => n.startsWith(prefix)).sort()
  }

  async list(prefix: string, opts: { startAfter?: string } = {}): Promise<string[]> {
    const names = await this.walk(prefix)
    const after = opts.startAfter
    return after === undefined ? names : names.filter((n) => n > after)
  }

  async listWithTime(prefix: string): Promise<{ name: string; at: number }[]> {
    const out: { name: string; at: number }[] = []
    for (const name of await this.walk(prefix)) {
      const s = await stat(this.fileOf(name)).catch(() => null)
      if (s !== null) out.push({ name, at: s.mtimeMs })
    }
    return out
  }

  async listPrefixes(prefix: string): Promise<string[]> {
    const depth = prefix.split('/').length
    return [...new Set((await this.walk(prefix)).filter((n) => n.split('/').length > depth).map((n) => `${n.split('/').slice(0, depth).join('/')}/`))]
  }

  async delete(name: string): Promise<void> {
    await this.requireRoot()
    await rm(this.fileOf(name), { force: true })
  }

  async deleteMany(names: readonly string[]): Promise<void> {
    await this.requireRoot()
    for (const name of names) await rm(this.fileOf(name), { force: true })
  }

  async probe(): Promise<void> {
    await this.requireRoot()
    const file = join(this.root, `${randomUUID()}.tmp`)
    try {
      await writeFile(file, '')
    } catch {
      throw new FolderError('folder-readonly')
    } finally {
      await rm(file, { force: true }).catch(() => {})
    }
  }

  async hasAnyObject(): Promise<boolean> {
    return (await this.walk('')).length > 0
  }
}

/** Windows 上网盘或杀毒软件会短暂占着旧文件：等一下再试 */
async function renameRetrying(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (i >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(err))) throw err
      await new Promise<void>((r) => setTimeout(r, 40 * 2 ** i))
    }
  }
}

/** 同步文件夹里我们自己的那一层 */
const OWN_DIR = 'Qua'

/**
 * **用户选了一个文件夹，真正用哪一层**：空的就用它；已经是 Qua 的同步文件夹也用它；
 * 里面有别的东西 ⇒ 用它下面的 `Qua`，不和用户的文件混在一起。
 *
 * 两台电脑选同一个文件夹，得到的是同一层。
 */
export function syncFolderIn(picked: string): string {
  if (basename(picked) === OWN_DIR || existsSync(join(picked, 'lib', 'meta'))) return picked
  const own = join(picked, OWN_DIR)
  if (!existsSync(own) && readdirSync(picked).every((n) => n.startsWith('.') || n === 'desktop.ini')) return picked
  mkdirSync(own, { recursive: true })
  return own
}
