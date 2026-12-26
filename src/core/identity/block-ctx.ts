/**
 * **块级上下文键**：一条「对某块做什么」的判据需要的事实。
 *
 * 住在 core 的理由：它只读模型。编辑器面与记录面（查询结果／派生栏／投影）必须
 * 给出同一份答案——任何一面自己算都会漂。旧实现里这份推导只活在
 * `BlockEditor.ctxKeys()`，记录面要接菜单时只能再抄一遍。
 *
 * ⚠️ 这里只给**块自己的**键：光标、选区、折叠、组合期属于「哪个表面在看它」，
 * 由调用方补（编辑器补它那一份；记录面补空选区）。
 */
import type { Block } from '../model/model.ts'
import { blockTypeOf, hasList, hasLiveChildren, isPropDefBlock, isQueryBlock, assetSourceOf, remoteUrlOf } from '../model/model.ts'
import { ASSET_TYPE, canBecomeMathBlock, canConvertBlockType, canWriteText, CODE_TYPE, isLabelLine, isMathBlock, loneMediaLinkOf, typeDeclOf } from '../model/types.ts'
import { canSetBlockStyle, fillOf } from '../model/style.ts'
import { assetOnlyHashOf, isBlankContent } from '../model/runs.ts'
import { cardArrowOf } from '../cards/card.ts'
import type { CtxKeys } from '../model/undo.ts'
import { isLibraryDoc } from '../library/library.ts'
import { isJournal, journalDate, todayISO } from './journal.ts'
import { isReferenceBlock } from '../views/embed.ts'
import { isImageMime, mediaKindOfMime } from '../infra/assets.ts'
import { remoteMediaOf } from '../infra/remote-media.ts'
import { activeView } from '../views/view.ts'

export interface BlockMenuCtxOpts {
  /** 这一块是不是当前装载树的根（编辑器面）；记录面没有装载树 ⇒ false */
  isDocRoot: boolean
  /** 森林顶层（`store.blocks` 里直接就是它） */
  isForestRoot: boolean
  /**
   * **资产 MIME 的只读查询**。图片与书共用 `core/asset` 骨架，块类型分不出来：
   * 菜单的「图片尺寸/对齐/识别文字」只该给图片。core 不认识资产库，所以由装配层
   * 注入一个查索引的纯回调；缺席 ⇒ 未知，按旧行为（asset ⇒ 可能图片）。
   */
  assetMimeOf?: (hash: string) => string | undefined
}

