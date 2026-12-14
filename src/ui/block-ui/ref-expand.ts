/**
 * **沿引用展开（显示继承）**：面板/块配置弹窗的行 ＋ 子块显示菜单顶部的策略段。
 *
 * 一个传递型引用块是「目标的窗口」还是「本地笔记」，是一个决定，管的是**所有下行继承**：
 * 子块行内属性与正文染色都跟着它走。它有三个到达路径，但只有一份状态与一条写路径：
 *   · 块配置／属性面板（规范编辑面，两态/三态分段控件）；
 *   · 「子块显示与引用继承…」菜单顶部的策略段（编辑子块声明时就地看见、就地改）；
 *   · 引用块自己的「沿传递型引用展开」三态（只在真有这一跳时出现）。
 *
 * 源块级默认：`_refDisplayInherit`（缺省 true，只有 false 落盘）；
 * 引用级覆盖：`_refDisplayFollow`（缺省跟随源块，true/false 强制）。
 */
import {
  refDisplayFollowOverride,
  refsInheritDisplay,
  passThroughRefTarget,
  type Block,
} from '../../core/index.ts'
import type { RefDisplayFollowMode } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import type { Row } from '../overlay/layers.ts'
import { labeledRow } from './props-chrome.ts'
import type { ConfigSectionsCtx } from './config-sections.ts'
import { scopeSegment } from './scope-segment.ts'

export const REF_INHERIT_ROW = 'ref-display-inherit'
export const REF_FOLLOW_ROW = 'ref-display-follow'
const REF_POLICY_GROUP = 'childprops/0-ref'

function followModeOf(override: boolean | undefined): RefDisplayFollowMode {
  return override === undefined ? 'follow' : override ? 'on' : 'off'
}

function followKeyHint(mode: RefDisplayFollowMode, targetOn: boolean): string {
  if (mode === 'follow') {
    return t('ui.refExpand.state.followSource', {
      on: targetOn ? t('ui.automation.on') : t('ui.automation.off'),
    })
  }
  return mode === 'on' ? t('ui.refExpand.state.forceOn') : t('ui.refExpand.state.forceOff')
}

/** 菜单顶部的策略段（只产行数据；onPick 仍由宿主按 id 走同一命令面）。 */
export function refExpandMenuRows(
  block: Block,
  get: (id: string) => Block | undefined,
): Row[] {
  const sourceOn = refsInheritDisplay(block)
  const out: Row[] = [
    {
      id: REF_INHERIT_ROW,
      label: t('ui.refExpand.inherit'),
      keyHint: sourceOn ? t('ui.automation.on') : t('ui.automation.off'),
      hint: t('ui.refExpand.hintInherit'),
      icon: 'lucide:link-2',
      group: REF_POLICY_GROUP,
    },
  ]
  const targetId = passThroughRefTarget(block)
  if (targetId !== null) {
    const target = get(targetId)
    const targetOn = refsInheritDisplay(target)
    const mode = followModeOf(refDisplayFollowOverride(block))
    const check = (on: boolean): string => (on ? 'lucide:check' : '')
    out.push({
      id: REF_FOLLOW_ROW,
      label: t('ui.refExpand.followRow'),
      keyHint: followKeyHint(mode, targetOn),
      hint: t('ui.refExpand.hintFollow'),
      icon: 'lucide:corner-down-right',
      group: REF_POLICY_GROUP,
      // 三态显式成三行子菜单：不在同一条行上盲点轮转（用户读得到当前档，也一次点得到目标档）
      children: [
        {
          id: `${REF_FOLLOW_ROW}/follow`,
          label: t('ui.refExpand.follow'),
          hint: t('ui.refExpand.state.followCurrent', {
            on: targetOn ? t('ui.automation.on') : t('ui.automation.off'),
          }),
          icon: check(mode === 'follow'),
        },
        {
          id: `${REF_FOLLOW_ROW}/on`,
          label: t('ui.refExpand.state.forceOn'),
          icon: check(mode === 'on'),
        },
        {
          id: `${REF_FOLLOW_ROW}/off`,
          label: t('ui.refExpand.state.forceOff'),
          icon: check(mode === 'off'),
        },
      ],
    })
  }
  return out
}

/** 给画面追加引用展开策略行；宿主写后重画会现读最新档位。 */
export function refExpandRows(ctx: ConfigSectionsCtx): HTMLElement[] {
  const b = ctx.block()
  if (!b) return []
  const out: HTMLElement[] = []

  const sourceOn = refsInheritDisplay(b)
  const sourceLabel = t('ui.refExpand.inherit')
  const sourceSeg = scopeSegment(
    'ref-expand',
    sourceLabel,
    [
      {
        value: 'on',
        label: t('ui.automation.on'),
        active: sourceOn,
        data: { refValue: 'on' },
      },
      {
        value: 'off',
        label: t('ui.automation.off'),
        active: !sourceOn,
        data: { refValue: 'off' },
      },
    ],
    (picked) => {
      const live = ctx.block()
      if (!live) return
      const next = picked === 'on'
      if (refsInheritDisplay(live) === next) return
      ctx.setRefDisplayInherit(next)
    },
  )
  const sourceRow = labeledRow('prop-ref-for-refs', sourceLabel, sourceSeg, 'lucide:link-2')
  sourceRow.dataset.refExpand = 'for-refs'
  sourceRow.querySelector('.prop-name')?.setAttribute('data-tip', t('ui.refExpand.hintInherit'))
  out.push(sourceRow)

  const targetId = passThroughRefTarget(b)
  if (targetId !== null) {
    const target = ctx.kb.get(targetId)
    const targetOn = refsInheritDisplay(target)
    const current = followModeOf(refDisplayFollowOverride(b))
    const followLabel = t('ui.refExpand.followRow')
    const followSeg = scopeSegment(
      'ref-expand',
      followLabel,
      [
        {
          value: 'follow',
          label: t('ui.refExpand.follow'),
          active: current === 'follow',
          tip: followKeyHint('follow', targetOn),
          data: { refValue: 'follow' },
        },
        {
          value: 'on',
          label: t('ui.refExpand.state.forceOn'),
          active: current === 'on',
          data: { refValue: 'on' },
        },
        {
          value: 'off',
          label: t('ui.refExpand.state.forceOff'),
          active: current === 'off',
          data: { refValue: 'off' },
        },
      ],
      (picked) => {
        const live = ctx.block()
        if (!live) return
        const mode = picked as RefDisplayFollowMode
        if (followModeOf(refDisplayFollowOverride(live)) === mode) return
        ctx.setRefDisplayFollow(mode)
      },
    )
    const followRow = labeledRow('prop-ref-follow', followLabel, followSeg, 'lucide:corner-down-right')
    followRow.dataset.refExpand = 'follow'
    followRow.querySelector('.prop-name')?.setAttribute('data-tip', t('ui.refExpand.hintFollow'))
    out.push(followRow)
  }

  return out
}
