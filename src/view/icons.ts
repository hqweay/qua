/**
 * 图标：**内联 SVG ＋ 一个解析点**。
 *
 * 形状（2026-10-20 定；插件自定义图标扩展）：
 *   · 图标槽的值（`props._icon`、绑定的 `icon`、菜单行的 `icon`）用 **`lucide:<name>`**；
 *   · 插件包内的图片图标由装配层解析成 **`qua-plugin://<插件 id>/<文件>`**，这里画成 <img>（同尺寸档）；
 *   · 其它不是 `lucide:` 开头的值**照字面渲染**（emoji、字符、旧数据都还能用）；
 *   · 空值 ⇒ 调用方给的**角色默认**（页 = `file`，日记 = `calendar`，反链 = `corner-up-left`）。
 *
 * 为什么**存名字**而不是存 path：属性属于知识库，path 属于这一版渲染实现。
 * 存名字才能让别的实现按前缀找到同一套图标；升级图标集时未知名字会降级成占位，不静默消失。
 *
 * 为什么**放在 `view/` 而不是 `ui/`**：
 *   · `view/block-dom.ts` 的 gutter（折叠三角 / 待办框 / 拖拽把手）也要画图标；
 *   · 而 `arch-check [13]` 规定 `core ← view ← ui ← app`，**view 不能 import ui**；
 *   · 所以图标是 **view 层的公共原语**，ui 与 app 只能往上引用它。
 *
 * 为什么**不装包**：生产依赖保持 0——`lucide-static` 只在 devDependencies（生成脚本
 * `scripts/gen-icon-catalog.mjs` 读它），path 数据以生成文件随源码提交，不跟随上游运行时漂移。
 *
 * ⚠️ **正文里的 emoji 不归这里管**：那是用户写的文本，不是图标位。
 *
 * 图形数据在 `icon-catalog.ts`（脚本生成的全量 catalog，换图标＝加一行引用，
 * 不再手粘 path）；`createIcon` 统一给属性：24 网格、2px 描边、圆头圆角；
 * 颜色一律 `currentColor`，尺寸只走 `--ui-icon-*`。
 */
import { CORE_ICON_PATHS, type CoreIconName } from './icon-core.ts'

export { CORE_ICON_PATHS as ICON_PATHS }
export type IconName = CoreIconName
/** 尺寸档：走 CSS token（`--ui-icon-sm|md|lg`），不在调用点写 px */
export type IconSize = 'sm' | 'md' | 'lg'

let fullCatalog: Record<string, string> | null = null
let fullCatalogPromise: Promise<Record<string, string>> | null = null

/** 按需动态加载全量 2,356 图标目录（与 emoji-catalog 同款懒加载，首屏只带 214 个核心图标） */
export function loadIconCatalog(): Promise<Record<string, string>> {
  if (fullCatalog) return Promise.resolve(fullCatalog)
  if (!fullCatalogPromise) {
    fullCatalogPromise = import('./icon-catalog.ts').then((m) => {
      fullCatalog = m.ICON_PATHS as unknown as Record<string, string>
      return fullCatalog
    })
  }
  return fullCatalogPromise
}

function lookupIconPath(name: string): string | undefined {
  if (Object.hasOwn(CORE_ICON_PATHS, name)) {
    return CORE_ICON_PATHS[name as CoreIconName]
  }
  if (fullCatalog && Object.hasOwn(fullCatalog, name)) {
    return fullCatalog[name]
  }
  return undefined
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * 应用 chrome 专用字形：只在代码里按 `qua:` 引用名画，不进入 Lucide 图标值空间，
 * 也不落库、不进图标选择器。与 Lucide 共用 24 网格、2px 圆头圆角、`currentColor`。
 *
 * 左右槽开关共用同一个与 Lucide 同满框的圆角窗框（18×18 内缩，20px 档约 15px，与邻接图标同视觉尺寸）：
 * 展开态在槽侧填一根较粗的圆头实心竖条（面板在场），收起态同位置收成一根细竖线
 * （槽仍以窄边示意，不留空框）；左右互为镜像，图标保留窗框边界、不铺满画布。
 */
const CHROME_ICON_PATHS = {
  'qua:dock-left-open':
    '<rect x="3" y="3" width="18" height="18" rx="3" /><rect x="6.5" y="7" width="3" height="10" rx="1.5" fill="currentColor" stroke="none" />',
  'qua:dock-right-open':
    '<rect x="3" y="3" width="18" height="18" rx="3" /><rect x="14.5" y="7" width="3" height="10" rx="1.5" fill="currentColor" stroke="none" />',
  'qua:dock-left-closed':
    '<rect x="3" y="3" width="18" height="18" rx="3" /><rect x="7.25" y="7" width="1.5" height="10" rx="0.75" fill="currentColor" stroke="none" />',
  'qua:dock-right-closed':
    '<rect x="3" y="3" width="18" height="18" rx="3" /><rect x="15.25" y="7" width="1.5" height="10" rx="0.75" fill="currentColor" stroke="none" />',
} as const
export type ChromeIconRef = keyof typeof CHROME_ICON_PATHS

function createSvgShell(size: IconSize): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.classList.add('ico')
  svg.dataset.size = size
  return svg
}

