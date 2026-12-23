# Qua 主题模板

一套亮色主题，每个变量都写了是管什么的。

只想换颜色的话不用碰文件：应用里 **设置 → 主题 → 新建主题**，选一个背景色和一个强调色，其余颜色自动配好。自己调的主题会跟着笔记库同步。

想把主题分享给别人、一次带好几套，或者手写样式，就做成主题插件，也就是这个文件夹。

## 开始

1. 在 **设置 → 插件** 点「打开插件文件夹」，把这个文件夹复制进去，文件夹名改成你的主题名（小写字母、数字、连字符）。
2. 改 `plugin.json` 里最外层的 `id`（和文件夹名一样）和 `name`。
3. 到 **设置 → 主题** 选中它。
4. 改 `theme.css`，存盘就能看到变化。

主题插件只有样式，没有代码，所以不用授权，放进去就能选。

## 一次带几套

`themes` 里写几条就是几套，每条指一个 CSS 文件。亮色和暗色各做一套最常见：

```json
"themes": [
  { "id": "day", "name": "雨天", "variant": "light", "file": "day.css" },
  { "id": "night", "name": "雨夜", "variant": "dark", "file": "night.css" }
]
```

## 做暗色主题

`variant` 写 `dark`，颜色有两处和亮色相反：

- `--ui-surface-raised` 要比 `--ui-surface` **亮**一点。暗底上看不见影子，菜单靠亮一点才浮得起来。
- `--ui-border` 要比底色**亮**。取更暗的颜色，线就看不见了。

## 分享给别人

把文件夹压缩成 zip，或者放到 GitHub 上让别人点 Download ZIP。对方在「设置 → 插件 → 安装插件包」里选它；想接着改的，在「设置 → 主题 → 导入」里选它。

完整文档：Qua 仓库里的 `docs/主题开发.md`。

---

**English**: A light theme with every variable explained, packaged as a plugin with no code. Copy the folder into the plugins folder, change `id` and `name` in `plugin.json`, pick it under Settings → Themes, then edit `theme.css`; changes apply when you save. For a dark theme set `variant` to `dark`, and make raised surfaces and borders lighter than the background.
