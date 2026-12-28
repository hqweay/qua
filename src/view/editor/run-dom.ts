/**
 * 行内原子的 DOM 构建器：run 原子、标签 chip、引用数徽标——一族**零状态**的纯构建器
 * （吃 run ＋ 解析结果，吐元素），`block-dom.ts` 从这里再导出，对外的符号名不变。
 *
 * 为什么单独一个文件：`block-dom.ts` 守的是**行**的契约（`.blk`／`.tx`／`data-depth`），
 * 这一族守的是**格内**的原子形状（`.atom`／`data-atom-id`／`data-ref-to`／`tag-chip`）。
 * 两份契约各自集中一处才守得住；值控件的表格/卡片/选择器也直接吃这一族
 * （`view-table`／`view-cards`／`mark-picker`），不必先造一行。
 */
import { assetRunVisibleText, identityColorCss, refRunKind, showsTargetName, type RefView } from '../../core/index.ts'
import { CARD_ARROW, isHexColor, type AssetRun, type CardDir, type MarkKind, type RunWithId } from '../../core/model/runs.ts'
import { isImageMime, type AssetView } from '../../core/infra/assets.ts'
import { t } from '../../core/infra/msg.ts'
import { createIcon, renderIcon } from '../icons.ts'
import { attachLinkFavicon } from '../link-favicons.ts'
import { renderMathInto } from '../math.ts'
import type { RefSummary } from '../../core/views/ref-sources.ts'

const CARD_DIR_TIP = {
  forward: 'ui.card.dirForward',
  back: 'ui.card.dirBack',
  both: 'ui.card.dirBoth',
} as const satisfies Record<CardDir, string>

/**
 * 格式键 → 语义标签：core 五种用语义标签（复制出去也是对的），带值两种用 `span`。
 * 描述表替代 switch：加一种格式＝加一行，不是加一支分支。
 */
const MARK_TAG: Record<MarkKind, string> = {
  bold: 'strong',
  italic: 'em',
  underline: 'u',
  strike: 's',
  code: 'code',
  ink: 'span',
  bg: 'span',
}

export function tagForMark(k: MarkKind): string {
  return MARK_TAG[k]
}

/**
 * 值轴值的**样式落点**（渲染与查询预览共用这一份）：槽名由 CSS 按 `data-slot` 给（token 链）；
 * hex（自由色）没有槽规则，走身份色同一套程序化机制——solid（暗色提亮）／soft（15% 洗底，
 * 与槽位底同构：正文背景色不是色块，是高亮）。显式动作的可读性代价由用户担。
 */
export function applyMarkColor(el: HTMLElement, kind: MarkKind, v: string): void {
  if (!isHexColor(v)) return
  el.style[kind === 'ink' ? 'color' : 'background'] = identityColorCss(v, kind === 'ink' ? 'solid' : 'soft')
}

/**
 * 行内原子 run → inline 元素（**占 1 格**，不可编辑，可点开）。
 *
 * `view` 是**解析结果**（`core/ref.ts`），不是 run 上的名字快照：
 * 目标改名后快照是过期的字，显示的必须是 `view.label`。
 * `asset` 是资产**此刻**的样子（`view/asset-views.ts` 现算，不落盘）：
 * 图片不指向块，所以它没有 `RefView`，只有「字节在不在、URL 有没有」。
 */
