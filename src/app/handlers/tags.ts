/**
 * 角色与归属边 handler。
 *
 * 「这块是什么」用角色（`as-page` / `as-tag`），「这一块归在谁下面」用归属边
 * （`core.belongs-to/*`）——两件事，两个区段。
 */
import { blockTypeOf, declaredFieldIds, displayNameOf, hasList, hasValue, listsOf, styleBlockReason, docModeOf, canSetBlockStyle, isColorSlot, unstyledDirectChildren, CODE_TYPE, QUOTE_TYPE, type BlockStyle } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import type { ClipboardTagPayload } from '../../core/infra/clipboard-payload.ts'
import { buildCopyHtml } from '../../view/editor/clipboard-flavor.ts'
import { docModeActionAvailability, docModeUnavailableText } from '../retrieval/menu-shape.ts'
import type { App, Handler } from '../../core/infra/ports.ts'
import { curBlock, idsOfThisCall, S, targetIdsOf } from './shared.ts'

/**
 * 给一块挂标签（`id` 优先，名字回落）——单块与批量共用的唯一一份判据。
 * 批量时只在外面包一次撤销组；这里不关心「是不是批量」。
 */
/**
 * AI 动作的目标集：与其它块命令同一条判据（显式目标 → 块选区 → 跨块文字覆盖 →
 * 显式 `blockId`），只是不退回光标：三条都没有 ⇒ 空数组（调用方给「先选几块」的提示）。
 */
const aiTargetIds = (a: Record<string, unknown>, app: App): string[] =>
  idsOfThisCall(a, app, { caret: false }) ?? []

/** 复制一枚标签引用；`withValues` 时只带这枚标签声明、源块有值的格 */
const copyTagRef = (app: App, blockId: string, tagId: string, withValues: boolean): boolean => {
  const host = app.ed.store.find(blockId)
  const tag = app.ed.store.find(tagId)
  if (!host || !tag || !hasList(tag, 'tag')) return false
  const payload: ClipboardTagPayload = { kind: 'tag', ids: [tagId] }
  if (withValues) {
    const values: Record<string, unknown> = {}
    for (const pid of declaredFieldIds(tag)) {
      if (hasValue(host, pid)) values[pid] = host.props?.[pid]
    }
    if (Object.keys(values).length > 0) payload.values = values
  }
  const text = displayNameOf(tag)
  app.copyFlavors(
    { text, html: buildCopyHtml(text, payload) },
    t(withValues ? 'ui.toast.tagValuesCopied' : 'ui.toast.tagCopied'),
  )
  return true
}

const addTagOne = (app: App, blockId: string, tagId: string, name: string): boolean => {
  if (blockId === '') return false
  if (tagId !== '') {
    const tag = app.ed.store.find(tagId)
    const aliases = tag?.props?._aliases
    const displayName = Array.isArray(aliases) ? aliases[0] : undefined
    if (typeof displayName !== 'string' || displayName === '') return false
    return app.ed.addTag(blockId, displayName)
  }
  const trimmed = name.trim()
  if (trimmed === '') return false
  return app.ed.addTag(blockId, trimmed)
}

