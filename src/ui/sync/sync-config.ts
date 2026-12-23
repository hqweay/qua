/**
 * **同步配置面板**：存到哪里、钥匙长什么样、要不要自动。
 *
 * 只装**配置**。「上次同步」与「立即同步」是运行状态与动作，归常驻的顶栏指示器和它的浮层。
 *
 * 面板不拥有状态：读 `deps.facts()`／`deps.target()`，写动作全部经装配层给的回调。
 * 恢复码是面板自己的一次性展示状态（不落盘、收起即清）。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { syncPhaseOf, type SyncFacts } from '../../core/sync/sync-phase.ts'
import type { SnapshotInfo } from '../../core/sync/engine.ts'
import { settingRow } from '../settings/setting-row.ts'
import { TargetForm, type TargetFormDeps } from './target-form.ts'

export type { SyncTargetView } from './target-form.ts'

/** 配置面板要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface SyncConfigDeps extends TargetFormDeps {
  /**
   * **重新问一次真实状态**（钥匙解开了没）。状态是异步的（问主进程），
   * 挂载后要再画一次；让调用方记得调就会漏——漏了的表现是「明明有钥匙，面却说没有」。
   */
  refresh: () => Promise<void>
  /** 现在的状态（活引用；动作之后面板自己重画） */
  facts: () => SyncFacts
  /** 自动同步的开关 */
  setAuto: (on: boolean) => Promise<void>
  /** 生成密钥；返回恢复码（**只此一次**） */
  createKey: () => Promise<string>
  /** 解锁（恢复码或导出的密钥） */
  unlock: (code: string) => Promise<{ ok: true } | { ok: false; reason: 'bad-code' | 'wrong-code' | 'wrong-library' }>
  /** 取当前钥匙的导出材料（文本，给用户复制或查看恢复码）；`null` ＝ 还没解锁 / 取不到 */
  exportKey: () => Promise<string | null>
  /** 系统钥匙串可用性（退化时要在界面上说） */
  keychainSecure: () => boolean
  /** 同步能力在不在（web 无桥：给一句实话，不画一屏点不动的控件） */
  available?: () => boolean
  /**
   * **用已有密钥加入**（新机器）：探钥 → 备份并清本地 → 写 key state → bootstrap。
   * `name` 可选：填了就在加入成功后把当前库改名（远端没有库名字段，只能由加入那一刻给出）。
   * 返回一句给用户的话（成功/失败都由装配层组织文案）。
   */
  join?: (raw: string, name?: string) => Promise<{ ok: true; message: string } | { ok: false; message: string }>
  /** 远端快照（新 → 旧）；没有就不画快照节 */
  snapshots?: () => Promise<{ ok: true; snapshots: SnapshotInfo[] } | { ok: false; reason: string }>
  /** 立即拍一份快照（装配层先同步一轮，再让引擎写 manifest） */
  snapshotNow?: (label: string) => Promise<{ ok: true; cells: number; segments: number } | { ok: false; reason: string }>
  /** 从一份快照恢复 = fork 一个新库（当前库不动） */
  forkSnapshot?: (snapshotName: string) => Promise<{ ok: true; libraryId: string } | { ok: false; reason: string }>
  /** 删掉一份远端快照（只删 manifest；页由页 GC 收） */
  deleteSnapshot?: (snapshotName: string) => Promise<{ ok: true } | { ok: false; reason: string }>
  /** 库编排格的未决冲突（输家版本）；空/缺省 ⇒ 不画这一节 */
  stateConflicts?: () => readonly StateConflictView[]
  /** 解决一条库编排冲突：保留当前 / 采用另一版 */
  resolveStateConflict?: (id: string, action: 'keep' | 'take') => void
}

export interface StateConflictView {
  id: string
  field: string
  current: string
  other: string
}

/** 恢复码展示的临时状态（只在「刚生成」与「用户点查看」时存在；不落盘） */
interface ShownCode {
  code: string
  /** 刚生成 ⇒ 还没确认保存（按钮要强调） */
  fresh: boolean
}

