/**
 * **块标**：这一块的身份件，也是它的**打开入口**——左键＝聚焦/打开、右键＝块菜单、
 * 拖动＝移动（行为由事件表接 `data-focus-for`／`data-drag-for`，这里只出形状）。
 *
 * 单独成一个模块，是因为它不只住在编辑器行里：**非编辑态的投影**（卡片视图）也要画
 * 同一颗块标——否则阅读态里「点它打开」就没有入口，而另画一颗按钮就是第二套词表。
 * 一份画法，两处挂点。
 *
 * 「常驻还是按需」由宿主决定（`handle` 那一项），形状不因此变化：
 * 信号回答「这是哪类东西」（结构旗），脸回答「这是哪一个东西」（`_icon`／借标签的形），
 * 色是两者的涂料（`--identity-c`／`--identity-ring` 写在这个元素上，CSS 决定染点还是染脸）。
 */
import {
  assetOf,
  colorOfByFind,
  explicitFaceOfByFind,
  faceOfByFind,
  iconOf,
  identityDotColor,
  identityRingGradient,
  isAutoMirrorAliasRoot,
  isPropDefBlock,
  isQueryBlock,
  type Block,
  type FindBlock,
} from '../../core/index.ts'
import { createIcon, renderIcon } from '../icons.ts'
import { assetFaceIconOf, assetViewOf } from '../asset-views.ts'
import { t } from '../../core/infra/msg.ts'

export interface MarkerOpts {
  /** 引用解析（脸与色都要顺着标签看）；不传＝只看块自己显式写的值 */
  find?: FindBlock
  /** `data-focus-for` 指到哪一块（普通行＝自己；投影行＝源） */
  targetId: string
  /**
   * **是不是把手**：真＝可拖动（编辑器行与记录面读态；拖动＝移动这一块）。
   *
   * ⚠️ 读态面传 `true` 就必须自己接 `[data-drag-for]` 的起拖与落点；
   *    不接就别传——画一枚拖不动的把手比不画更糟。
   */
  handle?: boolean
  /**
   * **投影行要画源的脸**：露面宿主块自己没有身份（它只是一次露面），
   * 块标上那枚字回答的是「我露的是哪一块」——所以脸取源，不取宿主。
   *
   * 给出这个块 ⇒ 块标是**露面徽章**（虚线圆 ＋ 源的脸，见 CSS）：与镜像那枚同一档，
   * 环里的脸说「是哪一块」。不给 ⇒ 普通块标，脸取自己。
   */
  source?: Block
  /**
   * **块标位置画文字**（有序列表的现算序号）。给了就替代脸/点：一个槽只放一个记号，
   * 编号是这一行在兄弟里的位置，比脸更该常驻。
   */
  markerText?: string
  /**
   * **自动镜像根行**：脸只认用户显式 `_icon`（含借主标签的显式脸），不吃结构旗回落。
   * 无自定义图标时中心保持普通圆点——虚线圈已经说了「这是一面镜像」，
   * 再叠标签默认 `#`／查询漏斗等结构旗读成第二个身份。
   */
  mirrorRoot?: boolean
  /**
   * **镜像根行折起时的中心标记**：不论自动镜像、显式镜像还是页镜像，折起后中心固定画 M
   * （Mirror 首字母，与源块的脸无关）——折叠态把源的脸藏了，M 重新说明这一行是镜像；
   * 展开态不显示，仍由源的脸说话。
   */
  mirrorMark?: boolean
  /** 文档呈现：抓手是悬停整行才浮出的胶囊，前半截画这一行是什么类型，点它开菜单 */
  docIcon?: string
}

