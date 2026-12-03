/**
 * **同步面**（工具面）：这个库往哪同步、钥匙在哪、现在能不能同步。
 *
 * ## 两条口径
 *
 * 1. **面不拥有状态**：它读 `deps.facts()` 拿「现在处于哪一步」，所有写动作
 *    （选连接器、生成钥匙、解锁、同步）都走装配层给的回调。面自己不落盘、不碰存储。
 * 2. **按状态画，不按开关画**：没有「启用同步」这个布尔（见 `sync-phase.ts` 的推导）。
 *    每一步都是一句「下一步做什么」，不是一句「未配置」。
 *
 * ## 为什么三块一直显示
 *
 * 用户需要看到**整体**：他知道自己在第 2 步，也得知道后面还有几步。
 * 未到的块收起动作、显示原因，而不是整块消失——消失会让人以为「没有这一步」。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { declOf, resolveMessageKey, type ConnectorRecord, type ConnectorState } from '../../core/connectors/connectors.ts'
import { brokenReasonOf, syncPhaseOf, type SyncFacts, type SyncPhase } from '../../core/sync/sync-phase.ts'

/** 同步面要用的事实与动作（装配层给；面不认识存储与 IPC） */
export interface SyncFaceDeps {
  /**
   * **重新问一次真实状态**（钥匙解开了没、上次同步是什么时候）。
   *
   * 为什么面要自己声明它：状态是异步的（问主进程），而挂载与每次动作之后
   * 都需要一份新的。让装配层在挂载点记得调就会漏——漏了的表现是
   * 「明明有钥匙，面却说没有」。
   */
  refresh: () => Promise<void>
  /** 现在的状态（活引用；动作之后面自己重画） */
  facts: () => SyncFacts
  /** 这台机器上的连接器（用来画下拉与「去加一条」） */
  connectors: () => ConnectorState
  /** 选一条连接器（写库态）；`null` ＝ 取消选择 */
  selectConnector: (id: string | null) => void
  /** 去设置面加连接器 */
  gotoSettings: () => void
  /** 生成密钥；返回恢复码（**只此一次**） */
  createKey: () => Promise<string>
  /** 解锁（恢复码或导出的密钥） */
  unlock: (code: string) => Promise<{ ok: true } | { ok: false; reason: 'bad-code' | 'wrong-code' | 'wrong-library' }>
  /**
   * **取当前钥匙的导出材料**（文本，给用户复制或查看恢复码）。
   *
   * 异步：它要问主进程（RK 只在那边）。`null` ＝ 还没解锁 / 取不到。
   */
  exportKey: () => Promise<string | null>
  /** 立即同步 */
  syncNow: () => Promise<{ ok: true; packs: number; conflicts: number } | { ok: false; reason: string }>
  /** 上次同步时刻（毫秒）；`null` ＝ 从没同步过 */
  lastSyncAt: () => number | null
  /** 系统钥匙串可用性（退化时要在界面上说） */
  keychainSecure: () => boolean
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

/** 恢复码展示的临时状态（只在「刚生成」与「用户点查看」时存在；不落盘） */
interface ShownCode {
  code: string
  /** 刚生成 ⇒ 还没确认保存（按钮要强调） */
  fresh: boolean
}

export class SyncFace {
  readonly root: HTMLElement
  private readonly deps: SyncFaceDeps
  private shown: ShownCode | null = null
  private busy = false
  private lastResult: { ok: boolean; text: string } | null = null

  constructor(deps: SyncFaceDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'sync-face'
  }

  /**
   * **挂载时先取一次状态再画**。
   *
   * 不取的话，第一次进这个面看到的是「未生成钥匙」——即使钥匙早就有了。
   * 状态是**异步**来的（问主进程），所以先画一帧「载入中」，拿到再重画：
   * 用户看到的是「正在读」，不是「你没有钥匙」这个错结论。
   */
  mount(host: HTMLElement): void {
    host.replaceChildren(this.root)
    this.render()
    void this.deps.refresh().then(() => this.render())
  }

