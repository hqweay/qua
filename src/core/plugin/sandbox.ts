/**
 * **插件后台脚本的隔离环境**：Worker 源码 ＋ 消息协议（纯逻辑，零 DOM）。
 *
 * 没有页面、文件、网络、本机设置，全局名都被影子掉。
 * 插件拿到的只有一个 `qua` 对象；它的每个动作都变成一条消息，由宿主按这个插件被允许的权限
 * 逐条判断。所以「插件能做什么」只有宿主那一处说了算，脚本里改不掉。
 */
import { pluginJsIssues } from './manifest.ts'
import type { PluginLogLevel } from './api.ts'

/** 插件 → 宿主：注册类（没有回执） */
export type PluginContribution =
  | { kind: 'command'; id: string; title: string; icon?: string; key?: string; hidden?: boolean }
  | { kind: 'menu'; id: string; title: string; icon?: string; on: 'block' | 'page' | 'tag' }
  | { kind: 'slash'; id: string; title: string; icon?: string; keywords?: string[] }

/** 插件 → 宿主：要回执的调用。后台脚本与面板共用同一张表 */
export type PluginCall =
  | { method: 'api'; command: string; args: Record<string, unknown> }
  | { method: 'data.get'; key: string }
  | { method: 'data.set'; key: string; value: unknown }
  | { method: 'data.keys' }
  | { method: 'settings' }
  | { method: 'fetch'; url: string; init: Record<string, unknown> }
  | { method: 'toast'; text: string; kind: 'ok' | 'warn' | 'info' }
  | { method: 'open'; id: string; where: 'center' | 'side' | 'tab' }
  | { method: 'panel'; id: string; surface: 'slot' | 'floating' }
  | { method: 'post'; message: unknown }

/** 后台脚本里影子掉的全局名（全传 `undefined`）：能碰到全局、网络、存储、模块装载、构造函数的那些 */
export const SHADOWED_WORKER_GLOBALS: readonly string[] = [
  'self',
  'globalThis',
  'window',
  'document',
  'parent',
  'top',
  'opener',
  'frames',
  'navigator',
  'location',
  'fetch',
  'XMLHttpRequest',
  'XMLHttpRequestUpload',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'Worker',
  'SharedWorker',
  'BroadcastChannel',
  'MessageChannel',
  'WebTransport',
  'RTCPeerConnection',
  'RTCDataChannel',
  'Function',
  'postMessage',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'close',
  'require',
  'process',
  'module',
  'exports',
  'electron',
  'localStorage',
  'sessionStorage',
  'Deno',
  'Bun',
  'Buffer',
  'global',
  '__dirname',
  '__filename',
  'Image',
  'ImageBitmap',
  'OffscreenCanvas',
  'WebAssembly',
  'SharedArrayBuffer',
  'Atomics',
  'FileReader',
  'FileReaderSync',
  'createImageBitmap',
]

export type PluginEvent = 'page' | 'change' | 'settings' | 'theme' | 'message'

export type FromPlugin =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'contribute'; item: PluginContribution }
  | { type: 'call'; seq: number; run: string; call: PluginCall }
  | { type: 'done'; run: string }
  /** 面板内容的高度：这一格跟着长 */
  | { type: 'size'; height: number }
  | { type: 'log'; level: PluginLogLevel; text: string }
  /** 面板里按 Esc：只让宿主收起到浮窗，不关侧槽卡 */
  | { type: 'dismiss' }
  /** 面板首帧已经画出来（DOM 就绪后的下一帧）：宿主据此淡入，不在空 iframe 上先亮 */
  | { type: 'shown' }

const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v !== '' && v.length <= max
const rec = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const icon = (v: unknown): { icon?: string } => (typeof v === 'string' && /^lucide:[a-z0-9-]{1,40}$/.test(v) ? { icon: v } : {})

