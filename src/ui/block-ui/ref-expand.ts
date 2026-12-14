/**
 * **沿引用展开（显示继承）**：面板与块配置弹窗共用的一组独立行。
 *
 * 一个传递型引用块是「目标的窗口」还是「本地笔记」，是一个决定，管的是**所有下行继承**：
 * 子块行内属性与正文染色都跟着它走。因此策略不藏在「子块行内属性…」清单里，
 * 而与染色范围一样是块配置的一格：
 *   · 源块级默认：「引用我的块继承显示」——一个开关管所有指向本块的引用；
 *   · 引用级覆盖：「沿传递型引用展开」——只在真有这一跳时出现，三态跟随/强制开/强制关。
 */
import {
  refDisplayFollowOverride,
  refsInheritDisplay,
  passThroughRefTarget,
} from '../../core/index.ts'
import type { RefDisplayFollowMode } from '../../core/infra/ports.ts'
import { t } from '../../core/infra/msg.ts'
import { labeledRow } from './props-chrome.ts'
import type { ConfigSectionsCtx } from './config-sections.ts'
import { scopeSegment } from './scope-segment.ts'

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
    const override = refDisplayFollowOverride(b)
    const current: RefDisplayFollowMode = override === undefined ? 'follow' : override ? 'on' : 'off'
    const followLabel = t('ui.refExpand.followRow')
    const followSeg = scopeSegment(
      'ref-expand',
      followLabel,
      [
        {
          value: 'follow',
          label: t('ui.refExpand.follow'),
          active: current === 'follow',
          tip: t('ui.refExpand.state.followSource', {
            on: targetOn ? t('ui.automation.on') : t('ui.automation.off'),
          }),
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
        const cur = refDisplayFollowOverride(live)
        const curMode: RefDisplayFollowMode = cur === undefined ? 'follow' : cur ? 'on' : 'off'
        if (curMode === mode) return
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