  dispose(): void {
    // 恢复码只活在这次露面里：关掉面就清掉，不在内存里多留一份明文
    this.shown = null
    this.root.replaceChildren()
  }

  render(): void {
    const facts = this.deps.facts()
    const phase = syncPhaseOf(facts)
    this.root.replaceChildren(
      this.sectionConnector(facts, phase),
      this.sectionKey(facts, phase),
      this.sectionActions(facts, phase),
    )
  }

  /* ---------------------------------------------------------- 连接器 */

  private sectionConnector(facts: SyncFacts, phase: ReturnType<typeof syncPhaseOf>): HTMLElement {
    const sec = this.section('ui.sync.connector')
    sec.dataset.sync = 'connector'

    if (facts.connectorCount === 0) {
      // 没有连接器时不给下拉：给一句「去哪加」，点了直接跳设置面
      const empty = document.createElement('p')
      empty.className = 'sync-hint'
      empty.textContent = t('ui.sync.hint.noConnector')
      const go = document.createElement('button')
      go.type = 'button'
      go.className = 'ui-btn'
      go.dataset.syncGoto = 'settings'
      go.textContent = t('ui.sync.connectorGoto')
      go.addEventListener('click', () => this.deps.gotoSettings())
      sec.append(empty, go)
      return sec
    }

    const row = document.createElement('div')
    row.className = 'sync-row'
    const label = document.createElement('label')
    label.className = 'sync-label'
    label.textContent = t('ui.sync.connectorPick')
    const select = document.createElement('select')
    select.className = 'ui-input sync-select'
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
      box.append(saved)
    }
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
    input.className = 'ui-input sync-unlock-input'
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

  /* ---------------------------------------------------------- 动作 */

  private sectionActions(_facts: SyncFacts, phase: ReturnType<typeof syncPhaseOf>): HTMLElement {
    const sec = this.section('ui.sync.actions')
    sec.dataset.sync = 'actions'

    // 未到 ready：只显示「下一步做什么」，不给按钮
    if (!phase.canSync) {
      if (phase.hint) {
        const hint = document.createElement('p')
        hint.className = 'sync-hint'
        hint.textContent = t(phase.hint as MsgId)
        sec.append(hint)
      }
      return sec
    }

    const last = this.deps.lastSyncAt()
    const status = document.createElement('p')
    status.className = 'sync-hint'
    status.dataset.sync = 'status'
    status.textContent = last === null ? t('ui.sync.never') : t('ui.sync.lastAt', { when: this.when(last) })
    sec.append(status)

    if (this.lastResult) {
      const r = document.createElement('p')
      r.className = `sync-hint ${this.lastResult.ok ? 'sync-hint--ok' : 'sync-hint--warn'}`
      r.dataset.sync = 'result'
      r.textContent = this.lastResult.text
      sec.append(r)
    }

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn sync-primary'
    btn.dataset.sync = 'now'
    btn.disabled = this.busy
    btn.textContent = this.busy ? t('ui.sync.syncing') : t('ui.sync.syncNow')
    btn.addEventListener('click', () => {
      this.busy = true
      this.lastResult = null
      this.render()
      void this.deps.syncNow().then((r) => {
        this.busy = false
        this.lastResult = r.ok
          ? { ok: true, text: t('ui.sync.done', { packs: String(r.packs) }) }
          : { ok: false, text: t('ui.sync.failed', { reason: r.reason }) }
        this.render()
      })
    })
    sec.append(btn)
    return sec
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

  /** 时刻 → 人话（相对时间；同步页只需要「刚才 / 几分钟前」这一档精度） */
  private when(ms: number): string {
    const diff = Date.now() - ms
    if (diff < 60_000) return t('ui.sync.justNow')
    if (diff < 3_600_000) return t('ui.sync.minutesAgo', { n: String(Math.floor(diff / 60_000)) })
    return new Date(ms).toLocaleString()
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

/** 供装配层用：`SyncPhase` 的顺序（诊断面显示「现在第几步」） */
export const SYNC_PHASE_ORDER: readonly SyncPhase[] = [
  'no-connector',
  'no-connector-pick',
  'connector-broken',
  'no-key',
  'locked',
  'ready',
]
