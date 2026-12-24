/**
 * 资产对象的纯函数层（零 DOM、零存储）。
 *
 * 资产不是正文实体：正文里只存一个内容 hash，字节住在资产库。这里只回答
 * 「这份字节的地址是什么、它是什么类型、它是否在允许入图片的范围内」——
 * 不碰 IndexedDB／文件系统，也不做渲染。
 *
 * 为什么 hash 要用内容算：同一张图贴两次应该只有一份字节；地址由内容决定，
 * 去重、校验、跨设备复制都不需要额外的 id 映射。
 */
import type { AssetRef, AssetSource } from '../model/model.ts'

/** 资产对象的内容元信息；字节本身由资产库持有。 */
export interface AssetMeta {
  /** SHA-256(原始字节) 的小写 hex */
  hash: string
  mime: string
  /** 字节数 */
  size: number
  /** 视觉媒体的显示宽（EXIF 已校正）；非视觉媒体没有这一格 */
  w?: number
  /** 视觉媒体的显示高 */
  h?: number
  /** 入库时刻（墙钟毫秒，仅用于诊断/GC，不参与内容身份） */
  createdAt: number
  /**
   * 书元数据里的书名（EPUB OPF 等；插入时写进块的行，不当作显示的第二真相）。
   * 只有本次入库路径会带上；持久索引不带也不影响——块的行才是名字。
   */
  title?: string
}

/** 单份资产的删除失败（可按原 hash 重试；失败时行与文件至多留下可再次清掉的残件） */
export interface AssetDeleteFailure {
  hash: string
  error: string
}

/** 单次 IPC 删除批上限：渲染层按此分片，主进程按此拒收超大批 */
export const ASSET_DELETE_BATCH = 5000

/**
 * 一次按 hash 删除资产的结果。
 *
 * 语义是**幂等**的：不存在的 hash 也算已删（`deleted`）；`failed` 逐 hash 报告原因，
 * 不因一份失败而中断整批——调用方据 `deleted` 算真实释放量。
 */
export interface AssetDeleteResult {
  deleted: string[]
  failed: AssetDeleteFailure[]
}

/**
 * 行内资产在**此刻**看到的样子。
 *
 * `state` 是派生值，不落盘：`missing` 是「库里没有这份 hash」，`unavailable`
 * 是「资产库本身打不开」——两者给用户的建议不同，不能压成一个。
 *
 * `pending` 是**同步在途**：引用它的块已经到了、这一轮的字节还没落。把它当 missing 说
 * 「图片不可用」是在拿「不知道」冒充「没有」，用户会去找一张其实正在下载的图。
 * 它由同步出口显式登记，落盘完成转 `ready`，回合结束仍缺才转 `missing`。
 */
export interface AssetView {
  state:
    | 'unknown'
    | 'ready'
    | 'changed'
    | 'pending'
    | 'missing'
    | 'offline'
    | 'unreadable'
    | 'unavailable'
  mime?: string
  /** 已解析的对象 URL；pending/未知/缺失/离线/不可用时没有 */
  url?: string
  w?: number
  h?: number
  /** 字节数（库内来自资产行，库外来自引用快照） */
  size?: number
  /**
   * 外部文件探测到的版本（毫秒）。离线时它是**最后已知版本**，用于请求缓存封面；
   * 库内资产没有这一格（内容寻址，hash 就是版本）。
   */
  mtime?: number
  /** 已有一份答案、又发起了显式重试：界面继续画旧状态，动作位显示「检查中」 */
  checking?: boolean
  /** 来源是否随库走：外部引用不随库备份/同步 */
  source?: 'owned' | 'external'
}

/**
 * **这一格里现在有没有可取的字节**：`ready` 与 `changed` 都有。
 *
 * `changed` 是「文件在、只是换过版」——它仍能打开与显示，提示漂移是另一层的事。
 * 各个「能不能画/能不能点」的判断都读这一格，别各自写 `state === 'ready'`：
 * 漏一处就会让换过版的外部文件变成一张空占位，而且不报错。
 */
