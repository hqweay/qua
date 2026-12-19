/**
 * **主题插件宿主端口的两套实现**（装配层；core 只定义 `ThemePluginHost` 契约）：
 *
 *   · 桌面：经 preload/主进程读写约定目录 `<数据根>/themes/<id>/`（manifest.json、theme.css、可选 theme.js）；
 *     用户可以直接把插件文件夹丢进目录，再在设置里点「重新加载」。
 *   · 浏览器：没有本机插件目录，诚实降级为**当前浏览器本机存储**（`StoragePort`，键 `qua.theme-plugins`）；
 *     导入的 .json 单文件包存在当前浏览器里，不随库同步、也不跨设备。
 *
 * 两套都只搬原始文件文本；manifest/CSS/JS 的校验与注册全在 `core/theme/plugin.ts` / 控制器。
 */
import type { StoragePort } from '../../core/storage/port.ts'
import { isThemeId } from '../../core/theme/definition.ts'
import type { ThemePluginHost, ThemePluginInstallInput, ThemePluginRawEntry } from '../../core/theme/plugin.ts'

export const THEME_PLUGIN_STORAGE_KEY = 'qua.theme-plugins'
const FILE_MAX = 512 * 1024

export interface ThemePluginBridgeLike {
  themePluginsList?: () => Promise<unknown>
  themePluginsInstall?: (input: unknown) => Promise<unknown>
  themePluginsRemove?: (sourceKey: string) => Promise<unknown>
  themePluginsReveal?: () => Promise<unknown>
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

function rawEntryOf(value: unknown, fallbackOrigin: 'folder' | 'browser'): ThemePluginRawEntry | null {
  if (!isRecord(value)) return null
  if (typeof value.sourceKey !== 'string' || value.sourceKey === '') return null
  const origin = value.origin === 'folder' || value.origin === 'browser' ? value.origin : fallbackOrigin
  const label = typeof value.label === 'string' && value.label !== '' ? value.label : value.sourceKey
  const out: ThemePluginRawEntry = { sourceKey: value.sourceKey, origin, label }
  if (typeof value.manifestText === 'string') out.manifestText = value.manifestText
  if (typeof value.cssText === 'string') out.cssText = value.cssText
  if (typeof value.jsText === 'string') out.jsText = value.jsText
  if (typeof value.readError === 'string' && value.readError !== '') out.readError = value.readError
  return out
}

/** 桌面宿主：走 preload/主进程，读写 `<Qua 数据根>/themes/` */
export function createDesktopThemePluginHost(bridge: ThemePluginBridgeLike): ThemePluginHost {
  return {
    kind: 'desktop',

    async list() {
      if (!bridge.themePluginsList) return []
      try {
        const raw = await bridge.themePluginsList()
        if (!Array.isArray(raw)) return []
        const out: ThemePluginRawEntry[] = []
        for (const item of raw) {
          const entry = rawEntryOf(item, 'folder')
          if (entry) out.push(entry)
        }
        return out
      } catch {
        return []
      }
    },

    async install(input: ThemePluginInstallInput) {
      if (!bridge.themePluginsInstall) return { ok: false as const, reason: 'unsupported' }
      try {
        const r = await bridge.themePluginsInstall(input)
        if (isRecord(r) && r.ok === true) return { ok: true as const }
        return { ok: false as const, reason: isRecord(r) && typeof r.reason === 'string' ? r.reason : 'io' }
      } catch {
        return { ok: false as const, reason: 'io' }
      }
    },

    async remove(sourceKey: string) {
      if (!bridge.themePluginsRemove) return { ok: false, reason: 'unsupported' }
      try {
        const r = await bridge.themePluginsRemove(sourceKey)
        if (isRecord(r) && r.ok === true) return { ok: true }
        return { ok: false, reason: isRecord(r) && typeof r.reason === 'string' ? r.reason : 'io' }
      } catch {
        return { ok: false, reason: 'io' }
      }
    },

    async reveal() {
      if (!bridge.themePluginsReveal) return { ok: false, reason: 'unsupported' }
      try {
        const r = await bridge.themePluginsReveal()
        if (isRecord(r) && r.ok === true) return { ok: true }
        return { ok: false, reason: isRecord(r) && typeof r.reason === 'string' ? r.reason : 'io' }
      } catch {
        return { ok: false, reason: 'io' }
      }
    },
  }
}

interface StoredFiles {
  manifestText: string
  cssText: string
  jsText?: string
}

interface StoredMap {
  version: 1
  plugins: Record<string, StoredFiles>
}

const emptyMap = (): StoredMap => ({ version: 1, plugins: {} })

function parseStoredMap(raw: string): StoredMap {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !isRecord(parsed.plugins)) return emptyMap()
    const plugins: Record<string, StoredFiles> = {}
    for (const [key, value] of Object.entries(parsed.plugins)) {
      if (!isRecord(value)) continue
      if (typeof value.manifestText !== 'string' || typeof value.cssText !== 'string') continue
      if (value.jsText !== undefined && typeof value.jsText !== 'string') continue
      plugins[key] = {
        manifestText: value.manifestText,
        cssText: value.cssText,
        ...(typeof value.jsText === 'string' ? { jsText: value.jsText } : {}),
      }
    }
    return { version: 1, plugins }
  } catch {
    return emptyMap()
  }
}

