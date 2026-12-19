/**
 * 浮层的内容（气泡与诊断抽屉）：**这些是 UI，不是装配**。
 *
 * 原先长在 `main.ts` 里（约 200 行），是那个文件降不下来的主因——
 * 装配层应当只做 wiring，而「气泡里列哪些字段」「诊断抽屉画哪张表」是**组件自己的知识**。
 *
 * ⚠️ 组件自持 DOM：这里不 `getElementById`，所有元素都建在传进来的 `host` 上。
 * ⚠️ 分层：本文件在 `ui` 层，只依赖 core 的类型与函数，**不 import view/装配层**。
 */
import { blockLabel, isAssetRef, openActionOf, type Block, type CtxKeys, type FieldRow, type OpenAction } from '../../core/index.ts'
import { COLOR_PROP, identityColorCss, isColorValue, prop } from '../../core/index.ts'
import type { RunWithId } from '../../core/model/runs.ts'
import { resolveRef, anchorWriteOf, refRunKind } from '../../core/relations/ref.ts'
import { checkExternalUrl, rejectText } from '../../core/relations/link.ts'
import { markDescriptors, plainText } from '../../core/model/runs.ts'
import { ALL_COMMANDS } from '../../core/commands/index.ts'
import { BINDINGS, keyLabel, keymapRows, referencedKeys } from '../../core/infra/bindings.ts'
import { assetMetaOf, assetViewOf } from '../../view/asset-views.ts'
import { renderMathInto } from '../../view/math.ts'
import { clipboardAssetFiles } from '../../view/clipboard-files.ts'
import { sectionInfo } from '../../view/info.ts'
import { t } from '../../core/infra/msg.ts'
import type { CommandDecl, PanelKind } from '../../core/infra/ports.ts'
import type { MenuWidthTier } from './layers.ts'
import { makeFieldRow, type FieldRowDeps } from '../block-ui/properties.ts'
import { repaintGate } from '../block-ui/repaint-gate.ts'
import { makeTaggedChip, wireTagChipDrag } from '../../view/editor/field-affordance.ts'

/** 面板要用到的宿主能力（装配层注入；本文件不认识 `ws`/`ed`/`registry` 这些具体对象） */
export interface PanelDeps {
  ctx: () => CtxKeys
  isMac: () => boolean
  shortId: (id: string) => string
  decl: (name: string) => CommandDecl | undefined
  /** 当前对象（页块）与它的子树 */
  page: () => Block
  roots: () => Block[]
  /**
   * 按 id 在**整片森林**里找块。
   *
   * ⚠️ 不能只看顶层：页面引用的目标可能是任意深度的块，只查 `ws.blocks` 会让
   *    「打开目标」在嵌套目标上整颗按钮消失（看起来像引用失效）。
   */
  findBlock: (id: string) => Block | undefined
  /**
   * 打开目标块：落点由装配层的唯一路由分流（中心／右槽／新 tab）。
   *
   * 浮层只把修饰键翻译成 `place`，不认识侧槽与 tab 这些具体落点。
   */
  openBlock: (id: string, place?: OpenAction) => void
  /**
   * **改一枚引用的锚文本**（这一处显示什么）。
   *
   * ⚠️ 浮层自己**不碰模型**：怎么写由装配层给（它知道走哪条事务、算不算一次撤销），
   *    本文件只负责把「用户想让这一处叫什么」交出去。
   */
  setAnchor: (runId: string, text: string) => void
  /** 改一枚外链的显示文字与地址（同样走命令、一条事务） */
  setLink: (runId: string, text: string, url: string) => void
  /** 改一枚数学式的 TeX 源（同样走命令、一条事务） */
  setMath: (runId: string, tex: string) => void
  /**
   * **打开一枚外链**（被点/按了「打开」）。由装配层走同一个命令 ⇒
   * 点 atomic 与点这个按钮是同一条路径，不会有一个能开另一个不开。
   */
  openLink: (runId: string) => void
  removeAtom: (id: string) => void
  /**
   * **把这一枚引用展开成露面块**（镜像／投影）。
   *
   * 浮层不碰结构：它只说「哪一枚、要哪一种看法」，摘原子与插块由命令层一笔事务做完。
   */
  embedAtom: (atomId: string, view: 'mirror' | 'table') => void
  closePopover: () => void
  /**
   * @param anchor 锚点：可以直接给矩形，也可以给**取矩形的函数**。
   *   后者才是桌面端该用的形态——浮层要跟着锚点走（拖窗口、滚动正文），
   *   而一个矩形快照记不住自己指向谁。见 `ui/layers.ts` 的 `openPopover`。
   */
  openPopover: (
    render: (host: HTMLElement) => void,
    anchor: DOMRect | null | (() => DOMRect | null),
    /** 这次打开的触发者；给了它，同一触发者再点一次＝收起（toggle，见 `layers.openPopover`） */
    trigger?: { el?: HTMLElement; key?: string },
    /** 浮层关闭时的回调（开关型触发者用它回写 `aria-expanded` 之类的开合状态） */
    onClose?: () => void,
    /** 这一层是**宿主面**：从它里面开出的菜单住在它上面、开菜单不拆它（字段卡选值要用） */
    opts?: { hostsMenus?: boolean; width?: number | MenuWidthTier },
  ) => void
  openDrawer: (title: string, render: (host: HTMLElement) => void) => void
}

/**
 * **实例字段浮层的读写能力**（由装配层注入）。
 *
 * 判据：值属于记录块，不属于那枚 run ⇒ 这里的 `setValue`／`clearValue` 只收
 * **记录块 id**，浮层拿不到宿主块，也就写不到宿主上。
 */
export interface ObjFieldDeps {
  rows: (recordId: string) => readonly FieldRow[]
  setValue: (recordId: string, propId: string, value: unknown) => void
  clearValue: (recordId: string, propId: string) => void
  pickRef: FieldRowDeps['pickRef']
  /** 多值 select 的选值浮层（与属性卡共用；省略 ⇒ 多值字段只读） */
  pickChoice?: FieldRowDeps['pickChoice']
  /** 开放目录菜单（pickChoice 缺席时单值目录走它；省略 ⇒ 回落原生下拉） */
  openDirMenu?: FieldRowDeps['openDirMenu']
  /** `asset` 值选本地文件（与属性卡共用；省略 ⇒ 只渲染缩略图与手填链接） */
  pickAsset?: FieldRowDeps['pickAsset']
  /** `asset` 值直接粘贴图片（与属性卡共用；省略 ⇒ 只能选文件／手填地址） */
  ingestAssetFiles?: FieldRowDeps['ingestAssetFiles']
  /** 单值格收到多张图时的提示（省略 ⇒ 静默取第一张） */
  toast?: FieldRowDeps['toast']
  refLabel: FieldRowDeps['refLabel']
  /** 标签名解析（选项显示名的 `#名`）；省略时显示短 id */
  tagName?: FieldRowDeps['tagName']
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)
}

