/**
 * **块配置的段**（身份与归属的编辑体）：一套内容、两个宿主。
 *
 * 判据：块只有一份配置模型；「块配置弹窗」与「属性面板」不是两种配置，是同一个
 * 配置体的两个壳（瞬态锚定 vs 常驻停靠）。段在这里只长**内容与交互**——
 * 不变量（在列表里 ⇒ 至少有一个名字）、判据（拖拽重排喂借形借色、摘标签连带
 * 收正文露面、chip 名字可点＝打开它）只写这一份；每个宿主自己包 chrome
 * （弹窗的小节标题／面板的行标签）与「写完谁重画」（`ctx` 的写操作里带）。
 *
 * ⚠️ 段不认识宿主，也不直接发命令：写能力由 ctx 注入，装配层把命令面接进来。
 * ⚠️ 每次写操作后 ctx 会重画宿主 ⇒ 段内不要再自己重画（旧引用作废，读一律现取）。
 */
import {
  addAlias,
  addList,
  addressesOf,
  aliasesOf,
  canRemoveAlias,
  clickModsOf,
  COLOR_PROP,
  DISPLAY_PROP,
  displayNameOf,
  exclusiveTagOf,
  hasList,
  identityColorCss,
  normalizeAlias,
  prop,
  removeAlias,
  removeList,
  reorderAliases,
  whereOf,
  writeRename,
  type Block,
  type ClickMods,
  type Dangling,
  type DyePatch,
} from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { t } from '../../core/infra/msg.ts'
import { deferAliasGate } from '../../core/kb/alias-gate.ts'
import { renderIcon } from '../../view/icons.ts'
import { hasTagPayload } from '../../view/dnd.ts'
import { wireTagChipDrag } from '../../view/editor/field-affordance.ts'
import { onCommitKeys } from './keys.ts'
import type { Layers } from '../overlay/layers.ts'

export interface ConfigSectionsCtx {
  /** 读门面：查重（这个地址现在归谁）按名现取 */
  kb: KbClient
  /** 当前块的活引用（每次现取；撤销/换库后旧引用可能已经不在森林里） */
  block: () => Block | undefined
  /** 一次直写（名字／露面／显示）：撤销、落盘、重画都在宿主那条路上 */
  write: (mutate: () => void) => void
  /** 冲突/拒绝的提示（缺省时静默，不抛） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /** 短 id（悬空归属的显示） */
  shortId: (id: string) => string

  /* ---- 标签段：写走命令面，宿主接线（写完连重画一起） ---- */
  removeTag: (tagId: string) => void
  reorderTags: (orderedIds: string[]) => void
  /** 打开「选一个标签」浮层（可搜可新建）；缺省 ⇒ 「＋」不画 */
  pickTag?: (anchor: DOMRect, trigger: HTMLElement) => void

  /* ---- 归属段 ---- */
  removeBelong: (parentId: string) => void
  pruneBelongs: () => void
  /** 打开「选一个归属」浮层（候选＝页＋标签，只选已有）；缺省 ⇒ 「＋」不画 */
  pickBelong?: (anchor: DOMRect, trigger: HTMLElement) => void

  /* ---- 读（每次现取；归属随「父的露面」变，不能缓存） ---- */
  tags: () => readonly Block[]
  belongsTo: () => readonly Block[]
  belongsDangling: () => Dangling

  /** 打开一个指向某块的露面（chip 名字可点＝打开它，与正文 chip 同一契约） */
  openRef: (to: string, mods: ClickMods) => void

  /* ---- 脸（弹窗头部用；面板的脸行只作入口，走自己的路） ---- */
  /** 脸的写（命令面：撤销与落盘都在那条路上）；给了才画脸位 */
  setFace?: (patch: { icon?: string; color?: string }) => void
  /** 正文染色范围的写（命令面 `core.block/set-dye`：受影响子树的重画在那条路上） */
  setDye?: (patch: DyePatch) => void
  /** 源块级「引用者继承显示」（命令面：受影响引用子树的重画在那条路上） */
  setRefDisplayInherit: (on: boolean) => void
  /** 引用级「沿传递型引用展开」覆盖（`follow` = 跟随源块） */
  setRefDisplayFollow: (mode: 'follow' | 'on' | 'off') => void
  /** 最近自定义色（设备态）——色行的快捷段（记账归 `setFace` 一侧） */
  recentColors?: () => readonly string[]
  /** 浮层装配（脸选择器内嵌用——弹窗已经占着 popover 位） */
  layers?: Layers
}