export function makeRunEl(r: RunWithId, view?: RefView, asset?: AssetView, onAssetError?: (hash: string) => void): HTMLElement {
  const label =
    r.t === 'link'
      ? r.v
      : r.t === 'math'
        ? r.tex
        : r.t === 'card'
          ? CARD_ARROW[r.dir]
          : (view?.label ?? (r.t === 'ref' ? r.label : undefined) ?? (r.t === 'asset' ? (r.label ?? '') : ''))
  /**
   * 三种「标签样」的露面必须能一眼分清：
   *   · `tag`  —— 行内标签（指向标签类，`#名`，无底色）；
   *   · `obj`  —— 实例（指向一条记录，空心胶囊）；
   *   · `page` —— 普通引用（`[[名]]`）。
   * 判据来自 **run 的显式 flavor**（`tag`/`obj`/缺省），不看目标当前身份。
   */
  const kind = r.t === 'ref' ? refRunKind(r) : r.t
  const el = document.createElement('span')
  el.className = `atom atom-${kind}`
  if (view?.state === 'dangling') el.classList.add('dangling')
  const assetState = r.t === 'asset' ? (asset?.state ?? 'unavailable') : undefined
  /**
   * 资产的**呈现类**（`.atom-image` / `.atom-file`）与种类类（`.atom-asset`）分开：
   * 种类回答「这是什么 run」（读数、点击分流按它），呈现回答「现在画成图还是文件 chip」
   * （样式与探针按它）。两者会随字节到没到而变化，所以不能合成一个类名。
   */
  const assetPresentsAsImage =
    r.t === 'asset' && assetState === 'ready' && isImageMime(asset?.mime)
  if (r.t === 'asset') el.classList.add(assetPresentsAsImage ? 'atom-image' : 'atom-file')
  if (assetState && assetState !== 'ready') el.classList.add(assetState === 'pending' ? 'pending' : assetState === 'missing' ? 'missing' : 'unavailable')
  if (r.t === 'math') {
    el.classList.add('atom-math')
    if (r.display === true) el.classList.add('atom-math-display')
  }
  el.contentEditable = 'false'
  /**
   * **原子必须自己声明「不可拖」**：contenteditable 里拖一枚原子会把它的 DOM 搬到
   * 别的位置（甚至别的块），而模型里那一格没动 —— 重渲染后图会「消失」或「跑到别处」。
   * 拖拽重排是块级的（`.blk` 的把手），原子不参与。
   */
  el.draggable = false
  el.dataset.atomId = r.id
  /**
   * **种类进 DOM**（读数契约的一部分，不只是样式）：DOM 里有这一格、模型里却找不到
   * 对应 run 时，`readRuns` 要按它还原出同种的原子。缺了这一格，一张图会被兜底成
   * 「指向不存在页面的引用」—— 静默变成另一种东西。
   */
  el.dataset.atomKind = kind
  if (r.t === 'asset') el.dataset.assetHash = r.asset
  /**
   * **导航契约**（与读数契约分开）：`data-ref-to` ＝「这枚元素指向哪一块」。
   *
   * 它和 `data-atom-id` 是两个不同的事实，所以不能共用一个属性：
   *   · `data-atom-id` 是**这枚 run 的身份**（读数要按它把 run 原样带回，删引用也按它）；
   *   · `data-ref-to` 是**它的目标**（点了该去哪）。
   * 只有引用有目标：图片／外链是行内原子但不是块引用，没有这一格。
   *
   * ⚠️ 为什么值得单开一格而不是让事件层去认 `.atom`：块级标签 chip 与属性区的标签
   *    也是「指向某块的露面」，但它们没有 run、也不住在编辑器里。共用同一个属性之后，
   *    「点了一个指向 X 的露面」在每一处都是同一句话，不用为每种形状再写一条分支。
   */
  if (r.t === 'ref' && r.to) el.dataset.refTo = r.to
  if (r.t === 'ref' && r.date) el.dataset.refDate = r.date
  // 日期天还没物化：链接有效，但没有可预览的块——hover 预览据此让位给普通说明
  if (r.t === 'ref' && view?.state === 'pending') el.dataset.refPending = '1'
  /**
   * **替身染目标的身份色**（solid，字）：chip 染目标色是同一信号在块级替身上的发言，
   * 行内替身同一资格——色跟着块走，不跟着露面位置走。染字不染形状：三种行内
   * 露面靠形状分清（粗体下划线／实底 token／空心胶囊），色是叠加维度不抢形状。
   * 标签的 token 底一并换成该色的 soft 版（与行尾 chip 同一套），实例保持空心。
   * **用户对这一格的显式 ink 让位**（显式 > 派生）：run 带 ink mark 时不染，
   * 字色归 marks 的包装层。dangling 目标没有色，自然回落中性。
   */
  if (r.t === 'ref' && view?.state === 'resolved' && view.color && !r.marks?.ink) {
    el.style.color = identityColorCss(view.color)
    if (kind === 'tag') el.style.setProperty('--chip-bg', identityColorCss(view.color, 'soft'))
  }
  // ⚠️ 解析后的显示名**另存一份到 `data-ref-label`**：标签的 `.atom-label` 带 `#` 装饰
  //    （页引用是纯名字），而 run 上的名字快照是过期的 —— 给探针一个「此刻真的在显示什么」的读点。
  if (r.t === 'ref' || r.t === 'link' || r.t === 'asset' || r.t === 'math') el.dataset.refLabel = label
  /**
   * **tooltip 回答「指向谁」，不回答「这一处读作什么」**：显示名可以是 `*` 这类符号，
   * 用 `label` 做悬停提示等于让用户悬停出一枚 `*`。resolved 引用改用目标自己的名字
   * （`targetLabel`）；dangling 没有目标名，才退回显示名/快照。
   */
  const tipLabel = r.t === 'ref' && view?.state === 'resolved' ? (view.targetLabel ?? label) : label
  el.dataset.tip =
    r.t === 'asset'
      ? t(
          assetState === 'pending'
            ? 'ui.atom.assetPendingTitle'
            : assetState === 'missing'
              ? 'ui.atom.assetMissingTitle'
              : assetState === 'unavailable'
                ? 'ui.atom.assetUnavailableTitle'
                : 'ui.atom.imageTitle',
          { label },
        )
      : kind === 'math'
        ? t('ui.math.atomTitle', { tex: label })
        : r.t === 'card'
          ? t(CARD_DIR_TIP[r.dir])
        : kind === 'obj'
          ? t(view?.state === 'dangling' ? 'ui.atom.objDanglingTitle' : 'ui.atom.objTitle', { label: tipLabel })
          : kind === 'tag'
            ? t(view?.state === 'dangling' ? 'ui.atom.tagDanglingTitle' : 'ui.atom.tagTitle', { label: tipLabel })
            : t(
                view?.state === 'dangling'
                  ? 'ui.atom.pageDanglingTitle'
                  : view?.state === 'pending'
                    ? 'ui.atom.pagePendingTitle'
                    : 'ui.atom.pageTitle',
                { label: tipLabel },
              )
  if (kind === 'tag' || kind === 'obj') {
    /**
     * **行内标签**保留 `#名`；**行内实例只显示名字**（空心胶囊就是它的种类标记）。
     * `#` 是「标签」的书写标记，不该替记录发言——记录的容器形状已经在说「这是一条实例」。
     * ⚠️ 不要给实例加前置小方块：那是待办勾选框的形状，用户会以为点它能打勾。
     *
     * ⚠️ 它占正文 1 格（`data-atom-id`），但**不是** chip（不设 `data-tag-id`）：
     *    chip 的读数规则是「跳过、长度为 0」，而这一枚必须被读成 1 格，
     *    否则正文、光标会整体错位。
     */
    const text = document.createElement('span')
    text.className = 'atom-label'
    text.textContent = kind === 'obj' ? label : `#${label}`
    /**
     * **实例的字段入口**：只占那个已有的图标槽，不另加宽度——静止显块自己的状态，
     * 指上去变 chevron，点击开字段卡。没有字段 ⇒ 只剩名字，不假装有 body。
     * 标签类（`tag`）不加：它没有被归类到宿主，没有「这一格的值」可编辑。
     *
     * ⚠️ **普通块的前置脸已退场**（三种行内替身都不前置目标图标）：脸属于被指的对象，
     *    不属于每一次指向——名字已经唯一确定目标，脸只在块自身与导航列表出现。
     *    这里留下的图标槽只给**控件**（字段手柄），它不是装饰性身份。
     *
     * 入口在不在只看 `fields`，不看脸：脸回答「是哪一个」，字段入口回答「能不能
     * 就地配」——后者不该被前者的缺席否决，否则同样声明的两条记录一有一无。
     * idle 内容按「名词回答是谁，状态回答怎样」取：**块自己的状态图标**（与块行
     * gutter 同一枚）＞ **块标的脸**（`view.icon`）＞ 待命档 chevron。
     * 状态压过脸：名字已唯一确定目标，脸重复回答「是哪一个」，状态才带新信息；
     * 脸都没有时不画圆点（圆点进胶囊会被读成单选/勾选框），直接留待命档。
     */
    if (kind === 'obj' && view?.state === 'resolved' && view.fields) {
      el.append(makeFieldsHandle(r.id, view.statusIcon ?? view.icon), text)
    } else {
      el.append(text)
    }
  } else if (r.t === 'asset') {
    el.append(...assetAtomContent(r, asset, label, onAssetError))
  } else if (r.t === 'math') {
    /**
     * 数学式：原子只负责「不可分的一格」，渲染器负责里面长什么样。
     * 源为空时留一个空壳（`data-math-empty`），不画 KaTeX 的空错误盒；
     * 块的占位文案由行层给（与代码/图片同一条「空行要有脸」）。
     */
    if (r.tex.trim() === '') {
      const empty = document.createElement('span')
      empty.className = 'atom-math-empty'
      empty.textContent = t('ui.math.add')
      el.append(empty)
    } else {
      const render = document.createElement('span')
      render.className = 'atom-math-render'
      renderMathInto(render, r.tex, { display: r.display === true })
      el.append(render)
    }
  } else if (r.t === 'link') {
    /**
     * 外链：`v` 是**显示文本**（内容），`url` 是目标——两键分家，改名字不动地址。
     * 仍按**不可分原子**渲染（占 1 格）：链接是一枚行内原子，不是一串字。
     *
     * ⚠️ 但 `v` **不进 `plainText` 投影**（原子都不是文本流的一部分，见 `core/runs.ts`）：
     *    搜索／引文／导出里看不见这枚链接的显示文本。把它显示出来是**呈现**，
     *    不是「这几个字在正文里能被搜到」——两件事，别混。
     */
    const text = document.createElement('span')
    text.className = 'atom-label'
    text.textContent = label
    // 站点图标是可选呈现（设置页开关）：URL 只留数据属性给异步缓存/刷新，不进入正文或选中文本
    el.dataset.linkUrl = r.url
    attachLinkFavicon(el, r.url)
    el.append(text)
  } else if (r.t === 'ref') {
    /**
     * **页引用＝`[[名]]`**：括号是**种类标记**（与标签的 `#` 同一条语法），也是
     * 「这是目标的名字」的断言。名字粗体、默认跟随正文色；下划线只在悬停时出现。
     *
     * ⚠️ 用户写了显示名（alias）之后，显示的是这一处的字、不是目标的名字：再包
     *    `[[ ]]` 会读成「一个叫 X 的页」（`[[*]]` 尤其假）。此时只画名字，种类由
     *    粗体、悬停与 tooltip（tooltip 报目标名）承担；判据在 `showsTargetName`。
     * ⚠️ 显示目标名自身时括号仍留在显示里：划选/复制到外部也还认得出这是引用。
     * ⚠️ **不前置目标的脸**：脸只在块自身与导航列表出现；名字已经唯一确定目标。
     */
    const text = document.createElement('span')
    text.className = 'atom-label'
    const name = document.createElement('span')
    name.className = 'atom-name'
    name.textContent = label
    if (showsTargetName(r, view)) {
      const open = document.createElement('span')
      open.className = 'atom-bracket'
      open.textContent = '[['
      const close = document.createElement('span')
      close.className = 'atom-bracket'
      close.textContent = ']]'
      text.append(open, name, close)
    } else {
      el.classList.add('atom-alias')
      text.append(name)
    }
    el.append(text)
  } else if (r.t === 'card') {
    // 方向是数据，字形跟着它走；点击换方向归事件层（`handleAtomClick`）
    el.dataset.cardDir = r.dir
    el.textContent = label
  } else {
    /**
     * 新增一种 run 类型时**编译报错**，而不是静默掉进「页引用」那一支被画成 `[[ ]]`。
     * 这个兜底分支原本就是页引用的家，同时顺手兜住了所有未知类型——而「画成另一种
     * 东西」比「不画」更糟：`readRuns` 会按 DOM 把它还原成引用，模型里就多了一枚
     * 凭空出现的原子。所以这里必须显式收尾。
     */
    const unhandled: never = r
    void unhandled
  }
  return el
}

