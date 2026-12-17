/**
 * 「获取标题」的装配流程：捕获目标 → 宿主取 `<title>` → 校验目标未变 → 走 `set-link`。
 *
 * 显式菜单动作与粘贴链接后的自动取标题共用同一份时序、提示与守卫：
 * 网络在宿主，写入仍在既有命令路径上（一次撤销）；异步结果落地前必须重新确认
 * 「还是那一枚链接、地址和显示文字都没被用户动过」，否则晚到的响应会覆盖用户刚改的字。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { checkExternalUrl, rejectText } from '../../core/relations/link.ts'
import type { RunWithId } from '../../core/model/runs.ts'

export type LinkTitleReason =
  | 'bad-url'
  | 'blocked'
  | 'redirect'
  | 'timeout'
  | 'network'
  | 'http'
  | 'content'
  | 'too-large'
  | 'no-title'

const FAILURE_MSG: Record<LinkTitleReason, MsgId> = {
  'bad-url': 'ui.link.fetchTitleFailed',
  blocked: 'ui.link.fetchTitleBlocked',
  redirect: 'ui.link.fetchTitleRedirect',
  timeout: 'ui.link.fetchTitleTimeout',
  network: 'ui.link.fetchTitleNetwork',
  http: 'ui.link.fetchTitleHttp',
  content: 'ui.link.fetchTitleNotHtml',
  'too-large': 'ui.link.fetchTitleTooLarge',
  'no-title': 'ui.link.fetchTitleNoTitle',
}

type Parsed = { ok: true; title: string } | { ok: false; reason: LinkTitleReason }

function parseResult(raw: unknown): Parsed | null {
  if (!raw || typeof raw !== 'object' || !('ok' in raw)) return null
  if (raw.ok === true) {
    if (!('title' in raw) || typeof raw.title !== 'string') return null
    const title = raw.title.replace(/\s+/g, ' ').trim()
    return title === '' ? { ok: false, reason: 'no-title' } : { ok: true, title }
  }
  if (
    raw.ok === false &&
    'reason' in raw &&
    typeof raw.reason === 'string' &&
    Object.hasOwn(FAILURE_MSG, raw.reason)
  ) {
    return { ok: false, reason: raw.reason as LinkTitleReason }
  }
  return null
}

export interface LinkTitleDeps {
  findRun: (runId: string) => { run: RunWithId } | null
  /** 真的写入才返回 true（走 `core.editor/set-link`，一条事务/一次撤销） */
  setLinkTitle: (runId: string, url: string, text: string) => boolean
  /** 宿主能力；web 宿主没有 ⇒ 明确说不可用，不假装在取 */
  fetchTitle?: (url: string) => Promise<unknown>
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

export function createLinkTitleFetcher(deps: LinkTitleDeps): (runId: string) => boolean {
  const inFlight = new Set<string>()
  return (runId: string): boolean => {
    if (runId === '') return false
    const hit = deps.findRun(runId)
    if (!hit || hit.run.t !== 'link') {
      deps.toast(t('ui.link.fetchTitleGone'), 'warn')
      return false
    }
    const storedUrl = hit.run.url
    const chk = checkExternalUrl(storedUrl)
    if (!chk.ok) {
      deps.toast(rejectText(chk), 'warn')
      return false
    }
    const fetchTitle = deps.fetchTitle
    if (!fetchTitle) {
      deps.toast(t('ui.link.fetchTitleUnsupported'), 'warn')
      return false
    }
    if (inFlight.has(runId)) {
      deps.toast(t('ui.link.fetchingTitle'), 'info')
      return true
    }
    const before = hit.run.v
    inFlight.add(runId)
    deps.toast(t('ui.link.fetchingTitle'), 'info')
    void (async () => {
      try {
        let raw: unknown = null
        try {
          raw = await fetchTitle(chk.url)
        } catch {
          raw = null
        }
        const result = parseResult(raw)
        if (!result) {
          deps.toast(t('ui.link.fetchTitleFailed'), 'warn')
          return
        }
        if (!result.ok) {
          deps.toast(t(FAILURE_MSG[result.reason]), 'warn')
          return
        }
        const fresh = deps.findRun(runId)
        if (!fresh || fresh.run.t !== 'link') {
          deps.toast(t('ui.link.fetchTitleGone'), 'warn')
          return
        }
        if (fresh.run.url !== storedUrl || fresh.run.v !== before) {
          deps.toast(t('ui.link.fetchTitleChanged'), 'warn')
          return
        }
        if (result.title === before) {
          deps.toast(t('ui.link.fetchTitleSame'), 'info')
          return
        }
        if (deps.setLinkTitle(runId, storedUrl, result.title)) deps.toast(t('ui.link.fetchTitleDone'), 'ok')
        else deps.toast(t('ui.link.fetchTitleFailed'), 'warn')
      } catch {
        deps.toast(t('ui.link.fetchTitleFailed'), 'warn')
      } finally {
        inFlight.delete(runId)
      }
    })()
    return true
  }
}
