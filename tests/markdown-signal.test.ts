/**
 * **纯文本是不是 Markdown 文档**（默认粘贴路由判据）的矩阵：
 * 正例是「同一语法被多行反复演示」的文档，反例是行形撞形但不是文档的载荷
 * （代码、脚本、diff）与刻意收窄的弱信号形状（单家族散文）。
 * 无标记的缩进短语单独判定，不能按 Markdown 段落解析。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { pasteDocumentSignal, markdownInlineSignal } from '../src/core/markdown/signal.ts'

const yes = (name: string, text: string) =>
  test(`正例：${name}`, () => assert.equal(pasteDocumentSignal(text), 'markdown', name))
const no = (name: string, text: string) =>
  test(`反例：${name}`, () => assert.equal(pasteDocumentSignal(text), null, name))

yes('AI 纯文本答案（标题＋列表＋围栏）', '## 结论\n\n先说要点如下，细节在后面展开。\n\n- 第一点说明\n- 第二点说明\n\n```ts\nconst x = 1\n```')
yes('标题＋平铺列表成串', '# 计划\n这里是正文说明文字，交代背景情况。\n- 买菜\n- 做饭\n- 写代码')
yes('缩进列表成树', '- 一级事项\n  - 二级事项\n    - 三级事项\n  - 第二个二级')
test('纯缩进大纲单独路由', () => {
  assert.equal(pasteDocumentSignal('项目调研\n  访谈用户\n  整理纪要\n    归纳结论\n执行落地'), 'indent')
})
yes('引文行成串', '> 第一句引文在这里\n> 第二句引文在这里\n> 第三句引文在这里')
yes('多家族小样本（标题＋引文＋列表各一，信号行满三）', '# 标题\n> 有一段引文在这里说明\n- 一个列表项在这里')
yes('CRLF 换行', '# 计划\r\n- 买菜\r\n- 做饭\r\n- 写代码\r\n')
yes('块级公式独占一段（$$…$$）', '$$\nE=mc^2\n$$')
yes('单行块级公式（$$…$$）', '$$E=mc^2$$')
yes('围栏成对即成立（哪怕只有代码）', '```\nconst answer = 42\n```')
// 已知误判类：内容本身在讲 Markdown 的文本会被判为文档，靠「以纯文本粘贴」逃生——行为钉住，不假装解决
yes('（已知误判类）Markdown 教程文本', '# 标题这样写\n\n正文里也可以写列表：\n\n- 列表项一\n- 列表项二\n\n```md\n# 示例\n```')

no('Python 片段（# 注释＋块缩进）', '# 用户模型\n# 校验逻辑\nclass User:\n    def __init__(self):\n        self.name = name\n        return self')
no('shell 脚本（# 注释＋命令块）', '# 安装依赖\n# 启动服务\nif [ -f .env ]; then\n    echo loading\n    export PORT=8080\nfi\nsudo systemctl restart app')
no('unified diff（增删行不是列表行）', '--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,2 +1,3 @@\n-const oldValue = compute()\n+const newValue = compute()\n 这是一行上下文内容')
yes('首行标题加段落的散文（标题位在首行即文档信号）', '# 标题\n\n这是一段完整的正文，用来说明情况并给出结论。\n\n另一段正文继续补充细节与背景。')
yes('两个标题加段落（首行是标题）', '# 一节\n正文一节的内容说明在这里。\n# 二节\n正文二节的内容说明在这里。')
yes('英文首行标题加一段散文', '# Title\nThis paragraph has several ordinary words in it for prose.')
no('首行井号注释加代码体（代码占比否决）', '# 使用说明\nconst x = computeValue(a, b)\nreturn x * 2')
yes('单行整段即标题（中文）', '# 下面我将论证 AI 有感情')
yes('单行整段即标题（英文短标题）', '# Title')
no('单行 #include（无空白不是标题行）', '#include <stdio.h>')
no('单行井号标签（无空白不是标题行）', '#日常随记')
yes('三标题加段落的散文（信号行满三且全散文行）', '# 一节标题\n正文一节的内容在这里详细说明。\n# 二节标题\n正文二节的内容在这里详细说明。\n# 三节标题\n正文三节的内容在这里详细说明。')
no('JSDoc 块注释加函数（注释星号行不冒充列表）', '/**\n * 渲染列表的入口函数（`renderList` 在这里）\n * @param items 输入的条目列表\n */\nexport function renderList() {\n  return items.map((x) => x.name)\n}')
no('井号开头的标签行不是标题', '#日常随记\n普通正文一行在这里继续说明。')
no('单个列表项', '- 只有一项\n正文说明一行在这里补充内容。')
no('未闭合的围栏（截断的复制）', '```\ncode_line_one\ncode_line_two')
no('普通散文（行中比较号与负号不是记号）', 'a > b 所以结论成立\n-5 度的天气今天很冷\n正文继续正常书写下去。')
no('空与纯空白', '  \n\n   ')
no('单个词', 'hello')

const yesInline = (name: string, text: string) =>
  test(`行内正例：${name}`, () => assert.equal(markdownInlineSignal(text), true, name))
const noInline = (name: string, text: string) =>
  test(`行内反例：${name}`, () => assert.equal(markdownInlineSignal(text), false, name))

yesInline('行内公式（含等号）', '结果为 $E=mc^2$。')
yesInline('整段即一枚行内公式', '$E=mc^2$')
yesInline('整段即一枚加粗', '**嘎嘎**')
yesInline('句中加粗', '这是**加粗**的文字说明在这里。')
yesInline('删除线成对', '这一行~~先删掉~~再改的内容。')
yesInline('行内代码成对', '用 `npm install` 安装依赖之后再启动。')
yesInline('Markdown 链接', '官网 [示例站](https://example.com) 在这里。')
yesInline('单星斜体成对', '文字 *重点* 二字在这里。')
yesInline('下划线斜体成对（词界外）', '文字 _重点_ 二字在这里。')

noInline('未闭合行内公式', '结果是 $E=mc^2')
noInline('乘法单星（记号后跟空白不成对）', '结果是 3 * 4 = 12 constants')
noInline('幂运算双星只有一处不成对', 'value = 2**3')
noInline('蛇形命名的下划线贴着词', '变量 a_b_c 的值在这里说明。')
noInline('代码行（模板字面量在代码行里）', 'const s = `hello ${name}`')
noInline('等号代码行里的一对星号', 'x = a**b**c 这一行是代码')
noInline('病理：星号成串无有效闭合（空格在闭合前）', '**a '.repeat(20000))
noInline('单行块注释里的行内代码记号', '/** 渲染 `foo` 的入口说明文字 */')
noInline('行注释里的行内代码记号', '// 用 `foo` 渲染列表项的说明')