export function parsePluginCall(v: unknown): PluginCall | null {
  if (!rec(v)) return null
  switch (v.method) {
    case 'api':
      return str(v.command) ? { method: 'api', command: v.command, args: rec(v.args) ? v.args : {} } : null
    case 'data.get':
      return str(v.key) ? { method: 'data.get', key: v.key } : null
    case 'data.set':
      return str(v.key) ? { method: 'data.set', key: v.key, value: v.value } : null
    case 'data.keys':
    case 'settings':
      return { method: v.method }
    case 'fetch':
      return str(v.url, 4000) ? { method: 'fetch', url: v.url, init: rec(v.init) ? v.init : {} } : null
    case 'toast':
      return str(v.text, 500) ? { method: 'toast', text: v.text, kind: v.kind === 'ok' || v.kind === 'warn' ? v.kind : 'info' } : null
    case 'open':
      return str(v.id) ? { method: 'open', id: v.id, where: v.where === 'side' || v.where === 'tab' ? v.where : 'center' } : null
    case 'panel':
      return str(v.id) ? { method: 'panel', id: v.id, surface: v.surface === 'floating' ? 'floating' : 'slot' } : null
    case 'post':
      return { method: 'post', message: v.message }
    default:
      return null
  }
}

function parseContribution(v: unknown): PluginContribution | null {
  if (!rec(v) || typeof v.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(v.id) || !str(v.title)) return null
  const base = { id: v.id, title: v.title, ...icon(v.icon) }
  if (v.kind === 'command') return { kind: 'command', ...base, ...(str(v.key, 40) ? { key: v.key } : {}), ...(v.hidden === true ? { hidden: true } : {}) }
  if (v.kind === 'menu') return { kind: 'menu', ...base, on: v.on === 'page' || v.on === 'tag' ? v.on : 'block' }
  if (v.kind === 'slash') {
    const keywords = Array.isArray(v.keywords) ? (v.keywords as unknown[]).filter((x): x is string => str(x, 40)).slice(0, 20) : []
    return { kind: 'slash', ...base, ...(keywords.length > 0 ? { keywords } : {}) }
  }
  return null
}

/** 不合协议的消息返回 null（宿主丢弃并记一笔，不因此杀掉插件） */
export function parsePluginMessage(raw: unknown): FromPlugin | null {
  if (!rec(raw)) return null
  switch (raw.type) {
    case 'ready':
      return { type: 'ready' }
    case 'dismiss':
      return { type: 'dismiss' }
    case 'shown':
      return { type: 'shown' }
    case 'error':
      return { type: 'error', message: String(raw.message ?? 'error').slice(0, 500) }
    case 'contribute': {
      const item = parseContribution(raw.item)
      return item ? { type: 'contribute', item } : null
    }
    case 'call': {
      const call = parsePluginCall(raw.call)
      return call && typeof raw.seq === 'number' ? { type: 'call', seq: raw.seq, run: typeof raw.run === 'string' ? raw.run : '', call } : null
    }
     case 'size':
      return typeof raw.height === 'number' && raw.height > 0 ? { type: 'size', height: Math.min(raw.height, 4000) } : null
     case 'done':
      return typeof raw.run === 'string' ? { type: 'done', run: raw.run } : null
     case 'log': {
      const level: PluginLogLevel =
        raw.level === 'info' || raw.level === 'warn' || raw.level === 'error' || raw.level === 'debug' ? raw.level : 'log'
      return { type: 'log', level, text: String(raw.text ?? '').slice(0, 1000) }
     }
    default:
      return null
  }
}

/**
 * 后台脚本与面板共用的 `qua` 对象源码。
 *
 * `send(message)` 由外层给（Worker 用 `postMessage`，面板用 `parent.postMessage`）。
 * `run` 是「这一次动作」的编号：同一次点击里的多次修改并成一步撤销。
 * `page` 事件会补发：面板的脚本是单独文件时，宿主报当前页往往早于它订阅。
 */
