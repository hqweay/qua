# 发布到博客

把一块内容发布成 GitHub 博客的 Markdown 文章。相（Qua）官方插件（不是内置进主程序）。

安装（桌面版，任选一种）：

- **设置 → 插件 → 发现插件**：找到「Publish to blog」点安装；
- 或在「已有想装的？」里输入 `hqweay/qua-publish`（`github:` 前缀或 GitHub 链接也行）；
- 或下载 [Releases](https://github.com/hqweay/qua-publish/releases) 里的 `plugin.zip`，在「安装插件包」里选它；
- 或把整个 `qua-publish` 文件夹放进 `<Qua 数据根>/plugins/`。

插件 id 是 `qua-publish`（官方插件统一用 `qua-` 前缀）；安装后的文件夹就是 `plugins/qua-publish/`。

装好后到 **设置 → 插件** 打开开关（它要读／改笔记，并访问 `api.github.com` 与翻译接口；只装你信任的）。

## 配置

在 **设置 → 插件 → 发布到博客** 填写（都是这台电脑的设置，不随库同步）：

- **博客仓库**：owner、仓库名、分支、文章目录、站点/文章地址前缀。
- **Slug 模板**：默认 `{title}-{rand5}`；slug 是文章身份，文件名和链接都由它派生，只写 `{title}` 就不带随机数。
- **Permalink 路径模板**：默认 `/{slug}/`，只做 slug 的路径排版，支持 `{slug}`、`{date}`、`{year}`、`{month}`、`{day}`。
- **Frontmatter**：`comments` 与 `toc` 默认 `true`；日期写成 `"YYYY-MM-DD HH:mm:ss"`，更新保留原 `date`、刷新 `updated`。
- **正文 Markdown 模式**：默认按原文（正文里的 `## 标题` 不转义，直接作为标题发布）；要保字面时改成「字面文本」。
- **GitHub token**：建议 fine-grained PAT，只给目标仓库 `contents:write`。明文存在本机设置里，不要用太宽的 token。
- **图床**：跟随博客仓库，或填单独的 GitHub 仓库与图片公开地址前缀。
- **标题翻译**：中文标题用 MyMemory 翻成英文 slug；可留空 key，也可手动改 slug。

## 使用

1. 右键一块，选「插件」→「发布到博客…」，或从命令面板执行；会在居中的浮窗里打开，不占用侧栏。
2. 浮窗先显示固定骨架，数据到齐后在同一位置换成标题、slug、permalink、frontmatter、目标路径与引用的图片；可改标题与 slug，permalink 由 slug 与模板派生。按 Esc、右上角 ✕ 或点背板关闭。
3. 点「发布」：上传图片 → 写入文章（frontmatter 为 `permalink / title / date / updated / comments / toc`，有标签时再写 `tags`）→ 给块加 `已发布` 标签并写入 `github_url`、`blog_url`、`publish_date` 三个属性。本地回执只用一次 `update-block` 写入。
4. 已发布后再打开：从远端读回标题与日期，可更新或下架（下架前要再点一次确认）。更新时改 slug 会 PUT 新路径再 DELETE 旧路径；内容没变（忽略 `updated`）会跳过上传。

## 边界

- 只支持 GitHub 仓库（通过 GitHub Contents API）；`hosts` 只声明了 `api.github.com` 与翻译接口。
- 一篇文章对应一个块；当前不支持一个块同时发布到多个博客（多平台/多连接留待以后）。
- 图床不清理旧图片；下架只删文章，不删图。
- 发布面板是隔离开的网页；不碰应用界面，联网只走 `qua.fetch`。
