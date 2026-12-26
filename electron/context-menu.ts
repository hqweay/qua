/**
 * **系统原生右键菜单的模板**（纯数据，不 import `electron`）。
 *
 * 单独成文件的原因与 `src/ui/overlay/group-titles.ts` 同一条：它是**纯函数**，
 * 能在 node 单测里跑；而 `electron/main.ts` 一 import 就连上了整个外壳。
 * 菜单模板最容易「看着对、实际少一项」——平台方言（macOS 的 `services`、
 * 各平台的 `pasteAndMatchStyle` 有无）只能靠断言钉住。
 *
 * ## 判据
 *
 * 这是**平台的菜单**，不是我们的动作菜单：我们的自绘菜单回答「对这一块做什么」，
 * 这里回答「这段字怎么办」。所以条目只用 `role`，不挂业务命令——
 * 复制／剪切走的是 Chromium 的编辑命令，renderer 上已有的 `copy`/`cut` 监听
 * 照常触发（行内原子投影与会话账都在那一层）。
 *
 * ⚠️ **文本框（input／textarea）与正文是两份模板**：正文的选区要能走「查询」
 *    「朗读」「写作工具」这些系统能力，而文本框不需要、且 `pasteAndMatchStyle`
 *    在文本框里语义不同。
 */

/** 与 `electron` 的 `ContextMenuParams` 对齐的最小子集：只取决策用得到的几格 */
export interface TextMenuContext {
  /** 落点是不是可编辑的文本框（input／textarea），不是正文 */
  isTextInput: boolean
  /** 这一段能不能编辑（只读预览里不能剪切、不能粘贴） */
  isEditable: boolean
  /** 正文当前有没有非空文字选区；没有选区时只显示可以执行的粘贴项 */
  hasSelection: boolean
  /** Electron renderer 报告此刻是否能粘贴 */
  canPaste: boolean
  /** 当前平台（`process.platform`）；模板里只有 macOS 才多那一节 */
  platform: string
}

/** 菜单项的最小子集：`role` 是 Electron 的字符串方言，`label` 走词典 */
export interface MenuEntry {
  role?: string
  /** `type: 'separator'` 的行只有这一格（Electron 的类型也只认这个形状） */
  type?: 'separator'
  label?: string
}

/**
 * 正文右键的「有没有选中内容」判据：只有换行不算选区。
 * macOS 空段落插入点右键会把段落换行塞进 selectionText（`"\n"`），
 * 直接看长度会弹出剪切/拷贝都无效的整段选区菜单。
 */
export function contextSelectionHasContent(
  selectionText: string,
  range?: { platform: string; isEditable: boolean; mediaType: string; canCopy: boolean },
): boolean {
  // Windows 的末行划选覆盖层有时不报告文字，但 Chromium 的实际选区仍可以复制。
  // 只在文本完全缺失时补判；macOS 空段落的换行和真正空光标仍不算选区。
  if (selectionText.length > 0) return selectionText.replace(/[\r\n]/g, '').length > 0
  return range?.platform === 'win32' && range.isEditable && range.mediaType === 'none' && range.canCopy
}

/**
 * 构建模板。
 *
 * `t` 由调用方传入（主进程持有当前语言的词典）；纯函数不 import 词典，
 * 于是测试里可以塞一份固定的英文表，断言的是**结构**而不是文案。
 */
export function textMenuTemplate(ctx: TextMenuContext, t: (id: string) => string): MenuEntry[] {
  const sep: MenuEntry = { type: 'separator' }
  const copy: MenuEntry = { role: 'copy', label: t('menu.item.copy') }
  const cut: MenuEntry = { role: 'cut', label: t('menu.item.cut') }
  const paste: MenuEntry = { role: 'paste', label: t('menu.item.paste') }
  const selectAll: MenuEntry = { role: 'selectAll', label: t('menu.item.selectAll') }

  /**
   * **文本框**：这一套是表单控件的最小闭环。只读时只留「拷贝／全选」——
   * 剪切与粘贴在只读文本框里按下去必然无效，摆在那里就是点不动的一行。
   */
  if (ctx.isTextInput) {
    if (!ctx.isEditable) return [copy, selectAll]
    return [cut, copy, paste, { role: 'pasteAndMatchStyle', label: t('menu.item.pasteAndMatchStyle') }, sep, selectAll]
  }

  // 可编辑正文的空插入点没有可剪切/复制的内容。只摆 Electron 确认可用的粘贴，
  // 不让平台角色出现一行点了无效的复制或剪切。
  if (!ctx.hasSelection) return ctx.isEditable && ctx.canPaste ? [paste] : []

  /**
   * **正文选区**：平台的完整一套。
   *
   * macOS 上用 `role:'services'` 拿系统的「服务」子菜单；它只在 macOS 有意义
   * （其他平台没有这个概念，写上去就是一条点不动的空行）。
   * 带 `frame` 调 `popup()` 时，系统还会把「查询／翻译／写作工具」这些
   * **由系统注入**的条目并进来——那些不进模板，也不该进。
   *
   * ⚠️ 正文不摆「全选」：`role:'selectAll'` 走的是 Chromium 原生全选，而块编辑器
   *    含 `contenteditable=false` 子树，原生全选会退化成空选区；真正能用的是
   *    ⌘A（`core.editor/select-all`，自建跨块 Range）。文本框不在此列——原生
   *    input 的全选正常。
   *
   * ⚠️ 只读正文里没有「剪切」：那是只读投影（日期行／字段定义名），
   *    按下去不会发生任何事。
   */
  const items: MenuEntry[] = ctx.isEditable
    ? [cut, copy, paste, { role: 'pasteAndMatchStyle', label: t('menu.item.pasteAndMatchStyle') }]
    : [copy]
  if (ctx.platform === 'darwin') {
    items.push(sep, { role: 'services', label: t('menu.item.services') })
  }
  return items
}