export const PLUGIN_API_SOURCE = `function __makeQua(send, boot) {
  'use strict';
  var seq = 0, waiting = Object.create(null), listeners = Object.create(null), handlers = Object.create(null), current = '', page;
  function call(c) {
    var n = ++seq, run = current;
    return new Promise(function (ok, no) { waiting[n] = [ok, no]; send({ type: 'call', seq: n, run: run, call: c }); });
  }
  function message(e) { try { return e && e.message !== undefined ? String(e.message) : String(e); } catch (_) { return 'error'; } }
  function add(kind, o) {
    o = o || {};
    handlers[kind + ':' + o.id] = o.run;
    send({ type: 'contribute', item: { kind: kind, id: o.id, title: o.title, icon: o.icon, key: o.key, hidden: o.hidden, on: o.on, keywords: o.keywords } });
  }
  function start(run, fn, arg) {
    if (run) current = run;
    var out;
    try { out = Promise.resolve(fn(arg)); } catch (e) { out = Promise.reject(e); }
    return out.then(function () {}, function (e) { send({ type: 'error', message: message(e) }); }).then(function () {
      if (current === run) current = '';
      if (run) send({ type: 'done', run: run });
    });
  }
  var qua = Object.freeze({
    id: boot.id, version: boot.version, locale: boot.locale,
    command: function (o) { add('command', o); },
    menu: function (o) { add('menu', o); },
    slash: function (o) { add('slash', o); },
    api: function (command, args) { return call({ method: 'api', command: String(command).indexOf('/') < 0 ? 'core.api/' + command : String(command), args: args || {} }); },
    data: Object.freeze({
      get: function (key) { return call({ method: 'data.get', key: key }); },
      set: function (key, value) { return call({ method: 'data.set', key: key, value: value }); },
      remove: function (key) { return call({ method: 'data.set', key: key }); },
      keys: function () { return call({ method: 'data.keys' }); }
    }),
    settings: function () { return call({ method: 'settings' }); },
    fetch: function (url, init) { return call({ method: 'fetch', url: String(url), init: init || {} }); },
    toast: function (text, kind) { return call({ method: 'toast', text: String(text), kind: kind }); },
    open: function (id, where) { return call({ method: 'open', id: id, where: where }); },
    openPanel: function (id, options) { return call({ method: 'panel', id: id, surface: options && options.surface === 'floating' ? 'floating' : 'slot' }); },
    post: function (m) { return call({ method: 'post', message: m }); },
    on: function (name, fn) {
      var list = listeners[name] || (listeners[name] = []);
      list.push(fn);
      if (name === 'page' && page !== undefined) Promise.resolve().then(function () { if (list.indexOf(fn) >= 0) start('', fn, page); });
      return function () { var i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
    }
  });
  return {
    qua: qua,
    receive: function (m) {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'reply') {
        var w = waiting[m.seq];
        if (!w) return;
        delete waiting[m.seq];
        if (m.ok) w[0](m.value); else w[1](new Error(m.error || 'failed'));
      } else if (m.type === 'run') {
        var h = handlers[m.key];
        if (typeof h === 'function') start(m.run, h, m.context || {}); else send({ type: 'done', run: m.run });
      } else if (m.type === 'event') {
        if (m.name === 'page') page = m.detail;
        var list = (listeners[m.name] || []).slice();
        for (var i = 0; i < list.length; i++) start('', list[i], m.detail);
      }
    }
  };
}`

export interface PluginBoot {
  id: string
  version: string
  locale: string
}

/** 拼 Worker 源码；代码必须先过 `pluginJsIssues`，这里再判一次（调用方绕不过去） */
export function buildPluginWorkerSource(js: string, boot: PluginBoot): string {
  const issues = pluginJsIssues(js)
  if (issues.length > 0) throw new Error(`plugin sandbox: ${issues[0]!}`)
  return `(function () {
  'use strict';
  var __send = self.postMessage.bind(self);
  function __fmtLog(args) {
    var out = [];
    for (var i = 0; i < args.length; i++) {
      var a = args[i];
      try { out.push(typeof a === 'string' ? a : (a && typeof a === 'object' ? JSON.stringify(a) : String(a))); }
      catch (e) { out.push('[unserializable]'); }
    }
    return out.join(' ');
  }
  ${PLUGIN_API_SOURCE}
  var __host = __makeQua(__send, ${JSON.stringify(boot)});
  var __console = (function () {
    var out = {}, levels = ['log', 'info', 'warn', 'error', 'debug'], base = typeof console !== 'undefined' ? console : null;
    for (var i = 0; i < levels.length; i++) (function (level) {
      var orig = base && base[level];
      out[level] = function () {
        try { __send({ type: 'log', level: level, text: __fmtLog(arguments).slice(0, 1000) }); } catch (e) {}
        try { if (orig) orig.apply(base, arguments); } catch (e) {}
      };
    })(levels[i]);
    return out;
  })();
  addEventListener('message', function (ev) { __host.receive(ev.data); });
  addEventListener('unhandledrejection', function (ev) { __send({ type: 'error', message: String(ev.reason && ev.reason.message || ev.reason) }); });
  function __user(qua, console, __host, __send, __makeQua, ${SHADOWED_WORKER_GLOBALS.join(', ')}) {
    'use strict';
${js}
  }
  try { __user(__host.qua, __console); } catch (e) { __send({ type: 'error', message: String(e && e.message || e) }); return; }
  __send({ type: 'ready' });
})();
`
}