export const TAGS_HANDLERS: Record<string, Handler> = {
  /* ---- 角色 ---- */
  'core.block/as-page': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    return ids ? app.addBlockRole(ids, 'page') : false
  },
  'core.block/unpage': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    return ids ? app.removeBlockRole(ids, 'page') : false
  },
  /**
   * 提取为页：标记 ＋ 搬到森林顶层 ＋ 原位置留下引用。
   * 三个前提（森林根／身份块／撞名）由门面先判，handler 只报「这块」。
   */
  'core.block/extract-to-page': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    return id ? app.extractToPage(id) : false
  },
  /** 并进另一页／标签：没点名哪一块时，光标那块有名字用它，否则用当前页 */
  'core.block/merge-into': (a, app) => {
    const cur = curBlock(app)
    const b = cur ? app.ed.store.find(cur) : undefined
    const id = S(a.blockId) || (b && listsOf(b).length > 0 ? b.id : app.activePageId())
    if (!id) return false
    app.mergeInto(id, S(a.targetId) || undefined)
    return true
  },
  'core.block/as-tag': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    return ids ? app.addBlockRole(ids, 'tag') : false
  },
  'core.block/untag': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    return ids ? app.removeBlockRole(ids, 'tag') : false
  },
  /** 设身份色：`color` 缺省/空串 ＝ 摘色（无颜色是合法态） */
  'core.block/set-color': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    if (!ids) return false
    const color = a.color === undefined || a.color === null ? null : S(a.color)
    return app.setBlockColor(ids, color)
  },
  /** 设正文染色范围：`self`/`member` 缺省＝不动，`''` 或 `'off'`＝关，`'line'`/`'tree'`＝开 */
  'core.block/set-dye': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    if (!ids) return false
    const parse = (v: unknown): 'line' | 'tree' | null | undefined => {
      if (v === undefined) return undefined
      if (v === 'line' || v === 'tree') return v
      if (v === '' || v === 'off') return null
      return undefined
    }
    const self = parse(a.self)
    const member = parse(a.member)
    if (self === undefined && member === undefined) return false
    // 显式传了非法值（非 undefined/已知字符串）时 parse 给 undefined，与「没传」同形；
    // 因此这里按「原键是否在场」区分，避免把坏值静默当成没传。
    if ((a.self !== undefined && self === undefined) || (a.member !== undefined && member === undefined)) return false
    return app.setBlockDye(ids, {
      ...(self !== undefined ? { self } : {}),
      ...(member !== undefined ? { member } : {}),
    })
  },
  /** 设脸：`icon` 缺省/空串 ＝ 摘图标（回落角色默认） */
  'core.block/set-icon': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    if (!ids) return false
    const icon = a.icon === undefined || a.icon === null ? null : String(a.icon)
    return app.setBlockIcon(ids, icon)
  },
  /**
   * **用 AI 配图标**（单块与批量同一条命令）。
   *
   * 图标不是第二个协议：它走同一条「步骤提案」管道，只是预设配方的能力范围
   * 只有 `core.block/set-icon`。审阅、执行、撤销与「用 AI 整理」完全同一条路。
   *
   * 目标集的三个来源，顺序固定：显式 `targetIds`（批量菜单／自动化）→
   * 块选区（批量菜单进来时的形状）→ 显式 `blockId`（单块菜单进来时的形状，
   * 那条路上选区已被清掉）。三条都没有 ⇒ 什么都不问——**不拿「当前光标那一块」
   * 顶替**：光标只是「我正在打字的地方」，不是「我要改这块」的意思表示。
   */
  'core.ai/set-icons': (a, app) => {
    const ids = aiTargetIds(a, app)
    if (ids.length === 0) {
      app.toast(t('ui.ai.icons.noSelection'), 'info')
      return false
    }
    app.openAiRecipeSteps(ids, 'builtin/icon')
    return true
  },
  'core.ai/batch': (a, app) => {
    app.openAiBatch(a.place === 'tab' || a.place === 'center' ? 'tab' : 'dock')
    return true
  },
  'core.ai/batch-tab': (_a, app) => {
    app.openAiBatch('tab')
    return true
  },
  /**
   * **用 AI 整理**：与配图标同一条目标解析（显式列表 → 块选区 → 单块），
   * 但产物不是图标而是「待执行步骤」。执行或存规则都由审阅面回调决定，
   * handler 本身不碰异步、不碰 DOM、不碰数据库。
   */
  'core.ai/apply-steps': (a, app) => {
    const ids = aiTargetIds(a, app)
    if (ids.length === 0) {
      app.toast(t('ui.ai.steps.noSelection'), 'info')
      return false
    }
    app.openAiRecipeSteps(ids, 'builtin/organize')
    return true
  },
  /**
   * **用一份配方**（右键菜单里配置过的 AI 动作）：与「整理」同一条管道，
   * 只是配方 id 由菜单行给；范围、模型覆盖都跟着那份配方。
   */
  'core.ai/apply-recipe': (a, app) => {
    const recipeId = S(a.recipeId)
    if (recipeId === '') return false
    const ids = aiTargetIds(a, app)
    if (ids.length === 0) {
      app.toast(t('ui.ai.steps.noSelection'), 'info')
      return false
    }
    app.openAiRecipeSteps(ids, recipeId)
    return true
  },
  /**
   * **文本配方**（总结类）：与步骤配方同一条目标解析，产物不执行——
   * 审阅面决定复制还是插入为子块，写仍归宿主的一个事务口。
   */
  'core.ai/summarize': (a, app) => {
    const recipeId = S(a.recipeId) || 'builtin/summarize'
    const ids = aiTargetIds(a, app)
    if (ids.length === 0) {
      app.toast(t('ui.ai.steps.noSelection'), 'info')
      return false
    }
    app.openAiRecipeText(ids, recipeId)
    return true
  },
  'core.block/configure': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    app.openBlockConfig(id)
    return true
  },
  'core.block/set-type': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const type = S(a.type)
    if (!ids || !type) return false
    if (type === QUOTE_TYPE) return app.convertToQuote(ids, S(a.variant, '') || undefined)
    const lang = S(a.lang, '')
    return app.setBlockType(ids, type, lang === '' ? undefined : lang)
  },
  /**
   * **行样式**（`_style`）：段落／项目符号／编号／标题。
   * 拒绝要说原因：有子块转段落是「p 叶子闸」，与「这块不能排版」不是一句话。
   */
  'core.block/set-style': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const style = S(a.style)
    if (!ids || (style !== 'p' && style !== 'ul' && style !== 'ol' && style !== 'h')) return false
    const cast = style as BlockStyle
    const blocks = ids.map((id) => app.ed.store.find(id)).filter((b) => b !== undefined)
    if (blocks.length === 0) return false
    const usable = blocks.filter((b) => styleBlockReason(b, cast) === null)
    if (usable.length === 0) {
      const reason = styleBlockReason(blocks[0]!, cast)
      if (reason === 'children') app.toast(t('ui.style.pWithChildren'), 'warn')
      else if (reason !== null) app.toast(t('ui.style.cannotStyle'), 'warn')
      return false
    }
    return app.ed.setStyle(
      usable.map((b) => b.id),
      cast,
    )
  },
  /** 整块底色：`color` 空 ＝ 去掉 */
  'core.block/set-fill': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const color = S(a.color, '')
    if (!ids || (color !== '' && !isColorSlot(color))) return false
    if (color === '') return app.setBlockFill(ids, null)
    if (!ids.some((id) => { const b = app.ed.store.find(id); return b !== undefined && canSetBlockStyle(b) })) {
      app.toast(t('ui.style.cannotStyle'), 'warn')
      return false
    }
    return app.setBlockFill(ids, color)
  },
  /** 「转为文档（这一层）」：只写当前容器直接子块的 `_style`，一步撤销 */
  'core.block/to-document': (a, app) => {
    const id = S(a.blockId) || undefined
    const changed = app.ed.toDocumentLayer(id)
    if (changed > 0) app.toast(t('ui.style.toDocumentDone'), 'ok')
    return changed > 0
  },
  /**
   * **文档模式开关**：写聚焦根（或指定块）的 `_docMode`，一条撤销。
   * 只改呈现与「新块默认段落」，`_style`/`children` 一个字节不动。
   *
   * `root: true` 是**键位专用**：`⌘⇧O` 永远作用在聚焦根，不跟随光标所在子块——
   * 否则在正文里按一次会把某个子块误设成文档。
   */
  'core.block/toggle-doc-mode': (a, app) => {
    const id = a.root === true
      ? (app.ed.doc.focusRootId ?? '')
      : (S(a.blockId) || curBlock(app) || app.ed.doc.focusRootId || '')
    if (!id) return false
    const b = app.ed.store.find(id)
    if (!b) return false
    const wasDoc = docModeOf(b)
    /**
     * **能不能开文档只问一处**：菜单行的禁用与这里的拒绝共用 `docModeAvailability`。
     * 已开文档的块必须能关回去——即使它的形状后来不再合格。
     */
    if (!wasDoc) {
      const availability = docModeActionAvailability(b)
      if (!availability.available) {
        app.toast(docModeUnavailableText(availability.reason), 'warn')
        return false
      }
    }
    const ok = app.ed.toggleDocMode(id)
    /**
     * 开启后发现这一层还有大纲项：给一次可执行的提示，不自动转换。
     * 判据与「转为文档（这一层）」共用 `unstyledDirectChildren`——提示说有、点下去改的
     * 必须是同一批行。
     */
    if (ok && !wasDoc) {
      const root = app.ed.store.find(id)
      if (root && unstyledDirectChildren(root).length > 0) app.promptDocConvert(id)
    }
    return ok
  },

  /** 代码块的语言：只改 `_lang`，正文与骨架不动（未知语言由读侧按纯文本降级） */
  'core.block/set-lang': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const lang = S(a.lang, '')
    if (!ids || !lang) return false
    const codeIds = ids.filter((id) => {
      const b = app.ed.store.find(id)
      return b !== undefined && blockTypeOf(b) === CODE_TYPE
    })
    if (codeIds.length === 0) return false
    return app.setBlockType(codeIds, CODE_TYPE, lang === 'plain' ? undefined : lang)
  },
  /** 图片块的显示宽度（比例，`1`＝铺满）：拖把手松手写一次，块菜单也有几档 */
  'core.block/set-asset-width': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const w = typeof a.width === 'number' ? a.width : Number(S(a.width, ''))
    if (!ids || !Number.isFinite(w)) return false
    return app.setAssetWidth(ids, w)
  },
  /** 图片块的对齐（`l`／`c`／`r`）：只在窄于铺满时看得出来 */
  'core.block/set-asset-align': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    const align = S(a.align, '')
    if (!ids || (align !== 'l' && align !== 'c' && align !== 'r')) return false
    return app.setAssetAlign(ids, align)
  },
  /** 识别图片里的文字：只读面板（计算与失败提示都在装配层） */
  'core.image/recognize-text': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    app.showOcrPanel(id)
    return true
  },
  /** 图片工具条的“图内文字”：有文本就复制，没有就识别并开面板（判据在装配层） */
  'core.image/ocr': (a, app) => {
    const id = S(a.blockId) || curBlock(app)
    if (!id) return false
    app.ocrTextAction(id)
    return true
  },
  /**
   * **只建标签块**（不写归属、不留行内出现）：目录卡按名字新建走这里。
   * `#` 那条路会把出现写进正文，`core.tags/add` 要宿主块——都不是「建一个身份」本身。
   */
  'core.tag/create': (a, app) => {
    const name = S(a.name, '').trim()
    if (name === '') return false
    app.createTag(name)
    return true
  },
  /**
   * **块级标签的两个入口**（属性面板用）。
   *
   * 只写归属：与正文里敲 `#名`（那是提及，不写 `_tags`）是两件事，不会互相代替。
   * 撤销由编辑器记（一次挂/摘＝一笔撤销），所以这里不再包一层事务。
   */
  'core.tags/add': (a, app) => addTagOne(app, S(a.blockId, ''), S(a.tagId, ''), S(a.name, '')),
  'core.tags/copy': (a, app) => copyTagRef(app, S(a.blockId, ''), S(a.tagId, ''), false),
  'core.tags/copy-with-values': (a, app) => copyTagRef(app, S(a.blockId, ''), S(a.tagId, ''), true),
  /** 批量条走这条：目标集由入口给，载荷由装配层从剪贴板读 */
  'core.tags/paste': (a, app) => {
    const ids = targetIdsOf(a.targetIds)
    if (ids.length === 0) return false
    app.pasteTag(ids)
    return true
  },
  'core.tags/add-many': (a, app) => {
    const ids = targetIdsOf(a.targetIds)
    const tagId = S(a.tagId, '')
    const name = S(a.name, '')
    if (ids.length === 0 || (tagId === '' && name.trim() === '')) return false
    const ed = app.ed
    let changed = false
    ed.beginUndoGroup()
    try {
      for (const id of ids) changed = addTagOne(app, id, tagId, name) || changed
    } finally {
      ed.endUndoGroup('other')
    }
    return changed
  },
  'core.tags/remove': (a, app) => {
    const blockId = S(a.blockId, '')
    const tagId = S(a.tagId, '')
    if (blockId === '' || tagId === '') return false
    return app.ed.removeTag(blockId, tagId)
  },
  'core.tags/remove-with-fields': (a, app) => {
    const blockId = S(a.blockId, '')
    const tagId = S(a.tagId, '')
    if (blockId === '' || tagId === '') return false
    return app.ed.removeTag(blockId, tagId, { clearFields: true })
  },
  'core.tags/remove-many': (a, app) => {
    const ids = targetIdsOf(a.targetIds)
    const tagId = S(a.tagId, '')
    if (ids.length === 0 || tagId === '') return false
    const ed = app.ed
    let changed = false
    ed.beginUndoGroup()
    try {
      for (const id of ids) changed = app.ed.removeTag(id, tagId) || changed
    } finally {
      ed.endUndoGroup('other')
    }
    return changed
  },
  /** 重排归属序：只许换序（集合一致性判在编辑器里），顺序喂块标的借形/借色 */
  'core.tags/reorder': (a, app) => {
    const blockId = S(a.blockId, '')
    if (blockId === '' || !Array.isArray(a.tagIds)) return false
    return app.ed.reorderTags(blockId, a.tagIds.map(String))
  },

  /* ---- 归属边 ---- */
  'core.belongs-to/add': (a, app) => {
    const childId = S(a.childId)
    const parentId = S(a.parentId)
    if (!childId || !parentId) return false
    return app.addBelongsTo(childId, parentId)
  },
  /** 按名加边：名字没有对应块时同一笔事务里建块（露面继承子块）＋写边 */
  'core.belongs-to/add-by-name': (a, app) => {
    const childId = S(a.childId)
    const name = S(a.name, '')
    if (!childId || name.trim() === '') return false
    return app.addBelongsToByName(childId, name)
  },
  'core.belongs-to/remove': (a, app) => {
    const childId = S(a.childId)
    const parentId = S(a.parentId)
    if (!childId || !parentId) return false
    app.removeBelongsTo(childId, parentId)
    return true
  },
  'core.belongs-to/prune': (a, app) => {
    const childId = S(a.childId)
    if (!childId) return false
    app.pruneBelongs(childId)
    return true
  },
  'core.editor/pick-tag': (a, app) => {
    const ids = idsOfThisCall(a, app, { allRows: true })
    if (!ids) return false
    app.showTagPicker(ids)
    return true
  },
}
