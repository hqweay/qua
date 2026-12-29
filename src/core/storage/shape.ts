/**
 * 落盘形状（**纯编解码，零 I/O**）。
 *
 * 这是「库里存的是什么」的唯一权威：版本号、块森林的深度校验。
 * 设备状态（主题／槽宽／钉住／折叠态）**不在库里**，见 `storage/device.ts`。
 * 它不认识 `localStorage`、不认识内核、也不认识 DOM —— 所以能直接单测
 * （`tests/workspace.test.ts` 就是拿它跑的）。
 *
 * 适配器只负责**字节的进与出**（见 `local-storage.ts` 的信封）；
 * 「这些字节是不是一份能打开的库」归这里。
 */
import { ACTIVE_VIEW_PROP, ALIASES_PROP, CODE_TEXT_PROP, HTML_HEIGHT_PROP, HTML_SOURCE_PROP, LOOK_PROP, MATH_TEXT_PROP, REMOTE_PROP, COLOR_PROP, CONFLICTS_PROP, DISPLAY_PROP, DYE_PROP, ICON_PROP, LISTS_PROP, REF_PROP, VIEWS_PROP, isAssetRefValue, isCodeTextValue, isMathTextValue, isRemoteMediaUrlValue, isColorValue, isDisplayValue, isDyeConfig, isIconValue, isListsValue, type Block, type Doc, type FoldState } from '../model/model.ts'
import { isHtmlHeightValue, isHtmlSourceValue } from '../widget/widget.ts'
import { COVER_PROP, isCoverConfig } from '../views/cover.ts'
import { POSTER_PROP, isPosterValue } from '../views/poster.ts'
import { isAliasesValue, LEGACY_ALIAS_PROP } from '../identity/alias.ts'
import { isMountsValue, MOUNTS_PROP } from '../views/mount.ts'
import { isLookValue } from '../views/embed.ts'
import { isActiveViewValue, isViewsValue } from '../views/view.ts'
import { isAnno, isRun } from '../model/runs.ts'
import { migrateWorkspace } from '../migrations/workspace.ts'
import { BELONGS_TO_PROP, isBelongsToRefs } from '../relations/hierarchy.ts'
import { isJournalDateString } from '../identity/journal.ts'
import { isConflictEntries } from '../sync/conflicts.ts'
import { TAGS_PROP, isTagRefList } from '../identity/tags.ts'
import {
  REF_DISPLAY_FOLLOW_PROP,
  REF_DISPLAY_INHERIT_PROP,
  CHILD_PROPS_PROP,
  CHOICES_PROP,
  FIELD_DEFS_PROP,
  FIELD_HIDDEN_PROP,
  FORMAT_PROP,
  OWN_PROPS_PROP,
  UI_POSITION_PROP,
  isRefDisplayFollowValue,
  isRefDisplayInheritValue,
  isChildPropsValue,
  isChoicesValue,
  isFieldDefRefs,
  isFieldHiddenRefs,
  isFormatValue,
  isOwnPropSlots,
  isPropKind,
  isUiPositionValue,
} from '../props/props.ts'

