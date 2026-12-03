/**
 * **同步配置面板**：这个库往哪条连接器同步、钥匙长什么样。
 *
 * 只装**配置**——选连接器、生成/解锁/导出钥匙。它不装「上次同步」与「立即同步」：
 * 那是运行状态与动作，归常驻的顶栏指示器和它的浮层。
 *
 * 面板不拥有状态：读 `deps.facts()`，写动作全部经装配层给的回调。
 * 恢复码是面板自己的一次性展示状态（不落盘、收起即清）。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import {
  declOf,
  resolveMessageKey,
  type ConnectorRecord,
  type ConnectorState,
} from '../../core/connectors/connectors.ts'
import { brokenReasonOf, syncPhaseOf, type SyncFacts } from '../../core/sync/sync-phase.ts'

/** 配置面板要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface SyncConfigDeps {
  /**
   * **重新问一次真实状态**（钥匙解开了没）。状态是异步的（问主进程），
   * 挂载后要再画一次；让调用方记得调就会漏——漏了的表现是「明明有钥匙，面却说没有」。
   */
  refresh: () => Promise<void>
  /** 现在的状态（活引用；动作之后面板自己重画） */
  facts: () => SyncFacts
  /** 这台机器上的连接器（用来画下拉与「去加一条」） */
  connectors: () => ConnectorState
  /** 选一条连接器（写库态）；`null` ＝ 取消选择 */
  selectConnector: (id: string | null) => void
  /** 没有连接器时去哪添加：设置面跳到「连接」页 */
  gotoConnectors?: () => void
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
   * 返回一句给用户的话（成功/失败都由装配层组织文案）。
   */
  join?: (raw: string) => Promise<{ ok: true; message: string } | { ok: false; message: string }>
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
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

  constructor(deps: SyncConfigDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'sync-config'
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
    this.root.replaceChildren(this.sectionConnector(facts, phase), this.sectionKey(facts, phase))
  }

  dispose(): void {
    this.disposed = true
    this.shown = null
    this.root.replaceChildren()
  }

  /* ---------------------------------------------------------- 连接器 */

  private sectionConnector(facts: SyncFacts, phase: ReturnType<typeof syncPhaseOf>): HTMLElement {
    const sec = this.section('ui.sync.connector')
    sec.dataset.sync = 'connector'

    if (facts.connectorCount === 0) {
      // 没有连接器时不给下拉：给一句「去哪加」
      const empty = document.createElement('p')
      empty.className = 'sync-hint'
      empty.textContent = t('ui.sync.hint.noConnector')
      // 添加入口不在这一页（连接页才有），给一条明确的路
      sec.append(empty)
      if (this.deps.gotoConnectors) {
        const go = document.createElement('button')
        go.type = 'button'
        go.className = 'ui-btn'
        go.dataset.syncGoto = 'connections'
        go.textContent = t('ui.sync.connectorGoto')
        go.addEventListener('click', () => this.deps.gotoConnectors!())
        sec.append(go)
      }
      return sec
    }

    const row = document.createElement('div')
    row.className = 'sync-row'
    const label = document.createElement('label')
    label.className = 'sync-label'
    label.textContent = t('ui.sync.connectorPick')
    const select = document.createElement('select')
    select.className = 'ui-field sync-select'
    select.dataset.sync = 'connector-select'
    const none = document.createElement('option')
    none.value = ''
    none.textContent = t('ui.sync.connectorNone')
    select.append(none)
    for (const rec of this.deps.connectors().records) {
      const opt = document.createElement('option')
      opt.value = rec.id
      opt.textContent = this.connectorLabel(rec)
      select.append(opt)
    }
    select.value = facts.selected?.connectorId ?? ''
    select.addEventListener('change', () => {
      this.deps.selectConnector(select.value === '' ? null : select.value)
      this.render()
    })
    row.append(label, select)
    sec.append(row)

    // 选中的那条不可用：说清是哪一种坏（三种对用户是三件事）
    const reason = brokenReasonOf(facts.resolved)
    if (reason !== null) {
      const why = document.createElement('p')
      why.className = 'sync-hint sync-hint--warn'
      const resolved = facts.resolved
      if (resolved && !resolved.ok) {
        const m = resolveMessageKey(resolved)
        why.textContent = t(m.key, m.args)
      } else {
        why.textContent = t('ui.sync.hint.connectorBroken')
      }
      sec.append(why)
    } else if (phase.phase === 'no-connector-pick') {
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.sync.hint.pickConnector')
      sec.append(hint)
    }
    return sec
  }

  /** 下拉里那一行：`名字 · 类型`（同名不同桶时靠类型区分） */
  private connectorLabel(rec: ConnectorRecord): string {
    const decl = declOf(rec.kind)
    const kind = decl ? t(decl.label) : rec.kind
    return rec.name.trim() === '' ? kind : `${rec.name} · ${kind}`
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
      const hint = document.createElement('p')
      hint.className = 'sync-hint'
      hint.textContent = t('ui.sync.hint.noKey')
      const create = document.createElement('button')
      create.type = 'button'
      create.className = 'ui-btn sync-primary'
      create.dataset.syncKey = 'create'
      create.textContent = t('ui.sync.keyCreate')
      create.addEventListener('click', () => {
        void this.doCreate()
      })
      const note = document.createElement('p')
      note.className = 'sync-hint'
      note.textContent = t('ui.sync.keyCreateHint')
      sec.append(hint, create, note)

      // 新机器：不生成新钥，而是把已有库的密钥带进来
      if (this.deps.join) {
        const row = document.createElement('div')
        row.className = 'sync-actions-row'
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
        sec.append(row)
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
      void this.deps.join!(raw).then((r) => {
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
    wrap.append(hint, input, btn)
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
