/**
 * 本机接口 token 的主进程持有：设备态文件（userData 下），设置面可看可轮换。
 *
 * 不是机密托管（那是 AI 钥匙串的口径）——这枚 token 的用途是让调用方能把凭据抄进
 * 浏览器插件，持有人在设置面看得见它才有意义；本机回环 + Host 白名单是它的边界。
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface ApiTokenStore {
  token: () => string
  rotate: () => string
}

const newToken = (): string => randomBytes(32).toString('hex')

export function createApiTokenStore(file: string): ApiTokenStore {
  let cached: string | null = null

  const persist = (token: string): void => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ token }), { mode: 0o600 })
    try {
      chmodSync(file, 0o600)
    } catch {
      // 平台不支持 chmod 时静默——回环边界不依赖文件权限
    }
  }

  const load = (): string => {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { token?: unknown }
      if (typeof raw.token === 'string' && raw.token.length >= 32) return raw.token
    } catch {
      // 没有/坏了就生成新的：token 不是内容，轮换一次的代价是插件重抄一遍
    }
    const token = newToken()
    persist(token)
    return token
  }

  return {
    token: () => (cached ??= load()),
    rotate: () => {
      cached = newToken()
      persist(cached)
      return cached
    },
  }
}