/**
 * 落盘形状的版本；
 * 旧形状能无损搬到当前形状时写一步迁移（内容零改写或显式搬运）；否则仍显式作废重 seed。
 *
 * v1 → v2：`_icon` 值域改为 `lucide:<name>`（2026-10-20）
 * v2 → v3：三皮肤删除
 * v3 → v4：`localStorage` 落盘值套上**信封**（`storage/local-storage.ts`），旧值是裸 JSON ⇒ 作废
 * v4 → v5：`role` 改多值 `roles: Role[]`（旧库的 `role` 无法被新代码识别 ⇒ 作废，不写迁移）
 * v5 → v6：删掉 `favorites` 角色，`backref` 同时从角色表移除（它只活在渲染期的合成行里，从不落盘）。
 *           角色值会跟着 seed 与旧库一起落盘，旧库带着已不存在的角色就与角色表对不上 ⇒ 作废重 seed
 * v6 → v7：角色从顶层 `roles` 挪进 `props._roles`。旧库的角色字段新代码不读 ⇒
 *           页/标签会静默失去身份，所以必须作废重 seed（不写迁移）
 * v7 → v8：角色只剩 `page`／`tag`；日记／字段定义／查询视图的身份改由 `_date`／`_kind`／`_query`
 *           推导。旧库带着已不存在的角色值 ⇒ 作废重 seed
 * v8 → v9：折叠从块上移到 `workspace.folded`（块上的 `collapsed` 不再被读 ⇒ 旧库作废重 seed）
 * v9 → v10：日记块的 id 由「时间戳＋日期数字」改成名字哈希派生。旧库里的日记 id 与新代码
 *            算出的对不上 ⇒ 「今天」会被判定为不存在而**新建一个空日记**，旧内容留在原地
 *            但日记流看不见（内容没丢，是「看不见」这种更糟的形态）⇒ 必须作废重 seed
 * v10 → v11：待办状态从块字段改成任务状态属性（`_todo` 与 `todo` 字段都不再被读）。
 *            旧库的待办状态会静默消失（勾选与删除线一起没了），所以作废重 seed
 * v11 → v12：新增库级 `trash`（删除改成「摘出到回收站」）。
 *            旧库没有这一格读出来就是 `[]`，本不必作废；加一版是为了让**写路径**只面对一种形状
 *            （落盘的每份库都带 `trash`），免得「有没有这一格」在下游变成两条分支。
 * v12 → v13：标签从「正文里占一格的原子」改成块级归属 `props._tags`。
 *            旧库的 `kind:'tag'` 原子不再被任何读路径认（标签会静默消失）⇒ 作废重 seed。
 * v13 → v14：地址与露面分家——`props._alias`（单数）改成 `props._aliases`（0..N），
 *            角色 `props._roles` 改成列表 `props._lists`，新增 `props._display`。
 *            旧键新代码**不读**（`isBlock` 直接判 corrupt）⇒ 作废重 seed，不写迁移。
 * v14 → v15：设备偏好（主题／槽宽／钉住）搬出库，改存 `qua.device`（`storage/device.ts`）。
 *            旧库里的 `prefs` 新代码不读（那份偏好会静默回到默认）⇒ 作废重 seed；
 *            同时保证落盘的每一份库都**没有**这一格，读路径不必判「有没有 prefs」。
 * v15 → v16：折叠态搬出库，改存 `qua.device` 的 `folded` 一格。
 *            理由是它与偏好同性质：**这台设备此刻怎么看**，不是内容；
 *            旧库里的 `folded` 新代码不读（那几个块会静默展开）⇒ 作废重 seed。
 *            ⇒ 版本号动一格，是为了让「库里没有折叠表」成为**唯一形状**，
 *            读路径不必再判「这库有没有带 folded」。
 * v16 → v17：删除改成**原位软删**——删除标记（`_deletedAt`）写在块上，块带子树留在树里原位；
 *            库级 `trash` 数组退场（回收站是标记的**派生视图**，不再是一份存储）。
 *            旧库把被删块存在 `trash` 里，新代码不读那一格（那些块会「消失」——
 *            在旧模型里它们本来也不可见）⇒ 作废重 seed，不写迁移。
 * v17 → v18：查询条件升形——`where` 新增 role 成员条件原子、spec 新增 `sort` 键
 *            （日记流的来源从命名的库读改成一份 QuerySpec 字面量）。
 *            旧库的 `_query` 块没有这两种形状，判「条件合法」的读路径会拒绝它们
 *            ⇒ 作废重 seed，不写迁移。
 * v18 → v19：行内内容模型换形——`Block.text`（含占位符）与库级 `marks[]`/`atoms[]`
 *            扁平数组退场，正文改存 `Block.content`＝run 序列、可引用区间住
 *            `Block.annos`。旧库的字符串正文新代码不读（内容会静默消失）
 *            ⇒ 作废重 seed，不写迁移。
 * v19 → v20：`Block` 新增**必填**的 `created`／`modified`（墙钟毫秒）。旧库的块没有
 *            出生时刻，而它补不回来——补一个假值会让「创建时间」从第一天就说谎
 *            ⇒ 作废重 seed，**不写**迁移分支。
 * v20 → v21：归属边的存储名从 `_parentTags` 换成 `_belongsTo`（端点放开、第一个是命名父）。
 *            旧键新代码不读 ⇒ 作废重 seed，不写迁移。
 * v21 → v22：新增系统属性 `_mounts`（块底挂载查询面板的配置）。
 *            旧库没有这一格读出来就是「没有自定义 tab」，本不必作废；加一版是为了让
 *            **写路径**只面对一种形状（与 v11→v12 加 `trash` 同一条理由）。
 * v22 → v23：行内图片从「`{t:'image', asset:{hash,name,state}}`」改成
 *            「`{t:'asset', asset: hash, label?, w?, h?}`」——载荷与派生状态搬出正文。
 *            旧库的 `t:'image'` 新代码判非法（形状校验会拒绝整份库）⇒ 作废重 seed，不写迁移。
 * v23 → v24：块 id 的生成修了「48 位时间戳被位与收成 int32」——旧库里有 `000-7fde…`
 *            这种 32 字符**带 `-`** 的 id。下游按形状认块 id（拖拽/侧槽窗口），
 *            带 `-` 的 id 会被判成「不是块」⇒ 作废重 seed，不写迁移。
 * v24 → v25：`RefRun` 新增**可选**字段 `anchor`（这一处引用的锚文本）。
 *            加字段即升版是本文件的原型纪律（上面每一版都是同一条理由）：
 *            旧库照旧作废重 seed，换来的是**写路径只面对一种形状**——
 *            「这一枚 run 有没有 anchor」在读侧永远只有一个答案。
 * v25 → v26：`AssetRun` **去掉** `w`/`h`。它们是那份字节的属性，由资产索引回答
 *            （`AssetView`）；留在 run 上就是同一件事的第二个答案——两份能不一致，
 *            而不一致时没有任何一层会报错。写路径只面对一种形状：run 说「哪一份字节」，
 *            索引说「它是什么、多大」。
 * v26 → v27：新增系统属性 `_views`／`_activeView`（视图配置与激活视图 id）。
 *            旧库没有这两格读出来就是「大纲」，本不必作废；加一版与 v11→v12 同一条理由：
 *            让**写路径只面对一种形状**（配置都由一处写、一处校验），
 *            读路径也就不必在「有没有这一格」上分叉。
 * v27 → v28：`select` 的值从「选项名」改成**选项块 id**（选项＝定义块的子块），
 *            旧的「选项名数组」退场。值空间的含义变了 ⇒ 旧库不能读成新库：
 *            同名旧值指向一个不存在的选项时显示「选项已删除」，看起来像丢数据。
 *            作废重 seed（旧库本来没有可用的 select 选项，代价为零）。
 * v28 → v29：**拥有者模型**——查询条件/视图配置/挂载栏/露面指针统一归位。
 *            · `_queryResult` 删除（结果改按表面实例冻结，不再入库）；
 *            · `QuerySpec` 删顶层 `todo`（只留 `where:{todo}` 原子）；
 *            · `_mounts` 从 `{label,spec}[]` 改成 `MountEntry[]`（local／linked／derived ＋ 稳定 id）；
 *            · 日记面板的栏从**隐藏配置块**搬到 `Prefs.journalMounts`；
 *            · `_embed` 从 `{block}` 改成 `ViewRef{block,view}`；露面块不再有自己的 `_views`；
 *            · 视图 kind 新增 `list`，结构映射表的配置键从 `list` 改叫 `listTable`。
 *            五条都是「同一件事有两处答案」或「派生值当内容」，没有一条能靠映射救回来
 *            ⇒ 作废重 seed，不写迁移。
 * v29 → v30：**查询条件**里 `{todo}` 原子退场（三态改由属性条件表达），
 *            「有没有这一栏」改判「值 ∪ 自有槽 ∪ 标签声明」。
 *            旧库的 `_query` 带着已删的原子 ⇒ 读不出来（`readSpec` 会说不合法，
 *            求值器只会静默空集）⇒ 作废重 seed。
 * v30 → v31：**系统键值形状上落盘闸**——9 个键（`_tags`／`_belongsTo`／`_items`／`_date`／
 *            `_kind`／`_icon`／`_fieldDefs`／`_ownProps`／`_uiPosition`）冷启动改用与写路径
 *            同一批谓词判 corrupt（判据收进 `core/system-props.ts` 一张表，写侧 op 发看点、
 *            收端 `validate`、读侧这里三处共用；「什么算坏只能有一个答案」）。
 *            旧库若带历史脏值，会从「静默回落」变成「判 corrupt」⇒ 作废重 seed，不写迁移。
 * v33 → v34：**挂载区只拥有本地查询**——删 `linked` 栏与 `promote/detach`；
 *            面板查询不再指向查询块，查询页退场（查询块是唯一内容形态）。
 *            `_mounts` 的 `kind` 从三态变两态 ⇒ 旧库带 linked 项读不出来 ⇒ 作废重 seed。
 * v34 → v35：**查询范围收进方向轴**——`QuerySpec.scope` 退场，「这一块之下」改由
 *            `{up:{is:$self}}` 表达。旧 `scope` 会被新读路径静默忽略 ⇒ 从子树悄悄变成
 *            整库（不是报错，是给出另一份结果）⇒ 作废重 seed，不写迁移。
 * v35 → v36：**任务状态从 checkbox 升 select**（待办／进行中／完成，值存选项块 id），
 *            定义块新增 `_default` 读侧缺省（「已声明未填」按缺省读）。
 *            旧库的布尔值对新判据（认「完成」选项 id）不再成立 ⇒ 作废重 seed，不写迁移。
 * v36 → v37：**分组键升为视图配置顶层位**（`groupBy`／`groupOrder`，记录视图共用），
 *            看板配置不再自带 `groupBy`。旧库的看板配置形状换了位置 ⇒ 作废重 seed，不写迁移。
 * v37 → v38：**「完成」从固定的任务状态选项改成选项上的 `_done`**（值级语义），
 *            同时选项可以带 `_icon`（列表左侧的图标）。旧库的任务状态选项没有这个标记，
 *            新判据会把它读成「不是任务」（勾选与删除线一起消失）⇒ 作废重 seed，不写迁移。
 * v38 → v39：**字段基数 `_cardinality`**（`one`／`many`；多值只对 `select` 有意义，值＝选项 id 数组）。
 *            旧库没有这一格读出来就是单值，本不必作废；加一版与前面每一条同理由：
 *            让写路径只面对一种形状（多值只写数组），读路径不必在「有没有这一格」上分叉。
 * v39 → v40：**「完成」从选项上的 `_done` 改成定义级的 `_use`／`_check`**：
 *            `_use: 'status'` 是语义（库级唯一），`_check {on, off}` 是勾选框映射
 *            （勾选/取消写哪两个选项）。旧库的完成标记新代码不读（任务身份会消失）
 *            ⇒ 作废重 seed，不写迁移。
 * v41 → v42：**行内格式 `marks` 从数组换成映射**（键＝可叠加的维度，值＝该维度上的位置），
 *            新增 underline／strike／ink／bg，`highlight` 退役成 `bg:'yellow'`。
 *            旧库的 `marks: ['bold']` 会被形状校验判非法（数组不是映射）⇒ 作废重 seed，
 *            不写迁移。
 * v42 → v43：**`anno.range` 有了维护者**——内容写入口按前缀/后缀剥离平移区间，
 *            整块替换交给引文重定位；拆块／合并显式分配两侧。旧库的 anno.range 是
 *            「从来没被维护过」的缓存，与新口径不是同一份真相 ⇒ 作废重 seed，不写迁移。
 * v43 → v44：**默认图标摘出创建路径**——角色信号（页=file／标签=hash／日记=calendar）
 *            改为渲染时回落（`identity/faces.ts` 的三条链），创建路径不再写这些值。
 *            旧库带着落盘的默认值，「用户明确选了 file」与「默认 file」不可区分 ⇒
 *            作废重 seed，不写迁移（代价登记：现无消费方，真需要区分时加显式哨兵值）。
 * v44 → v45：**`select` 的值域从「定义块的选项子块」改成定义块上的记录**
 *            （`props._choices`）。新读路径不读 `def.children` ⇒ 旧库的
 *            选项子块不再是候选（值指向它们的块会显示「选项已删除」，但值不清）。
 *            同时 `url` 从 kind 降格成 `text` 的格式：旧 `_kind:'url'` 读侧
 *            归一成 text＋format url，不迁值。⇒ 作废重 seed；**桌面真机库不吃这个版本号**
 *            （见 `ipc-adapter`），那边按「旧值在场」设计读路径（`legacyChoiceOf`）。
 * v45 → v46：**属性用途的角色名叫 `closure` 不叫 `status`**（机制不该用第一个消费者的词）。
 *            语义一个字不变，只是 `_use` 的值改名 ⇒ 旧值不读、直接作废重 seed，不写迁移。
 * v46 → v47：**视图四轴升 `ViewConfig` 顶层**（`sort`／`displayProps`；
 *            `table.columns` 拆成 `displayProps` + `table.widths`；删死配置 `mindmap.cardFields`；
 *            新增 `_defaultDisplayProps`）。旧列清单/列宽/列选不迁移：`canonicalViews` 当未知键
 *            丢弃、显示按计算缺省降级；`WORKSPACE_VERSION` +1 让 localStorage 旧库显式作废重 seed。
 * v47 → v48：**自动化触发器的父块筛选升 `QueryNode`**（作用在父块上的条件——「父块是
 *            某块的传递型引用」只有这里表达得了）。首日的 string 旧形状
 *            不认：触发器形状校验直接拒绝（定义读不出＝降级显示），作废重 seed，不写兼容分支。
 * v48 → v49：**自动化触发器统一形状 `{on, query, birth?}`**（查询 × 迁移；含 `up` 的诞生
 *            触发器走容纳链，`followRefs` 开关被链吸收）。旧三种 kind（prop/tag/child.added）
 *            不是合法形状：定义读不出＝「需要修复」灰态可跳转，作废重 seed，不写兼容分支。
 * v49 → v50：**「沿传递型引用展开」回到触发器上**（`followRefs?: true`，只落 `true`／关＝删键）。
 *            v49 把父块条件的容纳链做成无条件穿引用（`followRefs` 开关退场），而「写」的默认不该
 *            由「看」的默认决定：显示继承默认穿是「看错了立刻能纠正」，规则开火穿是「把块写到别处」。
 *            ⇒ 容纳链只在触发器开了这一格时穿引用行，缺省只看真父链。旧库没有这个键，读侧按关兜底。
 * v51 → v52：**兄弟序从 `left` 指针改成 `ord` 值**（`Block.ord`，分数索引）。
 *            旧库的 `children` 顺序没有 `ord`，新读路径会按 id 兜底；按前面的纪律直接作废重 seed，
 *            不写「从 left 链推 ord」的兼容分支。落盘行同步换列（schema v19）。
 * v52 → v53：**正文染色从标签专有 `_dyeText`/`_dyeChildren` 泛化为色源块上的 `_dye` 范围**
 *            （self/member × line/tree；引用替身走身份通道，传递型引用子块走显示透明策略）。
 *            旧键不再是合法系统属性，按前例作废重 seed，不写迁移分支。
 * v53 → v54：**显示透明策略去「属性化」命名**：`_childPropsFollow`/`_childPropsForRefs`
 *            改为 `_refDisplayFollow`/`_refDisplayInherit`（同一机制，支配属性行与正文染色）。
 *            旧键不认、不写兼容分支，按前例作废重 seed。
 * v54 → v55：**`RefRun` 新增可选字段 `date`**（日期引用指向的日期，允许目标天尚未物化）。
 *            加字段即升版：旧库照旧作废重 seed，换来写路径只面对一种形状——
 *            「日期引用有没有 date」读侧永远只有一个答案。
 * v55 → v56：**`RefRun` 新增互斥口味 `'tag'`**（主动 Alt+Enter 的显式行内标签）。
 *            旧 `'#'` 语义不变、不重分类；因用户库不得作废，v55 → v56 在
 *            `parseWorkspaceValue` 经 `migrateWorkspace` 无损抬版（内容零改写），之后写当前形状。
 * v56 → v57：**`RefRun` 新增互斥口味 `'obj'`**（`##` 默认 Enter 的显式实例胶囊引用）。
 *            旧 `'#'`\/`'tag'` 语义不变、不重分类；同样无损抬版（内容零改写）。
 * v57 → v58：**历史 `flavor:'#'` 显式合并**（标签类/普通目标 → `tag`，实例目标 → `obj`）。
 *            v55–v57 由 `migrateWorkspace` 一次到位；正式版随迁移步一并删掉旧风味兼容。
 * v58 → v59：**露面值域加 `doc`／`folder`**（资料库的文档与文件夹）；无损抬版，内容零改写。
 * v59 → v60：**资料库只剩文档一种**：`folder` 并进 `doc`，位置表的上级改指文档；由 `migrateWorkspace` 搬。
 * v60 → v61：**闪卡**：正文多一种 `card` run，各 run 可带 `cloze`；块上多 `_reviews`／`_cards`。无损抬版。
 * v61 → v62：**图片遮挡**：块上多 `_masks`／`_quiz`。无损抬版。
 * v62 → v63：**一块多卡**：块上多 `_asks`，`_quiz` 多一格 `each`。无损抬版。
 * v63 → v64：**整块底色**：块上多 `_fill`。无损抬版。
 * v64 → v65：**露面统一为引用块**：旧 `props._embed = {block, view}`（含 `core/view-embed`
 *            类型）改成正文一枚普通块引用 ＋ 位置上的 `_look`；由 `migrateWorkspace` 搬。
 * v65 → v66：**条件原子收成正交形状**（`today` 进相对日期值位、`text.match` 独立成
 *            `search`、`ref.path` 独立成 `related`、`_type` 派生身份回到 `role`）；
 *            由 `migrateWorkspace` 搬，其余形状零改写。
 */