/** chip 尾上的删除粒：标签、归属两段同形，只有文案与动作不同（声明段也用它） */
export function chipDel(title: string, onClick: () => void): HTMLButtonElement {
  const del = document.createElement('button')
  del.type = 'button'
  del.className = 'props-tag-x'
  del.dataset.tip = title
  del.setAttribute('aria-label', title)
  del.textContent = '×'
  del.addEventListener('click', onClick)
  return del
}

/**
 * **名字段内容**：别名行（改名字／拖排序／删除）＋ 添加表单。
 *
 * 判据：地址与描述是两件事——名字全局唯一、有顺序（首个是主名）；写入必须
 * 走与正文同一条路（撤销、落盘、重画都在 `ctx.write` 后面）。
 * 一格数据一格控件：名字＝输入框、顺序＝拖柄、存在＝删除；主名不是独立状态，
 * 只是排在第一位，所以「设主名」就是拖到首行，不另造一个动作。
 * `root` 是宿主里**跨重画存活**的祖先：重画后把焦点放回输入框要靠它现查。
 */
export function namesContent(ctx: ConfigSectionsCtx, root: HTMLElement): HTMLElement {
  const box = document.createElement('div')
  box.className = 'alias-section'
  const b = ctx.block()
  if (!b) return box
  const toast = (text: string, kind: 'ok' | 'warn' | 'info' = 'info'): void => ctx.toast?.(text, kind)
  const aliases = aliasesOf(b)

  const list = document.createElement('div')
  list.className = 'alias-list'
  /** 拖拽只在本次渲染的这一份列表里有效；宿主 id 挡住同屏的抽屉与弹窗互相吃 */
  let dragging: { hostId: string; name: string } | null = null
  for (const name of aliases) {
    const row = document.createElement('div')
    row.className = 'alias-row ui-row'
    row.dataset.aliasName = name
    if (name === aliases[0]) row.dataset.primary = '1'

    const grip = document.createElement('button')
    grip.type = 'button'
    grip.className = 'alias-drag'
    grip.draggable = true
    grip.dataset.aliasDrag = '1'
    grip.dataset.tip = t('ui.alias.drag')
    grip.setAttribute('aria-label', t('ui.alias.drag'))
    grip.textContent = '⠿'
    grip.addEventListener('dragstart', (e) => {
      dragging = { hostId: b.id, name }
      row.dataset.dragging = '1'
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', name)
      }
    })
    grip.addEventListener('dragend', () => {
      dragging = null
      delete row.dataset.dragging
    })
    row.appendChild(grip)

    const input = document.createElement('input')
    input.className = 'alias-name ui-field'
    input.value = name
    input.dataset.aliasRename = '1'
    input.spellcheck = false
    input.setAttribute('aria-label', t('ui.alias.rename'))
    input.dataset.tip = t('ui.alias.rename')
    /** Enter 与 blur 都提交：settled 让一次改名只写一笔 */
    let settled = false
    const commit = (): void => {
      if (settled) return
      const next = input.value.trim()
      if (next === '' || normalizeAlias(next) === normalizeAlias(name)) {
        input.value = name
        return
      }
      // 与「加别名」同一道闸：归属未核定 ⇒ 先问库，回来重放这次提交
      if (deferAliasGate(ctx.kb, next, () => commit())) return
      const state = ctx.kb.aliasState(next)
      if (state.kind === 'owned' && state.id !== b.id) {
        const holder = state.loaded ? ctx.kb.get(state.id) : undefined
        if (holder) toast(t('ui.toast.nameTaken', { name: next, where: whereOf(holder) }), 'warn')
        else toast(t('ui.toast.aliasUnloaded'), 'warn')
        input.value = name
        return
      }
      settled = true
      // 提交是离散动作：先交出焦点，重画闸门才不会把这一笔记成「欠一次画」
      input.blur()
      ctx.write(() => writeRename(b, name, next))
    }
    input.addEventListener('blur', commit)
    onCommitKeys(input, {
      commit,
      cancel: () => {
        input.value = name
        input.blur()
      },
      stop: true,
    })
    row.appendChild(input)

    const removable = canRemoveAlias(b)
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'alias-del'
    del.dataset.aliasRemove = '1'
    del.dataset.tip = removable ? t('ui.alias.remove') : t('ui.alias.needOne')
    del.textContent = '×'
    del.disabled = !removable
    del.addEventListener('click', () => {
      if (!canRemoveAlias(b)) {
        toast(t('ui.alias.needOne'), 'warn')
        return
      }
      ctx.write(() => removeAlias(b, name))
    })
    row.appendChild(del)
    list.appendChild(row)

    if (aliases.length >= 2) {
      // 悬停另一行 ⇒ 按指针在上半/下半把正在拖的那行挪到它前/后，实时预览落点
      row.addEventListener('dragover', (e) => {
        if (!dragging || dragging.hostId !== b.id || dragging.name === name) return
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
        const moving = list.querySelector<HTMLElement>('.alias-row[data-dragging]')
        if (!moving) return
        const rect = row.getBoundingClientRect()
        list.insertBefore(moving, e.clientY < rect.top + rect.height / 2 ? row : row.nextSibling)
      })
    }
  }
  // 落下＝按预览序整笔写回；reorderAliases 只许换序，集合不一致一个字节不写
  if (aliases.length >= 2) {
    list.addEventListener('dragover', (e) => {
      if (dragging?.hostId === b.id) e.preventDefault()
    })
    list.addEventListener('drop', (e) => {
      if (!dragging || dragging.hostId !== b.id) return
      e.preventDefault()
      const ordered = [...list.querySelectorAll<HTMLElement>('.alias-row[data-alias-name]')].map(
        (el) => el.dataset.aliasName!,
      )
      dragging = null
      ctx.write(() => reorderAliases(b, ordered))
    })
  }
  box.appendChild(list)

  /**
   * **加一个地址**。查重用的是三态归属（`aliasState`），不是「已装载的名字表」：
   * 名字可能属于一个还没装载的块，把它当「没有」写进来，就是把那一块的地址抢走
   * （`BlockAlias` 的主键会让这一行换主人，而那一块还在别处自称这个名字）。
   * 归属还没核定 ⇒ 先问一次库再重放这次提交。
   */
  const submitAlias = (name: string): void => {
    if (name === '') {
      toast(t('ui.alias.emptyName'), 'warn')
      return
    }
    // 同一块上已经有这个地址：`claimAlias` 会排除自己，`addAlias` 只会静默去重；
    // 这里显式提示，避免用户以为「加了但没反应」。
    if (addressesOf(b).includes(normalizeAlias(name))) {
      toast(t('ui.alias.exists'), 'info')
      return
    }
    if (deferAliasGate(ctx.kb, name, () => submitAlias(name))) return
    const state = ctx.kb.aliasState(name)
    if (state.kind === 'owned' && state.id !== b.id) {
      const holder = state.loaded ? ctx.kb.get(state.id) : undefined
      if (holder) toast(t('ui.toast.nameTaken', { name, where: whereOf(holder) }), 'warn')
      else toast(t('ui.toast.aliasUnloaded'), 'warn')
      return
    }
    // 加名是离散提交：先交出焦点，重画闸门才不会把这一笔记成「欠一次画」
    // （焦点一直留在输入框 ⇒ focusout 不来 ⇒ 抽屉里模型写了、屏幕不刷）
    input.blur()
    ctx.write(() => {
      addAlias(b, name)
      // 第一次得到名字 ⇒ 这一行默认显示名字（用户显式选过的显示模式不动）
      if (prop(b, DISPLAY_PROP) === undefined) {
        b.props = { ...(b.props ?? {}), [DISPLAY_PROP]: 'alias' }
      }
    })
    // 重画后把焦点放回输入框：连着加第二个名字时不用再点一次
    root.querySelector<HTMLInputElement>('.alias-input')?.focus()
  }
  // 与上面的别名行同一套语法：左槽占位（不放假拖柄）、输入框、右槽一枚 ＋
  const form = document.createElement('form')
  form.className = 'alias-add ui-row'
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    submitAlias(input.value.trim())
  })
  const spacer = document.createElement('span')
  spacer.className = 'alias-add-spacer'
  spacer.setAttribute('aria-hidden', 'true')
  const input = document.createElement('input')
  input.className = 'alias-input ui-field'
  input.placeholder = t('ui.alias.add')
  input.spellcheck = false
  const add = document.createElement('button')
  add.type = 'submit'
  add.className = 'alias-add-btn'
  add.dataset.tip = t('ui.alias.add')
  add.setAttribute('aria-label', t('ui.alias.add'))
  // 占位已经说了「添加别名」，右槽和上面的 × 同形：一枚图标，不再来一个文字按钮
  add.textContent = '+'
  form.append(spacer, input, add)
  box.appendChild(form)
  return box
}