export function buildMarker(b: Block, o: MarkerOpts): HTMLElement {
  const marker = document.createElement('span')
  marker.className = 'marker bullet'
  marker.dataset.focusFor = o.targetId
  marker.dataset.tip = t(o.docIcon !== undefined ? 'ui.block.docHandleHint' : 'ui.block.focusHint')
  if (o.handle === true) {
    marker.classList.add('handle')
    // 抓手图标：**悬停才现**（块标 hover 时把点换成 grip）
    const grip = document.createElement('span')
    grip.className = 'grip'
    if (o.docIcon !== undefined) {
      grip.dataset.doc = '1'
      const kind = document.createElement('span')
      kind.className = 'grip-kind'
      renderIcon(kind, o.docIcon, 'list', 'sm')
      grip.appendChild(kind)
    }
    grip.appendChild(createIcon('grip-vertical', 'sm'))
    marker.appendChild(grip)
    marker.draggable = true
    marker.dataset.dragFor = o.targetId
  }
  /*
   * 镜像根行折叠态的 M 标记：折叠把源的脸藏了，中心固定画 M（Mirror 首字母）说明
   * 这一行是镜像，与源块的脸无关（具名页面与标签的自动镜像只留圆点）。始终渲染、由 CSS 控显隐
   * （展开隐藏、折叠未悬停显出）；marker.ts 不知道折叠态，折叠是 DOM 上的 data-collapsed。
   * 图标走 sm（14px），落在与普通块标同一个 18px 底盘/外圈里；用 letter-m 而非
   * circle-letter-m——后者自带一个环，会和外圈虚线叠成双环。
   *
   * 必须画在 markerText 的提前 return 之前：镜像标题块（H1-H6／¶／序号）走的正是
   * 那条分支，放后面就永远执行不到——折叠时 H2 隐去、M 又没渲染，只剩空圈。
   */
  const titleMirror = o.mirrorRoot && isAutoMirrorAliasRoot(b)
  if (o.mirrorMark === true && !titleMirror) {
    const mirrorMark = document.createElement('span')
    mirrorMark.className = 'marker-mirror-mark'
    renderIcon(mirrorMark, 'lucide:letter-m', 'letter-m', 'sm')
    marker.appendChild(mirrorMark)
  }
  /**
   * **有序列表/段落/标题：槽里写文字**，不画脸。文字是这一行的样式图例
   * （`1.`／`¶`／`H2`），颜色仍取身份色（涂料不是形状），但不画 ≥2 色环——
   * 环是圆点专属，套在文字外面读成一枚徽章。
   */
  if (o.markerText !== undefined) {
    marker.classList.add('marker-text')
    const text = document.createElement('span')
    text.className = 'marker-mark'
    text.textContent = o.markerText
    marker.appendChild(text)
    const idc = colorOfByFind(b, o.find)
    const dot = identityDotColor(idc)
    if (dot !== undefined) marker.style.setProperty('--identity-c', dot)
    return marker
  }
  /**
   * **块标＝脸位**：用户配的 `_icon`（脸）优先，缺省回落结构旗（标签=hash／查询=漏斗／
   * 定义=滑杆／代码=尖括号），再缺省借主标签的形（只取归属序第一枚的显式 `_icon`，没有就没有）；
   * 都没有就是圆点（无脸默认）。
   *
   * ⚠️ 投影行取**源**的脸（`o.source`）：宿主块自己只是一次露面、没有身份；
   *    源的脸画在虚线徽章里，同一块在原位与露面处就认得出是同一块。
   *    源是页这类自位不借角色图标的块时，补一指位档（file）——
   *    徽章那一格里没有内容形态可读，只剩这枚字能回答「露的是哪一块」。
   *
   * ⚠️ 行为与脸无关：块标上的脸**不挂任何事件**——点它还是聚焦/打开，拖动还是把手的事。
   * ⚠️ 图标与点互斥（CSS），悬停时都让位给抓手。
   */
  const faceBlock = o.source ?? b
  let face =
    o.mirrorRoot === true
      ? (titleMirror ? undefined : explicitFaceOfByFind(faceBlock, o.find))
      : (faceOfByFind(faceBlock, o.find) ?? (o.source ? iconOf(o.source) : undefined))
  /**
   * **资产子类是 mime 分支**：没有显式脸时用图/书形回答「这是哪类东西」。
   *
   * 判据与身体分派同一份（`assetFaceIcon` ← 来源的 mime）——不落盘、不改模型：
   * 同一份字节换个格式（不可能原地换 hash）才换脸；视频与在线视频共用同一常量。
   * 显式 `_icon`／借形仍优先：用户给的脸比结构信号更具体。库内字节没就绪时不猜 mime。
   */
  if (o.mirrorRoot !== true && face === undefined) {
    const hash = assetOf(faceBlock)
    const ready = hash === '' || assetViewOf(hash).state === 'ready'
    const icon = ready ? assetFaceIconOf(faceBlock) : undefined
    if (icon !== undefined) face = icon
  }
  if (face !== undefined) {
    marker.classList.add(isPropDefBlock(faceBlock) ? 'marker-schema' : isQueryBlock(faceBlock) ? 'marker-query' : 'marker-face')
    const ico = document.createElement('span')
    ico.className = 'marker-ico'
    /**
     * 脸画 md（16px）：它是用户挑的数据，不吃发丝线的亏（24 网格 2px 描边缩到 sm 的 14px
     * 只剩 1.17px，抗锯齿后发灰）——与页/日记脸、查询标记菜单同档；铬件（抓手/折叠箭头）才用 sm。
     *
     * 露面行不再降档：状态虚线圈挂在 `.left::after`（直径＝底盘 18px），与身份位分层，
     * 16px 脸落在 18px 圈里每边留 1px，不必为塞进圈把脸压小。同一张脸在原位与露面处同档。
     */
    renderIcon(ico, face, 'circle-help', 'md')
    marker.appendChild(ico)
    // 属性定义的正文是定义名，行内改不了；悬停块标时把「它是什么」说清
    if (isPropDefBlock(faceBlock)) marker.dataset.tip = t('ui.block.schemaHint')
  }
  /**
   * **自位色＝涂料，不是形状**：色只染「当前的形状」，不与形状竞争。
   * 自己的显式 `_color`／恰一个有色标签的借色 → 染点或染脸（`.marker-ico` 的描边
   * 吃 `--identity-c`，emoji 自带色免疫——它是字面文本）；
   * ≥2 个有色标签在**圆点形态**＝内点＋外环：内点取第一个有色标签
   * （`_tags` 序，主标签可读），外环是按序最多前四色的 conic——环说「不止一个」。
   *
   * **环是圆点专属的**：槽里已经有脸时环撤销——脸已经在说「主标签是谁」，
   * 再叠环是两个声音抢一个槽；此时色降级为染脸。
   */
  const idc = colorOfByFind(b, o.find)
  const dot = identityDotColor(idc)
  if (dot !== undefined) marker.style.setProperty('--identity-c', dot)
  const ring = identityRingGradient(idc)
  if (ring !== undefined && face === undefined) {
    marker.style.setProperty('--identity-ring', ring)
    const ringEl = document.createElement('span')
    ringEl.className = 'marker-ring'
    marker.appendChild(ringEl)
  }
  return marker
}

/** 活动行的标签身份变化：只对账脸与色，不摘块标本身或抓手。形状仍由 buildMarker 唯一决定。 */
export function refreshMarkerIdentity(marker: HTMLElement, b: Block, o: MarkerOpts): void {
  const fresh = buildMarker(b, { ...o, handle: false, mirrorMark: false })
  for (const cls of ['marker-schema', 'marker-query', 'marker-face']) {
    marker.classList.toggle(cls, fresh.classList.contains(cls))
  }
  for (const prop of ['--identity-c', '--identity-ring']) {
    const value = fresh.style.getPropertyValue(prop)
    if (marker.style.getPropertyValue(prop) === value) continue
    if (value === '') marker.style.removeProperty(prop)
    else marker.style.setProperty(prop, value)
  }
  for (const selector of ['.marker-ico', '.marker-ring']) {
    const current = marker.querySelector(':scope > ' + selector)
    const next = fresh.querySelector(':scope > ' + selector)
    if (current?.outerHTML === next?.outerHTML) continue
    if (!next) current?.remove()
    else if (current) current.replaceWith(next)
    else marker.appendChild(next)
  }
}
