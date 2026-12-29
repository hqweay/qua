/**
 * **值控件族**：按 kind 画一行值的编辑器（`makeCellEditor`）＋ 多值 chips ＋
 * ref 值的 inline 岛登记表。`properties.ts` 从这里再导出，**对外的符号名不变**
 * （表格格子与行内实例浮层照旧 import 那边）。
 *
 * 为什么单独一个文件：这一族已经被**三个表面**共用（属性面板、表格格子、行内浮层），
 * deps 缝（`CellEditorDeps`／`RefIslandDeps`）就是为共享专门设计的——
 * 面板行怎么排（`makeFieldRow`）与值控件长什么样（这一族）是两件事；
 * 录入契约也只有这一份：Enter/失焦提交一次（同值 0 op）、Esc 只在有草稿时回退不写
 * （无草稿放行给宿主收层）、非法数字回退已提交值并提示；表格跨格导航仍归 `bindCellKeys`。
 *
 * 岛登记表（`REF_ISLANDS`）键＝岛根元素：岛的编辑器要**等宿主挂进文档才建**、
 * 退役要退订 store——登记在元素上而不是面板字段里，行怎么重建都找得到自己那座岛。
 * 面板重建时的扫与退役走 `ensureRefIslandsIn`／`disposeRefIslandsIn` 两个入口。
 */
import {
  allowsMany,
  assetRefKindOf,
  choiceDisplayLabel,
  choiceColorCss,
  clickModsOf,
  identityColorCss,
  refViewOf,
  valueItemsOf,
  valueListOf,
  assetRefsOf,
  type Block,
  type BlockStore,
  type FieldRow,
} from '../../core/index.ts'
import { pickOne } from '../chrome/pick-one.ts'
import { dirPickButton, setDirPickLabel } from '../chrome/dir-pick.ts'
import type { BlockEditor, Run } from '../../view/editor/editor.ts'
import { keyLabel } from '../../core/infra/bindings.ts'
import { t } from '../../core/infra/msg.ts'
import { clipboardAssetFiles } from '../../view/clipboard-files.ts'
import { EDIT_ISLAND_ATTR } from '../../view/editor/block-dom.ts'
import { previewCover } from '../../view/editor/cover-preview.ts'
import { renderIcon } from '../../view/icons.ts'
import { EditableBlock } from './editable-block.ts'
import { chipDel } from './config-sections.ts'
import { onCommitKeys } from './keys.ts'
import { assetRefSummary, makeAssetThumb } from './asset-value.ts'
import {
  assetGalleryAppend,
  assetGalleryMove,
  assetGalleryRemove,
  galleryDropIndex,
  isImageAssetRow,
} from './asset-gallery.ts'
import { setAssetGalleryDragging } from './asset-drag.ts'
import { renderComputedValue } from './progress-value.ts'
import type { FieldRowDeps } from './properties.ts'