/**
 * **实例的字段手柄**：同一个图标槽，静止显示目标的脸，hover/focus 换成 chevron。
 *
 * 为什么不是「脸 + 三角」两枚图标：一行里每多一枚实例就多 10px，正文会被读成
 * 一串工具条；这个槽本来就有，换手不增加宽度，也不改变行的排版。
 * 点击开的是实例的字段卡，不是新面板；label 仍是打开目标。
 *
 * ⚠️ 这是**行内唯一保留目标脸的地方**，但它是控件不是装饰：静止的脸只是这个
 *    字段手柄的 idle 态，指针压上去就换成语义明确的 chevron。
 *    没有字段声明就不生成手柄（`view.fields` 为假），也不会退化成「只有脸」。
 *    没有脸（目标与标签都没配 `_icon`）时不生成 face 层，idle 由同槽的 chevron
 *    以待命档在场（`.atom-handle-bare`）：入口存在性只看字段，idle 内容则不能
 *    空着——空盒读作缺陷；hover 时它与有脸版一样亮满。
 */
function makeFieldsHandle(runId: string, icon?: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'atom-ico atom-handle'
  el.contentEditable = 'false'
  el.draggable = false
  el.dataset.refFields = runId
  el.dataset.tip = t('ui.atom.fieldsTitle')
  const caret = document.createElement('span')
  caret.className = 'atom-handle-caret'
  renderIcon(caret, 'lucide:chevron-right', 'chevron-right', 'sm')
  if (icon !== undefined) {
    const face = document.createElement('span')
    face.className = 'atom-handle-face'
    renderIcon(face, icon, 'circle-help', 'sm')
    el.append(face, caret)
  } else {
    el.classList.add('atom-handle-bare')
    el.append(caret)
  }
  el.addEventListener('mousedown', (e) => e.preventDefault())
  return el
}

