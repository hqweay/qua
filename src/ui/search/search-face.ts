/**
 * 中心**搜索面**：⌘K 浮层的另一个尺寸（同一份引擎、同一套行说法，不是第二套结果渲染）。
 *
 * 形状是**主从布局**：顶部输入行；左列是**只读的命中列表**（`HitView` 片段/住哪/经由），
 * 右列是**当前选中的那一块**，用 `EditableBlock` 画成真正的块。
 * tab 与 **紧凑尺寸（⌘K 浮层）都可编辑**：两份尺寸仍是**同一台** `PreviewPane`，
 * 只读只是宿主的参数（`faceChrome().previewReadOnly`），不是第二套实现。
 *
 * 为什么不是「整列结果都换成块行」：50 条整块太吵，列表要能扫读；真正要改的只有一块。
 * 为什么不是「每行一台编辑器」：那是 50 个订阅与 50 个重载器，与「一台编辑器 N 个 loader」
 * 相反。所以这里是 **一个 master-detail：左边找、右边改**。
 *
 * 与浮层的分工：浮层是快入口（可编辑，但它不常驻）；这里是常驻 tab——
 * 词随打开带过来一次（**不做 live 双写**：两边各搜各的，改词不互相追）。
 *
 * 四条动作口径：
 *   · **选中**（单击行 / ↑↓）＝ 换右列预览，**不导航**（点一下就走的入口是行尾那颗图标）；
 *   · **打开**（双击行 / 行尾图标 / `⌘↵` / 预览里的块标）＝ 走装配层的打开路由；
 *     修饰键与块打开同一套：`⇧↵`·`⇧+双击`·`⇧+行尾图标`＝右槽窗口，`⌘`＝新 tab；
 *   · **晋升为查询块**＝ 把词写进 `{text}` 条件建一个查询块——搜索从会话状态
 *     晋升成内容（要切片/要常驻时才用），创建走查询块自己的路径，这里不算结果；
 *   · **复制引用**（每行）＝ 与编辑器「复制块引用」同一条命令。
 *
 * 预览（右列）的整组状态**住在 `./preview-pane.ts`**：懒建一台 `EditableBlock`、
 * 跨选中复用、默认折叠、命中高亮、删除后回落、关面时先 `flush()` 再拆。
 * 这一层只回答「选谁」——两列的状态各自有一份生命周期，混在一个类里会长成两套 if。
 *
 * 空态与无结果：
 *   · 词为空 ⇒ **最近更新**（按修改时间直接从模型取，不经过查询引擎——
 *     它是「从哪开始」的入口，不是一次查询）；这一屏**不显示右列**（没有「选中的命中」）；
 *   · 有词无结果 ⇒ **创建入口**（沿引用浮层的先例：同名地址已存在就不给，避免假话），
 *     同样不显示右列。
 */
import { t, type MsgId } from '../../core/infra/msg.ts'
import { DebouncedInput } from '../../core/infra/debounced-input.ts'
import { isDeleted, isOwnEdit, openActionOf, type BlockStore, type OpenAction } from '../../core/index.ts'
import type { KbClient } from '../../core/kb/types.ts'
import { faithfulTextPromotion } from '../../core/search/promotion.ts'
import { isPinyinInput } from '../../core/search/tokenizer.ts'
import type { FtsSource } from '../../core/search/sources.ts'
import type { SavedSearch } from '../../core/storage/prefs.ts'
import type { BlockEditor, Run } from '../../view/editor/editor.ts'
import { renderIcon } from '../../view/icons.ts'
import type { HitView } from '../../app/search/hits.ts'
import type { SearchHit, SearchResult } from '../../app/search/service.ts'
import { pickAfterRemoval, pickSelection, sharedHintOf, sharedHintPrefix } from './selection.ts'
import { faceChrome } from './face-chrome.ts'
import { claimHighlightKey } from './highlight-key.ts'
import { PreviewPane } from './preview-pane.ts'
import { emptyState, type EmptyAction } from '../chrome/empty-state.ts'

/** 输入防抖窗口（ms）：见 `debounce` 字段的取值理由 */
const SEARCH_INPUT_DEBOUNCE_MS = 140

export interface SearchFaceDeps {
  kb: KbClient
  /** 共享 store：预览按 id 现读**活块**（搜索结果只是一批 id，不是块的拷贝） */
  store: BlockStore
  /** 写入事务入口（与正文同一个 `run`，见 `Run`） */
  write: Run
  /** 与正文**同一份**编辑器事件表（右键块菜单 / `#`·`@` / 引用跳转 / 粘贴…） */
  wire: (editor: BlockEditor, change: (kind: string) => void) => void
  /** 预览获得焦点：装配层把「活动编辑器」切过来（键位走命令层，认的是它） */
  onFocus: (editor: BlockEditor) => void
  /**
   * 焦点**离开本面**（整面级：面内的输入框 ↔ 预览之间不算离开）：
   * 装配层若正把活动编辑器指着本面，要交回。与 `onFocus` 成对维护，
   * 否则「最后聚焦者胜」会让两个面同屏时活动编辑器停在已经离开的那一面。
   */
  onBlur?: (editor: BlockEditor) => void
  /** 搜索面被拆掉：装配层若正把活动编辑器指着预览，要退回正文 */
  onDispose: (editor: BlockEditor) => void
  /** 预览里编辑了模型：落盘、刷角标、刷 tab 标题；**绝不重跑搜索** */
  onChange: (kind: string) => void
  /** 引擎现取（索引状态会变）：ready ⇒ FTS，否则扫描降级。降级要在面上明说，不装没事 */
  query: (text: string, limit?: number) => Promise<SearchResult>
  /**
   * 这次查询会走索引还是扫描（降级标识用）。组合期拼音预览在扫描降级下同样开：
   * 扫描判据已与索引同源（同步拼音谓词认全拼/首字母），预览不再需要按引擎分流。
   */
  mode?: () => 'fts' | 'scan'
  /** 行怎么说（与 ⌘K 浮层同一份） */
  describe: (hit: SearchHit, term: string) => HitView | null
  /**
   * 打开一条命中。落点与块打开同一套语言（`openActionOf`）：缺省＝中心，
   * Shift＝右槽窗口，⌘/Ctrl＝新 tab。浮层宿主自己负责先关浮层。
   */
  openBlock: (blockId: string, place?: OpenAction) => void
  /** 晋升为查询块（森林顶层；返回块 id） */
  promote: (term: string) => string
  /** 无结果时的创建入口（页） */
  createPage: (name: string) => void
  copyRef: (blockId: string) => void
  /** 空态的「最近更新」：模型直取，按修改时间倒序 */
  recents: (limit: number) => HitView[]
  /** 保存的搜索（库态；只存原始查询串） */
  savedSearches: () => readonly SavedSearch[]
  saveSearch: (query: string) => void
  removeSearch: (id: string) => void
  clearSearches: () => void
  /** 刷新之后说一句（移除了几条 / 失败保留旧结果）：与查询视图同一个出口 */
  toast: (text: string, kind?: 'ok' | 'warn' | 'info') => void
  /**
   * **紧凑形态**（⌘K 浮层）。形态差异只在 `faceChrome()` 里翻译成「哪些件不摆」，
   * 不要散记 `if (compact)`。
   */
  compact?: boolean
  /**
   * 「展开为面板」：把当前词带进常驻的搜索 tab（紧凑形态专属，是否摆由 `faceChrome().expand` 决定）。
   * 装配层负责关浮层、带词、开 tab；组件只上报「用这个词展开」。
   */
  expand?: (term: string) => void
}

const VIA_KEY: Record<FtsSource, MsgId> = {
  content: 'ui.search.via.content',
  alias: 'ui.search.via.alias',
  tag: 'ui.search.via.tag',
  prop: 'ui.search.via.prop',
  link: 'ui.search.via.link',
  anchor: 'ui.search.via.anchor',
  asset: 'ui.search.via.asset',
  ocr: 'ui.search.via.ocr',
}

