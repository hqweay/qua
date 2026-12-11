/**
 * **选项编辑器**：一个组件、两个视角。
 *
 * | 视角 | 谁用 | 看到什么 |
 * |---|---|---|
 * | 全量（`focusTag` 为空） | 属性定义页 | 这个属性的**所有**选项：改名、上下移、删除 |
 * | 本标签（`focusTag` 有值） | 标签的「标签属性」段 | 同一份**所有**选项（只读，外加新增） |
 *
 * 三条判据（为什么长这样）：
 *   · **选项是定义块 `_choices` 里的记录**：这里没有一份自己的列表，读写都落在定义块上；
 *     改名就是改记录、重排就是数组序、删除就是墓碑 —— 没有第二份账要同步。
 *   · **选项作用域已退役**：一条 select 只表达一个语义，选项默认全部可见；
 *     不同语义按标签新建不同属性。
 *   · **写入全部走命令**（注入的 `ChoiceActions`）：撤销/落盘只有一条路，
 *     组件不知道事务、也碰不到块。
 *
 * 输入框只在**失焦/Enter** 才提交：逐字符写会把 IME 的组合中间态写成正文。
 */
import { onCommitKeys } from './keys.ts'
import {
  allChoicesOf,
  choiceColorCss,
  choicesOf,
  propKindOf,
  uiPositionOf,
  type Block,
  type PropChoice,
  type UiPosition,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'
import { sectionInfo } from '../../view/info.ts'

/** 写入口（由装配层实现成命令；组件只声明「发生了什么」） */
export interface ChoiceActions {
  add: (defId: string, label: string) => void
  setLabel: (choiceId: string, label: string) => void
  move: (defId: string, choiceId: string, beforeId: string) => void
  /** 选项在块左侧的图标（空串＝无图标） */
  setIcon: (choiceId: string, icon: string) => void
  /** 写选项颜色（空串＝摘色，渲染中性） */
  setColor: (choiceId: string, color: string) => void
  /** 单值/多值（切回单值有「仍有块选了多个值」的守卫） */
  setCardinality: (defId: string, cardinality: 'one' | 'many') => void
  /** 定义块的快捷入口位置（block-left ＝ 块左侧图标；panel ＝ 只留属性卡） */
  setUiPosition: (defId: string, position: UiPosition) => void
  remove: (choiceId: string) => void
  /** 恢复一条被删的选项（撤墓碑；值一个字节不动） */
  restore: (choiceId: string) => void
  /** 只清零引用的已删除记录；返回 false 表示仍被使用 */
  purge: (choiceId: string) => void
  /** 仍有多少块的值指向它：UI 只给零引用的墓碑露彻底删除 */
  usage: (choiceId: string) => number
  /** 打开「仍在使用这一项的块」列表；给 trigger 复用同一颗按钮的 toggle */
  showUsers: (choiceId: string, trigger?: HTMLElement) => Promise<void>
}

export interface ChoicesEditorDeps {
  /** 定义块（活引用）；不在/不是 select ⇒ 什么都不画 */
  def: () => Block | undefined
  /** 标签视角的标签 id；空串 ＝ 全量视角（属性定义页） */
  focusTag: () => string
  write: ChoiceActions
  /** 标签显示名（`#名`；标签视角的抬头） */
  tagName: (id: string) => string
  /** 图标选择器（装配层开浮层；未接 ⇒ 图标只读） */
  pickIcon?: (
    anchor: DOMRect,
    current: string,
    onPick: (icon: string) => void,
    trigger?: HTMLElement,
    face?: { color: string; onColor: (color: string) => void; recentColors: () => readonly string[] },
  ) => void
  /** 最近自定义色（设备态），与块脸选择器共用同一份账本 */
  recentColors?: () => readonly string[]
}
export class ChoicesEditor {
  readonly root: HTMLElement
  private readonly deps: ChoicesEditorDeps

  constructor(deps: ChoicesEditorDeps) {
    this.deps = deps
    this.root = document.createElement('div')
    this.root.className = 'choices-editor'
    this.render()
  }

  render(): void {
    this.root.replaceChildren()
    const def = this.deps.def()
    if (!def || propKindOf(def) !== 'select') {
      delete this.root.dataset.defId
      return
    }
    this.root.dataset.defId = def.id
    const focusTag = this.deps.focusTag()
    const section = document.createElement('section')
    section.className = 'choices-section'

    const head = document.createElement('div')
    head.className = 'choices-head'
    const title = document.createElement('span')
    title.className = 'choices-title'
    title.textContent = t('ui.props.choice.title')
    head.appendChild(title)
    if (focusTag !== '') {
      const hint = document.createElement('span')
      hint.className = 'choices-hint'
      hint.textContent = t('ui.props.choice.tagHint', { tag: `#${this.deps.tagName(focusTag)}` })
      head.appendChild(hint)
    }
    section.appendChild(head)

    /**
     * **快捷入口位置**：只在属性定义页给（标签视角改的是全局定义，越权）。
     *
     * 勾上 ⇒ 这一条属性在每行的块标后画当前值的图标；不勾 ⇒ 有值时落在**块下属性行**。
     * 块属性卡里**仍然**能改，三者读同一份行派生、写同一条命令。
     *
     * **「允许多个值」不在这里**：基数轴推广到全 kind 之后，那个开关搬去了定义页的
     * 通用值配置段（`def-config-section.ts`），这一段只管 select 自己的版面。
     */
    if (focusTag === '') {
      const gutter = document.createElement('label')
      gutter.className = 'choices-gutter'
      // 文字（含解释 ⓘ）在左、开关在右——与定义页「允许多个值」同一形状（一行一个决定）。
      const labelText = document.createElement('span')
      labelText.className = 'choices-gutter-text'
      labelText.append(
        document.createTextNode(t('ui.props.choice.gutter')),
        sectionInfo(t('ui.props.choice.gutterTitle')),
      )
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.className = 'prop-check'
      box.dataset.choiceGutter = '1'
      box.checked = uiPositionOf(def) === 'block-left'
      box.addEventListener('change', () => {
        this.deps.write.setUiPosition(def.id, box.checked ? 'block-left' : 'panel')
        this.render()
      })
      gutter.append(labelText, box)
      section.appendChild(gutter)
    }

    const visible = choicesOf(def)
    if (visible.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'props-empty'
      empty.textContent = t('ui.props.choice.empty')
      section.appendChild(empty)
    }
    const list = document.createElement('div')
    list.className = 'choices-list'
    for (const [i, choice] of visible.entries()) list.appendChild(this.choiceItem(def, choice, i, visible, focusTag))
    section.appendChild(list)

    if (focusTag === '') {
      const deleted = this.deletedBlock(def)
      if (deleted) section.appendChild(deleted)
    }

    section.appendChild(this.addForm(def))
    this.root.appendChild(section)
  }

  /* ---------------------------------------------------------- 行 */

  /**
   * 一行选项。
   *
   * **标签视角只读**：选项对所有标签可见，改名/删除/排序是**属性定义页**的事；
   * 标签视角只保留新增（新增的选项同样对所有标签可见）。
   */
  private choiceItem(def: Block, choice: PropChoice, index: number, siblings: PropChoice[], focusTag: string): HTMLElement {
    const full = focusTag === ''
    const editable = full

    const item = document.createElement('div')
    item.className = 'choice-item'
    item.dataset.choiceId = choice.id

    const row = document.createElement('div')
    row.className = 'choice-row ui-row'

    const name = document.createElement('input')
    name.className = 'prop-input choice-name'
    name.value = choice.label.trim()
    name.placeholder = t('ui.props.choice.name')
    if (editable) {
      const commit = (): void => {
        const next = name.value.trim()
        if (next === '' || next === choice.label.trim()) {
          name.value = choice.label.trim()
          return
        }
        this.deps.write.setLabel(choice.id, next)
        this.render()
      }
      onCommitKeys(name, {
        stop: true,
        commit: () => {
          commit()
          name.blur()
        },
      })
      name.addEventListener('blur', commit)
    } else {
      name.readOnly = true
      name.tabIndex = -1
      name.classList.add('choice-name--static')
      name.dataset.tip = t('ui.props.choice.sharedReadonly')
    }

    const controls = document.createElement('span')
    controls.className = 'choice-controls'
    if (full) {
      const up = this.iconButton('↑', t('ui.props.choice.moveUp'), () => {
        if (index === 0) return
        const before = siblings[index - 1]
        if (before) {
          this.deps.write.move(def.id, choice.id, before.id)
          this.render()
        }
      })
      up.dataset.choiceMove = 'up'
      up.disabled = index === 0
      const down = this.iconButton('↓', t('ui.props.choice.moveDown'), () => {
        if (index >= siblings.length - 1) return
        const next = siblings[index + 2]
        this.deps.write.move(def.id, choice.id, next ? next.id : '')
        this.render()
      })
      down.dataset.choiceMove = 'down'
      down.disabled = index >= siblings.length - 1
      controls.append(up, down)
    }
    if (editable) {
      const del = this.iconButton('×', t('ui.props.choice.delete'), () => {
        this.deps.write.remove(choice.id)
        this.render()
      })
      del.dataset.choiceDelete = '1'
      controls.appendChild(del)
    }

    /**
     * **图标预览／入口**：这个值在块左侧长什么样。没有图标时画虚线框——
     * 它同时是「这里可以选一个图标」的可点提示。
     *
     * 图标集是 `view/icons.ts` 的一份数据；浮层由装配层开（`pickIcon`），
     * 组件只负责「点的是哪一行、选完写哪一格」。
     */
    const icon = choice.icon ?? ''
    const ico = document.createElement('button')
    ico.type = 'button'
    ico.className = 'choice-icon'
    ico.dataset.choiceIcon = '1'
    ico.dataset.tip = icon === '' ? t('ui.props.choice.pickIcon') : t('ui.props.choice.iconTitle')
    const tint = choiceColorCss(choice)
    if (tint) ico.style.setProperty('--value-c', tint)
    renderIcon(ico, icon, 'square-dashed', 'sm')
    if (editable && this.deps.pickIcon) {
      ico.addEventListener('click', (e) => {
        e.preventDefault()
        this.deps.pickIcon?.(
          ico.getBoundingClientRect(),
          icon,
          (next) => {
            this.deps.write.setIcon(choice.id, next)
            this.render()
          },
          ico,
          {
            color: choice.color ?? '',
            onColor: (color) => {
              this.deps.write.setColor(choice.id, color)
              this.render()
            },
            recentColors: () => this.deps.recentColors?.() ?? [],
          },
        )
      })
    } else {
      ico.disabled = true
    }

    row.append(ico, name, controls)
    item.appendChild(row)
    return item
  }

  private iconButton(text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'choice-x'
    b.dataset.tip = title
    b.textContent = text
    b.addEventListener('click', (e) => {
      e.preventDefault()
      onClick()
    })
    return b
  }

  /* ---------------------------------------------------------- 已删除（全量视角） */

  /**
   * **墓碑段**：删掉的选项仍留在数组里（`deleted: true`），这里把它们列出来，
   * 每条一个「恢复」。
   *
   * 为什么不做成「删了就消失」：值侧指向它的块一个字节都没动，用户需要一条路
   * 把名字找回来 —— 「删选项连值一起删」正是被这个需求反噬的。
   * 只在全量视角给：标签视角是只读派生面，删/恢复是属性定义页的事。
   */
  private deletedBlock(def: Block): HTMLElement | null {
    const gone = allChoicesOf(def).filter((c) => c.deleted === true)
    if (gone.length === 0) return null
    const box = document.createElement('div')
    box.className = 'choices-hidden choices-deleted'
    const head = document.createElement('div')
    head.className = 'choices-head'
    const title = document.createElement('span')
    title.className = 'choices-title'
    title.textContent = t('ui.props.choice.deletedSection')
    head.appendChild(title)
    box.appendChild(head)
    for (const choice of gone) {
      const row = document.createElement('div')
      row.className = 'choice-row ui-row'
      row.dataset.choiceId = choice.id
      row.dataset.choiceDeleted = '1'
      const name = document.createElement('span')
      name.className = 'choice-name choice-name--static'
      name.textContent = choice.label.trim() || choice.id.slice(-6)
      const used = this.deps.write.usage(choice.id)
      const restore = document.createElement('button')
      restore.type = 'button'
      restore.className = 'choice-restore'
      restore.dataset.choiceRestore = '1'
      restore.textContent = t('ui.props.choice.restore')
      restore.addEventListener('click', () => {
        this.deps.write.restore(choice.id)
        this.render()
      })
      row.append(name, restore)
      if (used !== 0) {
        const users = document.createElement('button')
        users.type = 'button'
        users.className = 'choice-users'
        users.dataset.choiceUsers = '1'
        users.dataset.tip = t('ui.props.choice.usersTitle')
        users.textContent =
          used < 0 ? t('ui.props.choice.checkUsers') : t('ui.props.choice.users', { count: String(used) })
        users.addEventListener('click', () => {
          void this.deps.write.showUsers(choice.id, users).then(() => this.render())
        })
        row.appendChild(users)
      }
      if (used === 0) {
        const purge = document.createElement('button')
        purge.type = 'button'
        purge.className = 'choice-purge'
        purge.dataset.choicePurge = '1'
        purge.dataset.tip = t('ui.props.choice.purge')
        purge.textContent = t('ui.props.choice.purge')
        purge.addEventListener('click', () => {
          this.deps.write.purge(choice.id)
          this.render()
        })
        row.appendChild(purge)
      }
      box.appendChild(row)
    }
    return box
  }

  /* ---------------------------------------------------------- 添加 */

  /**
   * 添加一行。
   *
   * **点击按钮与按 Enter 走同一条 `doAdd`**：只把按钮绑 click、表单只 `preventDefault`
   * 的话，Enter 会触发一次什么都没做的 submit（用户看到的是「按回车没反应」）。
   *
   * 新选项对所有标签可见（作用域已退役）——标签视角新增的也是全局选项。
   */
  private addForm(def: Block): HTMLElement {
    const form = document.createElement('form')
    form.className = 'choices-add'

    const input = document.createElement('input')
    input.className = 'prop-input choice-add-name'
    input.placeholder = t('ui.props.choice.addPlaceholder')

    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'choice-add ui-btn'
    add.textContent = t('ui.props.choice.addButton')

    const doAdd = (): void => {
      const name = input.value.trim()
      if (name === '') return
      this.deps.write.add(def.id, name)
      this.render()
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault()
      doAdd()
    })
    add.addEventListener('click', () => doAdd())
    onCommitKeys(input, { stop: true, commit: doAdd })
    form.append(input, add)
    return form
  }
}
