# 应用数据目录（`userData`）

这个目录里放**运行时才产生的、不属于源码的东西**。它**不在** app 包内、卸载 app 不会删掉它。

绝对路径（macOS）：`~/Library/Application Support/net.leay.qua/`

> ⚠️ 目录名用的是 **appId `net.leay.qua`（全英文）**，不是中文显示名「相」。
> Electron 默认拿 `productName` 当数据目录名，中文会变成
> `~/Library/Application Support/相/` —— 中文路径在脚本、日志、备份工具里到处是坑，
> 所以主进程在 `whenReady` 之前**显式** `app.setPath('userData', <appData>/net.leay.qua)`。

## 六个子目录

| 目录 | 用途 | 现状 |
|---|---|---|
| `kb/` | 预留：**库本体不在这里** | 空目录（库在「文稿/Qua/repos/」下按库名命名的目录，见 `kb/README.md`） |
| `logs/` | 应用日志、崩溃转储（`logs/crashes/`） | 已接：`app.setPath('logs')` 指到这里 |
| `cache/` | 可随时删除的缓存 | 已接：更新检查缓存 `update-check.json` |
| `plugins/` | 插件宿主落盘的位置（每个插件一个子目录） | 预留空目录，尚无写入者 |
| `backups/` | 预留 | 空目录；**库的快照住在库目录自己的 `backups/` 下**，不在这里 |
| `tmp/` | 临时文件（导入中间产物等） | 预留空目录，尚无写入者 |

## 这个目录里还有（不在六个子目录内）

| 路径 | 放什么 | 能不能删 |
|---|---|---|
| `window-state.json` | 窗口位置与尺寸 | 能（下次打开回默认） |
| `sync-keychain.json` | 同步用的库钥匙与 S3 密钥（经系统钥匙串加密，按库 id 分开） | **别删**：删了要凭恢复码或导出的密钥重新解锁 |
| `diagnostics/` | 诊断飞行记录（`history.jsonl`；只记事件形状与计数，AI 运行只记封闭枚举摘要，不记提示词/输出/路径/密钥） | 能（只影响排障信息） |
| `Local Storage/` | 设备偏好（主题、语言、键位、最近使用…，键 `qua.device`） | 能，但等于重置这台机器的偏好 |

**库本体不在这里**：桌面版的每个库是「文稿/Qua/repos/」下按库名命名的目录
（`library.json` ＋ `qua.db` ＋ `assets/` ＋ `backups/`），「文稿/Qua/app.json」记库列表。
拷走一个库目录＝连图一起带走；拷走这个 `userData` 目录只带走这台机器的偏好、钥匙与日志。

本文件与 `kb/README.md` **只在文件不存在时才写入**，你自己改过的内容不会被覆盖。
