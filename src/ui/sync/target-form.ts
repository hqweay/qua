/**
 * **「存到哪里」这一节**：先选一种，再只露出那一种要填的。
 *
 * 点别的页签只是看看，不会换：换存储等于整库重传一遍。真正换过去的动作只有两个——
 * 选好文件夹，或者点「用这里同步」。已经在用的那一种，改了就存。
 */
import { t } from '../../core/infra/msg.ts'
import {
  SYNC_TARGETS,
  targetDecl,
  type TargetField,
  type TargetIssue,
  type TargetKind,
  type TargetValues,
} from '../../core/sync/target.ts'
import { pickOne } from '../chrome/pick-one.ts'

/** 同步页要读的一份：在用哪种、自动同步开没开、每种填过什么、哪几种有密钥 */
export interface SyncTargetView {
  kind: TargetKind | null
  auto: boolean
  values: Record<string, TargetValues>
  secrets: TargetKind[]
}

export interface TargetFormDeps {
  target: () => SyncTargetView | null
  /** 保存一种存储并改用它；失败带字段问题（就地标红） */
  saveTarget: (kind: TargetKind, values: TargetValues) => Promise<{ ok: true } | { ok: false; issues?: TargetIssue[]; error?: string }>
  /** 选一个文件夹；没选 ⇒ `null` */
  pickFolder: () => Promise<string | null>
  /** 试一下在用的那种；`hasLibrary` ＝ 那里已经有一个库 */
  testConnector: () => Promise<{ ok: true; hasLibrary: boolean } | { ok: false; reason: string }>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

export type TargetCheck = { ok: true; hasLibrary: boolean } | { ok: false; reason: string } | 'running' | null

export class TargetForm {
  private readonly deps: TargetFormDeps
  private readonly onChange: () => void
  /** 正在看哪一种（缺省 ＝ 在用的那种） */
  private viewing: TargetKind | null = null
  private pendingSave: (() => Promise<boolean>) | null = null
  private check: TargetCheck = null

  constructor(deps: TargetFormDeps, onChange: () => void) {
    this.deps = deps
    this.onChange = onChange
  }

  /** 在用的存储试过没有、结果如何（钥匙那一节要按它决定先给「生成」还是「加入」） */
  result(): TargetCheck {
    return this.check
  }

  async test(): Promise<void> {
    if (this.check === 'running') return
    this.check = 'running'
    this.onChange()
    this.check = await this.deps.testConnector()
    this.onChange()
  }

  /** 离开设置页时最后填的那格不会失焦：兜底存一次 */
  dispose(): void {
    void this.pendingSave?.()
    this.pendingSave = null
  }

  render(): HTMLElement[] {
    const view = this.deps.target()
    const active = view?.kind ?? null
    const kind = this.viewing ?? active ?? SYNC_TARGETS[0]!.kind
    const decl = targetDecl(kind)
    this.pendingSave = null

    const tabs = document.createElement('div')
    tabs.className = 'sync-target-tabs'
    tabs.setAttribute('role', 'radiogroup')
    tabs.setAttribute('aria-label', t('ui.sync.where'))
    for (const d of SYNC_TARGETS) {
      const tab = document.createElement('button')
      tab.type = 'button'
      tab.className = 'sync-target-tab'
      tab.dataset.syncTarget = d.kind
      tab.dataset.on = d.kind === kind ? '1' : '0'
      tab.setAttribute('role', 'radio')
      tab.setAttribute('aria-checked', String(d.kind === kind))
      tab.textContent = active === d.kind ? t('ui.sync.targetInUse', { name: t(d.label) }) : t(d.label)
      tab.addEventListener('click', () => {
        this.viewing = d.kind
        this.onChange()
      })
      tabs.append(tab)
    }

    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t(decl.hint)

    const out: HTMLElement[] = [tabs, hint, kind === 'folder' ? this.folderRow(view, active) : this.fields(kind, view, active)]
    if (active === kind) out.push(this.checkLine())
    return out
  }

  /** 选好文件夹就是用它，没有第二步 */
  private folderRow(view: SyncTargetView | null, active: TargetKind | null): HTMLElement {
    const path = view?.values.folder?.path ?? ''
    const row = document.createElement('div')
    row.className = 'sync-actions-row'
    if (path !== '') {
      const where = document.createElement('code')
      where.className = 'sync-folder-path'
      where.dataset.sync = 'folder-path'
      where.textContent = path
      row.append(where)
    }
    const use = async (next: string): Promise<void> => {
      if (await this.save('folder', { path: next })) await this.test()
    }
    const pick = button(path === '' ? 'ui.sync.folderPick' : 'ui.sync.folderChange', path === '')
    pick.dataset.sync = 'folder-pick'
    pick.addEventListener('click', () => void this.deps.pickFolder().then((next) => (next === null ? undefined : use(next))))
    row.append(pick)
    if (path !== '' && active !== 'folder') {
      const again = button('ui.sync.targetUse', true)
      again.dataset.sync = 'target-use'
      again.addEventListener('click', () => void use(path))
      row.append(again)
    }
    return row
  }

