/**
 * zoom 命令：把中心槽的「当前对象」换成任意块，以及退回祖先。
 */
import { hasList, isJournal, todayISO, type ShellCol } from '../../core/index.ts'
import type { App } from '../../core/infra/ports.ts'
import type { Block } from '../../core/model/model.ts'
import { loadFeedWindow } from '../feed-window.ts'
import { rootsFor, rootsForMany } from './roots.ts'
import type { PageDeps } from './types.ts'

/**
 * zoom：**中心槽的「当前对象」从顶层块放宽为任意块**。
 *
 * ⚠️ 与「打开一个页」是**同一条规则的两个实例**：都是「容器 ＋ 它的 children」。
 *   所以这里不新增状态、不新增对象，也没有焦点栈：
 *   · 面包屑＝`kb.pathOf(当前对象)` 去掉末尾（**派生**：层级本来就来自 parent 链）；
 *   · 退回＝把当前对象换成祖先（与 zoom in **同一个动作**，只是目标不同）。
 * ⚠️ zoom **不跟随**左右槽（它们的内容显式钉住）。
 */
export function zoomCommands(d: PageDeps): Pick<App, 'zoomTo' | 'zoomOut'> {
  /**
   * 把中心槽指向任意块（**整库按 id 解析**，不只是顶层）。
   *
   * `feed` 只给**历史回放**用：它要还原「当时看的是日记流」这件事，而单看 id 分不出来。
   * 普通聚焦（块标 / 面包屑 / 引用）永远是 `feed = false`：**只装这一块**。
   */
  const open = (id: string, feed = false, restore?: 'saved' | 'none', done?: (committed: boolean) => void): void => {
    /**
     * **裸块不能直接当一屏**：按 id 预取只给块自己的行，`children` 是空的。
     * 先补子树再继续——否则正文只有根行，要等用户点一下正文才被别处的装载凑齐。
     * 放在「已经是这一根」的早退之前：早退的前提是这一屏已经装对了。
     */
    if (d.kb.needsDoc(id)) {
      d.loadDocThen([id], () => {
        if (d.kb.needsDoc(id)) {
          console.warn('[doc] load incomplete; skip this navigation:', id)
          done?.(false)
          return
        }
        open(id, feed, restore, done)
      })
      return
    }
    const b = d.kb.get(id)
    if (!b) {
      done?.(false)
      return
    }
    /**
     * **已经在「单块聚焦」这一块上 ⇒ 不再重装。**
     *
     * 重装会 `loadPage` + `focusFirstBlock`：DOM 整片换掉，屏幕上会闪一下，
     * 而落点、根集合、内容都没有任何变化 —— 用户再点一次块标时不该付这个代价。
     * 判据必须是「根只有一个且就是它」，不能用 activeId：日记流的 activeId
     * 也是今天那一块，但它是多段 feed，点块标正是要收成单日。
     */
    const roots = d.rootIds()
    if (!feed && !d.isFeedView() && roots.length === 1 && roots[0] === id) {
      done?.(true)
      return
    }

    d.flush()
    /**
     * **返回类目标用「最后位置」**：页／日记是「你去过的地方」，再打开它应该回到上次那里；
     * 普通块是「去这一块」，从它的顶部开始（`zoomOut` 显式传 `'saved'`）。
     * 入口已经明确给了 `restore` 就不覆盖（历史回放 / 面包屑 / 新建页）。
     */
    const mode =
      restore ?? (hasList(b, 'page') || isJournal(b) ? 'saved' : 'none')
    const commit = (navRoots: Block[], visible: readonly Block[], shells?: readonly ShellCol[]): void => {
      d.warmThen(
        visible,
        () => {
          const cur = d.kb.get(id)
          if (!cur) return
          if (!d.setActiveId(id, { feed, restore: mode })) return
          d.loadPage(navRoots, shells)
          d.refreshList()
          d.refreshTitle()
          d.saveNow()
          /**
           * **页不抢光标**：页是「去过的地方」。有保存位置时 `loadRoots` 已按它恢复
           * （只滚没点也没有光标；有光标位才恢复）；第一次打开（未访问、无保存位置）时也不该
           * 凭空造一个 —— 页根行是别名头下面的描述，落 offset 0 会贴着标题气口的 ＋，看起来像
           * 光标停进了 ＋／空行。普通块（块标／块引用里的块）仍落到块本身：去那一块就是去编辑它。
           */
          if (!hasList(cur, 'page')) d.focusFirstBlock()
        },
        done,
      )
    }
    if (feed && isJournal(b)) {
      const through = d.replayFeedThrough()
      loadFeedWindow(
        {
          entries: () => d.kb.journalFeedEntries(),
          load: (ids, then) => d.loadDocThen(ids, then),
          get: (bid) => d.kb.get(bid),
          geometry: d.feedGeometry,
        },
        { anchor: todayISO(), ...(through !== '' ? { through } : {}) },
        (r) => commit(rootsForMany(r.blocks.length > 0 ? r.blocks : [b]), r.blocks.length > 0 ? r.visible : [b], r.shells),
      )
    } else {
      const navRoots = rootsFor(b)
      commit(navRoots, navRoots)
    }
  }

  return {
    zoomTo: (id, feed, restore, done) => {
      /**
       * 叶子块也能 zoom：块视图**含块自身**，叶子就是「只看这一块」——
       * 若叶子不给 zoom，点击行为会**时 zoom 时不 zoom**，用户没法预测一次点击的结果。
       */
      open(id, feed === true, restore, done)
    },
    zoomOut: () => {
      const path = d.kb.pathOf(d.activeId())
      // 已经是最外层（页 / journal 本身就是顶层块）⇒ 没有可退的
      if (path.length <= 1) return
      // 退回祖先＝回到那个视图：用它的最后位置，而不是从顶部重开
      open(path[0]!.id, false, 'saved')
    },
  }
}
