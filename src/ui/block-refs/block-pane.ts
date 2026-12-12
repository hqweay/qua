/**
 * **块预览的编辑器壳**：只守「容器与编辑器生命周期」，不管路径/上下文/head（归壳）。
 *
 * 一台 `EditableBlock` 跨目标复用：换目标只 `loadPage` 换根，不重建——
 * 重建一次就丢一次撤销栈与选区。建法与搜索右列 `PreviewPane` 同一份
 * （同一台组件、同一种 `ids` 过滤），这里不另写第二份编辑器装配。
 *
 * ⚠️ `mount()` 必须在容器接进文档**之后**调：`BlockEditor` 构造时量 DOM，
 * 游离容器上量错行高。挂载前 `load(id)` 只记目标，`mount` 时装上。
 */
import { flatten, isDeleted, type Block, type BlockStore } from '../../core/index.ts'
import type { BlockEditor, Run } from '../../view/editor/editor.ts'
import { EditableBlock } from '../block-ui/editable-block.ts'

export interface BlockPaneDeps {
  store: BlockStore
  /** 与正文同一个写事务入口（装配层给 `editorRun(run, slot.target)`） */
  write: Run
  /** 与正文同一份编辑器事件表（装配层的 `wireViewEditor(…, 'ref-peek', true)`） */
  wire: (editor: BlockEditor, change: (kind: string) => void) => void
  /** 预览里的编辑：落盘/刷角标（装配层与搜索预览同一组） */
  onChange: (kind: string) => void
  /** 获得焦点：装配层把活动编辑器切到这一台（`faceEditorSlot` 的一份） */
  onFocus: (editor: BlockEditor) => void
  /** 按 id 现读活块（`kb.get`）；判存在与软删都用它，不拷贝 */
  blockOf: (id: string) => Block | undefined
}

export class BlockPane {
  /** 容器（挂载后里面是 `EditableBlock` 的岛根）；路径行不归这里 */
  readonly el: HTMLElement
  private readonly deps: BlockPaneDeps
  /** 编辑器宿主（`EditableBlock` 把它装进岛根；不进 Tab 序——hover 加速器，点进去才编辑） */
  private readonly host: HTMLElement
  private component: EditableBlock | null = null
  private mounted = false
  private disposed = false
  /** 想装的目标（挂载前先记着）；空串＝还没要装哪一块 */
  private wantId = ''

  constructor(deps: BlockPaneDeps) {
    this.deps = deps
    this.el = document.createElement('div')
    this.el.className = 'block-peek-block'
    this.host = document.createElement('div')
    this.host.className = 'block-peek-editor'
    this.host.tabIndex = -1
  }

  /** 已经建起来的那台编辑器（判活动编辑器归属、块选区在不在用） */
  get editor(): BlockEditor | null {
    return this.component?.ed ?? null
  }

  /** 容器接进文档之后才建编辑器并装上记下的目标。幂等。 */
  mount(): void {
    if (this.mounted || this.disposed) return
    this.mounted = true
    const ed = this.ensureEditor()
    this.paint(ed)
  }

  /**
   * 换根到这块。挂载前只记目标（返回 false：还没装上）。
   * 目标不存在/已软删 ⇒ 清空画布返回 false——壳据此走失败/退场，不画空壳。
   */
  load(id: string): boolean {
    this.wantId = id
    if (!this.mounted || this.disposed) return false
    return this.paint(this.ensureEditor())
  }

  /** 把最后一笔推进模型（关闭前调；组合期在途的那一笔也算） */
  flush(): void {
    this.component?.flush()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.mounted = false
    const component = this.component
    this.component = null
    component?.dispose()
    component?.root.remove()
  }

  private ensureEditor(): BlockEditor {
    if (!this.component) {
      this.component = new EditableBlock({
        host: this.host,
        store: this.deps.store,
        write: this.deps.write,
        load: (ed, ids) => {
          if (!ed) return
          // 与预览子树无关的变化不重装：别处敲字不换掉预览的 DOM（`PreviewPane` 同一条）
          if (ids && ids.length > 0 && !ids.some((i) => flatten(ed.doc).some((b) => b.id === i))) return
          this.paint(ed)
        },
        // 预览根就是浮面的主语：不许删根（删了主语没了）；根内子块照常增删
        structuralScope: 'roots',
        allowRootRemove: false,
        wire: (editor, change) => this.deps.wire(editor, change),
        onChange: (kind) => this.deps.onChange(kind),
        onFocus: (editor) => this.deps.onFocus(editor),
      })
      this.el.appendChild(this.component.root)
    }
    return this.component.ed ?? this.component.ensureEditor()
  }

  /** 按当前记住的目标现读活块装载；折叠表每次重读（长期持旧引用会丢用户展开过的状态） */
  private paint(ed: BlockEditor): boolean {
    const block = this.wantId === '' ? undefined : this.deps.blockOf(this.wantId)
    if (!block || isDeleted(block)) {
      if (ed.doc.roots.length > 0) ed.loadPage({ roots: [], folded: ed.doc.folded })
      return false
    }
    ed.loadPage({ roots: [block], folded: ed.doc.folded })
    return true
  }
}
