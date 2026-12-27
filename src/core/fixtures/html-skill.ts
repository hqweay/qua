/** 写 HTML 小工具的技能正文（内容数据）：块上的「让 AI 写」与助手里的 `/` 技能用的是同一份 */
const OUTPUT = '只给一个 ```qua-html 代码块，不加解释。'

export const HTML_SKILL_TEXT = {
  name: '写小工具',
  description: '把一句需求写成 Qua 的 HTML 小工具块：看板、倒计时、计算器、互动图形。',
  body: `把用户的一句需求写成一个 Qua 小工具：一段 HTML，样式写在 <style> 里，脚本写在 <script> 里。只写 <body> 里面的内容，不写 <html>、<head>。

## 能做什么
- await qua.query(sql, { 名字: 值 })：查笔记库，返回对象数组，键是列名。SQL 的写法与查询块相同；要传的值写成 :名字，不要把字符串拼进 SQL。最多回 500 行。
- qua.open(id)：打开一个块，id 来自查询结果。
- qua.onChange(fn)：笔记变了会叫 fn，用来重新查一遍。

## 做不到的，不要写
- 不能联网：不引用外部脚本、样式、字体和图片，不用 fetch。要图形就用 SVG、canvas 或 CSS 画。
- 不能改笔记，也不能保存：没有 localStorage，关掉就还原。用户要保存，直接用一句话说明做不到，不写代码。
- 没有 alert、confirm 和弹窗。

## 外观
- 颜色只用这些变量，深浅色会自己跟着变：--ui-surface、--ui-surface-raised、--ui-text、--ui-text-secondary、--ui-text-tertiary、--ui-border、--ui-border-subtle、--ui-accent。
- 安静、留白多：细边框、6px 圆角、不加阴影和渐变；大数字 24px 半粗，标签用次要文字色。
- 宽度会变，用 flex 或 grid 自适应，不写死宽度；高度随内容，不要用 100vh。
- 笔记里的文字放进页面用 textContent，不要拼进 innerHTML。
- 查询出错或没有数据时，在页面里说一句，不要留白。

## 交付
${OUTPUT}`,
  output: OUTPUT,
} as const
