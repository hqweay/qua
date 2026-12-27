/**
 * 绑定表—— **一个机制四处复用**：
 * 键位（keymap）／块菜单（menu）／斜杠（slash）／**划选气泡（selection）**。
 * 命令面板**不在这张表里**：它枚举命令表本身（必须列出不带任何绑定的命令），
 * 键位提示从 keymap 绑定取——所以这里没有 `palette` 这一档。
 *
 * ⚠️ 菜单/气泡**不是手写组件**，它们只是 `resolveBindings(kind, ctx)` 的渲染结果。
 * ⚠️ 绑定表**不进 HTTP／MCP／CLI 面**——机器接口只认命令与 `expose`。
 *
 * 关于 `selection`：撤掉顶部工具栏（chrome 极弱＝中性现代的口径）后，
 * 「加粗/斜体/高亮/代码」这类**作用于选区**的命令改由**划选文本时浮出的气泡**承载——
 * 它们的 `when` 一律带 `!selectionEmpty`，所以光标状态下气泡根本不会出现。
 */
import { evalWhenSafe } from './when.ts'
import { emptyRowPrefs, normalizeRowPrefs, type RowPrefs, type RowSurface } from './row-prefs.ts'
// ⚠️ 三个收敛点之二：绑定表的 `label` / `keywords` 一律走 t
import { t, type MsgId } from './msg.ts'
import { COLOR_SLOTS, COLOR_SLOT_CSS } from '../model/runs.ts'
import { HTML_BLOCK_LANG } from '../widget/widget.ts'
import { SQL_BLOCK_LANG, SQL_BLOCK_TEMPLATE, SQL_CHART_TEMPLATE } from '../query/sql.ts'
import { CODE_LANG_DECLS, MERMAID_TEMPLATE, codeLangLabel } from './code-lang.ts'
import type { ColorAxis, CtxKeys } from '../index.ts'
import type { ActsOn, CommandDecl } from './ports.ts'
import { fieldsTermsMatch } from '../search/pinyin-match.ts'

export type BindingKind = 'keymap' | 'menu' | 'slash' | 'selection'
export type Layer = 'core' | 'plugin' | 'user'

export interface Binding {
  /**
   * 命令名；**子菜单行没有命令**（它开下一层，见 `submenu`）。
   * 两者恰有一个——浮层只认行，命令与子菜单是同一层的两种行。
   */
  command?: string
  /** 这一行开下一层菜单：值是下一层的分组前缀（与 `command` 互斥） */
  submenu?: string
  kind: BindingKind
  /** 抽象修饰键：`mod` ＝ Cmd(mac) / Ctrl(其它)，渲染按平台 */
  key?: string
  /** 上下文键表达式；空 ＝ 总是匹配 */
  when?: string
  args?: unknown
  /** 菜单/工具栏分组，如 `block/1-basic` */
  group?: string
  order?: number
  /** 危险动作（删除等）：菜单行按危险色呈现，与「不可用」的灰态区分 */
  danger?: boolean
  layer: Layer
  /** 菜单/斜杠/工具栏的显示名（省略则用命令 title） */
  label?: string
  icon?: string
  keywords?: string[]
  /**
   * 这一行的作用域覆盖（只有**子菜单行**需要：它没有命令可读 `actsOn`）。
   * 命令行缺省读命令声明的 `actsOn`；两者缺省都是 `editor`。
   */
  actsOn?: ActsOn
  /**
   * **这一行代表哪个颜色值轴**（只用于划选气泡的呈现）。
   *
   * 它不是命令、也不是参数：绑定表照旧声明「有这一颗按钮、什么时候在、排第几」，
   * 渲染层据此画当前值色标与二级值域。把值轴收进表里，是为了不再靠渲染层
   * 「格式组画完了就插一排色板」这种分组顺序的猜测来摆控件。
   */
  axis?: ColorAxis
  /** 图标的颜色（CSS 值）：一族只差颜色的行靠它一眼分开 */
  iconColor?: string
}

/* ------------------------------------------------------------ 绑定表 */

export const REF_NAV_OPEN_COMMAND = 'core.ref/open-selected'

