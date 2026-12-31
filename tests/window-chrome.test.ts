/**
 * 窗口 chrome：顶栏在页面缩放下反向补偿回固定 DIP，控件条高度不随缩放变化；
 * 图标尺寸只走三档 token（同层级都是 md）；载荷还带主题档位供原生菜单跟随。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  TITLEBAR_H,
  TITLEBAR_OVERLAY_COLOR,
  chromePayloadKey,
  normalizePageZoom,
  pageZoomCssVars,
  parseChromeTheme,
  stepPageZoom,
} from '../electron/window-chrome.ts'

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('IPC 档位只认 system/light/dark：坏值一律丢弃，不让 nativeTheme.themeSource 被写进非法值', () => {
  for (const mode of ['system', 'light', 'dark']) assert.equal(parseChromeTheme(mode), mode)
  for (const bad of ['', 'auto', 'DARK', null, undefined, 1, {}, ['dark']]) {
    assert.equal(parseChromeTheme(bad), null)
  }
})

test('preload 去重键包含主题档位：颜色相同但档位从 light 换成 system 也必须再送一次', () => {
  const color = 'rgb(255, 255, 255)'
  const symbol = 'rgb(17, 17, 17)'
  assert.notEqual(
    chromePayloadKey(color, symbol, 'light'),
    chromePayloadKey(color, symbol, 'system'),
  )
  assert.equal(chromePayloadKey(color, symbol, 'dark'), chromePayloadKey(color, symbol, 'dark'))
})

test('100% 时顶栏基准高 42 DIP，页面缩放补偿变量都是 1', () => {
  assert.equal(TITLEBAR_H, 42)
  assert.equal(normalizePageZoom(1), 1)
  assert.deepEqual(pageZoomCssVars(1), { zoom: '1', inverse: '1' })
})

test('页面每次缩放四分之一级，放大 11 次逐档可逆，顶栏补偿始终抵消原生倍率', () => {
  let level = 0
  const contents = { getZoomLevel: () => level, setZoomLevel: (value: number) => { level = value } }
  for (const direction of ['in', 'out'] as const) {
    for (let i = 1; i <= 11; i++) {
      stepPageZoom(contents, direction)
      assert.equal(level, (direction === 'in' ? i : 11 - i) / 4)
      const { zoom, inverse } = pageZoomCssVars(1.2 ** level)
      assert.ok(Math.abs(Number(zoom) * Number(inverse) - 1) < 1e-12)
    }
  }
  stepPageZoom(contents, 'out')
  assert.equal(level, -0.25)
  level = Math.log(1.25) / Math.log(1.2)
  stepPageZoom(contents, 'in')
  assert.ok(Math.abs(1.2 ** level - 1.25 * 1.2 ** 0.25) < 1e-12)
})

test('开发与发布共用缩放菜单，保留原生重置，加号和等号都放大，滚轮同档', () => {
  const main = read('../electron/main.ts')
  assert.equal(main.match(/\.\.\.zoomItems,/g)?.length, 2)
  assert.doesNotMatch(main, /role: 'zoom(?:In|Out)'/)
  assert.match(main, /role: 'resetZoom'/)
  for (const accelerator of ['Plus', '=']) {
    assert.ok(main.includes(`accelerator: 'CommandOrControl+${accelerator}', click: zoom('in')`))
  }
  assert.ok(main.includes("accelerator: 'CommandOrControl+-', click: zoom('out')"))
  assert.match(main, /on\('zoom-changed',[^}]+stepPageZoom\(contents, direction\)/)
})

test('缩放系数收进 Electron 范围，反值用于把顶栏抵回固定物理尺寸', () => {
  assert.equal(normalizePageZoom(1.5), 1.5)
  assert.equal(normalizePageZoom(0.5), 0.5)
  const z15 = pageZoomCssVars(1.5)
  assert.equal(z15.zoom, '1.5')
  assert.ok(Math.abs(Number(z15.inverse) - 1 / 1.5) < 1e-9)
  const half = pageZoomCssVars(0.5)
  assert.equal(half.zoom, '0.5')
  assert.equal(half.inverse, '2')
})

test('非法或越界的缩放值退回 100% / 收进 0.25–5，不产生零或无穷', () => {
  for (const bad of [undefined, null, Number.NaN, Infinity, -1, 0, '1.5']) {
    assert.deepEqual(pageZoomCssVars(bad), { zoom: '1', inverse: '1' })
  }
  assert.equal(normalizePageZoom(0.01), 0.25)
  assert.equal(normalizePageZoom(10), 5)
})

test('主进程控件条高度固定为 TITLEBAR_H（不随 zoomFactor 放大）且背景透明可随主题融合', () => {
  const main = read('../electron/main.ts')
  const preload = read('../electron/preload.ts')
  const chrome = read('../electron/window-chrome.ts')
  assert.equal(TITLEBAR_OVERLAY_COLOR, 'rgba(0, 0, 0, 0)')
  assert.match(chrome, /TITLEBAR_OVERLAY_COLOR\s*=\s*'rgba\(0, 0, 0, 0\)'/, '透明底色常量应 alpha 0')
  assert.match(main, /setTitleBarOverlay\(\{\s*height:\s*TITLEBAR_H,\s*color:\s*TITLEBAR_OVERLAY_COLOR,/, '窗口 chrome 回送应把控件条高度固定为 TITLEBAR_H 且背景透明')
  assert.match(main, /titleBarOverlay:\s*\{\s*height:\s*TITLEBAR_H,\s*color:\s*TITLEBAR_OVERLAY_COLOR\s*\}/, '建窗初始 titleBarOverlay 也应背景透明')
  assert.match(preload, /const color = TITLEBAR_OVERLAY_COLOR/, 'preload 回送透明底色而不是 body 背景色')
  assert.doesNotMatch(main, /titlebarOverlayHeight|height:\s*Math\.(round|ceil)\(/, '控件条高度不应再按 zoomFactor 计算')
})

test('顶栏反向补偿与槽让位用同一对 zoom 变量：顶栏反向 zoom、宽度与槽列乘回 zoom、槽内容下移量除回', () => {
  const tokens = read('../src/styles/tokens.css')
  const shell = read('../src/styles/shell.css')
  const slots = read('../src/styles/slots.css')
  assert.match(tokens, /--ui-topbar-h:\s*42px;/, 'tokens.css 顶栏基准高应为 42px')
  assert.match(
    tokens,
    /body\s*\{\s*--ui-topbar-inset:\s*calc\(var\(--ui-topbar-h\)\s*\*\s*var\(--qua-page-zoom-inv,\s*1\)\)/,
    '槽内容应让出反向缩放后的顶栏高度，并在 body 上求值以跟随同步的缩放系数',
  )
  assert.match(shell, /zoom:\s*var\(--qua-page-zoom-inv,\s*1\);/, '顶栏应用反向 zoom 抵消页面缩放')
  assert.match(
    tokens,
    /--qua-page-zoom:\s*1;[\s\S]*--qua-page-zoom-inv:\s*1;/,
    '缩放补偿变量应有静态 1 兜底，运行时由 preload 写入精确 zoomFactor',
  )
  assert.doesNotMatch(
    shell,
    /--qua-page-zoom(?:-inv)?:\s*calc\([^;]*env\(titlebar-area-height/,
    '缩放比不得由 env(titlebar-area-height) 推导：env 按 CSS 像素取整，会让非整数缩放档顶栏尺寸漂移',
  )
  assert.match(
    shell,
    /inline-size:\s*calc\(100vw\s*\*\s*var\(--qua-page-zoom,\s*1\)\);/,
    '顶栏宽度应乘回 zoom 覆盖整个视口',
  )
  assert.match(
    shell,
    /minmax\(var\(--topbar-left-min\),\s*calc\(\(var\(--dock-left-w\)\s*\+\s*var\(--dock-rail-w\)\)\s*\*\s*var\(--qua-page-zoom,\s*1\)\)\)/,
    '顶栏左列宽应跟随缩放后的左槽（含窄条）物理宽',
  )
  assert.match(
    shell,
    /minmax\(var\(--topbar-left-min\),\s*calc\(\(var\(--dock-left-w\)\s*\+\s*var\(--dock-rail-w\)\)\s*\*\s*var\(--qua-page-zoom,\s*1\)\)\)\s*minmax\(0,\s*1fr\)\s*var\(--topbar-right-min\);/,
    '顶栏右列只留原生窗口控件安全区，不随右槽宽变化（右端齿轮/工具开关左右槽不漂）',
  )
  const topbarGrid = shell.match(/#topbar\s*\{[\s\S]*?\}/)?.[0] ?? ''
  assert.doesNotMatch(topbarGrid, /--dock-right-w|--dock-right-fit-w/, '顶栏列宽不得再绑定右槽宽')
  assert.match(shell, /env\(titlebar-area-x,\s*0px\)\s*\*\s*var\(--qua-page-zoom,\s*1\)/, '左让位 env 应换算回物理 DIP')
  assert.match(
    shell,
    /env\(titlebar-area-width,\s*100vw\)\)\s*\*\s*var\(--qua-page-zoom,\s*1\)/,
    '右让位 env 应换算回物理 DIP',
  )
  assert.match(shell, /#app > \.dock\s*\{\s*padding-top:\s*var\(--ui-topbar-inset\);/, '槽内容应从固定物理高的顶栏下面开始')
  assert.match(slots, /top:\s*var\(--ui-topbar-inset\);/, '槽宽度手柄同样从顶栏下缘开始')
  assert.match(
    shell,
    /body:not\(\[data-dock-left='closed'\]\)\s*#app\s*\{[^}]*--dock-left-fit-w:\s*max\(\s*var\(--dock-left-w\),\s*calc\(var\(--topbar-left-min\)\s*\*\s*var\(--qua-page-zoom-inv,\s*1\)\)/,
    '缩小时左槽列宽应不小于固定尺寸的顶栏左区（开关＋工具容器），左区与左槽边界不错位',
  )
  assert.doesNotMatch(
    shell,
    /--dock-right-fit-w:\s*max\(\s*var\(--dock-right-w\),\s*calc\(var\(--topbar-right-min\)/,
    '右槽不再为顶栏抬头撑最小宽：右格只留系统窗控安全区',
  )
  assert.match(
    shell,
    /#topbar\s*\{[\s\S]*?min-inline-size:\s*calc\(100vw\s*\*\s*var\(--qua-page-zoom,\s*1\)\);/,
    '顶栏宽度以视口为底：助手切到右槽共享面板/中心标签页时顶栏不被压窄，右端窗控间距不漂',
  )
})

test('两行顶栏：第一行左开关＋左区工具/页签/上行右端组；第二行编辑器抬头放助手、可拖命令条与过滤', () => {
  const html = read('../index.html')
  const shell = read('../src/styles/shell.css')
  const center = read('../src/styles/center.css')
  const chrome = read('../src/ui/chrome/chrome.ts')
  const main = read('../src/main.ts')
  const assistantRail = read('../src/styles/assistant-rail.css')

  const leftHead = html.slice(html.indexOf('id="dock-left-head"'), html.indexOf('class="topbar-main"'))
  const leftToggle = leftHead.indexOf('id="dock-left-collapse"')
  const leftTools = leftHead.indexOf('id="topbar-left-tools"')
  assert(leftToggle >= 0, '左槽开关应住顶栏左区 #dock-left-head（槽收起仍在顶栏里）')
  assert(leftTools > leftToggle, '左区工具容器 #topbar-left-tools 应在固定左开关之后')
  assert(!leftHead.includes('id="topbar-pins"'), '固定左开关与左区容器不混进入口条排序')
  assert(!leftHead.includes('pin-add'), '左区不再有添加入口（第二行也不留 +，只保留第一行 …）')

  const topbarMain = html.slice(html.indexOf('class="topbar-main"'), html.indexOf('id="dock-right-head"'))
  const tabs = topbarMain.indexOf('class="topbar-tabs"')
  const centerTabs = topbarMain.indexOf('id="center-tabs"')
  const tabAdd = topbarMain.indexOf('id="center-tab-add"')
  const tabList = topbarMain.indexOf('id="center-tab-list"')
  const rightPins = topbarMain.indexOf('id="topbar-right-pins"')
  const rightTools = topbarMain.indexOf('id="topbar-right-tools"')
  assert(tabs >= 0 && centerTabs > tabs && tabAdd > centerTabs && tabList > centerTabs, '第一行中部应有左对齐真实页签（关闭/新建 + 在条内）与全部页签入口')
  assert(rightPins > tabList && rightTools > rightPins, '第一行右端顺序：页签 → 上行常用命令区（…）→ 右槽开关')
  assert(topbarMain.includes('id="dock-right-collapse"'), '右槽开关应留在第一行 #topbar-right-tools')
  const axisExit = topbarMain.indexOf('id="axis-exit"')
  assert(
    axisExit > rightTools && axisExit < topbarMain.indexOf('id="dock-right-collapse"'),
    '宽屏退出口在顶栏右端固定工具组里、右槽开关左侧（窗口级控件不浮在正文/窄条上）',
  )
  assert(!topbarMain.includes('data-assistant-toggle'), '助手入口应回到第二行，不在第一行')
  const rightHead = html.slice(html.indexOf('id="dock-right-head"'), html.indexOf('</header>'))
  assert(!/<button\b|topbar-(pins|left-tools|right-pins|right-tools|sync|update)/.test(rightHead), '最右格只留系统窗控安全区，不放按钮')

  const centerHead = html.slice(html.indexOf('id="center-head"'), html.indexOf('id="scroll"'))
  assert(centerHead.includes('id="topbar-pins"'), '可拖命令入口条应搬到第二行 #center-head')
  assert(centerHead.includes('id="center-filter"'), '过滤留在第二行编辑器抬头最右')
  const trailAt = centerHead.indexOf('id="crumbs-trail"')
  const pinAt = centerHead.indexOf('id="topbar-pins"')
  assert(trailAt >= 0 && trailAt < pinAt, '光标路径面包屑应住在第二行左侧、在命令条之前')
  const docRegion = html.slice(html.indexOf('id="doc"'), html.indexOf('id="center-surface"'))
  assert(!docRegion.includes('id="crumbs-trail"'), '旧文档内面包屑行已撤掉：全应用只有第二行这一条')
  assert(/id="center-head"[^>]*\bhidden\b/.test(centerHead), '第二行编辑器抬头模板默认 hidden，只在编辑区由装配层打开')
  assert(!centerHead.includes('id="center-tabs"'), '页签已上移第一行，不再住 #center-head')
  assert(!centerHead.includes('id="dock-right-collapse"'), '右槽开关留在第一行，不再住 #center-head')
  assert(!centerHead.includes('data-assistant-toggle'), '助手入口由装配层插入 #center-head 的 #center-filter 前，不在模板里写死')
  assert(
    main.includes('chrome.centerHeadEl') &&
      main.includes('chrome.centerFilterEl') &&
      main.includes('filter.before(toggle)'),
    '桌面助手入口应插在 Chrome 自持的 #center-head 的 #center-filter 左侧（命令条在左、星标紧贴过滤；Web 不创建）',
  )

  assert.match(
    shell,
    /#topbar\s+\.dock-toggle\[aria-expanded='true'\]\s*\{\s*color:\s*var\(--ui-text-secondary\);/,
    '顶栏左右开关展开态同一条静默状态色',
  )
  assert.match(shell, /\.topbar-left-tools\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0;/, '左区工具容器占满开关之后剩余宽度且可收缩')
  assert.match(
    shell,
    /--topbar-left-tools-min:\s*calc\(2 \* var\(--ui-topbar-btn\) \+ var\(--ui-gap-2\)\);/,
    '左区最小宽默认后退/前进两格按新的顶栏按钮命中区（--ui-topbar-btn）算，页面缩小或槽最窄时不把默认入口挤进更多',
  )
  assert.match(
    shell,
    /--topbar-left-min:\s*calc\([^;]*var\(--topbar-left-tools-min\)/,
    '左格最小宽应含固定开关与左区工具最小宽，左槽收缩时开关与默认后退/前进仍完整可点',
  )
  assert.match(shell, /body\[data-topbar-drop-active='1'\]\s+\.topbar-pins,\s*body\[data-topbar-drop-active='1'\]\s+\.topbar-right-pins,/, '拖放活跃时下行入口条与上行右端命令条都收指针')
  assert.match(shell, /#dock-left-head\s*\{[^}]*min-width:\s*0;[^}]*padding-inline:\s*var\(--topbar-left-pad\)\s+var\(--ui-gap-4\);/, '左区开头让出原生安全区并贴齐左槽纸面')
  assert.match(shell, /body\[data-dock-left='closed'\]\s+#topbar\s*\{[^}]*minmax\(var\(--topbar-left-min\),\s*max-content\)/, '左槽收起后左区工具按内容留宽，不随槽一起藏掉')
  assert.match(shell, /\.topbar-tabs\s*\{[^}]*height:\s*var\(--ui-tab-h\);/, '第一行页签区高度跟随放大后的 --ui-tab-h')
  assert.match(shell, /#topbar \.center-tab,[\s\S]*?-webkit-app-region:\s*no-drag;/, '页签搬进顶栏后逐个标回 no-drag（空白仍可拖窗）')
  assert.match(shell, /\.topbar-pins,\s*\.topbar-right-pins\s*\{[^}]*flex:\s*0 1 auto;[^}]*min-width:\s*0;/, '下行命令条与上行右端命令条都不抢满宽、可收缩')
  assert.match(shell, /\.center-head \.pin-gap\s*\{\s*flex:\s*0 0 0;/, '下行命令条空白带不撑开，左右两段按内容成组靠右')
  assert.match(shell, /\.topbar-right-tools\s*\{[^}]*flex:\s*0 0 auto;[^}]*height:\s*100%;/, '第一行右端右槽开关不参与伸缩、贴安全区左侧')
  assert.match(
    center,
    /\.center-head\s*\{[^}]*position:\s*relative;[^}]*flex:\s*0 0 auto;[^}]*justify-content:\s*flex-end;[^}]*zoom:\s*var\(--qua-page-zoom-inv,\s*1\);[^}]*width:\s*var\(--center-head-w\);[^}]*margin-inline:\s*auto;[^}]*height:\s*var\(--ui-topbar-btn\);[^}]*background:\s*var\(--ui-surface\);/,
    '第二行编辑器抬头应是流内 32px 工具行，底色同正文纸面、反向 zoom 抵消页面缩放、宽度取乘回缩放的 measure 并居中',
  )
  assert.match(
    center,
    /#dock-center\s*\{[^}]*--center-doc-w:\s*min\(var\(--ui-editor-w\),\s*100%\s*-\s*var\(--ui-doc-pad\)\s*\*\s*2\);/,
    '正文栏与抬头共用一条 measure，宽度只在 #dock-center 算一次',
  )
  assert.match(
    center,
    /#dock-center\s*\{[^}]*--center-head-w:\s*min\(\s*calc\(var\(--ui-editor-w\)\s*\*\s*var\(--qua-page-zoom,\s*1\)\),\s*calc\(100%\s*-\s*var\(--ui-doc-pad\)\s*\*\s*2\s*\*\s*var\(--qua-page-zoom,\s*1\)\)\s*\);/,
    '抬头宽度按缩放后的 measure 计算，zoom 坐标系下仍与 #doc 同宽',
  )
  assert.match(center, /#doc\s*\{[^}]*width:\s*var\(--center-doc-w\);/, '#doc 使用同一条正文 measure')
  assert.match(
    shell,
    /body\[data-axis='wide'\]\s+#dock-center\s*\{[^}]*--center-doc-w:\s*calc\(100%\s*-\s*var\(--ui-doc-pad\)\s*\*\s*2\);/,
    '宽屏档同一条 measure 在 #dock-center 放宽到中心可用宽',
  )
  assert.match(
    shell,
    /body\[data-axis='wide'\]\s+#dock-center\s*\{[^}]*--center-head-w:\s*calc\(100%\s*-\s*var\(--ui-doc-pad\)\s*\*\s*2\s*\*\s*var\(--qua-page-zoom,\s*1\)\);/,
    '宽屏档抬头宽度同样乘回缩放，zoom 坐标系下仍与宽屏正文同宽',
  )
  assert.doesNotMatch(center, /\.center-head\s*\{[^}]*pointer-events:\s*none;/, '工具行是正常 chrome，不再穿透给后面的正文')
  assert.match(
    center,
    /\.center-head\s*>\s*#crumbs-trail\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*flex-end;[^}]*flex:\s*0 1000 auto;[^}]*min-inline-size:\s*0;[^}]*max-inline-size:\s*min\(50%,\s*380px\);[^}]*overflow:\s*hidden;/,
    '光标路径只吃右侧入口条之外的剩余宽度，放不下时从左边裁最老祖先',
  )
  assert.match(
    center,
    /#crumbs-trail\[data-collapsed='1'\]\s*\{\s*display:\s*none;/,
    '路径被挤到最小可读宽度以下时整条让位（宽度归还入口条）',
  )
  assert.match(
    center,
    /#crumbs-trail\[data-fade='start'\]\s*\{[^}]*mask-image:/,
    '裁掉最老祖先时左缘渐隐',
  )
  assert.match(
    center,
    /#crumbs-trail \.crumb-ico \.ico\s*\{[^}]*inline-size:\s*var\(--ui-icon-sm\);[^}]*block-size:\s*var\(--ui-icon-sm\);/,
    '路径项图标用 sm 档，不跟 #center-head 的顶栏 20px 图标档放大',
  )
  assert.match(
    center,
    /\.center-head\s*>\s*#crumbs-trail\s*\{[^}]*font-size:\s*var\(--ui-fs-sm\);/,
    '路径面包屑保持 sm 字号（加图标不缩字）',
  )
  assert.match(
    center,
    /\.center-head\s*>\s*\.topbar-pins\s*\{[^}]*flex:\s*1 1 auto;[^}]*justify-content:\s*flex-end;[^}]*min-width:\s*0;/,
    '中间可拖命令条占满助手星标左侧整条、内容靠右成组',
  )
  assert.match(
    center,
    /\.center-head\s*>\s*\.center-filter,\s*\.center-head\s*>\s*\[data-assistant-toggle\]\s*\{[^}]*flex:\s*0 0 auto;/,
    '过滤与助手按钮留在工具行内并排不收缩',
  )
  assert.match(center, /\.center-head\s*>\s*\[data-assistant-toggle\]\s*\{/, '助手入口回到第二行编辑器抬头')
  assert.match(
    center,
    /\.center-surface\s*\{[^}]*padding:\s*0\s+var\(--ui-doc-pad\)\s+var\(--ui-gap-7\);/,
    '中心表面面体不再为覆盖层预留顶距（抬头只在编辑区，非编辑面整行隐藏）',
  )
  assert.doesNotMatch(center, /\.center-head\s*>\s*\.dock-toggle\s*\{/, '中心列抬头不再管右槽开关')
  assert.match(assistantRail, /#center-head \[data-assistant-toggle\]\[data-active='1'\]/, '助手入口激活态挂第二行编辑器抬头')
  assert.doesNotMatch(assistantRail, /#topbar \[data-assistant-toggle\]/, '助手入口样式不再挂第一行顶栏')
  const dockUi = read('../src/ui/dock/dock.ts')
  const iconsUi = read('../src/view/icons.ts')
  assert.match(dockUi, /'qua:dock-left-open'/, '左槽展开态用自绘窗框＋左侧实心条')
  assert.match(dockUi, /'qua:dock-right-open'/, '右槽展开态用自绘窗框＋右侧实心条')
  assert.match(dockUi, /'qua:dock-left-closed'/, '左槽收起态用同外框＋左侧细竖线表达窄边仍在')
  assert.match(dockUi, /'qua:dock-right-closed'/, '右槽收起态用同外框＋右侧细竖线表达窄边仍在')
  assert.doesNotMatch(dockUi, /'qua:dock-empty'/, '槽收起态不再退回空框字形')
  assert.doesNotMatch(dockUi, /lucide:(?:panel-left|panel-right|square)/, '槽开关不再复用 Lucide 面板/方框图标')
  const leftOpenAt = iconsUi.indexOf("'qua:dock-left-open'")
  const rightOpenAt = iconsUi.indexOf("'qua:dock-right-open'")
  const leftClosedAt = iconsUi.indexOf("'qua:dock-left-closed'")
  const rightClosedAt = iconsUi.indexOf("'qua:dock-right-closed'")
  assert.ok(leftOpenAt > 0 && rightOpenAt > leftOpenAt && leftClosedAt > rightOpenAt && rightClosedAt > leftClosedAt, '四个槽开关字形按左右开合顺序排在同表')
  const leftOpenGlyph = iconsUi.slice(leftOpenAt, rightOpenAt)
  const rightOpenGlyph = iconsUi.slice(rightOpenAt, leftClosedAt)
  const leftClosedGlyph = iconsUi.slice(leftClosedAt, rightClosedAt)
  const rightClosedGlyph = iconsUi.slice(rightClosedAt, iconsUi.indexOf('as const', rightClosedAt))
  const dockFrame = '<rect x="3" y="3" width="18" height="18" rx="3" />'
  assert.ok(
    leftOpenGlyph.includes(dockFrame) &&
      rightOpenGlyph.includes(dockFrame) &&
      leftClosedGlyph.includes(dockFrame) &&
      rightClosedGlyph.includes(dockFrame),
    '四个槽开关字形共用同一与 Lucide 同满框的圆角窗框',
  )
  assert.match(leftOpenGlyph, /<rect x="6\.5" y="7" width="3" height="10" rx="1\.5" fill="currentColor" stroke="none" \/>/, '左槽展开态左内嵌粗圆头实心竖条')
  assert.match(rightOpenGlyph, /<rect x="14\.5" y="7" width="3" height="10" rx="1\.5" fill="currentColor" stroke="none" \/>/, '右槽展开态右内嵌粗圆头实心竖条（与左镜像）')
  assert.match(leftClosedGlyph, /<rect x="7\.25" y="7" width="1\.5" height="10" rx="0\.75" fill="currentColor" stroke="none" \/>/, '左槽收起态槽侧细竖线（明显比展开态轻，不留空框）')
  assert.match(rightClosedGlyph, /<rect x="15\.25" y="7" width="1\.5" height="10" rx="0\.75" fill="currentColor" stroke="none" \/>/, '右槽收起态槽侧细竖线（与左镜像）')
  assert.match(chrome, /leftToolsEl:\s*HTMLElement/, 'Chrome 装配接口暴露左区工具容器供装配层填充')
  assert.match(chrome, /rightPinsEl:\s*HTMLElement/, 'Chrome 装配接口暴露第一行右端常用命令容器')
  assert.match(chrome, /const leftToolsEl = must\('topbar-left-tools'\)/, 'Chrome 构造时自持左区工具容器')
  assert.match(chrome, /const rightPinsEl = must\('topbar-right-pins'\)/, 'Chrome 构造时自持第一行右端常用命令容器')
})

test('顶栏图标不另开一档：三档 token 是唯一尺寸源，命中区仍走放大的 --ui-topbar-btn', () => {
  const tokens = read('../src/styles/tokens.css')
  const shell = read('../src/styles/shell.css')
  const center = read('../src/styles/center.css')
  assert.match(tokens, /--ui-icon-md:\s*16px;/, '同层级图标走 md 档（16px）')
  assert.doesNotMatch(tokens, /--ui-icon-topbar/, '不再有覆盖三档的容器图标档 token（第二真相）')
  assert.match(tokens, /--ui-topbar-btn:\s*32px;/, '顶栏/第二行工具按钮命中区应放大到 32px')
  assert.match(tokens, /--ui-tab-h:\s*34px;/, '页签高度应放大到 34px')
  assert.match(tokens, /--ui-fs-topbar:\s*14px;/, '顶栏 chrome 字号应有独立 token（不搭正文档 --ui-fs-md）')
  const compact = tokens.match(/body\[data-density='compact'\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.doesNotMatch(compact, /--ui-fs-topbar/, '紧凑密度不得缩顶栏 chrome 字号')
  assert.match(
    center,
    /\.center-tab\s*\{[^}]*font-size:\s*var\(--ui-fs-topbar\);/,
    '页签标题字号走顶栏 chrome 字号 token，不搭 --ui-fs-md',
  )
  assert.doesNotMatch(
    shell,
    /#topbar \.ico\s*\{/,
    '工具栏不得整面覆盖 `.ico` 档位：否则同层级图标在顶栏 20px、在侧栏与菜单 16px',
  )
  assert.doesNotMatch(shell, /#center-head \.ico\s*\{/, '第二行编辑器抬头与第一行同一档图标')
  assert.match(
    shell,
    /\.topbar-btn,\s*\.center-filter\s*\{[^}]*width:\s*var\(--ui-topbar-btn\);[^}]*height:\s*var\(--ui-topbar-btn\);/,
    '顶栏按钮与过滤按钮共用放大的命中区 token',
  )
})

test('第二行左侧光标路径面包屑：Chrome 自持/阈值让位 + main 按 caret 派生 + pages 走同一口', () => {
  const chrome = read('../src/ui/chrome/chrome.ts')
  const crumb = read('../src/view/crumb.ts')
  const main = read('../src/main.ts')
  const pages = read('../src/app/wiring/pages.ts')
  assert.match(chrome, /renderCrumbs: \(ancestors: readonly Block\[\], find\?: FindBlock, current\?: Block \| null\) => void/, 'Chrome 可见路径只接收祖先链，当前块仅留给读屏定位')
  assert.match(chrome, /buildCrumbTrail\(/, 'DOM 形状与分隔符交互由共享面包屑原语给')
  assert.match(crumb, /renderIcon\(ico, icon\(b\), 'circle-help', 'sm'\)/, '祖先项前画对应图标')
  assert.match(crumb, /tabIconOf\(b, \{ find: input\.find \}\)/, '图标走既有 tabIconOf 链（显式 _icon／身份／类型）')
  assert.doesNotMatch(crumb, /crumb-here/, '当前选中块自身不再进面包屑')
  assert.match(crumb, /here\.setAttribute\('aria-current', 'location'\)/, '当前块以视觉隐藏节点保留读屏位置标记')
  assert.match(main, /chrome\.renderCrumbs\(\[\.\.\.folders, \.\.\.path\.slice\(0, -1\)\], kbGet, path\[path\.length - 1\]!\)/, '祖先可点、当前块不显示但交 Chrome 留读屏标记')
  assert.match(chrome, /ancestors\.length > 0/, '没有祖先（顶层页根自身）整条隐藏')
  assert.match(chrome, /CRUMB_MIN_VISIBLE_WIDTH = 160/, '挤到最小可读宽度以下整条让位')
  assert.match(chrome, /trailEl\.offsetWidth < CRUMB_MIN_VISIBLE_WIDTH/, '阈值按本地未缩放坐标（物理 DIP）比较，页面缩放不改面包屑让位点')
  assert.match(chrome, /new ResizeObserver\(\(\) => syncTrailLayout\(\)\)[\s\S]*?\.observe\(centerHeadEl\)[\s\S]*?\.observe\(pinBarEl\)/, '抬头与入口条尺寸变化时重试路径宽度')
  assert.match(chrome, /trailEl\.dataset\.collapsed = '1'/, '溢出且过窄时写入 collapsed')
  assert.match(main, /function syncCrumbs\(forceHide = false, reset = false\): void \{/, 'main 只有一个光标路径同步入口')
  assert.match(main, /const live = mainEd\.caretBlock\(\)/, '路径以真实光标块为目标')
  assert.match(main, /const path = kb\.pathOf\(targetId\)/, '祖先链沿 parentOf 派生（不入库）')
  assert.match(main, /ed\.events\.selChange = \(\) => \{[\s\S]*?syncCrumbs\(\)/, '选区变化走既有 selChange 事件表刷新路径')
  assert.match(main, /crumbsReady = true/, 'mainEd 就绪前不触达 DOM')
  assert.match(pages, /deps\.syncCrumbs\(true\)/, '表面 tab 装载时收起路径')
  assert.match(pages, /refreshTitle: \(\) => deps\.syncCrumbs\(\)/, '标题刷新命令统一重画光标路径')
})


test('面包屑分隔符是共享的同级选择器入口：两处宿主同一颗按钮，装配层一个菜单口', () => {
  const crumb = read('../src/view/crumb.ts')
  const blockDom = read('../src/view/editor/block-dom.ts')
  const editorEvents = read('../src/view/editor/editor-events.ts')
  const chrome = read('../src/app/wiring/chrome.ts')
  const wiringEvents = read('../src/app/wiring/editor-events.ts')
  const crumbMenu = read('../src/app/wiring/crumb-menu.ts')
  const main = read('../src/main.ts')
  assert.match(crumb, /el\.className = 'crumb-sep'/, '分隔符是共享按钮原语，不再只是带 aria-hidden 的 span')
  assert.match(crumb, /el\.dataset\.crumbSepFor = parent\.id/, '分隔符带前一块身份，供同级解析')
  assert.match(crumb, /el\.setAttribute\('aria-haspopup', 'menu'\)/, '分隔符声明弹出菜单语义')
  assert.match(crumb, /onSiblings\(parent\.id, next\.id, el\.getBoundingClientRect\(\), el\)/, '锚点取分隔符真实矩形')
  assert.match(blockDom, /buildCrumbTrail\(\{[\s\S]*?cellClass: 'blk-context-cell'/, '行首上下文走同一原语（不是第二份 DOM）')
  assert.match(editorEvents, /dataset\.crumbSepFor !== undefined/, '行首上下文点击走事件委托')
  assert.match(editorEvents, /br\.crumbSiblings\?\.\(/, 'view 只报语义，不直接认识菜单')
  assert.match(chrome, /onCrumbSiblings: deps\.openCrumbSiblings/, '中心路径的分隔符接同一口')
  assert.match(wiringEvents, /crumbSiblings: deps\.crumbSiblings/, '编辑器视图事件透传同一口')
  assert.match(crumbMenu, /childrenKnown\(parentId\)/, '部分装载时已装层用现算子块，不拿内存空表当没有')
  assert.match(crumbMenu, /client\.indexChildren\(parentId\)/, '未装层按索引读前一块的直接子块')
  assert.match(crumbMenu, /openActionOf\(mods\)/, '选中项修饰键在菜单选中时现读')
  assert.match(main, /setupCrumbMenu\(\{/, '菜单由一个装配入口建立')
  assert.match(main, /openCrumbSiblings: \(parentId, nextId, anchor, trigger\) => crumbMenu\.open/, '第二行路径与行首上下文共存')
  assert.match(main, /crumbSiblings: \(parentId, nextId, anchor, trigger\) => crumbMenu\.open/, '编辑器事件委托共用同一入口')
  assert.match(main, /function locateMainBlock\(blockId: string\): boolean \{/, '已装进当前中心时先就地定位，不重置视图')
  assert.match(main, /if \(action === 'center' && locateMainBlock\(blockId\)\) return/, '中心落点成功时不走二次打开')
})

test('preload 用 webFrame zoom 写入补偿变量并在 resize（缩放触发）时同步', () => {
  const preload = read('../electron/preload.ts')
  assert.match(preload, /webFrame\.getZoomFactor\(\)/, 'preload 应读当前页面 zoomFactor')
  assert.match(preload, /setProperty\('--qua-page-zoom',\s*zoom\.zoom\)/, '应写入 --qua-page-zoom')
  assert.match(preload, /setProperty\('--qua-page-zoom-inv',\s*zoom\.inverse\)/, '应写入 --qua-page-zoom-inv')
  assert.match(preload, /addEventListener\('resize',\s*syncPageZoom\)/, '缩放触发 resize 时应刷新补偿变量')
})

test('退出口住顶栏右端工具组：不另占 fixed 浮层去压右窄条的页签按钮', () => {
  const shell = read('../src/styles/shell.css')
  const axis = read('../src/app/wiring/axis.ts')
  assert.match(axis, /getElementById\('axis-exit'\)/, '退出口取模板里的顶栏按钮')
  assert.doesNotMatch(axis, /document\.body\.appendChild\(exitEl\)/, '退出口不吸附在 body 上')
  assert.doesNotMatch(shell, /\.axis-exit\s*\{[^}]*position:\s*fixed/, '退出口不再用 fixed 压在右侧窄条那一列')
})

test('侧边窄条出现时，mac／浏览器的右槽开关落进右窄条一列正中；右上窗控占位的平台不套用', () => {
  const rail = read('../src/styles/dock-rail.css')
  const tokens = read('../src/styles/tokens.css')
  const valueOf = (name: string) => tokens.match(new RegExp(`${name}:\\s*(\\d+)px`))?.[1]
  assert.equal(valueOf('--ui-dock-rail-w'), '44', '窄条一列宽 44px')
  assert.equal(valueOf('--ui-topbar-btn'), '32', '开关命中区宽 32px')
  assert.equal(valueOf('--ui-gap-3'), '6', '两侧各 6px 才居中（(44 - 32) / 2）')
  assert.match(
    rail,
    /body\[data-dock-rail='1'\]\[data-platform='darwin'\],\s*body\[data-dock-rail='1'\]:not\(\[data-platform\]\)\s*\{\s*--topbar-right-pad:\s*0px;\s*\}/,
    '右格不让原生安全区，右区工具才贴得到窗口右边',
  )
  assert.match(
    rail,
    /body\[data-dock-rail='1'\]\[data-platform='darwin'\]\s+\.topbar-main,\s*body\[data-dock-rail='1'\]:not\(\[data-platform\]\)\s+\.topbar-main\s*\{\s*padding-inline-end:\s*var\(--ui-gap-3\);\s*\}/,
    '右端留 6px：开关中心与窄条中心同轴，前面的入口收在窄条左缘',
  )
})