export const WORKSPACE_VERSION = 66

/** 示例库：一片块森林（行内内容与 annos 住块上，没有库级锚点数组） */
export interface Workspace {
  version: typeof WORKSPACE_VERSION
  /** 块森林（整个库是一片森林，没有「页实体」这一层） */
  blocks: Block[]
  /** 中心槽持有的「当前对象」（只有中心槽有这个概念） */
  activeId: string
  savedAt: number
}

/**
 * 校验结果：**版本身份**与**结构健康**是两件事，分开报。
 *
 * `too-new`／`expired` 是「库好好的，只是版本对不上」—— 里面还带着版本号；
 * `corrupt` 是「这坨字节打不开」。调用方据此决定「只读」还是「显式作废」。
 */
export type ParseResult =
  | { status: 'ok'; ws: Workspace }
  | { status: 'empty' }
  /** 旧版本：允许作废并重新 seed，但必须是**显式分支**（不许静默覆盖） */
  | { status: 'expired'; version: number }
  /** 比当前应用新：拒绝打开，绝不覆盖 */
  | { status: 'too-new'; version: number }
  /** JSON 坏了或形状不对：进入只读错误态，留给用户自行备份/抢救 */
  | { status: 'corrupt'; reason: 'parse' | 'shape' }

/** 旧落盘键：`_roles` 只用来**判 corrupt**，不提供任何读路径（不静默升级旧库） */
const LEGACY_ROLES_PROP = '_roles'