/** `datetime` 的值要能往返：导入数据可能带时区，原生控件只认本地 `YYYY-MM-DDTHH:mm` */
function localDateTimeInputValue(raw: string): string {
  if (raw.includes('T')) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) {
      const d = new Date(ms)
      const pad = (n: number): string => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00` : raw
}

/**
 * 值控件要的那一小撮能力：`ref` 要选择器与显示名，`select` 要标签名。
 *
 * 全都可以缺省：表格格子里没有属性区那套依赖时，控件退化成只读/短 id 显示，
 * 而不是「点了报错」。
 */
export type CellEditorDeps = Partial<
  Pick<
    FieldRowDeps,
    | 'pickRef'
    | 'pickChoice'
    | 'openDirMenu'
    | 'pickAsset'
    | 'ingestAssetFiles'
    | 'openAssetSource'
    | 'confirm'
    | 'toast'
    | 'refLabel'
    | 'tagName'
    | 'openRef'
    | 'activateAsset'
    | 'refIcon'
    | 'assetContextMenu'
  >
> & {
  /** ref 值 inline 岛的装配（缺省 ⇒ 该面永远画 chip）；见 `RefIslandDeps` */
  refIsland?: RefIslandDeps
}

/**
 * ref 值 inline 岛需要的装配（`EditableBlock` 的那一套，原样透传）。
 *
 * 岛是 `EditableBlock` 的又一个挂点（镜像/抬头/侧槽窗口/备注浮窗同一条装配线），
 * 三件套都在组件里：岛根断链、唯一重载路径、整份事件表。这里只递参数。
 */
export interface RefIslandDeps {
  store: BlockStore
  /** 写事务入口（见 `Run`）：编辑**直接写回目标块本体**——禁止拷贝语义 */
  write: Run
  /** 目标块解析（值存的是 id）；解析不到（悬空值）就不画岛 */
  blockOf: (id: string) => Block | undefined
  /** 与正文同一份事件表（装配层 `wireViewEditor` 的整份 viewEvents） */
  wire: (ed: BlockEditor, change: (kind: string) => void) => void
  /** 岛里的编辑：落盘、刷角标 */
  onChange: (kind: string) => void
  /** 获得焦点：装配层把「活动编辑器」切过来（键位走命令层，认的是它） */
  onFocus: (ed: BlockEditor) => void
}

/**
 * 活动岛登记表：键＝岛根元素，值＝建编辑器／退役两件收尾。
 *
 * 岛的编辑器要**等宿主挂进文档才建**（构造时量 DOM），退役要**退订 store**——
 * 这两件事的时机都归面板的一次重建（见 `PropertiesPanel.render()`），
 * 登记在元素上而不是面板字段里，行怎么重建都找得到自己那座岛。
 */
const REF_ISLANDS = new WeakMap<HTMLElement, { ensure: () => void; dispose: () => void }>()

/**
 * 表格格的资产控件：模型值从**外部**变了（撤销／另一面写入）而这一格仍持焦时，
 * 原地刷新控件。查询 `syncAssetCell`；不重建格子，焦点与 IME 都不动。
 */
const ASSET_CELL_SYNCS = new WeakMap<HTMLElement, (value: unknown) => void>()

/** 表格格把图片粘贴委托给格里的资产控件（焦点在格而不是控件上时也要接） */
const ASSET_PASTES = new WeakMap<HTMLElement, (files: File[]) => void>()

/**
 * ref 值行装目标块的正文（深度 1 的 inline 岛）。
 *
 * 三个口径都写在参数里：
 *   · **深度 1** ＝ `viewRootId`（目标的子树不归岛画——它们在大纲里本就有位置，
 *     岛里再展开是把一棵树画第二遍）＋ `embedBodies: false`（露面身体同样不展开，
 *     与镜像同一档构造性截断）；
 *   · **禁止拷贝语义** ＝ 编辑直接写回目标块本体（`write` 是装配层事务）；
 *   · `allowRootRemove: false`——岛绑定单一块，「值指向的块没了」走摘值/换目标，
 *     不是岛内删除键的职责。
 *
 * 自刷新与冻结都归 `EditableBlock`（唯一重载路径）；面板重建对它的
 * 保留/退役见 `PropertiesPanel` 的岛守卫（正被编辑的行整行保留）。
 */
function mountRefValueIsland(deps: RefIslandDeps, area: HTMLElement, targetId: string): void {
  const target = deps.blockOf(targetId)
  if (!target) return // 悬空值不画岛（读侧按悬空显示）
  // 岛根包着编辑器宿主（`EditableBlock` 构造时 root.appendChild(host)）：
  // 宿主必须是**新元素**，area 只当岛根的落点——同一个元素两头当，父子互包当场炸
  const host = document.createElement('div')
  // `inline-editor` 是既有的「裸正文」档（抬头/卡片格共用）：行 chrome 收掉、字号承容器——
  // 共用类名选择，不另写一份按容器的覆盖
  host.className = 'prop-ref-island inline-editor'
  const island = new EditableBlock({
    host,
    store: deps.store,
    write: deps.write,
    initialRoots: [target],
    viewRootId: target.id,
    embedBodies: false,
    structuralScope: 'roots',
    allowRootRemove: false,
    load: (ed, ids) => {
      if (!ed) return
      if (ids && !ids.includes(targetId)) return
      ed.reloadFromStore()
    },
    wire: deps.wire,
    onChange: deps.onChange,
    onFocus: deps.onFocus,
  })
  island.root.dataset.refTarget = targetId
  area.appendChild(island.root)
  REF_ISLANDS.set(island.root, {
    ensure: () => void island.ensureEditor(),
    dispose: () => island.dispose(),
  })
}

/**
 * 多值的**一枚 chip**：值文本 ＋ 摘除。
 *
 * 多值的读法一律从这里长出来（而不是各自拼字符串）：`asset` 用缩略图、
 * `select`／`ref`／`text`／`number` 用 chip —— 但「一格值是一个列表」这件事
 * 只有一种表达，写回时用 `valueListOf`／`valueItemsOf` 还原成数组，
 * **绝不 `String(value)`**（那会把 `a,b` 写回去，List 就退化成单值了）。
 */
function valueChips(
  items: readonly { text: string; refId?: string; icon?: string; color?: string; soft?: string }[],
  onRemove: (index: number) => void,
  opts: { onOpen?: (index: number, e: MouseEvent) => void } = {},
): HTMLElement {
  const box = document.createElement('div')
  box.className = 'prop-chips'
  box.dataset.propChips = '1'
  for (const [i, item] of items.entries()) {
    const chip = document.createElement('span')
    chip.className = 'prop-chip'
    chip.dataset.chip = '1'
    if (item.color) chip.style.setProperty('--value-c', item.color)
    if (item.soft) chip.style.setProperty('--chip-bg', item.soft)
    const body = document.createElement('span')
    body.className = 'prop-chip-text ui-ellipsis'
    if (item.icon !== undefined && item.icon !== '') {
      const ico = document.createElement('span')
      ico.className = 'prop-chip-ico'
      ico.setAttribute('aria-hidden', 'true')
      if (item.color) ico.style.setProperty('--value-c', item.color)
      renderIcon(ico, item.icon, 'circle', 'md')
      body.appendChild(ico)
    }
    const text = document.createElement('span')
    text.className = 'prop-chip-label ui-ellipsis'
    text.textContent = item.text
    body.appendChild(text)
    /**
     * 引用类的值本身是一枚**露面**：点名字＝打开目标（与正文引用、块下属性行同一条语义）。
     * 面板不在编辑器事件宿主里，所以这里显式调 `onOpen`；`data-ref-to` 仍留着，
     * 它是「指向某块」的语义标记，不是第二套跳转实现。
     */
    if (item.refId !== undefined && item.refId !== '') {
      body.dataset.refTo = item.refId
      body.classList.add('prop-chip-ref')
    }
    if (opts.onOpen) {
      body.classList.add('prop-chip-open')
      body.dataset.tip = t('ui.props.openRef')
      body.addEventListener('click', (e) => {
        e.stopPropagation()
        opts.onOpen!(i, e)
      })
    }
    const x = document.createElement('button')
    x.type = 'button'
    x.className = 'prop-chip-x'
    x.dataset.chipRemove = '1'
    x.dataset.tip = t('ui.props.multiRemove')
    x.textContent = '×'
    x.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onRemove(i)
    })
    chip.append(body, x)
    box.appendChild(chip)
  }
  return box
}

/** 多值的「追加一个」入口（`+`）：形状与定义页的「＋候选标签」同一枚，读者认得 */
function chipAddButton(title: string, onClick: (anchor: DOMRect) => void): HTMLButtonElement {
  const add = document.createElement('button')
  add.type = 'button'
  add.className = 'prop-chip-add'
  add.dataset.chipAdd = '1'
  add.dataset.tip = title
  add.textContent = '+'
  add.addEventListener('click', (e) => {
    e.preventDefault()
    onClick(add.getBoundingClientRect())
  })
  return add
}

/** 值控件画在哪：面板/抽屉给整宽富控件，表格格只给一行（格子定高，不被预览撑破） */
export type CellEditorSurface = 'panel' | 'cell'

/**
 * 表格修补用：这一格是资产控件 ⇒ 用模型值原地刷新它（不重建、不夺焦）。
 * 返回 false 表示不是资产格，调用方按原来的「正在打字不碰」处理。
 */
export function syncAssetCell(cell: HTMLElement, value: unknown): boolean {
  const box = cell.querySelector<HTMLElement>('.prop-asset')
  const sync = box ? ASSET_CELL_SYNCS.get(box) : undefined
  if (!sync) return false
  sync(value)
  return true
}

/**
 * 表格格收到图片粘贴时委托给格里的资产控件：焦点可能落在整格
 * （`tabindex=-1`）而不是控件本身，事件不会冒泡进 box 的监听。
 */
export function pasteAssetFiles(cell: HTMLElement, files: File[]): boolean {
  const box = cell.querySelector<HTMLElement>('.prop-asset')
  const paste = box ? ASSET_PASTES.get(box) : undefined
  if (!paste) return false
  paste(files)
  return true
}

/**
 * **图片属性的多图编辑器**（面板／抽屉／行下管理档／字段卡共用）。
 *
 * 值仍只有一份（`assetRefsOf` 读取的字符串或字符串数组），界面画成一排紧凑缩略图
 * 卡片：首张带「封面」角标，后面是虚线 `+` 添加卡片；空态是同形的轻量占位。
 * 单值定义永远只有一张：加图是替换；多值定义追加并按值序去重。
 */
function mountImageGallery(
  row: FieldRow,
  send: (v: unknown) => void,
  deps?: CellEditorDeps,
  ownerId?: string,
): HTMLElement {
  const isMany = row.cardinality === 'many' && allowsMany('asset')
  let refs = assetRefsOf(row.value)
  let dragState: { from: number; el: HTMLElement; landed: boolean } | null = null
  let ignoreClickUntil = 0

  const box = document.createElement('div')
  box.className = 'prop-asset prop-asset--gallery'
  box.dataset.assetEditor = '1'
  box.dataset.assetSurface = 'panel'
  box.dataset.assetMode = 'gallery'
  box.dataset.assetMany = isMany ? '1' : '0'
  const menuFace = deps?.openAssetSource !== undefined
  box.dataset.assetMenu = menuFace ? '1' : '0'
  box.tabIndex = -1

  const preview = document.createElement('div')
  preview.className = 'prop-asset-preview'
  const strip = document.createElement('div')
  strip.className = 'prop-asset-thumbs prop-asset-gallery'
  preview.appendChild(strip)

  const address = document.createElement('div')
  address.className = 'prop-asset-address'
  const lead = document.createElement('span')
  lead.className = 'prop-asset-lead'
  lead.setAttribute('aria-hidden', 'true')

  const input = document.createElement('input')
  input.className = 'prop-input prop-asset-input'
  input.type = 'text'
  input.spellcheck = false
  input.setAttribute('aria-label', t('ui.props.assetAddress'))

  const summary = document.createElement(menuFace ? 'span' : 'button') as HTMLElement & { type?: string }
  if (!menuFace) (summary as HTMLButtonElement).type = 'button'
  summary.className = 'prop-asset-summary ui-ellipsis ui-ellipsis-grow'
  summary.dataset.assetSummary = '1'
  summary.dataset.tip = menuFace ? t('ui.props.assetSourceHint', { key: keyLabel('mod+v') }) : t('ui.props.assetEditAddress')

  let editingAddress = false

  const sameRefs = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && a.every((x, i) => x === b[i])

  function paintAddress(): void {
    const has = refs.length > 0
    summary.textContent = has ? assetRefSummary(refs[0]!) : ''
    if (!isMany) input.value = refs[0] ?? ''
    else if (!editingAddress) input.value = ''
    summary.hidden = !has || isMany || editingAddress
    input.hidden = menuFace || (!isMany && !editingAddress && has)
    input.placeholder = t(isMany ? 'ui.props.assetAddPlaceholder' : 'ui.props.assetPlaceholder')
    renderIcon(lead, refs[0] && assetRefKindOf(refs[0]) === 'internal' ? 'lucide:file' : 'lucide:link', 'link', 'sm')
  }

  function showEditor(): void {
    if (menuFace) return
    editingAddress = true
    paintAddress()
    input.focus()
    input.select()
  }
  if (!menuFace) {
    summary.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      showEditor()
    })
  }

  function apply(value: unknown, opts?: { focusSummary?: boolean }): void {
    if (value === undefined || value === '' || assetRefsOf(value).length > 0) {
      syncFromModel(value, opts?.focusSummary === true)
    }
    send(value)
  }

  function syncFromModel(value: unknown, focusAfter = false): void {
    const next = assetRefsOf(value)
    if (sameRefs(next, refs)) return
    refs = next
    paintGallery()
    paintAddress()
    if (focusAfter) box.focus()
  }

  function requestRemove(index: number): void {
    const remove = (): void => {
      apply(assetGalleryRemove(refs, index, isMany ? 'many' : 'one').value)
    }
    const confirm = deps?.confirm
    if (!confirm) {
      remove()
      return
    }
    confirm({
      title: t('ui.props.assetRemoveTitle'),
      body: t('ui.props.assetRemoveBody'),
      confirmLabel: t('ui.props.assetRemoveApply'),
      danger: true,
      onConfirm: remove,
    })
  }

  function addHashes(hashes: readonly string[]): void {
    const clean = hashes.filter((ref) => ref !== '')
    if (clean.length === 0) return
    apply(assetGalleryAppend(refs, clean, isMany ? 'many' : 'one').value, { focusSummary: true })
  }

  function addFiles(files: File[]): void {
    const ingest = deps?.ingestAssetFiles
    if (!ingest || files.length === 0) return
    if (!isMany && files.length > 1) deps?.toast?.(t('ui.props.assetSingleOnly'), 'info')
    const picked = isMany ? files : files.slice(0, 1)
    ingest(picked, (hashes) => addHashes(hashes))
  }

  function openSourceAdd(trigger: HTMLElement): void {
    const open = deps?.openAssetSource
    if (!open) {
      const pick = deps?.pickAsset
      if (pick) pick((hashes) => addHashes(hashes), { multiple: isMany })
      return
    }
    open({
      trigger,
      many: isMany,
      hasValue: refs.length > 0,
      ...(deps.pickAsset ? { pick: deps.pickAsset } : {}),
      ...(deps.ingestAssetFiles ? { onFiles: addFiles } : {}),
      onAdd: (incoming) => addHashes(incoming),
    })
  }

  /**
   * 拖拽落点归 **strip 容器**，不挂在每枚缩略图上。
   * 拖动中源节点会移到指针下——继续让源节点接 dragover 且不 preventDefault，
   * 浏览器会判定不可放置，松手只来 dragend、没有 drop（拖到首位必现）。
   * 容器一直稳定在场（只换子节点），所以 dragover/drop 都放这里，始终允许放置。
   */
  strip.addEventListener('dragover', (e) => {
    const state = dragState
    if (!state) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    const thumbs = [...strip.querySelectorAll<HTMLElement>(':scope > .prop-asset-thumb[data-asset-ref]')]
    const from = thumbs.indexOf(state.el)
    if (from < 0) return
    const to = galleryDropIndex(
      thumbs.map((t) => t.getBoundingClientRect()),
      { x: e.clientX, y: e.clientY },
      from,
    )
    const others = thumbs.filter((t) => t !== state.el)
    strip.insertBefore(
      state.el,
      others[to] ?? strip.querySelector<HTMLElement>(':scope > .prop-asset-add'),
    )
    const first = (strip.firstElementChild as HTMLElement | null)?.dataset.assetRef ?? ''
    if (ownerId && first) previewCover(ownerId, row.propId, first)
  })
  strip.addEventListener('drop', (e) => {
    const state = dragState
    if (!state) return
    e.preventDefault()
    e.stopPropagation()
    state.landed = true
    delete state.el.dataset.assetDragging
    const thumbs = [...strip.querySelectorAll<HTMLElement>(':scope > .prop-asset-thumb[data-asset-ref]')]
    const to = thumbs.indexOf(state.el)
    dragState = null
    setAssetGalleryDragging(false)
    if (to >= 0 && to !== state.from) apply(assetGalleryMove(refs, state.from, to, 'many').value)
    if (ownerId) previewCover(ownerId, row.propId)
  })

  function paintGallery(): void {
    dragState = null
    const reorderable = isMany && refs.length > 1
    box.dataset.assetReorder = reorderable ? '1' : '0'
    strip.replaceChildren()
    refs.forEach((ref, index) => {
      const thumb = makeAssetThumb(ref, {
        size: 'panel',
        primary: index === 0,
        onRemove: () => requestRemove(index),
      })
      thumb.classList.add('prop-asset-thumb--gallery')
      thumb.dataset.valueIndex = String(index)
      if (deps?.activateAsset) {
        thumb.dataset.assetOpen = '1'
        thumb.tabIndex = 0
        thumb.setAttribute('role', 'button')
        thumb.setAttribute(
          'aria-label',
          reorderable ? `${t('ui.props.assetOpen')}；${t('ui.props.assetDragSort')}` : t('ui.props.assetOpen'),
        )
        const activate = (e: Event): void => {
          if (performance.now() < ignoreClickUntil) return
          e.stopPropagation()
          deps.activateAsset!(ref, row.label)
        }
        thumb.addEventListener('click', activate)
        thumb.addEventListener('keydown', (e) => {
          if (e.target !== thumb) return
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          activate(e)
        })
      }
      if (ownerId && isImageAssetRow(row) && deps?.assetContextMenu) {
        thumb.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          event.stopPropagation()
          deps.assetContextMenu?.(ownerId, row.propId, ref, thumb)
        })
      }
      if (reorderable) {
        thumb.draggable = true
        thumb.dataset.assetDrag = '1'
        thumb.addEventListener('dragstart', (e) => {
          dragState = { from: index, el: thumb, landed: false }
          ignoreClickUntil = performance.now() + 300
          thumb.dataset.assetDragging = '1'
          setAssetGalleryDragging(true)
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', ref)
          }
        })
        thumb.addEventListener('dragend', () => {
          delete thumb.dataset.assetDragging
          setAssetGalleryDragging(false)
          const state = dragState
          if (!state || state.el !== thumb) return
          dragState = null
          if (!state.landed) paintGallery()
          if (ownerId) previewCover(ownerId, row.propId)
        })
      }
      strip.appendChild(thumb)
    })

    const add = document.createElement('button')
    add.type = 'button'
    add.className = `prop-asset-add prop-asset-pick${refs.length === 0 ? ' prop-asset-add--empty' : ''}`
    add.dataset.assetPick = '1'
    const addTip = t(
      refs.length === 0 ? 'ui.props.assetEmpty' : isMany ? 'ui.props.assetAddCard' : 'ui.props.assetSourceReplace',
    )
    add.dataset.tip = addTip
    add.setAttribute('aria-label', addTip)
    if (refs.length === 0) {
      renderIcon(add, 'lucide:image-plus', 'image-plus', 'sm')
      const label = document.createElement('span')
      label.className = 'prop-asset-add-label ui-ellipsis'
      label.textContent = t('ui.props.assetEmpty')
      add.appendChild(label)
    } else {
      renderIcon(add, 'lucide:plus', 'plus', 'sm')
    }
    add.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      openSourceAdd(add)
    })
    strip.appendChild(add)
  }

  input.addEventListener('change', () => {
    const next = input.value.trim()
    if (isMany) {
      if (next === '') return
      input.value = ''
      apply(assetGalleryAppend(refs, [next], 'many').value, { focusSummary: true })
      return
    }
    if (next === '') {
      apply(undefined)
      return
    }
    editingAddress = false
    apply(next)
  })
  input.addEventListener('blur', () => {
    if (!editingAddress) return
    editingAddress = false
    paintAddress()
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      input.blur()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      editingAddress = false
      input.value = isMany ? '' : (refs[0] ?? '')
      paintAddress()
    }
  })

  if (deps?.ingestAssetFiles) {
    box.addEventListener('paste', (e) => {
      const files = clipboardAssetFiles(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      addFiles(files)
    })
    const filesOnly = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    box.addEventListener('dragover', (e) => {
      if (!filesOnly(e)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      box.dataset.drop = '1'
    })
    box.addEventListener('dragleave', (e) => {
      const next = e.relatedTarget
      if (next instanceof Node && box.contains(next)) return
      delete box.dataset.drop
    })
    box.addEventListener('drop', (e) => {
      if (!filesOnly(e)) return
      e.preventDefault()
      e.stopPropagation()
      delete box.dataset.drop
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length > 0) addFiles(files)
    })
  }
  ASSET_CELL_SYNCS.set(box, syncFromModel)
  ASSET_PASTES.set(box, addFiles)

  address.append(lead, summary, input)
  box.append(preview, address)
  paintGallery()
  paintAddress()
  return box
}

/**
 * 一行值的编辑器（按 kind）。返回控件元素。
 *
 * `ref` 与其它类型不同：它不是「输入一个值」，而是**选一个块**。
 * 所以它需要 deps（弹选择器、解析显示名），不能只靠 `commit`。
 *
 * ⚠️ **属性区与表格单元格共用这一份**：两处各写一套控件，迟早出现
 *    「面板里 Enter 能提交、表格里不能」这种只在某处复现的分叉。
 *
 * 多值（`many`）也在这里：它是**值的形状**（一格是一个列表），不是某一种 kind 的脾气
 * —— 所以 `text`／`number`／`select`／`ref`／`asset` 各自有控件，但共用「chips ＋ 追加」
 * 这一副形状与「写回整份数组」这一条写路径。
 */
export function makeCellEditor(
  row: FieldRow,
  commit: (v: unknown) => void,
  deps?: CellEditorDeps,
  owner?: Block,
  surface: CellEditorSurface = 'panel',
): HTMLElement {
  /**
   * **汇总值只读**：`_rollup` 是来源轴的派生成员（读时算、不落盘），没有「写这一格」
   * 这回事——给一个能改的控件就是第二个真相。三个宿主（面板／表格／行内浮层）共用
   * 这一份只读件；条与分数的画法也只有这一份。
   */
  if (row.rollup || row.formula) return renderComputedValue(row)
  const kind = row.kind
  /**
   * **同一个值不重复提交**。
   *
   * 控件会给两条提交路径：`change`（失焦/选择）与 Enter（表格里显式派一次 `change`）。
   * 用键盘在输入框里敲完直接 Enter 时两条都会走到 —— 第二次提交的值与第一次相同，
   * 于是产出一次「零 op 的事务」，把 `lastOps` 冲成空数组：
   * 账面上「改了却没写」，而实际写了。这里按**控件自己记住的最后一个值**去重。
   */
  let last: unknown = row.value
  const same = (a: unknown, b: unknown): boolean => {
    // 多值的「同一个值」是**同样的数组**（引用比较恒不等 ⇒ 每次重画都多一笔零 op 事务）
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i])
    const ea = a === undefined || a === null || a === ''
    const eb = b === undefined || b === null || b === ''
    if (ea && eb) return true
    return a === b
  }
  const send = (v: unknown): void => {
    if (same(last, v)) return
    last = v
    commit(v)
  }
  if (kind === 'checkbox') {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'prop-check'
    /**
     * **三态**：有槽没勾（`false`）与没有这一槽（`undefined`）是两件事 ——
     * 「是任务但没填」与「不是任务」在待办条件里分得开，靠的就是这两位。
     * 浏览器只能画两态 ⇒ 用 `indeterminate` 把「没有值」画出来。
     */
    box.checked = row.value === true
    box.indeterminate = row.value === undefined || row.value === null
    box.addEventListener('change', () => send(box.checked))
    /**
     * **格子里要有字**：勾选框是**值**的控件，而这一格读起来是「谁 · 什么值」。
     * 只画一个方框时，表格列里看见的是「□ □」、看板列头看见的是 `false`／`true` ——
     * 读者得先知道方框属于哪个字段才认得出它。
     *
     * 所以二元值给一段**只读**的说明文字（「已完成／未完成」），它不参与编辑：
     * 改值仍然只有方框这一处。没有值（`undefined`）时不给字——那正是「未填」。
     */
    if (row.value === true || row.value === false) {
      const l = document.createElement('label')
      l.className = 'prop-check-row'
      const text = document.createElement('span')
      text.className = 'prop-check-text'
      text.textContent = row.value === true ? t('ui.props.checkboxOn') : t('ui.props.checkboxOff')
      l.append(box, text)
      return l
    }
    return box
  }
  /**
   * **这一格是不是多值**（`_cardinality: 'many'` ＋ 注册表说这个 kind 允许多值）。
   *
   * 两个条件都要：注册表是写路径的闸，控制面不该比它更宽 —— 坏数据里
   * `checkbox + many` 不该画出 chips（那会让用户以为这种形态是合法的）。
   */
  const many = row.cardinality === 'many' && allowsMany(kind)
  /**
   * `ref`：显示目标的名字，点一下换目标。
   *
   * ⚠️ **不提供手打 id 的输入框**：32 位 hex 没人记得住，让它可编辑等于让人拼手速。
   *    值的形状仍然是「一个块 id」（模型层不变），只是入口换成了选择器。
   *
   * **带修饰键 ⇒ 去那个块**（不带＝换目标）。这一支与正文引用同一份语义：
   * `openRef` 把 mods 原样交给 `openActionOf`（⇧ 右槽／⌘ 新 tab／⌥ 看属性），
   * 这里不发明第二套「哪个键去哪儿」。编辑面（面板／表格）的主动作仍是换值——
   * 阅读面（块下行）反过来：点值就跳，见 `props-line.ts`。
   *
   * ⚠️ **多值时不换成「换目标」语义**：一串引用里换成「点一下把整串换成一个」
   *    是破坏性动作。多值时值本身是阅读面（chip 可点），编辑走 `×` 摘除与 `+` 追加，
   *    每次追加写回**整份数组**。
   */
  if (kind === 'ref') {
    if (many) {
      const ids = valueListOf(row.value)
      /**
       * 空多值与单值 ref 同一副脸：值列里一枚「待填」按钮，点开选第一个目标（追加成数组）。
       * 此前空态只有一枚裸 `+`，与单值空行的「待填」不是一个语言。
       */
      if (ids.length === 0 && deps?.pickRef && owner) {
        const pick = deps.pickRef
        const wrap = document.createElement('span')
        wrap.className = 'prop-ref-value'
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'prop-input prop-ref'
        btn.dataset.refId = ''
        btn.dataset.tip = t('ui.props.pickRef')
        const name = document.createElement('span')
        name.className = 'prop-ref-name ui-ellipsis'
        name.textContent = t('ui.props.pending')
        btn.appendChild(name)
        btn.addEventListener('click', () => {
          pick(owner, row.propId, '', (targetId) => {
            if (targetId !== '') send([targetId])
          }, btn.getBoundingClientRect(), btn)
        })
        wrap.appendChild(btn)
        return wrap
      }
      const box = document.createElement('div')
      box.className = 'prop-multi-value'
      box.dataset.propMulti = '1'
      if (deps?.refIsland !== undefined && refViewOf(row.def) === 'inline') {
        // **inline 看法的多值**：每个值一台岛（目标正文就地编辑，写回各自源块）。
        // 值层不变——仍是整份 id 数组：摘除写回数组、追加走选择器，岛只是值的看法。
        // 抽屉的一个属性就那么几个值，逐台岛的账付得起；表格不传岛 deps，照旧 chips。
        for (const id of ids) {
          const item = document.createElement('span')
          item.className = 'prop-ref-item'
          mountRefValueIsland(deps.refIsland, item, id)
          item.appendChild(chipDel(t('ui.props.multiRemove'), () => {
            const next = ids.filter((x) => x !== id)
            send(next.length === 0 ? undefined : next)
          }))
          box.appendChild(item)
        }
      } else {
        box.appendChild(
          valueChips(
            ids.map((id) => ({ text: deps?.refLabel?.(id) ?? id, refId: id, icon: deps?.refIcon?.(id) })),
            (i) => {
              const next = ids.filter((_, j) => j !== i)
              send(next.length === 0 ? undefined : next)
            },
            deps?.openRef ? { onOpen: (i, e) => deps.openRef!(ids[i]!, clickModsOf(e)) } : {},
          ),
        )
      }
      if (deps?.pickRef && owner) {
        const pick = deps.pickRef
        box.appendChild(
          chipAddButton(t('ui.props.refAdd'), (anchor) => {
            pick(owner, row.propId, '', (targetId) => {
              if (targetId === '' || ids.includes(targetId)) return
              send([...ids, targetId])
            }, anchor)
          }),
        )
      }
      return box
    }
    if (deps?.pickRef && owner) {
      const pick = deps.pickRef
      const current = row.value === undefined || row.value === null ? '' : String(row.value)
      const wrap = document.createElement('span')
      wrap.className = 'prop-ref-value'

      /** 换目标退成一枚尾键——「看它/编辑它」与「换它」是两件事，不能挤在同一个点击上 */
      const changeKey = (): HTMLElement => {
        const change = document.createElement('button')
        change.type = 'button'
        change.className = 'prop-ref-change'
        change.dataset.tip = t('ui.props.refChange')
        change.setAttribute('aria-label', t('ui.props.refChange'))
        renderIcon(change, 'lucide:pencil', 'pencil', 'sm')
        change.addEventListener('click', (e) => {
          e.stopPropagation()
          pick(
            owner,
            row.propId,
            current,
            (targetId) => send(targetId === '' ? undefined : targetId),
            change.getBoundingClientRect(),
            change,
          )
        })
        return change
      }

      const islandDeps = deps.refIsland
      if (islandDeps && current !== '' && refViewOf(row.def) === 'inline') {
        // **inline 看法**：值行直接装目标块的正文（深度 1，装配见 `mountRefValueIsland`）。
        // 看法是 opt-in（缺省 chip）；正被编辑的行整行冻结（见 `PropertiesPanel.render()`），
        // 不会走到这里重造。
        mountRefValueIsland(islandDeps, wrap, current)
      } else {
        /**
         * **值本身是阅读面**：点名字＝打开目标（带修饰键走同一份 `openRef` 路由）。
         */
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'prop-input prop-ref'
        btn.dataset.refId = current
        btn.dataset.tip = current === '' ? t('ui.props.pickRef') : t('ui.props.refOpenHint')
        const icon = current === '' ? undefined : deps.refIcon?.(current)
        if (icon !== undefined && icon !== '') {
          const ico = document.createElement('span')
          ico.className = 'prop-ref-ico'
          ico.setAttribute('aria-hidden', 'true')
          renderIcon(ico, icon, 'circle', 'md')
          btn.appendChild(ico)
        }
        const name = document.createElement('span')
        name.className = 'prop-ref-name ui-ellipsis'
        name.textContent = current === '' ? t('ui.props.pending') : (deps.refLabel?.(current) ?? current)
        btn.appendChild(name)
        btn.addEventListener('click', (e) => {
          if (current !== '' && deps.openRef) {
            deps.openRef(current, clickModsOf(e))
            return
          }
          pick(owner, row.propId, current, (targetId) => send(targetId === '' ? undefined : targetId), btn.getBoundingClientRect(), btn)
        })
        wrap.appendChild(btn)
      }
      if (current !== '') wrap.appendChild(changeKey())
      return wrap
    }
  }
  if (kind === 'select' && many) {
    /**
     * 多值：**每一项一枚 chip**，`×` 摘这一项、`+` 开多选浮层。
     *
     * 此前是一颗「a、b」按钮：它把「一格有多个值」压成一句话，读者分不清
     * 哪些是可摘的项、也点不到其中某一个。chips 与 `asset` 的缩略图同一档 —— 都是
     * 「一格值是一个列表」的露面。
     *
     * 写回的是**整份数组**，与单选同一条 `set-value` 命令；每次勾选一次撤销。
     * 顺序按选项序（`currentChoiceIds`，与标签逐项对齐），摘除按 **id** 而不是按下标猜。
     */
    const ids = row.currentChoiceIds ?? valueListOf(row.value)
    const labels = row.currentChoiceLabels ?? []
    const iconOf = new Map((row.choices ?? []).map((c) => [c.id, c.icon]))
    const colorOf = new Map((row.choices ?? []).map((c) => [c.id, choiceColorCss(c)]))
    const softOf = new Map(
      (row.choices ?? []).map((c) => [c.id, c.color !== undefined ? identityColorCss(c.color, 'soft') : undefined]),
    )
    /**
     * 空多选与单选同一副脸：值列里一枚「待填 ▾」按钮点开多选菜单（有值后才换成 chips＋`+`）。
     * 差别只在基数，空态不该是两种语言——裸 `+` 既不说「待填」，也不占值列该占的那一格。
     */
    if (ids.length === 0 && deps?.pickChoice && owner) {
      const pick = deps.pickChoice
      const box = document.createElement('span')
      box.className = 'prop-pick'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'prop-input prop-select-pick'
      btn.dataset.tip = t('ui.props.pickChoiceMulti')
      const emptyLabel = document.createElement('span')
      emptyLabel.className = 'prop-select-label ui-ellipsis'
      emptyLabel.textContent = t('ui.props.pending')
      btn.appendChild(emptyLabel)
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        pick(owner, row.propId, ids, (next) => send(next.length === 0 ? undefined : next), btn.getBoundingClientRect())
      })
      box.appendChild(btn)
      return box
    }
    const box = document.createElement('div')
    box.className = 'prop-multi-value'
    box.dataset.propMulti = '1'
    box.appendChild(
      valueChips(
        ids.map((id, i) => ({
          text: labels[i] ?? t('ui.props.choice.deleted'),
          icon: iconOf.get(id),
          color: colorOf.get(id),
          soft: softOf.get(id),
        })),
        (i) => {
          const next = ids.filter((_, j) => j !== i)
          send(next.length === 0 ? undefined : next)
        },
      ),
    )
    if (deps?.pickChoice && owner) {
      const pick = deps.pickChoice
      box.appendChild(
        chipAddButton(t('ui.props.pickChoiceMulti'), (anchor) => {
          pick(owner, row.propId, ids, (next) => send(next.length === 0 ? undefined : next), anchor)
        }),
      )
    }
    return box
  }
  if (kind === 'select') {
    const choices = row.choices ?? []
    const current = row.value === undefined || row.value === null ? '' : String(row.value)
    const chosen = choices.find((c) => c.id === current)
    const currentLabel =
      current === ''
        ? t('ui.props.pending')
        : row.currentChoiceDeleted
          ? t('ui.props.choice.deletedNamed', { label: row.currentChoiceLabel ?? current })
          : (row.currentChoiceLabel ?? chosen?.label ?? current)
    if (deps?.pickChoice && owner) {
      const box = document.createElement('span')
      box.className = 'prop-pick'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'prop-input prop-select-pick'
      btn.dataset.tip = t('ui.props.pickChoice')
      const label = document.createElement('span')
      label.className = 'prop-select-label ui-ellipsis'
      label.textContent = currentLabel
      btn.appendChild(label)
      if (chosen?.color !== undefined) btn.style.setProperty('--chip-bg', identityColorCss(chosen.color, 'soft'))
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        deps.pickChoice!(owner, row.propId, current, (v) => send(v === '' ? undefined : v), btn.getBoundingClientRect(), btn)
      })
      box.appendChild(btn)
      if (current !== '') {
        const clear = document.createElement('button')
        clear.type = 'button'
        clear.className = 'prop-chip-x'
        clear.dataset.tip = t('ui.props.multiRemove')
        clear.textContent = '×'
        clear.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          send(undefined)
        })
        box.appendChild(clear)
      }
      return box
    }
    /**
     * 没有建选项能力的宿主（pickChoice 缺席）退到目录菜单：同一份选项目录、可以搜——
     * 原生下拉只留给完全没有菜单能力的宿主（现网宿主都带选择器，此支实际不渲染）。
     * 表格格子正是走这一支：它不给 pickChoice（格内建选项不在本轮），但目录不该因此退回原生。
     */
    if (deps?.openDirMenu) {
      const openDirMenu = deps.openDirMenu
      const missingCurrent = current !== '' && !choices.some((c) => c.id === current)
      const options = [
        { id: '', label: t('ui.props.pending') },
        ...choices.map((c) => ({
          id: c.id,
          label: row.def ? choiceDisplayLabel(c, row.def) : c.label.trim() || c.id.slice(-6),
        })),
        ...(missingCurrent
          ? [
              {
                id: current,
                label: row.currentChoiceDeleted
                  ? t('ui.props.choice.deletedNamed', {
                      label: row.currentChoiceLabel ?? t('ui.props.choice.deleted'),
                    })
                  : (row.currentChoiceLabel ?? t('ui.props.choice.deleted')),
                tip: row.currentChoiceDeleted
                  ? t('ui.props.choice.deletedTitle', { label: row.currentChoiceLabel ?? t('ui.props.choice.deleted') })
                  : t('ui.props.choice.unavailable'),
              },
            ]
          : []),
      ]
      const btn = dirPickButton({
        className: 'prop-input',
        label: currentLabel,
        chevron: true,
        onOpen: (trigger) => {
          openDirMenu({
            trigger,
            title: t('ui.props.pickChoice'),
            current,
            options,
            onPick: (v) => {
              send(v === '' ? undefined : v)
              setDirPickLabel(
                btn,
                v === '' ? t('ui.props.pending') : (options.find((o) => o.id === v)?.label ?? currentLabel),
              )
            },
          })
        },
      })
      return btn
    }
    /**
     * 选项只从 `row.choices` 来（派生好的一份）：UI 不认识「选项目录存在哪」，
     * 也就不会出现「属性面板与表格各读一处、两处能不一致」。
     */
    const sel = pickOne({
      className: 'prop-input',
      options: [
        { value: '', label: t('ui.props.pending') },
        ...choices.map((c) => ({
          value: c.id,
          label: row.def ? choiceDisplayLabel(c, row.def) : c.label.trim() || c.id.slice(-6),
        })),
        /**
         * **当前值不在可见选项里**（作用域隐藏 / 选项软删 / 值来自另一个库）时，
         * 仍然画出来并保持选中：值在模型里还在，控件不许替用户把它丢掉。
         * 用户可显式切走或清空 —— 那是他的动作，不是这一次渲染的副作用。
         */
        ...(current !== '' && !choices.some((c) => c.id === current)
          ? [
              {
                value: current,
                label: row.currentChoiceDeleted
                  ? t('ui.props.choice.deletedNamed', {
                      label: row.currentChoiceLabel ?? t('ui.props.choice.deleted'),
                    })
                  : row.currentChoiceLabel ?? t('ui.props.choice.deleted'),
                data: {
                  missing: '1',
                  ...(row.currentChoiceDeleted ? { deleted: '1' } : {}),
                  tip: row.currentChoiceDeleted
                    ? t('ui.props.choice.deletedTitle', { label: row.currentChoiceLabel ?? t('ui.props.choice.deleted') })
                    : t('ui.props.choice.unavailable'),
                },
              },
            ]
          : []),
      ],
      value: current,
      onChange: (next) => send(next === '' ? undefined : next),
    })
    // 属性行不画选项图标（它画在块标与菜单里），select 直接占满值槽——
    // 曾有一层只设颜色、不渲染图标的空壳，白占 2px gap 让 select 比输入框窄一截。
    return sel
  }
  /**
   * `asset`：**预览在上、人话摘要在下**（表格格仍收成一行）。
   *
   * 值只有一份：图是「它是什么」，摘要（`PNG · 1038×584 · 245 KB`）是它的名字，
   * 地址（hash／http(s)）只是身份与来源。默认视图不把地址当值展示——那是主键，
   * 不是人读的东西；摘要可以点开成地址输入框，供手填链接或核对 hash。
   *
   * 多值预览横向滚动，但滚动本身要**看得出来**：计数徽标 ＋ 细滚动条 ＋
   * 右缘渐隐（只在真的溢出时出现，`data-overflow` 现算），容器可聚焦用方向键滚。
   *
   * 两态值（hash／http(s)）在 `asset-value.ts` 现算成摘要，这里只管读写：
   *   · 已有值画成露面（内态缺失／外链腐烂时自己退化成一句实话，值不动）；
   *   · 摘要点开仍可写外链或资产 id，写路径按 kind＋`isAssetRef` 校验；
   *   · 选文件走装配层入库，拿到 hash 再写这一格 —— 组件不碰文件对话框与资产库；
   *   · **粘贴图片走同一条入库**：字节从剪贴板来，落点仍写 `props[propId]`。
   *
   * ⚠️ **单值／多值都从 `assetRefsOf` 读**：定义切成 `many` 后值是数组，
   *    这里追加／摘除都保持数组形状，绝不 `String(value)`（那会把 `a,b` 写回成一个字符串）。
   *    基数开关在定义页的通用段（`def-config-section.ts`，asset 在注册表里 `many: true`）。
   */
  if (kind === 'asset') {
    if (surface === 'panel' && isImageAssetRow(row)) {
      return mountImageGallery(row, send, deps, owner?.id)
    }
    let refs = assetRefsOf(row.value)
    const box = document.createElement('div')
    box.className = 'prop-asset'
    box.dataset.assetEditor = '1'
    box.dataset.assetMany = many ? '1' : '0'
    box.dataset.assetSurface = surface

    const address = document.createElement('div')
    address.className = 'prop-asset-address'
    // 地址带的引导图标说明「这一格是引用」：库内 hash 是文件，外链是链接。
    const lead = document.createElement('span')
    lead.className = 'prop-asset-lead'
    lead.setAttribute('aria-hidden', 'true')
    renderIcon(lead, refs[0] && assetRefKindOf(refs[0]) === 'internal' ? 'lucide:file' : 'lucide:link', 'link', 'sm')
    address.appendChild(lead)

    const input = document.createElement('input')
    input.className = 'prop-input prop-asset-input'
    input.type = 'text'
    input.spellcheck = false
    input.placeholder = t(many ? 'ui.props.assetAddPlaceholder' : 'ui.props.assetPlaceholder')
    input.setAttribute('aria-label', t('ui.props.assetAddress'))
    input.value = many ? '' : (refs[0] ?? '')

    const cellFace = surface === 'cell'
    // 来源面：控件本身可被点击聚焦，⌘V 才有落点（地址框/摘要都不是唯一的焦点入口）
    const menuFace = deps?.openAssetSource !== undefined
    if (menuFace) box.tabIndex = -1
    const emptyPrompt = menuFace
      ? (() => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'prop-asset-empty'
          btn.dataset.assetEmpty = '1'
          btn.dataset.tip = t('ui.props.assetEmptyHint')
          renderIcon(btn, 'lucide:image-plus', 'image-plus', 'sm')
          const label = document.createElement('span')
          label.className = 'ui-ellipsis'
          label.textContent = t('ui.props.assetEmpty')
          btn.appendChild(label)
          return btn
        })()
      : null
    /** 右侧来源键：菜单面打开来源弹窗；面板／旧装配仍是直接选文件 */
    let sourceBtn: HTMLButtonElement | null = null
    /**
     * **面板里的单值**：有来源弹窗时摘要只是只读的人话（地址改走弹窗里的链接）；
     * 没有装配来源弹窗的面，摘要仍是「点开地址输入框」的按钮。
     * 摘要对**空值**也建，只是藏起来：粘贴是异步入库，值回来时要能当场翻成摘要。
     */
    const summary =
      many || cellFace
        ? null
        : (() => {
            const node = menuFace ? document.createElement('span') : document.createElement('button')
            if (!menuFace) (node as HTMLButtonElement).type = 'button'
            node.className = 'prop-asset-summary ui-ellipsis ui-ellipsis-grow'
            node.dataset.assetSummary = '1'
            node.dataset.tip = menuFace ? t('ui.props.assetSourceHint', { key: keyLabel('mod+v') }) : t('ui.props.assetEditAddress')
            node.textContent = refs[0] === undefined ? '' : assetRefSummary(refs[0])
            if (!menuFace) {
              node.addEventListener('click', (e) => {
                e.preventDefault()
                e.stopPropagation()
                showEditor()
              })
            }
            return node
          })()

    /**
     * 来源面收起输入框后：焦点交给整个资产控件（它自己可聚焦），
     * 掉到 body 的话第二次 ⌘V 就进不来。
     */
    const focusCellSurface = (): void => {
      box.focus()
    }

    /**
     * 地址行的脸：
     *   · 有来源弹窗：有值收起输入框、露出摘要/来源键，空值露出投放区；
     *   · 旧装配：面板有值收成摘要、空值露输入框，点摘要展开地址；表格格有值收输入框。
     *
     * `focusAfterHide` 只给「粘贴回来」这一条：输入框刚被自己藏起来，焦点要留在控件里。
     */
    const paintAddress = (focusAfterHide = false): void => {
      const has = refs.length > 0
      if (menuFace) {
        input.hidden = true
        if (emptyPrompt) emptyPrompt.hidden = has
        if (sourceBtn) sourceBtn.hidden = !has
        if (summary) {
          summary.textContent = assetRefSummary(refs[0] ?? '')
          summary.hidden = !has
        }
        if (has && focusAfterHide) focusCellSurface()
        return
      }
      if (summary) {
        const hasOne = refs[0] !== undefined
        summary.textContent = assetRefSummary(refs[0] ?? '')
        summary.hidden = !hasOne
        input.hidden = hasOne
        if (!hasOne) input.value = ''
        if (hasOne && focusAfterHide) summary.focus()
        return
      }
      if (!cellFace) return
      input.hidden = has
      input.value = has && !many ? (refs[0] ?? '') : ''
      if (has && focusAfterHide) focusCellSurface()
    }
    const showEditor = (): void => {
      if (!summary) return
      summary.hidden = true
      input.hidden = false
      input.value = refs[0] ?? ''
      input.focus()
      input.select()
    }

    /**
     * 预览是这一格自己的反馈：粘贴／选文件是**异步**的，回来时表格会跳过
     * 「正在打字的格子」（保护 IME 的既有判据），这一格必须自己跟上——
     * 否则值已写进模型，屏幕上还是空的，要等下一次重画才出现。
     */
    const paintPreview = (): void => {
      box.querySelector<HTMLElement>('.prop-asset-preview')?.remove()
      if (refs.length === 0) return
      const preview = document.createElement('div')
      preview.className = 'prop-asset-preview'
      if (refs.length > 1) {
        preview.dataset.tip = t('ui.props.assetScrollHint', { n: refs.length })
        const count = document.createElement('span')
        count.className = 'prop-asset-count'
        count.textContent = t('ui.props.assetCount', { n: refs.length })
        count.dataset.tip = t('ui.props.assetScrollHint', { n: refs.length })
        preview.appendChild(count)
      }
      const thumbs = document.createElement('div')
      thumbs.className = 'prop-asset-thumbs'
      if (refs.length > 1) {
        // 多值才需要滚：容器可聚焦，方向键能滚；计数徽标在右上角说明「还有」
        thumbs.tabIndex = 0
        thumbs.setAttribute('aria-label', t('ui.props.assetScrollHint', { n: refs.length }))
      }
      for (const ref of refs) {
        const thumb = makeAssetThumb(ref, {
          onRemove: () => {
            // 多值摘一项仍写数组；摘空了就是「没有这一格」（与 chips 一条口径）
            const remove = (): void => {
              const next = refs.filter((x) => x !== ref)
              apply(many ? (next.length === 0 ? undefined : next) : undefined)
            }
            const confirm = deps?.confirm
            if (!confirm) {
              remove()
              return
            }
            confirm({
              title: t('ui.props.assetRemoveTitle'),
              body: t('ui.props.assetRemoveBody'),
              confirmLabel: t('ui.props.assetRemoveApply'),
              danger: true,
              onConfirm: remove,
            })
          },
        })
        if (deps?.activateAsset) {
          thumb.dataset.assetOpen = '1'
          thumb.addEventListener('click', (e) => {
            e.stopPropagation()
            deps.activateAsset!(ref, row.label)
          })
        }
        thumbs.appendChild(thumb)
      }
      preview.appendChild(thumbs)
      box.insertBefore(preview, address)

      // 溢出是「此刻的几何」，不是值的性质：首帧、图片解码后各量一次
      const syncOverflow = (): void => {
        preview.dataset.overflow = thumbs.scrollWidth > thumbs.clientWidth + 1 ? '1' : '0'
      }
      requestAnimationFrame(syncOverflow)
      thumbs.addEventListener('scroll', syncOverflow, { passive: true })
      for (const img of thumbs.querySelectorAll('img')) img.addEventListener('load', syncOverflow, { once: true })
    }

    /**
     * 写这一格：先让控件自己跟上，再落库。
     * 表格的局部修补会跳过持焦的格子（为了不打断 IME），所以异步回来的值
     * 不能只指望那次重画——粘贴／选文件／摘除都必须当场可见。
     */
    const sameRefs = (a: readonly string[], b: readonly string[]): boolean =>
      a.length === b.length && a.every((x, i) => x === b[i])
    const syncFromModel = (value: unknown, focusSummary = false): void => {
      const next = assetRefsOf(value)
      // 值没变 ⇒ 不动控件：这条修补也会因同一块的**别的**属性变化被叫到，
      // 不能让一次无关通知清掉正在手填的地址
      if (sameRefs(next, refs)) return
      refs = next
      paintPreview()
      renderIcon(
        lead,
        refs[0] && assetRefKindOf(refs[0]) === 'internal' ? 'lucide:file' : 'lucide:link',
        'link',
        'sm',
      )
      if (!many) input.value = refs[0] ?? ''
      paintAddress(focusSummary)
    }
    ASSET_CELL_SYNCS.set(box, syncFromModel)

    const apply = (value: string | string[] | undefined, opts?: { focusSummary?: boolean }): void => {
      /**
       * 空值＝合法清空；已知形状合法才更新本地。
       * 手填的坏地址交给写路径 toast —— 控件不能先假装它成了值。
       */
      if (value === undefined || value === '' || assetRefsOf(value).length > 0) {
        syncFromModel(value, opts?.focusSummary === true)
      }
      send(value)
    }

    /** 一批图片走同一条入库路径：粘贴与拖入共用 */
    const addFiles = (files: File[]): void => {
      const ingest = deps?.ingestAssetFiles
      if (!ingest || files.length === 0) return
      const picked = many ? files : files.slice(0, 1)
      if (!many && files.length > 1) deps.toast?.(t('ui.props.assetSingleOnly'), 'info')
      ingest(picked, (hashes) => {
        if (hashes.length === 0) return
        if (many) {
          const next = [...refs]
          for (const hash of hashes) if (!next.includes(hash)) next.push(hash)
          apply(next, { focusSummary: true })
        } else apply(hashes[0], { focusSummary: true })
      })
    }
    ASSET_PASTES.set(box, addFiles)

    /** 来源弹窗：上传/链接/格内粘贴只报一个引用，替换还是追加由这一格裁量 */
    const openSource = (trigger: HTMLElement): void => {
      const open = deps?.openAssetSource
      if (!open) return
      open({
        trigger,
        many,
        hasValue: refs.length > 0,
        ...(deps.pickAsset ? { pick: deps.pickAsset } : {}),
        ...(deps.ingestAssetFiles ? { onFiles: addFiles } : {}),
        onAdd: (incoming) => {
          const clean = incoming.filter((ref) => ref !== '')
          if (clean.length === 0) return
          if (many) {
            const next = [...refs]
            for (const ref of clean) if (!next.includes(ref)) next.push(ref)
            apply(next, { focusSummary: true })
          } else apply(clean[0], { focusSummary: true })
        },
      })
    }

    emptyPrompt?.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.currentTarget instanceof HTMLElement) openSource(e.currentTarget)
    })

    if (summary) address.appendChild(summary)
    if (emptyPrompt) address.appendChild(emptyPrompt)
    input.addEventListener('change', () => {
      const next = input.value.trim()
      if (next === '') {
        if (!many) apply(undefined)
        return
      }
      apply(many ? [...refs, next] : next)
    })
    onCommitKeys(input, {
      commit: () => input.blur(),
      cancel: () => {
        input.value = many ? '' : (refs[0] ?? '')
        paintAddress()
      },
      canCancel: () => input.value !== (many ? '' : (refs[0] ?? '')),
      stop: true,
    })
    // 只点进来看一眼、没改：change 不派发，blur 把输入框收回摘要（表格格收回顾）
    input.addEventListener('blur', () => {
      if (!input.hidden) paintAddress()
    })
    address.appendChild(input)

    /**
     * **粘贴图片＝这一格的另一种录入**：与选文件共用入库端口；单值取第一张，
     * 多值追加（同一张不重复）。监听挂在 box 上：摘要按钮／输入框都在这条带里，
     * ⌘V 会冒泡到这里；只有剪贴板里真有图片时才拦默认行为，文本粘贴不受影响。
     */
    if (deps?.ingestAssetFiles) {
      box.addEventListener('paste', (e) => {
        const files = clipboardAssetFiles(e.clipboardData)
        if (files.length === 0) return
        e.preventDefault()
        e.stopPropagation()
        addFiles(files)
      })
    }
    /**
     * **拖入图片**：正文编辑器对 Files 一律拒绝（原生注入会丢 run），但资产格不是
     * contenteditable——这里接住 Files，并 `stopPropagation`，别让正文那条「暂不支持」
     * 的提示替这一格说话。块拖拽（不带 Files）原样让给表格的行排序。
     */
    if (menuFace && deps?.ingestAssetFiles) {
      const filesOnly = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files')
      box.addEventListener('dragover', (e) => {
        if (!filesOnly(e)) return
        e.preventDefault()
        e.stopPropagation()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
        box.dataset.drop = '1'
      })
      box.addEventListener('dragleave', (e) => {
        const next = e.relatedTarget
        if (next instanceof Node && box.contains(next)) return
        delete box.dataset.drop
      })
      box.addEventListener('drop', (e) => {
        if (!filesOnly(e)) return
        e.preventDefault()
        e.stopPropagation()
        delete box.dataset.drop
        const files = Array.from(e.dataTransfer?.files ?? [])
        if (files.length > 0) addFiles(files)
      })
    }
    if (menuFace || deps?.pickAsset) {
      const pick = deps.pickAsset
      const btn = document.createElement('button')
      btn.type = 'button'
      // 「选择文件」是动作不是数据：窄槽里按视觉纪律 5 先做减法，文字退 tooltip ＋ aria，
      // 让出宽度给地址（那格才是能省略、能拿回全文的）。
      btn.className = 'prop-asset-pick ghost'
      btn.dataset.assetPick = '1'
      btn.dataset.tip = t(menuFace ? 'ui.props.assetSourceTitle' : 'ui.props.assetPickHint')
      btn.setAttribute('aria-label', t(menuFace ? 'ui.props.assetSourceTitle' : 'ui.props.assetPick'))
      renderIcon(btn, 'lucide:image-plus', 'image-plus', 'sm')
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (menuFace) {
          openSource(btn)
          return
        }
        if (!pick) return
        pick(
          (hashes) => {
            const hash = hashes[0]
            if (!hash) return
            if (many) {
              if (!refs.includes(hash)) apply([...refs, hash])
            } else apply(hash)
          },
          { multiple: many },
        )
      })
      sourceBtn = btn
      address.appendChild(btn)
    }
    box.appendChild(address)
    paintAddress()
    paintPreview()
    return box
  }
  /**
   * **`text`／`number` 的多值**：chips ＋ 一个「加一个值」的输入框。
   *
   * 为什么不用「一行一个输入框」：多值的项数是用户随手长的，行数跟着变会
   * 让属性区的行高跳（面板与表格都在按「行数 × 行高」估高）；chips 是**一格**。
   *
   * 读值走 `valueItemsOf`（不滤类型：`number` 多值存的是数字数组，
   * 走只认字符串的 `valueListOf` 会读成空列表 ⇒ 有值却显示待填）。
   */
  if (many && (kind === 'text' || kind === 'number')) {
    const values = valueItemsOf(row.value)
    const box = document.createElement('div')
    box.className = 'prop-multi-value'
    box.dataset.propMulti = '1'
    const commitOne = (raw: string): void => {
      const text = raw.trim()
      if (text === '') return
      if (kind === 'number') {
        const n = Number(text)
        // 解析失败 ⇒ 不写（回退，一次 op 都不产），与单值数字同一条
        if (!Number.isFinite(n)) {
          deps?.toast?.(t('ui.props.invalidNumber'), 'warn')
          return
        }
        send([...values, n])
        return
      }
      send([...values, text])
    }
    box.appendChild(
      valueChips(
        values.map((v) => ({ text: String(v) })),
        (i) => {
          const next = values.filter((_, j) => j !== i)
          send(next.length === 0 ? undefined : next)
        },
      ),
    )
    const add = document.createElement('input')
    add.className = 'prop-input prop-multi-add'
    add.placeholder = t('ui.props.multiAdd')
    add.inputMode = kind === 'number' ? 'decimal' : 'text'
    if (row.format === 'url' || row.format === 'email' || row.format === 'phone') add.spellcheck = false
    /**
     * 提交走 `onCommitKeys`（Enter 由它兜住并 `stopPropagation`）：这个输入框可能长在
     * 表格格里，Enter 冒到命令层会命中「拆块」，也会让属性卡的 Enter 去提交别的行。
     * 失焦也提交一次 —— 用户打完字直接点别处是最常见的那条路。
     */
    const submit = (): void => {
      commitOne(add.value)
      add.value = ''
    }
    onCommitKeys(add, {
      commit: submit,
      cancel: () => { add.value = '' },
      canCancel: () => add.value !== '',
      stop: true,
    })
    add.addEventListener('change', submit)
    box.appendChild(add)
    return box
  }
  /**
   * 长文本（面板/抽屉/管理档）换成可折行的 textarea：单行 input 会把整段评论截成
   * 一条横滚条，值列看起来像被压扁；短文本仍是 input（Enter 失焦提交的既有路径不变）。
   */
  if (
    kind === 'text' &&
    surface !== 'cell' &&
    typeof row.value === 'string' &&
    (row.value.length > 24 || row.value.includes('\n')) &&
    row.format !== 'url' &&
    row.format !== 'email' &&
    row.format !== 'phone'
  ) {
    const ta = document.createElement('textarea')
    ta.className = 'prop-input prop-textarea'
    ta.rows = 1
    ta.placeholder = t('ui.props.pending')
    ta.value = row.value
    let committed = ta.value
    const commitText = (): void => {
      if (ta.value === committed) return
      committed = ta.value
      if (ta.value === '') send(undefined)
      else send(ta.value)
    }
    ta.addEventListener('change', commitText)
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        ta.value = committed
        ta.blur()
      }
    })
    return ta
  }
  const input = document.createElement('input')
  input.className = 'prop-input'
  /**
   * 输入框类型跟着**格式**走（不是跟着 kind）：`url`／`email`／`tel` 的原生键盘与
   * 浏览器提示是白拿的；校验仍在写路径（命令层），这里只影响键盘与拼写检查。
   */
  input.type =
    kind === 'date'
      ? row.format === 'datetime'
        ? 'datetime-local'
        : 'date'
      : row.format === 'url'
        ? 'url'
        : row.format === 'email'
          ? 'email'
          : row.format === 'phone'
            ? 'tel'
            : 'text'
  if (row.format === 'url' || row.format === 'email' || row.format === 'phone') input.spellcheck = false
  if (kind === 'number') input.inputMode = 'decimal'
  input.placeholder = t('ui.props.pending')
  input.value = row.value === undefined || row.value === null ? '' : kind === 'date' && row.format === 'datetime' ? localDateTimeInputValue(String(row.value)) : String(row.value)
  /**
   * **date 只在离开字段时提交**：原生 date/datetime-local 的 `change` 在段输入途中就派发
   * （年份打第一位即派发一次），当场写回会重画宿主并搬动这枚 input——搬动即销毁
   * Chrome 的段编辑状态，把焦点还回同一节点也救不回没打完的段。失焦时一次写完，
   * 段编辑全程不碰模型；`Enter` 与其余 kind 的 `change` 同义（当场提交、同值不重写）。
   */
  let committedValue = input.value
  /**
   * 返回值只答「这次是否已交出」（校验失败 ⇒ false，焦点留原地可重打）。
   * 数字提交 `number`：排序与统计按值比，字符串会退化成字典序；解析失败回退已提交值并提示、零写入。
   */
  const commitInput = (): boolean => {
    if (input.value === committedValue) return true
    if (kind === 'number') {
      const raw = input.value.trim()
      if (raw === '') {
        committedValue = input.value
        send(undefined)
        return true
      }
      const n = Number(raw)
      if (!Number.isFinite(n)) {
        input.value = committedValue
        deps?.toast?.(t('ui.props.invalidNumber'), 'warn')
        return false
      }
      committedValue = input.value
      send(n)
      return true
    }
    committedValue = input.value
    if (input.value === '') {
      send(undefined)
      return true
    }
    send(input.value)
    return true
  }
  if (kind === 'date') {
    input.addEventListener('blur', () => { commitInput() })
  } else {
    input.addEventListener('change', () => { commitInput() })
  }
  onCommitKeys(input, {
    commit: () => { if (commitInput()) input.blur() },
    cancel: () => { input.value = committedValue },
    canCancel: () => input.value !== committedValue,
    stop: true,
  })
  // 单位后缀在输入框外（值仍是裸数进模型；时长自动档不走这里——它在只读件里换算显示）
  if (kind === 'number' && row.unit) {
    const wrap = document.createElement('span')
    wrap.className = 'prop-number-wrap'
    const suffix = document.createElement('span')
    suffix.className = 'prop-unit'
    suffix.textContent = row.unit
    wrap.append(input, suffix)
    return wrap
  }
  return input
}

/** 面板重建时把进了文档的岛补建编辑器（构造时量 DOM，等挂好才建；游离的等下一帧） */
export function ensureRefIslandsIn(body: ParentNode): void {
  for (const node of Array.from(body.querySelectorAll(`[${EDIT_ISLAND_ATTR}]`))) {
    if (!(node instanceof HTMLElement)) continue
    const entry = REF_ISLANDS.get(node)
    if (!entry) continue
    if (node.isConnected) entry.ensure()
    else requestAnimationFrame(() => {
      if (node.isConnected) entry.ensure()
    })
  }
}

/** 面板收起/换主体：全部岛退役——岛的订阅不比面板活得久 */
export function disposeRefIslandsIn(body: ParentNode): void {
  for (const node of Array.from(body.querySelectorAll(`[${EDIT_ISLAND_ATTR}]`))) {
    if (node instanceof HTMLElement) REF_ISLANDS.get(node)?.dispose()
  }
}
