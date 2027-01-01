/**
 * 命令表—— **纯语义**：`name` / `title` / `args` / `capability` / `undoable` / `version`。
 *
 * ⚠️ 命令**完全不知道 UI**：这里没有 `key`、没有 `context`、没有 `host`。
 * 键位／菜单／斜杠／工具栏／命令面板全都是**绑定表**（`core/bindings.ts`）的渲染结果。
 * 命令面板列的是**本表的全部命令**，与有没有键位无关。
 */
import { COLOR_SLOTS } from '../model/runs.ts'
import type { CommandDecl } from '../infra/ports.ts'
import type { MsgId } from '../infra/msg.ts'
import { API_COMMAND_OPS } from '../api/contract.ts'
// ⚠️ 三个收敛点之一：命令表的 `title` / `category` / `keywords` **一律走 t**
import { t } from '../infra/msg.ts'


/* ---------------------------------------------------------- 命令表本体 */
/* ---------------------------------------------------------- 机器接口命令声明（契约投影） */

const API_TITLE_KEYS: Record<string, MsgId> = {
  'core.api/insert-markdown': 'cmd.api.insertMarkdown',
  'core.api/find-blocks': 'cmd.api.findBlocks',
  'core.api/ensure-property': 'cmd.api.ensureProperty',
  'core.api/propose-run': 'cmd.api.proposeRun',
  'core.api/get-block': 'cmd.api.findBlocks',
  'core.api/update-block': 'cmd.block.configure',
  'core.api/delete-block': 'cmd.block.delete',
  'core.api/create-page': 'cmd.page.create',
  'core.api/ensure-journal': 'cmd.journal.open',
  'core.api/create-query': 'cmd.query.create',
  'core.api/move-block': 'cmd.block.move-to',
  'core.api/ensure-tag': 'cmd.api.ensureTag',
  'core.api/add-choice': 'cmd.api.addChoice',
  'core.api/rename-property': 'cmd.api.renameProperty',
  'core.api/render-markdown': 'cmd.api.renderMarkdown',
  'core.api/read-asset': 'cmd.api.readAsset',
}

const API_COMMAND_DECLS: CommandDecl[] = API_COMMAND_OPS.map((op) => ({
  name: op.command,
  title: t(API_TITLE_KEYS[op.command] ?? 'cmd.api.findBlocks'),
  capability: op.capability,
  undoable: false,
  version: op.version,
  category: t('menu.cat.editor'),
  hidden: true,
  args: op.input,
  keywords: ['api', ...op.command.slice('core.api/'.length).split('-')],
  ...(op.expose.http ? { expose: { http: { description: op.description } } } : {}),
}))


