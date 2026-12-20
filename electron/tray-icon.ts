/**
 * 托盘图标的资源路径与尺寸档（纯函数，无 Electron import，单测与壳共用）。
 *
 * 资源必须同时覆盖开发目录（`appPath/build/`）与安装包 `resources/`：
 * `build/` 不在 electron-builder 的 `files` 里，打包后只能读 `extraResources` 拷到
 * `resources/` 的那份；只查 asar 里会落空，退回 exe 图标在无外壳时就是空图。
 */
import { join } from 'node:path'

export interface TrayIconLocations {
  platform: string
  appPath: string
  resourcesPath?: string | null
}

export interface TrayIconRepresentation {
  size: number
  scaleFactor: number
}

/** 按平台给出托盘小图标像素档；Windows 托盘随 DPI 从 16 到 32 物理像素。 */
export function trayIconRepresentations(platform: string): readonly TrayIconRepresentation[] {
  if (platform === 'win32') {
    return [
      { size: 16, scaleFactor: 1 },
      { size: 20, scaleFactor: 1.25 },
      { size: 24, scaleFactor: 1.5 },
      { size: 28, scaleFactor: 1.75 },
      { size: 32, scaleFactor: 2 },
    ]
  }
  if (platform === 'darwin') {
    return [
      { size: 16, scaleFactor: 1 },
      { size: 32, scaleFactor: 2 },
    ]
  }
  return [
    { size: 16, scaleFactor: 1 },
    { size: 24, scaleFactor: 1.5 },
    { size: 32, scaleFactor: 2 },
  ]
}

/** 候选顺序：开发目录优先，再退到安装包 resources；Windows 优先 ico，其它平台优先 png。 */
export function trayIconCandidates(locations: TrayIconLocations): string[] {
  const names = locations.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  const roots = [join(locations.appPath, 'build')]
  if (locations.resourcesPath) roots.push(locations.resourcesPath)
  const out: string[] = []
  for (const root of roots) {
    for (const name of names) out.push(join(root, name))
  }
  return out
}
