/**
 * 链接站点图标（favicon）渲染侧：
 *   1. 开关打开时才给 `.atom-link` 前加图标位（未识别/未加载 = 小地球兜底）；
 *   2. 成功图标按 origin 存设备侧缓存（有界 LRU，最多 120 条 / 总 600K 字符，超量删最旧）；
 *   3. 失败不永久缓存：离线时跳过，联网或下次看到链接时重试（带短冷却避免瞬时轰炸）；
 *   4. 网络请求只走主进程桥（`fetchLinkFavicon`），不把任意外链直接塞给 img，权限与 SSRF 守在主进程。
 */
import { renderIcon } from './icons.ts'

export interface LinkFaviconOptions {
  enabled: () => boolean
  fetchFavicon?: (url: string) => Promise<unknown>
  /** 设备侧缓存读写由装配层注入（视图模块不直接碰存储适配器）。 */
  readCache?: () => string | null
  writeCache?: (raw: string) => void
}

interface StoredIcon {
  dataUrl: string
  at: number
}

export const LINK_FAVICON_CACHE_KEY = 'qua.linkFavicons.v1'
const MAX_ENTRIES = 120
const MAX_TOTAL_CHARS = 600_000
const MAX_DATA_URL_CHARS = 96 * 1024
const RETRY_AFTER_MS = 30_000

let options: LinkFaviconOptions = { enabled: () => false }
let store: Map<string, StoredIcon> | null = null
const inFlight = new Set<string>()
const failedAt = new Map<string, number>()
const attachedAtoms = new Set<HTMLElement>()
let onlineBound = false

function originOf(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

function isSafeDataUrl(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_DATA_URL_CHARS
    && /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|bmp);base64,[A-Za-z0-9+/=]+$/i.test(value)
}

function pruneStore(): void {
  if (!store) return
  let total = 0
  for (const entry of store.values()) total += entry.dataUrl.length
  const ordered = [...store.entries()].sort((a, b) => a[1].at - b[1].at)
  let index = 0
  while (store.size > MAX_ENTRIES || total > MAX_TOTAL_CHARS) {
    const next = ordered[index++]
    if (!next) break
    if (!store.has(next[0])) continue
    store.delete(next[0])
    total -= next[1].dataUrl.length
  }
}

function loadStore(): Map<string, StoredIcon> {
  if (store) return store
  store = new Map()
  try {
    const raw = options.readCache?.() ?? null
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      const entries = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as { entries?: unknown }).entries
        : null
      if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
        for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue
          const o = value as Record<string, unknown>
          if (!isSafeDataUrl(o.dataUrl)) continue
          const at = typeof o.at === 'number' && Number.isFinite(o.at) ? o.at : 0
          store.set(key, { dataUrl: o.dataUrl, at })
        }
      }
      pruneStore()
    }
  } catch {
    store = new Map()
  }
  return store
}

function saveStore(): void {
  if (!store) return
  pruneStore()
  try {
    const write = options.writeCache
    if (!write) return
    const entries: Record<string, StoredIcon> = {}
    for (const [key, value] of store) entries[key] = value
    write(JSON.stringify({ entries }))
  } catch {
    /* 存储满或被禁用：内存缓存仍可用 */
  }
}

function paintFallback(span: HTMLElement): void {
  span.replaceChildren()
  span.dataset.iconState = 'fallback'
  renderIcon(span, 'lucide:globe', 'globe', 'sm')
}

function paintImage(span: HTMLElement, dataUrl: string): void {
  const img = document.createElement('img')
  img.className = 'atom-favicon-img'
  img.alt = ''
  img.draggable = false
  img.decoding = 'async'
  img.src = dataUrl
  span.replaceChildren(img)
  span.dataset.iconState = 'ready'
}

function ensureSpan(atom: HTMLElement): HTMLElement {
  let span = atom.querySelector<HTMLElement>(':scope > .atom-favicon')
  if (!span) {
    span = document.createElement('span')
    span.className = 'atom-favicon'
    span.contentEditable = 'false'
    span.draggable = false
    span.setAttribute('aria-hidden', 'true')
    atom.prepend(span)
  }
  return span
}

function updateAtomsForOrigin(origin: string, dataUrl: string | null): void {
  for (const atom of [...attachedAtoms]) {
    if (!atom.isConnected) {
      attachedAtoms.delete(atom)
      continue
    }
    const raw = atom.dataset.linkUrl ?? ''
    if (originOf(raw) !== origin) continue
    if (!options.enabled()) continue
    const span = ensureSpan(atom)
    if (dataUrl !== null) paintImage(span, dataUrl)
    else paintFallback(span)
  }
}

function scheduleLoad(origin: string, rawUrl: string): void {
  if (!options.enabled() || inFlight.has(origin)) return
  const fetchFavicon = options.fetchFavicon
  if (!fetchFavicon) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const failed = failedAt.get(origin)
  if (failed !== undefined && Date.now() - failed < RETRY_AFTER_MS) return
  inFlight.add(origin)
  void Promise.resolve()
    .then(() => fetchFavicon(rawUrl))
    .then((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        failedAt.set(origin, Date.now())
        return
      }
      const o = raw as Record<string, unknown>
      if (o.ok !== true) {
        failedAt.set(origin, Date.now())
        return
      }
      if (!isSafeDataUrl(o.dataUrl)) {
        failedAt.set(origin, Date.now())
        return
      }
      failedAt.delete(origin)
      const map = loadStore()
      map.set(origin, { dataUrl: o.dataUrl, at: Date.now() })
      pruneStore()
      saveStore()
      updateAtomsForOrigin(origin, o.dataUrl)
    })
    .catch(() => {
      failedAt.set(origin, Date.now())
    })
    .finally(() => {
      inFlight.delete(origin)
    })
}

function syncAtom(atom: HTMLElement, rawUrl: string): void {
  const origin = originOf(rawUrl)
  const enabled = options.enabled()
  const existing = atom.querySelector<HTMLElement>(':scope > .atom-favicon')
  if (!enabled || origin === null) {
    existing?.remove()
    return
  }
  attachedAtoms.add(atom)
  const cached = loadStore().get(origin)
  const span = ensureSpan(atom)
  if (cached && isSafeDataUrl(cached.dataUrl)) {
    paintImage(span, cached.dataUrl)
    return
  }
  paintFallback(span)
  scheduleLoad(origin, rawUrl)
}

/** 在刚构建好的外链原子上挂图标位；开关关闭时不生成任何 DOM。 */
export function attachLinkFavicon(atom: HTMLElement, rawUrl: string): void {
  if (!options.enabled()) return
  syncAtom(atom, rawUrl)
}

/** 重扫当前 DOM 中所有外链原子（开关切换/联网/首次配置后调用）。 */
export function syncAllLinkFavicons(): void {
  if (typeof document === 'undefined') return
  for (const atom of [...attachedAtoms]) if (!atom.isConnected) attachedAtoms.delete(atom)
  for (const atom of Array.from(document.querySelectorAll<HTMLElement>('.atom[data-atom-kind="link"]'))) {
    const url = atom.dataset.linkUrl ?? ''
    if (url !== '') syncAtom(atom, url)
  }
}

export function configureLinkFavicons(next: LinkFaviconOptions): void {
  options = next
  loadStore()
  if (!onlineBound && typeof window !== 'undefined') {
    onlineBound = true
    window.addEventListener('online', () => {
      failedAt.clear()
      syncAllLinkFavicons()
    })
  }
  syncAllLinkFavicons()
}