/** 名字段的重绘焦点回调（弹窗的 `autofocus` 用）：光标进「添加别名」输入框 */
export function focusNamesInput(root: HTMLElement): void {
  root.querySelector<HTMLInputElement>('.alias-input')?.focus()
}

/**
 * **露面段内容**：page／tag 两个列表位，一行两枚**开关芯片**。
 *
 * 为什么不是勾选框竖排：这是两个**独立的两态**（这块作为页／作为标签），不是多选集合
 * ——一行放得下，状态交给形状与颜色（图标用全库同一份信号词汇：页=file、标签=hash；
 * 在列＝accent 按下态，不在＝中性），竖排勾选框是两行只装两个比特。
 * 不变量：在列表里 ⇒ 至少有一个名字。没有名字的打开请求在点击处拒绝，
 * 芯片自己没有本地态（active 永远从模型现读），被拒绝的点击不会留下假亮。
 */
export function listsContent(ctx: ConfigSectionsCtx): HTMLElement {
  const box = document.createElement('div')
  box.className = 'alias-checks'
  const b = ctx.block()
  if (!b) return box
  for (const list of ['page', 'tag'] as const) {
    const chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'alias-check ui-btn'
    chip.dataset.aliasList = list
    // 切换语义交给可访问性：按钮＋aria-pressed，读屏拿到的是状态不是死文本
    chip.setAttribute('aria-pressed', hasList(b, list) ? 'true' : 'false')
    if (hasList(b, list)) chip.dataset.active = '1'
    const ico = document.createElement('span')
    ico.className = 'alias-check-ico'
    renderIcon(ico, list === 'page' ? 'lucide:file' : 'lucide:hash', 'circle-help', 'sm')
    const text = document.createElement('span')
    text.textContent = t(list === 'page' ? 'ui.alias.pageList' : 'ui.alias.tagList')
    chip.append(ico, text)
    chip.addEventListener('click', () => {
      const turnOn = !hasList(b, list)
      if (turnOn && aliasesOf(b).length === 0) {
        // 不变量：在列表里 ⇒ 至少有一个名字。没有名字就拒绝进列表。
        ctx.toast?.(t('ui.alias.needName'), 'warn')
        return
      }
      /**
       * **仍有专属属性 ⇒ 先别摘 tag 露面**：摘掉后 `_exclusiveTo` 指向一个不再
       * 是标签的块，定义进入「归属无效」的悬空态。先提升/删除，再改身份。
       */
      if (!turnOn && list === 'tag') {
        const owned = ctx.kb.propDefs().filter((def) => exclusiveTagOf(def) === b.id).length
        if (owned > 0) {
          ctx.toast?.(t('ui.props.ownerTagDemoteBlocked', { count: String(owned) }), 'warn')
          return
        }
      }
      ctx.write(() => {
        if (turnOn) addList(b, list)
        else removeList(b, list)
      })
    })
    box.appendChild(chip)
  }
  return box
}

