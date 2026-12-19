/**
 * 右下角状态角标 ＋ 诊断面板。
 *
 * **组件自持 DOM**：角标与面板这两个元素只有它知道，装配层只调 `update()` / `toggle()`。
 *
 * ⚠️ 这是**诊断面**，不是产品面：它存在的理由是「虚拟化、composing、undo 深度这些看不见的东西
 * 需要一个可读出口」。将来应当整体降级成一个可关的诊断插件。
 */
import { flatten, type CtxKeys } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { MsgId } from '../../core/infra/msg.ts'

/**
 * **角标本体的轻量读数**：每次刷新只读这一份。
 *
 * 为什么单拆一层：角标每帧都可能刷新，而全量快照里有整库 `JSON.stringify`、
 * 格式/原子计数、上下文键——那些只在**诊断面板展开**时才需要。两者分开，
 * 角标常驻不再替面板付全量的钱。
 */
export interface BadgeSummary {
  /** 模型里的块数 */
  blocks: number
  /** DOM 里挂着的 .blk 数（虚拟化证据） */
  domBlocks: number
  /** DOM 节点总数 */
  domNodes: number
  mounted: number
  virtualize: boolean
  theme: string
  composing: boolean
}

export interface BadgeSnapshot extends BadgeSummary {
  radius: number
  compositionSeq: string[]
  selection: { aBlock: string; aOff: number; hBlock: string; hOff: number } | null
  /** 块选区：跨块拖拽时选中整块 */
  blockSelection: boolean
  blockSelectionCount: number
  marks: number
  atoms: number
  undoDepth: number
  redoDepth: number
  lastCommand: { name: string; via: string } | null
  pageTitle: string
  pageCount: number
  /** 持久化体积（KB）与保存时间 */
  storageKB: number
  savedAt: number
  ctx: CtxKeys
  keyTrace: { key: string; hit: string; when: string; ok: boolean }[]
  /**
   * **OCR 队列读数**（诊断面一行）：「还在补算」要可观察——排队数、本次完成、
   * 本次运行失败（失败不落盘，重开即忘）。`null` ＝ 这个宿主没有 OCR（web）。
   */
  ocr: { queued: number; done: number; failed: number } | null
}

export interface BadgeHost {
  /** 轻量读数：角标本体每次刷新读它 */
  summary: () => BadgeSummary
  /** 全量读数：只在诊断面板展开时读 */
  snapshot: () => BadgeSnapshot
  /** 短 id（面板里只显示尾部随机段） */
  shortId: (id: string) => string
}

export interface Badge {
  /** 下一帧刷新（同一帧内多次调用只刷一次） */
  schedule: () => void
  /** 立即刷新 */
  update: () => void
  /** 展开 / 收起诊断面板；不传参 ＝ 切换 */
  toggle: (open?: boolean) => void
  /** 面板当前是否展开 */
  isOpen: () => boolean
  /** 显隐整个诊断面（入口与状态角标一起）；隐藏时面板收起、刷新空转 */
  setVisible: (visible: boolean) => void
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
}

/** 32 位十六进制 id 在面板里只显示尾部随机段（前缀是时间戳，显示它没有信息量） */
function fmtVal(shortId: (id: string) => string, k: string, v: unknown): string {
  const str = String(v)
  if (/^[0-9a-f]{32}$/.test(str)) return `…${shortId(str)}`
  if (k === 'blockId' && str) return `…${shortId(str)}`
  return str
}