export function assetViewUsable(view: AssetView): view is AssetView & { url: string } {
  return (view.state === 'ready' || view.state === 'changed') && view.url !== undefined
}

/**
 * **从外部拿到的元信息只信形状对的**（IPC 回信、同步回报都可能不是我们写的那一份）。
 *
 * 坏形状当「没有元信息」：一处放宽、另一处收紧，会让同一份坏行在一个面上显示、
 * 在另一个面上缺失——而两者都看起来正常。
 */
export function assetMetaFrom(value: unknown): AssetMeta | null {
  if (!value || typeof value !== 'object') return null
  const m = value as Record<string, unknown>
  if (typeof m.hash !== 'string' || typeof m.mime !== 'string' || typeof m.size !== 'number') return null
  return {
    hash: m.hash,
    mime: m.mime,
    size: m.size,
    ...(typeof m.w === 'number' ? { w: m.w } : {}),
    ...(typeof m.h === 'number' ? { h: m.h } : {}),
    createdAt: typeof m.createdAt === 'number' ? m.createdAt : 0,
    ...(typeof m.title === 'string' && m.title.trim() !== '' ? { title: m.title.trim() } : {}),
  }
}

/** 图片入库上限：挡住误贴的超大文件，不拿内存和配额赌博。 */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024
/** Markdown 文档上限：正文要整份解析进 DOM，不按书的上限放行。 */
export const MAX_MARKDOWN_BYTES = 25 * 1024 * 1024
/**
 * 非图片资产的入库上限（书与其他任意文件共用一档）：
 * 一本 200 MB 的书是常态，而图超过 25 MB 基本是误操作。
 * 这是**整份进内存**路径的临时上限——桌面端路径流式入库落地后它只剩「粘贴」这一条
 * 无路径入口的守卫，数值到时再议。阅读器按 range 取字节，所以书不吃这条路的内存。
 */
export const MAX_FILE_BYTES = 200 * 1024 * 1024
/** 解码后的像素上限：压缩炸弹的字节可能很小，但解码会吃内存。 */
export const MAX_IMAGE_PIXELS = 50_000_000

/** v1 只开这些图片类型；SVG/HEIC 等明确拒绝，不静默降级成文件图标。 */
export const IMAGE_MIME_ALLOWLIST = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const

export type ImageMime = (typeof IMAGE_MIME_ALLOWLIST)[number]

export function isSupportedImageMime(mime: string): mime is ImageMime {
  return (IMAGE_MIME_ALLOWLIST as readonly string[]).includes(mime)
}

/**
 * 书的两种格式。**书是字节，不是字**：它们只以 `_asset` 的 hash 进库，正文不进库。
 *
 * 判据只认字节嗅出来的 mime（不信文件名/`File.type`）——改个后缀就能让阅读器
 * 换错引擎，而那不会报错。
 */
export const BOOK_MIME_ALLOWLIST = ['application/pdf', 'application/epub+zip', 'text/markdown'] as const

export type BookMime = (typeof BOOK_MIME_ALLOWLIST)[number]
export type BookKind = 'pdf' | 'epub' | 'markdown'

export function isBookMime(mime: string): mime is BookMime {
  return (BOOK_MIME_ALLOWLIST as readonly string[]).includes(mime)
}

/** mime → 阅读引擎种类（资产身体分派与阅读面共用这一份；不认识 ⇒ `null`） */
export function bookKindOf(mime: string | undefined): BookKind | null {
  if (mime === 'application/pdf') return 'pdf'
  if (mime === 'application/epub+zip') return 'epub'
  if (mime === 'text/markdown') return 'markdown'
  return null
}

/** 文件名后缀是不是 Markdown（无魔数格式的显式准入判据的一半）。 */
export function isMarkdownFileName(name: string): boolean {
  const base = name.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot < 0) return false
  const ext = base.slice(dot + 1).toLowerCase()
  return ext === 'md' || ext === 'markdown'
}