/** **显示模式段内容**：这一行的头显示别名还是正文。有别名才画（宿主把关）。 */
export function displayContent(ctx: ConfigSectionsCtx): HTMLElement {
  const group = document.createElement('div')
  group.className = 'alias-display'
  const b = ctx.block()
  if (!b) return group
  const current = prop<string>(b, DISPLAY_PROP) === 'text' ? 'text' : 'alias'
  for (const mode of ['alias', 'text'] as const) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'ui-btn'
    btn.dataset.aliasDisplay = mode
    if (mode === current) btn.dataset.active = '1'
    btn.textContent = t(mode === 'alias' ? 'ui.alias.showAlias' : 'ui.alias.showText')
    btn.addEventListener('click', () => {
      if (mode === current) return
      ctx.write(() => {
        b.props = { ...(b.props ?? {}), [DISPLAY_PROP]: mode }
      })
    })
    group.appendChild(btn)
  }
  return group
}

/**
 * **标签段内容**：`_tags` 的 chips ＋ 添加。
 *
 * 只读归属：正文里敲 `#名` 是提及（不写归属）；两者唯一的交叠是显示。
 * 摘标签不只删这一行：正文里那枚 `#名` 也要收掉（`ctx.removeTag` 的宿主路负责）。
 */
export function tagsContent(ctx: ConfigSectionsCtx): HTMLElement {
  const value = document.createElement('span')
  value.className = 'prop-value props-tag-value'
  const b = ctx.block()
  if (!b) return value
  const tags = ctx.tags()
  /**
   * **拖拽重排**（≥2 枚才有意义）：HTML5 DnD，拖动中实时搬 DOM 预览落点，
   * 落下后按 DOM 序整笔写回（只许换序，集合不一致整笔拒绝）。
   *
   * 为什么顺序是数据不是装饰：块标的借形/借色取「第一个」，顺序就是
   * 「谁是主标签」——它必须可编辑，否则读路径依赖一个用户改不了的隐藏序。
   */
  const hostId = b.id
  // 任意一枚都能拖去挂到别的块；同宿主的重排落点只在 ≥2 枚且有回调时接
  const reorderable = tags.length >= 2 && ctx.reorderTags !== undefined
  const draggingOf = (): HTMLElement | null => value.querySelector<HTMLElement>('.props-tag[data-dragging]')
  // 预览挪的是被拖节点本身；取消没有重画来收口 ⇒ dragend 时按起拖位还原（与行尾面同一口径）
  let homeChip: HTMLElement | null = null
  let homeNext: Node | null = null
  let landed = false
  for (const tag of tags) {
    const chip = document.createElement('span')
    chip.className = 'props-tag'
    chip.dataset.panelTagId = tag.id
    // 与行尾 chip 同一口径：显式配色才染色，未配色回落中性（见 blocks.css 的 `[data-panel-tag-id]`）
    const tagColor = prop<string>(tag, COLOR_PROP)
    if (tagColor !== undefined && tagColor !== '') {
      chip.style.setProperty('--chip-c', identityColorCss(tagColor))
      chip.style.setProperty('--chip-bg', identityColorCss(tagColor, 'soft'))
    }
    wireTagChipDrag(chip, hostId, tag.id, displayNameOf(tag))
    chip.addEventListener('dragstart', () => {
      homeChip = chip
      homeNext = chip.nextSibling
      landed = false
    })
    chip.addEventListener('dragend', () => {
      if (!landed && homeChip === chip && chip.parentNode) chip.parentNode.insertBefore(chip, homeNext)
      if (homeChip === chip) homeChip = null
    })
    if (reorderable) {
      // 悬停在另一枚 chip 上 ⇒ 按指针在前半/后半决定预览落点（挪的是正在拖的那枚）
      chip.addEventListener('dragover', (e) => {
        if (!hasTagPayload(e.dataTransfer)) return
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
        const dragging = draggingOf()
        if (!dragging) return
        if (dragging === chip) return
        const mid = chip.getBoundingClientRect().left + chip.offsetWidth / 2
        chip.parentNode?.insertBefore(dragging, e.clientX < mid ? chip : chip.nextSibling)
      })
    }
    const text = document.createElement('span')
    const name = displayNameOf(tag)
    text.textContent = name
    /**
     * **只有名字可点**，`×` 不在里面：一枚 chip 上两个命中区会互相抢 ——
     * 点「摘掉」时顺手把标签页也打开了是最烦的一种。摘除仍只有 `×` 一个入口。
     * 契约与正文 chip 相同（`data-ref-to`），所以「点名字＝打开它」只有一句话。
     */
    text.dataset.refTo = tag.id
    text.className = 'props-tag-name ui-ellipsis'
    text.dataset.tip = t('ui.chip.tagTitle', { label: name })
    text.addEventListener('click', (e) => ctx.openRef(tag.id, clickModsOf(e)))
    const del = chipDel(t('ui.props.tagRemove'), () => ctx.removeTag(tag.id))
    chip.append(text, del)
    value.appendChild(chip)
  }
  // 落下＝按预览序整笔写回；写失败（集合不一致）由重画恢复模型序，不留假预览
  if (reorderable) {
    value.addEventListener('dragover', (e) => e.preventDefault())
    value.addEventListener('drop', (e) => {
      if (!hasTagPayload(e.dataTransfer)) return
      // 外来的标签落进面板不是重排（序没变）：不接，交给外层落点处理
      if (!draggingOf()) return
      e.preventDefault()
      e.stopPropagation()
      landed = true
      const ids = [...value.querySelectorAll<HTMLElement>('.props-tag[data-panel-tag-id]')].map(
        (el) => el.dataset.panelTagId!,
      )
      ctx.reorderTags!(ids)
    })
  }
  // 与查询条件值位同一个手势：点开浮层选已有（可新建），而不是手打名字碰运气
  if (ctx.pickTag) {
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ghost props-tag-add'
    add.textContent = t('ui.props.tagAdd')
    add.addEventListener('click', () => ctx.pickTag!(add.getBoundingClientRect(), add))
    value.appendChild(add)
  }
  return value
}