/** 32 位十六进制 id 只显示尾部随机段（前缀是时间戳，没有信息量） */
function fmtVal(shortId: (id: string) => string, k: string, v: unknown): string {
  const str = String(v)
  if (/^[0-9a-f]{32}$/.test(str)) return `…${shortId(str)}`
  if (k === 'blockId' && str) return `…${shortId(str)}`
  return str
}

/**
 * **字段卡的共用画法**：标题 ＋ 一组 `makeFieldRow` ＋ 一条说明 ＋ 动作行。
 *
 * 实例字段卡与块标签字段卡是同一个东西的两种筛选：
 *   · 实例：`rows()` ＝ 记录的全部字段；
 *   · 块标签：`rows()` ＝ 宿主块在这一枚标签声明下的字段（chip 的三角）。
 * 渲染与写回只有这一份；两处各自只给 `rows()`、`data-*` 探针与 footer。
 * 值始终写 `target.id`，不写宿主/浮层自己的任何东西。
 */
function renderFieldPanel(
  host: HTMLElement,
  target: Block,
  fields: ObjFieldDeps,
  opts: {
    title: string
    rows: () => readonly FieldRow[]
    /** 诊断/冒烟读点：`objFieldsOf` 或 `tagFieldsOf`（写成 `data-*-of`） */
    dataName: string
    dataValue: string
    note: string
    /** 抬头的身份色（标签卡用标签自己的 `_color`；没有 ⇒ 中性点） */
    dot?: string
    shortId: (id: string) => string
    footer: (actions: HTMLElement) => void
  },
): void {
  function paint(): void {
    host.replaceChildren()
    host.classList.add('popover-obj')
    const h = document.createElement('h4')
    if (opts.dot !== undefined) {
      const dot = document.createElement('span')
      dot.className = 'popover-obj-dot'
      dot.setAttribute('aria-hidden', 'true')
      if (opts.dot !== '') dot.style.setProperty('--identity-c', identityColorCss(opts.dot))
      h.appendChild(dot)
    }
    h.appendChild(document.createTextNode(opts.title))
    // 说明是解释不是内容：退到抬头的 ⓘ（悬停/聚焦出 tip），不占字段下方一整行
    h.appendChild(sectionInfo(opts.note))
    const body = document.createElement('div')
    body.className = 'popover-fields'
    body.dataset[opts.dataName] = opts.dataValue

    const rows = opts.rows()
    if (rows.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'popover-note'
      empty.textContent = t('ui.popover.objNoFields')
      body.appendChild(empty)
    } else {
      const labelCount = new Map<string, number>()
      for (const r of rows) labelCount.set(r.label, (labelCount.get(r.label) ?? 0) + 1)
      const rowDeps: FieldRowDeps = {
        shortId: opts.shortId,
        setValue: (b, propId, value) => {
          fields.setValue(b.id, propId, value)
          repaint()
        },
        clearValue: (b, propId) => {
          fields.clearValue(b.id, propId)
          repaint()
        },
        pickRef: fields.pickRef,
        ...(fields.pickChoice ? { pickChoice: fields.pickChoice } : {}),
        ...(fields.openDirMenu ? { openDirMenu: fields.openDirMenu } : {}),
        ...(fields.pickAsset ? { pickAsset: fields.pickAsset } : {}),
        ...(fields.ingestAssetFiles ? { ingestAssetFiles: fields.ingestAssetFiles } : {}),
        ...(fields.toast ? { toast: fields.toast } : {}),
        refLabel: fields.refLabel,
        ...(fields.tagName ? { tagName: fields.tagName } : {}),
      }
      for (const row of rows) {
        const rowEl = makeFieldRow(row, target, rowDeps, {
          labelCount,
          // 单标签时不重复写「来自 #X」；多标签才需要说清值是哪条归属的字段
          showSource: row.sources.length > 1,
        })
        // 浮层里名称列定宽：长名走共用的省略原语（不在组件里重写几何）
        rowEl.querySelector('.prop-name')?.classList.add('ui-ellipsis')
        body.appendChild(rowEl)
      }
    }
    host.appendChild(h)
    host.appendChild(body)

    const actions = document.createElement('div')
    actions.className = 'row'
    opts.footer(actions)
    // 底栏是出口不是主按钮：挂一个类，让浮层宿主里那条通用按钮兜底规则压不过它
    for (const b of actions.querySelectorAll('button')) b.classList.add('popover-obj-link')
    host.appendChild(actions)
  }
  const repaint = repaintGate(host, paint)
  repaint()
}

/**
 * **实例的字段卡**：锚在行内实例上的属性区。
 *
 * 它和右侧属性区共用 `makeFieldRow`——同一行渲染、同一组读写回调；
 * 差别只在「画给谁」：这里的目标永远是那枚露面指向的**记录块**。
 * 所以浮层里没有标签行、归属行、系统信息，只有值。
 */
function renderObjFields(
  host: HTMLElement,
  target: Block,
  fields: ObjFieldDeps,
  label: string,
  atomId: string,
  shortId: (id: string) => string,
  deps: PanelDeps,
): void {
  renderFieldPanel(host, target, fields, {
    title: t('ui.popover.objTitle', { label }),
    rows: () => fields.rows(target.id),
    dataName: 'objFieldsOf',
    dataValue: target.id,
    note: t('ui.popover.objNote'),
    shortId,
    footer: (actions) => {
      const open = document.createElement('button')
      open.type = 'button'
      open.textContent = t('ui.popover.openObject')
      open.addEventListener('click', (e) => {
        deps.closePopover()
        deps.openBlock(target.id, openActionOf(e))
      })
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = t('ui.atom.removeInlineInstance')
      del.addEventListener('click', () => {
        deps.closePopover()
        deps.removeAtom(atomId)
      })
      actions.append(open, del)
    },
  })
}

/**
 * **块标签 chip 的字段卡**：宿主块在这枚标签声明下的那一组值。
 *
 * 与实例卡共用 `renderFieldPanel`，只换三件事：
 *   · `rows` 按「这枚标签声明过」过滤（多标签时不是并集）；
 *   · 标题说清是哪枚标签；
 *   · footer 只留「打开属性」——这里没有 run 可删，声明也不在浮层里加。
 *
 * 值的家永远是宿主块；标签只决定「列哪几行」。
 */