/**
 * 阅读面按来源回答「这份字节能用哪台引擎打开」。
 *
 * 外部 Markdown 的标注要先有版本快照（内容会变），在本期不把它当书打开：
 * 书卡落回文件卡、命令给一句「打不开」，而不是让位置偏移在文件改动后静默错位。
 */
export function readerKindOf(source: AssetSource, mime: string | undefined): BookKind | null {
  const kind = bookKindOf(mime)
  if (kind === 'markdown' && source.kind === 'external') return null
  return kind
}

/**
 * 书的格式图标（书卡与块标共用这一份；调用方按自己的通道补前缀——
 * `renderIcon` 要 `lucide:`，`createIcon` 要裸名）。
 */
export function bookIconName(kind: BookKind): 'book-open' | 'book-text' {
  return kind === 'pdf' ? 'book-open' : 'book-text'
}

/**
 * **资产身体的能力种类**：用户与它交互的方式（放大看 / 阅读），不是字节格式。
 *
 * pdf 与 epub 合成 `book`：阅读面由同一个引擎族接、同一套摘录语义；把格式漏进
 * 条件语言，用户就会去问「哪些是 pdf」——那是资产详情，不是块的事实。
 */
export type AssetKind = 'image' | 'book' | 'video' | 'audio'

export const ASSET_KINDS = ['image', 'book', 'video', 'audio'] as const

export function isAssetKind(v: unknown): v is AssetKind {
  return v === 'image' || v === 'book' || v === 'video' || v === 'audio'
}

/**
 * 这份字节能不能当图显示（`<img>` 的准入）。
 *
 * 与 `bookKindOf` 同一层：资产能力**只在 assets.ts 判定**。渲染处各写一遍
 * `mime.startsWith('image/')` 时，换一条规则就会有人漏改（一处认、另一处不认），
 * 而且不报错。需要区分具体格式时再从这里分，不要回到字面量。
 */
export function isImageMime(mime: string | undefined): boolean {
  return typeof mime === 'string' && mime.startsWith('image/')
}

/** mime → 身体能力（查询的 `{asset}` 原子与身体分派共用这一份；不认识的格式 ⇒ `null`） */
export function assetKindOf(mime: string | undefined): AssetKind | null {
  if (bookKindOf(mime) !== null) return 'book'
  if (isImageMime(mime)) return 'image'
  if (isVideoMime(mime)) return 'video'
  if (isAudioMime(mime)) return 'audio'
  return null
}

/** 媒体种类：本地媒体与在线媒体共用这张表（块标、能力、引擎选择都从这里读）。 */
export type MediaKind = 'video' | 'audio'

/** 媒体种类 → 块标图标：本地字节与在线来源同一种媒体共用同一枚。加音频只多一行。 */
export const MEDIA_FACE_ICON: Record<MediaKind, string> = {
  video: 'lucide:video',
  audio: 'lucide:audio-lines',
}

export function isAudioMime(mime: string | undefined): mime is string {
  return typeof mime === 'string' && mime.startsWith('audio/')
}

/** MIME → 媒体种类（不认识的 ⇒ `null`）；`isVideoMime` 的 allowlist 仍只有视频一种真相。 */
export function mediaKindOfMime(mime: string | undefined): MediaKind | null {
  if (isVideoMime(mime)) return 'video'
  if (isAudioMime(mime)) return 'audio'
  return null
}

/**
 * 资产子类的块标图标（完整 `lucide:` 名）：书、图、媒体共用 `core/asset` 骨架，
 * 块类型分不出来，只能按 MIME 分家。媒体走 `MEDIA_FACE_ICON`，与在线媒体共用同一格。
 */
export function assetFaceIcon(mime: string | undefined): string | undefined {
  const book = bookKindOf(mime)
  if (book !== null) return `lucide:${bookIconName(book)}`
  if (isImageMime(mime)) return 'lucide:image'
  const media = mediaKindOfMime(mime)
  return media === null ? undefined : MEDIA_FACE_ICON[media]
}

