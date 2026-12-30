/**
 * 更新（**按需检查 ＋ 应用内下载**）：问 GitHub 有没有比当前更新的发布；有就把状态交给
 * 「设置 → 关于」页，用户点下载后把对应平台的安装包下到「下载」目录，再问一句
 * 「现在退出并打开安装包吗」。
 *
 * ## 为什么不是「后台下载 → 点一下重启就换好」
 *
 * 那条路在 macOS 上由 Squirrel.Mac 完成，而它判断「这个新包是不是我发的」**只靠代码签名**；
 * 当前发布形态是未签名（`mac.identity: null`、不公证）⇒ 更新装不进去。Windows 上未签名
 * 虽然装得进去，但「静默换版本」会和「数据格式还在动」叠在一起（库 schema 还会加版本），
 * beta 阶段宁可让用户亲手做一次「我知道我升级了」的动作。
 *
 * 所以这一版省掉的是「去发布页找文件、下载、再打开」——安装包由应用自己下、自己打开，
 * 最后一步（拖进「应用程序」／走安装器）仍由用户完成。签名定下来以后，换掉的只是
 * 「下载 → 打开」这一段；「有没有新版」与「哪个安装包」这两份判据（`./pick.ts`）原样继续用。
 *
 * ## 运行期检查，但不自动安装
 *
 * 主进程在应用运行期间每 4 小时查一次（首查延迟 20 秒）；发现新版本只广播一份状态，
 * 由顶栏红点提示，用户点红点才走已有的「发现新版本」原生框。关于页仍可随时拉取状态。
 * 检查失败静默，下载/安装仍由用户显式触发。
 */
import { BrowserWindow, app, dialog, shell, type MessageBoxOptions } from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { t } from '../../src/core/infra/msg'
import type { Transport } from '../net/transport.ts'
import { downloadUpdate } from './download.ts'
import { pickLatest, type UpdateCheck } from './pick.ts'

/**
 * 发布源：本仓公开的 Releases。
 *
 * 不带 token：未认证的限流是 60 次/小时（按来源 IP），而缓存新鲜期是 5 小时
 * ——用不到凭据，也就不在用户机器上放一个 token。未发布的版本未认证看不见，正好让
 * 「发布动作在人手上」这条口径不需要额外机制。
 */
const FEED_URL = 'https://api.github.com/repos/hqweay/qua/releases?per_page=20'

/** 缓存新鲜期：打开关于页时先信 5 小时内的结果，重启／反复打开不反复发请求 */
const CACHE_TTL_MS = 5 * 60 * 60 * 1000

/**
 * 自检注入点（只有 `checks/electron-smoke.mjs` 用）：一个 releases 载荷文件，替代网络。
 * 有了它，「检查 → 判定 → 页面状态」这条链能整条验，且不依赖外网。
 */
const FEED_FIXTURE = process.env.QUA_UPDATE_FEED ?? ''

/**
 * 自检注入点：下载目录。默认是用户的「下载」文件夹——自检不许往那里写东西。
 */
const DOWNLOAD_DIR = process.env.QUA_UPDATE_DOWNLOAD_DIR || ''

const CACHE_FILE = 'update-check.json'
/** 网络请求的上限：查更新不许把界面拖住 */
const FETCH_TIMEOUT_MS = 10_000

interface Cache {
  checkedAt: number
  releases: unknown
}

/** 一次可安装的更新（`pickLatest` 的 available 分支） */
type Available = Extract<UpdateCheck, { kind: 'available' }>

/** 「关于」页要的那一份事实：身份 ＋ 这一次检查的结果 */
export interface UpdaterStatus {
  current: string
  platform: string
  arch: string
  state: 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'ready' | 'unavailable'
  /** 有新版时的版本号（下载中／已下载也带着） */
  next?: string
  /** 这一版的发布说明（点击状态行时在页内展开；空串＝没写） */
  notes?: string
  /** 下载进度百分数（0..100） */
  percent?: number
  /** 这一次结论对应的检查时刻（缓存命中时是缓存时刻） */
  checkedAt?: number
  /** 检查失败的原因（只给排障看，页面只说「现在检查不了」） */
  error?: string
  /** 失败的类型：限流要单独说，别把「等一会儿」说成「连不上」 */
  reason?: 'rate-limited' | 'network' | 'bad-payload' | 'no-release'
}

