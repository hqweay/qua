/**
 * **资产入库与选文件**：字节入库的公共段（正文粘贴／选文件／属性值选文件共用）＋
 * 资产地址变化的重画订阅 ＋ 外链交给系统浏览器。
 *
 * 「大小上限」只该有一个答案——校验（嗅 MIME／上限）在入库**之前**：先入库再校验等于
 * 让不合格的字节占了地方（无引用资源清理只是显式维护动作，不替这份校验兜底）。
 * 类型不再设准入白名单：嗅探只决定身体种类与
 * 上限档，嗅不到的按任意文件收（文件 chip），任意大文件走流式路径入库。
 * 失败一律走 toast，不静默：用户刚按了粘贴/选了文件，「什么都没发生」是最糟的反馈。
 */
import { checkExternalUrl, rejectText } from '../../core/relations/link.ts'
import {
  BOOK_MIME_ALLOWLIST,
  IMAGE_MIME_ALLOWLIST,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MARKDOWN_BYTES,
  assetKindOf,
  extOf,
  externalFileUrl,
  isBookMime,
  isImageMime,
  isMarkdownFileName,
  mediaKindOfMime,
  shortAssetHash,
  sniffAssetMime,
  type AssetMeta,
} from '../../core/infra/assets.ts'
import { shouldCompressToAvif } from '../../core/infra/image-avif.ts'
import { bookTitleOfBlob, titleFromFileName } from '../../core/infra/book-title.ts'
import { t } from '../../core/infra/msg.ts'
import { compressImageToAvif } from '../assets/avif.ts'
import type { App } from '../../core/infra/ports.ts'
import { ASSET_TYPE, assetReferrerIds, blockRefsAsset, blockTypeOf, flatten, isAssetRefValue, plainText, remoteUrlOf, sourceKeyOf, assetSourceOf, type AssetRef, type AssetSource, type BlockSource } from '../../core/index.ts'
import type { AssetStorePort } from '../../core/storage/asset-port.ts'
import {
  assetMetaOf,
  assetsAvailable,
  clearSourceMissing,
  clearSourceMissingForRoot,
  onAssetsChange,
  primeAsset,
} from '../../view/asset-views.ts'
import {
  expireSourceStatuses,
  invalidateRoot,
  onSourceStatusChange,
  retrySource,
} from '../../view/source-status.ts'
import type { BlockEditor } from '../../view/editor/editor.ts'
import type { BlockStore } from '../../core/model/store.ts'

export interface AssetsDeps {
  /** 资产库端口（算 hash／去重／读尺寸）；web 与桌面各一份实现，装配层选型 */
  assetStore: AssetStorePort
  /**
   * **导入静态图片时压成 AVIF**（设备偏好）：装配层现读，关时不建 worker、不碰字节。
   */
  shouldCompressImages: () => boolean
  /**
   * 静态位图压缩实现（默认 `compressImageToAvif`，渲染层 worker 编码；测试注入假实现）。
   * 编辑器导入与机器接口上传共用同一条入库路径，压缩决策只在一处。
   */
  compressImage?: (blob: Blob) => Promise<Blob | null>
  /**
   * **本机文件路径**（桌面壳才有，如 `webUtils.getPathForFile`）：有路径的大文件
   * 走端口的流式写入（不进渲染层内存、不受整份上限约束）；没有路径（web／剪贴板
   * 字节）走 `put` 整份路。缺席 ⇒ 恒走整份路。
   */
  pathOfFile?: (blob: Blob) => string | null
  /** 活动编辑器（装配层单槽，运行期会换）：取光标落点与插 run 用 */
  getEd: () => BlockEditor
  /** 属性面板晚于本片装配：闭包现取（地址就绪时要单独排一次重画） */
  scheduleDrawer: () => void
  /** 角标刷新（同上，晚于本片装配） */
  scheduleBadge: () => void
  /** 用户可见提示（App 门面的 toast） */
  toast: App['toast']
  /** 共享 store：地址变化时扫全库找引用者 */
  blocks: BlockStore
  /** 单行重画（装配层自有）：只重画引用了这个 hash 的块，不整页重排 */
  repaintBlock: (blockId: string) => void
  /**
   * **只重画这一行的 DOM**（不重算它的引用来源）：资产状态变化只换身体，
   * 名字/引用 chip 没变——走 `repaintBlock` 会顺带扫一遍引用来源，白付。
   */
  repaintRow: (blockId: string) => void
  /** 缺失文件的「重新链接」：把这一块的来源换成另一个本机文件（一笔撤销） */
  replaceAssetSource: (blockId: string, source: AssetSource) => boolean
  /** 离线根的「重新定位」：选一个目录接到已有根上（设备事实，不进撤销栈） */
  relocateRoot: (rootId: string) => Promise<'ok' | 'canceled' | 'failed'>
  /**
   * **光标所在的空白行原地变成资产块**：返回 `true` 表示变身了（调用方不再插行内原子）。
   *
   * 为什么由装配层给：判据（是不是空行）与写路径（`_type` ＋ `_asset` 一笔事务）
   * 都在编辑器那一侧；资产这片只管「字节落库了没有」。
   */
  turnBlankIntoAssetBlock: (blockId: string, source: BlockSource, title?: string) => boolean
  /** 显式「插入媒体/文件块」：空白行原地变身，有字则在下面新建（返回新块 id；书/媒体带名字） */
  insertAssetBlockAfter: (blockId: string, source: BlockSource, title?: string) => string | null
  /** 把来源填进一个无来源的媒体草稿块（原地输入框提交/选文件/粘贴路径共用） */
  fillMediaDraft: (blockId: string, source: BlockSource, title?: string) => boolean
  /** 主进程选一个本机文件并登记成外部引用；web 无此能力 ⇒ `null` */
  pickExternalRef: () => Promise<{ ref: AssetRef; name: string } | null>
  /** 已知路径（拖放的 File 经 `pathOfFile`）直接登记成外部引用；Alt 拖放走这条 */
  registerExternalPath?: (path: string) => Promise<AssetRef | null>
  /** external→owned：主进程流式复制进库，回来交 `replaceAssetSource` 换来源；web ⇒ `null` */
  copyIntoLibraryRef?: (ref: AssetRef) => Promise<AssetMeta | null>
  /** owned→external：拷到用户选的位置并登记成引用；取消 ⇒ `null` */
  referenceFromHash?: (hash: string, name: string) => Promise<AssetRef | null>
  /** 系统默认应用打开这份字节（路径只在主进程） */
  openSource?: (source: AssetSource) => Promise<boolean>
  /** 导出副本到用户选的位置（带原名） */
  exportSource?: (source: AssetSource, name: string) => Promise<boolean>
  /** **一次粘贴／一次选择里的所有图片，共用一笔撤销**（⌘Z 回到按下之前） */
  runGroup: <T>(fn: () => T) => T
  /** 新字节落进库后的同步触发：粘贴／拖入／选文件／属性值／并入资产库都在这里汇流 */
  onAssetImported?: () => void
  /**
   * **字节落库后的到达事件**（OCR）：粘贴／选文件／属性值三条路都在 `putAssetBlob`
   * 汇流 ⇒ 只在这里通知一次。是否该算由装配层用 `eligibleOcr` 判（准入的唯一判据）。
   */
  ensureOcr?: (meta: AssetMeta) => void
}

