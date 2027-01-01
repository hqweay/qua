# ELECTRON 备忘 —— 桌面软件（`相` / `Qua`）升格过程中踩到的一切

> 环境：macOS 26.1（build 26A428，`sw_vers` 报 ProductVersion 27.0）、
> arm64、系统 node **v26.7.0**、pnpm 11.8.0、**Electron 44.9.0**（Chromium 152.0.7977.167 / Node 24.22.0 / V8 15.2）。
> 本目录是 Electron 桌面软件（显示名「相」，英文名 Qua）。
>
> 所有「实测」都来自 `pnpm check:electron`（真 Electron、真按键，10/10）与 `pnpm check:bundle`
> （打出来的 `相.app`，4/4）；证据原文在 `.cache/etest/electron-smoke.log`（每次跑覆盖）。
> **凡是当前环境测不出来的，下面都单独标了「未验证」。**

---

## 0. 壳的形状（一句话）

```
electron/main.ts     窗口 / 菜单 / 生命周期 / 数据目录 / 壳 IPC 转发与库宿主 fork
electron/kernel.ts   每库一个库宿主（独立 Node，本地 socket）：权威模型、事务、撤销、派生/FTS、机器网关
electron/library/    一库一窗、注册表、窗口生命周期；壳面 IPC 只按 sender 路由并转给宿主
electron/lan-server.ts  局域网 HTTP/SSE 网关（默认关）：配对会话、静态页、按库转发宿主协议
electron/preload.ts  最小面：kb.kernel.attach() + qua.*（壳面能力与关闭握手）
src/**               编辑器、命令表、绑定表、渲染；库读写经宿主端口（浏览器仍是 IndexedDB/localStorage）
```

主进程不解释块语义、不直接打开库文件；库状态由每库唯一库宿主持有。窗口通过主进程 bridge 接本库宿主 socket，机器接口按请求库（缺省 lastOpenedId）转发到同一宿主。

### 0.1 壳的技术要点

- **库宿主已落地**：每库一个独立 Node 宿主（`dist-electron/kernel.cjs`，App 用 `utilityProcess.fork` 拉起，CLI 可拉起同一入口），只监听本地 socket；主进程/窗口/机器接口都是 socket 客户端，窗口经主进程 bridge 接入，端口协议不变。
- **窗口尺寸/位置记忆**：`<userData>/window-state.json`（400ms 防抖，记 `getNormalBounds()`）。
- **菜单是中文的**，按 macOS 规范：`相 / 文件(关闭窗口 ⇧⌘W) / 编辑 / 视图 / 窗口(最小化 ⌘M)`；
  dev 下多「重新加载 / 开发者工具」，打包后自动消失。
- **数据目录**（**显式钉死，不许出现中文路径**）：
  ```
  ~/Library/Application Support/net.leay.qua/{kb,logs,cache,plugins,backups,tmp}/
  ```
  Electron 默认会拿 `productName`（中文「相」）当目录名 ⇒ 会变成 `~/Library/Application Support/相/`。
  所以 `main.ts` 在 `whenReady` 之前 `app.setName('qua')` ＋ `app.setPath('userData', join(app.getPath('appData'), 'net.leay.qua'))`。
  两份 README（根目录 / `kb/`）说明每个子目录的用途，**只在文件不存在时写**，不覆盖用户改过的内容。
- **首次打开**（没签名没公证，本地自用）：**右键 → 打开 → 打开**；或
  `xattr -dr com.apple.quarantine "<...>/相.app"`。本机自己 build 的产物一般可直接双击。
- **持久化：桌面版是每个库目录里的 `qua.db`**（SQLite，每库唯一的库宿主进程单写者，WAL）。块拆成行
  （`Block`／`BlockProperty`／`BlockAlias`／`BlockList`），一次编辑只写动过的那几块。
  浏览器端（含在线演示）仍是 `localStorage`；桌面壳里它只装设备偏好（键 `qua.device`），
  落在 `<userData>/Local Storage/leveldb/`。
  编码只有一份定义（`src/core/storage/db-rows.ts`）；库宿主只执行 core 定义的纯计划（具名 SQL / 派生写计划）。
  ⇒ 「一个块长成哪几行」要改，只改编码层；别在壳里写块语义。
- 壳级硬化：`contextIsolation: true` ＋ `nodeIntegration: false` ＋ `sandbox: true`；
  导航与新窗一律禁（外链交给系统浏览器）；单实例锁。

---

## ① Electron 与 Chrome 的行为差异

### 1.1 IME / 中文输入

**结论：在 Electron 里，中文 IME 走的是和 Chrome 同一套 Chromium 输入管线；本仓那套「组合期守卫」在 Electron 下照样成立。**

实测（`E6`，用 CDP 的 `Input.imeSetComposition` / `Input.insertText` 打进**真 Chromium 的输入管线**，
不是手搓 DOM 事件）——目标块文本 `与 ￼ 同源；…`，行内原子锚点 `[2,3)`：

| 步骤 | 原子上**左**侧（caret=2） | 原子上**右**侧（caret=3→5） |
|---|---|---|
| 组合中（预编辑 `zhongwen`） | `composing=true`，seq=`start,update`，**模型含预编辑串=true**，DOM 含=true，原子数 3 | 同左 |
| 候选**取消**（清空预编辑） | `composing=false`，模型残留 `zhongwen=false`，**原子锚点仍 `[2,3)`** | 同上，锚点仍 `[4,5)` |
| 提交「中文」 | 块文本 `与 中文￼ 同源；…`，**原子右移 2 格到 `[4,5)`** | 块文本 `与 中文￼中文 同源；…`，**原子纹丝不动 `[4,5)`** |

- `compositionstart / compositionupdate / compositionend` 三个事件**都到 renderer**，`probe.isComposing` 按预期翻转。
- **Esc 取消候选 ⇒ 模型零残留**（`zhongwen` 不留；这条正是「两段式」要的回头账，见 ③④）。
- 原子区间宽度**恒为 1 格**、原子总数不变、DOM 里 `.atom` 元素恒为 1 个。

**⚠️ 一条容易搞错的事实（顺手挖出来的）：DOM 里没有、模型里也没有「占位符字符」。**
行内原子在 DOM 里是 `<span class="atom" contenteditable="false">⇢[[标签]]</span>`，
在模型里是**序列里不可分的一枚**（没有字符代表它）。
「原子占 1 格」只是**读数口径**：`offsetIn`／`nodeLen` 把那个元素算作 1，
所以光标与选区用的块内偏移与 DOM 一致，而序列本身不需要任何替身字符。
所以「IME 在原子两侧连打」在实现层其实是「**在一个 `contenteditable=false` 的 inline 元素两侧连打**」——
这恰恰是 Chromium 的 IME 更容易出问题的那一种布局，而它是通的。

**未验证**：当前环境拿不到 macOS 的系统输入法（无法激活拼音候选窗），
所以**假名/拼音候选窗的 UI 行为、以及真实系统 IME 的 `Esc` 按键**没有端到端跑过。
上面的组合期语义是通过 Chromium 官方的 IME 输入通道（CDP `Input.imeSetComposition`）打的，
**是被测浏览器真在处理组合，不是我们伪造 DOM 事件**；但「候选窗」本身是 OS 画的，不在 renderer 里。

