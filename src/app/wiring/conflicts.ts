/**
 * **冲突解决的装配**：把「块上的 `_conflicts` 记录」投影成浮层要的那张卡，
 * 把「用户选了一个动作」翻译成一次事务。
 *
 * 三层分工（与 `block-config` / `callout-types` 同一条）：
 *   · `core/sync/resolve.ts` 回答「这一格能做什么、选了怎么执行」（纯函数）；
 *   · `ui/block-ui/conflict-popover.ts` 只画两栏与按钮（不认识模型）；
 *   · 本文件是唯一知道**两边**的地方：读记录、翻人话、算「两个都留」的落点、开事务。
 *
 * 落点为什么在这里算：`core` 不查树（`Tx` 也没有读父的口子）。父与兄弟序只有装配层
 * 拿得到（`KbClient` 的窄读），所以 `place` 由这里算好交给 `applyResolution`。
 */
import type { Block } from '../../core/index.ts'
import {
  allChoicesOf,
  canWriteText,
  clockLabel,
  isDeleted,
  propKindOf,
  propLabel,
  propValueText,
  type PropChoice,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { MsgId } from '../../core/infra/msg.ts'
import type { KbClient, Tx } from '../../core/kb/types.ts'
import type { Layers } from '../../ui/overlay/layers.ts'
import {
  applyResolution,
  conflictActions,
  conflictKind,
  propNameOfCellKey,
  type ConflictAction,
} from '../../core/sync/resolve.ts'
import { conflictTag, entriesOf, type ConflictEntry } from '../../core/sync/conflicts.ts'
import type { ConflictActionItem, ConflictItem } from '../../ui/block-ui/conflict-popover.ts'
import { renderConflictPopover } from '../../ui/block-ui/conflict-popover.ts'

/** 与编辑器同形状的事务入口（装配层那一份：撤销／落盘／重画都在那条路上） */
export type Run = (fn: (tx: Tx) => void) => void

export interface ConflictWiringDeps {
  kb: KbClient
  run: Run
  layers: Layers
  /** 一块的行内投影（与卡片／表格标题列同一条：引用照常解析） */
  project: (block: Block, into: HTMLElement) => void
  /** `ref` 值的显示名（属性值里出现引用时翻人话） */
  refLabel: (id: string) => string
  /** 设备／块的短号（浮层里只给区分用，不给裸长 id） */
  shortId: (id: string) => string
  /**
   * **非编辑器面写完之后重画**。
   *
   * 事务的 source 是主编辑器（`runTx` 的口径），编辑器因此把它当成「自己的编辑」
   * 跳过重画；而发起者其实是这颗冲突浮层。「两个都留」插的是一块新兄弟块——
   * 只按 id 重画挂不上新行，必须整屏重来一次。
   */
  refresh: () => void
}

const ACTION_LABEL: Record<ConflictAction, 'ui.conflict.keep' | 'ui.conflict.take' | 'ui.conflict.both' | 'ui.conflict.flipDelete' | 'ui.conflict.flipRestore'> = {
  keep: 'ui.conflict.keep',
  take: 'ui.conflict.take',
  both: 'ui.conflict.both',
  // 占位：`flip` 的文案随块此刻的状态选，见 `labelOf`
  flip: 'ui.conflict.flipDelete',
}

/**
 * 动作的文案。只有一个动作的文案依赖**块此刻的状态**：`exist` 的「翻转」。
 *
 * 判据：界面上那颗按钮说的事必须与按下去之后发生的事一致。块现在还在 ⇒ 按下去是删，
 * 文案写「删除」；块现在已被删 ⇒ 按下去是恢复，文案写「恢复并留内容」
 * （后半句是给用户的承诺：另一边改的那份不会被丢）。
 */
function labelOf(action: ConflictAction, block: Block): MsgId {
  if (action !== 'flip') return ACTION_LABEL[action]
  return isDeleted(block) ? 'ui.conflict.flipRestore' : 'ui.conflict.flipDelete'
}

export function setupConflicts(deps: ConflictWiringDeps) {
  /**
   * **一条冲突的卡**：标题取格的名字，两栏取「块现值」与「输家那一份」。
   *
   * 时间只说得出得出来的那一个：正文格的 `block.modified` 就是那次正文写入（两者一起走），
   * 属性格没有赢家的版本（簿记不外露），所以**不给时间**——编一个比留空更糟。
   */
  const itemOf = (block: Block, entry: ConflictEntry): ConflictItem => {
    const kind = conflictKind(entry.cellKey)
    const canWrite = canWriteOf(block)
    const actions: ConflictActionItem[] = conflictActions(kind, canWrite).map((id) => ({
      id,
      label: t(labelOf(id, block)),
      ...(id === 'keep' ? { primary: true } : {}),
    }))
    const otherDevice = entry.hlc.dev === '' ? '' : deps.shortId(entry.hlc.dev)
    const otherTime = clockLabel(entry.hlc.wall)

    if (kind === 'content') {
      const loser = entry.value as { runs?: readonly never[] } | undefined
      return {
        tag: conflictTag(entry),
        title: t('ui.conflict.cellContent'),
        current: { time: clockLabel(block.modified), device: '', runs: block.content },
        other: {
          time: otherTime,
          device: otherDevice,
          ...(loser && Array.isArray(loser.runs) ? { runs: loser.runs } : { text: t('ui.conflict.unreadable') }),
        },
        actions,
      }
    }
    if (kind === 'prop') {
      const name = propNameOfCellKey(entry.cellKey) ?? ''
      const def = deps.kb.propDefs().find((d) => d.id === name)
      const label = def ? propLabel(def) || name : systemPropLabel(name) ?? name
      const choices = def ? allChoicesOf(def) : []
      const show = (value: unknown): string =>
        value === undefined
          ? t('ui.conflict.propUnset')
          : propValueText(
              def ? { id: name, kind: propKindOf(def) } : { id: name },
              value,
              {
                choices: () => choices.map((c: PropChoice) => ({ id: c.id, label: c.label })),
                refLabel: (id: string) => deps.refLabel(id),
              },
            ) ?? literalText(value)
      return {
        tag: conflictTag(entry),
        title: t('ui.conflict.cellProp', { name: label }),
        current: { time: '', device: '', text: show(block.props?.[name]) },
        other: { time: otherTime, device: otherDevice, text: show(entry.value) },
        actions,
      }
    }
    if (kind === 'exist') {
      const stateOf = (value: unknown): string => {
        const o = value as { state?: unknown } | undefined
        return o?.state === 'deleted' ? t('ui.conflict.existsDeleted') : t('ui.conflict.existsPresent')
      }
      return {
        tag: conflictTag(entry),
        title: t('ui.conflict.cellExist'),
        current: { time: '', device: '', text: stateOf({ state: 'present' }) },
        other: { time: otherTime, device: otherDevice, text: stateOf(entry.value) },
        actions,
      }
    }
    return {
      tag: conflictTag(entry),
      title: t('ui.conflict.cellStruct'),
      current: { time: '', device: '', text: t('ui.conflict.structKeep') },
      other: { time: otherTime, device: otherDevice, text: t('ui.conflict.structOther') },
      actions,
    }
  }

  /** 「两个都留」的落点：原块之后。父与兄弟序只有这一层拿得到 */
  const placeAfter = (block: Block): { parentId: string | null; index: number } => {
    const parent = deps.kb.parentOf(block.id)
    if (!parent) return { parentId: null, index: deps.kb.roots().findIndex((b) => b.id === block.id) + 1 }
    const siblings = parent.children
    return { parentId: parent.id, index: siblings.findIndex((b) => b.id === block.id) + 1 }
  }

  const resolve = (blockId: string, entry: ConflictEntry, action: ConflictAction): void => {
    const block = deps.kb.getIncludingDeleted(blockId)
    if (!block) return
    deps.run((tx) => {
      applyResolution(tx, {
        block,
        entry,
        action,
        ...(action === 'both' ? { place: placeAfter(block) } : {}),
      })
    })
    deps.refresh()
  }

  /**
   * **打开浮层**。
   *
   * 锚点默认按块 id 现找**正文行那枚徽章**（现取矩形：徽章随行重画是常态，
   * 矩形快照记不住自己指向谁；徽章不在 ⇒ `null` ⇒ `layers` 关浮层）。
   * `trigger` 参数给另一处入口用：回收站行也有自己的记号（软删块没有正文行，
   * 徽章没有宿主），那一枚自报元素，这里就不再按 id 找。
   */
  const open = (blockId: string, trigger?: HTMLElement): void => {
    const triggerOf = (): HTMLElement | null =>
      trigger?.isConnected ? trigger : document.querySelector<HTMLElement>(`[data-conflict-for="${blockId}"]`)
    const liveAnchor = (): DOMRect | null => triggerOf()?.getBoundingClientRect() ?? null
    const items = (): ConflictItem[] => {
      const b = deps.kb.getIncludingDeleted(blockId)
      if (!b) return []
      return entriesOf(b).map((e) => itemOf(b, e))
    }
    const el = triggerOf()
    if (!el) return
    deps.layers.openPopover(
      (host) =>
        renderConflictPopover(host, {
          items,
          project: (runs, into) => deps.project({ ...(deps.kb.getIncludingDeleted(blockId) as Block), content: [...runs] }, into),
          onResolve: (tag, action) => {
            const b = deps.kb.getIncludingDeleted(blockId)
            if (!b) return
            const entry = entriesOf(b).find((e) => conflictTag(e) === tag)
            if (!entry) return
            resolve(blockId, entry, action as ConflictAction)
          },
          close: () => deps.layers.closePopover(),
        }),
      liveAnchor,
      undefined,
      { el },
    )
  }

  return { open }
}

/** 正文能不能写（与 `applyResolution` 同一条闸；这里只用它决定给不给按钮） */
function canWriteOf(b: Block): boolean {
  return canWriteText(b)
}

/** 值翻不成人话时的兜底：字符串原样、其余给一句「（结构值）」 */
function literalText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return t('ui.conflict.unreadable')
}

/**
 * **系统属性的人话名**：系统键没有定义块（`propLabel` 读的是定义块的正文），
 * 直接把 `_icon` 摆给用户等于给了一个打不开的引用。只列会出现在格里的那几个；
 * 其余返回 `null`，由调用方回落到裸名（未知键至少还是个可查的线索）。
 */
const SYSTEM_PROP_LABEL: Readonly<Record<string, MsgId>> = {
  _icon: 'ui.conflict.propName.icon',
  _color: 'ui.conflict.propName.color',
  _aliases: 'ui.conflict.propName.aliases',
  _display: 'ui.conflict.propName.display',
  _type: 'ui.conflict.propName.type',
  _tags: 'ui.conflict.propName.tags',
  _lists: 'ui.conflict.propName.lists',
  _belongsTo: 'ui.conflict.propName.belongsTo',
  _date: 'ui.conflict.propName.date',
}

function systemPropLabel(name: string): string | null {
  const id = SYSTEM_PROP_LABEL[name]
  return id ? t(id) : null
}