/**
 * 一个块的形状是否**能被新代码读**。
 *
 * 判据：只校验「形状」，不校验语义不变量（例如「列表非空 ⇒ 有名字」由写入路径维护，
 * 不在这里补）；但**旧键一律判 corrupt**——静默读旧形状会让「地址」与「角色」
 * 变成两份互相矛盾的真相，而用户看到的是「有些页莫名其妙不见了」。
 */
function isBlock(x: unknown): x is Block {
  if (!x || typeof x !== 'object') return false
  const b = x as Block
  if (typeof b.id !== 'string' || !Array.isArray(b.content) || !b.content.every(isRun) || !Array.isArray(b.children)) return false
  if (b.ord !== undefined && (typeof b.ord !== 'string' || b.ord.length === 0)) return false
  // **时间戳是必填字段**，少一个就是旧库/坏字节：把它当成「可以缺」的读进来，
  // 后面每个读它的地方都得处理一个不该存在的分支（`created` 不可能缺席）。
  if (typeof b.created !== 'number' || typeof b.modified !== 'number') return false
  if (b.annos !== undefined && (!Array.isArray(b.annos) || !b.annos.every(isAnno))) return false
  if (b.props === undefined) return true
  if (!b.props || typeof b.props !== 'object' || Array.isArray(b.props)) return false
  // 旧形状不静默读：v13 的 `_roles` / `_alias` 在新模型里没有对应物
  if (LEGACY_ROLES_PROP in b.props || LEGACY_ALIAS_PROP in b.props) return false

  // 空数组与「没有这一格」是两种写法，留着就会让「有没有名字」有两份答案；
  // 别名还必须规范化后两两不相交（同一块不许有两个相同地址）——判据与读路径共用（`alias.ts`）
  const aliases = b.props[ALIASES_PROP]
  if (aliases !== undefined && !isAliasesValue(aliases)) return false

  const lists = b.props[LISTS_PROP]
  if (lists !== undefined && !isListsValue(lists)) return false

  const display = b.props[DISPLAY_PROP]
  if (display !== undefined && !isDisplayValue(display)) return false
  /**
   * 挂载区配置：形状判据与**读路径**共用一份（`core/mount.ts` 的 `isMountsValue`）——
   * 读路径那边坏了只当没有，落盘这边坏了判 corrupt，但「什么算坏」只能有一个答案。
   */
  const mounts = b.props[MOUNTS_PROP]
  if (mounts !== undefined && !isMountsValue(mounts)) return false
  /**
   * 真并发的输家（`_conflicts`）：形状判据与写侧／收端共用一份（`sync/conflicts.ts`）。
   * 它由同步层写、由 UI 读，是**内容**——坏形状判 corrupt 而不是静默丢，
   * 否则用户看到的是「冲突自己消失了」。
   */
  const conflicts = b.props[CONFLICTS_PROP]
  if (conflicts !== undefined && !isConflictEntries(conflicts)) return false
  /**
   * 这次露面的看法选择：非空字符串；缺席＝跟随源默认。空串会让「没有选择」有两种写法。
   */
  const look = b.props[LOOK_PROP]
  if (look !== undefined && !isLookValue(look)) return false
  /**
   * 视图配置：**这里只判容器形状**（是不是一份列表 / 是不是字符串）。
   * 逐项内容归 `canonicalViews` 逐条重建 —— 那里坏一项只丢一项、退回大纲；
   * 在这里按「一项坏了就整库 corrupt」处理，会让一个错键把整个库变成打不开。
   */
  const views = b.props[VIEWS_PROP]
  if (views !== undefined && !isViewsValue(views)) return false
  const activeView = b.props[ACTIVE_VIEW_PROP]
  if (activeView !== undefined && !isActiveViewValue(activeView)) return false
  /**
   * —— 以下键的形状判据与**写路径共用同一份**（`core/system-props.ts` 的登记表，
   *    谓词住在各领域模块）。v31 起「什么算坏」只有一个答案：写侧在 op 发看点拒，
   *    读侧在这里判 corrupt。`_query` 不在此列（条件读不出是已设计的降级态，宽容读）、
   *    `_type` 不在此列（开放值域，读侧降级是设计）。
   */
  const tags = b.props[TAGS_PROP]
  if (tags !== undefined && !isTagRefList(tags)) return false
  const belongsTo = b.props[BELONGS_TO_PROP]
  if (belongsTo !== undefined && !isBelongsToRefs(belongsTo)) return false
  const date = b.props['_date']
  // 读侧只认落盘形状：公历上不可用的旧值仍原样留在可打开库中，严格日期判据留给域写入、API 与日期流。
  if (date !== undefined && !isJournalDateString(date)) return false
  const icon = b.props[ICON_PROP]
  if (icon !== undefined && !isIconValue(icon)) return false
  const codeText = b.props[CODE_TEXT_PROP]
  if (codeText !== undefined && !isCodeTextValue(codeText)) return false
  const mathText = b.props[MATH_TEXT_PROP]
  if (mathText !== undefined && !isMathTextValue(mathText)) return false
  const htmlSource = b.props[HTML_SOURCE_PROP]
  if (htmlSource !== undefined && !isHtmlSourceValue(htmlSource)) return false
  const htmlHeight = b.props[HTML_HEIGHT_PROP]
  if (htmlHeight !== undefined && !isHtmlHeightValue(htmlHeight)) return false
  /**
   * 来源三槽（`_asset`／`_ref`／`_remote`）互斥：并存时读侧只能选一个，
   * 另一个会「改了却不生效」。远程地址只认可解析的站点播放页。
   */
  const remote = b.props[REMOTE_PROP]
  if (remote !== undefined && !isRemoteMediaUrlValue(remote)) return false
  const ref = b.props[REF_PROP]
  if (ref !== undefined && !isAssetRefValue(ref)) return false
  const hasAsset = typeof b.props['_asset'] === 'string' && b.props['_asset'] !== ''
  if (ref !== undefined && hasAsset) return false
  if (remote !== undefined && (hasAsset || ref !== undefined)) return false
  const color = b.props[COLOR_PROP]
  if (color !== undefined && !isColorValue(color)) return false
  const dye = b.props[DYE_PROP]
  if (dye !== undefined && !isDyeConfig(dye)) return false
  const cover = b.props[COVER_PROP]
  if (cover !== undefined && !isCoverConfig(cover)) return false
  const poster = b.props[POSTER_PROP]
  if (poster !== undefined && !isPosterValue(poster)) return false
  const kind = b.props['_kind']
  if (kind !== undefined && !isPropKind(kind)) return false
  const format = b.props[FORMAT_PROP]
  if (format !== undefined && !isFormatValue(format)) return false
  const choices = b.props[CHOICES_PROP]
  if (choices !== undefined && !isChoicesValue(choices)) return false
  const fieldDefs = b.props[FIELD_DEFS_PROP]
  if (fieldDefs !== undefined && !isFieldDefRefs(fieldDefs)) return false
  const fieldHidden = b.props[FIELD_HIDDEN_PROP]
  if (fieldHidden !== undefined && !isFieldHiddenRefs(fieldHidden)) return false
  const ownProps = b.props[OWN_PROPS_PROP]
  if (ownProps !== undefined && !isOwnPropSlots(ownProps)) return false
  const childProps = b.props[CHILD_PROPS_PROP]
  if (childProps !== undefined && !isChildPropsValue(childProps)) return false
  const refDisplayFollow = b.props[REF_DISPLAY_FOLLOW_PROP]
  if (refDisplayFollow !== undefined && !isRefDisplayFollowValue(refDisplayFollow)) return false
  const refDisplayInherit = b.props[REF_DISPLAY_INHERIT_PROP]
  if (refDisplayInherit !== undefined && !isRefDisplayInheritValue(refDisplayInherit)) return false
  const uiPosition = b.props[UI_POSITION_PROP]
  if (uiPosition !== undefined && !isUiPositionValue(uiPosition)) return false
  // 不变量：在页/标签列表里 ⇒ 至少有一个名字（资料库的文档靠正文第一行叫名字，没有地址）。
  // 这里只拦「有列表、完全没有 _aliases」；别名数组本身的空/空串已在上面判 corrupt。
  const listsCell = b.props[LISTS_PROP]
  if (Array.isArray(listsCell) && (listsCell.includes('page') || listsCell.includes('tag')) && !Array.isArray(b.props[ALIASES_PROP])) return false
  return true
}

