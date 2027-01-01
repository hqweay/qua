import { userInfo } from 'node:os'

export function requireElectronDesktop() {
  // 正常桌面会话也继承包名。受限账户启动 Chromium 读取 icudtl.dat 时可能触发系统错误窗。
  if (process.platform === 'win32' && process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY
    && /^CodexSandbox(?:Offline|Online)$/i.test(userInfo().username)) {
    throw new Error('请在正常的 Windows 桌面会话运行 Electron 检查。当前为 Codex 受限账户，已在启动前停止。')
  }
}