### 1.2 快捷键

| | Chrome（浏览器标签页） | Electron（这个 app） |
|---|---|---|
| `⌘P` | **打印**（浏览器接管） | 本 app 的**命令面板**（绑定表里 `mod+p`）；全文搜索在 `⌘K`。Electron 里没有打印这个默认动作 |
| `⌘R` / `⇧⌘R` | 刷新 | **dev 才有**（菜单里 `role: reload/forceReload`）；打包后菜单里没有这两项 |
| `⌥⌘I` / `F12` | 无（或打开浏览器 devtools） | 开发者工具；`F12` 还额外挂了 `before-input-event`（不依赖菜单） |
| `⌘+` / `⌘-` / `⌘0` | 浏览器缩放整页 | 同样缩放整页（`webContents.setZoomFactor`）——实测 `zoomFactor=1.5` 时 `innerWidth 1400→933`、`devicePixelRatio=2` |
| `⌘W` | 关标签页 | **关当前页签**（`core.tab/close`，`mod+w`）；最后一张页签走今日兜底，不关窗口 |
| `⇧⌘W` | 关窗口 | 文件 › 关闭窗口（`role: close`，显式 `accelerator: CommandOrControl+Shift+W`；macOS 窗口关了 app 留在 Dock） |
| `⌘Q` / `⌘H` / `⌘M` | 无 | `role: quit/hide/minimize`，键等价物由 NSMenu 注册 |
| `⌘F` | 浏览器查找栏 | **页内查找**（`core.find/open`，排除 `codeEditorFocus`：代码块里归 CM6 块内搜索；见 ③②）；整库全文搜索在 `⌘K` |
| `⌘A` | 全选页面 | 编辑器聚焦时绑到 `core.editor/select-all`（见 ③①）；失焦时落给原生全选 |
| `⌘Z` | 浏览器无所谓 | 菜单**不放** `role: undo/redo`；撤销／重做只走 renderer 的 `core.history/undo|redo`，见下面 1.2.1 |

#### 1.2.1 旧冲突已收口：菜单不放 `role: undo/redo`，`⌘Z` 只走 app 自己的栈

macOS 上 NSMenu 的键等价物先于 web contents 处理。菜单若注册 `role: undo/redo`，`⌘Z` 就会落进
contenteditable 的原生文本撤销栈——那个栈不懂块结构（拆块／缩进／行内原子都会被打散），
与 app 自己按事务记「动过哪几块」的 `core.history/undo|redo` 是两套。

**现在的形状**：`main.ts` 的「编辑」菜单刻意不注册这两项，`⌘Z` / `⇧⌘Z` 由 renderer 的绑定表
→ `core.history/undo|redo` → 模型快照栈单独接管。
代价（诚实登记）：菜单栏「编辑」里不再显示撤销／重做两项——这是取舍，不是漏配。

> 边界：没有用真实系统按键复验冲突本身（注入按键受系统权限限制），
> 结论来自菜单键等价物的实测 ＋ macOS 的 NSMenu 优先顺序 ＋ 现在源码里 role 缺席。

#### 1.2.2 老板键（`globalShortcut`）

- 控制器在 `electron/boss-key.ts`（注入 `globalShortcut` 与 `BrowserWindow.getAllWindows`），纯判据与窗口切换计划在
  `src/core/infra/boss-key.ts`。`electron/main.ts` 在 `whenReady` 之后由 renderer 经 `qua:boss-key/set` 按设备偏好
  `prefs.bossKey` 注册；换键**先注册新键、成功后才注销旧键**，失败保留旧键并回 `{ ok: false, reason }` + toast
  （不静默）；启动注册失败时设置面也会把当前键标成「未生效」。
  `before-quit`、`window-all-closed`、`will-quit` 都会注销，避免退出/关窗后残留全局键。
- 默认 canonical 键形 `mod+alt+b` → Electron 加速键 `CommandOrControl+Alt+B`（macOS `⌘⌥B`，Windows/Linux `Ctrl+Alt+B`）；
  设置面在「快捷键」页顶部「全局快捷键」一行可改键（设备偏好，不进库、不参与同步），网页版没有这条桥。
- 隐藏只对**当时可见**的窗口调 `hide()`（不销毁窗口，250ms 落盘防抖与关窗握手不受影响），再按一次对快照里的窗口
  `restore()`（若最小化）/`show()`/`focus()`，聚焦原焦点窗口；原先最小化的窗口保持不动。`second-instance` 与 macOS
  `activate` 会先恢复老板键藏起来的窗口，不另开新窗。
- 证据强度：键位归一/合法性、加速键转换、窗口隐藏恢复计划、控制器换键/失败保留/注销/`revealHidden` 由
  `tests/boss-key.test.ts` 纯逻辑单测覆盖（本分支环境 `node --test tests/boss-key.test.ts` 已跑通 11/11）。
  `checks/electron-smoke.mjs` 的 **E3h** 在真 Electron 里验 IPC 回执与 `globalShortcut.isRegistered` 一致、换键注销旧键、
  隔离运行挂的 `__quaBossKey.toggle()` 触发后窗口 `isVisible()` 翻转且窗口数不变（**已在本机 Electron 跑通 E3h**：
  首次注册与换键成功、保留键被拒、隐藏/恢复可见性翻转且窗口数不变、注销后无残留注册）。
- **未验证（真机手动验收）**：系统级热键注入（需在 Windows 真机手动按 `Ctrl+Alt+B` 并从别的应用焦点切回）、
  Windows 某些 AltGr 布局上 `Ctrl+Alt+B` 的可用性、macOS Dock/菜单栏显隐体验。手动步骤：
  1. `pnpm dev`（或安装包）打开两个库窗口，焦点停在任一窗口的正文，点别的应用让 Qua 退到后台；
  2. 按 `Ctrl+Alt+B`（macOS `⌘⌥B`）⇒ 两个窗口都应从任务栏/桌面消失，进程不退出；
  3. 再按一次 ⇒ 两个窗口恢复，焦点回到第 1 步聚焦的那扇；把其中一个窗口先最小化再试，最小化的那个应保持最小化；
  4. 隐藏前打一句字不等 250ms 防抖，按老板键隐藏再恢复/关窗重开，刚打的字应在；
  5. 设置 → 快捷键 → 全局快捷键：捕获新组合（如 `Ctrl+Alt+Shift+B`）⇒ 旧键立刻失效、新键在后台生效；
     按保留键（如 `Ctrl+Q`）应提示拒绝；选一个被其他程序占用的组合，应弹 toast 说明未能注册、行内保持旧键
     （若启动时就注册失败，该行显示「当前键未生效」）。

### 1.3 菜单