export function createBadge(host: BadgeHost): Badge {
  const el = document.getElementById('badge')
  const panel = document.getElementById('badge-panel')
  if (!el || !panel) throw new Error('badge: missing #badge / #badge-panel')
  const badgeEl: HTMLElement = el
  const panelEl: HTMLElement = panel
  badgeEl.hidden = true
  panelEl.hidden = true
  let visible = false
  let raf = 0

  function renderPanel(): void {
    const s = host.snapshot()
    const kv: [string, string][] = [
      [t('ui.panel.blocks'), String(s.blocks)],
      [t('ui.panel.dom'), `${s.domBlocks} / ${s.domNodes}`],
      [
        t('ui.panel.virtualize'),
        (s.virtualize ? t('ui.panel.virtualizeOn', { radius: s.radius }) : t('ui.panel.virtualizeOff')) +
          t('ui.panel.mountedSuffix', { mounted: s.mounted }),
      ],
      [t('ui.panel.theme'), `${s.theme}`],
      [t('ui.panel.composing'), String(s.composing)],
      [t('ui.panel.compositionSeq'), s.compositionSeq.slice(-8).join('→') || t('ui.common.none')],
      [
        t('ui.panel.selection'),
        s.selection
          ? `${host.shortId(s.selection.aBlock)}@${s.selection.aOff} → ${host.shortId(s.selection.hBlock)}@${s.selection.hOff}`
          : t('ui.common.nothing'),
      ],
      [t('ui.panel.marks'), `${s.marks}${t('ui.panel.atomsSuffix', { atoms: s.atoms })}`],
      [t('ui.panel.undoDepth'), `${s.undoDepth} / ${s.redoDepth}`],
      [
        t('ui.panel.lastCommand'),
        s.lastCommand ? t('ui.panel.lastCommandValue', { name: s.lastCommand.name, via: s.lastCommand.via }) : t('ui.common.none'),
      ],
      [t('ui.panel.page'), t('ui.panel.pageValue', { title: s.pageTitle || t('ui.page.untitled'), count: s.pageCount })],
      ['localStorage', `${s.storageKB.toFixed(1)} KB @ ${new Date(s.savedAt).toLocaleTimeString()}`],
    ]
    // OCR 队列：只在有 OCR 的宿主上露面（web 为 null）。失败不落盘，重开即忘——
    // 「还在补算」与「这一会话失败了几张」都只能从这里看。
    if (s.ocr) kv.push([t('ui.panel.ocr'), t('ui.panel.ocrValue', { ...s.ocr })])
    const trace = s.keyTrace.slice(-6).reverse()
    const stateRows = kv.map(([k, v]) => `<span class="k">${k}</span><span>${escapeHtml(v)}</span>`).join('')
    const ctxRows = Object.entries(s.ctx)
      .map(([k, v]) => `<span class="k">${k}</span><span>${escapeHtml(fmtVal(host.shortId, k, v))}</span>`)
      .join('')
    panelEl.innerHTML =
      t('ui.panel.sectionState', { rows: stateRows }) +
      t('ui.panel.sectionCtx', { rows: ctxRows }) +
      t('ui.panel.sectionTrace') +
      (trace.length
        ? trace
            .map(
              (tr) =>
                `<div class="hit">${escapeHtml(tr.key)} ⇒ ${tr.hit ? escapeHtml(tr.hit) : t('ui.panel.traceMiss')}${tr.when ? `<br>when: ${escapeHtml(tr.when)}` : ''}</div>`,
            )
            .join('')
        : t('ui.panel.traceEmpty'))
  }

  function update(): void {
    raf = 0
    if (!visible) return
    // 本体只要这七格；全量快照（整库序列化、格式/原子计数）留给面板
    const s = host.summary()
    badgeEl.dataset.composing = s.composing ? '1' : '0'
    badgeEl.innerHTML =
      `<span class="dot"></span>` +
      t('ui.badge.blocks', { blocks: s.blocks }) +
      t('ui.badge.dom', { dom: s.domNodes }) +
      t('ui.badge.theme', { theme: s.theme }) +
      t('ui.badge.composing', { composing: s.composing ? 'on' : 'off' })
    badgeEl.dataset.tip = t('ui.badge.title', {
      blocks: s.blocks,
      domBlocks: s.domBlocks,
      domNodes: s.domNodes,
      mounted: s.mounted,
      virtualize: s.virtualize ? 'on' : 'off',
    })
    if (!panelEl.hidden) renderPanel()
  }

  function schedule(): void {
    if (!visible || raf) return
    raf = requestAnimationFrame(update)
  }

  function setVisible(next: boolean): void {
    if (next === visible) return
    visible = next
    badgeEl.hidden = !next
    if (!next) {
      panelEl.hidden = true
      if (raf) {
        cancelAnimationFrame(raf)
        raf = 0
      }
      return
    }
    update()
  }

  function toggle(open?: boolean): void {
    if (!visible) return
    panelEl.hidden = open === undefined ? !panelEl.hidden : !open
    if (!panelEl.hidden) renderPanel()
  }

  badgeEl.addEventListener('click', () => toggle())

  return { schedule, update, toggle, isOpen: () => visible && !panelEl.hidden, setVisible }
}

/** 面板里用到的文案 id（类型检查用，防止 `t()` 传错 key） */
export type BadgeMsgId = MsgId
export { flatten }