export function showTagFieldsPopover(
  deps: PanelDeps,
  hostId: string,
  tagId: string,
  anchor: DOMRect | null | (() => DOMRect | null),
  fields: ObjFieldDeps,
  trigger?: { el?: HTMLElement; key?: string },
  onClose?: () => void,
): void {
  const target = deps.findBlock(hostId)
  const tag = deps.findBlock(tagId)
  if (!target || !tag) return
  const tagLabel = blockLabel(tag, deps.findBlock)
  deps.openPopover(
    (host) => {
      renderFieldPanel(host, target, fields, {
        title: t('ui.popover.tagFieldsTitle', { label: tagLabel }),
        rows: () => fields.rows(hostId).filter((r) => r.sources.some((s) => s.id === tagId)),
        dataName: 'tagFieldsOf',
        dataValue: tagId,
        note: t('ui.popover.tagFieldsNote'),
        dot: (() => {
          const c = prop<string>(tag, COLOR_PROP)
          return c !== undefined && isColorValue(c) ? c : ''
        })(),
        shortId: deps.shortId,
        footer: (actions) => {
          const open = document.createElement('button')
          open.type = 'button'
          open.textContent = t('ui.popover.openProperties')
          open.addEventListener('click', () => {
            deps.closePopover()
            deps.openBlock(hostId, 'inspect')
          })
          actions.appendChild(open)
        },
      })
    },
    anchor,
    trigger,
    onClose,
    // 这张卡里要**选值**（选项/引用）：取值菜单是这一格的动作，卡必须留着
    { hostsMenus: true },
  )
}

/**
 * **标签折叠列表**：点行尾的 `+N` 就地列出被折叠掉的标签。
 *
 * 每一项就是行里那枚 **chip 本身**（`makeTaggedChip`）：名字点击走 `deps.openBlock`
 * 的同一条露面路由（修饰键照旧：Shift 右槽、⌥ 属性抽屉），**标签声明了字段时
 * 三角照旧可用**——折叠掉的标签，配置属性的入口不能跟着消失。
 * 三角与名字的分派顺序与正文行一致：先认字段入口，再认导航。
 * **不在这里改/删本块归属**：写路径仍住在字段卡／属性面板，浮层不新开第二个家；
 * 但 chip 与行内同一份拖源，拖到别的块＝在那里挂上这条归属（原块保留），
 * 右键走的仍是同一张原子菜单（列表是菜单宿主面，开菜单不拆列表）。
 */
export function showTagListPopover(
  deps: PanelDeps,
  hostId: string,
  tagIds: readonly string[],
  anchor: DOMRect | null | (() => DOMRect | null),
  trigger?: { el?: HTMLElement; key?: string },
  opts?: {
    onFields?: (tagId: string) => void
    onMenu?: (tagId: string, el: HTMLElement, rect: DOMRect) => void
  },
): void {
  if (!deps.findBlock(hostId)) return
  deps.openPopover(
    (host) => {
      host.classList.add('tag-list-popover')
      host.replaceChildren()
      const list = document.createElement('div')
      list.className = 'tag-list'
      list.dataset.tagListFor = hostId
      for (const id of tagIds) {
        const tag = deps.findBlock(id)
        if (!tag) continue
        const name = blockLabel(tag, deps.findBlock)
        const chip = makeTaggedChip(hostId, tag, name)
        // 折叠列表里的 chip 与行内同一份拖源：拖到别的块＝挂上这条归属，原块保留
        wireTagChipDrag(chip, hostId, tag.id, name)
        list.appendChild(chip)
      }
      if (list.childElementCount === 0) {
        deps.closePopover()
        return
      }
      host.appendChild(list)
      host.addEventListener('click', (e) => {
        const target = e.target instanceof Element ? e.target : null
        // 与正文行同一条分派顺序：字段三角先于导航
        const caret = target?.closest<HTMLElement>('.tag-chip-caret')
        if (caret?.dataset.tagFieldsTag) {
          e.preventDefault()
          e.stopPropagation()
          deps.closePopover()
          opts?.onFields?.(caret.dataset.tagFieldsTag)
          return
        }
        const chip = target?.closest<HTMLElement>('[data-ref-to]')
        if (!chip?.dataset.refTo) return
        e.preventDefault()
        deps.closePopover()
        deps.openBlock(chip.dataset.refTo, openActionOf(e))
      })
      // 右键 chip 与行内同一条菜单（打开 / 摘归属 / 清字段）——折叠展示不该丢动作
      host.addEventListener('contextmenu', (e) => {
        const target = e.target instanceof Element ? e.target : null
        const chip = target?.closest<HTMLElement>('.tag-chip[data-tag-id]')
        if (!chip?.dataset.tagId) return
        e.preventDefault()
        opts?.onMenu?.(chip.dataset.tagId, chip, new DOMRect(e.clientX, e.clientY, 0, 0))
      })
    },
    anchor,
    trigger,
    undefined,
    // 右键菜单是这枚 chip 的动作面：开菜单不拆列表，菜单压在列表之上
    { hostsMenus: true },
  )
}

/**
 * **插入外链的输入框**（`core.editor/insert-link` 不带 `url` 时的那条路）。
 *
 * 为什么它是一枚浮层而不是「先插一个空链接再就地打字」：外链是**不可分的行内原子**，
 * 正文流里没有给它打字的位点（原子占 1 格的契约）。所以先问、后插，一次成形。
 *
 * ⚠️ 校验用 `core/link.ts` 的 `checkExternalUrl`（与插入/打开同一份判据），
 *    不合格就留在浮层里说一句为什么 —— 关掉浮层再弹一条 toast 等于让用户猜刚才是哪一步错了。
 */
export function renderLinkComposer(host: HTMLElement, deps: LinkComposerDeps): void {
  host.replaceChildren()
  const h = document.createElement('h4')
  h.textContent = t('ui.link.composerTitle')
  const form = document.createElement('form')
  form.className = 'popover-anchor'
  const url = document.createElement('input')
  url.className = 'popover-anchor-input ui-field'
  url.dataset.linkUrl = '1'
  url.type = 'text'
  url.placeholder = t('ui.link.urlPlaceholder')
  url.spellcheck = false
  const text = document.createElement('input')
  text.className = 'popover-anchor-input ui-field'
  text.dataset.linkText = '1'
  text.type = 'text'
  text.placeholder = t('ui.link.textPlaceholder')
  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'ui-btn'
  submit.textContent = t('ui.link.insert')
  const note = document.createElement('div')
  note.className = 'popover-note'
  note.textContent = t('ui.link.composerNote')
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const chk = checkExternalUrl(url.value)
    if (!chk.ok) {
      deps.toast?.(rejectText(chk), 'warn')
      url.focus()
      return
    }
    deps.insert(chk.url, text.value)
  })
  form.append(url, text, submit, note)
  host.append(h, form)
  // 浮层是「先 render 再 append」⇒ 此刻还没进文档，focus 要等挂载（与别名编辑器同一条理由）
  queueMicrotask(() => {
    if (url.isConnected) url.focus()
  })
}