/** `ingestAssetBlob` 的失败原因：编辑器路径折成 toast，机器接口折成 ApiReply 错误码。 */
export type AssetIngestFailure =
  | { kind: 'unavailable' }
  | { kind: 'too-large'; limitMb: number }
  | { kind: 'markdown-invalid' }
  | { kind: 'failed'; error: unknown }

/** 字节入库的统一结局。 */
export type AssetIngestResult = { ok: true; meta: AssetMeta } | { ok: false; failure: AssetIngestFailure }

export function setupAssets(deps: AssetsDeps) {
  const { assetStore, blocks } = deps
  const compressImage = deps.compressImage ?? compressImageToAvif
  const isReferenced = (hash: string): boolean => assetReferrerIds(blocks.index, hash).length > 0

  /**
   * 字节入库后的到达事件（视图索引登记 + OCR 通知 + 导入同步）：编辑器导入（`putAssetBlob`）
   * 与机器接口上传（`POST /v1/assets`）共用这一处，新增到达副作用只改这里。
   */
  function registerImportedAsset(meta: AssetMeta): void {
    // 入库成功 ⇒ 立刻登记：正文 run 与属性值这一格的首帧都能画出图／书卡
    primeAsset(meta, isReferenced)
    /**
     * **到达事件①（OCR）**：字节落库这一刻通知调度器。只对合格图片（准入判据在
     * 装配层，与缺口游标的 SQL 同源）；入库失败的路不走到这里。
     */
    deps.ensureOcr?.(meta)
    deps.onAssetImported?.()
  }

  /**
   * 字节入库的统一入口（编辑器粘贴／选文件／属性值 与 机器接口 `POST /v1/assets` 共用）：
   * 嗅探类型 → 分档大小上限 → Markdown UTF-8 校验 → 设置开启时静态位图压 AVIF（失败/无收益原样）
   * → 内容寻址入库 → `registerImportedAsset`（prime + OCR + 导入同步）。
   *
   * 不做用户提示：失败原因交给调用方（编辑器 toast，HTTP 错误码）。
   */
  async function ingestAssetBlob(blob: Blob): Promise<AssetIngestResult> {
    if (!assetsAvailable()) return { ok: false, failure: { kind: 'unavailable' } }
    try {
      /**
       * 按**字节**认类型、再按类判上限：一处判据供所有入口（粘贴／拖入／选文件）。
       * 嗅探不再是准入闸——认得出的决定身体与上限档，认不出的按任意文件收（上限同书档），
       * 身体走文件 chip；类型认错在这里不驱动渲染（渲染只认入库时嗅出的 mime）。
       * 先判大小再嗅探会让「这本书 300 MB」只报「太大」而不说它是不是书——顺序反过来，
       * 用户拿到的是「PDF 上限 200 MB」这一句有意义的话。
       */
      const convertImages = deps.shouldCompressImages()
      // 前缀要够读出 APNG／WebP 的动画标记（压缩决策用），同时仍是嗅探的有界头
      const head = new Uint8Array(await blob.slice(0, convertImages ? 64 * 1024 : 4096).arrayBuffer())
      const sniffed = sniffAssetMime(head)
      /**
       * 有本机路径且端口能流式写入 ⇒ 字节不进渲染层内存，整份上限不适用（只剩图上限：
       * 它守的不是传输是解码成本，渲染侧照付）。没有路径 ⇒ 整份路，上限照旧。
       */
      const filePath = deps.pathOfFile?.(blob) ?? null
      const viaPath = filePath !== null && filePath !== '' && assetStore.putByPath !== undefined
      const fileName = (blob as Blob & { name?: unknown }).name
      const markdownFile =
        sniffed === null &&
        ((typeof fileName === 'string' && isMarkdownFileName(fileName)) || blob.type === 'text/markdown')
      const limit =
        sniffed !== null && isImageMime(sniffed)
          ? MAX_IMAGE_BYTES
          : markdownFile
            ? MAX_MARKDOWN_BYTES
            : viaPath
              ? Number.POSITIVE_INFINITY
              : MAX_FILE_BYTES
      if (blob.size > limit) {
        return { ok: false, failure: { kind: 'too-large', limitMb: Math.round(limit / (1024 * 1024)) } }
      }
      if (markdownFile) {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer())
        } catch {
          return { ok: false, failure: { kind: 'markdown-invalid' } }
        }
      }
      /**
       * 静态位图先压 AVIF 再入库：内容地址与同步 manifest 都按最终字节算。
       * 转换失败／没有更小／不该转 ⇒ 原样入库（压缩失败不拦导入）；
       * 一旦转换成功就不能走 `putByPath`（那条直接拷原文件，会绕过压缩）。
       */
      let payload = blob
      let converted = false
      if (convertImages && shouldCompressToAvif(head)) {
        const avif = await compressImage(blob)
        if (avif) {
          payload = avif
          converted = true
        }
      }
      const meta =
        !converted && viaPath && filePath !== null && filePath !== ''
          ? await assetStore.putByPath!(filePath)
          : await assetStore.put(payload)
      /**
       * **书名的唯一来源是“加入时的这本书”**：EPUB 读 OPF，PDF 交给调用方的文件名兜底。
       * 提取失败/超限不阻塞入库；块的行才是最终名字（作者可改），这里只提供初始值。
       */
      const title = isBookMime(meta.mime) ? await bookTitleOfBlob(blob, meta.mime) : ''
      const enriched = title !== '' ? { ...meta, title } : meta
      registerImportedAsset(enriched)
      return { ok: true, meta: enriched }
    } catch (e) {
      // 解码失败（createImageBitmap 读不出尺寸）与配额/权限失败都走这里
      return { ok: false, failure: { kind: 'failed', error: e } }
    }
  }

  /** 编辑器路径：`ingestAssetBlob` + 按失败原因 toast，失败回 `null`。 */
  async function putAssetBlob(blob: Blob): Promise<AssetMeta | null> {
    const result = await ingestAssetBlob(blob)
    if (result.ok) return result.meta
    const failure = result.failure
    switch (failure.kind) {
      case 'unavailable':
        deps.toast(t('ui.asset.storeUnavailable'), 'warn')
        break
      case 'too-large':
        deps.toast(t('ui.asset.tooLarge', { mb: String(failure.limitMb) }), 'warn')
        break
      case 'markdown-invalid':
        deps.toast(t('ui.asset.markdownInvalid'), 'warn')
        break
      case 'failed':
        console.warn('[assets] put failed:', failure.error)
        deps.toast(t('ui.asset.putFailed'), 'warn')
        break
    }
    return null
  }

  /**
   * **一次粘贴里的所有图片**：首张按落点放（空行变身／否则行内），其余接在后面。
   *
   * 为什么是复数：剪贴板里常常是几张图。从前只取 `files[0]`，其余静默丢掉——
   * 没有报错、没有提示，用户只看到「少了两张」。
   *
   * 整批**一笔撤销**（`runGroup`）：用户按的是一次粘贴，⌘Z 该回到按下之前，
   * 而不是先撤最后一张、再撤倒数第二张。
   */
  async function insertAssetBlobs(
    files: File[],
    point?: { blockId: string; offset: number },
    afterBlock?: string,
  ): Promise<boolean> {
    if (files.length === 0) return false
    const where = point ?? (afterBlock !== undefined ? { blockId: afterBlock, offset: 0 } : deps.getEd().insert.caretPoint())
    if (!where) {
      deps.toast(t('ui.asset.needCaret'), 'warn')
      return false
    }
    // 先把字节全部入库（任何一张失败都只是少一张，不影响其它）
    const metas: { hash: string; mime: string; title: string; label: string }[] = []
    for (const f of files) {
      const meta = await putAssetBlob(f)
      if (!meta) continue
      // 书与任意文件靠文件名认得出是谁（行才是名）；图/视频/音频仍不拿文件名当说明行
      const title = isBookMime(meta.mime)
        ? (meta.title || titleFromFileName(f.name))
        : assetKindOf(meta.mime) === null
          ? titleFromFileName(f.name)
          : ''
      metas.push({ hash: meta.hash, mime: meta.mime, title, label: f.name || t('ui.asset.pastedName') })
    }
    if (metas.length === 0) return false
    let placed = 0
    deps.runGroup(() => {
      const first = metas[0]!
      /**
       * **空行 ⇒ 原地变图片块**：空行只表示「这里可以放一块」，贴一张图正是最直白的
       * 「放一块」；有字的行仍插行内原子（图在句子里，不掉进第二个块）。
       */
      const asBlocks = afterBlock !== undefined
      if (asBlocks || deps.turnBlankIntoAssetBlock(where.blockId, { kind: 'owned', hash: first.hash }, first.title || undefined)) {
        placed = asBlocks ? 0 : 1
        let tail = where.blockId
        for (const m of metas.slice(placed)) {
          const id = deps.insertAssetBlockAfter(tail, { kind: 'owned', hash: m.hash }, m.title || undefined)
          if (!id) break
          tail = id
          placed++
        }
        return
      }
      /**
       * 有字的行：图片/普通文件当行内原子；**视频/音频永远落成媒体块**（视频/音频没有行内
       * 原子这个露面），插在落点块后面。否则给正文塞一枚 video 原子，点的却是文件 chip。
       */
      let off = where.offset
      let tail = where.blockId
      for (const m of metas) {
        if (mediaKindOfMime(m.mime) !== null) {
          const id = deps.insertAssetBlockAfter(tail, { kind: 'owned', hash: m.hash }, m.title || undefined)
          if (!id) break
          tail = id
          placed++
          continue
        }
        if (deps.getEd().insert.insertAssetAt(where.blockId, off, m.hash, { label: m.label }) === null) break
        off += 1
        placed++
      }
    })
    if (placed < metas.length) deps.toast(t('ui.asset.caretGone'), 'warn')
    return placed > 0
  }

  /**
   * **选资产文件的唯一入口**：临时 `<input type=file>`，用完即摘。
   *
   * 为什么临时建而不是常驻一个：这个元素只在这一刻有意义，常驻会让 `index.html`
   * 多一个谁都不认识的空控件。两条去处（正文插入／属性值）只差拿到文件之后做什么，
   * 校验与上限由 `putAssetBlob` 一处回答；accept 只是对话框的默认过滤：「插入图片」
   * 是图片语义就收窄到图与书，属性值是任意文件就放开（用户仍可切所有文件）。
   */
  function openAssetFileInput(onFiles: (files: File[]) => void, anyFile = false, multiple = false, imagesOnly = false): void {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = multiple
    input.accept = imagesOnly
      ? [...IMAGE_MIME_ALLOWLIST].join(',')
      : anyFile
        ? ''
        : [...IMAGE_MIME_ALLOWLIST, ...BOOK_MIME_ALLOWLIST, '.md', '.markdown'].join(',')
    input.addEventListener('change', () => {
      const files = [...(input.files ?? [])]
      input.remove()
      if (files.length > 0) onFiles(files)
    })
    // 取消选择不派发 change：用 cancel 事件把临时节点收掉（没有也不泄漏，只是留一个游离节点）
    input.addEventListener('cancel', () => input.remove())
    input.click()
  }

  /** 一批文件同一条校验／去重／登记路径；失败的由 `putAssetBlob` 给 toast，不影响其它张 */
  async function ingestAssetBlobList(files: readonly File[]): Promise<string[]> {
    const hashes: string[] = []
    for (const file of files) {
      const meta = await putAssetBlob(file)
      if (meta) hashes.push(meta.hash)
    }
    return hashes
  }

  /** **属性值的选文件入口**：只入库，不碰正文光标；拿到 hash 列表交回调写 `props[propId]` */
  function pickAssetValue(
    onPick: (hashes: string[]) => void,
    opts?: { multiple?: boolean; imagesOnly?: boolean },
  ): void {
    openAssetFileInput(
      (files) => {
        void ingestAssetBlobList(files).then((hashes) => {
          if (hashes.length > 0) onPick(hashes)
        })
      },
      true,
      opts?.multiple === true,
      opts?.imagesOnly === true,
    )
  }

  /**
   * **属性值的粘贴入口**：与选文件同一条校验／去重／登记路径，只是字节从剪贴板来。
   *
   * 一次粘贴里的图片全部入库，但**写值只发生一次**（调用方拿到数组后按单值／多值
   * 自己裁量），所以一次粘贴仍然是一笔撤销。任何一张失败都只是少一张，由
   * `putAssetBlob` 给 toast，不影响其它张。
   */
  function ingestAssetFiles(files: File[], onPick: (hashes: string[]) => void): void {
    void ingestAssetBlobList(files).then((hashes) => {
      if (hashes.length > 0) onPick(hashes)
    })
  }

  /**
   * **正文的选文件入口**（行内原子）：先捕获光标落点，入库期间光标会动，不能等到写完再取。
   *
   * 「空行变图片块」只在粘贴路径生效：从菜单显式「插入图片」时用户要的是行内那一枚。
   */
  function pickImageViaFileInput(): void {
    const point = deps.getEd().insert.caretPoint()
    if (!point) {
      deps.toast(t('ui.asset.needCaret'), 'warn')
      return
    }
    openAssetFileInput((files) => {
      const file = files[0]
      if (!file) return
      void (async () => {
        const meta = await putAssetBlob(file)
        if (!meta) return
        const title = isBookMime(meta.mime) ? (meta.title || titleFromFileName(file.name)) : ''
        // 显式插入块走另一条命令；这里与粘贴同一条口径（空行变身、有字行内）
        if (deps.turnBlankIntoAssetBlock(point.blockId, { kind: 'owned', hash: meta.hash }, title || undefined)) return
        const runId = deps.getEd().insert.insertAssetAt(point.blockId, point.offset, meta.hash, { label: file.name })
        if (!runId) deps.toast(t('ui.asset.caretGone'), 'warn')
      })()
    })
  }

  /** 这一块是不是一个还没来源的媒体草稿（原地输入框所在的那一块） */
  function isMediaDraft(blockId: string): boolean {
    const b = blocks.find(blockId)
    return Boolean(b && blockTypeOf(b) === ASSET_TYPE && assetSourceOf(b) === null && remoteUrlOf(b) === '')
  }

  function mediaTitleFor(mime: string, name: string, metaTitle = ''): string {
    if (isBookMime(mime)) return metaTitle || titleFromFileName(name)
    return assetKindOf(mime) === null ? titleFromFileName(name) : ''
  }

  /**
   * **媒体/文件块的统一选文件入口**：本地视频、音频、图片、书与任意文件都在这里入库后
   * 成为 `core/asset` 块（`owned` 复制进库，或显式 `external` 引用本机文件）。
   *
   * `blockId` 若是无来源草稿块 ⇒ 直接把来源填进这一块；否则是插入锚点（右键那一行或光标所在块）。
   */
  function pickMediaFile(blockId?: string, mode: 'owned' | 'external' = 'owned'): void {
    if (mode === 'external') {
      pickExternalMediaBlock(blockId)
      return
    }
    const draft = blockId !== undefined && isMediaDraft(blockId)
    const at = blockId
      ? { blockId, offset: 0 }
      : deps.getEd().insert.caretPoint()
    if (!at) {
      deps.toast(t('ui.asset.needCaret'), 'warn')
      return
    }
    openAssetFileInput((files) => {
      const file = files[0]
      if (!file) return
      void (async () => {
        const meta = await putAssetBlob(file)
        if (!meta) return
        const title = mediaTitleFor(meta.mime, file.name, meta.title)
        const ok = draft
          ? deps.fillMediaDraft(blockId!, { kind: 'owned', hash: meta.hash }, title || undefined)
          : deps.insertAssetBlockAfter(at.blockId, { kind: 'owned', hash: meta.hash }, title || undefined) !== null
        if (!ok) deps.toast(t('ui.asset.caretGone'), 'warn')
      })()
    }, true)
  }

  /** 粘贴进媒体输入框的字节：首个文件入库后填进草稿块 */
  async function fillMediaDraftFiles(blockId: string, files: readonly File[]): Promise<boolean> {
    if (!isMediaDraft(blockId) || files.length === 0) return false
    const metas: { hash: string; title: string }[] = []
    for (const file of files) {
      const meta = await putAssetBlob(file)
      if (!meta) continue
      metas.push({ hash: meta.hash, title: mediaTitleFor(meta.mime, file.name, meta.title) })
    }
    if (metas.length === 0) return false
    let filled = false
    deps.runGroup(() => {
      const first = metas[0]!
      filled = deps.fillMediaDraft(blockId, { kind: 'owned', hash: first.hash }, first.title || undefined)
      if (!filled) return
      let tail = blockId
      for (const item of metas.slice(1)) {
        const id = deps.insertAssetBlockAfter(tail, { kind: 'owned', hash: item.hash }, item.title || undefined)
        if (id === null) break
        tail = id
      }
    })
    return filled
  }

  /**
   * 粘贴进媒体输入框的本机路径：注册来源 → 流式复制进库 → 填进草稿块（owned）。
   * 默认复制入库，与拖放/粘贴文件同一条承诺；只有「引用本机文件」按钮才登记 external。
   */
  async function fillMediaDraftFromPath(blockId: string, path: string): Promise<boolean> {
    if (!isMediaDraft(blockId)) return false
    if (!deps.registerExternalPath || !deps.copyIntoLibraryRef) {
      deps.toast(t('ui.media.localPathUnsupported'), 'warn')
      return false
    }
    const ref = await deps.registerExternalPath(path)
    if (!ref) return false
    const meta = await deps.copyIntoLibraryRef(ref)
    if (!meta) return false
    primeAsset(meta, isReferenced)
    deps.onAssetImported?.()
    const name = ref.path.split('/').pop() ?? ''
    const title = mediaTitleFor(meta.mime, name, meta.title)
    return deps.fillMediaDraft(blockId, { kind: 'owned', hash: meta.hash }, title || undefined)
  }

  /**
   * **把地址交给系统浏览器**。只调 `window.open`：壳在 `setWindowOpenHandler` 那头等着，
   * 只放行 http(s)；web 下就是一次普通的新标签。
   * ⚠️ 白名单一律走 `core/link.ts`，与主进程那一份取值相同——两处分叉的表现是
   *    「界面上看着能开、点下去毫无反应」，而它不报错。
   *
   * @returns 真的发出去了才 `true`（被拦下时已经给了文案，调用方不必再说一遍）
   */
  function openExternalUrl(raw: string): boolean {
    const chk = checkExternalUrl(raw)
    if (!chk.ok) {
      deps.toast(rejectText(chk), 'warn')
      return false
    }
    window.open(chk.url, '_blank', 'noopener,noreferrer')
    return true
  }

  /**
   * **某个资产地址变了（就绪 / 判定缺失）时，重画引用了它的那几行**。
   *
   * 桌面版资产地址是常量；浏览器端字节从 IndexedDB 读出来才会有一次「地址就绪」，
   * 外部来源的探测同理。只重画**引用了这个 key 的块**——重排整页会打断正在输入的那一行。
   *
   * 两种重画分开：hash 就绪要顺带换引用 chip（`repaintBlock`）；外部状态只换身体，
   * 名字没变（`repaintRow`）。同一段扫描、动作只差一格，所以只写一份。
   */
  const repaintReferencing = (keys: readonly string[], repaint: (id: string) => void): void => {
    const hit = new Set<string>()
    for (const b of flatten({ roots: blocks.blocks })) {
      const source = assetSourceOf(b)
      const key = source ? sourceKeyOf(source) : ''
      if (keys.some((k) => blockRefsAsset(b, k) || (key !== '' && k === key))) hit.add(b.id)
    }
    for (const id of hit) repaint(id)
    /**
     * 属性面板／抽屉是「当前主体」的投影，不在块 DOM 里：地址就绪要单独排一次重画。
     * 漏了这一行的症状：刚选完本地文件，那一格停在「图片不可用」，直到用户下一次交互才变真图。
     */
    deps.scheduleDrawer()
    // 重画换了节点（文件占位 → 真图）⇒ 角标里的 DOM 读数是**派生量**，也要跟着排一次刷新
    deps.scheduleBadge()
  }
  onAssetsChange((keys) => repaintReferencing(keys, deps.repaintBlock))
  onSourceStatusChange((keys) => repaintReferencing(keys, deps.repaintRow))

  function externalSourceOf(blockId: string): Extract<AssetSource, { kind: 'external' }> | null {
    const b = blocks.find(blockId)
    const source = b ? assetSourceOf(b) : null
    return source?.kind === 'external' ? source : null
  }

  function externalBlockIds(): string[] {
    const ids: string[] = []
    for (const b of flatten({ roots: blocks.blocks })) {
      if (assetSourceOf(b)?.kind === 'external') ids.push(b.id)
    }
    return ids
  }

  /**
   * **窗口回到前台**：把已知答案标脏，再重画带外部来源的行。
   *
   * 只标脏不直接探：重画时 `ensureSourceProbe` 才跑，离屏引用不会被一起打出去。
   * 判据是「OS 拥有网络」——盘可能刚连回来/换了挂载点，应用该在用户回来的那一瞬
   * 重新问一次，而不是等用户去点某一行。
   */
  function refreshExternalSources(rootId?: string): void {
    if (rootId !== undefined) invalidateRoot(rootId)
    else if (!expireSourceStatuses()) return
    for (const id of externalBlockIds()) {
      if (rootId !== undefined) {
        const source = externalSourceOf(id)
        if (!source || source.ref.root !== rootId) continue
      }
      deps.repaintRow(id)
    }
    // 抽屉/角标是「当前主体」与派生读数：同一批状态换挡，它们也要排队重画
    deps.scheduleDrawer()
    deps.scheduleBadge()
  }

  let lastRefreshAt = 0
  const refreshOnFocus = (): void => {
    const now = Date.now()
    // focus 与 visibilitychange 常在同一个手势里先后到：一次刷新就够
    if (now - lastRefreshAt < 500) return
    lastRefreshAt = now
    refreshExternalSources()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', refreshOnFocus)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshOnFocus()
    })
  }

  /** 离线/无权限：显式再探一次（按钮语义是「现在就要知道」）。 */
  function retryExternalBlock(blockId: string): void {
    const source = externalSourceOf(blockId)
    if (!source) return
    // 先撤掉「取字节失败」的上锁：否则探测说好了，界面仍按缺失画
    clearSourceMissing(source)
    retrySource(source)
  }

  /**
   * **重新链接**：选一个本机文件换掉这一块的 `_ref`。
   * 只改这一块；共享相对路径的其它引用归「重新定位根」。
   */
  async function relinkExternalBlock(blockId: string): Promise<boolean> {
    if (!externalSourceOf(blockId)) return false
    const picked = await deps.pickExternalRef()
    if (!picked) return false
    if (!isAssetRefValue(picked.ref)) {
      deps.toast(t('ui.asset.referencePickFailed'), 'warn')
      return false
    }
    const source: AssetSource = { kind: 'external', ref: picked.ref }
    clearSourceMissing(source)
    const ok = deps.replaceAssetSource(blockId, source)
    if (!ok) deps.toast(t('ui.asset.relinkFailed'), 'warn')
    return ok
  }

  /** **重新定位根**：根 id 不变，所有相对引用一起恢复；设备事实，不进撤销栈。 */
  async function relocateRootForBlock(blockId: string): Promise<boolean> {
    const source = externalSourceOf(blockId)
    if (!source) return false
    const result = await deps.relocateRoot(source.ref.root)
    if (result === 'ok') {
      clearSourceMissingForRoot(source.ref.root)
      deps.toast(t('ui.asset.relocateOk'), 'info')
      // 这个根下所有已知答案都作废；重画它们的行，可见项各自重探
      refreshExternalSources(source.ref.root)
      return true
    }
    if (result === 'failed') deps.toast(t('ui.asset.relocateFailed'), 'warn')
    return false
  }

  /**
   * **引用本机媒体**：只登记来源，不拷贝字节。桌面版由主进程选文件并返回
   * `rootId + 相对路径 + 版本快照`；web 没有这条能力，明确说而不是静默失败。
   */
  function pickExternalMediaBlock(blockId?: string): void {
    const draft = blockId !== undefined && isMediaDraft(blockId)
    const at = blockId ? { blockId, offset: 0 } : deps.getEd().insert.caretPoint()
    if (!at) {
      deps.toast(t('ui.asset.needCaret'), 'warn')
      return
    }
    void (async () => {
      const picked = await deps.pickExternalRef()
      if (!picked) return
      if (!isAssetRefValue(picked.ref)) {
        deps.toast(t('ui.asset.referencePickFailed'), 'warn')
        return
      }
      const source: AssetSource = { kind: 'external', ref: picked.ref }
      // 图和视频都是脸，不拿文件名当标题；书与任意文件的名字是身份，允许文件名兜底。
      const title = mediaTitleFor(picked.ref.mime, picked.name)
      if (draft) {
        if (!deps.fillMediaDraft(blockId!, source, title || undefined)) deps.toast(t('ui.asset.caretGone'), 'warn')
        return
      }
      if (deps.turnBlankIntoAssetBlock(at.blockId, source, title || undefined)) return
      if (deps.insertAssetBlockAfter(at.blockId, source, title || undefined) === null) {
        deps.toast(t('ui.asset.caretGone'), 'warn')
      }
    })()
  }

  /** 建议文件名：块的行（作者写的名）优先，其次相对路径的尾名，再兜底短 hash + 类型后缀 */
  function suggestedNameOf(blockId: string, source: AssetSource): string {
    const b = blocks.find(blockId)
    const titled = b ? plainText(b.content).trim() : ''
    if (titled !== '') return titled
    if (source.kind === 'external') return source.ref.path.split('/').pop() ?? source.ref.mime
    const mime = assetMetaOf(source.hash)?.mime ?? 'application/octet-stream'
    return `${shortAssetHash(source.hash)}.${extOf(mime)}`
  }

  /**
   * **并入库**（external→owned）：主进程流式复制后换来源，一笔撤销。
   * 字节到库的那一刻顺手登记索引（primeAsset）——否则换源后首帧仍是 missing 直到重开。
   */
  /** 无壳能力（web）时按钮点了必须有话，不能静默 */
  function unsupportedHere(): boolean {
    deps.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
    return false
  }

  /**
   * 开启图片 AVIF 转换时，外部图片走渲染层取字节再 `putAssetBlob`：主进程拷贝原文件会绕过压缩。
   * `qua-file://` 已在 CSP 的 connect-src 里（阅读器取书同一条路）；取不到、超过上限或入库失败
   * 就退回旧路，由主进程回答离线／无权限／缺失并保留流式复制。
   */
  async function fetchExternalImageBlob(ref: AssetRef): Promise<Blob | null> {
    try {
      const res = await fetch(externalFileUrl(ref))
      if (!res.ok) {
        console.warn('[assets] external image fetch failed:', res.status)
        return null
      }
      return await res.blob()
    } catch (e) {
      console.warn('[assets] external image fetch failed:', e)
      return null
    }
  }

  async function copyRefIntoLibrary(ref: AssetRef, copyRef: NonNullable<AssetsDeps['copyIntoLibraryRef']>): Promise<AssetMeta | null> {
    let meta: AssetMeta | null = null
    if (isImageMime(ref.mime) && deps.shouldCompressImages()) {
      const blob = await fetchExternalImageBlob(ref)
      // 超过图片上限时不进渲染层内存，也不让 putAssetBlob 先弹一次「太大」再回退成功。
      if (blob && blob.size <= MAX_IMAGE_BYTES) meta = await putAssetBlob(blob)
    }
    if (!meta) meta = await copyRef(ref)
    return meta
  }

  async function copyAssetIntoLibrary(blockId: string): Promise<boolean> {
    const b = blocks.find(blockId)
    const source = b ? assetSourceOf(b) : null
    if (!source || source.kind !== 'external') return false
    const copyRef = deps.copyIntoLibraryRef
    if (!copyRef) return unsupportedHere()
    const meta = await copyRefIntoLibrary(source.ref, copyRef)
    if (!meta) return false
    primeAsset(meta, isReferenced)
    clearSourceMissing(source)
    const ok = deps.replaceAssetSource(blockId, { kind: 'owned', hash: meta.hash })
    if (ok) deps.onAssetImported?.()
    return ok
  }

  /**
   * **缺失/换机后的外部引用：找回一份本机文件，直接拷进库并换来源**（一笔撤销）。
   * 普通外部引用只能重连路径，换电脑仍会缺；这个入口把「找回」与「随库走」合成一步。
   */
  async function reimportExternalBlock(blockId: string): Promise<boolean> {
    const source = externalSourceOf(blockId)
    if (!source) return false
    const copyRef = deps.copyIntoLibraryRef
    if (!copyRef) return unsupportedHere()
    const picked = await deps.pickExternalRef()
    if (!picked) return false
    if (!isAssetRefValue(picked.ref)) {
      deps.toast(t('ui.asset.referencePickFailed'), 'warn')
      return false
    }
    const meta = await copyRefIntoLibrary(picked.ref, copyRef)
    if (!meta) return false
    primeAsset(meta, isReferenced)
    clearSourceMissing(source)
    const ok = deps.replaceAssetSource(blockId, { kind: 'owned', hash: meta.hash })
    if (ok) deps.onAssetImported?.()
    return ok
  }

  /** **改为引用本机文件**（owned→external）：库内字节拷到用户选的位置并登记引用，一笔撤销 */
  async function referenceAssetLocally(blockId: string): Promise<boolean> {
    const b = blocks.find(blockId)
    const source = b ? assetSourceOf(b) : null
    if (!source || source.kind !== 'owned') return false
    if (!deps.referenceFromHash) return unsupportedHere()
    const ref = await deps.referenceFromHash(source.hash, suggestedNameOf(blockId, source))
    if (!ref || !isAssetRefValue(ref)) return false
    return deps.replaceAssetSource(blockId, { kind: 'external', ref })
  }

  /** 系统默认应用打开这份字节（路径解析归主进程） */
  async function openAssetFile(blockId: string): Promise<boolean> {
    const b = blocks.find(blockId)
    const source = b ? assetSourceOf(b) : null
    if (!source) return false
    if (!deps.openSource) return unsupportedHere()
    return deps.openSource(source)
  }

  /** 导出副本到用户选的位置（带原名，用户可在对话框改） */
  async function exportAssetFile(blockId: string): Promise<boolean> {
    const b = blocks.find(blockId)
    const source = b ? assetSourceOf(b) : null
    if (!source) return false
    if (!deps.exportSource) return unsupportedHere()
    return deps.exportSource(source, suggestedNameOf(blockId, source))
  }

  /**
   * **Alt 拖放：只引用不进库**。与「引用本机文件」命令同一条登记路，
   * 落点语义同源（空行变身、否则在落点块后新建资产块）；一次拖入共用一笔撤销。
   * 没有路径（web）或登记失败的文件逐个给文案，其余照常放（与粘贴图片同一口径）。
   */
  async function insertExternalFiles(
    files: File[],
    point?: { blockId: string; offset: number },
  ): Promise<boolean> {
    if (files.length === 0) return false
    if (!deps.registerExternalPath || !deps.pathOfFile) return unsupportedHere()
    const where = point ?? deps.getEd().insert.caretPoint()
    if (!where) {
      deps.toast(t('ui.asset.needCaret'), 'warn')
      return false
    }
    const picked: { ref: AssetRef; title: string }[] = []
    for (const f of files) {
      const p = deps.pathOfFile(f)
      if (!p) {
        // 剪贴板字节这类没有路径的 File 走不了引用（引用的是文件，不是字节）
        deps.toast(t('ui.asset.referenceLocalUnsupported'), 'warn')
        continue
      }
      const ref = await deps.registerExternalPath(p)
      if (!ref) continue
      const title =
        isBookMime(ref.mime) || assetKindOf(ref.mime) === null ? titleFromFileName(f.name) : ''
      picked.push({ ref, title })
    }
    if (picked.length === 0) return false
    let placed = 0
    deps.runGroup(() => {
      const first = picked[0]!
      if (deps.turnBlankIntoAssetBlock(where.blockId, { kind: 'external', ref: first.ref }, first.title || undefined)) {
        placed = 1
        let tail = where.blockId
        for (const m of picked.slice(1)) {
          const id = deps.insertAssetBlockAfter(tail, { kind: 'external', ref: m.ref }, m.title || undefined)
          if (!id) break
          tail = id
          placed++
        }
        return
      }
      let tail = where.blockId
      for (const m of picked) {
        const id = deps.insertAssetBlockAfter(tail, { kind: 'external', ref: m.ref }, m.title || undefined)
        if (!id) break
        tail = id
        placed++
      }
    })
    return placed > 0
  }

  /**
   * **拖放/粘贴文件落点的总入口**：默认一律拷贝入库（owned、内容寻址、随库同步）。
   *
   * 不再在落点问「拷贝还是链接」：用户把文件放进笔记，期待的是它跟着库走；
   * 一次误点「链接」就会让另一台电脑永远缺文件。要外部引用只能走显式命令
   * 「引用本机文件（不随库同步）」，界面会标明不随库同步并提供「并入资产库」。
   */
  async function insertDroppedFiles(
    files: File[],
    point?: { blockId: string; offset: number },
    opts?: { anchor?: { x: number; y: number }; afterBlock?: string },
  ): Promise<boolean> {
    return insertAssetBlobs(files, point, opts?.afterBlock)
  }

  return {
    putAssetBlob,
    ingestAssetBlob,
    registerImportedAsset,
    insertAssetBlobs,
    pickAssetValue,
    ingestAssetFiles,
    pickImageViaFileInput,
    pickMediaFile,
    fillMediaDraftFiles,
    fillMediaDraftFromPath,
    openExternalUrl,
    retryExternalBlock,
    reimportExternalBlock,
    relinkExternalBlock,
    relocateRootForBlock,
    copyAssetIntoLibrary,
    referenceAssetLocally,
    insertExternalFiles,
    insertDroppedFiles,
    openAssetFile,
    exportAssetFile,
    refreshExternalSources,
  }
}
