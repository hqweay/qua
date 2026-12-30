import { win32 } from 'node:path'

export function systemBrowserCandidates(platform, env = process.env) {
  if (platform === 'win32') {
    const path = win32.join
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((dir) => [
        path(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ])
  }
  if (platform === 'darwin') return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  if (platform === 'linux') return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']
  return []
}