/**
 * 资产原子的内容：真图 / 文件 chip / 两种失败占位。
 *
 * 为什么是三种形状而不是一种加滤镜：`missing`（库里没有这份字节）与
 * `unavailable`（库本身打不开）给用户的动作不同 —— 前者去找文件，后者去修存储。
 * 同一个「灰掉」表达不出这个区别。
 */
function assetAtomContent(
  r: AssetRun,
  asset: AssetView | undefined,
  label: string,
  onAssetError?: (hash: string) => void,
): Node[] {
  const state = asset?.state ?? 'unavailable'
  if (state === 'ready' && asset?.url && isImageMime(asset.mime)) {
    const img = document.createElement('img')
    img.className = 'asset-thumb'
    img.src = asset.url
    // 名字快照当 alt：图裂开/读屏时用户还能知道这是哪一张
    img.alt = label
    /**
     * **字节到底在不在，由浏览器告诉我们** —— 索引里有这一行，不代表文件还在
     * （人手删了、同步删掉了）。`<img>` 报错一次就把这份 hash 上锁成 `missing`，
     * 之后按缺失态画，不再反复重试。
     */
    if (onAssetError) img.addEventListener('error', () => onAssetError(r.asset), { once: true })
    /**
     * ⚠️ `draggable=false` 是**防原生注入**的一半（另一半是 `paste`/`drop` 的拦截）：
     *    浏览器把 `<img>` 拖进 contenteditable 会塞一个没有 `data-atom-id` 的裸 `<img>`，
     *    `readRuns` 读不到它，重渲染就消失。
     */
    img.draggable = false
    /**
     * **宽高比先占住**：尺寸来自索引（字节自身的像素尺寸），不是 run 上的第二份拷贝。
     * 有了它，图还没解码完时行高不会先塌下去再弹回来。
     */
    if (asset.w && asset.h) {
      img.width = asset.w
      img.height = asset.h
    }
    return [img]
  }
  const box = document.createElement('span')
  box.className = `asset-chip asset-${state}`
  const ico = document.createElement('span')
  ico.className = 'asset-chip-ico'
  ico.appendChild(createIcon(state === 'ready' ? 'file' : state === 'pending' ? 'clock' : 'image-off', 'sm'))
  const text = document.createElement('span')
  text.className = 'asset-chip-label'
  text.textContent = assetRunVisibleText(r, asset)
  box.append(ico, text)
  return [box]
}