  private fields(kind: TargetKind, view: SyncTargetView | null, active: TargetKind | null): HTMLElement {
    const values = view?.values[kind] ?? {}
    const hasSecret = view?.secrets.includes(kind) === true
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>()
    const rows = new Map<string, HTMLElement>()
    const form = document.createElement('div')
    form.className = 'sync-target-form'
    const more = document.createElement('details')
    more.className = 'sync-more'
    const summary = document.createElement('summary')
    summary.textContent = t('ui.sync.more')
    more.append(summary)
    for (const f of targetDecl(kind).fields) {
      const { row, input } = fieldRow(f, values[f.key] ?? '', hasSecret)
      inputs.set(f.key, input)
      rows.set(f.key, row)
      ;(f.advanced ? more : form).append(row)
    }
    if (more.childElementCount > 1) form.append(more)

    const issues = document.createElement('p')
    issues.className = 'sync-hint sync-hint--warn'
    issues.hidden = true
    const note = document.createElement('p')
    note.className = 'sync-hint'
    note.textContent = t('ui.sync.secretNote')
    form.append(issues, note)

    let saving: Promise<boolean> | null = null
    const persist = (): Promise<boolean> => {
      // 失焦与点按钮会撞在一起：复用同一轮
      saving ??= (async () => {
        for (const row of rows.values()) row.classList.remove('sync-row--bad')
        issues.hidden = true
        const next: TargetValues = {}
        for (const [key, input] of inputs) next[key] = input.value
        const bad = await this.save(kind, next, true)
        if (bad === true) return true
        if (bad !== false) {
          for (const issue of bad) if (issue.field !== null) rows.get(issue.field)?.classList.add('sync-row--bad')
          issues.hidden = false
          issues.textContent = [...new Set(bad.map((i) => t(i.message)))].join(' ')
        }
        return false
      })().finally(() => {
        saving = null
      })
      return saving
    }

    const actions = document.createElement('div')
    actions.className = 'sync-actions-row'
    if (active === kind) {
      this.pendingSave = persist
      for (const input of inputs.values()) {
        const before = input.value
        input.addEventListener('blur', () => {
          if (input.value !== before) void persist()
        })
      }
      const test = button('ui.sync.test', false)
      test.dataset.sync = 'target-test'
      test.disabled = this.check === 'running'
      test.addEventListener('click', () => void persist().then((ok) => (ok ? this.test() : undefined)))
      actions.append(test)
    } else {
      const use = button('ui.sync.targetUse', true)
      use.dataset.sync = 'target-use'
      use.addEventListener('click', () => {
        use.disabled = true
        void persist().then((ok) => {
          use.disabled = false
          if (ok) void this.test()
        })
      })
      actions.append(use)
    }
    form.append(actions)
    return form
  }

  private async save(kind: TargetKind, values: TargetValues): Promise<boolean>
  private async save(kind: TargetKind, values: TargetValues, withIssues: true): Promise<boolean | TargetIssue[]>
  private async save(kind: TargetKind, values: TargetValues, withIssues = false): Promise<boolean | TargetIssue[]> {
    const switched = this.deps.target()?.kind !== kind
    const r = await this.deps.saveTarget(kind, values)
    if (r.ok) {
      this.viewing = null
      if (switched) this.check = null
      return true
    }
    if (withIssues && r.issues && r.issues.length > 0) return r.issues
    this.deps.toast?.(r.error ?? t('ui.sync.err.save'), 'warn')
    return false
  }

  /** 试连的结果就写在表单下面，不用提示条：它要留到用户改对为止 */
  private checkLine(): HTMLElement {
    const line = document.createElement('p')
    line.dataset.sync = 'target-check'
    const c = this.check
    line.className = `sync-hint${c === null || c === 'running' ? '' : c.ok ? ' sync-hint--ok' : ' sync-hint--warn'}`
    line.hidden = c === null
    if (c === 'running') line.textContent = t('ui.sync.testing')
    else if (c?.ok) line.textContent = t('ui.sync.testOk')
    else if (c) line.textContent = t('ui.sync.testFail', { reason: c.reason })
    return line
  }
}

function button(label: Parameters<typeof t>[0], primary: boolean): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = primary ? 'ui-btn sync-primary' : 'ui-btn'
  b.textContent = t(label)
  return b
}

function fieldRow(f: TargetField, value: string, hasSecret: boolean): { row: HTMLElement; input: HTMLInputElement | HTMLSelectElement } {
  const row = document.createElement('div')
  row.className = 'sync-row'
  const label = document.createElement('label')
  label.className = 'settings-label'
  label.textContent = t(f.label)
  let input: HTMLInputElement | HTMLSelectElement
  if (f.type === 'select' && f.options) {
    input = pickOne({
      className: 'ui-field',
      options: f.options.map((o) => ({ value: o.value, label: t(o.label) })),
      value: value || f.default || '',
    })
  } else {
    const inp = document.createElement('input')
    inp.className = 'ui-field'
    inp.type = f.secret ? 'password' : 'text'
    inp.spellcheck = false
    // 密钥从不回显：输入框永远是空的，留空 ＝ 不改
    inp.value = f.secret ? '' : value
    inp.placeholder = f.secret && hasSecret ? '••••••••' : (f.placeholder ?? '')
    input = inp
  }
  input.dataset.syncField = f.key
  row.append(label, input)
  if (f.hint) {
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t(f.hint)
    row.append(hint)
  }
  return { row, input }
}