/**
 * 行尾「经由」：一个来源只说一个，多来源按贡献顺序连起来。
 *
 * 正文是默认来路，单独命中时不写；多词跨来源（正文·属性）必须两个都说，
 * 否则用户会以为「经由正文」解释了整条命中。
 */
function viaTextOf(view: HitView): string | null {
  const sources = view.sources ?? (view.source ? [view.source] : [])
  const nonContent = sources.filter((s) => s !== 'content')
  if (sources.length > 1) {
    return t('ui.search.via', { via: sources.map((s) => t(VIA_KEY[s])).join('·') })
  }
  return nonContent.length === 1 ? t('ui.search.via', { via: t(VIA_KEY[nonContent[0]!]) }) : null
}

interface ListHeaderSpec {
  key: string
  /** `null` ＝ 公共祖先标题（沿用 `.search-face-group`）；否则是分组节标题 */
  label: string | null
  hint: string | null
}

interface RowChrome {
  hideHint: boolean
  remainder?: string
}

type ListEntry = { header: ListHeaderSpec } | { row: HitView; at: number }

export class SearchFace {
  readonly root: HTMLElement
  private readonly deps: SearchFaceDeps
  private readonly input: HTMLInputElement
  private readonly modeEl: HTMLElement
  private readonly staleEl: HTMLElement
  private readonly savedBtn: HTMLButtonElement
  /** 查询报错：住在搜索框下，**不进结果列表**（列表空不代表没有匹配） */
  private readonly errorEl: HTMLElement
  /** 保存的查询：搜索框下的 chip 带；列表只放命中/最近更新 */
  private readonly savedStrip: HTMLElement
  private readonly savedList: HTMLElement
  private readonly refreshBtn: HTMLButtonElement
  /** 「展开为面板」（只有紧凑形态有；其余形态是 null） */
  private readonly expandBtn: HTMLButtonElement | null
  /** 「晋升为查询块」（tab 才有）：只有能被 `{text}` 忠实表达的检索才可用（单词、纯内容、非拼音） */
  private promoteBtn: HTMLButtonElement | null = null
  private readonly bodyEl: HTMLElement
  private readonly listEl: HTMLElement
  /** 列表内容层：换列表时整层交叉淡化，旧层留一帧影子淡出（见 `crossFade`） */
  private readonly listLayer: HTMLElement
  /** 清空保存的查询：与书签成对住在输入杆（同一个动作面，不落在 chip 带里当孤儿行尾件） */
  private readonly savedClearBtn: HTMLButtonElement
  /** 右列预览（整组状态归它：见 `./preview-pane.ts`） */
  private readonly pane: PreviewPane
  /** 当前列表对应的块（选中/打开都按 id 说话） */
  private rows: HitView[] = []
  /** 当前选中那一块（右列预览就是它）；空串 ＝ 没有选中 */
  private selectedId = ''
  /**
   * **这一份列表的身份**（`'recents'` 或查询词）。
   *
   * 选中跨列表保留只在**同一份列表**里有意义（刷新时不该把用户选的那条换掉）。
   * 换了词就是另一份列表——把上一份的选中带过来会让「首条自动选中」静默失效
   * （实测：最近更新的第一条恰好也在新结果里 ⇒ 选中停在它身上，而它排在新列表的末尾）。
   */
  private listKey = ''
  /**
   * 每行的「住哪」折叠结果（由分组布局一次算出，预览编辑的局部更新沿用同一格）。
   * 顶组与块组各算各的公共祖先，不跨组提一条。
   */
  private rowChrome: RowChrome[] = []
  /** setRows 判定「换了列表」（recents↔results、换词）⇒ paint 淡入一次 */
  private swapped = false
  /** 正在淡出的旧列表影子；新一次换列表先清掉它，避免连打时叠多层 */
  private ghost: HTMLElement | null = null
  /** 影子清理的兜底计时（animationend 因降级不来时也要摘掉） */
  private ghostTimer: number | null = null
  /**
   * **冻结的命中集**：搜出来就不随库变化重算。
   *
   * 它是「结果可能已过期」的判据来源——外部改了其中某块（`ids` 命中）就点亮提示，
   * 但**不重排**；真正移除发生在显式刷新，并说清移除了几条。
   */
  private frozen = new Set<string>()
  /** 上一次查询用的词（刷新要按**它**重跑，不是输入框里可能刚改过的词） */
  private queriedTerm = ''
  /** 异步结果的序号：慢一拍的回复不能盖掉刚打出来的新词 */
  private seq = 0
  private disposed = false
  /**
   * store 订阅：冻结集里的块被外部动过 ⇒ 点亮 stale。
   * 可空：`unmount()` 退订、`mount()` 再订阅，所以它必须能表达「现在没订」。
   */
  private offStore: (() => void) | null = null
  /**
   * 输入防抖：连续输入只查最后一次。
   * 取值 140ms：足够跨过一次键盘连击，又不至于让「停下就想看结果」有体感延迟；
   * 空词与 Enter 不受它影响（见 `DebouncedInput`）。
   */
  private readonly debounce: DebouncedInput
  /**
   * 输入法组合期的**预览防抖**：只对纯 ASCII 组合串（拼音）发查询。
   *
   * 它故意与 `debounce` 分开：组合期不能写 `input.value`（会拆掉输入法的预编辑区），
   * 所以预览走另一条只读路径——查归查，输入框与候选窗一个字节都不动。
   */
  private readonly previewDebounce: DebouncedInput