/** 64 位小写 hex：内容寻址地址的形状。 */
export function isAssetHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value)
}

/**
 * 桌面版把字节交给渲染层的**协议名**（壳注册、渲染层拼地址）。
 *
 * 为什么是一条自定义协议而不是 IPC／对象 URL：`<img src>` 需要一个**同步可写**的地址，
 * 而主进程恰好有能力把这个地址映射到一份文件。给了地址，渲染层就不必再管
 * 「取字节 → 建 URL → 什么时候回收」那套生命周期 —— 那套东西漏一次就是内存泄漏。
 */
export const ASSET_SCHEME = 'qua-asset'

/**
 * **应用自带静态资源的协议**（PDF 引擎的 cmaps／standard_fonts／wasm）。
 *
 * 为什么不走相对路径：桌面版页面是 `file://`，Chromium 不许 `fetch(file://…)`；
 * 这些辅助文件是 pdf.js 用 `fetch` 按需取的，必须有一条可 fetch 的地址。
 * 地址形如 `qua-app://pdfjs/cmaps/<file>`；壳把它映射到 dist 里随构建复制的那份目录。
 */
export const APP_SCHEME = 'qua-app'

/**
 * 一份资产在桌面版的地址。
 *
 * ⚠️ **地址里不含库 id**：内容寻址 ⇒ 同一个 hash 在哪个库里都是同一份字节。
 *    「这是哪个库的」不是这个地址需要回答的问题，让它多带一格只会多一处能错的地方。
 */
export function assetUrl(hash: string): string {
  return `${ASSET_SCHEME}://${hash}`
}

/**
 * **外部文件／封面的协议名**。
 *
 * 地址只带 `rootId + 相对路径`，绝不带绝对路径：路径是设备事实，解析归壳；
 * 渲染层只写一个字符串。根必须由用户显式授权，处理器只服务授权根内的文件。
 */
export const EXTERNAL_SCHEME = 'qua-file'
export const THUMB_SCHEME = 'qua-thumb'

const encodePath = (path: string): string =>
  path.split('/').map((seg) => encodeURIComponent(seg)).join('/')

/** 外部引用的字节地址：`qua-file://<root>/<相对路径>`。 */
export function externalFileUrl(ref: AssetRef, version?: { size: number; mtime: number }): string {
  const base = `${EXTERNAL_SCHEME}://${ref.root}/${encodePath(ref.path)}?m=${encodeURIComponent(ref.mime)}`
  // 换过版的文件带一个版本片段：同一条地址在 NAS 上被别的客户端改过时不吃旧缓存
  return version ? `${base}&v=${version.size}-${version.mtime}` : base
}

/** 外部引用的封面地址；壳按给定版本（缺省按当前文件）生成/命中设备缓存。 */
export function externalThumbUrl(ref: AssetRef, version?: { size: number; mtime: number }): string {
  const base = `${THUMB_SCHEME}://file/${ref.root}/${encodePath(ref.path)}`
  return version ? `${base}?v=${version.size}-${version.mtime}` : base
}

/** 库内资产的封面地址（书/视频）；内容寻址 ⇒ 可 immutable 缓存。 */
export function assetThumbUrl(hash: string): string {
  return `${THUMB_SCHEME}://asset/${hash}`
}

/**
 * 字节落盘时的**文件名后缀**（`mime` 的纯投影）。
 *
 * 为什么要有它：文件名是给**人和外部工具**看的（Finder 能预览、能双击、能拖给别的
 * app，导出成 Markdown 时链接可以独立成立）。没有后缀的文件在 Finder 里是一张白纸。
 *
 * ⚠️ **代码不许读后缀**。类型只有一处真相：入库时从字节嗅出来的 `mime`（随行装载）。
 *    去读后缀，就是把一个外部随手可改的东西拉进判断 —— 那正是「两份答案能不一致」的形状。
 */
