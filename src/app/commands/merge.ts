/**
 * **合并页／标签**的命令：挑目标 → 装齐相关页 → 一笔事务。
 *
 * 判据与改写全在 `core/identity/merge.ts`；这里只管三件它不知道的事：
 *   · 工作集模式下，提到 A 的页多半没装在内存里 ⇒ 先问库再装，问不全就不合并
 *     （漏掉一页＝那一页里留下指向已删块的死指针，而且不会有任何提示）；
 *   · 屏幕：正开着 A 就换到 B，快捷小卡跟着换目标；
 *   · 说人话。
 */
import { aliasesOf, applyNameMerge, displayNameOf, mergeRefusal, planMergeInto, primaryAliasOf, type Block, type NameMergePlan } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { App } from '../../core/infra/ports.ts'
import type { KbClient, Tx } from '../../core/kb/types.ts'
import { takenWhere } from './roots.ts'

export interface MergeDeps {
  kb: Pick<KbClient, 'get' | 'roots' | 'pathOf'>
  run: (fn: (tx: Tx) => void) => void
  toast: (text: string, kind?: 'ok' | 'warn' | 'info', action?: { label: string; run: () => void }) => void
  /** 挑一个页／标签（不含 `exclude`） */
  pick: (title: string, emptyText: string, exclude: string, onPick: (id: string) => void) => void
  /** 库里所有写着这个 id 的块，连同两棵要动的子树都装进内存；问不全 ⇒ false */
  loadFor: (from: string, into: string) => Promise<boolean>
  /** 写完之后：换屏、换快捷小卡、整屏重画 */
  settled: (from: string, into: string) => void
}

export function mergeCommands(d: MergeDeps): Pick<App, 'mergeInto' | 'nameTaken'> {
  const nameOf = (b: Block): string => displayNameOf(b) || primaryAliasOf(b) || aliasesOf(b)[0] || ''

  /** 准入不过 ⇒ 说一句原因；过了返回两块的当前对象（装载会替换块对象，所以每次现取） */
  const pair = (fromId: string, intoId: string): { from: Block; into: Block } | null => {
    const from = d.kb.get(fromId)
    const into = d.kb.get(intoId)
    if (!from || !into) return null
    const no = mergeRefusal(from, into, d.kb.pathOf(intoId))
    if (!no) return { from, into }
    d.toast(t(`ui.merge.refuse.${no}`, { from: nameOf(from), into: nameOf(into) }), 'warn')
    return null
  }

  const merge = async (fromId: string, intoId: string): Promise<void> => {
    if (!pair(fromId, intoId)) return
    if (!(await d.loadFor(fromId, intoId))) return d.toast(t('ui.merge.readFailed'), 'warn')
    // 装载期间用户可能又动过这两页：按现在的样子再判一次
    const now = pair(fromId, intoId)
    if (!now) return
    const names = { from: nameOf(now.from), into: nameOf(now.into) }
    const plan: NameMergePlan = planMergeInto(now.from, now.into, d.kb.roots())
    d.run((tx) => applyNameMerge(plan, tx))
    d.settled(fromId, intoId)
    d.toast(
      plan.kept > 0
        ? t('ui.merge.doneKept', { ...names, refs: plan.refs, kept: plan.kept })
        : t('ui.merge.done', { ...names, refs: plan.refs }),
      'ok',
    )
  }

  return {
    /** 把 A 改名成已有的 B，多半就是想把两页并成一页：不用再去菜单里找 */
    nameTaken: (fromId, name, holder) => {
      const from = d.kb.get(fromId)
      const can = from && mergeRefusal(from, holder, d.kb.pathOf(holder.id)) === null
      d.toast(t('ui.toast.nameTaken', { name, where: takenWhere(holder) }), 'warn', can ? { label: t('ui.merge.offer'), run: () => void merge(fromId, holder.id) } : undefined)
    },
    mergeInto: (fromId, intoId) => {
      if (intoId !== undefined) return void merge(fromId, intoId)
      const from = d.kb.get(fromId)
      if (!from) return
      // 自己就不合格时别让人挑完才说：拿它和一个「肯定合格的自己」比不出来，所以先单独问
      const no = mergeRefusal(from, { ...from, id: '' }, [])
      if (no) return d.toast(t(`ui.merge.refuse.${no}`, { from: nameOf(from), into: '' }), 'warn')
      d.pick(t('ui.merge.pick', { name: nameOf(from) }), t('ui.merge.pickEmpty'), fromId, (id) => void merge(fromId, id))
    },
  }
}