  constructor(deps: SearchFaceDeps) {
    this.deps = deps
    // 形态的**唯一**翻译点：构造器里只读这份结果，不再现读 `deps.compact`
    const chrome = faceChrome(deps.compact === true)
    // 同屏可有多台同类宿主（两个 tab 面/两面 + 第三个宿主）：基名只给第一个，其余派生
    const highlightKey = claimHighlightKey(chrome.highlightKey)
    this.debounce = new DebouncedInput((value) => this.setTerm(value), SEARCH_INPUT_DEBOUNCE_MS)
    this.previewDebounce = new DebouncedInput((value) => this.previewTerm(value), SEARCH_INPUT_DEBOUNCE_MS)
    this.root = document.createElement('div')
    this.root.className = 'search-face'

    const bar = document.createElement('div')
    bar.className = 'search-face-bar'

    this.input = document.createElement('input')
    this.input.className = 'search-face-input'
    this.input.placeholder = t('ui.search.placeholderBlock')
    this.input.spellcheck = false
    this.input.addEventListener('input', (e) => {
      // 输入一变，任何在途结果都过期（组合期预览与上一次查询都不许晚一拍盖上来）
      this.seq += 1
      /**
       * 组合期的 `input` 也是纯拼音时的一条来源：有的 IME 只发 input、不发 compositionupdate。
       * 预览只读文本，不写 `input.value`；真正提交仍等 compositionend。
       */
      if ((e as InputEvent).isComposing === true) {
        if (isPinyinInput(this.input.value)) this.previewDebounce.input(this.input.value)
      } else {
        // 正常输入接手指令：任何还没发的组合期预览都作废（否则它会晚一拍盖掉这次结果）
        this.previewDebounce.cancel()
        this.debounce.input(this.input.value)
      }
      // 书签的点亮/可用不必等防抖：当前词一变就对
      this.syncSavedState()
      // 保存条同一条收放判据（有词让位给结果）也不等防抖：结果出来前它就该让开。
      // hidden 只管「完全没有条目」（a11y 语义）；有词⇄无词的收放走 data-collapsed——
      // 全局 [hidden] 是 display:none 翻面，没有退出方向的过渡
      const stripGone = this.deps.savedSearches().length === 0
      this.savedStrip.hidden = stripGone
      this.savedStrip.dataset.collapsed = stripGone || this.input.value !== '' ? '1' : ''
      // 输入一变，旧结果就不再是「这一次查询」：晋升入口先关，等新结果回来再判
      this.syncPromote()
    })
    this.input.addEventListener('compositionstart', () => {
      // 组合开始：预览先停；提交防抖进入「组合期不推进」
      this.previewDebounce.cancel()
      // 已发出的旧查询（上一次输入的预览/提交）不许再画到这次组合上
      this.seq += 1
      this.debounce.compositionStart()
    })
    // 组合串就是拼音时**边打边搜**：只读组合文本，不碰输入框与候选窗
    this.input.addEventListener('compositionupdate', (e) => {
      const data = e.data ?? ''
      if (isPinyinInput(data)) {
        this.seq += 1
        this.previewDebounce.input(data)
      }
    })
    this.input.addEventListener('compositionend', () => {
      // 中文落定：丢掉拼音预览，按提交后的真实值查一次
      this.previewDebounce.cancel()
      this.debounce.compositionEnd(this.input.value)
    })
    /**
     * 搜索书签：**只做保存**，不弹第二层菜单。已保存的词用 chip 带切换，删除也在那里；
     * 搜索框里这一颗按钮只有一个动作，点下去就是“收进保存”。
     */
    this.savedBtn = document.createElement('button')
    this.savedBtn.type = 'button'
    this.savedBtn.className = 'search-face-saved'
    renderIcon(this.savedBtn, 'lucide:bookmark', 'bookmark')
    this.savedBtn.addEventListener('click', () => this.saveCurrent())

    this.input.addEventListener('keydown', (e) => {
      // 组合期按键归输入法：↑↓ 选候选、↵ 上屏、Esc 取消，一个都不许被搜索面抢走。
      // `keyCode 229` 是部分 IME 表达「这次按键正在处理组合」的旧通道，标准字段之外也认它。
      if (e.isComposing || e.keyCode === 229) return
      // Enter 立即查：别让「打完就按回车」看到的是旧列表
      if (e.key === 'Enter') this.debounce.flush()
      // `⌘/Ctrl + ↵` ＝ 在主编辑器打开；`⇧ + ↵` ＝ 右槽窗口打开（两个尺寸同一口径；
      // 输入框的裸 ↵ 由 `bareEnterOpens` 定）。修饰键的落点语言与块打开同一份（`openActionOf`）
      if (e.key === 'Enter' && !e.altKey && (e.metaKey || e.ctrlKey || e.shiftKey)) {
        e.preventDefault()
        this.openSelected(openActionOf(e))
        return
      }
      // 其余只认**裸键**：修饰键组合归命令层的键位表——这里抢了的话，
      // 在面上按「进一档」这类带修饰的组合会变成「打开第一行结果」（真踩过）。
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        this.move(e.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        /**
         * 裸 ↵ 只回答**输入框**的落点：`bareEnterOpens` 为真时打开选中那条
         * （不可编辑的紧凑面）；否则把焦点交给右列预览开始编辑。
         * **预览里的 ↵ 不经过这里**——那是编辑器自己的结构动作（拆块/合并）。
         * 只认**当前列表就是这个词的结果**：Enter 会先 flush 防抖，而查询是异步的——
         * 不等它对齐就打开，会打开上一份列表里的旧首条。
         */
        if (chrome.bareEnterOpens) {
          if (this.listKey === this.term()) this.openSelected()
          return
        }
        this.focusPreview()
      }
    })

    /**
     * 「晋升为查询块」是 **tab 专属**：紧凑形态不摆这件（要建内容的那一步属于常驻面）。
     * 判据来自 `faceChrome`，不是这里的 `if (deps.compact)`。
     */
    let promote: HTMLButtonElement | null = null
    if (chrome.promote) {
      promote = document.createElement('button')
      promote.type = 'button'
      promote.className = 'search-face-promote'
      promote.dataset.tip = t('ui.search.promote')
      promote.setAttribute('aria-label', t('ui.search.promote'))
      renderIcon(promote, 'lucide:list-filter', 'list-filter')
      promote.addEventListener('click', () => {
        const q = this.term()
        if (q !== '') this.deps.promote(q)
      })
    }
    this.promoteBtn = promote

    /**
     * 「展开为面板」是**紧凑形态专属**：浮层是一次性快入口，要常驻就把词带进 tab。
     * 只在有命中时出现——空词或没搜到东西的词，展开成一个空面板没有意义。
     */
    let expand: HTMLButtonElement | null = null
    if (chrome.expand && deps.expand) {
      expand = document.createElement('button')
      expand.type = 'button'
      expand.className = 'search-face-expand'
      expand.dataset.tip = t('ui.search.expand')
      expand.setAttribute('aria-label', t('ui.search.expand'))
      renderIcon(expand, 'lucide:panel-right', 'panel-right')
      expand.addEventListener('click', () => {
        // 空词也放行：把最近更新搬进常驻 tab（面板以空词打开 = recents），真实动作
        deps.expand?.(this.term())
      })
    }

    /**
     * 降级说明是**系统状态**，不是操作提示：收成杆尾一枚图标，全文挂 tooltip——
     * 一句 342px 的说明常驻在操作行里，是把实现细节漏到界面上（界面少字判据）。
     */
    this.modeEl = document.createElement('span')
    this.modeEl.className = 'search-face-mode'
    this.modeEl.dataset.tip = ''
    this.modeEl.hidden = true
    renderIcon(this.modeEl, 'lucide:info', 'circle-help')

    /**
     * 「结果可能已过期」＋刷新：**成对出现**。搜索结果是**冻结**的（库变化不重跑——
     * 那会重排列表、把正在输入的那一行换掉）；冻结而没有刷新出口，就是「列表永远停在
     * 搜出来的那一刻」。反过来说，没过期时刷新无事可做——常驻就是死行。
     * 判据与 expand 的常驻相反但同源：**在有用时在场，在没用时退场**。
     */
    this.staleEl = document.createElement('span')
    this.staleEl.className = 'search-face-stale'
    this.staleEl.dataset.tip = ''
    this.staleEl.hidden = true
    renderIcon(this.staleEl, 'lucide:clock-alert', 'clock')

    this.refreshBtn = document.createElement('button')
    this.refreshBtn.type = 'button'
    this.refreshBtn.className = 'search-face-refresh'
    // 与查询视图同一个动作、同一颗图标（`rotate-ccw` + tip）——同一个动作在两个面
    // 长两种样子才是漂移；文案进 tooltip 与 aria-label，杆里不留名词
    renderIcon(this.refreshBtn, 'lucide:rotate-ccw', 'rotate-ccw')
    this.refreshBtn.dataset.tip = t('ui.query.refresh')
    this.refreshBtn.setAttribute('aria-label', t('ui.query.refresh'))
    this.refreshBtn.addEventListener('click', () => this.refresh())
    this.staleEl.append(this.refreshBtn)

    bar.append(this.input, this.savedBtn, this.staleEl)
    if (promote) bar.append(promote)
    if (expand) bar.append(expand)
    bar.append(this.modeEl)
    this.expandBtn = expand

    // 报错区：搜索失败时只动这一条，不在结果列表里写“没有匹配项”
    this.errorEl = document.createElement('div')
    this.errorEl.className = 'search-face-error'
    this.errorEl.hidden = true
    this.errorEl.setAttribute('role', 'alert')

    // 保存的查询：搜索框下的 chip 带，空词时出现（有词时让位给结果）
    this.savedStrip = document.createElement('div')
    this.savedStrip.className = 'search-saved-strip'
    this.savedStrip.hidden = true
    this.savedStrip.dataset.collapsed = '1'
    const savedHead = document.createElement('div')
    savedHead.className = 'search-saved-head'
    const savedLabel = document.createElement('span')
    savedLabel.className = 'search-saved-label'
    savedLabel.textContent = t('ui.search.saved')
    // 清空的是「保存的查询」这一带，控件就贴着这个名字站：同一行、紧跟名字，
    // 读成「保存的查询 · 清空」。放输入杆里会被当成清空输入框——语义由邻居决定。
    this.savedClearBtn = document.createElement('button')
    this.savedClearBtn.type = 'button'
    this.savedClearBtn.className = 'search-saved-clear'
    this.savedClearBtn.textContent = t('ui.search.clearSaved')
    this.savedClearBtn.addEventListener('click', () => {
      this.deps.clearSearches()
      this.syncSavedState()
      this.renderSavedStrip()
    })
    this.savedList = document.createElement('div')
    this.savedList.className = 'search-saved-chips'
    // 单行流式：label → 清空 → chips。清空贴着名字，作用域自证；
    // 输入杆上只剩「存当前」「展开」两枚图标，也不再有第二行的孤儿图标。
    savedHead.append(savedLabel, this.savedClearBtn, this.savedList)
    this.savedStrip.append(savedHead)

    this.listEl = document.createElement('div')
    this.listEl.className = 'search-face-list'
    this.listLayer = document.createElement('div')
    this.listLayer.className = 'search-list-layer'
    this.listEl.appendChild(this.listLayer)

    this.bodyEl = document.createElement('div')
    this.bodyEl.className = 'search-face-body'

    /**
     * 右列的整组状态交给 `PreviewPane`：这一层只在「选中变了 / 列表换了一份 /
     * 空态变了」时告诉它「选谁、词是什么」。
     *
     * 三个回调刻意都是**读活值**（选中、行、词）而不是拷一份进来：预览要跟的是
     * 左列**此刻**的选中，拷进来的快照会在刷新/摘行之后说谎。
     */
    this.pane = new PreviewPane(this.bodyEl, {
      kb: deps.kb,
      store: deps.store,
      write: deps.write,
      wire: deps.wire,
      targetId: () => this.selectedId,
      onDrop: (id) => this.dropRow(id),
      onEdit: (kind) => {
        // 左行是**快照**，预览是这一块的真相：编辑后只按 id 改那一行，不重排
        this.refreshSelectedRow()
        this.deps.onChange(kind)
      },
      onFocus: (editor) => this.deps.onFocus(editor),
      onDispose: (editor) => this.deps.onDispose(editor),
      returnFocus: () => this.input.focus(),
      // 两面都可编辑；只读与高亮基名都由 `faceChrome` 定（key 已按本次宿主领过）
      readOnly: chrome.previewReadOnly,
      highlightKey,
      noteOf: (id) => {
        const row = this.rows.find((v) => v.blockId === id)
        return row?.source && row.source !== 'content'
          ? t('ui.search.via', { via: t(VIA_KEY[row.source]) })
          : undefined
      },
    })

    this.bodyEl.append(this.listEl, this.pane.root)

    this.root.append(bar, this.errorEl, this.savedStrip, this.bodyEl)

    /**
     * **整面级失焦**（不是预览级）：焦点离开 `.search-face` 才把活动编辑器交回。
     * 面内「输入框 ↔ 预览」来回不算离开——那还是同一面，键位该落在这面的编辑器上。
     */
    this.root.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as Node | null
      if (next && this.root.contains(next)) return
      const editor = this.pane.editor
      if (editor) this.deps.onBlur?.(editor)
    })

    this.subscribeStore()
    this.renderRecents()
    this.syncSavedState()
    this.renderSavedStrip()
  }

  /**
   * **冻结的命中集**：外部改了其中某块 ⇒ 只点亮「结果可能已过期」，不重排。
   *
   * 为什么订阅在这里而不在 `EditableBlock` 里：那一台管的是**右列**（预览装载），
   * 它已经会自己跟上外部变化；这一层管的是**左列**（冻结的结果集）——两件事。
   * 自己的编辑不算外部变化（那一行已经按 id 局部更新过）。
   *
   * 幂等：已订过就返回（`mount()` 每次都会调它，但同一时刻只该有一条）。
   */
  private subscribeStore(): void {
    if (this.offStore) return
    this.offStore = this.deps.store.subscribe((source, ids) => {
      if (this.disposed || this.frozen.size === 0) return
      if (isOwnEdit(source, this.pane.editor)) return
      // 拿不到「动过哪些块」就不点亮：宁可少提示，也不要因为别处重画而误报
      if (!ids || ids.length === 0) return
      const touched = ids.filter((id) => this.frozen.has(id))
      if (touched.length === 0) return
      /**
       * **先按 id 把受影响的行片段改成当前内容，再点亮 stale**。
       *
       * 只点亮不更新会让左右自相矛盾：右列预览是 `EditableBlock`，它自己会跟上外部
       * 变化 ⇒ 屏幕上「预览是新的、左边那一行还是旧的」。片段是**快照**没错，但快照
       * 至少要反映「这一刻这一块是什么」，否则用户会以为改错了地方。
       * 移除仍然只在刷新时发生（那一步会报告条数）。
       */
      for (const id of touched) this.refreshRowSnippet(id)
      this.paintStale()
    })
  }

  /**
   * 挂到给定宿主：**根进文档之后**再装预览编辑器（`BlockEditor` 构造时会量 DOM，
   * 在游离容器上量出来的尺寸/选区是错的）。
   *
   * 幂等：已在同一宿主上就只补一次预览挂载；换宿主则把根搬过去。
   */
  mount(host: HTMLElement): void {
    if (this.disposed) return
    this.subscribeStore()
    if (this.root.parentElement !== host) host.appendChild(this.root)
    this.pane.mount()
  }

  /**
   * **从宿主上摘下来**（不是销毁）：退订、撤掉挂着的输入定时器、拆预览编辑器、
   * 把根从宿主移除。保留词 / 列表 / 选中，再次 `mount()` 能接着用。
   *
   * 幂等：没有宿主时就什么都不做。
   */
  unmount(): void {
    if (this.disposed) return
    // 挂着的防抖会在卸载之后补发一枪（用户已经看不见这一屏了）
    this.debounce.cancel()
    this.previewDebounce.cancel()
    this.pane.unmount()
    this.offStore?.()
    this.offStore = null
    this.root.parentElement?.removeChild(this.root)
  }

  /** 词随打开带过来一次；之后这面自己管自己的词 */
  setTerm(term: string): void {
    if (this.disposed) return
    // 已经按这个词查了（或别的口径已接手）⇒ 丢掉还挂着的防抖定时器，避免补发一枪
    this.debounce.cancel()
    this.previewDebounce.cancel()
    if (this.input.value !== term) this.input.value = term
    this.syncSavedState()
    this.syncPromote()
    this.setQueryError(null)
    const q = term.trim()
    const mine = ++this.seq
    if (q === '') {
      this.renderRecents()
      return
    }
    void this.deps
      .query(q, 50)
      .then((r) => {
        if (this.disposed || mine !== this.seq) return
        this.renderResults(r, q)
      })
      .catch(() => {
        if (this.disposed || mine !== this.seq) return
        this.failQuery(q)
      })
  }

  /**
   * 输入法组合期的**预览查询**：只查，不写输入框、不点亮书签、不给「创建页」。
   *
   * 组合串不是用户提交的词，所以它不能触发保存/创建这类有副作用的入口；它只回答
   * 「按这串拼音现在有没有东西」，让用户在候选窗还开着的时候就看见结果。
   */
  private previewTerm(term: string): void {
    if (this.disposed) return
    const q = term.trim()
    if (q === '') return
    const mine = ++this.seq
    void this.deps
      .query(q, 50)
      .then((r) => {
        if (this.disposed || mine !== this.seq) return
        this.renderResults(r, q, true)
      })
      .catch(() => {
        if (this.disposed || mine !== this.seq) return
        this.failQuery(q)
      })
  }

  focusInput(): void {
    this.input.focus()
  }

  /**
   * 库变了 ⇒ 重跑当前词。
   *
   * ⚠️ 装配层**不再**在库变化时调它（`surface.refreshIfShown`）：预览里每敲一个字都是一次
   * 库变化，重跑会把列表重排、把正在输入的那一行换掉。这里的 `rerun` 只留给显式动作。
   */
  rerun(): void {
    if (this.disposed) return
    this.setTerm(this.input.value)
  }

  /**
   * **显式刷新**：按上一次查询的词重跑，并说清移除了几条。
   *
   * 为什么按 `queriedTerm` 而不是输入框的当前值：输入框里的词可能已经改了但还没提交
   * （用户只是敲了一半）。刷新承诺的是「把这一份结果按当前库重算」，不是「按新词重搜」。
   *
   * 为什么必须报告移除条数：冻结的结果集里有的块可能已经不匹配了（被改掉、被删掉）。
   * 静默少几条，用户会以为搜索漏了；说一句「有 N 条已不再匹配」才让这件事可解释。
   */
  refresh(): void {
    if (this.disposed) return
    const q = this.queriedTerm
    if (q === '') {
      // 空词（最近更新）不是一次查询：重取一遍就好，没有「移除」可言
      this.renderRecents()
      return
    }
    const before = new Set(this.rows.map((v) => v.blockId))
    const mine = ++this.seq
    void this.deps
      .query(q, 50)
      .then((r) => {
        if (this.disposed || mine !== this.seq) return
        const views = r.hits.map((hit) => this.deps.describe(hit, q)).filter((v): v is HitView => v !== null)
        const after = new Set(views.map((v) => v.blockId))
        const dropped = [...before].filter((id) => !after.has(id)).length
        this.paint(views, q)
        this.clearStale()
        if (dropped > 0) this.deps.toast(t('ui.query.dropped', { count: dropped }), 'ok')
      })
      .catch(() => {
        if (this.disposed || mine !== this.seq) return
        // 刷新失败保留旧结果，把原因写在搜索框下（不塞进列表，也不静默清空）
        this.setQueryError(t('ui.query.refreshFailed', { message: t('ui.search.queryFailed') }))
      })
  }

  /** 「结果可能已过期」：只是提示，不改列表、不拦编辑 */
  private paintStale(): void {
    this.staleEl.hidden = false
    this.staleEl.dataset.tip = t('ui.query.stale')
  }

  private clearStale(): void {
    this.staleEl.hidden = true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.debounce.dispose()
    this.previewDebounce.dispose()
    this.offStore?.()
    this.offStore = null
    // 右列自己收尾：摘高亮 → 先 flush 最后一笔 → 交回活动编辑器 → 拆（见 `PreviewPane.dispose`）
    this.pane.dispose()
  }

  /** 现在搜的词（历史快照用：离开时记下来，回来接着搜同一个词；与查询同一个裁剪口径） */
  term(): string {
    return this.input.value.trim()
  }

  /**
   * 当前词与书签按钮的关系：空词不可保存；已保存只点亮，不重复写。
   * 提示词跟着状态走，按钮本身仍只有一个动作。
   */
  private syncSavedState(): void {
    const q = this.term()
    const saved = q !== '' && this.deps.savedSearches().some((s) => s.query === q)
    this.savedBtn.disabled = q === ''
    const tip = saved ? t('ui.search.savedState') : t('ui.search.saveCurrent')
    this.savedBtn.dataset.tip = tip
    this.savedBtn.setAttribute('aria-label', tip)
    if (saved) this.savedBtn.dataset.saved = '1'
    else delete this.savedBtn.dataset.saved
  }

  /** 书签按钮的唯一动作：把当前词收进保存；已有同词 ⇒ 不重复写 */
  private saveCurrent(): void {
    const q = this.term()
    if (q === '') return
    if (this.deps.savedSearches().some((s) => s.query === q)) return
    this.deps.saveSearch(q)
    this.syncSavedState()
    this.renderSavedStrip()
  }

  private applySaved(item: SavedSearch): void {
    this.input.value = item.query
    this.setTerm(item.query)
    this.input.focus()
  }

  /**
   * **保存的查询住在搜索框下，不在结果列表里**：
   *   · 它是输入侧的快捷入口（点一下把词送回去），不是搜索结果；
   *   · 结果列表只回答「这个词命中了什么」，空态也不替它承担导航；
   *   · 有保存就显示，不要求先清空输入——保存当前词后能立刻在下面看到它。
   *
   * 每枚 chip 自带删除，另外给一条「清空」；没有菜单，也没有第二层。
   */
  private renderSavedStrip(): void {
    const saved = this.deps.savedSearches()
    // 保存条是「从哪开始」的入口：有词时结果已经开始渲染，它再占一行就是跟结果抢面积
    // （与「空查询带最近执行段、有查询词收起」同一判据的搜索面版）。
    // hidden 与收放的分工同 input 侧：hidden=没有条目，收放=collapsed
    this.savedStrip.hidden = saved.length === 0
    this.savedStrip.dataset.collapsed = saved.length === 0 || this.term() !== '' ? '1' : ''
    this.savedClearBtn.hidden = saved.length === 0
    this.savedList.replaceChildren()
    if (saved.length === 0) return
    for (const item of saved) {
      const chip = document.createElement('span')
      chip.className = 'search-chip'
      const pick = document.createElement('button')
      pick.type = 'button'
      pick.className = 'search-chip-pick ui-ellipsis'
      pick.textContent = item.name ?? item.query
      pick.dataset.tip = item.name && item.name !== item.query ? item.query : (item.name ?? item.query)
      pick.addEventListener('click', () => this.applySaved(item))
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'search-chip-x'
      del.textContent = '×'
      del.dataset.tip = t('ui.search.deleteSaved')
      del.setAttribute('aria-label', t('ui.search.deleteSaved'))
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        this.deps.removeSearch(item.id)
        this.syncSavedState()
        this.renderSavedStrip()
      })
      chip.append(pick, del)
      this.savedList.appendChild(chip)
    }
  }

  /** 查询报错：只占搜索框下这一条；null ⇒ 收起 */
  private setQueryError(message: string | null): void {
    if (message === null) {
      this.errorEl.hidden = true
      this.errorEl.textContent = ''
      return
    }
    this.errorEl.textContent = message
    this.errorEl.hidden = false
  }

  /**
   * 一次查询失败**不是「没有匹配」**：把列表清空、报错写在搜索框下，
   * 不往结果区塞一句会读成「搜过了，确实没有」的空态。
   */
  private failQuery(q: string): void {
    this.setQueryError(t('ui.search.queryFailed'))
    this.modeEl.hidden = true
    this.queriedTerm = q
    this.frozen = new Set()
    this.rows = []
    this.selectedId = ''
    this.clearStale()
    this.listLayer.replaceChildren()
    this.syncExpand()
    this.syncPromote()
    this.pane.sync(q)
  }

  /* ------------------------------------------------------------ 列表 */

  private setRows(views: HitView[], key: string): void {
    this.rows = views
    /**
     * 同一份列表（刷新）⇒ 旧选中还在就保留（刷新不该把用户选的那条换掉）；
     * **换了列表** ⇒ 一律选第一条（首条自动选中是这一屏的初始态）。
     */
    const keep = key === this.listKey ? this.selectedId : ''
    // 「换份」只指身份切换（recents↔results）：那才是一列新内容，值得整列交叉淡化。
    // results→results 换词是**同一列在更新**，走 reconcileRows 保住还在的行节点。
    this.swapped = this.listKey !== '' && (this.listKey === 'recents') !== (key === 'recents')
    this.listKey = key
    this.selectedId = pickSelection(
      views.map((v) => v.blockId),
      keep,
    )
    this.syncExpand()
    this.syncPromote()
  }

  /**
   * 只有能被 `{text}` 忠实表达的检索才可晋升：
   *   · 一个词（多词是 AND，`{text}` 只认一整段子串）；
   *   · 结果来自**正文**（别名/标签/属性/图内文字都不在 `authoredTextOf` 里）；
   *   · 没有拼音命中（`{text}` 不认识发音）。
   * 任何一条不满足，晋升后的查询块都会**静默漏结果**；禁用比事后解释便宜。
   */
  private syncPromote(): void {
    const btn = this.promoteBtn
    if (!btn) return
    const faithful = faithfulTextPromotion(this.term(), this.queriedTerm, this.rows)
    btn.disabled = !faithful
    const tip = faithful ? t('ui.search.promote') : t('ui.search.promoteLossy')
    btn.dataset.tip = tip
    btn.setAttribute('aria-label', tip)
  }

  /**
   * 「展开为面板」只在**真的查过一次且这次有命中**时出现。
   *
   * 空词给的是「最近更新」，不是一次查询：它既没有可带过去的词，展开成面板也只是
   * 把同一份最近列表搬个地方。无结果时同理——展开成一个空面板没有意义。
   */
  private syncExpand(): void {
    // **恒常驻**（不再随结果态显隐）：出现/消失这一类跳动整类消灭（0↔26px 的让位
    // 过渡也一并退役——问题不存在就不需要过渡）。空词点它 = 把最近更新搬进常驻
    // tab（setTerm('') → recents），是真实动作不是假条目。
    if (!this.expandBtn) return
    this.expandBtn.hidden = false
  }

  private move(delta: number): void {
    if (this.rows.length === 0) return
    const at = Math.max(
      0,
      this.rows.findIndex((v) => v.blockId === this.selectedId),
    )
    const next = (at + delta + this.rows.length) % this.rows.length
    this.select(this.rows[next]!.blockId)
  }

  private select(blockId: string): void {
    if (blockId === this.selectedId) {
      this.renderSelection()
      return
    }
    this.selectedId = blockId
    this.renderSelection()
    this.pane.sync(this.queriedTerm)
  }

  /** 选中态是**一个属性**（`data-selected`）：列表与预览的对应关系只有这一份 */
  private renderSelection(): void {
    let at: HTMLElement | null = null
    for (const el of this.listEl.querySelectorAll<HTMLElement>('.search-row')) {
      if (el.dataset.searchRow === this.selectedId) {
        el.dataset.selected = '1'
        at = el
      } else {
        delete el.dataset.selected
      }
    }
    at?.scrollIntoView({ block: 'nearest' })
  }

  private paint(views: HitView[], key: string): void {
    // 身份组（页/标签命中，含名字与正文/属性等来路）永远在前；组内顺序由查询服务给出，这里只收拢。
    const ordered = [
      ...views.filter((v) => v.group === 'identity'),
      ...views.filter((v) => v.group !== 'identity'),
    ]
    this.setRows(ordered, key)
    // 冻结集就是「这一份结果里有哪些块」：外部动过其中任何一块 ⇒ 点亮 stale
    this.frozen = new Set(ordered.map((v) => v.blockId))
    const layout = this.layout(ordered)
    this.rowChrome = layout.chrome
    const swap = this.swapped
    this.swapped = false
    if (swap) {
      // 身份切换（recents↔results）：旧内容留一帧影子淡出、新内容同时淡入，
      // 不经过「整列空白」那一帧；公共祖先与分组标题也随影子一起退场。
      this.crossFade()
      this.listLayer.replaceChildren()
      for (const entry of layout.entries) {
        if ('header' in entry) {
          this.listLayer.appendChild(this.makeHeader(entry.header))
        } else {
          const chrome = layout.chrome[entry.at] ?? { hideHint: false }
          this.listLayer.appendChild(this.row(entry.row, chrome.hideHint, chrome.remainder))
        }
      }
    } else {
      // 同一列换词：按 id 对账，活着的节点留在原位，只有新行淡入。
      this.reconcileEntries(layout.entries, layout.chrome)
    }
    this.renderSelection()
    this.pane.sync(this.queriedTerm)
  }

  /**
   * 列表的标题布局：顶组与块组都存在时画节标题；只有一组时不加节名，
   * 沿用「公共祖先只说一次」的标题（同一判据按组算，不跨组提一条）。
   */
  private layout(ordered: readonly HitView[]): { entries: ListEntry[]; chrome: RowChrome[] } {
    const identity = ordered.filter((v) => v.group === 'identity')
    const blocks = ordered.filter((v) => v.group !== 'identity')
    const two = identity.length > 0 && blocks.length > 0
    const sections = two
      ? [
          {
            views: identity,
            offset: 0,
            key: 'section:identity',
            label: t('ui.search.groupIdentity') as string | null,
          },
          {
            views: blocks,
            offset: identity.length,
            key: 'section:blocks',
            label: t('ui.search.groupBlocks') as string | null,
          },
        ]
      : [{ views: ordered, offset: 0, key: 'hint', label: null as string | null }]
    const chrome: RowChrome[] = ordered.map(() => ({ hideHint: false }))
    const entries: ListEntry[] = []
    for (const section of sections) {
      const hints = section.views.map((v) => v.hint)
      const exact = sharedHintOf(hints)
      const prefix = exact === '' ? sharedHintPrefix(hints) : null
      const hasPrefix = prefix !== null && prefix.shared !== ''
      const shared = exact !== '' ? exact : hasPrefix ? prefix.shared : ''
      section.views.forEach((view, i) => {
        const remainder = hasPrefix ? prefix.remainderOf(i) : undefined
        const hideHint =
          exact !== '' ||
          (hasPrefix && remainder === '') ||
          (view.hint === '' && view.group === 'identity')
        chrome[section.offset + i] = {
          hideHint,
          ...(remainder !== undefined && !hideHint ? { remainder } : {}),
        }
      })
      if (section.label !== null) {
        entries.push({
          header: { key: section.key, label: section.label, hint: shared !== '' ? shared : null },
        })
      } else if (shared !== '') {
        entries.push({ header: { key: 'hint', label: null, hint: shared } })
      }
      section.views.forEach((view, i) => entries.push({ row: view, at: section.offset + i }))
    }
    return { entries, chrome }
  }

  private makeHeader(spec: ListHeaderSpec): HTMLElement {
    const el = document.createElement('div')
    el.dataset.searchHeader = spec.key
    this.updateHeader(el, spec, true)
    return el
  }

  private updateHeader(el: HTMLElement, spec: ListHeaderSpec, fresh = false): void {
    if (spec.label === null) {
      const text = spec.hint ?? ''
      if (fresh || el.className !== 'search-face-group') {
        el.className = 'search-face-group'
        el.textContent = text
        return
      }
      if (el.textContent !== text) {
        el.textContent = text
        el.classList.remove('is-swapping')
        void el.offsetWidth
        el.classList.add('is-swapping')
      }
      return
    }
    const hint = spec.hint ?? ''
    if (el.className === 'search-face-section' && el.dataset.label === spec.label && el.dataset.hint === hint) {
      return
    }
    el.className = 'search-face-section'
    el.dataset.label = spec.label
    el.dataset.hint = hint
    const label = document.createElement('span')
    label.className = 'search-face-section-label'
    label.textContent = spec.label
    el.replaceChildren(label)
    if (hint !== '') {
      const hintEl = document.createElement('span')
      hintEl.className = 'search-face-group'
      hintEl.textContent = hint
      el.appendChild(hintEl)
    }
  }

  /**
   * 换列表的交叉淡化：旧层留一帧影子淡出，新层同时淡入。
   *
   * 影子是 `listLayer` 的快照，绝对定位在原位、不吃指针；只在列表**身份**变化时造，
   * 同词的刷新/局部行更新不调用它（否则打字变橡皮筋）。入场只动 opacity，
   * 动画窗口里量几何也不会假绿。节点是一次性的：animationend 或兜底计时到就摘。
   */
  private crossFade(): void {
    if (this.ghostTimer !== null) {
      clearTimeout(this.ghostTimer)
      this.ghostTimer = null
    }
    this.ghost?.remove()
    this.ghost = null
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const ghost = this.listLayer.cloneNode(true) as HTMLElement
    ghost.className = 'search-list-ghost'
    ghost.setAttribute('aria-hidden', 'true')
    this.listEl.insertBefore(ghost, this.listLayer)
    this.ghost = ghost
    this.listLayer.classList.remove('is-entering')
    void this.listEl.offsetWidth // 让 remove 生效，下一次 add 才重新起动画
    this.listLayer.classList.add('is-entering')
    const done = () => {
      ghost.remove()
      if (this.ghost === ghost) this.ghost = null
      if (this.ghostTimer !== null) {
        clearTimeout(this.ghostTimer)
        this.ghostTimer = null
      }
    }
    ghost.addEventListener('animationend', done, { once: true })
    this.ghostTimer = window.setTimeout(done, 300)
  }

  /**
   * 同一份列表换词：按块 id 对账——**活着的节点留在原位**，只换片段、插新行、摘走的行。
   *
   * 整批 replaceChildren 把每一行都当新行，连打时整列跟着重新出生（这正是"刷新感"的来源）。
   * 留节点才让连续输入读作「这一列在更新」，也省掉 N 次监听器重建。
   * 只在结果↔结果换词时走这里；身份切换（recents↔results）仍由 crossFade 整列淡入。
   */
  private reconcileEntries(entries: ListEntry[], chrome: RowChrome[]): void {
    const oldRows = new Map<string, HTMLElement>()
    for (const el of this.listLayer.querySelectorAll<HTMLElement>('.search-row')) {
      oldRows.set(el.dataset.searchRow ?? '', el)
    }
    const oldHeaders = new Map<string, HTMLElement>()
    for (const el of this.listLayer.querySelectorAll<HTMLElement>('[data-search-header]')) {
      oldHeaders.set(el.dataset.searchHeader ?? '', el)
    }
    const keep: HTMLElement[] = []
    const incoming: HTMLElement[] = []
    for (const entry of entries) {
      if ('header' in entry) {
        const key = entry.header.key
        let node = oldHeaders.get(key)
        if (node) {
          oldHeaders.delete(key)
          this.updateHeader(node, entry.header)
        } else {
          node = this.makeHeader(entry.header)
        }
        keep.push(node)
        continue
      }
      const c = chrome[entry.at] ?? { hideHint: false }
      let row = oldRows.get(entry.row.blockId)
      if (row) {
        oldRows.delete(entry.row.blockId)
        const pick = row.querySelector<HTMLElement>('.search-row-select')
        if (pick) fillRowText(pick, entry.row, c.hideHint, c.remainder)
        this.syncVia(row, entry.row)
      } else {
        row = this.row(entry.row, c.hideHint, c.remainder)
        incoming.push(row)
      }
      keep.push(row)
    }
    // 按目标顺序重排（只移动节点，不重建），再摘掉不在目标里的行／标题／空态提示
    keep.forEach((node, i) => {
      if (this.listLayer.childNodes[i] !== node) {
        this.listLayer.insertBefore(node, this.listLayer.childNodes[i] ?? null)
      }
    })
    const keepSet = new Set<Node>(keep)
    for (const node of [...this.listLayer.childNodes]) {
      if (!keepSet.has(node)) this.listLayer.removeChild(node)
    }
    // 只有新行入场；一次 reflow 起所有动画，不逐行强制布局
    if (incoming.length > 0) {
      for (const row of incoming) row.classList.remove('is-new')
      void this.listLayer.offsetWidth
      for (const row of incoming) row.classList.add('is-new')
    }
  }

  /** 复用的行要跟着新结果改「经由」与「拼音」徽标（同一块换词后可能从正文命中变成名字/发音命中） */
  private syncVia(row: HTMLElement, view: HitView): void {
    const tail = row.querySelector<HTMLElement>('.search-row-tail')
    if (!tail) return
    // 拼音徽标：只说明「为什么命中」，与来路并列；换词后要能摘掉/补上
    const py = tail.querySelector<HTMLElement>('.search-row-pinyin')
    if (view.byPinyin !== true) {
      py?.remove()
    } else if (!py) {
      const fresh = document.createElement('span')
      fresh.className = 'search-row-pinyin'
      fresh.textContent = t('ui.search.pinyin')
      fresh.dataset.tip = t('ui.search.pinyinTip')
      const before = tail.querySelector('.search-row-via') ?? tail.firstChild
      tail.insertBefore(fresh, before)
    }
    const want = viaTextOf(view)
    const via = tail.querySelector<HTMLElement>('.search-row-via')
    if (want === null) {
      via?.remove()
    } else if (via) {
      if (via.textContent !== want) via.textContent = want
    } else {
      const fresh = document.createElement('span')
      fresh.className = 'search-row-via'
      fresh.textContent = want
      const goto = tail.querySelector('.search-row-goto')
      tail.insertBefore(fresh, goto)
    }
  }
  /** 空态：最近更新（模型直取；不是一次查询，没有「结果数」可说，也不存在降级） */
  private renderRecents(): void {
    this.modeEl.hidden = true
    this.setQueryError(null)
    // 最近更新不是一次查询：没有冻结集、没有「移除几条」、也不该有 stale
    this.queriedTerm = ''
    this.frozen = new Set()
    this.clearStale()
    const views = this.deps.recents(20)
    if (views.length === 0) {
      this.setRows([], 'recents')
      this.listLayer.replaceChildren()
      this.listLayer.appendChild(this.emptyNote(t('ui.search.empty')))
      this.pane.sync(this.queriedTerm)
      return
    }
    // 「公共祖先只说一次」对最近更新同样成立（同一个判据的第二个调用点）：
    // 空词列表里大半行住的是同一天/同一页，逐行重复把片段挤成一截（paint 内做 sharedHintOf）
    this.paint(views, 'recents')
  }

  private renderResults(r: SearchResult, q: string, preview = false): void {
    this.setQueryError(null)
    // 降级要明说：只有索引 ready 才信 FTS；扫描只搜正文（行上也不会有「经由」可标）
    this.modeEl.hidden = r.mode !== 'scan'
    this.modeEl.dataset.tip = t('ui.search.degraded')
    // 刷新按**这个词**重跑（输入框里可能已经改了半截，那不是刷新要用的词）
    this.queriedTerm = q
    this.clearStale()
    const views = r.hits.map((hit) => this.deps.describe(hit, q)).filter((v): v is HitView => v !== null)
    if (views.length === 0) {
      this.renderNoResults(q, !preview)
      return
    }
    this.paint(views, q)
  }

  private renderNoResults(q: string, allowCreate = true): void {
    this.setQueryError(null)
    this.queriedTerm = q
    this.frozen = new Set()
    this.clearStale()
    this.rows = []
    this.selectedId = ''
    this.rowChrome = []
    this.listLayer.replaceChildren()
    // 创建入口沿引用浮层的先例：同名地址已经存在 ⇒ 不给（建第二个同名块是假话）
    // 组合期的中间串不是提交的词，不能拿它建页。
    const exists = !allowCreate || this.deps.kb.resolveAlias(q)
    const create: EmptyAction | undefined = exists
      ? undefined
      : { label: t('ui.search.createPage', { name: q }), onClick: () => this.deps.createPage(q) }
    // 空态（设计稿 05）：标题说清没结果、一句解释、能建页时给紫色主按钮
    this.listLayer.appendChild(this.emptyNote(t('ui.search.empty'), create))
    this.syncExpand()
    this.syncPromote()
    this.pane.sync(this.queriedTerm)
  }

  private row(view: HitView, hideHint = false, remainder?: string): HTMLElement {
    const row = document.createElement('div')
    row.className = 'search-row'
    // 读数契约：冒烟与探针按这个属性取「搜索面里有哪些结果」
    row.dataset.searchRow = view.blockId

    const pick = document.createElement('button')
    pick.type = 'button'
    pick.className = 'search-row-select'
    // 按下不挪焦点：行只回答「选谁」，输入框要继续接 ↑↓（否则点一下行，方向键就失效）
    pick.addEventListener('mousedown', (e) => e.preventDefault())
    pick.addEventListener('click', () => this.select(view.blockId))
    // 双击＝打开（单击预览、双击打开：两个动作各有一个可见出口，行尾那颗图标是打开的入口）。
    // 修饰键跟块打开同一份判据：Shift＝右槽窗口、⌘/Ctrl＝新 tab
    pick.addEventListener('dblclick', (e) => this.deps.openBlock(view.blockId, openActionOf(e)))
    fillRowText(pick, view, hideHint, remainder)

    const tail = document.createElement('span')
    tail.className = 'search-row-tail'
    // 拼音命中没有字面高亮：用一枚「拼音」说清它为什么在这里
    if (view.byPinyin) {
      const py = document.createElement('span')
      py.className = 'search-row-pinyin'
      py.textContent = t('ui.search.pinyin')
      py.dataset.tip = t('ui.search.pinyinTip')
      tail.appendChild(py)
    }
    // 经由只标**非正文**或**多来源**的命中：正文单独命中是默认来路，逐行写是噪音
    const viaText = viaTextOf(view)
    if (viaText !== null) {
      const via = document.createElement('span')
      via.className = 'search-row-via'
      via.textContent = viaText
      tail.appendChild(via)
    }
    const go = document.createElement('button')
    go.type = 'button'
    go.className = 'search-row-goto'
    go.dataset.tip = t('ui.search.open')
    go.setAttribute('aria-label', t('ui.search.open'))
    renderIcon(go, 'lucide:arrow-up-right', 'arrow-up-right')
    go.addEventListener('click', (e) => {
      e.stopPropagation()
      this.deps.openBlock(view.blockId, openActionOf(e))
    })
    tail.appendChild(go)

    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'search-row-copy'
    copy.dataset.tip = t('ui.search.copyRef')
    copy.setAttribute('aria-label', t('ui.search.copyRef'))
    renderIcon(copy, 'lucide:link', 'link')
    copy.addEventListener('click', (e) => {
      e.stopPropagation()
      this.deps.copyRef(view.blockId)
    })
    tail.appendChild(copy)

    row.append(pick, tail)
    return row
  }

  private openSelected(place?: OpenAction): void {
    if (this.selectedId !== '') this.deps.openBlock(this.selectedId, place)
  }

  /* ------------------------------------------------------------ 右列预览 */

  /** 把某一行从列表里摘掉，并把选中挪到还在的那一条 */
  private dropRow(id: string): void {
    const at = this.rows.findIndex((v) => v.blockId === id)
    if (at >= 0) this.rows.splice(at, 1)
    this.listEl.querySelector(`.search-row[data-search-row="${id}"]`)?.remove()
    if (this.selectedId === id) this.selectedId = pickAfterRemoval(this.rows.map((v) => v.blockId), at)
    const layout = this.layout(this.rows)
    this.rowChrome = layout.chrome
    this.reconcileEntries(layout.entries, layout.chrome)
    this.syncExpand()
    this.renderSelection()
    // 只同步「右列在不在」：装载下一块由调用点（或 `PreviewPane` 自己）继续
    this.pane.setVisible(this.selectedId !== '')
  }

  /** `↵` 把焦点放进右列预览（开始编辑）：光标落在这一块的开头 */
  private focusPreview(): void {
    this.pane.focus()
  }

  /**
   * 预览里编辑之后：用当前块重新说**选中那一行**，只改片段与「住哪」，不重排。
   *
   * 为什么只改一行：列表是冻结的命中集，编辑不该改变结果顺序；左右不一致又会让用户
   * 怀疑「改的是不是同一个块」。词不再命中时**不**在这里移除（那是刷新/stale 的事）。
   */
  private refreshSelectedRow(): void {
    if (this.selectedId === '') return
    this.refreshRowSnippet(this.selectedId)
  }

  /**
   * **按 id 重说一行**（选中行与外部 touch 的行共用这一条）。
   *
   * 三件事按顺序判：块没了 ⇒ 收掉这一行并回落选中；块还在 ⇒ 只换片段文本；
   * 描述不出来（`describe` 给 null）⇒ 什么都不做（宁可少改一行，也不要把行画成空的）。
   */
  private refreshRowSnippet(id: string): void {
    const at = this.rows.findIndex((v) => v.blockId === id)
    if (at < 0) return
    const block = this.deps.kb.get(id)
    /**
     * 块真的没了（删除/清除）⇒ 按 id 移除这一行并选下一条，预览跟着换。
     *
     * ⚠️ 判据要含**软删**：`kb.get` 对回收站里的块照样返回（它还在树上的原位），
     *    只看「取不取得到」会让「删掉之后预览还画着它」看起来像没删。
     */
    if (!block || isDeleted(block)) {
      this.dropRow(id)
      this.pane.sync(this.queriedTerm)
      return
    }
    const old = this.rows[at]!
    const view = this.deps.describe(
      {
        blockId: id,
        score: 0,
        ...(old.source ? { source: old.source } : {}),
        ...(old.group ? { group: old.group } : {}),
      },
      this.term(),
    )
    if (!view) return
    this.rows[at] = view
    const row = this.listEl.querySelector<HTMLElement>(`.search-row[data-search-row="${id}"]`)
    const pick = row?.querySelector<HTMLElement>('.search-row-select')
    if (pick) {
      // 与整批渲染同一条判据（rowChrome 由 paint 的布局算一次）：局部更新若用
      // 另一条判据，一改那一行它就把刚提走的「住哪」吐回来，行宽当场变窄
      const chrome = this.rowChrome[at] ?? { hideHint: false }
      fillRowText(pick, view, chrome.hideHint, chrome.remainder)
    }
  }

  /** 搜索无结果空态：沿用 `.search-face-note` 钩子（冒烟按它取文案），内部走统一空态 */
  private emptyNote(text: string, primary?: EmptyAction): HTMLElement {
    return emptyState({
      title: text,
      hint: t('ui.search.emptyHint'),
      className: 'search-face-note',
      ...(primary ? { primary } : {}),
    })
  }
}

/** 一行里「命中片段 ＋ 住哪」：初次画与编辑后的局部更新共用这一份 */
function fillRowText(host: HTMLElement, view: HitView, hideHint = false, remainder?: string): void {
  const label = document.createElement('span')
  label.className = 'search-row-text ui-ellipsis'
  for (const p of view.parts) {
    if (p.mark === true) {
      const mark = document.createElement('mark')
      mark.textContent = p.text
      label.appendChild(mark)
    } else {
      label.appendChild(document.createTextNode(p.text))
    }
  }
  // 「住哪」提进分组标题时不在这里重复（同一句话逐行说 N 遍＝没有信息，还挤掉片段）；
  // 公共前缀提走后行里说**余下的差异段**（空 ＝ 整条就是公共段，同前缀已足够定位）
  if (hideHint) {
    host.replaceChildren(label)
    return
  }
  const hint = document.createElement('span')
  hint.className = 'search-row-hint ui-ellipsis'
  hint.textContent = remainder ?? view.hint
  host.replaceChildren(label, hint)
}