/** 单行名字输入（重命名视图等）：浮层里唯一的输入面 */
export interface NamePromptDeps {
  title: string
  value: string
  placeholder: string
  submitText: string
  /** 省略取消文案/回调时只画提交键（页签重命名等单动作浮层） */
  cancelText?: string
  /** 空名**默认不提交**；调用方把空名当「清除自定义名、回退默认名」时置 `allowEmpty` */
  allowEmpty?: boolean
  onSubmit: (name: string) => void
  onCancel?: () => void
}

/**
 * **单行名字输入**（回车提交、Esc／取消关闭）。
 *
 * 与 `renderLinkComposer` 同一条理由：浮层是「先 render 再 append」，
 * 所以 focus 要等挂载之后（`queueMicrotask`），否则输入框还没进文档。
 */
export function renderNamePrompt(host: HTMLElement, deps: NamePromptDeps): void {
  host.replaceChildren()
  host.classList.add('name-prompt')
  const h = document.createElement('h4')
  h.textContent = deps.title
  const form = document.createElement('form')
  form.className = 'popover-anchor'
  const input = document.createElement('input')
  input.className = 'popover-anchor-input ui-field'
  input.dataset.namePrompt = '1'
  input.type = 'text'
  input.value = deps.value
  input.placeholder = deps.placeholder
  input.spellcheck = false
  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'ui-btn name-prompt-save'
  submit.textContent = deps.submitText
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const name = input.value.trim()
    if (name === '' && deps.allowEmpty !== true) {
      input.focus()
      return
    }
    deps.onSubmit(name)
  })
  form.append(input, submit)
  if (deps.cancelText !== undefined && deps.onCancel !== undefined) {
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ui-btn ui-btn--ghost name-prompt-cancel'
    cancel.textContent = deps.cancelText
    cancel.addEventListener('click', deps.onCancel)
    form.append(cancel)
  }
  host.append(h, form)
  queueMicrotask(() => {
    if (!input.isConnected) return
    input.focus()
    input.select()
  })
}

/** 资产来源弹窗：上传／链接；当前 hash 不展示，值怎么落由值控件决定 */
export interface AssetSourceDeps {
  many: boolean
  hasValue: boolean
  pick?: (onPick: (hashes: string[]) => void, opts?: { multiple?: boolean }) => void
  onAdd: (refs: string[]) => void
  /** 弹窗里直接粘贴/拖入的图片（值控件做单值/多值裁量） */
  onFiles?: (files: File[]) => void
  close: () => void
}

/**
 * **资产格的来源弹窗**：两种来源在同一处——上传文件、粘贴链接。
 *
 * 判据：地址是身份，不是这一格的脸；弹窗不预填也不显示内部 hash。
 * 上传回来的是内容 hash，链接走 `isAssetRef` 的同一道白名单；单值替换／
 * 多值追加由值控件决定（它知道这一格的基数），这里只报「拿到一个引用」。
 */
export function renderAssetSource(host: HTMLElement, deps: AssetSourceDeps): void {
  host.replaceChildren()
  host.classList.add('asset-source')
  const title = document.createElement('h4')
  title.textContent = t(
    deps.many ? 'ui.props.assetSourceAdd' : deps.hasValue ? 'ui.props.assetSourceReplace' : 'ui.props.assetSourceTitle',
  )
  host.appendChild(title)
  if (deps.pick) {
    const upload = document.createElement('button')
    upload.type = 'button'
    upload.className = 'ui-btn asset-source-upload'
    upload.textContent = t('ui.props.assetSourceUpload')
    upload.addEventListener('click', () => {
      const pick = deps.pick
      if (!pick) return
      deps.close()
      pick((hashes) => {
        if (hashes.length > 0) deps.onAdd(hashes)
      }, { multiple: deps.many })
    })
    host.appendChild(upload)
  }
  const form = document.createElement('form')
  form.className = 'popover-anchor'
  const input = document.createElement('input')
  input.className = 'popover-anchor-input ui-field'
  input.type = 'text'
  input.placeholder = t('ui.props.assetSourceLink')
  input.spellcheck = false
  input.setAttribute('aria-label', t('ui.props.assetSourceLink'))
  const apply = document.createElement('button')
  apply.type = 'submit'
  apply.className = 'ui-btn'
  apply.textContent = t('ui.props.assetSourceApply')
  const error = document.createElement('div')
  error.className = 'popover-note asset-source-error'
  error.hidden = true
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const ref = input.value.trim()
    if (!isAssetRef(ref)) {
      error.hidden = false
      error.textContent = t('ui.props.assetSourceInvalid')
      input.focus()
      return
    }
    deps.close()
    deps.onAdd([ref])
  })
  form.append(input, apply)
  const hint = document.createElement('div')
  hint.className = 'popover-note'
  hint.textContent = t('ui.props.assetSourceHint')
  host.append(form, hint, error)
  /**
   * 弹窗里也接图片粘贴/拖入：用户点开「上传图片」后最自然的动作仍是 ⌘V；
   * 链接输入框只接文本，图片走同一条入库路径，弹窗随即收起。
   */
  if (deps.onFiles) {
    const onFiles = deps.onFiles
    host.addEventListener('paste', (e) => {
      const files = clipboardAssetFiles(e.clipboardData)
      if (files.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      deps.close()
      onFiles(files)
    })
    host.addEventListener('dragover', (e) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      host.dataset.drop = '1'
    })
    host.addEventListener('dragleave', () => delete host.dataset.drop)
    host.addEventListener('drop', (e) => {
      if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
      e.preventDefault()
      e.stopPropagation()
      delete host.dataset.drop
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      deps.close()
      onFiles(files)
    })
  }
  queueMicrotask(() => {
    if (!input.isConnected) return
    input.focus()
  })
}