export class SyncConfigPanel {
  readonly root: HTMLElement
  private readonly deps: SyncConfigDeps
  private shown: ShownCode | null = null
  private disposed = false
  /** 「用已有密钥加入」的表单展开着（只在 no-key 阶段有意义） */
  private joinOpen = false
  private readonly form: TargetForm
  /** 打开这一页时自动试过一次连接了 */
  private probed = false
  /** 快照列表的读面状态（`null` ＝ 还没读；读失败单独一格，不把两种状态混在一起） */
  private snapshotRows: SnapshotInfo[] | null = null
  private snapshotError: string | null = null
  private snapshotLoading = false
  /** 拍快照/恢复正在跑：按钮禁用，不重入 */
  private snapshotBusy = false

  constructor(deps: SyncConfigDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'sync-config'
    this.form = new TargetForm(deps, () => {
      if (!this.disposed) this.render()
    })
  }

  /** 挂进宿主；状态是异步的，调用方用 `refresh()` 再画一次 */
  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
  }

  async refresh(): Promise<void> {
    await this.deps.refresh()
    if (!this.disposed) this.render()
  }

  render(): void {
    // 没有同步桥（web 宿主）：说清这里配置不了，不给半屏点不动的控件
    if (this.deps.available && !this.deps.available()) {
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.sync.unavailable')
      this.root.replaceChildren(hint)
      return
    }
    const facts = this.deps.facts()
    const phase = syncPhaseOf(facts)
    const where = this.section('ui.sync.where')
    where.dataset.sync = 'target'
    where.append(...this.form.render())
    const parts = [where]
    // 还没选好存哪里就先不提加密：一步一步来
    if (phase.phase === 'no-key' || phase.phase === 'locked' || phase.phase === 'ready') parts.push(this.sectionKey(facts, phase))
    if (phase.phase === 'ready') parts.push(this.autoRow())
    const conflicts = this.deps.stateConflicts?.() ?? []
    if (conflicts.length > 0) parts.push(this.sectionStateConflicts(conflicts))
    // 快照只在一切就绪时出现：读 manifest 要锁已解开、存储可连
    // 刚生成密钥时先让人把恢复码存好，别的往后放
    if (phase.phase === 'ready' && this.deps.snapshots && this.shown?.fresh !== true) parts.push(this.sectionSnapshots())
    this.root.replaceChildren(...parts)
    // 还没有钥匙时要知道「那里有没有一个库」，才能决定先给「生成」还是「加入」
    if (phase.phase === 'no-key' && !this.probed && this.form.result() === null) {
      this.probed = true
      void this.form.test()
    }
  }

  /** 自动同步：默认开，关掉就只剩手动 */
  private autoRow(): HTMLElement {
    const on = this.deps.target()?.auto !== false
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'ui-switch'
    toggle.dataset.sync = 'auto'
    toggle.setAttribute('role', 'switch')
    toggle.setAttribute('aria-label', t('ui.sync.auto'))
    toggle.setAttribute('aria-checked', String(on))
    toggle.addEventListener('click', () => {
      void this.deps.setAuto(!on).then(() => {
        if (!this.disposed) this.render()
      })
    })
    return settingRow('ui.sync.auto', toggle, { desc: 'ui.sync.autoHint', modifier: 'settings-row--toggle' })
  }

  dispose(): void {
    this.disposed = true
    this.shown = null
    this.form.dispose()
    this.root.replaceChildren()
  }

  /* ---------------------------------------------------------- 钥匙 */

  private sectionKey(facts: SyncFacts, phase: ReturnType<typeof syncPhaseOf>): HTMLElement {
    const sec = this.section('ui.sync.key')
    sec.dataset.sync = 'key'

    // 钥匙串退化（Linux 无 keyring）：这件事必须说出来，不能让用户以为加密了
    if (!this.deps.keychainSecure()) {
      const warn = document.createElement('p')
      warn.className = 'sync-hint sync-hint--warn'
      warn.textContent = t('ui.sync.keychainDegraded')
      sec.append(warn)
    }

    if (phase.phase === 'no-key') {
      const check = this.form.result()
      /**
       * **先看那里有没有库，再给对应的那一步**：第一台电脑生成密钥，第二台填恢复码。
       * 让用户自己判断的话，第二台上点了「生成」就接不上了。
       */
      if (check !== null && check !== 'running' && check.ok && check.hasLibrary && this.deps.join) {
        const found = document.createElement('p')
        found.className = 'sync-hint'
        found.dataset.syncKey = 'found'
        found.textContent = t('ui.sync.joinFound')
        sec.append(found, this.joinForm())
        return sec
      }
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.sync.hint.noKey')
      const create = document.createElement('button')
      create.type = 'button'
      create.className = 'ui-btn sync-primary'
      create.dataset.syncKey = 'create'
      create.textContent = t('ui.sync.keyCreate')
      create.disabled = check === 'running'
      create.addEventListener('click', () => {
        void this.doCreate()
      })
      const row = document.createElement('div')
      row.className = 'sync-actions-row'
      row.append(create)
      sec.append(hint, row)
      if (this.deps.join) {
        const join = document.createElement('button')
        join.type = 'button'
        join.className = 'ui-btn'
        join.dataset.syncKey = 'join'
        join.textContent = t('ui.sync.join')
        join.addEventListener('click', () => {
          this.joinOpen = !this.joinOpen
          this.render()
        })
        row.append(join)
        if (this.joinOpen) sec.append(this.joinForm())
      }
      return sec
    }

    if (phase.phase === 'locked') {
      sec.append(this.unlockForm())
      return sec
    }

    // 已就绪（或前面步骤未完成，但钥匙本身是好的）
    if (facts.hasKeyState && facts.unlocked) {
      const ok = document.createElement('p')
      ok.className = 'sync-hint sync-hint--ok'
      ok.dataset.syncKey = 'ready'
      ok.textContent = t('ui.sync.keyUnlocked')
      const where = document.createElement('p')
      where.className = 'sync-hint'
      where.textContent = t('ui.sync.keyInKeychain')
      where.dataset.tip = t('ui.sync.keyInKeychainHint')
      sec.append(ok, where)

      // 恢复码：默认收起（它是一份明文，不该一直躺在屏幕上）
      if (this.shown) {
        sec.append(this.recoveryBlock(this.shown))
      } else {
        const row = document.createElement('div')
        row.className = 'sync-actions-row'
        const show = document.createElement('button')
        show.type = 'button'
        show.className = 'ui-btn'
        show.dataset.syncKey = 'show-recovery'
        show.textContent = t('ui.sync.keyShowRecovery')
        show.addEventListener('click', () => {
          void this.deps.exportKey().then((text) => {
            if (!text) return
            // 导出材料是 JSON（含 code）；这里只展示恢复码那一段
            const code = recoveryCodeOf(text)
            if (!code) return
            this.shown = { code, fresh: false }
            this.render()
          })
        })
        const exp = document.createElement('button')
        exp.type = 'button'
        exp.className = 'ui-btn'
        exp.dataset.syncKey = 'export'
        exp.textContent = t('ui.sync.keyExport')
        exp.addEventListener('click', () => {
          void this.deps.exportKey().then((text) => {
            if (!text) return
            void navigator.clipboard?.writeText(text)
            this.deps.toast?.(t('ui.sync.keyExport'), 'ok')
          })
        })
        row.append(show, exp)
        sec.append(row)
      }
      return sec
    }
    return sec
  }

  /** 刚生成 / 用户点查看时的恢复码块 */
  private recoveryBlock(shown: ShownCode): HTMLElement {
    const box = document.createElement('div')
    box.className = 'sync-recovery'
    box.dataset.syncRecovery = shown.fresh ? 'fresh' : 'shown'
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t('ui.sync.keyRecoveryHint')
    const code = document.createElement('code')
    code.className = 'sync-recovery-code'
    code.textContent = shown.code
    box.append(hint, code)

    const actions = document.createElement('div')
    actions.className = 'sync-actions-row'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'ui-btn'
    copy.dataset.syncRecovery = 'copy'
    copy.textContent = t('ui.sync.keyCopy')
    copy.addEventListener('click', () => {
      // 复制失败不当成功报：用户会以为抄好了，实际剪贴板里没有
      const p = navigator.clipboard?.writeText(shown.code)
      if (!p) {
        this.deps.toast?.(t('ui.sync.keyCopyFailed'), 'warn')
        return
      }
      void p.then(
        () => this.deps.toast?.(t('ui.sync.keyCopied'), 'ok'),
        () => this.deps.toast?.(t('ui.sync.keyCopyFailed'), 'warn'),
      )
    })
    actions.append(copy)

    if (shown.fresh) {
      const saved = document.createElement('button')
      saved.type = 'button'
      saved.className = 'ui-btn sync-primary'
      saved.dataset.syncRecovery = 'saved'
      saved.textContent = t('ui.sync.keyRecoverySaved')
      saved.addEventListener('click', () => {
        // 确认保存之后收起：明文不留在屏幕上
        this.shown = null
        this.render()
      })
      actions.append(saved)
    }
    box.append(actions)
    return box
  }

  /** 解锁表单（换机器 / 钥匙串被清） */
  private unlockForm(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'sync-unlock'
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t('ui.sync.keyUnlockHint')
    const input = document.createElement('textarea')
    input.className = 'ui-field sync-unlock-input'
    input.rows = 3
    input.placeholder = t('ui.sync.keyUnlockPlaceholder')
    input.dataset.sync = 'unlock-input'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn sync-primary'
    btn.dataset.syncKey = 'unlock'
    btn.textContent = t('ui.sync.keyUnlock')
    btn.addEventListener('click', () => {
      const code = input.value.trim()
      if (code === '') return
      btn.disabled = true
      void this.deps.unlock(code).then((r) => {
        btn.disabled = false
        if (r.ok) {
          input.value = ''
          this.render()
          return
        }
        // 三种失败分开说（对用户是三件事）
        const key: MsgId =
          r.reason === 'bad-code'
            ? 'ui.sync.keyBadCode'
            : r.reason === 'wrong-code'
              ? 'ui.sync.keyWrongCode'
              : 'ui.sync.keyWrongLibrary'
        this.deps.toast?.(t(key), 'warn')
      })
    })
    wrap.append(hint, input, btn)
    return wrap
  }

  /**
   * **用已有密钥加入**的表单：恢复码 / 导出密钥 → 确认覆盖本地 → 装配层去完成。
   *
   * 确认框必须在这里：加入会先备份、再清掉这个库的本地内容（换成云端内容），
   * 它不是一次「改一格」。装配层还会探钥——错钥在动本地之前就被拒。
   */
  private joinForm(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'sync-unlock'
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t('ui.sync.joinHint')
    const input = document.createElement('textarea')
    input.className = 'ui-field sync-unlock-input'
    input.rows = 3
    input.placeholder = t('ui.sync.keyUnlockPlaceholder')
    input.dataset.sync = 'join-input'
    const nameRow = document.createElement('label')
    nameRow.className = 'sync-row'
    const nameLabel = document.createElement('span')
    nameLabel.textContent = t('ui.sync.joinName')
    const nameInput = document.createElement('input')
    nameInput.type = 'text'
    nameInput.className = 'ui-field'
    nameInput.placeholder = t('ui.sync.joinNamePlaceholder')
    nameInput.dataset.sync = 'join-name'
    nameRow.append(nameLabel, nameInput)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn sync-primary'
    btn.dataset.syncKey = 'join-go'
    btn.textContent = t('ui.sync.joinAction')
    btn.addEventListener('click', () => {
      const raw = input.value.trim()
      if (raw === '') return
      if (!window.confirm(t('ui.sync.joinConfirm'))) return
      btn.disabled = true
      const name = nameInput.value.trim()
      void this.deps.join!(raw, name || undefined).then((r) => {
        btn.disabled = false
        this.deps.toast?.(r.message, r.ok ? 'ok' : 'warn')
        // 加入会换工作区、收起设置面：成功后面板多半已经不在了
        if (this.disposed) return
        if (r.ok) {
          this.joinOpen = false
          this.render()
        } else {
          input.focus()
        }
      })
    })
    wrap.append(hint, input, nameRow, btn)
    return wrap
  }

  /** 生成密钥 → 展示恢复码（只此一次） */
  private async doCreate(): Promise<void> {
    try {
      const code = await this.deps.createKey()
      this.shown = { code, fresh: true }
      this.render()
    } catch (err) {
      this.deps.toast?.(String(err), 'warn')
    }
  }

  private sectionStateConflicts(rows: readonly StateConflictView[]): HTMLElement {
    const sec = this.section('ui.sync.stateConflicts')
    sec.dataset.sync = 'state-conflicts'
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t('ui.sync.stateConflictHint')
    sec.append(hint)
    for (const row of rows) {
      const card = document.createElement('div')
      card.className = 'sync-row'
      card.dataset.stateConflict = row.id
      const field = document.createElement('div')
      field.className = 'settings-label'
      field.textContent = row.field
      field.title = row.field
      const values = document.createElement('p')
      values.className = 'sync-hint'
      values.textContent = t('ui.sync.stateConflictValues', { current: row.current, other: row.other })
      const actions = document.createElement('div')
      actions.className = 'sync-actions-row'
      for (const [action, label] of [['keep', 'ui.sync.stateConflictKeep'], ['take', 'ui.sync.stateConflictTake']] as const) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'ui-btn'
        btn.dataset.stateConflictAct = action
        btn.textContent = t(label)
        btn.addEventListener('click', () => {
          this.deps.resolveStateConflict?.(row.id, action)
          this.render()
        })
        actions.appendChild(btn)
      }
      card.append(field, values, actions)
      sec.append(card)
    }
    return sec
  }

  /* ---------------------------------------------------------- 快照 */

  /**
   * **快照节**：立即拍一份、列远端已有的、从某一份恢复成新库。
   *
   * 三件事的读面都很小（只读 manifest）：快照页是 1GB 级的，但**列表与恢复选择**
   * 不该拉页——恢复在 fork 出来的新库第一轮同步里做（`bootstrap({ name })`）。
   */
  private sectionSnapshots(): HTMLElement {
    const sec = this.section('ui.sync.snapshot')
    sec.dataset.sync = 'snapshots'
    const hint = document.createElement('p')
    hint.className = 'sync-hint'
    hint.textContent = t('ui.sync.snapshotHint')
    sec.append(hint)

    if (!this.snapshotLoading && this.snapshotRows === null && this.snapshotError === null) {
      void this.loadSnapshots()
    }

    // 立即快照：名字可选（自动基线没有名字）
    const takeRow = document.createElement('div')
    takeRow.className = 'sync-actions-row'
    const label = document.createElement('input')
    label.className = 'ui-field'
    label.type = 'text'
    label.dataset.syncSnapshot = 'label'
    label.placeholder = t('ui.sync.snapshotLabel')
    label.maxLength = 64
    const take = document.createElement('button')
    take.type = 'button'
    take.className = 'ui-btn sync-primary'
    take.dataset.syncSnapshot = 'take'
    take.textContent = t('ui.sync.snapshotTake')
    take.disabled = this.snapshotBusy
    take.addEventListener('click', () => {
      if (this.snapshotBusy) return
      this.snapshotBusy = true
      take.disabled = true
      label.disabled = true
      void this.deps.snapshotNow?.(label.value.trim()).then((r) => {
        this.snapshotBusy = false
        if (this.disposed) return
        if (!r) return
        if (r.ok) {
          this.deps.toast?.(t('ui.sync.snapshotTaken'), 'ok')
          // 列表重读（新快照排最前面）
          this.snapshotRows = null
          this.snapshotError = null
          this.render()
          return
        }
        take.disabled = false
        label.disabled = false
        this.deps.toast?.(t('ui.sync.snapshotTakeFailed', { reason: r.reason }), 'warn')
      })
    })
    takeRow.append(label, take)
    sec.append(takeRow)

    if (this.snapshotLoading) {
      const loading = document.createElement('p')
      loading.className = 'sync-hint'
      loading.textContent = t('ui.sync.snapshotLoading')
      sec.append(loading)
      return sec
    }
    if (this.snapshotError !== null) {
      const err = document.createElement('p')
      err.className = 'sync-hint sync-hint--warn'
      err.textContent = t('ui.sync.snapshotLoadFailed', { reason: this.snapshotError })
      sec.append(err)
      return sec
    }
    const rows = this.snapshotRows ?? []
    if (rows.length === 0) {
      const none = document.createElement('p')
      none.className = 'sync-hint'
      none.textContent = t('ui.sync.snapshotNone')
      sec.append(none)
      return sec
    }
    for (const row of rows) {
      sec.append(this.snapshotRow(row))
    }
    return sec
  }

  /** 一份快照一行：时刻 ＋ 名字（或「自动基线」）＋ 体量 ＋ 恢复按钮 */
  private snapshotRow(row: SnapshotInfo): HTMLElement {
    const line = document.createElement('div')
    line.className = 'sync-snapshot-row'
    line.dataset.syncSnapshot = 'row'
    const when = document.createElement('span')
    when.className = 'sync-hint'
    when.textContent = new Date(row.at).toLocaleString()
    const name = document.createElement('span')
    name.className = 'sync-snapshot-name'
    name.textContent = row.label ?? t('ui.sync.snapshotAuto')
    const restore = document.createElement('button')
    restore.type = 'button'
    restore.className = 'ui-btn'
    restore.dataset.syncSnapshot = 'restore'
    restore.textContent = t('ui.sync.snapshotRestore')
    restore.disabled = this.snapshotBusy
    restore.addEventListener('click', () => {
      if (this.snapshotBusy) return
      if (!window.confirm(t('ui.sync.snapshotRestoreConfirm', { when: when.textContent ?? '' }))) return
      this.snapshotBusy = true
      restore.disabled = true
      void this.deps.forkSnapshot?.(row.name).then((r) => {
        this.snapshotBusy = false
        if (this.disposed) return
        if (!r) return
        if (r.ok) {
          this.deps.toast?.(t('ui.sync.snapshotRestoreDone'), 'ok')
          return
        }
        restore.disabled = false
        /**
         * **旧壳的桥面缺这个方法**（`pnpm dev` 只在启动时编译 `electron/*.ts`）：
         * 不是恢复逻辑失败，给一句能行动的话——重启应用，不是改配置。
         */
        const reason = r.reason === 'no-bridge' ? t('ui.sync.snapshotRestoreNoBridge') : r.reason
        this.deps.toast?.(t('ui.sync.snapshotRestoreFailed', { reason }), 'warn')
      })
    })
    /**
     * **删掉这份快照**：manifest 没了，它就不再是基线（不覆盖日志包、不参与冷启动）。
     * 爆炸半径是「一份恢复点」，且页还在（只是不可达）——按删除确认的分档，
     * 这类要问一次：用户可能以为删的是当前库的某段历史。
     */
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'ui-btn'
    del.dataset.syncSnapshot = 'delete'
    del.textContent = t('ui.sync.snapshotDelete')
    del.disabled = this.snapshotBusy || !this.deps.deleteSnapshot
    del.addEventListener('click', () => {
      if (this.snapshotBusy || !this.deps.deleteSnapshot) return
      if (!window.confirm(t('ui.sync.snapshotDeleteConfirm', { when: when.textContent ?? '' }))) return
      this.snapshotBusy = true
      del.disabled = true
      void this.deps.deleteSnapshot(row.name).then((r) => {
        this.snapshotBusy = false
        if (this.disposed) return
        if (!r) return
        if (r.ok) {
          this.deps.toast?.(t('ui.sync.snapshotDeleted'), 'ok')
          this.snapshotRows = null
          this.snapshotError = null
          this.render()
          return
        }
        del.disabled = false
        this.deps.toast?.(t('ui.sync.snapshotDeleteFailed', { reason: r.reason }), 'warn')
      })
    })
    line.append(when, name, restore, del)
    return line
  }

  /** 读一次远端快照列表（成功后重画；失败保留原因，不吞成空列表） */
  private async loadSnapshots(): Promise<void> {
    if (this.snapshotLoading || !this.deps.snapshots) return
    this.snapshotLoading = true
    const r = await this.deps.snapshots()
    this.snapshotLoading = false
    if (this.disposed) return
    if (r.ok) {
      this.snapshotRows = r.snapshots
      this.snapshotError = null
    } else {
      this.snapshotError = r.reason
    }
    this.render()
  }

  /** 一个 section 骨架（标题 ＋ 身体） */
  private section(title: MsgId): HTMLElement {
    const sec = document.createElement('section')
    sec.className = 'sync-sec'
    const h = document.createElement('h2')
    h.className = 'sync-sec-title'
    h.textContent = t(title)
    sec.append(h)
    return sec
  }
}

/**
 * 从导出材料里取恢复码。
 *
 * 导出是 JSON（`{v, kid, code, key, createdAt}`）；「查看恢复码」只要 `code` 那一段。
 * 认不出 ⇒ `null`（不猜：展示一段错的东西比不展示更糟）。
 */
export function recoveryCodeOf(exported: string): string | null {
  try {
    const v = JSON.parse(exported) as { code?: unknown }
    return typeof v.code === 'string' && v.code !== '' ? v.code : null
  } catch {
    return null
  }
}