- 中文菜单**能建**：`相 / 文件 / 编辑 / 视图 / 窗口` 都是自己 `buildFromTemplate` 的（不用 `role: 'appMenu'` 那套英文默认）。
- **首项标题在 macOS 上不由 `label` 决定**：macOS 永远拿 bundle 的 `CFBundleName` 当应用菜单标题。
  所以打包后显示「相」（`Info.plist` 的 `CFBundleName=相`），而**dev 下显示的是「Electron」**（跑的是 Electron 自己的 bundle）——
  这不是 bug，是 dev 与打包的固有差别。
- `role` 的**默认加速键字符串写法不统一**（实测）：多数是 `CommandOrControl+Q/W/M`，
  而 `hide` 直接给 `Command+H`、`hideOthers` 给 `Command+Alt+H`、`pasteAndMatchStyle` 给 `Cmd+Option+Shift+V`。
  在 macOS 上 `CommandOrControl` 就是 ⌘，两种写法都对；但**写断言时别把字符串形状写死**（踩过）。
- **实测坑：对 `role` 建出来的菜单项调 `item.click()` 不会执行任何动作**（Electron 44）。
  `item.click()`、`item.click({}, win, win.webContents)` 都试过，`isMinimized` 纹丝不动；
  而 `win.minimize()` 立刻有效。⇒ **验「菜单动作」不能靠 `item.click()`**，只能靠
  「role 名 + 注册给 NSMenu 的键等价物」（这两样能验）＋「role 背后的窗口 API 有效」（这也验了）。
- 视觉项：dev 模式菜单里多「重新加载 / 强制重新加载 / 开发者工具」三项，打包后自动消失（`buildMenu()` 里按 `DEV_URL` 分支）。

### 1.4 滚动

- Chormium 的滚动本身没差别；**差别在「谁在滚动」这件事上会变**：
  浏览器里可能是 `window` 滚，Electron 的窗口里同样是 `#scroll` 这个内层容器滚，**没变**。
- 实测（`E7`）：窗口 760×560 → 1400×900，`innerWidth` 与 `#editor` 宽度都跟着变，**没有横向溢出**；
  浏览器里那套「滚动容器是谁」的假设在 Electron 下**原样成立**（因为 CSS 没变、`html/body` 也没变）。
- 真正会变的是**滚动条外观**：macOS 的 overlay 滚动条在 app 里默认也是 overlay，
  但「滚动时是否显示滚动条」由「系统设置 → 外观 → 显示滚动条」决定，浏览器与 app 读的是同一个系统设置 ⇒ 无差别。

### 1.5 深色模式（**一个反直觉的负结论**）

- **app 根本不跟随系统**：`grep -rn "prefers-color-scheme" src/` **零命中**；
  主题来自 `prefs().theme`（默认 `light`），由 `applyChrome()` 写 `body[data-theme]`。
  实测强制 `nativeTheme.themeSource='dark'` 后 `body[data-theme]` 仍是 `light`、背景仍是 `rgb(255,255,255)`。
  ⇒ **这是代码事实，不是环境问题。**
- **未验证**：「Electron 里 `prefers-color-scheme` 是否跟随系统」——当前环境**测不出来**：
  `nativeTheme.shouldUseDarkColors` 变成 `true` 了，但**连新开的 `about:blank` 窗口**的
  `matchMedia('(prefers-color-scheme: dark)')` 都还是 `false`（`dark|light = false|true`）。
  对照实验说明是**这个会话拿不到 NSAppearance/窗口服务**，不是 app 的 CSS 挡住了。
  **真机上要人工看一眼**（`nativeTheme.themeSource` 改一下就知道）。
- 结论：**「深色跟随系统」目前连一行实现都没有**（既没有监听，也没有把系统值写进 prefs）。这是待办，不是 bug。

### 1.6 Windows 的原生控件条会自己涂一块底色

`titleBarOverlay` 只给 `height` 时，Windows 用系统色画右上那条控件区；
网页顶栏是白的，控件区就成了另一块灰，边界很硬。控件条属于窗口，不属于任何一个槽，
所以它的底色必须跟窗口表面走同一套 token。

现在的做法：`preload` 从 `body` / `#topbar` 现读解析后的表面色与图标色，主题变化再送一次；
主进程对发出消息的窗口调 `setTitleBarOverlay`。壳里不存调色板，`light-dark()` 换档时不会分叉。
顶栏右侧让位宽度也不写死，用 `env(titlebar-area-*)` 读系统声明的可用区。

**未验证**：当前环境是 macOS，跑不到 Windows 的系统绘制。E18b 只证明「换档后颜色经 IPC 到主进程」，
灰块是否消失、亮/暗/跟随系统三档是否一致，要 Windows 真机看。

---

## ② 打包踩坑（这一节是血）

### 2.1 Electron 二进制下载

`electron@44.9.0` **没有安装脚本**：`pnpm i` 不下载二进制，装完 `node_modules/electron/dist/`
不存在是正常的。它在第一次被 `require('electron')` 时下载（`pnpm dev`、`pnpm check:electron`；
浏览器冒烟与纯构建都不触发），zip 缓存在 `<HOME>/Library/Caches/electron`，之后不再下。

| 坑 | 现象 | 处理 |
|---|---|---|
| 以为安装阶段会带上二进制 | 装完 `dist/` 不存在，第一次启动要多等一次下载（实测 16 秒，缓存 128MB） | 不用处理——第一次用到时它自己下，走 `package.json` `config` 里的镜像 |
| 缓存目录不可写（**在沙箱化/Caches 不可写的环境里**） | `EPERM: operation not permitted, mkdir '<HOME>/Library/Caches/electron'` | `electron_config_cache=<仓内路径>`（electron 的 `install.js` 直接读这个 env）。另见 2.2 |
| 国内直连 GitHub | 慢/断 | 默认镜像在 `package.json` 的 `config`（`electron_mirror`），`pnpm dev`／`pnpm check:electron` 会把它带进下载时的环境。海外网络要盖回源站：`NPM_CONFIG_ELECTRON_MIRROR=https://github.com/electron/electron/releases/download/ pnpm dev`（为什么不是 `ELECTRON_MIRROR`，见 2.2 坑 C） |

**下载体量**：`electron-v44.9.0-darwin-arm64.zip` 解包后 `.cache/electron` 约 **128MB**；
最终 `相.app` **291MB**。第一次冷构建（含下载）约 **4~5 分钟**，预热后 **10.7 秒**。

### 2.2 electron-builder：两个真正会把构建打死的坑

**坑 A｜`@electron/get` 版本错配（上游 bug，不是我们的配置）**

```
⨯ Cannot read properties of undefined (reading 'ReadWrite')
  at resolveCacheMode (…/app-builder-lib/out/util/electronGet.js:69)
```

- 根因：`app-builder-lib@26.15.3` 的 `package.json` 声明 `@electron/get: ^3.0.0`，
  但代码里用了**只有 v5 才有的** `ElectronDownloadCacheMode`。
  pnpm 老老实实给它装了 v3 ⇒ `get_1.ElectronDownloadCacheMode` 是 `undefined` ⇒ 读 `.ReadWrite` 炸。
  v3 的导出实测只有 `getHostArch / initializeProxy / downloadArtifact / download`；
  v5.1.0 才有 `ElectronDownloadCacheMode`（值 `{ReadWrite:0, ReadOnly:1, WriteOnly:2, Bypass:3}`）。