/** 浏览器宿主：当前浏览器本机存储（StoragePort；不碰 localStorage 本体） */
export function createBrowserThemePluginHost(port: StoragePort): ThemePluginHost {
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn)
    chain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  const readMap = async (): Promise<StoredMap> => {
    if (!port.load) return emptyMap()
    const r = await port.load()
    if (r.status !== 'ok' || !('raw' in r)) return emptyMap()
    return parseStoredMap(r.raw)
  }

  const writeMap = async (map: StoredMap): Promise<boolean> => {
    const r = await port.commit({
      ops: [],
      changes: [],
      payload: JSON.stringify(map),
      savedAt: Date.now(),
    })
    return r.ok
  }

  return {
    kind: 'browser',

    list: () =>
      serial(async () => {
        const map = await readMap()
        const out: ThemePluginRawEntry[] = []
        for (const key of Object.keys(map.plugins).sort((a, b) => a.localeCompare(b))) {
          const item = map.plugins[key]!
          out.push({
            sourceKey: key,
            origin: 'browser',
            label: key,
            manifestText: item.manifestText,
            cssText: item.cssText,
            ...(item.jsText !== undefined ? { jsText: item.jsText } : {}),
          })
        }
        return out
      }),

    install: (input: ThemePluginInstallInput) =>
      serial(async () => {
        if (
          typeof input.id !== 'string' ||
          !isThemeId(input.id) ||
          typeof input.manifestText !== 'string' ||
          typeof input.cssText !== 'string' ||
          (input.jsText !== undefined && typeof input.jsText !== 'string') ||
          input.manifestText.length > FILE_MAX ||
          input.cssText.length > FILE_MAX ||
          (input.jsText !== undefined && input.jsText.length > FILE_MAX)
        ) {
          return { ok: false as const, reason: 'bad-input' }
        }
        const map = await readMap()
        if (Object.prototype.hasOwnProperty.call(map.plugins, input.id)) {
          return { ok: false as const, reason: 'exists' }
        }
        const next: StoredMap = {
          version: 1,
          plugins: {
            ...map.plugins,
            [input.id]: {
              manifestText: input.manifestText,
              cssText: input.cssText,
              ...(input.jsText !== undefined ? { jsText: input.jsText } : {}),
            },
          },
        }
        if (!(await writeMap(next))) return { ok: false as const, reason: 'io' }
        return { ok: true as const }
      }),

    remove: (sourceKey: string) =>
      serial(async () => {
        if (typeof sourceKey !== 'string' || !isThemeId(sourceKey)) return { ok: false, reason: 'bad-key' }
        const map = await readMap()
        if (!Object.prototype.hasOwnProperty.call(map.plugins, sourceKey)) {
          return { ok: false, reason: 'not-found' }
        }
        const plugins = { ...map.plugins }
        delete plugins[sourceKey]
        if (!(await writeMap({ version: 1, plugins }))) return { ok: false, reason: 'io' }
        return { ok: true }
      }),
  }
}
