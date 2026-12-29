/**
 * **HTML 块**的共享契约：语言名、来源（代码／文件／网址）、装它的页面、
 * 能对应用说什么话。
 *
 * 它是代码块的一种语言（代码在 `_code`，不新增块类型）；文件与网址用 `_html` 覆盖。
 * 跑在 `<iframe>` 里：页面由宿主经自定义协议提供（或直接是外站地址），
 * 外观与能力靠注入的设计 token 与 `window.qua` 桥接，不再使用 `<webview>`。
 */
import { HTML_HEIGHT_PROP, HTML_SOURCE_PROP, type Block } from '../model/model.ts'
import { isHttpUrlAddress } from '../infra/url.ts'
import type { PanelTheme } from '../plugin/panel.ts'

export { HTML_HEIGHT_PROP, HTML_SOURCE_PROP }

export const HTML_BLOCK_LANG = 'qua-html'
export const WIDGET_SCHEME = 'qua-widget'
/** postMessage 的通道标记（iframe 与宿主共用） */
export const WIDGET_CHANNEL = '__qua_widget__'
export const WIDGET_MAX_SOURCE = 200_000

/** 来源：代码（缺省）或文件／网址覆盖 */
export type HtmlSource =
  | { kind: 'file'; path: string }
  | { kind: 'url'; url: string }

export type HtmlSourceState = { kind: 'code' } | HtmlSource

/** `_html` 属性的形状判据（缺省／代码不落这一格；只有 file／url 合法） */
export function isHtmlSourceValue(v: unknown): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const s = v as { kind?: unknown; path?: unknown; url?: unknown }
  if (s.kind === 'file') return typeof s.path === 'string' && s.path.trim() !== '' && !s.path.includes('\0')
  if (s.kind === 'url') return typeof s.url === 'string' && isHttpUrlAddress(s.url)
  return false
}

/** 这一块此刻的来源（缺省／坏形状读作代码；坏形状的写侧由系统键判据拦） */
export function htmlSourceOf(b: Pick<Block, 'props'> | undefined): HtmlSourceState {
  const raw = b?.props?.[HTML_SOURCE_PROP]
  if (!isHtmlSourceValue(raw)) return { kind: 'code' }
  const s = raw as HtmlSource
  return s.kind === 'file' ? { kind: 'file', path: s.path.trim() } : { kind: 'url', url: s.url.trim() }
}

/** 来源的稳定标识（同一块换目标要重新确认；同目标改代码不重问） */
export function htmlSourceTarget(source: HtmlSourceState): string {
  if (source.kind === 'file') return `file:${source.path}`
  if (source.kind === 'url') return `url:${source.url}`
  return 'code'
}

/** 本机信任的键：块 ＋ 来源目标（设备态，不进库） */
export function htmlTrustKey(blockId: string, source: HtmlSourceState): string {
  return `${blockId}|${htmlSourceTarget(source)}`
}

/** 能对应用说的话（iframe 里调用的方法名；形状不对一律当没听见） */
export const WIDGET_METHODS = [
  'query',
  'open',
  'read',
  'run',
  'openUrl',
  'toast',
  'fetch',
  'clipboard.readText',
  'clipboard.writeText',
] as const
export type WidgetMethod = (typeof WIDGET_METHODS)[number]

/**
 * `window.qua` 的完整客户端 API 面（提示词、错误文案与运行时共用这一份目录）。
 *
 * 不带点的项是顶层方法；`clipboard.*` 与 `storage.*` 是嵌套对象上的方法。
 * 提示词里点名 `qua.<方法>(...)` 必须在表里；新增方法时同步 `runtimeScript` 与这份目录。
 */
export const WIDGET_API_METHODS = [
  'query',
  'open',
  'read',
  'run',
  'openUrl',
  'toast',
  'fetch',
  'clipboard.readText',
  'clipboard.writeText',
  'storage.get',
  'storage.set',
  'storage.remove',
  'onChange',
  'onTheme',
] as const
export type WidgetClientMethod = (typeof WIDGET_API_METHODS)[number]

const METHOD_SET: ReadonlySet<string> = new Set(WIDGET_METHODS)

/**
 * `:where` 零权重：HTML 块自己写的任何样式都盖得过。
 * 颜色/间距只用 `--ui-*`，深浅色跟着宿主推过来的 token 走。
 */