export function blockMenuCtxOf(
  b: Block,
  _forest: readonly Block[],
  opts: BlockMenuCtxOpts,
): CtxKeys {
  const page = hasList(b, 'page')
  const tag = hasList(b, 'tag')
  return {
    /**
     * 「这一次菜单有目标块」——块菜单行的 `when` 读它。
     *
     * 不用 `blockFocused`：那个键的意思是「活动编辑器的光标在这块」，
     * 记录面没有光标，借它会变成一句谎话。
     */
    blockMenuTarget: true,
    blockId: b.id,
    blockIsRoot: opts.isDocRoot,
    blockIsForestRoot: opts.isForestRoot,
    /**
     * **这块此刻能不能删** —— 准入只剩一个变量：今天不删。
     *
     * 为什么今天例外：今天不是「恰好存在的一天」，是落点（冷启动每次都会把它物化回来），
     * 给一个「删了下次启动又回来」的入口，用户只会认为是坏了。
     *
     * ⚠️ 这不回答「该怎么删」（splice 还是库级软删）——那是机制，在
     *    `removableBySplice` ＋ `App.deleteBlock` 的分派里。两个问题收在一个键上的后果是：
     *    「有名字的块」「属性定义块」既无菜单行、也无删除面。
     */
    blockCanDelete: !(isJournal(b) && journalDate(b) === todayISO()),
    blockCanExtractPage:
      !opts.isForestRoot &&
      !isJournal(b) &&
      !(tag && !page) &&
      !isPropDefBlock(b) &&
      !isQueryBlock(b),
    blockCanHaveView: Boolean(
      isQueryBlock(b) || isReferenceBlock(b) || hasLiveChildren(b) || activeView(b) !== null,
    ),
    /** 「往这块下面新建子块」的准入：问类型声明（与插入落点判据同源），不问有没有 children 数组 */
    blockCanTakeChildren: typeDeclOf(b).children !== 'none',
    blockHasPageRole: page,
    blockHasTagRole: tag,
    /** 资料库的文档不能再标成页／标签：两边的清单互不相干 */
    blockInLibraryTree: isLibraryDoc(b),
    /** 换骨架的准入：名字/日期不住在正文里的块不给转换入口（否则菜单是死行） */
    blockCanConvertType: canConvertBlockType(b),
    /** 行样式的准入：只有正文块可排版（页/标签/查询/自动化/定义/日记不挂 `_style`） */
    blockCanSetStyle: canSetBlockStyle(b),
    blockHasFill: fillOf(b) !== undefined,
    /** 代码块才有语言一格：菜单不给别的类型挂一个点不动的语言入口 */
    blockIsCode: blockTypeOf(b) === CODE_TYPE,
    /** 数学块：行是公式；菜单只给它「编辑公式」，不给语言/图片那些没有读者的格子 */
    blockIsMath: isMathBlock(b),
    /** 能整篇拿来复习的：页面、资料库文档、某一天、标签 */
    blockIsDeck: page || tag || isLibraryDoc(b) || isJournal(b),
    blockIsCard: cardArrowOf(b.content) !== undefined,
    blockCanBeCard: canWriteText(b) && !isLabelLine(b) && !isBlankContent(b.content) && cardArrowOf(b.content) === undefined,
    /**
     * 这一块能不能无损地转成数学块：行留作标题、代码正文搬进公式源；
     * 图片块的身体没处安放，不给入口，免得换骨架时把图丢掉。
     */
    blockCanBecomeMath: canBecomeMathBlock(b),
    blockCanBecomeMedia: loneMediaLinkOf(b) !== null,
    /**
     * 图片块才有尺寸/对齐/OCR：这些值只对图片有读者。书（PDF/EPUB）也是 asset 骨架，
     * 只看块类型会把它读成图片——用资产 MIME 分家；MIME 未知时保留旧行为（不误伤缺图的图）。
     */
    blockIsImage:
      blockTypeOf(b) === ASSET_TYPE &&
      (() => {
        const source = assetSourceOf(b)
        if (!source) return false
        const mime = source.kind === 'external' ? source.ref.mime : opts.assetMimeOf?.(source.hash)
        return mime === undefined ? true : isImageMime(mime)
      })(),
    /** 媒体块（本地/在线视频与音频）：菜单只给它「播放」这类有读者的动作。 */
    blockIsMedia:
      remoteMediaOf(remoteUrlOf(b)) !== null ||
      (blockTypeOf(b) === ASSET_TYPE &&
        (() => {
          const source = assetSourceOf(b)
          if (!source) return false
          const mime = source.kind === 'external' ? source.ref.mime : opts.assetMimeOf?.(source.hash)
          return mime !== undefined && mediaKindOfMime(mime) !== null
        })()),
    /**
     * **资产来源轴**：这块的字节在库里（owned）还是库外文件（external）。
     * 互转菜单只在对应一侧在场——菜单行本身就是当前状态的声明，不必另画一枚状态徽标。
     */
    blockAssetExternal: blockTypeOf(b) === ASSET_TYPE && assetSourceOf(b)?.kind === 'external',
    blockAssetOwned: blockTypeOf(b) === ASSET_TYPE && assetSourceOf(b)?.kind === 'owned',
    /**
     * **这一行能提成图片块**：可换骨架，且整行只有一枚图片原子（大小写/空格不算别的字）。
     * 已有图片块不再给这一行（点了也是原地不动）。书原子不套「图片块」这个名字。
     */
    blockCanBecomeImage:
      blockTypeOf(b) !== ASSET_TYPE &&
      canConvertBlockType(b) &&
      assetOnlyHashOf(b.content) !== null &&
      (() => {
        const mime = opts.assetMimeOf?.(assetOnlyHashOf(b.content)!)
        return mime === undefined ? true : isImageMime(mime)
      })(),
  }
}
