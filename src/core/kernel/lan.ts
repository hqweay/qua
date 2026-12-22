/** 局域网访问的共享形状（主进程信息面 + 设置面 + 浏览器引导）。 */
export interface LanLibrarySummary {
  id: string
  name: string
}

export interface LanAccessInfo {
  /** 用户开关：是否允许局域网访问（可持久化） */
  enabled: boolean
  /** 实际监听状态（端口占用/启动失败时 enabled=true 但 running=false） */
  running: boolean
  port: number | null
  /** 局域网可访问的基地址（`http://<ip>:<port>/`） */
  urls: string[]
  /** 本次开启周期的配对码（关闭/重启/重新开启都会换） */
  code: string
  libraries: LanLibrarySummary[]
  activeLibraryId: string | null
  error?: string
}

export const LAN_DEFAULT_PORT = 31416
export const LAN_COOKIE = 'qua_lan_session'
