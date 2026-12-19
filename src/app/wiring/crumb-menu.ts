/**
 * **面包屑分隔符的同级选择器**：`A › B` 里的 `›` 打开 A 的直接子块（B 的同级）。
 *
 * 入口只有这里一份：第二行光标路径（Chrome 直接监听）与行首上下文路径
 * （编辑器事件委托）都调到同一个 `open()`；弹层复用 `Layers.openMenu`，
 * 不另造菜单状态。选中项走统一「去那一块」：已装载就地定位，装载外才打开。
 */
import { blockLabel, isDeleted, openActionOf, type Block, type OpenAction } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { MemoryKb } from '../../core/kb/memory.ts'
import type { LibraryClient } from '../../core/storage/library-client.ts'
import { rowsToWorkspace } from '../../core/storage/db-rows.ts'
import { MENU_WIDTHS, type Layers, type Row } from '../../ui/overlay/layers.ts'

export interface CrumbMenuDeps {
  kb: MemoryKb
  getLibraryClient: () => LibraryClient | null
  layers: Layers
  find: (id: string) => Block | undefined
  /** 统一落点：就地定位成功返回 true；否则调用方再走 openBlock 路由 */
  goToBlock: (blockId: string, action: OpenAction) => void
  toast: (msg: string, kind?: 'info' | 'warn' | 'ok') => void
}

export function setupCrumbMenu(deps: CrumbMenuDeps) {
  /** 异步读同级时的代次：后一次点击作废前一次晚到的列表，别把旧父的兄弟盖到新菜单上 */
  let seq = 0

  const localChildren = (parentId: string): Block[] =>
    deps.kb.children(parentId).filter((b) => !isDeleted(b))

  /**
   * 部分装载时当前内存的 children 可能只是已装窗口；走库的「这一层全部子块」读面
   * （索引给顺序与软删，`blocks(ids)` 只读这些块自己的行，不展开子树），再优先用
   * 内存里的活块覆盖，避免把旧缓存显示在刚改过的块上。
   */
  const readRemoteChildren = async (parentId: string): Promise<Block[]> => {
    const client = deps.getLibraryClient()
    if (!client?.indexChildren || !client.blocks) throw new Error('siblings read unavailable')
    const index = await client.indexChildren(parentId)
    if (index.status !== 'ok') throw new Error(index.status === 'error' ? index.error : index.status)
    const ids = index.value.filter((row) => !row.hidden).map((row) => row.block)
    if (ids.length === 0) return []
    const raw = await client.blocks(ids)
    if (raw.status !== 'ok') throw new Error(raw.status === 'error' ? raw.error : raw.status)
    const remote = new Map(rowsToWorkspace(raw.value).blocks.map((b) => [b.id, b] as const))
    const out: Block[] = []
    for (const id of ids) {
      const local = deps.kb.get(id)
      const block = local && !isDeleted(local) ? local : remote.get(id)
      if (block && !isDeleted(block)) out.push(block)
    }
    return out
  }

  function open(parentId: string, nextId: string, anchor: DOMRect, trigger?: HTMLElement): void {
    const run = ++seq
    const show = (children: readonly Block[]): void => {
      if (run !== seq) return
      if (children.length === 0) {
        deps.toast(t('ui.crumb.noSiblings'), 'info')
        return
      }
      const rows: Row[] = children.map((b) => ({
        id: b.id,
        label: blockLabel(b, deps.find),
        ...(b.id === nextId ? { hint: t('ui.crumb.current') } : {}),
      }))
      deps.layers.openMenu({
        rows,
        anchor,
        ...(trigger?.isConnected ? { trigger } : {}),
        width: MENU_WIDTHS.compact,
        searchable: false,
        onPick: (row, mods) => {
          deps.goToBlock(row.id, openActionOf(mods))
        },
      })
    }

    if (!deps.kb.partial || deps.kb.childrenKnown(parentId)) {
      show(localChildren(parentId))
      return
    }
    void readRemoteChildren(parentId).then(show, (e) => {
      if (run !== seq) return
      console.warn('[crumb] read siblings failed:', e)
      deps.toast(t('ui.crumb.loadFailed'), 'warn')
    })
  }

  return { open }
}