/**
 * 锚文本那一行：**输入框 ＋ 一句说明**。
 *
 * 输入框预填**此刻显示的名字**（`anchor ?? 目标现算名`），和 Finder 重命名一样整段选中：
 * 「修改」是改这段字，不是从空白重打。原样提交 ⇒ 不写 anchor（继续跟随目标改名，
 * 判据在 `core/relations/ref.ts` 的 `anchorWriteOf`）；清空 ⇒ 删键、回到跟随。
 * `placeholder` 给的是同一个名字，清空之后还看得见「空着意味着什么」。
 *
 * 提交时机：回车（表单 submit）与失焦后值变了（change）。改一次是**一轮撤销**，
 * 所以不按每一次键入都写——那样撤销栈会被一次命名填成十几层。
 */
function anchorRow(
  a: { id: string; anchor?: string },
  resolvedLabel: string,
  deps: PanelDeps,
  onSubmit?: () => void,
): HTMLElement {
  const box = document.createElement('form')
  box.className = 'popover-anchor'
  box.dataset.anchorFor = a.id
  const input = document.createElement('input')
  input.className = 'popover-anchor-input ui-field'
  input.dataset.anchorInput = a.id
  input.type = 'text'
  input.value = resolvedLabel
  input.placeholder = resolvedLabel
  input.spellcheck = false
  input.dataset.tip = t('ui.popover.anchorHint')
  const hint = document.createElement('div')
  hint.className = 'popover-note'
  hint.textContent = t('ui.popover.anchorNote')
  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'ui-btn'
  submit.textContent = t('ui.popover.anchorApply')
  const commit = (): void => {
    deps.setAnchor(a.id, anchorWriteOf(a.anchor, resolvedLabel, input.value))
    // 写回之后把自己的值调成真正的形态（空串 ⇒ 键被删掉，输入框跟着空）
    input.value = input.value.trim()
  }
  box.addEventListener('submit', (e) => {
    e.preventDefault()
    commit()
    onSubmit?.()
  })
  input.addEventListener('change', commit)
  box.append(input, submit, hint)
  return box
}

/**
 * 外链的**原地编辑行**：显示文字 ＋ 地址 ＋ 保存。
 *
 * 与锚文本行同一套提交时机（回车／失焦改值），差别是它有两个键：
 * 一起提交才不会有「地址改了、文字没改」的半批（撤销要一次回滚一整枚）。
 *
 * 地址合法性不在本文件判：命令入口会过 `core/link.ts` 的白名单并给一句话；
 * 这里只把两个值如实交出去，不悄悄改写用户输入。
 */
function linkRow(a: { id: string; v: string; url: string }, deps: PanelDeps): HTMLElement {
  const box = document.createElement('form')
  box.className = 'popover-anchor'
  box.dataset.linkFor = a.id
  const text = document.createElement('input')
  text.className = 'popover-anchor-input ui-field'
  text.dataset.linkText = a.id
  text.type = 'text'
  text.value = a.v
  text.placeholder = t('ui.link.textPlaceholder')
  text.dataset.tip = t('ui.link.editText')
  text.spellcheck = false
  const url = document.createElement('input')
  url.className = 'popover-anchor-input ui-field'
  url.dataset.linkUrl = a.id
  url.type = 'text'
  url.value = a.url
  url.placeholder = t('ui.link.urlPlaceholder')
  url.dataset.tip = t('ui.link.editUrl')
  url.spellcheck = false
  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'ui-btn'
  submit.textContent = t('ui.link.apply')
  const note = document.createElement('div')
  note.className = 'popover-note'
  note.textContent = t('ui.link.editNote')
  const commit = (): void => {
    deps.setLink(a.id, text.value, url.value)
  }
  box.addEventListener('submit', (e) => {
    e.preventDefault()
    commit()
  })
  text.addEventListener('change', commit)
  url.addEventListener('change', commit)
  box.append(text, url, submit, note)
  return box
}

/** 外链输入框的宿主能力（装配层注入；本文件不认识「怎么写进正文」） */
export interface LinkComposerDeps {
  /** 真的写进去（校验已过）；由装配层走命令，浮层自己不碰模型 */
  insert: (url: string, text: string) => void
  /** 校验没过的那句话（缺省则静默） */
  toast?: (text: string, kind?: 'ok' | 'warn' | 'info') => void
}

/** 数学式源表单的宿主能力：编辑已有公式与插入新公式共用同一张表单。 */
export interface MathFormDeps {
  title: string
  tex: string
  display: boolean
  /** 探针/数据属性用的稳定键：已有 run id 或 `'new'` */
  sourceKey: string
  submitText: string
  note: string
  /** 插入面不允许空源（空原子/空块没有意义）；编辑已有公式允许清空 */
  allowEmpty: boolean
  autoFocus: boolean
  onSubmit: (tex: string) => void
  onCancel: () => void
}

/**
 * **一张数学式表单，两用**：编辑已有 run（`allowEmpty`）与插入新公式（`!allowEmpty`）。
 *
 * 为什么插入也要先开表单、而不是先插一枚空原子再打开编辑器：空原子会留在句子里
 * （实测：取消后模型多一枚 `tex:''` 的 MathRun，屏幕上出现“添加公式”死原子，
 * 还要再删一次）。插入面**提交才写**，取消一个字节都不落。
 */
