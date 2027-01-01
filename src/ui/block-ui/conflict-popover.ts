/**
 * **冲突浮层**：一条冲突一张卡，两栏只读对照，按格类型给动作。
 *
 * 三条口径：
 *   · **组件不认识冲突的模型**（`ConflictEntry`／`cellKey`／HLC）：装配层把每条冲突
 *     投影成 `ConflictItem`（标题、两版、动作）。这里只负责排两栏、报「选了哪一条的哪个动作」。
 *     判据与 `block-config.ts` 同一条：UI 组件不碰 kb，写一律交注入的回调。
 *   · **不做逐字 diff**：给两版让人读，比给一个假 diff 诚实（内容合并已明确不做）。
 *   · **决定完自己重画**：条目为空 ⇒ 关。不订阅 store——浮层是一次短会话，
 *     同步的新冲突到达时重排会打断正在做的决定；可预测优先于实时。
 *
 * 形状（浮层三问）：会消失 ⇒ 浮层语言（影与圆角）；两栏各 240 起、有上限；
 * 动作有「默认」那一颗（描边强调）与其余并列。
 */
import type { Run } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'

/** 一版的样子：正文给 runs（交给投影画），其余给文字 */
export interface ConflictSide {
  /** 这一版是什么时候的（已格式化；空串 ＝ 不知道） */
  time: string
  /** 这一版来自哪台设备（短号；空串 ＝ 本机/未知） */
  device: string
  /** 正文冲突：交给投影画（引用照常解析） */
  runs?: readonly Run[]
  /** 非正文冲突：一句话（属性值／「已删除」…） */
  text?: string
}

export interface ConflictActionItem {
  /** 装配层认识的标识（`keep`／`take`／`both`／`drop`） */
  id: string
  label: string
  /** 默认那一颗（描边强调）。一条冲突只有一颗 */
  primary?: boolean
}

/** 一条冲突在界面上的样子 */
export interface ConflictItem {
  /** 稳定标识（摘条目用；装配层自己认识） */
  tag: string
  /** 「正文」「属性 · 状态」「删除状态」 */
  title: string
  /** 这一格做什么的补充（可空） */
  note?: string
  current: ConflictSide
  other: ConflictSide
  actions: readonly ConflictActionItem[]
}

export interface ConflictPopoverDeps {
  /** 现读这一块的冲突（决定之后重画时读到的已是新状态） */
  items: () => readonly ConflictItem[]
  /** 把一段正文画进一个格子（装配层给：与卡片/表格标题列同一条投影） */
  project: (runs: readonly Run[], into: HTMLElement) => void
  /** 选了一条冲突的一个动作 */
  onResolve: (shown: ConflictItem, action: string) => void
  /** 关闭浮层（条目清空 / 块没了） */
  close: () => void
}

/** 把浮层内容画进 `host`（`layers.openPopover` 给的盒子） */
export function renderConflictPopover(host: HTMLElement, deps: ConflictPopoverDeps): void {
  host.classList.add('conflict-popover')
  host.replaceChildren()
  const items = deps.items()
  if (items.length === 0) {
    deps.close()
    return
  }

  const head = document.createElement('h4')
  head.className = 'conflict-popover-title'
  head.textContent = t('ui.conflict.title')
  host.appendChild(head)

  for (const item of items) {
    host.appendChild(cardOf(host, item, deps))
  }
}

function cardOf(host: HTMLElement, item: ConflictItem, deps: ConflictPopoverDeps): HTMLElement {
  const card = document.createElement('section')
  card.className = 'conflict-card'
  card.dataset.conflictTag = item.tag

  const title = document.createElement('div')
  title.className = 'conflict-card-title'
  title.textContent = item.title
  if (item.note) {
    const note = document.createElement('span')
    note.className = 'conflict-card-note'
    note.textContent = item.note
    title.appendChild(note)
  }
  card.appendChild(title)

  const cols = document.createElement('div')
  cols.className = 'conflict-cols'
  cols.append(
    sideCol(t('ui.conflict.current'), item.current, deps),
    sideCol(t('ui.conflict.other'), item.other, deps),
  )
  card.appendChild(cols)

  const acts = document.createElement('div')
  acts.className = 'conflict-acts'
  for (const a of item.actions) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn conflict-act'
    btn.dataset.conflictAct = a.id
    if (a.primary) btn.dataset.active = '1'
    btn.textContent = a.label
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      deps.onResolve(item, a.id)
      /**
       * 决定之后自己重画：条目空了就关（不订阅 store，见文件头）。
       * ⚠️ 宿主已经被关掉（徽章消失 ⇒ 锚点 null ⇒ `layers` 关了浮层）就别再画：
       *    画进一个脱离文档的盒子毫无意义，而 `deps.close()` 会去关**当前**那一层——
       *    那可能是用户刚开的另一层浮层。
       */
      if (!host.isConnected) return
      renderConflictPopover(host, deps)
    })
    acts.appendChild(btn)
  }
  card.appendChild(acts)
  return card
}

function sideCol(label: string, side: ConflictSide, deps: ConflictPopoverDeps): HTMLElement {
  const col = document.createElement('div')
  col.className = 'conflict-col'
  const head = document.createElement('div')
  head.className = 'conflict-col-head'
  const name = document.createElement('span')
  name.className = 'conflict-col-name'
  name.textContent = label
  head.appendChild(name)
  if (side.device !== '') {
    const dev = document.createElement('span')
    dev.className = 'conflict-col-device'
    dev.textContent = side.device
    head.appendChild(dev)
  }
  col.appendChild(head)

  const body = document.createElement('div')
  body.className = 'conflict-col-body'
  if (side.runs) deps.project(side.runs, body)
  else body.textContent = side.text ?? ''
  col.appendChild(body)

  if (side.time !== '') {
    const time = document.createElement('div')
    time.className = 'conflict-col-time'
    time.textContent = side.time
    col.appendChild(time)
  }
  return col
}