export function extOf(mime: string): string {
  switch (mime) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/gif':
      return 'gif'
    case 'image/webp':
      return 'webp'
    case 'image/avif':
      return 'avif'
    case 'application/pdf':
      return 'pdf'
    case 'application/epub+zip':
      return 'epub'
    case 'video/mp4':
      return 'mp4'
    case 'video/webm':
      return 'webm'
    case 'video/quicktime':
      return 'mov'
    case 'application/zip':
      return 'zip'
    case 'application/msword':
      return 'doc'
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return 'docx'
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return 'xlsx'
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return 'pptx'
    case 'audio/mpeg':
      return 'mp3'
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav'
    case 'audio/ogg':
      return 'ogg'
    case 'audio/mp4':
      return 'm4a'
    case 'audio/aac':
      return 'aac'
    case 'audio/flac':
      return 'flac'
    case 'text/plain':
      return 'txt'
    case 'text/markdown':
      return 'md'
    case 'application/json':
      return 'json'
    case 'text/csv':
      return 'csv'
    case 'image/svg+xml':
      return 'svg'
    case 'application/x-tar':
      return 'tar'
    case 'application/gzip':
      return 'gz'
    default:
      return 'bin'
  }
}

/**
 * **文件名后缀 → mime 的兜底识别**（只服务嗅探不到的字节）。
 *
 * 嗅探是第一真相，认不出时才信后缀——认错的代价被关在笼子里：未知类型一律走
 * 文件 chip、协议层强制 octet-stream 下载，mime 在这里只是给人和 Finder 的标签，
 * 不驱动任何渲染分派（分派只认 `assetKindOf` 的三种能力）。
 */
export function mimeOfExt(filename: string): string | null {
  const dot = filename.lastIndexOf('.')
  if (dot < 0) return null
  switch (filename.slice(dot + 1).toLowerCase()) {
    case 'zip':
      return 'application/zip'
    case 'doc':
      return 'application/msword'
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case 'mp3':
      return 'audio/mpeg'
    case 'wav':
      return 'audio/wav'
    case 'ogg':
      return 'audio/ogg'
    case 'm4a':
      return 'audio/mp4'
    case 'aac':
      return 'audio/aac'
    case 'flac':
      return 'audio/flac'
    case 'txt':
      return 'text/plain'
    case 'md':
    case 'markdown':
      return 'text/markdown'
    case 'json':
      return 'application/json'
    case 'csv':
      return 'text/csv'
    case 'svg':
      return 'image/svg+xml'
    case 'tar':
      return 'application/x-tar'
    case 'gz':
      return 'application/gzip'
    case '7z':
      return 'application/x-7z-compressed'
    case 'rar':
      return 'application/vnd.rar'
    default:
      return null
  }
}

function has(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false
  }
  return true
}

/**
 * 从字节头判图片类型。
 *
 * 不信文件名/`File.type`：它们由用户提供，改个后缀就能骗过去；渲染最终吃的是字节。
 * 只认 v1 allowlist 里的五种；其余（含 SVG/HEIC）返回 `null`，由调用方给明确文案。
 */
export function sniffImageMime(bytes: Uint8Array): ImageMime | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF: GIF87a / GIF89a
  if (bytes.length >= 6 && (has(bytes, 0, 'GIF87a') || has(bytes, 0, 'GIF89a'))) {
    return 'image/gif'
  }
  // WebP: RIFF....WEBP
  if (bytes.length >= 12 && has(bytes, 0, 'RIFF') && has(bytes, 8, 'WEBP')) {
    return 'image/webp'
  }
  // AVIF: ....ftyp + avif/avis
  if (bytes.length >= 12 && has(bytes, 4, 'ftyp') && (has(bytes, 8, 'avif') || has(bytes, 8, 'avis'))) {
    return 'image/avif'
  }
  return null
}