export function renderMathForm(host: HTMLElement, deps: MathFormDeps): void {
  const h = document.createElement('h4')
  h.textContent = deps.title
  const form = document.createElement('form')
  form.className = 'popover-math'
  form.dataset.mathFor = deps.sourceKey
  const sourceLabel = document.createElement('label')
  sourceLabel.className = 'popover-note'
  sourceLabel.textContent = t('ui.math.sourceLabel')
  const textarea = document.createElement('textarea')
  textarea.className = 'popover-anchor-input ui-field math-source'
  textarea.dataset.mathSource = deps.sourceKey
  textarea.rows = 3
  textarea.spellcheck = false
  textarea.value = deps.tex
  textarea.placeholder = t('ui.math.placeholder')
  const previewLabel = document.createElement('div')
  previewLabel.className = 'popover-note'
  previewLabel.textContent = t('ui.math.previewLabel')
  const preview = document.createElement('div')
  preview.className = 'math-preview'
  preview.dataset.mathPreview = deps.sourceKey
  const note = document.createElement('div')
  note.className = 'popover-note'
  note.textContent = deps.note
  const row = document.createElement('div')
  row.className = 'row'
  const apply = document.createElement('button')
  apply.type = 'submit'
  apply.className = 'ui-btn'
  apply.textContent = deps.submitText
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'ui-btn ui-btn--ghost'
  cancel.textContent = t('ui.math.cancel')
  cancel.addEventListener('click', deps.onCancel)
  let raf = 0
  const paint = (): void => {
    if (raf !== 0) return
    raf = requestAnimationFrame(() => {
      raf = 0
      renderMathInto(preview, textarea.value, { display: deps.display, preview: true })
    })
  }
  const syncSubmit = (): void => {
    apply.disabled = !deps.allowEmpty && textarea.value.trim() === ''
  }
  textarea.addEventListener('input', () => {
    paint()
    syncSubmit()
  })
  textarea.addEventListener('keydown', (e) => {
    /**
     * **输入面自己接住的键不再冒到全局键位表**。
     *
     * 实测（2026-12-13）：⌘↵ 应用公式时，事件继续冒泡，命中全局的
     * 「切换任务状态」自动化——公式写对了，却多出一条无关的撤销条目与 toast。
     * 与代码岛对 Mod-Enter 的 `stopPropagation` 同一条纪律：一键一主，
     * 输入面处理过的组合不再让全局再跑一次。
     */
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      deps.onCancel()
      return
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      form.requestSubmit()
    }
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    if (!deps.allowEmpty && textarea.value.trim() === '') return
    deps.onSubmit(textarea.value)
  })
  row.append(apply, cancel)
  form.append(sourceLabel, textarea, previewLabel, preview, row, note)
  host.append(h, form)
  syncSubmit()
  paint()
  if (deps.autoFocus) {
    requestAnimationFrame(() => {
      if (!textarea.isConnected) return
      // 用户已经点进来/开始打字 ⇒ 不要用「聚焦到末尾」把光标抢走（与 fill 的竞态同一条）。
      if (document.activeElement === textarea) return
      textarea.focus()
      const end = textarea.value.length
      textarea.setSelectionRange(end, end)
    })
  }
}

/** **插入数学式/数学块**的表单（提交才落库；取消无痕）。 */
export interface MathComposerDeps {
  kind: 'inline' | 'block'
  insert: (tex: string) => void
  close: () => void
}

export function renderMathComposer(host: HTMLElement, deps: MathComposerDeps): void {
  renderMathForm(host, {
    title: t(deps.kind === 'inline' ? 'ui.math.insertInline' : 'ui.math.insertBlock'),
    tex: '',
    display: deps.kind === 'block',
    sourceKey: 'new',
    submitText: t('ui.math.insert'),
    note: t('ui.math.composerNote'),
    allowEmpty: false,
    autoFocus: true,
    onSubmit: deps.insert,
    onCancel: deps.close,
  })
}

