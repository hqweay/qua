/**
 * **归属边**的三个命令：「child 归在 parent 下」这条边唯一的写入口。
 *
 * 三条口径都在模型层，命令层只做「查一遍、说人话、写一次」：
 *   · **加边**：自环／重复／成环在写入前拒绝（成环要祖先闭包 ⇒ 全库读，经注入的窄口拿）；
 *     被拒绝的写入**连一条撤销条目都不产生**（所以检查与写分成两步）。
 *   · **删边**：只动子块这一侧 —— 不碰名字、不碰 `children`、不动上级那一条。
 *   · **清理**：只清「上级真的没了」的那些；回收站里的上级一条不动（复活要自愈）。
 *
 * 任何块都能配（模型不查露面）：候选集合的收窄是**入口**的事，两个入口
 * （属性区的「属于」、归属树面板的拖入）各自只列页与标签。
 *
 * 按名加边（`addBelongsToByName`）：名字没有对应块时同一笔事务里先建块再写边；
 * 新块的露面继承被配那一块的（`belongCreateFacesOf`，普通块回落页）——不继承就得
 * 在浮层里替用户猜一面。已存在的同名块先过同一套边检查，拒了就一个字节都不写
 * （不给它「顺手补个露面」当半截状态）。
 */
import {
  belongCreateFacesOf,
  displayNameOf,
  ensurePageInTx,
  listsOf,
  parentIdsOf,
  removeEdge,
  appendEdge,
  type Block,
  type CheckEdgeResult,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { ensureTagInTx } from '../../core/kb/ensure-tag.ts'
import { AliasClaimError } from '../../core/kb/unsupported.ts'
import { aliasClaimBlockReason, deferAliasGate, deferUnloadedAlias } from '../../core/kb/alias-gate.ts'
import type { App } from '../../core/infra/ports.ts'
import type { BelongsToDeps } from './types.ts'

export function belongsToCommands(
  d: BelongsToDeps,
): Pick<App, 'addBelongsTo' | 'addBelongsToByName' | 'removeBelongsTo' | 'pruneBelongs'> {
  /** 边检查不过 ⇒ 说人话并停手（`true`＝已被拒，什么都不写——连撤销条目都不产生） */
  const refused = (check: CheckEdgeResult): boolean => {
    if (check.ok) return false
    if (check.reason === 'cycle') {
      const path = d.cycleLabels(check.path ?? []).join(' → ')
      d.toast(t('ui.belongs.cycle', { path }), 'warn')
    } else if (check.reason === 'self') d.toast(t('ui.belongs.self'), 'warn')
    else if (check.reason === 'duplicate') d.toast(t('ui.belongs.duplicate'), 'info')
    return true
  }

  const addByName = (childId: string, title: string): boolean => {
    const child = d.kb.get(childId)
    if (!child) return false
    const blocked = aliasClaimBlockReason(d.kb, title)
    if (blocked) {
      d.toast(t(blocked === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
      return false
    }
    const faces = belongCreateFacesOf(child)
    // 已存在的同名块（普通块没露面时进不了候选，但地址在）⇒ 先按同一套边检查判它：
    // 自环／重复／成环在给它补露面之前就拒掉，不留「块改了、边没写」的半截状态。
    const existing = d.kb.resolveAlias(title)
    if (existing && refused(d.checkAdd(child, existing))) return false

    let parent: Block | null = null
    try {
      d.run((tx) => {
        // 页先行、标签后补：兼位时页块自带空首子块（可直接写正文）。
        // 后补不能再调 `ensureTagInTx`：按名解析走别名索引、事务中途不更新，
        // 它看不见刚建的页块，会当成「没有」再建第二个同名的块——直接给刚返回的
        // 那块补 `tag` 露面。
        if (faces.includes('page')) parent = ensurePageInTx(d.kb, title, tx)
        if (faces.includes('tag')) {
          if (parent) {
            if (!listsOf(parent).includes('tag')) tx.setLists(parent.id, [...listsOf(parent), 'tag'])
          } else {
            parent = ensureTagInTx(d.kb, title, tx)
          }
        }
        if (!parent) return
        const p: Block = parent
        tx.patch(childId, (b) => appendEdge(b, p))
      })
    } catch (e) {
      // 名字被一个未装载的块占着 ⇒ 不新建、不写边；说一句实话
      if (e instanceof AliasClaimError) {
        const reason = aliasClaimBlockReason(d.kb, title)
        d.toast(t(reason === 'trash' ? 'ui.toast.aliasInTrash' : 'ui.toast.aliasUnloaded'), 'warn')
        return false
      }
      throw e
    }
    if (!parent) return false
    const p: Block = parent
    d.toast(t('ui.belongs.added', { child: displayNameOf(child), parent: displayNameOf(p) }))
    return true
  }

  return {
    addBelongsTo: (childId, parentId) => {
      const child = d.kb.get(childId)
      const parent = d.kb.get(parentId)
      if (!child || !parent) return false
      if (refused(d.checkAdd(child, parent))) return false
      d.write(childId, () => appendEdge(child, parent))
      d.toast(t('ui.belongs.added', { child: displayNameOf(child), parent: displayNameOf(parent) }))
      return true
    },

    addBelongsToByName: (childId, name) => {
      const title = name.trim()
      if (title === '') return false
      // 归属还没问过库 ⇒ 问一次再重放（闸的语义见 `core/kb/alias-gate.ts`）
      if (deferAliasGate(d.kb, title, () => void addByName(childId, title))) return false
      // 名字归一个未装载的块 ⇒ 先装它再重放（补露面与成环检查要见着那块本身）
      if (deferUnloadedAlias(d.kb, title, () => void addByName(childId, title))) return true
      return addByName(childId, title)
    },

    removeBelongsTo: (childId, parentId) => {
      const child = d.kb.get(childId)
      if (!child || !parentIdsOf(child).includes(parentId)) return
      d.write(childId, () => removeEdge(child, parentId))
    },

    pruneBelongs: (childId) => {
      const child = d.kb.get(childId)
      if (!child || d.danglingOf(child).gone.length === 0) return
      let n = 0
      d.write(childId, () => {
        n = d.pruneGone(child)
      })
      if (n > 0) d.toast(t('ui.belongs.pruned', { count: n }))
    },
  }
}