/** 从字节头判书的格式。
 *
 * - PDF：`%PDF-`（规范要求偏移 0 起）；
 * - EPUB：zip 头 ＋ 首个本地文件条目的文件名是 `mimetype` 且内容为
 *   `application/epub+zip`。EPUB 规范要求 `mimetype` 是第一个条目、且不压缩；
 *   有些工具会把 extra field 写出来，所以按本地头逐字段走，不按固定偏移猜。
 *   读不出就再给一条宽松兜底：头部 4 KB 里出现那串 mime——它只可能出现在
 *   `mimetype` 条目里（正文 ZIP 极少在开头就写这串），代价是极少数恶意混淆的 zip
 *   会被当成 EPUB，随后解析失败会给出「打不开」而不是「看图」。
 */
export function sniffBookMime(bytes: Uint8Array): BookMime | null {
  if (bytes.length >= 5 && has(bytes, 0, '%PDF-')) return 'application/pdf'
  // ZIP 本地文件头签名（`PK\x03\x04`）。EPUB 是 zip；PDF 不是。
  if (!(bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    return null
  }
  if (bytes.length >= 30) {
    const comp = bytes[8] | (bytes[9] << 8)
    const nameLen = bytes[26] | (bytes[27] << 8)
    const extraLen = bytes[28] | (bytes[29] << 8)
    const nameStart = 30
    const dataStart = nameStart + nameLen + extraLen
    if (nameLen === 'mimetype'.length && has(bytes, nameStart, 'mimetype')) {
      if (comp === 0 && has(bytes, dataStart, 'application/epub+zip')) return 'application/epub+zip'
    }
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 4096))
  const needle = 'application/epub+zip'
  for (let i = 0; i + needle.length <= head.length; i++) {
    if (has(head, i, needle)) return 'application/epub+zip'
  }
  return null
}

/**
 * 入库时**按字节**认类型：图片五种 whitelist ＋ 两种书。
 *
 * 一处判据供所有入口（粘贴／选文件／拖入）：哪条路径各写一遍，就会出现「粘贴能收、
 * 选文件拒收」这种按入口分叉的准入。
 */
/** 视频容器白名单：只收 Chromium／Electron 真能放的容器；编码是否可解码由播放器回答。 */
export const VIDEO_MIME_ALLOWLIST = ['video/mp4', 'video/webm', 'video/quicktime'] as const

export type VideoMime = (typeof VIDEO_MIME_ALLOWLIST)[number]

export function isVideoMime(mime: string | undefined): mime is VideoMime {
  return typeof mime === 'string' && (VIDEO_MIME_ALLOWLIST as readonly string[]).includes(mime)
}

/**
 * 从字节头判视频容器。
 *
 * 只认容器不认编码：MP4 里也可能装 HEVC 等编码，WebM 里也可能装不支持的编码。
 * 入库/引用时先按容器收，播放器真放不出来时由播放层给「无法播放」——
 * 在头部猜编码会把「容器对、编码不支持」误判成「不是视频」。
 */
export function sniffVideoMime(bytes: Uint8Array): VideoMime | null {
  // ISO BMFF（MP4/MOV）：....ftyp + brand
  if (bytes.length >= 12 && has(bytes, 4, 'ftyp')) {
    if (has(bytes, 8, 'qt  ')) return 'video/quicktime'
    const MP4_BRANDS = ['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'mmp4', 'dash', 'MSNV']
    if (MP4_BRANDS.some((b) => has(bytes, 8, b))) return 'video/mp4'
    // AVIF/HEIC 也走 ftyp，不能因为「有 ftyp」就当视频
    return null
  }
  // WebM/Matroska：EBML 头；只看头部是否声明 webm
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
    if (head.includes('webm')) return 'video/webm'
    return null
  }
  return null
}

export function sniffAssetMime(bytes: Uint8Array): ImageMime | BookMime | VideoMime | null {
  return sniffImageMime(bytes) ?? sniffVideoMime(bytes) ?? sniffBookMime(bytes)
}

function be16(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1]
}

function be32(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
}

function le16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}

function le24(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)
}