export function showAtomPopover(
  deps: PanelDeps,
  a: RunWithId,
  rect: DOMRect | null | (() => DOMRect | null),
  fields?: ObjFieldDeps,
  opts?: {
    /**
     * 打开后把焦点放进哪一类输入框。
     *
     * 入口来自右键菜单的「修改显示名…／编辑链接…」：用户是**为了改它**才点的，
     * 再让他自己点一下输入框就多了一步。右键菜单开的详情浮层不传它 ——
     * 那个入口的主语是「看看这是什么」，抢焦点会盖掉诊断信息。
     */
    focus?: 'anchor' | 'link' | 'math'
    /** 这次打开的触发者（点的那枚原子）；同一枚再点一次＝收起（run id 是稳身份） */
    trigger?: { el?: HTMLElement; key?: string }
  },
): void {
  let focusEl: HTMLElement | null = null
  deps.openPopover((host) => {
    // 改名只问一个值 ⇒ 与右键菜单同一档宽（standard），由 layers 的宽度原语解析
    if (opts?.focus === 'anchor') host.dataset.rename = '1'
    if (a.t === 'ref') {
      const target = a.to ? deps.findBlock(a.to) : undefined
      // 显示名与状态**现算**（`core/ref.ts`）：run 上的名字快照只是 fallback，
      // popover 上写旧名字等于给用户一份过期的真相。
      const view = resolveRef((id) => deps.findBlock(id), a)
      const kind = refRunKind(a, view)
      /**
       * 实例经字段手柄／右键菜单打开的浮层 = **这条记录的字段卡**；标签类/普通引用仍走下面的详情。
       *
       * 判据是**这一枚 run 屏幕上的种类**（`flavor:'#'` ＋ 目标带归属才是实例），
       * 不是目标块自己的 `view.kind`：普通引用指向带标签的块仍是普通引用，要能改锚文本。
       * 记录被改成别的东西之后，浮层自然换回详情，不留一个指向旧语义的编辑面。
       */
      if (kind === 'obj' && target && fields) {
        renderObjFields(host, target, fields, view.label, a.id, deps.shortId, deps)
        return
      }
      const h = document.createElement('h4')
      h.textContent = t('ui.popover.refTitle', { label: view.label })
      const dl = document.createElement('dl')
      const rows: [string, string][] = [
        [t('ui.popover.atomId'), a.id],
        [
          t('ui.popover.target'),
          a.to ? (target ? a.to : `${a.to} ${t('ui.popover.targetMissing')}`) : t('ui.common.none'),
        ],
        [t('ui.popover.state'), view.state],
        [t('ui.popover.flavor'), a.flavor ?? t('ui.common.none')],
      ]
      const desc = markDescriptors(a.marks)
      if (desc.length) rows.push([t('ui.popover.marks'), desc.join('+')])
      for (const [k, v] of rows) {
        const dt = document.createElement('dt')
        dt.textContent = k
        const dd = document.createElement('dd')
        dd.textContent = v
        dl.append(dt, dd)
      }
      const note = document.createElement('div')
      // 间距/颜色走类与 token（原来这里是两条内联 style，字面量散在 TS 里）
      note.className = 'popover-note'
      note.textContent = view.state === 'dangling' ? t('ui.popover.danglingNote') : t('ui.popover.refNote')
      /**
       * **锚文本输入框**：这一处显示什么（留空 ＝ 用目标现在的名字）。
       *
       * ⚠️ `flavor:'#'` 的一枚**不给**这个入口：它的语义是「提及这个标签」，
       *    显示成 `#自定义` 就成了一句谎话——先不放宽，口子留给真实需求。
       * ⚠️ 它是锚文本的**唯一**入口：正文流里的原子不可编辑（不可分契约），
       *    就地打字改不动它，也不该改得动。
       */
      const anchorBox = a.flavor === '#' ? null : anchorRow(a, view.label, deps, opts?.focus === 'anchor' ? () => deps.closePopover() : undefined)
      if (opts?.focus === 'anchor' && anchorBox) focusEl = anchorBox.querySelector('input')
      const row = document.createElement('div')
      row.className = 'row'
      if (target) {
        const open = document.createElement('button')
        open.type = 'button'
        open.textContent = t('ui.popover.openPage')
        open.addEventListener('click', (e) => {
          deps.closePopover()
          deps.openBlock(target.id, openActionOf(e))
        })
        row.appendChild(open)
      }
      /**
       * **展开成一块**：镜像与大纲表格是同一个动作的两种看法（见 `core/embed.ts`）。
       *
       * 为什么放在引用浮层：用户此刻指着的就是「这一处引用」，摊开它是最少移动的一步。
       * 浮层只报「哪一枚、哪种看法」；摘原子与插块由命令层一笔事务做完。
       */
      if (target && a.to) {
        const mirror = document.createElement('button')
        mirror.type = 'button'
        mirror.textContent = t('ui.embed.asMirror')
        mirror.addEventListener('click', () => {
          deps.closePopover()
          deps.embedAtom(a.id, 'mirror')
        })
        const table = document.createElement('button')
        table.type = 'button'
        table.textContent = t('ui.embed.asTable')
        table.addEventListener('click', () => {
          deps.closePopover()
          deps.embedAtom(a.id, 'table')
        })
        row.append(mirror, table)
      }
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = kind === 'tag' ? t('ui.atom.removeInlineTag') : kind === 'obj' ? t('ui.atom.removeInlineInstance') : t('ui.atom.removeRef')
      del.addEventListener('click', () => {
        deps.closePopover()
        deps.removeAtom(a.id)
      })
      row.appendChild(del)
      /**
       * 锚文本在前、诊断在后：这一层浮层的**主语**是「这一处引用」，而
       * `atomId / target / state / flavor` 是排查用的细节。把输入框压在四行诊断表
       * 下面，等于让每个想改名字的人都先读一遍内部字段。
       */
      if (anchorBox) host.append(h, anchorBox, row, dl, note)
      else host.append(h, dl, note, row)
      return
    }
    if (a.t === 'link') {
      const h = document.createElement('h4')
      h.textContent = t('ui.popover.linkTitle', { label: a.v })
      const dl = document.createElement('dl')
      const rows: [string, string][] = [
        [t('ui.popover.atomId'), a.id],
        [t('ui.popover.url'), a.url],
      ]
      const desc = markDescriptors(a.marks)
      if (desc.length) rows.push([t('ui.popover.marks'), desc.join('+')])
      for (const [k, v] of rows) {
        const dt = document.createElement('dt')
        dt.textContent = k
        const dd = document.createElement('dd')
        dd.textContent = v
        dl.append(dt, dd)
      }
      const edit = linkRow(a, deps)
      if (opts?.focus === 'link') focusEl = edit.querySelector('input')
      const row = document.createElement('div')
      row.className = 'row'
      /**
       * **「打开」**：与点正文里那一枚走**同一条命令**（`core.link/open`），
       * 所以「点链接」和「点这个按钮」不会有能开/不能开的分叉；
       * 非 http(s) 的协议由那一条链路拦下并给文案，浮层也照做（关闭后提示）。
       */
      const open = document.createElement('button')
      open.type = 'button'
      open.dataset.linkOpen = a.id
      open.textContent = t('ui.popover.openLink')
      open.addEventListener('click', () => {
        deps.closePopover()
        deps.openLink(a.id)
      })
      const del = document.createElement('button')
      del.type = 'button'
      del.textContent = t('ui.atom.removeLink')
      del.addEventListener('click', () => {
        deps.closePopover()
        deps.removeAtom(a.id)
      })
      row.append(open, del)
      /**
       * 编辑行在前、诊断在后：与引用那一条同一条理由 —— 打开这一层是为了改它，
       * 不是为了看 `atomId`。
       */
      host.append(h, edit, row, dl)
      return
    }
    if (a.t === 'math') {
      /**
       * **数学式的唯一编辑面**：源在 run 里，渲染是只读投影。
       *
       * 为什么不是「在公式上直接打字」：原子占 1 格的契约（plain 偏移、IME、读回配对）
       * 全部建立在「这一格不可分割」上；给它在流里开一个内部编辑器会让三条同时失效。
       * 浮层把「源」与「渲染」并排：改的是源，看到的是它此刻的样子。
       * 插入面走 `renderMathComposer`（提交才落库）；这一支只编辑已有 run。
       */
      renderMathForm(host, {
        title: t('ui.math.editTitle'),
        tex: a.tex,
        display: a.display === true,
        sourceKey: a.id,
        submitText: t('ui.math.apply'),
        note: t('ui.math.note'),
        allowEmpty: true,
        autoFocus: opts?.focus === 'math',
        onSubmit: (tex) => {
          deps.setMath(a.id, tex)
          deps.closePopover()
        },
        onCancel: () => deps.closePopover(),
      })
      return
    }
    const h = document.createElement('h4')
    h.textContent = t('ui.popover.imageTitle', { label: a.label ?? a.asset.slice(0, 8) })
    /**
     * 详情浮层里的字段**全是现算**的：hash 是 run 上唯一落盘的东西，
     * `mime/size/state` 归资产库（`AssetMeta`／`AssetView`），不在正文里存第二份。
     * 库打不开 ⇒ 那几格显示「不可用」，而不是让整个浮层失败。
     */
    const meta = assetMetaOf(a.asset)
    const view = assetViewOf(a.asset)
    const dl = document.createElement('dl')
    const rows: [string, string][] = [
      [t('ui.popover.assetHash'), a.asset],
      [t('ui.popover.state'), view.state],
      [t('ui.popover.size'), `${view.w ?? meta?.w ?? '?'}×${view.h ?? meta?.h ?? '?'}`],
      [
        t('ui.popover.mimeBytes'),
        meta ? `${meta.mime} / ${meta.size}` : t('ui.popover.assetNoMeta'),
      ],
    ]
    for (const [k, v] of rows) {
      const dt = document.createElement('dt')
      dt.textContent = k
      const dd = document.createElement('dd')
      dd.textContent = v
      dl.append(dt, dd)
    }
    const note = document.createElement('div')
    note.className = 'popover-note'
    note.textContent =
      view.state === 'pending'
        ? t('ui.popover.assetPendingNote')
        : view.state === 'missing'
          ? t('ui.popover.assetMissingNote')
          : view.state === 'unavailable'
            ? t('ui.popover.assetUnavailableNote')
            : t('ui.popover.assetNote')
    const row = document.createElement('div')
    row.className = 'row'
    const del = document.createElement('button')
    del.type = 'button'
    del.textContent = t('ui.atom.removeImage')
    del.addEventListener('click', () => {
      deps.closePopover()
      deps.removeAtom(a.id)
    })
    row.appendChild(del)
    host.append(h, dl, note, row)
    /**
     * 引用类浮层里**要选值**（记录字段卡的下拉、引用换目标）：取值菜单是这一格的动作，
     * 卡必须留着。传 `hostsMenus` 让它成为菜单的宿主面（菜单抬到宿主之上，不拆卡）。
     */
  }, rect, opts?.trigger, undefined, {
    hostsMenus: a.t === 'ref',
    ...(opts?.focus === 'anchor' ? { width: 'standard' as MenuWidthTier } : {}),
  })
  /**
   * 等这一帧挂好再聚焦：`openPopover` 里的 render 是同步跑的，但浮层的位置
   * 在 append 之后才由 `placePopover` 写；先焦点后落位会让浏览器按旧位置滚一下。
   *
   * 改名入口（`focus: 'anchor'`）顺带**全选**：预填的是现在的名字，用户来这里是为了
   * 换掉它——直接打字就是替换，要微调按 ←/→。详情入口（右键菜单）不抢焦点、不选。
   */
  if (opts?.focus) {
    requestAnimationFrame(() => {
      focusEl?.focus()
      if (opts.focus === 'anchor' && focusEl instanceof HTMLInputElement) focusEl.select()
      if (opts.focus === 'math' && focusEl instanceof HTMLTextAreaElement) {
        const end = focusEl.value.length
        focusEl.setSelectionRange(end, end)
      }
    })
  }
}