- 处理：`pnpm-workspace.yaml` 里**只给这一个包**抬高版本：
  ```yaml
  overrides:
    'app-builder-lib>@electron/get': '^5.1.0'
  ```
  （`electron` 自己本来就依赖 v5，所以这不是「为了绕过而乱抬版本」。将来 electron-builder 修好就该删掉这条。）

**坑 B｜缓存目录写不进去 ⇒ 下载到 100% 之后才死**

```
• downloading label=electron progress=100%
• downloaded  label=electron progress=100%
⨯ EPERM: operation not permitted, mkdir '<HOME>/Library/Caches/electron'
```

最气人的一种失败：钱（带宽+时间）花了、包没出来。
根因是 `@electron/get` 的 Cache 默认落 `envPaths('electron').cache` = `~/Library/Caches/electron`，
`electron-builder` 调它时没传 `cacheRoot`（日志里白纸黑字 `Checking the cache (undefined)`）。

处理（`scripts/build-mac.mjs`）：**先探测 `$HOME/Library/Caches` 能不能写**，
不能写才把孩子的 `HOME` 挪到仓内 `.cache/home`——
`os.homedir()` 和 `env-paths` 都读 `HOME`，所以 electron-builder 与 `@electron/get` 的默认缓存会**一起**落到仓里，
不用去分别找各自的 env 开关。**普通机器上这段是空转**（探测成功就直接用真实 HOME）。

**坑 C｜`fetch failed`：镜像键写在 `.npmrc` 里到不了下载这一步（2026-11-22 踩到，2026-12-05 读源码定论）**

- 症状：`packaging` 之后 `⨯ fetch failed`（TypeError），日志上一行是
  `no custom electronDist provided, unpacking default Electron distribution`——死在下 Electron 包那一步。
- 经过（2026-11-22 晨）：`.npmrc` 里 `electron_mirror`／`electron_builder_binaries_mirror` 两个小写键都在，
  **仍然红**；同一时刻 `curl -I` GitHub release CDN **20s 超时**、`api.github.com` 403、
  npmmirror 302 ⇒ 这台机器此刻只能走镜像。当天靠构建时显式给两个大写 env 过关。
- 机制（读了 `@electron/get` 5.1.0 与 app-builder-lib 26.15.3 的源码）：两者都只从**环境变量**取镜像，
  认的是同一组名字——`npm_config_electron_*`、`NPM_CONFIG_ELECTRON_*`、`npm_package_config_electron_*`、
  `ELECTRON_*`，前三个都排在 `ELECTRON_*` 前面。`.npmrc` 里的自定义键要靠包管理器带进脚本的环境才会被读到，
  而 pnpm 11.8 谁也不带：依赖的安装脚本、`pnpm run` 的脚本里实测都为空（npm 会带给生命周期脚本，
  那条惯例是 npm 的）。那两行在这个包管理器下谁也没告诉过。
- 处理：默认镜像搬进 `package.json` 的 `config`。`pnpm run` 会把它导出成 `npm_package_config_*`，
  两个读取方都认这个通道 ⇒ 开发二进制与打包两条下载路走同一份默认值，不必再手工给 env。
  （`pnpm exec` 不导出它，所以别把下载写进 `exec` 命令；脚本里再起的子进程会继承。）
  代价是优先级：它排在 `ELECTRON_MIRROR` **之前**，想临时盖回源站要用 `NPM_CONFIG_*`（CI 的三个
  Electron job 就是这样写的）：
  ```bash
  NPM_CONFIG_ELECTRON_MIRROR=https://github.com/electron/electron/releases/download/ \
  NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR=https://github.com/electron-userland/electron-builder-binaries/releases/download/ \
  pnpm build:mac
  ```
  ⚠️ 辅助二进制那项要写**完整的**基地址（含 `…/releases/download/`）：读取方原样往后拼。
- electron 包会按 mirror 的缓存键重下一个，所以「缓存里有 zip」不代表不走网络。
- 网络侧的两个方向都遇到过（镜像 100% 报错、GitHub 直连反而成功），别把任一侧当定论；
  判据永远是当场 `curl -I` 一下。

**坑 D｜`ELECTRON_RUN_AS_NODE=1`（**某些 agent 宿主环境特有，但值得记一辈子**）**

部分运行环境（某些 agent 宿主本身就是 Electron 应用）会给子进程导出 `ELECTRON_RUN_AS_NODE=1`。
带着这个 env 启动任何 Electron 二进制，**Electron 会退化成纯 Node**：

```
TypeError: Cannot read properties of undefined (reading 'on')
    at dist-electron/main.cjs:65   ← import_electron.ipcMain.on(...)
```

`require('electron')` 返回的是**可执行文件路径字符串**（不是 API），`process.type === undefined`。
排查方式：`node -e "console.log(require('electron'))"`（在 Electron 里跑）看一眼打印的是对象还是路径。

处理：`scripts/dev.mjs` / 两个 check 脚本**统一 `delete env.ELECTRON_RUN_AS_NODE`**。
（这是**环境**的坑，不是代码的坑——绝不能为此改 `main.ts`。）

**坑 E｜Chromium 沙箱起不来（部分运行环境特有）**

```
sandbox_extension_issue_file_to_process failed …: Operation not permitted
sandbox initialization failed: Operation not permitted
FATAL:content/browser/gpu/gpu_data_manager_impl_private.cc:417] GPU process isn't usable. Goodbye.
```

部分运行环境的文件沙箱不允许 Chromium 的沙箱扩展落地 ⇒ GPU/network 子进程反复崩到 FATAL。
处理：`pnpm dev` **自动降级重试一次**（`--no-sandbox --disable-gpu`），并且把话说明白。
注意这种死法**退出码是 0**，所以判断条件不能只看 exit code（看 stderr 尾部特征）。
**这条绝不能进产品代码**——它是环境妥协，普通 macOS 上根本走不到。

**坑 F｜默认数据目录不可写 ⇒ Electron「起来就退」**

不传 `--user-data-dir` 时，Electron 要建 `~/Library/Application Support/net.leay.qua/`，
此环境下 EPERM ⇒ 连 `SingletonLock` 都建不出来，表现像「代码崩了」。
处理：`scripts/dev.mjs` 里做同样的可写探测，不可写才自动加 `--user-data-dir=<仓内>`。
产品侧的默认路径**不变**。

### 2.3 中文 `productName` 能不能出 `.app`？——**能，但要显式挡住它别漏进路径**

- 实测产物：`release/mac-arm64/相.app`，**291MB**，可执行文件也叫 `相`（`Contents/MacOS/相`）。
- `Info.plist` 实测：
  ```
  CFBundleName           相
  CFBundleDisplayName    相
  CFBundleIdentifier     net.leay.qua
  CFBundleExecutable     相
  CFBundleShortVersionString 0.1.0
  LSApplicationCategoryType  public.app-category.productivity
  ```
