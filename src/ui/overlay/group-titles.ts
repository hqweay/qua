/**
 * 菜单分组标题：**分组 id 不是用户语言**，渲染前必须过这张表。
 *
 * 单独成文件的原因：它是纯数据（只依赖词典），测试要直接 import 它来断言
 * 「每个用到的分组都有标题」——而浮层本体带 DOM，进不了 node 测试。
 */
import { t } from '../../core/infra/msg.ts'

const GROUP_TITLES: Record<string, string> = {
  'block/0-open': t('menu.group.open'),
  'block/1-basic': t('menu.group.basic'),
  // 「这一块」：它是什么、摆在哪、长什么样、属于谁
  'block/2-block': t('menu.group.structure'),
  'block/4-inline': t('menu.group.inline'),
  // 卡片菜单底部：关闭行前只有分隔线、不画组名（组标题与行标签同词，合成一条分隔线）
  'dock/card-close': t('ui.dock.closeCardMenu'),

  'block/0-belongs': t('menu.group.belongs'),
  // 「子块显示与引用继承」菜单顶部的策略段：与属性清单分开，同属显示继承
  'childprops/0-ref': t('menu.group.refInherit'),
  // 露面行自己那两件事（在这一次露面旁边建块）：与源块的「新建块」不是同一件事
  'block/3-appearance': t('menu.group.appearance'),
  'block/6-delete': t('menu.group.delete'),
  // AI 动作单独一组：它们都会发外部请求、都有成本，混进「结构」里会被当成普通编辑
  'block/5-more': t('menu.group.more'),
  // 块选区独有的那一组（取消块选择）：与删除分组分节，避免读成同一种动作
  'block/8-selection': t('menu.group.clearSelect'),
  'blockAi/1': t('menu.group.ai'),
  // 查询/派生栏的选择条：值 / 复制 / 删除，与块选区菜单同一套分组名
  'viewSel/1-value': t('menu.group.value'),
  'viewSel/2-copy': t('menu.group.copy'),
  'viewSel/3-delete': t('menu.group.delete'),
  'blockCopy/1': t('menu.group.copy'),
  'blockInsert/1': t('menu.group.insert'),
  'blockInsert/2': t('menu.group.newBlock'),
  'blockImage/1': t('menu.group.imageSize'),
  'blockImage/2': t('menu.group.imageAlign'),
  'blockImage/3': t('menu.group.textInImage'),
  'embedPaste/1': t('menu.group.pasteAs'),
  'blockMove/1': t('menu.group.position'),
  'blockProps/1': t('menu.group.tagsProps'),
  'blockProps/2': t('menu.group.identity'),
  'blockMore/2': t('menu.group.appearanceOfBlock'),
  'blockMore/3': t('menu.group.viewNav'),
  'blockMore/4': t('menu.cat.automation'),
  'blockKind/1': t('menu.group.blockKind'),
  'blockKind/2': t('menu.group.blockStyle'),
  'blockFill/1': t('menu.label.fill'),
  'codeLang/1': t('menu.group.language'),
  'slash/0-common': t('menu.group.common'),
  'slash/1-structure': t('menu.group.structure'),
  'slash/2-inline': t('menu.group.inlineAtom'),
  // 斜杠尾部的「我显式加入的手动自动化」组：与命令面板自动化组（palette/我的自动化）同一词
  'slash/3-automation': t('menu.cat.automation'),
  'slash/9-plugin': t('menu.cat.plugin'),
  'sel/1-mark': t('menu.group.mark'),
  'sel/2-ref': t('menu.group.ref'),
  'sel/2-convert': t('menu.group.convert'),
  'pick/1': t('menu.group.pickPage'),
  'doctree/1-recent': t('ui.doctree.recent'),
  'doctree/2-all': t('ui.doctree.all'),
  'pick/2': t('menu.group.pickTag'),
  // 自动化运行选择器：命中集与「任意块」搜索是两组不同的结果来源
  'pick/1-match': t('menu.group.matched'),
  // 自动化时间值格的来源菜单：执行时刻／选日期／偏移／抄另一个时间属性，同属「值来源」一节
  'autoDate/1': t('menu.group.valueSource'),
  'pick/1-identity': t('menu.group.pickPage'),
  'pick/2-named': t('menu.group.block'),
  'pick/3-text': t('menu.group.textHit'),
  // 块选择器的两组：分组 id 不是用户语言，别把 `ref/1-page` 露到浮层里
  'ref/1-page': t('menu.group.pickPage'),
  'ref/2-block': t('menu.group.block'),
  // 检索浮层（`#` 标签源 / `@` 页块源）：分组是「结果从哪儿来」，不是命令分类
  'retrieval/1-instance': t('menu.group.instance'),
  'retrieval/2-tag': t('menu.group.pickTag'),
  'retrieval/3-new': t('menu.group.new'),
  // `@` 的置顶组与划选转引用同义（同一个「查询词就是地址」状态），标题也共用
  'retrieval/1-exact': t('menu.group.selRefExact'),
  'retrieval/1-page': t('menu.group.pickPage'),
  // `#` 域里的纯页面行（标签组之后）：身份是页、动词是类别，标题按身份说，不借标签组
  'retrieval/2-page': t('menu.group.pickPage'),
  'retrieval/2-block': t('menu.group.block'),
  'selref/1-exact': t('menu.group.selRefExact'),
  'dbg/1-theme': t('menu.group.debugTheme'),
  'dbg/2-state': t('menu.group.debugState'),
  'dbg/3-data': t('menu.group.debugData'),
  'dbg/4-diag': t('menu.group.debugDiag'),
  'view/3-show': t('menu.group.viewShow'),
  'view/4-act': t('menu.group.viewAct'),
  'view/6-layout': t('menu.group.viewLayout'),
  'view/7-manage': t('menu.group.viewManage'),
  'view/8-sort': t('menu.group.viewSort'),
  'view/9-add': t('menu.group.viewAdd'),
  'viewopt/content': t('menu.group.viewOptContent'),
  'viewopt/cards': t('menu.group.viewOptCards'),
  'viewopt/display': t('menu.group.viewOptDisplay'),
  'viewopt/filter/pages': t('ui.filter.pages'),
  'viewopt/filter/tags': t('ui.filter.tags'),
  'viewopt/filter/inlineTags': t('ui.mount.kind.tagMention'),
  'viewopt/filter/refs': t('ui.filter.refs'),
  'viewopt/filter/fields': t('ui.filter.fields'),
  // 条件树字段下拉／添加条件菜单：值层（现成的）、一级维度、属性与系统两节
  'dir/0-ready': t('ui.query.fieldGroup.ready'),
  'dir/0-axes': t('ui.query.fieldGroup.axes'),
  'axis/content': t('ui.query.axis.content'),
  'axis/tag': t('ui.query.axis.tag'),
  'axis/relation': t('ui.query.axis.relation'),
  'axis/time': t('ui.query.axis.time'),
  'axis/identity': t('ui.query.axis.identity'),
  'dir/0-type': t('ui.query.sysField.type'),
  'dir/0-asset': t('ui.query.kind.asset'),
  'dir/1-props': t('ui.query.fieldGroup.props'),
  'dir/2-system': t('ui.query.fieldGroup.system'),
  // 添加属性「浏览已有定义」的两组：本标签的归声明范围，全局人人可复用
  'propdef/1-own': t('ui.props.groupOwn'),
  'propdef/2-global': t('ui.props.groupGlobal'),
}

/** 已登记的分组 id（测试据此查「改名后的孤儿」，别让映射表长出无人使用的条目） */
export const GROUP_TITLE_KEYS: string[] = Object.keys(GROUP_TITLES)

export function groupTitle(g: string | undefined): string {
  if (!g) return ''
  // 命令面板的分组就是命令自己的 category，别把 `palette/` 前缀露给用户
  if (g.startsWith('palette/')) return g.slice('palette/'.length)
  // 没配标题的分组只分节、不出标题：`pick/props` 这种内部名字永远不该给人看
  return GROUP_TITLES[g] ?? (/^[a-zA-Z]+\/[\w-]+$/.test(g) ? '' : g)
}