/** JPEG 的尺寸在某个 SOF 段里，前面有一串长度可变的段要走过去。 */
function jpegDims(bytes: Uint8Array): { w: number; h: number } | null {
  let p = 2
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xff) return null
    const marker = bytes[p + 1]
    if (marker === 0xff) {
      p++ // 填充字节
      continue
    }
    // 无载荷的标记：SOI／TEM／RSTn
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      p += 2
      continue
    }
    if (marker === 0xda) return null // 进了扫描数据还没有 SOF：这份字节读不出尺寸
    const len = be16(bytes, p + 2)
    if (len < 2) return null
    // SOF0..SOF15，除了 DHT(C4)／JPG(C8)／DAC(CC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (p + 9 > bytes.length) return null
      const h = be16(bytes, p + 5)
      const w = be16(bytes, p + 7)
      return w > 0 && h > 0 ? { w, h } : null
    }
    p += 2 + len
  }
  return null
}

/**
 * 从字节头读**显示尺寸**（不解码像素）。
 *
 * 正常入库那条路已经解码过一次（`prepareAssetBlob`），尺寸直接来自解码结果，比读头更准
 * （EXIF 方向已校正）。这里只服务一件事：**外人给的字节没有行**——旧库升级、从别处拷来的
 * `assets/`、被清过索引的库。有了尺寸，图还没解码完时行高才不塌下去再弹回来。
 *
 * 读不出就返回 `null`：尺寸是布局提示，不是入库前提。不认识的容器（AVIF 的 `ispe` 埋在
 * 任意深度的 box 里）宁可不猜——**一个错的宽高比比没有宽高比更糟**。
 */
export function sniffImageDims(bytes: Uint8Array): { w: number; h: number } | null {
  const mime = sniffImageMime(bytes)
  if (mime === null) return null

  if (mime === 'image/png') {
    // 签名 8 ＋ 长度 4 ＋ 'IHDR' 4 ⇒ 宽高各 4 字节大端
    if (bytes.length < 24 || !has(bytes, 12, 'IHDR')) return null
    const w = be32(bytes, 16)
    const h = be32(bytes, 20)
    return w > 0 && h > 0 ? { w, h } : null
  }

  if (mime === 'image/gif') {
    // 逻辑屏幕宽高：各 2 字节小端
    if (bytes.length < 10) return null
    const w = le16(bytes, 6)
    const h = le16(bytes, 8)
    return w > 0 && h > 0 ? { w, h } : null
  }

  if (mime === 'image/jpeg') return jpegDims(bytes)

  if (mime === 'image/webp') {
    // RIFF 头 12 字节之后第一个 chunk 说明用哪种编码，三种的尺寸位置各不相同
    if (bytes.length >= 30 && has(bytes, 12, 'VP8X')) {
      return { w: le24(bytes, 24) + 1, h: le24(bytes, 27) + 1 } // 画布尺寸存的是「值 - 1」
    }
    if (bytes.length >= 30 && has(bytes, 12, 'VP8 ')) {
      // 3 字节帧标签 ＋ 起始码 9d 01 2a 之后才是宽高（各 14 位）
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
      const w = le16(bytes, 26) & 0x3fff
      const h = le16(bytes, 28) & 0x3fff
      return w > 0 && h > 0 ? { w, h } : null
    }
    if (bytes.length >= 25 && has(bytes, 12, 'VP8L')) {
      // 签名 0x2f 之后：14 位宽 ＋ 14 位高，各减一
      if (bytes[20] !== 0x2f) return null
      const b0 = bytes[21]
      const b1 = bytes[22]
      const b2 = bytes[23]
      const b3 = bytes[24]
      return { w: 1 + (((b1 & 0x3f) << 8) | b0), h: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) }
    }
    return null
  }

  // AVIF：`ispe` 在 meta→iprp→ipco 里，位置不固定 ⇒ 不猜
  return null
}

/**
 * 原始字节的 SHA-256（小写 hex）。
 *
 * 用 WebCrypto：浏览器、Electron renderer、Node 26 都有；不引入 Node 的 `crypto`
 * 模块，core 才能同时跑在两端。
 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 开发者日志用；不是用户可见文案。 */
export function shortAssetHash(hash: string): string {
  return hash.slice(0, 8)
}
