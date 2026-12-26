# Qua 插件模板

一个能直接用的小插件「稍后看」：右键把内容收进来，在侧栏里翻看，看完打勾。照着改成你自己的。

不用装任何工具，也不用打包，改完存盘就生效。

## 开始

**在应用里**：设置 → 插件 → 新建插件。会放一份改好名字的模板并直接打开，点「打开插件文件夹」就能看到文件。

**手动**：把这个文件夹复制到 `文档\Qua\plugins\` 下，改掉文件夹名和 `plugin.json` 里的 `id`，在里面放一个空文件 `.dev`，再到设置里打开开关。

以后改完文件存盘就生效。`.dev` 的意思是“这是我自己在改的”；没有它，文件一变插件就会停下来等确认。

## 每个文件是什么

| 文件 | 作用 |
|---|---|
| `plugin.json` | 名字、版本、要哪些权限、有哪些面板和设置项 |
| `index.js` | 命令、右键菜单、斜杠命令 |
| `panel.html` `panel.css` `panel.js` | 隔离面板，可以进侧栏卡，也可以用浮窗打开 |
| `qua.d.ts` | 接口说明。用 VS Code 打开文件夹，写代码时会有提示，写错会划线 |
| `AGENTS.md` | 给 AI 看的开发说明 |

不需要面板：删掉三个 `panel` 文件、`plugin.json` 里的 `panels`，以及 `index.js` 里打开面板的那条命令。

用户在 **设置 → 插件 → 斜杠菜单与右键菜单** 里可以隐藏你登记的斜杠/右键项，或调整同组内的先后（只影响这台电脑）。

## 先改这几处

1. `plugin.json`：`id`（小写字母、数字、连字符）、`name`、`description`、`author`、`icon`（[Lucide](https://lucide.dev/icons/) 图标名前面加 `lucide:`）。
2. `permissions` 只留用得到的。用户启用前会看到这一项。
3. `index.js` 里用不上的段落整段删掉。

## 让 AI 来写

用 Claude Code、Codex 之类的工具打开这个文件夹，把【】里换成你的需求：

> 请先读 AGENTS.md。我想做一个插件：【右键一块内容，把它翻译成英文加在下面】。先告诉我要哪些权限、会改动哪些内容，我同意后再写。写完告诉我怎么试。

## 分享给别人

把整个文件夹压缩成 zip，对方在「设置 → 插件 → 安装插件包」里选它。放在 GitHub 上也行，页面上的 Download ZIP 下载下来就能装。

文件名只能用英文字母、数字、`.`、`-`、`_`，不能有空格和中文，否则装不上。

完整文档：Qua 仓库里的 `docs/插件开发.md`。

---

**English**: This is a working plugin you can copy and change. No build step. In the app, choose Settings → Plugins → New plugin, then edit the files; changes apply when you save. All methods are typed in `qua.d.ts`. To share it, zip the folder.