- **产物名走 ASCII**：`artifactName` 是 `Qua-<版本>-<arch>.<ext>`——中文产物名
  （`productName: 相`）在 Windows/NSIS 下没验证过，下载链用 ASCII 稳；
  app 内显示名不受影响（仍是「相」）。
- ⚠️ 唯一的坑是**目录名**：Electron 默认拿 `productName` 当 `userData` 目录名 ⇒
  会变成 `~/Library/Application Support/相/`（**中文路径**，脚本/日志/备份工具到处是坑）。
  所以 `main.ts` 在 `whenReady` 之前**显式**：
  ```ts
  app.setName('qua')
  app.setPath('userData', join(app.getPath('appData'), 'net.leay.qua'))
  ```
  **实测落点**（直跑不带 `--user-data-dir`，抢在 mkdir 失败前打出来的）：
  ```
  [shell] userData = <HOME>/Library/Application Support/net.leay.qua
  ```
  **纯 ASCII ✅**。`appId` 用 `net.leay.qua`（**没有连字符**：连字符会让部分打包工具与目录名对不上）。
  打包产物里也验了一遍（`pnpm check:bundle` B2）：`appData/net.leay.qua`，纯 ASCII。

### 2.4 数据目录布局

`<userData>/{kb,logs,cache,plugins,backups,tmp}/`（全英文小写）＋ 两份 README：
- `<userData>/README.md` 说明六个目录各自放什么，以及目录外的 `window-state.json`／钥匙串／诊断目录；
- `<userData>/kb/README.md` 说明**库本体不在 userData 下**：每个库是「文稿/Qua/repos/」下按库名命名的目录
  （`library.json` ＋ `qua.db` ＋ `assets/` ＋ `backups/`），只有设备偏好留在
  `<userData>/Local Storage/leveldb/` 的 `qua.device` 键里。

这两份 README 是从 **asar 里读出来**写的（`electron/userdata/**`），
**所以最容易被「打包 `files` 白名单漏了一行」悄悄弄坏** ⇒ `pnpm check:bundle` B3 专门钉它。
写入策略是**只在文件不存在时写**，绝不覆盖用户改过的内容。
另外把 `logs` / `crashDumps` 也收进了数据目录（默认它们散在 `~/Library/Logs` 下）。
建目录失败**不致命**（warn 后继续跑，只是本次没有持久化）——起不来比存不下严重得多。

**插件不住这里**：它跟用户内容放在一起，在 `<Qua 数据根>/plugins/`。
**现状：`logs/` 与 `cache/`（更新检查缓存）有写入者；`kb/`／`plugins/`／`backups/`／`tmp/` 仍是占位。**

### 2.5 首次打开要「右键 → 打开」

我们**没有签名、也没有公证**（`mac.identity: null`，`CSC_IDENTITY_AUTO_DISCOVERY=false`）。这是本地自用的取舍。
从别处拷来的 `.app` 会被 Gatekeeper 拦（「无法验证开发者」）：

- 图形方式：**右键（或 Control-点击）→ 打开 → 打开**（只需一次）；
- 命令行方式：
  ```bash
  xattr -dr com.apple.quarantine "<仓库>/release/mac-arm64/相.app"
  ```
- **本机自己 build 出来的**产物不会被加 quarantine，所以本机上一般直接双击就能开；
  一旦用 AirDrop / 网盘 / 压缩包传到别的机器，就必然要走上头两条之一。

---

## ③ 输入面形状的四件账在 Electron 下的现状

> 四件账原文：① `Cmd+A`（实测真实按键只覆盖 39/10000 块 ⇒ 必须自己实现全选）
> ② 自研查找（原生 `Cmd+F` 查不到未挂载内容）③ 自绘选区高亮层 ④ 组合期两段式。
> 下面是**在真 Electron 里**（`pnpm check:electron`）量到的现状，不是推演。

### ① `⌘A`：**接管前的「危险地半通」**（已修，见下注）

> **现状更新**：绑定表现在有 `mod+a`（编辑器聚焦时 → `core.editor/select-all`），块选区由模型持有、跨块删改走一次事务。下面这段是接管**之前**的探针记录，留作「为什么要接管」的证据，不代表现在缺能力。
- 绑定表里**没有** `mod+a`（`grep` 过），所以 `⌘A` 落给 Chromium 的原生全选：
  - **DOM 侧**：`rangeCount=1`，选区**跨 16 个 `.blk`**（全部挂载的块），DOM 文本 503 字，锚点在 `#editor` 内 ✅
  - **模型侧**：`__qua.snapshot().selection` **仍是单块**（`aBlock/hBlock` 是同一块），命令日志增量 **0**
  ⇒ **DOM 全选了，模型没有**。这正是「块集合选区由模型持有」与浏览器原生之间的缝。
- **接下去打字会发生什么**（`⌘A` → 打 `X`）：16 块 → **16 块**，第 1 块变成 `X`，其余 15 块**文本一个没少**。
  ⇒ 用户以为「全选替换」，实际只替换了锚点所在那一块；**其余 15 块的 DOM 删除被模型丢弃了**。
- **接下去按 Backspace 更糟**（`⌘A` → `Backspace`）：模型仍是 **16 块**（第 1 块变空），
  但 **DOM 里只剩 1 个 `.blk`**。
  ⇒ **视图与模型当场分家**：屏幕上看着「只剩一个空块」，模型里其实还躺着 16 块、15 块有内容。
  下一次任何触发重渲染的动作会把那 15 块「变回来」——对用户就是「删了的东西自己回来了」。
- **结论**：`⌘A` 必须接管（四件账①的判断在 Electron 下**再次成立**，而且这里的样本只有 16 块、
  放大到 1 万块只会更糟）。要回答的问题还是那两个：块集合选区怎么在模型里表达、
  跨 N 块删除怎么走一次事务（现在连删除都还没走命令，是浏览器直接改 DOM）。

### ② `⌘F`：已落地页内查找（2026-12-17）

> 2026-12-17 更新：`⌘F` 已绑定 `core.find/open`（`when: '!codeEditorFocus'`，代码块里仍归 CM6 块内搜索），是**当前视图**的页内查找：匹配可见正文与行内原子（引用名／标签／链接／文件 chip／公式源）以及图片 OCR 文本，不建索引；被 `+N` 收起的命中用固定浮注非回流揭示。整库全文搜索仍是 `⌘K`。
> 下面这段是功能落地前的探针记录，留作「为什么必须自研而不是适配浏览器查找」的证据，不代表现在缺能力。

- 按 `⌘F`：命令日志增量 **0**、`document.querySelector('input[type=search], .find-bar, [class*=find]')` 为 **null**、
  焦点没动，DOM 选区不变。
- 为什么不是「浏览器查找栏」：Electron **没有**内置的 find bar，
  浏览器里 `⌘F` 由浏览器 UI 层接管，在 Electron 里那一层不存在 ⇒ 这个键现在**什么也不做**。
- 所以 ② 的现状比四件账原文更尴尬：不是「原生查找查不到未挂载内容」，而是**连原生查找都没有**。
  要做的不是「适配」，是**从零自研**；而原型本来就还没有查找功能（`README` 的「还不做什么」里已列出）。