/**
 * 深度校验一棵子树（属性袋只检查「是对象」，不校验每个 key —— 那是 schema 层的事） */
function isBlockTree(x: unknown): x is Block {
  if (!isBlock(x)) return false
  return x.children.every(isBlockTree)
}

/** 纯解析（可脱离浏览器单测）：`raw === null` ＝ 从没存过 */
export function parseWorkspace(raw: string | null): ParseResult {
  if (raw === null) return { status: 'empty' }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { status: 'corrupt', reason: 'parse' }
  }
  return parseWorkspaceValue(value)
}

/**
 * **已经解析成对象**的库 → 校验结果。
 *
 * 行后端的 `rowsToWorkspace` 直接产出对象，不必先 `JSON.stringify` 再 `JSON.parse`
 * （两份全量拷贝；整库字符串在 1–2M 块处还有长度上限）。两条路必须过同一份版本门禁
 * 与形状校验——否则「行库」和「字节库」对同一份坏数据会给出两个答案。
 */
export function parseWorkspaceValue(value: unknown): ParseResult {
  if (!value || typeof value !== 'object') return { status: 'corrupt', reason: 'shape' }
  const raw = value as Partial<Workspace> & { version?: unknown }
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) return { status: 'corrupt', reason: 'shape' }
  if (raw.version > WORKSPACE_VERSION) return { status: 'too-new', version: raw.version }
  let current: unknown = value
  if (raw.version < WORKSPACE_VERSION) {
    const migrated = migrateWorkspace(value, WORKSPACE_VERSION)
    const versionNow = (migrated as { version?: unknown }).version
    if (typeof versionNow !== 'number' || versionNow < WORKSPACE_VERSION) {
      return { status: 'expired', version: raw.version }
    }
    current = migrated
  }
  const ws = current as Partial<Workspace> & { version?: unknown }
  if (!Array.isArray(ws.blocks) || ws.blocks.length === 0 || !ws.blocks.every(isBlockTree)) {
    return { status: 'corrupt', reason: 'shape' }
  }
  return {
    status: 'ok',
    ws: ws as Workspace,
  }
}

/**
 * 一份页块的子树 → 编辑器文档（中心槽渲染它的子树）。
 *
 * `folded` 由调用方给：折叠表是**设备**级的（块 id 全局唯一），但每个视图只该读它自己那份
 * （正文／反链／查询各带各的），所以这里不偷偷把别处那份抄进来。
 */
export function pageDoc(p: Block, folded: FoldState = {}): Doc {
  return { roots: p.children, folded }
}