export const BINDINGS: Binding[] = [
  /* ================= 键位（打字键不绑：未绑定 ⇒ 文本输入） ================= */
  // 有效的单块纯文本选区才接管这两个键；label 让限定选区的内部命令也能在快捷键设置里改绑。
  { command: 'core.editor/selection-to-ref', kind: 'keymap', key: 'mod+o', when: 'editorRangeFocus && editorTextFocus && selectionRef && !blockSelection', layer: 'core', label: t('menu.label.selectionToRef') },
  { command: 'core.editor/pick-selection-ref', kind: 'keymap', key: 'mod+l', when: 'editorRangeFocus && editorTextFocus && selectionRef && !blockSelection', layer: 'core', label: t('menu.label.pickSelectionRef') },
  { command: 'core.editor/split-block', kind: 'keymap', key: 'enter', when: 'editorTextFocus', layer: 'core' },
  // v1 不做软换行。⇧↵ 原刻意等同 Enter——怕的是**解绑**（浏览器会插 <br>，DOM 文本与模型偏移错位）；
  // 现改绑「新建子块」，仍是绑定，派发层照常 preventDefault，默认动作不会漏出来。
  // 与 ⇧⌘↵（上方插入）成对：⇧ 系在 Enter 上＝结构插入，方向由剩下的修饰键区分。
  { command: 'core.editor/insert-child', kind: 'keymap', key: 'shift+enter', when: 'editorTextFocus || mirrorElementSelected', layer: 'core' },
  // ⌥↵：向上跳一层建块。Enter 家族第五键——先前特意留空是因为 ⌥ 用于检查/字段卡的
  // 修饰身份，但那个身份从不占 ⌥↵；而「在父块那一层直接出生」是自动化创作的真实缺口。
  { command: 'core.editor/insert-parent-sibling', kind: 'keymap', key: 'alt+enter', when: 'editorTextFocus', layer: 'core' },
  // ⌘A **必须接管**：Chrome 在「编辑区含 contenteditable=false 子树」时
  // 原生全选会退化成空选区（把 journal 行标成只读后实测到）⇒ 自己拼跨块 Range
  { command: 'core.editor/select-all', kind: 'keymap', key: 'mod+a', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.editor/backspace', kind: 'keymap', key: 'backspace', when: 'editorTextFocus', layer: 'core' },
  // ⌦（正向删除）：块尾与**下一块**接成一行，与 ⌫ 同一份判据、只差触发的边界。
  // 今天普通块之间靠 Chrome 原生跨行合并，模型不跟着变（实测：DOM 合了、库里两份）⇒ 自己接管。
  { command: 'core.editor/forward-delete', kind: 'keymap', key: 'delete', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.editor/indent-block', kind: 'keymap', key: 'tab', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.editor/outdent-block', kind: 'keymap', key: 'shift+tab', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.editor/move-block-up', kind: 'keymap', key: 'mod+shift+up', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.editor/move-block-down', kind: 'keymap', key: 'mod+shift+down', when: 'editorTextFocus', layer: 'core' },
  // 删除块只有 ⌘⇧D 一键（复制块不占键位，走块菜单/斜杠）：块选区态的同键绑定在下面盖过它
  { command: 'core.block/delete', kind: 'keymap', key: 'mod+shift+d', when: 'editorTextFocus && blockCanDelete', layer: 'core' },
  { command: 'core.editor/toggle-collapse', kind: 'keymap', key: 'mod+.', when: 'editorTextFocus', layer: 'core' },
  /**
   * **⌘⇧O 切文档契约**：只作用于**聚焦根**（`root: true`），不跟随光标所在子块。
   * 高频来回切的人走键位；顶栏不再为这件事常驻一格。
   */
  { command: 'core.block/toggle-doc-mode', kind: 'keymap', key: 'mod+shift+o', when: 'editorTextFocus', layer: 'core', args: { root: true } },
  // ⌘↵ 不再有静态绑定：默认槽 `status` 的 KeyAction 自带 `defaultKey`，规则住自动化、
  // 键位可在设置里改；槽内无匹配时提示，不退回任何内建切换。
  { command: 'core.editor/insert-page-ref', kind: 'keymap', key: 'mod+shift+k', when: 'editorTextFocus', layer: 'core' },
  /**
   * 格式键有**两义**：有选区＝给这一截上/摘格式；塌成光标且站在格式段边界上＝
   * 退出这一轴（再按一次回段里）。第二义是「高亮完继续说话」的显式出口——
   * 没有它，浏览器原生的邻位继承会把整句都染上格式。
   * `⌘E` 在光标上还有**第三义**：退出整段全部格式（通用出口，单向）——见
   * `app/handlers/block.ts` 与编辑器 `exitCaretMarks`。
   * `!blockSelection`：块选区态没有文本插入点，这些义都不成立。
   */
  { command: 'core.anno/toggle-bold', kind: 'keymap', key: 'mod+b', when: 'editorTextFocus && !blockSelection', layer: 'core' },
  { command: 'core.anno/toggle-italic', kind: 'keymap', key: 'mod+i', when: 'editorTextFocus && !blockSelection', layer: 'core' },
  { command: 'core.anno/toggle-highlight', kind: 'keymap', key: 'mod+e', when: 'editorTextFocus && !blockSelection', layer: 'core' },
  { command: 'core.anno/toggle-code', kind: 'keymap', key: 'mod+`', when: 'editorTextFocus && !blockSelection', layer: 'core' },
  // 清格式：有选区＝把这一截的格式全摘掉；塌缩光标＝接下来打的字不带任何格式（含下划线/删除线/文字色）
  { command: 'core.anno/clear-marks', kind: 'keymap', key: 'mod+shift+m', when: 'editorTextFocus && !blockSelection', layer: 'core' },
  { command: 'core.history/undo', kind: 'keymap', key: 'mod+z', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.history/redo', kind: 'keymap', key: 'mod+shift+z', when: 'editorTextFocus', layer: 'core' },
  { command: 'core.history/redo', kind: 'keymap', key: 'mod+y', when: 'editorTextFocus', layer: 'core' },
  // 导航前进/后退（中心槽走到哪）：与 undo/redo 的撤销栈是两套，键也不同
  { command: 'core.history/back', kind: 'keymap', key: 'mod+[', when: 'canGoBack', layer: 'core' },
  { command: 'core.history/forward', kind: 'keymap', key: 'mod+]', when: 'canGoForward', layer: 'core' },
  // tab：一个 tab 一份保存的视图。⇧⌘[/] 前后切换；⌘W 关闭当前页签（⇧⌘W 是关窗口）；⌘T 归「回今日」
  { command: 'core.tab/prev', kind: 'keymap', key: 'mod+shift+[', when: '', layer: 'core' },
  { command: 'core.tab/next', kind: 'keymap', key: 'mod+shift+]', when: '', layer: 'core' },
  // Ctrl+Tab 切页签是行业惯例。ctrl 只在 mac 出现（⌃Tab），其它平台 Ctrl 归一成 mod；
  // ⌘Tab 是 macOS 应用切换、到不了渲染层，mac 这一半只能靠 ⌃Tab 承载。
  { command: 'core.tab/next', kind: 'keymap', key: 'ctrl+tab', when: '', layer: 'core' },
  { command: 'core.tab/next', kind: 'keymap', key: 'mod+tab', when: '', layer: 'core' },
  { command: 'core.tab/prev', kind: 'keymap', key: 'ctrl+shift+tab', when: '', layer: 'core' },
  { command: 'core.tab/prev', kind: 'keymap', key: 'mod+shift+tab', when: '', layer: 'core' },
  { command: 'core.tab/close', kind: 'keymap', key: 'mod+w', when: '', layer: 'core' },
  // 分屏：⌘\ 向右、⌘⇧\ 向下（与代码编辑器同一组键）；F6 在各屏之间走
  { command: 'core.split/right', kind: 'keymap', key: 'mod+\\', when: '', layer: 'core' },
  { command: 'core.split/down', kind: 'keymap', key: 'mod+shift+\\', when: '', layer: 'core' },
  { command: 'core.split/focus-next', kind: 'keymap', key: 'f6', when: '', layer: 'core' },
  { command: 'core.tab/reopen-closed', kind: 'keymap', key: 'mod+shift+t', when: '', layer: 'core' },
  // `when` 为空 ⇒ 总是可用：命令面板是键盘可达性的兜底。`⌘P` 是命令面板的行业默认键位。
  { command: 'core.command-palette/show', kind: 'keymap', key: 'mod+p', when: '', layer: 'core' },
  // 全文检索：`⌘K`（同为行业默认）；菜单没有原生 Find／Print role，不会抢。
  // `when` 为空 ⇒ 编辑器里也让路给搜索：⌘K 必须是「任何时刻都开搜索」的一个键，一键两义
  // 会让打字路径上的 ⌘K 变成「有时插链接有时搜索」，没法形成肌肉记忆。
  // 插入外链不占键位：斜杠菜单（`slash/2-inline`）与块菜单（`blockInsert/1`）是它的入口。
  { command: 'core.search/open', kind: 'keymap', key: 'mod+k', when: '', layer: 'core' },
  // 设置：⌘,（macOS 同一条直觉）。设置是中心工具面，按 kind 去重（再按＝切过去）
  { command: 'core.settings/open', kind: 'keymap', key: 'mod+,', when: '', layer: 'core' },
  // 页内查找（就地替换另议）：代码岛里这一键归 CM6 的块内搜索，所以排掉 `codeEditorFocus`。
  { command: 'core.find/open', kind: 'keymap', key: 'mod+f', when: '!codeEditorFocus', layer: 'core' },
  { command: 'core.layer/close', kind: 'keymap', key: 'escape', when: '', layer: 'core' },
  /* ================= 块选区 =================
     ⚠️ 这些必须放在文本绑定**之后**：按键解析是**反向遍历、后出现者优先**。
     块选区激活时（`blockSelectionKeys`＝选区在场且焦点在本编辑器光标面）它们盖过
     Enter/Backspace/Delete/Escape 的文本语义；焦点在输入框里时这些键归那个控件
     （块选区是全局的，别让键盘认错主人）；
     段尾那条是**文本态的入口**（Esc 选中当前块，`!blockSelection`）。 */
  { command: 'core.selection/clear', kind: 'keymap', key: 'escape', when: 'blockSelectionKeys && !paletteOpen', layer: 'core' },
  { command: 'core.selection/focus-first', kind: 'keymap', key: 'enter', when: 'blockSelectionKeys', layer: 'core' },
  { command: 'core.block/delete', kind: 'keymap', key: 'backspace', when: 'blockSelectionKeys', layer: 'core' },
  { command: 'core.block/delete', kind: 'keymap', key: 'delete', when: 'blockSelectionKeys', layer: 'core' },
  // 与单块删除同键（⌘⇧D）：选区态盖过文本态——一个键按状态删一块或删所选
  { command: 'core.block/delete', kind: 'keymap', key: 'mod+shift+d', when: 'blockSelectionKeys', layer: 'core' },
  { command: 'core.editor/indent-block', kind: 'keymap', key: 'tab', when: 'blockSelectionKeys', layer: 'core' },
  { command: 'core.editor/outdent-block', kind: 'keymap', key: 'shift+tab', when: 'blockSelectionKeys', layer: 'core' },
  { command: 'core.selection/select-all-blocks', kind: 'keymap', key: 'mod+shift+a', when: 'editorTextFocus || blockSelectionKeys', layer: 'core' },
  { command: 'core.selection/extend-up', kind: 'keymap', key: 'shift+up', when: 'editorTextFocus || blockSelectionKeys', layer: 'core', args: { dir: -1 } },
  { command: 'core.selection/extend-down', kind: 'keymap', key: 'shift+down', when: 'editorTextFocus || blockSelectionKeys', layer: 'core', args: { dir: 1 } },
  // 文本到边界的 ↑/↓ 与块选区态的 ↑/↓：同一命令，前者选中相邻块，后者在可见行间移动
  { command: 'core.selection/move-up', kind: 'keymap', key: 'up', when: 'editorTextFocus && (selectionEmpty || textSelectionCrossesBlocks) && !blockSelection && !axisActive', layer: 'core', args: { dir: -1 } },
  { command: 'core.selection/move-down', kind: 'keymap', key: 'down', when: 'editorTextFocus && (selectionEmpty || textSelectionCrossesBlocks) && !blockSelection && !axisActive', layer: 'core', args: { dir: 1 } },
  { command: 'core.selection/move-up', kind: 'keymap', key: 'up', when: 'blockSelectionKeys', layer: 'core', args: { dir: -1 } },
  { command: 'core.selection/move-down', kind: 'keymap', key: 'down', when: 'blockSelectionKeys', layer: 'core', args: { dir: 1 } },
  /* ================= 自动镜像元素框选 =================
     镜像是宿主中的单个元素，不是整行块选区；放在文本/块选区绑定之后（反向解析优先命中）。
     镜像内单独选中的标签由后声明的 `refNavSelected` 组接管（打开/新页优先于改名）。 */
  { command: 'core.selection/move-up', kind: 'keymap', key: 'up', when: 'mirrorElementSelected', layer: 'core', args: { dir: -1 } },
  { command: 'core.selection/move-down', kind: 'keymap', key: 'down', when: 'mirrorElementSelected', layer: 'core', args: { dir: 1 } },
  { command: 'core.mirror/edit-title', kind: 'keymap', key: 'enter', when: 'mirrorElementSelected', layer: 'core' },
  { command: 'core.mirror/open-target', kind: 'keymap', key: 'space', when: 'mirrorElementSelected', layer: 'core', args: { place: 'center' } },
  { command: 'core.mirror/open-target', kind: 'keymap', key: 'mod+enter', when: 'mirrorElementSelected', layer: 'core', args: { place: 'center' } },
  { command: 'core.mirror/open-target', kind: 'keymap', key: 'ctrl+enter', when: 'mirrorElementSelected', layer: 'core', args: { place: 'center' } },
  { command: 'core.mirror/open-target', kind: 'keymap', key: 'mod+space', when: 'mirrorElementSelected', layer: 'core', args: { place: 'tab' } },
  { command: 'core.mirror/open-target', kind: 'keymap', key: 'ctrl+space', when: 'mirrorElementSelected', layer: 'core', args: { place: 'tab' } },
  { command: 'core.mirror/enter-edge', kind: 'keymap', key: 'left', when: 'mirrorElementSelected', layer: 'core', args: { edge: 'head' } },
  { command: 'core.mirror/enter-edge', kind: 'keymap', key: 'right', when: 'mirrorElementSelected', layer: 'core', args: { edge: 'tail' } },
  // Esc：光标折叠（没划选文字）⇒ 选中当前块（块选区的键盘入口；跨块拖拽、块尾 ⇧↑/⇧↓ 之外的第三条路）。
  // 划选文字时不接：那是「取消文本选区」的直觉，不能反手变成选中整块。
  // 块选区态由上面那条「清空」接。
  // ⚠️ `!axisActive` 是**必需的**，不是重复守卫：解析是**反向遍历、后出现者优先**，
  //    而这条声明在 `axis-down` 之前 ⇒ 它比退档更优先。缺了它，宽屏里第一次 Esc 被
  //    这条接走（顺手建出一个块选区），第二次 Esc 又被「清空」接走 ⇒ 退档要按三次，
  //    而中途多出来的块选区还会让别处的 Esc 语义跟着漂（实测 T231）。
  { command: 'core.selection/select-block', kind: 'keymap', key: 'escape', when: 'editorTextFocus && (selectionEmpty || textSelectionCrossesBlocks) && !blockSelection && !axisActive', layer: 'core' },
  { command: 'core.menu/slash', kind: 'keymap', key: 'mod+/', when: 'editorTextFocus', layer: 'core' },
  // 复制端定身份（粘贴端零打断）：块上 ⌘C＝多味复制（软内 ⌘V 贴成引用、软外贴出正文），
  // 划选 ⌘C 不在此列（键位不命中 ⇒ 原生复制文本）。⌘⇧C 两个身份档：划选＝块引＋静态锚文本，无划选＝只贴正文（复制份）。
  { command: 'core.editor/copy-block', kind: 'keymap', key: 'mod+c', when: '(editorTextFocus && selectionEmpty) || mirrorElementSelected', layer: 'core' },
  { command: 'core.editor/copy-ref-anchor', kind: 'keymap', key: 'mod+shift+c', when: 'editorTextFocus && !selectionEmpty', layer: 'core' },
  { command: 'core.editor/copy-block-text', kind: 'keymap', key: 'mod+shift+c', when: '(editorTextFocus && selectionEmpty) || mirrorElementSelected', layer: 'core' },
  // 剪切与块选区粘贴：⌘X 本身不动文档，移动发生在 ⌘V 那一刻（一笔事务，id 不变、可反复贴）。
  // 光标态 ⌘X 与 ⌘C 同判据（剪整块）；划选态键位不命中 ⇒ 原生文本剪切照旧；
  // 光标态的 ⌘V 仍归 paste 事件。
  { command: 'core.editor/cut-blocks', kind: 'keymap', key: 'mod+x', when: 'blockSelection || mirrorElementSelected || (editorTextFocus && selectionEmpty)', layer: 'core' },
  { command: 'core.editor/paste-into-selection', kind: 'keymap', key: 'mod+v', when: 'blockSelection', layer: 'core' },
  // 粘贴 Markdown 是显式命令；⌘⌥V / Ctrl+Alt+V 取「另一种粘贴」的语义。
  // ⌘⌥⇧V 是系统「粘贴并匹配样式」；代码块里让 CM6 留住原生粘贴。
  { command: 'core.editor/paste-markdown', kind: 'keymap', key: 'mod+alt+v', when: 'editorTextFocus && !codeEditorFocus', layer: 'core' },
  { command: 'core.page/new', kind: 'keymap', key: 'mod+shift+n', when: '', layer: 'core' },
  { command: 'core.view/toggle-theme', kind: 'keymap', key: 'mod+shift+l', when: '', layer: 'core' },
  // 三槽开关：`⌘⌥1` / `⌘⌥2` ——中心槽没有独立快捷键
  { command: 'core.dock/toggle-left', kind: 'keymap', key: 'mod+alt+1', when: '', layer: 'core' },
  { command: 'core.dock/toggle-right', kind: 'keymap', key: 'mod+alt+2', when: '', layer: 'core' },
  /**
   * 槽的第二个动作：**同一个数字，多一个 ⇧**——数字选侧（1 左／2 右），⇧ 表示只动
   * 这一侧的卡片、不动槽本身；`⌘⌥1/2` 仍是槽的开关。一条轴一个符号，按键位按侧扩展。
   * （⇧＋数字在事件里翻成 `!`／`@`，由 `canonKey` 落回基键，两种平台是同一份键位。）
   */
  { command: 'core.dock/fold-all-left', kind: 'keymap', key: 'mod+alt+shift+1', when: '', layer: 'core' },
  { command: 'core.dock/fold-all-right', kind: 'keymap', key: 'mod+alt+shift+2', when: '', layer: 'core' },
  // 上方插入：⇧⌘↵。Enter 家族四键各归其位——↵ 拆块（下方续）、⇧↵ 新建子块（下方进一层）、
  // ⌘↵ 切换待办、⇧⌘↵ 上方插入；⇧ 系都是结构插入，方向由剩余修饰键区分。原占用者档位轴进档退到命令面板
  // （键位只是加速器，面板照常可达）；退档不受影响（Esc 的绑定在键位段末尾——
  // 它要让位给块选区清空（选区在场先清选区）；浮层在场时派发层不派发，浮层自己收，浮层天然优先）。
  { command: 'core.editor/insert-block-before', kind: 'keymap', key: 'mod+shift+enter', args: { reuseBlank: false }, when: 'editorTextFocus', layer: 'core' },
  // 回今日：`⌘T`（新开 tab 撤了键——两者落同一处，差别只在多不多一张 tab）
  { command: 'core.journal/today', kind: 'keymap', key: 'mod+t', when: '', layer: 'core' },
  // 前后翻日：只认 journal 视图，不要求编辑器失焦——开日记总会落光标进编辑器（翻完又落），
  // 再挂失焦门等于正常使用中永远按不出来；非 journal 视图下这条键照常落回浏览器默认。
  { command: 'core.journal/prev', kind: 'keymap', key: 'mod+alt+left', when: 'journalView', layer: 'core' },
  { command: 'core.journal/next', kind: 'keymap', key: 'mod+alt+right', when: 'journalView', layer: 'core' },
  // 复盘＝带参的日记流（同 spec 换 days＋排列）：三天 / 本周
  { command: 'core.journal/review', kind: 'keymap', key: 'mod+shift+r', args: { days: 3 }, when: '!editorTextFocus', layer: 'core' },
  { command: 'core.journal/review', kind: 'keymap', key: 'mod+alt+shift+r', args: { days: 7 }, when: '!editorTextFocus', layer: 'core' },
  { command: 'core/bindings/list', kind: 'keymap', key: 'mod+shift+/', when: '', layer: 'core' },
  // 粘贴为镜像不占默认键位：入口在「插入 › 粘贴为…」菜单里，⌘⇧V 不再有专属动作。
  // Esc 的最后一层语义：档位轴退一档（常规时 `axisActive` 为假 ⇒ 不命中，Esc 落到关浮层那条）。
  //
  // ⚠️ **`when` 里不许再挂 `!blockSelection`**（2026-11-26 修）：解析是**反向遍历、
  //    后出现者优先**，这条声明在「块选区清空」之后 ⇒ 它在宽屏里本来就优先。挂上
  //    `!blockSelection` 等于反过来让清选区压过退档：宽屏里只要有一个块选区在
  //    （Esc 选中当前块那一条很容易留下一个），Esc 就再也退不出去，用户要按两次
  //    才离开一个档位——而「离开这个档位」比「取消一次块选区」是更强、更外层的意图。
  //    退档顺手清掉块选区，不需要单独一步。
  { command: 'core.view/axis-down', kind: 'keymap', key: 'escape', when: 'axisActive', layer: 'core' },

  /**
   * Esc 离开阅读面。与下面的「取消框选」一起压在最末 ⇒ 反向遍历时它们**先于**
   * 「关浮层」被看到；浮层/菜单在场时派发层本来就不派发，所以这里不用再写一遍它们。
   * Esc 的顺序：浮层 → 框选 → 退档 → 面 ⇒ `!axisActive` 是必需的：进阅读面会一次性进 wide，
   * 第一次 Esc 先把宽度还给用户，第二次才离开这本书。
   */
  { command: 'core.reader/close', kind: 'keymap', key: 'escape', when: 'readerFace && !axisActive && !readerRegion', layer: 'core' },
  { command: 'core.player/close', kind: 'keymap', key: 'escape', when: 'mediaStage && !axisActive', layer: 'core' },
  // 框选是阅读面内的临时状态（比「退面」更内层）：Esc 先退它，再退档位/退面
  { command: 'core.reader/cancel-region', kind: 'keymap', key: 'escape', when: 'readerFace && readerRegion', layer: 'core' },
  // 做笔记的第二列：显式开右槽，不动档位（wide 下由 `noteSlotChanged` 保留）
  { command: 'core.reader/dock-book', kind: 'keymap', key: 'mod+shift+b', when: 'readerFace', layer: 'core' },

  /* ================= 引用/标签原子选中 =================
     仅在 `refNavSelected`（TagNav 持有单枚行内引用或块标签）为真时接管：
     Enter / Space 当前打开目标，Ctrl+Enter / Ctrl+Space（Mac 含 Cmd+）新标签页打开。 */
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'enter', when: 'refNavSelected', layer: 'core' },
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'space', when: 'refNavSelected', layer: 'core' },
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'ctrl+enter', when: 'refNavSelected', layer: 'core', args: { newTab: true } },
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'mod+enter', when: 'refNavSelected', layer: 'core', args: { newTab: true } },
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'ctrl+space', when: 'refNavSelected', layer: 'core', args: { newTab: true } },
  { command: REF_NAV_OPEN_COMMAND, kind: 'keymap', key: 'mod+space', when: 'refNavSelected', layer: 'core', args: { newTab: true } },

  /* ================= 块菜单（悬停左侧拖动把手 / 圆点或右键） =================
     顶层只留「对这一块做什么」的骨架动作；同一件事的多种做法收进**子菜单**
     （锚点＝一条命令＋绑定行上的分组前缀，与动态的「视图…」同一机制）——顶层短了，
     语义轴不变。删除类**同住一组**：危险动作的位置恒定，`when` 只决定那一行写的是
     删块还是删页。

     **分组的判据是「这一行回答哪个问题」**，不是「哪个面用得顺手」：
       基础      —— 复制出来 / 往这一行里放 / 造一块新的 / 跑自动化
       这一块    —— 它是什么、摆在哪、长什么样、属于谁
       视图与打开 —— 去别处看它（换中心 / 打开到 / 换看法）
       行内      —— 光标正停在什么上（平时不占行）
       删除 / AI —— 危险与外部请求各自成组

     ⚠️ 顶层少一行不等于少一个能力：每一行都只是**多一次下钻**，不是消失。
        反过来，把高频单动作（聚焦、删除）埋进子菜单是净损失——它们各占一行。 */

  /* ---- 基础 ---- */
  { kind: 'menu', submenu: 'blockCopy/', actsOn: 'block', when: 'blockMenuTarget', group: 'block/2-block', order: 12, layer: 'core', label: t('menu.group.copy'), icon: 'lucide:copy' },
  /**
   * **剪切**：与「复制」同一行位置、同一判断（选区在场 ⇒ 整组；⌘X 有键位，
   * 菜单补的是指针用户的路，移动发生在粘贴那一刻）。单块不摆这一行——单块的
   * 「剪切」在正文里就是普通文本操作，而块级剪切只有整组才有意义。
   */
  { command: 'core.editor/cut-blocks', kind: 'menu', when: 'blockSelection', group: 'block/1-basic', order: 12, layer: 'core', keywords: ['cut', 'move'], icon: 'lucide:scissors' },
  /** 跨块备注：块选区整段锚，一条备注带走全部（空块锚不出来，自动跳过）；只属于选区 */
  /** 反链、查询这些结果里的一条：从它开始多选（键盘党用 Ctrl＋点击） */
  { command: 'core.view/pick', kind: 'menu', when: 'blockInResults', group: 'block/1-basic', order: 11, layer: 'core', icon: 'lucide:list-checks', actsOn: 'block' },
  { command: 'core.notes/create', kind: 'menu', when: 'blockSelection', group: 'block/1-basic', order: 14, layer: 'core', icon: 'lucide:message-circle', label: t('menu.label.writeNote') },
  { kind: 'menu', submenu: 'blockInsert/', actsOn: 'editor', when: 'blockMenuTarget', group: 'block/2-block', order: 8, layer: 'core', label: t('menu.group.insert'), icon: 'lucide:corner-down-right' },
  /**
   * 「我的自动化…」：用户动作 hub（该块能跑哪些手动自动化）。
   * 动态行由命令打开——绑定表是静态的，装不下「每个块不一样」的项；与「视图…」同一条缝。
   * 放 basic 组：它是任务入口，不是新的语义分类。
   */
  { command: 'core.automation/menu', kind: 'menu', when: 'blockMenuTarget', group: 'blockMore/4', order: 10, layer: 'core', icon: 'lucide:zap', keywords: ['automation', 'action', 'run', t('menu.kw.automation')] },

  /* 复制（子菜单）：引用／纯文本／Markdown 是同一块的三种味，后面是带指针的味 */
  { command: 'core.editor/copy-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 10, layer: 'core', icon: 'lucide:copy' },
  { command: 'core.editor/copy-block-text', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 20, layer: 'core', icon: 'lucide:text-cursor-input' },
  { command: 'core.export/markdown-outline', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 25, layer: 'core', icon: 'lucide:file-text' },
  // 同一块的第四种「味」：前三种是文本，这一种是它此刻的样子（投影成图，进剪贴板）
  { command: 'core.export/image', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 28, layer: 'core', icon: 'lucide:image' },
  { command: 'core.editor/copy-block-url', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 35, layer: 'core', icon: 'lucide:link' },
  { command: 'core.editor/copy-block-ref', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 40, layer: 'core', icon: 'lucide:link-2' },
  { command: 'core.editor/duplicate-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockCopy/1', order: 50, layer: 'core', icon: 'lucide:copy-plus' },
  { command: 'core.card/open', kind: 'menu', when: 'blockMenuTarget && blockIsDeck', group: 'blockMore/3', order: 40, layer: 'core', icon: 'lucide:square-stack', label: t('menu.label.reviewThis') },
  { command: 'core.card/make', kind: 'menu', when: 'blockMenuTarget && blockCanBeCard', group: 'blockInsert/1', order: 36, layer: 'core', icon: 'lucide:square-stack' },
  { command: 'core.card/unmake', kind: 'menu', when: 'blockMenuTarget && blockIsCard', group: 'blockInsert/1', order: 36, layer: 'core', icon: 'lucide:square-stack' },
  { command: 'core.card/panel', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 37, layer: 'core', icon: 'lucide:square-stack' },
  { command: 'core.notes/create', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 38, layer: 'core', icon: 'lucide:message-circle', label: t('menu.label.writeNote') },
  /* 插入（子菜单）：行内原子，落点都是这一块的正文 */
  { command: 'core.editor/pick-tag', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 10, layer: 'core', icon: 'lucide:tag' },
  { command: 'core.editor/insert-page-ref', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 20, layer: 'core', icon: 'lucide:file-plus' },
  { command: 'core.editor/insert-image', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 30, layer: 'core', icon: 'lucide:image' },
  /* 媒体/文件块：本地文件与在线视频共用一个入口，来源在表单里选（不再按文件/视频分两行） */
  { command: 'core.editor/insert-media', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 31, layer: 'core', icon: 'lucide:film' },
  { command: 'core.editor/insert-math', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 34, layer: 'core', icon: 'lucide:variable' },
  { command: 'core.editor/insert-math-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 35, layer: 'core', icon: 'lucide:sigma' },
  { command: 'core.editor/insert-link', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 40, layer: 'core', icon: 'lucide:link' },
  { command: 'core.editor/paste-markdown', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/1', order: 50, layer: 'core', keywords: ['markdown', 'paste', t('menu.kw.richtext')], icon: 'lucide:clipboard-type' },
  /* 新建块（子菜单）：位置与特殊种类。前四条是「在这一行旁边造一块」的四种落点 */
  { command: 'core.editor/insert-child', kind: 'menu', when: 'blockMenuTarget && blockCanTakeChildren', group: 'blockInsert/2', order: 10, layer: 'core', icon: 'lucide:corner-down-right' },
  { command: 'core.editor/insert-parent-sibling', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 20, layer: 'core', icon: 'lucide:corner-up-left' },
  { command: 'core.editor/insert-block-before', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 30, args: { reuseBlank: false }, layer: 'core', label: t('menu.label.insertAbove'), icon: 'lucide:arrow-up' },
  { command: 'core.editor/insert-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 40, args: { type: 'paragraph', reuseBlank: false }, layer: 'core', label: t('menu.label.insertBelow'), icon: 'lucide:arrow-down' },
  /* 特殊种类：落点仍是「这一行周围」，只是新块自带骨架 */
  { command: 'core.query/insert', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 50, layer: 'core', label: t('cmd.query.insert'), keywords: ['query', 'filter', 'where'], icon: 'lucide:list-filter' },
  { command: 'core.embed/insert', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 60, layer: 'core', label: t('ui.embed.insert'), icon: 'lucide:panel-right-open' },
  { command: 'core.embed/paste-menu', kind: 'menu', when: 'blockMenuTarget', group: 'blockInsert/2', order: 70, layer: 'core', label: t('cmd.embed.paste-menu'), icon: 'lucide:clipboard-paste' },

  /* ---- 这一块：它是什么、摆在哪、长什么样、属于谁 ---- */
  /** 折叠是这一块自己的视图状态（子树展开与否），与「摆在哪」无关，所以单独一格 */
  { command: 'core.editor/toggle-collapse', kind: 'menu', when: 'blockMenuTarget && blockFoldable', group: 'blockMore/2', order: 10, layer: 'core', label: t('menu.label.toggleCollapse'), icon: 'lucide:fold-vertical' },
  /* 换骨架：正文/引文/代码块是「这一块是什么」，不是外观开关 */
  { submenu: 'blockKind/', kind: 'menu', when: 'blockMenuTarget && blockCanConvertType', group: 'block/2-block', order: 10, layer: 'core', label: t('menu.label.turnInto'), icon: 'lucide:square-pen', actsOn: 'block' },
  /* 文档模式：块的一种聚焦呈现（不是骨架、不是视图）；任意块可开，聚焦才生效 */
  { command: 'core.block/toggle-doc-mode', kind: 'menu', when: 'blockMenuTarget', group: 'blockMore/2', order: 20, layer: 'core', label: t('cmd.block.toggle-doc-mode'), icon: 'lucide:file-text', keywords: ['document', 'outline', 'long-form'], actsOn: 'block' },
  { command: 'core.block/set-type', kind: 'menu', when: 'blockMenuTarget && blockCanConvertType', group: 'blockKind/1', order: 10, args: { type: 'outline' }, layer: 'core', label: t('ui.query.type.outline'), actsOn: 'block', icon: 'lucide:text' },
  { command: 'core.block/set-type', kind: 'menu', when: 'blockMenuTarget && blockCanConvertType', group: 'blockKind/1', order: 20, args: { type: 'core/quote' }, layer: 'core', label: t('menu.label.quote'), actsOn: 'block', icon: 'lucide:quote' },
  { command: 'core.block/set-type', kind: 'menu', when: 'blockMenuTarget && blockCanConvertType', group: 'blockKind/1', order: 30, args: { type: 'core/code' }, layer: 'core', label: t('menu.label.codeBlock'), actsOn: 'block', icon: 'lucide:code' },
  { command: 'core.block/set-type', kind: 'menu', when: 'blockMenuTarget && blockCanBecomeMath', group: 'blockKind/1', order: 35, args: { type: 'core/math' }, layer: 'core', label: t('menu.label.mathBlock'), actsOn: 'block', icon: 'lucide:sigma' },
  { command: 'core.link/to-media', kind: 'menu', when: 'blockMenuTarget && blockCanBecomeMedia', group: 'blockKind/1', order: 37, layer: 'core', label: t('cmd.link.to-media'), actsOn: 'block', icon: 'lucide:film' },
  /** 行里只有一张图 ⇒ 可以提成图片块（反向：图片块换「正文」时图回到行里当原子） */
  { command: 'core.block/set-type', kind: 'menu', when: 'blockMenuTarget && blockCanBecomeImage', group: 'blockKind/1', order: 40, args: { type: 'core/asset' }, layer: 'core', label: t('menu.label.imageBlock'), actsOn: 'block', icon: 'lucide:image' },
  /**
   * **行样式**：同一行换读法（段落／项目符号／编号／标题）。级别是派生的，
   * 所以没有 H1–H6 下拉；要改级别就改嵌套位置。
   */
  { command: 'core.block/set-style', kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle', group: 'blockKind/2', order: 10, args: { style: 'p' }, layer: 'core', label: t('cmd.block.style-p'), actsOn: 'block', icon: 'lucide:pilcrow' },
  { command: 'core.block/set-style', kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle', group: 'blockKind/2', order: 20, args: { style: 'ul' }, layer: 'core', label: t('cmd.block.style-ul'), actsOn: 'block', icon: 'lucide:list' },
  { command: 'core.block/set-style', kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle', group: 'blockKind/2', order: 30, args: { style: 'ol' }, layer: 'core', label: t('cmd.block.style-ol'), actsOn: 'block', icon: 'lucide:list-ordered' },
  { command: 'core.block/set-style', kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle', group: 'blockKind/2', order: 40, args: { style: 'h' }, layer: 'core', label: t('cmd.block.style-h'), actsOn: 'block', icon: 'lucide:heading' },
  /**
   * **位置**：顺序与深度。上移/下移只换同级顺序，缩进/取消缩进改深度，
   * 移动到…跨容器——四件事同属「把这一块摆在哪」，所以同一层。
   */
  { submenu: 'blockMove/', kind: 'menu', when: 'blockMenuTarget', group: 'block/2-block', order: 20, layer: 'core', label: t('menu.group.position'), icon: 'lucide:move', actsOn: 'editor' },
  { command: 'core.editor/move-block-up', kind: 'menu', when: 'blockMenuTarget', group: 'blockMove/1', order: 10, layer: 'core', icon: 'lucide:arrow-up' },
  { command: 'core.editor/move-block-down', kind: 'menu', when: 'blockMenuTarget', group: 'blockMove/1', order: 20, layer: 'core', icon: 'lucide:arrow-down' },
  { command: 'core.editor/indent-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockMove/1', order: 30, layer: 'core', icon: 'lucide:indent-increase' },
  { command: 'core.editor/outdent-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockMove/1', order: 40, layer: 'core', icon: 'lucide:indent-decrease' },
  /**
   * 移动到…：**显式点名**的重排。身份块不给入口：它们不参与组织，
   * 搬它们没有意义（位置不承载信息）。
   */
  { command: 'core.block/move-to', kind: 'menu', when: 'blockMenuTarget && !blockIsRoot', group: 'blockMove/1', order: 50, layer: 'core', icon: 'lucide:move' },
  /** 图片块才有尺寸/对齐：拖把手是主路径，菜单给「对不准」的那几档 */
  { submenu: 'blockImage/', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'block/2-block', order: 30, layer: 'core', label: t('menu.label.imageSize'), icon: 'lucide:image', actsOn: 'block' },
  { command: 'core.block/set-asset-width', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/1', order: 10, layer: 'core', args: { width: 1 }, label: t('menu.label.imageFull'), actsOn: 'block', icon: 'lucide:image' },
  { command: 'core.block/set-asset-width', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/1', order: 20, layer: 'core', args: { width: 0.75 }, label: t('menu.label.imageW75'), actsOn: 'block', icon: 'lucide:image' },
  { command: 'core.block/set-asset-width', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/1', order: 30, layer: 'core', args: { width: 0.5 }, label: t('menu.label.imageW50'), actsOn: 'block', icon: 'lucide:image' },
  { command: 'core.block/set-asset-width', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/1', order: 40, layer: 'core', args: { width: 0.25 }, label: t('menu.label.imageW25'), actsOn: 'block', icon: 'lucide:image' },
  { command: 'core.block/set-asset-align', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/2', order: 10, layer: 'core', args: { align: 'l' }, label: t('menu.label.alignLeft'), actsOn: 'block', icon: 'lucide:align-center' },
  { command: 'core.block/set-asset-align', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/2', order: 20, layer: 'core', args: { align: 'c' }, label: t('menu.label.alignCenter'), actsOn: 'block', icon: 'lucide:align-center' },
  { command: 'core.block/set-asset-align', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/2', order: 30, layer: 'core', args: { align: 'r' }, label: t('menu.label.alignRight'), actsOn: 'block', icon: 'lucide:align-center' },
  /** 图内文字：只读面板（搜索侧的「图内文字」来路同一份文本） */
  { command: 'core.card/masks', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockInsert/1', order: 36, layer: 'core', icon: 'lucide:rectangle-ellipsis' },
  { command: 'core.image/recognize-text', kind: 'menu', when: 'blockMenuTarget && blockIsImage', group: 'blockImage/3', order: 10, layer: 'core', label: t('menu.label.recognizeText'), actsOn: 'block', icon: 'lucide:text-search' },
  /**
   * 代码块的语言：**一族预设值，由语言表生成**（`core/infra/code-lang.ts` 是唯一清单）。
   * 选中即写 `_lang`，正文与代码文档都不动。
   *
   * ⚠️ 别在这里手抄一份：手抄的第二份会漂成「徽章上有、菜单里没有」——
   *    加一门语言只改那张表，加载点同表分派（测试钉住两边不漏）。
   */
  { submenu: 'codeLang/', kind: 'menu', when: 'blockMenuTarget && blockIsCode', group: 'block/2-block', order: 40, layer: 'core', label: t('menu.label.language'), icon: 'lucide:languages', actsOn: 'block' },
  /* ---- 身份与露面：加/减一格标记（页/标签各自独立、可兼位；顺序无语义） ---- */
  /**
   * 身份动作收一层：它们平时是低频的、成组出现（加/减同一格标记）。
   * 兼位的块（页＋标签）在子菜单里各占一行，不会在顶层出现两行做同一件事。
   */
  { submenu: 'blockProps/', kind: 'menu', when: 'blockMenuTarget', group: 'block/2-block', order: 50, layer: 'core', label: t('menu.group.tagsProps'), icon: 'lucide:tag', actsOn: 'block' },
  { submenu: 'blockMore/', kind: 'menu', when: 'blockMenuTarget', group: 'block/5-more', order: 20, layer: 'core', label: t('menu.group.more'), icon: 'lucide:ellipsis', actsOn: 'block' },
  { command: 'core.block/as-page', kind: 'menu', when: 'blockMenuTarget && !blockHasPageRole && !blockInLibraryTree', group: 'blockProps/2', order: 10, layer: 'core', actsOn: 'block', icon: 'lucide:file' },
  { command: 'core.block/unpage', kind: 'menu', when: 'blockMenuTarget && blockHasPageRole', group: 'blockProps/2', order: 11, layer: 'core', actsOn: 'block', icon: 'lucide:file' },
  { command: 'core.block/extract-to-page', kind: 'menu', when: 'blockMenuTarget && blockCanExtractPage', group: 'blockProps/2', order: 12, layer: 'core', actsOn: 'block', icon: 'lucide:square-arrow-out-up-right' },
  { command: 'core.block/merge-into', kind: 'menu', when: 'blockMenuTarget && blockHasPageRole', group: 'blockProps/2', order: 13, layer: 'core', actsOn: 'block', icon: 'lucide:git-merge' },
  { command: 'core.block/merge-into', kind: 'menu', when: 'blockMenuTarget && blockHasTagRole && !blockHasPageRole', group: 'blockProps/2', order: 13, layer: 'core', actsOn: 'block', icon: 'lucide:git-merge' },
  { command: 'core.block/as-tag', kind: 'menu', when: 'blockMenuTarget && !blockHasTagRole && !blockInLibraryTree', group: 'blockProps/2', order: 20, layer: 'core', actsOn: 'block', icon: 'lucide:tag' },
  { command: 'core.block/untag', kind: 'menu', when: 'blockMenuTarget && blockHasTagRole', group: 'blockProps/2', order: 21, layer: 'core', actsOn: 'block', icon: 'lucide:tag' },
  // 块配置（名字／露面／显示模式／脸）：一个块只有一个配置面，任何聚焦块都能打开
  { command: 'core.block/configure', kind: 'menu', when: 'blockMenuTarget', group: 'blockProps/1', order: 20, layer: 'core', icon: 'lucide:settings-2' },
  { command: 'core.editor/open-math', kind: 'menu', when: 'blockMenuTarget && blockIsMath', group: 'block/2-block', order: 65, layer: 'core', label: t('ui.math.editTitle'), icon: 'lucide:sigma', actsOn: 'block' },
  { command: 'core.player/open', kind: 'menu', when: 'blockMenuTarget && blockIsMedia', group: 'block/2-block', order: 66, layer: 'core', label: t('ui.asset.videoOpen'), icon: 'lucide:play', actsOn: 'block' },
  // 来源互转：菜单行按来源轴只出现一条——在场本身就是当前状态的声明（外部块看得到「并入」，库内块看得到「改引用」）
  { command: 'core.editor/asset-into-library', kind: 'menu', when: 'blockMenuTarget && blockAssetExternal', group: 'block/2-block', order: 67, layer: 'core', icon: 'lucide:database', actsOn: 'block' },
  { command: 'core.editor/asset-reference-locally', kind: 'menu', when: 'blockMenuTarget && blockAssetOwned', group: 'block/2-block', order: 68, layer: 'core', icon: 'lucide:link-2', actsOn: 'block' },
  // 显式入口：把「看这一块的属性」做成一次点击。落点是属性抽屉——不换中心、
  // 不动槽（侧槽开关只归 core.dock/*），能力不依赖任何面板是否在场。
  { command: 'core.block/inspect', kind: 'menu', when: 'blockMenuTarget', group: 'blockProps/1', order: 10, layer: 'core', icon: 'lucide:eye' },

  /* ---- 行内：光标正停在什么上，就给什么（都带 `when`，平时不占行） ---- */
  /**
   * **提及命中 → 引用**：只有光标正停在命中区间上时才出现。
   *
   * 判据与 ⌥ 单击同一份（`mentionHit` 由编辑器按 `spanAt` 现算），这里不放参数——
   * 具体是哪一段由命令向编辑器要，免得菜单行与手势各带一份区间。
   */
  { command: 'core.block/convert-mention', kind: 'menu', when: 'mentionHit', group: 'block/4-inline', order: 10, layer: 'core', icon: 'lucide:link-2' },
  { command: 'core.anno/clear-marks', kind: 'menu', when: 'blockMenuTarget && !selectionEmpty', group: 'block/4-inline', order: 20, layer: 'core', icon: 'lucide:x' },

  /* ---- 视图与打开：换个看法、去别的位置看 ---- */
  // 「在父块中打开」是上下文导航：顶层块没有父块，隐藏这一行；默认左键仍是打开它自己
  { command: 'core.block/open-parent', kind: 'menu', when: 'blockMenuTarget && !blockIsRoot', group: 'blockMore/3', order: 20, layer: 'core', icon: 'lucide:corner-up-left' },
  /**
   * **视图**（一个块换个看法）：入口只在「有东西可摊开」的块上（查询块 / 有子块 / 已有视图）。
   * 菜单里是**动态**的一份清单（大纲 ＋ 已有视图 ＋ 新建表格），所以只挂一条命令、
   * 由装配层按当前的 `_views` 现画 —— 绑定表是静态的，装不下「每个块不一样」的项。
   */
  { command: 'core.view/menu', kind: 'menu', when: 'blockMenuTarget && blockCanHaveView', group: 'block/2-block', order: 45, layer: 'core', label: t('menu.label.views'), keywords: ['view', 'table', 'grid', t('menu.kw.views')], icon: 'lucide:list-tree' },
  // 视图选项：四轴（筛选/排序/分组/显示）一个面。声明层（子块行内属性）是显示节的
  // 「编辑默认」入口——不再有独立菜单行，声明与覆写在同一个面里对得上
  { command: 'core.view/options', kind: 'menu', when: 'blockMenuTarget && blockCanHaveView', group: 'block/2-block', order: 46, layer: 'core', label: t('ui.view.options'), keywords: ['filter', 'sort', 'group', 'display', t('menu.kw.views')], icon: 'lucide:sliders-horizontal' },
  // zoom：进子树的入口挂在块菜单。**叶子块也给**（修订：
  // 块标左键＝聚焦是一贯行为：若叶子不给，点击结果会时 zoom 时不 zoom）
  { command: 'core.block/focus-block', kind: 'menu', when: 'blockMenuTarget', group: 'block/0-open', order: 10, layer: 'core', label: t('menu.group.open'), keywords: ['zoom', t('menu.kw.zoom')], icon: 'lucide:crosshair' },
  /**
   * 退回上一级：**最外层时不给入口**（`when` 挡住），不是点了没反应。
   *
   * ⚠️ 早先它没有绑定，只在命令面板里裸着一条——面板是「兜底可达性」，
   *    一条永远点不动的命令放在那里，用户只会以为是坏的。
   * ⚠️ 标题也从「退回顶层」改掉了：那个词把**系统架**露给了用户
   *    （用户世界里不该有「顶层」这个概念，根是系统自己的事）。
   */
  { command: 'core.block/zoom-out', kind: 'menu', when: 'blockMenuTarget && !blockIsRoot', group: 'blockMore/3', order: 30, layer: 'core', keywords: ['zoom', 'out', 'back'], icon: 'lucide:corner-up-left' },
  // 「在别处打开」的第二种落点：与 ⌘/Ctrl+点同一条路（`focus-block` 的 `newTab`）。
  // 菜单补的是**可发现性**——手势在，但没人知道它，等于没有。
  { command: 'core.block/focus-block', kind: 'menu', when: 'blockMenuTarget', group: 'blockMore/3', order: 10, layer: 'core', args: { newTab: true }, label: t('cmd.block.open-new-tab'), keywords: ['tab', 'page', 'open'], icon: 'lucide:crosshair' },
  { command: 'core.dock/open-block', kind: 'menu', when: 'blockMenuTarget', group: 'block/0-open', order: 20, layer: 'core', icon: 'lucide:panel-right-open' },
  // 「加到快捷」与「在右槽打开」是两条独立露面：前者只留一颗 44px 入口，后者摊一张窗口卡
  { command: 'core.dock/add-shortcut', kind: 'menu', when: 'blockMenuTarget', group: 'blockMore/3', order: 40, layer: 'core', icon: 'lucide:pin' },
  /* 整块底色：每个色板槽一行，斜杠里打颜色名就能挑到；多选时同一张子菜单管这一批 */
  { submenu: 'blockFill/', kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle || blockSelection', group: 'block/2-block', order: 15, layer: 'core', label: t('menu.label.fill'), icon: 'lucide:paint-bucket', actsOn: 'block' },
  ...COLOR_SLOTS.flatMap((color, i): Binding[] => {
    const row = { command: 'core.block/set-fill', args: { color }, layer: 'core' as const, icon: 'lucide:square', iconColor: COLOR_SLOT_CSS[color].ink, label: t('menu.label.fillOf', { c: t(`ui.color.${color}`) }) }
    return [
      { ...row, kind: 'menu', when: 'blockMenuTarget && blockCanSetStyle || blockSelection', group: 'blockFill/1', order: (i + 1) * 10, actsOn: 'block' },
      { ...row, kind: 'slash', when: 'editorTextFocus && blockCanSetStyle', group: 'slash/1-structure', order: 60 + i, keywords: [color, 'fill', 'background', t('menu.label.fill')] },
    ]
  }),
  { command: 'core.block/set-fill', args: { color: '' }, kind: 'menu', when: 'blockHasFill || blockSelection', group: 'blockFill/1', order: 90, layer: 'core', icon: 'lucide:eraser', label: t('menu.label.fillOff'), actsOn: 'block' },
  { command: 'core.block/set-fill', args: { color: '' }, kind: 'slash', when: 'editorTextFocus && blockHasFill', group: 'slash/1-structure', order: 69, layer: 'core', icon: 'lucide:eraser', label: t('menu.label.fillOff'), keywords: ['fill', 'background', t('menu.label.fill')] },
  /* 语言表生成的子菜单行（锚点在「这一块」组：语言是块自己的属性） */
  ...CODE_LANG_DECLS.map((d, i) => ({
    command: 'core.block/set-lang',
    kind: 'menu' as const,
    when: 'blockMenuTarget && blockIsCode',
    group: 'codeLang/1',
    order: (i + 1) * 10,
    args: { lang: d.id },
    layer: 'core' as const,
    label: codeLangLabel(d.id),
    icon: 'lucide:languages',
    actsOn: 'block' as const,
  })),

  /* ---- 删除：危险动作**同位** ---- */
  /**
   * **删除是一件事，一个入口**。页／标签／日记／字段定义／内容块都长在这里：
   * 它们差别只在「怎么删」（摘行还是库级软删＋换落点），那是机制，不是准入 ——
   * 准入只有一个变量（今天不删，见 `blockCanDelete`）。按身份分四行会让兼位的块
   * （页＋标签）出现两行做同一件事，且两行对同一个动作给出不同的守卫答案。
   *
   * 确认不在绑定层：它按**这次删的连带代价**算，没代价就不问 —— 见命令 handler。
   */
  { command: 'core.block/delete', kind: 'menu', when: 'blockMenuTarget && blockCanDelete', group: 'block/6-delete', order: 10, layer: 'core', keywords: [t('menu.kw.delete'), 'page', 'tag', 'journal'], icon: 'lucide:trash-2', danger: true },

  /* ---- AI：发外部请求的动作单独成组（见 group-titles 的 block/7-ai） ---- */
  /**
   * 单块也走同一个命令：`targetIds` 缺省就取块选区，而单块菜单进来时选区为空
   * （打开菜单时已被清掉）⇒ 命令回落到 `blockId`。**一条命令、两个入口**，
   * 不另造一条「单块版」——那样两份提示词与两条审阅面迟早分叉。
   */
  { submenu: 'blockAi/', kind: 'menu', when: 'blockMenuTarget', group: 'block/5-more', order: 10, layer: 'core', label: t('menu.group.ai'), icon: 'lucide:sparkles', actsOn: 'block' },
  { command: 'core.ai/set-icons', kind: 'menu', when: 'blockMenuTarget', group: 'blockAi/1', order: 10, layer: 'core', keywords: ['icon', 'ai'], actsOn: 'block', icon: 'lucide:sparkles' },
  { command: 'core.ai/apply-steps', kind: 'menu', when: 'blockMenuTarget', group: 'blockAi/1', order: 20, layer: 'core', keywords: ['ai', 'tag', 'property'], actsOn: 'block', icon: 'lucide:wand-sparkles' },
  /* 「粘贴为…」的两档：同一个命令，只差一个看法（菜单动态项由装配层现画，绑定点只给选项） */
  /**
   * ⚠️ 判据用 `blockFocused`（编辑器上下文里**有**这个键），不要用 `editorFocus`：
   * 那个键根本不存在 ⇒ `when` 恒假 ⇒ 菜单弹出来是空的，而且不报错。
   * 这两条只从块菜单的「粘贴为…」进来，那一刻块一定聚焦。
   */
  { command: 'core.embed/paste', kind: 'menu', when: 'blockFocused', group: 'embedPaste/1', order: 10, args: { view: 'mirror' }, layer: 'core', label: t('ui.embed.asMirror'), icon: 'lucide:panel-right-open' },
  { command: 'core.embed/paste', kind: 'menu', when: 'blockFocused', group: 'embedPaste/1', order: 20, args: { view: 'table' }, layer: 'core', label: t('ui.embed.asTable'), icon: 'lucide:table' },

  /* ================= 块选区：同一张菜单，多几行 =================
     **不另起一张菜单**。块选区与单块是同一个对象家族的两种规模，菜单回答的还是
     「对这几块做什么」——两套前缀会让同一件事在两处换个名字、换个位置（复制在多选里
     叫「复制选中的块（Markdown）」、单块里叫「复制块正文」），用户学到的不是动作，
     是两套方言。所以：一套行，`when` 决定此刻哪几行在场；落点由命令按选区分派。

     只有**真正只属于选区**的一行（取消块选择）住在这里；其余全在上面各组里，
     选区在场时它们照常出现，命令读到选区就作用于整组。 */
  { command: 'core.selection/clear', kind: 'menu', when: 'blockSelection', group: 'block/8-selection', order: 10, layer: 'core', icon: 'lucide:x' },

  /* ================= 斜杠菜单（输入 `/`） =================
     成员判据：只收「**这里要有什么、这一行变成什么**」——插入新内容
     （结构块／行内原子／归属）或本行变换，且每条都必须提供 ↵ 之外的能力。
     没有「正文块」：插一个普通块就是按 ↵，斜杠里再列一遍等于把同一个动作说两遍。
     折叠与删除不在斜杠：它们回答的是「对这块做什么」，不回答「这里有什么」——
     折叠是视图状态（⌘. 在），删除是块骨架操作（⌘⇧D／⌫ 在）。 */
  // 引文块：可写正文，插完光标就落在这一行（不像只读组件还要补一个空位）
  // 待办项：普通正文块带内置勾选框；与任务状态 select 是两套词汇，默认不走任务状态
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 16, layer: 'core', label: t('menu.label.todo'), args: { type: 'todo' }, keywords: ['todo', 'task', 'checkbox', 'check', t('menu.kw.todo')], icon: 'lucide:square-check' },
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 17, layer: 'core', label: t('menu.label.quote'), args: { type: 'quote' }, keywords: ['quote', 'blockquote'], icon: 'lucide:quote' },
  // 代码块：空行原地换骨架，语言再走块菜单的「语言…」
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 18, layer: 'core', label: t('menu.label.codeBlock'), args: { type: 'code' }, keywords: ['code', 'snippet'], icon: 'lucide:code' },
  // 图表：代码块的一种语言（读态渲染成图，写态还是源码）；插入带最小模板，落块即进写态
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 19, layer: 'core', label: t('ui.code.diagram.name'), args: { type: 'code', lang: 'mermaid', text: MERMAID_TEMPLATE }, keywords: ['mermaid', 'diagram', 'chart', 'graph', t('menu.kw.mermaid')], icon: 'lucide:workflow' },
  // SQL 查询：也是代码块的一种语言，读态是结果表；模板不改就能跑
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 19.5, layer: 'core', label: t('ui.sql.name'), args: { type: 'code', lang: SQL_BLOCK_LANG, text: SQL_BLOCK_TEMPLATE }, keywords: ['sql', 'query', 'database', t('menu.kw.sql')], icon: 'lucide:database' },
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 19.4, layer: 'core', label: t('ui.sql.askSlash'), args: { type: 'code', lang: SQL_BLOCK_LANG, ask: true }, keywords: ['ai', 'ask', 'chart', t('menu.kw.sql'), t('menu.kw.chart')], icon: 'lucide:sparkles' },
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 19.6, layer: 'core', label: t('ui.sql.chart'), args: { type: 'code', lang: SQL_BLOCK_LANG, text: SQL_CHART_TEMPLATE }, keywords: ['chart', 'echarts', 'graph', 'plot', t('menu.kw.chart')], icon: 'lucide:chart-column' },
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 19.7, layer: 'core', label: t('ui.widget.name'), args: { type: 'code', lang: HTML_BLOCK_LANG, ask: true }, keywords: ['html', 'widget', 'mini app', t('menu.kw.widget')], icon: 'lucide:app-window' },
  // 媒体/文件块：本地视频/音频/图片/书与在线视频共用这一个入口
  { command: 'core.editor/insert-media', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 18.7, layer: 'core', label: t('menu.label.mediaBlock'), keywords: ['media', 'video', 'audio', 'bilibili', 'youtube', 'file', 'image', 'book', 'asset', t('menu.kw.video'), t('menu.kw.file'), t('menu.kw.image')], icon: 'lucide:film' },
  { command: 'core.editor/insert-math-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 18.5, layer: 'core', label: t('menu.label.mathBlock'), keywords: ['math', 'latex', 'tex', 'equation', t('menu.kw.math')], icon: 'lucide:sigma' },
  // 分割线：没有正文的块，插完光标要落到它下面那一行（见 insertDividerAfter）
  { command: 'core.editor/insert-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 20, layer: 'core', label: t('menu.label.divider'), args: { type: 'divider' }, keywords: ['divider', 'hr', 'line', t('menu.kw.divider')], icon: 'lucide:minus' },
  // 行样式三行：**变换当前行**（不是在下方插一块）——段落/编号/标题是 ↵ 给不出的读法，
  // 尤其段落没有记号入口，大纲里 ↵ 给的是项目符号。`when` 挂 `blockCanSetStyle`：
  // 不能排版的行（页/代码/查询…）不给行；项目符号不列——大纲里它就是 ↵ 本身。
  { command: 'core.block/set-style', kind: 'slash', when: 'editorTextFocus && blockCanSetStyle', group: 'slash/1-structure', order: 21, layer: 'core', label: t('cmd.block.style-p'), args: { style: 'p' }, keywords: ['paragraph', 'pilcrow', 'text'], icon: 'lucide:pilcrow' },
  { command: 'core.block/set-style', kind: 'slash', when: 'editorTextFocus && blockCanSetStyle', group: 'slash/1-structure', order: 22, layer: 'core', label: t('cmd.block.style-ol'), args: { style: 'ol' }, keywords: ['numbered', 'ordered'], icon: 'lucide:list-ordered' },
  { command: 'core.block/set-style', kind: 'slash', when: 'editorTextFocus && blockCanSetStyle', group: 'slash/1-structure', order: 23, layer: 'core', label: t('cmd.block.style-h'), args: { style: 'h' }, keywords: ['heading', 'title'], icon: 'lucide:heading' },
  { command: 'core.query/insert', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 30, layer: 'core', label: t('cmd.query.insert'), keywords: ['query', 'filter', 'where'], icon: 'lucide:list-filter' },
  // 自动化：身份块物化顶层（创建后跳过去写定义）；与查询块同一条「结构」段
  { command: 'core.automation/create', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 32, layer: 'core', label: t('cmd.automation.create'), keywords: ['automation', 'rule', t('menu.kw.automation')], icon: 'lucide:zap' },
  // 看法：不带参数 ⇒ 命令开选择器选哪一种（与露面/标签同一条两段式；大纲不列——↵ 已经做了）
  { command: 'core.view/insert', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 35, layer: 'core', label: t('menu.label.insertView'), keywords: ['view', 'tabs', 'table', 'board', 'mindmap', t('menu.kw.view')], icon: 'lucide:layout-grid' },
  // 大纲表格直达：带 kind 跳过选择器（同一命令、同一落点）；空容器靠空态文案 + 宿主「新建一列」起步，不预置占位块
  { command: 'core.view/insert', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 36, layer: 'core', label: t('ui.view.kind.list-table'), args: { kind: 'list-table' }, keywords: ['table', 'grid', 'outline-table', t('menu.kw.view')], icon: 'lucide:table-properties' },
  { command: 'core.view/insert', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 37, layer: 'core', label: t('ui.view.kind.columns'), args: { kind: 'columns' }, keywords: ['columns', 'side by side', 'layout', t('menu.kw.columns')], icon: 'lucide:columns-2' },
  // 露面：不带参数 ⇒ 命令开选择器选目标块（与块菜单那条同一条路）
  { command: 'core.embed/insert', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 40, layer: 'core', label: t('ui.embed.insert'), keywords: ['embed', t('menu.kw.embed'), 'mirror'], icon: 'lucide:git-fork' },
  // 「复制块」是键盘用户唯一免鼠标的复制路径（⌘C+⌘V 要两步还得挪光标）
  { command: 'core.editor/duplicate-block', kind: 'slash', when: 'editorTextFocus', group: 'slash/1-structure', order: 50, layer: 'core', label: t('menu.label.duplicate'), icon: 'lucide:copy' },
  { command: 'core.editor/insert-page-ref', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 10, layer: 'core', label: t('menu.label.pageRef'), keywords: ['ref', 'link', t('menu.kw.ref')], icon: 'lucide:arrow-up-right' },
  // 日期：不带参数 ⇒ 命令开日历选择器（选中那天才回命令面插引用）
  { command: 'core.editor/insert-date-ref', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 15, layer: 'core', label: t('menu.label.dateRef'), keywords: ['date', 'day', 'journal', t('menu.kw.date')], icon: 'lucide:calendar' },
  // 斜杠菜单的「图片」是**真入口**（选文件）；不带 preset 才走 `App.pickImage()`
  { command: 'core.editor/insert-image', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 20, layer: 'core', label: t('menu.label.image'), keywords: ['image', 'asset', t('menu.kw.image')], icon: 'lucide:image' },
  // 行内数学式：插在光标处，建出来就打开源编辑器
  { command: 'core.editor/insert-math', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 21, layer: 'core', label: t('menu.label.math'), keywords: ['math', 'latex', 'tex', 'equation', t('menu.kw.math')], icon: 'lucide:variable' },
  { command: 'core.card/make', kind: 'slash', when: 'editorTextFocus && blockCanBeCard', group: 'slash/2-inline', order: 22, layer: 'core', label: t('menu.label.card'), keywords: ['card', 'flashcard', 'anki', t('menu.kw.card')], icon: 'lucide:square-stack' },
  // 外链：不带 `url` ⇒ 命令打开输入框（`App.showLinkComposer`）；带了 ⇒ 直接插
  { command: 'core.editor/insert-link', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 25, layer: 'core', label: t('menu.label.link'), keywords: ['link', 'url', t('menu.kw.link')], icon: 'lucide:link' },
  // 「标签」开选择器现挑，不插固定名字的标签——哪一个是用户的事，不是菜单的事
  { command: 'core.editor/pick-tag', kind: 'slash', when: 'editorTextFocus', group: 'slash/2-inline', order: 30, layer: 'core', label: t('menu.label.tag'), keywords: ['tag', t('menu.kw.tag')], icon: 'lucide:hash' },

  /* ================= 划选气泡（选中一段文本才浮出；顶部没有工具栏） ================= */
  { command: 'core.anno/toggle-bold', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 10, layer: 'core', icon: 'lucide:bold', label: t('menu.label.bold') },
  { command: 'core.anno/toggle-italic', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 20, layer: 'core', icon: 'lucide:italic', label: t('menu.label.italic') },
  { command: 'core.anno/toggle-underline', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 30, layer: 'core', icon: 'lucide:underline', label: t('menu.label.underline') },
  { command: 'core.anno/toggle-strike', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 40, layer: 'core', icon: 'lucide:strikethrough', label: t('menu.label.strike') },
  { command: 'core.anno/toggle-highlight', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 50, layer: 'core', icon: 'lucide:highlighter', label: t('menu.label.highlight') },
  { command: 'core.anno/toggle-code', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 60, layer: 'core', icon: 'lucide:code', label: t('menu.label.code') },
  { command: 'core.anno/clear-marks', kind: 'selection', when: 'editorTextFocus && !selectionEmpty && marking', group: 'sel/1-mark', order: 70, layer: 'core', icon: 'lucide:eraser', label: t('menu.label.clearMarks') },
  /**
   * 两个**值轴入口**：0 元决定（toggle）已经排完，这里才轮到 1 元决定。
   * 主条只放「轴」（带当前值色标），7 个槽进二级 —— 值域在任何时刻只回答
   * 一个问题，不该占 14 个常驻位置。`pick-bg` 紧挨高亮一键，是它的逃逸口。
   */
  { command: 'core.anno/pick-ink', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 80, layer: 'core', icon: 'lucide:baseline', label: t('menu.label.ink'), axis: 'ink' },
  { command: 'core.anno/pick-bg', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/1-mark', order: 82, layer: 'core', icon: 'lucide:highlighter', label: t('menu.label.pickBg'), axis: 'bg' },
  // 选中纯文本 -> 行内公式：与「转为引用」同一道门（单块纯文本），不另开一套选区块判据；
  // 公式不是普通 marks，所以单独成组，避免和加粗/斜体读成同一类格式。
  { command: 'core.editor/selection-to-math', kind: 'selection', when: 'editorTextFocus && selectionRef', group: 'sel/2-convert', order: 10, layer: 'core', icon: 'lucide:variable', label: t('menu.label.math') },
  { command: 'core.card/merge-clozes', kind: 'selection', when: 'editorTextFocus && selectionClozes', group: 'sel/2-convert', order: 19, layer: 'core', icon: 'lucide:combine', label: t('cmd.card.merge') },
  { command: 'core.card/cloze', kind: 'selection', when: 'editorTextFocus && !selectionEmpty', group: 'sel/2-convert', order: 20, layer: 'core', icon: 'lucide:rectangle-ellipsis', label: t('menu.label.cloze') },
  // 写备注：与「转为引用」同组（都是「这一段的去处」）。判据同宽：单块纯文本选区才有锚
  { command: 'core.notes/create', kind: 'selection', when: 'editorTextFocus && selectionRef', group: 'sel/2-ref', order: 25, layer: 'core', icon: 'lucide:message-circle', label: t('menu.label.writeNote') },
  /**
   * 选区 → 引用：与「复制为引文」同组（都是「这一段的去处」，不是格式）。
   * 只在单块纯文本选区上出现——跨块或夹着原子时「换成一枚引用」没有定义。
   */
  { command: 'core.editor/selection-to-ref', kind: 'selection', when: 'editorTextFocus && selectionRef', group: 'sel/2-ref', order: 20, layer: 'core', icon: 'lucide:arrow-up-right', label: t('menu.label.selectionToRef') },
  /**
   * 逃逸口：一键直达仍是主路径（同名地址／建页，零决策），只有「想关联别的页或块」
   * 才展开搜索窗。两颗同组相邻 ⇒ 视觉上是「转为引用」和它的展开箭头，不是第三个动作。
   */
  { command: 'core.editor/pick-selection-ref', kind: 'selection', when: 'editorTextFocus && selectionRef', group: 'sel/2-ref', order: 22, layer: 'core', icon: 'lucide:chevron-down', label: t('menu.label.pickSelectionRef') },
]

/* --------------------------------------------------------- 键位匹配 */

/* ---- 用户覆盖（设备态注入） ---- */

/**
 * 用户改过的键位。键＝**绑定身份**（命令＋参数：一条命令可以因参数不同而有多个动作，
 * 覆盖的是「这个动作」而不是「这条命令」）；值＝新键位，`null` ＝ 摘掉。
 *
 * 两份表按**引用了什么**分家（归属派生，不给用户开关）：
 *   · `userKeys` —— 静态命令，引用的是命令名 ⇒ 设备态，换库不变；
 *   · `libraryKeys` —— 自动化投影，args 里带 `automationId`（库对象）⇒ 库态，跟库走。
 * 身份不重叠（投影行的 args 必带 automationId），所以解析时两份都读、不会互相盖。
 *
 * 覆盖是设备/库各自状态；表本身保持静态；覆盖在**读的时候**生效（`effectiveKey`），
 * 启动与每次修改由装配层注入。
 */
const userKeys = new Map<string, string | null>()
const libraryKeys = new Map<string, string | null>()
const keyListeners = new Set<(changed: ReadonlySet<string>) => void>()

/** 覆盖表变更的订阅：只交出真正变了的动作身份，别让每条身体都为别人的绑键重建 */
export function onKeysChanged(fn: (changed: ReadonlySet<string>) => void): () => void {
  keyListeners.add(fn)
  return () => { keyListeners.delete(fn) }
}

/** 动作身份：命令＋参数（keymap 没有 group，这就是全部）——装配层拼身份走这里，不手写模板 */
export function actionIdOf(command: string, args?: Record<string, unknown>): string {
  return `${command}|${JSON.stringify(args ?? null)}`
}

/** 键位绑定的身份（keymap 没有 group：命令＋参数就是全部） */
export function bindingIdOf(b: Binding): string {
  return actionIdOf(b.command ?? b.submenu ?? '', b.args as Record<string, unknown> | undefined)
}

/** 整表替换用户覆盖（调用方给的是偏好里那份的现值；坏形状的项丢掉） */
export function setUserKeys(next: Record<string, string | null> | undefined): void {
  replaceKeys(userKeys, next)
}

/** 整表替换库态键位（自动化投影）；与设备那份互不重叠 */
export function setLibraryKeys(next: Record<string, string | null> | undefined): void {
  replaceKeys(libraryKeys, next)
}

function replaceKeys(target: Map<string, string | null>, next: Record<string, string | null> | undefined): void {
  const before = new Map(target)
  target.clear()
  if (next && typeof next === 'object') {
    for (const [id, key] of Object.entries(next)) {
      if (typeof id !== 'string' || id === '') continue
      if (key === null || typeof key === 'string') target.set(id, key)
    }
  }
  const changed = new Set<string>()
  for (const id of before.keys()) if (target.get(id) !== before.get(id)) changed.add(id)
  for (const id of target.keys()) if (!before.has(id)) changed.add(id)
  if (changed.size === 0) return
  for (const fn of keyListeners) fn(changed)
}

/**
 * 这条绑定**此刻生效**的键位；`null` ＝ 用户摘掉了（按键不再命中它）。
 * 两份覆盖表都查：静态命令读设备那份，投影行读库那份。
 */
export function effectiveKey(b: Binding): string | null {
  const id = bindingIdOf(b)
  const own = libraryKeys.get(id) ?? userKeys.get(id)
  return own !== undefined ? own : b.key ?? null
}

/** 可配键的动作（设置面一行 ＋ 解析时一条候选）——装配层从命令表＋投影现算 */
export interface KeyAction {
  /** 与 `bindingIdOf` 同形的身份 */
  id: string
  command: string
  title: string
  /** 命令声明的本地化分类，仅供设置面呈现。 */
  category?: string
  /** undefined=普通命令，null=未提供所有者的插件命令。 */
  pluginOwner?: CommandDecl['pluginOwner'] | null
  args?: Record<string, unknown>
  /** 检索别名（命令声明的 keywords；投影行没有）——设置页搜索吃它，标题是本地化文案、搜不到英文别名时靠它兜底 */
  keywords?: readonly string[]
  /** 绑定表里的默认键（没有则 null） */
  defaultKey: string | null
  /** 归属：由 args 是否引用库对象派生，设置面照此显示、写入照此分家 */
  scope: 'device' | 'library'
}

let keyActions: KeyAction[] | null = null

/** 运行中的插件登记的菜单、斜杠与默认键位；停用时整份换掉，静态表不动 */
let pluginBindings: readonly Binding[] = []
export function setPluginBindings(next: readonly Binding[]): void {
  pluginBindings = next
}
export function pluginBindingRows(): readonly Binding[] {
  return pluginBindings
}

/**
 * 用户在斜杠/块菜单里隐藏或调过的行（设备态；插件只在本机存在，偏好也只看本机）。
 * 读在解析时生效，与键位覆盖同一路：偏好只存用户写下的那份，表本身保持静态。
 */
let rowPrefs: RowPrefs = emptyRowPrefs()
export function setBindingRowPrefs(next: RowPrefs | undefined): void {
  rowPrefs = normalizeRowPrefs(next)
}

const rowSurfaceOf = (kind: BindingKind): RowSurface | null =>
  kind === 'slash' || kind === 'menu' ? kind : null

export function isBindingRowHidden(kind: BindingKind, id: string): boolean {
  const surface = rowSurfaceOf(kind)
  return surface !== null && rowPrefs[surface].hidden.includes(id)
}

/**
 * 注入全部可配键动作（命令面板可见命令 ＋ 自动化投影）。
 *
 * 它同时喂三处：按键解析（`resolveKey` 据此找到无默认键、但被配了键的动作）、
 * 速查表、设置面清单——三处共用一份，不会出现「配了但按不动」。
 */
export function setKeyActions(actions: KeyAction[]): void {
  keyActions = actions
}

function actionsOf(): KeyAction[] {
  if (keyActions) return keyActions
  // 未装配（纯逻辑测试）：退到绑定表的 keymap 行
  return BINDINGS.filter((b) => b.kind === 'keymap' && b.command).map((b) => ({
    id: bindingIdOf(b),
    command: b.command!,
    title: b.command!,
    args: b.args as Record<string, unknown> | undefined,
    defaultKey: b.key ?? null,
    scope: 'device',
  }))
}

/** 参与按键解析的 keymap 行：静态表 ＋ 「本来没键、但用户配了键」的动作 */
function keymapBindings(): Binding[] {
  const staticRows = [...BINDINGS, ...pluginBindings].filter((b) => b.kind === 'keymap')
  const actions = actionsOf()
  if (!keyActions) return staticRows
  const staticIds = new Set(staticRows.map(bindingIdOf))
  const extra: Binding[] = actions
    .filter((a) => !staticIds.has(a.id))
    // 额外动作也要带默认键：槽位这类库态规则没有静态行，默认键只能从 KeyAction 来。
    // 用户覆盖仍由 `effectiveKey` 先查覆盖表，再回落到这里；自动化按键在原子引用选中态让位。
    // 镜像元素框选是宿主内单个元素的焦点态：用户/库配键不得在这里劫持方向/Enter/Space
    .map((a) => ({
      command: a.command,
      args: a.args,
      kind: 'keymap',
      layer: 'user',
      when: a.command === 'core.automation/run' ? '!refNavSelected && !mirrorElementSelected' : '!mirrorElementSelected',
      ...(a.defaultKey ? { key: a.defaultKey } : {}),
    }))
  return [...staticRows, ...extra]
}

/** 这颗键此刻归哪条绑定（捕获时给一句实话；同名多义只报第一处） */
export function keyOwnerOf(key: string): string | null {
  const id = canonKey(key)
  for (const b of keymapBindings()) {
    const eff = effectiveKey(b)
    if (eff !== null && canonKey(eff) === id) return bindingIdOf(b)
  }
  return null
}

/**
 * 归宿主与窗口的键：退出／关窗／新窗（浏览器与系统壳的同名动作）。覆盖它们
 * 只会造出「按了没反应」的观感——壳先收到，命令永远不来。
 */
export const RESERVED_KEYS: readonly string[] = ['mod+q', 'mod+shift+w', 'mod+n']

/**
 * 设置界面捕获到的键能不能用；合法时给**归一化**的键位。
 *
 * 两条硬判据：
 *   · **必须带 ⌘/Alt 一类修饰键**——裸键归打字，绑走它每个字都进命令；
 *   · **保留键不可覆盖**（见 `RESERVED_KEYS`）。
 */
export function validateUserKey(raw: string): { ok: true; key: string } | { ok: false; reason: MsgId } {
  const key = canonKey(raw)
  if (key === '' || key === 'escape') return { ok: false, reason: 'ui.keys.needModifier' }
  const parts = key.split('+')
  if (!['mod', 'ctrl', 'meta', 'alt'].includes(parts[0] ?? '')) return { ok: false, reason: 'ui.keys.needModifier' }
  if (RESERVED_KEYS.includes(key)) return { ok: false, reason: 'ui.keys.reserved' }
  return { ok: true, key }
}

/* --------------------------------------------------------- 键位匹配 */

const MOD_ORDER = ['mod', 'ctrl', 'meta', 'alt', 'shift']

/**
 * 归一化绑定键（把修饰键排成固定顺序，便于字符串比较）。
 *
 * 键的身份是「**基键 ＋ 修饰键**」，不是「按出来的那个字符」：同一个物理键在
 * Shift／Alt 下会翻成另一个字符（`[` → `{`、`/` → `?`、`1` → `!`，mac 上 `⌥V` → `√`）。
 * 键位表写基键（`mod+shift+[`），而 `e.key` 给翻过的字符 ⇒ 两边都落回基键再比，
 * 否则「按 Ctrl/⌘+Shift+[」这类组合永远对不上（页签前后切换就这样静默死了）。
 * 字母不在此列：字母区认布局逻辑键（Dvorak／AZERTY 的 ⌘B 是用户看见的那个 B）。
 */
export function canonKey(k: string): string {
  const parts = k.toLowerCase().split('+').filter(Boolean)
  const mods = MOD_ORDER.filter((m) => parts.includes(m))
  const rest = parts.filter((p) => !MOD_ORDER.includes(p)).map((p) => (p.length === 1 ? SHIFT_BASE[p] ?? p : p))
  return [...mods, ...rest].join('+')
}

/**
 * Shift 把同一物理键翻成另一个字符（US 口径）。落回基键时**保留 shift 位**：
 * `⌘⇧[` 与 `⌘[` 仍是两条不同的和弦，只是不再因为字符长相不同而认错。
 *
 * `+` 也在表里：它既是和弦分隔符又是字符，先落回 `=`，否则事件 id 在 join／split
 * 之间会把键本身吃掉（`mod+shift++` 拆出来只剩 `mod+shift`）。
 */
const SHIFT_BASE: Record<string, string> = {
  '~': '`',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: '-',
  '+': '=',
  '{': '[',
  '}': ']',
  '|': '\\',
  ':': ';',
  '"': "'",
  '<': ',',
  '>': '.',
  '?': '/',
}

const KEY_ALIAS: Record<string, string> = {
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  ' ': 'space',
  esc: 'escape',
  del: 'delete',
  return: 'enter',
}

/**
 * 物理键码 → 美式布局基础字符。只喂「按住 Alt 时字符已被翻译层改掉」的场合，
 * 不是通用映射：Alt 没按时认 e.key（布局的逻辑键），这一份只在键身份已损坏时兜底。
 */
const CODE_CHAR: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
}

function charOfCode(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase()
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6)
  return CODE_CHAR[code]
}

/** 一次按键 → 归一化键 id */
export function eventKeyId(e: KeyboardEvent, isMac: boolean): string {
  const parts: string[] = []
  if (isMac ? e.metaKey : e.ctrlKey) parts.push('mod')
  if (isMac && e.ctrlKey) parts.push('ctrl')
  if (!isMac && e.metaKey) parts.push('meta')
  if (e.altKey) parts.push('alt')
  if (e.shiftKey) parts.push('shift')
  let k = e.key.toLowerCase()
  k = KEY_ALIAS[k] ?? k
  /**
   * **两级字符翻译**都收在这里，事件 id 出来的永远是「基键 ＋ 修饰键」：
   *
   * ① Shift 是**所有平台**的字符层：`⌘⇧[` 的 `e.key` 是 `{`、`⌘⇧?` 是 `?`、
   *    `⌘⇧1` 是 `!`。落回基键（`[`／`/`／`1`），shift 位仍留在 id 里。
   *    不落回的话，表里写 `mod+shift+[` 的绑定在真机上永远不命中（页签前后切换
   *    就这样静默死了：注释写着 ⌘⇧[，实际按不出来）。
   * ② macOS 的 Alt 也是字符翻译层（不是纯修饰键）：⌥V 的 e.key 是 '√'、⌥1 是 '¡'。
   *    这一类**不在 Shift 表里**（符号是排版变体），只能按物理键 e.code 认。
   *    只在 mac 生效 —— 其它平台 Alt 不吞字符，e.key 已是布局逻辑键。
   */
  k = k.length === 1 ? SHIFT_BASE[k] ?? k : k
  if (isMac && e.altKey) {
    const fromCode = charOfCode(e.code)
    if (fromCode !== undefined && fromCode !== k) k = fromCode
  }
  parts.push(k)
  return canonKey(parts.join('+'))
}

/** 平台化的键位显示（`mod+b` → `⌘B` / `Ctrl+B`） */
export function keyLabel(key: string, isMac = /Mac|iPhone|iPad/.test(navigator.platform)): string {
  const GLYPH: Record<string, string> = {
    enter: '↵',
    tab: '⇥',
    backspace: '⌫',
    delete: '⌦',
    escape: 'Esc',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
    space: '␣',
  }
  // 先归一再显示：同一个和弦只有一种写法（`mod+shift+?` 与 `mod+shift+/` 等价，显示 ⌘⇧/）
  return canonKey(key)
    .split('+')
    .map((p) => {
      if (p === 'mod') return isMac ? '⌘' : 'Ctrl+'
      if (p === 'shift') return isMac ? '⇧' : 'Shift+'
      if (p === 'alt') return isMac ? '⌥' : 'Alt+'
      if (p === 'ctrl') return '⌃'
      if (p === 'meta') return '⌘'
      return GLYPH[p] ?? (p.length === 1 ? p.toUpperCase() : p)
    })
    .join('')
}

/* --------------------------------------------------------- 解析 */

function layerWeight(l: Layer): number {
  return l === 'user' ? 3 : l === 'plugin' ? 2 : 1
}

/** when 求值：空表达式恒真；语法错误 ⇒ 假（并可由诊断面板看见） */
function whenOk(b: Binding, ctx: CtxKeys): boolean {
  if (!b.when) return true
  return evalWhenSafe(b.when, ctx).ok
}

export interface ResolveOpts {
  prefix?: string
  query?: string
  limit?: number
}

/**
 * 合并各层的表面行：同一条绑定（命令/子菜单 ＋ 分组 ＋ 参数）只留最高层，
 * 再按分组、用户次序、默认 order、命令名排序。**含隐藏行**——管理面要靠它把开关画回来。
 */
function surfaceRows(kind: BindingKind): Binding[] {
  const keyOf = (b: Binding): string =>
    `${b.command ?? b.submenu ?? ''}|${b.group ?? ''}|${JSON.stringify(b.args ?? null)}`
  const byKey = new Map<string, Binding>()
  for (const b of [...BINDINGS, ...pluginBindings]) {
    if (b.kind !== kind) continue
    const k = keyOf(b)
    const cur = byKey.get(k)
    if (!cur || layerWeight(b.layer) > layerWeight(cur.layer)) byKey.set(k, b)
  }
  const surface = rowSurfaceOf(kind)
  const rank = new Map<string, number>()
  if (surface !== null) rowPrefs[surface].order.forEach((id, i) => { if (!rank.has(id)) rank.set(id, i) })
  return [...byKey.values()].sort((a, b) => {
    const group = (a.group ?? '').localeCompare(b.group ?? '')
    if (group !== 0) return group
    const ra = rank.get(bindingIdOf(a))
    const rb = rank.get(bindingIdOf(b))
    const rankDiff = ra === rb ? 0 : ra === undefined ? 1 : rb === undefined ? -1 : ra - rb
    return rankDiff ||
      (a.order ?? 100) - (b.order ?? 100) ||
      (a.command ?? a.submenu ?? '').localeCompare(b.command ?? b.submenu ?? '')
  })
}

export interface SurfaceRowView {
  binding: Binding
  id: string
  hidden: boolean
}

/** 一个面的有效行（已合并层、按当前用户次序排序；含隐藏行，供管理面开关与移动） */
export function surfaceRowList(kind: BindingKind): SurfaceRowView[] {
  const surface = rowSurfaceOf(kind)
  const hidden = new Set(surface === null ? [] : rowPrefs[surface].hidden)
  return surfaceRows(kind).map((binding) => {
    const id = bindingIdOf(binding)
    return { binding, id, hidden: hidden.has(id) }
  })
}

/**
 * 解析某类绑定：只返回 `when` 为真者，按 (group, order) 升序、同命令多层时**高层胜出**。
 * `prefix` 过滤分组（块菜单用 `block/`、工具栏用 `tb/`）；`query` 做菜单内搜索。
 */
export function resolveBindings(kind: BindingKind, ctx: CtxKeys, opts: ResolveOpts = {}): Binding[] {
  const surface = rowSurfaceOf(kind)
  const hidden = new Set(surface === null ? [] : rowPrefs[surface].hidden)
  let out = surfaceRows(kind).filter((b) => whenOk(b, ctx) && !hidden.has(bindingIdOf(b)))
  if (opts.prefix) out = out.filter((b) => (b.group ?? '').startsWith(opts.prefix!))
  if (opts.query) {
    // 多词 AND、每词在任一字段里字面或发音成立（与全站候选面同一词法）——
    // 整串子串会让斜杠里搜「插入 块」这样的多词直接假零
    const q = opts.query
    out = out.filter((b) => fieldsTermsMatch([b.label ?? '', b.command ?? b.submenu ?? '', ...(b.keywords ?? [])], q))
  }
  return opts.limit ? out.slice(0, opts.limit) : out
}

export interface KeyAttempt {
  binding: Binding
  keyOk: boolean
  whenOk: boolean
}

export interface KeyResolution {
  hit: Binding | null
  attempts: KeyAttempt[]
  id: string
}

/**
 * 一次按键的解析：**从下往上求值，第一条 `key` ＋ `when` 都匹配的胜出**（VS Code 规则）。
 * `attempts` 供「按键命中追踪」用：没命中也能说清是哪一条的 `when` 拦住的。
 */
export function resolveKey(e: KeyboardEvent, ctx: CtxKeys, isMac: boolean): KeyResolution {
  const id = eventKeyId(e, isMac)
  // ：**所有键位绑定自动派生 `!composing`**（组合期一律不命中；Enter 归 IME 提交）
  if (ctx.composing) return { hit: null, attempts: [], id: `${id} (blocked:composing)` }
  // 排成「自下而上」：core → plugin → user（同层按表序），随后**反向遍历** ⇒ 第一条匹配的胜出
  const ordered = keymapBindings()
    .map((b, i) => ({ b, i }))
    .sort((x, y) => layerWeight(x.b.layer) - layerWeight(y.b.layer) || x.i - y.i)
    .map((x) => x.b)
  const attempts: KeyAttempt[] = []
  let hit: Binding | null = null
  for (let i = ordered.length - 1; i >= 0; i--) {
    const b = ordered[i]!
    // 用户覆盖在读的时候生效：摘掉的键位不参与解析，改过的按新键比
    const eff = effectiveKey(b)
    if (eff === null) continue
    const keyOk = canonKey(eff) === id
    if (!keyOk) continue
    const ok = whenOk(b, ctx)
    attempts.push({ binding: b, keyOk, whenOk: ok })
    if (ok && !hit) hit = b
  }
  return { hit, attempts, id }
}

/** 当前按键在引用/标签原子选中态下是否解析为打开目标命令（单源，供事件层放行给 dispatch） */
export function isRefNavOpenKey(e: KeyboardEvent, isMac: boolean): boolean {
  if (e.isComposing) return false
  return resolveKey(e, { editorTextFocus: true, refNavSelected: true }, isMac).hit?.command === REF_NAV_OPEN_COMMAND
}

/** 绑定表里出现过的全部键位（速查表用；用户覆盖生效后的样子） */
export function keymapRows(): { key: string; command: string; when: string; layer: Layer }[] {
  const out: { key: string; command: string; when: string; layer: Layer }[] = []
  const seen = new Set<string>()
  for (const b of keymapBindings()) {
    if (!b.command) continue
    const eff = effectiveKey(b)
    if (eff === null) continue
    // 同一身份覆盖后共用同一个键：速查表只报一行，不把同一个键念两遍
    const dedupe = `${bindingIdOf(b)}|${eff}`
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    out.push({ key: eff, command: b.command, when: b.when ?? '', layer: b.layer })
  }
  return out
}

/** 设置界面的键位清单：**一条动作身份一行**（可配键全集来自装配层，无默认键的命令也在） */
export interface KeymapSettingsRow {
  /** 绑定身份（`bindingIdOf`；写覆盖与重置都按它说话） */
  id: string
  command: string
  /** 显示名（命令 title；投影行是自动化名） */
  title: string
  category?: string
  pluginOwner?: KeyAction['pluginOwner']
  /** 检索别名（命令 keywords；投影行为空，靠自动化名搜） */
  keywords: readonly string[]
  /** 归属（派生，不改）：device ＝ 跟设备；library ＝ 跟库 */
  scope: 'device' | 'library'
  /** 生效键位（已归一；「已摘掉」＝ 空数组） */
  keys: string[]
  /** 用户覆盖：`undefined` ＝ 没动过；`null` ＝ 摘掉；字符串 ＝ 新键 */
  override: string | null | undefined
  when: string
}

export function keymapSettingsRows(): KeymapSettingsRow[] {
  const rows: KeymapSettingsRow[] = []
  for (const a of actionsOf()) {
    const own = (a.scope === 'library' ? libraryKeys : userKeys).get(a.id)
    const eff = own !== undefined ? own : a.defaultKey
    rows.push({
      id: a.id,
      command: a.command,
      title: a.title,
      ...(a.category ? { category: a.category } : {}),
      ...(a.pluginOwner !== undefined ? { pluginOwner: a.pluginOwner } : {}),
      keywords: a.keywords ?? [],
      scope: a.scope,
      keys: eff === null ? [] : [eff],
      override: own,
      when: '',
    })
  }
  return rows
}

/**
 * 设置页检索判据：一个查询词同时问三件事——名字（标题）、命令、键位。
 *
 * 键位那一格两种形都要能命中：canonical（`mod+alt+r`，按 chord 录入时写入的形状）
 * 与平台字形（`⌘⌥R`，人眼读的形状）——只认一种，「⌘↵ 归谁」和「mod+enter」必有一边搜不到。
 */
export function matchKeySettingsRow(row: KeymapSettingsRow, query: string, isMac: boolean): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  // 名字侧（标题/命令/keywords）走候选面谓词（多词 AND＋发音）；键位形是符号串，保持整串字面
  if (fieldsTermsMatch([row.title, row.command, ...row.keywords], query)) return true
  const chords: string[] = []
  for (const k of row.keys) chords.push(k, keyLabel(k, isMac))
  return chords.join('\n').toLowerCase().includes(q)
}

/** 给「Inspect Context Keys」用：把 ctx 里被绑定表引用到的键标出来 */
export function referencedKeys(): string[] {
  const out = new Set<string>()
  for (const b of BINDINGS) {
    if (!b.when) continue
    for (const m of b.when.matchAll(/[A-Za-z_$][A-Za-z0-9_$.]*/g)) {
      const w = m[0]
      if (['true', 'false', 'null', 'undefined', 'in', 'not'].includes(w)) continue
      out.add(w)
    }
  }
  return [...out].sort()
}
