/**
 * 命令处理器 —— **app 层**（命令不知道 UI）：handler 只经 `App` 门面改状态，不碰 DOM。
 *
 * 原先与命令表、Registry 挤在同一个文件里 ⇒ core 文件不得不认识 app 实现。
 * 拆开后依赖方向恢复单向：core（表/注册表）← app（handler）← main（装配）。
 *
 * Handler 本体按「它动的是什么」分在 `handlers/` 下（块结构／页／日记／属性／角色与标签／
 * 视图浮层／演示）。本文件只做**合并**。
 *
 * ⚠️ 合并写成对象字面量、不带 `...spread` 的只有分域文件；`scripts/arch-check.mjs` 的 [18]
 *    **扫的是 `handlers/*.ts` 的对象字面量属性**（排除 `shared.ts`），不是这个合并面。
 *    所以域文件里每个 handler 必须保持 `'core.x/y': (args, app) => …` 的字面量形状；
 *    改成变量再 spread 会让断言数不到（数到 0 也照样报过 —— 断言空转比红更危险）。
 */
import type { Handler } from '../core/infra/ports.ts'
import { API_HANDLERS } from './handlers/api.ts'
import { AUTOMATION_HANDLERS } from './handlers/automation.ts'
import { CALLOUT_HANDLERS } from './handlers/callout.ts'
import { CARD_HANDLERS } from './handlers/card.ts'
import { EMBED_HANDLERS } from './handlers/embed.ts'
import { EXPORT_HANDLERS } from './handlers/export.ts'
import { STRUCT_HANDLERS } from './handlers/block.ts'
import { DEV_HANDLERS } from './handlers/dev.ts'
import { JOURNAL_HANDLERS } from './handlers/journal.ts'
import { MOUNT_HANDLERS } from './handlers/mount.ts'
import { PAGE_HANDLERS } from './handlers/page.ts'
import { PROPS_HANDLERS } from './handlers/props.ts'
import { SEARCH_HANDLERS } from './handlers/search.ts'
import { TAGS_HANDLERS } from './handlers/tags.ts'
import { VIEW_CONFIG_HANDLERS } from './handlers/views.ts'
import { STORAGE_HANDLERS } from './handlers/storage.ts'
import { VIEW_HANDLERS } from './handlers/view.ts'

/* ------------------------------------------------------------ 处理器 */

/**
 * dev.* 处理器只在**带测试面的构建**里注入（dev server 恒带；产物要显式
 * `VITE_QUA_TEST=1`）。产品构建里这个判据被编译期常量折叠成假 ⇒ 整个
 * `handlers/dev.ts`（「清库」「换夹具」这类入口）被 tree-shake 出产物——
 * 测试面在打包时**不存在**，而不是光把命令声明藏起来。判据的单一来源是
 * vite.config 的 `__QUA_DEV_SURFACE__` define（注释在那边）。
 */
const DEV_SURFACE = __QUA_DEV_SURFACE__

export const HANDLERS: Record<string, Handler> = {
  ...API_HANDLERS,
  ...STRUCT_HANDLERS,
  ...AUTOMATION_HANDLERS,
  ...PROPS_HANDLERS,
  ...MOUNT_HANDLERS,
  ...EMBED_HANDLERS,
  ...EXPORT_HANDLERS,
  ...TAGS_HANDLERS,
  ...CALLOUT_HANDLERS,
  ...CARD_HANDLERS,
  ...PAGE_HANDLERS,
  ...JOURNAL_HANDLERS,
  ...VIEW_HANDLERS,
  ...VIEW_CONFIG_HANDLERS,
  ...SEARCH_HANDLERS,
  ...STORAGE_HANDLERS,
  ...(DEV_SURFACE ? DEV_HANDLERS : {}),
}