export function openDrawerFor(deps: PanelDeps, kind: PanelKind): void {
  if (kind === 'context') {
    const ctx = deps.ctx()
    const refd = new Set(referencedKeys())
    const usedBy = new Map<string, string[]>()
    for (const b of BINDINGS) {
      if (!b.when) continue
      for (const m of b.when.matchAll(/[A-Za-z_$][A-Za-z0-9_$.]*/g)) {
        const w = m[0]
        if (['true', 'false', 'null', 'undefined', 'in', 'not'].includes(w)) continue
        const arr = usedBy.get(w) ?? []
        arr.push(`${b.kind}:${b.key ?? b.command}`)
        usedBy.set(w, arr)
      }
    }
    deps.openDrawer(t('ui.drawer.contextTitle'), (host) => {
      const intro = document.createElement('p')
      intro.style.color = 'var(--ui-text-tertiary)'
      intro.textContent = t('ui.drawer.contextIntro')
      host.appendChild(intro)
      const table = document.createElement('table')
      table.innerHTML = t('ui.drawer.contextTableHead')
      for (const [k, v] of Object.entries(ctx).sort((a, b) => a[0].localeCompare(b[0]))) {
        const tr = document.createElement('tr')
        tr.innerHTML =
          `<td class="mono">${refd.has(k) ? '◆ ' : ''}${escapeHtml(k)}</td>` +
          `<td class="mono">${escapeHtml(fmtVal(deps.shortId, k, v))}</td>` +
          `<td class="mono">${escapeHtml((usedBy.get(k) ?? []).join(', '))}</td>`
        table.appendChild(tr)
      }
      host.appendChild(table)
      const h = document.createElement('h5')
      h.textContent = t('ui.drawer.contextSnapshot', { commands: ALL_COMMANDS.length, bindings: BINDINGS.length })
      host.appendChild(h)
      const pre = document.createElement('pre')
      pre.textContent = JSON.stringify(ctx, null, 2)
      host.appendChild(pre)
    })
    return
  }
  if (kind === 'bindings') {
    deps.openDrawer(t('ui.drawer.bindingsTitle'), (host) => {
      const intro = document.createElement('p')
      intro.style.color = 'var(--ui-text-tertiary)'
      intro.textContent =
        t('ui.drawer.bindingsIntro1', { commands: ALL_COMMANDS.length, bindings: BINDINGS.length }) + t('ui.drawer.bindingsIntro2')
      host.appendChild(intro)
      for (const kind of ['keymap', 'menu', 'slash', 'selection'] as const) {
        const rows = BINDINGS.filter((b) => b.kind === kind)
        const h = document.createElement('h5')
        h.textContent = `${kind}（${rows.length}）`
        host.appendChild(h)
        const table = document.createElement('table')
        table.innerHTML = t('ui.drawer.bindingsTableHead')
        for (const b of rows) {
          const name = b.command ?? b.submenu ?? ''
          const decl = deps.decl(name)
          const tr = document.createElement('tr')
          tr.innerHTML =
            `<td class="mono">${escapeHtml(b.key ? keyLabel(b.key, deps.isMac()) : (b.group ?? ''))}</td>` +
            `<td>${escapeHtml(decl?.title ?? name)}<br><span class="mono" style="color:var(--ui-text-tertiary)">${escapeHtml(name)}</span></td>` +
            `<td class="mono">${escapeHtml(b.when ?? t('ui.common.always'))}</td>` +
            `<td class="mono">${b.layer}</td>`
          table.appendChild(tr)
        }
        host.appendChild(table)
      }
    })
    return
  }
  if (kind === 'shortcuts') {
    deps.openDrawer(t('ui.drawer.shortcutsTitle'), (host) => {
      const rows = keymapRows()
      const table = document.createElement('table')
      table.innerHTML = t('ui.drawer.shortcutsTableHead')
      for (const r of rows) {
        const decl = deps.decl(r.command)
        const tr = document.createElement('tr')
        tr.innerHTML =
          `<td class="mono">${escapeHtml(keyLabel(r.key, deps.isMac()))}</td>` +
          `<td>${escapeHtml(decl?.title ?? r.command)}</td>` +
          `<td class="mono">${escapeHtml(r.when || t('ui.common.always'))}</td>`
        table.appendChild(tr)
      }
      host.appendChild(table)
      const h = document.createElement('h5')
      h.textContent = t('ui.drawer.shortcutsNote1')
      host.appendChild(h)
      const p = document.createElement('p')
      p.style.color = 'var(--ui-text-tertiary)'
      p.textContent = t('ui.drawer.shortcutsNote2')
      host.appendChild(p)
    })
    return
  }
  deps.openDrawer(t('ui.drawer.modelTitle'), (host) => {
    const p = document.createElement('p')
    p.style.color = 'var(--ui-text-tertiary)'
    p.textContent = t('ui.drawer.modelNote')
    host.appendChild(p)
    const pre = document.createElement('pre')
    pre.textContent = JSON.stringify(
      { page: { id: deps.page().id, title: plainText(deps.page().content) }, roots: deps.roots() },
      null,
      2,
    ).slice(0, 20000)
    host.appendChild(pre)
  })
}