const BASE_CSS =
  ':where(html,body){margin:0;background:var(--ui-surface);color:var(--ui-text);font-family:var(--ui-font-body);font-size:var(--ui-fs-sm);line-height:1.5}' +
  ':where(body){padding:var(--ui-gap-5)}' +
  ':where(button,input,select,textarea){font:inherit;color:inherit;background:var(--ui-surface);border:thin solid var(--ui-border);border-radius:var(--ui-radius-md);padding:var(--ui-gap-2) var(--ui-gap-4)}' +
  ':where(button){cursor:pointer}' +
  ':where(button:hover){border-color:var(--ui-text-tertiary)}' +
  ':where(a){color:var(--ui-accent)}' +
  ':where(table){border-collapse:collapse}' +
  ':where(th,td){padding:var(--ui-gap-2) var(--ui-gap-3);border-bottom:thin solid var(--ui-border-subtle);text-align:start}' +
  ':where(code,pre){font-family:var(--ui-font-mono,ui-monospace,monospace)}' +
  ':where(.ui-card){background:var(--ui-surface-raised);border:thin solid var(--ui-border-subtle);border-radius:var(--ui-radius-lg);padding:var(--ui-gap-4)}' +
  ':where(.ui-muted){color:var(--ui-text-secondary)}'

const safeTokenKey = (s: string): string => s.replace(/[^A-Za-z0-9_:-]/g, '')
const safeTokenValue = (s: string): string => s.replace(/[<>{};]/g, '')

function themeStyle(theme: PanelTheme): string {
  const vars = Object.entries(theme.tokens)
    .map(([k, v]) => `${safeTokenKey(k)}:${safeTokenValue(v)}`)
    .join(';')
  return `:root{color-scheme:${safeTokenValue(theme.scheme)};${vars}}${BASE_CSS}`
}

/** 页面里的 `window.qua` 运行时（宿主与 iframe 之间只走 postMessage） */
function runtimeScript(): string {
  const CH = JSON.stringify(WIDGET_CHANNEL)
  return `(function(){
  if (window.qua) return;
  var CH = ${CH};
  var next = 1;
  var waiting = {};
  var changeFns = [];
  var themeFns = [];
  var post = function (m) { m[CH] = 1; try { parent.postMessage(m, '*'); } catch (_) {} };
  var report = function (err) {
    var msg = err && err.message ? err.message : String(err);
    post({ type: 'error', message: msg.slice(0, 500) });
  };
  var call = function (method, args) {
    return new Promise(function (resolve, reject) {
      var id = next++;
      waiting[id] = { resolve: resolve, reject: reject };
      post({ type: 'call', id: id, method: method, args: args });
    });
  };
  var api = {
    query: function (sql, values) { return call('query', [sql, values == null ? {} : values]); },
    open: function (id) { return call('open', [id]); },
    read: function (id) { return call('read', [id]); },
    run: function (name, args) { return call('run', [name, args == null ? {} : args]); },
    openUrl: function (url) { return call('openUrl', [url]); },
    toast: function (text, kind) { return call('toast', [text, kind == null ? 'info' : kind]); },
    fetch: function (url, init) { return call('fetch', [url, init == null ? {} : init]); },
    clipboard: {
      readText: function () { return call('clipboard.readText', []); },
      writeText: function (text) { return call('clipboard.writeText', [text]); }
    },
    storage: {
      get: function (key, fallback) {
        try { var raw = localStorage.getItem('qua:' + key); return raw == null ? fallback : JSON.parse(raw); }
        catch (_) { return fallback; }
      },
      set: function (key, value) {
        try { localStorage.setItem('qua:' + key, JSON.stringify(value)); return true; } catch (_) { return false; }
      },
      remove: function (key) {
        try { localStorage.removeItem('qua:' + key); return true; } catch (_) { return false; }
      }
    },
    onChange: function (fn) { if (typeof fn === 'function') changeFns.push(fn); },
    onTheme: function (fn) { if (typeof fn === 'function') themeFns.push(fn); }
  };
  try { Object.defineProperty(window, 'qua', { value: api, configurable: true }); } catch (_) { window.qua = api; }
  var applyTheme = function (theme) {
    if (!theme) return;
    try {
      document.documentElement.style.colorScheme = theme.scheme || '';
      var tokens = theme.tokens || {};
      for (var k in tokens) if (Object.prototype.hasOwnProperty.call(tokens, k)) document.documentElement.style.setProperty(k, String(tokens[k]));
    } catch (_) {}
  };
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m[CH] !== 1) return;
    if (m.type === 'reply') {
      var w = waiting[m.id];
      delete waiting[m.id];
      if (!w) return;
      if (m.error != null) w.reject(new Error(String(m.error)));
      else w.resolve(m.value);
    } else if (m.type === 'change') {
      for (var i = 0; i < changeFns.length; i++) { try { changeFns[i](); } catch (err) { report(err); } }
    } else if (m.type === 'theme') {
      applyTheme(m.theme);
      for (var j = 0; j < themeFns.length; j++) { try { themeFns[j](m.theme); } catch (err2) { report(err2); } }
    }
  });
  window.addEventListener('error', function (e) { report(e.error || e.message); });
  window.addEventListener('unhandledrejection', function (e) { report(e.reason); });
  var pending = 0;
  var sendSize = function () {
    pending = 0;
    var b = document.body;
    if (!b) return;
    var cs = getComputedStyle(b);
    var mt = parseFloat(cs.marginTop) || 0;
    var mb = parseFloat(cs.marginBottom) || 0;
    var h = Math.max(b.scrollHeight, Math.ceil(b.getBoundingClientRect().height)) + mt + mb;
    post({ type: 'size', height: h });
  };
  var schedule = function () { if (!pending) pending = requestAnimationFrame(sendSize); };
  var observe = function () {
    schedule();
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(schedule);
      if (document.body) ro.observe(document.body);
    }
    var mo = new MutationObserver(schedule);
    if (document.body) mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(schedule, 0);
    setTimeout(schedule, 120);
    setTimeout(schedule, 600);
  };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', observe);
  else observe();
})();`
}