### ③ 自绘选区高亮层：**本实现下没能复现，因为当前实现的虚拟化还没有滚动联动**

- 设计好的实验：跨 4 块做 DOM 选区 → 滚到底 → 看被选中的块有没有被卸载。
- 实测结果：滚到底后 **那 4 块仍然挂在 DOM 里**（`stillMounted=[true,true,true,true]`），
  挂载集合 id 与滚动前**逐个相同**（`mounted=17/56` 不变）。
  ⇒ **滚动没有换窗口** —— 这与 `README` 自述的「没有滚动联动」完全一致。
- 所以 ③ 在**这一版实现**里**根本没被触发**：原生高亮还好好地在。
  **这条要等真·滚动联动接进来才会暴露**；在那之前，「自绘高亮」不是当前的必要工作。
- 顺带确证了一条机制：只要承载选区的 DOM 节点被卸载，`Selection` 对象本身还在（也没抛错），
  但**没有像素可画**——所以真到那天，自绘是唯一出路。

### ④ 组合期两段式：**复现了，而且丢得很具体**

- 组合中（预编辑 `zhongwen` 已进模型）把承载块**滚出虚拟窗口**：
  - 目标块 `还挂着=false`（DOM 节点连同预编辑串一起没了），`mounted=17/56`，`composing` **仍然是 true**，
    模型里带预编辑串的块 = **1**。
- 然后提交「中文」：
  - 目标块（组合开始时 caret 所在的那块）文本 = **`""`** —— **提交的字没进它**；
  - 提交的「中文」落在**另外一块**上（id 尾 6 位 `6411f0`）；
  - 预编辑串 `zhongwen` **不在模型里了**（`preeditLeft=[]`）。
- ⇒ **现状**：组合期被卸载 ⇒ 提交落点漂移（落到别的块）；预编辑串本身没留残渣，但**用户敲的字去了不该去的地方**。
  这就是四件账④说的「两段式」必须存在的理由：**预编辑/已提交必须分两个状态**，
  卸载时要么把预编辑挂起、要么禁止卸载正在组合的块。
  当前实现只做到了 `compositionend` 后补渲染（`src/view/editor/editor.ts`），**没有处理「组合中块被卸载」**。

---

## ④ Electron 壳特有的坑

### 4.1 `contextIsolation` / `nodeIntegration` / `sandbox`

- 三件套的取法：`contextIsolation: true` + `nodeIntegration: false` + `sandbox: true`（**显式写出来**，不是靠默认值）。
- 实测（打包产物里也验了）：页面里 `typeof window.require === 'undefined'`、`typeof window.process === 'undefined'` ✅
- preload 里**不暴露 `ipcRenderer` 本体**，只暴露两个函数（`kb.shellInfo()` / `kb.kernel.attach()`）。

### 4.2 ⚠️ **`MessagePort` 过不了 `contextBridge`**（这次最有价值的一条）

按「主进程只做端口中转、不含业务」的约束，preload 里把主进程 `MessageChannelMain` 的 port 转给页面，最直觉的写法是
`exposeInMainWorld('kb', { kernel: { attach: () => Promise<MessagePort> } })`。**实测不行**：

```
page.evaluate: TypeError: port.postMessage is not a function
```

- 原因：`contextBridge` 搬运对象时**只带自有属性**，`MessagePort.prototype.postMessage/close` 这些**原型方法不会被带过去**
  （`port.onmessage = fn` 反而是能赋上的，所以故障表现很隐蔽：看着像拿到了 port，一 `postMessage` 才炸）。
- 处理（`electron/preload.ts`）：**不把 port 交给页面**，用一层闭包把它包成普通函数再暴露：
  ```ts
  interface KernelLink { post(msg): void; onMessage(cb): void; close(): void }
  ```
  普通函数是 `contextBridge` 的舒适区，实测**往返成功**（壳回复形状为 `{type:'reply', id, ok, result}`）。
- 顺带的好处：页面拿不到 transferable 通道本体，只能通过这两个函数说话，**面更小**。

### 4.3 库宿主与端口

```
库宿主（每库一个独立 Node 进程，本地 socket） 主进程                      窗口 / preload
  库模型 + 事务 + 撤销 + 派生/FTS/OCR  ◀── socket + 主进程 bridge / 生命周期 ──▶  kb.kernel.attach()
  机器网关 / 审阅写 / 同步簿记              ▲       │
                                            └── 机器接口按目标库转发（无窗也可服务）
```

- 端口协议（`src/core/kernel/protocol.ts`）：`call`（具名读/设置/资产/维护）、`tx`（op 批＋撤销归属）、
  `undo` / `redo`、`invoke`（机器命令）、`api/invoke`（本机 HTTP/MCP 网关）、`subscribe`（`change` / `invalidate` 事件）。
- 宿主是**每库唯一写者**：提交成功才广播，失败回滚且零广播；提交方的 tx 不回放自己的变更，其他面按事件投影。
- 执照与撤销归属：`tx.meta.undo` 声明 `entry` / `action` / `none`；宿主账本记录，动作收口由 `undo/action-finish` 完成，
  跨面写入不会混进主窗的交互撤销栈。
- 主窗口经 `kb.kernel.attach()` 拿到与宿主协议的端口（主进程 bridge 到本地 socket）；`qua.*` 壳面 IPC 只做窗口/库/设备能力，
  数据请求按 sender 路由给宿主。机器接口不依赖「最后 attach 的窗口」：它按目标库转发，窗口全关后宿主仍可服务，直到库移除或应用退出。

### 4.4 CSP：**已有 meta，dev 口径仍待收紧**

- 现状：`index.html` 里有 CSP meta（`default-src 'self'`；`script-src 'self' 'wasm-unsafe-eval'`；
  `img-src 'self' data: blob: qua-asset: http: https:`；`connect-src 'self' ws://127.0.0.1:5180`）。
  dev 与 prod 共用这一份；`connect-src` 的 ws 只有 dev 的 HMR 用得上，prod 未单独收紧。
- 为什么当年没一次加严：dev 要跑 vite HMR（websocket ＋ 动态 import），而 prod 是 `file://`
  加载、没有响应头，只能靠 meta；这份 HTML 同时是浏览器冒烟（`pnpm check`）的载体，加错会一起弄红。
- 剩下的缺口：`connect-src` 在 prod 仍是 `'self'` 而非 `'none'`；没有按 dev／prod 分两份策略。
- **`img-src` 要有 `qua-asset:`（桌面）与 `blob:`（浏览器）**：桌面版资产地址是常量
  `qua-asset://<hash>`（壳的协议处理器映射到库目录里的文件），不走对象 URL；浏览器版
  没有库目录，字节从 IndexedDB 读出后经 `URL.createObjectURL` 变成 blob URL。少了对应的白名单，
  真实图片被静默拦下——页面一片空白，只有 console 里一条 error（实测：`data:` 能过、`blob:` 不能）。
  这条与 `index.html` 的 meta 是**同一份口径**，改一处就要改另一处。

