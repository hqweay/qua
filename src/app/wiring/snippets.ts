/**
 * **代码片段装配**：本机 CSS/JS 片段的管理、持久化与运行态应用。
 *
 * 边界与主题插件一致：
 *   · 片段住设备偏好（`prefs.snippets` / `snippetsTypeEnabled` / `snippetJsTrust`），
 *     不写库、不随 S3 同步；
 *   · CSS 先过 `themeCssIssues`，再以 `textContent` 写独立 `<style id="qua-snippet-css-...">`；
 *   · JS 先过 `themeJsIssues`，且必须在本机显式信任（按片段 id + 内容指纹），
 *     在隔离 Worker 沙箱中运行，只接受 `snippet.setToken / setCss ...`（同主题沙箱协议）输出。
 */
import { darkQuery, resolveTheme } from '../../core/infra/theme.ts'
import {
  SNIPPET_BACKUP_MAX,
  SNIPPET_COUNT_MAX,
  SNIPPET_GROUP_MAX,
  SNIPPET_GROUP_NAME_MAX,
  SNIPPET_NAME_MAX,
  SNIPPET_SORT_MODES,
  isSnippetJsTrusted,
  isSnippetType,
  newSnippetGroupId,
  newSnippetId,
  normalizeSnippetGroups,
  normalizeSnippetName,
  normalizeSnippets,
  parseSnippetsBundle,
  serializeSnippetsBundle,
  snippetCollapsedKey,
  snippetIssues,
  snippetJsFingerprint,
  type Snippet,
  type SnippetBackup,
  type SnippetGroup,
  type SnippetIssue,
  type SnippetSortMode,
} from '../../core/snippets/snippet.ts'
import type {
  SnippetApi,
  SnippetGroupOutcome,
  SnippetImportMode,
  SnippetImportOptions,
  SnippetImportOutcome,
  SnippetMutationOutcome,
  SnippetRuntimeError,
  SnippetSnapshot,
  SnippetView,
} from '../../core/snippets/api.ts'
import { themeCssIssues } from '../../core/theme/css.ts'
import { themeJsIssues } from '../../core/theme/js.ts'
import {
  createThemeSandbox,
  jsPatchStyleText,
  type ThemeSandboxContext,
  type ThemeSandboxController,
  type ThemeSandboxError,
  type ThemeSandboxPatch,
  type ThemeSandboxStatus,
  type ThemeWorkerLike,
} from '../../core/theme/sandbox.ts'
import type { Prefs } from '../../core/storage/prefs.ts'
import { browserWorker } from './sandbox-worker.ts'

export interface SnippetsWiringDeps {
  prefs: () => Prefs
  scheduleDeviceSave: () => void
  locale?: () => string
  now?: () => number
  createWorker?: (source: string) => ThemeWorkerLike
  writeStyle?: (id: string, css: string) => void
  timeoutMs?: number
}

export interface SnippetsController {
  api: SnippetApi
  apply(): void
  dispose(): void
}

const CSS_STYLE_PREFIX = 'qua-snippet-css-'
const JS_STYLE_PREFIX = 'qua-snippet-js-'
const PREVIEW_STYLE_ID = 'qua-snippet-preview'

const cssStyleId = (id: string): string => `${CSS_STYLE_PREFIX}${id}`
const jsStyleId = (id: string): string => `${JS_STYLE_PREFIX}${id}`

function browserWriteStyle(id: string, css: string): void {
  if (typeof document === 'undefined') return
  const root = document.head ?? document.documentElement
  if (!root) return
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (css === '') {
    if (el) el.remove()
    return
  }
  if (!el) {
    el = document.createElement('style')
    el.id = id
    el.setAttribute('data-qua-snippet-style', '1')
    root.append(el)
  }
  if (el.textContent !== css) el.textContent = css
}

interface JsEntry {
  fp: string
  controller: ThemeSandboxController
  status: 'starting' | 'ready' | 'error'
  error?: SnippetRuntimeError
  lastContext: ThemeSandboxContext
}