/**
 * 标签 chip 的唯一着色口：solid 字 ＋ soft 底 ＋ 同色描边。行内 block chip 与属性区
 * `.props-tag[data-panel-tag-id]` 共用同一份，避免同一标签在两面各写一套派生。
 * 未配色不写变量，回落语义中性 token（随主题/预设换肤）。
 */
export function applyTagChipColor(el: HTMLElement, color?: string): void {
  if (color === undefined || color === '') return
  el.style.setProperty('--chip-c', identityColorCss(color))
  el.style.setProperty('--chip-bg', identityColorCss(color, 'soft'))
}

/**
 * 标签 chip：**标签的归属在块上，这枚 chip 只是把它显示出来**。
 *
 * 形状（`tag-chip` ＋ `data-tag-id` ＋ `data-ref-to`）是渲染契约：主题按它上色，探针按它找标签。
 *
 * ⚠️ 它住在 `.blk-flow` 的**标签槽**（`.blk-tags`）里、**`.tx` 之外**：标签没有位点，
 *    且正文槽里每个 DOM 位置都是潜在插入点 —— chip 若在 `.tx` 里，光标能落到它后面，
 *    打出来的字 DOM 上排在 chip 后、模型里是正文末尾，重画一次就「标签跳到文本后面」。
 *    与 `.tx` 同处 `.blk-flow` 的 inline flow 后，插入点物理上进不去，视觉上仍紧跟文本末尾。
 *
 * ⚠️ `data-tag-id`（读数：占 0 格）与 `data-ref-to`（导航：指向标签块）**两格都要有**：
 *    它们是两个事实（「这枚不占正文」与「它指向谁」），合成一格就会让读数或点击其一失效。
 */