/** 发布源请求失败：`kind` 决定页面/弹窗怎么说 */
class FeedError extends Error {
  constructor(
    readonly kind: 'rate-limited' | 'network',
    message: string,
  ) {
    super(message)
  }
}

export interface Updater {
  /** 静默查一次（不弹框）；`force` 为真时绕过缓存。页面打开时用 */
  refresh(force: boolean): Promise<UpdaterStatus>
  /** 用户主动点的：查完／下载完／装不装的询问都走原生框；返回收尾后的状态 */
  checkNow(): Promise<UpdaterStatus>
  /** 当前下载进度（0..1）；没有下载时为 null——新建窗口据此补上系统进度条 */
  progress(): number | null
}

export function createUpdater(opts: {
  userData: string
  /** 只检查 renderer 是否已保存；安装器打开失败时必须让原窗口保持可用。 */
  prepareToQuit?: () => Promise<boolean>
  /** 出站传输（组合根装 trace／夹具）；更新走 `net.fetch` 那条 */
  http: Transport
  /** 系统进度条（Dock／任务栏）；`null` ＝收掉 */
  onProgress?: (progress: number | null) => void
}): Updater {
  const cacheDir = join(opts.userData, 'cache')
  const cachePath = join(cacheDir, CACHE_FILE)
  const downloadDir = DOWNLOAD_DIR || app.getPath('downloads')
  // 运行时平台/架构：挑安装包只看事实，不看编译期假设
  const target = { platform: process.platform, arch: process.arch }

  let latest: Available | null = null
  let downloaded: { version: string; path: string } | null = null
  /** 下载进度百分数；`null` ＝没在下载 */
  let percent: number | null = null
  let busy = false
  /** 「装不装」那个框已经开着：页面按钮可能被重复点，别叠第二张 */
  let prompting = false
  /** 最近一次检查的落点：有值表示「查过了」，`error` 为空表示是一次成功结论 */
  let lastAt: number | null = null
  let lastError: string | null = null
  let lastReason: UpdaterStatus['reason'] | null = null

  function readCache(): Cache | null {
    try {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<Cache>
      if (typeof raw.checkedAt !== 'number' || Date.now() - raw.checkedAt > CACHE_TTL_MS) return null
      return Array.isArray(raw.releases) ? { checkedAt: raw.checkedAt, releases: raw.releases } : null
    } catch {
      // 没有缓存 / 读坏了 / 旧格式：都按「没有缓存」处理，不是错误
      return null
    }
  }

  function writeCache(releases: unknown, checkedAt: number): void {
    try {
      mkdirSync(cacheDir, { recursive: true })
      const cache: Cache = { checkedAt, releases }
      writeFileSync(cachePath, JSON.stringify(cache))
    } catch (e) {
      // 缓存写不进去只影响「下次少发一个请求」，不影响这次结论
      console.warn('[updates] cache write failed', e instanceof Error ? e.message : String(e))
    }
  }

  async function load(): Promise<unknown> {
    if (FEED_FIXTURE) {
      /**
       * 自检注入：读一份本地载荷替代网络。**刻意让出一次宏任务**——
       * 网络本来就是异步的；注入若比真实路径快成同步，自检看到的时序在真机上不存在
       * （状态和首帧一起落地，于是「状态变了页面要重画」这条断言变成恒绿）。
       */
      await new Promise((resolve) => setTimeout(resolve, 50))
      return JSON.parse(readFileSync(FEED_FIXTURE, 'utf8'))
    }
    const res = await opts.http(FEED_URL, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': `qua/${app.getVersion()}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!res.ok) {
      // 403／429 是**限流**，不是「连不上」：说成同一句话会把「等一分钟」误导成「查网络」
      const kind = res.status === 403 || res.status === 429 ? 'rate-limited' : 'network'
      throw new FeedError(kind, `release feed responded ${res.status}`)
    }
    return (await res.json()) as unknown
  }

  /**
   * 上次已经下过同一个版本（用户点过「稍后」/ 重启过应用）：文件字节数对得上就认领，
   * 不再重下一遍 150MB。对不上就当没下过，等用户点了再重下。
   */
  function reuseDownload(result: Available): void {
    if (!result.asset) {
      downloaded = null
      return
    }
    const path = join(downloadDir, basename(result.asset.name))
    try {
      downloaded = existsSync(path) && statSync(path).size === result.asset.size ? { version: result.next, path } : null
    } catch {
      downloaded = null
    }
  }

  /** 页面要的那一份事实。状态优先级：正在下载 → 已下载 → 有新版 → 检查中 → 上次结论 */
  function snapshot(): UpdaterStatus {
    const base = {
      current: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      checkedAt: lastAt ?? undefined,
    }
    if (percent !== null) return { ...base, state: 'downloading', next: latest?.next, notes: latest?.notes, percent }
    if (downloaded) return { ...base, state: 'ready', next: downloaded.version, notes: latest?.notes }
    if (latest) return { ...base, state: 'available', next: latest.next, notes: latest.notes }
    if (busy) return { ...base, state: 'checking' }
    if (lastError) return { ...base, state: 'unavailable', error: lastError, reason: lastReason ?? undefined }
    if (lastAt !== null) return { ...base, state: 'uptodate' }
    return { ...base, state: 'idle' }
  }

  /**
   * 一次检查。`present` 决定要不要弹框（用户主动点）；`useCache` 决定要不要信 5 小时内的结果。
   * 两条分开，是因为「打开页面静默拉一次」与「点按钮问一次现在的事实」是两种意图。
   */
  async function run(mode: { present: boolean; useCache: boolean }): Promise<UpdaterStatus> {
    if (busy) return snapshot()
    busy = true
    try {
      const cached = mode.useCache ? readCache() : null
      let releases: unknown
      let checkedAt: number
      if (cached) {
        releases = cached.releases
        checkedAt = cached.checkedAt
      } else {
        checkedAt = Date.now()
        try {
          releases = await load()
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e)
          lastReason = e instanceof FeedError ? e.kind : 'network'
          lastAt = checkedAt
          // 静默拉取失败是**静默**的（页面只显示「现在检查不了」）；用户主动问才弹框说明
          if (mode.present) await sayUnavailable()
          return snapshot()
        }
        writeCache(releases, checkedAt)
      }

      const result = pickLatest(releases, app.getVersion(), target)
      lastAt = checkedAt
      lastError = result.kind === 'unavailable' ? result.reason : null
      lastReason = result.kind === 'unavailable' ? result.reason : null
      // 状态只在这里落地；换版本时旧安装包的「已下载」不再算数
      if (result.kind === 'available') {
        if (!latest || latest.next !== result.next) reuseDownload(result)
        latest = result
      } else {
        latest = null
        downloaded = null
      }
      // 走到这里才轮到「用户主动问」：已经下好的直接问装不装，别让他再点一次下载
      if (mode.present) {
        if (downloaded) await promptInstall()
        else await report(result)
      }
    } finally {
      busy = false
    }
    return snapshot()
  }

  async function ask(options: MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
  }

  async function sayUnavailable(): Promise<void> {
    const limited = lastReason === 'rate-limited'
    await ask({
      type: 'warning',
      title: t('app.name'),
      message: limited ? t('update.rateLimited') : t('update.failed'),
      detail: limited ? t('update.rateLimitedDetail') : t('update.failedDetail'),
      buttons: [t('update.ok')],
    })
  }

  async function openRelease(url: string): Promise<void> {
    await shell.openExternal(url).catch((e: unknown) => {
      console.warn('[updates] open release page failed', e instanceof Error ? e.message : String(e))
    })
  }

  /**
   * 说明全文的家是「设置·关于」页里那块可滚动的说明区。
   *
   * 原生框的 `detail` **不能滚动**：几百字发布说明会把框撑得高过屏幕，底部按钮点不到
   * （实测）。所以弹窗只说版本与动作，长文只在这一页出现；下面那颗「查看更新说明」
   * 就是走过去的路。
   */
  function openAboutPage(): void {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    win?.webContents.send('qua:open-settings', 'about', true)
  }

  async function report(result: UpdateCheck): Promise<void> {
    if (result.kind === 'available') {
      // 挑不到本平台的安装包（比如资产命名变了）⇒ 不推一个走不通的下载，退回发布页
      const canDownload = result.asset !== null
      // 有说明才给这颗按钮：空说明跳过去只会看到一行「没有发布说明」
      const hasNotes = result.notes !== ''
      const buttons: string[] = []
      if (canDownload) buttons.push(t('update.download'))
      if (hasNotes) buttons.push(t('update.viewNotes'))
      buttons.push(t('update.openRelease'), t('update.later'))
      const detail = t('update.availableDetail', { current: result.current, next: result.next })
      const r = await ask({
        type: 'info',
        title: t('app.name'),
        message: t('update.availableTitle', { next: result.next }),
        detail: canDownload ? `${detail}\n\n${t('update.downloadHint')}` : detail,
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
        noLink: true,
      })
      // 按**标签**认动作而不是按下标：按钮随「有没有安装包／有没有说明」增减，下标会漂
      const picked = buttons[r.response] ?? ''
      if (canDownload && picked === t('update.download')) {
        await beginDownload(result)
        return
      }
      if (picked === t('update.viewNotes')) {
        openAboutPage()
        return
      }
      if (picked === t('update.openRelease')) await openRelease(result.url)
      return
    }
    if (result.kind === 'up-to-date') {
      await ask({
        type: 'info',
        title: t('app.name'),
        message: t('update.upToDate'),
        detail: t('update.upToDateDetail', { current: result.current }),
        buttons: [t('update.ok')],
      })
      return
    }
    await sayUnavailable()
  }

  async function beginDownload(result: Available): Promise<void> {
    // 注意：这里**不能**看 `busy`——`report` 是在「检查」那一笔还没收尾时调用它的，
    // 那一刻 busy 必然为真。重入由页面按钮置灰＋原生模态框挡住，不靠这个标志。
    if (!result.asset) return
    busy = true
    percent = 0
    opts.onProgress?.(0)

    let path: string
    try {
      path = await downloadUpdate(result.asset, {
        dir: downloadDir,
        userAgent: `qua/${app.getVersion()}`,
        fetch: opts.http,
        onProgress: (p) => {
          const next = p.total > 0 ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0
          if (next === percent) return
          percent = next
          opts.onProgress?.(next / 100)
        },
      })
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      console.warn('[updates] download failed', reason)
      busy = false
      percent = null
      opts.onProgress?.(null)
      const r = await ask({
        type: 'warning',
        title: t('app.name'),
        message: t('update.downloadFailed'),
        detail: t('update.downloadFailedDetail', { reason }),
        buttons: [t('update.openRelease'), t('update.ok')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      if (r.response === 0) await openRelease(result.url)
      return
    }

    busy = false
    percent = null
    downloaded = { version: result.next, path }
    opts.onProgress?.(null)
    await promptInstall()
  }

  /** 安装包已下载：问一句再退出，避免用户正在写东西时被直接关掉 */
  async function promptInstall(): Promise<void> {
    const d = downloaded
    if (!d || prompting) return
    prompting = true
    try {
      const r = await ask({
        type: 'info',
        title: t('app.name'),
        message: t('update.downloadedTitle'),
        detail: t('update.downloadedDetail', { path: d.path }),
        buttons: [t('update.quitAndOpen'), t('update.later')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      if (r.response !== 0) return
      if (opts.prepareToQuit && !(await opts.prepareToQuit())) return
      // 先打开安装包再退出：打开失败就留在应用里把原因说清楚，不制造「应用没了、包也没开」的死局
      const err = await shell.openPath(d.path)
      if (err) {
        // 文件被用户挪走/删掉：把「已下载」状态作废，下次点会重新下载，而不是永远卡在这个死路
        if (!existsSync(d.path)) {
          downloaded = null
        }
        await ask({
          type: 'warning',
          title: t('app.name'),
          message: t('update.openFailed'),
          detail: t('update.openFailedDetail', { path: d.path, reason: err }),
          buttons: [t('update.ok')],
        })
        return
      }
      app.quit()
    } finally {
      prompting = false
    }
  }

  return {
    refresh(force: boolean): Promise<UpdaterStatus> {
      if (busy) return Promise.resolve(snapshot())
      return run({ present: false, useCache: !force })
    },
    async checkNow(): Promise<UpdaterStatus> {
      if (busy) return snapshot()
      if (downloaded) {
        await promptInstall()
        return snapshot()
      }
      if (latest) {
        await report(latest)
        return snapshot()
      }
      return run({ present: true, useCache: false })
    },
    progress(): number | null {
      return percent === null ? null : percent / 100
    },
  }
}
