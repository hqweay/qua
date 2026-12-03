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
 *
 * 配置两块（连接器、钥匙）住在 `sync-config.ts`：同步设置之后会搬进设置面，
 * 这个壳只负责把配置与动作拼在一起。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { syncPhaseOf, type SyncFacts, type SyncPhase } from '../../core/sync/sync-phase.ts'
import { SyncConfigPanel, type SyncConfigDeps } from './sync-config.ts'

/**
 * 同步面 = **配置面板**（选连接器、钥匙）＋ **动作**（立即同步、上次同步）。
 *
 * 配置那半在 `sync-config.ts`：同步设置最终会住进设置面，这一面是它当前的壳。
 */
export interface SyncFaceDeps extends SyncConfigDeps {
  /** 立即同步 */
  syncNow: () => Promise<{ ok: true; packs: number; conflicts: number } | { ok: false; reason: string }>
  /** 上次同步时刻（毫秒）；`null` ＝ 从没同步过 */
  lastSyncAt: () => number | null
}

export class SyncFace {
  readonly root: HTMLElement
  private readonly deps: SyncFaceDeps
  private readonly panel: SyncConfigPanel
  private readonly actionsHost: HTMLElement
  private busy = false
  private lastResult: { ok: boolean; text: string } | null = null

  constructor(deps: SyncFaceDeps) {
    this.deps = deps
    this.panel = new SyncConfigPanel(deps)
    this.root = document.createElement('div')
    this.root.className = 'sync-face'
    this.actionsHost = document.createElement('div')
    this.actionsHost.className = 'sync-actions'
    this.root.append(this.panel.root, this.actionsHost)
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
    this.panel.dispose()
    this.root.replaceChildren()
  }

  render(): void {
    this.panel.render()
    const facts = this.deps.facts()
    const phase = syncPhaseOf(facts)
    this.actionsHost.replaceChildren(this.sectionActions(facts, phase))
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

/** 供装配层用：`SyncPhase` 的顺序（诊断面显示「现在第几步」） */
export const SYNC_PHASE_ORDER: readonly SyncPhase[] = [
  'no-connector',
  'no-connector-pick',
  'connector-broken',
  'no-key',
  'locked',
  'ready',
]