/**
 * **归属段内容**：`_belongsTo` 的 chips ＋ 悬空清理 ＋ 添加。
 *
 * 与标签不是一回事：标签是分类（instance-of），归属是 filed-under；
 * 跨类的那条边只在这里看得见（归属树按露面筛子项）。
 */
export function belongsContent(ctx: ConfigSectionsCtx): HTMLElement {
  const value = document.createElement('span')
  value.className = 'prop-value props-tag-value'
  const b = ctx.block()
  if (!b) return value

  const chip = (id: string, text: string, title: string, dangling?: 'revivable' | 'gone'): HTMLElement => {
    const el = document.createElement('span')
    el.className = 'props-tag'
    el.dataset.belongsId = id
    if (dangling) el.dataset.dangling = dangling
    const t0 = document.createElement('span')
    t0.textContent = text
    t0.dataset.tip = title
    t0.className = 'ui-ellipsis'
    // 在场的上级才可点（名字＝打开它，与标签 chip 同一契约）；悬空的打不开，给说明就够
    if (!dangling) {
      t0.dataset.refTo = id
      t0.classList.add('props-tag-name')
      t0.addEventListener('click', (e) => ctx.openRef(id, clickModsOf(e)))
    }
    const del = chipDel(t('ui.belongs.remove'), () => ctx.removeBelong(id))
    el.append(t0, del)
    return el
  }

  for (const p of ctx.belongsTo()) {
    const n = displayNameOf(p).trim()
    value.appendChild(chip(p.id, n === '' ? ctx.shortId(p.id) : n, p.id))
  }
  const dangling = ctx.belongsDangling()
  for (const id of dangling.revivable) {
    value.appendChild(chip(id, `${ctx.shortId(id)}${t('ui.belongs.revivable')}`, t('ui.belongs.revivableHint'), 'revivable'))
  }
  for (const id of dangling.gone) {
    value.appendChild(chip(id, `${ctx.shortId(id)}${t('ui.belongs.deleted')}`, t('ui.belongs.deletedHint'), 'gone'))
  }
  if (dangling.gone.length > 0) {
    const prune = document.createElement('button')
    prune.type = 'button'
    prune.className = 'ghost'
    prune.dataset.pruneBelongs = '1'
    prune.textContent = t('ui.belongs.prune', { count: dangling.gone.length })
    prune.addEventListener('click', () => ctx.pruneBelongs())
    value.appendChild(prune)
  }

  if (ctx.pickBelong) {
    // 与查询条件值位同一个手势：点开浮层选已有（不存在的名字可新建），而不是手打名字碰运气
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'ghost props-belong-add'
    add.textContent = t('ui.belongs.add')
    add.addEventListener('click', () => ctx.pickBelong!(add.getBoundingClientRect(), add))
    value.appendChild(add)
  }
  return value
}