export function makeTagChipEl(tagId: string, name: string, color?: string, icon?: string): HTMLElement {
  const el = document.createElement('span')
  el.className = 'tag-chip'
  el.dataset.tagId = tagId
  el.dataset.refTo = tagId
  el.contentEditable = 'false'
  // 块标签 chip 不画默认 `#`；只有用户显式配了 `_icon` 才在名称前展示自定义图标。
  // 与正文行内 `#标签`（`.atom-tag`）的书写标记分开。
  const rawIcon = icon?.trim() ?? ''
  if (rawIcon !== '') {
    const ico = document.createElement('span')
    ico.className = 'tag-chip-ico'
    renderIcon(ico, rawIcon, 'circle-help', 'sm')
    el.appendChild(ico)
  }
  const label = document.createElement('span')
  label.className = 'tag-chip-label'
  label.textContent = name
  el.appendChild(label)
  // **chip 染各染各的标签色**（soft 底＋solid 字）：标签显式配了 `_color` 才染；
  // 未配色回落中性 token——色是叠加的身份通道，永远不是唯一载体
  applyTagChipColor(el, color)
  el.dataset.tip = t('ui.chip.tagTitle', { label: name })
  return el
}

/**
 * **引用数徽标**：住在行尾徽标槽 `.blk-meta`，是「这一块被引用了」的唯一常显入口。
 *
 * 数字取 `RefSummary.total`（引用次数，不是来源块数），0 次不生成节点 —— 同 `.fold`
 * 的口径，不是 hidden：绝大多数块没有引用，留空槽是纯噪声。
 *
 * **只有数字 ＋ 底色，没有图标**：箭头在行尾是
 * 第二套「引用」词表，而数字本身已经说清；底色把它和正文分开、也说明它能点开。
 * 「点开会看什么」由浮层脚注与 aria-label 承担，不靠一枚缩小的图标。
 *
 * ⚠️ 只带 `data-ref-count-for`：
 *   · 不带 `data-ref-to` —— 那是「点了一个指向 X 的露面」的判据，带上会被事件层
 *     抢先接走、直接导航到目标块，而这枚 chip 要做的是就地展开列表；
 *   · 不带 `data-tag-id` —— 那会让右键命中标签 chip 的菜单分支。
 * ⚠️ 住在 `.blk-meta` 里：`ALLOWED_ROW_CHILDREN` 与冒烟 T99 的镜像数组都不用动，
 *    插入点也物理上进不去（正文读数只走 `.tx`）。
 */
