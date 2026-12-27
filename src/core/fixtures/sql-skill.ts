/** 写 SQL 查询块的技能正文（内容数据）：块上的「让 AI 写」与助手里的 `/` 技能用的是同一份 */
export const SQL_SKILL_TEXT = {
  name: '写查询与图表',
  description: '把一句需求写成 Qua 的 SQL 查询块：统计、筛选、排行、数字卡片、柱线饼图。',
  body: `把用户的一句需求写成一个 Qua 查询块：一条 SQLite SELECT，需要画图时在下面接一段图表配置。可以用 CTE、窗口函数、子查询、UNION。

## 能查的表（只有这六张，只读，已删除的不会出现）
- blocks(id, text, name, parent_id, page_id, type, journal_date, created, modified)：一行一个块。name 是显示名，页面用页名；page_id 是所在页面；journal_date 只有日记有，形如 '2026-01-31'；created、modified 形如 '2026-01-31 08:00:00'。
- tree(ancestor_id, block_id)：任意深度的上下级，不含自己。「某页下面所有…」用它，不要写递归。
- tags(block_id, tag, tag_id)：一个块的一个标签一行。
- fields(block_id, field, value)：一个块的一个字段一行，多个值已用「、」并成一格。
- field_values(block_id, field, value)：同上，但多个值各占一行；要按值统计时用它。勾选字段的值是 1 或 0，没点过的没有这一行。
- links(from_id, to_id, kind)：from 引用了 to。

## 规矩
- 只写一条 SELECT。明细带上 b.id AS id，用户点一行就能打开；明细要写 LIMIT，默认 100。
- 列名用用户的语言起别名，不要露出英文列名。
- 一个字段一次 JOIN：JOIN fields s ON s.block_id = b.id AND s.field = '状态'。没填的用 LEFT JOIN 再判 IS NULL。
- 比大小、求平均前写 CAST(value AS REAL)；整数相除会丢小数，比例写 100.0 * a / b。
- 标签名和字段名只能用给出来的，一个字都不能改；需要的没有，就不要写代码，直接用一句话问用户。
- 今天写 :今天，形如 '2026-01-31'；今年写 substr(:今天, 1, 4)；最近 30 天写 date(:今天, '-30 days')。不要把今天的日期写死。
- 这一页写 :本页，这一块写 :本块，都是 id。
- 算式和汇总字段查不到，遇到就告诉用户。

## 结果长什么样由形状决定
- 一行全是数字 ⇒ 数字卡片，一列一张。列名末尾的括号是单位：AS "笔记总数(篇)"；单位是 % 的画成进度，并进左边那张卡，值用 0 到 100。
- 只有「名称、数量」两列 ⇒ 带占比条的表。其余 ⇒ 普通表。

## 让用户自己筛
用户想自己换条件时，写 :名字，上面会自动出现控件。空着就是不筛：(:作者 IS NULL OR a.value = :作者)。名字与字段相同就跟着字段的类型走；数字和日期的范围写 :评分起、:评分止；标签写 :标签。

## 图表
用户要图时，在 SQL 后面另起一行写 ---，再写一段 ECharts 的 JSON：
SELECT substr(created, 1, 7) AS 月份, count(*) AS 新增 FROM blocks GROUP BY 1 ORDER BY 1
---
{ "series": [{ "type": "bar" }] }
- 数据就是查询结果：第一列是名称，后面每一列对应 series 里的一项，不要自己写 data 或 dataset。
- type 只有 bar、line、pie、scatter。顶层只能写 title、legend、tooltip、grid、xAxis、yAxis、series、color、animation，多数情况只写 series 就够；不写函数、图片、链接。
- 随时间变化用 line 或 bar；比大小用 bar，名称长就加 "xAxis": { "type": "value" } 横过来；占比且不超过 6 份才用 pie。

## 交付
只给一个 \`\`\`qua-sql 代码块，不加解释。`,
} as const
