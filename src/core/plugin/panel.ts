/**
 * **插件面板**：一张隔离页面 ＋ 注入的桥。
 *
 * 页面从桌面壳的 `qua-plugin://<插件 id>/` 取文件，装在没有同源权限的 iframe 里：
 * 碰不到应用的页面、存储与网络，唯一的出口是和后台脚本同一个 `qua` 对象。
 * 桥在页面自己的脚本之前注入，插件作者不用引任何东西。
 */
import { pluginIconFile } from './manifest.ts'
import { PLUGIN_API_SOURCE } from './sandbox.ts'

export const PLUGIN_SCHEME = 'qua-plugin'
export const PLUGIN_BRIDGE_PATH = '__qua.js'

/** 面板能用的界面变量：宿主把现值送进去，换主题时再送一次 */
export const PANEL_TOKENS: readonly string[] = [
  '--ui-surface', '--ui-surface-raised', '--ui-surface-sunken', '--ui-canvas', '--ui-text', '--ui-text-secondary', '--ui-text-tertiary',
  '--ui-border', '--ui-border-subtle', '--ui-accent', '--ui-accent-soft', '--ui-bg-hover', '--ui-danger', '--ui-ok', '--ui-warn',
  '--ui-font-body', '--ui-font-mono', '--ui-fs-xs', '--ui-fs-sm', '--ui-fs-md', '--ui-line-h', '--ui-radius-sm', '--ui-radius-md', '--ui-radius-lg',
  '--ui-gap-1', '--ui-gap-2', '--ui-gap-3', '--ui-gap-4', '--ui-gap-5',
]

/** 应用此刻的外观：给隔离页面（插件面板）穿上同一套颜色 */
export interface PanelTheme {
  scheme: string
  tokens: Record<string, string>
}

/** 只许自己包里的东西；不联网（联网走 `qua.fetch`，由宿主按声明的网址放行） */
export const PANEL_CSP = [
  "default-src 'none'",
  `script-src ${PLUGIN_SCHEME}: 'unsafe-inline'`,
  `style-src ${PLUGIN_SCHEME}: 'unsafe-inline'`,
  `img-src ${PLUGIN_SCHEME}: data: blob:`,
  `font-src ${PLUGIN_SCHEME}: data:`,
  `media-src ${PLUGIN_SCHEME}: data: blob:`,
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** 面板基础样式：`:where` 零权重，插件自己写的任何样式都盖得过 */
const BASE_CSS =
  ':where(html,body){margin:0;background:transparent;color:var(--ui-text);font-family:var(--ui-font-body);font-size:var(--ui-fs-sm)}' +
  ':where(button,input,select,textarea){font:inherit;color:inherit}'

export const PANEL_BRIDGE_SOURCE = `(function () {
  'use strict';
  ${PLUGIN_API_SOURCE}
  var boot = { id: '', version: '', locale: 'zh-CN' };
  try { boot = JSON.parse(decodeURIComponent(location.hash.slice(1))); } catch (e) {}
  var style = document.createElement('style');
  style.textContent = ${JSON.stringify(BASE_CSS)};
  document.head.prepend(style);
  var host = __makeQua(function (m) { parent.postMessage(m, '*'); }, boot);
  function __fmtLog(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      try { out.push(typeof a === 'string' ? a : (a && typeof a === 'object' ? JSON.stringify(a) : String(a))); }
      catch (e) { out.push('[unserializable]'); }
    }
    return out.join(' ');
  }
  function __sendLog(level, text) {
    try { parent.postMessage({ type: 'log', level: level, text: String(text).slice(0, 1000) }, '*'); } catch (e) {}
  }
  (function () {
    var base = window.console, levels = ['log', 'info', 'warn', 'error', 'debug'];
    if (!base) return;
    for (var i = 0; i < levels.length; i++) (function (level) {
      var orig = base[level];
      try {
        base[level] = function () {
          __sendLog(level, __fmtLog(arguments));
          try { if (orig) orig.apply(base, arguments); } catch (e) {}
        };
      } catch (e) {}
    })(levels[i]);
  })();
  addEventListener('error', function (ev) { __sendLog('error', ev && ev.message ? ev.message : 'error'); });
  addEventListener('unhandledrejection', function (ev) { __sendLog('error', ev && ev.reason ? String(ev.reason.message || ev.reason) : 'error'); });
  addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || ev.isComposing) return;
    setTimeout(function () {
      if (ev.defaultPrevented) return;
      try { parent.postMessage({ type: 'dismiss' }, '*'); } catch (e) {}
    }, 0);
  });
  function __signalShown() {
    try { parent.postMessage({ type: 'shown' }, '*'); } catch (e) {}
  }
  if (document.readyState === 'loading') {
    addEventListener('DOMContentLoaded', function () { requestAnimationFrame(__signalShown); });
  } else {
    requestAnimationFrame(__signalShown);
  }
  addEventListener('message', function (ev) {
    if (ev.source !== parent) return;
    var m = ev.data;
    if (m && m.type === 'theme') {
      var root = document.documentElement;
      root.style.colorScheme = m.scheme;
      for (var k in m.tokens) root.style.setProperty(k, m.tokens[k]);
    }
    host.receive(m);
  });
  Object.defineProperty(window, 'qua', { value: host.qua });
  parent.postMessage({ type: 'ready' }, '*');
  addEventListener('DOMContentLoaded', function () {
    new ResizeObserver(function () {
      parent.postMessage({ type: 'size', height: Math.ceil(document.documentElement.getBoundingClientRect().height) }, '*');
    }).observe(document.documentElement);
  });
})();`

export function panelUrl(key: string, file: string, digest: string, boot: { id: string; version: string; locale: string }): string {
  return `${PLUGIN_SCHEME}://${key}/${file}?v=${digest.slice(0, 12)}#${encodeURIComponent(JSON.stringify(boot))}`
}

/**
 * 图标解析：包内图片图标走 `qua-plugin://<插件 id>/<文件>`（与面板同一个协议、同一份静态服务），
 * `lucide:` 名与 emoji 等普通文本原样返回（`view/icons.ts:renderIcon` 认这个前缀画 <img>）。
 */
export function pluginIconRef(key: string, icon: string): string {
  const file = pluginIconFile(icon)
  if (file === null) return icon
  return `${PLUGIN_SCHEME}://${key}/${file.split('/').map(encodeURIComponent).join('/')}`
}

/** 把桥放到页面第一段脚本之前 */
export function withPanelBridge(html: string): string {
  const tag = `<script src="/${PLUGIN_BRIDGE_PATH}"></script>`
  const head = /<head\b[^>]*>/i.exec(html)
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length)
  const doc = /<html\b[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  const at = doc ? doc.index + doc[0].length : 0
  return `${html.slice(0, at)}<head>${tag}</head>${html.slice(at)}`
}