export const COMMANDS: CommandDecl[] = [
  /* ---- 编辑器 · 结构 ---- */
  { name: 'core.editor/split-block', title: t('cmd.editor.split-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), hidden: true, keywords: ['enter', t('menu.kw.enter')] },
  { name: 'core.editor/backspace', title: t('cmd.editor.backspace'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), hidden: true },
  { name: 'core.editor/forward-delete', title: t('cmd.editor.forward-delete'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), hidden: true },
  { name: 'core.editor/select-all', title: t('cmd.editor.select-all'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), keywords: ['select all', 'cmd+a'] },
  { name: 'core.editor/indent-block', title: t('cmd.editor.indent-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['tab', t('menu.kw.indent')] },
  { name: 'core.editor/outdent-block', title: t('cmd.editor.outdent-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['shift tab', t('menu.kw.outdent')] },
  { name: 'core.editor/move-block-up', title: t('cmd.editor.move-block-up'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor') },
  { name: 'core.editor/move-block-down', title: t('cmd.editor.move-block-down'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor') },
  { name: 'core.editor/toggle-collapse', title: t('cmd.editor.toggle-collapse'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['fold', 'collapse'] },
  // 点导轨段走这条（点线 ≠ 点三角——线折**直接子块**，三角折**自己**）
  { name: 'core.editor/toggle-children-collapse', title: t('cmd.editor.toggle-children-collapse'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' } }, keywords: ['fold', 'collapse', 'children'] },
  { name: 'core.editor/duplicate-block', title: t('cmd.editor.duplicate-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['duplicate', 'clone'], actsOn: 'block' },
  /**
   * **删除是一件事，一条命令**：页／标签／日记／字段定义／内容块都走它。
   * 差别只在机制（摘行还是库级软删＋换落点），用户在菜单上看到的是一行「删除」；
   * 确认按**这次删的连带代价**算（没代价不问）。
   */
  { name: 'core.block/delete', title: t('cmd.block.delete'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, keywords: ['delete', 'remove', 'page', 'tag', 'journal', 'day', 'trash', t('menu.kw.delete')], actsOn: 'block' },
  { name: 'core.editor/insert-block', title: t('cmd.editor.insert-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { type: { type: 'string', enum: ['paragraph', 'divider', 'quote', 'code', 'todo'] }, text: { type: 'string' }, lang: { type: 'string' }, variant: { type: 'string' }, ask: { type: 'boolean' }, reuseBlank: { type: 'boolean' } }, keywords: ['insert', 'new block'] },
  // 空行按「这一行已经是空块」复用，是斜杠入口的口径；显式「在上下新建块」传 reuseBlank:false，
  // 否则引述里的空首行按一下菜单只会把光标放回原处（用户读到的是按钮坏了）
  { name: 'core.editor/insert-block-before', title: t('cmd.editor.insert-block-before'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { reuseBlank: { type: 'boolean' } }, keywords: ['insert', 'above', 'before', 'new block'] },
  // 「新建子块」＝出生在目标块的首个子位（与块尾 Enter 的 child 支同形）；
  // 自动化的「新建子块」触发器只认出生 ⇒ 这是规则能接住第一个子块的唯一编辑入口
  { name: 'core.editor/insert-child', title: t('cmd.editor.insert-child'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['insert', 'child', 'sub', 'new block'] },
  // ⌥↵：在父块的下一兄弟位建空块——从孙块直接给父块添同级项，新块在目标层出生，
  // 自动化按父块圈范围时规则才会开火；走「先建子块再反缩进」会先以错误的层出生并写入。
  { name: 'core.editor/insert-parent-sibling', title: t('cmd.editor.insert-parent-sibling'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['insert', 'parent', 'sibling', 'new block'] },
  { name: 'core.editor/clear-block', title: t('cmd.editor.clear-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor') },
  // 打归属的收集路径是选择器（`pick-tag`）；裸命令只会插一条固定名字的标签 ⇒ 不进面板
  { name: 'core.editor/insert-tag', title: t('cmd.editor.insert-tag'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { tag: { type: 'string' } }, keywords: ['tag', t('menu.kw.tag')], hidden: true },
  { name: 'core.editor/pick-tag', title: t('cmd.editor.pick-tag'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.inline'), keywords: ['tag', 'autocomplete', t('menu.kw.tag')] },
  // 写备注：选一段（或块选区选几块）⇒ 一条备注块锚住它（同一笔事务）；划选气泡与块选区菜单各有入口
  { name: 'core.notes/create', title: t('cmd.notes.create'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' } }, keywords: ['note', 'annotate', 'comment'] },
  // 删除备注：右键标记的菜单项；软删可撤销，无确认（与块删除同口径）
  { name: 'core.notes/delete', title: t('cmd.notes.delete'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { noteId: { type: 'string' } }, hidden: true },
  { name: 'core.editor/copy-block-ref', title: t('cmd.editor.copy-block-ref'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, keywords: ['ref', 'copy', 'embed'], actsOn: 'block' },
  { name: 'core.editor/copy-block-url', title: t('cmd.editor.copy-block-url'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, keywords: ['ref', 'copy', 'link'], actsOn: 'block' },
  { name: 'core.editor/copy-block', title: t('cmd.editor.copy-block'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, hidden: true, keywords: ['copy', 'ref'], actsOn: 'block' },
  { name: 'core.editor/copy-block-text', title: t('cmd.editor.copy-block-text'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, hidden: true, keywords: ['copy', 'text'], actsOn: 'block' },
  // 导出是**单向投影**：不带目标导出当前页，带目标（复制子菜单）导出目标块的大纲；不进撤销、不改库。
  { name: 'core.export/markdown-outline', title: t('cmd.export.markdown-outline'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.export'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, keywords: ['markdown', 'export', 'outline', 'copy'], actsOn: 'block' },
  { name: 'core.export/markdown-document', title: t('cmd.export.markdown-document'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.export'), keywords: ['markdown', 'export', 'document', 'publish', 'copy'] },
  /**
   * **复制一块（含子树）为图片**：导出是**单向投影**（不改库、不进撤销），
   * 目的地是系统剪贴板（与上面两条 Markdown 导出同语义）。不带目标＝当前页。
   */
  { name: 'core.export/image', title: t('cmd.export.image'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.export'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, keywords: ['image', 'png', 'export', 'copy', 'picture', 'screenshot'], actsOn: 'block' },
  { name: 'core.editor/copy-ref-anchor', title: t('cmd.editor.copy-ref-anchor'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), hidden: true, keywords: ['ref', 'anchor', t('menu.kw.ref')] },
  { name: 'core.editor/cut-blocks', title: t('cmd.editor.cut-blocks'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetIds: { type: 'array' } }, hidden: true, keywords: ['cut', 'move'] },
  { name: 'core.editor/paste-into-selection', title: t('cmd.editor.paste-into-selection'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), hidden: true, keywords: ['paste'] },
  { name: 'core.editor/paste-markdown', title: t('cmd.editor.paste-markdown'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['markdown', 'paste', t('menu.kw.richtext')] },
  { name: 'core.editor/paste-plain', title: t('cmd.editor.paste-plain'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), keywords: ['paste', 'plain', 'text'] },
  /* ---- 机器接口：声明由 core/api/contract.ts 的契约投影生成 ---- */
  ...API_COMMAND_DECLS,
  { name: 'core.selection/clear', title: t('cmd.selection.clear'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/select-all-blocks', title: t('cmd.selection.select-all-blocks'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/select-block', title: t('cmd.selection.select-block'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/focus-first', title: t('cmd.selection.focus-first'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/extend-up', title: t('cmd.selection.extend-up'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/extend-down', title: t('cmd.selection.extend-down'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.selection/move-up', title: t('cmd.selection.move-up'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { dir: { type: 'number' } }, hidden: true },
  { name: 'core.selection/move-down', title: t('cmd.selection.move-down'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { dir: { type: 'number' } }, hidden: true },
  { name: 'core.ref/open-selected', title: t('cmd.ref.open-selected'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { newTab: { type: 'boolean' } }, hidden: true },
  { name: 'core.mirror/edit-title', title: t('cmd.mirror.edit-title'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.mirror/open-target', title: t('cmd.mirror.open-target'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { place: { type: 'string' } }, hidden: true },
  { name: 'core.mirror/enter-edge', title: t('cmd.mirror.enter-edge'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { edge: { type: 'string' } }, hidden: true },

  /* ---- 行内原子 ---- */
  { name: 'core.editor/insert-page-ref', title: t('cmd.editor.insert-page-ref'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { pageId: { type: 'string' }, anchor: { type: 'string', description: 'display name for this occurrence (explicit user naming; omitted = follow the target name)' } }, keywords: ['ref', 'link', t('menu.kw.ref'), 'chip'] },
  // 日期引用：不带 `date` ⇒ 开日历选择器；目标＝那天的 journal 块（物化只发生在日记命令那一处）
  { name: 'core.editor/insert-date-ref', title: t('cmd.editor.insert-date-ref'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { date: { type: 'string' } }, keywords: ['date', 'day', 'journal', t('menu.kw.date')] },
  /**
   * **在光标处插入一段文本**（自动化文本动作的步骤名）。
   *
   * `hidden`：命令面板不列它——用户面的动作是「一条手动自动化」，不是这条裸命令；
   * 它作为步骤声明存在，runner 用 `tx` 原语执行，界面的模板格走自动化的步骤编辑器。
   * 文本是单行纯文本；`{{…}}` 模板由 `automation/text-template.ts` 渲染。
   */
  { name: 'core.editor/insert-text', title: t('cmd.editor.insert-text'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { required: ['text'], text: { type: 'string', description: 'text template; newlines insert blocks' } }, keywords: ['text', 'template', 'insert', 'action'], hidden: true, automation: true },
  // `preset` 只是验收/演示用的旁路（`ready` / `missing`）；不传 ⇒ 选一张真图入库
  { name: 'core.editor/insert-image', title: t('cmd.editor.insert-image'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { preset: { type: 'string', enum: ['ready', 'missing'] } }, keywords: ['image', 'asset', t('menu.kw.image')] },
  /**
   * **插入媒体/文件块**（统一入口）：本地视频/音频/图片/书/文件与在线视频都落成
   * 同一个 `core/asset` 骨架；来源先选再建块（URL、文件复制入库、显式引用本机文件）。
   */
  { name: 'core.editor/insert-media', title: t('cmd.editor.insert-media'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string', ref: 'block' }, url: { type: 'string' }, pick: { type: 'string', enum: ['owned', 'external'] } }, keywords: ['media', 'video', 'audio', 'image', 'file', 'book', 'bilibili', 'youtube', 'document', 'asset', 'reference', 'external', t('menu.kw.video'), t('menu.kw.file'), t('menu.kw.image')] },
  /**
   * **并入资产库**：external→owned，把引用的一份本机文件流式复制进库并换来源（一笔撤销）。
   * 与卡上的同名按钮同一动作；块菜单按来源轴在场（`blockAssetExternal`）。
   */
  { name: 'core.editor/asset-into-library', title: t('cmd.editor.assetIntoLibrary'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['asset', 'library', 'copy', 'into', 'external'], actsOn: 'block' },
  /**
   * **改为引用本机文件**：owned→external，把库内字节拷到用户选的位置并改引用（一笔撤销）。
   * 与卡上的同名动作同一条路；块菜单按来源轴在场（`blockAssetOwned`）。
   */
  { name: 'core.editor/asset-reference-locally', title: t('cmd.editor.assetReferenceLocally'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['asset', 'reference', 'local', 'file', 'external'], actsOn: 'block' },
  /** 行内数学式：人走的入口先开表单，提交才插；机器接口带 tex 时直接插 */
  { name: 'core.editor/insert-math', title: t('cmd.editor.insert-math'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { blockId: { type: 'string', ref: 'block' }, offset: { type: 'number' }, tex: { type: 'string' } }, keywords: ['math', 'latex', 'tex', 'equation', t('menu.kw.math')] },
  { name: 'core.card/panel', title: t('cmd.card.panel'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string' }, ask: { type: 'boolean' } }, keywords: ['flashcard', 'card', t('menu.kw.card')] },
  { name: 'core.card/pick-cloze', title: t('ui.card.pickMore'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string' }, cloze: { type: 'string' } }, hidden: true },
  { name: 'core.card/merge-clozes', title: t('cmd.card.merge'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), keywords: ['cloze', 'merge', t('menu.kw.card')], hidden: true },
  { name: 'core.card/masks', title: t('cmd.card.masks'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string' } }, keywords: ['occlusion', 'mask', 'image', t('menu.kw.card')], hidden: true },
  { name: 'core.card/open', title: t('cmd.card.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'block' }, order: { type: 'boolean' }, place: { type: 'string' } }, keywords: ['review', 'flashcard', 'anki', t('menu.kw.card')], tile: { icon: 'lucide:square-stack' } },
  { name: 'core.card/manage', title: t('cmd.card.manage'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['flashcard', 'deck', t('menu.kw.card')] },
  { name: 'core.card/make', title: t('cmd.card.make'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['card', 'flashcard', t('menu.kw.card')] },
  { name: 'core.card/unmake', title: t('cmd.card.unmake'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), args: { blockId: { type: 'string', ref: 'block' } } },
  { name: 'core.card/cloze', title: t('cmd.card.cloze'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), keywords: ['cloze', 'blank'], actsOn: 'selection' },
  { name: 'core.card/cycle', title: t('cmd.card.cycle'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.card'), args: { atomId: { type: 'string' } }, hidden: true },
  { name: 'core.editor/selection-to-math', title: t('cmd.editor.selection-to-math'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), keywords: ['math', 'latex', 'tex', 'convert'] },
  { name: 'core.editor/open-math', title: t('ui.math.editTitle'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.inline'), args: { blockId: { type: 'string', ref: 'block' } }, hidden: true, actsOn: 'block' },
  /** 数学块：空行原地变身，有内容在下面新建；同样建出来就打开源编辑器 */
  { name: 'core.link/to-media', title: t('cmd.link.to-media'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, blockId: { type: 'string', ref: 'block' } }, keywords: ['video', 'media', 'bilibili', 'youtube', t('menu.kw.video')], hidden: true, actsOn: 'block' },
  { name: 'core.editor/insert-math-block', title: t('cmd.editor.insert-math-block'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string', ref: 'block' }, tex: { type: 'string' } }, keywords: ['math', 'latex', 'tex', 'equation', 'block', t('menu.kw.math')] },
  // 外链：`url` 必填（协议白名单在 `core/link.ts`）、`text` 是这个链接显示的字（省略 ⇒ 显示地址）
  { name: 'core.editor/insert-link', title: t('cmd.editor.insert-link'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { url: { type: 'string' }, text: { type: 'string' } }, keywords: ['link', 'url', t('menu.kw.link')] },
  // 打开一枚外链：点与 ⌥ 浮层的「打开」共用这一条（`atomId` ⇒ 去正文里读它此刻的 url）
  { name: 'core.link/open', title: t('cmd.link.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['link', 'open', t('menu.kw.link')], hidden: true },
  /**
   * 取一枚外链网页的标题并写成显示文字（显式动作，入口只有 ⌥ 详情浮层）。
   * 联网异步、后续写入由 `core.editor/set-link` 自己记撤销 ⇒ 不做同步撤销命令、不进自动化步骤。
   */
  { name: 'core.link/fetch-title', title: t('cmd.link.fetch-title'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['link', 'title', 'fetch'], hidden: true },
  { name: 'core.editor/remove-atom', title: t('cmd.editor.remove-atom'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['remove atom'], hidden: true },
  { name: 'core.editor/repair-ref', title: t('cmd.editor.repair-ref'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['repair', 'dangling', t('menu.kw.ref')], hidden: true },
  /**
   * 锚文本（这一处引用显示什么）：写空串 ＝ 删掉这个键 ⇒ 回到「跟随目标现算」。
   * 入口只有 ⌥ 浮层那一个输入框，所以不进命令面板（与 `remove-atom` 同一条口径）。
   */
  { name: 'core.editor/set-anchor', title: t('cmd.editor.set-anchor'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, text: { type: 'string' } }, keywords: ['anchor', 'alias', t('menu.kw.ref')], hidden: true },
  { name: 'core.editor/set-link', title: t('cmd.editor.set-link'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, text: { type: 'string' }, url: { type: 'string' } }, keywords: ['link', 'url', 'edit', t('menu.kw.link')], hidden: true },
  /**
   * 数学式的 TeX 源：入口只有点击原子/数学块打开的浮层，所以与 `set-anchor` 同为
   * 隐藏命令——命令化是为了让撤销与落盘走同一条路，不是为了送第二个入口。
   */
  { name: 'core.block/set-math-body', title: t('ui.math.editTitle'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { blockId: { type: 'string', ref: 'block' }, tex: { type: 'string' } }, hidden: true, actsOn: 'block' },
  { name: 'core.editor/set-math', title: t('cmd.editor.set-math'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, tex: { type: 'string' } }, keywords: ['math', 'latex', 'tex', 'equation'], hidden: true },
  { name: 'core.editor/atom-to-text', title: t('cmd.editor.atom-to-text'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['unlink', 'text', t('menu.kw.ref')], hidden: true },
  { name: 'core.editor/atom-to-text-alias', title: t('cmd.editor.atom-to-text-alias'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['unlink', 'text', 'alias', 'marker', t('menu.kw.ref')], hidden: true },
  /** `#` 提及 → 普通引用：摘掉种类记号，显示名从此可以就地改（目标与正文边不变） */
  { name: 'core.editor/mention-to-ref', title: t('cmd.editor.mention-to-ref'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['mention', 'tag', 'reference', t('menu.kw.ref')], hidden: true },
  { name: 'core.editor/copy-atom-ref', title: t('cmd.editor.copy-atom-ref'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' } }, keywords: ['copy', 'ref', 'alias', t('menu.kw.ref')], hidden: true },
  { name: 'core.editor/apply-ref-children', title: t('cmd.editor.apply-ref-children'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, mode: { type: 'string', enum: ['text', 'ref'] } }, keywords: ['ref', 'children', 'copy'], hidden: true },
  { name: 'core.editor/swap-ref-host', title: t('cmd.editor.swap-ref-host'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { atomId: { type: 'string' }, mode: { type: 'string', enum: ['row', 'subtree'] } }, keywords: ['ref', 'swap', 'move'], hidden: true },

  /* ---- 行内格式（run 上的属性） ---- */
  { name: 'core.anno/toggle-bold', title: t('cmd.anno.toggle-bold'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['bold', 'strong', 'b'] },
  { name: 'core.anno/toggle-italic', title: t('cmd.anno.toggle-italic'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['italic', 'em', 'i'] },
  { name: 'core.anno/toggle-underline', title: t('cmd.anno.toggle-underline'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['underline', 'u'] },
  { name: 'core.anno/toggle-strike', title: t('cmd.anno.toggle-strike'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['strike', 'strikethrough', 's'] },
  // ⌘E 键位保留；高亮退役成背景色轴的黄槽，命令名只是稳定 id
  { name: 'core.anno/toggle-highlight', title: t('cmd.anno.toggle-highlight'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['highlight', 'mark', t('menu.kw.background')] },
  { name: 'core.anno/toggle-code', title: t('cmd.anno.toggle-code'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['code', 'mono'] },
  // 色板的两个轴：带参且没有收集路径 ⇒ 不进命令面板，气泡直接按槽名 invoke
  { name: 'core.anno/set-ink', title: t('cmd.anno.set-ink'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), args: { slot: { type: 'string' } }, keywords: ['color', 'ink', 'font'], hidden: true },
  { name: 'core.anno/set-bg', title: t('cmd.anno.set-bg'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), args: { slot: { type: 'string' } }, keywords: ['background', 'highlight', t('menu.kw.background')], hidden: true },
  { name: 'core.anno/clear-marks', title: t('cmd.anno.clear-marks'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.format'), keywords: ['clear', 'plain'], actsOn: 'selection' },
  /**
   * 值轴入口：只切「气泡展开哪一轴」这一个 UI 状态，不写库 ⇒ `read`、不进面板。
   * 与 `showRefPicker` 同一条分工：命令报「要选值了」，浮层归装配层。
   */
  { name: 'core.anno/pick-ink', title: t('cmd.anno.pick-ink'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.format'), hidden: true },
  { name: 'core.anno/pick-bg', title: t('cmd.anno.pick-bg'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.format'), hidden: true },

  /* ---- 标签层级（属于 / 包含：一条边，两个读法） ----
     ⚠️ 下面到「露面」为止有一批 `hidden` 的**机器面命令**：参数（块 id／栏 id／值）
     由抽屉、选择器与机器接口给，面板裸按只会「未处理」——不放假条目 ⇒ 不进面板。
     `hidden` 只管面板可见性，HTTP/MCP/CLI 照常可调。
     `automation: true` ＝ 可以作为自动化步骤引用；args 里的 `required`／`ref`
     是步骤编辑器画表单的唯一来源（契约见 ports.ts 的 CommandDecl）。 */
  { name: 'core.tags/add', title: t('cmd.tags.add'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId'], blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'tag', description: 'tag id (preferred — ids do not drift)' }, name: { type: 'string', ref: 'tag', description: 'tag name; resolved or created (steps should store tagId instead)' } }, keywords: ['tag', t('menu.kw.tag')], hidden: true, automation: true },
  { name: 'core.tags/add-many', title: t('cmd.tags.add'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['targetIds'], targetIds: { type: 'array' }, tagId: { type: 'string', ref: 'tag' }, name: { type: 'string', ref: 'tag' } }, hidden: true, keywords: ['tag', 'batch', t('menu.kw.tag')] },
  /**
   * 复制一枚**标签引用**（不是标签块整块）：`values` 只在显式「复制标签和值」时带上。
   * 两条都由块标签自己的右键菜单发，面板不放假条目。
   */
  { name: 'core.tags/copy', title: t('cmd.tags.copy'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'tagId'], blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'tag' } }, hidden: true, actsOn: 'block', keywords: ['tag', 'copy'] },
  { name: 'core.tags/copy-with-values', title: t('cmd.tags.copyWithValues'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'tagId'], blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'tag' } }, hidden: true, actsOn: 'block', keywords: ['tag', 'copy', 'values'] },
  /**
   * 把剪贴板（或拖拽落点给的那份）标签引用挂到目标块。一批＝一步撤销；
   * 目标已有值不覆盖。载荷由调用方给时跳过异步读剪贴板。
   */
  { name: 'core.tags/paste', title: t('cmd.tags.paste'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['targetIds'], targetIds: { type: 'array' } }, hidden: true, keywords: ['tag', 'paste'] },
  { name: 'core.tag/create', title: t('cmd.tag.create'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['name'], name: { type: 'string', ref: 'tag', description: 'tag name; reuse the address when it already exists' } }, keywords: ['tag', t('menu.kw.tag')], hidden: true },
  { name: 'core.tags/remove', title: t('cmd.tags.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'tagId'], blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'tag' } }, keywords: ['tag', t('menu.kw.tag'), 'remove'], hidden: true, automation: true },
  { name: 'core.tags/remove-with-fields', title: t('cmd.tags.removeWithFields'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'tagId'], blockId: { type: 'string', ref: 'block' }, tagId: { type: 'string', ref: 'tag' } }, keywords: ['tag', t('menu.kw.tag'), 'remove', 'clear'], hidden: true },
  { name: 'core.tags/remove-many', title: t('cmd.tags.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['targetIds', 'tagId'], targetIds: { type: 'array' }, tagId: { type: 'string', ref: 'tag' } }, hidden: true, keywords: ['tag', 'batch', 'remove'] },
  /**
   * 重排一个块的归属序（`_tags` 数组序）。只许换序不许增删（集合必须一致）——
   * 顺序喂着块标的借形/借色取「第一个」，是用户可编辑的真实数据，不是打标先打的偶然。
   */
  { name: 'core.tags/reorder', title: t('cmd.tags.reorder'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'tagIds'], blockId: { type: 'string' }, tagIds: { type: 'array' } }, keywords: ['tag', 'reorder', 'order'], hidden: true },
  { name: 'core.belongs-to/add', title: t('cmd.belongs.add'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['childId', 'parentId'], childId: { type: 'string' }, parentId: { type: 'string' } }, hidden: true },
  { name: 'core.belongs-to/add-by-name', title: t('cmd.belongs.add'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['childId', 'name'], childId: { type: 'string' }, name: { type: 'string', description: 'parent name; resolved or created (inheriting the child faces)' } }, hidden: true },
  { name: 'core.belongs-to/remove', title: t('cmd.belongs.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['childId', 'parentId'], childId: { type: 'string' }, parentId: { type: 'string' } }, hidden: true },
  { name: 'core.belongs-to/prune', title: t('cmd.belongs.prune'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['childId'], childId: { type: 'string' } }, hidden: true },

  /* ---- 属性（属性是块第一公民；值在块上 props[propId]） ----
     set/clear 两条是自动化步骤的成员（`automation: true`）；`value` 的编辑器
     按 `propId` 现解 kind 再定画法，所以它不带 `ref`（契约见 ports.ts）。 */
  { name: 'core.props/set-value', title: t('cmd.props.set-value'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['propId'], blockId: { type: 'string', ref: 'block' }, propId: { type: 'string', ref: 'prop' }, value: {} }, hidden: true, automation: true },
  { name: 'core.props/clear-value', title: t('cmd.props.clear-value'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['propId'], blockId: { type: 'string', ref: 'block' }, propId: { type: 'string', ref: 'prop' } }, hidden: true, automation: true },
  { name: 'core.props/set-value-many', title: t('cmd.props.set-value'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['targetIds', 'propId'], targetIds: { type: 'array' }, propId: { type: 'string', ref: 'prop' }, value: {} }, hidden: true, keywords: ['property', 'batch', 'set'] },
  { name: 'core.props/clear-value-many', title: t('cmd.props.clear-value'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['targetIds', 'propId'], targetIds: { type: 'array' }, propId: { type: 'string', ref: 'prop' }, drop: { type: 'boolean' } }, hidden: true, keywords: ['property', 'batch', 'clear'] },
  { name: 'core.props/cycle', title: t('cmd.props.cycle'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['propId'], blockId: { type: 'string', ref: 'block' }, propId: { type: 'string', ref: 'prop' } }, keywords: ['cycle', 'option', 'value'], hidden: true, automation: true },
  { name: 'core.props/create-def', title: t('cmd.props.create-def'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['label'], blockId: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string' }, target: { type: 'string', description: 'own = this block\u2019s own value slot; declared = declared to members' }, mode: { type: 'string', enum: ['reuse', 'new'], description: 'reuse an existing same-name definition, or create a second one' }, format: { type: 'string', description: 'format within the kind\u2019s allowed set (e.g. text + url); ignored when the kind has no format axis' }, ownerTagId: { type: 'string', ref: 'tag', description: 'create the definition exclusive to this tag; omitted = global' } }, hidden: true },
  { name: 'core.props/rename-def', title: t('cmd.props.rename-def'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['defId', 'label'], defId: { type: 'string' }, label: { type: 'string' } }, keywords: ['property', 'rename'], hidden: true },
  { name: 'core.props/promote-def', title: t('cmd.props.promote-def'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['defId'], defId: { type: 'string', ref: 'prop' } }, keywords: ['property', 'promote', 'global', 'exclusive'], hidden: true },
  { name: 'core.props/demote-def', title: t('cmd.props.demote-def'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['defId', 'ownerTagId'], defId: { type: 'string', ref: 'prop' }, ownerTagId: { type: 'string', ref: 'tag' } }, keywords: ['property', 'demote', 'exclusive', 'tag', 'scope'], hidden: true },
  { name: 'core.props/copy-def', title: t('cmd.props.copy-def'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['defId', 'ownerTagId'], defId: { type: 'string', ref: 'prop' }, ownerTagId: { type: 'string', ref: 'tag' } }, keywords: ['property', 'copy', 'exclusive', 'tag'], hidden: true },
  { name: 'core.props/add-field', title: t('cmd.props.add-field'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, propId: { type: 'string' }, target: { type: 'string', description: 'own = this block\u2019s own value slot; declared = declared to members' } }, hidden: true },
  /* ---- 选项（select）：选项是定义块 `_choices` 里的记录，值存记录 id ---- */
  { name: 'core.props/add-choice', title: t('cmd.props.add-choice'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, label: { type: 'string' } }, keywords: ['choice', 'option', 'select'], hidden: true },
  { name: 'core.props/create-choice-and-set', title: t('cmd.props.createChoiceAndSet'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'propId', 'label'], blockId: { type: 'string', ref: 'block' }, propId: { type: 'string' }, label: { type: 'string', ref: 'tag' } }, keywords: ['choice', 'option', 'select'], hidden: true },
  { name: 'core.props/set-choice-label', title: t('cmd.props.set-choice-label'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { choiceId: { type: 'string' }, label: { type: 'string' } }, keywords: ['choice', 'option', 'rename'], hidden: true },
  { name: 'core.props/move-choice', title: t('cmd.props.move-choice'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, choiceId: { type: 'string' }, beforeId: { type: 'string' } }, keywords: ['choice', 'option', 'reorder', 'move'], hidden: true },
  { name: 'core.props/set-choice-icon', title: t('cmd.props.set-choice-icon'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { choiceId: { type: 'string' }, icon: { type: 'string' } }, keywords: ['choice', 'option', 'icon'], hidden: true },
  { name: 'core.props/set-choice-color', title: t('cmd.props.set-choice-color'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { choiceId: { type: 'string' }, color: { type: 'string' } }, keywords: ['choice', 'option', 'color'], hidden: true },
  { name: 'core.props/set-choice-cardinality', title: t('cmd.props.set-choice-cardinality'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, cardinality: { type: 'string' } }, keywords: ['choice', 'option', 'multi', 'cardinality'], hidden: true },
  { name: 'core.props/set-format', title: t('cmd.props.set-format'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, format: { type: 'string' } }, keywords: ['property', 'format', 'url', 'email', 'phone'], hidden: true },
  { name: 'core.props/set-rollup', title: t('cmd.props.set-rollup'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, rollup: {} }, keywords: ['property', 'rollup', 'aggregate', 'progress', 'count', 'ratio'], hidden: true },
  { name: 'core.props/set-target', title: t('cmd.props.set-target'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, target: {} }, keywords: ['property', 'target', 'progress', 'goal'], hidden: true },
  { name: 'core.props/set-formula', title: t('cmd.props.set-formula'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, formula: {} }, keywords: ['property', 'formula', 'calculate', 'duration', 'diff'], hidden: true },
  { name: 'core.props/set-target-prop', title: t('cmd.props.set-target-prop'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, targetPropId: { type: 'string' } }, keywords: ['property', 'target', 'progress', 'goal', 'reference'], hidden: true },
  { name: 'core.props/set-unit', title: t('cmd.props.set-unit'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, unit: { type: 'string' } }, keywords: ['property', 'unit', 'measure'], hidden: true },
  { name: 'core.props/set-kind', title: t('cmd.props.set-kind'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, kind: { type: 'string' } }, keywords: ['property', 'type', 'kind', 'text', 'number', 'select'], hidden: true },
  /* ---- ref 定义的两个可选槽（候选域 / 默认看法） ---- */
  { name: 'core.props/set-ref-domain', title: t('cmd.props.set-ref-domain'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, domain: {} }, keywords: ['ref', 'property', 'candidate', 'domain', 'filter'], hidden: true },
  { name: 'core.props/set-ref-view', title: t('cmd.props.set-ref-view'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, view: { type: 'string' } }, keywords: ['ref', 'property', 'view', 'inline'], hidden: true },
  { name: 'core.props/create-ref-target', title: t('cmd.props.create-ref-target'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, propId: { type: 'string' }, name: { type: 'string' } }, keywords: ['ref', 'property', 'new', 'page', 'create'], hidden: true },
  { name: 'core.props/set-ui-position', title: t('cmd.props.set-ui-position'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { defId: { type: 'string' }, position: { type: 'string' } }, keywords: ['property', 'gutter', 'position'], hidden: true },
  { name: 'core.props/set-representative', title: t('cmd.props.set-representative'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { tagId: { type: 'string' }, propId: { type: 'string' } }, keywords: ['property', 'representative', 'mention'], hidden: true },
  { name: 'core.props/set-child-props', title: t('cmd.props.set-child-props'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, propId: { type: 'string' }, on: { type: 'boolean' } }, hidden: true },
  { name: 'core.props/set-ref-display-follow', title: t('cmd.props.set-ref-display-follow'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, mode: { type: 'string' } }, hidden: true },
  { name: 'core.props/set-ref-display-inherit', title: t('cmd.props.set-ref-display-inherit'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, on: { type: 'boolean' } }, hidden: true },
  { name: 'core.props/child-props-menu', title: t('menu.label.childProps'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' } }, hidden: true },
  { name: 'core.props/delete-choice', title: t('cmd.props.delete-choice'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { choiceId: { type: 'string' } }, keywords: ['choice', 'option', 'delete'], hidden: true },
  { name: 'core.props/restore-choice', title: t('cmd.props.restore-choice'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { choiceId: { type: 'string' } }, keywords: ['choice', 'option', 'restore', 'undo'], hidden: true },
  { name: 'core.props/purge-choice', title: t('cmd.props.purge-choice'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['choiceId'], choiceId: { type: 'string' } }, keywords: ['choice', 'option', 'purge', 'delete'], hidden: true },
  /* ---- 块底的挂载区（tab 是一格数据，不是块）；自成一档类别，标题不再靠前缀说明自己 ---- */
  { name: 'core.mount/add-local', title: t('cmd.mount.add-local'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, label: { type: 'string' }, spec: {}, view: { type: 'string' }, views: {}, id: { type: 'string' } }, keywords: ['mount', t('menu.cat.mount'), 'query', 'tab', 'panel', 'local'], hidden: true },
  { name: 'core.mount/remove', title: t('cmd.mount.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, tabId: { type: 'string' } }, keywords: ['mount', t('menu.cat.mount'), 'query', 'tab', 'remove'], hidden: true },
  { name: 'core.mount/rename', title: t('cmd.mount.rename'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, tabId: { type: 'string' }, label: { type: 'string' } }, keywords: ['mount', t('menu.cat.mount'), 'tab', 'rename'], hidden: true },
  { name: 'core.mount/move', title: t('cmd.mount.move'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, tabId: { type: 'string' }, targetId: { type: 'string' }, place: { type: 'string' } }, keywords: ['mount', t('menu.cat.mount'), 'tab', 'order', 'move', 'drag'], hidden: true },
  { name: 'core.mount/set-view', title: t('cmd.mount.set-view'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, tabId: { type: 'string' }, view: { type: 'string' } }, keywords: ['mount', t('menu.cat.mount'), 'tab', 'view'], hidden: true },
  { name: 'core.mount/set-derived-lens', title: t('cmd.mount.set-derived-lens'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.mount'), args: { host: {}, source: { type: 'string' }, filter: {}, sort: {}, calendar: {}, displayProps: {}, cards: {} }, keywords: ['mount', t('menu.cat.mount'), 'tab', 'filter', 'sort', 'calendar', 'display', 'cards'], hidden: true },
  { name: 'core.props/undeclare', title: t('cmd.props.undeclare'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'propId'], blockId: { type: 'string' }, propId: { type: 'string' } }, hidden: true },
  { name: 'core.props/undeclare-with-values', title: t('cmd.props.undeclareWithValues'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'propId'], blockId: { type: 'string' }, propId: { type: 'string' } }, keywords: ['property', 'undeclare', 'clear', 'member'], hidden: true },
  { name: 'core.props/move-declared', title: t('cmd.props.move-declared'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'propId'], blockId: { type: 'string' }, propId: { type: 'string' }, beforeId: { type: 'string' } }, keywords: ['property', 'order', 'move'], hidden: true },
  { name: 'core.props/set-declared-hidden', title: t('cmd.props.set-declared-hidden'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'propId', 'hidden'], blockId: { type: 'string' }, propId: { type: 'string' }, hidden: { type: 'boolean' } }, keywords: ['property', 'show', 'hide'], hidden: true },

  /* ---- 历史 ---- */
  { name: 'core.history/undo', title: t('cmd.history.undo'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.history') },
  { name: 'core.history/redo', title: t('cmd.history.redo'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.history') },
  // 导航历史（中心槽走到哪）；与上面的撤销栈是两件事
  { name: 'core.history/back', title: t('cmd.history.back'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.history'), keywords: ['back', 'history', 'navigate'], tile: { icon: 'lucide:chevron-left' } },
  { name: 'core.history/forward', title: t('cmd.history.forward'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.history'), keywords: ['forward', 'history', 'navigate'], tile: { icon: 'lucide:chevron-right' } },

  /* ---- tab（一个 tab 一份保存的视图） ---- */
  { name: 'core.tab/new', title: t('cmd.tab.new'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'new'] },
  { name: 'core.tab/close', title: t('cmd.tab.close'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'close'] },
  { name: 'core.tab/next', title: t('cmd.tab.next'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'next'] },
  { name: 'core.tab/prev', title: t('cmd.tab.prev'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'prev'] },
  { name: 'core.tab/close-others', title: t('cmd.tab.close-others'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' } }, keywords: ['tab', 'close', 'pin'] },
  { name: 'core.tab/close-all', title: t('cmd.tab.close-all'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'close', 'pin'] },
  { name: 'core.tab/close-left', title: t('cmd.tab.close-left'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' } }, keywords: ['tab', 'close', 'pin'] },
  { name: 'core.tab/close-right', title: t('cmd.tab.close-right'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' } }, keywords: ['tab', 'close', 'pin'] },
  { name: 'core.split/right', title: t('cmd.split.right'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['split', 'pane', 'right', 'side'], tile: { icon: 'lucide:columns-2' } },
  { name: 'core.split/down', title: t('cmd.split.down'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['split', 'pane', 'down', 'bottom'], tile: { icon: 'lucide:rows-2' } },
  { name: 'core.split/close', title: t('cmd.split.close'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['split', 'pane', 'close'] },
  { name: 'core.split/only', title: t('cmd.split.only'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['split', 'pane', 'only', 'maximize'] },
  { name: 'core.split/focus-next', title: t('cmd.split.focus-next'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['split', 'pane', 'focus', 'next'] },
  { name: 'core.split/place', title: t('cmd.split.place'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' }, side: { type: 'string' } }, keywords: ['split', 'pane'], hidden: true },
  { name: 'core.tab/reopen-closed', title: t('cmd.tab.reopen-closed'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { key: { type: 'string' } }, keywords: ['tab', 'reopen', 'closed', 'restore', 'history'], tile: { icon: 'lucide:rotate-ccw' } },
  { name: 'core.tab/recently-closed', title: t('cmd.tab.recently-closed'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { anchor: { type: 'object' } }, keywords: ['tab', 'recent', 'closed', 'history'], tile: { icon: 'lucide:history' } },
  { name: 'core.tab/toggle-vertical', title: t('cmd.tab.toggle-vertical'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'vertical', 'side', 'layout'], tile: { icon: 'lucide:panel-left' } },
  { name: 'core.tab/toggle-rail', title: t('cmd.tab.toggle-rail'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['tab', 'vertical', 'collapse', 'expand'] },
  { name: 'core.tab/toggle-pin', title: t('cmd.tab.toggle-pin'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' } }, keywords: ['tab', 'pin'] },
  { name: 'core.tab/rename', title: t('cmd.tab.rename'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { tabId: { type: 'string' }, title: { type: 'string' } }, keywords: ['tab', 'rename'], hidden: true },
  // 阅读面：书 tab 的第二个面（不是第四种 tab）。打开按块 id，回大纲也算一条命令（Esc 绑它）
  { name: 'core.reader/open', title: t('cmd.reader.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['read', 'book', 'pdf', 'epub'] },
  { name: 'core.reader/close', title: t('cmd.reader.close'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['read', 'outline', 'book'] },
  // 视频播放层：原地贴住封面卡（不换中心面）；关闭命令供 Esc 与按钮共用
  { name: 'core.player/open', title: t('cmd.player.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string', ref: 'block' }, at: { type: 'number' } }, keywords: ['play', 'video', 'media'], actsOn: 'block' },
  { name: 'core.player/close', title: t('cmd.player.close'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['play', 'outline', 'video'], hidden: true },
  { name: 'core.reader/dock-book', title: t('cmd.reader.dockBook'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'side', 'right', 'notes', 'book'] },
  // 框选是阅读面内的临时状态：Esc 先退它（隐藏命令，键位与处理器共用）
  { name: 'core.reader/cancel-region', title: t('cmd.reader.cancelRegion'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['reader', 'region', 'cancel'], hidden: true },
  // 系统面：在当前页签导航到一张派生面/工具面（面是位置，与打开页/链接同一条时间线）
  { name: 'core.surface/open', title: t('cmd.surface.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { kind: { type: 'string', enum: ['derived', 'utility'] }, id: { type: 'string' } }, keywords: ['surface', 'panel', 'trash', t('menu.kw.surface')], hidden: true },

  /* ---- 页面 ---- */
  // 用户面的「新建页」：先问名字（页的名字就是地址），再从候选里落一行 ⇒ 它自己只开面、不写
  { name: 'core.page/new', title: t('cmd.page.new'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.page'), args: { mode: { type: 'string', enum: ['outline', 'document'] } }, keywords: ['page', 'new', 'open', 'document'], tile: { icon: 'lucide:plus' } },
  // 「新建文档」＝同一条 `page/new` 的 preset（同一个 handler，mode=document）
  { name: 'core.page/new-document', title: t('cmd.page.new-document'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.page'), keywords: ['page', 'new', 'document', 'long-form'], tile: { icon: 'lucide:file-text' } },
  // 建页本身：名字与页同一笔（`@` 建页走同一个构造）。没有名字 ⇒ 未命名页，只给没有名字可给的调用方
  { name: 'core.page/create', title: t('cmd.page.create'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.page'), args: { name: { type: 'string' }, mode: { type: 'string', enum: ['outline', 'document'] } }, hidden: true },
  // 跳页的收集路径是全局搜索（有地址的东西归它）；面板裸按没有 pageId 可给 ⇒ 不列
  { name: 'core.page/open', title: t('cmd.page.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.page'), args: { pageId: { type: 'string' } }, hidden: true },
  { name: 'core.page/next', title: t('cmd.page.next'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.page') },
  { name: 'core.page/prev', title: t('cmd.page.prev'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.page') },
  { name: 'core.page/rename', title: t('cmd.page.rename'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.page') },

  /* ---- 日记（今日是落点，不是特例；：日期只读、一天一个） ---- */
  { name: 'core.journal/today', title: t('cmd.journal.today'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.journal'), args: { date: { type: 'string' } }, keywords: ['journal', 'today', 'daily'], tile: { icon: 'lucide:calendar' } },
  { name: 'core.journal/open', title: t('cmd.journal.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.journal'), hidden: true, args: { date: { type: 'string' }, place: { type: 'string', enum: ['center', 'dock', 'tab', 'inspect', 'tabWide'] } }, keywords: ['journal', 'date', 'open', 'dock', 'tab'] },
  { name: 'core.journal/prev', title: t('cmd.journal.prev'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.journal'), keywords: ['journal', 'prev', 'yesterday'], tile: { icon: 'lucide:chevron-left' } },
  { name: 'core.journal/next', title: t('cmd.journal.next'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.journal'), keywords: ['journal', 'next', 'tomorrow'] },
  { name: 'core.journal/review', title: t('cmd.journal.review'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.journal'), args: { days: { type: 'number' } }, keywords: ['review', 'retro', 'days'] },
  { name: 'core.journal/feed-layout', title: t('cmd.journal.feed-layout'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.journal'), args: { layout: { type: 'string' } }, keywords: ['layout', 'feed', 'column', 'row'] },

  /* ---- zoom（zoom 是视图配置，不是新对象，也不引入焦点栈） ---- */
  { name: 'core.block/focus-block', title: t('cmd.block.focus-block'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, feed: { type: 'boolean' }, restore: { type: 'boolean' }, newTab: { type: 'boolean' } }, keywords: ['zoom', 'focus', t('menu.kw.zoom')], actsOn: 'block' },
  { name: 'core.block/open-parent', title: t('cmd.block.open-parent'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' } }, keywords: ['parent', 'context', 'open', 'locate'], actsOn: 'block' },
  { name: 'core.block/inspect', title: t('cmd.block.inspect'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, propId: { type: 'string' } }, keywords: ['props', 'property', 'inspect'], actsOn: 'block' },
  { name: 'core.block/zoom-out', title: t('cmd.block.zoom-out'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['zoom', 'out', 'back'] },
  { name: 'core.block/move-to', title: t('cmd.block.move-to'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' }, targetId: { type: 'string' } }, keywords: ['move', 'move to', t('menu.kw.move')], actsOn: 'block' },
  { name: 'core.block/restore', title: t('cmd.block.restore'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.editor'), args: { blockId: { type: 'string' } }, keywords: ['restore', 'undelete', 'trash', t('menu.kw.trash')], hidden: true },
  // 回收站的清空只有卡上那一个入口（确认框长在卡里）：命令面只提供机器形状，
  // 不进命令面板——「仅从回收站显式触发」是口径，不是建议
  { name: 'core.trash/purge', title: t('cmd.trash.purge'), capability: 'admin', undoable: false, version: '1.0', category: t('menu.cat.editor'), args: { ids: { type: 'string' } }, keywords: ['trash', 'purge', 'empty', t('menu.kw.trash')], hidden: true },

  /* ---- 角色（加/减一个机制位，不是破坏性转换） ---- */
  { name: 'core.block/as-page', title: t('cmd.block.as-page'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.page'), args: { blockId: { type: 'string' } }, keywords: ['page', 'role'], actsOn: 'block' },
  { name: 'core.block/unpage', title: t('cmd.block.unpage'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.page'), args: { blockId: { type: 'string' } }, keywords: ['page', 'role', 'remove'], actsOn: 'block' },
  { name: 'core.block/extract-to-page', title: t('cmd.block.extract-to-page'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.page'), args: { blockId: { type: 'string' } }, keywords: ['extract', 'page', 'root'], actsOn: 'block' },
  // 合并：没给 targetId 就让用户挑一个；A 的名字变成 B 的别名
  { name: 'core.block/merge-into', title: t('cmd.block.merge-into'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.page'), args: { blockId: { type: 'string' }, targetId: { type: 'string' } }, keywords: ['merge', 'page', 'tag', 'alias', t('menu.kw.merge')], actsOn: 'block' },
  { name: 'core.block/as-tag', title: t('cmd.block.as-tag'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' } }, keywords: ['tag', 'role'], actsOn: 'block' },
  { name: 'core.block/untag', title: t('cmd.block.untag'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' } }, keywords: ['tag', 'role', 'remove'], actsOn: 'block' },
  { name: 'core.block/set-color', title: t('cmd.block.set-color'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, color: { type: 'string' } }, keywords: ['color', 'identity'], hidden: true },
  { name: 'core.block/set-dye', title: t('cmd.block.set-dye'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, self: { type: 'string' }, member: { type: 'string' } }, keywords: ['dye', 'text', 'tag', 'color', 'scope'], hidden: true },
  { name: 'core.block/set-icon', title: t('cmd.block.set-icon'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, icon: { type: 'string' } }, keywords: ['icon', 'identity'], hidden: true, automation: true },
  /**
   * **用 AI 配图标**（批量）：问一次模型，给选中的每块提案一个图标，用户勾选后一次写入。
   *
   * 它是 AI 的第一条真调用路径，也是「提案 → 点头 → 落库」这条管道的样板：
   * 命令只负责问与报，写仍然走 `core.block/set-icon`（一笔撤销）。
   * 图标是**可见**的，所以审阅面便宜且必要——用户一眼能判对错。
   */
  { name: 'core.ai/set-icons', title: t('cmd.ai.set-icons'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { targetIds: { type: 'array' } }, keywords: ['icon', 'ai', 'batch'], actsOn: 'block' },
  /**
   * 问一次模型，给出一组**待执行的步骤**：打已有标签、填已有属性、配图标。
   * 产物是 `AutomationStep[]`，人审后一次执行；确认后的步骤可存成普通自动化规则。
   */
  { name: 'core.ai/apply-steps', title: t('cmd.ai.apply-steps'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { targetIds: { type: 'array' } }, keywords: ['ai', 'steps', 'tag', 'property'], actsOn: 'block' },
  { name: 'core.ai/batch', title: t('cmd.ai.assistant'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { place: { type: 'string' } }, keywords: ['ai', 'assistant', t('cmd.ai.batch')], tile: { icon: 'lucide:sparkles' } },
  { name: 'core.ai/batch-tab', title: t('cmd.ai.assistantTab'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['ai', 'assistant', 'tab', t('cmd.ai.batch')], tile: { icon: 'lucide:sparkles' } },
  { name: 'core.ai/apply-recipe', title: t('cmd.ai.applyRecipe'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['recipeId'], targetIds: { type: 'array' }, recipeId: { type: 'string' }, blockId: { type: 'string', ref: 'block' } }, keywords: ['ai', 'recipe'], hidden: true, actsOn: 'block', tile: { icon: 'lucide:sparkles' } },
  /** 文本配方（如总结）：问一次模型，在审阅面看文本，再复制或插入为子块；只由块菜单动态行调用 */
  { name: 'core.ai/summarize', title: t('cmd.ai.summarize'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['recipeId'], targetIds: { type: 'array' }, recipeId: { type: 'string' }, blockId: { type: 'string', ref: 'block' } }, keywords: ['ai', 'summarize', 'summary'], hidden: true, actsOn: 'block', tile: { icon: 'lucide:sparkles' } },
  /**
   * 块配置弹窗（名字／露面／显示模式／脸）：一个块只有这一个配置面，
   * 脸跟名字住同一个弹窗——读路径对所有块一致，写入口也一致。
   */
  { name: 'core.block/configure', title: t('cmd.block.configure'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' } }, keywords: ['config', 'alias', 'name', 'list', 'icon', 'color', 'face'], actsOn: 'block' },
  { name: 'core.block/set-type', title: t('cmd.block.set-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, type: { type: 'string' }, lang: { type: 'string' }, variant: { type: 'string' } }, keywords: ['type', 'convert'], hidden: true, actsOn: 'block' },
  { name: 'core.block/set-fill', title: t('cmd.block.set-fill'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, color: { type: 'string', enum: ['', ...COLOR_SLOTS] } }, hidden: true },
  { name: 'core.block/set-style', title: t('cmd.block.set-style'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, style: { type: 'string', enum: ['p', 'ul', 'ol', 'h'] } }, keywords: ['style', 'paragraph', 'bullet', 'number', 'heading'], hidden: true, actsOn: 'block' },
  { name: 'core.block/toggle-doc-mode', title: t('cmd.block.toggle-doc-mode'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, root: { type: 'boolean' } }, keywords: ['document', 'outline', 'mode', 'long-form'], actsOn: 'block' },
  { name: 'core.block/to-document', title: t('cmd.block.to-document'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' } }, keywords: ['document', 'heading', 'style'], actsOn: 'block' },
  { name: 'core.block/set-lang', title: t('cmd.block.set-lang'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, lang: { type: 'string' } }, keywords: ['code', 'language', 'syntax'], hidden: true, actsOn: 'block' },
  /**
   * **图片块的显示宽度/对齐**（`_w`／`_align`）：拖右边缘把手松手时写一次，
   * 或者从块菜单选一档。宽度是**占文本列的比例**（`1` ＝ 铺满，缺键即铺满）。
   */
  { name: 'core.block/set-asset-width', title: t('cmd.block.setAssetWidth'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'width'], blockId: { type: 'string', ref: 'block' }, width: { type: 'number' } }, keywords: ['image', 'width', 'resize'], hidden: true, actsOn: 'block' },
  { name: 'core.block/set-asset-align', title: t('cmd.block.setAssetAlign'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId', 'align'], blockId: { type: 'string', ref: 'block' }, align: { type: 'string', enum: ['l', 'c', 'r'] } }, keywords: ['image', 'align'], hidden: true, actsOn: 'block' },
  /**
   * **识别图片里的文字**（只读面板；v1 不加常驻状态）。
   * 未算／失败时先触发一次计算（`ensureOcr`／`forceOcr` 在装配层），失败走既有 toast。
   */
  { name: 'core.image/recognize-text', title: t('cmd.image.recognizeText'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string', ref: 'block' } }, keywords: ['ocr', 'image', 'text', 'extract'], actsOn: 'block' },
  /**
   * **图片的工具条动作**：有已识别文本就复制，没有就触发识别并打开面板。
   * 只给工具条用（`hidden`）：块菜单仍保留“识别文字”那条，语义更直。
   */
  { name: 'core.image/ocr', title: t('cmd.image.ocr'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.props'), args: { required: ['blockId'], blockId: { type: 'string', ref: 'block' } }, keywords: ['ocr', 'image', 'text', 'copy'], hidden: true, actsOn: 'block' },
  { name: 'core.block/set-callout', title: t('cmd.block.set-callout'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, variant: { type: 'string' } }, keywords: ['callout', 'quote', 'variant', 'type'], hidden: true, actsOn: 'block' },
  /* 引述类型表（记录数组，住在隐藏单例块上）：菜单和管理浮层的入口，参数由那两处给 */
  { name: 'core.callout/add-type', title: t('cmd.callout.add-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { label: { type: 'string' }, icon: { type: 'string' }, color: { type: 'string' } }, keywords: ['callout', 'type', 'new'], hidden: true },
  { name: 'core.callout/rename-type', title: t('cmd.callout.rename-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' }, label: { type: 'string' } }, keywords: ['callout', 'type', 'rename'], hidden: true },
  { name: 'core.callout/set-type-icon', title: t('cmd.callout.set-type-icon'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' }, icon: { type: 'string' } }, keywords: ['callout', 'type', 'icon'], hidden: true },
  { name: 'core.callout/set-type-color', title: t('cmd.callout.set-type-color'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' }, color: { type: 'string' } }, keywords: ['callout', 'type', 'color'], hidden: true },
  { name: 'core.callout/move-type', title: t('cmd.callout.move-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' }, beforeId: { type: 'string' } }, keywords: ['callout', 'type', 'reorder', 'move'], hidden: true },
  { name: 'core.callout/delete-type', title: t('cmd.callout.delete-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' } }, keywords: ['callout', 'type', 'delete'], hidden: true },
  { name: 'core.callout/restore-type', title: t('cmd.callout.restore-type'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { typeId: { type: 'string' } }, keywords: ['callout', 'type', 'restore', 'undo'], hidden: true },
  { name: 'core.callout/create-and-apply', title: t('cmd.callout.create-and-apply'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.props'), args: { blockId: { type: 'string' }, label: { type: 'string' } }, keywords: ['callout', 'type', 'new', 'apply'], hidden: true, actsOn: 'block' },
  /**
   * 把一处纯文本提及换成一枚指向目标块的引用（`start`/`end` 是 plain 偏移区间）。
   * 入口只有提及栏片段行上的高亮按钮（与 `set-anchor` 同一条口径：不进命令面板）。
   */
  { name: 'core.block/convert-mention', title: t('cmd.block.convert-mention'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { blockId: { type: 'string' }, to: { type: 'string' }, start: { type: 'integer' }, end: { type: 'integer' } }, keywords: ['mention', 'ref', t('menu.kw.ref')], hidden: true, actsOn: 'selection' },
  /**
   * 划选气泡的「转为引用」：选中一段文本，原位换成一枚引用并**把原文字留作 anchor**。
   * 不带参数＝同名地址优先、没有就建页；带 `to`／`create`＝「关联到…」选择器挑过的。
   * 只在单块纯文本选区上有定义 ⇒ 不进命令面板（面板没有选区可给）。
   */
  { name: 'core.editor/selection-to-ref', title: t('cmd.editor.selection-to-ref'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.inline'), args: { to: { type: 'string' }, create: { type: 'string', enum: ['page', 'block'] } }, keywords: ['ref', 'convert', t('menu.kw.ref')], hidden: true },
  /** 「关联到…」搜索窗：划选气泡的逃逸口，也是唯一能指向任意已有块的入口 */
  { name: 'core.editor/pick-selection-ref', title: t('cmd.editor.pick-selection-ref'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.inline'), keywords: ['ref', 'link', t('menu.kw.ref')], hidden: true },

  /* ---- 视图 ---- */
  { name: 'core.view/toggle-theme', title: t('cmd.view.toggle-theme'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dark', 'light', 'theme'] },
  { name: 'core.view/set-locale', title: t('cmd.view.set-locale'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { locale: { type: 'string', enum: ['zh', 'en'] } }, keywords: ['language', 'locale', 'english', t('ui.locale.zh')] },
  { name: 'core.view/set-theme', title: t('cmd.view.set-theme'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { mode: { type: 'string', enum: ['system', 'light', 'dark'] } }, keywords: ['dark', 'light', 'theme'] },
  { name: 'core.view/set-theme-preset', title: t('cmd.view.set-theme-preset'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { variant: { type: 'string', enum: ['light', 'dark'] }, themeId: { type: 'string' } }, keywords: ['theme', 'preset', 'plugin', 'appearance'], hidden: true },
  { name: 'core.view/set-props-density', title: t('cmd.view.set-props-density'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { density: { type: 'string', enum: ['summary', 'list'] } }, keywords: ['property', 'density', 'layout', 'summary', 'list'] },
  { name: 'core.view/set-props-line-mode', title: t('cmd.view.set-props-line-mode'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, mode: { type: 'string', enum: ['summary', 'list', ''] } }, keywords: ['property', 'expand', 'collapse', 'density'], hidden: true },
  /* ---- 资料库目录 ---- */
  { name: 'core.longlib/open', title: t('cmd.longlib.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['library', 'document', 'folder', t('menu.kw.doctree')], tile: { icon: 'lucide:library' } },
  { name: 'core.dock/toggle-left', title: t('cmd.dock.toggle-left'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'left', 'panel'] },
  { name: 'core.dock/toggle-right', title: t('cmd.dock.toggle-right'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'right', 'panel'] },
  /*
   * 槽头按钮的键盘入口：动作与按钮是**同一处实现**（`toggleFoldAll`／画廊），命令只是
   * 「按侧」的具名包装——路径与槽开关一样，避免两颗按钮各写一套判据。
   * 「加卡」不给键位：它开的是菜单，键盘上先用面板/这里打开，再在菜单里走方向键与回车。
   */
  { name: 'core.dock/fold-all-left', title: t('cmd.dock.fold-all-left'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'left', 'fold', 'collapse', 'panel'] },
  { name: 'core.dock/fold-all-right', title: t('cmd.dock.fold-all-right'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'right', 'fold', 'collapse', 'panel'] },
  { name: 'core.dock/add-card-left', title: t('cmd.dock.add-card-left'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'left', 'add', 'widget', 'card'] },
  { name: 'core.dock/add-card-right', title: t('cmd.dock.add-card-right'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['dock', 'right', 'add', 'widget', 'card'] },
  // 档位轴：进一档在常规/宽屏两档间循环（常规→宽屏→常规），Esc 退一档到底不动。
  // 宽屏＝双槽默认收起＋正文容器吃满可用宽度；槽的可见性可被用户手动覆盖；档位只住窗口。
  // 键位换主后（⌘⇧↵ 归「上方插入」）进档走命令面板、退档仍是 Esc；「宽屏打开」这类
  // 一步到位的入口还要一条直选（进/退两条走不到的语义）。
  { name: 'core.view/axis-up', title: t('cmd.view.axisUp'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['wide', 'focus', t('menu.kw.wide')] },
  { name: 'core.view/axis-down', title: t('cmd.view.axisDown'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true },
  { name: 'core.view/axis-to', title: t('cmd.view.axisTo'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), hidden: true, args: { mode: { type: 'string', enum: ['wide'] } } },
  { name: 'core.dock/open-block', title: t('cmd.dock.open-block'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, side: { type: 'string' } }, keywords: ['dock', 'open', 'window', 'sidebar'], actsOn: 'block' },
  { name: 'core.dock/add-shortcut', title: t('cmd.dock.add-shortcut'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, side: { type: 'string' } }, keywords: ['shortcut', 'dock', 'quick', 'bookmark'], actsOn: 'block' },
  { name: 'core.dock/top-window', title: t('cmd.dock.topWindow'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, side: { type: 'string' } }, keywords: ['dock', 'pin', 'top', 'window', 'sidebar'] },

  /* ---- 视图配置（块怎么看：表格/看板/…；大纲 ＝ 没有激活视图） ---- */
  { name: 'core.view/add', title: t('cmd.view.add'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, kind: { type: 'string' }, preset: { type: 'string' } }, keywords: ['view', t('menu.kw.views'), 'table', 'cards', 'board', 'gallery', 'calendar'] },
  /* ---- 视图/查询的**配置写入**（哪张视图、改什么值都由视图界面给）：不进面板 ---- */
  { name: 'core.view/set-active', title: t('cmd.view.set-active'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' } }, keywords: ['view', t('menu.kw.views'), 'outline', 'switch'], hidden: true },
  { name: 'core.view/remove', title: t('cmd.view.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' } }, keywords: ['view', t('menu.kw.views'), 'remove', 'delete'], hidden: true },
  { name: 'core.view/rename', title: t('cmd.view.rename'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, name: { type: 'string' } }, keywords: ['view', t('menu.kw.views'), 'rename'], hidden: true },
  { name: 'core.view/set-sort', title: t('cmd.view.set-sort'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, sort: {}, by: { type: 'string' }, dir: { type: 'string' } }, keywords: ['sort', 'order', 'column'], hidden: true },
  { name: 'core.view/set-width', title: t('cmd.view.set-width'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, key: { type: 'string' }, width: { type: 'number' } }, keywords: ['width', 'column', 'resize'], hidden: true },
  { name: 'core.view/set-display', title: t('cmd.view.set-display'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, props: {} }, keywords: ['column', 'field', 'show', 'hide', 'display'], hidden: true },
  { name: 'core.view/set-calendar', title: t('cmd.view.set-calendar'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, dateBy: { type: 'string' }, endBy: {}, pointBy: {}, mode: {} }, keywords: ['calendar', 'date', 'time'], hidden: true },
  { name: 'core.view/set-chart', title: t('cmd.view.set-chart'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, chart: {} }, keywords: ['chart', 'echarts', 'plot'], hidden: true },
  { name: 'core.view/set-tabs-direction', title: t('cmd.view.set-tabs-direction'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, direction: { type: 'string' } }, keywords: ['tabs', 'direction', 'layout'], hidden: true },
  { name: 'core.view/set-column-widths', title: t('cmd.view.set-column-widths'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, widths: {} }, keywords: ['columns', 'width', 'layout'], hidden: true },
  { name: 'core.view/set-mindmap-direction', title: t('cmd.view.set-mindmap-direction'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, direction: { type: 'string' } }, keywords: ['mindmap', 'direction', 'layout'], hidden: true },
  { name: 'core.view/set-cards-preset', title: t('cmd.view.set-cards-preset'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, preset: { type: 'string' } }, keywords: ['cards', 'gallery', 'preset', 'layout'], hidden: true },
  { name: 'core.view/set-cards-columns', title: t('cmd.view.set-cards-columns'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, columns: {} }, keywords: ['cards', 'columns', 'grid', 'per-row', 'layout'], hidden: true },
  { name: 'core.view/set-cards-group-direction', title: t('cmd.view.set-cards-group-direction'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, direction: { type: 'string', enum: ['vertical', 'horizontal'] } }, keywords: ['cards', 'group', 'direction', 'layout'], hidden: true },
  { name: 'core.view/set-cards-masonry', title: t('cmd.view.set-cards-masonry'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, enabled: { type: 'boolean' } }, keywords: ['cards', 'gallery', 'masonry', 'layout'], hidden: true },
  { name: 'core.view/set-cover', title: t('cmd.view.set-cover'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, cover: { type: 'string' } }, keywords: ['cover', 'image', 'gallery'], hidden: true },
  { name: 'core.view/set-cover-prop', title: t('cmd.view.set-cover-prop'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, propId: { type: 'string' } }, keywords: ['cover', 'image', 'field', 'pin'], hidden: true },
  { name: 'core.view/set-cover-ratio', title: t('cmd.view.set-cover-ratio'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, ratio: { type: 'string' } }, keywords: ['cover', 'ratio', 'aspect'], hidden: true },
  { name: 'core.view/set-gallery-title', title: t('cmd.view.set-gallery-title'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, title: { type: 'string' } }, keywords: ['gallery', 'title', 'caption'], hidden: true },
  { name: 'core.view/set-group', title: t('cmd.view.set-group'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, groupBy: { type: 'string' }, groupOrder: {}, structure: { type: 'boolean' } }, keywords: ['group', 'board', 'column'], hidden: true },
  { name: 'core.view/set-filter', title: t('cmd.view.set-filter'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, viewId: { type: 'string' }, filter: {} }, keywords: ['view', 'filter', 'slice', 'condition', 'where'], hidden: true },
  { name: 'core.view/set-paths', title: t('cmd.view.set-paths'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, showPaths: {} }, keywords: ['view', 'path', 'breadcrumb', 'show', 'hide'], hidden: true },
  { name: 'core.view/new-row', title: t('cmd.view.new-row'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, blockId: { type: 'string' } }, keywords: ['row', 'insert', 'new'], hidden: true },
  { name: 'core.view/new-card', title: t('cmd.view.new-card'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, propId: { type: 'string' }, value: {} }, keywords: ['card', 'kanban', 'new'], hidden: true },
  { name: 'core.view/delete-row', title: t('cmd.view.delete-row'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { rowId: { type: 'string' } }, keywords: ['row', 'delete', 'trash'], hidden: true },
  { name: 'core.view/options', title: t('ui.view.options'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { owner: {} }, keywords: ['view', 'filter', 'sort', 'group', 'display'], actsOn: 'block' },
  { name: 'core.view/pick', title: t('cmd.view.pick'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['select', 'multiple', 'batch'], actsOn: 'block', hidden: true },
  { name: 'core.view/menu', title: t('cmd.view.menu'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { owner: {} }, keywords: ['view', 'menu', 'table'], actsOn: 'block' },
  { name: 'core.view/insert', title: t('cmd.view.insert'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, kind: { type: 'string', enum: ['table', 'list-table', 'cards', 'calendar', 'mindmap', 'tabs', 'columns'] } }, keywords: ['view', 'table', 'tabs', 'columns', 'board', 'calendar', 'mindmap', t('menu.kw.view')] },
  { name: 'core.query/set-spec', title: t('cmd.query.set-spec'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, spec: {} }, keywords: ['query', t('menu.kw.query'), 'condition', 'where', 'filter'], hidden: true },
  { name: 'core.query/set-spec-chart', title: t('cmd.query.set-spec-chart'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { owner: {}, spec: {}, viewId: { type: 'string' }, chart: {} }, keywords: ['query', 'chart', 'sql', 'ai'], hidden: true },
  { name: 'core.query/open-builder', title: t('cmd.query.open-builder'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { owner: {} }, keywords: ['query', t('menu.kw.query'), 'builder', 'condition', 'filter'] },
  { name: 'core.query/create', title: t('cmd.query.create'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { name: { type: 'string' }, spec: {}, parentId: { type: 'string' } }, keywords: ['query', t('menu.kw.query'), 'block', 'new'], hidden: true },
  { name: 'core.query/insert', title: t('cmd.query.insert'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, spec: {}, view: { type: 'string' }, ask: { type: 'boolean' } }, keywords: ['query', t('menu.kw.query'), 'filter', 'sql', 'insert', 'where'] },

  /* ---- 自动化（命令块：一条写在块里的「当…就…」） ----
     create 面板可列（发现的入口之一）；run 由面板投影携带（`automation/<id>` 行
     带着 automationId 调它），面板不再单独列裸命令。 */
  { name: 'core.automation/create', title: t('cmd.automation.create'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { name: { type: 'string' }, tagId: { type: 'string', ref: 'tag' } }, keywords: ['automation', 'rule', t('menu.kw.automation')] },
  /** 块菜单「我的自动化…」：需要目标块，面板没有收集路径 ⇒ hidden；行由块菜单给 blockId */
  { name: 'core.automation/menu', title: t('cmd.automation.menu'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.automation'), hidden: true, actsOn: 'block' },
  /** 固定/取消固定到命令面板：库态偏好（跟库走），不写块、不可撤销 */
  { name: 'core.automation/pin', title: t('cmd.automation.pin'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, on: { type: 'boolean' } }, hidden: true },
  /** 加入/移出斜杠菜单：库态偏好（跟库走），不写块、不可撤销；斜杠只列加入过的手动自动化 */
  { name: 'core.automation/slash-pin', title: t('cmd.automation.slashPin'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, on: { type: 'boolean' } }, hidden: true },
  { name: 'core.automation/tag-pin', title: t('cmd.automation.tagPin'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.automation'), args: { required: ['tagId'], tagId: { type: 'string', ref: 'tag' }, automationId: { type: 'string', ref: 'block' }, recipeId: { type: 'string' }, on: { type: 'boolean' } }, hidden: true },
  { name: 'core.automation/run-click', title: t('cmd.automation.run'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['blockId', 'propId'], blockId: { type: 'string', ref: 'block' }, propId: { type: 'string', ref: 'prop' } }, hidden: true },
  { name: 'core.automation/run', title: t('cmd.automation.run'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, blockId: { type: 'string', ref: 'block' } }, hidden: true, tile: { icon: 'lucide:zap' } },
  /** 显式目标集（多选）：selectedRootIds 去重父子后逐块选分支，整批一步撤销 */
  { name: 'core.automation/run-targets', title: t('cmd.automation.run'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId', 'targetIds'], automationId: { type: 'string', ref: 'block' }, targetIds: { type: 'array' } }, hidden: true, tile: { icon: 'lucide:zap' } },
  /** 批量运行（补收存量）：目标集由「如果」圈定；每块独立事务、整批一步撤销 */
  { name: 'core.automation/run-batch', title: t('cmd.automation.runBatch'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, targetIds: { type: 'array' } }, hidden: true },
  { name: 'core.automation/toggle-enabled', title: t('cmd.automation.toggle'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, on: { type: 'boolean' } }, hidden: true },
  /** 定义写回（块身体的编辑面落点）：整份 canonical 定义一次写入；机器面与身体共用 */
  { name: 'core.automation/set-def', title: t('cmd.automation.setDef'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['automationId'], automationId: { type: 'string', ref: 'block' }, def: {} }, hidden: true },
  /* ---- id 绑定的树结构（自动化步骤的机器形状；core.editor/insert-block 绑光标） ---- */
  // 「在目标之下插入模板」：无光标（事件/批量可用），模板体是 Markdown（与粘贴同一台编译器）
  { name: 'core.tree/insert-template', title: t('cmd.tree.insertTemplate'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['text'], text: { type: 'string', description: 'markdown template' }, parentId: { type: 'string', ref: 'block' } }, hidden: true, automation: true },
  { name: 'core.tree/move', title: t('cmd.tree.move'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.automation'), args: { required: ['blockId'], blockId: { type: 'string', ref: 'block' }, parentId: { type: 'string', ref: 'block' }, position: { type: 'integer' } }, hidden: true, automation: true },

  /* ---- 露面（镜像／投影：同一块在别处再出现一次） ---- */
  { name: 'core.embed/insert', title: t('cmd.embed.insert'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, targetId: { type: 'string' }, view: { type: 'string', enum: ['mirror', 'table'] } }, keywords: ['embed', t('menu.kw.embed'), 'mirror', 'reference', 'view'] },
  { name: 'core.embed/from-atom', title: t('cmd.embed.from-atom'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { atomId: { type: 'string' }, view: { type: 'string', enum: ['mirror', 'table'] } }, keywords: ['expand', 'embed', t('menu.kw.embed'), 'mirror'], hidden: true },
  { name: 'core.embed/remove', title: t('cmd.embed.remove'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' } }, keywords: ['embed', t('menu.kw.embed'), 'remove', 'unlink'] },
  /** 「粘贴为」的两档是菜单里的预设参数档，不是用户直达动作 ⇒ 面板不列；面板只列子菜单锚点 */
  { name: 'core.embed/paste', title: t('cmd.embed.paste'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), hidden: true, args: { blockId: { type: 'string' }, targetId: { type: 'string' }, view: { type: 'string', enum: ['mirror', 'table'] } }, keywords: ['paste', 'embed', t('menu.kw.embed'), 'mirror'] },
  { name: 'core.embed/paste-menu', title: t('cmd.embed.paste-menu'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['paste', 'embed', t('menu.kw.embed'), 'mirror'] },
  { name: 'core.embed/set-view', title: t('cmd.embed.set-view'), capability: 'write', undoable: true, version: '1.0', category: t('menu.cat.view'), args: { blockId: { type: 'string' }, view: { type: 'string' } }, keywords: ['embed', 'view', 'mirror', 'table'], hidden: true },

  /* ---- 浮层 ---- */
  { name: 'core.command-palette/show', title: t('cmd.command-palette.show'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer'), keywords: ['palette', 'command', t('menu.kw.command')], tile: { icon: 'lucide:compass' } },
  { name: 'core.search/open', title: t('cmd.search.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer'), keywords: ['search', 'find', 'ctrlp'], tile: { icon: 'lucide:search' } },
  { name: 'core.find/open', title: t('cmd.find.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer'), keywords: ['find', 'search', 'in page', 'ctrlf'], tile: { icon: 'lucide:file-search' } },
  // 设置是工具面：打开入口就是这一条命令（⌘,），可钉成 cmd 卡——不另造第四种入口
  { name: 'core.settings/open', title: t('cmd.settings.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), args: { section: { type: 'string', enum: ['interface', 'theme', 'plugins', 'calendar', 'cards', 'keys', 'sync', 'ai', 'api', 'about'] }, keysQuery: { type: 'string' }, keysActionId: { type: 'string' } }, keywords: ['settings', 'preferences', 'keys', 'theme'], tile: { icon: 'lucide:settings' } },
  // 便签小窗：全局键住设置·快捷键，这条是应用内的入口（可钉到顶栏）
  { name: 'core.note/quick', title: t('cmd.note.quick'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['note', 'sticky', 'quick', 'capture', 'memo'], tile: { icon: 'lucide:sticky-note' } },
  // 快捷键页的直达入口：落页时光标就在检索框里
  { name: 'core.settings/shortcuts', title: t('cmd.settings.shortcuts'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['settings', 'shortcuts', 'keys', 'hotkey', 'keymap', 'rebind'], tile: { icon: 'lucide:keyboard' } },
  // 同步配置住设置面的「同步」页：这条是它的直达入口（面板可搜、可钉成 cmd 卡）
  { name: 'core.sync/open', title: t('cmd.sync.open'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.view'), keywords: ['sync', 'bucket', 'connector'], tile: { icon: 'lucide:refresh-cw' } },
  { name: 'core.menu/block', title: t('cmd.menu.block'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer'), args: { blockId: { type: 'string' } } },
  { name: 'core.menu/slash', title: t('cmd.menu.slash'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer') },
  { name: 'core.layer/close', title: t('cmd.layer.close'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.layer'), hidden: true },

  /* ---- 诊断（59  / ） ---- */
  { name: 'core/context-keys/inspect', title: t('cmd.context-keys.inspect'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag'), expose: { cli: { aliases: ['ctx'] } } },
  { name: 'core/bindings/list', title: t('cmd.bindings.list'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag'), expose: { cli: { aliases: ['kb help'] } } },
  { name: 'core/help/shortcuts', title: t('cmd.help.shortcuts'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag') },
  { name: 'core/debug/dump-model', title: t('cmd.debug.dump-model'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag') },
  { name: 'core/diagnostics/copy-report', title: t('cmd.diagnostics.copy-report'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag'), keywords: ['diagnostics', 'report', 'log', 'feedback'] },
  { name: 'core/updates/check', title: t('cmd.updates.check'), capability: 'read', undoable: false, version: '1.0', category: t('menu.cat.diag'), keywords: ['update', 'release', 'version'] },
  { name: 'core/storage/rebuild-indexes', title: t('cmd.storage.rebuild-indexes'), capability: 'write', undoable: false, version: '1.0', category: t('menu.cat.diag'), keywords: ['reindex', 'rebuild', 'index', 'indexes', 'refresh', 'repair', 'search', 'relations'] },
  { name: 'core/diagnostics/clean-unused-assets', title: t('cmd.diagnostics.clean-unused-assets'), capability: 'admin', undoable: false, version: '1.0', category: t('menu.cat.diag'), keywords: ['asset', 'assets', 'clean', 'cleanup', 'unused', 'orphan', 'gc', 'storage', 'resources', t('menu.kw.cleanup')] },
]

/**
 * dev.* 声明只在**带测试面的构建**里进命令面。单独一张字面量的原因：
 * 产品构建里 `DEV_SURFACE` 被编译期常量折叠成假 ⇒ 这四条声明（连同标题串）
 * 整个被 tree-shake 出产物——「清库」「换夹具」在打包时**不存在**，而不是光从
 * 菜单里藏起来。arch-check 对命令表的扫描认 `COMMANDS` 与 `DEV_COMMANDS`
 * 两个名字：新增 dev 声明落在这里，别再往 `COMMANDS` 里塞。
 *
 * ⚠️ 每个字段值都要标注纯调用（`#__PURE__`）：声明不被引用时 rollup 会丢掉
 * 对象、但把字面量里的函数调用当潜在副作用留下来（变成一串裸语句，命令名
 * 还在产物里）——标注之后它才肯整段扔。
 */
export const DEV_COMMANDS: CommandDecl[] = [
  { name: 'dev.fixture/load', title: /*#__PURE__*/ t('cmd.dev.load-state'), capability: 'admin', undoable: false, version: '0.1', category: /*#__PURE__*/ t('menu.cat.dev'), args: { state: { type: 'string', enum: ['seed', 'empty', 'sparse', 'degraded'] } } },
  { name: 'dev.ime/simulate', title: /*#__PURE__*/ t('cmd.dev.simulate-ime'), capability: 'read', undoable: false, version: '0.1', category: /*#__PURE__*/ t('menu.cat.dev') },
  { name: 'dev.workspace/reset', title: /*#__PURE__*/ t('cmd.dev.reset-all'), capability: 'admin', undoable: false, version: '0.1', category: /*#__PURE__*/ t('menu.cat.dev') },
  { name: 'dev.workspace/blank', title: /*#__PURE__*/ t('cmd.dev.blank'), capability: 'admin', undoable: false, version: '0.1', category: /*#__PURE__*/ t('menu.cat.dev') },
]

/**
 * 「这次构建带不带测试面」的 core 侧判据。node 环境（单测／机检脚本）没有
 * define 注入 ⇒ 守卫后按产品形状；vite 构建里被编译期折叠。判据的单一来源
 * 是 vite.config 的 `__QUA_DEV_SURFACE__` define（core 不反向 import 装配层）。
 */
const DEV_SURFACE =
  typeof __QUA_DEV_SURFACE__ !== 'undefined' && __QUA_DEV_SURFACE__ === true

/** 装配面传给 Registry 的一张表；产品构建里与 `COMMANDS` 同一份（无 dev） */
export const ALL_COMMANDS: CommandDecl[] = DEV_SURFACE ? [...COMMANDS, ...DEV_COMMANDS] : COMMANDS

export const DECL_BY_NAME: Map<string, CommandDecl> = new Map(ALL_COMMANDS.map((c) => [c.name, c]))