const runtimeTag = (): string => `<script>${runtimeScript()}</script>`
const themeTag = (theme: PanelTheme): string => `<style>${themeStyle(theme)}</style>`

/** 给文件来源注入的头部片段：设计 token ＋ 原生基础样式 ＋ `window.qua` 运行时 */
export function widgetHead(theme: PanelTheme): string {
  return `${themeTag(theme)}${runtimeTag()}`
}

/** 把注入片段放进一份完整 HTML 文档（没有 `<head>` 时插到 `<html>` 后或最前） */
export function injectWidgetHead(html: string, head: string): string {
  const headOpen = /<head\b[^>]*>/i.exec(html)
  if (headOpen && headOpen.index !== undefined) {
    const at = headOpen.index + headOpen[0].length
    return html.slice(0, at) + head + html.slice(at)
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(html)
  if (htmlOpen && htmlOpen.index !== undefined) {
    const at = htmlOpen.index + htmlOpen[0].length
    return html.slice(0, at) + head + html.slice(at)
  }
  return head + html
}

/** 外观跟着页面一起给，第一帧就是对的颜色；运行时在用户脚本之前就位 */
export function widgetPage(code: string, theme: PanelTheme, mode: 'run' | 'preview' = 'run'): string {
  if (mode === 'preview') {
    const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`
    return `<!doctype html><html><head><meta charset="utf-8">${policy}${themeTag(theme)}</head><body>${code}</body></html>`
  }
  return `<!doctype html><html><head><meta charset="utf-8">${widgetHead(theme)}</head><body>${code}</body></html>`
}

export type WidgetMessage =
  | { type: 'call'; id: number; method: WidgetMethod; args: readonly unknown[] }
  | { type: 'size'; height: number }
  | { type: 'error'; message: string }

/** HTML 块说来的话一律当不可信：形状不对就当没听见 */
export function parseWidgetMessage(raw: unknown): WidgetMessage | null {
  if (raw === null || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  if (m.type === 'size' && num(m.height)) return { type: 'size', height: m.height }
  if (m.type === 'error' && typeof m.message === 'string') return { type: 'error', message: m.message.slice(0, 500) }
  if (m.type === 'call' && num(m.id) && typeof m.method === 'string' && METHOD_SET.has(m.method) && Array.isArray(m.args)) {
    return { type: 'call', id: m.id, method: m.method as WidgetMethod, args: m.args }
  }
  return null
}

export const WIDGET_MIN_H = 64
export const WIDGET_MAX_H = 2400
export const WIDGET_HEIGHT_STEP = 16
export const WIDGET_HEIGHT_BOOST = 4

/** 固定高度（`_htmlH`）的形状判据：整数像素，夹在可用区间里 */
export function isHtmlHeightValue(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) && v >= WIDGET_MIN_H && v <= WIDGET_MAX_H
}

/** 这一块有没有固定的高度（缺省＝自动；坏值读作自动） */
export function htmlHeightOf(b: Pick<Block, 'props'> | undefined): number | undefined {
  const raw = b?.props?.[HTML_HEIGHT_PROP]
  return isHtmlHeightValue(raw) ? raw : undefined
}

export function clampWidgetHeight(h: number): number {
  if (!Number.isFinite(h)) return WIDGET_MIN_H
  return Math.min(WIDGET_MAX_H, Math.max(WIDGET_MIN_H, Math.round(h)))
}

/** 自动高度（内容上报）用的夹取：向上取整，免得内容只露半行 */
export const widgetHeight = (h: number): number => Math.min(WIDGET_MAX_H, Math.max(WIDGET_MIN_H, Math.ceil(h)))

/** 拖拽手柄：从起始高度量起，向下拉大、向上缩小；结果夹进合法区间 */
export function htmlHeightAfterDrag(startHeight: number, deltaY: number): number {
  return clampWidgetHeight(clampWidgetHeight(startHeight) + (Number.isFinite(deltaY) ? deltaY : 0))
}

/** 键盘调高：↑ 收短、↓ 拉高；Shift 加速 */
export function htmlHeightAfterKey(startHeight: number, key: string, boost = false): number | null {
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null
  const step = WIDGET_HEIGHT_STEP * (boost ? WIDGET_HEIGHT_BOOST : 1)
  return clampWidgetHeight(clampWidgetHeight(startHeight) + (key === 'ArrowDown' ? step : -step))
}
