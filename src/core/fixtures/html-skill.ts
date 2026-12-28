/** 写 HTML 块的技能正文（内容数据）：块上的「让 AI 写」与助手里的 `/` 技能用的是同一份 */
const OUTPUT = '只给一个 ```qua-html 代码块，不加解释。'

export const HTML_SKILL_TEXT = {
  name: '写 HTML 块',
  description: '把一句需求写成 Qua 的 HTML 块：看板、倒计时、计算器、互动图形。',
  body: `把用户的一句需求写成一个 Qua HTML 块：一段 HTML，样式写在 <style> 里，脚本写在 <script> 里。只写 <body> 里面的内容，不写 <html>、<head>。页面跑在 iframe 里，脚本可以访问下面的 window.qua。

## 能做什么
- await qua.query(sql, { 名字: 值 })：查笔记库，返回对象数组，键是列名。SQL 的写法与查询块相同；要传的值写成 :名字，不要把字符串拼进 SQL。最多回 500 行。
- await qua.read(id)：读一个块的对象（id、content、props 等）；id 来自查询结果或当前页面参数。
- await qua.open(id)：打开一个块；await qua.openUrl(url)：用系统浏览器打开完整的 http(s) 地址（不能写相对路径）。
- await qua.toast(text, 'info' | 'ok' | 'warn')：弹应用原生提示。
- await qua.run(命令名, 对象参数)：调用应用的一条已注册命令（例如 core.editor/insert-block），写入走正常的事务与撤销。
- await qua.fetch(url, init)：由主进程代发 HTTP 请求（不受 CORS 限制）；url 必须是完整的 http(s) 地址（可带路径与 ?查询参数，不能写 /api 这类相对路径），例如 await qua.fetch('https://api.example.com/items?limit=10')。返回 { ok, status, statusText, headers, text, truncated }；init 支持 method、headers、body（字符串）。解析 JSON 用 JSON.parse(r.text)。
- qua.clipboard.readText() / qua.clipboard.writeText(text)。
- qua.storage.get(key, fallback) / qua.storage.set(key, value) / qua.storage.remove(key)：这个块在本机的 JSON 键值存储，重开还在。
- qua.onChange(fn)：笔记变了会叫 fn，用来重新查一遍；qua.onTheme(fn)：主题变了会叫 fn（颜色变量已自动更新）。

## 外观
- 页面自动继承应用的 --ui-* 变量，深浅色会自己跟着变：--ui-surface、--ui-surface-raised、--ui-surface-sunken、--ui-canvas、--ui-text、--ui-text-secondary、--ui-text-tertiary、--ui-border、--ui-border-subtle、--ui-accent、--ui-accent-soft、--ui-radius-md、--ui-radius-lg、--ui-gap-1..5、--ui-fs-xs/sm/md、--ui-font-body、--ui-line-h。
- 按钮、输入框、表格、.ui-card、.ui-muted 已有原生基础样式，直接用这些标签/类就会和 Qua 一致。
- 安静、留白多：细边框、6px 圆角、不加阴影和渐变；大数字 24px 半粗，标签用次要文字色。
- 宽度会变，用 flex 或 grid 自适应，不写死宽度；高度随内容，不要用 100vh，也不要给 body 设固定高度。
- 笔记里的文字放进页面用 textContent，不要拼进 innerHTML。
- 查询出错或没有数据时，在页面里说一句，不要留白。

## 交付
${OUTPUT}`,
  output: OUTPUT,
} as const
