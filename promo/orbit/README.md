# 相 Qua · 从一行字，到一场流星雨

60 秒横屏动画。使用 WebGL 2、GLSL 和 Canvas 绘制，音频为混好的立体声音轨。日记、镜像、大纲、思维导图和画廊按短片节奏简化，人物和行程为虚构示例。

## 播放

双击 `index.html`，用开启硬件加速的桌面版 Chrome 或 Edge 播放。空格播放或暂停，左右方向键前后跳两秒。实时版跟随音频时钟，实际帧率取决于设备。导出的 MP4 固定为每秒 60 帧。

## 导出

在 Qua 仓库中使用 Node 26、现有的 `playwright-core`、Chromium 和 PATH 中的 FFmpeg。可用 `QUA_CHROME` 指定 Chromium 可执行文件。Windows 上的成片使用 Noto Sans SC、Noto Serif SC、Georgia 和 Cascadia Mono。其他字体的字宽可能不同。

```sh
node promo/orbit/render.mjs
node promo/orbit/render.mjs --4k
node promo/orbit/render.mjs 5.3 17.8 28.32 34.45 49.04 59.7
```

默认导出 1080p，使用 libx264。4K 模式以双倍宽高重新绘制各图层，编码需要支持 H.264 NVENC 的 NVIDIA 显卡和 FFmpeg。带时间参数时只输出对应秒数的 JPG。输出保存在同级 `dist` 下，重复执行会覆盖同名文件。

## 画面和声音

- `story.js` 负责分镜、字幕和镜头运动。时间参数以秒为单位。两张笔记的出发时间共用 `hour(t)`，拍摄清单的两种视图共用 `gear`。
- `space.js` 生成银河、日食、山脊、极光和流星。`optics.js` 负责玻璃、分解方块和光圈。`flow.js` 绘制粒子轨迹。
- `stage.js` 负责透视投影、图层合成、色彩和辉光。`type.js` 将字标、文字和几何图形绘制为纹理。
- `mix.m4a` 是最终混音。Sound 生成普通话男声、原创器乐和音效。使用同一音色的不同录音剪接，局部调整音高、语音动态和配乐音量。渲染脚本直接封装音轨。