### 4.5 导航与新窗：一律关掉

- `setWindowOpenHandler`：`deny`，并且 `http(s)` 外链交给 `shell.openExternal`（否则会开出一个**没有菜单的裸 Chromium**）。
- `will-navigate`：只允许 dev server 前缀（dev）或 `file://`（prod），其它 `preventDefault`。
- 单实例锁 `requestSingleInstanceLock()`：防止从 Finder 双击两次起了两个 app 抢同一批库目录（SQLite 单写者）。
  第二次双击走 `second-instance`，把已有窗口 `restore + focus`。

### 4.6 devtools

- **不自动打开**（任何形态）：`pnpm dev` 注入 `KB_DEV_SERVER_URL` ⇒ `DEV_URL` 为真 ⇒
  建窗时只 `loadURL(DEV_URL)`；打包后没有这个环境变量，走 `loadFile(dist/index.html)`。
  要 devtools 时手动开（下一条），它用得少、自动弹只占地方。
- **开发与打包形态都有入口**：顶部菜单「视图 → 开发者工具」（`role: toggleDevTools`，
  各平台默认快捷键生效）＋ `F12`（`before-input-event`）。打包后仍保留，便于用户自己
  打开控制台排查；这是产品决定，不是残留的调试脚手架。
- 刷新、强制刷新仍只在 dev 出现（打包后的页面刷新走应用自己的落点恢复）。
- **本机实测**：`⌥⌘I` 之类的**真实系统按键注入不可用**——
  `osascript -e 'tell application "System Events" to keystroke "m" using command down'`
  报 `System Events 遇到一个错误：发生权限违例 (-10004)`（TCC 没给辅助功能权限，当前环境也不允许弹授权框）。
  ⇒ **`⌘Q` / `⇧⌘W` / `⌘H` / `⌘M` 这四个没有做端到端按键实测**（`⌘W` 已归渲染层的关页签绑定，不再是菜单键等价物），
  证据只有「role 名 + 注册给 NSMenu 的键等价物（E3 实测）」＋「role 背后的窗口动作有效（`w.minimize()`/`w.close()` 实测）」。
  **请人工在真机上按一遍这四个键复核。**

### 4.7 其他零碎

- **`ready-to-show` 不来的可能性是真的**：在此环境下窗口曾长时间 `isVisible() === false`（GPU 起不来 ⇒ 首帧不绘制）。
  现在的写法是 `ready-to-show` + **2 秒定时兜底**，并且走兜底时 `console.warn` 说出来（不静默）。
  这也解释了另一个现象：**不可见的窗口在 macOS 上 `minimize()` 是空操作**（排查时踩过）。
- `--user-data-dir` 是**用户显式选择**，`main.ts` 不会用 `app.setPath` 覆盖它（自检脚本靠这条把数据关在仓内）。
- 窗口尺寸/位置记忆落在 `<userData>/window-state.json`，400ms 防抖、记的是 `getNormalBounds()`
  （最大化/全屏时记「还原后」的尺寸，而不是屏幕尺寸）。实测跨进程重启保持 `1000×700 @ (140,110)`。
- `nativeTheme` 与 `backgroundColor`：窗口底色写死 `#ffffff`（页面默认亮色），避免冷启动闪黑。

### 4.8 自定义标题栏：系统那一条隐藏了，红黄绿仍是原生控件

- **配置**：mac `titleBarStyle: 'hidden'` ＋ `trafficLightPosition: { x: 16, y: 15 }`
  （x=16 与左槽 tab 文字左缘同一条竖线；y=15 按到 42px 顶栏竖中线）；其它平台 `hidden` 会连窗口控制一起去掉，
  必须配 `titleBarOverlay: { height: 42 }` 把最小化／最大化／关闭找回到右上角。
  **不要** `frame: false` 加自绘按钮：会丢掉原生全屏／最大化语义与无障碍；
  `roundedCorners` 保持默认（设 `false` 会让窗口不可全屏）。
- **拖窗区**：隐藏标题栏后窗口默认不能拖。网页顶栏整条 `app-region: drag`，
  **按钮与 tablist 逐个标 `no-drag`**（drag 连同子元素生效，不标就点不动／滚不动）。
  平台安全区由壳同步给渲染层（`qua.platform` → `body[data-platform]`）：mac 左侧让 78px、
  其它平台右侧让 140px；别用 UA 猜，浏览器宿主没有壳 ⇒ 两侧都不让。
- ⚠️ **网页截图抓不到系统绘制的交通灯**（那是 WindowServer 画的独立层），
  别拿截图判断灯没出来。判据是 `getBounds()` 与 `getContentBounds()` 同高
  ＋ 第一颗按钮让出的 x；E18 单条点射在真 Electron 里实测 **817/817**、x=78。
- **尺寸口径**：构造参数 `width/height` 是内容区，`getNormalBounds()` 是整窗。
  有系统标题栏时两者差一条（macOS 曾实测 23px），不校正就每重启矮一截；
  隐藏标题栏后 mac 上两者相等，但**校正仍要留**——它保证读与写是同一套坐标，
  不再是「补 23px」（补一个已经不存在的量反而会漂）。E4 单条点射仍绿。
- **没验**：Windows/Linux 的 WCO 安全区只按 CSS 留了 140px，没有真机；
  mac 进入系统全屏时网页顶栏仍显示（交通灯移到菜单栏）；双击顶栏缩放、拖窗
  这些原生手势要真机按一遍（见 §⑦）。**改主进程／preload 后必须重新
  `build:electron` 并重启 Electron**：dev server 只热更 renderer。
  本节实测来自 E18/E4/E3/E7 单条点射，**未跑全量**。

---

## ⑤ 怎么跑（三行）

Windows 下，Codex 受限测试账户启动 Electron 44.9.0 时可能无法读取 `icudtl.dat`，
触发 `install_dir_access.cc` 与系统错误窗（`0x80000003`）。在正常桌面会话使用独立用户目录，
先用 `QUA_SMOKE_ONLY` 筛选 `E1 启动`。不要给整个项目改权限。
`check:electron` 会在已知受限会话启动前失败，其他会话的启动错误也会终止后续用例并保留日志。

```bash
cd qua
pnpm i                    # 装依赖（不下 Electron 二进制；它第一次被用到时才下，见 §2.1）
pnpm dev                  # vite + electron 一起起
pnpm build:mac            # ⇒ release/mac-arm64/相.app
pnpm check                # 16/16（真 Chrome 冒烟）—— 一个不变量都没少
pnpm check:electron       # 10/10（真 Electron 冒烟，含上面 ③ 的全部实测）
pnpm check:bundle         # 4/4（验打出来的 相.app）
```

`pnpm dev` 会**自己**处理两件环境破事（默认数据目录不可写、Chromium 沙箱起不来），并**打印出来**；
普通 macOS 上这两段都是空转。

## ⑥ 库根、SQLite 与备份

**库根**：`<用户文档目录>/Qua/`（默认），结构：