export function setupSnippets(deps: SnippetsWiringDeps): SnippetsController {
  const now = deps.now ?? (() => Date.now())
  const locale = deps.locale ?? (() => '')
  const writeStyle = deps.writeStyle ?? browserWriteStyle
  const listeners = new Set<() => void>()
  const jsStates = new Map<string, JsEntry>()
  const cssApplied = new Set<string>()
  const jsApplied = new Set<string>()
  let previewText = ''
  let disposed = false

  const notify = (): void => {
    if (disposed) return
    for (const cb of [...listeners]) {
      try {
        cb()
      } catch {
        // 订阅者异常不能反向打断片段应用
      }
    }
  }

  const contextOf = (id: string): ThemeSandboxContext => {
    const prefs = deps.prefs()
    const prefersDark = darkQuery.matches
    const resolved = resolveTheme(prefs.theme, prefersDark)
    return {
      themeId: id,
      variant: resolved,
      mode: prefs.theme,
      systemDark: prefersDark,
      resolved,
      now: now(),
      locale: locale(),
    }
  }

  const save = (): void => {
    deps.scheduleDeviceSave()
  }

  const clearPreview = (): void => {
    if (previewText === '') return
    previewText = ''
    writeStyle(PREVIEW_STYLE_ID, '')
  }

  function apply(): void {
    if (disposed) return
    const prefs = deps.prefs()

    // ① CSS 片段：已启用类型下，逐条过安全校验后注入独立 style（textContent）。
    const wantCss = new Map<string, string>()
    if (prefs.snippetsTypeEnabled.css) {
      for (const s of prefs.snippets) {
        if (s.type !== 'css' || !s.enabled) continue
        if (themeCssIssues(s.content).length > 0) continue
        wantCss.set(cssStyleId(s.id), s.content)
      }
    }
    for (const id of [...cssApplied]) {
      if (!wantCss.has(id)) {
        writeStyle(id, '')
        cssApplied.delete(id)
      }
    }
    for (const [id, content] of wantCss) {
      writeStyle(id, content)
      cssApplied.add(id)
    }

    // ② JS 片段：只跑「类型启用 + 片段启用 + 校验通过 + 本机信任」的片段。
    const wantJs = new Map<string, { snippet: Snippet; fp: string }>()
    if (prefs.snippetsTypeEnabled.js) {
      for (const s of prefs.snippets) {
        if (s.type !== 'js' || !s.enabled) continue
        if (themeJsIssues(s.content).length > 0) continue
        if (!isSnippetJsTrusted(s, prefs.snippetJsTrust)) continue
        const fp = snippetJsFingerprint(s.content)
        if (fp === '') continue
        wantJs.set(s.id, { snippet: s, fp })
      }
    }
    for (const [id, entry] of [...jsStates]) {
      const target = wantJs.get(id)
      if (!target || target.fp !== entry.fp) {
        jsStates.delete(id)
        entry.controller.stop()
        writeStyle(jsStyleId(id), '')
        jsApplied.delete(jsStyleId(id))
      }
    }
    for (const [id, target] of wantJs) {
      const ctx = contextOf(id)
      const existing = jsStates.get(id)
      if (existing) {
        const prev = existing.lastContext
        existing.lastContext = ctx
        if (prev.mode !== ctx.mode || prev.systemDark !== ctx.systemDark || prev.variant !== ctx.variant) {
          existing.controller.event('apply', ctx)
        }
        continue
      }
      let entry: JsEntry
      const controller = createThemeSandbox({
        createWorker: deps.createWorker ?? browserWorker,
        setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown,
        clearTimeout: (handle) => clearTimeout(handle as number),
        ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
        onPatch: (patch: ThemeSandboxPatch) => {
          if (jsStates.get(id) !== entry) return
          const text = jsPatchStyleText(patch)
          if (text !== '') {
            writeStyle(jsStyleId(id), text)
            jsApplied.add(jsStyleId(id))
          } else {
            writeStyle(jsStyleId(id), '')
            jsApplied.delete(jsStyleId(id))
          }
        },
        onStatus: (status: ThemeSandboxStatus) => {
          if (jsStates.get(id) !== entry) return
          if (status === 'ready') {
            entry.status = 'ready'
            entry.error = undefined
            notify()
          } else if (status === 'starting') {
            entry.status = 'starting'
            notify()
          } else if (status === 'error') {
            entry.status = 'error'
            notify()
          }
        },
        onError: (err: ThemeSandboxError) => {
          if (jsStates.get(id) !== entry) return
          entry.status = 'error'
          entry.error = { code: err.code, ...(err.detail !== undefined ? { detail: err.detail } : {}) }
          writeStyle(jsStyleId(id), '')
          jsApplied.delete(jsStyleId(id))
          notify()
        },
      })
      entry = { fp: target.fp, controller, status: 'starting', lastContext: ctx }
      jsStates.set(id, entry)
      const ok = controller.start({ themeId: id, javaScript: target.snippet.content, context: ctx })
      if (!ok && controller.status() !== 'error') {
        entry.status = 'error'
        entry.error = { code: 'js-error' }
        notify()
      }
    }
    notify()
  }

  const snapshot = (): SnippetSnapshot => {
    const prefs = deps.prefs()
    const snippets: SnippetView[] = prefs.snippets.map((s) => {
      const issues = snippetIssues({ type: s.type, name: s.name, content: s.content })
      const trusted = s.type === 'js' && isSnippetJsTrusted(s, prefs.snippetJsTrust)
      let jsStatus: SnippetView['jsStatus'] = 'off'
      let jsError: SnippetRuntimeError | undefined
      if (s.type === 'js') {
        const entry = jsStates.get(s.id)
        if (entry && entry.fp === snippetJsFingerprint(s.content)) {
          jsStatus = entry.status
          if (entry.error) jsError = entry.error
        } else if (!trusted) {
          jsStatus = 'untrusted'
        } else if (issues.length > 0) {
          jsStatus = 'error'
          jsError = { code: issues[0]!.code }
        }
      }
      return {
        id: s.id,
        name: s.name,
        type: s.type,
        content: s.content,
        enabled: s.enabled,
        issues,
        jsTrusted: trusted,
        jsStatus,
        ...(jsError !== undefined ? { jsError } : {}),
      }
    })
    return {
      snippets,
      typeEnabled: { ...prefs.snippetsTypeEnabled },
      groups: prefs.snippetGroups.map((g) => ({ ...g, snippetIds: g.snippetIds.slice() })),
      sort: prefs.snippetSort,
      collapsed: { ...prefs.snippetCollapsed },
      backupCount: prefs.snippetBackups.length,
    }
  }

  const validate = (input: { type?: unknown; name?: unknown; content?: unknown }): SnippetIssue[] =>
    snippetIssues(input)

  const pruneCollapsed = (prefs: Prefs): void => {
    const valid = new Set(prefs.snippetGroups.map((g) => snippetCollapsedKey(g.type, g.id)))
    for (const key of Object.keys(prefs.snippetCollapsed)) {
      if (key.endsWith(':ungrouped')) continue
      if (!valid.has(key)) delete prefs.snippetCollapsed[key]
    }
  }

  const api: SnippetApi = {
    snapshot,

    create(input): SnippetMutationOutcome {
      const prefs = deps.prefs()
      if (!isSnippetType(input.type)) return { ok: false, issues: [{ code: 'snippet-type', detail: String(input.type) }] }
      const name = normalizeSnippetName(input.name ?? '')
      const content = input.content ?? ''
      const issues = validate({ type: input.type, name, content })
      if (issues.length > 0) return { ok: false, issues }
      if (prefs.snippets.length >= SNIPPET_COUNT_MAX) return { ok: false, issues: [{ code: 'snippet-count' }] }
      const snippet: Snippet = {
        id: newSnippetId(prefs.snippets.map((s) => s.id), now()),
        name,
        type: input.type,
        content,
        enabled: input.enabled !== false,
      }
      prefs.snippets.push(snippet)
      save()
      apply()
      return { ok: true, snippet }
    },

    update(id, patch): SnippetMutationOutcome {
      const prefs = deps.prefs()
      const index = prefs.snippets.findIndex((s) => s.id === id)
      if (index < 0) return { ok: false, issues: [{ code: 'snippet-id', detail: id }] }
      const old = prefs.snippets[index]!
      const next: Snippet = {
        ...old,
        ...(patch.name !== undefined ? { name: normalizeSnippetName(patch.name) } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      }
      const issues = validate({ type: next.type, name: next.name, content: next.content })
      if (issues.length > 0) return { ok: false, issues }
      if (old.type === 'js' && old.content !== next.content) delete prefs.snippetJsTrust[id]
      prefs.snippets[index] = next
      save()
      apply()
      return { ok: true, snippet: next }
    },

    duplicate(id): SnippetMutationOutcome {
      const prefs = deps.prefs()
      const index = prefs.snippets.findIndex((s) => s.id === id)
      if (index < 0) return { ok: false, issues: [{ code: 'snippet-id', detail: id }] }
      if (prefs.snippets.length >= SNIPPET_COUNT_MAX) return { ok: false, issues: [{ code: 'snippet-count' }] }
      const source = prefs.snippets[index]!
      const name = normalizeSnippetName(source.name === '' ? '' : `${source.name} (2)`)
      if (name.length > SNIPPET_NAME_MAX) {
        return { ok: false, issues: [{ code: 'snippet-name-too-long', detail: String(name.length) }] }
      }
      const copy: Snippet = {
        ...source,
        id: newSnippetId(prefs.snippets.map((s) => s.id), now()),
        name,
      }
      prefs.snippets.splice(index + 1, 0, copy)
      save()
      apply()
      return { ok: true, snippet: copy }
    },

    remove(id): boolean {
      const prefs = deps.prefs()
      const index = prefs.snippets.findIndex((s) => s.id === id)
      if (index < 0) return false
      prefs.snippets.splice(index, 1)
      delete prefs.snippetJsTrust[id]
      for (const g of prefs.snippetGroups) {
        const at = g.snippetIds.indexOf(id)
        if (at >= 0) g.snippetIds.splice(at, 1)
      }
      save()
      apply()
      return true
    },

    setEnabled(id, enabled): boolean {
      const prefs = deps.prefs()
      const snippet = prefs.snippets.find((s) => s.id === id)
      if (!snippet) return false
      if (snippet.enabled === enabled) return true
      snippet.enabled = enabled
      save()
      apply()
      return true
    },

    setTypeEnabled(type, enabled): boolean {
      if (!isSnippetType(type)) return false
      const prefs = deps.prefs()
      if (prefs.snippetsTypeEnabled[type] === enabled) return true
      prefs.snippetsTypeEnabled[type] = enabled
      save()
      apply()
      return true
    },

    setJsTrust(id, trusted): boolean {
      const prefs = deps.prefs()
      const snippet = prefs.snippets.find((s) => s.id === id)
      if (!snippet || snippet.type !== 'js') return false
      let changed = false
      if (trusted) {
        const fp = snippetJsFingerprint(snippet.content)
        if (fp !== '' && prefs.snippetJsTrust[id] !== fp) {
          prefs.snippetJsTrust[id] = fp
          changed = true
        }
      } else if (id in prefs.snippetJsTrust) {
        delete prefs.snippetJsTrust[id]
        changed = true
      }
      if (changed) {
        save()
        apply()
      }
      return true
    },

    createGroup(type, name = ''): SnippetGroupOutcome {
      if (!isSnippetType(type)) return { ok: false, issues: [{ code: 'snippet-type', detail: String(type) }] }
      const normalized = normalizeSnippetName(name)
      if (normalized.length > SNIPPET_GROUP_NAME_MAX) {
        return { ok: false, issues: [{ code: 'snippet-name-too-long', detail: String(normalized.length) }] }
      }
      const prefs = deps.prefs()
      if (prefs.snippetGroups.length >= SNIPPET_GROUP_MAX) {
        return { ok: false, issues: [{ code: 'snippet-count', detail: String(prefs.snippetGroups.length) }] }
      }
      const group: SnippetGroup = {
        id: newSnippetGroupId(prefs.snippetGroups.map((g) => g.id), now()),
        type,
        name: normalized,
        snippetIds: [],
      }
      prefs.snippetGroups.push(group)
      save()
      notify()
      return { ok: true, group }
    },

    renameGroup(id, name): SnippetGroupOutcome {
      const prefs = deps.prefs()
      const group = prefs.snippetGroups.find((g) => g.id === id)
      if (!group) return { ok: false, issues: [{ code: 'snippet-id', detail: id }] }
      const normalized = normalizeSnippetName(name)
      if (normalized.length > SNIPPET_GROUP_NAME_MAX) {
        return { ok: false, issues: [{ code: 'snippet-name-too-long', detail: String(normalized.length) }] }
      }
      if (group.name === normalized) return { ok: true, group }
      group.name = normalized
      save()
      notify()
      return { ok: true, group }
    },

    removeGroup(id): boolean {
      const prefs = deps.prefs()
      const index = prefs.snippetGroups.findIndex((g) => g.id === id)
      if (index < 0) return false
      const [removed] = prefs.snippetGroups.splice(index, 1)
      if (removed) delete prefs.snippetCollapsed[snippetCollapsedKey(removed.type, removed.id)]
      save()
      notify()
      return true
    },

    setGroupCollapsed(type, groupId, collapsed): boolean {
      if (!isSnippetType(type)) return false
      const prefs = deps.prefs()
      if (groupId !== null) {
        const group = prefs.snippetGroups.find((g) => g.id === groupId)
        if (!group || group.type !== type) return false
      }
      const key = snippetCollapsedKey(type, groupId)
      if (collapsed) {
        if (prefs.snippetCollapsed[key] === true) return true
        prefs.snippetCollapsed[key] = true
      } else {
        if (!(key in prefs.snippetCollapsed)) return true
        delete prefs.snippetCollapsed[key]
      }
      save()
      notify()
      return true
    },

    moveSnippet(id, groupId, index): boolean {
      const prefs = deps.prefs()
      const oldIndex = prefs.snippets.findIndex((s) => s.id === id)
      if (oldIndex < 0) return false
      const moved = prefs.snippets[oldIndex]!
      let target: SnippetGroup | null = null
      if (groupId !== null) {
        target = prefs.snippetGroups.find((g) => g.id === groupId) ?? null
        if (!target || target.type !== moved.type) return false
      }
      for (const g of prefs.snippetGroups) {
        const at = g.snippetIds.indexOf(id)
        if (at >= 0) g.snippetIds.splice(at, 1)
      }
      if (target) {
        const at = Math.max(0, Math.min(Math.trunc(index), target.snippetIds.length))
        target.snippetIds.splice(at, 0, id)
      } else {
        prefs.snippets.splice(oldIndex, 1)
        const inGroup = new Set(prefs.snippetGroups.flatMap((g) => g.snippetIds))
        const siblings = prefs.snippets.filter((s) => s.type === moved.type && !inGroup.has(s.id))
        const at = Math.max(0, Math.min(Math.trunc(index), siblings.length))
        if (at < siblings.length) {
          const pos = prefs.snippets.findIndex((s) => s.id === siblings[at]!.id)
          prefs.snippets.splice(pos < 0 ? prefs.snippets.length : pos, 0, moved)
        } else if (siblings.length > 0) {
          const pos = prefs.snippets.findIndex((s) => s.id === siblings[siblings.length - 1]!.id)
          prefs.snippets.splice(pos < 0 ? prefs.snippets.length : pos + 1, 0, moved)
        } else {
          prefs.snippets.push(moved)
        }
      }
      save()
      notify()
      return true
    },

    moveGroup(id, index): boolean {
      const prefs = deps.prefs()
      const oldIndex = prefs.snippetGroups.findIndex((g) => g.id === id)
      if (oldIndex < 0) return false
      const at = Math.max(0, Math.min(Math.trunc(index), prefs.snippetGroups.length - 1))
      if (at === oldIndex) return true
      const [group] = prefs.snippetGroups.splice(oldIndex, 1)
      prefs.snippetGroups.splice(at, 0, group!)
      save()
      notify()
      return true
    },

    setSort(mode): boolean {
      if (!SNIPPET_SORT_MODES.includes(mode as SnippetSortMode)) return false
      const prefs = deps.prefs()
      if (prefs.snippetSort === mode) return true
      prefs.snippetSort = mode
      save()
      notify()
      return true
    },

    importBundle(text: string, mode: SnippetImportMode = 'merge', opts: SnippetImportOptions = {}): SnippetImportOutcome {
      const parsed = parseSnippetsBundle(text)
      if (!parsed.ok) return { ok: false, issues: parsed.issues }
      const prefs = deps.prefs()
      let added = 0
      let updated = 0
      let backup = false
      if (mode === 'overwrite') {
        if (prefs.snippets.length > 0 || prefs.snippetGroups.length > 0) {
          const snap: SnippetBackup = {
            at: now(),
            snippets: prefs.snippets.map((s) => ({ ...s })),
            groups: prefs.snippetGroups.map((g) => ({ ...g, snippetIds: g.snippetIds.slice() })),
          }
          prefs.snippetBackups = [snap, ...prefs.snippetBackups].slice(0, SNIPPET_BACKUP_MAX)
          backup = true
        }
        const oldIds = new Set(prefs.snippets.map((s) => s.id))
        const importedIds: string[] = []
        for (const incoming of parsed.snippets) {
          if (oldIds.has(incoming.id)) updated++
          else added++
          importedIds.push(incoming.id)
        }
        prefs.snippets = normalizeSnippets(parsed.snippets.map((s) => ({ ...s })))
        prefs.snippetGroups = normalizeSnippetGroups(prefs.snippetGroups, prefs.snippets)
        pruneCollapsed(prefs)
        for (const id of Object.keys(prefs.snippetJsTrust)) {
          if (!prefs.snippets.some((s) => s.id === id)) delete prefs.snippetJsTrust[id]
        }
        if (opts.revokeTrust) for (const id of importedIds) delete prefs.snippetJsTrust[id]
        save()
        apply()
        return { ok: true, added, updated, ...(backup ? { backup: true } : {}) }
      }
      const existingIds = new Set(prefs.snippets.map((s) => s.id))
      const importedIds: string[] = []
      const next = prefs.snippets.slice()
      for (const incoming of parsed.snippets) {
        const byId = next.findIndex((s) => s.id === incoming.id)
        if (mode === 'merge' && byId >= 0) {
          const old = next[byId]!
          if (old.content !== incoming.content || old.type !== incoming.type) delete prefs.snippetJsTrust[incoming.id]
          next[byId] = { ...incoming, id: old.id }
          importedIds.push(old.id)
          updated++
          continue
        }
        if (next.length >= SNIPPET_COUNT_MAX) {
          return { ok: false, issues: [{ code: 'snippet-count', detail: String(next.length + 1) }] }
        }
        if (existingIds.has(incoming.id) || next.some((s) => s.id === incoming.id)) {
          const id = newSnippetId(next.map((s) => s.id), now())
          existingIds.add(id)
          importedIds.push(id)
          next.push({ ...incoming, id })
        } else {
          existingIds.add(incoming.id)
          importedIds.push(incoming.id)
          next.push(incoming)
        }
        added++
      }
      prefs.snippets = normalizeSnippets(next)
      if (opts.revokeTrust) for (const id of importedIds) delete prefs.snippetJsTrust[id]
      save()
      apply()
      return { ok: true, added, updated }
    },

    exportBundle(): string {
      return serializeSnippetsBundle(deps.prefs().snippets)
    },

    listBackups(): { at: number; count: number }[] {
      return deps.prefs().snippetBackups.map((b) => ({ at: b.at, count: b.snippets.length }))
    },

    restoreBackup(index): boolean {
      const prefs = deps.prefs()
      if (!Number.isInteger(index) || index < 0 || index >= prefs.snippetBackups.length) return false
      const backup = prefs.snippetBackups[index]!
      prefs.snippets = normalizeSnippets(backup.snippets.map((s) => ({ ...s })))
      prefs.snippetGroups = normalizeSnippetGroups(backup.groups, prefs.snippets)
      pruneCollapsed(prefs)
      prefs.snippetJsTrust = {}
      save()
      apply()
      return true
    },

    previewCss(css: string | null): void {
      if (css === null || css.trim() === '') {
        clearPreview()
        return
      }
      if (themeCssIssues(css).length > 0) {
        clearPreview()
        return
      }
      previewText = css
      writeStyle(PREVIEW_STYLE_ID, css)
    },

    refresh(): void {
      apply()
      notify()
    },

    subscribe(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
  }

  apply()

  return {
    api,
    apply,
    dispose() {
      disposed = true
      for (const [, entry] of jsStates) entry.controller.stop()
      jsStates.clear()
      for (const id of cssApplied) writeStyle(id, '')
      cssApplied.clear()
      for (const id of jsApplied) writeStyle(id, '')
      jsApplied.clear()
      clearPreview()
      listeners.clear()
    },
  }
}

