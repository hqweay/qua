/**
 * **把 zip 字节读成一份合格的插件包**（纯逻辑：解包、预算、根目录归一、整包校验一处做完）。
 *
 * 手动选 zip 与市集下载进来的字节走同一条路；任何调用方都不必自己解压再拼判断。
 * 预算在解压**之前**按中央目录的声明大小判，解压后逐项核对实际长度——防压缩炸弹。
 */
import { entryBytes, zipEntries, type ZipEntry } from '../infra/zip.ts'
import { checkPluginPackage, type PluginManifest } from './manifest.ts'
import { checkZipBudget, MARKET_ZIP_MAX } from './market.ts'

export interface PluginZipFile {
  path: string
  data: Uint8Array
}

export type PluginPackageCheck = { ok: true; manifest: PluginManifest } | { ok: false; reason: string }

/** 整包判据：与宿主、CLI 共用 `checkPluginPackage`（不另写一套） */
export function checkPluginFiles(files: readonly PluginZipFile[]): PluginPackageCheck {
  const decoder = new TextDecoder()
  const checked = checkPluginPackage(
    files.map((f) => {
      const text = f.path === 'plugin.json' || f.path === 'index.js' || f.path.endsWith('.css') ? decoder.decode(f.data) : undefined
      return { path: f.path, size: f.data.byteLength, ...(text !== undefined ? { text } : {}) }
    }),
  )
  if (!checked.ok || checked.manifest === undefined) return { ok: false, reason: checked.issues[0] ?? 'io' }
  return { ok: true, manifest: checked.manifest }
}

export type PluginZipRead = { ok: true; files: PluginZipFile[]; manifest: PluginManifest } | { ok: false; reason: string }

/**
 * zip 根下直接是 `plugin.json`，或者整包多套了一层文件夹（GitHub 的 Download ZIP 就是这样）：
 * 以 `plugin.json` 所在那一层为根，层外的文件丢弃。
 */
export async function readPluginZip(zip: Uint8Array): Promise<PluginZipRead> {
  if (zip.byteLength === 0) return { ok: false, reason: 'zip' }
  if (zip.byteLength > MARKET_ZIP_MAX) return { ok: false, reason: 'too-large' }
  let entries: Map<string, ZipEntry>
  try {
    entries = zipEntries(zip)
  } catch {
    return { ok: false, reason: 'zip' }
  }
  const list: { path: string; entry: ZipEntry }[] = []
  for (const [raw, entry] of entries) {
    const path = raw.replace(/\\/g, '/')
    if (path.endsWith('/')) continue
    list.push({ path, entry })
  }
  const budget = checkZipBudget(
    zip.byteLength,
    list.map(({ path, entry }) => ({ path, size: entry.size })),
  )
  if (!budget.ok) return { ok: false, reason: budget.reason }
  const files: PluginZipFile[] = []
  try {
    for (const { path, entry } of list) {
      const data = await entryBytes(entry)
      // 声明大小与实际不符：坏包或炸弹，整包不收
      if (data.byteLength !== entry.size) return { ok: false, reason: 'zip' }
      files.push({ path, data })
    }
  } catch {
    return { ok: false, reason: 'zip' }
  }
  const at = files
    .map((f) => f.path)
    .filter((x) => x === 'plugin.json' || x.endsWith('/plugin.json'))
    .sort((a, b) => a.length - b.length)[0]
  if (at === undefined) return { ok: false, reason: 'manifest-missing' }
  const root = at.slice(0, at.length - 'plugin.json'.length)
  const inside = files.filter((f) => f.path.startsWith(root)).map((f) => ({ path: f.path.slice(root.length), data: f.data }))
  const checked = checkPluginFiles(inside)
  if (!checked.ok) return { ok: false, reason: checked.reason }
  return { ok: true, files: inside, manifest: checked.manifest }
}