```
Qua/
├── app.json          # 库列表 ＋ device_id；原子写（临时文件＋rename）
└── repos/<库名 slug>-<id 尾缀>/
    ├── library.json  # { kind:'qua-library', format:1, id } —— 身份权威
    ├── qua.db        # SQLite（WAL）；块拆成行；PRAGMA user_version 是唯一 schema 版本
    ├── assets/       # <hash前2>/<hash>.<ext> —— 一图一行一文件（元信息在 qua.db 的 assets 表）
    └── backups/      # 迁移前快照
```

`--qua-data-dir=` 覆盖库根；**给了 `--user-data-dir=` 时库根跟着它走**
（否则跑一次自检就在用户的文档目录里建库——真踩过）。

**资产地址是一条自定义协议，不是 IPC**（2026-10-29）。壳在 `app.ready` 之前
`registerSchemesAsPrivileged`（`standard` ＋ `secure` ＋ `stream`），之后
`protocol.handle('qua-asset', …)` 把 `qua-asset://<hash>` 映射到 `assets/` 里的那份文件。

三个必须知道的点：

1. **登记必须早于 ready**，晚了不生效且**不报错**（页面只是没有图）。
2. CSP 的 `img-src` 要显式放行 `qua-asset:`；被拦时没有任何文案，图就是个空框。
3. 地址里**不带库 id**：内容寻址 ⇒ 同一个 hash 在哪个库里都是同一份字节。
   主进程按 hash 在所有会话里找一个能回答的（`assetFileOf`），
   于是「渲染层不许告诉主进程我是哪个库」这条纪律在协议这一侧也保住了。

**备份口径（实测，必须知道）**：SQLite 开着 WAL 时，只拷 `qua.db` 会**拷不到数据**
（连表都读不出来：`no such table`）。三条对策，代码里都做了：

1. 关窗／关库时 `PRAGMA wal_checkpoint(TRUNCATE)` ⇒ 主库文件自包含（正常关闭之后只拷它也行）；
2. 「在 Finder 中显示」要指向**目录**，并在文案里说「拷整个文件夹」；
3. 程序内任何快照一律 `VACUUM INTO`（它**不能在事务里跑**：`cannot VACUUM from within a transaction`）。

**`user_version` 的事务语义（实测）**：`PRAGMA user_version` 随事务原子回滚 ⇒
「建表/迁移 ＋ 版本号 +1」可以包在一个事务里，崩在中间只会回到旧版本（不会留半迁移库）。

**`node:sqlite` 是同步 API**：一次批量导入会卡 UI。v1 接受（单写者主进程），
批量导入／索引重建将来搬 `utilityProcess`。

**一次编辑写多少行（实测，判据在 `checks/electron-smoke.mjs` 的 E12）**：插一个空块涨 **4 行**
（`Block` 行 ＋ 正文格 ＋ 2 行 `meta`；带属性/地址的新块会多几条 prop 行）。⚠️ 别用
`select total_changes()` 量它 —— 那是**每条连接各自**的累计值，自检脚本新开的连接永远是 0（踩过）。
主进程自己累加 `session.writes.rows`，经 `libraryInfo()` 报出去。

**兄弟链维护（`left` 是前兄弟指针）**：一个块换位置时**有两个邻居**要跟着改 ——
旧位置的后继（还指着我）与新位置的后继（还指着我的前驱）。只写自己那一格链就断了，
而断链**不报错**，只在下次装载时把顺序排错。落库层为此有一个 `relink` 动作（两条语句），
且它必须排在「写我自己那一行」**之前**（第一条要读改之前的前驱）。

**刷新（⌘R）没有关窗握手，落盘链会被卸载打断（实测）**：Electron 没有
`webContents` 的 `beforeunload` 事件（类型层也无此成员，别在主进程找它）；
关窗有主进程 `close` 握手等 ack，刷新只有渲染层 DOM `beforeunload`。桌面落盘链是
「250ms 防抖 → 派生规划读库 → FTS 规划 → IPC 写入」一串 `await`，`beforeunload`
里那句不等结果的 `saveNow()` 等不到它跑完就被卸载杀掉——实测：Tab 缩进后立刻刷新、
以及等过防抖 400ms 后再刷新，整批 op 都没出门，刷新后块回原位。修法在渲染层：
桌面桥在场且确有未落批次时，于 `beforeunload` 里 `preventDefault()` 并显式写
`returnValue` 拦下卸载，等 `flushSave` 落完自己再 `location.reload()`（第二次由
guard 放行；主进程未注册 `will-prevent-unload` 处理时，默认即阻止卸载）。网页版
同步写盘（localStorage）不需要这一关。判定钉在 Electron 冒烟 E20：同步派发
`beforeunload` 后断言它被拦下且随后自刷新——直接拿「立刻 reload 后看深度」当断言
是竞态（链赢过卸载就绿、量的是运气），撤修复后偶绿，不可当钉子。

## ⑦ 明确没做 / 没验（别当成做过了）

- **没做**：插件宿主、把 CM6 当主编辑器（现在只在代码块里当编辑岛）、虚拟化滚动联动（这是另外几条线）。
- **没做**：变更流历史，
  也没有从日志重建整库的路径；导出闸门未做（内容行只在宿主打开，窗口持有工作集投影）。
- **没做**：欢迎页／最近库管理（启动总会开一个库，没有库时自动建默认库）；同库第二窗。
- **没做**：签名与公证（beta 明确不做，安装包右键→打开）。
- **没验（Windows 首包）**：NSIS 安装器在真 Windows 上的安装/卸载与库根落「文档/Qua」；
  WCO 安全区（`titleBarOverlay` 分支已写、CSS 只按 140px 预留，无真机）；
  壳行为断言（`check:electron`）只在 macOS 上立着，Windows 的菜单/单实例/窗口行为没有自动化。
  本地交叉构建出过 `Qua-*-x64.exe`（NSIS 无需 Windows 真机即可打包，但**打包成功 ≠ 运行正常**）。
- **没做**：CSP（缺口见 4.4）；「编辑 → 撤销/重做」与 app 自己的 `⌘Z` 的冲突（见 1.2.1）；
  深色跟随系统（见 1.5）；页内查找的「替换」那一半（查找已落地，见 1.2／③②）。
-   **没验**：真实**系统输入法**（拼音候选窗）的端到端；`⌘Q/⇧⌘W/⌘H/⌘M` 的真实按键（TCC 挡住，见 4.6）；
  `prefers-color-scheme` 是否跟随系统（当前环境测不出，见 1.5）；
  `dmg`/`exe` 在 GitHub Release 附件侧的下载表现（中文文件名已绕开，ASCII 未验）；
  **在别的 macOS 版本/别的机器上首次打开**（Gatekeeper 拦截的实际表现）。
- **存档：`localStorage` 的键**——浏览器版正文用 `qua.workspace`（`src/core/infra/workspace.ts`，
  不可改：换键等于把已有数据静默丢掉）；桌面壳只把设备偏好写 `qua.device`，正文在库目录的
  `qua.db`。浏览器里的两份都在 Chromium profile：`<userData>/Local Storage/leveldb/`
  （设备偏好）与 IndexedDB（`qua.assets` 的图片字节）。