/**
 * 画一个图标。
 *
 * ⚠️ `innerHTML` 的内容是 **catalog 的静态表**（vendor 的上游 path），不是用户输入；
 *    任何来自属性的值都只经过 `isIconRef` 的白名单查表，不会拼进标记。
 */
export function createIcon(name: IconName | (string & {}), size: IconSize = 'md'): SVGSVGElement {
  const svg = createSvgShell(size)
  const markup = lookupIconPath(name)
  if (markup !== undefined) {
    svg.innerHTML = markup
    return svg
  }
  // 冷门自定义图标：先渲染空壳，懒加载全量目录到达后原地填入（核心 214 个图标 100% 同步零闪烁）
  void loadIconCatalog().then((cat) => {
    if (Object.hasOwn(cat, name)) {
      svg.innerHTML = cat[name]!
    }
  })
  return svg
}

export function createChromeIcon(ref: ChromeIconRef, size: IconSize = 'md'): SVGSVGElement {
  const svg = createSvgShell(size)
  svg.innerHTML = CHROME_ICON_PATHS[ref]
  return svg
}

/** 只给应用 chrome 用的图标槽：写 `data-icon` 并换成 `qua:` 私有字形，不认任意字符串。 */
export function renderChromeIcon(host: HTMLElement, ref: ChromeIconRef, size: IconSize = 'md'): void {
  host.replaceChildren()
  host.dataset.icon = ref
  host.appendChild(createChromeIcon(ref, size))
}

/** 插件包内图片图标的前缀（由 `core/plugin/panel.ts:pluginIconRef` 拼出） */
export const PLUGIN_ICON_PREFIX = 'qua-plugin://'

/** 图标槽的值是不是一个图标引用（`lucide:` 进查表；`qua-plugin://` 是插件图片；其余一律当字面文本） */
export function isIconRef(v: string): boolean {
  return v.startsWith('lucide:')
}

/** 这个名字在 catalog 里吗（先查核心集，若全量目录已加载则一并查） */
export function hasIconName(name: string): boolean {
  return lookupIconPath(name) !== undefined
}

/**
 * **按名字里的词找近似图标名**（相关度从高到低）。
 *
 * 只服务 AI 提案的解析：模型给 `rocket-launch` 时，表里唯一的 `rocket`
 * 就能本地收下；`note` 会命中一排 `sticky-note-*`，多个候选说明有歧义，
 * 调用方据此不做本地猜测。共用整词算分，整名互为前缀再加一档，
 * 同分短名优先（更通用的那张脸）。
 */
export function searchIconNames(query: string, limit = 20): string[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const qTokens = q.split('-').filter(Boolean)
  const table = fullCatalog ?? CORE_ICON_PATHS
  const scored: { name: string; score: number }[] = []
  for (const name of Object.keys(table)) {
    let shared = 0
    for (const token of name.split('-')) if (qTokens.includes(token)) shared += 1
    if (shared === 0) continue
    const prefix = name.startsWith(q) || q.startsWith(name) ? 2 : 0
    scored.push({ name, score: shared * 10 + prefix })
  }
  scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
  return scored.slice(0, limit).map((s) => s.name)
}

/**
 * **图标槽的唯一解析点**：清空宿主 → 写 `data-icon`（给门禁/主题读）→ 放 SVG 或字面文本。
 *
 * 三种情况：
 *   · `lucide:<known>` → SVG；
 *   · `lucide:<unknown>` → 占位图标 ＋ `title`（**不静默消失**）；
 *   · 其它任何字符串（emoji／字符／旧数据）→ 原样文本；
 *   · 空值 → 调用方给的角色默认。
 *
 * `data-icon` 始终写**原始值**：样式与断言都看它，而不是看里面有没有 svg。
 */
export function renderIcon(
  host: HTMLElement,
  value: string | undefined,
  fallback: IconName,
  size: IconSize = 'md',
): void {
  host.replaceChildren()
  const raw = value?.trim() ?? ''
  host.dataset.icon = raw
  if (raw === '') {
    host.appendChild(createIcon(fallback, size))
    return
  }
  if (raw.startsWith(PLUGIN_ICON_PREFIX)) {
    const img = document.createElement('img')
    img.className = 'ico ico-img'
    img.dataset.size = size
    img.alt = ''
    img.decoding = 'async'
    img.draggable = false
    img.addEventListener('error', () => {
      if (host.dataset.icon === raw) host.replaceChildren(createIcon(fallback, size))
    }, { once: true })
    img.src = raw
    host.appendChild(img)
    return
  }
  if (!isIconRef(raw)) {
    host.textContent = raw
    return
  }
  const name = raw.slice('lucide:'.length)
  if (hasIconName(name)) {
    host.appendChild(createIcon(name, size))
    return
  }
  const placeholder = createIcon('circle-help', size)
  host.dataset.tip = raw
  host.appendChild(placeholder)
  void loadIconCatalog().then((cat) => {
    if (!Object.hasOwn(cat, name)) return
    if (host.dataset.icon !== raw) return
    delete host.dataset.tip
    host.replaceChildren(createIcon(name, size))
  })
}
