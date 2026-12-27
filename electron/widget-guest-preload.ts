/**
 * HTML 小工具里的 `qua`：只有查询、打开块、听变化，没有一条能改笔记。
 *
 * 它与页面同一个线程：页面死循环时答不了 `ping`，宿主就知道该把它停掉。
 */
import { contextBridge, ipcRenderer } from 'electron'
import { WIDGET_CHANNEL } from '../src/core/widget/widget.ts'

const send = (m: unknown): void => ipcRenderer.sendToHost(WIDGET_CHANNEL, m)
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
const listeners: (() => void)[] = []
let next = 1

const call = (method: string, ...args: unknown[]): Promise<unknown> =>
  new Promise((resolve, reject) => {
    waiting.set(next, { resolve, reject })
    send({ type: 'call', id: next++, method, args })
  })

contextBridge.exposeInMainWorld('qua', {
  query: (sql: unknown, values: unknown) => call('query', sql, values ?? {}),
  open: (id: unknown) => call('open', id),
  onChange: (fn: unknown) => {
    if (typeof fn === 'function') listeners.push(fn as () => void)
  },
})

ipcRenderer.on(WIDGET_CHANNEL, (_e, m: { type: string; id: number; value?: unknown; error?: string; scheme: string; tokens: Record<string, string> }) => {
  if (m.type === 'ping') send({ type: 'pong' })
  else if (m.type === 'change') for (const fn of listeners) fn()
  else if (m.type === 'reply') {
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (m.error === undefined) w?.resolve(m.value)
    else w?.reject(new Error(m.error))
  } else if (m.type === 'theme') {
    document.documentElement.style.colorScheme = m.scheme
    for (const [k, v] of Object.entries(m.tokens)) document.documentElement.style.setProperty(k, v)
  }
})

addEventListener('DOMContentLoaded', () => {
  new ResizeObserver(() => send({ type: 'size', height: document.body.getBoundingClientRect().height })).observe(document.body)
})

/** 滚轮不会从容器里冒出来：里面没得滚，就把这一下交给笔记页 */
addEventListener(
  'wheel',
  (e) => {
    if (e.ctrlKey || e.deltaY === 0) return
    for (let el = e.target as Element | null; el; el = el.parentElement) {
      const room = e.deltaY > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop
      if (room > 1 && (el === document.scrollingElement || /auto|scroll/.test(getComputedStyle(el).overflowY))) return
    }
    send({ type: 'wheel', dy: e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY })
  },
  { passive: true },
)
