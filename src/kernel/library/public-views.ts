/**
 * **开放给用户 SQL 的六张表**：`qua.db` 真实行编码 → 人能看懂的列。
 *
 * 这是「库里的行长什么样」对外的唯一翻译处：正文是 run 数组、字段名住定义块的正文、
 * 单选存的是选项 id、标签存的是块 id……用户与 AI 都不该知道这些。编码一改，这里跟着改；
 * `tests/sql-run.test.ts` 用真实写库函数造库钉住它（手写的假行证明不了任何事）。
 *
 * 已删除的块、标签与字段定义一律不出现，口径是派生表的 `hidden`（自己或祖先被删）。
 */
import { DB_TABLES } from '../../core/identity/library.ts'
import { REFERENCE_KINDS } from '../../core/relations/relations.ts'
import type { SQL_TABLES } from '../../core/query/sql.ts'

const T = {
  block: `main.${DB_TABLES.block}`,
  property: `main.${DB_TABLES.property}`,
  alias: `main.${DB_TABLES.alias}`,
  index: `main.${DB_TABLES.blockIndex}`,
  relation: `main.${DB_TABLES.blockRelation}`,
}

/** 层级地址 `工作/项目甲` 的显示名是最后一段 */
const leaf = (x: string): string => `replace(${x}, rtrim(${x}, replace(${x}, '/', '')), '')`
const live = (id: string): string => `exists (select 1 from ${T.index} v where v.block = ${id} and v.hidden is null)`
const aliasOf = (id: string): string => `(select ${leaf('a.name')} from ${T.alias} a where a.block = ${id} and a.pos = 0)`

/** 正文里作者写的字（不含引用的名字）：给「目标叫什么」用，只展开一层，不会自己绕自己 */
const ownText = (content: string): string =>
  `(select group_concat(json_extract(j.value, '$.v'), '') from json_each(${content}) j where json_extract(j.value, '$.t') in ('text', 'link'))`

const nameOf = (id: string): string =>
  `(select coalesce(${aliasOf('n.id')}, n.date, ${ownText('n.content')}) from ${T.block} n where n.id = ${id})`

/** 屏幕上看到的那一行字：引用写名字、公式写源码 */
const text = `coalesce((select group_concat(case json_extract(j.value, '$.t')
  when 'text' then json_extract(j.value, '$.v')
  when 'link' then json_extract(j.value, '$.v')
  when 'math' then json_extract(j.value, '$.tex')
  when 'ref' then coalesce(json_extract(j.value, '$.anchor'), ${nameOf("json_extract(j.value, '$.to')")}, json_extract(j.value, '$.label'))
  end, '') from json_each(b.content) j), '')`

/** 字段值：单选给选项名，引用给目标名，其余原样 */
const shown = (value: string): string => `case def.kind
  when 'select' then coalesce((select json_extract(c.value, '$.label') from ${T.property} c
    where c.block = def.id and c.name = '_choices' and json_extract(c.value, '$.id') = json_extract(${value}, '$')), json_extract(${value}, '$'))
  when 'ref' then ${nameOf(`json_extract(${value}, '$')`)}
  else json_extract(${value}, '$') end`

const fieldRows = `from ${T.property} p join ${T.block} def on def.id = p.name and def.kind is not null
  where ${live('p.block')} and ${live('def.id')}`

export const PUBLIC_VIEWS: Readonly<Record<(typeof SQL_TABLES)[number], string>> = {
  blocks: `select b.id, ${text} as text,
    coalesce(${aliasOf('b.id')}, b.date, nullif(${text}, '')) as name,
    b.parent as parent_id, i.root as page_id, coalesce(b.type, 'core/outline') as type, b.date as journal_date,
    datetime(b.created / 1000, 'unixepoch', 'localtime') as created,
    datetime(b.modified / 1000, 'unixepoch', 'localtime') as modified
    from ${T.block} b join ${T.index} i on i.block = b.id and i.hidden is null where b.kind is null`,

  // path 定长分段且以 / 结尾：前缀区间就是子树（不含自己）
  tree: `select a.block as ancestor_id, d.block as block_id
    from ${T.index} a join ${T.index} d on d.path > a.path and d.path < a.path || '~'
    where a.hidden is null and d.hidden is null`,

  tags: `select p.block as block_id, ${nameOf("json_extract(p.value, '$')")} as tag, json_extract(p.value, '$') as tag_id
    from ${T.property} p where p.name = '_tags' and ${live('p.block')} and ${live("json_extract(p.value, '$')")}`,

  // 一块一字段恒为一行：多值在这里并成一格，否则一 join 就翻倍，平均数会悄悄算错
  fields: `select p.block as block_id, ${ownText('def.content')} as field,
    case p.multi when 1 then (select group_concat(${shown('q.value')}, '、') from ${T.property} q where q.block = p.block and q.name = p.name)
      else ${shown('p.value')} end as value
    ${fieldRows} and p.pos = 0`,

  field_values: `select p.block as block_id, ${ownText('def.content')} as field, ${shown('p.value')} as value ${fieldRows}`,

  // 标签归属、层级归属与备注也在关系表里，但它们不是引用
  links: `select r.from_id, r.to_id, r.kind from ${T.relation} r
    where r.kind in (${[...REFERENCE_KINDS].map((k) => `'${k}'`).join(', ')}) and ${live('r.from_id')} and ${live('r.to_id')}`,
}
