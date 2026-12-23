/**
 * 设备目录解析（App 主进程与无窗 CLI 共用一份口径）。
 *
 * 两棵目录树互不混：
 *   - userData：Electron app 数据（token、AI 设置、日志）；CLI 的 `--user-data-dir=` 同义。
 *   - quaDataRoot：用户的库（`app.json` 注册表 + `repos/`）；`--qua-data-dir=` 直接指定；
 *     未指定但显式给了 `--user-data-dir=` 时跟着走 `<userData>/qua-data`（测试隔离）；
 *     否则是系统文档目录下的 `Qua`。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

export const APP_ID = 'net.leay.qua'

export function resolveUserDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
  override?: string,
): string {
  if (override !== undefined && override !== '') return override
  if (platform === 'win32') {
    const appData = env.APPDATA !== undefined && env.APPDATA !== '' ? env.APPDATA : join(home, 'AppData', 'Roaming')
    return join(appData, APP_ID)
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', APP_ID)
  const xdg = env.XDG_CONFIG_HOME !== undefined && env.XDG_CONFIG_HOME !== '' ? env.XDG_CONFIG_HOME : join(home, '.config')
  return join(xdg, APP_ID)
}

export function resolveQuaDataRoot(options: {
  /** 显式 `--qua-data-dir=`（最高优先级） */
  dataDir?: string
  /** 显式 `--user-data-dir=`；未给 `dataDir` 时库根跟随 `<userData>/qua-data` */
  explicitUserDataDir?: string
  userDataDir: string
  documentsDir: string
}): string {
  if (options.dataDir !== undefined && options.dataDir !== '') return options.dataDir
  if (options.explicitUserDataDir !== undefined && options.explicitUserDataDir !== '') {
    return join(options.explicitUserDataDir, 'qua-data')
  }
  return join(options.documentsDir, 'Qua')
}