export const REF_BADGE_ATTR = 'refCountFor'

/** 就地同步一行的引用数徽标：只动 `.blk-meta` 那一格，不重建行（保住选区/输入/拖拽） */
export function patchRowRefBadge(row: HTMLElement, hostId: string, summary: RefSummary): void {
  // 活的露面行不画宿主自己的引用数（源行在身体里承担）——与 block-dom 的 hostMeta 判据同一条
  if (row.dataset.embed === '1' && row.dataset.embedState === 'ok') return
  let meta = row.querySelector<HTMLElement>(
    ':scope > .blk-meta, :scope > .blk-alias > .blk-meta, :scope > .blk-flow > .blk-meta',
  )
  let prev: HTMLElement | null = null
  if (meta) {
    for (const c of meta.children) {
      if (c instanceof HTMLElement && c.dataset[REF_BADGE_ATTR] === hostId) {
        prev = c
        break
      }
    }
  }
  const next = makeRefBadgeEl(hostId, summary)
  if (!next) {
    if (prev) {
      prev.remove()
      if (meta && meta.children.length === 0) meta.remove()
    }
    return
  }
  if (prev) {
    prev.replaceWith(next)
    return
  }
  if (!meta) {
    meta = document.createElement('span')
    meta.className = 'blk-meta'
    meta.contentEditable = 'false'
    const alias = row.dataset.subjectRoot === '1' ? row.querySelector<HTMLElement>(':scope > .blk-alias') : null
    if (alias) {
      const acts = alias.querySelector<HTMLElement>(':scope > .blk-acts')
      if (acts) alias.insertBefore(meta, acts)
      else alias.appendChild(meta)
    } else {
      // 身体与行下属性排在名字行 chrome 之后：徽标槽要插在它们前面
      const tail = row.querySelector<HTMLElement>(
        ':scope > .blk-embed-body, :scope > .blk-view-body, :scope > .blk-code-host, :scope > .blk-asset-body, :scope > .blk-math-body, :scope > .blk-props-manage, :scope > .blk-props-line, :scope > .blk-doc-info',
      )
      if (tail) row.insertBefore(meta, tail)
      else row.appendChild(meta)
    }
  }
  const conflict = [...meta.children].find((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.conflictFor !== undefined) ?? null
  if (conflict) meta.insertBefore(next, conflict)
  else meta.appendChild(next)
}

export function makeRefBadgeEl(hostId: string, summary: RefSummary): HTMLElement | null {
  if (summary.total === 0) return null
  const el = document.createElement('span')
  el.className = 'tag-chip ref-badge'
  el.dataset[REF_BADGE_ATTR] = hostId
  el.contentEditable = 'false'
  el.textContent = String(summary.total)

  // 说明走 aria-label 而不是 data-tip：hover 已经会弹浮层了，再叠一条 tip 是两层说明。
  // 说明只在读屏里留一份；浮层不写第二遍。
  el.setAttribute('aria-label', t('ui.refs.badgeTip', { count: summary.total }))
  return el
}

/** 锚点元素被重画摘掉后，按宿主 id 找回**当前那一枚**徽标（只在原表面找，多个候选取离旧位置最近） */
export function liveRefBadgeOf(
  el: HTMLElement,
  hostId: string,
  opts?: { scope?: ParentNode | null; near?: { x: number; y: number } | null },
): HTMLElement | null {
  if (el.isConnected && el.dataset[REF_BADGE_ATTR] === hostId) return el
  const root = opts?.scope ?? document
  if (!root.isConnected) return null
  const hits: HTMLElement[] = []
  for (const node of root.querySelectorAll<HTMLElement>('[data-ref-count-for]')) {
    if (node.dataset[REF_BADGE_ATTR] === hostId) hits.push(node)
  }
  if (hits.length === 0) return null
  if (hits.length === 1 || !opts?.near) return hits[0] ?? null
  const near = opts.near
  let best = hits[0] ?? null
  let bestDist = Number.POSITIVE_INFINITY
  for (const h of hits) {
    const r = h.getBoundingClientRect()
    const dx = r.left + r.width / 2 - near.x
    const dy = r.top + r.height / 2 - near.y
    const dist = dx * dx + dy * dy
    if (dist < bestDist) {
      bestDist = dist
      best = h
    }
  }
  return best
}

/** 冲突徽章宿主块的 id（事件层与浮层锚点都按它找**当前那一枚**，不缓存节点） */
export const CONFLICT_BADGE_ATTR = 'conflictFor'

/**
 * **冲突徽章**：这一块有并发改动没解决时，行尾常显的一枚记号。
 *
 * 为什么和引用数同槽（`.blk-meta`）而不是新开一格：它属于**名字那一行**，
 * 且必须排在身体之前——那条判据与引用数完全同形，槽已经满足，不需要第二种行形。
 *
 * 为什么**必须有图标**：槽里已经有一枚纯数字的引用数，两枚裸数字并排读不出谁是谁。
 * `git-compare` 是「两版对照」的现成图形，数字只说「有几条要决」。
 *
 * ⚠️ 只带 `data-conflict-for`：不带 `data-ref-to`（那不是「去某处」），
 *    也不带 `data-tag-id`（会被右键菜单当成标签 chip）。
 * ⚠️ 点击由**自己**收下（同语言徽章／折叠键）：行级 chrome 是 `contenteditable=false`，
 *    不 `stopPropagation` 就会被外层编辑器的点击委托当成「点到了块里」。
 */
export function makeConflictBadgeEl(blockId: string, count: number, onOpen?: (blockId: string) => void): HTMLElement | null {
  if (count === 0) return null
  const el = document.createElement('span')
  el.className = 'tag-chip conflict-badge'
  el.dataset[CONFLICT_BADGE_ATTR] = blockId
  el.contentEditable = 'false'
  el.setAttribute('role', 'button')
  const tip = t('ui.conflict.badgeTip', { count })
  el.dataset.tip = tip
  el.setAttribute('aria-label', tip)
  el.appendChild(createIcon('git-compare', 'sm'))
  el.appendChild(document.createTextNode(String(count)))
  // 没接浮层就不画一枚点了没反应的件（静态投影面不接）
  if (onOpen) {
    el.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onOpen(blockId)
    })
  }
  return el
}

