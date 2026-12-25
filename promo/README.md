# 相 Qua · 去湖边看日出

30 秒横屏短片，1920 × 1080，30 fps。画面用 Canvas 2D 逐帧绘制。片中界面是简化的功能示意，内容为虚构的周末计划。

## 播放与导出

直接用桌面版 Chrome 或 Edge 打开 `index.html`。点击播放，空格暂停或继续。使用本机中文字体，优先选择思源宋体和思源黑体对应的 Noto Serif SC 与 Noto Sans SC。不同电脑上的字形可能略有差异。

在 Qua 仓库里使用 Node 26、已有的 `playwright-core`、Chromium 和 PATH 中的 FFmpeg。从仓库根目录运行下面的命令。若需要指定本机浏览器，可将环境变量 `QUA_CHROME` 设为可执行文件的绝对路径。

```sh
node promo/render.mjs
node promo/render.mjs 2.92 9.2 15.45 24.7 29
```

第一条命令生成 `promo/dist/Qua-30s.mp4`，第二条按给定秒数导出 JPG 预览。重新导出会覆盖同名产物。

## 修改短片

- `paint.js` 提供绘制、字体、颜色、纸张纹理和缓动函数。
- `lake.js` 绘制湖面、山林、飞鸟和小船。固定随机种子让相同时间点的细节一致。
- `film.js` 的 `frame(t)` 以秒为单位定位。日记和行程单共用 `note(t)`，大纲与导图共用 `packing`，字幕时间在 `cues`。
- `mix.m4a` 是成片立体声混音。普通话男声、器乐、湖边与雨声、桌面操作声由 Sound 生成，经过剪辑、配乐变速、音量调整及淡入淡出。预览跟随音轨时钟，导出直接封装同一音轨。
